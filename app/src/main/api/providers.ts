/**
 * providersApi —— 设置 →「模型与 API」的界面入口（UI-13）。
 *
 * 保存 = 写 providers.json +（可选）写 SecretStore + **立刻刷新注册表**。
 * API Key 只进不出：查询只回掩码 / 凭据状态，明文永不经过 IPC。
 *
 * 同时保留旧 `provider.get / provider.save / provider.testConnection`
 * 三个入口，兼容旧调用与 openai-image 适配器。
 */

import type {
  ModelCapabilitiesView,
  ModelCreateAutoInput,
  ModelCreateAutoResult,
  ModelKindView,
  ModelListCategory,
  ModelSaveInput,
  ModelStatusView,
  ModelView,
  ProviderConnectionView,
  ProviderDefaultsView,
  ProviderModelListResult,
  ProviderQuickAddModelInput,
  ProviderQuickAddModelResult,
  ProviderQuickConnectInput,
  ProviderQuickConnectModelSource,
  ProviderQuickConnectResult,
  ProviderQuickModelOption,
  ProviderQuickPrepareInput,
  ProviderQuickPrepareResult,
  ProviderSaveInput,
  ProviderTypeView,
  ProviderView,
  ProviderTestResult,
  ProviderConfigView,
  PausedProviderView,
} from '@shared/ipc-contract'
import {
  getProviderPreset,
  inferProviderPreset,
  matchModelCapabilities,
  presetImageModels,
  type ProviderPreset,
  type ProviderPresetModel,
} from '../../shared/provider-presets.ts'
import {
  capabilitySummary,
  checkCapabilities,
  createModel,
  createProvider,
  DEFAULT_IMAGE_SIZE,
  getDefaults,
  getProviderConfig,
  getProviderRecord,
  modelStatusOf,
  normalizeProviderConfig,
  OPENAI_IMAGE_API_KEY_REF,
  OPENAI_IMAGE_PROVIDER_ID,
  providerStatusOf,
  readProviderStore,
  removeModel,
  removeProvider,
  saveProviderConfig,
  setDefaultModel,
  setProviderLastTest,
  updateModel,
  updateProvider,
  verifyModel,
  type ModelKind,
  type ModelRecord,
  type ProviderRecord,
  type ProviderStatus,
  type ProviderStoreFile,
} from '../providers/config.ts'
import { createAdapterForProvider, refreshConfiguredProviders } from '../providers/configured.ts'
import { videoProviderKind } from '../providers/ark-video.ts'
import { countRunningJobs } from '../providers/in-use.ts'
import { getProvider, hasProvider } from '../providers/registry.ts'
import {
  CONNECTION_CATEGORY_LABELS,
  testProviderConnection,
} from '../providers/test-connection.ts'
import { getSecretStore } from '../secrets/store.ts'
import { pausedProviderIds, resumeProvider } from '../settings/app-settings.ts'
import { logInfo } from '../settings/log.ts'
import mainI18n from '../i18n.ts'

function providerStatusLabel(status: ProviderStatus): string {
  return mainI18n.t(`mainProviders.providerStatus.${status}` as never) as string
}

function modelStatusLabel(status: ModelStatusView): string {
  return mainI18n.t(`mainProviders.modelStatus.${status}` as never) as string
}

function providerTypeLabel(type: ProviderTypeView): string {
  return mainI18n.t(`mainProviders.providerType.${type}` as never) as string
}

function modelKindLabel(kind: ModelKindView): string {
  return mainI18n.t(`mainProviders.modelKind.${kind}` as never) as string
}

const MASK = '••••••••'

function maskKey(): string {
  return MASK
}

/** 卡片展示：去掉 URL 里的账号 / query / hash，避免误展示令牌 */
export function maskBaseUrl(raw: string): string {
  try {
    const url = new URL(raw)
    url.username = ''
    url.password = ''
    url.search = ''
    url.hash = ''
    return url.toString().replace(/\/+$/, '')
  } catch {
    return String(raw ?? '')
  }
}

type CredentialStatus = 'configured' | 'missing' | 'read_error'

async function credentialStatusOf(provider: ProviderRecord): Promise<CredentialStatus> {
  if (provider.authType === 'none') return 'configured'
  const store = getSecretStore()
  if (!store.has(provider.credentialRef)) return 'missing'
  try {
    // 只验证“解得开”，值立刻丢弃 —— 绝不回传界面
    await store.get(provider.credentialRef)
    return 'configured'
  } catch {
    return 'read_error'
  }
}

function modelView(store: ProviderStoreFile, model: ModelRecord): ModelView {
  const provider = store.providers.find((p) => p.id === model.providerId)
  const status = modelStatusOf(model, store)
  return {
    providerId: model.providerId,
    providerName: provider?.name ?? model.providerId,
    modelId: model.modelId,
    displayName: model.displayName,
    kind: model.kind,
    kindLabel: modelKindLabel(model.kind),
    capabilities: model.capabilities,
    capabilitySummary: capabilitySummary(model.kind, model.capabilities),
    capabilitySource: model.capabilitySource,
    capabilityVerified: model.capabilityVerified,
    verifiedAt: model.verifiedAt,
    note: model.note,
    status,
    statusLabel: modelStatusLabel(status),
    disabled: model.disabled,
    createdAt: model.createdAt,
    updatedAt: model.updatedAt,
  }
}

async function providerView(store: ProviderStoreFile, provider: ProviderRecord): Promise<ProviderView> {
  const status = providerStatusOf(provider, store)
  const credentialStatus = await credentialStatusOf(provider)
  const hasApiKey = provider.authType === 'bearer' && credentialStatus === 'configured'
  return {
    id: provider.id,
    name: provider.name,
    type: provider.type,
    typeLabel: providerTypeLabel(provider.type),
    baseUrl: provider.baseUrl,
    baseUrlMasked: maskBaseUrl(provider.baseUrl),
    authType: provider.authType,
    credentialRef: provider.credentialRef,
    defaultModelId: provider.defaultModelId,
    note: provider.note,
    timeoutMs: provider.timeoutMs,
    extraHeaders: provider.extraHeaders ?? {},
    status,
    statusLabel: providerStatusLabel(status),
    modelCount: store.models.filter((m) => m.providerId === provider.id).length,
    lastTest: provider.lastTest,
    credentialStatus,
    hasApiKey,
    apiKeyMasked: hasApiKey ? maskKey() : null,
    createdAt: provider.createdAt,
    updatedAt: provider.updatedAt,
  }
}

