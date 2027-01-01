#!/usr/bin/env node
/**
 * U13-03 服务商详情抽屉验收。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/u13-03-provider-detail-test.mjs
 *
 * 两层验证（不开窗口）：
 *   ① 数据面：`providers.detail` 返回抽屉需要的全部字段（Key 状态只给掩码、模型数、最近测试、
 *      默认模型引用、能力摘要），且不泄露 Key 明文；
 *   ② 界面（静态）：服务商卡片主操作是「管理」；详情用 UI-15 Drawer（complex 480）承载
 *      A 基本信息 / B Key 状态 / C 连接状态 / D 模型与能力 / E 操作；编辑、测试、删除入口都在抽屉里。
 */

import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const SRC = join(APP, 'src', 'renderer', 'src')
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const CACHE = join(APP, '.cache')
const DATA = join(CACHE, `u13-03-data-${STAMP}`)
const DOCS = join(CACHE, `u13-03-docs-${STAMP}`)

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

for (const d of [DATA, DOCS]) rmSync(d, { recursive: true, force: true })
mkdirSync(DATA, { recursive: true })
mkdirSync(DOCS, { recursive: true })

const { setAppMeta } = await import(pathToFileURL(join(APP, 'src/main/app-meta.ts')).href)
setAppMeta({ name: 'u13-03-test', version: '1.0.0-test', dataDir: DATA, documentsDir: DOCS })
const { appApi, closeAllSessions } = await import(pathToFileURL(join(APP, 'src/main/api/index.ts')).href)
const { getSecretStore, resetSecretStore } = await import(pathToFileURL(join(APP, 'src/main/secrets/store.ts')).href)
const { isDpapiAvailable, setDpapiBackendForTest } = await import(pathToFileURL(join(APP, 'src/main/secrets/dpapi.ts')).href)

// 受限沙箱里 Node 启动不了 PowerShell，DPAPI 探测会失败。与 ui13-14-test 同一模式：
// 真实可用就走 DPAPI；不可用就注入可逆测试后端，只验证「Key 不进 providers.json / 详情只有掩码」。
if (!(await isDpapiAvailable())) {
  setDpapiBackendForTest({
    async protect(plain) { return 'test-cipher:' + Buffer.from(plain, 'utf8').toString('base64') },
    async unprotect(cipher) {
      if (!String(cipher).startsWith('test-cipher:')) throw new Error('bad test cipher')
      return Buffer.from(String(cipher).slice('test-cipher:'.length), 'base64').toString('utf8')
    },
  })
}

const SECRET = 'sk-u13-03-DETAIL-8f3a1c'

