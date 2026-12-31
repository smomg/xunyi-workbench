/**
 * OpenAI 兼容「文生图」适配器 —— `POST /images/generations`。
 *
 * 能力（按适配器声明登记，不是风险预案）：
 *   文生图 true；图生图 / 多参考图由模型能力 multiReference 决定
 *   （火山方舟 Seedream 在同一个 /images/generations 上用 image 字段接收参考图）
 *   参数：size；n 固定 1（张数由任务层拆成多条任务，适配器不拆请求）
 *   任务能力：同步返回（async=false）、query=false、cancel=false、idempotency=false
 *
 * 同步的意思：提交响应里直接带回 data[]（url 或 b64_json），没有远端任务号。
 * worker 会把这些 `immediate` 结果直接入库并置 completed，跳过 generate/fetch。
 *
 * 失败语义（9.6）：
 *   HTTP 401/403 → auth；429 → rate_limit；5xx → provider_error
 *   超时 / 网络中断 → accepted='unknown'（**不抛普通失败**，因为不确定对方收没收到）
 *   缺 API Key → auth
 */

import {
  type CancelResult,
  type ConnectionResult,
  type FetchResult,
  type GeneratedResult,
  type JobRequest,
  type ModelCapability,
  type ProviderAdapter,
  ProviderError,
  type ProviderInfo,
  type QueryResult,
  type RemoteModelInfo,
  type SubmitResult,
  type ValidationResult,
  unsupported,
} from './types.ts'
import { readFileSync } from 'node:fs'
import { extname, isAbsolute, join, resolve } from 'node:path'
import {
  DEFAULT_IMAGE_SIZE,
  OPENAI_IMAGE_API_KEY_REF,
  OPENAI_IMAGE_PROVIDER_ID,
  type OpenAIImageConfig,
} from './config.ts'
import {
  CONTENT_REJECTED_MESSAGE,
  INSUFFICIENT_BALANCE_MESSAGE,
  looksLikeContentRejected,
  looksLikeInsufficientBalance,
} from './error-classify.ts'

/** OpenAI 官方图片尺寸；配置里的 imageSize 会并入这个清单 */
export const KNOWN_IMAGE_SIZES = ['1024x1024', '1024x1792', '1792x1024'] as const

/**
 * 兼容导出：旧代码可能读它当「单任务最多几张」的提示。
 * 张数已改由任务层拆分（一张一个 n=1 任务），适配器不再接受 n>1。
 */
export const DEFAULT_MAX_CANDIDATES = 1

const SIZE_RE = /^\d{2,5}x\d{2,5}$/

/**
 * 常见画幅。尺寸与比例不是严格的一一对应（如豆包 1424x800 ≈ 16:9，
 * 但按最大公约数约分得到 89:50），所以「同比例」按数值近似判定。
 * 阈值 0.005：1424x800 认作 16:9，1024x1792 仍按 4:7，不会被误认成 9:16。
 */
const COMMON_ASPECT_RATIOS = [
  '1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16', '21:9', '9:21',
  '5:4', '4:5', '7:4', '4:7', '2:1', '1:2',
] as const

const ASPECT_TOLERANCE = 0.005

export interface OpenAIImageAdapterOptions {
  config: OpenAIImageConfig
  /** 密钥解析器 —— 生产走 SecretStore，测试可注入假值 */
  getApiKey: () => Promise<string | null>
  fetchImpl?: typeof fetch
  /** 提交超时，默认 120s */
  timeoutMs?: number
  /** 覆盖支持的尺寸清单（默认取 KNOWN_IMAGE_SIZES + 配置里的 imageSize） */
  supportedSizes?: string[]
  /** 多服务商：适配器实例对应的 providerId（默认 openai-image） */
  providerId?: string
  /**
   * 是否支持图像参考（图生图）。火山方舟 Seedream 在同一个
   * `/images/generations` 上用 `image` 字段接收参考图；只有能力登记
   * multiReference=true 的模型才打开，避免把参考图发给纯文生图服务。
   */
  supportsReferenceImages?: boolean
  /** 是否发送 response_format（方舟不登记该字段；默认 true 兼容 OpenAI） */
  includeResponseFormat?: boolean
}

function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '')
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b)
}

function ratioValue(w: number, h: number): number {
  return w / h
}

