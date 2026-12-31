/**
 * docEditApi —— 资料中心写操作的应用层入口。
 *
 * 只做「会话 + 领域函数」的拼装：领域规则（ID 分配 / 引用校验 / 冲突保护）全在
 * `main/doc-edit/`，这里不写业务。
 */

import type {
  DocCategory,
  DocCreateResult,
  DocDeleteResult,
  DocUpdateResult,
} from '@shared/ipc-contract'
import { withSession } from './session.ts'
import { createDoc, deleteDoc, updateDoc } from '../doc-edit/index.ts'

export const docEditApi = {
  /** 新增：正式 ID 由领域层分配，返回它好让界面选中新行 */
  async create(req: {
    root: string
    category: DocCategory
    fields: Record<string, string>
  }): Promise<DocCreateResult> {
    return withSession(req.root, (db) =>
      createDoc(db, { category: req.category, fields: req.fields }),
    )
  },

  /** 编辑：只改传了的字段；带 expectedUpdatedAt 时先比版本（不等 → editConflict） */
  async update(req: {
    root: string
    category: DocCategory
    bizId: string
    fields: Record<string, string>
    expectedUpdatedAt?: number
  }): Promise<DocUpdateResult> {
    return withSession(req.root, (db) =>
      updateDoc(db, {
        category: req.category,
        bizId: req.bizId,
        fields: req.fields,
        expectedUpdatedAt: req.expectedUpdatedAt,
      }),
    )
  },

  /** 删除：仍被引用时抛 referenced（带引用计数），不删图片 / 视频 / 历史任务 */
  async remove(req: {
    root: string
    category: DocCategory
    bizId: string
  }): Promise<DocDeleteResult> {
    return withSession(req.root, (db) =>
      deleteDoc(db, { category: req.category, bizId: req.bizId }),
    )
  },
}
