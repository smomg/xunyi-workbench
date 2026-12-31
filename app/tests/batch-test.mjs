#!/usr/bin/env node
/**
 * 迁移 27（状态字典）自检。
 *
 *   node .cache/status-migration-test.mjs
 *
 * ① 造一个 v26 库（迁到 26，写入旧状态数据）→ 升 27
 * ② 断言：状态映射 / result.file_status / review_status / 默认唯一 / 表结构与索引 / 旧列数据
 * ③ 新库直接建到 27：新状态可写，非法状态被 CHECK 拒绝
 */

import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { MIGRATIONS, TARGET_VERSION, migrate, currentVersion } from '../src/main/db/migrations.ts'
import { openDb } from '../src/main/db/connection.ts'

const ROOT = resolve('.cache', `status-migration-${Date.now()}`)
const V26_DB = join(ROOT, 'v26.db')
const FRESH_DB = join(ROOT, 'fresh.db')
mkdirSync(ROOT, { recursive: true })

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
function head(t) {
  console.log(`\n${t}`)
}
function cols(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => String(c.name))
}
function idxNames(db, table) {
  return db.prepare(`PRAGMA index_list(${table})`).all().map((i) => String(i.name))
}

/** 只跑到 26，模拟「升级前的旧库」 */
function buildV26(path) {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  for (const m of [...MIGRATIONS].sort((a, b) => a.version - b.version)) {
    if (m.version > 26) break
    db.exec(m.sql)
  }
  db.prepare(`INSERT INTO meta(key,value) VALUES('schema_version','26')
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run()
  return db
}

const OLD_JOBS = [
  // biz_id, status, phase, kind
  ['JOB_000001', 'waiting', 'submit', 'image'],
  ['JOB_000002', 'running', 'submit', 'image'],
  ['JOB_000003', 'running', 'generate', 'video'],
  ['JOB_000004', 'running', 'fetch', 'video'],
  ['JOB_000005', 'needs_confirm', 'submit', 'image'],
  ['JOB_000006', 'completed', 'fetch', 'image'],
  ['JOB_000007', 'partial', 'fetch', 'video'],
  ['JOB_000008', 'failed', 'generate', 'video'],
  ['JOB_000009', 'cancelled', 'submit', 'image'],
]
const EXPECT_JOB = {
  JOB_000001: ['pending', 'submit'],
  JOB_000002: ['submitting', 'submit'],
  JOB_000003: ['generating', 'generate'],
  JOB_000004: ['generating', 'fetch'],
  JOB_000005: ['unknown', 'submit'],
  JOB_000006: ['succeeded', 'fetch'],
  JOB_000007: ['succeeded', 'fetch'],
  JOB_000008: ['failed', 'generate'],
  JOB_000009: ['cancelled', 'submit'],
}

const ROOT_DB = buildV26(V26_DB)
const now = 1767225600000

ROOT_DB.exec('BEGIN')
for (const [biz, status, phase, kind] of OLD_JOBS) {
  ROOT_DB.prepare(
    `INSERT INTO doc_job(biz_id, kind, status, phase, provider_id, model_id,
                         request_json, retryable, created_at, updated_at)
     VALUES(?,?,?,?, 'mock', 'mock-v1', ?, 0, ?, ?)`,
  ).run(biz, kind, status, phase, JSON.stringify({ note: `${status}/${phase}` }), now, now)
}
const jobId = (biz) => ROOT_DB.prepare(`SELECT id FROM doc_job WHERE biz_id = ?`).get(biz).id

// 三种旧结果状态（挂在不同任务上，保证外键可验证）
const OLD_RESULTS = [
  ['RES_000001', jobId('JOB_000006'), 'pending', null],
  ['RES_000002', jobId('JOB_000006'), 'downloaded', 'media/images/shots/IMG_000001.png'],
  ['RES_000003', jobId('JOB_000007'), 'failed', null],
]
for (const [biz, jid, status, localPath] of OLD_RESULTS) {
  ROOT_DB.prepare(
    `INSERT INTO doc_job_result(biz_id, job_id, media_type, result_url, local_path, status, created_at)
     VALUES(?,?, 'image', 'https://example.test/x.png', ?, ?, ?)`,
  ).run(biz, jid, localPath, status, now)
}

// 三个物理文件 + 三个版本：pending / adopted(默认) / rejected
for (let i = 1; i <= 3; i += 1) {
  ROOT_DB.prepare(
    `INSERT INTO doc_media_file(biz_id, rel_path, file_name, mime, size, sha256, source_type, created_at)
     VALUES(?,?,?, 'image/png', 10, ?, 'imported', ?)`,
  ).run(`IMG_00000${i}`, `media/images/characters/IMG_00000${i}.png`, `IMG_00000${i}.png`, `sha-${i}`, now)
}
const OLD_VERSIONS = [
  ['MV_000001', 'IMG_000001', 'pending', 0],
  ['MV_000002', 'IMG_000002', 'adopted', 1],
  ['MV_000003', 'IMG_000003', 'rejected', 0],
]
for (const [biz, fileBiz, review, isDefault] of OLD_VERSIONS) {
  ROOT_DB.prepare(
    `INSERT INTO doc_media_version(biz_id, media_file_biz_id, asset_type, asset_biz_id,
                                   media_kind, review_status, is_default, created_at)
     VALUES(?,?, 'character', 'CHAR_000001', 'image', ?, ?, ?)`,
  ).run(biz, fileBiz, review, isDefault, now)
}
ROOT_DB.exec('COMMIT')

const beforeJobCount = ROOT_DB.prepare(`SELECT COUNT(*) AS n FROM doc_job`).get().n
const beforeResultCount = ROOT_DB.prepare(`SELECT COUNT(*) AS n FROM doc_job_result`).get().n

// ---------- 升到 27 ----------
const migrated = migrate(ROOT_DB)
ok(currentVersion(ROOT_DB) === TARGET_VERSION, `schema_version 升到 ${TARGET_VERSION}`, JSON.stringify(migrated))
ok(migrated.from === 26 && migrated.applied.includes(27) && migrated.applied.includes(28), '只应用迁移 27、28', JSON.stringify(migrated.applied))

head('① doc_job：7 旧状态 → 8 新状态')
ok(
  Number(ROOT_DB.prepare(`SELECT COUNT(*) AS n FROM doc_job`).get().n) === Number(beforeJobCount),
  '任务行数一行不丢',
  `${beforeJobCount}`,
)
for (const [biz, status, phase] of OLD_JOBS) {
  const row = ROOT_DB.prepare(`SELECT status, phase, request_json FROM doc_job WHERE biz_id = ?`).get(biz)
  const [wantStatus, wantPhase] = EXPECT_JOB[biz]
  ok(
    row?.status === wantStatus && row?.phase === wantPhase && row?.request_json === JSON.stringify({ note: `${status}/${phase}` }),
    `${biz}：${status}/${phase} → ${row?.status}/${row?.phase}`,
    row?.request_json ? 'request_json 保留' : 'request_json 丢了',
  )
}
const statusCol = ROOT_DB.prepare(`PRAGMA table_info(doc_job)`).all().find((c) => c.name === 'status')
ok(statusCol?.dflt_value === "'pending'", 'doc_job.status 默认值 = pending', String(statusCol?.dflt_value))
ok(
  ['doc_job_status_idx', 'doc_job_kind_idx', 'doc_job_shot_idx'].every((i) => idxNames(ROOT_DB, 'doc_job').includes(i)),
  'doc_job 三个索引齐全',
  idxNames(ROOT_DB, 'doc_job').join(','),
)
ok(
  cols(ROOT_DB, 'doc_job').length === 19,
  'doc_job 19 列齐全（旧 19 列未丢）',
  String(cols(ROOT_DB, 'doc_job').length),
)
const jobFks = ROOT_DB.prepare(`PRAGMA foreign_key_list(doc_job_result)`).all()
ok(
  jobFks.length > 0 && jobFks.every((f) => f.table === 'doc_job'),
  '子表外键仍指向 doc_job（改名未改写外键）',
  jobFks.map((f) => `${f.table}.${f.from}→${f.to}`).join(','),
)
const fkViolations = ROOT_DB.prepare(`PRAGMA foreign_key_check`).all()
ok(fkViolations.length === 0, '迁移后外键完整性检查通过', JSON.stringify(fkViolations))

head('② doc_job_result：file_status 回填')
ok(
  Number(ROOT_DB.prepare(`SELECT COUNT(*) AS n FROM doc_job_result`).get().n) === Number(beforeResultCount),
  '结果行数一行不丢',
  `${beforeResultCount}`,
)
const expectFile = {
  RES_000001: ['not_downloaded', 'pending'],
  RES_000002: ['downloaded', 'downloaded'],
  RES_000003: ['download_failed', 'failed'],
}
for (const [biz, [wantFile, wantLegacy]] of Object.entries(expectFile)) {
  const row = ROOT_DB.prepare(`SELECT file_status, status FROM doc_job_result WHERE biz_id = ?`).get(biz)
  ok(row?.file_status === wantFile && row?.status === wantLegacy, `${biz}：status=${wantLegacy} → file_status=${row?.file_status}`)
}
ok(
  cols(ROOT_DB, 'doc_job_result').includes('file_status') &&
    ROOT_DB.prepare(`PRAGMA table_info(doc_job_result)`).all().find((c) => c.name === 'file_status')?.notnull === 1,
  'file_status 列存在且 NOT NULL',
)

head('③ doc_media_file：lifecycle / deleted_at / status')
const fileCols = cols(ROOT_DB, 'doc_media_file')
ok(
  fileCols.includes('lifecycle') && fileCols.includes('deleted_at') && fileCols.includes('status'),
  '三列都在',
  fileCols.join(','),
)
const f1 = ROOT_DB.prepare(`SELECT lifecycle, deleted_at, status FROM doc_media_file WHERE biz_id='IMG_000001'`).get()
ok(f1?.lifecycle === 'active' && f1?.deleted_at === null && f1?.status === 'ok', '旧行回填 active / null / ok', JSON.stringify(f1))

head('④ doc_media_version：review_status 映射 + view_kind + 默认唯一')
const expectReview = { MV_000001: 'candidate', MV_000002: 'adopted', MV_000003: 'deleted' }
for (const [biz, want] of Object.entries(expectReview)) {
  const row = ROOT_DB.prepare(`SELECT review_status, view_kind, media_kind, is_default, created_at FROM doc_media_version WHERE biz_id = ?`).get(biz)
  ok(
    row?.review_status === want && row?.view_kind === '' && row?.media_kind === 'image' && Number(row?.created_at) === now,
    `${biz}：review_status=${row?.review_status}、view_kind=''`,
  )
}
ok(
  Number(ROOT_DB.prepare(`SELECT COUNT(*) AS n FROM doc_media_version`).get().n) === 3,
  '版本行数一行不丢',
)
const def = ROOT_DB.prepare(`SELECT biz_id FROM doc_media_version WHERE is_default = 1`).all()
ok(def.length === 1 && def[0].biz_id === 'MV_000002', '原默认仍在（MV_000002）', JSON.stringify(def))
const defIdx = ROOT_DB.prepare(`PRAGMA index_info(doc_media_version_default_uq)`).all().map((c) => String(c.name))
ok(
  defIdx.join(',') === 'asset_type,asset_biz_id,media_kind,view_kind',
  '默认唯一索引 = (asset_type, asset_biz_id, media_kind, view_kind)',
  defIdx.join(','),
)
const defIdxMeta = ROOT_DB.prepare(`PRAGMA index_list(doc_media_version)`).all().find((i) => i.name === 'doc_media_version_default_uq')
ok(Number(defIdxMeta?.partial) === 1, '默认唯一索引是部分索引（WHERE is_default=1）')
ok(
  idxNames(ROOT_DB, 'doc_media_version').includes('doc_media_version_asset_idx') &&
    idxNames(ROOT_DB, 'doc_media_version').includes('doc_media_version_file_idx'),
  '原有索引重建齐全',
  idxNames(ROOT_DB, 'doc_media_version').join(','),
)
// 同一 (asset_type, asset_biz_id, media_kind, view_kind) 不能有两个默认
let dupDefault = null
try {
  ROOT_DB.prepare(
    `INSERT INTO doc_media_version(biz_id, media_file_biz_id, asset_type, asset_biz_id,
                                   media_kind, view_kind, review_status, is_default, created_at)
     VALUES('MV_000004','IMG_000003','character','CHAR_000001','image','','candidate',1,?)`,
  ).run(now)
} catch (e) {
  dupDefault = e
}
ok(dupDefault !== null, '同资产同类别同视图第二个默认被唯一索引拒绝')

ROOT_DB.close()

head('⑤ 新库直接建到 27：8 态可写、非法状态被拒')
const FRESH = openDb(FRESH_DB)
const freshMigrated = migrate(FRESH)
ok(currentVersion(FRESH) === TARGET_VERSION && freshMigrated.applied.includes(27), `空库一次建到 ${TARGET_VERSION}`, JSON.stringify(freshMigrated.applied.length))

const NEW_STATUSES = ['pending', 'submitting', 'queued', 'generating', 'succeeded', 'failed', 'unknown', 'cancelled']
for (let i = 0; i < NEW_STATUSES.length; i += 1) {
  const status = NEW_STATUSES[i]
  let err = null
  try {
    FRESH.prepare(
      `INSERT INTO doc_job(biz_id, kind, status, phase, provider_id, model_id, created_at, updated_at)
       VALUES(?, 'image', ?, 'submit', 'mock', 'mock-v1', ?, ?)`,
    ).run(`JOB_F${i}`, status, now, now)
  } catch (e) {
    err = e
  }
  ok(err === null, `新状态 ${status} 可写入`, err ? String(err.message) : '')
}
let badJob = null
try {
  FRESH.prepare(
    `INSERT INTO doc_job(biz_id, kind, status, phase, provider_id, model_id, created_at, updated_at)
     VALUES('JOB_BAD','image','waiting','submit','mock','mock-v1',?,?)`,
  ).run(now, now)
} catch (e) {
  badJob = e
}
ok(badJob !== null, '旧状态 waiting 被 CHECK 拒绝', badJob ? 'constraint failed' : '竟然写进去了')
ok(
  Number(FRESH.prepare(`SELECT COUNT(*) AS n FROM doc_job WHERE status='pending'`).get().n) === 1,
  '新库 status 默认 pending',
)

FRESH.close()

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length) {
  console.log('失败项：' + fails.join('、'))
  process.exitCode = 1
}

// 测完删测试工程
rmSync(ROOT, { recursive: true, force: true })
console.log(`🧹 已删除测试工程 ${ROOT}`)
