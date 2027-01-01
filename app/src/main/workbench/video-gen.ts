/**
 * UI-09 视频生成工作区 —— 领域层。
 *
 * 边界（R-010 / R-026 / R-027 / R-028 / R-029 / R-004）：
 *   - 任务状态、文件状态、结果审核状态是**三层**，谁都不顶替谁；
 *   - 任务必须固定具体镜头图片版本（R-010），快照 19 项来自
 *     `界面设计讨论10.txt:709-733`，创建后不再改；
 *   - 生成结果不自动成为候选（R-026）：结果只存在于文件；用户显式「保存到当前镜头」
 *     才建 `pending_review` 版本，之后才能采用 / 暂不采用 / 删除（E-15）；
 *   - 下载失败只落在结果文件状态上，任务仍是 succeeded，可重新下载但不重新生成（R-004）。
 *
 * 本模块只依赖领域层与任务基础设施，不认识 IPC / electron。
 */

import type { DatabaseSync } from 'node:sqlite'
import { existsSync, statSync } from 'node:fs'
import type {
  JobRow,
  JobStatus,
  MediaSaveResult,
  ShotVoiceResolved,
  VideoGenCheck,
  VideoGenContext,
  VideoGenGenerateResult,
  VideoGenHistoryRow,
  VideoGenRedownloadOutcome,
  VideoGenResultRow,
  VideoGenReviewOutcome,
  VideoModelOption,
  VideoModelStatus,
  VideoReferenceInput,
  VideoReviewStatus,
  WorkbenchAssetRefPick,
  WorkbenchVideoStatus,
} from '@shared/ipc-contract'
import {
  addAttempt,
  createJob,
  getJobRow,
  listResults,
  markResultDownloaded,
  markResultDownloading,
  markResultFailed,
  setResultDownloadProgress,
} from '../jobs/store.ts'
import { ensureJobLoop } from '../jobs/loop.ts'
import { runOnce } from '../jobs/worker.ts'
import { downloadFailureErrorType, downloadVideoResult } from '../jobs/download.ts'
import { getProvider, hasProvider, listProviders } from '../providers/registry.ts'
import { inferAspectRatioFromText } from '../../shared/aspect-ratio.ts'
import { modelStateOf } from '../providers/model-status.ts'
import type { FetchResult, ModelCapability } from '../providers/types.ts'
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
import { readManifest } from '../project/manifest.ts'
import { sha256File, sha256Text } from '../project/hash.ts'
import { recordMediaUsage } from '../project/media-usage.ts'
import { saveResult } from '../project/media-result.ts'
import { adoptVersion, rejectVersion } from '../project/media-assets.ts'
import { transitionReview } from '../project/media-review.ts'
import { isMediaVersionDeleted } from '../project/media-default.ts'
import { resolveShotVoice } from '../project/voice.ts'
import { assertShotDurationReady } from '../domain/shot-duration.ts'
import { resolveMediaFile } from '../domain/media-file-identity.ts'
import { withTransaction } from '../db/change-log.ts'
import { VIDEO_REVIEW_STATUSES } from '../../shared/status.ts'
import { WorkbenchError } from './shots.ts'
import { videoContext as buildWorkbenchVideoContext } from './images.ts'
import { workbenchTree } from './tree.ts'
import { listShotRefs, readShotRef } from './shot-refs.ts'
import { shotAssetSnapshot } from './shot-prepare.ts'
import mainI18n from '../i18n.ts'

/** 自动提示词脚手架语言：跟随主进程当前界面语言，非英文一律回退简体中文。 */
function promptLanguage(): 'zh-CN' | 'en-US' {
  return mainI18n.language === 'en-US' ? 'en-US' : 'zh-CN'
}

/** 额外参考图上限（任务要求：仅支持时最多 4 张） */
export const MAX_VIDEO_REFERENCE_IMAGES = 4

const VIDEO_INPUT_MAX_BYTES = 50 * 1024 * 1024

interface ProjectRow {
  biz_id: string
  name: string
}

interface ShotRow {
  biz_id: string
  episode_biz_id: string
  scene_occurrence_biz_id: string | null
  scene_biz_id: string | null
  shot_number: number
  shot_description: string | null
  dialogue: string | null
  duration: number | null
  shot_size: string | null
  camera_angle: string | null
  camera_movement: string | null
  sound_note: string | null
}

interface VersionFileRow {
  biz_id: string
  media_file_biz_id: string
  asset_type: string
  asset_biz_id: string
  media_kind: string
  review_status: string
  created_at: number
  rel_path: string
  file_name: string
  mime: string
  size: number
  sha256: string
  lifecycle: string
  file_health: string
}

interface ReferenceRow {
  biz_id: string
  rel_path: string
  mime: string
  sha256: string
  lifecycle: string
  review_status: string
  /** 迁移 44 起唯一删除标记（E-17；旧行可能还写着 review_status='deleted'） */
  deleted_at: number | null
}

interface Target {
  providerId: string
  providerName: string
  modelId: string
  capability: ModelCapability
}

function providerNameOf(providerId: string): string {
  return listProviders().find((p) => p.providerId === providerId)?.name ?? providerId
}

// ---------- 模型清单（U09-01 五态） ----------

/** 视频模型状态映射的输入：只来自 providers.json + 凭据库，不按模型名猜 */
export interface VideoModelStateInput {
  /** providers.json 里的服务商记录；程序内注册（内置 / 测试适配器）没有记录时为 null */
  provider: ProviderRecord | null
  /** providers.json 里该模型的记录（没登记时为 null） */
  model: ModelRecord | null
  /** 凭据库里已有该服务商的 API Key（authType=none 时用不到） */
  hasApiKey: boolean
  /** 服务商因余额不足被暂停（settings.pausedProviders） */
  paused: boolean
}

export interface VideoModelState {
  status: VideoModelStatus
  /** 状态原因：非 available 时给界面显示，并用它决定「前往模型与 API 设置」的文案 */
  reason: string | null
}

/**
 * 视频模型五态（UI-09 §7.3 / 10.txt:495-499）：
 * 可用 / 未配置 API / 配置错误 / 暂不可用 / 能力信息未知。
 *
 * 映射本体在 `providers/model-status.ts`（图片侧 B-21 共用同一套），这里只保留视频侧导出名。
 */
export function videoModelStatusOf(input: VideoModelStateInput): VideoModelState {
  return modelStateOf(input)
}

function modelOptionOf(
  providerId: string,
  cap: ModelCapability,
  state: VideoModelState,
): VideoModelOption {
  return {
    providerId,
    providerName: providerNameOf(providerId),
    modelId: cap.modelId,
    status: state.status,
    reason: state.reason,
    aspectRatios: [...cap.aspectRatios],
    durationsSec: [...cap.durationsSec],
    durationAuto: cap.durationAuto === true,
    resolutions: [...cap.resolutions],
    supportsMultiReference: Boolean(cap.multiReference),
    maxReferenceImages: cap.multiReference ? MAX_VIDEO_REFERENCE_IMAGES : 0,
    supportsFirstLastFrame: Boolean(cap.firstLastFrame),
    supportsAudio: Boolean(cap.audio),
    supportsVoiceReference: Boolean(cap.acceptsVoiceReference),
    costEstimate: Boolean(cap.costEstimate),
    // U09-09：未登记 = 要求提示词（保持既有行为）；只有显式登记 false 才允许空
    promptRequired: cap.promptRequired !== false,
    // U09-08：未登记 = 不按输入图自动定比例
    aspectFromInput: cap.aspectFromInput === true,
  }
}

