/**
 * Vylai 队列图片适配器 —— GPT-Image 模板（t2i / i2i）。
 *
 * 协议（服务商文档）：
 *   base   https://queueapi.vylai.com
 *   认证   X-Auth-Token: <API Key>（**不是** Bearer）
 *   创建   POST /openapi/tasks/create
 *          { template_key, extra_data: { text }, config_values: { resolution, aspect },
 *            image_path?: string[], priority: 0 }
 *   查询   GET  /openapi/results/{prompt_id}
 *          状态 pending / preparing / running / completed / failed / canceled；
 *          成功时 data.result_oss_url
 *   参考图 POST /openapi/upload/presign { filename, content_type }
 *          → PUT upload_url → data.path（再放进 image_path[]）
 *   模板   GET  /openapi/workflows → models[].templates[]（key 是模板名）
 *
 * 能力（**登记，不是风险预案**）：
 *   · t2i 模板：文生图；不接受参考图；
 *   · i2i 模板：文生图 + 图生图 + 多参考图；
 *   · 两种模板都不支持 inpaint / 局部编辑；sizes=[]（协议只吃比例 + 分辨率）；
 *   · candidateCount=1（协议一次只出一张）。
 *
 * 任务能力：asyncJob / query = true；cancel = false（协议只按 task_id 取消，
 * 当前只保存 prompt_id）；idempotency = false。
 *
 * 失败语义（9.6）：
 *   · 缺 API Key → missing_api_key（auth）；
 *   · HTTP 401/403 → auth；400/422 → bad_request + provider_error；
 *     429 → rate_limit；5xx → provider_error；
 *   · 提交超时 / 网络中断 → accepted='unknown'（**不谎报未受理**）；
 *   · 不认识的状态 → QueryResult.state='unknown'（不直接判失败）。
 */

import {
  type CancelResult,
  type ConnectionResult,
  type FetchResult,
  type JobRequest,
  type ModelCapability,
  type ProviderAdapter,
  ProviderError,
  type ProviderInfo,
  type ProviderJobState,
  type QueryResult,
  type RemoteModelInfo,
  type SubmitResult,
  type ValidationResult,
} from './types.ts'
import { DEFAULT_TIMEOUT_MS, type AuthType } from './config.ts'
import { parseProviderModelMetadata } from './model-metadata.ts'
import mainI18n from '../i18n.ts'

export const VYLAI_PROTOCOL = 'vylai-queue'

/** 文生图模板 */
export const VYLAI_T2I_TEMPLATE = 'gpt-image2-t2i'
/** 图生图模板（也接受参考图） */
export const VYLAI_I2I_TEMPLATE = 'gpt-image2-i2i'

/** 协议支持的画幅（服务商文档） */
export const VYLAI_ASPECT_RATIOS = [
  '1:1', '5:4', '4:5', '16:9', '9:16', '21:9', '4:3', '3:4', '3:2', '2:3',
] as const

/** 协议支持的分辨率（服务商文档） */
export const VYLAI_RESOLUTIONS = ['1k', '2k', '4k'] as const

/** 没有显式参数时的协议默认值（文档列的第一个值） */
export const DEFAULT_VYLAI_ASPECT = '1:1'
export const DEFAULT_VYLAI_RESOLUTION = '1k'

const RATIO_RE = /^\d{1,3}:\d{1,3}$/
const SIZE_RE = /^(\d{2,5})x(\d{2,5})$/

export interface VylaiQueueAdapterOptions {
  providerId: string
  baseUrl: string
  /** 该服务商下**全部图片模型**（即模板 key，如 gpt-image2-t2i）；空 = 只有默认 t2i 能力 */
  models?: string[]
  /** 密钥解析器 —— 生产走 SecretStore，测试可注入假值 */
  getApiKey: () => Promise<string | null>
  /** 认证方式：none = 不要求 Key（本机/内网网关） */
  authType?: AuthType
  /** 凭据键名（provider.<id>.apiKey），只用于错误文案 */
  credentialRef?: string
  timeoutMs?: number
  extraHeaders?: Record<string, string>
  fetchImpl?: typeof fetch
}

interface VylaiTemplateSpec {
  key: string
  textToImage: boolean
  imageToImage: boolean
  multiReference: boolean
}

/**
 * 已知模板 → 能力。模板 key 来自服务商 `/openapi/workflows` 的元数据。
 *
 * **能力只认这里的登记**（R-017 / E-10）：绝不按模型名里的 `i2i` / `t2i`
 * 片段推断图生图或多参考图 —— 名称只作展示。未知模板一律不登记能力，
 * 提交时明确报「未知模板，需先在设置验证能力」。
 */
