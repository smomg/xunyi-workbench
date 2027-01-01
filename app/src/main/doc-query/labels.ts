/**
 * 资料中心查询 v1 —— 中文标签与取值格式。
 *
 * 只做“名字”和“显示层”的事，不碰 SQL：
 *   · 分类名 / 字段名一律中文（E14-A 的英文 key 只留在数据库与协议里）
 *   · 状态、格式、关系类别等枚举翻成界面读得懂的中文
 */

import type { DocCategory } from '@shared/ipc-contract'
import mainI18n from '../i18n.ts'
import { guideEnumDisplayValue } from '../doc-import/guide-en-values.ts'

function tr(key: string): string {
  return mainI18n.t(key as never) as string
}

function localizedMap<T extends string>(prefix: string, keys: readonly T[]): Record<T, string> {
  const out = {} as Record<T, string>
  for (const key of keys) {
    Object.defineProperty(out, key, {
      enumerable: true,
      get: () => tr(`${prefix}.${key}`),
    })
  }
  return out
}

/** 左侧分类的显示顺序（与界面设计稿 5.3 一致） */
export const CATEGORY_ORDER: readonly DocCategory[] = [
  'project',
  'episode',
  'script',
  'scene_occurrence',
  'character',
  'scene',
  'prop',
  'shot',
  'prompt',
  'relationship',
  'issue',
  'import',
]

export const CATEGORY_LABEL: Record<DocCategory, string> = localizedMap('docLabels.categories', CATEGORY_ORDER)

/** 对象类型中文名（列表「类型」列没更具体值时兜底） */
export const OBJECT_TYPE_LABEL: Record<string, string> = {
  get Project() { return mainI18n.t('docLabels.objectTypes.project') },
  get Episode() { return mainI18n.t('docLabels.objectTypes.episode') },
  get Script() { return mainI18n.t('docLabels.objectTypes.script') },
  get SceneOccurrence() { return mainI18n.t('docLabels.objectTypes.scene_occurrence') },
  get Character() { return mainI18n.t('docLabels.objectTypes.character') },
  get Scene() { return mainI18n.t('docLabels.objectTypes.scene') },
  get Prop() { return mainI18n.t('docLabels.objectTypes.prop') },
  get Shot() { return mainI18n.t('docLabels.objectTypes.shot') },
  get Prompt() { return mainI18n.t('docLabels.objectTypes.prompt') },
  get Relationship() { return mainI18n.t('docLabels.objectTypes.relationship') },
  get Issue() { return mainI18n.t('docLabels.objectTypes.issue') },
}

/** object_type 可能写成 Character / character / scene_occurrence，统一翻中文 */
export function objectTypeLabel(value: string | null | undefined): string {
  if (!value) return ''
  const normalized = value.toLowerCase().replace(/_/g, '')
  const key = normalized === 'sceneoccurrence' ? 'scene_occurrence' : normalized
  const path = `docLabels.objectTypes.${key}`
  return mainI18n.exists(path) ? tr(path) : value
}

export const FORMAT_LABEL: Record<string, string> = {
  md: 'Markdown',
  markdown: 'Markdown',
  json: 'JSON',
  xlsx: 'Excel',
}

export const IMPORT_STATUS_LABEL: Record<string, string> =
  localizedMap('docLabels.importStatuses', ['previewed', 'confirmed', 'cancelled'])

export const ISSUE_STATUS_LABEL: Record<string, string> =
  localizedMap('docLabels.issueStatuses', ['pending', 'confirmed', 'rejected'])

export const PROMPT_TYPE_LABEL: Record<string, string> =
  localizedMap('docLabels.promptTypes', ['image', 'video'])

export const RELATION_KIND_LABEL: Record<string, string> =
  localizedMap('docLabels.relationKinds', ['character_relation', 'asset_reference', 'shot_character', 'shot_prop'])

export const OWNER_TYPE_LABEL: Record<string, string> =
  localizedMap('docLabels.ownerTypes', ['project', 'episode', 'character', 'scene', 'prop', 'shot'])

