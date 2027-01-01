/**
 * 归一化 —— 交换格式的"宽进"入口。
 *
 * 四件事（对齐《00-决定与裁决》§2）：
 *   1 临时 ID 别名：TMP_CHAR_* → TMP_CHARACTER_*，TMP_OCC_* / TMP_OCCURRENCE_* →
 *     TMP_SCENEOCCURRENCE_*；其余同名。
 *   2 字段名：camelCase → snake_case；常见别名（owner_id → owner_biz_id …）。
 *   3 空值语义：缺失 / "" / null 一律视为"未提供"，键不出现；
 *     对象内部数组（aliases / fixed_elements / shot.characters / shot.props）
 *     的空数组合法保留，表示"明确空集合"。
 *   4 对象内部数组统一成 string[]，元素里的临时 ID 一并归一。
 */

import type {
  DocObjectType,
  ExchangeDoc,
  ExchangeObject,
  ExchangeDocMeta,
  ParseIssue,
} from './types.ts'
import { objectsOf } from './types.ts'
import { normalizeGuideEnumValue } from './guide-en-values.ts'
import mainI18n from '../i18n.ts'

/**
 * 关系类型（E14-A §6.2 + asset_reference + asset_variant）：
 *   character_relation 角色 → 角色（共享基线）
 *   asset_reference    道具 → 角色（道具外观依赖角色身份；共享基线）
 *   asset_variant      变体 → 直接本体（同类型资产；资产补充包）
 *   shot_character     镜头 → 角色（按镜头记录出场；分集）
 *   shot_prop          镜头 → 道具（按镜头记录出场；分集）
 */
export type RelationKind =
  | 'character_relation'
  | 'asset_reference'
  | 'asset_variant'
  | 'shot_character'
  | 'shot_prop'

/** 交换 ID 别名归一；空值返回 null。 */
export function canonicalId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const id = raw.trim()
  if (!id) return null
  return id
    .replace(/^TMP_CHAR_/i, 'TMP_CHARACTER_')
    .replace(/^TMP_OCCURRENCE_/i, 'TMP_SCENEOCCURRENCE_')
    .replace(/^TMP_OCC_/i, 'TMP_SCENEOCCURRENCE_')
}

/** 公开：给引用字段做归一（解析器也用） */
export function normId(raw: unknown): string | null {
  return canonicalId(raw)
}

const FIELD_ALIASES: Record<string, string> = {
  episode_id: 'episode_biz_id',
  scene_id: 'scene_biz_id',
  scene_occurrence_id: 'scene_occurrence_biz_id',
  owner_id: 'owner_biz_id',
  source_id: 'source_biz_id',
  target_id: 'target_biz_id',
  object_id: 'object_biz_id',
  field: 'field_path',
  fieldpath: 'field_path',
  suggstion: 'ai_suggestion',
  suggestion: 'ai_suggestion',
  ai_suggest: 'ai_suggestion',
  origin_content: 'original_content',
  source_text: 'original_content',
  // E14-D 示例包的字段写法 → E14-A 字段字典 / 内部列（宽进：两种写法都收）
  project_name: 'name',
  episode_title: 'title',
  script_title: 'title',
  script_content: 'content',
  age_description: 'age',
  visual_description: 'description',
  visual_features: 'special_features',
  duration_seconds: 'duration',
  sequence: 'scene_number',
  time_description: 'time_of_day',
  action: 'character_action',
  // E14-D 关系章节的关系两端写法 → 统一 source_biz_id / target_biz_id
  source_character_id: 'source_biz_id',
  target_character_id: 'target_biz_id',
  shot_id: 'source_biz_id',
  character_id: 'target_biz_id',
  prop_id: 'target_biz_id',
}

/** `ownerId` → `owner_id` */
export function toSnake(name: string): string {
  return name
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[\s-]+/g, '_')
    .toLowerCase()
}

/** 类型专属字段别名：同一个词在不同对象里指向不同内部列（E14-D 用 description 表达画面/地点） */
const TYPE_FIELD_ALIASES: Partial<Record<DocObjectType, Record<string, string>>> = {
  // E14-D：Shot.description = 镜头描述；Shot.title 没有对应列 → 保持未知字段提示
  Shot: { description: 'shot_description' },
  // E14-D：SceneOccurrence.description = 地点/场次描述
  SceneOccurrence: { description: 'location_description' },
}

