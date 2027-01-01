/**
 * MockAdapter —— 不发网络请求的假服务商，专门用来验任务链路。
 *
 * 可配置行为（按《技术架构设计方案》第八章里要覆盖的岔路）：
 *   success           提交成功 → 生成成功 → 取到 1 条结果
 *   submit_timeout    提交超时，**结果未知**（accepted = 'unknown'，无远端 ID）
 *   generation_failed 提交成功 → 云端生成失败
 *   unknown_state     提交成功 → 查询返回不认识的状态
 *   rate_limited      提交被限流（明确未接受，retryable）
 *
 * 行为来源：任务请求里的 `mockBehavior` 优先，否则用适配器默认值。
 * 远端 ID 形如 `mock-<kind>-<behavior>-<seq>`，query/fetch 从 ID 里解析行为，
 * **不依赖进程内状态** —— 这样"重启后恢复查询"才测得出来。
 *
 * 唯一的例外：**视频**查询按 providerJobId 计数（第 1 次 running、第 2 次 succeeded），
 * 用来演练「异步提交 → 轮询 → 取结果」的两步链。图片仍是一次查询即成功。
 */

import {
  type CancelResult,
  type ConnectionResult,
  type FetchResult,
  type JobRequest,
  type ModelCapability,
  type ProviderAdapter,
  type ProviderInfo,
  type ProviderJobState,
  ProviderError,
  type QueryResult,
  type SubmitResult,
  type ValidationResult,
} from './types.ts'
import mainI18n from '../i18n.ts'

export type MockBehavior =
  | 'success'
  | 'submit_timeout'
  | 'generation_failed'
  | 'unknown_state'
  | 'rate_limited'
  /** 云端生成先失败 N 次（可重试 5xx）再成功；N 由 setFlakyFailures 设定 */
  | 'generation_flaky'
  /** 云端生成失败且**不可重试**（内容拒绝） */
  | 'generation_content_rejected'

/** 结果形态：url = mock://（默认，兼容老测试）；b64 = data:image/png;base64（走下载链路） */
export type MockResultFormat = 'url' | 'b64'

/** 1×1 PNG，给"必须真的落盘"的下载测试用 */
export const MOCK_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

export const MOCK_PROVIDER_ID = 'mock'
export const MOCK_IMAGE_MODEL = 'mock-image-1'
  export const MOCK_VIDEO_MODEL = 'mock-video-1'
  /** 视频 Mock 仅供测试脚本使用；产品运行时不注册视频能力与视频模型。 */
  const MOCK_VIDEO_TEST_ONLY = process.env.DSH_TEST_MOCK_VIDEO === '1'
    || /[\\/]tests[\\/]/.test(process.argv[1] ?? '')

const BEHAVIORS: readonly MockBehavior[] = [
  'success',
  'submit_timeout',
  'generation_failed',
  'unknown_state',
  'rate_limited',
  'generation_flaky',
  'generation_content_rejected',
]

function isBehavior(v: unknown): v is MockBehavior {
  return typeof v === 'string' && (BEHAVIORS as readonly string[]).includes(v)
}

function sleep(ms: number): Promise<void> {
  return ms <= 0 ? Promise.resolve() : new Promise((r) => setTimeout(r, ms))
}

export interface MockStats {
  submits: number
  queries: number
  fetches: number
  cancels: number
  /** 同时进行中的调用峰值 —— 并发测试看它 */
  maxConcurrent: number
}

interface RemoteId {
  kind: 'image' | 'video'
  /** edit = 局部优化（inpaint）；取结果时返回 b64 图 */
  edit: boolean
  behavior: MockBehavior
  seq: number
}

const REMOTE_RE = /^mock-(image|video|edit)-([a-z_]+)-(\d+)$/

function parseRemoteId(id: string): RemoteId {
  const m = REMOTE_RE.exec(id)
  if (!m) return { kind: 'image', edit: false, behavior: 'success', seq: 0 }
  const token = m[1]
  return {
    kind: token === 'video' ? 'video' : 'image',
    edit: token === 'edit',
    behavior: isBehavior(m[2]) ? m[2] : 'success',
    seq: Number(m[3]),
  }
}

export class MockAdapter implements ProviderAdapter {
  readonly providerId = MOCK_PROVIDER_ID

