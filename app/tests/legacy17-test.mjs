#!/usr/bin/env node
/**
 * legacy17 自检 —— 迁移 48/49 + 工程锁（任务 A–C）。
 *
 * 覆盖：
 *   ① 迁移 48：同一 sha256 的两个文件行 + 版本 / 镜头参考 / 音色引用 / 额外 TEXT 列引用
 *      → 合并为 1 行；三类（及额外列）引用都指向 canonical；change_log 有 media-file-merge
 *   ② 迁移 48：sha256 唯一索引存在；再插同 hash 被拒；同 hash 不同 size 直接 ABORT 保留备份
 *   ③ 迁移 49：结果按 local_path = rel_path 唯一匹配回填；缺失 / 歧义留 NULL；索引存在
 *   ④ 新下载 / 保存结果写 media_file_biz_id（下载器传身份；保存时补写）
 *   ⑤ 工程锁：新锁可写；异地 24h 内只告警不拒绝；过期锁可覆盖；release 只删本进程的锁
 *
 * 不联网、不启动 Electron；测试数据写 `.cache/`，跑完删除。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { hostname as osHostname } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { appApi as api, closeAllSessions, sessionDb } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'
import {
  MIGRATIONS,
  TARGET_VERSION,
  currentVersion,
  migrate,
} from '../src/main/db/migrations.ts'
import { hashAudit } from '../src/main/db/integrity-audit.ts'
import { checkProjectOpen } from '../src/main/project/open-check.ts'
import {
  PROJECT_LOCK_FILE,
  PROJECT_LOCK_TTL_MS,
  PROJECT_LOCK_WARNING,
  inspectProjectLock,
  lockWarningOf,
  parseProjectLock,
  projectLockPath,
  readProjectLock,
  releaseProjectLock,
} from '../src/main/project/project-lock.ts'
import { readLogs } from '../src/main/settings/log.ts'
import { markResultDownloaded } from '../src/main/jobs/store.ts'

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
const sha = (buf) => createHash('sha256').update(buf).digest('hex')

const CACHE = join(process.cwd(), '.cache')
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const ROOT = join(CACHE, `legacy17-root-${STAMP}`)
const DATA = join(CACHE, `legacy17-data-${STAMP}`)
const MIG = join(CACHE, `legacy17-migrate-${STAMP}`)
for (const d of [MIG, DATA]) mkdirSync(d, { recursive: true })
setAppMeta({ name: 'legacy17', version: 'test', dataDir: DATA })
const T = Date.now()

/** 造旧库（只跑到 maxVersion；后加的迁移不参与存量数据） */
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

