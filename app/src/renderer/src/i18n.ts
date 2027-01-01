/**
 * Renderer 的 i18n 初始化。
 *
 * 文案资源与主进程共用 `src/shared/i18n/locales/`；语言解析规则在
 * `src/shared/i18n/language.ts`，主进程和测试不需要依赖 i18next 也能复用。
 */
import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import zhCN from '@shared/i18n/locales/zh-CN.json'
import enUS from '@shared/i18n/locales/en-US.json'
import {
  resolveLanguage,
  type AppLanguage,
  type ResolvedLanguage,
} from '@shared/i18n/language'

void i18n.use(initReactI18next).init({
  resources: {
    'zh-CN': { translation: zhCN },
    'en-US': { translation: enUS },
  },
  lng: 'zh-CN',
  fallbackLng: 'zh-CN',
  supportedLngs: ['zh-CN', 'en-US'],
  defaultNS: 'translation',
  ns: ['translation'],
  interpolation: { escapeValue: false },
  initAsync: false,
  react: { useSuspense: false },
  returnNull: false,
})

/** 浏览器/Electron 的界面回退链首位即系统语言。 */
export function systemLocale(): string {
  if (typeof navigator === 'undefined') return 'zh-CN'
  return navigator.languages?.[0] ?? navigator.language ?? 'zh-CN'
}

/** 按用户设置切换语言；`system` 时读取系统语言并回退到简体中文。 */
export async function applyLanguageSetting(setting: AppLanguage): Promise<ResolvedLanguage> {
  const next = resolveLanguage(setting, systemLocale())
  await i18n.changeLanguage(next)
  if (typeof document !== 'undefined') {
    document.documentElement.lang = next
    document.title = i18n.t('app.name')
  }
  return next
}

export default i18n
