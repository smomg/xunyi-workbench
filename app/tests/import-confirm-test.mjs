#!/usr/bin/env node
/**
 * 导入确认门槛自检（纯函数，不建库、不碰文件）：
 *   ① 无冲突可确认
 *   ② 1 条 conflict 未决策 → 阻止（文案含条数）
 *   ③ 全部跳过 / 全部更新后 → 可确认
 *   ④ update / clear 同样受控；keep 不算明确决策
 *   ⑤ 结果统计五项与"有 N 条未导入"口径
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/import-confirm-test.mjs
 */

import {
  blockingConflicts,
  decideAll,
  decisionKey,
  notImportedCount,
  statsLine,
  statsOfReport,
  statsOfSummary,
} from '../src/shared/import-confirm.ts'

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? `　${detail}` : ''}`) }
  else { fail++; fails.push(name); console.log(`  ❌ ${name}${detail ? `　${detail}` : ''}`) }
}
const head = (t) => console.log(`\n${t}`)

/** 造一条预览条目：只需要 blockingConflicts / decideAll 用到的三个字段 */
const item = (objectType, objectId, action) => ({
  objectType,
  objectId,
  action,
  fields: [],
  issues: [],
})

try {
  head('① 无冲突可确认')
  const clean = [
    item('Character', 'CHAR_001', 'create'),
    item('Shot', 'SH_001', 'create'),
    item('Script', 'SCR_001', 'skip'),
    item('Prop', 'PROP_001', 'error'),
  ]
  const g1 = blockingConflicts(clean, {})
  ok(g1.count === 0, 'create / skip / error 都不计入未处理', `count=${g1.count}`)
  ok(g1.message === null, '可确认时 message = null', String(g1.message))

  head('② 1 条 conflict 未决策 → 阻止')
  const one = [item('Character', 'CHAR_009', 'conflict')]
  const g2 = blockingConflicts(one, {})
  ok(g2.count === 1, '未决策的 conflict 计 1 条', `count=${g2.count}`)
  ok(g2.message === '还有 1 条冲突未处理，处理后才能导入', '文案 = 还有 1 条冲突未处理…',
    String(g2.message))
  ok(blockingConflicts(one, { [decisionKey('Character', 'CHAR_009')]: 'skip' }).count === 0,
    '明确跳过 → 不再阻止')
  ok(blockingConflicts(one, { [decisionKey('Character', 'CHAR_009')]: 'apply' }).count === 0,
    '明确更新 → 不再阻止')
  ok(blockingConflicts(one, { [decisionKey('Character', 'CHAR_009')]: 'asNew' }).count === 0,
    '明确作为新资料 → 不再阻止')
  ok(blockingConflicts(one, { [decisionKey('Character', 'CHAR_009')]: 'keep' }).count === 1,
    'keep（保留旧值）不算明确决策，仍阻止')
  ok(blockingConflicts(one, { [decisionKey('Character', 'CHAR_009')]: 'clear' }).count === 0,
    'E-34：clear 决策算明确决策（不再阻止）')

  head('③ 全部跳过 / 全部更新后 → 可确认')
  const batch = [
    item('Character', 'CHAR_001', 'conflict'),
    item('Character', 'CHAR_002', 'update'),
    item('Scene', 'SC_001', 'clear'),
    item('Shot', 'SH_001', 'create'),
  ]
  ok(blockingConflicts(batch, {}).count === 3, '3 条待处理（create 不算）',
    String(blockingConflicts(batch, {}).count))
  const skipped = decideAll(batch, {}, 'skip')
  ok(blockingConflicts(batch, skipped).count === 0, '全部跳过后可确认',
    `count=${blockingConflicts(batch, skipped).count}`)
  ok(skipped[decisionKey('Shot', 'SH_001')] === undefined, '全部跳过不碰 create 条目')
  const updated = decideAll(batch, {}, 'update')
  ok(updated[decisionKey('Character', 'CHAR_001')] === 'apply' &&
    updated[decisionKey('Character', 'CHAR_002')] === 'apply', '全部更新 → conflict / update 写 apply',
    JSON.stringify(updated))
  ok(updated[decisionKey('Scene', 'SC_001')] === undefined, '全部更新不碰 clear（无更新语义）')
  const updGate = blockingConflicts(batch, updated)
  ok(updGate.count === 1 && updGate.message.includes('还有 1 条冲突'),
    'clear 仍旧未处理 → 仍阻止', `count=${updGate.count}`)
  ok(blockingConflicts(batch, decideAll(batch, updated, 'skip')).count === 0,
    '再点全部跳过 → clear 也进入决策，可确认')
  const base = { [decisionKey('Character', 'CHAR_001')]: 'asNew' }
  const afterBulk = decideAll(batch, base, 'update')
  ok(base[decisionKey('Character', 'CHAR_001')] === 'asNew' &&
    afterBulk[decisionKey('Character', 'CHAR_001')] === 'apply',
    '批量决策返回新表，不改入参', JSON.stringify(base))

  head('④ update / clear 同样受控')
  const upd = [item('Character', 'CHAR_003', 'update')]
  const g4 = blockingConflicts(upd, {})
  ok(g4.count === 1 && g4.message === '还有 1 条冲突未处理，处理后才能导入',
    '未决策的 update → 阻止')
  const clr = [item('SceneOccurrence', 'OCC_001', 'clear')]
  const g5 = blockingConflicts(clr, {})
  ok(g5.count === 1, '未决策的 clear → 阻止', `count=${g5.count}`)
  ok(blockingConflicts([...upd, ...clr, ...one], {}).count === 3,
    '混合 3 条 → 阻止并给出总数', String(blockingConflicts([...upd, ...clr, ...one], {}).count))
  ok(blockingConflicts([], {}).count === 0 && blockingConflicts([], {}).message === null,
    '空批次可确认')

  head('⑤ 结果统计口径')
  const stats = statsOfReport({
    created: 12, updated: 3, skipped: 5, conflicts: 2, errors: 1,
  })
  ok(stats.create === 12 && stats.update === 3 && stats.skip === 5 &&
    stats.conflict === 2 && stats.error === 1, 'report → 创建/更新/跳过/冲突/错误',
    JSON.stringify(stats))
  ok(notImportedCount(stats) === 7, '未导入 = 跳过 5 + 冲突 2', String(notImportedCount(stats)))
  ok(statsLine(stats) === '创建 12 · 更新 3 · 跳过 5 · 冲突未导入 2 · 错误 1',
    '历史行统计文案', statsLine(stats))
  const fromSummary = statsOfSummary({ total: 540, create: 401, update: 0, skip: 0, conflict: 139, error: 0 })
  ok(fromSummary.create === 401 && fromSummary.conflict === 139 && fromSummary.error === 0,
    '批次 summary_json → 五项统计', JSON.stringify(fromSummary))
  ok(notImportedCount(fromSummary) === 139, '139 条冲突都算未导入',
    String(notImportedCount(fromSummary)))
  const empty = statsOfSummary(null)
  ok(empty.create === 0 && empty.conflict === 0 && empty.error === 0,
    '没有摘要时全 0，不抛错', JSON.stringify(empty))
} catch (e) {
  fail++
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e)
}

console.log(`\n通过 ${pass} / 失败 ${fail}`)
if (fail > 0) {
  console.log('失败项：' + fails.join('；'))
  process.exitCode = 1
} else {
  console.log('✅ PASS —— 导入确认门槛：冲突未处理不能确认，统计口径一致')
}
