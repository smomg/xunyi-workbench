/**
 * 结果下载 —— 《技术架构设计方案》8.6 / 8.7。
 *
 * 把服务商返回的图片 / 视频落到工程里：
 *   data:image/png;base64,…  → 直接解码
 *   https://…                → 流式下载（图片 50MB / 120s，视频 500MB / 10min）
 *   http://127.0.0.1|localhost → 只给本地测试用（其余 http 一律拒绝）
 *
 * 8.6「保存下载进度」+ 8.7「使用临时文件 / 流式下载 / 校验大小与哈希 / 原子移动」：
 *   · 先写 `<目标>.part`，每写满 ≥1MB 通过 `onProgress` 上报一次（调用方落库，节流）；
 *   · 重新下载时若 `.part` 存在 → 发 `Range: bytes=N-`；
 *       服务端 206 → 续写；200（不支持 Range）→ 从头写；416 → 丢弃 .part 从头来；
 *   · 完成时校验最终大小（与 Content-Length / Content-Range 的总长比对）并计算 sha256；
 *   · `.part` 与正式文件同目录 → 同分区 rename 原子；失败保留 `.part` 供下次续传。
 *
 * 落盘规则与 `project/media-assets.ts` 一致：
 *   图片 → `media/images/<characters|scenes|props|shots>/IMG_000001.<ext>`
 *   视频 → `media/videos/shots/VID_000001.<mp4|webm>`
 *   只建 `doc_media_file`（lifecycle=active / status=ok）。
 *
 * R-026：**下载器不建 `doc_media_version`**。任务成功只代表文件落盘成功（R-004）；
 * 生成结果要用户在工作区显式点「保存到当前资产 / 当前镜头」才成为候选。
 *
 * 身份是 sha256；`rel_path` 只是别名。下载器**不碰 doc_job_result 状态**
 * （它不知道结果行号），进度由调用方通过 `onProgress` 落库。
 */

import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import {
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { dirname, extname, resolve } from 'node:path'
import type { AssetType } from '@shared/ipc-contract'
import { abs } from '../project/layout.ts'
import { sha256Buffer } from '../project/hash.ts'
import { withTransaction } from '../db/change-log.ts'
import { allocateReadableId } from '../domain/readable-id.ts'
import { relPathTaken } from '../domain/media-file-identity.ts'
import { checkDownloadSpace, diskFullMessage } from './disk-space.ts'
import mainI18n from '../i18n.ts'

export class DownloadError extends Error {
  readonly code: string
  /** HTTP 下载失败时的状态码（用于区分结果过期 404/410）；非 HTTP 失败为 null */
  readonly httpStatus: number | null
  constructor(code: string, message: string, httpStatus: number | null = null) {
    super(message)
    this.name = 'DownloadError'
    this.code = code
    this.httpStatus = httpStatus
  }
}

/** 单张图最大 50MB（与任务层大文件保护一致） */
export const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024
/** 下载超时 120s */
export const DOWNLOAD_TIMEOUT_MS = 120_000

/** 单段视频最大 500MB */
export const MAX_VIDEO_BYTES = 500 * 1024 * 1024
/** 视频下载超时 10 分钟 */
export const VIDEO_DOWNLOAD_TIMEOUT_MS = 600_000

/** 进度落库节流：至少 1MB 一次（8.6「保存下载进度」） */
export const DOWNLOAD_PROGRESS_STEP_BYTES = 1024 * 1024

const HTTP_LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])

export interface DownloadProgress {
  /** 已写入 `.part` 的总字节数（含续传前已有的部分） */
  bytesDownloaded: number
  /** 服务端声明的总大小；未知为 null */
  totalBytes: number | null
  /** `.part` 的工程内相对路径 */
  tempRelPath: string
}

export type DownloadProgressHandler = (progress: DownloadProgress) => void

/**
 * 下载前空间检查（总体设计 4.4 / E12 第六轮表 3 DISK_FULL）。
 * 不足时抛 `DownloadError('disk_full')`：**这一条结果不下载**，任务仍是 succeeded。
 */
function assertDownloadSpace(root: string): void {
  const check = checkDownloadSpace(root)
  if (!check.ok) throw new DownloadError('disk_full', diskFullMessage())
}

/** 结果行上的 error_type：磁盘满 / 结果过期（有 retention 时）/ 其它下载失败 */
export type DownloadFailureErrorType = 'disk_full' | 'result_expired' | 'download_failed'

