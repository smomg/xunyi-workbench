/**
 * docImportApi —— 资料导入（Markdown / TXT / JSON / CSV / Excel）的应用层入口。
 *
 * 流程：选文件 →（复制原始文件 → 逐文件解析）→ 合并 → 校验/预览 → 用户确认 → 提交。
 * 文件读取与复制在 Main 进程；Renderer 只传路径（Renderer 不碰 fs）。
 *
 * 原始文件一律复制到 `<root>/imports/source-files/<batch>-<原名>`：
 * 解析失败也保留原文件，绝不因导入删除用户文件（UI-05 §2.2 / §15）。
 * 一个批次可含多个文件；某个文件失败不影响其他文件的有效结果。
 */

import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type {
  DocImportChoice,
  DocImportFileRow,
  DocImportIssueRow,
  DocImportPackageDetail,
  DocImportPackageRow,
  DocImportPreviewItem,
  DocImportPreviewResult,
  DocImportReport,
} from '@shared/ipc-contract'
import { withSession } from './session.ts'
import { parseJson } from '../doc-import/json.ts'
import { parseMarkdown } from '../doc-import/markdown.ts'
import { parseExcel } from '../doc-import/excel.ts'
import { buildExcelTemplate, exportDocExcel } from '../doc-import/excelExport.ts'
import type {
  DocObjectType,
  ExchangeDoc,
  ExchangeObject,
  ImportFileDraft,
  ImportIssueDraft,
} from '../doc-import/types.ts'
import { OBJECT_ORDER, mapKey, objectsOf } from '../doc-import/types.ts'
import { buildPreview, type PreviewInternalResult } from '../doc-import/preview.ts'
import { commitPreview, listPackages } from '../doc-import/commit.ts'
import { packageDetail } from '../doc-import/packages.ts'
import { resolveImportMode } from '../doc-import/import-mode.ts'
import { collectClearTargets, parseClearScope, type ClearTarget } from '../doc-import/clear.ts'
import type { ClearScope } from '../doc-import/types.ts'
import {
  collapseDuplicateObjects,
  createDoc as emptyExchangeDoc,
  mergeObjectInto,
} from '../doc-import/normalize.ts'
import { sha256Buffer, sha256Text } from '../project/hash.ts'
import { docImportMaxBytes } from '../settings/app-settings.ts'
import mainI18n from '../i18n.ts'
import { formatDocImportMaxBytes } from '../../shared/doc-import-limits.ts'

/** UI-05 §8.4 支持的文件格式（.xls 由 SheetJS 读旧版二进制） */
const TEXT_EXT = new Set(['.md', '.markdown'])
const JSON_EXT = new Set(['.json'])
const EXCEL_EXT = new Set(['.xlsx', '.xls', '.csv'])

const SUPPORTED_EXT = [...TEXT_EXT, ...JSON_EXT, ...EXCEL_EXT, '.txt']

export class DocImportError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'DocImportError'
    this.code = code
  }
}

