/** 设置页共用的小格式化 / 错误文本 */

import i18n from './i18n'

export function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function formatBytes(bytes: number): string {
  const n = Number(bytes)
  if (!Number.isFinite(n) || n <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = n
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

export function formatTime(at: number | null | undefined): string {
  if (!at) return '—'
  try {
    return new Date(at).toLocaleString(i18n.language === 'en-US' ? 'en-US' : 'zh-CN', { hour12: false })
  } catch {
    return '—'
  }
}
