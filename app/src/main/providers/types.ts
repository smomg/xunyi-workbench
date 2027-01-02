/**
 * 模型接入层契约 —— 《技术架构设计方案》第九章。
 *
 * 一个**适配器**对应一个服务商，声明它有哪些模型、每个模型能干什么、
 * 服务商任务能力（异步/查询/取消/幂等），并把业务请求翻译成对方的协议。
 *
 * 三件事分清楚（9.2 / 9.4）：
 *   Provider        服务商
 *   Model           具体模型
 *   TaskCapability  服务商任务能力（与模型能力**不能混为一谈**）
 *
 * 本文件只有类型和纯函数，不碰网络、不碰 electron、不碰数据库。
 */

import type { ModelCapabilitiesView } from '@shared/ipc-contract.ts'

export type JobKind = 'image' | 'video'

// 状态字典只有一个出处（shared/status.ts，R-028）；这里转出，适配器不需要再抄一遍
export type { JobPhase, JobStatus } from '@shared/status.ts'

/** 服务商任务能力 —— 9.4，独立于模型能力 */
export interface TaskCapability {
  /** 支持异步任务（提交后轮询） */
  asyncJob: boolean
  /** 支持状态查询 */
  query: boolean
  /** 支持取消 */
  cancel: boolean
  /** 支持幂等键 */
  idempotencyKey: boolean
  /** 支持按请求 ID 查询 */
  queryByRequestId: boolean
  /** 结果保留期限（毫秒）；null = 未知 */
  resultRetentionMs: number | null
  /** 支持费用查询 */
  costQuery: boolean
}

export interface ProviderInfo {
  providerId: string
  name: string
  /** 协议标记，仅用于展示与排障（如 'http-async' / 'mock'） */
  protocol: string
  taskCapability: TaskCapability
}

/**
 * 模型能力 —— 9.3。
 *
 * **登记，不是风险预案**：模型能不能吃某个参数由用户选型时看这里决定。
 * 不支持的参数必须明确提示（validateRequest 返回 unsupported），禁止悄悄丢弃。
 */
export interface ModelCapability {
  providerId: string
  modelId: string
  kind: JobKind
  textToImage: boolean
  imageToImage: boolean
  textToVideo: boolean
  imageToVideo: boolean
  /** 多参考图 */
  multiReference: boolean
  /** 首尾帧 */
  firstLastFrame: boolean
  /** 局部编辑（历史字段；= inpaint 的旧写法，保留兼容） */
  localEdit: boolean
  /**
   * 局部优化（inpaint）—— 是否支持「原图 + 遮罩 + 修改要求」的局部编辑。
   * 只有 true 的模型能出现在 UI-06/UI-07 的局部优化模型列表里。
   */
  inpaint: boolean
  /** 遮罩格式；只有 inpaint=true 时有意义（如 'png'）。没登记 = 未知 */
  maskFormat?: string
  /** 支持的比例，如 ['16:9', '9:16'] */
  aspectRatios: string[]
  /** 支持的尺寸，如 ['1024x1024'] */
  sizes: string[]
  /** 视频支持的时长（秒） */
    durationsSec: number[]
    /** 支持传 duration=-1，由模型自主选择时长 */
    durationAuto?: boolean
  /** 支持的分辨率，如 ['720p', '1080p'] */
  resolutions: string[]
  /**
   * 已废弃：不再作为「模型能力」暴露给界面，也不限制生成页的 1/2/4 张。
   * 保留只用于兼容旧 providers.json / 旧适配器；工具层按张拆成 N 次单图请求。
   */
  candidateCount: number
  /**
   * 服务商是否原生支持「一次请求返回多张」。
   * 工具层不再依赖它（图片一律按单张请求拆）；任务快照只登记事实，不做能力判断。
   */
  supportsNativeN?: boolean
  /** 输出带音频 */
  audio: boolean
  /**
   * 是否接受「角色音色参考」（功能设计 6.5 / 9.7）。
   * 只有登记为 true 的模型，视频生成任务快照才带 `voiceReference`；
   * 未登记 = false，**不悄悄传给模型**。
   */
  acceptsVoiceReference?: boolean
  /** 是否支持费用预估 */
  costEstimate: boolean
  /**
   * 视频模型是否要求提示词（U09-09）。未登记 = true：保持既有「提示词必填」行为。
   * 登记为 false 时允许空提示词提交。
   */
  promptRequired?: boolean
  /**
   * 视频模型是否按输入图片自动定比例（U09-08）。未登记 = false。
   * true 时界面显示「跟随输入图片」并禁止手动改比例，提交也不投该参数。
   */
  aspectFromInput?: boolean
  /**
   * 以下为 UI-07 §10 高级参数 / §9.5 参考图用途的能力登记（B-16 / B-19）。
   * **未登记 = 不支持**：界面不显示、提交时明确拒绝，不按模型名猜。
   */
  /** 负面提示词 */
  negativePrompt?: boolean
  /** 质量等级候选（如 ['standard','high']）；空 = 不显示质量参数 */
  qualityLevels?: string[]
  /** 随机种子 */
  seed?: boolean
  /** 风格强度（0–1） */
  styleStrength?: boolean
  /** 参考图权重（0–1） */
  referenceWeight?: boolean
  /** 输出图片格式候选（如 ['png','jpeg']） */
  outputFormats?: string[]
  /** 参考图用途（外观 / 风格 / 构图）；空 = 只作普通参考，不区分用途 */
  referencePurposes?: ReferencePurpose[]
  /** 参考图上限（最多 4）；未登记时按 multiReference 推 4 / 1 */
  maxReferenceImages?: number
}

/** 参考图用途（UI-07 §9.5） */
export type ReferencePurpose = 'appearance' | 'style' | 'composition'

