/**
 * 资料中心「可编辑字段」字典 —— Renderer 与 Main 共用（纯数据，不含 node: 依赖）。
 *
 * 依据 E14-A《标准资料输入规范》的对象字段：
 *   - key 一律是数据库列名（snake_case），Main 直接按列写表；
 *   - **不含系统字段**（biz_id / created_at / updated_at / content_hash）与
 *     自动分配字段（shot_number 由系统按集分配）；
 *   - `required` 与 doc-import/validate.ts 的 E14-A 必填规则一一对应；
 *   - `ref` 表示这一列存的是别的对象的 biz_id，界面用下拉选对象；
 *     `refFrom` 表示目标分类由同一行里另一个字段的值决定（owner_type / relation_kind /
 *     object_type），值本身就是资料分类名，`relationEndCategory` 负责关系两端的映射；
 *   - `options` 是枚举列的合法值（存原始英文值，显示另配 label）。
 */

import type { DocCategory } from './ipc-contract'

export interface EditField {
  /** 数据库列名 */
  key: string
  /** 界面显示的中文名（与 doc-query/labels.ts 的 FIELD_LABELS 保持一致） */
  label: string
  /** E14-A 必填 */
  required?: boolean
  /** 长文本（多行文本框） */
  multiline?: boolean
  /** 数值列（入库时转 number，空串 → null） */
  numeric?: boolean
  /** 引用字段：目标分类固定 */
  ref?: DocCategory
  /** 引用字段：目标分类由这个字段的值决定（同行的列名） */
  refFrom?: string
  /** 枚举列：合法值 */
  options?: readonly string[]
  /** 列表文本列（库里存 JSON 数组，界面用「、」分隔） */
  listText?: boolean
  /** 枚举值的显示名 */
  optionLabels?: Record<string, string>
  /** 存库时的兜底值：界面传空串时写入该值（而不是 NULL） */
  defaultValue?: string
}

const STATUS_OPTIONS = ['pending', 'confirmed', 'rejected'] as const
const STATUS_LABELS: Record<string, string> = {
  pending: '待确认',
  confirmed: '已确认',
  rejected: '已忽略',
}

const OWNER_TYPES = ['project', 'episode', 'character', 'scene', 'prop', 'shot'] as const
const OWNER_LABELS: Record<string, string> = {
  project: '项目',
  episode: '分集',
  character: '角色',
  scene: '场景',
  prop: '道具',
  shot: '镜头',
}

const PROMPT_TYPES = ['image', 'video'] as const
const PROMPT_LABELS: Record<string, string> = {
  image: '图片提示词',
  video: '视频提示词',
}

/** 道具画面人物显式声明（doc_prop.contains_person）的合法值与中文说明 */
export const CONTAINS_PERSON_OPTIONS = ['none', 'unnamed', 'character'] as const
export const CONTAINS_PERSON_LABEL: Record<string, string> = {
  none: '无人',
  unnamed: '无名人物',
  character: '已建角色',
}

/** 角色主体类型（doc_character.subject_type）的合法值与中文说明 */
export const SUBJECT_TYPE_OPTIONS = ['human', 'animal', 'object'] as const
export const SUBJECT_TYPE_LABEL: Record<string, string> = {
  human: '人',
  animal: '动物',
  object: '物体',
}

/** 关系四类的显示名（relation_kind 不在可编辑字段里，创建时默认 character_relation） */
export const RELATION_KIND_LABEL: Record<string, string> = {
  character_relation: '角色关系',
  asset_reference: '道具引用角色',
  shot_character: '镜头角色',
  shot_prop: '镜头道具',
}

/** prompt.owner_type / issue.object_type 的值 → 资料分类（值就是分类名） */
export function categoryOfObjectType(value: string | null | undefined): DocCategory | null {
  const v = (value ?? '').trim().toLowerCase().replace(/_/g, '')
  const map: Record<string, DocCategory> = {
    project: 'project',
    episode: 'episode',
    script: 'script',
    sceneoccurrence: 'scene_occurrence',
    character: 'character',
    scene: 'scene',
    prop: 'prop',
    shot: 'shot',
    prompt: 'prompt',
    relationship: 'relationship',
    issue: 'issue',
  }
  return map[v] ?? null
}

/**
 * 关系两端的资料分类。
 * character_relation：角色 ↔ 角色；asset_reference：道具 → 角色；
 * shot_character：镜头 → 角色；shot_prop：镜头 → 道具。
 */
