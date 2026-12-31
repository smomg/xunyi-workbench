/**
 * 设置 →「关于」（UI-14 / 讨论20 R-023）。
 *
 * 只展示真实运行环境；不伪造官网、使用说明入口或更新结果。
 * UI-14 §12.3：显示当前版本 / 最新检查结果 / 最近检查时间，提供「检查更新」入口。
 * V1.0 只检查版本，不下载安装；未配置更新服务时明确显示，不伪造新版本。
 *
 * 页面加载态用 UI-15 的 usePageState（初始 / 加载 / 正常 / 空 / 错误），
 * 不把「读取失败」当成空数据。
 */

import { useCallback, useEffect, useState } from 'react'
import type { AboutInfoView, AppSettingsView, UpdateCheckResultView } from '@shared/ipc-contract'
import { usePageState } from './hooks/usePageState'
import { Icon } from './icons'
import { errText, formatTime } from './settings-format'
import { updateUrlDraftDirty } from './settings-draft'
import { useUnsavedChanges } from './unsaved'
import { Button, Card, ErrorBlock, LoadingBlock, FormField, TextInput } from './ui'

function updateMessage(result: UpdateCheckResultView): string {
  if (!result.configured) return '未配置更新服务'
  if (result.status === 'error') return '暂时无法检查更新'
  if (result.status === 'up_to_date') return '当前已是最新版本'
  return `发现新版本 ${result.latestVersion ?? ''}`.trim()
}

