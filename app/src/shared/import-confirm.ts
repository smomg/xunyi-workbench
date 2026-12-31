/**
 * 导入确认门槛与结果统计 —— Renderer 与测试共用的纯函数（不碰 fs / db / DOM）。
 *
 * 背景：同 ID 不同内容的 update / conflict、以及 clear，只要用户没逐条表态，
 * 旧逻辑会按默认策略保留旧值（等于静默跳过）。一次导入 540 条里混着 139 条冲突时，
 * 用户既看不到、也不会被拦，结果资料"不见了"。
 *
 * 确认门槛规则（任务口径）：
 *   - 需要用户表态的动作：conflict / update / clear；
 *   - 明确决策：skip（跳过）/ asNew（作为新资料，即任务里的 new）/ apply（更新，即 update）/
 *     clear（E-34：明确清空一条 clear 目标）；
 *   - keep 与"没选"同义，仍然挡住确认 —— 不得替用户默认选新或旧。
 *
 * E-34：clear 操作预览里的条目必须由用户点「清空」（或 API 显式传 clear/apply）才执行，
 * 所以 clear 现在算明确决策；普通导入里"数组由非空变空"的条目也用同一套按钮。
 *
 * 结果统计规则：创建 / 更新 / 跳过 / 冲突未导入 / 错误 五项口径统一在这里，
 * 结果页与导入历史行共用，避免两处各写一套。
 */

import type {
  DocImportAction,
  DocImportChoiceAction,
  DocImportPreviewItem,
  DocImportReport,
} from './ipc-contract'

/** 需要用户先表态的动作 */
const NEEDS_DECISION: ReadonlySet<DocImportAction> = new Set<DocImportAction>([
  'conflict',
  'update',
  'clear',
])

/** 明确决策（skip=跳过 / asNew=作为新资料 / apply=更新 / clear=明确清空） */
const EXPLICIT: ReadonlySet<DocImportChoiceAction> = new Set<DocImportChoiceAction>([
  'skip',
  'asNew',
  'apply',
  'clear',
])

/** 逐条决策表：键 = `${objectType}:${objectId}`，值 = 用户选的动作 */
export type ImportDecisionMap = Record<string, DocImportChoiceAction>

/** 决策键：预览条目与决策表、提交 choices 共用同一种键 */
export function decisionKey(objectType: string, objectId: string): string {
  return `${objectType}:${objectId}`
}

/** 这一条是否属于"必须由用户表态"的动作 */
export function needsDecision(item: Pick<DocImportPreviewItem, 'action'>): boolean {
  return NEEDS_DECISION.has(item.action)
}

/**
 * 取该条目的**明确**决策。
 * keep / clear 不算明确（keep = 保留旧值，等同静默跳过），返回 undefined。
 */
export function explicitDecisionOf(
  item: Pick<DocImportPreviewItem, 'objectType' | 'objectId'>,
  decisions: ImportDecisionMap,
): DocImportChoiceAction | undefined {
  const d = decisions[decisionKey(item.objectType, item.objectId)]
  return d && EXPLICIT.has(d) ? d : undefined
}

/**
 * 确认门槛：还有多少条"该选却没选"的条目。
 * count > 0 时 message 给出界面提示原文，调用方不得提交。
 */
export function blockingConflicts(
  items: readonly Pick<DocImportPreviewItem, 'objectType' | 'objectId' | 'action'>[],
  decisions: ImportDecisionMap,
): { count: number; message: string | null } {
  let count = 0
  for (const item of items) {
    if (!NEEDS_DECISION.has(item.action)) continue
    if (explicitDecisionOf(item, decisions)) continue
    count++
  }
  return {
    count,
    message: count > 0 ? `还有 ${count} 条冲突未处理，处理后才能导入` : null,
  }
}

/**
 * 批量写入决策。
 *   - kind='skip'：所有待表态条目 → 跳过；
 *   - kind='update'：仅 update / conflict → 更新（clear 没有"更新"语义，仍保持未处理）。
 * 返回新的决策表，不改入参（纯函数）。
 */
export function decideAll(
  items: readonly Pick<DocImportPreviewItem, 'objectType' | 'objectId' | 'action'>[],
  decisions: ImportDecisionMap,
  kind: 'skip' | 'update',
): ImportDecisionMap {
  const next: ImportDecisionMap = { ...decisions }
  for (const item of items) {
    if (!NEEDS_DECISION.has(item.action)) continue
    if (kind === 'update' && item.action === 'clear') continue
    next[decisionKey(item.objectType, item.objectId)] = kind === 'skip' ? 'skip' : 'apply'
  }
  return next
}

/** 结果统计五项：创建 / 更新 / 跳过 / 冲突未导入 / 错误 */
export interface ImportStats {
  create: number
  update: number
  skip: number
  conflict: number
  error: number
}

/** 提交结果（ImportReport）→ 五项统计 */
export function statsOfReport(report: Pick<DocImportReport, 'created' | 'updated' | 'skipped' | 'conflicts' | 'errors'>): ImportStats {
  return {
    create: report.created,
    update: report.updated,
    skip: report.skipped,
    conflict: report.conflicts,
    error: report.errors,
  }
}

/**
 * 批次摘要（doc_import_package.summary_json 里的数字键）→ 五项统计。
 * 导入历史行直接用已有数据，不再二次解析原始文件。
 */
export function statsOfSummary(summary: Record<string, number> | null | undefined): ImportStats {
  const n = (key: string): number => {
    const v = Number(summary?.[key] ?? 0)
    return Number.isFinite(v) && v > 0 ? v : 0
  }
  return {
    create: n('create'),
    update: n('update'),
    skip: n('skip'),
    conflict: n('conflict'),
    error: n('error'),
  }
}

/** 未导入条数 = 跳过 + 冲突 */
export function notImportedCount(stats: ImportStats): number {
  return stats.skip + stats.conflict
}

/** 一行统计文案（导入历史行用） */
export function statsLine(stats: ImportStats): string {
  return `创建 ${stats.create} · 更新 ${stats.update} · 跳过 ${stats.skip} · 冲突未导入 ${stats.conflict} · 错误 ${stats.error}`
}
