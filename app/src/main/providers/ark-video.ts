import { readFileSync } from 'node:fs'
import { extname, isAbsolute, join, resolve } from 'node:path'
import type { JobRequest, ModelCapability, ProviderAdapter, ProviderInfo, RemoteModelInfo,
  SubmitResult, QueryResult, FetchResult, CancelResult, ConnectionResult, ValidationResult } from './types.ts'
import { ProviderError } from './types.ts'
import mainI18n from '../i18n.ts'

export interface ArkVideoAdapterOptions {
  providerId: string
  baseUrl: string
  getApiKey: () => Promise<string | null>
  capabilities: ModelCapability[]
  extraHeaders?: Record<string, string>
  timeoutMs?: number
  fetchImpl?: typeof fetch
  providerKind?: 'doubao' | 'qwen'
}

/** 当前已接入豆包（火山方舟）、Qwen（DashScope）与 MiniMax（H3）的视频生成协议。 */
export function videoProviderKind(input: { name?: string; baseUrl?: string }): 'doubao' | 'qwen' | 'minimax' | null {
  const hay = `${input.name ?? ''} ${input.baseUrl ?? ''}`.toLowerCase()
  if (/minimax|minimaxi/.test(hay)) return 'minimax'
  if (/volces|volcengine|byteplus|doubao|豆包|火山|方舟/.test(hay)) return 'doubao'
  if (/dashscope|aliyuncs|qianwen|qwen|通义|千问/.test(hay)) return 'qwen'
  return null
}

function mimeOf(path: string): string {
  const ext = extname(path).toLowerCase()
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  return 'image/png'
}

function errorOf(message: string, code = 'provider_error'): ProviderError {
  return new ProviderError({ message, errorCode: code, errorType: code, retryable: false })
}

/** 火山方舟 Seedance 视频生成：POST /contents/generations/tasks，GET 同路径 /{id}。 */
export class ArkVideoAdapter implements ProviderAdapter {
  readonly providerId: string
  private readonly baseUrl: string
  private readonly getApiKey: () => Promise<string | null>
  private readonly capabilities: ModelCapability[]
  private readonly extraHeaders: Record<string, string>
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch
  private readonly providerKind: 'doubao' | 'qwen'
  private readonly origin: string

  constructor(options: ArkVideoAdapterOptions) {
    this.providerId = options.providerId
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.getApiKey = options.getApiKey
    this.capabilities = options.capabilities
    this.extraHeaders = options.extraHeaders ?? {}
    this.timeoutMs = Math.max(1000, options.timeoutMs ?? 120_000)
    this.fetchImpl = options.fetchImpl ?? fetch
    this.providerKind = options.providerKind ?? 'doubao'
    this.origin = (() => { try { return new URL(this.baseUrl).origin } catch { return this.baseUrl } })()
  }

