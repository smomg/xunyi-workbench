#!/usr/bin/env node
/**
 * Vylai 图片队列适配器自检（`main/providers/vylai-queue.ts`）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/vylai-adapter-test.mjs
 *
 * **全程注入 fake fetch**：不联网、不用真实 API Key、不启动 Electron。
 *
 * 覆盖：
 *   ① 能力登记（t2i / i2i / 默认能力 / 任务能力）
 *   ② 文生图请求：URL、X-Auth-Token、template_key、extra_data.text、config_values、priority
 *   ③ 创建响应解析 prompt_id（raw 保存 task_id / prompt_id）
 *   ④ 查询 pending → running → completed；fetchResult 返回 result_oss_url
 *   ⑤ failed 用 display_error_message；canceled 映射 failed
 *   ⑥ 图生图：presign → PUT → create image_path；http(s) 参考图直接用
 *   ⑦ 401 → auth 错误；缺 Key → missing_api_key
 *   ⑧ validateRequest 拒绝：inpaint / t2i 带参考图 / i2i 没参考图 / n≠1 / 非法分辨率画幅
 *   ⑨ listModels 解析 models[].templates[]（只留 kind=image）
 *   ⑩ testConnection：JSON + code=200；401 认证失败；非 JSON / code≠200 失败
 */

import {
  VylaiQueueAdapter,
  VYLAI_ASPECT_RATIOS,
  VYLAI_I2I_TEMPLATE,
  VYLAI_RESOLUTIONS,
  VYLAI_T2I_TEMPLATE,
} from '../src/main/providers/vylai-queue.ts'
import { normalizeProviderType } from '../src/main/providers/config.ts'
import { createAdapterForProvider } from '../src/main/providers/configured.ts'
import { ProviderError } from '../src/main/providers/types.ts'

let pass = 0
const fails = []
function ok(cond, name, detail = '') {
  if (cond) {
    pass += 1
    console.log(`  ✅ ${name}${detail ? '　' + detail : ''}`)
  } else {
    fails.push(name)
    console.log(`  ❌ ${name}${detail ? '　' + detail : ''}`)
  }
}
function head(t) {
  console.log(`\n${t}`)
}
async function expectError(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

const BASE = 'https://queueapi.vylai.com'
const KEY = 'vylai-fake-key'

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/**
 * 记录每次 fetch：url / method / headers（小写）/ body / json。
 * handler 返回 Response；可用 calls 判断顺序。
 */
function makeFetch(handler) {
  const calls = []
  const fetchImpl = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input)
    const method = String(init.method ?? 'GET').toUpperCase()
    const headers = {}
    for (const [k, v] of Object.entries(init.headers ?? {})) headers[k.toLowerCase()] = String(v)
    const body = init.body
    let json = null
    if (typeof body === 'string') {
      try { json = JSON.parse(body) } catch { json = null }
    }
    const call = { url, method, headers, body, json, index: calls.length }
    calls.push(call)
    const res = await handler(call, calls)
    return res
  }
  return { fetchImpl, calls }
}

function adapterOf(options = {}) {
  return new VylaiQueueAdapter({
    providerId: 'vylai-test',
    baseUrl: BASE,
    models: [VYLAI_T2I_TEMPLATE, VYLAI_I2I_TEMPLATE],
    getApiKey: async () => KEY,
    ...options,
  })
}

function jobRequest(overrides = {}) {
  return {
    kind: 'image',
    providerId: 'vylai-test',
    modelId: VYLAI_T2I_TEMPLATE,
    request: { prompt: '一只橘猫坐在窗台' },
    ...overrides,
  }
}

const PNG_DATA_URL = `data:image/png;base64,${
  Buffer.from('vylai-fake-reference-bytes').toString('base64')
}`

