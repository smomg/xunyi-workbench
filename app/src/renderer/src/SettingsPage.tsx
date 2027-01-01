/**
 * 全局「设置」页 —— 二级导航 5 项（讨论20 R-001 / R-030 / 新基线 03 R-030）：
 *   通用设置 / 模型与 API / 存储与备份 / 日志与诊断 / 关于
 *
 * 页面切换不关设置窗口、不重置已保存设置；未保存编辑由各子页自行提示。
 */

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import PageTitleBar from './PageTitleBar'
import GeneralSettings from './GeneralSettings'
import ModelApiSettings from './ModelApiSettings'
import StorageBackupSettings from './StorageBackupSettings'
import LogDiagnosticsSettings from './LogDiagnosticsSettings'
import AboutSettings from './AboutSettings'
import './settings-page.css'

type SettingsView = 'general' | 'model-api' | 'storage' | 'diagnostics' | 'about'
type SettingsGroup = 'common' | 'data'

const GROUPS: { key: SettingsGroup; labelKey: string }[] = [
  { key: 'common', labelKey: 'settings.navGroups.common' },
  { key: 'data', labelKey: 'settings.navGroups.data' },
]

const ITEMS: { key: SettingsView; group: SettingsGroup; labelKey: string; subtitleKey: string }[] = [
  { key: 'general', group: 'common', labelKey: 'settings.nav.general', subtitleKey: 'settings.navSubtitle.general' },
  { key: 'model-api', group: 'common', labelKey: 'settings.nav.model-api', subtitleKey: 'settings.navSubtitle.model-api' },
  { key: 'storage', group: 'data', labelKey: 'settings.nav.storage', subtitleKey: 'settings.navSubtitle.storage' },
  { key: 'diagnostics', group: 'data', labelKey: 'settings.nav.diagnostics', subtitleKey: 'settings.navSubtitle.diagnostics' },
  { key: 'about', group: 'data', labelKey: 'settings.nav.about', subtitleKey: 'settings.navSubtitle.about' },
]

export default function SettingsPage({
  onOpenAssets,
}: {
  /** 打开的模型配置完成后「去图片生成」；没有打开项目时不提供 */
  onOpenAssets?: (() => void) | undefined
} = {}): React.JSX.Element {
  // 默认进「通用设置」：R-030 的分类顺序以它为第一项（默认项文档未明说）
  const [view, setView] = useState<SettingsView>('general')
  const { t } = useTranslation()
  const current = ITEMS.find((item) => item.key === view) ?? ITEMS[0]

  return (
    <>
      <PageTitleBar title={t('settings.title')} />
      <div className="workspace-scroll">
        <div className="settings-layout">
          <nav className="settings-subnav" aria-label={t('settings.navAria')}>
            {GROUPS.map((group) => (
              <div className="settings-nav-group" key={group.key}>
                <div className="settings-nav-group-label">{t(group.labelKey)}</div>
                {ITEMS.filter((item) => item.group === group.key).map((item) => (
                  <button
                    key={item.key}
                    className={`settings-subitem${view === item.key ? ' on' : ''}`}
                    aria-current={view === item.key ? 'page' : undefined}
                    onClick={() => setView(item.key)}
                  >
                    {t(item.labelKey)}
                  </button>
                ))}
              </div>
            ))}
          </nav>

          <div className={`settings-panel${view === 'general' ? ' narrow' : ''}`}>
            {/* U14-11：每个设置子页有标题 + 副标题，宽屏内容限宽 */}
            <header className="settings-page-head">
              <h2>{t(current.labelKey)}</h2>
              <p>{t(current.subtitleKey)}</p>
            </header>
            {view === 'general' && <GeneralSettings />}
            {view === 'model-api' && <ModelApiSettings onOpenAssetGen={onOpenAssets} />}
            {view === 'storage' && <StorageBackupSettings />}
            {view === 'diagnostics' && <LogDiagnosticsSettings />}
            {view === 'about' && <AboutSettings />}
          </div>
        </div>
      </div>
    </>
  )
}