/**
 * 下载失败的 error_type 归类。
 *
 * `result_expired` 只在「服务商登记了结果保留期限 + 结果地址回 404/410」时成立；
 * 判断不了的一律回到既有分类 `download_failed`（不虚构新类型）。
 */
export function downloadFailureErrorType(
  e: unknown,
  resultRetentionMs: number | null = null,
): DownloadFailureErrorType {
  if (e instanceof DownloadError) {
    if (e.code === 'disk_full') return 'disk_full'
    if ((e.httpStatus === 404 || e.httpStatus === 410) && resultRetentionMs !== null) {
      return 'result_expired'
    }
  }
  return 'download_failed'
}

const IMAGE_DIRS: Record<AssetType, string> = {
  character: 'characters',
  scene: 'scenes',
  prop: 'props',
  shot: 'shots',
}

const EXT_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
}

/** 视频只收这两种容器；其它（mov/mkv…）明确拒绝，不硬套扩展名 */
const VIDEO_EXTS = new Set(['.mp4', '.webm'])

const VIDEO_DEST_DIR = 'media/videos/shots'

export interface DownloadImageInput {
  /** 本地任务 id（change_log 用） */
  jobId: number
  /** data URL 或 http(s) URL */
  urlOrDataUrl: string
  /** 服务商声明的 MIME；没有就从 data URL / 响应头 / 扩展名推 */
  mimeType?: string | null
  assetType: AssetType
  assetBizId: string
  /** 上次留下的 `.part` 相对路径；有则断点续传 */
  resumePartRelPath?: string | null
  /** 进度回调（≥1MB 一次；开始写之前也会报一次） */
  onProgress?: DownloadProgressHandler
}

/** 视频结果目前只挂在镜头上（asset_type 固定 'shot'） */
export interface DownloadVideoInput {
  jobId: number
  urlOrDataUrl: string
  mimeType?: string | null
  assetBizId: string
  resumePartRelPath?: string | null
  onProgress?: DownloadProgressHandler
}

/** 落盘结果（图片 / 视频同形；身份仍是 sha256） */
export interface DownloadedMedia {
  mediaFileBizId: string
  relPath: string
  fileName: string
  mime: string
  size: number
  sha256: string
}

/** @deprecated 用 DownloadedMedia；保留旧名字给既有调用方 */
export type DownloadedImage = DownloadedMedia
export type DownloadedVideo = DownloadedMedia

function normalizeMime(raw: string | null | undefined): string | null {
  if (!raw) return null
  const m = raw.split(';')[0]!.trim().toLowerCase()
  if (!m) return null
  if (m === 'image/jpg') return 'image/jpeg'
  return m
}

function extOfMime(mime: string): string | null {
  return EXT_BY_MIME[mime] ?? null
}

function mimeOfExt(ext: string): string | null {
  return MIME_BY_EXT[ext.toLowerCase()] ?? null
}

/** 从 db 反推工程根：worker 只拿到连接，下载又要落到工程目录。 */
export function rootOfDb(db: DatabaseSync): string | null {
  try {
    const rows = db.prepare(`PRAGMA database_list`).all() as { name?: string; file?: string }[]
    const main = rows.find((r) => r.name === 'main')
    if (!main?.file) return null
    return dirname(resolve(String(main.file)))
  } catch {
    return null
  }
}

/** 只允许 https；http 仅放行本机（本地测试服务） */
function checkUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new DownloadError('badUrl', mainI18n.t('mainJobs.download.invalidUrl', {
      url: raw.slice(0, 120),
    }))
  }
  if (url.protocol === 'https:') return url
  if (url.protocol === 'http:') {
    if (HTTP_LOCAL_HOSTS.has(url.hostname)) return url
    throw new DownloadError(
      'insecure',
      mainI18n.t('mainJobs.download.insecureProtocol', { hostname: url.hostname }),
    )
  }
  throw new DownloadError('badProtocol', mainI18n.t('mainJobs.download.unsupportedProtocol', {
    protocol: url.protocol,
  }))
}

