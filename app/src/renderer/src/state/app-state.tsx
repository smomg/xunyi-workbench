/**
 * 全局状态边界（UI-15 §16 / 讨论20 R-021）。
 *
 * 本文件只建立「应用状态」与「项目状态」两层，并托管全局通知：
 *   A 应用状态：booting 启动中 / ready 正常 / quitting 退出中 / error 异常
 *   B 项目状态：none 未打开 / opening 打开中 / open 正常 / path-error 路径异常 / db-error 数据库异常
 *   C 页面状态：由 hooks/usePageState 提供（页面级，不在此）
 *   D 任务状态：由 state/tasks.tsx 的 TasksProvider 维护，页面只订阅
 *
 * 拆分理由：任务状态不能随页面卸载消失；项目异常要由外壳统一提示，
 * 不能让每个页面各写一份「项目打不开」。
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { useProject } from '../project-context'
import { ToastStack, useToasts } from '../ui/Toast'
import type { PushOptions } from '../ui/Toast'
import type { ToastItem, ToastKind } from '../ui/toast-logic'

export type AppPhase = 'booting' | 'ready' | 'quitting' | 'error'
export type ProjectPhase = 'none' | 'opening' | 'open' | 'path-error' | 'db-error'

/** 旧调用点用 info / good / bad 表达通知类型，这里统一映射到 UI-15 的 4 类型 */
export type LegacyToastKind = 'info' | 'good' | 'bad'
/** 通知类型：旧 3 值 + UI-15 四类型都收（同一入口不逼调用方记两套名字） */
export type NotifyKind = LegacyToastKind | ToastKind

export interface AppStateValue {
  appPhase: AppPhase
  appError: string | null
  projectPhase: ProjectPhase
  projectError: string | null
  /** 全局通知（右上角，跨页面不丢） */
  notifications: ToastItem[]
  setAppPhase: (phase: AppPhase, error?: string | null) => void
  reportAppError: (message: string) => void
  clearAppError: () => void
  setProjectPhase: (phase: ProjectPhase, error?: string | null) => void
  beginProjectOpen: () => void
  reportProjectFailure: (e: unknown) => void
  notify: (message: string, kind?: LegacyToastKind) => void
  /** UI-15 四种通知类型的直通入口（任务通知需要 action / sticky） */
  notifyToast: (message: string, kind: ToastKind, opts?: PushOptions) => void
  /**
   * 持续通知：不自动消失，需用户关闭（备份失败 / 路径异常 / 数据库异常 / 重要任务失败）。
   * `opts.mergeKey` 用于同类合并（连续失败不刷屏）。
   */
  notifySticky: (message: string, kind?: NotifyKind, opts?: Omit<PushOptions, 'sticky'>) => void
  dismissNotification: (id: number) => void
}

const Ctx = createContext<AppStateValue | null>(null)

export function useAppState(): AppStateValue {
  const c = useContext(Ctx)
  if (!c) throw new Error('useAppState 必须在 AppStateProvider 内使用')
  return c
}

const KIND_MAP: Record<LegacyToastKind, ToastKind> = {
  info: 'info',
  good: 'success',
  bad: 'error',
}

/** 旧 3 值 + UI-15 四类型 → ToastKind；认不出就用 fallback（默认值由调用点给） */
function toastKindOf(kind: NotifyKind | undefined, fallback: ToastKind): ToastKind {
  if (kind === 'good') return 'success'
  if (kind === 'bad') return 'error'
  if (kind === 'success' || kind === 'warning' || kind === 'error' || kind === 'info') return kind
  return fallback
}

export function classifyProjectError(e: unknown): ProjectPhase {
  const msg = e instanceof Error ? e.message : String(e)
  // 主进程 project.info 对「目录里没有 project.db」抛固定文案；其余按数据库异常处理
  if (msg.includes('project.db') || msg.includes('ENOENT') || msg.includes('不是工程目录')) {
    return 'path-error'
  }
  return 'db-error'
}

/**
 * 项目状态桥：把 ProjectProvider 的真实状态映射成项目状态；
 * 打开失败由调用方（Shell）通过 reportProjectFailure 上报。
 */