function toProviderInput(input: ProviderSaveInput): {
  name: string
  type: ProviderTypeView
  baseUrl: string
  authType: 'bearer' | 'none'
  defaultModelId?: string | null
  note?: string
  timeoutMs?: number
  extraHeaders?: Record<string, string>
  supportsInpaint?: boolean
} {
  return {
    name: input.name,
    type: input.type,
    baseUrl: input.baseUrl,
    authType: input.authType,
    ...(input.defaultModelId !== undefined ? { defaultModelId: input.defaultModelId } : {}),
    ...(input.note !== undefined ? { note: input.note } : {}),
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.extraHeaders !== undefined ? { extraHeaders: input.extraHeaders } : {}),
    ...(input.supportsInpaint !== undefined ? { supportsInpaint: input.supportsInpaint } : {}),
  }
}

async function setApiKey(provider: ProviderRecord, apiKey: string | undefined): Promise<void> {
  const value = apiKey?.trim()
  if (!value) return
  if (provider.authType === 'none') {
    throw new Error(mainI18n.t('mainProviders.providersApi.noAuthKeySave'))
  }
  const store = getSecretStore()
  if (!store.has(provider.credentialRef)) {
    // 新建：Key 写失败就把刚建的服务商回滚，避免“配置在、Key 悄悄没了”
    try {
      await store.set(provider.credentialRef, value)
    } catch (e) {
      removeProvider(provider.id, { force: true })
      throw new Error(mainI18n.t('mainProviders.providersApi.apiKeySaveFailed', {
        error: (e as Error).message,
      }))
    }
    return
  }
  await store.set(provider.credentialRef, value)
}

async function keyForTest(provider: ProviderRecord): Promise<{ key: string | null; error: string | null }> {
  if (provider.authType === 'none') return { key: null, error: null }
  const store = getSecretStore()
  if (!store.has(provider.credentialRef)) {
    return { key: null, error: mainI18n.t('mainProviders.common.apiKeyNotConfigured') }
  }
  try {
    return { key: await store.get(provider.credentialRef), error: null }
  } catch (e) {
    return {
      key: null,
      error: mainI18n.t('mainProviders.common.credentialReadFailed', {
        error: (e as Error).message,
      }),
    }
  }
}

/**
 * 兼容入口：
 *   · UI / IPC 传 `{ providerId }` → 新的「测试并持久化」；
 *   · 旧脚本传草稿 `{ baseUrl, model, imageSize, apiKey }` → 旧的草稿测试。
 * 用函数重载而不是联合类型，界面与旧调用都能拿到准确返回类型。
 */
function testConnection(req: { providerId: string }): Promise<ProviderConnectionView>
function testConnection(req: {
  baseUrl?: string
  model?: string
  imageSize?: string
  apiKey?: string
}): Promise<ProviderTestResult>
async function testConnection(req: {
  providerId?: string
  baseUrl?: string
  model?: string
  imageSize?: string
  apiKey?: string
}): Promise<ProviderConnectionView | ProviderTestResult> {
  if (req.providerId) return providersApi.testConnectionById({ providerId: req.providerId })
  return providersApi.testDraftConnection(req)
}

function pausedProviderViews(): PausedProviderView[] {
  const store = readProviderStore()
  return pausedProviderIds().map((id) => ({
    providerId: id,
    name: store.providers.find((p) => p.id === id)?.name ?? id,
  }))
}

// ---------------------------------------------------------------------------
// 快速配置（UI-13）
// ---------------------------------------------------------------------------

interface QuickModelPick {
  modelId: string
  displayName: string
  capabilities: Partial<ModelCapabilitiesView>
  source: Exclude<ProviderQuickConnectModelSource, 'none'>
}

function knownModelOf(preset: ProviderPreset, modelId: string): ProviderPresetModel | null {
  return preset.knownModels.find((model) => model.modelId === modelId) ?? null
}

/**
 * 选一张「就绪」的图片模型。顺序：
 *   ① 高级配置里手填的模型 ID；
 *   ② 服务商真实返回的列表：预设默认模型 > 明确标为 image 的 > 只有一个候选；
 *   ③ 列表为空 / 适配器不支持：用预设已知模型兜底；
 *   ④ 还选不出来 → 不猜，让用户到高级配置填。
 */
function pickQuickModel(
  preset: ProviderPreset,
  remote: ProviderModelListResult,
  manualModelId: string | undefined,
): QuickModelPick | null {
  const manual = String(manualModelId ?? '').trim()
  if (manual) {
    const known = knownModelOf(preset, manual)
    return {
      modelId: manual,
      displayName: known?.displayName ?? manual,
      capabilities: matchModelCapabilities(preset, manual, 'image').capabilities,
      source: 'manual',
    }
  }

  const remoteModels = remote.supported ? remote.models : []
  if (remoteModels.length > 0) {
    const preferred = preset.defaultImageModel
      ? remoteModels.find((model) => model.modelId === preset.defaultImageModel)
      : undefined
    const picked = preferred
      ?? remoteModels.find((model) => model.kind === 'image')
      ?? (remoteModels.length === 1 ? remoteModels[0] : undefined)
    if (picked) {
      const known = knownModelOf(preset, picked.modelId)
      return {
        modelId: picked.modelId,
        displayName: picked.displayName || known?.displayName || picked.modelId,
        capabilities: matchModelCapabilities(preset, picked.modelId, 'image', picked.capabilities).capabilities,
        source: 'remote',
      }
    }
    // 服务商返回了多个无法确认类型的模型：不按名称猜，交给高级配置
    return null
  }

  const knownModels = presetImageModels(preset)
  const fallback = (preset.defaultImageModel
    ? knownModels.find((model) => model.modelId === preset.defaultImageModel)
    : undefined) ?? knownModels[0]
  if (!fallback) return null
  return {
    modelId: fallback.modelId,
    displayName: fallback.displayName || fallback.modelId,
    capabilities: matchModelCapabilities(preset, fallback.modelId, 'image').capabilities,
    source: 'preset',
  }
}