try {
  head('① 详情数据面：抽屉需要的字段一次拿全，Key 仍只有掩码')
  const provider = await appApi.providers.create({
    name: 'U13-03 详情服务商',
    type: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:9/v1',
    authType: 'bearer',
    apiKey: SECRET,
    timeoutMs: 42000,
  })
  ok(provider.hasApiKey === true, '新建服务商 → 已配置 Key')
  ok(provider.apiKeyMasked === '••••••••', 'Key 只回掩码', String(provider.apiKeyMasked))

  const imageModel = await appApi.providers.createModel({
    providerId: provider.id,
    modelId: 'detail-image',
    displayName: '详情图片模型',
    kind: 'image',
    capabilities: { textToImage: true, imageToImage: true, candidateCount: 1 },
  })
  const videoModel = await appApi.providers.createModel({
    providerId: provider.id,
    modelId: 'detail-video',
    displayName: '详情视频模型',
    kind: 'video',
    capabilities: { textToVideo: true, durationsSec: [5], candidateCount: 1 },
  })
  await appApi.providers.verifyModel({ providerId: provider.id, modelId: imageModel.modelId })
  await appApi.providers.setDefaultModel({
    kind: 'image',
    ref: { providerId: provider.id, modelId: imageModel.modelId },
  })

  const detail = await appApi.providers.detail({ providerId: provider.id })
  ok(detail.provider.id === provider.id, '详情返回同一服务商')
  ok(detail.provider.modelCount === 2, '模型数 = 2', String(detail.provider.modelCount))
  ok(detail.models.length === 2, '详情带回该服务商全部模型', String(detail.models.length))
  ok(detail.models.every((m) => m.providerId === provider.id), '不会混进别的服务商的模型')
  ok(detail.models.every((m) => Array.isArray(m.capabilitySummary)), '每个模型都带能力摘要')
  ok(detail.models.find((m) => m.modelId === imageModel.modelId)?.capabilityVerified === true,
    '已验证能力带回 verified 标记')
  ok(detail.models.find((m) => m.modelId === videoModel.modelId)?.kind === 'video', '模型类型带回')
  ok(detail.provider.credentialStatus === 'configured', 'Key 状态 = configured')
  ok(detail.provider.lastTest === null, '没测过时 lastTest 为 null（界面显示「未测试」）')
  ok(typeof detail.provider.createdAt === 'number' && typeof detail.provider.updatedAt === 'number',
    '详情带配置时间 / 最近修改时间')
  ok(detail.provider.timeoutMs === 42000, '超时值带回', String(detail.provider.timeoutMs))
  ok(!JSON.stringify(detail).includes(SECRET), '详情响应里没有 Key 明文')

  const defaults = await appApi.providers.defaults()
  ok(defaults.image?.providerId === provider.id && defaults.image.modelId === imageModel.modelId,
    '抽屉可据此标出「默认图片模型所属」')
  ok(defaults.video === null, '视频默认未设置')
  ok(getSecretStore().has(provider.credentialRef), 'Key 在凭据库，不在 providers.json')

  // 连接测试后 lastTest 有值（抽屉 C 区要用）
  const tested = await appApi.providers.testConnection({ providerId: provider.id })
  const afterTest = (await appApi.providers.detail({ providerId: provider.id })).provider
  ok(tested.ok === false && tested.category === 'network', '连不上 → 分类 network', tested.category)
  ok(afterTest.lastTest !== null && afterTest.lastTest.ok === false, '最近测试结果被记录')
  ok(typeof afterTest.lastTest.latencyMs === 'number' && afterTest.lastTest.message.length > 0,
    '最近测试带耗时与原因')

  head('② 界面（静态）：卡片「管理」→ Drawer 承载 A–E，编辑/测试/删除都在抽屉里')
  const ui = read(join(SRC, 'ModelApiSettings.tsx'))
  ok(/from '\.\/ui'/.test(ui), '从 ui/ 导入通用组件')
  ok(/\bDrawer\b/.test(ui), '使用 UI-15 Drawer')
  ok(/<Drawer[\s\S]{0,120}size="complex"/.test(ui), '抽屉宽度 = 复杂档（480）')
  ok(/ariaLabel=\{`服务商详情：/.test(ui), '抽屉有可读的 aria-label')
  ok(/onClose=\{onClose\}/.test(ui), '抽屉可关闭（Esc / 关闭按钮由 Drawer 负责）')
  ok(/setDetailId\(p\.id\)/.test(ui), '卡片主操作打开详情抽屉')
  ok(/>\s*管理\s*</.test(ui), '卡片主操作文案是「管理」')

  // A–E 五个分区
  for (const marker of ['A · 基本信息', 'B · 密钥状态', 'C · 连接状态', 'D · 模型（', 'E · 操作']) {
    ok(ui.includes(marker), `抽屉含分区「${marker}」`)
  }
  // 要求展示的信息
  ok(/provider\.modelCount|models\.length/.test(ui) && /模型（\{models\.length\} 个）/.test(ui), '展示模型数与模型列表')
  ok(/lastTest/.test(ui) && /formatTime\(last\.at\)/.test(ui), '展示最近测试（时间 / 成败 / 分类 / 耗时）')
  ok(/credentialText\(provider\)/.test(ui) && /CREDENTIAL_LABEL\[provider\.credentialStatus\]/.test(ui),
    '展示 Key 状态（已配置 + 掩码 / 未配置 / 读取失败）')
  ok(/defaults\?\.image\?\.providerId === provider\.id/.test(ui)
    && /defaults\?\.video\?\.providerId === provider\.id/.test(ui), '展示默认模型归属')
  ok(/capabilitySummary/.test(ui) && /capabilityVerified/.test(ui), '展示每个模型的能力与验证状态')
  ok(/provider\.statusLabel/.test(ui) && /PROVIDER_TAG\[provider\.status\]/.test(ui), '展示连接状态')
  ok(/baseUrlMasked/.test(ui), 'API 地址只展示掩码')
  ok(!/provider\.baseUrl\b/.test(ui), '界面不直接用未脱敏的 baseUrl')
  // 操作入口
  ok(/onEdit/.test(ui) && /setProviderEditor\(\{ mode: 'edit', provider \}\)/.test(ui), '抽屉内有编辑入口')
  ok(/onDelete/.test(ui) && /setRemoveAsk\(\{ kind: 'provider', provider \}\)/.test(ui), '抽屉内有删除入口')
  ok(/testProvider\(detailProvider\)/.test(ui), '抽屉内可测试连接')
  ok(/测试连接[\s\S]{0,400}编辑配置[\s\S]{0,400}删除服务商/.test(ui), 'E 区操作顺序：测试 / 编辑 / 删除')
  // 卡片不再直接放编辑 / 测试 / 删除
    const cardBlock = ui.slice(ui.indexOf('providers.map'), ui.indexOf('settings.modelApi.models.title'))
  ok(!/>\s*测试连接\s*</.test(cardBlock), '卡片里不再直接放「测试连接」')
  ok(!/>\s*删除\s*</.test(cardBlock), '卡片里不再直接放「删除」')
  ok(!/setProviderEditor\(\{ mode: 'edit', provider: p \}\)/.test(cardBlock), '卡片里不再直接放「编辑」')
  // 抽屉在删除后自动关闭
  ok(/setDetailId\(null\)/.test(ui), '编辑 / 删除 / 关闭时抽屉会收起，避免两个浮层抢 Esc')

  const css = read(join(SRC, 'settings-page.css'))
  ok(/\.st-detail-section/.test(css) && /\.st-detail-title/.test(css), '抽屉分区有样式')
  ok(!/#[0-9a-fA-F]{3,8}\b/.test(css.slice(css.indexOf('.st-detail-section'))), '抽屉样式只引用令牌，无硬编码颜色')

  // U15-02：本页不再有 legacy 控件
  ok(!/<button\b[^>]*className="[^"]*\b(?:ui-btn|primary|ghost|danger)\b/.test(ui), '不残留 legacy 按钮类')
  ok(!/<(?:input|select)\b[^>]*className="[^"]*\b(?:ui-input|ui-select)\b/.test(ui), '不残留 legacy 输入/下拉')
} finally {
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
console.log('✅ PASS —— U13-03 服务商详情抽屉（A–E 信息 + 管理入口 + 编辑/删除）')
