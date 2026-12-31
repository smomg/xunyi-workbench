/**
 * Excel 模板与导出。
 *
 * 两件事：
 *   1 `buildExcelTemplate()` 生成 12 张空表的模板（第一行字段名）；
 *   2 `exportDocExcel(db)` 把 doc_* 现状导成同样 12 张表，
 *     供用户检查/修改后再走导入链路（导出 → 编辑 → 再导入 = 往返）。
 *
 * 表头是"可再次被 excel.ts 解析"的字段名；Relationships 用 E14-A 的
 * relation_kind / source_id / target_id / relation_type / description 五列。
 * SceneOccurrences 严格按 E14-A 的字段，不带 name 列。
 * 空白单元格 = 未提供（导入时保留旧值），所以空值不写 ""、写空单元格。
 */

import type { DatabaseSync } from 'node:sqlite'
import * as XLSX from 'xlsx'
import type { DocObjectType } from './types.ts'
import { TABLE_SPEC } from './types.ts'

/** Excel 单元格文本上限（Excel 规范） */
const CELL_TEXT_LIMIT = 32767

interface SheetLayout {
  sheet: string
  type: DocObjectType
  /** 表头；`id` 等特殊名由 HEADER_COLUMN 映射到库列 */
  headers: readonly string[]
}

/** 表头名 → 数据库列名（其余同名） */
const HEADER_COLUMN: Record<string, string> = {
  id: 'biz_id',
  source_id: 'source_biz_id',
  target_id: 'target_biz_id',
  object_id: 'object_biz_id',
  field: 'field_path',
}

function headersOf(type: DocObjectType): readonly string[] {
  const columns = TABLE_SPEC[type].columns
  if (type === 'Relationship') {
    // 导出带 id（biz_id）：否则"导出 → 再导入"会被当成新建关系，
    // 撞上 UNIQUE(relation_kind, source_biz_id, target_biz_id, description)（TC-1007）
    return ['id', 'relation_kind', 'source_id', 'target_id', 'relation_type', 'description']
  }
  if (type === 'SceneOccurrence') {
    // E14-A 的场次对象没有 name 列（name 是迁移 32 加的内部列）：
    // 模板/导出一律不给这一列；导入仍接受带 name 的工作表（DOC_FIELDS 保留 name）
    return ['id', ...columns.filter((c) => c !== 'name')]
  }
  if (type === 'Script') {
    // content_hash 是落库时由 content 算出来的，不是用户字段
    return ['id', ...columns.filter((c) => c !== 'content_hash')]
  }
  if (type === 'Issue') {
    // E14-A 用 object_id / field；其余与内部字段同名
    return [
      'id', 'object_type', 'object_id', 'field', 'issue_type', 'description',
      'reason', 'original_content', 'ai_suggestion', 'status',
    ]
  }
  return ['id', ...columns]
}

const LAYOUTS: readonly SheetLayout[] = [
  { sheet: 'Project', type: 'Project', headers: headersOf('Project') },
  { sheet: 'Episodes', type: 'Episode', headers: headersOf('Episode') },
  { sheet: 'Scripts', type: 'Script', headers: headersOf('Script') },
  { sheet: 'Characters', type: 'Character', headers: headersOf('Character') },
  { sheet: 'Scenes', type: 'Scene', headers: headersOf('Scene') },
  { sheet: 'Props', type: 'Prop', headers: headersOf('Prop') },
  { sheet: 'SceneOccurrences', type: 'SceneOccurrence', headers: headersOf('SceneOccurrence') },
  { sheet: 'Shots', type: 'Shot', headers: headersOf('Shot') },
  { sheet: 'Prompts', type: 'Prompt', headers: headersOf('Prompt') },
  { sheet: 'Relationships', type: 'Relationship', headers: headersOf('Relationship') },
  { sheet: 'Issues', type: 'Issue', headers: headersOf('Issue') },
]

const USAGE_ROWS: readonly (readonly string[])[] = [
    ['寻意 · 短剧工作台 · 标准资料 Excel 模板'],
  ['版本', 'doc-import-v1'],
  ['规则', '第一行是字段名，请勿改名；工作表名与列顺序可变，缺表表示本次未提供。'],
  ['规则', '空白单元格表示"未提供"，不会清空已有资料；明确清空请用 JSON 的 [] 或到预览里确认。'],
  ['规则', 'aliases / fixed_elements / characters / props / script_reference / source_script_reference 用 JSON 文本，例如 ["小晚"]。'],
  ['规则', '关系写在 Relationships：relation_kind, source_id, target_id, relation_type, description。'],
  ['规则', '不要用公式（不执行，只读缓存值）；单元格超过 32767 字符请改用 Markdown/JSON。'],
]