export default function AboutSettings(): React.JSX.Element {
  const [about, setAbout] = useState<AboutInfoView | null>(null)
  const [settings, setSettings] = useState<AppSettingsView | null>(null)
  const [updateUrl, setUpdateUrl] = useState('')
  const [savingUrl, setSavingUrl] = useState(false)
  const [checking, setChecking] = useState(false)
  const [update, setUpdate] = useState<UpdateCheckResultView | null>(null)
  const [updateError, setUpdateError] = useState<string | null>(null)
  const [checkedAt, setCheckedAt] = useState<number | null>(null)
  const page = usePageState()
  const { load: runLoad } = page
  /** A-04：更新服务地址有独立「保存地址」按钮，保存前是未保存草稿 */
  const updateUrlDirty = settings !== null && updateUrlDraftDirty(settings.updateUrl, updateUrl)
  useUnsavedChanges('settingsAboutUpdateUrl', updateUrlDirty, '关于（更新服务地址未保存）')

  const load = useCallback(async (): Promise<void> => {
    await runLoad(async () => {
      const [a, s] = await Promise.all([
        window.api.query('settings.about', {}),
        window.api.query('settings.get', {}),
      ])
      setAbout(a)
      setSettings(s)
      setUpdateUrl(s.updateUrl)
      return 1
    })
  }, [runLoad])

  useEffect(() => { void load() }, [load])

  async function checkUpdates(): Promise<void> {
    setChecking(true)
    setUpdateError(null)
    try {
      const result = await window.api.cmd('settings.checkUpdates', {})
      setUpdate(result)
      setCheckedAt(result.checkedAt ?? Date.now())
      // 刷新设置里的「最近检查时间」，让重启后仍显示
      setSettings(await window.api.query('settings.get', {}))
    } catch (e) {
      setUpdateError(errText(e))
    } finally {
      setChecking(false)
    }
  }

  /** U14-07：更新服务地址可配置；空串 = 未配置更新服务 */
  async function saveUpdateUrl(): Promise<void> {
    setSavingUrl(true)
    setUpdateError(null)
    try {
      const next = await window.api.cmd('settings.save', { updateUrl: updateUrl.trim() || null })
      setSettings(next)
      setUpdateUrl(next.updateUrl)
    } catch (e) {
      setUpdateError(`保存更新服务地址失败：${errText(e)}`)
    } finally {
      setSavingUrl(false)
    }
  }

  if (page.phase === 'error') {
    return (
      <div className="settings-panel">
        <ErrorBlock
          title="版本信息读取失败"
          description={page.error ?? '请重试；读取失败不代表当前版本信息为空。'}
          action={<Button variant="ghost" onClick={() => void load()}>重试</Button>}
        />
      </div>
    )
  }

  if (!about) {
    return (
      <div className="settings-panel">
        <LoadingBlock message="正在读取版本信息…" />
      </div>
    )
  }

  const latest = update && update.configured && update.status !== 'error'
    ? (update.latestVersion ?? about.version)
    : '—'

  return (
    <div className="settings-panel">
      <section className="settings-section">
        <Card style={{ maxWidth: 600, margin: '0 auto', textAlign: 'center' }}>
          {/* U14-17：软件图标（无打包图标资源时用应用内图标占位，不伪造外部品牌） */}
          <div className="about-app-icon" aria-hidden="true"><Icon name="storyboard" size={40} /></div>
          <div style={{ fontSize: 20, fontWeight: 600 }}>{about.name}</div>
          <div className="st-card-sub" style={{ marginTop: 6 }}>
            版本 {about.version}
            {' · '}
            构建 {about.build || '本地开发构建'}
          </div>
          <div className="st-sep" />
          <table className="st-table" style={{ textAlign: 'left' }}>
            <tbody>
              <tr><th style={{ width: 160 }}>运行环境</th><td>{about.platform}</td></tr>
              <tr><th>操作系统</th><td>{about.os}</td></tr>
          <tr><th>桌面框架</th><td className="st-mono" title="Electron">{about.electron}</td></tr>
          <tr><th>脚本运行环境</th><td className="st-mono" title="Node.js">{about.node}</td></tr>
          <tr><th>界面内核</th><td className="st-mono" title="Chrome">{about.chrome}</td></tr>
            </tbody>
          </table>
          <div className="st-sep" />
          <table className="st-table" style={{ textAlign: 'left' }}>
            <tbody>
              <tr><th style={{ width: 160 }}>当前版本</th><td className="st-mono">{about.version}</td></tr>
              <tr><th>构建号</th><td className="st-mono">{about.build || '本地开发构建'}</td></tr>
              <tr><th>最新版本</th><td className="st-mono">{latest}</td></tr>
              <tr>
                <th>最近检查时间</th>
                <td>
                  {checkedAt
                    ? formatTime(checkedAt)
                    : settings?.lastUpdateCheckAt
                      ? formatTime(settings.lastUpdateCheckAt)
                      : '—'}
                </td>
              </tr>
            </tbody>
          </table>
          <div style={{ marginTop: 12 }}>
            <Button variant="secondary" disabled={checking} onClick={() => void checkUpdates()}>
              {checking ? '正在检查…' : '检查更新'}
            </Button>
          </div>
          {update && (
            <p className="st-hint" style={{ marginTop: 10 }}>
              {updateMessage(update)}
              {update.configured && update.status === 'update_available' && update.notes
                ? `：${update.notes}`
                : ''}
            </p>
          )}
          {updateError && (
            <p className="st-hint" style={{ marginTop: 10, color: 'var(--color-danger)' }}>
              {updateError}
            </p>
          )}
          {/* U14-07：未配置更新服务时给出配置入口，而不是只能手改 JSON */}
          <div className="st-sep" />
          <FormField
            label="更新服务地址"
            htmlFor="about-update-url"
            hint="填写返回 JSON 清单（version / url / notes）的 http(s) 地址；留空表示不配置更新服务。"
          >
            <div className="st-row" style={{ justifyContent: 'center' }}>
              <TextInput
                id="about-update-url"
                className="st-mono"
                style={{ maxWidth: 420 }}
                value={updateUrl}
                disabled={savingUrl}
          placeholder="请输入更新服务地址"
                onChange={(e) => setUpdateUrl(e.target.value)}
              />
              <Button size="sm" loading={savingUrl} onClick={() => void saveUpdateUrl()}>
                保存地址
              </Button>
            </div>
          </FormField>
          <p className="st-hint">V1.0 只检查版本，不自动下载或安装更新。</p>
          <div className="st-sep" />
          <p className="st-hint" style={{ margin: 0 }}>
            开源许可：{about.licensesNote}
          </p>
          <p className="st-hint" style={{ margin: '6px 0 0' }}>
            {about.copyright}
          </p>
          <div className="st-sep" />
          <table className="st-table" style={{ textAlign: 'left' }}>
            <thead>
              <tr><th style={{ width: 160 }}>第三方组件</th><th style={{ width: 120 }}>许可</th><th>文本来源</th></tr>
            </thead>
            <tbody>
              {about.licenses.map((x) => (
                <tr key={`${x.name}@${x.version}`}>
                  <td className="st-mono">{x.name} {x.version}</td>
                  <td>{x.license}</td>
                  <td className="st-mono" style={{ overflowWrap: 'anywhere' }}>{x.source}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="st-hint" style={{ marginBottom: 0 }}>
            许可文本来自各依赖包自带的 LICENSE / package.json 的 license 字段；完整文本以安装包内文件为准，
            传递依赖的许可见其各自的 node_modules 目录。Electron 内含的 Chromium 与 Node.js
            许可见 Electron 发行包中的许可文件。
          </p>
        </Card>
      </section>
    </div>
  )
}
