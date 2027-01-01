/**
 * 外部视频导入 —— 《功能设计》9.6 的领域实现。
 *
 * 只做四件事：
 *   ① 校验文件与镜头归属（mp4 / mov；其它明确拒绝并给原因）
 *   ② 复制到 `media/videos/imported/VID_000001.ext`（**不移动原文件**）
 *   ③ 读时长 / 分辨率 —— 本机有 ffprobe 才读，没有或读不出就留 null，**不伪造**
 *   ④ 建 `doc_media_file(source_type='imported')` +
 *      `doc_media_version(asset_type='shot', media_kind='video')`，并写 usage
 *
 * 状态（R-029 视频行）：默认 `pending_review`；`adoptDirectly=true` 时直接
 * `adopted`，但**不设默认**（R-027：采用不自动设默认）。不做转码。
 *
 * 身份是 sha256：同一镜头已有相同内容 → 跳过（不看文件名）。
 * 单个文件失败只拒绝它自己，不影响同批其它文件。
 */

import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
} from 'node:fs'
import { basename, extname } from 'node:path'
import type {
  ImportedVideoRow,
  VideoImportFileOutcome,
  VideoImportResult,
  VideoReviewStatus,
} from '@shared/ipc-contract'
import { probe } from '../adapters/ffmpeg.ts'
import { withTransaction } from '../db/change-log.ts'
import { allocateReadableId } from '../domain/readable-id.ts'
import { relPathTaken } from '../domain/media-file-identity.ts'
import { abs } from './layout.ts'
import { createMediaVersion } from './media-version.ts'
import { transitionReview } from './media-review.ts'
import { VIDEO_REVIEW_STATUSES } from '../../shared/status.ts'
import mainI18n from '../i18n.ts'

export class VideoImportError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'VideoImportError'
    this.code = code
  }
}

/** 9.6：只收常见 MP4 / MOV */
const VIDEO_EXT = new Set(['.mp4', '.mov'])

const MIME_BY_EXT: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
}

/** 9.6 的落点：外部导入与生成结果（media/videos/shots）分开 */
const IMPORTED_DIR = 'media/videos/imported'

interface ShotRow {
  biz_id: string
  episode_biz_id: string
}

function readShot(db: DatabaseSync, shotBizId: string): ShotRow {
  const row = db
    .prepare(
      `SELECT biz_id, episode_biz_id FROM doc_shot
       WHERE biz_id = ? AND deleted_at IS NULL LIMIT 1`,
    )
    .get(shotBizId) as ShotRow | undefined
  if (!row) {
    throw new VideoImportError(
      'shotNotFound',
      mainI18n.t('mainProjectMedia.videoImport.shotNotFound', { id: shotBizId }),
    )
  }
  return row
}

function assertEpisode(db: DatabaseSync, episodeBizId: string): void {
  const row = db
    .prepare(`SELECT 1 AS hit FROM doc_episode WHERE biz_id = ? AND deleted_at IS NULL LIMIT 1`)
    .get(episodeBizId) as { hit?: number } | undefined
  if (!row) {
    throw new VideoImportError(
      'episodeNotFound',
      mainI18n.t('mainProjectMedia.videoImport.episodeNotFound', { id: episodeBizId }),
    )
  }
}

/**
 * 同一镜头是否已有相同内容（sha256）的视频版本。
 * 不看文件名 —— 身份是内容（项目约定）。
 */
function hasSameContentForShot(
  db: DatabaseSync,
  sha256: string,
  shotBizId: string,
): boolean {
  const row = db
    .prepare(
      `SELECT 1 AS hit
       FROM doc_media_version v
       JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
       WHERE f.sha256 = ? AND v.asset_type = 'shot' AND v.asset_biz_id = ?
       LIMIT 1`,
    )
    .get(sha256, shotBizId) as { hit?: number } | undefined
  return row?.hit === 1
}

/** 流式求哈希：视频可能有几百 MB，不整段读进内存 */
function sha256OfFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(file)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

interface ProbeMeta {
  duration: number | null
  width: number | null
  height: number | null
}

/**
 * 读规格（9.6「能够读取时获取时长、分辨率」）。
 * ffprobe 不存在 / 不是视频 / 输出不可解析 → 全部 null，**导入照常成功**，
 * 不报错、不编造数值。
 */
