#!/usr/bin/env node
/**
 * 资料中心「新增 / 编辑 / 删除 + 冲突保护」自检。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON .cache/doc-edit-test.mjs
 *
 * 直接调应用层 API（appApi.docEdit / appApi.docQuery / appApi.doc.list），
 * 不起 Electron、不开窗口。测试工程建在 `.cache/doc-edit-<时间戳>/`，跑完删掉。
 */

import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions, sessionDb } from '../src/main/api/index.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const ROOT = join(APP, '.cache', `doc-edit-${STAMP}`)

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 调 API 抓错误（不抛到外层） */
async function grab(fn) {
  try { await fn(); return null } catch (e) { return e }
}

const detailOf = async (category, id) =>
  appApi.docQuery.detail({ root: ROOT, category, id })
const listOf = async (category) =>
  (await appApi.docQuery.list({ root: ROOT, category })).rows

rmSync(ROOT, { recursive: true, force: true })

try {
  await appApi.project.create({ root: ROOT, name: '资料编辑自检工程' })

  // ---------------------------------------------------------------
  head('① 新建角色 → CHAR_001；必填缺失报错')
  const ch = await appApi.docEdit.create({
    root: ROOT,
    category: 'character',
    fields: { name: '林小满', gender: '女', identity: '记者', aliases: '小满、满满' },
  })
  ok(ch.bizId === 'CHAR_001', '新角色拿到正式 ID', ch.bizId)

  const noName = await grab(() => appApi.docEdit.create({
    root: ROOT, category: 'character', fields: { gender: '男' },
  }))
  ok(noName?.code === 'fieldRequired', '缺 name → fieldRequired', noName?.code)
  ok(/角色名称|name/.test(noName?.message ?? ''), '错误信息说清楚缺哪个字段', noName?.message?.slice(0, 30))

  const chDetail = await detailOf('character', 'CHAR_001')
  ok(chDetail.fields.some((f) => f.key === 'name' && f.value === '林小满'), '详情能读到 name')
  ok(typeof chDetail.updatedAt === 'number' && chDetail.updatedAt > 0, '详情带 updatedAt',
    String(chDetail.updatedAt))

  // ---------------------------------------------------------------
  head('② 新建分集 EP001；新建镜头 → EP001_SH001；引用不存在分集 → refNotFound')
  const ep = await appApi.docEdit.create({
    root: ROOT, category: 'episode', fields: { title: '第 1 集 · 雨夜', summary: '开场' },
  })
  ok(ep.bizId === 'EP001', '新分集 EP001', ep.bizId)

  const shot = await appApi.docEdit.create({
    root: ROOT,
    category: 'shot',
    fields: { episode_biz_id: ep.bizId, shot_size: '中景', duration: '2.5', shot_description: '雨夜门口' },
  })
  ok(shot.bizId === 'EP001_SH001', '镜头 ID = EP001_SH001（按所属集）', shot.bizId)

  const badShot = await grab(() => appApi.docEdit.create({
    root: ROOT,
    category: 'shot',
    fields: { episode_biz_id: 'EP999', shot_size: '近景' },
  }))
  ok(badShot?.code === 'refNotFound', '引用不存在分集 → refNotFound', badShot?.code)
  ok(/EP999/.test(badShot?.message ?? ''), '错误信息点名了那条引用', badShot?.message?.slice(0, 40))
  ok((await listOf('shot')).length === 1, '失败的那次没有落库（镜头仍 1 条）',
    String((await listOf('shot')).length))

  // ---------------------------------------------------------------
  head('③ 编辑角色字段 → 值变化；不传的字段保持')
  await appApi.docEdit.update({
    root: ROOT, category: 'character', bizId: 'CHAR_001',
    fields: { identity: '调查记者' },
  })
  const ch2 = await detailOf('character', 'CHAR_001')
  const valOf = (d, k) => d.fields.find((f) => f.key === k)?.value ?? ''
  ok(valOf(ch2, 'identity') === '调查记者', '改的字段变了', valOf(ch2, 'identity'))
  ok(valOf(ch2, 'gender') === '女', '没传的 gender 保持', valOf(ch2, 'gender'))
  ok(valOf(ch2, 'name') === '林小满', '没传的 name 保持', valOf(ch2, 'name'))
  ok(valOf(ch2, 'aliases') === '小满、满满', '别名（JSON 数组）读到「、」文本', valOf(ch2, 'aliases'))

  // ---------------------------------------------------------------
  head('④ 冲突保护：旧 updatedAt 保存 → editConflict')
  const d1 = await detailOf('character', 'CHAR_001')
  await sleep(6)
  await appApi.docEdit.update({
    root: ROOT, category: 'character', bizId: 'CHAR_001',
    fields: { gender: '女' },
  })
  await sleep(6)
  const conflict = await grab(() => appApi.docEdit.update({
    root: ROOT,
    category: 'character',
    bizId: 'CHAR_001',
    fields: { age: '28' },
    expectedUpdatedAt: d1.updatedAt,
  }))
  ok(conflict?.code === 'editConflict', '旧 updatedAt → editConflict', conflict?.code)
  const cur = conflict?.detail?.current
  const expected = conflict?.detail?.expected
  ok(typeof cur === 'number' && cur !== d1.updatedAt, '错误里带当前值与期望值',
    `current=${cur} expected=${expected}（界面拿到的=${d1.updatedAt}）`)
  const ch3 = await detailOf('character', 'CHAR_001')
  ok(!ch3.fields.some((f) => f.key === 'age'), '冲突时没有写库（age 仍为空）')
  ok(ch3.updatedAt === cur, '库里版本还是被拒那次之前的值', String(ch3.updatedAt))

  // 用新版本号就写得进去
  await appApi.docEdit.update({
    root: ROOT, category: 'character', bizId: 'CHAR_001',
    fields: { age: '28' }, expectedUpdatedAt: ch3.updatedAt,
  })
  const ch4 = await detailOf('character', 'CHAR_001')
  ok(ch4.fields.some((f) => f.key === 'age' && f.value === '28'), '版本号对上就能保存', valOf(ch4, 'age'))

  // ---------------------------------------------------------------
  head('⑤ 删除：被引用 → referenced；没人引用 → 删掉且列表少一条')
  // 造一条「镜头 → 角色」关系当测试夹具：relation_kind 不在可编辑字段里，
  // 界面建不了这一类边（见交付说明「偏离」），这里直接写库，验的是删除时的引用计数。
  const db = sessionDb(ROOT)
  db.prepare(
    `INSERT INTO doc_relationship(biz_id, relation_kind, source_biz_id, target_biz_id, relation_type, created_at)
     VALUES(?,?,?,?,?,?)`,
  ).run('REL_001', 'shot_character', shot.bizId, 'CHAR_001', '出演', Date.now())

  const blocked = await grab(() => appApi.docEdit.remove({
    root: ROOT, category: 'character', bizId: 'CHAR_001',
  }))
  ok(blocked?.code === 'referenced', '被引用的角色 → referenced', blocked?.code)
  ok(Number(blocked?.detail?.total) >= 1, '拒绝时带引用计数',
    JSON.stringify(blocked?.detail?.counts ?? null))
  ok((await listOf('character')).length === 1, '拒绝后角色还在', String((await listOf('character')).length))

  const prop = await appApi.docEdit.create({
    root: ROOT, category: 'prop', fields: { name: '旧怀表', category: '道具' },
  })
  ok(prop.bizId === 'PROP_001', '建一个没人引用的道具', prop.bizId)
  const propsBefore = (await listOf('prop')).length
  const del = await appApi.docEdit.remove({ root: ROOT, category: 'prop', bizId: prop.bizId })
  ok(del.deleted === true, '删除成功', String(del.deleted))
  const propsAfter = (await listOf('prop')).length
  ok(propsAfter === propsBefore - 1, '删除后列表少一条', `${propsBefore} → ${propsAfter}`)

  // ---------------------------------------------------------------
  head('⑥ change_log 有 create / update / delete 记录')
  const ops = db.prepare(`SELECT op, COUNT(*) AS n FROM change_log GROUP BY op`).all()
  const opMap = new Map(ops.map((r) => [r.op, Number(r.n)]))
  ok((opMap.get('doc-create') ?? 0) >= 4, 'doc-create 有记录', String(opMap.get('doc-create') ?? 0))
  ok((opMap.get('doc-update') ?? 0) >= 2, 'doc-update 有记录', String(opMap.get('doc-update') ?? 0))
  ok((opMap.get('doc-delete') ?? 0) >= 1, 'doc-delete 有记录', String(opMap.get('doc-delete') ?? 0))
  const delRow = db
    .prepare(`SELECT entity, before_json, note FROM change_log WHERE op = 'doc-delete' LIMIT 1`)
    .get()
  ok(String(delRow?.entity ?? '') === 'doc_prop', '删除日志记的是 doc_prop', String(delRow?.entity))
  ok(String(delRow?.before_json ?? '').includes('旧怀表'), '删除日志留了删除前的值')
  ok(/图片|视频|历史任务/.test(String(delRow?.note ?? '')), '日志注明图片/视频/任务保留',
    String(delRow?.note ?? ''))
} finally {
  closeAllSessions()
  try { rmSync(ROOT, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  console.log('\n测试工程已删除：' + !existsSync(ROOT))
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) { console.log('失败项：' + fails.join('、')); process.exit(1) }
console.log('✅ PASS —— 资料新增/编辑/删除与冲突保护成立')