/** 宽高比 → 规范比例标签：贴近常见比例就用常见标签，否则约分 */
function canonRatioOfValue(w: number, h: number): string {
  const value = ratioValue(w, h)
  let best: string | null = null
  let bestDiff = Number.POSITIVE_INFINITY
  for (const ratio of COMMON_ASPECT_RATIOS) {
    const [rwText, rhText] = ratio.split(':')
    const diff = Math.abs(value - ratioValue(Number(rwText), Number(rhText)))
    if (diff <= ASPECT_TOLERANCE && diff < bestDiff) {
      best = ratio
      bestDiff = diff
    }
  }
  if (best) return best
  const d = gcd(w, h)
  return `${w / d}:${h / d}`
}

/** 尺寸 → 规范比例（如 1424x800 → 16:9、1024x1792 → 4:7） */
function ratioOf(size: string): string | null {
  const m = /^(\d+)x(\d+)$/.exec(size)
  if (!m) return null
  const w = Number(m[1])
  const h = Number(m[2])
  if (!w || !h) return null
  return canonRatioOfValue(w, h)
}

/** 请求里的比例文本 → 规范比例；格式不对返回 null（不猜） */
function canonicalRatio(raw: string): string | null {
  const m = /^\s*(\d{1,5})\s*:\s*(\d{1,5})\s*$/.exec(raw)
  if (!m) return null
  const w = Number(m[1])
  const h = Number(m[2])
  if (!w || !h) return null
  return canonRatioOfValue(w, h)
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

/** 从响应体里尽量抽出一句能给人看的服务商错误 */
function providerMessageOf(text: string): string {
  const raw = text.trim()
  if (!raw) return ''
  try {
    const j = JSON.parse(raw) as {
      error?: string | { message?: string }
      message?: string
    }
    if (typeof j.error === 'string') return j.error
    if (j.error && typeof j.error.message === 'string') return j.error.message
    if (typeof j.message === 'string') return j.message
  } catch {
    // 不是 JSON：原样截断
  }
  return raw.slice(0, 300)
}

/** 按 HTTP 状态映射统一错误（9.6） */
function httpError(status: number, text: string): ProviderError {
  const providerMessage = providerMessageOf(text) || null
  const suffix = providerMessage ? `：${providerMessage}` : ''

  // 余额不足（表 3 INSUFFICIENT_BALANCE）：402 或响应体提到余额 / 配额。
  // 文案固定（任务书原文），服务商原文只放 providerMessage，不拼进用户提示。
  if (looksLikeInsufficientBalance(status, text)) {
    return new ProviderError({
      message: INSUFFICIENT_BALANCE_MESSAGE,
      errorCode: 'insufficient_balance',
      errorType: 'insufficient_balance',
      retryable: false,
      providerMessage,
      httpStatus: status,
    })
  }

  // 内容审核拒绝（表 3 CONTENT_REJECTED）：必须有明确 signal 才算
  if (looksLikeContentRejected(status, text)) {
    return new ProviderError({
      message: `${CONTENT_REJECTED_MESSAGE}（HTTP ${status}）${suffix}`,
      errorCode: 'content_rejected',
      errorType: 'content_rejected',
      retryable: false,
      providerMessage,
      httpStatus: status,
    })
  }

  if (status === 401 || status === 403) {
    return new ProviderError({
      message: `服务商拒绝认证（HTTP ${status}）${suffix}`,
      errorCode: 'auth',
      errorType: 'auth',
      retryable: false,
      providerMessage,
      httpStatus: status,
    })
  }
  if (status === 429) {
    return new ProviderError({
      message: `服务商限流（HTTP 429）${suffix}`,
      errorCode: 'rate_limit',
      errorType: 'rate_limit',
      retryable: true,
      providerMessage,
      httpStatus: status,
    })
  }
  if (status >= 500) {
    return new ProviderError({
      message: `服务商内部错误（HTTP ${status}）${suffix}`,
      errorCode: 'provider_error',
      errorType: 'provider_error',
      retryable: true,
      providerMessage,
      httpStatus: status,
    })
  }
  if (status === 400 || status === 422) {
    return new ProviderError({
      message: `请求被服务商拒绝（HTTP ${status}）${suffix}`,
      errorCode: 'bad_request',
      errorType: 'bad_request',
      retryable: false,
      providerMessage,
      httpStatus: status,
    })
  }
  return new ProviderError({
    message: `服务商返回 HTTP ${status}${suffix}`,
    errorCode: 'http_error',
    errorType: 'provider_error',
    retryable: false,
    providerMessage,
    httpStatus: status,
  })
}

function mimeOf(item: { url?: unknown; mimeType?: unknown }): string {
  if (typeof item.mimeType === 'string' && item.mimeType) return item.mimeType
  const url = typeof item.url === 'string' ? item.url : ''
  const dataMime = /^data:(image\/[^;,]+)/i.exec(url)
  if (dataMime) return dataMime[1].toLowerCase()
  const path = (() => {
    try {
      return new URL(url).pathname.toLowerCase()
    } catch {
      return url.toLowerCase()
    }
  })()
  if (path.endsWith('.jpg') || path.endsWith('.jpeg')) return 'image/jpeg'
  if (path.endsWith('.webp')) return 'image/webp'
  if (path.endsWith('.gif')) return 'image/gif'
  return 'image/png'
}

/** data[] 的一项 → 统一结果；形状不认识 → null（不静默编造 url） */
function toGenerated(item: unknown): GeneratedResult | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null
  const o = item as Record<string, unknown>
  if (typeof o.url === 'string' && o.url.trim()) {
    const url = o.url.trim()
    return { mediaType: 'image', resultUrl: url, mimeType: mimeOf({ url }) }
  }
  if (typeof o.b64_json === 'string' && o.b64_json.trim()) {
    const b64 = o.b64_json.trim()
    // 有的网关给 data URL，有的只给 base64 —— 两种都认
    const resultUrl = b64.startsWith('data:') ? b64 : `data:image/png;base64,${b64}`
    return {
      mediaType: 'image',
      resultUrl,
      mimeType: mimeOf({ url: resultUrl }),
      meta: { b64: true },
    }
  }
  return null
}

