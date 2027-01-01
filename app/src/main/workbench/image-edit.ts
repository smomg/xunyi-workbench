/**
 * UI-06「界面八：图片局部优化」领域层（功能设计 8.5 / 界面设计 §10）。
 *
 * 一条局部优化 = 一条 `doc_job(kind='image_edit')`：
 *   原图版本 + 遮罩 + 修改要求 + 模型参数 → 新候选（**不覆盖原图与历史版本**，R-035）。
 *
 * 边界：
 *   · 结果只是落盘文件；变成候选走 `media.saveResult`（R-026：生成 ≠ 保存 ≠ 采用）；
 *   · 模型能力只读适配器登记（R-017）：只有 `inpaint=true` 的模型能提交；
 *   · 参数不受支持就**明确拒绝**，不静默丢弃；
 *   · 基础版本、区域、遮罩哈希、要求、模型参数全部进请求快照，之后不再改。
 *
 * 提交前校验 5 项：
 *   ① 基础版本存在且文件可读 ② 基础版本属于图片
 *   ③ 模型支持 inpaint ④ mask 是合法 PNG ⑤ requirement 非空
 */

import type { DatabaseSync } from 'node:sqlite'
import { existsSync, readFileSync, statSync } from 'node:fs'
import type {
  AssetType,
  ImageEditHistoryRow,
  ImageEditRegion,
  ImageModelOption,
  WorkbenchGenerateResult,
} from '@shared/ipc-contract'
import { createJob, getJobRow, listResults } from '../jobs/store.ts'
import { ensureJobLoop } from '../jobs/loop.ts'
import { runOnce } from '../jobs/worker.ts'
import { getProvider, hasProvider, listProviders } from '../providers/registry.ts'
import type { ModelCapability } from '../providers/types.ts'
import {
  getProviderConfig,
  OPENAI_IMAGE_API_KEY_REF,
  OPENAI_IMAGE_PROVIDER_ID,
} from '../providers/config.ts'
import { getSecretStore } from '../secrets/store.ts'
import { abs } from '../project/layout.ts'
import { sha256Buffer } from '../project/hash.ts'
import { WorkbenchError } from './shots.ts'
import { listImageModels } from './asset-gen.ts'
import mainI18n from '../i18n.ts'

/** 测试专用服务商不进界面模型清单（仍可由显式 providerId 提交，供自检） */
const HIDDEN_PROVIDERS = new Set(['mock'])

const ASSET_TYPES: readonly AssetType[] = ['character', 'scene', 'prop', 'shot']

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/

/** 去掉 data URL 前缀；只认 png / 无 mime。其它 mime 明确拒绝（不是 PNG 就别装） */
function decodeMaskBase64(raw: string): string {
  const value = String(raw ?? '').trim()
  if (!value) {
    throw new WorkbenchError('badMask', mainI18n.t('mainWorkbenchOps.imageEdit.maskEmpty'))
  }
  let b64 = value
  const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(value)
  if (m) {
    const mime = m[1].toLowerCase()
    if (mime && mime !== 'image/png') {
      throw new WorkbenchError(
        'badMask',
        mainI18n.t('mainWorkbenchOps.imageEdit.maskMustBePng', { mime }),
      )
    }
    b64 = m[3]
  }
  b64 = b64.replace(/\s+/g, '')
  if (!b64) {
    throw new WorkbenchError('badMask', mainI18n.t('mainWorkbenchOps.imageEdit.maskContentEmpty'))
  }
  if (b64.length % 4 !== 0 || !BASE64_RE.test(b64)) {
    throw new WorkbenchError('badMask', mainI18n.t('mainWorkbenchOps.imageEdit.maskBadBase64'))
  }
  return b64
}

interface PngInfo {
  width: number
  height: number
  byteLength: number
}

/** 校验 PNG：签名 + IHDR 宽高。返回信息给快照记遮罩尺寸 */
function parsePng(buf: Buffer): PngInfo {
  if (buf.length < 33) {
    throw new WorkbenchError('badMask', mainI18n.t('mainWorkbenchOps.imageEdit.maskTooShort'))
  }
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new WorkbenchError('badMask', mainI18n.t('mainWorkbenchOps.imageEdit.maskBadSignature'))
  }
  if (buf.readUInt32BE(8) !== 13 || buf.toString('ascii', 12, 16) !== 'IHDR') {
    throw new WorkbenchError('badMask', mainI18n.t('mainWorkbenchOps.imageEdit.maskNoIhdr'))
  }
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  if (!width || !height || width > 20_000 || height > 20_000) {
    throw new WorkbenchError(
      'badMask',
      mainI18n.t('mainWorkbenchOps.imageEdit.maskBadSize', { width, height }),
    )
  }
  return { width, height, byteLength: buf.length }
}

