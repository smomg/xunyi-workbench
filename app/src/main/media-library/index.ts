/**
 * UI-11 素材库 —— 跨项目聚合物理媒体文件、查引用、做文件级操作（领域层）。
 *
 * 边界（R-007 / R-014 / R-016 / R-034 / R-035）：
 *   · 只管**文件**：登记、路径、大小、哈希、存在状态、引用关系；
 *   · 不碰业务审核：不改 review_status、不改 is_default、不改镜头采用图；
 *   · 逻辑删除（lifecycle=deleted / hidden）与物理删除分开：物理删除必须无任何引用；
 *   · 列表 / 详情**只读打开**各项目库（不迁移、不写、不建空库）；
 *   · 写操作只改 `doc_media_file` 的 lifecycle / rel_path / status，并写 change_log。
 *
 * 引用口径：`doc_media_version`（未删除的版本）+ `doc_media_usage`
 * （asset / shot / job / result） + `doc_export_item`（交付）。
 * 候选版本本身也算“被资产/镜头引用”——库里还挂着一个版本，物理删文件会把它弄坏。
 */

import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import type {
  MediaFileStatus,
  MediaLibraryBatchTrashItem,
  MediaLibraryBatchTrashResult,
  MediaLibraryBizStatus,
  MediaLibraryDetail,
  MediaLibraryExportGroup,
  MediaLibraryExportResult,
  MediaLibraryImportCheckItem,
  MediaLibraryImportCheckResult,
  MediaLibraryImportResult,
  MediaLibraryListResult,
  MediaLibraryLocateResult,
  MediaLibraryMutationResult,
  MediaLibraryQuery,
  MediaLibraryRef,
  MediaLibraryRow,
  MediaLibrarySort,
  MediaLibrarySourceKind,
  MediaLibraryStats,
  MediaLibraryType,
  MediaLifecycle,
} from '../../shared/ipc-contract.ts'
import {
  JOB_STATUS_LABEL,
  MEDIA_VERSION_REVIEW_STATUS_LABEL,
  type JobStatus,
  type MediaVersionReviewStatus,
} from '../../shared/status.ts'
import { abs, FILES } from '../project/layout.ts'
import { imageSizeFromFile } from '../project/media.ts'
import { closeQuietly, openDb } from '../db/connection.ts'
import { withTransaction } from '../db/change-log.ts'
import { allocateReadableId } from '../domain/readable-id.ts'
import { sha256File } from '../project/hash.ts'
import { listProjects } from '../registry/store.ts'
import mainI18n from '../i18n.ts'

/** 素材库的稳定错误类型：code 一起送回界面 */
export class MediaLibraryError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'MediaLibraryError'
    this.code = code
  }
}

interface ProjectRef {
  path: string
  name: string
}

interface RawFileRow {
  biz_id: string
  rel_path: string
  file_name: string
  display_name?: string | null
  mime: string
  size: number
  sha256: string
  source_type: string
  lifecycle: string
  status: string
  width?: number | null
  height?: number | null
  duration_sec?: number | null
  created_at: number
}

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 500

// ---------- 路径与项目 ----------

function projectKey(path: string): string {
  const p = resolve(String(path ?? ''))
  return process.platform === 'win32' ? p.toLowerCase() : p
}

function projectNameOf(path: string, registered: ProjectRef[]): string {
  const hit = registered.find((p) => projectKey(p.path) === projectKey(path))
  return hit?.name?.trim() || basename(path) || path
}

function projectsOf(query: MediaLibraryQuery): { projects: ProjectRef[]; registered: ProjectRef[] } {
  const registered = listProjects().map((p) => ({ path: p.path, name: p.name }))
  const wanted = String(query.projectPath ?? '').trim()
  if (!wanted) return { projects: registered, registered }
  const hit = registered.find((p) => projectKey(p.path) === projectKey(wanted))
  return {
    projects: [{ path: hit?.path ?? wanted, name: hit?.name ?? projectNameOf(wanted, registered) }],
    registered,
  }
}

/** 只读打开项目库：不迁移、不建库、不写任何东西 */
function openProjectReadOnly(path: string): DatabaseSync | null {
  try {
    if (!path || !existsSync(path) || !statSync(path).isDirectory()) return null
    const dbPath = join(path, FILES.db)
    if (!existsSync(dbPath)) return null
    const db = new DatabaseSync(dbPath, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 5000')
    return db
  } catch {
    return null
  }
}

function hasTable(db: DatabaseSync, name: string): boolean {
  try {
    const row = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
      .get(name) as { name?: string } | undefined
    return row?.name === name
  } catch {
    return false
  }
}

function columnsOf(db: DatabaseSync, table: string): Set<string> {
  try {
    const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name?: string }[]
    return new Set(rows.map((r) => String(r.name ?? '')))
  } catch {
    return new Set()
  }
}

/**
 * doc_media_file 的 SELECT：缺列时用常量兜底，老工程库也能只读打开。
 * display_name 是迁移 39 才有的列；width/height/duration 是迁移 34。
 */
function mediaFileSelectSql(db: DatabaseSync, tail = ''): string {
  const cols = columnsOf(db, 'doc_media_file')
  const col = (name: string, fallback = 'NULL'): string =>
    cols.has(name) ? name : `${fallback} AS ${name}`
  return `SELECT biz_id, rel_path, file_name, ${col('display_name')},
                 mime, size, sha256, source_type,
                 ${col('lifecycle', "'active'")}, ${col('status', "'ok'")},
                 ${col('width')}, ${col('height')}, ${col('duration_sec')},
                 created_at
          FROM doc_media_file ${tail}`
}

/** 缺表 / 老库缺列时不让整个列表失败：这类信息当作空 */
function rowsOf<T>(fn: () => T[]): T[] {
  try {
    return fn()
  } catch {
    return []
  }
}

/** 相对路径安全校验（rel_path 只是别名，也绝不允许多级跳出工程） */
function safeRel(relPath: string): string {
  const clean = String(relPath ?? '').replace(/\\/g, '/').trim()
  if (!clean) throw new MediaLibraryError('badPath', mainI18n.t('mainMediaLibrary.errors.emptyRelPath'))
  if (clean.includes('..')) {
    throw new MediaLibraryError('badPath', mainI18n.t('mainMediaLibrary.errors.pathEscapesProject', { path: relPath }))
  }
  if (clean.startsWith('/') || /^[A-Za-z]:/.test(clean)) {
    throw new MediaLibraryError('badPath', mainI18n.t('mainMediaLibrary.errors.absolutePathNotAllowed', { path: relPath }))
  }
  return clean
}

function toPosix(p: string): string {
  return p.replace(/\\/g, '/')
}

function insideProject(root: string, target: string): string | null {
  const rel = relative(resolve(root), resolve(target))
  if (!rel || isAbsolute(rel) || rel.startsWith('..')) return null
  return toPosix(rel)
}

/** 写操作：短连接（不占工程会话），事务里写完即关 */
function withWritableProject<T>(projectPath: string, fn: (db: DatabaseSync) => T): T {
  const root = String(projectPath ?? '').trim()
  if (!root) throw new MediaLibraryError('badPath', mainI18n.t('mainMediaLibrary.errors.projectPathEmpty'))
  const dbPath = join(root, FILES.db)
  if (!existsSync(dbPath)) {
    throw new MediaLibraryError(
      'projectUnavailable',
      mainI18n.t('mainMediaLibrary.errors.projectDbUnavailable', { path: dbPath }),
    )
  }
  const db = openDb(dbPath)
  try {
    return fn(db)
  } finally {
    closeQuietly(db)
  }
}

// ---------- 字段派生 ----------

function mediaTypeOf(mime: string): MediaLibraryType {
  const m = String(mime ?? '').toLowerCase()
  if (m.startsWith('image/')) return 'image'
  if (m.startsWith('video/')) return 'video'
  if (m.startsWith('audio/')) return 'audio'
  return 'other'
}

/** 文件状态按磁盘现状：不存在 = 文件缺失；其余沿用登记状态 */
function statusOf(absPath: string, dbStatus: string): MediaFileStatus {
  let exists = false
  try {
    exists = statSync(absPath).isFile()
  } catch {
    exists = false
  }
  if (!exists) return 'file_missing'
  return dbStatus === 'file_invalid' ? 'file_invalid' : 'ok'
}

function lifecycleOf(v: string): MediaLifecycle {
  return v === 'hidden' || v === 'deleted' ? v : 'active'
}

function sourceOf(v: string): string {
  return v === 'generated' ? 'generated' : v === 'imported' ? 'imported' : String(v ?? '')
}

interface SourceVersionInfo {
  assetType: string
  mediaKind: string
}