/** 允许传 data URL 或裸 base64；统一成裸 base64（适配器只做协议转换） */
function stripDataUrlBase64(raw: string): string {
  const v = String(raw ?? '').trim()
  const m = /^data:[^;,]+;base64,(.*)$/s.exec(v)
  return (m ? m[1] : v).replace(/\s+/g, '')
}

/**
 * 任务快照里的参考图（version / 素材库）只存了 relPath，没有字节。
 * 适配器在提交时从工程根读取，转成 data URL；不把大段 base64 写进任务表。
 */
function referenceImageDataUrls(root: string | undefined, refs: unknown): string[] {
  if (!Array.isArray(refs) || refs.length === 0) return []
  if (!root) throw new ProviderError({
    message: '参考图需要工程根目录才能读取本地文件',
    errorCode: 'missing_project_root',
    errorType: 'unsupported',
    retryable: false,
  })
  const mimeOf = (p: string): string => {
    const ext = extname(p).toLowerCase()
    if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
    if (ext === '.webp') return 'image/webp'
    if (ext === '.gif') return 'image/gif'
    return 'image/png'
  }
  return refs.map((raw, index) => {
    const ref = (raw && typeof raw === 'object') ? raw as Record<string, unknown> : {}
    const direct = typeof ref.dataUrl === 'string' ? ref.dataUrl.trim() : ''
    if (direct) return direct
    const rel = String(ref.relPath ?? '').replace(/\\/g, '/').trim()
    if (!rel) throw new ProviderError({
      message: `第 ${index + 1} 张参考图缺少 relPath`,
      errorCode: 'missing_reference_path',
      errorType: 'unsupported',
      retryable: false,
    })
    const abs = isAbsolute(rel) ? resolve(rel) : join(root, ...rel.split('/'))
    let bytes: Buffer
    try {
      bytes = readFileSync(abs)
    } catch {
      throw new ProviderError({
        message: `参考图读不到：${rel}`,
        errorCode: 'reference_unreadable',
        errorType: 'unsupported',
        retryable: false,
      })
    }
    return `data:${mimeOf(abs)};base64,${bytes.toString('base64')}`
  })
}

export class OpenAIImageAdapter implements ProviderAdapter {
  readonly providerId: string

