/**
 * 设置 →「通用设置」（UI-14）。
 *
 * 启动行为固定为「自动打开上次项目 / 不可用回我的项目」（R-041，不提供开关）；
 * 主题与工具栏共用同一份主题状态；关闭行为支持「退出前提示 / 直接退出 / 最小化到托盘」（R-024 / E-43）；
 * 语言可跟随系统或手动选择简体中文 / English；保存到 app-settings.json。
 *
 * 开关统一用 UI-15 Switch：点击立即保存，保存失败恢复原值（UI-14 §5.6）。
 */

import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AppSettingsPatch, AppSettingsView, JobPoolStatus } from '@shared/ipc-contract'
import type { AppLanguage } from '@shared/i18n/language'
import {
  DOC_IMPORT_MAX_BYTES_MAX,
  DOC_IMPORT_MAX_BYTES_MIN,
} from '@shared/doc-import-limits'
import { useTheme, type Theme } from './theme'
import { errText } from './settings-format'
import i18n, { applyLanguageSetting } from './i18n'
import { docImportLimitDirty, taskFormDirty } from './settings-draft'
import { usePageState } from './hooks/usePageState'
import { useUnsavedChanges } from './unsaved'
import {
  Button,
  Card,
  ErrorBlock,
  FormField,
  LoadingBlock,
  RadioGroup,
  Select,
  Switch,
  TextInput,
} from './ui'

const CLOSE_LABEL_KEYS: Record<AppSettingsView['closeAction'], string> = {
  prompt: 'settings.general.closePrompt',
  quit: 'settings.general.closeQuit',
  tray: 'settings.general.closeTray',
}

const THEME_LABEL_KEYS: Record<Theme, string> = {
  dark: 'settings.general.themeDark',
  light: 'settings.general.themeLight',
}

/** 与主进程 app-settings.ts 的取值范围一致（界面先校验，服务端仍会再校验） */
const POLL_INTERVAL_MIN = 1000
const POLL_INTERVAL_MAX = 60000
const CONCURRENCY_MIN = 1
const CONCURRENCY_MAX = 20

const BYTES_PER_MB = 1024 * 1024
/** A-19：资料导入单文件上限的界面单位是 MB，范围与共享常量一致 */
const IMPORT_MAX_MB = DOC_IMPORT_MAX_BYTES_MAX / BYTES_PER_MB
const IMPORT_MIN_MB = DOC_IMPORT_MAX_BYTES_MIN / BYTES_PER_MB

interface TaskForm {
  jobPollIntervalMs: string
  concurrencyImage: string
  concurrencyVideo: string
}

function taskFormOf(settings: AppSettingsView): TaskForm {
  return {
    jobPollIntervalMs: String(settings.jobPollIntervalMs),
    concurrencyImage: String(settings.concurrencyImage),
    concurrencyVideo: String(settings.concurrencyVideo),
  }
}

function parseRange(raw: string, min: number, max: number): number | null {
  const n = Number(raw.trim())
  if (!Number.isInteger(n) || n < min || n > max) return null
  return n
}

