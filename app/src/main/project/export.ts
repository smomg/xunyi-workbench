/**
 * UI-12 交付中心 —— 把已确认素材整理成 UI-12 顶层目录结构的交付包（领域层）。
 *
 * 三段：
 *   planExport      只读：分组 + 默认选择 + 预检告警 + 计划
 *   exportPackage   执行：复制（不移动、不覆盖）→ 写 00 说明 / 清单 → 写交付记录
 *   listDelivery…   交付记录与明细（版本快照：版本 ID / 原始文件名 / 哈希）
 *
 * 交付包结构（界面设计讨论13 §8.4）：
 *   <交付包>/
 *     00_交付说明/README.md、交付清单.csv
 *     01_分镜图片/第01集/第01场/镜头001.png
 *     02_生成视频/第01集/第01场/镜头001.mp4
 *     03_角色参考/CHAR_<资产ID>_V01.png
 *     04_场景参考/SCENE_<资产ID>_V01.png
 *     05_道具参考/PROP_<资产ID>_V01.png
 *     06_其他素材/<未归属镜头 / 资产的图片 / 视频 / 音频 / 其他文件，保留原文件名>
 *     07_项目资料/项目信息.md、四类资料 CSV + Markdown、剧本_EPxxx.md（如有）
 *
 * 交付清单（§12.2）：12 字段，名称与顺序按文档；版本与哈希只进交付记录明细。
 *
 * 规则：
 *   · 内容五类分别勾选：图片 / 视频 / 资产参考图 / 其他媒体 / 项目资料
 *   · 默认选择：镜头图片 = 当前采用图片；镜头视频 = 已采用视频；
 *     资产参考图 = 已采用且设为默认；候选默认不选
 *   · 复制不移动、同名不覆盖（追加 -2）；只创建本次有内容的目录
 *   · 交付名称默认 <项目名>_<时间戳>，可编辑；非法字符拒绝
 *   · 记录存交付名称 / 范围 / 内容 / 统计；明细含版本快照与哈希
 */

import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type {
  AssetReviewStatus,
  ExportAssetType,
  ExportAssets,
  ExportContent,
  ExportFailure,
  ExportFileState,
  ExportFolderNames,
  ExportIssue,
  ExportItemKind,
  ExportMaterialEpisode,
  ExportMaterialRow,
  ExportMaterials,
  ExportMediaKind,
  ExportNamingMode,
  ExportOtherMediaItem,
  ExportOtherMediaType,
  ExportPlan,
  ExportPlanAsset,
  ExportPlanEpisode,
  ExportPlanItem,
  ExportPlanScene,
  ExportPlanShot,
  ExportProgress,
  ExportProjectDoc,
  ExportProjectDocFormat,
  ExportProjectDocKind,
  ExportRecordDetail,
  ExportRecordItem,
  ExportRecordRow,
  ExportReport,
  ExportRerunConfig,
  ExportScope,
  ExportSkip,
  ExportStatus,
  ExportVersionMode,
  ExportWarning,
} from '@shared/ipc-contract'
import { abs } from './layout.ts'
import { withTransaction } from '../db/change-log.ts'
import { allocateReadableId } from '../domain/readable-id.ts'
import { inputVersionByVideoVersion } from './media-usage.ts'
import { freeBytesOf } from '../jobs/disk-space.ts'
import { isShotDurationMissing } from '../../shared/shot-rules.ts'
import {
  DEFAULT_EXPORT_FOLDER_NAMES,
  assetDeliveryDir,
  assetDeliveryFileName,
  episodeFolder,
  episodeLabel,
  extOf,
  folderNamesError,
  isValidDeliveryFileName,
  normalizeFolderNames,
  pad2,
  pad3,
  sceneFolder,
  shotDeliveryDir,
  shotDeliveryFileName,
  uniqueFileName,
} from './export-naming.ts'
import mainI18n from '../i18n.ts'

export class ExportError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'ExportError'
    this.code = code
  }
}

const ASSET_TABLE: Record<'character' | 'scene' | 'prop', string> = {
  character: 'doc_character',
  scene: 'doc_scene',
  prop: 'doc_prop',
}

/** 交付清单「关联资产」字段用的类型名（§12.2：角色、场景、道具等） */
function assetTypeLabel(type: 'character' | 'scene' | 'prop'): string {
  if (type === 'character') return mainI18n.t('mainExport.assetTypes.character')
  if (type === 'scene') return mainI18n.t('mainExport.assetTypes.scene')
  return mainI18n.t('mainExport.assetTypes.prop')
}

const MAX_SQL_PARAMS = 800
const MAX_PACKAGE_NAME = 80
const INVALID_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001F]/
const RESERVED_NAME = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i

function deliveryHeader(): string[] {
  return [
    mainI18n.t('mainExport.manifestHeaders.deliveryFileName'),
    mainI18n.t('mainExport.manifestHeaders.originalFileName'),
    mainI18n.t('mainExport.manifestHeaders.mediaId'),
    mainI18n.t('mainExport.manifestHeaders.mediaType'),
    mainI18n.t('mainExport.manifestHeaders.episode'),
    mainI18n.t('mainExport.manifestHeaders.scene'),
    mainI18n.t('mainExport.manifestHeaders.shot'),
    mainI18n.t('mainExport.manifestHeaders.relatedAsset'),
    mainI18n.t('mainExport.manifestHeaders.source'),
    mainI18n.t('mainExport.manifestHeaders.fileSize'),
    mainI18n.t('mainExport.manifestHeaders.originalFormat'),
    mainI18n.t('mainExport.manifestHeaders.deliveryPath'),
  ]
}

function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

function emptyAssets(): ExportAssets {
  return { character: [], scene: [], prop: [] }
}

// ---------- 内容勾选 ----------

function normalizeContent(input: Partial<ExportContent> | undefined | null): ExportContent {
  return {
    image: Boolean(input?.image),
    video: Boolean(input?.video),
    assets: Boolean(input?.assets),
    otherMedia: Boolean(input?.otherMedia),
    projectDocs: Boolean(input?.projectDocs),
  }
}

function contentSelected(content: ExportContent): boolean {
  return content.image || content.video || content.assets || content.otherMedia || content.projectDocs
}

function contentJson(content: ExportContent): string {
  return JSON.stringify(normalizeContent(content))
}

/** 兼容早期 content 存 'image' | 'video' | 'both' | 'assets' 的记录 */
function contentFromJson(raw: string): ExportContent {
  const text = String(raw ?? '').trim()
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as Partial<ExportContent>
      return normalizeContent(parsed as ExportContent)
    } catch {
      // 落到旧格式分支
    }
  }
  if (text === 'both') return normalizeContent({ image: true, video: true })
  if (text === 'image') return normalizeContent({ image: true })
  if (text === 'video') return normalizeContent({ video: true })
  if (text === 'assets') return normalizeContent({ assets: true })
  return normalizeContent(null)
}

function contentLabel(content: ExportContent): string {
  const labels: string[] = []
  if (content.image) labels.push(mainI18n.t('mainExport.content.image'))
  if (content.video) labels.push(mainI18n.t('mainExport.content.video'))
  if (content.assets) labels.push(mainI18n.t('mainExport.content.assets'))
  if (content.otherMedia) labels.push(mainI18n.t('mainExport.content.otherMedia'))
  if (content.projectDocs) labels.push(mainI18n.t('mainExport.content.projectDocs'))
  return labels.join(' + ') || mainI18n.t('mainExport.content.none')
}

function mediaKindsOf(content: ExportContent): ExportMediaKind[] {
  const kinds: ExportMediaKind[] = []
  if (content.image) kinds.push('image')
  if (content.video) kinds.push('video')
  return kinds
}

// ---------- 命名与校验 ----------

function validatePackageName(raw: string): string {
  const value = String(raw ?? '')
  const name = value.trim()
  if (!name) throw new ExportError('badPackageName', mainI18n.t('mainExport.packageNameErrors.empty'))
  if (name !== value) {
    throw new ExportError('badPackageName', mainI18n.t('mainExport.packageNameErrors.edgeSpaces'))
  }
  if (name.length > MAX_PACKAGE_NAME) {
    throw new ExportError('badPackageName', mainI18n.t('mainExport.packageNameErrors.tooLong', {
      max: MAX_PACKAGE_NAME,
    }))
  }
  if (name === '.' || name === '..') {
    throw new ExportError('badPackageName', mainI18n.t('mainExport.packageNameErrors.dotOnly'))
  }
  if (INVALID_NAME_CHARS.test(name)) {
    throw new ExportError('badPackageName', mainI18n.t('mainExport.packageNameErrors.invalidChars'))
  }
  if (/[. ]$/.test(name)) {
    throw new ExportError('badPackageName', mainI18n.t('mainExport.packageNameErrors.trailingDotOrSpace'))
  }
  if (RESERVED_NAME.test(name)) {
    throw new ExportError('badPackageName', mainI18n.t('mainExport.packageNameErrors.reserved', { name }))
  }
  return name
}