export function relationEndCategory(
  kind: string | null | undefined,
  end: 'source' | 'target',
): DocCategory {
  if (kind === 'asset_reference') return end === 'source' ? 'prop' : 'character'
  if (kind === 'shot_character') return end === 'source' ? 'shot' : 'character'
  if (kind === 'shot_prop') return end === 'source' ? 'shot' : 'prop'
  return 'character'
}

export const EDIT_FIELDS: Record<DocCategory, EditField[]> = {
  project: [
    { key: 'name', label: '项目名称', required: true },
    { key: 'project_type', label: '项目类型' },
    { key: 'description', label: '项目简介', multiline: true },
    { key: 'visual_style', label: '视觉风格' },
    { key: 'aspect_ratio', label: '画面比例' },
    { key: 'language', label: '语言' },
    { key: 'notes', label: '备注', multiline: true },
  ],
  episode: [
    { key: 'episode_number', label: '集数', required: true, numeric: true },
    { key: 'title', label: '分集标题' },
    { key: 'summary', label: '分集简介', multiline: true },
    { key: 'estimated_duration', label: '预估时长（秒）', numeric: true },
    { key: 'notes', label: '备注', multiline: true },
  ],
  script: [
    { key: 'episode_biz_id', label: '所属分集', ref: 'episode' },
    { key: 'title', label: '剧本标题' },
    { key: 'content_format', label: '内容格式' },
    { key: 'source_name', label: '来源文件' },
    { key: 'content', label: '剧本正文', required: true, multiline: true },
    { key: 'notes', label: '备注', multiline: true },
  ],
  scene_occurrence: [
    { key: 'episode_biz_id', label: '所属分集', required: true, ref: 'episode' },
    { key: 'scene_biz_id', label: '关联场景', ref: 'scene' },
    { key: 'scene_number', label: '场次号', numeric: true },
    // 迁移 32：场次自带名称；文档未规定必填 → 选填（没有时界面回退编号）
    // 注意：E14-A 的场次字段**没有** name —— Excel 模板/导出不给这一列（见
    // doc-import/excelExport.ts）；这里保留是因为界面要能改名、导入仍接受 name
    { key: 'name', label: '场次名称' },
    { key: 'time_of_day', label: '时间' },
    { key: 'interior_exterior', label: '内外景' },
    { key: 'location_description', label: '地点描述', multiline: true },
    { key: 'notes', label: '备注', multiline: true },
  ],
  character: [
    { key: 'name', label: '角色名称', required: true },
    { key: 'aliases', label: '别名', listText: true },
    {
      key: 'subject_type',
      label: '主体类型',
      options: SUBJECT_TYPE_OPTIONS,
      optionLabels: SUBJECT_TYPE_LABEL,
      defaultValue: 'human',
    },
    { key: 'gender', label: '性别' },
    { key: 'age', label: '年龄' },
    { key: 'identity', label: '身份' },
    { key: 'appearance', label: '外貌', multiline: true },
    { key: 'clothing', label: '服装', multiline: true },
    { key: 'personality', label: '性格', multiline: true },
    { key: 'background', label: '背景', multiline: true },
    { key: 'visual_prompt', label: '画面提示词', multiline: true },
    { key: 'notes', label: '备注', multiline: true },
  ],
  scene: [
    { key: 'name', label: '场景名称', required: true },
    { key: 'location_type', label: '地点类型' },
    { key: 'description', label: '场景描述', multiline: true },
    { key: 'fixed_elements', label: '固定元素', listText: true },
    { key: 'lighting', label: '光线' },
    { key: 'visual_style', label: '视觉风格' },
    { key: 'visual_prompt', label: '画面提示词', multiline: true },
    { key: 'notes', label: '备注', multiline: true },
  ],
  prop: [
    { key: 'name', label: '道具名称', required: true },
    { key: 'category', label: '道具类别' },
    { key: 'description', label: '道具描述', multiline: true },
    { key: 'special_features', label: '特殊特征', multiline: true },
    { key: 'visual_prompt', label: '画面提示词', multiline: true },
    { key: 'notes', label: '备注', multiline: true },
    {
      key: 'contains_person',
      label: '画面人物',
      options: CONTAINS_PERSON_OPTIONS,
      optionLabels: CONTAINS_PERSON_LABEL,
    },
  ],
  shot: [
    { key: 'episode_biz_id', label: '所属分集', required: true, ref: 'episode' },
    { key: 'scene_occurrence_biz_id', label: '所属场次', ref: 'scene_occurrence' },
    { key: 'scene_biz_id', label: '关联场景', ref: 'scene' },
    { key: 'shot_size', label: '景别' },
    { key: 'camera_angle', label: '机位角度' },
    { key: 'camera_movement', label: '镜头运动' },
    { key: 'duration', label: '时长（秒）', numeric: true },
    { key: 'shot_description', label: '画面描述', multiline: true },
    { key: 'character_action', label: '人物动作', multiline: true },
    { key: 'dialogue', label: '台词', multiline: true },
    { key: 'narration', label: '旁白', multiline: true },
    { key: 'notes', label: '备注', multiline: true },
  ],
  prompt: [
    {
      key: 'owner_type',
      label: '归属类型',
      required: true,
      options: OWNER_TYPES,
      optionLabels: OWNER_LABELS,
    },
    { key: 'owner_biz_id', label: '归属对象', required: true, refFrom: 'owner_type' },
    {
      key: 'prompt_type',
      label: '提示词类型',
      required: true,
      options: PROMPT_TYPES,
      optionLabels: PROMPT_LABELS,
    },
    { key: 'purpose', label: '用途' },
    { key: 'content', label: '提示词内容', required: true, multiline: true },
    { key: 'notes', label: '备注', multiline: true },
  ],
  relationship: [
    // relation_kind 不在可编辑字段里：新建关系默认 character_relation（角色 ↔ 角色）
    { key: 'source_biz_id', label: '来源对象', required: true, refFrom: 'relation_kind' },
    { key: 'target_biz_id', label: '目标对象', required: true, refFrom: 'relation_kind' },
    { key: 'relation_type', label: '关系类型' },
    { key: 'description', label: '关系说明', multiline: true },
  ],
  issue: [
    // 库里列名是 object_biz_id / field_path（设计文字里的 object_id / field 是同一件事）
    { key: 'description', label: '问题描述', required: true, multiline: true },
    { key: 'reason', label: '原因', required: true, multiline: true },
    {
      key: 'object_type',
      label: '对象类型',
      options: OWNER_TYPES,
      optionLabels: OWNER_LABELS,
    },
    { key: 'object_biz_id', label: '关联对象', refFrom: 'object_type' },
    { key: 'field_path', label: '字段路径' },
    {
      key: 'status',
      label: '处理状态',
      options: STATUS_OPTIONS,
      optionLabels: STATUS_LABELS,
    },
  ],
  /** 导入记录不可编辑（它记的是导入过程，不是业务资料） */
  import: [],
}