/** 失败原因只给一句人话，不把 HTTP / 协议细节倒给用户（高级页仍可查完整原因） */
function quickFailureReason(connection: ProviderConnectionView): string {
  switch (connection.category) {
    case 'auth':
      return mainI18n.t('mainProviders.providersApi.quickFailure.auth')
    case 'network':
      return mainI18n.t('mainProviders.providersApi.quickFailure.network')
    case 'timeout':
      return mainI18n.t('mainProviders.providersApi.quickFailure.timeout')
    case 'unavailable':
      return mainI18n.t('mainProviders.providersApi.quickFailure.unavailable')
    case 'rate_limit':
      return mainI18n.t('mainProviders.providersApi.quickFailure.rate_limit')
    case 'unsupported':
      return mainI18n.t('mainProviders.providersApi.quickFailure.unsupported')
    case 'rejected':
      return mainI18n.t('mainProviders.providersApi.quickFailure.rejected')
    default:
      return mainI18n.t('mainProviders.providersApi.quickFailure.default')
  }
}

/** 模型列表失败的分类：错误信息不足以证明具体类型时落入 unknown，不强行贴标签 */
function classifyModelListError(error: unknown): ModelListCategory {
  const e = error as {
    httpStatus?: number | null
    message?: string
    errorCode?: string
    retryable?: boolean
  } | null
  const status = Number(e?.httpStatus ?? NaN)
  if (status === 401 || status === 403) return 'auth'
  if (status === 429) return 'rate_limit'
  if (status === 404) return 'unavailable'
  if (Number.isFinite(status) && status >= 500) return 'unavailable'
  if (Number.isFinite(status) && (status === 400 || status === 422)) return 'rejected'
  const message = String(e?.message ?? '')
  if (/timeout|timed out|超时|abort/i.test(message)) return 'timeout'
  if (/fetch failed|network|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|socket|connect/i.test(message)) return 'network'
  if (/invalid api key|unauthor|forbidden|认证|鉴权|api key|权限/i.test(message)) return 'auth'
  if (/rate.?limit|too many requests|quota|频繁|限流/i.test(message)) return 'rate_limit'
  if (/not support|unsupported|不支持/i.test(message)) return 'unsupported'
  return 'unknown'
}

function modelListErrorResult(category: ModelListCategory, error: unknown): ProviderModelListResult {
  const message = (error as Error)?.message ?? String(error)
  const key = category === 'auth'
    ? 'mainProviders.providersApi.modelListAuthFailed'
    : category === 'network'
      ? 'mainProviders.providersApi.modelListNetworkFailed'
      : category === 'timeout'
        ? 'mainProviders.providersApi.modelListTimeout'
        : category === 'rate_limit'
          ? 'mainProviders.providersApi.modelListRateLimit'
          : category === 'unavailable'
            ? 'mainProviders.providersApi.modelListUnavailable'
            : category === 'rejected'
              ? 'mainProviders.providersApi.modelListRejected'
              : 'mainProviders.providersApi.modelListFailed'
  return {
    supported: true,
    models: [],
    category,
    message: mainI18n.t(key, { error: message }),
  }
}

interface QuickProbe {
  preset: ProviderPreset
  providerId: string
  connection: ProviderConnectionView
  remote: ProviderModelListResult
}

async function providerSnapshot(providerId: string): Promise<ProviderView> {
  const store = readProviderStore()
  const record = store.providers.find((p) => p.id === providerId)
  if (!record) throw new Error(mainI18n.t('mainProviders.providersApi.quickReadBack'))
  return providerView(store, record)
}

/** 当前服务商实际支持哪些模型类型：视频协议未接入的服务商只能选图片 */
function supportedQuickKinds(provider: ProviderRecord): ModelKindView[] {
  return videoProviderKind({ name: provider.name, baseUrl: provider.baseUrl })
    ? ['image', 'video']
    : ['image']
}

/**
 * 保存（或重试时更新）服务商 → 测试连接 → 拉模型列表。
 * 连接失败时不再拉列表；快速配置的两个入口共用这一条链路。
 */
async function saveAndProbeProvider(input: ProviderQuickConnectInput): Promise<QuickProbe> {
  const preset = getProviderPreset(input.presetId)
  if (!preset) {
    throw new Error(mainI18n.t('mainProviders.providersApi.unknownPreset', {
      presetId: input.presetId,
    }))
  }
  if (preset.advancedOnly) {
    const err = new Error(mainI18n.t('mainProviders.providersApi.advancedOnly'))
    ;(err as Error & { code?: string }).code = 'providerPresetAdvancedOnly'
    throw err
  }

  const type = input.type ?? preset.providerType
  const authType = input.authType ?? preset.authType
  const name = String(input.name ?? '').trim() || preset.defaultName
  const baseUrl = String(input.baseUrl ?? '').trim() || preset.baseUrl
  if (!baseUrl) throw new Error(mainI18n.t('mainProviders.providersApi.baseUrlRequired'))
  if (authType === 'bearer' && !String(input.apiKey ?? '').trim() && !input.providerId) {
    throw new Error(mainI18n.t('mainProviders.providersApi.apiKeyRequired'))
  }
  const apiKey = authType === 'bearer' ? String(input.apiKey ?? '').trim() : ''

  const patch: ProviderSaveInput = {
    name,
    type,
    baseUrl,
    authType,
    ...(apiKey ? { apiKey } : {}),
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.extraHeaders !== undefined ? { extraHeaders: input.extraHeaders } : {}),
  }

  // ① 保存服务商（重试时更新同一条，不重复新增）
  const providerId = input.providerId
    ? (await providersApi.update({ providerId: input.providerId, patch })).id
    : (await providersApi.create(patch)).id

  // ② 测试连接（真实请求，只取元数据）
  const connection = await providersApi.testConnectionById({ providerId })

  // ③ 连接成功才拉模型列表；失败 / 为空 / 不支持都交给上层用预设兜底
  let remote: ProviderModelListResult = {
    supported: false,
    models: [],
    message: mainI18n.t('mainProviders.providersApi.quickListUnsupported'),
    category: 'unsupported',
  }
  if (connection.ok) {
    try {
      remote = await providersApi.listModels({ providerId })
    } catch (e) {
      remote = modelListErrorResult(classifyModelListError(e), e)
    }
  }
  return { preset, providerId, connection, remote }
}

