#!/usr/bin/env node
/**
 * E-34 自检：交换格式 `operation: clear`。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/e34-clear-operation-test.mjs
 *
 * 断言：
 *   · YAML Front Matter 的 operation: clear 被识别，预览返回 operation=clear；
 *   · 预览只列目标，commit 不传选择默认 keep（不清）；
 *   · commit 只有显式 clear / apply 才逻辑删除，且只删指定范围；
 *   · 空范围 / 未知类型 / 不存在的 ID / 清空后无存活资料 → 预览报错；
 *   · 批次记录 operation=clear + clear_scope_json，change_log 有 doc-import-clear。
 */

import { writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { appApi, closeAllSessions, sessionDb } from '../src/main/api/index.ts'

let pass = 0
const fails = []
function ok(cond, name, detail = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? '　' + detail : ''}`) }
  else { fails.push(name); console.log(`  ❌ ${name}${detail ? '　' + detail : ''}`) }
}
function head(t) { console.log(`\n${t}`) }

const TS = new Date().toISOString().replace(/[:.]/g, '-')
const ROOT = join(process.cwd(), '.cache', `e34-${TS}`)
const roots = [ROOT]

async function catches(fn) {
  try { await fn(); return null } catch (e) { return e }
}

function writeClear(name, extra) {
  const path = join(ROOT, name)
  writeFileSync(path, [
    '---',
    'operation: clear',
    ...extra,
    '---',
    '',
    '# 清空指令',
    '',
  ].join('\n'), 'utf8')
  return path
}

try {
  await appApi.project.create({ root: ROOT, name: 'E34 清空测试' })
  const db = sessionDb(ROOT)
  const now = Date.now()
  const insertChar = db.prepare(
    `INSERT INTO doc_character(biz_id, name, created_at, updated_at)
     VALUES(?,?,?,?)`,
  )
  insertChar.run('CHAR_001', '林晚', now, now)
  insertChar.run('CHAR_002', '周沉', now, now)
  db.prepare(
    `INSERT INTO doc_prop(biz_id, name, created_at, updated_at) VALUES(?,?,?,?)`,
  ).run('PROP_001', '旧钥匙', now, now)
  for (const [type, id] of [['Character', 'CHAR_001'], ['Character', 'CHAR_002'], ['Prop', 'PROP_001']]) {
    db.prepare(
      `INSERT INTO doc_id_index(object_type, biz_id, object_name, status)
       VALUES(?,?,?, 'active')
       ON CONFLICT(object_type, biz_id) DO UPDATE SET object_name = excluded.object_name`,
    ).run(type, id, id)
  }
  const alive = (type, id) => db
    .prepare(`SELECT deleted_at FROM ${type === 'Character' ? 'doc_character' : 'doc_prop'} WHERE biz_id = ?`)
    .get(id)
  const pkgRow = (packageId) => db
    .prepare(`SELECT operation, clear_scope_json, status FROM doc_import_package WHERE id = ?`)
    .get(packageId)
  const changeRows = (op) => Number(db
    .prepare(`SELECT COUNT(*) AS n FROM change_log WHERE op = ?`)
    .get(op)?.n ?? 0)

  // ------------------------------------------------------------
  head('① 预览：类型 + ID 限定；只列 1 条 clear')
  const onePath = writeClear('clear-one.md', ['clear_types: Character', 'clear_ids: CHAR_001'])
  const p1 = await appApi.docImport.preview({ root: ROOT, filePath: onePath })
  ok(p1.operation === 'clear', 'preview.operation = clear', p1.operation)
  ok(p1.summary.clear === 1 && p1.items.length === 1, '只命中 1 条目标', JSON.stringify(p1.summary))
  ok(p1.items[0].objectType === 'Character' && p1.items[0].objectId === 'CHAR_001'
    && p1.items[0].action === 'clear', '条目 = Character CHAR_001 / clear', JSON.stringify(p1.items[0]))
  const pkg1 = pkgRow(p1.packageId)
  ok(pkg1.operation === 'clear' && pkg1.status === 'previewed', '批次 operation=clear / previewed', JSON.stringify(pkg1))
  ok(String(pkg1.clear_scope_json ?? '').includes('CHAR_001')
    && String(pkg1.clear_scope_json ?? '').includes('Character'), 'clear_scope_json 落库（类型 + ID）', String(pkg1.clear_scope_json))

  // ------------------------------------------------------------
  head('② 不确认 = 不清：commit 无 choices 全部 keep')
  const r1 = await appApi.docImport.commit({ root: ROOT, packageId: p1.packageId })
  ok(r1.updated === 0 && r1.skipped === 1, 'updated=0 / skipped=1', JSON.stringify(r1))
  ok(alive('Character', 'CHAR_001').deleted_at === null, 'CHAR_001 仍存活')

  // ------------------------------------------------------------
  head('③ 显式 clear 才逻辑删除，且只删指定范围')
  const p2 = await appApi.docImport.preview({ root: ROOT, filePath: onePath })
  const r2 = await appApi.docImport.commit({
    root: ROOT,
    packageId: p2.packageId,
    choices: [{ objectType: 'Character', objectId: 'CHAR_001', action: 'clear' }],
  })
  ok(r2.updated === 1 && r2.errors === 0, '清空 1 条、无错误', JSON.stringify(r2))
  ok(Number(alive('Character', 'CHAR_001').deleted_at) > 0, 'CHAR_001 deleted_at 已写（逻辑删除）')
  ok(alive('Character', 'CHAR_002').deleted_at === null, '范围外的 CHAR_002 不受影响')
  ok(alive('Prop', 'PROP_001').deleted_at === null, '其他类型的 PROP_001 不受影响')
  ok(changeRows('doc-import-clear') >= 1, 'change_log 记录 doc-import-clear', String(changeRows('doc-import-clear')))
  ok(pkgRow(p2.packageId).status === 'confirmed', '提交后批次 confirmed')

  // ------------------------------------------------------------
  head('④ 清空一个类型的全部存活资料（apply 也算显式确认）')
  const allPath = writeClear('clear-all.md', ['clear_types: Character'])
  const p3 = await appApi.docImport.preview({ root: ROOT, filePath: allPath })
  ok(p3.summary.clear === 1 && p3.items[0].objectId === 'CHAR_002', '只剩 CHAR_002 一条目标', JSON.stringify(p3.summary))
  const r3 = await appApi.docImport.commit({
    root: ROOT,
    packageId: p3.packageId,
    choices: [{ objectType: 'Character', objectId: 'CHAR_002', action: 'apply' }],
  })
  ok(r3.updated === 1 && Number(alive('Character', 'CHAR_002').deleted_at) > 0, 'CHAR_002 已清空')

  // ------------------------------------------------------------
  head('⑤ 非法 / 空范围必须报错')
  const noRange = writeClear('clear-empty.md', [])
  const e1 = await catches(() => appApi.docImport.preview({ root: ROOT, filePath: noRange }))
  ok(e1 !== null && /清空范围|空范围/.test(String(e1?.message ?? '')), '无 clear_types/ids → 报错', String(e1?.message ?? '(没有报错)'))

  const badType = writeClear('clear-bad-type.md', ['clear_types: Dragon'])
  const e2 = await catches(() => appApi.docImport.preview({ root: ROOT, filePath: badType }))
  ok(e2 !== null && /未知资料类型/.test(String(e2?.message ?? '')), '未知类型 → 报错', String(e2?.message ?? '(没有报错)'))

  const badId = writeClear('clear-bad-id.md', ['clear_types: Prop', 'clear_ids: PROP_999'])
  const e3 = await catches(() => appApi.docImport.preview({ root: ROOT, filePath: badId }))
  ok(e3 !== null && /不存在或已删除/.test(String(e3?.message ?? '')), '不存在的 ID → 报错', String(e3?.message ?? '(没有报错)'))

  // 角色已经全被清空：再声明 Character 范围 = 空范围
  const emptyAfter = writeClear('clear-after.md', ['clear_types: Character'])
  const e4 = await catches(() => appApi.docImport.preview({ root: ROOT, filePath: emptyAfter }))
  ok(e4 !== null && /没有匹配到任何存活资料/.test(String(e4?.message ?? '')), '目标为空 → 报错', String(e4?.message ?? '(没有报错)'))

  // ------------------------------------------------------------
  head('⑥ clear 只看 Front Matter：正文对象被忽略并告警')
  const withBody = join(ROOT, 'clear-body.md')
  writeFileSync(withBody, [
    '---',
    'operation: clear',
    'clear_types: Prop',
    '---',
    '',
    '## Characters',
    '### TMP_CHARACTER_X',
    'name: 不应导入',
    '',
  ].join('\n'), 'utf8')
  const p4 = await appApi.docImport.preview({ root: ROOT, filePath: withBody })
  ok(p4.summary.clear === 1 && p4.byType.Character === undefined, '正文对象未进入预览', JSON.stringify(p4.byType))
  ok(p4.issues.some((i) => /正文中的 1 条对象已忽略/.test(i.message)), '明确告警正文对象被忽略',
    p4.issues.map((i) => i.message).join(' | '))
} catch (err) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', err)
} finally {
  closeAllSessions()
  for (const r of roots) {
    try { rmSync(r, { recursive: true, force: true }) } catch { /* 已删 */ }
  }
}

console.log('\n' + (fails.length === 0 ? '✅ PASS' : '❌ FAIL') + ` —— 通过 ${pass} / 失败 ${fails.length}`)
if (fails.length > 0) {
  for (const f of fails) console.log('  - ' + f)
  process.exit(1)
}
