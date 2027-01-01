/**
 * 分镜工作台 v1 —— 出视频 / 视频候选列表。
 *
 * 与出图（`generate.ts`）同一条任务链路，只是 kind='video'：
 *   ① 校验镜头、提示词、**输入图片版本**（必须是该镜头自己的 adopted/pending 图）
 *   ② 解析视频服务商/模型/时长/比例（能力矩阵里有的才发）
 *   ③ 建 doc_job（请求快照里固定 inputMediaVersionBizId）并立刻跑一轮
 *
 * 云端生成、轮询、下载都在 `jobs/`；本模块不直接发请求。
 * 结果下载后由 worker 写 `doc_media_usage(target_type='job')`，
 * 列表据此把「视频 → 输入图片版本」显示出来。
 *
 * v1 只有 mock 注册了视频模型：没显式传 providerId 时优先用它。
 */

import type { DatabaseSync } from 'node:sqlite'
import { inferAspectRatioFromText } from '../../shared/aspect-ratio.ts'
import type { WorkbenchGenerateResult, WorkbenchVideoRow } from '@shared/ipc-contract'
import { createJob, getJobRow } from '../jobs/store.ts'
import { ensureJobLoop } from '../jobs/loop.ts'
import { runOnce } from '../jobs/worker.ts'
import { getProvider, hasProvider, listProviders } from '../providers/registry.ts'
import { MOCK_PROVIDER_ID } from '../providers/mock.ts'
import { WorkbenchError } from './shots.ts'
import { listShotVideos } from './shots.ts'
import { isMediaVersionDeleted } from '../project/media-default.ts'
import { assertShotDurationReady } from '../domain/shot-duration.ts'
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

interface InputVersionRow {
  biz_id: string
  asset_type: string
  asset_biz_id: string
  review_status: string
  /** 迁移 44 起唯一删除标记（E-17） */
  deleted_at: number | null
  rel_path: string
  mime: string
  sha256: string
  file_lifecycle: string | null
}

interface VideoTarget {
  providerId: string
  modelId: string
  duration: number | null
  aspectRatio: string | null
}

/** v1 只有 mock 注册了视频模型；显式传 providerId 时以调用方为准 */
const PREFERRED_VIDEO_PROVIDER = MOCK_PROVIDER_ID

/** 解析视频服务商/模型/时长/比例（逐镜与批量共用） */
export function resolveVideoTarget(req: {
  providerId?: string
  modelId?: string
  duration?: number
  aspectRatio?: string
  prompt?: string
}): VideoTarget {
  const wanted = req.providerId?.trim()
  if (wanted && !hasProvider(wanted)) {
    throw new WorkbenchError(
      'provider_not_found',
      mainI18n.t('mainWorkbenchCore.video.providerNotFound', {
        provider: wanted,
        providers: listProviders().map((p) => p.providerId).join(', ')
          || mainI18n.t('mainWorkbenchCore.common.none'),
      }),
    )
  }

  const providerIds = wanted
    ? [wanted]
    : [
      ...(hasProvider(PREFERRED_VIDEO_PROVIDER) ? [PREFERRED_VIDEO_PROVIDER] : []),
      ...listProviders().map((p) => p.providerId).filter((id) => id !== PREFERRED_VIDEO_PROVIDER),
    ]

  for (const providerId of providerIds) {
    const adapter = getProvider(providerId)
    const caps = adapter.getModelCapabilities().filter((c) => c.kind === 'video')
    const cap = req.modelId?.trim()
      ? caps.find((c) => c.modelId === req.modelId?.trim())
      : caps[0]
    if (!cap) {
      if (wanted) {
        throw new WorkbenchError(
          'noVideoModel',
          mainI18n.t('mainWorkbenchCore.video.noVideoModel', {
            provider: providerId,
            model: req.modelId ? ` ${req.modelId}` : '',
          }),
        )
      }
      continue
    }

    // 时长 / 比例：请求里有就校验；没有就取能力矩阵里可用的默认
    const duration = req.duration === undefined || req.duration === null
      ? (cap.durationsSec.includes(5) ? 5 : cap.durationsSec[0] ?? null)
      : Number(req.duration)
    if (duration !== null && !cap.durationsSec.includes(duration)) {
      throw new WorkbenchError(
        'badDuration',
        mainI18n.t('mainWorkbenchCore.common.badDuration', {
          model: cap.modelId,
          duration: String(req.duration),
          supported: cap.durationsSec.join('/') || mainI18n.t('mainWorkbenchCore.common.none'),
        }),
      )
    }
    const aspectRatio = req.aspectRatio?.trim()
      || inferAspectRatioFromText(req.prompt ?? '', cap.aspectRatios)
      || (cap.aspectRatios.includes('16:9') ? '16:9' : cap.aspectRatios[0] ?? null)
    if (aspectRatio && !cap.aspectRatios.includes(aspectRatio)) {
      throw new WorkbenchError(
        'badAspect',
        mainI18n.t('mainWorkbenchCore.common.badAspect', {
          model: cap.modelId,
          aspect: aspectRatio,
          supported: cap.aspectRatios.join('/') || mainI18n.t('mainWorkbenchCore.common.none'),
        }),
      )
    }

    return { providerId, modelId: cap.modelId, duration, aspectRatio }
  }

  throw new WorkbenchError(
    'noVideoProvider',
    mainI18n.t('mainWorkbenchCore.video.noVideoProvider'),
  )
}

