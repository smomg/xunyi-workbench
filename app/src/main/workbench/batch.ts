/**
 * 批量建任务 —— E12 阶段 9「批量生产」。
 *
 * 规则（与逐镜生成完全一致，只是循环一遍）：
 *   ① **每个镜头独立一条 doc_job**（kind=image/video），请求快照带
 *      shotBizId / episodeBizId / prompt；出图按张再拆：N 张 = N 条 n=1 任务
 *      （问题 6 的统一口径，适配器不再拆请求）
 *   ② 图 prompt = promptOverride || 镜头自己的 doc_prompt(image) || 描述 || 台词
 *   ③ 视频每个镜头取自己的**已采用图片**（当前使用图 → 默认图 → 唯一一张）；
 *      没有已采用图片 / 多张但未指定 → skipped(原因)，不发任务（V1 清单 D）
 *   ④ 单镜失败不影响其它（try/catch 每条），失败原因进 skipped
 *   ⑤ 建完只 `ensureJobLoop`，**不手动 runOnce** —— 提交交给轮询，界面不阻塞
 *
 * 返回创建的任务行与跳过清单，供界面展示「创建 N 个 / 跳过 M 个及原因」。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { BatchJobSkip, JobRow, WorkbenchAssetRefPick } from '@shared/ipc-contract'
import { createJob } from '../jobs/store.ts'
import { ensureJobLoop } from '../jobs/loop.ts'
import { rootOfDb } from '../jobs/download.ts'
import { resolveTarget } from './generate.ts'
import { resolveVideoTarget } from './video.ts'
import { newBatchGroupId } from './job-batch.ts'
import { shotAssetRefs } from './images.ts'
import { buildShotImageRequest, shotAssetSnapshot } from './shot-prepare.ts'
import { withNoWatermark } from '../../shared/prompt-draft.ts'
import mainI18n from '../i18n.ts'

/** 自动提示词脚手架语言：跟随主进程当前界面语言，非英文一律回退简体中文。 */
function promptLanguage(): 'zh-CN' | 'en-US' {
  return mainI18n.language === 'en-US' ? 'en-US' : 'zh-CN'
}

interface BatchShotConfigInput {
  prompt?: string
  assetRefs?: WorkbenchAssetRefPick[]
  providerId?: string
  modelId?: string
  size?: string
  n?: number
    duration?: number
    aspectRatio?: string
    /** 方案 B：显式启用本镜的临时参考素材；不传 = 只使用关联资产参考图 */
    tempRefBizIds?: string[]
}

interface DocShotBrief {
  biz_id: string
  episode_biz_id: string
  shot_number: number
  scene_biz_id: string | null
  shot_description: string | null
  dialogue: string | null
  duration: number | null
  shot_size: string | null
  current_use_media_version_biz_id: string | null
}

export interface BatchCreateResult {
  created: JobRow[]
  skipped: BatchJobSkip[]
}

  export interface BatchImageInput {
    shotBizIds: string[]
    providerId?: string
    modelId?: string
    /** 有值就覆盖每个镜头自己的提示词 */
    promptOverride?: string
    size?: string
    n?: number
    /** 显式画面比例；不传时每个镜头按自己的最终提示词识别 */
    aspectRatio?: string
    shotConfigs?: Record<string, BatchShotConfigInput>
}

export interface BatchVideoInput {
  shotBizIds: string[]
  providerId?: string
  modelId?: string
  duration?: number
  aspectRatio?: string
    promptOverride?: string
    shotConfigs?: Record<string, BatchShotConfigInput>
}

interface DefaultImageRow {
  biz_id: string
  review_status: string
  rel_path: string
  mime: string
  sha256: string
}

interface AdoptedImageRow extends DefaultImageRow {
  is_default: number
}