/** 批次 ID：原始文件命名与 doc_import_package.biz_id 共用 */
function newBatchId(): string {
  return `PKG_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

function formatOf(ext: string): string {
  return ext.replace(/^\./, '').toLowerCase()
}

function ensureTextExt(ext: string): void {
  if (ext === '.xlsm') {
    throw new DocImportError('excelUnsupported', mainI18n.t('mainDocImportApi.xlsmUnsupported'))
  }
  if (!SUPPORTED_EXT.includes(ext)) {
    throw new DocImportError(
      'badFormat',
      mainI18n.t('mainDocImportApi.unsupportedFormat', {
        ext: ext || mainI18n.t('mainDocImportApi.noExtension'),
      }),
    )
  }
}

/**
 * 读文件 + 按扩展名选解析器；返回已带 meta 的交换文档。
 *
 * 单文件上限**来自系统设置**（A-19）：调用方把同一次导入生效的值传进来，
 * 避免解析中途设置变化导致同批次两个文件不同口径。
 */
export function readAndParse(filePath: string, maxBytes: number = docImportMaxBytes()): ExchangeDoc {
  const ext = extname(filePath).toLowerCase()
  ensureTextExt(ext)
  const buf = readFileSync(filePath)
  if (buf.byteLength > maxBytes) {
    throw new DocImportError('tooLarge', mainI18n.t('mainDocImportApi.tooLarge', {
      max: formatDocImportMaxBytes(maxBytes),
    }))
  }
  let doc: ExchangeDoc
  if (JSON_EXT.has(ext)) doc = parseJson(buf.toString('utf8'))
  else if (EXCEL_EXT.has(ext)) doc = parseExcel(buf)
  else doc = parseMarkdown(buf.toString('utf8'))
  doc.meta.fileName = basename(filePath)
  doc.meta.fileHash = EXCEL_EXT.has(ext) ? sha256Buffer(buf) : sha256Text(buf.toString('utf8'))
  return doc
}

/** 原始文件复制；失败返回 null（不影响解析，但会在问题列表里留 error） */
function copyOriginal(
  root: string,
  batchId: string,
  filePath: string,
): { relPath: string; size: number } | null {
  try {
    const original = basename(filePath)
    const safe = original.replace(/[\\/:*?"<>|]/g, '_')
    const relPath = `imports/source-files/${batchId}-${safe}`
    const dir = join(root, 'imports', 'source-files')
    mkdirSync(dir, { recursive: true })
    const dest = join(root, ...relPath.split('/'))
    copyFileSync(filePath, dest)
    return { relPath, size: statSync(dest).size }
  } catch {
    return null
  }
}

/** 统计一份交换文档里的对象条数（文件列表「解析条数」） */
function countObjects(doc: ExchangeDoc): number {
  let n = 0
  for (const type of OBJECT_ORDER) n += objectsOf(doc, type).length
  return n
}

/**
 * 多文件合并（TC-507 / TC-618 / TC-619）：
 *   - 同一文件里同 ID 重复：同内容去重、不同内容记内部冲突（collapseDuplicateObjects）；
 *   - 跨文件同 ID：后出现的对象补前者缺失字段（多文件增量更新），
 *     两边对同一字段都有值且不同 → 记内部冲突，不自动择一；
 *   - 解析问题带上来源文件名，检查结果页才能定位。
 */
function mergeDocs(docs: ExchangeDoc[], fileNames: string[]): {
  doc: ExchangeDoc
  objectFiles: Map<string, string>
  conflicts: Map<string, string[]>
} {
  const objectFiles = new Map<string, string>()
  const conflicts = new Map<string, string[]>()
  const label = fileNames.length === 1 ? fileNames[0] : fileNames.join('、')

  const addConflicts = (source: Map<string, string[]>, fileName: string): void => {
    for (const [key, reasons] of source) {
      const list = conflicts.get(key) ?? []
      for (const reason of reasons) {
        const msg = fileName ? `[${fileName}] ${reason}` : reason
        if (!list.includes(msg)) list.push(msg)
      }
      conflicts.set(key, list)
    }
  }
  const stamp = <T extends { fileName?: string }>(items: T[], fileName: string): T[] =>
    items.map((i) => ({ ...i, fileName: i.fileName ?? fileName }))

  if (docs.length === 0) {
    const doc = emptyExchangeDoc({ format: 'json' })
    doc.meta.fileName = label
    return { doc, objectFiles, conflicts }
  }
  if (docs.length === 1) {
    const doc = docs[0]
    doc.meta.fileName = label
    for (const type of OBJECT_ORDER) {
      for (const obj of objectsOf(doc, type)) objectFiles.set(mapKey(type, obj.id), doc.meta.fileName ?? '')
    }
    for (const warning of doc.warnings) warning.fileName = warning.fileName ?? doc.meta.fileName ?? ''
    addConflicts(collapseDuplicateObjects(doc), '')
    return { doc, objectFiles, conflicts }
  }

  const base = emptyExchangeDoc({ format: docs[0].meta.format })
  base.meta.fileName = label
  base.meta.fileHash = sha256Text(docs.map((d) => d.meta.fileHash ?? '').join('|'))
  base.meta.operation = docs[0].meta.operation
  const byType = new Map<DocObjectType, Map<string, ExchangeObject>>()
  for (const type of OBJECT_ORDER) byType.set(type, new Map())

  for (const doc of docs) {
    const fileName = doc.meta.fileName ?? ''
    addConflicts(collapseDuplicateObjects(doc), fileName)
    if (doc.project) {
      if (!base.project) base.project = doc.project
      else mergeObjectInto(base.project, doc.project, conflicts)
    }
    for (const type of OBJECT_ORDER) {
      if (type === 'Project') continue
      const bucket = byType.get(type)!
      for (const obj of objectsOf(doc, type)) {
        if (!objectFiles.has(mapKey(type, obj.id))) objectFiles.set(mapKey(type, obj.id), fileName)
        const existing = bucket.get(obj.id)
        if (!existing) bucket.set(obj.id, obj)
        else mergeObjectInto(existing, obj, conflicts)
      }
    }
    base.warnings.push(...stamp(doc.warnings, fileName))
    base.errors.push(...stamp(doc.errors, fileName))
  }

  base.episodes = [...byType.get('Episode')!.values()]
  base.scripts = [...byType.get('Script')!.values()]
  base.scenes = [...byType.get('Scene')!.values()]
  base.sceneOccurrences = [...byType.get('SceneOccurrence')!.values()]
  base.characters = [...byType.get('Character')!.values()]
  base.props = [...byType.get('Prop')!.values()]
  base.shots = [...byType.get('Shot')!.values()]
  base.prompts = [...byType.get('Prompt')!.values()]
  base.relationships = [...byType.get('Relationship')!.values()]
  base.issues = [...byType.get('Issue')!.values()]
  return { doc: base, objectFiles, conflicts }
}

function toContractIssues(result: PreviewInternalResult): DocImportIssueRow[] {
  return result.issues.map((i) => ({
    id: i.id,
    fileName: i.fileName ?? '',
    category: i.category ?? '',
    objectBizId: i.objectBizId ?? '',
    level: i.level,
    fieldPath: i.fieldPath ?? '',
    message: i.message,
  }))
}

function toContractFiles(root: string, files: ImportFileDraft[]): DocImportFileRow[] {
  return files.map((f) => ({
    fileName: f.fileName,
    format: f.format,
    size: Number(f.size) || 0,
    status: f.status,
    storedRelPath: f.storedRelPath,
    absPath: f.storedRelPath ? join(root, ...f.storedRelPath.split('/')) : null,
    objectCount: Number(f.objectCount) || 0,
    ...(f.message ? { message: f.message } : {}),
  }))
}

/** 检查结果页按资料类型展示条目数（UI-05 §9.2）；数字直接来自本次解析 items。 */
function countByType(items: DocImportPreviewItem[]): DocImportPreviewResult['byType'] {
  const out: DocImportPreviewResult['byType'] = {}
  for (const item of items) out[item.objectType] = (out[item.objectType] ?? 0) + 1
  return out
}

export const docImportApi = {
  /**
   * 多文件预览（UI-05 第一 ~ 三阶段的后端）：
   * 复制原文件 → 逐文件解析 → 合并校验 → 写预览记录。
   */
  async previewFiles(req: { root: string; filePaths: string[] }): Promise<DocImportPreviewResult> {
    const paths = [...new Set((req.filePaths ?? []).map((p) => String(p ?? '').trim()))].filter(Boolean)
    if (paths.length === 0) throw new DocImportError('noFiles', mainI18n.t('mainDocImportApi.noFiles'))
    return withSession(req.root, (db) => {
      const batchId = newBatchId()
      // A-19：本批次用同一个生效上限（读系统设置；读不到按共享默认值）
      const maxBytes = docImportMaxBytes()
      const drafts: ImportFileDraft[] = []
      const issues: ImportIssueDraft[] = []
      const docs: ExchangeDoc[] = []

      for (const filePath of paths) {
        const fileName = basename(filePath)
        const ext = extname(filePath).toLowerCase()
        const format = formatOf(ext)
        // 先复制原文件：解析失败也必须保留（UI-05 §2.2 / §9.3）
        const stored = copyOriginal(req.root, batchId, filePath)
        if (!stored) {
          issues.push({
            fileName,
            level: 'error',
            fieldPath: 'file',
            message: mainI18n.t('mainDocImportApi.originalCopyFailed'),
          })
        }
        if (!SUPPORTED_EXT.includes(ext)) {
          drafts.push({
            fileName,
            format,
            size: 0,
            status: 'failed',
            storedRelPath: stored?.relPath ?? null,
            objectCount: 0,
            message: mainI18n.t('mainDocImportApi.unsupportedFormatShort'),
          })
          continue
        }
        try {
          const doc = readAndParse(filePath, maxBytes)
          drafts.push({
            fileName,
            format,
            size: stored?.size ?? 0,
            status: 'parsed',
            storedRelPath: stored?.relPath ?? null,
            objectCount: countObjects(doc),
          })
          docs.push(doc)
        } catch (err) {
          drafts.push({
            fileName,
            format,
            size: stored?.size ?? 0,
            status: 'failed',
            storedRelPath: stored?.relPath ?? null,
            objectCount: 0,
            message: (err as Error).message,
          })
        }
      }

      const { doc, objectFiles, conflicts } = mergeDocs(docs, drafts.map((d) => d.fileName))
      // E-34：operation: clear 是独立操作，不走 full/incremental 判定。
      // E-20：其他情况 operation 来自 Markdown YAML Front Matter；
      // 无声明 = incremental；非法值 / 多文件声明冲突 → 直接报错，不猜、不回退默认。
      const operations = docs
        .map((d) => String(d.meta.operation ?? '').trim().toLowerCase())
        .filter(Boolean)
      const hasClear = operations.includes('clear')
      let mode: { ok: true; mode: 'full' | 'incremental' } | { ok: false; reason: string }
      let clearScope: ClearScope | null = null
      let clearTargets: ClearTarget[] | null = null

      if (hasClear) {
        if (docs.length > 1) {
          throw new DocImportError('badClearScope', mainI18n.t('mainDocImportApi.clearScopeSingle'))
        }
        if (operations.some((o) => o !== 'clear')) {
          throw new DocImportError('badClearScope', mainI18n.t('mainDocImportApi.clearScopeMixed'))
        }
        const parsed = parseClearScope(doc.meta)
        if (!parsed.ok) throw new DocImportError('badClearScope', parsed.reason)
        const collected = collectClearTargets(db, parsed.scope)
        if (!collected.ok) throw new DocImportError('badClearScope', collected.reason)
        clearScope = parsed.scope
        clearTargets = collected.targets
        // 清空没有"增量/全量"语义；列仍要满足 NOT NULL，固定写 incremental，
        // 真正的操作类型在 doc_import_package.operation = 'clear'
        mode = { ok: true, mode: 'incremental' }
      } else {
        mode = resolveImportMode(
          docs.map((d) => ({ fileName: d.meta.fileName ?? d.meta.format, operation: d.meta.operation })),
        )
        if (!mode.ok) throw new DocImportError('badImportMode', mode.reason)
      }
      const result = buildPreview(db, doc, mode.mode, {
        files: drafts,
        issues,
        objectFiles,
        bizId: batchId,
        conflicts,
        ...(clearScope ? { clearScope } : {}),
        ...(clearTargets ? { clearTargets } : {}),
      })
      return {
        packageId: result.packageId,
        operation: hasClear ? 'clear' : 'import',
        importMode: mode.mode,
        items: result.items,
        summary: result.summary,
        byType: countByType(result.items),
        files: toContractFiles(req.root, result.files),
        issues: toContractIssues(result),
      }
    })
  },

  /** 单文件预览（兼容旧调用）：内部走 previewFiles */
  async preview(req: { root: string; filePath: string }): Promise<DocImportPreviewResult> {
    return docImportApi.previewFiles({ root: req.root, filePaths: [req.filePath] })
  },

  /** 提交：按对象分事务单元写入，失败单元回滚、其他照常；支持 apply/keep/skip/asNew */
  async commit(req: {
    root: string
    packageId: number
    choices?: DocImportChoice[]
  }): Promise<DocImportReport> {
    return withSession(req.root, (db) =>
      commitPreview(db, req.packageId, { choices: req.choices }),
    )
  },

  /** 导入记录列表（新→旧） */
  async packages(req: { root: string }): Promise<DocImportPackageRow[]> {
    return withSession(req.root, (db) => listPackages(db))
  },

  /** 导入记录详情：原始文件 / 摘要 / 问题 / 关联资料 */
  async packageDetail(req: { root: string; packageId: number }): Promise<DocImportPackageDetail> {
    return withSession(req.root, (db) => packageDetail(db, { root: req.root, packageId: req.packageId }))
  },

  /**
   * 导出 Excel。保存路径由 main 层弹框决定后传入；这里只生成并写文件。
   * mode=template 空模板；mode=data 当前 doc_* 资料快照。
   */
  async exportExcel(req: {
    root: string
    mode: 'template' | 'data'
    filePath: string
  }): Promise<{ path: string }> {
    const buffer = req.mode === 'data'
      ? withSession(req.root, (db) => exportDocExcel(db))
      : buildExcelTemplate()
    writeFileSync(req.filePath, buffer)
    return { path: req.filePath }
  },
}
