#!/usr/bin/env node
/**
 * U13-比例：能力里填了 16:9 / 9:16 / 1:1，生成时真的按比例映射到尺寸。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/u13-aspect-ratio-test.mjs
 *
 * 覆盖：
 *   ① OpenAI 兼容适配器：请求只给 aspectRatio 时，从能力清单的 sizes 里找同比例尺寸提交
 *      （16:9 → 1424x800、9:16 → 800x1424、1:1 → 1024x1024、4:3 / 3:4 / 3:2 / 2:3 / 21:9 同理）
 *   ② 未声明比例 → 明确 unsupported，绝不悄悄用默认尺寸
 *   ③ 显式 size 优先（即使同时给了 aspectRatio）
 *   ④ 能力尺寸为空 → 回退适配器默认尺寸
 *   ⑤ configured.ts 把模型能力里的**全部** sizes 传给适配器（不只第一个）
 *   ⑥ 豆包预设带常见比例与尺寸（新建模型即有）
 *   ⑦ ModelApiSettings.tsx 的 placeholder / hint / 双空保存警告（静态断言）
 *
 * 临时数据只写 `app/.cache/u13-aspect-*`；不联网、不碰数据库。
 */

import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setAppMeta } from '../src/main/app-meta.ts'
import { getProviderPreset } from '../src/shared/provider-presets.ts'
import { OpenAIImageAdapter } from '../src/main/providers/openai-image.ts'
import { ProviderError } from '../src/main/providers/types.ts'
import {
  createModel,
  createProvider,
} from '../src/main/providers/config.ts'
import { refreshConfiguredProviders } from '../src/main/providers/configured.ts'
import { getProvider, unregisterProvider } from '../src/main/providers/registry.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const DATA = join(APP, '.cache', `u13-aspect-data-${STAMP}`)

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail = '') => {
  if (cond) {
    pass += 1
    console.log(`  ✅ ${name}${detail ? '　' + detail : ''}`)
  } else {
    fail += 1
    fails.push(name)
    console.log(`  ❌ ${name}${detail ? '　' + detail : ''}`)
  }
}
const head = (t) => console.log(`\n${t}`)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/** 豆包常见画幅（与 shared/provider-presets.ts 的登记一致） */
const SIZES = [
  '1024x1024', '1424x800', '800x1424', '1152x864',
  '864x1152', '1248x832', '832x1248', '1568x672',
]
const RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9']
const RATIO_TO_SIZE = {
  '1:1': '1024x1024',
  '16:9': '1424x800',
  '9:16': '800x1424',
  '4:3': '1152x864',
  '3:4': '864x1152',
  '3:2': '1248x832',
  '2:3': '832x1248',
  '21:9': '1568x672',
}

const PROVIDER_ID = 'u13-aspect'
const MODEL_ID = 'doubao-seedream'

const sent = []
const adapter = new OpenAIImageAdapter({
  config: {
    baseUrl: 'https://adapter.u13.test/api/v3',
    model: MODEL_ID,
    imageSize: '1024x1024',
    authType: 'none',
  },
  providerId: PROVIDER_ID,
  supportedSizes: SIZES,
  getApiKey: async () => null,
  fetchImpl: async (_url, init) => {
    sent.push(JSON.parse(String(init?.body ?? '{}')))
    return jsonResponse(200, { data: [{ url: 'https://cdn.u13.test/1.png' }] })
  },
})

function jobRequest(request) {
  return {
    kind: 'image',
    providerId: PROVIDER_ID,
    modelId: MODEL_ID,
    request: { prompt: '雨夜街道，霓虹灯', ...request },
  }
}

async function submittedSize(request) {
  sent.length = 0
  const result = await adapter.submitJob(jobRequest(request))
  ok(result.accepted === 'accepted', `提交成功（${JSON.stringify(request)}）`, result.accepted)
  return sent[sent.length - 1]?.size
}

