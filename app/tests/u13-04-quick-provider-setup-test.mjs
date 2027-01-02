#!/usr/bin/env node
/**
 * U13-04 服务商快速配置验收（预设 / 三屏 / 自动就绪 / 高级折叠）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/u13-04-quick-provider-setup-test.mjs
 *
 * ① 预设注册表完整性：字段、豆包 / 本地 / Vylai / 自定义
 * ② 快速连接成功：创建服务商 + 保存 Key + 拉模型 + 添加图片模型 + 自检 + 设默认
 * ③ 连接失败：只给一句人话原因，不改默认模型，不添加模型
 * ④ 失败后重试：更新同一个服务商，不重复新增
 * ⑤ 列表为空：用预设已知模型兜底
 * ⑥ 自定义预设：拒绝快速流程，直接进高级
 * ⑦ 界面（静态）：首屏卡片、高级折叠、编辑走高级表单、IPC 已注册
 */

import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = join(APP, 'src')
const RENDERER = join(SRC, 'renderer', 'src')
const CACHE = join(APP, '.cache')
const DATA = join(CACHE, `u13-04-data-${STAMP}`)
const DOCS = join(CACHE, `u13-04-docs-${STAMP}`)
const SECRET = 'sk-u13-04-QUICK-SECRET-91f3'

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
const read = (p) => readFileSync(p, 'utf8')