function decodeDataUrl(raw: string, kind: 'image' | 'video'): { buf: Buffer; mime: string } {
  const m = /^data:([^;,]+)?(;[^,]*)?,([\s\S]*)$/i.exec(raw)
  if (!m) throw new DownloadError('badDataUrl', mainI18n.t('mainJobs.download.badDataUrl'))
  const mime = normalizeMime(m[1]) ?? (kind === 'video' ? 'video/mp4' : 'image/png')
  if (!mime.startsWith(`${kind}/`)) {
    throw new DownloadError(
      kind === 'video' ? 'notVideo' : 'notImage',
      kind === 'video'
        ? mainI18n.t('mainJobs.download.dataUrlNotVideo', { mime })
        : mainI18n.t('mainJobs.download.dataUrlNotImage', { mime }),
    )
  }
  const isBase64 = /;base64/i.test(m[2] ?? '')
  let buf: Buffer
  try {
    buf = isBase64
      ? Buffer.from(m[3]!, 'base64')
      : Buffer.from(decodeURIComponent(m[3]!), 'utf8')
  } catch (e) {
    throw new DownloadError('badBase64', mainI18n.t('mainJobs.download.dataUrlDecodeFailed', {
      message: (e as Error).message,
    }))
  }
  if (buf.byteLength === 0) throw new DownloadError('empty', mainI18n.t('mainJobs.download.emptyResult'))
  return { buf, mime }
}

interface DestPart {
  finalRelPath: string
  finalAbs: string
  partRelPath: string
  partAbs: string
  ext: string
  seq: number
  /** `.part` 里已有的字节数（续传起点） */
  existingBytes: number
}

function partOf(relPath: string): string {
  return `${relPath}.part`
}

/** 分配一个未被库 / 磁盘 / 遗留 `.part` 占用的目标名（E-32：ID 统一发号） */
function allocateDest(
  db: DatabaseSync,
  root: string,
  destRelDir: string,
  prefix: 'IMG_' | 'VID_',
  ext: string,
): { finalRelPath: string; finalAbs: string; partRelPath: string; partAbs: string; seq: number } {
  const token = prefix === 'IMG_' ? 'IMG' : 'VID'
  for (;;) {
    const fileBizId = allocateReadableId(db, token)
    const finalRelPath = `${destRelDir}/${fileBizId}${ext}`
    const finalAbs = abs(root, finalRelPath)
    const partRelPath = partOf(finalRelPath)
    const partAbs = abs(root, partRelPath)
    if (!relPathTaken(db, finalRelPath) && !existsSync(finalAbs) && !existsSync(partAbs)) {
      return {
        finalRelPath,
        finalAbs,
        partRelPath,
        partAbs,
        seq: Number(/^[A-Z]+_(\d{6})$/.exec(fileBizId)?.[1] ?? 0),
      }
    }
  }
}

/** 全新下载：分配目标 + 空 `.part` */
function planFresh(
  db: DatabaseSync,
  root: string,
  destRelDir: string,
  prefix: 'IMG_' | 'VID_',
  ext: string,
): DestPart {
  const d = allocateDest(db, root, destRelDir, prefix, ext)
  return { ...d, ext, existingBytes: 0 }
}

/**
 * 续传：沿用上次的 `.part`。找不到 / 名字损坏 → null（调用方走全新下载）。
 * 目标正式名已被占用（理论上只在并发下出现）→ 分配新名并把 `.part` 挪过去。
 */
function planResume(
  db: DatabaseSync,
  root: string,
  tempRelPath: string | null | undefined,
): DestPart | null {
  const rel = String(tempRelPath ?? '').replace(/\\/g, '/').trim()
  if (!rel || !rel.endsWith('.part')) return null
  const partAbs = abs(root, rel)
  let size = 0
  try {
    size = statSync(partAbs).size
  } catch {
    return null
  }
  if (size <= 0) {
    rmSync(partAbs, { force: true })
    return null
  }
  const finalRelPath = rel.slice(0, -'.part'.length)
  const ext = extname(finalRelPath).toLowerCase()
  if (!ext) return null
  let finalAbs = abs(root, finalRelPath)
  let partRelPath = rel

  if (relPathTaken(db, finalRelPath) || existsSync(finalAbs)) {
    const prefixMatch = /(IMG_|VID_)\d{6}/.exec(finalRelPath)
    const prefix = prefixMatch ? (prefixMatch[1] as 'IMG_' | 'VID_') : 'IMG_'
    const dir = finalRelPath.slice(0, finalRelPath.lastIndexOf('/'))
    const fixed = allocateDest(db, root, dir, prefix, ext)
    mkdirSync(dirname(fixed.partAbs), { recursive: true })
    renameSync(partAbs, fixed.partAbs)
    return { ...fixed, ext, existingBytes: size }
  }

  mkdirSync(dirname(partAbs), { recursive: true })
  return {
    finalRelPath,
    finalAbs,
    partRelPath,
    partAbs,
    ext,
    seq: Number(/\d{6}/.exec(finalRelPath)?.[0] ?? 0),
    existingBytes: size,
  }
}

