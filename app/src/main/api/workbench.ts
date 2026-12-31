/**
 * workbenchApi —— UI-08 分镜工作台的应用层入口。
 *
 * 只做「会话 + 领域函数」的拼装：
 *   结构树 / CRUD / 自动保存 → `workbench/tree.ts`、`workbench/structure.ts`
 *   图片 / 视频入口         → `workbench/images.ts`
 *   资产引用                 → `workbench/refs.ts`
 *   导入分镜                 → `workbench/import.ts`
 *   出图 / 出视频            → `workbench/generate.ts`、`workbench/video.ts`
 * 候选审核复用 `assetApi`（asset_type='shot'）。
 */

import type {
  AssetVersionChange,
  AssetType,
  WorkbenchAdoptedImageRow,
  WorkbenchAssetRefPick,
  WorkbenchDeleteInfo,
  WorkbenchEpisodeRow,
  WorkbenchGenerateResult,
  WorkbenchImageParams,
  WorkbenchImportPreview,
  WorkbenchImportReport,
  WorkbenchShotDetail,
  WorkbenchShotFields,
  WorkbenchShotRef,
  WorkbenchShotRow,
  WorkbenchShotSaved,
  WorkbenchTree,
  WorkbenchVideoContext,
  WorkbenchVideoEntry,
  WorkbenchVideoRow,
} from '@shared/ipc-contract'
import { withSession } from './session.ts'
import { listEpisodes, listShots, shotDetail } from '../workbench/shots.ts'
import { generateImage } from '../workbench/generate.ts'
import { generateVideo, listVideos } from '../workbench/video.ts'
import { workbenchTree } from '../workbench/tree.ts'
import {
  copyShot,
  createEpisode,
  createScene,
  createShot,
  deleteEpisode,
  deleteInfo,
  deleteScene,
  deleteShot,
  moveScene,
  moveShot,
  renameEpisode,
  renameScene,
  renameShot,
  reorderEpisode,
  reorderScene,
  reorderShot,
  updateShot,
} from '../workbench/structure.ts'
  import {
    clearCurrentUse,
    deleteImage,
    deleteVideo,
    imageParams,
  setCurrentUse,
  unadoptImage,
  videoContext,
  videoEntry,
} from '../workbench/images.ts'
import { addRef, removeRef } from '../workbench/refs.ts'
import {
  addShotRefFromVersion,
  importTempRefs,
  listAdoptedShotImages,
  removeShotRef,
} from '../workbench/shot-refs.ts'
import { commitImport, previewImport } from '../workbench/import.ts'

