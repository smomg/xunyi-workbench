/**
 * UI-11 批量选择（§10.4）—— 纯函数，便于单测。
 *
 * 规则：
 *   · 单击 → 只选这一项（替换选择）；
 *   · Ctrl / Cmd 单击 → 切换这一项；
 *   · Shift 单击 → 从锚点到这一项的连续区间并入选择；
 *   · 全选当前页 → 已全选则取消本页，否则并入本页全部。
 *
 * 选择键 = `projectPath + '\u0000' + bizId`（素材库跨项目，bizId 只在项目内唯一）。
 */

export type Selection = Record<string, true>

export interface SelectableLike {
  projectPath: string
  bizId: string
}

export function mediaRowKey(row: SelectableLike): string {
  return `${row.projectPath}\u0000${row.bizId}`
}

export function selectedCount(selected: Selection): number {
  return Object.keys(selected).length
}

export function isSelected(selected: Selection, key: string): boolean {
  return selected[key] === true
}

export function selectOnly(key: string): Selection {
  return { [key]: true }
}

export function toggleKey(selected: Selection, key: string): Selection {
  const next = { ...selected }
  if (next[key]) delete next[key]
  else next[key] = true
  return next
}

/** 连续区间（含两端）；顺序按当前页顺序，找不到锚点时只返回目标 */
export function rangeKeys(rows: string[], anchor: string | null, target: string): string[] {
  const to = rows.indexOf(target)
  if (to < 0) return []
  const from = anchor ? rows.indexOf(anchor) : -1
  if (from < 0) return [target]
  const start = Math.min(from, to)
  const end = Math.max(from, to)
  return rows.slice(start, end + 1)
}

export interface ClickModifiers {
  /** Ctrl / Cmd 多选切换 */
  toggle?: boolean
  /** Shift 连续选择 */
  range?: boolean
}

/**
 * 一次点击后的选择与锚点。
 * Shift 连续选择会**并入**已有选择（与常见文件管理器一致），不丢之前 Ctrl 选中的项。
 */
export function selectionAfterClick(
  selected: Selection,
  rows: string[],
  anchor: string | null,
  target: string,
  mods: ClickModifiers = {},
): { selected: Selection; anchor: string } {
  if (mods.range) {
    const next: Selection = { ...selected }
    for (const key of rangeKeys(rows, anchor, target)) next[key] = true
    return { selected: next, anchor: anchor ?? target }
  }
  if (mods.toggle) {
    return { selected: toggleKey(selected, target), anchor: target }
  }
  return { selected: selectOnly(target), anchor: target }
}

/** 当前页是否全部已选 */
export function isPageSelected(selected: Selection, rows: string[]): boolean {
  return rows.length > 0 && rows.every((key) => selected[key] === true)
}

/** 全选 / 取消全选当前页；返回新的选择（不修改入参） */
export function togglePage(selected: Selection, rows: string[]): Selection {
  if (isPageSelected(selected, rows)) {
    const next = { ...selected }
    for (const key of rows) delete next[key]
    return next
  }
  const next = { ...selected }
  for (const key of rows) next[key] = true
  return next
}
