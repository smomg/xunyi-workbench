#!/usr/bin/env node
/**
 * 任务 5b 自检 —— 资料新增 / 表格快速编辑 / 项目封面。
 *
 *   node .cache/legacy5b-test.mjs
 *
 * 覆盖：
 *   ① doc.create 新增角色 / 场景 / 道具成功，列表里能看到
 *   ② 快速编辑（doc.update 只改名称列）成功；旧 updatedAt → editConflict，且不写库
 *   ③ registry.setCover：注册表有相对路径、文件在 <工程>/cover/、卡片数据（media.thumb）能读到；
 *      registry.clearCover：路径清空、文件删掉
 *   ④ 非法格式 / 超过 10MB → 拒绝，且不落文件、不改注册表
 *   ⑤ 迁移 36：老 app.db（无 cover_rel_path）打开后自动补列，数据保留
 *
 * 纯 API + 临时工程，不启动 Electron、不碰 app/.userdata；测完删测试工程与封面文件。
 */

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions, sessionDb } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const ROOT = join(APP, '.tmp-5b')
const DATA = join(APP, '.tmp-5b-data')
const DATA_OLD = join(APP, '.tmp-5b-data-old')
const SRC = join(APP, '.tmp-5b-src')

setAppMeta({ name: 'xunyi-workbench', version: 'test', dataDir: DATA })
for (const d of [ROOT, DATA, DATA_OLD, SRC]) rmSync(d, { recursive: true, force: true })
mkdirSync(SRC, { recursive: true })

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

async function mustReject(fn, expectedCode, name) {
  let err = null
  try { await fn() } catch (e) { err = e }
  ok(err !== null, name, err ? `${err.code ?? ''} ${String(err.message).slice(0, 40)}` : '没有抛错')
  if (err) ok(err.code === expectedCode, name + ' → code=' + expectedCode, String(err.code))
}

function openAppDb(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const cols = db.prepare('PRAGMA table_info(project_registry)').all()
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
    return { cols: cols.map((c) => String(c.name)), version }
  } finally {
    db.close()
  }
}

function hasCoverColumn(file) {
  return openAppDb(file).cols.includes('cover_rel_path')
}

function appVersionOf(file) {
  return openAppDb(file).version
}

