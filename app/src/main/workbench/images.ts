/**
 * UI-08 镜头图片与视频入口。
 *
 * 采用 / 撤销采用 / 删除的规则（界面设计讨论9.txt §5.6–5.7 / R-027 / R-033 / R-035）：
 *   · 只有 adopted 能设为「当前使用图片」；
 *   · 撤销采用回到 candidate，不删文件；若它正是当前使用图片，指针清空；
 *   · 删除是逻辑删除；**被历史任务引用**（doc_media_usage target_type='job'）时拒绝删除；
 *   · 生成结果不会自动采用、自动设为当前使用（R-026）。
 */

import type { DatabaseSync } from 'node:sqlite'
import type {
  AssetType,
  AssetVersionChange,
  JobStatus,
  WorkbenchAssetRefPick,
  WorkbenchAssetRefRow,
  WorkbenchImageParams,
  WorkbenchVideoContext,
  WorkbenchVideoEntry,
} from '@shared/ipc-contract'
import { JOB_STATUS_LABEL } from '../../shared/status.ts'
import { withTransaction } from '../db/change-log.ts'
import { readVersions } from '../project/media-assets.ts'
import { transitionReview } from '../project/media-review.ts'
import { resolveShotVoice } from '../project/voice.ts'
import { defaultViewKind } from '../../shared/view-kind.ts'
import { isShotDurationMissing } from '../../shared/shot-rules.ts'
import { WorkbenchError, readShotPrompts } from './shots.ts'
import { episodeLabel, sceneLabel, shotLabel } from './tree.ts'
import mainI18n from '../i18n.ts'

interface ShotRow {
  biz_id: string
  episode_biz_id: string
  scene_occurrence_biz_id: string | null
  scene_biz_id: string | null
  shot_number: number
  shot_description: string | null
  shot_size: string | null
  camera_angle: string | null
  camera_movement: string | null
  dialogue: string | null
  sound_note: string | null
  character_action: string | null
  duration: number | null
  current_use_media_version_biz_id: string | null
}

interface VersionRow {
  biz_id: string
  media_file_biz_id: string
  asset_type: string
  asset_biz_id: string
  media_kind: string
  review_status: string
  is_default: number
  deleted_at: number | null
  rel_path: string
  file_name: string
  mime: string
  sha256: string
  lifecycle: string
  created_at: number
}

function getShot(db: DatabaseSync, shotBizId: string): ShotRow {
  const row = db
    .prepare(`SELECT * FROM doc_shot WHERE biz_id = ? AND deleted_at IS NULL LIMIT 1`)
    .get(shotBizId) as ShotRow | undefined
  if (!row) {
    throw new WorkbenchError(
      'shotNotFound',
      mainI18n.t('mainWorkbenchOps.shared.shotNotFound', { shotBizId }),
    )
  }
  return row
}

function getVersion(db: DatabaseSync, versionBizId: string): VersionRow {
  const row = db
    .prepare(
      `SELECT v.biz_id, v.media_file_biz_id, v.asset_type, v.asset_biz_id,
              v.media_kind, v.review_status, v.is_default, v.deleted_at, v.created_at,
              f.rel_path, f.file_name, f.mime, f.sha256, f.lifecycle
       FROM doc_media_version v
       JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
       WHERE v.biz_id = ?`,
    )
    .get(versionBizId) as VersionRow | undefined
  if (!row) {
    throw new WorkbenchError(
      'versionNotFound',
      mainI18n.t('mainWorkbenchOps.shared.imageVersionNotFound', { versionBizId }),
    )
  }
  return row
}

/** 已删除 = deleted_at 有值（迁移 44 起唯一删除标记；review_status='deleted' 只是冗余标记） */
function isDeleted(v: VersionRow): boolean {
  return v.deleted_at !== null && v.deleted_at !== undefined
}

function changeOf(v: VersionRow): AssetVersionChange {
  return {
    versionBizId: v.biz_id,
    reviewStatus: (v.review_status as AssetVersionChange['reviewStatus']) ?? 'candidate',
    isDefault: Number(v.is_default) === 1,
  }
}

