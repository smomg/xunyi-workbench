/**
 * 应用级设置 —— `<dataDir>/app-settings.json`（UI-14 通用 / 存储 / 日志）。
 *
 * 只放**应用级偏好**，不写项目库；不含任何凭据（R-018）。
 * 没写的字段用文档默认值；坏文件不拦启动，但会保留原文件供排查。
 */

import { accessSync, constants, existsSync, mkdirSync, readFileSync, renameSync, statfsSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import {
  DOC_IMPORT_MAX_BYTES_DEFAULT,
  normalizeDocImportMaxBytes,
} from '../../shared/doc-import-limits.ts'
import { normalizeAppLanguage, type AppLanguage } from '../../shared/i18n/language.ts'
import { getAppMeta } from '../app-meta.ts'
import mainI18n from '../i18n.ts'

export const APP_SETTINGS_FILE = 'app-settings.json'

/**
 * 关闭窗口行为（R-024）：
 *   · quit   —— 直接退出；
 *   · prompt —— 弹「退出软件？」确认，取消则不退出；
 *   · tray   —— 最小化到系统托盘（窗口隐藏，任务轮询继续；托盘菜单可恢复 / 退出）。
 * 任务记录不因任何关闭动作删除；已提交到云端的任务不会被取消。
 */
export type CloseAction = 'prompt' | 'quit' | 'tray'
export type LogLevel = 'INFO' | 'WARN' | 'ERROR'

export const LOG_LEVEL_ORDER: Record<LogLevel, number> = { INFO: 0, WARN: 1, ERROR: 2 }

/**
 * 两个独立并发池（FR-5.3）：图池 6 / 视频池 4。
 * 图池含 image 与 image_edit；视频池只有 video。两池独立计数，互不占额度。
 */
export interface PoolConcurrency {
  image: number
  video: number
}

export const DEFAULT_CONCURRENCY: PoolConcurrency = { image: 6, video: 4 }
export const CONCURRENCY_MIN = 1
export const CONCURRENCY_MAX = 20

/** 任务轮询间隔（FR 任务书）：默认 5 秒，可配 1–60 秒 */
export const DEFAULT_JOB_POLL_INTERVAL_MS = 5000
export const JOB_POLL_INTERVAL_MIN_MS = 1000
export const JOB_POLL_INTERVAL_MAX_MS = 60000

/**
 * 资料版本保留数（设计 §2 D5.1）：每个对象默认保留最近 200 版，可设 50–2000。
 * 只影响手动 `project.maintain` 的清理量，不自动删（迁移也不回溯删）。
 */
export const DEFAULT_DOC_VERSION_KEEP = 200
export const DOC_VERSION_KEEP_MIN = 50
export const DOC_VERSION_KEEP_MAX = 2000

export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

/** UI-01 §3.2：窗口位置、尺寸与最大化状态 */
export interface WindowState {
  /** 普通窗口边界；最大化时也保存还原后的边界 */
  bounds: WindowBounds
  maximized: boolean
}

export interface AppSettingsFile {
  version: 1
  /** 关闭窗口行为（默认退出前提示） */
  closeAction: CloseAction
  /** 界面语言偏好；默认跟随系统 */
  language: AppLanguage
  /** 默认项目位置；null = 用系统文档目录的默认子目录，只影响**新建**项目（R-002） */
  defaultProjectDir: string | null
  logLevel: LogLevel
  /** UI-14 §5.5：Windows 桌面通知（默认开启） */
  desktopNotifications: boolean
  /** UI-14 §5.5-B：任务完成通知（默认开启；与 desktopNotifications 组合） */
  notifyTaskComplete: boolean
  /** UI-14 §5.5-C：系统异常通知（默认开启；与 desktopNotifications 组合） */
  notifySystemError: boolean
  /** UI-14 §5.3-B：启动时检查未完成任务（默认开启；只提示，不自动执行） */
  checkUnfinishedTasks: boolean
  /** UI-14 §5.3-C：启动后检查更新（本任务规定默认关闭） */
  updateCheck: boolean
  /** 更新清单 URL；null = 未配置更新服务 */
  updateUrl: string | null
  /** U14-17：最近一次检查更新的时间（epoch ms；null = 从未检查） */
  lastUpdateCheckAt: number | null
  /** 上次退出时的窗口状态；null = 首次启动 */
  windowState: WindowState | null
  /**
   * 因「余额不足」被暂停提交的服务商 id 列表（E12 第六轮表 3 INSUFFICIENT_BALANCE）。
   * 命中后不自动重试；用户在设置 →「模型与 API」点「恢复」才移出。
   */
  pausedProviders: string[]
  /**
   * 应用级队列暂停（V1 验收清单 G「支持暂停后续提交 / 恢复等待队列」）：
   * true = pending 不提交，已提交的运行中任务继续轮询；恢复后 pending 继续。
   * 写在应用级设置里 → 跨项目、跨窗口一致。
   */
  queuePaused: boolean
  /** 双并发池（FR-5.3）：图池默认 6、视频池默认 4；范围 1–20 */
  concurrency: PoolConcurrency
  /** 任务轮询间隔毫秒（默认 5000，范围 1000–60000） */
  jobPollIntervalMs: number
  /** 每个对象保留的资料版本数（默认 200，范围 50–2000；只在 project.maintain 时生效） */
  docVersionKeep: number
  /** 资料导入单文件上限（字节，默认 8 MB，范围 1–128 MB；主进程校验与界面文案共用） */
  docImportMaxBytes: number
  /**
   * 强制对齐器名（E-03），如 `aeneas` / `whisper-cli`。
   * null = 未配置 —— 字幕对齐会明确报 `alignerMissing`，绝不按镜头时长估算。
   */
  subtitleAligner: string | null
}

function dataDirOf(dir?: string): string {
  const base = dir ?? getAppMeta().dataDir
  if (!base) throw new Error(mainI18n.t('mainStorage.dataDirMissing'))
  return base
}

export function appSettingsFile(dir?: string): string {
  return join(dataDirOf(dir), APP_SETTINGS_FILE)
}

export function defaultSettings(): AppSettingsFile {
  return {
      version: 1,
      closeAction: 'prompt',
      language: 'system',
    defaultProjectDir: null,
    logLevel: 'INFO',
    desktopNotifications: true,
    notifyTaskComplete: true,
    notifySystemError: true,
    checkUnfinishedTasks: true,
    // U14-08：UI-14 §5.3-C「启动时检查软件更新」默认开启
    updateCheck: true,
    updateUrl: null,
    lastUpdateCheckAt: null,
    windowState: null,
    pausedProviders: [],
    queuePaused: false,
    concurrency: { ...DEFAULT_CONCURRENCY },
    jobPollIntervalMs: DEFAULT_JOB_POLL_INTERVAL_MS,
    docVersionKeep: DEFAULT_DOC_VERSION_KEEP,
    docImportMaxBytes: DOC_IMPORT_MAX_BYTES_DEFAULT,
    subtitleAligner: null,
  }
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.floor(n)))
}

