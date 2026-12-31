#!/usr/bin/env node
/**
 * 规范包 v2.3.9 · P3 变体生效集（仅 W）校验器场景（Python 实跑）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/asset-variant-effective-test.mjs
 *
 * 规则：只查 Props；结构合法且 notes 有唯一「第 N 集起使用」的变体；仅全部分集传入时启用。
 *   - 第 N 集前用本体：不报；同集并存（M == N）：不报；第 N 集起用变体：不报
 *   - 第 N 集前用变体（M < N）：W；第 N 集后仍用直接本体（M > N）：W（仅提示，不阻断）
 *   - 没有「第 N 集起使用」/ 多个不同 N：不启用
 *   - 分集未传齐：不报提前 / 过期本体 W，改给一条「变体生效集检查未启用」轻 W（v2.2.1）
 *   - 该轻 W（v2.3.1）：已传入至少一集但未传齐才发；缺失集号按区间压缩；纯资产自检一集不传不发
 *   - 「生效集后仍用本体」文案（v2.3.1）：不重复直接本体 ID（「以下镜头仍引用本体：…」）
 *   - 集号解析失败（v2.3.2）：独立「检查未启用」轻 W，不再被纯资产分支吞掉；与未传齐可同时出现；全部解析失败时不误报全部未传
 *   - 集号解析失败（v2.3.3）：该轻 W 附涉及文件名与错误集号
 *   - 轻 W（v2.3.4）：写明「本批生效集检查未执行」；补充包盘点行把基线定义对象标为变体 → E（跨文件）
 *   - 跨文件变体 E（v2.3.5）：行首为盘点行所在文件，对象定义文件写在文案里
 *   - 多文件同标变体 E（v2.3.6）：同一对象按（定义文件, 对象）聚一条 E，列出全部出错文件
 *   - 同一集多个镜头命中：按「文件 + 对象」聚合为一条 W、附镜号（v2.2.1）
 *   - 模板原样（基线 + 分集 + 合法补充包）：无 P3 W、无 E
 *   - L8 角色变体：只查提前使用（M < N）；不报生效集后仍用本体（换装不一定是替换）
 *   - L8 场景变体：与道具一致双向；引用取镜头 / 所属场次的 scene_biz_id；按文件 + 对象聚合
 *
 * 不启动 Electron、不联网；临时文件建在系统临时目录，跑完删除。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sharedBaselineTemplateText, episodeTemplateText } from '../src/shared/guide-package.ts'
import { VALIDATE_PY } from '../src/shared/guide-validator.ts'

const out = mkdtempSync(join(tmpdir(), 'dsh-guide-effect-'))
const base = sharedBaselineTemplateText()
const ep = episodeTemplateText()
let pass = 0
const fails = []

function ok(cond, name, detail = '') {
  if (cond) {
    pass += 1
    console.log(`  ✅ ${name}${detail ? '　' + detail : ''}`)
  } else {
    fails.push(name)
    console.log(`  ❌ ${name}${detail ? '　' + detail : ''}`)
  }
}
const head = (t) => console.log(`\n${t}`)

function run(name, files) {
  const dir = join(out, name)
  mkdirSync(dir, { recursive: true })
  const v = join(dir, 'validate.py')
  writeFileSync(v, VALIDATE_PY, 'utf8')
  const paths = files.map(([fileName, content]) => {
    const p = join(dir, fileName)
    writeFileSync(p, content, 'utf8')
    return p
  })
  const r = spawnSync('python', ['-X', 'utf8', v, ...paths], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`
  const m = /错误\s*(\d+)\s*条，警告\s*(\d+)\s*条/.exec(text)
  return {
    status: r.status,
    error: r.error?.code ?? null,
    out: text,
    errors: m ? Number(m[1]) : null,
    warnings: m ? Number(m[2]) : null,
  }
}

const P3_EARLY = '仍提前使用该变体'
const P3_BASE = '已生效，以下镜头仍引用本体'
const p3Count = (text) => (text.match(/R-53；仅 W/g) ?? []).length

// ---- 补充包：Props 变体 TMP_PROP_003 → 直接本体 TMP_PROP_001 ----
const supplement = (notes) => [
  '# 资产补充包 v2.3.9（测试）',
  '',
  '## 实物盘点表（不导入）',
  '',
  '| 出处 | 对象 / 实物 | 处置 |',
  '|---|---|---|',
  '| 第01集 / 场次1 | 道具C | 建 Prop → TMP_PROP_003 |',
  '',
  '建库范围：先建本批（依据：补充包测试）',
  '三口径统计（清单件数 / 剧本盘点件数 / 实际建库件数）：角色 0/0/0；场景 0/0/0；道具 1/1/1',
  '三类差集：',
  '说话人−角色：无',
  '场次地点−场景：无',
  '剧本实物−道具：无',
  '',
  '## Props',
  '### TMP_PROP_003',
  'name: 道具C',
  'category: 普通道具',
  'contains_person: none',
  'description: 补充包测试道具。',
  'special_features: 白色纸杯，杯口有折痕',
  'visual_prompt: 外形 / 轮廓：圆柱形纸杯',
  '尺寸 / 比例：约 200 毫升',
  '材质 / 颜色：白色纸杯',
  '结构 / 部件：杯体、杯口',
  '表面工艺 / 纹理：哑光',
  '状态 / 使用痕迹：杯口折痕',
  `notes: ${notes}`,
  '',
  '## Prompts',
  '### TMP_PROMPT_099',
  'owner_type: prop',
  'owner_biz_id: TMP_PROP_003',
  'prompt_type: image',
  'purpose: anchor',
  'content: 道具锚点：示例视觉定位；道具C（对齐直接本体 TMP_PROP_001 的锚点，只改变变化点）。核心特征：圆柱形纸杯，约 200 毫升，白色纸杯，杯体+杯口，哑光，杯口折痕。光线：柔和侧光。视角：45 度俯拍。比例 / 尺度：与真实尺寸一致。一致性：材质、尺寸、形状对齐 visual_prompt。',
  '',
  '## Relationships',
  '### TMP_REL_099',
  'relation_kind: asset_variant',
  'source_biz_id: TMP_PROP_003',
  'target_biz_id: TMP_PROP_001',
  'relation_type: variant',
  'description: 变体替代关系（测试）',
  '',
  '## ID Index（不导入）',
  '',
  '| 类型 | TMP ID | 名称 | 定义于 |',
  '|---|---|---|---|',
  '| Prop | TMP_PROP_003 | 道具C | 补充包 |',
  '| Prompt | TMP_PROMPT_099 | 道具C锚点 | 补充包 |',
  '| Relationship | TMP_REL_099 | 变体替代关系 | 补充包 |',
  '',
].join('\n')

// ---- 角色变体补充包：TMP_CHARACTER_003（角色C·雨衣）→ 直接本体 TMP_CHARACTER_001 ----
const charSupplement = (notes) => [
  '# 资产补充包 v2.3.9（角色变体测试）',
  '',
  '## 实物盘点表（不导入）',
  '',
  '| 出处 | 对象 / 实物 | 处置 |',
  '|---|---|---|',
  '| 第01集 / 场次1 | 角色C | 建 Character → TMP_CHARACTER_003 |',
  '',
  '建库范围：先建本批（依据：角色变体测试）',
  '三口径统计（清单件数 / 剧本盘点件数 / 实际建库件数）：角色 1/1/1；场景 0/0/0；道具 0/0/0',
  '三类差集：',
  '说话人−角色：无',
  '场次地点−场景：无',
  '剧本实物−道具：无',
  '',
  '## Characters',
  '### TMP_CHARACTER_003',
  'name: 角色C',
  'subject_type: human',
  'gender: 男',
  'age: 约 28 岁',
  'identity: 示例身份（普通职员）',
  'appearance: 示例：一段话写整体外貌——发型、身形、站姿、给人的第一印象。',
  'clothing: 黄色雨衣配深色长裤',
  'personality: 示例：安静、慢热；说话前先看对方一眼',
  `notes: ${notes}`,
  'visual_prompt: 头发：细软黑发，额前碎发',
  '面部：长脸，窄下颌',
  '眼神：看人时先抬眉',
  '气质：安静，慢热',
  '肤色：偏白，眼下淡青',
  '形体：偏瘦，肩窄',
  '衣着：黄色雨衣，袖口松垮',
  '配饰：左手腕黑色编织手绳',
  '',
  '## Prompts',
  '### TMP_PROMPT_101',
  'owner_type: character',
  'owner_biz_id: TMP_CHARACTER_003',
  'prompt_type: image',
  'purpose: anchor',
  'content: 角色锚点：示例视觉定位；角色C（对齐直接本体 TMP_CHARACTER_001 的锚点，只改变服装：黄色雨衣）。头发细软黑发、额前碎发，面部长脸、窄下颌，眼神看人时先抬眉，气质安静慢热，肤色偏白、眼下淡青，形体偏瘦、肩窄，黄色雨衣袖口松垮，左手腕黑色编织手绳。一致性：同一张脸、同一发型、同一身高比例、同一配饰位置；严格对齐 visual_prompt。',
  '',
  '## Relationships',
  '### TMP_REL_101',
  'relation_kind: asset_variant',
  'source_biz_id: TMP_CHARACTER_003',
  'target_biz_id: TMP_CHARACTER_001',
  'relation_type: variant',
  'description: 角色换装变体（测试）',
  '',
  '## ID Index（不导入）',
  '',
  '| 类型 | TMP ID | 名称 | 定义于 |',
  '|---|---|---|---|',
  '| Character | TMP_CHARACTER_003 | 角色C | 补充包 |',
  '| Prompt | TMP_PROMPT_101 | 角色C锚点 | 补充包 |',
  '| Relationship | TMP_REL_101 | 变体替代关系 | 补充包 |',
  '',
].join('\n')

// ---- 场景变体补充包：TMP_SCENE_003（场景C）→ 直接本体 TMP_SCENE_001 ----
const sceneSupplement = (notes) => [
  '# 资产补充包 v2.3.9（场景变体测试）',
  '',
  '## 实物盘点表（不导入）',
  '',
  '| 出处 | 对象 / 实物 | 处置 |',
  '|---|---|---|',
  '| 第01集 / 场次1 | 场景C | 建 Scene → TMP_SCENE_003 |',
  '',
  '建库范围：先建本批（依据：场景变体测试）',
  '三口径统计（清单件数 / 剧本盘点件数 / 实际建库件数）：角色 0/0/0；场景 1/1/1；道具 0/0/0',
  '三类差集：',
  '说话人−角色：无',
  '场次地点−场景：无',
  '剧本实物−道具：无',
  '',
  '## Scenes',
  '### TMP_SCENE_003',
  'name: 场景C',
  'location_type: 室内',
  'description: 示例：一句话写空间功能与行动限制（哪里窄、哪里挡人）。',
  'fixed_elements: 示例：浅灰地毯、白墙、玻璃隔断、成排办公桌',
  'lighting: 示例：冷白顶灯',
  'visual_style: 示例：中性室内，灰白主调',
  'visual_prompt: 空间类型与时代：示例，当代办公空间',
  '材质：示例，浅灰地毯、白色墙面、金属隔断',
  '陈设：示例，成排办公桌、折叠椅、显示器',
  '光线：示例，冷白顶灯从上方均匀落下',
  '氛围：示例，安静、整洁',
  '尺度：示例，中等开间，桌列之间留有通道',
  '参考机位：空镜',
  '视角：人眼高度，正面平视，标准广角，画面水平',
  `notes: ${notes}`,
  '',
  '## Prompts',
  '### TMP_PROMPT_102',
  'owner_type: scene',
  'owner_biz_id: TMP_SCENE_003',
  'prompt_type: image',
  'purpose: anchor',
  'content: 场景锚点：示例视觉定位；场景C（对齐直接本体 TMP_SCENE_001 的锚点，只改变变化点）。材质：浅灰地毯、白色墙面、金属隔断。陈设：成排办公桌、折叠椅、显示器。光线：冷白顶灯从上方均匀落下。氛围：安静、整洁。参考机位：空镜。视角：人眼高度，正面平视，标准广角，画面水平。比例 / 尺度：中等开间，桌列之间留有通道。一致性：材质、陈设位置、光线方向与 visual_prompt 逐项一致。',
  '',
  '## Relationships',
  '### TMP_REL_102',
  'relation_kind: asset_variant',
  'source_biz_id: TMP_SCENE_003',
  'target_biz_id: TMP_SCENE_001',
  'relation_type: variant',
  'description: 场景变化变体（测试）',
  '',
  '## ID Index（不导入）',
  '',
  '| 类型 | TMP ID | 名称 | 定义于 |',
  '|---|---|---|---|',
  '| Scene | TMP_SCENE_003 | 场景C | 补充包 |',
  '| Prompt | TMP_PROMPT_102 | 场景C锚点 | 补充包 |',
  '| Relationship | TMP_REL_102 | 变体替代关系 | 补充包 |',
  '',
].join('\n')

const NOTE_CHAIN = '资产变体，由 TMP_PROP_001 变化而来'
const CHAR_NOTE_CHAIN = '资产变体，由 TMP_CHARACTER_001 变化而来'
const SCENE_NOTE_CHAIN = '资产变体，由 TMP_SCENE_001 变化而来'
const charNoteFrom = (n) => `${CHAR_NOTE_CHAIN}，第 ${n} 集起使用`
const sceneNoteFrom = (n) => `${SCENE_NOTE_CHAIN}，第 ${n} 集起使用`
const wlines = (r) => r.out.split('\n').filter((l) => l.startsWith('[W]')).join(' || ')
const notesFrom = (n) => `${NOTE_CHAIN}，第 ${n} 集起使用`
const notesRaw = (tail) => `${NOTE_CHAIN}${tail}`

// 第 1 集用变体：props 字段与 shot_prop 关系都指向 TMP_PROP_003
const epUseVariant = ep
  .replace('props: TMP_PROP_001', 'props: TMP_PROP_003')
  .replace('target_biz_id: TMP_PROP_001\nrelation_type: 出场', 'target_biz_id: TMP_PROP_003\nrelation_type: 出场')

// 第 2 集：由模板全局换号得到（脚本 / 场次 / 镜头 / 提示词 / 关系全部独立）
const ID_MAP = {
  TMP_EP_001: 'TMP_EP_002',
  TMP_EP001_: 'TMP_EP002_',
  TMP_SCRIPT_001: 'TMP_SCRIPT_002',
  TMP_PROMPT_007: 'TMP_PROMPT_017',
  TMP_PROMPT_008: 'TMP_PROMPT_018',
  TMP_PROMPT_009: 'TMP_PROMPT_019',
  TMP_PROMPT_010: 'TMP_PROMPT_020',
  TMP_REL_003: 'TMP_REL_013',
  TMP_REL_004: 'TMP_REL_014',
  TMP_REL_005: 'TMP_REL_015',
  TMP_REL_006: 'TMP_REL_016',
  TMP_REL_007: 'TMP_REL_017',
}
const remap = (text) => text.replace(
  /TMP_EP_001|TMP_EP001_|TMP_SCRIPT_001|TMP_PROMPT_00[7-9]|TMP_PROMPT_010|TMP_REL_00[3-7]/g,
  (m) => ID_MAP[m],
)
const ep2Base = remap(ep)
  .replace('title: 示例第一集', 'title: 示例第二集')
  .replace('source_name: EP001.md', 'source_name: EP002.md')
const ep2UseVariant = ep2Base
  .replace('props: TMP_PROP_001', 'props: TMP_PROP_003')
  .replace('target_biz_id: TMP_PROP_001\nrelation_type: 出场', 'target_biz_id: TMP_PROP_003\nrelation_type: 出场')

// v2.2.1 聚合用例：EP001 的 SH002、SH003 两个镜头都提前使用变体 TMP_PROP_003
const epUseVariantTwice = epUseVariant
  .replace('characters: TMP_CHARACTER_001\n\n## Prompts', 'characters: TMP_CHARACTER_001\nprops: TMP_PROP_003\n\n## Prompts')
  .replace(/### TMP_REL_007\nrelation_kind: shot_character\nsource_biz_id: TMP_EP001_SH003\ntarget_biz_id: TMP_CHARACTER_001\nrelation_type: 出场\ndescription: 本镜角色A出场。\n/,
    '### TMP_REL_007\nrelation_kind: shot_character\nsource_biz_id: TMP_EP001_SH003\ntarget_biz_id: TMP_CHARACTER_001\nrelation_type: 出场\ndescription: 本镜角色A出场。\n\n### TMP_REL_008\nrelation_kind: shot_prop\nsource_biz_id: TMP_EP001_SH003\ntarget_biz_id: TMP_PROP_003\nrelation_type: 出场\ndescription: 本镜道具C在画面中。\n')
  .replace('| Relationship | TMP_REL_007 | SH003→角色A（出场） | 第 1 集 |',
    '| Relationship | TMP_REL_007 | SH003→角色A（出场） | 第 1 集 |\n| Relationship | TMP_REL_008 | SH003→道具C（出场） | 第 1 集 |')

// v2.2.1 聚合用例：EP002 的 SH002、SH003 两个镜头在生效集之后仍引用本体 TMP_PROP_001
const ep2BaseTwice = ep2Base
  .replace('characters: TMP_CHARACTER_001\n\n## Prompts', 'characters: TMP_CHARACTER_001\nprops: TMP_PROP_001\n\n## Prompts')
  .replace('## ID Index（不导入，供下一轮引用）',
    '### TMP_REL_018\nrelation_kind: shot_prop\nsource_biz_id: TMP_EP002_SH003\ntarget_biz_id: TMP_PROP_001\nrelation_type: 出场\ndescription: 本镜道具A在画面中。\n\n## ID Index（不导入，供下一轮引用）')
  .replace('| Relationship | TMP_REL_017 | SH003→角色A（出场） | 第 1 集 |',
    '| Relationship | TMP_REL_017 | SH003→角色A（出场） | 第 1 集 |\n| Relationship | TMP_REL_018 | SH003→道具A（出场） | 第 1 集 |')

// L8 角色变体：EP001 的 SH003 增加角色C（TMP_CHARACTER_003）出场（characters 字段 + shot_character 关系）
const epUseCharVariant = ep
  .replace('characters: TMP_CHARACTER_001\n\n## Prompts', 'characters: TMP_CHARACTER_001、TMP_CHARACTER_003\n\n## Prompts')
  .replace(/### TMP_REL_007\nrelation_kind: shot_character\nsource_biz_id: TMP_EP001_SH003\ntarget_biz_id: TMP_CHARACTER_001\nrelation_type: 出场\ndescription: 本镜角色A出场。\n/,
    '### TMP_REL_007\nrelation_kind: shot_character\nsource_biz_id: TMP_EP001_SH003\ntarget_biz_id: TMP_CHARACTER_001\nrelation_type: 出场\ndescription: 本镜角色A出场。\n\n### TMP_REL_008\nrelation_kind: shot_character\nsource_biz_id: TMP_EP001_SH003\ntarget_biz_id: TMP_CHARACTER_003\nrelation_type: 出场\ndescription: 本镜角色C（雨衣）出场。\n')
  .replace('| Relationship | TMP_REL_007 | SH003→角色A（出场） | 第 1 集 |',
    '| Relationship | TMP_REL_007 | SH003→角色A（出场） | 第 1 集 |\n| Relationship | TMP_REL_008 | SH003→角色C（出场） | 第 1 集 |')

// L8 场景变体：EP001 的场次一（TMP_EP001_OCC001）与所属 SH001 / SH002 改用场景C（TMP_SCENE_003）
const epUseSceneVariant = ep.split('scene_biz_id: TMP_SCENE_001').join('scene_biz_id: TMP_SCENE_003')

// 基线补一条 TMP_EP_002（episode_number: 2），其他不变
  const baseTwoEps = base
    .replace('\n## Characters\n', [
      '',
      '### TMP_EP_002',
      'episode_number: 2',
      'title: 示例第二集',
      'summary: 示例简介：第二集事件链。',
      'estimated_duration: 12',
      'notes: 测试用第二集元数据。',
      '',
      '## Characters',
      '',
    ].join('\n'))
    .replace('| Episode | TMP_EP_001 | 示例第一集标题 | 基线 |',
      '| Episode | TMP_EP_001 | 示例第一集标题 | 基线 |\n| Episode | TMP_EP_002 | 示例第二集 | 基线 |')

  // v2.3.2：三集夹具，用于验证缺失集号区间压缩（只传 EP001 时缺第 2–3 集）
  const baseThreeEps = baseTwoEps
    .replace('\n## Characters\n', [
      '',
      '### TMP_EP_003',
      'episode_number: 3',
      'title: 示例第三集',
      'summary: 示例简介：第三集事件链。',
      'estimated_duration: 12',
      'notes: 测试用第三集元数据。',
      '',
      '## Characters',
      '',
    ].join('\n'))
    .replace('| Episode | TMP_EP_002 | 示例第二集 | 基线 |',
      '| Episode | TMP_EP_002 | 示例第二集 | 基线 |\n| Episode | TMP_EP_003 | 示例第三集 | 基线 |')

  const files = (b, supp, eps) => [
  ['baseline.md', b],
  ['supplement-variant.md', supp],
  ...eps.map((text, i) => [`episode${i + 1}.md`, text]),
]

try {
  head('A 模板原样：无 P3 W、无 E')
  const tpl = run('template', files(base, supplement(notesFrom(2)), [ep]))
  ok(!tpl.error && tpl.status === 0 && tpl.errors === 0, '模板 + 补充包预览校验无 E', `status=${tpl.status} E=${tpl.errors} W=${tpl.warnings}` + (tpl.errors ? ' E详解=' + tpl.out.split('\n').filter((l) => l.startsWith('[E]')).join(' || ') : ''))
  ok(tpl.out && !tpl.out.includes(P3_EARLY) && !tpl.out.includes(P3_BASE),
    '模板 + 补充包无 P3 W（生成集前用本体，正常）', `W=${tpl.warnings}`)

  head('B 不报的场景（例外 / 正常）')
  const bBaseBefore = run('base-before', files(base, supplement(notesFrom(2)), [ep]))
  ok(bBaseBefore.status === 0 && !bBaseBefore.out.includes(P3_EARLY) && !bBaseBefore.out.includes(P3_BASE),
    '第 2 集起使用、EP001 用本体（生效集前）→ 不报', `E=${bBaseBefore.errors} W=${bBaseBefore.warnings}`)

  const bCoexist = run('same-episode-coexist', files(base, supplement(notesFrom(1)), [ep]))
  ok(bCoexist.status === 0 && !bCoexist.out.includes(P3_EARLY) && !bCoexist.out.includes(P3_BASE),
    '第 1 集起使用、EP001 仍用本体（同集并存）→ 不报', `E=${bCoexist.errors} W=${bCoexist.warnings}`)

  const bVariantAtN = run('variant-at-n', files(base, supplement(notesFrom(1)), [epUseVariant]))
  ok(bVariantAtN.status === 0 && bVariantAtN.errors === 0 && !bVariantAtN.out.includes(P3_EARLY) && !bVariantAtN.out.includes(P3_BASE),
    '第 1 集起使用、EP001 用变体（生效集正常使用）→ 不报', `E=${bVariantAtN.errors} W=${bVariantAtN.warnings}`)

  head('C 命中 W：提前使用变体（M < N）')
  const cEarly = run('early-use', files(base, supplement(notesFrom(2)), [epUseVariant]))
  ok(cEarly.status === 0 && cEarly.errors === 0, '提前使用只报 W，不升 E（status=0）', `status=${cEarly.status} E=${cEarly.errors}`)
  ok(cEarly.out.includes(P3_EARLY) && cEarly.out.includes('TMP_PROP_003') && cEarly.out.includes('TMP_PROP_001')
    && cEarly.out.includes('第 2 集起使用') && cEarly.out.includes('TMP_EP001_SH002（第1集）') && cEarly.out.includes('R-53；仅 W'),
  '提前使用 → W 指明变体 / 直接本体 / 生效集 / 实际集 / 镜头', (p3Count(cEarly.out) ? '命中' : '未命中') + ' | ' + cEarly.out.split('\n').filter((l) => l.startsWith('[W]')).join(' || '))

  const cAgg = run('early-use-aggregate', files(base, supplement(notesFrom(2)), [epUseVariantTwice]))
  ok(cAgg.status === 0 && cAgg.errors === 0 && (cAgg.out.match(/仍提前使用该变体/g) ?? []).length === 1
    && (cAgg.out.match(/R-53；仅 W/g) ?? []).length === 1
    && cAgg.out.includes('TMP_EP001_SH002（第1集）') && cAgg.out.includes('TMP_EP001_SH003（第1集）'),
  '同集两个镜头提前用变体 → 按文件 + 对象聚合为一条 W，附两个镜号', `E=${cAgg.errors} W=${cAgg.warnings}`)

  head('D 命中 W：生效集后仍用直接本体（M > N）')
  const dBaseAfter = run('base-after', files(baseTwoEps, supplement(notesFrom(1)), [ep, ep2Base]))
  ok(dBaseAfter.status === 0 && dBaseAfter.errors === 0,
    '两集齐传、第 1 集起使用变体：EP002 仍用本体只报 W', `status=${dBaseAfter.status} E=${dBaseAfter.errors} W=${dBaseAfter.warnings}`)
  ok(dBaseAfter.out.includes(P3_BASE) && dBaseAfter.out.includes('TMP_EP002_SH002（第2集）')
    && dBaseAfter.out.includes('TMP_PROP_001') && dBaseAfter.out.includes('TMP_PROP_003')
    && dBaseAfter.out.includes('notes 写第 1 集起使用') && dBaseAfter.out.includes('R-53；仅 W'),
  'EP002 仍用直接本体 → W 指明集号 / 本体 / 已生效变体（新文案）')
  ok(!dBaseAfter.out.includes('TMP_EP001_SH002'),
    'EP001 同集并存（M == N）不报、不出现在 W 镜号清单（只命中 EP002 一镜）')

  const dAgg = run('base-after-aggregate', files(baseTwoEps, supplement(notesFrom(1)), [ep, ep2BaseTwice]))
  ok(dAgg.status === 0 && dAgg.errors === 0 && (dAgg.out.match(/以下镜头仍引用本体/g) ?? []).length === 1
    && (dAgg.out.match(/R-53；仅 W/g) ?? []).length === 1
    && dAgg.out.includes('TMP_EP002_SH002（第2集）') && dAgg.out.includes('TMP_EP002_SH003（第2集）'),
  'EP002 两个镜头仍用直接本体 → 按文件 + 对象聚合为一条 W，附两个镜号', `E=${dAgg.errors} W=${dAgg.warnings}`)

  const dVariantOk = run('base-then-variant', files(baseTwoEps, supplement(notesFrom(1)), [ep, ep2UseVariant]))
  ok(dVariantOk.status === 0 && dVariantOk.errors === 0 && !dVariantOk.out.includes(P3_EARLY) && !dVariantOk.out.includes(P3_BASE),
    'EP001 用本体（同集并存）、EP002 用变体 → 全部不报', `E=${dVariantOk.errors} W=${dVariantOk.warnings}`)

  head('E 不启用的场景')
  const eNoPhrase = run('no-effective-phrase', files(base, supplement(notesRaw('')), [epUseVariant]))
  ok(eNoPhrase.status === 0 && !eNoPhrase.out.includes(P3_EARLY) && !eNoPhrase.out.includes(P3_BASE),
    'notes 没有「第 N 集起使用」→ 不启用（即使 EP001 提前用了变体）', `E=${eNoPhrase.errors} W=${eNoPhrase.warnings}`)

  const eMultiN = run('multi-n', files(base, supplement(notesRaw('，第 2 集起使用；第 4 集起使用另一版')), [epUseVariant]))
  ok(eMultiN.status === 0 && !eMultiN.out.includes(P3_EARLY) && !eMultiN.out.includes(P3_BASE),
    'notes 有多个不同 N → 不启用（不猜测）', `E=${eMultiN.errors} W=${eMultiN.warnings}`)

  const ePartial = run('partial-episodes', files(baseTwoEps, supplement(notesFrom(2)), [epUseVariant]))
  ok(ePartial.status === 0 && ePartial.errors === 0 && ePartial.warnings === 1
    && ePartial.out.includes('变体生效集检查未启用') && ePartial.out.includes('分集未传齐')
    && ePartial.out.includes('已声明 2 集') && ePartial.out.includes('缺第 2 集')
    && !ePartial.out.includes(P3_EARLY) && !ePartial.out.includes(P3_BASE),
    '基线声明 EP001+EP002 但只传 EP001（分集未传齐）→ 只给一条「检查未启用」轻 W，不报提前 / 过期本体 W', `E=${ePartial.errors} W=${ePartial.warnings}` + (ePartial.warnings === 1 ? '' : ' W详解=' + ePartial.out.split('\n').filter((l) => l.startsWith('[W]')).join(' || ')))

  // v2.3.2：纯资产自检（一集分集都不传）不给「检查未启用」轻 W，避免固定噪音
  const eNoEpisodes = run('no-episodes-passed', files(base, supplement(notesFrom(2)), []))
  ok(eNoEpisodes.status === 0 && eNoEpisodes.errors === 0
    && !eNoEpisodes.out.includes('变体生效集检查未启用')
    && !eNoEpisodes.out.includes(P3_EARLY) && !eNoEpisodes.out.includes(P3_BASE),
  '纯资产自检：基线 + 补充包、一集分集都不传 → 不发「检查未启用」轻 W、不报提前 / 过期本体 W', `E=${eNoEpisodes.errors} W=${eNoEpisodes.warnings}` + (eNoEpisodes.warnings ? ' W详解=' + wlines(eNoEpisodes) : ''))

  // v2.3.2：声明 3 集只传 EP001 → 缺第 2–3 集按区间压缩
  const eRange = run('partial-episodes-range', files(baseThreeEps, supplement(notesFrom(2)), [epUseVariant]))
  ok(eRange.status === 0 && eRange.errors === 0 && eRange.out.includes('变体生效集检查未启用')
    && eRange.out.includes('已声明 3 集') && eRange.out.includes('缺第 2–3 集，共 2 集')
    && !eRange.out.includes('缺第 2、3 集')
    && !eRange.out.includes(P3_EARLY) && !eRange.out.includes(P3_BASE),
  '基线声明 3 集只传 EP001（缺第 2–3 集）→ 缺失集号按区间压缩为「第 2–3 集，共 2 集」', `E=${eRange.errors} W=${eRange.warnings}` + (eRange.warnings === 1 ? '' : ' W详解=' + wlines(eRange)))

  // v2.3.2：集号解析失败不再被纯资产自检分支吞掉；单独提示为独立轻 W
  const epBadEpisode = epUseVariant
    .split('episode_biz_id: TMP_EP_001').join('episode_biz_id: TMP_EP_099')
  const eUnresolvable = run('unresolvable-only', files(base, supplement(notesFrom(2)), [epBadEpisode]))
  ok(eUnresolvable.out.includes('有分集集号无法解析到 Episodes 定义')
    && eUnresolvable.out.includes('变体生效集检查未启用')
    && eUnresolvable.out.includes('本批生效集检查未执行')
    && eUnresolvable.out.includes('涉及文件：episode1.md') && eUnresolvable.out.includes('集号：TMP_EP_099')
    && !eUnresolvable.out.includes('分集未传齐')
    && !eUnresolvable.out.includes(P3_EARLY) && !eUnresolvable.out.includes(P3_BASE),
  '分集集号无法解析（唯一一份分集）→ 给独立的「检查未启用」轻 W，且不误报「分集未传齐」', `status=${eUnresolvable.status} E=${eUnresolvable.errors} W=${eUnresolvable.warnings}` + (eUnresolvable.warnings === 1 ? '' : ' W详解=' + wlines(eUnresolvable)))

  // v2.3.2：混合：EP001 正常 + EP002 集号解析失败 → 「未传齐」与「集号无法解析」两条并存
  const ep2Unresolvable = ep2Base
    .split('episode_biz_id: TMP_EP_002').join('episode_biz_id: TMP_EP_099')
  const eMixedUnresolvable = run('unresolvable-mixed', files(baseTwoEps, supplement(notesFrom(2)), [ep, ep2Unresolvable]))
  ok(eMixedUnresolvable.out.includes('分集未传齐') && eMixedUnresolvable.out.includes('本批缺第 2 集')
    && eMixedUnresolvable.out.includes('有分集集号无法解析到 Episodes 定义')
    && eMixedUnresolvable.out.includes('本批生效集检查未执行')
    && eMixedUnresolvable.out.includes('涉及文件：episode2.md') && !eMixedUnresolvable.out.includes('涉及文件：episode1.md')
    && eMixedUnresolvable.out.includes('集号：TMP_EP_099')
    && (eMixedUnresolvable.out.match(/变体生效集检查未启用/g) ?? []).length === 2
    && !eMixedUnresolvable.out.includes(P3_EARLY) && !eMixedUnresolvable.out.includes(P3_BASE),
  '混合：EP001 正常 + 一份集号不可解析 → 同时给「未传齐」与「集号无法解析」两条轻 W', `status=${eMixedUnresolvable.status} E=${eMixedUnresolvable.errors} W=${eMixedUnresolvable.warnings}` + (eMixedUnresolvable.warnings === 2 ? '' : ' W详解=' + wlines(eMixedUnresolvable)))

  head('G 角色变体（L8）：只查「提前使用」，不查生效集后仍用本体')
  const gCharBefore = run('char-base-before', files(base, charSupplement(charNoteFrom(2)), [ep]))
  ok(gCharBefore.status === 0 && gCharBefore.errors === 0 && gCharBefore.warnings === 0
    && !gCharBefore.out.includes(P3_EARLY) && !gCharBefore.out.includes(P3_BASE),
  '角色变体第 2 集起使用、EP001 用本体（生效集前）→ 0E0W', `E=${gCharBefore.errors} W=${gCharBefore.warnings}` + (gCharBefore.warnings ? ' W详解=' + wlines(gCharBefore) : ''))

  const gCharEarly = run('char-early-use', files(base, charSupplement(charNoteFrom(2)), [epUseCharVariant]))
  ok(gCharEarly.status === 0 && gCharEarly.errors === 0
    && (gCharEarly.out.match(/仍提前使用该变体/g) ?? []).length === 1
    && gCharEarly.out.includes(P3_EARLY) && gCharEarly.out.includes('TMP_CHARACTER_003') && gCharEarly.out.includes('TMP_CHARACTER_001')
    && gCharEarly.out.includes('第 2 集起使用') && gCharEarly.out.includes('TMP_EP001_SH003（第1集）') && gCharEarly.out.includes('R-53；仅 W'),
  '角色变体提前使用（EP001 SH003 出场）→ W 指明变体 / 直接本体 / 生效集 / 镜号', `E=${gCharEarly.errors} W=${gCharEarly.warnings}` + (gCharEarly.warnings && gCharEarly.warnings !== 1 ? ' W详解=' + wlines(gCharEarly) : ''))

  const gCharAtN = run('char-use-at-n', files(base, charSupplement(charNoteFrom(1)), [epUseCharVariant]))
  ok(gCharAtN.status === 0 && gCharAtN.errors === 0 && !gCharAtN.out.includes(P3_EARLY) && !gCharAtN.out.includes(P3_BASE),
    '角色变体第 1 集起使用、EP001 用变体（M == N）→ 不报', `E=${gCharAtN.errors} W=${gCharAtN.warnings}` + (gCharAtN.warnings ? ' W详解=' + wlines(gCharAtN) : ''))

  const gCharNoBaseAfter = run('char-no-base-after', files(baseTwoEps, charSupplement(charNoteFrom(1)), [ep, ep2Base]))
  ok(gCharNoBaseAfter.status === 0 && gCharNoBaseAfter.errors === 0 && gCharNoBaseAfter.warnings === 0
    && !gCharNoBaseAfter.out.includes(P3_EARLY) && !gCharNoBaseAfter.out.includes(P3_BASE),
  '角色变体第 1 集起使用、EP002 仍用本体（M > N）→ 角色不报「生效集后仍用本体」（换装≠替换）', `E=${gCharNoBaseAfter.errors} W=${gCharNoBaseAfter.warnings}` + (gCharNoBaseAfter.warnings ? ' W详解=' + wlines(gCharNoBaseAfter) : ''))

  head('H 场景变体（L8）：与道具一致的双向检查')
  const hSceneBefore = run('scene-base-before', files(base, sceneSupplement(sceneNoteFrom(2)), [ep]))
  ok(hSceneBefore.status === 0 && hSceneBefore.errors === 0 && hSceneBefore.warnings === 0
    && !hSceneBefore.out.includes(P3_EARLY) && !hSceneBefore.out.includes(P3_BASE),
  '场景变体第 2 集起使用、EP001 用本体（生效集前）→ 0E0W', `E=${hSceneBefore.errors} W=${hSceneBefore.warnings}` + (hSceneBefore.warnings ? ' W详解=' + wlines(hSceneBefore) : ''))

  const hSceneEarly = run('scene-early-use', files(base, sceneSupplement(sceneNoteFrom(2)), [epUseSceneVariant]))
  ok(hSceneEarly.status === 0 && hSceneEarly.errors === 0
    && (hSceneEarly.out.match(/仍提前使用该变体/g) ?? []).length === 1
    && hSceneEarly.out.includes(P3_EARLY) && hSceneEarly.out.includes('TMP_SCENE_003') && hSceneEarly.out.includes('TMP_SCENE_001')
    && hSceneEarly.out.includes('TMP_EP001_SH001（第1集）') && hSceneEarly.out.includes('TMP_EP001_SH002（第1集）')
    && hSceneEarly.out.includes('R-53；仅 W'),
  '场景变体提前使用（EP001 的 SH001 / SH002）→ 聚合为一条 W，附两个镜号', `E=${hSceneEarly.errors} W=${hSceneEarly.warnings}` + (hSceneEarly.warnings && hSceneEarly.warnings !== 1 ? ' W详解=' + wlines(hSceneEarly) : ''))

  const hSceneBaseAfter = run('scene-base-after', files(baseTwoEps, sceneSupplement(sceneNoteFrom(1)), [ep, ep2Base]))
  ok(hSceneBaseAfter.status === 0 && hSceneBaseAfter.errors === 0
    && (hSceneBaseAfter.out.match(/以下镜头仍引用本体/g) ?? []).length === 1
    && hSceneBaseAfter.out.includes(P3_BASE) && hSceneBaseAfter.out.includes('TMP_SCENE_003') && hSceneBaseAfter.out.includes('TMP_SCENE_001')
    && hSceneBaseAfter.out.includes('TMP_EP002_SH001（第2集）') && hSceneBaseAfter.out.includes('TMP_EP002_SH002（第2集）')
    && !hSceneBaseAfter.out.includes('TMP_EP001_SH001（第1集）') && hSceneBaseAfter.out.includes('R-53；仅 W'),
  'EP002 仍用场景直接本体（SH001 / SH002）→ 聚合为一条 W，附两个镜号；EP001（M == N）不报', `E=${hSceneBaseAfter.errors} W=${hSceneBaseAfter.warnings}` + (hSceneBaseAfter.warnings && hSceneBaseAfter.warnings !== 1 ? ' W详解=' + wlines(hSceneBaseAfter) : ''))

  head('I 变体归属：跨文件盘点行（v2.3.4；v2.3.5 修正 E 行首文件）')
  const crossBadSupplement = supplement(notesFrom(2)).replace(
    '| 第01集 / 场次1 | 道具C | 建 Prop → TMP_PROP_003 |',
    '| 第01集 / 场次1 | 道具C | 建 Prop → TMP_PROP_003 |\n| 第01集 / 场次1 | 道具A | 建资产变体 → TMP_PROP_001（由 TMP_PROP_002 变化而来） |')
  const iCrossRow = run('cross-file-variant-row', files(base, crossBadSupplement, [ep]))
  ok(iCrossRow.status === 1 && iCrossRow.out.includes('R-53 盘点行')
    && iCrossRow.out.includes('不得写在共享基线')
    && iCrossRow.out.includes('supplement-variant.md｜TMP_PROP_001：R-53 盘点行')
    && iCrossRow.out.includes('定义在共享基线（baseline.md）的 TMP_PROP_001')
    && !iCrossRow.out.includes('baseline.md｜TMP_PROP_001：R-53 盘点行')
    && (iCrossRow.out.match(/R-53 盘点行/g) ?? []).length === 1,
  '补充包盘点行把基线定义的 TMP_PROP_001 标为资产变体 → E 行首为补充包文件，对象所属文件写在文案里', `status=${iCrossRow.status} E=${iCrossRow.errors} W=${iCrossRow.warnings}` + (iCrossRow.errors === 1 ? '' : ' E详解=' + iCrossRow.out.split('\n').filter((l) => l.startsWith('[E]')).join(' || ')))

  head('J 跨文件变体归属：多文件同标一对象聚合（v2.3.6）')
  const multiSupp = supplement(notesFrom(2)).replace(
    '| 第01集 / 场次1 | 道具C | 建 Prop → TMP_PROP_003 |',
    '| 第01集 / 场次1 | 道具C | 建 Prop → TMP_PROP_003 |\n| 第01集 / 场次1 | 道具A | 建资产变体 → TMP_PROP_001（由 TMP_PROP_002 变化而来） |')
  const jMulti = run('cross-file-variant-multi', [
    ['baseline.md', base],
    ['supplement-variant-2.md', multiSupp],
    ['supplement-variant.md', multiSupp],
    ['episode1.md', ep],
  ])
  ok((jMulti.out.match(/R-53 盘点行/g) ?? []).length === 1
    && jMulti.out.includes('supplement-variant-2.md｜TMP_PROP_001：R-53 盘点行（supplement-variant-2.md、supplement-variant.md）')
    && jMulti.out.includes('定义在共享基线（baseline.md）的 TMP_PROP_001'),
  '两个补充包的盘点行都把基线 TMP_PROP_001 标为变体 → 聚合成 1 条 E，列出全部出错文件', `status=${jMulti.status} E=${jMulti.errors} W=${jMulti.warnings}` + ((jMulti.out.match(/R-53 盘点行/g) ?? []).length === 1 ? '' : ' E详解=' + jMulti.out.split('\n').filter((l) => l.startsWith('[E]')).join(' || ')))

  head('F 版本与文档')
  ok(VALIDATE_PY.includes('校验器 v2.3.9') && VALIDATE_PY.includes('def check_variant_effectivity')
    && VALIDATE_PY.includes('check_variant_effectivity(per, allobj, supplement_paths, W)'),
  '内嵌校验器 v2.3.9 含 check_variant_effectivity 并已接入 main')
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
} finally {
  try { rmSync(out, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— 变体生效集（P3）：提前使用 / 过期本体 / 同集并存 / 未传齐 / 无唯一 N')

export {}
