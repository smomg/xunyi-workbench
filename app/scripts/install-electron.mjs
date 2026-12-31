#!/usr/bin/env node
/**
 * Electron 44 的 npm 包不再自带二进制（package.json 没有 postinstall，files 里也没有 dist），
 * 需要显式执行 `node node_modules/electron/install.js` 下载。
 *
 * 本脚本作为根 `postinstall` 自动执行：
 *   - 已有二进制 → 直接跳过
 *   - 没有 → 运行 electron/install.js（Windows 下得到 node_modules/electron/dist/electron.exe）
 *   - 镜像：优先 ELECTRON_MIRROR / npm_config_electron_mirror，否则读 app/.npmrc 的 electron_mirror
 */
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const electronDir = join(appDir, 'node_modules', 'electron')
const distDir = join(electronDir, 'dist')
const installScript = join(electronDir, 'install.js')

function binaryExists() {
  return existsSync(join(distDir, process.platform === 'win32' ? 'electron.exe' : 'electron'))
}

if (binaryExists()) {
  console.log('[install-electron] Electron 二进制已就绪')
  process.exit(0)
}

if (!existsSync(installScript)) {
  console.log('[install-electron] 未找到 node_modules/electron/install.js，跳过（可能尚未安装依赖）')
  process.exit(0)
}

if (!process.env.ELECTRON_MIRROR && !process.env.npm_config_electron_mirror) {
  try {
    const npmrc = readFileSync(join(appDir, '.npmrc'), 'utf8')
    const m = /^\s*electron_mirror\s*=\s*(.+?)\s*$/m.exec(npmrc)
    if (m) {
      process.env.ELECTRON_MIRROR = m[1]
      console.log(`[install-electron] 使用镜像 ${m[1]}`)
    }
  } catch {
    /* 没有 .npmrc 就按 Electron 默认源 */
  }
}

console.log('[install-electron] 下载 Electron 二进制…')
const r = spawnSync(process.execPath, [installScript], { stdio: 'inherit', cwd: appDir, env: process.env })
if (r.error) {
  console.error(`[install-electron] 启动 install.js 失败：${r.error.message}`)
  process.exit(1)
}
if (r.status !== 0) {
  console.error(`[install-electron] install.js 退出码 ${r.status ?? 'null'}`)
  process.exit(r.status ?? 1)
}
if (!binaryExists()) {
  console.error('[install-electron] 安装后仍未找到 Electron 二进制')
  process.exit(1)
}
console.log('[install-electron] 完成')
