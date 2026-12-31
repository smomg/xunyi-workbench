#!/usr/bin/env node
/**
 * 应用层 API 自检 —— 新链 smoke。
 *
 * 不再 import main/legacy；只验证新基线：
 *   project / asset / media / jobs / taskCenter / 会话复用 / 新目录。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/api-smoke.mjs
 */

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setAppMeta } from '../src/main/app-meta.ts'
import { appApi, closeAllSessions, sessionCount } from '../src/main/api/index.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const DATA = join(APP, '.cache', 'api-smoke-data')
const ROOT = join(APP, '.cache', 'api-smoke-project')
const ROOT2 = join(APP, '.cache', 'api-smoke-project-2')
const FIXTURE = join(APP, '.cache', 'api-smoke-fixture')

setAppMeta({ name: 'api-smoke', version: '0', dataDir: DATA })
for (const d of [DATA, ROOT, ROOT2, FIXTURE]) rmSync(d, { recursive: true, force: true })
mkdirSync(FIXTURE, { recursive: true })

let pass = 0
const fails = []
function ok(cond, name, detail = '') {
  if (cond) { pass += 1; console.log(`  ✅ ${name}${detail ? '　' + detail : ''}`) }
  else { fails.push(name); console.log(`  ❌ ${name}${detail ? '　' + detail : ''}`) }
}
const head = (t) => console.log(`\n${t}`)

/** 1x1 PNG，足够让媒体链登记/缩略图 */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
  'base64',
)
function png(name) {
  const p = join(FIXTURE, name)
  writeFileSync(p, PNG)
  return p
}

try {
  head('① 工程：新目录，不建旧目录')
  const created = await appApi.project.create({ root: ROOT, name: 'API 新链自检' })
  ok(created.isNew === true, 'project.create 新建', String(created.isNew))
  for (const d of ['media', 'imports', 'imports/scripts', 'exports', 'backups', 'logs']) {
    ok(existsSync(join(ROOT, ...d.split('/'))), `新目录存在 ${d}`)
  }
  for (const d of ['01_剧本', '02_资产', '03_分镜', '04_抽卡', '08_交付']) {
    ok(!existsSync(join(ROOT, d)), `旧目录不再创建 ${d}`)
  }
  const info = await appApi.project.info({ root: ROOT })
  ok(info.name === 'API 新链自检', 'project.info 工程名', info.name)
  ok(info.schemaVersion > 0, 'schemaVersion 已迁移', String(info.schemaVersion))

  head('② 资产：资料中心新链')
  const char = await appApi.asset.create({
    root: ROOT, assetType: 'character', name: '林晚', description: '短发，深色外套',
  })
  const scene = await appApi.asset.create({
    root: ROOT, assetType: 'scene', name: '老屋客厅', description: '八仙桌，暖黄灯',
  })
  const prop = await appApi.asset.create({
    root: ROOT, assetType: 'prop', name: '旧相册', description: '墨绿布面，边角磨白',
  })
  ok(char.bizId.startsWith('CHAR_'), '角色正式 ID', char.bizId)
  ok(scene.bizId.startsWith('SCENE_'), '场景正式 ID', scene.bizId)
  ok(prop.bizId.startsWith('PROP_'), '道具正式 ID', prop.bizId)
  const list = await appApi.asset.list({ root: ROOT })
  ok(list.length === 3, 'asset.list 3 个资产', String(list.length))
  const detail0 = await appApi.asset.detail({ root: ROOT, assetType: 'character', assetBizId: char.bizId })
  ok(detail0.assetBizId === char.bizId && detail0.versions.length === 0, 'asset.detail 初始无版本')

  head('③ 媒体：导入图片 + 缩略图')
  const imported = await appApi.asset.importImages({
    root: ROOT,
    assetType: 'character',
    assetBizId: char.bizId,
    files: [png('portrait.png')],
    viewKind: 'portrait',
  })
  ok(imported.imported === 1, 'asset.importImages 导入 1 张', String(imported.imported))
  const detail1 = await appApi.asset.detail({ root: ROOT, assetType: 'character', assetBizId: char.bizId })
  ok(detail1.versions.length === 1, '版本列表出现 1 张', String(detail1.versions.length))
  ok(detail1.versions[0].viewKind === 'portrait', 'view_kind=portrait', detail1.versions[0].viewKind)
  const thumb = await appApi.media.thumb({ root: ROOT, relPath: detail1.versions[0].relPath, width: 64 })
  ok(String(thumb.dataUrl).startsWith('data:image/'), 'media.thumb 返回 data URL', String(thumb.dataUrl).slice(0, 24))
  const original = await appApi.media.original({ root: ROOT, relPath: detail1.versions[0].relPath })
  ok(String(original.dataUrl).startsWith('data:image/') && original.bytes > 0,
    'media.original 返回原图 data URL', `${original.bytes}B`)

  head('④ 任务与任务中心：空工程可读')
  const summary = await appApi.jobs.summary({ root: ROOT })
  ok(summary.pending + summary.succeeded + summary.failed === 0, 'job.summary 初始为 0', JSON.stringify(summary))
  const tasks = await appApi.taskCenter.list({ limit: 20 })
  ok(Array.isArray(tasks.rows), 'taskCenter.list 可读', String(tasks.rows.length))

  head('⑤ 会话复用：多次调用只开一个连接')
  const before = sessionCount()
  for (let i = 0; i < 20; i += 1) await appApi.project.info({ root: ROOT })
  ok(sessionCount() === before, '20 次 project.info 后会话数不变', String(sessionCount()))
  ok(sessionCount() === 1, '同一工程只有一个连接', String(sessionCount()))

  head('⑥ 第二个工程：连接隔离')
  await appApi.project.create({ root: ROOT2, name: '第二个工程' })
  const info2 = await appApi.project.info({ root: ROOT2 })
  ok(info2.name === '第二个工程', '第二个工程可打开', info2.name)
  ok(sessionCount() === 2, '两个工程两个会话', String(sessionCount()))

  head('⑦ 关闭与清理')
  closeAllSessions()
  ok(sessionCount() === 0, 'closeAllSessions 后会话归零', String(sessionCount()))
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
} finally {
  closeAllSessions()
  for (const d of [ROOT, ROOT2, FIXTURE, DATA]) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
  }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length > 0) {
  console.log(`失败项：${fails.join('、')}`)
  process.exit(1)
}
console.log('✅ PASS —— 新链 API 分模块可用，工程会话复用成立')