/** 输入图必须是这一镜自己的、**已采用**的图片版本 —— 明确记录具体是哪一版（R-010 / 迁移 28） */
function readInputVersion(db: DatabaseSync, shotBizId: string, versionBizId: string): InputVersionRow {
  const row = db
    .prepare(
      `SELECT v.biz_id, v.asset_type, v.asset_biz_id, v.review_status, v.deleted_at,
              f.rel_path, f.mime, f.sha256, f.lifecycle AS file_lifecycle
       FROM doc_media_version v
       JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
       WHERE v.biz_id = ?`,
    )
    .get(versionBizId) as InputVersionRow | undefined
  if (!row) {
    throw new WorkbenchError(
      'inputVersionNotFound',
      mainI18n.t('mainWorkbenchCore.common.inputVersionNotFound', { version: versionBizId }),
    )
  }
  if (row.asset_type !== 'shot' || row.asset_biz_id !== shotBizId) {
    throw new WorkbenchError(
      'inputVersionNotShot',
      mainI18n.t('mainWorkbenchCore.video.inputVersionNotShot', {
        version: versionBizId,
        shot: shotBizId,
        assetType: row.asset_type,
        assetBizId: row.asset_biz_id,
      }),
    )
  }
  if (!String(row.mime).startsWith('image/')) {
    throw new WorkbenchError(
      'inputVersionNotImage',
      mainI18n.t('mainWorkbenchCore.video.inputVersionNotImage', {
        version: versionBizId,
        mime: row.mime,
      }),
    )
  }
  if (row.file_lifecycle !== 'active') {
    throw new WorkbenchError(
      'inputVersionFileDeleted',
      mainI18n.t('mainWorkbenchCore.video.inputVersionFileDeleted', {
        version: versionBizId,
        lifecycle: row.file_lifecycle ?? mainI18n.t('mainWorkbenchCore.common.missing'),
      }),
    )
  }
  if (isMediaVersionDeleted(row)) {
    throw new WorkbenchError(
      'inputVersionRejected',
      mainI18n.t('mainWorkbenchCore.video.inputVersionRejected', {
        version: versionBizId,
        status: row.review_status,
      }),
    )
  }
  if (row.review_status !== 'adopted') {
    throw new WorkbenchError(
      'inputVersionNotAdopted',
      mainI18n.t('mainWorkbenchCore.common.inputVersionNotAdopted', {
        version: versionBizId,
        status: row.review_status,
      }),
    )
  }
  return row
}

