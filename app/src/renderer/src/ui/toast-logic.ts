/**
 * UI-15 Notification 的纯逻辑（无 React、无业务依赖）。
 *
 * 类型 4 种、默认时长成功 3 / 信息 3 / 警告 5 / 错误 5 秒、最多同时 3 条
 * （界面设计讨论16.txt:789-845）。
 * 持续通知（备份失败、项目路径异常、数据库异常、重要任务失败）不自动消失，
 * 须用户查看详情或明确关闭（界面设计讨论16.txt:1237-1264）。
 */

export type ToastKind = 'success' | 'info' | 'warning' | 'error'

export interface ToastAction {
  label: string
  onClick: () => void
}

export interface ToastItem {
  id: number
  kind: ToastKind
  message: string
  /** 持续通知：不自动消失 */
  sticky?: boolean
  /** 点击动作（可选） */
  action?: ToastAction
  /**
   * 同类合并键（U15-01）：同一类事件（如「同类任务失败」「备份失败」）用同一个键，
   * 只保留一条通知并累计次数，避免短时间刷屏。
   */
  mergeKey?: string
  /** 被合并的次数（≥2 时界面显示 ×N） */
  count?: number
}

export const MAX_TOASTS = 3

export const TOAST_DURATION_MS: Record<ToastKind, number> = {
  success: 3000,
  info: 3000,
  warning: 5000,
  error: 5000,
}

/**
 * 把新通知放入队列：只保留最近 MAX_TOASTS 条。
 *
 * 带 `mergeKey` 且队列里已有同类 → 合并到那条：沿用它的 id，次数 +1，
 * 消息 / 类型 / 动作换成最新的（同类事件以最后一次为准），并移到队尾。
 */
export function pushToast(
  list: ToastItem[],
  item: ToastItem,
  max: number = MAX_TOASTS,
): ToastItem[] {
  const key = item.mergeKey?.trim()
  if (key) {
    const index = list.findIndex((t) => t.mergeKey === key)
    if (index >= 0) {
      const prev = list[index]
      const merged: ToastItem = {
        ...item,
        id: prev.id,
        count: (prev.count ?? 1) + 1,
      }
      const rest = list.filter((_, i) => i !== index)
      return [...rest, merged].slice(-max)
    }
  }
  return [...list, item].slice(-max)
}

/** 手动关闭一条通知（持续通知必须能关；纯函数，useToasts 复用） */
export function dismissToast(list: ToastItem[], id: number): ToastItem[] {
  return list.filter((t) => t.id !== id)
}

/** 自动消失时长；持续通知返回 0（调用方不挂计时器） */
export function toastDuration(kind: ToastKind, sticky = false): number {
  return sticky ? 0 : TOAST_DURATION_MS[kind]
}
