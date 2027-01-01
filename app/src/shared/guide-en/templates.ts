// English Guide Package templates for v2.3.9 provisional.
// Translated from src/shared/guide-templates.ts. The Chinese tokens in these
// templates are literal validator keywords, enum values, or field-label
// markers used by validate.py and the workbench importer; keep them verbatim
// when editing the templates. The two exports below are the English baseline
// and episode format samples and are intended to be imported together.

export const V23_BASELINE_TEMPLATE_EN = String.raw`# 03 Template · Shared Baseline (共享基线) v2.3.9 provisional (format sample; directly editable)

> **This file is not a script and contains no script content.** Characters, scenes, and props are placeholder examples (角色A, 场景A, 道具A); they only demonstrate how fields are filled in and how anchors are written. When using this template, replace this entire block with your own script materials.
> **Example values must be neutral**: they must not be taken from any character, prop, scene, or visual positioning in a script in production; the test is 10 or more consecutive characters overlapping a field of that project.
> Script text appears only in an episode file's Scripts.content; the baseline never contains the script, scenes, or shots. This sample passes validate.py.
>
> **Validator literal-keyword note:** The Chinese tokens in this English template are literal keywords, enum values, or marker phrases checked by validate.py. When you edit the template, keep them exactly as printed. In particular: the exact inventory table title is 「实物盘点表（不导入）」; the required scope records are 「建库范围：无需（依据：…）」 and 「建库范围确认：…｜用户原话：…」; Project.notes must carry 「视觉定位确认记录」 and the Q1–Q5 line format with the labels 题目 / 候选 / 用户选择 / 用户原话; the inference marker in notes is 「视觉设定为推定，待用户确认」; the scene visual_prompt keys are 「参考机位：空镜」 and 「视角：人眼高度，正面平视，标准广角，画面水平」; scene anchors must contain the literal tokens 「材质」, 「光线」, 「比例 / 尺度」, and 「一致性」; prop anchors must contain 「光线」, 「视角」, 「比例 / 尺度」, and 「一致性」; the six prop visual_prompt labels 外形 / 轮廓, 尺寸 / 比例, 材质 / 颜色, 结构 / 部件, 表面工艺 / 纹理, 状态 / 使用痕迹 are fixed and must be written in Chinese; visual_prompt detail names (头发, 面部, 气质, 材质, and so on) must use Chinese names; subject_type, contains_person, time_of_day, interior_exterior, shot_size, camera_angle, and camera_movement take the enum values shown here; 「真人实拍风险告知」 and 「已知悉」 are the R-56 risk-record keywords. Do not translate or reword these literals.

## Project
### TMP_PROJECT_001
name: 示例项目名
project_type: <fill in the project type confirmed by the user>
description: Example summary: one sentence on the main event chain; do not write emotional judgments or copy dialogue.
visual_style: <paste the visual-positioning summary confirmed in 01 Section 2 verbatim; do not use an unconfirmed example value>
aspect_ratio: <fill in the aspect ratio confirmed by the user, e.g. 9:16 / 16:9 / 1:1 / 4:5 / 2.35:1>
language: 普通话
notes: 视觉定位摘要（YYYY-MM-DD，用户原话：“<user's exact words at confirmation>”）：画面比例 …；视觉表现形式 …；美术风格 …；影像质感 …；色彩与光影 …；镜头语言 …。Repeat verbatim; do not rewrite (when a code name / abbreviation is used, copy the original words verbatim and then list the expanded summary separately; the expanded result must be confirmed by the user repeating it back).
代号展开复述确认（YYYY-MM-DD，用户原话：“<复述确认原话>”）：<展开后的规范视觉定位摘要>（未使用代号 / 简称时删除本行）
视觉定位确认记录（按 01 提问模板逐题保留；每维一行，不得只留代号）：
Q1｜视觉表现形式｜题目：<题目原文>｜候选：A 真人实拍；B 二维动画；C 三维动画；D 定格 / 剪纸 / 皮影 / 沙画 / 像素等其他动画；E 混合形式｜用户选择：<规范形式名（有代号时一并保留，如 C 三维动画）>｜用户原话：“<原话>”
Q2｜画面比例｜题目：<题目原文>｜候选：<候选原文>｜用户选择：<规范值（有代号时一并保留，不得只写代号）>｜用户原话：“<原话>”
Q3｜美术风格｜依赖：Q1=<用户已选表现形式>｜题目：<题目原文>｜候选：<只取 Q1 已选形式下的候选；三维须分卡通向与写实向>｜用户选择：<规范值（有代号时一并保留，不得只写代号）>｜用户原话：“<原话>”
Q4｜影像质感与镜头语言｜题目：<题目原文>｜候选：<候选原文>｜用户选择：<规范值（有代号时一并保留，不得只写代号）>｜用户原话：“<原话>”
Q5｜色彩与光影｜题目：<题目原文>｜候选：<候选原文>｜用户选择：<规范值（有代号时一并保留，不得只写代号）>｜用户原话：“<原话>”
建库范围确认：<全量建库 / 先建本批>｜用户原话：“<原话>”

## 推定清单表（不导入，供用户一次确认）

| Object | Field | Inferred summary | Status |
|---|---|---|---|
| TMP_CHARACTER_002 角色B | appearance / clothing / visual_prompt | Example: write each of age, hairstyle, face shape, skin tone, build, and clothing as a value | 待确认 |
| TMP_SCENE_001 场景A | visual_prompt | Example: write each of material, furnishings, lighting, and scale as a value | 待确认 |
| TMP_SCENE_002 场景B | visual_prompt | Example: write each of material, furnishings, lighting, and scale as a value | 待确认 |
| TMP_PROP_001 道具A | visual_prompt | Example: write each of dimensions, material, structure, surface, and state as a value | 待确认 |
| TMP_PROP_002 道具B（照片类） | visual_prompt | Example: write each of dimensions, material, structure, surface, and state as a value | 待确认 |

## 实物盘点表（不导入）

| Source (episode / scene / original line, or setting list) | Object / physical item | Disposition (including whether it appears on screen) |
|---|---|---|
| Episode 01 / Scene 1 / short original line | 道具A | 建 Prop → TMP_PROP_001；本批入画 |
| Episode 01 / Scene 1 / short original line | Example item always worn with a character | 随角色，不单建 |
| Setting list props.md | 道具B（照片类） | 建 Prop → TMP_PROP_002；设定已定，本批未入画 |
| Setting list characters.md | 角色B | 建 Character → TMP_CHARACTER_002；本批入画 |
| Setting list characters.md | 角色A | 建 Character → TMP_CHARACTER_001；本批入画 |
| Episode 01 / Scene 1 / short original line | 场景A | 建 Scene → TMP_SCENE_001；本批入画 |
| Episode 01 / Scene 2 / short original line | 场景B | 建 Scene → TMP_SCENE_002；本批入画 |

建库范围：无需（依据：this template only demonstrates the format and has no actual setting list）

> On-screen status may be written as appropriate: 「本批入画 / 仅提及 / 设定已定，本批未入画」; every 「建」 row in this table must point to an actual built TMP ID, and no unbuilt placeholder may remain.
> Rewrite the build-scope line according to the actual case as 「建库范围：全量建库」「建库范围：先建本批」 or 「建库范围：无需（依据：…）」; when choosing full build or this-batch-first, also write 「建库范围确认：…｜用户原话：…」 in Project.notes.
> Every object defined in Characters / Scenes / Props in this package must have a corresponding 「建 Character / 建 Scene / 建 Prop → TMP_xxx」 row; every build ID written in the inventory must resolve to a definition in this package or in a supplement of the same batch (reconcile the baseline and supplements separately; the validator reports E).

Coverage check: EP001 action / stage-direction lines 0/0, dialogue 0/0, visible physical items 2/2 (example numbers; replace them with the actual counts for this batch; do not keep placeholders).

三口径统计（清单件数 / 剧本盘点件数 / 实际建库件数）：Characters 1/1/2; Scenes 0/2/2; Props 2/2/2 (example numbers; replace them with the actual counts for this batch)

三类差集：
说话人−角色：None (example: list each difference item and give a reason / disposition for each)
场次地点−场景：None
剧本实物−道具：None

场景合并：none (if location_description writes 「并入 / 合并」, you must additionally write 「场景合并：<original location>→<TMP_SCENE_ID>｜理由：…」)

待后续补充包对象清单（如有）：object name｜list source｜planned episode; when the user chooses to build this batch first, fill in each item and record a pending-build Issue (this template has no pending items).

> The aliases in this template are only placeholder examples: replace them as needed with the names commonly used for the prop in shots (at least two characters each); if there is nothing to register, delete the line.

> If the user chooses live action (真人实拍) (R-56): Project.notes must append the user's exact words after the visual-positioning summary, for example:
> 真人实拍风险告知（YYYY-MM-DD，用户原话：“已知悉，继续按真人实拍风格执行”）
> The quoted words must be the user's actual statement when explicitly choosing to continue; do not write them on the user's behalf. Recording 已知悉 does not mean the review has passed.

## Episodes
### TMP_EP_001
episode_number: 1
title: Example Episode 1 Title
summary: Example summary: one sentence on this episode's event chain (who did what, and how it turned out); do not write feelings or copy dialogue.
estimated_duration: 12
notes: This sample keeps only 3 shots to demonstrate the format; duration is validated per 02 R-33.

## Characters
### TMP_CHARACTER_001
name: 角色A
subject_type: human
gender: 男
age: about 28
identity: Example identity (ordinary office worker)
appearance: Example: describe the overall appearance in one paragraph — hairstyle, build, posture, and first impression.
clothing: grey hooded sweatshirt with dark trousers
personality: Example: quiet, slow to warm up; looks at the other person once before speaking.
background: Example: write only experiences the script has established; if none are established, delete the whole line.
notes: Example: copy appearance details from the original script text; if an item is inferred, write the inference marker and its basis in notes per R-27.
visual_prompt: 头发：Example: fine, soft black hair with wispy fringe
面部：Example: long face, narrow jaw
眼神：Example: raises the eyebrows first when looking at someone
气质：Example: quiet, slow to warm up
肤色：Example: fair, with faint bluish shadows under the eyes
形体：Example: slim, narrow shoulders
衣着：Example: grey hooded sweatshirt with loose cuffs
配饰：Example: black braided cord bracelet on the left wrist

### TMP_CHARACTER_002
name: 角色B
subject_type: human
gender: 男
age: about 50
identity: Example identity (shop owner)
appearance: Example: describe the overall appearance in one paragraph.
clothing: dark grey jacket with dark trousers
personality: Example: direct, patient; puts down whatever is in their hands before answering.
notes: 视觉设定为推定，待用户确认；the visual setting is inferred and awaits user confirmation; the script gives only an identity and one or two actions, not age or appearance; age, hairstyle, face shape, build, and clothing are inferred from identity, era, and visual_style
visual_prompt: 头发：Example: short, grizzled crew cut
面部：Example: round face
眼神：Example: level gaze
气质：Example: direct, patient
肤色：Example: ruddy
形体：Example: medium build, back slightly stooped
衣着：Example: dark grey jacket, zipper to the chest
配饰：Example: a ballpoint pen in the breast pocket

> Non-human character example (not imported): subject_type: animal; visual_prompt writes fur / build / accessories, and anchor consistency writes 「同一物种、同一毛色 / 花纹、同一体型、同一配饰位置」. For object, similarly write outline / material / dimensions / accessories.
> Character costume-change variant example (not imported): the anchor writes 「脸、发型、身形对齐原锚点，只换服装款式与颜色」; the original baseline is not changed; record an Issue in the supplement.

## Scenes

> If a piece of set dressing embeds a prop (photos in a cabinet, a journal on a desk), write only a placeholder here and do not write its material, dimensions, or color; the prop's appearance is finalized only in Props (R-37).

### TMP_SCENE_001
name: 场景A
location_type: 室内
description: Example: one sentence on the space's function and the limits it puts on action (where it is narrow, where it blocks people).
fixed_elements: Example: light grey carpet, white walls, glass partitions, rows of office desks
lighting: Example: cool white ceiling light
visual_style: Example: neutral interior, grey-and-white palette
visual_prompt: 空间类型与时代：Example: contemporary office space
材质：Example: light grey carpet, white walls, metal partitions
陈设：Example: rows of office desks, folding chairs, monitors
光线：Example: cool white ceiling light falling evenly from above
氛围：Example: quiet, tidy
尺度：Example: medium open-plan bay, with aisles between desk rows
参考机位：空镜
视角：人眼高度，正面平视，标准广角，画面水平
notes: 视觉设定为推定，待用户确认；the visual setting is inferred and awaits user confirmation; the scene list gives only the space type and action limits; material, furnishings, lighting, and scale are inferred from the era and visual_style; when the script gives no explicit blocking, the reference camera position and viewpoint take the defaults (空镜, 人眼高度正面平视)

### TMP_SCENE_002
name: 场景B
location_type: 室外
description: Example: one sentence on the purpose and boundaries of the exterior space.
fixed_elements: Example: grey brick wall, street lamp, metal railing, drain
lighting: Example: natural daylight
visual_style: Example: neutral exterior, grey palette
visual_prompt: 空间类型与时代：Example: contemporary city sidewalk
材质：Example: grey brick wall, concrete pavement, metal railing
陈设：Example: street lamp, drain
光线：Example: diffuse daylight
氛围：Example: quiet, open
尺度：Example: medium width, street lamp about two people high
参考机位：空镜
视角：人眼高度，正面平视，标准广角，画面水平
notes: 视觉设定为推定，待用户确认；the visual setting is inferred and awaits user confirmation; material, furnishings, lighting, and scale are inferred from the era and visual_style; when the script gives no explicit blocking, the reference camera position and viewpoint take the defaults

## Props
### TMP_PROP_001
name: 道具A
aliases: 别名甲、别名乙
category: 普通道具
contains_person: none
description: Example: what the prop is, where it comes from, who uses it, and what role it plays in the story (this paragraph does not go into the image prompt).
special_features: Example: white PVC card, blue lanyard, fine scratches at lower edge
visual_prompt: 外形 / 轮廓：Example: rectangular card face, rounded corners
尺寸 / 比例：Example: approx. 8.6 × 5.4 cm
材质 / 颜色：Example: white PVC card face, blue lanyard
结构 / 部件：Example: card face, metal clip, lanyard
表面工艺 / 纹理：Example: matte laminate over the card face
状态 / 使用痕迹：Example: fine scratches along the lower edge
notes: 视觉设定为推定，待用户确认；the script states only the use; material, dimensions, and wear are inferred from the era and visual_style

### TMP_PROP_002
name: 道具B（照片类示例）
category: 照片
contains_person: character
description: Example: a photo-type prop, used to demonstrate that when a person appears in the image an asset_reference must be created; this line states only the origin and use.
special_features: Example: 4-inch upright photo, blue base, white border, top-right cut
visual_prompt: 外形 / 轮廓：Example: portrait-format rectangular photo with square corners
尺寸 / 比例：Example: 4-inch, approx. 7.6 × 10.2 cm
材质 / 颜色：Example: color photographic paper, blue base
结构 / 部件：Example: single sheet of photo paper, white border
表面工艺 / 纹理：Example: glossy photo paper
状态 / 使用痕迹：Example: cut mark at the top-right corner
notes: 视觉设定为推定，待用户确认；the person in the photo is 角色A themselves, see TMP_REL_002; 设定已定，本批未入画

## Prompts

> Anchor prompts write only the fixed appearance / fixed space / the prop itself; view layouts such as character sheets / three-views / face close-ups are generated by the tool's view templates and are not written into the anchor.

### TMP_PROMPT_001
owner_type: character
owner_biz_id: TMP_CHARACTER_001
prompt_type: image
purpose: anchor
content: 角色锚点：<视觉定位串, copy Project.visual_style verbatim>；角色A, about 28, <identity>. Hair: fine, soft black hair with wispy fringe; face: long face, narrow jaw; eyes: raises the eyebrows first when looking at someone; temperament: quiet, slow to warm up; skin tone: fair, faint bluish shadows under the eyes; build: slim, narrow shoulders; clothing: grey hooded sweatshirt with loose cuffs; accessories: black braided cord bracelet on the left wrist. 一致性：同一张脸、同一发型、同一服装颜色与款式、同一身高比例、配饰位置一致；do not smooth or beautify the skin; strictly align with visual_prompt and treat it as the sole appearance baseline for the entire series.

### TMP_PROMPT_002
owner_type: character
owner_biz_id: TMP_CHARACTER_002
prompt_type: image
purpose: anchor
content: 角色锚点：<视觉定位串>；角色B, about 50, <identity>. Hair: short, grizzled crew cut; face: round face; eyes: level gaze; temperament: direct, patient; skin tone: ruddy; build: medium, back slightly stooped; clothing: dark grey jacket zipped to the chest; accessories: a ballpoint pen in the breast pocket (age and appearance are 推定 / inferred and await user confirmation). 一致性：同一张脸、同一发型、同一服装、同一身高比例、同一配饰位置；strictly align with visual_prompt.

### TMP_PROMPT_003
owner_type: scene
owner_biz_id: TMP_SCENE_001
prompt_type: image
purpose: anchor
content: 场景锚点：<视觉定位串>；场景A，室内。材质：light grey carpet, white walls, metal partitions. 陈设：rows of office desks, folding chairs, monitors. 光线：cool white ceiling light falling evenly from above. 氛围：quiet, tidy. 参考机位：空镜。视角：人眼高度，正面平视，标准广角，画面水平。比例 / 尺度：medium open-plan bay, with aisles between desk rows. 一致性：材质, furnishing positions, and lighting direction must match visual_prompt item by item; when changing the camera position, change only the 视角, not the 材质 or 陈设; the scene is a reusable spatial constant; fixed space, fixed furnishings, 材质, 光线, and scale are all finalized per visual_prompt.

### TMP_PROMPT_004
owner_type: scene
owner_biz_id: TMP_SCENE_002
prompt_type: image
purpose: anchor
content: 场景锚点：<视觉定位串>；场景B，室外。材质：grey brick wall, concrete pavement, metal railing. 陈设：street lamp, drain. 光线：diffuse daylight. 氛围：quiet, open. 参考机位：空镜。视角：人眼高度，正面平视，标准广角，画面水平。比例 / 尺度：medium width, street lamp about two people high. 一致性：材质, furnishing positions, and lighting direction must match visual_prompt item by item; when changing the camera position, change only the 视角, not the 材质 or 陈设; the scene is a reusable spatial constant; fixed space, fixed furnishings, 材质, 光线, and scale are all finalized per visual_prompt.

### TMP_PROMPT_005
owner_type: prop
owner_biz_id: TMP_PROP_001
prompt_type: image
purpose: anchor
content: 道具锚点：<视觉定位串>；道具A。核心特征：外形 / 轮廓：rectangular card face, rounded corners; 尺寸 / 比例：approx. 8.6 × 5.4 cm; 材质 / 颜色：white PVC card face, blue lanyard; 结构 / 部件：card face, metal clip, lanyard; 表面工艺 / 纹理：matte laminate over the card face; 状态 / 使用痕迹：fine scratches along the lower edge. 光线：soft natural light from the upper side, no glare, not overexposed. 视角：45-degree overhead shot of the whole item, the subject fills two-thirds of the frame. 比例 / 尺度：matches the real dimensions, with a hand for scale. 一致性：material, dimensions, structure, and wear positions strictly match visual_prompt; change only the usage state, not the material or dimensions; 以道具为主体，纯色台面，画面元素限于该道具.

### TMP_PROMPT_006
owner_type: prop
owner_biz_id: TMP_PROP_002
prompt_type: image
purpose: anchor
content: 道具锚点：<视觉定位串>；道具B，照片类，画面包含角色A人像（TMP_CHARACTER_001），五官按角色A锚点；道具仍是主体。核心特征：外形 / 轮廓：portrait-format rectangular photo with square corners; 尺寸 / 比例：4-inch, approx. 7.6 × 10.2 cm; 材质 / 颜色：color photographic paper, blue base; 结构 / 部件：single sheet of photo paper, white border; 表面工艺 / 纹理：glossy photo paper; 状态 / 使用痕迹：cut mark at the top-right corner. 光线：soft top light, avoiding glare on the photo paper. 视角：frontal view, all four edges fully in frame. 比例 / 尺度：true 4-inch size, with fingers for scale. 一致性：the facial features of the portrait match the 角色A anchor; wear and cut marks stay in the same positions; 以道具为主体，纯色台面。

## Relationships

### TMP_REL_001
relation_kind: character_relation
source_biz_id: TMP_CHARACTER_001
target_biz_id: TMP_CHARACTER_002
relation_type: Example relationship (e.g., colleagues, parent and child)
description: Example: one sentence stating the factual relationship between the two in the script; do not write speculation.

## Relationships · asset_reference

> Check a prop's contains_person first to see whether a person appears in its image: character requires an asset_reference; none / unnamed do not create a reference. When legacy data omits contains_person, the old rule applies: props in the categories 照片、相册、海报、奖状、屏幕、画像 must choose one of three: create an asset_reference, or write 「画面内无人物」 in the prop notes, or write 「画面内人物为无名者，无角色锚点」 in the prop notes.

### TMP_REL_002
relation_kind: asset_reference
source_biz_id: TMP_PROP_002
target_biz_id: TMP_CHARACTER_001
relation_type: face
description: Example: the portrait in the photo is 角色A themselves; generating the image must include their face reference.

> Asset variants are not defined in this baseline: variant objects, anchor, and asset_variant relationships are written in the asset supplement package (R-53/R-54). Supplement example (not imported; IDs illustrative only): ### TMP_REL_099 / relation_kind: asset_variant / source_biz_id: TMP_PROP_003 (variant) / target_biz_id: TMP_PROP_001 (direct parent) / relation_type: variant. A variant may have only one outgoing edge, self-loops are forbidden, and the total number of objects in a chain must not exceed 3 (parent + at most 2 variants, i.e., at most 2 edges); the source variant must be defined in the same supplement, and the parent ID in notes must match the target.

## Issues

### TMP_ISSUE_001
object_type: project
object_biz_id: TMP_PROJECT_001
issue_type: visual_inference
description: Example (batch 推定): 角色B (1 character-appearance item), 场景A / 场景B (2 scene-material items), 道具A / 道具B (2 prop-appearance items); the script does not state any of them.
reason: The script gives only identity, function, and action; it does not state hairstyle, face shape, skin tone, build, clothing, materials, dimensions, or wear. These are 推定 (inferred) from identity, age, occupation, era, and visual_style.
field_path: appearance / clothing / visual_prompt (1 character, 2 scenes, 2 props)
ai_suggestion: See the inferred-items list (推定清单表) at the top of this file; one confirmation sentence from the user finalizes the whole table.

## ID Index (not imported; for reference in the next round)

| Type | TMP ID | Name | Defined in |
|---|---|---|---|
| Project | TMP_PROJECT_001 | 示例项目名 | Baseline |
| Episode | TMP_EP_001 | Example Episode 1 Title | Baseline |
| Character | TMP_CHARACTER_001 | 角色A | Baseline |
| Character | TMP_CHARACTER_002 | 角色B | Baseline |
| Scene | TMP_SCENE_001 | 场景A | Baseline |
| Scene | TMP_SCENE_002 | 场景B | Baseline |
| Prop | TMP_PROP_001 | 道具A | Baseline |
| Prop | TMP_PROP_002 | 道具B（照片类） | Baseline (depends on TMP_CHARACTER_001, face) |
| Prompt | TMP_PROMPT_001 | Anchor for 角色A | Baseline |
| Prompt | TMP_PROMPT_002 | Anchor for 角色B | Baseline |
| Prompt | TMP_PROMPT_003 | Anchor for 场景A | Baseline |
| Prompt | TMP_PROMPT_004 | Anchor for 场景B | Baseline |
| Prompt | TMP_PROMPT_005 | Anchor for 道具A | Baseline |
| Prompt | TMP_PROMPT_006 | Anchor for 道具B | Baseline |
| Relationship | TMP_REL_001 | 角色A — 角色B | Baseline |
| Relationship | TMP_REL_002 | 道具B → 角色A (face) | Baseline |
| Issue | TMP_ISSUE_001 | Visual inference (batch) | Baseline |

> A supplement may carry an Issues section (only to explain variant replacement relationships, etc.): the section name is Issues, the object type is Issue, and the fields are description / field_path / object_type.
`

