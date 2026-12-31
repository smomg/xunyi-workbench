#!/usr/bin/env node
/**
 * 验收脚本汇总执行器。
 *
 * 依次执行 `app/tests/*.mjs`，逐个输出通过/失败；任一脚本非零退出，本进程退出 1。
 * 工作目录固定为 `app/`，与 `npm run test:acceptance` 一致；测试数据仍写 `.cache/`。
 *
 * 用法：
 *   node scripts/acceptance.mjs            # 全部
 *   node scripts/acceptance.mjs e14d ui05  # 只跑文件名包含这些片段的脚本
 */

import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TESTS = join(APP, 'tests')
const TIMEOUT_MS = 10 * 60 * 1000

const filters = process.argv.slice(2).filter((a) => !a.startsWith('-'))

const files = readdirSync(TESTS)
  .filter((f) => f.endsWith('.mjs'))
  .filter((f) => filters.length === 0 || filters.some((k) => f.includes(k)))
  .sort()

if (files.length === 0) {
  console.error(filters.length === 0
    ? `未找到验收脚本：${TESTS}`
    : `没有匹配 ${filters.join(' / ')} 的验收脚本`)
  process.exit(1)
}

const results = []
const startedAt = Date.now()

for (const [index, file] of files.entries()) {
  const label = `[${index + 1}/${files.length}] ${file}`
  console.log(`\n===== ${label} =====`)
  const t0 = Date.now()
  // stdio: 'inherit' —— 沙箱下管道会被拒绝（EPERM），同时让用户直接看到每个脚本的断言输出。
  const r = spawnSync(
    process.execPath,
    ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', join(TESTS, file)],
    {
      cwd: APP,
      stdio: 'inherit',
      timeout: TIMEOUT_MS,
      env: process.env,
    },
  )
  const seconds = ((Date.now() - t0) / 1000).toFixed(1)

  const passed = r.status === 0 && !r.error
  let detail = ''
  if (r.error) detail = r.error.message
  else if (r.signal) detail = `被信号 ${r.signal} 终止`
  else if (r.status !== 0) detail = `退出码 ${r.status}`

  console.log(`${passed ? '✅ PASS' : '❌ FAIL'}  ${file}  (${seconds}s${detail ? `，${detail}` : ''})`)
  results.push({ file, passed, seconds, detail })
}

const failed = results.filter((r) => !r.passed)
const totalSeconds = ((Date.now() - startedAt) / 1000).toFixed(1)

console.log('\n' + '='.repeat(60))
console.log(`验收汇总：${results.length} 个脚本，通过 ${results.length - failed.length}，失败 ${failed.length}，耗时 ${totalSeconds}s`)
if (failed.length > 0) {
  console.log('失败脚本：')
  for (const r of failed) console.log(`  - ${r.file}（${r.detail}）`)
  process.exit(1)
}
console.log('全部通过')
