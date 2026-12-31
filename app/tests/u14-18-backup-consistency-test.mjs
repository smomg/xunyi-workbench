#!/usr/bin/env node
/**
 * U14-18 备份一致性验收（备份期间写入被阻断/标记、缺失文件进清单、哈希不一致失败、正常备份通过）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/u14-18-backup-consistency-test.mjs
 *
 * 流程（全部经 appApi，不开窗口；临时数据只落在工作区 .cache/）：
 *   ① 正常备份：数据库引用清单里的文件按 content_hash 校验通过 → consistent / valid
 *   ② 缺失文件：引用清单有、磁盘没有 → 进 manifest.missingFiles，状态 partial，不许静默
 *   ③ 哈希不一致：磁盘内容与 doc_media_file.sha256 不符 → 整包作废（不留半成品）
 *   ④ 复制期间写入：通过测试钩子确定性地写入新文件 → 差异检测记为 added，状态 partial
 *   ⑤ 恢复前校验：篡改包内文件 → 校验失败并阻止恢复
 */

import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const CACHE = join(process.cwd(), '.cache')
const DATA = join(CACHE, `u14-18-data-${STAMP}`)
const DOCS = join(CACHE, `u14-18-docs-${STAMP}`)
const PROJECT = join(CACHE, `u14-18-proj-${STAMP}`)
const BACKUPS = join(CACHE, `u14-18-backups-${STAMP}`)
const RESTORED = join(CACHE, `u14-18-restored-${STAMP}`)
const BAD_TARGET = join(CACHE, `u14-18-badtarget-${STAMP}`)
const RESTORED2 = join(CACHE, `u14-18-restored2-${STAMP}`)

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
const MEDIA_REL = '04_抽卡/ep01/S001/v001.png'
const MISSING_REL = '04_抽卡/ep01/S001/缺文件.png'
const DURING_REL = '写入于备份期间.txt'

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) {
    pass += 1
    console.log('  ✅ ' + name + (detail === undefined ? '' : '　' + detail))
  } else {
    fail += 1
    fails.push(name)
    console.log('  ❌ ' + name + (detail === undefined ? '' : '　' + detail))
  }
}
const head = (t) => console.log('\n' + t)
const hash = (buf) => createHash('sha256').update(buf).digest('hex')
const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
const dirsIn = (dir) => (existsSync(dir) ? readdirSync(dir).filter((n) => statSync(join(dir, n)).isDirectory()) : [])

async function errorOf(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

for (const d of [DATA, DOCS, PROJECT, BACKUPS, RESTORED, BAD_TARGET, RESTORED2]) {
  rmSync(d, { recursive: true, force: true })
}
mkdirSync(DATA, { recursive: true })
mkdirSync(DOCS, { recursive: true })
mkdirSync(BACKUPS, { recursive: true })

const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'u14-18-test', version: '1.2.3-test', dataDir: DATA, documentsDir: DOCS })

const { appApi, closeAllSessions } = await import('../src/main/api/index.ts')
const { openDb } = await import('../src/main/db/connection.ts')
const { setBackupCopyHookForTest, diffInventory } = await import('../src/main/settings/backup.ts')

function withDb(fn) {
  const db = openDb(join(PROJECT, 'project.db'))
  try {
    return fn(db)
  } finally {
    try { db.close() } catch { /* ignore */ }
  }
}

function registerFile(bizId, relPath, buf, extra = {}) {
  withDb((db) => {
    db.prepare(
      `INSERT INTO doc_media_file(
         biz_id, rel_path, file_name, mime, size, sha256, source_type, created_at
       ) VALUES(?,?,?,?,?,?,?,?)`,
    ).run(
      bizId,
      relPath,
      relPath.split('/').pop(),
      extra.mime ?? 'image/png',
      extra.size ?? buf.length,
      extra.sha256 ?? hash(buf),
      extra.sourceType ?? 'imported',
      Date.now(),
    )
  })
}

function setSha(bizId, value) {
  withDb((db) => {
    db.prepare('UPDATE doc_media_file SET sha256 = ? WHERE biz_id = ?').run(value, bizId)
  })
}

