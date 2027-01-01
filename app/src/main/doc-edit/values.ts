/**
 * 表单值 → 列值。
 *
 * 界面传的是 `Record<string, string>`（文本框原样），这里负责：
 *   - 只认 EDIT_FIELDS 里列出的列（多余的列一律拒绝，防止界面拼错列名静默丢数据）；
 *   - 空串 = 清空（写 NULL），不是"没改"—— 没改的字段界面根本不会传；
 *   - 数字列转 number；枚举列校验取值；列表列转 JSON 数组文本；
 *   - 剧本正文改动后重算 content_hash。
 */

import type { DocCategory } from '@shared/ipc-contract'
// 运行时要取值：相对路径（`@shared` 只是打包别名，node 跑脚本时解析不了）
import { editFieldOf, requiredFieldsOf, type EditField } from '../../shared/doc-fields.ts'
import { sha256Text } from '../project/hash.ts'
import type { CategoryMeta, DbRow } from './meta.ts'
import { badField, badValue, fieldRequired } from './errors.ts'
import { fieldLabel } from '../doc-query/labels.ts'

/** 列表文本列：界面用「、」分隔，库里存 JSON 数组 */
const LIST_SEP = /[、,，;；]/

function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || String(v).trim() === ''
}

function toListJson(value: string): string {
  const s = value.trim()
  if (s.startsWith('[')) {
    try {
      const parsed = JSON.parse(s) as unknown
      if (Array.isArray(parsed)) return JSON.stringify(parsed.map((x) => String(x)))
    } catch {
      /* 不是合法 JSON 就当分隔文本 */
    }
  }
  return JSON.stringify(
    s.split(LIST_SEP).map((x) => x.trim()).filter(Boolean),
  )
}

function normalizeOne(field: EditField, raw: string): unknown {
  const text = raw.trim()
  if (!text) return field.defaultValue ?? null
  if (field.options && field.options.length > 0 && !field.options.includes(text)) {
    throw badValue(field.key, text, field.options)
  }
  if (field.numeric) {
    const n = Number(text)
    if (!Number.isFinite(n)) throw badValue(field.key, text)
    return n
  }
  if (field.listText) return toListJson(text)
  return text
}

/** 校验并归一用户提交的字段；返回「要写的列」 */
export function sanitizeFields(
  category: DocCategory,
  fields: Record<string, string> | undefined,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(fields ?? {})) {
    if (key === 'biz_id' || key === 'created_at' || key === 'updated_at') continue
    const field = editFieldOf(category, key)
    if (!field) throw badField(category, key)
    payload[key] = normalizeOne(field, raw ?? '')
  }
  return payload
}

/**
 * 必填校验（E14-A）。
 *
 * `before` 不为 null 时只拦「这次把必填改空了」的情况：
 * 早先导入的残缺资料允许继续编辑，不被历史欠账卡住。
 */
export function assertRequired(
  meta: CategoryMeta,
  merged: DbRow,
  before: DbRow | null,
): void {
  for (const key of requiredFieldsOf(meta.category)) {
    if (!isEmpty(merged[key])) continue
    if (before && isEmpty(before[key])) continue
    throw fieldRequired(meta.label, key, fieldLabel(meta.category, key))
  }
}

/** 剧本正文改了就重算指纹（content_hash 是身份，不能手填） */
export function withDerivedColumns(
  meta: CategoryMeta,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (meta.category !== 'script') return payload
  if (!('content' in payload)) return payload
  const content = payload.content
  return {
    ...payload,
    content_hash: sha256Text(typeof content === 'string' ? content : ''),
  }
}

/** 写 change_log / doc_id_index 时用的人读名字 */
export function nameOf(row: DbRow): string {
  const candidates: Record<string, unknown> = {
    name: row.name,
    title: row.title,
    purpose: row.purpose,
    description: row.description,
    content: row.content,
    relation_type: row.relation_type,
  }
  for (const v of Object.values(candidates)) {
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 80)
  }
  return String(row.biz_id ?? '')
}

/** 只保留表里真有的列（自动列如 shot_number 由分配器给） */
export function keepTableColumns(
  meta: CategoryMeta,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const cols = new Set<string>(meta.columns)
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(payload)) {
    if (cols.has(k)) out[k] = v
  }
  return out
}