/** 并发池：坏值回落默认值，超范围夹到 1–20（不因设置文件脏值卡住任务） */
export function normalizePoolConcurrency(raw: unknown): PoolConcurrency {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {}
  return {
    image: clampInt(o.image, DEFAULT_CONCURRENCY.image, CONCURRENCY_MIN, CONCURRENCY_MAX),
    video: clampInt(o.video, DEFAULT_CONCURRENCY.video, CONCURRENCY_MIN, CONCURRENCY_MAX),
  }
}

/** 轮询间隔：坏值回落 5000，超范围夹到 1000–60000 */
export function normalizeJobPollIntervalMs(raw: unknown): number {
  return clampInt(
    raw,
    DEFAULT_JOB_POLL_INTERVAL_MS,
    JOB_POLL_INTERVAL_MIN_MS,
    JOB_POLL_INTERVAL_MAX_MS,
  )
}

/** 资料版本保留数：坏值回落 200，超范围夹到 50–2000 */
export function normalizeDocVersionKeep(raw: unknown): number {
  return clampInt(raw, DEFAULT_DOC_VERSION_KEEP, DOC_VERSION_KEEP_MIN, DOC_VERSION_KEEP_MAX)
}

function normalizeLogLevel(raw: unknown): LogLevel {
  return raw === 'WARN' || raw === 'ERROR' ? raw : 'INFO'
}