  private readonly config: OpenAIImageConfig
  private readonly getApiKey: () => Promise<string | null>
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number
  private readonly declaredSizes: string[]
  /** 由声明尺寸推导出的规范比例（如 1424x800 → 16:9），用于校验与界面展示 */
  private readonly declaredRatios: string[]
  /** 服务商显式声明支持局部优化（/images/edits）；默认 false */
  private readonly supportsInpaint: boolean
  /** 是否支持参考图（火山方舟 Seedream 的 image 字段） */
  private readonly supportsReferenceImages: boolean
  private readonly includeResponseFormat: boolean

  constructor(options: OpenAIImageAdapterOptions) {
    this.config = options.config
    this.providerId = options.providerId ?? this.config.providerId ?? OPENAI_IMAGE_PROVIDER_ID
    this.getApiKey = options.getApiKey
    this.fetchImpl = options.fetchImpl ?? fetch
    this.timeoutMs = Math.max(1, options.timeoutMs ?? this.config.timeoutMs ?? 120_000)

    const declared = options.supportedSizes ?? [...KNOWN_IMAGE_SIZES]
    const withConfig = [this.config.imageSize ?? DEFAULT_IMAGE_SIZE, ...declared]
    this.declaredSizes = [...new Set(withConfig.filter((s) => SIZE_RE.test(s)))]
    this.declaredRatios = [...new Set(
      this.declaredSizes.map((s) => ratioOf(s)).filter((r): r is string => r !== null),
    )]
    this.supportsInpaint = this.config.supportsInpaint === true
    this.supportsReferenceImages = options.supportsReferenceImages === true
    this.includeResponseFormat = options.includeResponseFormat !== false
  }

  /** 请求比例 → 声明尺寸里同比例的第一个尺寸；找不到返回 null（明确不支持，不静默用默认） */
  private sizeForAspectRatio(rawAspect: string): string | null {
    const ratio = canonicalRatio(rawAspect)
    if (!ratio) return null
    return this.declaredSizes.find((s) => ratioOf(s) === ratio) ?? null
  }

  getProviderInfo(): ProviderInfo {
    return {
      providerId: this.providerId,
      name: `OpenAI 兼容图片（${this.config.model}）`,
      protocol: 'openai-images',
      taskCapability: {
        asyncJob: false,
        query: false,
        cancel: false,
        idempotencyKey: false,
        queryByRequestId: false,
        resultRetentionMs: null,
        costQuery: false,
      },
    }
  }

  getModelCapabilities(): ModelCapability[] {
    return [
      {
        providerId: this.providerId,
        modelId: this.config.model,
        kind: 'image',
        textToImage: true,
        imageToImage: this.supportsReferenceImages,
        textToVideo: false,
        imageToVideo: false,
        multiReference: this.supportsReferenceImages,
        firstLastFrame: false,
        localEdit: this.supportsInpaint,
        inpaint: this.supportsInpaint,
        ...(this.supportsReferenceImages ? { maxReferenceImages: 10 } : {}),
        ...(this.supportsInpaint ? { maskFormat: 'png' } : {}),
        aspectRatios: [...this.declaredRatios],
        sizes: this.declaredSizes,
        durationsSec: [],
        resolutions: [],
        // 已废弃字段：张数由工具层拆单，不声明为模型能力
        candidateCount: 1,
        supportsNativeN: false,
        audio: false,
        costEstimate: false,
      },
    ]
  }