function sanitizePart(s: string): string {
  const cleaned = String(s).trim().replace(/[\\/:*?"<>|]/g, '_')
  return cleaned || mainI18n.t('mainExport.labels.projectFallback')
}

// ---------- 基础读取 ----------

interface DocShotRow {
  biz_id: string
  episode_biz_id: string
  shot_number: number
  duration: number | null
  current_use_media_version_biz_id: string | null
  scene_number: number | null
  shot_description: string | null
}

interface ScopeShot {
  shotBizId: string
  episodeBizId: string
  shotNumber: number
  /** 场次顺序号（doc_scene_occurrence.scene_number）；无场次 = 1（第01场） */
  sceneNumber: number
  duration: number | null
  currentUseVersionBizId: string | null
  /** 镜头画面描述摘要（U12-15：镜头块头显示） */
  description: string | null
}

interface VersionRow {
  version_biz_id: string
  media_file_biz_id: string
  asset_type: string
  asset_biz_id: string
  media_kind: string
  view_kind: string
  review_status: string
  is_default: number
  /** R-046：持久化版本号（交付命名 `_V%02d` 与清单用值一致） */
  version_no: number
  rel_path: string
  file_name: string
  mime: string
  size: number
  sha256: string
  source_type: string
  lifecycle: string
}

export interface PlanExportInput {
  /** 读文件要用的工程根（`rel_path` 是相对它的 POSIX 路径） */
  root: string
  scope: ExportScope
  episodeBizId?: string
  shotBizIds?: string[]
  selection: ExportContent
  versionMode: ExportVersionMode
  /** 文件命名规则（U12-03）；省略 = unified */
  namingMode?: ExportNamingMode
  /** 交付包顶层文件夹名称（U12-08）；省略 = 默认名称 */
  folderNames?: Partial<ExportFolderNames>
  /** 项目资料分类型勾选（U12-07）；省略 = 全部类型 */
  projectDocKinds?: ExportProjectDocKind[]
  /** 项目资料导出格式（U12-07）；省略 = csvMarkdown（兼容旧行为） */
  projectDocFormat?: ExportProjectDocFormat
  manualVersions?: string[]
  /** 其他媒体：素材库 fileBizId 列表 */
  otherMediaIds?: string[]
  /** 交付名称；省略 = <项目名>_<时间戳> */
  packageName?: string
  /** 只用于预检目录是否可写；不创建目录 */
  targetDir?: string
}

function mediaKindOf(v: { media_kind: string }): ExportMediaKind {
  return v.media_kind === 'video' ? 'video' : 'image'
}

function kindLabel(kind: ExportMediaKind): string {
  return kind === 'image'
    ? mainI18n.t('mainExport.mediaKinds.image')
    : mainI18n.t('mainExport.mediaKinds.video')
}

function assetTypeOf(v: { asset_type: string }): ExportAssetType {
  if (v.asset_type === 'character' || v.asset_type === 'scene' || v.asset_type === 'prop') {
    return v.asset_type
  }
  return 'shot'
}

function readScopeShots(db: DatabaseSync, input: PlanExportInput): ScopeShot[] {
  const columns = `s.biz_id AS biz_id, s.episode_biz_id AS episode_biz_id,
                   s.shot_number AS shot_number, s.duration AS duration,
                   s.current_use_media_version_biz_id AS current_use_media_version_biz_id,
                   s.shot_description AS shot_description,
                   o.scene_number AS scene_number`
  // 场次顺序号来自镜头所属场次；场次被删或没挂场次时按「第01场」归
  const from = `FROM doc_shot s
                LEFT JOIN doc_scene_occurrence o
                  ON o.biz_id = s.scene_occurrence_biz_id AND o.deleted_at IS NULL`
  const order = 'ORDER BY s.episode_biz_id, s.shot_number, s.id'
  let rows: DocShotRow[]

  if (input.scope === 'project') {
    rows = db
      .prepare(`SELECT ${columns} ${from} WHERE s.deleted_at IS NULL ${order}`)
      .all() as unknown as DocShotRow[]
  } else if (input.scope === 'episode') {
    const episodeBizId = String(input.episodeBizId ?? '').trim()
    if (!episodeBizId) {
      throw new ExportError('missingEpisode', mainI18n.t('mainExport.errors.missingEpisodeBizId'))
    }
    rows = db
      .prepare(
        `SELECT ${columns} ${from}
         WHERE s.episode_biz_id = ? AND s.deleted_at IS NULL ${order}`,
      )
      .all(episodeBizId) as unknown as DocShotRow[]
  } else {
    const ids = [...new Set((input.shotBizIds ?? []).map((s) => String(s).trim()).filter(Boolean))]
    if (ids.length === 0) {
      throw new ExportError('missingShots', mainI18n.t('mainExport.errors.missingShots'))
    }
    rows = []
    for (const part of chunk(ids, MAX_SQL_PARAMS)) {
      const ph = part.map(() => '?').join(',')
      const found = db
        .prepare(
          `SELECT ${columns} ${from}
           WHERE s.biz_id IN (${ph}) AND s.deleted_at IS NULL ${order}`,
        )
        .all(...part) as unknown as DocShotRow[]
      rows.push(...found)
    }
  }

  return rows.map((r) => ({
    shotBizId: String(r.biz_id),
    episodeBizId: String(r.episode_biz_id),
    shotNumber: Number(r.shot_number),
    sceneNumber: Number(r.scene_number ?? 0) > 0 ? Number(r.scene_number) : 1,
    duration: r.duration === null || r.duration === undefined ? null : Number(r.duration),
    currentUseVersionBizId: r.current_use_media_version_biz_id
      ? String(r.current_use_media_version_biz_id)
      : null,
    description: r.shot_description === null || r.shot_description === undefined
      ? null
      : String(r.shot_description),
  }))
}

/** 集号：优先 doc_episode.episode_number，其次从 EP001 这类 biz_id 里取数字 */
function readEpisodeNumbers(db: DatabaseSync): Map<string, number> {
  const out = new Map<string, number>()
  const rows = db
    .prepare(`SELECT biz_id, episode_number FROM doc_episode`)
    .all() as { biz_id?: string; episode_number?: number }[]
  for (const r of rows) {
    const bizId = String(r.biz_id ?? '')
    const n = Number(r.episode_number ?? 0)
    if (bizId && Number.isFinite(n) && n > 0) out.set(bizId, n)
  }
  return out
}

function readEpisodeTitles(db: DatabaseSync): Map<string, string | null> {
  const out = new Map<string, string | null>()
  const rows = db
    .prepare(`SELECT biz_id, title FROM doc_episode`)
    .all() as { biz_id?: string; title?: string | null }[]
  for (const r of rows) {
    const bizId = String(r.biz_id ?? '')
    if (bizId) out.set(bizId, r.title === null || r.title === undefined ? null : String(r.title))
  }
  return out
}

function episodeNumberOf(bizId: string, known: Map<string, number>): number {
  const hit = known.get(bizId)
  if (hit && hit > 0) return hit
  const m = /(\d+)/.exec(bizId)
  const n = m ? Number(m[1]) : 0
  return Number.isFinite(n) && n > 0 ? n : 1
}

/** 素材类型：图片 / 视频 / 音频 / 其他（§12.2） */
function mediaTypeLabelOf(kind: ExportMediaKind | ExportOtherMediaType | null): string {
  if (kind === 'image') return mainI18n.t('mainExport.mediaKinds.image')
  if (kind === 'video') return mainI18n.t('mainExport.mediaKinds.video')
  if (kind === 'audio') return mainI18n.t('mainExport.mediaKinds.audio')
  return mainI18n.t('mainExport.mediaKinds.other')
}

/** 来源：外部导入或生成（doc_media_file.source_type；§12.2） */
function sourceLabel(sourceType: string): string {
  return sourceType === 'generated'
    ? mainI18n.t('mainExport.sources.generated')
    : mainI18n.t('mainExport.sources.imported')
}

function versionSelect(): string {
  return `SELECT v.biz_id AS version_biz_id,
                 v.media_file_biz_id AS media_file_biz_id,
                 v.asset_type AS asset_type,
                 v.asset_biz_id AS asset_biz_id,
                 v.media_kind AS media_kind,
                 v.view_kind AS view_kind,
                 v.review_status AS review_status,
                 v.is_default AS is_default,
                 v.version_no AS version_no,
                 f.rel_path AS rel_path,
                 f.file_name AS file_name,
                 f.mime AS mime,
                 f.size AS size,
                 f.sha256 AS sha256,
                 f.source_type AS source_type,
                 f.lifecycle AS lifecycle
          FROM doc_media_version v
          JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id`
}

function readVersionsForShots(db: DatabaseSync, shotIds: string[]): VersionRow[] {
  if (shotIds.length === 0) return []
  const out: VersionRow[] = []
  for (const part of chunk(shotIds, MAX_SQL_PARAMS)) {
    const ph = part.map(() => '?').join(',')
    const rows = db
      .prepare(
        `${versionSelect()}
         WHERE v.asset_type = 'shot' AND v.asset_biz_id IN (${ph})
           AND v.deleted_at IS NULL
         ORDER BY v.id`,
      )
      .all(...part) as unknown as VersionRow[]
    out.push(...rows)
  }
  return out
}

function readAssetVersions(db: DatabaseSync): VersionRow[] {
  return db
    .prepare(
      `${versionSelect()}
       WHERE v.asset_type IN ('character', 'scene', 'prop')
         AND v.deleted_at IS NULL
       ORDER BY v.asset_type, v.asset_biz_id, v.view_kind, v.id`,
    )
    .all() as unknown as VersionRow[]
}

function readAssetNames(
  db: DatabaseSync,
  type: 'character' | 'scene' | 'prop',
): Map<string, string> {
  const out = new Map<string, string>()
  const rows = db
    .prepare(`SELECT biz_id, name FROM ${ASSET_TABLE[type]} WHERE deleted_at IS NULL`)
    .all() as { biz_id?: string; name?: string }[]
  for (const r of rows) {
    const bizId = String(r.biz_id ?? '')
    if (bizId) out.set(bizId, String(r.name ?? bizId))
  }
  return out
}

/**
 * 版本号直接取 `doc_media_version.version_no`（R-046）。
 * 不再按数组下标重算 —— 删掉中间版本后，其余版本号不重排。
 */
function versionNoOf(v: VersionRow): number {
  return Number(v.version_no ?? 0)
}

/** 审核状态按媒体类别取值（R-029 / 迁移 28）：图片三值、视频四值 */
function reviewStatusOf(raw: string, mediaKind: ExportMediaKind): AssetReviewStatus {
  if (mediaKind === 'video') {
    if (raw === 'adopted' || raw === 'rejected' || raw === 'deleted' || raw === 'pending_review') {
      return raw
    }
    return 'pending_review'
  }
  if (raw === 'adopted') return 'adopted'
  if (raw === 'deleted' || raw === 'rejected') return 'deleted'
  return 'candidate'
}

/** 待审核：图片是 candidate，视频是 pending_review */
function isPendingReview(mediaKind: ExportMediaKind, raw: string): boolean {
  return mediaKind === 'video' ? raw === 'pending_review' : raw === 'candidate'
}

/**
 * R-015 默认选择规则：
 *   镜头图片 = 当前采用（镜头 current_use 指针优先，其次 adopted + is_default）
 *   镜头视频 = 已采用（可多条）
 *   资产参考图 = 已采用且设为默认
 * 候选一律不选。
 */
function isSelectedByDefault(row: {
  assetType: ExportAssetType
  mediaKind: ExportMediaKind
  reviewStatus: AssetReviewStatus
  isDefault: boolean
  versionBizId: string
  currentUseVersionBizId: string | null
}): boolean {
  if (row.assetType === 'shot') {
    if (row.mediaKind === 'video') return row.reviewStatus === 'adopted'
    if (row.reviewStatus !== 'adopted') return false
    if (row.currentUseVersionBizId) return row.currentUseVersionBizId === row.versionBizId
    return row.isDefault
  }
  return row.reviewStatus === 'adopted' && row.isDefault
}

function fileStateOf(root: string, v: VersionRow): ExportFileState {
  if (v.lifecycle !== 'active') return 'missing'
  return existsSync(abs(root, v.rel_path)) ? 'ok' : 'missing'
}

function shotLabel(episodeNumber: number, shotNumber: number): string {
  return `${episodeLabel(episodeNumber)}_SH${pad3(shotNumber)}`
}

function readProjectName(db: DatabaseSync): string {
  const fromProject = db.prepare(`SELECT name FROM project WHERE id = 1`).get() as
    | { name?: string }
    | undefined
  if (fromProject?.name && String(fromProject.name).trim()) return String(fromProject.name)
  const fromDoc = db.prepare(`SELECT name FROM doc_project_info WHERE id = 1`).get() as
    | { name?: string }
    | undefined
  return String(fromDoc?.name ?? mainI18n.t('mainExport.labels.projectFallback'))
}

function timestamp(d: Date): string {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${
    pad2(d.getHours())
  }${pad2(d.getMinutes())}${pad2(d.getSeconds())}`
}

function projectNameOf(db: DatabaseSync): string {
  return sanitizePart(readProjectName(db))
}

/** U12-13 / 13.txt §9.1：默认名称 = <项目名称>_交付_<YYYYMMDD-HHmmss> */
function defaultPackageName(db: DatabaseSync, d: Date): string {
  return mainI18n.t('mainExport.defaultPackageName', {
    project: projectNameOf(db),
    timestamp: timestamp(d),
  })
}

/** 最近的已存在目录（目标目录可能还没创建；磁盘容量只能问已存在的祖先） */
function nearestExistingDir(targetDir: string | undefined): string | null {
  const dir = String(targetDir ?? '').trim()
  if (!dir || !isAbsolute(dir)) return null
  let probe = dir
  for (let i = 0; i < 64; i += 1) {
    try {
      if (existsSync(probe)) return statSync(probe).isDirectory() ? probe : null
    } catch {
      return null
    }
    const parent = dirname(probe)
    if (parent === probe) return null
    probe = parent
  }
  return null
}

/** 人读字节数（预检提示用） */
function formatBytes(bytes: number): string {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n < 0) return mainI18n.t('mainExport.labels.unknownBytes')
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

/** 再次交付不覆盖历史包：重名目录自动追加 -2 / -3 */
function uniquePackageDirName(parent: string, name: string): string {
  let candidate = name
  let n = 2
  while (existsSync(join(parent, candidate))) {
    candidate = `${name}-${n}`
    n += 1
  }
  return candidate
}

/** JSON 字符串数组列（旧记录为 NULL / 坏 JSON → 空数组） */
function parseStringList(raw: unknown): string[] {
  if (raw === null || raw === undefined) return []
  const text = String(raw).trim()
  if (!text) return []
  try {
    const parsed = JSON.parse(text) as unknown
    if (!Array.isArray(parsed)) return []
    return [...new Set(parsed.map((v) => String(v ?? '').trim()).filter(Boolean))]
  } catch {
    return []
  }
}

/** 目录可写：目录不存在时看最近的已存在祖先（run 会递归创建） */
function targetWritableOf(targetDir: string | undefined): boolean | null {
  const dir = String(targetDir ?? '').trim()
  if (!dir) return null
  if (!isAbsolute(dir)) return false
  let probe = dir
  for (let i = 0; i < 64; i += 1) {
    try {
      if (existsSync(probe)) {
        if (!statSync(probe).isDirectory()) return false
        accessSync(probe, constants.W_OK)
        return true
      }
    } catch {
      return false
    }
    const parent = dirname(probe)
    if (parent === probe) return false
    probe = parent
  }
  return false
}

/** 目录不可写时给可操作的权限提示（不静默、不只报路径） */
function dirNotWritableMessage(dir: string): string {
  return mainI18n.t('mainExport.dirNotWritable', {
    dir: dir || mainI18n.t('mainExport.labels.dirNotSelected'),
  })
}

// ---------- 其他媒体（素材库 audio / other） ----------

function mediaTypeOfMime(mime: string): 'image' | 'video' | 'audio' | 'other' {
  const m = String(mime ?? '').toLowerCase()
  if (m.startsWith('image/')) return 'image'
  if (m.startsWith('video/')) return 'video'
  if (m.startsWith('audio/')) return 'audio'
  return 'other'
}

interface RawMediaFile {
  biz_id: string
  rel_path: string
  file_name: string
  mime: string
  size: number
  sha256: string
  source_type: string
  lifecycle: string
}

/**
 * 素材库里的「未归属镜头 / 资产」文件（§7.8）：图片、视频、音频、其他。
 *
 * 归属口径与素材库一致：只要还有未删除的 `doc_media_version` 指向该文件，
 * 它就是某个镜头 / 资产的候选或采用版本，不进入 06；其余才是可手工勾选的其他素材。
 * 只列 active，不自动选中任何一条（§7.8「不得自动加入所有未使用素材」）。
 */
function readOtherMediaCandidates(db: DatabaseSync, root: string): ExportOtherMediaItem[] {
  let rows: RawMediaFile[] = []
  try {
    rows = db
      .prepare(
        `SELECT f.biz_id, f.rel_path, f.file_name, f.mime, f.size, f.sha256,
                f.source_type, f.lifecycle
         FROM doc_media_file f
         WHERE NOT EXISTS (
           SELECT 1 FROM doc_media_version v
           WHERE v.media_file_biz_id = f.biz_id AND v.deleted_at IS NULL
         )
         ORDER BY f.created_at, f.id`,
      )
      .all() as unknown as RawMediaFile[]
  } catch {
    return []
  }
  const out: ExportOtherMediaItem[] = []
  for (const r of rows) {
    if (String(r.lifecycle ?? 'active') !== 'active') continue
    const mediaType = mediaTypeOfMime(String(r.mime ?? ''))
    const relPath = String(r.rel_path ?? '')
    out.push({
      fileBizId: String(r.biz_id ?? ''),
      fileName: String(r.file_name ?? ''),
      relPath,
      mime: String(r.mime ?? ''),
      mediaType,
      size: Number(r.size ?? 0),
      contentHash: String(r.sha256 ?? ''),
      sourceType: r.source_type === 'generated' ? 'generated' : 'imported',
      fileState: existsSync(abs(root, relPath)) ? 'ok' : 'missing',
    })
  }
  return out
}

function selectOtherMedia(
  candidates: ExportOtherMediaItem[],
  ids: unknown,
): { items: ExportOtherMediaItem[]; skipped: ExportSkip[] } {
  const wanted = [...new Set(
    (Array.isArray(ids) ? ids : [])
      .map((v) => String(v ?? '').trim())
      .filter(Boolean),
  )]
  const byId = new Map(candidates.map((c) => [c.fileBizId, c]))
  const items: ExportOtherMediaItem[] = []
  const skipped: ExportSkip[] = []
  for (const id of wanted) {
    const hit = byId.get(id)
    if (!hit) {
      skipped.push({
        assetType: 'media',
        assetBizId: id,
        mediaKind: null,
        reason: mainI18n.t('mainExport.skipped.otherMediaUnavailable', { id }),
      })
      continue
    }
    items.push(hit)
  }
  return { items, skipped }
}

// ---------- 项目资料 ----------

const ALL_PROJECT_DOC_KINDS: readonly ExportProjectDocKind[] = [
  'projectInfo', 'characters', 'scenes', 'props', 'shots', 'script',
]

/** 项目资料格式（U12-07）：未给 / 非法值 = csvMarkdown（兼容旧行为，不静默换成别的格式） */
function normalizeDocFormat(raw: ExportProjectDocFormat | undefined): ExportProjectDocFormat {
  if (raw === 'markdown' || raw === 'json' || raw === 'csvMarkdown') return raw
  return 'csvMarkdown'
}

/** 项目资料分类型勾选：未给 = 全部类型；显式空数组 = 只要项目信息 */
function normalizeDocKinds(raw: ExportProjectDocKind[] | undefined): ExportProjectDocKind[] {
  if (raw === undefined) return [...ALL_PROJECT_DOC_KINDS]
  const wanted = new Set<ExportProjectDocKind>()
  for (const value of raw) {
    if ((ALL_PROJECT_DOC_KINDS as readonly string[]).includes(value)) {
      wanted.add(value as ExportProjectDocKind)
    }
  }
  return [...wanted]
}

/** 一张表型资料的 JSON：字段名与 Markdown 表头一一对应，便于二次处理 */
function jsonDocText(
  kind: ExportProjectDocKind,
  title: string,
  header: string[],
  rows: unknown[][],
  generatedAt: Date,
): string {
  const objects = rows.map((row) => {
    const obj: Record<string, unknown> = {}
    header.forEach((name, i) => { obj[name] = row[i] ?? null })
    return obj
  })
  return `${JSON.stringify({
    kind,
    title,
    generatedAt: generatedAt.toISOString(),
    columns: header,
    rows: objects,
  }, null, 2)}\n`
}

function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function makeDoc(
  kind: ExportProjectDoc['kind'],
  destRelPath: string,
  content: string,
  srcRelPath: string | null,
  note: string | null,
): ExportProjectDoc {
  return {
    kind,
    destRelPath,
    content,
    srcRelPath,
    size: Buffer.byteLength(content, 'utf8'),
    contentHash: sha256Text(content),
    note,
  }
}

function csvCell(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value)
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

function csvText(header: string[], rows: unknown[][]): string {
  const lines = [header, ...rows].map((r) => r.map(csvCell).join(','))
  return `\ufeff${lines.join('\r\n')}\r\n`
}

/** Markdown 表格单元格：竖线转义、换行改 <br>，保证一张表不被内容撑坏 */
function mdCell(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value)
  return s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')
}

function mdTable(header: string[], rows: unknown[][]): string {
  const head = `| ${header.map(mdCell).join(' | ')} |`
  const sep = `| ${header.map(() => '---').join(' | ')} |`
  const body = rows.map((r) => `| ${r.map(mdCell).join(' | ')} |`)
  return `${[head, sep, ...body].join('\n')}\n`
}

function mdDocText(title: string, header: string[], rows: unknown[][]): string {
  return `# ${title}\n\n${mdTable(header, rows)}`
}

function safeAll<T>(db: DatabaseSync, sql: string): T[] {
  try {
    return db.prepare(sql).all() as unknown as T[]
  } catch {
    return []
  }
}

function projectInfoDoc(
  db: DatabaseSync,
  generatedAt: Date,
  format: ExportProjectDocFormat,
): ExportProjectDoc {
  let info: Record<string, unknown> = {}
  try {
    info = (db.prepare(`SELECT * FROM doc_project_info WHERE id = 1`).get() as
      | Record<string, unknown>
      | undefined) ?? {}
  } catch {
    info = {}
  }
  const counts = {
    episodes: safeAll<{ n: number }>(db, `SELECT COUNT(*) AS n FROM doc_episode WHERE deleted_at IS NULL`)[0]?.n ?? 0,
    shots: safeAll<{ n: number }>(db, `SELECT COUNT(*) AS n FROM doc_shot WHERE deleted_at IS NULL`)[0]?.n ?? 0,
    characters: safeAll<{ n: number }>(db, `SELECT COUNT(*) AS n FROM doc_character WHERE deleted_at IS NULL`)[0]?.n ?? 0,
    scenes: safeAll<{ n: number }>(db, `SELECT COUNT(*) AS n FROM doc_scene WHERE deleted_at IS NULL`)[0]?.n ?? 0,
    props: safeAll<{ n: number }>(db, `SELECT COUNT(*) AS n FROM doc_prop WHERE deleted_at IS NULL`)[0]?.n ?? 0,
  }
  if (format === 'json') {
    const object = {
      projectName: String(info.name ?? readProjectName(db)),
      projectType: String(info.project_type ?? ''),
      description: String(info.description ?? ''),
      visualStyle: String(info.visual_style ?? ''),
      aspectRatio: String(info.aspect_ratio ?? ''),
      language: String(info.language ?? ''),
      notes: String(info.notes ?? ''),
      counts,
      generatedAt: generatedAt.toISOString(),
    }
    return makeDoc(
      'projectInfo',
      '项目信息.json',
      `${JSON.stringify(object, null, 2)}\n`,
      null,
      mainI18n.t('mainExport.docNotes.generatedJson'),
    )
  }
  const lines = [
    mainI18n.t('mainExport.projectInfo.title'),
    '',
    mainI18n.t('mainExport.projectInfo.fields.projectName', {
      value: String(info.name ?? readProjectName(db)),
    }),
    mainI18n.t('mainExport.projectInfo.fields.projectType', {
      value: String(info.project_type ?? '') || mainI18n.t('mainExport.labels.notFilled'),
    }),
    mainI18n.t('mainExport.projectInfo.fields.description', {
      value: String(info.description ?? '') || mainI18n.t('mainExport.labels.notFilled'),
    }),
    mainI18n.t('mainExport.projectInfo.fields.visualStyle', {
      value: String(info.visual_style ?? '') || mainI18n.t('mainExport.labels.notFilled'),
    }),
    mainI18n.t('mainExport.projectInfo.fields.aspectRatio', {
      value: String(info.aspect_ratio ?? '') || mainI18n.t('mainExport.labels.notFilled'),
    }),
    mainI18n.t('mainExport.projectInfo.fields.language', {
      value: String(info.language ?? '') || mainI18n.t('mainExport.labels.notFilled'),
    }),
    mainI18n.t('mainExport.projectInfo.fields.notes', {
      value: String(info.notes ?? '') || mainI18n.t('mainExport.labels.notFilled'),
    }),
    '',
    mainI18n.t('mainExport.projectInfo.statsHeading'),
    '',
    mainI18n.t('mainExport.projectInfo.stats.episodes', { count: counts.episodes }),
    mainI18n.t('mainExport.projectInfo.stats.shots', { count: counts.shots }),
    mainI18n.t('mainExport.projectInfo.stats.characters', { count: counts.characters }),
    mainI18n.t('mainExport.projectInfo.stats.scenes', { count: counts.scenes }),
    mainI18n.t('mainExport.projectInfo.stats.props', { count: counts.props }),
    '',
    mainI18n.t('mainExport.projectInfo.generatedNote', { time: generatedAt.toLocaleString() }),
    '',
  ]
  return makeDoc(
    'projectInfo',
    '项目信息.md',
    lines.join('\n'),
    null,
    mainI18n.t('mainExport.docNotes.generated'),
  )
}

/**
 * 表型资料按用户选择的格式生成（U12-07）：
 *   markdown → 一个 .md；json → 一个 .json；csvMarkdown → .csv + .md（旧行为）。
 */
function tableDocs(
  kind: ExportProjectDocKind,
  title: string,
  baseName: string,
  header: string[],
  rows: unknown[][],
  format: ExportProjectDocFormat,
  generatedAt: Date,
): ExportProjectDoc[] {
  if (format === 'json') {
    return [makeDoc(
      kind,
      `${baseName}.json`,
      jsonDocText(kind, title, header, rows, generatedAt),
      null,
      mainI18n.t('mainExport.docNotes.generatedJson'),
    )]
  }
  const md = makeDoc(
    kind,
    `${baseName}.md`,
    mdDocText(title, header, rows),
    null,
    mainI18n.t('mainExport.docNotes.generatedMarkdown'),
  )
  if (format === 'markdown') return [md]
  return [
    makeDoc(
      kind,
      `${baseName}.csv`,
      csvText(header, rows),
      null,
      mainI18n.t('mainExport.docNotes.generated'),
    ),
    md,
  ]
}

/** 角色资料：按用户选择的格式生成（U12-07） */
function characterDocs(
  db: DatabaseSync,
  format: ExportProjectDocFormat,
  generatedAt: Date,
): ExportProjectDoc[] {
  const rows = safeAll<Record<string, unknown>>(
    db,
    `SELECT biz_id, name, gender, age, identity, appearance, clothing, personality, background, notes
     FROM doc_character WHERE deleted_at IS NULL ORDER BY biz_id`,
  )
  const header = [
    mainI18n.t('mainExport.docHeaders.characters.id'),
    mainI18n.t('mainExport.docHeaders.characters.name'),
    mainI18n.t('mainExport.docHeaders.characters.gender'),
    mainI18n.t('mainExport.docHeaders.characters.age'),
    mainI18n.t('mainExport.docHeaders.characters.identity'),
    mainI18n.t('mainExport.docHeaders.characters.appearance'),
    mainI18n.t('mainExport.docHeaders.characters.clothing'),
    mainI18n.t('mainExport.docHeaders.characters.personality'),
    mainI18n.t('mainExport.docHeaders.characters.background'),
    mainI18n.t('mainExport.docHeaders.characters.notes'),
  ]
  const body = rows.map((r) => [
    r.biz_id, r.name, r.gender, r.age, r.identity,
    r.appearance, r.clothing, r.personality, r.background, r.notes,
  ])
  return tableDocs(
    'characters',
    mainI18n.t('mainExport.docTitles.characters'),
    '角色资料',
    header,
    body,
    format,
    generatedAt,
  )
}

/** 场景资料：按用户选择的格式生成 */
function sceneDocs(
  db: DatabaseSync,
  format: ExportProjectDocFormat,
  generatedAt: Date,
): ExportProjectDoc[] {
  const rows = safeAll<Record<string, unknown>>(
    db,
    `SELECT biz_id, name, location_type, description, fixed_elements, lighting, visual_style, notes
     FROM doc_scene WHERE deleted_at IS NULL ORDER BY biz_id`,
  )
  const header = [
    mainI18n.t('mainExport.docHeaders.scenes.id'),
    mainI18n.t('mainExport.docHeaders.scenes.name'),
    mainI18n.t('mainExport.docHeaders.scenes.locationType'),
    mainI18n.t('mainExport.docHeaders.scenes.description'),
    mainI18n.t('mainExport.docHeaders.scenes.fixedElements'),
    mainI18n.t('mainExport.docHeaders.scenes.lighting'),
    mainI18n.t('mainExport.docHeaders.scenes.visualStyle'),
    mainI18n.t('mainExport.docHeaders.scenes.notes'),
  ]
  const body = rows.map((r) => [
    r.biz_id, r.name, r.location_type, r.description,
    r.fixed_elements, r.lighting, r.visual_style, r.notes,
  ])
  return tableDocs(
    'scenes',
    mainI18n.t('mainExport.docTitles.scenes'),
    '场景资料',
    header,
    body,
    format,
    generatedAt,
  )
}

/** 道具资料：按用户选择的格式生成 */
function propDocs(
  db: DatabaseSync,
  format: ExportProjectDocFormat,
  generatedAt: Date,
): ExportProjectDoc[] {
  const rows = safeAll<Record<string, unknown>>(
    db,
    `SELECT biz_id, name, category, description, special_features, notes
     FROM doc_prop WHERE deleted_at IS NULL ORDER BY biz_id`,
  )
  const header = [
    mainI18n.t('mainExport.docHeaders.props.id'),
    mainI18n.t('mainExport.docHeaders.props.name'),
    mainI18n.t('mainExport.docHeaders.props.category'),
    mainI18n.t('mainExport.docHeaders.props.description'),
    mainI18n.t('mainExport.docHeaders.props.specialFeatures'),
    mainI18n.t('mainExport.docHeaders.props.notes'),
  ]
  const body = rows.map((r) => [r.biz_id, r.name, r.category, r.description, r.special_features, r.notes])
  return tableDocs(
    'props',
    mainI18n.t('mainExport.docTitles.props'),
    '道具资料',
    header,
    body,
    format,
    generatedAt,
  )
}

/** 分镜资料：按用户选择的格式生成 */
function shotDocs(
  db: DatabaseSync,
  format: ExportProjectDocFormat,
  generatedAt: Date,
): ExportProjectDoc[] {
  const episodeNumbers = readEpisodeNumbers(db)
  const sceneNumbers = new Map<string, number>()
  for (const r of safeAll<{ biz_id: string; scene_number: number | null }>(
    db,
    `SELECT biz_id, scene_number FROM doc_scene_occurrence`,
  )) {
    const n = Number(r.scene_number ?? 0)
    if (r.biz_id && n > 0) sceneNumbers.set(String(r.biz_id), n)
  }
  const rows = safeAll<Record<string, unknown>>(
    db,
    `SELECT biz_id, episode_biz_id, scene_occurrence_biz_id, shot_number, duration,
            shot_size, shot_description, dialogue, notes
     FROM doc_shot WHERE deleted_at IS NULL
     ORDER BY episode_biz_id, shot_number, id`,
  )
  const body = rows.map((r) => {
    const ep = episodeNumberOf(String(r.episode_biz_id ?? ''), episodeNumbers)
    const sceneNo = sceneNumbers.get(String(r.scene_occurrence_biz_id ?? '')) ?? 0
    return [
      episodeLabel(ep),
      sceneNo > 0 ? `SC${pad2(sceneNo)}` : '',
      `SH${pad3(Number(r.shot_number ?? 0))}`,
      r.duration ?? '',
      r.shot_size ?? '',
      r.shot_description ?? '',
      r.dialogue ?? '',
      r.notes ?? '',
    ]
  })
  const header = [
    mainI18n.t('mainExport.docHeaders.shots.episode'),
    mainI18n.t('mainExport.docHeaders.shots.scene'),
    mainI18n.t('mainExport.docHeaders.shots.shotNumber'),
    mainI18n.t('mainExport.docHeaders.shots.duration'),
    mainI18n.t('mainExport.docHeaders.shots.shotSize'),
    mainI18n.t('mainExport.docHeaders.shots.description'),
    mainI18n.t('mainExport.docHeaders.shots.dialogue'),
    mainI18n.t('mainExport.docHeaders.shots.notes'),
  ]
  return tableDocs(
    'shots',
    mainI18n.t('mainExport.docTitles.shots'),
    '分镜资料',
    header,
    body,
    format,
    generatedAt,
  )
}

/** 当前剧本：doc_script.content（旧 episode.script_file 已下线） */
function scriptDocs(db: DatabaseSync, _root: string): ExportProjectDoc[] {
  const out: ExportProjectDoc[] = []
  const rows = safeAll<{ content: string | null; episode_number: number | null }>(
    db,
    `SELECT s.content AS content, e.episode_number AS episode_number
       FROM doc_script s
       LEFT JOIN doc_episode e ON e.biz_id = s.episode_biz_id
      WHERE s.deleted_at IS NULL AND s.content IS NOT NULL AND trim(s.content) <> ''
      ORDER BY COALESCE(e.episode_number, 999999), s.biz_id`,
  )
  for (const r of rows) {
    const text = String(r.content ?? '')
    if (!text.trim()) continue
    const ep = Number(r.episode_number ?? 0)
    const name = `剧本_${ep > 0 ? `EP${String(ep).padStart(3, '0')}` : '未编号'}.md`
    out.push(makeDoc(
      'script',
      name,
      text,
      'doc_script',
      mainI18n.t('mainExport.docNotes.scriptSource'),
    ))
  }
  return out
}

function readProjectDocs(
  db: DatabaseSync,
  root: string,
  kinds: ExportProjectDocKind[],
  format: ExportProjectDocFormat,
): ExportProjectDoc[] {
  const generatedAt = new Date()
  const wanted = new Set(kinds)
  const out: ExportProjectDoc[] = [projectInfoDoc(db, generatedAt, format)]
  if (wanted.has('characters')) out.push(...characterDocs(db, format, generatedAt))
  if (wanted.has('scenes')) out.push(...sceneDocs(db, format, generatedAt))
  if (wanted.has('props')) out.push(...propDocs(db, format, generatedAt))
  if (wanted.has('shots')) out.push(...shotDocs(db, format, generatedAt))
  if (wanted.has('script')) out.push(...scriptDocs(db, root))
  return out
}

// ---------- 分组 ----------

interface BuildResult {
  episodes: ExportPlanEpisode[]
  assets: ExportAssets
  rows: ExportMaterialRow[]
  byVersion: Map<string, ExportMaterialRow>
}

/**
 * 读全部素材行并分组。`selectedIds` 非空 = 手动模式，选中状态按它算；
 * 为空 = 默认模式，按 R-015 算 selectedByDefault。
 */
function buildGroups(
  db: DatabaseSync,
  root: string,
  shots: ScopeShot[],
  kinds: ExportMediaKind[],
  includeAssets: boolean,
  selectedIds: Set<string> | null,
): BuildResult {
  const episodeNumbers = readEpisodeNumbers(db)
  const episodeTitles = readEpisodeTitles(db)
  const shotVersions = readVersionsForShots(db, shots.map((s) => s.shotBizId))
  const assetVersions = readAssetVersions(db)
  const inputVersions = inputVersionByVideoVersion(db)

  const assetNames = {
    character: readAssetNames(db, 'character'),
    scene: readAssetNames(db, 'scene'),
    prop: readAssetNames(db, 'prop'),
  }

  const shotById = new Map(shots.map((s) => [s.shotBizId, s]))
  const rows: ExportMaterialRow[] = []
  const byVersion = new Map<string, ExportMaterialRow>()

  const makeRow = (v: VersionRow, shot: ScopeShot | null): ExportMaterialRow => {
    const kind = mediaKindOf(v)
    const assetType = assetTypeOf(v)
    const epNumber = shot ? episodeNumberOf(shot.episodeBizId, episodeNumbers) : 0
    const name = shot
      ? shotLabel(epNumber, shot.shotNumber)
      : (assetNames[assetType as 'character' | 'scene' | 'prop']?.get(v.asset_biz_id)
        ?? v.asset_biz_id)
    const row: ExportMaterialRow = {
      assetType,
      assetBizId: v.asset_biz_id,
      assetName: name,
      shotBizId: shot?.shotBizId ?? '',
      episodeBizId: shot?.episodeBizId ?? '',
      episodeNumber: epNumber,
      shotNumber: shot?.shotNumber ?? 0,
      sceneNumber: shot?.sceneNumber ?? 0,
      mediaKind: kind,
      versionBizId: v.version_biz_id,
      mediaFileBizId: v.media_file_biz_id,
      sourceType: v.source_type === 'generated' ? 'generated' : 'imported',
      versionNo: versionNoOf(v),
      reviewStatus: reviewStatusOf(v.review_status, kind),
      isDefault: Number(v.is_default) === 1,
      relPath: v.rel_path,
      fileName: v.file_name,
      destRelPath: '',
      mime: v.mime,
      size: Number(v.size),
      contentHash: String(v.sha256 ?? ''),
      fileState: fileStateOf(root, v),
      selectedByDefault: false,
      selected: false,
      inputMediaVersionBizId: kind === 'video'
        ? (inputVersions.get(v.version_biz_id) ?? null)
        : null,
      duration: shot?.duration ?? null,
      shotDescription: shot?.description ?? null,
    }
    row.selectedByDefault = isSelectedByDefault({
      assetType: row.assetType,
      mediaKind: row.mediaKind,
      reviewStatus: row.reviewStatus,
      isDefault: row.isDefault,
      versionBizId: row.versionBizId,
      currentUseVersionBizId: shot?.currentUseVersionBizId ?? null,
    })
    row.selected = selectedIds ? selectedIds.has(row.versionBizId) : row.selectedByDefault
    return row
  }

  for (const v of shotVersions) {
    const shot = shotById.get(v.asset_biz_id)
    if (!shot) continue
    const row = makeRow(v, shot)
    rows.push(row)
    byVersion.set(row.versionBizId, row)
  }
  if (includeAssets) {
    for (const v of assetVersions) {
      const row = makeRow(v, null)
      rows.push(row)
      byVersion.set(row.versionBizId, row)
    }
  }

  // 分集 → 场次 → 镜头 → 素材（U12-04；只放当前导出内容类别）
  const episodes: ExportPlanEpisode[] = []
  const episodeById = new Map<string, ExportPlanEpisode>()
  const sceneById = new Map<string, ExportPlanScene>()
  for (const shot of shots) {
    const shotRows = rows.filter(
      (r) => r.assetType === 'shot' && r.shotBizId === shot.shotBizId && kinds.includes(r.mediaKind),
    )
    if (shotRows.length === 0) continue
    let ep = episodeById.get(shot.episodeBizId)
    if (!ep) {
      ep = {
        episodeBizId: shot.episodeBizId,
        episodeNumber: episodeNumberOf(shot.episodeBizId, episodeNumbers),
        title: episodeTitles.get(shot.episodeBizId) ?? null,
        scenes: [],
        shots: [],
      }
      episodeById.set(shot.episodeBizId, ep)
      episodes.push(ep)
    }
    const group: ExportPlanShot = {
      shotBizId: shot.shotBizId,
      shotNumber: shot.shotNumber,
      materials: shotRows,
    }
    ep.shots.push(group)
    // 场次层：同集同场次号归一个节点（无场次 = 第01场），镜头按镜号排
    const sceneKey = `${shot.episodeBizId}:${shot.sceneNumber}`
    let scene = sceneById.get(sceneKey)
    if (!scene) {
      scene = { sceneNumber: shot.sceneNumber, shots: [] }
      sceneById.set(sceneKey, scene)
      ep.scenes.push(scene)
    }
    scene.shots.push(group)
  }
  for (const ep of episodes) {
    ep.scenes.sort((a, b) => a.sceneNumber - b.sceneNumber)
    ep.scenes.forEach((s) => s.shots.sort((a, b) => a.shotNumber - b.shotNumber))
    ep.shots.sort((a, b) => a.shotNumber - b.shotNumber)
  }

  // 资产参考图组
  const assets = emptyAssets()
  if (includeAssets) {
    const byAsset = new Map<string, ExportPlanAsset>()
    for (const row of rows) {
      if (row.assetType === 'shot') continue
      const key = `${row.assetType}:${row.assetBizId}`
      let group = byAsset.get(key)
      if (!group) {
        group = {
          assetType: row.assetType,
          assetBizId: row.assetBizId,
          name: row.assetName,
          materials: [],
        }
        byAsset.set(key, group)
        assets[row.assetType as 'character' | 'scene' | 'prop'].push(group)
      }
      group.materials.push(row)
    }
  }

  return {
    episodes,
    assets,
    rows: rows.filter((r) => r.assetType === 'shot' || includeAssets),
    byVersion,
  }
}

/**
 * 交付包内目标路径（U12-03）：规划与中间列表共用。
 * 命名规则集中在 `export-naming.ts`，这里只决定「放哪个目录」。
 */
function plannedDestinationOf(
  row: ExportMaterialRow,
  namingMode: ExportNamingMode,
  folderNames: ExportFolderNames,
): { dir: string; fileName: string; destRelPath: string } {
  if (row.assetType === 'shot') {
    const fileName = shotDeliveryFileName({
      episodeNumber: row.episodeNumber,
      sceneNumber: row.sceneNumber,
      shotNumber: row.shotNumber,
      mediaKind: row.mediaKind,
      versionNo: row.versionNo,
      srcRelPath: row.relPath,
      srcFileName: row.fileName,
      namingMode,
    })
    const dir = shotDeliveryDir({
      mediaKind: row.mediaKind,
      episodeNumber: row.episodeNumber,
      sceneNumber: row.sceneNumber,
    }, folderNames)
    return { dir, fileName, destRelPath: `${dir}/${fileName}` }
  }
  const assetType = row.assetType as 'character' | 'scene' | 'prop'
  const fileName = assetDeliveryFileName({
    assetType,
    assetBizId: row.assetBizId,
    versionNo: row.versionNo,
    srcRelPath: row.relPath,
    srcFileName: row.fileName,
    namingMode,
  })
  const dir = assetDeliveryDir(assetType, folderNames)
  return { dir, fileName, destRelPath: `${dir}/${fileName}` }
}

function itemOfRow(
  row: ExportMaterialRow,
  namingMode: ExportNamingMode,
  folderNames: ExportFolderNames,
): ExportPlanItem {
  const { fileName, destRelPath } = plannedDestinationOf(row, namingMode, folderNames)
  if (row.assetType === 'shot') {
    return {
      assetType: 'shot',
      assetBizId: row.assetBizId,
      assetName: row.assetName,
      episodeBizId: row.episodeBizId,
      episodeNumber: row.episodeNumber,
      shotBizId: row.shotBizId,
      shotNumber: row.shotNumber,
      sceneNumber: row.sceneNumber,
      mediaKind: row.mediaKind,
      versionBizId: row.versionBizId,
      mediaFileBizId: row.mediaFileBizId,
      sourceType: row.sourceType,
      versionNo: row.versionNo,
      reviewStatus: row.reviewStatus,
      isDefault: row.isDefault,
      srcRelPath: row.relPath,
      srcFileName: row.fileName,
      contentHash: row.contentHash,
      destRelPath,
      fileName,
      mime: row.mime,
      size: row.size,
      fileState: row.fileState,
      duration: row.duration,
      resolution: null,
    }
  }
  return {
    assetType: row.assetType,
    assetBizId: row.assetBizId,
    assetName: row.assetName,
    episodeBizId: '',
    episodeNumber: 0,
    shotBizId: '',
    shotNumber: 0,
    sceneNumber: 0,
    mediaKind: row.mediaKind,
    versionBizId: row.versionBizId,
    mediaFileBizId: row.mediaFileBizId,
    sourceType: row.sourceType,
    versionNo: row.versionNo,
    reviewStatus: row.reviewStatus,
    isDefault: row.isDefault,
    srcRelPath: row.relPath,
    srcFileName: row.fileName,
    contentHash: row.contentHash,
    destRelPath,
    fileName,
    mime: row.mime,
    size: row.size,
    fileState: row.fileState,
    duration: null,
    resolution: null,
  }
}

/**
 * 只读规划：不落库、不复制、不改默认。
 * 返回分组（含未选中版本）+ 选中条目 + 其他媒体 + 项目资料 + 预检告警。
 */
export function planExport(db: DatabaseSync, input: PlanExportInput): ExportPlan {
  const selection = normalizeContent(input.selection)
  if (!contentSelected(selection)) {
    throw new ExportError('noContent', mainI18n.t('mainExport.errors.noContent'))
  }
  const namingMode: ExportNamingMode = input.namingMode === 'original' ? 'original' : 'unified'
  // U12-08：文件夹名称可改；非法 / 重名在预检阶段明确拒绝（不悄悄回落默认）
  const folderNames = normalizeFolderNames(input.folderNames)
  const folderError = folderNamesError(folderNames)
  if (folderError) throw new ExportError('badFolderName', folderError)
  const projectDocFormat = normalizeDocFormat(input.projectDocFormat)
  const projectDocKinds = normalizeDocKinds(input.projectDocKinds)
  const kinds = mediaKindsOf(selection)
  const includeAssets = selection.assets
  const shots = readScopeShots(db, input)
  const shotById = new Map(shots.map((s) => [s.shotBizId, s]))
  const episodes = readEpisodeNumbers(db)

  const manualIds: string[] = []
  const manualSeen = new Set<string>()
  for (const raw of input.manualVersions ?? []) {
    const id = String(raw).trim()
    if (!id || manualSeen.has(id)) continue
    manualSeen.add(id)
    manualIds.push(id)
  }
  const manualMode = input.versionMode === 'manual'
  const selectedIds = manualMode ? manualSeen : null

  const built = buildGroups(db, input.root, shots, kinds, includeAssets, selectedIds)
  const { byVersion } = built

  const items: ExportPlanItem[] = []
  const skipped: ExportSkip[] = []
  const warnings: ExportWarning[] = []
  /** 阻止级问题（源文件缺失 / 目录不可写 / 空间不足）；非空时不得导出 */
  const errors: ExportIssue[] = []

  if (input.scope === 'shots') {
    for (const id of input.shotBizIds ?? []) {
      const shotId = String(id).trim()
      if (shotId && !shotById.has(shotId)) {
        skipped.push({
          assetType: 'shot',
          assetBizId: shotId,
          mediaKind: null,
          reason: mainI18n.t('mainExport.skipped.shotNotFound'),
        })
      }
    }
  }

  /*
   * 硬约束 1（E-05）：镜头时长在拆镜时定死，交付前必须齐全。
   * 历史数据里的 null / 0 不静默补假值 —— 这里作为**阻止级**问题列出来，
   * canExport=false，export.run 会拒绝执行并提示补齐。
   */
  for (const shot of shots) {
    if (!isShotDurationMissing(shot.duration)) continue
    // 只拦「这次真的要交付这一镜的素材」的情况；纯项目资料交付不因时长待补被挡
    const used = built.rows.some(
      (r) => r.assetType === 'shot' && r.shotBizId === shot.shotBizId && kinds.includes(r.mediaKind),
    )
    if (!used) continue
    const label = shotLabel(episodeNumberOf(shot.episodeBizId, episodes), shot.shotNumber)
    errors.push({
      kind: 'durationMissing',
      assetType: 'shot',
      assetBizId: shot.shotBizId,
      label,
      message: mainI18n.t('mainExport.issues.durationMissing', {
        durationLabel: mainI18n.t('mainExport.labels.durationMissing'),
        label,
      }),
    })
  }

  // 未审核：只要导出内容里有该媒体的 pending 版本就提示（两种版本模式都提示）
  for (const shot of shots) {
    const pending = built.rows.filter(
      (r) =>
        r.assetType === 'shot'
        && r.shotBizId === shot.shotBizId
        && kinds.includes(r.mediaKind)
        && isPendingReview(r.mediaKind, r.reviewStatus),
    )
    if (pending.length === 0) continue
    warnings.push({
      kind: 'unaudited',
      assetType: 'shot',
      assetBizId: shot.shotBizId,
      label: shotLabel(episodeNumberOf(shot.episodeBizId, episodes), shot.shotNumber),
      message: manualMode
        ? mainI18n.t('mainExport.issues.unauditedManual', { count: pending.length })
        : mainI18n.t('mainExport.issues.unauditedDefault', { count: pending.length }),
    })
  }

  // 无默认：范围内某类内容一条默认都没有
  for (const shot of shots) {
    const label = shotLabel(episodeNumberOf(shot.episodeBizId, episodes), shot.shotNumber)
    for (const kind of kinds) {
      const hasDefault = built.rows.some(
        (r) =>
          r.assetType === 'shot'
          && r.shotBizId === shot.shotBizId
          && r.mediaKind === kind
          && r.selectedByDefault,
      )
      if (hasDefault) continue
      const message = kind === 'image'
        ? mainI18n.t('mainExport.issues.noImageAdopted')
        : mainI18n.t('mainExport.issues.noVideoAdopted')
      warnings.push({ kind: 'noDefault', assetType: 'shot', assetBizId: shot.shotBizId, label, message })
      skipped.push({
        assetType: 'shot',
        assetBizId: shot.shotBizId,
        mediaKind: kind,
        reason: mainI18n.t('mainExport.skipped.noDefaultReason', { message }),
      })
    }
  }

  if (manualMode) {
    for (const versionBizId of manualIds) {
      const row = byVersion.get(versionBizId)
      if (!row) {
        skipped.push({
          assetType: 'shot',
          assetBizId: '',
          mediaKind: null,
          reason: mainI18n.t('mainExport.skipped.versionNotFound', { version: versionBizId }),
        })
        continue
      }
      const allowed = row.assetType === 'shot'
        ? kinds.includes(row.mediaKind)
        : selection.assets
      if (!allowed) {
        skipped.push({
          assetType: row.assetType,
          assetBizId: row.assetBizId,
          mediaKind: row.mediaKind,
          reason: mainI18n.t('mainExport.skipped.mediaKindNotSelected', {
            kind: kindLabel(row.mediaKind),
            version: versionBizId,
          }),
        })
        continue
      }
      if (row.assetType === 'shot' && !shotById.has(row.shotBizId)) {
        skipped.push({
          assetType: 'shot',
          assetBizId: row.assetBizId,
          mediaKind: row.mediaKind,
          reason: mainI18n.t('mainExport.skipped.shotOutOfScope', { version: versionBizId }),
        })
        continue
      }
      if (row.reviewStatus !== 'adopted') {
        skipped.push({
          assetType: row.assetType,
          assetBizId: row.assetBizId,
          mediaKind: row.mediaKind,
          reason: mainI18n.t('mainExport.skipped.versionNotAdopted', {
            version: versionBizId,
            status: row.reviewStatus,
          }),
        })
        continue
      }
      const item = itemOfRow(row, namingMode, folderNames)
      items.push(item)
      if (!row.isDefault) {
        warnings.push({
          kind: 'nonDefault',
          assetType: row.assetType,
          assetBizId: row.assetBizId,
          label: row.assetName,
          message: mainI18n.t('mainExport.issues.nonDefaultSelected', {
            version: versionBizId,
            versionNo: pad2(row.versionNo),
          }),
        })
      }
    }
  } else {
    for (const row of built.rows) {
      if (!row.selectedByDefault) continue
      if (row.assetType === 'shot' && !kinds.includes(row.mediaKind)) continue
      items.push(itemOfRow(row, namingMode, folderNames))
    }
  }

  // 文件缺失：选中的条目源文件不在 / 已逻辑删除 —— 阻止级（§8.6「阻止交付」）
  for (const item of items) {
    if (item.fileState === 'ok') continue
    errors.push({
      kind: 'missingFile',
      assetType: item.assetType,
      assetBizId: item.assetBizId,
      label: item.assetType === 'shot'
        ? shotLabel(item.episodeNumber, item.shotNumber)
        : (byVersion.get(item.versionBizId)?.assetName ?? item.assetBizId),
      message: mainI18n.t('mainExport.issues.missingMediaFile', {
        kind: kindLabel(item.mediaKind),
        path: item.srcRelPath,
      }),
    })
  }

  // 资产参考图缺失：资产在但没有任何「已采用且默认」的参考图
  if (includeAssets) {
    for (const type of ['character', 'scene', 'prop'] as const) {
      const names = readAssetNames(db, type)
      for (const [bizId, name] of names) {
        const hasDefault = built.rows.some(
          (r) => r.assetType === type && r.assetBizId === bizId && r.selectedByDefault,
        )
        if (hasDefault) continue
        warnings.push({
          kind: 'assetMissing',
          assetType: type,
          assetBizId: bizId,
          label: name,
          message: mainI18n.t('mainExport.issues.assetMissing'),
        })
      }
    }
  }

  // 其他媒体：只认传入的 fileBizId；文件缺失只告警
  const otherSelected = selection.otherMedia
    ? selectOtherMedia(readOtherMediaCandidates(db, input.root), input.otherMediaIds)
    : { items: [], skipped: [] }
  for (const skippedItem of otherSelected.skipped) skipped.push(skippedItem)
  for (const media of otherSelected.items) {
    if (media.fileState === 'ok') continue
    errors.push({
      kind: 'missingFile',
      assetType: 'media',
      assetBizId: media.fileBizId,
      label: media.fileName,
      message: mainI18n.t('mainExport.issues.missingOtherMediaFile', { path: media.relPath }),
    })
  }

  // 项目资料：勾选才生成；没勾选不产生 07。
  // U12-07：按用户勾选的类型 + 格式生成；未显式给类型时保持「全部类型」兼容。
  const projectDocs = selection.projectDocs
    ? readProjectDocs(db, input.root, projectDocKinds, projectDocFormat)
    : []

  /*
   * 文件名冲突（U12-09 / UI-12 §8.6）：
   * 预演交付包内的最终相对路径（大小写不敏感，与实际落盘一致）。
   * 冲突不阻断（复制时会追加 -2 / -3，不覆盖），但必须在预检里明确提示。
   */
  const plannedPaths: {
    path: string
    label: string
    assetType: ExportItemKind
    bizId: string
  }[] = [
    ...items.map((i) => ({
      path: i.destRelPath,
      label: i.assetType === 'shot'
        ? shotLabel(i.episodeNumber, i.shotNumber)
        : i.assetName,
      assetType: i.assetType as ExportItemKind,
      bizId: i.assetBizId,
    })),
    ...otherSelected.items.map((m) => ({
      path: `${folderNames.otherMedia}/${m.fileName}`,
      label: m.fileName,
      assetType: 'media' as ExportItemKind,
      bizId: m.fileBizId,
    })),
    ...projectDocs.map((d) => ({
      path: `${folderNames.projectDocs}/${d.destRelPath}`,
      label: d.destRelPath,
      assetType: 'projectDoc' as ExportItemKind,
      bizId: d.destRelPath,
    })),
  ]
  const pathGroups = new Map<string, typeof plannedPaths>()
  for (const planned of plannedPaths) {
    const key = planned.path.toLowerCase()
    const group = pathGroups.get(key)
    if (group) group.push(planned)
    else pathGroups.set(key, [planned])
  }
  let nameConflicts = 0
  for (const group of pathGroups.values()) {
    if (group.length < 2) continue
    nameConflicts += 1
    const first = group[0]
    warnings.push({
      kind: 'nameConflict',
      assetType: first.assetType,
      assetBizId: first.bizId,
      label: first.path,
      message: mainI18n.t('mainExport.issues.nameConflict', {
        count: group.length,
        path: first.path,
      }),
    })
  }

  const createdAt = Date.now()
  const packageName = input.packageName === undefined
    ? defaultPackageName(db, new Date(createdAt))
    : validatePackageName(input.packageName)
  const totalFiles = items.length + otherSelected.items.length + projectDocs.length

  // 预计总大小：媒体文件按实际大小，生成资料按文本字节；拿不到大小不假装算完
  const totalBytes = items.reduce((sum, i) => sum + Math.max(0, Number(i.size) || 0), 0)
    + otherSelected.items.reduce((sum, m) => sum + Math.max(0, Number(m.size) || 0), 0)
    + projectDocs.reduce((sum, d) => sum + Math.max(0, Number(d.size) || 0), 0)
  const targetWritable = targetWritableOf(input.targetDir)
  const freeBytes = freeBytesOf(nearestExistingDir(input.targetDir) ?? '')
  if (targetWritable === false) {
    errors.push({
      kind: 'dirNotWritable',
      assetType: null,
      assetBizId: null,
      label: mainI18n.t('mainExport.labels.deliveryDir'),
      message: dirNotWritableMessage(String(input.targetDir ?? '').trim()),
    })
  }
  if (freeBytes !== null && totalBytes > freeBytes) {
    errors.push({
      kind: 'noSpace',
      assetType: null,
      assetBizId: null,
      label: mainI18n.t('mainExport.labels.diskSpace'),
      message: mainI18n.t('mainExport.issues.noSpace', {
        needed: formatBytes(totalBytes),
        free: formatBytes(freeBytes),
      }),
    })
  }
  const canExport = errors.length === 0
  const selectedShotIds = input.scope === 'shots'
    ? [...new Set((input.shotBizIds ?? []).map((s) => String(s).trim()).filter(Boolean))]
    : []
  const selectedEpisodeBizId = input.scope === 'episode'
    ? (String(input.episodeBizId ?? '').trim() || null)
    : null
  const selectedOtherMediaIds = otherSelected.items.map((m) => m.fileBizId)

  return {
    scope: input.scope,
    selection,
    versionMode: input.versionMode,
    namingMode,
    folderNames,
    projectDocKinds,
    projectDocFormat,
    packageName,
    createdAt,
    episodes: built.episodes,
    assets: built.assets,
    items,
    otherMedia: otherSelected.items,
    projectDocs,
    skipped,
    warnings,
    errors,
    totalBytes,
    freeBytes,
    canExport,
    episodeBizId: selectedEpisodeBizId,
    shotBizIds: selectedShotIds,
    manualVersions: manualMode ? manualIds : [],
    otherMediaIds: selectedOtherMediaIds,
    stats: {
      shots: shots.length,
      items: totalFiles,
      images: items.filter((i) => i.mediaKind === 'image').length,
      videos: items.filter((i) => i.mediaKind === 'video').length,
      assets: items.filter((i) => i.assetType !== 'shot').length,
      otherMedia: otherSelected.items.length,
      audio: otherSelected.items.filter((m) => m.mediaType === 'audio').length,
      projectDocs: projectDocs.length,
      skipped: skipped.length,
      unaudited: new Set(warnings.filter((w) => w.kind === 'unaudited').map((w) => w.assetBizId)).size,
      noDefault: new Set(warnings.filter((w) => w.kind === 'noDefault').map((w) => w.assetBizId)).size,
      missingFiles: errors.filter((e) => e.kind === 'missingFile').length,
      nonDefault: warnings.filter((w) => w.kind === 'nonDefault').length,
      assetMissing: warnings.filter((w) => w.kind === 'assetMissing').length,
      nameConflicts,
    },
    targetWritable,
  }
}

// ---------- 执行 ----------

interface DeliveryFile {
  kind: ExportItemKind
  bizId: string
  /** 原始素材 ID（doc_media_file.biz_id）；生成类为空 */
  mediaFileBizId: string | null
  mediaKind: ExportMediaKind | ExportOtherMediaType | null
  /** 版本快照：只进交付记录明细，不进交付清单 */
  versionBizId: string | null
  srcFileName: string | null
  srcRelPath: string | null
  destRelPath: string
  /** 版本身份：只进交付记录明细，不进交付清单 */
  contentHash: string | null
  size: number
  status: 'done' | 'failed' | 'skipped'
  reason: string | null
  /** 交付清单 §12.2：没有对应业务关系的字段留空，不编造 */
  episode: string
  scene: string
  shot: string
  relatedAsset: string
  typeLabel: string
  sourceLabel: string
  format: string
}

function destDirOf(relPath: string): string {
  return relPath.slice(0, relPath.lastIndexOf('/'))
}

/** 文件哈希用异步读：不阻塞主进程事件循环（进度事件才能及时送出） */
async function sha256File(path: string): Promise<string> {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

function writeDeliveryManifest(
  packageDir: string,
  files: DeliveryFile[],
  folderNames: ExportFolderNames = DEFAULT_EXPORT_FOLDER_NAMES,
): { path: string; fileName: string } {
  const dir = join(packageDir, folderNames.info)
  mkdirSync(dir, { recursive: true })
  const fileName = uniqueFileName(dir, '交付清单.csv')
  const path = join(dir, fileName)
  const order: Record<string, number> = {
    character: 2,
    scene: 3,
    prop: 4,
    media: 5,
    projectDoc: 6,
  }
  const rankOf = (f: DeliveryFile): number => (
    f.kind === 'shot' ? (f.mediaKind === 'image' ? 0 : 1) : (order[f.kind] ?? 9)
  )
  const done = files
    .filter((f) => f.status === 'done')
    .sort((a, b) => rankOf(a) - rankOf(b) || a.destRelPath.localeCompare(b.destRelPath))
  // §12.2 十二字段，顺序固定；版本与哈希不进清单
  const rows = done.map((f) => [
    f.destRelPath.slice(f.destRelPath.lastIndexOf('/') + 1),
    f.srcFileName ?? '',
    f.mediaFileBizId ?? '',
    f.typeLabel,
    f.episode,
    f.scene,
    f.shot,
    f.relatedAsset,
    f.sourceLabel,
    f.size,
    f.format,
    f.destRelPath,
  ])
  writeFileSync(path, csvText(deliveryHeader(), rows), 'utf8')
  return { path, fileName }
}

function writeDeliveryReadme(
  packageDir: string,
  plan: ExportPlan,
  projectName: string,
  report: { total: number; succeeded: number; failed: number; skipped: number },
  manifestName: string,
  files: DeliveryFile[],
  finishedAt: number,
): string {
  const dir = join(packageDir, plan.folderNames.info)
  const fileName = uniqueFileName(dir, 'README.md')
  const path = join(dir, fileName)
  const done = files.filter((f) => f.status === 'done')
  const images = done.filter((f) => f.kind === 'shot' && f.mediaKind === 'image').length
  const videos = done.filter((f) => f.kind === 'shot' && f.mediaKind === 'video').length
  const assets = done.filter((f) => f.kind === 'character' || f.kind === 'scene' || f.kind === 'prop').length
  const otherMedia = done.filter((f) => f.kind === 'media').length
  const docs = done.filter((f) => f.kind === 'projectDoc').length
  const lines: string[] = [
    mainI18n.t('mainExport.readme.title', { packageName: plan.packageName }),
    '',
    mainI18n.t('mainExport.readme.projectNameHeading'),
    '',
    projectName,
    '',
    mainI18n.t('mainExport.readme.packageNameHeading'),
    '',
    plan.packageName,
    '',
    mainI18n.t('mainExport.readme.deliveryTimeHeading'),
    '',
    new Date(finishedAt).toLocaleString(),
    '',
    mainI18n.t('mainExport.readme.overviewHeading'),
    '',
    mainI18n.t('mainExport.readme.scope', { scope: scopeLabel(plan.scope) }),
    mainI18n.t('mainExport.readme.content', { content: contentLabel(plan.selection) }),
    mainI18n.t('mainExport.readme.versionMode', { versionMode: versionModeLabel(plan.versionMode) }),
    mainI18n.t('mainExport.readme.namingMode', { namingMode: namingModeLabel(plan.namingMode) }),
    '',
    mainI18n.t('mainExport.readme.folderStructureHeading'),
    '',
    mainI18n.t('mainExport.readme.folderInfo', { info: plan.folderNames.info }),
    mainI18n.t('mainExport.readme.folderShotImage', { dir: plan.folderNames.shotImage }),
    mainI18n.t('mainExport.readme.exampleShotImage', { dir: plan.folderNames.shotImage }),
    mainI18n.t('mainExport.readme.folderShotVideo', { dir: plan.folderNames.shotVideo }),
    mainI18n.t('mainExport.readme.exampleShotVideo', { dir: plan.folderNames.shotVideo }),
    mainI18n.t('mainExport.readme.folderAssets', {
      character: plan.folderNames.character,
      scene: plan.folderNames.scene,
      prop: plan.folderNames.prop,
    }),
    mainI18n.t('mainExport.readme.folderOtherMedia', { dir: plan.folderNames.otherMedia }),
    mainI18n.t('mainExport.readme.folderProjectDocs', { dir: plan.folderNames.projectDocs }),
    mainI18n.t('mainExport.readme.onlyNonEmptyFolders'),
    '',
    mainI18n.t('mainExport.readme.namingRulesHeading'),
    '',
    mainI18n.t('mainExport.readme.episodeSceneRule'),
    ...(plan.namingMode === 'original'
      ? [
        mainI18n.t('mainExport.readme.originalNamingRule'),
        mainI18n.t('mainExport.readme.originalExample', { dir: plan.folderNames.shotImage }),
      ]
      : [
        mainI18n.t('mainExport.readme.unifiedNamingRule'),
        mainI18n.t('mainExport.readme.unifiedExample'),
      ]),
    mainI18n.t('mainExport.readme.assetNamingRule'),
    mainI18n.t('mainExport.readme.otherNamingRule'),
    mainI18n.t('mainExport.readme.noOverwriteRule'),
    '',
    mainI18n.t('mainExport.readme.countsHeading'),
    '',
    mainI18n.t('mainExport.readme.deliveryCounts', {
      succeeded: report.succeeded,
      failed: report.failed,
      skipped: report.skipped,
    }),
    mainI18n.t('mainExport.readme.mediaCounts', {
      images,
      videos,
      assets,
      otherMedia,
      docs,
    }),
    mainI18n.t('mainExport.readme.manifestLine', {
      info: plan.folderNames.info,
      manifestName,
    }),
    '',
    mainI18n.t('mainExport.readme.warningsHeading'),
    '',
  ]
  if (plan.warnings.length === 0 && report.failed === 0) {
    lines.push(mainI18n.t('mainExport.readme.noWarnings'))
  } else {
    const tagOf = (kind: ExportWarning['kind']): string => {
      if (kind === 'unaudited') return mainI18n.t('mainExport.warningTags.unaudited')
      if (kind === 'noDefault') return mainI18n.t('mainExport.warningTags.noDefault')
      if (kind === 'missingFile') return mainI18n.t('mainExport.warningTags.missingFile')
      if (kind === 'nonDefault') return mainI18n.t('mainExport.warningTags.nonDefault')
      return mainI18n.t('mainExport.warningTags.assetMissing')
    }
    for (const w of plan.warnings) {
      lines.push(mainI18n.t('mainExport.readme.warningLine', {
        tag: tagOf(w.kind),
        label: w.label,
        message: w.message,
      }))
    }
    for (const f of files.filter((x) => x.status === 'failed')) {
      lines.push(mainI18n.t('mainExport.readme.failureLine', {
        tag: mainI18n.t('mainExport.labels.copyFailed'),
        path: f.destRelPath,
        reason: f.reason ?? mainI18n.t('mainExport.labels.copyFailed'),
      }))
    }
  }
  lines.push(
    '',
    mainI18n.t('mainExport.readme.footerNote'),
    '',
  )
  writeFileSync(path, lines.join('\n'), 'utf8')
  return path
}

/** README 里项目名称用记录里的包名兜底，避免再查库 */
function scopeLabel(scope: ExportScope): string {
  return scope === 'project'
    ? mainI18n.t('mainExport.scope.project')
    : scope === 'episode'
      ? mainI18n.t('mainExport.scope.episode')
      : mainI18n.t('mainExport.scope.shots')
}

function versionModeLabel(mode: ExportVersionMode): string {
  return mode === 'manual'
    ? mainI18n.t('mainExport.versionModes.manual')
    : mainI18n.t('mainExport.versionModes.default')
}

function namingModeLabel(mode: ExportNamingMode): string {
  return mode === 'original'
    ? mainI18n.t('mainExport.namingModes.original')
    : mainI18n.t('mainExport.namingModes.unified')
}

/** E-32：`EXP_000001` 统一走可读 ID 发号器（不再扫 doc_export 取 MAX+1）。 */
function nextExportBizId(db: DatabaseSync): string {
  return allocateReadableId(db, 'EXP')
}

/** 进度回调（U12-01）：主进程用来推 `export.progress` 事件；不写库、不影响复制结果 */
export type ExportProgressSink = (progress: ExportProgress) => void

/**
 * 执行导出（U12-01 / U12-02）。
 *
 *   · 复制前先写 `doc_export`（状态 queued → running）—— 中途退出也留下记录
 *   · 按真实完成数量回调进度（准备 / 复制 / 清单 / 完成），不估算百分比
 *   · 目标已有同哈希文件 → 跳过（计入 succeeded + reused，不产生 -2 副本）
 *   · 目标已有不同内容 → 追加唯一后缀，绝不覆盖
 *   · 复制用异步 fs，主进程不被逐文件同步 IO 卡住
 */
export interface ExportPackageOptions {
  /** 直接写回这个包目录（重试 / 续跑：同一目录，不覆盖已有文件） */
  packageDir?: string
  /** 再次交付：包目录重名时自动换新目录，不覆盖历史交付包 */
  freshPackageDir?: boolean
  /** 新记录的 retry_of_export_id（只重试失败项 / 续跑中断记录） */
  retryOfExportId?: number | null
  /** 进度回调（U12-01） */
  onProgress?: ExportProgressSink
}

/**
 * 本进程正在执行的交付记录（U12-02）。
 * 中断恢复只标「没人还在跑」的记录：复制途中界面仍可能打只读接口，
 * 不能把正在跑的记录误标成 interrupted。
 */
const activeExportIds = new Set<number>()

export function isExportActive(exportId: number): boolean {
  return activeExportIds.has(Number(exportId))
}

function buildBaseInfo(item: ExportPlanItem): Omit<DeliveryFile, 'status' | 'reason' | 'destRelPath' | 'contentHash' | 'size'> {
  return {
    kind: item.assetType,
    bizId: item.assetBizId,
    mediaFileBizId: item.mediaFileBizId,
    mediaKind: item.mediaKind,
    versionBizId: item.versionBizId,
    srcFileName: item.srcFileName,
    srcRelPath: item.srcRelPath,
    // §12.2：只有镜头素材才有分集 / 场次 / 镜头
    episode: item.assetType === 'shot' ? episodeFolder(item.episodeNumber) : '',
    scene: item.assetType === 'shot' ? sceneFolder(item.sceneNumber) : '',
    shot: item.assetType === 'shot'
      ? mainI18n.t('mainExport.labels.shotNumber', { number: pad3(item.shotNumber) })
      : '',
    relatedAsset: item.assetType === 'shot'
      ? ''
      : mainI18n.t('mainExport.labels.relatedAsset', {
        type: assetTypeLabel(item.assetType as 'character' | 'scene' | 'prop'),
        name: item.assetName,
      }),
    typeLabel: mediaTypeLabelOf(item.mediaKind),
    sourceLabel: sourceLabel(item.sourceType),
    format: extOf(item.srcRelPath),
  }
}

export async function exportPackage(
  db: DatabaseSync,
  root: string,
  plan: ExportPlan,
  targetDir: string,
  options: ExportPackageOptions = {},
): Promise<ExportReport> {
  const parent = String(targetDir ?? '').trim()
    || (options.packageDir ? dirname(String(options.packageDir)) : '')
  if (!parent) throw new ExportError('badTarget', mainI18n.t('mainExport.errors.noExportDir'))
  // 落盘前再校验一次（预检之后目录权限可能变化；续跑 / 重试也要检查原包目录）
  const writeTarget = options.packageDir ? String(options.packageDir) : parent
  if (targetWritableOf(writeTarget) === false) {
    throw new ExportError('dirNotWritable', dirNotWritableMessage(writeTarget))
  }
  let packageName = validatePackageName(plan.packageName)
  let packageDir: string
  if (options.packageDir) {
    packageDir = String(options.packageDir)
    packageName = basename(packageDir)
  } else {
    if (options.freshPackageDir) packageName = uniquePackageDirName(parent, packageName)
    packageDir = join(parent, packageName)
  }
  if (packageName !== plan.packageName) plan = { ...plan, packageName }

  const namingMode: ExportNamingMode = plan.namingMode === 'original' ? 'original' : 'unified'
  const createdAt = Date.now()
  const bizId = nextExportBizId(db)
  const selectedJson = contentJson(plan.selection)
  const plannedTotal = plan.items.length + plan.otherMedia.length + plan.projectDocs.length

  // ① 复制前先落库：状态 queued（还没开始复制）。中断后这条记录就是续跑入口。
  const exportId = withTransaction(db, {
    actor: 'user',
    note: mainI18n.t('mainExport.notes.exportStarted', { packageName }),
  }, (tx) => {
    const r = db
      .prepare(
        `INSERT INTO doc_export(
           biz_id, package_name, scope, content, version_mode, naming_mode,
           folder_names, doc_kinds, doc_format, target_dir, status,
           total, succeeded, failed, skipped, manifest_path, created_at, finished_at,
           episode_biz_id, shot_biz_ids, manual_versions, other_media_ids,
           total_bytes, retry_of_export_id
         ) VALUES(?,?,?,?,?,?,?,?,?,?, 'queued', ?, 0, 0, 0, NULL, ?, NULL, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        bizId,
        packageName,
        plan.scope,
        selectedJson,
        plan.versionMode,
        namingMode,
        JSON.stringify(plan.folderNames),
        JSON.stringify(plan.projectDocKinds),
        plan.projectDocFormat,
        packageDir,
        plannedTotal,
        createdAt,
        plan.episodeBizId,
        JSON.stringify(plan.shotBizIds),
        JSON.stringify(plan.manualVersions),
        JSON.stringify(plan.otherMediaIds),
        plan.totalBytes,
        options.retryOfExportId ?? null,
      )
    const id = Number(r.lastInsertRowid)
    tx.record({
      op: 'export-start',
      entity: 'doc_export',
      entityId: id,
      after: {
        biz_id: bizId,
        package_name: packageName,
        scope: plan.scope,
        content: selectedJson,
        version_mode: plan.versionMode,
        naming_mode: namingMode,
        target_dir: packageDir,
        status: 'queued',
        total: plannedTotal,
      },
    })
    return id
  })
  activeExportIds.add(exportId)

  const files: DeliveryFile[] = []
  const failedItems: ExportFailure[] = []
  let doneCount = 0
  let failedCountSoFar = 0
  let reusedCount = 0

  const emit = (
    phase: ExportProgress['phase'],
    currentFile: string | null,
  ): void => {
    options.onProgress?.({
      root,
      exportId,
      bizId,
      packageName,
      phase,
      total: plannedTotal,
      done: doneCount,
      failed: failedCountSoFar,
      currentFile,
      failedItems: [...failedItems],
    })
  }

  /** 记一条成功/复用：done 计数按真实完成数量走（进度条只认它） */
  const markDone = (f: DeliveryFile, reused: boolean): void => {
    files.push(f)
    doneCount += 1
    if (reused) reusedCount += 1
  }
  const markFailed = (f: DeliveryFile): void => {
    files.push(f)
    failedCountSoFar += 1
    failedItems.push({
      assetType: f.kind,
      assetBizId: f.bizId,
      mediaKind: f.mediaKind ?? 'other',
      srcRelPath: f.srcRelPath ?? '',
      destRelPath: f.destRelPath || null,
      reason: f.reason ?? mainI18n.t('mainExport.labels.copyFailed'),
    })
  }

  try {
    // ② 准备：建交付目录，记录置 running
    emit('prepare', null)
    mkdirSync(packageDir, { recursive: true })
    withTransaction(db, {
      actor: 'user',
      note: mainI18n.t('mainExport.notes.copyStarted', { packageName }),
    }, (tx) => {
      db.prepare(`UPDATE doc_export SET status = 'running' WHERE id = ?`).run(exportId)
      tx.record({
        op: 'export-running',
        entity: 'doc_export',
        entityId: exportId,
        before: { status: 'queued' },
        after: { status: 'running' },
      })
    })

    // ③ 复制镜头素材 / 资产参考图
    for (const item of plan.items) {
      const base = buildBaseInfo(item)
      emit('copy', item.destRelPath)
      try {
        const src = abs(root, item.srcRelPath)
        if (!existsSync(src)) throw new Error(mainI18n.t('mainExport.errors.sourceFileMissing'))
        const destDirAbs = join(packageDir, destDirOf(item.destRelPath))
        await mkdir(destDirAbs, { recursive: true })
        // 已有同哈希文件 → 视为已完成，不重复复制、不产生 -2 副本（U12-02 续跑）
        const existing = join(destDirAbs, item.fileName)
        if (existsSync(existing) && item.contentHash) {
          if (await sha256File(existing) === item.contentHash) {
            markDone({
              ...base,
              destRelPath: item.destRelPath,
              contentHash: item.contentHash,
              size: item.size,
              status: 'done',
              reason: null,
            }, true)
            continue
          }
        }
        // 内容不同 / 未登记哈希 → 唯一后缀，绝不覆盖已有文件
        const fileName = uniqueFileName(destDirAbs, item.fileName)
        if (!isValidDeliveryFileName(fileName)) {
          throw new Error(mainI18n.t('mainExport.errors.invalidDeliveryFileName', { fileName }))
        }
        const destAbs = join(destDirAbs, fileName)
        await copyFile(src, destAbs)
        const size = statSync(destAbs).size
        markDone({
          ...base,
          destRelPath: `${destDirOf(item.destRelPath)}/${fileName}`,
          contentHash: await sha256File(destAbs),
          size,
          status: 'done',
          reason: null,
        }, false)
      } catch (e) {
        markFailed({
          ...base,
          destRelPath: item.destRelPath,
          contentHash: null,
          size: item.size,
          status: 'failed',
          reason: (e as Error).message,
        })
      }
      emit('copy', null)
    }

    // ④ 其他媒体：素材库 audio / other，保留原文件名
    for (const media of plan.otherMedia) {
      const base = {
        kind: 'media' as const,
        bizId: media.fileBizId,
        mediaFileBizId: media.fileBizId,
        mediaKind: media.mediaType as ExportMediaKind | ExportOtherMediaType,
        versionBizId: null,
        srcFileName: media.fileName,
        srcRelPath: media.relPath,
        episode: '',
        scene: '',
        shot: '',
        relatedAsset: '',
        typeLabel: mediaTypeLabelOf(media.mediaType),
        sourceLabel: sourceLabel(media.sourceType),
        format: extOf(media.relPath),
      }
      const fileName = media.fileName || basename(media.relPath)
      emit('copy', `${plan.folderNames.otherMedia}/${fileName}`)
      try {
        const src = abs(root, media.relPath)
        if (!existsSync(src)) throw new Error(mainI18n.t('mainExport.errors.sourceFileMissing'))
        const dir = join(packageDir, plan.folderNames.otherMedia)
        await mkdir(dir, { recursive: true })
        const existing = join(dir, fileName)
        if (existsSync(existing) && media.contentHash) {
          if (await sha256File(existing) === media.contentHash) {
            markDone({ ...base, destRelPath: `${plan.folderNames.otherMedia}/${fileName}`, contentHash: media.contentHash, size: media.size, status: 'done', reason: null }, true)
            continue
          }
        }
        const unique = uniqueFileName(dir, fileName)
        const destAbs = join(dir, unique)
        await copyFile(src, destAbs)
        const size = statSync(destAbs).size
        markDone({ ...base, destRelPath: `${plan.folderNames.otherMedia}/${unique}`, contentHash: await sha256File(destAbs), size, status: 'done', reason: null }, false)
      } catch (e) {
        markFailed({ ...base, destRelPath: `${plan.folderNames.otherMedia}/${fileName}`, contentHash: null, size: media.size, status: 'failed', reason: (e as Error).message })
      }
      emit('copy', null)
    }

    // ⑤ 项目资料：勾选才生成 07；剧本保留源文件文本
    for (const doc of plan.projectDocs) {
      const base = {
        kind: 'projectDoc' as const,
        bizId: doc.destRelPath,
        mediaFileBizId: null,
        mediaKind: null,
        versionBizId: null,
        srcFileName: doc.srcRelPath ? basename(doc.srcRelPath) : null,
        srcRelPath: doc.srcRelPath,
        episode: '',
        scene: '',
        shot: '',
        relatedAsset: '',
        typeLabel: doc.kind === 'script'
          ? mainI18n.t('mainExport.labels.docTypeScript')
          : mainI18n.t('mainExport.labels.docTypeProject'),
        sourceLabel: mainI18n.t('mainExport.sources.generated'),
        format: extOf(doc.destRelPath),
      }
      const wantHash = sha256Text(doc.content)
      emit('copy', `${plan.folderNames.projectDocs}/${doc.destRelPath}`)
      try {
        const dir = join(packageDir, plan.folderNames.projectDocs)
        await mkdir(dir, { recursive: true })
        const existing = join(dir, doc.destRelPath)
        if (existsSync(existing) && await sha256File(existing) === wantHash) {
          markDone({ ...base, destRelPath: `${plan.folderNames.projectDocs}/${doc.destRelPath}`, contentHash: wantHash, size: doc.size, status: 'done', reason: null }, true)
          continue
        }
        const fileName = uniqueFileName(dir, doc.destRelPath)
        const destAbs = join(dir, fileName)
        writeFileSync(destAbs, doc.content, 'utf8')
        markDone({ ...base, bizId: fileName, destRelPath: `${plan.folderNames.projectDocs}/${fileName}`, contentHash: wantHash, size: Buffer.byteLength(doc.content, 'utf8'), status: 'done', reason: null }, false)
      } catch (e) {
        markFailed({ ...base, destRelPath: `${plan.folderNames.projectDocs}/${doc.destRelPath}`, contentHash: null, size: doc.size, status: 'failed', reason: (e as Error).message })
      }
      emit('copy', null)
    }

    // 计划里被跳过的条目也入记录
    for (const s of plan.skipped) {
      files.push({
        kind: s.assetType,
        bizId: s.assetBizId,
        mediaFileBizId: null,
        mediaKind: s.mediaKind,
        versionBizId: null,
        srcFileName: null,
        srcRelPath: null,
        destRelPath: '',
        contentHash: null,
        size: 0,
        status: 'skipped',
        reason: s.reason,
        episode: '',
        scene: '',
        shot: '',
        relatedAsset: '',
        typeLabel: '',
        sourceLabel: '',
        format: '',
      })
    }

    // ⑥ 清单 / 说明：先写清单（知道实际文件名），再写 README
    emit('manifest', null)
    const manifest = writeDeliveryManifest(packageDir, files, plan.folderNames)
    const failures = files.filter((f) => f.status === 'failed')
    const succeeded = files.filter((f) => f.status === 'done').length
    const failedCount = failures.length
    const skippedCount = files.filter((f) => f.status === 'skipped').length
    const total = succeeded + failedCount
    // U12-10：总大小按实际落盘文件汇总（失败 / 跳过不计）
    const totalBytes = files
      .filter((f) => f.status === 'done')
      .reduce((sum, f) => sum + Math.max(0, Number(f.size) || 0), 0)
    const finishedAt = Date.now()
    writeDeliveryReadme(packageDir, plan, readProjectName(db), {
      total,
      succeeded,
      failed: failedCount,
      skipped: skippedCount,
    }, manifest.fileName, files, finishedAt)

    const status: ExportStatus =
      total === 0 || failedCount === 0
        ? 'done'
        : succeeded === 0
          ? 'failed'
          : 'partial'

    withTransaction(db, {
      actor: 'user',
      note: mainI18n.t('mainExport.notes.exportFinished', { packageName }),
    }, (tx) => {
      const insert = db.prepare(
        `INSERT INTO doc_export_item(
           export_id, asset_type, asset_biz_id, shot_biz_id, media_kind, version_biz_id,
           src_file_name, content_hash, src_rel_path, dest_rel_path, status, reason
         ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      for (const f of files) {
        const shotBizId = f.kind === 'shot' ? f.bizId : null
        insert.run(
          exportId,
          f.kind,
          f.bizId || null,
          shotBizId,
          f.mediaKind,
          f.versionBizId,
          f.srcFileName,
          f.contentHash,
          f.srcRelPath,
          f.destRelPath || null,
          f.status,
          f.reason,
        )
      }
      db.prepare(
        `UPDATE doc_export
         SET status = ?, total = ?, succeeded = ?, failed = ?, skipped = ?,
             manifest_path = ?, total_bytes = ?, finished_at = ?
         WHERE id = ?`,
      ).run(status, total, succeeded, failedCount, skippedCount, manifest.path, totalBytes, finishedAt, exportId)
      tx.record({
        op: 'export-finish',
        entity: 'doc_export',
        entityId: exportId,
        before: { status: 'running', succeeded: 0, failed: 0 },
        after: {
          status,
          succeeded,
          failed: failedCount,
          skipped: skippedCount,
          reused: reusedCount,
          manifest_path: manifest.path,
        },
      })
    })

    emit('done', null)
    return {
      exportId,
      bizId,
      status,
      packageDir,
      targetDir: parent,
      packageName,
      selected: plan.selection,
      namingMode,
      total,
      succeeded,
      failed: failedCount,
      skipped: skippedCount,
      reused: reusedCount,
      totalBytes,
      manifestPath: manifest.path,
      warnings: plan.warnings,
      retryOfExportId: options.retryOfExportId ?? null,
      failures: failedItems,
      createdAt,
      finishedAt,
    }
  } catch (err) {
    // 未预期异常（目录建不出来 / 清单写不进）：不把记录留在 running。
    // 已复制的文件保留（不删除），状态按实际完成量收尾，便于续跑。
    const succeeded = files.filter((f) => f.status === 'done').length
    const fallbackStatus: ExportStatus = succeeded > 0 ? 'partial' : 'failed'
    try {
      withTransaction(db, {
        actor: 'user',
        note: mainI18n.t('mainExport.notes.exportAborted', { packageName }),
      }, (tx) => {
        db.prepare(
          `UPDATE doc_export SET status = ?, succeeded = ?, failed = ?, finished_at = ? WHERE id = ?`,
        ).run(fallbackStatus, succeeded, files.filter((f) => f.status === 'failed').length, Date.now(), exportId)
        tx.record({
          op: 'export-abort',
          entity: 'doc_export',
          entityId: exportId,
          before: { status: 'running' },
          after: { status: fallbackStatus, succeeded },
          note: (err as Error)?.message ?? String(err),
        })
      })
    } catch {
      /* 收尾失败也要把原始异常抛出去；记录已存在，启动恢复会把它标成 interrupted */
    }
    emit('done', null)
    throw err
  } finally {
    activeExportIds.delete(exportId)
  }
}

interface FailedDeliveryRow {
  asset_type: string | null
  asset_biz_id: string | null
  media_kind: string | null
  version_biz_id: string | null
  src_rel_path: string | null
  dest_rel_path: string | null
}

/**
 * 只重试失败项：按原交付记录的失败明细重新预检，写回**同一交付目录**。
 * 已成功的文件一律不碰（不同名 / 已存在同哈希则跳过复制）；新记录用
 * `retry_of_export_id` 指向原记录，原记录保持不动。
 */
export function retryFailedExport(
  db: DatabaseSync,
  root: string,
  exportId: number,
  onProgress?: ExportProgressSink,
): Promise<ExportReport> {
  const id = Number(exportId)
  if (!Number.isFinite(id) || id <= 0) {
    throw new ExportError('badRecord', mainI18n.t('mainExport.errors.badRecordId'))
  }
  const row = db
    .prepare(`SELECT ${RECORD_COLUMNS} FROM doc_export WHERE id = ?`)
    .get(id) as unknown as ExportRow | undefined
  if (!row) {
    throw new ExportError('recordNotFound', mainI18n.t('mainExport.errors.recordNotFound', { exportId }))
  }

  const failed = db
    .prepare(
      `SELECT asset_type, asset_biz_id, media_kind, version_biz_id, src_rel_path, dest_rel_path
       FROM doc_export_item WHERE export_id = ? AND status = 'failed' ORDER BY id`,
    )
    .all(id) as unknown as FailedDeliveryRow[]
  if (failed.length === 0) {
    throw new ExportError('noFailedItems', mainI18n.t('mainExport.errors.noFailedItems'))
  }

  const selection = contentFromJson(String(row.content ?? ''))
  const versionIds = [...new Set(
    failed.map((f) => String(f.version_biz_id ?? '').trim()).filter(Boolean),
  )]
  const mediaIds = [...new Set(
    failed
      .filter((f) => f.asset_type === 'media')
      .map((f) => String(f.asset_biz_id ?? '').trim())
      .filter(Boolean),
  )]
  const docNames = new Set(
    failed
      .filter((f) => f.asset_type === 'projectDoc')
      .map((f) => basename(String(f.dest_rel_path ?? '')))
      .filter(Boolean),
  )
  const failedSrc = new Set(
    failed.map((f) => String(f.src_rel_path ?? '')).filter(Boolean),
  )
  // 老记录可能没存 shot_biz_ids：从失败明细里的镜头项还原，保证「选中镜头」范围可重试
  const failedShotIds = [...new Set(
    failed
      .filter((f) => f.asset_type === 'shot')
      .map((f) => String(f.asset_biz_id ?? '').trim())
      .filter(Boolean),
  )]
  const storedShotIds = parseStringList(row.shot_biz_ids)

  const full = planExport(db, {
    root,
    scope: row.scope as ExportScope,
    ...(row.episode_biz_id ? { episodeBizId: String(row.episode_biz_id) } : {}),
    shotBizIds: storedShotIds.length > 0 ? storedShotIds : failedShotIds,
    selection,
    // 失败项是当时的版本快照：用它们作手动选择重新检查；已不可用时进 skipped
    versionMode: versionIds.length > 0 ? 'manual' : (row.version_mode as ExportVersionMode),
    namingMode: row.naming_mode === 'original' ? 'original' : 'unified',
    folderNames: folderNamesOfRecord(row.folder_names),
    projectDocKinds: docKindsOfRecord(row.doc_kinds),
    projectDocFormat: docFormatOfRecord(row.doc_format),
    manualVersions: versionIds,
    otherMediaIds: mediaIds,
    packageName: String(row.package_name ?? row.biz_id),
    targetDir: dirname(String(row.target_dir)),
  })

  const items = full.items.filter(
    (i) => versionIds.includes(i.versionBizId) || failedSrc.has(i.srcRelPath),
  )
  const otherMedia = full.otherMedia.filter(
    (m) => mediaIds.includes(m.fileBizId) || failedSrc.has(m.relPath),
  )
  const projectDocs = full.projectDocs.filter((d) => docNames.has(basename(d.destRelPath)))

  const extraSkipped: ExportSkip[] = []
  for (const f of failed) {
    const assetType = (f.asset_type ?? 'shot') as ExportItemKind
    const hit = assetType === 'media'
      ? otherMedia.some((m) => m.fileBizId === String(f.asset_biz_id ?? '') || failedSrc.has(m.relPath))
      : assetType === 'projectDoc'
        ? projectDocs.some((d) => basename(d.destRelPath) === basename(String(f.dest_rel_path ?? '')))
        : items.some(
          (i) => i.versionBizId === String(f.version_biz_id ?? '')
            || (Boolean(f.src_rel_path) && i.srcRelPath === String(f.src_rel_path)),
        )
    if (hit) continue
    extraSkipped.push({
      assetType,
      assetBizId: String(f.asset_biz_id ?? ''),
      mediaKind: (f.media_kind as ExportMediaKind | ExportOtherMediaType | null) ?? null,
      reason: mainI18n.t('mainExport.skipped.failedItemUnavailable'),
    })
  }
  if (items.length + otherMedia.length + projectDocs.length === 0) {
    throw new ExportError(
      'noFailedItems',
      mainI18n.t('mainExport.errors.failedItemsUnavailable'),
    )
  }

  const retryBytes = items.reduce((sum, i) => sum + Math.max(0, Number(i.size) || 0), 0)
    + otherMedia.reduce((sum, m) => sum + Math.max(0, Number(m.size) || 0), 0)
    + projectDocs.reduce((sum, d) => sum + Math.max(0, Number(d.size) || 0), 0)
  const plan: ExportPlan = {
    ...full,
    items,
    otherMedia,
    projectDocs,
    skipped: [...full.skipped, ...extraSkipped],
    totalBytes: retryBytes,
    stats: {
      ...full.stats,
      items: items.length + otherMedia.length + projectDocs.length,
      images: items.filter((i) => i.mediaKind === 'image').length,
      videos: items.filter((i) => i.mediaKind === 'video').length,
      assets: items.filter((i) => i.assetType !== 'shot').length,
      otherMedia: otherMedia.length,
      projectDocs: projectDocs.length,
      skipped: full.skipped.length + extraSkipped.length,
    },
  }

  return exportPackage(db, root, plan, dirname(String(row.target_dir)), {
    packageDir: String(row.target_dir),
    retryOfExportId: Number(row.id),
    ...(onProgress ? { onProgress } : {}),
  })
}

/**
 * 续跑中断的交付（U12-02 / UI-12 §11.5）：
 * 按记录里保存的配置重新规划，写回**同一交付目录**；
 * 目标已有同哈希文件跳过（reused），不同则加唯一后缀，绝不覆盖。
 * 原记录保持「已中断」，新记录用 `retry_of_export_id` 指向它（可追溯）。
 */
export function resumeExport(
  db: DatabaseSync,
  root: string,
  exportId: number,
  onProgress?: ExportProgressSink,
): Promise<ExportReport> {
  const id = Number(exportId)
  if (!Number.isFinite(id) || id <= 0) {
    throw new ExportError('badRecord', mainI18n.t('mainExport.errors.badRecordId'))
  }
  const row = db
    .prepare(`SELECT ${RECORD_COLUMNS} FROM doc_export WHERE id = ?`)
    .get(id) as unknown as ExportRow | undefined
  if (!row) {
    throw new ExportError('recordNotFound', mainI18n.t('mainExport.errors.recordNotFound', { exportId }))
  }
  if (row.status === 'done') {
    throw new ExportError('alreadyDone', mainI18n.t('mainExport.errors.alreadyDone'))
  }
  const cfg = rerunConfigOf(row)
  const plan = planExport(db, {
    root,
    scope: cfg.scope,
    ...(cfg.episodeBizId ? { episodeBizId: cfg.episodeBizId } : {}),
    shotBizIds: cfg.shotBizIds,
    selection: cfg.content,
    versionMode: cfg.versionMode,
    namingMode: cfg.namingMode,
    folderNames: cfg.folderNames,
    projectDocKinds: cfg.projectDocKinds,
    projectDocFormat: cfg.projectDocFormat,
    manualVersions: cfg.manualVersions,
    otherMediaIds: cfg.otherMediaIds,
    packageName: cfg.packageName,
    targetDir: cfg.targetDir,
  })
  if (plan.items.length + plan.otherMedia.length + plan.projectDocs.length === 0) {
    throw new ExportError(
      'noItems',
      mainI18n.t('mainExport.errors.noDeliverableAfterReplan'),
    )
  }
  return exportPackage(db, root, plan, cfg.targetDir, {
    packageDir: String(row.target_dir),
    retryOfExportId: Number(row.id),
    ...(onProgress ? { onProgress } : {}),
  })
}

/**
 * 启动 / 打开工程时把遗留的「排队中 / 复制中」记录标为已中断（U12-02）。
 *
 * 单实例锁保证同一时刻只有一个应用进程，所以新进程启动时还停在
 * queued / running 的记录必然是上次退出（关窗口 / 崩溃）留下的。
 * 本进程正在执行的记录（`activeExportIds`）跳过，避免复制途中被误标。
 */
export function recoverInterruptedExports(db: DatabaseSync): { count: number; ids: number[] } {
  const rows = db
    .prepare(`SELECT id, status FROM doc_export WHERE status IN ('queued','running') ORDER BY id`)
    .all() as { id?: number; status?: string }[]
  const stale = rows
    .map((r) => ({ id: Number(r.id), status: String(r.status ?? '') }))
    .filter((r) => Number.isFinite(r.id) && r.id > 0 && !activeExportIds.has(r.id))
  if (stale.length === 0) return { count: 0, ids: [] }
  const finishedAt = Date.now()
  withTransaction(db, {
    actor: 'system',
    note: mainI18n.t('mainExport.notes.recoverTransaction'),
  }, (tx) => {
    const stmt = db.prepare(
      `UPDATE doc_export SET status = 'interrupted', finished_at = ? WHERE id = ? AND status IN ('queued','running')`,
    )
    for (const r of stale) {
      stmt.run(finishedAt, r.id)
      tx.record({
        op: 'export-interrupted',
        entity: 'doc_export',
        entityId: r.id,
        before: { status: r.status },
        after: { status: 'interrupted' },
        note: mainI18n.t('mainExport.notes.recoverRecord'),
      })
    }
  })
  return { count: stale.length, ids: stale.map((r) => r.id) }
}


interface ExportRow {
  id: number
  biz_id: string
  package_name: string | null
  scope: string
  content: string
  version_mode: string
  naming_mode: string | null
  folder_names: string | null
  doc_kinds: string | null
  doc_format: string | null
  target_dir: string
  status: string
  total: number
  succeeded: number
  failed: number
  skipped: number | null
  manifest_path: string | null
  created_at: number
  finished_at: number | null
  episode_biz_id: string | null
  shot_biz_ids: string | null
  manual_versions: string | null
  other_media_ids: string | null
  total_bytes: number | null
  retry_of_export_id: number | null
}

function namingModeOfRecord(raw: string | null | undefined): ExportNamingMode {
  return raw === 'original' ? 'original' : 'unified'
}

/** 老记录没存文件夹名称 → 默认名称；坏 JSON 也回落默认，不让再次交付直接失败 */
function folderNamesOfRecord(raw: string | null): ExportFolderNames {
  if (!raw) return { ...DEFAULT_EXPORT_FOLDER_NAMES }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_EXPORT_FOLDER_NAMES }
    }
    return normalizeFolderNames(parsed as Partial<ExportFolderNames>)
  } catch {
    return { ...DEFAULT_EXPORT_FOLDER_NAMES }
  }
}

function docKindsOfRecord(raw: string | null): ExportProjectDocKind[] {
  if (!raw) return normalizeDocKinds(undefined)
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return normalizeDocKinds(undefined)
    return normalizeDocKinds(parsed.map((v) => String(v)) as ExportProjectDocKind[])
  } catch {
    return normalizeDocKinds(undefined)
  }
}