function assertShotImage(v: VersionRow, shotBizId: string): void {
  if (v.asset_type !== 'shot' || v.asset_biz_id !== shotBizId) {
    throw new WorkbenchError(
      'versionNotShot',
      mainI18n.t('mainWorkbenchOps.images.versionNotOwnedByShot', {
        versionBizId: v.biz_id,
        shotBizId,
        assetType: v.asset_type,
        assetBizId: v.asset_biz_id,
      }),
    )
  }
  if (v.media_kind !== 'image') {
    throw new WorkbenchError(
      'versionNotImage',
      mainI18n.t('mainWorkbenchOps.images.versionNotImageWithKind', {
        versionBizId: v.biz_id,
        mediaKind: v.media_kind,
      }),
    )
  }
  if (v.lifecycle !== 'active') {
    throw new WorkbenchError(
      'versionFileGone',
      mainI18n.t('mainWorkbenchOps.images.versionFileUnavailable', {
        versionBizId: v.biz_id,
        lifecycle: v.lifecycle,
      }),
    )
  }
}

/** 只有已采用的图片才能设为当前使用（UI-08 §5.7） */
export function setCurrentUse(
  db: DatabaseSync,
  req: { shotBizId: string; versionBizId: string },
): { currentUseMediaVersionBizId: string | null } {
  const shot = getShot(db, req.shotBizId)
  const v = getVersion(db, req.versionBizId)
  assertShotImage(v, req.shotBizId)
  if (v.review_status !== 'adopted') {
    throw new WorkbenchError(
      'notAdopted',
      mainI18n.t('mainWorkbenchOps.images.setCurrentRequiresAdopted', {
        reviewStatus: v.review_status,
      }),
    )
  }

  withTransaction(db, { actor: 'user', note: mainI18n.t('mainWorkbenchOps.images.noteSetCurrentUse') }, (tx) => {
    db.prepare(
      `UPDATE doc_shot SET current_use_media_version_biz_id = ?, updated_at = ? WHERE biz_id = ?`,
    ).run(v.biz_id, Date.now(), String(shot.biz_id))
    tx.record({
      op: 'workbench-set-current-use',
      entity: 'doc_shot',
      before: { current_use_media_version_biz_id: shot.current_use_media_version_biz_id },
      after: { current_use_media_version_biz_id: v.biz_id },
      note: mainI18n.t('mainWorkbenchOps.images.recordSetCurrentUse'),
    })
  })
  return { currentUseMediaVersionBizId: v.biz_id }
}

export function clearCurrentUse(
  db: DatabaseSync,
  req: { shotBizId: string },
): { currentUseMediaVersionBizId: null } {
  const shot = getShot(db, req.shotBizId)
  if (shot.current_use_media_version_biz_id) {
    withTransaction(db, { actor: 'user', note: mainI18n.t('mainWorkbenchOps.images.noteClearCurrentUse') }, (tx) => {
      db.prepare(
        `UPDATE doc_shot SET current_use_media_version_biz_id = NULL, updated_at = ? WHERE biz_id = ?`,
      ).run(Date.now(), String(shot.biz_id))
      tx.record({
        op: 'workbench-clear-current-use',
        entity: 'doc_shot',
        before: { current_use_media_version_biz_id: shot.current_use_media_version_biz_id },
        after: { current_use_media_version_biz_id: null },
      })
    })
  }
  return { currentUseMediaVersionBizId: null }
}

/**
 * 撤销采用：adopted → candidate。
 * 不删文件、不删历史任务；若这一版是某些镜头的「当前使用图片」，指针一并清空。
 */
