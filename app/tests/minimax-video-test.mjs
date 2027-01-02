#!/usr/bin/env node
/**
 * MiniMax H3 视频适配器验收（不访问外网，全部使用 mock fetch）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/minimax-video-test.mjs
 *
 * ① 协议识别：MiniMax 走 minimax 视频协议
 * ② 文生视频请求：/v2/video_generation、content[]、duration / resolution / ratio / generate_audio
 * ③ 图生视频：首帧、尾帧、参考图 data URL 与 role；不发送 ratio
 * ④ 校验：模型 / 类型 / 提示词 / 时长 / 分辨率 / 参考图能力
 * ⑤ 查询：task 包装与平铺响应、失败错误、成片地址
 * ⑥ 取消：DELETE 与 action 映射
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CACHE = join(APP, '.cache')
const DATA = join(CACHE, `minimax-video-data-${Date.now()}`)
const PROJECT = join(CACHE, `minimax-video-project-${Date.now()}`)

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) {
    pass += 1
    console.log('  ✅ ' + name + (detail === undefined ? '' : '　' + detail))
  } else {
    fail += 1
    fails.push(name)
    console.log('  ❌ ' + name + (detail === undefined ? '' : '　' + detail))
  }
}
const head = (t) => console.log('\n' + t)

for (const dir of [DATA, PROJECT]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'minimax-video-test', version: '1.0.0-test', dataDir: DATA, documentsDir: DATA })
const { MiniMaxVideoAdapter } = await import('../src/main/providers/minimax-video.ts')
const { videoProviderKind } = await import('../src/main/providers/ark-video.ts')

function capability(overrides = {}) {
  return {
    providerId: 'p-mm',
    modelId: 'MiniMax-H3',
    kind: 'video',
    textToImage: false,
    imageToImage: false,
    textToVideo: true,
    imageToVideo: true,
    multiReference: true,
    firstLastFrame: true,
    localEdit: false,
    inpaint: false,
    aspectRatios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'],
    sizes: [],
    resolutions: ['768P', '2K'],
    durationsSec: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    candidateCount: 1,
    audio: true,
    costEstimate: false,
    ...overrides,
  }
}

const calls = []
let respond = async () => new Response(JSON.stringify({ task_id: 'mm-0' }), { status: 200 })
const adapter = new MiniMaxVideoAdapter({
  providerId: 'p-mm',
  baseUrl: 'https://api.minimax.cn/v1',
  getApiKey: async () => 'sk-test-key',
  capabilities: [capability()],
  timeoutMs: 5000,
  fetchImpl: async (url, init) => {
    calls.push({
      url: String(url),
      method: init?.method ?? 'GET',
      headers: init?.headers ?? {},
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    })
    return respond(String(url), init)
  },
})

try {
  head('① 协议识别')
  ok(videoProviderKind({ name: 'MiniMax', baseUrl: 'https://api.minimax.cn/v1' }) === 'minimax',
    'MiniMax 走 minimax 视频协议')
  ok(videoProviderKind({ name: '豆包 / 火山方舟', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' }) === 'doubao',
    '豆包仍走 doubao 视频协议')
  ok(videoProviderKind({ name: 'OpenAI 兼容', baseUrl: 'https://api.openai.com/v1' }) === null,
    '未接入视频协议的服务商返回 null')

  head('② 文生视频请求')
  respond = async () => new Response(JSON.stringify({ task_id: 'mm-t2v-1' }), { status: 200 })
  const t2v = await adapter.submitJob({
    kind: 'video',
    providerId: 'p-mm',
    modelId: 'MiniMax-H3',
    request: { prompt: '一只猫在月光下奔跑', duration: 5, aspectRatio: '16:9', resolution: '2K' },
  })
  ok(t2v.accepted === 'accepted' && t2v.providerJobId === 'mm-t2v-1',
    '提交成功返回 task_id', JSON.stringify(t2v))
  const send1 = calls.at(-1)
  ok(send1.url === 'https://api.minimax.cn/v2/video_generation' && send1.method === 'POST',
    '请求地址与方法正确', send1.url)
  ok(String(send1.headers.Authorization ?? send1.headers.authorization).includes('Bearer sk-test-key'),
    '携带 Bearer API Key')
  ok(send1.body?.model === 'MiniMax-H3'
    && send1.body?.content?.length === 1
    && send1.body.content[0].type === 'text'
    && send1.body.content[0].text === '一只猫在月光下奔跑',
  'content 包含文本提示词')
  ok(send1.body?.duration === 5 && send1.body?.resolution === '2K'
    && send1.body?.ratio === '16:9' && send1.body?.generate_audio === true,
  '文生视频参数完整', JSON.stringify(send1.body))

  head('③ 图生视频 / 首尾帧 / 参考图')
  writeFileSync(join(PROJECT, 'first.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))
  writeFileSync(join(PROJECT, 'last.jpg'), Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]))
  writeFileSync(join(PROJECT, 'ref.webp'), Buffer.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3]))
  respond = async () => new Response(JSON.stringify({ task_id: 'mm-i2v-1' }), { status: 200 })
  const i2v = await adapter.submitJob({
    kind: 'video',
    providerId: 'p-mm',
    modelId: 'MiniMax-H3',
    root: PROJECT,
    request: {
      prompt: '让画面里的人物回头',
      duration: 6,
      aspectRatio: '9:16',
      resolution: '768P',
      inputMedia: { relPath: 'first.png', kind: 'version', bizId: 'IMG_1' },
      lastFrameImage: { relPath: 'last.jpg', kind: 'version', bizId: 'IMG_2' },
      referenceImages: [{ relPath: 'ref.webp', kind: 'asset', bizId: 'CHR_1' }],
    },
  })
  ok(i2v.accepted === 'accepted' && i2v.providerJobId === 'mm-i2v-1', '图生视频提交成功')
  const send2 = calls.at(-1)
  const content2 = Array.isArray(send2.body?.content) ? send2.body.content : []
  ok(content2.some((c) => c.type === 'text' && c.text === '让画面里的人物回头'),
    '图生视频仍包含文本提示词')
  const first = content2.find((c) => c.role === 'first_frame')
  const last = content2.find((c) => c.role === 'last_frame')
  const ref = content2.find((c) => c.role === 'reference_image')
  ok(first?.image_url?.url.startsWith('data:image/png;base64,'), '首帧转为 data URL')
  ok(last?.image_url?.url.startsWith('data:image/jpeg;base64,'), '尾帧转为 data URL（jpg → jpeg）')
  ok(ref?.image_url?.url.startsWith('data:image/webp;base64,'), '参考图转为 data URL')
  ok(send2.body?.ratio === undefined, '图生视频不发送 ratio（由输入图片决定）')
  ok(send2.body?.duration === 6 && send2.body?.resolution === '768P', '图生视频保留时长与分辨率')

  head('④ 请求校验')
  const noPrompt = adapter.validateRequest({
    kind: 'video', providerId: 'p-mm', modelId: 'MiniMax-H3', request: { prompt: '   ' },
  })
  ok(noPrompt.ok === false && noPrompt.code === 'missingPrompt', '空提示词被拒绝')
  const badDuration = adapter.validateRequest({
    kind: 'video', providerId: 'p-mm', modelId: 'MiniMax-H3', request: { prompt: 'x', duration: 3 },
  })
  ok(badDuration.ok === false, '不支持的时长被拒绝')
  const autoDuration = adapter.validateRequest({
    kind: 'video', providerId: 'p-mm', modelId: 'MiniMax-H3', request: { prompt: 'x', duration: -1 },
  })
  ok(autoDuration.ok === false, '自动时长被拒绝')
  const badResolution = adapter.validateRequest({
    kind: 'video', providerId: 'p-mm', modelId: 'MiniMax-H3', request: { prompt: 'x', resolution: '4K' },
  })
  ok(badResolution.ok === false, '不支持的 4K 分辨率被拒绝')
  const wrongKind = adapter.validateRequest({
    kind: 'image', providerId: 'p-mm', modelId: 'MiniMax-H3', request: { prompt: 'x' },
  })
  ok(wrongKind.ok === false && wrongKind.code === 'unsupported', '图片任务不会进视频适配器')
  const noRefAdapter = new MiniMaxVideoAdapter({
    providerId: 'p-mm',
    baseUrl: 'https://api.minimax.cn/v1',
    getApiKey: async () => 'sk-test-key',
    capabilities: [capability({ multiReference: false })],
    fetchImpl: async () => new Response('{}', { status: 200 }),
  })
  const noRef = noRefAdapter.validateRequest({
    kind: 'video', providerId: 'p-mm', modelId: 'MiniMax-H3',
    root: PROJECT,
    request: { prompt: 'x', referenceImages: [{ relPath: 'ref.webp' }] },
  })
  ok(noRef.ok === false, '模型没有多参考能力时拒绝参考图')

  head('⑤ 查询与成片地址')
  respond = async () => new Response(JSON.stringify({
    task: { id: 'mm-1', status: 'running', content: {} },
  }), { status: 200 })
  const running = await adapter.queryJob('mm-1')
  ok(running.state === 'running', 'running 状态映射', running.state)
  respond = async () => new Response(JSON.stringify({
    task: {
      id: 'mm-1',
      status: 'succeeded',
      content: { url: 'https://cdn.example.com/mm-1.mp4' },
      resolution: '2K',
      duration: 5,
      usage: { total_seconds: 5 },
    },
  }), { status: 200 })
  const succeeded = await adapter.queryJob('mm-1')
  ok(succeeded.state === 'succeeded', 'succeeded 状态映射', succeeded.state)
  const fetched = await adapter.fetchResult('mm-1')
  ok(fetched.length === 1 && fetched[0].url === 'https://cdn.example.com/mm-1.mp4',
    '成功时返回 content.url 成片地址', JSON.stringify(fetched))
  ok(calls.at(-1).url === 'https://api.minimax.cn/v2/query/video_generation/mm-1',
    '查询地址正确', calls.at(-1).url)
  respond = async () => new Response(JSON.stringify({
    id: 'mm-1', status: 'succeeded', content: { url: 'https://cdn.example.com/flat.mp4' },
  }), { status: 200 })
  const flatFetched = await adapter.fetchResult('mm-1')
  ok(flatFetched[0].url === 'https://cdn.example.com/flat.mp4', '兼容平铺查询响应')
  respond = async () => new Response(JSON.stringify({
    task: { id: 'mm-1', status: 'failed', error: { code: '1026', message: 'sensitive content' } },
  }), { status: 200 })
  const failed = await adapter.queryJob('mm-1')
  ok(failed.state === 'failed' && /sensitive content/.test(failed.error?.message ?? ''),
    '失败状态与错误信息映射', failed.error?.message)
  respond = async () => new Response(JSON.stringify({
    task: { id: 'mm-1', status: 'cancelled' },
  }), { status: 200 })
  const cancelled = await adapter.queryJob('mm-1')
  ok(cancelled.state === 'failed' && Boolean(cancelled.error), '取消状态映射为失败并带原因')

  head('⑥ 取消')
  respond = async () => new Response(JSON.stringify({ action: 'cancelled' }), { status: 200 })
  const cancelOk = await adapter.cancelJob('mm-1')
  ok(cancelOk.cancelled === true && calls.at(-1).method === 'DELETE'
    && calls.at(-1).url === 'https://api.minimax.cn/v2/video_generation/mm-1',
  'DELETE 取消排队任务', JSON.stringify(cancelOk))
  respond = async () => new Response(JSON.stringify({ error: { message: 'running task' } }), { status: 400 })
  const cancelBad = await adapter.cancelJob('mm-1')
  ok(cancelBad.cancelled === false && /running task/.test(cancelBad.note ?? ''),
    '取消失败返回原因', cancelBad.note)
} finally {
  for (const dir of [DATA, PROJECT]) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— MiniMax H3 视频适配器（文生 / 图生 / 首尾帧 / 参考 / 查询 / 取消）')