export const V23_EPISODE_TEMPLATE_EN = String.raw`# 04 Template · Episode (分集) v2.3.9 provisional (format sample; directly editable)

> **This file is a format sample and contains no real script** (角色A and 场景A are placeholders). The original script text goes only in Scripts.content; paste it as a > blockquote in one piece, without rewriting or deleting anything.
> Import the 03 baseline first, then this file. This sample passes validate.py.
>
> **Validator literal-keyword note:** The Chinese tokens in this English template are literal enum values, keywords, or markers checked by validate.py. Keep them exactly as printed when editing. In particular: shot_size, camera_angle, and camera_movement use the Chinese vocabulary values shown here (中景 / 平视 / 缓慢推进, 特写 / 略俯 / 固定, 全景 / 略仰 / 固定); time_of_day uses 日 / 夜; interior_exterior uses 内 / 外; relation_type for shot_character / shot_prop is written as 出场; prompt_type, purpose, owner_type, and relation_kind are the English enum values shown; the Scripts.content blockquote form (each line starting with >) must be kept; for a high-risk shot_image, the notes must carry the Chinese risk marker 风险; TMP_* IDs and their numbering must be kept. Do not translate or reword these literals.

# Baseline objects referenced by this episode: TMP_EP_001, TMP_CHARACTER_001, TMP_CHARACTER_002, TMP_SCENE_001, TMP_SCENE_002
# This episode does not define: Project / Characters / Scenes / Props / anchor Prompts / character_relation / asset_reference / asset_variant

> Live-action mode (真人实拍) (R-56): review looks at the realistic face in the final image; neither composition nor prompt can guarantee approval. Prefer switching the video model or using a stylized form; if you insist on 真人实拍, shot_image may use positive low-risk treatments such as back to camera / rear three-quarter / over-the-shoulder / half-profile / wide shot / shallow depth of field / film grain / occlusion / low resolution; these only reduce the probability.
>
> Do not silently change the story for high-risk shots such as a frontal close-up; mark the risk and alternative compositions in the shot_image notes (for a field example, see TMP_PROMPT_007).
>
> Shot granularity (R-61): one shot carries only one continuous action unit or one dialogue turn; first estimate pacing from the dialogue-seconds table, then cut shots; do not cut shots by character-count proportions or linearly normalize to the target duration. A single shot over 15 seconds reports W; split it or state the long-shot reason in Shot.notes.

## Scripts
### TMP_SCRIPT_001
episode_biz_id: TMP_EP_001
title: Example Episode 1
content_format: markdown
source_name: EP001.md
notes: The original text is kept complete, with no dialogue deleted and no scenes merged; when the original text contains its own level-three headings, embed them uniformly in a blockquote so they do not conflict with object headings.
content:
> Example: paste the full original script text for this episode here.
>
> Keep scene headings, action descriptions, dialogue, and narration exactly as written; do not change a word or delete a sentence.
>
> 角色A：This is a dialogue placeholder.
>
> 角色B：This is also a dialogue placeholder.

## SceneOccurrences
### TMP_EP001_OCC001
episode_biz_id: TMP_EP_001
scene_biz_id: TMP_SCENE_001
scene_number: 1
name: Example Scene 1
time_of_day: 夜
interior_exterior: 内
location_description: Example location note

### TMP_EP001_OCC002
episode_biz_id: TMP_EP_001
scene_biz_id: TMP_SCENE_002
scene_number: 2
name: Example Scene 2
time_of_day: 日
interior_exterior: 外
location_description: Example location note

## Dialogue seconds table (not imported)

| Shot number | Scene | Speaker | Dialogue (original) | Character count | Estimated seconds |
|---|---|---|---|---|---|
| TMP_EP001_SH001 | 1 | 角色A | 台词占位。 | 4 | 1.0 |

> Before cutting shots, estimate dialogue seconds sentence by sentence (Chinese is about 4–5 characters per second; for pacing reference only, the validator does not judge it); deliver the Episode 01 sample first to confirm pacing, then batch-produce the remaining episodes.

## Shots

> camera_angle writes only the specific shot's camera position; the scene reference camera position is in the baseline scene visual_prompt and scene anchor, and is not repeated in this file.

### TMP_EP001_SH001
episode_biz_id: TMP_EP_001
scene_occurrence_biz_id: TMP_EP001_OCC001
scene_biz_id: TMP_SCENE_001
shot_number: 1
shot_description: Example: write only what is visible in the image (who, where, action, state).
shot_size: 中景
camera_angle: 平视
camera_movement: 缓慢推进
character_action: Example: action and expression; write this shot's temporary state (sweat, wet, red eyes); do not write camera language.
dialogue: 角色A：This is a dialogue placeholder.
duration: 4.5
characters: TMP_CHARACTER_001、TMP_CHARACTER_002

### TMP_EP001_SH002
episode_biz_id: TMP_EP_001
scene_occurrence_biz_id: TMP_EP001_OCC001
scene_biz_id: TMP_SCENE_001
shot_number: 2
shot_description: Example: prop close-up — a prop lies open on the table, someone's hand rests on it.
shot_size: 特写
camera_angle: 略俯
camera_movement: 固定
character_action: Example: fingers press on the cover, knuckles turn white, it is not opened.
duration: 3.5
characters: TMP_CHARACTER_002
props: TMP_PROP_001

### TMP_EP001_SH003
episode_biz_id: TMP_EP_001
scene_occurrence_biz_id: TMP_EP001_OCC002
scene_biz_id: TMP_SCENE_002
shot_number: 3
shot_description: Example: in the exterior space a character walks somewhere and stops, looks back, or is drawn to something.
shot_size: 全景
camera_angle: 略仰
camera_movement: 固定
character_action: Example: stops at the edge of the street lamp, glances back once, lips move without a sound.
duration: 4
characters: TMP_CHARACTER_001

## Prompts

### TMP_PROMPT_007
owner_type: shot
owner_biz_id: TMP_EP001_SH001
prompt_type: image
purpose: shot_image
content: 镜头画面图：<视觉定位串, copy Project.visual_style verbatim>；中景、平视、缓慢推进。Example: write the image of this shot — who is where, what is in their hand, what is on the table. Character appearance follows the TMP_CHARACTER_001 and TMP_CHARACTER_002 anchors; this shot adds only temporary state (clothes wet, hair stuck to the forehead, sweat on the face). Composition: state the subject's position and the direction of negative space. Lighting: state the key-light direction and the warm/cool relationship. Do not change the hairstyle, face shape, or clothing style from the anchors; do not add new set dressing.
notes: 高风险：a frontal face may be judged as a realistic live-action person; alternatives: 过肩 / 半侧脸 / 背影 / 换视频模型


### TMP_PROMPT_008
owner_type: shot
owner_biz_id: TMP_EP001_SH001
prompt_type: video
purpose: shot_video
content: 镜头视频：Continue from the same image. Example: state the duration, action changes, whether the shot tightens, and whether the camera position moves; write only movements already decided (e.g., a push-in without pan or tilt); lighting and character appearance follow the anchors; do not add new elements. (video is optional; delete the whole entry if it is not needed.)

### TMP_PROMPT_009
owner_type: shot
owner_biz_id: TMP_EP001_SH002
prompt_type: image
purpose: shot_image
content: 镜头画面图：<视觉定位串>；特写、略俯、固定。Example: an image of the prop and the hand; the prop follows the TMP_PROP_001 anchor; this shot adds only the usage state (a shallow mark pressed into the cover). Composition: the prop occupies the lower part of the frame; the hand enters from the upper right. Lighting: the key light cuts across at an angle; the material texture is clear and there is no glare. The character appears only as a hand and forearm; appearance follows the TMP_CHARACTER_002 anchor.

### TMP_PROMPT_010
owner_type: shot
owner_biz_id: TMP_EP001_SH003
prompt_type: image
purpose: shot_image
content: 镜头画面图：<视觉定位串>；全景、略仰、固定。Example: the character's position and movement in the space. Character appearance follows the TMP_CHARACTER_001 anchor; this shot adds only temporary state (hair wet from rain, water on the shoes). Composition: the character is toward the lower right, with depth left open on the left. Lighting: state the key light, ambient light, and warm/cool contrast.

## Relationships

> Episode files write only shot_character / shot_prop; character_relation and asset_reference are in the baseline and are only referenced; asset_variant is written in the asset supplement package, not in this episode.

### TMP_REL_003
relation_kind: shot_character
source_biz_id: TMP_EP001_SH001
target_biz_id: TMP_CHARACTER_001
relation_type: 出场
description: 角色A appears in this shot.

### TMP_REL_004
relation_kind: shot_character
source_biz_id: TMP_EP001_SH001
target_biz_id: TMP_CHARACTER_002
relation_type: 出场
description: 角色B appears in this shot.

### TMP_REL_005
relation_kind: shot_character
source_biz_id: TMP_EP001_SH002
target_biz_id: TMP_CHARACTER_002
relation_type: 出场
description: 角色B's hand enters the frame in this shot.

### TMP_REL_006
relation_kind: shot_prop
source_biz_id: TMP_EP001_SH002
target_biz_id: TMP_PROP_001
relation_type: 出场
description: 道具A is on the table in this shot.

### TMP_REL_007
relation_kind: shot_character
source_biz_id: TMP_EP001_SH003
target_biz_id: TMP_CHARACTER_001
relation_type: 出场
description: 角色A appears in this shot.

## ID Index (not imported; for reference in the next round)

| Type | TMP ID | Name | Defined in |
|---|---|---|---|
| Episode | TMP_EP_001 | Example Episode 1 | Baseline, reference only |
| Character | TMP_CHARACTER_001 | 角色A | Baseline, reference only |
| Character | TMP_CHARACTER_002 | 角色B | Baseline, reference only |
| Scene | TMP_SCENE_001 | 场景A | Baseline, reference only |
| Scene | TMP_SCENE_002 | 场景B | Baseline, reference only |
| Prop | TMP_PROP_001 | 道具A | Baseline, reference only |
| Prop | TMP_PROP_002 | 道具B（照片类） | Baseline, reference only (does not appear in this episode) |
| Script | TMP_SCRIPT_001 | Example Episode 1 Script | Episode 1 |
| SceneOccurrence | TMP_EP001_OCC001 | Example Scene 1 | Episode 1 |
| SceneOccurrence | TMP_EP001_OCC002 | Example Scene 2 | Episode 1 |
| Shot | TMP_EP001_SH001 | Example front shot | Episode 1 |
| Shot | TMP_EP001_SH002 | Example prop close-up | Episode 1 |
| Shot | TMP_EP001_SH003 | Example exterior wide shot | Episode 1 |
| Prompt | TMP_PROMPT_007 | SH001 still image | Episode 1 |
| Prompt | TMP_PROMPT_008 | SH001 video | Episode 1 |
| Prompt | TMP_PROMPT_009 | SH002 still image | Episode 1 |
| Prompt | TMP_PROMPT_010 | SH003 still image | Episode 1 |
| Relationship | TMP_REL_003 | SH001 → 角色A (出场) | Episode 1 |
| Relationship | TMP_REL_004 | SH001 → 角色B (出场) | Episode 1 |
| Relationship | TMP_REL_005 | SH002 → 角色B (出场) | Episode 1 |
| Relationship | TMP_REL_006 | SH002 → 道具A (出场) | Episode 1 |
| Relationship | TMP_REL_007 | SH003 → 角色A (出场) | Episode 1 |

---

# Appendix: Writing new-episode metadata in Pattern B (only when one file per episode; example, not imported)

When the baseline was imported in the previous round and this round supplies only Episode 2, the Episode may be first defined in this episode's file, and only once; after it is defined, other files only reference it.


## Episodes
### Example · TMP_EP_002
episode_number: 2
title: Example Episode 2 Title
summary: Example summary
estimated_duration: 12
notes: Pattern B first defined in this episode file; the baseline does not repeat it.


Also write 「Episode | TMP_EP_002 | Example Episode 2 | Episode 2」 in the ID Index. Do not define it once in each of the two files.
`
