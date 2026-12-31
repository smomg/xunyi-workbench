#!/usr/bin/env node
/**
 * 端到端自检：隐藏窗口启动 → 在页面里调 window.api → 结果写文件 → 退出。
 *
 * 为什么需要这个脚本，而不能直接 `electron .`：
 *
 *  1. ELECTRON_RUN_AS_NODE=1
 *     宿主环境（VS Code / DSH 这类 Electron 宿主）会把它注入环境变量。
 *     一旦存在，electron.exe 会当**纯 Node**跑，`require('electron').app` 是 undefined，
 *     表现为「Cannot read properties of undefined (reading 'whenReady')」。
 *     → 必须从子进程环境里删掉。
 *
 *  2. --no-sandbox
 *     在受限沙箱里，Electron 起不来会在 0.6 秒内静默退出，连主进程脚本都跑不到。
 *
 *  3. --user-data-dir 指向工作区内
 *     Electron 启动时要写 %APPDATA% 下的 userData；如果那里不可写，会静默失败。
 *
 * stdout 抓不到（Electron 在 Windows 是 GUI 子系统），所以结果走文件。
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = resolve(fileURLToPath(import.meta.url), '..', '..')
const EXE = join(APP, 'node_modules', 'electron', 'dist', 'electron.exe')
const USER_DATA = join(APP, '.userdata')
const RESULT = join(APP, 'smoke-result.json')
const LOG = join(APP, 'smoke-log.txt')
const TIMEOUT_MS = 30000

if (!existsSync(EXE)) {
  console.error('找不到 Electron 二进制：' + EXE)
  console.error('先跑：node node_modules/electron/install.js（需要 ELECTRON_MIRROR）')
  process.exit(2)
}

for (const f of [RESULT, LOG]) rmSync(f, { force: true })
mkdirSync(USER_DATA, { recursive: true })

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const args = ['.', '--smoke', '--no-sandbox', `--user-data-dir=${USER_DATA}`]
console.log('启动：electron ' + args.join(' '))

const child = spawn(EXE, args, { cwd: APP, env, stdio: 'ignore' })

const t0 = Date.now()
let exitedEarly = false
while (Date.now() - t0 < TIMEOUT_MS) {
  await new Promise((r) => setTimeout(r, 250))
  if (existsSync(RESULT)) break
  if (child.exitCode !== null) { exitedEarly = true; break }
}

try { child.kill() } catch { /* already gone */ }

console.log('')
if (!existsSync(RESULT)) {
  console.error('❌ 没有生成 smoke-result.json')
  if (exitedEarly) console.error('   进程提前退出。看 smoke-log.txt 最后一步停在哪。')
  if (existsSync(LOG)) {
    console.error('--- smoke-log.txt ---')
    console.error(readFileSync(LOG, 'utf8').trimEnd())
  }
  console.error('')
  console.error('排查顺序：')
  console.error('  ① ELECTRON_RUN_AS_NODE 是否清掉了')
  console.error('  ② 是否带了 --no-sandbox')
  console.error('  ③ --user-data-dir 是否指向可写目录')
  process.exit(1)
}

const result = JSON.parse(readFileSync(RESULT, 'utf8'))
const r = result.renderer ?? {}
const d = result.disk ?? {}
const p = r.project ?? {}
console.log('--- 主进程 ---')
console.log('  Electron ' + result.main?.electron + '  Node ' + result.main?.node + '  Chromium ' + result.main?.chrome)
console.log('--- Renderer / IPC ---')
console.log('  window.api 存在      ' + (r.hasApi === true ? '✅' : '❌'))
console.log('  query system.info    ' + (r.electron ? '✅ ' + r.electron : '❌'))
console.log('  cmd   system.ping    ' + (r.pong === true ? '✅ echo=' + r.echo : '❌'))
console.log('  require 已隔离       ' + (r.hasNodeRequire === false ? '✅ 拿不到' : '❌ 能拿到，危险'))
console.log('  对账面板已挂载       ' + (r.hasPanel === true ? '✅' : '❌'))
console.log('--- W6 工程初始化 ---')
const c = p.created ?? {}
const i = p.readback ?? {}
console.log('  project.create       ' + (c.dbPath ? '✅ isNew=' + c.isNew : '❌'))
console.log('  目录树               ' + (c.dirs ? '✅ 新建 ' + c.dirs.created.length + ' 个，已有 ' + c.dirs.existed + ' 个' : '❌'))
console.log('  schema 版本          ' + (c.schemaVersion ? '✅ v' + c.schemaVersion + ' / target v' + c.targetVersion : '❌'))
console.log('  project.info 读回    ' + (i.name ? '✅ name=' + i.name + ' 目录 ' + i.dirsPresent + '/' + i.dirsExpected : '❌'))
console.log('  幂等（再建一次）      ' + (p.idempotent ? '✅ entityId 不变、isNew=false' : '❌'))
console.log('--- 新基线：工程概况（只读）---')
const ov = p.overview ?? {}
console.log('  project.overview     ' + (ov && typeof ov === 'object' ? '✅ keys=' + Object.keys(ov).length : '❌'))
console.log('  （旧 W14 对账已随 legacy 模块隔离，不再走 IPC）')
console.log('--- 磁盘独立核对（Main 侧）---')
for (const [k, v] of Object.entries(d)) {
  console.log('  ' + k.padEnd(18) + (v === true ? '✅' : '❌'))
}
if (result.diskError) console.log('  磁盘核对异常：' + result.diskError)
if (r.error) console.log('  错误：' + r.error)
console.log('')
console.log(result.pass ? '✅ PASS' : '❌ FAIL')
process.exit(result.pass ? 0 : 1)
