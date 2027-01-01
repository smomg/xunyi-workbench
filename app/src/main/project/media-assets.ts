/**
 * 资产中心 v1 —— 角色 / 场景 / 道具的**图片资产**。
 *
 * 领域层只做三件事：
 *   ① 把导入的图片落成 doc_media_file + doc_media_version(pending)
 *   ② 审核：采用 / 淘汰 / 设为默认（只有 adopted 才能当默认）
 *   ③ 给界面读出资产摘要与版本列表
 *
 * 身份是 sha256（`doc_media_file.sha256`），`rel_path` 只是别名；
 * 同一资产再次导入完全相同的内容 → 跳过，不产生新版本。
 *
 * 注意：本模块与 `project/media.ts`（把图片/视频读成 data URL）不是一回事，
 * 后者是界面读取通道，这里不碰。
 */

import type { DatabaseSync } from 'node:sqlite'
import { assetFailureKey, failedGenerationKeys } from './generation-failures.ts'
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { basename, extname } from 'node:path'
import type {
  AssetBatchAdoptResult,
  AssetDeleteResult,
  AssetDetail,
  AssetImportPreviewItem,
  AssetImportPreviewResult,
  AssetImportResult,
  AssetRelatedShot,
  AssetReviewStatus,
  AssetType,
  AssetVersionChange,
  AssetVersionRow,
  AssetSummary,
  DocCreateResult,
  MediaFileStatus,
} from '@shared/ipc-contract'
import { abs } from './layout.ts'
import { imageSizeOfBuffer } from './media.ts'
import { isRegisteredViewKind } from '../../shared/view-kind.ts'
import { EDIT_FIELDS } from '../../shared/doc-fields.ts'
import { sha256Buffer } from './hash.ts'
import { readPendingResults } from './asset-pending.ts'
import { recordMediaUsage } from './media-usage.ts'
import { createMediaVersion } from './media-version.ts'
import { transitionReview } from './media-review.ts'
import { clearMediaDefault, isMediaVersionDeleted, setMediaDefault } from './media-default.ts'
import { withTransaction } from '../db/change-log.ts'
import { allocateReadableId } from '../domain/readable-id.ts'
import { relPathTaken } from '../domain/media-file-identity.ts'
import { createDoc } from '../doc-edit/index.ts'
import { metaOf } from '../doc-edit/meta.ts'
import { retireId } from '../doc-edit/ids.ts'
import { readAssetVariantSummary } from './asset-variants.ts'
import { listAssetReferenceViews } from './asset-relations.ts'
import mainI18n from '../i18n.ts'

export class MediaAssetError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'MediaAssetError'
    this.code = code
  }
}

const ASSET_TYPES: readonly AssetType[] = ['character', 'scene', 'prop']

interface AssetSpec {
  /** doc_* 表 */
  table: string
  /** media/images/ 下的目录名 */
  dir: string
  /** 界面上可显示的资料字段（角色 / 场景 / 道具直接对齐 EDIT_FIELDS） */
  fields: readonly string[]
  /** 错误/提示里的类型名（i18n key） */
  labelKey: string
  /** `asset.create` 的 description 落到哪一列（角色没有 description 列） */
  descriptionField: string
}

const ASSETS: Record<AssetType, AssetSpec> = {
  character: {
    table: 'doc_character',
    dir: 'characters',
    labelKey: 'mainProjectMedia.assetTypes.character',
    descriptionField: 'background',
    fields: EDIT_FIELDS.character.map((f) => f.key),
  },
  scene: {
    table: 'doc_scene',
    dir: 'scenes',
    labelKey: 'mainProjectMedia.assetTypes.scene',
    descriptionField: 'description',
    fields: EDIT_FIELDS.scene.map((f) => f.key),
  },
  prop: {
    table: 'doc_prop',
    dir: 'props',
    labelKey: 'mainProjectMedia.assetTypes.prop',
    descriptionField: 'description',
    fields: EDIT_FIELDS.prop.map((f) => f.key),
  },
  // 镜头出图的候选与角色/场景/道具一样按版本管理（defaultImage = 采用 + 设默认）
  shot: {
    table: 'doc_shot',
    dir: 'shots',
    labelKey: 'mainProjectMedia.assetTypes.shot',
    descriptionField: 'notes',
    fields: ['shot_number', 'shot_size', 'duration', 'shot_description', 'dialogue', 'notes'],
  },
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp'])

function specOf(assetType: string): AssetSpec {
  const spec = ASSETS[assetType as AssetType]
  if (!spec) {
    throw new MediaAssetError(
      'badAssetType',
      mainI18n.t('mainProjectMedia.common.unknownAssetType', { type: assetType }),
    )
  }
  return spec
}

function labelOf(spec: AssetSpec): string {
  return mainI18n.t(spec.labelKey as never) as string
}

function mimeOf(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.png': return 'image/png'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.webp': return 'image/webp'
    default: return 'application/octet-stream'
  }
}

interface VersionJoinRow {
  version_biz_id: string
  media_file_biz_id: string
  asset_type: string
  asset_biz_id: string
  media_kind: string
  view_kind: string
  review_status: string
  is_default: number
  version_no: number
  created_at: number
  rel_path: string
  file_name: string
  mime: string
  size: number
  sha256: string
  source_type: string
  /** 外部工具名（迁移 53，B-22）；没填为 null */
  source_tool: string | null
  /** doc_media_file.status（文件健康，B-06）；磁盘核对在 mapVersion 里做 */
  file_status: string
}

const VERSION_SELECT = `
  SELECT v.biz_id AS version_biz_id,
         v.media_file_biz_id AS media_file_biz_id,
         v.asset_type AS asset_type,
         v.asset_biz_id AS asset_biz_id,
         v.media_kind AS media_kind,
         v.view_kind AS view_kind,
         v.review_status AS review_status,
         v.is_default AS is_default,
         v.version_no AS version_no,
         v.created_at AS created_at,
         f.rel_path AS rel_path,
         f.file_name AS file_name,
         f.mime AS mime,
         f.size AS size,
         f.sha256 AS sha256,
         f.source_type AS source_type,
         f.source_tool AS source_tool,
         f.status AS file_status
  FROM doc_media_version v
  JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id`

/**
 * 审核状态是「图片三值 ∪ 视频四值」（R-029 / 迁移 28）。
 * 不在字典里的历史写法按 candidate 兜底，避免未迁移库出现空标签；
 * 具体允许哪一组由 media_kind 在 adopt / reject 里校验。
 */
function reviewStatusOf(s: string): AssetReviewStatus {
  switch (s) {
    case 'candidate':
    case 'pending_review':
    case 'adopted':
    case 'rejected':
    case 'deleted':
      return s
    default:
      return 'candidate'
  }
}

/** 待审核：图片是 candidate，视频是 pending_review（首页/资产摘要共用） */
function isPendingReview(s: string): boolean {
  return s === 'candidate' || s === 'pending_review'
}

/** 采用后写 doc_media_usage 的「谁在用」：镜头 → shot，角色/场景/道具 → asset */
function usageTargetTypeOf(assetType: string): 'asset' | 'shot' {
  return assetType === 'shot' ? 'shot' : 'asset'
}