export function unadoptImage(db: DatabaseSync, req: { versionBizId: string }): AssetVersionChange {
  const v = getVersion(db, req.versionBizId)
  if (v.media_kind !== 'image') {
    throw new WorkbenchError(
      'versionNotImage',
      mainI18n.t('mainWorkbenchOps.shared.versionNotImage', { versionBizId: v.biz_id }),
    )
  }
  if (v.asset_type !== 'shot') {
    throw new WorkbenchError(
      'versionNotShot',
      mainI18n.t('mainWorkbenchOps.images.unadoptImageOnly'),
    )
  }
  if (isDeleted(v)) {
    throw new WorkbenchError(
      'versionDeleted',
      mainI18n.t('mainWorkbenchOps.images.versionDeletedUnadopt', { versionBizId: v.biz_id }),
    )
  }
  if (v.review_status !== 'adopted') {
    return changeOf(v)
  }

  withTransaction(db, { actor: 'user', note: mainI18n.t('mainWorkbenchOps.images.noteUnadopt') }, () => {
    // 审核状态只经 transitionReview（仅镜头图片 adopted → candidate，UI-08）
    transitionReview(db, v.biz_id, 'unadopt', {
      op: 'workbench-unadopt-image',
      note: mainI18n.t('mainWorkbenchOps.images.recordUnadopt'),
    })
    db.prepare(
      `DELETE FROM doc_media_usage WHERE media_version_biz_id = ? AND target_type IN ('asset','shot')`,
    ).run(v.biz_id)
    db.prepare(
      `UPDATE doc_shot SET current_use_media_version_biz_id = NULL, updated_at = ?
       WHERE current_use_media_version_biz_id = ?`,
    ).run(Date.now(), v.biz_id)
  })
  return { versionBizId: v.biz_id, reviewStatus: 'candidate', isDefault: false }
}

/**
 * 删除镜头图片（逻辑删除）。
 * 被历史任务引用时拒绝 —— 界面显示原因，文件与版本保持可追溯（R-010 / §17.3）。
 */
  export function deleteImage(db: DatabaseSync, req: { versionBizId: string }): AssetVersionChange {
  const v = getVersion(db, req.versionBizId)
  if (v.media_kind !== 'image') {
    throw new WorkbenchError(
      'versionNotImage',
      mainI18n.t('mainWorkbenchOps.shared.versionNotImage', { versionBizId: v.biz_id }),
    )
  }
  if (v.asset_type !== 'shot') {
    throw new WorkbenchError(
      'versionNotShot',
      mainI18n.t('mainWorkbenchOps.images.deleteImageOnly'),
    )
  }
  if (isDeleted(v)) return changeOf(v)

  const ref = db
    .prepare(
      `SELECT COUNT(*) AS n FROM doc_media_usage
       WHERE media_version_biz_id = ? AND target_type = 'job'`,
    )
    .get(v.biz_id) as { n?: number } | undefined
  const jobRef = Number(ref?.n ?? 0)
  if (jobRef > 0) {
    throw new WorkbenchError(
      'imageReferencedByJob',
      mainI18n.t('mainWorkbenchOps.images.imageReferencedByJob', {
        versionBizId: v.biz_id,
        count: jobRef,
      }),
    )
  }

  withTransaction(db, { actor: 'user', note: mainI18n.t('mainWorkbenchOps.images.noteDeleteImage') }, () => {
    // 审核状态只经 transitionReview（候选/已采用 → deleted）
    transitionReview(db, v.biz_id, 'delete', {
      op: 'workbench-delete-image',
      note: mainI18n.t('mainWorkbenchOps.images.recordDeleteImage'),
    })
    db.prepare(
      `DELETE FROM doc_media_usage WHERE media_version_biz_id = ? AND target_type IN ('asset','shot')`,
    ).run(v.biz_id)
    db.prepare(
      `UPDATE doc_shot SET current_use_media_version_biz_id = NULL, updated_at = ?
       WHERE current_use_media_version_biz_id = ?`,
    ).run(Date.now(), v.biz_id)
  })
    return { versionBizId: v.biz_id, reviewStatus: 'deleted', isDefault: false }
  }

  /**
   * 删除镜头视频（逻辑删除）。外部导入与已保存的生成结果共用。
   * 不删文件 / 任务历史；保留 result 来源关系用于追溯，只解除业务引用。
   */
  export function deleteVideo(db: DatabaseSync, req: { versionBizId: string }): AssetVersionChange {
    const v = getVersion(db, req.versionBizId)
    if (v.media_kind !== 'video') {
      throw new WorkbenchError(
        'versionNotVideo',
        mainI18n.t('mainWorkbenchOps.images.versionNotVideo', { versionBizId: v.biz_id }),
      )
    }
    if (v.asset_type !== 'shot') {
      throw new WorkbenchError(
        'versionNotShot',
        mainI18n.t('mainWorkbenchOps.images.deleteVideoOnly'),
      )
    }
    if (isDeleted(v)) return changeOf(v)

    withTransaction(db, { actor: 'user', note: mainI18n.t('mainWorkbenchOps.images.noteDeleteVideo') }, () => {
      // 审核状态只经 transitionReview（视频 * → deleted，同时清默认位）
      transitionReview(db, v.biz_id, 'delete', {
        op: 'workbench-delete-video',
        note: mainI18n.t('mainWorkbenchOps.images.recordDeleteVideo'),
      })
      db.prepare(
        `DELETE FROM doc_media_usage WHERE media_version_biz_id = ? AND target_type IN ('asset','shot')`,
      ).run(v.biz_id)
    })
    return { versionBizId: v.biz_id, reviewStatus: 'deleted', isDefault: false }
  }

