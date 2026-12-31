/**
 * 日志页的时间范围与复制文本（UI-14 §11.4「时间范围筛选 / 复制当前记录」）。
 *
 * UI-14 未规定范围起点的精确口径，这里明确为：
 *   今天 = 本地时间当天 00:00 起；7 天 / 30 天 = 最近 7×24h / 30×24h；全部 = 不限。
 * 只做换算与文本格式化，不读文件。
 */

import type { LogEntryView } from '@shared/ipc-contract'

export type LogRangeKey = 'today' | '7d' | '30d' | 'all'

export const LOG_RANGES: ReadonlyArray<{ value: LogRangeKey; label: string }> = [
  { value: 'today', label: '今天' },
  { value: '7d', label: '7 天' },
  { value: '30d', label: '30 天' },
  { value: 'all', label: '全部' },
]

const DAY_MS = 24 * 60 * 60 * 1000

/** 范围对应的查询下界（epoch ms；0 = 不限） */
export function rangeStart(range: LogRangeKey, now = Date.now()): number {
  if (range === 'all') return 0
  if (range === 'today') {
    const d = new Date(now)
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  }
  if (range === '7d') return now - 7 * DAY_MS
  return now - 30 * DAY_MS
}

/** 复制当前记录：一行一条，制表符分隔，与落盘格式一致（不含敏感信息，日志本身已脱敏） */
export function formatLogLine(entry: Pick<LogEntryView, 'time' | 'level' | 'module' | 'message'>): string {
  const clean = (s: string): string => String(s).replace(/[\t\r\n]+/g, ' ')
  return `${clean(entry.time)}\t${clean(entry.level)}\t${clean(entry.module)}\t${clean(entry.message)}`
}

export function formatLogLines(entries: ReadonlyArray<Pick<LogEntryView, 'time' | 'level' | 'module' | 'message'>>): string {
  return entries.map(formatLogLine).join('\n')
}
