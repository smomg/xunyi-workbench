/**
 * 设置 →「通用设置」（UI-14）。
 *
 * 启动行为固定为「自动打开上次项目 / 不可用回我的项目」（R-041，不提供开关）；
 * 主题与工具栏共用同一份主题状态；关闭行为支持「退出前提示 / 直接退出 / 最小化到托盘」（R-024 / E-43）；
 * 语言 V1.0 仅中文，只读。
 *
 * 开关统一用 UI-15 Switch：点击立即保存，保存失败恢复原值（UI-14 §5.6）。
 */

import { useCallback, useEffect, useState } from 'react'
import type { AppSettingsPatch, AppSettingsView, JobPoolStatus } from '@shared/ipc-contract'
import {
  DOC_IMPORT_MAX_BYTES_MAX,
  DOC_IMPORT_MAX_BYTES_MIN,
} from '@shared/doc-import-limits'
import { useTheme, type Theme } from './theme'
import { errText } from './settings-format'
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

const CLOSE_LABELS: Record<AppSettingsView['closeAction'], string> = {
  prompt: '退出前提示',
  quit: '直接退出',
  tray: '最小化到托盘',
}

const THEME_LABELS: Record<Theme, string> = { dark: '深色', light: '浅色' }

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
  useUnsavedChanges('settingsGeneralTasks', taskDirty, '通用设置（任务参数尚未自动保存）')
  useUnsavedChanges('settingsGeneralImportLimit', importDirty, '通用设置（资料导入上限未保存）')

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
      setError(`任务轮询间隔必须是 ${POLL_INTERVAL_MIN}–${POLL_INTERVAL_MAX} 的整数（毫秒）`)
      return
    }
    if (concurrencyImage === null || concurrencyVideo === null) {
      setError(`并发池必须是 ${CONCURRENCY_MIN}–${CONCURRENCY_MAX} 的整数`)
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
      setNotice('任务设置已保存（轮询间隔下一拍生效；并发池下一批任务生效）')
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
      setError(`资料导入单文件上限必须是 ${IMPORT_MIN_MB}–${IMPORT_MAX_MB} 的整数（MB）`)
      return
    }
    setImportSaving(true)
    setError(null)
    setNotice(null)
    try {
      const next = await window.api.cmd('settings.save', { docImportMaxBytes: mb * BYTES_PER_MB })
      setSettings(next)
      setNotice(`资料导入单文件上限已改为 ${mb} MB（导入向导与主进程校验同一口径）`)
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
      setNotice('已保存')
    } catch (e) {
      // UI-14 §5.6：保存失败恢复原值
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
            title="设置读取失败"
            description={page.error ?? '请重试；读取失败不代表设置项为空。'}
            action={<Button variant="ghost" onClick={() => void load()}>重试</Button>}
          />
        </div>
      )
    }
    return (
      <div className="settings-panel">
        <LoadingBlock message="正在读取设置…" />
      </div>
    )
  }

  return (
    <div className="settings-panel">
      {(error ?? page.error) && <div className="st-banner bad" role="alert">{error ?? page.error}</div>}
      {notice && <div className="st-banner good">{notice}</div>}

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">启动行为</h2>
        </div>
        <Card>
          <div className="st-row">
            <span className="st-row-label">启动后进入</span>
            <span className="st-value">上次打开的项目</span>
            <span className="st-tag">固定行为</span>
          </div>
          <p className="st-hint">
            依据 R-041：启动时自动打开上次项目；项目不可用（目录不存在、库异常或身份不一致）时
            回到「我的项目」并提示原因。该行为不提供开关。
          </p>
          <div className="st-row" style={{ marginTop: 12 }}>
            <Switch
              id="general-update-check"
              checked={settings.updateCheck}
              disabled={busy}
              label="启动时检查软件更新"
              onChange={(v) => void patch({ updateCheck: v })}
            />
          </div>
          <p className="st-hint">
            默认开启。开启后软件启动完成后检查一次版本；检查失败不影响使用，不自动下载或安装。
            更新服务地址未配置时，检查只显示「未配置更新服务」，地址可在「关于」里配置。
          </p>
          <div className="st-row" style={{ marginTop: 12 }}>
            <Switch
              id="general-check-unfinished"
              checked={settings.checkUnfinishedTasks}
              disabled={busy}
              label="启动时检查未完成任务"
              onChange={(v) => void patch({ checkUnfinishedTasks: v })}
            />
          </div>
          <p className="st-hint">
            默认开启。依据 UI-14 §5.3-B：启动后只读检查本机未完成任务（待提交 / 进行中 / 状态未知），
            在应用内给出提示；不阻塞主界面启动，不自动刷新服务商状态，也不自动重新提交。
          </p>
        </Card>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">任务</h2>
        </div>
        <Card>
          <FormField label="任务轮询间隔（毫秒）" htmlFor="general-poll-interval">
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
          <p className="st-hint">
            默认 5000（5 秒）。后台轮询按此间隔读取任务状态；修改后下一拍生效。
            文档未规定此项的放置位置，按任务要求放在「通用设置」。
          </p>

          <FormField label="图片并发池" htmlFor="general-image-pool">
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
          <FormField label="视频并发池" htmlFor="general-video-pool">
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
          <p className="st-hint">
            依据 FR-5.3：两个独立并发池，图池默认 6 / 视频池默认 4（图池含局部优化）。
            两池独立计数、互不占额度；范围 1–20。修改后自动保存（输入停止约 0.8 秒）。
          </p>

          <div className="st-row" style={{ marginTop: 12 }}>
            <span className="st-row-label">当前池占用</span>
            <span className="st-value">
              {pools
                ? `图池 ${pools.image.active}/${pools.image.limit} · 视频池 ${pools.video.active}/${pools.video.limit}`
                : '—'}
            </span>
            <span className="st-tag">实时</span>
          </div>
          <p className="st-hint">
            只显示主进程实测的正在执行任务数与当前设置上限，空闲时就是 0；不显示估算值。
            {taskSaving ? ' 正在保存任务设置…' : ' 修改后立即保存，无需手动提交。'}
          </p>
        </Card>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">资料导入</h2>
        </div>
        <Card>
          <FormField label="单个资料文件上限（MB）" htmlFor="general-doc-import-limit">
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
          <p className="st-hint">
            依据 UI-05 §8.4：文件大小限制由系统配置决定，导入向导会显示当前允许的最大文件大小；
            主进程按同一设置校验，超过上限的文件会在文件列表里标记失败，不影响其它文件。
          </p>
          <div className="st-row" style={{ marginTop: 12 }}>
            <Button variant="primary" loading={importSaving} onClick={() => void saveImportLimit()}>
              保存资料导入上限
            </Button>
          </div>
        </Card>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">外观</h2>
        </div>
        <Card>
          <FormField label="主题">
            <RadioGroup
              name="theme"
              inline
              ariaLabel="主题"
              value={theme}
              options={[
                { value: 'dark', label: THEME_LABELS.dark },
                { value: 'light', label: THEME_LABELS.light },
              ]}
              onChange={(v) => setTheme(v as Theme)}
            />
          </FormField>
          <p className="st-hint">
            切换立即生效，与顶部工具栏的主题按钮是同一份状态。UI-14 未把「主题」定义为通用设置字段，
            本项按 UI-15「主题由应用级状态统一管理」接入；偏好保存在本机界面存储，不写入项目库。
          </p>
        </Card>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">关闭行为</h2>
        </div>
        <Card>
          <FormField label="关闭窗口时" htmlFor="general-close-action">
            <Select
              id="general-close-action"
              style={{ maxWidth: 260 }}
              value={settings.closeAction}
              disabled={busy}
              options={[
                { value: 'prompt', label: CLOSE_LABELS.prompt },
                { value: 'quit', label: CLOSE_LABELS.quit },
                { value: 'tray', label: CLOSE_LABELS.tray },
              ]}
              onChange={(e) => void patch({ closeAction: e.target.value as AppSettingsView['closeAction'] })}
            />
          </FormField>
          <p className="st-hint">
            依据 R-024：关闭窗口时选择「退出前提示」会先弹「退出软件？」确认，取消则不退出；
            选择「直接退出」则不再确认；选择「最小化到托盘」会把窗口隐藏到系统托盘，
            双击托盘图标或点「显示主窗口」恢复。已提交到服务商的云端任务不会被取消，
            任务轮询在后台继续，任务记录也不会被删除或重置。托盘菜单里另有「退出」。
          </p>
        </Card>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">通知</h2>
        </div>
        <Card>
          <div className="st-row">
            <Switch
              id="general-desktop-notifications"
              checked={settings.desktopNotifications}
              disabled={busy}
              label="桌面通知"
              onChange={(v) => void patch({ desktopNotifications: v })}
            />
          </div>
          <p className="st-hint">
            默认开启。任务进入成功 / 失败 / 状态未知 / 下载失败且窗口未聚焦时，发送 Windows 系统通知；
            点击通知会聚焦窗口并打开任务中心对应任务。关闭后软件内部通知仍正常工作。
          </p>
          <div className="st-row" style={{ marginTop: 12 }}>
            <Switch
              id="general-notify-task"
              checked={settings.notifyTaskComplete}
              disabled={busy}
              label="任务完成通知"
              onChange={(v) => void patch({ notifyTaskComplete: v })}
            />
          </div>
          <p className="st-hint">
            默认开启。图片 / 视频生成任务成功、失败、状态未知或结果下载失败时允许发送 Windows 通知；
            必须同时开启「桌面通知」，同一任务同一状态只通知一次。
          </p>
          <div className="st-row" style={{ marginTop: 12 }}>
            <Switch
              id="general-notify-system"
              checked={settings.notifySystemError}
              disabled={busy}
              label="系统异常通知"
              onChange={(v) => void patch({ notifySystemError: v })}
            />
          </div>
          <p className="st-hint">
            默认开启。应用异常、项目路径 / 数据库异常与备份失败时允许发送 Windows 通知；
            必须同时开启「桌面通知」。系统异常同时会在主界面顶部横幅显示，不会只靠系统通知。
          </p>
        </Card>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">语言</h2>
        </div>
        <Card>
          <FormField label="界面语言" htmlFor="general-language">
            <div className="st-row">
              <TextInput id="general-language" style={{ maxWidth: 260 }} value="中文（简体）" readOnly disabled />
              <span className="st-tag">只读</span>
            </div>
          </FormField>
          <p className="st-hint">V1.0 仅支持中文。文档未规定其他语言选项，因此不提供切换。</p>
        </Card>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">未实现项（明示）</h2>
        </div>
        <Card>
          <ul className="st-hint" style={{ margin: 0, paddingLeft: 18 }}>
            <li>自动下载 / 安装更新：未实现（只检查版本，不安装）。</li>
            <li>项目迁移：V1.0 不提供（默认位置修改不移动已有项目，R-002）。</li>
          </ul>
        </Card>
      </section>
    </div>
  )
}
