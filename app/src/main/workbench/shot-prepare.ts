/**
 * 分镜首帧 / 视频任务共用的输入准备。
 *
 * 单镜与批量必须产出同一形状的任务快照：镜头信息、资产引用、参考图、
 * 批次字段都由这里统一生成，避免两条链路各写一份后慢慢漂移。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { WorkbenchAssetRefPick } from '@shared/ipc-contract'
import { getProvider } from '../providers/registry.ts'
import { shotAssetRefs } from './images.ts'
import { readShotRef } from './shot-refs.ts'
import { WorkbenchError } from './shots.ts'
import { resolveAssetReferences } from './asset-reference.ts'
import mainI18n from '../i18n.ts'

export interface ShotPrepareTarget {
  providerId: string
  modelId: string
  size: string
  n: number
  providerSupportsN: boolean
  /** 显式指定或按提示词识别出的画面比例；没有就是 null */
  aspectRatio?: string | null
}

export interface ShotBatchFields {
  batchGroupId: string
  batchAssetCount: number
  batchAssetIndex: number
  batchCountPerAsset: number
  batchIndex: number
}

export interface ShotImagePrepareInput {
  prompt: string
  target: ShotPrepareTarget
  assetRefs?: WorkbenchAssetRefPick[]
  /** 只有显式选择时才使用镜头级临时参考素材；默认不启用。 */
  tempRefBizIds?: string[]
  batch: ShotBatchFields
}

interface ShotBriefRow {
  biz_id: string
  episode_biz_id: string
  shot_number: number
  scene_biz_id: string | null
  shot_description: string | null
  dialogue: string | null
  duration: number | null
  shot_size: string | null
}

interface VersionFileRow {
  rel_path: string
  file_name: string
  mime: string
  sha256: string
}

/** 图片模型最多接收多少张参考图：能力没登记 multiReference 时不能投递参考图。 */
export function shotImageReferenceLimit(providerId: string, modelId: string): number {
  const cap = getProvider(providerId)
    .getModelCapabilities()
    .find((c) => c.kind === 'image' && c.modelId === modelId)
  if (!cap || cap.multiReference !== true) return 0
  return Math.min(10, Math.max(0, Number(cap.maxReferenceImages ?? 4)))
}

function readShotBrief(db: DatabaseSync, shotBizId: string): ShotBriefRow {
  const row = db
    .prepare(
      `SELECT biz_id, episode_biz_id, shot_number, scene_biz_id,
              shot_description, dialogue, duration, shot_size
       FROM doc_shot WHERE biz_id = ? AND deleted_at IS NULL`,
    )
    .get(shotBizId) as ShotBriefRow | undefined
  if (!row) {
    throw new WorkbenchError(
      'shotNotFound',
      mainI18n.t('mainWorkbenchOps.shared.shotNotFound', { shotBizId }),
    )
  }
  return row
}

function readVersionFile(db: DatabaseSync, versionBizId: string): VersionFileRow | null {
  const row = db
    .prepare(
      `SELECT f.rel_path, f.file_name, f.mime, f.sha256
       FROM doc_media_version v
       JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
       WHERE v.biz_id = ? AND v.media_kind = 'image' AND v.deleted_at IS NULL`,
    )
    .get(versionBizId) as VersionFileRow | undefined
  return row ?? null
}

