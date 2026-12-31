#!/usr/bin/env node
/**
 * 音色参考自检（功能设计 6.5 / 9.7）。
 *
 *   node .cache/voice-test.mjs
 *
 * 覆盖：
 *   1) 导入 wav → 记录与文件落盘、可查询
 *   2) 替换 → 旧文件保留、记录指向新文件
 *   3) remove → 记录消失、文件保留
 *   4) 非音频 → 拒绝
 *   5) 模型不支持时不进视频快照；支持时进快照
 *
 * 只操作本脚本的临时工程，结束删除工程与音频。
 * 不启动 Electron、不走 IPC；直接调应用层 API（与 scripts/api-smoke.mjs 同路）。
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  appApi,
  closeAllSessions,
  sessionDb,
} from '../src/main/api/index.ts'
import { MockAdapter } from '../src/main/providers/mock.ts'
import { registerProvider, unregisterProvider } from '../src/main/providers/registry.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = join(HERE, '..', 'app')
const ROOT = join(APP, '.tmp-voice')
const SRC = join(ROOT, '_test-src')

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) {
    pass += 1
    console.log(`  ✅ ${name}${detail ? `　${detail}` : ''}`)
  } else {
    fail += 1
    fails.push(name)
    console.log(`  ❌ ${name}${detail ? `　${detail}` : ''}`)
  }
}
const head = (t) => console.log(`\n${t}`)

/** 最小可播放外观的 wav（测试只复制/登记，不解码；seed 改变内容） */
function wavBuffer(seed) {
  const sr = 8000
  const samples = 800
  const buf = Buffer.alloc(44 + samples * 2)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + samples * 2, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sr, 24)
  buf.writeUInt32LE(sr * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(samples * 2, 40)
  for (let i = 0; i < samples; i += 1) {
    const v = Math.round(Math.sin((2 * Math.PI * (220 + seed * 110) * i) / sr) * 1200)
    buf.writeInt16LE(v, 44 + i * 2)
  }
  return buf
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

/** 只做快照验证用的 stub：能力登记 acceptsVoiceReference 可开可关，提交仍走 MockAdapter */
class StubVideoAdapter extends MockAdapter {
  constructor(providerId, modelId, acceptsVoiceReference) {
    super()
    this.providerId = providerId
    this.modelId = modelId
    this.acceptsVoiceReference = acceptsVoiceReference
    this.setLatency(0)
  }

  getProviderInfo() {
    return {
      providerId: this.providerId,
      name: `Stub ${this.providerId}`,
      protocol: 'mock',
      taskCapability: {
        asyncJob: true,
        query: true,
        cancel: true,
        idempotencyKey: false,
        queryByRequestId: false,
        resultRetentionMs: 86400000,
        costQuery: false,
      },
    }
  }

  getModelCapabilities() {
    const base = super.getModelCapabilities().find((c) => c.kind === 'video')
    return [{
      ...base,
      providerId: this.providerId,
      modelId: this.modelId,
      acceptsVoiceReference: this.acceptsVoiceReference,
    }]
  }

  validateRequest(req) {
    if (req.providerId !== this.providerId) {
      return { ok: false, code: 'unsupported', message: 'stub provider 不一致' }
    }
    return { ok: true }
  }
}

const api = appApi
let cleanupDone = false
async function cleanup() {
  if (cleanupDone) return
  cleanupDone = true
  closeAllSessions()
  try { unregisterProvider('mock-voice') } catch { /* ignore */ }
  try { unregisterProvider('mock-novoice') } catch { /* ignore */ }
  try { rmSync(ROOT, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
}

try {
  rmSync(ROOT, { recursive: true, force: true })

  head('准备：工程 / 角色 / 镜头 / 已采用首帧')
  await api.project.create({ root: ROOT, name: '音色参考自检' })
  mkdirSync(SRC, { recursive: true })
  const char = await api.asset.create({ root: ROOT, assetType: 'character', name: '阿明' })
  const ep = await api.workbench.createEpisode({ root: ROOT, title: '音色测试' })
  const scene = await api.workbench.createScene({
    root: ROOT,
    episodeBizId: ep.episodeBizId,
    name: '门口',
  })
  const shot = await api.workbench.createShot({
    root: ROOT,
    episodeBizId: ep.episodeBizId,
    sceneOccurrenceBizId: scene.sceneOccurrenceBizId,
    duration: 3,
  })
  await api.workbench.addRef({
    root: ROOT,
    shotBizId: shot.shotBizId,
    kind: 'character',
    assetBizId: char.bizId,
  })
  writeFileSync(join(SRC, 'frame.png'), PNG)
  await api.asset.importImages({
    root: ROOT,
    assetType: 'shot',
    assetBizId: shot.shotBizId,
    files: [join(SRC, 'frame.png')],
  })
  const shotDetail = await api.asset.detail({
    root: ROOT,
    assetType: 'shot',
    assetBizId: shot.shotBizId,
  })
  const imageVersion = shotDetail.versions[0]
  ok(Boolean(imageVersion), '镜头有首帧图片版本', imageVersion?.bizId ?? '')
  await api.asset.adopt({ root: ROOT, versionBizId: imageVersion.bizId })

  // ---------- 1) 导入 wav ----------
  head('① 导入 wav → 记录与文件落盘、可查询')
  const wav1 = join(SRC, 'voice.wav')
  writeFileSync(wav1, wavBuffer(1))
  const imported = await api.voice.import({
    root: ROOT,
    characterBizId: char.bizId,
    file: wav1,
  })
  ok(Boolean(imported?.file?.bizId), '返回媒体文件 ID', imported?.file?.bizId ?? '')
  ok(imported?.file?.relPath === 'media/audio/voice.wav', '复制到 media/audio/voice.wav', imported?.file?.relPath ?? '')
  ok(existsSync(join(ROOT, 'media', 'audio', 'voice.wav')), '音频文件真的落盘')
  ok(existsSync(wav1), '原文件不移动')
  ok(imported?.originalName === 'voice.wav', 'originalName 保留原名', imported?.originalName ?? '')
  ok(imported?.duration === null, 'duration 读不到时为 null（不伪造）', String(imported?.duration))

  const db = sessionDb(ROOT)
  const row1 = db.prepare(
    `SELECT r.biz_id, r.character_biz_id, r.media_file_biz_id, f.source_type, f.rel_path
     FROM doc_voice_reference r JOIN doc_media_file f ON f.biz_id = r.media_file_biz_id
     WHERE r.character_biz_id = ?`,
  ).get(char.bizId)
  ok(Boolean(row1), '库里有音色参考记录', row1?.biz_id ?? '')
  ok(row1?.source_type === 'imported', 'media_file.source_type=imported', String(row1?.source_type))
  const queried = await api.voice.get({ root: ROOT, characterBizId: char.bizId })
  ok(queried?.file?.bizId === imported.file.bizId, 'voice.get 可查询', queried?.file?.relPath ?? '')

  // ---------- 2) 替换 ----------
  head('② 替换 → 旧文件保留、记录指向新文件')
  const wav2 = join(SRC, 'voice.wav')
  writeFileSync(wav2, wavBuffer(2))
  const replaced = await api.voice.import({
    root: ROOT,
    characterBizId: char.bizId,
    file: wav2,
  })
  ok(replaced.file.bizId !== imported.file.bizId, '记录指向新的媒体文件', `${imported.file.bizId} → ${replaced.file.bizId}`)
  ok(replaced.file.relPath !== imported.file.relPath, '同名不覆盖：新文件用不同路径', replaced.file.relPath)
  ok(existsSync(join(ROOT, 'media', 'audio', 'voice.wav')), '旧文件仍在')
  ok(existsSync(join(ROOT, replaced.file.relPath)), '新文件已落盘')
  const refCount = db.prepare(`SELECT COUNT(*) AS n FROM doc_voice_reference WHERE character_biz_id = ?`).get(char.bizId)
  ok(Number(refCount.n) === 1, '同一角色仍只有一条记录', String(refCount.n))
  const oldFileCount = db.prepare(
    `SELECT COUNT(*) AS n FROM doc_media_file WHERE biz_id = ?`,
  ).get(imported.file.bizId)
  ok(Number(oldFileCount.n) === 1, '旧的 media_file 记录保留')

  // ---------- 3) remove ----------
  head('③ remove → 记录消失、文件保留')
  const removed = await api.voice.remove({ root: ROOT, characterBizId: char.bizId })
  ok(removed.removed === true, 'remove 返回 removed=true')
  const afterRemove = await api.voice.get({ root: ROOT, characterBizId: char.bizId })
  ok(afterRemove === null, 'voice.get 变成 null')
  const refCount2 = db.prepare(`SELECT COUNT(*) AS n FROM doc_voice_reference WHERE character_biz_id = ?`).get(char.bizId)
  ok(Number(refCount2.n) === 0, '记录已删除', String(refCount2.n))
  ok(existsSync(join(ROOT, 'media', 'audio', 'voice.wav')), '文件没删')
  ok(existsSync(join(ROOT, replaced.file.relPath)), '新文件也没删')

  // ---------- 4) 非音频拒绝 ----------
  head('④ 非音频 → 拒绝')
  const png = join(SRC, 'not-audio.png')
  writeFileSync(png, PNG)
  let rejected = null
  try {
    await api.voice.import({ root: ROOT, characterBizId: char.bizId, file: png })
  } catch (e) {
    rejected = e
  }
  ok(rejected?.code === 'unsupportedAudio', 'reject 非音频（unsupportedAudio）', rejected?.code ?? '没有抛错')
  const refCount3 = db.prepare(`SELECT COUNT(*) AS n FROM doc_voice_reference WHERE character_biz_id = ?`).get(char.bizId)
  ok(Number(refCount3.n) === 0, '拒绝后没有留下记录')

  // ---------- 5) 视频快照 ----------
  head('⑤ 模型不支持 → 不进快照；支持 → 进快照')
  registerProvider(new StubVideoAdapter('mock-voice', 'mock-video-voice', true))
  registerProvider(new StubVideoAdapter('mock-novoice', 'mock-video-novoice', false))

  const voiceAgain = await api.voice.import({
    root: ROOT,
    characterBizId: char.bizId,
    file: wav2,
  })

  const genVoice = await api.videoGen.generate({
    root: ROOT,
    context: { shotBizId: shot.shotBizId, mediaVersionBizId: imageVersion.bizId },
    prompt: '音色快照测试（支持）',
    model: { providerId: 'mock-voice', modelId: 'mock-video-voice' },
    duration: 3,
    aspectRatio: '16:9',
  })
  const jobVoice = db.prepare(
    `SELECT request_json FROM doc_job WHERE biz_id = ?`,
  ).get(genVoice.jobBizId)
  const requestVoice = JSON.parse(String(jobVoice.request_json ?? '{}'))
  const snapVoice = requestVoice.snapshot ?? {}
  ok(
    snapVoice.voiceReference?.characterBizId === char.bizId,
    '支持时快照带 characterBizId',
    JSON.stringify(snapVoice.voiceReference ?? null),
  )
  ok(
    snapVoice.voiceReference?.mediaFileBizId === voiceAgain.file.bizId,
    '支持时快照带 mediaFileBizId',
    String(snapVoice.voiceReference?.mediaFileBizId ?? ''),
  )

  const genNo = await api.videoGen.generate({
    root: ROOT,
    context: { shotBizId: shot.shotBizId, mediaVersionBizId: imageVersion.bizId },
    prompt: '音色快照测试（不支持）',
    model: { providerId: 'mock-novoice', modelId: 'mock-video-novoice' },
    duration: 3,
    aspectRatio: '16:9',
  })
  const jobNo = db.prepare(
    `SELECT request_json FROM doc_job WHERE biz_id = ?`,
  ).get(genNo.jobBizId)
  const requestNo = JSON.parse(String(jobNo.request_json ?? '{}'))
  const snapNo = requestNo.snapshot ?? {}
  ok(
    !Object.prototype.hasOwnProperty.call(snapNo, 'voiceReference'),
    '不支持时快照没有 voiceReference',
    JSON.stringify(snapNo.voiceReference ?? null),
  )

  head('⑥ 媒体读取：音色参考试听通道')
  const audio = await api.media.audio({ root: ROOT, relPath: voiceAgain.file.relPath })
  ok(audio.dataUrl.startsWith('data:audio/wav;base64,'), '音频返回 data URL', audio.dataUrl.slice(0, 24))
  ok(audio.bytes > 44, '字节数来自真实文件', String(audio.bytes))
} catch (e) {
  fail += 1
  fails.push('未捕获异常')
  console.error('\n未捕获异常：', e?.stack ?? e)
} finally {
  await cleanup()
  console.log('')
  console.log(`通过 ${pass} / 失败 ${fail}`)
  if (fail) {
    console.log(`失败项：${fails.join('、')}`)
    process.exitCode = 1
  } else {
    console.log('✅ PASS —— 音色参考导入 / 替换 / 移除 / 拒绝 / 视频快照全部符合 6.5')
  }
  // ensureJobLoop 可能起了定时器：测试进程显式退出
  process.exit(fail ? 1 : 0)
}
