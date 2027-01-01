/**
 * ffmpeg 适配器 —— 纯本地，零外部依赖。
 *
 * 四件事：
 *   probe        探规格（时长/分辨率/帧率/有无音轨）
 *   extractAudio 抽轨：align（16k 用于对齐）/ delivery（48k + loudnorm 用于交付）
 *   transcode    转码到目标规格
 *   makeProxy    整集代理（拼接 + 可选烧字幕）
 *   makeComparison 两版对比分屏
 *
 * 失败的分类沿用适配层的三类：**坏输入是 needs_input，不是 retryable** ——
 * 重试同一个坏文件永远不会成功，只会白花时间。
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { AdapterError, type FailureKind } from './types.ts'
import mainI18n from '../i18n.ts'

export interface FfmpegPaths {
  ffmpeg: string
  ffprobe: string
}

// 打包后由 electron-builder 的 extraResources 放到 resources/ffmpeg
const resourcesPath = (process as { resourcesPath?: string }).resourcesPath
const CANDIDATE_DIRS = [
    ...(resourcesPath ? [join(resourcesPath, 'ffmpeg')] : []),
    // 源码开发期：prepare:ffmpeg 准备的 app/vendor/ffmpeg
    resolve(process.cwd(), 'vendor', 'ffmpeg'),
    // 仓库内自带的构建（开发期）
    resolve(process.cwd(), '..', 'tools', 'bin'),
    resolve(process.cwd(), 'tools', 'bin'),
  ]

  /** 找 ffmpeg：显式路径 → FFMPEG_PATH → 打包内置 / 仓库 tools/bin → PATH */
