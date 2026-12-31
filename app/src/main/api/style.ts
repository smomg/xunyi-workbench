/**
 * styleApi —— 项目画面定调（全项目一套，资产图提示词共用）。
 */

import type { ProjectStyle } from '@shared/ipc-contract'
import { getProjectStyle, saveProjectStyle } from '../project/style.ts'
import { withSession } from './session.ts'

export const styleApi = {
  /** 读定调；缺字段给默认值 */
  async get(req: { root: string }): Promise<ProjectStyle> {
    return withSession(req.root, (db) => getProjectStyle(db))
  },

  /** 写定调（事务化 + change_log） */
  async save(req: { root: string; style: ProjectStyle }): Promise<ProjectStyle> {
    return withSession(req.root, (db) => saveProjectStyle(db, req.style))
  },
}
