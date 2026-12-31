/**
 * UI-15 页面状态 hook：把页面级别的六态（初始/加载/正常/空/错误/保存中）
 * 收敛成一个可测的 reducer，页面不再各自手写 loading/error 布尔位。
 *
 * 纯状态逻辑在 `ui/page-state.ts`（可单测）；本文件只做 React 接线。
 * 页面状态不代替后台任务状态（讨论20 R-021 / R-031）。
 */

import { useCallback, useReducer } from 'react'
import {
  initialPageState,
  pageReducer,
  type PagePhase,
  type PageState,
} from '../ui/page-state'

export interface UsePageStateResult {
  state: PageState
  phase: PagePhase
  error: string | null
  count: number | null
  /** 开始加载 */
  begin: () => void
  /** 加载成功；count === 0 → 空态 */
  succeed: (count?: number) => void
  /** 加载失败（不等于空态） */
  fail: (message: string) => void
  /** 开始保存（只在正常/空态下生效） */
  saveStart: () => void
  /** 保存成功，回到保存前状态 */
  saveDone: () => void
  /** 保存失败 */
  saveFail: (message: string) => void
  reset: () => void
  /** 当前是否处于给定状态之一 */
  is: (...phases: PagePhase[]) => boolean
  /** 包一层异步加载：自动 begin / succeed / fail */
  load: (loader: () => Promise<number | void>) => Promise<void>
}

export function usePageState(): UsePageStateResult {
  const [state, dispatch] = useReducer(pageReducer, undefined, initialPageState)

  const begin = useCallback(() => dispatch({ type: 'load' }), [])
  const succeed = useCallback((count?: number) => dispatch({ type: 'loaded', count }), [])
  const fail = useCallback((message: string) => dispatch({ type: 'failed', message }), [])
  const saveStart = useCallback(() => dispatch({ type: 'save-start' }), [])
  const saveDone = useCallback(() => dispatch({ type: 'saved' }), [])
  const saveFail = useCallback((message: string) => dispatch({ type: 'save-failed', message }), [])
  const reset = useCallback(() => dispatch({ type: 'reset' }), [])

  const is = useCallback((...phases: PagePhase[]) => phases.includes(state.phase), [state.phase])

  const load = useCallback(async (loader: () => Promise<number | void>) => {
    dispatch({ type: 'load' })
    try {
      const count = await loader()
      dispatch({ type: 'loaded', count: typeof count === 'number' ? count : undefined })
    } catch (e) {
      dispatch({ type: 'failed', message: e instanceof Error ? e.message : String(e) })
    }
  }, [])

  return {
    state,
    phase: state.phase,
    error: state.error,
    count: state.count,
    begin,
    succeed,
    fail,
    saveStart,
    saveDone,
    saveFail,
    reset,
    is,
    load,
  }
}