/**
 * 来源细分（U11-03 / UI-11 §8.7）：全部从**已有登记数据**派生，不新增存储列、不猜。
 *
 * 优先级：
 *   1. 登记值缺失 → unknown；其他文件（txt / md / json）→ other；
 *   2. 有一次 image_edit 任务结果 → 局部优化（image_edit）；
 *   3. 已落成镜头视频版本 → 视频生成结果；已落成镜头图 → 镜头图片；
 *      已落成资产参考图版本 → 资产图片；
 *   4. 生成但未落成业务版本：按任务 kind 分 AI 视频生成 / AI 图片生成；
 *      归因不到任务类型时只报「生成」；5. 其余导入 → 外部导入。
 */
function sourceKindOf(
  rawMime: string,
  rawSourceType: string,
  version: SourceVersionInfo | undefined,
  jobKinds: Set<string> | undefined,
): MediaLibrarySourceKind {
  const sourceType = sourceOf(rawSourceType)
  if (!sourceType) return 'unknown'
  if (mediaTypeOf(rawMime) === 'other') return 'other'
  if (jobKinds?.has('image_edit')) return 'image_edit'
  if (version) {
    if (version.assetType === 'shot' && version.mediaKind === 'video') return 'video_result'
    if (version.assetType === 'shot') return 'shot_image'
    if (
      version.assetType === 'character'
      || version.assetType === 'scene'
      || version.assetType === 'prop'
    ) return 'asset_image'
  }
  if (sourceType === 'generated') {
    if (jobKinds?.has('video')) return 'video_generated'
    if (jobKinds?.has('image')) return 'image_generated'
    return 'generated'
  }
  return 'imported'
}

/** 每个文件以哪条未删除媒体版本进入业务（第一条；来源细分只认「归属对象」） */
function sourceVersionsOf(db: DatabaseSync): Map<string, SourceVersionInfo> {
  const out = new Map<string, SourceVersionInfo>()
  for (const r of rowsOf(() =>
    db
      .prepare(
        `SELECT media_file_biz_id AS fid, asset_type AS atype, media_kind AS mkind
         FROM doc_media_version
         WHERE deleted_at IS NULL
         ORDER BY id`,
      )
      .all() as { fid?: string; atype?: string; mkind?: string }[],
  )) {
    const fid = String(r.fid ?? '')
    if (!fid || out.has(fid)) continue
    out.set(fid, { assetType: String(r.atype ?? ''), mediaKind: String(r.mkind ?? '') })
  }
  return out
}

/** 每个文件的生成任务类型集合（image / video / image_edit）；结果行可多条 */
function sourceJobKindsOf(db: DatabaseSync): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  for (const r of rowsOf(() =>
    db
      .prepare(
        `SELECT r.media_file_biz_id AS fid, j.kind AS kind
         FROM doc_job_result r
         JOIN doc_job j ON j.id = r.job_id
         WHERE r.media_file_biz_id IS NOT NULL AND r.media_file_biz_id <> ''`,
      )
      .all() as { fid?: string; kind?: string }[],
  )) {
    const fid = String(r.fid ?? '')
    const kind = String(r.kind ?? '')
    if (!fid || !kind) continue
    const set = out.get(fid)
    if (set) set.add(kind)
    else out.set(fid, new Set([kind]))
  }
  return out
}

