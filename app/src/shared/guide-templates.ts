// v2.3.9 暂时定版 通用模板；不含具体项目内容。
export const V23_BASELINE_TEMPLATE = String.raw`# 03 模板 · 共享基线 v2.3.9 暂时定版（格式样例，可直接改写）

> **本文件不是剧本，也不含任何剧本内容。** 人物、场景、道具都是占位示例（角色A、场景A、道具A），只演示字段怎么填、锚点怎么写。使用时整段替换成你的剧本资料。
> **示例值必须中性**：不得取自任何在制剧本的人物、道具、场景或视觉定位；判定标准是与该项目字段出现 10 字以上连续重合。
> 剧本正文只出现在分集文件的 Scripts.content，基线永远不写剧本、场次、镜头。本样例可通过 validate.py。

## Project
### TMP_PROJECT_001
name: 示例项目名
project_type: <按用户确认的项目类型填写>
description: 示例简介：一句话写主线事件链，不写情绪评价、不抄台词。
visual_style: <按 01 第二节确认的视觉定位摘要逐字填入；不要使用未确认的示例值>
aspect_ratio: <按用户确认的画幅填写，如 9:16 / 16:9 / 1:1 / 4:5 / 2.35:1>
language: 普通话
notes: 视觉定位摘要（YYYY-MM-DD，用户原话：“<用户确认时的原话>”）：画面比例 …；视觉表现形式 …；美术风格 …；影像质感 …；色彩与光影 …；镜头语言 …。逐字复述，不改写（含代号 / 简称的，原话照抄后另列展开摘要，展开结果经用户复述确认）。
代号展开复述确认（YYYY-MM-DD，用户原话：“<用户复述确认时的原话>”）：<展开后的规范视觉定位摘要>（未使用代号 / 简称时删除本行）
视觉定位确认记录（按 01 提问模板逐题保留；每维一行，不得只留代号）：
Q1｜视觉表现形式｜题目：<题目原文>｜候选：A 真人实拍；B 二维动画；C 三维动画；D 定格 / 剪纸 / 皮影 / 沙画 / 像素等其他动画；E 混合形式｜用户选择：<规范形式名（有代号时一并保留，如 C 三维动画）>｜用户原话：“<原话>”
Q2｜画面比例｜题目：<题目原文>｜候选：<候选原文>｜用户选择：<规范值（有代号时一并保留，不得只写代号）>｜用户原话：“<原话>”
Q3｜美术风格｜依赖：Q1=<用户已选表现形式>｜题目：<题目原文>｜候选：<只取 Q1 已选形式下的候选；三维须分卡通向与写实向>｜用户选择：<规范值（有代号时一并保留，不得只写代号）>｜用户原话：“<原话>”
Q4｜影像质感与镜头语言｜题目：<题目原文>｜候选：<候选原文>｜用户选择：<规范值（有代号时一并保留，不得只写代号）>｜用户原话：“<原话>”
Q5｜色彩与光影｜题目：<题目原文>｜候选：<候选原文>｜用户选择：<规范值（有代号时一并保留，不得只写代号）>｜用户原话：“<原话>”
建库范围确认：<全量建库 / 先建本批>｜用户原话：“<原话>”

## 推定清单表（不导入，供用户一次确认）

| 对象 | 字段 | 推定摘要 | 状态 |
|---|---|---|---|
| TMP_CHARACTER_002 角色B | appearance / clothing / visual_prompt | 示例：年龄、发型、脸型、肤色、形体、服装逐项写值 | 待确认 |
| TMP_SCENE_001 场景A | visual_prompt | 示例：材质、陈设、光线、尺度逐项写值 | 待确认 |
| TMP_SCENE_002 场景B | visual_prompt | 示例：材质、陈设、光线、尺度逐项写值 | 待确认 |
| TMP_PROP_001 道具A | visual_prompt | 示例：尺寸、材质、结构、表面、状态逐项写值 | 待确认 |
| TMP_PROP_002 道具B（照片类） | visual_prompt | 示例：尺寸、材质、结构、表面、状态逐项写值 | 待确认 |

## 实物盘点表（不导入）

| 出处（集 / 场 / 原文，或设定清单） | 对象 / 实物 | 处置（含入画情况） |
|---|---|---|
| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |
| 第01集 / 场次1 / 原文短句 | 随角色固定穿戴的示例物 | 随角色，不单建 |
| 设定清单 props.md | 道具B（照片类） | 建 Prop → TMP_PROP_002；设定已定，本批未入画 |
| 设定清单 characters.md | 角色B | 建 Character → TMP_CHARACTER_002；本批入画 |
| 设定清单 characters.md | 角色A | 建 Character → TMP_CHARACTER_001；本批入画 |
| 第01集 / 场次1 / 原文短句 | 场景A | 建 Scene → TMP_SCENE_001；本批入画 |
| 第01集 / 场次2 / 原文短句 | 场景B | 建 Scene → TMP_SCENE_002；本批入画 |

建库范围：无需（依据：本模板仅演示格式，无实际设定清单）

> 入画情况可按实际写「本批入画 / 仅提及 / 设定已定，本批未入画」；本表所有「建」行必须指向实际已建的 TMP ID，不得保留未建占位。
> 建库范围行按实际情况改写为「建库范围：全量建库」「建库范围：先建本批」或「建库范围：无需（依据：…）」；选全量或先建本批时，在 Project.notes 另写「建库范围确认：…｜用户原话：…」。
> 本包 Characters / Scenes / Props 定义的每个对象都须有一条对应的「建 Character / 建 Scene / 建 Prop → TMP_xxx」；盘点写出的建库 ID 也必须能解析到本包或同批补充包的定义（按基线 / 补充包分别对账，校验器报 E）。

覆盖核对：EP001 动作 / 舞台提示行 0/0、对白 0/0、可见实物 2/2（示例数字，必须按本次实际统计填写，不得保留占位）。

三口径统计（清单件数 / 剧本盘点件数 / 实际建库件数）：角色 1/1/2；场景 0/2/2；道具 2/2/2（示例数字，必须按本次实际统计填写）

三类差集：
说话人−角色：无（示例：列出差集项并逐条写理由 / 处置）
场次地点−场景：无
剧本实物−道具：无

场景合并：无（如 location_description 写「并入 / 合并」，必须另写「场景合并：<原地点>→<TMP_SCENE_ID>｜理由：…」）

待后续补充包对象清单（如有）：对象名｜清单来源｜计划集次；用户选择先建本批时逐项填写并记待补建 Issue（本模板无待建项）。

> 模板中的 aliases 只是占位示例：按需替换为镜头常用叫法（每个至少两个字），没有需要登记的就删除该行。

> 若用户选择真人实拍（R-56）：Project.notes 必须在视觉定位摘要之后追加用户原话记录，例如：
> 真人实拍风险告知（YYYY-MM-DD，用户原话：“已知悉，继续按真人实拍风格执行”）
> 原话必须是用户明确选择继续时的真实表述，不得代写；仅记录已知悉，不代表审核放行。

## Episodes
### TMP_EP_001
episode_number: 1
title: 示例第一集标题
summary: 示例简介：一句话写本集事件链（谁做了什么、结果如何），不写感受、不抄台词。
estimated_duration: 12
notes: 本样例只保留 3 个镜头演示格式，时长按 02 R-33 校验。

## Characters
### TMP_CHARACTER_001
name: 角色A
subject_type: human
gender: 男
age: 约 28 岁
identity: 示例身份（普通职员）
appearance: 示例：一段话写整体外貌——发型、身形、站姿、给人的第一印象。
clothing: 灰色连帽卫衣配深色长裤
personality: 示例：安静、慢热；说话前先看对方一眼
background: 示例：只写剧本交代过的经历；没交代就整行删掉
notes: 示例：外形来自剧本原文的照写；如某项是推定，按 R-27 在 notes 写推定标记和依据
visual_prompt: 头发：示例，细软黑发，额前碎发
面部：示例，长脸，窄下颌
眼神：示例，看人时先抬眉
气质：示例，安静，慢热
肤色：示例，偏白，眼下淡青
形体：示例，偏瘦，肩窄
衣着：示例，灰色连帽卫衣，袖口松垮
配饰：示例，左手腕黑色编织手绳

### TMP_CHARACTER_002
name: 角色B
subject_type: human
gender: 男
age: 约 50 岁
identity: 示例身份（店主）
appearance: 示例：一段话写整体外貌。
clothing: 深灰夹克配深色长裤
personality: 示例：直率、耐心；回答前先放下手里的东西
notes: 视觉设定为推定，待用户确认；剧本只给身份与一两句动作，未交代年龄与外貌，年龄、发型、脸型、体态、服装按身份、时代与 visual_style 推定
visual_prompt: 头发：示例，花白短寸
面部：示例，圆脸
眼神：示例，目光平直
气质：示例，直率，耐心
肤色：示例，偏红
形体：示例，中等，腰背略弯
衣着：示例，深灰夹克，拉链到胸口
配饰：示例，胸袋插一支圆珠笔

> 非人角色示例（不导入）：subject_type: animal；visual_prompt 写毛发 / 体型 / 配饰，锚点一致性写「同一物种、同一毛色 / 花纹、同一体型、同一配饰位置」。object 同理写外形轮廓 / 材质 / 尺寸 / 配饰。
> 角色换装变体示例（不导入）：锚点写「脸、发型、身形对齐原锚点，只换服装款式与颜色」；原基线不改，补充包记 Issue。

## Scenes

> 场景陈设里如果嵌了某件道具（柜里的照片、桌上的日志），这里只写占位，不写它的材质尺寸颜色；道具外观只在 Props 定版（R-37）。

### TMP_SCENE_001
name: 场景A
location_type: 室内
description: 示例：一句话写空间功能与行动限制（哪里窄、哪里挡人）。
fixed_elements: 示例：浅灰地毯、白墙、玻璃隔断、成排办公桌
lighting: 示例：冷白顶灯
visual_style: 示例：中性室内，灰白主调
visual_prompt: 空间类型与时代：示例，当代办公空间
材质：示例，浅灰地毯、白色墙面、金属隔断
陈设：示例，成排办公桌、折叠椅、显示器
光线：示例，冷白顶灯从上方均匀落下
氛围：示例，安静、整洁
尺度：示例，中等开间，桌列之间留有通道
参考机位：空镜
视角：人眼高度，正面平视，标准广角，画面水平
notes: 视觉设定为推定，待用户确认；场景清单只给空间类型与行动限制，材质、陈设、光线、尺度按时代与 visual_style 推定；参考机位与视角按剧本无明确调度取默认值（空镜、人眼高度正面平视）

### TMP_SCENE_002
name: 场景B
location_type: 室外
description: 示例：一句话写室外空间的用处与边界。
fixed_elements: 示例：灰砖墙、路灯、金属栏杆、排水口
lighting: 示例：日间自然光
visual_style: 示例：中性室外，灰调
visual_prompt: 空间类型与时代：示例，当代城市人行道
材质：示例，灰砖墙、混凝土路面、金属栏杆
陈设：示例，路灯、排水口
光线：示例，日间散射光
氛围：示例，安静、开阔
尺度：示例，中等宽度，路灯约两人高
参考机位：空镜
视角：人眼高度，正面平视，标准广角，画面水平
notes: 视觉设定为推定，待用户确认；材质、陈设、光线、尺度按时代与 visual_style 推定；参考机位与视角按剧本无明确调度取默认值

## Props
### TMP_PROP_001
name: 道具A
aliases: 别名甲、别名乙
category: 普通道具
contains_person: none
description: 示例：道具是什么、从哪来、谁在用、在剧情里起什么作用（这段不进生图提示词）。
special_features: 示例：白色 PVC 卡面，蓝色挂绳，卡面下缘有细划痕
visual_prompt: 外形 / 轮廓：示例，长方形卡面，圆角
尺寸 / 比例：示例，约 8.6×5.4 厘米
材质 / 颜色：示例，白色 PVC 卡面，蓝色挂绳
结构 / 部件：示例，卡面、金属挂扣、挂绳
表面工艺 / 纹理：示例，卡面哑光覆亮膜
状态 / 使用痕迹：示例，卡面下缘有细划痕
notes: 视觉设定为推定，待用户确认；剧本只写用途，材质、尺寸、磨损状态按年代与 visual_style 推定

### TMP_PROP_002
name: 道具B（照片类示例）
category: 照片
contains_person: character
description: 示例：照片类道具，用来演示「画面里会出现某人」时必须建 asset_reference；本行只写来历与用途。
special_features: 示例：四寸竖版照片，蓝色底，白边，右上角有裁切痕
visual_prompt: 外形 / 轮廓：示例，竖版矩形照片，四角方
尺寸 / 比例：示例，四寸，约 7.6×10.2 厘米
材质 / 颜色：示例，相纸彩印，蓝色底
结构 / 部件：示例，单张相纸，白色边框
表面工艺 / 纹理：示例，光面相纸
状态 / 使用痕迹：示例，右上角有裁切痕
notes: 视觉设定为推定，待用户确认；照片里的人物为角色A本人，见 TMP_REL_002；设定已定，本批未入画

## Prompts

> 锚点提示词只写固定外形 / 固定空间 / 道具本体；定妆照 / 三视图 / 脸部特写等视图排版由工具的视图模板生成，不写进锚点。

### TMP_PROMPT_001
owner_type: character
owner_biz_id: TMP_CHARACTER_001
prompt_type: image
purpose: anchor
content: 角色锚点：<视觉定位串，逐字复制 Project.visual_style>；角色A，约 28 岁，<身份>。头发细软黑发、额前碎发，面部长脸、窄下颌，眼神看人时先抬眉，气质安静慢热，肤色偏白、眼下淡青，形体偏瘦、肩窄，灰色连帽卫衣袖口松垮，左手腕黑色编织手绳。一致性：同一张脸、同一发型、同一服装颜色与款式、同一身高比例、同一配饰位置；不磨皮、不美化；严格对齐 visual_prompt，作为全片唯一外观基准。

### TMP_PROMPT_002
owner_type: character
owner_biz_id: TMP_CHARACTER_002
prompt_type: image
purpose: anchor
content: 角色锚点：<视觉定位串>；角色B，约 50 岁，<身份>。头发花白短寸，面部圆脸，眼神目光平直，气质直率耐心，肤色偏红，形体中等、腰背略弯，深灰夹克拉链到胸口，胸袋插一支圆珠笔（年龄与外貌为推定，待用户确认）。一致性：同一张脸、同一发型、同一服装、同一身高比例、同一配饰位置；严格对齐 visual_prompt。

### TMP_PROMPT_003
owner_type: scene
owner_biz_id: TMP_SCENE_001
prompt_type: image
purpose: anchor
content: 场景锚点：<视觉定位串>；场景A，室内。材质：浅灰地毯、白色墙面、金属隔断。陈设：成排办公桌、折叠椅、显示器。光线：冷白顶灯从上方均匀落下。氛围：安静、整洁。参考机位：空镜。视角：人眼高度，正面平视，标准广角，画面水平。比例 / 尺度：中等开间，桌列之间留有通道。一致性：材质、陈设位置、光线方向与 visual_prompt 逐项一致；换机位只改视角，不改材质与陈设；场景为可复用空间常量，固定空间、固定陈设、材质、光线与尺度都按 visual_prompt 定版。

### TMP_PROMPT_004
owner_type: scene
owner_biz_id: TMP_SCENE_002
prompt_type: image
purpose: anchor
content: 场景锚点：<视觉定位串>；场景B，室外。材质：灰砖墙、混凝土路面、金属栏杆。陈设：路灯、排水口。光线：日间散射光。氛围：安静、开阔。参考机位：空镜。视角：人眼高度，正面平视，标准广角，画面水平。比例 / 尺度：中等宽度，路灯约两人高。一致性：材质、陈设位置、光线方向与 visual_prompt 逐项一致；换机位只改视角，不改材质与陈设；场景为可复用空间常量，固定空间、固定陈设、材质、光线与尺度都按 visual_prompt 定版。

### TMP_PROMPT_005
owner_type: prop
owner_biz_id: TMP_PROP_001
prompt_type: image
purpose: anchor
content: 道具锚点：<视觉定位串>；道具A。核心特征：外形 / 轮廓：长方形卡面，圆角；尺寸 / 比例：约 8.6×5.4 厘米；材质 / 颜色：白色 PVC 卡面，蓝色挂绳；结构 / 部件：卡面、金属挂扣、挂绳；表面工艺 / 纹理：卡面哑光覆亮膜；状态 / 使用痕迹：卡面下缘有细划痕。光线：柔和侧顶自然光，不反光、不过曝。视角：45 度俯拍整体，主体占画面三分之二。比例 / 尺度：与真实尺寸一致，可与手掌比例参照。一致性：材质、尺寸、结构与磨损位置严格对齐 visual_prompt；只改使用状态，不改材质与尺寸；以道具为主体，纯色台面，画面元素限于该道具。

### TMP_PROMPT_006
owner_type: prop
owner_biz_id: TMP_PROP_002
prompt_type: image
purpose: anchor
content: 道具锚点：<视觉定位串>；道具B，照片类，画面包含角色A人像（TMP_CHARACTER_001），五官按角色A锚点；道具仍是主体。核心特征：外形 / 轮廓：竖版矩形照片，四角方；尺寸 / 比例：四寸，约 7.6×10.2 厘米；材质 / 颜色：相纸彩印，蓝色底；结构 / 部件：单张相纸，白色边框；表面工艺 / 纹理：光面相纸；状态 / 使用痕迹：右上角有裁切痕。光线：柔和顶光，避开相纸反光。视角：正面平视，四边完整入画。比例 / 尺度：真实四寸，可与手指比例参照。一致性：人像五官与角色A锚点一致；磨损与裁切痕位置不变；以道具为主体，纯色台面。

## Relationships

### TMP_REL_001
relation_kind: character_relation
source_biz_id: TMP_CHARACTER_001
target_biz_id: TMP_CHARACTER_002
relation_type: 示例关系（如同事、父子）
description: 示例：一句话写两人在剧本里的关系事实，不写推测。

## Relationships · asset_reference

> 道具画面里有没有人物，先看 Props 的 contains_person：character 必须建 asset_reference；none / unnamed 不建引用。旧数据未填 contains_person 时按旧规则：照片、相册、海报、奖状、屏幕、画像类道具必须三选一：建一条 asset_reference，或在道具 notes 写「画面内无人物」，或在道具 notes 写「画面内人物为无名者，无角色锚点」。

### TMP_REL_002
relation_kind: asset_reference
source_biz_id: TMP_PROP_002
target_biz_id: TMP_CHARACTER_001
relation_type: face
description: 示例：照片里的人像就是角色A本人，出图需带上他的面部参考。

> 资产变体不在本基线定义：变体对象、anchor 与 asset_variant 关系写在资产补充包（R-53/R-54）。补充包示例（不导入，ID 仅示意）：### TMP_REL_099 / relation_kind: asset_variant / source_biz_id: TMP_PROP_003（变体）/ target_biz_id: TMP_PROP_001（直接本体）/ relation_type: variant。一个变体只能有一条出边，禁自环，链上对象总数不超过 3（本体 + 最多 2 个变体，即最多 2 条边），source 变体必须在同一补充包内定义，notes 父 ID 必须与 target 一致。

## Issues

### TMP_ISSUE_001
object_type: project
object_biz_id: TMP_PROJECT_001
issue_type: visual_inference
description: 示例（批量推定）：角色B（角色外形 1 个）、场景A / 场景B（场景材质 2 个）、道具A / 道具B（道具外观 2 个），剧本均未交代
reason: 剧本只给身份、功能与动作，未写发型、脸型、肤色、形体、服装与材质、尺寸、磨损，按身份、年龄、职业、时代与 visual_style 推定
field_path: appearance / clothing / visual_prompt（角色 1 个、场景 2 个、道具 2 个）
ai_suggestion: 见文首「推定清单表」，用户回一句确认即可整表定版

## ID Index（不导入，供下一轮引用）

| 类型 | TMP ID | 名称 | 定义于 |
|---|---|---|---|
| Project | TMP_PROJECT_001 | 示例项目名 | 基线 |
| Episode | TMP_EP_001 | 示例第一集标题 | 基线 |
| Character | TMP_CHARACTER_001 | 角色A | 基线 |
| Character | TMP_CHARACTER_002 | 角色B | 基线 |
| Scene | TMP_SCENE_001 | 场景A | 基线 |
| Scene | TMP_SCENE_002 | 场景B | 基线 |
| Prop | TMP_PROP_001 | 道具A | 基线 |
| Prop | TMP_PROP_002 | 道具B（照片类） | 基线（依赖 TMP_CHARACTER_001，face） |
| Prompt | TMP_PROMPT_001 | 角色A锚点 | 基线 |
| Prompt | TMP_PROMPT_002 | 角色B锚点 | 基线 |
| Prompt | TMP_PROMPT_003 | 场景A锚点 | 基线 |
| Prompt | TMP_PROMPT_004 | 场景B锚点 | 基线 |
| Prompt | TMP_PROMPT_005 | 道具A锚点 | 基线 |
| Prompt | TMP_PROMPT_006 | 道具B锚点 | 基线 |
| Relationship | TMP_REL_001 | 角色A—角色B | 基线 |
| Relationship | TMP_REL_002 | 道具B→角色A（face） | 基线 |
| Issue | TMP_ISSUE_001 | 视觉推定（批量） | 基线 |

> 资产补充包可带 Issues 段（仅说明变体替代关系等）：节名 Issues，对象用 Issue 类型，字段 description / field_path / object_type。
`