interface RegisterInput {
  /** 工程根：判断已登记别名在不在盘上、必要时改登记位置 */
  root: string
  relPath: string
  mime: string
  size: number
  sha256: string
  filePrefix: 'IMG_' | 'VID_'
  assetType: AssetType
  assetBizId: string
  jobId: number
}

/** 登记 `doc_media_file`（只建文件，不建版本，R-026） */
function registerMediaFile(db: DatabaseSync, input: RegisterInput): DownloadedMedia {
  const fileName = input.relPath.slice(input.relPath.lastIndexOf('/') + 1)
  const seqMatch = /^(IMG_|VID_)(\d{6})/.exec(fileName)
  const fileBizId = `${input.filePrefix}${seqMatch ? seqMatch[2] : '000001'}`
  const now = Date.now()
  const mediaKind = input.mime.startsWith('video/') ? 'video' : 'image'

  // 身份 = sha256（迁移 48 起全库唯一）：同内容已登记就复用文件行。
  // 本次下载在磁盘上留下的新副本成为孤儿别名（不覆盖、不删除已登记文件）。
  const existing = db
    .prepare(
      `SELECT biz_id, rel_path, file_name, mime, size, sha256 FROM doc_media_file
        WHERE sha256 = ? AND lifecycle <> 'deleted'
        ORDER BY id LIMIT 1`,
    )
    .get(input.sha256) as
    | { biz_id?: string; rel_path?: string; file_name?: string; mime?: string; size?: number; sha256?: string }
    | undefined
  if (existing?.biz_id) {
    const existingRel = String(existing.rel_path ?? input.relPath)
    if (existsSync(abs(input.root, existingRel))) {
      return {
        mediaFileBizId: String(existing.biz_id),
        relPath: existingRel,
        fileName: String(existing.file_name ?? fileName),
        mime: String(existing.mime ?? input.mime),
        size: Number(existing.size ?? input.size),
        sha256: String(existing.sha256 ?? input.sha256),
      }
    }
    // 已登记别名的文件不在盘上（被删 / 被清理）：内容相同，就把别名改到这次真正落盘的路径。
    // rel_path 只是别名，身份不变；改登记位置写 change_log。
    withTransaction(db, { actor: 'system', note: '结果文件重新落盘' }, (tx) => {
      db.prepare(`UPDATE doc_media_file SET rel_path = ?, status = 'ok' WHERE biz_id = ?`)
        .run(input.relPath, String(existing.biz_id))
      tx.record({
        op: 'media-download-relink',
        entity: 'doc_media_file',
        before: { biz_id: String(existing.biz_id), rel_path: existingRel },
        after: {
          biz_id: String(existing.biz_id),
          rel_path: input.relPath,
          sha256: input.sha256,
          note: '同内容重新下载：旧别名文件不在盘上，改登记到新路径',
        },
      })
    })
    return {
      mediaFileBizId: String(existing.biz_id),
      relPath: input.relPath,
      fileName,
      mime: input.mime,
      size: input.size,
      sha256: input.sha256,
    }
  }

  withTransaction(db, { actor: 'system', note: '下载生成结果' }, (tx) => {
    db.prepare(
      `INSERT INTO doc_media_file(
         biz_id, rel_path, file_name, mime, size, sha256, source_type,
         lifecycle, status, created_at
       ) VALUES(?,?,?,?,?,?, 'generated', 'active', 'ok', ?)`,
    ).run(fileBizId, input.relPath, fileName, input.mime, input.size, input.sha256, now)

    tx.record({
      op: 'media-download',
      entity: 'doc_media_file',
      before: null,
      after: {
        biz_id: fileBizId,
        rel_path: input.relPath,
        sha256: input.sha256,
        mime: input.mime,
        media_kind: mediaKind,
        asset_type: input.assetType,
        asset_biz_id: input.assetBizId,
        job_id: input.jobId,
        // R-026：结果不自动成为候选；变成版本要等用户显式保存
        saved_as_version: null,
      },
      note: `任务 ${input.jobId} 下载结果（未保存为候选，R-026）`,
    })
  })

  return {
    mediaFileBizId: fileBizId,
    relPath: input.relPath,
    fileName,
    mime: input.mime,
    size: input.size,
    sha256: input.sha256,
  }
}

