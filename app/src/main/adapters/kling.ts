/**
 * 可灵（Kling）视频适配器 —— **图/文生视频，带音频**。
 *
 * 为什么选它：硬约束②要求"音频是视频模型的输出"，可灵是少数开放 API 里
 * 明确支持出音频的。没有音频的视频模型在这套流程里没有位置。
 *
 * 流程：
 *   POST /v1/videos/text2video   （或 /v1/videos/image2video，给了首帧就走这个）
 *     → { code: 0, data: { task_id, task_status } }
 *   GET  /v1/videos/text2video/{task_id}
 *     → { code: 0, data: { task_status: submitted|processing|succeed|failed,
 *                          task_result: { videos: [{ url }] } } }
 *
 * 鉴权：JWT HS256，`iss` = AccessKey，签名 = SecretKey，30 分钟有效。
 *
 * ⚠ 字段按公开文档实现，**没有用真 key 校验过**。`sound` 这类开关做成透传。
 */

import { createHmac } from 'node:crypto'
import type { CredentialResolver, FailureKind, ModelCapability } from './types.ts'
import { AdapterError } from './types.ts'
import {
  kindOfHttp,
  kindOfVendorCode,
  waitForTask,
  type AsyncTaskAdapter,
  type WaitOptions,
  type WaitResult,
} from './async.ts'
import mainI18n from '../i18n.ts'

export const KLING_BASE = 'https://api.klingai.com'

export interface KlingConfig {
  name: string
  baseUrl?: string
  /** 模型名，默认 kling-v2-6 */
  model?: string
}

export interface KlingDeps {
  fetchImpl?: typeof fetch
  /** 凭据键名：accessKey / secretKey 两个 */
  credentials?: CredentialResolver
  accessKeyRef?: string
  secretKeyRef?: string
}

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
}

/** 组 JWT（HS256）。每次请求前现签，不复用长 token。 */
export function signKlingJwt(accessKey: string, secretKey: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const payload = b64url(JSON.stringify({ iss: accessKey, exp: nowSec + 1800, nbf: nowSec - 5 }))
  const data = `${header}.${payload}`
  const sig = b64url(createHmac('sha256', secretKey).update(data).digest())
  return `${data}.${sig}`
}

interface KlingBody {
  code?: number
  message?: string
  data?: {
    task_id?: string
    task_status?: string
    task_result?: { videos?: { url?: string; duration?: string }[] }
    task_status_msg?: string
  }
}

const STATUS_MAP: Record<string, 'pending' | 'done' | 'failed'> = {
  submitted: 'pending',
  processing: 'pending',
  succeed: 'done',
  failed: 'failed',
}

export interface KlingAdapter extends AsyncTaskAdapter {
  /** 按秒计价：单价 × 时长 */
  estimateCost(pricing: { unit: string; price: number } | undefined, durationSec: number): number
  /** 直接给 URL 的便捷封装（供队列用） */
  generate(input: Record<string, unknown>, opts?: WaitOptions): Promise<WaitResult>
}

