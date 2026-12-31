#!/usr/bin/env node
/**
 * 准备安装包内置的 ffmpeg：把锁定版本的 ffmpeg.exe / ffprobe.exe / LICENSE
 * 放入 `app/vendor/ffmpeg/`，供 electron-builder 的 extraResources 打进
 * `resources/ffmpeg/`。
 *
 * 来源（按顺序）：
 *   1) 本地 `tools/bin/ffmpeg-9.0.2-essentials_build/`（开发机已有，校验哈希后复制）
 *   2) gyan.dev 的固定版本 zip：下载 → 校验 zip SHA-256 → 解压 → 校验 exe 哈希
 *
 * vendor/ 被根 .gitignore 忽略，不进入源码仓库；CI 构建时自动下载。
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const FFMPEG_VERSION = '9.0.2'
const BUILD_NAME = `ffmpeg-${FFMPEG_VERSION}-essentials_build`
const ZIP_URL = `https://www.gyan.dev/ffmpeg/builds/packages/${BUILD_NAME}.zip`
// 固定 zip 的 SHA-256（与 gyan.dev 同目录的 .sha256 一致），版本漂移或下载损坏会直接失败
const ZIP_SHA256 = '60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba'
// 固定 exe 的 SHA-256（本机构建与 9.0.2 essentials 一致），防止解压/复制到被替换的文件
const EXE_SHA256 = {
  'ffmpeg.exe': '3256173f3f8bffd7df12227c68adf68025edb1832273a9530688a7bb1ed8edec',
  'ffprobe.exe': 'f0d36ecbbdd3bcfac3efa078c96c7271c2e68b3810595552ac3b7f17e9a65c52',
}

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(appDir, 'vendor', 'ffmpeg')
const localDir = resolve(appDir, '..', 'tools', 'bin', BUILD_NAME)

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function exesValid(dir) {
  return Object.entries(EXE_SHA256).every(([name, hash]) => {
    const p = join(dir, name)
    return existsSync(p) && sha256File(p) === hash
  })
}

function alreadyReady() {
  return exesValid(outDir) && existsSync(join(outDir, 'LICENSE'))
}

function installFrom(binDir, licensePath, label) {
  if (!exesValid(binDir)) {
    throw new Error(`${label} 中的 ffmpeg / ffprobe 与锁定版本 ${FFMPEG_VERSION} 的 SHA-256 不一致`)
  }
  if (!existsSync(licensePath)) throw new Error(`${label} 缺少 FFmpeg 的 LICENSE 文件`)
  mkdirSync(outDir, { recursive: true })
  for (const name of Object.keys(EXE_SHA256)) {
    copyFileSync(join(binDir, name), join(outDir, name))
  }
  copyFileSync(licensePath, join(outDir, 'LICENSE'))
  if (!alreadyReady()) throw new Error('复制后校验失败：vendor/ffmpeg 内容与锁定版本不一致')
  console.log(`[prepare-ffmpeg] 已从${label}安装 ffmpeg ${FFMPEG_VERSION} → ${outDir}`)
}

async function download(url, dest) {
  console.log(`[prepare-ffmpeg] 下载 ${url}`)
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok || !res.body) throw new Error(`下载失败：HTTP ${res.status} ${url}`)
  const total = Number(res.headers.get('content-length') || 0)
  let received = 0
  let lastPct = -1
  const file = createWriteStream(dest)
  try {
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.length
      if (total > 0) {
        const pct = Math.floor((received / total) * 100)
        if (pct >= lastPct + 10) {
          lastPct = pct
          console.log(`[prepare-ffmpeg]   ${pct}% (${(received / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB)`)
        }
      }
      if (!file.write(value)) await new Promise((r) => file.once('drain', r))
    }
  } finally {
    await new Promise((r) => file.end(r))
  }
  console.log(`[prepare-ffmpeg] 下载完成：${(statSync(dest).size / 1048576).toFixed(1)} MB`)
}

function extractZip(zipPath, destDir) {
  rmSync(destDir, { recursive: true, force: true })
  mkdirSync(destDir, { recursive: true })
  // Windows 10+ 自带 bsdtar，可直接解压 zip；本工具只面向 Windows x64
  const r = spawnSync('tar', ['-xf', zipPath, '-C', destDir], { stdio: 'inherit' })
  if (r.error) throw new Error(`解压失败：找不到 tar（${r.error.message}）`)
  if (r.status !== 0) throw new Error(`解压失败：tar 退出码 ${r.status}`)
}

async function main() {
  if (alreadyReady()) {
    console.log(`[prepare-ffmpeg] 已就绪（ffmpeg ${FFMPEG_VERSION}）→ ${outDir}`)
    return
  }

  // 1) 本地 tools/bin（开发机常用；CI 上不存在，会走下载）
  if (existsSync(join(localDir, 'bin'))) {
    try {
      installFrom(join(localDir, 'bin'), join(localDir, 'LICENSE'), `本地 ${localDir}`)
      return
    } catch (e) {
      console.warn(`[prepare-ffmpeg] 本地构建不可用，改为下载：${e.message}`)
    }
  }

  // 2) 固定版本下载 + 校验 + 解压
  const cacheDir = join(appDir, '.cache', 'ffmpeg-download')
  mkdirSync(cacheDir, { recursive: true })
  const zipPath = join(cacheDir, `${BUILD_NAME}.zip`)
  if (existsSync(zipPath) && sha256File(zipPath) === ZIP_SHA256) {
    console.log('[prepare-ffmpeg] 使用已缓存的 zip')
  } else {
    await download(ZIP_URL, zipPath)
  }
  const gotZipHash = sha256File(zipPath)
  if (gotZipHash !== ZIP_SHA256) {
    rmSync(zipPath, { force: true })
    throw new Error(`zip SHA-256 不匹配：期望 ${ZIP_SHA256}，实际 ${gotZipHash}`)
  }
  const extractDir = join(cacheDir, 'extract')
  extractZip(zipPath, extractDir)
  const extractedBin = findBinDir(extractDir)
  if (!extractedBin) throw new Error('解压后未找到 ffmpeg.exe / ffprobe.exe')
  installFrom(extractedBin, join(dirname(extractedBin), 'LICENSE'), `下载的 ${BUILD_NAME}`)
  rmSync(extractDir, { recursive: true, force: true })
}

/** 在解压目录里找同时含 ffmpeg.exe 与 ffprobe.exe 的 bin 目录 */
function findBinDir(root) {
  const stack = [root]
  while (stack.length) {
    const dir = stack.pop()
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    const names = new Set(entries.filter((e) => e.isFile()).map((e) => e.name))
    if (names.has('ffmpeg.exe') && names.has('ffprobe.exe')) return dir
    for (const e of entries) {
      if (e.isDirectory()) stack.push(join(dir, e.name))
    }
  }
  return null
}

main().catch((e) => {
  console.error(`[prepare-ffmpeg] 失败：${e?.stack ?? e}`)
  process.exitCode = 1
})