function sourceOf(s: string): AssetVersionRow['source'] {
  return s === 'generated' ? 'generated' : 'imported'
}

/**
 * 版本行的物理文件健康（B-06）：
 * · 登记状态 file_invalid → 直接沿用（媒体核对已经判定异常）；
 * · 有 root 时按磁盘核对：不在 / 不是文件 → file_missing，空文件 → file_invalid；
 * · 不在读路径里做写回 —— 状态写回仍由 `media.verify` 负责（media-verify.ts）。
 */
function fileHealthOf(
  root: string | undefined,
  relPath: string,
  dbStatus: string,
): { status: MediaFileStatus; reason: string | null } {
  if (dbStatus === 'file_invalid') {
    return {
      status: 'file_invalid',
      reason: mainI18n.t('mainProjectMedia.assets.fileStatus.flaggedInvalid'),
    }
  }
  if (!root) {
    return dbStatus === 'file_missing'
      ? { status: 'file_missing', reason: mainI18n.t('mainProjectMedia.assets.fileStatus.notFound') }
      : { status: 'ok', reason: null }
  }
  let size = 0
  try {
    const st = statSync(abs(root, relPath))
    if (!st.isFile()) {
      return { status: 'file_missing', reason: mainI18n.t('mainProjectMedia.assets.fileStatus.notFound') }
    }
    size = st.size
  } catch {
    return { status: 'file_missing', reason: mainI18n.t('mainProjectMedia.assets.fileStatus.notFound') }
  }
  if (size <= 0) {
    return { status: 'file_invalid', reason: mainI18n.t('mainProjectMedia.assets.fileStatus.empty') }
  }
  return { status: 'ok', reason: null }
}

function mapVersion(
  r: VersionJoinRow,
  usage: { shot: number; job: number },
  root?: string,
): AssetVersionRow {
  const mediaKind = r.media_kind === 'video' ? 'video' : 'image'
  const health = fileHealthOf(root, String(r.rel_path ?? ''), String(r.file_status ?? 'ok'))
  return {
    bizId: r.version_biz_id,
    versionNo: Number(r.version_no ?? 0),
    mediaFileBizId: r.media_file_biz_id,
    relPath: r.rel_path,
    fileName: r.file_name,
    mime: r.mime,
    mediaType: String(r.mime).startsWith('video/') ? 'video' : 'image',
    mediaKind,
    // R-032 用途/视图：读侧也要带出来，否则 UI-06 无法按视图分组
    viewKind: String(r.view_kind ?? ''),
    size: Number(r.size),
    sha256: r.sha256,
    source: sourceOf(String(r.source_type ?? '')),
    // B-22：外部工具名只作来源记录；生成图 / 未填为 null
    sourceTool: String(r.source_tool ?? '').trim() || null,
    reviewStatus: reviewStatusOf(r.review_status),
    isDefault: Number(r.is_default) === 1,
    createdAt: Number(r.created_at),
    usage,
    fileStatus: health.status,
    fileStatusReason: health.reason,
  }
}

/**
 * 这一版被谁引用：镜头（target_type='shot'）与任务（'job'）。
 * UI-06 删除图片前的提示用；不阻止逻辑删除（R-014）。
 */
function readUsage(
  db: DatabaseSync,
  versionBizIds: string[],
): Map<string, { shot: number; job: number }> {
  const out = new Map<string, { shot: number; job: number }>()
  if (versionBizIds.length === 0) return out
  const rows = db
    .prepare(
      `SELECT media_version_biz_id, target_type, COUNT(*) AS c
       FROM doc_media_usage
       WHERE media_version_biz_id IN (${versionBizIds.map(() => '?').join(',')})
       GROUP BY media_version_biz_id, target_type`,
    )
    .all(...versionBizIds) as { media_version_biz_id?: string; target_type?: string; c?: number }[]
  for (const r of rows) {
    const key = String(r.media_version_biz_id ?? '')
    const cur = out.get(key) ?? { shot: 0, job: 0 }
    if (r.target_type === 'shot') cur.shot += Number(r.c ?? 0)
    if (r.target_type === 'job') cur.job += Number(r.c ?? 0)
    out.set(key, cur)
  }
  return out
}

/**
 * 读某个资产的全部图片版本（资产中心与分镜工作台共用）。
 * 默认只给**未删除**的版本（`deleted_at IS NULL`，迁移 44 起这是唯一删除标记）：删除后从列表隐藏。
 */
export function readVersions(
  db: DatabaseSync,
  assetType: AssetType,
  assetBizId: string,
  root?: string,
): AssetVersionRow[] {
  const rows = db
    .prepare(
      `${VERSION_SELECT}
       WHERE v.asset_type = ? AND v.asset_biz_id = ?
         AND v.deleted_at IS NULL AND f.lifecycle = 'active'
       ORDER BY v.id`,
    )
    .all(assetType, assetBizId) as unknown as VersionJoinRow[]
  const usage = readUsage(db, rows.map((r) => String(r.version_biz_id ?? '')))
  return rows.map((r) =>
    mapVersion(r, usage.get(String(r.version_biz_id ?? '')) ?? { shot: 0, job: 0 }, root),
  )
}

function statusOf(pendingCount: number, adoptedCount: number): AssetSummary['status'] {
  if (adoptedCount > 0) return '已准备'
  if (pendingCount > 0) return '待审核'
  return '未准备'
}

/**
 * 三类资产 + 各自的版本统计。
 * 版本一次全查出来在内存里分组，避免每个资产一条 SQL。
 */
export function listAssets(db: DatabaseSync): AssetSummary[] {
  const rows = db
    .prepare(
      `${VERSION_SELECT}
       WHERE v.deleted_at IS NULL AND f.lifecycle = 'active'
       ORDER BY v.id`,
    )
    .all() as unknown as VersionJoinRow[]
  const groups = new Map<string, VersionJoinRow[]>()
  for (const r of rows) {
    const key = `${r.asset_type}:${r.asset_biz_id}`
    const list = groups.get(key)
    if (list) list.push(r)
    else groups.set(key, [r])
  }

  const out: AssetSummary[] = []
  const failedKeys = failedGenerationKeys(db).assets
  for (const type of ASSET_TYPES) {
    const spec = ASSETS[type]
    const assets = db
      .prepare(
        `SELECT biz_id, name, ${spec.descriptionField} AS description
         FROM ${spec.table} WHERE deleted_at IS NULL ORDER BY id`,
      )
      .all() as { biz_id?: string; name?: string; description?: string | null }[]
    for (const a of assets) {
      const bizId = String(a.biz_id ?? '')
      const versions = groups.get(`${type}:${bizId}`) ?? []
      const pendingCount = versions.filter((v) => isPendingReview(v.review_status)).length
      const adoptedCount = versions.filter((v) => reviewStatusOf(v.review_status) === 'adopted').length
      const def = versions.find((v) => Number(v.is_default) === 1 && v.media_kind !== 'video')
      // 版本按 id 升序查出来 → 最后一版就是最新一版
      const latest = versions[versions.length - 1]
      out.push({
        assetType: type,
        assetBizId: bizId,
        name: String(a.name ?? bizId),
        description: a.description === null || a.description === undefined || a.description === ''
          ? null
          : String(a.description),
        status: statusOf(pendingCount, adoptedCount),
        pendingCount,
        adoptedCount,
        versionCount: versions.length,
        generationFailed: failedKeys.has(assetFailureKey(type, bizId)),
        defaultVersion: def
          ? {
            bizId: def.version_biz_id,
            relPath: def.rel_path,
            versionNo: Number(def.version_no ?? 0),
            viewKind: String(def.view_kind ?? ''),
          }
          : null,
        latestSource: latest ? sourceOf(String(latest.source_type ?? '')) : null,
      })
    }
  }
  return out
}

