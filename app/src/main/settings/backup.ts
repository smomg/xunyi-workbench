/**
 * 项目备份 / 全局备份 / 恢复（UI-14，讨论20 R-019 / R-020）。
 *
 * 两条硬要求：
 *   ① 数据库必须用 **SQLite Backup API** 生成一致性快照，不能直接复制正在写的 .db；
 *   ② 恢复前先校验（格式 / 数据库完整性 / 每个文件的 sha256），
 *      校验失败**不创建、不覆盖**目标；V1.0 不自动覆盖已有项目。
 *
 * 备份产物（项目）：
 *   <name>_备份_YYYYMMDD_HHmmss/
 *     manifest.json
 *     database/project.db
 *     files/{images,videos,audio,documents,other}/<项目内相对路径>
 *     backup-info.txt
 *
 * 全局备份只含 app.db / app-settings.json / providers.json（无 API Key、无凭据、无项目数据）。
 */

import { createHash, randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite'
import { getAppMeta } from '../app-meta.ts'
import { openDb } from '../db/connection.ts'
import { readManifest } from '../project/manifest.ts'
import { BACKUPS_ROOT } from '../project/layout.ts'
import { rememberProject } from '../registry/store.ts'
import { registryDbPath } from '../registry/store.ts'
import { appSettingsFile } from './app-settings.ts'
import { providersFile } from '../providers/config.ts'
import { dirBytes } from './storage.ts'
import { emitSettingsProgress } from './progress.ts'
import {
  insertBackupRecord,
  updateBackupVerifyStatus,
  type BackupRecord,
  type BackupVerifyStatus,
} from './backup-store.ts'

/**
 * 格式版本 2（U14-18）：清单新增 `consistency` —— 数据库引用清单、缺失文件、
 * 复制期间变化的文件、包内核对数量。v1 备份仍可读（缺一致性记录 → 校验时明确提示）。
 */
export const BACKUP_FORMAT_VERSION = 2
const MANIFEST_NAME = 'manifest.json'

export interface BackupFileEntry {
  /** 备份包内相对路径（/） */
  path: string
  /** 还原到项目内的相对路径（/） */
  originalPath: string
  size: number
  sha256: string
}

/** 数据库引用清单里有、磁盘上却找不到的文件（U14-18：进清单，不静默） */
export interface BackupMissingFile {
  /** 项目内相对路径（/） */
  relPath: string
  /** 引用它的 doc_media_file.biz_id */
  bizId: string | null
}

/** 复制期间被新增 / 修改 / 删除的项目文件（U14-18：快照后差异检测） */
export interface BackupChangedFile {
  relPath: string
  kind: 'added' | 'modified' | 'removed'
}

/**
 * 备份一致性（U14-18）—— 只有「引用清单里的文件全部按 content_hash 校验通过、
 * 且复制期间项目目录没有变化」才叫 consistent；否则是 partial，绝不静默当成功。
 */
export interface BackupConsistencyInfo {
  status: 'consistent' | 'partial'
  /** 数据库引用清单（doc_media_file.rel_path）条数 */
  referencedFiles: number
  /** 复制并按其登记 sha256 校验通过的引用文件数 */
  verifiedFiles: number
  /** 引用清单有、磁盘上找不到的文件 */
  missingFiles: BackupMissingFile[]
  /** 复制期间发生变化的项目文件 */
  changedFiles: BackupChangedFile[]
  /** 包内实际核对过的文件数（= manifest.files.length） */
  checkedFiles: number
  verifiedAt: string
}

export interface BackupDatabaseInfo {
  /** 备份包内相对路径（/） */
  file: string
  size: number
  sha256: string
  /** PRAGMA integrity_check 原文（应为 ok） */
  integrity: string
}

export interface BackupManifest {
  formatVersion: number
  kind: 'project' | 'global'
  appVersion: string
  createdAt: string
  projectId: string | null
  projectName: string | null
  database: BackupDatabaseInfo
  fileCount: number
  files: BackupFileEntry[]
  /** 格式版本 2 起存在；旧备份没有这个字段 */
  consistency?: BackupConsistencyInfo
}

export interface BackupCheckResult {
  ok: boolean
  path: string
  formatVersion: number
  appVersion: string | null
  projectId: string | null
  projectName: string | null
  createdAt: string | null
  databaseOk: boolean
  fileCount: number
  errors: string[]
  /** 一致性结论（U14-18）；旧格式备份为 unknown */
  consistency: 'consistent' | 'partial' | 'unknown'
  /** 不阻止恢复、但必须让人看到的说明（缺失文件 / 复制期间变化） */
  warnings: string[]
  referencedFiles: number
  verifiedFiles: number
  /** 缺失文件的项目内相对路径 */
  missingFiles: string[]
  /** 复制期间变化文件的项目内相对路径 */
  changedFiles: string[]
}

export interface BackupRunResult {
  record: BackupRecord
  check: BackupCheckResult
}

export interface RestoreResult {
  ok: boolean
  targetPath: string
  projectId: string | null
  restoredFiles: number
  message: string
}

/** U14-04：恢复失败保留的诊断目录（`<目标>.failed-<时间戳>`；改名失败时是 `.restoring-*`） */
export interface RestoreDiagnosticInfo {
  /** 诊断目录绝对路径 */
  path: string
  /** 本来要恢复到的目标目录（从目录名反推，便于界面标出是哪个恢复动作失败的） */
  targetDir: string
  /** 目录名里的毫秒时间戳 */
  createdAt: number
  sizeBytes: number
}

function dataDirOf(dir?: string): string {
  const base = dir ?? getAppMeta().dataDir
  if (!base) throw new Error('没有应用数据目录 —— 先 setAppMeta({ dataDir })')
  return base
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

function sha256File(file: string): string {
  return sha256(readFileSync(file))
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function stampOf(d = new Date()): string {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

/**
 * U14-01：备份前预估（只读，不创建任何目录）。
 * 与真正备份使用同一份文件清单口径（跳过 .cache）；项目内的 `backups/` 也跳过，
 * 否则确认页会把历史备份包算进「本次要备份的大小」。
 */
export function estimateProjectBackup(root: string, at = new Date()): {
  projectName: string
  bytes: number
  fileCount: number
  suggestedName: string
} {
  const abs = resolve(String(root ?? '').trim())
  if (!abs || !existsSync(abs)) throw new Error(`项目目录不存在：${abs}`)
  const meta = readProjectMeta(abs)
  const files = listProjectFiles(abs, join(abs, BACKUPS_ROOT))
  let bytes = 0
  for (const file of files) {
    try { bytes += statSync(file).size } catch { /* 文件在统计时被移走：不计入，备份时按缺失处理 */ }
  }
  return {
    projectName: meta.projectName,
    bytes,
    fileCount: files.length,
    suggestedName: `${safeName(meta.projectName)}_备份_${stampOf(at)}`,
  }
}

function safeName(name: string, fallback = '项目'): string {
  const cleaned = String(name ?? '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/[\r\n\t]/g, ' ')
    .trim()
  return (cleaned || fallback).slice(0, 40)
}

function uniqueDir(dir: string): string {
  if (!existsSync(dir)) return dir
  for (let i = 2; i < 1000; i += 1) {
    const next = `${dir}-${i}`
    if (!existsSync(next)) return next
  }
  return `${dir}-${Date.now()}`
}

function toRel(root: string, file: string): string {
  return relative(root, file).split(sep).join('/')
}

/** 任意相对路径拼到 base 下，拒绝 `..` 越界（恢复时防路径穿越） */
function safeJoin(base: string, rel: string): string {
  const target = resolve(base, rel)
  const normalizedBase = resolve(base)
  if (target !== normalizedBase && !target.startsWith(normalizedBase + sep)) {
    throw new Error(`备份包内路径越界：${rel}`)
  }
  return target
}

const SKIP_DIRS = new Set(['.cache', '.backup', '_回收站'])
const SKIP_FILES = new Set(['project.db', 'project.db-wal', 'project.db-shm'])
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff', '.avif'])
const VIDEO_EXT = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v', '.wmv'])
const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.opus'])
const DOC_EXT = new Set([
  '.md', '.markdown', '.txt', '.json', '.csv', '.xlsx', '.xls', '.sql', '.html', '.htm',
  '.pdf', '.doc', '.docx', '.srt', '.yaml', '.yml',
])

function extOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i < 0 ? '' : name.slice(i).toLowerCase()
}

function categoryOf(name: string): 'images' | 'videos' | 'audio' | 'documents' | 'other' {
  const ext = extOf(name)
  if (IMAGE_EXT.has(ext)) return 'images'
  if (VIDEO_EXT.has(ext)) return 'videos'
  if (AUDIO_EXT.has(ext)) return 'audio'
  if (DOC_EXT.has(ext)) return 'documents'
  return 'other'
}

function listProjectFiles(root: string, excludeDir?: string | null): string[] {
  const excluded = excludeDir ? resolve(excludeDir) : null
  const out: string[] = []
  const stack: string[] = [root]
  while (stack.length > 0) {
    const current = stack.pop() as string
    let names: string[]
    try {
      names = readdirSync(current)
    } catch {
      continue
    }
    for (const name of names) {
      const full = join(current, name)
      let st
      try {
        st = statSync(full)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue
        // 备份目标就在项目内时，绝不把备份目录再复制进备份（会自我递归膨胀）
        const resolvedFull = resolve(full)
        if (excluded && (resolvedFull === excluded || resolvedFull.startsWith(excluded + sep))) continue
        stack.push(full)
      } else if (st.isFile()) {
        if (current === root && SKIP_FILES.has(name)) continue
        out.push(full)
      }
    }
  }
  return out.sort()
}

/** target 是否严格在 root 之内（target === root 时返回 false） */
function isStrictlyInside(rootDir: string, target: string): boolean {
  const rel = relative(resolve(rootDir), resolve(target))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/** 文件规模戳：只用来判断「备份期间有没有人动过」，不参与身份认定 */
export interface BackupFileStamp {
  size: number
  mtimeMs: number
}

function inventoryOf(root: string, excludeDir?: string | null): Map<string, BackupFileStamp> {
  const out = new Map<string, BackupFileStamp>()
  for (const file of listProjectFiles(root, excludeDir)) {
    try {
      const st = statSync(file)
      out.set(toRel(root, file), { size: st.size, mtimeMs: st.mtimeMs })
    } catch {
      // 读不到就当它不在清单里：after 会把它记成 removed，不会静默
    }
  }
  return out
}

/** 复制前后差异（U14-18）：新增 / 修改 / 删除都是「备份期间有写入」的证据 */
export function diffInventory(
  before: Map<string, BackupFileStamp>,
  after: Map<string, BackupFileStamp>,
): BackupChangedFile[] {
  const out: BackupChangedFile[] = []
  for (const [relPath, stamp] of after) {
    const prev = before.get(relPath)
    if (!prev) out.push({ relPath, kind: 'added' })
    else if (prev.size !== stamp.size || prev.mtimeMs !== stamp.mtimeMs) {
      out.push({ relPath, kind: 'modified' })
    }
  }
  for (const relPath of before.keys()) {
    if (!after.has(relPath)) out.push({ relPath, kind: 'removed' })
  }
  return out.sort((a, b) => a.relPath.localeCompare(b.relPath))
}

interface ReferencedFile {
  relPath: string
  bizId: string | null
  sha256: string | null
}

/**
 * 从**数据库快照**里读引用清单（`doc_media_file`，守则 4：认识 path 只当别名，
 * 身份仍是 content_hash）。表不存在 / 老工程 → 空清单，不编造。
 */
function referencedFilesOf(dbFile: string): ReferencedFile[] {
  const db = new DatabaseSync(dbFile, { readOnly: true })
  try {
    const table = db.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'doc_media_file'`,
    ).get() as { name?: string } | undefined
    if (!table) return []
    const cols = new Set(
      (db.prepare('PRAGMA table_info(doc_media_file)').all() as Record<string, unknown>[])
        .map((r) => String(r.name ?? '')),
    )
    if (!cols.has('rel_path')) return []
    const select = ['biz_id', 'rel_path', 'sha256'].filter((c) => cols.has(c))
    const where = cols.has('lifecycle')
      ? `WHERE lifecycle <> 'deleted' AND rel_path IS NOT NULL AND rel_path <> ''`
      : `WHERE rel_path IS NOT NULL AND rel_path <> ''`
    const rows = db.prepare(`SELECT ${select.join(', ')} FROM doc_media_file ${where}`)
      .all() as Record<string, unknown>[]
    const seen = new Set<string>()
    const out: ReferencedFile[] = []
    for (const row of rows) {
      const relPath = String(row.rel_path ?? '')
        .replace(/\\/g, '/')
        .replace(/^\.?\/+/, '')
        .trim()
      if (!relPath || seen.has(relPath)) continue
      seen.add(relPath)
      out.push({
        relPath,
        bizId: row.biz_id === undefined || row.biz_id === null ? null : String(row.biz_id),
        sha256: row.sha256 === undefined || row.sha256 === null ? null : String(row.sha256),
      })
    }
    return out
  } finally {
    try { db.close() } catch { /* 已关闭 */ }
  }
}

/**
 * 仅测试用：每复制完一个文件回调一次，用来确定性地模拟「备份进行中有人写入」。
 * 生产代码不设置它（与 `setDpapiBackendForTest` 同一模式）。
 */
type BackupCopyHook = (event: {
  originalPath: string
  index: number
  total: number
}) => void | Promise<void>

let copyHookForTest: BackupCopyHook | null = null

export function setBackupCopyHookForTest(hook: BackupCopyHook | null): void {
  copyHookForTest = hook
}

/**
 * 仅测试用：每恢复一个文件回调一次，用来确定性地模拟「恢复中途失败」。
 * 生产代码不设置它（与 `setBackupCopyHookForTest` 同一模式）。
 */
type RestoreCopyHook = (event: {
  originalPath: string
  index: number
  total: number
}) => void

let restoreHookForTest: RestoreCopyHook | null = null

export function setRestoreCopyHookForTest(hook: RestoreCopyHook | null): void {
  restoreHookForTest = hook
}

/**
 * 恢复失败时保留的诊断目录命名：`<目标目录>.failed-<毫秒时间戳>`（重名时带 `-<uuid8>`）。
 * 只有这个形状的目录允许被「清理诊断目录」删除 —— 备份包本身不匹配，永远走不到删除分支。
 */
const FAILED_RESTORE_RE = /^(.+)\.failed-(\d{10,})(?:-[0-9a-f]{8})?$/

function integrityOf(dbFile: string): string {  const db = new DatabaseSync(dbFile, { readOnly: true })
  try {
    const row = db.prepare('PRAGMA integrity_check').get() as Record<string, unknown> | undefined
    return String(row?.integrity_check ?? '')
  } finally {
    try { db.close() } catch { /* 已关闭 */ }
  }
}

/**
 * 用 SQLite Backup API 生成一致性快照，并当场校验。
 *
 * U14-18：先做一次 `wal_checkpoint(TRUNCATE)`（短暂的写屏障 —— 把已提交的 WAL
 * 页收回主库并截断；别的连接在写时 busy=1，只记录不阻断），再交给 Backup API
 * 取只读快照。checkpoint 不是必须成功：Backup API 本身读的是同一个连接的一致视图。
 */
async function snapshotDatabase(srcDb: string, destDb: string): Promise<BackupDatabaseInfo> {
  mkdirSync(dirname(destDb), { recursive: true })
  const db = openDb(srcDb)
  try {
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } catch {
      // 有别的连接正在写：快照仍然一致，只是这次没能截断 WAL
    }
    await sqliteBackup(db, destDb)
  } finally {
    try { db.close() } catch { /* 已关闭 */ }
  }
  const integrity = integrityOf(destDb)
  if (integrity !== 'ok') {
    throw new Error(`数据库快照完整性校验失败：${integrity || '无法读取'}`)
  }
  return {
    file: destDb.split(sep).join('/'),
    size: statSync(destDb).size,
    sha256: sha256File(destDb),
    integrity,
  }
}

function readProjectMeta(root: string): { projectId: string; projectName: string } {
  let projectId = ''
  try {
    projectId = readManifest(root)?.entityId ?? ''
  } catch {
    projectId = ''
  }
  if (!projectId) throw new Error('项目缺少 manifest.json 或 entityId，无法确定项目 ID')
  let projectName = basename(root)
  try {
    const db = new DatabaseSync(join(root, 'project.db'), { readOnly: true })
    try {
      const row = db.prepare('SELECT name FROM project WHERE id = 1').get() as { name?: string } | undefined
      if (row?.name?.trim()) projectName = row.name.trim()
    } finally {
      db.close()
    }
  } catch {
    // 名称读不到就退回目录名
  }
  return { projectId, projectName }
}

function backupInfoText(manifest: BackupManifest): string {
  return [
    '寻意 · 短剧工作台 · 项目备份',
    `项目：${manifest.projectName ?? ''}`,
    `项目 ID：${manifest.projectId ?? ''}`,
    `备份时间：${manifest.createdAt}`,
    `软件版本：${manifest.appVersion}`,
    `格式版本：${manifest.formatVersion}`,
    `文件数量：${manifest.fileCount}`,
    `数据库：${manifest.database.file}（${manifest.database.integrity}）`,
    `一致性：${manifest.consistency
      ? (manifest.consistency.status === 'consistent'
        ? '一致（引用清单全部按 sha256 校验通过，复制期间无写入）'
        : `部分一致（引用 ${manifest.consistency.referencedFiles} 个，缺失 ${manifest.consistency.missingFiles.length} 个，复制期间变化 ${manifest.consistency.changedFiles.length} 个 —— 详见 manifest.json）`)
      : '未记录（旧格式备份）'}`,
    '',
    '本备份不含 API Key、Windows 安全凭据或可重建缓存。',
    '',
  ].join('\n')
}

function backupRootOf(backupPath: string): string {
  const p = resolve(backupPath)
  try {
    if (statSync(p).isFile()) {
      return dirname(p)
    }
  } catch {
    // 不存在 → 当作目录
  }
  return p
}

function readBackupManifest(backupRoot: string): BackupManifest {
  const file = join(backupRoot, MANIFEST_NAME)
  if (!existsSync(file)) throw new Error(`备份包缺少 ${MANIFEST_NAME}：${backupRoot}`)
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as BackupManifest
  if (!parsed || typeof parsed !== 'object' || !parsed.database) {
    throw new Error(`备份清单格式不对：${file}`)
  }
  return parsed
}

/**
 * 检查备份包（不依赖备份记录）。
 * 文件被移动或删除 → 报「备份文件不可用」；校验失败 → 阻止恢复。
 */
export function checkBackup(backupPath: string): BackupCheckResult {
  const backupRoot = backupRootOf(backupPath)
  const errors: string[] = []
  let manifest: BackupManifest | null = null
  try {
    manifest = readBackupManifest(backupRoot)
  } catch (e) {
    return {
      ok: false,
      path: backupRoot,
      formatVersion: 0,
      appVersion: null,
      projectId: null,
      projectName: null,
      createdAt: null,
      databaseOk: false,
      fileCount: 0,
      errors: [(e as Error).message],
      consistency: 'unknown',
      warnings: [],
      referencedFiles: 0,
      verifiedFiles: 0,
      missingFiles: [],
      changedFiles: [],
    }
  }
  const m = manifest
  const formatVersion = Number(m.formatVersion ?? 0)
  if (!Number.isInteger(formatVersion) || formatVersion <= 0) errors.push('备份格式版本缺失')
  else if (formatVersion > BACKUP_FORMAT_VERSION) errors.push(`备份格式版本过新：${formatVersion}`)

  let databaseOk = false
  try {
    const dbFile = safeJoin(backupRoot, m.database.file)
    if (!existsSync(dbFile)) {
      errors.push('备份数据库文件不存在')
    } else {
      const size = statSync(dbFile).size
      if (m.database.size !== undefined && Number(m.database.size) !== size) {
        errors.push('备份数据库大小与清单不一致')
      }
      const hash = sha256File(dbFile)
      if (m.database.sha256 && hash !== m.database.sha256) {
        errors.push('备份数据库校验值不一致')
      }
      const integrity = integrityOf(dbFile)
      databaseOk = integrity === 'ok'
      if (!databaseOk) errors.push(`备份数据库完整性校验失败：${integrity || '无法读取'}`)
    }
  } catch (e) {
    errors.push(`备份数据库读取失败：${(e as Error).message}`)
  }

  const files = Array.isArray(m.files) ? m.files : []
  for (const entry of files) {
    try {
      const file = safeJoin(backupRoot, entry.path)
      if (!existsSync(file)) {
        errors.push(`备份文件缺失：${entry.path}`)
        continue
      }
      if (statSync(file).size !== entry.size) {
        errors.push(`备份文件大小不一致：${entry.path}`)
        continue
      }
      if (sha256File(file) !== entry.sha256) {
        errors.push(`备份文件校验值不一致：${entry.path}`)
      }
    } catch (e) {
      errors.push(`备份文件校验失败：${entry.path}（${(e as Error).message}）`)
    }
  }

  // U14-18：清单里的一致性结论必须原样带回界面，不许把「部分一致」当「有效」
  const warnings: string[] = []
  const missingFiles: string[] = []
  const changedFiles: string[] = []
  let referencedFiles = 0
  let verifiedFiles = 0
  let consistency: 'consistent' | 'partial' | 'unknown' = 'unknown'
  const recorded = m.consistency
  if (!recorded) {
    warnings.push('备份清单没有一致性记录（旧格式备份）：无法证明数据库引用清单齐全')
  } else {
    consistency = recorded.status === 'partial' ? 'partial' : 'consistent'
    referencedFiles = Number(recorded.referencedFiles ?? 0)
    verifiedFiles = Number(recorded.verifiedFiles ?? 0)
    if (Array.isArray(recorded.missingFiles)) {
      for (const item of recorded.missingFiles) {
        const rel = String((item as BackupMissingFile | undefined)?.relPath ?? '').trim()
        if (rel) missingFiles.push(rel)
      }
    }
    if (Array.isArray(recorded.changedFiles)) {
      for (const item of recorded.changedFiles) {
        const rel = String((item as BackupChangedFile | undefined)?.relPath ?? '').trim()
        if (rel) changedFiles.push(rel)
      }
    }
    const checkedFiles = Number(recorded.checkedFiles ?? NaN)
    if (!Number.isFinite(checkedFiles)) {
      errors.push('备份清单缺少「包内核对文件数」')
    } else if (checkedFiles !== files.length) {
      errors.push(`备份清单记录的文件数（${checkedFiles}）与实际清单（${files.length}）不一致`)
    }
    if (verifiedFiles > referencedFiles) {
      errors.push('备份清单的引用文件核对数超过引用清单条数')
    }
    if (consistency === 'partial') {
      warnings.push(
        `备份部分一致：数据库引用 ${referencedFiles} 个文件，缺失 ${missingFiles.length} 个，`
        + `复制期间变化 ${changedFiles.length} 个；恢复后可能缺少素材或与数据库登记不一致`,
      )
      if (missingFiles.length > 0) {
        warnings.push(`缺失文件：${missingFiles.slice(0, 5).join('、')}${missingFiles.length > 5 ? ' 等' : ''}`)
      }
      if (changedFiles.length > 0) {
        warnings.push(`复制期间变化的文件：${changedFiles.slice(0, 5).join('、')}${changedFiles.length > 5 ? ' 等' : ''}`)
      }
    }
  }

  return {
    ok: errors.length === 0 && databaseOk,
    path: backupRoot,
    formatVersion,
    appVersion: m.appVersion ?? null,
    projectId: m.projectId ?? null,
    projectName: m.projectName ?? null,
    createdAt: m.createdAt ?? null,
    databaseOk,
    fileCount: files.length,
    errors,
    consistency,
    warnings,
    referencedFiles,
    verifiedFiles,
    missingFiles,
    changedFiles,
  }
}

function writeManifest(dir: string, manifest: BackupManifest): void {
  writeFileSync(join(dir, MANIFEST_NAME), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
}

/**
 * 备份目标目录：用户选了就用；没选时按调用方给的**默认目录**回退。
 *   · 项目备份 → `<项目根>/backups`（跟随项目走）
 *   · 全局备份 → `<dataDir>/backups`（全局数据仍归应用数据目录）
 * 迁移前的 `<项目根>/.backup/` 不参与，保持历史兼容。
 */
function backupTargetDir(targetDir: string | undefined, fallbackDir: string): string {
  const target = targetDir?.trim() || fallbackDir
  if (!isAbsolute(target)) throw new Error(`备份目标目录必须是绝对路径：${target}`)
  mkdirSync(target, { recursive: true })
  return target
}

function recordOf(
  kind: 'project' | 'global',
  path: string,
  dir: string,
  manifest: BackupManifest,
  verifyStatus: BackupVerifyStatus = 'valid',
): BackupRecord {
  return {
    id: `bk-${kind}-${stampOf()}-${randomUUID().slice(0, 8)}`,
    kind,
    projectId: manifest.projectId,
    projectName: manifest.projectName,
    projectPath: kind === 'project' ? dir : null,
    path,
    createdAt: Date.now(),
    sizeBytes: dirBytes(path),
    verifyStatus,
    formatVersion: manifest.formatVersion,
  }
}

/**
 * 项目备份（完整项目：数据库 + 正式素材 + 项目配置；不含缓存/凭据）。
 *
 * U14-18 一致性流程（顺序不可换）：
 *   ① WAL checkpoint + SQLite Backup API 取只读快照；
 *   ② 从**快照库**读引用清单（doc_media_file）；
 *   ③ 记录项目文件清单（路径 / size / mtime）；
 *   ④ 逐个复制；引用文件按登记 sha256 校验，不一致 → 整包作废；
 *   ⑤ 引用清单里磁盘上找不到的文件 → 进 manifest.missingFiles；
 *   ⑥ 重新取一遍清单与 ③ 比对 → 复制期间新增/修改/删除 → manifest.changedFiles；
 *   ⑦ ⑤⑥ 任一非空 → 备份标记「部分一致」，写进清单并让记录状态为 partial —— 不静默。
 */
export async function createProjectBackup(input: {
  root: string
  targetDir?: string
}): Promise<BackupRunResult> {
  emitSettingsProgress({
    kind: 'backupProject',
    phase: 'prepare',
    done: 0,
    total: null,
    message: '正在检查项目并准备备份',
  })
  const root = resolve(String(input.root ?? '').trim())
  if (!root || !existsSync(root)) throw new Error(`项目目录不存在：${root}`)
  if (!existsSync(join(root, 'project.db'))) throw new Error(`项目缺少 project.db：${root}`)
  const meta = readProjectMeta(root)
  // 没给 targetDir → 回退项目内 `<root>/backups`（不再落到全局 dataDir/backups）
  const target = backupTargetDir(input.targetDir, join(root, BACKUPS_ROOT))
  if (resolve(target) === root) throw new Error('备份目标目录不能是项目根目录本身')
  // 目标在项目内时，清单必须绕开它（否则新备份会把旧备份再复制一遍）
  const excludeDir = isStrictlyInside(root, target) ? target : null
  const finalDir = uniqueDir(join(target, `${safeName(meta.projectName)}_备份_${stampOf()}`))
  const staging = `${finalDir}.partial-${Date.now()}`
  mkdirSync(staging, { recursive: true })
  try {
    emitSettingsProgress({
      kind: 'backupProject',
      phase: 'snapshot',
      done: 0,
      total: null,
      message: '正在生成数据库快照',
    })
    const database = await snapshotDatabase(join(root, 'project.db'), join(staging, 'database', 'project.db'))
    database.file = 'database/project.db'
    // 引用清单读的是快照库：数据库与文件清单对应同一个时间点
    const snapshotDb = join(staging, 'database', 'project.db')
    const referenced = referencedFilesOf(snapshotDb)
    const refByPath = new Map(referenced.map((ref) => [ref.relPath, ref]))
    const inventoryBefore = inventoryOf(root, excludeDir)
    const listing = listProjectFiles(root, excludeDir)
    emitSettingsProgress({
      kind: 'backupProject',
      phase: 'copy',
      done: 0,
      total: listing.length,
      message: `准备复制 ${listing.length} 个文件`,
    })
    // 快照后的路径字段要相对备份根
    const files: BackupFileEntry[] = []
    const copied = new Set<string>()
    let verifiedFiles = 0
    for (const [index, file] of listing.entries()) {
      const originalPath = toRel(root, file)
      const destRel = `files/${categoryOf(file)}/${originalPath}`
      const dest = safeJoin(staging, destRel)
      mkdirSync(dirname(dest), { recursive: true })
      try {
        copyFileSync(file, dest)
      } catch (e) {
        // 复制前一刻被别处删掉：记成「复制期间删除」，由下面的差异检测标记，不中断整包
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw e
      }
      const sha = sha256File(dest)
      files.push({
        path: destRel,
        originalPath,
        size: statSync(dest).size,
        sha256: sha,
      })
      copied.add(originalPath)
      const ref = refByPath.get(originalPath)
      if (ref) {
        if (ref.sha256 && sha !== ref.sha256) {
          throw new Error(
            `素材内容与数据库登记的 content_hash 不一致，备份作废：${originalPath}`
            + `（数据库 ${ref.sha256.slice(0, 12)}… / 磁盘 ${sha.slice(0, 12)}…）`,
          )
        }
        verifiedFiles += 1
      }
      await copyHookForTest?.({ originalPath, index, total: listing.length })
      emitSettingsProgress({
        kind: 'backupProject',
        phase: 'copy',
        done: files.length,
        total: listing.length,
        message: `正在复制：${originalPath}`,
      })
    }
    emitSettingsProgress({
      kind: 'backupProject',
      phase: 'finalize',
      done: files.length,
      total: listing.length,
      message: '正在写入备份清单并校验',
    })
    const missingFiles: BackupMissingFile[] = []
    for (const ref of referenced) {
      if (!copied.has(ref.relPath)) missingFiles.push({ relPath: ref.relPath, bizId: ref.bizId })
    }
    const changedFiles = diffInventory(inventoryBefore, inventoryOf(root, excludeDir))
    const consistency: BackupConsistencyInfo = {
      status: missingFiles.length > 0 || changedFiles.length > 0 ? 'partial' : 'consistent',
      referencedFiles: referenced.length,
      verifiedFiles,
      missingFiles,
      changedFiles,
      checkedFiles: files.length,
      verifiedAt: new Date().toISOString(),
    }
    const manifest: BackupManifest = {
      formatVersion: BACKUP_FORMAT_VERSION,
      kind: 'project',
      appVersion: getAppMeta().version,
      createdAt: new Date().toISOString(),
      projectId: meta.projectId,
      projectName: meta.projectName,
      database,
      fileCount: files.length,
      files,
      consistency,
    }
    writeManifest(staging, manifest)
    writeFileSync(join(staging, 'backup-info.txt'), backupInfoText(manifest), 'utf8')
    renameSync(staging, finalDir)
    const check = checkBackup(finalDir)
    const verifyStatus: BackupVerifyStatus = !check.ok
      ? 'invalid'
      : check.consistency === 'partial' ? 'partial' : 'valid'
    const record = insertBackupRecord(recordOf('project', finalDir, root, manifest, verifyStatus))
    if (verifyStatus !== 'valid') updateBackupVerifyStatus(record.id, verifyStatus)
    emitSettingsProgress({
      kind: 'backupProject',
      phase: 'done',
      done: files.length,
      total: listing.length,
      message: verifyStatus === 'valid'
        ? `项目备份完成：${finalDir}`
        : verifyStatus === 'partial'
          ? `项目备份已生成（部分一致，详见校验结果）：${finalDir}`
          : `项目备份已生成但校验未通过（详见校验结果）：${finalDir}`,
    })
    return { record: { ...record, verifyStatus }, check }
  } catch (e) {
    try { rmSync(staging, { recursive: true, force: true }) } catch { /* 残留交给诊断 */ }
    throw e
  }
}

/** 全局数据备份（app.db + app-settings.json + providers.json；无 Key / 无项目数据） */
export async function createGlobalBackup(input: {
  targetDir?: string
}, dataDir?: string): Promise<BackupRunResult> {
  emitSettingsProgress({
    kind: 'backupGlobal',
    phase: 'prepare',
    done: 0,
    total: null,
    message: '正在准备全局数据备份',
  })
  const base = dataDirOf(dataDir)
  // 全局备份仍落在应用数据目录的 backups/（与项目备份的 `<root>/backups` 分开）
  const target = backupTargetDir(input.targetDir, join(base, 'backups'))
  const finalDir = uniqueDir(join(target, `全局数据_备份_${stampOf()}`))
  const staging = `${finalDir}.partial-${Date.now()}`
  mkdirSync(staging, { recursive: true })
  try {
    emitSettingsProgress({
      kind: 'backupGlobal',
      phase: 'snapshot',
      done: 0,
      total: null,
      message: '正在生成全局数据库快照',
    })
    const database = await snapshotDatabase(registryDbPath(), join(staging, 'database', 'app.db'))
    database.file = 'database/app.db'
    const files: BackupFileEntry[] = []
    const candidates: { source: string; rel: string; original: string }[] = [
      { source: appSettingsFile(), rel: 'config/app-settings.json', original: 'app-settings.json' },
      { source: providersFile(), rel: 'config/providers.json', original: 'providers.json' },
    ]
    const plannedFiles = candidates.filter((item) => existsSync(item.source)).length
    emitSettingsProgress({
      kind: 'backupGlobal',
      phase: 'copy',
      done: 0,
      total: plannedFiles,
      message: `准备复制 ${plannedFiles} 个配置文件`,
    })
    const inventoryBefore = new Map<string, BackupFileStamp>()
    for (const item of candidates) {
      if (!existsSync(item.source)) continue
      try {
        const st = statSync(item.source)
        inventoryBefore.set(item.original, { size: st.size, mtimeMs: st.mtimeMs })
      } catch { /* 读不到就按不存在处理 */ }
    }
    for (const item of candidates) {
      if (!existsSync(item.source)) continue
      const dest = safeJoin(staging, item.rel)
      mkdirSync(dirname(dest), { recursive: true })
      copyFileSync(item.source, dest)
      files.push({
        path: item.rel,
        originalPath: item.original,
        size: statSync(dest).size,
        sha256: sha256File(dest),
      })
      emitSettingsProgress({
        kind: 'backupGlobal',
        phase: 'copy',
        done: files.length,
        total: plannedFiles,
        message: `正在复制：${item.original}`,
      })
    }
    // U14-18：全局数据虽小，复制期间被改写同样要标出来，不当「一致」
    const inventoryAfter = new Map<string, BackupFileStamp>()
    for (const item of candidates) {
      if (!existsSync(item.source)) continue
      try {
        const st = statSync(item.source)
        inventoryAfter.set(item.original, { size: st.size, mtimeMs: st.mtimeMs })
      } catch { /* 已消失 → after 缺这条，diff 记为 removed */ }
    }
    const changedFiles = diffInventory(inventoryBefore, inventoryAfter)
    const consistency: BackupConsistencyInfo = {
      status: changedFiles.length > 0 ? 'partial' : 'consistent',
      referencedFiles: 0,
      verifiedFiles: 0,
      missingFiles: [],
      changedFiles,
      checkedFiles: files.length,
      verifiedAt: new Date().toISOString(),
    }
    const manifest: BackupManifest = {
      formatVersion: BACKUP_FORMAT_VERSION,
      kind: 'global',
      appVersion: getAppMeta().version,
      createdAt: new Date().toISOString(),
      projectId: null,
      projectName: null,
      database,
      fileCount: files.length,
      files,
      consistency,
    }
    emitSettingsProgress({
      kind: 'backupGlobal',
      phase: 'finalize',
      done: files.length,
      total: plannedFiles,
      message: '正在写入全局备份清单并校验',
    })
    writeManifest(staging, manifest)
    writeFileSync(join(staging, 'backup-info.txt'), [
      '寻意 · 短剧工作台 · 全局数据备份',
      `备份时间：${manifest.createdAt}`,
      `软件版本：${manifest.appVersion}`,
      '',
      '本备份不含 API Key、Windows 安全凭据、项目数据库、项目媒体或缓存。',
      '',
    ].join('\n'), 'utf8')
    renameSync(staging, finalDir)
    const check = checkBackup(finalDir)
    const verifyStatus: BackupVerifyStatus = !check.ok
      ? 'invalid'
      : check.consistency === 'partial' ? 'partial' : 'valid'
    const record = insertBackupRecord(recordOf('global', finalDir, base, manifest, verifyStatus))
    if (verifyStatus !== 'valid') updateBackupVerifyStatus(record.id, verifyStatus)
    emitSettingsProgress({
      kind: 'backupGlobal',
      phase: 'done',
      done: files.length,
      total: plannedFiles,
      message: verifyStatus === 'valid'
        ? `全局数据备份完成：${finalDir}`
        : verifyStatus === 'partial'
          ? `全局数据备份已生成（部分一致，详见校验结果）：${finalDir}`
          : `全局数据备份已生成但校验未通过（详见校验结果）：${finalDir}`,
    })
    return { record: { ...record, verifyStatus }, check }
  } catch (e) {
    try { rmSync(staging, { recursive: true, force: true }) } catch { /* ignore */ }
    throw e
  }
}

function invalidBackupError(check: BackupCheckResult): Error {
  const err = new Error(`备份校验失败，未改动目标：${check.errors.join('；') || '未知原因'}`)
  ;(err as Error & { code?: string }).code = 'backupInvalid'
  return err
}

/** 恢复到新目录（V1.0 不覆盖已有项目） */
export async function restoreProjectBackup(input: {
  backupPath: string
  targetDir: string
}): Promise<RestoreResult> {
  const check = checkBackup(input.backupPath)
  if (!check.ok) throw invalidBackupError(check)
  const backupRoot = check.path
  const manifest = readBackupManifest(backupRoot)
  if (manifest.kind !== 'project') throw new Error('这不是项目备份包')
  const target = resolve(String(input.targetDir ?? '').trim())
  if (!target) throw new Error('恢复目标目录不能为空')
  if (!isAbsolute(target)) throw new Error(`恢复目标目录必须是绝对路径：${target}`)
  if (existsSync(target)) {
    const err = new Error(`目标目录已存在，V1.0 不提供覆盖恢复：${target}`)
    ;(err as Error & { code?: string }).code = 'targetExists'
    throw err
  }
  const staging = `${target}.restoring-${Date.now()}`
  mkdirSync(staging, { recursive: true })
  try {
    copyFileSync(safeJoin(backupRoot, manifest.database.file), join(staging, 'project.db'))
    if (integrityOf(join(staging, 'project.db')) !== 'ok') {
      throw new Error('恢复后的数据库完整性校验失败')
    }
    for (const [index, entry] of manifest.files.entries()) {
      const dest = safeJoin(staging, entry.originalPath)
      mkdirSync(dirname(dest), { recursive: true })
      copyFileSync(safeJoin(backupRoot, entry.path), dest)
      restoreHookForTest?.({
        originalPath: entry.originalPath,
        index,
        total: manifest.files.length,
      })
    }
    mkdirSync(dirname(target), { recursive: true })
    if (existsSync(target)) {
      const err = new Error(`目标目录已存在，未覆盖：${target}`)
      ;(err as Error & { code?: string }).code = 'targetExists'
      throw err
    }
    renameSync(staging, target)
    let message = '恢复完成'
    // U14-18：部分一致的备份允许恢复，但必须把缺失 / 变化带进结果，不许静默
    if (check.consistency === 'partial') {
      message += `（注意：备份部分一致 —— 缺失 ${check.missingFiles.length} 个引用文件、`
        + `复制期间变化 ${check.changedFiles.length} 个文件，恢复后请核对素材）`
    } else if (check.warnings.length > 0) {
      message += `（注意：${check.warnings.join('；')}）`
    }
    try {
      rememberProject({ path: target, name: manifest.projectName ?? basename(target) })
    } catch (e) {
      message += `（已恢复，但登记全局项目索引失败：${(e as Error).message}）`
    }
    return {
      ok: true,
      targetPath: target,
      projectId: manifest.projectId,
      restoredFiles: manifest.files.length,
      message,
    }
  } catch (e) {
    // U14-04：失败**不删**没写完的目标目录 —— 改名为 `.failed-<ts>` 保留现场（项目库、已复制文件），
    // 路径随错误返回给界面，由用户看过之后再显式清理。源备份包全程只读，这里不碰。
    const diagnostic = keepFailedRestore(target, staging)
    const cause = (e as Error)?.message ?? String(e)
    const err = new Error(
      diagnostic
        ? `${cause}（源备份未改动；恢复诊断目录已保留：${diagnostic}）`
        : `${cause}（源备份未改动）`,
    )
    ;(err as Error & { code?: string }).code = 'restoreFailed'
    ;(err as Error & { diagnosticPath?: string | null }).diagnosticPath = diagnostic
    throw err
  }
}

/**
 * U14-04：把恢复失败的半成品改名为 `.failed-<ts>`；改名失败就原样保留 `.restoring-*`。
 * 任何情况下都不在这里 `rmSync` —— 诊断信息比干净的目录重要。
 */
function keepFailedRestore(target: string, staging: string): string | null {
  try {
    if (!existsSync(staging)) return null
    const failed = `${target}.failed-${Date.now()}`
    const dest = existsSync(failed) ? `${failed}-${randomUUID().slice(0, 8)}` : failed
    renameSync(staging, dest)
    // 改名之后可能带 uuid 后缀，扫描时按前缀识别
    return dest
  } catch {
    return existsSync(staging) ? staging : null
  }
}

/** 允许清理的诊断目录名（含改名失败时保留的 `.restoring-` 半成品） */
function diagnosticDirOf(targetDir: string, name: string): RestoreDiagnosticInfo | null {
  const failed = FAILED_RESTORE_RE.exec(name)
  const restoring = /^(.+)\.restoring-(\d{10,})(?:-[0-9a-f]{8})?$/.exec(name)
  const matched = failed ?? restoring
  if (!matched) return null
  const path = join(dirname(resolve(targetDir)), name)
  if (!existsSync(path)) return null
  try {
    const st = statSync(path)
    if (!st.isDirectory()) return null
    // 有 manifest.json 的是有效备份包（哪怕被改成了 .failed-* 的名字）：不当诊断目录列出
    if (existsSync(join(path, MANIFEST_NAME))) return null
    return {
      path,
      targetDir: join(dirname(resolve(targetDir)), matched[1]),
      createdAt: Number(matched[2]),
      sizeBytes: dirBytes(path),
    }
  } catch {
    return null
  }
}

/**
 * U14-04：列出某个恢复目标留下的诊断目录（`<目标>.failed-*` / `<目标>.restoring-*`）。
 * 只读扫描；目标目录不必存在（恢复失败时它本来就不该存在）。
 */
export function listRestoreDiagnostics(targetDir: string): RestoreDiagnosticInfo[] {
  const raw = String(targetDir ?? '').trim()
  if (!raw || !isAbsolute(raw)) return []
  const abs = resolve(raw)
  let names: string[] = []
  try {
    names = readdirSync(dirname(abs))
  } catch {
    return []
  }
  const prefix = `${basename(abs)}.`
  const out: RestoreDiagnosticInfo[] = []
  for (const name of names) {
    if (!name.startsWith(prefix)) continue
    const info = diagnosticDirOf(abs, name)
    if (info) out.push(info)
  }
  return out.sort((a, b) => b.createdAt - a.createdAt)
}

/**
 * U14-04：用户确认后清理恢复诊断目录。
 *
 * 两条硬保护（「不得误删有效备份」）：
 *   ① 只接受 `<目标>.failed-<ts>` / `<目标>.restoring-<ts>` 形状的目录名；
 *   ② 目录里有 `manifest.json` 就是有效备份包，一律拒绝。
 */
export function cleanupRestoreDiagnostics(input: { path: string }): { path: string; removed: boolean } {
  const raw = String(input?.path ?? '').trim()
  if (!raw) throw new Error('诊断目录路径不能为空')
  if (!isAbsolute(raw)) throw new Error(`诊断目录必须是绝对路径：${raw}`)
  const target = resolve(raw)
  if (dirname(target) === target) throw new Error(`拒绝清理磁盘根目录：${target}`)
  const name = basename(target)
  if (!FAILED_RESTORE_RE.test(name) && !/\.restoring-\d{10,}(?:-[0-9a-f]{8})?$/.test(name)) {
    const err = new Error(`拒绝清理：这不是恢复诊断目录（只清理 <目标>.failed-<时间戳>）：${target}`)
    ;(err as Error & { code?: string }).code = 'notDiagnosticDir'
    throw err
  }
  if (!existsSync(target)) return { path: target, removed: false }
  if (!statSync(target).isDirectory()) {
    const err = new Error(`拒绝清理：诊断路径不是目录：${target}`)
    ;(err as Error & { code?: string }).code = 'notDiagnosticDir'
    throw err
  }
  if (existsSync(join(target, MANIFEST_NAME))) {
    const err = new Error(`拒绝清理：该目录含 ${MANIFEST_NAME}，是有效备份包，不是恢复诊断目录：${target}`)
    ;(err as Error & { code?: string }).code = 'protectedBackup'
    throw err
  }
  rmSync(target, { recursive: true, force: true })
  return { path: target, removed: true }
}

/** 全局数据恢复：先校验，失败不覆盖；用恢复前快照兜底 */
export async function restoreGlobalBackup(input: {
  backupPath: string
}): Promise<RestoreResult> {
  const check = checkBackup(input.backupPath)
  if (!check.ok) throw invalidBackupError(check)
  const backupRoot = check.path
  const manifest = readBackupManifest(backupRoot)
  if (manifest.kind !== 'global') throw new Error('这不是全局数据备份包')
  const base = dataDirOf()
  const before = `.before-restore-${stampOf()}`
  const dbTarget = registryDbPath()
  const dbSnapshot = `${dbTarget}${before}`
  mkdirSync(dirname(dbTarget), { recursive: true })
  if (existsSync(dbTarget)) copyFileSync(dbTarget, dbSnapshot)
  const written: { target: string; backup: string | null }[] = []
  const put = (source: string, target: string): void => {
    const temp = `${target}.restore-tmp-${Date.now()}`
    copyFileSync(source, temp)
    let prior: string | null = null
    if (existsSync(target)) {
      prior = `${target}${before}`
      copyFileSync(target, prior)
    }
    renameSync(temp, target)
    written.push({ target, backup: prior })
  }
  try {
    put(safeJoin(backupRoot, manifest.database.file), dbTarget)
    // 旧 WAL/SHM 不能跟新库混用：它们记录的是旧库的页
    for (const suffix of ['-wal', '-shm']) {
      try { rmSync(`${dbTarget}${suffix}`, { force: true }) } catch { /* ignore */ }
    }
    for (const entry of manifest.files) {
      if (entry.originalPath === 'app-settings.json') {
        put(safeJoin(backupRoot, entry.path), appSettingsFile())
      } else if (entry.originalPath === 'providers.json') {
        put(safeJoin(backupRoot, entry.path), providersFile())
      }
    }
  } catch (e) {
    // 回滚已写入的文件
    for (const item of written.reverse()) {
      try {
        if (item.backup && existsSync(item.backup)) copyFileSync(item.backup, item.target)
      } catch { /* 回滚失败保留快照供诊断 */ }
    }
    try {
      if (existsSync(dbSnapshot)) copyFileSync(dbSnapshot, dbTarget)
    } catch { /* ignore */ }
    // U14-04：全局恢复失败也要说清保留了哪些东西 —— 恢复前快照与已写文件的回滚副本都在
    const err = new Error(
      `全局数据恢复失败：${(e as Error).message}`
      + `（已尝试用恢复前快照回滚；快照保留：${dbSnapshot}）`,
    )
    ;(err as Error & { code?: string }).code = 'restoreFailed'
    throw err
  }
  return {
    ok: true,
    targetPath: base,
    projectId: null,
    restoredFiles: manifest.files.length + 1,
    message: `全局数据已恢复；恢复前快照：${dbSnapshot}`,
  }
}

/** 备份记录列表（是否真的存在由 checkBackup 再查） */
export function backupExists(path: string): boolean {
  try {
    return existsSync(join(backupRootOf(path), MANIFEST_NAME))
  } catch {
    return false
  }
}