/**
 * 查看生成参数：按**使用关系**反查（R-046：不 JOIN rel_path）。
 *   版本 → usage(target_type='result') → `doc_job_result` → `doc_job` 的请求快照。
 * 导入图没有来源任务，返回 null。
 */
export function imageParams(
  db: DatabaseSync,
  req: { versionBizId: string },
): WorkbenchImageParams | null {
  // 版本必须存在（不存在时报 versionNotFound，而不是「没有参数」）
  getVersion(db, req.versionBizId)
  const row = db
    .prepare(
      `SELECT r.job_id, j.biz_id, j.provider_id, j.model_id, j.request_json, j.created_at
       FROM doc_media_usage u
       JOIN doc_job_result r ON r.biz_id = u.target_biz_id
       JOIN doc_job j ON j.id = r.job_id
         WHERE u.media_version_biz_id = ? AND u.target_type = 'result'
           AND r.media_type IN ('image', 'video')
       ORDER BY r.id DESC LIMIT 1`,
    )
    .get(req.versionBizId) as {
    job_id?: number
    biz_id?: string
    provider_id?: string
    model_id?: string
    request_json?: string | null
    created_at?: number
  } | undefined
  if (!row) return null
  let request: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(String(row.request_json ?? '{}')) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      request = parsed as Record<string, unknown>
    }
  } catch {
    request = {}
  }
  return {
    jobBizId: String(row.biz_id ?? ''),
    providerId: String(row.provider_id ?? ''),
    modelId: String(row.model_id ?? ''),
    prompt: String(request.prompt ?? ''),
    params: request,
    createdAt: Number(row.created_at ?? 0),
  }
}

/** 视频生成入口判定（UI-08 §11.1 / B-23） */
export function videoEntry(
  db: DatabaseSync,
  req: { shotBizId: string; root?: string },
): WorkbenchVideoEntry {
  const shot = getShot(db, req.shotBizId)
  const images = readVersions(db, 'shot', String(shot.biz_id), req.root)
    .filter((v) => v.mediaKind === 'image' && v.reviewStatus === 'adopted')
  // B-23：同一镜头已有进行中的视频任务时禁用重复提交（完成 / 取消 / 失败后自动解除）
  const running = db
    .prepare(
      `SELECT biz_id, status, provider_id, model_id, created_at, submitted_at
       FROM doc_job
       WHERE shot_biz_id = ? AND kind = 'video'
         AND status IN ('pending','submitting','queued','generating')
       ORDER BY id DESC LIMIT 1`,
    )
    .get(String(shot.biz_id)) as
    | {
      biz_id: string
      status: string
      provider_id: string
      model_id: string
      created_at: number
      submitted_at: number | null
    }
    | undefined
  const runningJob = running
    ? {
      jobBizId: String(running.biz_id),
      status: running.status as JobStatus,
      providerId: String(running.provider_id),
      modelId: String(running.model_id),
      createdAt: Number(running.created_at ?? 0),
      submittedAt: running.submitted_at === null ? null : Number(running.submitted_at),
    }
    : null
  if (runningJob) {
    return {
      enabled: false,
      reason: mainI18n.t('mainWorkbenchOps.images.runningVideoTask', {
        jobBizId: runningJob.jobBizId,
        statusLabel: JOB_STATUS_LABEL[runningJob.status],
      }),
      adoptedImages: images,
      runningJob,
    }
  }
  return {
    enabled: images.length > 0,
    reason: images.length > 0 ? null : mainI18n.t('mainWorkbenchOps.images.prepareImageFirst'),
    adoptedImages: images,
    runningJob: null,
  }
}