function unregisterFile(bizId) {
  withDb((db) => {
    db.prepare('DELETE FROM doc_media_file WHERE biz_id = ?').run(bizId)
  })
}

try {
  head('① 正常备份：引用清单全部校验通过 → 一致 / 有效')
  const created = await appApi.project.create({ root: PROJECT, name: 'U14-18 备份一致性项目' })
  ok(existsSync(join(created.root, 'project.db')), '项目已创建', created.root)

  mkdirSync(join(PROJECT, '04_抽卡', 'ep01', 'S001'), { recursive: true })
  writeFileSync(join(PROJECT, MEDIA_REL), PNG)
  writeFileSync(join(PROJECT, '01_剧本.md'), '# U14-18 剧本\n')
  registerFile('IMG_000001', MEDIA_REL, PNG)

  const good = await appApi.settings.backupProject({ root: PROJECT, targetDir: BACKUPS })
  ok(good.check.ok === true, '备份包校验通过')
  ok(good.record.verifyStatus === 'valid', '记录状态 = 有效', good.record.verifyStatus)
  ok(good.check.consistency === 'consistent', '一致性 = 一致', good.check.consistency)
  ok(good.check.referencedFiles === 1 && good.check.verifiedFiles === 1,
    '引用 1 个、校验通过 1 个', `${good.check.referencedFiles}/${good.check.verifiedFiles}`)
  ok(good.check.missingFiles.length === 0 && good.check.changedFiles.length === 0, '无缺失、无复制期间变化')
  const goodManifest = json(join(good.record.path, 'manifest.json'))
  ok(goodManifest.formatVersion === 2, '清单格式版本 = 2', String(goodManifest.formatVersion))
  ok(goodManifest.consistency?.status === 'consistent', '清单记录 consistency=consistent')
  ok(goodManifest.consistency?.checkedFiles === goodManifest.fileCount,
    '清单记录包内核对文件数 = fileCount', `${goodManifest.consistency?.checkedFiles}/${goodManifest.fileCount}`)
  const pngEntry = goodManifest.files.find((f) => f.originalPath === MEDIA_REL)
  ok(!!pngEntry && pngEntry.sha256 === hash(PNG), '引用文件按内容哈希落清单')
  const info = readFileSync(join(good.record.path, 'backup-info.txt'), 'utf8')
  ok(info.includes('一致性：一致'), 'backup-info 记录一致性结论')

  // 纯函数：复制前后清单差异
  const before = new Map([
    ['a.png', { size: 1, mtimeMs: 1 }],
    ['b.png', { size: 2, mtimeMs: 2 }],
  ])
  const after = new Map([
    ['a.png', { size: 1, mtimeMs: 9 }],
    ['c.png', { size: 3, mtimeMs: 3 }],
  ])
  const diff = diffInventory(before, after)
  ok(diff.some((d) => d.relPath === 'a.png' && d.kind === 'modified'), '差异检测：修改')
  ok(diff.some((d) => d.relPath === 'b.png' && d.kind === 'removed'), '差异检测：删除')
  ok(diff.some((d) => d.relPath === 'c.png' && d.kind === 'added'), '差异检测：新增')

  head('② 缺失文件进清单：备份标「部分一致」，恢复时明确提示')
  registerFile('IMG_000002', MISSING_REL, Buffer.from('not-on-disk'), { size: 11 })
  const partial = await appApi.settings.backupProject({ root: PROJECT, targetDir: BACKUPS })
  ok(partial.check.ok === true, '包内文件仍可校验通过（缺失项不在包里）')
  ok(partial.check.consistency === 'partial', '一致性 = 部分一致', partial.check.consistency)
  ok(partial.check.missingFiles.includes(MISSING_REL), '缺失文件进清单', partial.check.missingFiles.join('、'))
  ok(partial.check.warnings.some((w) => w.includes('部分一致')), '返回明确警告', partial.check.warnings[0])
  ok(partial.record.verifyStatus === 'partial', '记录状态 = 部分一致（不冒充有效）', partial.record.verifyStatus)
  const partialManifest = json(join(partial.record.path, 'manifest.json'))
  ok(partialManifest.consistency?.missingFiles?.some((m) => m.relPath === MISSING_REL),
    'manifest.missingFiles 记录了缺失文件')
  ok(!partialManifest.files.some((f) => f.originalPath === MISSING_REL), '缺失文件不会被伪造成已复制')
  const listed = (await appApi.settings.backups({})).find((b) => b.id === partial.record.id)
  ok(listed?.verifyStatus === 'partial', '备份记录表保存 partial 状态', listed?.verifyStatus)

  const restored = await appApi.settings.restoreProject({
    backupPath: partial.record.path,
    targetDir: RESTORED,
  })
  ok(restored.ok === true, '部分一致的备份仍可恢复')
  ok(restored.message.includes('部分一致'), '恢复结果明确写出「部分一致」', restored.message)
  ok(existsSync(join(RESTORED, MEDIA_REL)), '已复制的引用文件被恢复')

  // 后面的用例只保留磁盘上真实存在的引用，避免「缺失」干扰
  unregisterFile('IMG_000002')

  head('③ 哈希不一致：整包作废，不留半成品')
  const beforeDirs = dirsIn(BACKUPS).length
  setSha('IMG_000001', 'f'.repeat(64))
  const mismatch = await errorOf(() => appApi.settings.backupProject({ root: PROJECT, targetDir: BACKUPS }))
  ok(mismatch !== null && /content_hash/.test(mismatch.message), '哈希不一致直接失败', mismatch?.message)
  ok(dirsIn(BACKUPS).length === beforeDirs, '失败后没有留下备份目录')
  ok(readdirSync(BACKUPS).every((n) => !n.includes('.partial-')), '没有残留 .partial- 中间目录')
  setSha('IMG_000001', hash(PNG))

  head('④ 复制期间写入：差异检测记为「新增」，标记部分一致')
  setBackupCopyHookForTest(({ index }) => {
    if (index !== 0) return
    // 模拟「备份进行中，别的写操作往项目里落了一个文件」
    writeFileSync(join(PROJECT, DURING_REL), '写入发生在备份期间\n', 'utf8')
  })
  const raced = await appApi.settings.backupProject({ root: PROJECT, targetDir: BACKUPS })
  setBackupCopyHookForTest(null)
  ok(raced.check.consistency === 'partial', '一致性 = 部分一致（不是静默成功）', raced.check.consistency)
  ok(raced.check.changedFiles.includes(DURING_REL), '变化文件进清单', raced.check.changedFiles.join('、'))
  ok(raced.check.warnings.some((w) => w.includes('复制期间变化')), '返回「复制期间变化」警告')
  const racedManifest = json(join(raced.record.path, 'manifest.json'))
  ok(racedManifest.consistency?.changedFiles?.some((c) => c.relPath === DURING_REL && c.kind === 'added'),
    'manifest.changedFiles 记录了 added')
  ok(raced.record.verifyStatus === 'partial', '记录状态 = 部分一致', raced.record.verifyStatus)
  rmSync(join(PROJECT, DURING_REL), { force: true })

  head('⑤ 恢复前校验：篡改包内文件 → 阻止恢复')
  const good2 = await appApi.settings.backupProject({ root: PROJECT, targetDir: BACKUPS })
  ok(good2.check.consistency === 'consistent', '恢复源备份重新一致')
  const tamper = join(good2.record.path, pngEntry.path)
  writeFileSync(tamper, Buffer.from('tampered'), 'utf8')
  const bad = await appApi.settings.checkBackup(good2.record.path)
  ok(bad.ok === false && bad.errors.length > 0, '校验失败并给出原因', bad.errors[0])
  const blocked = await errorOf(() => appApi.settings.restoreProject({
    backupPath: good2.record.path,
    targetDir: RESTORED2,
  }))
  ok(blocked !== null && blocked.code === 'backupInvalid', '校验失败阻止恢复', blocked?.code)
  ok(!existsSync(RESTORED2), '失败时没有创建目标目录')
} finally {
  setBackupCopyHookForTest(null)
  try { closeAllSessions() } catch { /* ignore */ }
  for (const d of [DATA, DOCS, PROJECT, BACKUPS, RESTORED, BAD_TARGET, RESTORED2]) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— U14-18 备份一致性（引用清单 / 缺失 / 哈希 / 复制期间写入 / 恢复前校验）')
