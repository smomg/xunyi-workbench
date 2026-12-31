/**
 * 标准资料模板与说明文本（E14-A 的「可复制文本」）。
 *
 * 用途：
 *   - `guide.saveTemplate` 把 markdownTemplate() / jsonTemplate() 写成文件；
 *   - 资料中心「整理创作资料」弹窗的折叠区展示 fieldGuide() / idRules() / namingRules()。
 *
 * 全部正文逐条取自 E14-A《标准资料输入规范 V1.0》对应章节，不改写规则；
 * 只做「标题 + 章节内容」的排版。本文件不 import 任何模块（Node 自检可直读）。
 */

/** Markdown 模板：E14-A 10.2 推荐目录 + 10.3 解析规则 */
export function markdownTemplate(): string {
  return `# 标准资料 Markdown 模板（E14-A 10.2 / 10.3）

## 推荐目录（E14-A 10.2）

雨夜来信/
- manifest.json
- PROJECT_STATE.md
- project/project.md
- episodes/EP001.md
- scripts/SCRIPT_001.md
- characters/CHAR_001.md
- scenes/SCENE_001.md
- props/PROP_001.md
- scene_occurrences/EP001_OCC001.md
- shots/
- prompts/
- issues/
- provenance/

允许资料类别为空。

## Markdown 解析规则（E14-A 10.3）

1. 通过 Front Matter 识别 ID 和操作。
2. 正文使用约定字段标题或字段键值。
3. 不允许合并字段名的不同含义。
4. 未识别的字段必须提示。
5. 原始长文本应完整保留。
6. 增量更新必须明确操作类型。
7. 明确清空必须有专门标记，不能用普通空白替代。

Markdown 模板与字段字典保持一致。
`
}

/** JSON 模板：E14-A 11.3 顶层结构 */
export function jsonTemplate(): string {
  return `{
  "schema_version": "1.0",
  "package": {},
  "project": {},
  "episodes": [],
  "scripts": [],
  "scene_occurrences": [],
  "characters": [],
  "scenes": [],
  "props": [],
  "shots": [],
  "prompts": [],
  "issues": [],
  "provenance": [],
  "batches": [],
  "id_index": []
}
`
}