  getProviderInfo(): ProviderInfo {
    return {
      providerId: this.providerId,
      name: mainI18n.t('mainProviders.arkVideo.name', {
        models: this.capabilities
          .map((c) => c.modelId)
          .join(mainI18n.t('mainProviders.separators.list')),
      }),
      protocol: 'ark-video',
      taskCapability: {
        asyncJob: true, query: true, cancel: true, idempotencyKey: false,
        queryByRequestId: false, resultRetentionMs: null, costQuery: false,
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
      const base = this.providerKind === 'qwen' ? this.origin : this.baseUrl
      return await this.fetchImpl(`${base}${path}`, {
        ...init,
        headers: { ...(await this.headers()), ...(init.headers ?? {}) },
        signal: ctrl.signal,
      })
    } catch (e) {
      throw errorOf(
        e instanceof Error && e.name === 'AbortError'
          ? mainI18n.t('mainProviders.arkVideo.requestTimeout')
          : mainI18n.t('mainProviders.arkVideo.requestFailed', { error: String(e) }),
      )
    } finally {
      clearTimeout(timer)
    }
  }

  private imageDataUrl(root: string | undefined, ref: Record<string, unknown>): string {
    const rel = String(ref.relPath ?? '').replace(/\\/g, '/').trim()
    if (!root || !rel) {
      throw errorOf(
        mainI18n.t('mainProviders.arkVideo.firstFrameMissingPath'),
        'missing_input_image',
      )
    }
    const abs = isAbsolute(rel) ? resolve(rel) : join(root, ...rel.split('/'))
    try {
      return `data:${mimeOf(abs)};base64,${readFileSync(abs).toString('base64')}`
    } catch {
      throw errorOf(
        mainI18n.t('mainProviders.arkVideo.firstFrameUnreadable', { path: rel }),
        'input_image_unreadable',
      )
    }
  }

  validateRequest(req: JobRequest): ValidationResult {
    if (req.providerId !== this.providerId) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.arkVideo.providerMismatch'),
      }
    }
    if (req.kind !== 'video') {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.arkVideo.kindMismatch', { kind: req.kind }),
      }
    }
    const cap = this.capabilities.find((c) => c.modelId === req.modelId)
    if (!cap) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.arkVideo.modelNotRegistered', { model: req.modelId }),
      }
    }
    const r = req.request
    const prompt = typeof r.prompt === 'string' ? r.prompt.trim() : ''
    if (cap.promptRequired !== false && !prompt) {
      return {
        ok: false,
        code: 'missingPrompt',
        message: mainI18n.t('mainProviders.arkVideo.promptRequired'),
      }
    }
    if (r.duration !== undefined && Number(r.duration) !== -1 && !cap.durationsSec.includes(Number(r.duration))) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.arkVideo.durationUnsupported', {
          model: req.modelId,
          duration: String(r.duration),
        }),
      }
    }
    if (Number(r.duration) === -1 && cap.durationAuto !== true) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.arkVideo.autoDurationUnsupported', {
          model: req.modelId,
        }),
      }
    }
    if (r.aspectRatio !== undefined && r.aspectRatio !== '' && !cap.aspectRatios.includes(String(r.aspectRatio))) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.arkVideo.aspectUnsupported', {
          model: req.modelId,
          ratio: String(r.aspectRatio),
        }),
      }
    }
    if (r.resolution !== undefined && r.resolution !== '' && !cap.resolutions.includes(String(r.resolution))) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.arkVideo.resolutionUnsupported', {
          model: req.modelId,
          resolution: String(r.resolution),
        }),
      }
    }
    if (!cap.textToVideo && !r.inputMedia) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.arkVideo.textToVideoUnsupported'),
      }
    }
    return { ok: true }
  }

  async submitJob(req: JobRequest): Promise<SubmitResult> {
    const valid = this.validateRequest(req)
    if (!valid.ok) throw errorOf(valid.message, valid.code)
    const r = req.request
    const content: Record<string, unknown>[] = []
    const prompt = typeof r.prompt === 'string' ? r.prompt.trim() : ''
    if (prompt) content.push({ type: 'text', text: prompt })
    const input = r.inputMedia && typeof r.inputMedia === 'object' ? r.inputMedia as Record<string, unknown> : null
    if (input) {
      const url = typeof input.dataUrl === 'string' ? input.dataUrl : this.imageDataUrl(req.root, input)
      content.push({ type: 'image_url', image_url: { url }, role: 'first_frame' })
    }
    const refs = Array.isArray(r.referenceImages) ? r.referenceImages as Record<string, unknown>[] : []
    for (const ref of refs.slice(0, 4)) {
      const url = typeof ref.dataUrl === 'string' ? ref.dataUrl : this.imageDataUrl(req.root, ref)
      content.push({ type: 'image_url', image_url: { url }, role: 'reference_image' })
    }
    const last = r.lastFrameImage && typeof r.lastFrameImage === 'object' ? r.lastFrameImage as Record<string, unknown> : null
    if (last) {
      const url = typeof last.dataUrl === 'string' ? last.dataUrl : this.imageDataUrl(req.root, last)
      content.push({ type: 'image_url', image_url: { url }, role: 'last_frame' })
    }
    let body: Record<string, unknown>
    let path = '/contents/generations/tasks'
    let extra: Record<string, string> = {}
    if (this.providerKind === 'qwen') {
      path = '/api/v1/services/aigc/video-generation/video-synthesis'
      extra = { 'X-DashScope-Async': 'enable' }
      const firstUrl = input
        ? (typeof input.dataUrl === 'string' ? input.dataUrl : this.imageDataUrl(req.root, input))
        : undefined
      body = {
        model: req.modelId,
        input: { prompt, ...(firstUrl ? { img_url: firstUrl } : {}) },
        parameters: {
          ...(r.duration !== undefined ? { duration: Number(r.duration) } : {}),
          ...(r.resolution ? { resolution: String(r.resolution) } : {}),
          ...(r.aspectRatio ? { size: String(r.aspectRatio) } : {}),
        },
      }
    } else {
      body = {
        model: req.modelId,
        content,
        ...(r.duration !== undefined ? { duration: Number(r.duration) } : {}),
        ...(r.aspectRatio ? { ratio: String(r.aspectRatio) } : {}),
        ...(r.resolution ? { resolution: String(r.resolution) } : {}),
        watermark: false,
      }
    }
    const res = await this.request(path, { method: 'POST', body: JSON.stringify(body), headers: extra })
    const text = await res.text()
    let json: Record<string, unknown> = {}
    try { json = JSON.parse(text) as Record<string, unknown> } catch { /* 非 JSON 错误响应 */ }
    if (!res.ok) {
      const err = json.error && typeof json.error === 'object' ? json.error as Record<string, unknown> : {}
      throw errorOf(
        String(err.message ?? json.message ?? mainI18n.t('mainProviders.arkVideo.providerHttp', {
          status: res.status,
        })),
        'provider_rejected',
      )
    }
    const output = json.output && typeof json.output === 'object' ? json.output as Record<string, unknown> : {}
    const id = String((this.providerKind === 'qwen' ? output.task_id : json.id) ?? '').trim()
    if (!id) {
      return {
        accepted: 'unknown',
        providerJobId: null,
        note: mainI18n.t('mainProviders.arkVideo.noTaskId'),
      }
    }
    return { accepted: 'accepted', providerJobId: id, raw: json }
  }

  async queryJob(providerJobId: string): Promise<QueryResult> {
    const path = this.providerKind === 'qwen'
      ? `/api/v1/tasks/${encodeURIComponent(providerJobId)}`
      : `/contents/generations/tasks/${encodeURIComponent(providerJobId)}`
    const res = await this.request(path, { method: 'GET' })
    const text = await res.text()
    let json: Record<string, unknown> = {}
    try { json = JSON.parse(text) as Record<string, unknown> } catch { /* ignore */ }
    if (!res.ok) {
      throw errorOf(String(
        (json.error as Record<string, unknown> | undefined)?.message
          ?? json.message
          ?? mainI18n.t('mainProviders.arkVideo.queryFailed', { status: res.status }),
      ))
    }
    const output = json.output && typeof json.output === 'object' ? json.output as Record<string, unknown> : {}
    const status = String(this.providerKind === 'qwen' ? (output.task_status ?? '') : (json.status ?? '')).toLowerCase()
    const state = status === 'succeeded' ? 'succeeded'
      : status === 'failed' ? 'failed'
        : status === 'queued' || status === 'pending' ? 'pending'
          : status === 'running' ? 'running' : 'unknown'
    let error: ProviderError | undefined
    if (state === 'failed') {
      const er = (this.providerKind === 'qwen' ? (json.output as Record<string, unknown> | undefined) : json.error) && typeof (this.providerKind === 'qwen' ? json.output : json.error) === 'object'
        ? (this.providerKind === 'qwen' ? json.output : json.error) as Record<string, unknown>
        : {}
      error = errorOf(String(er.message ?? er.code ?? mainI18n.t('mainProviders.arkVideo.generationFailed')))
    }
    return { state, providerJobId, ...(error ? { error } : {}), raw: json }
  }

  async fetchResult(providerJobId: string): Promise<FetchResult[]> {
    const path = this.providerKind === 'qwen'
      ? `/api/v1/tasks/${encodeURIComponent(providerJobId)}`
      : `/contents/generations/tasks/${encodeURIComponent(providerJobId)}`
    const res = await this.request(path, { method: 'GET' })
    const json = await res.json() as Record<string, unknown>
    const content = this.providerKind === 'qwen'
      ? (json.output && typeof json.output === 'object' ? json.output as Record<string, unknown> : {})
      : (json.content && typeof json.content === 'object' ? json.content as Record<string, unknown> : {})
    const url = String(this.providerKind === 'qwen' ? (content.video_url ?? '') : (content.video_url ?? '')).trim()
    if (!url) throw errorOf(mainI18n.t('mainProviders.arkVideo.noVideoUrl'))
    const usage = json.usage && typeof json.usage === 'object' ? json.usage as Record<string, unknown> : {}
    return [{ mediaType: 'video', url, meta: { usage } }]
  }

  async cancelJob(providerJobId: string): Promise<CancelResult> {
    try {
      const path = this.providerKind === 'qwen'
        ? `/api/v1/tasks/${encodeURIComponent(providerJobId)}/cancel`
        : `/contents/generations/tasks/${encodeURIComponent(providerJobId)}`
      const res = await this.request(path, { method: this.providerKind === 'qwen' ? 'POST' : 'DELETE' })
      return {
        cancelled: res.ok,
        note: res.ok
          ? mainI18n.t('mainProviders.arkVideo.cancelSubmitted')
          : mainI18n.t('mainProviders.arkVideo.cancelFailed', { status: res.status }),
      }
    } catch (e) {
      return { cancelled: false, note: e instanceof Error ? e.message : String(e) }
    }
  }

  async testConnection(): Promise<ConnectionResult> {
    const started = Date.now()
    try {
      const res = await this.request('/contents/generations/tasks?page_num=1&page_size=1', { method: 'GET' })
      return { ok: res.ok, message: `HTTP ${res.status}`, latencyMs: Date.now() - started }
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e), latencyMs: Date.now() - started }
    }
  }
}