function readStoreForModels(): ProviderStoreFile {
  try {
    return readProviderStore()
  } catch {
    // 读配置失败（没有数据目录 / 文件坏了）按「什么都没有」处理，不让模型清单接口整个失败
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
 * 视频模型清单（R-017：能力只读适配器登记；U09-01：状态来自真实配置）。
 *
 * 只列**已注册适配器**登记的视频模型，并按 providers.json / 凭据库推出五态；
 * 一条都没有时给一条 `notConfigured` 占位（与图片侧 `asset-gen.ts` 同口径），
 * 绝不按模型名编造清单。
 */
export function listVideoModels(): VideoModelOption[] {
  const out: VideoModelOption[] = []
  const store = readStoreForModels()
  const paused = pausedIds()
  for (const info of listProviders()) {
    const adapter = getProvider(info.providerId)
    const provider = store.providers.find((p) => p.id === info.providerId) ?? null
    const hasApiKey = provider ? hasApiKeyOf(provider) : false
    const isPaused = paused.has(info.providerId)
    for (const cap of adapter.getModelCapabilities().filter((c) => c.kind === 'video')) {
      const model = provider
        ? (store.models.find(
          (m) => m.providerId === info.providerId && m.modelId === cap.modelId && m.kind === 'video',
        ) ?? null)
        : null
      const state = videoModelStatusOf({ provider, model, hasApiKey, paused: isPaused })
      out.push(modelOptionOf(info.providerId, cap, state))
    }
  }
  if (out.length === 0) {
    let config: ReturnType<typeof getProviderConfig> = null
    try {
      config = getProviderConfig(OPENAI_IMAGE_PROVIDER_ID)
    } catch {
      config = null
    }
    out.push({
      providerId: OPENAI_IMAGE_PROVIDER_ID,
      providerName: mainI18n.t('mainWorkbenchCore.videoGen.providerName'),
      modelId: '',
      status: 'notConfigured',
      reason: config
        ? mainI18n.t('mainWorkbenchCore.videoGen.reasonConfiguredNoModel')
        : mainI18n.t('mainWorkbenchCore.videoGen.reasonNotConfigured'),
      aspectRatios: [],
      durationsSec: [],
      resolutions: [],
      supportsMultiReference: false,
      maxReferenceImages: 0,
      supportsFirstLastFrame: false,
      supportsAudio: false,
      supportsVoiceReference: false,
      costEstimate: false,
      promptRequired: true,
      aspectFromInput: false,
    })
  }
  return out
}

/** 选服务商 + 模型，拿到能力登记 */
function resolveTarget(model: { providerId?: string; modelId?: string } | undefined): Target {
  const wantedProvider = String(model?.providerId ?? '').trim()
  const wantedModel = String(model?.modelId ?? '').trim()

  const providerIds = wantedProvider
    ? [wantedProvider]
    : listProviders().map((p) => p.providerId)

  for (const providerId of providerIds) {
    if (!hasProvider(providerId)) {
      throw new WorkbenchError(
        'provider_not_found',
        mainI18n.t('mainWorkbenchCore.videoGen.providerNotRegistered', { provider: providerId }),
      )
    }
    const adapter = getProvider(providerId)
    const caps = adapter.getModelCapabilities().filter((c) => c.kind === 'video')
    const cap = wantedModel ? caps.find((c) => c.modelId === wantedModel) : caps[0]
    if (!cap) {
      if (wantedProvider) {
        throw new WorkbenchError(
          'modelUnavailable',
          mainI18n.t('mainWorkbenchCore.videoGen.providerNoVideoModel', {
            provider: providerId,
            model: wantedModel ? ` ${wantedModel}` : '',
          }),
        )
      }
      continue
    }
    return {
      providerId,
      providerName: providerNameOf(providerId),
      modelId: cap.modelId,
      capability: cap,
    }
  }

  throw new WorkbenchError(
    'noVideoModel',
    wantedProvider
      ? mainI18n.t('mainWorkbenchCore.videoGen.providerUnavailable', { provider: wantedProvider })
      : mainI18n.t('mainWorkbenchCore.videoGen.noVideoService'),
  )
}

/** 校验第 11 项：API 配置是否有效（只对认识的已配置服务商查凭据） */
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
      mainI18n.t('mainWorkbenchCore.videoGen.apiNotConfigured', { provider: providerId }),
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
      mainI18n.t('mainWorkbenchCore.videoGen.apiKeyMissing', { provider: providerId }),
    )
  }
}

// ---------- 读取与校验 ----------

function readProject(db: DatabaseSync, root: string): ProjectRow {
  // 项目有效性：工程表存在且 id=1（建工程时必写）。
  // 项目身份优先用资料中心的 doc_project_info；还没导入资料时用 manifest.entityId 作稳定身份。
  const base = db.prepare(`SELECT name FROM project WHERE id = 1`).get() as { name?: string } | undefined
  if (!base) {
    throw new WorkbenchError('projectInvalid', mainI18n.t('mainWorkbenchCore.videoGen.projectInvalidNoRecord'))
  }
  const doc = db
    .prepare(`SELECT biz_id, name FROM doc_project_info WHERE id = 1 AND deleted_at IS NULL`)
    .get() as { biz_id?: string; name?: string } | undefined
  let entityId = ''
  try {
    entityId = readManifest(root)?.entityId ?? ''
  } catch {
    entityId = ''
  }
  const bizId = String(doc?.biz_id ?? entityId ?? '').trim()
  if (!bizId) {
    throw new WorkbenchError('projectInvalid', mainI18n.t('mainWorkbenchCore.videoGen.projectInvalidNoIdentity'))
  }
  return {
    biz_id: bizId,
    name: String(doc?.name ?? base.name ?? ''),
  }
}

function readShot(db: DatabaseSync, shotBizId: string): ShotRow {
  const row = db
    .prepare(
      `SELECT biz_id, episode_biz_id, scene_occurrence_biz_id, scene_biz_id,
              shot_number, shot_description, dialogue, duration,
              shot_size, camera_angle, camera_movement, sound_note
       FROM doc_shot WHERE biz_id = ? AND deleted_at IS NULL LIMIT 1`,
    )
    .get(shotBizId) as ShotRow | undefined
  if (!row) {
    throw new WorkbenchError('shotNotFound', mainI18n.t('mainWorkbenchCore.common.shotNotFound', { shot: shotBizId }))
  }
  return row
}

function readVersionFile(db: DatabaseSync, versionBizId: string): VersionFileRow {
  const row = db
    .prepare(
      `SELECT v.biz_id, v.media_file_biz_id, v.asset_type, v.asset_biz_id,
              v.media_kind, v.review_status, v.created_at,
              f.rel_path, f.file_name, f.mime, f.size, f.sha256,
              f.lifecycle, f.status AS file_health
       FROM doc_media_version v
       JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
       WHERE v.biz_id = ?`,
    )
    .get(versionBizId) as VersionFileRow | undefined
  if (!row) {
    throw new WorkbenchError(
      'inputVersionNotFound',
      mainI18n.t('mainWorkbenchCore.common.inputVersionNotFound', { version: versionBizId }),
    )
  }
  return row
}

/** 进入时 7 项校验；任一失败都抛明确原因（UI 显示错误 + 返回入口） */
function checkInput(db: DatabaseSync, root: string, shotBizId: string, versionBizId: string): {
  project: ProjectRow
  shot: ShotRow
  version: VersionFileRow
  checks: VideoGenCheck[]
} {
  const checks: VideoGenCheck[] = []
  const done = (key: string, label: string): void => {
    checks.push({ key, label, ok: true, message: null })
  }

  // ① 项目有效
  const project = readProject(db, root)
  done('project', mainI18n.t('mainWorkbenchCore.videoGen.checkProject'))

  // ② 镜头存在
  const shot = readShot(db, shotBizId)
  done('shot', mainI18n.t('mainWorkbenchCore.videoGen.checkShot'))

  // ③ 图片版本存在
  const version = readVersionFile(db, versionBizId)
  done('version', mainI18n.t('mainWorkbenchCore.videoGen.checkVersion'))

  // ④ 图片可读取（登记文件有效 + 在盘 + 非空）
  if (version.lifecycle !== 'active') {
    throw new WorkbenchError(
      'inputFileUnreadable',
      mainI18n.t('mainWorkbenchCore.videoGen.inputFileUnavailable', {
        version: versionBizId,
        lifecycle: version.lifecycle,
      }),
    )
  }
  if (!String(version.mime).startsWith('image/')) {
    throw new WorkbenchError(
      'inputVersionNotImage',
      mainI18n.t('mainWorkbenchCore.videoGen.inputNotImage', {
        version: versionBizId,
        mime: version.mime,
      }),
    )
  }
  const absPath = abs(root, version.rel_path)
  if (!existsSync(absPath)) {
    throw new WorkbenchError(
      'inputFileMissing',
      mainI18n.t('mainWorkbenchCore.videoGen.inputFileMissing', { path: version.rel_path }),
    )
  }
  const diskSize = statSync(absPath).size
  if (diskSize <= 0) {
    throw new WorkbenchError(
      'inputFileInvalid',
      mainI18n.t('mainWorkbenchCore.videoGen.inputFileEmpty', { path: version.rel_path }),
    )
  }
  if (diskSize > VIDEO_INPUT_MAX_BYTES) {
    throw new WorkbenchError(
      'inputFileInvalid',
      mainI18n.t('mainWorkbenchCore.videoGen.inputFileTooLarge', {
        bytes: diskSize,
        path: version.rel_path,
      }),
    )
  }
  done('readable', mainI18n.t('mainWorkbenchCore.videoGen.checkReadable'))

  // ⑤ 图片属于当前镜头
  if (version.asset_type !== 'shot' || version.asset_biz_id !== shot.biz_id) {
    throw new WorkbenchError(
      'inputVersionNotShot',
      mainI18n.t('mainWorkbenchCore.videoGen.inputVersionNotShot', {
        version: versionBizId,
        shot: shotBizId,
        assetType: version.asset_type,
        assetBizId: version.asset_biz_id,
      }),
    )
  }
  done('belongsToShot', mainI18n.t('mainWorkbenchCore.videoGen.checkBelongsToShot'))

  // ⑥ 图片已采用
  if (version.review_status !== 'adopted') {
    throw new WorkbenchError(
      'inputVersionNotAdopted',
      mainI18n.t('mainWorkbenchCore.videoGen.inputVersionNotAdopted', {
        version: versionBizId,
        status: version.review_status,
      }),
    )
  }
  done('adopted', mainI18n.t('mainWorkbenchCore.videoGen.checkAdopted'))

  // ⑦ 文件完整（哈希与登记一致）
  const actual = sha256File(absPath)
  if (actual !== version.sha256) {
    throw new WorkbenchError(
      'inputFileInvalid',
      mainI18n.t('mainWorkbenchCore.videoGen.inputHashMismatch', { path: version.rel_path }),
    )
  }
  done('complete', mainI18n.t('mainWorkbenchCore.videoGen.checkComplete'))

  return { project, shot, version, checks }
}

