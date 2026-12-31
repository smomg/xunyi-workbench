#!/usr/bin/env node
/**
 * legacy16 自检 —— 数据库完整性治理第二批（设计《05-数据库完整性治理》§4 第 3、6 步）。
 *
 * 覆盖：
 *   ① 迁移号约定：工程库 1–199、app.db 200–299；现有 36/37 不动；新工程库迁移从 54 起
 *   ② 迁移 46：引用完整性触发器（BEFORE INSERT / UPDATE OF 引用列），存量孤儿不阻断迁移
 *   ③ 触发器语义：合法插入通过 / 指向不存在对象被拒 / 软删父对象仍可被引用
 *   ④ 迁移结果附 refCheck 样本；refCheck 能报出「触发器创建前」插入的历史孤儿
 *   ⑤ 迁移 47/48：47 只登记号段；48 合并重复并建 sha256 UNIQUE；hashAudit 统计
 *   ⑥ 应用层：project.refCheck / project.hashAudit；打开工程诊断只写日志不修不删；
 *      project.maintain 输出带 hashAudit
 *   ⑦ 单实例：纯函数判断（拿不到锁 → 次实例；second-instance 聚焦已有窗口）
 *   ⑧ 迁移号注释不改行为：TARGET_VERSION / currentVersion 仍由代码算
 *
 * 不联网、不启动 Electron；测试数据写 `.cache/`，跑完删除。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { appApi as api, closeAllSessions, sessionDb } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'
import {
  MIGRATIONS,
  TARGET_VERSION,
  currentVersion,
  migrate,
} from '../src/main/db/migrations.ts'
import { APP_MIGRATIONS, APP_TARGET_VERSION } from '../src/main/db/app-migrations.ts'
import { SQL_047_HASH_AUDIT } from '../src/main/db/sql/047-hash-audit.ts'
import { hashAudit, refCheck } from '../src/main/db/integrity-audit.ts'
import { resetOpenDiagnosticsCache } from '../src/main/project/diagnostics.ts'
import { onProjectOpened } from '../src/main/handlers.ts'
import { secondInstanceAction, singleInstanceRole } from '../src/main/single-instance.ts'

let pass = 0
const fails = []
function ok(cond, name, detail = '') {
  if (cond) {
    pass += 1
    console.log('  ✅ ' + name + (detail ? '　' + detail : ''))
  } else {
    fails.push(name)
    console.log('  ❌ ' + name + (detail ? '　' + detail : ''))
  }
}
function head(t) {
  console.log('\n' + t)
}
const get = (db, sql, ...args) => db.prepare(sql).get(...args)
const all = (db, sql, ...args) => db.prepare(sql).all(...args)

async function catches(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

const CACHE = join(process.cwd(), '.cache')
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const ROOT = join(CACHE, `legacy16-root-${STAMP}`)
const DATA = join(CACHE, `legacy16-data-${STAMP}`)
const MIG = join(CACHE, `legacy16-migrate-${STAMP}`)
for (const d of [DATA, MIG]) mkdirSync(d, { recursive: true })
setAppMeta({ name: 'legacy16', version: 'test', dataDir: DATA })

const T = Date.now()

/** 造旧库（只跑到 maxVersion，后加触发器不参与存量校验） */
function buildOldDb(file, maxVersion) {
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  for (const m of [...MIGRATIONS].sort((a, b) => a.version - b.version)) {
    if (m.version > maxVersion) break
    db.exec(m.sql)
  }
  db.prepare(
    `INSERT INTO meta(key,value) VALUES('schema_version',?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(String(maxVersion))
  return db
}

/** 引用的历史数据：父对象（EP_1 / SCENE_1 / OCC_1 / CHAR_1 / PROP_1 / JOB_1 / RES_1 / IMG_H1） */
function seedParents(db) {
  const ep = db.prepare(
    'INSERT INTO doc_episode(biz_id, episode_number, title, created_at, updated_at) VALUES(?,?,?,?,?)',
  ).run('EP_1', 1, '第一集', T, T)
  db.prepare(
    'INSERT INTO doc_episode(biz_id, episode_number, title, created_at, updated_at) VALUES(?,?,?,?,?)',
  ).run('EP_2', 2, '第二集', T, T)
  db.prepare('INSERT INTO doc_scene(biz_id, name, created_at, updated_at) VALUES(?,?,?,?)')
    .run('SCENE_1', '雨夜街道', T, T)
  db.prepare(
    `INSERT INTO doc_scene_occurrence(biz_id, episode_biz_id, scene_biz_id, scene_number, created_at, updated_at)
     VALUES(?,?,?,?,?,?)`,
  ).run('OCC_1', 'EP_1', 'SCENE_1', 1, T, T)
  db.prepare('INSERT INTO doc_character(biz_id, name, created_at, updated_at) VALUES(?,?,?,?)')
    .run('CHAR_1', '主角', T, T)
  db.prepare('INSERT INTO doc_prop(biz_id, name, created_at, updated_at) VALUES(?,?,?,?)')
    .run('PROP_1', '雨伞', T, T)
  db.prepare(
    `INSERT INTO doc_media_file(biz_id, rel_path, file_name, mime, size, sha256, source_type, created_at)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run('IMG_H1', 'media/images/characters/IMG_H1.png', 'IMG_H1.png', 'image/png', 10, 'sha-parent-1', 'imported', T)
  const job = db.prepare(
    `INSERT INTO doc_job(biz_id, kind, provider_id, model_id, created_at, updated_at)
     VALUES(?,?,?,?,?,?)`,
  ).run('JOB_1', 'image', 'mock', 'm', T, T)
  db.prepare(
    `INSERT INTO doc_job_result(biz_id, job_id, media_type, status, created_at) VALUES(?,?,?,?,?)`,
  ).run('RES_1', job.lastInsertRowid, 'image', 'downloaded', T)
  return ep
}

/** 触发器创建前插入的「历史孤儿」——正是迁移 46 不能失败、refCheck 要报出来的东西 */
function seedHistoricalOrphans(db) {
  const shot = db.prepare(
    `INSERT INTO doc_shot(biz_id, episode_biz_id, scene_occurrence_biz_id, scene_biz_id,
                          shot_number, created_at, updated_at)
     VALUES(?,?,?,?,?,?,?)`,
  )
  shot.run('SHOT_OK', 'EP_1', 'OCC_1', 'SCENE_1', 1, T, T)
  shot.run('SHOT_ORPHAN_EP', 'EP_GHOST', null, null, 2, T, T)
  shot.run('SHOT_ORPHAN_OCC', 'EP_1', 'OCC_GHOST', null, 3, T, T)
  shot.run('SHOT_ORPHAN_SCENE', 'EP_1', null, 'SCENE_GHOST', 4, T, T)
  db.prepare(
    `INSERT INTO doc_script(biz_id, episode_biz_id, content, content_hash, created_at, updated_at)
     VALUES(?,?,?,?,?,?)`,
  ).run('SCRIPT_ORPHAN', 'EP_GHOST', '正文', 'hash-script', T, T)
  db.prepare(
    `INSERT INTO doc_scene_occurrence(biz_id, episode_biz_id, scene_number, created_at, updated_at)
     VALUES(?,?,?,?,?)`,
  ).run('OCC_ORPHAN', 'EP_GHOST', 9, T, T)
  db.prepare(
    `INSERT INTO doc_prompt(biz_id, owner_type, owner_biz_id, prompt_type, content, created_at, updated_at)
     VALUES(?,?,?,?,?,?,?)`,
  ).run('PROMPT_ORPHAN', 'character', 'CHAR_GHOST', 'image', '提示词', T, T)
  const rel = db.prepare(
    `INSERT INTO doc_relationship(biz_id, relation_kind, source_biz_id, target_biz_id, created_at)
     VALUES(?,?,?,?,?)`,
  )
  rel.run('REL_ORPHAN_1', 'character_relation', 'CHAR_1', 'CHAR_GHOST', T)
  rel.run('REL_ORPHAN_2', 'shot_character', 'SHOT_GHOST', 'CHAR_1', T)
  rel.run('REL_ORPHAN_3', 'shot_prop', 'SHOT_OK', 'PROP_GHOST', T)
  db.prepare(
    `INSERT INTO doc_issue(biz_id, object_type, object_biz_id, description, created_at, updated_at)
     VALUES(?,?,?,?,?,?)`,
  ).run('ISSUE_ORPHAN', 'Shot', 'SHOT_GHOST', '问题', T, T)
  const usage = db.prepare(
    `INSERT INTO doc_media_usage(media_version_biz_id, target_type, target_biz_id, created_at)
     VALUES(?,?,?,?)`,
  )
  usage.run('MV_1', 'shot', 'SHOT_GHOST', T)
  usage.run('MV_1', 'job', 'JOB_GHOST', T)
  usage.run('MV_1', 'result', 'RES_GHOST', T)
  // asset 没有对象表：不在校验范围（设计 §2 D1 最后一项）
  usage.run('MV_1', 'asset', 'CHAR_GHOST', T)
}

const usage = (db, mediaVersion, targetType, targetBiz, at) => db.prepare(
  `INSERT INTO doc_media_usage(media_version_biz_id, target_type, target_biz_id, created_at)
   VALUES(?,?,?,?)`,
).run(mediaVersion, targetType, targetBiz, at)

try {
  // ================================================================
  head('① 迁移号约定与文档注释（不改已有迁移号）')
  ok(TARGET_VERSION === 60, 'TARGET_VERSION = 60（由代码算，不手写）', String(TARGET_VERSION))
  const projectVersions = [...MIGRATIONS].map((m) => m.version).sort((a, b) => a - b)
  const expected = [
    ...Array.from({ length: 35 }, (_, i) => i + 1),
    ...Array.from({ length: 23 }, (_, i) => i + 38),
  ]
  ok(JSON.stringify(projectVersions) === JSON.stringify(expected),
    '工程库迁移号集合 = 1–35、38–60（36/37 仍不在工程库）', projectVersions.join(','))
  ok(!projectVersions.includes(36) && !projectVersions.includes(37),
    '36/37 没有挪进工程库')
  ok(APP_TARGET_VERSION === 37 && APP_MIGRATIONS.every((m) => m.version === 36 || m.version === 37),
    'app.db 迁移仍只有历史 36/37', `${APP_TARGET_VERSION}`)

  const migrationsSrc = readFileSync(join(process.cwd(), 'src/main/db/migrations.ts'), 'utf8')
  ok(migrationsSrc.includes('1–199') && migrationsSrc.includes('200–299'),
    'migrations.ts 顶部写明号段：工程库 1–199 / app.db 200–299')
  ok(migrationsSrc.includes('新工程库迁移从 **61** 起'), 'migrations.ts 写明新工程库迁移从 61 起')
  const appMigrationsSrc = readFileSync(
    join(process.cwd(), 'src/main/db/app-migrations.ts'),
    'utf8',
  )
  ok(appMigrationsSrc.includes('200–299') && appMigrationsSrc.includes('从 200 起'),
    'app-migrations.ts 头注释同步号段与「从 200 起」')
  const schemaSrc = readFileSync(join(process.cwd(), '..', 'schema.sql'), 'utf8')
  ok(schemaSrc.split(/\r?\n/)[0].includes('历史 v1，已弃用；真实结构见 migrations.ts'),
    'schema.sql 顶部标注「历史 v1，已弃用；真实结构见 migrations.ts」')
  const migration46 = MIGRATIONS.find((m) => m.version === 46)
  const migration47 = MIGRATIONS.find((m) => m.version === 47)
  const migration48 = MIGRATIONS.find((m) => m.version === 48)
  const migration49 = MIGRATIONS.find((m) => m.version === 49)
  ok(migration46?.name === 'ref-integrity' && migration47?.name === 'hash-audit',
    '46 = ref-integrity、47 = hash-audit', `${migration46?.name}/${migration47?.name}`)
  ok(migration48?.name === 'media-file-merge' && migration49?.name === 'job-result-media-file',
    '48 = media-file-merge、49 = job-result-media-file',
    `${migration48?.name}/${migration49?.name}`)

  // ================================================================
  head('② 迁移 46：存量孤儿不阻断迁移，结果附 refCheck 样本')
  const oldPath = join(MIG, 'project.db')
  const old = buildOldDb(oldPath, 45)
  seedParents(old)
  seedHistoricalOrphans(old)
  ok(currentVersion(old) === 45, '旧库标记在 v45', String(currentVersion(old)))

  const migrated = migrate(old)
  ok(currentVersion(old) === 60 && migrated.applied.includes(46) && migrated.applied.includes(47),
    'v45 → v60（46/47/48/49/50/51/52/53/54/55/56/57/58/59/60 已应用）', JSON.stringify(migrated.applied.slice(-8)))
  ok(migrated.refCheck.total === 13,
    '迁移结果附 refCheck：存量孤儿 13 条', JSON.stringify(migrated.refCheck.byKind))
  ok(migrated.refCheck.samples.length === 13 && migrated.refCheck.samples.every((s) => s.kind && s.refBizId),
    '样本带 kind / refBizId / target', JSON.stringify(migrated.refCheck.samples[0]))
  ok(migrated.refCheck.byKind['doc_shot.scene_occurrence_biz_id'] === 1
    && migrated.refCheck.byKind['doc_relationship.shot_prop.target_biz_id'] === 1
    && migrated.refCheck.byKind['doc_media_usage.target_biz_id.result'] === 1,
    '按类型计数覆盖 shot / relationship / media_usage')
  ok(!('doc_media_usage.target_biz_id.asset' in migrated.refCheck.byKind),
    'target_type=asset 不校验（无对象表）')
  const triggerCount = get(old,
    `SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger' AND name LIKE 'doc_ref_check_%'`).n
  ok(triggerCount === 34, '迁移 46 建 34 条引用触发器（17 项检查 × INSERT/UPDATE）', String(triggerCount))
  ok(migrated.refCheck.byKind['doc_issue.object_biz_id'] === 1,
    'doc_issue 指向不存在对象被 refCheck 报出')

  // ================================================================
  head('③ 触发器：合法插入通过 / 指向不存在对象被拒 / 软删父对象仍可引用')
  const shotRow = (biz, ep, occ, scene, n) => old.prepare(
    `INSERT INTO doc_shot(biz_id, episode_biz_id, scene_occurrence_biz_id, scene_biz_id,
                          shot_number, created_at, updated_at)
     VALUES(?,?,?,?,?,?,?)`,
  ).run(biz, ep, occ, scene, n, T, T)

  let e = await catches(() => shotRow('SHOT_NEW', 'EP_1', 'OCC_1', 'SCENE_1', 10))
  ok(e === null, '合法镜头（集/场次/场景都存在）插入通过', String(e?.message ?? ''))

  e = await catches(() => shotRow('SHOT_BAD_EP', 'EP_GHOST', null, null, 11))
  ok(e !== null && /集不存在/.test(String(e.message)),
    '指向不存在的集被拒（中文原因）', String(e?.message ?? ''))

  e = await catches(() => shotRow('SHOT_BAD_OCC', 'EP_1', 'OCC_GHOST', null, 12))
  ok(e !== null && /场次不存在/.test(String(e.message)),
    '指向不存在的场次被拒', String(e?.message ?? ''))

  e = await catches(() => shotRow('SHOT_BAD_SCENE', 'EP_1', null, 'SCENE_GHOST', 13))
  ok(e !== null && /场景不存在/.test(String(e.message)),
    '指向不存在的场景被拒', String(e?.message ?? ''))

  e = await catches(() =>
    old.prepare(`UPDATE doc_shot SET episode_biz_id = 'EP_GHOST' WHERE biz_id = 'SHOT_NEW'`).run())
  ok(e !== null && /集不存在/.test(String(e.message)),
    'UPDATE 引用列也被拒（BEFORE UPDATE OF）', String(e?.message ?? ''))
  e = await catches(() =>
    old.prepare(`UPDATE doc_shot SET episode_biz_id = 'EP_2' WHERE biz_id = 'SHOT_NEW'`).run())
  ok(e === null, '合法 UPDATE（EP_1 → EP_2）通过', String(e?.message ?? ''))

  e = await catches(() => old.prepare(
    `INSERT INTO doc_script(biz_id, episode_biz_id, content, content_hash, created_at, updated_at)
     VALUES(?,?,?,?,?,?)`,
  ).run('SCRIPT_BAD', 'EP_GHOST', 'x', 'h', T, T))
  ok(e !== null && /doc_script\.episode_biz_id/.test(String(e.message)),
    'doc_script 指向不存在的集被拒', String(e?.message ?? ''))
  e = await catches(() => old.prepare(
    `INSERT INTO doc_script(biz_id, episode_biz_id, content, content_hash, created_at, updated_at)
     VALUES(?,?,?,?,?,?)`,
  ).run('SCRIPT_NO_EP', null, 'x', 'h2', T, T))
  ok(e === null, 'doc_script.episode_biz_id 为空（可空）通过')

  e = await catches(() => old.prepare(
    `INSERT INTO doc_scene_occurrence(biz_id, episode_biz_id, scene_number, created_at, updated_at)
     VALUES(?,?,?,?,?)`,
  ).run('OCC_BAD', 'EP_GHOST', 20, T, T))
  ok(e !== null && /doc_scene_occurrence\.episode_biz_id/.test(String(e.message)),
    'doc_scene_occurrence 指向不存在的集被拒', String(e?.message ?? ''))

  const promptInsert = (biz, ownerType, ownerId) => old.prepare(
    `INSERT INTO doc_prompt(biz_id, owner_type, owner_biz_id, prompt_type, content, created_at, updated_at)
     VALUES(?,?,?,?,?,?,?)`,
  ).run(biz, ownerType, ownerId, 'image', 'x', T, T)
  e = await catches(() => promptInsert('PROMPT_BAD', 'character', 'CHAR_GHOST'))
  ok(e !== null && /所有者不存在/.test(String(e.message)),
    'doc_prompt 指向不存在的所有者被拒', String(e?.message ?? ''))
  e = await catches(() => promptInsert('PROMPT_UP', 'Character', 'CHAR_1'))
  ok(e === null, 'owner_type 大小写容忍（Character）且对象存在 → 通过', String(e?.message ?? ''))

  const relInsert = (biz, kind, source, target) => old.prepare(
    `INSERT INTO doc_relationship(biz_id, relation_kind, source_biz_id, target_biz_id, created_at)
     VALUES(?,?,?,?,?)`,
  ).run(biz, kind, source, target, T)
  e = await catches(() => relInsert('REL_BAD_1', 'character_relation', 'CHAR_1', 'CHAR_GHOST'))
  ok(e !== null && /角色不存在/.test(String(e.message)),
    'character_relation 指向不存在的角色被拒', String(e?.message ?? ''))
  e = await catches(() => relInsert('REL_BAD_2', 'shot_character', 'SHOT_GHOST', 'CHAR_1'))
  ok(e !== null && /镜头不存在/.test(String(e.message)),
    'shot_character 的 source 必须是镜头', String(e?.message ?? ''))
  e = await catches(() => relInsert('REL_BAD_3', 'shot_prop', 'SHOT_OK', 'PROP_GHOST'))
  ok(e !== null && /道具不存在/.test(String(e.message)),
    'shot_prop 指向不存在的道具被拒', String(e?.message ?? ''))
  e = await catches(() => relInsert('REL_OK', 'shot_prop', 'SHOT_OK', 'PROP_1'))
  ok(e === null, '合法关系（shot_prop：镜头 + 道具）通过', String(e?.message ?? ''))

  const issueInsert = (biz, type, id) => old.prepare(
    `INSERT INTO doc_issue(biz_id, object_type, object_biz_id, description, created_at, updated_at)
     VALUES(?,?,?,?,?,?)`,
  ).run(biz, type, id, 'x', T, T)
  e = await catches(() => issueInsert('ISSUE_BAD', 'Shot', 'SHOT_GHOST'))
  ok(e !== null && /指向的对象不存在/.test(String(e.message)),
    'doc_issue 指向不存在对象被拒', String(e?.message ?? ''))
  e = await catches(() => issueInsert('ISSUE_OK', 'shot', 'SHOT_OK'))
  ok(e === null, 'doc_issue 指向存在镜头通过（object_type 大小写容忍）', String(e?.message ?? ''))
  e = await catches(() => issueInsert('ISSUE_NULL', null, null))
  ok(e === null, 'doc_issue.object_biz_id 为空（可空）通过')

  e = await catches(() => usage(old, 'MV_1', 'shot', 'SHOT_GHOST', T))
  ok(e !== null && /镜头不存在/.test(String(e.message)), 'usage(shot) 指向不存在镜头被拒',
    String(e?.message ?? ''))
  e = await catches(() => usage(old, 'MV_1', 'job', 'JOB_GHOST', T))
  ok(e !== null && /任务不存在/.test(String(e.message)), 'usage(job) 指向不存在任务被拒',
    String(e?.message ?? ''))
  e = await catches(() => usage(old, 'MV_1', 'result', 'RES_GHOST', T))
  ok(e !== null && /任务结果不存在/.test(String(e.message)), 'usage(result) 指向不存在结果被拒',
    String(e?.message ?? ''))
  e = await catches(() => usage(old, 'MV_1', 'asset', 'ASSET_GHOST', T))
  ok(e === null, 'usage(asset) 不校验（无对象表）', String(e?.message ?? ''))
  e = await catches(() => usage(old, 'MV_1', 'shot', 'SHOT_OK', T))
  ok(e === null, 'usage(shot) 指向存在镜头通过', String(e?.message ?? ''))

  // 软删保留历史：父对象软删后，子引用仍可写入
  old.prepare(`UPDATE doc_episode SET deleted_at = ? WHERE biz_id = 'EP_2'`).run(T)
  e = await catches(() => shotRow('SHOT_AFTER_SOFTDEL', 'EP_2', null, null, 30))
  ok(e === null, '软删父对象（EP_2.deleted_at）仍可被引用', String(e?.message ?? ''))
  ok((get(old, `SELECT deleted_at FROM doc_episode WHERE biz_id = 'EP_2'`)?.deleted_at ?? null) !== null,
    '父对象保持软删（触发器不改写它）')

  // 删除不受触发器拦截；refCheck 负责把由此产生的孤儿报出来
  const beforeDelete = refCheck(old).total
  old.prepare(`DELETE FROM doc_episode WHERE biz_id = 'EP_1'`).run()
  const afterDelete = refCheck(old)
  ok(afterDelete.total > beforeDelete,
    '物理删除父对象后 refCheck 报出更多孤儿', `${beforeDelete} → ${afterDelete.total}`)
  ok(afterDelete.byKind['doc_shot.episode_biz_id'] >= 4,
    '删除 EP_1 后镜头引用全部变孤儿',
    String(afterDelete.byKind['doc_shot.episode_biz_id'])) 
  ok(get(old, `SELECT COUNT(*) AS n FROM doc_shot WHERE episode_biz_id = 'EP_1'`).n > 0,
    'refCheck 只报告，不删子行')

  // ================================================================
  head('④ 迁移 47/48：47 只登记号段；48 合并重复并建 sha256 唯一索引')
  ok(!/CREATE\s+(UNIQUE\s+)?INDEX|ALTER\s+TABLE|CREATE\s+TABLE/i.test(SQL_047_HASH_AUDIT),
    '迁移 47 无 DDL（只登记号段 + 注释）')
  const insertFile = (biz, rel, sha) => old.prepare(
    `INSERT INTO doc_media_file(biz_id, rel_path, file_name, mime, size, sha256, source_type, created_at)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run(biz, rel, `${biz}.png`, 'image/png', 10, sha, 'imported', T)
  insertFile('IMG_DUP_A', 'media/images/characters/IMG_DUP_A.png', 'sha-dup-1')
  let e2 = await catches(() => insertFile('IMG_DUP_B', 'media/images/characters/IMG_DUP_B.png', 'sha-dup-1'))
  ok(e2 !== null && /UNIQUE|doc_media_file_sha_uq/.test(String(e2.message)),
    '同一 sha256 第二行被唯一索引拒绝（迁移 48 已收口）', String(e2?.message ?? ''))
  insertFile('IMG_DUP_C', 'media/images/characters/IMG_DUP_C.png', 'sha-dup-2')
  ok(all(old, `SELECT COUNT(*) AS n FROM doc_media_file WHERE sha256 LIKE 'sha-dup-%'`)[0].n === 2,
    '不同 sha256 仍可各插一行')
  let audit = hashAudit(old)
  ok(audit.duplicateGroups === 0 && audit.duplicateRows === 0,
    'hashAudit：唯一索引下没有重复组', JSON.stringify({ g: audit.duplicateGroups, r: audit.duplicateRows }))
  /** 唯一索引里有没有覆盖 sha256 的（biz_id / rel_path 的 UNIQUE 不算） */
  const uniqueIndexesOnSha = (db, table) => all(db, `PRAGMA index_list(${table})`)
    .filter((r) => Number(r.unique) === 1)
    .filter((r) => all(db, `PRAGMA index_info(${r.name})`).some((c) => String(c.name) === 'sha256'))
    .map((r) => String(r.name))
  ok(uniqueIndexesOnSha(old, 'doc_media_file').includes('doc_media_file_sha_uq'),
    'doc_media_file.sha256 上有 UNIQUE 索引 doc_media_file_sha_uq',
    JSON.stringify(uniqueIndexesOnSha(old, 'doc_media_file')))
  ok(all(old, `PRAGMA index_list(doc_media_file)`).some((r) => String(r.name) === 'doc_media_file_sha_idx'),
    'sha256 仍有普通索引（迁移 22）')
  ok(all(old, `PRAGMA table_info(doc_job_result)`).some((c) => String(c.name) === 'media_file_biz_id'),
    '迁移 49：doc_job_result 有 media_file_biz_id 列')
  old.close()

  // ================================================================
  head('⑤ 应用层：refCheck / hashAudit / 打开诊断 / maintain 输出')
  const proj = await api.project.create({ root: ROOT, name: '完整性治理第二批自检' })
  ok(proj.schemaVersion === TARGET_VERSION, `工程已建，schema_version = ${TARGET_VERSION}`, String(proj.schemaVersion))
  const db = sessionDb(ROOT)

  let apiRef = await api.project.refCheck({ root: ROOT })
  ok(apiRef.total === 0 && Object.keys(apiRef.byKind).length === 0,
    '新工程 refCheck 干净', JSON.stringify(apiRef))
  let apiHash = await api.project.hashAudit({ root: ROOT })
  ok(apiHash.totalFiles === 0 && apiHash.duplicateGroups === 0,
    '新工程 hashAudit 干净', JSON.stringify(apiHash))

  const ep = await api.workbench.createEpisode({ root: ROOT, title: 'legacy16 集' })
  const sc = await api.workbench.createScene({
    root: ROOT, episodeBizId: ep.episodeBizId, name: 'legacy16 场',
  })
  await api.workbench.createShot({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
  })
  // 模拟「删除父对象」造成的孤儿：DELETE 不受触发器约束，正是 refCheck 要报告的
  db.prepare(`DELETE FROM doc_episode WHERE biz_id = ?`).run(ep.episodeBizId)
  apiRef = await api.project.refCheck({ root: ROOT })
  ok(apiRef.total === 2, 'refCheck 报出删除父对象产生的 2 条孤儿', JSON.stringify(apiRef.byKind))
  ok((apiRef.byKind['doc_shot.episode_biz_id'] ?? 0) === 1
    && (apiRef.byKind['doc_scene_occurrence.episode_biz_id'] ?? 0) === 1,
    '两个类型各 1 条（镜头 / 场次）')

  resetOpenDiagnosticsCache()
  await api.project.info({ root: ROOT })
  const logDir = join(DATA, 'logs')
  let logText = ''
  try {
    logText = readdirSync(logDir)
      .filter((n) => n.endsWith('.log'))
      .map((n) => readFileSync(join(logDir, n), 'utf8'))
      .join('\n')
  } catch { /* 没写日志就按空内容断言失败 */ }
  ok(/孤儿引用/.test(logText) && /只报告/.test(logText) && /不自动修复/.test(logText),
    '打开工程诊断为「只报告、不自动修复」', logText.split('\n').find((l) => l.includes('孤儿引用')) ?? '')
  ok(!/已修复|已删除孤儿/.test(logText), '诊断没有「已修复 / 已删除孤儿」的表述')
  const afterInfo = await api.project.refCheck({ root: ROOT })
  ok(afterInfo.total === 2, '打开诊断不修不删（孤儿仍 2 条）', String(afterInfo.total))
  ok(get(db, `SELECT COUNT(*) AS n FROM doc_episode WHERE biz_id = ?`, ep.episodeBizId).n === 0,
    '被删的集没有被诊断重建')

  const opened = onProjectOpened(ROOT)
  ok(opened.recovered === 0, 'onProjectOpened 打开工程时也跑诊断（不抛错）', String(opened.recovered))
  const afterStartupOpen = await api.project.refCheck({ root: ROOT })
  ok(afterStartupOpen.total === 2, '启动打开路径同样只报告、不修不删', String(afterStartupOpen.total))

  const insertDupFile = (biz, rel, sha) => db.prepare(
    `INSERT INTO doc_media_file(biz_id, rel_path, file_name, mime, size, sha256, source_type, created_at)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run(biz, rel, `${biz}.png`, 'image/png', 10, sha, 'imported', Date.now())
  insertDupFile('IMG_API_A', 'media/images/characters/IMG_API_A.png', 'sha-api-a')
  insertDupFile('IMG_API_B', 'media/images/characters/IMG_API_B.png', 'sha-api-b')
  apiHash = await api.project.hashAudit({ root: ROOT })
  ok(apiHash.duplicateGroups === 0 && apiHash.duplicateRows === 0,
    'project.hashAudit 在唯一索引下报 0 组重复', JSON.stringify({ r: apiHash.duplicateRows }))
  const maintain = await api.project.maintain({ root: ROOT, walCheckpoint: false })
  ok(maintain.hashAudit.duplicateGroups === 0 && maintain.hashAudit.duplicateRows === 0,
    'project.maintain 输出带 hashAudit 统计（0 重复）', JSON.stringify({ r: maintain.hashAudit.duplicateRows }))
  e = await catches(() => insertDupFile('IMG_API_C', 'media/images/characters/IMG_API_C.png', 'sha-api-a'))
  ok(e !== null && /UNIQUE|doc_media_file_sha_uq/.test(String(e.message)),
    'API 场景下同 sha256 再插被唯一索引拒绝（不放宽）', String(e?.message ?? ''))
  const uniqueIdx = all(db, `PRAGMA index_list(doc_media_file)`)
    .filter((r) => Number(r.unique) === 1)
    .filter((r) => all(db, `PRAGMA index_info(${r.name})`).some((c) => String(c.name) === 'sha256'))
  ok(uniqueIdx.length === 1 && String(uniqueIdx[0].name) === 'doc_media_file_sha_uq',
    '工程库里 sha256 唯一索引存在', JSON.stringify(uniqueIdx.map((r) => r.name)))

  // ================================================================
  head('⑥ 单实例：纯函数判断（不启动 Electron）')
  ok(singleInstanceRole(true) === 'primary', '拿到锁 → 主实例')
  ok(singleInstanceRole(false) === 'secondary', '拿不到锁 → 次实例（应退出）')
  ok(secondInstanceAction({ count: 0, minimized: false, visible: false }) === 'none',
    '没有存活窗口 → 什么都不做')
  ok(secondInstanceAction({ count: 1, minimized: true, visible: true }) === 'restore-and-focus',
    '窗口最小化 → 还原并聚焦')
  ok(secondInstanceAction({ count: 1, minimized: false, visible: false }) === 'focus',
    '窗口隐藏 → 显示并聚焦')
  ok(secondInstanceAction({ count: 2, minimized: false, visible: true }) === 'focus',
    '已有窗口 → 聚焦第一个')

  // ================================================================
  head('⑦ 迁移号注释不改行为')
  ok(TARGET_VERSION === Math.max(...MIGRATIONS.map((m) => m.version)),
    'TARGET_VERSION 仍由迁移列表算（不写死）')
  ok(currentVersion(db) === TARGET_VERSION, '工程库版本仍由 meta.schema_version 决定', String(currentVersion(db)))
  ok(APP_TARGET_VERSION === Math.max(...APP_MIGRATIONS.map((m) => m.version)),
    'APP_TARGET_VERSION 仍由 app.db 迁移列表算')
  const check = await api.project.info({ root: ROOT })
  ok(check.schemaVersion === TARGET_VERSION && check.targetVersion === TARGET_VERSION,
    'project.info 的 schemaVersion / targetVersion 一致',
    `${check.schemaVersion}/${check.targetVersion}`)
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
} finally {
  closeAllSessions()
  for (const d of [ROOT, DATA, MIG]) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
  }
  console.log('\n测试数据已删除')
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— 数据库完整性治理第二批（迁移 46–49 + 审计 + 单实例 + 号段注释）可用')
