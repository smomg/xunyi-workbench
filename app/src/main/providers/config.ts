/**
 * 服务商 / 模型配置 —— 存 `<dataDir>/providers.json`。
 *
 * UI-13 口径（讨论20 R-017 / R-018）：
 *   · 服务商与模型是**应用级配置**，不复制进项目库；
 *   · API Key 只进 SecretStore，本文件只存 `credentialRef`（键名），永不存明文；
 *   · 模型能力只能来自适配器定义 / 服务商可验证信息 / 用户手动配置并验证，
 *     **绝不按模型名称推断**（R-017）。
 *
 * 文件形态 v2（providers[] + models[]）：
 *   {
 *     "version": 2,
 *     "providers": [ { id, name, type, baseUrl, authType, credentialRef, ... } ],
 *     "models":    [ { providerId, modelId, displayName, kind, capabilities, ... } ],
 *     "defaults":  { "image": { providerId, modelId } | null,
 *                    "video": { providerId, modelId } | null }
 *   }
 *
 * 兼容 v1（单 provider 结构 `{ "openai-image": { baseUrl, model, imageSize } }`）：
 * 读到 v1 自动迁移成 v2；`getProviderConfig` / `saveProviderConfig` 仍是旧形状的
 * 兼容出口，openai-image 适配器不需要改。
 *
 * 纯文件 IO：不碰网络、不碰 electron、不碰数据库。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getAppMeta } from '../app-meta.ts'
import mainI18n from '../i18n.ts'

export const PROVIDERS_FILE = 'providers.json'
export const PROVIDERS_VERSION = 2

export const OPENAI_IMAGE_PROVIDER_ID = 'openai-image'
/** SecretStore 里的默认键名 —— 界面上只显示掩码，读不回明文 */
export const OPENAI_IMAGE_API_KEY_REF = 'provider.openai-image.apiKey'
export const DEFAULT_IMAGE_SIZE = '1024x1024'
export const DEFAULT_TIMEOUT_MS = 120_000

export type ProviderType = 'openai-image' | 'openai-compatible' | 'vylai-queue'
export type AuthType = 'bearer' | 'none'

/**
 * 服务商类型规范化：**只有登记过的类型才认**，其它非法值一律回落 `openai-compatible`
 * （旧数据里出现未知 type 时不能把服务商读丢）。
 */
export function normalizeProviderType(raw: unknown): ProviderType {
  return raw === 'openai-image' || raw === 'vylai-queue' ? raw : 'openai-compatible'
}

export type ModelKind = 'image' | 'video'

/** UI-13 服务商状态 6 种（`界面设计讨论14.txt:207-216`） */
export type ProviderStatus =
  | 'unconfigured'
  | 'untested'
  | 'connected'
  | 'failed'
  | 'incomplete'
  | 'unavailable'

/** UI-13 模型状态 6 种（`界面设计讨论14.txt:609-616`） */
export type ModelStatus =
  | 'unverified'
  | 'available'
  | 'unavailable'
  | 'incomplete'
  | 'provider_error'
  | 'disabled'

/**
 * 连接测试错误类别（8 类 + 超时；`界面设计讨论14.txt:406-425`）。
 * 任务书要求「成功 / 失败 / 超时」三分类，这里保留文档的细分，超时单列。
 */
export type ConnectionCategory =
  | 'ok'
  | 'auth'
  | 'network'
  | 'rejected'
  | 'rate_limit'
  | 'unavailable'
  | 'unsupported'
  | 'timeout'
  | 'unknown'

export interface ModelCapabilities {
  textToImage: boolean
  imageToImage: boolean
  textToVideo: boolean
  imageToVideo: boolean
  multiReference: boolean
  firstLastFrame: boolean
  localEdit: boolean
  audio: boolean
  aspectRatios: string[]
  sizes: string[]
  resolutions: string[]
  durationsSec: number[]
  /**
   * 已废弃：不再作为「一次候选数」能力暴露给界面。
   * 保留只为兼容旧 providers.json / 旧数据；缺失或非法时按 1 读取，生成时不再据此限制张数。
   */
  candidateCount: number
  costEstimate: boolean
}

export interface ProviderLastTest {
  ok: boolean
  category: ConnectionCategory
  message: string
  latencyMs: number
  at: number
}

export interface ProviderRecord {
  id: string
  name: string
  type: ProviderType
  baseUrl: string
  authType: AuthType
  credentialRef: string
  /** 默认模型（图片），只在没有 defaults.image 时作为兼容兜底 */
  defaultModelId: string | null
  /** U13-08：备注（UI-13 §5.5；只作说明） */
  note: string
  timeoutMs: number
  extraHeaders?: Record<string, string>
  /** 是否声明支持局部优化（/images/edits）；未声明 = false */
  supportsInpaint?: boolean
  createdAt: number
  updatedAt: number
  lastTest: ProviderLastTest | null
}

export interface ModelRecord {
  providerId: string
  modelId: string
  displayName: string
  kind: ModelKind
  capabilities: ModelCapabilities
  /** 用户手动把模型停用后不再出现在工作区可选列表（`界面设计讨论14.txt:626-633`） */
  disabled: boolean
  capabilitySource: 'adapter' | 'manual'
  /** 只有经过「校验能力」才为 true；之前界面必须显示「手动配置，尚未验证」 */
  capabilityVerified: boolean
  verifiedAt: number | null
  note: string
  createdAt: number
  updatedAt: number
}

export interface DefaultModelRef {
  providerId: string
  modelId: string
}

export interface ProviderDefaults {
  image: DefaultModelRef | null
  video: DefaultModelRef | null
}

export interface ProviderStoreFile {
  version: number
  providers: ProviderRecord[]
  models: ModelRecord[]
  defaults: ProviderDefaults
}

/**
 * openai-image 适配器读的旧形状。
 * 新增字段全部可选，老测试 / 老调用不用改。
 */