function taskSig(f: TaskForm): string {
  return `${f.jobPollIntervalMs}|${f.concurrencyImage}|${f.concurrencyVideo}`
}

  export default function GeneralSettings(): React.JSX.Element {
    const { theme, setTheme } = useTheme()
    const { t } = useTranslation()
  const [settings, setSettings] = useState<AppSettingsView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [taskForm, setTaskForm] = useState<TaskForm>({
    jobPollIntervalMs: '',
    concurrencyImage: '',
    concurrencyVideo: '',
  })
  const [taskSaving, setTaskSaving] = useState(false)
  /** A-19：资料导入单文件上限（界面输入 MB，保存时换算成字节） */
  const [importMaxMb, setImportMaxMb] = useState('')
  const [importSaving, setImportSaving] = useState(false)
  /** 双池实时占用（来自主进程实测；没有数据就不显示数字） */
  const [pools, setPools] = useState<JobPoolStatus | null>(null)
  const page = usePageState()
  const { load: runLoad } = page

  /**
   * A-04：只登记真正会丢失的输入。
   *   · 开关 / 下拉 / 主题都即时保存，不算草稿；
   *   · 任务区停顿 800ms 自动保存，写回前（含非法值）算草稿；
   *   · 资料导入上限要手动点「保存资料导入上限」，保存前算草稿。
   */
  const taskDirty = settings !== null && taskFormDirty(settings, taskForm)
  const importDirty = settings !== null && docImportLimitDirty(settings.docImportMaxBytes, importMaxMb)
    useUnsavedChanges('settingsGeneralTasks', taskDirty, t('settings.general.unsavedTasks'))
    useUnsavedChanges('settingsGeneralImportLimit', importDirty, t('settings.general.unsavedImportLimit'))

  const load = useCallback(async (): Promise<void> => {
    await runLoad(async () => {
      setSettings(await window.api.query('settings.get', {}))
      return 1
    })
  }, [runLoad])

  useEffect(() => { void load() }, [load])

  // 设置读回后填充「任务」表单（不在输入过程中覆盖）
  useEffect(() => {
    if (settings) setTaskForm(taskFormOf(settings))
  }, [settings])

  /**
   * U14-10：任务区也按 UI-14 §5.6「设置变更后立即保存」——输入停止 800ms 后自动保存，
   * 不再要求用户再点一次「保存任务设置」。三个值都合法时才触发，避免输入途中刷错误。
   */
  useEffect(() => {
    if (!settings) return
    if (taskSig(taskForm) === taskSig(taskFormOf(settings))) return
    if (parseRange(taskForm.jobPollIntervalMs, POLL_INTERVAL_MIN, POLL_INTERVAL_MAX) === null) return
    if (parseRange(taskForm.concurrencyImage, CONCURRENCY_MIN, CONCURRENCY_MAX) === null) return
    if (parseRange(taskForm.concurrencyVideo, CONCURRENCY_MIN, CONCURRENCY_MAX) === null) return
    const timer = setTimeout(() => { void saveTaskSettings() }, 800)
    return () => clearTimeout(timer)
    // saveTaskSettings 只依赖 taskForm；用签名比较避免保存后回写再触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskForm, settings])

  // 设置读回后填充「资料导入」上限（字节 → 整数 MB，避免出现 7.999）
  useEffect(() => {
    if (settings) setImportMaxMb(String(Math.round(settings.docImportMaxBytes / BYTES_PER_MB)))
  }, [settings])

  // 双池占用：每 3 秒读一次真实值；读不到就保持「—」，不伪造数字
  useEffect(() => {
    let alive = true
    const read = async (): Promise<void> => {
      try {
        const next = await window.api.query('job.pools', {})
        if (alive) setPools((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
      } catch {
        /* 读不到就保持上一次的真实值 */
      }
    }
    void read()
    const timer = setInterval(() => { void read() }, 3000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])

  /** 保存「任务」区的三个数值（服务端仍会校验；失败回滚并提示） */
  async function saveTaskSettings(): Promise<void> {
    const jobPollIntervalMs = parseRange(taskForm.jobPollIntervalMs, POLL_INTERVAL_MIN, POLL_INTERVAL_MAX)
    const concurrencyImage = parseRange(taskForm.concurrencyImage, CONCURRENCY_MIN, CONCURRENCY_MAX)
    const concurrencyVideo = parseRange(taskForm.concurrencyVideo, CONCURRENCY_MIN, CONCURRENCY_MAX)
    if (jobPollIntervalMs === null) {
        setError(t('settings.general.pollError', { min: POLL_INTERVAL_MIN, max: POLL_INTERVAL_MAX }))
      return
    }
    if (concurrencyImage === null || concurrencyVideo === null) {
        setError(t('settings.general.concurrencyError', { min: CONCURRENCY_MIN, max: CONCURRENCY_MAX }))
      return
    }
    setTaskSaving(true)
    setError(null)
    setNotice(null)
    try {
      const next = await window.api.cmd('settings.save', {
        jobPollIntervalMs,
        concurrencyImage,
        concurrencyVideo,
      })
      setSettings(next)
        setNotice(t('settings.general.tasksSaved'))
    } catch (e) {
      setError(errText(e))
    } finally {
      setTaskSaving(false)
    }
  }

  /** A-19：保存资料导入单文件上限（MB → 字节；服务端按共享范围再校验） */
  async function saveImportLimit(): Promise<void> {
    const mb = parseRange(importMaxMb, IMPORT_MIN_MB, IMPORT_MAX_MB)
    if (mb === null) {
        setError(t('settings.general.importRangeError', { min: IMPORT_MIN_MB, max: IMPORT_MAX_MB }))
      return
    }
    setImportSaving(true)
    setError(null)
    setNotice(null)
    try {
      const next = await window.api.cmd('settings.save', { docImportMaxBytes: mb * BYTES_PER_MB })
      setSettings(next)
        setNotice(t('settings.general.importSaved', { mb }))
    } catch (e) {
      setError(errText(e))
    } finally {
      setImportSaving(false)
    }
  }

    async function patch(next: AppSettingsPatch): Promise<void> {
    const previous = settings
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      setSettings(await window.api.cmd('settings.save', next))
        setNotice(t('settings.general.saved'))
    } catch (e) {
      // UI-14 §5.6：保存失败恢复原值
      if (previous) setSettings(previous)
      setError(errText(e))
    } finally {
      setBusy(false)
      }
    }

    async function changeLanguage(nextLanguage: AppLanguage): Promise<void> {
      const previous = settings
      setBusy(true)
      setError(null)
      setNotice(null)
      try {
        const next = await window.api.cmd('settings.save', { language: nextLanguage })
        setSettings(next)
        await applyLanguageSetting(next.language)
        setNotice(i18n.t('settings.language.saved'))
      } catch (e) {
        // 保存失败恢复原值；界面语言保持不变。
        if (previous) setSettings(previous)
        setError(errText(e))
      } finally {
        setBusy(false)
      }
    }

  if (!settings) {
    if (page.phase === 'error') {
      return (
        <div className="settings-panel">
          <ErrorBlock
              title={t('settings.general.loadFailedTitle')}
              description={page.error ?? t('settings.general.loadFailedDescription')}
              action={<Button variant="ghost" onClick={() => void load()}>{t('settings.general.retry')}</Button>}
          />
        </div>
      )
    }
    return (
      <div className="settings-panel">
          <LoadingBlock message={t('settings.general.loading')} />
      </div>
    )
  }

  return (
    <div className="settings-panel">
      {(error ?? page.error) && <div className="st-banner bad" role="alert">{error ?? page.error}</div>}
      {notice && <div className="st-banner good">{notice}</div>}

      <h3 className="settings-group-title">{t('settings.general.groups.workspace')}</h3>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">{t('settings.general.startupTitle')}</h2>
        </div>
        <Card>
          <div className="st-row">
            <span className="st-row-label">{t('settings.general.startupRowLabel')}</span>
            <span className="st-value">{t('settings.general.startupRowValue')}</span>
            <span className="st-tag">{t('settings.general.startupRowTag')}</span>
          </div>
          <p className="st-hint">{t('settings.general.startupHint')}</p>
          <div className="st-row" style={{ marginTop: 12 }}>
            <Switch
              id="general-update-check"
              checked={settings.updateCheck}
              disabled={busy}
              label={t('settings.general.checkUpdates')}
              onChange={(v) => void patch({ updateCheck: v })}
            />
          </div>
          <p className="st-hint">{t('settings.general.checkUpdatesHint')}</p>
          <div className="st-row" style={{ marginTop: 12 }}>
            <Switch
              id="general-check-unfinished"
              checked={settings.checkUnfinishedTasks}
              disabled={busy}
              label={t('settings.general.checkUnfinished')}
              onChange={(v) => void patch({ checkUnfinishedTasks: v })}
            />
          </div>
          <p className="st-hint">{t('settings.general.checkUnfinishedHint')}</p>
        </Card>
      </section>

      <h3 className="settings-group-title">{t('settings.general.groups.work')}</h3>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">{t('settings.general.tasksTitle')}</h2>
        </div>
        <Card>
          <FormField label={t('settings.general.pollLabel')} htmlFor="general-poll-interval">
            <div className="st-row">
              <TextInput
                id="general-poll-interval"
                style={{ maxWidth: 160 }}
                inputMode="numeric"
                value={taskForm.jobPollIntervalMs}
                disabled={taskSaving}
                onChange={(e) => setTaskForm((f) => ({ ...f, jobPollIntervalMs: e.target.value }))}
              />
              <span className="st-tag">1000–60000</span>
            </div>
          </FormField>
          <p className="st-hint">{t('settings.general.pollHint')}</p>

          <FormField label={t('settings.general.imagePool')} htmlFor="general-image-pool">
            <div className="st-row">
              <TextInput
                id="general-image-pool"
                style={{ maxWidth: 120 }}
                inputMode="numeric"
                value={taskForm.concurrencyImage}
                disabled={taskSaving}
                onChange={(e) => setTaskForm((f) => ({ ...f, concurrencyImage: e.target.value }))}
              />
              <span className="st-tag">1–20</span>
            </div>
          </FormField>
          <FormField label={t('settings.general.videoPool')} htmlFor="general-video-pool">
            <div className="st-row">
              <TextInput
                id="general-video-pool"
                style={{ maxWidth: 120 }}
                inputMode="numeric"
                value={taskForm.concurrencyVideo}
                disabled={taskSaving}
                onChange={(e) => setTaskForm((f) => ({ ...f, concurrencyVideo: e.target.value }))}
              />
              <span className="st-tag">1–20</span>
            </div>
          </FormField>
          <p className="st-hint">{t('settings.general.poolsHint')}</p>

          <div className="st-row" style={{ marginTop: 12 }}>
            <span className="st-row-label">{t('settings.general.poolUsage')}</span>
            <span className="st-value">
              {pools
                ? t('settings.general.poolUsageValue', {
                  imageActive: pools.image.active,
                  imageLimit: pools.image.limit,
                  videoActive: pools.video.active,
                  videoLimit: pools.video.limit,
                })
                : '—'}
            </span>
            <span className="st-tag">{t('settings.general.realtime')}</span>
          </div>
          <p className="st-hint">
            {t('settings.general.poolMeterHint')}
            {taskSaving ? t('settings.general.savingTasks') : t('settings.general.tasksAutosaveHint')}
          </p>
        </Card>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">{t('settings.general.docImportTitle')}</h2>
        </div>
        <Card>
          <FormField label={t('settings.general.docImportLabel')} htmlFor="general-doc-import-limit">
            <div className="st-row">
              <TextInput
                id="general-doc-import-limit"
                style={{ maxWidth: 160 }}
                inputMode="numeric"
                value={importMaxMb}
                disabled={importSaving}
                onChange={(e) => setImportMaxMb(e.target.value)}
              />
              <span className="st-tag">{IMPORT_MIN_MB}–{IMPORT_MAX_MB} MB</span>
            </div>
          </FormField>
          <p className="st-hint">{t('settings.general.docImportHint')}</p>
          <div className="st-row" style={{ marginTop: 12 }}>
            <Button variant="primary" loading={importSaving} onClick={() => void saveImportLimit()}>
              {t('settings.general.saveImportLimit')}
            </Button>
          </div>
        </Card>
      </section>

      <h3 className="settings-group-title">{t('settings.general.groups.appearance')}</h3>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">{t('settings.general.appearanceTitle')}</h2>
        </div>
        <Card>
          <FormField label={t('settings.general.theme')}>
            <RadioGroup
              name="theme"
              inline
              ariaLabel={t('settings.general.themeAria')}
              value={theme}
              options={[
                { value: 'dark', label: t(THEME_LABEL_KEYS.dark) },
                { value: 'light', label: t(THEME_LABEL_KEYS.light) },
              ]}
              onChange={(v) => setTheme(v as Theme)}
            />
          </FormField>
          <p className="st-hint">{t('settings.general.themeHint')}</p>
        </Card>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">{t('settings.general.closeTitle')}</h2>
        </div>
        <Card>
          <FormField label={t('settings.general.closeWhen')} htmlFor="general-close-action">
            <Select
              id="general-close-action"
              style={{ maxWidth: 260 }}
              value={settings.closeAction}
              disabled={busy}
              options={[
                  { value: 'prompt', label: t(CLOSE_LABEL_KEYS.prompt) },
                  { value: 'quit', label: t(CLOSE_LABEL_KEYS.quit) },
                  { value: 'tray', label: t(CLOSE_LABEL_KEYS.tray) },
              ]}
              onChange={(e) => void patch({ closeAction: e.target.value as AppSettingsView['closeAction'] })}
            />
          </FormField>
          <p className="st-hint">{t('settings.general.closeHint')}</p>
        </Card>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">{t('settings.general.notificationsTitle')}</h2>
        </div>
        <Card>
          <div className="st-row">
            <Switch
              id="general-desktop-notifications"
              checked={settings.desktopNotifications}
              disabled={busy}
              label={t('settings.general.desktopNotifications')}
              onChange={(v) => void patch({ desktopNotifications: v })}
            />
          </div>
          <p className="st-hint">{t('settings.general.desktopNotificationsHint')}</p>
          <div className="st-row" style={{ marginTop: 12 }}>
            <Switch
              id="general-notify-task"
              checked={settings.notifyTaskComplete}
              disabled={busy}
              label={t('settings.general.notifyTaskComplete')}
              onChange={(v) => void patch({ notifyTaskComplete: v })}
            />
          </div>
          <p className="st-hint">{t('settings.general.notifyTaskCompleteHint')}</p>
          <div className="st-row" style={{ marginTop: 12 }}>
            <Switch
              id="general-notify-system"
              checked={settings.notifySystemError}
              disabled={busy}
              label={t('settings.general.notifySystemError')}
              onChange={(v) => void patch({ notifySystemError: v })}
            />
          </div>
          <p className="st-hint">{t('settings.general.notifySystemErrorHint')}</p>
        </Card>
      </section>

        <h3 className="settings-group-title">{t('settings.general.groups.language')}</h3>

        <section className="settings-section">
          <div className="settings-section-head">
            <h2 className="settings-section-title">{t('settings.language.section')}</h2>
          </div>
          <Card>
            <FormField label={t('settings.language.label')} htmlFor="general-language">
              <Select
                id="general-language"
                style={{ maxWidth: 260 }}
                value={settings.language}
                disabled={busy}
                options={[
                  { value: 'system', label: t('settings.language.followSystem') },
                  { value: 'zh-CN', label: '简体中文' },
                  { value: 'en-US', label: 'English' },
                ]}
                onChange={(e) => void changeLanguage(e.target.value as AppLanguage)}
              />
            </FormField>
            <p className="st-hint">{t('settings.language.hint')}</p>
          </Card>
        </section>

      <h3 className="settings-group-title">{t('settings.general.groups.development')}</h3>
      <details className="st-advanced">
        <summary>{t('settings.general.unimplementedTitle')}</summary>
        <div className="st-advanced-body">
          <ul className="st-hint" style={{ margin: 0, paddingLeft: 18 }}>
            <li>{t('settings.general.unimplementedUpdate')}</li>
            <li>{t('settings.general.unimplementedMigration')}</li>
          </ul>
        </div>
      </details>
    </div>
  )
}