function nullableNumber(v: unknown): number | null {
  if (v === null || v === undefined) return null
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** 显示名称：改过名用 display_name，没改过回退到原始文件名（UI-11 §14） */
function displayNameOf(file: RawFileRow): string {
  return String(file.display_name ?? '').trim() || String(file.file_name ?? '')
}

function mapRow(
  project: ProjectRef,
  file: RawFileRow,
  refCount: number,
  bizStatus: MediaLibraryBizStatus,
  sourceKind: MediaLibrarySourceKind,
): MediaLibraryRow {
  const relPath = String(file.rel_path ?? '')
  return {
    projectPath: project.path,
    projectName: project.name,
    bizId: String(file.biz_id ?? ''),
    fileName: String(file.file_name ?? ''),
    displayName: displayNameOf(file),
    storageName: basename(relPath.replace(/\\/g, '/')),
    relPath,
    mime: String(file.mime ?? ''),
    mediaType: mediaTypeOf(String(file.mime ?? '')),
    size: Number(file.size ?? 0),
    width: nullableNumber(file.width),
    height: nullableNumber(file.height),
    durationSec: nullableNumber(file.duration_sec),
    sourceType: sourceOf(String(file.source_type ?? '')),
    sourceKind,
    bizStatus,
    lifecycle: lifecycleOf(String(file.lifecycle ?? 'active')),
    status: statusOf(abs(project.path, safeRel(relPath)), String(file.status ?? 'ok')),
    createdAt: Number(file.created_at ?? 0),
    refCount,
  }
}

// ---------- 引用计数（列表用） ----------

function addKey(map: Map<string, Set<string>>, fileId: string, key: string): void {
  if (!fileId || !key) return
  const set = map.get(fileId)
  if (set) set.add(key)
  else map.set(fileId, new Set([key]))
}

function refCountsOf(db: DatabaseSync): Map<string, number> {
  const sets = new Map<string, Set<string>>()

  for (const r of rowsOf(() =>
    db
      .prepare(
        `SELECT media_file_biz_id AS fid, asset_type AS atype, asset_biz_id AS aid
         FROM doc_media_version WHERE deleted_at IS NULL`,
      )
      .all() as { fid?: string; atype?: string; aid?: string }[],
  )) {
    const fid = String(r.fid ?? '')
    const atype = String(r.atype ?? '')
    const aid = String(r.aid ?? '')
    addKey(sets, fid, atype === 'shot' ? `shot:${aid}` : `asset:${aid}`)
  }

  for (const r of rowsOf(() =>
    db
      .prepare(
        `SELECT v.media_file_biz_id AS fid, u.target_type AS tt, u.target_biz_id AS tid,
                COALESCE(j.biz_id, rj.biz_id) AS jbiz
         FROM doc_media_usage u
         JOIN doc_media_version v ON v.biz_id = u.media_version_biz_id
         LEFT JOIN doc_job j ON u.target_type = 'job' AND j.biz_id = u.target_biz_id
         LEFT JOIN doc_job_result r ON u.target_type = 'result' AND r.biz_id = u.target_biz_id
         LEFT JOIN doc_job rj ON rj.id = r.job_id
         WHERE v.deleted_at IS NULL`,
      )
      .all() as { fid?: string; tt?: string; tid?: string; jbiz?: string | null }[],
  )) {
    const fid = String(r.fid ?? '')
    const tt = String(r.tt ?? '')
    const tid = String(r.tid ?? '')
    if (tt === 'asset' || tt === 'shot') addKey(sets, fid, `${tt}:${tid}`)
    else if (tt === 'job' || tt === 'result') addKey(sets, fid, `job:${String(r.jbiz ?? '') || tid}`)
  }

  for (const r of rowsOf(() =>
    db
      .prepare(
        `SELECT DISTINCT v.media_file_biz_id AS fid, e.biz_id AS eid
         FROM doc_export_item i
         JOIN doc_export e ON e.id = i.export_id
         JOIN doc_media_version v ON v.biz_id = i.version_biz_id`,
      )
      .all() as { fid?: string; eid?: string }[],
  )) {
    addKey(sets, String(r.fid ?? ''), `delivery:${String(r.eid ?? '')}`)
  }

  const out = new Map<string, number>()
  for (const [fid, keys] of sets) out.set(fid, keys.size)
  return out
}

/**
 * 业务关系状态（UI-11 §4.2 / §8.5）：按未删除的媒体版本判定。
 * 有 adopted → 已采用；有版本但不 adopted → 候选；没有版本 → 未关联。
 * 只读派生，不改任何业务关系。
 */
function bizStatusesOf(db: DatabaseSync): Map<string, MediaLibraryBizStatus> {
  const out = new Map<string, MediaLibraryBizStatus>()
  for (const r of rowsOf(() =>
    db
      .prepare(
        `SELECT media_file_biz_id AS fid,
                SUM(CASE WHEN review_status = 'adopted' THEN 1 ELSE 0 END) AS adopted,
                COUNT(*) AS n
         FROM doc_media_version
         WHERE deleted_at IS NULL
         GROUP BY media_file_biz_id`,
      )
      .all() as { fid?: string; adopted?: number; n?: number }[],
  )) {
    const fid = String(r.fid ?? '')
    if (!fid) continue
    out.set(fid, Number(r.adopted ?? 0) > 0 ? 'adopted' : 'candidate')
  }
  return out
}

// ---------- 引用列表（详情用） ----------

interface ShotName {
  label: string
  episodeBizId: string
}

interface NameMaps {
  assets: Map<string, string>
  shots: Map<string, ShotName>
  jobs: Map<string, { label: string; status: string }>
  deliveries: Map<string, { label: string; status: string }>
}

function labelOfJobKind(kind: string): string {
  return kind === 'video'
    ? mainI18n.t('mainMediaLibrary.jobKind.video')
    : kind === 'image'
      ? mainI18n.t('mainMediaLibrary.jobKind.image')
      : mainI18n.t('mainMediaLibrary.jobKind.other')
}

function jobStatusLabel(status: string): string {
  const key = `mainMediaLibrary.jobStatus.${status}`
  if (mainI18n.exists(key)) return mainI18n.t(key as never) as string
  return JOB_STATUS_LABEL[status as JobStatus] ?? status
}

function loadNameMaps(db: DatabaseSync): NameMaps {
  const assets = new Map<string, string>()
  for (const table of ['doc_character', 'doc_scene', 'doc_prop']) {
    const type = table === 'doc_character' ? 'character' : table === 'doc_scene' ? 'scene' : 'prop'
    for (const r of rowsOf(() =>
      db.prepare(`SELECT biz_id, name FROM ${table}`).all() as { biz_id?: string; name?: string }[],
    )) {
      assets.set(`${type}:${String(r.biz_id ?? '')}`, String(r.name ?? ''))
    }
  }

  const episodeNumbers = new Map<string, number>()
  for (const r of rowsOf(() =>
    db.prepare(`SELECT biz_id, episode_number FROM doc_episode`).all() as {
      biz_id?: string
      episode_number?: number
    }[],
  )) {
    episodeNumbers.set(String(r.biz_id ?? ''), Number(r.episode_number ?? 0))
  }
  const shots = new Map<string, ShotName>()
  for (const r of rowsOf(() =>
    db.prepare(`SELECT biz_id, shot_number, episode_biz_id FROM doc_shot`).all() as {
      biz_id?: string
      shot_number?: number
      episode_biz_id?: string
    }[],
  )) {
    const episodeBizId = String(r.episode_biz_id ?? '')
    const n = episodeNumbers.get(episodeBizId)
    const ep = n !== undefined && Number.isFinite(n) && n > 0
      ? `EP${String(n).padStart(2, '0')}`
      : 'EP'
    const no = Number(r.shot_number ?? 0)
    shots.set(String(r.biz_id ?? ''), {
      label: `${ep} / S${String(no).padStart(3, '0')}`,
      episodeBizId,
    })
  }

  const jobs = new Map<string, { label: string; status: string }>()
  for (const r of rowsOf(() =>
    db.prepare(`SELECT biz_id, kind, status FROM doc_job`).all() as {
      biz_id?: string
      kind?: string
      status?: string
    }[],
  )) {
    const status = String(r.status ?? '')
    jobs.set(String(r.biz_id ?? ''), {
      label: labelOfJobKind(String(r.kind ?? '')),
      status: jobStatusLabel(status),
    })
  }

  const deliveries = new Map<string, { label: string; status: string }>()
  for (const r of rowsOf(() =>
    db.prepare(`SELECT biz_id, target_dir, status FROM doc_export`).all() as {
      biz_id?: string
      target_dir?: string
      status?: string
    }[],
  )) {
    const bizId = String(r.biz_id ?? '')
    const dir = String(r.target_dir ?? '').replace(/[\\/]+$/, '')
    deliveries.set(bizId, {
      label: dir ? basename(dir) : mainI18n.t('mainMediaLibrary.deliveryLabel', { id: bizId }),
      status: String(r.status ?? ''),
    })
  }

  return { assets, shots, jobs, deliveries }
}

function reviewLabel(status: string): string {
  const key = `mainMediaLibrary.reviewStatus.${status}`
  if (mainI18n.exists(key)) return mainI18n.t(key as never) as string
  return MEDIA_VERSION_REVIEW_STATUS_LABEL[status as MediaVersionReviewStatus] ?? status
}

export function buildReferences(db: DatabaseSync, fileBizId: string): MediaLibraryRef[] {
  const maps = loadNameMaps(db)
  const refs = new Map<string, MediaLibraryRef>()

  const versions = rowsOf(() =>
    db
      .prepare(
        `SELECT asset_type AS atype, asset_biz_id AS aid, review_status AS review
         FROM doc_media_version
         WHERE media_file_biz_id = ? AND deleted_at IS NULL`,
      )
      .all(fileBizId) as { atype?: string; aid?: string; review?: string }[],
  )

  for (const v of versions) {
    const atype = String(v.atype ?? '')
    const aid = String(v.aid ?? '')
    const status = reviewLabel(String(v.review ?? ''))
    if (atype === 'shot') {
      const shot = maps.shots.get(aid)
      const key = `shot:${aid}`
      if (!refs.has(key)) {
        refs.set(key, {
          kind: 'shot',
          bizId: aid,
          name: shot?.label ?? aid,
          episodeBizId: shot?.episodeBizId,
          status,
        })
      }
    } else {
      const key = `asset:${aid}`
      if (!refs.has(key)) {
        refs.set(key, {
          kind: 'asset',
          bizId: aid,
          name: maps.assets.get(`${atype}:${aid}`) ?? aid,
          assetType: atype as MediaLibraryRef['assetType'],
          status,
        })
      }
    }
  }

  for (const u of rowsOf(() =>
    db
      .prepare(
        `SELECT u.target_type AS tt, u.target_biz_id AS tid,
                COALESCE(j.biz_id, rj.biz_id) AS jbiz,
                COALESCE(j.kind, rj.kind) AS jkind,
                COALESCE(j.status, rj.status) AS jstatus
         FROM doc_media_usage u
         JOIN doc_media_version v ON v.biz_id = u.media_version_biz_id
         LEFT JOIN doc_job j ON u.target_type = 'job' AND j.biz_id = u.target_biz_id
         LEFT JOIN doc_job_result r ON u.target_type = 'result' AND r.biz_id = u.target_biz_id
         LEFT JOIN doc_job rj ON rj.id = r.job_id
         WHERE v.media_file_biz_id = ? AND v.deleted_at IS NULL`,
      )
      .all(fileBizId) as {
        tt?: string
        tid?: string
        jbiz?: string | null
        jkind?: string | null
        jstatus?: string | null
      }[],
  )) {
    const tt = String(u.tt ?? '')
    if (tt === 'asset' || tt === 'shot') continue // 版本列表已经覆盖这条
    const jobBizId = String(u.jbiz ?? '') || String(u.tid ?? '')
    const key = `job:${jobBizId}`
    if (!refs.has(key)) {
      const known = maps.jobs.get(jobBizId)
      const status = String(u.jstatus ?? '')
      refs.set(key, {
        kind: 'job',
        bizId: jobBizId,
        name: known?.label ?? labelOfJobKind(String(u.jkind ?? '')),
        status: known?.status ?? jobStatusLabel(status),
      })
    }
  }

  for (const e of rowsOf(() =>
    db
      .prepare(
        `SELECT DISTINCT e.biz_id AS eid, e.target_dir AS dir, e.status AS status
         FROM doc_export_item i
         JOIN doc_export e ON e.id = i.export_id
         JOIN doc_media_version v ON v.biz_id = i.version_biz_id
         WHERE v.media_file_biz_id = ?`,
      )
      .all(fileBizId) as { eid?: string; dir?: string; status?: string }[],
  )) {
    const eid = String(e.eid ?? '')
    const key = `delivery:${eid}`
    if (!refs.has(key)) {
      const known = maps.deliveries.get(eid)
      refs.set(key, {
        kind: 'delivery',
        bizId: eid,
        name: known?.label ?? eid,
        status: known?.status ?? String(e.status ?? ''),
      })
    }
  }

  const order: Record<MediaLibraryRef['kind'], number> = { asset: 0, shot: 1, job: 2, delivery: 3 }
  return [...refs.values()].sort((a, b) => {
    const d = order[a.kind] - order[b.kind]
    if (d !== 0) return d
    return a.name.localeCompare(b.name, 'zh-CN') || a.bizId.localeCompare(b.bizId)
  })
}

// ---------- 列表 ----------

function matchesKeyword(row: MediaLibraryRow, keyword: string): boolean {
  if (!keyword) return true
  const k = keyword.toLowerCase()
  return (
    row.displayName.toLowerCase().includes(k) ||
    row.fileName.toLowerCase().includes(k) ||
    row.storageName.toLowerCase().includes(k) ||
    row.bizId.toLowerCase().includes(k) ||
    row.projectName.toLowerCase().includes(k)
  )
}

interface ScanOptions {
  /** 左侧分类统计要按当前筛选算数量，但不把「类型 / 状态」算进去 */
  ignoreType?: boolean
  ignoreStatus?: boolean
  ignoreBizStatus?: boolean
}

function scanRows(query: MediaLibraryQuery = {}, opts: ScanOptions = {}): MediaLibraryRow[] {
  const { projects } = projectsOf(query)
  const keyword = String(query.keyword ?? '').trim()
  const createdAfter = Number(query.createdAfter ?? 0) || 0
  const rows: MediaLibraryRow[] = []

  for (const project of projects) {
    const db = openProjectReadOnly(project.path)
    if (!db) continue
    try {
      if (!hasTable(db, 'doc_media_file')) continue
      const files = db.prepare(mediaFileSelectSql(db)).all() as unknown as RawFileRow[]
      const counts = refCountsOf(db)
      const bizStatuses = bizStatusesOf(db)
      const sourceVersions = sourceVersionsOf(db)
      const sourceJobKinds = sourceJobKindsOf(db)
      for (const raw of files) {
        if (query.lifecycle && lifecycleOf(String(raw.lifecycle ?? 'active')) !== query.lifecycle) continue
        if (
          query.sourceType &&
          sourceOf(String(raw.source_type ?? '')) !== query.sourceType
        ) continue
        if (createdAfter > 0 && Number(raw.created_at ?? 0) < createdAfter) continue
        const bizId = String(raw.biz_id ?? '')
        const sourceKind = sourceKindOf(
          String(raw.mime ?? ''),
          String(raw.source_type ?? ''),
          sourceVersions.get(bizId),
          sourceJobKinds.get(bizId),
        )
        if (query.sourceKind && sourceKind !== query.sourceKind) continue
        let row: MediaLibraryRow
        try {
          row = mapRow(
            project, raw, counts.get(bizId) ?? 0, bizStatuses.get(bizId) ?? 'unlinked', sourceKind,
          )
        } catch {
          continue // 坏路径不阻塞整个列表
        }
        if (!opts.ignoreType && query.type && row.mediaType !== query.type) continue
        if (!opts.ignoreStatus && query.status && row.status !== query.status) continue
        if (!opts.ignoreBizStatus && query.bizStatus && row.bizStatus !== query.bizStatus) continue
        if (!matchesKeyword(row, keyword)) continue
        rows.push(row)
      }
    } finally {
      closeQuietly(db)
    }
  }
  return rows
}

function sortRows(rows: MediaLibraryRow[], sort: MediaLibrarySort | undefined): void {
  const tie = (a: MediaLibraryRow, b: MediaLibraryRow): number =>
    a.projectPath.localeCompare(b.projectPath) || a.bizId.localeCompare(b.bizId)
  const byAdded = (a: MediaLibraryRow, b: MediaLibraryRow): number =>
    a.createdAt - b.createdAt || tie(a, b)
  rows.sort((a, b) => {
    switch (sort) {
      case 'added_asc':
        return byAdded(a, b)
      case 'name_asc':
        return a.displayName.localeCompare(b.displayName, 'zh-CN') || byAdded(a, b)
      case 'name_desc':
        return b.displayName.localeCompare(a.displayName, 'zh-CN') || byAdded(a, b)
      case 'size_desc':
        return b.size - a.size || byAdded(a, b)
      case 'size_asc':
        return a.size - b.size || byAdded(a, b)
      case 'added_desc':
      default:
        return -byAdded(a, b)
    }
  })
}

export function listMediaLibrary(query: MediaLibraryQuery = {}): MediaLibraryListResult {
  const rows = scanRows(query)
  sortRows(rows, query.sort)

  const total = rows.length
  const limit = Math.max(1, Math.min(MAX_LIMIT, Number(query.limit ?? DEFAULT_LIMIT) || DEFAULT_LIMIT))
  const offset = Math.max(0, Number(query.offset ?? 0) || 0)
  return { rows: rows.slice(offset, offset + limit), total }
}

/**
 * 左侧分类真实数量（UI-11 §7.3）：来自数据库实际统计，不显示模拟数字。
 * 按项目范围 / 搜索 / 来源 / 时间算；不把类型和状态算进去（否则点分类后数量会归零）。
 */
export function statsMediaLibrary(query: MediaLibraryQuery = {}): MediaLibraryStats {
  const base: MediaLibraryQuery = { ...query, type: undefined, status: undefined, bizStatus: undefined, limit: undefined, offset: undefined }
  const active = scanRows({ ...base, lifecycle: 'active' }, {
    ignoreType: true, ignoreStatus: true, ignoreBizStatus: true,
  })
  const deleted = scanRows({ ...base, lifecycle: 'deleted' }, {
    ignoreType: true, ignoreStatus: true, ignoreBizStatus: true,
  }).length
  const stats: MediaLibraryStats = { total: active.length, image: 0, video: 0, audio: 0, other: 0, deleted }
  for (const row of active) stats[row.mediaType] += 1
  return stats
}

// ---------- 详情 / 引用 ----------

function detailInDb(
  db: DatabaseSync,
  project: ProjectRef,
  fileBizId: string,
): MediaLibraryDetail {
  if (!hasTable(db, 'doc_media_file')) {
    throw new MediaLibraryError(
      'projectUnavailable',
      mainI18n.t('mainMediaLibrary.errors.projectDbIncomplete', { path: project.path }),
    )
  }
  const raw = readFileRow(db, fileBizId)
  const relPath = safeRel(String(raw.rel_path ?? ''))
  const absPath = abs(project.path, relPath)
  const refs = buildReferences(db, fileBizId)
  const bizStatus = bizStatusesOf(db).get(fileBizId) ?? 'unlinked'
  const sourceKind = sourceKindOf(
    String(raw.mime ?? ''),
    String(raw.source_type ?? ''),
    sourceVersionsOf(db).get(fileBizId),
    sourceJobKindsOf(db).get(fileBizId),
  )
  const row = mapRow(project, raw, refs.length, bizStatus, sourceKind)
  let exists = false
  try {
    exists = existsSync(absPath) && statSync(absPath).isFile()
  } catch {
    exists = false
  }
  // 图片尺寸：登记时没存（老素材 / 导入时读不到）就现场读文件头；读不到保持 null
  if (row.mediaType === 'image' && (!row.width || !row.height) && exists) {
    const size = imageSizeFromFile(absPath)
    if (size) {
      row.width = size.width
      row.height = size.height
    }
  }
  const source = sourceMetaOf(db, fileBizId, raw)
  return {
    row,
    exists,
    absPath,
    refs,
    importMethod: source.importMethod,
    sourceModule: source.sourceModule,
    sourceJobBizId: source.sourceJobBizId,
  }
}

/**
 * 来源信息（UI-11 §11.2 C）：全部从真实登记记录派生，不猜。
 *   · 优先 `doc_job_result.media_file_biz_id`（文件身份，迁移 49）；
 *   · 该列为 NULL 的旧结果才回退 `local_path = rel_path`（过渡期）；
 *   · 再不行才走 文件 → 媒体版本 → usage(target_type='result') → 结果 → 任务
 *     （老数据可能没有身份列，但保存时写过 usage）；
 *   · doc_media_version 记录它是以什么业务身份进来的；
 *   · 都没有时按 source_type + 存储目录给保守说法。
 */
function sourceMetaOf(
  db: DatabaseSync,
  fileBizId: string,
  raw: RawFileRow,
): { importMethod: string; sourceModule: string; sourceJobBizId: string } {
  const relPath = String(raw.rel_path ?? '')
  const sourceType = sourceOf(String(raw.source_type ?? ''))
  let sourceJobBizId = ''
  let jobKind = ''

  // ① 身份直查：结果行自己写着是哪个文件
  for (const r of rowsOf(() =>
    db
      .prepare(
        `SELECT j.biz_id AS jbiz, j.kind AS kind
         FROM doc_job_result r
         JOIN doc_job j ON j.id = r.job_id
         WHERE r.media_file_biz_id = ?
         ORDER BY r.id LIMIT 1`,
      )
      .all(fileBizId) as { jbiz?: string; kind?: string }[],
  )) {
    sourceJobBizId = String(r.jbiz ?? '')
    jobKind = String(r.kind ?? '')
  }

  // ② 过渡期回退：只有 media_file_biz_id 为空的老结果才按路径匹配
  if (!sourceJobBizId && relPath) {
    for (const r of rowsOf(() =>
      db
        .prepare(
          `SELECT j.biz_id AS jbiz, j.kind AS kind
           FROM doc_job_result r
           JOIN doc_job j ON j.id = r.job_id
           WHERE r.media_file_biz_id IS NULL AND r.local_path = ?
           ORDER BY r.id LIMIT 1`,
        )
        .all(relPath) as { jbiz?: string; kind?: string }[],
    )) {
      sourceJobBizId = String(r.jbiz ?? '')
      jobKind = String(r.kind ?? '')
    }
  }

  // ③ 老数据：保存结果时写过 usage(target_type='result')
  if (!sourceJobBizId) {
    for (const r of rowsOf(() =>
      db
        .prepare(
          `SELECT j.biz_id AS jbiz, j.kind AS kind
           FROM doc_media_version v
           JOIN doc_media_usage u
             ON u.media_version_biz_id = v.biz_id AND u.target_type = 'result'
           JOIN doc_job_result r ON r.biz_id = u.target_biz_id
           JOIN doc_job j ON j.id = r.job_id
           WHERE v.media_file_biz_id = ?
           ORDER BY r.id LIMIT 1`,
        )
        .all(fileBizId) as { jbiz?: string; kind?: string }[],
    )) {
      sourceJobBizId = String(r.jbiz ?? '')
      jobKind = String(r.kind ?? '')
    }
  }

  const version = rowsOf(() =>
    db
      .prepare(
        `SELECT asset_type AS atype, media_kind AS mkind
         FROM doc_media_version
         WHERE media_file_biz_id = ? AND deleted_at IS NULL
         ORDER BY id LIMIT 1`,
      )
      .all(fileBizId) as { atype?: string; mkind?: string }[],
  )[0]

  if (sourceType === 'generated') {
    return {
      importMethod: jobKind === 'video'
        ? mainI18n.t('mainMediaLibrary.source.generatedVideo')
        : jobKind === 'image'
          ? mainI18n.t('mainMediaLibrary.source.generatedImage')
          : mainI18n.t('mainMediaLibrary.source.generated'),
      sourceModule: mainI18n.t('mainMediaLibrary.source.module.taskCenter'),
      sourceJobBizId,
    }
  }

  const atype = String(version?.atype ?? '')
  const mkind = String(version?.mkind ?? '')
  if (atype === 'shot' && mkind === 'video') {
    return {
      importMethod: mainI18n.t('mainMediaLibrary.source.externalVideoImport'),
      sourceModule: mainI18n.t('mainMediaLibrary.source.module.videoWorkbench'),
      sourceJobBizId,
    }
  }
  if (atype === 'shot') {
    return {
      importMethod: mainI18n.t('mainMediaLibrary.source.shotImageImport'),
      sourceModule: mainI18n.t('mainMediaLibrary.source.module.shotWorkbench'),
      sourceJobBizId,
    }
  }
  if (atype === 'character' || atype === 'scene' || atype === 'prop') {
    return {
      importMethod: mainI18n.t('mainMediaLibrary.source.assetImageImport'),
      sourceModule: mainI18n.t('mainMediaLibrary.source.module.assetWorkbench'),
      sourceJobBizId,
    }
  }
  if (relPath.replace(/\\/g, '/').startsWith('media/imported/')) {
    return {
      importMethod: mainI18n.t('mainMediaLibrary.source.libraryImport'),
      sourceModule: mainI18n.t('mainMediaLibrary.source.module.mediaLibrary'),
      sourceJobBizId,
    }
  }
  return {
    importMethod: mainI18n.t('mainMediaLibrary.source.externalImport'),
    sourceModule: sourceJobBizId
      ? mainI18n.t('mainMediaLibrary.source.module.taskCenter')
      : mainI18n.t('mainMediaLibrary.source.module.unknown'),
    sourceJobBizId,
  }
}

export function mediaLibraryDetail(
  projectPath: string,
  fileBizId: string,
): MediaLibraryDetail {
  const { projects } = projectsOf({ projectPath })
  const project = projects[0]
  const db = openProjectReadOnly(project.path)
  if (!db) {
    throw new MediaLibraryError(
      'projectUnavailable',
      mainI18n.t('mainMediaLibrary.errors.projectUnavailable', { path: project.path }),
    )
  }
  try {
    return detailInDb(db, project, fileBizId)
  } finally {
    closeQuietly(db)
  }
}

export function mediaLibraryReferences(
  projectPath: string,
  fileBizId: string,
): MediaLibraryRef[] {
  const { projects } = projectsOf({ projectPath })
  const project = projects[0]
  const db = openProjectReadOnly(project.path)
  if (!db) {
    throw new MediaLibraryError(
      'projectUnavailable',
      mainI18n.t('mainMediaLibrary.errors.projectUnavailable', { path: project.path }),
    )
  }
  try {
    const hit = db
      .prepare(`SELECT 1 AS hit FROM doc_media_file WHERE biz_id = ?`)
      .get(fileBizId) as { hit?: number } | undefined
    if (hit?.hit !== 1) {
      throw new MediaLibraryError('notFound', mainI18n.t('mainMediaLibrary.errors.fileNotFound', { id: fileBizId }))
    }
    return buildReferences(db, fileBizId)
  } finally {
    closeQuietly(db)
  }
}

// ---------- 写操作 ----------

function readFileRow(db: DatabaseSync, fileBizId: string): RawFileRow {
  const raw = db
    .prepare(mediaFileSelectSql(db, 'WHERE biz_id = ?'))
    .get(fileBizId) as RawFileRow | undefined
  if (!raw) {
    throw new MediaLibraryError('notFound', mainI18n.t('mainMediaLibrary.errors.fileNotFound', { id: fileBizId }))
  }
  return raw
}

function rowAfter(db: DatabaseSync, project: ProjectRef, fileBizId: string): MediaLibraryRow {
  const raw = readFileRow(db, fileBizId)
  const refs = buildReferences(db, fileBizId)
  const bizStatus = bizStatusesOf(db).get(fileBizId) ?? 'unlinked'
  const sourceKind = sourceKindOf(
    String(raw.mime ?? ''),
    String(raw.source_type ?? ''),
    sourceVersionsOf(db).get(fileBizId),
    sourceJobKindsOf(db).get(fileBizId),
  )
  return mapRow(project, raw, refs.length, bizStatus, sourceKind)
}

function projectOf(projectPath: string): ProjectRef {
  const { projects } = projectsOf({ projectPath })
  return projects[0]
}

/** 老工程库可能还没跑迁移 39：写 rename 前补一次列（只加列，不动已有数据） */
function ensureDisplayNameColumn(db: DatabaseSync): void {
  if (columnsOf(db, 'doc_media_file').has('display_name')) return
  db.exec('ALTER TABLE doc_media_file ADD COLUMN display_name TEXT')
}

export const DISPLAY_NAME_MAX = 100

/**
 * 重命名显示名称（UI-11 §14）：只改 `display_name`。
 * 物理文件名、rel_path、素材 ID、引用关系都不动；写 change_log。
 */
export function renameMedia(
  projectPath: string,
  fileBizId: string,
  displayName: string,
): MediaLibraryMutationResult {
  const name = String(displayName ?? '').trim()
  if (!name) {
    return { ok: false, reason: 'badPath', message: mainI18n.t('mainMediaLibrary.rename.emptyName') }
  }
  if ([...name].length > DISPLAY_NAME_MAX) {
    return {
      ok: false,
      reason: 'badPath',
      message: mainI18n.t('mainMediaLibrary.rename.nameTooLong', { max: DISPLAY_NAME_MAX }),
    }
  }
  const project = projectOf(projectPath)
  return withWritableProject(project.path, (db) => {
    const raw = readFileRow(db, fileBizId)
    const before = { display_name: String(raw.display_name ?? '') || null, file_name: String(raw.file_name ?? '') }
    if (String(raw.display_name ?? '') === name) {
      return { ok: true, row: rowAfter(db, project, fileBizId) }
    }
    withTransaction(db, { actor: 'user', note: mainI18n.t('mainMediaLibrary.notes.rename') }, (tx) => {
      ensureDisplayNameColumn(db)
      db.prepare(`UPDATE doc_media_file SET display_name = ? WHERE biz_id = ?`).run(name, fileBizId)
      tx.record({
        op: 'media-library-rename',
        entity: 'doc_media_file',
        before,
        after: { display_name: name, file_name: before.file_name },
      })
    })
    return { ok: true, row: rowAfter(db, project, fileBizId) }
  })
}

export function hideMedia(projectPath: string, fileBizId: string): MediaLibraryMutationResult {
  const project = projectOf(projectPath)
  return withWritableProject(project.path, (db) => {
    const raw = readFileRow(db, fileBizId)
    const current = lifecycleOf(String(raw.lifecycle ?? 'active'))
    if (current === 'deleted') {
      return {
        ok: false,
        reason: 'deleted',
        message: mainI18n.t('mainMediaLibrary.hide.deletedCannotHide'),
        refCount: buildReferences(db, fileBizId).length,
      }
    }
    if (current !== 'hidden') {
      withTransaction(db, { actor: 'user', note: mainI18n.t('mainMediaLibrary.notes.hide') }, (tx) => {
        db.prepare(`UPDATE doc_media_file SET lifecycle = 'hidden' WHERE biz_id = ?`).run(fileBizId)
        tx.record({
          op: 'media-library-hide',
          entity: 'doc_media_file',
          before: { lifecycle: current },
          after: { lifecycle: 'hidden' },
        })
      })
    }
    return { ok: true, row: rowAfter(db, project, fileBizId) }
  })
}

export function restoreMedia(projectPath: string, fileBizId: string): MediaLibraryMutationResult {
  const project = projectOf(projectPath)
  return withWritableProject(project.path, (db) => {
    const raw = readFileRow(db, fileBizId)
    const current = lifecycleOf(String(raw.lifecycle ?? 'active'))
    if (current !== 'active') {
      withTransaction(db, { actor: 'user', note: mainI18n.t('mainMediaLibrary.notes.restore') }, (tx) => {
        db.prepare(`UPDATE doc_media_file SET lifecycle = 'active', deleted_at = NULL WHERE biz_id = ?`).run(fileBizId)
        tx.record({
          op: 'media-library-restore',
          entity: 'doc_media_file',
          before: { lifecycle: current },
          after: { lifecycle: 'active' },
        })
      })
    }
    return { ok: true, row: rowAfter(db, project, fileBizId) }
  })
}

export function trashMedia(projectPath: string, fileBizId: string): MediaLibraryMutationResult {
  const project = projectOf(projectPath)
  return withWritableProject(project.path, (db) => {
    const raw = readFileRow(db, fileBizId)
    const current = lifecycleOf(String(raw.lifecycle ?? 'active'))
    const refs = buildReferences(db, fileBizId)
    if (refs.length > 0) {
      // R-014：有业务引用时拒绝逻辑删除，引用计数一起返回
      return {
        ok: false,
        reason: 'referenced',
        refCount: refs.length,
        message: mainI18n.t('mainMediaLibrary.trash.referenced', { count: refs.length }),
      }
    }
    if (current !== 'deleted') {
      withTransaction(db, { actor: 'user', note: mainI18n.t('mainMediaLibrary.notes.trash') }, (tx) => {
        db.prepare(
          `UPDATE doc_media_file SET lifecycle = 'deleted', deleted_at = ? WHERE biz_id = ?`,
        ).run(Date.now(), fileBizId)
        tx.record({
          op: 'media-library-trash',
          entity: 'doc_media_file',
          before: { lifecycle: current },
          after: { lifecycle: 'deleted' },
        })
      })
    }
    return { ok: true, row: rowAfter(db, project, fileBizId), refCount: 0 }
  })
}

export function purgeMedia(projectPath: string, fileBizId: string): MediaLibraryMutationResult {
  const project = projectOf(projectPath)
  return withWritableProject(project.path, (db) => {
    const raw = readFileRow(db, fileBizId)
    const refs = buildReferences(db, fileBizId)
    if (refs.length > 0) {
      return {
        ok: false,
        reason: 'referenced',
        refCount: refs.length,
        message: mainI18n.t('mainMediaLibrary.purge.referenced', { count: refs.length }),
      }
    }
    const relPath = safeRel(String(raw.rel_path ?? ''))
    const absPath = abs(project.path, relPath)
    try {
      rmSync(absPath, { force: true })
    } catch (e) {
      return {
        ok: false,
        reason: 'ioError',
        message: mainI18n.t('mainMediaLibrary.purge.removeFailed', { error: (e as Error).message }),
      }
    }
    withTransaction(db, { actor: 'user', note: mainI18n.t('mainMediaLibrary.notes.purge') }, (tx) => {
      // 记录保留（UI-11 §17：已删除 + 不存在 = 「已删除，文件已清理」）
      db.prepare(
        `UPDATE doc_media_file SET lifecycle = 'deleted', status = 'file_missing', deleted_at = COALESCE(deleted_at, ?) WHERE biz_id = ?`,
      ).run(Date.now(), fileBizId)
      tx.record({
        op: 'media-library-purge',
        entity: 'doc_media_file',
        before: { lifecycle: lifecycleOf(String(raw.lifecycle ?? 'active')), rel_path: relPath },
        after: { lifecycle: 'deleted', status: 'file_missing', file_removed: true },
      })
    })
    return { ok: true, row: rowAfter(db, project, fileBizId), refCount: 0 }
  })
}

function mimeFamily(mime: string): MediaLibraryType {
  return mediaTypeOf(mime)
}

function extFamily(filePath: string): MediaLibraryType {
  const ext = extname(filePath).toLowerCase()
  if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) return 'image'
  if (['.mp4', '.mov', '.webm'].includes(ext)) return 'video'
  if (['.mp3', '.wav', '.m4a', '.aac'].includes(ext)) return 'audio'
  return 'other'
}

