#!/usr/bin/env node
/**
 * E-16 / E-17 自检：状态字典一致 + 版本删除语义唯一。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/e16-e17-status-dict-test.mjs
 *
 * E-16：审核状态（review_status）与文件状态（file_status）是两层，`file_missing` /
 *       `file_invalid` 只属于文件层，不进审核取值（shared/status.ts 为唯一来源）。
 * E-17：删除语义只有一个版本 —— `deleted_at` 是唯一删除标记；
 *       `review_status` 保持删除前的值，`deleted_prev_status` 另存前值；删除/恢复规则一致。
 */

import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const TS = new Date().toISOString().replace(/[:.]/g, '-')
const DATA = join(process.cwd(), '.cache', `e16-${TS}`)
mkdirSync(DATA, { recursive: true })

const { openDb } = await import('../src/main/db/connection.ts')
const { migrate, currentVersion } = await import('../src/main/db/migrations.ts')
const { transitionReview } = await import('../src/main/project/media-review.ts')
const { isMediaVersionDeleted } = await import('../src/main/project/media-default.ts')
const status = await import('../src/shared/status.ts')

let pass = 0
const fails = []
const ok = (cond, name, detail = '') => {
  if (cond) { pass += 1; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)

const SRC_REVIEW = fileURLToPath(new URL('../src/main/project/media-review.ts', import.meta.url))

const srcReview = readFileSync(SRC_REVIEW, 'utf8')

async function catches(fn) {
  try { await fn(); return null } catch (e) { return e }
}

let db = null
try {
  head('① E-16：status.ts 的审核取值按媒体类别分开，且不含文件状态')
  ok(JSON.stringify(status.ACTIVE_MEDIA_REVIEW_STATUSES) === '["candidate","adopted"]',
    '图片当前有效审核取值 = candidate / adopted',
    JSON.stringify(status.ACTIVE_MEDIA_REVIEW_STATUSES))
  ok(JSON.stringify(status.ACTIVE_VIDEO_REVIEW_STATUSES)
    === '["pending_review","adopted","rejected"]',
  '视频当前有效审核取值 = pending_review / adopted / rejected',
  JSON.stringify(status.ACTIVE_VIDEO_REVIEW_STATUSES))
  ok(!status.ACTIVE_MEDIA_REVIEW_STATUSES.includes('file_missing')
    && !status.ACTIVE_VIDEO_REVIEW_STATUSES.includes('file_invalid'),
  '审核取值里没有 file_missing / file_invalid（两层不混用）')
  ok(status.FILE_STATUSES.includes('file_missing') && status.FILE_STATUSES.includes('file_invalid'),
    'file_missing / file_invalid 只在文件状态层',
    status.FILE_STATUSES.join(','))
  ok(status.isLegacyDeletedReviewStatus('deleted') === true
    && status.isLegacyDeletedReviewStatus('adopted') === false,
  'deleted 只作历史列值兼容（isLegacyDeletedReviewStatus）')

  head('② E-17：代码删除只写 deleted_at（不写 review_status=deleted）')
  ok(!/SET\s+review_status\s*=\s*'deleted'/.test(srcReview),
    '唯一写入口里没有 SET review_status = \'deleted\'')
  ok(srcReview.includes('deleted_prev_status'), '删除动作写 deleted_prev_status')
  ok(srcReview.includes('isMediaVersionDeleted'), '删除判定统一走 isMediaVersionDeleted')

  head('③ 运行时：图片 / 视频删除后 review_status 保持删除前值')
  const file = join(DATA, 'e16.db')
  db = openDb(file)
  migrate(db)
  ok(currentVersion(db) >= 50, '临时库迁到最新 schema', String(currentVersion(db)))

  db.prepare(
    `INSERT INTO doc_media_file(biz_id, rel_path, file_name, mime, size, sha256, source_type, created_at)
     VALUES('IMG_T1','media/e16-t1.png','t1.png','image/png',10,'sha-e16-t1','imported',?)`,
  ).run(Date.now())
  db.prepare(
    `INSERT INTO doc_media_file(biz_id, rel_path, file_name, mime, size, sha256, source_type, created_at)
     VALUES('IMG_T2','media/e16-t2.mp4','t2.mp4','video/mp4',10,'sha-e16-t2','imported',?)`,
  ).run(Date.now())

  const insertVersion = (bizId, kind, review, fileId, versionNo) => db.prepare(
    `INSERT INTO doc_media_version(
       biz_id, media_file_biz_id, asset_type, asset_biz_id, media_kind,
       view_kind, review_status, is_default, version_no, created_at)
     VALUES(?,?,'character','CHAR_T1',?,'',?,0,?,?)`,
  ).run(bizId, fileId, kind, review, versionNo, Date.now())

  insertVersion('MV_E16_IMG', 'image', 'candidate', 'IMG_T1', 1)
  insertVersion('MV_E16_VID', 'video', 'pending_review', 'IMG_T2', 2)

  const imgDel = transitionReview(db, 'MV_E16_IMG', 'delete')
  ok(imgDel.to === 'deleted' && imgDel.changed === true, '图片 candidate → 删除（对外 to=deleted）',
    `${imgDel.from}→${imgDel.to}`)
  const imgRow = db.prepare(
    `SELECT review_status, deleted_at, deleted_prev_status, is_default FROM doc_media_version WHERE biz_id = 'MV_E16_IMG'`,
  ).get()
  ok(imgRow.review_status === 'candidate', '图片版本 review_status 仍是 candidate（保持删除前值）',
    String(imgRow.review_status))
  ok(Number(imgRow.deleted_at) > 0, 'deleted_at 有值（唯一删除标记）', String(imgRow.deleted_at))
  ok(imgRow.deleted_prev_status === 'candidate', 'deleted_prev_status = candidate',
    String(imgRow.deleted_prev_status))
  const imgDelAgain = transitionReview(db, 'MV_E16_IMG', 'delete')
  ok(imgDelAgain.changed === false, '重复删除幂等（changed=false）', String(imgDelAgain.changed))

  const vidDel = transitionReview(db, 'MV_E16_VID', 'delete')
  ok(vidDel.to === 'deleted', '视频 pending_review → 删除', `${vidDel.from}→${vidDel.to}`)
  const vidRow = db.prepare(
    `SELECT review_status, deleted_at, deleted_prev_status FROM doc_media_version WHERE biz_id = 'MV_E16_VID'`,
  ).get()
  ok(vidRow.review_status === 'pending_review', '视频版本 review_status 仍是 pending_review',
    String(vidRow.review_status))
  ok(vidRow.deleted_prev_status === 'pending_review' && Number(vidRow.deleted_at) > 0,
    '视频删除前状态记录 + deleted_at', `${vidRow.deleted_prev_status}/${vidRow.deleted_at}`)

  head('④ 运行时：已删版本不能再审核；旧行（review_status=deleted）按 deleted_at 兼容')
  const adoptDeleted = await catches(() => transitionReview(db, 'MV_E16_IMG', 'adopt'))
  ok(adoptDeleted?.code === 'versionDeleted', '已删图片不能再采用', String(adoptDeleted?.code))

  // 历史行：迁移 44 只补标记、review_status 保持 deleted
  insertVersion('MV_E16_LEGACY', 'image', 'deleted', 'IMG_T1', 3)
  db.prepare(
    `UPDATE doc_media_version SET deleted_at = ?, deleted_prev_status = 'adopted'
      WHERE biz_id = 'MV_E16_LEGACY'`,
  ).run(Date.now())
  const legacyRow = db.prepare(
    `SELECT review_status, deleted_at FROM doc_media_version WHERE biz_id = 'MV_E16_LEGACY'`,
  ).get()
  ok(isMediaVersionDeleted(legacyRow) === true, '旧行仍按 deleted_at 判定为已删')
  ok(isMediaVersionDeleted({ review_status: 'deleted', deleted_at: null }) === true,
    '旧行没有 deleted_at 时也兼容 review_status=deleted')
  ok(isMediaVersionDeleted({ review_status: 'candidate', deleted_at: null }) === false,
    '未删版本判定为未删')
  const legacyDel = transitionReview(db, 'MV_E16_LEGACY', 'delete')
  ok(legacyDel.changed === false, '旧行重复删除幂等', String(legacyDel.changed))
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
} finally {
  try { db?.close() } catch { /* ignore */ }
  try { rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
  console.log('\n测试数据已删除')
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— E-16/E-17 状态字典一致 + 版本删除语义唯一')
