/**
 * 异步生成任务的共用骨架 —— 提交 → 轮询 → 取结果。
 *
 * 三家供应商（DashScope / 可灵 / 以后别的）都是这个形状，差别只在：
 *   ① 请求体字段名
 *   ② 状态字符串
 *   ③ 结果 URL 在响应里的位置
 * 所以抽一层，adapter 只描述这三件事。
 *
 * 硬规矩：
 *   · 轮询有**总超时**，不会无限等
 *   · 退避从 1s 到 5s，别把对端打爆
 *   · 失败一律走**失败三类**，没分类的错误当 retryable（宁可重试也别丢任务）
 */

import { AdapterError, type FailureKind } from './types.ts'
import mainI18n from '../i18n.ts'

export type RemoteState = 'pending' | 'done' | 'failed'

export interface PollResult {
  state: RemoteState
  /** state='done' 时的产物 URL */
  urls?: string[]
  /** state='failed' 时的分类与原因 */
  errorKind?: FailureKind
  errorMessage?: string
  /** 供应商原始回报，便于排障 */
  raw?: unknown
}

export interface AsyncTaskAdapter {
  readonly name: string
  /** 提交，拿远端任务 id */
  submit(input: Record<string, unknown>): Promise<{ remoteId: string }>
  /** 查一次状态 */
  poll(remoteId: string): Promise<PollResult>
  /** 尽力取消；不支持就抛，上层降级为"放弃" */
  cancel?(remoteId: string): Promise<void>
}

export interface WaitOptions {
  pollMs?: number
  timeoutMs?: number
  onProgress?: (p: { elapsedMs: number; state: RemoteState }) => void
  /** 可中断（用户取消） */
  signal?: { aborted: boolean }
}

export interface WaitResult {
  urls: string[]
  elapsedMs: number
  polls: number
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

/** 轮询到出结果或超时 */
export async function waitForTask(
  adapter: AsyncTaskAdapter,
  remoteId: string,
  opts: WaitOptions = {},
): Promise<WaitResult> {
  const started = Date.now()
  const baseMs = opts.pollMs ?? 1500
  const timeoutMs = opts.timeoutMs ?? 10 * 60 * 1000
  let polls = 0

  for (;;) {
    if (opts.signal?.aborted) {
      try { await adapter.cancel?.(remoteId) } catch { /* 尽力而为 */ }
      throw new AdapterError({ message: mainI18n.t('mainAdapters.async.cancelled'), kind: 'needs_input', code: 'cancelled' })
    }

    polls += 1
    const r = await adapter.poll(remoteId)
    opts.onProgress?.({ elapsedMs: Date.now() - started, state: r.state })

    if (r.state === 'done') {
      if (!r.urls?.length) {
        throw new AdapterError({
          message: mainI18n.t('mainAdapters.async.noOutput'),
          kind: 'needs_input',
          code: 'noOutput',
        })
      }
      return { urls: r.urls, elapsedMs: Date.now() - started, polls }
    }

    if (r.state === 'failed') {
      throw new AdapterError({
        message: r.errorMessage ?? mainI18n.t('mainAdapters.async.generationFailed'),
        kind: r.errorKind ?? 'retryable',
        code: 'remoteFailed',
      })
    }

    if (Date.now() - started > timeoutMs) {
      throw new AdapterError({
        message: mainI18n.t('mainAdapters.async.timeout', {
          seconds: Math.round(timeoutMs / 1000),
          polls,
        }),
        kind: 'retryable',
        code: 'timeout',
      })
    }

    // 退避：1s → 1.5s → 2s … 封顶 5s
    const backoff = Math.min(baseMs + polls * 250, 5000)
    await sleep(backoff)
  }
}

/** 把 HTTP 状态映射成失败三类（与 LLM 那边同规则） */
export function kindOfHttp(status: number): FailureKind {
  if (status === 408 || status === 429) return 'retryable'
  if (status >= 500) return 'retryable'
  if (status === 401 || status === 403) return 'needs_input'
  if (status === 400 || status === 404 || status === 422) return 'needs_input'
  return 'fatal'
}

/** 供应商错误体里的 code → 失败三类（各家的字符串不统一，用前缀猜） */
export function kindOfVendorCode(code: string | undefined, message: string): FailureKind {
  const c = (code ?? '').toLowerCase()
  const m = (message ?? '').toLowerCase()
  if (/auth|unauthor|forbidden|invalid.*key|token/.test(c + ' ' + m)) return 'needs_input'
  if (/quota|insufficient|balance|arrear|欠费|余额/.test(c + ' ' + m)) return 'needs_input'
  if (/content|policy|sensitive|safety|审核|违规/.test(c + ' ' + m)) return 'needs_input'
  if (/rate|limit|busy|throttl|频繁/.test(c + ' ' + m)) return 'retryable'
  if (/timeout|network|unavailable|overload/.test(c + ' ' + m)) return 'retryable'
  return 'retryable'
}