/** 资料字段（只读）+ 全部版本 */
export function assetDetail(
  db: DatabaseSync,
  req: { assetType: AssetType; assetBizId: string },
  root?: string,
): AssetDetail {
  const spec = specOf(req.assetType)
  const row = db
    .prepare(`SELECT * FROM ${spec.table} WHERE biz_id = ? AND deleted_at IS NULL`)
    .get(req.assetBizId) as Record<string, unknown> | undefined
  if (!row) {
    throw new MediaAssetError(
      'assetNotFound',
      mainI18n.t('mainProjectMedia.assets.notFound', { label: labelOf(spec), id: req.assetBizId }),
    )
  }

  // 生成端要用项目整体视觉定位（doc_project_info.visual_style），详情里一并带出
  const project = db
    .prepare(`SELECT visual_style FROM doc_project_info WHERE id = 1 AND deleted_at IS NULL`)
    .get() as { visual_style?: string | null } | undefined

  // 该资产归属对象的提示词（锚点提示词等）：按 id 升序，资产生成页据此选默认来源
  const promptRows = db
    .prepare(
      `SELECT biz_id, prompt_type, purpose, content
       FROM doc_prompt
       WHERE owner_type = ? AND owner_biz_id = ? AND deleted_at IS NULL
       ORDER BY id`,
    )
    .all(req.assetType, req.assetBizId) as {
      biz_id?: string
      prompt_type?: string | null
      purpose?: string | null
      content?: string | null
    }[]

  const fields: Record<string, string | number | null> = {}
  for (const col of spec.fields) {
    const v = row[col]
    fields[col] = v === null || v === undefined
      ? null
      : typeof v === 'number' ? v : String(v)
  }

  // 道具 → 角色引用（asset_reference）：正 / 反向一起读，
  // 界面与生图页都用这一份，不再各自解析数据库
  const { references, referencedBy } = listAssetReferenceViews(db, {
    assetType: req.assetType,
    assetBizId: req.assetBizId,
  })
  // 资产变体（asset_variant）：只读的变体来源 / 直接变体 / 上级链，供关系区展示；不改数据与生成
  const variantSummary = readAssetVariantSummary(db, req.assetBizId)

  return {
    assetType: req.assetType,
    assetBizId: req.assetBizId,
    name: String(row.name ?? req.assetBizId),
    fields,
    projectVisualStyle: project?.visual_style ? String(project.visual_style) : null,
    prompts: promptRows.map((p) => ({
      bizId: String(p.biz_id ?? ''),
      promptType: String(p.prompt_type ?? ''),
      purpose: p.purpose === null || p.purpose === undefined ? null : String(p.purpose),
      content: String(p.content ?? ''),
    })),
    versions: readVersions(db, req.assetType, req.assetBizId, root),
    // R-026：生成结果先落文件；已下载、还没保存成版本的图在这里给界面「就地保存」
    pendingResults: readPendingResults(db, {
      assetType: req.assetType,
      assetBizId: req.assetBizId,
    }),
    references,
    referencedBy,
    variantFrom: variantSummary.variantFrom,
    variants: variantSummary.variants,
    variantChain: variantSummary.variantChain,
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? row.created_at ?? 0),
  }
}

export interface CreateAssetInput {
  assetType: AssetType
  name: string
  /** 描述（角色落到 background，场景/道具落到 description） */
  description?: string
}

/**
 * 新建资产 —— 内部走资料中心 `createDoc`，正式 ID 由它发号。
 * 重名拒绝（`duplicateName`）：资产中心的卡片按名字认人，同名会分不清。
 */
export function createAsset(db: DatabaseSync, input: CreateAssetInput): DocCreateResult {
  if (!ASSET_TYPES.includes(input.assetType)) {
    throw new MediaAssetError(
      'badAssetType',
      mainI18n.t('mainProjectMedia.assets.createOnlyThree'),
    )
  }
  const spec = specOf(input.assetType)
  const name = (input.name ?? '').trim()
  if (!name) {
    throw new MediaAssetError(
      'nameRequired',
      mainI18n.t('mainProjectMedia.assets.nameRequired', { label: labelOf(spec) }),
    )
  }

  const dup = db
    .prepare(`SELECT biz_id FROM ${spec.table} WHERE name = ? AND deleted_at IS NULL LIMIT 1`)
    .get(name) as { biz_id?: string } | undefined
  if (dup) {
    throw new MediaAssetError(
      'duplicateName',
      mainI18n.t('mainProjectMedia.assets.duplicateName', {
        label: labelOf(spec),
        name,
        id: String(dup.biz_id ?? ''),
      }),
    )
  }

  const fields: Record<string, string> = { name }
  const description = (input.description ?? '').trim()
  if (description) fields[spec.descriptionField] = description

  return createDoc(db, { category: input.assetType, fields })
}

interface RelatedShotRow {
  biz_id: string
  episode_biz_id: string
  shot_number: number
  shot_size: string | null
}

/** 集显示名：EP01（优先 episode_number，缺资料时从 biz_id 里的数字兜底） */
function episodeLabelOf(bizId: string, numbers: Map<string, number>): string {
  const n = numbers.get(bizId)
  if (n !== undefined && Number.isFinite(n) && n > 0) return `EP${String(n).padStart(2, '0')}`
  const m = /(\d+)/.exec(bizId)
  return m ? `EP${String(Number(m[1])).padStart(2, '0')}` : bizId
}

/**
 * 导入格式还允许镜头行自带 `characters` / `props` 数组（等价于关系表）。
 * 当前 schema 的 doc_shot 没有这两列；列存在时才认（前向兼容，不写死表结构）。
 */
function shotsWithJsonTarget(
  db: DatabaseSync,
  column: 'characters' | 'props',
  assetBizId: string,
  assetName: string,
): string[] {
  const cols = db.prepare(`PRAGMA table_info(doc_shot)`).all() as { name?: string }[]
  if (!cols.some((c) => String(c.name) === column)) return []
  const rows = db
    .prepare(`SELECT biz_id, ${column} AS raw FROM doc_shot WHERE deleted_at IS NULL`)
    .all() as { biz_id?: string; raw?: string | null }[]
  const out: string[] = []
  for (const r of rows) {
    if (r.raw === null || r.raw === undefined || r.raw === '') continue
    let list: unknown
    try {
      list = JSON.parse(String(r.raw))
    } catch {
      continue
    }
    if (!Array.isArray(list)) continue
    if (list.some((x) => {
      const v = String(x).trim()
      return v === assetBizId || v === assetName
    })) {
      out.push(String(r.biz_id ?? ''))
    }
  }
  return out
}

