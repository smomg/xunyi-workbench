#!/usr/bin/env node
/**
 * legacy6 —— E14-C 增量规则 / E14-A 关系与 Issue 去重 / Issue 引用边界 / Excel 场次列。
 * 运行：node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON .cache/legacy6-test.mjs
 *
 * ① 已有角色只给 appearance → update，name 沿用旧值（E14-C §5.1 / TC-603·604）
 * ② 新角色缺 name → 仍 error
 * ③ 两条仅 description 不同的关系 → 保留 2 条（TC-518）
 * ④ 两条仅 issue_id 不同的相同 Issue → 去重 1 条（TC-521）
 * ⑤ Issue 有 object_id 无 object_type / object_id 不存在 → error（TC-525·526）
 * ⑥ Excel 模板与导出没有 SceneOccurrences.name 列；导入带 name 的 xlsx 仍可用
 */

import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { appApi, closeAllSessions, sessionDb } from '../src/main/api/index.ts'
import { parseJson } from '../src/main/doc-import/json.ts'

const XLSX = createRequire(new URL('../package.json', import.meta.url))('xlsx')

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)
const q = (db, sql, ...a) => db.prepare(sql).get(...a)
const all = (db, sql, ...a) => db.prepare(sql).all(...a)
const n = (db, t) => Number(q(db, `SELECT COUNT(*) AS n FROM ${t}`).n)

const TS = new Date().toISOString().replace(/[:.]/g, '-')
const ROOT = join(process.cwd(), '.cache', `legacy6-${TS}`)

function writeJson(name, data) {
  const p = join(ROOT, name)
  writeFileSync(p, JSON.stringify(data, null, 2), 'utf8')
  return p
}

const baseDoc = {
  episodes: [{ id: 'TMP_EPISODE_001', episode_number: 1, title: '第一集' }],
  characters: [{ id: 'TMP_CHARACTER_001', name: '林晚', appearance: '高个', gender: '女' }],
}