export function resolveFfmpeg(explicit?: string): FfmpegPaths {
  const envPath = process.env.FFMPEG_PATH
  const tryDir = (dir: string): FfmpegPaths | null => {
    const exe = join(dir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
    const probe = join(dir, process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe')
    if (existsSync(exe) && existsSync(probe)) return { ffmpeg: exe, ffprobe: probe }
    return null
  }

  if (explicit) {
    const p = isAbsolute(explicit) ? explicit : resolve(explicit)
    const found = tryDir(dirname(p))
    if (found) return found
    if (existsSync(p)) return { ffmpeg: p, ffprobe: p.replace(/ffmpeg(\.exe)?$/i, (m) => 'ffprobe' + (m.endsWith('.exe') ? '.exe' : '')) }
    throw new AdapterError({ message: mainI18n.t('mainAdapters.ffmpeg.explicitNotFound', { path: explicit }), kind: 'needs_input', code: 'ffmpegMissing' })
  }
  if (envPath && existsSync(envPath)) {
    const found = tryDir(dirname(envPath))
    if (found) return found
  }
  // 仓库自带：tools/bin 下可能有版本子目录
  for (const dir of CANDIDATE_DIRS) {
    const found = tryDir(dir)
    if (found) return found
    if (existsSync(dir)) {
      for (const sub of safeList(dir)) {
        const nested = tryDir(join(dir, sub, 'bin'))
        if (nested) return nested
      }
    }
  }
  // 交给 PATH
  return { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

export interface RunResult {
  code: number
  stdout: string
  stderr: string
  elapsedMs: number
}

function classify(exitCode: number, stderr: string, label: string): AdapterError {
  const tail = stderr.trim().split(/\r?\n/).slice(-6).join(' | ')
  return new AdapterError({
    message: mainI18n.t('mainAdapters.ffmpeg.runFailed', {
      label,
      exitCode,
      output: tail || mainI18n.t('mainAdapters.ffmpeg.noOutput'),
    }),
    kind: 'needs_input',
    code: 'ffmpegFailed',
    body: stderr.slice(0, 4000),
  })
}

/** 跑一条 ffmpeg/ffprobe 命令；失败按 needs_input 抛（坏输入重试无意义） */
export function run(bin: string, args: string[], opts: { cwd?: string; timeoutMs?: number } = {}): Promise<RunResult> {
  const started = Date.now()
  return new Promise((resolveP, rejectP) => {
    let child
    try {
      child = spawn(bin, args, { cwd: opts.cwd, windowsHide: true })
    } catch (e) {
      rejectP(new AdapterError({
        message: mainI18n.t('mainAdapters.ffmpeg.spawnFailed', { bin, message: (e as Error).message }),
        kind: 'fatal',
        code: 'spawnFailed',
      }))
      return
    }

    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (c: Buffer) => { stdout += c.toString('utf8') })
    child.stderr?.on('data', (c: Buffer) => { stderr += c.toString('utf8') })

    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
    }, opts.timeoutMs ?? 10 * 60 * 1000)

    child.on('error', (e) => {
      clearTimeout(timer)
      const kind: FailureKind = (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'fatal' : 'retryable'
      rejectP(new AdapterError({
        message: mainI18n.t('mainAdapters.ffmpeg.runError', { bin, message: e.message }),
        kind,
        code: (e as NodeJS.ErrnoException).code ?? 'spawnError',
      }))
    })

    child.on('close', (code) => {
      clearTimeout(timer)
      const elapsedMs = Date.now() - started
      if (code === 0) resolveP({ code: 0, stdout, stderr, elapsedMs })
      else rejectP(classify(code ?? -1, stderr, bin.split(/[\\/]/).pop() ?? bin))
    })
  })
}

// ---------- probe ----------

export interface MediaSummary {
  path: string
  durationSec: number
  sizeBytes: number
  video: { codec: string; width: number; height: number; fps: number } | null
  audio: { codec: string; sampleRate: number; channels: number } | null
  hasAudio: boolean
}

export class MediaMissingError extends AdapterError {}
export class MediaValueError extends AdapterError {}

export async function probe(file: string, paths: FfmpegPaths = resolveFfmpeg()): Promise<MediaSummary> {
  const abs = resolve(file)
  if (!existsSync(abs)) {
    throw new MediaMissingError({ message: mainI18n.t('mainAdapters.ffmpeg.fileMissing', { path: abs }), kind: 'needs_input', code: 'inputMissing' })
  }
  const st = statSync(abs)
  const { stdout } = await run(paths.ffprobe, [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', abs,
  ])
  let j: {
    format?: { duration?: string; size?: string }
    streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number; r_frame_rate?: string; sample_rate?: string; channels?: number }[]
  }
  try {
    j = JSON.parse(stdout)
  } catch {
    throw new MediaValueError({ message: mainI18n.t('mainAdapters.ffmpeg.probeNotJson'), kind: 'needs_input', code: 'badProbe', body: stdout.slice(0, 500) })
  }

  const v = (j.streams ?? []).find((s) => s.codec_type === 'video')
  const a = (j.streams ?? []).find((s) => s.codec_type === 'audio')
  const fpsOf = (expr?: string): number => {
    if (!expr) return 0
    const [n, d] = expr.split('/').map(Number)
    return d ? Math.round((n / d) * 1000) / 1000 : n || 0
  }

  const durationSec = Number(j.format?.duration ?? 0)
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new MediaValueError({ message: mainI18n.t('mainAdapters.ffmpeg.noDuration', { path: abs }), kind: 'needs_input', code: 'noDuration' })
  }

  return {
    path: abs,
    durationSec: Math.round(durationSec * 1000) / 1000,
    sizeBytes: Number(j.format?.size ?? st.size),
    video: v ? { codec: String(v.codec_name ?? ''), width: Number(v.width ?? 0), height: Number(v.height ?? 0), fps: fpsOf(v.r_frame_rate) } : null,
    audio: a ? { codec: String(a.codec_name ?? ''), sampleRate: Number(a.sample_rate ?? 0), channels: Number(a.channels ?? 0) } : null,
    hasAudio: Boolean(a),
  }
}

// ---------- 抽轨 ----------

export type AudioProfile = 'align' | 'delivery'

export interface ExtractAudioResult extends RunResult {
  durationSec: number
  hasAudio: boolean
  /** 与源文件相比的时长漂移（毫秒）—— 供对齐前判断能否直接复用时间码 */
  driftMs: number
}

/**
 * 抽轨。
 *   align     16k 单声道 PCM —— 只用于对齐，不参与交付
 *   delivery  48k 单声道 + loudnorm(-16 LUFS) —— 交付用，时长不变
 */