/**
 * 关联镜头：这个资产被哪些镜头用到。
 *   角色：doc_relationship(shot_character) 或 shot.characters JSON
 *   场景：shot.scene_biz_id 或场次(doc_scene_occurrence.scene_biz_id)
 *   道具：doc_relationship(shot_prop) 或 shot.props JSON
 * 结果按分集、镜号排序。
 */
export function relatedShots(
  db: DatabaseSync,
  req: { assetType: AssetType; assetBizId: string },
): AssetRelatedShot[] {
  if (!ASSET_TYPES.includes(req.assetType)) {
    throw new MediaAssetError(
      'badAssetType',
      mainI18n.t('mainProjectMedia.assets.relatedShotUnsupported'),
    )
  }
  const spec = specOf(req.assetType)
  const owner = db
    .prepare(`SELECT name FROM ${spec.table} WHERE biz_id = ? AND deleted_at IS NULL`)
    .get(req.assetBizId) as { name?: string } | undefined
  if (!owner) {
    throw new MediaAssetError(
      'assetNotFound',
      mainI18n.t('mainProjectMedia.assets.notFound', { label: labelOf(spec), id: req.assetBizId }),
    )
  }
  const assetName = String(owner.name ?? '')

  const ids = new Set<string>()
  if (req.assetType === 'scene') {
    const rows = db
      .prepare(
        `SELECT s.biz_id
         FROM doc_shot s
         LEFT JOIN doc_scene_occurrence o ON o.biz_id = s.scene_occurrence_biz_id
         WHERE s.deleted_at IS NULL
           AND (s.scene_biz_id = ? OR (o.deleted_at IS NULL AND o.scene_biz_id = ?))`,
      )
      .all(req.assetBizId, req.assetBizId) as { biz_id?: string }[]
    for (const r of rows) ids.add(String(r.biz_id ?? ''))
  } else {
    const kind = req.assetType === 'character' ? 'shot_character' : 'shot_prop'
    const rows = db
      .prepare(
        `SELECT DISTINCT source_biz_id FROM doc_relationship
         WHERE relation_kind = ? AND target_biz_id = ? AND deleted_at IS NULL`,
      )
      .all(kind, req.assetBizId) as { source_biz_id?: string }[]
    for (const r of rows) ids.add(String(r.source_biz_id ?? ''))
    for (const id of shotsWithJsonTarget(
      db,
      req.assetType === 'character' ? 'characters' : 'props',
      req.assetBizId,
      assetName,
    )) {
      ids.add(id)
    }
  }

  const shotIds = [...ids].filter(Boolean)
  if (shotIds.length === 0) return []

  const rows = db
    .prepare(
      `SELECT biz_id, episode_biz_id, shot_number, shot_size FROM doc_shot
       WHERE biz_id IN (${shotIds.map(() => '?').join(',')})
         AND deleted_at IS NULL`,
    )
    .all(...shotIds) as unknown as RelatedShotRow[]

  const numbers = new Map<string, number>()
  for (const e of db.prepare(`SELECT biz_id, episode_number FROM doc_episode`).all() as {
    biz_id?: string
    episode_number?: number
  }[]) {
    const n = Number(e.episode_number)
    if (Number.isFinite(n) && n > 0) numbers.set(String(e.biz_id ?? ''), n)
  }

  const sorted = rows.slice().sort((a, b) => {
    const ea = String(a.episode_biz_id)
    const eb = String(b.episode_biz_id)
    const na = numbers.get(ea) ?? Number.MAX_SAFE_INTEGER
    const nb = numbers.get(eb) ?? Number.MAX_SAFE_INTEGER
    return na - nb || ea.localeCompare(eb) || Number(a.shot_number) - Number(b.shot_number)
  })

  return sorted.map((r) => ({
    shotBizId: String(r.biz_id),
    episodeLabel: episodeLabelOf(String(r.episode_biz_id), numbers),
    shotNumber: Number(r.shot_number),
    shotSize: r.shot_size === null || r.shot_size === '' ? null : String(r.shot_size),
  }))
}

export interface ImportImagesInput {
  assetType: AssetType
  assetBizId: string
  /** Main 进程选好的文件绝对路径（Renderer 不碰 fs） */
  files: string[]
  /**
   * 导入到的用途/视图（R-032）；不传 = 空串（未指定）。
   * 角色 / 场景 / 道具必须是注册表里的视图；镜头图片不接受视图。
   */
  viewKind?: string
  /** B-22 / UI-07 §15.4：用户主动填写的外部工具名（只作来源记录，不参与身份） */
  sourceTool?: string
}

interface AcceptedFile {
  src: string
  ext: string
  fileName: string
  size: number
  sha256: string
}

function hashExistsForAsset(
  db: DatabaseSync,
  sha256: string,
  assetType: AssetType,
  assetBizId: string,
): boolean {
  const row = db
    .prepare(
      `SELECT 1 AS hit
       FROM doc_media_version v
       JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
       WHERE f.sha256 = ? AND v.asset_type = ? AND v.asset_biz_id = ?
       LIMIT 1`,
    )
    .get(sha256, assetType, assetBizId) as { hit?: number } | undefined
  return row?.hit === 1
}

/** 校验导入目标（资产存在 + 视图合法）；导入与预览共用，保证预览看到的就是导入会做的。 */
function validateImportTarget(
  db: DatabaseSync,
  input: ImportImagesInput,
): { spec: ReturnType<typeof specOf>; viewKind: string } {
  const spec = specOf(input.assetType)
  const owner = db
    .prepare(`SELECT biz_id FROM ${spec.table} WHERE biz_id = ? AND deleted_at IS NULL`)
    .get(input.assetBizId) as { biz_id?: string } | undefined
  if (!owner) {
    throw new MediaAssetError(
      'assetNotFound',
      mainI18n.t('mainProjectMedia.assets.notFound', { label: labelOf(spec), id: input.assetBizId }),
    )
  }

  const viewKind = String(input.viewKind ?? '').trim()
  if (viewKind) {
    if (input.assetType === 'shot') {
      throw new MediaAssetError(
        'badViewKind',
        mainI18n.t('mainProjectMedia.assets.shotViewUnsupported'),
      )
    }
    if (!isRegisteredViewKind(viewKind, input.assetType)) {
      throw new MediaAssetError(
        'badViewKind',
        mainI18n.t('mainProjectMedia.assets.badViewKind', {
          label: labelOf(spec),
          view: viewKind,
        }),
      )
    }
  }
  return { spec, viewKind }
}

interface InspectedImage {
  file: string
  name: string
  ext: string
  /** 读不到时为 null */
  size: number | null
  sha256: string | null
  /** 本次选择内重复，或该资产已有相同内容（导入会跳过） */
  duplicate: boolean
  /** 拒绝 / 跳过原因；可导入时为 null */
  reason: string | null
  /** 已通过校验、可以导入 */
  accepted: AcceptedFile | null
  /** 预览用（已读进内存）；读取失败为 null */
  buffer: Buffer | null
}