/** 提交给适配器的请求：业务字段 + 原始参数 */
export interface JobRequest {
  kind: JobKind
  providerId: string
  modelId: string
  /** 提示词/参数/参考版本的原始快照，由业务模块组织 */
  request: Record<string, unknown>
  /** 本地任务号，可作幂等键的一部分 */
  jobBizId?: string
  episodeBizId?: string | null
  shotBizId?: string | null
  /** 工程根目录；需要读取本地参考图文件的服务商使用 */
  root?: string
}

export type ValidationResult =
  | { ok: true }
  | { ok: false; code: string; message: string }

/** 提交结果 —— **必须能表达"提交结果未知"** */
export type SubmitAccepted = 'accepted' | 'unknown' | 'rejected'

/**
 * 提交即得的一条结果 —— 同步服务商（如 OpenAI 兼容的 /images/generations）
 * 在**提交响应里**就带回了结果地址，没有后续 generate/fetch。
 *
 * worker 直接把它登记成 `doc_job_result`（local_path 留空、status=pending），
 * 任务置 completed，跳过 generate/fetch。
 */
export interface GeneratedResult {
  mediaType: JobKind
  /** 结果地址；b64_json 会转成 data URL */
  resultUrl: string
  mimeType?: string
  /** 附加信息（如 b64: true），写进 doc_job_result.meta_json */
  meta?: Record<string, unknown>
}

/**
 * 拆单请求的部分失败记录。
 * 工具层把「一次 N 张」拆成 N 次单图请求；成功的仍进 `immediate`，
 * 失败逐条登记到任务（attempt / 任务错误字段），任务不因部分失败整体失败。
 */
export interface SubmitPartialFailure {
  /** 第几次单张请求（1 开始） */
  index: number
  errorType: string
  errorCode?: string
  message: string
}

export interface SubmitResult {
  accepted: SubmitAccepted
  providerJobId: string | null
  /** 给 attempt.note 用的人读说明 */
  note?: string
  /**
   * 同步返回的结果。有值时 worker 直接入库并置 completed，
   * **不再走 generate/fetch**（异步服务商不给这个字段）。
   */
  immediate?: GeneratedResult[]
  /**
   * 部分失败：`immediate` 里保留成功结果，这里逐条记录失败的拆单请求。
   * 空 / 缺省 = 全部成功；全部失败时适配器抛错，不走本字段。
   */
  partialFailures?: SubmitPartialFailure[]
  raw?: unknown
}

/** 云端任务状态；unknown = 不认识的状态，**不能直接判失败** */
export type ProviderJobState = 'pending' | 'running' | 'succeeded' | 'failed' | 'unknown'

export interface QueryResult {
  state: ProviderJobState
  providerJobId: string
  /** 0–100，拿不到就不给 */
  progress?: number
  /** state = failed / unknown 时能带的错误 */
  error?: ProviderError
  raw?: unknown
}

/** 取到的结果；localPath 由下载器填，适配器一般只给 url */
export interface FetchResult {
  mediaType: JobKind
  url: string
  localPath?: string | null
  width?: number | null
  height?: number | null
  duration?: number | null
  meta?: Record<string, unknown>
}

export interface CancelResult {
  cancelled: boolean
  note?: string
}

export interface ConnectionResult {
  ok: boolean
  message?: string
  latencyMs?: number
}

/**
 * 从服务商拉取到的一个模型（UI-13 §8.3「获取模型列表」）。
 * `kind` 只有适配器能从服务商元数据确知时才给；拿不到 = null，
 * **不许按模型名称推断**（R-017），由用户选择图片 / 视频。
 */
export interface RemoteModelInfo {
  modelId: string
  displayName: string
  kind: JobKind | null
  /** 服务商返回的能力元数据（仅包含真实给出的字段；没有则为空） */
  capabilities?: Partial<ModelCapabilitiesView>
}

/** 统一错误结构 —— 9.6 */
export class ProviderError extends Error {
  readonly errorCode: string
  readonly errorType: string
  readonly retryable: boolean
  readonly providerMessage: string | null
  readonly httpStatus: number | null
  readonly metadata: Record<string, unknown>

  constructor(init: {
    message: string
    errorCode: string
    errorType?: string
    retryable?: boolean
    providerMessage?: string | null
    httpStatus?: number | null
    metadata?: Record<string, unknown>
  }) {
    super(init.message)
    this.name = 'ProviderError'
    this.errorCode = init.errorCode
    this.errorType = init.errorType ?? init.errorCode
    this.retryable = init.retryable ?? false
    this.providerMessage = init.providerMessage ?? null
    this.httpStatus = init.httpStatus ?? null
    this.metadata = init.metadata ?? {}
  }
}

/** 能力不足的统一出口 —— 明确 unsupported，不假装成功 */
export function unsupported(message: string, code = 'unsupported'): ProviderError {
  return new ProviderError({ message, errorCode: code, errorType: 'unsupported', retryable: false })
}

/** 适配器统一接口 —— 9.5 */
export interface ProviderAdapter {
  readonly providerId: string
  getProviderInfo(): ProviderInfo
  getModelCapabilities(): ModelCapability[]
  validateRequest(req: JobRequest): ValidationResult
  submitJob(req: JobRequest): Promise<SubmitResult>
  queryJob(providerJobId: string): Promise<QueryResult>
  cancelJob(providerJobId: string): Promise<CancelResult>
  fetchResult(providerJobId: string): Promise<FetchResult[]>
  testConnection(): Promise<ConnectionResult>
  /**
   * 可选：从服务商拉取模型列表。
   * **不实现 = 不支持**，界面必须明确提示「请手动填写模型 ID」，不得假装支持或猜测。
   */
  listModels?(): Promise<RemoteModelInfo[]>
}