export function relinkMedia(
  projectPath: string,
  fileBizId: string,
  newPath: string,
): MediaLibraryMutationResult {
  const project = projectOf(projectPath)
  const source = String(newPath ?? '').trim()
  if (!source || !isAbsolute(source)) {
    return { ok: false, reason: 'badPath', message: mainI18n.t('mainMediaLibrary.relink.absolutePathRequired') }
  }
  return withWritableProject(project.path, (db) => {
    const raw = readFileRow(db, fileBizId)
    const relPath = safeRel(String(raw.rel_path ?? ''))
    const oldAbs = abs(project.path, relPath)
    if (existsSync(oldAbs)) {
      return { ok: false, reason: 'notMissing', message: mainI18n.t('mainMediaLibrary.relink.fileStillPresent') }
    }
    if (!existsSync(source) || !statSync(source).isFile()) {
      return {
        ok: false,
        reason: 'badPath',
        message: mainI18n.t('mainMediaLibrary.relink.selectedMissing', { path: source }),
      }
    }
    const expectedFamily = mimeFamily(String(raw.mime ?? ''))
    if (extFamily(source) !== expectedFamily) {
      return {
        ok: false,
        reason: 'typeMismatch',
        message: mainI18n.t('mainMediaLibrary.relink.typeMismatch', {
          expected: expectedFamily,
          actual: extFamily(source),
        }),
      }
    }
    let hash = ''
    try {
      hash = sha256File(source)
    } catch (e) {
      return {
        ok: false,
        reason: 'ioError',
        message: mainI18n.t('mainMediaLibrary.relink.readFailed', { error: (e as Error).message }),
      }
    }
    if (hash !== String(raw.sha256 ?? '')) {
      return { ok: false, reason: 'hashMismatch', message: mainI18n.t('mainMediaLibrary.relink.hashMismatch') }
    }

    // 工程内：直接改 rel_path（不复制）；工程外：复制回登记的 rel_path
    const inside = insideProject(project.path, source)
    let nextRel = relPath
    if (inside && inside !== relPath) {
      const taken = db
        .prepare(`SELECT 1 AS hit FROM doc_media_file WHERE rel_path = ? AND biz_id <> ?`)
        .get(inside, fileBizId) as { hit?: number } | undefined
      if (taken?.hit === 1) {
        return {
          ok: false,
          reason: 'pathTaken',
          message: mainI18n.t('mainMediaLibrary.relink.pathTaken', { path: inside }),
        }
      }
      nextRel = inside
    }
    if (!inside) {
      try {
        mkdirSync(dirname(oldAbs), { recursive: true })
        copyFileSync(source, oldAbs)
      } catch (e) {
        return {
          ok: false,
          reason: 'ioError',
          message: mainI18n.t('mainMediaLibrary.relink.copyFailed', { error: (e as Error).message }),
        }
      }
    }

    withTransaction(db, { actor: 'user', note: mainI18n.t('mainMediaLibrary.notes.relink') }, (tx) => {
      db.prepare(`UPDATE doc_media_file SET rel_path = ?, status = 'ok' WHERE biz_id = ?`).run(nextRel, fileBizId)
      tx.record({
        op: 'media-library-relink',
        entity: 'doc_media_file',
        before: { rel_path: relPath },
        after: { rel_path: nextRel, sha256: hash },
      })
    })
    return { ok: true, row: rowAfter(db, project, fileBizId) }
  })
}

