/**
 * 待保存的生成结果 —— R-026「生成 ≠ 保存 ≠ 采用」的**只读**一侧。
 *
 * 生成任务跑完只把文件落盘（`doc_media_file` + `doc_job_result`），不会自动建
 * `doc_media_version`。资产工作台点开一个资产时，要能把「刚生成好、还没保存」的图
 * 直接摆出来，让用户就地保存；保存本身仍走 `media.saveResult`（`project/media-result.ts`）。
 *
 * 判定口径（缺一不可）：
 *   ① `doc_job.kind = 'image'`；
 *   ② 任务请求快照的 `assetType` / `assetBizId` 指向当前资产；
 *   ③ 结果已下载：`doc_job_result.file_status = 'downloaded'`；
 *   ④ 这份文件在该资产下**没有** `doc_media_version` 行 —— 只要曾经（含后来被逻辑删除的）
 *      保存成过版本，就不再算「待保存」：删掉一张候选不会让它退回待保存区。
 *      这里按 (asset_type, asset_biz_id) 限定，同一份内容在别的资产下有版本不算「已保存到本资产」。
 *
 * 除只读展示用的字段外，还带回任务快照记的**目标用途/视图**
 * （`doc_job.request_json.viewKind`，经注册表校验）；资产页保存这张结果时把它原样
 * 传给 `media.saveResult`，不再出现「保存后 view_kind 是空串」。
 *
 * 只读：不写任何表、不建版本。查询优先用 `json_extract`；SQLite 没编进 JSON1 时
 * 退到「读出快照在内存里解析再过滤」，两种路径结果一致（见 `canJsonExtract`）。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { AssetPendingResult, AssetType } from '@shared/ipc-contract'
import { FILE_STATUSES } from '../../shared/status.ts'
import type { FileStatus } from '../../shared/status.ts'
import { isRegisteredViewKind } from '../../shared/view-kind.ts'

interface PendingRow {
  result_biz_id: string
  job_biz_id: string
  local_path: string | null
  media_file_biz_id: string | null
  /** 任务快照里的目标用途/视图（JSON1 路径由 SQL 取，退路在内存里填） */
  view_kind?: string | null
  file_status: string
  created_at: number
}

/**
 * 已确认能跑 `json_extract` 的连接。
 *
 * SQLite 3.38+ 默认编进 JSON1，但库是外部依赖：探测一次记下来，
 * 探不到就走 JS 解析快照（不因为缺扩展让整个详情读不出来）。
 */
const jsonExtractReady = new WeakSet<DatabaseSync>()

function canJsonExtract(db: DatabaseSync): boolean {
  if (jsonExtractReady.has(db)) return true
  try {
    const row = db
      .prepare(`SELECT json_extract('{"assetType":"character"}', '$.assetType') AS v`)
      .get() as { v?: unknown } | undefined
    if (row?.v === 'character') {
      jsonExtractReady.add(db)
      return true
    }
  } catch {
    /* 没有 JSON1：走下面的内存解析路径 */
  }
  return false
}

const PENDING_SELECT = `
  SELECT r.biz_id AS result_biz_id,
         j.biz_id AS job_biz_id,
         COALESCE(f.rel_path, r.local_path) AS local_path,
         r.media_file_biz_id AS media_file_biz_id,
         r.file_status AS file_status,
         r.created_at AS created_at`

/**
 * 公共来源 + 过滤（与 SELECT 列分开，无 JSON1 的路径要额外带 `request_json`）：
 *   · 只认 image 任务、只认已下载结果；
 *   · 这份文件在该资产下没有任何 `doc_media_version`（含已逻辑删除的）→ 才算待保存。
 *
 * 两个占位符都是 (assetType, assetBizId)。
 */
const PENDING_SOURCE = `
    FROM doc_job_result r
    JOIN doc_job j ON j.id = r.job_id
    LEFT JOIN doc_media_file f ON f.biz_id = r.media_file_biz_id
   WHERE j.kind = 'image'
     AND r.file_status = 'downloaded'
     AND NOT EXISTS (
           SELECT 1 FROM doc_media_version v
            WHERE v.media_file_biz_id = r.media_file_biz_id
              AND v.asset_type = ?
              AND v.asset_biz_id = ?
         )`

