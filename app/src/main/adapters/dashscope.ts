/**
 * 通义万相（DashScope）图适配器 —— **文生图**，异步任务。
 *
 * 流程：
 *   POST /api/v1/services/aigc/text2image/image-synthesis  (X-DashScope-Async: enable)
 *     → { output: { task_id } }
 *   GET  /api/v1/tasks/{task_id}
 *     → { output: { task_status: PENDING|RUNNING|SUCCEEDED|FAILED, results: [{ url }] } }
 *
 * ⚠ 字段按公开文档实现，**没有用真 key 校验过**。所以：
 *   · 请求体里的 `parameters` 可以由调用方透传（供应商加字段不用改代码）
 *   · 响应解析对字段缺失都做了兜底，读不到就报 badResponse 而不是崩
 */

import type { ModelCapability } from './types.ts'
import { AdapterError } from './types.ts'
import {
  kindOfHttp,
  kindOfVendorCode,
  waitForTask,
  type AsyncTaskAdapter,
  type PollResult,
  type WaitOptions,
  type WaitResult,
} from './async.ts'
import type { ConnectionConfig, CredentialResolver } from './types.ts'

export const DASHSCOPE_BASE = 'https://dashscope.aliyuncs.com/api/v1'

export interface DashScopeConfig extends ConnectionConfig {
  /** 默认 wan2.2-t2i-flash */
  model?: string
}

export interface DashScopeDeps {
  baseUrl?: string
  fetchImpl?: typeof fetch
  credentials?: CredentialResolver
}

interface TaskBody {
  output?: {
    task_id?: string
    task_status?: string
    results?: { url?: string }[]
    message?: string
    code?: string
  }
  usage?: { image_count?: number }
  code?: string
  message?: string
  request_id?: string
}

const STATUS_MAP: Record<string, 'pending' | 'done' | 'failed'> = {
  PENDING: 'pending',
  RUNNING: 'pending',
  SUSPENDED: 'pending',
  SUCCEEDED: 'done',
  FAILED: 'failed',
  CANCELED: 'failed',
  UNKNOWN: 'failed',
}

export function createDashScopeImage(
  conn: DashScopeConfig,
  deps: DashScopeDeps = {},
): AsyncTaskAdapter & { estimateCost(pricing?: { unit: string; price: number }): number } {
  const base = (deps.baseUrl ?? DASHSCOPE_BASE).replace(/\/+$/, '')
  const doFetch = deps.fetchImpl ?? fetch
  let cachedKey: string | null | undefined

  async function apiKey(): Promise<string> {
    if (cachedKey !== undefined) {
      if (!cachedKey) throw new AdapterError({
        message: `通道「${conn.name}」缺少 DashScope API Key（credentialRef=${conn.credentialRef ?? '未设置'}）`,
        kind: 'needs_input',
        code: 'missingCredential',
      })
      return cachedKey
    }
    cachedKey = conn.credentialRef && deps.credentials
      ? await deps.credentials.resolve(conn.credentialRef)
      : null
    return apiKey()
  }

  async function req(path: string, init: RequestInit, timeoutMs = 60_000): Promise<TaskBody> {
    const url = base + path
    let res: Response
    try {
      res = await doFetch(url, {
        ...init,
        headers: {
          authorization: `Bearer ${await apiKey()}`,
          'content-type': 'application/json',
          ...(init.headers as Record<string, string> | undefined),
        },
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (e) {
      throw new AdapterError({
        message: `连不上 DashScope：${(e as Error).message}`,
        kind: 'retryable',
        code: 'network',
      })
    }

    const text = await res.text()
    if (!res.ok) {
      let code: string | undefined
      let message = text.slice(0, 300)
      try {
        const j = JSON.parse(text) as TaskBody
        code = j.code
        message = j.message ?? message
      } catch { /* 非 JSON */ }
      throw new AdapterError({
        message: `DashScope HTTP ${res.status}${code ? ' ' + code : ''}：${message}`,
        kind: kindOfHttp(res.status) === 'needs_input' ? 'needs_input' : kindOfVendorCode(code, message),
        status: res.status,
        code: code ?? 'http',
      })
    }
    try {
      return JSON.parse(text) as TaskBody
    } catch {
      throw new AdapterError({ message: 'DashScope 响应不是 JSON', kind: 'needs_input', code: 'badJson' })
    }
  }

  const adapter: AsyncTaskAdapter & { estimateCost(pricing?: { unit: string; price: number }): number } = {
    name: 'dashscope-image',

    async submit(input) {
      const body = {
        model: conn.model ?? 'wan2.2-t2i-flash',
        input: { prompt: String(input.prompt ?? '') },
        parameters: {
          size: input.size ?? '1080*1920',
          n: input.n ?? 1,
          ...(input.parameters as Record<string, unknown> | undefined),
        },
      }
      const r = await req('/services/aigc/text2image/image-synthesis', {
        method: 'POST',
        headers: { 'x-dashscope-async': 'enable' },
        body: JSON.stringify(body),
      })
      const id = r.output?.task_id
      if (!id) {
        throw new AdapterError({
          message: `DashScope 没回 task_id：${JSON.stringify(r).slice(0, 200)}`,
          kind: 'needs_input',
          code: 'badResponse',
        })
      }
      return { remoteId: String(id) }
    },

    async poll(remoteId): Promise<PollResult> {
      const r = await req(`/tasks/${encodeURIComponent(remoteId)}`, { method: 'GET' }, 30_000)
      const st = String(r.output?.task_status ?? '')
      const mapped = STATUS_MAP[st] ?? 'pending'
      if (mapped === 'done') {
        const urls = (r.output?.results ?? []).map((x) => String(x.url ?? '')).filter(Boolean)
        return { state: 'done', urls, raw: r }
      }
      if (mapped === 'failed') {
        const code = r.output?.code ?? r.code
        const message = r.output?.message ?? r.message ?? `任务状态 ${st}`
        return {
          state: 'failed',
          errorKind: kindOfVendorCode(code, message),
          errorMessage: `DashScope：${message}`,
          raw: r,
        }
      }
      return { state: 'pending', raw: r }
    },

    async cancel(remoteId) {
      await req(`/tasks/${encodeURIComponent(remoteId)}/cancel`, { method: 'POST' }, 15_000)
    },

    /** 按张计价 */
    estimateCost(pricing?: { unit: string; price: number }): number {
      return pricing ? pricing.price : 0
    },
  }

  return adapter
}

/** 便捷：提交 + 等结果 */
export function generateImage(
  adapter: AsyncTaskAdapter,
  input: Record<string, unknown>,
  opts: WaitOptions = {},
): Promise<WaitResult> {
  return (async () => {
    const { remoteId } = await adapter.submit(input)
    return waitForTask(adapter, remoteId, opts)
  })()
}

/** 能力矩阵默认值 —— 登记，不验证 */
export const DASHSCOPE_T2I_CAPABILITY: ModelCapability = {
  fromText: true,
  fromImage: false,
  withAudio: false,
  resolutions: ['1024*1024', '1080*1920', '720*1280'],
  extraSchema: {
    size: { type: 'string', description: '如 1080*1920' },
    n: { type: 'number', description: '一次几张' },
  },
}
