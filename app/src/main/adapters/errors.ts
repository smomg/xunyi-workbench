/**
 * 错误分类 —— 把 HTTP 状态与响应体映射成**失败三类**。
 *
 * 判据不是"错误码含义"，而是「**谁来处理**」：
 *   retryable    不用人管，自动退避重试（限 ≤2 次）
 *   needs_input  人得改东西（提示词 / 参数 / key / 模型名）
 *   fatal        换什么都没用，熔断整队换模型
 */

import { AdapterError, type FailureKind } from './types.ts'
import mainI18n from '../i18n.ts'

export function kindOfStatus(status: number): FailureKind {
  if (status === 408 || status === 429) return 'retryable'
  if (status >= 500) return 'retryable'
  // 400/422：参数不对，人得改
  if (status === 400 || status === 422) return 'needs_input'
  // 401/403：key 不对或没权限，人得换
  if (status === 401 || status === 403) return 'needs_input'
  // 404：模型名或路径不对，人得改
  if (status === 404) return 'needs_input'
  // 其余（含 409/413/415/451…）当作致命，避免无意义重试烧钱
  return 'fatal'
}

/** Retry-After 可能是秒数或 HTTP 日期 */
export function parseRetryAfter(value: string | null | undefined): number | undefined {
  if (!value) return undefined
  const secs = Number(value)
  if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000)
  const at = Date.parse(value)
  if (Number.isFinite(at)) return Math.max(0, at - Date.now())
  return undefined
}

/** 从 OpenAI 风格的响应体里取错误码与消息 */
function extractError(bodyText: string): { code?: string; message?: string } {
  try {
    const j = JSON.parse(bodyText) as { error?: { code?: string; type?: string; message?: string } }
    const e = j?.error
    if (e) return { code: e.code ?? e.type, message: e.message }
  } catch {
    /* 非 JSON，原文当消息 */
  }
  return { message: bodyText.slice(0, 300) || undefined }
}

export function errorFromResponse(
  status: number,
  bodyText: string,
  headers?: Headers,
): AdapterError {
  const { code, message } = extractError(bodyText)
  const kind = kindOfStatus(status)
  const retryAfterMs = parseRetryAfter(headers?.get('retry-after') ?? null)

  const codePart = code ? ' ' + code : ''
  const reason = message ?? mainI18n.t('mainAdapters.errors.noErrorMessage')
  const hint =
    kind === 'needs_input'
      ? mainI18n.t('mainAdapters.errors.hintNeedsInput')
      : kind === 'retryable'
        ? mainI18n.t('mainAdapters.errors.hintRetryable')
        : mainI18n.t('mainAdapters.errors.hintFatal')

  return new AdapterError({
    message: mainI18n.t('mainAdapters.errors.httpError', {
      status,
      code: codePart,
      message: reason,
      hint,
    }),
    kind,
    status,
    code,
    retryAfterMs,
    body: bodyText.slice(0, 2000),
  })
}

/** 网络层失败（DNS / 连接 / 超时）一律当可重试 */
export function errorFromNetwork(e: unknown, url: string): AdapterError {
  const err = e as Error
  const isAbort = err?.name === 'AbortError' || err?.name === 'TimeoutError'
  return new AdapterError({
    message: isAbort
      ? mainI18n.t('mainAdapters.errors.timeout', { url })
      : mainI18n.t('mainAdapters.errors.networkFailed', { message: err?.message ?? String(e) }),
    kind: 'retryable',
    code: isAbort ? 'timeout' : 'network',
  })
}

/** 自动重试的次数上限（需求 §7 定的 ≤2） */
export const MAX_AUTO_RETRIES = 2

/** 指数退避：0.8s → 1.6s，带上服务端建议则取较大值 */
export function backoffMs(attempt: number, retryAfterMs?: number): number {
  const base = 800 * Math.pow(2, Math.max(0, attempt))
  return Math.min(Math.max(base, retryAfterMs ?? 0), 30_000)
}