/** UI-09 进入上下文；7 项校验通过后才返回 */
export function videoGenContext(
  db: DatabaseSync,
  root: string,
  req: { shotBizId: string; mediaVersionBizId: string; assetRefs?: WorkbenchAssetRefPick[] },
): VideoGenContext {
  if (!String(root ?? '').trim()) {
    throw new WorkbenchError('badRoot', mainI18n.t('mainWorkbenchCore.common.rootRequired'))
  }
  const shotBizId = String(req.shotBizId ?? '').trim()
  const versionBizId = String(req.mediaVersionBizId ?? '').trim()
  if (!shotBizId) {
    throw new WorkbenchError('badShot', mainI18n.t('mainWorkbenchCore.common.shotBizIdRequired'))
  }
  if (!versionBizId) {
    throw new WorkbenchError(
      'inputVersionMissing',
      mainI18n.t('mainWorkbenchCore.videoGen.inputVersionMissingContext'),
    )
  }

  const { project, version, checks } = checkInput(db, root, shotBizId, versionBizId)
  // 复用 UI-08 已建设好的上下文拼装（集 / 场 / 镜头标签、资产引用摘要）
  const base = buildWorkbenchVideoContext(db, {
    shotBizId,
    imageVersionBizId: versionBizId,
    ...(req.assetRefs ? { assetRefs: req.assetRefs } : {}),
  })
  const styleRow = db
    .prepare(`SELECT visual_style FROM doc_project_info WHERE id = 1 AND deleted_at IS NULL`)
    .get() as { visual_style?: string | null } | undefined

  return {
    ...base,
    projectBizId: project.biz_id,
    projectName: project.name || base.projectName,
    projectVisualStyle: styleRow?.visual_style ? String(styleRow.visual_style) : null,
    imageFile: {
      mime: version.mime,
      size: Number(version.size),
      fileStatus: version.lifecycle === 'active' ? 'downloaded' : 'file_missing',
      source: '分镜工作台',
    },
    tempRefs: listShotRefs(db, shotBizId),
    checks,
    canSubmit: true,
    reason: null,
  }
}

// ---------- 提交 ----------

/** 额外参考图：具体版本（任意镜头的已采用图）或本镜头参考素材（临时参考） */
interface ResolvedRef {
  kind: 'version' | 'tempRef'
  bizId: string
  relPath: string
  mime: string
  sha256: string
  reviewStatus: string | null
}

function readReference(db: DatabaseSync, root: string, versionBizId: string): ResolvedRef {
  const row = db
    .prepare(
      `SELECT v.biz_id, v.review_status, v.deleted_at, f.rel_path, f.mime, f.sha256, f.lifecycle
       FROM doc_media_version v
       JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
       WHERE v.biz_id = ?`,
    )
    .get(versionBizId) as ReferenceRow | undefined
  if (!row) {
    throw new WorkbenchError(
      'referenceNotFound',
      mainI18n.t('mainWorkbenchCore.videoGen.referenceNotFound', { version: versionBizId }),
    )
  }
  if (row.lifecycle !== 'active' || isMediaVersionDeleted(row)) {
    throw new WorkbenchError(
      'referenceDeleted',
      mainI18n.t('mainWorkbenchCore.videoGen.referenceDeleted', { version: versionBizId }),
    )
  }
  if (row.review_status !== 'adopted') {
    throw new WorkbenchError(
      'referenceNotAdopted',
      mainI18n.t('mainWorkbenchCore.videoGen.referenceNotAdopted', {
        version: versionBizId,
        status: row.review_status,
      }),
    )
  }
  if (!String(row.mime).startsWith('image/')) {
    throw new WorkbenchError(
      'referenceNotImage',
      mainI18n.t('mainWorkbenchCore.videoGen.referenceNotImage', {
        mime: row.mime,
        version: versionBizId,
      }),
    )
  }
  if (!existsSync(abs(root, row.rel_path))) {
    throw new WorkbenchError(
      'referenceUnreadable',
      mainI18n.t('mainWorkbenchCore.videoGen.referenceUnreadableVersion', { path: row.rel_path }),
    )
  }
  return {
    kind: 'version',
    bizId: row.biz_id,
    relPath: row.rel_path,
    mime: row.mime,
    sha256: row.sha256,
    reviewStatus: row.review_status,
  }
}

/** 参考素材（临时参考）：必须属于当前镜头，文件可读；没有版本号 */
function readTempRef(db: DatabaseSync, root: string, shotBizId: string, refBizId: string): ResolvedRef {
  const ref = readShotRef(db, { shotBizId, refBizId })
  if (!existsSync(abs(root, ref.relPath))) {
    throw new WorkbenchError(
      'referenceUnreadable',
      mainI18n.t('mainWorkbenchCore.videoGen.referenceUnreadableTemp', { path: ref.relPath }),
    )
  }
  return {
    kind: 'tempRef',
    bizId: ref.bizId,
    relPath: ref.relPath,
    mime: ref.mime,
    sha256: ref.sha256,
    reviewStatus: null,
  }
}

function refKeyOf(item: VideoReferenceInput): string {
  const version = String(item?.versionBizId ?? '').trim()
  const temp = String(item?.tempRefBizId ?? '').trim()
  if (version && temp) {
    throw new WorkbenchError('badReference', mainI18n.t('mainWorkbenchCore.videoGen.referencePickOne'))
  }
  if (!version && !temp) {
    throw new WorkbenchError('badReference', mainI18n.t('mainWorkbenchCore.videoGen.referenceMissingId'))
  }
  return version ? `version:${version}` : `tempRef:${temp}`
}

/** 解析一项参考图（版本 / 参考素材） */
function resolveRefItem(
  db: DatabaseSync,
  root: string,
  shotBizId: string,
  item: VideoReferenceInput,
): ResolvedRef {
  const version = String(item?.versionBizId ?? '').trim()
  const temp = String(item?.tempRefBizId ?? '').trim()
  if (version && temp) {
    throw new WorkbenchError('badReference', mainI18n.t('mainWorkbenchCore.videoGen.referencePickOne'))
  }
  if (version) return readReference(db, root, version)
  if (temp) return readTempRef(db, root, shotBizId, temp)
  throw new WorkbenchError('badReference', mainI18n.t('mainWorkbenchCore.videoGen.referenceMissingId'))
}

