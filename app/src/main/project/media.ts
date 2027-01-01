/**
 * 媒体读取 —— 让界面能显示候选画面。
 *
 * 为什么需要这一层：
 *   · Electron 里 `<img src="file:///D:/...">` 会被 webSecurity 挡
 *   · web 测试台只暴露 `/api`，不认识 `media/` 下的文件
 * 所以统一由主进程读文件、转成 data URL 给界面。**两个宿主走同一条路。**
 *
 * 三条护栏：
 *   ① relPath 不许逃出工程目录（`..` 一律拒）
 *   ② 只允许读新链媒体区（`media/`）与项目封面（`cover/`）
 *   ③ 有大小上限，且视频只出**缩略帧**（不整段塞进内存）
 */

import type { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { resolveFfmpeg } from '../adapters/ffmpeg.ts'
import { abs } from './layout.ts'
import mainI18n from '../i18n.ts'

export class MediaError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'MediaError'
    this.code = code
  }
}

/**
 * 允许界面读取的目录前缀：**只认新链媒体区 + 项目封面**。
 *
 * 旧目录（`04_抽卡/`、`02_资产/`、`08_交付/`、`06_字幕/`、`07_代理/`、已删的 `03_锚点/`）
 * 不再放行 —— 新项目的媒体都在 `media/` 下；旧项目里旧目录的文件读不到是预期行为。
 */
const READABLE_PREFIXES = ['media/', 'cover/']

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
const VIDEO_EXT = new Set(['.mp4', '.mov', '.webm', '.mkv'])

/** 单张图最大 10MB（与项目封面上限一致；再大就不是缩略图了） */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024

export type MediaKind = 'image' | 'video' | 'other'

export function kindOf(relPath: string): MediaKind {
  const ext = extname(relPath).toLowerCase()
  if (IMAGE_EXT.has(ext)) return 'image'
  if (VIDEO_EXT.has(ext)) return 'video'
  return 'other'
}

/**
 * 把相对路径解析成绝对路径，并做三道检查。
 * 抽成纯函数，便于单测。
 */
export function resolveReadable(root: string, relPath: string): { absPath: string; kind: MediaKind } {
  const clean = String(relPath ?? '').replace(/\\/g, '/').trim()
  if (!clean) throw new MediaError('badPath', mainI18n.t('mainProjectMedia.media.pathEmpty'))
  if (clean.includes('..')) {
    throw new MediaError('escape', mainI18n.t('mainProjectMedia.media.escapeWithPath', {
      path: relPath,
    }))
  }

  const normalized = normalize(clean).replace(/\\/g, '/')
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new MediaError('absolute', mainI18n.t('mainProjectMedia.media.absolute', {
      path: relPath,
    }))
  }
  if (!READABLE_PREFIXES.some((p) => normalized.startsWith(p))) {
    throw new MediaError('notAllowed', mainI18n.t('mainProjectMedia.media.notAllowed', {
      prefixes: READABLE_PREFIXES.join(' / '),
      path: relPath,
    }))
  }

  const absPath = abs(root, normalized)
  // 再次确认落点没跑出工程根
  const rootAbs = resolve(root) + sep
  if (!resolve(absPath).startsWith(rootAbs)) {
    throw new MediaError('escape', mainI18n.t('mainProjectMedia.media.escape', { path: relPath }))
  }
  if (!existsSync(absPath)) {
    throw new MediaError('missing', mainI18n.t('mainProjectMedia.media.missing', { path: relPath }))
  }
  return { absPath, kind: kindOf(normalized) }
}

function mimeOf(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.png': return 'image/png'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.webp': return 'image/webp'
    case '.gif': return 'image/gif'
    default: return 'application/octet-stream'
  }
}

/**
 * 读图片字节头拿像素尺寸（PNG / JPEG / WebP）。
 * 只用于「图片支持时」的详情字段；读不出来返回 null，不猜测、不伪造。
 * 素材库与资产导入预览共用。
 */
export function imageSizeOfBuffer(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24) return null
  // PNG：IHDR 宽高
  if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') {
    const width = buf.readUInt32BE(16)
    const height = buf.readUInt32BE(20)
    return width > 0 && height > 0 ? { width, height } : null
  }
  // WebP：VP8X 画布尺寸
  if (
    buf.length >= 30 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    if (buf.toString('ascii', 12, 16) === 'VP8X') {
      return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) }
    }
    return null
  }
  // JPEG：扫 SOF 段
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i += 1; continue }
      const marker = buf[i + 1]
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = buf.readUInt16BE(i + 5)
        const width = buf.readUInt16BE(i + 7)
        return width > 0 && height > 0 ? { width, height } : null
      }
      const len = buf.readUInt16BE(i + 2)
      if (len < 2) return null
      i += 2 + len
    }
  }
  return null
}