/** 字段字典：顺序即详情面板的显示顺序。key 用 E14-A 的 snake_case。 */
export const FIELD_LABELS: Record<DocCategory, readonly (readonly [string, string])[]> = {
  project: [
    ['name', '项目名称'],
    ['project_type', '项目类型'],
    ['description', '项目简介'],
    ['visual_style', '视觉风格'],
    ['aspect_ratio', '画面比例'],
    ['language', '语言'],
    ['notes', '备注'],
    ['created_at', '创建时间'],
    ['updated_at', '更新时间'],
  ],
  episode: [
    ['episode_number', '集数'],
    ['title', '分集标题'],
    ['summary', '分集简介'],
    ['estimated_duration', '预估时长（秒）'],
    ['notes', '备注'],
    ['created_at', '创建时间'],
    ['updated_at', '更新时间'],
  ],
  script: [
    ['episode_biz_id', '所属分集'],
    ['title', '剧本标题'],
    ['content_format', '内容格式'],
    ['source_name', '来源文件'],
    ['content', '剧本正文'],
    ['content_hash', '内容指纹'],
    ['notes', '备注'],
    ['created_at', '创建时间'],
    ['updated_at', '更新时间'],
  ],
  scene_occurrence: [
    ['episode_biz_id', '所属分集'],
    ['scene_biz_id', '关联场景'],
    ['scene_number', '场次号'],
    ['name', '场次名称'],
    ['time_of_day', '时间'],
    ['interior_exterior', '内外景'],
    ['location_description', '地点描述'],
    ['script_reference', '剧本出处'],
    ['notes', '备注'],
    ['created_at', '创建时间'],
    ['updated_at', '更新时间'],
  ],
  character: [
    ['name', '角色名称'],
    ['aliases', '别名'],
    ['subject_type', '主体类型'],
    ['gender', '性别'],
    ['age', '年龄'],
    ['identity', '身份'],
    ['appearance', '外貌'],
    ['clothing', '服装'],
    ['personality', '性格'],
    ['background', '背景'],
    ['visual_prompt', '画面提示词'],
    ['notes', '备注'],
    ['created_at', '创建时间'],
    ['updated_at', '更新时间'],
  ],
  scene: [
    ['name', '场景名称'],
    ['location_type', '地点类型'],
    ['description', '场景描述'],
    ['fixed_elements', '固定元素'],
    ['lighting', '光线'],
    ['visual_style', '视觉风格'],
    ['visual_prompt', '画面提示词'],
    ['notes', '备注'],
    ['created_at', '创建时间'],
    ['updated_at', '更新时间'],
  ],
  prop: [
    ['name', '道具名称'],
    ['category', '道具类别'],
    ['description', '道具描述'],
    ['special_features', '特殊特征'],
    ['visual_prompt', '画面提示词'],
    ['notes', '备注'],
    ['contains_person', '画面人物'],
    ['created_at', '创建时间'],
    ['updated_at', '更新时间'],
  ],
  shot: [
    ['episode_biz_id', '所属分集'],
    ['scene_occurrence_biz_id', '所属场次'],
    ['scene_biz_id', '关联场景'],
    ['shot_number', '镜号'],
    ['shot_size', '景别'],
    ['camera_angle', '机位角度'],
    ['camera_movement', '镜头运动'],
    ['duration', '时长（秒）'],
    ['shot_description', '画面描述'],
    ['character_action', '人物动作'],
    ['dialogue', '台词'],
    ['narration', '旁白'],
    ['source_script_reference', '剧本出处'],
    ['notes', '备注'],
    ['created_at', '创建时间'],
    ['updated_at', '更新时间'],
  ],
  prompt: [
    ['owner_type', '归属类型'],
    ['owner_biz_id', '归属对象'],
    ['prompt_type', '提示词类型'],
    ['purpose', '用途'],
    ['content', '提示词内容'],
    ['notes', '备注'],
    ['created_at', '创建时间'],
    ['updated_at', '更新时间'],
  ],
  relationship: [
    ['relation_kind', '关系类别'],
    ['source_biz_id', '来源对象'],
    ['target_biz_id', '目标对象'],
    ['relation_type', '关系类型'],
    ['description', '关系说明'],
    ['created_at', '创建时间'],
  ],
  issue: [
    ['object_type', '对象类型'],
    ['object_biz_id', '关联对象'],
    ['field_path', '字段路径'],
    ['issue_type', '问题类型'],
    ['description', '问题描述'],
    ['reason', '原因'],
    ['original_content', '原始内容'],
    ['ai_suggestion', 'AI 建议'],
    ['status', '处理状态'],
    ['created_at', '创建时间'],
    ['updated_at', '更新时间'],
  ],
  import: [
    ['file_name', '文件名'],
    ['file_format', '文件格式'],
    ['import_mode', '导入方式'],
    ['status', '状态'],
    ['schema_version', '结构版本'],
    ['file_hash', '文件指纹'],
    ['summary_json', '预览统计'],
    ['created_at', '导入时间'],
    ['confirmed_at', '确认时间'],
  ],
}

/** 字段显示名（含系统字段）；未知 key 回退中文静态表 / key 本身。 */
export function fieldLabel(category: DocCategory, key: string): string {
  const path = `docLabels.fields.${category}.${key}`
  if (mainI18n.exists(path)) return tr(path)
  return FIELD_LABELS[category]?.find(([k]) => k === key)?.[1] ?? key
}