const KNOWN_TEMPLATES: Record<string, VylaiTemplateSpec> = {
  [VYLAI_T2I_TEMPLATE]: {
    key: VYLAI_T2I_TEMPLATE,
    textToImage: true,
    imageToImage: false,
    multiReference: false,
  },
  [VYLAI_I2I_TEMPLATE]: {
    key: VYLAI_I2I_TEMPLATE,
    textToImage: true,
    imageToImage: true,
    multiReference: true,
  },
}

/**
 * 模板 → 能力登记；未知模板返回 `null`（能力未知，不猜）。
 *
 * 曾经用 `/i2i/` 正则从模型名推断图生图与多参考图 —— 直接违反 R-017
 * 「模型名称只作展示名」。现在只有 `KNOWN_TEMPLATES` 里的模板才有能力，
 * 其余一概交给用户在「模型与 API 设置」里验证（E-10）。
 */
function templateSpecOf(modelId: string): VylaiTemplateSpec | null {
  return KNOWN_TEMPLATES[modelId] ?? null
}

/** 未知模板的统一拒绝文案（提交 / 能力清单共用口径） */
function unknownTemplateMessage(modelId: string): string {
  return mainI18n.t('mainProviders.vylai.unknownTemplate', {
    modelId,
    templates: Object.keys(KNOWN_TEMPLATES).join(' / '),
  })
}

function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '')
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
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

function errorMessageOf(e: unknown): string {
  return (e as Error)?.message ?? String(e)
}

/** 从响应体里尽量抽出一句能给人看的服务商错误 */
function providerMessageOf(text: string): string {
  const raw = text.trim()
  if (!raw) return ''
  try {
    const j = JSON.parse(raw) as {
      message?: string
      msg?: string
      error?: string | { message?: string }
    }
    if (typeof j.message === 'string' && j.message.trim()) return j.message.trim()
    if (typeof j.msg === 'string' && j.msg.trim()) return j.msg.trim()
    const err = j.error
    if (typeof err === 'string' && err.trim()) return err.trim()
    if (err && typeof err === 'object' && typeof err.message === 'string' && err.message.trim()) {
      return err.message.trim()
    }
  } catch {
    // 不是 JSON：原样截断
  }
  return raw.slice(0, 300)
}

function messageOfBody(parsed: unknown, text: string): string {
  const rec = asRecord(parsed)
  for (const key of ['message', 'msg', 'display_error_message', 'error'] as const) {
    const v = rec?.[key]
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return providerMessageOf(text)
}

/** 按 HTTP 状态映射统一错误（9.6）；400/422 归为 provider_error（任务书口径） */
function vylaiHttpError(status: number, text: string): ProviderError {
  const providerMessage = providerMessageOf(text) || null
  const suffix = providerMessage
    ? mainI18n.t('mainProviders.format.colonDetail', { detail: providerMessage })
    : ''

  if (status === 401 || status === 403) {
    return new ProviderError({
      message: mainI18n.t('mainProviders.vylai.httpAuthRejected', { status, suffix }),
      errorCode: 'auth',
      errorType: 'auth',
      retryable: false,
      providerMessage,
      httpStatus: status,
    })
  }
  if (status === 429) {
    return new ProviderError({
      message: mainI18n.t('mainProviders.vylai.httpRateLimited', { suffix }),
      errorCode: 'rate_limit',
      errorType: 'rate_limit',
      retryable: true,
      providerMessage,
      httpStatus: status,
    })
  }
  if (status >= 500) {
    return new ProviderError({
      message: mainI18n.t('mainProviders.vylai.httpInternal', { status, suffix }),
      errorCode: 'provider_error',
      errorType: 'provider_error',
      retryable: true,
      providerMessage,
      httpStatus: status,
    })
  }
  if (status === 400 || status === 422) {
    return new ProviderError({
      message: mainI18n.t('mainProviders.vylai.httpRejected', { status, suffix }),
      errorCode: 'bad_request',
      errorType: 'provider_error',
      retryable: false,
      providerMessage,
      httpStatus: status,
    })
  }
  return new ProviderError({
    message: mainI18n.t('mainProviders.vylai.httpStatus', { status, suffix }),
    errorCode: 'http_error',
    errorType: 'provider_error',
    retryable: false,
    providerMessage,
    httpStatus: status,
  })
}

// ---------------------------------------------------------------------------
// 参考图：data URL / http(s) URL
// ---------------------------------------------------------------------------

/** 参考图项 → 可上传地址；认字符串与 { url | dataUrl | imageUrl } 两种形态 */
function referenceUrlOf(item: unknown): string | null {
  if (typeof item === 'string') return validReferenceUrl(item)
  const rec = asRecord(item)
  if (!rec) return null
  for (const key of ['dataUrl', 'url', 'imageUrl'] as const) {
    const v = rec[key]
    if (typeof v === 'string' && v.trim()) {
      const url = validReferenceUrl(v)
      if (url) return url
    }
  }
  return null
}

function validReferenceUrl(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      return url.protocol === 'http:' || url.protocol === 'https:' ? value : null
    } catch {
      return null
    }
  }
  const m = /^data:([a-z0-9.+/-]+);base64,/i.exec(value)
  if (m && m[1].toLowerCase().startsWith('image/')) return value
  return null
}

