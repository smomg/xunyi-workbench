#!/usr/bin/env node
/**
 * legacy11 自检（R-041 启动自动打开上次项目，取代 R-036）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON app/tests/legacy11-test.mjs
 *
 * 覆盖启动决策 `registry.startup`：
 *   ① 无历史 → 停在「我的项目」（none），不建库
 *   ② 创建 / 重新打开项目 → last_opened 更新，健康 → 直接进入（open）
 *   ③ 身份不一致（注册表 entityId ≠ manifest）→ 我的项目 + 原因
 *   ④ 库损坏（project.db 不是 SQLite）→ 我的项目 + 原因，不修复、不重建
 *   ⑤ 路径不存在 → 我的项目 + 原因，不自动删除记录、不重建目录
 *   ⑥ 显式 --project 优先；显式路径不可用时不回退到上次项目
 *   ⑦ 已归档项目不参与「上次打开」
 *
 * 只写工作区 `.cache/legacy11-*`，测完删除；不碰 app/.userdata、%APPDATA%。
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appApi, closeAllSessions } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'

const CACHE = join(process.cwd(), '.cache')
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const DATA = join(CACHE, `legacy11-data-${STAMP}`)
const P1 = join(CACHE, `legacy11-proj-1-${STAMP}`)
const P2 = join(CACHE, `legacy11-proj-2-${STAMP}`)
const P3 = join(CACHE, `legacy11-proj-3-${STAMP}`)
const P4 = join(CACHE, `legacy11-proj-4-${STAMP}`)
const MISSING = join(CACHE, `legacy11-missing-${STAMP}`)

// 注册表落在 <dataDir>/app.db —— 测试用独立临时目录，绝不碰真实 %APPDATA%
setAppMeta({ dataDir: DATA })

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass += 1; console.log('  ✅ ' + name + (detail === undefined ? '' : '　' + detail)) }
  else { fail += 1; fails.push(name); console.log('  ❌ ' + name + (detail === undefined ? '' : '　' + detail)) }
}
const head = (t) => console.log('\n' + t)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

const cleanup = [DATA, P1, P2, P3, P4, MISSING]
for (const d of cleanup) rmSync(d, { recursive: true, force: true })

try {
  head('① 无历史 → 我的项目')
  ok((await appApi.registry.list()).length === 0, '注册表为空')
  const none = appApi.registry.startup({})
  ok(none.action === 'none' && none.source === 'none' && none.path === null,
    '无历史 → action=none（我的项目，无提示）', JSON.stringify(none))
  ok(!existsSync(join(MISSING, 'project.db')), '没有自动创建空库')

  head('② 创建 / 打开 → last_opened 更新；健康上次项目 → 进入')
  const c1 = await appApi.project.create({ root: P1, name: '上次项目' })
  const rows1 = await appApi.registry.list()
  ok(rows1.length === 1 && rows1[0].lastOpenedAt !== null,
    '创建项目时写入 last_opened_at', String(rows1[0]?.lastOpenedAt))
  ok(appApi.registry.lastOpened().path === P1, 'app_state 指针 = 新项目')
  const open1 = appApi.registry.startup({})
  ok(open1.action === 'open' && open1.source === 'lastOpened' && open1.path === P1,
    '健康上次项目 → 直接进入（等价点卡片）', JSON.stringify(open1))
  ok(open1.reason === null, '健康时没有失败原因')

  await sleep(20)
  await appApi.project.create({ root: P2, name: '第二项目' })
  ok(appApi.registry.startup({}).path === P2, '最新创建的项目成为「上次」')

  await sleep(20)
  const r1 = appApi.registry.remember({ path: P1, name: '上次项目', entityId: c1.entityId })
  ok(r1.lastOpenedAt !== null && r1.lastOpenedAt > rows1[0].lastOpenedAt,
    '重新打开项目 → last_opened_at 向前更新', String(r1.lastOpenedAt))
  ok(appApi.registry.startup({}).path === P1, '重新打开的项目回到「上次」并可直接进入')

  head('③ 身份不一致 → 我的项目 + 原因')
  appApi.registry.remember({ path: P1, name: '上次项目', entityId: 'ENTITY-OTHER' })
  const db1 = join(P1, 'project.db')
  const db1Hash = sha(db1)
  const mismatch = appApi.registry.startup({})
  ok(mismatch.action === 'reject' && mismatch.source === 'lastOpened' &&
    mismatch.path === P1 && /身份不一致/.test(mismatch.reason ?? ''),
    '身份不一致 → reject + 明确原因', String(mismatch.reason))
  ok(appApi.registry.list().some((r) => r.path === P1), '注册表记录未被自动删除')
  ok(sha(db1) === db1Hash, '工程库未被改动')
  appApi.registry.remember({ path: P1, name: '上次项目', entityId: c1.entityId })
  ok(appApi.registry.startup({}).action === 'open', '身份恢复后又可进入')

  head('④ 库损坏 → 我的项目 + 原因（不修复 / 不重建）')
  await sleep(20)
  await appApi.project.create({ root: P3, name: '坏库项目' })
  const db3 = join(P3, 'project.db')
  writeFileSync(db3, 'this is not a sqlite database')
  const db3Hash = sha(db3)
  const db3Size = statSync(db3).size
  const corrupt = appApi.registry.startup({})
  ok(corrupt.action === 'reject' && corrupt.source === 'lastOpened' &&
    corrupt.path === P3 && /项目数据库/.test(corrupt.reason ?? ''),
    '库损坏 → reject + 明确原因', String(corrupt.reason))
  ok(sha(db3) === db3Hash && statSync(db3).size === db3Size, '坏库原样保留（未修复 / 未重建）')
  ok(appApi.registry.list().some((r) => r.path === P3), '注册表记录未被自动删除')

  head('⑤ 路径不存在 → 我的项目 + 原因（不删记录 / 不重建目录）')
  await sleep(20)
  await appApi.project.create({ root: P4, name: '将消失的项目' })
  rmSync(P4, { recursive: true, force: true })
  const missing = appApi.registry.startup({})
  ok(missing.action === 'reject' && missing.source === 'lastOpened' &&
    missing.path === P4 && /不存在|无法访问/.test(missing.reason ?? ''),
    '路径不存在 → reject + 明确原因', String(missing.reason))
  ok(appApi.registry.list().some((r) => r.path === P4), '不自动删除失效记录')
  ok(!existsSync(P4), '不自动重建项目目录')

  head('⑥ 显式 --project 优先')
  const explicit = appApi.registry.startup({ explicitPath: P1 })
  ok(explicit.action === 'open' && explicit.source === 'explicit' && explicit.path === P1,
    '显式指定健康项目 → 进入（优先于更新的 P4 候选）', JSON.stringify(explicit))
  const explicitBad = appApi.registry.startup({ explicitPath: MISSING })
  ok(explicitBad.action === 'reject' && explicitBad.source === 'explicit' &&
    explicitBad.path === MISSING && Boolean(explicitBad.reason),
    '显式指定不可用 → reject + 原因，不回退到上次项目', String(explicitBad.reason))
  ok(!existsSync(MISSING), '不自动创建显式指定的目录 / 空库')

  head('⑦ 已归档项目不参与「上次打开」')
  appApi.registry.archive({ path: P1, archived: true })
  const archived = appApi.registry.startup({})
  ok(archived.action === 'reject' && archived.path === P4,
    '归档的 P1 被跳过，候选仍是缺失的 P4', JSON.stringify(archived))
  appApi.registry.archive({ path: P1, archived: false })

  head('⑧ 全程只读：不建库 / 不修复 / 不删记录')
  const all = await appApi.registry.list()
  ok(all.length === 4, '四条记录都还在（P1/P2/P3/P4）', all.map((r) => r.name).join('、'))
  ok(!existsSync(join(MISSING, 'project.db')), '缺失路径下没有出现空库')
  ok(appApi.registry.startup({ explicitPath: P2 }).action === 'open', 'P2 仍健康（未被误伤）')
} catch (e) {
  fail += 1
  fails.push('异常：' + (e?.message ?? String(e)))
  console.error(e)
} finally {
  closeAllSessions()
  for (const d of cleanup) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }) } catch { /* 不掩盖测试结果 */ }
  }
  ok(cleanup.every((d) => !existsSync(d)), '测试工程与测试 dataDir 已删除')
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail > 0) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— 启动自动打开上次项目（R-041）决策成立')