/** 去空、去重，保持调用方给的顺序（界面上的镜头顺序） */
function cleanIds(ids: readonly string[]): string[] {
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

function reasonOf(e: unknown): string {
  if (e instanceof Error) return e.message
  return String(e)
}

function readShot(db: DatabaseSync, shotBizId: string): DocShotBrief | undefined {
  return db
    .prepare(
      `SELECT biz_id, episode_biz_id, shot_number, scene_biz_id,
              shot_description, dialogue, duration, shot_size,
              current_use_media_version_biz_id
       FROM doc_shot WHERE biz_id = ?`,
    )
    .get(shotBizId) as DocShotBrief | undefined
}

/**
 * 按 prompt_type 优先级取第一条非空提示词（video 先 video，再退 image）。
 * purposes 给定时每个 prompt_type 内先按用途取（如 shot_video / shot_image），
 * 没有再退该类型的第一条；不改变「描述 / 台词」兜底顺序。
 */
function firstPromptOf(
  db: DatabaseSync,
  shotBizId: string,
  promptTypes: readonly string[],
  purposes: readonly string[] = [],
): string | null {
  for (const promptType of promptTypes) {
    for (const purpose of purposes) {
      const row = db
        .prepare(
          `SELECT content FROM doc_prompt
           WHERE owner_type = 'shot' AND owner_biz_id = ? AND prompt_type = ?
             AND LOWER(TRIM(COALESCE(purpose, ''))) = ?
             AND deleted_at IS NULL AND TRIM(content) <> ''
           ORDER BY id LIMIT 1`,
        )
        .get(shotBizId, promptType, purpose) as { content?: string } | undefined
      const content = String(row?.content ?? '').trim()
      if (content) return content
    }
    const row = db
      .prepare(
        `SELECT content FROM doc_prompt
         WHERE owner_type = 'shot' AND owner_biz_id = ? AND prompt_type = ?
           AND deleted_at IS NULL AND TRIM(content) <> ''
         ORDER BY id LIMIT 1`,
      )
      .get(shotBizId, promptType) as { content?: string } | undefined
    const content = String(row?.content ?? '').trim()
    if (content) return content
  }
  return null
}

/**
 * 提示词回退链：override → 镜头提示词 → 描述 → 台词。
 * 视频优先用 video 提示词，没有再用 image（同一镜头的画面描述）；
 * 同类里再优先 purpose=shot_video / shot_image（规范包导入的提示词）。
 */
function promptFor(
  db: DatabaseSync,
  shot: DocShotBrief,
  override: string | undefined,
  promptTypes: readonly string[],
  purposes: readonly string[] = [],
): string {
  const explicit = String(override ?? '').trim()
  if (explicit) return explicit
  const imported = firstPromptOf(db, String(shot.biz_id), promptTypes, purposes)
  if (imported) return imported
  return withNoWatermark(
    String(shot.shot_description ?? '').trim()
    || String(shot.dialogue ?? '').trim()
    || '',
    promptLanguage(),
  )
}

/** 视频的输入图：这一镜自己的**已采用图片**（当前使用图优先，其次默认图，再次唯一一张） */
function batchInputImageOf(
  db: DatabaseSync,
  shot: DocShotBrief,
): { image: DefaultImageRow; reason?: undefined } | { image?: undefined; reason: string } {
  const rows = db
    .prepare(
      `SELECT v.biz_id, v.review_status, v.is_default, f.rel_path, f.mime, f.sha256
       FROM doc_media_version v
       JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
       WHERE v.asset_type = 'shot' AND v.asset_biz_id = ?
         AND v.media_kind = 'image' AND v.review_status = 'adopted'
         AND f.lifecycle = 'active'
       ORDER BY v.is_default DESC, v.id DESC`,
    )
    .all(String(shot.biz_id)) as unknown as AdoptedImageRow[]
  if (rows.length === 0) {
    return { reason: mainI18n.t('mainWorkbenchOps.batch.videoNoAdoptedImage') }
  }
  const currentId = String(shot.current_use_media_version_biz_id ?? '').trim()
  const current = currentId ? rows.find((r) => r.biz_id === currentId) : undefined
  if (current) return { image: current }
  const def = rows.find((r) => Number(r.is_default) === 1)
  if (def) return { image: def }
  // 多张已采用但没有任何指针：不静默挑一张（UI-08 文档：多张时必须明确选择）
  if (rows.length === 1) return { image: rows[0]! }
  return {
    reason: mainI18n.t('mainWorkbenchOps.batch.videoCurrentUseMissing', { count: rows.length }),
  }
}

/** 快照里的镜头信息（与逐镜生成同形，下载/排查都用得上） */
function shotSnapshot(shot: DocShotBrief): Record<string, unknown> {
  return {
    bizId: String(shot.biz_id),
    shotNumber: Number(shot.shot_number),
    episodeBizId: String(shot.episode_biz_id),
    sceneBizId: shot.scene_biz_id,
    shotSize: shot.shot_size,
    duration: shot.duration,
    description: shot.shot_description,
    dialogue: shot.dialogue,
  }
}

/** 建完统一交给轮询；root 从库文件反推（批量入口只拿得到连接） */
function handToLoop(db: DatabaseSync): void {
  ensureJobLoop(db, rootOfDb(db) ?? undefined)
}

/**
 * 批量出图：每个镜头一条 image 任务。
 *
 * 服务商/模型/尺寸/数量整批解析一次（解析失败直接抛，一个任务都不建）。
 */
export function batchGenerateImages(db: DatabaseSync, req: BatchImageInput): BatchCreateResult {
  const shotBizIds = cleanIds(req.shotBizIds)
  if (shotBizIds.length === 0) return { created: [], skipped: [] }

  // 整批级预校验：模型 / 尺寸 / 显式比例不合法时直接抛，一个任务都不建。
  resolveTarget({
    providerId: req.providerId,
    modelId: req.modelId,
    size: req.size,
    n: req.n,
    aspectRatio: req.aspectRatio,
  })

  const created: JobRow[] = []
  const skipped: BatchJobSkip[] = []
  // 一次批量里所有「同镜张数拆单」的任务共享批次号（任务中心可整批看）
  const batchGroupId = newBatchGroupId()

  for (const shotBizId of shotBizIds) {
    try {
      const shot = readShot(db, shotBizId)
      if (!shot) {
        skipped.push({ shotBizId, reason: mainI18n.t('mainWorkbenchOps.batch.shotMissing') })
        continue
      }
      const cfg = req.shotConfigs?.[shotBizId]
        const assetRefs = shotAssetRefs(db, shotBizId, cfg?.assetRefs)
      const basePrompt = promptFor(db, shot, cfg?.prompt ?? req.promptOverride, ['image'], ['shot_image'])
      const refNames = assetRefs.map((r) => r.name).filter(Boolean)
      const referenceAssetsPrefix = mainI18n.t('workbench.prompt.referenceAssetsPrefix')
      const prompt = refNames.length > 0
        && !basePrompt.includes(referenceAssetsPrefix)
        && !basePrompt.includes('参考资产：')
        ? `${basePrompt}\n${mainI18n.t('workbench.prompt.referenceAssetsLine', {
          names: refNames.join(mainI18n.t('workbench.prompt.listSeparator')),
        })}`
        : basePrompt
      if (!prompt) {
        skipped.push({ shotBizId, reason: mainI18n.t('mainWorkbenchOps.batch.promptMissing') })
        continue
      }
        // 每个镜头单独解析：没有显式比例时，按本镜最终提示词里的比例选画幅；
        // 显式 size 仍优先（适配器按显式尺寸出图）。
        const target = resolveTarget({
          providerId: cfg?.providerId ?? req.providerId,
          modelId: cfg?.modelId ?? req.modelId,
          size: cfg?.size ?? req.size,
          n: cfg?.n ?? req.n,
          aspectRatio: cfg?.aspectRatio ?? req.aspectRatio,
          prompt,
        })
          // 一张一个任务：N 张 = N 条 n=1 任务（与 UI-07 / 分镜出图同一口径）
        const batchFields = {
          batchGroupId,
          batchAssetCount: shotBizIds.length,
          batchAssetIndex: shotBizIds.indexOf(shotBizId) + 1,
          batchCountPerAsset: target.n,
        }
        for (let index = 1; index <= target.n; index += 1) {
          const prepared = buildShotImageRequest(db, shotBizId, {
            prompt,
            target,
            assetRefs: cfg?.assetRefs,
            ...(cfg?.tempRefBizIds ? { tempRefBizIds: cfg.tempRefBizIds } : {}),
            batch: { ...batchFields, batchIndex: index },
          })
          created.push(createJob(db, {
          kind: 'image',
          providerId: target.providerId,
          modelId: target.modelId,
          episodeBizId: String(shot.episode_biz_id),
          shotBizId,
            request: prepared.request,
          }))
      }
    } catch (e) {
      skipped.push({ shotBizId, reason: reasonOf(e) })
    }
  }

  handToLoop(db)
  return { created, skipped }
}

/**
 * 批量出视频：每个镜头一条 video 任务，输入图取**该镜头自己的默认图**。
 *
 * 没有默认图的镜头直接跳过（不发任务、不猜图）。
 */
export function batchGenerateVideos(db: DatabaseSync, req: BatchVideoInput): BatchCreateResult {
  const shotBizIds = cleanIds(req.shotBizIds)
  if (shotBizIds.length === 0) return { created: [], skipped: [] }

  const batchTarget = resolveVideoTarget({
    providerId: req.providerId,
    modelId: req.modelId,
    duration: req.duration,
    aspectRatio: req.aspectRatio,
  })

  const created: JobRow[] = []
  const skipped: BatchJobSkip[] = []
  const batchGroupId = newBatchGroupId()

  for (const shotBizId of shotBizIds) {
    try {
      const shot = readShot(db, shotBizId)
      if (!shot) {
        skipped.push({ shotBizId, reason: mainI18n.t('mainWorkbenchOps.batch.shotMissing') })
        continue
      }
      const picked = batchInputImageOf(db, shot)
      if (!picked.image) {
        skipped.push({ shotBizId, reason: picked.reason })
        continue
      }
      const input = picked.image
      const cfg = req.shotConfigs?.[shotBizId]
        const target = cfg?.providerId || cfg?.modelId || cfg?.duration || cfg?.aspectRatio
          ? resolveVideoTarget({
            providerId: cfg.providerId ?? req.providerId,
            modelId: cfg.modelId ?? req.modelId,
            duration: cfg.duration ?? req.duration,
            aspectRatio: cfg.aspectRatio ?? req.aspectRatio,
          })
        : batchTarget
      const assetRefs = shotAssetRefs(db, shotBizId, cfg?.assetRefs)
      const prompt = promptFor(db, shot, cfg?.prompt ?? req.promptOverride, ['video', 'image'], ['shot_video', 'shot_image'])
      if (!prompt) {
        skipped.push({ shotBizId, reason: mainI18n.t('mainWorkbenchOps.batch.promptMissing') })
        continue
      }
          // 未显式指定比例时，视频任务按最终提示词中的比例选画幅；模型不支持则回退默认比例。
        const finalTarget = cfg?.aspectRatio || req.aspectRatio
          ? target
          : resolveVideoTarget({
            providerId: target.providerId,
            modelId: target.modelId,
            duration: target.duration ?? undefined,
            prompt,
          })
        const job = createJob(db, {
          kind: 'video',
          providerId: finalTarget.providerId,
          modelId: finalTarget.modelId,
        episodeBizId: String(shot.episode_biz_id),
        shotBizId,
        request: {
          prompt,
          ...(finalTarget.duration !== null ? { duration: finalTarget.duration } : {}),
          ...(finalTarget.aspectRatio ? { aspectRatio: finalTarget.aspectRatio } : {}),
          // 快照固定「这一镜默认图版本」：下载后 worker 据此写 doc_media_usage
          inputMediaVersionBizId: input.biz_id,
          inputMedia: {
            bizId: input.biz_id,
            relPath: input.rel_path,
            mime: input.mime,
            sha256: input.sha256,
            reviewStatus: input.review_status,
          },
            shotBizId,
            episodeBizId: String(shot.episode_biz_id),
            shot: shotSnapshot(shot),
            ...shotAssetSnapshot(assetRefs),
          assetType: 'shot',
          assetBizId: shotBizId,
          batchGroupId,
          batchAssetCount: shotBizIds.length,
          batchAssetIndex: shotBizIds.indexOf(shotBizId) + 1,
          batchCountPerAsset: 1,
          batchIndex: 1,
        },
      })
      created.push(job)
    } catch (e) {
      skipped.push({ shotBizId, reason: reasonOf(e) })
    }
  }

  handToLoop(db)
  return { created, skipped }
}
