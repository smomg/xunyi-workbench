/**
 * guideApi —— 资料中心「整理创作资料」的后端两件事（不碰 electron）：
 *
 *   1 saveTemplate：把 E14-A 的 md/json 模板或 12 表 Excel 模板写到 main 已选好的路径；
 *   2 projectAppendix：现有资料的 object_type / object_id / object_name / status 清单，
 *     供增量整理指令附在末尾（E14-A 5.5 / 13.3）。
 *
 * 保存对话框由 handlers.ts（main 注入的 setSaveFilePicker）决定路径，api 层只写文件。
 */

import { writeFileSync } from 'node:fs'
import type { GuideTemplateKind } from '@shared/ipc-contract'
import { formatProjectAppendix, type GuideIndexEntry } from '../../shared/ai-instructions.ts'
import { jsonTemplate, markdownTemplate } from '../../shared/doc-templates.ts'
import {
  buildGuidePackageEntries,
  guidePackageContents,
  type GuidePackageFileInfo,
} from '../../shared/guide-package.ts'
import mainI18n from '../i18n.ts'
import { buildExcelTemplate } from '../doc-import/excelExport.ts'
import { projectAppendixEntries } from '../doc-query/appendix.ts'
import { buildZip } from '../util/zip.ts'
import { withSession } from './session.ts'

export const guideApi = {
  packageLanguage(): 'zh-CN' | 'en-US' {
    return mainI18n.language === 'en-US' ? 'en-US' : 'zh-CN'
  },
  /** 写模板文件；xlsx 复用资料导入的 12 表模板 */
  async saveTemplate(req: {
    root: string
    kind: GuideTemplateKind
    filePath: string
  }): Promise<{ path: string }> {
    if (req.kind === 'xlsx') writeFileSync(req.filePath, buildExcelTemplate())
    else writeFileSync(req.filePath, req.kind === 'json' ? jsonTemplate() : markdownTemplate(), 'utf8')
    return { path: req.filePath }
  },

  /** E14-A 5.5：现有资料的 ID 索引（结构化条目 + 可直接附在指令后的文本） */
  async projectAppendix(req: { root: string }): Promise<{ entries: GuideIndexEntry[]; text: string }> {
    return withSession(req.root, (db) => {
      const entries = projectAppendixEntries(db)
      return { entries, text: formatProjectAppendix(entries) }
    })
  },

  /** 规范包：组装 4 个条目并用 zip.ts 打包写盘（保存框在 handlers） */
  async savePackage(req: { root: string; filePath: string }): Promise<{ path: string }> {
    writeFileSync(req.filePath, buildZip(buildGuidePackageEntries(guideApi.packageLanguage())))
    return { path: req.filePath }
  },

  /** 规范包的文件名与大致字数（内存组装，不读盘） */
  async packageContents(): Promise<GuidePackageFileInfo[]> {
    return guidePackageContents(guideApi.packageLanguage())
  },
}
