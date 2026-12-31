/**
 * 台词 / 时长校验 —— FR-2.4（修正后语义见 §10.5 第 8 条）。
 *
 * 不是控语速，是判「模型可能念不完」：
 *   ratio ≤ 舒适阈值           → ok
 *   舒适 < ratio ≤ 硬上限      → warn（能确认，但提示）
 *   ratio > 硬上限             → block（**不许进 S2**），必须三选一
 *
 * 主语是"台词字数 ÷ 镜头时长"，不看模型、不看音色 —— 这是纯技术判据，
 * 不涉及任何内容判断。
 */

export interface SpeechRateConfig {
  /** 舒适阈值，超过给预警 */
  softLimit: number
  /** 硬上限，超过不许确认 */
  hardLimit: number
}

/** 默认值见 §12 待定项 D2，按实际校准后可改。 */
export const DEFAULT_SPEECH_RATE: SpeechRateConfig = { softLimit: 5.0, hardLimit: 6.5 }

export type ValidationSeverity = 'ok' | 'warn' | 'block'

/** 只有 block 时才必须选一个 */
export type Remedy = 'shorten' | 'lengthen' | 'split'

export const REMEDIES: readonly Remedy[] = ['shorten', 'lengthen', 'split']

export const REMEDY_LABEL: Record<Remedy, string> = {
  shorten: '缩写台词',
  lengthen: '加长镜头',
  split: '拆镜',
}

/** 中文标点与空白不计入字数 */
const NOISE = /[\s，。！？、；：""''（）《》〈〉…—·,.!?;:'"()\[\]{}<>\/\\|~`@#$%^&*+=_-]/g

export function countChars(text: string): number {
  return text.replace(NOISE, '').length
}

export interface LineValidationInput {
  /** 这一镜的台词（空串 = 无台词镜头，合法） */
  line: string
  /** 分镜里定下的时长，秒 */
  durationSec: number
  config?: SpeechRateConfig
}

export interface LineValidation {
  charCount: number
  durationSec: number
  /** 字/秒；无台词时为 null */
  ratio: number | null
  severity: ValidationSeverity
  message: string
  /** 需要处置时的可选项；ok 时为空 */
  remedies: readonly Remedy[]
}

export function validateLine(input: LineValidationInput): LineValidation {
  const cfg = input.config ?? DEFAULT_SPEECH_RATE
  const chars = countChars(input.line ?? '')
  const dur = input.durationSec

  if (!Number.isFinite(dur) || dur <= 0) {
    return {
      charCount: chars,
      durationSec: dur,
      ratio: null,
      severity: 'block',
      message: '镜头时长必须大于 0 才能确认',
      remedies: ['lengthen'],
    }
  }

  if (chars === 0) {
    return {
      charCount: 0,
      durationSec: dur,
      ratio: null,
      severity: 'ok',
      message: '无台词镜头',
      remedies: [],
    }
  }

  const ratio = chars / dur
  const shown = ratio.toFixed(2)

  if (ratio > cfg.hardLimit) {
    return {
      charCount: chars,
      durationSec: dur,
      ratio,
      severity: 'block',
      message: `字数 ${chars} ÷ 时长 ${dur}s = ${shown} 字/秒，超过硬上限 ${cfg.hardLimit} —— 模型很可能念不完，不许确认`,
      remedies: REMEDIES,
    }
  }

  if (ratio > cfg.softLimit) {
    return {
      charCount: chars,
      durationSec: dur,
      ratio,
      severity: 'warn',
      message: `字数 ${chars} ÷ 时长 ${dur}s = ${shown} 字/秒，高于舒适阈值 ${cfg.softLimit} —— 可以确认，但建议处理`,
      remedies: REMEDIES,
    }
  }

  return {
    charCount: chars,
    durationSec: dur,
    ratio,
    severity: 'ok',
    message: `字数 ${chars} ÷ 时长 ${dur}s = ${shown} 字/秒，正常`,
    remedies: [],
  }
}

/** S1 → S2 的门禁：只有 block 才拦。 */
export function canConfirmShot(input: LineValidationInput): boolean {
  return validateLine(input).severity !== 'block'
}

export class ShotLineBlockedError extends Error {
  readonly validation: LineValidation
  constructor(validation: LineValidation) {
    super(validation.message)
    this.name = 'ShotLineBlockedError'
    this.validation = validation
  }
}

/** 确认分镜前调用；拦下时抛出带处置选项的错误，界面据此弹三选一。 */
export function assertConfirmable(input: LineValidationInput): LineValidation {
  const v = validateLine(input)
  if (v.severity === 'block') throw new ShotLineBlockedError(v)
  return v
}