try {
  // ---------------------------------------------------------------- ① 能力
  head('① 能力登记与任务能力')
  {
    const a = adapterOf()
    const info = a.getProviderInfo()
    ok(info.protocol === 'vylai-queue', 'protocol = vylai-queue', info.protocol)
    ok(info.taskCapability.asyncJob === true && info.taskCapability.query === true,
      'asyncJob / query = true')
    ok(info.taskCapability.cancel === false && info.taskCapability.idempotencyKey === false,
      'cancel / idempotency = false')

    const caps = a.getModelCapabilities()
    const t2i = caps.find((c) => c.modelId === VYLAI_T2I_TEMPLATE)
    const i2i = caps.find((c) => c.modelId === VYLAI_I2I_TEMPLATE)
    ok(caps.length === 2, '每个传入模型一条能力', String(caps.length))
    ok(t2i?.kind === 'image' && t2i.textToImage === true && t2i.imageToImage === false,
      't2i：文生图、不支持图生图')
    ok(i2i?.textToImage === true && i2i.imageToImage === true && i2i.multiReference === true,
      'i2i：文生图 + 图生图 + 多参考图')
    ok(caps.every((c) => c.inpaint === false && c.localEdit === false), '都声明不支持 inpaint / 局部编辑')
    ok(caps.every((c) => c.candidateCount === 1), 'candidateCount = 1')
    ok(caps.every((c) => Array.isArray(c.sizes) && c.sizes.length === 0), 'sizes = []')
    ok(caps.every((c) => JSON.stringify(c.resolutions) === JSON.stringify([...VYLAI_RESOLUTIONS])),
      'resolutions = 1k / 2k / 4k', caps[0]?.resolutions.join('/'))
    ok(caps.every((c) => JSON.stringify(c.aspectRatios) === JSON.stringify([...VYLAI_ASPECT_RATIOS])),
      '画幅清单与协议一致（10 种）', String(caps[0]?.aspectRatios.length))

    const noModels = adapterOf({ models: [] })
    const only = noModels.getModelCapabilities()
    ok(only.length === 1 && only[0].modelId === VYLAI_T2I_TEMPLATE,
      '没有模型时给 gpt-image2-t2i 一条默认能力')
  }

  // ------------------------------------------------------- ② 文生图请求体
  head('② 文生图：请求地址 / 认证头 / 请求体')
  {
    const fake = makeFetch((call) => {
      ok(call.url === `${BASE}/openapi/tasks/create`, 'POST /openapi/tasks/create', call.url)
      ok(call.method === 'POST', '方法 = POST', call.method)
      ok(call.headers['x-auth-token'] === KEY, 'X-Auth-Token 头', call.headers['x-auth-token'])
      ok(!call.headers.authorization, '没有 Authorization Bearer')
      ok(call.json?.template_key === VYLAI_T2I_TEMPLATE, 'template_key = gpt-image2-t2i',
        String(call.json?.template_key))
      ok(call.json?.extra_data?.text === '一只橘猫坐在窗台', 'extra_data.text = prompt',
        String(call.json?.extra_data?.text))
      ok(JSON.stringify(call.json?.config_values) === JSON.stringify({ resolution: '2k', aspect: '16:9' }),
        'config_values = { resolution, aspect }', JSON.stringify(call.json?.config_values))
      ok(call.json?.priority === 0, 'priority = 0', String(call.json?.priority))
      ok(call.json?.image_path === undefined, '文生图不带 image_path')
      return jsonResponse(200, {
        code: 200,
        data: { task_id: 'task-001', prompt_id: 'prompt-001' },
      })
    })
    const a = adapterOf({ fetchImpl: fake.fetchImpl })
    const submit = await a.submitJob(jobRequest({
      request: { prompt: '一只橘猫坐在窗台', aspectRatio: '16:9', resolution: '2k' },
    }))
    ok(submit.accepted === 'accepted', '提交受理', submit.accepted)
    ok(submit.providerJobId === 'prompt-001', 'providerJobId = prompt_id', String(submit.providerJobId))
    ok(submit.raw?.task_id === 'task-001' && submit.raw?.prompt_id === 'prompt-001',
      'raw 保存 task_id / prompt_id', JSON.stringify(submit.raw))
    ok(fake.calls.length === 1, '文生图只发一次请求（无 presign）', String(fake.calls.length))
  }

  // ------------------------------------------------------------- ③ 状态查询
  head('③ 查询 pending → running → completed，fetchResult 取 URL')
  {
    const statuses = ['pending', 'running', 'completed', 'completed']
    let queryIndex = 0
    const fake = makeFetch((call) => {
      ok(call.url === `${BASE}/openapi/results/prompt-001`, '查询 URL 带 prompt_id', call.url)
      ok(call.method === 'GET', '查询方法 = GET')
      ok(call.headers['x-auth-token'] === KEY, '查询也带 X-Auth-Token')
      const status = statuses[Math.min(queryIndex, statuses.length - 1)]
      queryIndex += 1
      return jsonResponse(200, {
        code: 200,
        data: {
          status,
          ...(status === 'completed'
            ? { task_id: 'task-001', result_oss_url: 'https://oss.example.com/out-001.png' }
            : {}),
        },
      })
    })
    const a = adapterOf({ fetchImpl: fake.fetchImpl })
    const q1 = await a.queryJob('prompt-001')
    ok(q1.state === 'pending', 'pending → pending', q1.state)
    const q2 = await a.queryJob('prompt-001')
    ok(q2.state === 'running', 'running → running', q2.state)
    const q3 = await a.queryJob('prompt-001')
    ok(q3.state === 'succeeded', 'completed → succeeded', q3.state)

    const fetched = await a.fetchResult('prompt-001')
    ok(fetched.length === 1 && fetched[0].mediaType === 'image', 'fetchResult 返回 1 条图片结果')
    ok(fetched[0].url === 'https://oss.example.com/out-001.png', '结果地址 = data.result_oss_url',
      fetched[0].url)
    ok(fetched[0].meta?.prompt_id === 'prompt-001', 'meta 记住 prompt_id')

    const prep = makeFetch(() => jsonResponse(200, { code: 200, data: { status: 'preparing' } }))
    const q4 = await adapterOf({ fetchImpl: prep.fetchImpl }).queryJob('prompt-002')
    ok(q4.state === 'running', 'preparing → running', q4.state)
  }

  head('④ 失败 / 取消 / 未知状态')
  {
    const failed = makeFetch(() => jsonResponse(200, {
      code: 200,
      data: { status: 'failed', display_error_message: '内容审核未通过' },
    }))
    const q = await adapterOf({ fetchImpl: failed.fetchImpl }).queryJob('prompt-bad')
    ok(q.state === 'failed', 'failed → failed', q.state)
    ok(q.error?.message === '内容审核未通过', 'failed 用 display_error_message', q.error?.message)
    ok(q.error?.errorType === 'generation_failed', 'errorType = generation_failed', q.error?.errorType)

    const canceled = makeFetch(() => jsonResponse(200, { code: 200, data: { status: 'canceled' } }))
    const qc = await adapterOf({ fetchImpl: canceled.fetchImpl }).queryJob('prompt-cancel')
    ok(qc.state === 'failed' && qc.error?.errorType === 'cancelled', 'canceled → failed / cancelled')

    const unknown = makeFetch(() => jsonResponse(200, { code: 200, data: { status: 'weird' } }))
    const qu = await adapterOf({ fetchImpl: unknown.fetchImpl }).queryJob('prompt-x')
    ok(qu.state === 'unknown', '不认识的状态 → unknown（不直接判失败）', qu.state)

    const cancel = await adapterOf().cancelJob('prompt-001')
    ok(cancel.cancelled === false && typeof cancel.note === 'string' && cancel.note.length > 0,
      'cancelJob 明确返回未取消 + 说明', cancel.note)
  }

  // --------------------------------------------------------------- ⑤ 图生图
  head('⑤ 图生图：presign → PUT → create image_path')
  {
    const fake = makeFetch((call) => {
      if (call.url === `${BASE}/openapi/upload/presign`) {
        ok(call.method === 'POST', 'presign 用 POST')
        ok(call.headers['x-auth-token'] === KEY, 'presign 带 X-Auth-Token')
        ok(typeof call.json?.filename === 'string' && call.json.filename.endsWith('.png'),
          'presign filename 带扩展名', String(call.json?.filename))
        ok(call.json?.content_type === 'image/png', 'presign content_type 来自 data URL',
          String(call.json?.content_type))
        return jsonResponse(200, {
          code: 200,
          data: {
            upload_url: 'https://upload.vylai.test/put/abc?sign=1',
            path: 'oss://vylai-bucket/ref/abc.png',
          },
        })
      }
      if (call.url === 'https://upload.vylai.test/put/abc?sign=1') {
        ok(call.method === 'PUT', '上传用 PUT', call.method)
        ok(call.headers['content-type'] === 'image/png', 'PUT content-type = image/png')
        ok(!call.headers['x-auth-token'], '预签名 URL 不带 X-Auth-Token')
        const bytes = call.body instanceof ArrayBuffer
          ? call.body.byteLength
          : Buffer.byteLength(String(call.body ?? ''))
        ok(bytes > 0, 'PUT 带图片字节', String(bytes))
        return new Response(null, { status: 200 })
      }
      if (call.url === `${BASE}/openapi/tasks/create`) {
        ok(call.json?.template_key === VYLAI_I2I_TEMPLATE, 'template_key = gpt-image2-i2i')
        ok(JSON.stringify(call.json?.image_path) === JSON.stringify(['oss://vylai-bucket/ref/abc.png']),
          'image_path = presign 返回的 path', JSON.stringify(call.json?.image_path))
        return jsonResponse(200, {
          code: 200,
          data: { task_id: 'task-i2i', prompt_id: 'prompt-i2i' },
        })
      }
      return jsonResponse(404, { code: 404, message: 'unexpected url' })
    })
    const a = adapterOf({ fetchImpl: fake.fetchImpl })
    const submit = await a.submitJob(jobRequest({
      modelId: VYLAI_I2I_TEMPLATE,
      request: {
        prompt: '按参考图换成夜景',
        aspectRatio: '9:16',
        resolution: '1k',
        referenceImages: [PNG_DATA_URL],
      },
    }))
    ok(submit.accepted === 'accepted' && submit.providerJobId === 'prompt-i2i',
      '图生图受理并解析 prompt_id', String(submit.providerJobId))
    ok(fake.calls.length === 3, '请求顺序：presign → PUT → create', String(fake.calls.length))
    ok(fake.calls[0].url.endsWith('/openapi/upload/presign')
      && fake.calls[1].method === 'PUT'
      && fake.calls[2].url.endsWith('/openapi/tasks/create'),
      '调用顺序正确', fake.calls.map((c) => `${c.method} ${c.url}`).join(' → '))
  }

  head('⑥ http(s) 参考图直接用，不再 presign')
  {
    const fake = makeFetch((call) => {
      ok(call.url === `${BASE}/openapi/tasks/create`, '只打 create', `${call.method} ${call.url}`)
      ok(JSON.stringify(call.json?.image_path) === JSON.stringify(['https://cdn.example.com/ref.png']),
        'image_path 直接用 http URL', JSON.stringify(call.json?.image_path))
      return jsonResponse(200, { code: 200, data: { task_id: 't', prompt_id: 'p' } })
    })
    const a = adapterOf({ fetchImpl: fake.fetchImpl })
    const submit = await a.submitJob(jobRequest({
      modelId: VYLAI_I2I_TEMPLATE,
      request: { prompt: '参考图改风格', referenceImages: ['https://cdn.example.com/ref.png'] },
    }))
    ok(submit.accepted === 'accepted', 'http 参考图提交成功')
    ok(fake.calls.length === 1, '没有 presign 调用', String(fake.calls.length))
  }

  // ------------------------------------------------------------- ⑦ 错误映射
  head('⑦ 认证 / 缺 Key / HTTP 错误映射')
  {
    const fake401 = makeFetch(() => jsonResponse(401, { code: 401, message: 'invalid token' }))
    const err = await expectError(() => adapterOf({ fetchImpl: fake401.fetchImpl }).submitJob(jobRequest()))
    ok(err instanceof ProviderError, '401 抛 ProviderError')
    ok(err?.errorCode === 'auth' && err?.errorType === 'auth', '401 → auth', `${err?.errorCode}/${err?.errorType}`)
    ok(err?.httpStatus === 401, 'httpStatus = 401', String(err?.httpStatus))

    const fake400 = makeFetch(() => jsonResponse(400, { code: 400, message: 'bad template' }))
    const err400 = await expectError(() => adapterOf({ fetchImpl: fake400.fetchImpl }).submitJob(jobRequest()))
    ok(err400 instanceof ProviderError && err400.errorType === 'provider_error',
      '400 → provider_error', `${err400?.errorCode}/${err400?.errorType}`)

    const noKey = adapterOf({ getApiKey: async () => null })
    const errKey = await expectError(() => noKey.submitJob(jobRequest()))
    ok(errKey instanceof ProviderError && errKey.errorCode === 'missing_api_key',
      '缺 Key → missing_api_key', String(errKey?.errorCode))
    ok(errKey?.errorType === 'auth', '缺 Key 的 errorType = auth', String(errKey?.errorType))

    const fakeCode = makeFetch(() => jsonResponse(200, { code: 500, message: 'queue down' }))
    const errCode = await expectError(() => adapterOf({ fetchImpl: fakeCode.fetchImpl }).submitJob(jobRequest()))
    ok(errCode instanceof ProviderError && errCode.errorType === 'provider_error',
      'HTTP 200 但 code≠200 → provider_error', String(errCode?.message))
  }

  // ------------------------------------------------------- ⑧ validateRequest
  head('⑧ validateRequest：不支持/缺参必须明确报错')
  {
    const a = adapterOf()
    const t2i = jobRequest()

    const inpaint = a.validateRequest(jobRequest({
      request: { prompt: '改局部', inpaint: true, imageBase64: 'abc', maskPngBase64: 'mask' },
    }))
    ok(inpaint.ok === false && inpaint.code === 'unsupported', 'inpaint 明确 unsupported', inpaint.message)
    const mask = a.validateRequest(jobRequest({
      request: { prompt: '改局部', maskPngBase64: 'mask' },
    }))
    ok(mask.ok === false && mask.code === 'unsupported', '只带 mask 也拒绝')

    const withRef = a.validateRequest(jobRequest({
      request: { prompt: '带参考图', referenceImages: ['https://cdn.example.com/a.png'] },
    }))
    ok(withRef.ok === false && withRef.code === 'unsupported',
      't2i 带参考图明确拒绝', withRef.message)

    const i2iNoRef = a.validateRequest(jobRequest({ modelId: VYLAI_I2I_TEMPLATE }))
    ok(i2iNoRef.ok === false && i2iNoRef.code === 'missingReference',
      'i2i 没参考图明确拒绝', i2iNoRef.message)

    const badRef = a.validateRequest(jobRequest({
      modelId: VYLAI_I2I_TEMPLATE,
      request: { prompt: 'x', referenceImages: ['not-a-url'] },
    }))
    ok(badRef.ok === false && badRef.code === 'badReference',
      '参考图不是 data/http URL 明确拒绝', badRef.message)

    const n2 = a.validateRequest(jobRequest({ request: { prompt: 'x', n: 2 } }))
    ok(n2.ok === false && n2.code === 'badCount', 'n 只能 1', n2.message)
    ok(a.validateRequest(jobRequest({ request: { prompt: 'x', n: 1 } })).ok === true, 'n=1 通过')

    const badRes = a.validateRequest(jobRequest({ request: { prompt: 'x', resolution: '8k' } }))
    ok(badRes.ok === false && badRes.code === 'unsupported', '非法分辨率明确报错', badRes.message)

    const badAspect = a.validateRequest(jobRequest({ request: { prompt: 'x', aspectRatio: '7:5' } }))
    ok(badAspect.ok === false && badAspect.code === 'unsupported', '非法画幅明确报错', badAspect.message)

    const noPrompt = a.validateRequest(jobRequest({ request: {} }))
    ok(noPrompt.ok === false && noPrompt.code === 'missingPrompt', 'prompt 必填', noPrompt.message)

    const unknownModel = a.validateRequest(jobRequest({ modelId: 'not-a-template' }))
    ok(unknownModel.ok === false && unknownModel.code === 'unsupported',
      '模型必须在能力列表', unknownModel.message)

    const good = a.validateRequest(jobRequest({
      modelId: VYLAI_I2I_TEMPLATE,
      request: { prompt: 'x', referenceImages: [PNG_DATA_URL], aspectRatio: '3:2', resolution: '4k' },
    }))
    ok(good.ok === true, '合法 i2i 请求通过', good.ok ? '' : good.message)

    const singleRef = a.validateRequest(jobRequest({
      modelId: VYLAI_I2I_TEMPLATE,
      request: { prompt: 'x', referenceImages: 'https://cdn.example.com/a.png' },
    }))
    ok(singleRef.ok === true, '单个参考图（非数组）也认', singleRef.ok ? '' : singleRef.message)
  }

  // ------------------------------------------------------------- ⑨ 模型列表
  head('⑨ listModels：解析 models[].templates[]')
  {
    const fake = makeFetch((call) => {
      ok(call.url === `${BASE}/openapi/workflows`, 'GET /openapi/workflows', call.url)
      ok(call.method === 'GET', '方法 = GET')
      ok(call.headers['x-auth-token'] === KEY, '带 X-Auth-Token')
      return jsonResponse(200, {
        code: 200,
        data: {
          models: [
            {
              name: 'GPT-Image',
              templates: [
                { key: VYLAI_T2I_TEMPLATE, name: 'GPT-Image 文生图', kind: 'image' },
                { key: VYLAI_I2I_TEMPLATE, name: 'GPT-Image 图生图', kind: 'image' },
                { key: 'seedance-v1', name: '视频模板', kind: 'video' },
              ],
            },
          ],
        },
      })
    })
    const models = await adapterOf({ fetchImpl: fake.fetchImpl, models: [] }).listModels()
    ok(models.length === 2, '只返回 kind=image 的模板', String(models.length))
    ok(models.every((m) => m.kind === 'image'), '返回项 kind=image')
    ok(models[0].modelId === VYLAI_T2I_TEMPLATE && models[0].displayName === 'GPT-Image 文生图',
      '模板 key / 显示名解析正确', `${models[0].modelId}/${models[0].displayName}`)
    ok(models.some((m) => m.modelId === VYLAI_I2I_TEMPLATE), 'i2i 模板也在列表里')
  }

  // ------------------------------------------------------------ ⑩ 连接测试
  head('⑩ testConnection：JSON + code=200 才算成功')
  {
    const good = makeFetch(() => jsonResponse(200, {
      code: 200,
      data: { models: [] },
    }))
    const r1 = await adapterOf({ fetchImpl: good.fetchImpl }).testConnection()
    ok(r1.ok === true, 'code=200 → 连接成功', r1.message)
    ok(typeof r1.latencyMs === 'number' && r1.latencyMs >= 0, '返回耗时')

    const auth = makeFetch(() => jsonResponse(401, { code: 401, message: 'invalid token' }))
    const r2 = await adapterOf({ fetchImpl: auth.fetchImpl }).testConnection()
    ok(r2.ok === false && r2.message.includes('认证失败'), '401 → 认证失败', r2.message)

    const notJson = makeFetch(() => new Response('not json', { status: 200 }))
    const r3 = await adapterOf({ fetchImpl: notJson.fetchImpl }).testConnection()
    ok(r3.ok === false && r3.message.includes('JSON'), '非 JSON → 失败', r3.message)

    const badCode = makeFetch(() => jsonResponse(200, { code: 500, message: 'queue down' }))
    const r4 = await adapterOf({ fetchImpl: badCode.fetchImpl }).testConnection()
    ok(r4.ok === false && r4.message.includes('code=500'), 'code≠200 → 失败', r4.message)

    const noKey = await adapterOf({ getApiKey: async () => null }).testConnection()
    ok(noKey.ok === false && noKey.message.includes('API Key'), '缺 Key 直接判失败', noKey.message)

    const list = makeFetch(() => jsonResponse(401, { code: 401, message: 'invalid token' }))
    const err = await expectError(() => adapterOf({ fetchImpl: list.fetchImpl }).listModels())
    ok(err instanceof ProviderError && err.errorCode === 'auth', 'listModels 401 → auth 错误',
      String(err?.errorCode))
  }

  // --------------------------------------------------- ⑪ 类型规范化与工厂
  head('⑪ 配置层：类型规范化 + 按 provider.type 造适配器')
  {
    ok(normalizeProviderType('vylai-queue') === 'vylai-queue', '规范化接受 vylai-queue')
    ok(normalizeProviderType('openai-image') === 'openai-image', 'openai-image 保持')
    ok(normalizeProviderType('bogus-type') === 'openai-compatible', '非法值仍回落 openai-compatible')

    const provider = {
      id: 'vylai-factory',
      name: 'Vylai',
      type: 'vylai-queue',
      baseUrl: BASE,
      authType: 'bearer',
      credentialRef: 'provider.vylai-factory.apiKey',
      defaultModelId: null,
      timeoutMs: 5000,
      createdAt: 0,
      updatedAt: 0,
      lastTest: null,
    }
    const model = (modelId, kind, disabled = false) => ({
      providerId: provider.id,
      modelId,
      displayName: modelId,
      kind,
      capabilities: {},
      disabled,
      capabilitySource: 'manual',
      capabilityVerified: false,
      verifiedAt: null,
      note: '',
      createdAt: 0,
      updatedAt: 0,
    })
    const store = {
      version: 2,
      providers: [provider],
      models: [
        model(VYLAI_T2I_TEMPLATE, 'image'),
        model(VYLAI_I2I_TEMPLATE, 'image'),
        model('video-model', 'video'),
        model('disabled-image', 'image', true),
      ],
      defaults: { image: null, video: null },
    }
    const adapter = createAdapterForProvider(provider, store)
    ok(adapter instanceof VylaiQueueAdapter, 'type=vylai-queue → VylaiQueueAdapter', adapter.constructor.name)
    ok(adapter.providerId === provider.id, 'providerId 透传', adapter.providerId)
    ok(adapter.getProviderInfo().protocol === 'vylai-queue', 'protocol = vylai-queue')
    const ids = adapter.getModelCapabilities().map((c) => c.modelId)
    ok(JSON.stringify(ids) === JSON.stringify([VYLAI_T2I_TEMPLATE, VYLAI_I2I_TEMPLATE]),
      '只把该服务商的图片模型（不含视频 / 停用）传进适配器', ids.join('/'))
  }

  // ------------------------------------------ ⑫ E-10：不按模型名推断能力
  head('⑫ E-10：未知模板不按模型名推断图生图 / 多参考图')
  {
    // 名字里带 i2i、但不在 KNOWN_TEMPLATES 里 —— 以前会被正则猜成图生图
    const POSED_I2I = 'gpt-image3-i2i'
    const a = adapterOf({ models: [VYLAI_T2I_TEMPLATE, POSED_I2I] })
    const caps = a.getModelCapabilities()
    const ids = caps.map((c) => c.modelId)
    ok(JSON.stringify(ids) === JSON.stringify([VYLAI_T2I_TEMPLATE]),
      '未知模板不进能力清单（不按名字猜）', ids.join('/'))
    ok(!caps.some((c) => c.imageToImage === true || c.multiReference === true),
      '没有任何能力被凭空推断成图生图 / 多参考图')
    ok(caps.every((c) => c.modelId === VYLAI_T2I_TEMPLATE),
      '只有登记过的模板才有能力登记')

    const submit = a.validateRequest(jobRequest({
      modelId: POSED_I2I,
      request: { prompt: 'x', referenceImages: [PNG_DATA_URL] },
    }))
    ok(submit.ok === false && submit.code === 'unsupported',
      '未知模板提交 → 明确 unsupported', submit.message)
    ok(String(submit.message).includes('未知模板') && String(submit.message).includes('设置'),
      '拒绝文案说明「未知模板，需先在设置验证能力」', submit.message)

    const implicit = a.validateRequest(jobRequest({ modelId: 'not-a-template' }))
    ok(implicit.ok === false && implicit.code === 'unsupported' &&
      String(implicit.message).includes('未知模板'),
      '完全没见过的模型同样按未知模板拒绝', implicit.message)

    const knownOnly = adapterOf({ models: [POSED_I2I] })
    ok(knownOnly.getModelCapabilities().length === 0,
      '只配了未知模板 → 能力清单为空（不假装支持）',
      String(knownOnly.getModelCapabilities().length))
  }
} catch (e) {
  failExtra(e)
}

function failExtra(e) {
  fails.push('未捕获异常')
  console.log(`  ❌ 未捕获异常：${e?.stack ?? e}`)
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length > 0) {
  console.log(`失败项：${fails.join('、')}`)
  process.exit(1)
}
console.log('✅ PASS —— Vylai 队列适配器协议 / 能力 / 错误映射 / 模板列表 都成立（无需真实 API Key）')