function checkReferences(
  db: DatabaseSync,
  root: string,
  shotBizId: string,
  refs: VideoReferenceInput[] | undefined,
  cap: ModelCapability,
): ResolvedRef[] {
  if (!refs || refs.length === 0) return []
  if (refs.length > MAX_VIDEO_REFERENCE_IMAGES) {
    throw new WorkbenchError(
      'tooManyReferences',
      mainI18n.t('mainWorkbenchCore.videoGen.tooManyReferences', {
        max: MAX_VIDEO_REFERENCE_IMAGES,
        count: refs.length,
      }),
    )
  }
  if (!cap.multiReference) {
    throw new WorkbenchError(
      'badReference',
      mainI18n.t('mainWorkbenchCore.videoGen.modelNoReference', {
        model: cap.modelId,
        count: refs.length,
      }),
    )
  }
  const out: ResolvedRef[] = []
  const seen = new Set<string>()
  for (const item of refs) {
    const key = refKeyOf(item)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(resolveRefItem(db, root, shotBizId, item))
  }
  return out
}

/** 尾帧图片：只有 firstLastFrame 模型允许；来源是已采用图或本镜头参考素材 */
function checkLastFrame(
  db: DatabaseSync,
  root: string,
  shotBizId: string,
  input: VideoReferenceInput | undefined,
  cap: ModelCapability,
): ResolvedRef | null {
  if (!input) return null
  if (!cap.firstLastFrame) {
    throw new WorkbenchError(
      'firstLastFrameUnsupported',
      mainI18n.t('mainWorkbenchCore.videoGen.firstLastFrameUnsupported', { model: cap.modelId }),
    )
  }
  return resolveRefItem(db, root, shotBizId, input)
}

/**
 * 音色投递结果（任务快照的一部分）。
 *
 * E-06：音色是拆镜阶段输入，不是生成时的后置参考。快照必须能回答三件事：
 *   ① 这一镜的音色来源（单镜覆盖 / 角色默认 / 未设置）；
 *   ② 实际怎么投递（参考样本参数 / 拼进提示词 / 没有可投递内容）；
 *   ③ 没投递时为什么 —— 模型能力没登记算一种**明确结果**，不是静默丢弃。
 */
export interface SnapshotVoice {
  source: ShotVoiceResolved['source']
  characterBizId: string | null
  characterName: string | null
  description: string | null
  /** 这一镜是否覆盖了角色默认 */
  overridden: boolean
  /** reference = 样本作为音色参考参数；prompt = 音色设定拼进提示词；none = 没有可投递内容 */
  delivery: 'reference' | 'prompt' | 'none'
  /** 模型能力登记 acceptsVoiceReference（能力才决定投不投，不按模型名猜） */
  capabilityRegistered: boolean
  /** 没投递 / 降级的原因；正常投递为 null */
  reason: string | null
  referenceMediaFileBizId: string | null
  referenceRelPath: string | null
  referenceSha256: string | null
}

/** 19 项任务快照（界面设计讨论10.txt:709-733） */
function buildSnapshot(input: {
  project: ProjectRow
  shot: ShotRow
  imageVersion: VersionFileRow
  refs: VideoGenContext['assetRefs']
  userPrompt: string
  /** 实际提交给服务商的提示词（无参考样本时可能拼上音色设定） */
  submittedPrompt: string
  target: Target
  params: {
    duration: number | null
    aspectRatio: string | null
    resolution: string | null
    referenceImages: {
      kind: 'version' | 'tempRef'
      bizId: string
      relPath: string
      sha256: string
    }[]
    /** 尾帧：记录具体版本 ID；参考素材来源时 version 为 null（task 快照的可追溯字段） */
    lastFrameVersionId: string | null
    lastFrameTempRefBizId: string | null
    lastFrameImage: { kind: 'version' | 'tempRef'; bizId: string; relPath: string; sha256: string } | null
    /** U09-08 / U09-09：能力登记快照，便于事后解释「为什么没有比例 / 允许空提示词」 */
    promptRequired: boolean
    aspectFromInput: boolean
  }
  /** 解析后的镜头音色 + 投递结果（硬约束 3；未设置也记录，不偷偷丢弃） */
  voice: SnapshotVoice
  createdAt: number
}): Record<string, unknown> {
  const { project, shot, imageVersion, refs, userPrompt, submittedPrompt, target, params, voice, createdAt } = input
  const characterAssetIds = refs.filter((r) => r.kind === 'character').map((r) => r.assetBizId)
  const sceneAssetId = refs.find((r) => r.kind === 'scene')?.assetBizId ?? null
  const propAssetIds = refs.filter((r) => r.kind === 'prop').map((r) => r.assetBizId)
  return {
    // ①–⑤ 结构 + 镜头内容
    projectId: project.biz_id,
    episodeId: shot.episode_biz_id,
    sceneId: shot.scene_occurrence_biz_id ?? null,
    shotId: shot.biz_id,
    shotSnapshot: {
      shotNumber: Number(shot.shot_number),
      shotSize: shot.shot_size,
      cameraAngle: shot.camera_angle,
      cameraMovement: shot.camera_movement,
      description: shot.shot_description,
      dialogue: shot.dialogue,
      soundNote: shot.sound_note,
      duration: shot.duration === null ? null : Number(shot.duration),
      /**
       * 音色（硬约束 3 / E-06）：默认值来自角色，单镜可覆盖。
       * 快照里**总是**记录解析结果与投递方式；没有音色时 source='missing'，
       * 模型能力没登记时 delivery 降级并写原因 —— 都不会被静默丢弃。
       */
      voice,
    },
    // ⑥–⑦ 输入图片版本 + 可验证文件标识
    shotImageVersionId: imageVersion.biz_id,
    shotImageFileHash: imageVersion.sha256,
    // ⑧–⑪ 资产引用快照（不默认把所有资产图片传给模型）
    characterAssetIds,
    sceneAssetId,
    propAssetIds,
    assetImageVersionIds: refs
      .map((r) => r.imageVersionBizId)
      .filter((id): id is string => Boolean(id)),
    // 兼容字段：只有真的把样本作为参考参数投递时才出现（6.5）
    ...(voice.delivery === 'reference' && voice.characterBizId && voice.referenceMediaFileBizId
      ? {
        voiceReference: {
          characterBizId: voice.characterBizId,
          mediaFileBizId: voice.referenceMediaFileBizId,
        },
      }
      : {}),
    // ⑫–⑮ 提示词 / 模型（用户输入与实际提交分开存）
    userPrompt,
    submittedPrompt,
    modelId: target.modelId,
    providerId: target.providerId,
    // ⑯–⑲ 参数 / 时间 / 当时状态 / 服务商任务号（取得后由 doc_job 列补全）
    params: {
      duration: params.duration,
      aspectRatio: params.aspectRatio,
      resolution: params.resolution,
      referenceImages: params.referenceImages,
      lastFrameVersionId: params.lastFrameVersionId,
      lastFrameTempRefBizId: params.lastFrameTempRefBizId,
      lastFrameImage: params.lastFrameImage,
      promptRequired: params.promptRequired,
      aspectFromInput: params.aspectFromInput,
    },
    createdAt,
    status: 'pending' satisfies JobStatus,
    providerJobId: null,
  }
}

export interface GenerateVideoInput {
  context: {
    shotBizId: string
    mediaVersionBizId: string
    /** B-02：UI-08 资产引用卡里显式选的图片版本；不传 = 按默认并写实际版本 ID */
    assetRefs?: WorkbenchAssetRefPick[]
  }
  prompt: string
  model: { providerId: string; modelId: string }
  duration?: number
  aspectRatio?: string
  resolution?: string
  advanced?: Record<string, unknown>
  referenceImages?: VideoReferenceInput[]
  /** 尾帧图片（模型能力 firstLastFrame=true 时可选） */
  lastFrame?: VideoReferenceInput
}

function previousIdempotentJob(
  db: DatabaseSync,
  shotBizId: string,
  key: string,
): JobRow | null {
  const rows = db
    .prepare(
      `SELECT biz_id, request_json, status FROM doc_job
       WHERE kind = 'video' AND shot_biz_id = ? ORDER BY id DESC LIMIT 50`,
    )
    .all(shotBizId) as { biz_id: string; request_json: string | null; status: string }[]
  for (const r of rows) {
    let req: Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(String(r.request_json ?? '{}')) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        req = parsed as Record<string, unknown>
      }
    } catch {
      continue
    }
    if (req.idempotencyKey !== key) continue
    // 失败 / 已取消的任务允许重新提交（R-028 的人工重试路径）
    if (r.status === 'failed' || r.status === 'cancelled') continue
    return getJobRow(db, String(r.biz_id))
  }
  return null
}

