#!/usr/bin/env node
/**
 * 视图提示词模板自检（`shared/view-prompt.ts` + UI-07 接线）
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/view-prompt-test.mjs
 *
 * 覆盖：
 *   ① 角色三个视图（定妆照 / 三视图 / 脸部特写）的文案与默认比例互不相同
 *   ② buildViewPrompt：三种视图提示词不同；重复调用不叠加视图段
 *   ③ 旧混合稿（三视图 + 左下角）被替换：旧版式段移除、当前视图追加、legacyMixed = true
 *   ④ 道具按 hasAssetReference 两种文案；有引用时去掉旧「不出现人物」尾句
 *   ⑤ 场景空镜 / 换机位写可复用空间常量，不含剧情层用词
 *   ⑥ UI-07 接线（静态）：切视图重建、手改提示、比例按能力、道具引用判定
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildViewPrompt, TOOL_ASPECT_RATIOS, viewPromptSpec } from '../src/shared/view-prompt.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const read = (rel) => readFileSync(join(APP, rel), 'utf8')
const zh = JSON.parse(read('src/shared/i18n/locales/zh-CN.json'))

let pass = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass += 1; console.log(`  ✅ ${name}${detail ? '　' + detail : ''}`) }
  else { fails.push(name); console.log(`  ❌ ${name}${detail ? '　' + detail : ''}`) }
}
const head = (t) => console.log(`\n${t}`)

const CHARACTER_BASE = '角色锚点：<视觉定位串>；角色A，约 30 岁。头发齐耳短发、耳后别住，面部方脸、颧骨略高，肤色偏黄，形体偏瘦，深色长袖衬衫，随身一支笔。'
const LEGACY_MIXED = '角色锚点：<视觉定位串>；角色A，约 30 岁。头发齐耳短发、耳后别住。'
  + '三视图：正面、侧面、背面全身，等高并排，自然站姿，双脚并拢、双臂自然垂放；'
  + '左下角小尺寸正面脸部特写（约占画面 1/6，正脸、不侧脸、不遮挡三视图），五官清晰、发际线可见；'
  + '头部与肩部入画。背景：纯白无影棚，浅灰地面。'
const PROP_BASE = '道具锚点：<视觉定位串>；道具A。核心特征：外形 / 轮廓：长方形软抄本，四角圆润；'
  + '光线：柔和侧顶自然光。视角：45 度俯拍整体。比例 / 尺度：与真实尺寸一致。'
  + '一致性：材质、尺寸与磨损位置严格对齐 visual_prompt；背景为浅灰纯色台面，不出现人物。'

try {
  // ---------------------------------------------------------------- 1
  head('① 角色三个视图：文案与默认比例互不相同')
  const portrait = viewPromptSpec('character', 'portrait')
  const turnaround = viewPromptSpec('character', 'turnaround')
  const closeup = viewPromptSpec('character', 'closeup')
  ok(portrait.defaultAspectRatio === '9:16', '定妆照默认 9:16', String(portrait.defaultAspectRatio))
  const expectTurnaround = TOOL_ASPECT_RATIOS.includes('16:9') ? '16:9' : '9:16'
  ok(turnaround.defaultAspectRatio === expectTurnaround,
    '三视图默认 16:9（工具无 16:9 时回退 9:16）', String(turnaround.defaultAspectRatio))
  ok(closeup.defaultAspectRatio === '1:1', '脸部特写默认 1:1', String(closeup.defaultAspectRatio))
  ok(new Set([portrait.viewText, turnaround.viewText, closeup.viewText]).size === 3,
    '三个视图的视图要求互不相同')
  ok(portrait.viewText.includes('全身') && portrait.viewText.includes('正面微侧') &&
    portrait.viewText.includes('纯色背景') && portrait.viewText.includes('只呈现该角色'),
  '定妆照：单人全身 / 七分身、正面微侧、纯色背景、只呈现该角色')
  ok(turnaround.viewText.includes('正面、侧面、背面') &&
    turnaround.viewText.includes('等高并排') && turnaround.viewText.includes('同一站姿') &&
    !turnaround.viewText.includes('左下角'),
  '三视图：正 / 侧 / 背三个全身像等高并排、同比例同站姿，不叠加局部画面',
  turnaround.viewText)
  ok(closeup.viewText.includes('面部') && closeup.viewText.includes('半身以内') &&
    closeup.viewText.includes('肤质'),
  '脸部特写：面部主体、半身以内、五官 / 肤质 / 发型细节')

  // ---------------------------------------------------------------- 2
  head('② buildViewPrompt：三种视图提示词不同；重复调用不叠加')
  const pPortrait = buildViewPrompt({ assetType: 'character', viewKind: 'portrait', basePrompt: CHARACTER_BASE })
  const pTurnaround = buildViewPrompt({ assetType: 'character', viewKind: 'turnaround', basePrompt: CHARACTER_BASE })
  const pCloseup = buildViewPrompt({ assetType: 'character', viewKind: 'closeup', basePrompt: CHARACTER_BASE })
  ok(new Set([pPortrait.prompt, pTurnaround.prompt, pCloseup.prompt]).size === 3,
    '三种视图生成的提示词互不相同')
  ok(pPortrait.prompt.includes(portrait.viewText)
    && pTurnaround.prompt.includes(turnaround.viewText)
    && pCloseup.prompt.includes(closeup.viewText),
  '提示词 = 基础描述 + 当前视图模板')
  ok(pPortrait.prompt.startsWith(CHARACTER_BASE), '基础描述原样保留在正文开头')
  ok(!pPortrait.legacyMixed && !pTurnaround.legacyMixed,
    '基础描述没有旧混合版式时 legacyMixed = false')
  const once = pTurnaround.prompt
    const twice = buildViewPrompt({ assetType: 'character', viewKind: 'turnaround', basePrompt: once })
    ok(twice.prompt === once, '对已带视图模板的提示词重跑，视图段不叠加（幂等）')
    const tail = '新增尾注：手里拿着一张旧照片。'
    const withTail = `${pPortrait.prompt}\n${tail}`
    const keptTail = buildViewPrompt({ assetType: 'character', viewKind: 'portrait', basePrompt: withTail })
    ok(keptTail.prompt === withTail
      && keptTail.prompt.indexOf(portrait.viewText) < keptTail.prompt.indexOf(tail),
    '当前视图模板已在提示词中时，追加在后面的文字不会被挪到模板之前')
    const switched = buildViewPrompt({ assetType: 'character', viewKind: 'portrait', basePrompt: once })
  ok(switched.prompt.split(turnaround.viewText).length === 1 &&
    switched.prompt.includes(portrait.viewText) && !switched.prompt.includes(portrait.viewText, switched.prompt.indexOf(portrait.viewText) + portrait.viewText.length),
  '从三视图切到定妆照：旧三视图段被清掉，只留当前视图段')

  // ---------------------------------------------------------------- 3
  head('③ 旧混合稿：清掉旧视图排版，再追加当前视图')
  const legacyPortrait = buildViewPrompt({ assetType: 'character', viewKind: 'portrait', basePrompt: LEGACY_MIXED })
  ok(legacyPortrait.legacyMixed, '基础描述同时含「三视图」与「左下角」→ legacyMixed = true')
  ok(!legacyPortrait.prompt.includes('左下角') && !legacyPortrait.prompt.includes('三视图') &&
    !legacyPortrait.prompt.includes('头部与肩部入画'),
  '旧版式段（三视图句 / 左下角句 / 头部与肩部入画）被移除')
  ok(legacyPortrait.prompt.includes('头发齐耳短发') && legacyPortrait.prompt.includes('背景：纯白无影棚'),
    '固定外形与背景段保留')
  ok(legacyPortrait.prompt.includes(portrait.viewText), '追加当前视图（定妆照）要求', portrait.viewText)
  const legacyTurnaround = buildViewPrompt({
    assetType: 'character', viewKind: 'turnaround', basePrompt: LEGACY_MIXED,
  })
  ok(legacyTurnaround.legacyMixed && legacyTurnaround.prompt.includes(turnaround.viewText) &&
    !legacyTurnaround.prompt.includes('左下角'),
  '旧混合稿切到三视图：只追加三视图模板，不再带左下角特写')

  // ---------------------------------------------------------------- 4
  head('④ 道具：有 / 无 asset_reference 两种文案')
  const propRef = buildViewPrompt({
    assetType: 'prop', viewKind: 'hero', basePrompt: PROP_BASE, hasAssetReference: true,
  })
  ok(propRef.prompt.includes('画面中出现引用角色，五官按角色锚点，只出现该角色'),
    '有引用：正向写「画面中出现引用角色，五官按角色锚点，只出现该角色」')
  ok(!propRef.prompt.includes('不出现人物'), '有引用：旧「不出现人物」尾句被去掉')
  ok(propRef.prompt.includes('以道具为画面主体') && propRef.prompt.includes('纯色台面'),
    '道具视图：画面主体是道具、纯色台面')
  ok(propRef.prompt.includes('长方形软抄本'), '道具核心特征保留')
  const propSelf = buildViewPrompt({
    assetType: 'prop', viewKind: 'detail', basePrompt: PROP_BASE, hasAssetReference: false,
  })
  ok(propSelf.prompt.includes('画面元素限于该道具'), '无引用：写「画面元素限于该道具」')
  ok(!propSelf.prompt.includes('画面中出现引用角色'), '无引用：不写引用人物描述')
  const propUnknown = buildViewPrompt({
    assetType: 'prop', viewKind: 'hero', basePrompt: PROP_BASE, hasAssetReference: false, hasUnknownPerson: true,
  })
  ok(propUnknown.prompt.includes('画面中人物为无名者') && propUnknown.prompt.includes('无角色锚点'),
    '无名人物：写无名者、无角色锚点')
  ok(!propUnknown.prompt.includes('画面元素限于该道具'), '无名人物：不退化成纯道具画面')
    ok(propSelf.prompt.includes('局部细节'), '局部细节视图模板生效')
    const propOnce = buildViewPrompt({
      assetType: 'prop', viewKind: 'hero', basePrompt: PROP_BASE, hasAssetReference: true,
    }).prompt
    const propTail = `${propOnce}\n新增尾注：台面上多了一把钥匙。`
    const propKept = buildViewPrompt({
      assetType: 'prop', viewKind: 'hero', basePrompt: propTail, hasAssetReference: true,
    })
    ok(propKept.prompt === propTail,
      '道具当前视图段与人物边界已在提示词中时，追加尾注不被重排')

  // ---------------------------------------------------------------- 5
  head('⑤ 场景：可复用空间常量，不含剧情层用词')
  // 剧情层用词（属于场次 / 镜头层）：只用于断言它们不出现在场景视图文案里
  const SCENE_STORY_WORDS = ['队伍', '人群', '排队']
  const sceneBase = '场景锚点：<视觉定位串>；场景A，室内。材质：水泥地、木质墙裙。陈设：饭桌、折叠椅。'
    + '光线：暖黄顶光。参考机位：空镜。视角：人眼高度，正面平视。比例 / 尺度：狭小，层高偏低。'
  const empty = buildViewPrompt({ assetType: 'scene', viewKind: 'empty', basePrompt: sceneBase })
  ok(empty.defaultAspectRatio === null, '空镜默认比例 = 保持当前比例（null）')
  ok(empty.prompt.includes('固定空间') && empty.prompt.includes('固定陈设') &&
    empty.prompt.includes('材质') && empty.prompt.includes('光线') && empty.prompt.includes('尺度'),
  '空镜只承载固定空间 / 固定陈设 / 材质 / 基础光线 / 尺度')
  ok(empty.prompt.includes('场次 / 镜头层'), '空镜写明临时内容属于场次 / 镜头层')
  ok(SCENE_STORY_WORDS.every((w) => !empty.prompt.includes(w)),
    '空镜文案不含剧情层用词')
  const angle = buildViewPrompt({ assetType: 'scene', viewKind: 'angle_3', basePrompt: sceneBase })
  ok(angle.defaultAspectRatio === null, '换机位默认比例 = 保持当前比例（null）')
  ok(angle.prompt.includes('同一空间换机位') && angle.prompt.includes('机位3') &&
    angle.prompt.includes('固定陈设、材质与光线保持不变'),
  '换机位只改机位与视角，不改陈设 / 材质 / 光线')
  ok(SCENE_STORY_WORDS.every((w) => !angle.prompt.includes(w)),
    '换机位文案不含剧情层用词')

  // ---------------------------------------------------------------- 6
  head('⑥ UI-07 接线（静态）')
  const page = read('src/renderer/src/AssetGenPage.tsx')
  ok(page.includes("from '@shared/view-prompt'") && page.includes('buildViewPrompt('),
    'UI-07 使用共享视图提示词模板')
  ok(/function selectViewKind\(next: string\)/.test(page) && page.includes('setViewKind(next)'),
    '视图 chip 走 selectViewKind（切换视图 + 默认比例）')
  ok(/const draft = buildViewPromptDraft\(buildBasePromptDraft\(\)\)/.test(page) &&
    /buildViewPromptDraft\(/.test(page),
  '切视图 / 初始加载都按「基础描述 + 当前视图模板」重建')
  ok(page.includes("i18n.t('assetGen.notices.viewSwitchSkippedManual')")
    && zh.assetGen.notices.viewSwitchSkippedManual === '提示词已手动编辑，切视图未覆盖；可恢复初始提示词后重试',
    '手改提示词时提示「切视图未覆盖；可恢复初始提示词后重试」')
  ok(/isPromptHandEdited\(prompt, initialPrompt, promptSource\)/.test(page),
    '手改判定复用 isPromptHandEdited，不另写一套')
  ok(page.includes("promptSource === 'manual' || promptSource === 'history'"),
    'manual / history 来源不覆盖')
  ok(page.includes("detail?.fields?.contains_person") &&
    page.includes("containsPerson === 'character'") &&
    page.includes("containsPerson === 'none'") &&
    page.includes("detail?.references ?? []"),
  '道具画面人物优先看 detail.fields.contains_person，引用列表作旧数据兜底')
  ok(/viewPromptSpec\(assetKind, next\)\.defaultAspectRatio/.test(page) && /aspectTouched/.test(page),
    '切视图按 spec 设默认比例，且不覆盖用户手改的比例')
  ok(/currentModel\.aspectRatios\.includes\(want\)/.test(page),
    '默认比例只在模型 capability 支持时才设置')
  ok(/appliedViewRef\.current = viewKind/.test(page),
    '初始加载也记录已应用视图，避免重复应用 / 双重视觉定位')
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
}

console.log(`\n通过 ${pass} / 失败 ${fails.length}`)
if (fails.length) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— 视图提示词模板：角色三视图 / 旧混合稿替换 / 道具引用两种文案 / 场景正向文案 / UI-07 接线')
