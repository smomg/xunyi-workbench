/**
 * MiniMax H3 视频生成适配器。
 *
 * 协议（官方文档 / v2）：
 *   创建   POST {origin}/v2/video_generation
 *          body: { model, content[], duration, resolution, ratio?, generate_audio? }
 *          content[]: text / image_url(first_frame / last_frame / reference_image)
 *   查询   GET  {origin}/v2/query/video_generation/{task_id}
 *          响应 task 或平铺对象；成功时 content.url 就是成片地址
 *   取消   DELETE {origin}/v2/video_generation/{task_id}
 *
 * 服务商的 OpenAI 兼容 baseUrl 通常是 https://api.minimax.cn/v1，
 * 视频协议在同一个域名的 /v2 下，所以这里只取 origin。
 */

import { readFileSync } from 'node:fs'
import { extname, isAbsolute, join, resolve } from 'node:path'
import type {
  CancelResult,
  ConnectionResult,
  FetchResult,
  JobRequest,
  ModelCapability,
  ProviderAdapter,
  ProviderInfo,
  QueryResult,
  SubmitResult,
  ValidationResult,
} from './types.ts'
import { ProviderError } from './types.ts'
import mainI18n from '../i18n.ts'

export interface MiniMaxVideoAdapterOptions {
  providerId: string
  baseUrl: string
  getApiKey: () => Promise<string | null>
  capabilities: ModelCapability[]
  extraHeaders?: Record<string, string>
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

function mimeOf(path: string): string {
  const ext = extname(path).toLowerCase()
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.heic' || ext === '.heif') return 'image/heic'
  return 'image/png'
}

function errorOf(message: string, code = 'provider_error'): ProviderError {
  return new ProviderError({ message, errorCode: code, errorType: code, retryable: false })
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>
    return String(o.message ?? o.code ?? '').trim()
  }
  return ''
}

export class MiniMaxVideoAdapter implements ProviderAdapter {
  readonly providerId: string
  private readonly origin: string
  private readonly getApiKey: () => Promise<string | null>
  private readonly capabilities: ModelCapability[]
  private readonly extraHeaders: Record<string, string>
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch

  constructor(options: MiniMaxVideoAdapterOptions) {
    this.providerId = options.providerId
    this.origin = (() => {
      try { return new URL(options.baseUrl).origin } catch { return options.baseUrl.replace(/\/+$/, '') }
    })()
    this.getApiKey = options.getApiKey
    this.capabilities = options.capabilities
    this.extraHeaders = options.extraHeaders ?? {}
    this.timeoutMs = Math.max(1000, options.timeoutMs ?? 120_000)
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  getProviderInfo(): ProviderInfo {
    return {
      providerId: this.providerId,
      name: mainI18n.t('mainProviders.minimaxVideo.name', {
        models: this.capabilities
          .map((c) => c.modelId)
          .join(mainI18n.t('mainProviders.separators.list')),
      }),
      protocol: 'minimax-video',
      taskCapability: {
        asyncJob: true,
        query: true,
        cancel: true,
        idempotencyKey: false,
        queryByRequestId: false,
        resultRetentionMs: null,
        costQuery: false,
      },
    }
  }

  getModelCapabilities(): ModelCapability[] {
    return this.capabilities
  }

  private async headers(): Promise<Record<string, string>> {
    const key = await this.getApiKey()
    return {
      'Content-Type': 'application/json',
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      ...this.extraHeaders,
    }
  }

  private async request(path: string, init: RequestInit): Promise<Response> {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs)
    try {
      return await this.fetchImpl(`${this.origin}${path}`, {
        ...init,
        headers: { ...(await this.headers()), ...(init.headers ?? {}) },
        signal: ctrl.signal,
      })
    } catch (e) {
      const aborted = (e as Error)?.name === 'AbortError'
      throw errorOf(
        aborted
          ? mainI18n.t('mainProviders.minimaxVideo.requestTimeout')
          : mainI18n.t('mainProviders.minimaxVideo.requestFailed', { error: String(e) }),
      )
    } finally {
      clearTimeout(timer)
    }
  }

  private imageDataUrl(root: string | undefined, ref: Record<string, unknown>): string {
    const rel = String(ref.relPath ?? '').replace(/\\/g, '/').trim()
    if (!root || !rel) {
      throw errorOf(
        mainI18n.t('mainProviders.minimaxVideo.firstFrameMissingPath'),
        'missing_input_image',
      )
    }
    const abs = isAbsolute(rel) ? resolve(rel) : join(root, ...rel.split('/'))
    try {
      return `data:${mimeOf(abs)};base64,${readFileSync(abs).toString('base64')}`
    } catch {
      throw errorOf(
        mainI18n.t('mainProviders.minimaxVideo.firstFrameUnreadable', { path: rel }),
        'input_image_unreadable',
      )
    }
  }

