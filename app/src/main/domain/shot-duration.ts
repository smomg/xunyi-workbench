/**
 * 镜头时长（硬约束 1）—— 领域层唯一校验入口。
 *
 * 规矩：
 *   · 新链路 `doc_shot` 的写入（拆镜导入 / 镜头编辑 / 工作台保存）必须给 > 0 的秒数；
 *   · 历史数据里的 null / 0 **不静默改成假值**：标记「待补时长」，
 *     生成 / 交付前用 `assertShotDurationReady()` 明确阻断并提示补齐；
 *   · 错误码固定两个：`badDuration`（写入值非法）、`durationMissing`（历史数据待补）。
 */

import { DURATION_MISSING_LABEL, isShotDurationMissing } from '../../shared/shot-rules.ts'

export type ShotDurationErrorCode = 'badDuration' | 'durationMissing'

export class ShotDurationError extends Error {
  readonly code: ShotDurationErrorCode

  constructor(code: ShotDurationErrorCode, message: string) {
    super(message)
    this.name = 'ShotDurationError'
    this.code = code
  }
}

/**
 * 把用户/导入给的时长转成可写库的秒数。
 *
 * `label` 用镜头标签（如 `EP01_SH001`），错误信息里带出具体是哪一镜。
 */
export function normalizeShotDuration(value: unknown, label: string): number {
  if (isShotDurationMissing(value)) {
    throw new ShotDurationError(
      'badDuration',
      `${label} 的镜头时长必须大于 0 秒（台词与时长在拆镜时同时定死）：收到 ${String(value)}`,
    )
  }
  const n = typeof value === 'number' ? value : Number(value)
  // 保留三位小数，避免 0.1 + 0.2 这类浮点噪声进库
  return Math.round(n * 1000) / 1000
}

/**
 * 生成 / 交付前的阻断：时长缺失就抛 `durationMissing`，绝不按 0 秒或默认值继续。
 *
 * `action` 是用户看得懂的动作名（生成图片 / 生成视频 / 交付），
 * 文案统一带「待补时长」四个字，界面与日志用同一套词。
 */
export function assertShotDurationReady(
  value: unknown,
  label: string,
  action: string,
): number {
  if (isShotDurationMissing(value)) {
    throw new ShotDurationError(
      'durationMissing',
      `${label} ${DURATION_MISSING_LABEL}（当前为空或 0），不能${action}；` +
        '台词与镜头时长要在拆镜时同时定死，请先在分镜工作台补上大于 0 的时长',
    )
  }
  const n = typeof value === 'number' ? value : Number(value)
  return Math.round(n * 1000) / 1000
}
