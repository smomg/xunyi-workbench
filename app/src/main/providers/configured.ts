/**
 * 已配置服务商的注册 —— 启动时和设置保存后调。
 *
 * 配置来源：`<dataDir>/providers.json`（见 config.ts，v2 providers[] + models[]）
 * 密钥来源：SecretStore（每个服务商自己的 credentialRef）
 *
 * **没配置就不注册** —— 注册表里只有真实可用的适配器，job.create 不会
 * 把任务派给一个没有 baseUrl 的空壳。
 */

import { getSecretStore } from '../secrets/store.ts'
import {
  DEFAULT_IMAGE_SIZE,
  imageSizesOf,
  legacyConfigOf,
  OPENAI_IMAGE_PROVIDER_ID,
  readProviderStore,
  type OpenAIImageConfig,
  type ProviderRecord,
  type ProviderStoreFile,
} from './config.ts'
import { OpenAIImageAdapter } from './openai-image.ts'
import { VylaiQueueAdapter } from './vylai-queue.ts'
import { ArkVideoAdapter, CompositeProviderAdapter, videoProviderKind } from './ark-video.ts'
import { MiniMaxVideoAdapter } from './minimax-video.ts'
import type { ModelCapability, ProviderAdapter } from './types.ts'
import { registerProvider, unregisterProvider } from './registry.ts'

