/**
 * UI-07 图片生成工作区 —— 领域层：模型能力清单 + 提交校验 + 建任务。
 *
 * 边界（R-006 / R-017 / R-026）：
 *   - 本模块只管「按资产建图片任务」；不采用、不设默认（那是 UI-06 的事）
 *   - 模型能力**只读适配器登记**（R-017：模型名称只作展示名）
 *   - 参数不受模型支持就**明确拒绝**，绝不静默丢弃
 *   - **张数不是模型能力，由任务层拆**：选 1/2/4 张 = 建 1/2/4 条 n=1 任务（问题 6），
 *     适配器永远只收到 n=1；快照保留 requestedCount / submittedCount / perCallN 语义；
 *     `candidateCount` 已废弃，只作旧配置兼容，不再限制生成数量
 *   - 批量出图（问题 8）：每个资产 × 每资产张数各一条任务，共享 batchGroupId
 *   - 结果下载后不自动成为候选（R-026）；保存走 `project/media-result.ts`
 *
 * 提交前校验 6 项（UI-07 §11）：
 *   ① 当前资产存在 ② 提示词非空 ③ 模型可用
 *   ④ API 配置有效 ⑤ 参数符合模型能力 ⑥ 参考图片可读取
 */

import type { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import type {
  AssetBatchGenerateItem,
  AssetBatchGenerateResult,
  AssetBatchGenerateSkip,
  AssetDetail,
  AssetType,
  ImageModelOption,
  JobRow,
  PromptSource,
  ReferencePurpose,
  WorkbenchGenerateResult,
} from '@shared/ipc-contract'
import { buildAnchorPromptDraft, buildAssetPromptDraft } from '../../shared/prompt-draft.ts'
import { buildViewPrompt } from '../../shared/view-prompt.ts'
import { inferAspectRatioFromText } from '../../shared/aspect-ratio.ts'
import { createJob, getJobRow } from '../jobs/store.ts'
import { ensureJobLoop } from '../jobs/loop.ts'
import { runOnce } from '../jobs/worker.ts'
import { getProvider, hasProvider, listProviders } from '../providers/registry.ts'
import { modelStateOf, type ModelState } from '../providers/model-status.ts'
import type { ModelCapability } from '../providers/types.ts'
import {
  getProviderConfig,
  OPENAI_IMAGE_API_KEY_REF,
  OPENAI_IMAGE_PROVIDER_ID,
  readProviderStore,
  type ModelRecord,
  type ProviderRecord,
  type ProviderStoreFile,
} from '../providers/config.ts'
import { getSecretStore } from '../secrets/store.ts'
import { pausedProviderIds } from '../settings/app-settings.ts'
import { abs } from '../project/layout.ts'
import { assetDetail } from '../project/media-assets.ts'
import { defaultViewKind, isRegisteredViewKind } from '../../shared/view-kind.ts'
import { WorkbenchError } from './shots.ts'
import { newBatchGroupId } from './job-batch.ts'
import {
  mergeReferenceImages,
  resolveAssetReferences,
  type AssetReferenceSnapshot,
} from './asset-reference.ts'
import mainI18n from '../i18n.ts'

/** 自动提示词脚手架语言：跟随主进程当前界面语言，非英文一律回退简体中文。 */
function promptLanguage(): 'zh-CN' | 'en-US' {
  return mainI18n.language === 'en-US' ? 'en-US' : 'zh-CN'
}

/** UI-07 只给这三类资产出图（镜头图片走分镜工作台） */
const ASSET_TABLES: Partial<Record<AssetType, string>> = {
  character: 'doc_character',
  scene: 'doc_scene',
  prop: 'doc_prop',
}

function assetLabelOf(assetType: string): string {
  switch (assetType) {
    case 'character':
      return mainI18n.t('mainWorkbenchOps.assetGen.labels.character')
    case 'scene':
      return mainI18n.t('mainWorkbenchOps.assetGen.labels.scene')
    case 'prop':
      return mainI18n.t('mainWorkbenchOps.assetGen.labels.prop')
    default:
      return mainI18n.t('mainWorkbenchOps.assetGen.labels.generic')
  }
}

/** UI-07 规定的 5 种比例（按模型能力动态显示，见 listImageModels） */
export const UI07_ASPECT_RATIOS = ['1:1', '3:2', '2:3', '16:9', '9:16'] as const

/**
 * 界面上的生成数量候选（UI-07 §7.2）。
 * **张数是任务层拆分，不代表服务商 n 能力**：N 张 = N 条 n=1 任务（问题 6），
 * 因此这里不再受模型 `candidateCount` 限制（该字段已废弃，仅兼容旧配置）。
 */
export const UI07_COUNTS = [1, 2, 4] as const

/** 每资产最多几张（= 界面候选上限，也是任务层拆分的上限） */
export const MAX_GENERATE_COUNT = Math.max(...UI07_COUNTS)

/** 参考图最多 4 张（UI-07 §9.3；仍受模型 multiReference 限制） */
export const MAX_REFERENCE_IMAGES = 4

/** 测试专用服务商不进界面模型清单（仍可用显式 providerId 提交，供自检） */
const HIDDEN_PROVIDERS = new Set(['mock'])

function providerNameOf(providerId: string): string {
  const info = listProviders().find((p) => p.providerId === providerId)
  return info?.name ?? providerId
}

function toOption(
  providerId: string,
  cap: ModelCapability,
  state: ModelState,
): ImageModelOption {
  const maxRefs = Math.min(
    MAX_REFERENCE_IMAGES,
    Math.max(
      0,
      Number(
        cap.maxReferenceImages
          ?? (cap.multiReference ? MAX_REFERENCE_IMAGES : 1),
      ),
    ),
  )
  return {
    providerId,
    providerName: providerNameOf(providerId),
    modelId: cap.modelId,
    status: state.status,
    reason: state.reason,
    aspectRatios: [...cap.aspectRatios],
    sizes: [...cap.sizes],
    resolutions: [...cap.resolutions],
    supportsMultiReference: Boolean(cap.multiReference),
    maxReferenceImages: cap.multiReference ? maxRefs : Math.min(1, maxRefs),
    // B-19：未登记 = 不支持用途区分，界面禁用用途选择并说明「只作普通参考」
    referencePurposes: [...(cap.referencePurposes ?? [])],
    // B-16：未登记的能力字段一律关闭，界面不显示对应参数（R-017）
    supportsNegativePrompt: Boolean(cap.negativePrompt),
    qualityLevels: [...(cap.qualityLevels ?? [])],
    supportsSeed: Boolean(cap.seed),
    supportsStyleStrength: Boolean(cap.styleStrength),
    supportsReferenceWeight: Boolean(cap.referenceWeight),
    outputFormats: [...(cap.outputFormats ?? [])],
    supportsInpaint: Boolean(cap.inpaint),
    costEstimate: Boolean(cap.costEstimate),
  }
}

function readStoreForModels(): ProviderStoreFile {
  try {
    return readProviderStore()
  } catch {
    // 读配置失败按「什么都没有」处理：状态落到程序内注册的 available / 占位 notConfigured
    return { version: 2, providers: [], models: [], defaults: { image: null, video: null } }
  }
}

function hasApiKeyOf(provider: ProviderRecord): boolean {
  if (provider.authType !== 'bearer') return false
  const ref = String(provider.credentialRef ?? '').trim()
  if (!ref) return false
  try {
    return getSecretStore().has(ref)
  } catch {
    return false
  }
}

function pausedIds(): Set<string> {
  try {
    return new Set(pausedProviderIds())
  } catch {
    return new Set()
  }
}

/**
 * UI-07 右栏的模型清单（B-21：与视频侧 U09-01 同一套五态）。
 *
 * 已注册（= 有配置）的适配器按登记能力列出，并按 providers.json / 凭据库推出
 * 可用 / 未配置 API / 配置错误 / 暂不可用 / 能力信息未知；没有注册但本应用认识的
 * 图片服务商（openai-image）给一条 `notConfigured` 占位，界面据此显示配置入口。
 */
export function listImageModels(): ImageModelOption[] {
  const out: ImageModelOption[] = []
  const store = readStoreForModels()
  const paused = pausedIds()
  for (const info of listProviders()) {
    if (HIDDEN_PROVIDERS.has(info.providerId)) continue
    const adapter = getProvider(info.providerId)
    const provider = store.providers.find((p) => p.id === info.providerId) ?? null
    const hasApiKey = provider ? hasApiKeyOf(provider) : false
    const isPaused = paused.has(info.providerId)
    for (const cap of adapter.getModelCapabilities().filter((c) => c.kind === 'image')) {
      const model = provider
        ? (store.models.find(
          (m) => m.providerId === info.providerId && m.modelId === cap.modelId && m.kind === 'image',
        ) ?? null)
        : null
      out.push(toOption(
        info.providerId,
        cap,
        modelStateOf({ provider, model: model as ModelRecord | null, hasApiKey, paused: isPaused }),
      ))
    }
  }
  if (!hasProvider(OPENAI_IMAGE_PROVIDER_ID) && !out.some((m) => m.status === 'available')) {
    // 读配置失败（没有数据目录 / 文件坏了）也按「未配置」处理，不让模型清单接口整个失败
    let config: ReturnType<typeof getProviderConfig> = null
    try {
      config = getProviderConfig(OPENAI_IMAGE_PROVIDER_ID)
    } catch {
      config = null
    }
    out.push({
      providerId: OPENAI_IMAGE_PROVIDER_ID,
      providerName: mainI18n.t('mainWorkbenchOps.assetGen.providerNameOpenAICompat'),
      modelId: config?.model ?? '',
      status: 'notConfigured',
      reason: config
        ? mainI18n.t('mainWorkbenchOps.assetGen.notConfiguredNoKey')
        : mainI18n.t('mainWorkbenchOps.assetGen.notConfiguredEmpty'),
      aspectRatios: [],
      sizes: [],
      resolutions: [],
      supportsMultiReference: false,
      maxReferenceImages: 0,
      referencePurposes: [],
      supportsNegativePrompt: false,
      qualityLevels: [],
      supportsSeed: false,
      supportsStyleStrength: false,
      supportsReferenceWeight: false,
      outputFormats: [],
      supportsInpaint: false,
      costEstimate: false,
    })
  }
  return out
}

export interface ImageTarget {
  providerId: string
  modelId: string
  capability: ModelCapability
}

/** 选服务商 + 模型，并拿到它的能力登记（R-017）；资产图出图（E-12）复用同一段解析 */
export function resolveImageTarget(req: { providerId?: string; modelId?: string }): ImageTarget {
  const wantedProvider = req.providerId?.trim() ?? ''
  const wantedModel = req.modelId?.trim() ?? ''

  const providerIds = wantedProvider
    ? [wantedProvider]
    : [
      ...(hasProvider(OPENAI_IMAGE_PROVIDER_ID) ? [OPENAI_IMAGE_PROVIDER_ID] : []),
      ...listProviders()
        .map((p) => p.providerId)
        .filter((id) => id !== OPENAI_IMAGE_PROVIDER_ID && !HIDDEN_PROVIDERS.has(id)),
    ]

  for (const providerId of providerIds) {
    if (!hasProvider(providerId)) {
      if (wantedProvider) {
        throw new WorkbenchError(
          'provider_not_found',
          mainI18n.t('mainWorkbenchOps.assetGen.providerUnavailable', { providerId }),
        )
      }
      continue
    }
    const caps = getProvider(providerId).getModelCapabilities().filter((c) => c.kind === 'image')
    const cap = wantedModel ? caps.find((c) => c.modelId === wantedModel) : caps[0]
    if (!cap) {
      if (wantedProvider) {
        throw new WorkbenchError(
          'modelUnavailable',
          mainI18n.t('mainWorkbenchOps.assetGen.providerNoImageModel', {
            providerId,
            modelSuffix: wantedModel ? ` ${wantedModel}` : '',
          }),
        )
      }
      continue
    }
    return { providerId, modelId: cap.modelId, capability: cap }
  }

  throw new WorkbenchError(
    'noImageModel',
    wantedProvider
      ? mainI18n.t('mainWorkbenchOps.assetGen.providerCurrentlyUnavailable', { providerId: wantedProvider })
      : mainI18n.t('mainWorkbenchOps.assetGen.noImageProviderConfigured'),
  )
}

/** 校验第 4 项：API 配置是否有效（只对认识的已配置服务商查凭据） */
function assertApiConfigured(providerId: string): void {
  if (providerId !== OPENAI_IMAGE_PROVIDER_ID) return
  let config: ReturnType<typeof getProviderConfig> = null
  try {
    config = getProviderConfig(providerId)
  } catch {
    config = null
  }
  if (!config) {
    throw new WorkbenchError(
      'apiNotConfigured',
      mainI18n.t('mainWorkbenchOps.assetGen.apiNotConfigured', { providerId }),
    )
  }
  let hasKey = false
  try {
    hasKey = getSecretStore().has(OPENAI_IMAGE_API_KEY_REF)
  } catch {
    hasKey = false
  }
  if (!hasKey) {
    throw new WorkbenchError(
      'apiKeyMissing',
      mainI18n.t('mainWorkbenchOps.assetGen.apiKeyMissing', { providerId }),
    )
  }
}

/** 比例 → 能力清单里等价的尺寸（有就用它，避免服务商忽略比例参数） */
function sizeForRatio(sizes: readonly string[], ratio: string): string | null {
  for (const size of sizes) {
    const m = /^(\d+)x(\d+)$/.exec(size)
    if (!m) continue
    const w = Number(m[1])
    const h = Number(m[2])
    const g = ((): number => {
      let a = w
      let b = h
      while (b) {
        const t = a % b
        a = b
        b = t
      }
      return a || 1
    })()
    if (`${w / g}:${h / g}` === ratio) return size
  }
  return null
}

export interface ReferenceImageInput {
  /** 当前资产已有图片版本（doc_media_version） */
  versionBizId?: string
  /** 素材库 / 本地导入的图片文件（doc_media_file） */
  mediaFileBizId?: string
  /** UI-07 §9.5 用途；模型未登记时忽略（只作普通参考） */
  purpose?: ReferencePurpose
}

interface ReferenceRow {
  /** 来源：version = 资产已有图；file = 素材库 / 本地导入 */
  source: 'version' | 'file'
  /** version source 时是版本 ID；file source 时是文件 ID */
  biz_id: string
  media_file_biz_id: string
  rel_path: string
  file_name: string
  mime: string
  sha256: string
  lifecycle: string
  /** 提交时的用途；模型未登记用途区分时为 null */
  purpose: ReferencePurpose | null
}

function referencePurposeOf(raw: unknown): ReferencePurpose | undefined {
  const v = String(raw ?? '').trim()
  return v === 'appearance' || v === 'style' || v === 'composition' ? v : undefined
}

/**
 * 校验第 6 项：参考图片必须可读取（登记 + 文件在盘 + 是图片）。
 * B-17：两种来源 —— 资产已有图片版本 / 素材库（含本地导入）图片文件；
 * B-19：用途只认模型能力登记；未登记时按 UI-07 §9.5 只作普通参考（快照不写 purpose）。
 */
function checkReferenceImages(
  db: DatabaseSync,
  root: string,
  cap: ModelCapability,
  refs: ReferenceImageInput[] | undefined,
): ReferenceRow[] {
  if (!refs || refs.length === 0) return []
  const capMax = Math.min(
    MAX_REFERENCE_IMAGES,
    Math.max(0, Number(cap.maxReferenceImages ?? (cap.multiReference ? MAX_REFERENCE_IMAGES : 1))),
  )
  if (refs.length > capMax) {
    throw new WorkbenchError(
      'tooManyReferences',
      refs.length > MAX_REFERENCE_IMAGES
        ? mainI18n.t('mainWorkbenchOps.assetGen.tooManyReferencesMax', {
          max: MAX_REFERENCE_IMAGES,
          count: refs.length,
        })
        : mainI18n.t('mainWorkbenchOps.assetGen.tooManyReferencesModel', {
          modelId: cap.modelId,
          max: capMax,
          count: refs.length,
        }),
    )
  }
  if (refs.length > 1 && !cap.multiReference) {
    throw new WorkbenchError(
      'badReference',
      mainI18n.t('mainWorkbenchOps.assetGen.multiReferenceUnsupported', {
        modelId: cap.modelId,
        count: refs.length,
      }),
    )
  }
  const allowedPurposes = new Set<string>(cap.referencePurposes ?? [])
  const out: ReferenceRow[] = []
  for (const ref of refs) {
    const versionBizId = String(ref.versionBizId ?? '').trim()
    const mediaFileBizId = String(ref.mediaFileBizId ?? '').trim()
    if ((versionBizId.length > 0) === (mediaFileBizId.length > 0)) {
      throw new WorkbenchError(
        'badReference',
        mainI18n.t('mainWorkbenchOps.assetGen.referenceSourceExclusive'),
      )
    }
    const purpose = referencePurposeOf(ref.purpose)
    // B-19：模型登记了用途就只接受登记值；没登记则忽略用途（普通参考）
    if (purpose && allowedPurposes.size > 0 && !allowedPurposes.has(purpose)) {
      throw new WorkbenchError(
        'badReferencePurpose',
        mainI18n.t('mainWorkbenchOps.assetGen.badReferencePurpose', {
          modelId: cap.modelId,
          purpose,
          allowed: [...allowedPurposes].join('/'),
        }),
      )
    }
    const effectivePurpose = allowedPurposes.size > 0 ? (purpose ?? null) : null

    const row = versionBizId
      ? db
        .prepare(
          `SELECT v.biz_id, v.media_file_biz_id, f.rel_path, f.file_name, f.mime, f.sha256, f.lifecycle
           FROM doc_media_version v
           JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
           WHERE v.biz_id = ? AND v.deleted_at IS NULL`,
        )
        .get(versionBizId) as {
          biz_id?: string; media_file_biz_id?: string; rel_path?: string; file_name?: string
          mime?: string; sha256?: string; lifecycle?: string
        } | undefined
      : db
        .prepare(
          `SELECT biz_id, rel_path, file_name, mime, sha256, lifecycle
           FROM doc_media_file WHERE biz_id = ?`,
        )
        .get(mediaFileBizId) as {
          biz_id?: string; media_file_biz_id?: string; rel_path?: string; file_name?: string
          mime?: string; sha256?: string; lifecycle?: string
        } | undefined
    if (!row) {
      throw new WorkbenchError(
        'referenceNotFound',
        versionBizId
          ? mainI18n.t('mainWorkbenchOps.assetGen.referenceVersionNotFound', { versionBizId })
          : mainI18n.t('mainWorkbenchOps.assetGen.referenceFileNotFound', { mediaFileBizId }),
      )
    }
    const id = String(row.biz_id ?? '')
    if (String(row.lifecycle ?? '') !== 'active') {
      throw new WorkbenchError(
        'referenceDeleted',
        mainI18n.t('mainWorkbenchOps.assetGen.referenceDeleted', { id }),
      )
    }
    if (!String(row.mime).startsWith('image/')) {
      throw new WorkbenchError(
        'referenceNotImage',
        mainI18n.t('mainWorkbenchOps.assetGen.referenceNotImage', { mime: row.mime, id }),
      )
    }
    const relPath = String(row.rel_path ?? '')
    if (!existsSync(abs(root, relPath))) {
      throw new WorkbenchError(
        'referenceUnreadable',
        mainI18n.t('mainWorkbenchOps.assetGen.referenceUnreadable', { relPath }),
      )
    }
    out.push({
      source: versionBizId ? 'version' : 'file',
      biz_id: id,
      media_file_biz_id: versionBizId
        ? String(row.media_file_biz_id ?? '')
        : id,
      rel_path: relPath,
      file_name: String(row.file_name ?? ''),
      mime: String(row.mime ?? ''),
      sha256: String(row.sha256 ?? ''),
      lifecycle: String(row.lifecycle ?? ''),
      purpose: effectivePurpose,
    })
  }
  return out
}

function hasAsset(db: DatabaseSync, assetType: AssetType, assetBizId: string): boolean {
  const table = ASSET_TABLES[assetType]
  if (!table) return false
  const row = db.prepare(`SELECT 1 AS hit FROM ${table} WHERE biz_id = ?`).get(assetBizId) as
    | { hit?: number }
    | undefined
  return row?.hit === 1
}

/** 图片请求参数（单资产提交与批量提交共用；不含资产身份与提示词） */
export interface ImageRequestParams {
  providerId?: string
  modelId?: string
  aspectRatio?: string
  size?: string
  resolution?: string
  negativePrompt?: string
  quality?: string
  seed?: number
  styleStrength?: number
  referenceWeight?: number
  outputFormat?: string
  referenceImages?: ReferenceImageInput[]
}

/** 校验通过后的图片请求（模型能力 + 参数 + 参考图都按 R-017 固定） */
export interface ResolvedImageSpec {
  target: ImageTarget
  aspectRatio: string
  size: string
  resolution: string
  advanced: Record<string, unknown>
  refs: ReferenceRow[]
  providerSupportsN: boolean
}

/**
 * 校验请求参数（第 ③④⑤⑥ 项）：模型可用 / API 配置有效 / 参数符合能力 / 参考图可读。
 * 单资产与批量共用这一段，避免两套校验口径。
 */
export function resolveImageSpec(
  db: DatabaseSync,
  root: string,
  input: ImageRequestParams,
): ResolvedImageSpec {
  const target = resolveImageTarget({ providerId: input.providerId, modelId: input.modelId })
  assertApiConfigured(target.providerId)

  const cap = target.capability
  const aspectRatio = String(input.aspectRatio ?? '').trim()
  if (aspectRatio && !cap.aspectRatios.includes(aspectRatio)) {
    throw new WorkbenchError(
      'badAspect',
      mainI18n.t('mainWorkbenchOps.assetGen.badAspect', {
        modelId: cap.modelId,
        aspectRatio,
        supported: cap.aspectRatios.join('/') || mainI18n.t('mainWorkbenchOps.shared.none'),
      }),
    )
  }

  const sizeInput = String(input.size ?? '').trim()
  let size = sizeInput
  if (size && !cap.sizes.includes(size)) {
    throw new WorkbenchError(
      'badSize',
      mainI18n.t('mainWorkbenchOps.assetGen.badSize', {
        modelId: cap.modelId,
        size,
        supported: cap.sizes.join('/') || mainI18n.t('mainWorkbenchOps.shared.none'),
      }),
    )
  }
  // 服务商只认尺寸时，用比例换一个等价尺寸；换不到就不传（让服务商用自己的默认值）
  if (!size && aspectRatio) {
    const mapped = sizeForRatio(cap.sizes, aspectRatio)
    if (mapped) size = mapped
  }

  const resolution = String(input.resolution ?? '').trim()
  if (resolution && !cap.resolutions.includes(resolution)) {
    throw new WorkbenchError(
      'badResolution',
      mainI18n.t('mainWorkbenchOps.assetGen.badResolution', {
        modelId: cap.modelId,
        resolution,
        supported: cap.resolutions.join('/') || mainI18n.t('mainWorkbenchOps.shared.none'),
      }),
    )
  }

  // B-16：高级参数只按模型能力登记显示 / 接受；没登记就明确拒绝，绝不静默丢弃（R-017）
  const negativePrompt = String(input.negativePrompt ?? '').trim()
  if (negativePrompt && cap.negativePrompt !== true) {
    throw new WorkbenchError(
      'badNegativePrompt',
      mainI18n.t('mainWorkbenchOps.assetGen.negativePromptUnsupported', { modelId: cap.modelId }),
    )
  }
  const quality = String(input.quality ?? '').trim()
  const qualityLevels = cap.qualityLevels ?? []
  if (quality) {
    if (qualityLevels.length === 0) {
      throw new WorkbenchError(
        'badQuality',
        mainI18n.t('mainWorkbenchOps.assetGen.qualityUnregistered', { modelId: cap.modelId }),
      )
    }
    if (!qualityLevels.includes(quality)) {
      throw new WorkbenchError(
        'badQuality',
        mainI18n.t('mainWorkbenchOps.assetGen.badQuality', {
          modelId: cap.modelId,
          quality,
          supported: qualityLevels.join('/'),
        }),
      )
    }
  }
  let seed: number | null = null
  if (input.seed !== undefined && input.seed !== null) {
    if (cap.seed !== true) {
      throw new WorkbenchError(
        'badSeed',
        mainI18n.t('mainWorkbenchOps.assetGen.seedUnregistered', { modelId: cap.modelId }),
      )
    }
    const s = Number(input.seed)
    if (!Number.isInteger(s) || s < 0 || s > 4_294_967_295) {
      throw new WorkbenchError(
        'badSeed',
        mainI18n.t('mainWorkbenchOps.assetGen.badSeed', { raw: String(input.seed) }),
      )
    }
    seed = s
  }
  function unitParam(raw: number | undefined, allowed: boolean, code: string, label: string): number | null {
    if (raw === undefined || raw === null) return null
    if (!allowed) {
      throw new WorkbenchError(
        code,
        mainI18n.t('mainWorkbenchOps.assetGen.capabilityUnregisteredGeneric', {
          modelId: cap.modelId,
          label,
        }),
      )
    }
    const v = Number(raw)
    if (!Number.isFinite(v) || v < 0 || v > 1) {
      throw new WorkbenchError(
        code,
        mainI18n.t('mainWorkbenchOps.assetGen.unitOutOfRange', { label, raw: String(raw) }),
      )
    }
    return v
  }
  const styleStrength = unitParam(
    input.styleStrength,
    cap.styleStrength === true,
    'badStyleStrength',
    mainI18n.t('mainWorkbenchOps.assetGen.styleStrengthLabel'),
  )
  const referenceWeight = unitParam(
    input.referenceWeight,
    cap.referenceWeight === true,
    'badReferenceWeight',
    mainI18n.t('mainWorkbenchOps.assetGen.referenceWeightLabel'),
  )
  const outputFormat = String(input.outputFormat ?? '').trim().toLowerCase()
  const outputFormats = cap.outputFormats ?? []
  if (outputFormat) {
    if (outputFormats.length === 0) {
      throw new WorkbenchError(
        'badOutputFormat',
        mainI18n.t('mainWorkbenchOps.assetGen.outputFormatUnregistered', { modelId: cap.modelId }),
      )
    }
    if (!outputFormats.map((f) => f.toLowerCase()).includes(outputFormat)) {
      throw new WorkbenchError(
        'badOutputFormat',
        mainI18n.t('mainWorkbenchOps.assetGen.badOutputFormat', {
          modelId: cap.modelId,
          format: outputFormat,
          supported: outputFormats.join('/'),
        }),
      )
    }
  }
  const advanced: Record<string, unknown> = {
    ...(negativePrompt ? { negativePrompt } : {}),
    ...(quality ? { quality } : {}),
    ...(seed !== null ? { seed } : {}),
    ...(styleStrength !== null ? { styleStrength } : {}),
    ...(referenceWeight !== null ? { referenceWeight } : {}),
    ...(outputFormat ? { outputFormat } : {}),
  }

  const refs = checkReferenceImages(db, root, cap, input.referenceImages)

  return {
    target,
    aspectRatio,
    size,
    resolution,
    advanced,
    refs,
    providerSupportsN: cap.supportsNativeN === true,
  }
}

/** 生成数量：1–4 的整数（张数是任务层拆分，不是模型能力） */
export function normalizeGenerateCount(raw: unknown, fallback = 1): number {
  const value = raw === undefined || raw === null || raw === '' ? fallback : Number(raw)
  if (!Number.isInteger(value) || value < 1 || value > MAX_GENERATE_COUNT) {
    throw new WorkbenchError(
      'badCount',
      mainI18n.t('mainWorkbenchOps.assetGen.badCount', {
        max: MAX_GENERATE_COUNT,
        raw: String(raw),
      }),
    )
  }
  return value
}

/** 目标视图：空串 = 按资产类型默认视图（R-032 只认注册表） */
function resolveViewKindForAsset(assetType: AssetType, raw: string | undefined): string {
  const wanted = String(raw ?? '').trim()
  if (!wanted) return defaultViewKind(assetType as 'character' | 'scene' | 'prop')
  if (!isRegisteredViewKind(wanted, assetType as 'character' | 'scene' | 'prop')) {
    throw new WorkbenchError(
      'badViewKind',
      mainI18n.t('mainWorkbenchOps.assetGen.badViewKind', {
        label: assetLabelOf(assetType),
        viewKind: wanted,
      }),
    )
  }
  return wanted
}

/** 资产资料拼提示词（visual_prompt 优先；描述取本资产对应的字段） */
function profilePromptOf(detail: AssetDetail, assetType: AssetType): string {
  const descriptionField = assetType === 'character' ? 'background' : 'description'
  const raw = detail.fields[descriptionField]
  return buildAssetPromptDraft({
    assetName: detail.name,
    assetType,
    description: raw === null || raw === undefined ? '' : String(raw),
    visualPrompt: detail.fields.visual_prompt == null ? null : String(detail.fields.visual_prompt),
    projectVisualStyle: detail.projectVisualStyle ?? null,
  }, promptLanguage())
}

/**
 * 解析批量出图的提示词：显式 → 锚点提示词 → 资产资料。
 *
 * 与 UI-07 同一套解析：锚点提示词 = 该资产 `doc_prompt(prompt_type=image,
 * purpose=anchor)` 的正文 + 项目视觉定位（`buildAnchorPromptDraft`）；
 * 没有锚点提示词就回退资产资料（`buildAssetPromptDraft`），来源如实记 assetProfile。
 */
export function resolveAssetPrompt(
  db: DatabaseSync,
  assetType: AssetType,
  assetBizId: string,
  source: PromptSource | undefined,
  explicitPrompt: string | undefined,
  viewKind?: string,
): { prompt: string; promptSource: PromptSource } {
  let detail: AssetDetail
  try {
    detail = assetDetail(db, { assetType, assetBizId })
  } catch {
    throw new WorkbenchError(
      'assetNotFound',
      mainI18n.t('mainWorkbenchOps.assetGen.assetNotFound', {
        label: assetLabelOf(assetType),
        assetBizId,
      }),
    )
  }
  const anchor = detail.prompts.find((p) => (
    p.promptType.trim().toLowerCase() === 'image'
    && (p.purpose ?? '').trim().toLowerCase() === 'anchor'
    && String(p.content ?? '').trim().length > 0
  )) ?? null

  let base: string
  let promptSource: PromptSource
  const explicit = String(explicitPrompt ?? '').trim()
  if (explicit) {
    base = explicit
    promptSource = source ?? 'manual'
  } else {
    const wanted: PromptSource = source ?? 'anchorPrompt'
    if (wanted === 'anchorPrompt' && anchor) {
      base = buildAnchorPromptDraft({
        promptContent: anchor.content,
        projectVisualStyle: detail.projectVisualStyle,
      }, promptLanguage())
      promptSource = 'anchorPrompt'
    } else {
      // 锚点提示词缺失（或来源就是资产资料）→ 用资产资料拼；来源不伪造成 anchorPrompt
      base = profilePromptOf(detail, assetType)
      promptSource = 'assetProfile'
    }
  }

  const view = String(viewKind ?? '').trim()
  if (!view) return { prompt: base, promptSource }
  const fields = detail.fields ?? {}
  const containsPerson = assetType === 'prop' ? String(fields.contains_person ?? '').trim() : ''
  const hasAssetReference = assetType === 'prop' && (
    containsPerson === 'character'
      ? true
      : containsPerson === 'none'
        ? false
        : detail.references.length > 0
  )
  const hasUnknownPerson = assetType === 'prop' && (
    containsPerson === 'unnamed'
      ? true
      : containsPerson === '' && String(fields.notes ?? '').includes('画面内人物为无名者')
  )
  return {
    prompt: buildViewPrompt({
      assetType: assetType as 'character' | 'scene' | 'prop',
      viewKind: view,
      basePrompt: base,
      hasAssetReference,
      hasUnknownPerson,
      containsPerson,
      subjectType: assetType === 'character' ? String(fields.subject_type ?? '').trim() : '',
    }, promptLanguage()).prompt,
    promptSource,
  }
}

interface CreateAssetImageJobInput {
  spec: ResolvedImageSpec
  assetType: AssetType
  assetBizId: string
  prompt: string
  promptSource?: PromptSource
  viewKind?: string
  /** 用户选的总张数（= 本次任务数）；每条任务 n 固定 1 */
  requestedCount: number
  /** 这一张在本资产里的序号（1 起） */
  batchIndex: number
  batchGroupId: string
  batchAssetCount: number
  /** 本批次第几个资产（1 起） */
  batchAssetIndex: number
  /** 道具 → 角色引用快照（只对道具；随任务固定，可追溯） */
  assetReferences?: AssetReferenceSnapshot[]
}

/**
 * 建**一条** n=1 的图片任务（一张一个任务，问题 6）。
 *
 * 快照保留 `requestedCount` / `submittedCount` / `perCallN` 语义（用户选了几张、
 * 每次请求几张），同时记录批次字段，任务中心据此把整批拉出来。
 */
function createAssetImageJob(db: DatabaseSync, input: CreateAssetImageJobInput): JobRow {
  const spec = input.spec
  const viewKind = String(input.viewKind ?? '').trim()
  return createJob(db, {
    kind: 'image',
    providerId: spec.target.providerId,
    modelId: spec.target.modelId,
    shotBizId: null,
    request: {
      prompt: input.prompt,
      ...(spec.aspectRatio ? { aspectRatio: spec.aspectRatio } : {}),
      ...(spec.size ? { size: spec.size } : {}),
      ...(spec.resolution ? { resolution: spec.resolution } : {}),
      // 任务层已按张拆分：单条任务永远只请求 1 张
      n: 1,
      requestedCount: input.requestedCount,
      submittedCount: input.requestedCount,
      perCallN: 1,
      providerSupportsN: spec.providerSupportsN,
      ...spec.advanced,
      ...(spec.refs.length > 0
        ? {
          // B-17 / B-19：来源 + 用途随任务快照固定，历史可追溯（UI-07 §11.3 / §20）
          referenceImages: spec.refs.map((r) => ({
            ...(r.source === 'version' ? { bizId: r.biz_id } : { mediaFileBizId: r.biz_id }),
            mediaFileBizId: r.media_file_biz_id,
            source: r.source,
            fileName: r.file_name,
            relPath: r.rel_path,
            sha256: r.sha256,
            ...(r.purpose ? { purpose: r.purpose } : {}),
          })),
        }
        : {}),
      // 道具自动并入的角色参考图：快照记 source / target / usage，历史可追溯
      ...(input.assetReferences && input.assetReferences.length > 0
        ? { assetReferences: input.assetReferences }
        : {}),
      // UI-07 的生成对象（结果下载只落文件，保存靠 media.saveResult，R-026）
      assetType: input.assetType,
      assetBizId: input.assetBizId,
      ...(viewKind ? { viewKind } : {}),
      ...(input.promptSource ? { promptSource: input.promptSource } : {}),
      // 任务层拆分的批次字段（问题 6/8）：任务中心按 batchGroupId 看整批
      batchGroupId: input.batchGroupId,
      batchAssetCount: input.batchAssetCount,
      batchAssetIndex: input.batchAssetIndex,
      batchCountPerAsset: input.requestedCount,
      batchIndex: input.batchIndex,
    },
  })
}

function reasonOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export interface GenerateAssetImageInput extends ImageRequestParams {
  assetType: AssetType
  assetBizId: string
  prompt: string
  n?: number
  promptSource?: PromptSource
  /** 目标用途/视图（R-032）；不传 = 空串（未指定） */
  viewKind?: string
}

/**
 * 建 image 任务并立即跑一轮（与分镜出图同一条任务链路）。
 *
 * 校验不通过一律抛 `WorkbenchError`（带 code），**不建任务**。
 */
export async function generateAssetImage(
  db: DatabaseSync,
  root: string,
  input: GenerateAssetImageInput,
): Promise<WorkbenchGenerateResult> {
  if (!String(root ?? '').trim()) {
    throw new WorkbenchError('badRoot', mainI18n.t('mainWorkbenchOps.shared.badRoot'))
  }
  if (!ASSET_TABLES[input.assetType]) {
    throw new WorkbenchError(
      'badAssetType',
      mainI18n.t('mainWorkbenchOps.assetGen.noAssetTypeForImages', {
        assetType: input.assetType,
      }),
    )
  }

  const assetBizId = String(input.assetBizId ?? '').trim()
  if (!assetBizId) {
    throw new WorkbenchError('badAsset', mainI18n.t('mainWorkbenchOps.shared.assetBizIdRequired'))
  }
  if (!hasAsset(db, input.assetType, assetBizId)) {
    throw new WorkbenchError(
      'assetNotFound',
      mainI18n.t('mainWorkbenchOps.assetGen.assetNotFound', {
        label: assetLabelOf(input.assetType),
        assetBizId,
      }),
    )
  }

  const rawPrompt = String(input.prompt ?? '').trim()
  if (!rawPrompt) {
    throw new WorkbenchError('emptyPrompt', mainI18n.t('mainWorkbenchOps.shared.emptyPrompt'))
  }

  // R-032：用途/视图只认注册表；空串 = 未指定（调用方没给），不在这里猜默认
  const viewKind = String(input.viewKind ?? '').trim()
  const viewAssetKind = input.assetType === 'shot' ? null : input.assetType
  if (viewKind) {
    if (!viewAssetKind) {
      throw new WorkbenchError(
        'badAssetType',
        mainI18n.t('mainWorkbenchOps.assetGen.shotNoViewDimension', { assetType: input.assetType }),
      )
    }
    if (!isRegisteredViewKind(viewKind, viewAssetKind)) {
      throw new WorkbenchError(
        'badViewKind',
        mainI18n.t('mainWorkbenchOps.assetGen.badViewKind', {
          label: assetLabelOf(input.assetType),
          viewKind,
        }),
      )
    }
  }

  // 与批量共用同一套提示词解析：显式提示词 / 锚点提示词 / 资产资料，
  // 再按目标视图追加模板；视图段重复调用不会叠加。
  const resolved = resolveAssetPrompt(
    db,
    input.assetType,
    assetBizId,
    input.promptSource,
    rawPrompt,
    viewKind,
  )
  const prompt = resolved.prompt

  // 道具 → 角色引用：先取到模型能力（决定能否写 purpose=appearance），
  // 再把自动参考图并进显式参考图，统一走 resolveImageSpec 的能力 / 文件校验。
  const target = resolveImageTarget({ providerId: input.providerId, modelId: input.modelId })
  const requestedAspect = String(input.aspectRatio ?? '').trim()
    || inferAspectRatioFromText(prompt, target.capability.aspectRatios)
    || ''
  const assetReference = input.assetType === 'prop'
    ? resolveAssetReferences(db, { propBizId: assetBizId, capability: target.capability })
    : { images: [], snapshots: [] }
  const spec = resolveImageSpec(db, root, {
    ...input,
    aspectRatio: requestedAspect,
    referenceImages: mergeReferenceImages(input.referenceImages, assetReference.images),
  })

  // 张数是任务层拆分：N 张 = N 条 n=1 任务（问题 6）；只校验工具上限，
  // 不再看模型 candidateCount（R-017 的旧能力项已废弃）
  const requestedCount = normalizeGenerateCount(input.n)

  // 一张一个任务（问题 6）：N 张 = N 条 n=1 任务，快照保留 requestedCount / perCallN
  const batchGroupId = newBatchGroupId()
  const created: JobRow[] = []
  for (let index = 1; index <= requestedCount; index += 1) {
    created.push(createAssetImageJob(db, {
      spec,
      assetType: input.assetType,
      assetBizId,
      prompt,
      promptSource: resolved.promptSource,
      viewKind,
      requestedCount,
      batchIndex: index,
      batchGroupId,
      batchAssetCount: 1,
      batchAssetIndex: 1,
      assetReferences: assetReference.snapshots,
    }))
  }

  await runOnce(db)
  ensureJobLoop(db, root)
  const first = getJobRow(db, created[0]!.bizId)
  return {
    jobBizId: first.bizId,
    status: first.status,
    jobBizIds: created.map((j) => j.bizId),
    batchGroupId,
  }
}

/** 批量资产出图输入：每个资产一张列表项 + 批次级参数 */
export interface GenerateAssetBatchInput extends ImageRequestParams {
  items: AssetBatchGenerateItem[]
  /** 每资产默认张数（1/2/4）；item.count 优先 */
  count?: number
  /** 默认提示词来源（默认 anchorPrompt） */
  promptSource?: PromptSource
}

/**
 * 批量资产出图（问题 8）：**每个资产 × 每资产张数各建一条 n=1 任务**。
 *
 * 规则：
 *   · 服务商 / 模型 / 参数整批解析一次（解析失败一个任务都不建）；
 *   · 逐资产校验资产存在、目标视图合法、提示词能解析；单条失败进 skipped，不拖垮其它资产；
 *   · 目标视图不传 = 该资产类型的默认视图（角色定妆照 / 场景空镜 / 道具单品特写）；
 *   · 提示词默认用资产锚点提示词，没有锚点提示词回退资产资料（与 UI-07 同一套解析）；
 *   · 结果仍按资产归属、仍是临时结果（R-026：不自动保存 / 采用 / 设默认）。
 */
export async function generateAssetBatch(
  db: DatabaseSync,
  root: string,
  input: GenerateAssetBatchInput,
): Promise<AssetBatchGenerateResult> {
  if (!String(root ?? '').trim()) {
    throw new WorkbenchError('badRoot', mainI18n.t('mainWorkbenchOps.shared.badRoot'))
  }

  const items = (input.items ?? [])
    .map((item) => ({
      ...item,
      assetBizId: String(item.assetBizId ?? '').trim(),
    }))
    .filter((item) => Boolean(item.assetBizId))
  if (items.length === 0) {
    throw new WorkbenchError('emptyBatch', mainI18n.t('mainWorkbenchOps.assetGen.emptyBatch'))
  }

  const defaultCount = normalizeGenerateCount(input.count ?? 1)
  const spec = resolveImageSpec(db, root, input)
  const batchGroupId = newBatchGroupId()

  const created: { row: JobRow; assetType: AssetType; assetBizId: string; viewKind: string }[] = []
  const skipped: AssetBatchGenerateSkip[] = []

  items.forEach((item, itemIndex) => {
    const assetType = item.assetType
    const assetBizId = item.assetBizId
    try {
      if (!ASSET_TABLES[assetType]) {
        throw new WorkbenchError(
          'badAssetType',
          mainI18n.t('mainWorkbenchOps.assetGen.batchImageOnlyAssetTypes', {
            assetType: String(assetType),
          }),
        )
      }
      if (!hasAsset(db, assetType, assetBizId)) {
        throw new WorkbenchError(
          'assetNotFound',
          mainI18n.t('mainWorkbenchOps.assetGen.assetNotFound', {
            label: assetLabelOf(assetType),
            assetBizId,
          }),
        )
      }
      const count = normalizeGenerateCount(item.count ?? defaultCount)
      const viewKind = resolveViewKindForAsset(assetType, item.viewKind)
      const resolved = resolveAssetPrompt(
        db,
        assetType,
        assetBizId,
        item.promptSource ?? input.promptSource,
        item.prompt,
        viewKind,
      )
      if (!resolved.prompt.trim()) {
        throw new WorkbenchError(
          'emptyPrompt',
          mainI18n.t('mainWorkbenchOps.assetGen.emptyPromptNoProfile'),
        )
      }
      // 没显式给批次比例时，每条资产按自己的最终提示词识别比例（例如 16:9 横屏）；
      // 模型不支持提示词里的比例时，仍按模型默认 / 用户显式参数走。
      const explicitAspect = String(input.aspectRatio ?? '').trim()
      const inferredAspect = explicitAspect
        ? ''
        : (inferAspectRatioFromText(resolved.prompt, spec.target.capability.aspectRatios) ?? '')
      const itemInput: ImageRequestParams = inferredAspect && inferredAspect !== spec.aspectRatio
        ? { ...input, aspectRatio: inferredAspect }
        : input
      // 每个资产可以覆盖自己的参考图；道具仍按**自己的** asset_reference
      // 合并自动角色引用，整批不能共用一套。
      const itemHasRefs = item.referenceImages !== undefined
      let itemSpec = inferredAspect && inferredAspect !== spec.aspectRatio
        ? resolveImageSpec(db, root, itemInput)
        : spec
      let assetReferences: AssetReferenceSnapshot[] = []
      if (assetType === 'prop') {
        const assetReference = resolveAssetReferences(db, {
          propBizId: assetBizId,
          capability: spec.target.capability,
        })
        assetReferences = assetReference.snapshots
        if (itemHasRefs || assetReference.images.length > 0) {
          itemSpec = resolveImageSpec(db, root, {
            ...itemInput,
            referenceImages: mergeReferenceImages(
              item.referenceImages ?? input.referenceImages,
              assetReference.images,
            ),
          })
        }
      } else if (itemHasRefs) {
        itemSpec = resolveImageSpec(db, root, {
          ...itemInput,
          referenceImages: item.referenceImages,
        })
      }
      for (let index = 1; index <= count; index += 1) {
        created.push({
          row: createAssetImageJob(db, {
            spec: itemSpec,
            assetType,
            assetBizId,
            prompt: resolved.prompt,
            promptSource: resolved.promptSource,
            viewKind,
            requestedCount: count,
            batchIndex: index,
            batchGroupId,
            batchAssetCount: items.length,
            batchAssetIndex: itemIndex + 1,
            assetReferences,
          }),
          assetType,
          assetBizId,
          viewKind,
        })
      }
    } catch (e) {
      skipped.push({ assetType, assetBizId, reason: reasonOf(e) })
    }
  })

  if (created.length > 0) {
    // 批量提交只建任务并启动队列，不在此等待首轮执行（否则弹窗会一直卡在“提交中”）
    ensureJobLoop(db, root)
  }

  return {
    batchGroupId,
    jobs: created.map((entry) => ({
      jobBizId: entry.row.bizId,
      assetType: entry.assetType,
      assetBizId: entry.assetBizId,
      viewKind: entry.viewKind,
      status: getJobRow(db, entry.row.bizId).status,
    })),
    skipped,
  }
}