export interface OpenAIImageConfig {
  baseUrl: string
  model: string
  imageSize?: string
  /** 额外请求头（如网关需要的组织号）；值不许放密钥 */
  extraHeaders?: Record<string, string>
  timeoutMs?: number
  /** 适配器实例对应哪个服务商（多服务商时区分） */
  providerId?: string
  /** 凭据键名（provider.<id>.apiKey） */
  credentialRef?: string
  /** 认证方式：none = 本地/内网服务不需要 Key */
  authType?: AuthType
  /**
   * 服务商声明支持局部优化（`POST /images/edits`）。
   * **必须显式声明**才启用；未声明时适配器对 inpaint 请求返回 unsupported（R-017）。
   */
  supportsInpaint?: boolean
}

export type ProviderConfig = OpenAIImageConfig

const ID_RE = /^[A-Za-z0-9._-]{1,64}$/
const SIZE_RE = /^\d{2,5}x\d{2,5}$/
const RATIO_RE = /^\d{1,3}:\d{1,3}$/

function dataDirOf(dir?: string): string {
  const base = dir ?? getAppMeta().dataDir
  if (!base) throw new Error(mainI18n.t('mainProviders.config.noDataDir'))
  return base
}

/** providers.json 的绝对路径（配置界面/排障会显示它） */
export function providersFile(dir?: string): string {
  return join(dataDirOf(dir), PROVIDERS_FILE)
}

function now(): number {
  return Date.now()
}

function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '')
  return h === 'localhost' || h === '127.0.0.1' || h === '::1'
}

/**
 * API 地址校验（`界面设计讨论14.txt:284-293`）：
 * 只允许 http/https；非本机地址必须 HTTPS（本机服务由适配器单独放行）。
 */
export function assertSafeBaseUrl(raw: string): string {
  const value = String(raw ?? '').trim()
  if (!value) throw new Error(mainI18n.t('mainProviders.config.baseUrlEmpty'))
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(mainI18n.t('mainProviders.config.baseUrlInvalid', { value }))
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(mainI18n.t('mainProviders.config.baseUrlProtocol', { value }))
  }
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
    throw new Error(mainI18n.t('mainProviders.config.baseUrlHttps', { value }))
  }
  if (!url.hostname) throw new Error(mainI18n.t('mainProviders.config.baseUrlMissingHost', { value }))
  return value.replace(/\/+$/, '')
}

function asHeaders(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' && v.trim()) out[k] = v
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function normalizeTimeout(raw: unknown): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TIMEOUT_MS
  return Math.min(Math.max(Math.floor(n), 1_000), 600_000)
}

/**
 * 归一 + 校验旧形状：不合法的配置**明确报错**，不静默用默认值顶上。
 * 返回的 baseUrl 去掉末尾斜杠，imageSize 缺省补 1024x1024。
 */
export function normalizeProviderConfig(raw: unknown): OpenAIImageConfig {
  const o = (raw ?? {}) as Record<string, unknown>
  const baseUrl = assertSafeBaseUrl(String(o.baseUrl ?? ''))
  const model = typeof o.model === 'string' ? o.model.trim() : ''
  if (!model) throw new Error(mainI18n.t('mainProviders.config.modelEmpty'))

  const imageSizeRaw = typeof o.imageSize === 'string' ? o.imageSize.trim() : ''
  const imageSize = imageSizeRaw || DEFAULT_IMAGE_SIZE
  if (!SIZE_RE.test(imageSize)) {
    throw new Error(mainI18n.t('mainProviders.config.sizeFormat', { size: imageSize }))
  }

  const extraHeaders = asHeaders(o.extraHeaders)
  const timeoutMs = o.timeoutMs === undefined ? undefined : normalizeTimeout(o.timeoutMs)
  const providerId = typeof o.providerId === 'string' && ID_RE.test(o.providerId)
    ? o.providerId
    : undefined
  const credentialRef = typeof o.credentialRef === 'string' && ID_RE.test(o.credentialRef)
    ? o.credentialRef
    : undefined
  const authType: AuthType | undefined = o.authType === 'none' ? 'none' : undefined
  const supportsInpaint = o.supportsInpaint === true
  return {
    baseUrl,
    model,
    imageSize,
    ...(extraHeaders ? { extraHeaders } : {}),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(providerId ? { providerId } : {}),
    ...(credentialRef ? { credentialRef } : {}),
    ...(authType ? { authType } : {}),
    ...(supportsInpaint ? { supportsInpaint: true } : {}),
  }
}

function bool(v: unknown, fallback = false): boolean {
  return typeof v === 'boolean' ? v : fallback
}

function strArray(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  const out: string[] = []
  for (const item of v) {
    if (typeof item !== 'string') continue
    const s = item.trim()
    if (s && !out.includes(s)) out.push(s)
  }
  return out
}

function numArray(v: unknown): number[] {
  if (!Array.isArray(v)) return []
  const out: number[] = []
  for (const item of v) {
    const n = Number(item)
    if (!Number.isFinite(n) || n <= 0) continue
    if (!out.includes(n)) out.push(n)
  }
  return out.sort((a, b) => a - b)
}

export function emptyCapabilities(_kind: ModelKind = 'image'): ModelCapabilities {
  return {
    textToImage: false,
    imageToImage: false,
    textToVideo: false,
    imageToVideo: false,
    multiReference: false,
    firstLastFrame: false,
    localEdit: false,
    audio: false,
    aspectRatios: [],
    sizes: [],
    resolutions: [],
    durationsSec: [],
    // 已废弃的兼容字段：固定 1；张数由工具层拆成单图请求，不受它限制
    candidateCount: 1,
    costEstimate: false,
  }
}

function normalizeCapabilities(raw: unknown): ModelCapabilities {
  const o = (raw ?? {}) as Record<string, unknown>
  return {
    textToImage: bool(o.textToImage),
    imageToImage: bool(o.imageToImage),
    textToVideo: bool(o.textToVideo),
    imageToVideo: bool(o.imageToVideo),
    multiReference: bool(o.multiReference),
    firstLastFrame: bool(o.firstLastFrame),
    localEdit: bool(o.localEdit),
    audio: bool(o.audio),
    aspectRatios: strArray(o.aspectRatios),
    sizes: strArray(o.sizes),
    resolutions: strArray(o.resolutions),
    durationsSec: numArray(o.durationsSec),
    candidateCount: Number.isInteger(Number(o.candidateCount)) && Number(o.candidateCount) > 0
      ? Math.min(Number(o.candidateCount), 64)
      : 1,
    costEstimate: bool(o.costEstimate),
  }
}

