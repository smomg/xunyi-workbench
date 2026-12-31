#!/usr/bin/env node
/**
 * U09-01 验收：视频模型五态（可用 / 未配置 API / 配置错误 / 暂不可用 / 能力信息未知）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/u09-01-video-model-states-test.mjs
 *
 * 覆盖：
 *   ① videoModelStatusOf 纯映射：五态各一条 + 认证失败 / 服务商不可用 / 模型停用分支
 *   ② listVideoModels 集成：状态来自真实配置（providers.json / 暂停列表），不硬编码 available
 *   ③ 每条非 available 都有 reason（界面据此给「前往模型与 API 设置」入口）
 *   ④ 一条视频模型都没有时只给一条 notConfigured 占位，不按模型名编造清单
 *
 * 临时数据只写工作区 `app/.cache/u09-01-*`；不碰 app/.userdata、不碰 %APPDATA%。
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const CACHE = join(process.cwd(), '.cache')
const DATA = join(CACHE, `u09-01-data-${STAMP}`)
const DOCS = join(CACHE, `u09-01-docs-${STAMP}`)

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

rmSync(DATA, { recursive: true, force: true })
mkdirSync(DATA, { recursive: true })
mkdirSync(DOCS, { recursive: true })

const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'u09-01-test', version: '0.0.0-test', dataDir: DATA, documentsDir: DOCS })

const { appApi } = await import('../src/main/api/index.ts')
const { registerProvider, unregisterProvider } = await import('../src/main/providers/registry.ts')
const { pauseProvider } = await import('../src/main/settings/app-settings.ts')
const { videoModelStatusOf } = await import('../src/main/workbench/video-gen.ts')

// ---------------------------------------------------------------- 测试数据构造
function providerRecord(id, name, patch = {}) {
  return {
    id,
    name,
    type: 'openai-compatible',
    baseUrl: 'https://example.invalid/v1',
    authType: 'none',
    credentialRef: `provider.${id}.apiKey`,
    defaultModelId: null,
    timeoutMs: 5000,
    createdAt: 1,
    updatedAt: 1,
    lastTest: null,
    ...patch,
  }
}

function modelRecord(providerId, modelId, patch = {}) {
  return {
    providerId,
    modelId,
    displayName: modelId,
    kind: 'video',
    capabilities: {},
    disabled: false,
    capabilitySource: 'adapter',
    capabilityVerified: true,
    verifiedAt: 1,
    note: '',
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  }
}

function lastTestOf(category, message) {
  return { ok: false, category, message, latencyMs: 0, at: 1 }
}

function fakeVideoAdapter(providerId, name, modelIds) {
  return {
    providerId,
    getProviderInfo: () => ({
      providerId,
      name,
      protocol: 'mock',
      taskCapability: {
        asyncJob: true,
        query: true,
        cancel: false,
        idempotencyKey: false,
        queryByRequestId: false,
        resultRetentionMs: 3600000,
        costQuery: false,
      },
    }),
    getModelCapabilities: () => modelIds.map((modelId) => ({
      providerId,
      modelId,
      kind: 'video',
      textToImage: false,
      imageToImage: false,
      textToVideo: true,
      imageToVideo: true,
      multiReference: false,
      firstLastFrame: false,
      localEdit: false,
      inpaint: false,
      aspectRatios: ['16:9'],
      sizes: [],
      durationsSec: [5],
      resolutions: [],
      candidateCount: 1,
      audio: false,
      costEstimate: false,
    })),
    validateRequest: () => ({ ok: true }),
    submitJob: async () => ({ accepted: 'accepted', providerJobId: 'fake-1' }),
    queryJob: async () => ({ state: 'running', providerJobId: 'fake-1' }),
    cancelJob: async () => ({ cancelled: false }),
    fetchResult: async () => [],
    testConnection: async () => ({ ok: true }),
  }
}

const PROVIDER_OK = 'u0901-ok'
const PROVIDER_NO_KEY = 'u0901-no-key'
const PROVIDER_BAD_CFG = 'u0901-bad-cfg'
const PROVIDER_PAUSED = 'u0901-paused'
const PROVIDER_UNKNOWN = 'u0901-unknown'
const PROVIDER_DISABLED = 'u0901-disabled'

for (const [id, name] of [
  [PROVIDER_OK, '视频服务商（可用）'],
  [PROVIDER_NO_KEY, '视频服务商（缺 Key）'],
  [PROVIDER_BAD_CFG, '视频服务商（配置错误）'],
  [PROVIDER_PAUSED, '视频服务商（暂停）'],
  [PROVIDER_UNKNOWN, '视频服务商（能力未知）'],
  [PROVIDER_DISABLED, '视频服务商（模型停用）'],
]) {
  registerProvider(fakeVideoAdapter(id, name, [`${id}-video`]))
}

const PROVIDERS = [
  providerRecord(PROVIDER_OK, '视频服务商（可用）'),
  providerRecord(PROVIDER_NO_KEY, '视频服务商（缺 Key）', { authType: 'bearer' }),
  providerRecord(PROVIDER_BAD_CFG, '视频服务商（配置错误）', {
    lastTest: lastTestOf('network', '连接超时'),
  }),
  providerRecord(PROVIDER_PAUSED, '视频服务商（暂停）'),
  providerRecord(PROVIDER_UNKNOWN, '视频服务商（能力未知）'),
  providerRecord(PROVIDER_DISABLED, '视频服务商（模型停用）'),
]
const MODELS = [
  modelRecord(PROVIDER_OK, `${PROVIDER_OK}-video`),
  modelRecord(PROVIDER_NO_KEY, `${PROVIDER_NO_KEY}-video`),
  modelRecord(PROVIDER_BAD_CFG, `${PROVIDER_BAD_CFG}-video`),
  modelRecord(PROVIDER_PAUSED, `${PROVIDER_PAUSED}-video`),
  // 用户在设置里手填的能力，还没「校验能力」
  modelRecord(PROVIDER_UNKNOWN, `${PROVIDER_UNKNOWN}-video`, {
    capabilitySource: 'manual',
    capabilityVerified: false,
    verifiedAt: null,
  }),
  modelRecord(PROVIDER_DISABLED, `${PROVIDER_DISABLED}-video`, { disabled: true }),
]

function writeStore() {
  writeFileSync(
    join(DATA, 'providers.json'),
    JSON.stringify({ version: 2, providers: PROVIDERS, models: MODELS, defaults: { image: null, video: null } }, null, 2),
    'utf8',
  )
}

try {
  // ------------------------------------------- ① 纯映射：五态覆盖
  head('① videoModelStatusOf：五态映射（不读适配器、不猜模型名）')
  {
    const p = providerRecord('p', '服务商 P')
    const m = modelRecord('p', 'p-video')

    const available = videoModelStatusOf({ provider: p, model: m, hasApiKey: true, paused: false })
    ok(available.status === 'available' && available.reason === null,
      '可用：配置与凭据齐全 → available', available.status)

    const noKey = videoModelStatusOf({
      provider: providerRecord('p', '服务商 P', { authType: 'bearer' }),
      model: m,
      hasApiKey: false,
      paused: false,
    })
    ok(noKey.status === 'notConfigured' && String(noKey.reason).includes('API Key'),
      '未配置 API：有地址有模型但没 Key → notConfigured + reason', noKey.reason)

    const noRef = videoModelStatusOf({
      provider: providerRecord('p', '服务商 P', { authType: 'bearer', credentialRef: '' }),
      model: m,
      hasApiKey: false,
      paused: false,
    })
    ok(noRef.status === 'notConfigured' && String(noRef.reason).includes('凭据'),
      '未配置 API：缺凭据引用也算未配置', noRef.reason)

    const badCfg = videoModelStatusOf({
      provider: providerRecord('p', '服务商 P', { lastTest: lastTestOf('network', '连接超时') }),
      model: m,
      hasApiKey: true,
      paused: false,
    })
    ok(badCfg.status === 'configError' && String(badCfg.reason).includes('连接测试失败'),
      '配置错误：连接测试失败（非认证 / 非不可用）→ configError', badCfg.reason)

    const authFail = videoModelStatusOf({
      provider: providerRecord('p', '服务商 P', { authType: 'bearer', lastTest: lastTestOf('auth', '401') }),
      model: m,
      hasApiKey: false,
      paused: false,
    })
    ok(authFail.status === 'notConfigured', '认证失败仍归入未配置 API', authFail.status)

    const unavailable = videoModelStatusOf({
      provider: providerRecord('p', '服务商 P', { lastTest: lastTestOf('unavailable', '余额不足') }),
      model: m,
      hasApiKey: true,
      paused: false,
    })
    ok(unavailable.status === 'unavailable', '暂不可用：服务商侧不可用 → unavailable', unavailable.reason)

    const paused = videoModelStatusOf({ provider: p, model: m, hasApiKey: true, paused: true })
    ok(paused.status === 'unavailable' && String(paused.reason).includes('余额不足'),
      '暂不可用：因余额不足被暂停 → unavailable + reason', paused.reason)

    const disabled = videoModelStatusOf({
      provider: p,
      model: modelRecord('p', 'p-video', { disabled: true }),
      hasApiKey: true,
      paused: false,
    })
    ok(disabled.status === 'unavailable', '暂不可用：模型在设置里停用 → unavailable', disabled.reason)

    const unknown = videoModelStatusOf({
      provider: p,
      model: modelRecord('p', 'p-video', { capabilitySource: 'manual', capabilityVerified: false }),
      hasApiKey: true,
      paused: false,
    })
    ok(unknown.status === 'capabilityUnknown' && String(unknown.reason).includes('校验'),
      '能力未知：手填能力未校验 → capabilityUnknown + reason', unknown.reason)

    const noRecord = videoModelStatusOf({ provider: null, model: null, hasApiKey: false, paused: false })
    ok(noRecord.status === 'available',
      '程序内注册（providers.json 无记录）的内置 / 测试适配器视为可用', noRecord.status)

    const badUrl = videoModelStatusOf({
      provider: providerRecord('p', '服务商 P', { baseUrl: '' }),
      model: m,
      hasApiKey: true,
      paused: false,
    })
    ok(badUrl.status === 'configError' && String(badUrl.reason).includes('接口地址'),
      '配置错误：没填接口地址 → configError', badUrl.reason)
  }

  // --------------------------------------- ② 集成：真实配置 → 真实状态
  head('② listVideoModels：状态来自 providers.json / 暂停列表，不硬编码 available')
  writeStore()
  pauseProvider(PROVIDER_PAUSED)

  const models = await appApi.videoGen.models({ root: '' })
  const stateOf = (providerId) => models.find((m) => m.providerId === providerId)
  const byName = (id) => `${stateOf(id)?.status ?? '(缺)'}${stateOf(id)?.reason ? '｜' + stateOf(id).reason : ''}`

  ok(stateOf(PROVIDER_OK)?.status === 'available', '可用 → available', byName(PROVIDER_OK))
  ok(stateOf(PROVIDER_OK)?.reason === null, '可用时 reason 为 null')
  ok(stateOf(PROVIDER_NO_KEY)?.status === 'notConfigured', '未配置 API → notConfigured', byName(PROVIDER_NO_KEY))
  ok(stateOf(PROVIDER_BAD_CFG)?.status === 'configError', '配置错误 → configError', byName(PROVIDER_BAD_CFG))
  ok(stateOf(PROVIDER_PAUSED)?.status === 'unavailable', '暂不可用（暂停）→ unavailable', byName(PROVIDER_PAUSED))
  ok(stateOf(PROVIDER_UNKNOWN)?.status === 'capabilityUnknown',
    '能力未知 → capabilityUnknown', byName(PROVIDER_UNKNOWN))
  ok(stateOf(PROVIDER_DISABLED)?.status === 'unavailable', '模型停用 → unavailable', byName(PROVIDER_DISABLED))

  const statuses = new Set(models.map((m) => m.status))
  ok(['available', 'notConfigured', 'configError', 'unavailable', 'capabilityUnknown']
    .every((s) => statuses.has(s)), '五态在同一次模型清单里都出现了', [...statuses].join('/'))

  ok(models.every((m) => m.status === 'available' ? m.reason === null : Boolean(m.reason)),
    '每个非 available 的模型都带 reason（界面据此给设置入口）')
  ok(models.filter((m) => m.status !== 'available')
    .every((m) => typeof m.reason === 'string' && m.reason.length > 0),
    '非 available 的 reason 都是非空字符串')

  const okOption = stateOf(PROVIDER_OK)
  ok(okOption?.durationsSec.join('/') === '5' && okOption?.supportsAudio === false,
    '可用模型的能力字段仍来自适配器登记', `${okOption?.durationsSec.join('/')}/${okOption?.supportsAudio}`)
  console.log('  ℹ 状态文本：' + [
    PROVIDER_OK, PROVIDER_NO_KEY, PROVIDER_BAD_CFG, PROVIDER_PAUSED, PROVIDER_UNKNOWN, PROVIDER_DISABLED,
  ].map((id) => `${id}=${stateOf(id)?.status}`).join(' · '))

  // ------------------------------- ③ 一条模型都没有 → 单条未配置占位
  head('③ 没有任何视频模型 → 只给一条 notConfigured 占位（不按模型名编造）')
  for (const id of [
    'mock', PROVIDER_OK, PROVIDER_NO_KEY, PROVIDER_BAD_CFG, PROVIDER_PAUSED, PROVIDER_UNKNOWN, PROVIDER_DISABLED,
  ]) {
    unregisterProvider(id)
  }
  writeFileSync(
    join(DATA, 'providers.json'),
    JSON.stringify({ version: 2, providers: [], models: [], defaults: { image: null, video: null } }, null, 2),
    'utf8',
  )
  const empty = await appApi.videoGen.models({ root: '' })
  ok(empty.length === 1, '只有一条占位', String(empty.length))
  ok(empty[0]?.status === 'notConfigured', '占位状态 = notConfigured', empty[0]?.status)
  ok(Boolean(empty[0]?.reason), '占位带 reason', empty[0]?.reason)
  ok(empty[0]?.modelId === '', '占位不带编造的模型名', JSON.stringify(empty[0]?.modelId))
} catch (e) {
  fails.push('未捕获异常')
  console.log(`  ❌ 未捕获异常：${e?.stack ?? e}`)
} finally {
  rmSync(DATA, { recursive: true, force: true })
  rmSync(DOCS, { recursive: true, force: true })
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length > 0) {
  console.log(`失败项：${fails.join('、')}`)
  process.exit(1)
}
console.log('✅ PASS —— 视频模型五态（可用 / 未配置 API / 配置错误 / 暂不可用 / 能力未知）真实接线')
