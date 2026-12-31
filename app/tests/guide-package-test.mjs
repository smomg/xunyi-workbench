#!/usr/bin/env node
/**
 * 规范包自检（5 个文件：README / 整理指令 / 字段契约 / 共享基线模板 / 分集模板）
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/guide-package-test.mjs
 *
 * 覆盖：
 *   1) 包内恰好 6 个条目，无知识库文件名 / 内容
 *   2) 01 两阶段 +「共享基线 + 每集增量」流程、硬规则、视觉细节 / 锚点 / 镜头提示词要求
 *   3) 02 文件角色与章节边界、ID Index 格式、共享对象只定义一次 / 禁止重复定义 / 冲突处理、
 *      完整字段表与提示词规则仍保留
 *   4) 先单独 preview / commit 03 共享基线，再单独 preview / commit 04 分集：0 conflict / 0 skip，
 *      分集引用解析到已导入对象，最后无 TMP 残留
 *   5) zip 写盘、PK 头、大小 > 0；清单 5 项；源码不再引用 guide-package-data
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildGuidePackageEntries,
  episodeTemplateText,
  fieldContractText,
  guidePackageContents,
  organizeInstructionText,
  packageReadmeText,
  sharedBaselineTemplateText,
} from '../src/shared/guide-package.ts'
import { appApi, closeAllSessions, guideApi, sessionDb } from '../src/main/api/index.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const SRC = join(APP, 'src')
const TS = new Date().toISOString().replace(/[:.]/g, '-')
const OUT = join(APP, '.cache', `guide-package-${TS}`)
const ROOT = join(OUT, 'project')
// 基线新增一条 asset_reference 示例（TMP_REL_002）：14 → 15
const BASE_COUNT = 17
const EPISODE_COUNT = 16

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? `　${detail}` : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? `　${detail}` : '')) }
}
const head = (t) => console.log('\n' + t)
const q = (db, sql, ...a) => db.prepare(sql).get(...a)
const all = (db, sql, ...a) => db.prepare(sql).all(...a)

/** 解析 02 字段表：section（Project / Episode / …）→ Map(字段 → 必填标记) */
function contractMarks(md) {
  const out = new Map()
  let section = ''
  for (const raw of md.split('\n')) {
    const line = raw.trim()
    const h = /^##\s+([A-Za-z]+)/.exec(line)
    if (h) { section = h[1]; out.set(section, new Map()); continue }
    const row = /^\|\s*([a-z_]+)\s*\|\s*([^|]+?)\s*\|/.exec(line)
    if (row && section && out.has(section)) out.get(section).set(row[1], row[2])
  }
  return out
}

/** 递归列出 .ts / .tsx 源码文件 */
function walk(dir) {
  const out = []
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name)
    if (ent.isDirectory()) out.push(...walk(p))
    else if (/\.(ts|tsx)$/.test(ent.name)) out.push(p)
  }
  return out
}

rmSync(OUT, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })

