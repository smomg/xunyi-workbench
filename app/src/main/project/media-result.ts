/**
 * 生成结果的显式保存 —— R-026「生成 ≠ 保存 ≠ 采用」。
 *
 * 任务成功后结果只是一份落盘文件（`doc_media_file`）加一条
 * `doc_job_result.local_path`。用户在工作区点「保存到当前资产 / 当前镜头」
 * 才调这里：校验文件 → 建 `doc_media_version`（候选）→ 写使用关系 → 返回版本。
 *
 * 三条不许越界的线（R-005 / R-026 / R-027）：
 *   ① 保存 = 候选，**不是采用**；采用在 UI-06 / UI-08 做（asset.adopt）
 *   ② 保存 = 可被引用，**不是默认**；默认要用户在 UI-06 单独指定
 *   ③ 同一条结果重复保存**幂等** —— 返回同一个版本，不产生第二版
 *
 * 身份仍是 sha256；`rel_path` 只是别名。这里只读路径去对文件，
 * 不做任何"按路径认文件"的业务判断。
 */

import type { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync, statSync } from 'node:fs'
import type { AssetType, MediaSaveResult } from '@shared/ipc-contract'
import type { AssetReviewStatus } from '@shared/ipc-contract'
import { abs } from './layout.ts'
import { sha256Buffer } from './hash.ts'
import { recordMediaUsage } from './media-usage.ts'
import { createMediaVersion } from './media-version.ts'
import { withTransaction } from '../db/change-log.ts'
import { resolveMediaFile, type MediaFileIdentity } from '../domain/media-file-identity.ts'
import { isRegisteredViewKind } from '../../shared/view-kind.ts'
import mainI18n from '../i18n.ts'

export class MediaResultError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'MediaResultError'
    this.code = code
  }
}

const ASSET_TABLES: Record<AssetType, string> = {
  character: 'doc_character',
  scene: 'doc_scene',
  prop: 'doc_prop',
  shot: 'doc_shot',
}

const ASSET_LABEL_KEY: Record<AssetType, string> = {
  character: 'mainProjectMedia.assetTypes.character',
  scene: 'mainProjectMedia.assetTypes.scene',
  prop: 'mainProjectMedia.assetTypes.prop',
  shot: 'mainProjectMedia.assetTypes.shot',
}

function assetLabelOf(assetType: AssetType): string {
  const key = ASSET_LABEL_KEY[assetType] as string | undefined
  return key ? (mainI18n.t(key as never) as string) : String(assetType)
}

export interface SaveResultInput {
  /** `doc_job_result.biz_id` */
  resultBizId: string
  assetType: AssetType
  assetBizId: string
  /**
   * 用途/视图（R-032）。
   *
   * 不传为空串 —— 这时从结果所属任务快照的 `request_json.viewKind` 取值（生成时定的目标视图），
   * 让「生成 → 待保存 → 保存」整条链路不会把视图丢掉；两处都没有才写空串（未标注）。
   */
  viewKind?: string
}

interface ResultRow {
  id: number
  biz_id: string
  media_type: string
  local_path: string | null
  /** 迁移 49 起：结果直接引用媒体文件身份（优先）；NULL = 旧数据，回退 local_path */
  media_file_biz_id: string | null
  file_status: string
  /** 所属任务（`doc_job`）的请求快照；拿 viewKind 兜底用 */
  request_json: string | null
}

function readResult(db: DatabaseSync, resultBizId: string): ResultRow {
  const row = db
    .prepare(
      `SELECT r.id AS id, r.biz_id AS biz_id, r.media_type AS media_type,
              r.local_path AS local_path, r.media_file_biz_id AS media_file_biz_id,
              r.file_status AS file_status, j.request_json AS request_json
       FROM doc_job_result r
       LEFT JOIN doc_job j ON j.id = r.job_id
       WHERE r.biz_id = ?`,
    )
    .get(resultBizId) as ResultRow | undefined
  if (!row) {
    throw new MediaResultError(
      'resultNotFound',
      mainI18n.t('mainProjectMedia.result.notFound', { id: resultBizId }),
    )
  }
  return row
}

/** 资产主体必须存在（校验第 1 项：当前资产是否存在） */
function assertAssetExists(db: DatabaseSync, assetType: AssetType, assetBizId: string): void {
  const table = ASSET_TABLES[assetType]
  if (!table) {
    throw new MediaResultError(
      'badAssetType',
      mainI18n.t('mainProjectMedia.common.unknownAssetType', { type: assetType }),
    )
  }
  const row = db.prepare(`SELECT 1 AS hit FROM ${table} WHERE biz_id = ?`).get(assetBizId) as
    | { hit?: number }
    | undefined
  if (row?.hit !== 1) {
    throw new MediaResultError(
      'assetNotFound',
      mainI18n.t('mainProjectMedia.result.assetNotFound', {
        label: assetLabelOf(assetType),
        id: assetBizId,
      }),
    )
  }
}