/**
 * 建 video 任务并立即跑一轮（与现有工作台一致）。
 *
 * 校验 11 项，不通过一律抛 `WorkbenchError`（带 code），**不建任务**。
 * 相同参数重复提交 → 幂等键命中，返回同一条任务（reused=true）。
 */
export async function generateVideoTask(
  db: DatabaseSync,
  root: string,
  input: GenerateVideoInput,
): Promise<VideoGenGenerateResult> {
  if (!String(root ?? '').trim()) {
    throw new WorkbenchError('badRoot', mainI18n.t('mainWorkbenchCore.common.rootRequired'))
  }
  const shotBizId = String(input.context?.shotBizId ?? '').trim()
  const versionBizId = String(input.context?.mediaVersionBizId ?? '').trim()
  if (!shotBizId) {
    throw new WorkbenchError('badShot', mainI18n.t('mainWorkbenchCore.common.shotBizIdRequired'))
  }
  if (!versionBizId) {
    throw new WorkbenchError(
      'inputVersionMissing',
      mainI18n.t('mainWorkbenchCore.videoGen.inputVersionMissingSubmit'),
    )
  }

  // 校验 1–5：项目 / 镜头 / 版本 / 文件 / 采用 / 完整
  const { project, shot, version } = checkInput(db, root, shotBizId, versionBizId)

  // 校验 5b（硬约束 1 / E-05）：时长待补的镜头不得出视频；不按 0 秒或默认值硬跑
  assertShotDurationReady(
    shot.duration,
    mainI18n.t('mainWorkbenchCore.common.shotDurationLabel', {
      shot: String(shot.biz_id),
      number: Number(shot.shot_number),
    }),
    mainI18n.t('mainWorkbenchCore.common.generateVideoAction'),
  )

  // 校验 6–7：模型已配置 + 当前可用（能力只认适配器登记）
  const target = resolveTarget(input.model)
  const cap = target.capability
  if (cap.kind !== 'video') {
    throw new WorkbenchError(
      'modelUnavailable',
      mainI18n.t('mainWorkbenchCore.videoGen.modelNotVideo', { model: cap.modelId }),
    )
  }

  // 校验 8：提示词符合模型要求（U09-09：能力登记 promptRequired=false 时允许空）
  const prompt = String(input.prompt ?? '').trim()
  const promptRequired = cap.promptRequired !== false
  if (promptRequired && !prompt) {
    throw new WorkbenchError('emptyPrompt', mainI18n.t('mainWorkbenchCore.videoGen.emptyPrompt'))
  }

  // 校验 9：视频参数符合模型能力（不支持就明确拒绝，禁止静默丢弃）
  let duration: number | null = null
  if (input.duration !== undefined && input.duration !== null) {
    duration = Number(input.duration)
    const autoDuration = duration === -1 && cap.durationAuto === true
    if (!autoDuration && (!Number.isFinite(duration) || !cap.durationsSec.includes(duration))) {
      throw new WorkbenchError(
        'badDuration',
        mainI18n.t('mainWorkbenchCore.common.badDuration', {
          model: cap.modelId,
          duration: String(input.duration),
          supported: cap.durationsSec.join('/') || mainI18n.t('mainWorkbenchCore.common.none'),
        }),
      )
    }
  } else if (cap.durationsSec.length > 0) {
    duration = cap.durationsSec.includes(5) ? 5 : cap.durationsSec[0]!
  }

  // U09-08：模型按输入图片自动定比例 → 不投 aspectRatio，也不做「支持比例」校验
  let aspectRatio: string | null = null
  if (cap.aspectFromInput === true) {
    aspectRatio = null
  } else if (input.aspectRatio?.trim()) {
    aspectRatio = input.aspectRatio.trim()
    if (!cap.aspectRatios.includes(aspectRatio)) {
      throw new WorkbenchError(
        'badAspect',
        mainI18n.t('mainWorkbenchCore.common.badAspect', {
          model: cap.modelId,
          aspect: aspectRatio,
          supported: cap.aspectRatios.join('/') || mainI18n.t('mainWorkbenchCore.common.none'),
        }),
      )
    }
  } else if (cap.aspectRatios.length > 0) {
    aspectRatio = inferAspectRatioFromText(prompt, cap.aspectRatios)
      ?? (cap.aspectRatios.includes('16:9') ? '16:9' : cap.aspectRatios[0]!)
  }

  const resolution = String(input.resolution ?? '').trim()
  if (resolution && !cap.resolutions.includes(resolution)) {
    throw new WorkbenchError(
      'badResolution',
      mainI18n.t('mainWorkbenchCore.videoGen.badResolution', {
        model: cap.modelId,
        resolution,
        supported: cap.resolutions.join('/') || mainI18n.t('mainWorkbenchCore.common.none'),
      }),
    )
  }

  // 高级参数：能力矩阵没有登记任何高级键 → 明确拒绝，不虚构参数
  const advanced = input.advanced ?? {}
  if (Object.keys(advanced).length > 0) {
    throw new WorkbenchError(
      'unsupportedAdvanced',
      mainI18n.t('mainWorkbenchCore.videoGen.unsupportedAdvanced', {
        model: cap.modelId,
        keys: Object.keys(advanced).join(mainI18n.t('mainWorkbenchCore.common.listSeparator')),
      }),
    )
  }

  // 校验 10：额外参考图有效（版本 / 参考素材）
  const refs = checkReferences(db, root, shotBizId, input.referenceImages, cap)

  // 校验 10b：尾帧图片（只有模型能力 firstLastFrame=true 才允许）
  const lastFrame = checkLastFrame(db, root, shotBizId, input.lastFrame, cap)

  // 校验 11：API 配置有效
  assertApiConfigured(target.providerId)

  // 音色（硬约束 3 / E-06）：默认值来自角色，单镜可覆盖；能力登记决定投递方式
  const assetRefs = buildWorkbenchVideoContext(db, {
    shotBizId,
    imageVersionBizId: versionBizId,
    ...(input.context.assetRefs ? { assetRefs: input.context.assetRefs } : {}),
  }).assetRefs
  const voiceResolved = resolveShotVoice(db, shotBizId)
  const capabilityRegistered = cap.acceptsVoiceReference === true
  // 只有模型登记接受音色参考、且这一镜确实有样本时，才把样本作为参数投递
  const deliveredReference = capabilityRegistered ? voiceResolved.reference : null
  const voiceDelivery: SnapshotVoice['delivery'] = voiceResolved.source === 'missing'
    ? 'none'
    : deliveredReference
      ? 'reference'
      : voiceResolved.description
        ? 'prompt'
        : 'none'
  const voiceReason = ((): string | null => {
    if (voiceResolved.source === 'missing') {
      return mainI18n.t('mainWorkbenchCore.videoGen.voiceReasonMissing')
    }
    if (voiceDelivery === 'reference' && !capabilityRegistered) {
      // 理论不可达（reference 需要 capabilityRegistered），保底留原因
      return mainI18n.t('mainWorkbenchCore.videoGen.voiceReasonNoCapability', { model: cap.modelId })
    }
    if (voiceDelivery === 'prompt') {
      return capabilityRegistered
        ? mainI18n.t('mainWorkbenchCore.videoGen.voiceReasonPromptNoSample')
        : mainI18n.t('mainWorkbenchCore.videoGen.voiceReasonPromptNoCapability', { model: cap.modelId })
    }
    if (voiceDelivery === 'none') {
      return capabilityRegistered
        ? mainI18n.t('mainWorkbenchCore.videoGen.voiceReasonNoneWithCapability')
        : mainI18n.t('mainWorkbenchCore.videoGen.voiceReasonNoCapability', { model: cap.modelId })
    }
    return null
  })()
  const voice: SnapshotVoice = {
    source: voiceResolved.source,
    characterBizId: voiceResolved.characterBizId,
    characterName: voiceResolved.characterName,
    description: voiceResolved.description,
    overridden: voiceResolved.overridden,
    delivery: voiceDelivery,
    capabilityRegistered,
    reason: voiceReason,
    referenceMediaFileBizId: deliveredReference?.bizId ?? null,
    referenceRelPath: deliveredReference?.relPath ?? null,
    referenceSha256: deliveredReference?.sha256 ?? null,
  }
  // FR-5.12：没有样本可投时，把音色设定描述拼进**实际提交**的提示词（用户输入原样另存）
  const submittedPrompt = voiceDelivery === 'prompt' && voiceResolved.description
    ? `${prompt}\n${promptLanguage() === 'en-US'
      ? `Voice: ${voiceResolved.description}`
      : `音色：${voiceResolved.description}`}`
    : prompt

  // 幂等键：同一镜 + 同一输入版本 + 同一提示词 + 同一模型参数 → 同一条任务
  const idempotencyKey = sha256Text(JSON.stringify({
    v: 1,
    shotBizId,
    versionBizId,
    providerId: target.providerId,
    modelId: target.modelId,
    prompt,
    duration,
    aspectRatio,
    resolution: resolution || null,
    referenceImages: refs.map((r) => `${r.kind}:${r.bizId}`).sort(),
    lastFrame: lastFrame ? `${lastFrame.kind}:${lastFrame.bizId}` : null,
    // B-02：资产图片版本也是输入的一部分 —— 换选版本不能复用上一条任务的快照
    assetImageRefs: assetRefs
      .map((r) => `${r.kind}:${r.assetBizId}:${r.imageVersionBizId ?? ''}`)
      .sort(),
    // 音色是拆镜输入：音色变了，任务输入就变了（未设置时保持旧键不变）
    ...(voiceResolved.source === 'missing'
      ? {}
      : {
        voice: {
          source: voiceResolved.source,
          characterBizId: voiceResolved.characterBizId,
          description: voiceResolved.description,
          delivery: voiceDelivery,
          reference: deliveredReference?.bizId ?? null,
        },
      }),
  }))
  const reused = previousIdempotentJob(db, shotBizId, idempotencyKey)
  if (reused) {
    return { jobBizId: reused.bizId, status: reused.status, reused: true, idempotencyKey }
  }

  const createdAt = Date.now()
  const snapshot = buildSnapshot({
    project,
    shot,
    imageVersion: version,
    refs: assetRefs,
    userPrompt: prompt,
    submittedPrompt,
    target,
    params: {
      duration,
      aspectRatio,
      resolution: resolution || null,
      referenceImages: refs.map((r) => ({
        kind: r.kind,
        bizId: r.bizId,
        relPath: r.relPath,
        sha256: r.sha256,
      })),
      lastFrameVersionId: lastFrame?.kind === 'version' ? lastFrame.bizId : null,
      lastFrameTempRefBizId: lastFrame?.kind === 'tempRef' ? lastFrame.bizId : null,
      lastFrameImage: lastFrame
        ? { kind: lastFrame.kind, bizId: lastFrame.bizId, relPath: lastFrame.relPath, sha256: lastFrame.sha256 }
        : null,
      promptRequired,
      aspectFromInput: cap.aspectFromInput === true,
    },
    voice,
    createdAt,
  })

  const job = createJob(db, {
    kind: 'video',
    providerId: target.providerId,
    modelId: target.modelId,
    episodeBizId: String(shot.episode_biz_id),
    shotBizId,
    request: {
      // 实际提交给服务商的提示词（无样本时可能拼上音色设定；用户输入另存在快照里）
      prompt: submittedPrompt,
      ...(duration !== null ? { duration } : {}),
      ...(aspectRatio ? { aspectRatio } : {}),
      ...(resolution ? { resolution } : {}),
      ...(refs.length > 0
        ? {
          referenceImages: refs.map((r) => ({
            bizId: r.bizId,
            kind: r.kind,
            relPath: r.relPath,
            mime: r.mime,
            sha256: r.sha256,
          })),
        }
        : {}),
      // 首尾帧：首帧 = inputMediaVersionBizId；尾帧固定具体版本 / 参考素材身份
      ...(lastFrame
        ? {
          lastFrameImage: {
            bizId: lastFrame.bizId,
            kind: lastFrame.kind,
            relPath: lastFrame.relPath,
            mime: lastFrame.mime,
            sha256: lastFrame.sha256,
            reviewStatus: lastFrame.reviewStatus,
          },
          ...(lastFrame.kind === 'version'
            ? { lastFrameImageVersionId: lastFrame.bizId }
            : { lastFrameTempRefBizId: lastFrame.bizId }),
        }
        : {}),
      // 固定「这一版输入图」：下载后 worker 据此写 doc_media_usage → 视频版本可反查输入图
      inputMediaVersionBizId: version.biz_id,
      inputMedia: {
        bizId: version.biz_id,
        relPath: version.rel_path,
        mime: version.mime,
        sha256: version.sha256,
        reviewStatus: version.review_status,
      },
      // 音色（硬约束 3）：只有能力登记接受、且这一镜解析出样本时才作为参数投递；
      // 没投递时快照的 shotSnapshot.voice.reason 写明原因（不静默丢弃）
      ...(deliveredReference && voice.characterBizId
        ? {
          voiceReference: {
            characterBizId: voice.characterBizId,
            mediaFileBizId: deliveredReference.bizId,
            relPath: deliveredReference.relPath,
            sha256: deliveredReference.sha256,
          },
        }
        : {}),
        assetType: 'shot',
        assetBizId: shotBizId,
        ...shotAssetSnapshot(assetRefs),
        shot: {
        bizId: String(shot.biz_id),
        shotNumber: Number(shot.shot_number),
        episodeBizId: String(shot.episode_biz_id),
        sceneBizId: shot.scene_occurrence_biz_id,
        shotSize: shot.shot_size,
        duration: shot.duration,
        description: shot.shot_description,
        dialogue: shot.dialogue,
      },
      idempotencyKey,
      snapshot,
    },
  })

  // 工作台交互：建后立即推进一轮（拿到服务商任务号）
  await runOnce(db)
  ensureJobLoop(db, root)
  const after = getJobRow(db, job.bizId)
  return { jobBizId: after.bizId, status: after.status, reused: false, idempotencyKey }
}