// ---------- 导出 ----------

/** 同名不覆盖：自动生成「原名 (1).ext」这样的不冲突文件名（UI-11 §16.1） */
function uniqueTargetPath(dir: string, fileName: string): string {
  const ext = extname(fileName)
  const stem = basename(fileName, ext)
  let candidate = join(dir, fileName)
  for (let i = 1; existsSync(candidate) && i <= 999; i += 1) {
    candidate = join(dir, `${stem} (${i})${ext}`)
  }
  return candidate
}

export interface ExportFilesInput {
  projectPath: string
  fileBizIds: string[]
  /** 目标文件夹绝对路径；由 Main 层选目录后传入 */
  targetDir: string
}

/**
 * 导出素材（UI-11 §16.1）：保留原始内容、默认原始文件名、同名自动加序号不覆盖。
 * 逐文件成功/失败，单个失败不影响其他文件；结果写 change_log。
 */
export function exportMediaFiles(input: ExportFilesInput): MediaLibraryExportResult {
  const ids = [...new Set((input.fileBizIds ?? []).map((v) => String(v ?? '').trim()).filter(Boolean))]
  const empty: MediaLibraryExportResult = { ok: false, exported: [], failed: [] }
  if (ids.length === 0) return { ...empty, error: mainI18n.t('mainMediaLibrary.export.nothingSelected') }
  const targetDir = String(input.targetDir ?? '').trim()
  if (!targetDir || !isAbsolute(targetDir)) {
    return { ...empty, error: mainI18n.t('mainMediaLibrary.export.targetDirRequired') }
  }
  let targetIsDir = false
  try {
    targetIsDir = statSync(targetDir).isDirectory()
  } catch {
    targetIsDir = false
  }
  if (!targetIsDir) {
    return { ...empty, error: mainI18n.t('mainMediaLibrary.export.targetDirMissing', { path: targetDir }) }
  }

  const project = projectOf(input.projectPath)
  const db = openProjectReadOnly(project.path)
  if (!db) {
    return {
      ...empty,
      error: mainI18n.t('mainMediaLibrary.errors.projectUnavailable', { path: project.path }),
    }
  }

  const plan: { bizId: string; absPath: string; fileName: string }[] = []
  const failed: { file: string; bizId?: string; reason: string }[] = []
  try {
    for (const id of ids) {
      let raw: RawFileRow
      try {
        raw = readFileRow(db, id)
      } catch (e) {
        failed.push({ file: id, bizId: id, reason: (e as Error).message })
        continue
      }
      const relPath = safeRel(String(raw.rel_path ?? ''))
      const absPath = abs(project.path, relPath)
      if (!existsSync(absPath)) {
        failed.push({
          file: String(raw.file_name ?? relPath),
          bizId: id,
          reason: mainI18n.t('mainMediaLibrary.export.fileMissing'),
        })
        continue
      }
      plan.push({
        bizId: id,
        absPath,
        fileName: String(raw.file_name ?? '') || basename(relPath),
      })
    }
  } finally {
    closeQuietly(db)
  }

  const exported: {
    bizId: string
    projectPath: string
    fileName: string
    targetPath: string
  }[] = []
  for (const item of plan) {
    try {
      const targetPath = uniqueTargetPath(targetDir, item.fileName)
      copyFileSync(item.absPath, targetPath)
      exported.push({
        bizId: item.bizId,
        projectPath: project.path,
        fileName: basename(targetPath),
        targetPath,
      })
    } catch (e) {
      failed.push({
        file: item.fileName,
        bizId: item.bizId,
        reason: mainI18n.t('mainMediaLibrary.export.failed', { error: (e as Error).message }),
      })
    }
  }

  // 导出是文件操作，也要留操作结果（UI-11 §23）
  if (exported.length > 0) {
    try {
      withWritableProject(project.path, (wdb) => {
        withTransaction(wdb, { actor: 'user', note: mainI18n.t('mainMediaLibrary.notes.export') }, (tx) => {
          for (const item of exported) {
            tx.record({
              op: 'media-library-export',
              entity: 'doc_media_file',
              before: null,
              after: { biz_id: item.bizId, target_path: item.targetPath },
            })
          }
        })
      })
    } catch {
      /* 文件已经导出了；留痕失败不让用户误以为没导出 */
    }
  }

  return { ok: failed.length === 0, exported, failed }
}

