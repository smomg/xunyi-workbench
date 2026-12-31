/**
 * 资料导入「检查结果」的问题 → 右侧字段定位（A-18 / UI-05 §10.5）。
 *
 * 设计原文：左侧问题列表、右侧对应内容；点击问题后右侧自动定位到对应字段。
 * 右侧只显示这个条目的**字段差异行**，所以问题里的 `fieldPath` 可能根本不在里面
 * （文件级问题、或该字段这次没有变化）。此时定位到条目顶部并给出提示，不静默。
 *
 * 本文件是纯函数，测试可直接 import；DOM 滚动 / 高亮在 DocPanel 里做。
 */

export interface FocusFieldLike {
  path: string
}

export interface IssueFieldTarget {
  /** 是否在字段差异里找到了对应字段 */
  found: boolean
  /** 命中行的下标；-1 = 没找到 */
  index: number
  /** 规范化后的字段路径（用于提示文案） */
  fieldPath: string
}

/** 规范化：去空白、去 `fields.` 前缀、去数组下标（`a[0].b` → `a.b`） */
export function normalizeFieldPath(raw: string | null | undefined): string {
  return String(raw ?? '')
    .trim()
    .replace(/^fields\./i, '')
    .replace(/\[\d+\]/g, '')
    .trim()
}

/**
 * 在字段差异行中找到问题指向的字段。
 * 先精确匹配（大小写敏感），再退回大小写不敏感；都找不到 = found:false。
 */
export function resolveIssueField(
  fields: readonly FocusFieldLike[],
  fieldPath: string | null | undefined,
): IssueFieldTarget {
  const target = normalizeFieldPath(fieldPath)
  if (!target) return { found: false, index: -1, fieldPath: '' }
  const exact = fields.findIndex((f) => normalizeFieldPath(f.path) === target)
  if (exact >= 0) return { found: true, index: exact, fieldPath: target }
  const lower = target.toLowerCase()
  const loose = fields.findIndex((f) => normalizeFieldPath(f.path).toLowerCase() === lower)
  if (loose >= 0) return { found: true, index: loose, fieldPath: target }
  return { found: false, index: -1, fieldPath: target }
}

/**
 * 滚动目标：命中字段 → 该行顶部；未命中 → 条目顶部（0）。
 * 返回相对滚动容器内容坐标的 top（不依赖 DOM，方便测试）。
 */
export function issueScrollTop(
  target: IssueFieldTarget,
  rowOffsetTop: number | null,
  padding = 8,
): number {
  if (!target.found || rowOffsetTop === null || !Number.isFinite(rowOffsetTop)) return 0
  return Math.max(0, rowOffsetTop - padding)
}