export const workbenchApi = {
  async listEpisodes(req: { root: string }): Promise<WorkbenchEpisodeRow[]> {
    return withSession(req.root, (db) => listEpisodes(db))
  },

  async listShots(req: { root: string; episodeBizId?: string }): Promise<WorkbenchShotRow[]> {
    return withSession(req.root, (db) => listShots(db, { episodeBizId: req.episodeBizId }))
  },

  async shotDetail(req: { root: string; shotBizId: string }): Promise<WorkbenchShotDetail> {
    return withSession(req.root, (db) => shotDetail(db, req.shotBizId, req.root))
  },

  async generateImage(req: {
    root: string
    shotBizId: string
    prompt: string
    providerId?: string
    modelId?: string
    size?: string
      n?: number
      /** 显式画面比例；不传时按提示词自动识别 */
      aspectRatio?: string
      assetRefs?: WorkbenchAssetRefPick[]
      tempRefBizIds?: string[]
  }): Promise<WorkbenchGenerateResult> {
    return withSession(req.root, (db) =>
      generateImage(db, req.root, {
        shotBizId: req.shotBizId,
        prompt: req.prompt,
        providerId: req.providerId,
        modelId: req.modelId,
        size: req.size,
          n: req.n,
          aspectRatio: req.aspectRatio,
          assetRefs: req.assetRefs,
          tempRefBizIds: req.tempRefBizIds,
      }),
    )
  },

  async generateVideo(req: {
    root: string
    shotBizId: string
    inputMediaVersionBizId: string
    prompt: string
    providerId?: string
    modelId?: string
    duration?: number
    aspectRatio?: string
  }): Promise<WorkbenchGenerateResult> {
    return withSession(req.root, (db) =>
      generateVideo(db, req.root, {
        shotBizId: req.shotBizId,
        inputMediaVersionBizId: req.inputMediaVersionBizId,
        prompt: req.prompt,
        providerId: req.providerId,
        modelId: req.modelId,
        duration: req.duration,
        aspectRatio: req.aspectRatio,
      }),
    )
  },

  async listVideos(req: { root: string; shotBizId: string }): Promise<WorkbenchVideoRow[]> {
    return withSession(req.root, (db) => listVideos(db, req.shotBizId, req.root))
  },

  // ---------- 结构树 ----------

  async tree(req: { root: string; episodeBizId?: string }): Promise<WorkbenchTree> {
    return withSession(req.root, (db) => workbenchTree(db, { episodeBizId: req.episodeBizId }))
  },

  async createEpisode(req: {
    root: string
    title?: string
    episodeNumber?: number
  }): Promise<{ episodeBizId: string }> {
    return withSession(req.root, (db) => createEpisode(db, req))
  },

  async createScene(req: {
    root: string
    episodeBizId: string
    name?: string
    sceneNumber?: number
  }): Promise<{ sceneOccurrenceBizId: string }> {
    return withSession(req.root, (db) => createScene(db, req))
  },

  async createShot(req: {
    root: string
    episodeBizId: string
    sceneOccurrenceBizId: string
    shotNumber?: number
    /** 镜头时长（硬约束 1）；给了就必须 > 0，没给 = 待补时长 */
    duration?: number
  }): Promise<{ shotBizId: string; shotNumber: number }> {
    return withSession(req.root, (db) => createShot(db, req))
  },

  async renameEpisode(req: {
    root: string
    episodeBizId: string
    title: string
  }): Promise<{ updated: true }> {
    return withSession(req.root, (db) => renameEpisode(db, req))
  },

  async renameScene(req: {
    root: string
    sceneOccurrenceBizId: string
    name: string
  }): Promise<{ updated: true }> {
    return withSession(req.root, (db) => renameScene(db, req))
  },

  async renameShot(req: {
    root: string
    shotBizId: string
    shotNumber: number
  }): Promise<WorkbenchShotSaved> {
    return withSession(req.root, (db) => renameShot(db, req))
  },

  async reorderEpisode(req: {
    root: string
    episodeBizId: string
    direction: 'up' | 'down'
  }): Promise<{ updated: true }> {
    return withSession(req.root, (db) => reorderEpisode(db, req))
  },

  async reorderScene(req: {
    root: string
    sceneOccurrenceBizId: string
    direction: 'up' | 'down'
  }): Promise<{ updated: true }> {
    return withSession(req.root, (db) => reorderScene(db, req))
  },

  async reorderShot(req: {
    root: string
    shotBizId: string
    targetShotBizId?: string
    direction?: 'up' | 'down'
  }): Promise<{ updated: true }> {
    return withSession(req.root, (db) => reorderShot(db, req))
  },

  async moveShot(req: {
    root: string
    shotBizId: string
    sceneOccurrenceBizId: string
  }): Promise<{ updated: true }> {
    return withSession(req.root, (db) => moveShot(db, req))
  },

  async moveScene(req: {
    root: string
    sceneOccurrenceBizId: string
    episodeBizId: string
  }): Promise<{ updated: true }> {
    return withSession(req.root, (db) => moveScene(db, req))
  },

  async copyShot(req: { root: string; shotBizId: string }): Promise<{
    shotBizId: string
    shotNumber: number
  }> {
    return withSession(req.root, (db) => copyShot(db, req))
  },

  async deleteShot(req: { root: string; shotBizId: string }): Promise<WorkbenchDeleteInfo> {
    return withSession(req.root, (db) => deleteShot(db, req))
  },

  async deleteScene(req: {
    root: string
    sceneOccurrenceBizId: string
  }): Promise<WorkbenchDeleteInfo> {
    return withSession(req.root, (db) => deleteScene(db, req))
  },

  async deleteEpisode(req: { root: string; episodeBizId: string }): Promise<WorkbenchDeleteInfo> {
    return withSession(req.root, (db) => deleteEpisode(db, req))
  },

  async deleteInfo(req: {
    root: string
    kind: 'shot' | 'scene' | 'episode'
    bizId: string
  }): Promise<WorkbenchDeleteInfo> {
    return withSession(req.root, (db) => deleteInfo(db, req))
  },

  async updateShot(req: {
    root: string
    shotBizId: string
    fields: WorkbenchShotFields
    expectedUpdatedAt?: number
  }): Promise<WorkbenchShotSaved> {
    return withSession(req.root, (db) =>
      updateShot(db, {
        shotBizId: req.shotBizId,
        fields: req.fields,
        expectedUpdatedAt: req.expectedUpdatedAt,
      }),
    )
  },

  // ---------- 图片 / 视频入口 ----------

  async setCurrentUse(req: {
    root: string
    shotBizId: string
    versionBizId: string
  }): Promise<{ currentUseMediaVersionBizId: string | null }> {
    return withSession(req.root, (db) => setCurrentUse(db, req))
  },

  async clearCurrentUse(req: {
    root: string
    shotBizId: string
  }): Promise<{ currentUseMediaVersionBizId: null }> {
    return withSession(req.root, (db) => clearCurrentUse(db, req))
  },

  async unadoptImage(req: { root: string; versionBizId: string }): Promise<AssetVersionChange> {
    return withSession(req.root, (db) => unadoptImage(db, req))
  },

    async deleteImage(req: { root: string; versionBizId: string }): Promise<AssetVersionChange> {
      return withSession(req.root, (db) => deleteImage(db, req))
    },

    async deleteVideo(req: { root: string; versionBizId: string }): Promise<AssetVersionChange> {
      return withSession(req.root, (db) => deleteVideo(db, req))
    },

  async imageParams(req: {
    root: string
    versionBizId: string
  }): Promise<WorkbenchImageParams | null> {
    return withSession(req.root, (db) => imageParams(db, req))
  },

  async videoEntry(req: { root: string; shotBizId: string }): Promise<WorkbenchVideoEntry> {
    return withSession(req.root, (db) => videoEntry(db, req))
  },

  async videoContext(req: {
    root: string
    shotBizId: string
    imageVersionBizId: string
    assetRefs?: WorkbenchAssetRefPick[]
  }): Promise<WorkbenchVideoContext> {
    return withSession(req.root, (db) => videoContext(db, req))
  },

  // ---------- 资产引用 ----------

  async addRef(req: {
    root: string
    shotBizId: string
    kind: AssetType
    assetBizId: string
  }): Promise<{ added: true }> {
    return withSession(req.root, (db) => addRef(db, req))
  },

  async removeRef(req: {
    root: string
    shotBizId: string
    kind: AssetType
    assetBizId: string
  }): Promise<{ removed: true }> {
    return withSession(req.root, (db) => removeRef(db, req))
  },

  // ---------- 镜头参考素材（临时参考，不进入资产库） ----------

  async importTempRef(req: {
    root: string
    shotBizId: string
    files: string[]
  }): Promise<{
    imported: number
    skipped: number
    rejected: { file: string; reason: string }[]
    refs: WorkbenchShotRef[]
  }> {
    return withSession(req.root, (db) => importTempRefs(db, req.root, req))
  },

  async addShotRef(req: {
    root: string
    shotBizId: string
    sourceVersionBizId: string
  }): Promise<{ added: true; ref: WorkbenchShotRef }> {
    return withSession(req.root, (db) => {
      const ref = addShotRefFromVersion(db, req.root, req)
      return { added: true as const, ref }
    })
  },

  async removeShotRef(req: {
    root: string
    shotBizId: string
    refBizId: string
  }): Promise<{ removed: true }> {
    return withSession(req.root, (db) => removeShotRef(db, req))
  },

  async adoptedImages(req: {
    root: string
    excludeShotBizId?: string
  }): Promise<WorkbenchAdoptedImageRow[]> {
    return withSession(req.root, (db) =>
      listAdoptedShotImages(db, { excludeShotBizId: req.excludeShotBizId }))
  },

  // ---------- 导入分镜 ----------

  async previewImport(req: {
    root: string
    episodeBizId?: string
    sceneOccurrenceBizId?: string
    filePaths: string[]
  }): Promise<WorkbenchImportPreview> {
    return withSession(req.root, (db) => previewImport(db, req.root, req))
  },

  async importCommit(req: {
    root: string
    batchId: string
    mode?: 'skip' | 'overwrite'
  }): Promise<WorkbenchImportReport> {
    return withSession(req.root, (db) => commitImport(db, req.root, req))
  },
}
