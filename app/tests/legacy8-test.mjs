#!/usr/bin/env node
/**
 * legacy8 —— E14-E 实测失败项 1–14 的回归测试。
 * 运行：node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON .cache/legacy8-test.mjs
 *
 * ①  解析 warning（未知字段 / 类型错误）进入 preview.issues，带文件/对象/字段
 * ②  E14-D 关系章节：JSON character_relations / shot_characters / shot_props + Markdown 三个章节
 * ③  Markdown Project 的 `### TMP_PROJECT_001` 覆盖占位 PROJECT_001
 * ④  Markdown aliases 文本解析为数组（["小晚"] / []）
 * ⑤  Markdown 任意长度围栏 + 未闭合围栏报结构错误
 * ⑥  Excel 长文本导出前拒绝并提示（不静默截断）
 * ⑦  Relationships 导出含 id，导出→再导入不撞唯一约束
 * ⑧  可选关联 scene_biz_id 无效 → warning，不阻断对象
 * ⑨  多文件同 ID 合并字段，不报 duplicate-id
 * ⑩  冲突预览：内部同 ID 不同内容 → conflict + 差异原因；库内差异 → update + 原因
 * ⑪  事务：shot 与其关系同一事务单元，关系写失败 shot 一起回滚
 * ⑫  E14-D 字段映射：visual_prompt / age_description / visual_description /
 *     visual_features / duration_seconds / sequence / Shot.description
 * ⑬  doc_relationship 唯一键含 description：只差描述的两条关系都能落库
 * ⑭  同 ID 同内容重复 → 去重（不再 duplicate-id error）
 */

import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { appApi, closeAllSessions, sessionDb } from '../src/main/api/index.ts'
import { parseJson } from '../src/main/doc-import/json.ts'
import { parseMarkdown } from '../src/main/doc-import/markdown.ts'
import { MIGRATIONS, TARGET_VERSION, migrate } from '../src/main/db/migrations.ts'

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
const BASE = join(process.cwd(), '.cache')
const ROOT = join(BASE, `legacy8-${TS}`)
const ROOT_REL = join(BASE, `legacy8-rel-${TS}`)
const ROOT_MERGE = join(BASE, `legacy8-merge-${TS}`)
const ROOT_TX = join(BASE, `legacy8-tx-${TS}`)
const ROOT_XLSX = join(BASE, `legacy8-xlsx-${TS}`)
const ROOT_LONG = join(BASE, `legacy8-long-${TS}`)
const roots = [ROOT, ROOT_REL, ROOT_MERGE, ROOT_TX, ROOT_XLSX, ROOT_LONG]

function writeFile(root, name, content) {
  const p = join(root, name)
  writeFileSync(p, content, 'utf8')
  return p
}
const writeJson = (root, name, data) => writeFile(root, name, JSON.stringify(data, null, 2))

/** 一份最小可用的 E14-D 风格资料（JSON） */
function e14dDoc() {
  return {
    project: { id: 'TMP_PROJECT_001', name: '雨夜来信', project_type: '短剧' },
    episodes: [{ id: 'TMP_EP_001', episode_number: 1, title: '雨夜来信' }],
    scripts: [{
      id: 'TMP_SCRIPT_001',
      episode_id: 'TMP_EP_001',
      title: '第一集剧本',
      content: '场景一：林晚家客厅。\n林晚推门进入客厅。',
    }],
    characters: [
      {
        id: 'TMP_CHAR_001',
        name: '林晚',
        aliases: ['小晚'],
        gender: '女',
        age_description: '二十多岁',
        appearance: '黑色长发，面容清秀。',
        clothing: '浅色衬衫和深色长裤。',
        visual_prompt: '年轻中国女性，黑色长发，写实电影风格。',
      },
      {
        id: 'TMP_CHAR_002',
        name: '林母',
        aliases: [],
        gender: '女',
        age_description: '五十岁左右',
        visual_prompt: '中年中国女性，温和神态，写实电影风格。',
      },
    ],
    scenes: [{
      id: 'TMP_SCENE_001',
      name: '林晚家客厅',
      location_type: '住宅',
      interior_exterior: '室内',
      visual_description: '普通城市住宅客厅，夜晚。',
      visual_prompt: '写实电影风格的城市住宅客厅。',
    }],
    props: [{
      id: 'TMP_PROP_001',
      name: '旧信封',
      category: '纸质物品',
      description: '一只母亲留下的旧信封。',
      visual_features: '浅黄色信封，边缘略有磨损。',
      visual_prompt: '浅黄色旧信封，写实近景。',
    }],
    scene_occurrences: [{
      id: 'TMP_SO_001',
      episode_id: 'TMP_EP_001',
      scene_id: 'TMP_SCENE_001',
      name: '雨夜回家',
      sequence: 1,
      time_description: '夜晚',
      description: '林晚回到客厅，发现旧信封。',
    }],
    shots: [{
      id: 'TMP_SHOT_001',
      episode_id: 'TMP_EP_001',
      scene_occurrence_id: 'TMP_SO_001',
      shot_number: 1,
      title: '发现信封',
      description: '林晚走进客厅，注意到桌面上的旧信封。',
      shot_size: '中景',
      camera_angle: '平视',
      camera_movement: '缓慢推进',
      duration_seconds: 5,
      action: '林晚走到桌边，低头看向旧信封。',
    }],
    prompts: [{
      id: 'TMP_PROMPT_001',
      owner_type: 'character',
      owner_id: 'TMP_CHAR_001',
      prompt_type: 'image',
      content: '年轻中国女性，黑色长发，写实电影风格。',
    }],
    character_relations: [{
      source_character_id: 'TMP_CHAR_001',
      target_character_id: 'TMP_CHAR_002',
      relation_type: '母女',
      description: '林晚是林母的女儿。',
    }],
    shot_characters: [
      { shot_id: 'TMP_SHOT_001', character_id: 'TMP_CHAR_001' },
    ],
    shot_props: [
      { shot_id: 'TMP_SHOT_001', prop_id: 'TMP_PROP_001' },
    ],
    issues: [{
      description: '母亲旧居的地理位置未确定。',
      reason: '原始资料没有提供。',
      object_type: 'scene',
      object_id: 'TMP_SCENE_001',
      field: 'visual_description',
    }],
  }
}