function usageSheet(note: string): XLSX.WorkSheet {
  const rows: unknown[][] = [...USAGE_ROWS.map((r) => [...r]), ['导出说明', note]]
  const ws = XLSX.utils.aoa_to_sheet(rows)
  ws['!cols'] = [{ wch: 12 }, { wch: 100 }]
  return ws
}

function append(wb: XLSX.WorkBook, ws: XLSX.WorkSheet, name: string): void {
  XLSX.utils.book_append_sheet(wb, ws, name)
}

/** 空模板：12 张表 + 使用说明 */
export function buildExcelTemplate(): Buffer {
  const wb = XLSX.utils.book_new()
  append(wb, usageSheet('这是空模板；导入后由软件分配正式 ID。'), '使用说明')
  for (const layout of LAYOUTS) {
    const ws = XLSX.utils.aoa_to_sheet([layout.headers as string[]])
    ws['!cols'] = layout.headers.map((h) => ({ wch: Math.max(10, h.length + 2) }))
    append(wb, ws, layout.sheet)
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true }) as Buffer
}

/** 把一行库记录转成按表头排列的数组 */
function rowValues(
  row: Record<string, unknown>,
  headers: readonly string[],
): unknown[] {
  return headers.map((header) => {
    const column = HEADER_COLUMN[header] ?? header
    const v = row[column]
    if (v === null || v === undefined) return undefined
    return v
  })
}

function rowsOf(db: DatabaseSync, type: DocObjectType): Record<string, unknown>[] {
  const spec = TABLE_SPEC[type]
  const order = type === 'Episode'
    ? 'ORDER BY episode_number, id'
    : type === 'Shot'
      ? 'ORDER BY episode_biz_id, shot_number, id'
      : 'ORDER BY id'
  return db.prepare(`SELECT * FROM ${spec.table} ${order}`).all() as Record<string, unknown>[]
}

/**
 * 长文本导出前检查（TC-1006 / E14-D §7.3）。
 *
 * 采取"拒绝并提示"策略：Excel 单元格上限 32,767 字符，截断会丢原文，
 * 而且导出→再导入会把截断后的内容写回资料表。这里一次性列出所有超限单元格，
 * 让用户改用 JSON / Markdown 导出或先缩短内容，绝不静默截断。
 */
function assertCellTextFits(
  layout: SheetLayout,
  rows: Record<string, unknown>[],
): void {
  const tooLong: string[] = []
  rows.forEach((row, index) => {
    const id = row['biz_id'] !== undefined ? ` ${String(row['biz_id'])}` : ` 第 ${index + 2} 行`
    for (const header of layout.headers) {
      const column = HEADER_COLUMN[header] ?? header
      const value = row[column]
      if (typeof value === 'string' && value.length > CELL_TEXT_LIMIT) {
        tooLong.push(`${layout.sheet}${id} 的 ${column} 有 ${value.length} 字符`)
      }
    }
  })
  if (tooLong.length === 0) return
  const more = tooLong.length > 5 ? `（共 ${tooLong.length} 处，只列前 5 处）` : ''
  throw new Error(
    `Excel 导出失败：超过 Excel 单元格上限 ${CELL_TEXT_LIMIT} 字符，未截断。\n` +
      `${tooLong.slice(0, 5).join('\n')}${more}\n` +
      `请改用 JSON 或 Markdown 导出，或先缩短这些字段的内容。`,
  )
}

/** 把当前 doc_* 资料导成同样 12 张表（可编辑后再导入） */
export function exportDocExcel(db: DatabaseSync): Buffer {
  const wb = XLSX.utils.book_new()
  append(wb, usageSheet('这是当前资料快照；可直接修改后再导入。'), '使用说明')
  for (const layout of LAYOUTS) {
    const rows = rowsOf(db, layout.type)
    assertCellTextFits(layout, rows)
    const aoa: unknown[][] = [layout.headers as string[]]
    for (const row of rows) aoa.push(rowValues(row, layout.headers))
    const ws = XLSX.utils.aoa_to_sheet(aoa)
    ws['!cols'] = layout.headers.map((h) => ({ wch: Math.max(10, h.length + 2) }))
    append(wb, ws, layout.sheet)
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true }) as Buffer
}