/** 服务商 id 列表：只留非空字符串，去重保序；坏值一律忽略 */
export function normalizeProviderIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (!id || out.includes(id)) continue
    out.push(id)
  }
  return out
}

/** 对齐器名：trim 后非空才算配置；坏值视为未配置。 */
export function normalizeAlignerName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const value = raw.trim()
  return value ? value : null
}

/** 只接受 http(s) 绝对 URL；空串 / 非法值都视为未配置。 */
export function normalizeUpdateUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const value = raw.trim()
  if (!value) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.toString()
  } catch {
    return null
  }
}

function normalizeWindowState(raw: unknown): WindowState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const b = o.bounds
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null
  const rect = b as Record<string, unknown>
  const x = rect.x
  const y = rect.y
  const width = rect.width
  const height = rect.height
  if (
    typeof x !== 'number' || !Number.isFinite(x) ||
    typeof y !== 'number' || !Number.isFinite(y) ||
    typeof width !== 'number' || !Number.isFinite(width) || width <= 0 ||
    typeof height !== 'number' || !Number.isFinite(height) || height <= 0
  ) return null
  return {
    bounds: {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(width),
      height: Math.round(height),
    },
    maximized: o.maximized === true,
  }
}

function normalizeSettings(raw: unknown): AppSettingsFile {
  const base = defaultSettings()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base
  const o = raw as Record<string, unknown>
  return {
    version: 1,
    // 旧版本可能存过 'tray'（当时未实现）—— 现在支持，读回归一化保留。
      closeAction: o.closeAction === 'quit'
        ? 'quit'
        : o.closeAction === 'tray'
          ? 'tray'
          : 'prompt',
      language: normalizeAppLanguage(o.language),
    defaultProjectDir: typeof o.defaultProjectDir === 'string' && o.defaultProjectDir.trim()
      ? o.defaultProjectDir.trim()
      : null,
    logLevel: normalizeLogLevel(o.logLevel),
    desktopNotifications: typeof o.desktopNotifications === 'boolean' ? o.desktopNotifications : base.desktopNotifications,
    notifyTaskComplete: typeof o.notifyTaskComplete === 'boolean' ? o.notifyTaskComplete : base.notifyTaskComplete,
    notifySystemError: typeof o.notifySystemError === 'boolean' ? o.notifySystemError : base.notifySystemError,
    checkUnfinishedTasks: typeof o.checkUnfinishedTasks === 'boolean' ? o.checkUnfinishedTasks : base.checkUnfinishedTasks,
    updateCheck: typeof o.updateCheck === 'boolean' ? o.updateCheck : base.updateCheck,
    updateUrl: normalizeUpdateUrl(o.updateUrl),
    lastUpdateCheckAt: typeof o.lastUpdateCheckAt === 'number' && Number.isFinite(o.lastUpdateCheckAt)
      ? o.lastUpdateCheckAt
      : null,
    windowState: normalizeWindowState(o.windowState),
    pausedProviders: normalizeProviderIds(o.pausedProviders),
    queuePaused: o.queuePaused === true,
    concurrency: normalizePoolConcurrency(o.concurrency),
    jobPollIntervalMs: normalizeJobPollIntervalMs(o.jobPollIntervalMs),
    docVersionKeep: normalizeDocVersionKeep(o.docVersionKeep),
    docImportMaxBytes: normalizeDocImportMaxBytes(
      o.docImportMaxBytes ?? base.docImportMaxBytes,
    ),
    subtitleAligner: normalizeAlignerName(o.subtitleAligner),
  }
}