const e14dMd = `---
operation: incremental
---

# 雨夜来信

## Project
project_name: 雨夜来信
project_type: 短剧

### TMP_PROJECT_001
description: 一个关于母女关系与旧信件的短剧故事。

## Episodes
### TMP_EP_001
episode_number: 1
title: 雨夜来信

## Scripts
### TMP_SCRIPT_001
episode_id: TMP_EP_001
title: 第一集剧本
content:
\`\`\`\`
场景一：林晚家客厅。
内部有 \`\`\` 围栏也不截断。
\`\`\`\`

## Characters
### TMP_CHAR_001
name: 林晚
aliases: ["小晚"]
gender: 女
age_description: 二十多岁

### TMP_CHAR_002
name: 林母
aliases: []

## Scenes
### TMP_SCENE_001
name: 林晚家客厅
location_type: 住宅

## Props
### TMP_PROP_001
name: 旧信封
category: 纸质物品

## SceneOccurrences
### TMP_SO_001
episode_id: TMP_EP_001
scene_id: TMP_SCENE_001
sequence: 1

## Shots
### TMP_SHOT_001
episode_id: TMP_EP_001
scene_occurrence_id: TMP_SO_001
shot_number: 1
description: 林晚走进客厅。
duration_seconds: 5

## Prompts
### TMP_PROMPT_001
owner_type: character
owner_id: TMP_CHAR_001
prompt_type: image
content: 年轻中国女性。

## CharacterRelations
### REL_001
source_character_id: TMP_CHAR_001
target_character_id: TMP_CHAR_002
relation_type: 母女
description: 林晚是林母的女儿。

## ShotCharacters
### REL_002
shot_id: TMP_SHOT_001
character_id: TMP_CHAR_001

## ShotProps
### REL_003
shot_id: TMP_SHOT_001
prop_id: TMP_PROP_001

## Issues
### ISSUE_001
description: 母亲旧居的地理位置未确定。
reason: 原始资料没有提供。
object_type: Scene
object_id: TMP_SCENE_001
field: visual_description
`