// ---------- 结果 / 历史 ----------

interface JobBriefRow {
  id: number
  biz_id: string
  status: string
  provider_id: string
  model_id: string
  shot_biz_id: string | null
  request_json: string | null
  provider_job_id: string | null
  error_message: string | null
  created_at: number
  submitted_at: number | null
  finished_at: number | null
}

function videoJobsOf(db: DatabaseSync, shotBizId: string): JobBriefRow[] {
  readShot(db, shotBizId)
  return db
    .prepare(
      `SELECT id, biz_id, status, provider_id, model_id, shot_biz_id, request_json,
              provider_job_id, error_message, created_at, submitted_at, finished_at
       FROM doc_job WHERE kind = 'video' AND shot_biz_id = ? ORDER BY id DESC`,
    )
    .all(shotBizId) as unknown as JobBriefRow[]
}

function inputVersionOf(job: JobBriefRow): string | null {
  try {
    const parsed = JSON.parse(String(job.request_json ?? '{}')) as Record<string, unknown>
    const id = parsed.inputMediaVersionBizId
    return typeof id === 'string' && id.trim() ? id : null
  } catch {
    return null
  }
}

function versionOfResult(
  db: DatabaseSync,
  resultBizId: string,
): { versionBizId: string; reviewStatus: VideoReviewStatus | null } | null {
  const row = db
    .prepare(
      `SELECT v.biz_id, v.review_status, v.deleted_at
       FROM doc_media_usage u
       JOIN doc_media_version v ON v.biz_id = u.media_version_biz_id
       WHERE u.target_type = 'result' AND u.target_biz_id = ?
       ORDER BY u.id LIMIT 1`,
    )
    .get(resultBizId) as
    | { biz_id: string; review_status: string; deleted_at: number | null }
    | undefined
  if (!row) return null
  // 已删版本（deleted_at 唯一标记，E-17）对外仍是 deleted；行还在，只是不能再审核
  if (isMediaVersionDeleted(row)) {
    return { versionBizId: row.biz_id, reviewStatus: 'deleted' }
  }
  const status = (VIDEO_REVIEW_STATUSES as readonly string[]).includes(row.review_status)
    ? (row.review_status as VideoReviewStatus)
    : null
  return { versionBizId: row.biz_id, reviewStatus: status }
}

