/**
 * 项目级日志 —— `<项目根>/logs/app-YYYY-MM-DD.log`。
 *
 * 与全局日志（`<dataDir>/logs/app-YYYY-MM-DD.log`，`settings/log.ts`）**并存**：
 *   · 全局日志记应用级事件（设置 / 服务商 / 更新 / 全局备份）；
 *   · 项目日志只记这个项目自己的事（打开 / 导出 / 备份），跟着项目目录走 ——
 *     项目被搬走或整体备份时，日志也跟着走，排查问题时不用再去翻应用数据目录。
 *
 * 两条硬规矩：
 *   ① **只 append**：同一天一个文件，不轮转、不改写、不清理；
 *   ② 写失败一律吞掉（返回 false），绝不阻断打开 / 导出 / 备份。
 */

import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { sanitizeLogText } from '../util/redact.ts'
import { LOGS_ROOT } from './layout.ts'

export type ProjectLogLevel = 'INFO' | 'WARN' | 'ERROR'

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** 本地日期（与全局日志一致：按用户当天分文件） */
export function projectLogDay(at: number = Date.now()): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function projectLogsDir(root: string): string {
  const base = String(root ?? '').trim()
  return base ? join(base, LOGS_ROOT) : ''
}

export function projectLogFilePath(root: string, at: number = Date.now()): string {
  const dir = projectLogsDir(root)
  return dir ? join(dir, `app-${projectLogDay(at)}.log`) : ''
}

/**
 * 写一行项目日志。**不抛错**：目录建不出来 / 磁盘写不进都只返回 false，
 * 由调用方忽略即可。
 */
export function projectLog(
  root: string,
  level: ProjectLogLevel,
  module: string,
  message: string,
  at: number = Date.now(),
): boolean {
  try {
    const base = String(root ?? '').trim()
    // 工程目录不存在时不写：失败日志不能反过来在随便一个路径下建目录
    if (!base || !existsSync(base)) return false
    const mod = sanitizeLogText(module, 64).replace(/\t/g, ' ') || 'project'
    const text = sanitizeLogText(message)
    const dir = projectLogsDir(base)
    mkdirSync(dir, { recursive: true })
    appendFileSync(projectLogFilePath(base, at), `${new Date(at).toISOString()}\t${level}\t${mod}\t${text}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

export function projectLogInfo(root: string, module: string, message: string, at?: number): boolean {
  return projectLog(root, 'INFO', module, message, at)
}

export function projectLogWarn(root: string, module: string, message: string, at?: number): boolean {
  return projectLog(root, 'WARN', module, message, at)
}

export function projectLogError(root: string, module: string, message: string, at?: number): boolean {
  return projectLog(root, 'ERROR', module, message, at)
}
