/**
 * Renderer 展示编号：跟随 i18n 语言，把内部 ID 显示成当前语言的简称。
 * 页面在 useTranslation() 触发重渲染时调用，语言切换后编号前缀同步更新。
 */
import { displayId, displayVersionLabel } from '@shared/display-id'
import i18n from './i18n'

function currentLanguage(): 'zh-CN' | 'en-US' {
  return i18n.language === 'en-US' ? 'en-US' : 'zh-CN'
}

export function localizedId(raw: unknown): string {
  return displayId(raw, currentLanguage())
}

export function localizedVersionLabel(versionNo: number | undefined): string {
  return displayVersionLabel(versionNo, currentLanguage())
}
