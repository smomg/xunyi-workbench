/**
 * UI-15 §22 全局快捷键映射（纯逻辑，无 DOM / 无业务依赖）。
 *
 * 快捷键与鼠标操作使用同一业务逻辑：这里只把按键翻译成动作，不执行动作。
 * 文本输入状态（input / textarea / select / contentEditable）不触发全局导航与搜索。
 */

export type GlobalShortcutAction = 'search' | 'settings' | 'projects' | 'tasks' | 'library'

export interface ShortcutEventLike {
  key: string
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  /** 事件目标是否处于可编辑状态；true 时一律不触发 */
  editable?: boolean
}

export interface ShortcutTargetLike {
  tagName?: string
  isContentEditable?: boolean
  getAttribute?: (name: string) => string | null
}

/** Ctrl + K / Ctrl + , / Ctrl + 1~3（UI-15 §22） */
const ACTION_BY_KEY: Record<string, GlobalShortcutAction> = {
  k: 'search',
  ',': 'settings',
  '1': 'projects',
  '2': 'tasks',
  '3': 'library',
}

export const GLOBAL_SHORTCUTS: ReadonlyArray<{
  action: GlobalShortcutAction
  keys: string
  label: string
}> = [
  { action: 'search', keys: 'Ctrl + K', label: '打开全局搜索' },
  { action: 'settings', keys: 'Ctrl + ,', label: '打开设置' },
  { action: 'projects', keys: 'Ctrl + 1', label: '我的项目' },
  { action: 'tasks', keys: 'Ctrl + 2', label: '任务中心' },
  { action: 'library', keys: 'Ctrl + 3', label: '素材库' },
]

export function isEditableTarget(target: ShortcutTargetLike | null | undefined): boolean {
  if (!target) return false
  if (target.isContentEditable === true) return true
  const tag = String(target.tagName ?? '').toUpperCase()
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (typeof target.getAttribute === 'function') {
    const role = target.getAttribute('role')
    if (role === 'textbox' || role === 'combobox' || role === 'searchbox') return true
  }
  return false
}

/** 输入框聚焦时不触发全局快捷键（Ctrl+C / Ctrl+V / Ctrl+A 仍由系统处理） */
export function resolveGlobalShortcut(e: ShortcutEventLike): GlobalShortcutAction | null {
  if (!e.ctrlKey) return null
  if (e.altKey || e.shiftKey || e.metaKey) return null
  if (e.editable) return null
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  return ACTION_BY_KEY[key] ?? null
}