/** 字段字典：E14-A 第三章全文（字段标记 + 3.1–3.9） */
export function fieldGuide(): string {
  return `# 标准资料字段字典（E14-A 第三章）

字段标记：

- M：结构必填；
- O：可选；
- C：条件必填；
- S：由软件生成，不要求 AI 提供。

结构必填只代表建立记录所需的最低条件，不代表创作资料已经完整。

## 3.1 Project 项目

| 字段 | 类型 | 要求 | 说明 |
|---|---|---|---|
| project_id | string | M | 项目 ID |
| project_name | string | M | 项目名称 |
| project_type | string | O | 项目类型 |
| description | string | O | 项目简介 |
| visual_style | string | O | 视觉风格 |
| aspect_ratio | string | O | 画面比例 |
| language | string | O | 主要语言 |
| notes | string | O | 补充说明 |

## 3.2 Episode 分集

| 字段 | 类型 | 要求 | 说明 |
|---|---|---|---|
| episode_id | string | M | 分集 ID |
| episode_number | integer | M | 分集顺序 |
| episode_title | string | O | 分集标题 |
| summary | string | O | 分集简介 |
| estimated_duration | number | O | 预计时长 |
| notes | string | O | 补充说明 |

规则：
- episode_number 必须大于 0；
- 同一项目内不得重复；
- 调整顺序不改变 episode_id；
- 标题允许重复。

## 3.3 Script 剧本

| 字段 | 类型 | 要求 | 说明 |
|---|---|---|---|
| script_id | string | M | 剧本 ID |
| episode_id | string | C | 所属分集；项目级剧本可为空 |
| script_title | string | O | 剧本名称 |
| script_content | string | M | 完整原始文本 |
| content_format | string | S | 软件识别的内容格式 |
| source_name | string | O | 原始文件或资料名称 |
| notes | string | O | 补充说明 |

规则：
- 一个分集可以有多份剧本记录；
- 多个原始文件可以分别保存；
- 剧本原文必须保留；
- 只有场次资料时允许没有 Script；
- 不强制 AI 拆场；
- 不允许为了格式统一而删减原文。

## 3.4 SceneOccurrence 场次

| 字段 | 类型 | 要求 | 说明 |
|---|---|---|---|
| scene_occurrence_id | string | M | 场次 ID |
| episode_id | string | M | 所属分集 |
| scene_id | string | O | 关联固定场景 |
| scene_number | integer | O | 场次顺序 |
| time_of_day | string | O | 时间 |
| interior_exterior | string | O | 内景或外景 |
| location_description | string | O | 地点描述 |
| script_reference | object | O | 原始剧本位置引用 |
| notes | string | O | 补充说明 |

script_reference 建议结构：

- script_id；
- source_section；
- source_excerpt。

规则：
- 场次必须属于一个分集；
- 最多关联一个主要固定场景；
- 同一固定场景可被多个场次引用；
- 无法确认固定场景时允许 scene_id 为空；
- 场次资料不能覆盖原始剧本。

## 3.5 Character 角色

| 字段 | 类型 | 要求 | 说明 |
|---|---|---|---|
| character_id | string | M | 角色 ID |
| name | string | M | 角色名称 |
| aliases | array[string] | O | 别名、称谓 |
| gender | string | O | 性别 |
| age | string | O | 年龄描述 |
| identity | string | O | 身份 |
| appearance | string | O | 外貌 |
| clothing | string | O | 常规服装 |
| personality | string | O | 性格 |
| background | string | O | 背景 |
| relationships | array[object] | O | 人物关系 |
| notes | string | O | 补充说明 |

人物关系对象：

- relation_id：关系记录 ID；
- target_character_id：目标角色 ID；
- relationship：关系名称；
- description：关系说明。

规则：
- 年龄使用字符串，允许“约 26 岁”等自然语言；
- 外貌、服装、性格等不强制完整；
- 临时服装、伤情、表情等放在具体分镜；
- 别名不代表人物关系；
- 不确定是否同一人物时不得合并。

## 3.6 Scene 固定场景

| 字段 | 类型 | 要求 | 说明 |
|---|---|---|---|
| scene_id | string | M | 场景 ID |
| name | string | M | 场景名称 |
| location_type | string | O | 空间类型 |
| description | string | O | 场景描述 |
| fixed_elements | array[string] | O | 固定元素 |
| lighting | string | O | 常规光线特征 |
| visual_style | string | O | 视觉风格 |
| visual_prompt | string | O | 画面提示词；必须含参考机位与视角 |
| notes | string | O | 补充说明 |

规则：
- 描述采用自然语言；
- 不强制拆分墙面、家具等细节；
- 临时时间、天气、光照变化放在场次或分镜；
- 同一固定空间原则上复用 ID。
- visual_prompt 必须写「参考机位：空镜」和「视角：人眼高度，正面平视，标准广角，画面水平」；剧本没有明确调度时不写其他机位；只有剧本明确写反打、侧拍、俯视/仰视时，才写对应机位并在 notes 记依据。

## 3.7 Prop 道具

| 字段 | 类型 | 要求 | 说明 |
|---|---|---|---|
| prop_id | string | M | 道具 ID |
| name | string | M | 道具名称 |
| category | string | O | 道具类别 |
| description | string | O | 道具是什么、来历/用途；可含剧情作用 |
| special_features | string | O | 核心特征：道具自身固有、画面可见的外观属性 |
| visual_prompt | string | O | 核心特征的逐行视觉描述（外形/尺寸/材质/结构/表面/状态） |
| notes | string | O | 补充说明 |

规则：
- 核心特征按外形 / 轮廓、尺寸 / 比例、材质 / 颜色、结构 / 部件、表面工艺 / 纹理、状态 / 使用痕迹写，不适用则省略；
- 颜色、材质、尺寸可以合并在 visual_prompt，不强制拆成多列；
- 道具状态变化放在分镜；
- 同一道具跨分集出现时尽量复用 ID。

## 3.8 Shot 分镜

| 字段 | 类型 | 要求 | 说明 |
|---|---|---|---|
| shot_id | string | M | 分镜 ID |
| episode_id | string | M | 所属分集 |
| shot_number | integer | M | 镜头顺序 |
| scene_occurrence_id | string | O | 关联场次 |
| scene_id | string | O | 直接关联固定场景 |
| characters | array[string] | O | 角色 ID 集合 |
| props | array[string] | O | 道具 ID 集合 |
| shot_description | string | O | 镜头描述 |
| shot_size | string | O | 景别 |
| camera_angle | string | O | 拍摄角度 |
| camera_movement | string | O | 运镜 |
| character_action | string | O | 人物动作 |
| dialogue | string | O | 对白 |
| narration | string | O | 旁白 |
| duration | number | O | 镜头时长 |
| source_script_reference | object | O | 原始剧本引用 |
| notes | string | O | 补充说明 |

规则：
- 镜头必须属于一个分集；
- 可以关联场次，也可以直接关联固定场景；
- 可以关联多个角色和道具；
- shot_number 是顺序，不是 ID；
- 没有原始提示词不得自动补充；
- 分镜对白不覆盖剧本原文。

## 3.9 Prompt 提示词

| 字段 | 类型 | 要求 | 说明 |
|---|---|---|---|
| prompt_id | string | M | 提示词 ID |
| owner_type | string | M | 所属对象类型 |
| owner_id | string | M | 所属对象 ID |
| prompt_type | string | M | image 或 video |
| purpose | string | O | 使用目的 |
| content | string | M | 提示词原文 |
| notes | string | O | 补充说明 |

owner_type 允许：
- project；
- episode；
- character；
- scene；
- prop；
- shot。

约束：
- video 只允许关联 shot；
- 角色、场景、道具只允许关联 image；
- 项目和分集可关联 image；
- content 必须原样保存；
- 一个对象可以拥有多条 Prompt。
`
}