  /** 默认行为；单个任务可用 request.mockBehavior 覆盖 */
  private behavior: MockBehavior = 'success'
  /** 图片结果形态；video 也走 resultUrl（设了就用它，否则 mock://） */
  private resultFormat: MockResultFormat = 'url'
  /** 测试注入：覆盖取到的结果地址（本地 http 服务 / 404 等；图片和视频都适用） */
  private resultUrl: string | null = null
  /** 人为延迟，让并发真的重叠（并发测试需要） */
  private latencyMs = 8
  private seq = 0
  private inFlight = 0
  /**
   * 视频任务查了几次（按 providerJobId 计数）。
   * 视频是异步的：第 1 次查询返回「生成中」，第 2 次才 succeeded ——
   * 这样 submit → 轮询 → 取结果 的两步链在测试里真的走一遍。
   */
  private videoQueries = new Map<string, number>()
  /**
   * `generation_flaky` 的剩余失败次数（全局计数）。
   * mock 只服务测试；自动重试会重新提交、拿新的远端 ID，所以计数不能挂在 ID 上。
   */
  private flakyFailuresLeft = 0
  private stats: MockStats = { submits: 0, queries: 0, fetches: 0, cancels: 0, maxConcurrent: 0 }

  setBehavior(behavior: MockBehavior): void {
    if (!isBehavior(behavior)) {
      throw new ProviderError({
        message: mainI18n.t('mainProviderState.mock.unknownBehavior', { behavior }),
        errorCode: 'badBehavior',
      })
    }
    this.behavior = behavior
  }

  getBehavior(): MockBehavior {
    return this.behavior
  }

  /** `generation_flaky`：接下来 N 次云端查询返回可重试的 5xx 失败（N=0 表示直接成功） */
  setFlakyFailures(n: number): void {
    this.flakyFailuresLeft = Math.max(0, Math.floor(Number(n) || 0))
  }

  /** 测试用：图片结果返回 data URL（下载链路）或 mock://（默认） */
  setResultFormat(format: MockResultFormat): void {
    this.resultFormat = format === 'b64' ? 'b64' : 'url'
  }

  /** 测试用：让 fetchResult 返回指定地址（本地 http / 404） */
  setResultUrl(url: string | null): void {
    this.resultUrl = url && url.trim() ? url.trim() : null
  }

  setLatency(ms: number): void {
    this.latencyMs = Math.max(0, ms)
  }

  resetStats(): void {
    this.seq = 0
    this.videoQueries.clear()
    this.stats = { submits: 0, queries: 0, fetches: 0, cancels: 0, maxConcurrent: 0 }
  }

  getStats(): MockStats {
    return { ...this.stats }
  }

  private begin(): void {
    this.inFlight += 1
    if (this.inFlight > this.stats.maxConcurrent) this.stats.maxConcurrent = this.inFlight
  }

  private end(): void {
    this.inFlight = Math.max(0, this.inFlight - 1)
  }

  getProviderInfo(): ProviderInfo {
    return {
      providerId: MOCK_PROVIDER_ID,
      name: mainI18n.t('mainProviderState.mock.providerName'),
      protocol: 'mock',
      taskCapability: {
        asyncJob: true,
        query: true,
        cancel: true,
        idempotencyKey: false,
        queryByRequestId: false,
        resultRetentionMs: 24 * 3600 * 1000,
        costQuery: false,
      },
    }
  }

    getModelCapabilities(): ModelCapability[] {
      const caps: ModelCapability[] = [
      {
        providerId: MOCK_PROVIDER_ID,
        modelId: MOCK_IMAGE_MODEL,
        kind: 'image',
        textToImage: true,
        imageToImage: true,
        textToVideo: false,
        imageToVideo: false,
        multiReference: true,
        firstLastFrame: false,
        localEdit: true,
        inpaint: true,
        maskFormat: 'png',
        aspectRatios: ['16:9', '9:16', '1:1'],
        sizes: ['1024x1024', '1280x720'],
        durationsSec: [],
        resolutions: ['1024'],
        candidateCount: 1,
        audio: false,
        costEstimate: true,
      },
      {
        providerId: MOCK_PROVIDER_ID,
        modelId: MOCK_VIDEO_MODEL,
        kind: 'video',
        textToImage: false,
        imageToImage: false,
        textToVideo: true,
        imageToVideo: true,
        multiReference: true,
        firstLastFrame: true,
        localEdit: false,
        inpaint: false,
        aspectRatios: ['16:9', '9:16'],
        sizes: [],
        durationsSec: [3, 5, 10],
        resolutions: ['720p', '1080p'],
        candidateCount: 1,
        audio: true,
        costEstimate: false,
      },
    ]
      return MOCK_VIDEO_TEST_ONLY ? caps : caps.filter((c) => c.kind !== 'video')
  }

  private capabilityOf(modelId: string): ModelCapability | undefined {
    return this.getModelCapabilities().find((m) => m.modelId === modelId)
  }