export function normalizeFieldName(raw: string): string {
  const snake = toSnake(raw)
  return FIELD_ALIASES[snake] ?? snake
}

/** 按对象类型归一字段名（先查类型专属别名，再查全局别名） */
export function normalizeFieldNameFor(type: DocObjectType, raw: string): string {
  const snake = toSnake(raw)
  return TYPE_FIELD_ALIASES[type]?.[snake] ?? FIELD_ALIASES[snake] ?? snake
}

/** 每类对象允许的字段（Excel 解析器据此识别未知列） */
export const DOC_FIELDS: Record<DocObjectType, readonly string[]> = {
  Project: [
    'name', 'project_type', 'description', 'visual_style', 'aspect_ratio', 'language', 'notes',
  ],
  Episode: ['episode_number', 'title', 'summary', 'estimated_duration', 'notes'],
  Script: ['episode_biz_id', 'title', 'content', 'content_format', 'source_name', 'notes'],
  Scene: [
    'name', 'location_type', 'description', 'fixed_elements', 'lighting', 'visual_style',
    'visual_prompt', 'notes',
  ],
  SceneOccurrence: [
    'episode_biz_id', 'scene_biz_id', 'scene_number', 'name', 'time_of_day',
    'interior_exterior', 'location_description', 'script_reference', 'notes',
  ],
  Character: [
    'name', 'aliases', 'subject_type', 'gender', 'age', 'identity', 'appearance', 'clothing',
    'personality', 'background', 'visual_prompt', 'notes',
  ],
  Prop: [
    'name', 'category', 'description', 'special_features', 'visual_prompt', 'notes',
    'contains_person',
  ],
  Shot: [
    'episode_biz_id', 'scene_occurrence_biz_id', 'scene_biz_id', 'shot_number',
    'shot_description', 'shot_size', 'camera_angle', 'camera_movement',
    'character_action', 'dialogue', 'narration', 'duration', 'source_script_reference',
    'notes', 'characters', 'props',
  ],
  Prompt: ['owner_type', 'owner_biz_id', 'prompt_type', 'purpose', 'content', 'notes'],
  Relationship: [
    'relation_kind', 'source_biz_id', 'target_biz_id', 'relation_type', 'description',
  ],
  Issue: [
    'object_type', 'object_biz_id', 'field_path', 'issue_type', 'description',
    'reason', 'original_content', 'ai_suggestion', 'status',
  ],
}

const NUMERIC_FIELDS = new Set([
  'episode_number', 'scene_number', 'shot_number', 'estimated_duration', 'duration',
])

const ID_FIELDS = new Set([
  'episode_biz_id', 'scene_biz_id', 'scene_occurrence_biz_id',
  'owner_biz_id', 'source_biz_id', 'target_biz_id', 'object_biz_id',
])

const INTERNAL_ARRAY_FIELDS = new Set([
  'aliases', 'fixed_elements', 'characters', 'props',
])

const JSON_FIELDS = new Set(['script_reference', 'source_script_reference'])

/** 空串 / null / undefined 都算"未提供"（对象内部空数组不算） */
export function isBlank(v: unknown): boolean {
  if (v === undefined || v === null) return true
  if (typeof v === 'string' && v.trim() === '') return true
  return false
}

function normalizeStringList(raw: unknown): string[] | null {
  if (typeof raw === 'string') {
    // Markdown / Excel 里常写 JSON 数组文本：`["小晚"]`、`[]`（E14-D / TC-308·309·407·408）
    const trimmed = raw.trim()
    if (trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed)
        if (Array.isArray(parsed)) {
          const out: string[] = []
          for (const v of parsed) {
            if (typeof v !== 'string' && typeof v !== 'number') continue
            const s = String(v).trim()
            if (!s) continue
            out.push(canonicalId(s) ?? s)
          }
          return out
        }
      } catch {
        // 不是合法 JSON：退回按分隔符拆
      }
    }
    // Markdown 里常写 `a, b, c`
    return trimmed.split(/[,，、;；\n]/).map((s) => s.trim()).filter(Boolean)
      .map((s) => canonicalId(s) ?? s)
  }
  if (!Array.isArray(raw)) return null
  const out: string[] = []
  for (const v of raw) {
    if (typeof v !== 'string') continue
    const s = v.trim()
    if (!s) continue
    out.push(canonicalId(s) ?? s)
  }
  return out
}