/** 建 video 任务并立即跑一轮（异步服务商这里通常只是提交 + 第一次查询） */
export async function generateVideo(
  db: DatabaseSync,
  root: string,
  req: {
    shotBizId: string
    inputMediaVersionBizId: string
    prompt: string
    providerId?: string
    modelId?: string
    duration?: number
    aspectRatio?: string
  },
): Promise<WorkbenchGenerateResult> {
  if (!String(root ?? '').trim()) {
    throw new WorkbenchError('badRoot', mainI18n.t('mainWorkbenchCore.common.rootRequired'))
  }
  const prompt = String(req.prompt ?? '').trim()
  if (!prompt) throw new WorkbenchError('emptyPrompt', mainI18n.t('mainWorkbenchCore.video.promptRequired'))

  const shotBizId = String(req.shotBizId ?? '').trim()
  if (!shotBizId) {
    throw new WorkbenchError('badShot', mainI18n.t('mainWorkbenchCore.common.shotBizIdRequired'))
  }
  const inputVersionBizId = String(req.inputMediaVersionBizId ?? '').trim()
  if (!inputVersionBizId) {
    throw new WorkbenchError('badInputVersion', mainI18n.t('mainWorkbenchCore.video.inputMediaVersionRequired'))
  }

  const shot = db
    .prepare(
      `SELECT biz_id, episode_biz_id, shot_number, scene_biz_id,
              shot_description, dialogue, duration, shot_size
       FROM doc_shot WHERE biz_id = ? AND deleted_at IS NULL`,
    )
    .get(shotBizId) as DocShotBrief | undefined
  if (!shot) {
    throw new WorkbenchError('shotNotFound', mainI18n.t('mainWorkbenchCore.common.shotNotFound', { shot: shotBizId }))
  }

  // 硬约束 1（E-05）：时长待补的镜头不得出视频（否则时长/排轴没有依据）
  assertShotDurationReady(
    shot.duration,
    mainI18n.t('mainWorkbenchCore.common.shotDurationLabel', {
      shot: String(shot.biz_id),
      number: Number(shot.shot_number),
    }),
    mainI18n.t('mainWorkbenchCore.common.generateVideoAction'),
  )

  const input = readInputVersion(db, shotBizId, inputVersionBizId)
  const target = resolveVideoTarget(req)

  const job = createJob(db, {
    kind: 'video',
    providerId: target.providerId,
    modelId: target.modelId,
    episodeBizId: String(shot.episode_biz_id),
    shotBizId,
    request: {
      prompt,
      ...(target.duration !== null ? { duration: target.duration } : {}),
      ...(target.aspectRatio ? { aspectRatio: target.aspectRatio } : {}),
      // 快照固定「这一版输入图」：下载后 worker 据此写 doc_media_usage
      inputMediaVersionBizId: input.biz_id,
      inputMedia: {
        bizId: input.biz_id,
        relPath: input.rel_path,
        mime: input.mime,
        sha256: input.sha256,
        reviewStatus: input.review_status,
      },
      // 下载阶段据此把结果挂到 doc_media_version(asset_type='shot')
      assetType: 'shot',
      assetBizId: shotBizId,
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
    },
  })

  // 工作台是"点一下就有任务"的交互：先推进一轮（拿到服务商任务号）
  await runOnce(db)
  // 视频是异步的：必须有人轮询，否则会停在 generate；同一库幂等
  ensureJobLoop(db, root)
  const after = getJobRow(db, job.bizId)
  return { jobBizId: after.bizId, status: after.status }
}

/** 这一镜的视频版本（新→旧？保持 id 正序，与图片候选一致） */
export function listVideos(
  db: DatabaseSync,
  shotBizId: string,
  root?: string,
): WorkbenchVideoRow[] {
  const exists = db
    .prepare(`SELECT 1 AS hit FROM doc_shot WHERE biz_id = ? AND deleted_at IS NULL`)
    .get(shotBizId) as { hit?: number } | undefined
  if (exists?.hit !== 1) {
    throw new WorkbenchError('shotNotFound', mainI18n.t('mainWorkbenchCore.common.shotNotFound', { shot: shotBizId }))
  }
  return listShotVideos(db, shotBizId, root)
}
