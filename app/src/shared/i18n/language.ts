/**
 * 应用界面语言：用户设置 + 系统语言解析。
 *
 * 这里是主进程、渲染进程和测试共用的唯一语言规则；i18next 只负责加载文案资源。
 * 支持的语言暂时只有简体中文和 English；跟随系统时，中文环境用简体中文，
 * 英文环境用 English，其他系统语言按既定方案回退简体中文。
 */

export type AppLanguage = 'system' | 'zh-CN' | 'en-US'
export type ResolvedLanguage = 'zh-CN' | 'en-US'

export const SUPPORTED_LANGUAGES: readonly ResolvedLanguage[] = ['zh-CN', 'en-US']

/** 读取坏值时按「跟随系统」处理，不因为设置文件脏值卡住启动。 */
export function normalizeAppLanguage(raw: unknown): AppLanguage {
  return raw === 'zh-CN' || raw === 'en-US' ? raw : 'system'
}

/** 把「跟随系统 / 固定语言」解析成实际使用的界面语言。 */
export function resolveLanguage(setting: AppLanguage, systemLocale: string | undefined): ResolvedLanguage {
  if (setting === 'zh-CN' || setting === 'en-US') return setting
  const tag = String(systemLocale ?? '').trim().toLowerCase().replace(/_/g, '-')
  if (tag === 'zh' || tag.startsWith('zh-')) return 'zh-CN'
  if (tag === 'en' || tag.startsWith('en-')) return 'en-US'
  return 'zh-CN'
}