function ProjectStateBridge(): null {
  const { root, ready } = useProject()
  const { appPhase, setAppPhase, setProjectPhase } = useAppState()

  useEffect(() => {
    if (ready && appPhase === 'booting') setAppPhase('ready')
  }, [ready, appPhase, setAppPhase])

  useEffect(() => {
    if (!ready) return
    setProjectPhase(root.trim() ? 'open' : 'none')
  }, [ready, root, setProjectPhase])

  return null
}

/**
 * 启动提示桥（R-041）：自动打开上次项目失败时，只弹一条通知说明原因，
 * 然后清空 —— 不阻塞启动、不重复弹。
 */
function StartupNoticeBridge(): null {
  const { startupNotice, clearStartupNotice } = useProject()
  const { notify } = useAppState()

  useEffect(() => {
    if (!startupNotice) return
    notify(startupNotice, 'bad')
    clearStartupNotice()
  }, [startupNotice, clearStartupNotice, notify])

  return null
}

/**
 * 工程锁提示桥（任务 C）：打开成功但锁在 24h 内被另一台电脑持有时，
 * 只提示一次（info 级，不拦打开），然后清空。
 */
function ProjectWarningBridge(): null {
  const { projectWarning, clearProjectWarning } = useProject()
  const { notify } = useAppState()

  useEffect(() => {
    if (!projectWarning) return
    notify(projectWarning, 'info')
    clearProjectWarning()
  }, [projectWarning, clearProjectWarning, notify])

  return null
}

export function AppStateProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [appPhase, setAppPhaseState] = useState<AppPhase>('booting')
  const [appError, setAppError] = useState<string | null>(null)
  const [projectPhase, setProjectPhaseState] = useState<ProjectPhase>('none')
  const [projectError, setProjectError] = useState<string | null>(null)
  const { toasts, push, dismiss } = useToasts()

  const setAppPhase = useCallback((phase: AppPhase, error: string | null = null) => {
    setAppPhaseState(phase)
    setAppError(phase === 'error' ? error : null)
  }, [])

  const reportAppError = useCallback((message: string) => {
    setAppPhaseState('error')
    setAppError(message)
  }, [])

  const clearAppError = useCallback(() => {
    setAppPhaseState('ready')
    setAppError(null)
  }, [])

  const setProjectPhase = useCallback((phase: ProjectPhase, error: string | null = null) => {
    setProjectPhaseState(phase)
    setProjectError(phase === 'path-error' || phase === 'db-error' ? error : null)
  }, [])

  const beginProjectOpen = useCallback(() => {
    setProjectPhaseState('opening')
    setProjectError(null)
  }, [])

  const reportProjectFailure = useCallback((e: unknown) => {
    const phase = classifyProjectError(e)
    const message = e instanceof Error ? e.message : String(e)
    setProjectPhaseState(phase)
    setProjectError(message)
  }, [])

  const notify = useCallback((message: string, kind: LegacyToastKind = 'info') => {
    push(message, KIND_MAP[kind])
  }, [push])

  const notifySticky = useCallback((
    message: string,
    kind: NotifyKind = 'bad',
    opts?: Omit<PushOptions, 'sticky'>,
  ) => {
    push(message, toastKindOf(kind, 'error'), { ...opts, sticky: true })
  }, [push])

  const notifyToast = useCallback((message: string, kind: ToastKind, opts?: PushOptions) => {
    push(message, kind, opts)
  }, [push])

  // 退出中：窗口关闭前标一次，页面不得再发起新的写操作
  useEffect(() => {
    const onBeforeUnload = (): void => {
      setAppPhaseState('quitting')
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  const value = useMemo<AppStateValue>(() => ({
    appPhase,
    appError,
    projectPhase,
    projectError,
    notifications: toasts,
    setAppPhase,
    reportAppError,
    clearAppError,
    setProjectPhase,
    beginProjectOpen,
    reportProjectFailure,
    notify,
    notifySticky,
    notifyToast,
    dismissNotification: dismiss,
  }), [
    appPhase, appError, projectPhase, projectError, toasts,
    setAppPhase, reportAppError, clearAppError, setProjectPhase,
    beginProjectOpen, reportProjectFailure, notify, notifySticky, notifyToast, dismiss,
  ])

  return (
    <Ctx.Provider value={value}>
      <ProjectStateBridge />
      <StartupNoticeBridge />
      <ProjectWarningBridge />
      {children}
      <ToastStack toasts={toasts} onDismiss={dismiss} />
    </Ctx.Provider>
  )
}