  /** 能力不足 → 明确 unsupported，禁止悄悄丢弃参数 */
  validateRequest(req: JobRequest): ValidationResult {
    if (req.providerId !== this.providerId) {
      return {
        ok: false,
        code: 'unsupported',
        message: `OpenAIImageAdapter 只接 provider=${this.providerId}，收到 ${req.providerId}`,
      }
    }
    if (req.kind !== 'image') {
      return {
        ok: false,
        code: 'unsupported',
        message: `这是文生图适配器，接不了 ${req.kind} 任务`,
      }
    }
    if (req.modelId !== this.config.model) {
      return {
        ok: false,
        code: 'unsupported',
        message: `只配置了模型 ${this.config.model}，收到 ${req.modelId}`,
      }
    }

    const r = req.request
    const prompt = typeof r.prompt === 'string' ? r.prompt.trim() : ''
    if (!prompt) {
      return { ok: false, code: 'missingPrompt', message: '文生图需要非空 prompt' }
    }

    // 显式 size 优先；只有没给 size 时才用 aspectRatio 找同比例的尺寸
    const explicitSize = r.size !== undefined && r.size !== null && String(r.size).trim() !== ''
    if (explicitSize) {
      const s = String(r.size).trim()
      if (!SIZE_RE.test(s)) {
        return {
          ok: false,
          code: 'unsupported',
          message: `尺寸格式不对：${s}（应为「宽x高」，如 ${DEFAULT_IMAGE_SIZE}）`,
        }
      }
      if (!this.declaredSizes.includes(s)) {
        return {
          ok: false,
          code: 'unsupported',
          message: `模型 ${this.config.model} 不支持尺寸 ${s}（支持 ${this.declaredSizes.join('/')}）；可在设置里改「尺寸」`,
        }
      }
    }

    const rawAspect = r.aspectRatio !== undefined && r.aspectRatio !== null
      ? String(r.aspectRatio).trim()
      : ''
    if (!explicitSize && rawAspect) {
      if (!canonicalRatio(rawAspect)) {
        return {
          ok: false,
          code: 'unsupported',
          message: `比例格式不对：${rawAspect}（应为「宽:高」，如 16:9）`,
        }
      }
      if (!this.sizeForAspectRatio(rawAspect)) {
        return {
          ok: false,
          code: 'unsupported',
          message: `模型 ${this.config.model} 不支持比例 ${rawAspect}（支持 ${this.declaredRatios.join('/') || '无'}）；`
            + '可在设置里为这个比例补一个同比例的「尺寸」',
        }
      }
    }

    // 局部优化（/images/edits）：只有服务商显式声明 supportsInpaint=true 才接
    const wantsInpaint = r.inpaint === true
      || typeof r.maskPngBase64 === 'string'
      || typeof r.imageBase64 === 'string'
    if (wantsInpaint) {
      if (!this.supportsInpaint) {
        return {
          ok: false,
          code: 'unsupported',
          message: `服务商 ${this.providerId} 未声明 supportsInpaint，不能做局部优化（/images/edits）`,
        }
      }
      if (typeof r.imageBase64 !== 'string' || !r.imageBase64.trim()) {
        return { ok: false, code: 'missingImage', message: '局部优化需要原图（imageBase64）' }
      }
      if (typeof r.maskPngBase64 !== 'string' || !r.maskPngBase64.trim()) {
        return { ok: false, code: 'missingMask', message: '局部优化需要遮罩（maskPngBase64）' }
      }
      const refs = r.referenceImages
      if (refs !== undefined && refs !== null && (!Array.isArray(refs) || refs.length > 0)) {
        return {
          ok: false,
          code: 'unsupported',
          message: '局部优化不支持额外参考图（/images/edits 只吃 image + mask）',
        }
      }
      return { ok: true }
    }

    const n = r.n
    if (n !== undefined && n !== null && n !== '') {
      const count = Number(n)
      // 张数由任务层拆分（一张一个 n=1 任务）；适配器不再把一个任务拆成多次请求，
      // 否则「任务层拆 N 次 + 适配器再拆 N 次」会双重拆分。
      if (!Number.isInteger(count) || count !== 1) {
        return {
          ok: false,
          code: 'badCount',
          message: `一次任务只接受 n=1（收到 n=${String(n)}）：张数请在任务层拆成多条任务`,
        }
      }
    }

    // 参考图：只有模型能力登记了图生图/多参考图才接；火山方舟用同一个
    // /images/generations，把参考图放在 image 字段。
    const refs = r.referenceImages
    if (refs !== undefined && refs !== null && (!Array.isArray(refs) || refs.length > 0)) {
      if (!this.supportsReferenceImages) {
        return {
          ok: false,
          code: 'unsupported',
          message: '当前模型只支持文生图（textToImage），不支持参考图 / 图生图',
        }
      }
      if (!Array.isArray(refs)) {
        return { ok: false, code: 'badReference', message: 'referenceImages 必须是数组' }
      }
      if (refs.length > 10) {
        return { ok: false, code: 'tooManyReferences', message: `参考图最多 10 张，收到 ${refs.length} 张` }
      }
    }
    if ((r.image || r.initImage || r.sourceImage) && !this.supportsReferenceImages) {
      return {
        ok: false,
        code: 'unsupported',
        message: '当前模型只支持文生图（textToImage），不支持图生图',
      }
    }

    return { ok: true }
  }