function warnField(
  warnings: ParseIssue[],
  type: DocObjectType,
  id: string,
  field: string,
  detail: string,
): void {
  warnings.push({
    message: mainI18n.t('mainDocs.normalize.fieldWarning', { type, id, field, detail }),
    objectType: type,
    objectId: id,
    fieldPath: field,
  })
}

function normalizeValue(
  field: string,
  raw: unknown,
  warnings: ParseIssue[],
  type: DocObjectType,
  id: string,
): { ok: true; value: unknown } | { ok: false } {
  if (isBlank(raw)) return { ok: false }
  if (INTERNAL_ARRAY_FIELDS.has(field)) {
    const list = normalizeStringList(raw)
    if (list === null) {
      warnField(warnings, type, id, field, mainI18n.t('mainDocs.normalize.expectStringArray'))
      return { ok: false }
    }
    return { ok: true, value: list }
  }
  if (JSON_FIELDS.has(field)) {
    if (Array.isArray(raw) || typeof raw === 'object') return { ok: true, value: raw }
    return { ok: false }
  }
  if (NUMERIC_FIELDS.has(field)) {
    const n = typeof raw === 'number' ? raw : Number(String(raw).trim())
    if (!Number.isFinite(n)) {
      warnField(warnings, type, id, field, mainI18n.t('mainDocs.normalize.notNumber', { value: String(raw) }))
      return { ok: false }
    }
    return { ok: true, value: n }
  }
  if (typeof raw === 'string') {
    const s = raw.trim()
    if (!s) return { ok: false }
    // English Guide Package 枚举 → 现有中文规范值；其它字段 / 中文值 / 未知值原样。
    const value = normalizeGuideEnumValue(field, s)
    return { ok: true, value: ID_FIELDS.has(field) ? (canonicalId(value) ?? value) : value }
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') {
    return { ok: true, value: String(raw) }
  }
  warnField(warnings, type, id, field, mainI18n.t('mainDocs.normalize.unsupportedType', { value: typeof raw }))
  return { ok: false }
}

