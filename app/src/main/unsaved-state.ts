/**
 * A-04 · 关闭握手用的未保存编辑纯逻辑（不 import electron，可单测）。
 *
 * 渲染层通过 IPC 上报一个快照；主进程缓存它，并在窗口真正关闭时决定
 * 是直接放行、还是弹确认。托盘隐藏不丢内存状态，不在这里拦。
 */

import type { UnsavedStateSnapshot } from '../shared/ipc-contract.ts'
import type { CloseAction } from './settings/app-settings.ts'

export const UNSAVED_MAX_KEYS = 64
export const UNSAVED_MAX_KEY_LEN = 80
export const UNSAVED_MAX_LABEL_LEN = 120

export function emptyUnsavedSnapshot(): UnsavedStateSnapshot {
  return { count: 0, keys: [], labels: [] }
}

/**
 * 校验渲染层上报的快照（不信任 Renderer 传值）：
 * 只取有限长度的字符串，keys 去重，count 由有效 keys 重新算。
 */
export function parseUnsavedSnapshot(raw: unknown): UnsavedStateSnapshot {
  if (!raw || typeof raw !== 'object') return emptyUnsavedSnapshot()
  const obj = raw as { keys?: unknown; labels?: unknown }
  const rawKeys = Array.isArray(obj.keys) ? obj.keys : []
  const rawLabels = Array.isArray(obj.labels) ? obj.labels : []
  const keys: string[] = []
  const labels: string[] = []
  const seen = new Set<string>()
  for (let i = 0; i < rawKeys.length && keys.length < UNSAVED_MAX_KEYS; i += 1) {
    const value = rawKeys[i]
    if (typeof value !== 'string') continue
    const key = value.trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    keys.push(key.slice(0, UNSAVED_MAX_KEY_LEN))
    const rawLabel = rawLabels[i]
    const label = typeof rawLabel === 'string' ? rawLabel.trim() : ''
    labels.push((label || key).slice(0, UNSAVED_MAX_LABEL_LEN))
  }
  return { count: keys.length, keys, labels }
}

export interface ClosePromptContent {
  title: string
  message: string
  detail: string
  buttons: string[]
  defaultId: number
  cancelId: number
  noLink: boolean
}

export interface ClosePromptOptions {
  closeAction: CloseAction
  /** 是否已进入真正退出流程（before-quit 之后不再拦截） */
  quitting: boolean
  unsaved: UnsavedStateSnapshot
}

/**
 * 计算关闭确认框内容；返回 null 表示不弹窗、直接放行。
 *
 * 语义对齐 R-024：
 *   · quitting=true 一律放行（防死循环）；
 *   · closeAction='tray' 由调用方先走隐藏分支，这里不拦；
 *   · closeAction='prompt' 保持原有退出确认；有未保存编辑时文案更明确；
 *   · closeAction='quit' 平时不确认，但有未保存编辑时必须确认（取消 / 仍要退出）。
 */
export function buildClosePrompt(opts: ClosePromptOptions): ClosePromptContent | null {
  if (opts.quitting) return null
  if (opts.closeAction === 'tray') return null
  const unsavedCount = Math.max(0, Math.min(opts.unsaved.count, opts.unsaved.keys.length))
  const hasUnsaved = unsavedCount > 0
  const baseDetail = '已提交到服务商的云端任务会继续运行；不会因为退出而取消或重置任务记录，下次启动时会恢复查询。'
    + '尚未完成的本地操作可能中断。'
  if (!hasUnsaved) {
    if (opts.closeAction !== 'prompt') return null
    return {
      title: '退出软件',
      message: '退出软件？',
      detail: baseDetail,
      buttons: ['取消', '退出'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    }
  }
  const labels = opts.unsaved.labels.slice(0, unsavedCount)
  const labelText = labels.filter((l) => l.trim().length > 0).join('、')
    || opts.unsaved.keys.slice(0, unsavedCount).join('、')
  const detail = `未保存的编辑：${labelText || `${unsavedCount} 处`}。退出后这些修改会丢失。${baseDetail}`
  return {
    title: '退出软件',
    message: opts.closeAction === 'prompt'
      ? `退出软件？还有 ${unsavedCount} 处未保存的编辑`
      : `有 ${unsavedCount} 处未保存的编辑，仍要退出吗？`,
    detail,
    buttons: ['取消', '仍要退出'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  }
}