function docFormatOfRecord(raw: string | null): ExportProjectDocFormat {
  return normalizeDocFormat((raw ?? undefined) as ExportProjectDocFormat | undefined)
}

function recordOf(r: ExportRow): ExportRecordRow {
  return {
    id: Number(r.id),
    bizId: String(r.biz_id),
    packageName: String(r.package_name ?? r.biz_id),
    scope: r.scope as ExportScope,
    content: contentFromJson(String(r.content ?? '')),
    versionMode: r.version_mode as ExportVersionMode,
    namingMode: namingModeOfRecord(r.naming_mode),
    targetDir: String(r.target_dir),
    status: r.status as ExportStatus,
    total: Number(r.total),
    succeeded: Number(r.succeeded),
    failed: Number(r.failed),
    skipped: Number(r.skipped ?? 0),
    totalBytes: Number(r.total_bytes ?? 0),
    manifestPath: r.manifest_path === null ? null : String(r.manifest_path),
    createdAt: Number(r.created_at),
    finishedAt: r.finished_at === null ? null : Number(r.finished_at),
  }
}

/** 再次交付 / 续跑要还原的配置（老记录缺字段时按空值 / 默认兜底） */
function rerunConfigOf(row: ExportRow): ExportRerunConfig {
  return {
    scope: row.scope as ExportScope,
    episodeBizId: row.episode_biz_id === null ? null : String(row.episode_biz_id),
    shotBizIds: parseStringList(row.shot_biz_ids),
    content: contentFromJson(String(row.content ?? '')),
    versionMode: row.version_mode === 'manual' ? 'manual' : 'default',
    namingMode: namingModeOfRecord(row.naming_mode),
    folderNames: folderNamesOfRecord(row.folder_names),
    projectDocKinds: docKindsOfRecord(row.doc_kinds),
    projectDocFormat: docFormatOfRecord(row.doc_format),
    manualVersions: parseStringList(row.manual_versions),
    otherMediaIds: parseStringList(row.other_media_ids),
    packageName: String(row.package_name ?? row.biz_id),
    targetDir: dirname(String(row.target_dir)),
  }
}

