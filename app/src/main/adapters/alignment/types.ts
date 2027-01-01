/**
 * 强制对齐适配器契约 —— 硬约束 5：字幕不是转写，是**对齐**。
 *
 * 输入永远同时包含两样东西：
 *   ① 该集的音频文件（视频生成结果抽出的对白音轨，或集级音频 / 代理）；
 *   ② 已知台词行（文本 + 可选说话人）。
 * 输出是每行的 start/end（毫秒）与置信度。
 *
 * **不许**在适配器内部按镜头时长累加猜时间码 —— 那不是对齐。
 * 适配器只负责把「文本」钉到「音频」上；没有可用适配器时，调用方必须明确阻断。
 */

import type { FailureKind } from '../types.ts'
import mainI18n from '../../i18n.ts'

/** 一行已知台词；文本来自拆镜，不是 ASR 识别结果 */
export interface AlignLine {
  text: string
  /** 说话人（可选；旧链路从镜头 characters_json 取第一个） */
  speaker?: string | null
}

export interface AlignRequest {
  /** 音频（或含音轨的视频）绝对路径 */
  audioPath: string
  /** 台词行，顺序与将来的字幕行一致 */
  lines: readonly AlignLine[]
  /** 语言代码；缺省由适配器决定 */
  language?: string
  /** 对齐总超时；缺省 10 分钟 */
  timeoutMs?: number
}

export interface AlignedLine {
  startMs: number
  endMs: number
  /** 0–1；对齐器不提供时为 null（不要编造 1.0） */
  confidence: number | null
}

export interface AlignResult {
  lines: AlignedLine[]
  /** 整轨置信度；不提供时为 null */
  confidence: number | null
  /** 实际干活的适配器名，写进 change_log */
  aligner: string
  /** 供排障的补充说明（不展示给最终用户时也不要冒充成功） */
  note?: string
}

/**
 * 对齐器接口。实现者可以是本地可执行文件（aeneas / whisper.cpp），
 * 也可以是测试注入的 fake —— 注册表只认名字。
 */
export interface ForcedAligner {
  /** 注册表里的稳定名称（配置项 `subtitleAligner` / 环境变量用这个） */
  readonly name: string
  /** 界面显示名 */
  readonly label: string
  /** 依赖什么外部程序 / 配置，界面「怎么配」用它 */
  readonly requires: string
  align(req: AlignRequest): Promise<AlignResult>
}

export type AlignErrorCode =
  | 'alignerMissing'
  | 'audioMissing'
  | 'alignFailed'
  | 'alignResultMismatch'
  | 'alignResultBadTime'

export class AlignError extends Error {
  readonly code: AlignErrorCode
  readonly kind: FailureKind
  readonly detail?: string

  constructor(init: {
    message: string
    code?: AlignErrorCode
    kind?: FailureKind
    detail?: string
  }) {
    super(init.message)
    this.name = 'AlignError'
    this.code = init.code ?? 'alignFailed'
    this.kind = init.kind ?? 'needs_input'
    this.detail = init.detail
  }
}

function isFiniteNonNegative(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0
}

/**
 * 校验并规整适配器输出。
 *
 * 只做「结果是否可用」的检查：行数必须一一对应、时间必须是合法毫秒。
 * **不**从输入时长推算任何值 —— 缺失就是失败，不拿别的东西补。
 */
export function normalizeAlignedLines(
  requested: readonly AlignLine[],
  produced: readonly AlignedLine[],
  aligner: string,
): AlignedLine[] {
  if (produced.length !== requested.length) {
    throw new AlignError({
      message: mainI18n.t('mainAdapters.alignment.mismatch', {
        aligner,
        produced: produced.length,
        requested: requested.length,
      }),
      code: 'alignResultMismatch',
    })
  }
  return produced.map((line, i) => {
    if (!isFiniteNonNegative(line.startMs) || !isFiniteNonNegative(line.endMs)) {
      throw new AlignError({
        message: mainI18n.t('mainAdapters.alignment.badTime', {
          aligner,
          line: i + 1,
          start: String(line.startMs),
          end: String(line.endMs),
        }),
        code: 'alignResultBadTime',
      })
    }
    const startMs = Math.round(line.startMs)
    const endMs = Math.round(line.endMs)
    if (endMs <= startMs) {
      throw new AlignError({
        message: mainI18n.t('mainAdapters.alignment.reversedTime', {
          aligner,
          line: i + 1,
          start: startMs,
          end: endMs,
        }),
        code: 'alignResultBadTime',
      })
    }
    const confidence =
      typeof line.confidence === 'number' && Number.isFinite(line.confidence)
        ? Math.min(1, Math.max(0, line.confidence))
        : null
    return { startMs, endMs, confidence }
  })
}
