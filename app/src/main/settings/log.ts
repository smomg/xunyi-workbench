/**
 * 应用日志 —— `<dataDir>/logs/app-YYYY-MM-DD.log`（UI-14 日志与诊断）。
 *
 * 三条硬规矩（UI-14 912-927）：
 *   ① 不记录 API Key / Authorization / 密码 / 凭据；
 *   ② 不默认写完整提示词、剧本等用户创作内容；
 *   ③ 一条一行、按天滚动，读取默认只取最近 500 条。
 * U14-06：单文件超过 10 MB 时按 `app-YYYY-MM-DD.N.log` 轮转；保留最近 30 天，
 * 清理只碰 `logs/` 下的日志文件，绝不删项目库或正式素材。
 *
 * 日志是**应用级**的，不进项目库。
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { getAppMeta } from '../app-meta.ts'
import { LOG_LEVEL_ORDER, readAppSettings, type LogLevel } from './app-settings.ts'
import { sanitizeLogText } from '../util/redact.ts'
import mainI18n from '../i18n.ts'

export const LOG_DIR_NAME = 'logs'
const LOG_FILE_RE = /^app-(\d{4})-(\d{2})-(\d{2})(?:\.(\d+))?\.log$/
export const MAX_LOG_FILE_BYTES = 10 * 1024 * 1024
export const LOG_RETENTION_DAYS = 30

export interface LogEntry {
  at: number
  time: string
  level: LogLevel
  module: string
  message: string
}

export interface LogStats {
  dir: string
  fileCount: number
  bytes: number
  latestAt: number | null
  status: 'ok' | 'empty' | 'error'
}

function dataDirOf(dir?: string): string {
  const base = dir ?? getAppMeta().dataDir
  if (!base) throw new Error(mainI18n.t('mainStorage.dataDirMissing'))
  return base
}

export function logsDir(dir?: string): string {
  return join(dataDirOf(dir), LOG_DIR_NAME)
}

/** 日志目录必须在（UI-14 要求显示当前日志目录；测试也要能验存在） */
export function ensureLogsDir(dir?: string): string {
  const dirPath = logsDir(dir)
  mkdirSync(dirPath, { recursive: true })
  return dirPath
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function dayStamp(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * U14-06：当前可写的日志文件。当天文件超过 10 MB 就换到 `.1.log`、`.2.log` …
 * 轮转文件仍走同一天目录，读取 / 导出都按文件名匹配。
 */
function writableLogFilePath(at: number, dir?: string): string {
  const dirPath = ensureLogsDir(dir)
  const base = `app-${dayStamp(at)}`
  const candidates = [join(dirPath, `${base}.log`)]
  for (let n = 1; n <= 999; n += 1) candidates.push(join(dirPath, `${base}.${n}.log`))
  for (const path of candidates) {
    try {
      if (!existsSync(path)) return path
      if (statSync(path).size < MAX_LOG_FILE_BYTES) return path
    } catch {
      return path
    }
  }
  return candidates[candidates.length - 1]
}

let lastCleanupDay = ''

/** U14-06：按保留天数清理过期日志（每天最多跑一次；只删 logs/ 下匹配日志名的文件） */
function cleanupOldLogs(at: number, dir?: string): void {
  const today = dayStamp(at)
  if (lastCleanupDay === today) return
  lastCleanupDay = today
  const dirPath = ensureLogsDir(dir)
  const cutoff = new Date(at)
  cutoff.setHours(0, 0, 0, 0)
  cutoff.setDate(cutoff.getDate() - LOG_RETENTION_DAYS)
  let names: string[] = []
  try {
    names = readdirSync(dirPath)
  } catch {
    return
  }
  for (const name of names) {
    const m = LOG_FILE_RE.exec(name)
    if (!m) continue
    const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    if (day.getTime() < cutoff.getTime()) {
      try { unlinkSync(join(dirPath, name)) } catch { /* 单个文件删不掉不影响后续写入 */ }
    }
  }
}

/** 写一行；低于当前级别的不写 */
export function appendLog(
  level: LogLevel,
  module: string,
  message: string,
  dir?: string,
  at = Date.now(),
): boolean {
  try {
    const configured = readAppSettings(dir).logLevel
    if (LOG_LEVEL_ORDER[level] < LOG_LEVEL_ORDER[configured]) return false
    const mod = sanitizeLogText(module, 64).replace(/[\t]/g, ' ') || 'app'
    const text = sanitizeLogText(message)
    cleanupOldLogs(at, dir)
    appendFileSync(writableLogFilePath(at, dir), `${new Date(at).toISOString()}\t${level}\t${mod}\t${text}\n`, 'utf8')
    return true
  } catch {
    // 日志写不进不能影响业务
    return false
  }
}

export function logInfo(module: string, message: string, dir?: string): boolean {
  return appendLog('INFO', module, message, dir)
}

export function logWarn(module: string, message: string, dir?: string): boolean {
  return appendLog('WARN', module, message, dir)
}

export function logError(module: string, message: string, dir?: string): boolean {
  return appendLog('ERROR', module, message, dir)
}

/** 日志文件（新→旧） */
export function listLogFiles(dir?: string): { name: string; path: string; bytes: number; mtimeMs: number }[] {
  const dirPath = ensureLogsDir(dir)
  let names: string[] = []
  try {
    names = readdirSync(dirPath)
  } catch {
    return []
  }
  const files = names
    .filter((n) => LOG_FILE_RE.test(n))
    .map((name) => {
      const path = join(dirPath, name)
      try {
        const st = statSync(path)
        return { name, path, bytes: st.size, mtimeMs: st.mtimeMs }
      } catch {
        return null
      }
    })
    .filter((f): f is { name: string; path: string; bytes: number; mtimeMs: number } => f !== null)
  return files.sort((a, b) => b.name.localeCompare(a.name))
}

export function logStats(dir?: string): LogStats {
  const dirPath = ensureLogsDir(dir)
  const files = listLogFiles(dir)
  if (files.length === 0) {
    return { dir: dirPath, fileCount: 0, bytes: 0, latestAt: null, status: 'empty' }
  }
  let bytes = 0
  let latest = 0
  for (const f of files) {
    bytes += f.bytes
    latest = Math.max(latest, f.mtimeMs)
  }
  return { dir: dirPath, fileCount: files.length, bytes, latestAt: latest, status: 'ok' }
}

function parseLine(line: string): LogEntry | null {
  const first = line.indexOf('\t')
  if (first < 0) return null
  const second = line.indexOf('\t', first + 1)
  if (second < 0) return null
  const third = line.indexOf('\t', second + 1)
  if (third < 0) return null
  const iso = line.slice(0, first)
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return null
  const level = line.slice(first + 1, second)
  if (level !== 'INFO' && level !== 'WARN' && level !== 'ERROR') return null
  return {
    at,
    time: iso,
    level,
    module: line.slice(second + 1, third),
    message: line.slice(third + 1),
  }
}

export interface ReadLogOptions {
  level?: LogLevel
  keyword?: string
  limit?: number
  /** 只返回 at >= sinceAt 的记录（界面「时间范围」换算出 epoch ms；不传 = 不限） */
  sinceAt?: number
}

/** 读最近日志：默认最近 500 条，新→旧 */
export function readLogs(options: ReadLogOptions = {}, dir?: string): LogEntry[] {
  const limit = Math.min(Math.max(Math.floor(options.limit ?? 500), 1), 2_000)
  const keyword = String(options.keyword ?? '').trim().toLowerCase()
  const sinceAt = Number(options.sinceAt ?? 0) > 0 ? Number(options.sinceAt) : 0
  const out: LogEntry[] = []
  for (const file of listLogFiles(dir)) {
    // 文件名按天滚动：整天都早于 sinceAt 的文件直接跳过（文件已按新→旧排序）
    const dayMatch = LOG_FILE_RE.exec(file.name)
    if (dayMatch && sinceAt > 0) {
      const dayStart = new Date(
        Number(dayMatch[1]), Number(dayMatch[2]) - 1, Number(dayMatch[3]),
      ).getTime()
      if (dayStart + 24 * 60 * 60 * 1000 <= sinceAt) continue
    }
    let text = ''
    try {
      text = readFileSync(file.path, 'utf8')
    } catch {
      continue
    }
    const lines = text.split('\n')
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i]
      if (!line) continue
      const entry = parseLine(line)
      if (!entry) continue
      if (sinceAt > 0 && entry.at < sinceAt) continue
      if (options.level && entry.level !== options.level) continue
      if (keyword && !(entry.message.toLowerCase().includes(keyword) || entry.module.toLowerCase().includes(keyword))) {
        continue
      }
      out.push(entry)
      if (out.length >= limit) return out
    }
  }
  return out
}

/** 由 `settings.logs` 查询直接用的整页结果 */
export function logPage(options: ReadLogOptions = {}, dir?: string): {
  dir: string
  fileCount: number
  bytes: number
  latestAt: number | null
  status: 'ok' | 'empty' | 'error'
  entries: LogEntry[]
} {
  let stats: LogStats
  try {
    stats = logStats(dir)
  } catch {
    return { dir: '', fileCount: 0, bytes: 0, latestAt: null, status: 'error', entries: [] }
  }
  return { ...stats, entries: readLogs(options, dir) }
}

/** 诊断包会包含哪些文件（给界面做说明） */
export function logFilesForExport(dir?: string): string[] {
  return listLogFiles(dir).map((f) => join(LOG_DIR_NAME, f.name))
}

export function logDirExists(dir?: string): boolean {
  try {
    return existsSync(logsDir(dir))
  } catch {
    return false
  }
}