  /**
   * 一次 `/images/generations` 调用。
   *
   * 返回 `unknown` 表示网络超时 / 响应损坏 —— **不能谎报 rejected**；
   * 明确失败（HTTP 非 2xx、空 data[]）抛 `ProviderError`。
   */
  private async callGenerations(
    prompt: string,
    size: string,
    n: number,
    key: string | null,
    refs?: string[],
  ): Promise<
    | { kind: 'ok'; immediate: GeneratedResult[]; raw: unknown }
    | { kind: 'unknown'; note: string }
  > {
    const body: Record<string, unknown> = {
      model: this.config.model,
      prompt,
      n,
      size,
      ...(this.includeResponseFormat ? { response_format: 'url' } : {}),
    }
    if (refs && refs.length > 0) {
      // 火山方舟 Seedream：单张传 string，多张传 string[]
      body.image = refs.length === 1 ? refs[0] : refs
    }

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      ...(this.config.extraHeaders ?? {}),
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    }

    let res: Response
    let text: string
    try {
      res = await this.fetchImpl(joinUrl(this.config.baseUrl, 'images/generations'), {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      // 响应体也可能卡住：读取同样受这个 signal 约束
      text = await res.text()
    } catch (e) {
      // 超时/网络中断 = 不知道对方收没收到。绝不能谎报 rejected。
      const timeout = isTimeoutError(e)
      const message = (e as Error)?.message ?? String(e)
      return {
        kind: 'unknown',
        note: timeout
          ? `提交超时（${this.timeoutMs}ms），无法确认服务商是否接受`
          : `网络异常，无法确认服务商是否接受：${message}`,
      }
    }

    if (!res.ok) throw httpError(res.status, text)

    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch {
      // 2xx 但不是 JSON：可能出图了但响应坏了 —— 同样属于"结果未知"
      return {
        kind: 'unknown',
        note: `服务商返回 2xx 但不是 JSON，无法确认结果：${text.slice(0, 200)}`,
      }
    }

    const data = (parsed as { data?: unknown } | null)?.data
    const items = Array.isArray(data) ? data : []
    const immediate = items
      .map((item) => toGenerated(item))
      .filter((x): x is GeneratedResult => x !== null)

    if (immediate.length === 0) {
      throw new ProviderError({
        message: '服务商返回成功，但 data[] 里没有 url / b64_json',
        errorCode: 'empty_result',
        errorType: 'generation_failed',
        retryable: false,
        httpStatus: res.status,
      })
    }

    return { kind: 'ok', immediate, raw: parsed }
  }

  /**
   * 提交图片任务。
   *
   * **一张任务 = 一次 n=1 请求**：张数已由任务层拆成多条任务（问题 6），
   * 适配器不再把一个任务拆成 N 次请求（避免与任务层双重拆分）。
   * n>1 在 `validateRequest` 就被明确拒绝，这里只走单张路径。
   */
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

    const key = await this.getApiKey()
    if (!key && this.config.authType !== 'none') {
      throw new ProviderError({
        message: `缺少 API Key（凭据键 ${this.config.credentialRef ?? OPENAI_IMAGE_API_KEY_REF}）`,
        errorCode: 'missing_api_key',
        errorType: 'auth',
        retryable: false,
      })
    }

    const r = req.request
    if (r.inpaint === true) return this.submitInpaint(req, key)
    const prompt = String(r.prompt).trim()
    const explicitSize = typeof r.size === 'string' && r.size.trim() ? r.size.trim() : ''
    const aspect = r.aspectRatio !== undefined && r.aspectRatio !== null
      ? String(r.aspectRatio).trim()
      : ''
    // OpenAI 兼容协议只认 size：把请求比例换成能力清单里同比例的尺寸再提交
    const sizeFromAspect = explicitSize || !aspect ? null : this.sizeForAspectRatio(aspect)
    if (!explicitSize && aspect && !sizeFromAspect) {
      // validateRequest 已拦过一次；这里再兜底，绝不悄悄退回默认尺寸
      throw unsupported(
        `模型 ${this.config.model} 不支持比例 ${aspect}（支持 ${this.declaredRatios.join('/') || '无'}）`,
      )
    }
    const size = explicitSize
      || sizeFromAspect
      || this.config.imageSize
      || DEFAULT_IMAGE_SIZE

    const refs = this.supportsReferenceImages
      ? referenceImageDataUrls(req.root, r.referenceImages)
      : []
    const single = await this.callGenerations(prompt, size, 1, key, refs)
    if (single.kind === 'unknown') {
      return { accepted: 'unknown', providerJobId: null, note: single.note }
    }
    return {
      accepted: 'accepted',
      providerJobId: null,
      immediate: single.immediate,
      note: `同步返回 ${single.immediate.length} 条结果`,
      raw: single.raw,
    }
  }

