#!/usr/bin/env node
/**
 * 调用 electron-builder 打包 Windows NSIS 安装包（x64）。
 *
 * pnpm 不会把 .npmrc 里 electron_builder_binaries_mirror / electron_mirror 这类自定义配置
 * 注入脚本环境，electron-builder 会按默认的 GitHub 地址下载工具二进制（winCodeSign / nsis 等），
 * 在访问 GitHub 受限的网络里会卡住。这里把 .npmrc 的镜像转成它认识的环境变量；
 * 已显式设置的镜像环境变量优先（例如 CI 里直接指向 GitHub）。
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function readNpmrc(key) {
  try {
    const text = readFileSync(join(appDir, '.npmrc'), 'utf8')
    const m = new RegExp(`^\\s*${key}\\s*=\\s*(.+?)\\s*$`, 'm').exec(text)
    return m ? m[1].trim() : null
  } catch {
    return null
  }
}

function ensureEnv(envName, npmrcKey) {
  if (process.env[envName]) return
  const value = readNpmrc(npmrcKey)
  if (value) process.env[envName] = value
}

ensureEnv('ELECTRON_BUILDER_BINARIES_MIRROR', 'electron_builder_binaries_mirror')
ensureEnv('ELECTRON_MIRROR', 'electron_mirror')

const pkg = JSON.parse(readFileSync(join(appDir, 'node_modules', 'electron-builder', 'package.json'), 'utf8'))
const binRel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin['electron-builder']
const cli = join(appDir, 'node_modules', 'electron-builder', binRel)

const r = spawnSync(process.execPath, [cli, '--win', 'nsis', '--x64', '--publish', 'never'], {
  stdio: 'inherit',
  cwd: appDir,
  env: process.env,
})
if (r.error) {
  console.error(`[build-installer] 启动 electron-builder 失败：${r.error.message}`)
  process.exit(1)
}
process.exit(r.status ?? 1)
