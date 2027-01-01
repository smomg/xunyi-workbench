/**
 * 分镜工作台 v1 —— 镜头列表与详情。
 *
 * 只读 `doc_*`（资料导入写的那套表），不碰旧 `shot` 生产链路：
 *   镜头      doc_shot
 *   关联      doc_relationship(shot_character / shot_prop) + doc_scene
 *   提示词    doc_prompt(owner_type='shot')
 *   候选图    doc_media_version(asset_type='shot')  ← 下载器写入
 *
 * 默认为两套：defaultImage（media_kind='image'）与 defaultVideo（media_kind='video'），
 * 互不影响；规则都是 review_status='adopted' 且 is_default=1（与资产中心同一规则）。
 */

import type { DatabaseSync } from 'node:sqlite'
import type {
  AssetDefaultVersion,
  FileStatus,
  WorkbenchEpisodeRow,
  WorkbenchPrompt,
  WorkbenchRef,
  WorkbenchShot,
  WorkbenchShotDetail,
  WorkbenchShotRow,
  WorkbenchVideoRow,
} from '@shared/ipc-contract'
import { readVersions } from '../project/media-assets.ts'
import { inputVersionByVideoVersion } from '../project/media-usage.ts'
import { resolveShotVoice } from '../project/voice.ts'
import { isShotDurationMissing } from '../../shared/shot-rules.ts'
import { listShotRefs } from './shot-refs.ts'
import { readPendingResults } from '../project/asset-pending.ts'
import { listAssetReferenceViews } from '../project/asset-relations.ts'
import { failedGenerationKeys } from '../project/generation-failures.ts'
import mainI18n from '../i18n.ts'

export class WorkbenchError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'WorkbenchError'
    this.code = code
  }
}

interface DocShotRow {
  biz_id: string
  episode_biz_id: string
  shot_number: number
  scene_occurrence_biz_id: string | null
  scene_biz_id: string | null
  shot_description: string | null
  shot_size: string | null
  camera_angle: string | null
  camera_movement: string | null
  character_action: string | null
  dialogue: string | null
  narration: string | null
  sound_note: string | null
  duration: number | null
  /** 迁移 52：单镜音色覆盖（JSON 文本） */
  voice_cfg_json: string | null
  source_script_reference: string | null
  notes: string | null
  current_use_media_version_biz_id: string | null
  updated_at: number
}

interface ShotMediaRow {
  asset_biz_id: string
  review_status: string
  is_default: number
  media_kind: string
  rel_path: string
  mime: string
  version_biz_id: string
}

