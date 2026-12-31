/**
 * A-04 · 设置页「未保存草稿」纯逻辑（不依赖 React / window / fs / db，可直接单测）。
 *
 * 只判断「关闭页面会丢失的输入」：
 *   · 即时保存项（开关 / 下拉 / 主题）不在这里登记；
 *   · 停顿 800ms 自动保存的任务表单在真正写回前仍算草稿；
 *   · 有独立「保存」按钮的手填输入在保存前算草稿。
 */

export interface TaskNumbers {
  jobPollIntervalMs: number
  concurrencyImage: number
  concurrencyVideo: number
}

export interface TaskFormValues {
  jobPollIntervalMs: string
  concurrencyImage: string
  concurrencyVideo: string
}

const BYTES_PER_MB = 1024 * 1024

/** 通用设置 · 任务区：与已保存值不一致（含非法 / 尚未触发自动保存）即为草稿 */
export function taskFormDirty(saved: TaskNumbers, form: TaskFormValues): boolean {
  return form.jobPollIntervalMs !== String(saved.jobPollIntervalMs)
    || form.concurrencyImage !== String(saved.concurrencyImage)
    || form.concurrencyVideo !== String(saved.concurrencyVideo)
}

/** 通用设置 · 资料导入上限：输入框 MB 与已保存字节值不一致即为草稿 */
export function docImportLimitDirty(savedBytes: number, inputMb: string): boolean {
  const savedMb = Math.round(savedBytes / BYTES_PER_MB)
  return inputMb.trim() !== String(savedMb)
}

/** 关于 · 更新服务地址：保存时会 trim，空串等价于未配置 */
export function updateUrlDraftDirty(savedUrl: string | null | undefined, input: string): boolean {
  return input.trim() !== (savedUrl ?? '').trim()
}

/** 通用表单比较：只比较两边出现过的键（浅比较，数组 / 对象按 JSON 值比较） */
export function fieldsDirty(
  baseline: Record<string, unknown>,
  draft: Record<string, unknown>,
): boolean {
  const keys = new Set([...Object.keys(baseline), ...Object.keys(draft)])
  for (const key of keys) {
    if (JSON.stringify(baseline[key]) !== JSON.stringify(draft[key])) return true
  }
  return false
}

/**
 * 存储与备份 · 恢复路径草稿。
 * 只登记用户手填过的路径：由「用作恢复源」/ 目录选择器自动填入的值不算草稿。
 */
export function backupPathDraftDirty(parts: {
  restorePath: string
  restorePathEdited: boolean
  restoreTarget: string
  restoreTargetEdited: boolean
}): boolean {
  return (parts.restorePathEdited && parts.restorePath.trim() !== '')
    || (parts.restoreTargetEdited && parts.restoreTarget.trim() !== '')
}
