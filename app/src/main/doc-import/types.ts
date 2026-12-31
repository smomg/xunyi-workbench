/**
 * 资料导入内核 v1 —— 交换模型与预览模型。
 *
 * 交换模型（ExchangeDoc）是 JSON / Markdown 解析器的**共同产物**：
 * 解析阶段只做"形状归一"，业务校验在 validate，落库在 commit。
 * 外部临时 ID（TMP_…）一直保留到 commit 才换成正式 ID。
 */

/** 11 类资料对象。Project 单例，其余是数组。 */
export type DocObjectType =
  | 'Project'
  | 'Episode'
  | 'Script'
  | 'Scene'
  | 'SceneOccurrence'
  | 'Character'
  | 'Prop'
  | 'Shot'
  | 'Prompt'
  | 'Relationship'
  | 'Issue'

/** 落库/建表的顺序：被引用的类型排在前面。 */
export const OBJECT_ORDER: readonly DocObjectType[] = [
  'Project',
  'Episode',
  'Script',
  'Scene',
  'SceneOccurrence',
  'Character',
  'Prop',
  'Shot',
  'Prompt',
  'Relationship',
  'Issue',
]

/** 一个外部对象。`id` 是交换格式里的 ID（TMP_… 或正式 ID）。 */
export interface ExchangeObject {
  type: DocObjectType
  id: string
  /** 已归一的字段（snake_case）；缺失/""/null 的键**不出现** */
  fields: Record<string, unknown>
}

/**
 * 解析阶段记录的一条问题。
 *
 * 解析器只负责"尽量定位"：能确定对象/字段就带上，多文件合并时再补文件名。
 * 预览层（buildPreview）把它转成检查结果页的 ImportIssueDraft：
 * warning → level=warning；error（结构错误，如未闭合围栏）→ level=error 并阻断该对象。
 */
export interface ParseIssue {
  message: string
  objectType?: DocObjectType
  objectId?: string
  fieldPath?: string
  /** 多文件合并时由 mergeDocs 补上来源文件 */
  fileName?: string
}

export interface ExchangeDocMeta {
  format: 'md' | 'json' | 'xlsx'
  fileName?: string
  fileHash?: string
  /** YAML Front Matter / JSON 里的文档 id */
  documentId?: string
  /** YAML Front Matter 的 operation（full / incremental / clear） */
  operation?: string
  /** E-34：clear 操作的清空类型声明（YAML 原样；由 clear.ts 解析） */
  clearTypes?: string
  /** E-34：clear 操作的清空 ID 声明（YAML 原样；由 clear.ts 解析） */
  clearIds?: string
}

/**
 * 清空范围（E-34）：`types` 为空 = 按 ID 反查；`ids` 为空 = 清空类型下全部存活资料。
 * 规范化为 DocObjectType 与原始业务 ID，不在这里查库。
 */
export interface ClearScope {
  types: DocObjectType[]
  ids: string[]
}

export interface ExchangeDoc {
  project: ExchangeObject | null
  episodes: ExchangeObject[]
  scripts: ExchangeObject[]
  sceneOccurrences: ExchangeObject[]
  characters: ExchangeObject[]
  scenes: ExchangeObject[]
  props: ExchangeObject[]
  shots: ExchangeObject[]
  prompts: ExchangeObject[]
  relationships: ExchangeObject[]
  issues: ExchangeObject[]
  /** 根节点是否出现在源文件里（缺失 = 本次未提供，空数组 = 明确空） */
  provided: Record<string, boolean>
  meta: ExchangeDocMeta
  /** 解析告警（未知字段、类型错误、公式、超长文本…）：预览里按 warning 展示 */
  warnings: ParseIssue[]
  /** 解析阶段的结构性错误（如未闭合围栏）：预览里按 error 展示并阻断对应对象 */
  errors: ParseIssue[]
}

export type PreviewAction = 'create' | 'update' | 'skip' | 'conflict' | 'clear' | 'error'

export interface PreviewField {
  path: string
  before?: string
  after?: string
  reason?: string
}

export interface PreviewItem {
  objectType: DocObjectType
  /** 交换文件里的 ID（临时或正式） */
  objectId: string
  action: PreviewAction
  fields: PreviewField[]
  issues: string[]
  /** create 时分配的正式 ID 提示（commit 前不写库） */
  plannedId?: string
}

export interface PreviewSummary {
  total: number
  create: number
  update: number
  skip: number
  conflict: number
  clear: number
  error: number
}

export interface PreviewResult {
  packageId: number
  items: PreviewItem[]
  summary: PreviewSummary
}

/** 用户逐条选择；不传 = 采用默认策略（create/update 采用，conflict/clear 保留旧值） */
export type ImportChoiceAction = 'apply' | 'keep' | 'skip' | 'clear' | 'asNew'

export interface ImportChoice {
  objectType: DocObjectType
  objectId: string
  action: ImportChoiceAction
}

export interface ImportOptions {
  mode?: 'full' | 'incremental'
  choices?: ImportChoice[]
  /** 预览时不写 package（调试用）；正式 API 不用 */
  dryRun?: boolean
}

/** 问题等级（UI-05 §10.2）：error 阻止提交该项；warning 需用户确认；info 直接继续 */
export type ImportIssueLevel = 'error' | 'warning' | 'info'

/** 检查结果页的一条问题 */
export interface ImportIssueDraft {
  fileName: string
  /** 资料分类（script / character / …）；文件级问题留空 */
  category?: string
  objectBizId?: string
  level: ImportIssueLevel
  fieldPath?: string
  message: string
}