export function imageSizeFromFile(file: string): { width: number; height: number } | null {
  try {
    return imageSizeOfBuffer(readFileSync(file))
  } catch {
    return null
  }
}

/** 图片 → data URL（有大小上限） */
export function imageDataUrl(root: string, relPath: string): { dataUrl: string; bytes: number } {
  const { absPath, kind } = resolveReadable(root, relPath)
  if (kind !== 'image') {
    throw new MediaError('notImage', mainI18n.t('mainProjectMedia.media.notImage', { path: relPath }))
  }
  const size = statSync(absPath).size
  if (size > MAX_IMAGE_BYTES) {
    throw new MediaError('tooLarge', mainI18n.t('mainProjectMedia.media.imageTooLarge', {
      size: Math.round(size / 1024 / 1024),
      path: relPath,
    }))
  }
  const buf = readFileSync(absPath)
  return { dataUrl: `data:${mimeOf(extname(absPath))};base64,${buf.toString('base64')}`, bytes: size }
}

/**
 * 查看原图：单张图最大 30MB。
 * 与缩略图上限（MAX_IMAGE_BYTES = 10MB）分开：列表缩略图仍走旧上限，
 * 原图只在用户明确点「查看原图」时才读，避免拖慢列表 / 撑爆内存。
 */
export const MAX_ORIGINAL_IMAGE_BYTES = 30 * 1024 * 1024

/**
 * 原图 → data URL（只读；不落盘、不写缓存）。
 *
 * 复用 resolveReadable 的三道护栏：路径不逃逸、只读 media/ + cover/、文件必须存在；
 * 再看扩展名必须是图片 + 自己的大小上限。超过上限给明确错误，不静默降级。
 */
export function originalImageDataUrl(root: string, relPath: string): { dataUrl: string; bytes: number } {
  const { absPath, kind } = resolveReadable(root, relPath)
  if (kind !== 'image') {
    throw new MediaError('notImage', mainI18n.t('mainProjectMedia.media.notImage', { path: relPath }))
  }
  const size = statSync(absPath).size
  if (size > MAX_ORIGINAL_IMAGE_BYTES) {
    throw new MediaError(
      'tooLarge',
      mainI18n.t('mainProjectMedia.media.originalTooLarge', {
        size: (size / 1024 / 1024).toFixed(1),
        max: MAX_ORIGINAL_IMAGE_BYTES / 1024 / 1024,
        path: relPath,
      }),
    )
  }
  const buf = readFileSync(absPath)
  return { dataUrl: `data:${mimeOf(extname(absPath))};base64,${buf.toString('base64')}`, bytes: size }
}

export interface ThumbOptions {
  /** 取第几秒的帧；默认 0（很多片子首帧是黑的，上层可传 0.3） */
  atSec?: number
  /** 宽度；默认 320 */
  width?: number
}

/**
 * 视频 → 缩略帧 data URL。
 *
 * 用 ffmpeg 抽一帧转 jpg。**不整段读进内存** —— 一个 5s 1080p 也有几 MB，
 * 验收台横向摆一排候选会把内存吃光。
 *
 * 落点用工程内的 `.cache/`，不用系统临时目录：
 *   · 布局里 `.cache` 本来就叫「可丢：缩略图 / 临时转码 / 探针结果」
 *   · 沙箱下写 `%TEMP%` 会被拒（ffmpeg muxer 报 Permission denied，踩过）
 */
