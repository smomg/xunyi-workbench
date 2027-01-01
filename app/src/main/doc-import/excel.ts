/**
 * Excel 解析器 —— 12 张工作表 → ExchangeDoc。
 *
 * 规则（《01-资料模型与导入设计》§6 / E14-A）：
 *   - 第一行是表头，按**列名**取字段，列顺序随意；表名大小写不敏感；
 *   - 缺表 = 本次未提供；空表 = 提供了但 0 条；
 *   - 只读单元格 `.v`（缓存值），**不执行公式**；公式无缓存值时跳过该格并 warning；
 *   - 不读外部链接，不读宏（.xlsm 在 api 层按扩展名拒绝）；
 *   - ID 列按文本处理（数字 ID → 字符串），避免科学计数法；
 *   - 字符串 JSON 字段先 JSON.parse，失败按普通字符串；
 *   - 超过 32767 字符的单元格只 warning，不截断；
 *   - 未知列 warning，但不丢弃对象。
 *
 * 业务校验仍走 validate，本文件只做"形状归一"。
 */

import * as XLSX from 'xlsx'
import type { CellObject, Range, WorkSheet } from 'xlsx'
import type { DocObjectType, ExchangeDoc, ParseIssue } from './types.ts'
import {
  DOC_FIELDS,
  canonicalId,
  createDoc,
  markProvided,
  normalizeFieldNameFor,
  normalizeObject,
  normalizeRelationRecord,
  pushObject,
  toSnake,
} from './normalize.ts'
import { dedupeIssues, dedupeRelationships } from './json.ts'
import mainI18n from '../i18n.ts'

/** Excel 单元格文本上限（Excel 规范） */
const CELL_TEXT_LIMIT = 32767

interface SheetSpec {
  type: DocObjectType
  /** doc.provided 的键（与 JSON/Markdown 解析器一致） */
  provided: string
  /** 可接受的工作表名（大小写/空格/下划线不敏感） */
  names: readonly string[]
}

const SHEET_SPECS: readonly SheetSpec[] = [
  { type: 'Project', provided: 'project', names: ['Project', 'Projects', '项目'] },
  { type: 'Episode', provided: 'episodes', names: ['Episodes', 'Episode', '分集'] },
  { type: 'Script', provided: 'scripts', names: ['Scripts', 'Script', '剧本'] },
  { type: 'Character', provided: 'characters', names: ['Characters', 'Character', '角色'] },
  { type: 'Scene', provided: 'scenes', names: ['Scenes', 'Scene', '场景'] },
  { type: 'Prop', provided: 'props', names: ['Props', 'Prop', '道具'] },
  {
    type: 'SceneOccurrence',
    provided: 'scene_occurrences',
    names: ['SceneOccurrences', 'SceneOccurrence', 'Occurrences', 'Occurrence', '场次'],
  },
  { type: 'Shot', provided: 'shots', names: ['Shots', 'Shot', '分镜'] },
  { type: 'Prompt', provided: 'prompts', names: ['Prompts', 'Prompt', '提示词'] },
  {
    type: 'Relationship',
    provided: 'relationships',
    names: ['Relationships', 'Relationship', '关系'],
  },
  { type: 'Issue', provided: 'issues', names: ['Issues', 'Issue', '待确认'] },
]

const USAGE_SHEET = '使用说明'

function normSheetName(raw: string): string {
  return raw.trim().toLowerCase().replace(/[\s_-]+/g, '')
}

const SHEET_BY_NAME = new Map<string, SheetSpec>()
for (const spec of SHEET_SPECS) {
  for (const name of spec.names) SHEET_BY_NAME.set(normSheetName(name), spec)
}

/** 字符串 JSON 字段：能 JSON.parse 就用解析结果，失败保留原字符串 */
const JSON_TEXT_FIELDS = new Set([
  'aliases',
  'fixed_elements',
  'characters',
  'props',
  'script_reference',
  'source_script_reference',
])