/**
 * 单个文件的校验（类型 / 存在 / 可读 / 同资产同哈希）。
 * importImages 与 previewImportImages 共用，避免「预览说能导、导入却失败」。
 */
function inspectImageFile(
  db: DatabaseSync,
  input: ImportImagesInput,
  file: string,
  seen: Set<string>,
): InspectedImage {
  const name = basename(file)
  const ext = extname(file).toLowerCase()
  const base = {
    file, name, ext, size: null as number | null, sha256: null as string | null,
    duplicate: false, reason: null as string | null, accepted: null as AcceptedFile | null,
    buffer: null as Buffer | null,
  }
  if (!IMAGE_EXT.has(ext)) {
    return {
      ...base,
      reason: mainI18n.t('mainProjectMedia.assets.unsupportedImageType', {
        ext: ext || mainI18n.t('mainProjectMedia.common.noExtension'),
      }),
    }
  }
  if (!existsSync(file)) {
    return { ...base, reason: mainI18n.t('mainProjectMedia.assets.fileNotFound') }
  }
  let buf: Buffer
  try {
    buf = readFileSync(file)
  } catch (e) {
    return {
      ...base,
      reason: mainI18n.t('mainProjectMedia.assets.readFailed', { error: (e as Error).message }),
    }
  }
  const sha256 = sha256Buffer(buf)
  if (seen.has(sha256) || hashExistsForAsset(db, sha256, input.assetType, input.assetBizId)) {
    return {
      ...base,
      size: buf.byteLength,
      sha256,
      buffer: buf,
      duplicate: true,
      reason: mainI18n.t('mainProjectMedia.assets.duplicateImage'),
    }
  }
  seen.add(sha256)
  return {
    ...base,
    size: buf.byteLength,
    sha256,
    buffer: buf,
    accepted: { src: file, ext, fileName: name, size: buf.byteLength, sha256 },
  }
}

/** 预览缩略图上限：超过就不往 IPC 里塞整张图（仍可导入，只是不预览） */
const PREVIEW_MAX_BYTES = 8 * 1024 * 1024

/**
 * 导入预览（B-04 / UI-08 §7.2）：只检查、只读文件，**不复制、不写库**。
 * 返回逐文件的名称 / 大小 / 尺寸 / 缩略图 / 失败原因，用户确认后才调 importImages。
 */
export function previewImportImages(
  db: DatabaseSync,
  input: ImportImagesInput,
): AssetImportPreviewResult {
  validateImportTarget(db, input)
  const seen = new Set<string>()
  const items: AssetImportPreviewItem[] = []
  for (const file of input.files) {
    const r = inspectImageFile(db, input, file, seen)
    const dims = r.buffer ? imageSizeOfBuffer(r.buffer) : null
    items.push({
      file: r.file,
      name: r.name,
      size: r.size ?? 0,
      width: dims?.width ?? null,
      height: dims?.height ?? null,
      ok: r.accepted !== null,
      reason: r.reason,
      duplicate: r.duplicate,
      thumbDataUrl: dims && r.buffer && r.buffer.byteLength <= PREVIEW_MAX_BYTES
        ? `data:${mimeOf(r.ext)};base64,${r.buffer.toString('base64')}`
        : null,
    })
  }
  return { items }
}

/**
 * 导入图片：复制到 media/images/<characters|scenes|props>/IMG_000001<ext>，
 * 每个文件一条 doc_media_file + 一条 pending 的 doc_media_version。
 * 同资产已有相同 sha256 → 计入 skipped；不支持的类型计入 rejected。
 */
export function importImages(
  db: DatabaseSync,
  root: string,
  input: ImportImagesInput,
): AssetImportResult {
  const { spec, viewKind } = validateImportTarget(db, input)
  const sourceTool = String(input.sourceTool ?? '').trim() || null

  const rejected: { file: string; reason: string }[] = []
  const accepted: AcceptedFile[] = []
  const seen = new Set<string>()
  let skipped = 0

  for (const file of input.files) {
    const r = inspectImageFile(db, input, file, seen)
    if (r.accepted) accepted.push(r.accepted)
    else if (r.duplicate) skipped++
    else if (r.reason) rejected.push({ file: r.name, reason: r.reason })
  }

  if (accepted.length === 0) return { imported: 0, skipped, rejected }

  const destRelDir = `media/images/${spec.dir}`
  const destAbsDir = abs(root, destRelDir)
  mkdirSync(destAbsDir, { recursive: true })

  const now = Date.now()
  const copied: string[] = []
  let imported = 0

  try {
    withTransaction(db, {
      actor: 'user',
      note: mainI18n.t('mainProjectMedia.assets.importNote', { label: labelOf(spec) }),
    }, (tx) => {
      for (const a of accepted) {
        // 身份 = sha256（迁移 48 起全库唯一）：同内容已在别处登记就直接复用，
        // 不再复制第二份、也不新增 doc_media_file 行；版本仍按当前资产独立建。
        const existing = db
          .prepare(
            `SELECT biz_id, rel_path FROM doc_media_file
              WHERE sha256 = ? AND lifecycle <> 'deleted'
              ORDER BY id LIMIT 1`,
          )
          .get(a.sha256) as { biz_id?: string; rel_path?: string } | undefined

        let fileBizId = ''
        let relPath = ''
        if (existing?.biz_id) {
          fileBizId = String(existing.biz_id)
          relPath = String(existing.rel_path ?? '')
        } else {
          // E-32：可读 ID 从统一发号器取；库里有记录或磁盘上有孤儿文件都继续取下一个号
          fileBizId = allocateReadableId(db, 'IMG')
          relPath = `${destRelDir}/${fileBizId}${a.ext}`
          while (relPathTaken(db, relPath) || existsSync(abs(root, relPath))) {
            fileBizId = allocateReadableId(db, 'IMG')
            relPath = `${destRelDir}/${fileBizId}${a.ext}`
          }

          copyFileSync(a.src, abs(root, relPath))
          copied.push(abs(root, relPath))

          db.prepare(
            `INSERT INTO doc_media_file(
               biz_id, rel_path, file_name, mime, size, sha256, source_type,
               source_tool, lifecycle, status, created_at
             ) VALUES(?,?,?,?,?,?, 'imported', ?, 'active', 'ok', ?)`,
          ).run(
            fileBizId, relPath, a.fileName, mimeOf(a.ext), a.size, a.sha256,
            sourceTool, now,
          )
        }
        // 同内容文件已登记（复用旧行）时也补记工具名；已有值不覆盖
        if (sourceTool) {
          db.prepare(
            `UPDATE doc_media_file SET source_tool = COALESCE(NULLIF(source_tool, ''), ?)
             WHERE biz_id = ?`,
          ).run(sourceTool, fileBizId)
        }

        // R-046：媒体版本的唯一入口（MV_ 可读 ID + 版本号都在里面发）
        const created = createMediaVersion(db, {
          mediaFileBizId: fileBizId,
          assetType: input.assetType,
          assetBizId: input.assetBizId,
          mediaKind: 'image',
          viewKind,
          reviewStatus: 'candidate',
        })
        const versionBizId = created.versionBizId

        tx.record({
          op: 'media-import',
          entity: 'doc_media_version',
          before: null,
          after: {
            biz_id: versionBizId,
            version_no: created.versionNo,
            media_file: { biz_id: fileBizId, rel_path: relPath, sha256: a.sha256 },
            asset_type: input.assetType,
            asset_biz_id: input.assetBizId,
            view_kind: viewKind,
            review_status: 'candidate',
            ...(sourceTool ? { source_tool: sourceTool } : {}),
          },
          note: sourceTool
            ? mainI18n.t('mainProjectMedia.assets.importFileToolNote', {
              file: a.fileName,
              tool: sourceTool,
            })
            : mainI18n.t('mainProjectMedia.assets.importFileNote', { file: a.fileName }),
        })
        imported++
      }
    })
  } catch (e) {
    // 事务回滚了，磁盘上的副本也要清掉
    for (const p of copied) {
      try { rmSync(p, { force: true }) } catch { /* 尽力而为 */ }
    }
    throw e
  }

  return { imported, skipped, rejected }
}

