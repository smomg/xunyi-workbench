#!/usr/bin/env node
/**
 * legacy15 自检 —— 数据库完整性治理第一批（设计《05》§4 第 1、4、5、6 步）。
 *
 * 覆盖：
 *   ① 迁移 44：`doc_media_version` 增 deleted_at / deleted_prev_status，旧 deleted 行回填
 *   ② 迁移 45：审核状态按 media_kind 的触发器（直接写 SQL 的非法组合被拒）
 *   ③ 迁移前自动备份：`.backup/pre-migrate-<from>-<ts>.db` 存在，只留最近 3 份
 *   ④ 删除语义统一：删除写 deleted_at + 删除前状态；版本查询按 deleted_at 过滤
 *   ⑤ 没有「版本恢复」命令（R-035 的回收站只覆盖素材文件层；本批不做恢复）
 *   ⑥ project.maintain：版本保留最近 N 版 / change_log 显式清理 / 未被引用的导入原件清理 / checkpoint
 *   ⑦ 任务快照引用已删版本仍可读（不级联删）
 *   ⑧ 设置项 docVersionKeep 默认 200、范围 50–2000
 *
 * 全程 mock 适配器，不联网、不启动 Electron；测试数据写 `.cache/`，跑完删除。
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { appApi as api, closeAllSessions, sessionDb } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'
import { MIGRATIONS, TARGET_VERSION, currentVersion, migrate } from '../src/main/db/migrations.ts'
import { checkProjectOpen } from '../src/main/project/open-check.ts'
import { COMMAND_NAMES } from '../src/shared/ipc-contract.ts'
import { mockAdapter } from '../src/main/providers/registry.ts'
import { MOCK_IMAGE_MODEL, MOCK_PROVIDER_ID, MOCK_VIDEO_MODEL } from '../src/main/providers/mock.ts'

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
const ROOT = join(CACHE, `legacy15-root-${STAMP}`)
const DATA = join(CACHE, `legacy15-data-${STAMP}`)
const SRC = join(CACHE, `legacy15-src-${STAMP}`)
const MIG = join(CACHE, `legacy15-migrate-${STAMP}`)
for (const d of [DATA, SRC, MIG]) mkdirSync(d, { recursive: true })
setAppMeta({ name: 'legacy15', version: 'test', dataDir: DATA })

const PNG_HEAD = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
function writePng(name, tag) {
  const p = join(SRC, name)
  writeFileSync(p, Buffer.concat([PNG_HEAD, Buffer.from(`-${tag}`)]))
  return p
}
const VIDEO_BYTES = Buffer.from('00000020667479706d703432000000006d70343169736f6d', 'hex')

/** 把视频结果推到终态（mock 视频：第 1 次查询 generating、第 2 次 succeeded） */
async function runJob(jobBizId) {
  for (let i = 0; i < 8; i += 1) {
    const j = await api.jobs.get({ root: ROOT, jobBizId })
    if (j.status === 'succeeded' || j.status === 'failed' || j.status === 'cancelled') return j
    await api.jobs.runOnce({ root: ROOT })
  }
  return api.jobs.get({ root: ROOT, jobBizId })
}