function decodeMaskPng(raw: string): { base64: string; hash: string; info: PngInfo } {
  const base64 = decodeMaskBase64(raw)
  const buf = Buffer.from(base64, 'base64')
  const info = parsePng(buf)
  return { base64, hash: sha256Buffer(buf), info }
}

/** 区域必须是原图像素坐标：x/y ≥ 0、w/h > 0 的整数 */
function normalizeRegion(raw: unknown): ImageEditRegion {
  const o = (raw ?? {}) as Record<string, unknown>
  const x = Number(o.x)
  const y = Number(o.y)
  const w = Number(o.w)
  const h = Number(o.h)
  if (![x, y, w, h].every((n) => Number.isFinite(n) && Number.isInteger(n))) {
    throw new WorkbenchError('badRegion', mainI18n.t('mainWorkbenchOps.imageEdit.regionMustBeInts'))
  }
  if (x < 0 || y < 0 || w <= 0 || h <= 0) {
    throw new WorkbenchError(
      'badRegion',
      mainI18n.t('mainWorkbenchOps.imageEdit.regionInvalid', { x, y, w, h }),
    )
  }
  return { x, y, w, h }
}

interface BaseVersionRow {
  version_biz_id: string
  asset_type: string
  asset_biz_id: string
  media_kind: string
  media_file_biz_id: string
  rel_path: string
  file_name: string
  mime: string
  size: number
  sha256: string
  lifecycle: string
}

function loadBaseVersion(db: DatabaseSync, root: string, versionBizId: string): {
  row: BaseVersionRow
  bytes: Buffer
  sha256: string
} {
  const row = db
    .prepare(
      `SELECT v.biz_id AS version_biz_id, v.asset_type AS asset_type, v.asset_biz_id AS asset_biz_id,
              v.media_kind AS media_kind, v.media_file_biz_id AS media_file_biz_id,
              f.rel_path AS rel_path, f.file_name AS file_name, f.mime AS mime,
              f.size AS size, f.sha256 AS sha256, f.lifecycle AS lifecycle
       FROM doc_media_version v
       JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
       WHERE v.biz_id = ?`,
    )
    .get(versionBizId) as BaseVersionRow | undefined
  if (!row) {
    throw new WorkbenchError(
      'baseVersionNotFound',
      mainI18n.t('mainWorkbenchOps.imageEdit.baseVersionNotFound', { versionBizId }),
    )
  }
  if (row.media_kind !== 'image' || !String(row.mime).startsWith('image/')) {
    throw new WorkbenchError(
      'baseNotImage',
      mainI18n.t('mainWorkbenchOps.imageEdit.baseNotImage', { mime: row.mime, versionBizId }),
    )
  }
  if (row.lifecycle !== 'active') {
    throw new WorkbenchError(
      'baseFileDeleted',
      mainI18n.t('mainWorkbenchOps.imageEdit.baseFileDeleted', {
        lifecycle: row.lifecycle,
        versionBizId,
      }),
    )
  }
  const absPath = abs(root, row.rel_path)
  if (!existsSync(absPath)) {
    throw new WorkbenchError(
      'baseFileMissing',
      mainI18n.t('mainWorkbenchOps.imageEdit.baseFileMissing', { relPath: row.rel_path }),
    )
  }
  const size = statSync(absPath).size
  if (size <= 0) {
    throw new WorkbenchError(
      'baseFileInvalid',
      mainI18n.t('mainWorkbenchOps.imageEdit.baseFileEmpty', { relPath: row.rel_path }),
    )
  }
  let bytes: Buffer
  try {
    bytes = readFileSync(absPath)
  } catch (e) {
    throw new WorkbenchError(
      'baseFileUnreadable',
      mainI18n.t('mainWorkbenchOps.imageEdit.baseFileUnreadable', {
        error: (e as Error)?.message ?? String(e),
      }),
    )
  }
  const sha256 = sha256Buffer(bytes)
  if (sha256 !== row.sha256) {
    throw new WorkbenchError(
      'baseFileInvalid',
      mainI18n.t('mainWorkbenchOps.imageEdit.baseFileHashMismatch', { relPath: row.rel_path }),
    )
  }
  return { row, bytes, sha256 }
}

/** 局部优化可用的模型清单：只列 inpaint 且可用的（能力只认适配器登记，R-017） */
export function listInpaintModels(): ImageModelOption[] {
  return listImageModels().filter((m) => m.supportsInpaint && m.status === 'available')
}

interface InpaintTarget {
  providerId: string
  modelId: string
  capability: ModelCapability
}

