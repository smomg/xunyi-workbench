/**
 * 分镜工作台 v1 —— 出图。
 *
 * 这里只做三件事：
 *   ① 校验镜头与非空提示词
 *   ② 解析服务商/模型/尺寸/数量，建 doc_job（请求快照含 prompt/size/n/shot）
 *   ③ 立刻 runOnce 一轮，返回任务号与状态
 *
 * 云端生成与结果下载都在 `jobs/`；本模块不直接发请求、不碰网络。
 * 服务商默认用设置里配置的 OpenAI 兼容图片接口；测试可显式传 providerId/modelId。
 */

import type { DatabaseSync } from 'node:sqlite'
import type {
  WorkbenchAssetRefPick,
  WorkbenchGenerateResult,
} from '@shared/ipc-contract'
import { createJob, getJobRow } from '../jobs/store.ts'
import { ensureJobLoop } from '../jobs/loop.ts'
import { runOnce } from '../jobs/worker.ts'
import { getProvider, hasProvider } from '../providers/registry.ts'
import {
  DEFAULT_IMAGE_SIZE,
  getProviderConfig,
  OPENAI_IMAGE_PROVIDER_ID,
} from '../providers/config.ts'
import { buildShotImageRequest } from './shot-prepare.ts'
import { WorkbenchError } from './shots.ts'
import { newBatchGroupId } from './job-batch.ts'
import { assertShotDurationReady } from '../domain/shot-duration.ts'
import { inferAspectRatioFromText, sizeForAspectRatio } from '../../shared/aspect-ratio.ts'
import mainI18n from '../i18n.ts'

interface DocShotBrief {
  biz_id: string
  episode_biz_id: string
  shot_number: number
  scene_biz_id: string | null
  shot_description: string | null
  dialogue: string | null
  duration: number | null
  shot_size: string | null
}

interface Target {
  providerId: string
  modelId: string
  size: string
  /** 本次任务选定的画面比例（显式指定或从提示词识别）；没有就是 null */
  aspectRatio: string | null
  n: number
  /** 适配器声明是否原生支持一次多张；只进任务快照，不作为拆分依据 */
  providerSupportsN: boolean
}

function firstImageModel(providerId: string): string | null {
  const adapter = getProvider(providerId)
  const cap = adapter.getModelCapabilities().find((c) => c.kind === 'image')
  return cap?.modelId ?? null
}

/** 解析图片服务商/模型/尺寸/数量（逐镜与批量共用） */
export function resolveTarget(req: {
  providerId?: string
  modelId?: string
  size?: string
  n?: number
  prompt?: string
  aspectRatio?: string
}): Target {
  const providerId = req.providerId?.trim() || OPENAI_IMAGE_PROVIDER_ID
  if (!hasProvider(providerId)) {
    throw new WorkbenchError(
      'provider_not_found',
      mainI18n.t('mainWorkbenchOps.generate.providerNotRegistered', { providerId }),
    )
  }

  const config = providerId === OPENAI_IMAGE_PROVIDER_ID ? getProviderConfig(providerId) : null
  const modelId = req.modelId?.trim()
    || config?.model
    || firstImageModel(providerId)
  if (!modelId) {
    throw new WorkbenchError(
      'noModel',
      mainI18n.t('mainWorkbenchOps.generate.providerNoImageModel', { providerId }),
    )
  }

  const capability = getProvider(providerId).getModelCapabilities().find((c) => c.modelId === modelId)
  // 画幅：显式比例优先；没给就看提示词里的比例，并且只取模型登记支持的那种。
  const explicitAspect = req.aspectRatio?.trim() || ''
  if (explicitAspect && capability && !capability.aspectRatios.includes(explicitAspect)) {
    throw new WorkbenchError(
      'badAspect',
      mainI18n.t('mainWorkbenchOps.generate.badAspect', {
        modelId: capability.modelId,
        aspectRatio: explicitAspect,
        supported: capability.aspectRatios.join('/') || mainI18n.t('mainWorkbenchOps.shared.none'),
      }),
    )
  }
  const aspectRatio = explicitAspect
    || (capability
      ? inferAspectRatioFromText(req.prompt ?? '', capability.aspectRatios) ?? ''
      : '')
    || null
  // 显式尺寸优先；否则按比例换能力清单里的同比例尺寸；换不到就留空交给适配器按比例处理，
  // 只有完全没指定画幅时才回退服务商配置 / 能力默认尺寸。
  const explicitSize = req.size?.trim() || ''
  let size: string
  if (explicitSize) size = explicitSize
  else if (aspectRatio) {
    size = capability ? (sizeForAspectRatio(capability.sizes, aspectRatio) ?? '') : ''
  } else size = config?.imageSize || capability?.sizes[0] || DEFAULT_IMAGE_SIZE

  const rawN = req.n ?? 1
  const n = Number(rawN)
  if (!Number.isInteger(n) || n < 1) {
    throw new WorkbenchError('badN', mainI18n.t('mainWorkbenchOps.generate.badN', { raw: String(rawN) }))
  }

  return {
    providerId,
    modelId,
    size,
    aspectRatio,
    n,
    providerSupportsN: capability?.supportsNativeN === true,
  }
}