/** ID 规则：E14-A 第五章全文（5.1–5.5） */
export function idRules(): string {
  return `# 资料 ID 规则（E14-A 第五章）

## 5.1 基本原则

1. 每条资料具有稳定 ID。
2. 名称修改不改变 ID。
3. 顺序调整不改变 ID。
4. 删除或归档后的 ID 不得重新使用。
5. 已有合法外部 ID 优先保留。
6. AI 不得仅凭名称相似合并对象。
7. 软件是最终 ID 唯一性和占用状态的权威来源。

## 5.2 推荐 ID 格式

| 对象 | 推荐格式 |
|---|---|
| 项目 | PROJECT_001 |
| 分集 | EP001 |
| 剧本 | SCRIPT_001 |
| 角色 | CHAR_001 |
| 场景 | SCENE_001 |
| 道具 | PROP_001 |
| 场次 | EP001_OCC001 |
| 分镜 | EP001_SH001 |
| 提示词 | PROMPT_001 |
| 人物关系 | REL_001 |
| 关联记录 | LINK_001 |
| 待确认事项 | ISSUE_001 |
| 来源记录 | PROV_001 |
| 批次 | BATCH_001 |
| 资料包 | PACKAGE_001 |

## 5.3 ID 命名空间

建议所有对象 ID 在项目范围内统一检查唯一性。

不同对象可以使用不同前缀，但不能仅因前缀不同就忽略 ID 冲突。

关系记录和关联记录的 ID 由软件最终分配或验证。

AI 可以提出建议 ID，但不能保证 ID 一定可用。

## 5.4 外部 ID 兼容

用户已有其他工具产生的 ID 时：

- 原样保留；
- 记录外部来源；
- 检查项目内唯一性；
- 不要求用户批量改名。

如果发生重复 ID，应进入冲突处理。

## 5.5 ID 索引

ID_Index 至少记录：

- object_type；
- object_id；
- object_name；
- status。

status：
- active；
- archived；
- deleted；
- reserved。

ID_Index 是跨批次整理辅助信息，软件内部登记结果优先于 AI 提供的索引。

索引必须包含已删除、归档和预留 ID，避免重复分配。
`
}

/** 文件命名规则：E14-A 10.1（Markdown）+ 12.1（Excel） */
export function namingRules(): string {
  return `# 文件命名与格式规则（E14-A 10.1 / 12.1）

## 10.1 文件规范

- UTF-8 编码；
- 文件扩展名 .md；
- 每个资料对象原则上一份文件；
- 文件名可以使用 ID；
- 多行原文完整保留；
- 文件顶部使用 YAML Front Matter 保存交换元数据。

## 12.1 基本要求

- 文件扩展名 .xlsx；
- 第一行固定为字段名称；
- 一行一条资料记录；
- 不合并字段标题行；
- 不在数据区域插入说明行；
- 列顺序可以调整；
- 软件按字段名识别；
- ID 列设置为文本格式；
- 不使用颜色表达业务状态。
`
}
