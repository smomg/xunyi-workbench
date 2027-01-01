import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { JobRow, JobStatus, JobSummary } from '@shared/ipc-contract'
import { isTerminalJobStatus } from '@shared/status'
import { useProject } from './project-context'
import './task-panel.css'

/**
 * 全局任务面板 —— E12 阶段 9（状态按 R-028 的 8 态）。
 *
 * 顶栏右侧一个「任务」按钮，角标 = 未完成数（pending + submitting + queued + generating + unknown）。
 * 点开是浮动面板（不跳页）：
 *   · 状态筛选（全部 / 待提交 / 进行中 / 状态未知 / 失败 / 成功）
 *   · 列表：镜头号、类型、状态、时间；点一行跳到该镜头（切到「分镜」页并选中）
 *   · 行操作：取消（未终态）、重试（failed）、状态未知裁决（确认未接受 / 放弃）
 *   · 面板打开且页面可见时每 3 秒刷新；关闭即停止轮询（只补一次角标）
 */

type FilterKey = 'all' | 'pending' | 'active' | 'unknown' | 'failed' | 'succeeded'

const FILTERS: { key: FilterKey; labelKey: string }[] = [
  { key: 'all', labelKey: 'taskPanel.filters.all' },
  { key: 'pending', labelKey: 'taskPanel.filters.pending' },
  { key: 'active', labelKey: 'taskPanel.filters.active' },
  { key: 'unknown', labelKey: 'taskPanel.filters.unknown' },
  { key: 'failed', labelKey: 'taskPanel.filters.failed' },
  { key: 'succeeded', labelKey: 'taskPanel.filters.succeeded' },
]

/** 状态文案映射到当前语言（不改 `shared/status.ts` 的中文标签） */
const STATUS_LABEL_KEYS: Record<JobStatus, string> = {
  pending: 'taskPanel.status.pending',
  submitting: 'taskPanel.status.submitting',
  queued: 'taskPanel.status.queued',
  generating: 'taskPanel.status.generating',
  succeeded: 'taskPanel.status.succeeded',
  failed: 'taskPanel.status.failed',
  unknown: 'taskPanel.status.unknown',
  cancelled: 'taskPanel.status.cancelled',
}

const STATUS_CLASS: Record<JobStatus, string> = {
  pending: 'c-pending',
  submitting: 'c-rebound',
  queued: 'c-rebound',
  generating: 'c-rebound',
  succeeded: 'c-ok',
  failed: 'c-missing',
  unknown: 'c-conflict',
  cancelled: 'c-cancelled',
}

const POLL_MS = 3000

function errText(e: unknown): string {
  if (e instanceof Error) return e.message
  return String(e)
}

function matchFilter(job: JobRow, filter: FilterKey): boolean {
  if (filter === 'all') return true
  if (filter === 'active') {
    return job.status === 'submitting' || job.status === 'queued' || job.status === 'generating'
  }
  return job.status === filter
}

/** 镜头号从请求快照里读（建任务时就固定了），没有就退回 shotBizId */
function shotNoOf(job: JobRow): string {
  const shot = job.request?.shot
  if (shot && typeof shot === 'object' && !Array.isArray(shot)) {
    const n = (shot as Record<string, unknown>).shotNumber
    if (typeof n === 'number' && Number.isFinite(n)) return `S${String(n).padStart(3, '0')}`
  }
  return job.shotBizId ?? '—'
}

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString()
  } catch {
    return String(ts)
  }
}