try {
  const entries = buildGuidePackageEntries()
  const byName = new Map(entries.map((e) => [e.name, e.data]))
  const NAMES = [
    'README.md',
    '01_整理指令.md',
    '02_字段契约.md',
    '03_模板_共享基线.md',
    '04_模板_分集.md',
    'validate.py',
  ]

  // ---------------------------------------------------------------- 1
  head('① 6 个条目，无知识库')
  ok(entries.length === 6, '包内恰好 6 个条目', String(entries.length))
  ok(entries.map((e) => e.name).join('|') === NAMES.join('|'), '条目名称与顺序正确',
    entries.map((e) => e.name).join(' / '))
  ok(entries.every((e) => typeof e.data === 'string' && e.data.length > 0), '全部是文本条目且非空')
  ok(entries.every((e) => /\.md$/.test(e.name) || e.name === 'validate.py'), '不收 xlsx / json 模板')
  const badName = entries.filter((e) => /知识库/.test(e.name) || /02_题材|03_视觉/.test(e.name))
  ok(badName.length === 0, '没有知识库文件名', badName.map((e) => e.name).join(' / '))
  ok(!entries.some((e) => e.name === '02_最小字段契约.md' || e.name === '03_模板.md'),
    '旧文件名不再出现')
  const badText = entries.filter((e) => typeof e.data === 'string' && e.data.includes('知识库'))
  ok(badText.length === 0, '正文不含「知识库」字样', badText.map((e) => e.name).join(' / '))

  const readme = String(byName.get('README.md'))
  const readmeLines = readme.split('\n').filter((l) => /^\d+\.\s/.test(l.trim()))
  ok(readmeLines.length === 4, 'README 恰好四句话', String(readmeLines.length))
  ok(readme.includes('01_整理指令.md') && readme.includes('02_字段契约.md') &&
    readme.includes('03_模板_共享基线.md') && readme.includes('04_模板_分集.md'),
  'README 说明上传哪些文件')
  ok(readme.includes('视觉') && readme.includes('模板'), 'README 说明先问视觉方向、按模板输出')
  ok(readme.includes('共享基线') && readme.includes('增量') && readme.includes('ID Index'),
    'README 说明基线 + 增量 + ID Index')
  ok(readme.length < 500, 'README 不写长篇', `${readme.length} 字`)
  ok(readme.includes('UTF-8') && readme.includes('BOM') && readme.includes('GBK'),
    'README 说明文件编码约定（UTF-8 BOM / GBK）')

  // ---------------------------------------------------------------- 2
  head('② 01 整理指令 / 02 字段契约')
  const md01 = String(byName.get('01_整理指令.md'))
  ok(md01 === organizeInstructionText(), '01 条目与 organizeInstructionText 一致')
    ok(md01.length >= 2500 && md01.length <= 31000, '01 篇幅 2500–31000 字', `${md01.length} 字`)
    ok(md01.includes('视觉表现形式') && md01.includes('美术风格') &&
      md01.includes('影像质感') && md01.includes('色彩光影'), '01 含 4 个视觉维度')
    ok(md01.includes('视觉定位必须分两轮确认') && md01.includes('第一轮只让用户选表现形式')
      && md01.includes('第一轮只发 Q1，等用户回答后才进入第二轮')
      && !md01.includes('一次把画面比例、表现形式、对应美术风格、影像质感、色彩光影问清楚'),
      '01 要求两轮确认，移除易被压平的一次性问清表述')
    ok(md01.includes('Q1 视觉表现形式（必须列全五类') && md01.includes('不得把任何两维合并成一道题')
      && md01.includes('Q3 美术风格（候选只能取自 Q1 已选形式下的风格表')
      && md01.includes('Q1 为三维动画时必须同时给出卡通 / 风格化向')
      && md01.includes('不得编进 Q1–Q5 的编号'),
      '01 提问模板：Q1 列全五类且不带风格词，Q3 只在 Q1 后且从已选形式派生，三维分卡通向与写实向，建库范围独立')
    ok(md01.includes('负例（禁止这样问）') && md01.includes('把表现形式和美术风格合成一道题')
      && md01.includes('把五个维度压成一张并列编号表')
      && md01.includes('发问前自检') && md01.includes('Q1 是否单独成题，并列全五类形式'),
      '01 给出本次合并表的负例与发问前自检')
    ok(md01.includes('视觉定位确认记录') && md01.includes('题目原文、候选原文、用户选择、用户原话')
      && md01.includes('不得只留「1B/2C」类代号'),
      '01 要求确认记录包含题目 / 候选 / 选择 / 用户原话，不能只留代号')
    ok(md01.includes('Q1 用户选择是否写了规范形式名（有代号时一并保留），没有只写代号？')
      && md01.includes('Q2–Q5 用户选择是否写了规范名 / 规范值（有代号时一并保留），没有只写代号？')
      && md01.includes('Q3 候选是否都属于 Q1 已选形式'),
      '01 发问前自检补形式名 / 规范值 / Q3 归属三问')
    ok(md01.includes('盘点表末尾必须写一行建库范围结论')
      && md01.includes('建库范围：全量建库 / 先建本批 / 无需（依据：无设定清单 / 清单未覆盖全剧 / 其他原因）')
      && md01.includes('不得省略盘点表这一行'),
      '01 R-57 强制盘点表建库范围结论行（无需也写依据）')
    ok(md01.includes('代号展开复述确认') && md01.includes('并在 Project.notes 记入「代号展开复述确认」一行'),
      '01 代号展开复述确认写入 notes')
    ok(md01.includes('「三渲二」「卡通渲染」是渲染管线描述')
      && md01.includes('补充包没有 Project，由自己的盘点表写本批范围结论即可'),
      '01 明确三渲二 / 卡通渲染归属与补充包独立范围')
  ok(md01.includes('必须等用户逐项确认视觉定位'), '01 要求必须等用户确认视觉定位')
  ok(md01.includes('不能拿来直接决定画面风格') && md01.includes('不得先按题材猜一版'),
    '01 禁止按题材自动定风格')
  ok(md01.includes('不编造') && md01.includes('不改剧情') && md01.includes('缺信息'),
    '01 要求不编造 / 不改剧情 / 缺信息')
  ok(md01.includes('按集分批') && md01.includes('剧本原文尽量保留'), '01 要求按集分批、保留原文')
  ok(md01.includes('先输出共享基线') && md01.includes('逐集输出增量') &&
    md01.includes('共享基线'), '01 要求先基线后分集')
  ok(md01.includes('整本剧本单文件') && md01.includes('一集一文件') &&
    md01.includes('ID Index'), '01 含两种输入形态 A / B 与 ID Index')
  ok(md01.includes('规则以 02 为准') && md01.includes('01 只讲流程'),
    '01 只讲流程，字段与资产边界统一引用 02')
  ok(!md01.includes('### 视觉细节必须保留') &&
    !md01.includes('### 锚点提示词与镜头提示词必须产出'),
  '01 不再重复 02 的字段 / 锚点 / 镜头规则')
  ok(md01.includes('只输出 Markdown'), '01 只输出 md')
  ok(md01.includes('每个共享对象至少 1 条 anchor Prompt') &&
    md01.includes('每个镜头至少 1 条 shot_image Prompt'),
  '01 保留必须产出锚点与镜头提示词的流程要求')
  ok(md01.includes('默认流程与确认闸门') && md01.includes('不得跳过第 1 步盘点确认')
    && md01.includes('一次性做完'),
  '01 默认流程闸门：盘点确认 → 建库 → 第 01 集样片 → 批量，一次性做完不得跳步')
  ok(md01.includes('盘点表与 Characters / Scenes / Props 必须双向闭合')
    && md01.includes('由同批补充包定义') && md01.includes('每行用 | / ｜ 分隔至少三列')
    && md01.includes('多个不同 location_description 指向同一 TMP_SCENE')
    && md01.includes('跨批待核') && md01.includes('剥离后仍不同')
    && md01.includes('由 TMP_xxx 变化而来') && md01.includes('雨夜')
    && md01.includes('三口径统计（清单件数 / 剧本盘点件数 / 实际建库件数）')
    && md01.includes('三类差集：说话人−角色、场次地点−场景、剧本实物−道具')
    && md01.includes('场景合并：<原地点>→<TMP_SCENE_ID>｜理由：…'),
  '01 R-57 三方盘点对账 / 变体同批补充包 / 列表格式 / 三口径 / 三类差集 / 合并登记与静默复用 W')
  ok(md01.includes('分镜粒度与对白秒数表（R-61）')
    && md01.includes('单镜 duration 超过 15 秒报 W')
    && md01.includes('禁止用字数权重 / 字数比例 / 线性归一'),
  '01 R-61 镜头粒度与对白秒数表')

  const md02 = String(byName.get('02_字段契约.md'))
  ok(md02 === fieldContractText(), '02 条目与 fieldContractText 一致')
  ok(md02.includes('校验器映射') && md02.includes('R-20 角色锚点') &&
    md02.includes('R-31 道具依赖') && md02.includes('R-37 场景嵌入道具'),
  '02 恢复 R 编号与 validator 映射表')
  ok(md01.includes('版本与变更') && md01.includes('| v8 |') &&
    md01.includes('恢复 02 唯一字段契约'),
  '01 恢复版本表并记录 v8')
  ok(md02.includes('视觉定位确认记录') && md02.includes('Q1｜视觉表现形式｜题目：')
    && md02.includes('Q3｜美术风格｜依赖：Q1=<已选表现形式>')
    && md02.includes('不得只留「1B/2C/3②/4甲」类代号'),
  '02 R-29 定义视觉定位确认记录格式（Q1–Q5、Q3 依赖 Q1、建库范围单列）')
  ok(md02.includes('表现形式与美术风格必须分步确认') && md02.includes('Q3 的候选只来自 Q1 已选形式')
    && md02.includes('三维动画须同时列卡通向与写实向候选'),
  '02 R-60 要求表现形式与美术风格分步确认，三维分两向')
  ok(md02.includes('W：Project.notes 缺「视觉定位确认记录」')
    && md02.includes('Q3 候选含不属于已选形式的风格词')
    && md02.includes('无需（依据：…）」结论行')
    && md02.includes('视觉定位确认记录按 R-29 检查'),
  '02 映射表 R-29 / R-57 / R-60 同步列出新增校验')
  ok(md02.includes('「无需（依据：…）」只写在盘点表结论行')
    && md02.includes('补充包无 Project')
    && md02.includes('「三渲二 / 卡通渲染」同时允许二维与三维'),
  '02 明确 notes 范围行 / 补充包范围 / 三渲二归属口径')
  ok(md02.includes('有序无序列表 / 整行或标签加粗可识别')
    && md02.includes('说明性旁白忽略')
    && md02.includes('混合形式的 Q3 依赖可写「Q1=混合形式…」，也可写 Q1 已写明的层形式名'),
  '02 明确结论行 Markdown 容错、notes 旁白忽略与混合依赖层名口径')
  ok(md02.includes('找不到角色报 E') && md02.includes('其余未匹配一律报 E')
    && md02.includes('称谓后缀') && md02.includes('报 W 提示疑似新角色'),
  '02 R-44 未匹配说话人 E、称谓后缀 W')
  ok(md02.includes('仅限无台词、无固定身份、不反复入画') && md02.includes('宝宝、婴儿')
    && md02.includes('R-37 只约束场景锚点不重复定义道具外观')
    && md02.includes('手机短信 / 语音界面、单据、病历、通知单、打印件、白板'),
  '02 R-49 限定与无声固定角色 / R-30 载体反豁免 / R-37 反豁免')
  ok(md02.includes('R-61：镜头粒度与切镜') && md02.includes('单镜 duration 超过 15 秒报 W')
    && md02.includes('R-61 镜头粒度'),
  '02 R-61 正文与映射同步')
  ok(md02.includes('由同批补充包定义') && md02.includes('Characters / Scenes / Props 定义的每个对象')
    && md02.includes('多个不同 location_description 复用同一 TMP_SCENE')
    && md02.includes('template_mode 下也照常执行')
    && md02.includes('按文件 + 对象聚合为一条')
    && md02.includes('跨批待核') && md02.includes('剥括号内时段')
    && md02.includes('由 TMP_xxx 变化而来') && md02.includes('雨夜'),
  '02 映射同步 v39.47：变体跨包 / 三方对账 / 静默复用 / 模板闸门 / W 聚合')
  ok(md02.includes('02 不另写一份警告文案') && md02.includes('根因说明（不作为另一份告知文案')
    && md02.includes('无 Project、有共享对象且无分集对象的文件')
    && md02.includes('标题 / 文件名缺「资产补充包 / 补充基线」关键词报 W'),
  '02 同步 O1 结构角色判定与 O3 R-56 文案口径')
  ok(md01.includes('按所选形式逐题确认') && !md01.includes('并同时确认画幅')
    && md01.includes('展开结果须让用户复述确认一次')
    && md02.includes('展开结果须经用户复述确认一次'),
  '01/02 统一「逐题确认」与代号展开复述确认措辞')
  ok(md01.includes('如设定清单覆盖全剧、需要决定建库范围')
    && md02.includes('建库范围确认：全量建库 / 先建本批｜用户原话')
    && md02.includes('本轮无需范围确认时不写此行'),
  '01/02 建库范围确认按 R-57 条件触发，记录格式统一且不占用 Q 编号')
  // 新增 asset_reference 关系契约后篇幅上限提高到 10000
    ok(md02.length >= 3500 && md02.length <= 31000, '02 契约篇幅 3500–31000 字', `${md02.length} 字`)
  ok(md02.includes('文件角色与章节边界') &&
    md02.includes('基线必须有 Project 段'),
  '02 含文件角色与章节边界（基线侧）')
  ok(md02.includes('Scripts、SceneOccurrences、Shots、镜头 Prompt、shot_character / shot_prop 关系只在分集'),
    '02 含文件角色与章节边界（分集侧）')
  ok(md02.includes('ID Index（不导入，R-35）') && md02.includes('ID Index 不是数据章节'),
    '02 含 ID Index 格式并说明不导入')
  ok(md02.includes('共享对象只定义一次') && md02.includes('禁止重复定义') &&
    md02.includes('冲突处理'), '02 含共享对象一次定义 / 禁止重复 / 冲突处理')
  ok(md02.includes('TMP_PROJECT_001') && md02.includes('TMP_EP_001') &&
    md02.includes('TMP_SCRIPT_001') && md02.includes('TMP_CHARACTER_001') &&
    md02.includes('TMP_SCENE_001') && md02.includes('TMP_PROP_001') &&
    md02.includes('TMP_EP001_OCC001') && md02.includes('TMP_EP001_SH001') &&
    md02.includes('TMP_PROMPT_001') && md02.includes('TMP_REL_001') &&
    md02.includes('TMP_ISSUE_001'), '02 含全部对象临时 ID 规则')
  ok(md02.includes('同一资料包内唯一') && md02.includes('统一分配正式 ID') &&
    md02.includes('不要自己编 CHAR_001'), '02 说明临时 ID 只保证包内唯一、导入时换成正式 ID')
  ok(md02.includes('episode_number') && md02.includes('shot_number') &&
    md02.includes('episode_biz_id'), '02 含必填最小集')
  const allFields = [
    'name', 'project_type', 'description', 'visual_style', 'aspect_ratio', 'language', 'notes',
    'episode_number', 'title', 'summary', 'estimated_duration',
    'content', 'content_format', 'source_name',
    'aliases', 'gender', 'age', 'identity', 'appearance', 'clothing', 'personality', 'background',
    'location_type', 'fixed_elements', 'lighting', 'visual_prompt',
    'category', 'special_features', 'contains_person',
    'scene_number', 'time_of_day', 'interior_exterior', 'location_description', 'script_reference',
    'shot_description', 'shot_size', 'camera_angle', 'camera_movement', 'character_action',
    'dialogue', 'narration', 'duration', 'characters', 'props', 'source_script_reference',
    'owner_type', 'owner_biz_id', 'prompt_type', 'purpose',
    'relation_kind', 'source_biz_id', 'target_biz_id', 'relation_type',
    'object_type', 'object_biz_id', 'field_path', 'issue_type', 'original_content',
    'ai_suggestion', 'status',
  ]
  const missingFields = allFields.filter((f) => !md02.includes(`| ${f}|`))
  ok(missingFields.length === 0, '02 含 11 类对象的完整字段表', missingFields.join(' / '))
  const marks = contractMarks(md02)
  const mustBeYes = [
    ['Episode', 'title'],
    ['Script', 'episode_biz_id'], ['Script', 'title'],
    ['Character', 'gender'], ['Character', 'age'], ['Character', 'identity'],
    ['Character', 'clothing'], ['Character', 'personality'],
    ['Scene', 'location_type'], ['Scene', 'fixed_elements'],
    ['Prop', 'special_features'],
    ['SceneOccurrence', 'time_of_day'], ['SceneOccurrence', 'interior_exterior'],
    ['Shot', 'shot_size'], ['Shot', 'camera_angle'], ['Shot', 'camera_movement'],
    ['Shot', 'character_action'],
  ]
  const notYes = mustBeYes.filter(([s, f]) => marks.get(s)?.get(f) !== '是')
  ok(notYes.length === 0, '新增必填字段在 02 中标「是」',
    notYes.map(([s, f]) => `${s}.${f}=${marks.get(s)?.get(f)}`).join(' / '))
  const vpNotYes = ['Character', 'Scene', 'Prop']
    .filter((s) => marks.get(s)?.get('visual_prompt') !== '是')
  ok(vpNotYes.length === 0, '角色/场景/道具 visual_prompt 在 02 中标「是」',
    vpNotYes.map((s) => `${s}.visual_prompt=${marks.get(s)?.get('visual_prompt')}`).join(' / '))
  ok(marks.get('Shot')?.get('scene_occurrence_biz_id') === '建议',
    'Shot.scene_occurrence_biz_id 为建议必填')
  ok(marks.get('Shot')?.get('dialogue') === '条件', 'Shot.dialogue 为条件必填')
  ok(md02.includes('anchor') && md02.includes('shot_image') && md02.includes('shot_video'),
    '02 含 purpose 建议值 anchor / shot_image / shot_video')
  ok(md02.includes('资产边界（正向定义）') && md02.includes('Scene = 可复用空间常量') &&
    md02.includes('SceneOccurrence / Shot = 临时内容') &&
    md02.includes('角色 anchor = 固定外形') &&
    md02.includes('定妆照 / 三视图 / 脸部特写由工具的视图模板生成'),
  '02 正向写资产边界：Scene 常量 / 场次镜头临时内容 / 角色 anchor 固定外形')
  ok(md02.includes('画面包含角色A人像，五官按角色A锚点；道具仍是主体') &&
    md02.includes('画面元素限于该道具') && !md02.includes('左下角小尺寸正面脸部特写'),
  '02 道具锚点按 asset_reference 区分主体与人物，不再写旧左下角特写')
  ok(md02.includes('道具核心特征按这个正向清单写') &&
    md02.includes('外形 / 轮廓') && md02.includes('尺寸 / 比例') &&
    md02.includes('材质 / 颜色') && md02.includes('结构 / 部件') &&
    md02.includes('表面工艺 / 纹理') && md02.includes('状态 / 使用痕迹'),
  '02 道具核心特征使用正向六类清单')
  ok(md02.includes('contains_person') && md02.includes('none 无人') &&
    md02.includes('unnamed 无名人物') && md02.includes('character 已建角色') &&
    md02.includes('contains_person 的显式声明') &&
    md02.includes('contains_person 为空（旧数据 / 旧包）时按旧规则'),
  '02 Prop 表含 contains_person 值域，R-31 显式声明优先、空值按旧规则')
  ok(md02.includes('参考机位：空镜') && md02.includes('视角：人眼高度，正面平视，标准广角，画面水平') &&
    md02.includes('Shot.camera_angle 只写具体镜头的机位'),
  '02 规定场景参考机位写入 visual_prompt / anchor，不写进 Shot.camera_angle')
  ok(md02.includes('必须覆盖固定外形') && md02.includes('必须覆盖固定材质'),
    '02 要求 visual_prompt 覆盖固定外形 / 材质')
  ok(md02.includes('visual_prompt') && md02.includes('visual_style') &&
    md02.includes('visual_prompt 必填'), '02 含 visual_prompt 必填 / visual_style 建议规则')
  ok(md02.includes('hair') && md02.includes('表情') && md02.includes('材质') &&
    md02.includes('头发'), '02 说明头发 / 表情 / 材质等细项写法')
  ok(md02.includes('relation_kind') && md02.includes('character_relation') &&
    md02.includes('shot_character') && md02.includes('shot_prop'), '02 含关系三类')
  ok(md02.includes('asset_reference') && md02.includes('source 只能是道具') &&
    md02.includes('target 只能是角色') && md02.includes('face') && md02.includes('body'),
  '02 含 asset_reference：source 道具 / target 角色 / face|body')
  ok(md02.includes('与 shot_character / shot_prop 不同') &&
    md02.includes('镜头里出场') && md02.includes('道具外观依赖角色'),
  '02 说明 asset_reference 与 shot_* 的区别')
  ok(md02.includes('共享基线关系') && md02.includes('分集文件不写'),
    '02 说明 asset_reference 是共享基线关系')
  ok(md02.includes('source_biz_id') && md02.includes('target_biz_id') &&
    md02.includes('relation_type'), '02 含关系三元组字段名')
  ok(md02.includes('字段名必须用本契约的名字'), '02 禁止自造同义词')
  ok(md02.includes('不要编造'), '02 禁止编造缺失字段')
  ok(md02.includes('## 视觉设定推定') && md02.includes('视觉设定为推定，待用户确认'),
    '02 含视觉设定推定规则与标记要求')
  ok(md02.includes('没有推定的必填视觉字段视为不合格资料'),
    '02 无推定的必填视觉字段视为不合格资料')
  ok(md02.includes('剧本未交代') && md02.includes('field_path'),
    '02 推定 Issue 的 reason / field_path 要求')
  ok(md02.includes('推定只限视觉'), '02 推定只限视觉')

  // ---------------------------------------------------------------- 3
  head('③ 03 共享基线：章节边界与 ID Index')
  const md03 = String(byName.get('03_模板_共享基线.md'))
  ok(md03 === sharedBaselineTemplateText(), '03 条目与 sharedBaselineTemplateText 一致')
  ok(md03.includes('# 03 模板 · 共享基线'), '03 标题标明共享基线')
  ok(md03.includes('视觉定位确认记录') && md03.includes('Q1｜视觉表现形式｜题目：')
    && md03.includes('Q3｜美术风格｜依赖：Q1=<用户已选表现形式>')
    && md03.includes('建库范围确认：<全量建库 / 先建本批>｜用户原话')
    && md03.includes('代号展开复述确认（YYYY-MM-DD')
    && md03.includes('建库范围：无需（依据：'),
  '03 模板 Project.notes 带视觉定位确认记录骨架')
  for (const [key, label] of [
    ['## Project', '项目'], ['## Episodes', '集'], ['## Characters', '角色'],
    ['## Scenes', '场景'], ['## Props', '道具'], ['## Prompts', '锚点提示词'],
    ['## Relationships', '关系'], ['## Issues', 'Issue'],
  ]) ok(md03.includes(key), `03 含 ${label} 章节`)
  for (const [key, label] of [
    ['## Scripts', '剧本'], ['## SceneOccurrences', '场次'], ['## Shots', '镜头'],
  ]) ok(!md03.includes(key), `03 不写 ${label} 章节`)
  ok(!md03.includes('purpose: shot_image') && !md03.includes('owner_type: shot'),
    '03 不写镜头提示词')
  ok(md03.includes('name: 角色A') && md03.includes('name: 角色B') &&
    md03.includes('visual_prompt:'), '03 含角色A / 角色B与 visual_prompt')
  ok(md03.includes('visual_style:'), '03 含项目 visual_style')
  ok(md03.includes('character_relation') && !md03.includes('shot_character'),
    '03 只写 character_relation，不写 shot_*')
  ok(md03.includes('### TMP_REL_002') && md03.includes('relation_kind: asset_reference') &&
    md03.includes('source_biz_id: TMP_PROP_002') &&
    md03.includes('target_biz_id: TMP_CHARACTER_001') &&
    md03.includes('relation_type: face'),
  '03 有 asset_reference 示例：照片类道具 → 角色A（face）')
  ok(md03.includes('| Relationship | TMP_REL_002 |'), '03 ID Index 包含 asset_reference 关系')
  ok((md03.match(/purpose: anchor/g) ?? []).length >= 5, '03 共享对象都有 anchor Prompt',
    `${(md03.match(/purpose: anchor/g) ?? []).length} 条`)
  const charAnchorLines = md03.split('\n').filter((l) => l.startsWith('content: 角色锚点：'))
  ok(charAnchorLines.length === 2 &&
    charAnchorLines.every((l) => !l.includes('三视图') && !l.includes('左下角') &&
      !l.includes('构图：') && l.includes('头发')),
  '03 角色锚点只写固定外形，不再带旧视图排版', `${charAnchorLines.length} 条`)
  ok(md03.includes('场景为可复用空间常量'), '03 场景锚点正向写可复用空间常量')
  ok(!md03.includes('不出现人物'), '03 删掉「不出现人物」式统一尾句')
  ok(md03.includes('以道具为主体，纯色台面，画面元素限于该道具') &&
    md03.includes('画面包含角色A人像（TMP_CHARACTER_001），五官按角色A锚点；道具仍是主体'),
  '03 普通道具 / 照片类道具锚点分别正向写主体与人物边界')
  ok(md03.includes('notes: 视觉设定为推定，待用户确认'), '03 配角角色B带推定标记')
  ok(md03.includes('contains_person: none') && md03.includes('contains_person: character'),
    '03 两个道具分别声明 contains_person none / character')
  ok(md03.includes('object_biz_id: TMP_PROJECT_001') && md03.includes('field_path:'),
    '03 推定生成指向 Project 的批量 Issue')
  ok(md03.includes('年龄与外貌为推定，待用户确认'), '03 锚点提示词基于推定写外貌')
  ok((md03.match(/参考机位：空镜/g) ?? []).length >= 4 &&
    (md03.match(/视角：人眼高度，正面平视，标准广角，画面水平/g) ?? []).length >= 2,
  '03 两个场景的 visual_prompt 与场景锚点都写默认参考机位')

  // ---------------------------------------------------------------- 4
  head('④ 04 分集：只写增量，不重写共享对象')
  const md04 = String(byName.get('04_模板_分集.md'))
  ok(md04 === episodeTemplateText(), '04 条目与 episodeTemplateText 一致')
  ok(md04.includes('# 04 模板 · 分集'), '04 标题标明分集')
  for (const [key, label] of [
    ['## Scripts', '剧本'], ['## SceneOccurrences', '场次'], ['## Shots', '镜头'],
    ['## Prompts', '镜头提示词'], ['## Relationships', '关系'],
  ]) ok(md04.includes(key), `04 含 ${label} 章节`)
  for (const [key, label] of [
    ['## Project', 'Project'], ['## Characters', '角色'],
    ['## Scenes', '场景'], ['## Props', '道具'], ['## Issues', 'Issue'],
  ]) ok(!md04.includes(key), `04 不写 ${label} 章节`)
  const redefined = md04.split('\n').filter((l) =>
    /^### (TMP_PROJECT_|TMP_CHARACTER_|TMP_SCENE_|TMP_PROP_|TMP_EP_)/.test(l.trim()))
  ok(redefined.length === 0, '04 不重写 Project / 角色 / 场景 / 道具 / 集',
    redefined.join(' / '))
  ok(md04.includes('episode_biz_id: TMP_EP_001') && md04.includes('### TMP_SCRIPT_001') &&
    md04.includes('### TMP_EP001_OCC001') && md04.includes('### TMP_EP001_SH001'),
  '04 含本集 Script / SceneOccurrence / Shot')
  ok(md04.includes('purpose: shot_image') && md04.includes('prompt_type: image'),
    '04 含镜头 image Prompt')
  ok(md04.includes('camera_angle 只写具体镜头的机位'), '04 区分镜头机位与场景参考机位')
  ok(md04.includes('relation_kind: shot_character') &&
    md04.includes('target_biz_id: TMP_CHARACTER_001'),
  '04 的 shot_character 关系引用基线角色 TMP ID')
  ok(md04.includes('asset_reference') || md04.includes('基线'), '04 说明关系只引用基线')
  ok(md04.includes('### TMP_REL_003') && md04.includes('| Relationship | TMP_REL_003 |'),
    '04 的关系 ID 与基线 asset_reference 不撞号')
  ok(md04.includes('基线') && md04.includes('只引用'), '04 说明推定字段只引用、不重新推定')

  head('⑤ ID Index：两份模板末尾都输出，且说明不导入')
  ok(md03.includes('# ID Index') && md03.includes('| Project | TMP_PROJECT_001'),
    '03 末尾有 ID Index，列出项目 TMP ID')
  ok(md03.includes('| Character | TMP_CHARACTER_001 | 角色A'), '03 ID Index 列出角色A')
  ok(md04.includes('# ID Index') && md04.includes('| Script | TMP_SCRIPT_001') &&
    md04.includes('| Shot | TMP_EP001_SH001'), '04 末尾有 ID Index，列出本集新对象')
  ok(md04.includes('基线，只引用'), '04 ID Index 标明共享对象只引用')
  ok(md02.includes('每轮输出末尾附一份 ID Index') && md02.includes('ID Index（不导入，R-35）'),
    '02 说明 ID Index 用法与不导入')

  // ---------------------------------------------------------------- 6
  head('⑥ 先基线、后分集：两次真实导入')
  await appApi.project.create({ root: ROOT, name: '规范包自检' })
  const basePath = join(OUT, '03_模板_共享基线.md')
  writeFileSync(basePath, md03, 'utf8')
  const pvBase = await appApi.docImport.preview({ root: ROOT, filePath: basePath })
  console.log('    基线 summary = ' + JSON.stringify(pvBase.summary))
  ok(pvBase.summary.error === 0, '基线预览无 error', `error=${pvBase.summary.error}`)
  ok(pvBase.summary.conflict === 0, '基线预览 conflict=0', `conflict=${pvBase.summary.conflict}`)
  ok(pvBase.summary.skip === 0, '基线预览 skip=0', `skip=${pvBase.summary.skip}`)
  ok(pvBase.summary.create === BASE_COUNT, `基线预览 ${BASE_COUNT} 个对象全部 create`,
    `create=${pvBase.summary.create}`)

  const repBase = await appApi.docImport.commit({ root: ROOT, packageId: pvBase.packageId })
  console.log('    基线 report = ' + JSON.stringify({
    created: repBase.created, updated: repBase.updated, skipped: repBase.skipped,
    conflicts: repBase.conflicts, errors: repBase.errors,
  }))
  ok(repBase.errors === 0, '基线提交无 error')
  ok(repBase.conflicts === 0, '基线提交 conflict=0', `conflicts=${repBase.conflicts}`)
  ok(repBase.skipped === 0, '基线提交 skip=0', `skipped=${repBase.skipped}`)
  ok(repBase.created === BASE_COUNT, `基线提交 created=${BASE_COUNT}`, `created=${repBase.created}`)

  const db = sessionDb(ROOT)
  ok(q(db, `SELECT biz_id FROM doc_project_info WHERE id = 1`).biz_id === 'PROJECT_001',
    '项目 ID = PROJECT_001')
  ok(String(q(db, `SELECT visual_style FROM doc_project_info WHERE id = 1`)?.visual_style ?? '')
    .length > 0, '项目 visual_style 落库')
  ok(q(db, `SELECT biz_id FROM doc_character WHERE name = '角色A'`).biz_id === 'CHAR_001',
    '角色A存在且 ID = CHAR_001')
  ok(q(db, `SELECT biz_id FROM doc_character WHERE name = '角色B'`).biz_id === 'CHAR_002',
    '角色B存在且 ID = CHAR_002')
  ok(Number(q(db, `SELECT COUNT(*) AS n FROM doc_character`).n) === 2, '角色 2 个')
  ok(Number(q(db, `SELECT COUNT(*) AS n FROM doc_scene`).n) === 2, '场景 2 个')
  ok(Number(q(db, `SELECT COUNT(*) AS n FROM doc_prop`).n) === 2, '道具 2 个')
  ok(Number(q(db, `SELECT COUNT(*) AS n FROM doc_script`).n) === 0 &&
    Number(q(db, `SELECT COUNT(*) AS n FROM doc_shot`).n) === 0 &&
    Number(q(db, `SELECT COUNT(*) AS n FROM doc_scene_occurrence`).n) === 0,
  '基线里没有剧本 / 场次 / 镜头')
  const basePrompts = all(db, `SELECT * FROM doc_prompt`)
  ok(basePrompts.length === 6 && basePrompts.every((p) => p.purpose === 'anchor'),
    '基线 6 条 anchor Prompt', String(basePrompts.length))
  const alias = q(db,
    `SELECT object_name FROM doc_id_index WHERE object_type = 'alias:Character' AND biz_id = 'TMP_CHARACTER_001'`)
  ok(alias?.object_name === 'CHAR_001', '基线导入登记 TMP → 正式别名',
    String(alias?.object_name ?? '—'))

  const epPath = join(OUT, '04_模板_分集.md')
  writeFileSync(epPath, md04, 'utf8')
  const pvEp = await appApi.docImport.preview({ root: ROOT, filePath: epPath })
  console.log('    分集 summary = ' + JSON.stringify(pvEp.summary))
  ok(pvEp.summary.error === 0, '分集预览无 error', `error=${pvEp.summary.error}`)
  ok(pvEp.summary.conflict === 0, '分集预览 conflict=0', `conflict=${pvEp.summary.conflict}`)
  ok(pvEp.summary.skip === 0, '分集预览 skip=0', `skip=${pvEp.summary.skip}`)
  ok(pvEp.summary.create === EPISODE_COUNT, `分集预览 ${EPISODE_COUNT} 个对象全部 create`,
    `create=${pvEp.summary.create}`)

  const repEp = await appApi.docImport.commit({ root: ROOT, packageId: pvEp.packageId })
  console.log('    分集 report = ' + JSON.stringify({
    created: repEp.created, updated: repEp.updated, skipped: repEp.skipped,
    conflicts: repEp.conflicts, errors: repEp.errors,
  }))
  ok(repEp.errors === 0, '分集提交无 error')
  ok(repEp.conflicts === 0, '分集提交 conflict=0', `conflicts=${repEp.conflicts}`)
  ok(repEp.skipped === 0, '分集提交 skip=0', `skipped=${repEp.skipped}`)
  ok(repEp.created === EPISODE_COUNT, `分集提交 created=${EPISODE_COUNT}`, `created=${repEp.created}`)

  const script = q(db, `SELECT * FROM doc_script`)
  ok(script.biz_id === 'SCRIPT_001' && script.episode_biz_id === 'EP001',
    '剧本落库且归属已换正式集 ID', `${script.biz_id}→${script.episode_biz_id}`)
  const occ = q(db, `SELECT * FROM doc_scene_occurrence`)
  ok(occ.biz_id === 'EP001_OCC001' && occ.episode_biz_id === 'EP001' &&
    occ.scene_biz_id === 'SCENE_001', '场次落库且引用解析到已导入场景',
  `${occ.biz_id}→${occ.scene_biz_id}`)
  const shot = q(db, `SELECT * FROM doc_shot`)
  ok(shot.biz_id === 'EP001_SH001' && shot.episode_biz_id === 'EP001' &&
    shot.scene_occurrence_biz_id === 'EP001_OCC001' && shot.scene_biz_id === 'SCENE_001',
  '镜头落库且引用解析到已导入集 / 场次 / 场景')
  const prompts = all(db, `SELECT * FROM doc_prompt ORDER BY biz_id`)
  const shotPrompts = prompts.filter((p) => p.owner_type === 'shot')
  ok(prompts.length === 10, 'Prompt 共 10 条（基线 6 + 分集 4）', String(prompts.length))
  ok(shotPrompts.length === 4 && shotPrompts.every((p) => String(p.owner_biz_id).startsWith('EP001_SH')),
    '镜头 Prompt 归属已换正式镜头 ID', shotPrompts.map((p) => p.biz_id).join(' / '))
  ok(shotPrompts.some((p) => p.purpose === 'shot_image' && p.prompt_type === 'image') &&
    shotPrompts.some((p) => p.purpose === 'shot_video' && p.prompt_type === 'video'),
  '分集镜头 image + video Prompt 落库')
  const rels = all(db, `SELECT * FROM doc_relationship ORDER BY biz_id`)
  ok(rels.length === 7, '关系共 7 条（基线 2 + 分集 5）',
    String(rels.length))
  ok(rels.some((r) => r.relation_kind === 'character_relation' &&
    r.source_biz_id === 'CHAR_001' && r.target_biz_id === 'CHAR_002'),
  '基线角色关系引用已换正式 ID')
  const assetRef = rels.find((r) => r.relation_kind === 'asset_reference')
  ok(assetRef && assetRef.source_biz_id === 'PROP_002' &&
    assetRef.target_biz_id === 'CHAR_001' && assetRef.relation_type === 'face',
  '基线 asset_reference 落库：PROP_002 → CHAR_001 / face',
  `${assetRef?.source_biz_id}→${assetRef?.target_biz_id}/${assetRef?.relation_type}`)
  const shotRel = rels.find((r) => r.relation_kind === 'shot_character')
  ok(shotRel && shotRel.source_biz_id === 'EP001_SH001' &&
    shotRel.target_biz_id === 'CHAR_001', '分集 shot_character 引用解析到已导入角色',
  `${shotRel?.source_biz_id}→${shotRel?.target_biz_id}`)
  ok(Number(q(db, `SELECT COUNT(*) AS n FROM doc_character`).n) === 2,
    '分集导入没有重复创建角色')
  ok(Number(q(db, `SELECT COUNT(*) AS n FROM doc_project_info`).n) === 1,
    'Project 全库只有一行')
  const tmpIds = [
    ...all(db, `SELECT biz_id FROM doc_episode`),
    ...all(db, `SELECT biz_id FROM doc_character`),
    ...all(db, `SELECT biz_id FROM doc_scene`),
    ...all(db, `SELECT biz_id FROM doc_prop`),
    ...all(db, `SELECT biz_id FROM doc_scene_occurrence`),
    ...all(db, `SELECT biz_id FROM doc_shot`),
    ...all(db, `SELECT biz_id FROM doc_prompt`),
    ...all(db, `SELECT biz_id FROM doc_relationship`),
    ...all(db, `SELECT biz_id FROM doc_issue`),
  ].map((r) => String(r.biz_id ?? '')).filter((id) => id.startsWith('TMP_'))
  ok(tmpIds.length === 0, '库里没有 TMP_ 临时 ID', tmpIds.join(' / '))
  const issue = q(db, `SELECT * FROM doc_issue`)
  ok(issue.biz_id === 'ISSUE_001' && issue.status === 'pending' &&
    issue.object_biz_id === 'PROJECT_001', '推定 Issue 落库且指向 Project',
  `${issue.biz_id}/${issue.status}/${issue.object_biz_id}`)
  ok(String(issue.field_path ?? '').length > 0 && String(issue.description).includes('推定'),
    '推定 Issue 记录被推定字段并说明推定缺依据')
  const liuNotes = String(q(db, `SELECT notes FROM doc_character WHERE name = '角色B'`)?.notes ?? '')
  ok(liuNotes.includes('视觉设定为推定，待用户确认'), '推定标记随基线落库')
  ok(repBase.conflicts + repEp.conflicts === 0, '两次导入（基线 + 分集）仍 0 conflict',
    `base=${repBase.conflicts} / ep=${repEp.conflicts}`)

  // ---------------------------------------------------------------- 7
  head('⑦ zip 写盘与 packageContents')
  const zipPath = join(OUT, '规范包.zip')
  const saved = await guideApi.savePackage({ root: ROOT, filePath: zipPath })
  ok(saved.path === zipPath, '返回保存路径')
  ok(existsSync(zipPath), 'zip 已写盘')
  const zipBuf = readFileSync(zipPath)
  ok(statSync(zipPath).size > 0, 'zip 大小 > 0', `${zipBuf.length} 字节`)
  ok(zipBuf[0] === 0x50 && zipBuf[1] === 0x4b, 'zip 以 PK 开头', zipBuf.subarray(0, 2).toString('latin1'))
  ok(NAMES.every((n) => zipBuf.includes(Buffer.from(n))), 'zip 内含 6 个条目名')

  const files = await guideApi.packageContents()
  ok(files.length === 6, '清单 6 个文件', String(files.length))
  ok(files.map((f) => f.name).join('|') === NAMES.join('|'), '清单文件名与顺序正确')
  ok(files.every((f) => f.chars > 0), '每项都有大致字数')
  ok(files.find((f) => f.name === '02_字段契约.md')?.chars === md02.length, '02 字数一致')
  ok(guidePackageContents().length === 6, '纯函数清单与 API 一致')
  ok(packageReadmeText().length === files[0].chars, 'README 字数一致')

  const sources = walk(SRC)
  const offenders = sources.filter((p) => readFileSync(p, 'utf8').includes('guide-package-data'))
  ok(offenders.length === 0, '源码不再引用 guide-package-data',
    offenders.map((p) => relative(APP, p)).join(' / '))
  ok(!existsSync(join(SRC, 'shared', 'guide-package-data.ts')), '知识库数据文件已删除')
} catch (err) {
  fail++
  fails.push('脚本异常')
  console.error('\n❌ 脚本异常：', err)
} finally {
  try { closeAllSessions() } catch {}
  rmSync(OUT, { recursive: true, force: true })
}

console.log(`\n通过 ${pass} / 失败 ${fail}`)
if (fail > 0) {
  console.log('失败项：' + fails.join('；'))
  process.exitCode = 1
} else {
  console.log('✅ PASS —— 规范包：6 个条目、基线 / 分集边界、ID Index、两次真实导入、打包与清单')
}