/** 识别"对象 ID 列"（类型专属 ID 列也算） */
const ID_COLUMNS = new Set([
  'id', 'biz_id', 'temp_id', 'code',
  'project_id', 'episode_id', 'script_id', 'scene_id', 'scene_occurrence_id',
  'character_id', 'prop_id', 'shot_id', 'prompt_id', 'relationship_id',
  'relation_id', 'issue_id',
])

function isKnownColumn(type: DocObjectType, key: string): boolean {
  return ID_COLUMNS.has(key) || DOC_FIELDS[type].includes(key)
}

/** 表头单元格只取缓存值（表头里出现公式本身就是异常，但不用公式） */
function headerText(cell: CellObject | undefined): string {
  if (!cell || cell.v === undefined || cell.v === null) return ''
  return String(cell.v).trim()
}

/** 读一个数据格：只取 `.v`，公式不执行 */
function readCell(
  ws: WorkSheet,
  addr: string,
  sheet: string,
  warnings: ParseIssue[],
): unknown {
  const cell = ws[addr] as CellObject | undefined
  if (!cell) return undefined
  const hasFormula = typeof cell.f === 'string' && cell.f !== ''
  if (hasFormula) {
    const noCache = cell.v === undefined || cell.v === null ||
      (typeof cell.v === 'string' && cell.v.trim() === '')
    if (noCache) {
      warnings.push({
        message: mainI18n.t('mainDocs.excel.formulaNoCache', { sheet, addr }),
        fieldPath: addr,
      })
      return undefined
    }
    warnings.push({
      message: mainI18n.t('mainDocs.excel.formulaCached', { sheet, addr }),
      fieldPath: addr,
    })
  }
  return cell.v
}

/** 单元格值 → 字段值；ID 列一律转文本 */
function asFieldValue(
  key: string,
  raw: unknown,
  sheet: string,
  addr: string,
  warnings: ParseIssue[],
): unknown {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === 'string') {
    if (raw.length > CELL_TEXT_LIMIT) {
      warnings.push({
        message: mainI18n.t('mainDocs.excel.cellTooLong', {
          sheet,
          addr,
          length: raw.length,
          limit: CELL_TEXT_LIMIT,
        }),
        fieldPath: addr,
      })
    }
    return raw.trim() === '' ? undefined : raw
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') {
    return ID_COLUMNS.has(key) ? String(raw) : raw
  }
  // 日期等对象值：取可读文本，避免把内部结构塞进字段
  return String(raw)
}