  /**
   * 局部优化：`POST /images/edits`，multipart 字段 image / mask / prompt / model / size。
   * 同步返回与 /images/generations 相同（数据在响应 data[] 里）。
   */
  private async submitInpaint(req: JobRequest, key: string | null): Promise<SubmitResult> {
    const r = req.request
    const prompt = String(r.prompt ?? r.requirement ?? '').trim()
    const size = typeof r.size === 'string' && r.size.trim()
      ? r.size.trim()
      : (this.config.imageSize ?? DEFAULT_IMAGE_SIZE)

    const imageB64 = stripDataUrlBase64(String(r.imageBase64 ?? ''))
    const maskB64 = stripDataUrlBase64(String(r.maskPngBase64 ?? ''))
    if (!imageB64) {
      throw new ProviderError({
        message: '局部优化缺少原图（imageBase64）',
        errorCode: 'missingImage',
        errorType: 'unsupported',
        retryable: false,
      })
    }
    if (!maskB64) {
      throw new ProviderError({
        message: '局部优化缺少遮罩（maskPngBase64）',
        errorCode: 'missingMask',
        errorType: 'unsupported',
        retryable: false,
      })
    }
    const imageBytes = new Uint8Array(Buffer.from(imageB64, 'base64'))
    const maskBytes = new Uint8Array(Buffer.from(maskB64, 'base64'))
    if (imageBytes.length === 0 || maskBytes.length === 0) {
      throw new ProviderError({
        message: '局部优化原图或遮罩解出来是空的',
        errorCode: 'badInput',
        errorType: 'unsupported',
        retryable: false,
      })
    }

    const imageMime = typeof r.imageMime === 'string' && r.imageMime.startsWith('image/')
      ? r.imageMime
      : 'image/png'
    const imageExt = imageMime === 'image/jpeg' ? 'jpg' : imageMime.split('/')[1] ?? 'png'

    const form = new FormData()
    form.append('image', new Blob([imageBytes], { type: imageMime }), `image.${imageExt}`)
    form.append('mask', new Blob([maskBytes], { type: 'image/png' }), 'mask.png')
    form.append('prompt', prompt)
    form.append('model', this.config.model)
    form.append('size', size)

    // multipart 由 fetch 自己带 boundary，**不能手写 content-type**
    const headers: Record<string, string> = {
      ...(this.config.extraHeaders ?? {}),
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    }

    let res: Response
    let text: string
    try {
      res = await this.fetchImpl(joinUrl(this.config.baseUrl, 'images/edits'), {
        method: 'POST',
        headers,
        body: form,
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      text = await res.text()
    } catch (e) {
      const timeout = isTimeoutError(e)
      const message = (e as Error)?.message ?? String(e)
      return {
        accepted: 'unknown',
        providerJobId: null,
        note: timeout
          ? `提交超时（${this.timeoutMs}ms），无法确认服务商是否接受`
          : `网络异常，无法确认服务商是否接受：${message}`,
      }
    }

    if (!res.ok) throw httpError(res.status, text)

    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch {
      return {
        accepted: 'unknown',
        providerJobId: null,
        note: `服务商返回 2xx 但不是 JSON，无法确认结果：${text.slice(0, 200)}`,
      }
    }

    const data = (parsed as { data?: unknown } | null)?.data
    const items = Array.isArray(data) ? data : []
    const immediate = items
      .map((item) => toGenerated(item))
      .filter((x): x is GeneratedResult => x !== null)

    if (immediate.length === 0) {
      throw new ProviderError({
        message: '服务商返回成功，但 data[] 里没有 url / b64_json',
        errorCode: 'empty_result',
        errorType: 'generation_failed',
        retryable: false,
        httpStatus: res.status,
      })
    }

    return {
      accepted: 'accepted',
      providerJobId: null,
      immediate,
      note: `局部优化同步返回 ${immediate.length} 条结果`,
      raw: parsed,
    }
  }

  async queryJob(_providerJobId: string): Promise<QueryResult> {
    throw unsupported('OpenAI 兼容图片接口是同步返回，不支持查询远端任务')
  }

  async cancelJob(_providerJobId: string): Promise<CancelResult> {
    throw unsupported('OpenAI 兼容图片接口是同步返回，没有可取消的远端任务')
  }

  async fetchResult(_providerJobId: string): Promise<FetchResult[]> {
    throw unsupported('OpenAI 兼容图片接口在提交响应里直接给结果，不需要单独取结果')
  }

  /**
   * 从服务商拉取模型列表（GET /models，UI-13 §8.3）。
   * · 只返回服务商真实返回的条目，不按名称推断类型（kind 一律 null，由用户选）；
   * · 非 2xx / 网络错误 → ProviderError，界面显示原因，**不假装成功**。
   */
  async listModels(): Promise<RemoteModelInfo[]> {
    const key = await this.getApiKey()
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...(this.config.extraHeaders ?? {}),
    }
    if (key) headers.authorization = `Bearer ${key}`
    const timeoutMs = Math.min(this.timeoutMs, 30_000)

    let res: Response
    try {
      res = await this.fetchImpl(joinUrl(this.config.baseUrl, 'models'), {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (e) {
      const message = (e as Error)?.message ?? String(e)
      throw new ProviderError({
        message: isTimeoutError(e) ? `拉取模型列表超时（${timeoutMs}ms）` : `拉取模型列表失败：${message}`,
        errorCode: 'model_list_failed',
        errorType: 'provider_error',
        retryable: true,
      })
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      const detail = providerMessageOf(text)
      throw new ProviderError({
        message: `服务商返回 HTTP ${res.status}${detail ? `：${detail}` : ''}`,
        errorCode: 'model_list_failed',
        errorType: 'provider_error',
        httpStatus: res.status,
        retryable: res.status >= 500 || res.status === 429,
      })
    }

    let parsed: unknown
    try {
      parsed = await res.json()
    } catch {
      throw new ProviderError({
        message: '服务商返回的模型列表不是合法 JSON',
        errorCode: 'model_list_failed',
        errorType: 'provider_error',
      })
    }
    const raw = (parsed && typeof parsed === 'object') ? (parsed as { data?: unknown }).data : undefined
    const rows = Array.isArray(raw) ? raw : []
    const out: RemoteModelInfo[] = []
    const seen = new Set<string>()
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue
      const o = row as Record<string, unknown>
      const modelId = typeof o.id === 'string' ? o.id.trim() : ''
      if (!modelId || seen.has(modelId)) continue
      seen.add(modelId)
      out.push({
        modelId,
        displayName: typeof o.name === 'string' && o.name.trim() ? o.name.trim() : modelId,
        kind: null,
      })
    }
    return out
  }

  /** GET /models；任何 2xx 视为可用 */
  async testConnection(): Promise<ConnectionResult> {
    const started = Date.now()
    const key = await this.getApiKey()
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...(this.config.extraHeaders ?? {}),
    }
    if (key) headers.authorization = `Bearer ${key}`

    try {
      const res = await this.fetchImpl(joinUrl(this.config.baseUrl, 'models'), {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(Math.min(this.timeoutMs, 30_000)),
      })
      const latencyMs = Date.now() - started
      if (res.ok) {
        return { ok: true, message: `HTTP ${res.status}`, latencyMs }
      }
      const text = await res.text()
      const detail = providerMessageOf(text)
      return {
        ok: false,
        message: `HTTP ${res.status}${detail ? `：${detail}` : ''}`,
        latencyMs,
      }
    } catch (e) {
      const message = (e as Error)?.message ?? String(e)
      return {
        ok: false,
        message: isTimeoutError(e) ? `连接超时（${this.timeoutMs}ms）` : `连接失败：${message}`,
        latencyMs: Date.now() - started,
      }
    }
  }
}