async function errorOf(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

for (const d of [DATA, DOCS]) rmSync(d, { recursive: true, force: true })
mkdirSync(DATA, { recursive: true })
mkdirSync(DOCS, { recursive: true })

// ---------------------------------------------------------------------------
// ① 预设注册表（纯数据，不需要主进程）
// ---------------------------------------------------------------------------
head('① 预设注册表完整性')
const {
  PROVIDER_PRESETS,
  getProviderPreset,
  isQuickConnectPreset,
  matchModelCapabilities,
} = await import('../src/shared/provider-presets.ts')

ok(PROVIDER_PRESETS.length >= 5, '至少 5 个预设', String(PROVIDER_PRESETS.length))
const ids = PROVIDER_PRESETS.map((p) => p.id)
ok(new Set(ids).size === ids.length, '预设 id 不重复', ids.join(' / '))
for (const p of PROVIDER_PRESETS) {
  ok(
    p.id && p.name && p.description && p.scenario && p.providerType && p.baseUrl !== undefined
      && p.authType && Array.isArray(p.knownModels) && p.docsHint,
    `预设 ${p.id} 字段完整`,
  )
  ok(
    p.providerType === 'openai-image' || p.providerType === 'openai-compatible' || p.providerType === 'vylai-queue',
    `预设 ${p.id} providerType 合法`,
    p.providerType,
  )
  ok(p.authType === 'bearer' || p.authType === 'none', `预设 ${p.id} authType 合法`, p.authType)
  ok(
    p.knownModels.every((m) => (m.kind === 'image' || m.kind === 'video') && m.modelId),
    `预设 ${p.id} 已知模型类型合法`,
  )
  if (p.defaultImageModel) {
    ok(
      p.knownModels.some((m) => m.modelId === p.defaultImageModel && m.kind === 'image'),
      `预设 ${p.id} 默认图片模型在已知模型里`,
      p.defaultImageModel,
    )
  }
  if (p.defaultVideoModel) {
    ok(
      p.knownModels.some((m) => m.modelId === p.defaultVideoModel && m.kind === 'video'),
      `预设 ${p.id} 默认视频模型在已知模型里`,
      p.defaultVideoModel,
    )
  }
}

const doubao = getProviderPreset('doubao-ark-image')
ok(doubao?.providerType === 'openai-compatible', '豆包 type=openai-compatible', doubao?.providerType)
ok(
  doubao?.baseUrl === 'https://ark.cn-beijing.volces.com/api/v3',
  '豆包方舟地址正确',
  doubao?.baseUrl,
)
ok(doubao?.authType === 'bearer', '豆包 auth=bearer', doubao?.authType)
ok(doubao?.defaultImageModel === 'doubao-seedream-4-5-251128', '豆包登记 Seedream 4.5 兜底', String(doubao?.defaultImageModel))
ok(doubao?.knownModels.some((m) => m.kind === 'image' && m.modelId === 'doubao-seedream-5-0-pro-260628'),
  '豆包登记 Seedream 5.0 Pro 图片模型')
ok(doubao?.knownModels.some((m) => m.kind === 'video' && m.modelId === 'doubao-seedance-2-0-260128'),
  '豆包登记 Seedance 视频模型')
ok(doubao?.knownModels.some((m) => m.kind === 'video' && m.modelId === 'doubao-seedance-2-5-260628'),
  '豆包登记 Seedance 2.5 视频模型')
ok(/方舟控制台/.test(doubao?.docsHint ?? ''), '豆包提示从控制台复制模型 ID', doubao?.docsHint)

const local = getProviderPreset('local-openai-image')
ok(local?.baseUrl === 'http://127.0.0.1:11434/v1', '本地预设地址正确', local?.baseUrl)
ok(local?.authType === 'none', '本地预设 auth=none', local?.authType)

const aliyun = getProviderPreset('aliyun-image')
ok(aliyun?.providerType === 'openai-compatible', '阿里云预设走图片生成接入', aliyun?.providerType)
ok(aliyun?.defaultImageModel === 'qwen-image-3.0', '阿里云默认 Qwen Image 3.0', aliyun?.defaultImageModel)
ok(aliyun?.defaultVideoModel === 'wan2.5-t2v-preview', '阿里云登记 Wan 视频兜底', aliyun?.defaultVideoModel)
ok(aliyun?.knownModels.some((m) => m.kind === 'video' && m.modelId === 'wan2.5-i2v-preview'),
  '阿里云登记图生视频 Wan 模型')
ok(/^https:\/\/help\.aliyun\.com\//.test(aliyun?.docsUrl ?? ''), '阿里云预设提供获取 API Key 文档入口')
const minimax = getProviderPreset('minimax-image')
ok(minimax?.providerType === 'openai-compatible', 'MiniMax 预设走图片生成接入', minimax?.providerType)
ok(minimax?.defaultImageModel === 'MiniMax-H3-Image', 'MiniMax 默认 MiniMax H3 Image', minimax?.defaultImageModel)
ok(minimax?.baseUrl === 'https://api.minimax.cn/v1', 'MiniMax 中国区地址正确', minimax?.baseUrl)
ok(minimax?.defaultVideoModel === 'MiniMax-H3', 'MiniMax 默认 MiniMax H3 视频模型', minimax?.defaultVideoModel)
ok(minimax?.knownModels.some((m) => m.kind === 'image')
  && minimax?.knownModels.some((m) => m.kind === 'video' && m.modelId === 'MiniMax-H3'),
  'MiniMax 同时登记图片与 H3 视频模型')
const openaiCompat = getProviderPreset('openai-compatible-image')
ok(openaiCompat?.providerType === 'openai-compatible', 'OpenAI 兼容预设保留给海外 / 自建网关')
ok(openaiCompat?.defaultImageModel === 'gpt-image-1', 'OpenAI 兼容默认 GPT Image 1', openaiCompat?.defaultImageModel)
ok(/^https:\/\/platform\.openai\.com\//.test(openaiCompat?.docsUrl ?? ''), 'OpenAI 兼容预设提供获取 API Key 入口')
ok(getProviderPreset('vylai-image') === null, 'Vylai 已从新增入口移除')
ok(PROVIDER_PRESETS.length === 6
  && PROVIDER_PRESETS.at(-2)?.id === 'openai-compatible-image'
  && PROVIDER_PRESETS.at(-1)?.id === 'custom',
  '2 列网格下 OpenAI 兼容与自定义同排横向')
ok(PROVIDER_PRESETS.every((p) => !/[（(](图片|Image)[）)]/.test(p.name)
  && !/[（(](图片|Image)[）)]/.test(p.defaultName)),
  '服务商预设名称不再带「（图片）」后缀')
ok(PROVIDER_PRESETS.every((p) => p.knownModels.every((m) => !/[\u4e00-\u9fff]/.test(m.displayName))),
  '预设模型显示名不含中文（英文界面同步）')

head('①b 自动能力匹配：精确模型 → 系列模板 → 基础能力')
const match = (preset, modelId, kind) => matchModelCapabilities(preset, modelId, kind)
const knownImageMatch = match(doubao, 'doubao-seedream-4-5-251128', 'image')
ok(knownImageMatch.source === 'preset' && knownImageMatch.familyLabel === null,
  '精确登记的图片模型来自预设')
const knownVideoMatch = match(doubao, 'doubao-seedance-2-5-260628', 'video')
ok(knownVideoMatch.source === 'preset', '精确登记的视频模型来自预设')

const seedreamLite = match(doubao, 'doubao-seedream-5-0-lite-269999', 'image')
ok(seedreamLite.source === 'family' && seedreamLite.familyLabel === 'Seedream 5.0'
  && seedreamLite.capabilities.sizes?.includes('1424x800'),
  'Seedream 5.0 新版本自动套用系列模板', seedreamLite.familyLabel)
const seedanceFlash = match(doubao, 'doubao-seedance-2-5-flash-269999', 'video')
ok(seedanceFlash.source === 'family' && seedanceFlash.familyLabel === 'Seedance 2.5'
  && seedanceFlash.capabilities.durationsSec?.includes(30),
  'Seedance 2.5 新版本自动匹配视频能力', seedanceFlash.familyLabel)
const seedanceOld = match(doubao, 'doubao-seedance-2-0-lite-269999', 'video')
ok(seedanceOld.source === 'family' && seedanceOld.familyLabel === 'Seedance 2.0',
  'Seedance 2.0 新版本自动匹配视频能力', seedanceOld.familyLabel)

const wanT2v = match(aliyun, 'wan2.6-t2v-xyz', 'video')
ok(wanT2v.source === 'family' && wanT2v.capabilities.textToVideo === true
  && wanT2v.capabilities.imageToVideo === false,
  'Wan 文生视频系列自动匹配')
const wanI2v = match(aliyun, 'wan2.6-i2v-xyz', 'video')
ok(wanI2v.source === 'family' && wanI2v.capabilities.imageToVideo === true
  && wanI2v.capabilities.textToVideo === false,
  'Wan 图生视频系列自动匹配')
const qwenImage = match(aliyun, 'qwen-image-edit-xyz', 'image')
ok(qwenImage.source === 'family' && qwenImage.capabilities.textToImage === true,
  'Qwen-Image 系列自动匹配图片能力')
const miniImage = match(minimax, 'MiniMax-H3-Image-Pro', 'image')
ok(miniImage.source === 'family' && miniImage.capabilities.textToImage === true,
  'MiniMax 图片系列自动匹配')
const gptImage = match(openaiCompat, 'gpt-image-1.5', 'image')
ok(gptImage.source === 'family' && gptImage.capabilities.sizes?.includes('1536x1024'),
  'GPT Image 系列自动匹配')
const dalle = match(openaiCompat, 'dall-e-3-hd', 'image')
ok(dalle.source === 'family' && dalle.capabilities.sizes?.includes('1792x1024'),
  'DALL·E 3 系列自动匹配')
const flux = match(local, 'black-forest-labs/flux.1-dev', 'image')
ok(flux.source === 'family' && flux.familyLabel === 'FLUX', '本地 FLUX 系列自动匹配')
const sdxl = match(local, 'sdxl-turbo', 'image')
ok(sdxl.source === 'family' && sdxl.familyLabel === 'Stable Diffusion',
  '本地 SDXL 系列自动匹配')

const unknownImage = match(openaiCompat, 'my-company-model', 'image')
ok(unknownImage.source === 'base' && unknownImage.familyLabel === null
  && unknownImage.capabilities.textToImage === true,
  '无法识别的模型使用基础图片能力')
const unknownVideo = match(openaiCompat, 'my-company-video', 'video')
ok(unknownVideo.source === 'base' && unknownVideo.capabilities.textToVideo === true,
  '无法识别的模型使用基础视频能力')
const kindFiltered = match(doubao, 'doubao-seedream-5-0-pro-269999', 'video')
ok(kindFiltered.source === 'base' && kindFiltered.capabilities.textToVideo === true,
  '图片系列模板不会套到视频类型上')

const custom = getProviderPreset('custom')
ok(custom?.advancedOnly === true, '自定义只走高级表单')
ok(custom !== null && isQuickConnectPreset(custom) === false, '自定义不允许快速连接')
ok(getProviderPreset('not-exist') === null, '未知预设返回 null，不落默认')

// ---------------------------------------------------------------------------
// ②-⑥ 主进程快速流程（真实 HTTP 模拟服务商）
// ---------------------------------------------------------------------------

/** 极简模拟服务商：按路径前缀返回不同结果 */
const server = createServer((req, res) => {
  const url = req.url ?? ''
  const send = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  if (url.startsWith('/ok/v1/models')) {
    return send(200, { data: [{ id: 'quick-img-1', name: '快速图片模型' }] })
  }
  if (url.startsWith('/known/v1/models')) {
    return send(200, {
      data: [
        { id: 'doubao-seedream-4-5-251128', name: 'Seedream Remote' },
        { id: 'doubao-seedance-2-0-260128' },
      ],
    })
  }
  if (url.startsWith('/empty/v1/models')) return send(200, { data: [] })
  if (url.startsWith('/many/v1/models')) {
    return send(200, { data: [{ id: 'img-ambiguous-a' }, { id: 'img-ambiguous-b' }] })
  }
  if (url.startsWith('/bad/v1/models')) return send(401, { error: { message: 'invalid api key' } })
  return send(404, { error: 'not found' })
})
await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
const PORT = server.address().port
const base = (prefix) => `http://127.0.0.1:${PORT}/${prefix}/v1`

const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'u13-04-test', version: '1.0.0-test', dataDir: DATA, documentsDir: DOCS })

const { appApi, closeAllSessions } = await import('../src/main/api/index.ts')
const { getSecretStore, resetSecretStore } = await import('../src/main/secrets/store.ts')
const { isDpapiAvailable, setDpapiBackendForTest } = await import('../src/main/secrets/dpapi.ts')

const REAL_DPAPI = await isDpapiAvailable()
if (!REAL_DPAPI) {
  setDpapiBackendForTest({
    async protect(plain) { return 'test-cipher:' + Buffer.from(plain, 'utf8').toString('base64') },
    async unprotect(cipher) {
      if (!String(cipher).startsWith('test-cipher:')) throw new Error('bad test cipher')
      return Buffer.from(String(cipher).slice('test-cipher:'.length), 'base64').toString('utf8')
    },
  })
  console.log('  ⚠ 当前环境 DPAPI 不可用，凭据链路使用可逆测试后端')
}

try {
  head('② 快速连接成功：保存 → 测试 → 拉模型 → 添加 → 自检 → 设默认')
  const first = await appApi.providers.quickConnect({
    presetId: 'aliyun-image',
    name: 'U13-04 快速服务商',
    apiKey: SECRET,
    baseUrl: base('ok'),
    timeoutMs: 5000,
  })
  ok(first.ok === true && first.status === 'ready', '快速连接就绪', `${first.status}/${first.message}`)
  ok(first.connection.ok === true && first.connection.category === 'ok', '连接测试成功')
  ok(first.provider.name === 'U13-04 快速服务商', '服务商已创建', first.provider.id)
  ok(first.provider.hasApiKey === true, 'Key 已写入凭据库')
  ok(getSecretStore().has(first.provider.credentialRef), '凭据库按引用保存')
  ok(first.modelSource === 'remote', '模型来自服务商列表', first.modelSource)
  ok(first.addedModels.length === 1 && first.addedModels[0].modelId === 'quick-img-1',
    '自动添加服务商返回的图片模型', first.addedModels.map((m) => m.modelId).join(','))
  ok(first.model?.capabilityVerified === true, '新模型能力已本地自检')
  ok(first.model?.status === 'available', '模型状态可用（生成页可见）', first.model?.status)
  ok(first.provider.defaultModelId === 'quick-img-1', '服务商默认模型指向新模型')
  ok(first.defaultChanged === true, '没有默认时自动设默认')
  const defaults1 = await appApi.providers.defaults()
  ok(defaults1.image?.providerId === first.provider.id && defaults1.image?.modelId === 'quick-img-1',
    '全局默认图片模型已设置')
  const providersJson = read(join(DATA, 'providers.json'))
  ok(!providersJson.includes(SECRET), 'providers.json 无 Key 明文')

  head('③ 连接失败：一句人话原因，不改默认，不加模型')
  const beforeFail = await appApi.providers.defaults()
  const failed = await appApi.providers.quickConnect({
    presetId: 'aliyun-image',
    name: 'U13-04 失败服务商',
    apiKey: SECRET,
    baseUrl: base('bad'),
    timeoutMs: 5000,
  })
  ok(failed.ok === false && failed.status === 'connection_failed', '失败状态正确', failed.status)
  ok(Boolean(failed.reason) && failed.reason.length > 0, '有失败原因')
  ok(!/\bHTTP\b|\b401\b|invalid api key/i.test(failed.reason ?? ''), '原因不展开协议细节', failed.reason)
  ok(/Key|检查|重试|连接/.test(failed.reason ?? ''), '原因是一句人话', failed.reason)
  ok(failed.addedModels.length === 0, '失败不添加模型')
  ok(failed.provider.modelCount === 0, '失败服务商下没有模型', String(failed.provider.modelCount))
  const afterFail = await appApi.providers.defaults()
  ok(
    afterFail.image?.providerId === beforeFail.image?.providerId
      && afterFail.image?.modelId === beforeFail.image?.modelId,
    '连接失败不改默认图片模型',
  )
  ok(failed.provider.hasApiKey === true, '失败也保留了已保存的服务商与 Key')

  head('④ 失败后重试：更新同一个服务商，不重复新增')
  const countBeforeRetry = (await appApi.providers.list()).length
  const retry = await appApi.providers.quickConnect({
    presetId: 'aliyun-image',
    providerId: failed.provider.id,
    baseUrl: base('ok'),
    timeoutMs: 5000,
  })
  const countAfterRetry = (await appApi.providers.list()).length
  ok(retry.ok === true && retry.status === 'ready', '重试后连接就绪', retry.status)
  ok(retry.provider.id === failed.provider.id, '重试复用同一个服务商', retry.provider.id)
  ok(countAfterRetry === countBeforeRetry, '没有重复新增服务商', `${countBeforeRetry} → ${countAfterRetry}`)
  ok(retry.model?.modelId === 'quick-img-1', '重试后添加了模型', retry.model?.modelId)
  ok(retry.defaultModel?.modelId === 'quick-img-1', '默认模型保持第一次设置', retry.defaultModel?.modelId)

  head('⑤ 列表为空：用预设已知模型兜底')
  await appApi.providers.setDefaultModel({ kind: 'image', ref: null })
  const fallback = await appApi.providers.quickConnect({
    presetId: 'aliyun-image',
    name: 'U13-04 兜底服务商',
    apiKey: SECRET,
    baseUrl: base('empty'),
    timeoutMs: 5000,
  })
  ok(fallback.ok === true && fallback.status === 'ready', '列表为空也能就绪', fallback.status)
  ok(fallback.modelSource === 'preset', '模型来自预设兜底', fallback.modelSource)
  ok(fallback.model?.modelId === 'qwen-image-3.0', '使用预设默认图片模型', fallback.model?.modelId)
  ok(fallback.defaultChanged === true, '兜底模型设为默认')
  const defaults2 = await appApi.providers.defaults()
  ok(defaults2.image?.modelId === 'qwen-image-3.0', '全局默认指向兜底模型', defaults2.image?.modelId)

  head('⑤b MiniMax 预设：相同快速流程可用')
  const minimaxRun = await appApi.providers.quickConnect({
    presetId: 'minimax-image',
    name: 'U13-04 MiniMax 服务商',
    apiKey: SECRET,
    baseUrl: base('empty'),
    timeoutMs: 5000,
  })
  ok(minimaxRun.ok === true && minimaxRun.status === 'ready', 'MiniMax 预设可快速配置', minimaxRun.status)
  ok(minimaxRun.modelSource === 'preset', 'MiniMax 列表为空时使用预设模型', minimaxRun.modelSource)
  ok(minimaxRun.model?.modelId === 'MiniMax-H3-Image', 'MiniMax 默认 MiniMax H3 Image', minimaxRun.model?.modelId)

  head('⑥ 自定义预设：拒绝快速流程，进入高级')
  const customError = await errorOf(() => appApi.providers.quickConnect({
    presetId: 'custom',
    name: '自定义服务商',
    apiKey: SECRET,
    baseUrl: base('ok'),
  }))
  ok(customError !== null, '自定义快速连接被拒绝')
  ok(customError?.code === 'providerPresetAdvancedOnly', '错误码明确', customError?.code)
  ok(/高级配置/.test(customError?.message ?? ''), '提示进入高级配置', customError?.message)

  head('⑦ 豆包预设 + 手动模型 ID（不硬编码模型）')
  const doubaoRun = await appApi.providers.quickConnect({
    presetId: 'doubao-ark-image',
    name: 'U13-04 豆包服务商',
    apiKey: SECRET,
    baseUrl: base('ok'),
    manualModelId: 'ep-u13-04-manual',
    timeoutMs: 5000,
  })
  ok(doubaoRun.ok === true && doubaoRun.status === 'ready', '豆包预设可快速配置', doubaoRun.status)
  ok(doubaoRun.modelSource === 'manual', '手动模型 ID 优先', doubaoRun.modelSource)
  ok(doubaoRun.model?.modelId === 'ep-u13-04-manual', '手动模型 ID 已添加', doubaoRun.model?.modelId)
  ok(doubaoRun.provider.type === 'openai-compatible', '豆包服务商类型正确', doubaoRun.provider.type)
  ok(doubaoRun.provider.baseUrl.startsWith(base('ok')), '测试覆盖地址生效', doubaoRun.provider.baseUrl)
  ok(doubaoRun.defaultModel?.modelId === 'qwen-image-3.0', '已有默认时不覆盖', doubaoRun.defaultModel?.modelId)

  head('⑦b 服务商返回多个无法确认类型的模型：不猜，允许补一个模型 ID')
  const ambiguous = await appApi.providers.quickConnect({
    presetId: 'aliyun-image',
    name: 'U13-04 多模型服务商',
    apiKey: SECRET,
    baseUrl: base('many'),
    timeoutMs: 5000,
  })
  ok(ambiguous.ok === false && ambiguous.status === 'no_model', '多个未知类型模型 → 不自动挑', ambiguous.status)
  ok(ambiguous.provider.modelCount === 0, '没有按名称猜一个模型')
  const rescued = await appApi.providers.quickConnect({
    presetId: 'aliyun-image',
    providerId: ambiguous.provider.id,
    baseUrl: base('many'),
    manualModelId: 'img-ambiguous-b',
    timeoutMs: 5000,
  })
  ok(rescued.ok === true && rescued.modelSource === 'manual', '补模型 ID 后完成', rescued.modelSource)
  ok(rescued.model?.modelId === 'img-ambiguous-b', '使用用户填的模型 ID', rescued.model?.modelId)
  ok(rescued.provider.id === ambiguous.provider.id, '没有重复新增服务商')

  head('⑧ 完整版第一步 quickPrepare：连接 + 探测模型，不自动添加')
  await appApi.providers.setDefaultModel({ kind: 'image', ref: null })
  await appApi.providers.setDefaultModel({ kind: 'video', ref: null })
  const prepared = await appApi.providers.quickPrepare({
    presetId: 'doubao-ark-image',
    name: 'U13-04 豆包完整版',
    apiKey: SECRET,
    baseUrl: base('known'),
    timeoutMs: 5000,
  })
  ok(prepared.ok === true && prepared.status === 'connected', '连接成功', prepared.status)
  ok(prepared.provider.modelCount === 0, '探测阶段不添加任何模型', String(prepared.provider.modelCount))
  ok(prepared.supportedKinds.includes('image') && prepared.supportedKinds.includes('video'),
    '豆包同时支持图片与视频模型', prepared.supportedKinds.join(','))
  const remoteImage = prepared.models.find((m) => m.modelId === 'doubao-seedream-4-5-251128')
  ok(remoteImage?.source === 'remote' && remoteImage?.kind === 'image',
    '远端模型类型来自预设登记', JSON.stringify(remoteImage))
  ok(remoteImage?.displayName === 'Seedream Remote', '远端显示名称优先', remoteImage?.displayName)
  const remoteVideo = prepared.models.find((m) => m.modelId === 'doubao-seedance-2-0-260128')
  ok(remoteVideo?.source === 'remote' && remoteVideo?.kind === 'video', '远端视频模型类型来自预设登记')
  ok(prepared.models.some((m) => m.source === 'preset' && m.modelId === 'doubao-seedance-2-5-260628'),
    '远端列表之外仍补预设视频模型')
  ok(!prepared.models.some((m) => m.modelId === 'quick-img-1'), '服务商没返回的模型不凭空出现')

  head('⑨ 完整版第二步 quickAddModel：图片 / 视频分别添加并各自设默认')
  const addImage = await appApi.providers.quickAddModel({
    presetId: 'doubao-ark-image',
    providerId: prepared.provider.id,
    modelId: 'doubao-seedream-4-5-251128',
    kind: 'image',
    source: 'remote',
  })
  ok(addImage.ok === true && addImage.status === 'ready', '添加图片模型成功', addImage.status)
  ok(addImage.added === true && addImage.model?.kind === 'image', '创建图片模型')
  ok(addImage.model?.capabilityVerified === true, '图片模型自检通过')
  ok(addImage.defaults.image?.modelId === 'doubao-seedream-4-5-251128', '图片默认模型已设置')
  ok(addImage.defaults.video === null, '添加图片不会影响视频默认')
  ok(addImage.needsCapabilityReview === false, '预设登记模型不需要能力复核')
  ok(addImage.capabilitySource === 'preset' && addImage.capabilityFamily === null,
    '图片模型能力来源为预设登记')

  const addVideo = await appApi.providers.quickAddModel({
    presetId: 'doubao-ark-image',
    providerId: prepared.provider.id,
    modelId: 'doubao-seedance-2-0-260128',
    kind: 'video',
    source: 'remote',
  })
  ok(addVideo.ok === true && addVideo.model?.kind === 'video', '添加视频模型成功', addVideo.status)
  ok(addVideo.model?.capabilityVerified === true, '视频模型自检通过')
  ok(addVideo.model?.capabilities.textToVideo === true
    && addVideo.model?.capabilities.durationsSec.includes(5),
    '视频模型使用预设登记的能力')
  ok(addVideo.defaults.video?.modelId === 'doubao-seedance-2-0-260128' && addVideo.defaultChanged === true,
    '视频默认模型单独设置')
  ok(addVideo.defaults.image?.modelId === 'doubao-seedream-4-5-251128', '添加视频不覆盖图片默认')
  ok(addVideo.capabilitySource === 'preset' && addVideo.capabilityFamily === null,
    '视频模型能力来源为预设登记')
  const detailAfterVideo = await appApi.providers.detail({ providerId: prepared.provider.id })
  ok(detailAfterVideo.provider.defaultModelId === 'doubao-seedream-4-5-251128',
    '服务商内部默认模型仍指向图片模型', String(detailAfterVideo.provider.defaultModelId))

  head('⑩ 未知模型 / 手动模型 / 不支持视频的边界')
  const addUnknown = await appApi.providers.quickAddModel({
    presetId: 'doubao-ark-image',
    providerId: prepared.provider.id,
    modelId: 'quick-img-1',
    displayName: '快速图片模型',
    kind: 'image',
    source: 'remote',
  })
  ok(addUnknown.ok === true && addUnknown.needsCapabilityReview === true, '未知模型按基础能力添加并提示核对')
  ok(addUnknown.defaults.image?.modelId === 'doubao-seedream-4-5-251128', '未知模型不覆盖已有图片默认')

  const addAgain = await appApi.providers.quickAddModel({
    presetId: 'doubao-ark-image',
    providerId: prepared.provider.id,
    modelId: 'doubao-seedance-2-0-260128',
    kind: 'video',
    source: 'remote',
  })
  ok(addAgain.ok === true && addAgain.added === false
    && addAgain.model?.modelId === 'doubao-seedance-2-0-260128',
    '已存在的视频模型复用，不重复添加')
  ok(addAgain.capabilitySource === null && addAgain.capabilityFamily === null,
    '复用已有模型不报告自动能力来源')
  ok((await appApi.providers.detail({ providerId: prepared.provider.id }))
    .models.filter((m) => m.modelId === 'doubao-seedance-2-0-260128').length === 1,
  '模型记录不重复')

  const kindConflict = await errorOf(() => appApi.providers.quickAddModel({
    presetId: 'doubao-ark-image',
    providerId: prepared.provider.id,
    modelId: 'doubao-seedream-4-5-251128',
    kind: 'video',
  }))
  ok(kindConflict?.code === 'providerModelKindConflict', '同 ID 模型不能按另一种类型重复添加',
    kindConflict?.code)

  const manualVideo = await appApi.providers.quickAddModel({
    presetId: 'doubao-ark-image',
    providerId: prepared.provider.id,
    modelId: 'manual-video-u13-04',
    kind: 'video',
    source: 'manual',
  })
  ok(manualVideo.ok === true && manualVideo.modelSource === 'manual'
    && manualVideo.needsCapabilityReview === true,
  '手动视频模型按基础能力添加')
  ok(manualVideo.capabilitySource === 'base' && manualVideo.capabilityFamily === null,
    '无法识别的模型能力来源为基础能力')
  ok(manualVideo.defaults.video?.modelId === 'doubao-seedance-2-0-260128', '手动视频不覆盖已有视频默认')

  const familyVideo = await appApi.providers.quickAddModel({
    presetId: 'doubao-ark-image',
    providerId: prepared.provider.id,
    modelId: 'doubao-seedance-2-5-flash-269999',
    kind: 'video',
    source: 'manual',
  })
  ok(familyVideo.ok === true && familyVideo.capabilitySource === 'family'
    && familyVideo.capabilityFamily === 'Seedance 2.5',
  '未登记的 Seedance 新版本自动套用系列模板', familyVideo.capabilityFamily)
  ok(familyVideo.model?.capabilities.durationsSec.includes(30), '系列模板能力已写入模型')
  ok(familyVideo.needsCapabilityReview === true, '系列模板能力仍提示核对')
  ok(familyVideo.defaults.video?.modelId === 'doubao-seedance-2-0-260128', '系列模板不覆盖已有视频默认')

  const familyImage = await appApi.providers.quickAddModel({
    presetId: 'doubao-ark-image',
    providerId: prepared.provider.id,
    modelId: 'doubao-seedream-5-0-lite-269999',
    kind: 'image',
    source: 'manual',
  })
  ok(familyImage.ok === true && familyImage.capabilitySource === 'family'
    && familyImage.capabilityFamily === 'Seedream 5.0',
  '未登记的 Seedream 新版本自动套用系列模板', familyImage.capabilityFamily)
  ok(familyImage.model?.capabilities.sizes.includes('1424x800'), '图片系列模板能力已写入模型')
  ok(familyImage.defaults.image?.modelId === 'doubao-seedream-4-5-251128',
    '图片系列模板不覆盖已有图片默认')

  const minimaxPrepared = await appApi.providers.quickPrepare({
    presetId: 'minimax-image',
    name: 'U13-04 MiniMax 完整版',
    apiKey: SECRET,
    baseUrl: base('empty'),
    timeoutMs: 5000,
  })
  ok(minimaxPrepared.ok === true, 'MiniMax 连接成功')
  ok(minimaxPrepared.supportedKinds.includes('image') && minimaxPrepared.supportedKinds.includes('video'),
    'MiniMax 支持图片与视频模型', minimaxPrepared.supportedKinds.join(','))
  ok(minimaxPrepared.models.some((m) => m.source === 'preset' && m.modelId === 'MiniMax-H3-Image')
    && minimaxPrepared.models.some((m) => m.source === 'preset' && m.modelId === 'MiniMax-H3' && m.kind === 'video'),
  'MiniMax 预设兜底包含图片与 H3 视频')
  const minimaxVideo = await appApi.providers.quickAddModel({
    presetId: 'minimax-image',
    providerId: minimaxPrepared.provider.id,
    modelId: 'MiniMax-H3',
    kind: 'video',
    source: 'preset',
  })
  ok(minimaxVideo.ok === true && minimaxVideo.model?.kind === 'video'
    && minimaxVideo.capabilitySource === 'preset',
  'MiniMax H3 视频模型可添加', `${minimaxVideo.status}/${minimaxVideo.model?.modelId}`)
  ok(minimaxVideo.model?.capabilities.textToVideo === true
    && minimaxVideo.model?.capabilities.resolutions.includes('2K'),
  'MiniMax H3 视频能力来自预设')
  const minimaxVideoFamily = match(minimax, 'MiniMax-H3-NC', 'video')
  ok(minimaxVideoFamily.source === 'family' && minimaxVideoFamily.familyLabel === 'MiniMax H3',
    'MiniMax H3 新版本自动套用系列模板')

  const imageOnly = await appApi.providers.quickPrepare({
    presetId: 'openai-compatible-image',
    name: 'U13-04 通用网关',
    apiKey: SECRET,
    baseUrl: base('empty'),
    timeoutMs: 5000,
  })
  ok(imageOnly.ok === true && imageOnly.supportedKinds.includes('video') === false,
    '未接入视频协议的服务商不宣称支持视频', imageOnly.supportedKinds.join(','))
  const imageOnlyVideoError = await errorOf(() => appApi.providers.quickAddModel({
    presetId: 'openai-compatible-image',
    providerId: imageOnly.provider.id,
    modelId: 'custom-video-model',
    kind: 'video',
    source: 'manual',
  }))
  ok(imageOnlyVideoError?.code === 'providerVideoUnsupported',
    '未接入视频协议的服务商明确拒绝视频模型', imageOnlyVideoError?.code)

  const prepareFail = await appApi.providers.quickPrepare({
    presetId: 'aliyun-image',
    name: 'U13-04 prepare 失败',
    apiKey: SECRET,
    baseUrl: base('bad'),
    timeoutMs: 5000,
  })
  ok(prepareFail.ok === false && prepareFail.status === 'connection_failed', '连接失败返回 connection_failed')
  ok(prepareFail.models.length === 0 && prepareFail.provider.modelCount === 0,
    '连接失败不列模型、不添加模型')
  ok(Boolean(prepareFail.reason) && !/\bHTTP\b|\b401\b/i.test(prepareFail.reason ?? ''),
    '失败原因仍是一句人话', prepareFail.reason)

  head('⑩b 只有视频模型时仍可刷新模型列表（详情刷新 / 添加模型获取列表）')
  const videoOnly = await appApi.providers.quickPrepare({
    presetId: 'doubao-ark-image',
    name: 'U13-04 豆包纯视频服务商',
    apiKey: SECRET,
    baseUrl: base('known'),
    timeoutMs: 5000,
  })
  ok(videoOnly.ok === true && videoOnly.supportedKinds.includes('video'), '纯视频服务商连接成功')
  const videoOnlyAdd = await appApi.providers.quickAddModel({
    presetId: 'doubao-ark-image',
    providerId: videoOnly.provider.id,
    modelId: 'doubao-seedance-2-0-260128',
    kind: 'video',
    source: 'remote',
  })
  ok(videoOnlyAdd.ok === true && videoOnlyAdd.model?.kind === 'video', '该服务商只添加视频模型')
  const videoOnlyList = await appApi.providers.listModels({ providerId: videoOnly.provider.id })
  ok(videoOnlyList.supported === true && videoOnlyList.models.length > 0,
    '只有视频模型时仍能刷新模型列表',
    `${videoOnlyList.supported}/${videoOnlyList.models.length}/${videoOnlyList.message}`)
  ok(videoOnlyList.models.some((m) => m.modelId === 'doubao-seedance-2-0-260128' && m.configured === true),
    '刷新列表能标出已配置的视频模型')
  const videoOnlyDetail = await appApi.providers.detail({ providerId: videoOnly.provider.id })
  ok(videoOnlyDetail.models.length === 1 && videoOnlyDetail.models[0].kind === 'video',
    '纯视频服务商详情可读')
  const mixedList = await appApi.providers.listModels({ providerId: prepared.provider.id })
  ok(mixedList.supported === true && mixedList.models.length > 0,
    '图片与视频混合服务商也能拉取模型列表')

  // -------------------------------------------------------------------------
  // ⑪ 界面 / IPC 静态断言
  // -------------------------------------------------------------------------
  head('⑪ 界面：首屏卡片、高级折叠、模型选择、两阶段 IPC 注册')
  const quickUi = read(join(RENDERER, 'ProviderQuickAdd.tsx'))
  ok(/PROVIDER_PRESETS\.map/.test(quickUi) && /provider-preset-card/.test(quickUi),
    '首屏渲染预设卡片')
  ok(/step === 'pick'/.test(quickUi), '首屏是选择步骤')
  ok(/presetText\(preset, 'name'\)/.test(quickUi)
    && !/title\.form',\s*\{\s*name:\s*preset\?\.name/.test(quickUi),
  '快速配置标题按当前语言显示预设名')
  ok(/step === 'models'/.test(quickUi) && /quickPrepare/.test(quickUi) && /quickAddModel/.test(quickUi),
    '连接后进入模型选择并调用两阶段接口')
  ok(/<details[\s\S]*高级配置/.test(quickUi), '高级配置折叠存在')
  const advancedAt = quickUi.indexOf('高级配置（接口地址')
  ok(advancedAt >= 0, '高级配置折叠标题已去除服务商类型')
  ok(!/PROVIDER_TYPE_OPTIONS/.test(quickUi), '快速配置不再暴露技术适配器类型下拉')
  ok(/连接并获取模型/.test(quickUi), '主按钮文案正确')
  ok(/settings\.providerQuickAdd\.models\.kindLabel/.test(quickUi)
    && /settings\.providerQuickAdd\.models\.manualOption/.test(quickUi)
    && /supportedKinds/.test(quickUi)
    && /manualModelId/.test(quickUi),
  '模型选择支持图片 / 视频类型与手动填写模型 ID')
  ok(/settings\.providerQuickAdd\.models\.unknownKindHint/.test(quickUi),
    '服务商未返回类型时要求用户显式选择类型')
  ok(/matchModelCapabilities/.test(quickUi)
    && /settings\.providerQuickAdd\.capabilities\.fromFamily/.test(quickUi)
    && /capabilitySource/.test(quickUi)
    && /settings\.providerQuickAdd\.result\.familyReview/.test(quickUi),
  '快速配置显示自动能力来源与系列模板核对提示')
  ok(/settings\.providerQuickAdd\.capabilities\.fromProvider/.test(quickUi),
    '快速配置支持服务商能力元数据来源')
  const modelUi = read(join(RENDERER, 'ModelApiSettings.tsx'))
  ok(/ProviderQuickAdd/.test(modelUi), '设置页挂载快速配置')
  ok(/setQuickAddOpen\(true\)/.test(modelUi), '「添加服务商」打开快速配置')
  ok(!/\+ 添加服务商[\s\S]{0,120}setProviderEditor\(\{ mode: 'create'/.test(modelUi),
    '「添加服务商」不再直接打开完整表单')
    ok(/openAdvancedFromQuick/.test(modelUi) && /mode: 'edit'/.test(modelUi),
      '编辑已有服务商仍进入高级表单')
  ok(/models\.createAuto/.test(modelUi) && /addedAutoPreset/.test(modelUi)
    && !/setCapEditor\(created\)/.test(modelUi),
    '添加模型自动匹配能力且不再强制打开手动能力编辑')
  ok(/remote\.category === 'empty'/.test(modelUi) && /remote\.category === 'ok'/.test(modelUi),
    '模型列表按结果分类展示空态 / 提示颜色')
  ok(/settings\.modelApi\.editor\.intro/.test(modelUi) && /baseUrlError/.test(modelUi)
    && /settings\.modelApi\.editor\.apiKeyInvalid/.test(modelUi),
  '自定义服务商弹窗提供说明并校验地址 / Key')
  ok(/capabilitySourceProvider/.test(modelUi), '远程模型列表展示服务商能力标记')
  ok(/providers\.quickPrepare/.test(quickUi) && /providers\.quickAddModel/.test(quickUi),
    '界面调用 providers.quickPrepare / quickAddModel')
  const handlers = read(join(SRC, 'main', 'handlers.ts'))
  ok(/'providers\.quickPrepare'/.test(handlers) && /'providers\.quickAddModel'/.test(handlers),
    'IPC 已注册两阶段快速配置接口')
    ok(/'providers\.quickConnect'/.test(handlers), '兼容的 quickConnect 入口仍保留')
    ok(/'models\.createAuto'/.test(handlers), 'IPC 已注册 models.createAuto')
  const presetsSource = read(join(SRC, 'shared', 'provider-presets.ts'))
  ok(presetsSource.includes('https://ark.cn-beijing.volces.com/api/v3'), '豆包地址写在预设注册表')
} finally {
  try { await new Promise((resolvePromise) => server.close(resolvePromise)) } catch { /* ignore */ }
  try { closeAllSessions() } catch { /* ignore */ }
  try { resetSecretStore() } catch { /* ignore */ }
  try { setDpapiBackendForTest(null) } catch { /* ignore */ }
  for (const d of [DATA, DOCS]) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— U13-04 服务商快速配置（预设 / 三屏 / 自动就绪 / 高级折叠）')
