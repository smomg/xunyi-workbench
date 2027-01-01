/**
 * 素材文件核对 —— 13.2 第 6 条「数据库有记录但文件丢失」。
 *
 * 两个入口，边界不同：
 *   · `verifyMediaFiles`          —— **只报告，不修改数据**（概况页等只读场景）
 *   · `verifyAndMarkMediaFiles`   —— `media.verify` 的写回路径：把缺失 / 异常写进
 *       `doc_media_file.status`，并同步 `doc_job_result.file_status`；
 *       **任务主状态保持 succeeded**（R-004：任务成功 ≠ 文件还在）。
 *
 * 不做自动修复：不删记录、不挪文件、不重新下载、不改任务状态。
 * 不扫描 `media/temp/` —— 半截下载文件不是正式登记，不该算「缺失」。
 * 身份仍是 `sha256`；这里只核对「登记过的别名现在还在不在」。
 */

import type { DatabaseSync } from 'node:sqlite'
import { statSync } from 'node:fs'
import type {
  MediaVerifyMarkedFile,
  MediaVerifyResult,
  MissingMediaFile,
} from '@shared/ipc-contract'
import { abs } from './layout.ts'
import { withTransaction } from '../db/change-log.ts'
import { markResultsFileStatusByPath } from '../jobs/store.ts'
import mainI18n from '../i18n.ts'

type CheckedStatus = 'ok' | 'file_missing' | 'file_invalid'

interface MediaFileRow {
  file_id: number
  file_biz_id: string
  rel_path: string
  size: number
  version_biz_id: string | null
  asset_type: string | null
  asset_biz_id: string | null
}

interface InspectedFile {
  fileId: number
  fileBizId: string
  relPath: string
  status: CheckedStatus
  versionBizId: string | null
  assetType: string | null
  assetBizId: string | null
}

/** 目录 / 无权限 / 读不到 → 缺失；存在但为空 → 异常；其余可用 */
function checkFile(root: string, relPath: string): CheckedStatus {
  let size = 0
  try {
    const st = statSync(abs(root, relPath))
    if (!st.isFile()) return 'file_missing'
    size = st.size
  } catch {
    return 'file_missing'
  }
  return size > 0 ? 'ok' : 'file_invalid'
}

/**
 * 核对全部已登记素材文件（只读）。
 *
 * 一个物理文件对应一条 `doc_media_file`，资产版本通过 `media_file_biz_id` 引用它；
 * 同一个文件被多个版本引用时只报一条（`missing` 是文件清单，不是版本清单）。
 */
function inspectMediaFiles(db: DatabaseSync, root: string): InspectedFile[] {
  const rows = db
    .prepare(
      `SELECT f.id AS file_id,
              f.biz_id AS file_biz_id,
              f.rel_path AS rel_path,
              f.size AS size,
              v.biz_id AS version_biz_id,
              v.asset_type AS asset_type,
              v.asset_biz_id AS asset_biz_id
       FROM doc_media_file f
       LEFT JOIN doc_media_version v ON v.media_file_biz_id = f.biz_id
       ORDER BY f.id, v.id`,
    )
    .all() as unknown as MediaFileRow[]

  const out: InspectedFile[] = []
  const seen = new Set<number>()
  for (const r of rows) {
    const relPath = String(r.rel_path ?? '').trim()
    if (!relPath) continue
    const fileId = Number(r.file_id)
    if (seen.has(fileId)) continue
    seen.add(fileId)
    out.push({
      fileId,
      fileBizId: String(r.file_biz_id ?? ''),
      relPath,
      status: checkFile(root, relPath),
      versionBizId: r.version_biz_id === null ? null : String(r.version_biz_id),
      assetType: r.asset_type === null ? null : String(r.asset_type),
      assetBizId: r.asset_biz_id === null ? null : String(r.asset_biz_id),
    })
  }
  return out
}

function missingOf(files: readonly InspectedFile[]): MissingMediaFile[] {
  return files
    .filter((f) => f.status !== 'ok')
    .map((f) => ({
      relPath: f.relPath,
      versionBizId: f.versionBizId,
      assetType: f.assetType,
      assetBizId: f.assetBizId,
    }))
}

/** 只读核对：查了多少、缺了哪些。**不改任何数据** */
export function verifyMediaFiles(db: DatabaseSync, root: string): MediaVerifyResult {
  const files = inspectMediaFiles(db, root)
  return { checked: files.length, missing: missingOf(files) }
}

/**
 * 核对并写回文件状态（`media.verify` 使用）。
 *
 * 对每个不可用文件：
 *   ① `doc_media_file.status` → file_missing / file_invalid
 *   ② 同一 `local_path` 上「已下载」的任务结果 → `doc_job_result.file_status` 同值
 *   ③ 任务主状态不动（仍是 succeeded）；不重新下载、不重新生成
 */
export function verifyAndMarkMediaFiles(db: DatabaseSync, root: string): MediaVerifyResult {
  const files = inspectMediaFiles(db, root)
  const marked: MediaVerifyMarkedFile[] = []

  for (const f of files) {
    if (f.status === 'ok') continue
    const previous = db
      .prepare(`SELECT status FROM doc_media_file WHERE biz_id = ?`)
      .get(f.fileBizId) as { status?: string } | undefined
    const previousStatus = (previous?.status ?? 'ok') as MediaVerifyMarkedFile['previousStatus']

    const resultsMarked = markResultsFileStatusByPath(
      db,
      f.relPath,
      f.status,
      mainI18n.t(
        f.status === 'file_missing'
          ? 'mainProjectMedia.verify.resultNoteMissing'
          : 'mainProjectMedia.verify.resultNoteInvalid',
        { path: f.relPath },
      ),
      f.fileBizId,
    )

    if (previousStatus !== f.status) {
      withTransaction(db, {
        actor: 'system',
        note: mainI18n.t('mainProjectMedia.verify.checkNote'),
      }, (tx) => {
        db.prepare(`UPDATE doc_media_file SET status = ? WHERE id = ?`).run(f.status, f.fileId)
        tx.record({
          op: 'file-status-check',
          entity: 'doc_media_file',
          entityId: f.fileId,
          before: { rel_path: f.relPath, status: previousStatus },
          after: { rel_path: f.relPath, status: f.status },
          note: mainI18n.t('mainProjectMedia.verify.recordNote'),
        })
      })
    }

    if (previousStatus !== f.status || resultsMarked > 0) {
      marked.push({
        fileBizId: f.fileBizId,
        relPath: f.relPath,
        status: f.status,
        previousStatus,
        resultsMarked,
      })
    }
  }

  return { checked: files.length, missing: missingOf(files), marked }
}