  /** 能力不足 → 明确 unsupported（9.3：不支持的参数必须提示，禁止悄悄丢弃） */
  validateRequest(req: JobRequest): ValidationResult {
    if (req.providerId !== MOCK_PROVIDER_ID) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviderState.mock.providerMismatch', {
          expected: MOCK_PROVIDER_ID,
          received: req.providerId,
        }),
      }
    }
    const cap = this.capabilityOf(req.modelId)
    if (!cap) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviderState.mock.modelNotFound', { model: req.modelId }),
      }
    }
    if (cap.kind !== req.kind) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviderState.mock.kindMismatch', {
          model: req.modelId,
          kind: cap.kind,
          taskKind: req.kind,
        }),
      }
    }

    const r = req.request
    const aspect = r.aspectRatio
    if (aspect !== undefined && aspect !== null && !cap.aspectRatios.includes(String(aspect))) {
      return {
        ok: false,
        code: 'unsupported',
        message: mainI18n.t('mainProviderState.mock.aspectUnsupported', {
          model: req.modelId,
          ratio: String(aspect),
          supported: cap.aspectRatios.join('/'),
        }),
      }
    }

    if (req.kind === 'image') {
      const size = r.size
      if (size !== undefined && size !== null && !cap.sizes.includes(String(size))) {
        return {
          ok: false,
          code: 'unsupported',
          message: mainI18n.t('mainProviderState.mock.sizeUnsupported', {
            model: req.modelId,
            size: String(size),
            supported: cap.sizes.join('/'),
          }),
        }
      }
      const refs = r.referenceImages
      if (Array.isArray(refs) && refs.length > 1 && !cap.multiReference) {
        return {
          ok: false,
          code: 'unsupported',
          message: mainI18n.t('mainProviderState.mock.multiReferenceUnsupported', { model: req.modelId }),
        }
      }
      // 局部优化（inpaint）：能力不足就明确拒绝，不悄悄退化成整图重绘
      const wantsInpaint = r.inpaint === true
        || typeof r.maskPngBase64 === 'string'
        || typeof r.imageBase64 === 'string'
      if (wantsInpaint) {
        if (!cap.inpaint) {
          return {
            ok: false,
            code: 'unsupported',
            message: mainI18n.t('mainProviderState.mock.inpaintUnsupported', { model: req.modelId }),
          }
        }
        if (typeof r.imageBase64 !== 'string' || !r.imageBase64.trim()) {
          return { ok: false, code: 'missingImage', message: mainI18n.t('mainProviders.openaiImage.inpaintNeedsImage') }
        }
        if (typeof r.maskPngBase64 !== 'string' || !r.maskPngBase64.trim()) {
          return { ok: false, code: 'missingMask', message: mainI18n.t('mainProviders.openaiImage.inpaintNeedsMask') }
        }
      }
    } else {
      const duration = r.duration
      if (duration !== undefined && duration !== null && !cap.durationsSec.includes(Number(duration))) {
        return {
          ok: false,
          code: 'unsupported',
          message: mainI18n.t('mainProviderState.mock.durationUnsupported', {
            model: req.modelId,
            duration: String(duration),
            supported: cap.durationsSec.join('/'),
          }),
        }
      }
      const resolution = r.resolution
      if (resolution !== undefined && resolution !== null && !cap.resolutions.includes(String(resolution))) {
        return {
          ok: false,
          code: 'unsupported',
          message: mainI18n.t('mainProviderState.mock.resolutionUnsupported', {
            model: req.modelId,
            resolution: String(resolution),
          }),
        }
      }
    }

    return { ok: true }
  }

  private behaviorOf(req: JobRequest): MockBehavior {
    const wanted = req.request.mockBehavior
    return isBehavior(wanted) ? wanted : this.behavior
  }

  async submitJob(req: JobRequest): Promise<SubmitResult> {
    this.begin()
    try {
      this.stats.submits += 1
      await sleep(this.latencyMs)

      const behavior = this.behaviorOf(req)
      if (behavior === 'submit_timeout') {
        // 超时 = 不知道对方收没收到。绝不返回 rejected（那会误导调用方去重试）。
        return {
          accepted: 'unknown',
          providerJobId: null,
          note: mainI18n.t('mainProviderState.mock.submitTimeoutNote'),
        }
      }
      if (behavior === 'rate_limited') {
        throw new ProviderError({
          message: mainI18n.t('mainProviderState.mock.rateLimited'),
          errorCode: 'rate_limited',
          errorType: 'rate_limited',
          retryable: true,
          httpStatus: 429,
          providerMessage: 'too many requests',
        })
      }

      this.seq += 1
      // 局部优化用一个独立的远端 ID 前缀，fetchResult 才能不看进程内状态就返回 b64 图
      const kindToken = req.request.inpaint === true ? 'edit' : req.kind
      const providerJobId = `mock-${kindToken}-${behavior}-${this.seq}`
      return {
        accepted: 'accepted',
        providerJobId,
        note: mainI18n.t('mainProviderState.mock.acceptedNote', { behavior }),
      }
    } finally {
      this.end()
    }
  }

  async queryJob(providerJobId: string): Promise<QueryResult> {
    this.begin()
    try {
      this.stats.queries += 1
      await sleep(this.latencyMs)

      const id = parseRemoteId(providerJobId)
      let state: ProviderJobState = 'succeeded'
      let error: ProviderError | undefined
      if (id.behavior === 'generation_failed') {
        state = 'failed'
        error = new ProviderError({
          message: mainI18n.t('mainProviderState.mock.generationFailed'),
          errorCode: 'generation_failed',
          errorType: 'generation_failed',
          retryable: true,
          providerMessage: 'generation failed in mock',
        })
      } else if (id.behavior === 'unknown_state') {
        state = 'unknown'
      } else if (id.behavior === 'submit_timeout') {
        state = 'unknown'
      } else if (id.behavior === 'generation_flaky') {
        // 可重试的云端生成失败（5xx）：前 N 次失败，之后成功
        if (this.flakyFailuresLeft > 0) {
          this.flakyFailuresLeft -= 1
          state = 'failed'
          error = new ProviderError({
            message: mainI18n.t('mainProviderState.mock.generationFailedRetryable'),
            errorCode: 'provider_error',
            errorType: 'provider_error',
            retryable: true,
            httpStatus: 503,
            providerMessage: 'mock 503 generation failed',
          })
        }
      } else if (id.behavior === 'generation_content_rejected') {
        // 不可重试：内容被拒绝
        state = 'failed'
        error = new ProviderError({
          message: mainI18n.t('mainProviderState.mock.generationContentRejected'),
          errorCode: 'content_rejected',
          errorType: 'content_rejected',
          retryable: false,
        })
      }

      // 视频是异步的：同一个 providerJobId 第 1 次查询还在生成，第 2 次才成功。
      // （计数按 providerJobId 记；mock 只在测试里用，不持久化这个计数）
      let progress = state === 'succeeded' ? 100 : 50
      if (id.kind === 'video' && id.behavior === 'success') {
        const n = (this.videoQueries.get(providerJobId) ?? 0) + 1
        this.videoQueries.set(providerJobId, n)
        if (n < 2) {
          state = 'running'
          progress = 40
        }
      }

      return { state, providerJobId, progress, ...(error ? { error } : {}) }
    } finally {
      this.end()
    }
  }

  async cancelJob(providerJobId: string): Promise<CancelResult> {
    this.begin()
    try {
      this.stats.cancels += 1
      await sleep(this.latencyMs)
      return {
        cancelled: true,
        note: mainI18n.t('mainProviderState.mock.cancelledNote', { providerJobId }),
      }
    } finally {
      this.end()
    }
  }

  async fetchResult(providerJobId: string): Promise<FetchResult[]> {
    this.begin()
    try {
      this.stats.fetches += 1
      await sleep(this.latencyMs)
      const id = parseRemoteId(providerJobId)
      if (this.resultUrl) {
        return [
          {
            mediaType: id.kind,
            url: this.resultUrl,
            width: id.kind === 'image' ? 1024 : 1280,
            height: id.kind === 'image' ? 1024 : 720,
            duration: id.kind === 'video' ? 5 : null,
            ...(id.kind === 'image' ? { meta: { mock: true, behavior: id.behavior, mimeType: 'image/png' } } : {}),
          },
        ]
      }
      // 局部优化（inpaint）固定返回 b64 图：这是「mock 适配器支持 inpaint」的证据
      if (id.kind === 'image' && (this.resultFormat === 'b64' || id.edit)) {
        return [
          {
            mediaType: 'image',
            url: `data:image/png;base64,${MOCK_PNG_BASE64}`,
            width: 1,
            height: 1,
            duration: null,
            meta: {
              mock: true,
              behavior: id.behavior,
              b64: true,
              mimeType: 'image/png',
              ...(id.edit ? { inpaint: true } : {}),
            },
          },
        ]
      }
      return [
        {
          mediaType: id.kind,
          url: `mock://results/${providerJobId}/1`,
          width: id.kind === 'image' ? 1024 : 1280,
          height: id.kind === 'image' ? 1024 : 720,
          duration: id.kind === 'video' ? 5 : null,
          meta: { mock: true, behavior: id.behavior },
        },
      ]
    } finally {
      this.end()
    }
  }

  async testConnection(): Promise<ConnectionResult> {
    return { ok: true, message: mainI18n.t('mainProviderState.mock.testConnectionOk'), latencyMs: 0 }
  }
}
