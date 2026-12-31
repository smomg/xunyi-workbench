/**
 * UI-15 页面状态（页面级别的六态），纯逻辑、无 React、无业务依赖。
 *
 * 取值：初始 initial / 加载 loading / 正常 ready / 空 empty / 错误 error / 保存中 saving。
 * 规则：
 *  - 加载失败 ≠ 空数据：空态只由「加载成功且数量为 0」产生。
 *  - 保存中保留保存前的正常/空态，保存成功后回到该态。
 *  - 保存失败进入错误态，不把旧的正常数据伪装成"已保存"。
 *
 * 页面状态只描述本页面的加载/保存，不代替后台任务状态（讨论20 R-021）。
 */

export type PagePhase = 'initial' | 'loading' | 'ready' | 'empty' | 'error' | 'saving'

export interface PageState {
  phase: PagePhase
  /** 错误文案（phase === 'error' 时） */
  error: string | null
  /** 最近一次加载成功的数据条数；未知为 null */
  count: number | null
  /** 保存前所处的正常/空态，保存结束后恢复 */
  beforeSave: 'ready' | 'empty' | null
}

export type PageAction =
  | { type: 'load' }
  | { type: 'loaded'; count?: number }
  | { type: 'failed'; message: string }
  | { type: 'save-start' }
  | { type: 'saved' }
  | { type: 'save-failed'; message: string }
  | { type: 'reset' }

export function initialPageState(): PageState {
  return { phase: 'initial', error: null, count: null, beforeSave: null }
}

export function pageReducer(state: PageState, action: PageAction): PageState {
  switch (action.type) {
    case 'load':
      return { ...state, phase: 'loading', error: null, beforeSave: null }
    case 'loaded': {
      const count = action.count ?? state.count
      return {
        phase: count === 0 ? 'empty' : 'ready',
        error: null,
        count,
        beforeSave: null,
      }
    }
    case 'failed':
      return { ...state, phase: 'error', error: action.message, beforeSave: null }
    case 'save-start':
      if (state.phase !== 'ready' && state.phase !== 'empty') return state
      return { ...state, phase: 'saving', error: null, beforeSave: state.phase }
    case 'saved':
      return {
        ...state,
        phase: state.beforeSave ?? 'ready',
        error: null,
        beforeSave: null,
      }
    case 'save-failed':
      return { ...state, phase: 'error', error: action.message, beforeSave: null }
    case 'reset':
      return initialPageState()
    default:
      return state
  }
}