// ---------- 导入 ----------

interface ImportExt {
  type: MediaLibraryType
  mime: string
  prefix: 'IMG' | 'VID' | 'AUD' | 'OTH'
}

const IMPORT_EXT: Record<string, ImportExt> = {
  '.png': { type: 'image', mime: 'image/png', prefix: 'IMG' },
  '.jpg': { type: 'image', mime: 'image/jpeg', prefix: 'IMG' },
  '.jpeg': { type: 'image', mime: 'image/jpeg', prefix: 'IMG' },
  '.webp': { type: 'image', mime: 'image/webp', prefix: 'IMG' },
  '.mp4': { type: 'video', mime: 'video/mp4', prefix: 'VID' },
  '.mov': { type: 'video', mime: 'video/quicktime', prefix: 'VID' },
  '.webm': { type: 'video', mime: 'video/webm', prefix: 'VID' },
  '.mp3': { type: 'audio', mime: 'audio/mpeg', prefix: 'AUD' },
  '.wav': { type: 'audio', mime: 'audio/wav', prefix: 'AUD' },
  '.m4a': { type: 'audio', mime: 'audio/mp4', prefix: 'AUD' },
  '.aac': { type: 'audio', mime: 'audio/aac', prefix: 'AUD' },
  // UI-11「其他可管理文件」V1 只收系统明确支持的文本/结构化格式
  '.txt': { type: 'other', mime: 'text/plain', prefix: 'OTH' },
  '.md': { type: 'other', mime: 'text/markdown', prefix: 'OTH' },
  '.json': { type: 'other', mime: 'application/json', prefix: 'OTH' },
}