function text(v: unknown): string | null {
  if (v === null || v === undefined) return null
  const s = String(v)
  return s === '' ? null : s
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function mapShot(db: DatabaseSync, r: DocShotRow): WorkbenchShot {
  const duration = num(r.duration)
  return {
    shotBizId: String(r.biz_id),
    episodeBizId: String(r.episode_biz_id),
    shotNumber: Number(r.shot_number),
    sceneOccurrenceBizId: text(r.scene_occurrence_biz_id),
    sceneBizId: text(r.scene_biz_id),
    shotSize: text(r.shot_size),
    cameraAngle: text(r.camera_angle),
    cameraMovement: text(r.camera_movement),
    characterAction: text(r.character_action),
    description: text(r.shot_description),
    dialogue: text(r.dialogue),
    narration: text(r.narration),
    soundNote: text(r.sound_note),
    duration,
    // 硬约束 1：历史 null / 0 不改成假值，只标「待补时长」；生成/交付前领域层阻断
    durationMissing: isShotDurationMissing(duration),
    // 硬约束 3：默认来自角色，单镜可覆盖；解析逻辑只在 project/voice.ts 一处
    voice: resolveShotVoice(db, String(r.biz_id)),
    sourceScriptReference: text(r.source_script_reference),
    notes: text(r.notes),
    currentUseMediaVersionBizId: text(r.current_use_media_version_biz_id),
    updatedAt: Number(r.updated_at),
  }
}

interface MediaSummary {
  pendingCount: number
  defaultImage: AssetDefaultVersion | null
}

function readShotMedia(db: DatabaseSync): Map<string, MediaSummary> {
  const rows = db
    .prepare(
      `SELECT v.asset_biz_id, v.biz_id AS version_biz_id, v.review_status, v.is_default,
              v.media_kind, f.rel_path, f.mime
       FROM doc_media_version v
       JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
       WHERE v.asset_type = 'shot' AND v.deleted_at IS NULL AND f.lifecycle = 'active'
       ORDER BY v.id`,
    )
    .all() as unknown as ShotMediaRow[]

  const out = new Map<string, MediaSummary>()
  for (const r of rows) {
    const key = String(r.asset_biz_id)
    const cur = out.get(key) ?? { pendingCount: 0, defaultImage: null }
    // 图片待审核是 candidate，视频待审核是 pending_review（迁移 28）
    if (r.review_status === 'candidate' || r.review_status === 'pending_review') cur.pendingCount += 1
    // 默认指针按媒体类别分开；列表上的 defaultImage 只认图片（视频走 defaultVideo）
    if (
      Number(r.is_default) === 1
      && r.media_kind !== 'video'
      && r.review_status === 'adopted'
    ) {
      cur.defaultImage = { bizId: String(r.version_biz_id), relPath: String(r.rel_path) }
    }
    out.set(key, cur)
  }
  return out
}

/** 镜头列表；不传 episodeBizId = 全部集 */
export function listShots(db: DatabaseSync, filter: { episodeBizId?: string } = {}): WorkbenchShotRow[] {
  const episodeBizId = filter.episodeBizId?.trim()
  const shots = (episodeBizId
    ? db.prepare(
      `SELECT * FROM doc_shot WHERE episode_biz_id = ? AND deleted_at IS NULL ORDER BY shot_number, id`,
    ).all(episodeBizId)
    : db.prepare(
      `SELECT * FROM doc_shot WHERE deleted_at IS NULL ORDER BY episode_biz_id, shot_number, id`,
    ).all()) as unknown as DocShotRow[]

  if (shots.length === 0) return []

  const characterByShot = new Map<string, string[]>()
  const rels = db
    .prepare(
      `SELECT r.source_biz_id, c.name
       FROM doc_relationship r
       JOIN doc_character c ON c.biz_id = r.target_biz_id
       WHERE r.relation_kind = 'shot_character' AND r.deleted_at IS NULL
       ORDER BY c.id`,
    )
    .all() as { source_biz_id?: string; name?: string }[]
  for (const r of rels) {
    const key = String(r.source_biz_id ?? '')
    if (!key) continue
    const list = characterByShot.get(key) ?? []
    list.push(String(r.name ?? r.source_biz_id))
    characterByShot.set(key, list)
  }

  const sceneName = new Map<string, string>()
  const scenes = db.prepare(`SELECT biz_id, name FROM doc_scene`).all() as {
    biz_id?: string
    name?: string
  }[]
  for (const s of scenes) {
    if (s.biz_id) sceneName.set(String(s.biz_id), String(s.name ?? s.biz_id))
  }

    const media = readShotMedia(db)
    const failedShots = failedGenerationKeys(db).shots

  return shots.map((s) => {
    const bizId = String(s.biz_id)
    const summary = media.get(bizId)
    return {
      shotBizId: bizId,
      shotNumber: Number(s.shot_number),
      episodeBizId: String(s.episode_biz_id),
      shotSize: text(s.shot_size),
      duration: num(s.duration),
      durationMissing: isShotDurationMissing(num(s.duration)),
      description: text(s.shot_description),
      dialogue: text(s.dialogue),
      characterNames: characterByShot.get(bizId) ?? [],
      sceneName: s.scene_biz_id ? sceneName.get(String(s.scene_biz_id)) ?? null : null,
        pendingCount: summary?.pendingCount ?? 0,
        generationFailed: failedShots.has(bizId),
        defaultImage: summary?.defaultImage ?? null,
    }
  })
}

function readShot(db: DatabaseSync, shotBizId: string): DocShotRow {
  const row = db
    .prepare(`SELECT * FROM doc_shot WHERE biz_id = ? AND deleted_at IS NULL`)
    .get(shotBizId) as DocShotRow | undefined
  if (!row) {
    throw new WorkbenchError(
      'shotNotFound',
      mainI18n.t('mainWorkbenchOps.shared.shotNotFound', { shotBizId }),
    )
  }
  return row
}

function readCharacters(db: DatabaseSync, shotBizId: string): WorkbenchRef[] {
  return (
    db
      .prepare(
        `SELECT c.biz_id, c.name
         FROM doc_relationship r
         JOIN doc_character c ON c.biz_id = r.target_biz_id
         WHERE r.relation_kind = 'shot_character' AND r.source_biz_id = ?
           AND r.deleted_at IS NULL
         ORDER BY c.id`,
      )
      .all(shotBizId) as { biz_id?: string; name?: string }[]
  ).map((r) => ({ bizId: String(r.biz_id), name: String(r.name ?? r.biz_id) }))
}

function readProps(db: DatabaseSync, shotBizId: string): WorkbenchRef[] {
  return (
    db
      .prepare(
        `SELECT p.biz_id, p.name
         FROM doc_relationship r
         JOIN doc_prop p ON p.biz_id = r.target_biz_id
         WHERE r.relation_kind = 'shot_prop' AND r.source_biz_id = ?
           AND r.deleted_at IS NULL
         ORDER BY p.id`,
      )
      .all(shotBizId) as { biz_id?: string; name?: string }[]
  ).map((r) => ({ bizId: String(r.biz_id), name: String(r.name ?? r.biz_id) }))
}

function readScenes(db: DatabaseSync, shotBizId: string): WorkbenchRef[] {
  return (
    db
      .prepare(
        `SELECT sc.biz_id, sc.name
         FROM doc_shot s
         JOIN doc_scene sc ON sc.biz_id = s.scene_biz_id
         WHERE s.biz_id = ?`,
      )
      .all(shotBizId) as { biz_id?: string; name?: string }[]
  ).map((r) => ({ bizId: String(r.biz_id), name: String(r.name ?? r.biz_id) }))
}

/** 挂在镜头上的提示词（详情与 UI-09 上下文共用；按 id 升序） */
export function readShotPrompts(db: DatabaseSync, shotBizId: string): WorkbenchPrompt[] {
  return (
    db
      .prepare(
        `SELECT biz_id, prompt_type, purpose, content
         FROM doc_prompt
         WHERE owner_type = 'shot' AND owner_biz_id = ? AND deleted_at IS NULL
         ORDER BY id`,
      )
      .all(shotBizId) as { biz_id?: string; prompt_type?: string; purpose?: string | null; content?: string }[]
  ).map((r) => ({
    bizId: String(r.biz_id),
    promptType: String(r.prompt_type ?? 'image'),
    purpose: text(r.purpose),
    content: String(r.content ?? ''),
  }))
}

/**
 * 集标签（左侧分组 / 中间「当前镜头：EP01 / S001」）。
 * 只读 doc_episode；shots 引用但 doc_episode 里没有的集由界面按 biz_id 兜底。
 */
export function listEpisodes(db: DatabaseSync): WorkbenchEpisodeRow[] {
  const rows = db
    .prepare(
      `SELECT e.biz_id, e.episode_number, e.title,
              (SELECT COUNT(*) FROM doc_shot s WHERE s.episode_biz_id = e.biz_id) AS shot_count
       FROM doc_episode e
       WHERE e.deleted_at IS NULL
       ORDER BY e.episode_number, e.id`,
    )
    .all() as { biz_id?: string; episode_number?: number; title?: string | null; shot_count?: number }[]
  return rows.map((r) => ({
    bizId: String(r.biz_id ?? ''),
    episodeNumber: Number(r.episode_number ?? 0),
    title: text(r.title),
    shotCount: Number(r.shot_count ?? 0),
  }))
}

/** 视频结果在列表里的合法状态（迁移 28：删除的版本不进列表） */
const VIDEO_REVIEW_STATUSES: ReadonlySet<string> = new Set(['pending_review', 'adopted', 'rejected'])

interface FileStatusMaps {
  /** 结果行直接引用的文件身份（迁移 49 起；优先） */
  byFileBizId: Map<string, FileStatus>
  /** 旧结果行只有 local_path 时按路径回退（过渡期） */
  byRelPath: Map<string, FileStatus>
}

/**
 * 下载层文件状态（doc_job_result.file_status）。
 * 优先 `media_file_biz_id`（身份），NULL 才回退 `local_path`（路径别名）——
 * 同一身份取最后一条结果；这正是架构守则 4 的过渡期写法。
 */
function fileStatusMaps(db: DatabaseSync): FileStatusMaps {
  const rows = db
    .prepare(
      `SELECT media_file_biz_id, local_path, file_status FROM doc_job_result
       WHERE (media_file_biz_id IS NOT NULL AND media_file_biz_id <> '')
          OR (local_path IS NOT NULL AND local_path <> '')
       ORDER BY id`,
    )
    .all() as { media_file_biz_id?: string | null; local_path?: string | null; file_status?: string | null }[]
  const byFileBizId = new Map<string, FileStatus>()
  const byRelPath = new Map<string, FileStatus>()
  for (const r of rows) {
    if (!r.file_status) continue
    const fileBizId = String(r.media_file_biz_id ?? '')
    const relPath = String(r.local_path ?? '')
    // 有身份的结果不进路径表：避免旧别名覆盖同一内容的正确状态
    if (fileBizId) byFileBizId.set(fileBizId, r.file_status as FileStatus)
    else if (relPath) byRelPath.set(relPath, r.file_status as FileStatus)
  }
  return { byFileBizId, byRelPath }
}

/** 版本的下载状态：身份优先，未命中再回退路径 */
function fileStatusOf(
  v: { mediaFileBizId: string; relPath: string },
  maps: FileStatusMaps,
): FileStatus | null {
  return maps.byFileBizId.get(v.mediaFileBizId) ?? maps.byRelPath.get(v.relPath) ?? null
}

/** 只读视频版本（含输入图片版本号与文件状态）；列表与详情共用 */
export function listShotVideos(
  db: DatabaseSync,
  shotBizId: string,
  root?: string,
): WorkbenchVideoRow[] {
  const inputs = inputVersionByVideoVersion(db)
  const fileStatuses = fileStatusMaps(db)
  return readVersions(db, 'shot', shotBizId, root)
    .filter((v) => v.mediaType === 'video' && VIDEO_REVIEW_STATUSES.has(v.reviewStatus))
    .map((v) => ({
      ...v,
      inputMediaVersionBizId: inputs.get(v.bizId) ?? null,
      downloadStatus: fileStatusOf(v, fileStatuses),
    }))
}

/** 镜头详情：资料 + 关联 + 提示词 + 图片/视频版本 */
  export function shotDetail(
  db: DatabaseSync,
  shotBizId: string,
  root?: string,
): WorkbenchShotDetail {
  const row = readShot(db, shotBizId)
  const versions = readVersions(db, 'shot', shotBizId, root)
  const inputs = inputVersionByVideoVersion(db)
  const fileStatuses = fileStatusMaps(db)
  const videos: WorkbenchVideoRow[] = versions
    .filter((v) => v.mediaType === 'video' && VIDEO_REVIEW_STATUSES.has(v.reviewStatus))
    .map((v) => ({
      ...v,
      inputMediaVersionBizId: inputs.get(v.bizId) ?? null,
      downloadStatus: fileStatusOf(v, fileStatuses),
    }))
  const def = versions.find((v) => v.isDefault && v.mediaKind === 'image')
  const defVideo = versions.find((v) => v.isDefault && v.mediaKind === 'video')
    const currentUseId = text(row.current_use_media_version_biz_id)
    const props = readProps(db, shotBizId)
    const autoReferences = props.flatMap((p) => (
      listAssetReferenceViews(db, { assetType: 'prop', assetBizId: p.bizId }).references
    ))
  // 指针失效（版本被删 / 已撤销采用）时不偷偷挑别的图，按「未指定当前使用图片」处理
  const currentUse = currentUseId
    ? versions.find(
      (v) => v.bizId === currentUseId && v.mediaKind === 'image' && v.reviewStatus === 'adopted',
    ) ?? null
    : null
    const withImage = (kind: 'character' | 'scene' | 'prop', list: WorkbenchRef[]): WorkbenchRef[] => list.map((ref) => ({
      ...ref,
      hasImage: Number(db
        .prepare(
          `SELECT COUNT(*) AS n
           FROM doc_media_version v
           JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
           WHERE v.asset_type = ? AND v.asset_biz_id = ?
             AND v.media_kind = 'image' AND v.review_status = 'adopted'
             AND v.deleted_at IS NULL AND f.lifecycle = 'active'`,
        )
        .get(kind, ref.bizId)?.n ?? 0) > 0,
    }))
    return {
      shot: mapShot(db, row),
      characters: withImage('character', readCharacters(db, shotBizId)),
      scenes: withImage('scene', readScenes(db, shotBizId)),
      props: withImage('prop', props),
    prompts: readShotPrompts(db, shotBizId),
    versions,
    videos,
    defaultImage: def ? { bizId: def.bizId, relPath: def.relPath } : null,
    defaultVideo: defVideo ? { bizId: defVideo.bizId, relPath: defVideo.relPath } : null,
      currentUseImage: currentUse,
      refs: listShotRefs(db, shotBizId),
      pendingResults: readPendingResults(db, { assetType: 'shot', assetBizId: shotBizId }),
      autoReferences,
    }
}