async function probeMeta(file: string): Promise<ProbeMeta> {
  try {
    const summary = await probe(file)
    const width = summary.video?.width ?? 0
    const height = summary.video?.height ?? 0
    return {
      duration: Number.isFinite(summary.durationSec) && summary.durationSec > 0
        ? summary.durationSec
        : null,
      width: width > 0 ? width : null,
      height: height > 0 ? height : null,
    }
  } catch {
    return { duration: null, width: null, height: null }
  }
}

function reviewStatusOf(raw: string): VideoReviewStatus {
  return (VIDEO_REVIEW_STATUSES as readonly string[]).includes(raw)
    ? (raw as VideoReviewStatus)
    : 'pending_review'
}

interface PendingFile {
  /** 输入 files 里的下标，用来按选择顺序输出结果 */
  index: number
  src: string
  ext: string
  fileName: string
  size: number
  sha256: string
  meta: ProbeMeta
}

export interface ImportVideosInput {
  episodeBizId: string
  shotBizId: string
  /** Main 进程选好的文件绝对路径（Renderer 不碰 fs） */
  files: string[]
  /** true = 建版本时直接 adopted（仍不设默认） */
  adoptDirectly?: boolean
}

/**
 * 导入外部视频。返回三项统计 + 逐文件结果（对话框逐行显示）。
 * 每个成功文件一条 `doc_media_file` + 一条 `doc_media_version` + 一条 shot usage。
 */