/** 走 `json_extract` 的查询：资产过滤交给 SQL，目标视图一并取回 */
function queryWithJson(
  db: DatabaseSync,
  assetType: AssetType,
  assetBizId: string,
): PendingRow[] {
  return db
    .prepare(
      `${PENDING_SELECT},
              json_extract(j.request_json, '$.viewKind') AS view_kind${PENDING_SOURCE}
         AND json_extract(j.request_json, '$.assetType') = ?
         AND json_extract(j.request_json, '$.assetBizId') = ?
       ORDER BY r.id DESC`,
    )
    .all(assetType, assetBizId, assetType, assetBizId) as unknown as PendingRow[]
}

/**
 * 没有 JSON1 时的退路：SQL 里不按快照过滤（只保留常量条件），
 * 把 `request_json` 读出来在内存里解析后比对。快照解析失败的行直接跳过。
 */
function queryWithoutJson(
  db: DatabaseSync,
  assetType: AssetType,
  assetBizId: string,
): PendingRow[] {
  const rows = db
    .prepare(
      `${PENDING_SELECT}, j.request_json AS request_json${PENDING_SOURCE}
       ORDER BY r.id DESC`,
    )
    .all(assetType, assetBizId) as unknown as (PendingRow & { request_json?: string | null })[]
  const out: PendingRow[] = []
  for (const r of rows) {
    let req: Record<string, unknown>
    try {
      const parsed = JSON.parse(String(r.request_json ?? '')) as unknown
      if (!parsed || typeof parsed !== 'object') continue
      req = parsed as Record<string, unknown>
    } catch {
      continue
    }
    if (String(req.assetType ?? '') !== assetType) continue
    if (String(req.assetBizId ?? '') !== assetBizId) continue
    out.push({ ...r, view_kind: String(req.viewKind ?? '') })
  }
  return out
}

function fileStatusOf(raw: unknown): FileStatus {
  const s = String(raw ?? '')
  return (FILE_STATUSES as readonly string[]).includes(s) ? (s as FileStatus) : 'not_downloaded'
}

/**
 * 任务快照里的目标视图 → 该资产的合法视图；校验注册表。
 *
 * 镜头图片没有视图维度（UI-08 走另一套），资产类型未知 / 视图不在注册表 → 空串（未标注），
 * 不把脏值透给界面，也不在这里猜默认视图。
 */
function viewKindOf(raw: unknown, assetType: AssetType): string {
  const kind = String(raw ?? '').trim()
  if (!kind) return ''
  if (assetType !== 'character' && assetType !== 'scene' && assetType !== 'prop') return ''
  return isRegisteredViewKind(kind, assetType) ? kind : ''
}

/**
 * 该资产下「已下载、还没保存成候选版本」的图片结果（新生成的在前）。
 *
 * 纯读：调用方（`assetDetail` / 界面）拿到后决定展示与保存；这里不建版本、不改状态。
 */
export function readPendingResults(
  db: DatabaseSync,
  req: { assetType: AssetType; assetBizId: string },
): AssetPendingResult[] {
  const assetType = String(req.assetType ?? '').trim() as AssetType
  const assetBizId = String(req.assetBizId ?? '').trim()
  if (!assetType || !assetBizId) return []

  const rows = canJsonExtract(db)
    ? queryWithJson(db, assetType, assetBizId)
    : queryWithoutJson(db, assetType, assetBizId)

  return rows.map((r) => ({
    resultBizId: String(r.result_biz_id ?? ''),
    jobBizId: String(r.job_biz_id ?? ''),
    localPath: r.local_path === null || r.local_path === undefined || r.local_path === ''
      ? null
      : String(r.local_path),
    mediaFileBizId: r.media_file_biz_id === null || r.media_file_biz_id === undefined
      ? null
      : String(r.media_file_biz_id),
    viewKind: viewKindOf(r.view_kind, assetType),
    fileStatus: fileStatusOf(r.file_status),
    createdAt: Number(r.created_at ?? 0),
  }))
}