  private capabilityOf(modelId: string): ModelCapability | undefined {
    return this.capabilities.find((m) => m.modelId === modelId)
  }

  validateRequest(req: JobRequest): ValidationResult {
    if (req.providerId !== this.providerId) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.minimaxVideo.providerMismatch'),
      }
    }
    if (req.kind !== 'video') {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.minimaxVideo.kindMismatch', { kind: req.kind }),
      }
    }
    const cap = this.capabilityOf(req.modelId)
    if (!cap) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.minimaxVideo.modelNotRegistered', {
          model: req.modelId,
        }),
      }
    }
    const r = req.request
    const prompt = typeof r.prompt === 'string' ? r.prompt.trim() : ''
    if (!prompt) {
      return {
        ok: false,
        code: 'missingPrompt',
        message: mainI18n.t('mainProviders.minimaxVideo.promptRequired'),
      }
    }
    if (r.duration !== undefined) {
      if (Number(r.duration) === -1) {
        return {
          ok: false,
          code: 'unsupported',
          message: mainI18n.t('mainProviders.minimaxVideo.autoDurationUnsupported', {
            model: req.modelId,
          }),
        }
      }
      if (!cap.durationsSec.includes(Number(r.duration))) {
        return {
          ok: false,
          code: 'unsupported',
          message: mainI18n.t('mainProviders.minimaxVideo.durationUnsupported', {
            model: req.modelId,
            duration: String(r.duration),
          }),
        }
      }
    }
    const hasFrame = Boolean(r.inputMedia || r.lastFrameImage)
    if (!hasFrame && r.aspectRatio !== undefined && r.aspectRatio !== ''
      && Number(r.aspectRatio) !== -1 && !cap.aspectRatios.includes(String(r.aspectRatio))) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.minimaxVideo.aspectUnsupported', {
          model: req.modelId,
          ratio: String(r.aspectRatio),
        }),
      }
    }
    if (r.resolution !== undefined && r.resolution !== ''
      && !cap.resolutions.includes(String(r.resolution))) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.minimaxVideo.resolutionUnsupported', {
          model: req.modelId,
          resolution: String(r.resolution),
        }),
      }
    }
    const refs = Array.isArray(r.referenceImages) ? r.referenceImages : []
    if (refs.length > 0 && !cap.multiReference) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.minimaxVideo.referenceUnsupported', { model: req.modelId }),
      }
    }
    if (r.lastFrameImage && !cap.firstLastFrame) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.minimaxVideo.firstLastFrameUnsupported', {
          model: req.modelId,
        }),
      }
    }
    if (hasFrame && !cap.imageToVideo) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.minimaxVideo.imageToVideoUnsupported', {
          model: req.modelId,
        }),
      }
    }
    if (!hasFrame && refs.length === 0 && !cap.textToVideo) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.minimaxVideo.textToVideoUnsupported'),
      }
    }
    return { ok: true }
  }

  async submitJob(req: JobRequest): Promise<SubmitResult> {
    const valid = this.validateRequest(req)
    if (!valid.ok) throw errorOf(valid.message, valid.code)
    const cap = this.capabilityOf(req.modelId)
    if (!cap) throw errorOf(mainI18n.t('mainProviders.minimaxVideo.modelNotRegistered', { model: req.modelId }))
    const r = req.request
    const prompt = typeof r.prompt === 'string' ? r.prompt.trim() : ''
    const content: Record<string, unknown>[] = []
    content.push({ type: 'text', text: prompt })

    const input = r.inputMedia && typeof r.inputMedia === 'object'
      ? r.inputMedia as Record<string, unknown>
      : null
    if (input) {
      content.push({
        type: 'image_url',
        image_url: { url: this.imageDataUrl(req.root, input) },
        role: 'first_frame',
      })
    }
    const last = r.lastFrameImage && typeof r.lastFrameImage === 'object'
      ? r.lastFrameImage as Record<string, unknown>
      : null
    if (last) {
      content.push({
        type: 'image_url',
        image_url: { url: this.imageDataUrl(req.root, last) },
        role: 'last_frame',
      })
    }
    const refs = Array.isArray(r.referenceImages) ? r.referenceImages as Record<string, unknown>[] : []
    for (const ref of refs.slice(0, 4)) {
      content.push({
        type: 'image_url',
        image_url: { url: this.imageDataUrl(req.root, ref) },
        role: 'reference_image',
      })
    }

    const hasFrame = Boolean(input || last)
    const body: Record<string, unknown> = {
      model: req.modelId,
      content,
      ...(r.duration !== undefined ? { duration: Number(r.duration) } : {}),
      ...(r.resolution ? { resolution: String(r.resolution) } : {}),
      ...(!hasFrame
        ? { ratio: String(r.aspectRatio ?? '16:9') }
        : {}),
      generate_audio: cap.audio === true,
    }
    const res = await this.request('/v2/video_generation', {
      method: 'POST',
      body: JSON.stringify(body),
    })
    const text = await res.text()
    let json: Record<string, unknown> = {}
    try { json = JSON.parse(text) as Record<string, unknown> } catch { /* 非 JSON 错误响应 */ }
    if (!res.ok) {
      throw errorOf(
        textOf(json.error)
          || String(json.message ?? '')
          || mainI18n.t('mainProviders.minimaxVideo.providerHttp', { status: res.status }),
        'provider_rejected',
      )
    }
    const task = json.task && typeof json.task === 'object' ? json.task as Record<string, unknown> : null
    const id = String(json.task_id ?? task?.id ?? json.id ?? '').trim()
    if (!id) {
      return {
        accepted: 'unknown',
        providerJobId: null,
        note: mainI18n.t('mainProviders.minimaxVideo.noTaskId'),
      }
    }
    return { accepted: 'accepted', providerJobId: id, raw: json }
  }

  private async queryTask(providerJobId: string): Promise<Record<string, unknown>> {
    const res = await this.request(`/v2/query/video_generation/${encodeURIComponent(providerJobId)}`, {
      method: 'GET',
    })
    const text = await res.text()
    let json: Record<string, unknown> = {}
    try { json = JSON.parse(text) as Record<string, unknown> } catch { /* ignore */ }
    if (!res.ok) {
      const detail = textOf(json.error) || textOf(json.message)
      throw errorOf(
        detail || mainI18n.t('mainProviders.minimaxVideo.queryFailed', { status: res.status }),
      )
    }
    return json.task && typeof json.task === 'object'
      ? json.task as Record<string, unknown>
      : json
  }

  async queryJob(providerJobId: string): Promise<QueryResult> {
    const task = await this.queryTask(providerJobId)
    const status = String(task.status ?? '').trim().toLowerCase()
    const state = status === 'succeeded'
      ? 'succeeded'
      : status === 'failed' || status === 'cancelled' || status === 'canceled'
        ? 'failed'
        : status === 'queued' || status === 'pending'
          ? 'pending'
          : status === 'running' || status === 'processing'
            ? 'running'
            : 'unknown'
    let error: ProviderError | undefined
    if (state === 'failed') {
      const message = textOf(task.error) || (status.includes('cancel')
        ? mainI18n.t('mainProviders.minimaxVideo.cancelled')
        : mainI18n.t('mainProviders.minimaxVideo.generationFailed'))
      error = errorOf(message)
    }
    return { state, providerJobId, ...(error ? { error } : {}), raw: task }
  }

  async fetchResult(providerJobId: string): Promise<FetchResult[]> {
    const task = await this.queryTask(providerJobId)
    const content = task.content && typeof task.content === 'object'
      ? task.content as Record<string, unknown>
      : {}
    const url = String(content.url ?? task.url ?? '').trim()
    if (!url) throw errorOf(mainI18n.t('mainProviders.minimaxVideo.noVideoUrl'))
    return [{
      mediaType: 'video',
      url,
      meta: {
        ...(task.usage && typeof task.usage === 'object' ? { usage: task.usage } : {}),
        ...(task.resolution ? { resolution: task.resolution } : {}),
        ...(task.duration ? { duration: task.duration } : {}),
      },
    }]
  }

  async cancelJob(providerJobId: string): Promise<CancelResult> {
    try {
      const res = await this.request(`/v2/video_generation/${encodeURIComponent(providerJobId)}`, {
        method: 'DELETE',
      })
      const text = await res.text()
      let json: Record<string, unknown> = {}
      try { json = JSON.parse(text) as Record<string, unknown> } catch { /* ignore */ }
      if (!res.ok) {
        return {
          cancelled: false,
          note: mainI18n.t('mainProviders.minimaxVideo.cancelFailed', {
            status: res.status,
            message: textOf(json.error) || textOf(json.message),
          }),
        }
      }
      const action = String(json.action ?? '').trim()
      return {
        cancelled: action !== 'deleted',
        note: action || mainI18n.t('mainProviders.minimaxVideo.cancelSubmitted'),
      }
    } catch (e) {
      return {
        cancelled: false,
        note: mainI18n.t('mainProviders.minimaxVideo.cancelFailed', {
          status: 0,
          message: (e as Error)?.message ?? String(e),
        }),
      }
    }
  }

  async testConnection(): Promise<ConnectionResult> {
    const started = Date.now()
    try {
      const res = await this.request('/v1/models', { method: 'GET' })
      return { ok: res.ok, message: `HTTP ${res.status}`, latencyMs: Date.now() - started }
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e), latencyMs: Date.now() - started }
    }
  }
}
