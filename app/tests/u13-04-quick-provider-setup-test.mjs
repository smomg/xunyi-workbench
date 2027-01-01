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
    p.knownModels.every((m) => m.kind === 'image' && m.modelId),
    `预设 ${p.id} 已知模型都是图片`,
  )
  if (p.defaultImageModel) {
    ok(
      p.knownModels.some((m) => m.modelId === p.defaultImageModel),
      `预设 ${p.id} 默认图片模型在已知模型里`,
      p.defaultImageModel,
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
ok(doubao?.defaultImageModel === null, '豆包不硬编码模型 ID', String(doubao?.defaultImageModel))
ok(/方舟控制台/.test(doubao?.docsHint ?? ''), '豆包提示从控制台复制模型 ID', doubao?.docsHint)

const local = getProviderPreset('local-openai-image')
ok(local?.baseUrl === 'http://127.0.0.1:11434/v1', '本地预设地址正确', local?.baseUrl)
ok(local?.authType === 'none', '本地预设 auth=none', local?.authType)

const aliyun = getProviderPreset('aliyun-image')
ok(aliyun?.providerType === 'openai-compatible', '阿里云预设走图片生成接入', aliyun?.providerType)
ok(aliyun?.defaultImageModel === 'qwen-image-3.0', '阿里云默认 Qwen Image 3.0', aliyun?.defaultImageModel)
ok(/^https:\/\/help\.aliyun\.com\//.test(aliyun?.docsUrl ?? ''), '阿里云预设提供获取 API Key 文档入口')
const minimax = getProviderPreset('minimax-image')
ok(minimax?.providerType === 'openai-compatible', 'MiniMax 预设走图片生成接入', minimax?.providerType)
ok(minimax?.defaultImageModel === 'MiniMax-H3-Image', 'MiniMax 默认 MiniMax H3 Image', minimax?.defaultImageModel)
ok(minimax?.baseUrl === 'https://api.minimax.cn/v1', 'MiniMax 中国区地址正确', minimax?.baseUrl)
const openaiCompat = getProviderPreset('openai-compatible-image')
ok(openaiCompat?.providerType === 'openai-compatible', 'OpenAI 兼容预设保留给海外 / 自建网关')
ok(openaiCompat?.defaultImageModel === 'gpt-image-1', 'OpenAI 兼容默认 GPT Image 1', openaiCompat?.defaultImageModel)
ok(/^https:\/\/platform\.openai\.com\//.test(openaiCompat?.docsUrl ?? ''), 'OpenAI 兼容预设提供获取 API Key 入口')
ok(getProviderPreset('vylai-image') === null, 'Vylai 已从新增入口移除')
ok(PROVIDER_PRESETS.length === 6
  && PROVIDER_PRESETS.at(-2)?.id === 'openai-compatible-image'
  && PROVIDER_PRESETS.at(-1)?.id === 'custom',
  '2 列网格下 OpenAI 兼容与自定义同排横向')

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

  // -------------------------------------------------------------------------
  // ⑧ 界面 / IPC 静态断言
  // -------------------------------------------------------------------------
  head('⑧ 界面：首屏卡片、高级折叠、编辑走高级表单、IPC 注册')
  const quickUi = read(join(RENDERER, 'ProviderQuickAdd.tsx'))
  ok(/PROVIDER_PRESETS\.map/.test(quickUi) && /provider-preset-card/.test(quickUi),
    '首屏渲染预设卡片')
  ok(/step === 'pick'/.test(quickUi), '首屏是选择步骤')
  ok(/<details[\s\S]*高级配置/.test(quickUi), '高级配置折叠存在')
  const advancedAt = quickUi.indexOf('高级配置（接口地址')
  ok(advancedAt >= 0, '高级配置折叠标题已去除服务商类型')
  ok(!/PROVIDER_TYPE_OPTIONS/.test(quickUi), '快速配置不再暴露技术适配器类型下拉')
  ok(/连接并获取模型/.test(quickUi), '主按钮文案正确')
  ok(/用这个模型完成/.test(quickUi) && /no_model/.test(quickUi), '识别不到模型时可就地补模型 ID')
  const modelUi = read(join(RENDERER, 'ModelApiSettings.tsx'))
  ok(/ProviderQuickAdd/.test(modelUi), '设置页挂载快速配置')
  ok(/setQuickAddOpen\(true\)/.test(modelUi), '「添加服务商」打开快速配置')
  ok(!/\+ 添加服务商[\s\S]{0,120}setProviderEditor\(\{ mode: 'create'/.test(modelUi),
    '「添加服务商」不再直接打开完整表单')
  ok(/openAdvancedFromQuick/.test(modelUi) && /mode: 'edit'/.test(modelUi),
    '编辑已有服务商仍进入高级表单')
  ok(/providers\.quickConnect/.test(quickUi), '界面调用 providers.quickConnect')
  const handlers = read(join(SRC, 'main', 'handlers.ts'))
  ok(/'providers\.quickConnect'/.test(handlers), 'IPC 已注册 providers.quickConnect')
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