/** 详情顶部对象类型名。 */
export function docTypeLabel(category: DocCategory): string {
  const path = `docLabels.objectTypes.${category}`
  return mainI18n.exists(path) ? tr(path) : category
}

/** 列表字段的展示分隔符。 */
export function listSeparator(): string {
  return mainI18n.language === 'en-US' ? ', ' : '、'
}

export function containsPersonLabel(value: string): string {
  const path = `docFields.options.contains_person.${value}`
  return mainI18n.exists(path) ? tr(path) : value
}

export function subjectTypeLabel(value: string): string {
  const path = `docFields.options.subject_type.${value}`
  return mainI18n.exists(path) ? tr(path) : value
}

export function importModeLabel(value: string): string {
  const path = `docLabels.importModes.${value}`
  return mainI18n.exists(path) ? tr(path) : value
}

export function summaryLabel(key: string): string {
  const path = `docLabels.summary.${key}`
  return mainI18n.exists(path) ? tr(path) : key
}

/**
 * 枚举显示：英文界面把已入库的中文规范枚举（景别 / 机位 / 运镜 / 时间 / 内外景）
 * 显示成英文；中文默认与未知值原样返回。
 */
export function guideEnumLabel(field: string, value: string | null | undefined): string {
  const raw = value ?? ''
  return guideEnumDisplayValue(field, raw, mainI18n.language)
}

/** 对象类型列表行的「类型」列：能更具体就具体，否则用对象名 */
export function promptTypeLabel(v: string | null): string {
  if (!v) return mainI18n.t('docLabels.defaults.prompt')
  return PROMPT_TYPE_LABEL[v] ?? v
}

export function relationTypeLabel(kind: string | null, relationType: string | null): string {
  if (relationType && relationType.trim()) return relationType.trim()
  if (!kind) return mainI18n.t('docLabels.defaults.relationship')
  return RELATION_KIND_LABEL[kind] ?? kind
}

export function issueStatusLabel(status: string | null): string {
  if (!status) return mainI18n.t('docLabels.defaults.issuePending')
  return ISSUE_STATUS_LABEL[status] ?? status
}

export function importStatusLabel(status: string | null): string {
  if (!status) return mainI18n.t('docLabels.defaults.unknown')
  return IMPORT_STATUS_LABEL[status] ?? status
}

export function formatLabel(format: string | null): string {
  if (!format) return mainI18n.t('docLabels.defaults.unknownFormat')
  return FORMAT_LABEL[format.toLowerCase()] ?? format
}

/** 截短：列表不展开长文本 */
export function cut(text: string | null | undefined, max = 40): string {
  const s = (text ?? '').trim()
  if (!s) return ''
  return s.length > max ? s.slice(0, max) + '…' : s
}

/** 毫秒时间戳 → 本地时间字符串；非法值原样返回 */
export function formatTime(value: unknown): string {
  if (value === null || value === undefined || value === '') return ''
  const n = Number(value)
  if (!Number.isFinite(n)) return String(value)
  try {
    return new Date(n).toLocaleString()
  } catch {
    return String(value)
  }
}

const JSON_ARRAY_FIELDS = new Set(['aliases', 'fixed_elements'])
const JSON_OBJECT_FIELDS = new Set(['script_reference', 'source_script_reference'])
const TIME_FIELDS = new Set(['created_at', 'updated_at', 'confirmed_at'])
const STATUS_FIELDS = new Set(['status'])

function tryParseJson(text: string): unknown {
  const s = text.trim()
  if (!s || (s[0] !== '[' && s[0] !== '{')) return undefined
  try {
    return JSON.parse(s)
  } catch {
    return undefined
  }
}

/** 详情取值：JSON / 时间 / 枚举统一成可读字符串；空值返回 ''（上层跳过） */
export function renderValue(key: string, raw: unknown): string {
  if (raw === null || raw === undefined) return ''
  if (TIME_FIELDS.has(key)) return formatTime(raw)
  if (STATUS_FIELDS.has(key)) {
    const s = String(raw)
    return ISSUE_STATUS_LABEL[s] ?? IMPORT_STATUS_LABEL[s] ?? s
  }
  if (typeof raw === 'string') {
    if (JSON_ARRAY_FIELDS.has(key)) {
      const parsed = tryParseJson(raw)
      if (Array.isArray(parsed)) return parsed.map((x) => String(x)).join(listSeparator())
    }
    if (JSON_OBJECT_FIELDS.has(key)) {
      const parsed = tryParseJson(raw)
      if (parsed !== undefined) return JSON.stringify(parsed)
    }
    return raw
  }
  if (Array.isArray(raw)) return raw.map((x) => String(x)).join(listSeparator())
  if (typeof raw === 'object') return JSON.stringify(raw)
  return String(raw)
}
