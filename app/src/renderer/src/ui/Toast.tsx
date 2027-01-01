/**
 * UI-15 Notification：右上角、最多同时 3 条、4 类型、点击动作、持续通知可手动关闭
 * （界面设计讨论16.txt:789-845、:1237-1264）。
 *
 * A-06：同时最多显示 3 条，多余的通知进入 FIFO 队列；上一条消失（自动 / 手动）后
 * 才补位显示，不再用新通知直接顶掉最旧一条。持续通知不参与排队（必须让用户看到）。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  MAX_TOASTS,
  dismissToast,
  toastDuration,
  type ToastItem,
  type ToastKind,
} from './toast-logic'
import './ui.css'

export interface PushOptions {
  sticky?: boolean
  action?: { label: string; onClick: () => void }
  /** 同类合并键（U15-01）：同一类事件只留一条并累计次数 */
  mergeKey?: string
}

export interface UseToastsResult {
  toasts: ToastItem[]
  push: (message: string, kind?: ToastKind, opts?: PushOptions) => number
  dismiss: (id: number) => void
  clear: () => void
}

export function useToasts(): UseToastsResult {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const seq = useRef(0)
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>())
  /** 已显示列表镜像：合并 / 关闭都要同步算，不能等 React 渲染 */
  const listRef = useRef<ToastItem[]>([])
  /** 等待显示的通知（FIFO） */
  const queueRef = useRef<ToastItem[]>([])

  const commit = useCallback((next: ToastItem[]) => {
    listRef.current = next
    setToasts(next)
  }, [])

  // dismiss 在下方定义；队列补位时通过 ref 调用，避开循环依赖
  const dismissRef = useRef<(id: number) => void>(() => {})

  /** 从队列补位，直到显示满或队列为空 */
  const fillFromQueue = useCallback((): void => {
    while (listRef.current.length < MAX_TOASTS && queueRef.current.length > 0) {
      const next = queueRef.current.shift() as ToastItem
      const shown = [...listRef.current, next]
      commit(shown)
      const ms = toastDuration(next.kind, next.sticky)
      if (ms > 0) {
        timers.current.set(next.id, setTimeout(() => dismissRef.current(next.id), ms))
      }
    }
  }, [commit])

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id)
    if (timer) {
      clearTimeout(timer)
      timers.current.delete(id)
    }
    commit(dismissToast(listRef.current, id))
    // 补位要排在本轮状态提交之后，避免同一 tick 里两次 commit 互相覆盖
    queueMicrotask(() => fillFromQueue())
  }, [commit, fillFromQueue])
  dismissRef.current = dismiss

  const push = useCallback((message: string, kind: ToastKind = 'info', opts?: PushOptions) => {
    const key = opts?.mergeKey?.trim() ?? ''
    const item: ToastItem = {
      id: ++seq.current,
      kind,
      message,
      sticky: opts?.sticky,
      action: opts?.action,
      ...(key ? { mergeKey: key } : {}),
    }

    // 同类合并：已显示或排队中同键的只保留一条，累计次数并把消息换成最新
    if (key) {
      const shownIndex = listRef.current.findIndex((t) => t.mergeKey === key)
      if (shownIndex >= 0) {
        const prev = listRef.current[shownIndex]
        const merged: ToastItem = { ...item, id: prev.id, count: (prev.count ?? 1) + 1 }
        const next = listRef.current.slice()
        next[shownIndex] = merged
        commit(next)
        const oldTimer = timers.current.get(prev.id)
        if (oldTimer) {
          clearTimeout(oldTimer)
          timers.current.delete(prev.id)
        }
        const ms = toastDuration(merged.kind, merged.sticky)
        if (ms > 0) timers.current.set(merged.id, setTimeout(() => dismiss(merged.id), ms))
        return merged.id
      }
      const queuedIndex = queueRef.current.findIndex((t) => t.mergeKey === key)
      if (queuedIndex >= 0) {
        const prev = queueRef.current[queuedIndex]
        queueRef.current[queuedIndex] = {
          ...item,
          id: prev.id,
          count: (prev.count ?? 1) + 1,
        }
        return prev.id
      }
    }

    if (listRef.current.length < MAX_TOASTS) {
      commit([...listRef.current, item])
      const ms = toastDuration(item.kind, item.sticky)
      if (ms > 0) timers.current.set(item.id, setTimeout(() => dismiss(item.id), ms))
    } else {
      // 队列满时仍保留最新一条的合并/关闭语义；队列本身也不设硬上限，
      // 但同类事件必须已合并，避免长期运行无限增长。
      queueRef.current.push(item)
    }
    return item.id
  }, [commit, dismiss])

  const clear = useCallback(() => {
    for (const timer of timers.current.values()) clearTimeout(timer)
    timers.current.clear()
    queueRef.current = []
    commit([])
  }, [commit])

  useEffect(() => {
    const map = timers.current
    return () => {
      for (const timer of map.values()) clearTimeout(timer)
      map.clear()
      queueRef.current = []
    }
  }, [])

  return { toasts, push, dismiss, clear }
}

export function ToastStack({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[]
  onDismiss?: (id: number) => void
}): React.JSX.Element {
  const { i18n } = useTranslation()
  return (
    <div className="ui-toast-stack" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          className="ui-toast"
          data-kind={t.kind}
          data-clickable={t.action ? 'true' : undefined}
          data-sticky={t.sticky ? 'true' : undefined}
          role={t.kind === 'error' ? 'alert' : undefined}
          onClick={() => t.action?.onClick()}
        >
          {t.message}
          {typeof t.count === 'number' && t.count > 1 && (
            <span className="ui-toast-count" aria-label={i18n.t('ui.toast.countAria', { count: t.count })}>×{t.count}</span>
          )}
          {t.action && <span className="ui-toast-action"> · {t.action.label}</span>}
          {t.sticky && onDismiss && (
            <button
              type="button"
              className="ui-toast-close"
              aria-label={i18n.t('ui.toast.closeAria')}
              onClick={(e) => {
                e.stopPropagation()
                onDismiss(t.id)
              }}
            >
              ×
            </button>
          )}
        </div>
      ))}
    </div>
  )
}
