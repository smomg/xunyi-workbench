#!/usr/bin/env node
/**
 * legacy1 回归：迁移 32「场次名称」
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON .cache/legacy1-test.mjs
 *
 * 1) 旧库（v31，场次无 name）→ v32 回填
 * 2) 新建场次带 name；改 name；tree/detail 显示
 * 3) 导入含「场次名称」列的 csv → 落到 name
 * 4) 场次无名时回退显示（doc-query 回退地点描述；tree 回退编号）
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { MIGRATIONS, TARGET_VERSION, currentVersion, migrate } from '../src/main/db/migrations.ts'
import { appApi, closeAllSessions } from '../src/main/api/index.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const V31 = join(APP, '.tmp-legacy1-v31')
const LIVE = join(APP, '.tmp-legacy1-live')
const CSV = join(APP, '.tmp-legacy1-import.csv')
const JSON_IMPORT = join(APP, '.tmp-legacy1-import.json')

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) {
    pass += 1
    console.log('  ✅ ' + name + (detail ? '　' + detail : ''))
  } else {
    fail += 1
    fails.push(name)
    console.log('  ❌ ' + name + (detail ? '　' + detail : ''))
  }
}
const head = (t) => console.log('\n' + t)

function cleanup() {
  closeAllSessions()
  for (const p of [V31, LIVE]) {
    try { rmSync(p, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
  for (const p of [CSV, JSON_IMPORT]) {
    try { rmSync(p, { force: true }) } catch { /* ignore */ }
  }
}

