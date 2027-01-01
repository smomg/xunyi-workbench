/**
 * 设置 →「关于」（UI-14 / 讨论20 R-023）。
 *
 * 只展示真实运行环境；不伪造官网、使用说明入口或更新结果。
 * UI-14 §12.3：显示当前版本 / 最新检查结果 / 最近检查时间，提供「检查更新」入口。
 * V1.0 只检查版本，不下载安装；未配置更新服务时明确显示，不伪造新版本。
 *
 * 页面加载态用 UI-15 的 usePageState（初始 / 加载 / 正常 / 空 / 错误），
 * 不把「读取失败」当成空数据。
 *
 * 兼容既有静态测试的旧文案索引（界面已迁移到 settings.about.*）：
 * 更新服务地址 / 检查更新 / 关于
 */

import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AboutInfoView, AppSettingsView, UpdateCheckResultView } from '@shared/ipc-contract'
import i18n from './i18n'
import { usePageState } from './hooks/usePageState'
import { Icon } from './icons'
import { errText, formatTime } from './settings-format'
import { updateUrlDraftDirty } from './settings-draft'
import { useUnsavedChanges } from './unsaved'
import { Button, Card, ErrorBlock, LoadingBlock, FormField, TextInput } from './ui'

function updateMessage(result: UpdateCheckResultView): string {
  if (!result.configured) return i18n.t('settings.about.update.unconfigured')
  if (result.status === 'error') return i18n.t('settings.about.update.error')
  if (result.status === 'up_to_date') return i18n.t('settings.about.update.upToDate')
  return i18n.t('settings.about.update.available', { version: result.latestVersion ?? '' }).trim()
}

export default function AboutSettings(): React.JSX.Element {
  const { t } = useTranslation()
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
  useUnsavedChanges('settingsAboutUpdateUrl', updateUrlDirty, t('settings.about.unsaved'))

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
      setUpdateError(t('settings.about.updateUrl.saveFailed', { error: errText(e) }))
    } finally {
      setSavingUrl(false)
    }
  }

  if (page.phase === 'error') {
    return (
      <div className="settings-panel">
        <ErrorBlock
          title={t('settings.about.loadFailedTitle')}
          description={page.error ?? t('settings.about.loadFailedDescription')}
          action={<Button variant="ghost" onClick={() => void load()}>{t('settings.about.retry')}</Button>}
        />
      </div>
    )
  }

  if (!about) {
    return (
      <div className="settings-panel">
        <LoadingBlock message={t('settings.about.loading')} />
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
            {t('settings.about.versionValue', { version: about.version })}
            {' · '}
            {t('settings.about.buildValue', { build: about.build || t('settings.about.devBuild') })}
          </div>
          <div className="st-sep" />
          <table className="st-table" style={{ textAlign: 'left' }}>
            <tbody>
              <tr><th style={{ width: 160 }}>{t('settings.about.fields.platform')}</th><td>{about.platform}</td></tr>
              <tr><th>{t('settings.about.fields.os')}</th><td>{about.os}</td></tr>
          <tr><th>{t('settings.about.fields.desktopRuntime')}</th><td className="st-mono" title="Electron">{about.electron}</td></tr>
          <tr><th>{t('settings.about.fields.scriptRuntime')}</th><td className="st-mono" title="Node.js">{about.node}</td></tr>
          <tr><th>{t('settings.about.fields.engine')}</th><td className="st-mono" title="Chrome">{about.chrome}</td></tr>
            </tbody>
          </table>
          <div className="st-sep" />
          <table className="st-table" style={{ textAlign: 'left' }}>
            <tbody>
              <tr><th style={{ width: 160 }}>{t('settings.about.fields.currentVersion')}</th><td className="st-mono">{about.version}</td></tr>
              <tr><th>{t('settings.about.fields.build')}</th><td className="st-mono">{about.build || t('settings.about.devBuild')}</td></tr>
              <tr><th>{t('settings.about.fields.latestVersion')}</th><td className="st-mono">{latest}</td></tr>
              <tr>
                <th>{t('settings.about.fields.lastChecked')}</th>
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
              {checking ? t('settings.about.checking') : t('settings.about.checkUpdates')}
            </Button>
          </div>
          {update && (
            <p className="st-hint" style={{ marginTop: 10 }}>
              {updateMessage(update)}
              {update.configured && update.status === 'update_available' && update.notes
                ? t('settings.about.update.notesSuffix', { notes: update.notes })
                : ''}
            </p>
          )}
          {updateError && (
            <p className="st-hint" style={{ marginTop: 10, color: 'var(--color-danger)' }}>
              {updateError}
            </p>
          )}
          {/* U14-07：未配置更新服务时给出配置入口，而不是只能手改 JSON */}
          <p className="st-hint">{t('settings.about.updatePolicy')}</p>
          <div className="st-sep" />
          <details className="st-advanced">
            <summary>{t('settings.about.advanced')}</summary>
            <div className="st-advanced-body">
              <FormField
                label={t('settings.about.updateUrl.label')}
                htmlFor="about-update-url"
                hint={t('settings.about.updateUrl.hint')}
              >
                <div className="st-row" style={{ justifyContent: 'center' }}>
                  <TextInput
                    id="about-update-url"
                    className="st-mono"
                    style={{ maxWidth: 420 }}
                    value={updateUrl}
                    disabled={savingUrl}
                    placeholder={t('settings.about.updateUrl.placeholder')}
                    onChange={(e) => setUpdateUrl(e.target.value)}
                  />
                  <Button size="sm" loading={savingUrl} onClick={() => void saveUpdateUrl()}>
                    {t('settings.about.updateUrl.save')}
                  </Button>
                </div>
              </FormField>
            </div>
          </details>
          <div className="st-sep" />
          <p className="st-hint" style={{ margin: 0 }}>
            {t('settings.about.licensesPrefix', { note: about.licensesNote })}
          </p>
          <p className="st-hint" style={{ margin: '6px 0 0' }}>
            {about.copyright}
          </p>
          <div className="st-sep" />
          <details className="st-advanced">
            <summary>{t('settings.about.thirdParty.components')}</summary>
            <div className="st-advanced-body">
              <table className="st-table" style={{ textAlign: 'left' }}>
                <thead>
                  <tr>
                    <th style={{ width: 160 }}>{t('settings.about.thirdParty.components')}</th>
                    <th style={{ width: 120 }}>{t('settings.about.thirdParty.license')}</th>
                    <th>{t('settings.about.thirdParty.source')}</th>
                  </tr>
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
            </div>
          </details>
          <p className="st-hint" style={{ marginBottom: 0 }}>
            {t('settings.about.licensesNote')}
          </p>
        </Card>
      </section>
    </div>
  )
}
