#!/usr/bin/env node
/**
 * 启动应用窗口（开发用）。
 *
 * 为什么不用 `electron .` 直接跑：在这个环境里必须做三件事，否则进程会静默退出。
 *   ① 从环境里删掉 ELECTRON_RUN_AS_NODE（否则 electron.exe 当纯 Node 跑）
 *   ② 带 --no-sandbox
 *   ③ --user-data-dir 指向可写目录
 * 并且用 detached + unref，让脚本能立刻返回、窗口继续存在。
 *
 *   node scripts/start-app.mjs                       # 空应用
 *   node scripts/start-app.mjs D:\path\to\project    # 直接打开工程
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = fileURLToPath(new URL('..', import.meta.url))
const EXE = join(APP, 'node_modules', 'electron', 'dist', 'electron.exe')
const USER_DATA = join(APP, '.userdata')

if (!existsSync(EXE)) {
  console.error('找不到 Electron 二进制：' + EXE)
  process.exit(2)
}
mkdirSync(USER_DATA, { recursive: true })

const project = process.argv[2] ? resolve(process.argv[2]) : null
const args = ['.', '--no-sandbox', `--user-data-dir=${USER_DATA}`]
if (project) args.push('--project', project)

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
env.WORKBENCH_DEBUG = '1'

const child = spawn(EXE, args, { cwd: APP, env, stdio: 'ignore', detached: true })
child.unref()

console.log('已启动：electron ' + args.join(' '))
console.log('pid ' + child.pid + (project ? '\n工程 ' + project : ''))
console.log('日志：' + join(APP, 'workbench-log.txt'))
