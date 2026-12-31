/**
 * 服务商连接测试（UI-13 §7 / `界面设计讨论14.txt:384-436`）。
 *
 * 只打**轻量接口**（GET /models），不提交真实图片/视频生成任务，避免测试费。
 * 结果分 8 类 + 超时；任何错误都带可读原因，且脱敏（不回显 Key / Authorization）。
 *
 * 纯函数：网络实现可注入，不碰 electron / 数据库 / electron-store。
 */

import {
  type ConnectionCategory,
  type ProviderLastTest,
  type ProviderRecord,
  DEFAULT_TIMEOUT_MS,
} from './config.ts'
import { redactSecrets } from '../util/redact.ts'

export interface TestConnectionOptions {
  /** 生产用全局 fetch；测试可注入 */
  fetchImpl?: typeof fetch
  /** 覆盖超时（测试用；生产取 provider.timeoutMs） */
  timeoutMs?: number
}

/** 输出给界面的错误类别中文名（不含任何凭据） */
export const CONNECTION_CATEGORY_LABELS: Record<ConnectionCategory, string> = {
  ok: '连接正常',
  auth: 'Key 无效或未配置',
  network: '网络失败',
  rejected: '服务商拒绝访问',
  rate_limit: '频率受限',
  unavailable: '服务暂时不可用',
  unsupported: '接口不支持',
  timeout: '连接超时',
  unknown: '未知错误',
}

function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '')
}

function isTimeoutError(e: unknown): boolean {
  const err = e as { name?: string; code?: string; message?: string }
  return (
    err?.name === 'TimeoutError' ||
    err?.name === 'AbortError' ||
    err?.code === 'ABORT_ERR' ||
    /timed? ?out|timeout/i.test(err?.message ?? '')
  )
}

/** 错误详情脱敏：不把 Key / Authorization 原文带进界面或日志 */
export { redactSecrets } from '../util/redact.ts'

function providerMessageOf(text: string): string {
  const raw = text.trim()
  if (!raw) return ''
  try {
    const j = JSON.parse(raw) as { error?: string | { message?: string }; message?: string }
    if (typeof j.error === 'string') return j.error
    if (j.error && typeof j.error.message === 'string') return j.error.message
    if (typeof j.message === 'string') return j.message
  } catch {
    // 不是 JSON：截断原文
  }
  return raw.slice(0, 300)
}

function categoryOfStatus(status: number): ConnectionCategory {
  if (status === 401 || status === 403) return 'auth'
  if (status === 429) return 'rate_limit'
  if (status >= 500) return 'unavailable'
  if (status === 404 || status === 405 || status === 501) return 'unsupported'
  return 'rejected'
}

function categoryOfThrown(e: unknown): ConnectionCategory {
  if (isTimeoutError(e)) return 'timeout'
  return 'network'
}

/**
 * 测试一个服务商。
 * @param provider 服务商记录（baseUrl / authType / timeoutMs）
 * @param apiKey   仅 bearer 认证需要；为 null 时直接判 auth 失败，不发请求
 */
export async function testProviderConnection(
  provider: Pick<ProviderRecord, 'baseUrl' | 'authType' | 'timeoutMs' | 'name'>,
  apiKey: string | null,
  options: TestConnectionOptions = {},
): Promise<ProviderLastTest> {
  const started = Date.now()
  const at = started
  const baseUrl = String(provider.baseUrl ?? '').trim()
  if (!baseUrl) {
    return { ok: false, category: 'unknown', message: '服务商地址为空', latencyMs: 0, at }
  }
  if (provider.authType === 'bearer' && !apiKey) {
    return { ok: false, category: 'auth', message: '未配置 API Key', latencyMs: 0, at }
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const limit = Math.max(1, options.timeoutMs ?? Math.min(provider.timeoutMs || DEFAULT_TIMEOUT_MS, 30_000))
  const headers: Record<string, string> = { accept: 'application/json' }
  if (apiKey && provider.authType === 'bearer') headers.authorization = `Bearer ${apiKey}`

  try {
    const res = await fetchImpl(joinUrl(baseUrl, 'models'), {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(limit),
    })
    const latencyMs = Date.now() - started
    if (res.ok) {
      return { ok: true, category: 'ok', message: `HTTP ${res.status}`, latencyMs, at }
    }
    const text = await res.text().catch(() => '')
    const detail = redactSecrets(providerMessageOf(text))
    return {
      ok: false,
      category: categoryOfStatus(res.status),
      message: `HTTP ${res.status}${detail ? `：${detail}` : ''}`,
      latencyMs,
      at,
    }
  } catch (e) {
    const latencyMs = Date.now() - started
    const category = categoryOfThrown(e)
    const message = category === 'timeout'
      ? `连接超时（${limit}ms）`
      : `连接失败：${redactSecrets((e as Error)?.message ?? String(e))}`
    return { ok: false, category, message, latencyMs, at }
  }
}
