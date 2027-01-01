/**
 * 服务商表单的共享选项与小工具（UI-13）。
 *
 * 快速配置弹窗与完整高级表单共用同一批类型 / 认证选项，
 * 避免两处各写一套导致下拉文字不一致。
 *
 * i18n：label 使用 getter 按当前语言即时解析，保留原有导出常量与 JSX
 * `options={PROVIDER_TYPE_OPTIONS}` 用法；调用方通过 useTranslation() 在语言变化时重渲染。
 */

import i18n from './i18n'
import type { SelectOption } from './ui'

export const PROVIDER_TYPE_OPTIONS: SelectOption[] = [
  {
    value: 'openai-image',
    get label(): string { return i18n.t('settings.providerOptions.providerType.openaiImage') },
  },
  {
    value: 'openai-compatible',
    get label(): string { return i18n.t('settings.providerOptions.providerType.openaiCompatible') },
  },
  {
    value: 'vylai-queue',
    get label(): string { return i18n.t('settings.providerOptions.providerType.vylaiQueue') },
  },
]

export const AUTH_TYPE_OPTIONS: SelectOption[] = [
  {
    value: 'bearer',
    get label(): string { return i18n.t('settings.providerOptions.authType.bearer') },
  },
  {
    value: 'none',
    get label(): string { return i18n.t('settings.providerOptions.authType.none') },
  },
]

/**
 * 「每行一个 key: value」→ 请求头对象；解析不出任何项时返回 undefined。
 * 只给网关需要的非密钥头，值里不要放 API Key（界面提示同文案）。
 */
export function parseHeaderLines(text: string): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    const value = line.slice(idx + 1).trim()
    if (key && value) out[key] = value
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** 请求头对象 → 「每行一个 key: value」的编辑文本 */
export function formatHeaderLines(headers: Record<string, string> | undefined): string {
  if (!headers) return ''
  return Object.entries(headers).map(([key, value]) => `${key}: ${value}`).join('\n')
}
