/**
 * 后台任务状态边界（UI-15 §16-D / 讨论20 R-021）。
 *
 * 任务状态由任务服务（主进程 job API）维护；本 Provider 挂在 App 级，
 * 只做「订阅 + 缓存」：页面卸载不会清掉任务状态，页面只读不写。
 *
 * 轮询只是订阅手段：任务服务仍是唯一事实来源，页面不得据此自行改状态。
 * 任务从「运行中 → 成功 / 失败 / 状态未知 / 下载失败」时，在此统一推全局
 * Toast（UI-15 §15 / §26）；任务中心不再自己发一份。
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { JobSummary } from '@shared/ipc-contract'
import { useProject } from '../project-context'
import { useAppState } from './app-state'
import { collectTaskNotices, type TaskRowSnapshot } from './task-notices'
import i18n from '../i18n'

/** UI-01 §5.5：运行中 = 提交中 / 排队中 / 生成中 */
export function runningCount(s: JobSummary | null): number {
  if (!s) return 0
  return s.submitting + s.queued + s.generating
}

export function unfinishedCount(s: JobSummary | null): number {
  if (!s) return 0
  return s.pending + s.submitting + s.queued + s.generating + s.unknown
}

export function totalCount(s: JobSummary | null): number {
  if (!s) return 0
  return (
    s.pending + s.submitting + s.queued + s.generating +
    s.succeeded + s.failed + s.unknown + s.cancelled
  )
}

/** 点击全局任务通知后，任务中心要定位到的任务 */
export interface TaskFocus {
  projectPath: string
  jobBizId: string
  /** 每次点击都换 token，任务中心据此重新定位 */
  token: number
}

export interface TasksStateValue {
  /** 当前项目的任务状态计数；无项目时为 null */
  summary: JobSummary | null
  running: number
  /** 未完成：待提交 + 提交中 + 排队中 + 生成中 + 状态未知 */
  unfinished: number
  total: number

  loading: boolean
  error: string | null
  /** 最近一次成功刷新的时间（epoch ms） */
  updatedAt: number
  refresh: () => Promise<void>
  /** 全局通知点击后请求任务中心定位 */
  taskFocus: TaskFocus | null
  clearTaskFocus: () => void
  /** 从其它页面（如素材库「查看生成任务」）请求定位到某个任务 */
  focusTask: (projectPath: string, jobBizId: string) => void
}

const Ctx = createContext<TasksStateValue | null>(null)

export function useTasks(): TasksStateValue {
  const c = useContext(Ctx)
  if (!c) throw new Error('useTasks 必须在 TasksProvider 内使用')
  return c
}

/**
 * 外壳角标 / 任务定位订阅（性能优化）：与 loading、updatedAt 等每轮轮询都会变化的状态隔离，
 * 只在未完成数或定位请求真正变化时通知订阅者，避免每 5 秒重渲染整个当前页面。
 */
export interface TaskShellValue {
  unfinished: number
  taskFocus: TaskFocus | null
  clearTaskFocus: () => void
  focusTask: (projectPath: string, jobBizId: string) => void
}

const ShellCtx = createContext<TaskShellValue | null>(null)

export function useTaskShell(): TaskShellValue {
  const c = useContext(ShellCtx)
  if (!c) throw new Error('useTaskShell 必须在 TasksProvider 内使用')
  return c
}

const POLL_MS = 5000
const NOTIFIED_KEY = 'wb.tasks.notified'

function readNotified(): Set<string> {
  try {
    const raw = localStorage.getItem(NOTIFIED_KEY)
    if (!raw) return new Set()
    const list = JSON.parse(raw) as unknown
    if (!Array.isArray(list)) return new Set()
    return new Set(list.filter((v): v is string => typeof v === 'string').slice(-500))
  } catch {
    return new Set()
  }
}

function saveNotified(seen: Set<string>): void {
  try {
    localStorage.setItem(NOTIFIED_KEY, JSON.stringify([...seen].slice(-500)))
  } catch {
    /* 隐私模式 / 配额满：通知去重只在本会话生效 */
  }
}