export default function TaskPanel({
  onJump,
  page = false,
}: {
  onJump: (shotBizId: string, episodeBizId: string | null) => void
  /** true = 作为「任务中心」页面内容渲染（不渲染下拉按钮，列表常驻） */
  page?: boolean
}): React.JSX.Element {
  const { t } = useTranslation()
  const { root } = useProject()
  const [open, setOpen] = useState(false)
  const [summary, setSummary] = useState<JobSummary | null>(null)
  const [jobs, setJobs] = useState<JobRow[]>([])
  const [filter, setFilter] = useState<FilterKey>('all')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async (withList: boolean): Promise<void> => {
    const r = root.trim()
    if (!r) {
      setSummary(null)
      setJobs([])
      return
    }
    try {
      const s = await window.api.query('job.summary', { root: r })
      setSummary(s)
      if (withList) setJobs(await window.api.query('job.list', { root: r }))
      setError(null)
    } catch (e) {
      if (withList) setError(errText(e))
    }
  }, [root])

  // 换工程 / 关面板后补一次角标（不常驻轮询）
  useEffect(() => { void load(false) }, [load])

  // 别处刚建了任务（批量 / 单镜生成）→ 补一次角标，事件驱动不开轮询
  useEffect(() => {
    const onChange = (): void => { void load(false) }
    window.addEventListener('wb:jobs-changed', onChange)
    return () => window.removeEventListener('wb:jobs-changed', onChange)
  }, [load])

  // 面板打开才轮询；页面不可见的那些拍跳过（任务中心页面常驻时同样轮询）
  useEffect(() => {
    if (!(open || page) || !root.trim()) return
    let alive = true
    const tick = async (): Promise<void> => {
      if (!alive) return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      await load(true)
    }
    void tick()
    const timer = setInterval(() => { void tick() }, POLL_MS)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [open, page, root, load])

  function toggleOpen(): void {
    const next = !open
    setOpen(next)
    // 关闭：轮询停，但角标补一次，避免落后于最后一次刷新
    if (!next) void load(false)
  }

  const activeCount = summary
    ? summary.pending + summary.submitting + summary.queued + summary.generating + summary.unknown
    : 0

  const visible = jobs.filter((j) => matchFilter(j, filter))

  async function act(
    job: JobRow,
    action: 'cancel' | 'retry' | 'resolveRetry' | 'resolveCancel',
  ): Promise<void> {
    const r = root.trim()
    if (!r) return
    setBusy(job.bizId)
    setError(null)
    try {
      if (action === 'cancel') {
        await window.api.cmd('job.cancel', { root: r, jobBizId: job.bizId })
      } else if (action === 'retry') {
        await window.api.cmd('job.retry', { root: r, jobBizId: job.bizId })
      } else {
        await window.api.cmd('job.resolveNeedsConfirm', {
          root: r,
          jobBizId: job.bizId,
          decision: action === 'resolveRetry' ? 'retry' : 'cancel',
        })
      }
      await load(true)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className={page ? 'task-page' : 'task-panel-root'}>
      {!page && (
        <button
          className={`task-btn${open ? ' on' : ''}`}
          onClick={toggleOpen}
          title={t('taskPanel.buttonTitle')}
        >
          {t('taskPanel.title')}
          {activeCount > 0 && <span className="task-badge">{activeCount}</span>}
        </button>
      )}

      {(open || page) && (
        <div className="task-panel" role={page ? undefined : 'dialog'} aria-label={t('taskPanel.aria')}>
          <div className="task-panel-head">
            <b>{page ? t('taskPanel.pageTitle') : t('taskPanel.title')}</b>
            <span className="muted">{t('taskPanel.summary.incomplete', { count: activeCount })}</span>
            <span className="muted">
              {t('taskPanel.summary.line', {
                pending: summary?.pending ?? 0,
                running: summary ? summary.submitting + summary.queued + summary.generating : 0,
                unknown: summary?.unknown ?? 0,
              })}
            </span>
            {!page && <button className="ghost task-close" onClick={toggleOpen}>{t('common.close')}</button>}
          </div>

          <div className="task-filters">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                className={`task-filter${filter === f.key ? ' on' : ''}`}
                onClick={() => setFilter(f.key)}
              >
                {t(f.labelKey)}
              </button>
            ))}
          </div>

          {error && <p className="task-error">{error}</p>}

          <div className="task-list">
            {visible.length === 0 && (
              <p className="empty">
                {jobs.length === 0 ? t('taskPanel.empty.noTasks') : t('taskPanel.empty.noMatch')}
              </p>
            )}
            {visible.map((job) => (
              <div
                key={job.bizId}
                className={`task-row${job.shotBizId ? ' jumpable' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => {
                  if (!job.shotBizId) return
                  onJump(job.shotBizId, job.episodeBizId)
                  if (!page) setOpen(false)
                }}
                onKeyDown={(e) => {
                  // 只认行本身的回车/空格；行内按钮的键盘事件不能顺带跳页
                  if (e.target !== e.currentTarget) return
                  if (e.key !== 'Enter' && e.key !== ' ') return
                  if (!job.shotBizId) return
                  e.preventDefault()
                  onJump(job.shotBizId, job.episodeBizId)
                  if (!page) setOpen(false)
                }}
                title={`${job.bizId} · ${job.providerId}/${job.modelId}`}
              >
                <span className="task-shot">{shotNoOf(job)}</span>
                <span className="task-kind">{job.kind === 'image' ? t('taskPanel.kinds.image') : t('taskPanel.kinds.video')}</span>
                <span className={`chip task-status ${STATUS_CLASS[job.status]}`}>
                  {t(STATUS_LABEL_KEYS[job.status])}
                </span>
                <span className="task-time">{formatTime(job.updatedAt)}</span>
                <span className="task-actions" onClick={(e) => e.stopPropagation()}>
                  {!isTerminalJobStatus(job.status) && job.status !== 'failed' && (
                    <button className="ghost" disabled={busy !== null} onClick={() => void act(job, 'cancel')}>
                      {t('taskPanel.actions.cancel')}
                    </button>
                  )}
                  {job.status === 'unknown' && (
                    <>
                      <button className="ghost" disabled={busy !== null} onClick={() => void act(job, 'resolveRetry')}>
                        {t('taskPanel.actions.confirmNotAccepted')}
                      </button>
                      <button className="ghost" disabled={busy !== null} onClick={() => void act(job, 'resolveCancel')}>
                        {t('taskPanel.actions.giveUp')}
                      </button>
                    </>
                  )}
                  {job.status === 'failed' && (
                    <button className="ghost" disabled={busy !== null} onClick={() => void act(job, 'retry')}>
                      {t('taskPanel.actions.retry')}
                    </button>
                  )}
                </span>
              </div>
            ))}
          </div>

          <p className="muted task-hint">
            {t('taskPanel.hint')}
          </p>
        </div>
      )}
    </div>
  )
}
