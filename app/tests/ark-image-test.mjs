/**
 * 火山方舟 / 豆包 Seedream 参考图适配器自检。
 * 只发假 fetch，不联网；验证参考图被读成 data URL，并放进 image 字段。
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { OpenAIImageAdapter } from '../src/main/providers/openai-image.ts'

const ROOT = join(fileURLToPath(new URL('..', import.meta.url)), '.cache', 'ark-adapter-test')
rmSync(ROOT, { recursive: true, force: true })
mkdirSync(join(ROOT, 'media', 'refs'), { recursive: true })
// 1x1 PNG
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
writeFileSync(join(ROOT, 'media', 'refs', 'a.png'), png)

let pass = 0
let fail = 0
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? `　${detail}` : '')) }
  else { fail++; console.log('  ❌ ' + name + (detail ? `　${detail}` : '')) }
}

let captured
const fetchImpl = async (url, init) => {
  captured = { url: String(url), body: JSON.parse(String(init.body)) }
  return new Response(JSON.stringify({ data: [{ url: 'https://example.test/out.png' }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

const adapter = new OpenAIImageAdapter({
  config: {
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-seedream-5-0-pro-260628',
    imageSize: '2048x1152',
    authType: 'none',
    providerId: 'ark-test',
  },
  getApiKey: async () => null,
  fetchImpl,
  supportsReferenceImages: true,
  includeResponseFormat: false,
  supportedSizes: ['2048x1152'],
  providerId: 'ark-test',
})

try {
  const cap = adapter.getModelCapabilities()[0]
  ok(cap.imageToImage === true && cap.multiReference === true, '能力登记图生图 / 多参考图')
  ok(cap.maxReferenceImages === 10, '参考图上限 10', String(cap.maxReferenceImages))

  const ref = { relPath: 'media/refs/a.png', fileName: 'a.png', source: 'file' }
  const v = adapter.validateRequest({
    kind: 'image', providerId: 'ark-test', modelId: 'doubao-seedream-5-0-pro-260628',
    request: { prompt: '测试', size: '2048x1152', n: 1, referenceImages: [ref] },
    root: ROOT,
  })
  ok(v.ok, '带参考图的请求校验通过', v.ok ? '' : v.message)

  const result = await adapter.submitJob({
    kind: 'image', providerId: 'ark-test', modelId: 'doubao-seedream-5-0-pro-260628',
    request: { prompt: '测试', size: '2048x1152', n: 1, referenceImages: [ref] },
    root: ROOT,
  })
  ok(result.accepted === 'accepted' && result.immediate?.length === 1, '提交成功并拿到结果')
  ok(captured?.url.endsWith('/images/generations'), '走 images/generations 端点', captured?.url)
  ok(typeof captured?.body.image === 'string' && captured.body.image.startsWith('data:image/png;base64,'),
    '单张参考图放进 image 字段（data URL）')
  ok(captured?.body.response_format === undefined, '不发送 response_format')

  const two = [ref, { relPath: 'media/refs/a.png', fileName: 'a.png' }]
  await adapter.submitJob({
    kind: 'image', providerId: 'ark-test', modelId: 'doubao-seedream-5-0-pro-260628',
    request: { prompt: '测试', size: '2048x1152', n: 1, referenceImages: two },
    root: ROOT,
  })
  ok(Array.isArray(captured?.body.image) && captured.body.image.length === 2,
    '多张参考图放进 image 数组')

  const noRefs = adapter.validateRequest({
    kind: 'image', providerId: 'ark-test', modelId: 'doubao-seedream-5-0-pro-260628',
    request: { prompt: '测试', size: '2048x1152', n: 1 },
    root: ROOT,
  })
  ok(noRefs.ok, '无参考图仍可文生图')

  const noRoot = adapter.validateRequest({
    kind: 'image', providerId: 'ark-test', modelId: 'doubao-seedream-5-0-pro-260628',
    request: { prompt: '测试', size: '2048x1152', n: 1, referenceImages: [ref] },
  })
  ok(noRoot.ok, '校验阶段不读文件（提交时才读）')
} catch (e) {
  fail++
  console.log('  ❌ 脚本异常：' + (e?.message ?? e))
} finally {
  rmSync(ROOT, { recursive: true, force: true })
}

console.log(`\n通过 ${pass} / 失败 ${fail}`)
if (fail > 0) process.exitCode = 1
else console.log('✅ PASS —— 豆包 / 方舟参考图适配器')
