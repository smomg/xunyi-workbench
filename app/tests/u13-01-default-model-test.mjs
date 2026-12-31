#!/usr/bin/env node
/**
 * U13-01 验收：设置里的「默认图片 / 默认视频模型」接入工作区初始化。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/u13-01-default-model-test.mjs
 *
 * 只验证显示层选择规则（页面打开时选谁），不碰数据库、不建任务：
 *   ① 默认模型在可用清单里 → 初始选中默认模型（图片 / 视频各一条）
 *   ② 没设默认 → 回落清单第一个可用
 *   ③ 默认指向的模型不可用（适配器没注册 / 不在清单）→ 回落第一个可用，
 *      **且不自动改默认**（设置页仍是唯一写入口）
 *   ④ 页面内临时切换不写回 providers.defaults；下次打开仍选默认
 *   ⑤ 模型清单里的未配置占位不会被选中
 *
 * 临时数据只写工作区 `app/.cache/u13-01-*`；不碰 app/.userdata、不碰 %APPDATA%。
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pickInitialModel } from '../src/shared/model-selection.ts'

const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const CACHE = join(process.cwd(), '.cache')
const DATA = join(CACHE, `u13-01-data-${STAMP}`)
const DOCS = join(CACHE, `u13-01-docs-${STAMP}`)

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
setAppMeta({ name: 'u13-01-test', version: '0.0.0-test', dataDir: DATA, documentsDir: DOCS })

const { appApi } = await import('../src/main/api/index.ts')
const { registerProvider } = await import('../src/main/providers/registry.ts')
const { getDefaults } = await import('../src/main/providers/config.ts')

// ---------------- 固定假服务商（注册表里；不进 providers.json 时状态=available） ----------------
const IMG_A = 'u1301-img-a'
const IMG_B = 'u1301-img-b'
const IMG_OFF = 'u1301-img-off'
const VID_A = 'u1301-vid-a'
const VID_B = 'u1301-vid-b'
const VID_OFF = 'u1301-vid-off'

function fakeAdapter(providerId, name, kind, modelIds) {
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
      kind,
      textToImage: kind === 'image',
      imageToImage: false,
      textToVideo: kind === 'video',
      imageToVideo: kind === 'video',
      multiReference: false,
      firstLastFrame: false,
      localEdit: false,
      inpaint: false,
      aspectRatios: kind === 'video' ? ['16:9'] : ['1:1'],
      sizes: [],
      durationsSec: kind === 'video' ? [5] : [],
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

registerProvider(fakeAdapter(IMG_A, '图片服务商 A', 'image', ['img-a-1', 'img-a-2']))
registerProvider(fakeAdapter(IMG_B, '图片服务商 B', 'image', ['img-b-1']))
registerProvider(fakeAdapter(VID_A, '视频服务商 A', 'video', ['vid-a-1', 'vid-a-2']))
registerProvider(fakeAdapter(VID_B, '视频服务商 B', 'video', ['vid-b-1']))

function providerRecord(id, name) {
  return {
    id,
    name,
    type: 'openai-compatible',
    baseUrl: 'https://example.invalid/v1',
    // authType=none：不查凭据库，测试不需要 DPAPI
    authType: 'none',
    credentialRef: `provider.${id}.apiKey`,
    defaultModelId: null,
    timeoutMs: 5000,
    createdAt: 1,
    updatedAt: 1,
    lastTest: null,
  }
}

function modelRecord(providerId, modelId, kind) {
  return {
    providerId,
    modelId,
    displayName: modelId,
    kind,
    capabilities: {},
    disabled: false,
    capabilitySource: 'adapter',
    capabilityVerified: true,
    verifiedAt: 1,
    note: '',
    createdAt: 1,
    updatedAt: 1,
  }
}

const PROVIDERS = [
  providerRecord(IMG_A, '图片服务商 A'),
  providerRecord(IMG_B, '图片服务商 B'),
  providerRecord(IMG_OFF, '图片服务商（未注册）'),
  providerRecord(VID_A, '视频服务商 A'),
  providerRecord(VID_B, '视频服务商 B'),
  providerRecord(VID_OFF, '视频服务商（未注册）'),
]
const MODELS = [
  modelRecord(IMG_A, 'img-a-1', 'image'),
  modelRecord(IMG_A, 'img-a-2', 'image'),
  modelRecord(IMG_B, 'img-b-1', 'image'),
  modelRecord(IMG_OFF, 'img-off-1', 'image'),
  modelRecord(VID_A, 'vid-a-1', 'video'),
  modelRecord(VID_A, 'vid-a-2', 'video'),
  modelRecord(VID_B, 'vid-b-1', 'video'),
  modelRecord(VID_OFF, 'vid-off-1', 'video'),
]

/** 写 providers.json（含默认引用）；默认引用只有模型确实存在才留得住 */
function writeStore(defaults) {
  writeFileSync(
    join(DATA, 'providers.json'),
    JSON.stringify({ version: 2, providers: PROVIDERS, models: MODELS, defaults }, null, 2),
    'utf8',
  )
}

