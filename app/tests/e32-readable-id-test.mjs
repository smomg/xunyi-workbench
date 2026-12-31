#!/usr/bin/env node
/**
 * E-32 自检：可读 ID 统一发号。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/e32-readable-id-test.mjs
 *
 * 断言：
 *   · `allocateReadableId()` 单调递增、持久化（重开库继续）、删除行后不复用；
 *   · 迁移 54 从现有业务表回填 next = max(号)+1，不撞历史号；
 *   · 已存在的号（迁移后手工补塞的旧行）会被跳过；
 *   · 全部原调用点改用统一发号器（静态扫描：不再有 maxSeq/nextSeq/nextBizId/padStart(6)）。
 */

import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { openDb } from '../src/main/db/connection.ts'
import { migrate } from '../src/main/db/migrations.ts'
import { SQL_054_READABLE_ID } from '../src/main/db/sql/054-readable-id.ts'
import {
  allocateReadableId,
  formatReadableId,
  peekReadableId,
} from '../src/main/domain/readable-id.ts'

let pass = 0
const fails = []
function ok(cond, name, detail = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? '　' + detail : ''}`) }
  else { fails.push(name); console.log(`  ❌ ${name}${detail ? '　' + detail : ''}`) }
}
function head(t) { console.log(`\n${t}`) }
const read = (p) => readFileSync(p, 'utf8')

const TS = new Date().toISOString().replace(/[:.]/g, '-')
const ROOT = join(process.cwd(), '.cache', `e32-${TS}`)
rmSync(ROOT, { recursive: true, force: true })
mkdirSync(ROOT, { recursive: true })
const dbPath = join(ROOT, 'project.db')

let db = openDb(dbPath)
try {
  migrate(db)

  // ------------------------------------------------------------
  head('① 迁移 54 建立 10 个前缀序列（初始 next=1）')
  const prefixes = ['MV', 'JOB', 'RES', 'EXP', 'IMG', 'VID', 'AUD', 'OTH', 'VR', 'REF']
  const seqRows = db.prepare(`SELECT prefix, next_val FROM readable_id ORDER BY prefix`).all()
  ok(seqRows.length === prefixes.length, '序列行数 = 10', String(seqRows.length))
  for (const p of prefixes) {
    const row = seqRows.find((r) => r.prefix === p)
    ok(row !== undefined && Number(row.next_val) === 1, `${p} 初始 next=1`, String(row?.next_val))
  }

  // ------------------------------------------------------------
  head('② 单调递增 + 格式正确（每个前缀各取 2 个）')
  for (const p of prefixes) {
    const a = allocateReadableId(db, p)
    const b = allocateReadableId(db, p)
    const re = new RegExp(`^${p}_\\d{6}$`)
    ok(re.test(a) && re.test(b) && a !== b, `${p}: ${a} → ${b}`)
    ok(Number(b.slice(-6)) === Number(a.slice(-6)) + 1, `${p} 序号 +1`, `${a} → ${b}`)
  }
  ok(peekReadableId(db, 'JOB') === 3, 'peek 不动序列（JOB 下一个 = 3）', String(peekReadableId(db, 'JOB')))
  ok(formatReadableId('mv', 7) === 'MV_000007', 'formatReadableId 归一化前缀 + 补零', formatReadableId('mv', 7))

  // ------------------------------------------------------------
  head('③ 持久化：重开同一个库继续单调（不回到 1）')
  const beforeRestart = allocateReadableId(db, 'EXP') // EXP_000003
  db.close()
  db = openDb(dbPath)
  const afterRestart = allocateReadableId(db, 'EXP')
  ok(beforeRestart === 'EXP_000003' && afterRestart === 'EXP_000004',
    '重启后 EXP_000003 → EXP_000004', `${beforeRestart} → ${afterRestart}`)

  // 两个连接共用同一个库：发号不会各自回退到同一个号（WAL + 原子 UPSERT）
  const dbB = openDb(dbPath)
  const fromA = allocateReadableId(db, 'JOB')
  const fromB = allocateReadableId(dbB, 'JOB')
  dbB.close()
  ok(fromA === 'JOB_000003' && fromB === 'JOB_000004',
    '两个连接交叉发号仍单调（JOB_000003 → JOB_000004）', `${fromA} → ${fromB}`)

  // ------------------------------------------------------------
  head('④ 删除最高号后不复用')
  const imgA = allocateReadableId(db, 'IMG') // 第 3 个（前两个在 ②）
  const now = Date.now()
  db.prepare(
    `INSERT INTO doc_media_file(
       biz_id, rel_path, file_name, mime, size, sha256, source_type,
       lifecycle, status, created_at
     ) VALUES(?,?,?,?,?,?, 'imported', 'active', 'ok', ?)`,
  ).run(imgA, `media/e32/${imgA}.png`, `${imgA}.png`, 'image/png', 3, `sha-${imgA}`, now)
  db.prepare(`DELETE FROM doc_media_file WHERE biz_id = ?`).run(imgA)
  const imgB = allocateReadableId(db, 'IMG')
  ok(Number(imgB.slice(-6)) === Number(imgA.slice(-6)) + 1, `删掉 ${imgA} 后仍发 ${imgB}（不复用）`)

  // ------------------------------------------------------------
  head('⑤ 迁移回填：已有业务行 next = max+1；手工补塞的号被跳过')
  db.exec(`DELETE FROM readable_id`)
  const seedFile = (id, sha) => db.prepare(
    `INSERT INTO doc_media_file(
       biz_id, rel_path, file_name, mime, size, sha256, source_type,
       lifecycle, status, created_at
     ) VALUES(?,?,?,?,?,?, 'imported', 'active', 'ok', ?)`,
  ).run(id, `media/e32-seed/${id}.png`, `${id}.png`, 'image/png', 1, sha, now)
  seedFile('IMG_000009', 'sha-seed-9')
  db.prepare(
    `INSERT INTO doc_job(biz_id, kind, status, phase, provider_id, model_id, retryable, created_at, updated_at)
     VALUES('JOB_000007','image','pending','submit','mock','mock-1',0,?,?)`,
  ).run(now, now)
  db.prepare(
    `INSERT INTO doc_media_version(biz_id, media_file_biz_id, asset_type, asset_biz_id,
       media_kind, view_kind, review_status, is_default, version_no, created_at)
     VALUES('MV_000011','IMG_000009','character','CHAR_001','image','','candidate',0,1,?)`,
  ).run(now)
  db.exec(SQL_054_READABLE_ID)
  ok(peekReadableId(db, 'IMG') === 10, 'IMG 回填 next=10（max 9+1）', String(peekReadableId(db, 'IMG')))
  ok(peekReadableId(db, 'JOB') === 8, 'JOB 回填 next=8（max 7+1）', String(peekReadableId(db, 'JOB')))
  ok(peekReadableId(db, 'MV') === 12, 'MV 回填 next=12（max 11+1）', String(peekReadableId(db, 'MV')))
  ok(allocateReadableId(db, 'IMG') === 'IMG_000010', '回填后从 IMG_000010 继续')

  // 迁移后手工补塞的号：IMG_000010 已被上面占掉；再塞 IMG_000011 后发号应跳到 12
  seedFile('IMG_000011', 'sha-seed-11')
  const skipped = allocateReadableId(db, 'IMG')
  ok(skipped === 'IMG_000012', '目标表已有 IMG_000011 → 跳过发 IMG_000012', skipped)

  // ------------------------------------------------------------
  head('⑥ 静态扫描：原调用点只调用统一发号器')
  const APP = process.cwd()
  const switched = [
    'src/main/project/media-version.ts',
    'src/main/jobs/store.ts',
    'src/main/project/export.ts',
    'src/main/media-library/index.ts',
    'src/main/project/voice.ts',
    'src/main/project/video-import.ts',
    'src/main/project/media-assets.ts',
    'src/main/workbench/shot-refs.ts',
    'src/main/jobs/download.ts',
  ]
  for (const rel of switched) {
    const src = read(join(APP, rel))
    ok(src.includes('allocateReadableId'), `${rel} 调用 allocateReadableId`)
    ok(!/function\s+(maxSeq|nextSeq|nextBizId|allocateMediaBizId)\s*\(/.test(src),
      `${rel} 不再定义本地扫表发号函数`)
    ok(!/padStart\(6/.test(src), `${rel} 不再手写 6 位补零`)
    ok(!/SELECT\s+MAX\([^)]*\)/i.test(src), `${rel} 不再 SQL MAX+1`)
  }
  const allocator = read(join(APP, 'src/main/domain/readable-id.ts'))
  ok(/ON CONFLICT\(prefix\) DO UPDATE SET next_val = next_val \+ 1/.test(allocator),
    'allocator 用原子 UPSERT 递增')
  ok(/RETURNING next_val/.test(allocator), 'allocator 单条语句取回新序列值')
  const migration = read(join(APP, 'src/main/db/sql/054-readable-id.ts'))
  for (const p of prefixes) {
    ok(new RegExp(`\\('${p}',`).test(migration), `迁移 54 回填 ${p}`)
  }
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