/** 选模型并确认它登记了 inpaint；没登记就明确拒绝 */
function resolveInpaintTarget(req: { providerId?: string; modelId?: string }): InpaintTarget {
  const wantedProvider = String(req.providerId ?? '').trim()
  const wantedModel = String(req.modelId ?? '').trim()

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
          mainI18n.t('mainWorkbenchOps.imageEdit.providerUnavailable', { providerId }),
        )
      }
      continue
    }
    const caps = getProvider(providerId).getModelCapabilities().filter((c) => c.kind === 'image')
    const cap = wantedModel ? caps.find((c) => c.modelId === wantedModel) : caps.find((c) => c.inpaint)
    if (!cap) {
      if (wantedProvider) {
        throw new WorkbenchError(
          'modelUnavailable',
          mainI18n.t('mainWorkbenchOps.imageEdit.providerNoImageModel', {
            providerId,
            modelId: wantedModel || '',
          }).trim(),
        )
      }
      continue
    }
    if (cap.inpaint !== true) {
      throw new WorkbenchError(
        'modelNoInpaint',
        mainI18n.t('mainWorkbenchOps.imageEdit.modelNoInpaint', { modelId: cap.modelId }),
      )
    }
    return { providerId, modelId: cap.modelId, capability: cap }
  }

  throw new WorkbenchError(
    'noInpaintModel',
    wantedProvider
      ? mainI18n.t('mainWorkbenchOps.imageEdit.providerNoInpaintModel', { providerId: wantedProvider })
      : mainI18n.t('mainWorkbenchOps.imageEdit.noInpaintModelConfigured'),
  )
}

/** 与 UI-07 相同的凭据检查（只对认识的已配置服务商查 SecretStore） */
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
      mainI18n.t('mainWorkbenchOps.imageEdit.apiNotConfigured', { providerId }),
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
      mainI18n.t('mainWorkbenchOps.imageEdit.apiKeyMissing', { providerId }),
    )
  }
}

export interface ImageEditCreateInput {
  baseVersionBizId: string
  maskPngBase64: string
  region: ImageEditRegion
  requirement: string
  providerId?: string
  modelId?: string
  size?: string
}

/**
 * 建 `image_edit` 任务并立即跑一轮。
 * 校验不通过一律抛 `WorkbenchError`（带 code），**不建任务**。
 */
export async function createImageEdit(
  db: DatabaseSync,
  root: string,
  input: ImageEditCreateInput,
): Promise<WorkbenchGenerateResult> {
  if (!String(root ?? '').trim()) {
    throw new WorkbenchError('badRoot', mainI18n.t('mainWorkbenchOps.shared.badRoot'))
  }

  const baseVersionBizId = String(input.baseVersionBizId ?? '').trim()
  if (!baseVersionBizId) {
    throw new WorkbenchError(
      'badBaseVersion',
      mainI18n.t('mainWorkbenchOps.imageEdit.baseVersionIdRequired'),
    )
  }

  const requirement = String(input.requirement ?? '').trim()
  if (!requirement) {
    throw new WorkbenchError(
      'emptyRequirement',
      mainI18n.t('mainWorkbenchOps.imageEdit.requirementRequired'),
    )
  }

  const region = normalizeRegion(input.region)
  const mask = decodeMaskPng(input.maskPngBase64)

  const { row: base, bytes, sha256 } = loadBaseVersion(db, root, baseVersionBizId)
  if (!ASSET_TYPES.includes(base.asset_type as AssetType)) {
    throw new WorkbenchError(
      'badAssetType',
      mainI18n.t('mainWorkbenchOps.imageEdit.unknownAssetType', { assetType: base.asset_type }),
    )
  }
  const assetType = base.asset_type as AssetType

  const target = resolveInpaintTarget({ providerId: input.providerId, modelId: input.modelId })
  assertApiConfigured(target.providerId)

  const size = String(input.size ?? '').trim()
  if (size && !target.capability.sizes.includes(size)) {
    throw new WorkbenchError(
      'badSize',
      mainI18n.t('mainWorkbenchOps.imageEdit.badSize', {
        modelId: target.modelId,
        size,
        supported: target.capability.sizes.join('/') || mainI18n.t('mainWorkbenchOps.shared.none'),
      }),
    )
  }

  const imageBase64 = bytes.toString('base64')
  const job = createJob(db, {
    kind: 'image_edit',
    providerId: target.providerId,
    modelId: target.modelId,
    shotBizId: assetType === 'shot' ? base.asset_biz_id : null,
    request: {
      // 下载器按 assetType/assetBizId 登记 result 并用它落盘
      assetType,
      assetBizId: base.asset_biz_id,
      baseVersionBizId,
      baseMediaFileBizId: base.media_file_biz_id,
      // 快照：基础文件哈希（身份）+ 别名（relPath 只是别名）
      baseFileHash: sha256,
      baseFile: {
        bizId: base.media_file_biz_id,
        relPath: base.rel_path,
        fileName: base.file_name,
        mime: base.mime,
        size: Number(base.size),
        sha256,
      },
      region,
      maskHash: mask.hash,
      maskSize: { width: mask.info.width, height: mask.info.height },
      requirement,
      // 适配器协议字段（/images/edits 的 multipart 直接取这两个 + prompt）
      prompt: requirement,
      inpaint: true,
      imageBase64,
      imageMime: base.mime,
      maskPngBase64: mask.base64,
      ...(size ? { size } : {}),
      model: {
        providerId: target.providerId,
        modelId: target.modelId,
        ...(size ? { size } : {}),
      },
    },
  })

  await runOnce(db)
  ensureJobLoop(db, root)
  const after = getJobRow(db, job.bizId)
  return { jobBizId: after.bizId, status: after.status }
}

