/**
 * 存储与缓存统计（UI-14「存储与备份」）。
 *
 * 三类严格分开（`界面设计讨论15.txt:247-302`）：
 *   A 项目数据（项目库 / 素材 / 资料）
 *   B 应用全局数据（app.db / providers.json / app-settings.json / logs）
 *   C 可重建缓存（各项目的 `.cache/` 与 dataDir/cache）
 *
 * 清理只碰 C；不删除项目资料、正式生成结果、项目库。
 */

import { existsSync, lstatSync, readdirSync, rmSync, statSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import { getAppMeta } from '../app-meta.ts'
import { listProjects } from '../registry/store.ts'
import { documentsDefaultDir, effectiveDefaultProjectDir } from './app-settings.ts'
import { emitSettingsProgress } from './progress.ts'
import mainI18n from '../i18n.ts'

export interface CacheStats {
  totalBytes: number
  imageBytes: number
  videoBytes: number
  tempBytes: number
  fileCount: number
  dirs: string[]
}

export interface CacheCleanResult {
  freedBytes: number
  removed: number
  failed: number
  cache: CacheStats
}

export interface StorageUsageRow {
  key: 'project' | 'image' | 'video' | 'audio' | 'cache' | 'global'
  label: string
  bytes: number
}

export interface StorageInfo {
  defaultProjectDir: string
  defaultProjectDirIsCustom: boolean
  documentsDefaultDir: string
  disk: { totalBytes: number; freeBytes: number } | null
  usage: StorageUsageRow[]
  totalBytes: number
  cache: CacheStats
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff', '.avif'])
const VIDEO_EXT = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v', '.wmv'])
const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.opus'])

function dataDirOf(dir?: string): string {
  const base = dir ?? getAppMeta().dataDir
  if (!base) throw new Error(mainI18n.t('mainStorage.dataDirMissing'))
  return base
}

function extOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i < 0 ? '' : name.slice(i).toLowerCase()
}

interface WalkResult {
  path: string
  bytes: number
}

/** 递归列文件（跳过符号链接，避免环 / 越界） */
function walkFiles(root: string, skipDirNames: Set<string> = new Set()): WalkResult[] {
  const out: WalkResult[] = []
  if (!existsSync(root)) return out
  let rootStat
  try {
    rootStat = lstatSync(root)
  } catch {
    return out
  }
  if (!rootStat.isDirectory()) return out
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
        st = lstatSync(full)
      } catch {
        continue
      }
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) {
        if (skipDirNames.has(name)) continue
        stack.push(full)
      } else if (st.isFile()) {
        out.push({ path: full, bytes: st.size })
      }
    }
  }
  return out
}

export function projectCacheDir(root: string): string {
  return join(root, '.cache')
}

/** 缓存目录集合：每个已登记项目自己的 `.cache` + 应用级 cache 目录 */
export function cacheDirs(dir?: string): string[] {
  const out: string[] = []
  try {
    for (const row of listProjects()) {
      const p = projectCacheDir(row.path)
      if (existsSync(p)) out.push(p)
    }
  } catch {
    // 注册表读不到（数据库被占用等）→ 只统计应用级缓存
  }
  const appCache = join(dataDirOf(dir), 'cache')
  if (existsSync(appCache)) out.push(appCache)
  return out
}

export function cacheStats(dir?: string): CacheStats {
  const dirs = cacheDirs(dir)
  let imageBytes = 0
  let videoBytes = 0
  let tempBytes = 0
  let fileCount = 0
  for (const cacheDir of dirs) {
    for (const file of walkFiles(cacheDir)) {
      fileCount += 1
      const ext = extOf(file.path)
      if (IMAGE_EXT.has(ext)) imageBytes += file.bytes
      else if (VIDEO_EXT.has(ext)) videoBytes += file.bytes
      else tempBytes += file.bytes
    }
  }
  return {
    totalBytes: imageBytes + videoBytes + tempBytes,
    imageBytes,
    videoBytes,
    tempBytes,
    fileCount,
    dirs,
  }
}

/**
 * 清理缓存：只删缓存目录里的文件，目录本身保留。
 * 不删项目库 / 素材 / 生成结果（它们不在 `.cache` 下）。
 */
