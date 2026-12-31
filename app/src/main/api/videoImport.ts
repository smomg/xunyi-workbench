/**
 * videoImportApi —— UI-09「外部视频导入」的应用层入口（功能设计 9.6）。
 *
 * 只做「会话 + 领域函数」的拼装；规则在 `project/video-import.ts`。
 * 文件选择框由 Main 层注入到 handlers，这里只接收文件绝对路径。
 */

import type { ImportedVideoRow, VideoImportResult } from '@shared/ipc-contract'
import { withSession } from './session.ts'
import {
  importVideos,
  listImportedVideos,
} from '../project/video-import.ts'

export const videoImportApi = {
  /** files 由 Main 层弹框后传入（测试可直接给路径） */
  async import(req: {
    root: string
    episodeBizId: string
    shotBizId: string
    files: string[]
    adoptDirectly?: boolean
  }): Promise<VideoImportResult> {
    return withSession(req.root, (db) =>
      importVideos(db, req.root, {
        episodeBizId: req.episodeBizId,
        shotBizId: req.shotBizId,
        files: req.files,
        adoptDirectly: req.adoptDirectly,
      }),
    )
  },

  /** 这一镜外部导入的视频（9.6；不含逻辑删除，按导入顺序） */
  async list(req: { root: string; shotBizId: string }): Promise<ImportedVideoRow[]> {
    return withSession(req.root, (db) => listImportedVideos(db, req.shotBizId))
  },
}