export interface ImportCheckInput {
  projectPath: string
  files: string[]
}

/**
 * 导入预览（UI-11 §13.4）：只检查，不复制、不写库。
 * 重复按 sha256 判定（不是文件名字）；同一批里重复也算重复。
 */
export function checkImportFiles(input: ImportCheckInput): MediaLibraryImportCheckResult {
  const project = projectOf(input.projectPath)
  const files = (input.files ?? []).map((f) => String(f ?? '').trim()).filter(Boolean)
  const result: MediaLibraryImportCheckResult = { projectPath: project.path, items: [] }
  if (files.length === 0) return result
  const db = openProjectReadOnly(project.path)
  if (!db) {
    throw new MediaLibraryError(
      'projectUnavailable',
      mainI18n.t('mainMediaLibrary.errors.projectUnavailable', { path: project.path }),
    )
  }
  try {
    const seen = new Map<string, string>()
    for (const file of files) {
      const name = basename(file)
      const ext = extname(file).toLowerCase()
      const spec = IMPORT_EXT[ext]
      const item = {
        file,
        name,
        mediaType: (spec?.type ?? 'unsupported') as MediaLibraryImportCheckItem['mediaType'],
        size: 0,
        exists: false,
        duplicate: false,
        duplicateOf: undefined as string | undefined,
        reason: undefined as string | undefined,
      }
      if (!spec) {
        item.reason = mainI18n.t('mainMediaLibrary.import.unsupported', {
          ext: ext || mainI18n.t('mainMediaLibrary.import.noExtension'),
        })
        result.items.push(item)
        continue
      }
      try {
        item.exists = statSync(file).isFile()
        item.size = item.exists ? statSync(file).size : 0
      } catch {
        item.exists = false
      }
      if (!item.exists) {
        item.reason = mainI18n.t('mainMediaLibrary.import.notFound')
        result.items.push(item)
        continue
      }
      let sha = ''
      try {
        sha = sha256File(file)
      } catch (e) {
        item.reason = mainI18n.t('mainMediaLibrary.import.readFailed', { error: (e as Error).message })
        result.items.push(item)
        continue
      }
      const dup = db
        .prepare(`SELECT biz_id FROM doc_media_file WHERE sha256 = ? LIMIT 1`)
        .get(sha) as { biz_id?: string } | undefined
      if (dup?.biz_id) {
        item.duplicate = true
        item.duplicateOf = String(dup.biz_id)
        item.reason = mainI18n.t('mainMediaLibrary.import.duplicateExistingCheck')
      } else if (seen.has(sha)) {
        item.duplicate = true
        item.reason = mainI18n.t('mainMediaLibrary.import.duplicateBatchCheck', { name: seen.get(sha) })
      } else {
        seen.set(sha, name)
      }
      result.items.push(item)
    }
  } finally {
    closeQuietly(db)
  }
  return result
}

export interface ImportFilesInput {
  projectPath: string
  files: string[]
}

/**
 * 导入素材：只登记文件，不建业务版本、不关联资产/镜头。
 * 返回逐文件成功/跳过/失败；单个文件失败不影响其他文件。
 */
