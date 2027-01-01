/**
 * 计价换算 —— 把不同模型的计价单位折算成金额。
 *
 * 规矩：
 *   · 没有 pricing 或 unit='free' → 0（FR-3：免费模型）
 *   · 单位不认识 → 抛错，**不要静默算 0** —— 静默 0 会让成本账本撒一辈子谎
 */

import type { Pricing, PricingUnit } from './types.ts'
import mainI18n from '../i18n.ts'

export interface UsageForCost {
  requests?: number
  inputTokens?: number
  outputTokens?: number
  images?: number
  seconds?: number
  megapixels?: number
}

export class PricingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PricingError'
  }
}

const KNOWN_UNITS: readonly PricingUnit[] = [
  'request', '1k_tokens', '1k_output_tokens', 'image', 'second', 'megapixel', 'free',
]

export function isKnownUnit(unit: string): unit is PricingUnit {
  return (KNOWN_UNITS as readonly string[]).includes(unit)
}

/** 计价单位 → 用量里对应的字段 */
const UNIT_FIELD: Record<Exclude<PricingUnit, 'free'>, keyof UsageForCost> = {
  request: 'requests',
  '1k_tokens': 'inputTokens',
  '1k_output_tokens': 'outputTokens',
  image: 'images',
  second: 'seconds',
  megapixel: 'megapixels',
}

/**
 * 折算金额。
 * `1k_tokens` 类按千进位；其余按数量乘单价。
 */
export function costOf(pricing: Pricing | undefined, usage: UsageForCost): number {
  if (!pricing) return 0
  if (pricing.unit === 'free') return 0
  if (!isKnownUnit(pricing.unit)) {
    throw new PricingError(mainI18n.t('mainAdapters.cost.unknownUnit', {
      unit: pricing.unit,
      known: KNOWN_UNITS.join(', '),
    }))
  }
  if (!Number.isFinite(pricing.price) || pricing.price < 0) {
    throw new PricingError(mainI18n.t('mainAdapters.cost.invalidPrice', { price: pricing.price }))
  }

  const field = UNIT_FIELD[pricing.unit]
  const qty = usage[field] ?? 0
  if (!Number.isFinite(qty) || qty < 0) {
    throw new PricingError(mainI18n.t('mainAdapters.cost.invalidUsage', { field, quantity: qty }))
  }

  const divisor = pricing.unit === '1k_tokens' || pricing.unit === '1k_output_tokens' ? 1000 : 1
  return round6((qty / divisor) * pricing.price)
}

/**
 * 金额保留 6 位小数。
 *
 * 为什么不是 4 位：token 级费用极小 —— 20 tokens × 0.002/1k = 0.00004，
 * 保留 4 位就变成 0，账本会长期少记。6 位够覆盖到「十万分之一元」。
 */
export function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6
}

/** 界面显示用：4 位（显示时再决定要不要加「<0.0001」） */
export function round4(n: number): number {
  return Math.round(n * 10000) / 10000
}

/** 预估：提交前按"最坏情况"给个数，让用户在花钱前看见 */
export function estimateCost(
  pricing: Pricing | undefined,
  expected: UsageForCost,
): { amount: number; currency: string } {
  return { amount: costOf(pricing, expected), currency: pricing?.currency ?? 'CNY' }
}

/** 汇总多笔（账本用） */
export function sumCost(entries: readonly { amount: number }[]): number {
  return round6(entries.reduce((a, e) => a + (Number.isFinite(e.amount) ? e.amount : 0), 0))
}

/** 人读的单价描述：0.002 元/1k tokens */
export function describePricing(pricing: Pricing | undefined): string {
  if (!pricing) return mainI18n.t('mainAdapters.cost.unpriced')
  if (pricing.unit === 'free') return mainI18n.t('mainAdapters.cost.free')
  const unitLabelKey: Record<string, string> = {
    request: 'mainAdapters.cost.units.request',
    '1k_tokens': 'mainAdapters.cost.units.1kTokens',
    '1k_output_tokens': 'mainAdapters.cost.units.1kOutputTokens',
    image: 'mainAdapters.cost.units.image',
    second: 'mainAdapters.cost.units.second',
    megapixel: 'mainAdapters.cost.units.megapixel',
  }
  const labelKey = unitLabelKey[pricing.unit]
  const unitLabel = labelKey ? mainI18n.t(labelKey as never) as string : pricing.unit
  return `${pricing.price} ${pricing.currency}/${unitLabel}`
}