const RECORD_COLUMNS = `id, biz_id, package_name, scope, content, version_mode, naming_mode,
                        folder_names, doc_kinds, doc_format, target_dir,
                        status, total, succeeded, failed, skipped, total_bytes, manifest_path,
                        created_at, finished_at,
                        episode_biz_id, shot_biz_ids, manual_versions, other_media_ids,
                        retry_of_export_id`

/** 交付记录（新→旧） */
export function listDeliveryRecords(db: DatabaseSync): ExportRecordRow[] {
  const rows = db
    .prepare(`SELECT ${RECORD_COLUMNS} FROM doc_export ORDER BY created_at DESC, id DESC`)
    .all() as unknown as ExportRow[]
  return rows.map(recordOf)
}

/** 一条交付记录的明细：版本快照 + 失败原因 */
export function deliveryRecordDetail(db: DatabaseSync, exportId: number): ExportRecordDetail {
  const id = Number(exportId)
  if (!Number.isFinite(id) || id <= 0) {
    throw new ExportError('badRecord', mainI18n.t('mainExport.errors.badRecordId'))
  }
  const row = db
    .prepare(`SELECT ${RECORD_COLUMNS} FROM doc_export WHERE id = ?`)
    .get(id) as unknown as ExportRow | undefined
  if (!row) {
    throw new ExportError('recordNotFound', mainI18n.t('mainExport.errors.recordNotFound', { exportId }))
  }

  const items = db
    .prepare(
      `SELECT asset_type, asset_biz_id, media_kind, version_biz_id, src_file_name,
              content_hash, src_rel_path, dest_rel_path, status, reason
       FROM doc_export_item WHERE export_id = ? ORDER BY id`,
    )
    .all(id) as unknown as {
    asset_type: string | null
    asset_biz_id: string | null
    media_kind: string | null
    version_biz_id: string | null
    src_file_name: string | null
    content_hash: string | null
    src_rel_path: string | null
    dest_rel_path: string | null
    status: string
    reason: string | null
  }[]

  const mapped: ExportRecordItem[] = items.map((r) => ({
    assetType: (r.asset_type as ExportItemKind | null) ?? 'shot',
    assetBizId: String(r.asset_biz_id ?? ''),
    mediaKind: (r.media_kind as ExportRecordItem['mediaKind']) ?? null,
    versionBizId: r.version_biz_id === null ? null : String(r.version_biz_id),
    srcFileName: r.src_file_name === null ? null : String(r.src_file_name),
    contentHash: r.content_hash === null ? null : String(r.content_hash),
    srcRelPath: r.src_rel_path === null ? null : String(r.src_rel_path),
    destRelPath: r.dest_rel_path === null ? null : String(r.dest_rel_path),
    status: r.status as ExportRecordItem['status'],
    reason: r.reason === null ? null : String(r.reason),
  }))

  // 再次交付：只还原配置，不直接导出；父目录 = 记录里实际包目录的上一级
  const rerun: ExportRerunConfig = rerunConfigOf(row)

  return { record: recordOf(row), items: mapped, rerun }
}