try {
  head('① 新增资料：角色 / 场景 / 道具（doc.create）')
  await appApi.project.create({ root: ROOT, name: '5b 自检' })
  const db = sessionDb(ROOT)

  const created = []
  for (const [category, name] of [
    ['character', '快速编辑测试角色'],
    ['scene', '快速编辑测试场景'],
    ['prop', '快速编辑测试道具'],
  ]) {
    const res = await appApi.docEdit.create({ root: ROOT, category, fields: { name } })
    created.push({ category, name, bizId: res.bizId })
    ok(/^[A-Z]+_\d+$/.test(res.bizId), `新增${name}分配了正式 ID`, res.bizId)
  }

  const centerAll = await appApi.docQuery.center({ root: ROOT, category: 'all' })
  for (const c of created) {
    const row = centerAll.rows.find((r) => r.id === c.bizId && r.category === c.category)
    ok(row !== undefined && row.name === c.name, `${c.category} 出现在列表`, row?.name)
    ok(row?.source === '手动创建', `${c.category} 来源 = 手动创建`, row?.source)
  }
  ok(centerAll.counts.character >= 1 && centerAll.counts.scene >= 1 && centerAll.counts.prop >= 1,
    '分类数量来自真实统计',
    `${centerAll.counts.character}/${centerAll.counts.scene}/${centerAll.counts.prop}`)

  // 必填校验沿用编辑弹窗：角色名称为空 → fieldRequired
  await mustReject(
    () => appApi.docEdit.create({ root: ROOT, category: 'character', fields: { name: '   ' } }),
    'fieldRequired',
    '新增角色空名称被拒',
  )

  head('② 表格快速编辑：名称列保存 + updatedAt 冲突')
  const char = created.find((c) => c.category === 'character')
  const before = (await appApi.docQuery.center({ root: ROOT, category: 'character' })).rows
    .find((r) => r.id === char.bizId)
  ok(before !== undefined, '编辑前能读到这一行', before?.name)

  await appApi.docEdit.update({
    root: ROOT,
    category: 'character',
    bizId: char.bizId,
    fields: { name: '改名后的角色' },
    expectedUpdatedAt: before.updatedAt,
  })
  const after = (await appApi.docQuery.center({ root: ROOT, category: 'character' })).rows
    .find((r) => r.id === char.bizId)
  ok(after?.name === '改名后的角色', '快速编辑保存名称成功', after?.name)
  ok(after?.updatedAt >= before.updatedAt, '更新时间前进了', `${before.updatedAt} → ${after.updatedAt}`)

  // 拿一个「旧 updatedAt」（上一版的值）再改 → 必须冲突
  const stale = after.updatedAt - 1
  await mustReject(
    () => appApi.docEdit.update({
      root: ROOT,
      category: 'character',
      bizId: char.bizId,
      fields: { name: '不该写进去的名字' },
      expectedUpdatedAt: stale,
    }),
    'editConflict',
    '旧 updatedAt 保存 → editConflict',
  )
  const still = (await appApi.docQuery.center({ root: ROOT, category: 'character' })).rows
    .find((r) => r.id === char.bizId)
  ok(still?.name === '改名后的角色', '冲突时没有静默覆盖', still?.name)
  ok(still?.updatedAt === after.updatedAt, '冲突时 updated_at 没变', String(still?.updatedAt))

  head('③ 项目封面：设置 → 注册表 / 文件 / 卡片数据；移除 → 清空')
  const srcPng = join(SRC, 'cover-source.png')
  writeFileSync(srcPng, PNG)

  const setRow = await appApi.registry.setCover({ path: ROOT, sourceFile: srcPng })
  ok(setRow.coverRelPath === 'cover/cover.png', '注册表写入了相对路径', String(setRow.coverRelPath))
  const coverFile = join(ROOT, 'cover', 'cover.png')
  ok(existsSync(coverFile), '封面文件落在 <工程>/cover/cover.png', coverFile)
  ok(statSync(coverFile).size === PNG.length, '复制的是原文件字节', String(statSync(coverFile).size))
  ok(readFileSync(coverFile).equals(PNG), '文件内容与源一致')

  const list = await appApi.registry.list()
  const listed = list.find((r) => r.path === ROOT)
  ok(listed?.coverRelPath === 'cover/cover.png', 'registry.list（卡片数据）能读到封面路径', String(listed?.coverRelPath))

  const thumb = await appApi.media.thumb({ root: ROOT, relPath: 'cover/cover.png' })
  ok(thumb.kind === 'image', '卡片封面能读成图片', thumb.kind)
  ok(thumb.dataUrl.startsWith('data:image/png;base64,'), '拿到 data URL（界面不碰 fs）', thumb.dataUrl.slice(0, 24))

  const cleared = await appApi.registry.clearCover({ path: ROOT })
  ok(cleared.coverRelPath === null, '清除后注册表路径为空', String(cleared.coverRelPath))
  ok(!existsSync(coverFile), '清除后封面文件已删除')
  const list2 = await appApi.registry.list()
  ok(list2.find((r) => r.path === ROOT)?.coverRelPath === null, 'registry.list 里也为空')

  head('④ 非法格式 / 超大文件被拒')
  const gif = join(SRC, 'cover.gif')
  writeFileSync(gif, Buffer.from('GIF89a', 'latin1'))
  await mustReject(
    () => appApi.registry.setCover({ path: ROOT, sourceFile: gif }),
    'coverFormat',
    'gif 被拒',
  )

  const huge = join(SRC, 'cover-huge.png')
  writeFileSync(huge, Buffer.alloc(10 * 1024 * 1024 + 1, 7))
  await mustReject(
    () => appApi.registry.setCover({ path: ROOT, sourceFile: huge }),
    'coverTooLarge',
    '超过 10MB 被拒',
  )

  ok(!existsSync(join(ROOT, 'cover', 'cover.png')), '被拒后没有落封面文件')
  ok((await appApi.registry.list()).find((r) => r.path === ROOT)?.coverRelPath === null,
    '被拒后注册表仍为空')
  ok(db.prepare("SELECT COUNT(*) AS n FROM doc_character WHERE name = '不该写进去的名字'").get().n === 0,
    '冲突的那次确实没写库')

  head('⑤ 迁移 36：老 app.db（没有 cover_rel_path）打开时自动补列')
  mkdirSync(DATA_OLD, { recursive: true })
  const oldFile = join(DATA_OLD, 'app.db')
  const old = new DatabaseSync(oldFile)
  old.exec(`
    CREATE TABLE project_registry (
      path TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT,
      archived INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
      last_opened_at INTEGER, format_version INTEGER
    );
    CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT);
  `)
  old.prepare(
    `INSERT INTO project_registry(path, name, archived, created_at) VALUES(?,?,0,?)`,
  ).run(ROOT, '老库里的项目', Date.now())
  old.close()
  ok(!hasCoverColumn(oldFile), '老库确实没有 cover_rel_path 列')

  setAppMeta({ name: 'xunyi-workbench', version: 'test', dataDir: DATA_OLD })
  const migrated = await appApi.registry.list()
  ok(migrated.length === 1 && migrated[0].name === '老库里的项目', '老库数据保留', migrated[0]?.name)
  ok(migrated[0]?.coverRelPath === null, '补出来的 cover_rel_path 默认 NULL')
  ok(hasCoverColumn(oldFile), '打开后列已补上')
  ok(appVersionOf(oldFile) === 37, 'app.db 迁移版本 = 37', String(appVersionOf(oldFile)))
} finally {
  closeAllSessions()
  for (const d of [ROOT, DATA, DATA_OLD, SRC]) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) { console.log('失败项：' + fails.join('、')); process.exit(1) }
console.log('✅ PASS —— 资料新增 / 名称快速编辑（含更新冲突保护）/ 项目封面设置与移除可用')
process.exit(0)