interface CheckedFile {
  file: MediaFileIdentity
  relPath: string
}

/**
 * 文件必须存在、大小与 sha256 与登记一致（R-004「文件有效」）。
 * 任何一项不符都明确报错，绝不把坏文件当正常候选（UI-06 §9.4）。
 */
function checkResultFile(db: DatabaseSync, root: string, result: ResultRow): CheckedFile {
  if (result.file_status !== 'downloaded') {
    throw new MediaResultError(
      'resultNotDownloaded',
      mainI18n.t('mainProjectMedia.result.notDownloadedStatus', {
        id: result.biz_id,
        status: result.file_status,
      }),
    )
  }

  // E-30：优先文件身份（迁移 49 起写入）；NULL 才回退 local_path（过渡期，路径不是身份）。
  // resolveMediaFile 在走路径回退时会写 WARN 日志。
  const linkedFileBizId = String(result.media_file_biz_id ?? '').trim()
  const linkedRelPath = String(result.local_path ?? '').trim()
  if (!linkedFileBizId && !linkedRelPath) {
    throw new MediaResultError(
      'resultNotDownloaded',
      mainI18n.t('mainProjectMedia.result.notDownloadedNoPath', { id: result.biz_id }),
    )
  }

  const resolved = resolveMediaFile(db, {
    bizId: linkedFileBizId || null,
    relPath: linkedRelPath || null,
    allowRelPathFallback: !linkedFileBizId,
  })
  const file = resolved?.file
  if (!file) {
    throw new MediaResultError(
      'fileNotRegistered',
      mainI18n.t('mainProjectMedia.result.fileNotRegistered', {
        ref: linkedFileBizId || linkedRelPath,
      }),
    )
  }
  const relPath = String(file.relPath)
  if (file.lifecycle !== 'active') {
    throw new MediaResultError(
      'fileDeleted',
      mainI18n.t('mainProjectMedia.result.fileDeleted', {
        lifecycle: file.lifecycle,
        path: relPath,
      }),
    )
  }

  const absPath = abs(root, relPath)
  if (!existsSync(absPath)) {
    throw new MediaResultError(
      'fileMissing',
      mainI18n.t('mainProjectMedia.result.fileMissing', { path: relPath }),
    )
  }
  const size = statSync(absPath).size
  if (size <= 0) {
    throw new MediaResultError(
      'fileInvalid',
      mainI18n.t('mainProjectMedia.result.fileEmpty', { path: relPath }),
    )
  }
  if (size !== Number(file.size)) {
    throw new MediaResultError(
      'fileInvalid',
      mainI18n.t('mainProjectMedia.result.fileSizeMismatch', {
        size,
        expected: file.size,
        path: relPath,
      }),
    )
  }
  const sha256 = sha256Buffer(readFileSync(absPath))
  if (sha256 !== file.sha256) {
    throw new MediaResultError(
      'fileInvalid',
      mainI18n.t('mainProjectMedia.result.fileHashMismatch', { path: relPath }),
    )
  }

  const isVideo = String(file.mime).startsWith('video/')
  const isImage = String(file.mime).startsWith('image/')
  if (!isImage && !isVideo) {
    throw new MediaResultError(
      'fileInvalid',
      mainI18n.t('mainProjectMedia.result.fileNotMedia', { mime: file.mime, path: relPath }),
    )
  }
  return { file, relPath }
}

/** 有「用途/视图」维度的资产类型；镜头图片没有这个维度（R-032 只覆盖三类资产） */
const VIEW_ASSET_TYPES = ['character', 'scene', 'prop'] as const
type ViewAssetType = (typeof VIEW_ASSET_TYPES)[number]

function isViewAssetType(assetType: AssetType): assetType is ViewAssetType {
  return (VIEW_ASSET_TYPES as readonly string[]).includes(assetType)
}

/** 任务快照里的目标视图；没有 / 不是对象 / JSON 坏了都当空串（不猜） */
function snapshotViewKind(requestJson: string | null): string {
  try {
    const parsed = JSON.parse(String(requestJson ?? '')) as unknown
    if (!parsed || typeof parsed !== 'object') return ''
    return String((parsed as Record<string, unknown>).viewKind ?? '').trim()
  } catch {
    return ''
  }
}

