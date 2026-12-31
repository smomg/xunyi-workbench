#!/usr/bin/env node
/**
 * 规范包 v2.3.9 暂时定版：确认记录 + 三方盘点对账 + 地点归一复用 + 跨批变体链 / 待建清单条目 + 合并/归属 + 说话人 + 长镜 + 编码鲁棒性 + 结构角色判定。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/guide-confirmation-test.mjs
 *
 * 覆盖：
 *   1) 完整视觉定位确认记录 → 不报确认记录相关警告
 *   2) Project.notes 缺确认记录 → W
 *   3) Q1 合并形式与风格 / 只给一支三维 / 选择只写代号 → W
 *   4) Q3 缺依赖 Q1 / 依赖形式不符 / 三维只给写实向 / 非三维给三维风格 → W
 *   5) 缺 Q4 维度 → W；建库范围编入 Q 编号 → W；范围行不完整 → W；未触发范围确认可省略
 *   6) 模板（visual_style 纯占位）仍 0E0W；局部占位不再走模板旁路
 *   7) 混合形式按已写层判断不误报；Q3 跨形式风格词按一张表双向检查
 *   8) 盘点表缺建库范围结论行 / 占位 / 无需缺依据 → W
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sharedBaselineTemplateText, episodeTemplateText } from '../src/shared/guide-package.ts'
import { VALIDATE_PY } from '../src/shared/guide-validator.ts'

const out = mkdtempSync(join(tmpdir(), 'dsh-guide-confirm-'))
const template = sharedBaselineTemplateText()
const episode = episodeTemplateText()
let pass = 0
const fails = []
function ok(cond, name, detail = '') {
  if (cond) {
    pass++
    console.log('  ✅ ' + name + (detail ? '　' + detail : ''))
  } else {
    fails.push(name)
    console.log('  ❌ ' + name + (detail ? '　' + detail : ''))
  }
}

const notesBlock = [
  'notes: 视觉定位摘要（2026-12-28，用户原话：“Q1 C；Q2 B；Q3 A；Q4 ②；Q5 甲；全量”）：画面比例 16:9 横屏；视觉表现形式 三维动画；美术风格 皮克斯式卡通 3D；影像质感 剧集工业质感；色彩与光影 双色温对撞；镜头语言 稳定机位。逐字复述，不改写。',
  '视觉定位确认记录（逐题保留；每维一行，不得只留代号）：',
  'Q1｜视觉表现形式｜题目：请选择视觉表现形式｜候选：A 真人实拍；B 二维动画；C 三维动画；D 定格 / 剪纸 / 皮影 / 沙画 / 像素等其他动画；E 混合形式｜用户选择：C 三维动画｜用户原话：“三维动画”',
  'Q2｜画面比例｜题目：请选择画面比例｜候选：A 9:16 竖屏；B 16:9 横屏｜用户选择：B 16:9｜用户原话：“16:9”',
  'Q3｜美术风格｜依赖：Q1=三维动画｜题目：请选择三维动画的美术风格｜候选：A 皮克斯式卡通 3D；B 国风 3D；C 半写实数字人；D 写实 CG｜用户选择：A 皮克斯式卡通 3D｜用户原话：“皮克斯卡通”',
  'Q4｜影像质感与镜头语言｜题目：请选择影像质感与镜头语言｜候选：① 纪实颗粒 + 手持跟拍；② 剧集工业质感 + 稳定机位｜用户选择：② 剧集工业质感 + 稳定机位｜用户原话：“②”',
  'Q5｜色彩与光影｜题目：请选择色彩与光影｜候选：甲 双色温对撞；乙 低饱和暖褐胶片｜用户选择：甲 双色温对撞｜用户原话：“甲”',
  '建库范围确认：全量建库｜用户原话：“全量”',
].join('\n')

function prepared(notes = notesBlock) {
  return template
    .replace(/^visual_style: .*$/m, 'visual_style: 三维动画 · 皮克斯式卡通 3D')
    .replace(/^aspect_ratio: .*$/m, 'aspect_ratio: 16:9')
    .replace(/^建库范围：无需（依据：.*$/m, '建库范围：全量建库（依据：示例清单覆盖全剧）')
    .replace(/notes: 视觉定位摘要[\s\S]*?(?=\n## 推定清单表)/, notes)
}

function run(name, baseline, extras = [], episodeText = episode) {
  const dir = join(out, name)
  mkdirSync(dir, { recursive: true })
  const v = join(dir, 'validate.py')
  const b = join(dir, 'baseline.md')
  const e = join(dir, 'episode.md')
  writeFileSync(v, VALIDATE_PY, 'utf8')
  writeFileSync(b, baseline, 'utf8')
  writeFileSync(e, episodeText, 'utf8')
  const extraPaths = extras.map(([fileName, content]) => {
    const p = join(dir, fileName)
    writeFileSync(p, content, 'utf8')
    return p
  })
  const r = spawnSync('python', ['-X', 'utf8', v, b, e, ...extraPaths], {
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

try {
  const good = run('good', prepared())
  if (good.error) {
    console.log(`  ⏭ 当前环境禁止 node 子进程启动 python（${good.error}），降级为静态检查`)
    ok(VALIDATE_PY.includes('def check_confirmation') && VALIDATE_PY.includes('视觉定位确认记录')
      && VALIDATE_PY.includes('Q1 视觉表现形式的候选未列全五类')
      && VALIDATE_PY.includes('缺规范形式名') && VALIDATE_PY.includes('建库范围被编入 Q 编号')
      && VALIDATE_PY.includes('def check_inventory_reconciliation')
      && VALIDATE_PY.includes('def check_scene_merge_registry')
      && VALIDATE_PY.includes('超过 15 秒长镜提醒')
      && VALIDATE_PY.includes('未建角色（本镜')
      && VALIDATE_PY.includes('def inventory_row_parts')
      && VALIDATE_PY.includes('被多个不同 location_description 复用')
      && VALIDATE_PY.includes('def normalize_location_key')
      && VALIDATE_PY.includes('跨批待核')
      && VALIDATE_PY.includes('def check_variant_record_consistency')
      && VALIDATE_PY.includes('def is_variant_inventory_row')
      && VALIDATE_PY.includes('def variant_target_ids')
      && VALIDATE_PY.includes('def check_asset_variant_relations')
      && VALIDATE_PY.includes('asset_variant 只能写在定义该变体的资产补充包')
      && VALIDATE_PY.includes('变体 anchor 未写明对齐直接本体')
      && VALIDATE_PY.includes('不在允许值内'),
    '静态：校验器含确认记录 / 盘点对账 / 场景合并 / 说话人 E / 长镜 W 检查')
  } else {
    ok(good.status === 0 && !good.out.includes('视觉定位确认记录')
      && !good.out.includes('Q1 视觉表现形式的候选未列全五类')
      && !good.out.includes('Q3 美术风格须写明'),
    '完整确认记录不触发 R-29/R-60 确认记录警告', `status=${good.status} E=${good.errors} W=${good.warnings}`)

    const noRecord = run('no-record', prepared(
      'notes: 视觉定位摘要（2026-12-28，用户原话：“1B/2C/3②/4甲”）：只有代号，没有确认记录。',
    ))
    ok(noRecord.status === 0 && noRecord.out.includes('缺「视觉定位确认记录」')
      && noRecord.out.includes('1B/2C'),
    'notes 只有代号、缺确认记录 → W', `status=${noRecord.status} E=${noRecord.errors}`)

    const merged = run('merged-q1', prepared(notesBlock.replace(/^Q1｜.*$/m,
      'Q1｜视觉表现形式｜题目：请选择视觉表现形式｜候选：A 真人实拍；B 二维动画；C 三维动画 · 半写实数字人；E 混合形式｜用户选择：C 三维动画 · 半写实数字人｜用户原话：“三维动画”')))
    ok(merged.status === 0 && merged.out.includes('Q1 视觉表现形式的候选未列全五类')
      && merged.out.includes('Q1 候选混入美术风格词')
      && merged.out.includes('Q1 用户选择含美术风格'),
    'Q1 合并形式与风格 / 三维只给一支 → W', `status=${merged.status}`)

    const noDep = run('no-dep', prepared(notesBlock.replace('依赖：Q1=三维动画｜', '')))
    ok(noDep.status === 0 && noDep.out.includes('Q3 美术风格须写明「依赖：Q1=<已选表现形式>」'),
      'Q3 未写依赖 Q1 → W', `status=${noDep.status}`)

    const oneDirection = run('one-direction', prepared(notesBlock.replace(
      /^Q3｜.*$/m,
      'Q3｜美术风格｜依赖：Q1=三维动画｜题目：请选择三维动画的美术风格｜候选：A 半写实数字人；B 写实 CG｜用户选择：A 半写实数字人｜用户原话：“半写实”',
    )))
    ok(oneDirection.status === 0 && oneDirection.out.includes('Q3 候选须同时列卡通向'),
      'Q1 选三维动画而 Q3 只给写实向 → W', `status=${oneDirection.status}`)

    const missingQ4 = run('missing-q4', prepared(notesBlock.replace(/^Q4｜.*\n?/m, '')))
    ok(missingQ4.status === 0 && missingQ4.out.includes('缺 Q4 影像质感与镜头语言'),
      '缺 Q4 维度 → W', `status=${missingQ4.status}`)

    const codeOnly = run('q1-code-only', prepared(notesBlock.replace(/^Q1｜.*$/m,
      'Q1｜视觉表现形式｜题目：请选择视觉表现形式｜候选：A 真人实拍；B 二维动画；C 三维动画；D 定格 / 剪纸 / 皮影 / 沙画 / 像素等其他动画；E 混合形式｜用户选择：B｜用户原话：“B”')))
    ok(codeOnly.status === 0 && codeOnly.out.includes('缺规范形式名'),
      'Q1 用户选择只写代号 → W', `status=${codeOnly.status}`)

    const styleInQ1 = run('q1-style-words', prepared(notesBlock.replace(/^Q1｜.*$/m,
      'Q1｜视觉表现形式｜题目：请选择视觉表现形式｜候选：A 真人实拍 · 写实电影感；B 二维动画 · 日式赛璐璐；C 三维动画 · 半写实数字人；D 定格 / 剪纸 / 皮影 / 沙画 / 像素等其他动画；E 混合形式｜用户选择：C 三维动画｜用户原话：“三维动画”')))
    ok(styleInQ1.status === 0 && styleInQ1.out.includes('Q1 候选混入美术风格词')
      && styleInQ1.out.includes('Q1 候选出现'),
    'Q1 候选夹带多种美术风格词 / 中点拼接 → W', `status=${styleInQ1.status}`)

    const crossForm = run('q3-cross-form', prepared(notesBlock
      .replace('用户选择：C 三维动画｜', '用户选择：B 二维动画｜')
      .replace(/^Q3｜.*$/m,
        'Q3｜美术风格｜依赖：Q1=二维动画｜题目：请选择二维动画的美术风格｜候选：A 皮克斯式卡通 3D；B 国风 3D｜用户选择：A 皮克斯式卡通 3D｜用户原话：“A”')))
    ok(crossForm.status === 0 && crossForm.out.includes('Q3 候选含不属于 Q1 已选形式「二维动画」的风格词'),
      'Q1=二维动画而 Q3 给三维风格词 → W', `status=${crossForm.status}`)

    const badDep = run('q3-wrong-dep', prepared(notesBlock
      .replace('用户选择：C 三维动画｜', '用户选择：B 二维动画｜')))
    ok(badDep.status === 0 && badDep.out.includes('且依赖的形式须与 Q1 用户选择一致'),
      'Q3 依赖形式与 Q1 用户选择不一致 → W', `status=${badDep.status}`)

    const scopeAsQ = run('scope-as-q6', prepared(notesBlock.replace(/^建库范围确认：.*$/m,
      'Q 6｜建库范围｜题目：请选择建库范围｜候选：全量建库；先建本批｜用户选择：全量建库｜用户原话：“全量”')))
    ok(scopeAsQ.status === 0 && scopeAsQ.out.includes('建库范围被编入 Q 编号')
      && !scopeAsQ.out.includes('Project.notes 缺「建库范围确认'),
      '建库范围写成 Q 6（Q 与数字间有空格）→ W', `status=${scopeAsQ.status}`)

    const badScopeFormat = run('bad-scope-format', prepared(notesBlock.replace(/^建库范围确认：.*$/m, '建库范围：全量')))
    ok(badScopeFormat.status === 0 && badScopeFormat.out.includes('建库范围记录格式不符'),
      '建库范围记录少「确认」二字 → W 格式不符', `status=${badScopeFormat.status}`)

    const scopePlaceholder = run('scope-placeholder', prepared(notesBlock.replace(/^建库范围确认：.*$/m,
      '建库范围确认：<全量建库 / 先建本批>｜用户原话：“<原话>”')))
    ok(scopePlaceholder.status === 0 && scopePlaceholder.out.includes('建库范围确认行仍含 <…> 占位文本')
      && !scopePlaceholder.out.includes('Project.notes 缺「建库范围确认'),
      '建库范围确认行仍是占位 → W', `status=${scopePlaceholder.status}`)

    const badScope = run('bad-scope', prepared(notesBlock.replace(/^建库范围确认：.*$/m, '建库范围确认：全量建库')))
    ok(badScope.status === 0 && badScope.out.includes('建库范围确认行不完整'),
      '建库范围确认行缺用户原话 / 选择 → W', `status=${badScope.status}`)

    const noScope = run('no-scope', prepared(notesBlock.replace(/^建库范围确认：.*\n?/m, ''))
      .replace(/^建库范围：全量建库（依据：.*$/m, '建库范围：无需（依据：无设定清单）'))
    ok(noScope.status === 0 && !noScope.out.includes('建库范围被编入 Q 编号')
      && !noScope.out.includes('建库范围确认行不完整'),
    '未触发建库范围确认时允许省略范围行（不误报）', `status=${noScope.status}`)

    const parenForm = run('paren-form', prepared(notesBlock
      .replace('用户选择：C 三维动画｜', '用户选择：C 三维动画（3D）｜')))
    ok(parenForm.status === 0 && !parenForm.out.includes('Q3 美术风格须写明'),
      'Q1 选择带括注（如 三维动画（3D））时 Q3 依赖不误报', `status=${parenForm.status}`)

    const mixedForm = run('mixed-form', prepared(notesBlock
      .replace('用户选择：C 三维动画｜', '用户选择：E 混合形式 真人实拍＋二维动画｜')
      .replace(/^Q3｜.*$/m,
        'Q3｜美术风格｜依赖：Q1=混合形式 真人实拍＋二维动画｜题目：请选择混合形式的美术风格｜候选：A 真人写实电影感；B 二维日式赛璐璐｜用户选择：A 真人写实电影感｜用户原话：“真人写实电影感”')))
    ok(mixedForm.status === 0 && !mixedForm.out.includes('依赖的形式须与 Q1 用户选择一致')
      && !mixedForm.out.includes('Q3 候选含不属于'),
    '混合形式按 Q1 已写各层判断，Q3 合法候选不误报', `status=${mixedForm.status}`)

    const threeDLiveStyle = run('q3-3d-live-style', prepared(notesBlock.replace(/^Q3｜.*$/m,
      'Q3｜美术风格｜依赖：Q1=三维动画｜题目：请选择三维动画的美术风格｜候选：A 写实电影感；B 定格实拍质感；C 半写实数字人；D 皮克斯式卡通 3D｜用户选择：D 皮克斯式卡通 3D｜用户原话：“D”')))
    ok(threeDLiveStyle.status === 0 && threeDLiveStyle.out.includes('写实电影感→真人实拍')
      && threeDLiveStyle.out.includes('定格实拍质感→其他动画'),
    'Q1=三维动画时 Q3 的真人 / 其他动画风格词也按词表报 W', `status=${threeDLiveStyle.status}`)

    const live2DStyle = run('q3-live-2d-style', prepared(notesBlock
      .replace('用户选择：C 三维动画｜', '用户选择：A 真人实拍｜')
      .replace(/^Q3｜.*$/m,
        'Q3｜美术风格｜依赖：Q1=真人实拍｜题目：请选择真人实拍的美术风格｜候选：A 水墨；B 欧美卡通；C 写实电影感｜用户选择：C 写实电影感｜用户原话：“写实电影感”')))
    ok(live2DStyle.status === 0 && live2DStyle.out.includes('水墨→二维动画')
      && live2DStyle.out.includes('欧美卡通→二维动画'),
    'Q1=真人实拍时 Q3 的水墨 / 欧美卡通（二维词）报 W', `status=${live2DStyle.status}`)

    const noInventoryScope = run('no-inventory-scope', prepared().replace(/^建库范围：全量建库（依据：.*$/m, ''))
    ok(noInventoryScope.status === 0 && noInventoryScope.out.includes('盘点表缺「建库范围：…」结论行'),
      '盘点表缺建库范围结论行 → W', `status=${noInventoryScope.status}`)

    const inventoryScopePlaceholder = run('inventory-scope-placeholder', prepared()
      .replace(/^建库范围：全量建库（依据：.*$/m, '建库范围：<全量建库 / 先建本批>'))
    ok(inventoryScopePlaceholder.status === 0 && inventoryScopePlaceholder.out.includes('盘点表建库范围行仍含 <…> 占位文本'),
      '盘点表建库范围行仍是占位 → W', `status=${inventoryScopePlaceholder.status}`)

    const inventoryScopeNoBasis = run('inventory-scope-no-basis', prepared()
      .replace(/^建库范围：全量建库（依据：.*$/m, '建库范围：无需'))
    ok(inventoryScopeNoBasis.status === 0 && inventoryScopeNoBasis.out.includes('盘点表建库范围写「无需」时必须写依据'),
      '盘点表建库范围写「无需」缺依据 → W', `status=${inventoryScopeNoBasis.status}`)

    const mixedParen = run('mixed-parentheses', prepared(notesBlock
      .replace('用户选择：C 三维动画｜', '用户选择：E 混合形式（真人实拍 + 二维动画）｜')
      .replace(/^Q3｜.*$/m,
        'Q3｜美术风格｜依赖：Q1=混合形式（真人实拍 + 二维动画）｜题目：请选择混合形式的美术风格｜候选：A 真人写实电影感；B 二维日式赛璐璐；C 半写实数字人｜用户选择：A 真人写实电影感｜用户原话：“写实电影感”')))
    ok(mixedParen.status === 0 && mixedParen.out.includes('Q3 候选含不属于 Q1 已选形式「混合形式」的风格词')
      && mixedParen.out.includes('半写实数字人→三维动画'),
    '混合形式把各层写在括号里时仍能识别层并报越级 W', `status=${mixedParen.status}`)

    const mixedAbbrev = run('mixed-abbreviations', prepared(notesBlock
      .replace('用户选择：C 三维动画｜', '用户选择：E 混合形式（实拍 + 2D）｜')
      .replace(/^Q3｜.*$/m,
        'Q3｜美术风格｜依赖：Q1=混合形式（实拍 + 2D）｜题目：请选择混合形式的美术风格｜候选：A 写实电影感；B 日式赛璐璐｜用户选择：A 写实电影感｜用户原话：“写实电影感”')))
    ok(mixedAbbrev.status === 0 && !mixedAbbrev.out.includes('Q3 候选含不属于')
      && !mixedAbbrev.out.includes('依赖的形式须与 Q1 用户选择一致'),
    '混合形式用「实拍 / 2D」缩写写层时合法候选不误报', `status=${mixedAbbrev.status}`)

    const mixedLayerDep = run('mixed-layer-dep', prepared(notesBlock
      .replace('用户选择：C 三维动画｜', '用户选择：E 混合形式（真人实拍 + 二维动画）｜')
      .replace(/^Q3｜.*$/m,
        'Q3｜美术风格｜依赖：Q1=真人实拍｜题目：请选择混合形式的美术风格｜候选：A 真人写实电影感；B 二维日式赛璐璐｜用户选择：A 真人写实电影感｜用户原话：“写实电影感”')))
    ok(mixedLayerDep.status === 0 && !mixedLayerDep.out.includes('依赖的形式须与 Q1 用户选择一致'),
      '混合形式的 Q3 依赖写已写层形式名可通过（保留层名放行）', `status=${mixedLayerDep.status}`)

    const orderedScope = run('inventory-scope-ordered', prepared()
      .replace(/^建库范围：全量建库（依据：.*$/m, '1. 建库范围：全量建库'))
    ok(orderedScope.status === 0 && !orderedScope.out.includes('盘点表缺「建库范围：…」结论行')
      && !orderedScope.out.includes('盘点表建库范围行须写'),
    '盘点表结论行写成有序列表仍可识别', `status=${orderedScope.status}`)

    const boldLabelScope = run('inventory-scope-bold-label', prepared()
      .replace(/^建库范围：全量建库（依据：.*$/m, '**建库范围**：全量建库'))
    ok(boldLabelScope.status === 0 && !boldLabelScope.out.includes('盘点表缺「建库范围：…」结论行')
      && !boldLabelScope.out.includes('盘点表建库范围行须写'),
    '盘点表结论行只加粗标签仍可识别', `status=${boldLabelScope.status}`)

    const proseScope = run('scope-prose-ignored', prepared(notesBlock
      .replace(/^建库范围确认：.*\n?/m, '（建库范围另行确认，本轮不建库）\n')))
    ok(proseScope.status === 0 && !proseScope.out.includes('建库范围记录格式不符')
      && proseScope.out.includes('Project.notes 缺「建库范围确认：…｜用户原话：…」行'),
    'notes 中说明性旁白不算范围记录，不误报格式且仍做一致性核对', `status=${proseScope.status}`)

    const spacedNotesScope = run('notes-scope-spaced', prepared(notesBlock
      .replace(/^建库范围确认：.*$/m, '建库范围 确认：全量建库｜用户原话：“全量”')))
    ok(spacedNotesScope.status === 0 && spacedNotesScope.out.includes('建库范围记录格式不符')
      && !spacedNotesScope.out.includes('Project.notes 缺「建库范围确认'),
    'notes 范围记录标签多空格 → 报格式不符而非缺行', `status=${spacedNotesScope.status}`)

    const listNotesScope = run('notes-scope-list-prefix', prepared(notesBlock
      .replace(/^建库范围确认：.*$/m, '- 建库范围确认：全量建库｜用户原话：“全量”')))
    ok(listNotesScope.status === 0 && !listNotesScope.out.includes('建库范围记录格式不符')
      && !listNotesScope.out.includes('Project.notes 缺「建库范围确认')
      && !listNotesScope.out.includes('不一致（R-29/R-57）'),
    'notes 范围记录带列表前缀（与盘点表共用归一）可通过', `status=${listNotesScope.status}`)

    const echoOriginal = run('notes-scope-echo-original', prepared(notesBlock
      .replace(/^建库范围确认：.*$/m, '**建库范围**：全量建库')))
    ok(echoOriginal.status === 0 && echoOriginal.out.includes('建库范围记录格式不符')
      && echoOriginal.out.includes('「**建库范围**：全量建库')
      && !echoOriginal.out.includes('「建库范围:全量建库'),
    '范围记录报错回显原始行（不是归一化后的文本）', `status=${echoOriginal.status}`)

    const quotedInventoryBase = prepared().replace(/(## 实物盘点表（不导入）[\s\S]*?)(?=\n## Episodes)/, (m) =>
      m.split('\n').map((line) => (line.trim() ? `> ${line}` : '>')).join('\n'))
    const quotedInventory = run('inventory-quoted-section', quotedInventoryBase)
    ok(quotedInventory.status === 0 && !quotedInventory.out.includes('盘点表缺「建库范围：…」结论行')
      && !quotedInventory.out.includes('盘点表标题不规范')
      && !quotedInventory.out.includes('Project.notes 缺「建库范围确认'),
    '盘点表整节连同标题包在引用块中仍能正常检查', `status=${quotedInventory.status}`)

    const notesScopeConflict = run('notes-scope-conflict', prepared(
      `${notesBlock}\n建库范围确认：先建本批｜用户原话：“先建本批”`))
    ok(notesScopeConflict.status === 0 && notesScopeConflict.out.includes('Project.notes 有多条互相冲突的建库范围确认'),
      'Project.notes 同侧出现全量与先建本批冲突 → W', `status=${notesScopeConflict.status}`)

    const inventoryScopeConflict = run('inventory-scope-conflict', prepared()
      .replace(/^建库范围：全量建库（依据：.*$/m, '建库范围：全量建库\n建库范围：先建本批'))
    ok(inventoryScopeConflict.status === 0 && inventoryScopeConflict.out.includes('同一处盘点表有多条互相冲突的建库范围结论'),
      '盘点表同侧出现多条冲突范围结论 → W', `status=${inventoryScopeConflict.status}`)

    const twoTables = prepared().replace(/\n## Episodes/,
      '\n## 实物盘点表（不导入）\n\n| 出处 | 对象 / 实物 | 处置 |\n|---|---|---|\n| 第二表 | 测试 | 测试 |\n\n建库范围：先建本批（依据：补充包批次）\n\n## Episodes')
    const twoTableRun = run('inventory-two-tables', twoTables)
    ok(twoTableRun.status === 0 && !twoTableRun.out.includes('同一处盘点表有多条互相冲突的建库范围结论')
      && !twoTableRun.out.includes('不一致（R-29/R-57）')
      && !twoTableRun.out.includes('两处矛盾'),
    '同一文件两个盘点表各自一个结论不算冲突，第二节不与 notes 跨侧比对', `status=${twoTableRun.status}`)

    const firstMissing = prepared()
      .replace(/^建库范围：全量建库（依据：.*\n?/m, '')
      .replace(/\n## Episodes/,
        '\n## 实物盘点表（不导入）\n\n| 出处 | 对象 / 实物 | 处置 |\n|---|---|---|\n| 第二表 | 测试 | 测试 |\n\n建库范围：先建本批（依据：补充包批次）\n\n## Episodes')
    const firstMissingRun = run('inventory-first-missing', firstMissing)
    ok(firstMissingRun.status === 0 && firstMissingRun.out.includes('盘点表缺「建库范围：…」结论行（第 1 个盘点表')
      && !firstMissingRun.out.includes('（第 2 个盘点表，标题：'),
    '多节盘点表第一节缺结论行、第二节有 → 仍报第一节缺行', `status=${firstMissingRun.status}`)

    const secondMissing = prepared().replace(/\n## Episodes/,
      '\n## 实物盘点表（不导入）\n\n| 出处 | 对象 / 实物 | 处置 |\n|---|---|---|\n| 第二表 | 测试 | 测试 |\n\n## Episodes')
    const secondMissingRun = run('inventory-second-missing', secondMissing)
    ok(secondMissingRun.status === 0 && secondMissingRun.out.includes('盘点表缺「建库范围：…」结论行（第 2 个盘点表')
      && !secondMissingRun.out.includes('（第 1 个盘点表，标题：'),
    '多节盘点表第二节缺结论行、第一节有 → 仍报第二节缺行', `status=${secondMissingRun.status}`)

    const ambiguous3d = run('ambiguous-3d', prepared(notesBlock.replace(/^Q3｜.*$/m,
      'Q3｜美术风格｜依赖：Q1=三维动画｜题目：请选择三维动画的美术风格｜候选：A 三渲二；B 卡通渲染；C 半写实数字人｜用户选择：C 半写实数字人｜用户原话：“半写实”')))
    ok(ambiguous3d.status === 0 && !ambiguous3d.out.includes('Q3 候选含不属于'),
      'Q1=三维时「三渲二 / 卡通渲染」可用（渲染管线描述）', `status=${ambiguous3d.status}`)

    const ambiguous2d = run('ambiguous-2d', prepared(notesBlock
      .replace('用户选择：C 三维动画｜', '用户选择：B 二维动画｜')
      .replace(/^Q3｜.*$/m,
        'Q3｜美术风格｜依赖：Q1=二维动画｜题目：请选择二维动画的美术风格｜候选：A 三渲二；B 卡通渲染｜用户选择：A 三渲二｜用户原话：“三渲二”')))
    ok(ambiguous2d.status === 0 && !ambiguous2d.out.includes('Q3 候选含不属于'),
      'Q1=二维时「三渲二 / 卡通渲染」可用', `status=${ambiguous2d.status}`)

    const supplementScope = run('supplement-scope', prepared(notesBlock.replace(/^建库范围确认：.*\n?/m, ''))
      .replace(/^建库范围：全量建库（依据：.*$/m, '建库范围：无需（依据：无设定清单）'), [[
        'supplement.md',
        ['## 实物盘点表（不导入）', '', '| 出处 | 对象 / 实物 | 处置 |', '|---|---|---|',
          '| 测试 | 测试 | 测试 |', '', '建库范围：全量建库（依据：补充包测试）', ''].join('\n'),
      ]])
    ok(supplementScope.status !== undefined
      && !supplementScope.out.includes('Project.notes 缺「建库范围确认')
      && !supplementScope.out.includes('不一致（R-29/R-57）')
      && !supplementScope.out.includes('两处矛盾')
      && supplementScope.out.includes('缺「三口径统计')
      && supplementScope.out.includes('缺「三类差集'),
    '补充包有独立盘点表范围结论，且本批口径三口径 / 三类差集缺失仍报 W（D6）', `status=${supplementScope.status}`)

    const expandedStyles = run('q3-expanded-style-words', prepared(notesBlock.replace(/^Q3｜.*$/m,
      'Q3｜美术风格｜依赖：Q1=三维动画｜题目：请选择三维动画的美术风格｜候选：A 像素风；B 美式卡通；C 卡通；D 半写实数字人｜用户选择：D 半写实数字人｜用户原话：“半写实”')))
    ok(expandedStyles.status === 0 && expandedStyles.out.includes('像素风→其他动画')
      && expandedStyles.out.includes('美式卡通→二维动画')
      && expandedStyles.out.includes('卡通→二维动画'),
    'Q3 扩展风格词（像素风 / 美式卡通 / 卡通）按词表报越级 W', `status=${expandedStyles.status}`)

    const scopeConflict = run('scope-conflict', prepared()
      .replace(/^建库范围：全量建库（依据：.*$/m, '建库范围：无需（依据：无设定清单）'))
    ok(scopeConflict.status === 0 && scopeConflict.out.includes('两处矛盾'),
      'Project.notes 范围确认与盘点表「无需」矛盾 → W', `status=${scopeConflict.status}`)

    const scopeMismatch = run('scope-mismatch', prepared()
      .replace(/^建库范围：全量建库（依据：.*$/m, '建库范围：先建本批（依据：示例清单覆盖全剧）'))
    ok(scopeMismatch.status === 0 && scopeMismatch.out.includes('不一致（R-29/R-57）'),
      'Project.notes 范围确认与盘点表结论不一致 → W', `status=${scopeMismatch.status}`)

    const notesScopeMissing = run('notes-scope-missing', prepared(notesBlock.replace(/^建库范围确认：.*\n?/m, '')))
    ok(notesScopeMissing.status === 0 && notesScopeMissing.out.includes('Project.notes 缺「建库范围确认：…｜用户原话：…」行'),
      '盘点表已写全量 / 先建本批但 notes 缺范围确认行 → W', `status=${notesScopeMissing.status}`)

    const markdownScope = run('inventory-scope-markdown', prepared()
      .replace(/^建库范围：全量建库（依据：.*$/m, '> **建库范围：全量建库**'))
    ok(markdownScope.status === 0 && !markdownScope.out.includes('盘点表缺「建库范围：…」结论行')
      && !markdownScope.out.includes('盘点表建库范围行须写'),
    '盘点表结论行带引用块 / 加粗仍能识别', `status=${markdownScope.status}`)

    const badHeading = run('inventory-bad-heading', prepared()
      .replace('## 实物盘点表（不导入）', '## 实物盘点（不导入）'))
    ok(badHeading.status === 0 && badHeading.out.includes('盘点表标题不规范'),
      '盘点表标题少「表」字 → W 标题不规范', `status=${badHeading.status}`)

    const q1NoCode = run('q1-no-code', prepared(notesBlock.replace('用户选择：C 三维动画｜', '用户选择：三维动画｜')))
    ok(q1NoCode.status === 0 && !q1NoCode.out.includes('缺规范形式名'),
      'Q1 只写规范形式名、不写代号可通过（文档与代码一致）', `status=${q1NoCode.status}`)

    const codesQ2Q5 = run('q2-q5-code-only', prepared(notesBlock
      .replace('用户选择：B 16:9｜', '用户选择：B｜')
      .replace('用户选择：② 剧集工业质感 + 稳定机位｜', '用户选择：②｜')))
    ok(codesQ2Q5.status === 0
      && codesQ2Q5.out.includes('Q2（画面比例）用户选择「B」只有代号或缺少规范值')
      && codesQ2Q5.out.includes('Q4（影像质感与镜头语言）用户选择「②」只有代号或缺少规范值'),
    'Q2–Q5 用户选择只写代号 → W', `status=${codesQ2Q5.status}`)

    const partialPlaceholder = run('partial-placeholder', prepared(
      'notes: 视觉定位摘要（2026-12-28，用户原话：“二维动画”）：没有确认记录。'
    ).replace(/^visual_style: .*$/m, 'visual_style: 二维动画 · 国风手绘 <画幅待补>'))
    ok(partialPlaceholder.status === 0 && partialPlaceholder.out.includes('缺「视觉定位确认记录」')
      && partialPlaceholder.out.includes('visual_style 未填写或仍为占位文本'),
    'visual_style 仅局部含占位时不再走模板旁路', `status=${partialPlaceholder.status}`)

    const speakerMissing = run('speaker-missing', prepared(), [],
      episode.replace('dialogue: 角色A：台词占位。', 'dialogue: 门店人员：台词占位。'))
    ok(speakerMissing.status === 1 && (speakerMissing.errors ?? 0) >= 1
      && speakerMissing.out.includes('台词说话人「门店人员」未建角色'),
    '有台词、非豁免且未建角色 → E（R-44）', `status=${speakerMissing.status} E=${speakerMissing.errors}`)

    const speakerSuffix = run('speaker-suffix', prepared(), [],
      episode.replace('dialogue: 角色A：台词占位。', 'dialogue: 角色A的母亲：台词占位。'))
    ok(speakerSuffix.status === 0 && speakerSuffix.errors === 0
      && speakerSuffix.out.includes('台词说话人「角色A的母亲」疑似新角色'),
    '已建角色 + 称谓后缀 → 仍为 W（不升 E）', `status=${speakerSuffix.status} W=${speakerSuffix.warnings}`)

    const speakerNarration = run('speaker-narration', prepared(), [],
      episode.replace('dialogue: 角色A：台词占位。', 'dialogue: 旁白：台词占位。'))
    ok(speakerNarration.status === 0 && speakerNarration.errors === 0
      && !speakerNarration.out.includes('台词说话人「旁白」未建角色'),
    '旁白 / 画外音等既有豁免说话人 → 不报 E', `status=${speakerNarration.status}`)

    const inventoryNoId = run('inventory-no-prop-id', prepared()
      .replace('| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |',
        '| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop；本批入画 |'))
    ok(inventoryNoId.status === 1 && inventoryNoId.out.includes('盘点表「建 Prop」条目未写实际 TMP_PROP ID'),
      '盘点表「建 Prop」缺 TMP ID → E', `status=${inventoryNoId.status} E=${inventoryNoId.errors}`)

    const inventoryBadId = run('inventory-bad-prop-id', prepared()
      .replace('TMP_PROP_001；本批入画', 'TMP_PROP_999；本批入画'))
    ok(inventoryBadId.status === 1 && inventoryBadId.out.includes('盘点表「建 Prop」写了 TMP_PROP_999，但本包 Props 未定义该对象')
      && inventoryBadId.out.includes('本包 Props 定义的 TMP_PROP_001 未在盘点表「建 Prop」条目出现'),
    '盘点「建 Prop」ID 与 Props 双向对账不一致 → E', `status=${inventoryBadId.status} E=${inventoryBadId.errors}`)

    const inventoryPropMissingRow = run('inventory-prop-missing-row', prepared()
      .replace('| 设定清单 props.md | 道具B（照片类） | 建 Prop → TMP_PROP_002；设定已定，本批未入画 |',
        '| 设定清单 props.md | 道具B（照片类） | 随角色，不单建 |'))
    ok(inventoryPropMissingRow.status === 1 && inventoryPropMissingRow.out.includes('本包 Props 定义的 TMP_PROP_002 未在盘点表「建 Prop」条目出现'),
      'Props 定义的对象无盘点「建 Prop」来源 → E', `status=${inventoryPropMissingRow.status} E=${inventoryPropMissingRow.errors}`)

    const noInventory = run('no-inventory-section', prepared()
      .replace(/## 实物盘点表（不导入）[\s\S]*?(?=\n## Episodes)/, ''))
    ok(noInventory.status === 1 && noInventory.out.includes('本文件定义了新资产') && noInventory.out.includes('缺「## 实物盘点表（不导入）」'),
      '定义新资产的包缺盘点表 → E', `status=${noInventory.status} E=${noInventory.errors}`)

    const mergeEpisode = episode.replace('location_description: 示例地点补充', 'location_description: 并入 TMP_SCENE_002')
    const mergeNoRegistry = run('merge-no-registry', prepared(), [], mergeEpisode)
    ok(mergeNoRegistry.status === 1 && mergeNoRegistry.out.includes('缺场景合并登记'),
      'location_description 写并入但无合并登记 → E', `status=${mergeNoRegistry.status} E=${mergeNoRegistry.errors}`)

    const mergeWithRegistry = run('merge-with-registry', prepared()
      .replace(/^场景合并：无.*$/m, '场景合并：示例地点→TMP_SCENE_002｜理由：同空间'),
    [], mergeEpisode)
    ok(mergeWithRegistry.status === 0 && mergeWithRegistry.errors === 0
      && !mergeWithRegistry.out.includes('缺场景合并登记'),
    '有「场景合并：原地点→目标场景｜理由」登记时可合并（不报 E）', `status=${mergeWithRegistry.status}`)

    const longShot = run('long-shot-30s', prepared(), [],
      episode.replace('duration: 4.5', 'duration: 30'))
    ok(longShot.status === 0 && longShot.errors === 0
      && longShot.out.includes('超过 15 秒长镜提醒'),
    '单镜 30 秒 → W（长镜提醒，不升 E）', `status=${longShot.status} W=${longShot.warnings}`)

    const disposalPhone = run('disposal-phone', prepared()
      .replace('| 第01集 / 场次1 / 原文短句 | 随角色固定穿戴的示例物 | 随角色，不单建 |',
        '| 第01集 / 场次1 / 原文短句 | 手机 | 随角色，不单建 |'),
    [], episode.replace('shot_description: 示例：只写画面里看得见的东西（谁、在哪、动作、状态）。',
      'shot_description: 周敏拿出手机看短信。'))
    ok(disposalPhone.status === 0 && disposalPhone.errors === 0
      && disposalPhone.out.includes('盘点表处置为「随角色」的对象「手机」'),
    '随角色 / 场景陈设对象被镜头点名且无归属说明 → W', `status=${disposalPhone.status} W=${disposalPhone.warnings}`)

    const noThreeCaliber = run('no-three-caliber-diff', prepared()
      .replace(/^三口径统计.*\n/m, '')
      .replace(/^三类差集：\s*\n/m, '')
      .replace(/^说话人−角色：.*\n/m, '')
      .replace(/^场次地点−场景：.*\n/m, '')
      .replace(/^剧本实物−道具：.*\n/m, ''))
    ok(noThreeCaliber.status === 0 && noThreeCaliber.out.includes('缺「三口径统计')
      && noThreeCaliber.out.includes('缺「三类差集'),
    '盘点表缺三口径统计 / 三类差集小节 → W', `status=${noThreeCaliber.status} W=${noThreeCaliber.warnings}`)

    const supplement = [
      '# 资产补充包 v39.46（测试）',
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
      'notes: 补充包示例',
      '',
      '## Prompts',
      '### TMP_PROMPT_099',
      'owner_type: prop',
      'owner_biz_id: TMP_PROP_003',
      'prompt_type: image',
      'purpose: anchor',
      'content: 道具锚点：示例视觉定位；道具C。核心特征：圆柱形纸杯，约 200 毫升，白色纸杯，杯体+杯口，哑光，杯口折痕。光线：柔和侧光。视角：45 度俯拍。比例 / 尺度：与真实尺寸一致。一致性：材质、尺寸、形状对齐 visual_prompt。',
      '',
      '## ID Index（不导入）',
      '',
      '| 类型 | TMP ID | 名称 | 定义于 |',
      '|---|---|---|---|',
      '| Prop | TMP_PROP_003 | 道具C | 补充包 |',
      '| Prompt | TMP_PROMPT_099 | 道具C锚点 | 补充包 |',
      '',
    ].join('\n')
    const withVariantRelation = (text, sourceId, targetId) => text
      .replace('## ID Index（不导入）', [
        '## Relationships',
        '### TMP_REL_099',
        'relation_kind: asset_variant',
        'source_biz_id: ' + sourceId,
        'target_biz_id: ' + targetId,
        'relation_type: variant',
        'description: 变体替代关系（测试）',
        '',
        '## ID Index（不导入）',
      ].join('\n'))
      .replace('| Prompt | TMP_PROMPT_099 | 道具C锚点 | 补充包 |',
        '| Prompt | TMP_PROMPT_099 | 道具C锚点 | 补充包 |\n| Relationship | TMP_REL_099 | 变体替代关系 | 补充包 |')
      .replace('content: 道具锚点：示例视觉定位；道具C。',
        'content: 道具锚点：示例视觉定位；道具C（对齐直接本体 ' + targetId + ' 的锚点，只改变变化点）。')
    const supplementBatch = run('supplement-batch', prepared(), [['supplement.md', supplement]])
    ok(supplementBatch.status === 0 && supplementBatch.errors === 0
      && !supplementBatch.out.includes('盘点表「建 Prop」写了') && !supplementBatch.out.includes('未在盘点表「建 Prop」条目出现'),
    '补充包只与自身 Props 对账，不因基线 001/002 报跨包 E', `status=${supplementBatch.status} E=${supplementBatch.errors}`)

    const variantSupplement = withVariantRelation(
      supplement.replace('notes: 补充包示例', 'notes: 资产变体，由 TMP_PROP_001 变化而来'),
      'TMP_PROP_003', 'TMP_PROP_001')
    const variantSupplementRun = run('supplement-variant-allowed', prepared(), [['supplement-variant.md', variantSupplement]])
    ok(variantSupplementRun.status === 0 && variantSupplementRun.errors === 0
      && !variantSupplementRun.out.includes('必须定义在资产补充包'),
    '资产补充包内定义 R-53 变体 → 允许，不报变体归属 E', `status=${variantSupplementRun.status} E=${variantSupplementRun.errors}`)

    const variantBaselineBad = prepared()
      .replace('notes: 视觉设定为推定，待用户确认；剧本只写用途，材质、尺寸、磨损状态按年代与 visual_style 推定',
        'notes: 视觉设定为推定，待用户确认；剧本只写用途，材质、尺寸、磨损状态按年代与 visual_style 推定；资产变体，由 TMP_PROP_002 变化而来；写入资产补充包')
      .replace('| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |',
        '| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画；写入资产补充包 |')
      .replace('待后续补充包对象清单（如有）：对象名｜清单来源｜计划集次；用户选择先建本批时逐项填写并记待补建 Issue（本模板无待建项）。',
        '待后续补充包对象清单（如有）：道具A｜props.md｜待定｜TMP_PROP_001')
      .replace('## ID Index（不导入，供下一轮引用）',
        '## Issues\n### TMP_ISSUE_099\nobject_type: prop\nobject_biz_id: TMP_PROP_001\nissue_type: other\ndescription: 本基线未定义其外观字段，待资产补充包补齐\nreason: 测试\n\n## ID Index（不导入，供下一轮引用）')
    const variantBaselineBadRun = run('variant-in-baseline-stale-records', variantBaselineBad)
    ok(variantBaselineBadRun.status === 1
      && variantBaselineBadRun.out.includes('R-53 变体')
      && variantBaselineBadRun.out.includes('记录过期')
      && variantBaselineBadRun.out.includes('TMP_ISSUE_099')
      && variantBaselineBadRun.out.includes('Props notes')
      && variantBaselineBadRun.out.includes('待后续补充包对象清单')
      && variantBaselineBadRun.out.includes('盘点行'),
    '变体定义在基线 → E；盘点 / notes / 待后续清单 / Issue 仍称待补充包 → 聚合 W（R-53）',
    `status=${variantBaselineBadRun.status} E=${variantBaselineBadRun.errors} W=${variantBaselineBadRun.warnings}`)

    const badIssueType = run('issue-type-invalid', template
      .replace('issue_type: visual_inference', 'issue_type: variant_pending'))
    ok(badIssueType.status === 1
      && badIssueType.out.includes('issue_type「variant_pending」不在允许值内'),
    'Issue.issue_type 非允许枚举 → E（R-34）', `status=${badIssueType.status} E=${badIssueType.errors}`)

    const selfVariantNotes = prepared().replace(
      'notes: 视觉设定为推定，待用户确认；剧本只写用途，材质、尺寸、磨损状态按年代与 visual_style 推定',
      'notes: 视觉设定为推定，待用户确认；剧本只写用途，材质、尺寸、磨损状态按年代与 visual_style 推定；第 14 集起使用变体（由 TMP_PROP_001 变化而来）')
    const selfVariantRun = run('self-variant-note', selfVariantNotes)
    ok(selfVariantRun.status === 0 && selfVariantRun.errors === 0
      && !selfVariantRun.out.includes('R-53 变体')
      && !selfVariantRun.out.includes('记录过期'),
    '本体 notes 自引用变体链不误判为变体（P3）', `status=${selfVariantRun.status} E=${selfVariantRun.errors}`)

    const pendingChainNoLai = prepared()
      .replace('待后续补充包对象清单（如有）：对象名｜清单来源｜计划集次；用户选择先建本批时逐项填写并记待补建 Issue（本模板无待建项）。',
        '待后续补充包对象清单（如有）：道具C｜TMP_PROP_003｜待定｜由 TMP_PROP_001 变化')
    const pendingChainRun = run('pending-chain-no-lai', pendingChainNoLai, [['supplement-chain.md', supplement]])
    ok(pendingChainRun.status === 0 && pendingChainRun.errors === 0
      && !pendingChainRun.out.includes('记录过期'),
    '待后续清单父链缺「而来」仍可剥离，不误报本体过期（P4）', `status=${pendingChainRun.status} E=${pendingChainRun.errors}`)

    const variantRowNoChain = prepared()
      .replace('| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |',
        '| 第01集 / 场次1 / 原文短句 | 道具A | 建资产变体 → TMP_PROP_001（由 TMP_PROP_002 变化而来） |')
    const variantRowRun = run('variant-row-without-notes-chain', variantRowNoChain)
    ok(variantRowRun.status === 1 && variantRowRun.out.includes('R-53 变体')
      && !variantRowRun.out.includes('未在盘点表「建 Prop」条目出现'),
    '盘点行认定变体 + 接受「建资产变体」前缀，仍完成对账（P2/P7）',
    `status=${variantRowRun.status} E=${variantRowRun.errors}`)

    const supplementWithIssue = supplement.replace('## ID Index（不导入）',
      '## Issues\n### TMP_ISSUE_098\nobject_type: prop\nobject_biz_id: TMP_PROP_003\nissue_type: other\ndescription: 待资产补充包补齐\nreason: 测试\n\n## ID Index（不导入）')
    const suppIssueRun = run('supplement-stale-issue', prepared(), [['supplement-issue.md', supplementWithIssue]])
    ok(suppIssueRun.status === 0 && suppIssueRun.errors === 0
      && suppIssueRun.out.includes('记录过期')
      && suppIssueRun.out.includes('Issue TMP_ISSUE_098')
      && suppIssueRun.out.includes('TMP_PROP_003'),
    '补充包内 Issue 指向本包已定义对象仍写待补充包 → W（P5）', `status=${suppIssueRun.status} W=${suppIssueRun.warnings}`)

    const episodeWithVariant = episode.replace('## ID Index（不导入，供下一轮引用）',
      '## Props\n### TMP_PROP_099\nname: 变体道具\ndescription: 测试。\nspecial_features: 测试\nvisual_prompt: 外形 / 轮廓：测试\n尺寸 / 比例：测试\n材质 / 颜色：测试\nnotes: 由 TMP_PROP_001 变化而来\n\n## ID Index（不导入，供下一轮引用）')
    const epVariantRun = run('episode-variant', prepared(), [], episodeWithVariant)
    ok(epVariantRun.status === 1 && epVariantRun.out.includes('R-53 变体不得定义在分集'),
    '分集定义变体 → 明确报「变体不得定义在分集」（P8）', `status=${epVariantRun.status} E=${epVariantRun.errors}`)

    const negativeVariantRow = prepared().replace(
      '| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |',
      '| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画；不建变体；未建资产变体 |')
    const negativeVariantRowRun = run('negative-variant-row', negativeVariantRow)
    ok(negativeVariantRowRun.status === 0 && negativeVariantRowRun.errors === 0
      && !negativeVariantRowRun.out.includes('R-53 变体'),
    '盘点行否定写法「不建变体 / 未建资产变体」不误判为资产变体', `status=${negativeVariantRowRun.status} E=${negativeVariantRowRun.errors}`)

    const p9Row = '| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001（本体；第 2 集起入画，第 14 集起另建资产变体 → TMP_PROP_002） |'
    const p9BaseRun = run('p9-base-and-variant-same-row', prepared()
      .replace('| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |', p9Row))
    ok(p9BaseRun.status === 1
      && p9BaseRun.out.includes('TMP_PROP_002：R-53 变体')
      && !p9BaseRun.out.includes('TMP_PROP_001：R-53 变体')
      && !p9BaseRun.out.includes('TMP_PROP_001：该对象已在本包定义'),
    '盘点行同时写本体与变体 → 只认变体标记指向的 ID（P9）', `status=${p9BaseRun.status} E=${p9BaseRun.errors} W=${p9BaseRun.warnings}`)

    const p9Supplement = withVariantRelation(
      supplement.replace('notes: 补充包示例', 'notes: 资产变体，由 TMP_PROP_001 变化而来，第 14 集起使用'),
      'TMP_PROP_003', 'TMP_PROP_001')
    const p9SupplementRow = '| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001（本体；第 2 集起入画，第 14 集起另建资产变体 → TMP_PROP_003） |'
    const p9SupplementRun = run('p9-base-variant-in-supplement', prepared()
      .replace('| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |', p9SupplementRow),
      [['supplement-p9.md', p9Supplement]])
    ok(p9SupplementRun.status === 0 && p9SupplementRun.errors === 0
      && !p9SupplementRun.out.includes('R-53 变体'),
    '本体与补充包变体同行 → 本体不报变体 E（P9）', `status=${p9SupplementRun.status} E=${p9SupplementRun.errors}`)

    const p9StaleRow = '| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001（本体；第 2 集起入画，第 14 集起另建资产变体 → TMP_PROP_002；写入资产补充包） |'
    const p9StaleRun = run('p9-stale-only-variant-target', prepared()
      .replace('| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |', p9StaleRow))
      // 全局 W 还包含模板占位（<…>）等既有噪声；只断言本用例要验证的「变体目标过期」一条，且本体不误报
      ok(p9StaleRun.status === 1 && (p9StaleRun.warnings ?? 0) >= 1
        && p9StaleRun.out.split('TMP_PROP_002：该对象已在本包定义').length - 1 === 1
        && !p9StaleRun.out.includes('TMP_PROP_001：该对象已在本包定义'),
      '盘点行带待补充字样时只把变体目标记为过期，本体不误报（P9）', `status=${p9StaleRun.status} E=${p9StaleRun.errors} W=${p9StaleRun.warnings}`)

    const p9SeeRow = '| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001（本体；第 2 集起入画，第 14 集起见变体 TMP_PROP_003） |'
    const p9SeeRun = run('see-variant-target', prepared()
      .replace('| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |', p9SeeRow),
      [['supplement-see.md', p9Supplement]])
    ok(p9SeeRun.status === 0 && p9SeeRun.errors === 0
      && !p9SeeRun.out.includes('R-53 变体'),
    '「见变体 TMP_xxx」只认目标 ID，补充包内定义时不误报本体（P9）', `status=${p9SeeRun.status} E=${p9SeeRun.errors}`)

    const missingVariantRelation = supplement.replace('notes: 补充包示例', 'notes: 资产变体，由 TMP_PROP_001 变化而来')
    const missingVariantRun = run('variant-relation-missing', prepared(), [['supplement-no-relation.md', missingVariantRelation]])
    ok(missingVariantRun.status === 1
      && missingVariantRun.out.includes('补充包内变体缺少 asset_variant 关系'),
    '补充包内变体缺 asset_variant 关系 → E（R-53）', `status=${missingVariantRun.status} E=${missingVariantRun.errors}`)

    const mismatchVariant = variantSupplement.replace('target_biz_id: TMP_PROP_001', 'target_biz_id: TMP_PROP_002')
    const mismatchVariantRun = run('variant-relation-target-mismatch', prepared(), [['supplement-mismatch.md', mismatchVariant]])
    ok(mismatchVariantRun.status === 1
      && mismatchVariantRun.out.includes('target 必须等于 notes'),
    'asset_variant target 与 notes 父 ID 不一致 → E（R-53）', `status=${mismatchVariantRun.status} E=${mismatchVariantRun.errors}`)

    const edgeNoNotes = variantSupplement.replace('notes: 资产变体，由 TMP_PROP_001 变化而来', 'notes: 补充包示例')
    const edgeNoNotesRun = run('variant-relation-notes-missing', prepared(), [['supplement-edge-no-notes.md', edgeNoNotes]])
    ok(edgeNoNotesRun.status === 1
      && edgeNoNotesRun.out.includes('有 asset_variant 关系但 notes 未写'),
    '有 asset_variant 关系但 notes 未写父链 → E（R-53）', `status=${edgeNoNotesRun.status} E=${edgeNoNotesRun.errors}`)

    const variantInBaseline = prepared().replace('## ID Index（不导入，供下一轮引用）',
      '## Relationships\n### TMP_REL_099\nrelation_kind: asset_variant\nsource_biz_id: TMP_PROP_001\ntarget_biz_id: TMP_PROP_002\nrelation_type: variant\ndescription: 测试（误放基线）\n\n## ID Index（不导入，供下一轮引用）')
    const variantInBaselineRun = run('asset-variant-in-baseline', variantInBaseline)
    ok(variantInBaselineRun.status === 1
      && variantInBaselineRun.out.includes('asset_variant 只能写在定义该变体的资产补充包'),
    'asset_variant 写在基线 → E（R-53）', `status=${variantInBaselineRun.status} E=${variantInBaselineRun.errors}`)

    const variantInEpisode = episode.replace('## ID Index（不导入，供下一轮引用）',
      '## Relationships\n### TMP_REL_099\nrelation_kind: asset_variant\nsource_biz_id: TMP_PROP_001\ntarget_biz_id: TMP_PROP_002\nrelation_type: variant\ndescription: 测试（误放分集）\n\n## ID Index（不导入，供下一轮引用）')
    const variantInEpisodeRun = run('asset-variant-in-episode', prepared(), [], variantInEpisode)
    ok(variantInEpisodeRun.status === 1 && variantInEpisodeRun.errors === 1
      && variantInEpisodeRun.out.includes('asset_variant 只能写在定义该变体的资产补充包')
      && !variantInEpisodeRun.out.includes('source（变体）必须是本补充包内定义的共享对象'),
    'asset_variant 写在分集只报位置 E，不再追加补充包内 source 检查（R-53）', `status=${variantInEpisodeRun.status} E=${variantInEpisodeRun.errors}`)

    const foreignSourceSupplement = variantSupplement.replace('source_biz_id: TMP_PROP_003', 'source_biz_id: TMP_PROP_002')
    const foreignSourceRun = run('asset-variant-foreign-source', prepared(), [['supplement-foreign.md', foreignSourceSupplement]])
    ok(foreignSourceRun.status === 1
      && foreignSourceRun.out.includes('source（变体）必须是本补充包内定义的共享对象'),
    '补充包内关系 source 不在本包定义 → 仍报 E（R-53）', `status=${foreignSourceRun.status} E=${foreignSourceRun.errors}`)

    const crossTypeVariant = variantSupplement.replace('target_biz_id: TMP_PROP_001', 'target_biz_id: TMP_CHARACTER_001')
    const crossTypeRun = run('asset-variant-cross-type', prepared(), [['supplement-cross-type.md', crossTypeVariant]])
    ok(crossTypeRun.status === 1
      && crossTypeRun.out.includes('asset_variant 两端必须同为'),
    'asset_variant 两端跨类型 → E（R-53）', `status=${crossTypeRun.status} E=${crossTypeRun.errors}`)

    const relationSelfRef = variantSupplement.replace('target_biz_id: TMP_PROP_001', 'target_biz_id: TMP_PROP_003')
    const relationSelfRefRun = run('asset-variant-self-reference', prepared(), [['supplement-self-ref.md', relationSelfRef]])
    ok(relationSelfRefRun.status === 1
      && relationSelfRefRun.out.includes('asset_variant 自引用'),
    'asset_variant 自引用 → E（R-53）', `status=${relationSelfRefRun.status} E=${relationSelfRefRun.errors}`)

    const multiBaseVariant = variantSupplement.replace('## ID Index（不导入）',
      '### TMP_REL_098\nrelation_kind: asset_variant\nsource_biz_id: TMP_PROP_003\ntarget_biz_id: TMP_PROP_002\nrelation_type: variant\ndescription: 第二个本体（测试）\n\n## ID Index（不导入）')
    const multiBaseRun = run('asset-variant-multiple-bases', prepared(), [['supplement-multi-base.md', multiBaseVariant]])
    ok(multiBaseRun.status === 1
      && multiBaseRun.out.includes('同一变体只能有一个直接本体'),
    '同一变体存在多条 asset_variant → E（R-53）', `status=${multiBaseRun.status} E=${multiBaseRun.errors}`)

    const unalignedVariant = variantSupplement.replace('（对齐直接本体 TMP_PROP_001 的锚点，只改变变化点）', '')
    const unalignedRun = run('asset-variant-anchor-no-alignment', prepared(), [['supplement-unaligned.md', unalignedVariant]])
      // 全局 W 还包含模板占位（<…>）与补充包顺序等既有噪声；只断言本用例要验证的宽松 W 恰好一条
      ok(unalignedRun.status === 0 && unalignedRun.errors === 0
        && unalignedRun.out.split('变体 anchor 未写明对齐直接本体 TMP_PROP_001').length - 1 === 1,
      '变体 anchor 未写对齐直接本体话术 → 宽松 W（R-53）', `status=${unalignedRun.status} E=${unalignedRun.errors} W=${unalignedRun.warnings}`)

    const unnamedSupplement = supplement.replace(/^# 资产补充包[^\n]*/, '# 第02集新增资产')
    const unnamedRun = run('supplement-unnamed', prepared(), [['new-assets.md', unnamedSupplement]])
    ok(unnamedRun.status === 0 && unnamedRun.errors === 0
      && unnamedRun.out.includes('资产补充包标题 / 文件名未按 R-54 命名'),
    '补充包标题未含关键词但结构明确 → 仍按补充包校验、报 W 提醒命名（O1）', `status=${unnamedRun.status} E=${unnamedRun.errors}`)

    const noProjectBaseline = prepared().replace(/## Project[\s\S]*?(?=\n## 推定清单表)/, '')
    const noProjectRun = run('baseline-missing-project', noProjectBaseline)
    ok(noProjectRun.status === 1 && noProjectRun.out.includes('基线缺少 Project 段'),
      '标题含「基线」的共享文件缺 Project → 仍报 E（O1 不误放行）', `status=${noProjectRun.status} E=${noProjectRun.errors}`)

    const templateR57 = run('template-mode-r57', template
      .replace('| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |\n', ''))
    ok(templateR57.status === 1 && templateR57.out.includes('本包 Props 定义的 TMP_PROP_001 未在盘点表「建 Prop」条目出现'),
      '模板占位（template_mode）下 R-57 盘点对账仍执行（D1）', `status=${templateR57.status} E=${templateR57.errors}`)

    const variantBaseline = prepared().replace(
      '| 设定清单 props.md | 道具B（照片类） | 建 Prop → TMP_PROP_002；设定已定，本批未入画 |',
      '| 设定清单 props.md | 道具B（照片类） | 建 Prop → TMP_PROP_002；设定已定，本批未入画 |\n| 第05集 / 设定变体 | 变体道具 | 建 Prop（变体，由 TMP_PROP_001 变化而来）→ TMP_PROP_030；按 R-53 写入资产补充包 |')
    const variantRun = run('variant-in-supplement', variantBaseline,
      [['supplement-variant.md', supplement.replaceAll('TMP_PROP_003', 'TMP_PROP_030')]])
    ok(variantRun.status === 0 && variantRun.errors === 0
      && !variantRun.out.includes('TMP_PROP_030，但本包 Props 未定义该对象')
      && !variantRun.out.includes('跨批待核'),
    '基线盘点列 R-53 变体 ID（定义在同批补充包）→ 不误报 E / 跨批 W（D2/E2）', `status=${variantRun.status} E=${variantRun.errors}`)

    const variantAlone = run('variant-baseline-alone', variantBaseline)
    ok(variantAlone.status === 0 && variantAlone.errors === 0
      && variantAlone.out.includes('跨批待核'),
    '基线单独校验、未传补充包：R-53 变体 ID 报 W 跨批待核（E2）', `status=${variantAlone.status} E=${variantAlone.errors} W=${variantAlone.warnings}`)

    const fakeVariant = run('fake-variant-not-defined', prepared().replace(
      '| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |',
      '| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |\n| 第05集 / 设定变体 | 假变体 | 建 Prop（变体）→ TMP_PROP_009；按 R-53 写入资产补充包 |'))
    ok(fakeVariant.status === 1 && fakeVariant.out.includes('TMP_PROP_009')
      && fakeVariant.out.includes('未定义该对象'),
    '仅写「变体 / R-53」却无变体链且任何文件都未定义 → 仍报 E（R1）', `status=${fakeVariant.status} E=${fakeVariant.errors}`)

    const pendingBaseline = prepared().replace(
      '| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |',
      '| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |\n| 第05集 / 待补 | 待补道具 | 建 Prop → TMP_PROP_031 |')
      .replace('建库范围：全量建库（依据：示例清单覆盖全剧）',
        '待后续补充包对象清单：TMP_PROP_031｜props.md｜待定\n\n建库范围：全量建库（依据：示例清单覆盖全剧）')
    const pendingRun = run('pending-list-cross-batch', pendingBaseline)
    ok(pendingRun.status === 0 && pendingRun.errors === 0 && pendingRun.out.includes('跨批待核'),
      '未定义 ID 已列入待后续补充包对象清单 → W 跨批待核（R1）', `status=${pendingRun.status} E=${pendingRun.errors}`)

    const pendingNoteBaseline = prepared().replace(
      '| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |',
      '| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |\n| 第05集 / 备注误读 | 备注道具 | 建 Prop → TMP_PROP_009 |')
      .replace('建库范围：全量建库（依据：示例清单覆盖全剧）',
        '待后续补充包对象清单：TMP_PROP_031｜props.md｜待定\n> 备注：TMP_PROP_009 仅在说明里出现，不是清单条目\n\n建库范围：全量建库（依据：示例清单覆盖全剧）')
    const pendingNoteRun = run('pending-note-not-list', pendingNoteBaseline)
    ok(pendingNoteRun.status === 1 && pendingNoteRun.out.includes('TMP_PROP_009')
      && pendingNoteRun.out.includes('未定义该对象'),
    '紧邻备注行提到的未定义 ID 不算已列入待建清单 → 仍 E（R3）', `status=${pendingNoteRun.status} E=${pendingNoteRun.errors}`)

    const silentMergeEpisode = episode
      .replaceAll('scene_biz_id: TMP_SCENE_002', 'scene_biz_id: TMP_SCENE_001')
      .replace(/location_description: 示例地点补充(\n\n## 对白秒数表)/, 'location_description: 玄关$1')
    const silentMerge = run('silent-scene-merge', prepared(), [], silentMergeEpisode)
    ok(silentMerge.status === 0 && silentMerge.errors === 0
      && silentMerge.out.includes('被多个不同 location_description 复用'),
    '未写并入但多个地点复用同一场景且无说明 → W（D3）', `status=${silentMerge.status} W=${silentMerge.warnings}`)

    const silentMergeExplained = run('silent-scene-merge-explained', prepared()
      .replace(/^notes: 视觉设定为推定，待用户确认；场景清单.*$/m, (m) => m + '；含多个地点（客厅与玄关）'),
    [], silentMergeEpisode)
    ok(silentMergeExplained.status === 0 && silentMergeExplained.errors === 0
      && !silentMergeExplained.out.includes('被多个不同 location_description 复用'),
    '场景 notes 注明含多个地点后，多地点复用不再报 W', `status=${silentMergeExplained.status}`)

    const annotatedEpisode = episode
      .replaceAll('scene_biz_id: TMP_SCENE_002', 'scene_biz_id: TMP_SCENE_001')
      .replace(/location_description: 示例地点补充(\n\n## 对白秒数表)/, 'location_description: 示例地点补充（夜 / 内）$1')
    const annotatedRun = run('scene-reuse-time-annotation', prepared(), [], annotatedEpisode)
    ok(annotatedRun.status === 0 && annotatedRun.errors === 0
      && !annotatedRun.out.includes('被多个不同 location_description 复用'),
    '同一场景仅「（夜 / 内）」时段 / 内外景标注不同 → 不报复用 W（E1）', `status=${annotatedRun.status} W=${annotatedRun.warnings}`)

    const halfWidthEpisode = episode
      .replaceAll('scene_biz_id: TMP_SCENE_002', 'scene_biz_id: TMP_SCENE_001')
      .replace(/location_description: 示例地点补充(\n\n## 对白秒数表)/, 'location_description: 示例地点补充(日/外)$1')
    const halfWidthRun = run('scene-reuse-halfwidth-annotation', prepared(), [], halfWidthEpisode)
    ok(halfWidthRun.status === 0 && halfWidthRun.errors === 0
      && !halfWidthRun.out.includes('被多个不同 location_description 复用'),
    '同一场景仅半角括号「(日/外)」标注不同 → 不报复用 W（E1）', `status=${halfWidthRun.status} W=${halfWidthRun.warnings}`)

    const daytimeIndoorEpisode = episode
      .replaceAll('scene_biz_id: TMP_SCENE_002', 'scene_biz_id: TMP_SCENE_001')
      .replace(/location_description: 示例地点补充(\n\n## 对白秒数表)/, 'location_description: 示例地点补充（白天/室内）$1')
    const daytimeIndoorRun = run('scene-reuse-day-indoor', prepared(), [], daytimeIndoorEpisode)
    ok(daytimeIndoorRun.status === 0 && daytimeIndoorRun.errors === 0
      && !daytimeIndoorRun.out.includes('被多个不同 location_description 复用'),
    '同一场景仅「（白天/室内）」标注不同 → 不报复用 W（R2）', `status=${daytimeIndoorRun.status} W=${daytimeIndoorRun.warnings}`)

    const rainyNightEpisode = episode
      .replaceAll('scene_biz_id: TMP_SCENE_002', 'scene_biz_id: TMP_SCENE_001')
      .replace(/location_description: 示例地点补充(\n\n## 对白秒数表)/, 'location_description: 示例地点补充（雨夜）$1')
    const rainyNightRun = run('scene-reuse-rainy-night', prepared(), [], rainyNightEpisode)
    ok(rainyNightRun.status === 0 && rainyNightRun.errors === 0
      && !rainyNightRun.out.includes('被多个不同 location_description 复用'),
    '同一场景仅「（雨夜）」标注不同 → 不报复用 W（R2）', `status=${rainyNightRun.status} W=${rainyNightRun.warnings}`)

    const missingCharScene = run('inventory-missing-character-scene-rows', prepared()
      .replace('| 设定清单 characters.md | 角色B | 建 Character → TMP_CHARACTER_002；本批入画 |\n', '')
      .replace('| 第01集 / 场次2 / 原文短句 | 场景B | 建 Scene → TMP_SCENE_002；本批入画 |\n', ''))
    ok(missingCharScene.status === 1
      && missingCharScene.out.includes('本包 Characters 定义的 TMP_CHARACTER_002 未在盘点表「建 Character」条目出现')
      && missingCharScene.out.includes('本包 Scenes 定义的 TMP_SCENE_002 未在盘点表「建 Scene」条目出现'),
    'Characters / Scenes 也做双向对账，漏行报 E（D4）', `status=${missingCharScene.status} E=${missingCharScene.errors}`)

    const listInventory = prepared().replace(
      /(\| 出处（集 \/ 场 \/ 原文，或设定清单） \| 对象 \/ 实物 \| 处置（含入画情况） \|\n\|---\|---\|---\|\n)([\s\S]*?)(\n\n建库范围：)/,
      (m, head, body, tail) => body.split('\n')
        .filter((line) => line.trim().startsWith('|'))
        .map((line) => '- ' + line.replace(/^\|\s*/, '').replace(/\s*\|\s*$/, '').trim().replace(/\s*\|\s*/g, '｜'))
        .join('\n') + tail
    )
    const listRun = run('inventory-list-style', listInventory)
    ok(listRun.status === 0 && listRun.errors === 0
      && !listRun.out.includes('未在盘点表「建 Prop」条目出现')
      && !listRun.out.includes('未在盘点表「建 Character」条目出现')
      && !listRun.out.includes('未在盘点表「建 Scene」条目出现'),
    '盘点行可为列表式（｜分隔三列），ID 能识别且不误报（D5）', `status=${listRun.status} E=${listRun.errors}`)

    const disposalPhoneTwo = run('disposal-phone-aggregate', prepared()
      .replace('| 第01集 / 场次1 / 原文短句 | 随角色固定穿戴的示例物 | 随角色，不单建 |',
        '| 第01集 / 场次1 / 原文短句 | 手机 | 随角色，不单建 |'),
    [], episode
      .replace('shot_description: 示例：只写画面里看得见的东西（谁、在哪、动作、状态）。', 'shot_description: 周敏拿出手机看短信。')
      .replace('shot_description: 示例：道具特写——桌上摊着某件道具，谁的手停在上面。', 'shot_description: 手机屏幕特写。'))
    const phoneMsg = '盘点表处置为「随角色」的对象「手机」'
    ok(disposalPhoneTwo.status === 0 && disposalPhoneTwo.errors === 0
      && disposalPhoneTwo.out.includes('2 个镜头描述')
      && disposalPhoneTwo.out.split(phoneMsg).length - 1 === 1,
    '同一对象在多镜被点名 → 归属 W 按对象聚合为一条（附镜号）', `status=${disposalPhoneTwo.status} W=${disposalPhoneTwo.warnings}`)

    const bomEpisode = run('bom-episode', prepared(), [], '\ufeff' + episode
      .replace(/^# 04 模板 · 分集[^\n]*/, '# 04 模板 · 分集（含资产补充包说明）')
      .replace('# 本集引用基线对象：', '# 本集引用基线对象（含资产补充包说明）：'))
    ok(bomEpisode.status === 0 && bomEpisode.errors === 0
      && !bomEpisode.out.includes('基线不得包含 Scripts')
      && !bomEpisode.out.includes('混装基线与分集'),
    '分集文件带 UTF-8 BOM 仍按分集处理，不报整批假 E（F1）', `status=${bomEpisode.status} E=${bomEpisode.errors}`)

    const supplementTitleEpisode = run('episode-title-with-supplement-word', prepared(), [],
      episode.replace(/^# 04 模板 · 分集[^\n]*/, '# 04 模板 · 分集（含资产补充包说明）')
        .replace('# 本集引用基线对象：', '# 本集引用基线对象（含资产补充包说明）：'))
    ok(supplementTitleEpisode.status === 0 && supplementTitleEpisode.errors === 0
      && !supplementTitleEpisode.out.includes('基线不得包含 Scripts'),
    '分集标题含「补充包」字样但含分集对象 → 仍按分集处理（F1 结构优先）', `status=${supplementTitleEpisode.status} E=${supplementTitleEpisode.errors}`)

    const gbkBytes = Buffer.concat([
      Buffer.from('# ', 'ascii'),
      Buffer.from([0xB2, 0xE2, 0xCA, 0xD4]),
      Buffer.from('\n', 'ascii'),
    ])
      const gbkRun = run('gbk-mixed-batch', prepared(), [['gbk.md', gbkBytes]])
      ok(gbkRun.status === 1 && gbkRun.errors === 1 && gbkRun.out.includes('文件没有可识别对象')
        && !gbkRun.out.includes('Traceback'),
        'GBK 可解码但无对象的附加文件正常读取、不崩溃；按 Y1 报 E（F2）', `status=${gbkRun.status} E=${gbkRun.errors}`)

    const undecodableRun = run('undecodable-file', prepared(), [['bad-bytes.md', Buffer.from([0xff, 0xfe, 0x80, 0x81])]])
    ok(undecodableRun.status === 2 && undecodableRun.error === null
      && undecodableRun.out.includes('无法读取文件')
      && undecodableRun.out.includes('另存为 UTF-8')
      && undecodableRun.out.split('另存为 UTF-8').length - 1 === 1
      && !undecodableRun.out.includes('Traceback'),
    '无法解码的文件 → 友好报错、退出码 2、不抛 traceback（F2）', `status=${undecodableRun.status}`)

    const templateRun = run('template', template)
    ok(templateRun.status === 0 && templateRun.errors === 0 && templateRun.warnings === 0,
      '模板 visual_style 占位时跳过确认记录检查（0E0W）',
      `status=${templateRun.status} E=${templateRun.errors} W=${templateRun.warnings}`)
  }
} finally {
  try { rmSync(out, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log('')
if (fails.length > 0) {
  console.log(`失败 ${fails.length} 项：\n  - ${fails.join('\n  - ')}`)
  process.exit(1)
}
console.log(`✅ PASS —— 视觉定位确认记录校验（${pass} 项）`)