async function caught(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

mkdirSync(DATA, { recursive: true })
setAppMeta({ name: 'u13-aspect-test', version: '0.0.0-test', dataDir: DATA })

/** 注册表 / providers.json 里创建过的服务商，finally 里清掉 */
const createdProviderIds = []

try {
  head('① 比例真正映射到尺寸（适配器只发 size）')
  const caps = adapter.getModelCapabilities()[0]
  ok(same(caps.sizes, SIZES), '适配器能力清单包含全部声明尺寸', caps.sizes.join(' / '))
  ok(
    RATIOS.every((r) => caps.aspectRatios.includes(r)),
    '界面比例是 1:1 / 16:9 / 9:16 / 4:3 / 3:4 / 3:2 / 2:3 / 21:9',
    caps.aspectRatios.join(' / '),
  )
  ok(!caps.aspectRatios.includes('89:50'), '1424x800 不再显示成约分后的 89:50')

  const expected = [
    ['16:9', '1424x800'],
    ['9:16', '800x1424'],
    ['1:1', '1024x1024'],
    ['4:3', '1152x864'],
    ['3:4', '864x1152'],
    ['3:2', '1248x832'],
    ['2:3', '832x1248'],
    ['21:9', '1568x672'],
  ]
  for (const [ratio, size] of expected) {
    ok(await submittedSize({ aspectRatio: ratio }) === size, `${ratio} → ${size}`, size)
  }

  head('② 未声明比例 → 明确 unsupported（不悄悄用默认尺寸）')
  const unsupportedRatio = await caught(() => adapter.submitJob(jobRequest({ aspectRatio: '7:5' })))
  ok(unsupportedRatio instanceof ProviderError, '抛 ProviderError')
  ok(unsupportedRatio?.errorCode === 'unsupported', 'errorCode = unsupported', unsupportedRatio?.errorCode)
  ok(String(unsupportedRatio?.message).includes('7:5'), '错误信息点名比例', unsupportedRatio?.message)
  const validateMiss = adapter.validateRequest(jobRequest({ aspectRatio: '7:5' }))
  ok(validateMiss.ok === false && validateMiss.code === 'unsupported', 'validateRequest 也拒绝', validateMiss.message)
  const badFormat = adapter.validateRequest(jobRequest({ aspectRatio: 'wide' }))
  ok(badFormat.ok === false, '比例格式不对 → 拒绝', badFormat.message)

  head('③ 显式 size 优先')
  ok(await submittedSize({ aspectRatio: '16:9', size: '800x1424' }) === '800x1424',
    '同时给 size + aspectRatio 时用显式 size', '800x1424')
  ok(await submittedSize({ aspectRatio: '7:5', size: '1024x1024' }) === '1024x1024',
    '显式 size 有效时不因 aspectRatio 未登记而失败', '1024x1024')
  ok(await submittedSize({}) === '1024x1024', '不传 size / 比例 → 适配器默认尺寸', '1024x1024')

  head('④ configured.ts：能力里的全部 sizes 交给适配器（不只第一个）')
  const doubaoPreset = getProviderPreset('doubao-ark-image')
  ok(same(doubaoPreset?.imageCapabilities.sizes ?? [], SIZES), '豆包预设登记 8 个常见尺寸',
    (doubaoPreset?.imageCapabilities.sizes ?? []).join(' / '))
  ok(same(doubaoPreset?.imageCapabilities.aspectRatios ?? [], RATIOS), '豆包预设登记 8 个常见比例',
    (doubaoPreset?.imageCapabilities.aspectRatios ?? []).join(' / '))

  const provider = createProvider({
    name: '豆包尺寸测试',
    type: 'openai-compatible',
    baseUrl: 'https://ark.u13.test/api/v3',
    authType: 'none',
    defaultModelId: MODEL_ID,
  })
  createdProviderIds.push(provider.id)
  const model = createModel({
    providerId: provider.id,
    modelId: MODEL_ID,
    kind: 'image',
    capabilities: doubaoPreset.imageCapabilities,
  })
  ok(same(model.capabilities.sizes, SIZES), '新建模型保存了预设全部尺寸', model.capabilities.sizes.join(' / '))

  // 适配器构造时捕获 fetchImpl：先换掉全局 fetch，再刷新注册表
  const realFetch = globalThis.fetch
  const registeredHits = []
  globalThis.fetch = async (_url, init) => {
    registeredHits.push(JSON.parse(String(init?.body ?? '{}')))
    return jsonResponse(200, { data: [{ url: 'https://cdn.u13.test/registered.png' }] })
  }
  try {
    const registeredIds = refreshConfiguredProviders()
    ok(registeredIds.includes(provider.id), '服务商已注册', registeredIds.join(','))
    const registered = getProvider(provider.id)
    const registeredCaps = registered.getModelCapabilities().find((c) => c.kind === 'image')
    ok(same(registeredCaps?.sizes, SIZES), '注册后的适配器带全部尺寸（含 800x1424）',
      (registeredCaps?.sizes ?? []).join(' / '))
    const result = await registered.submitJob({
      kind: 'image',
      providerId: provider.id,
      modelId: MODEL_ID,
      request: { prompt: '注册表比例映射', aspectRatio: '16:9' },
    })
    ok(result.accepted === 'accepted', '注册表适配器可提交')
    ok(registeredHits[0]?.size === '1424x800', '注册表适配器把 16:9 提交为 1424x800',
      String(registeredHits[0]?.size))
  } finally {
    globalThis.fetch = realFetch
  }

  head('⑤ 能力尺寸为空 → 回退适配器默认尺寸')
  const bare = createProvider({
    name: '未填尺寸测试',
    type: 'openai-compatible',
    baseUrl: 'https://bare.u13.test/api/v3',
    authType: 'none',
    defaultModelId: 'bare-model',
  })
  createdProviderIds.push(bare.id)
  createModel({
    providerId: bare.id,
    modelId: 'bare-model',
    kind: 'image',
    capabilities: { textToImage: true, aspectRatios: [], sizes: [] },
  })
  refreshConfiguredProviders()
  const bareCaps = getProvider(bare.id).getModelCapabilities().find((c) => c.kind === 'image')
  ok(
    ['1024x1792', '1792x1024'].every((s) => bareCaps?.sizes.includes(s)),
    '尺寸留空 → 适配器默认 1024x1792 / 1792x1024',
    (bareCaps?.sizes ?? []).join(' / '),
  )
  ok(
    ['4:7', '7:4'].every((r) => bareCaps?.aspectRatios.includes(r)),
    '默认比例仍包含 4:7 / 7:4',
    (bareCaps?.aspectRatios ?? []).join(' / '),
  )

  head('⑥ 能力编辑框防误认（静态断言）')
  const ui = readFileSync(join(APP, 'src', 'renderer', 'src', 'ModelApiSettings.tsx'), 'utf8')
  ok(ui.includes('例如：1:1, 16:9, 9:16（示例，不会保存）'), '比例 placeholder 标明「示例，不会保存」')
  ok(ui.includes('例如：1024x1024, 1424x800（示例，不会保存）'), '尺寸 placeholder 标明「示例，不会保存」')
  ok(ui.includes('留空 = 使用适配器默认尺寸；灰色示例不等于已填值'), '输入框下方 hint 说明留空语义')
  ok(/emptyRangeWarn/.test(ui) && /aspectRatios\.length === 0 && built\.sizes\.length === 0/.test(ui),
    '保存时检测比例与尺寸都为空')
  ok(ui.includes('比例与尺寸都留空'), '双空保存显示明显警告')
  ok(/再点一次「保存」/.test(ui), '警告后仍可再次点击保存（不阻止保存）')

  const configuredSrc = readFileSync(join(APP, 'src', 'main', 'providers', 'configured.ts'), 'utf8')
  ok(/imageSizesOf/.test(configuredSrc) && /supportedSizes: sizes/.test(configuredSrc),
    'configured.ts 用 imageSizesOf 传全部尺寸')
  const adapterSrc = readFileSync(join(APP, 'src', 'main', 'providers', 'openai-image.ts'), 'utf8')
  ok(/aspectRatio/.test(adapterSrc) && /sizeForAspectRatio/.test(adapterSrc),
    '适配器读取 aspectRatio 并映射为尺寸')
} finally {
  try { unregisterProvider(PROVIDER_ID) } catch { /* ignore */ }
  for (const id of createdProviderIds) {
    try { unregisterProvider(id) } catch { /* ignore */ }
  }
  try { rmSync(DATA, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— U13-比例：能力比例 → 尺寸映射 / 全部 sizes 生效 / 双空警告 / 豆包预设')
