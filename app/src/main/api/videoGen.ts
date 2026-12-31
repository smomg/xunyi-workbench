/**
 * videoGenApi —— UI-09 视频生成工作区的应用层入口。
 *
 * 只做「会话 + 领域函数」的拼装；规则全部在 `workbench/video-gen.ts`。
 * 任务状态仍由任务服务（doc_job）唯一维护（R-012），本页只读展示。
 */

import type {
  MediaSaveResult,
  VideoGenContext,
  VideoGenGenerateResult,
  VideoGenHistoryRow,
  VideoGenRedownloadOutcome,
  VideoGenResultRow,
  VideoGenReviewOutcome,
  VideoModelOption,
  VideoReferenceInput,
  WorkbenchAssetRefPick,
} from '@shared/ipc-contract'
import {
  adoptVideoResult,
  deleteVideoResult,
  generateVideoTask,
  listVideoHistory,
  listVideoModels,
  listVideoResults,
  redownloadVideoResults,
  rejectVideoResult,
  saveVideoResult,
  videoGenContext,
} from '../workbench/video-gen.ts'
import { withSession } from './session.ts'

export const videoGenApi = {
  /** 可用视频模型（能力只读适配器登记，R-017） */
  async models(_req: { root: string }): Promise<VideoModelOption[]> {
    return listVideoModels()
  },

  /** 进入时 7 项校验；失败抛出带 code 的明确原因 */
  async context(req: {
    root: string
    shotBizId: string
    mediaVersionBizId: string
    assetRefs?: WorkbenchAssetRefPick[]
  }): Promise<VideoGenContext> {
    return withSession(req.root, (db) =>
      videoGenContext(db, req.root, {
        shotBizId: req.shotBizId,
        mediaVersionBizId: req.mediaVersionBizId,
        assetRefs: req.assetRefs,
      }),
    )
  },

  /** 提交前 11 项校验 + 19 项快照；相同参数幂等 */
  async generate(req: {
    root: string
    context: {
      shotBizId: string
      mediaVersionBizId: string
      assetRefs?: WorkbenchAssetRefPick[]
    }
    prompt: string
    model: { providerId: string; modelId: string }
    duration?: number
    aspectRatio?: string
    resolution?: string
    advanced?: Record<string, unknown>
    referenceImages?: VideoReferenceInput[]
    lastFrame?: VideoReferenceInput
  }): Promise<VideoGenGenerateResult> {
    return withSession(req.root, (db) =>
      generateVideoTask(db, req.root, {
        context: req.context,
        prompt: req.prompt,
        model: req.model,
        duration: req.duration,
        aspectRatio: req.aspectRatio,
        resolution: req.resolution,
        advanced: req.advanced,
        referenceImages: req.referenceImages,
        lastFrame: req.lastFrame,
      }),
    )
  },

  async results(req: { root: string; shotBizId: string }): Promise<VideoGenResultRow[]> {
    return withSession(req.root, (db) => listVideoResults(db, req.shotBizId))
  },

  async history(req: {
    root: string
    shotBizId: string
    limit?: number
    includeJobBizId?: string
  }): Promise<VideoGenHistoryRow[]> {
    return withSession(req.root, (db) =>
      listVideoHistory(db, req.shotBizId, req.limit, req.includeJobBizId))
  },

  /**
   * 保存到当前镜头（E-15 / R-026）：结果只是一份文件时先显式保存成候选版本，
   * 之后才能采用 / 暂不采用 / 删除。幂等，不采用、不设默认。
   */
  async saveResult(req: { root: string; resultBizId: string }): Promise<MediaSaveResult> {
    return withSession(req.root, (db) => saveVideoResult(db, req.root, req.resultBizId))
  },

  async adoptResult(req: { root: string; resultBizId: string }): Promise<VideoGenReviewOutcome> {
    return withSession(req.root, (db) => adoptVideoResult(db, req.root, req.resultBizId))
  },

  async rejectResult(req: { root: string; resultBizId: string }): Promise<VideoGenReviewOutcome> {
    return withSession(req.root, (db) => rejectVideoResult(db, req.resultBizId))
  },

  async deleteResult(req: { root: string; resultBizId: string }): Promise<VideoGenReviewOutcome> {
    return withSession(req.root, (db) => deleteVideoResult(db, req.resultBizId))
  },

  async redownload(req: {
    root: string
    jobBizId: string
  }): Promise<VideoGenRedownloadOutcome> {
    return withSession(req.root, (db) =>
      redownloadVideoResults(db, req.root, req.jobBizId),
    )
  },
}