/**
 * 这次保存写进版本的 `view_kind`（R-032）：
 *
 *   · 请求显式给了 → 按该资产类型的注册表校验，不合法直接报 `badViewKind`；
 *   · 没给 → 回退**该结果所属任务**快照里的 `viewKind`（生成时定的目标视图）；
 *     快照也没有 / 不合法 → 空串（未标注），不替用户猜一个默认视图。
 */
function resolveSaveViewKind(
  input: SaveResultInput,
  result: ResultRow,
  assetType: AssetType,
): string {
  const explicit = String(input.viewKind ?? '').trim()
  if (explicit) {
    if (!isViewAssetType(assetType) || !isRegisteredViewKind(explicit, assetType)) {
      throw new MediaResultError(
        'badViewKind',
        mainI18n.t('mainProjectMedia.result.badViewKind', {
          label: assetLabelOf(assetType),
          view: explicit,
        }),
      )
    }
    return explicit
  }
  const fromJob = snapshotViewKind(result.request_json)
  if (!fromJob) return ''
  if (!isViewAssetType(assetType) || !isRegisteredViewKind(fromJob, assetType)) return ''
  return fromJob
}

interface VersionHit {
  biz_id: string
  version_no: number
  media_file_biz_id: string
  asset_type: string
  asset_biz_id: string
  media_kind: string
  view_kind: string
  review_status: string
  rel_path: string
}

const HIT_SELECT = `SELECT v.biz_id AS biz_id,
                           v.version_no AS version_no,
                           v.media_file_biz_id AS media_file_biz_id,
                           v.asset_type AS asset_type,
                           v.asset_biz_id AS asset_biz_id,
                           v.media_kind AS media_kind,
                           v.view_kind AS view_kind,
                           v.review_status AS review_status,
                           f.rel_path AS rel_path
                    FROM doc_media_version v
                    JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id`

function hitOf(r: VersionHit, reused: boolean): MediaSaveResult {
  return {
    versionBizId: r.biz_id,
    versionNo: Number(r.version_no ?? 0),
    mediaFileBizId: r.media_file_biz_id,
    relPath: r.rel_path,
    mediaKind: r.media_kind === 'video' ? 'video' : 'image',
    reviewStatus: r.review_status as AssetReviewStatus,
    assetType: r.asset_type as AssetType,
    assetBizId: r.asset_biz_id,
    viewKind: String(r.view_kind ?? ''),
    reused,
  }
}

/** 幂等 ①：这条结果之前保存过、且版本还在（没被逻辑删除）→ 返回它 */
function findSavedByResult(db: DatabaseSync, resultBizId: string): VersionHit | null {
  const r = db
    .prepare(
      `SELECT v.biz_id AS biz_id, v.version_no AS version_no,
              v.media_file_biz_id AS media_file_biz_id, v.asset_type AS asset_type,
              v.asset_biz_id AS asset_biz_id, v.media_kind AS media_kind,
              v.view_kind AS view_kind, v.review_status AS review_status,
              f.rel_path AS rel_path
       FROM doc_media_usage u
       JOIN doc_media_version v ON v.biz_id = u.media_version_biz_id
       JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
       WHERE u.target_type = 'result' AND u.target_biz_id = ?
         AND v.deleted_at IS NULL
       ORDER BY u.id
       LIMIT 1`,
    )
    .get(resultBizId) as VersionHit | undefined
  return r ?? null
}

/**
 * 幂等 ②：同一资产下已经有内容相同的未删版本 → 复用。
 *
 * 身份是 `content_hash`（sha256），与 `importImages` 的「同资产同哈希跳过」同一条规则；
 * 复用后仍把这条结果记进 `doc_media_usage(target_type='result')`，下次走幂等 ①。
 */
function findSavedByHash(
  db: DatabaseSync,
  assetType: AssetType,
  assetBizId: string,
  mediaKind: 'image' | 'video',
  sha256: string,
): VersionHit | null {
  const r = db
    .prepare(
      `${HIT_SELECT}
       WHERE v.asset_type = ? AND v.asset_biz_id = ? AND v.media_kind = ?
         AND v.deleted_at IS NULL AND f.sha256 = ?
       ORDER BY v.version_no
       LIMIT 1`,
    )
    .get(assetType, assetBizId, mediaKind, sha256) as VersionHit | undefined
  return r ?? null
}