export async function importVideos(
  db: DatabaseSync,
  root: string,
  input: ImportVideosInput,
): Promise<VideoImportResult> {
  if (!String(root ?? '').trim()) {
    throw new VideoImportError('badRoot', mainI18n.t('mainProjectMedia.common.rootRequired'))
  }
  const episodeBizId = String(input.episodeBizId ?? '').trim()
  const shotBizId = String(input.shotBizId ?? '').trim()
  if (!episodeBizId) {
    throw new VideoImportError(
      'badEpisode',
      mainI18n.t('mainProjectMedia.videoImport.episodeIdRequired'),
    )
  }
  if (!shotBizId) {
    throw new VideoImportError(
      'badShot',
      mainI18n.t('mainProjectMedia.videoImport.shotIdRequired'),
    )
  }

  assertEpisode(db, episodeBizId)
  const shot = readShot(db, shotBizId)
  if (String(shot.episode_biz_id) !== episodeBizId) {
    throw new VideoImportError(
      'shotNotInEpisode',
      mainI18n.t('mainProjectMedia.videoImport.shotNotInEpisode', {
        shot: shotBizId,
        episode: episodeBizId,
        actual: String(shot.episode_biz_id),
      }),
    )
  }

  const files = (input.files ?? []).map((f) => String(f ?? '').trim()).filter(Boolean)
  if (files.length === 0) {
    throw new VideoImportError('noFiles', mainI18n.t('mainProjectMedia.videoImport.noFiles'))
  }

  const outcomes: (VideoImportFileOutcome | null)[] = new Array(files.length).fill(null)
  const seenSha = new Map<string, string>()
  const pending: PendingFile[] = []

  for (let i = 0; i < files.length; i += 1) {
    const src = files[i]!
    const name = basename(src)
    const ext = extname(src).toLowerCase()

    if (!VIDEO_EXT.has(ext)) {
      outcomes[i] = {
        file: name,
        status: 'rejected',
        reason: mainI18n.t('mainProjectMedia.videoImport.unsupportedFormat', {
          ext: ext || mainI18n.t('mainProjectMedia.common.noExtension'),
        }),
        versionBizId: null,
      }
      continue
    }
    if (!existsSync(src)) {
      outcomes[i] = {
        file: name,
        status: 'rejected',
        reason: mainI18n.t('mainProjectMedia.videoImport.fileNotFound'),
        versionBizId: null,
      }
      continue
    }
    let size = 0
    try {
      const st = statSync(src)
      if (!st.isFile()) {
        outcomes[i] = {
          file: name,
          status: 'rejected',
          reason: mainI18n.t('mainProjectMedia.videoImport.notFile'),
          versionBizId: null,
        }
        continue
      }
      size = st.size
    } catch (e) {
      outcomes[i] = {
        file: name,
        status: 'rejected',
        reason: mainI18n.t('mainProjectMedia.videoImport.readFailed', {
          error: (e as Error).message,
        }),
        versionBizId: null,
      }
      continue
    }
    if (size <= 0) {
      outcomes[i] = {
        file: name,
        status: 'rejected',
        reason: mainI18n.t('mainProjectMedia.videoImport.emptyFile'),
        versionBizId: null,
      }
      continue
    }

    let sha256 = ''
    try {
      sha256 = await sha256OfFile(src)
    } catch (e) {
      outcomes[i] = {
        file: name,
        status: 'rejected',
        reason: mainI18n.t('mainProjectMedia.videoImport.readFailed', {
          error: (e as Error).message,
        }),
        versionBizId: null,
      }
      continue
    }

    const firstSame = seenSha.get(sha256)
    if (firstSame !== undefined) {
      outcomes[i] = {
        file: name,
        status: 'skipped',
        reason: mainI18n.t('mainProjectMedia.videoImport.duplicateInBatch', {
          name: firstSame,
        }),
        versionBizId: null,
      }
      continue
    }
    seenSha.set(sha256, name)

    if (hasSameContentForShot(db, sha256, shotBizId)) {
      outcomes[i] = {
        file: name,
        status: 'skipped',
        reason: mainI18n.t('mainProjectMedia.videoImport.duplicateForShot'),
        versionBizId: null,
      }
      continue
    }

    const meta = await probeMeta(src)
    pending.push({ index: i, src, ext, fileName: name, size, sha256, meta })
  }

  if (pending.length > 0) {
    const destRelDir = IMPORTED_DIR
    mkdirSync(abs(root, destRelDir), { recursive: true })
    const adoptDirectly = Boolean(input.adoptDirectly)
    // 新建版本一律 pending_review；「导入即采用」也必须走 transitionReview（审核状态唯一入口）
    const reviewStatus: VideoReviewStatus = 'pending_review'

    for (const p of pending) {
      let destAbs = ''
      try {
        // 身份 = sha256（迁移 48 起全库唯一）：同内容已登记就复用文件行，
        // 只给当前镜头建新版本；不复制第二份文件。
        const existing = db
          .prepare(
            `SELECT biz_id, rel_path FROM doc_media_file
              WHERE sha256 = ? AND lifecycle <> 'deleted'
              ORDER BY id LIMIT 1`,
          )
          .get(p.sha256) as { biz_id?: string; rel_path?: string } | undefined

        let relPath = ''
        let fileBizId = ''
        let copiedNow = false
        if (existing?.biz_id) {
          fileBizId = String(existing.biz_id)
          relPath = String(existing.rel_path ?? '')
        } else {
          // E-32：可读 ID 从统一发号器取；路径冲突时继续取下一个号（绝不覆盖）
          fileBizId = allocateReadableId(db, 'VID')
          relPath = `${destRelDir}/${fileBizId}${p.ext}`
          while (relPathTaken(db, relPath) || existsSync(abs(root, relPath))) {
            fileBizId = allocateReadableId(db, 'VID')
            relPath = `${destRelDir}/${fileBizId}${p.ext}`
          }
          destAbs = abs(root, relPath)
          copyFileSync(p.src, destAbs)
          copiedNow = true
        }
        const now = Date.now()
        let created = { versionBizId: '', versionNo: 0 }

        withTransaction(db, {
          actor: 'user',
          note: mainI18n.t('mainProjectMedia.videoImport.importNote'),
        }, (tx) => {
          if (copiedNow) {
            db.prepare(
              `INSERT INTO doc_media_file(
                 biz_id, rel_path, file_name, mime, size, sha256, source_type,
                 lifecycle, status, duration_sec, width, height, created_at
               ) VALUES(?,?,?,?,?,?, 'imported', 'active', 'ok', ?,?,?,?)`,
            ).run(
              fileBizId,
              relPath,
              p.fileName,
              MIME_BY_EXT[p.ext] ?? 'video/mp4',
              p.size,
              p.sha256,
              p.meta.duration,
              p.meta.width,
              p.meta.height,
              now,
            )
          }

          // R-046：媒体版本唯一入口（MV_ 可读 ID + 版本号 + 镜头使用关系）
          created = createMediaVersion(db, {
            mediaFileBizId: fileBizId,
            assetType: 'shot',
            assetBizId: shotBizId,
            mediaKind: 'video',
            viewKind: '',
            reviewStatus,
            usage: { targetType: 'shot', targetBizId: shotBizId },
          })
          const versionBizId = created.versionBizId

          if (adoptDirectly) {
            transitionReview(db, versionBizId, 'adopt', {
              op: 'media-adopt',
              note: mainI18n.t('mainProjectMedia.videoImport.adoptNote'),
            })
          }

          tx.record({
            op: 'media-import',
            entity: 'doc_media_version',
            before: null,
            after: {
              biz_id: versionBizId,
              version_no: created.versionNo,
              media_file: {
                biz_id: fileBizId,
                rel_path: relPath,
                file_name: p.fileName,
                sha256: p.sha256,
                duration_sec: p.meta.duration,
                width: p.meta.width,
                height: p.meta.height,
              },
              asset_type: 'shot',
              asset_biz_id: shotBizId,
              media_kind: 'video',
              review_status: adoptDirectly ? 'adopted' : 'pending_review',
              adopt_directly: adoptDirectly,
            },
            note: mainI18n.t('mainProjectMedia.videoImport.recordNote', { file: p.fileName }),
          })
        })

        outcomes[p.index] = {
          file: p.fileName,
          status: 'imported',
          reason: null,
          versionBizId: created.versionBizId,
        }
      } catch (e) {
        // 事务已回滚；磁盘副本也要清掉（不留半成功记录）
        if (destAbs) rmSync(destAbs, { force: true })
        outcomes[p.index] = {
          file: p.fileName,
          status: 'rejected',
          reason: mainI18n.t('mainProjectMedia.videoImport.importFailed', {
            error: (e as Error).message,
          }),
          versionBizId: null,
        }
      }
    }
  }

  const files2 = outcomes.filter((o): o is VideoImportFileOutcome => o !== null)
  const rejected = files2
    .filter((o) => o.status === 'rejected')
    .map((o) => ({
      file: o.file,
      reason: o.reason ?? mainI18n.t('mainProjectMedia.videoImport.unknownReason'),
    }))
  return {
    imported: files2.filter((o) => o.status === 'imported').length,
    skipped: files2.filter((o) => o.status === 'skipped').length,
    rejected,
    files: files2,
  }
}

