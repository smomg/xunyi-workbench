/**
 * imageEditApi —— UI-06「界面八：图片局部优化」的应用层入口。
 *
 * 只做「会话 + 领域函数」的拼装；校验、建任务、历史查询都在
 * `main/workbench/image-edit.ts`。结果保存仍走 `media.saveResult`（R-026）。
 */

import type {
  ImageEditHistoryRow,
  ImageEditRegion,
  ImageModelOption,
  WorkbenchGenerateResult,
} from '@shared/ipc-contract'
import { withSession } from './session.ts'
import {
  createImageEdit,
  listImageEdits,
  listInpaintModels,
} from '../workbench/image-edit.ts'

export const imageEditApi = {
  /** 局部优化可用模型：只列支持 inpaint 且可用的（R-017） */
  async models(): Promise<ImageModelOption[]> {
    return listInpaintModels()
  },

  /**
   * 提交局部优化。5 项校验任一不通过就明确报错，不建任务；
   * 建任务后立即 runOnce 一轮。
   */
  async create(req: {
    root: string
    baseVersionBizId: string
    maskPngBase64: string
    region: ImageEditRegion
    requirement: string
    providerId?: string
    modelId?: string
    size?: string
  }): Promise<WorkbenchGenerateResult> {
    return withSession(req.root, (db) =>
      createImageEdit(db, req.root, {
        baseVersionBizId: req.baseVersionBizId,
        maskPngBase64: req.maskPngBase64,
        region: req.region,
        requirement: req.requirement,
        providerId: req.providerId,
        modelId: req.modelId,
        size: req.size,
      }),
    )
  },

  /** 该资产的局部优化历史（基础版本 / 区域 / 要求 / 结果） */
  async list(req: {
    root: string
    assetType: 'character' | 'scene' | 'prop' | 'shot'
    assetBizId: string
  }): Promise<ImageEditHistoryRow[]> {
    return withSession(req.root, (db) =>
      listImageEdits(db, { assetType: req.assetType, assetBizId: req.assetBizId }),
    )
  },
}