interface VersionDbRow {
  biz_id: string
  media_file_biz_id: string
  asset_type: string
  asset_biz_id: string
  media_kind: string
  view_kind: string
  review_status: string
  is_default: number
  created_at: number
  deleted_at: number | null
}

function readVersion(db: DatabaseSync, versionBizId: string): VersionDbRow {
  const row = db
    .prepare(
      `SELECT biz_id, media_file_biz_id, asset_type, asset_biz_id, media_kind,
              view_kind, review_status, is_default, created_at, deleted_at
       FROM doc_media_version WHERE biz_id = ?`,
    )
    .get(versionBizId) as VersionDbRow | undefined
  if (!row) {
    throw new MediaAssetError(
      'versionNotFound',
      mainI18n.t('mainProjectMedia.assets.versionNotFound', { id: versionBizId }),
    )
  }
  return row
}

/**
 * 已删除 = `deleted_at` 有值（迁移 44 起唯一删除标记）。
 * 新删除不再改 `review_status`（E-17：它保持删除前的值，前值另有 `deleted_prev_status`）；
 * 历史行可能还写着 `review_status='deleted'`，以 `isMediaVersionDeleted` 统一判定。
 */
function isVersionDeleted(v: VersionDbRow): boolean {
  return isMediaVersionDeleted(v)
}

function changeOf(db: DatabaseSync, versionBizId: string): AssetVersionChange {
  const v = readVersion(db, versionBizId)
  return {
    versionBizId: v.biz_id,
    // 对界面而言「已删」仍是一个明确的对外状态；落库事实看 deleted_at（E-17）
    reviewStatus: isVersionDeleted(v) ? 'deleted' : reviewStatusOf(v.review_status),
    isDefault: Number(v.is_default) === 1,
  }
}

/**
 * 采用前校验：版本对应的文件必须存在、可读、非空（B 路验收缺口 1）。
 *
 * 只读 stat + open 一次，不把整段视频读进内存；任何一项不符都明确报错，
 * 且**不写库**（状态保持原样）。错误码：fileMissing / fileUnreadable / fileEmpty。
 */
function assertVersionFileReadable(db: DatabaseSync, root: string, versionBizId: string): void {
  const v = readVersion(db, versionBizId)
  const file = db
    .prepare(`SELECT rel_path FROM doc_media_file WHERE biz_id = ?`)
    .get(v.media_file_biz_id) as { rel_path?: string } | undefined
  const relPath = String(file?.rel_path ?? '').trim()
  if (!relPath) {
    throw new MediaAssetError(
      'fileMissing',
      mainI18n.t('mainProjectMedia.assets.versionNoPath', { id: versionBizId }),
    )
  }
  const diskPath = abs(root, relPath)
  if (!existsSync(diskPath)) {
    throw new MediaAssetError(
      'fileMissing',
      mainI18n.t('mainProjectMedia.assets.versionFileMissing', {
        id: versionBizId,
        path: relPath,
      }),
    )
  }
  let size = 0
  try {
    size = statSync(diskPath).size
  } catch (e) {
    throw new MediaAssetError(
      'fileUnreadable',
      mainI18n.t('mainProjectMedia.assets.versionFileUnreadable', {
        id: versionBizId,
        path: relPath,
        error: (e as Error).message,
      }),
    )
  }
  if (size <= 0) {
    throw new MediaAssetError(
      'fileEmpty',
      mainI18n.t('mainProjectMedia.assets.versionFileEmpty', {
        id: versionBizId,
        path: relPath,
      }),
    )
  }
  try {
    closeSync(openSync(diskPath, 'r'))
  } catch (e) {
    throw new MediaAssetError(
      'fileUnreadable',
      mainI18n.t('mainProjectMedia.assets.versionFileNotReadable', {
        id: versionBizId,
        path: relPath,
        error: (e as Error).message,
      }),
    )
  }
}

/**
 * 采用（R-027 / R-029 / 迁移 28）：
 *   图片 candidate → adopted
 *   视频 pending_review → adopted
 * 已 adopted 幂等；deleted 不能复活；rejected 是「暂不采用」，不能直接采用。
 * 采用时写 doc_media_usage：镜头 → target_type='shot'，角色/场景/道具 → 'asset'。
 * **文件缺失 / 不可读 / 空 → 拒绝采用，不写状态**（B 路验收缺口 1）。
 */
export function adoptVersion(
  db: DatabaseSync,
  root: string,
  versionBizId: string,
): AssetVersionChange {
  if (!String(root ?? '').trim()) {
    throw new MediaAssetError('badRoot', mainI18n.t('mainProjectMedia.common.rootRequired'))
  }
  const v = readVersion(db, versionBizId)
  const current = reviewStatusOf(v.review_status)
  const isVideo = v.media_kind === 'video'

  if (isVersionDeleted(v)) {
    throw new MediaAssetError(
      'versionDeleted',
      mainI18n.t('mainProjectMedia.assets.versionDeletedAdopt', { id: versionBizId }),
    )
  }
  if (current !== 'adopted') {
    if (isVideo && current !== 'pending_review') {
      throw new MediaAssetError(
        'badReviewStatus',
        mainI18n.t('mainProjectMedia.assets.videoAdoptOnlyPending', {
          id: versionBizId,
          status: current,
        }),
      )
    }
    if (!isVideo && current !== 'candidate') {
      throw new MediaAssetError(
        'badReviewStatus',
        mainI18n.t('mainProjectMedia.assets.imageAdoptOnlyCandidate', {
          id: versionBizId,
          status: current,
        }),
      )
    }
  }
  // 校验放在状态检查之后、写库之前：状态不允许时先报状态错，状态允许但文件坏了报文件错
  assertVersionFileReadable(db, root, versionBizId)

  const usageTarget = usageTargetTypeOf(v.asset_type)
  const note = isVideo
    ? mainI18n.t('mainProjectMedia.assets.adoptVideoNote')
    : mainI18n.t('mainProjectMedia.assets.adoptImageNote')
  withTransaction(db, { actor: 'user', note }, () => {
    // 审核状态只经 transitionReview（R-029 / R-044）
    transitionReview(db, versionBizId, 'adopt', { op: 'media-adopt', note })
    // 采用即建立业务引用；重复采用不会写出第二行（UNIQUE + INSERT OR IGNORE）
    recordMediaUsage(db, {
      mediaVersionBizId: versionBizId,
      targetType: usageTarget,
      targetBizId: v.asset_biz_id,
    })
  })
  return changeOf(db, versionBizId)
}