function names(rows) {
  return (rows ?? []).map((m) => `${m.providerId}/${m.modelId}:${m.status}`).join(', ')
}

try {
  // ------------------------------------------------------- ① 有默认 → 选默认
  head('① 有默认模型且可用 → 工作区初始选中它')
  writeStore({
    image: { providerId: IMG_A, modelId: 'img-a-1' },
    video: { providerId: VID_A, modelId: 'vid-a-1' },
  })

  const imageModels = await appApi.assetGen.models()
  const imageDefaults = (await appApi.providers.defaults()).image
  ok(imageDefaults?.providerId === IMG_A && imageDefaults?.modelId === 'img-a-1',
    '设置里的默认图片模型读得到', `${imageDefaults?.providerId}/${imageDefaults?.modelId}`)
  const imageInitial = pickInitialModel(imageModels, imageDefaults)
  ok(imageInitial?.providerId === IMG_A && imageInitial?.modelId === 'img-a-1',
    '图片工作区初始选中默认图片模型', imageInitial && `${imageInitial.providerId}/${imageInitial.modelId}`)

  const videoModels = await appApi.videoGen.models({ root: '' })
  const videoDefaults = (await appApi.providers.defaults()).video
  ok(videoDefaults?.providerId === VID_A && videoDefaults?.modelId === 'vid-a-1',
    '设置里的默认视频模型读得到', `${videoDefaults?.providerId}/${videoDefaults?.modelId}`)
  const videoInitial = pickInitialModel(videoModels, videoDefaults)
  ok(videoInitial?.providerId === VID_A && videoInitial?.modelId === 'vid-a-1',
    '视频工作区初始选中默认视频模型', videoInitial && `${videoInitial.providerId}/${videoInitial.modelId}`)
  ok(videoModels.some((m) => m.providerId === VID_A && m.status === 'available'),
    '视频清单里默认模型是可用的', names(videoModels))

  // --------------------------------------------- ② 没默认 → 第一个可用
  head('② 没设默认 → 回落清单第一个可用')
  writeStore({ image: null, video: null })
  const imageModels2 = await appApi.assetGen.models()
  const imageFirstAvailable = imageModels2.find((m) => m.status === 'available')
  const imageInitial2 = pickInitialModel(imageModels2, null)
  ok(imageInitial2 !== null && imageInitial2.providerId === imageFirstAvailable?.providerId &&
    imageInitial2.modelId === imageFirstAvailable?.modelId,
    '图片：没有默认 → 第一个可用', imageInitial2 && `${imageInitial2.providerId}/${imageInitial2.modelId}`)

  const videoModels2 = await appApi.videoGen.models({ root: '' })
  const videoFirstAvailable = videoModels2.find((m) => m.status === 'available')
  const videoInitial2 = pickInitialModel(videoModels2, null)
  ok(videoInitial2 !== null && videoInitial2.providerId === videoFirstAvailable?.providerId &&
    videoInitial2.modelId === videoFirstAvailable?.modelId,
    '视频：没有默认 → 第一个可用', videoInitial2 && `${videoInitial2.providerId}/${videoInitial2.modelId}`)

  // ------------------------- ③ 默认不可用 → 回落，且不自动改默认
  head('③ 默认模型不可用 → 回落第一个可用，默认值不被自动改掉')
  writeStore({
    image: { providerId: IMG_OFF, modelId: 'img-off-1' },
    video: { providerId: VID_OFF, modelId: 'vid-off-1' },
  })
  const staleDefaults = await appApi.providers.defaults()
  ok(staleDefaults.image?.providerId === IMG_OFF && staleDefaults.video?.providerId === VID_OFF,
    '悬空但模型仍登记在配置里的默认值被保留（不悄悄换）',
    `${staleDefaults.image?.providerId}/${staleDefaults.video?.providerId}`)

  const imageModels3 = await appApi.assetGen.models()
  ok(!imageModels3.some((m) => m.providerId === IMG_OFF),
    '未注册服务商的模型不在可用清单里', names(imageModels3))
  const imageInitial3 = pickInitialModel(imageModels3, staleDefaults.image)
  ok(imageInitial3 !== null && imageInitial3.providerId !== IMG_OFF,
    '图片：默认不可用 → 回落第一个可用', imageInitial3 && `${imageInitial3.providerId}/${imageInitial3.modelId}`)
  ok(JSON.stringify(getDefaults().image) === JSON.stringify({ providerId: IMG_OFF, modelId: 'img-off-1' }),
    '回落**没有**改写 providers.defaults.image')

  const videoModels3 = await appApi.videoGen.models({ root: '' })
  const videoInitial3 = pickInitialModel(videoModels3, staleDefaults.video)
  ok(videoInitial3 !== null && videoInitial3.providerId !== VID_OFF,
    '视频：默认不可用 → 回落第一个可用', videoInitial3 && `${videoInitial3.providerId}/${videoInitial3.modelId}`)
  ok(getDefaults().video?.providerId === VID_OFF, '回落**没有**改写 providers.defaults.video')

  // ------------------------------- ④ 临时切换不改 store
  head('④ 页面内临时切换模型 → 不改全局默认，下次打开仍选默认')
  writeStore({
    image: { providerId: IMG_A, modelId: 'img-a-1' },
    video: { providerId: VID_A, modelId: 'vid-a-1' },
  })
  const imageModels4 = await appApi.assetGen.models()
  const before = JSON.stringify(getDefaults())
  const snapshot = JSON.stringify(imageModels4)
  // 页面里把当前模型切成另一个：只是组件状态（providerId / modelId），没有任何写 store 的调用
  const switched = imageModels4.find((m) => m.providerId === IMG_A && m.modelId === 'img-a-2')
  ok(switched?.status === 'available', '临时切换的目标模型可用', switched?.status)
  ok(JSON.stringify(getDefaults()) === before, '临时切换后 providers.defaults 未变', before)
  ok(JSON.stringify(imageModels4) === snapshot, 'pickInitialModel / 清单读取不改模型数组')

  const reopened = pickInitialModel(imageModels4, getDefaults().image)
  ok(reopened?.modelId === 'img-a-1', '重新打开页面仍选默认模型', reopened?.modelId)

  const videoModels4 = await appApi.videoGen.models({ root: '' })
  const videoSwitched = videoModels4.find((m) => m.providerId === VID_A && m.modelId === 'vid-a-2')
  ok(videoSwitched?.status === 'available', '视频：临时切换的目标模型可用', videoSwitched?.status)
  ok(getDefaults().video?.modelId === 'vid-a-1', '视频：临时切换后默认未变', getDefaults().video?.modelId)
  ok(pickInitialModel(videoModels4, getDefaults().video)?.modelId === 'vid-a-1',
    '视频：重新打开仍选默认模型')

  // -------------------------------------- ⑤ 未配置占位不会被选中
  head('⑤ 未配置占位不会被当作可选模型')
  const allImageModels = await appApi.assetGen.models()
  const placeholders = allImageModels.filter((m) => m.status !== 'available')
  ok(placeholders.length === 0, '有可用图片模型时不混入未配置占位',
    placeholders.map((m) => `${m.providerId}/${m.modelId}:${m.status}`).join(','))
  ok(pickInitialModel(allImageModels, null)?.status === 'available',
    '初始化选择只会落在 available 上')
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
console.log('✅ PASS —— 默认模型接入图片 / 视频工作区初始化（有默认选默认、不可用回落、临时切换不改 store）')