/** 流式把响应体写入 `.part`，返回总字节数与 sha256 */
async function writeBodyToPart(
  res: Response,
  dest: DestPart,
  opts: { maxBytes: number; label: string; onProgress?: DownloadProgressHandler; totalBytes: number | null },
): Promise<{ size: number; sha256: string }> {
  const hash = createHash('sha256')
  let bytes = 0

  // 续传：先把已有部分读进哈希，再从文件末尾追加
  if (dest.existingBytes > 0) {
    let existing = 0
    for await (const chunk of createReadStream(dest.partAbs)) {
      hash.update(chunk as Buffer)
      existing += (chunk as Buffer).byteLength
    }
    if (existing !== dest.existingBytes) {
      throw new DownloadError('resumeMismatch', mainI18n.t('mainJobs.download.resumeSizeChanged', {
        from: dest.existingBytes,
        to: existing,
      }))
    }
    bytes = existing
  }

  const fd = openSync(dest.partAbs, dest.existingBytes > 0 ? 'a' : 'w')
  let lastReported = bytes
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  try {
    opts.onProgress?.({
      bytesDownloaded: bytes,
      totalBytes: opts.totalBytes,
      tempRelPath: dest.partRelPath,
    })
    if (res.body) {
      reader = res.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue
        bytes += value.byteLength
        if (bytes > opts.maxBytes) {
          await reader.cancel().catch(() => undefined)
          throw new DownloadError('tooLarge', mainI18n.t('mainJobs.download.tooLarge', {
            label: opts.label,
            mb: opts.maxBytes / 1024 / 1024,
          }))
        }
        const chunk = Buffer.from(value)
        writeSync(fd, chunk)
        hash.update(chunk)
        if (bytes - lastReported >= DOWNLOAD_PROGRESS_STEP_BYTES) {
          lastReported = bytes
          opts.onProgress?.({
            bytesDownloaded: bytes,
            totalBytes: opts.totalBytes,
            tempRelPath: dest.partRelPath,
          })
        }
      }
    } else {
      const buf = Buffer.from(await res.arrayBuffer())
      bytes += buf.byteLength
      if (bytes > opts.maxBytes) {
        throw new DownloadError('tooLarge', mainI18n.t('mainJobs.download.tooLarge', {
          label: opts.label,
          mb: opts.maxBytes / 1024 / 1024,
        }))
      }
      writeSync(fd, buf)
      hash.update(buf)
    }
  } finally {
    try { reader?.releaseLock() } catch { /* ignore */ }
    closeSync(fd)
  }

  if (bytes === 0) throw new DownloadError('empty', mainI18n.t('mainJobs.download.emptyDownload'))
  return { size: bytes, sha256: hash.digest('hex') }
}

interface HttpMediaPolicy {
  kind: 'image' | 'video'
  maxBytes: number
  timeoutMs: number
  destRelDir: string
  filePrefix: 'IMG_' | 'VID_'
  assetType: AssetType
  assetBizId: string
  jobId: number
  mimeHint: string | null
  urlPath: string
  resumePartRelPath?: string | null
  onProgress?: DownloadProgressHandler
  /** 从响应头 MIME 推最终 MIME（已保证属于同一 kind） */
  resolveMime: (headerMime: string | null) => string
  /** 从 MIME + URL 推扩展名；'' = 明确不支持 */
  resolveExt: (mime: string) => string
}

function contentRangeTotal(res: Response, fallbackRemaining: number): number | null {
  const raw = String(res.headers.get('content-range') ?? '').trim()
  const m = /^bytes\s+\d+-\d+\/(\d+|\*)$/i.exec(raw)
  if (m && m[1] !== '*') {
    const total = Number(m[1])
    if (Number.isFinite(total)) return total
  }
  const declared = Number(res.headers.get('content-length') ?? 0)
  if (Number.isFinite(declared) && declared >= 0) {
    return declared + fallbackRemaining
  }
  return null
}

function contentLengthOf(res: Response): number | null {
  const declared = Number(res.headers.get('content-length') ?? NaN)
  return Number.isFinite(declared) && declared >= 0 ? declared : null
}