/**
 * 批量采用（UI-06 §8.3）：多选候选一次确认。
 * 逐张走 adoptVersion —— 版本号 / 使用关系 / change_log 都还是单条路径，不另造写法。
 * **只改采用状态，不设默认**：默认必须由用户对单张图单独指定（R-005）。
 * 文件缺失 / 不可读的版本进入 skipped（带原因），其余照常采用。
 */
export function adoptVersions(
  db: DatabaseSync,
  root: string,
  versionBizIds: string[],
): AssetBatchAdoptResult {
  const ids = [...new Set(versionBizIds.map((s) => String(s ?? '').trim()).filter(Boolean))]
  let adopted = 0
  let alreadyAdopted = 0
  const skipped: { versionBizId: string; reason: string }[] = []
  for (const id of ids) {
    try {
      const before = readVersion(db, id)
      const change = adoptVersion(db, root, id)
      if (change.reviewStatus === 'adopted') {
        if (reviewStatusOf(before.review_status) === 'adopted') alreadyAdopted++
        else adopted++
      } else {
        skipped.push({
          versionBizId: id,
          reason: mainI18n.t('mainProjectMedia.assets.adoptSkipped', {
            status: change.reviewStatus,
          }),
        })
      }
    } catch (e) {
      skipped.push({ versionBizId: id, reason: (e as Error).message })
    }
  }
  return { adopted, alreadyAdopted, skipped }
}

/**
 * 报错里的中文类型名用 `specOf` 的 label；这里只查文档列出的三类引用。
 * 历史任务没有资产外键，资产 ID 记在 `doc_job.request_json` 快照里 → 解析后比对，
 * 不用 LIKE 单独当依据（同名资产 ID 前缀不会被误算）。
 */
function countJobsReferencingAsset(
  db: DatabaseSync,
  assetType: AssetType,
  assetBizId: string,
): number {
  const rows = db
    .prepare(
      `SELECT request_json FROM doc_job
       WHERE request_json IS NOT NULL AND request_json LIKE ?`,
    )
    .all(`%${assetBizId}%`) as { request_json?: string | null }[]
  let count = 0
  for (const r of rows) {
    let req: Record<string, unknown> | null = null
    try {
      req = JSON.parse(String(r.request_json ?? '')) as Record<string, unknown>
    } catch {
      continue
    }
    if (req && req.assetType === assetType && req.assetBizId === assetBizId) count++
  }
  return count
}

/**
 * 逻辑删除资产主体（UI-06 §14 / 讨论20 R-014，B 路验收缺口 2）。
 *
 * 先检查三类引用：镜头引用 / 媒体版本 / 历史任务。有引用 → 返回 referenced + 计数，
 * **不删除**；无引用 → 只写 `deleted_at`（图片文件、版本、历史任务全部保留），
 * 并把编号在 doc_id_index 里标 deleted（号不复用）。
 * 镜头（assetType='shot'）不从这里删，请在分镜工作台处理。
 */
export function deleteAsset(
  db: DatabaseSync,
  req: { assetType: AssetType; assetBizId: string },
): AssetDeleteResult {
  if (!ASSET_TYPES.includes(req.assetType)) {
    throw new MediaAssetError(
      'badAssetType',
      mainI18n.t('mainProjectMedia.assets.deleteOnlyThree'),
    )
  }
  const spec = specOf(req.assetType)
  const row = db
    .prepare(`SELECT biz_id FROM ${spec.table} WHERE biz_id = ? AND deleted_at IS NULL`)
    .get(req.assetBizId) as { biz_id?: string } | undefined
  if (!row) {
    throw new MediaAssetError(
      'assetNotFound',
      mainI18n.t('mainProjectMedia.assets.notFound', { label: labelOf(spec), id: req.assetBizId }),
    )
  }

  const shotCount = relatedShots(db, req).length
  const versionRow = db
    .prepare(
      `SELECT COUNT(*) AS n FROM doc_media_version
       WHERE asset_type = ? AND asset_biz_id = ? AND deleted_at IS NULL`,
    )
    .get(req.assetType, req.assetBizId) as { n?: number } | undefined
  const versionCount = Number(versionRow?.n ?? 0)
  const jobCount = countJobsReferencingAsset(db, req.assetType, req.assetBizId)

  const refs: AssetDeleteResult['refs'] = []
  if (shotCount > 0) {
    refs.push({ kind: 'shot', label: mainI18n.t('mainProjectMedia.assets.refShot'), count: shotCount })
  }
  if (versionCount > 0) {
    refs.push({
      kind: 'mediaVersion',
      label: mainI18n.t('mainProjectMedia.assets.refMediaVersion'),
      count: versionCount,
    })
  }
  if (jobCount > 0) {
    refs.push({ kind: 'job', label: mainI18n.t('mainProjectMedia.assets.refJob'), count: jobCount })
  }
  const refCount = refs.reduce((n, r) => n + r.count, 0)

  if (refCount > 0) {
    return {
      ok: false,
      deleted: false,
      reason: 'referenced',
      refCount,
      refs,
      message: mainI18n.t('mainProjectMedia.assets.referencedDeleteBlocked', {
        label: labelOf(spec),
        count: refCount,
        refs: refs.map((r) => `${r.label} ${r.count}`).join(' / '),
      }),
    }
  }

  const meta = metaOf(req.assetType)
  if (!meta) {
    throw new MediaAssetError(
      'badAssetType',
      mainI18n.t('mainProjectMedia.common.unknownAssetType', { type: req.assetType }),
    )
  }
  withTransaction(db, {
    actor: 'user',
    note: mainI18n.t('mainProjectMedia.assets.deleteAssetNote', { label: labelOf(spec) }),
  }, (tx) => {
    db.prepare(`UPDATE ${spec.table} SET deleted_at = ? WHERE biz_id = ?`).run(
      Date.now(),
      req.assetBizId,
    )
    retireId(db, meta, req.assetBizId)
    tx.record({
      op: 'asset-delete',
      entity: spec.table,
      before: null,
      after: { deleted_at: Date.now() },
      note: mainI18n.t('mainProjectMedia.assets.deleteAssetRecordNote', {
        label: labelOf(spec),
        id: req.assetBizId,
      }),
    })
  })
  return {
    ok: true,
    deleted: true,
    refCount: 0,
    refs: [],
    message: mainI18n.t('mainProjectMedia.assets.deletedMessage', {
      label: labelOf(spec),
      id: req.assetBizId,
    }),
  }
}

/**
 * 深度查找 JSON 里的字符串值是否等于 needle —— 任务快照里的引用不靠 LIKE 单独判定，
 * 避免相似 ID 前缀误算（与 `countJobsReferencingAsset` 同口径）。
 */
