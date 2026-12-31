#!/usr/bin/env node
/**
 * ffmpeg 适配层自检 —— 纯本地，用真实 ffmpeg 跑。
 *
 *   node scripts/ffmpeg-smoke.mjs
 *
 * 产物写到 .tmp-ffmpeg/，跑完删掉。
 */

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  audioDriftMs,
  burnSubtitles,
  extractAudio,
  makeComparison,
  makeProxy,
  probe,
  resolveFfmpeg,
  run,
  transcode,
  MediaMissingError,
  MediaValueError,
} from '../src/main/adapters/ffmpeg.ts'
import { AdapterError } from '../src/main/adapters/types.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const TMP = join(APP, '.tmp-ffmpeg')

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)

const paths = resolveFfmpeg()
console.log('ffmpeg: ' + paths.ffmpeg)
console.log('ffprobe: ' + paths.ffprobe)

rmSync(TMP, { recursive: true, force: true })
mkdirSync(TMP, { recursive: true })

/** 造一个带（或不带）音轨的纯色片段 */
async function makeClip(name, color, dur, withAudio = false) {
  const out = join(TMP, name)
  const args = ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=540x960:d=${dur}:r=30`]
  if (withAudio) args.push('-f', 'lavfi', '-i', `sine=frequency=440:duration=${dur}`)
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p')
  if (withAudio) args.push('-c:a', 'aac', '-shortest')
  args.push(out)
  await run(paths.ffmpeg, args)
  return out
}

try {
  head('① 探规格')
  const c1 = await makeClip('c1.mp4', 'red', 2)
  const c2 = await makeClip('c2.mp4', 'green', 1.5)
  const c3 = await makeClip('c3.mp4', 'blue', 1, true)

  const p1 = await probe(c1)
  ok(p1.durationSec === 2, '时长 2s', String(p1.durationSec))
  ok(p1.video?.width === 540 && p1.video?.height === 960, '分辨率 540x960', `${p1.video?.width}x${p1.video?.height}`)
  ok(p1.video?.fps === 30, '帧率 30', String(p1.video?.fps))
  ok(p1.video?.codec === 'h264', '编码 h264', p1.video?.codec)
  ok(p1.hasAudio === false, '无音轨片段 hasAudio=false')

  const p3 = await probe(c3)
  ok(p3.hasAudio === true && p3.audio?.sampleRate > 0, '带音轨片段能探到音频', `${p3.audio?.codec} ${p3.audio?.sampleRate}Hz`)

  head('② 抽轨两个 profile')
  const alignOut = join(TMP, 'vo-align.wav')
  const ra = await extractAudio(c3, alignOut, 'align')
  const pa = await probe(alignOut)
  ok(pa.audio?.sampleRate === 16000, 'align → 16k', String(pa.audio?.sampleRate))
  ok(pa.audio?.channels === 1, 'align → 单声道')
  ok(Math.abs(pa.durationSec - p3.durationSec) < 0.05, 'align 时长基本不变', `${pa.durationSec} vs ${p3.durationSec}`)

  const delOut = join(TMP, 'vo-delivery.wav')
  await extractAudio(c3, delOut, 'delivery')
  const pd = await probe(delOut)
  ok(pd.audio?.sampleRate === 48000, 'delivery → 48k', String(pd.audio?.sampleRate))
  const drift = await audioDriftMs(c3, delOut, paths)
  ok(Math.abs(drift) <= 50, `loudnorm 时长漂移 ${drift}ms（≤50ms 才能直接复用时间码）`, String(drift))

  // 无音轨文件抽轨应被拒
  let noAudioErr = null
  try { await extractAudio(c1, join(TMP, 'x.wav'), 'align') } catch (e) { noAudioErr = e }
  ok(noAudioErr instanceof MediaValueError && noAudioErr.code === 'noAudio', '无音轨 → noAudio（不静默产出空文件）')

  head('③ 转码')
  const tOut = join(TMP, 't.mp4')
  await transcode(c1, tOut, { width: 1080, height: 1920, fps: 30, crf: 26 })
  const pt = await probe(tOut)
  ok(pt.video?.width === 1080 && pt.video?.height === 1920, '转到竖屏 1080x1920', `${pt.video?.width}x${pt.video?.height}`)
  ok(Math.abs(pt.durationSec - p1.durationSec) < 0.1, '转码时长保持', String(pt.durationSec))

  head('④ 代理合成（拼接 + 烧字幕）')
  const srtPath = join(TMP, 'ep01_sub_v001.srt')
  writeFileSync(srtPath, [
    '1', '00:00:00,000 --> 00:00:01,500', '第一句字幕', '',
    '2', '00:00:01,500 --> 00:00:04,000', '第二句字幕', '',
  ].join('\n'), 'utf8')

  const proxyPlain = join(TMP, 'proxy-plain.mp4')
  const rp = await makeProxy([c1, c2, c3], proxyPlain, { width: 540, height: 960, fps: 30 })
  ok(rp.count === 3, '拼接 3 段')
  const pp = await probe(proxyPlain)
  ok(Math.abs(pp.durationSec - 4.5) < 0.2, '总时长 ≈ 2+1.5+1 = 4.5s', String(pp.durationSec))
  ok(pp.video?.width === 540 && pp.video?.height === 960, '代理分辨率正确')

  const proxySub = join(TMP, 'proxy-sub.mp4')
  const rs = await makeProxy([c1, c2, c3], proxySub, { width: 540, height: 960, fps: 30, crf: 30, subtitlePath: srtPath })
  ok(rs.code === 0, '烧字幕成功（libass 可用）')
  const ps = await probe(proxySub)
  ok(Math.abs(ps.durationSec - 4.5) < 0.2, '烧字幕不改变时长', String(ps.durationSec))
  ok(ps.sizeBytes > 0, '烧字幕后文件非空', Math.round(ps.sizeBytes / 1024) + 'KB')

  // 单独烧字幕
  const burnOut = join(TMP, 'burn.mp4')
  await burnSubtitles(c1, srtPath, burnOut)
  ok((await probe(burnOut)).durationSec > 0, 'burnSubtitles 单独可用')

  head('⑤ 对比分屏')
  const cmp = join(TMP, 'compare.mp4')
  await makeComparison(c1, c2, cmp)
  const pc = await probe(cmp)
  ok(pc.video?.height === 960, '对比高度取较小值', String(pc.video?.height))
  ok(pc.video?.width === 1080, '两版并排 → 宽度翻倍 1080', String(pc.video?.width))

  head('⑥ 错误分类')
  let missing = null
  try { await probe(join(TMP, 'nope.mp4')) } catch (e) { missing = e }
  ok(missing instanceof MediaMissingError, '文件不存在 → MediaMissingError')
  ok(missing?.kind === 'needs_input', '坏输入归 needs_input（重试无意义）', missing?.kind)

  let badInput = null
  try { await probe(srtPath) } catch (e) { badInput = e }
  ok(badInput instanceof AdapterError, '非媒体文件被拒')
  ok(badInput?.kind === 'needs_input', '非媒体 → needs_input', badInput?.code)

  let noSeg = null
  try { await makeProxy([], join(TMP, 'none.mp4')) } catch (e) { noSeg = e }
  ok(noSeg?.code === 'noSegments', '空片段列表 → noSegments')

  let badSrt = null
  try { await makeProxy([c1], join(TMP, 'bad.mp4'), { subtitlePath: join(TMP, 'nope.srt') }) } catch (e) { badSrt = e }
  ok(badSrt?.code === 'inputMissing', '字幕不存在 → inputMissing')

  head('⑦ ffmpeg 定位')
  ok(existsSync(paths.ffmpeg), 'ffmpeg 可执行', paths.ffmpeg)
  ok(existsSync(paths.ffprobe), 'ffprobe 可执行', paths.ffprobe)
} finally {
  rmSync(TMP, { recursive: true, force: true })
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) { console.log('失败项：' + fails.join('、')); process.exit(1) }
console.log('✅ PASS —— ffmpeg 适配层可用（探规格 / 抽轨 / 转码 / 代理 / 对比）')