interface EditJobRow {
  id: number
  biz_id: string
  request_json: string | null
  status: string
  error_message: string | null
  created_at: number
  finished_at: number | null
}

function parseRequest(text: string | null): Record<string, unknown> {
  if (!text) return {}
  try {
    const v = JSON.parse(text) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** 某个结果保存成了哪个候选版本（没有 / 已删除 → null） */
function savedVersionOf(db: DatabaseSync, resultBizId: string): string | null {
  const row = db
    .prepare(
      `SELECT v.biz_id AS biz_id
       FROM doc_media_usage u
       JOIN doc_media_version v ON v.biz_id = u.media_version_biz_id
       WHERE u.target_type = 'result' AND u.target_biz_id = ?
         AND v.deleted_at IS NULL
       ORDER BY u.id
       LIMIT 1`,
    )
    .get(resultBizId) as { biz_id?: string } | undefined
  return row?.biz_id ? String(row.biz_id) : null
}

/**
 * 该资产的局部优化历史（基础版本 / 区域 / 要求 / 结果），按创建时间倒序。
 * 只读 doc_job*（任务历史永不覆盖，R-035）。
 */
export function listImageEdits(
  db: DatabaseSync,
  req: { assetType: AssetType; assetBizId: string },
): ImageEditHistoryRow[] {
  const assetBizId = String(req.assetBizId ?? '').trim()
  if (!assetBizId) {
    throw new WorkbenchError('badAsset', mainI18n.t('mainWorkbenchOps.shared.assetBizIdRequired'))
  }
  if (!ASSET_TYPES.includes(req.assetType)) {
    throw new WorkbenchError(
      'badAssetType',
      mainI18n.t('mainWorkbenchOps.imageEdit.unknownAssetType', { assetType: req.assetType }),
    )
  }

  const jobs = db
    .prepare(
      `SELECT id, biz_id, request_json, status, error_message, created_at, finished_at
       FROM doc_job WHERE kind = 'image_edit' ORDER BY id DESC LIMIT 500`,
    )
    .all() as unknown as EditJobRow[]

  const out: ImageEditHistoryRow[] = []
  for (const job of jobs) {
    const r = parseRequest(job.request_json)
    if (r.assetType !== req.assetType || r.assetBizId !== assetBizId) continue

    const results = listResults(db, Number(job.id)).filter((x) => x.mediaType === 'image')
    const result = results[0] ?? null
    const rawRegion = (r.region ?? {}) as Record<string, unknown>
    out.push({
      jobBizId: String(job.biz_id),
      assetType: req.assetType,
      assetBizId,
      baseVersionBizId: typeof r.baseVersionBizId === 'string' ? r.baseVersionBizId : '',
      baseFileSha256: typeof r.baseFileHash === 'string' ? r.baseFileHash : '',
      region: {
        x: Number(rawRegion.x ?? 0),
        y: Number(rawRegion.y ?? 0),
        w: Number(rawRegion.w ?? 0),
        h: Number(rawRegion.h ?? 0),
      },
      maskHash: typeof r.maskHash === 'string' ? r.maskHash : '',
      requirement: typeof r.requirement === 'string' ? r.requirement : '',
      providerId: String(r.model && typeof r.model === 'object'
        ? (r.model as Record<string, unknown>).providerId ?? ''
        : ''),
      modelId: String(r.model && typeof r.model === 'object'
        ? (r.model as Record<string, unknown>).modelId ?? ''
        : ''),
      size: typeof r.size === 'string' ? r.size : null,
      status: String(job.status) as ImageEditHistoryRow['status'],
      errorMessage: job.error_message === null ? null : String(job.error_message),
      createdAt: Number(job.created_at),
      finishedAt: job.finished_at === null ? null : Number(job.finished_at),
      result: result
        ? {
          resultBizId: result.bizId,
          fileStatus: result.fileStatus,
          localPath: result.localPath,
          savedVersionBizId: savedVersionOf(db, result.bizId),
        }
        : null,
    })
  }
  return out
}
