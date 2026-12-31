#!/usr/bin/env node
/**
 * E-30 自检：路径不是身份。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/e30-media-identity-test.mjs
 *
 * 断言：
 *   · 优先 biz_id；给了 ID 但不存在时返回 null，**不**回落到路径；
 *   · 同内容不同路径：按 sha256 命中已登记文件，路径只作别名；
 *   · 同路径不同内容：期望哈希与路径行不一致时拒绝（路径不是身份）；
 *   · 路径回退只在没有 ID / 哈希时发生，并能被 allowRelPathFallback=false 禁止；
 *   · jobs/store 结果下载：优先结果行已有 media_file_biz_id，旧行才按路径回退并写回 ID；
 *   · media-result 保存结果：旧结果行无 ID 时按路径回退，但磁盘内容与登记哈希不一致仍拒绝。
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openDb } from '../src/main/db/connection.ts'
import { migrate } from '../src/main/db/migrations.ts'
import {
  findMediaFileBySha256,
  relPathTaken,
  resolveMediaFile,
} from '../src/main/domain/media-file-identity.ts'
import {
  createJob,
  markResultDownloaded,
  markResultsFileStatusByPath,
} from '../src/main/jobs/store.ts'
import { saveResult } from '../src/main/project/media-result.ts'
import { sha256Buffer } from '../src/main/project/hash.ts'

let pass = 0
const fails = []
function ok(cond, name, detail = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? '　' + detail : ''}`) }
  else { fails.push(name); console.log(`  ❌ ${name}${detail ? '　' + detail : ''}`) }
}
function head(t) { console.log(`\n${t}`) }
async function catches(fn) {
  try { await fn(); return null } catch (e) { return e }
}

const TS = new Date().toISOString().replace(/[:.]/g, '-')
const ROOT = join(process.cwd(), '.cache', `e30-${TS}`)
mkdirSync(join(ROOT, 'media', 'images'), { recursive: true })
const db = openDb(join(ROOT, 'project.db'))
migrate(db)

const now = Date.now()
const contentA = Buffer.from([1, 2, 3, 4, 5])
const shaA = sha256Buffer(contentA)
const contentB = Buffer.from([9, 8, 7])
const shaB = sha256Buffer(contentB)

function insertFile(bizId, relPath, sha256, size) {
  db.prepare(
    `INSERT INTO doc_media_file(
       biz_id, rel_path, file_name, mime, size, sha256, source_type,
       lifecycle, status, created_at
     ) VALUES(?,?,?,?,?,?, 'imported', 'active', 'ok', ?)`,
  ).run(bizId, relPath, relPath.split('/').pop(), 'image/png', size, sha256, now)
}

try {
  insertFile('IMG_000001', 'media/images/a.png', shaA, contentA.byteLength)
  insertFile('IMG_000002', 'media/images/b.png', shaB, contentB.byteLength)
  writeFileSync(join(ROOT, 'media', 'images', 'a.png'), contentA)

  // ------------------------------------------------------------
  head('① 身份优先：biz_id / sha256')
  const byId = resolveMediaFile(db, { bizId: 'IMG_000001', relPath: 'media/images/b.png' })
  ok(byId?.via === 'biz_id' && byId.file.bizId === 'IMG_000001', 'biz_id 优先，路径被忽略', JSON.stringify(byId))
  const byHash = resolveMediaFile(db, { sha256: shaA, relPath: 'media/images/b.png' })
  ok(byHash?.via === 'sha256' && byHash.file.bizId === 'IMG_000001', '同内容不同路径 → 按 sha256 命中 A', JSON.stringify(byHash))
  ok(findMediaFileBySha256(db, shaB)?.bizId === 'IMG_000002', 'findMediaFileBySha256 命中 B')
  ok(resolveMediaFile(db, { bizId: 'IMG_999999', relPath: 'media/images/a.png' }) === null,
    '给了 ID 但不存在 → null（不回落路径）')

  // ------------------------------------------------------------
  head('② 同路径不同内容：拒绝')
  ok(resolveMediaFile(db, { sha256: shaB, relPath: 'media/images/a.png' })?.file.bizId === 'IMG_000002',
    '期望哈希优先：返回 B（不是路径上的 A）')
  ok(resolveMediaFile(db, { sha256: 'sha-not-registered', relPath: 'media/images/a.png' }) === null,
    '路径行哈希与期望不一致 → 拒绝（路径不是身份）')

  // ------------------------------------------------------------
  head('③ 路径回退只用于没有 ID / 哈希的过渡期')
  const legacy = resolveMediaFile(db, { relPath: 'media/images/a.png' })
  ok(legacy?.via === 'rel_path' && legacy.file.bizId === 'IMG_000001', '无 ID/哈希 → 路径回退（并写 WARN）')
  ok(resolveMediaFile(db, { relPath: 'media/images/a.png', allowRelPathFallback: false }) === null,
    'allowRelPathFallback=false 时禁止路径回退')
  ok(relPathTaken(db, 'media/images/a.png') === true, 'relPathTaken 用别名唯一性检查（A 已占用）')
  ok(relPathTaken(db, 'media/images/a.png', 'IMG_000001') === false, 'exceptBizId 可排除自己')
  ok(relPathTaken(db, 'media/images/not-there.png') === false, '未占用的别名返回 false')

  // ------------------------------------------------------------
  head('④ jobs/store：结果下载优先 ID / 结果行已有 ID，旧行才按路径回退')
  const job = createJob(db, { kind: 'image', providerId: 'mock', modelId: 'mock-1' })
  const insertResult = (bizId, localPath, fileId) => {
    db.prepare(
      `INSERT INTO doc_job_result(
         biz_id, job_id, media_type, result_url, local_path, status, file_status,
         media_file_biz_id, created_at)
       VALUES(?,?, 'image', 'mock://x', ?, 'downloaded', 'downloaded', ?, ?)`,
    ).run(bizId, job.id, localPath, fileId, now)
    return Number(db.prepare(`SELECT id FROM doc_job_result WHERE biz_id = ?`).get(bizId).id)
  }

  const legacyId = insertResult('RES_000001', 'media/images/a.png', null)
  markResultDownloaded(db, legacyId, 'media/images/a.png')
  ok(db.prepare(`SELECT media_file_biz_id AS f FROM doc_job_result WHERE id = ?`).get(legacyId).f === 'IMG_000001',
    '旧结果行按路径回退后写回媒体文件 ID')

  const byExistingId = insertResult('RES_000002', 'media/images/a.png', 'IMG_000002')
  markResultDownloaded(db, byExistingId, 'media/images/a.png')
  ok(db.prepare(`SELECT media_file_biz_id AS f FROM doc_job_result WHERE id = ?`).get(byExistingId).f === 'IMG_000002',
    '结果行已有 ID 时优先它，不按路径改成 A')

  const explicitId = insertResult('RES_000003', 'media/images/whatever.png', null)
  markResultDownloaded(db, explicitId, 'media/images/whatever.png', 'IMG_000001')
  ok(db.prepare(`SELECT media_file_biz_id AS f FROM doc_job_result WHERE id = ?`).get(explicitId).f === 'IMG_000001',
    '显式传入的媒体文件 ID 优先')

  // 文件核对：有 ID 时只按 ID 命中；NULL 旧行才按路径回退
  const marked = markResultsFileStatusByPath(
    db, 'media/images/a.png', 'file_missing', '身份核对',
    'IMG_000001',
  )
  ok(marked >= 2, '按 ID 命中已回填的结果行', String(marked))

  // ------------------------------------------------------------
  head('⑤ media-result：旧结果行路径回退；同路径内容变了仍拒绝')
  db.prepare(
    `INSERT INTO doc_character(biz_id, name, created_at, updated_at) VALUES('CHAR_001','林晚',?,?)`,
  ).run(now, now)

  const saveRowId = insertResult('RES_SAVE_1', 'media/images/a.png', null)
  const saved = saveResult(db, ROOT, {
    resultBizId: 'RES_SAVE_1',
    assetType: 'character',
    assetBizId: 'CHAR_001',
  })
  ok(saved.mediaFileBizId === 'IMG_000001' && saved.relPath === 'media/images/a.png',
    '无 ID 的结果行按路径回退并保存成功', JSON.stringify(saved))
  ok(db.prepare(`SELECT media_file_biz_id AS f FROM doc_job_result WHERE id = ?`).get(saveRowId).f === 'IMG_000001',
    '保存时补写结果行的 media_file_biz_id')

  // 同一路径换内容：磁盘哈希与登记不一致 → 必须拒绝，不能把新内容当旧文件
  writeFileSync(join(ROOT, 'media', 'images', 'a.png'), Buffer.from([7, 7, 7, 7, 7, 7]))
  insertResult('RES_SAVE_2', 'media/images/a.png', null)
  const badSave = await catches(() => saveResult(db, ROOT, {
    resultBizId: 'RES_SAVE_2',
    assetType: 'character',
    assetBizId: 'CHAR_001',
  }))
  ok(badSave !== null && /哈希|大小/.test(String(badSave?.message ?? '')),
    '同路径不同内容 → 保存被拒绝', String(badSave?.message ?? '(没有报错)'))
} catch (err) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', err)
} finally {
  try { db.close() } catch { /* ignore */ }
  rmSync(ROOT, { recursive: true, force: true })
}

console.log('\n' + (fails.length === 0 ? '✅ PASS' : '❌ FAIL') + ` —— 通过 ${pass} / 失败 ${fails.length}`)
if (fails.length > 0) {
  for (const f of fails) console.log('  - ' + f)
  process.exit(1)
}