async function downloadHttpMedia(
  db: DatabaseSync,
  root: string,
  url: URL,
  policy: HttpMediaPolicy,
): Promise<DownloadedMedia> {
  const label = policy.kind === 'video'
    ? mainI18n.t('mainJobs.download.mediaVideo')
    : mainI18n.t('mainJobs.download.mediaImage')
  let dest = planResume(db, root, policy.resumePartRelPath)
  if (dest && policy.kind === 'video' && !VIDEO_EXTS.has(dest.ext)) dest = null

  const rawExt = extname(policy.urlPath).toLowerCase()
  const maxBytes = policy.maxBytes

  let res: Response
  let rangeFrom = dest?.existingBytes ?? 0
  for (let attempt = 0; ; attempt += 1) {
    const headers: Record<string, string> = {}
    if (rangeFrom > 0) headers.range = `bytes=${rangeFrom}-`
    try {
      res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        headers,
        signal: AbortSignal.timeout(policy.timeoutMs),
      })
    } catch (e) {
      const err = e as { name?: string; message?: string }
      const timeout = err?.name === 'TimeoutError' || err?.name === 'AbortError'
      throw new DownloadError(
        timeout ? 'timeout' : 'network',
        timeout
          ? mainI18n.t('mainJobs.download.timeout', { timeoutMs: policy.timeoutMs })
          : mainI18n.t('mainJobs.download.networkFailed', { message: err?.message ?? String(e) }),
      )
    }

    // 续传点越界（服务端文件变了）：丢弃 .part，从头再来一次
    if (res.status === 416 && rangeFrom > 0 && attempt === 0) {
      if (dest) rmSync(dest.partAbs, { force: true })
      dest = null
      rangeFrom = 0
      continue
    }
    break
  }

  if (!res.ok) {
    throw new DownloadError('http', mainI18n.t('mainJobs.download.httpFailed', {
      status: res.status,
    }), res.status)
  }

  const headerMime = normalizeMime(res.headers.get('content-type'))
  const mime = policy.resolveMime(headerMime)
  if (!mime.startsWith(`${policy.kind}/`)) {
    throw new DownloadError(
      policy.kind === 'video' ? 'notVideo' : 'notImage',
      policy.kind === 'video'
        ? mainI18n.t('mainJobs.download.notVideoDownloaded', {
          mime: headerMime ?? mainI18n.t('mainJobs.download.unknownMime'),
        })
        : mainI18n.t('mainJobs.download.notImageDownloaded', {
          mime: headerMime ?? mainI18n.t('mainJobs.download.unknownMime'),
        }),
    )
  }
  const ext = policy.resolveExt(mime)
  if (!ext) {
    throw new DownloadError(
      'notVideo',
      rawExt
        ? mainI18n.t('mainJobs.download.unsupportedVideoWithExt', { mime, ext: rawExt })
        : mainI18n.t('mainJobs.download.unsupportedVideo', { mime }),
    )
  }

  // 服务端忽略 Range（200）→ 从头写
  if (rangeFrom > 0 && res.status === 200) {
    if (dest) rmSync(dest.partAbs, { force: true })
    dest = null
    rangeFrom = 0
  }
  if (dest && rangeFrom === 0) {
    rmSync(dest.partAbs, { force: true })
    dest = null
  }

  if (dest && dest.ext !== ext) {
    // 扩展名变了：内容仍是同一次下载，把 .part 改名继续
    const base = dest.finalRelPath.slice(0, dest.finalRelPath.length - dest.ext.length)
    const finalRelPath = `${base}${ext}`
    if (relPathTaken(db, finalRelPath) || existsSync(abs(root, finalRelPath))) {
      rmSync(dest.partAbs, { force: true })
      dest = null
      rangeFrom = 0
    } else {
      const partRelPath = partOf(finalRelPath)
      const partAbs = abs(root, partRelPath)
      mkdirSync(dirname(partAbs), { recursive: true })
      renameSync(dest.partAbs, partAbs)
      dest = { ...dest, finalRelPath, finalAbs: abs(root, finalRelPath), partRelPath, partAbs, ext }
    }
  }

  if (!dest) {
    dest = planFresh(db, root, policy.destRelDir, policy.filePrefix, ext)
  }

  if (dest.existingBytes > maxBytes) {
    throw new DownloadError('tooLarge', mainI18n.t('mainJobs.download.tooLarge', {
      label,
      mb: maxBytes / 1024 / 1024,
    }))
  }

  const totalBytes = res.status === 206
    ? contentRangeTotal(res, dest.existingBytes)
    : contentLengthOf(res)
  if (totalBytes !== null && totalBytes > maxBytes) {
    throw new DownloadError('tooLarge', mainI18n.t('mainJobs.download.tooLarge', {
      label,
      mb: maxBytes / 1024 / 1024,
    }))
  }

  const finalAbs = dest.finalAbs
  mkdirSync(dirname(dest.partAbs), { recursive: true })
  let written: { size: number; sha256: string }
  try {
    written = await writeBodyToPart(res, dest, {
      maxBytes,
      label,
      onProgress: policy.onProgress,
      totalBytes,
    })
  } catch (e) {
    // 8.6：下载失败保留 .part 与进度，供下次续传；不删文件
    throw e
  }

  // 8.7：校验最终大小与哈希 —— 总长已知时必须完全一致
  if (totalBytes !== null && written.size !== totalBytes) {
    throw new DownloadError(
      'sizeMismatch',
      mainI18n.t('mainJobs.download.sizeMismatch', {
        label,
        size: written.size,
        total: totalBytes,
      }),
    )
  }

  let finalRelPath = dest.finalRelPath
  let finalPath = finalAbs
  if (relPathTaken(db, finalRelPath) || existsSync(finalPath)) {
    // 极端并发：正式名被抢走 → 重新分配，不覆盖
    const replaced = planFresh(db, root, policy.destRelDir, policy.filePrefix, ext)
    finalRelPath = replaced.finalRelPath
    finalPath = replaced.finalAbs
  }

  mkdirSync(dirname(finalPath), { recursive: true })
  try {
    renameSync(dest.partAbs, finalPath)
  } catch (e) {
    throw new DownloadError('rename', mainI18n.t('mainJobs.download.atomicMoveFailed', {
      message: (e as Error).message,
    }))
  }

  try {
    return registerMediaFile(db, {
      root,
      relPath: finalRelPath,
      mime,
      size: written.size,
      sha256: written.sha256,
      filePrefix: policy.filePrefix,
      assetType: policy.assetType,
      assetBizId: policy.assetBizId,
      jobId: policy.jobId,
    })
  } catch (e) {
    rmSync(finalPath, { force: true })
    throw e
  }
}