function adapterImageCapabilities(imageSize: string, supportsInpaint = false): ModelCapabilities {
  // 能力来自**适配器定义**（R-017 第 1 类），不是从模型名猜的
  const g = (() => {
    const m = /^(\d+)x(\d+)$/.exec(imageSize)
    if (!m) return null
    const w = Number(m[1])
    const h = Number(m[2])
    if (!w || !h) return null
    const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))
    const d = gcd(w, h)
    return `${w / d}:${h / d}`
  })()
  return {
    ...emptyCapabilities('image'),
    textToImage: true,
    // 局部编辑能力只来自服务商显式声明（R-017：不按模型名推断）
    localEdit: supportsInpaint,
    sizes: [imageSize],
    aspectRatios: g ? [g] : [],
    // 已废弃的兼容字段：不再声明「一次 4 张」这种模型能力
    candidateCount: 1,
  }
}

function normalizeProvider(raw: unknown): ProviderRecord | null {
  const o = (raw ?? {}) as Record<string, unknown>
  const id = typeof o.id === 'string' ? o.id.trim() : ''
  if (!ID_RE.test(id)) return null
  const type: ProviderType = normalizeProviderType(o.type)
  let baseUrl = ''
  try {
    baseUrl = assertSafeBaseUrl(String(o.baseUrl ?? ''))
  } catch {
    baseUrl = typeof o.baseUrl === 'string' ? o.baseUrl.trim() : ''
  }
  const authType: AuthType = o.authType === 'none' ? 'none' : 'bearer'
  const credentialRef = typeof o.credentialRef === 'string' && ID_RE.test(o.credentialRef)
    ? o.credentialRef
    : `provider.${id}.apiKey`
  const defaultModelId = typeof o.defaultModelId === 'string' && o.defaultModelId.trim()
    ? o.defaultModelId.trim()
    : null
  const lastTestRaw = o.lastTest as Record<string, unknown> | null | undefined
  const lastTest: ProviderLastTest | null = lastTestRaw && typeof lastTestRaw === 'object'
    ? {
      ok: bool(lastTestRaw.ok),
      category: typeof lastTestRaw.category === 'string'
        ? (lastTestRaw.category as ConnectionCategory)
        : 'unknown',
      message: typeof lastTestRaw.message === 'string' ? lastTestRaw.message : '',
      latencyMs: Number(lastTestRaw.latencyMs ?? 0) || 0,
      at: Number(lastTestRaw.at ?? 0) || 0,
    }
    : null
  const extraHeaders = asHeaders(o.extraHeaders)
  return {
    id,
    name: typeof o.name === 'string' && o.name.trim() ? o.name.trim() : id,
    type,
    baseUrl,
    authType,
    credentialRef,
    defaultModelId,
    note: typeof o.note === 'string' ? o.note : '',
    timeoutMs: normalizeTimeout(o.timeoutMs),
    ...(extraHeaders ? { extraHeaders } : {}),
    ...(o.supportsInpaint === true ? { supportsInpaint: true } : {}),
    createdAt: Number(o.createdAt ?? 0) || now(),
    updatedAt: Number(o.updatedAt ?? 0) || now(),
    lastTest,
  }
}

function normalizeModel(raw: unknown): ModelRecord | null {
  const o = (raw ?? {}) as Record<string, unknown>
  const providerId = typeof o.providerId === 'string' ? o.providerId.trim() : ''
  const modelId = typeof o.modelId === 'string' ? o.modelId.trim() : ''
  if (!ID_RE.test(providerId) || !modelId) return null
  const kind: ModelKind = o.kind === 'video' ? 'video' : 'image'
  const source = o.capabilitySource === 'adapter' ? 'adapter' : 'manual'
  return {
    providerId,
    modelId,
    displayName: typeof o.displayName === 'string' && o.displayName.trim()
      ? o.displayName.trim()
      : modelId,
    kind,
    capabilities: normalizeCapabilities(o.capabilities),
    disabled: bool(o.disabled),
    capabilitySource: source,
    capabilityVerified: bool(o.capabilityVerified),
    verifiedAt: o.verifiedAt === null || o.verifiedAt === undefined ? null : Number(o.verifiedAt) || null,
    note: typeof o.note === 'string' ? o.note : '',
    createdAt: Number(o.createdAt ?? 0) || now(),
    updatedAt: Number(o.updatedAt ?? 0) || now(),
  }
}

function emptyStore(): ProviderStoreFile {
  return { version: PROVIDERS_VERSION, providers: [], models: [], defaults: { image: null, video: null } }
}

function defaultRef(raw: unknown): DefaultModelRef | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const providerId = typeof o.providerId === 'string' ? o.providerId.trim() : ''
  const modelId = typeof o.modelId === 'string' ? o.modelId.trim() : ''
  if (!providerId || !modelId) return null
  return { providerId, modelId }
}

/** v1 单 provider 结构 → v2；未知字段不丢（原样不写回，等下一次保存转正） */
function migrateLegacy(raw: Record<string, unknown>): ProviderStoreFile {
  const store = emptyStore()
  for (const [id, value] of Object.entries(raw)) {
    if (id === 'version' || id === 'providers' || id === 'models' || id === 'defaults') continue
    if (!ID_RE.test(id)) continue
    let config: OpenAIImageConfig
    try {
      config = normalizeProviderConfig(value)
    } catch {
      continue
    }
    const t = now()
    const credentialRef = `provider.${id}.apiKey`
    store.providers.push({
      id,
      name: id === OPENAI_IMAGE_PROVIDER_ID
        ? mainI18n.t('mainProviders.providerNames.openaiImage')
        : id,
      type: id === OPENAI_IMAGE_PROVIDER_ID ? 'openai-image' : 'openai-compatible',
      baseUrl: config.baseUrl,
      authType: 'bearer',
      credentialRef,
      defaultModelId: config.model,
      note: '',
      timeoutMs: config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      ...(config.extraHeaders ? { extraHeaders: config.extraHeaders } : {}),
      ...(config.supportsInpaint ? { supportsInpaint: true } : {}),
      createdAt: t,
      updatedAt: t,
      lastTest: null,
    })
    store.models.push({
      providerId: id,
      modelId: config.model,
      displayName: config.model,
      kind: 'image',
      capabilities: adapterImageCapabilities(config.imageSize ?? DEFAULT_IMAGE_SIZE, config.supportsInpaint === true),
      disabled: false,
      capabilitySource: 'adapter',
      capabilityVerified: true,
      verifiedAt: t,
      note: '',
      createdAt: t,
      updatedAt: t,
    })
    if (!store.defaults.image) store.defaults.image = { providerId: id, modelId: config.model }
  }
  return store
}