try {
  // ================================================================
  head('① 迁移 44：旧库（v43）删除状态回填 + 迁移前备份')
  const oldDbPath = join(MIG, 'project.db')
  const old = new DatabaseSync(oldDbPath)
  old.exec('PRAGMA journal_mode = WAL')
  old.exec('PRAGMA foreign_keys = ON')
  for (const m of [...MIGRATIONS].sort((a, b) => a.version - b.version)) {
    if (m.version > 43) break
    old.exec(m.sql)
  }
  old.prepare(
    `INSERT INTO meta(key,value) VALUES('schema_version','43')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run()

  // 预先放 5 份旧备份：迁移后只能留最近 3 份
  const backupDir = join(MIG, '.backup')
  mkdirSync(backupDir, { recursive: true })
  const nowMs = Date.now()
  for (let i = 0; i < 5; i += 1) {
    const p = join(backupDir, `pre-migrate-1-2020-01-0${i + 1}T00-00-00-000Z.db`)
    writeFileSync(p, 'old-backup')
    utimesSync(p, new Date(nowMs - (10 - i) * 86400000), new Date(nowMs - (10 - i) * 86400000))
  }

  const ts = nowMs
  for (let i = 1; i <= 3; i += 1) {
    old.prepare(
      `INSERT INTO doc_media_file(biz_id, rel_path, file_name, mime, size, sha256, source_type, created_at)
       VALUES(?,?,?, 'image/png', 10, ?, 'imported', ?)`,
    ).run(`IMG_90000${i}`, `media/images/characters/IMG_90000${i}.png`, `IMG_90000${i}.png`, `sha-mig-${i}`, ts)
  }
  // MV_900001 图片已删；MV_900002 视频已删；MV_900003 图片候选（不该被回填）
  const OLD_VERSIONS = [
    ['MV_900001', 'IMG_900001', 'image', 'deleted', 1],
    ['MV_900002', 'IMG_900003', 'video', 'deleted', 2],
    ['MV_900003', 'IMG_900002', 'image', 'candidate', 3],
  ]
  for (const [biz, file, kind, review, versionNo] of OLD_VERSIONS) {
    old.prepare(
      `INSERT INTO doc_media_version(biz_id, media_file_biz_id, asset_type, asset_biz_id,
                                     media_kind, view_kind, review_status, is_default, version_no, created_at)
       VALUES(?,?, 'character', 'CHAR_MIG_01', ?, '', ?, 0, ?, ?)`,
    ).run(biz, file, kind, review, versionNo, ts)
  }

  const migrated = migrate(old)
  ok(currentVersion(old) === TARGET_VERSION, `schema_version 43 → ${TARGET_VERSION}`, JSON.stringify(migrated.applied))
  ok(typeof migrated.backupPath === 'string' && existsSync(migrated.backupPath),
    '迁移前自动备份文件存在', String(migrated.backupPath))
  ok(/pre-migrate-43-/.test(String(migrated.backupPath ?? ''))
    && migrated.backupPath.startsWith(join(MIG, '.backup')),
    '备份名含 pre-migrate-<from>-<ts>，落在 <root>/.backup/', String(migrated.backupPath ?? ''))
  const backups = readdirSync(backupDir).filter((n) => n.startsWith('pre-migrate-') && n.endsWith('.db'))
  ok(backups.length === 3, '只保留最近 3 份备份', String(backups.length))

  const colsV = all(old, `PRAGMA table_info(doc_media_version)`).map((c) => String(c.name))
  ok(colsV.includes('deleted_at') && colsV.includes('deleted_prev_status'),
    'doc_media_version 两个新列都在', colsV.join(','))

  const mvA = get(old, `SELECT review_status, deleted_at, deleted_prev_status FROM doc_media_version WHERE biz_id='MV_900001'`)
  ok(mvA?.review_status === 'deleted' && Number(mvA?.deleted_at) > 0
    && mvA?.deleted_prev_status === 'candidate',
    '图片已删行：deleted_at 有值、review_status 仍 deleted、前状态 candidate',
    `${mvA?.review_status}/${mvA?.deleted_at}/${mvA?.deleted_prev_status}`)
  const mvB = get(old, `SELECT review_status, deleted_at, deleted_prev_status FROM doc_media_version WHERE biz_id='MV_900002'`)
  ok(mvB?.review_status === 'deleted' && Number(mvB?.deleted_at) > 0
    && mvB?.deleted_prev_status === 'pending_review',
    '视频已删行：前状态 pending_review', `${mvB?.deleted_at}/${mvB?.deleted_prev_status}`)
  const mvC = get(old, `SELECT review_status, deleted_at, deleted_prev_status FROM doc_media_version WHERE biz_id='MV_900003'`)
  ok(mvC?.review_status === 'candidate' && mvC?.deleted_at === null && mvC?.deleted_prev_status === null,
    '未删行不受影响（deleted_at / prev 都是 null）',
    `${mvC?.review_status}/${mvC?.deleted_at}/${mvC?.deleted_prev_status}`)

  head('② 迁移 45：审核状态触发器（非法组合 ABORT，合法路径通过）')
  const triggers = all(old, `SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'doc_media_version_review%'`)
  ok(triggers.length === 4, '四条审核状态触发器已建', triggers.map((t) => t.name).join(','))

  const insertVersion = (biz, file, kind, review, versionNo) => old.prepare(
    `INSERT INTO doc_media_version(biz_id, media_file_biz_id, asset_type, asset_biz_id,
                                   media_kind, view_kind, review_status, is_default, version_no, created_at)
     VALUES(?,?, 'character', 'CHAR_MIG_01', ?, '', ?, 0, ?, ?)`,
  ).run(biz, file, kind, review, versionNo, ts)

  let badImage = null
  try { insertVersion('MV_BAD1', 'IMG_900001', 'image', 'pending_review', 11) } catch (e) { badImage = e }
  ok(badImage !== null && /图片版本只允许/.test(String(badImage?.message)),
    'image + pending_review 被触发器拒绝', String(badImage?.message ?? '').slice(0, 40))
  let badVideo = null
  try { insertVersion('MV_BAD2', 'IMG_900003', 'video', 'candidate', 12) } catch (e) { badVideo = e }
  ok(badVideo !== null && /视频版本只允许/.test(String(badVideo?.message)),
    'video + candidate 被触发器拒绝', String(badVideo?.message ?? '').slice(0, 40))
  let badUpdate = null
  try {
    old.prepare(`UPDATE doc_media_version SET review_status = 'pending_review' WHERE biz_id = 'MV_900003'`).run()
  } catch (e) { badUpdate = e }
  ok(badUpdate !== null, 'UPDATE 成非法状态也被拒绝', String(badUpdate?.message ?? '').slice(0, 40))
  let okUpdate = null
  try {
    old.prepare(`UPDATE doc_media_version SET review_status = 'adopted' WHERE biz_id = 'MV_900003'`).run()
  } catch (e) { okUpdate = e }
  ok(okUpdate === null, '合法 UPDATE（image → adopted）通过', String(okUpdate?.message ?? ''))
  old.close()

  // ================================================================
  head('③ 建工程（schema 49）+ 设置项 docVersionKeep')
  const proj = await api.project.create({ root: ROOT, name: '完整性治理自检' })
  ok(proj.schemaVersion === TARGET_VERSION, `工程已建，schema_version = ${TARGET_VERSION}`, String(proj.schemaVersion))
  const db = sessionDb(ROOT)

  const view = await api.settings.get()
  ok(view.docVersionKeep === 200, '设置项 docVersionKeep 默认 200', String(view.docVersionKeep))
  const badKeep = await catches(() => api.settings.save({ docVersionKeep: 10 }))
  ok(badKeep !== null, 'docVersionKeep 超出 50–2000 被拒', String(badKeep?.message ?? '').slice(0, 40))

  head('④ 删除语义：deleted_at + 删除前状态；版本列表按 alive 过滤')
  const ch = await api.asset.create({ root: ROOT, assetType: 'character', name: '删除语义角色' })
  const p1 = writePng('d1.png', 'd1')
  const p2 = writePng('d2.png', 'd2')
  await api.asset.importImages({ root: ROOT, assetType: 'character', assetBizId: ch.bizId, files: [p1, p2] })
  let detail = await api.asset.detail({ root: ROOT, assetType: 'character', assetBizId: ch.bizId })
  ok(JSON.stringify(detail.versions.map((v) => v.versionNo)) === '[1,2]',
    '导入两版（1 / 2）', JSON.stringify(detail.versions.map((v) => v.versionNo)))
  const v2 = detail.versions.find((v) => v.versionNo === 2)
  await api.asset.adopt({ root: ROOT, versionBizId: v2.bizId })
  const del = await api.asset.reject({ root: ROOT, versionBizId: v2.bizId })
  ok(del.reviewStatus === 'deleted', '删除后对外状态仍是 deleted', del.reviewStatus)
  const delRow = get(db, `SELECT review_status, deleted_at, deleted_prev_status, is_default FROM doc_media_version WHERE biz_id = ?`, v2.bizId)
  ok(delRow?.review_status === 'adopted' && Number(delRow?.deleted_at) > 0,
    '落库：review_status 保持删除前的 adopted，删除标记只有 deleted_at（E-17）',
    `${delRow?.review_status}/${delRow?.deleted_at}`)
  ok(delRow?.deleted_prev_status === 'adopted', '删除前状态记成 adopted', String(delRow?.deleted_prev_status))
  ok(Number(delRow?.is_default) === 0, '删除版本不再占默认位', String(delRow?.is_default))

  detail = await api.asset.detail({ root: ROOT, assetType: 'character', assetBizId: ch.bizId })
  ok(JSON.stringify(detail.versions.map((v) => v.versionNo)) === '[1]',
    '资产详情不再返回已删版本', JSON.stringify(detail.versions.map((v) => v.versionNo)))
  const summaries = await api.asset.list({ root: ROOT })
  const sum = summaries.find((s) => s.assetBizId === ch.bizId)
  ok(sum?.versionCount === 1, '资产摘要按 alive 版本计数', String(sum?.versionCount))

  const p3 = writePng('d3.png', 'd3')
  await api.asset.importImages({ root: ROOT, assetType: 'character', assetBizId: ch.bizId, files: [p3] })
  detail = await api.asset.detail({ root: ROOT, assetType: 'character', assetBizId: ch.bizId })
  ok(JSON.stringify(detail.versions.map((v) => v.versionNo)) === '[1,3]',
    '删掉的版本号不回收（新版本 3）', JSON.stringify(detail.versions.map((v) => v.versionNo)))

  const adoptedOk = await api.asset.adopt({ root: ROOT, versionBizId: detail.versions[0].bizId })
  ok(adoptedOk.reviewStatus === 'adopted', '未删版本可正常采用', adoptedOk.reviewStatus)

  head('⑤ 没有「版本恢复」命令（本批不做，R-035 只覆盖素材文件层）')
  ok(!COMMAND_NAMES.includes('asset.restoreVersion'),
    'COMMAND_NAMES 里没有 asset.restoreVersion')
  ok(typeof api.asset.restoreVersion === 'undefined', 'assetApi 没有 restoreVersion')
  const deletedRead = await catches(() => api.asset.adopt({ root: ROOT, versionBizId: v2.bizId }))
  ok(deletedRead?.code === 'versionDeleted', '已删版本不能被业务读成可操作版本',
    String(deletedRead?.code))

  head('⑥ project.maintain：版本保留最近 N 版（事务内 + 写 change_log）')
  const longCh = await api.docEdit.create({
    root: ROOT, category: 'character', fields: { name: '版本保留角色' },
  })
  for (let i = 0; i < 55; i += 1) {
    await api.docEdit.update({
      root: ROOT, category: 'character', bizId: longCh.bizId, fields: { identity: `第${i + 1}次` },
    })
  }
  const beforeVersions = await api.docQuery.versions({
    root: ROOT, category: 'character', bizId: longCh.bizId,
  })
  ok(beforeVersions.length === 56, '先造 56 版资料快照', String(beforeVersions.length))

  const keepRun = await api.project.maintain({ root: ROOT, docVersionKeep: 50 })
  ok(keepRun.docVersions.keep === 50, '本次生效保留数 50', String(keepRun.docVersions.keep))
  ok(keepRun.docVersions.deletedRows === 6, '删掉 6 条旧版本行（56 − 50）',
    String(keepRun.docVersions.deletedRows))
  const afterVersions = await api.docQuery.versions({
    root: ROOT, category: 'character', bizId: longCh.bizId,
  })
  ok(afterVersions.length === 50, '只剩最近 50 版', String(afterVersions.length))
  const numbers = afterVersions.map((v) => v.versionNo).sort((a, b) => a - b)
  ok(numbers[0] === 7 && numbers[49] === 56, '保留的是最新 50 版（7…56）',
    `${numbers[0]}…${numbers[49]}`)
  const pruneLog = get(
    db,
    `SELECT after_json FROM change_log WHERE op = 'doc-version-prune' ORDER BY id DESC LIMIT 1`,
  )
  ok(Boolean(pruneLog?.after_json) && /"deletedRows":6/.test(String(pruneLog?.after_json)),
    '清理动作在事务里写了 change_log', String(pruneLog?.after_json ?? '').slice(0, 60))

  head('⑦ project.maintain：change_log 只在显式传参时清')
  const reportOnly = await api.project.maintain({ root: ROOT })
  ok(reportOnly.changeLog.rows > 0 && reportOnly.changeLog.deletedRows === 0,
    '不传参只报告行数，不删', `rows=${reportOnly.changeLog.rows} deleted=${reportOnly.changeLog.deletedRows}`)
  ok(typeof reportOnly.changeLog.oldestAt === 'number', '报告最早一条时间',
    String(reportOnly.changeLog.oldestAt))
  const keptBefore = Number(get(db, `SELECT COUNT(*) AS n FROM change_log`).n)
  const pruneLogRun = await api.project.maintain({ root: ROOT, pruneChangeLog: { keepRows: 5 } })
  ok(pruneLogRun.changeLog.deletedRows === keptBefore - 5, '传 keepRows 才清（留 5 行）',
    `${keptBefore} → ${Number(get(db, `SELECT COUNT(*) AS n FROM change_log`).n)}`)
  const keptRows = Number(get(db, `SELECT COUNT(*) AS n FROM change_log`).n)
  ok(keptRows === 5, 'change_log 剩 5 行', String(keptRows))

  head('⑧ project.maintain：只清「未被 package 引用」的旧导入原件')
  const importsDir = join(ROOT, 'imports', 'source-files')
  mkdirSync(importsDir, { recursive: true })
  const PKG = 'PKG_LEGACY15_REF'
  db.prepare(
    `INSERT INTO doc_import_package(biz_id, file_name, file_format, file_hash, import_mode, status, created_at)
     VALUES(?, 'old.md', 'md', 'hash-legacy15', 'merge', 'confirmed', ?)`,
  ).run(PKG, Date.now())
  const referenced = join(importsDir, `${PKG}-original.md`)
  const orphan = join(importsDir, 'PKG_ORPHAN-no-package.md')
  const fresh = join(importsDir, 'PKG_FRESH-no-package.md')
  writeFileSync(referenced, 'x'.repeat(120))
  writeFileSync(orphan, 'y'.repeat(80))
  writeFileSync(fresh, 'z'.repeat(64))
  const tenDaysAgo = new Date(Date.now() - 10 * 86400000)
  utimesSync(referenced, tenDaysAgo, tenDaysAgo)
  utimesSync(orphan, tenDaysAgo, tenDaysAgo)

  const importRun = await api.project.maintain({ root: ROOT, pruneImports: { olderThanDays: 7 } })
  ok(importRun.imports.deletedFiles === 1, '只删 1 个未被引用且够旧的文件',
    String(importRun.imports.deletedFiles))
  ok(importRun.imports.freedBytes === 80, '释放字节数按文件大小累计',
    String(importRun.imports.freedBytes))
  ok(existsSync(referenced), '被 doc_import_package 引用的原件不动')
  ok(!existsSync(orphan), '未被引用的旧原件已删')
  ok(existsSync(fresh), '够新的未引用原件不动（天数不到）')
  const packageRow = get(db, `SELECT biz_id FROM doc_import_package WHERE biz_id = ?`, PKG)
  ok(packageRow?.biz_id === PKG, '导入包记录本身没删（只清文件）', String(packageRow?.biz_id))

  head('⑨ WAL checkpoint 返回 ok')
  ok(importRun.checkpoint?.ok === true && importRun.checkpoint?.busy === 0,
    'checkpoint ok / busy=0', JSON.stringify(importRun.checkpoint))
  ok(Number(get(db, `SELECT COUNT(*) AS n FROM change_log`).n) >= 0, '库仍可读（checkpoint 后连接正常）')
  const openCheck = checkProjectOpen(ROOT)
  ok(openCheck.ok === true && openCheck.code === null,
    '打开校验（integrity_check + quick_check）通过', JSON.stringify(openCheck.code))

  head('⑩ 任务快照引用已删版本仍可读（不级联删）')
  mockAdapter.setLatency(0)
  mockAdapter.setBehavior('success')
  const ep = await api.workbench.createEpisode({ root: ROOT, title: '完整性治理集' })
  const sc = await api.workbench.createScene({
    root: ROOT, episodeBizId: ep.episodeBizId, name: '完整性治理场',
  })
  const shot = await api.workbench.createShot({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
    duration: 3,
  })
  const shotPng = writePng('shot15.png', 'shot15')
  await api.asset.importImages({
    root: ROOT, assetType: 'shot', assetBizId: shot.shotBizId, files: [shotPng],
  })
  const shotDetail = await api.workbench.shotDetail({ root: ROOT, shotBizId: shot.shotBizId })
  const inputImage = shotDetail.versions.find((v) => v.mediaKind === 'image')
  await api.asset.adopt({ root: ROOT, versionBizId: inputImage.bizId })
  await api.asset.setDefault({ root: ROOT, versionBizId: inputImage.bizId })

  mockAdapter.setResultUrl(
    `data:video/mp4;base64,${Buffer.concat([VIDEO_BYTES, Buffer.from('-legacy15')]).toString('base64')}`,
  )
  const gen = await api.workbench.generateVideo({
    root: ROOT,
    shotBizId: shot.shotBizId,
    inputMediaVersionBizId: inputImage.bizId,
    prompt: 'legacy15 快照可读',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_VIDEO_MODEL,
    duration: 3,
    aspectRatio: '16:9',
  })
  const videoJob = await runJob(gen.jobBizId)
  ok(videoJob.status === 'succeeded', '视频任务成功', videoJob.status)
  const videoResult = videoJob.results.find((r) => r.fileStatus === 'downloaded')
  ok(Boolean(videoResult), '视频结果已下载', String(videoResult?.fileStatus))
  // E-15：先显式「保存到当前镜头」才建版本，采用/删除都不再隐式建版本
  const savedVideo = await api.videoGen.saveResult({ root: ROOT, resultBizId: videoResult.bizId })
  ok(savedVideo.reviewStatus === 'pending_review', '显式保存 → 候选待审核（不自动采用）',
    savedVideo.reviewStatus)
  const adoptedVideo = await api.videoGen.adoptResult({ root: ROOT, resultBizId: videoResult.bizId })
  const deletedVideo = await api.videoGen.deleteResult({ root: ROOT, resultBizId: videoResult.bizId })
  ok(deletedVideo.reviewStatus === 'deleted', '视频结果删除 → deleted', deletedVideo.reviewStatus)
  const videoRow = get(
    db,
    `SELECT review_status, deleted_at, deleted_prev_status FROM doc_media_version WHERE biz_id = ?`,
    adoptedVideo.versionBizId,
  )
  ok(videoRow?.review_status === 'adopted' && Number(videoRow?.deleted_at) > 0,
    '视频版本落库 deleted_at，review_status 保持删除前的 adopted（E-17）',
    `${videoRow?.review_status}/${videoRow?.deleted_at}`)
  ok(videoRow?.deleted_prev_status === 'adopted', '视频删除前状态 = adopted',
    String(videoRow?.deleted_prev_status))

  const resultsAfter = await api.videoGen.results({ root: ROOT, shotBizId: shot.shotBizId })
  const stillReadable = resultsAfter.find((r) => r.resultBizId === videoResult.bizId)
  ok(stillReadable?.versionBizId === adoptedVideo.versionBizId,
    '任务结果仍带已删版本 ID（快照可读，不级联删）', String(stillReadable?.versionBizId))
  ok(stillReadable?.reviewStatus === 'deleted', '结果读到的审核状态是 deleted',
    String(stillReadable?.reviewStatus))
  const jobStill = await api.jobs.get({ root: ROOT, jobBizId: gen.jobBizId })
  ok(jobStill.status === 'succeeded' && jobStill.results.length === 1,
    '任务与结果行没有被删', `${jobStill.status}/${jobStill.results.length}`)
  const shotAfter = await api.workbench.shotDetail({ root: ROOT, shotBizId: shot.shotBizId })
  ok(!shotAfter.videos.some((v) => v.bizId === adoptedVideo.versionBizId),
    '已删视频版本不出现在镜头视频列表（业务读取按 alive 过滤）')

  head('⑪ maintain 参数校验 + 默认保留数来自设置')
  const badRange = await catches(() => api.project.maintain({ root: ROOT, docVersionKeep: 10 }))
  ok(badRange !== null, 'docVersionKeep 超范围被拒', String(badRange?.message ?? '').slice(0, 40))
  await api.settings.save({ docVersionKeep: 300 })
  const defaultRun = await api.project.maintain({ root: ROOT, walCheckpoint: false })
  ok(defaultRun.docVersions.keep === 300, '不传 docVersionKeep 时取设置值 300',
    String(defaultRun.docVersions.keep))
  ok(defaultRun.checkpoint === null, 'walCheckpoint:false 时不做 checkpoint', String(defaultRun.checkpoint))
  await api.settings.save({ docVersionKeep: 200 })
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
} finally {
  try { mockAdapter.setResultUrl(null) } catch { /* ignore */ }
  try { mockAdapter.setBehavior('success') } catch { /* ignore */ }
  try { mockAdapter.setResultFormat('url') } catch { /* ignore */ }
  closeAllSessions()
  for (const d of [ROOT, DATA, SRC, MIG]) {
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
console.log('✅ PASS —— 数据库完整性治理第一批（迁移 44/45 + 删除语义 + 维护）可用')