export function readAppSettings(dir?: string): AppSettingsFile {
  const file = appSettingsFile(dir)
  if (!existsSync(file)) return defaultSettings()
  try {
    return normalizeSettings(JSON.parse(readFileSync(file, 'utf8')) as unknown)
  } catch {
    return defaultSettings()
  }
}

export function writeAppSettings(settings: AppSettingsFile, dir?: string): AppSettingsFile {
  const file = appSettingsFile(dir)
  mkdirSync(dirname(file), { recursive: true })
  const normalized = normalizeSettings(settings)
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, JSON.stringify(normalized, null, 2) + '\n', 'utf8')
  renameSync(tmp, file)
  return normalized
}

/** 只更新窗口状态，保留同一文件里的其他设置（R-024 / UI-01 §3.2）。 */
export function saveWindowState(state: WindowState, dir?: string): AppSettingsFile {
  return writeAppSettings({ ...readAppSettings(dir), windowState: state }, dir)
}

/** 系统默认（用户文档目录 / AI短剧项目）；没有文档目录时返回空串 */
export function documentsDefaultDir(): string {
  const docs = getAppMeta().documentsDir?.trim()
  return docs ? join(docs, 'AI短剧项目') : ''
}

/** 生效的默认项目位置：自定义优先，否则系统默认 */
export function effectiveDefaultProjectDir(dir?: string): { path: string; isCustom: boolean } {
  const custom = readAppSettings(dir).defaultProjectDir
  if (custom) return { path: custom, isCustom: true }
  return { path: documentsDefaultDir(), isCustom: false }
}

/**
 * 校验默认项目位置（只影响新建项目，R-002）：
 * 绝对路径、存在、是目录、可写、磁盘剩余空间（UI-14 §6.4）。
 * 剩余空间用 statfs；网络盘 / 文件系统读不到时跳过该项，不因此拒绝合法目录。
 */
export function assertProjectDir(dir: string): string {
  const value = String(dir ?? '').trim()
  if (!value) throw new Error(mainI18n.t('mainSettingsExtra.projectDir.empty'))
  if (!isAbsolute(value)) {
    throw new Error(mainI18n.t('mainSettingsExtra.projectDir.notAbsolute', { path: value }))
  }
  if (!existsSync(value)) {
    throw new Error(mainI18n.t('mainSettingsExtra.projectDir.notFound', { path: value }))
  }
  if (!statSync(value).isDirectory()) {
    throw new Error(mainI18n.t('mainSettingsExtra.projectDir.notDirectory', { path: value }))
  }
  try {
    accessSync(value, constants.W_OK)
  } catch {
    throw new Error(mainI18n.t('mainSettingsExtra.projectDir.notWritable', { path: value }))
  }
  let insufficientSpace: Error | null = null
  try {
    const fs = statfsSync(value)
    const freeBytes = Number(fs.bavail) * Number(fs.bsize)
    const minFreeBytes = 200 * 1024 * 1024
    if (Number.isFinite(freeBytes) && freeBytes > 0 && freeBytes < minFreeBytes) {
      const freeMb = Math.floor(freeBytes / (1024 * 1024))
      insufficientSpace = new Error(mainI18n.t('mainSettingsExtra.projectDir.insufficientSpace', { freeMb }))
      throw insufficientSpace
    }
  } catch (e) {
    // 只把「空间不足」透出；statfs 本身不支持时不影响目录可用性判断
    if (insufficientSpace && e === insufficientSpace) throw e
  }
  return value
}

// ---------- 余额不足暂停的服务商（E12 第六轮表 3 / 总体设计 4.1） ----------

/**
 * 读设置但**不因读不到而报错**：任务执行路径（worker）要用它判暂停，
 * 没有应用数据目录时按「没有暂停任何服务商」处理，绝不因此卡住任务。
 */
