/**
 * docQueryApi —— 资料中心只读查询的应用层入口。
 *
 * 只做「会话 + 领域函数」的拼装。Renderer 只看 DocListRow / DocDetailResult，
 * 不接触 SQL，也不接触旧流水线（剧本 / 镜头 / 抽卡…）模块。
 */

import type {
  DocCategory,
  DocDetailResult,
  DocListRow,
  DocRelatedPrompt,
  DocRelatedPromptCategory,
  DocUiListReq,
  DocUiListResult,
  DocVersionRow,
} from '@shared/ipc-contract'
import { withSession } from './session.ts'
import { docDetail, listCenter, listDocs, relatedPrompts } from '../doc-query/index.ts'
import { listVersions } from '../doc-version/index.ts'
import mainI18n from '../i18n.ts'

/** 版本来查看只支持真实资料分类 */
function versionCategory(category: DocCategory): Exclude<DocCategory, 'import'> {
  if (category === 'import') throw new Error(mainI18n.t('mainApi.docQuery.importHasNoVersions'))
  return category
}

export const docQueryApi = {
  async list(req: {
    root: string
    category: DocCategory
    keyword?: string
  }): Promise<{ rows: DocListRow[] }> {
    return withSession(req.root, (db) => ({
      rows: listDocs(db, { category: req.category, keyword: req.keyword }),
    }))
  },

  /** UI-05：五类资料 + 全部（数量来自真实数据库统计） */
  async center(req: DocUiListReq): Promise<DocUiListResult> {
    return withSession(req.root, (db) => listCenter(db, req))
  },

  /** UI-05 §13.3：版本历史（新→旧） */
  async versions(req: {
    root: string
    category: DocCategory
    bizId: string
  }): Promise<DocVersionRow[]> {
    const category = versionCategory(req.category)
    const bizId = (req.bizId ?? '').trim()
    if (!bizId) throw new Error(mainI18n.t('mainApi.docQuery.missingDocId'))
    return withSession(req.root, (db) => listVersions(db, { category, objectBizId: bizId }))
  },

  async detail(req: {
    root: string
    category: DocCategory
    id: string
  }): Promise<DocDetailResult> {
    return withSession(req.root, (db) =>
      docDetail(db, { category: req.category, id: req.id }),
    )
  },

  /** UI-05 详情：角色 / 场景 / 道具的相关提示词（只读，按 id 升序） */
  async relatedPrompts(req: {
    root: string
    category: DocRelatedPromptCategory
    bizId: string
  }): Promise<DocRelatedPrompt[]> {
    return withSession(req.root, (db) =>
      relatedPrompts(db, { category: req.category, bizId: req.bizId }),
    )
  },
}