function sizeOfResultFile(
  db: DatabaseSync,
  mediaFileBizId: string | null,
  localPath: string | null,
): number | null {
  // E-30：优先文件身份；只有旧结果行（没有 ID）才按路径回退（会写 WARN 日志）
  const resolved = resolveMediaFile(db, {
    bizId: mediaFileBizId,
    relPath: localPath,
    allowRelPathFallback: !mediaFileBizId,
  })
  return resolved ? resolved.file.size : null
}

/** 一镜的全部视频结果（含已删除结果，界面按 reviewStatus 过滤） */
export function listVideoResults(db: DatabaseSync, shotBizId: string): VideoGenResultRow[] {
  const jobs = videoJobsOf(db, shotBizId)
  const out: VideoGenResultRow[] = []
  for (const job of jobs) {
    const results = listResults(db, Number(job.id))
    for (const r of results) {
      if (r.mediaType !== 'video') continue
      const version = versionOfResult(db, r.bizId)
      const downloadError = typeof r.meta?.downloadError === 'string' ? r.meta.downloadError : null
      out.push({
        resultBizId: r.bizId,
        jobBizId: job.biz_id,
        jobStatus: job.status as JobStatus,
        providerId: job.provider_id,
        providerName: providerNameOf(job.provider_id),
        modelId: job.model_id,
        inputMediaVersionBizId: inputVersionOf(job),
        fileStatus: r.fileStatus,
        localPath: r.localPath,
        duration: r.duration,
        width: r.width,
        height: r.height,
        size: sizeOfResultFile(db, r.mediaFileBizId, r.localPath),
        resultUrl: r.resultUrl,
        downloadError,
        createdAt: r.createdAt,
        versionBizId: version?.versionBizId ?? null,
        reviewStatus: version?.reviewStatus ?? null,
      })
    }
  }
  return out
}

/** 最近 N 条（默认 5）历史任务；`includeJobBizId` 可把更早的一条也带进来（U10-01 定位） */
export function listVideoHistory(
  db: DatabaseSync,
  shotBizId: string,
  limit = 5,
  includeJobBizId?: string,
): VideoGenHistoryRow[] {
  const all = videoJobsOf(db, shotBizId)
  const n = Math.max(1, Math.min(50, Number(limit) || 5))
  let jobs = all.slice(0, n)
  const wanted = String(includeJobBizId ?? '').trim()
  if (wanted && !jobs.some((j) => j.biz_id === wanted)) {
    const hit = all.find((j) => j.biz_id === wanted)
    if (hit) jobs = [hit, ...jobs]
  }
  return jobs.map((job) => {
    const results = listResults(db, Number(job.id))
    const downloaded = results.filter((r) => r.fileStatus === 'downloaded').length
    return {
      jobBizId: job.biz_id,
      status: job.status as JobStatus,
      providerId: job.provider_id,
      providerName: providerNameOf(job.provider_id),
      modelId: job.model_id,
      inputMediaVersionBizId: inputVersionOf(job),
      createdAt: Number(job.created_at ?? 0),
      submittedAt: Number(job.submitted_at ?? 0) || null,
      finishedAt: Number(job.finished_at ?? 0) || null,
      providerJobId: job.provider_job_id ?? null,
      resultCount: results.length,
      downloadedCount: downloaded,
      failedCount: results.filter((r) => r.fileStatus === 'download_failed').length,
      hasVideoResult: downloaded > 0,
      errorMessage: job.error_message ?? null,
      cancelable: cancelableOf(job.provider_id, job.status),
    }
  })
}

/** 服务商支持取消、且任务处于排队中 / 生成中（U09-05；与任务中心同一门控） */
function cancelableOf(providerId: string, status: string): boolean {
  if (status !== 'queued' && status !== 'generating') return false
  if (!hasProvider(providerId)) return false
  try {
    return getProvider(providerId).getProviderInfo().taskCapability.cancel === true
  } catch {
    return false
  }
}

// ---------- 审核 ----------

interface ResultJobRow {
  id: number
  biz_id: string
  media_type: string
  local_path: string | null
  file_status: string
  result_url: string | null
  meta_json: string | null
  job_id: number
  job_biz_id: string
  job_kind: string
  job_status: string
  shot_biz_id: string | null
  provider_id: string
  provider_job_id: string | null
  request_json: string | null
}

function readVideoResult(db: DatabaseSync, resultBizId: string): ResultJobRow {
  const row = db
    .prepare(
      `SELECT r.id, r.biz_id, r.media_type, r.local_path, r.file_status,
              r.result_url, r.meta_json,
              j.id AS job_id, j.biz_id AS job_biz_id, j.kind AS job_kind,
              j.status AS job_status, j.shot_biz_id, j.provider_id,
              j.provider_job_id, j.request_json
       FROM doc_job_result r
       JOIN doc_job j ON j.id = r.job_id
       WHERE r.biz_id = ?`,
    )
    .get(resultBizId) as ResultJobRow | undefined
  if (!row) {
    throw new WorkbenchError(
      'resultNotFound',
      mainI18n.t('mainWorkbenchCore.videoGen.resultNotFound', { result: resultBizId }),
    )
  }
  if (row.job_kind !== 'video' || row.media_type !== 'video') {
    throw new WorkbenchError(
      'notVideoResult',
      mainI18n.t('mainWorkbenchCore.videoGen.notVideoResult', { result: resultBizId }),
    )
  }
  if (!row.shot_biz_id) {
    throw new WorkbenchError(
      'resultNoShot',
      mainI18n.t('mainWorkbenchCore.videoGen.resultNoShot', { result: resultBizId }),
    )
  }
  return row
}

function shotVideoStatusOf(db: DatabaseSync, shotBizId: string): WorkbenchVideoStatus {
  const tree = workbenchTree(db)
  for (const ep of tree.episodes) {
    for (const sc of ep.scenes) {
      for (const shot of sc.shots) {
        if (shot.shotBizId === shotBizId) return shot.videoStatus
      }
    }
  }
  return '未生成'
}

function outcomeOf(
  db: DatabaseSync,
  resultBizId: string,
  shotBizId: string,
  versionBizId: string,
  reviewStatus: VideoReviewStatus,
): VideoGenReviewOutcome {
  return {
    resultBizId,
    versionBizId,
    reviewStatus,
    shotBizId,
    shotVideoStatus: shotVideoStatusOf(db, shotBizId),
  }
}

/** 只有成功任务的结果才谈得上「保存 / 审核」 */
function assertResultJobSucceeded(result: ResultJobRow): void {
  if (result.job_status !== 'succeeded') {
    throw new WorkbenchError(
      'jobNotSucceeded',
      mainI18n.t('mainWorkbenchCore.videoGen.jobNotSucceeded', {
        job: result.job_biz_id,
        status: result.job_status,
      }),
    )
  }
}

/**
 * 显式保存到当前镜头（E-15 / R-026）—— **唯一**建视频版本的入口。
 *
 * 生成结果先只是一份落盘文件；用户点「保存到当前镜头」才建 `pending_review` 版本，
 * 之后才能采用 / 暂不采用 / 删除。保存本身不采用、不设默认。
 * 幂等：同一条结果重复保存返回同一个版本（由 `saveResult` 的（资产,哈希）检查保证）。
 */
export function saveVideoResult(
  db: DatabaseSync,
  root: string,
  resultBizId: string,
): MediaSaveResult {
  const result = readVideoResult(db, resultBizId)
  assertResultJobSucceeded(result)
  return saveResult(db, root, {
    resultBizId: result.biz_id,
    assetType: 'shot',
    assetBizId: String(result.shot_biz_id),
  })
}

/**
 * 审核前置：结果必须已经**显式保存**过（有视频版本）。
 * 没有版本就明确报错 —— 绝不替用户建版本（E-15：生成 ≠ 保存 ≠ 采用）。
 */
function requireSavedVersion(
  db: DatabaseSync,
  result: ResultJobRow,
): { versionBizId: string; reviewStatus: VideoReviewStatus } {
  assertResultJobSucceeded(result)
  const saved = versionOfResult(db, result.biz_id)
  if (!saved) {
    throw new WorkbenchError(
      'resultNotSaved',
      mainI18n.t('mainWorkbenchCore.videoGen.resultNotSavedReview', { result: result.biz_id }),
    )
  }
  if (saved.reviewStatus === 'deleted') {
    throw new WorkbenchError(
      'versionDeleted',
      mainI18n.t('mainWorkbenchCore.videoGen.versionDeleted', { result: result.biz_id }),
    )
  }
  return { versionBizId: saved.versionBizId, reviewStatus: saved.reviewStatus ?? 'pending_review' }
}

