/**
 * assetApi —— 资产中心 v1 的应用层入口。
 *
 * 只做「会话 + 领域函数」的拼装；具体规则在 `project/media-assets.ts`。
 * 文件选择框由 Main 层注入到 handlers，这里只接收文件绝对路径。
 */

import type {
  AssetBatchAdoptResult,
  AssetDeleteResult,
  AssetDetail,
  AssetImportPreviewResult,
  AssetImportResult,
  AssetReferenceRemoveResult,
  AssetReferenceUpsertResult,
  AssetRelatedShot,
  AssetType,
  AssetSummary,
  AssetVersionChange,
  DocCreateResult,
} from '@shared/ipc-contract'
import { withSession } from './session.ts'
import {
  adoptVersion,
  adoptVersions,
  assetDetail,
  clearDefault,
  createAsset,
  deleteAsset,
  importImages,
  listAssets,
  previewImportImages,
  relatedShots,
  rejectVersion,
  setDefault,
} from '../project/media-assets.ts'
import {
  removeAssetReference,
  upsertAssetReference,
} from '../project/asset-relations.ts'

export const assetApi = {
  async list(req: { root: string }): Promise<AssetSummary[]> {
    return withSession(req.root, (db) => listAssets(db))
  },

  async detail(req: {
    root: string
    assetType: AssetType
    assetBizId: string
  }): Promise<AssetDetail> {
    return withSession(req.root, (db) =>
      assetDetail(db, { assetType: req.assetType, assetBizId: req.assetBizId }, req.root),
    )
  },

  /** 新建角色 / 场景 / 道具：走资料中心 createDoc；重名拒绝（duplicateName） */
  async create(req: {
    root: string
    assetType: AssetType
    name: string
    description?: string
  }): Promise<DocCreateResult> {
    return withSession(req.root, (db) =>
      createAsset(db, {
        assetType: req.assetType,
        name: req.name,
        description: req.description,
      }),
    )
  },

  /** 这个资产被哪些镜头用到（按分集、镜号排序） */
  async relatedShots(req: {
    root: string
    assetType: AssetType
    assetBizId: string
  }): Promise<AssetRelatedShot[]> {
    return withSession(req.root, (db) =>
      relatedShots(db, { assetType: req.assetType, assetBizId: req.assetBizId }),
    )
  },

  /** files 由 Main 层弹框后传入（测试可直接给路径）；viewKind = 导入到的用途/视图（R-032） */
  async importImages(req: {
    root: string
    assetType: AssetType
    assetBizId: string
    files: string[]
    viewKind?: string
    sourceTool?: string
  }): Promise<AssetImportResult> {
    return withSession(req.root, (db) =>
      importImages(db, req.root, {
        assetType: req.assetType,
        assetBizId: req.assetBizId,
        files: req.files,
        viewKind: req.viewKind,
        sourceTool: req.sourceTool,
      }),
    )
  },

  /** 导入预览（B-04）：只读文件、不写库；用户确认后再调 importImages */
  async importPreview(req: {
    root: string
    assetType: AssetType
    assetBizId: string
    files: string[]
  }): Promise<AssetImportPreviewResult> {
    return withSession(req.root, (db) =>
      previewImportImages(db, {
        assetType: req.assetType,
        assetBizId: req.assetBizId,
        files: req.files,
      }),
    )
  },

  async adopt(req: { root: string; versionBizId: string }): Promise<AssetVersionChange> {
    return withSession(req.root, (db) => adoptVersion(db, req.root, req.versionBizId))
  },

  /** 批量采用：只改采用状态，不设默认（UI-06 §8.3）；文件坏掉的跳过 */
  async adoptBatch(req: { root: string; versionBizIds: string[] }): Promise<AssetBatchAdoptResult> {
    return withSession(req.root, (db) => adoptVersions(db, req.root, req.versionBizIds))
  },

  /**
   * 逻辑删除资产主体（UI-06 §14）：先查引用，有引用返回 referenced + 计数；
   * 无引用只标 deleted_at，图片文件 / 版本 / 历史任务保留。
   */
  async delete(req: {
    root: string
    assetType: AssetType
    assetBizId: string
  }): Promise<AssetDeleteResult> {
    return withSession(req.root, (db) =>
      deleteAsset(db, { assetType: req.assetType, assetBizId: req.assetBizId }),
    )
  },

  /** B-10：被任务 / 分镜引用的图片默认拒绝删除；用户确认后传 confirmReferenced */
  async reject(req: {
    root: string
    versionBizId: string
    confirmReferenced?: boolean
  }): Promise<AssetVersionChange> {
    return withSession(req.root, (db) =>
      rejectVersion(db, req.versionBizId, { confirmReferenced: req.confirmReferenced }),
    )
  },

  /** 设为默认（R-032：`viewKind` 指定在哪个用途/视图下设默认；不传 = 沿用版本自己的视图） */
  async setDefault(req: {
    root: string
    versionBizId: string
    viewKind?: string
  }): Promise<AssetVersionChange> {
    return withSession(req.root, (db) => setDefault(db, req.versionBizId, { viewKind: req.viewKind }))
  },

  /**
   * 取消默认（E-09）：只清默认位，不动采用状态与文件。
   * 与「设默认」走同一个领域写入口（project/media-default.ts）。
   */
  async clearDefault(req: {
    root: string
    versionBizId: string
  }): Promise<AssetVersionChange & { changed: boolean }> {
    return withSession(req.root, (db) => clearDefault(db, req.versionBizId))
  },

  /**
   * 新增 / 修改一条道具 → 角色引用（asset_reference）。
   * 领域规则（类型 / face·body / 重复 / 自引用 / 成环）在 `project/asset-relations.ts`；
   * 写操作复用资料中心的 createDoc / updateDoc（事务 + change_log）。
   */
  async upsertReference(req: {
    root: string
    propBizId: string
    characterBizId: string
    usage: 'face' | 'body'
    description?: string
    relationBizId?: string
  }): Promise<AssetReferenceUpsertResult> {
    return withSession(req.root, (db) =>
      upsertAssetReference(db, {
        propBizId: req.propBizId,
        characterBizId: req.characterBizId,
        usage: req.usage,
        description: req.description,
        relationBizId: req.relationBizId,
      }),
    )
  },

  /** 按 relationBizId 删除一条道具引用（逻辑删除，事务 + change_log） */
  async removeReference(req: {
    root: string
    relationBizId: string
  }): Promise<AssetReferenceRemoveResult> {
    return withSession(req.root, (db) =>
      removeAssetReference(db, { relationBizId: req.relationBizId }),
    )
  },
}