// ---------- 中间列表（只读） ----------

/**
 * 交付中心中间列表：全部镜头版本 + 资产参考图 + 其他媒体候选（不筛导出范围）。
 * 只读：不改默认、不写交付记录；导出范围与内容仍由 `planExport` 决定。
 */
export function listMaterials(
  db: DatabaseSync,
  root: string,
  namingMode: ExportNamingMode = 'unified',
  folderNames: Partial<ExportFolderNames> | undefined = undefined,
): ExportMaterials {
  const folders = normalizeFolderNames(folderNames)
  const shots = readScopeShots(db, {
    root,
    scope: 'project',
    selection: normalizeContent({ image: true, video: true, assets: true, otherMedia: true, projectDocs: true }),
    versionMode: 'default',
  })
  const built = buildGroups(db, root, shots, ['image', 'video'], true, null)
  const episodeNumbers = readEpisodeNumbers(db)
  const episodeTitles = readEpisodeTitles(db)

  const episodeMap = new Map<string, ExportMaterialEpisode>()
  for (const s of shots) {
    const cur = episodeMap.get(s.episodeBizId) ?? {
      episodeBizId: s.episodeBizId,
      episodeNumber: episodeNumberOf(s.episodeBizId, episodeNumbers),
      title: episodeTitles.get(s.episodeBizId) ?? null,
      shotCount: 0,
      itemCount: 0,
    }
    cur.shotCount += 1
    episodeMap.set(s.episodeBizId, cur)
  }
  for (const item of built.rows) {
    if (item.assetType !== 'shot') continue
    const cur = episodeMap.get(item.episodeBizId)
    if (cur) cur.itemCount += 1
  }

  const rows = built.rows.map((row) => ({
    ...row,
    destRelPath: plannedDestinationOf(row, namingMode, folders).destRelPath,
  }))
  const otherMedia = readOtherMediaCandidates(db, root)
  return {
    projectName: readProjectName(db),
    defaultPackageName: defaultPackageName(db, new Date()),
    episodes: [...episodeMap.values()].sort(
      (a, b) => a.episodeNumber - b.episodeNumber || a.episodeBizId.localeCompare(b.episodeBizId),
    ),
    assets: built.assets,
    otherMedia,
    items: rows,
    counts: {
      all: rows.length,
      images: rows.filter((i) => i.mediaKind === 'image').length,
      videos: rows.filter((i) => i.mediaKind === 'video').length,
      adopted: rows.filter((i) => i.reviewStatus === 'adopted').length,
      defaultVersions: rows.filter((i) => i.isDefault).length,
      pending: rows.filter((i) => isPendingReview(i.mediaKind, i.reviewStatus)).length,
      assets: rows.filter((i) => i.assetType !== 'shot').length,
      otherMedia: otherMedia.length,
    },
  }
}