/** 可选模型 = 服务商真实列表（优先） + 预设已知模型（补缺兜底），按模型 ID 去重 */
function quickModelOptions(
  preset: ProviderPreset,
  remote: ProviderModelListResult,
  configured: Set<string>,
): ProviderQuickModelOption[] {
  const out: ProviderQuickModelOption[] = []
  const seen = new Set<string>()
  const remoteModels = remote.supported ? remote.models : []
  for (const model of remoteModels) {
    if (!model.modelId || seen.has(model.modelId)) continue
    seen.add(model.modelId)
    const known = knownModelOf(preset, model.modelId)
    out.push({
      modelId: model.modelId,
      displayName: model.displayName || known?.displayName || model.modelId,
      // 远端没有给出类型时，只有预设登记过的模型才认类型；不按名称猜
      kind: model.kind ?? known?.kind ?? null,
      source: 'remote',
      configured: model.configured || configured.has(model.modelId),
      ...(model.capabilities ? { capabilities: model.capabilities } : {}),
    })
  }
  for (const model of preset.knownModels) {
    if (!model.modelId || seen.has(model.modelId)) continue
    seen.add(model.modelId)
    out.push({
      modelId: model.modelId,
      displayName: model.displayName || model.modelId,
      kind: model.kind,
      source: 'preset',
      configured: configured.has(model.modelId),
    })
  }
  return out
}