/** 资产引用的一条（未解析版本） */
interface ShotAssetRef {
  kind: AssetType
  assetBizId: string
  name: string
}

interface AssetImageVersionRow {
  biz_id: string
  version_no: number
  asset_type: string
  asset_biz_id: string
  media_kind: string
  review_status: string
  view_kind: string
  is_default: number
  rel_path: string
  file_name: string
  sha256: string
  created_at: number
  lifecycle: string
}

const ASSET_IMAGE_SELECT = `
  SELECT v.biz_id AS biz_id, v.version_no AS version_no,
         v.asset_type AS asset_type, v.asset_biz_id AS asset_biz_id,
         v.media_kind AS media_kind, v.review_status AS review_status,
         v.view_kind AS view_kind, v.is_default AS is_default,
         f.rel_path AS rel_path, f.file_name AS file_name, f.sha256 AS sha256,
         f.lifecycle AS lifecycle, v.created_at AS created_at
  FROM doc_media_version v
  JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id`

/** 本镜头关联的角色 / 场景 / 道具（顺序：角色 → 场景 → 道具） */
function shotAssetRefsOf(db: DatabaseSync, shot: ShotRow): ShotAssetRef[] {
  const out: ShotAssetRef[] = []
  const characters = db
    .prepare(
      `SELECT c.biz_id, c.name
       FROM doc_relationship r JOIN doc_character c ON c.biz_id = r.target_biz_id
       WHERE r.relation_kind = 'shot_character' AND r.source_biz_id = ? AND r.deleted_at IS NULL
       ORDER BY c.id`,
    )
    .all(String(shot.biz_id)) as { biz_id: string; name: string }[]
  for (const c of characters) out.push({ kind: 'character', assetBizId: String(c.biz_id), name: String(c.name) })
  if (shot.scene_biz_id) {
    const name = db.prepare(`SELECT name FROM doc_scene WHERE biz_id = ?`).get(String(shot.scene_biz_id)) as
      | { name?: string }
      | undefined
    out.push({
      kind: 'scene',
      assetBizId: String(shot.scene_biz_id),
      name: String(name?.name ?? shot.scene_biz_id),
    })
  }
  const props = db
    .prepare(
      `SELECT p.biz_id, p.name
       FROM doc_relationship r JOIN doc_prop p ON p.biz_id = r.target_biz_id
       WHERE r.relation_kind = 'shot_prop' AND r.source_biz_id = ? AND r.deleted_at IS NULL
       ORDER BY p.id`,
    )
    .all(String(shot.biz_id)) as { biz_id: string; name: string }[]
  for (const p of props) out.push({ kind: 'prop', assetBizId: String(p.biz_id), name: String(p.name) })
  return out
}

/** 该资产当前的已采用图片版本：默认视图的默认图优先，其次任意默认图，最后最新采用的一张 */
function defaultAssetImageVersion(
  db: DatabaseSync,
  kind: AssetType,
  assetBizId: string,
): AssetImageVersionRow | null {
  const pick = (sql: string, ...args: string[]): AssetImageVersionRow | null =>
    (db.prepare(sql).get(...args) as AssetImageVersionRow | undefined) ?? null
  const base = `${ASSET_IMAGE_SELECT}
       WHERE v.asset_type = ? AND v.asset_biz_id = ? AND v.media_kind = 'image'
         AND v.review_status = 'adopted' AND v.deleted_at IS NULL AND f.lifecycle = 'active'`
  if (kind !== 'shot') {
    // R-032：多个视图各有默认时，未指定用途的引用优先取该资产的默认视图（角色定妆照 / 场景空镜 / 道具单品）
    const preferred = pick(
      `${base} AND v.view_kind = ? AND v.is_default = 1 ORDER BY v.id DESC LIMIT 1`,
      kind,
      assetBizId,
      defaultViewKind(kind),
    )
    if (preferred) return preferred
  }
  return pick(
    `${base} ORDER BY v.is_default DESC, v.id DESC LIMIT 1`,
    kind,
    assetBizId,
  )
}

function readAssetImageVersion(db: DatabaseSync, versionBizId: string): AssetImageVersionRow | null {
  const row = db
    .prepare(`${ASSET_IMAGE_SELECT} WHERE v.biz_id = ?`)
    .get(versionBizId) as AssetImageVersionRow | undefined
  return row ?? null
}

