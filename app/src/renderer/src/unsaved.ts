/**
 * A-04 · Renderer 侧未保存编辑接入层。
 *
 * 页面统一用 `useUnsavedChanges(key, dirty, label)` 登记未保存状态；
 * 注册表变化时通过 `window.api.unsaved.report(...)` 实时同步给主进程，
 * 关闭窗口时主进程据此弹确认。这里只做前端状态，不碰 fs / db。
 */

import { useEffect } from 'react'
import {
  clearUnsavedChanges,
  getUnsavedSnapshot,
  registerUnsaved,
  setUnsavedChanges,
  subscribeUnsaved,
  type UnsavedSnapshot,
} from './unsaved-core'

let reportingStarted = false

function reportToMain(snapshot: UnsavedSnapshot): void {
  if (typeof window === 'undefined') return
  const api = window.api
  if (!api || typeof api.unsaved?.report !== 'function') return
  try {
    api.unsaved.report(snapshot)
  } catch {
    /* 上报失败不阻塞界面；下次变化还会再报 */
  }
}

/** 只启动一次：注册表每次变化（包含清空）都同步给主进程。 */
function startUnsavedReporting(): void {
  if (reportingStarted) return
  reportingStarted = true
  subscribeUnsaved(reportToMain)
}

startUnsavedReporting()

/**
 * 登记当前页面 / 编辑会话的未保存状态。
 * dirty=true 才计数；组件卸载或 dirty 变 false 时自动注销。
 */
export function useUnsavedChanges(key: string, dirty: boolean, label?: string): void {
  useEffect(
    () => registerUnsaved(key, dirty, label ?? ''),
    [key, dirty, label],
  )
}

export { clearUnsavedChanges, getUnsavedSnapshot, setUnsavedChanges, subscribeUnsaved }
export type { UnsavedSnapshot }
