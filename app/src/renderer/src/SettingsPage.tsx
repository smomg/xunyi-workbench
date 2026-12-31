/**
 * 全局「设置」页 —— 二级导航 5 项（讨论20 R-001 / R-030 / 新基线 03 R-030）：
 *   通用设置 / 模型与 API / 存储与备份 / 日志与诊断 / 关于
 *
 * 页面切换不关设置窗口、不重置已保存设置；未保存编辑由各子页自行提示。
 */

import { useState } from 'react'
import PageTitleBar from './PageTitleBar'
import GeneralSettings from './GeneralSettings'
import ModelApiSettings from './ModelApiSettings'
import StorageBackupSettings from './StorageBackupSettings'
import LogDiagnosticsSettings from './LogDiagnosticsSettings'
import AboutSettings from './AboutSettings'
import './settings-page.css'

type SettingsView = 'general' | 'model-api' | 'storage' | 'diagnostics' | 'about'

const ITEMS: { key: SettingsView; label: string; subtitle: string }[] = [
  { key: 'general', label: '通用设置', subtitle: '启动行为、通知、任务并发与主题。修改后立即保存。' },
  { key: 'model-api', label: '模型与 API', subtitle: '配置服务商、模型能力与默认生成模型。' },
  { key: 'storage', label: '存储与备份', subtitle: '默认项目位置、缓存管理、项目备份与恢复。' },
  { key: 'diagnostics', label: '日志与诊断', subtitle: '查看运行日志、导出脱敏诊断包。' },
  { key: 'about', label: '关于', subtitle: '版本、构建信息与更新检查。' },
]

export default function SettingsPage({
  onOpenAssets,
}: {
  /** 打开的模型配置完成后「去图片生成」；没有打开项目时不提供 */
  onOpenAssets?: (() => void) | undefined
} = {}): React.JSX.Element {
  // 默认进「通用设置」：R-030 的分类顺序以它为第一项（默认项文档未明说）
  const [view, setView] = useState<SettingsView>('general')

  return (
    <>
      <PageTitleBar title="设置" />
      <div className="workspace-scroll">
        <div className="settings-layout">
          <nav className="settings-subnav" aria-label="设置分类">
            {ITEMS.map((item) => (
              <button
                key={item.key}
                className={`settings-subitem${view === item.key ? ' on' : ''}`}
                aria-current={view === item.key ? 'page' : undefined}
                onClick={() => setView(item.key)}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className={`settings-panel${view === 'general' ? ' narrow' : ''}`}>
            {/* U14-11：每个设置子页有标题 + 副标题，宽屏内容限宽 */}
            <header className="settings-page-head">
              <h2>{ITEMS.find((i) => i.key === view)?.label}</h2>
              <p>{ITEMS.find((i) => i.key === view)?.subtitle}</p>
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
