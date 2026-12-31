#!/usr/bin/env node
/**
 * A-16 概览模块容错验收。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/a16-overview-modules-test.mjs
 *
 * 覆盖：
 *   ① 契约：`ProjectOverview` 带 `modules`，五项统计值允许 null（不再整体 stats=null）
 *   ② 后端：正常工程的每个模块 ok=true、数字有值
 *   ③ 后端：删掉一张表 → 只有依赖它的模块 ok=false 且带 error，其它模块照常返回
 *   ④ 接线：概览单卡失败显示「暂不可用」+「重试」，重试只合并该模块；分区同理
 */

import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const SRC = join(APP, 'src', 'renderer', 'src')
const SHARED = join(APP, 'src', 'shared')

const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const CACHE = join(process.cwd(), '.cache')
const DATA = join(CACHE, `a16-data-${STAMP}`)
const ROOT = join(CACHE, `a16-proj-${STAMP}`)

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
const read = (p) => readFileSync(p, 'utf8')

let closeAllSessions = null
try {
  rmSync(DATA, { recursive: true, force: true })
  rmSync(ROOT, { recursive: true, force: true })
  mkdirSync(DATA, { recursive: true })

  const { setAppMeta } = await import('../src/main/app-meta.ts')
  setAppMeta({ name: 'a16-test', version: '0.0.0-test', dataDir: DATA, documentsDir: CACHE })
  const api = await import('../src/main/api/index.ts')
  closeAllSessions = api.closeAllSessions

  head('① 契约：每模块 {ok,error}')
  const contract = read(join(SHARED, 'ipc-contract.ts'))
  ok(/interface ProjectOverviewModuleStatus[\s\S]{0,200}ok: boolean[\s\S]{0,200}error: string \| null/.test(contract),
    '契约有 ProjectOverviewModuleStatus {ok,error}')
  ok(/modules: ProjectOverviewModules/.test(contract), 'ProjectOverview 带 modules')
  ok(/materials: number \| null/.test(contract) && /pendingTasks: number \| null/.test(contract),
    '五项统计允许 null（单模块失败不整体置空）')

  head('② 后端：正常工程每个模块都 ok')
  await api.appApi.project.create({ root: ROOT, name: 'A16 容错' })
  const good = await api.appApi.project.overview({ root: ROOT })
  ok(good.modules.stats.materials.ok === true && good.stats.materials === 0, '资料模块 ok 且数字 0')
  ok(good.modules.stats.assets.ok === true, '资产模块 ok')
  ok(good.modules.stats.shots.ok === true, '分镜模块 ok')
  ok(good.modules.stats.savedVideos.ok === true, '视频模块 ok')
  ok(good.modules.stats.pendingTasks.ok === true, '待处理任务模块 ok')
  ok(good.modules.recentActivity.ok === true, '最近活动模块 ok')
  ok(good.modules.pendingItems.ok === true, '待处理事项模块 ok')
  ok(good.modules.episodes.ok === true, '分集概况模块 ok')

  head('③ 后端：单模块失败只影响自己')
  const db = new DatabaseSync(join(ROOT, 'project.db'))
  try {
    db.exec('DROP TABLE doc_media_version')
  } finally {
    db.close()
  }
  const broken = await api.appApi.project.overview({ root: ROOT })
  ok(broken.modules.stats.savedVideos.ok === false, '视频模块失败（依赖被删的表）')
  ok(broken.stats.savedVideos === null, '视频模块值 = null，不是 0')
  ok(typeof broken.modules.stats.savedVideos.error === 'string' && broken.modules.stats.savedVideos.error.length > 0,
    '失败模块带 error 说明', broken.modules.stats.savedVideos.error)
  ok(broken.stats.materials === 0 && broken.modules.stats.materials.ok === true,
    '资料模块照常返回（没被整体置空）')
  ok(broken.modules.stats.assets.ok === true && broken.modules.stats.shots.ok === true,
    '资产 / 分镜模块照常')
  ok(broken.modules.pendingItems.ok === false, '待处理事项失败（审核项依赖同一张表）')
  ok(broken.modules.recentActivity.ok === true, '最近活动照常')
  ok(broken.modules.episodes.ok === true, '分集概况照常')
  ok(Array.isArray(broken.recentActivity) && Array.isArray(broken.episodes), '失败不影响其它模块的数据数组')

  head('④ 接线：单卡「暂不可用」+ 重试只合并该模块')
  const overview = read(join(SRC, 'OverviewPanel.tsx'))
  ok(/暂不可用/.test(overview), '概览有「暂不可用」文案')
  ok(/function UnavailableBlock/.test(overview), '有统一的「暂不可用 + 重试」组件')
  ok(/retryModule/.test(overview) && /project\.overview/.test(overview), '重试重新读取概览')
  ok(/function mergeRetriedModule/.test(overview), '只合并失败模块，其它卡保持原值')
  ok(/modules\.stats\[key\]/.test(overview), '按模块读取状态')
  ok(/modules\.pendingItems\.ok/.test(overview) && /modules\.recentActivity\.ok/.test(overview),
    '待处理 / 最近活动/分集也按模块判断')

  const css = read(join(SRC, 'project-panels.css'))
  ok(/\.ov-stat-unavailable/.test(css) && /\.ov-unavailable/.test(css), '单卡 / 分区「暂不可用」有样式')

  const backend = read(join(APP, 'src', 'main', 'project', 'overview.ts'))
  ok(/function readModule/.test(backend), '后端每个模块单独 try/catch')
  ok(/modules: \{/.test(backend), '后端返回 modules 状态')
  ok(/readModule\([\s\S]{0,400}?,\s*null\)/.test(backend), '失败模块值回落 null')
} finally {
  try { if (closeAllSessions) closeAllSessions() } catch { /* ignore */ }
  try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* ignore */ }
  try { rmSync(DATA, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— A-16 概览模块容错（每模块 ok/error、单卡暂不可用、单独重试）')