export async function extractAudio(
  input: string,
  output: string,
  profile: AudioProfile,
  paths: FfmpegPaths = resolveFfmpeg(),
): Promise<ExtractAudioResult> {
  const src = await probe(input, paths)
  if (!src.hasAudio) {
    throw new MediaValueError({ message: mainI18n.t('mainAdapters.ffmpeg.noAudio', { path: src.path }), kind: 'needs_input', code: 'noAudio' })
  }
  mkdirSync(dirname(resolve(output)), { recursive: true })

  const args = profile === 'align'
    ? ['-y', '-v', 'error', '-i', input, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', output]
    : ['-y', '-v', 'error', '-i', input, '-vn', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', output]

  const r = await run(paths.ffmpeg, args)
  const out = await probe(output, paths)

  // loudnorm 可能让时长轻微漂移；超过 50ms 就要提醒（会破坏字幕对时）
  const driftMs = Math.round((out.durationSec - src.durationSec) * 1000)
  return { ...r, durationSec: out.durationSec, hasAudio: out.hasAudio, driftMs }
}

/** 抽轨后的时长漂移（毫秒）—— 对齐前用它判断能不能直接复用时间码 */
export async function audioDriftMs(
  input: string,
  output: string,
  paths: FfmpegPaths = resolveFfmpeg(),
): Promise<number> {
  const a = await probe(input, paths)
  const b = await probe(output, paths)
  return Math.round((b.durationSec - a.durationSec) * 1000)
}

// ---------- 转码 ----------

export interface TranscodeOptions {
  width?: number
  height?: number
  fps?: number
  crf?: number
  preset?: string
  audioBitrate?: string
  /** 没有音轨时是否补一条静音（拼接需要一致的流） */
  silentAudio?: boolean
}

/** 字幕样式：整条值用单引号包住，**内部不能再有引号** —— 否则滤镜链解析断在逗号处 */
export const SUBTITLE_STYLE =
  'FontName=Microsoft YaHei,FontSize=24,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2,Shadow=0,MarginV=60'

/** 组字幕滤镜。文件名与样式都单引号包裹，避免 Windows 路径与空格被拆开。 */
export function subtitleFilter(fileName: string): string {
  const safe = fileName.replace(/'/g, "'\\''")
  return `subtitles='${safe}':force_style='${SUBTITLE_STYLE}'`
}

/** 目标规格的滤镜链：缩放 + 补边 + 帧率 */
function specFilters(opts: TranscodeOptions): string[] {
  const f: string[] = []
  if (opts.width && opts.height) f.push(`scale=${opts.width}:${opts.height}:force_original_aspect_ratio=decrease,pad=${opts.width}:${opts.height}:(ow-iw)/2:(oh-ih)/2`)
  if (opts.fps) f.push(`fps=${opts.fps}`)
  return f
}

export async function transcode(
  input: string,
  output: string,
  opts: TranscodeOptions = {},
  paths: FfmpegPaths = resolveFfmpeg(),
): Promise<RunResult> {
  await probe(input, paths)
  mkdirSync(dirname(resolve(output)), { recursive: true })

  const filters = specFilters(opts)
  const args = ['-y', '-v', 'error', '-i', input]
  if (filters.length) args.push('-vf', filters.join(','))
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', String(opts.crf ?? 20))
  if (opts.preset) args.push('-preset', opts.preset)
  args.push('-c:a', 'aac', '-b:a', opts.audioBitrate ?? '128k')
  args.push('-movflags', '+faststart', output)
  return run(paths.ffmpeg, args)
}

// ---------- 代理合成 ----------

export interface ProxyOptions extends TranscodeOptions {
  /** 硬字幕文件（.srt）；给了就烧进去 */
  subtitlePath?: string
}

/**
 * 整集代理：拼接 + 可选烧字幕。
 *
 * 用 concat 解复用器 + 重编码（不用 -c copy）：
 * 各镜头的编码参数未必一致，copy 会产出时间轴错乱的成品。
 */
export async function makeProxy(
  segments: readonly string[],
  output: string,
  opts: ProxyOptions = {},
  paths: FfmpegPaths = resolveFfmpeg(),
): Promise<RunResult & { durationSec: number; count: number }> {
  if (segments.length === 0) {
    throw new MediaValueError({ message: mainI18n.t('mainAdapters.ffmpeg.noSegments'), kind: 'needs_input', code: 'noSegments' })
  }
  for (const s of segments) await probe(s, paths)

  const outDir = dirname(resolve(output))
  mkdirSync(outDir, { recursive: true })

  // concat 列表：路径要转义单引号
  const listPath = join(outDir, `.concat-${Date.now()}.txt`)
  const listBody = segments
    .map((s) => `file '${resolve(s).replace(/'/g, "'\\''").replace(/\\/g, '/')}'`)
    .join('\n')
  writeFileSync(listPath, listBody + '\n', 'utf8')

  const filters = specFilters(opts)

  // 烧字幕要在片段所在目录执行，只传文件名 —— 避免 Windows 路径里的冒号被滤镜解析
  let cwd: string | undefined
  if (opts.subtitlePath) {
    const stAbs = resolve(opts.subtitlePath)
    if (!existsSync(stAbs)) {
      throw new MediaMissingError({ message: mainI18n.t('mainAdapters.ffmpeg.subtitleMissing', { path: stAbs }), kind: 'needs_input', code: 'inputMissing' })
    }
    cwd = dirname(stAbs)
    filters.push(subtitleFilter(stAbs.split(/[\\/]/).pop() as string))
  }

  const args = ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', listPath]
  if (filters.length) args.push('-vf', filters.join(','))
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', String(opts.crf ?? 28))
  args.push('-c:a', 'aac', '-b:a', '128k')
  args.push('-movflags', '+faststart', output)

  const r = await run(paths.ffmpeg, args, { cwd })
  const out = await probe(output, paths)
  return { ...r, durationSec: out.durationSec, count: segments.length }
}

/** 只烧字幕，不拼接 */
export async function burnSubtitles(
  input: string,
  subtitlePath: string,
  output: string,
  paths: FfmpegPaths = resolveFfmpeg(),
): Promise<RunResult> {
  const abs = resolve(subtitlePath)
  if (!existsSync(abs)) {
    throw new MediaMissingError({ message: mainI18n.t('mainAdapters.ffmpeg.subtitleMissing', { path: abs }), kind: 'needs_input', code: 'inputMissing' })
  }
  await probe(input, paths)
  mkdirSync(dirname(resolve(output)), { recursive: true })
  const name = abs.split(/[\\/]/).pop() as string
  return run(paths.ffmpeg, [
    '-y', '-v', 'error', '-i', input,
    '-vf', subtitleFilter(name),
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '23',
    '-c:a', 'aac', '-b:a', '128k', output,
  ], { cwd: dirname(abs) })
}

// ---------- 对比分屏 ----------

export interface ComparisonOptions {
  height?: number
}

/**
 * 两版并排 —— 验收台「两版对比」的实现。
 * 先各自缩到同一高度，再 hstack。
 */
export async function makeComparison(
  left: string,
  right: string,
  output: string,
  opts: ComparisonOptions = {},
  paths: FfmpegPaths = resolveFfmpeg(),
): Promise<RunResult> {
  const a = await probe(left, paths)
  const b = await probe(right, paths)
  if (!a.video || !b.video) {
    throw new MediaValueError({ message: mainI18n.t('mainAdapters.ffmpeg.comparisonNeedsVideo'), kind: 'needs_input', code: 'noVideo' })
  }
  mkdirSync(dirname(resolve(output)), { recursive: true })
  const h = opts.height ?? Math.min(a.video.height, b.video.height)

  return run(paths.ffmpeg, [
    '-y', '-v', 'error',
    '-i', left, '-i', right,
    '-filter_complex',
    `[0:v]scale=-2:${h}:force_original_aspect_ratio=decrease[a];` +
    `[1:v]scale=-2:${h}:force_original_aspect_ratio=decrease[b];` +
    `[a][b]hstack=inputs=2[v]`,
    '-map', '[v]',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '23',
    output,
  ])
}
