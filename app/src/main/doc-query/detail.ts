/**
 * 资料中心详情 —— 按分类 + biz_id 读一行，字段翻成中文 label / 值（只读）。
 *
 * 引用字段（所属分集 / 关联场景 / 来源对象…）会解析成“名字（ID）”，
 * 让关系与待确认的详情也能看出是哪个对象。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { DocCategory, DocDetailField, DocDetailResult } from '@shared/ipc-contract'
import mainI18n from '../i18n.ts'
import {
  CATEGORY_LABEL,
  FIELD_LABELS,
  IMPORT_STATUS_LABEL,
  OWNER_TYPE_LABEL,
  PROMPT_TYPE_LABEL,
  RELATION_KIND_LABEL,
  containsPersonLabel,
  docTypeLabel,
  fieldLabel,
  formatLabel,
  guideEnumLabel,
  importModeLabel,
  listSeparator,
  objectTypeLabel,
  renderValue,
  subjectTypeLabel,
  summaryLabel,
} from './labels.ts'
import {
  categoryOfObjectType,
  categoryOfOwnerType,
  loadNameMaps,
  nameIn,
  relationEndCategory,
  type NameMaps,
} from './names.ts'
import { docUiMeta } from './center.ts'
import type { DocUiCategory } from '@shared/ipc-contract'

const UI_CATEGORIES = new Set<string>(['script', 'character', 'scene', 'prop', 'shot', 'prompt'])

const TABLE: Record<DocCategory, string> = {
  project: 'doc_project_info',
  episode: 'doc_episode',
  script: 'doc_script',
  scene_occurrence: 'doc_scene_occurrence',
  character: 'doc_character',
  scene: 'doc_scene',
  prop: 'doc_prop',
  shot: 'doc_shot',
  prompt: 'doc_prompt',
  relationship: 'doc_relationship',
  issue: 'doc_issue',
  import: 'doc_import_package',
}

/** 这些字段存的是别的对象的 biz_id，详情里解析成名字 */
function refCategory(
  category: DocCategory,
  key: string,
  row: Record<string, unknown>,
): DocCategory | null {
  if (key === 'episode_biz_id') return 'episode'
  if (key === 'scene_biz_id') return 'scene'
  if (key === 'scene_occurrence_biz_id') return 'scene_occurrence'
  if (key === 'owner_biz_id' && category === 'prompt') {
    return categoryOfOwnerType(row.owner_type as string | null)
  }
  if ((key === 'source_biz_id' || key === 'target_biz_id') && category === 'relationship') {
    return relationEndCategory(
      (row.relation_kind as string | null) ?? null,
      key === 'source_biz_id' ? 'source' : 'target',
    )
  }
  if (key === 'object_biz_id' && category === 'issue') {
    return categoryOfObjectType(row.object_type as string | null)
  }
  return null
}

function enumValue(category: DocCategory, key: string, row: Record<string, unknown>): string | null {
  if (key === 'owner_type') return OWNER_TYPE_LABEL[String(row.owner_type ?? '')] ?? String(row.owner_type ?? '')
  if (key === 'object_type') {
    return objectTypeLabel(String(row.object_type ?? ''))
  }
  if (key === 'relation_kind') {
    const v = String(row.relation_kind ?? '')
    return RELATION_KIND_LABEL[v] ?? v
  }
  if (key === 'prompt_type') {
    const v = String(row.prompt_type ?? '')
    return PROMPT_TYPE_LABEL[v] ?? v
  }
  if (key === 'file_format') return formatLabel(String(row.file_format ?? ''))
  if (key === 'contains_person') {
    const v = String(row.contains_person ?? '')
    return containsPersonLabel(v)
  }
  if (key === 'subject_type') {
    const v = String(row.subject_type ?? '')
    return subjectTypeLabel(v)
  }
  if (key === 'import_mode') {
    const v = String(row.import_mode ?? '')
    return importModeLabel(v)
  }
  if (key === 'status' && category === 'import') {
    return IMPORT_STATUS_LABEL[String(row.status ?? '')] ?? String(row.status ?? '')
  }
  if (
    key === 'shot_size'
    || key === 'camera_angle'
    || key === 'camera_movement'
    || key === 'time_of_day'
    || key === 'interior_exterior'
  ) {
    return guideEnumLabel(key, String(row[key] ?? ''))
  }
  return null
}

function summaryValue(raw: unknown): string {
  const s = String(raw ?? '')
  if (!s) return ''
  try {
    const o = JSON.parse(s) as Record<string, unknown>
    const parts: string[] = []
    for (const key of ['total', 'create', 'update', 'skip', 'conflict', 'clear', 'error'] as const) {
      const n = Number(o[key])
      if (Number.isFinite(n)) parts.push(`${summaryLabel(key)} ${n}`)
    }
    return parts.join(' · ')
  } catch {
    return s
  }
}

function refValue(maps: NameMaps, category: DocCategory, bizId: string): string {
  const name = nameIn(maps, category, bizId)
  if (!name || name === bizId) return bizId
  return mainI18n.language === 'en-US' ? `${name} (${bizId})` : `${name}（${bizId}）`
}

/** 库里以 JSON 数组文本存的列：编辑表单按「、」分隔的正文本回填 */
const LIST_COLUMNS = new Set(['aliases', 'fixed_elements'])