try {
  head('① 已有角色只给 appearance → update，name 沿用旧值')
  await appApi.project.create({ root: ROOT, name: 'legacy6 回归' })
  const db = sessionDb(ROOT)
  const p1 = await appApi.docImport.preview({ root: ROOT, filePath: writeJson('base.json', baseDoc) })
  ok(p1.summary.create === 2 && p1.summary.error === 0, '基线导入 create=2 error=0',
    JSON.stringify(p1.summary))
  const r1 = await appApi.docImport.commit({ root: ROOT, packageId: p1.packageId })
  ok(r1.created === 2 && r1.errors === 0, '基线提交落库', `created=${r1.created}`)

  const patchDoc = { characters: [{ id: 'TMP_CHARACTER_001', appearance: '瘦削，戴眼镜' }] }
  const p2 = await appApi.docImport.preview({ root: ROOT, filePath: writeJson('patch.json', patchDoc) })
  console.log('    summary = ' + JSON.stringify(p2.summary))
  const patchItem = p2.items.find((i) => i.objectType === 'Character')
  ok(patchItem?.action === 'update', '已有角色只给 appearance → update（不再 error）',
    patchItem?.action ?? '(无)')
  ok(p2.summary.error === 0 && !(patchItem?.issues ?? []).some((s) => s.includes('name')),
    '没有「必须有 name」错误', (patchItem?.issues ?? []).join('；') || '(无 issue)')
  const appDiff = patchItem?.fields.find((f) => f.path === 'appearance')
  ok(appDiff?.before === '高个' && appDiff?.after === '瘦削，戴眼镜', 'diff：appearance 高个 → 瘦削，戴眼镜',
    JSON.stringify(appDiff))
  ok(!(patchItem?.fields ?? []).some((f) => f.path === 'name'), '预览不把 name 当变更')
  await appApi.docImport.commit({
    root: ROOT,
    packageId: p2.packageId,
    choices: [{ objectType: 'Character', objectId: 'TMP_CHARACTER_001', action: 'apply' }],
  })
  const ch1 = q(db, `SELECT name, appearance FROM doc_character WHERE biz_id = 'CHAR_001'`)
  ok(ch1?.name === '林晚', 'name 沿用旧值「林晚」', String(ch1?.name))
  ok(ch1?.appearance === '瘦削，戴眼镜', 'appearance 已更新', String(ch1?.appearance))

  head('② 新角色缺 name → 仍 error')
  const p3 = await appApi.docImport.preview({
    root: ROOT,
    filePath: writeJson('new-no-name.json', {
      characters: [{ id: 'TMP_CHARACTER_002', appearance: '矮' }],
    }),
  })
  const noName = p3.items.find((i) => i.objectType === 'Character')
  ok(noName?.action === 'error' && p3.summary.error === 1, '新角色缺 name → error',
    `${noName?.action} / error=${p3.summary.error}`)
  ok((noName?.issues ?? []).some((s) => s.includes('name')), '错误信息指向缺 name',
    (noName?.issues ?? []).join('；'))
  const r3 = await appApi.docImport.commit({ root: ROOT, packageId: p3.packageId })
  ok(r3.errors === 1 && r3.created === 0, '提交被拦住', `errors=${r3.errors}`)
  ok(n(db, 'doc_character') === 1, '库里没有多出角色', String(n(db, 'doc_character')))

  head('③ 两条仅 description 不同的关系 → 保留 2 条（TC-518）')
  const relDoc = {
    characters: [
      { id: 'TMP_CHARACTER_003', name: '周沉' },
      { id: 'TMP_CHARACTER_004', name: '苏禾' },
    ],
    relationships: [
      {
        id: 'TMP_REL_001',
        relation_kind: 'character_relation',
        source_id: 'TMP_CHARACTER_003',
        target_id: 'TMP_CHARACTER_004',
        relation_type: '对手',
        description: '互相试探',
      },
      {
        id: 'TMP_REL_002',
        relation_kind: 'character_relation',
        source_id: 'TMP_CHARACTER_003',
        target_id: 'TMP_CHARACTER_004',
        relation_type: '对手',
        description: '后来又和解',
      },
    ],
  }
  ok(parseJson(JSON.stringify(relDoc)).relationships.length === 2,
    'parseJson 去重后仍是 2 条', String(parseJson(JSON.stringify(relDoc)).relationships.length))
  const p4 = await appApi.docImport.preview({ root: ROOT, filePath: writeJson('rel.json', relDoc) })
  const relItems = p4.items.filter((i) => i.objectType === 'Relationship')
  ok(relItems.length === 2 && relItems.every((i) => i.action === 'create'),
    '预览保留 2 条关系', relItems.map((i) => `${i.objectId}:${i.action}`).join(' | '))
  const relDesc = relItems.map((i) => i.fields.find((f) => f.path === 'description')?.after)
  ok(relDesc.join('/') === '互相试探/后来又和解', '两条 description 都保留', relDesc.join(' / '))
  console.log('    ※ 表级限制：doc_relationship 的 UNIQUE(relation_kind, source_biz_id, target_biz_id) ' +
    '会挡住仅 description 不同的第二条落库（需改 schema，本次不动）')

  head('④ 两条仅 issue_id 不同的相同 Issue → 去重 1 条（TC-521）')
  const dupIssue = {
    issues: [
      {
        id: 'TMP_ISSUE_001',
        object_type: 'character',
        object_id: 'TMP_CHARACTER_001',
        issue_type: 'missing_field',
        description: '年龄缺失',
        reason: '必填字段为空',
        suggestion: '补 28 岁',
      },
      {
        id: 'TMP_ISSUE_002',
        object_type: 'character',
        object_id: 'TMP_CHARACTER_001',
        issue_type: 'missing_field',
        description: '年龄缺失',
        reason: '必填字段为空',
        suggestion: '补 28 岁',
      },
    ],
  }
  ok(parseJson(JSON.stringify(dupIssue)).issues.length === 1, 'parseJson 去重后 1 条',
    String(parseJson(JSON.stringify(dupIssue)).issues.length))
  const p5 = await appApi.docImport.preview({ root: ROOT, filePath: writeJson('issue-dup.json', dupIssue) })
  const issueItems = p5.items.filter((i) => i.objectType === 'Issue')
  ok(issueItems.length === 1, '预览只有 1 条 Issue', String(issueItems.length))
  const r5 = await appApi.docImport.commit({ root: ROOT, packageId: p5.packageId })
  ok(r5.created === 1, '提交只写 1 条', `created=${r5.created}`)
  ok(n(db, 'doc_issue') === 1, 'doc_issue = 1 条', String(n(db, 'doc_issue')))

  head('⑤ Issue 有 object_id 无 object_type / object_id 不存在 → error（TC-525·526）')
  const badIssues = {
    issues: [
      { id: 'TMP_ISSUE_101', description: '有 ID 缺类型', reason: '测试', object_id: 'CHAR_001' },
      {
        id: 'TMP_ISSUE_102',
        description: '指向不存在',
        reason: '测试',
        object_type: 'character',
        object_id: 'TMP_CHARACTER_404',
      },
    ],
  }
  const p6 = await appApi.docImport.preview({ root: ROOT, filePath: writeJson('issue-bad.json', badIssues) })
  console.log('    summary = ' + JSON.stringify(p6.summary))
  const badItems = p6.items.filter((i) => i.objectType === 'Issue')
  const noType = badItems.find((i) => i.objectId === 'TMP_ISSUE_101')
  const badRef = badItems.find((i) => i.objectId === 'TMP_ISSUE_102')
  ok(noType?.action === 'error', '有 object_id 无 object_type → error', noType?.action ?? '(无)')
  ok((noType?.issues ?? []).some((s) => s.includes('object_type')), '原因指向缺 object_type',
    (noType?.issues ?? []).join('；'))
  ok(badRef?.action === 'error', 'object_id 不存在 → error', badRef?.action ?? '(无)')
  ok((badRef?.issues ?? []).some((s) => s.includes('不存在')), '原因指向引用不存在',
    (badRef?.issues ?? []).join('；'))
  ok(p6.summary.error === 2, '两条都是 error', `error=${p6.summary.error}`)
  const r6 = await appApi.docImport.commit({ root: ROOT, packageId: p6.packageId })
  ok(r6.errors === 2 && n(db, 'doc_issue') === 1, '错误 Issue 没有落库',
    `errors=${r6.errors} / doc_issue=${n(db, 'doc_issue')}`)

  head('⑥ Excel：模板/导出无 SceneOccurrences.name；导入带 name 的 xlsx 仍可用')
  const sheetHeaders = (buf, sheet) => {
    const wb = XLSX.read(buf, { type: 'buffer' })
    const ws = wb.Sheets[sheet]
    const aoa = ws ? XLSX.utils.sheet_to_json(ws, { header: 1 }) : []
    return (aoa[0] ?? []).map((h) => String(h))
  }
  const tplPath = join(ROOT, 'template.xlsx')
  await appApi.docImport.exportExcel({ root: ROOT, mode: 'template', filePath: tplPath })
  const tplHeaders = sheetHeaders(readFileSync(tplPath), 'SceneOccurrences')
  console.log('    模板 SceneOccurrences 表头 = ' + JSON.stringify(tplHeaders))
  ok(tplHeaders.includes('id') && tplHeaders.includes('episode_biz_id'),
    '模板场次表仍是 E14-A 字段', tplHeaders.join(','))
  ok(!tplHeaders.includes('name'), '模板没有 name 列')

  const dataPath = join(ROOT, 'data.xlsx')
  await appApi.docImport.exportExcel({ root: ROOT, mode: 'data', filePath: dataPath })
  const dataHeaders = sheetHeaders(readFileSync(dataPath), 'SceneOccurrences')
  console.log('    导出 SceneOccurrences 表头 = ' + JSON.stringify(dataHeaders))
  ok(!dataHeaders.includes('name'), '导出没有 name 列')

  const xlsxPath = join(ROOT, 'occ-name.xlsx')
  {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['id', 'episode_biz_id', 'scene_number', 'name'],
      ['TMP_OCC_900', 'EP001', 1, '雨夜门口'],
    ]), 'SceneOccurrences')
    XLSX.writeFile(wb, xlsxPath)
  }
  const p7 = await appApi.docImport.preview({ root: ROOT, filePath: xlsxPath })
  const occItem = p7.items.find((i) => i.objectType === 'SceneOccurrence')
  ok(occItem?.action === 'create', '带 name 的 xlsx 场次照常 create', occItem?.action ?? '(无)')
  ok(occItem?.fields.some((f) => f.path === 'name' && f.after === '雨夜门口'),
    '导入识别 name 列', JSON.stringify(occItem?.fields))
  ok(!(p7.issues ?? []).some((i) => i.message.includes('未知')),
    'name 列不再报「未知列」', (p7.issues ?? []).map((i) => i.message).join('；') || '(无)')
  const r7 = await appApi.docImport.commit({ root: ROOT, packageId: p7.packageId })
  ok(r7.created === 1 && r7.errors === 0, '提交场次成功', `created=${r7.created}`)
  const occ = q(db, `SELECT name FROM doc_scene_occurrence WHERE biz_id = 'EP001_OCC001'`)
  ok(occ?.name === '雨夜门口', 'name 落库', String(occ?.name))
} catch (err) {
  fail++
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', err)
} finally {
  closeAllSessions()
  try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* 已删 */ }
}

console.log('\n' + (fail === 0 ? '✅ PASS' : '❌ FAIL') + ` —— 通过 ${pass} / 失败 ${fail}`)
if (fail > 0) console.log('失败项：' + fails.join(' / '))
process.exitCode = fail === 0 ? 0 : 1