export function cleanCache(dir?: string): CacheCleanResult {
  const dirs = cacheDirs(dir)
  // 先数一遍要处理的文件，只用来报告真实总数；删除仍按原逻辑逐目录逐文件执行
  const total = dirs.reduce((sum, cacheDir) => sum + walkFiles(cacheDir).length, 0)
  emitSettingsProgress({
    kind: 'cleanCache',
    phase: 'prepare',
    done: 0,
    total,
    failed: 0,
    message: total > 0
      ? mainI18n.t('mainStorage.cleanPrepare', { count: total })
      : mainI18n.t('mainStorage.cleanEmpty'),
  })
  let freedBytes = 0
  let removed = 0
  let failed = 0
  for (const cacheDir of dirs) {
    for (const file of walkFiles(cacheDir)) {
      try {
        rmSync(file.path, { force: true })
        freedBytes += file.bytes
        removed += 1
      } catch {
        failed += 1
      }
      emitSettingsProgress({
        kind: 'cleanCache',
        phase: 'delete',
        done: removed,
        total,
        failed,
        message: mainI18n.t('mainStorage.cleanProcessed', { done: removed + failed, total }),
      })
    }
  }
  const cache = cacheStats(dir)
  emitSettingsProgress({
    kind: 'cleanCache',
    phase: failed === 0 ? 'done' : 'failed',
    done: removed,
    total,
    failed,
    message: failed === 0
      ? mainI18n.t('mainStorage.cleanDone', { removed })
      : mainI18n.t('mainStorage.cleanPartial', { removed, failed }),
  })
  return { freedBytes, removed, failed, cache }
}

function addUsage(map: Map<StorageUsageRow['key'], number>, key: StorageUsageRow['key'], bytes: number): void {
  map.set(key, (map.get(key) ?? 0) + bytes)
}

function categoriseFile(key: string, ext: string): StorageUsageRow['key'] {
  if (IMAGE_EXT.has(ext)) return 'image'
  if (VIDEO_EXT.has(ext)) return 'video'
  if (AUDIO_EXT.has(ext)) return 'audio'
  if (key.endsWith('.db') || key.endsWith('.db-wal') || key.endsWith('.db-shm')) return 'project'
  return 'project'
}

function diskOf(path: string): { totalBytes: number; freeBytes: number } | null {
  let probe = path
  while (probe && !existsSync(probe)) {
    const parent = join(probe, '..')
    if (parent === probe) break
    probe = parent
  }
  if (!probe || !existsSync(probe)) return null
  try {
    const st = statfsSync(probe)
    const block = Number(st.bsize)
    return {
      totalBytes: Number(st.blocks) * block,
      freeBytes: Number(st.bavail) * block,
    }
  } catch {
    return null
  }
}

export function storageInfo(dir?: string): StorageInfo {
  const base = dataDirOf(dir)
  const effective = effectiveDefaultProjectDir(dir)
  const usage = new Map<StorageUsageRow['key'], number>([
    ['project', 0],
    ['image', 0],
    ['video', 0],
    ['audio', 0],
    ['cache', 0],
    ['global', 0],
  ])

  // A 项目数据：已登记项目（跳过可重建缓存与回收站/旧备份）
  try {
    for (const row of listProjects()) {
      const root = row.path
      if (!root || !existsSync(root)) continue
      for (const file of walkFiles(root, new Set(['.cache', '_回收站', '.backup']))) {
        addUsage(usage, categoriseFile(file.path.toLowerCase(), extOf(file.path)), file.bytes)
      }
    }
  } catch {
    // 注册表异常不阻塞设置页
  }

  // C 缓存
  const cache = cacheStats(dir)
  usage.set('cache', cache.totalBytes)

  // B 全局数据：dataDir 下（跳过 logs? 日志也是全局数据，计入）
  for (const file of walkFiles(base, new Set(['cache']))) {
    if (file.path.startsWith(join(base, 'logs'))) {
      addUsage(usage, 'global', file.bytes)
      continue
    }
    addUsage(usage, 'global', file.bytes)
  }

  const rows: StorageUsageRow[] = [
    { key: 'project', label: mainI18n.t('mainStorage.usage.project'), bytes: usage.get('project') ?? 0 },
    { key: 'image', label: mainI18n.t('mainStorage.usage.image'), bytes: usage.get('image') ?? 0 },
    { key: 'video', label: mainI18n.t('mainStorage.usage.video'), bytes: usage.get('video') ?? 0 },
    { key: 'audio', label: mainI18n.t('mainStorage.usage.audio'), bytes: usage.get('audio') ?? 0 },
    { key: 'cache', label: mainI18n.t('mainStorage.usage.cache'), bytes: usage.get('cache') ?? 0 },
    { key: 'global', label: mainI18n.t('mainStorage.usage.global'), bytes: usage.get('global') ?? 0 },
  ]
  const totalBytes = rows.reduce((sum, r) => sum + r.bytes, 0)

  return {
    defaultProjectDir: effective.path,
    defaultProjectDirIsCustom: effective.isCustom,
    documentsDefaultDir: documentsDefaultDir(),
    disk: diskOf(effective.path || base),
    usage: rows,
    totalBytes,
    cache,
  }
}

/** 目录占用（备份/恢复诊断用） */
export function dirBytes(root: string): number {
  return walkFiles(root).reduce((sum, f) => sum + f.bytes, 0)
}

/** 目录是否存在且是目录（备份目标校验用） */
export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}