function normalizeStore(raw: unknown): ProviderStoreFile {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyStore()
  const o = raw as Record<string, unknown>
  if (o.version === PROVIDERS_VERSION || Array.isArray(o.providers) || Array.isArray(o.models)) {
    const store = emptyStore()
    const providers = Array.isArray(o.providers) ? o.providers : []
    const models = Array.isArray(o.models) ? o.models : []
    for (const p of providers) {
      const rec = normalizeProvider(p)
      if (rec && !store.providers.some((x) => x.id === rec.id)) store.providers.push(rec)
    }
    for (const m of models) {
      const rec = normalizeModel(m)
      if (!rec) continue
      if (!store.providers.some((p) => p.id === rec.providerId)) continue
      if (store.models.some((x) => x.providerId === rec.providerId && x.modelId === rec.modelId)) continue
      store.models.push(rec)
    }
    const defaults = (o.defaults ?? {}) as Record<string, unknown>
    store.defaults.image = defaultRef(defaults.image)
    store.defaults.video = defaultRef(defaults.video)
    // 悬空默认 → 丢弃（不自动换一个，R-017 / UI-13）
    for (const kind of ['image', 'video'] as const) {
      const ref = store.defaults[kind]
      if (!ref) continue
      const hit = store.models.find((m) => m.providerId === ref.providerId && m.modelId === ref.modelId && m.kind === kind)
      if (!hit) store.defaults[kind] = null
    }
    return store
  }
  return migrateLegacy(o)
}

/** 读整份配置（v1 自动迁移；坏 JSON 返回空，不拦应用启动） */
export function readProviderStore(dir?: string): ProviderStoreFile {
  const file = providersFile(dir)
  if (!existsSync(file)) return emptyStore()
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    return normalizeStore(parsed)
  } catch {
    // 文件坏了不能拦住应用；保留原文件，下次保存会覆盖 —— 排查时能看见
    return emptyStore()
  }
}

/** 原子写：先落 .tmp 再 rename，避免断电留半截文件 */
export function writeProviderStore(store: ProviderStoreFile, dir?: string): void {
  const file = providersFile(dir)
  mkdirSync(dirname(file), { recursive: true })
  const out: ProviderStoreFile = {
    version: PROVIDERS_VERSION,
    providers: store.providers,
    models: store.models,
    defaults: store.defaults,
  }
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, JSON.stringify(out, null, 2) + '\n', 'utf8')
  renameSync(tmp, file)
}

/**
 * 服务商当前生效的图片模型：默认模型优先，否则第一个启用的图片模型。
 * 适配器的模型能力（含全部尺寸）都以它为准。
 */
function pickedImageModelOf(
  store: ProviderStoreFile,
  provider: ProviderRecord,
): ModelRecord | null {
  const models = store.models.filter((m) => m.providerId === provider.id && m.kind === 'image' && !m.disabled)
  if (models.length === 0) return null
  return (
    (provider.defaultModelId
      ? models.find((m) => m.modelId === provider.defaultModelId)
      : undefined) ?? models[0] ?? null
  )
}

/**
 * 模型能力里登记的全部图片尺寸（能力清单，不是只取第一个）。
 * 空数组 = 用户没登记，适配器按自己的默认尺寸；已登记的 800x1424 等必须全部可用。
 */
export function imageSizesOf(store: ProviderStoreFile, provider: ProviderRecord): string[] {
  const picked = pickedImageModelOf(store, provider)
  if (!picked) return []
  return picked.capabilities.sizes.filter((s) => SIZE_RE.test(s))
}

/** provider 记录 → 旧形状配置（openai-image 适配器/旧调用读这个） */
export function legacyConfigOf(
  store: ProviderStoreFile,
  provider: ProviderRecord,
): OpenAIImageConfig | null {
  const picked = pickedImageModelOf(store, provider)
  if (!provider.baseUrl || !picked) return null
  const imageSize = picked.capabilities.sizes[0] ?? DEFAULT_IMAGE_SIZE
  try {
    return normalizeProviderConfig({
      baseUrl: provider.baseUrl,
      model: picked.modelId,
      imageSize,
      ...(provider.extraHeaders ? { extraHeaders: provider.extraHeaders } : {}),
      timeoutMs: provider.timeoutMs,
      providerId: provider.id,
      credentialRef: provider.credentialRef,
      ...(provider.authType === 'none' ? { authType: 'none' as const } : {}),
      ...(provider.supportsInpaint ? { supportsInpaint: true } : {}),
    })
  } catch {
    return null
  }
}

/** 读一个服务商的旧形状配置；没有/不合法 → null（界面显示空表单） */
export function getProviderConfig(
  providerId: string = OPENAI_IMAGE_PROVIDER_ID,
  dir?: string,
): OpenAIImageConfig | null {
  const store = readProviderStore(dir)
  const provider = store.providers.find((p) => p.id === providerId)
  if (!provider) return null
  return legacyConfigOf(store, provider)
}

function providerIdOfLegacy(providerId: string): string {
  const id = providerId.trim()
  if (!ID_RE.test(id)) {
    throw new Error(mainI18n.t('mainProviders.config.providerIdInvalid', { providerId }))
  }
  return id
}

