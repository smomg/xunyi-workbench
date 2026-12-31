#!/usr/bin/env node
/**
 * 资料导入内核 v1 自检（Markdown + JSON）。
 * 运行：node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON .cache/doc-import-test.mjs
 *
 * 只用 .cache 下的临时工程；跑完 closeAllSessions + 删除。
 */

import { writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { appApi, closeAllSessions, sessionDb } from '../src/main/api/index.ts'
import { parseJson } from '../src/main/doc-import/json.ts'
import { parseMarkdown } from '../src/main/doc-import/markdown.ts'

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
const ROOT = join(process.cwd(), '.cache', `doc-import-${TS}`)
const ROOT_ERR = join(process.cwd(), '.cache', `doc-import-err-${TS}`)
const roots = [ROOT, ROOT_ERR]

const jsonDoc = {
  project: { id: 'TMP_PROJECT_001', name: '导入测试工程', project_type: '短剧', language: 'zh' },
  episodes: [{ id: 'TMP_EPISODE_001', episode_number: 1, title: '第一集', summary: '天台对峙' }],
  scripts: [{
    id: 'TMP_SCRIPT_001',
    episode_biz_id: 'TMP_EPISODE_001',
    title: '第一集剧本',
    content: '林晚推开天台的门。',
    content_format: 'text',
  }],
  characters: [
    {
      id: 'TMP_CHAR_001',
      name: '林晚',
      aliases: ['小林'],
      gender: '女',
      identity: '侦探',
      relationships: [
        {
          id: 'TMP_REL_002',
          relation_kind: 'character_relation',
          target_id: 'TMP_CHARACTER_002',
          relation_type: '对手',
          description: '互相试探',
        },
      ],
    },
    { id: 'TMP_CHARACTER_002', name: '周沉', gender: '男' },
  ],
  scenes: [{ id: 'TMP_SCENE_001', name: '天台', location_type: '室外', fixed_elements: ['水塔', '铁门'] }],
  props: [{ id: 'TMP_PROP_001', name: '旧钥匙', category: '关键道具' }],
  scene_occurrences: [{
    id: 'TMP_OCC_001',
    episode_biz_id: 'TMP_EPISODE_001',
    scene_biz_id: 'TMP_SCENE_001',
    scene_number: 1,
    time_of_day: '夜',
    interior_exterior: '外',
  }],
  shots: [{
    id: 'TMP_SHOT_001',
    episode_biz_id: 'TMP_EPISODE_001',
    scene_occurrence_biz_id: 'TMP_OCC_001',
    scene_biz_id: 'TMP_SCENE_001',
    shot_number: 1,
    shot_description: '林晚站在天台边，手里攥着旧钥匙。',
    shot_size: '全景',
    duration: 3.5,
    characters: ['TMP_CHAR_001'],
    props: ['TMP_PROP_001'],
  }],
  prompts: [{
    id: 'TMP_PROMPT_001',
    owner_type: 'character',
    owner_id: 'TMP_CHAR_001',
    prompt_type: 'image',
    content: '林晚，女，侦探，冷静。',
  }],
  relationships: [{
    id: 'TMP_REL_001',
    relation_kind: 'character_relation',
    source_id: 'TMP_CHARACTER_001',
    target_id: 'TMP_CHARACTER_002',
    relation_type: '对手',
    description: '互相试探',
  }],
  issues: [{
    id: 'TMP_ISSUE_001',
    object_type: 'character',
    object_id: 'TMP_CHARACTER_001',
    description: '年龄缺失',
    reason: '必填字段为空',
    ai_suggestion: '补 28 岁',
  }],
}

function writeJson(root, name, data) {
  const p = join(root, name)
  writeFileSync(p, JSON.stringify(data, null, 2), 'utf8')
  return p
}

const mdText = `---
id: DOC_TEST_001
operation: incremental
---

# 导入测试文档

## Project
name: 导入测试工程
project_type: 短剧
language: zh

## Episodes
### TMP_EPISODE_001
episode_number: 1
title: 第一集
summary: 天台对峙

## Scripts
### TMP_SCRIPT_001
episode_biz_id: TMP_EPISODE_001
title: 第一集剧本
content: 林晚推开天台的门。
content_format: text

## Characters
### TMP_CHARACTER_001
name: 林晚
aliases: 小林
gender: 女
identity: 侦探

### TMP_CHARACTER_002
name: 周沉
gender: 男

## Scenes
### TMP_SCENE_001
name: 天台
location_type: 室外
fixed_elements: 水塔, 铁门

## Props
### TMP_PROP_001
name: 旧钥匙
category: 关键道具

## SceneOccurrences
### TMP_SCENEOCCURRENCE_001
episode_biz_id: TMP_EPISODE_001
scene_biz_id: TMP_SCENE_001
scene_number: 1
time_of_day: 夜
interior_exterior: 外

## Shots
### TMP_SHOT_001
episode_biz_id: TMP_EPISODE_001
scene_occurrence_biz_id: TMP_SCENEOCCURRENCE_001
scene_biz_id: TMP_SCENE_001
shot_number: 1
shot_description: 林晚站在天台边，手里攥着旧钥匙。
shot_size: 全景
duration: 3.5
characters: TMP_CHARACTER_001
props: TMP_PROP_001

## Prompts
### TMP_PROMPT_001
owner_type: character
owner_biz_id: TMP_CHARACTER_001
prompt_type: image
content: 林晚，女，侦探，冷静。

## Relationships
### TMP_REL_001
relation_kind: character_relation
source_biz_id: TMP_CHARACTER_001
target_biz_id: TMP_CHARACTER_002
relation_type: 对手
description: 互相试探

## Issues
### TMP_ISSUE_001
object_type: character
object_biz_id: TMP_CHARACTER_001
description: 年龄缺失
reason: 必填字段为空
ai_suggestion: 补 28 岁
`

function countsOf(doc) {
  return {
    project: doc.project ? 1 : 0,
    episodes: doc.episodes.length,
    scripts: doc.scripts.length,
    characters: doc.characters.length,
    scenes: doc.scenes.length,
    props: doc.props.length,
    occurrences: doc.sceneOccurrences.length,
    shots: doc.shots.length,
    prompts: doc.prompts.length,
    relationships: doc.relationships.length,
    issues: doc.issues.length,
  }
}

function findObj(doc, type, id) {
  if (type === 'Project') return doc.project
  const map = {
    Episode: doc.episodes, Script: doc.scripts, Character: doc.characters,
    Scene: doc.scenes, Prop: doc.props, SceneOccurrence: doc.sceneOccurrences,
    Shot: doc.shots, Prompt: doc.prompts, Relationship: doc.relationships, Issue: doc.issues,
  }
  return (map[type] ?? []).find((o) => o.id === id)
}

const DATA_TABLES = [
  'doc_project_info', 'doc_episode', 'doc_script', 'doc_scene', 'doc_scene_occurrence',
  'doc_character', 'doc_prop', 'doc_shot', 'doc_prompt', 'doc_relationship', 'doc_issue',
]

try {
  head('① 建工程 + JSON 预览')
  await appApi.project.create({ root: ROOT, name: '资料导入自检' })
  const dbRoot = sessionDb(ROOT)
  const tsPragma = q(dbRoot, 'PRAGMA temp_store')
  ok(Number(tsPragma.temp_store) === 2, 'openDb 设置 PRAGMA temp_store = MEMORY',
    `temp_store=${tsPragma.temp_store}`)
  const jsonPath = writeJson(ROOT, 'fixture.json', jsonDoc)
  const p1 = await appApi.docImport.preview({ root: ROOT, filePath: jsonPath })
  console.log('    summary = ' + JSON.stringify(p1.summary))
  ok(p1.summary.total === 14, 'items 总数 = 14', String(p1.summary.total))
  ok(p1.summary.create === 14 && p1.summary.error === 0, '全部 create 且无 error',
    `create=${p1.summary.create} error=${p1.summary.error}`)
  ok(p1.items.every((i) => i.action === 'create'), '每条 preview action 都是 create')
  ok(p1.packageId > 0, 'packageId 已生成', String(p1.packageId))
  ok((await appApi.docImport.packages({ root: ROOT })).length === 1, 'packages 能列出预览记录')

  head('② 提交 → 落 doc_* 表 + 正式 ID')
  const r1 = await appApi.docImport.commit({ root: ROOT, packageId: p1.packageId })
  console.log('    report = ' + JSON.stringify({
    created: r1.created, updated: r1.updated, skipped: r1.skipped,
    conflicts: r1.conflicts, errors: r1.errors, issues: r1.issues,
  }))
  ok(r1.created === 14 && r1.errors === 0, '提交 created=14 errors=0', `created=${r1.created}`)
  const expectCounts = {
    doc_project_info: 1, doc_episode: 1, doc_script: 1, doc_scene: 1, doc_scene_occurrence: 1,
    doc_character: 2, doc_prop: 1, doc_shot: 1, doc_prompt: 1, doc_relationship: 3, doc_issue: 1,
  }
  let countsOk = true
  for (const [t, want] of Object.entries(expectCounts)) {
    const got = n(dbRoot, t)
    if (got !== want) { countsOk = false; console.log(`    ${t}: 期望 ${want}，实际 ${got}`) }
  }
  ok(countsOk, 'doc_* 表行数全部正确', '11 张表')

  const shot = q(dbRoot, `SELECT * FROM doc_shot`)
  ok(shot.biz_id === 'EP001_SH001', 'Shot 正式 ID = EP001_SH001', String(shot.biz_id))
  ok(shot.episode_biz_id === 'EP001', 'shot.episode_biz_id → EP001', String(shot.episode_biz_id))
  ok(shot.scene_occurrence_biz_id === 'EP001_OCC001',
    'shot.scene_occurrence_biz_id → EP001_OCC001', String(shot.scene_occurrence_biz_id))
  const prompt = q(dbRoot, `SELECT * FROM doc_prompt`)
  ok(prompt.owner_biz_id === 'CHAR_001', 'prompt.owner_biz_id → CHAR_001', String(prompt.owner_biz_id))
  const issue = q(dbRoot, `SELECT * FROM doc_issue`)
  ok(issue.object_biz_id === 'CHAR_001' && issue.status === 'pending',
    'issue.object_biz_id → CHAR_001 / status=pending', `${issue.object_biz_id}/${issue.status}`)
  const rels = all(dbRoot, `SELECT * FROM doc_relationship ORDER BY biz_id`)
  const relDesc = rels.map((r) => `${r.biz_id}:${r.relation_kind}:${r.source_biz_id}->${r.target_biz_id}`)
  console.log('    rels = ' + relDesc.join(' | '))
  ok(rels.length === 3, '关系 3 条（1 显式 + 2 由 shot 数组生成）', String(rels.length))
  ok(rels.some((r) => r.relation_kind === 'character_relation' &&
    r.source_biz_id === 'CHAR_001' && r.target_biz_id === 'CHAR_002'),
    '显式角色关系引用已换正式 ID')
  ok(rels.some((r) => r.relation_kind === 'shot_character' &&
    r.source_biz_id === 'EP001_SH001' && r.target_biz_id === 'CHAR_001'),
    'shot_character 关系已落库')
  ok(rels.some((r) => r.relation_kind === 'shot_prop' &&
    r.source_biz_id === 'EP001_SH001' && r.target_biz_id === 'PROP_001'),
    'shot_prop 关系已落库')

  let residual = 0
  for (const t of DATA_TABLES) {
    const rows = all(dbRoot, `SELECT * FROM ${t}`)
    if (JSON.stringify(rows).includes('TMP_')) residual++
  }
  ok(residual === 0, '正式表里临时 ID 零残留', String(residual))
  ok(n(dbRoot, 'doc_id_index') > 0, 'doc_id_index 登记了正式 ID 与别名', String(n(dbRoot, 'doc_id_index')))
  const pkg = q(dbRoot, `SELECT status FROM doc_import_package WHERE id = ?`, p1.packageId)
  ok(pkg.status === 'confirmed', '导入包状态 = confirmed', String(pkg.status))
  const pkgSummary = JSON.parse(q(dbRoot,
    `SELECT summary_json FROM doc_import_package WHERE id = ?`, p1.packageId).summary_json)
  ok(pkgSummary.create === 14 && pkgSummary.error === 0 && Array.isArray(pkgSummary.files),
    '提交后 summary_json 写入实际结果并保留 files',
    JSON.stringify({ create: pkgSummary.create, error: pkgSummary.error, files: pkgSummary.files?.length }))
  const logs = Number(q(dbRoot,
    `SELECT COUNT(*) AS n FROM change_log WHERE op LIKE 'doc-import-%'`).n)
  ok(logs >= 14, 'change_log 记录了导入操作', String(logs))

  head('③ 再预览同一文件 → 全部 skip')
  const p2 = await appApi.docImport.preview({ root: ROOT, filePath: jsonPath })
  console.log('    summary = ' + JSON.stringify(p2.summary))
  const nonSkip = p2.items.filter((i) => i.action !== 'skip')
  if (nonSkip.length) {
    console.log('    非 skip：' + nonSkip.map((i) =>
      `${i.objectType}(${i.objectId})=${i.action}[${i.fields.map((f) => f.path).join(',')}]`).join(' | '))
  }
  ok(p2.summary.skip === 14 && p2.summary.create === 0 && p2.summary.update === 0,
    '14 条全部 skip（无变化不重复创建）', `skip=${p2.summary.skip}`)

  head('④ 改一个字段 → 只有该对象 update')
  const modified = JSON.parse(JSON.stringify(jsonDoc))
  modified.characters[0].identity = '记者'
  const modPath = writeJson(ROOT, 'fixture-modified.json', modified)
  const p3 = await appApi.docImport.preview({ root: ROOT, filePath: modPath })
  console.log('    summary = ' + JSON.stringify(p3.summary))
  ok(p3.summary.update === 1 && p3.summary.skip === 13, 'update=1 / skip=13',
    `update=${p3.summary.update} skip=${p3.summary.skip}`)
  const charItem = p3.items.find((i) => i.objectType === 'Character' &&
    i.objectId === 'TMP_CHARACTER_001')
  ok(charItem?.action === 'update', '林晚这条是 update', charItem?.action ?? '(未找到)')
  const idChange = charItem?.fields.find((f) => f.path === 'identity')
  ok(idChange?.before === '侦探' && idChange?.after === '记者',
    'diff 正确：identity 侦探 → 记者', JSON.stringify(idChange))
  ok(q(dbRoot, `SELECT identity FROM doc_character WHERE biz_id = 'CHAR_001'`).identity === '侦探',
    '预览不改正式资料（库里仍是侦探）')

  head('⑤ Markdown 同数据 → 解析结果与 JSON 一致')
  const jsonDocParsed = parseJson(JSON.stringify(jsonDoc))
  const mdDocParsed = parseMarkdown(mdText)
  const cj = countsOf(jsonDocParsed)
  const cm = countsOf(mdDocParsed)
  console.log('    JSON = ' + JSON.stringify(cj))
  console.log('    MD   = ' + JSON.stringify(cm))
  ok(JSON.stringify(cj) === JSON.stringify(cm), '对象数与 JSON 完全一致')
  const jsonShot = findObj(jsonDocParsed, 'Shot', 'TMP_SHOT_001')
  const mdShot = findObj(mdDocParsed, 'Shot', 'TMP_SHOT_001')
  ok(JSON.stringify(jsonShot?.fields) === JSON.stringify(mdShot?.fields),
    'Shot 字段/引用与 JSON 一致', String(mdShot?.fields?.episode_biz_id))
  const jsonPrompt = findObj(jsonDocParsed, 'Prompt', 'TMP_PROMPT_001')
  const mdPrompt = findObj(mdDocParsed, 'Prompt', 'TMP_PROMPT_001')
  ok(mdPrompt?.fields.owner_biz_id === jsonPrompt?.fields.owner_biz_id,
    'Prompt owner 引用一致', String(mdPrompt?.fields.owner_biz_id))
  ok(mdDocParsed.meta.documentId === 'DOC_TEST_001' && mdDocParsed.meta.operation === 'incremental',
    'YAML Front Matter 的 id / operation 生效')

  const mdPath = join(ROOT, 'fixture.md')
  writeFileSync(mdPath, mdText, 'utf8')
  const p4 = await appApi.docImport.preview({ root: ROOT, filePath: mdPath })
  console.log('    MD preview = ' + JSON.stringify(p4.summary))
  ok(p4.summary.skip === 14 && p4.summary.create === 0 && p4.summary.update === 0,
    'Markdown 同一份数据预览全部 skip', `skip=${p4.summary.skip}`)

  head('⑥ 错误样例：shot 引用不存在的 character')
  await appApi.project.create({ root: ROOT_ERR, name: '导入错误样例' })
  const dbErr = sessionDb(ROOT_ERR)
  const errPath = writeJson(ROOT_ERR, 'bad.json', {
    episodes: [{ id: 'TMP_EPISODE_001', episode_number: 1 }],
    shots: [{
      id: 'TMP_SHOT_001',
      episode_biz_id: 'TMP_EPISODE_001',
      shot_number: 1,
      characters: ['TMP_CHARACTER_404'],
    }],
  })
  const p5 = await appApi.docImport.preview({ root: ROOT_ERR, filePath: errPath })
  console.log('    summary = ' + JSON.stringify(p5.summary))
  const relErr = p5.items.find((i) => i.objectType === 'Relationship' && i.action === 'error')
  ok(p5.summary.error === 1, '关系 1 条 error', JSON.stringify(p5.summary))
  ok(!!relErr && relErr.issues.some((s) => s.includes('不存在')),
    'error 原因指向不存在的引用', relErr?.issues?.join('；') ?? '(无)')
  ok(p5.items.some((i) => i.objectType === 'Shot' && i.action === 'create'),
    'shot 本身仍可 create')
  const r2 = await appApi.docImport.commit({ root: ROOT_ERR, packageId: p5.packageId })
  ok(r2.created === 2 && r2.errors === 1, '提交：shot 与 episode 写入、关系报错',
    `created=${r2.created} errors=${r2.errors}`)
  const errSummary = JSON.parse(q(dbErr,
    `SELECT summary_json FROM doc_import_package WHERE id = ?`, p5.packageId).summary_json)
  ok(errSummary.total === 3 && errSummary.create === 2 && errSummary.error === 1,
    '部分失败提交后 summary_json 写回实际计数',
    JSON.stringify({ total: errSummary.total, create: errSummary.create, error: errSummary.error }))
  ok(n(dbErr, 'doc_shot') === 1, 'shot 确实落库', String(n(dbErr, 'doc_shot')))
  ok(n(dbErr, 'doc_relationship') === 0, '错误关系没有落库', String(n(dbErr, 'doc_relationship')))

  head('⑦ 导入模式（E-20）：full 落库 / 默认 incremental / 非法报错')
  const charBeforeFull = n(dbRoot, 'doc_character')

  // full：YAML operation 写入 doc_import_package.import_mode；提交后按 full 读取
  const mdFull = `---
id: DOC_FULL_001
operation: full
---

# 全量导入

## Characters
### TMP_CHAR_FULL
name: 全量角色
`
  const fullPath = join(ROOT, 'full.md')
  writeFileSync(fullPath, mdFull, 'utf8')
  const pFull = await appApi.docImport.preview({ root: ROOT, filePath: fullPath })
  ok(pFull.importMode === 'full', 'preview 返回 importMode = full', pFull.importMode)
  const pkgFull = q(dbRoot,
    `SELECT import_mode FROM doc_import_package WHERE id = ?`, pFull.packageId)
  ok(pkgFull.import_mode === 'full', 'full 写入 doc_import_package.import_mode',
    String(pkgFull.import_mode))
  const rFull = await appApi.docImport.commit({ root: ROOT, packageId: pFull.packageId })
  ok(rFull.created === 1 && rFull.errors === 0, 'full 包可提交', `created=${rFull.created}`)
  ok(n(dbRoot, 'doc_character') === charBeforeFull + 1,
    'full 不静默删除未出现在包里的对象', `${charBeforeFull} → ${n(dbRoot, 'doc_character')}`)
  const fullConfirm = q(dbRoot,
    `SELECT after_json FROM change_log WHERE op = 'doc-import-confirm' ORDER BY id DESC LIMIT 1`)
  ok(JSON.parse(fullConfirm.after_json).importMode === 'full',
    'commit 确认日志带 import_mode = full')

  // 未声明 operation：默认 incremental
  const mdDefault = `# 默认增量

## Characters
### TMP_CHAR_DEFAULT
name: 默认模式角色
`
  const defaultPath = join(ROOT, 'default-mode.md')
  writeFileSync(defaultPath, mdDefault, 'utf8')
  const pDefault = await appApi.docImport.preview({ root: ROOT, filePath: defaultPath })
  ok(pDefault.importMode === 'incremental', '无声明默认 incremental', pDefault.importMode)
  const pkgDefault = q(dbRoot,
    `SELECT import_mode FROM doc_import_package WHERE id = ?`, pDefault.packageId)
  ok(pkgDefault.import_mode === 'incremental', '默认值也落库',
    String(pkgDefault.import_mode))

  // 非法 operation：preview 直接报错，不猜、不写包
  const mdBad = `---
id: DOC_BAD_001
operation: wipe
---

# 非法模式

## Characters
### TMP_CHAR_BAD
name: 非法模式角色
`
  const badPath = join(ROOT, 'bad-mode.md')
  writeFileSync(badPath, mdBad, 'utf8')
  const packagesBeforeBad = n(dbRoot, 'doc_import_package')
  let badErr = null
  try {
    await appApi.docImport.preview({ root: ROOT, filePath: badPath })
  } catch (e) {
    badErr = e
  }
  ok(badErr !== null && /operation 非法/.test(String(badErr?.message ?? '')),
    '非法 operation → preview 报错，不回退默认', String(badErr?.message ?? '(没有报错)'))
  ok(n(dbRoot, 'doc_import_package') === packagesBeforeBad,
    '非法 operation 不写导入包')
} catch (err) {
  fail++
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', err)
} finally {
  closeAllSessions()
  for (const r of roots) {
    try { rmSync(r, { recursive: true, force: true }) } catch { /* 已删 */ }
  }
}

console.log('\n' + (fail === 0 ? '✅ PASS' : '❌ FAIL') + ` —— 通过 ${pass} / 失败 ${fail}`)
if (fail > 0) console.log('失败项：' + fails.join(' / '))
process.exitCode = fail === 0 ? 0 : 1