export const providersApi = {
  // ------------------------- 旧入口（兼容） -------------------------

  async get(): Promise<ProviderConfigView> {
    const config = getProviderConfig(OPENAI_IMAGE_PROVIDER_ID)
    const provider = getProviderRecord(OPENAI_IMAGE_PROVIDER_ID)
    const credentialStatus = provider ? await credentialStatusOf(provider) : 'missing'
    return {
      providerId: OPENAI_IMAGE_PROVIDER_ID,
      baseUrl: config?.baseUrl ?? '',
      model: config?.model ?? '',
      imageSize: config?.imageSize ?? DEFAULT_IMAGE_SIZE,
      hasApiKey: credentialStatus === 'configured',
      apiKeyMasked: credentialStatus === 'configured' ? maskKey() : null,
    }
  },

  async save(req: {
    baseUrl: string
    model: string
    imageSize?: string
    apiKey?: string
    extraHeaders?: Record<string, string>
    supportsInpaint?: boolean
  }): Promise<ProviderConfigView> {
    const existing = getProviderConfig(OPENAI_IMAGE_PROVIDER_ID)
    const extraHeaders = req.extraHeaders ?? existing?.extraHeaders
    const supportsInpaint = req.supportsInpaint ?? existing?.supportsInpaint === true
    const normalized = normalizeProviderConfig({
      baseUrl: req.baseUrl,
      model: req.model,
      imageSize: req.imageSize ?? existing?.imageSize ?? DEFAULT_IMAGE_SIZE,
      ...(extraHeaders ? { extraHeaders } : {}),
      ...(supportsInpaint ? { supportsInpaint: true } : {}),
    })
    const apiKey = req.apiKey?.trim()
    if (apiKey) await getSecretStore().set(OPENAI_IMAGE_API_KEY_REF, apiKey)
    saveProviderConfig(OPENAI_IMAGE_PROVIDER_ID, normalized)
    refreshConfiguredProviders()
    logInfo('providers', `保存旧版图片服务商配置（provider=${OPENAI_IMAGE_PROVIDER_ID}）`)
    return providersApi.get()
  },

  async testDraftConnection(req: {
    baseUrl?: string
    model?: string
    imageSize?: string
    apiKey?: string
  }): Promise<ProviderTestResult> {
    const saved = getProviderConfig(OPENAI_IMAGE_PROVIDER_ID)
    const baseUrl = req.baseUrl?.trim() || saved?.baseUrl || ''
    const model = req.model?.trim() || saved?.model || ''
    if (!baseUrl) return { ok: false, message: mainI18n.t('mainProviders.providersApi.draftBaseUrlRequired') }
    if (!model) return { ok: false, message: mainI18n.t('mainProviders.providersApi.draftModelRequired') }
    let key = req.apiKey?.trim() || null
    if (!key && saved) {
      const store = getSecretStore()
      const ref = saved.credentialRef ?? OPENAI_IMAGE_API_KEY_REF
      if (store.has(ref)) {
        try { key = await store.get(ref) } catch { key = null }
      }
    }
    const result = await testProviderConnection({
      baseUrl,
      // 旧草稿测试允许没有 Key（等价于原来的 GET /models 匿名探测）；
      // 新入口「测试并持久化」仍按 provider.authType 严格判 auth。
      authType: key ? 'bearer' : 'none',
      timeoutMs: 30_000,
      name: OPENAI_IMAGE_PROVIDER_ID,
    }, key)
    return {
      ok: result.ok,
      message: result.ok ? result.message : `[${CONNECTION_CATEGORY_LABELS[result.category]}] ${result.message}`,
      latencyMs: result.latencyMs,
    }
  },

  // ------------------------- UI-13 新入口 -------------------------

  /** 兼容入口：`{providerId}` 走新逻辑，草稿字段走旧逻辑 */
  testConnection,

  async list(): Promise<ProviderView[]> {
    const store = readProviderStore()
    return Promise.all(store.providers.slice()
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((p) => providerView(store, p)))
  },

  async detail(req: { providerId: string }): Promise<{ provider: ProviderView; models: ModelView[] }> {
    const store = readProviderStore()
    const provider = store.providers.find((p) => p.id === req.providerId)
    if (!provider) {
      throw new Error(mainI18n.t('mainProviders.common.providerNotFound', {
        id: req.providerId,
      }))
    }
    return {
      provider: await providerView(store, provider),
      models: store.models
        .filter((m) => m.providerId === provider.id)
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((m) => modelView(store, m)),
    }
  },

  async models(req: { providerId?: string } = {}): Promise<ModelView[]> {
    const store = readProviderStore()
    const models = req.providerId
      ? store.models.filter((m) => m.providerId === req.providerId)
      : store.models
    return models
      .slice()
      .sort((a, b) => (a.providerId === b.providerId ? a.createdAt - b.createdAt : a.providerId.localeCompare(b.providerId)))
      .map((m) => modelView(store, m))
  },

  /**
   * 获取模型列表（UI-13 §8.3）：适配器实现 `listModels` 才能拉取；
   * 不支持 → supported=false，界面必须提示手动填写模型 ID（不猜、不假装）。
   */
  async listModels(req: { providerId: string }): Promise<ProviderModelListResult> {
    const providerId = String(req.providerId ?? '').trim()
    const provider = getProviderRecord(providerId)
    if (!provider) {
      throw new Error(mainI18n.t('mainProviders.common.providerNotFound', { id: providerId }))
    }
    const store = readProviderStore()
    const adapter = hasProvider(provider.id)
      ? getProvider(provider.id)
      : createAdapterForProvider(provider, store)
    if (typeof adapter.listModels !== 'function') {
      return {
        supported: false,
        models: [],
        message: mainI18n.t('mainProviders.providersApi.modelListUnsupported'),
        category: 'unsupported',
      }
    }

    let remote
    try {
      remote = await adapter.listModels()
    } catch (e) {
      const message = (e as Error)?.message ?? String(e)
      logInfo('models', `获取模型列表失败 ${provider.name}：${message}`)
      return modelListErrorResult(classifyModelListError(e), e)
    }

    const configured = new Set(
      store.models.filter((m) => m.providerId === provider.id).map((m) => m.modelId),
    )
    const models = remote.map((m) => ({
      modelId: m.modelId,
      displayName: m.displayName || m.modelId,
      kind: m.kind,
      configured: configured.has(m.modelId),
      ...(m.capabilities ? { capabilities: m.capabilities } : {}),
    }))
    logInfo('models', `获取模型列表 ${provider.name}：${models.length} 个`)
    return {
      supported: true,
      models,
      category: models.length === 0 ? 'empty' : 'ok',
      message: models.length === 0
        ? mainI18n.t('mainProviders.providersApi.modelListEmpty')
        : mainI18n.t('mainProviders.providersApi.modelListReceived', { count: models.length }),
    }
  },

  defaults(): ProviderDefaultsView {
    return getDefaults()
  },

  /** 余额不足被暂停的服务商（设置页显示「已暂停：服务商 X（余额不足）」） */
  paused(): PausedProviderView[] {
    return pausedProviderViews()
  },

  /** 用户点「恢复」：移出暂停列表，之后可继续提交 */
  resume(req: { providerId: string }): PausedProviderView[] {
    const id = String(req.providerId ?? '').trim()
    if (!id) throw new Error(mainI18n.t('mainProviders.providersApi.providerIdRequired'))
    resumeProvider(id)
    logInfo('providers', `恢复服务商 ${id}（余额不足暂停解除）`)
    return pausedProviderViews()
  },

  async create(input: ProviderSaveInput): Promise<ProviderView> {
    const created = createProvider(toProviderInput(input))
    try {
      await setApiKey(created, input.apiKey)
    } catch (e) {
      removeProvider(created.id, { force: true })
      throw e
    }
    refreshConfiguredProviders()
    logInfo('providers', `新增服务商 ${created.name}`)
    const store = readProviderStore()
    const fresh = store.providers.find((p) => p.id === created.id)
    if (!fresh) throw new Error(mainI18n.t('mainProviders.providersApi.providerReadBack'))
    return providerView(store, fresh)
  },

  /**
   * 完整版快速配置第一步：保存服务商 → 测试连接 → 拉取模型列表（预设兜底）。
   * 只返回图片 / 视频可选模型，**不自动添加任何模型**；由用户在下一步显式选择。
   */
  async quickPrepare(input: ProviderQuickPrepareInput): Promise<ProviderQuickPrepareResult> {
    const { preset, providerId, connection, remote } = await saveAndProbeProvider(input)
    const provider = await providerSnapshot(providerId)
    const record = getProviderRecord(providerId)
    const supportedKinds = record ? supportedQuickKinds(record) : (['image'] as ModelKindView[])
    if (!connection.ok) {
      const reason = quickFailureReason(connection)
      return {
        ok: false,
        status: 'connection_failed',
        presetId: preset.id,
        provider,
        connection,
        models: [],
        supportedKinds,
        message: reason,
        reason,
      }
    }
    const store = readProviderStore()
    const configured = new Set(
      store.models.filter((m) => m.providerId === providerId).map((m) => m.modelId),
    )
    const models = quickModelOptions(preset, remote, configured)
    return {
      ok: true,
      status: 'connected',
      presetId: preset.id,
      provider,
      connection,
      models,
      supportedKinds,
      message: mainI18n.t('mainProviders.providersApi.quickPrepared', { count: models.length }),
      reason: null,
    }
  },

  /**
   * 完整版快速配置第二步：按用户显式选择的模型 ID 与类型添加模型。
   *   · 已存在的同类型模型直接复用，不覆盖用户改过的能力；
   *   · 预设登记过的模型用登记能力，未知模型用基础能力并提示之后核对；
   *   · 图片和视频各自设置全局默认模型，只在对应类型为空时写入，互不覆盖。
   */
  async quickAddModel(input: ProviderQuickAddModelInput): Promise<ProviderQuickAddModelResult> {
    const preset = getProviderPreset(input.presetId)
    if (!preset) {
      throw new Error(mainI18n.t('mainProviders.providersApi.unknownPreset', {
        presetId: input.presetId,
      }))
    }
    if (preset.advancedOnly) {
      const err = new Error(mainI18n.t('mainProviders.providersApi.advancedOnly'))
      ;(err as Error & { code?: string }).code = 'providerPresetAdvancedOnly'
      throw err
    }
    const providerId = String(input.providerId ?? '').trim()
    const record = getProviderRecord(providerId)
    if (!record) {
      throw new Error(mainI18n.t('mainProviders.common.providerNotFound', { id: providerId }))
    }
    const modelId = String(input.modelId ?? '').trim()
    if (!modelId) throw new Error(mainI18n.t('mainProviders.providersApi.quickModelIdRequired'))
    const kind: ModelKindView = input.kind === 'video' ? 'video' : 'image'
    if (kind === 'video' && !videoProviderKind({ name: record.name, baseUrl: record.baseUrl })) {
      const err = new Error(mainI18n.t('mainProviders.providersApi.quickVideoUnsupported'))
      ;(err as Error & { code?: string }).code = 'providerVideoUnsupported'
      throw err
    }

    const defaultsBefore = getDefaults()
    const storeBefore = readProviderStore()
    const existing = storeBefore.models.find(
      (m) => m.providerId === providerId && m.modelId === modelId,
    )
    const capabilityMatch = matchModelCapabilities(preset, modelId, kind, input.capabilities)
    let model: ModelView
    let added = false
    if (existing) {
      if (existing.kind !== kind) {
        const existingKind = mainI18n.t(
          existing.kind === 'video' ? 'mainProviders.modelKind.video' : 'mainProviders.modelKind.image',
        )
        const err = new Error(mainI18n.t('mainProviders.providersApi.quickModelKindConflict', {
          model: existing.displayName || modelId,
          kind: existingKind,
        }))
        ;(err as Error & { code?: string }).code = 'providerModelKindConflict'
        throw err
      }
      model = modelView(storeBefore, existing)
    } else {
      const known = preset.knownModels.find((m) => m.modelId === modelId && m.kind === kind)
      model = await providersApi.createModel({
        providerId,
        modelId,
        displayName: String(input.displayName ?? '').trim() || known?.displayName || modelId,
        kind,
        capabilities: capabilityMatch.capabilities,
      })
      added = true
    }

    const verified = await providersApi.verifyModel({ providerId, modelId })
    const source = input.source === 'remote' || input.source === 'preset' || input.source === 'manual'
      ? input.source
      : (preset.knownModels.some((m) => m.modelId === modelId && m.kind === kind) ? 'preset' : 'manual')
    const kindLabel = mainI18n.t(
      kind === 'video' ? 'mainProviders.modelKind.video' : 'mainProviders.modelKind.image',
    )
    // 复用已有模型时保留用户原有能力配置，不重新套模板
    const needsCapabilityReview = added
      && (capabilityMatch.source === 'family' || capabilityMatch.source === 'base')
    const capabilitySource = added ? capabilityMatch.source : null
    const capabilityFamily = added ? capabilityMatch.familyLabel : null
    if (!verified.ok) {
      const reason = mainI18n.t('mainProviders.providersApi.modelCapabilityCheckFailed', {
        kind: kindLabel,
        errors: verified.errors.join(mainI18n.t('mainProviders.separators.error')),
      })
      return {
        ok: false,
        status: 'verification_failed',
        provider: await providerSnapshot(providerId),
        model: verified.model,
        added,
        modelSource: source,
        defaults: defaultsBefore,
        defaultChanged: false,
        needsCapabilityReview,
        capabilitySource,
        capabilityFamily,
        message: reason,
        reason,
      }
    }
    model = verified.model

    // 服务商内部默认模型只指向图片模型（视频适配器使用全部视频模型的能力清单）
    if (kind === 'image') {
      const current = getProviderRecord(providerId)
      if (current && current.defaultModelId !== modelId) {
        updateProvider(providerId, { defaultModelId: modelId })
        refreshConfiguredProviders()
      }
    }

    // 只在该类型还没有全局默认模型时设为默认；图片 / 视频互不覆盖
    let defaultChanged = false
    if (!defaultsBefore[kind]) {
      await providersApi.setDefaultModel({
        kind,
        ref: { providerId, modelId },
      })
      defaultChanged = true
    }

    const message = mainI18n.t('mainProviders.providersApi.quickModelAdded', {
      kind: kindLabel,
      model: model.displayName,
    }) + (defaultChanged
      ? mainI18n.t('mainProviders.providersApi.quickModelDefaultSuffix', { kind: kindLabel })
      : '')

    return {
      ok: true,
      status: 'ready',
      provider: await providerSnapshot(providerId),
      model,
      added,
      modelSource: source,
      defaults: getDefaults(),
      defaultChanged,
      needsCapabilityReview,
      capabilitySource,
      capabilityFamily,
      message,
      reason: null,
    }
  },

  /**
   * 兼容入口：预设 → 自动挑一张图片模型 → 自检 → 设默认图片模型。
   * 完整版界面走 quickPrepare + quickAddModel（用户显式选择图片 / 视频模型）。
   *
   * **失败不改默认**：全局默认只在最后一步、且原本为空时才写入。
   * 连接失败保留已保存的服务商（Key 已进凭据库），重试时带 `providerId` 更新同一条记录。
   */
  async quickConnect(input: ProviderQuickConnectInput): Promise<ProviderQuickConnectResult> {
    const { preset, providerId, connection, remote } = await saveAndProbeProvider(input)
    const snapshot = (): Promise<ProviderView> => providerSnapshot(providerId)
    const defaultsBefore = getDefaults()
    const baseResult = {
      presetId: preset.id,
      connection,
      addedModels: [] as ModelView[],
      model: null as ModelView | null,
      defaultModel: defaultsBefore.image,
      defaultChanged: false,
      modelSource: 'none' as ProviderQuickConnectModelSource,
    }

    if (!connection.ok) {
      const reason = quickFailureReason(connection)
      return {
        ...baseResult,
        ok: false,
        status: 'connection_failed',
        provider: await snapshot(),
        message: reason,
        reason,
      }
    }

    const picked = pickQuickModel(preset, remote, input.manualModelId)
    if (!picked) {
      const reason = mainI18n.t('mainProviders.providersApi.noImageModel')
      return {
        ...baseResult,
        ok: false,
        status: 'no_model',
        provider: await snapshot(),
        message: reason,
        reason,
      }
    }

    // ④ 添加图片模型（已存在就复用，不覆盖用户改过的能力）
    const storeBefore = readProviderStore()
    const existing = storeBefore.models.find(
      (m) => m.providerId === providerId && m.modelId === picked.modelId,
    )
    let model: ModelView
    let added = false
    if (existing) {
      model = modelView(storeBefore, existing)
    } else {
      model = await providersApi.createModel({
        providerId,
        modelId: picked.modelId,
        displayName: picked.displayName,
        kind: 'image',
        capabilities: picked.capabilities,
      })
      added = true
    }

    // ⑤ 能力自检：预设声明的结构能力要能通过本地自检，模型才算「就绪」
    const verified = await providersApi.verifyModel({
      providerId,
      modelId: picked.modelId,
    })
    if (!verified.ok) {
      const reason = mainI18n.t('mainProviders.providersApi.capabilityCheckFailed', {
        errors: verified.errors.join(mainI18n.t('mainProviders.separators.error')),
      })
      return {
        ...baseResult,
        ok: false,
        status: 'no_model',
        provider: await snapshot(),
        model: verified.model,
        modelSource: picked.source,
        addedModels: added ? [verified.model] : [],
        message: reason,
        reason,
      }
    }
    model = verified.model

    // ⑥ 服务商内部默认模型 = 刚添加的这张；适配器按它构造能力
    const current = getProviderRecord(providerId)
    if (current && current.defaultModelId !== picked.modelId) {
      updateProvider(providerId, { defaultModelId: picked.modelId })
      refreshConfiguredProviders()
    }

    // ⑦ 只在全局还没有默认图片模型时设默认（不覆盖用户已有选择）
    let defaultChanged = false
    if (!defaultsBefore.image) {
      await providersApi.setDefaultModel({
        kind: 'image',
        ref: { providerId, modelId: picked.modelId },
      })
      defaultChanged = true
    }

    const finalStore = readProviderStore()
    const finalProvider = finalStore.providers.find((p) => p.id === providerId)
    if (!finalProvider) throw new Error(mainI18n.t('mainProviders.providersApi.quickFinalReadBack'))
    const defaultsAfter = getDefaults()
    const message = mainI18n.t('mainProviders.providersApi.quickSuccess', {
      model: picked.displayName,
    }) + (defaultChanged ? mainI18n.t('mainProviders.providersApi.quickSuccessDefaultSuffix') : '')

    return {
      ok: true,
      status: 'ready',
      presetId: preset.id,
      provider: await providerView(finalStore, finalProvider),
      connection,
      modelSource: picked.source,
      addedModels: added ? [model] : [],
      model,
      defaultModel: defaultsAfter.image,
      defaultChanged,
      message,
      reason: null,
    }
  },

  async update(req: { providerId: string; patch: ProviderSaveInput }): Promise<ProviderView> {
    const existing = getProviderRecord(req.providerId)
    if (!existing) {
      throw new Error(mainI18n.t('mainProviders.common.providerNotFound', {
        id: req.providerId,
      }))
    }
    const patch = req.patch
    if (patch.baseUrl !== existing.baseUrl) {
      // 明确校验，避免半截状态
      normalizeProviderConfig({
        baseUrl: patch.baseUrl,
        model: existing.defaultModelId ?? 'validate-only',
        ...(existing.extraHeaders ? { extraHeaders: existing.extraHeaders } : {}),
      })
    }
    const updated = updateProvider(req.providerId, toProviderInput(patch))
    if (patch.apiKey?.trim()) await setApiKey(updated, patch.apiKey)
    refreshConfiguredProviders()
    logInfo('providers', `更新服务商 ${updated.name}`)
    const store = readProviderStore()
    const fresh = store.providers.find((p) => p.id === updated.id)
    if (!fresh) throw new Error(mainI18n.t('mainProviders.providersApi.providerReadBack'))
    return providerView(store, fresh)
  },

  /**
   * U13-02：清空 API Key。
   *   · 只删 SecretStore 的条目（`remove` 返回是否真的有一条）；
   *   · providers.json 只保留凭据引用，不写、不回传任何明文；
   *   · 记应用日志（含服务商名与引用名，不含值），返回最新视图供界面刷新状态。
   */
  async clearKey(req: { providerId: string }): Promise<ProviderView> {
    const provider = getProviderRecord(req.providerId)
    if (!provider) {
      throw new Error(mainI18n.t('mainProviders.common.providerNotFound', {
        id: req.providerId,
      }))
    }
    if (provider.authType !== 'bearer') {
      throw new Error(mainI18n.t('mainProviders.providersApi.noAuthClear'))
    }
    const removed = getSecretStore().remove(provider.credentialRef)
    refreshConfiguredProviders()
    logInfo(
      'providers',
      `清空 API Key：${provider.name}（ref=${provider.credentialRef}，${removed ? '已删除凭据' : '原本没有凭据'}）`,
    )
    const store = readProviderStore()
    const fresh = store.providers.find((p) => p.id === provider.id)
    if (!fresh) throw new Error(mainI18n.t('mainProviders.providersApi.clearKeyReadBack'))
    return providerView(store, fresh)
  },

  async remove(req: { providerId: string; force?: boolean }): Promise<{ removed: boolean; removedModels: number }> {    const provider = getProviderRecord(req.providerId)
    if (!provider) return { removed: false, removedModels: 0 }
    // UI-13 §11.2 + 任务书：有运行中任务就拒绝删除，并在错误里给出数量
    const usage = countRunningJobs({ providerId: provider.id })
    if (usage.runningJobs > 0) {
      const where = usage.projects.length > 0
        ? mainI18n.t('mainProviders.providersApi.busyProjects', {
          projects: usage.projects.join(mainI18n.t('mainProviders.separators.list')),
        })
        : ''
      const err = new Error(mainI18n.t('mainProviders.providersApi.providerBusy', {
        name: provider.name,
        count: usage.runningJobs,
        where,
      }))
      ;(err as Error & { code?: string }).code = 'providerBusy'
      throw err
    }
    const result = removeProvider(req.providerId, { force: Boolean(req.force) })
    getSecretStore().remove(provider.credentialRef)
    refreshConfiguredProviders()
    logInfo('providers', `删除服务商 ${provider.name}`)
    return result
  },

  async testConnectionById(req: { providerId: string }): Promise<ProviderConnectionView> {
    const provider = getProviderRecord(req.providerId)
    if (!provider) {
      throw new Error(mainI18n.t('mainProviders.common.providerNotFound', {
        id: req.providerId,
      }))
    }
    const { key, error } = await keyForTest(provider)
    let result
    if (error) {
      result = {
        ok: false,
        category: 'auth' as const,
        message: error,
        latencyMs: 0,
        at: Date.now(),
      }
    } else if (provider.type === 'vylai-queue') {
      // 队列协议不走通用 /models + Bearer 探测；用适配器自己的 /openapi/workflows
      const adapter = createAdapterForProvider(provider, readProviderStore())
      const r = await adapter.testConnection()
      const message = r.message ?? (r.ok
        ? mainI18n.t('mainProviders.providerStatus.connected')
        : mainI18n.t('mainProviders.providerStatus.failed'))
      result = {
        ok: r.ok,
        category: r.ok ? 'ok' as const : (/401|403|鉴权|认证|token/i.test(message) ? 'auth' as const : 'unknown' as const),
        message,
        latencyMs: r.latencyMs ?? 0,
        at: Date.now(),
      }
    } else {
      result = await testProviderConnection(provider, key)
    }
    setProviderLastTest(provider.id, result)
    logInfo('providers', `测试连接 ${provider.name}：${result.ok ? '成功' : result.category}（${result.latencyMs}ms）`)
    return {
      ...result,
      categoryLabel: CONNECTION_CATEGORY_LABELS[result.category],
    }
  },

  async setDefaultModel(req: {
    kind: ModelKindView
    ref: { providerId: string; modelId: string } | null
  }): Promise<ProviderDefaultsView> {
    const defaults = setDefaultModel(req.kind as ModelKind, req.ref)
    logInfo('providers', `设置默认${req.kind === 'image' ? '图片' : '视频'}模型：${req.ref ? `${req.ref.providerId}/${req.ref.modelId}` : '无'}`)
    return defaults
  },

  async createModel(input: ModelSaveInput): Promise<ModelView> {
    const created = createModel({
      providerId: input.providerId,
      modelId: input.modelId,
      ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
      kind: input.kind as ModelKind,
      ...(input.note !== undefined ? { note: input.note } : {}),
      ...(input.capabilities ? { capabilities: input.capabilities as Partial<ModelCapabilitiesView> } : {}),
    })
    logInfo('models', `新增模型 ${created.providerId}/${created.modelId}`)
    // 新模型必须立刻进入注册表，否则生图页仍看到「未配置」
    refreshConfiguredProviders()
    return modelView(readProviderStore(), created)
  },

  /**
   * 添加模型并自动匹配能力（已配置模型 → 添加模型）。
   * 与快速添加不同，这里没有预设 id，按已保存服务商的名称 / 地址推断预设；
   * 精确预设 → 系列模板 → 基础能力，新增后立即做结构自检。
   */
  async createModelAuto(input: ModelCreateAutoInput): Promise<ModelCreateAutoResult> {
    const provider = getProviderRecord(input.providerId)
    if (!provider) {
      throw new Error(mainI18n.t('mainProviders.common.providerNotFound', { id: input.providerId }))
    }
      const modelId = String(input.modelId ?? '').trim()
      if (!modelId) throw new Error(mainI18n.t('mainProviders.config.modelIdEmpty'))
      const preset = inferProviderPreset({ name: provider.name, baseUrl: provider.baseUrl })
      const match = matchModelCapabilities(preset, modelId, input.kind, input.capabilities)
    const created = await providersApi.createModel({
      providerId: input.providerId,
      modelId,
      ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
      kind: input.kind,
      ...(input.note !== undefined ? { note: input.note } : {}),
      capabilities: match.capabilities,
    })
    const verified = await providersApi.verifyModel({
      providerId: created.providerId,
      modelId: created.modelId,
    })
    logInfo(
      'models',
      `自动匹配能力并新增模型 ${created.providerId}/${created.modelId}`
        + `（来源 ${match.source}${match.familyLabel ? `：${match.familyLabel}` : ''}）`,
    )
    return {
      model: verified.model,
      capabilitySource: match.source,
      capabilityFamily: match.familyLabel,
        needsCapabilityReview: match.source === 'family' || match.source === 'base',
      verified: verified.ok,
      errors: verified.errors,
    }
  },

  async updateModel(req: {
    providerId: string
    modelId: string
    patch: Partial<ModelSaveInput> & { disabled?: boolean }
  }): Promise<ModelView> {
    const patch = req.patch
    const updated = updateModel({
      providerId: req.providerId,
      modelId: req.modelId,
      ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
      ...(patch.kind !== undefined ? { kind: patch.kind as ModelKind } : {}),
      ...(patch.capabilities ? { capabilities: patch.capabilities as Partial<ModelCapabilitiesView> } : {}),
      ...(patch.note !== undefined ? { note: patch.note } : {}),
      ...(patch.disabled !== undefined ? { disabled: patch.disabled } : {}),
    })
    logInfo('models', `更新模型 ${updated.providerId}/${updated.modelId}`)
    refreshConfiguredProviders()
    return modelView(readProviderStore(), updated)
  },

  async removeModel(req: { providerId: string; modelId: string }): Promise<{ removed: boolean }> {
    const provider = getProviderRecord(req.providerId)
    const model = readProviderStore().models.find(
      (m) => m.providerId === req.providerId && m.modelId === req.modelId,
    )
    if (!provider || !model) {
      // 不存在时交给 removeModel 保持原有返回值语义
      return removeModel(req.providerId, req.modelId)
    }
    // UI-13 §11.1 + 任务书：有运行中任务就拒绝删除，并在错误里给出数量
    const usage = countRunningJobs({ providerId: provider.id, modelId: model.modelId })
    if (usage.runningJobs > 0) {
      const where = usage.projects.length > 0
        ? mainI18n.t('mainProviders.providersApi.busyProjects', {
          projects: usage.projects.join(mainI18n.t('mainProviders.separators.list')),
        })
        : ''
      const err = new Error(mainI18n.t('mainProviders.providersApi.modelBusy', {
        name: model.displayName,
        modelId: model.modelId,
        count: usage.runningJobs,
        where,
      }))
      ;(err as Error & { code?: string }).code = 'modelBusy'
      throw err
    }
    const result = removeModel(req.providerId, req.modelId)
    logInfo('models', `删除模型 ${req.providerId}/${req.modelId}`)
    return result
  },

  async verifyModel(req: {
    providerId: string
    modelId: string
  }): Promise<{ model: ModelView; ok: boolean; errors: string[] }> {
    const result = verifyModel(req.providerId, req.modelId)
    return {
      model: modelView(readProviderStore(), result.model),
      ok: result.check.ok,
      errors: result.check.errors,
    }
  },

  /** 供界面预览能力自洽性问题（不写盘） */
  checkCapabilities(kind: ModelKindView, capabilities: Partial<ModelCapabilitiesView>): { ok: boolean; errors: string[] } {
    return checkCapabilities(kind as ModelKind, capabilities)
  },
}
