/**
 * 主进程 i18n：菜单、托盘、原生对话框与系统通知。
 *
 * 语言设置来自 app-settings；跟随系统时使用 Electron 的 app.getLocale()，
 * 非中英文系统按共享规则回退简体中文。Renderer 的切换通过 settings.save 通知这里同步。
 */
import i18next from 'i18next'
import zhCN from '../shared/i18n/locales/zh-CN.json' with { type: 'json' }
import enUS from '../shared/i18n/locales/en-US.json' with { type: 'json' }
import { resolveLanguage, type AppLanguage, type ResolvedLanguage } from '../shared/i18n/language.ts'
import { readAppSettings } from './settings/app-settings.ts'

const mainI18n = i18next.createInstance()

void mainI18n.init({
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
  returnNull: false,
})

let systemLocale = 'zh-CN'
let languageChanged: (() => void) | null = null

/** 由 Electron 入口注入当前系统语言（app.getLocale()），模块本身不依赖 Electron。 */
export function setMainSystemLocale(locale: string): void {
  systemLocale = locale || 'zh-CN'
}

/** 主进程入口注册，用于语言切换后重建托盘菜单等系统级界面。 */
export function setMainLanguageChangedHandler(handler: (() => void) | null): void {
  languageChanged = handler
}

/** 应用语言设置（启动、设置保存时调用）；返回实际生效的语言。 */
export function applyMainLanguage(setting: AppLanguage): ResolvedLanguage {
  const next = resolveLanguage(setting, systemLocale)
  if (mainI18n.language !== next) {
    void mainI18n.changeLanguage(next).then(() => languageChanged?.())
  }
  return next
}

/** 启动时按已保存设置初始化。 */
export function initMainLanguage(): ResolvedLanguage {
  return applyMainLanguage(readAppSettings().language)
}

export default mainI18n