/**
 * 把一条已下载的任务结果保存成资产/镜头媒体版本（R-026）。
 *
 * 图片 → `candidate`；视频 → `pending_review`（R-029）。
 * 用途/视图：请求显式给的优先（校验注册表），没给就从该结果所属任务快照取（见
 * `resolveSaveViewKind`）—— 「生成 → 待保存 → 保存」不丢 view_kind。
 * 幂等：同一条结果重复保存、或同一资产下已有同哈希的未删版本，都复用已有版本；
 * 新建时写 `doc_media_usage(target_type='result')` 记住来源。
 * 版本号由 `createMediaVersion`（R-046）统一发号，删版本不回收。
 */
export function saveResult(
  db: DatabaseSync,
  root: string,
  input: SaveResultInput,
): MediaSaveResult {
  if (!String(root ?? '').trim()) {
    throw new MediaResultError('badRoot', mainI18n.t('mainProjectMedia.common.rootRequired'))
  }

  const resultBizId = String(input.resultBizId ?? '').trim()
  if (!resultBizId) {
    throw new MediaResultError('badResult', mainI18n.t('mainProjectMedia.result.resultIdRequired'))
  }

  const assetBizId = String(input.assetBizId ?? '').trim()
  if (!assetBizId) {
    throw new MediaResultError('badAsset', mainI18n.t('mainProjectMedia.result.assetIdRequired'))
  }

  const result = readResult(db, resultBizId)
  assertAssetExists(db, input.assetType, assetBizId)
  const { file, relPath } = checkResultFile(db, root, result)

  // 保存 = 确认「这条结果对应这个文件」：结果行还没有文件身份时补写（迁移 49 之前的旧行）
  if (!String(result.media_file_biz_id ?? '').trim()) {
    withTransaction(db, {
      actor: 'system',
      note: mainI18n.t('mainProjectMedia.result.relinkNote'),
    }, (tx) => {
      db.prepare(`UPDATE doc_job_result SET media_file_biz_id = ? WHERE id = ?`)
        .run(file.bizId, result.id)
      tx.record({
        op: 'job-result-media-file',
        entity: 'doc_job_result',
        entityId: result.id,
        before: { media_file_biz_id: null, local_path: result.local_path },
        after: { media_file_biz_id: file.bizId, local_path: result.local_path, rel_path: relPath },
        note: mainI18n.t('mainProjectMedia.result.relinkRecordNote', { id: resultBizId }),
      })
    })
    result.media_file_biz_id = file.bizId
  }

  // 幂等 ①：同一条结果已经保存过就直接返回，不再建第二版
  const savedByResult = findSavedByResult(db, resultBizId)
  if (savedByResult) return hitOf(savedByResult, true)

  const mediaKind = result.media_type === 'video' ? 'video' : 'image'
  const reviewStatus: AssetReviewStatus = mediaKind === 'video' ? 'pending_review' : 'candidate'
  const viewKind = resolveSaveViewKind(input, result, input.assetType)

  // 幂等 ②：同一资产下已有同哈希的未删版本 → 复用它，只补记来源关系
  const savedByHash = findSavedByHash(db, input.assetType, assetBizId, mediaKind, file.sha256)
  if (savedByHash) {
    recordMediaUsage(db, {
      mediaVersionBizId: savedByHash.biz_id,
      targetType: 'result',
      targetBizId: resultBizId,
    })
    return hitOf(savedByHash, true)
  }

  let created = { versionBizId: '', versionNo: 0 }
  withTransaction(db, {
    actor: 'user',
    note: mainI18n.t('mainProjectMedia.result.saveCandidateNote'),
  }, (tx) => {
    created = createMediaVersion(db, {
      mediaFileBizId: file.bizId,
      assetType: input.assetType,
      assetBizId,
      mediaKind,
      viewKind,
      reviewStatus,
      usage: { targetType: 'result', targetBizId: resultBizId },
    })

    tx.record({
      op: 'media-save-result',
      entity: 'doc_media_version',
      before: null,
      after: {
        biz_id: created.versionBizId,
        version_no: created.versionNo,
        media_file: { biz_id: file.bizId, rel_path: relPath, sha256: file.sha256 },
        asset_type: input.assetType,
        asset_biz_id: assetBizId,
        media_kind: mediaKind,
        view_kind: viewKind,
        review_status: reviewStatus,
        result_biz_id: resultBizId,
      },
      note: mainI18n.t('mainProjectMedia.result.saveRecordNote', { id: resultBizId }),
    })
  })

  return {
    versionBizId: created.versionBizId,
    versionNo: created.versionNo,
    mediaFileBizId: file.bizId,
    relPath,
    mediaKind,
    reviewStatus,
    assetType: input.assetType,
    assetBizId,
    viewKind,
    reused: false,
  }
}
