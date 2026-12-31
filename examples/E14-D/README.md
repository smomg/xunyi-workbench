# E14-D《雨夜来信》基准示例包

本目录是 E14-D 标准资料基准示例包的实际文件版本，用于验证 Markdown / JSON / Excel 三种表达形式导入后得到同一份业务资料。

| 文件 | 作用 |
|---|---|
| `雨夜来信.json` | 机器可读的完整基准数据（对象、字段、关系、Issue） |
| `雨夜来信.md` | 人读 / AI 整理的 Markdown 表达（E14-A 章节结构） |
| `雨夜来信.xlsx` | 12 张工作表的 Excel 表达（沿用 `buildExcelTemplate()` 布局） |
| `README.md` | 本说明 |

三种格式由同一份数据生成，业务内容等价。等价性由 `app/tests/e14d-test.mjs`（源文件 `.cache/e14d-test.mjs`）自动断言。

## 基准计数

| 对象类型 | 数量 |
|---|---:|
| Project | 1 |
| Episode | 1 |
| Script | 1 |
| Character | 2（林晚、林母） |
| Scene | 2（林晚家客厅、母亲旧居） |
| Prop | 1（旧信封） |
| SceneOccurrence | 2 |
| Shot | 2（发现信封、打开信件） |
| Prompt | 3（角色图片、场景图片、镜头视频） |
| **普通业务对象合计** | **15** |
| CharacterRelation | 1（母女） |
| ShotCharacter | 2 |
| ShotProp | 1 |
| **关系合计** | **4** |
| Issue | 1（母亲旧居地理位置未明确） |
| **总计** | **20** |

## 三格式一致性

- 普通业务对象按「类型 + ID + 全部字段」比较，共 15 条。
- 关系按 E14-D 语义使用五字段（`relation_kind` + 两端 + `relation_type` + `description`）比较，共 4 条；关系不使用业务 ID。
- Issue 按五个业务字段（`description` / `reason` / `object_type` / `object_id` / `field`）比较，共 1 条；Issue 不使用业务 ID。
- 多行 `Script.content`、`aliases` 非空数组与空数组、临时 ID 引用、三种 Prompt `owner_type` 均单独断言。

运行：

```bat
node .cache/e14d-test.mjs
:: 或（复制到 app/tests 后）
node app/tests/e14d-test.mjs
```

## 与设计稿字段的缺口（不修改设计文档）

设计稿 `GPT讨论稿/标准资料基准示例包.txt` 的部分字段在当前 `app` 的 E14-A 字段字典 / Excel 模板中没有对应列。为保证三种格式解析结果严格一致，这些字段三格式均不承载，特此记录：

| 对象 | 设计稿字段 | 原因 |
|---|---|---|
| Scene | `interior_exterior`、`time_of_day`、`atmosphere` | `doc_scene` 无对应列，Excel 模板无列；场景时间信息改由 `SceneOccurrence.time_of_day` 承载 |
| Shot | `title`（发现信封 / 打开信件） | `doc_shot` 无 title 列，模板无列 |
| Shot | `environment` | `doc_shot` 无 environment 列，模板无列 |
| Episode | `project_id` | 单项目模型不存集到项目的引用列 |
| Script | `version_label` | `doc_script` 无版本标签列 |
| SceneOccurrence | `name`（雨夜回家 / 母亲旧居回忆） | E14-A 场次对象无 name 列，`buildExcelTemplate()` 的 SceneOccurrences 表不含该列 |

以下设计稿字段通过解析器既有别名映射保留（JSON/Markdown 用设计稿名，Excel 用库列名，解析后同名）：

| 设计稿字段 | 归一后字段 |
|---|---|
| `age_description` | `age` |
| `visual_description`（Scene） | `description` |
| `visual_features`（Prop） | `special_features` |
| `duration_seconds`（Shot） | `duration` |
| `sequence`（SceneOccurrence） | `scene_number` |
| `time_description`（SceneOccurrence） | `time_of_day` |
| `description`（SceneOccurrence） | `location_description` |
| `action`（Shot） | `character_action` |
| `episode_id` | `episode_biz_id` |
| `scene_id` | `scene_biz_id` |
| `scene_occurrence_id` | `scene_occurrence_biz_id` |
| `owner_id` | `owner_biz_id` |
| `object_id` | `object_biz_id` |
| `field` | `field_path` |

## Excel 结构

由 `app/src/main/doc-import/excelExport.ts` 的 `buildExcelTemplate()` 生成并追加数据行，共 12 张表：

`使用说明`、`Project`、`Episodes`、`Scripts`、`Characters`、`Scenes`、`Props`、`SceneOccurrences`、`Shots`、`Prompts`、`Relationships`、`Issues`。

- `Relationships` 使用 `id, relation_kind, source_id, target_id, relation_type, description` 六列（`id` 由现有模板提供但留空，关系不使用业务 ID）。
- `Issues` 保留五个业务字段，`id` 留空。
- 空白单元格表示未提供，不表示清空。

## 说明

- 文件中的 ID（如 `TMP_CHAR_001`、`TMP_SCENE_002`）是交换格式的临时 ID，导入时由软件分配正式 ID；解析器会把 `TMP_CHAR_*` 归一为 `TMP_CHARACTER_*`，三种格式一致。
- 关系与 Issue 没有业务 ID；解析器生成的内部交换 ID（`AUTO_REL_*` / `AUTO_ISSUE_*`）不参与三格式比较。
- 本包只覆盖基准故事，不包含独立资产包、增量更新包、同 ID 冲突包（E14-D 文档第 8–10 章），这些另作补充测试资料。