export const V23_EPISODE_TEMPLATE = String.raw`# 04 模板 · 分集 v2.3.9 暂时定版（格式样例，可直接改写）

> **本文件是格式样例，不含真实剧本**（角色A、场景A 均为占位）。剧本原文只放在 Scripts.content，用 > 引用块整段粘入，不改写、不删减。
> 先导入 03 基线，再导入本文件。本样例可通过 validate.py。

# 本集引用基线对象：TMP_EP_001、TMP_CHARACTER_001、TMP_CHARACTER_002、TMP_SCENE_001、TMP_SCENE_002
# 本集不定义：Project / Characters / Scenes / Props / 锚点 Prompt / character_relation / asset_reference / asset_variant

> 真人实拍模式（R-56）：审核看最终画面中的写实人脸，构图或提示词都不能保证放行。优先考虑换视频模型或风格化；坚持真人实拍时，shot_image 可用背对镜头 / 侧后方 / 过肩 / 半侧脸 / 远景 / 浅景深 / 胶片颗粒 / 遮挡 / 低清晰度等正向处理，仅降低概率。
>
> 正脸特写等高风险镜头不得静默改剧情；在 shot_image 的 notes 标注风险与备选构图（字段示例见 TMP_PROMPT_007）。
>
> 分镜粒度（R-61）：一镜只承载一个连续动作单元或一个对白轮次；先按对白秒数表估节奏，再切镜；禁止按字数比例切镜或线性归一到目标时长。单镜超过 15 秒报 W，须拆分或在 Shot.notes 写明长镜理由。

## Scripts
### TMP_SCRIPT_001
episode_biz_id: TMP_EP_001
title: 示例第一集
content_format: markdown
source_name: EP001.md
notes: 原文完整保留，未删台词、未合并场次；原文自带三级标题时统一用引用块嵌入，避免与对象标题冲突。
content:
> 示例：把你这一集的剧本原文整段粘在这里。
>
> 场次标题、动作描述、台词、旁白全部保留，一字不改、一句不删。
>
> 角色A：这是台词占位。
>
> 角色B：这也是台词占位。

## SceneOccurrences
### TMP_EP001_OCC001
episode_biz_id: TMP_EP_001
scene_biz_id: TMP_SCENE_001
scene_number: 1
name: 示例场次一
time_of_day: 夜
interior_exterior: 内
location_description: 示例地点补充

### TMP_EP001_OCC002
episode_biz_id: TMP_EP_001
scene_biz_id: TMP_SCENE_002
scene_number: 2
name: 示例场次二
time_of_day: 日
interior_exterior: 外
location_description: 示例地点补充

## 对白秒数表（不导入）

| 镜号 | 场次 | 说话人 | 对白（原文） | 字数 | 估算秒数 |
|---|---|---|---|---|---|
| TMP_EP001_SH001 | 1 | 角色A | 台词占位。 | 4 | 1.0 |

> 分镜前先逐句估算对白秒数（中文约 4–5 字/秒，仅作节奏参考，校验器不判断）；先交第 01 集样片确认节奏，再批量做余下集次。

## Shots

> camera_angle 只写具体镜头的机位；场景参考机位在基线场景 visual_prompt 与场景 anchor 里，不在本文件重复。

### TMP_EP001_SH001
episode_biz_id: TMP_EP_001
scene_occurrence_biz_id: TMP_EP001_OCC001
scene_biz_id: TMP_SCENE_001
shot_number: 1
shot_description: 示例：只写画面里看得见的东西（谁、在哪、动作、状态）。
shot_size: 中景
camera_angle: 平视
camera_movement: 缓慢推进
character_action: 示例：动作与表情，写本镜的临时状态（汗、湿、红眼），不写运镜语言
dialogue: 角色A：台词占位。
duration: 4.5
characters: TMP_CHARACTER_001、TMP_CHARACTER_002

### TMP_EP001_SH002
episode_biz_id: TMP_EP_001
scene_occurrence_biz_id: TMP_EP001_OCC001
scene_biz_id: TMP_SCENE_001
shot_number: 2
shot_description: 示例：道具特写——桌上摊着某件道具，谁的手停在上面。
shot_size: 特写
camera_angle: 略俯
camera_movement: 固定
character_action: 示例：手指按住封面，指节发白，不翻开
duration: 3.5
characters: TMP_CHARACTER_002
props: TMP_PROP_001

### TMP_EP001_SH003
episode_biz_id: TMP_EP_001
scene_occurrence_biz_id: TMP_EP001_OCC002
scene_biz_id: TMP_SCENE_002
shot_number: 3
shot_description: 示例：室外空间里人物走到某处停住，回头或被什么吸引。
shot_size: 全景
camera_angle: 略仰
camera_movement: 固定
character_action: 示例：停在路灯边缘，回头看了一眼，嘴唇动了下没出声
duration: 4
characters: TMP_CHARACTER_001

## Prompts

### TMP_PROMPT_007
owner_type: shot
owner_biz_id: TMP_EP001_SH001
prompt_type: image
purpose: shot_image
content: 镜头画面图：<视觉定位串，逐字复制 Project.visual_style>；中景、平视、缓慢推进。示例：写本镜画面——谁在哪、手里拿着什么、桌上有什么。人物外形按 TMP_CHARACTER_001、TMP_CHARACTER_002 锚点，本镜只加临时状态（衣服湿了、头发贴额角、脸上有汗）。构图：说明主体位置与留白方向。光线：说明主光方向与冷暖关系。不要改变锚点里的发型、脸型与服装款式，不新增陈设。
notes: 高风险：正面人脸可能被判定为写实真人；备选：过肩 / 半侧脸 / 背影 / 换视频模型


### TMP_PROMPT_008
owner_type: shot
owner_biz_id: TMP_EP001_SH001
prompt_type: video
purpose: shot_video
content: 镜头视频：承接同一画面，示例：写时长、动作变化、景别是否收近、机位是否移动；只允许写已定的运动（如推进不摇移）；光线与人物外观按锚点，不新增元素。（video 可选，不需要就整条删掉）

### TMP_PROMPT_009
owner_type: shot
owner_biz_id: TMP_EP001_SH002
prompt_type: image
purpose: shot_image
content: 镜头画面图：<视觉定位串>；特写、略俯、固定。示例：道具与手的画面，道具按 TMP_PROP_001 锚点，本镜只加使用状态（封面被按出浅痕）。构图：道具占画面下部，手从右上入画。光线：主光斜切，材质纹理清楚、不反光。人物只入画手部与前臂，外形按 TMP_CHARACTER_002 锚点。

### TMP_PROMPT_010
owner_type: shot
owner_biz_id: TMP_EP001_SH003
prompt_type: image
purpose: shot_image
content: 镜头画面图：<视觉定位串>；全景、略仰、固定。示例：人物在空间中的位置与动向。人物外形按 TMP_CHARACTER_001 锚点，本镜只加临时状态（头发被雨打湿、鞋上有水）。构图：人物偏右下，左侧留出纵深。光线：说明主光、环境光与冷暖对比。

## Relationships

> 分集只写 shot_character / shot_prop；character_relation 与 asset_reference 在基线，只引用；asset_variant 写在资产补充包，不在本集。

### TMP_REL_003
relation_kind: shot_character
source_biz_id: TMP_EP001_SH001
target_biz_id: TMP_CHARACTER_001
relation_type: 出场
description: 本镜角色A出场。

### TMP_REL_004
relation_kind: shot_character
source_biz_id: TMP_EP001_SH001
target_biz_id: TMP_CHARACTER_002
relation_type: 出场
description: 本镜角色B出场。

### TMP_REL_005
relation_kind: shot_character
source_biz_id: TMP_EP001_SH002
target_biz_id: TMP_CHARACTER_002
relation_type: 出场
description: 本镜角色B的手入画。

### TMP_REL_006
relation_kind: shot_prop
source_biz_id: TMP_EP001_SH002
target_biz_id: TMP_PROP_001
relation_type: 出场
description: 本镜道具A在桌面。

### TMP_REL_007
relation_kind: shot_character
source_biz_id: TMP_EP001_SH003
target_biz_id: TMP_CHARACTER_001
relation_type: 出场
description: 本镜角色A出场。

## ID Index（不导入，供下一轮引用）

| 类型 | TMP ID | 名称 | 定义于 |
|---|---|---|---|
| Episode | TMP_EP_001 | 示例第一集 | 基线，只引用 |
| Character | TMP_CHARACTER_001 | 角色A | 基线，只引用 |
| Character | TMP_CHARACTER_002 | 角色B | 基线，只引用 |
| Scene | TMP_SCENE_001 | 场景A | 基线，只引用 |
| Scene | TMP_SCENE_002 | 场景B | 基线，只引用 |
| Prop | TMP_PROP_001 | 道具A | 基线，只引用 |
| Prop | TMP_PROP_002 | 道具B（照片类） | 基线，只引用（本集未出场） |
| Script | TMP_SCRIPT_001 | 示例第一集剧本 | 第 1 集 |
| SceneOccurrence | TMP_EP001_OCC001 | 示例场次一 | 第 1 集 |
| SceneOccurrence | TMP_EP001_OCC002 | 示例场次二 | 第 1 集 |
| Shot | TMP_EP001_SH001 | 示例正打 | 第 1 集 |
| Shot | TMP_EP001_SH002 | 示例道具特写 | 第 1 集 |
| Shot | TMP_EP001_SH003 | 示例室外全景 | 第 1 集 |
| Prompt | TMP_PROMPT_007 | SH001 画面图 | 第 1 集 |
| Prompt | TMP_PROMPT_008 | SH001 视频 | 第 1 集 |
| Prompt | TMP_PROMPT_009 | SH002 画面图 | 第 1 集 |
| Prompt | TMP_PROMPT_010 | SH003 画面图 | 第 1 集 |
| Relationship | TMP_REL_003 | SH001→角色A（出场） | 第 1 集 |
| Relationship | TMP_REL_004 | SH001→角色B（出场） | 第 1 集 |
| Relationship | TMP_REL_005 | SH002→角色B（出场） | 第 1 集 |
| Relationship | TMP_REL_006 | SH002→道具A（出场） | 第 1 集 |
| Relationship | TMP_REL_007 | SH003→角色A（出场） | 第 1 集 |

---

# 附：形态 B 的新集元数据写法（一集一文件时才用，示例，不导入）

上一轮已导入基线、这一轮只给第 2 集时，Episode 允许在本集文件首次定义，且只定义一次；定义后其他文件只引用。


## Episodes
### 示例 · TMP_EP_002
episode_number: 2
title: 示例第二集标题
summary: 示例简介
estimated_duration: 12
notes: 形态 B 首次定义于本集文件，基线不再重复。


同时 ID Index 里写「Episode | TMP_EP_002 | 示例第二集 | 第 2 集」。不要在两份文件里各定义一次。
`

export const V15_BASELINE_TEMPLATE = V23_BASELINE_TEMPLATE
export const V15_EPISODE_TEMPLATE = V23_EPISODE_TEMPLATE