export function createKlingVideo(conn: KlingConfig, deps: KlingDeps = {}): KlingAdapter {
  const base = (conn.baseUrl ?? KLING_BASE).replace(/\/+$/, '')
  const doFetch = deps.fetchImpl ?? fetch
  const akRef = deps.accessKeyRef ?? 'kling.accessKey'
  const skRef = deps.secretKeyRef ?? 'kling.secretKey'
  let cached: { ak: string; sk: string } | null = null

  async function keys(): Promise<{ ak: string; sk: string }> {
    if (cached) return cached
    const ak = deps.credentials ? await deps.credentials.resolve(akRef) : null
    const sk = deps.credentials ? await deps.credentials.resolve(skRef) : null
    if (!ak || !sk) {
      throw new AdapterError({
        message: mainI18n.t('mainAdapters.kling.missingCredential', { akRef, skRef }),
        kind: 'needs_input',
        code: 'missingCredential',
      })
    }
    cached = { ak, sk }
    return cached
  }

  async function req(path: string, init: RequestInit, timeoutMs = 60_000): Promise<KlingBody> {
    const url = base + path
    const { ak, sk } = await keys()
    let res: Response
    try {
      res = await doFetch(url, {
        ...init,
        headers: {
          authorization: `Bearer ${signKlingJwt(ak, sk)}`,
          'content-type': 'application/json',
          ...(init.headers as Record<string, string> | undefined),
        },
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (e) {
      throw new AdapterError({ message: mainI18n.t('mainAdapters.kling.networkError', { message: (e as Error).message }), kind: 'retryable', code: 'network' })
    }

    const text = await res.text()
    let body: KlingBody = {}
    try { body = JSON.parse(text) as KlingBody } catch { /* 非 JSON */ }

    if (!res.ok) {
      const kind: FailureKind = kindOfHttp(res.status) === 'needs_input'
        ? 'needs_input'
        : kindOfVendorCode(String(body.code ?? ''), body.message ?? text)
      throw new AdapterError({
        message: mainI18n.t('mainAdapters.kling.httpError', {
          status: res.status,
          message: body.message ?? text.slice(0, 200),
        }),
        kind,
        status: res.status,
        code: String(body.code ?? 'http'),
      })
    }
    // 可灵用 code=0 表示成功
    if (body.code !== undefined && body.code !== 0) {
      const message = body.message ?? `code ${body.code}`
      throw new AdapterError({
        message: mainI18n.t('mainAdapters.kling.failure', { message }),
        kind: kindOfVendorCode(String(body.code), message),
        code: String(body.code),
      })
    }
    return body
  }

  const adapter: KlingAdapter = {
    name: 'kling-video',

    async submit(input) {
      const hasImage = typeof input.image === 'string' && input.image.length > 0
      const path = hasImage ? '/v1/videos/image2video' : '/v1/videos/text2video'
      const body: Record<string, unknown> = {
        model_name: conn.model ?? 'kling-v2-6',
        prompt: String(input.prompt ?? ''),
        duration: String(input.duration ?? 5),
        aspect_ratio: input.aspectRatio ?? '9:16',
        // 我们的硬约束：音频必须由视频模型产出
        sound: input.sound ?? 'on',
        ...(hasImage ? { image: input.image } : {}),
        ...(input.extra as Record<string, unknown> | undefined),
      }
      const r = await req(path, { method: 'POST', body: JSON.stringify(body) })
      const id = r.data?.task_id
      if (!id) {
        throw new AdapterError({
          message: mainI18n.t('mainAdapters.kling.missingTaskId', { body: JSON.stringify(r).slice(0, 200) }),
          kind: 'needs_input',
          code: 'badResponse',
        })
      }
      return { remoteId: String(id) }
    },

    async poll(remoteId) {
      const r = await req(`/v1/videos/text2video/${encodeURIComponent(remoteId)}`, { method: 'GET' }, 30_000)
      const st = String(r.data?.task_status ?? '')
      const mapped = STATUS_MAP[st] ?? 'pending'
      if (mapped === 'done') {
        const urls = (r.data?.task_result?.videos ?? []).map((v) => String(v.url ?? '')).filter(Boolean)
        return { state: 'done', urls, raw: r }
      }
      if (mapped === 'failed') {
        const message = r.data?.task_status_msg ?? mainI18n.t('mainAdapters.kling.taskStatus', { status: st })
        return {
          state: 'failed',
          errorKind: kindOfVendorCode(undefined, message),
          errorMessage: mainI18n.t('mainAdapters.kling.failure', { message }),
          raw: r,
        }
      }
      return { state: 'pending', raw: r }
    },

    async cancel() {
      // 可灵的取消需要单独接口，文档未稳定 → 明确说"不支持"
      throw new AdapterError({ message: mainI18n.t('mainAdapters.kling.cancelUnsupported'), kind: 'needs_input', code: 'cancelUnsupported' })
    },

    estimateCost(pricing, durationSec) {
      if (!pricing) return 0
      if (pricing.unit === 'second') return Math.round(pricing.price * durationSec * 1e6) / 1e6
      return pricing.price
    },

    async generate(input, opts = {}) {
      const { remoteId } = await adapter.submit(input)
      return waitForTask(adapter, remoteId, opts)
    },
  }

  return adapter
}

/** 能力矩阵默认值 —— 登记用户选型时看的字段 */
export const KLING_VIDEO_CAPABILITY: ModelCapability = {
  fromText: true,
  fromImage: true,
  withAudio: true,     // 关键：有音频
  audioRef: false,
  audioDriven: false,
  maxDurationSec: 10,
  resolutions: ['1080x1920'],
  fps: [30],
  extraSchema: {
    sound: { type: 'string', enum: ['on', 'off'], get description() { return mainI18n.t('mainAdapters.kling.extraSchema.sound') } },
    duration: { type: 'string', get description() { return mainI18n.t('mainAdapters.kling.extraSchema.duration') } },
    aspect_ratio: { type: 'string', get description() { return mainI18n.t('mainAdapters.kling.extraSchema.aspectRatio') } },
  },
}