function modelRecordOf(providerId: string, config: OpenAIImageConfig): ModelRecord {
  const t = now()
  return {
    providerId,
    modelId: config.model,
    displayName: config.model,
    kind: 'image',
    capabilities: adapterImageCapabilities(config.imageSize ?? DEFAULT_IMAGE_SIZE, config.supportsInpaint === true),
    disabled: false,
    capabilitySource: 'adapter',
    capabilityVerified: true,
    verifiedAt: t,
    note: '',
    createdAt: t,
    updatedAt: t,
  }
}

/**
 * 保存一个服务商的旧形状配置（兼容入口）：校验后合并写回 v2，其它服务商不动。
 * **不存 API Key** —— 那是 SecretStore 的事。
 */
export function saveProviderConfig(
  providerId: string,
  config: unknown,
  dir?: string,
): OpenAIImageConfig {
  const id = providerIdOfLegacy(providerId)
  const normalized = normalizeProviderConfig(config)
  const store = readProviderStore(dir)
  let provider = store.providers.find((p) => p.id === id)
  const t = now()
  if (!provider) {
    provider = {
      id,
      name: id === OPENAI_IMAGE_PROVIDER_ID
        ? mainI18n.t('mainProviders.providerNames.openaiImage')
        : id,
      type: id === OPENAI_IMAGE_PROVIDER_ID ? 'openai-image' : 'openai-compatible',
      baseUrl: normalized.baseUrl,
      authType: 'bearer',
      credentialRef: `provider.${id}.apiKey`,
      defaultModelId: normalized.model,
      note: '',
      timeoutMs: normalized.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      ...(normalized.supportsInpaint ? { supportsInpaint: true } : {}),
      createdAt: t,
      updatedAt: t,
      lastTest: null,
    }
    store.providers.push(provider)
  } else {
    const connectionChanged = provider.baseUrl !== normalized.baseUrl
    provider.baseUrl = normalized.baseUrl
    provider.defaultModelId = normalized.model
    if (normalized.timeoutMs !== undefined) provider.timeoutMs = normalized.timeoutMs
    if (normalized.extraHeaders) provider.extraHeaders = normalized.extraHeaders
    // 未声明 = 不支持；显式 false 也写回（避免旧值残留）
    if (normalized.supportsInpaint) provider.supportsInpaint = true
    else delete provider.supportsInpaint
    provider.updatedAt = t
    if (connectionChanged) provider.lastTest = null
  }
  const existing = store.models.find((m) => m.providerId === id && m.modelId === normalized.model)
  if (existing) {
    existing.kind = 'image'
    existing.capabilities = {
      ...existing.capabilities,
      sizes: [normalized.imageSize ?? DEFAULT_IMAGE_SIZE],
      localEdit: normalized.supportsInpaint === true,
    }
    existing.updatedAt = t
  } else {
    store.models.push(modelRecordOf(id, normalized))
  }
  if (!store.defaults.image || !store.models.some(
    (m) => m.providerId === store.defaults.image?.providerId && m.modelId === store.defaults.image?.modelId,
  )) {
    store.defaults.image = { providerId: id, modelId: normalized.model }
  }
  writeProviderStore(store, dir)
  return normalized
}

// ---------------------------------------------------------------------------
// 服务商 / 模型 CRUD（界面与测试直接调这些，不经过 IPC）
// ---------------------------------------------------------------------------

export interface CreateProviderInput {
  name: string
  type: ProviderType
  baseUrl: string
  authType: AuthType
  /** U13-08：备注，最长 500 字符 */
  note?: string
  defaultModelId?: string | null
  timeoutMs?: number
  extraHeaders?: Record<string, string>
  /** 声明支持局部优化（/images/edits）；不传 = 保持原值 / false */
  supportsInpaint?: boolean
}

export type UpdateProviderInput = Partial<CreateProviderInput>

