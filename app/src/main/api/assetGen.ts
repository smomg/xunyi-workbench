/**
 * assetGenApi —— UI-07 图片生成工作区的应用层入口。
 *
 * 只做「会话 + 领域函数」的拼装；能力清单与提交校验都在
 * `main/workbench/asset-gen.ts`。结果保存走 `media.saveResult`（R-026）。
 */

import type {
  AssetBatchGenerateItem,
  AssetBatchGenerateResult,
  AssetType,
  ImageModelOption,
  PromptSource,
  ReferencePurpose,
  WorkbenchGenerateResult,
} from '@shared/ipc-contract'
import { withSession } from './session.ts'
import { generateAssetBatch, generateAssetImage, listImageModels } from '../workbench/asset-gen.ts'

export const assetGenApi = {
  /** 右栏模型清单：已注册适配器的能力登记（R-017）+ 未配置占位 */
  async models(): Promise<ImageModelOption[]> {
    return listImageModels()
  },

  /** 提交图片任务；6 项校验任一不通过就明确报错，不建任务 */
  async generateImage(req: {
    root: string
    assetType: AssetType
    assetBizId: string
    prompt: string
    providerId?: string
    modelId?: string
    aspectRatio?: string
    size?: string
    resolution?: string
    n?: number
    negativePrompt?: string
    quality?: string
    seed?: number
    styleStrength?: number
    referenceWeight?: number
    outputFormat?: string
    referenceImages?: {
      versionBizId?: string
      mediaFileBizId?: string
      purpose?: ReferencePurpose
    }[]
    promptSource?: PromptSource
    /** 目标用途/视图（R-032） */
    viewKind?: string
  }): Promise<WorkbenchGenerateResult> {
    return withSession(req.root, (db) =>
      generateAssetImage(db, req.root, {
        assetType: req.assetType,
        assetBizId: req.assetBizId,
        prompt: req.prompt,
        providerId: req.providerId,
        modelId: req.modelId,
        aspectRatio: req.aspectRatio,
        size: req.size,
        resolution: req.resolution,
        n: req.n,
        negativePrompt: req.negativePrompt,
        quality: req.quality,
        seed: req.seed,
        styleStrength: req.styleStrength,
        referenceWeight: req.referenceWeight,
        outputFormat: req.outputFormat,
        referenceImages: req.referenceImages,
        promptSource: req.promptSource,
        viewKind: req.viewKind,
      }),
    )
  },

  /**
   * 批量资产出图（问题 8）：每个资产 × 每资产张数各建一条 n=1 任务。
   * 提示词默认取资产锚点提示词，没有锚点提示词回退资产资料（与 UI-07 同一套解析）。
   */
  async generateBatch(req: {
    root: string
    items: AssetBatchGenerateItem[]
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
    count?: number
    promptSource?: PromptSource
    referenceImages?: {
      versionBizId?: string
      mediaFileBizId?: string
      purpose?: ReferencePurpose
    }[]
  }): Promise<AssetBatchGenerateResult> {
    return withSession(req.root, (db) =>
      generateAssetBatch(db, req.root, {
        items: req.items,
        providerId: req.providerId,
        modelId: req.modelId,
        aspectRatio: req.aspectRatio,
        size: req.size,
        resolution: req.resolution,
        negativePrompt: req.negativePrompt,
        quality: req.quality,
        seed: req.seed,
        styleStrength: req.styleStrength,
        referenceWeight: req.referenceWeight,
        outputFormat: req.outputFormat,
        count: req.count,
        promptSource: req.promptSource,
        referenceImages: req.referenceImages,
      }),
    )
  },
}