/** 参考图参数 → 地址列表；非数组也认单个值（null = 该项不是合法地址） */
function referenceUrlsOf(raw: unknown): (string | null)[] {
  if (raw === undefined || raw === null) return []
  const refs = Array.isArray(raw) ? raw : [raw]
  return refs.map((item) => referenceUrlOf(item))
}

interface ImageDataUrl {
  mime: string
  body: ArrayBuffer
}

function parseImageDataUrl(raw: string): ImageDataUrl | null {
  const m = /^data:([a-z0-9.+/-]+);base64,([\s\S]*)$/i.exec(raw.trim())
  if (!m) return null
  const mime = m[1].toLowerCase()
  if (!mime.startsWith('image/')) return null
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64')
  if (buf.length === 0) return null
  const body = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
  return { mime, body }
}

function extOfMime(mime: string): string {
  if (mime === 'image/jpeg') return 'jpg'
  if (mime === 'image/svg+xml') return 'svg'
  const sub = mime.split('/')[1] ?? 'png'
  return /^[a-z0-9]+$/i.test(sub) ? sub : 'png'
}

// ---------------------------------------------------------------------------
// 画幅 / 分辨率
// ---------------------------------------------------------------------------

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b)
}

/** 尺寸字符串 → 比例（如 1280x720 → 16:9）；不认识的尺寸返回 null */
function ratioOfSize(size: unknown): string | null {
  if (typeof size !== 'string') return null
  const m = SIZE_RE.exec(size.trim())
  if (!m) return null
  const w = Number(m[1])
  const h = Number(m[2])
  if (!w || !h) return null
  const d = gcd(w, h)
  return `${w / d}:${h / d}`
}

function isSupportedAspect(value: string): boolean {
  return (VYLAI_ASPECT_RATIOS as readonly string[]).includes(value)
}

function isSupportedResolution(value: string): boolean {
  return (VYLAI_RESOLUTIONS as readonly string[]).includes(value)
}

function normalizeResolution(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return isSupportedResolution(value) ? value : DEFAULT_VYLAI_RESOLUTION
}

/**
 * 画幅：优先 aspectRatio；没有时用 size 换一个等价比例（分镜链路只传 size），
 * 都换不到就用协议默认值。
 */
function normalizeAspect(aspectRatio: unknown, size: unknown): string {
  const value = typeof aspectRatio === 'string' ? aspectRatio.trim() : ''
  if (isSupportedAspect(value)) return value
  const fromSize = ratioOfSize(size)
  if (fromSize && isSupportedAspect(fromSize)) return fromSize
  return DEFAULT_VYLAI_ASPECT
}

function mapState(statusRaw: string): ProviderJobState {
  switch (statusRaw) {
    case 'pending':
      return 'pending'
    case 'preparing':
    case 'running':
      return 'running'
    case 'completed':
      return 'succeeded'
    case 'failed':
    case 'canceled':
    case 'cancelled':
      return 'failed'
    default:
      return 'unknown'
  }
}

/** 模板列表里的类型字段（服务商可能用 kind / type / modality / category） */
function templateKindOf(template: Record<string, unknown>): 'image' | 'video' | null {
  for (const key of ['kind', 'type', 'modality', 'category'] as const) {
    const v = template[key]
    if (typeof v !== 'string') continue
    const k = v.trim().toLowerCase()
    if (k === 'image' || k === 'img') return 'image'
    if (k === 'video' || k === 'vid') return 'video'
  }
  return null
}

// ---------------------------------------------------------------------------
// 适配器
// ---------------------------------------------------------------------------

export class VylaiQueueAdapter implements ProviderAdapter {
  readonly providerId: string

  private readonly baseUrl: string
  private readonly modelIds: string[]
  private readonly getApiKey: () => Promise<string | null>
  private readonly authType: AuthType
  private readonly credentialRef: string
  private readonly timeoutMs: number
  private readonly extraHeaders: Record<string, string>
  private readonly fetchImpl: typeof fetch

