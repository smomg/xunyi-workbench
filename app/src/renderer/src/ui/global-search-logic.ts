/**
 * UI-15 §21 全局搜索的分组与键盘选择（纯逻辑，无 DOM / 无业务依赖）。
 *
 * 后端只返回一条扁平结果；界面按类型分组、按固定顺序展示，
 * 键盘上下选择在「展平后的结果」上移动。真实数据由调用方注入。
 */

export interface SearchHitLike {
  type: string
  id: string
  title: string
  subtitle?: string
}

export interface SearchGroup<T extends SearchHitLike = SearchHitLike> {
  type: string
  label: string
  items: T[]
}

/** 结果分组顺序：项目 → 素材 → 任务 */
export const SEARCH_GROUP_ORDER: readonly string[] = ['project', 'media', 'task']

export const SEARCH_GROUP_LABEL: Record<string, string> = {
  project: '项目',
  media: '素材',
  task: '任务',
}

export const SEARCH_EMPTY_TEXT = '没有找到匹配结果'

/** 按类型分组；空结果返回空数组（界面据此显示空态），不伪造占位项 */
export function groupSearchHits<T extends SearchHitLike>(
  hits: readonly T[],
  order: readonly string[] = SEARCH_GROUP_ORDER,
): SearchGroup<T>[] {
  const groups: SearchGroup<T>[] = []
  for (const type of order) {
    const items = hits.filter((h) => h.type === type)
    if (items.length === 0) continue
    groups.push({ type, label: SEARCH_GROUP_LABEL[type] ?? type, items })
  }
  // 未知类型（后端将来新增）排在最后，不丢结果
  for (const hit of hits) {
    if (order.includes(hit.type)) continue
    const exist = groups.find((g) => g.type === hit.type)
    if (exist) exist.items.push(hit)
    else groups.push({ type: hit.type, label: hit.type, items: [hit] })
  }
  return groups
}

/** 展平成键盘导航顺序 */
export function flattenSearchGroups<T extends SearchHitLike>(groups: readonly SearchGroup<T>[]): T[] {
  const out: T[] = []
  for (const group of groups) out.push(...group.items)
  return out
}

/** 上下移动高亮：到边界后停住（不循环） */
export function moveSearchHighlight(index: number, delta: number, length: number): number {
  if (length <= 0) return -1
  const next = index + delta
  if (next < 0) return 0
  if (next >= length) return length - 1
  return next
}

/** 输入为空 → 不搜索、不显示空态（显示提示语） */
export function shouldRunSearch(keyword: string): boolean {
  return keyword.trim().length > 0
}