export function importMediaFiles(input: ImportFilesInput): MediaLibraryImportResult {
  const project = projectOf(input.projectPath)
  const files = (input.files ?? []).map((f) => String(f ?? '').trim()).filter(Boolean)
  if (files.length === 0) {
    return { imported: 0, skipped: 0, rejected: [], files: [], results: [], canceled: true }
  }

  return withWritableProject(project.path, (db) => {
    if (!hasTable(db, 'doc_media_file')) {
      throw new MediaLibraryError(
        'projectUnavailable',
        mainI18n.t('mainMediaLibrary.errors.projectDbIncomplete', { path: project.path }),
      )
    }
    const rejected: { file: string; reason: string }[] = []
    const importedFiles: { file: string; bizId: string }[] = []
    const results: MediaLibraryImportResult['results'] = []
    const accepted: {
      src: string
      name: string
      ext: string
      spec: ImportExt
      size: number
      sha256: string
    }[] = []
    let skipped = 0
    const seen = new Map<string, string>()

    for (const file of files) {
      const name = basename(file)
      const ext = extname(file).toLowerCase()
      const spec = IMPORT_EXT[ext]
      if (!spec) {
        const reason = mainI18n.t('mainMediaLibrary.import.unsupported', {
          ext: ext || mainI18n.t('mainMediaLibrary.import.noExtension'),
        })
        rejected.push({ file: name, reason })
        results.push({ file, status: 'failed', reason })
        continue
      }
      if (!existsSync(file)) {
        rejected.push({ file: name, reason: mainI18n.t('mainMediaLibrary.import.notFound') })
        results.push({ file, status: 'failed', reason: mainI18n.t('mainMediaLibrary.import.notFound') })
        continue
      }
      let size = 0
      let sha256 = ''
      try {
        size = statSync(file).size
        sha256 = sha256File(file)
      } catch (e) {
        const reason = mainI18n.t('mainMediaLibrary.import.readFailed', { error: (e as Error).message })
        rejected.push({ file: name, reason })
        results.push({ file, status: 'failed', reason })
        continue
      }
      const dup = db
        .prepare(`SELECT biz_id FROM doc_media_file WHERE sha256 = ? LIMIT 1`)
        .get(sha256) as { biz_id?: string } | undefined
      if (dup?.biz_id || seen.has(sha256)) {
        skipped += 1
        results.push({
          file,
          status: 'skipped',
          duplicateOf: dup?.biz_id ? String(dup.biz_id) : undefined,
          reason: dup?.biz_id
            ? mainI18n.t('mainMediaLibrary.import.duplicateExistingDone')
            : mainI18n.t('mainMediaLibrary.import.duplicateBatchDone', { name: seen.get(sha256) ?? '' }),
        })
        continue
      }
      seen.set(sha256, name)
      accepted.push({ src: file, name, ext, spec, size, sha256 })
    }

    if (accepted.length === 0) {
      return { imported: 0, skipped, rejected, files: [], results }
    }

    const copied: string[] = []
    const now = Date.now()

    try {
      withTransaction(db, { actor: 'user', note: mainI18n.t('mainMediaLibrary.notes.import') }, (tx) => {
        for (const a of accepted) {
          const prefix = a.spec.prefix
          // E-32：可读 ID 只从统一发号器取；路径冲突时继续取下一个号（绝不覆盖）
          let bizId = allocateReadableId(db, prefix)
          let relPath = `media/imported/${bizId}${a.ext}`
          while (
            db.prepare(`SELECT 1 AS hit FROM doc_media_file WHERE biz_id = ? OR rel_path = ?`).get(bizId, relPath) ||
            existsSync(abs(project.path, relPath))
          ) {
            bizId = allocateReadableId(db, prefix)
            relPath = `media/imported/${bizId}${a.ext}`
          }

          try {
            const dest = abs(project.path, relPath)
            mkdirSync(dirname(dest), { recursive: true })
            copyFileSync(a.src, dest)
            copied.push(dest)
            // 图片尺寸能读就读（视频 / 音频时长留给能读的链路，读不到保持 NULL）
            const dims = a.spec.type === 'image' ? imageSizeFromFile(dest) : null
            db.prepare(
              `INSERT INTO doc_media_file(
                 biz_id, rel_path, file_name, mime, size, sha256, source_type,
                 lifecycle, status, width, height, created_at
               ) VALUES(?,?,?,?,?,?, 'imported', 'active', 'ok', ?,?,?)`,
            ).run(bizId, relPath, a.name, a.spec.mime, a.size, a.sha256, dims?.width ?? null, dims?.height ?? null, now)
            tx.record({
              op: 'media-library-import',
              entity: 'doc_media_file',
              before: null,
              after: {
                biz_id: bizId,
                rel_path: relPath,
                file_name: a.name,
                mime: a.spec.mime,
                size: a.size,
                sha256: a.sha256,
                source_type: 'imported',
              },
              note: mainI18n.t('mainMediaLibrary.notes.importRecord', { name: a.name }),
            })
            importedFiles.push({ file: a.name, bizId })
            results.push({ file: a.src, status: 'imported', bizId })
          } catch (e) {
            // 这一份失败：清掉可能已复制的文件，继续下一份
            const dest = abs(project.path, relPath)
            try { rmSync(dest, { force: true }) } catch { /* 尽力而为 */ }
            const reason = mainI18n.t('mainMediaLibrary.import.failed', { error: (e as Error).message })
            rejected.push({ file: a.name, reason })
            results.push({ file: a.src, status: 'failed', reason })
          }
        }
      })
    } catch (e) {
      for (const p of copied) {
        try { rmSync(p, { force: true }) } catch { /* 尽力而为 */ }
      }
      throw e
    }

    return { imported: importedFiles.length, skipped, rejected, files: importedFiles, results }
  })
}

// ---------- 定位 ----------

export type PathOpenerFn = (path: string) => Promise<string>

export async function locateMedia(
  projectPath: string,
  fileBizId: string,
  opener: PathOpenerFn | null,
): Promise<MediaLibraryLocateResult> {
  const project = projectOf(projectPath)
  const db = openProjectReadOnly(project.path)
  if (!db) {
    return {
      ok: false,
      error: mainI18n.t('mainMediaLibrary.errors.projectUnavailable', { path: project.path }),
      path: '',
      exists: false,
    }
  }
  try {
    let raw: RawFileRow
    try {
      raw = readFileRow(db, fileBizId)
    } catch (e) {
      return { ok: false, error: (e as Error).message, path: '', exists: false }
    }
    const relPath = safeRel(String(raw.rel_path ?? ''))
    const absPath = abs(project.path, relPath)
    const exists = existsSync(absPath)
    const folder = dirname(absPath)
    if (!exists) {
      return { ok: false, error: mainI18n.t('mainMediaLibrary.locate.missing'), path: folder, exists: false }
    }
    if (!opener) {
      return {
        ok: false,
        error: mainI18n.t('mainMediaLibrary.locate.openUnsupported'),
        path: folder,
        exists: true,
      }
    }
    try {
      const err = await opener(folder)
      return err
        ? { ok: false, error: String(err), path: folder, exists: true }
        : { ok: true, path: folder, exists: true }
    } catch (e) {
      return { ok: false, error: (e as Error).message, path: folder, exists: true }
    }
  } finally {
    closeQuietly(db)
  }
}

// ---------- 批量操作（U11-01） ----------

/**
 * 批量导出（U11-01）：跨项目一次选一个目标文件夹，按项目分组逐条复制。
 * 与单条导出同一条链路（保留原始文件名、同名不覆盖、逐文件成功/失败、写 change_log）。
 */
export function exportMediaFilesBatch(input: {
  groups: MediaLibraryExportGroup[]
  targetDir: string
}): MediaLibraryExportResult {
  const groups = (input.groups ?? [])
    .map((g) => ({
      projectPath: String(g.projectPath ?? '').trim(),
      fileBizIds: [...new Set((g.fileBizIds ?? []).map((v) => String(v ?? '').trim()).filter(Boolean))],
    }))
    .filter((g) => g.projectPath && g.fileBizIds.length > 0)
  if (groups.length === 0) {
    return { ok: false, exported: [], failed: [], error: mainI18n.t('mainMediaLibrary.export.nothingSelected') }
  }
  const targetDir = String(input.targetDir ?? '').trim()
  const exported: MediaLibraryExportResult['exported'] = []
  const failed: MediaLibraryExportResult['failed'] = []
  let firstError: string | undefined
  for (const group of groups) {
    const r = exportMediaFiles({
      projectPath: group.projectPath,
      fileBizIds: group.fileBizIds,
      targetDir,
    })
    exported.push(...r.exported)
    failed.push(...r.failed)
    if (r.error && !firstError) firstError = r.error
  }
  const error = exported.length === 0 && failed.length === 0
    ? (firstError ?? mainI18n.t('mainMediaLibrary.export.nothingExported'))
    : (firstError && exported.length === 0 ? firstError : undefined)
  return {
    ok: failed.length === 0 && !error,
    exported,
    failed,
    ...(error ? { error } : {}),
  }
}

/**
 * 批量逻辑删除（U11-01 / R-014）：逐条独立检查引用。
 * 有业务引用 → 放 refused（带 refCount），不影响其他条目；无引用 → lifecycle=deleted。
 * 批量操作只做逻辑删除（R-035），物理删除仍在详情里逐条确认。
 */
export function trashMediaBatch(
  items: { projectPath: string; fileBizId: string }[],
): MediaLibraryBatchTrashResult {
  const seen = new Set<string>()
  const deleted: MediaLibraryBatchTrashItem[] = []
  const refused: MediaLibraryBatchTrashItem[] = []
  for (const raw of items ?? []) {
    const projectPath = String(raw?.projectPath ?? '').trim()
    const bizId = String(raw?.fileBizId ?? '').trim()
    if (!projectPath || !bizId) continue
    const key = `${projectPath}\u0000${bizId}`
    if (seen.has(key)) continue
    seen.add(key)

    let displayName = ''
    try {
      displayName = mediaLibraryDetail(projectPath, bizId).row.displayName
    } catch {
      // 读不到详情也让下面的删除给出真实原因，不用空名冒充
    }
    try {
      const r = trashMedia(projectPath, bizId)
      if (r.ok) {
        deleted.push({
          projectPath,
          bizId,
          displayName: r.row?.displayName || displayName || bizId,
        })
      } else {
        refused.push({
          projectPath,
          bizId,
          displayName: r.row?.displayName || displayName || bizId,
          reason: r.message ?? r.reason ?? mainI18n.t('mainMediaLibrary.batch.refsFailed'),
          ...(r.refCount === undefined ? {} : { refCount: r.refCount }),
        })
      }
    } catch (e) {
      refused.push({
        projectPath,
        bizId,
        displayName: displayName || bizId,
        reason: (e as Error).message,
      })
    }
  }
  return { ok: refused.length === 0, deleted, refused }
}