/** FNV-1a：给"没有 ID 的 Issue/Prompt"生成跨次运行稳定的临时 ID */
function stableKey(raw: unknown): string {
  const s = JSON.stringify(raw)
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

const ID_KEYS: Partial<Record<DocObjectType, string>> = {
  Project: 'project_id',
  Episode: 'episode_id',
  Script: 'script_id',
  SceneOccurrence: 'scene_occurrence_id',
  Character: 'character_id',
  Scene: 'scene_id',
  Prop: 'prop_id',
  Shot: 'shot_id',
  Prompt: 'prompt_id',
  Issue: 'issue_id',
  Relationship: 'relationship_id',
}

/** type-specific id key 的几种常见写法：snake / camel / 简写 relation_id */
function idCandidates(typeIdKey: string): string[] {
  const camel = typeIdKey.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
  const short = typeIdKey.replace('relationship_id', 'relation_id')
  return [...new Set([typeIdKey, camel, short])]
}

/**
 * 把一个外部对象归一成 ExchangeObject。
 * 没有 ID 的对象返回 null（由调用方记为 warning）；
 * Issue / Prompt / Relationship 没给 ID 时生成稳定的 AUTO_ ID
 * （设计里 issue_id 由软件生成，外部可以不带）。
 */
export function normalizeObject(
  type: DocObjectType,
  rawId: unknown,
  rawFields: Record<string, unknown>,
  warnings: ParseIssue[],
): ExchangeObject | null {
  const allowed = DOC_FIELDS[type]
  const typeIdKey = ID_KEYS[type]
  const fromFields = rawFields['id'] ?? rawFields['biz_id'] ?? rawFields['temp_id'] ??
    rawFields['code'] ??
    (typeIdKey ? idCandidates(typeIdKey).map((k) => rawFields[k]).find((v) => v !== undefined) : undefined)
  let id = canonicalId(rawId) ?? canonicalId(fromFields)
  if (!id) {
    if (type === 'Project') id = 'PROJECT_001'
    else if (type === 'Issue' || type === 'Prompt' || type === 'Relationship') {
      id = `AUTO_${type.toUpperCase()}_${stableKey(rawFields)}`
    }
  }
  if (!id) {
    warnings.push({
      message: mainI18n.t('mainDocs.normalize.missingObjectId', { type }),
      objectType: type,
    })
    return null
  }
  const skipKeys = new Set(['id', 'biz_id', 'temp_id', 'code'])
  if (typeIdKey) for (const k of idCandidates(typeIdKey)) skipKeys.add(k)
  const fields: Record<string, unknown> = {}
  for (const [rawKey, rawValue] of Object.entries(rawFields)) {
    if (skipKeys.has(rawKey)) continue
    const key = normalizeFieldNameFor(type, rawKey)
    if (!allowed.includes(key)) {
      warnings.push({
        message: mainI18n.t('mainDocs.normalize.unknownField', { type, id, field: rawKey }),
        objectType: type,
        objectId: id,
        fieldPath: rawKey,
      })
      continue
    }
    const r = normalizeValue(key, rawValue, warnings, type, id)
    if (r.ok) fields[key] = r.value
  }
  return { type, id, fields }
}

/** 新建一个空交换文档 */
export function createDoc(meta: ExchangeDocMeta): ExchangeDoc {
  return {
    project: null,
    episodes: [],
    scripts: [],
    sceneOccurrences: [],
    characters: [],
    scenes: [],
    props: [],
    shots: [],
    prompts: [],
    relationships: [],
    issues: [],
    provided: {},
    meta,
    warnings: [],
    errors: [],
  }
}

/** 按类型把对象放进对应数组（Project 单例）。 */
export function pushObject(doc: ExchangeDoc, obj: ExchangeObject): void {
  switch (obj.type) {
    case 'Project':
      if (doc.project) {
        doc.warnings.push({
          message: mainI18n.t('mainDocs.normalize.duplicateProject', { id: obj.id }),
          objectType: 'Project',
          objectId: obj.id,
        })
      } else {
        doc.project = obj
      }
      return
    case 'Episode': doc.episodes.push(obj); return
    case 'Script': doc.scripts.push(obj); return
    case 'SceneOccurrence': doc.sceneOccurrences.push(obj); return
    case 'Character': doc.characters.push(obj); return
    case 'Scene': doc.scenes.push(obj); return
    case 'Prop': doc.props.push(obj); return
    case 'Shot': doc.shots.push(obj); return
    case 'Prompt': doc.prompts.push(obj); return
    case 'Relationship': doc.relationships.push(obj); return
    case 'Issue': doc.issues.push(obj); return
  }
}

/** 解析器写 `provided` 用：根节点存在（哪怕空数组） */
export function markProvided(doc: ExchangeDoc, key: string): void {
  doc.provided[key] = true
}

/** 某类的全部对象（不含 Project） */
export function listObjects(doc: ExchangeDoc): ExchangeObject[] {
  const out: ExchangeObject[] = []
  if (doc.project) out.push(doc.project)
  for (const obj of doc.episodes) out.push(obj)
  for (const obj of doc.scripts) out.push(obj)
  for (const obj of doc.sceneOccurrences) out.push(obj)
  for (const obj of doc.characters) out.push(obj)
  for (const obj of doc.scenes) out.push(obj)
  for (const obj of doc.props) out.push(obj)
  for (const obj of doc.shots) out.push(obj)
  for (const obj of doc.prompts) out.push(obj)
  for (const obj of doc.relationships) out.push(obj)
  for (const obj of doc.issues) out.push(obj)
  return out
}

/** 字符串字段取值（给预览/校验用） */
export function strField(obj: ExchangeObject, key: string): string | null {
  const v = obj.fields[key]
  return typeof v === 'string' && v.trim() !== '' ? v : null
}

/** 数字字段取值 */
export function numField(obj: ExchangeObject, key: string): number | null {
  const v = obj.fields[key]
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  return null
}

// ---------------------------------------------------------------------------
// 关系（E14-A §6.2 / E14-D §5.5）
// ---------------------------------------------------------------------------

/** 关系章节名（去掉空格/下划线/连字符后小写） → relation_kind */
const RELATION_SECTION_KINDS: Record<string, RelationKind> = {
  characterrelation: 'character_relation',
  characterrelations: 'character_relation',
  assetreference: 'asset_reference',
  assetreferences: 'asset_reference',
  assetvariant: 'asset_variant',
  assetvariants: 'asset_variant',
  shotcharacter: 'shot_character',
  shotcharacters: 'shot_character',
  shotprop: 'shot_prop',
  shotprops: 'shot_prop',
}

/** Markdown/JSON 的关系章节是否属于已登记的关系章节 */
export function relationKindOfSection(text: string): RelationKind | null {
  const key = text.replace(/[\s_-]/g, '').toLowerCase()
  return RELATION_SECTION_KINDS[key] ?? null
}

/**
 * 关系记录的本地 ID：由五字段推导，**跨格式一致**。
 *
 * E14-D 规定 Markdown 关系章节的 `### REL_001` 只是文件内定位标记，不是业务 ID；
 * 用它做交换 ID 会让"同一条关系在 JSON / Markdown / Excel 里 ID 不同"，再次导入
 * 就会重复落库。五字段哈希保证三种格式解析出同一条关系的同一个交换 ID。
 */
export function relationLocalId(input: {
  relation_kind: string
  source_biz_id: string
  target_biz_id: string
  relation_type?: string
  description?: string
}): string {
  const key = [
    input.relation_kind,
    input.source_biz_id,
    input.target_biz_id,
    input.relation_type ?? '',
    input.description ?? '',
  ].join('|')
  return `AUTO_REL_${stableKey(key)}`
}

/**
 * 归一一条关系记录（character_relations / asset_references / shot_characters /
 * shot_props，或 Markdown 的 CharacterRelations / AssetReferences / ShotCharacters /
 * ShotProps 章节）。
 *
 * - relation_kind 由章节决定（记录里给了就以记录为准）；
 * - 关系两端接受 source_character_id / target_character_id / shot_id / character_id /
 *   prop_id 等写法（见 FIELD_ALIASES）；asset_reference 的 prop_id 指向 source；
 * - 记录里的 id 不作为业务 ID（E14-D：关系不使用业务 ID）。
 */
export function normalizeRelationRecord(
  raw: Record<string, unknown>,
  kind: RelationKind,
  warnings: ParseIssue[],
): ExchangeObject | null {
  // 先按字段别名归一（camelCase / *_id 写法都收），用于推导本地 ID
  const norm: Record<string, unknown> = {}
  for (const [rawKey, value] of Object.entries(raw)) {
    // asset_reference：prop_id 是 source（不是 target），character_id 是 target。
    // 通用别名把 prop_id 固定映射到 target_biz_id，这里按关系类型纠正。
    const snake = toSnake(rawKey)
    const key = kind === 'asset_reference'
      ? (snake === 'prop_id' || snake === 'source_prop_id'
        ? 'source_biz_id'
        : (snake === 'character_id' || snake === 'target_character_id'
          ? 'target_biz_id'
          : normalizeFieldName(rawKey)))
      : normalizeFieldName(rawKey)
    if (!(key in norm)) norm[key] = value
  }
  const pick = (key: string): string => {
    const v = norm[key]
    if (typeof v === 'string' && v.trim()) return v.trim()
    return ''
  }
  const declaredKind = pick('relation_kind') || kind
  const id = canonicalId(raw['id']) ?? relationLocalId({
    relation_kind: declaredKind,
    source_biz_id: canonicalId(pick('source_biz_id')) ?? '',
    target_biz_id: canonicalId(pick('target_biz_id')) ?? '',
    relation_type: pick('relation_type'),
    description: pick('description'),
  })
  // 用已归一的 norm 作为字段来源：kind 专属纠正（asset_reference 的 prop_id）
  // 已经落在 norm 上，不能再让原始键在 normalizeObject 里二次覆盖。
  const fields = { ...norm }
  if (fields.relation_kind === undefined) fields.relation_kind = kind
  return normalizeObject('Relationship', id, fields, warnings)
}

// ---------------------------------------------------------------------------
// 内部重复合并（TC-213 / TC-508 / TC-509 / TC-618 / TC-619）
// ---------------------------------------------------------------------------

/** 键排序后的 JSON：字段内容比较（不含对象 ID） */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const rec = value as Record<string, unknown>
  const keys = Object.keys(rec).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`).join(',')}}`
}