export function videoThumb(root: string, relPath: string, opts: ThumbOptions = {}): { dataUrl: string; width: number } {
  const { absPath, kind } = resolveReadable(root, relPath)
  if (kind !== 'video') {
    throw new MediaError('notVideo', mainI18n.t('mainProjectMedia.media.notVideo', { path: relPath }))
  }

  const at = Math.max(0, opts.atSec ?? 0)
  const width = Math.max(64, Math.min(720, opts.width ?? 320))
  const ff = resolveFfmpeg()
  const cacheDir = abs(root, '.cache')
  mkdirSync(cacheDir, { recursive: true })
  const out = join(cacheDir, `thumb-${Date.now()}-${Math.floor(Math.random() * 1e6)}.jpg`)

  try {
    execFileSync(ff.ffmpeg, [
      '-y', '-v', 'error',
      '-ss', String(at),
      '-i', absPath,
      '-frames:v', '1',
      '-vf', `scale=${width}:-2`,
      '-q:v', '4',
      out,
    ], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 20_000 })

    if (!existsSync(out)) {
      throw new MediaError('noFrame', mainI18n.t('mainProjectMedia.media.noFrame', {
        path: relPath,
        at,
      }))
    }
    const buf = readFileSync(out)
    return { dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`, width }
  } catch (e) {
    if (e instanceof MediaError) throw e
    // ffmpeg 的 stderr 是唯一能说清"为什么抽不到"的东西（踩过：只报 Command failed）
    const err = e as { message?: string; stderr?: Buffer | string }
    const tail = String(err.stderr ?? '').trim().split(/\r?\n/).slice(-3).join(' | ')
    throw new MediaError(
      'thumbFailed',
      mainI18n.t('mainProjectMedia.media.thumbFailed', {
        path: relPath,
        at,
        error: tail || err.message || mainI18n.t('mainProjectMedia.common.unknown'),
      }),
    )
  } finally {
    // 只删自己产出的那一张（.cache 里可能有别人写的文件）
    rmSync(out, { force: true })
  }
}

/** 统一入口：图片直接读，视频抽帧 */
export function thumb(
  root: string,
  relPath: string,
  opts: ThumbOptions = {},
): { dataUrl: string; kind: MediaKind; bytes?: number } {
  const { kind } = resolveReadable(root, relPath)
  if (kind === 'image') {
    const r = imageDataUrl(root, relPath)
    return { dataUrl: r.dataUrl, kind, bytes: r.bytes }
  }
  if (kind === 'video') {
    const r = videoThumb(root, relPath, opts)
    return { dataUrl: r.dataUrl, kind }
  }
  throw new MediaError('unsupported', mainI18n.t('mainProjectMedia.media.unsupported', {
    path: relPath,
  }))
}

/** 单段视频最大 96MB —— 再大就不该塞进内存直接播 */
export const MAX_VIDEO_BYTES = 96 * 1024 * 1024

const VIDEO_MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
}

/** 整段视频 → data URL（界面 <video src> 直接用） */
export function videoDataUrl(root: string, relPath: string): { dataUrl: string; bytes: number } {
  const { absPath, kind } = resolveReadable(root, relPath)
  if (kind !== 'video') {
    throw new MediaError('unsupported', mainI18n.t('mainProjectMedia.media.notVideo', { path: relPath }))
  }
  const size = statSync(absPath).size
  if (size > MAX_VIDEO_BYTES) {
    throw new MediaError(
      'tooLarge',
      mainI18n.t('mainProjectMedia.media.videoTooLarge', {
        size: Math.round(size / 1024 / 1024),
        max: MAX_VIDEO_BYTES / 1024 / 1024,
      }),
    )
  }
  const ext = extname(absPath).toLowerCase()
  const b64 = readFileSync(absPath).toString('base64')
  return {
    dataUrl: `data:${VIDEO_MIME[ext] ?? 'video/mp4'};base64,${b64}`,
    bytes: size,
  }
}

const AUDIO_MIME: Record<string, string> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
}

/** 单段音频最大 32MB —— 音色参考只用来试听，不塞超大文件进内存 */
export const MAX_AUDIO_BYTES = 32 * 1024 * 1024

/** 整段音频 → data URL（音色参考试听用；不做转码） */
export function audioDataUrl(root: string, relPath: string): { dataUrl: string; bytes: number } {
  const { absPath } = resolveReadable(root, relPath)
  const ext = extname(absPath).toLowerCase()
  const mime = AUDIO_MIME[ext]
  if (!mime) {
    throw new MediaError('unsupported', mainI18n.t('mainProjectMedia.media.notAudio', { path: relPath }))
  }
  const size = statSync(absPath).size
  if (size > MAX_AUDIO_BYTES) {
    throw new MediaError(
      'tooLarge',
      mainI18n.t('mainProjectMedia.media.audioTooLarge', {
        size: Math.round(size / 1024 / 1024),
        max: MAX_AUDIO_BYTES / 1024 / 1024,
      }),
    )
  }
  const b64 = readFileSync(absPath).toString('base64')
  return { dataUrl: `data:${mime};base64,${b64}`, bytes: size }
}

/** 给测试用：确认动作真的发生了（不参与业务） */
export function _debugWrite(dir: string, name: string, body: string): void {
  writeFileSync(join(dir, name), body, 'utf8')
}
export type { DatabaseSync }