/** 确认采用：只改审核状态（pending_review → adopted），不建版本；同一结果重复采用幂等。 */
export function adoptVideoResult(
  db: DatabaseSync,
  root: string,
  resultBizId: string,
): VideoGenReviewOutcome {
  const result = readVideoResult(db, resultBizId)
  const saved = requireSavedVersion(db, result)
  const change = adoptVersion(db, root, saved.versionBizId)
  if (change.reviewStatus !== 'adopted') {
    throw new WorkbenchError(
      'badReviewStatus',
      mainI18n.t('mainWorkbenchCore.videoGen.badReviewStatus', {
        result: resultBizId,
        status: change.reviewStatus,
      }),
    )
  }
  return outcomeOf(
    db,
    result.biz_id,
    String(result.shot_biz_id),
    saved.versionBizId,
    'adopted',
  )
}

/** 暂不采用：只改审核状态（→ rejected），保留文件与任务；未保存的结果先报错。 */
export function rejectVideoResult(
  db: DatabaseSync,
  resultBizId: string,
): VideoGenReviewOutcome {
  const result = readVideoResult(db, resultBizId)
  const saved = requireSavedVersion(db, result)
  const change = rejectVersion(db, saved.versionBizId)
  const status = (VIDEO_REVIEW_STATUSES as readonly string[]).includes(change.reviewStatus)
    ? (change.reviewStatus as VideoReviewStatus)
    : 'rejected'
  return outcomeOf(db, result.biz_id, String(result.shot_biz_id), saved.versionBizId, status)
}

/**
 * 删除结果：已保存版本的逻辑删除。
 *
 * 删除只改已有版本（`deleted_at`，E-17），**不建版本**；没有保存的结果不产生审核记录，
 * 明确报错交回界面提示。文件 / 任务 / 结果行都保留；被业务引用的关系解除
 * （优先逻辑删除，界面设计讨论10.txt:874-884）。
 */
export function deleteVideoResult(
  db: DatabaseSync,
  resultBizId: string,
): VideoGenReviewOutcome {
  const result = readVideoResult(db, resultBizId)
  assertResultJobSucceeded(result)
  const saved = versionOfResult(db, result.biz_id)
  if (!saved) {
    throw new WorkbenchError(
      'resultNotSaved',
      mainI18n.t('mainWorkbenchCore.videoGen.resultNotSavedDelete', { result: result.biz_id }),
    )
  }
  const versionBizId = saved.versionBizId

  // 删除标记以 deleted_at 为准（迁移 44）；已删过的直接幂等返回
  if (saved.reviewStatus !== 'deleted') {
    withTransaction(db, { actor: 'user', note: '删除视频结果（逻辑删除）' }, () => {
      // 审核状态只经 transitionReview（视频 * → 删除）
      transitionReview(db, versionBizId, 'delete', {
        op: 'video-result-delete',
        note: '视频结果逻辑删除；文件与任务历史保留',
      })
      // 解除业务引用；保留 target_type='result' 的来源关系（审计）
      db.prepare(
        `DELETE FROM doc_media_usage
         WHERE media_version_biz_id = ? AND target_type IN ('shot','asset')`,
      ).run(versionBizId)
    })
  }
  return outcomeOf(
    db,
    result.biz_id,
    String(result.shot_biz_id),
    versionBizId,
    'deleted',
  )
}

// ---------- 重新下载（不重新生成） ----------

function mimeOfMeta(meta: Record<string, unknown> | null): string | null {
  const mime = meta?.mimeType
  return typeof mime === 'string' ? mime : null
}

/** 服务商登记的结果保留期限；拿不到按 null（不据此判结果过期） */
function retentionOfJob(providerId: string): number | null {
  if (!hasProvider(providerId)) return null
  try {
    return getProvider(providerId).getProviderInfo().taskCapability.resultRetentionMs
  } catch {
    return null
  }
}

/**
 * 重新下载失败的结果：任务必须仍是 succeeded，**不重新提交**。
 * 优先向服务商重新取结果地址（任务成功但本地下载失败的标准恢复路径）；
 * 服务商不可用/取不到时回退到已保存的结果地址。
 */
export async function redownloadVideoResults(
  db: DatabaseSync,
  root: string,
  jobBizId: string,
): Promise<VideoGenRedownloadOutcome> {
  const job = getJobRow(db, jobBizId)
  if (job.kind !== 'video') {
    throw new WorkbenchError(
      'notVideoJob',
      mainI18n.t('mainWorkbenchCore.videoGen.notVideoJob', { job: jobBizId }),
    )
  }
  if (job.status !== 'succeeded') {
    throw new WorkbenchError(
      'badState',
      mainI18n.t('mainWorkbenchCore.videoGen.redownloadBadState', {
        job: jobBizId,
        status: job.status,
      }),
    )
  }
  if (!job.shotBizId) {
    throw new WorkbenchError(
      'resultNoShot',
      mainI18n.t('mainWorkbenchCore.videoGen.redownloadNoShot', { job: jobBizId }),
    )
  }

  const all = listResults(db, job.id)
  const rows = all.filter((r) => r.mediaType === 'video' && r.fileStatus !== 'downloaded'
    && r.fileStatus !== 'downloading')
  if (rows.length === 0) {
    return { jobBizId, jobStatus: job.status, attempted: 0, downloaded: 0, failed: 0, results: [] }
  }

  let fetched: FetchResult[] | null = null
  if (job.providerJobId && hasProvider(job.providerId)) {
    try {
      addAttempt(db, job.id, {
        phase: 'fetch',
        ok: true,
        providerJobId: job.providerJobId,
        note: '用户要求重新下载结果（不重新生成）',
      })
      fetched = await getProvider(job.providerId).fetchResult(job.providerJobId)
    } catch (e) {
      addAttempt(db, job.id, {
        phase: 'fetch',
        ok: false,
        providerJobId: job.providerJobId,
        note: `重新取结果地址失败，回退到已保存地址：${(e as Error)?.message ?? String(e)}`,
      })
    }
  }

  const inputVersion = typeof job.request?.inputMediaVersionBizId === 'string'
    ? job.request.inputMediaVersionBizId
    : ''
  const results: VideoGenRedownloadOutcome['results'] = []
  let downloaded = 0
  let failed = 0

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!
    const url = String(fetched?.[i]?.url ?? row.resultUrl ?? '').trim()
    if (!url) {
      markResultFailed(db, row.id, mainI18n.t('mainWorkbenchCore.videoGen.noResultUrl'))
      failed += 1
      results.push({
        resultBizId: row.bizId,
        fileStatus: 'download_failed',
        note: mainI18n.t('mainWorkbenchCore.videoGen.emptyResultUrl'),
      })
      continue
    }
    try {
      markResultDownloading(db, row.id)
      const dl = await downloadVideoResult(db, root, {
        jobId: job.id,
        urlOrDataUrl: url,
        mimeType: mimeOfMeta(row.meta),
        assetBizId: job.shotBizId,
        // 断点续传：上次留下的 .part（8.6）
        resumePartRelPath: row.tempRelPath,
        onProgress: (p) => {
          try {
            setResultDownloadProgress(db, row.id, {
              bytesDownloaded: p.bytesDownloaded,
              tempRelPath: p.tempRelPath,
              totalBytes: p.totalBytes,
            })
          } catch { /* 进度写不进去不影响下载 */ }
        },
      })
      if (inputVersion) {
        recordMediaUsage(db, {
          mediaVersionBizId: inputVersion,
          targetType: 'job',
          targetBizId: job.bizId,
        })
      }
      markResultDownloaded(db, row.id, dl.relPath, dl.mediaFileBizId)
      downloaded += 1
      results.push({ resultBizId: row.bizId, fileStatus: 'downloaded', note: null })
    } catch (e) {
      const note = (e as Error)?.message ?? String(e)
      // 磁盘满 / 结果过期 / 其它下载失败 —— 只落在结果行，任务仍是 succeeded
      markResultFailed(db, row.id, note, downloadFailureErrorType(e, retentionOfJob(job.providerId)))
      failed += 1
      results.push({ resultBizId: row.bizId, fileStatus: 'download_failed', note })
    }
  }

  return { jobBizId, jobStatus: job.status, attempted: rows.length, downloaded, failed, results }
}