/** 两个对象的业务字段是否完全一致 */
export function sameFields(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return canonicalJson(a) === canonicalJson(b)
}

/** 两个对象内容不一致的字段名 */
export function diffFields(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  const out: string[] = []
  for (const k of keys) {
    if (canonicalJson(a[k]) !== canonicalJson(b[k])) out.push(k)
  }
  return out.sort()
}

/** 内部冲突：同一份导入资料里同 ID 出现不同内容（不得自动择一） */
export type InternalConflictMap = Map<string, string[]>

/**
 * 多来源合并一个对象（跨文件同 ID）：后出现的对象补前者缺失的字段；
 * 两边都有值且不一致 → 记为内部冲突（TC-619），保留先出现的值。
 */
export function mergeObjectInto(
  target: ExchangeObject,
  incoming: ExchangeObject,
  conflicts: InternalConflictMap,
): void {
  const label = `${target.type}(${target.id})`
  for (const [field, value] of Object.entries(incoming.fields)) {
    if (!(field in target.fields)) {
      target.fields[field] = value
      continue
    }
    if (sameFields({ v: target.fields[field] }, { v: value })) continue
    const key = `${target.type}:${target.id}`
    const list = conflicts.get(key) ?? []
    const msg = mainI18n.t('mainDocs.normalize.mergeConflict', {
      label,
      field,
      first: showValue(target.fields[field]),
      second: showValue(value),
    })
    if (!list.includes(msg)) list.push(msg)
    conflicts.set(key, list)
  }
}

