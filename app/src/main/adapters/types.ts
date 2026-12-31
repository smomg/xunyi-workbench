/**
 * 适配层契约 —— 只接 HTTP API，按 **protocol** 写，不按供应商写。
 *
 * 三条外部能力：
 *   llm      文本 → 文本（拆镜、提示词、方案）
 *   image    文本/图 → 图（首帧、参考图）
 *   video    文本/图/音频 → 视频（带音频）
 *
 * 本文件只有类型，没有网络代码 —— 便于被任何 adapter 实现复用。
 */

export type ModelKind = 'llm' | 'image' | 'video'

/** 目前只做 openai-compatible；其余留作注册位 */
export type Protocol = 'openai-compatible' | 'custom-http'

/**
 * 能力矩阵 —— **登记，不是风险预案**。
 * 模型能不能吃音色参考、能不能出音频，是用户选型时看的字段，不是我们要验证的事。
 */
export interface ModelCapability {
  fromText?: boolean
  fromImage?: boolean
  /** 输出里带音轨 */
  withAudio?: boolean
  /** 接受音色参考（样本或描述） */
  audioRef?: boolean
  /** 接受音频驱动（对口型） */
  audioDriven?: boolean
  maxDurationSec?: number
  resolutions?: string[]
  fps?: number[]
  /** 供应商专有参数，界面按 schema 动态渲染 */
  extraSchema?: Record<string, unknown>
}

export type PricingUnit = 'request' | '1k_tokens' | '1k_output_tokens' | 'image' | 'second' | 'megapixel' | 'free'

export interface Pricing {
  unit: PricingUnit
  price: number
  currency: string
}

/** 失败三类 —— 决定「谁来处理」，不是「错在哪」 */
export type FailureKind =
  /** 自动重试（限 ≤2 次） */
  | 'retryable'
  /** 得改输入：提示词、参数、key、模型名 */
  | 'needs_input'
  /** 致命：熔断整队，换模型继续 */
  | 'fatal'

export class AdapterError extends Error {
  readonly kind: FailureKind
  readonly status?: number
  readonly code?: string
  /** 建议的重试等待（来自 Retry-After） */
  readonly retryAfterMs?: number
  readonly body?: string

  constructor(init: {
    message: string
    kind: FailureKind
    status?: number
    code?: string
    retryAfterMs?: number
    body?: string
  }) {
    super(init.message)
    this.name = 'AdapterError'
    this.kind = init.kind
    this.status = init.status
    this.code = init.code
    this.retryAfterMs = init.retryAfterMs
    this.body = init.body
  }
}

export function isRetryable(e: unknown): boolean {
  return e instanceof AdapterError && e.kind === 'retryable'
}

// ---------- 通道与模型 ----------

export interface ConnectionConfig {
  /** 库里 connection.id，未落库时为空 */
  id?: number
  name: string
  protocol: Protocol
  baseUrl: string
  authKind: 'bearer' | 'custom-header' | 'none'
  /** authKind = custom-header 时的头名 */
  authHeader?: string
  extraHeaders?: Record<string, string>
  /** 凭据库里的键名 —— 绝不存明文 key */
  credentialRef?: string
}

export interface ModelConfig {
  id?: number
  name: string
  /** 传给 API 的 model 字段 */
  modelId: string
  modelVersion?: string
  kind: ModelKind
  capability: ModelCapability
  pricing?: Pricing
}

/** 凭据解析：W16 只依赖这个接口，具体实现（OS 凭据管理器）由 W8 提供 */
export interface CredentialResolver {
  resolve(credentialRef: string): Promise<string | null>
}

/** 测试与本地开发用的最简实现：从环境变量读 */
export function envCredentialResolver(prefix = 'WORKBENCH_KEY_'): CredentialResolver {
  return {
    async resolve(ref) {
      const key = prefix + ref.replace(/[^A-Za-z0-9]+/g, '_').toUpperCase()
      return process.env[key] ?? null
    },
  }
}

// ---------- LLM ----------

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface ChatRequest {
  messages: ChatMessage[]
  temperature?: number
  maxTokens?: number
  /** 要求返回 JSON 对象（拆镜方案解析用） */
  json?: boolean
  timeoutMs?: number
}

export interface TokenUsage {
  inputTokens: number
  outputTokens: number
}

export interface ChatResult {
  text: string
  usage?: TokenUsage
  elapsedMs: number
  /** 原始响应，便于排障；不入库 */
  raw?: unknown
}

export interface LlmAdapter {
  readonly protocol: Protocol
  chat(model: ModelConfig, req: ChatRequest): Promise<ChatResult>
  /** 拉模型列表（部分网关支持） */
  listModels?(): Promise<string[]>
}

// ---------- 图 / 视频 ----------

export interface ImageRequest {
  prompt: string
  /** 参考图（URL 或 data URI） */
  referenceImages?: string[]
  width?: number
  height?: number
  seed?: number
  extra?: Record<string, unknown>
  timeoutMs?: number
}

export interface ImageResult {
  /** 图片 URL 或 data URI */
  images: string[]
  elapsedMs: number
  raw?: unknown
}

export interface VideoRequest {
  prompt: string
  image?: string
  /** 台词 —— 视频模型负责念出来 */
  dialogue?: string
  durationSec: number
  /** 角色音色：样本或描述，由用户选型时的能力矩阵决定怎么用 */
  voiceSample?: string
  voiceDescription?: string
  extra?: Record<string, unknown>
  timeoutMs?: number
}

export interface VideoResult {
  videos: string[]
  /** 是否自带音轨（我们的硬约束：音频是视频模型的输出） */
  hasAudio: boolean
  elapsedMs: number
  raw?: unknown
}

export interface ImageAdapter {
  readonly protocol: Protocol
  generate(model: ModelConfig, req: ImageRequest): Promise<ImageResult>
}

export interface VideoAdapter {
  readonly protocol: Protocol
  generate(model: ModelConfig, req: VideoRequest): Promise<VideoResult>
}