function validateProviderInput(input: CreateProviderInput, existing?: ProviderRecord): {
  name: string
  type: ProviderType
  baseUrl: string
  authType: AuthType
  note: string
  defaultModelId: string | null
  timeoutMs: number
  extraHeaders?: Record<string, string>
  supportsInpaint?: boolean
} {
  const name = String(input.name ?? '').trim()
  if (!name) throw new Error(mainI18n.t('mainProviders.config.nameEmpty'))
  if (name.length > 100) throw new Error(mainI18n.t('mainProviders.config.nameTooLong'))
  const type: ProviderType = normalizeProviderType(input.type)
  const baseUrl = assertSafeBaseUrl(String(input.baseUrl ?? ''))
  const authType: AuthType = input.authType === 'none' ? 'none' : 'bearer'
  const note = input.note === undefined ? (existing?.note ?? '') : String(input.note).trim()
  if (note.length > 500) throw new Error(mainI18n.t('mainProviders.config.noteTooLong'))
  const defaultModelId = input.defaultModelId === undefined
    ? (existing?.defaultModelId ?? null)
    : (input.defaultModelId?.trim() || null)
  const timeoutMs = input.timeoutMs === undefined
    ? (existing?.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    : normalizeTimeout(input.timeoutMs)
  const extraHeaders = input.extraHeaders === undefined
    ? existing?.extraHeaders
    : asHeaders(input.extraHeaders)
  const supportsInpaint = input.supportsInpaint === undefined
    ? (existing?.supportsInpaint === true)
    : input.supportsInpaint === true
  return {
    name, type, baseUrl, authType, note, defaultModelId, timeoutMs,
    ...(extraHeaders ? { extraHeaders } : {}),
    ...(supportsInpaint ? { supportsInpaint: true } : {}),
  }
}

let idSeq = 0
function newProviderId(taken: Set<string>): string {
  for (;;) {
    idSeq += 1
    const id = `p${Date.now().toString(36)}${idSeq.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`
    if (ID_RE.test(id) && !taken.has(id)) return id
  }
}

export function listProviderRecords(dir?: string): ProviderRecord[] {
  return readProviderStore(dir).providers.slice().sort((a, b) => a.createdAt - b.createdAt)
}

export function getProviderRecord(id: string, dir?: string): ProviderRecord | null {
  return readProviderStore(dir).providers.find((p) => p.id === id) ?? null
}

export function createProvider(input: CreateProviderInput, dir?: string): ProviderRecord {
  const store = readProviderStore(dir)
  const fields = validateProviderInput(input)
  const t = now()
  const record: ProviderRecord = {
    id: newProviderId(new Set(store.providers.map((p) => p.id))),
    ...fields,
    credentialRef: '',
    createdAt: t,
    updatedAt: t,
    lastTest: null,
  }
  record.credentialRef = `provider.${record.id}.apiKey`
  store.providers.push(record)
  writeProviderStore(store, dir)
  return record
}

export function updateProvider(id: string, input: UpdateProviderInput, dir?: string): ProviderRecord {
  const store = readProviderStore(dir)
  const existing = store.providers.find((p) => p.id === id)
  if (!existing) {
    throw new Error(mainI18n.t('mainProviders.common.providerNotFound', { id }))
  }
  const fields = validateProviderInput({
    name: input.name ?? existing.name,
    type: input.type ?? existing.type,
    baseUrl: input.baseUrl ?? existing.baseUrl,
    authType: input.authType ?? existing.authType,
    note: input.note ?? existing.note,
    defaultModelId: input.defaultModelId,
    timeoutMs: input.timeoutMs,
    extraHeaders: input.extraHeaders,
    supportsInpaint: input.supportsInpaint,
  }, existing)
  const connectionChanged =
    fields.baseUrl !== existing.baseUrl ||
    fields.type !== existing.type ||
    fields.authType !== existing.authType
  Object.assign(existing, fields, {
    credentialRef: `provider.${existing.id}.apiKey`,
    updatedAt: now(),
    ...(connectionChanged ? { lastTest: null } : {}),
  })
  writeProviderStore(store, dir)
  return existing
}

export function removeProvider(id: string, options: { force?: boolean } = {}, dir?: string): {
  removed: boolean
  removedModels: number
} {
  const store = readProviderStore(dir)
  const provider = store.providers.find((p) => p.id === id)
  if (!provider) return { removed: false, removedModels: 0 }
  const models = store.models.filter((m) => m.providerId === id)
  const isDefault = store.defaults.image?.providerId === id || store.defaults.video?.providerId === id
  if ((models.length > 0 || isDefault) && !options.force) {
    const err = new Error(mainI18n.t('mainProviders.config.providerInUse'))
    ;(err as Error & { code?: string }).code = 'providerInUse'
    throw err
  }
  store.providers = store.providers.filter((p) => p.id !== id)
  store.models = store.models.filter((m) => m.providerId !== id)
  if (store.defaults.image?.providerId === id) store.defaults.image = null
  if (store.defaults.video?.providerId === id) store.defaults.video = null
  writeProviderStore(store, dir)
  return { removed: true, removedModels: models.length }
}

export interface CreateModelInput {
  providerId: string
  modelId: string
  displayName?: string
  kind: ModelKind
  note?: string
  capabilities?: Partial<ModelCapabilities>
}

export function listModelRecords(providerId?: string, dir?: string): ModelRecord[] {
  const models = readProviderStore(dir).models
  const filtered = providerId ? models.filter((m) => m.providerId === providerId) : models
  return filtered.slice().sort((a, b) =>
    a.providerId === b.providerId ? a.createdAt - b.createdAt : a.providerId.localeCompare(b.providerId))
}

export function getModelRecord(providerId: string, modelId: string, dir?: string): ModelRecord | null {
  return readProviderStore(dir).models.find(
    (m) => m.providerId === providerId && m.modelId === modelId,
  ) ?? null
}

function assertModelProvider(store: ProviderStoreFile, providerId: string): ProviderRecord {
  const provider = store.providers.find((p) => p.id === providerId)
  if (!provider) {
    throw new Error(mainI18n.t('mainProviders.common.providerNotFound', { id: providerId }))
  }
  return provider
}

export function createModel(input: CreateModelInput, dir?: string): ModelRecord {
  const store = readProviderStore(dir)
  assertModelProvider(store, input.providerId)
  const modelId = String(input.modelId ?? '').trim()
  if (!modelId) throw new Error(mainI18n.t('mainProviders.config.modelIdEmpty'))
  if (store.models.some((m) => m.providerId === input.providerId && m.modelId === modelId)) {
    throw new Error(mainI18n.t('mainProviders.config.modelIdExists', { modelId }))
  }
  const kind: ModelKind = input.kind === 'video' ? 'video' : 'image'
  const t = now()
  const record: ModelRecord = {
    providerId: input.providerId,
    modelId,
    displayName: String(input.displayName ?? '').trim() || modelId,
    kind,
    capabilities: {
      ...emptyCapabilities(kind),
      ...normalizeCapabilities({ ...emptyCapabilities(kind), ...(input.capabilities ?? {}) }),
    },
    disabled: false,
    capabilitySource: 'manual',
    capabilityVerified: false,
    verifiedAt: null,
    note: String(input.note ?? ''),
    createdAt: t,
    updatedAt: t,
  }
  store.models.push(record)
  writeProviderStore(store, dir)
  return record
}

export interface UpdateModelInput {
  providerId: string
  modelId: string
  displayName?: string
  kind?: ModelKind
  capabilities?: Partial<ModelCapabilities>
  disabled?: boolean
  note?: string
}

export function updateModel(input: UpdateModelInput, dir?: string): ModelRecord {
  const store = readProviderStore(dir)
  const record = store.models.find(
    (m) => m.providerId === input.providerId && m.modelId === input.modelId,
  )
  if (!record) {
    throw new Error(mainI18n.t('mainProviders.common.modelNotFound', {
      providerId: input.providerId,
      modelId: input.modelId,
    }))
  }
  if (input.displayName !== undefined) {
    const name = String(input.displayName).trim()
    record.displayName = name || record.modelId
  }
  if (input.kind !== undefined) record.kind = input.kind === 'video' ? 'video' : 'image'
  if (input.capabilities !== undefined) {
    record.capabilities = {
      ...record.capabilities,
      ...normalizeCapabilities({ ...record.capabilities, ...input.capabilities }),
    }
    // 能力被改动后旧验证结论作废（R-017：能力必须可追溯）
    record.capabilityVerified = false
    record.verifiedAt = null
  }
  if (input.disabled !== undefined) record.disabled = Boolean(input.disabled)
  if (input.note !== undefined) record.note = String(input.note)
  record.updatedAt = now()
  writeProviderStore(store, dir)
  return record
}

export function removeModel(providerId: string, modelId: string, dir?: string): { removed: boolean } {
  const store = readProviderStore(dir)
  const isDefault = (store.defaults.image && store.defaults.image.providerId === providerId && store.defaults.image.modelId === modelId) ||
    (store.defaults.video && store.defaults.video.providerId === providerId && store.defaults.video.modelId === modelId)
  if (isDefault) {
    const err = new Error(mainI18n.t('mainProviders.config.defaultModelInUse'))
    ;(err as Error & { code?: string }).code = 'defaultModel'
    throw err
  }
  const before = store.models.length
  store.models = store.models.filter((m) => !(m.providerId === providerId && m.modelId === modelId))
  if (store.models.length === before) return { removed: false }
  writeProviderStore(store, dir)
  return { removed: true }
}

export interface CapabilityCheck {
  ok: boolean
  errors: string[]
}

/** 能力自洽校验（结构校验，不是“服务商真的支持”的证明） */
export function checkCapabilities(kind: ModelKind, raw: Partial<ModelCapabilities>): CapabilityCheck {
  const cap = normalizeCapabilities({ ...emptyCapabilities(kind), ...raw })
  const errors: string[] = []
  if (kind === 'image') {
    if (cap.textToVideo || cap.imageToVideo) errors.push(mainI18n.t('mainProviders.capability.imageNoVideo'))
    if (cap.firstLastFrame) errors.push(mainI18n.t('mainProviders.capability.firstLastFrameOnlyVideo'))
    if (cap.audio) errors.push(mainI18n.t('mainProviders.capability.audioOnlyVideo'))
    if (cap.durationsSec.length > 0) errors.push(mainI18n.t('mainProviders.capability.imageNoDuration'))
    if (!cap.textToImage && !cap.imageToImage) errors.push(mainI18n.t('mainProviders.capability.imageNeedsGeneration'))
  } else {
    if (cap.textToImage || cap.imageToImage) errors.push(mainI18n.t('mainProviders.capability.videoNoImage'))
    if (cap.localEdit) errors.push(mainI18n.t('mainProviders.capability.localEditOnlyImage'))
    if (!cap.textToVideo && !cap.imageToVideo) errors.push(mainI18n.t('mainProviders.capability.videoNeedsGeneration'))
  }
  if (!Number.isInteger(cap.candidateCount) || cap.candidateCount < 1 || cap.candidateCount > 16) {
    errors.push(mainI18n.t('mainProviders.capability.candidateCountRange'))
  }
  for (const r of cap.aspectRatios) {
    if (!RATIO_RE.test(r)) errors.push(mainI18n.t('mainProviders.capability.ratioFormat', { ratio: r }))
  }
  for (const s of cap.sizes) {
    if (!SIZE_RE.test(s)) errors.push(mainI18n.t('mainProviders.capability.sizeFormat', { size: s }))
  }
  for (const r of cap.resolutions) {
    if (!r.trim()) errors.push(mainI18n.t('mainProviders.capability.resolutionEmpty'))
  }
  for (const d of cap.durationsSec) {
    if (!Number.isFinite(d) || d <= 0 || d > 600) {
      errors.push(mainI18n.t('mainProviders.capability.durationInvalid', { duration: d }))
    }
  }
  return { ok: errors.length === 0, errors }
}

/** 「校验能力」：把用户手动配置的能力做自洽校验，通过才标记已验证 */
export function verifyModel(providerId: string, modelId: string, dir?: string): {
  model: ModelRecord
  check: CapabilityCheck
} {
  const store = readProviderStore(dir)
  const record = store.models.find((m) => m.providerId === providerId && m.modelId === modelId)
  if (!record) {
    throw new Error(mainI18n.t('mainProviders.common.modelNotFound', { providerId, modelId }))
  }
  const check = checkCapabilities(record.kind, record.capabilities)
  if (!check.ok) return { model: record, check }
  record.capabilityVerified = true
  record.verifiedAt = now()
  record.updatedAt = now()
  writeProviderStore(store, dir)
  return { model: record, check }
}

export function getDefaults(dir?: string): ProviderDefaults {
  return readProviderStore(dir).defaults
}

/** 记住最近一次连接测试（状态刷新只认主动测试，不每次打开都请求服务商） */
export function setProviderLastTest(
  providerId: string,
  lastTest: ProviderLastTest | null,
  dir?: string,
): ProviderRecord {
  const store = readProviderStore(dir)
  const provider = store.providers.find((p) => p.id === providerId)
  if (!provider) {
    throw new Error(mainI18n.t('mainProviders.common.providerNotFound', { id: providerId }))
  }
  provider.lastTest = lastTest
  provider.updatedAt = now()
  writeProviderStore(store, dir)
  return provider
}

/**
 * 设 / 清默认模型。约束（UI-13 §9）：
 *   · 图片与视频各一个，互不影响；
 *   · 只能指向类型匹配、配置完整、服务商可用、能力满足基本要求的模型；
 *   · 不自动切换，不因删除/停用悄悄换一个。
 */
export function setDefaultModel(
  kind: ModelKind,
  ref: DefaultModelRef | null,
  dir?: string,
): ProviderDefaults {
  const store = readProviderStore(dir)
  if (ref === null) {
    store.defaults[kind] = null
    writeProviderStore(store, dir)
    return store.defaults
  }
  const providerId = String(ref.providerId ?? '').trim()
  const modelId = String(ref.modelId ?? '').trim()
  const provider = store.providers.find((p) => p.id === providerId)
  if (!provider) {
    throw new Error(mainI18n.t('mainProviders.common.providerNotFound', { id: providerId }))
  }
  const model = store.models.find((m) => m.providerId === providerId && m.modelId === modelId)
  if (!model) {
    throw new Error(mainI18n.t('mainProviders.common.modelNotFound', { providerId, modelId }))
  }
  if (model.kind !== kind) {
    throw new Error(mainI18n.t('mainProviders.config.modelTypeMismatch', {
      modelId,
      kind: model.kind,
    }))
  }
  if (model.disabled) throw new Error(mainI18n.t('mainProviders.config.modelDisabled'))
  const status = providerStatusOf(provider, store)
  if (status === 'unconfigured' || status === 'incomplete') {
    throw new Error(mainI18n.t('mainProviders.config.providerIncomplete'))
  }
  if (status === 'failed' || status === 'unavailable') {
    throw new Error(mainI18n.t('mainProviders.config.providerUnavailable'))
  }
  const check = checkCapabilities(model.kind, model.capabilities)
  if (!check.ok) {
    throw new Error(mainI18n.t('mainProviders.config.capabilityIncomplete', {
      errors: check.errors.join(mainI18n.t('mainProviders.separators.error')),
    }))
  }
  store.defaults[kind] = { providerId, modelId }
  writeProviderStore(store, dir)
  return store.defaults
}

/** 服务商状态推导（不存库，按凭据/配置/最近一次测试实时算） */
export function providerStatusOf(provider: ProviderRecord, store: ProviderStoreFile): ProviderStatus {
  if (!provider.baseUrl) return 'unconfigured'
  if (provider.authType === 'bearer' && !provider.credentialRef) return 'incomplete'
  if (provider.lastTest) {
    if (provider.lastTest.ok) return 'connected'
    if (provider.lastTest.category === 'unavailable') return 'unavailable'
    return 'failed'
  }
  // 有地址、没测过：还没有模型时属于「配置不完整」，有模型则「未测试」
  const models = store.models.filter((m) => m.providerId === provider.id)
  if (models.length === 0) return 'incomplete'
  return 'untested'
}

/** 模型状态推导 */
export function modelStatusOf(model: ModelRecord, store: ProviderStoreFile): ModelStatus {
  if (model.disabled) return 'disabled'
  const provider = store.providers.find((p) => p.id === model.providerId)
  if (!provider) return 'provider_error'
  const ps = providerStatusOf(provider, store)
  if (ps === 'unconfigured' || ps === 'incomplete') return 'incomplete'
  if (ps === 'failed') return 'unavailable'
  if (ps === 'unavailable') return 'provider_error'
  if (!model.capabilityVerified) return 'unverified'
  return 'available'
}

/** 给界面看的能力摘要（只用已登记能力，不猜） */
export function capabilitySummary(kind: ModelKind, cap: ModelCapabilities): string[] {
  const out: string[] = []
  if (kind === 'image') {
    if (cap.textToImage) out.push(mainI18n.t('mainProviders.capability.summary.textToImage'))
    if (cap.imageToImage) out.push(mainI18n.t('mainProviders.capability.summary.imageToImage'))
    if (cap.multiReference) out.push(mainI18n.t('mainProviders.capability.summary.multiReferenceImage'))
    if (cap.localEdit) out.push(mainI18n.t('mainProviders.capability.summary.localEdit'))
  } else {
    if (cap.textToVideo) out.push(mainI18n.t('mainProviders.capability.summary.textToVideo'))
    if (cap.imageToVideo) out.push(mainI18n.t('mainProviders.capability.summary.imageToVideo'))
    if (cap.multiReference) out.push(mainI18n.t('mainProviders.capability.summary.multiReferenceVideo'))
    if (cap.firstLastFrame) out.push(mainI18n.t('mainProviders.capability.summary.firstLastFrame'))
    if (cap.audio) out.push(mainI18n.t('mainProviders.capability.summary.audio'))
  }
  if (cap.aspectRatios.length > 0) {
    out.push(mainI18n.t('mainProviders.capability.summary.aspectRatio', {
      values: cap.aspectRatios.join('/'),
    }))
  }
  if (cap.sizes.length > 0) {
    out.push(mainI18n.t('mainProviders.capability.summary.sizes', {
      values: cap.sizes.join('/'),
    }))
  }
  if (cap.resolutions.length > 0) {
    out.push(mainI18n.t('mainProviders.capability.summary.resolutions', {
      values: cap.resolutions.join('/'),
    }))
  }
  if (cap.durationsSec.length > 0) {
    out.push(mainI18n.t('mainProviders.capability.summary.duration', {
      values: cap.durationsSec.join('/'),
    }))
  }
  // 候选数已废弃：不再出现在能力摘要 / 设置表格里（张数是工具层拆分）
  if (cap.costEstimate) out.push(mainI18n.t('mainProviders.capability.summary.costEstimate'))
  return out
}

/** 适配器运行时能力结构（types.ts 的 ModelCapability） */
export function toRuntimeCapability(
  providerId: string,
  model: ModelRecord,
): {
  providerId: string
  modelId: string
  kind: ModelKind
  textToImage: boolean
  imageToImage: boolean
  textToVideo: boolean
  imageToVideo: boolean
  multiReference: boolean
  firstLastFrame: boolean
  localEdit: boolean
  inpaint: boolean
  maskFormat?: string
  aspectRatios: string[]
  sizes: string[]
  durationsSec: number[]
  resolutions: string[]
  candidateCount: number
  audio: boolean
  costEstimate: boolean
} {
  return {
    providerId,
    modelId: model.modelId,
    kind: model.kind,
    textToImage: model.capabilities.textToImage,
    imageToImage: model.capabilities.imageToImage,
    textToVideo: model.capabilities.textToVideo,
    imageToVideo: model.capabilities.imageToVideo,
    multiReference: model.capabilities.multiReference,
    firstLastFrame: model.capabilities.firstLastFrame,
    localEdit: model.capabilities.localEdit,
    inpaint: model.capabilities.localEdit,
    ...(model.capabilities.localEdit ? { maskFormat: 'png' } : {}),
    aspectRatios: model.capabilities.aspectRatios,
    sizes: model.capabilities.sizes,
    durationsSec: model.capabilities.durationsSec,
    resolutions: model.capabilities.resolutions,
    candidateCount: model.capabilities.candidateCount,
    audio: model.capabilities.audio,
    costEstimate: model.capabilities.costEstimate,
  }
}