export function TasksProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const { root } = useProject()
  const { notifyToast, notifySticky } = useAppState()
  const [summary, setSummary] = useState<JobSummary | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [updatedAt, setUpdatedAt] = useState(0)
  const [taskFocus, setTaskFocus] = useState<TaskFocus | null>(null)
  const alive = useRef(true)
  const prevRows = useRef<Map<string, TaskRowSnapshot> | null>(null)
  const seen = useRef<Set<string>>(readNotified())

  const clearTaskFocus = useCallback(() => setTaskFocus(null), [])
  const focusTask = useCallback((projectPath: string, jobBizId: string) => {
    setTaskFocus((prev) => ({ projectPath, jobBizId, token: (prev?.token ?? 0) + 1 }))
  }, [])

  const refresh = useCallback(async () => {
    const r = root.trim()
    setLoading(true)
    try {
      const [s, list] = await Promise.all([
        r ? window.api.query('job.summary', { root: r }) : Promise.resolve<JobSummary | null>(null),
        // 全局任务通知需要跨项目的任务行；任务中心聚合接口是唯一来源。
        window.api.query('taskCenter.list', { limit: 200 }).catch(() => null),
      ])
      if (!alive.current) return
      setSummary(s)
      setError(null)
      setUpdatedAt(Date.now())
      if (list) {
        const { notices, next } = collectTaskNotices(prevRows.current, list.rows, seen.current)
        prevRows.current = next
        if (notices.length > 0) {
          saveNotified(seen.current)
          for (const n of notices) {
            const summary = n.row.content.summary
            const subject = summary && summary !== '未关联资产 / 镜头' && summary !== 'Unlinked asset / shot'
              ? summary
              : n.row.jobBizId
            const kind = n.row.type === 'video'
              ? i18n.t('taskCenter.kinds.video')
              : i18n.t('taskCenter.kinds.image')
            const messageKey = n.type === 'succeeded'
              ? 'success'
              : n.type === 'failed'
                ? 'failed'
                : n.type === 'unknown'
                  ? 'unknown'
                  : 'downloadFailed'
            const message = i18n.t(`taskNotices.${messageKey}`, { subject, kind })
            const action = {
              label: i18n.t('taskNotices.viewTask'),
              onClick: () => setTaskFocus({
                projectPath: n.row.projectPath,
                jobBizId: n.row.jobBizId,
                token: Date.now(),
              }),
            }
            // UI-15 §26：任务完成 = 普通通知；失败 / 状态未知 / 下载失败 = 持续通知
            // （切页不消失、需手动关闭）。同类合并：同一项目同一结果类型只留一条并计数。
            if (n.kind === 'success') {
              // U10-06：同一项目同一类成功任务合并计数，不重复刷屏（Sticky 侧同样合并）
              notifyToast(message, n.kind, {
                action,
                mergeKey: `task:${n.row.projectPath}:${n.type}:success`,
              })
            } else {
              notifySticky(message, n.kind, {
                action,
                mergeKey: `task:${n.row.projectPath}:${n.type}`,
              })
            }
            // UI-14 §5.5 / UI-15：窗口未聚焦时才发 Windows 桌面通知；
            // Main 还会再按 desktopNotifications 开关与真实窗口焦点复核（设置关闭即不弹）。
            if (!document.hasFocus()) {
              const title = n.type === 'succeeded'
                ? i18n.t('taskNotices.titleCompleted')
                : n.type === 'failed'
                  ? i18n.t('taskNotices.titleFailed')
                  : n.type === 'unknown'
                    ? i18n.t('taskNotices.titleUnknown')
                    : i18n.t('taskNotices.titleDownloadFailed')
              void window.api.cmd('system.notify', {
                kind: 'task',
                title,
                body: message,
                projectPath: n.row.projectPath,
                jobBizId: n.row.jobBizId,
              }).catch(() => { /* 通知失败不影响任务与界面 */ })
            }
          }
        }
      }
    } catch (e) {
      if (!alive.current) return
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (alive.current) setLoading(false)
    }
  }, [root, notifyToast, notifySticky])

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  // 点击系统通知后 Main 已聚焦窗口；这里打开任务中心对应任务。
  useEffect(() => window.api.on((msg) => {
    if (msg.name !== 'notification.task') return
    const payload = msg.payload as { projectPath?: unknown; jobBizId?: unknown } | null
    if (typeof payload?.projectPath !== 'string' || typeof payload.jobBizId !== 'string') return
    if (!payload.projectPath || !payload.jobBizId) return
    setTaskFocus({
      projectPath: payload.projectPath,
      jobBizId: payload.jobBizId,
      token: Date.now(),
    })
  }), [])

  useEffect(() => {
    if (!root.trim()) setSummary(null)
    void refresh()
    const timer = setInterval(() => { void refresh() }, POLL_MS)
    const onChange = (): void => { void refresh() }
    window.addEventListener('wb:jobs-changed', onChange)
    return () => {
      clearInterval(timer)
      window.removeEventListener('wb:jobs-changed', onChange)
    }
  }, [root, refresh])

  const value = useMemo<TasksStateValue>(() => ({
    summary,
    running: runningCount(summary),
    unfinished: unfinishedCount(summary),
    total: totalCount(summary),
    loading,
    error,
    updatedAt,
    refresh,
    taskFocus,
    clearTaskFocus,
    focusTask,
  }), [summary, loading, error, updatedAt, refresh, taskFocus, clearTaskFocus, focusTask])

  const unfinished = unfinishedCount(summary)
  const shellValue = useMemo<TaskShellValue>(() => ({
    unfinished,
    taskFocus,
    clearTaskFocus,
    focusTask,
  }), [unfinished, taskFocus, clearTaskFocus, focusTask])

  return (
    <Ctx.Provider value={value}>
      <ShellCtx.Provider value={shellValue}>{children}</ShellCtx.Provider>
    </Ctx.Provider>
  )
}