function insertFile(db, biz, rel, hash, size = 10) {
  db.prepare(
    `INSERT INTO doc_media_file(biz_id, rel_path, file_name, mime, size, sha256, source_type, created_at)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run(biz, rel, `${biz}.png`, 'image/png', size, hash, 'imported', T)
}

function insertJob(db, biz) {
  db.prepare(
    `INSERT INTO doc_job(biz_id, kind, status, phase, provider_id, model_id, created_at, updated_at)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run(biz, 'image', 'succeeded', 'fetch', 'mock', 'mock-image-1', T, T)
  return Number(get(db, `SELECT id FROM doc_job WHERE biz_id = ?`, biz).id)
}

function insertResult(db, biz, jobId, localPath) {
  db.prepare(
    `INSERT INTO doc_job_result(biz_id, job_id, media_type, local_path, status, file_status, created_at)
     VALUES(?,?,?,?,?,?,?)`,
  ).run(biz, jobId, 'image', localPath, 'downloaded', localPath ? 'downloaded' : 'not_downloaded', T)
  return Number(get(db, `SELECT id FROM doc_job_result WHERE biz_id = ?`, biz).id)
}

function indexNames(db, table) {
  return all(db, `PRAGMA index_list(${table})`).map((r) => String(r.name))
}

try {
  // ================================================================
  head('① 迁移 48：重复媒体文件按 sha256 合并，所有引用指向 canonical')
  const mergePath = join(MIG, 'merge.db')
  const mergeDb = buildOldDb(mergePath, 47)
  insertFile(mergeDb, 'IMG_DUP_A', 'media/images/characters/IMG_DUP_A.png', 'sha-merge-1', 10)
  insertFile(mergeDb, 'IMG_DUP_B', 'media/images/characters/IMG_DUP_B.png', 'sha-merge-1', 10)
  insertFile(mergeDb, 'IMG_UNIQ', 'media/images/characters/IMG_UNIQ.png', 'sha-merge-unique', 11)
  mergeDb.prepare(
    `INSERT INTO doc_media_version(
       biz_id, media_file_biz_id, asset_type, asset_biz_id, media_kind, view_kind,
       review_status, is_default, version_no, created_at)
     VALUES('MV_1', 'IMG_DUP_B', 'character', 'CHAR_1', 'image', '', 'candidate', 0, 1, ?)`,
  ).run(T)
  mergeDb.prepare(
    `INSERT INTO doc_shot_ref(biz_id, shot_biz_id, media_file_biz_id, source_kind, created_at)
     VALUES('REF_1', 'SHOT_1', 'IMG_DUP_B', 'import', ?)`,
  ).run(T)
  mergeDb.prepare(
    `INSERT INTO doc_voice_reference(biz_id, character_biz_id, media_file_biz_id, created_at)
     VALUES('VR_1', 'CHAR_1', 'IMG_DUP_B', ?)`,
  ).run(T)
  // 额外 TEXT media_file_biz_id 列：迁移必须扫 sqlite_master 一并改，不写死表清单
  mergeDb.exec(
    `CREATE TABLE legacy17_extra_ref (id INTEGER PRIMARY KEY, media_file_biz_id TEXT);
     INSERT INTO legacy17_extra_ref(id, media_file_biz_id) VALUES(1, 'IMG_DUP_B');`,
  )
  const jobId = insertJob(mergeDb, 'JOB_1')
  insertResult(mergeDb, 'RES_OK', jobId, 'media/images/characters/IMG_UNIQ.png')
  insertResult(mergeDb, 'RES_MISSING', jobId, 'media/missing/IMG_NOPE.png')
  insertResult(mergeDb, 'RES_NULLPATH', jobId, null)
  const dupBId = Number(get(mergeDb, `SELECT id FROM doc_media_file WHERE biz_id = 'IMG_DUP_B'`).id)

  ok(TARGET_VERSION === 60, 'TARGET_VERSION = 60', String(TARGET_VERSION))
  const migrated = migrate(mergeDb)
  ok(migrated.applied.includes(48) && migrated.applied.includes(49),
    '迁移 48 / 49 已应用', JSON.stringify(migrated.applied.slice(-4)))
  ok(currentVersion(mergeDb) === TARGET_VERSION, `schema_version = ${TARGET_VERSION}`, String(currentVersion(mergeDb)))

  const files = all(mergeDb, `SELECT biz_id, rel_path, sha256 FROM doc_media_file ORDER BY id`)
  ok(files.length === 2 && files.every((f) => f.sha256 !== 'sha-merge-1' || f.biz_id === 'IMG_DUP_A'),
    '重复行合并为 1 行（canonical = id 最小）', JSON.stringify(files.map((f) => f.biz_id)))
  ok(!files.some((f) => f.biz_id === 'IMG_DUP_B'), '重复行 IMG_DUP_B 已删除')
  ok(files.some((f) => f.biz_id === 'IMG_DUP_A' && f.rel_path.endsWith('IMG_DUP_A.png')),
    'canonical 行保留自己的 rel_path（磁盘文件不动）')

  ok(get(mergeDb, `SELECT media_file_biz_id FROM doc_media_version WHERE biz_id = 'MV_1'`).media_file_biz_id
    === 'IMG_DUP_A', 'doc_media_version 引用改到 canonical')
  ok(get(mergeDb, `SELECT media_file_biz_id FROM doc_shot_ref WHERE biz_id = 'REF_1'`).media_file_biz_id
    === 'IMG_DUP_A', 'doc_shot_ref 引用改到 canonical')
  ok(get(mergeDb, `SELECT media_file_biz_id FROM doc_voice_reference WHERE biz_id = 'VR_1'`).media_file_biz_id
    === 'IMG_DUP_A', 'doc_voice_reference 引用改到 canonical')
  ok(get(mergeDb, `SELECT media_file_biz_id FROM legacy17_extra_ref WHERE id = 1`).media_file_biz_id
    === 'IMG_DUP_A', '额外 TEXT media_file_biz_id 列也被扫描并改到 canonical')

  const logs = all(
    mergeDb,
    `SELECT entity_id, before_json, after_json, note FROM change_log
      WHERE op = 'media-file-merge' ORDER BY id`,
  )
  ok(logs.length === 1 && Number(logs[0].entity_id) === dupBId,
    '每条合并写一条 change_log（entity_id = 被合并行）', JSON.stringify(logs.map((l) => l.entity_id)))
  const before = JSON.parse(logs[0].before_json)
  const after = JSON.parse(logs[0].after_json)
  ok(before.biz_id === 'IMG_DUP_B' && after.biz_id === 'IMG_DUP_A'
    && before.rel_path && after.rel_path && before.sha256 === 'sha-merge-1' && after.sha256 === 'sha-merge-1',
    'change_log 记录 from/to/rel_path/hash',
    `${before.biz_id}→${after.biz_id}`)
  ok(/磁盘文件不动/.test(String(logs[0].note ?? '')), 'change_log 注明磁盘文件不动')

  // ================================================================
  head('② 迁移 48：唯一索引生效；同 hash 不同 size 直接 ABORT 并保留备份')
  ok(indexNames(mergeDb, 'doc_media_file').includes('doc_media_file_sha_uq'),
    '唯一索引 doc_media_file_sha_uq 存在')
  let e = null
  try {
    insertFile(mergeDb, 'IMG_DUP_C', 'media/images/characters/IMG_DUP_C.png', 'sha-merge-1', 10)
  } catch (err) {
    e = err
  }
  ok(e !== null && /UNIQUE/.test(String(e.message)), '再插同 sha256 被唯一索引拒绝', String(e?.message ?? ''))
  ok(hashAudit(mergeDb).duplicateGroups === 0, 'hashAudit 在迁移后为 0 组重复')
  mergeDb.close()

  const badPath = join(MIG, 'bad.db')
  const badDb = buildOldDb(badPath, 47)
  insertFile(badDb, 'IMG_BAD_A', 'media/images/characters/IMG_BAD_A.png', 'sha-bad', 10)
  insertFile(badDb, 'IMG_BAD_B', 'media/images/characters/IMG_BAD_B.png', 'sha-bad', 11)
  e = null
  try {
    migrate(badDb)
  } catch (err) {
    e = err
  }
  ok(e !== null && /内容长度不同/.test(String(e.message)),
    '同 sha256 不同 size → 迁移 ABORT（不猜）', String(e?.message ?? '').slice(0, 80))
  ok(currentVersion(badDb) === 47, 'ABORT 后版本停在 47（事务回滚）', String(currentVersion(badDb)))
  ok(!indexNames(badDb, 'doc_media_file').includes('doc_media_file_sha_uq'), 'ABORT 后不建唯一索引')
  let backups = []
  try {
    backups = readdirSync(join(MIG, '.backup')).filter((n) => n.startsWith('pre-migrate-47-'))
  } catch { /* 没备份就断言失败 */ }
  ok(backups.length >= 1, '迁移前备份保留', backups[0] ?? '')
  ok(get(badDb, `SELECT COUNT(*) AS n FROM doc_media_file`).n === 2, 'ABORT 后重复行原样保留')
  badDb.close()

  // ================================================================
  head('③ 迁移 49：结果回填（唯一匹配 / 缺失 / 无路径）')
  const mergedDb = new DatabaseSync(mergePath)
  const resRows = all(
    mergedDb,
    `SELECT biz_id, media_file_biz_id FROM doc_job_result ORDER BY id`,
  )
  const byBiz = new Map(resRows.map((r) => [String(r.biz_id), r.media_file_biz_id]))
  ok(byBiz.get('RES_OK') === 'IMG_UNIQ', 'local_path = rel_path 唯一匹配 → 回填文件 ID',
    String(byBiz.get('RES_OK')))
  ok(byBiz.get('RES_MISSING') === null, '匹配不到文件 → 保持 NULL', String(byBiz.get('RES_MISSING')))
  ok(byBiz.get('RES_NULLPATH') === null, '没有 local_path → 保持 NULL', String(byBiz.get('RES_NULLPATH')))
  ok(indexNames(mergedDb, 'doc_job_result').includes('doc_job_result_media_file_idx'),
    '迁移 49 建 doc_job_result_media_file_idx')
  mergedDb.close()

  // ================================================================
  head('④ 新下载 / 保存结果写 media_file_biz_id')
  const proj = await api.project.create({ root: ROOT, name: 'legacy17 自检' })
  ok(proj.schemaVersion === TARGET_VERSION, `工程已建，schema_version = ${TARGET_VERSION}`, String(proj.schemaVersion))
  const db = sessionDb(ROOT)
  const char = await api.asset.create({ root: ROOT, assetType: 'character', name: '锁测试角色' })

  const png = Buffer.from('legacy17-png-bytes')
  const pngSha = sha(png)
  mkdirSync(join(ROOT, 'media', 'images', 'characters'), { recursive: true })
  writeFileSync(join(ROOT, 'media', 'images', 'characters', 'IMG_900001.png'), png)
  db.prepare(
    `INSERT INTO doc_media_file(
       biz_id, rel_path, file_name, mime, size, sha256, source_type,
       lifecycle, status, created_at
     ) VALUES('IMG_900001', 'media/images/characters/IMG_900001.png', 'IMG_900001.png',
              'image/png', ?, ?, 'generated', 'active', 'ok', ?)`,
  ).run(png.length, pngSha, T)
  const jobId2 = insertJob(db, 'JOB_17_SAVE')
  const saveResultId = insertResult(db, 'RES_17_SAVE', jobId2, 'media/images/characters/IMG_900001.png')
  ok(get(db, `SELECT media_file_biz_id FROM doc_job_result WHERE id = ?`, saveResultId).media_file_biz_id
    === null, '旧结果行初始没有 media_file_biz_id')
  const saved = await api.media.saveResult({
    root: ROOT,
    resultBizId: 'RES_17_SAVE',
    assetType: 'character',
    assetBizId: char.bizId,
  })
  ok(saved.reused === false && saved.mediaFileBizId === 'IMG_900001',
    '保存结果建版本并引用文件身份', `${saved.versionBizId} / ${saved.mediaFileBizId}`)
  ok(get(db, `SELECT media_file_biz_id FROM doc_job_result WHERE id = ?`, saveResultId).media_file_biz_id
    === 'IMG_900001', '保存结果时补写结果行的 media_file_biz_id')
  const saveLog = get(
    db,
    `SELECT COUNT(*) AS n FROM change_log WHERE op = 'job-result-media-file' AND entity_id = ?`,
    saveResultId,
  )
  ok(Number(saveLog.n) === 1, '补写文件身份写 change_log')

  // 下载成功：调用方直接给文件身份（新下载路径）
  const dlJobId = insertJob(db, 'JOB_17_DL')
  const dlResultId = insertResult(db, 'RES_17_DL', dlJobId, 'media/images/characters/IMG_900001.png')
  markResultDownloaded(db, dlResultId, 'media/images/characters/IMG_900001.png', 'IMG_900001')
  ok(get(db, `SELECT media_file_biz_id FROM doc_job_result WHERE id = ?`, dlResultId).media_file_biz_id
    === 'IMG_900001', '新下载写入调用方给出的文件身份（不是只按路径）')
  const dlLog = get(
    db,
    `SELECT after_json FROM change_log WHERE op = 'job-result-downloaded' AND entity_id = ? ORDER BY id DESC LIMIT 1`,
    dlResultId,
  )
  ok(JSON.parse(dlLog.after_json).media_file_biz_id === 'IMG_900001',
    '下载 change_log 记录 media_file_biz_id')

  // ================================================================
  head('⑤ 工程锁：正常打开/释放、占用提示、过期覆盖、强制打开留痕')
  const lockPath = projectLockPath(ROOT)
  ok(lockPath === join(ROOT, PROJECT_LOCK_FILE), '锁文件路径 = <root>/.wb-project.lock', lockPath)

  // 正常打开：project.info 写锁（锁内容含 pid / host / createdAt）
  await api.project.info({ root: ROOT })
  const own = readProjectLock(ROOT)
  ok(existsSync(lockPath) && own !== null, '正常打开后锁文件存在')
  ok(own?.pid === process.pid && own?.hostname === osHostname()
    && own?.createdAt > 0 && own?.startedAt > 0 && own?.entityId === proj.entityId,
    '锁内容含 pid / hostname / createdAt（并保留 startedAt / entityId）', JSON.stringify(own))
  ok(inspectProjectLock(ROOT).status === 'own', '自己的锁 = own，不告警')
  ok(lockWarningOf(own) === null, '同机同进程不告警')
  const released = await api.project.releaseLock({ root: ROOT })
  ok(released.released === true && !existsSync(lockPath), '关闭工程释放本进程的锁')

  // 重新正常打开，供后面占用场景使用
  await api.project.info({ root: ROOT })

  // 未过期 + 其他主机 / 同机异进程 → 提示「可能被占用」；打开继续，强制打开写 change_log
  const otherHost = 'ANOTHER-PC-17'
  const freshForeign = {
    pid: 424242,
    hostname: otherHost,
    createdAt: Date.now() - 60_000,
    startedAt: Date.now() - 60_000,
    entityId: proj.entityId,
  }
  ok(lockWarningOf(freshForeign, Date.now(), osHostname(), process.pid) === PROJECT_LOCK_WARNING,
    '异地 + 24h 内 → 告警文案正确', String(lockWarningOf(freshForeign, Date.now(), osHostname(), process.pid)))
  ok(lockWarningOf(
    { ...freshForeign, pid: process.pid + 1, hostname: osHostname() },
    Date.now(), osHostname(), process.pid,
  ) === PROJECT_LOCK_WARNING, '同机异进程 + 24h 内也提示「可能被占用」')

  writeFileSync(lockPath, JSON.stringify(freshForeign), 'utf8')
  const checked = checkProjectOpen(ROOT)
  ok(checked.ok === true && checked.warning === PROJECT_LOCK_WARNING,
    'open-check 只返回 warning，不拒绝打开', JSON.stringify({ ok: checked.ok, warning: checked.warning }))
  ok(/可能被占用/.test(checked.warning ?? ''), 'warning 文案含「可能被占用」')
  const info = await api.project.info({ root: ROOT })
  ok(info.openWarning === PROJECT_LOCK_WARNING, 'project.info 把 warning 交给界面（提示一次）')
  const afterInfo = parseProjectLock(readFileSync(lockPath, 'utf8'))
  ok(afterInfo?.pid === process.pid && afterInfo?.hostname === osHostname(),
    '打开继续并覆盖成自己的锁（允许强制打开）', JSON.stringify(afterInfo))
  const forceLog = get(
    db,
    `SELECT * FROM change_log WHERE op = 'project.lock.force_open' ORDER BY id DESC LIMIT 1`,
  )
  const forceBefore = forceLog ? JSON.parse(forceLog.before_json) : null
  const forceAfter = forceLog ? JSON.parse(forceLog.after_json) : null
  ok(!!forceLog && forceBefore?.pid === 424242 && forceBefore?.hostname === otherHost
    && forceAfter?.pid === process.pid,
    '强制打开在项目库写 change_log(project.lock.force_open)，含旧锁信息',
    forceLog ? String(forceLog.id) : '(无)')
  ok(readLogs({ keyword: '强制打开工程' }).length >= 1, '强制打开同时记应用日志')

  // 过期锁：视为残留，直接覆盖，不提示、不写强制打开日志
  const forceLogCount = () => Number(get(
    db, `SELECT COUNT(*) AS n FROM change_log WHERE op = 'project.lock.force_open'`,
  ).n)
  const beforeExpired = forceLogCount()
  const expired = {
    pid: 777,
    hostname: otherHost,
    createdAt: Date.now() - PROJECT_LOCK_TTL_MS - 1000,
    startedAt: Date.now() - PROJECT_LOCK_TTL_MS - 1000,
    entityId: 'OLD',
  }
  ok(lockWarningOf(expired, Date.now(), osHostname(), process.pid) === null, '超过 24h 的锁视为残留，不告警')
  writeFileSync(lockPath, JSON.stringify(expired), 'utf8')
  ok(checkProjectOpen(ROOT).warning === null, '过期锁 open-check 无 warning')
  const expiredInfo = await api.project.info({ root: ROOT })
  const overwritten = readProjectLock(ROOT)
  ok(expiredInfo.openWarning === null && overwritten?.pid === process.pid,
    '过期锁可直接覆盖，且不提示')
  ok(forceLogCount() === beforeExpired, '过期覆盖不写强制打开 change_log')

  ok(releaseProjectLock(ROOT) === true && !existsSync(lockPath), 'releaseProjectLock 删本进程的锁')
  writeFileSync(lockPath, JSON.stringify(freshForeign), 'utf8')
  ok(releaseProjectLock(ROOT) === false && existsSync(lockPath),
    'release 不删别台机器写的锁（避免误删）')
  rmSync(lockPath, { force: true })

  // ================================================================
  head('⑥ 迁移号与 final')
  ok(TARGET_VERSION === Math.max(...MIGRATIONS.map((m) => m.version)), 'TARGET_VERSION 仍由迁移列表算')
  ok(!existsSync(projectLockPath(ROOT)), '测试结束没有遗留本进程的锁')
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
console.log('✅ PASS —— 迁移 48/49（身份合并 / 结果关联）+ 工程锁可用')