/** 按 migrate() 的方式逐条执行 1..max（不跑目标版本之后的迁移） */
function applyUntil(db, max) {
  for (const m of MIGRATIONS.filter((x) => x.version <= max)) {
    if (m.disableForeignKeys) db.exec('PRAGMA foreign_keys = OFF')
    db.exec('BEGIN')
    try {
      db.exec(m.sql)
      db.prepare(
        `INSERT INTO meta(key,value) VALUES('schema_version',?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(String(m.version))
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    } finally {
      if (m.disableForeignKeys) db.exec('PRAGMA foreign_keys = ON')
    }
  }
}

cleanup()
try {
  head('1) 旧库（v31，场次无 name）→ v32 回填')
  mkdirSync(V31, { recursive: true })
  const db31 = new DatabaseSync(join(V31, 'project.db'))
  db31.exec('PRAGMA journal_mode = WAL')
  db31.exec('PRAGMA foreign_keys = ON')
  applyUntil(db31, 31)
  ok(currentVersion(db31) === 31, '旧库版本 = 31', String(currentVersion(db31)))

  const t = 1
  db31.prepare(
    `INSERT INTO doc_episode(biz_id, episode_number, title, created_at, updated_at)
     VALUES('EP001', 1, '旧集', ?, ?)`,
  ).run(t, t)
  const insOcc = db31.prepare(
    `INSERT INTO doc_scene_occurrence(
       id, biz_id, episode_biz_id, scene_number, location_description, created_at, updated_at)
     VALUES(?,?,?,?,?,?,?)`,
  )
  insOcc.run(null, 'OCC_A', 'EP001', 1, '雨夜门口', t, t)
  insOcc.run(null, 'OCC_B', 'EP001', 7, null, t, t)
  insOcc.run(100, 'OCC_C', 'EP001', null, null, t, t)

  const res = migrate(db31)
  ok(res.from === 31 && res.to === TARGET_VERSION
    && res.applied.includes(35) && res.applied.includes(42) && res.applied.includes(43)
    && res.applied.includes(44) && res.applied.includes(45)
    && res.applied.includes(46) && res.applied.includes(47)
    && res.applied.includes(48) && res.applied.includes(49) && res.applied.includes(50),
    `migrate 31 → ${TARGET_VERSION}`, `applied=${res.applied.join(',')}`)
  const occ = db31.prepare(
    `SELECT biz_id, name FROM doc_scene_occurrence ORDER BY id`,
  ).all()
  ok(occ[0].name === '雨夜门口', '有地点描述 → name = 地点描述', String(occ[0].name))
  ok(occ[1].name === '场次 7', '无地点有编号 → name = 场次 7', String(occ[1].name))
  ok(occ[2].name === '场次 100', '无地点无编号 → name = 场次 id', String(occ[2].name))
  db31.close()

  head('2) 新建场次带 name；改 name；tree/detail 显示')
  rmSync(LIVE, { recursive: true, force: true })
  await appApi.project.create({ root: LIVE, name: '场次名称回归工程' })
  const ep1 = await appApi.workbench.createEpisode({ root: LIVE, title: '第一集' })
  const sc1 = await appApi.workbench.createScene({
    root: LIVE,
    episodeBizId: ep1.episodeBizId,
    name: '雨夜门口',
  })
  let tree = await appApi.workbench.tree({ root: LIVE, episodeBizId: ep1.episodeBizId })
  ok(tree.episodes[0].scenes[0].name === '雨夜门口', 'tree 新建场次显示 name',
    String(tree.episodes[0].scenes[0].name))

  await appApi.workbench.renameScene({
    root: LIVE,
    sceneOccurrenceBizId: sc1.sceneOccurrenceBizId,
    name: '雨夜门口·改',
  })
  tree = await appApi.workbench.tree({ root: LIVE, episodeBizId: ep1.episodeBizId })
  ok(tree.episodes[0].scenes[0].name === '雨夜门口·改', '重命名后 tree 显示新 name',
    String(tree.episodes[0].scenes[0].name))

  const detail = await appApi.docQuery.detail({
    root: LIVE,
    category: 'scene_occurrence',
    id: sc1.sceneOccurrenceBizId,
  })
  const nameField = detail.fields.find((f) => f.key === 'name')
  ok(nameField?.value === '雨夜门口·改' && nameField?.label === '场次名称',
    'detail 显示场次名称', nameField ? `${nameField.label}=${nameField.value}` : '缺 name 字段')

  const list = await appApi.docQuery.list({ root: LIVE, category: 'scene_occurrence' })
  ok(list.rows.some((r) => r.name === '雨夜门口·改'), 'list 显示 name',
    list.rows.map((r) => r.name).join(' / '))

  const scDoc = await appApi.docEdit.create({
    root: LIVE,
    category: 'scene_occurrence',
    fields: {
      episode_biz_id: ep1.episodeBizId,
      scene_number: '2',
      name: '资料新建场',
    },
  })
  const detail2 = await appApi.docQuery.detail({
    root: LIVE,
    category: 'scene_occurrence',
    id: scDoc.bizId,
  })
  ok(detail2.fields.find((f) => f.key === 'name')?.value === '资料新建场',
    'doc-edit 新建场次带 name')

  head('3) 导入含「场次名称」列的 csv → 落到 name')
  const ep2 = await appApi.workbench.createEpisode({ root: LIVE, title: '导入集' })
  writeFileSync(
    CSV,
    '\uFEFF' + [
      '镜头编号,画面描述,景别,运镜,时长,台词,场次,场次名称',
      '1,雨夜敲门,中景,推,3,我等你很久了。,1,清晨车站',
      '2,屋内回头,近景,摇,2,,1,清晨车站',
    ].join('\r\n'),
    'utf8',
  )
  const pre = await appApi.workbench.previewImport({
    root: LIVE,
    episodeBizId: ep2.episodeBizId,
    filePaths: [CSV],
  })
  ok(pre.summary.total === 2 && pre.rows.every((r) => r.status === 'new'),
    'csv 预览 2 行均可导入', `total=${pre.summary.total}`)
  const report = await appApi.workbench.importCommit({ root: LIVE, batchId: pre.batchId })
  ok(report.created === 2, 'csv 提交创建 2 行', String(report.created))
  const tree2 = await appApi.workbench.tree({ root: LIVE, episodeBizId: ep2.episodeBizId })
  ok(tree2.episodes[0].scenes.length === 1 && tree2.episodes[0].scenes[0].name === '清晨车站',
    '导入的场次 name 落库', tree2.episodes[0].scenes.map((s) => s.name).join(' / '))

  // 场次已存在时，第二次导入的「场次名称」列也会写入 name
  writeFileSync(
    CSV,
    '\uFEFF' + [
      '镜头编号,画面描述,时长,场次,场次名称',
      '3,站台远景,2,1,清晨车站·改',
      '4,列车进站,2,1,清晨车站·改',
    ].join('\r\n'),
    'utf8',
  )
  const pre2 = await appApi.workbench.previewImport({
    root: LIVE,
    episodeBizId: ep2.episodeBizId,
    filePaths: [CSV],
  })
  const rep2 = await appApi.workbench.importCommit({ root: LIVE, batchId: pre2.batchId })
  ok(rep2.created === 2, '第二次 csv 导入创建 2 行', String(rep2.created))
  const tree2b = await appApi.workbench.tree({ root: LIVE, episodeBizId: ep2.episodeBizId })
  ok(tree2b.episodes[0].scenes.length === 1 && tree2b.episodes[0].scenes[0].name === '清晨车站·改',
    '已存在场次按「场次名称」列改名', tree2b.episodes[0].scenes.map((s) => s.name).join(' / '))

  head('4) 场次无名时回退显示')
  const ep3 = await appApi.workbench.createEpisode({ root: LIVE, title: '回退集' })
  const sc3 = await appApi.workbench.createScene({
    root: LIVE,
    episodeBizId: ep3.episodeBizId,
  })
  const tree3 = await appApi.workbench.tree({ root: LIVE, episodeBizId: ep3.episodeBizId })
  ok(tree3.episodes[0].scenes[0].name === null, 'tree 无名 → name=null（界面回退编号）',
    String(tree3.episodes[0].scenes[0].name))
  await appApi.docEdit.update({
    root: LIVE,
    category: 'scene_occurrence',
    bizId: sc3.sceneOccurrenceBizId,
    fields: { location_description: '旧地点描述' },
  })
  const list3 = await appApi.docQuery.list({
    root: LIVE,
    category: 'scene_occurrence',
    keyword: sc3.sceneOccurrenceBizId,
  })
  ok(list3.rows.length === 1 && list3.rows[0].name === '旧地点描述',
    'list 无名 → 回退地点描述', list3.rows[0]?.name ?? '')

  // doc-import：场次没给 name → 按回填规则
  writeFileSync(
    JSON_IMPORT,
    JSON.stringify({
      episodes: [{ episode_id: 'EP900', episode_number: 90, title: '导入回填集' }],
      scene_occurrences: [
        {
          scene_occurrence_id: 'TMP_SCENEOCCURRENCE_X',
          episode_biz_id: 'EP900',
          scene_number: 1,
          location_description: '废弃仓库',
        },
        {
          scene_occurrence_id: 'TMP_SCENEOCCURRENCE_Y',
          episode_biz_id: 'EP900',
          scene_number: 2,
        },
      ],
    }),
    'utf8',
  )
  const preDoc = await appApi.docImport.previewFiles({ root: LIVE, filePaths: [JSON_IMPORT] })
  const repDoc = await appApi.docImport.commit({ root: LIVE, packageId: preDoc.packageId })
  ok(repDoc.errors === 0, 'doc-import 提交无错误', `created=${repDoc.created}`)
  const allOcc = await appApi.docQuery.list({ root: LIVE, category: 'scene_occurrence' })
  ok(allOcc.rows.some((r) => r.name === '废弃仓库'),
    'doc-import 无名 → name 回填地点描述')
  ok(allOcc.rows.some((r) => r.name === '场次 2'),
    'doc-import 无地点无编号 → name = 场次 N')
} finally {
  cleanup()
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— 迁移 32 与场次名称链路')