function cleanTempRefIds(ids: readonly string[] | undefined): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of ids ?? []) {
    const id = String(raw ?? '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

/**
 * 统一构建首帧任务 request。
 *
 * 参考图顺序固定为「关联资产参考图 → 临时参考素材」，并按文件 sha256 去重。
 * 模型不支持参考图且用户显式选择了临时参考素材时明确失败，不静默忽略。
 * 超过模型参考图上限时明确失败，不静默裁掉任何用户的参考素材。
 */
export function buildShotImageRequest(
  db: DatabaseSync,
  shotBizId: string,
  input: ShotImagePrepareInput,
): {
  assetRefs: ReturnType<typeof shotAssetRefs>
  request: Record<string, unknown>
} {
  const shot = readShotBrief(db, shotBizId)
  const assetRefs = shotAssetRefs(db, shotBizId, input.assetRefs)
  const tempIds = cleanTempRefIds(input.tempRefBizIds)
  const limit = shotImageReferenceLimit(input.target.providerId, input.target.modelId)
  const capability = getProvider(input.target.providerId)
    .getModelCapabilities()
    .find((c) => c.kind === 'image' && c.modelId === input.target.modelId)

  const assetImages: Record<string, unknown>[] = []
  if (limit > 0) {
    for (const ref of assetRefs) {
      if (!ref.imageVersionBizId) continue
      const file = readVersionFile(db, ref.imageVersionBizId)
      if (!file) continue
      assetImages.push({
        bizId: ref.imageVersionBizId,
        source: 'assetVersion',
        kind: ref.kind,
        name: ref.name,
        mediaFileBizId: ref.imageVersionBizId,
        relPath: file.rel_path,
        fileName: file.file_name,
        mime: file.mime,
        sha256: file.sha256,
      })
    }
  }

  const tempRefs = tempIds.map((id) => readShotRef(db, { shotBizId, refBizId: id }))
  if (tempRefs.length > 0 && limit === 0) {
    throw new WorkbenchError(
      'referenceUnsupported',
      mainI18n.t('mainWorkbenchOps.shotPrepare.referenceUnsupportedTemp', {
        modelId: input.target.modelId,
      }),
    )
  }
  const tempImages = tempRefs.map((r) => ({
    bizId: r.bizId,
    source: 'tempRef',
    kind: 'tempRef',
    name: r.sourceShotLabel
      ? mainI18n.t('mainWorkbenchOps.shotPrepare.tempRefNameFromShot', { label: r.sourceShotLabel })
      : mainI18n.t('mainWorkbenchOps.shotPrepare.tempRefName'),
    mediaFileBizId: r.mediaFileBizId,
    relPath: r.relPath,
    mime: r.mime,
    sha256: r.sha256,
    sourceKind: r.sourceKind,
    sourceVersionBizId: r.sourceVersionBizId,
  }))

  // 道具 → 角色的 asset_reference：与资产工作台单页 / 批量生成同一套解析，自动并入首帧参考图。
  const assetReferenceSnapshots: Record<string, unknown>[] = []
  const autoReferenceImages: Record<string, unknown>[] = []
  for (const ref of assetRefs.filter((r) => r.kind === 'prop')) {
    const resolved = resolveAssetReferences(db, {
      propBizId: ref.assetBizId,
      capability: capability ?? null,
    })
    assetReferenceSnapshots.push(...resolved.snapshots as unknown as Record<string, unknown>[])
    for (const img of resolved.images) {
      const versionId = String(img.versionBizId ?? '').trim()
      if (!versionId) continue
      const file = readVersionFile(db, versionId)
      if (!file) continue
      const snapshot = resolved.snapshots.find((s) => s.imageVersionBizId === versionId)
      autoReferenceImages.push({
        bizId: versionId,
        source: 'assetReference',
        kind: 'character',
        name: snapshot?.target.name ?? versionId,
        mediaFileBizId: snapshot?.mediaFileBizId ?? versionId,
        relPath: file.rel_path,
        fileName: file.file_name,
        mime: file.mime,
        sha256: file.sha256,
        ...(img.purpose ? { purpose: img.purpose } : {}),
      })
    }
  }
  if (autoReferenceImages.length > 0 && limit === 0) {
    throw new WorkbenchError(
      'referenceUnsupported',
      mainI18n.t('mainWorkbenchOps.shotPrepare.referenceUnsupportedAuto', {
        modelId: input.target.modelId,
      }),
    )
  }

  const merged: Record<string, unknown>[] = []
  const seenHashes = new Set<string>()
  for (const img of [...assetImages, ...tempImages, ...autoReferenceImages]) {
    const sha = String(img.sha256 ?? '')
    if (sha && seenHashes.has(sha)) continue
    if (sha) seenHashes.add(sha)
    merged.push(img)
  }
  if (merged.length > limit) {
    const autoPart = autoReferenceImages.length > 0
      ? mainI18n.t('mainWorkbenchOps.shotPrepare.tooManyAutoPart', {
        count: autoReferenceImages.length,
      })
      : ''
    const hint = tempRefs.length > 0
      ? mainI18n.t('mainWorkbenchOps.shotPrepare.tooManyHintTemp')
      : mainI18n.t('mainWorkbenchOps.shotPrepare.tooManyHintAsset')
    throw new WorkbenchError(
      'tooManyReferences',
      mainI18n.t('mainWorkbenchOps.shotPrepare.tooManyReferences', {
        modelId: input.target.modelId,
        limit,
        need: merged.length,
        assetCount: assetImages.length,
        tempCount: tempImages.length,
        autoPart,
        hint,
      }),
    )
  }

  const request: Record<string, unknown> = {
    prompt: input.prompt,
    // 比例已经能决定尺寸时，size 可能为空（交给适配器按 aspectRatio 处理）；
    // 显式传了 size 时原样保留，仍然优先于比例。
    ...(input.target.size ? { size: input.target.size } : {}),
    ...(input.target.aspectRatio ? { aspectRatio: input.target.aspectRatio } : {}),
    n: 1,
    requestedCount: input.target.n,
    submittedCount: input.target.n,
    perCallN: 1,
    providerSupportsN: input.target.providerSupportsN,
    shotId: String(shot.biz_id),
    shotBizId: String(shot.biz_id),
    episodeBizId: String(shot.episode_biz_id),
    shot: {
      bizId: String(shot.biz_id),
      shotNumber: Number(shot.shot_number),
      episodeBizId: String(shot.episode_biz_id),
      sceneBizId: shot.scene_biz_id,
      shotSize: shot.shot_size,
      duration: shot.duration,
      description: shot.shot_description,
      dialogue: shot.dialogue,
    },
    characterAssetIds: assetRefs.filter((r) => r.kind === 'character').map((r) => r.assetBizId),
    sceneAssetId: assetRefs.find((r) => r.kind === 'scene')?.assetBizId ?? null,
    propAssetIds: assetRefs.filter((r) => r.kind === 'prop').map((r) => r.assetBizId),
    assetImageVersionIds: assetRefs
      .map((r) => r.imageVersionBizId)
      .filter((id): id is string => Boolean(id)),
    assetRefs: assetRefs.map((r) => ({
      kind: r.kind,
      assetBizId: r.assetBizId,
      name: r.name,
      imageVersionBizId: r.imageVersionBizId,
      imageVersionNo: r.imageVersionNo,
      viewKind: r.viewKind,
      isDefault: r.isDefault,
      usedDefault: r.usedDefault,
    })),
    assetType: 'shot',
    assetBizId: shotBizId,
    ...input.batch,
  }
  if (merged.length > 0) request.referenceImages = merged
  if (assetReferenceSnapshots.length > 0) request.assetReferences = assetReferenceSnapshots
  if (tempRefs.length > 0) {
    request.tempRefBizIds = tempRefs.map((r) => r.bizId)
    request.tempRefs = tempRefs.map((r) => ({
      bizId: r.bizId,
      mediaFileBizId: r.mediaFileBizId,
      sourceKind: r.sourceKind,
      sourceVersionBizId: r.sourceVersionBizId,
      sourceShotBizId: r.sourceShotBizId,
      sourceShotLabel: r.sourceShotLabel,
      relPath: r.relPath,
      mime: r.mime,
      sha256: r.sha256,
    }))
  }
  return { assetRefs, request }
}

/** 视频快照与首帧共用同一套资产引用字段形状。 */
export function shotAssetSnapshot(assetRefs: ReturnType<typeof shotAssetRefs>): Record<string, unknown> {
  return {
    characterAssetIds: assetRefs.filter((r) => r.kind === 'character').map((r) => r.assetBizId),
    sceneAssetId: assetRefs.find((r) => r.kind === 'scene')?.assetBizId ?? null,
    propAssetIds: assetRefs.filter((r) => r.kind === 'prop').map((r) => r.assetBizId),
    assetImageVersionIds: assetRefs
      .map((r) => r.imageVersionBizId)
      .filter((id): id is string => Boolean(id)),
    assetRefs: assetRefs.map((r) => ({
      kind: r.kind,
      assetBizId: r.assetBizId,
      name: r.name,
      imageVersionBizId: r.imageVersionBizId,
      imageVersionNo: r.imageVersionNo,
      viewKind: r.viewKind,
      isDefault: r.isDefault,
      usedDefault: r.usedDefault,
    })),
  }
}