/** 预览/提示里的短值 */
export function showValue(v: unknown): string {
  if (v === null || v === undefined) return ''
  if (Array.isArray(v) || typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

function setObjectsOf(doc: ExchangeDoc, type: DocObjectType, list: ExchangeObject[]): void {
  switch (type) {
    case 'Episode': doc.episodes = list; return
    case 'Script': doc.scripts = list; return
    case 'SceneOccurrence': doc.sceneOccurrences = list; return
    case 'Character': doc.characters = list; return
    case 'Scene': doc.scenes = list; return
    case 'Prop': doc.props = list; return
    case 'Shot': doc.shots = list; return
    case 'Prompt': doc.prompts = list; return
    case 'Relationship': doc.relationships = list; return
    case 'Issue': doc.issues = list; return
    default: return
  }
}

/**
 * 同一文档/同一文件内的重复 ID 处理（TC-213 / TC-508 / TC-509）：
 *   - 内容一致 → 去重（warning 提示，不报 duplicate-id error）；
 *   - 内容不同 → 保留第一条，记为内部冲突（预览 action=conflict，带差异原因）。
 * Project 单例由 pushObject 处理，不在这里。
 */
export function collapseDuplicateObjects(doc: ExchangeDoc): InternalConflictMap {
  const conflicts: InternalConflictMap = new Map()
  for (const type of ['Episode', 'Script', 'SceneOccurrence', 'Character', 'Scene', 'Prop',
    'Shot', 'Prompt', 'Relationship', 'Issue'] as DocObjectType[]) {
    const list = objectsOf(doc, type)
    if (list.length < 2) continue
    const kept: ExchangeObject[] = []
    const first = new Map<string, ExchangeObject>()
    for (const obj of list) {
      const exists = first.get(obj.id)
      if (!exists) {
        first.set(obj.id, obj)
        kept.push(obj)
        continue
      }
      if (sameFields(exists.fields, obj.fields)) {
        doc.warnings.push({
          message: mainI18n.t('mainDocs.normalize.duplicateSameId', { type, id: obj.id }),
          objectType: type,
          objectId: obj.id,
        })
        continue
      }
      const fields = diffFields(exists.fields, obj.fields)
      const key = `${type}:${obj.id}`
      const list2 = conflicts.get(key) ?? []
      list2.push(mainI18n.t('mainDocs.normalize.internalConflict', {
        type,
        id: obj.id,
        fields: fields.join(mainI18n.t('mainDocs.common.listSeparator')),
      }))
      conflicts.set(key, list2)
    }
    if (kept.length !== list.length) setObjectsOf(doc, type, kept)
  }
  return conflicts
}