function assetRefRowOf(
  ref: ShotAssetRef,
  version: AssetImageVersionRow | null,
  usedDefault: boolean,
): WorkbenchAssetRefRow {
  return {
    kind: ref.kind,
    assetBizId: ref.assetBizId,
    name: ref.name,
    imageVersionBizId: version ? version.biz_id : null,
    imageVersionNo: version ? Number(version.version_no ?? 0) : null,
    viewKind: version ? String(version.view_kind ?? '') : null,
    isDefault: version ? Number(version.is_default) === 1 : false,
    usedDefault,
  }
}

/**
 * 解析「这一镜实际使用哪些资产图片版本」—— UI-08 出图 / 视频共用同一段规则（B-02 / B-03）。
 *
 * - 用户显式选了（`picks` 里带该资产）→ 必须是对应资产、已采用、文件可用的图片版本；
 *   显式给 `null` = 用户明确不用图，这一项 `imageVersionBizId = null`；
 * - 没选 → 按默认图（`is_default`）取；没有默认时取最新采用图，并记下**实际版本 ID**；
 * - 资产一张已采用图都没有 → `imageVersionBizId = null`，`usedDefault = false`。
 */
export function shotAssetRefs(
  db: DatabaseSync,
  shotBizId: string,
  picks?: WorkbenchAssetRefPick[],
): WorkbenchAssetRefRow[] {
  const shot = getShot(db, shotBizId)
  const refs = shotAssetRefsOf(db, shot)
  const pickByKey = new Map<string, WorkbenchAssetRefPick>()
  for (const pick of picks ?? []) {
    const key = `${pick.kind}:${String(pick.assetBizId ?? '').trim()}`
    if (!pickByKey.has(key)) pickByKey.set(key, pick)
  }

  const knownKeys = new Set(refs.map((r) => `${r.kind}:${r.assetBizId}`))
  for (const key of pickByKey.keys()) {
    if (!knownKeys.has(key)) {
      throw new WorkbenchError(
        'assetNotReferenced',
        mainI18n.t('mainWorkbenchOps.images.assetRefNotInShot', { key, shotBizId }),
      )
    }
  }

  return refs.map((ref) => {
    const pick = pickByKey.get(`${ref.kind}:${ref.assetBizId}`)
    if (pick) {
      const wanted = String(pick.imageVersionBizId ?? '').trim()
      if (!wanted) return assetRefRowOf(ref, null, false)
      const version = readAssetImageVersion(db, wanted)
      if (!version) {
        throw new WorkbenchError(
          'assetImageVersionNotFound',
          mainI18n.t('mainWorkbenchOps.images.assetImageVersionNotFound', { versionBizId: wanted }),
        )
      }
      if (version.asset_type !== ref.kind || version.asset_biz_id !== ref.assetBizId) {
        throw new WorkbenchError(
          'assetImageVersionMismatch',
          mainI18n.t('mainWorkbenchOps.images.assetImageVersionMismatch', {
            versionBizId: wanted,
            kind: ref.kind,
            assetBizId: ref.assetBizId,
            actualType: version.asset_type,
            actualAssetBizId: version.asset_biz_id,
          }),
        )
      }
      if (version.media_kind !== 'image') {
        throw new WorkbenchError(
          'assetImageVersionNotImage',
          mainI18n.t('mainWorkbenchOps.images.assetImageVersionNotImage', { versionBizId: wanted }),
        )
      }
      if (version.review_status !== 'adopted') {
        throw new WorkbenchError(
          'assetImageVersionNotAdopted',
          mainI18n.t('mainWorkbenchOps.images.assetImageVersionNotAdopted', { versionBizId: wanted }),
        )
      }
      if (version.lifecycle !== 'active') {
        throw new WorkbenchError(
          'assetImageVersionUnavailable',
          mainI18n.t('mainWorkbenchOps.images.assetImageVersionUnavailable', {
            versionBizId: wanted,
            lifecycle: version.lifecycle,
          }),
        )
      }
      return assetRefRowOf(ref, version, false)
    }
    return assetRefRowOf(ref, defaultAssetImageVersion(db, ref.kind, ref.assetBizId), true)
  })
}