interface ImportedRow {
  version_biz_id: string
  media_file_biz_id: string
  rel_path: string
  file_name: string
  size: number
  sha256: string
  duration_sec: number | null
  width: number | null
  height: number | null
  review_status: string
  created_at: number
}

/**
 * 读这一镜外部导入的视频（不含逻辑删除）。
 * 生成结果仍走 `videoGen.results`，两边不混：外部导入没有任务。
 */
export function listImportedVideos(db: DatabaseSync, shotBizId: string): ImportedVideoRow[] {
  readShot(db, shotBizId)
  const rows = db
    .prepare(
      `SELECT v.biz_id AS version_biz_id,
              v.media_file_biz_id AS media_file_biz_id,
              v.review_status AS review_status,
              v.created_at AS created_at,
              f.rel_path AS rel_path,
              f.file_name AS file_name,
              f.size AS size,
              f.sha256 AS sha256,
              f.duration_sec AS duration_sec,
              f.width AS width,
              f.height AS height
       FROM doc_media_version v
       JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
       WHERE v.asset_type = 'shot' AND v.asset_biz_id = ?
         AND v.media_kind = 'video'
         AND f.source_type = 'imported'
         AND f.lifecycle = 'active'
         AND v.deleted_at IS NULL
       ORDER BY v.id`,
    )
    .all(shotBizId) as unknown as ImportedRow[]

  return rows.map((r) => ({
    versionBizId: String(r.version_biz_id),
    mediaFileBizId: String(r.media_file_biz_id),
    relPath: String(r.rel_path),
    fileName: String(r.file_name),
    size: Number(r.size),
    sha256: String(r.sha256),
    duration: r.duration_sec === null ? null : Number(r.duration_sec),
    width: r.width === null ? null : Number(r.width),
    height: r.height === null ? null : Number(r.height),
    reviewStatus: reviewStatusOf(String(r.review_status)),
    createdAt: Number(r.created_at),
  }))
}
