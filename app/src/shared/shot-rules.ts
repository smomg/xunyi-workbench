/**
 * 硬约束 1：台词与镜头时长在拆镜时**同时定死**（项目 skill §1-1 / 技术需求 §0.1-1）。
 *
 * 这里只放「主进程与渲染进程都要用」的判定与展示文案：
 *   · 写库前的强制校验在 `main/domain/shot-duration.ts`（缺失 / ≤0 抛错，不静默补假值）；
 *   · 历史数据（迁移前写入的 null / 0）**不回填**，统一标记「待补时长」，
 *     生成 / 交付前由领域层明确阻断。
 */

/** 历史数据缺时长时的标记文案（资料列表 / 分镜工作台 / 错误提示共用同一句） */
export const DURATION_MISSING_LABEL = '待补时长'

/**
 * 时长是否缺失。
 *
 * `null` / `undefined` / 空串 / 非有限数 / ≤ 0 一律算缺失 —— 0 不是「合法的 0 秒镜头」，
 * 而是拆镜时没把时长定下来。
 */
export function isShotDurationMissing(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true
  const n = typeof value === 'number' ? value : Number(value)
  return !Number.isFinite(n) || n <= 0
}

/** 时长是否可写（> 0 的有限数；与 `isShotDurationMissing` 互补） */
export function isShotDurationValid(value: unknown): boolean {
  return !isShotDurationMissing(value)
}