/** 传给 UI-09 的上下文；缺任何核心输入都明确报错（不进入可提交状态） */
export function videoContext(
  db: DatabaseSync,
  req: { shotBizId: string; imageVersionBizId: string; assetRefs?: WorkbenchAssetRefPick[] },
): WorkbenchVideoContext {
  const shot = getShot(db, req.shotBizId)
  const v = getVersion(db, req.imageVersionBizId)
  assertShotImage(v, req.shotBizId)
  if (v.review_status !== 'adopted') {
    throw new WorkbenchError(
      'inputVersionNotAdopted',
      mainI18n.t('mainWorkbenchOps.images.inputVersionNotAdopted', { versionBizId: v.biz_id }),
    )
  }

  const episode = db
    .prepare(`SELECT biz_id, episode_number, title FROM doc_episode WHERE biz_id = ?`)
    .get(String(shot.episode_biz_id)) as
    | { biz_id?: string; episode_number?: number; title?: string | null }
    | undefined
  const scene = shot.scene_occurrence_biz_id
    ? db
      .prepare(
        `SELECT o.biz_id, o.scene_number, o.name, o.location_description, s.name AS scene_name
         FROM doc_scene_occurrence o
         LEFT JOIN doc_scene s ON s.biz_id = o.scene_biz_id
         WHERE o.biz_id = ?`,
      )
      .get(String(shot.scene_occurrence_biz_id)) as
      | {
        biz_id?: string
        scene_number?: number | null
        name?: string | null
        location_description?: string | null
        scene_name?: string | null
      }
      | undefined
    : undefined
  const project = db.prepare(`SELECT biz_id, name FROM doc_project_info WHERE id = 1`).get() as
    | { biz_id?: string; name?: string }
    | undefined

  const epNumber = Number(episode?.episode_number ?? 0)
  const epLabel = episode ? episodeLabel(epNumber) : String(shot.episode_biz_id)
  const scLabel = scene
    ? `${sceneLabel(scene.scene_number === null || scene.scene_number === undefined ? null : Number(scene.scene_number))}${
      scene.name || scene.scene_name || scene.location_description
        ? ` ${String(scene.name ?? scene.scene_name ?? scene.location_description)}`
        : ''
    }`
    : mainI18n.t('mainWorkbenchOps.images.noScene')

  // 资产引用 + 每项**实际使用的资产图片版本**（B-02：显式选择优先；没选用默认并记录版本 ID）
  const refs = shotAssetRefs(db, String(shot.biz_id), req.assetRefs)

  return {
    projectBizId: project?.biz_id ? String(project.biz_id) : null,
    projectName: String(project?.name ?? ''),
    episodeBizId: String(shot.episode_biz_id),
    episodeLabel: epLabel,
    sceneOccurrenceBizId: shot.scene_occurrence_biz_id
      ? String(shot.scene_occurrence_biz_id)
      : null,
    sceneLabel: scLabel,
    shotBizId: String(shot.biz_id),
    shotNumber: Number(shot.shot_number),
    shotLabel: shotLabel(epNumber, Number(shot.shot_number)),
    shotSnapshot: {
      shotSize: shot.shot_size ?? null,
      cameraAngle: shot.camera_angle ?? null,
      cameraMovement: shot.camera_movement ?? null,
      description: shot.shot_description ?? null,
      dialogue: shot.dialogue ?? null,
      soundNote: shot.sound_note ?? null,
      characterAction: shot.character_action ?? null,
      duration: shot.duration === null || shot.duration === undefined ? null : Number(shot.duration),
      // 硬约束 1：缺时长只标记，不补假值；生成时服务端会明确阻断
      durationMissing: isShotDurationMissing(shot.duration),
      // 硬约束 3：音色是拆镜输入 —— 新链路镜头上下文带角色默认 + 单镜覆盖
      voice: resolveShotVoice(db, String(shot.biz_id)),
    },
    imageVersion: {
      bizId: v.biz_id,
      relPath: v.rel_path,
      fileName: v.file_name,
      sha256: v.sha256,
      reviewStatus: v.review_status,
      createdAt: Number(v.created_at),
    },
    assetRefs: refs,
    shotPrompts: readShotPrompts(db, String(shot.biz_id)),
    createdAt: Date.now(),
  }
}