function jsonReferencesValue(value: unknown, needle: string): boolean {
  if (typeof value === 'string') return value === needle
  if (Array.isArray(value)) return value.some((v) => jsonReferencesValue(v, needle))
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some((v) => jsonReferencesValue(v, needle))
  }
  return false
}

/**
 * B-10 / UI-06 §9.4：这一版图片被哪些**业务对象**引用。
 *   · doc_media_usage：target_type='shot'（分镜使用）/ 'job'（视频任务输入图）；
 *   · doc_job.request_json：出图 / 视频任务快照里固定了这张图（B-03 / B-02）；
 * 'asset'（资产自身采用）与 'result'（结果文件）不算外部引用。
 */
function mediaVersionReferences(
  db: DatabaseSync,
  versionBizId: string,
): { shots: number; jobBizIds: string[] } {
  const shotRow = db
    .prepare(
      `SELECT COUNT(*) AS n FROM doc_media_usage
       WHERE media_version_biz_id = ? AND target_type = 'shot'`,
    )
    .get(versionBizId) as { n?: number } | undefined
  const shots = Number(shotRow?.n ?? 0)

  const jobIds = new Set<string>()
  const usageRows = db
    .prepare(
      `SELECT target_biz_id FROM doc_media_usage
       WHERE media_version_biz_id = ? AND target_type = 'job'`,
    )
    .all(versionBizId) as { target_biz_id?: string }[]
  for (const r of usageRows) {
    const id = String(r.target_biz_id ?? '').trim()
    if (id) jobIds.add(id)
  }
  const jobRows = db
    .prepare(`SELECT biz_id, request_json FROM doc_job WHERE request_json LIKE ?`)
    .all(`%${versionBizId}%`) as { biz_id?: string; request_json?: string | null }[]
  for (const r of jobRows) {
    let req: unknown = null
    try {
      req = JSON.parse(String(r.request_json ?? ''))
    } catch {
      continue
    }
    if (jsonReferencesValue(req, versionBizId)) {
      const id = String(r.biz_id ?? '').trim()
      if (id) jobIds.add(id)
    }
  }
  return { shots, jobBizIds: [...jobIds] }
}

/**
 * 不采用 / 删除（R-029 / R-035 / 迁移 28）：
 *   图片：candidate / adopted → deleted（逻辑删除，从列表隐藏；先清默认）
 *   视频：pending_review / adopted → rejected（「暂不采用」，不是删除）
 * 已 deleted / rejected 幂等；deleted 不能被再次标成 rejected。
 *
 * B-10：图片被任务 / 分镜引用时**默认拒绝删除**（与镜头图 `deleteImage` 同口径），
 * 用户看过引用计数后显式 `confirmReferenced:true` 才执行（仍是逻辑删除，不动文件与历史）。
 */
export function rejectVersion(
  db: DatabaseSync,
  versionBizId: string,
  opts: { confirmReferenced?: boolean } = {},
): AssetVersionChange {
  const v = readVersion(db, versionBizId)
  const current = reviewStatusOf(v.review_status)
  const isVideo = v.media_kind === 'video'
  const target = isVideo ? 'rejected' : 'deleted'
  const wasDefault = Number(v.is_default) === 1

  if (isVersionDeleted(v)) {
    if (!isVideo) return changeOf(db, versionBizId)
    throw new MediaAssetError(
      'versionDeleted',
      mainI18n.t('mainProjectMedia.assets.versionDeletedReject', { id: versionBizId }),
    )
  }
  if (isVideo && current !== 'pending_review' && current !== 'adopted' && current !== 'rejected') {
    throw new MediaAssetError(
      'badReviewStatus',
      mainI18n.t('mainProjectMedia.assets.videoRejectInvalid', {
        id: versionBizId,
        status: current,
      }),
    )
  }
  if (!isVideo && current !== 'candidate' && current !== 'adopted') {
    throw new MediaAssetError(
      'badReviewStatus',
      mainI18n.t('mainProjectMedia.assets.imageDeleteInvalid', {
        id: versionBizId,
        status: current,
      }),
    )
  }

  // B-10：引用检查放在写库之前；有引用且未确认 → 明确拒绝并给出计数
  if (!isVideo && !opts.confirmReferenced) {
    const refs = mediaVersionReferences(db, versionBizId)
    if (refs.shots > 0 || refs.jobBizIds.length > 0) {
      const parts: string[] = []
      if (refs.shots > 0) {
        parts.push(mainI18n.t('mainProjectMedia.assets.refShotCount', { count: refs.shots }))
      }
      if (refs.jobBizIds.length > 0) {
        parts.push(mainI18n.t('mainProjectMedia.assets.refJobCount', {
          count: refs.jobBizIds.length,
          ids: refs.jobBizIds.slice(0, 3).join(mainI18n.t('mainProjectMedia.assets.refIdSeparator')),
          more: refs.jobBizIds.length > 3 ? mainI18n.t('mainProjectMedia.assets.refMore') : '',
        }))
      }
      throw new MediaAssetError(
        'versionReferenced',
        mainI18n.t('mainProjectMedia.assets.versionReferenced', {
          id: versionBizId,
          refs: parts.join(' / '),
        }),
      )
    }
  }

  if (current !== target || wasDefault) {
    // 审核状态只经 transitionReview；非 adopted 目标由它一并清默认位
    transitionReview(db, versionBizId, isVideo ? 'reject' : 'delete', {
      op: isVideo ? 'media-reject' : 'media-delete',
      note: isVideo
        ? mainI18n.t('mainProjectMedia.assets.rejectVideoNote')
        : mainI18n.t('mainProjectMedia.assets.deleteImageNote'),
    })
  }
  return changeOf(db, versionBizId)
}

/**
 * 设为默认：只有 adopted 可以；同资产 + 同媒体类别 + 同用途/视图的旧默认先清。
 *
 * 规则本体在 `project/media-default.ts`（唯一写入口，E-09）：这里只做「改完读回」，
 * 不再自己写 is_default —— 资产页 / 取消默认必须是同一段代码。
 *
 * `opts.viewKind` 给了且与版本当前视图不同 → 同一次动作里把版本挪到该视图再设默认
 * （R-032：界面可以在某个视图下「设为该视图默认」）。
 */
export function setDefault(
  db: DatabaseSync,
  versionBizId: string,
  opts: { viewKind?: string } = {},
): AssetVersionChange {
  setMediaDefault(db, versionBizId, { viewKind: opts.viewKind })
  return changeOf(db, versionBizId)
}

/**
 * 取消默认（E-09「取消默认」）：只清默认位，不动审核状态与文件。
 * 本来就不是默认 → 幂等返回（changed=false），界面按当前状态重画即可。
 */
export function clearDefault(
  db: DatabaseSync,
  versionBizId: string,
): AssetVersionChange & { changed: boolean } {
  const out = clearMediaDefault(db, versionBizId)
  return { ...changeOf(db, versionBizId), changed: out.changed }
}

/** 测试与诊断用：确认表在（不参与业务） */
export function mediaAssetTables(db: DatabaseSync): string[] {
  const rows = db
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name LIKE 'doc_media_%' ORDER BY name`,
    )
    .all() as { name?: string }[]
  return rows.map((r) => String(r.name ?? '')).filter(Boolean)
}