/**
 * 建任务并立即跑一轮。
 * 返回时任务通常已 completed / failed / running（取决于服务商快慢），由调用方读 job 详情。
 *
 * 请求快照（B-03）固定：镜头 ID + 角色/场景/道具引用 + **各自实际使用的资产图片版本 ID**
 * + prompt / size / n。资产引用用与 UI-08 视频上下文同一段解析（`shotAssetRefs`），
 * 用户没选时写默认图版本 ID，不静默留空。
 */
export async function generateImage(
  db: DatabaseSync,
  root: string,
  req: {
    shotBizId: string
    prompt: string
    providerId?: string
    modelId?: string
    size?: string
    n?: number
    /** 用户显式选择的画面比例；不传时按提示词自动识别 */
    aspectRatio?: string
      /** 用户在资产引用卡里显式选的图片版本（B-02） */
      assetRefs?: WorkbenchAssetRefPick[]
      /** 显式选择使用本镜哪些临时参考素材；未传 = 不使用（方案 B 默认关闭） */
      tempRefBizIds?: string[]
  },
): Promise<WorkbenchGenerateResult> {
  if (!String(root ?? '').trim()) {
    throw new WorkbenchError('badRoot', mainI18n.t('mainWorkbenchOps.shared.badRoot'))
  }
  const prompt = String(req.prompt ?? '').trim()
  if (!prompt) throw new WorkbenchError('emptyPrompt', mainI18n.t('mainWorkbenchOps.shared.emptyPrompt'))

  const shotBizId = String(req.shotBizId ?? '').trim()
  if (!shotBizId) throw new WorkbenchError('badShot', mainI18n.t('mainWorkbenchOps.generate.badShot'))

  const shot = db
    .prepare(
      `SELECT biz_id, episode_biz_id, shot_number, scene_biz_id,
              shot_description, dialogue, duration, shot_size
       FROM doc_shot WHERE biz_id = ? AND deleted_at IS NULL`,
    )
    .get(shotBizId) as DocShotBrief | undefined
  if (!shot) {
    throw new WorkbenchError(
      'shotNotFound',
      mainI18n.t('mainWorkbenchOps.shared.shotNotFound', { shotBizId }),
    )
  }

  // 硬约束 1（E-05）：时长没定死的镜头不得进入生成；不按 0 秒或默认值硬跑
  assertShotDurationReady(
    shot.duration,
    mainI18n.t('mainWorkbenchOps.generate.durationShotLabel', {
      shotBizId: String(shot.biz_id),
      shotNumber: Number(shot.shot_number),
    }),
    mainI18n.t('mainWorkbenchOps.generate.durationAction'),
  )

  const target = resolveTarget({ ...req, prompt })

    // 一张一个任务（问题 6 的统一口径）：N 张 = N 条 n=1 任务，适配器不再拆请求。
    const batchGroupId = newBatchGroupId()
    const created: string[] = []
    for (let index = 1; index <= target.n; index += 1) {
      const prepared = buildShotImageRequest(db, shotBizId, {
        prompt,
        target,
        assetRefs: req.assetRefs,
        ...(req.tempRefBizIds ? { tempRefBizIds: req.tempRefBizIds } : {}),
        batch: {
          batchGroupId,
          batchAssetCount: 1,
          batchAssetIndex: 1,
          batchCountPerAsset: target.n,
          batchIndex: index,
        },
      })
      const job = createJob(db, {
      kind: 'image',
      providerId: target.providerId,
      modelId: target.modelId,
      episodeBizId: String(shot.episode_biz_id),
      shotBizId,
        request: prepared.request,
      })
    created.push(job.bizId)
  }

  // 工作台是"点一下看到图"的交互：先自己推进一轮（同步适配器当场出结果）
  await runOnce(db)
  // 再确保轮询在跑（异步任务、重试等都靠它；同一库幂等）
  ensureJobLoop(db, root)
  const first = getJobRow(db, created[0]!)
  return {
    jobBizId: first.bizId,
    status: first.status,
    jobBizIds: created,
    batchGroupId,
  }
}