  constructor(options: VylaiQueueAdapterOptions) {
    const baseUrl = String(options.baseUrl ?? '').trim()
    if (!baseUrl) throw new Error(mainI18n.t('mainProviders.vylai.baseUrlEmpty'))
    this.providerId = String(options.providerId ?? '').trim()
    if (!this.providerId) throw new Error(mainI18n.t('mainProviders.vylai.missingProviderId'))
    this.baseUrl = baseUrl
    this.modelIds = [...new Set(
      (options.models ?? []).map((m) => String(m ?? '').trim()).filter((m) => m.length > 0),
    )]
    this.getApiKey = options.getApiKey
    this.authType = options.authType === 'none' ? 'none' : 'bearer'
    this.credentialRef = options.credentialRef ?? `provider.${this.providerId}.apiKey`
    this.timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    this.extraHeaders = options.extraHeaders ?? {}
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  getProviderInfo(): ProviderInfo {
    const models = this.modelIds.length > 0 ? this.modelIds.join(' / ') : VYLAI_T2I_TEMPLATE
    return {
      providerId: this.providerId,
      name: mainI18n.t('mainProviders.vylai.nameWithModels', { models }),
      protocol: VYLAI_PROTOCOL,
      taskCapability: {
        asyncJob: true,
        query: true,
        cancel: false,
        idempotencyKey: false,
        queryByRequestId: false,
        resultRetentionMs: null,
        costQuery: false,
      },
    }
  }

  /**
   * 每个配置的模型（模板）一条图片能力；没有模型时给 t2i 一条默认能力。
   * 未知模板**不登记能力**（E-10：不按模型名猜、不假装支持）。
   */
  getModelCapabilities(): ModelCapability[] {
    const ids = this.modelIds.length > 0 ? this.modelIds : [VYLAI_T2I_TEMPLATE]
    const out: ModelCapability[] = []
    for (const modelId of ids) {
      const spec = templateSpecOf(modelId)
      if (!spec) continue
      out.push({
        providerId: this.providerId,
        modelId,
        kind: 'image',
        textToImage: spec.textToImage,
        imageToImage: spec.imageToImage,
        textToVideo: false,
        imageToVideo: false,
        multiReference: spec.multiReference,
        firstLastFrame: false,
        localEdit: false,
        inpaint: false,
        aspectRatios: [...VYLAI_ASPECT_RATIOS],
        sizes: [],
        durationsSec: [],
        resolutions: [...VYLAI_RESOLUTIONS],
        candidateCount: 1,
        audio: false,
        costEstimate: false,
      })
    }
    return out
  }

  /** 能力不足 → 明确 unsupported，禁止悄悄丢弃参数 */
  validateRequest(req: JobRequest): ValidationResult {
    if (req.providerId !== this.providerId) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.vylai.providerMismatch', {
          providerId: this.providerId,
          received: req.providerId,
        }),
      }
    }
    if (req.kind !== 'image') {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.vylai.kindMismatch', { kind: req.kind }),
      }
    }
    // E-10：未知模板的能力未知，不允许「看起来能跑」就提交 —— 明确拒绝
    const spec = templateSpecOf(req.modelId)
    if (!spec) {
      return { ok: false, code: 'unsupported', message: unknownTemplateMessage(req.modelId) }
    }
    const caps = this.getModelCapabilities()
    const cap = caps.find((c) => c.modelId === req.modelId)
    if (!cap) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.vylai.modelNotRegistered', {
          providerId: this.providerId,
          modelId: req.modelId,
          registered: caps.map((c) => c.modelId).join('/')
            || mainI18n.t('mainProviders.fallback.none'),
        }),
      }
    }

    const r = req.request
    const prompt = typeof r.prompt === 'string' ? r.prompt.trim() : ''
    if (!prompt) {
      return {
        ok: false,
        code: 'missingPrompt',
        message: mainI18n.t('mainProviders.vylai.promptRequired'),
      }
    }

    // 协议一次只出一张
    const n = r.n
    if (n !== undefined && n !== null && n !== '') {
      const count = Number(n)
      if (!Number.isInteger(count) || count !== 1) {
        return {
          ok: false,
          code: 'badCount',
          message: mainI18n.t('mainProviders.vylai.badCount', {
            modelId: req.modelId,
            n: String(n),
          }),
        }
      }
    }

    // 分辨率 / 画幅：不合法就明确报错，不悄悄换成默认值
    const resolution = r.resolution
    if (resolution !== undefined && resolution !== null && String(resolution).trim() !== '') {
      const value = String(resolution).trim().toLowerCase()
      if (!isSupportedResolution(value)) {
        return {
          ok: false,
          code: 'unsupported',
          message: mainI18n.t('mainProviders.vylai.badResolution', {
            resolution: String(resolution),
            supported: VYLAI_RESOLUTIONS.join(' / '),
          }),
        }
      }
    }
    const aspect = r.aspectRatio
    if (aspect !== undefined && aspect !== null && String(aspect).trim() !== '') {
      const value = String(aspect).trim()
      if (!RATIO_RE.test(value) || !isSupportedAspect(value)) {
        return {
          ok: false,
          code: 'unsupported',
          message: mainI18n.t('mainProviders.vylai.badAspect', {
            aspect: String(aspect),
            supported: VYLAI_ASPECT_RATIOS.join(' / '),
          }),
        }
      }
    }

    // 局部优化：协议没有 inpaint / 遮罩，明确拒绝
    if (r.inpaint === true
      || typeof r.maskPngBase64 === 'string'
      || typeof r.imageBase64 === 'string') {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.vylai.inpaintUnsupported'),
      }
    }
    if (r.image || r.initImage || r.sourceImage) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.vylai.referenceImagesRequired'),
      }
    }

    const rawRefs = r.referenceImages
    const refUrls = referenceUrlsOf(rawRefs)
    const badIndex = refUrls.findIndex((url) => url === null)
    if (badIndex >= 0) {
      return {
        ok: false,
        code: 'badReference',
        message: mainI18n.t('mainProviders.vylai.badReferenceUrl', {
          index: badIndex + 1,
        }),
      }
    }

    if (spec.imageToImage) {
      if (refUrls.length === 0) {
        return {
          ok: false,
          code: 'missingReference',
          message: mainI18n.t('mainProviders.vylai.missingReference', {
            modelId: req.modelId,
          }),
        }
      }
    } else if (refUrls.length > 0) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviders.vylai.t2iNoReference', {
          modelId: req.modelId,
          template: VYLAI_I2I_TEMPLATE,
        }),
      }
    }

    return { ok: true }
  }

  async submitJob(req: JobRequest): Promise<SubmitResult> {
    const v = this.validateRequest(req)
    if (!v.ok) {
      throw new ProviderError({
        message: v.message,
        errorCode: v.code,
        errorType: 'unsupported',
        retryable: false,
      })
    }

    const key = await this.requireKey()
    const r = req.request
    const prompt = String(r.prompt).trim()
    const resolution = normalizeResolution(r.resolution)
    const aspect = normalizeAspect(r.aspectRatio, r.size)

    const refUrls = referenceUrlsOf(r.referenceImages)
      .filter((url): url is string => url !== null)
    const imagePaths = await this.uploadReferences(refUrls, key)

    const body: Record<string, unknown> = {
      template_key: req.modelId,
      extra_data: { text: prompt },
      config_values: { resolution, aspect },
      priority: 0,
    }
    if (imagePaths.length > 0) body.image_path = imagePaths

    let res: Response
    let text: string
    try {
      res = await this.fetchImpl(this.url('openapi/tasks/create'), {
        method: 'POST',
        headers: this.headers(key, true),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      text = await res.text()
    } catch (e) {
      const timeout = isTimeoutError(e)
      return {
        accepted: 'unknown',
        providerJobId: null,
        note: timeout
          ? mainI18n.t('mainProviders.vylai.submitTimeout', { ms: this.timeoutMs })
          : mainI18n.t('mainProviders.vylai.submitNetwork', { error: errorMessageOf(e) }),
      }
    }

    if (!res.ok) throw vylaiHttpError(res.status, text)

    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch {
      // 2xx 但不是 JSON：可能已受理，不能谎报 rejected
      return {
        accepted: 'unknown',
        providerJobId: null,
        note: mainI18n.t('mainProviders.vylai.submitInvalidJson', {
          text: text.slice(0, 200),
        }),
      }
    }

    const code = Number(asRecord(parsed)?.code)
    if (!Number.isFinite(code) || code !== 200) {
      const detail = messageOfBody(parsed, text)
      const codeText = Number.isFinite(code)
        ? code
        : mainI18n.t('mainProviders.fallback.unknown')
      const suffix = detail
        ? mainI18n.t('mainProviders.format.colonDetail', { detail })
        : ''
      throw new ProviderError({
        message: mainI18n.t('mainProviders.vylai.rejectCreate', { code: codeText, suffix }),
        errorCode: 'provider_error',
        errorType: 'provider_error',
        retryable: false,
        providerMessage: detail || null,
        httpStatus: res.status,
      })
    }

    const data = asRecord(asRecord(parsed)?.data) ?? {}
    const taskId = typeof data.task_id === 'string' ? data.task_id.trim() : ''
    const promptId = typeof data.prompt_id === 'string' ? data.prompt_id.trim() : ''
    if (!promptId) {
      throw new ProviderError({
        message: mainI18n.t('mainProviders.vylai.missingPromptId'),
        errorCode: 'empty_result',
        errorType: 'provider_error',
        httpStatus: res.status,
      })
    }

    return {
      accepted: 'accepted',
      providerJobId: promptId,
      note: mainI18n.t('mainProviders.vylai.accepted', {
        taskId: taskId || mainI18n.t('mainProviders.fallback.notReturned'),
        promptId,
      }),
      raw: { task_id: taskId, prompt_id: promptId },
    }
  }

  async queryJob(providerJobId: string): Promise<QueryResult> {
    const id = String(providerJobId ?? '').trim()
    if (!id) {
      throw new ProviderError({
        message: mainI18n.t('mainProviders.vylai.queryNeedsId'),
        errorCode: 'bad_request',
        errorType: 'provider_error',
        retryable: false,
      })
    }
    const key = await this.requireKey()
    const parsed = await this.requestJson('GET', `openapi/results/${encodeURIComponent(id)}`, undefined, key)
    const data = asRecord(asRecord(parsed)?.data) ?? {}
    const statusRaw = typeof data.status === 'string' ? data.status.trim().toLowerCase() : ''
    const state = mapState(statusRaw)

    if (state === 'failed') {
      const canceled = statusRaw === 'canceled' || statusRaw === 'cancelled'
      const displayError = typeof data.display_error_message === 'string'
        ? data.display_error_message.trim()
        : ''
      const message = displayError || (canceled
        ? mainI18n.t('mainProviders.vylai.taskCanceled', { id })
        : mainI18n.t('mainProviders.vylai.taskFailedNoReason', { id }))
      return {
        state,
        providerJobId: id,
        error: new ProviderError({
          message,
          errorCode: canceled ? 'cancelled' : 'generation_failed',
          errorType: canceled ? 'cancelled' : 'generation_failed',
          retryable: false,
          providerMessage: displayError || null,
        }),
        raw: parsed,
      }
    }

    if (state === 'unknown') {
      return {
        state,
        providerJobId: id,
        error: new ProviderError({
          message: mainI18n.t('mainProviders.vylai.unknownState', {
            status: statusRaw || mainI18n.t('mainProviders.fallback.empty'),
          }),
          errorCode: 'unknown_state',
          errorType: 'unknown_state',
          retryable: false,
        }),
        raw: parsed,
      }
    }

    const taskId = typeof data.task_id === 'string' ? data.task_id.trim() : ''
    return {
      state,
      providerJobId: id,
      ...(taskId ? { raw: { task_id: taskId, prompt_id: id, status: statusRaw } } : { raw: parsed }),
    }
  }

  async fetchResult(providerJobId: string): Promise<FetchResult[]> {
    const id = String(providerJobId ?? '').trim()
    if (!id) {
      throw new ProviderError({
        message: mainI18n.t('mainProviders.vylai.fetchNeedsId'),
        errorCode: 'bad_request',
        errorType: 'provider_error',
        retryable: false,
      })
    }
    const key = await this.requireKey()
    const parsed = await this.requestJson('GET', `openapi/results/${encodeURIComponent(id)}`, undefined, key)
    const data = asRecord(asRecord(parsed)?.data) ?? {}
    const statusRaw = typeof data.status === 'string' ? data.status.trim().toLowerCase() : ''
    const url = typeof data.result_oss_url === 'string' ? data.result_oss_url.trim() : ''
    if (!url) {
      throw new ProviderError({
        message: statusRaw === 'completed'
          ? mainI18n.t('mainProviders.vylai.completedNoUrl')
          : mainI18n.t('mainProviders.vylai.notReady', {
            status: statusRaw || mainI18n.t('mainProviders.fallback.unknown'),
          }),
        errorCode: statusRaw === 'completed' ? 'empty_result' : 'result_not_ready',
        errorType: statusRaw === 'completed' ? 'generation_failed' : 'provider_error',
        retryable: false,
      })
    }
    const taskId = typeof data.task_id === 'string' ? data.task_id.trim() : ''
    return [{
      mediaType: 'image',
      url,
      meta: {
        prompt_id: id,
        ...(taskId ? { task_id: taskId } : {}),
        ...(statusRaw ? { status: statusRaw } : {}),
      },
    }]
  }

  async cancelJob(_providerJobId: string): Promise<CancelResult> {
    return {
      cancelled: false,
      note: mainI18n.t('mainProviders.vylai.cancelUnsupported'),
    }
  }

  /** GET /openapi/workflows：要求合法 JSON 且 code=200；401 直接判认证失败 */
  async testConnection(): Promise<ConnectionResult> {
    const started = Date.now()
    let key: string | null = null
    try {
      key = await this.getApiKey()
    } catch (e) {
      return {
        ok: false,
        message: mainI18n.t('mainProviders.common.credentialReadFailed', {
          error: errorMessageOf(e),
        }),
        latencyMs: Date.now() - started,
      }
    }
    if (!key && this.authType !== 'none') {
      return {
        ok: false,
        message: mainI18n.t('mainProviders.vylai.testMissingApiKey', {
          ref: this.credentialRef,
        }),
        latencyMs: 0,
      }
    }

    const limit = Math.min(this.timeoutMs, 30_000)
    let res: Response
    let text: string
    try {
      res = await this.fetchImpl(this.url('openapi/workflows'), {
        method: 'GET',
        headers: this.headers(key, false),
        signal: AbortSignal.timeout(limit),
      })
      text = await res.text()
    } catch (e) {
      return {
        ok: false,
        message: isTimeoutError(e)
          ? mainI18n.t('mainProviders.common.connectionTimeout', { ms: limit })
          : mainI18n.t('mainProviders.common.connectionFailed', { error: errorMessageOf(e) }),
        latencyMs: Date.now() - started,
      }
    }

    const latencyMs = Date.now() - started
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        message: mainI18n.t('mainProviders.vylai.authFailed', { status: res.status }),
        latencyMs,
      }
    }
    if (!res.ok) {
      const detail = providerMessageOf(text)
      const suffix = detail
        ? mainI18n.t('mainProviders.format.colonDetail', { detail })
        : ''
      return {
        ok: false,
        message: mainI18n.t('mainProviders.common.http', { status: res.status, suffix }),
        latencyMs,
      }
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch {
      return {
        ok: false,
        message: mainI18n.t('mainProviders.vylai.notJson'),
        latencyMs,
      }
    }
    const root = asRecord(parsed) ?? {}
    const code = Number(root.code)
    // 实测 /openapi/workflows 可能直接返回 { models: [...] }（没有 code 包装）
    const looksLikeWorkflows = Array.isArray(root.models)
      || Array.isArray(asRecord(root.data)?.models)
    if (looksLikeWorkflows) {
      return {
        ok: true,
        message: mainI18n.t('mainProviders.vylai.workflowsReadable', { status: res.status }),
        latencyMs,
      }
    }
    if (!Number.isFinite(code) || code !== 200) {
      const detail = messageOfBody(parsed, text)
      const codeText = Number.isFinite(code)
        ? code
        : mainI18n.t('mainProviders.fallback.unknown')
      const suffix = detail
        ? mainI18n.t('mainProviders.format.colonDetail', { detail })
        : ''
      return {
        ok: false,
        message: mainI18n.t('mainProviders.vylai.unexpectedCode', {
          code: codeText,
          suffix,
        }),
        latencyMs,
      }
    }
    return {
      ok: true,
      message: mainI18n.t('mainProviders.vylai.code200', { status: res.status }),
      latencyMs,
    }
  }

  /** GET /openapi/workflows → models[].templates[]，只返回 kind=image 的模板 */
  async listModels(): Promise<RemoteModelInfo[]> {
    const key = await this.requireKey()
    const parsed = await this.requestJson('GET', 'openapi/workflows', undefined, key)
    const root = asRecord(parsed) ?? {}
    const data = asRecord(root.data)
    const code = Number(root.code)
    const modelsRaw = Array.isArray(data?.models)
      ? data.models
      : (Array.isArray(root.models) ? root.models : [])
    const hasModelsShape = Array.isArray(data?.models) || Array.isArray(root.models)
    // 实测可能没有 code 包装，只有 { models: [...] }，此时以结构为准
    if (!hasModelsShape && (!Number.isFinite(code) || code !== 200)) {
      throw new ProviderError({
        message: mainI18n.t('mainProviders.vylai.listModelsFailed', {
          code: Number.isFinite(code)
            ? code
            : mainI18n.t('mainProviders.fallback.unknown'),
        }),
        errorCode: 'model_list_failed',
        errorType: 'provider_error',
        retryable: false,
      })
    }

    const out: RemoteModelInfo[] = []
    const seen = new Set<string>()
    for (const model of modelsRaw) {
      const templates = asRecord(model)?.templates
      if (!Array.isArray(templates)) continue
      for (const template of templates) {
        const t = asRecord(template)
        if (!t) continue
        const keyOfTemplate = typeof t.key === 'string' ? t.key.trim() : ''
        if (!keyOfTemplate || seen.has(keyOfTemplate)) continue
        const kind = templateKindOf(t)
        // 模板元数据可能没有 kind；图/视频由用户在设置里选，不猜类型，
        // 但只排除明确的视频模板，kind=null 的仍返回供人工选择。
          if (kind === 'video') continue
          seen.add(keyOfTemplate)
          const name = typeof t.name === 'string' && t.name.trim()
            ? t.name.trim()
            : keyOfTemplate
          const metadata = parseProviderModelMetadata(t)
          out.push({
            modelId: keyOfTemplate,
            displayName: name,
            kind: kind ?? metadata.kind,
            ...(metadata.capabilities ? { capabilities: metadata.capabilities } : {}),
          })
      }
    }
    return out
  }

  // ------------------------------------------------------------------ 内部

  private url(path: string): string {
    return joinUrl(this.baseUrl, path)
  }

  private headers(key: string | null, json: boolean): Record<string, string> {
    const out: Record<string, string> = {
      accept: 'application/json',
      ...this.extraHeaders,
    }
    if (json) out['content-type'] = 'application/json'
    if (key) out['x-auth-token'] = key
    return out
  }

  private async requireKey(): Promise<string | null> {
    const key = await this.getApiKey()
    if (!key && this.authType !== 'none') {
      throw new ProviderError({
        message: mainI18n.t('mainProviders.common.missingApiKeyWithRef', {
          ref: this.credentialRef,
        }),
        errorCode: 'missing_api_key',
        errorType: 'auth',
        retryable: false,
      })
    }
    return key
  }

  /** 发一个 JSON 请求；非 2xx / 非 JSON 一律抛 ProviderError，不假装成功 */
  private async requestJson(
    method: 'GET' | 'POST',
    path: string,
    body: unknown,
    key: string | null,
  ): Promise<unknown> {
    let res: Response
    let text: string
    try {
      res = await this.fetchImpl(this.url(path), {
        method,
        headers: this.headers(key, body !== undefined),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      text = await res.text()
    } catch (e) {
      throw new ProviderError({
        message: isTimeoutError(e)
          ? mainI18n.t('mainProviders.vylai.requestTimeout', { ms: this.timeoutMs })
          : mainI18n.t('mainProviders.vylai.requestFailed', { error: errorMessageOf(e) }),
        errorCode: isTimeoutError(e) ? 'timeout' : 'network',
        errorType: isTimeoutError(e) ? 'timeout' : 'network',
        retryable: true,
      })
    }
    if (!res.ok) throw vylaiHttpError(res.status, text)
    try {
      return JSON.parse(text) as unknown
    } catch {
      throw new ProviderError({
        message: mainI18n.t('mainProviders.vylai.badJson', {
          text: text.slice(0, 200),
        }),
        errorCode: 'bad_response',
        errorType: 'provider_error',
        retryable: false,
        httpStatus: res.status,
      })
    }
  }

  /** data URL 参考图 → presign + PUT → path；http(s) 直接用 */
  private async uploadReferences(urls: string[], key: string | null): Promise<string[]> {
    const out: string[] = []
    for (let i = 0; i < urls.length; i += 1) {
      const raw = urls[i]!
      if (/^https?:\/\//i.test(raw)) {
        out.push(raw)
        continue
      }
      const parsed = parseImageDataUrl(raw)
      if (!parsed) {
        throw new ProviderError({
          message: mainI18n.t('mainProviders.vylai.referenceDecodeFailed', {
            index: i + 1,
          }),
          errorCode: 'badReference',
          errorType: 'unsupported',
          retryable: false,
        })
      }
      const filename = `reference-${i + 1}.${extOfMime(parsed.mime)}`
      const signed = await this.requestJson('POST', 'openapi/upload/presign', {
        filename,
        content_type: parsed.mime,
      }, key)
      const signedCode = Number(asRecord(signed)?.code)
      if (!Number.isFinite(signedCode) || signedCode !== 200) {
        throw new ProviderError({
          message: mainI18n.t('mainProviders.vylai.presignFailed', {
            code: Number.isFinite(signedCode)
              ? signedCode
              : mainI18n.t('mainProviders.fallback.unknown'),
          }),
          errorCode: 'upload_failed',
          errorType: 'provider_error',
          retryable: false,
        })
      }
      const signedData = asRecord(asRecord(signed)?.data) ?? {}
      const uploadUrl = typeof signedData.upload_url === 'string' ? signedData.upload_url.trim() : ''
      const path = typeof signedData.path === 'string' ? signedData.path.trim() : ''
      if (!uploadUrl || !path) {
        throw new ProviderError({
          message: mainI18n.t('mainProviders.vylai.presignMissingFields'),
          errorCode: 'upload_failed',
          errorType: 'provider_error',
          retryable: false,
        })
      }

      let put: Response
      try {
        // 预签名 URL 自带授权，**不带 X-Auth-Token**
        put = await this.fetchImpl(uploadUrl, {
          method: 'PUT',
          headers: { 'content-type': parsed.mime },
          body: parsed.body,
          signal: AbortSignal.timeout(this.timeoutMs),
        })
      } catch (e) {
        throw new ProviderError({
          message: isTimeoutError(e)
            ? mainI18n.t('mainProviders.vylai.uploadTimeout', { ms: this.timeoutMs })
            : mainI18n.t('mainProviders.vylai.uploadFailed', { error: errorMessageOf(e) }),
          errorCode: 'upload_failed',
          errorType: isTimeoutError(e) ? 'timeout' : 'network',
          retryable: true,
        })
      }
      if (!put.ok) {
        const putText = await put.text().catch(() => '')
        const detail = providerMessageOf(putText)
        const suffix = detail
          ? mainI18n.t('mainProviders.format.colonDetail', { detail })
          : ''
        throw new ProviderError({
          message: mainI18n.t('mainProviders.vylai.uploadRejected', {
            status: put.status,
            suffix,
          }),
          errorCode: 'upload_failed',
          errorType: put.status >= 500 ? 'provider_error' : 'bad_request',
          retryable: put.status >= 500 || put.status === 429,
          httpStatus: put.status,
        })
      }
      out.push(path)
    }
    return out
  }
}