export function readAppSettingsSafe(dir?: string): AppSettingsFile {
  try {
    return readAppSettings(dir)
  } catch {
    return defaultSettings()
  }
}

/** 当前被暂停的服务商 id 列表（余额不足） */
export function pausedProviderIds(dir?: string): string[] {
  return readAppSettingsSafe(dir).pausedProviders
}

export function isProviderPaused(providerId: string, dir?: string): boolean {
  const id = String(providerId ?? '').trim()
  if (!id) return false
  return pausedProviderIds(dir).includes(id)
}

/** 把服务商加入暂停列表（余额不足时调用）；返回最新列表 */
export function pauseProvider(providerId: string, dir?: string): string[] {
  const id = String(providerId ?? '').trim()
  if (!id) return pausedProviderIds(dir)
  const current = readAppSettingsSafe(dir)
  if (current.pausedProviders.includes(id)) return current.pausedProviders
  const next = writeAppSettings({
    ...current,
    pausedProviders: [...current.pausedProviders, id],
  }, dir)
  return next.pausedProviders
}

/** 用户点「恢复」：把服务商移出暂停列表；返回最新列表 */
export function resumeProvider(providerId: string, dir?: string): string[] {
  const id = String(providerId ?? '').trim()
  if (!id) return pausedProviderIds(dir)
  const current = readAppSettingsSafe(dir)
  if (!current.pausedProviders.includes(id)) return current.pausedProviders
  const next = writeAppSettings({
    ...current,
    pausedProviders: current.pausedProviders.filter((x) => x !== id),
  }, dir)
  return next.pausedProviders
}

// ---------- 应用级队列暂停（V1 验收清单 G） ----------

/** 队列是否暂停；**读不到设置按不暂停**（不能因为应用数据目录问题卡住任务） */
export function isQueuePaused(dir?: string): boolean {
  return readAppSettingsSafe(dir).queuePaused === true
}

/** 设置暂停 / 恢复；返回最新状态 */
export function setQueuePaused(paused: boolean, dir?: string): { paused: boolean } {
  const current = readAppSettingsSafe(dir)
  const next = writeAppSettings({ ...current, queuePaused: paused === true }, dir)
  return { paused: next.queuePaused }
}

export function pauseQueue(dir?: string): { paused: boolean } {
  return setQueuePaused(true, dir)
}

export function resumeQueue(dir?: string): { paused: boolean } {
  return setQueuePaused(false, dir)
}

// ---------- 并发池 / 轮询间隔（FR-5.3 / 任务书） ----------

/**
 * 当前生效的并发池上限。读不到设置按默认 6 / 4 —— 任务路径绝不因设置问题停摆。
 * 返回的是归一化后的值（1–20）。
 */
export function jobPoolConcurrency(dir?: string): PoolConcurrency {
  return normalizePoolConcurrency(readAppSettingsSafe(dir).concurrency)
}

/** 当前轮询间隔毫秒（1000–60000；读不到按 5000） */
export function jobPollIntervalMs(dir?: string): number {
  return normalizeJobPollIntervalMs(readAppSettingsSafe(dir).jobPollIntervalMs)
}

// ---------- 资料导入单文件上限（A-19 / UI-05 §8.4） ----------

/** 当前生效的资料导入单文件上限（读不到设置按默认 8 MB —— 导入不因设置问题停摆） */
export function docImportMaxBytes(dir?: string): number {
  return normalizeDocImportMaxBytes(readAppSettingsSafe(dir).docImportMaxBytes)
}

// ---------- 强制对齐器（E-03） ----------

/**
 * 配置里指定的强制对齐器名；null = 未配置。
 * 环境变量 `DSH_SUBTITLE_ALIGNER` 优先，便于测试/脚本临时指定。
 */
export function subtitleAlignerName(dir?: string): string | null {
  const fromEnv = normalizeAlignerName(process.env.DSH_SUBTITLE_ALIGNER)
  if (fromEnv) return fromEnv
  return readAppSettingsSafe(dir).subtitleAligner
}