/** 批次里的一个原始文件（复制 + 解析的结果） */
export interface ImportFileDraft {
  fileName: string
  format: string
  size: number
  status: 'parsed' | 'failed'
  /** 项目根下的 POSIX 相对路径；null = 复制失败 */
  storedRelPath: string | null
  objectCount: number
  message?: string
}

export interface ImportDetail {
  objectType: DocObjectType
  objectId: string
  action: PreviewAction | 'keep' | 'skip'
  message?: string
}

export interface ImportReport {
  packageId: number
  created: number
  updated: number
  skipped: number
  conflicts: number
  errors: number
  issues: number
  details: ImportDetail[]
}

/** 与 doc_* 表比对时需要的目标表定义（preview 与 commit 共用） */
export interface TableSpec {
  table: string
  /** 业务 ID 列：Project 用 id=1，其他用 biz_id */
  keyColumn: string
  /** 允许写入的列（不含 biz_id / 时间戳） */
  columns: readonly string[]
  /** 以 JSON 文本存的列 */
  jsonColumns: readonly string[]
}

export const TABLE_SPEC: Record<DocObjectType, TableSpec> = {
  Project: {
    table: 'doc_project_info',
    keyColumn: 'biz_id',
    columns: [
      'name', 'project_type', 'description', 'visual_style', 'aspect_ratio', 'language', 'notes',
    ],
    jsonColumns: [],
  },
  Episode: {
    table: 'doc_episode',
    keyColumn: 'biz_id',
    columns: ['episode_number', 'title', 'summary', 'estimated_duration', 'notes'],
    jsonColumns: [],
  },
  Script: {
    table: 'doc_script',
    keyColumn: 'biz_id',
    columns: ['episode_biz_id', 'title', 'content', 'content_hash', 'content_format', 'source_name', 'notes'],
    jsonColumns: [],
  },
  Scene: {
    table: 'doc_scene',
    keyColumn: 'biz_id',
    columns: ['name', 'location_type', 'description', 'fixed_elements', 'lighting', 'visual_style', 'visual_prompt', 'notes'],
    jsonColumns: ['fixed_elements'],
  },
  SceneOccurrence: {
    table: 'doc_scene_occurrence',
    keyColumn: 'biz_id',
    columns: [
      'episode_biz_id', 'scene_biz_id', 'scene_number', 'name', 'time_of_day',
      'interior_exterior', 'location_description', 'script_reference', 'notes',
    ],
    jsonColumns: ['script_reference'],
  },
  Character: {
    table: 'doc_character',
    keyColumn: 'biz_id',
    columns: [
      'name', 'aliases', 'subject_type', 'gender', 'age', 'identity', 'appearance',
      'clothing', 'personality', 'background', 'visual_prompt', 'notes',
    ],
    jsonColumns: ['aliases'],
  },
  Prop: {
    table: 'doc_prop',
    keyColumn: 'biz_id',
    columns: [
      'name', 'category', 'description', 'special_features', 'visual_prompt', 'notes',
      'contains_person',
    ],
    jsonColumns: [],
  },
  Shot: {
    table: 'doc_shot',
    keyColumn: 'biz_id',
    columns: [
      'episode_biz_id', 'scene_occurrence_biz_id', 'scene_biz_id', 'shot_number',
      'shot_description', 'shot_size', 'camera_angle', 'camera_movement',
      'character_action', 'dialogue', 'narration', 'duration',
      'source_script_reference', 'notes',
    ],
    jsonColumns: ['source_script_reference'],
  },
  Prompt: {
    table: 'doc_prompt',
    keyColumn: 'biz_id',
    columns: ['owner_type', 'owner_biz_id', 'prompt_type', 'purpose', 'content', 'notes'],
    jsonColumns: [],
  },
  Relationship: {
    table: 'doc_relationship',
    keyColumn: 'biz_id',
    columns: ['relation_kind', 'source_biz_id', 'target_biz_id', 'relation_type', 'description'],
    jsonColumns: [],
  },
  Issue: {
    table: 'doc_issue',
    keyColumn: 'biz_id',
    columns: [
      'object_type', 'object_biz_id', 'field_path', 'issue_type',
      'description', 'reason', 'original_content', 'ai_suggestion', 'status',
    ],
    jsonColumns: [],
  },
}

/** 预览/提交过程中记录的"临时 ID → 正式 ID"映射键 */
export function mapKey(type: DocObjectType, id: string): string {
  return `${type}:${id}`
}

/** 对象类型 → 资料分类（与 `doc_version.object_category`、`doc.versions` 一致） */
export const CATEGORY_OF_TYPE: Record<DocObjectType, string> = {
  Project: 'project',
  Episode: 'episode',
  Script: 'script',
  SceneOccurrence: 'scene_occurrence',
  Character: 'character',
  Scene: 'scene',
  Prop: 'prop',
  Shot: 'shot',
  Prompt: 'prompt',
  Relationship: 'relationship',
  Issue: 'issue',
}

/** 一个交换文档里某类型的对象列表（Project 单例也按数组返回） */
export function objectsOf(doc: ExchangeDoc, type: DocObjectType): ExchangeObject[] {
  switch (type) {
    case 'Project': return doc.project ? [doc.project] : []
    case 'Episode': return doc.episodes
    case 'Script': return doc.scripts
    case 'Scene': return doc.scenes
    case 'SceneOccurrence': return doc.sceneOccurrences
    case 'Character': return doc.characters
    case 'Prop': return doc.props
    case 'Shot': return doc.shots
    case 'Prompt': return doc.prompts
    case 'Relationship': return doc.relationships
    case 'Issue': return doc.issues
  }
}