/** 同一服务商同时有图片 / 视频模型时，按任务 kind 分派到各自适配器。 */
export class CompositeProviderAdapter implements ProviderAdapter {
  readonly providerId: string
  /** 有图片模型时复用图片适配器的服务商模型列表；视频协议本身不提供 /models */
  readonly listModels?: () => Promise<RemoteModelInfo[]>
  private readonly image: ProviderAdapter | null
  private readonly video: ProviderAdapter
  private readonly displayName: string | null

  constructor(
    image: ProviderAdapter | null,
    video: ProviderAdapter,
    displayName: string | null = null,
    modelLister?: (() => Promise<RemoteModelInfo[]>) | null,
  ) {
    this.image = image
    this.video = video
    this.displayName = displayName
    this.providerId = video.providerId
    if (modelLister) {
      this.listModels = modelLister
    } else {
      const lister = [image, video].find(
        (adapter): adapter is ProviderAdapter =>
          adapter !== null && typeof adapter.listModels === 'function',
      )
      if (lister?.listModels) {
        const list = lister.listModels.bind(lister)
        this.listModels = () => list()
      }
    }
  }

  private of(kind: string): ProviderAdapter {
    return kind === 'video' ? this.video : this.image ?? this.video
  }
  getProviderInfo(): ProviderInfo {
    const info = this.video.getProviderInfo()
    return this.displayName ? { ...info, name: this.displayName } : info
  }
  getModelCapabilities(): ModelCapability[] {
    return [...(this.image?.getModelCapabilities() ?? []), ...this.video.getModelCapabilities()]
  }
  validateRequest(req: JobRequest): ValidationResult { return this.of(req.kind).validateRequest(req) }
  submitJob(req: JobRequest): Promise<SubmitResult> { return this.of(req.kind).submitJob(req) }
  queryJob(id: string): Promise<QueryResult> { return this.video.queryJob(id) }
  cancelJob(id: string): Promise<CancelResult> { return this.video.cancelJob(id) }
  fetchResult(id: string): Promise<FetchResult[]> { return this.video.fetchResult(id) }
  testConnection(): Promise<ConnectionResult> {
    return this.image ? this.image.testConnection() : this.video.testConnection()
  }
}
