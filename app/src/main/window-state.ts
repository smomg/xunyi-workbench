/**
 * 窗口状态（UI-01 §3.1–3.2）—— 纯逻辑，不 import electron，可单测。
 *
 * 规则：
 *   · 默认 1440×900，最小 1180×700；
 *   · 保存过最大化 → 启动恢复最大化；
 *   · 保存的显示器不存在 / 位置完全落在可用区外 → 移到主显示器可用区居中；
 *   · 部分越界 → 夹回所在显示器的可用工作区。
 */

import type { CloseAction, WindowBounds, WindowState } from './settings/app-settings.ts'

export const DEFAULT_WINDOW_WIDTH = 1440
export const DEFAULT_WINDOW_HEIGHT = 900
export const MIN_WINDOW_WIDTH = 1180
export const MIN_WINDOW_HEIGHT = 700

export interface WorkArea {
  x: number
  y: number
  width: number
  height: number
}

export interface RestoredWindow {
  bounds: WindowBounds
  maximized: boolean
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function overlap(a: WindowBounds, b: WorkArea): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? width * height : 0
}

function fitSize(width: number, height: number, area: WorkArea): { width: number; height: number } {
  // 最小尺寸优先；显示器小于最小尺寸时仍给最小尺寸（由系统再夹）。
  return {
    width: Math.max(MIN_WINDOW_WIDTH, Math.min(Math.round(width), Math.max(MIN_WINDOW_WIDTH, area.width))),
    height: Math.max(MIN_WINDOW_HEIGHT, Math.min(Math.round(height), Math.max(MIN_WINDOW_HEIGHT, area.height))),
  }
}

function centerIn(area: WorkArea, size: { width: number; height: number }): WindowBounds {
  return {
    x: area.x + Math.round((area.width - size.width) / 2),
    y: area.y + Math.round((area.height - size.height) / 2),
    width: size.width,
    height: size.height,
  }
}

function clampInto(bounds: WindowBounds, area: WorkArea): WindowBounds {
  const size = fitSize(bounds.width, bounds.height, area)
  const maxX = area.x + area.width - size.width
  const maxY = area.y + area.height - size.height
  return {
    x: maxX >= area.x ? clamp(Math.round(bounds.x), area.x, maxX) : area.x,
    y: maxY >= area.y ? clamp(Math.round(bounds.y), area.y, maxY) : area.y,
    width: size.width,
    height: size.height,
  }
}

/**
 * 计算启动窗口。
 *
 * @param saved    上次保存的状态；null = 首次启动
 * @param displays 当前所有显示器的可用工作区
 * @param primary  主显示器可用工作区（不可用时由调用方保证）
 */
export function restoreWindowBounds(
  saved: WindowState | null,
  displays: WorkArea[],
  primary: WorkArea,
): RestoredWindow {
  const defaultSize = fitSize(DEFAULT_WINDOW_WIDTH, DEFAULT_WINDOW_HEIGHT, primary)
  if (!saved) {
    return { bounds: centerIn(primary, defaultSize), maximized: false }
  }

  const savedSize = fitSize(saved.bounds.width, saved.bounds.height, primary)
  const candidate: WindowBounds = {
    x: Math.round(saved.bounds.x),
    y: Math.round(saved.bounds.y),
    ...savedSize,
  }

  let target: WorkArea | null = null
  let best = 0
  for (const area of displays) {
    const score = overlap(candidate, area)
    if (score > best) {
      best = score
      target = area
    }
  }

  // 显示器不在了（或完全落在可用区外）→ 回主显示器居中
  if (!target) {
    return { bounds: centerIn(primary, savedSize), maximized: saved.maximized }
  }

  return { bounds: clampInto(candidate, target), maximized: saved.maximized }
}

/** 关闭窗口时是否需要拦截并弹确认：只有 prompt 且不是正在退出时才拦。 */
export function shouldConfirmClose(action: CloseAction, isQuitting: boolean): boolean {
  return !isQuitting && action === 'prompt'
}

/**
 * 关闭窗口时是否应隐藏到托盘（E-43 / R-024）：
 * 只有 tray 且不是在真正退出时才隐藏；tray 菜单的「退出」会先把 isQuitting 置 true。
 */
export function shouldHideToTray(action: CloseAction, isQuitting: boolean): boolean {
  return !isQuitting && action === 'tray'
}