/**
 * 下载一张结果图并落盘（**不建版本**，R-026）。
 *
 * 成功返回文件信息；失败抛 `DownloadError`（code 给 worker 写 attempt）。
 * **不写 doc_job_result** —— 那是调用方（worker）的事。
 */
export async function downloadImageResult(
  db: DatabaseSync,
  root: string,
  input: DownloadImageInput,
): Promise<DownloadedMedia> {
  const raw = String(input.urlOrDataUrl ?? '').trim()
  if (!raw) throw new DownloadError('emptyUrl', mainI18n.t('mainJobs.download.emptyUrl'))

  const dir = IMAGE_DIRS[input.assetType]
  if (!dir) {
    throw new DownloadError('badAssetType', mainI18n.t('mainJobs.download.unknownAssetType', {
      assetType: input.assetType,
    }))
  }

  // 下载前先看目标盘：空间不足就不发请求、不写文件（总体设计 4.4）
  assertDownloadSpace(root)

  const hint = normalizeMime(input.mimeType) ?? ''
  if (hint && !hint.startsWith('image/')) {
    throw new DownloadError('notImage', mainI18n.t('mainJobs.download.notImageMime', { mime: hint }))
  }
  const destRelDir = `media/images/${dir}`

  if (/^data:/i.test(raw)) {
    // data URL 没有续传价值：清掉可能存在的旧 .part，重新解码落盘
    const old = planResume(db, root, input.resumePartRelPath)
    if (old) rmSync(old.partAbs, { force: true })
    const decoded = decodeDataUrl(raw, 'image')
    const mime = hint || decoded.mime
    const ext = extOfMime(mime)
      ?? mimeOfExt(extname(new URL(raw, 'https://x').pathname))
      ?? '.png'
    const dest = planFresh(db, root, destRelDir, 'IMG_', ext)
    if (!dest) {
      throw new DownloadError('badDest', mainI18n.t('mainJobs.download.allocateNameFailed'))
    }
    if (decoded.buf.byteLength > MAX_DOWNLOAD_BYTES) {
      throw new DownloadError('tooLarge', mainI18n.t('mainJobs.download.tooLarge', {
        label: mainI18n.t('mainJobs.download.mediaImage'),
        mb: MAX_DOWNLOAD_BYTES / 1024 / 1024,
      }))
    }
    mkdirSync(dirname(dest.partAbs), { recursive: true })
    writeFileSync(dest.partAbs, decoded.buf)
    const sha256 = sha256Buffer(decoded.buf)
    renameSync(dest.partAbs, dest.finalAbs)
    return registerMediaFile(db, {
      root,
      relPath: dest.finalRelPath,
      mime,
      size: decoded.buf.byteLength,
      sha256,
      filePrefix: 'IMG_',
      assetType: input.assetType,
      assetBizId: input.assetBizId,
      jobId: input.jobId,
    })
  }

  const url = checkUrl(raw)
  return downloadHttpMedia(db, root, url, {
    kind: 'image',
    maxBytes: MAX_DOWNLOAD_BYTES,
    timeoutMs: DOWNLOAD_TIMEOUT_MS,
    destRelDir,
    filePrefix: 'IMG_',
    assetType: input.assetType,
    assetBizId: input.assetBizId,
    jobId: input.jobId,
    mimeHint: hint || null,
    urlPath: url.pathname,
    resumePartRelPath: input.resumePartRelPath,
    onProgress: input.onProgress,
    resolveMime: (headerMime) => {
      if (headerMime?.startsWith('image/')) return headerMime
      if (hint) return hint
      return mimeOfExt(extname(url.pathname)) ?? 'image/png'
    },
    resolveExt: (mime) => extOfMime(mime) ?? mimeOfExt(extname(url.pathname)) ?? '.png',
  })
}