try {
  // =========================================================================
  head('① 解析 warning 进入 preview.issues（文件 / 对象 / 字段）')
  await appApi.project.create({ root: ROOT, name: 'legacy8 主工程' })
  const db = sessionDb(ROOT)
  const warnMd = `## Characters
### TMP_CHARACTER_001
name: 林晚
foo_bar: 未知字段
aliases: 123
`
  const warnPath = writeFile(ROOT, 'warn.md', warnMd)
  const pWarn = await appApi.docImport.preview({ root: ROOT, filePath: warnPath })
  const unknownWarn = pWarn.issues.find((i) => i.message.includes('未知字段') && i.message.includes('foo_bar'))
  ok(!!unknownWarn, '未知字段 warning 出现在检查结果页', unknownWarn?.message ?? '(无)')
  ok(unknownWarn?.level === 'warning', '等级 = warning', String(unknownWarn?.level))
  ok(unknownWarn?.objectBizId === 'TMP_CHARACTER_001', '带对象 ID', String(unknownWarn?.objectBizId))
  ok(unknownWarn?.fieldPath === 'foo_bar', '带字段路径', String(unknownWarn?.fieldPath))
  ok(unknownWarn?.fileName === 'warn.md', '带文件名', String(unknownWarn?.fileName))
  const warnJsonPath = writeJson(ROOT, 'warn-type.json', {
    characters: [{ id: 'TMP_CHARACTER_003', name: '类型错', aliases: 123 }],
  })
  const pWarnJson = await appApi.docImport.preview({ root: ROOT, filePath: warnJsonPath })
  const typeWarn = pWarnJson.issues.find((i) => i.level === 'warning' &&
    i.message.includes('aliases') && i.message.includes('字符串数组'))
  ok(!!typeWarn, '类型错误（aliases: 123）也是 warning', typeWarn?.message ?? '(无)')
  ok(typeWarn?.objectBizId === 'TMP_CHARACTER_003' && typeWarn?.fieldPath === 'aliases',
    '类型错误带对象与字段', `${typeWarn?.objectBizId}/${typeWarn?.fieldPath}`)
  ok(Number(q(db, `SELECT COUNT(*) AS n FROM doc_import_issue WHERE level='warning'`).n) >= 2,
    'warning 落 doc_import_issue 表')
  ok(pWarn.summary.error === 0, 'warning 不阻断导入', JSON.stringify(pWarn.summary))

  // =========================================================================
  head('② E14-D 关系章节（JSON 三个数组 + Markdown 三个章节）')
  const jDoc = parseJson(JSON.stringify(e14dDoc()))
  const kinds = jDoc.relationships.map((r) => String(r.fields.relation_kind))
  ok(jDoc.relationships.length === 3, 'JSON 解析出 3 条关系', String(jDoc.relationships.length))
  ok(kinds.join(',') === 'character_relation,shot_character,shot_prop',
    '三种 relation_kind 正确', kinds.join(','))
  const relShotChar = jDoc.relationships.find((r) => r.fields.relation_kind === 'shot_character')
  ok(relShotChar?.fields.source_biz_id === 'TMP_SHOT_001' &&
    relShotChar?.fields.target_biz_id === 'TMP_CHARACTER_001',
    'shot_characters 的 shot_id/character_id 映射为 source/target',
    JSON.stringify(relShotChar?.fields))
  const mDoc = parseMarkdown(e14dMd)
  ok(mDoc.relationships.length === 3, 'Markdown 解析出 3 条关系', String(mDoc.relationships.length))
  const mdKinds = mDoc.relationships.map((r) => String(r.fields.relation_kind))
  ok(mdKinds.join(',') === 'character_relation,shot_character,shot_prop',
    'Markdown 三个关系章节都识别', mdKinds.join(','))
  ok(mDoc.warnings.every((w) => !w.message.includes('未知的二级标题')),
    '三个关系章节不再报「未知的二级标题」', mDoc.warnings.map((w) => w.message).join('；') || '(无)')

  // =========================================================================
  head('③ Markdown Project 临时 ID 覆盖占位 PROJECT_001')
  ok(mDoc.project?.id === 'TMP_PROJECT_001', 'Project ID = TMP_PROJECT_001', String(mDoc.project?.id))
  ok(mDoc.project?.fields.name === '雨夜来信', 'Project 字段保留', String(mDoc.project?.fields.name))
  ok(typeof mDoc.project?.fields.description === 'string', '`### TMP_PROJECT_001` 之后的字段也收进 Project')
  const md2 = parseMarkdown('## Project\n### TMP_PROJECT_002\nname: 反序\n')
  ok(md2.project?.id === 'TMP_PROJECT_002' && md2.project?.fields.name === '反序',
    '标题在前、字段在后也正确', `${md2.project?.id}/${md2.project?.fields.name}`)
  const mdFm = parseMarkdown('---\nid: FM_PROJECT\n---\n## Project\nname: 前置\n### TMP_PROJECT_009\n')
  ok(mdFm.project?.id === 'FM_PROJECT', 'Front Matter 的 id 优先', String(mdFm.project?.id))

  // =========================================================================
  head('④ Markdown aliases 文本解析为数组')
  const aliasChar1 = mDoc.characters.find((c) => c.id === 'TMP_CHARACTER_001')
  const aliasChar2 = mDoc.characters.find((c) => c.id === 'TMP_CHARACTER_002')
  ok(JSON.stringify(aliasChar1?.fields.aliases) === '["小晚"]',
    '["小晚"] → ["小晚"]', JSON.stringify(aliasChar1?.fields.aliases))
  ok(JSON.stringify(aliasChar2?.fields.aliases) === '[]',
    '[] → []（空数组保留）', JSON.stringify(aliasChar2?.fields.aliases))

  // =========================================================================
  head('⑤ Markdown 围栏：4 反引号 + 未闭合检测')
  const scriptObj = mDoc.scripts.find((s) => s.id === 'TMP_SCRIPT_001')
  const content = String(scriptObj?.fields.content ?? '')
  ok(content.includes('内部有 ``` 围栏也不截断。'), '4 反引号外层包住内部 ``` 围栏', JSON.stringify(content))
  ok(!content.includes('````'), '外层围栏标记不残留在正文里')
  const unclosed = parseMarkdown(`## Scripts
### TMP_SCRIPT_900
content:
\`\`\`
没有闭合的一行
`)
  ok(unclosed.errors.length === 1, '未闭合围栏 → doc.errors 1 条', String(unclosed.errors.length))
  ok(unclosed.errors[0]?.message.includes('围栏未闭合'), '错误信息说明围栏未闭合',
    unclosed.errors[0]?.message)
  ok(unclosed.errors[0]?.objectId === 'TMP_SCRIPT_900' &&
    unclosed.errors[0]?.fieldPath === 'content', '错误定位到对象与字段',
    `${unclosed.errors[0]?.objectId}/${unclosed.errors[0]?.fieldPath}`)

  // =========================================================================
  head('⑥ Excel 长文本导出：拒绝并提示，不静默截断')
  await appApi.project.create({ root: ROOT_LONG, name: 'legacy8 长文本' })
  const dbLong = sessionDb(ROOT_LONG)
  const now = Date.now()
  dbLong.prepare(
    `INSERT INTO doc_script(biz_id, content, content_hash, created_at, updated_at)
     VALUES('SCRIPT_LONG', ?, 'hash', ?, ?)`,
  ).run('很长'.repeat(20000), now, now)
  const longPath = join(ROOT_LONG, 'long.xlsx')
  let longErr = null
  try {
    await appApi.docImport.exportExcel({ root: ROOT_LONG, mode: 'data', filePath: longPath })
  } catch (err) {
    longErr = err
  }
  ok(!!longErr, '超长文本导出被拒绝（抛错）', longErr ? '已抛错' : '(未抛错)')
  ok(String(longErr?.message ?? '').includes('32767'), '提示指出 32767 上限',
    String(longErr?.message ?? '').slice(0, 80))
  ok(String(longErr?.message ?? '').includes('JSON') && String(longErr?.message ?? '').includes('Markdown'),
    '提示改用 JSON / Markdown 导出')
  ok(String(longErr?.message ?? '').includes('未截断'), '明确说明未截断')

  // =========================================================================
  head('⑦ Relationships 导出含 id，导出 → 再导入不撞唯一约束')
  await appApi.project.create({ root: ROOT_XLSX, name: 'legacy8 往返' })
  const dbXlsx = sessionDb(ROOT_XLSX)
  const docPath = writeJson(ROOT_XLSX, 'e14d.json', e14dDoc())
  const pX1 = await appApi.docImport.preview({ root: ROOT_XLSX, filePath: docPath })
  const rX1 = await appApi.docImport.commit({ root: ROOT_XLSX, packageId: pX1.packageId })
  ok(rX1.created > 0 && rX1.errors === 0, '首次导入成功', `created=${rX1.created} errors=${rX1.errors}`)
  const relCountBefore = n(dbXlsx, 'doc_relationship')
  ok(relCountBefore === 3, '关系落库 3 条', String(relCountBefore))
  const xlsxPath = join(ROOT_XLSX, 'data.xlsx')
  await appApi.docImport.exportExcel({ root: ROOT_XLSX, mode: 'data', filePath: xlsxPath })
  const wb = XLSX.read(readFileSync(xlsxPath), { type: 'buffer' })
  const relAoa = XLSX.utils.sheet_to_json(wb.Sheets['Relationships'], { header: 1 })
  const relHeaders = (relAoa[0] ?? []).map((h) => String(h))
  ok(relHeaders.includes('id'), 'Relationships 工作表有 id 列', relHeaders.join(','))
  ok(relAoa.length === 4, 'Relationships 4 行（表头 + 3 关系）', String(relAoa.length))
  const pX2 = await appApi.docImport.preview({ root: ROOT_XLSX, filePath: xlsxPath })
  ok(pX2.summary.error === 0 && pX2.summary.conflict === 0,
    '再导入预览无 error / conflict', JSON.stringify(pX2.summary))
  ok(pX2.items.filter((i) => i.objectType === 'Relationship').every((i) => i.action === 'skip'),
    '3 条关系都识别为已有（skip）',
    pX2.items.filter((i) => i.objectType === 'Relationship').map((i) => i.action).join(','))
  const rX2 = await appApi.docImport.commit({ root: ROOT_XLSX, packageId: pX2.packageId })
  ok(rX2.errors === 0 && rX2.created === 0, '再提交不再新建、无唯一约束错误',
    `created=${rX2.created} errors=${rX2.errors}`)
  ok(n(dbXlsx, 'doc_relationship') === 3, '关系行数不变', String(n(dbXlsx, 'doc_relationship')))

  // =========================================================================
  head('⑧ 可选关联 scene_biz_id 无效 → warning，不阻断')
  await appApi.project.create({ root: ROOT_REL, name: 'legacy8 可选关联' })
  const dbRel = sessionDb(ROOT_REL)
  const optDoc = {
    episodes: [{ id: 'TMP_EP_001', episode_number: 1 }],
    scene_occurrences: [{
      id: 'TMP_SO_001',
      episode_id: 'TMP_EP_001',
      scene_id: 'TMP_SCENE_404',
      sequence: 1,
    }],
    shots: [{
      id: 'TMP_SHOT_001',
      episode_id: 'TMP_EP_001',
      shot_number: 1,
      shot_description: '空镜',
      shot_size: '全景',
      camera_movement: '固定',
      scene_occurrence_id: 'TMP_SO_001',
      scene_id: 'TMP_SCENE_404',
    }],
  }
  const pOpt = await appApi.docImport.preview({
    root: ROOT_REL,
    filePath: writeJson(ROOT_REL, 'opt.json', optDoc),
  })
  const occItem = pOpt.items.find((i) => i.objectType === 'SceneOccurrence')
  const shotItem = pOpt.items.find((i) => i.objectType === 'Shot')
  ok(occItem?.action === 'create', '场次无效可选关联 → 仍 create', String(occItem?.action))
  ok(shotItem?.action === 'create', '镜头无效可选关联 → 仍 create', String(shotItem?.action))
  const optWarns = pOpt.issues.filter((i) => i.level === 'warning' && i.message.includes('可选'))
  ok(optWarns.length === 2, '两条可选关联 warning', String(optWarns.length))
  ok(optWarns.every((i) => i.fieldPath === 'scene_biz_id'), 'warning 带字段 scene_biz_id',
    optWarns.map((i) => i.fieldPath).join(','))
  ok(pOpt.summary.error === 0, '没有 error', String(pOpt.summary.error))
  const rOpt = await appApi.docImport.commit({ root: ROOT_REL, packageId: pOpt.packageId })
  ok(rOpt.created === 3 && rOpt.errors === 0, '提交成功：分集/场次/镜头都写入',
    `created=${rOpt.created} errors=${rOpt.errors}`)
  const occRow = q(dbRel, `SELECT scene_biz_id FROM doc_scene_occurrence WHERE biz_id = 'EP001_OCC001'`)
  ok(occRow?.scene_biz_id === null, '无效可选关联不落库（NULL）', String(occRow?.scene_biz_id))

  // =========================================================================
  head('⑨ 多文件同 ID 合并字段（不报 duplicate-id）')
  await appApi.project.create({ root: ROOT_MERGE, name: 'legacy8 多文件合并' })
  const dbMerge = sessionDb(ROOT_MERGE)
  const f1 = writeJson(ROOT_MERGE, 'a.json', {
    characters: [{ id: 'TMP_CHAR_001', name: '林晚', clothing: '浅色衬衫' }],
  })
  const f2 = writeJson(ROOT_MERGE, 'b.json', {
    characters: [{ id: 'TMP_CHAR_001', personality: '敏感、独立' }],
  })
  const pM1 = await appApi.docImport.previewFiles({ root: ROOT_MERGE, filePaths: [f1, f2] })
  const merged = pM1.items.find((i) => i.objectType === 'Character')
  ok(pM1.summary.error === 0, '多文件同 ID 不再报 duplicate-id error', String(pM1.summary.error))
  ok(merged?.action === 'create', '合并后是一个 create 项', String(merged?.action))
  ok(merged?.fields.some((f) => f.path === 'clothing') &&
    merged?.fields.some((f) => f.path === 'personality'),
    '两个文件的字段都保留', JSON.stringify(merged?.fields?.map((f) => f.path)))
  const rM1 = await appApi.docImport.commit({ root: ROOT_MERGE, packageId: pM1.packageId })
  ok(rM1.created === 1 && rM1.errors === 0, '提交 1 条角色', `created=${rM1.created}`)
  const mRow = q(dbMerge, `SELECT name, clothing, personality FROM doc_character WHERE biz_id = 'CHAR_001'`)
  ok(mRow?.clothing === '浅色衬衫' && mRow?.personality === '敏感、独立',
    '合并结果落库', JSON.stringify(mRow))

  // =========================================================================
  head('⑩ 冲突预览：内部冲突标 conflict + 原因；库内差异标 update + 原因')
  const f3 = writeJson(ROOT_MERGE, 'c.json', {
    characters: [{ id: 'TMP_CHAR_001', name: '林晚', clothing: '黑色风衣' }],
  })
  const pM2 = await appApi.docImport.previewFiles({ root: ROOT_MERGE, filePaths: [f1, f3] })
  const conflictItem = pM2.items.find((i) => i.objectType === 'Character')
  ok(conflictItem?.action === 'conflict', '同 ID 不同内容 → action=conflict',
    String(conflictItem?.action))
  ok((conflictItem?.issues ?? []).some((s) => s.includes('多来源内容不一致') && s.includes('clothing')),
    '冲突原因指明字段', (conflictItem?.issues ?? []).join('；'))
  const rConflict = await appApi.docImport.commit({
    root: ROOT_MERGE,
    packageId: pM2.packageId,
    choices: [{ objectType: 'Character', objectId: 'TMP_CHAR_001', action: 'apply' }],
  })
  ok(n(dbMerge, 'doc_character') === 1, '内部冲突未自动新增第二条角色', String(n(dbMerge, 'doc_character')))

  const editFile = writeJson(ROOT_MERGE, 'edit.json', {
    characters: [{ id: 'TMP_CHAR_001', name: '林晚', clothing: '米色针织衫' }],
  })
  const pEdit = await appApi.docImport.preview({ root: ROOT_MERGE, filePath: editFile })
  const editItem = pEdit.items.find((i) => i.objectType === 'Character')
  ok(editItem?.action === 'update', '与库内不同 → update（增量更新语义）', String(editItem?.action))
  ok((editItem?.issues ?? []).some((s) => s.includes('内容冲突') && s.includes('clothing')),
    'update 带冲突原因', (editItem?.issues ?? []).join('；'))
  const diffField = editItem?.fields.find((f) => f.path === 'clothing')
  ok(diffField?.reason === 'content-conflict' && diffField?.before === '浅色衬衫' && diffField?.after === '米色针织衫',
    '差异字段带 reason + before/after', JSON.stringify(diffField))

  // =========================================================================
  head('⑪ 事务：shot 与关系同一事务单元（关系写失败 → shot 回滚）')
  await appApi.project.create({ root: ROOT_TX, name: 'legacy8 事务' })
  const dbTx = sessionDb(ROOT_TX)
  const txBase = writeJson(ROOT_TX, 'base.json', {
    episodes: [{ id: 'TMP_EP_001', episode_number: 1 }],
    characters: [{ id: 'TMP_CHAR_001', name: '林晚' }],
    shots: [{
      id: 'TMP_SHOT_001',
      episode_id: 'TMP_EP_001',
      shot_number: 1,
      shot_description: '第一镜',
      shot_size: '全景',
      camera_movement: '固定',
      characters: ['TMP_CHAR_001'],
    }],
  })
  const pTx1 = await appApi.docImport.preview({ root: ROOT_TX, filePath: txBase })
  const rTx1 = await appApi.docImport.commit({ root: ROOT_TX, packageId: pTx1.packageId })
  ok(rTx1.created === 4 && rTx1.errors === 0, '基线：2 对象 + 关系写入成功',
    `created=${rTx1.created} errors=${rTx1.errors}`)
  ok(n(dbTx, 'doc_shot') === 1 && n(dbTx, 'doc_relationship') === 1, '基线 shot/关系各 1 条',
    `${n(dbTx, 'doc_shot')}/${n(dbTx, 'doc_relationship')}`)

  dbTx.exec(`CREATE TRIGGER legacy8_fail_rel BEFORE INSERT ON doc_relationship
             BEGIN SELECT RAISE(ABORT, 'legacy8 注入关系失败'); END;`)
  const txShot2 = writeJson(ROOT_TX, 'shot2.json', {
    episodes: [{ id: 'TMP_EP_001', episode_number: 1 }],
    characters: [{ id: 'TMP_CHAR_001', name: '林晚' }],
    shots: [{
      id: 'TMP_SHOT_002',
      episode_id: 'TMP_EP_001',
      shot_number: 2,
      shot_description: '第二镜',
      shot_size: '近景',
      camera_movement: '推进',
      characters: ['TMP_CHAR_001'],
    }],
  })
  const pTx2 = await appApi.docImport.preview({ root: ROOT_TX, filePath: txShot2 })
  ok(pTx2.items.some((i) => i.objectType === 'Shot' && i.action === 'create'),
    '第二镜预览为 create')
  const rTx2 = await appApi.docImport.commit({ root: ROOT_TX, packageId: pTx2.packageId })
  ok(rTx2.errors >= 1, '注入关系失败 → 报告 error', `errors=${rTx2.errors}`)
  ok(n(dbTx, 'doc_shot') === 1, '第二镜随事务整体回滚，未落库', String(n(dbTx, 'doc_shot')))
  ok(n(dbTx, 'doc_relationship') === 1, '没有留下半套关系', String(n(dbTx, 'doc_relationship')))
  dbTx.exec(`DROP TRIGGER legacy8_fail_rel`)

  // =========================================================================
  head('⑫ E14-D 字段映射与别名')
  const parsed = parseJson(JSON.stringify(e14dDoc()))
  const ch = parsed.characters.find((c) => c.id === 'TMP_CHARACTER_001')
  ok(ch?.fields.age === '二十多岁', 'age_description → age', String(ch?.fields.age))
  ok(ch?.fields.visual_prompt === '年轻中国女性，黑色长发，写实电影风格。',
    'Character.visual_prompt 保留', String(ch?.fields.visual_prompt))
  const sc = parsed.scenes.find((s) => s.id === 'TMP_SCENE_001')
  ok(sc?.fields.description === '普通城市住宅客厅，夜晚。', 'visual_description → description',
    String(sc?.fields.description))
  ok(sc?.fields.visual_prompt === '写实电影风格的城市住宅客厅。', 'Scene.visual_prompt 保留')
  const pr = parsed.props.find((p) => p.id === 'TMP_PROP_001')
  ok(pr?.fields.special_features === '浅黄色信封，边缘略有磨损。', 'visual_features → special_features',
    String(pr?.fields.special_features))
  ok(pr?.fields.visual_prompt === '浅黄色旧信封，写实近景。', 'Prop.visual_prompt 保留')
  const sh = parsed.shots.find((s) => s.id === 'TMP_SHOT_001')
  ok(sh?.fields.shot_description === '林晚走进客厅，注意到桌面上的旧信封。',
    'Shot.description → shot_description', String(sh?.fields.shot_description))
  ok(sh?.fields.duration === 5, 'duration_seconds → duration', String(sh?.fields.duration))
  ok(sh?.fields.character_action === '林晚走到桌边，低头看向旧信封。',
    'action → character_action', String(sh?.fields.character_action))
  const so = parsed.sceneOccurrences.find((s) => s.id === 'TMP_SO_001')
  ok(so?.fields.scene_number === 1, 'sequence → scene_number', String(so?.fields.scene_number))
  ok(so?.fields.location_description === '林晚回到客厅，发现旧信封。',
    'description → location_description', String(so?.fields.location_description))
  ok(so?.fields.time_of_day === '夜晚', 'time_description → time_of_day', String(so?.fields.time_of_day))
  const mappedPath = writeJson(ROOT, 'e14d-mapped.json', e14dDoc())
  const pMap = await appApi.docImport.preview({ root: ROOT, filePath: mappedPath })
  const rMap = await appApi.docImport.commit({ root: ROOT, packageId: pMap.packageId })
  ok(rMap.errors === 0, 'E14-D 资料提交无 error', `errors=${rMap.errors}`)
  const dbChar = q(db, `SELECT age, visual_prompt FROM doc_character WHERE biz_id = 'CHAR_001'`)
  ok(dbChar?.age === '二十多岁' && String(dbChar?.visual_prompt).includes('写实电影风格'),
    '角色 age / visual_prompt 落库', JSON.stringify(dbChar))
  const dbShot = q(db, `SELECT duration, shot_description, character_action FROM doc_shot WHERE biz_id = 'EP001_SH001'`)
  ok(dbShot?.duration === 5 && String(dbShot?.shot_description).includes('旧信封') &&
    String(dbShot?.character_action).includes('走到桌边'),
    '镜头 duration / description / action 落库', JSON.stringify(dbShot))
  const dbScene = q(db, `SELECT description, visual_prompt FROM doc_scene WHERE biz_id = 'SCENE_001'`)
  ok(String(dbScene?.description).includes('城市住宅客厅') && String(dbScene?.visual_prompt).includes('写实'),
    '场景 visual_description / visual_prompt 落库', JSON.stringify(dbScene))
  const dbProp = q(db, `SELECT special_features, visual_prompt FROM doc_prop WHERE biz_id = 'PROP_001'`)
  ok(String(dbProp?.special_features).includes('浅黄色') && String(dbProp?.visual_prompt).includes('旧信封'),
    '道具 visual_features / visual_prompt 落库', JSON.stringify(dbProp))
  const dbOcc = q(db, `SELECT scene_number, location_description, name FROM doc_scene_occurrence WHERE biz_id = 'EP001_OCC001'`)
  ok(dbOcc?.scene_number === 1 && String(dbOcc?.location_description).includes('旧信封'),
    '场次 sequence / description 落库', JSON.stringify(dbOcc))

  // =========================================================================
  head('⑬ doc_relationship 唯一键含 description（只差描述可共存）')
  const twoDesc = writeJson(ROOT, 'two-desc.json', {
    characters: [
      { id: 'TMP_CHAR_101', name: '周沉' },
      { id: 'TMP_CHAR_102', name: '苏禾' },
    ],
    relationships: [
      {
        id: 'TMP_REL_101',
        relation_kind: 'character_relation',
        source_id: 'TMP_CHAR_101',
        target_id: 'TMP_CHAR_102',
        relation_type: '对手',
        description: '互相试探',
      },
      {
        id: 'TMP_REL_102',
        relation_kind: 'character_relation',
        source_id: 'TMP_CHAR_101',
        target_id: 'TMP_CHAR_102',
        relation_type: '对手',
        description: '后来又和解',
      },
    ],
  })
  const pDesc = await appApi.docImport.preview({ root: ROOT, filePath: twoDesc })
  ok(pDesc.items.filter((i) => i.objectType === 'Relationship').length === 2,
    '预览保留 2 条只差描述的关系')
  const rDesc = await appApi.docImport.commit({ root: ROOT, packageId: pDesc.packageId })
  ok(rDesc.errors === 0, '提交无唯一约束错误', `errors=${rDesc.errors}`)
  ok(n(db, 'doc_relationship') === 5, '关系 5 条（原有 3 + 新增 2）', String(n(db, 'doc_relationship')))
  const idxList = all(db, `PRAGMA index_list('doc_relationship')`)
  const uniqueColsOf = (name) => all(db, `PRAGMA index_info('${name}')`).map((r) => String(r.name))
  const uniqueIdx = idxList.find((r) => Number(r.unique) === 1 &&
    uniqueColsOf(String(r.name)).includes('relation_kind'))
  const uniqueCols = uniqueIdx ? uniqueColsOf(String(uniqueIdx.name)) : []
  ok(uniqueCols.includes('description'), '唯一索引包含 description', uniqueCols.join(','))
  ok(uniqueCols.includes('relation_kind') && uniqueCols.includes('source_biz_id') &&
    uniqueCols.includes('target_biz_id'), '唯一索引仍含 kind/source/target', uniqueCols.join(','))
  ok(idxList.some((r) => String(r.name) === 'doc_relationship_lookup_idx'),
    '查询索引 doc_relationship_lookup_idx 保留')

  // =========================================================================
  head('⑬补 迁移 38 在旧库（schema_version = 35）上保留数据')
  const oldDbPath = join(BASE, `legacy8-old-${TS}.db`)
  const oldDb = new DatabaseSync(oldDbPath)
  oldDb.exec('PRAGMA journal_mode = WAL')
  oldDb.exec('PRAGMA foreign_keys = ON')
  for (const m of MIGRATIONS.filter((x) => x.version <= 35)) {
    oldDb.exec('BEGIN')
    oldDb.exec(m.sql)
    oldDb.prepare(
      `INSERT INTO meta(key,value) VALUES('schema_version',?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(String(m.version))
    oldDb.exec('COMMIT')
  }
  const oldNow = Date.now()
  const insertOldRel = oldDb.prepare(
    `INSERT INTO doc_relationship(
       biz_id, relation_kind, source_biz_id, target_biz_id, relation_type, description, created_at)
     VALUES(?,?,?,?,?,?,?)`,
  )
  // 旧唯一键 (kind, source, target) 不含 description：同三列只能存在一条
  insertOldRel.run('REL_OLD_1', 'shot_character', 'EP001_SH001', 'CHAR_001', null, null, oldNow)
  insertOldRel.run('REL_OLD_3', 'character_relation', 'CHAR_001', 'CHAR_002', '母女', '关系说明', oldNow)
  oldDb.prepare(`INSERT INTO doc_character(biz_id, name, created_at, updated_at)
                 VALUES('CHAR_001', '林晚', ?, ?)`).run(oldNow, oldNow)
  // 迁移 46 之后 doc_relationship 的两端必须存在：补一个 CHAR_002（旧库迁移前只有 CHAR_001）
  oldDb.prepare(`INSERT INTO doc_character(biz_id, name, created_at, updated_at)
                 VALUES('CHAR_002', '林母', ?, ?)`).run(oldNow, oldNow)
  const mig = migrate(oldDb)
  ok(mig.from === 35 && mig.to === TARGET_VERSION, `旧库迁移 35 → ${TARGET_VERSION}`, `${mig.from} → ${mig.to}`)
  const oldRels = oldDb.prepare(`SELECT * FROM doc_relationship ORDER BY id`).all()
  ok(oldRels.length === 2, '旧库关系数据完整保留（2 条）', String(oldRels.length))
  ok(oldRels.every((r) => r.description !== null), 'description 归一为字符串，不留 NULL',
    oldRels.map((r) => JSON.stringify(r.description)).join(','))
  ok(oldRels[0]?.biz_id === 'REL_OLD_1' && oldRels[1]?.biz_id === 'REL_OLD_3',
    'biz_id / id 不变', oldRels.map((r) => r.biz_id).join(','))
  const charCols = oldDb.prepare(`PRAGMA table_info('doc_character')`).all().map((c) => String(c.name))
  ok(charCols.includes('visual_prompt'), 'doc_character 增加 visual_prompt 列', charCols.join(','))
  insertOldRel.run('REL_OLD_4', 'character_relation', 'CHAR_001', 'CHAR_002', '母女', '另一段说明', oldNow)
  ok(Number(oldDb.prepare(`SELECT COUNT(*) AS n FROM doc_relationship`).get().n) === 3,
    '只差描述的第二条关系可以落库')
  let dupRejected = false
  try {
    insertOldRel.run('REL_OLD_5', 'character_relation', 'CHAR_001', 'CHAR_002', '母女', '另一段说明', oldNow)
  } catch {
    dupRejected = true
  }
  ok(dupRejected, '同 kind/source/target/description 仍被唯一约束挡住')
  oldDb.close()
  for (const suffix of ['', '-wal', '-shm']) {
    try { rmSync(oldDbPath + suffix, { force: true }) } catch { /* 已删 */ }
  }

  // =========================================================================
  head('⑭ 同 ID 同内容重复 → 去重，不报 duplicate-id')
  const dupSame = writeJson(ROOT, 'dup-same.json', {
    characters: [
      { id: 'TMP_CHAR_201', name: '同一角色', appearance: '高' },
      { id: 'TMP_CHAR_201', name: '同一角色', appearance: '高' },
    ],
  })
  const pDup = await appApi.docImport.preview({ root: ROOT, filePath: dupSame })
  ok(pDup.summary.error === 0, '同内容重复不报 error', JSON.stringify(pDup.summary))
  ok(pDup.items.filter((i) => i.objectType === 'Character').length === 1,
    '合并成 1 条预览项')
  ok(pDup.issues.some((i) => i.level === 'warning' && i.message.includes('已去重')),
    '给出去重提示 warning')
  const rDup = await appApi.docImport.commit({ root: ROOT, packageId: pDup.packageId })
  ok(rDup.created === 1, '只写 1 条角色', `created=${rDup.created}`)
  const dupDiff = writeJson(ROOT, 'dup-diff.json', {
    characters: [
      { id: 'TMP_CHAR_202', name: '冲突角色', appearance: '高' },
      { id: 'TMP_CHAR_202', name: '冲突角色', appearance: '矮' },
    ],
  })
  const pDupDiff = await appApi.docImport.preview({ root: ROOT, filePath: dupDiff })
  const diffItem = pDupDiff.items.find((i) => i.objectId === 'TMP_CHARACTER_202')
  ok(diffItem?.action === 'conflict', '同 ID 不同内容 → conflict', String(diffItem?.action))
  ok((diffItem?.issues ?? []).some((s) => s.includes('内部冲突') && s.includes('appearance')),
    '冲突原因列出差异字段', (diffItem?.issues ?? []).join('；'))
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