/** 某一类能不能新增 / 编辑 / 删除 */
export function isEditableCategory(category: DocCategory): boolean {
  return EDIT_FIELDS[category].length > 0
}

/**
 * 表格「名称」列就地编辑只改**显示名字段**（任务 5b / 功能设计 5.4）。
 *
 * 只开 EDIT_FIELDS 里真实存在、且确属「名称 / 编号」的列：
 *   · 角色 / 场景 / 道具 → name
 *   · 分集 → title（分集的显示名；episode_number 是编号，不在这里改）
 *   · 场次 → name（迁移 32 加的场次名；没有时列表回退到编号）
 *   · 剧本 / 镜头 → **不开**：剧本 title 任务清单没列；镜头的显示名是 shot_number，
 *     它是系统按集分配的编号（doc-fields 顶注明确「不含自动分配字段」），文档未规定可改。
 *
 * 注意：当前 UI-05 分类栏只有 剧本 / 角色 / 场景 / 道具 / 分镜（没有分集 / 场次），
 * 所以分集 / 场次这两条映射先就位，等列表出现这两类时自动生效。
 */
export const QUICK_EDIT_FIELD: Partial<Record<DocCategory, string>> = {
  character: 'name',
  scene: 'name',
  prop: 'name',
  episode: 'title',
  scene_occurrence: 'name',
}

/** 这一类在表格里双击名称时改哪一列；null = 不提供就地编辑 */
export function quickEditFieldOf(category: DocCategory): string | null {
  return QUICK_EDIT_FIELD[category] ?? null
}

/** 一类资料的必填列（Main 的字段校验用，不在两处各写一遍） */
export function requiredFieldsOf(category: DocCategory): string[] {
  return EDIT_FIELDS[category].filter((f) => f.required).map((f) => f.key)
}

/** 按 key 找字段定义 */
export function editFieldOf(category: DocCategory, key: string): EditField | undefined {
  return EDIT_FIELDS[category].find((f) => f.key === key)
}
