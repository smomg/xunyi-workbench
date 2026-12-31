/**
 * mediaLibraryApi —— UI-11 素材库的应用层入口。
 *
 * 只做参数拼装；跨项目只读聚合、引用查询、文件级操作都在
 * `media-library/index.ts`（领域层）。文件选择框与 shell.openPath 由 Main 层注入。
 */

import type {
  MediaLibraryBatchTrashResult,
  MediaLibraryDetail,
  MediaLibraryExportGroup,
  MediaLibraryExportResult,
  MediaLibraryImportCheckResult,
  MediaLibraryImportResult,
  MediaLibraryListResult,
  MediaLibraryLocateResult,
  MediaLibraryMutationResult,
  MediaLibraryQuery,
  MediaLibraryRef,
  MediaLibraryStats,
} from '../../shared/ipc-contract.ts'
import {
  checkImportFiles,
  exportMediaFiles,
  exportMediaFilesBatch,
  hideMedia,
  importMediaFiles,
  listMediaLibrary,
  locateMedia,
  mediaLibraryDetail,
  mediaLibraryReferences,
  purgeMedia,
  relinkMedia,
  renameMedia,
  restoreMedia,
  statsMediaLibrary,
  trashMedia,
  trashMediaBatch,
  type PathOpenerFn,
} from '../media-library/index.ts'

export const mediaLibraryApi = {
  async list(req: MediaLibraryQuery): Promise<MediaLibraryListResult> {
    return listMediaLibrary(req ?? {})
  },

  async stats(req: MediaLibraryQuery): Promise<MediaLibraryStats> {
    return statsMediaLibrary(req ?? {})
  },

  async detail(req: { projectPath: string; fileBizId: string }): Promise<MediaLibraryDetail> {
    return mediaLibraryDetail(req.projectPath, req.fileBizId)
  },

  async references(req: { projectPath: string; fileBizId: string }): Promise<MediaLibraryRef[]> {
    return mediaLibraryReferences(req.projectPath, req.fileBizId)
  },

  /** files 由 Main 层弹框后传入（测试可直接给路径） */
  async importFiles(req: {
    projectPath: string
    files: string[]
  }): Promise<MediaLibraryImportResult> {
    return importMediaFiles({ projectPath: req.projectPath, files: req.files })
  },

  async hide(req: { projectPath: string; fileBizId: string }): Promise<MediaLibraryMutationResult> {
    return hideMedia(req.projectPath, req.fileBizId)
  },

  async restore(req: { projectPath: string; fileBizId: string }): Promise<MediaLibraryMutationResult> {
    return restoreMedia(req.projectPath, req.fileBizId)
  },

  async trash(req: { projectPath: string; fileBizId: string }): Promise<MediaLibraryMutationResult> {
    return trashMedia(req.projectPath, req.fileBizId)
  },

  async purge(req: { projectPath: string; fileBizId: string }): Promise<MediaLibraryMutationResult> {
    return purgeMedia(req.projectPath, req.fileBizId)
  },

  async locate(
    req: { projectPath: string; fileBizId: string },
    opener: PathOpenerFn | null = null,
  ): Promise<MediaLibraryLocateResult> {
    return locateMedia(req.projectPath, req.fileBizId, opener)
  },

  async relink(req: {
    projectPath: string
    fileBizId: string
    newPath: string
  }): Promise<MediaLibraryMutationResult> {
    return relinkMedia(req.projectPath, req.fileBizId, req.newPath)
  },

  /** 重命名显示名称：只改 display_name，不碰物理文件 / ID / 引用 */
  async rename(req: {
    projectPath: string
    fileBizId: string
    displayName: string
  }): Promise<MediaLibraryMutationResult> {
    return renameMedia(req.projectPath, req.fileBizId, req.displayName)
  },

  /** 导入预览：只检查，不复制、不写库 */
  async importCheck(req: {
    projectPath: string
    files: string[]
  }): Promise<MediaLibraryImportCheckResult> {
    return checkImportFiles({ projectPath: req.projectPath, files: req.files })
  },

  /** 导出素材到目标文件夹（同名自动加序号，不覆盖原文件） */
  async exportFiles(req: {
    projectPath: string
    fileBizIds: string[]
    targetDir: string
  }): Promise<MediaLibraryExportResult> {
    return exportMediaFiles(req)
  },

  /** 批量导出（U11-01）：跨项目分组，一次目标文件夹 */
  async exportBatch(req: {
    groups: MediaLibraryExportGroup[]
    targetDir: string
  }): Promise<MediaLibraryExportResult> {
    return exportMediaFilesBatch(req)
  },

  /** 批量逻辑删除（U11-01）：逐条引用检查，有引用的拒绝并返回明细 */
  async trashBatch(req: {
    items: { projectPath: string; fileBizId: string }[]
  }): Promise<MediaLibraryBatchTrashResult> {
    return trashMediaBatch(req.items)
  },
}