export interface RefreshOpenAIImageOptions {
  /** 测试注入；生产默认从 SecretStore 取 */
  getApiKey?: () => Promise<string | null>
  /** 测试注入短超时；生产默认 120s */
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

/**
 * 注册/刷新 openai-image 适配器（旧入口，行为不变）。
 * 返回是否注册成功；没有配置时会把旧适配器摘掉（避免用过期配置继续跑）。
 */
export function refreshOpenAIImageProvider(options: RefreshOpenAIImageOptions = {}): boolean {
  const store = readProviderStore()
  const provider = store.providers.find((p) => p.id === OPENAI_IMAGE_PROVIDER_ID) ?? null
  const config = provider ? legacyConfigOf(store, provider) : null
  if (!config) {
    unregisterProvider(OPENAI_IMAGE_PROVIDER_ID)
    return false
  }
  // 能力里登记的全部尺寸都交给适配器（不是只取第一个）；留空才回退适配器默认清单
  const sizes = provider ? imageSizesOf(store, provider) : []

  const ref = config.credentialRef ?? 'provider.openai-image.apiKey'
  const getApiKey =
    options.getApiKey ??
    (async (): Promise<string | null> => {
      const store = getSecretStore()
      return store.has(ref) ? store.get(ref) : null
    })

  registerProvider(
    new OpenAIImageAdapter({
      config,
      getApiKey,
      ...(sizes.length > 0 ? { supportedSizes: sizes } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    }),
  )
  return true
}

/** 还没有任何模型时也要能测试连接 / 拉模型列表：用占位模型名构造协议客户端（不用于生成） */
function fallbackConfigOf(provider: ProviderRecord): OpenAIImageConfig {
  return {
    baseUrl: provider.baseUrl,
    model: provider.defaultModelId ?? '(no-model)',
    imageSize: DEFAULT_IMAGE_SIZE,
    timeoutMs: provider.timeoutMs,
    providerId: provider.id,
    credentialRef: provider.credentialRef,
    ...(provider.extraHeaders ? { extraHeaders: provider.extraHeaders } : {}),
    ...(provider.authType === 'none' ? { authType: 'none' as const } : {}),
  }
}

/** 服务商的 API Key 解析器（生产走 SecretStore；测试可注入） */
function apiKeyGetterOf(provider: ProviderRecord): () => Promise<string | null> {
  return async (): Promise<string | null> => {
    if (provider.authType === 'none') return null
    const secrets = getSecretStore()
    return secrets.has(provider.credentialRef) ? secrets.get(provider.credentialRef) : null
  }
}

/** 服务商下可用的图片模型（停用的不算；Vylai 用它当模板 key 清单） */
function imageModelsOf(provider: ProviderRecord, store: ProviderStoreFile): string[] {
  return store.models
    .filter((m) => m.providerId === provider.id && m.kind === 'image' && !m.disabled)
    .map((m) => m.modelId)
}

/** Vylai 图片队列：传入该 provider 的全部 image 模型（模板 key） */
function createVylaiAdapter(provider: ProviderRecord, store: ProviderStoreFile): VylaiQueueAdapter {
  return new VylaiQueueAdapter({
    providerId: provider.id,
    baseUrl: provider.baseUrl,
    models: imageModelsOf(provider, store),
    authType: provider.authType,
    credentialRef: provider.credentialRef,
    timeoutMs: provider.timeoutMs,
    getApiKey: apiKeyGetterOf(provider),
    ...(provider.extraHeaders ? { extraHeaders: provider.extraHeaders } : {}),
  })
}

/**
 * 按服务商记录构造适配器（**不注册**）。
 * 注册表刷新与「获取模型列表」这类一次性调用共用同一条构造路径 ——
 * 协议选择只看 `provider.type`（适配器类型），不写 providerId 分支（架构守则 7）。
 */
export function createAdapterForProvider(
  provider: ProviderRecord,
  store: ProviderStoreFile,
): ProviderAdapter {
  if (provider.type === 'vylai-queue') return createVylaiAdapter(provider, store)
  const config = legacyConfigOf(store, provider) ?? fallbackConfigOf(provider)
  // 用户能力里声明的全部尺寸都传给适配器，保证 800x1424、1424x800 等都能用；
  // 留空时不传，适配器用自己的默认尺寸清单（1024x1024 / 1024x1792 / 1792x1024）。
  const sizes = imageSizesOf(store, provider)
  const model = store.models.find(
    (m) => m.providerId === provider.id && m.modelId === config.model && m.kind === 'image',
  )
  const imageAdapter = new OpenAIImageAdapter({
    config,
    providerId: provider.id,
    getApiKey: apiKeyGetterOf(provider),
    ...(sizes.length > 0 ? { supportedSizes: sizes } : {}),
    // 能力登记 multiReference 才允许参考图：火山方舟用 image 字段，
    // 纯文生图服务仍会被适配器拒绝。
    ...(model?.capabilities.multiReference === true ? { supportsReferenceImages: true } : {}),
  })
  const videoModels = store.models.filter((m) => (
    m.providerId === provider.id && m.kind === 'video' && !m.disabled
  ))
  const videoKind = videoProviderKind(provider)
  if (videoModels.length === 0 || !videoKind) return imageAdapter
  const capabilities: ModelCapability[] = videoModels.map((m) => ({
    inpaint: false,
    ...m.capabilities,
    ...(videoKind !== 'minimax' ? { durationAuto: true } : {}),
    providerId: provider.id,
    modelId: m.modelId,
    kind: 'video',
  }))
  const videoOptions = {
    providerId: provider.id,
    baseUrl: provider.baseUrl,
    getApiKey: apiKeyGetterOf(provider),
    capabilities,
    ...(provider.extraHeaders ? { extraHeaders: provider.extraHeaders } : {}),
    ...(provider.timeoutMs ? { timeoutMs: provider.timeoutMs } : {}),
  }
  const videoAdapter = videoKind === 'minimax'
    ? new MiniMaxVideoAdapter(videoOptions)
    : new ArkVideoAdapter({ ...videoOptions, providerKind: videoKind })
  return new CompositeProviderAdapter(
    legacyConfigOf(store, provider) ? imageAdapter : null,
    videoAdapter,
    provider.name,
    // 只有视频模型时也要保留图片适配器的 GET /models 能力：
    // 「刷新模型列表」「添加模型 → 获取模型列表」不依赖是否已配置图片模型。
    typeof imageAdapter.listModels === 'function'
      ? () => imageAdapter.listModels()
      : undefined,
  )
}

/** 有没有可用于注册的图片模型（没模型就不注册，避免空壳适配器被派任务） */
  function canRegister(provider: ProviderRecord, store: ProviderStoreFile): boolean {
    if (!provider.baseUrl) return false
    if (provider.type === 'vylai-queue') return imageModelsOf(provider, store).length > 0
    return legacyConfigOf(store, provider) !== null
      || (videoProviderKind(provider) !== null
        && store.models.some((m) => m.providerId === provider.id && m.kind === 'video' && !m.disabled))
  }

function registerOne(provider: ProviderRecord, store: ProviderStoreFile): boolean {
  // 没有可用模型的服务商不注册（与旧行为一致）：避免空壳适配器被派任务。
  // 「获取模型列表」按需构造适配器，不依赖注册表。
  if (!canRegister(provider, store)) {
    unregisterProvider(provider.id)
    return false
  }
  registerProvider(createAdapterForProvider(provider, store))
  return true
}

/** 本进程注册过的 providerId（删配置时用来摘掉旧适配器） */
const registeredIds = new Set<string>()

/**
 * 重新读 providers.json 并刷新注册表：新增/改配置的注册，删掉的摘掉。
 * 返回已注册的 providerId（日志/自检用）。
 */
export function refreshConfiguredProviders(): string[] {
  const store = readProviderStore()
  const providers = store.providers
  const registered: string[] = []
  for (const provider of providers) {
    try {
      if (registerOne(provider, store)) registered.push(provider.id)
    } catch {
      // 单个坏配置不影响其它服务商
    }
  }
  for (const id of [...registeredIds]) {
    if (!registered.includes(id)) {
      unregisterProvider(id)
      registeredIds.delete(id)
    }
  }
  for (const id of registered) registeredIds.add(id)
  return registered
}

/**
 * 启动时把所有已配置服务商注册上（v1 兼容配置也会作为 openai-image 注册）。
 * 返回已注册的 providerId（日志/自检用）。
 */
export function registerConfiguredProviders(): string[] {
  const registered = refreshConfiguredProviders()
  if (registered.length === 0) {
    // 没有任何 v2 记录时保留旧入口的兜底（老数据损坏时也能启动）
    try {
      if (refreshOpenAIImageProvider()) registered.push(OPENAI_IMAGE_PROVIDER_ID)
    } catch { /* ignore */ }
  }
  return registered
}