/**
 * 编辑表单要回填的原始值。
 * 引用字段给 biz_id（下拉框的 value），列表字段给「、」分隔文本，其余原样。
 */
function rawValue(key: string, raw: unknown, ref: DocCategory | null): string {
  if (raw === null || raw === undefined) return ''
  if (typeof raw !== 'string') return String(raw)
  if (ref) return raw.trim()
  if (LIST_COLUMNS.has(key)) {
    const parsed = tryParseJsonArray(raw)
    if (parsed) return parsed.join(listSeparator())
  }
  return raw
}

function tryParseJsonArray(text: string): string[] | null {
  const s = text.trim()
  if (!s.startsWith('[')) return null
  try {
    const parsed = JSON.parse(s) as unknown
    if (!Array.isArray(parsed)) return null
    return parsed.map((x) => String(x))
  } catch {
    return null
  }
}

function buildFields(
  category: DocCategory,
  row: Record<string, unknown>,
  maps: NameMaps,
): DocDetailField[] {
  const fields: DocDetailField[] = []
  const bizId = String(row.biz_id ?? '')
  fields.push({
    key: 'biz_id',
    label: category === 'import'
      ? mainI18n.t('docLabels.importPackageId')
      : mainI18n.t('docLabels.bizId'),
    value: bizId,
    raw: bizId,
  })

  for (const [key] of FIELD_LABELS[category]) {
    const label = fieldLabel(category, key)
    const raw = row[key]
    if (raw === null || raw === undefined || raw === '') continue
    let value = ''
    const ref = refCategory(category, key, row)
    if (ref && typeof raw === 'string' && raw.trim()) {
      value = refValue(maps, ref, raw.trim())
    } else {
      const e = enumValue(category, key, row)
      value = e !== null ? e : key === 'summary_json' ? summaryValue(raw) : renderValue(key, raw)
    }
    if (!value.trim()) continue
    fields.push({ key, label, value, raw: rawValue(key, raw, ref) })
  }

  // 时间戳统一格式化（renderValue 已处理；这里补 created/updated 之外可能漏的）
  return fields
}

/** 这一行最后一次写入的时间：关系表没有 updated_at，用 created_at；导入包用确认/创建时间 */
export function docUpdatedAt(category: DocCategory, row: Record<string, unknown>): number {
  const raw = category === 'relationship'
    ? row.created_at
    : category === 'import'
      ? (row.confirmed_at ?? row.created_at)
      : row.updated_at
  const n = Number(raw)
  return Number.isFinite(n) ? n : 0
}

export function docDetail(
  db: DatabaseSync,
  opts: { category: DocCategory; id: string },
): DocDetailResult {
  const table = TABLE[opts.category]
  if (!table) throw new Error(`未知资料分类：${opts.category}`)
  const bizId = opts.id.trim()
  if (!bizId) throw new Error('缺少资料 ID')
  const row = (table === 'doc_import_package'
    ? db.prepare(`SELECT * FROM ${table} WHERE biz_id = ? LIMIT 1`).get(bizId)
    : db.prepare(`SELECT * FROM ${table} WHERE biz_id = ? AND deleted_at IS NULL LIMIT 1`).get(bizId)
  ) as unknown as Record<string, unknown> | undefined
  if (!row) throw new Error(`找不到资料：${CATEGORY_LABEL[opts.category] ?? opts.category} / ${bizId}`)

  const maps = loadNameMaps(db)
  const fields = buildFields(opts.category, row, maps)
  // UI-05 §7.2：角色资料含「人物关系」（关系表不在角色行里，按 biz_id 反查）
  if (opts.category === 'character') {
    const rels = db
      .prepare(
        `SELECT relation_type, description, source_biz_id, target_biz_id
         FROM doc_relationship
         WHERE relation_kind = 'character_relation' AND deleted_at IS NULL
           AND (source_biz_id = ? OR target_biz_id = ?)`,
      )
      .all(bizId, bizId) as {
      relation_type: string | null
      description: string | null
      source_biz_id: string
      target_biz_id: string
    }[]
    if (rels.length > 0) {
      const value = rels.map((r) => {
        const otherId = r.source_biz_id === bizId ? r.target_biz_id : r.source_biz_id
        const other = nameIn(maps, 'character', otherId)
        const kind = (r.relation_type ?? '').trim() || mainI18n.t('docLabels.defaults.relationship')
        const text = mainI18n.language === 'en-US'
          ? `${other} (${kind})${r.description ? ': ' + r.description : ''}`
          : `${other}（${kind}）${r.description ? '：' + r.description : ''}`
        return text
      }).join('\n')
      fields.push({ key: 'relationships', label: mainI18n.t('docLabels.relationships'), value, raw: value })
    }
  }
  const extra = UI_CATEGORIES.has(opts.category)
    ? docUiMeta(db, opts.category as Exclude<DocUiCategory, 'all'>, bizId)
    : null
  return {
    type: docTypeLabel(opts.category),
    fields,
    updatedAt: docUpdatedAt(opts.category, row),
    ...(extra
      ? { currentVersion: extra.versionNo, source: extra.source, status: extra.status }
      : {}),
  }
}