function parseJsonText(raw: unknown): unknown {
  if (typeof raw !== 'string') return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

/** 解析一张对象表；返回本次生成的对象数（供调试） */
function parseSheet(
  doc: ExchangeDoc,
  spec: SheetSpec,
  ws: WorkSheet,
  sheetName: string,
): number {
  const ref = ws['!ref']
  if (!ref) return 0
  const range: Range = XLSX.utils.decode_range(ref)
  const warnings = doc.warnings

  const columns: { c: number; key: string }[] = []
  const warnedColumns = new Set<string>()
  for (let c = range.s.c; c <= range.e.c; c++) {
    const addr = XLSX.utils.encode_cell({ r: range.s.r, c })
    const header = headerText(ws[addr] as CellObject | undefined)
    if (!header) continue
    // 列名先归一到 snake_case（保留 episode_id 这类"可能是本表 ID"的原名），
    // 字段别名交给 normalizeObject，避免把 Episode 的 episode_id 误当引用。
    const key = toSnake(header)
    const canonical = normalizeFieldNameFor(spec.type, header)
    const nestedRel = spec.type === 'Character' && canonical === 'relationships'
    if (
      !isKnownColumn(spec.type, key) &&
      !isKnownColumn(spec.type, canonical) &&
      !nestedRel
    ) {
      if (!warnedColumns.has(canonical)) {
        warnedColumns.add(canonical)
        warnings.push({
          message: mainI18n.t('mainDocs.excel.unknownColumn', {
            sheet: sheetName,
            column: header,
          }),
          fieldPath: header,
        })
      }
      continue
    }
    columns.push({ c, key })
  }
  if (columns.length === 0) return 0

  let created = 0
  for (let r = range.s.r + 1; r <= range.e.r; r++) {
    const rawFields: Record<string, unknown> = {}
    let nestedRelRaw: unknown
    let hasValue = false

    for (const { c, key } of columns) {
      const addr = XLSX.utils.encode_cell({ r, c })
      const raw = readCell(ws, addr, sheetName, warnings)
      if (raw === undefined || raw === null) continue
      if (typeof raw === 'string' && raw.trim() === '') continue
      hasValue = true
      if (key === 'relationships') {
        // Character 的内嵌关系（JSON 数组）单独处理，不当普通字段
        nestedRelRaw = raw
        continue
      }
      let value: unknown = asFieldValue(key, raw, sheetName, addr, warnings)
      if (value === undefined) continue
      if (JSON_TEXT_FIELDS.has(key) && typeof value === 'string') {
        const parsed = parseJsonText(value)
        if (parsed === undefined) {
          warnings.push({
            message: mainI18n.t('mainDocs.excel.badJson', {
              sheet: sheetName,
              addr,
              field: key,
            }),
            objectType: spec.type,
            fieldPath: key,
          })
        } else {
          value = parsed
        }
      }
      rawFields[key] = value
    }

    if (!hasValue) continue

    const obj = normalizeObject(spec.type, undefined, rawFields, warnings)
    if (!obj) continue
    pushObject(doc, obj)
    created++

    if (spec.type === 'Character' && nestedRelRaw !== undefined) {
      const parsed = parseJsonText(nestedRelRaw)
      if (!Array.isArray(parsed)) {
        warnings.push({
          message: mainI18n.t('mainDocs.excel.relationshipsNotArray', {
            sheet: sheetName,
            id: obj.id,
          }),
          objectType: 'Character',
          objectId: obj.id,
          fieldPath: 'relationships',
        })
      } else {
        for (const item of parsed) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) continue
          const rel: Record<string, unknown> = { ...(item as Record<string, unknown>) }
          if (!rel.relation_kind) rel.relation_kind = 'character_relation'
          if (!rel.source_id && !rel.source_biz_id) rel.source_biz_id = obj.id
          const explicitId = canonicalId(rel.id)
          const relObj = explicitId
            ? normalizeObject('Relationship', explicitId, rel, warnings)
            : normalizeRelationRecord(rel, 'character_relation', warnings)
          if (relObj) pushObject(doc, relObj)
        }
      }
    }
  }
  return created
}

export function parseExcel(buffer: Buffer): ExchangeDoc {
  const doc = createDoc({ format: 'xlsx' })
  let wb: XLSX.WorkBook
  try {
    // bookVBA/bookFiles 关闭：不读宏、不把嵌入文件带进内存
    wb = XLSX.read(buffer, { type: 'buffer', bookVBA: false, bookFiles: false })
  } catch (err) {
    throw new Error(mainI18n.t('mainDocs.excel.parseFailed', { error: (err as Error).message }))
  }

  const usedTypes = new Set<DocObjectType>()
  for (const sheetName of wb.SheetNames) {
    const norm = normSheetName(sheetName)
    if (norm === normSheetName(USAGE_SHEET)) continue
    const spec = SHEET_BY_NAME.get(norm)
    if (!spec) {
      doc.warnings.push({ message: mainI18n.t('mainDocs.excel.unknownSheet', { sheet: sheetName }) })
      continue
    }
    if (usedTypes.has(spec.type)) {
      doc.warnings.push({
        message: mainI18n.t('mainDocs.excel.duplicateSheet', {
          sheet: sheetName,
          type: spec.type,
        }),
      })
      continue
    }
    usedTypes.add(spec.type)
    markProvided(doc, spec.provided)
    const ws = wb.Sheets[sheetName]
    if (!ws) continue
    parseSheet(doc, spec, ws, sheetName)
  }

  dedupeRelationships(doc)
  dedupeIssues(doc)
  return doc
}