/**
 * 下载一段视频结果并落盘（8.7；**不建版本**，R-026）。
 *
 * 只收 mp4 / webm；上限 500MB、超时 10 分钟；同样走 `.part` + 原子 rename。
 * 保存成镜头视频候选由用户显式「保存到当前镜头」触发（`media.saveResult`）。
 */
export async function downloadVideoResult(
  db: DatabaseSync,
  root: string,
  input: DownloadVideoInput,
): Promise<DownloadedMedia> {
  const raw = String(input.urlOrDataUrl ?? '').trim()
  if (!raw) throw new DownloadError('emptyUrl', mainI18n.t('mainJobs.download.emptyUrl'))
  if (!input.assetBizId) {
    throw new DownloadError('badAsset', mainI18n.t('mainJobs.download.videoRequiresShot'))
  }

  // 下载前先看目标盘：空间不足就不发请求、不写文件（总体设计 4.4）
  assertDownloadSpace(root)

  const hint = normalizeMime(input.mimeType) ?? ''
  if (hint && !hint.startsWith('video/')) {
    throw new DownloadError('notVideo', mainI18n.t('mainJobs.download.notVideoMime', { mime: hint }))
  }

  if (/^data:/i.test(raw)) {
    const old = planResume(db, root, input.resumePartRelPath)
    if (old) rmSync(old.partAbs, { force: true })
    const decoded = decodeDataUrl(raw, 'video')
    const mime = hint || decoded.mime
    let ext = extOfMime(mime) ?? ''
    if (!VIDEO_EXTS.has(ext)) ext = ''
    if (!ext) {
      throw new DownloadError('notVideo', mainI18n.t('mainJobs.download.unsupportedVideo', { mime }))
    }
    const dest = planFresh(db, root, VIDEO_DEST_DIR, 'VID_', ext)
    if (!dest) {
      throw new DownloadError('badDest', mainI18n.t('mainJobs.download.allocateNameFailed'))
    }
    if (decoded.buf.byteLength > MAX_VIDEO_BYTES) {
      throw new DownloadError('tooLarge', mainI18n.t('mainJobs.download.tooLarge', {
        label: mainI18n.t('mainJobs.download.mediaVideo'),
        mb: MAX_VIDEO_BYTES / 1024 / 1024,
      }))
    }
    mkdirSync(dirname(dest.partAbs), { recursive: true })
    writeFileSync(dest.partAbs, decoded.buf)
    const sha256 = sha256Buffer(decoded.buf)
    renameSync(dest.partAbs, dest.finalAbs)
    return registerMediaFile(db, {
      root,
      relPath: dest.finalRelPath,
      mime: ext === '.webm' ? 'video/webm' : 'video/mp4',
      size: decoded.buf.byteLength,
      sha256,
      filePrefix: 'VID_',
      assetType: 'shot',
      assetBizId: input.assetBizId,
      jobId: input.jobId,
    })
  }

  const url = checkUrl(raw)
  return downloadHttpMedia(db, root, url, {
    kind: 'video',
    maxBytes: MAX_VIDEO_BYTES,
    timeoutMs: VIDEO_DOWNLOAD_TIMEOUT_MS,
    destRelDir: VIDEO_DEST_DIR,
    filePrefix: 'VID_',
    assetType: 'shot',
    assetBizId: input.assetBizId,
    jobId: input.jobId,
    mimeHint: hint || null,
    urlPath: url.pathname,
    resumePartRelPath: input.resumePartRelPath,
    onProgress: input.onProgress,
    resolveMime: (headerMime) => {
      if (headerMime?.startsWith('video/')) return headerMime
      if (hint) return hint
      const urlMime = mimeOfExt(extname(url.pathname))
      return urlMime ?? 'video/mp4'
    },
    resolveExt: (mime) => {
      let ext = extOfMime(mime) ?? ''
      if (!VIDEO_EXTS.has(ext)) ext = VIDEO_EXTS.has(extname(url.pathname).toLowerCase())
        ? extname(url.pathname).toLowerCase()
        : ''
      return ext
    },
  })
}
