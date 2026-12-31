#!/usr/bin/env node
/**
 * 规范包 v2.3.9 · R-57「处置归属」shot_prop / Shot.props 豁免（Python 实跑）。
 *
 *   - 盘点表把对象写「随角色，不单建」，镜头描述点名该对象：
 *       · 该镜已挂对应 shot_prop 关系 → 不报 W
 *       · 该镜 props 字段已引用对应 Prop → 不报 W
 *       · 该镜既无对应 shot_prop 也无 props 字段 → 仍报 W（且与未挂关系的镜头一起聚合）
 *   - v2.3.5 边界：
 *       · 盘点写口语别名（本子）→ 认得 Props 的 aliases（正式名「周敏的工作笔记本」）
 *       · 母体 / 载体不同名（手机 vs 手机屏·招聘）→ 不做子串互免，仍报 W
 *   - v2.3.6 边界：
 *       · 本镜已引用该道具时以引用为准（文本出现更长名字也不丢豁免）；引用别的道具时不误免
 *       · 同一 Prop 的 name / 别名多行处置 → 按 Prop ID 合并，每镜只报一条、列出处置名
 *       · 成因文案区分未建 / 已建无引用 / 引用别的道具；单字处置名给轻 W
 *
 * 不启动 Electron、不联网；临时文件建在系统临时目录，跑完删除。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sharedBaselineTemplateText, episodeTemplateText } from '../src/shared/guide-package.ts'
import { VALIDATE_PY } from '../src/shared/guide-validator.ts'

const out = mkdtempSync(join(tmpdir(), 'dsh-guide-disposal-'))
const baseTpl = sharedBaselineTemplateText()
const epTpl = episodeTemplateText()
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
    out: text,
    errors: m ? Number(m[1]) : null,
    warnings: m ? Number(m[2]) : null,
  }
}

// 道具 TMP_PROP_001 改名为「本子」；盘点表加一行把「本子」处置为随角色不单建（触发现有 W 判断）
const base = baseTpl
  .replace('### TMP_PROP_001\nname: 道具A\n', '### TMP_PROP_001\nname: 本子\n')
  .replace('| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |',
    '| 第01集 / 场次1 / 原文短句 | 本子 | 建 Prop → TMP_PROP_001；本批入画 |\n| 第01集 / 场次1 / 原文短句 | 本子 | 随角色，不单建 |')

// SH001（未挂道具）与 SH002（已挂 props 字段 + shot_prop 关系）的描述都点名「本子」
const epBase = epTpl
  .replace('shot_description: 示例：只写画面里看得见的东西（谁、在哪、动作、状态）。',
    'shot_description: 周敏把本子放在桌上。')
  .replace('shot_description: 示例：道具特写——桌上摊着某件道具，谁的手停在上面。',
    'shot_description: 桌上摊着一本本子。')

const REL006 = '### TMP_REL_006\nrelation_kind: shot_prop\nsource_biz_id: TMP_EP001_SH002\ntarget_biz_id: TMP_PROP_001\nrelation_type: 出场\ndescription: 本镜道具A在桌面。\n\n'
const REL006_ROW = '| Relationship | TMP_REL_006 | SH002→道具A（出场） | 第 1 集 |\n'
const epFieldOnly = epBase.replace(REL006, '').replace(REL006_ROW, '')
const epRelationOnly = epBase.replace('props: TMP_PROP_001\n', '')
const epBare = epBase.replace(REL006, '').replace(REL006_ROW, '').replace('props: TMP_PROP_001\n', '')

const disposalLine = (r, name = '本子') => r.out
  .split('\n')
  .filter((l) => l.includes(`盘点表处置为「随角色」的对象「${name}」`))
  .join(' || ')

try {
  head('A 已挂 shot_prop 关系 → 豁免该镜')
  const rRelation = run('disposal-relation-exempt', [['baseline.md', base], ['episode1.md', epRelationOnly]])
  const dRelation = disposalLine(rRelation)
  ok(dRelation.includes('1 个镜头') && dRelation.includes('TMP_EP001_SH001')
    && !dRelation.includes('TMP_EP001_SH002'),
  'SH002 只挂 shot_prop（无 props 字段）→ 不报；SH001 仍报 1 镜', `status=${rRelation.status} E=${rRelation.errors} W=${rRelation.warnings} | ${dRelation.slice(0, 120)}`)

  head('B props 字段已引用对应 Prop → 豁免该镜')
  const rField = run('disposal-field-exempt', [['baseline.md', base], ['episode1.md', epFieldOnly]])
  const dField = disposalLine(rField)
  ok(dField.includes('1 个镜头') && dField.includes('TMP_EP001_SH001')
    && !dField.includes('TMP_EP001_SH002'),
  'SH002 只靠 props 字段引用（去掉 shot_prop 关系）→ 不报；SH001 仍报 1 镜', `status=${rField.status} E=${rField.errors} W=${rField.warnings} | ${dField.slice(0, 120)}`)

  head('C 既无 shot_prop 也无 props 字段 → 仍报 W')
  const rBare = run('disposal-no-prop-ref', [['baseline.md', base], ['episode1.md', epBare]])
  const dBare = disposalLine(rBare)
  ok(dBare.includes('2 个镜头') && dBare.includes('TMP_EP001_SH001') && dBare.includes('TMP_EP001_SH002'),
  'SH002 无任何对应引用 → 与 SH001 一起聚合报 2 镜（W 仍生效）；Prop 已建时文案写「已建 Prop」', `status=${rBare.status} E=${rBare.errors} W=${rBare.warnings} | ${dBare.slice(0, 120)}`)

  head('D 盘点写口语别名，Props 正式名 + aliases（v2.3.5）')
  const aliasBase = baseTpl
    .replace('### TMP_PROP_001\nname: 道具A\n', '### TMP_PROP_001\nname: 周敏的工作笔记本\n')
    .replace('aliases: 别名甲、别名乙\n', 'aliases: 本子、软皮本、笔记\n')
    .replace('| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |',
      '| 第01集 / 场次1 / 原文短句 | 周敏的工作笔记本 | 建 Prop → TMP_PROP_001；本批入画 |\n| 第01集 / 场次1 / 原文短句 | 本子 | 随角色，不单建 |')
  const rAlias = run('disposal-alias-exempt', [['baseline.md', aliasBase], ['episode1.md', epBase]])
  const dAlias = disposalLine(rAlias, '本子')
  ok(dAlias.includes('1 个镜头') && dAlias.includes('TMP_EP001_SH001') && !dAlias.includes('TMP_EP001_SH002'),
    '盘点写「本子」（aliases 里有），Props 正式名「周敏的工作笔记本」→ SH002 已挂引用被豁免、只剩 SH001', `status=${rAlias.status} E=${rAlias.errors} W=${rAlias.warnings} | ${dAlias.slice(0, 120)}`)

  head('E 母体名 / 载体屏名是不同对象，不做子串互免（v2.3.5）')
  const carrierBase = baseTpl
    .replace('### TMP_PROP_001\nname: 道具A\n', '### TMP_PROP_001\nname: 手机屏·招聘\n')
    .replace('| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |',
      '| 第01集 / 场次1 / 原文短句 | 手机屏·招聘 | 建 Prop → TMP_PROP_001；本批入画 |\n| 第01集 / 场次1 / 原文短句 | 手机 | 随角色，不单建 |')
  const epCarrier = epTpl
    .replace('shot_description: 示例：只写画面里看得见的东西（谁、在哪、动作、状态）。',
      'shot_description: 周敏没接话，拿起手机，屏幕上是安心母婴招月嫂的招聘页。')
    .replace('shot_description: 示例：道具特写——桌上摊着某件道具，谁的手停在上面。',
      'shot_description: 手机屏幕上显示招聘页。')
  const rCarrier = run('disposal-carrier-not-exempt', [['baseline.md', carrierBase], ['episode1.md', epCarrier]])
  const dCarrier = disposalLine(rCarrier, '手机')
  ok(dCarrier.includes('2 个镜头') && dCarrier.includes('TMP_EP001_SH001') && dCarrier.includes('TMP_EP001_SH002'),
    '盘点处置「手机」（未建），镜头引用的是「手机屏·招聘」→ 不豁免，SH001 / SH002 都仍报 W', `status=${rCarrier.status} E=${rCarrier.errors} W=${rCarrier.warnings} | ${dCarrier.slice(0, 120)}`)
  ok(dCarrier.includes('未建同名 Prop') && dCarrier.includes('这些镜头引用的其它道具：TMP_PROP_001'),
    '成因文案：未建同名 Prop，并指明这些镜头引用的其它道具是 TMP_PROP_001（不是该对象）', `| ${dCarrier.slice(0, 140)}`)

  head('F 引用了别的道具时不误免（v2.3.6）')
  const otherBase = baseTpl
    .replace('### TMP_PROP_001\nname: 道具A\n', '### TMP_PROP_001\nname: 手机\n')
    .replace('### TMP_PROP_002\nname: 道具B（照片类示例）\n', '### TMP_PROP_002\nname: 手机屏\n')
    .replace('| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |',
      '| 第01集 / 场次1 / 原文短句 | 手机 | 建 Prop → TMP_PROP_001；本批入画 |\n| 第01集 / 场次1 / 原文短句 | 手机 | 随角色，不单建 |')
    .replace('| 设定清单 props.md | 道具B（照片类） | 建 Prop → TMP_PROP_002；设定已定，本批未入画 |',
      '| 设定清单 props.md | 手机屏 | 建 Prop → TMP_PROP_002；设定已定，本批未入画 |')
  const epOther = epTpl
    .replace('shot_description: 示例：只写画面里看得见的东西（谁、在哪、动作、状态）。',
      'shot_description: 周敏拿起手机看了一眼，屏幕亮起。')
    .replace('shot_description: 示例：道具特写——桌上摊着某件道具，谁的手停在上面。',
      'shot_description: 周敏拿起手机看了一眼，屏幕上是招聘页。')
    .replace('props: TMP_PROP_001\n', 'props: TMP_PROP_002\n')
    .replace('target_biz_id: TMP_PROP_001\nrelation_type: 出场\ndescription: 本镜道具A在桌面。',
      'target_biz_id: TMP_PROP_002\nrelation_type: 出场\ndescription: 本镜手机屏在桌面。')
  const rOther = run('disposal-other-prop', [['baseline.md', otherBase], ['episode1.md', epOther]])
  const dOtherShort = disposalLine(rOther, '手机')
  ok(dOtherShort.includes('2 个镜头') && dOtherShort.includes('TMP_EP001_SH002')
    && dOtherShort.includes('已建 Prop') && dOtherShort.includes('这些镜头引用的其它道具：TMP_PROP_002'),
    '「手机」已建为 TMP_PROP_001 但这些镜头引用的是 TMP_PROP_002 → 不豁免，两镜仍报 W，文案指明引用的是别的道具', `status=${rOther.status} E=${rOther.errors} W=${rOther.warnings} | ${dOtherShort.slice(0, 120)}`)

  head('G 引用优先：文本是长名「新本子」，本镜实际引用短名道具「本子」（v2.3.6）')
  const refFirstBase = baseTpl
    .replace('### TMP_PROP_001\nname: 道具A\n', '### TMP_PROP_001\nname: 本子\n')
    .replace('### TMP_PROP_002\nname: 道具B（照片类示例）\n', '### TMP_PROP_002\nname: 新本子\n')
    .replace('| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |',
      '| 第01集 / 场次1 / 原文短句 | 本子 | 建 Prop → TMP_PROP_001；本批入画 |\n| 第01集 / 场次1 / 原文短句 | 本子 | 随角色，不单建 |')
  const refFirstEp = epTpl
    .replace('shot_description: 示例：只写画面里看得见的东西（谁、在哪、动作、状态）。',
      'shot_description: 周敏翻开本子记了一笔。')
    .replace('shot_description: 示例：道具特写——桌上摊着某件道具，谁的手停在上面。',
      'shot_description: 桌上摊着一本新本子。')
  const rRefFirst = run('disposal-ref-first', [['baseline.md', refFirstBase], ['episode1.md', refFirstEp]])
  const dRefFirst = disposalLine(rRefFirst, '本子')
  ok(dRefFirst.includes('1 个镜头') && dRefFirst.includes('TMP_EP001_SH001') && !dRefFirst.includes('TMP_EP001_SH002'),
    '「新本子」里含短名「本子」，但 SH002 的 props/shot_prop 指向 TMP_PROP_001（本子）→ 以引用为准豁免，只剩 SH001', `status=${rRefFirst.status} E=${rRefFirst.errors} W=${rRefFirst.warnings} | ${dRefFirst.slice(0, 120)}`)

  head('H 同一 Prop 的 name 与别名两行处置 → 按 Prop ID 合并（v2.3.6）')
  const twoNameBase = baseTpl
    .replace('### TMP_PROP_001\nname: 道具A\n', '### TMP_PROP_001\nname: 周敏的工作笔记本\n')
    .replace('aliases: 别名甲、别名乙\n', 'aliases: 本子、笔记\n')
    .replace('| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |',
      '| 第01集 / 场次1 / 原文短句 | 周敏的工作笔记本 | 建 Prop → TMP_PROP_001；本批入画 |\n| 第01集 / 场次1 / 原文短句 | 本子 | 随角色，不单建 |\n| 第01集 / 场次1 / 原文短句 | 笔记 | 随角色，不单建 |')
  const twoNameEp = epTpl
    .replace('shot_description: 示例：只写画面里看得见的东西（谁、在哪、动作、状态）。',
      'shot_description: 周敏翻开本子，又看了看笔记。')
    .replace('shot_description: 示例：道具特写——桌上摊着某件道具，谁的手停在上面。',
      'shot_description: 桌上摊着本子和笔记。')
  const rTwoName = run('disposal-two-names-same-prop', [['baseline.md', twoNameBase], ['episode1.md', twoNameEp]])
  const d2Ws = rTwoName.out.split('\n').filter((l) => l.startsWith('[W]') && l.includes('R-57') && l.includes('盘点表处置'))
  ok(d2Ws.length === 1 && d2Ws[0].includes('1 个镜头') && d2Ws[0].includes('对象「本子、笔记」')
    && d2Ws[0].includes('TMP_EP001_SH001') && !d2Ws[0].includes('TMP_EP001_SH002'),
    '盘点把同一道具写成「本子」「笔记」两行 → 每镜只报一条（按 Prop ID 合并、列出两个处置名；已引用的 SH002 豁免）', `W数=${d2Ws.length} | ${d2Ws.join(' || ').slice(0, 180)}`)

  head('I 单字处置名 → 轻 W 回执（v2.3.6）')
  const shortBase = baseTpl.replace('| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |',
    '| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |\n| 第01集 / 场次1 / 原文短句 | 本 | 随角色，不单建 |')
  const rShort = run('disposal-short-name', [['baseline.md', shortBase], ['episode1.md', epTpl]])
  ok(rShort.out.includes('对象名「本」过短（少于 2 字）') && rShort.out.includes('请写全名 / 别名（≥2 字）后核对')
    && rShort.out.includes('写「（单字名，放弃机检）」显式豁免'),
    '盘点点名只有 1 个字 → 给轻 W 回执，并给出改名 / notes 归属 / 显式放弃机检三条消除路径', `status=${rShort.status} E=${rShort.errors} W=${rShort.warnings}`)

  head('J 单字处置名显式放弃机检 → 不发轻 W（v2.3.7）')
  const optOutBase = baseTpl.replace('| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |',
    '| 第01集 / 场次1 / 原文短句 | 道具A | 建 Prop → TMP_PROP_001；本批入画 |\n| 第01集 / 场次1 / 原文短句 | 本 | 随角色，不单建（单字名，放弃机检） |')
  const rOptOut = run('disposal-short-optout', [['baseline.md', optOutBase], ['episode1.md', epTpl]])
  ok(!rOptOut.out.includes('对象名「本」过短') && rOptOut.status === 0 && rOptOut.errors === 0 && rOptOut.warnings === 0,
    '单字名处置栏写「（单字名，放弃机检）」→ 不发轻 W，模板仍 0E0W', `status=${rOptOut.status} E=${rOptOut.errors} W=${rOptOut.warnings}`)

  console.log('')
  console.log(`通过 ${pass} / 失败 ${fails.length}`)
  if (fails.length > 0) process.exit(1)
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
  process.exit(1)
} finally {
  try { rmSync(out, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
}
