#!/usr/bin/env node
/**
 * U13-02 API Key 控件验收（显示/隐藏、从剪贴板粘贴、清空确认；清空后 hasApiKey=false）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/u13-02-api-key-control-test.mjs
 *
 * 主进程侧（appApi）：
 *   ① 清空 = 删 SecretStore 条目 + 记日志（不含值）→ hasApiKey=false / apiKeyMasked=null
 *   ② 清空只影响 Key，不动 providers.json 其余字段与凭据引用
 *   ③ 清空后还能继续保存配置（保存不把 Key 悄悄写回），重新设置 Key 才恢复「已配置」
 *   ④ 无需认证的服务商没有可清空的 Key
 * 界面侧（静态检查，不需要浏览器）：
 *   ⑤ 显示/隐藏切换、从剪贴板粘贴、清空需确认；明文从不回显、不写日志
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const CACHE = join(process.cwd(), '.cache')
const DATA = join(CACHE, `u13-02-data-${STAMP}`)
const DOCS = join(CACHE, `u13-02-docs-${STAMP}`)
const SRC = join(process.cwd(), 'src', 'renderer', 'src')

const SECRET = 'sk-u13-02-SECRET-5a1d9e'
const SECRET2 = 'sk-u13-02-ROTATED-77c2'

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

function walkFiles(root) {
  const out = []
  if (!existsSync(root)) return out
  const stack = [root]
  while (stack.length > 0) {
    const cur = stack.pop()
    for (const name of readdirSync(cur)) {
      const full = join(cur, name)
      const st = statSync(full)
      if (st.isDirectory()) stack.push(full)
      else if (st.isFile()) out.push(full)
    }
  }
  return out
}

for (const d of [DATA, DOCS]) rmSync(d, { recursive: true, force: true })
mkdirSync(DATA, { recursive: true })
mkdirSync(DOCS, { recursive: true })

const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'u13-02-test', version: '1.2.3-test', dataDir: DATA, documentsDir: DOCS })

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
  console.log('  ⚠ 当前环境 DPAPI 不可用（沙箱禁止 spawn PowerShell），凭据链路使用可逆测试后端')
}

try {
  head('① 清空 API Key：删凭据、回状态、记日志（不含值）')
  const provider = await appApi.providers.create({
    name: 'U13-02 服务商',
    type: 'openai-compatible',
    baseUrl: 'https://example.invalid/v1',
    authType: 'bearer',
    apiKey: SECRET,
    timeoutMs: 5000,
  })
  ok(provider.hasApiKey === true && provider.credentialStatus === 'configured', '初始状态 = 已配置')
  ok(getSecretStore().has(provider.credentialRef), '凭据库里有条目', provider.credentialRef)
  ok(provider.apiKeyMasked === '••••••••', '界面只拿到掩码', provider.apiKeyMasked)
  ok(!provider.apiKeyMasked.includes(SECRET.slice(-6)), '掩码不含 Key 片段', provider.apiKeyMasked)

  const cleared = await appApi.providers.clearKey({ providerId: provider.id })
  ok(cleared.hasApiKey === false, '清空后 hasApiKey=false')
  ok(cleared.apiKeyMasked === null, '清空后不再返回掩码', String(cleared.apiKeyMasked))
  ok(cleared.credentialStatus === 'missing', '凭据状态 = 未配置', cleared.credentialStatus)
  ok(!getSecretStore().has(provider.credentialRef), 'SecretStore 条目已删除')
  const secretsFile = join(DATA, 'secrets.json')
  ok(existsSync(secretsFile), '凭据库文件仍在（只删条目）')
  ok(!read(secretsFile).includes(provider.credentialRef), '凭据库里已没有该引用')

  head('② 清空只影响 Key，不动 providers.json 其余字段')
  const providersText = read(join(DATA, 'providers.json'))
  ok(!providersText.includes(SECRET), 'providers.json 无 Key 明文')
  ok(providersText.includes(provider.credentialRef), 'providers.json 仍保留凭据引用')
  const listed = (await appApi.providers.list()).find((p) => p.id === provider.id)
  ok(listed?.name === 'U13-02 服务商' && listed?.baseUrl === provider.baseUrl, '其余配置未被改动')
  ok(listed?.hasApiKey === false, '列表视图同步为未配置')

  head('③ 清空后保存、重新设置 Key')
  const saved = await appApi.providers.update({
    providerId: provider.id,
    patch: {
      name: 'U13-02 服务商（改）',
      type: 'openai-compatible',
      baseUrl: provider.baseUrl,
      authType: 'bearer',
      timeoutMs: 4500,
    },
  })
  ok(saved.hasApiKey === false, '保存配置不会悄悄把 Key 写回', String(saved.hasApiKey))
  ok(!read(join(DATA, 'providers.json')).includes('"apiKey"'), 'providers.json 仍无 apiKey 字段')
  ok(!getSecretStore().has(provider.credentialRef), '保存后凭据库仍为空')

  const again = await appApi.providers.update({
    providerId: provider.id,
    patch: {
      name: saved.name,
      type: 'openai-compatible',
      baseUrl: provider.baseUrl,
      authType: 'bearer',
      apiKey: SECRET2,
    },
  })
  ok(again.hasApiKey === true && again.credentialStatus === 'configured', '重新设置 Key → 已配置')
  const cleared2 = await appApi.providers.clearKey({ providerId: provider.id })
  ok(cleared2.hasApiKey === false, '可以再次清空')

  head('④ 无需认证的服务商没有可清空的 Key')
  const noAuth = await appApi.providers.create({
    name: 'U13-02 本地服务商',
    type: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:9/v1',
    authType: 'none',
  })
  const noAuthClear = await errorOf(() => appApi.providers.clearKey({ providerId: noAuth.id }))
  ok(noAuthClear !== null && /无需认证/.test(noAuthClear.message), '拒绝清空并说明原因', noAuthClear?.message)

  head('⑤ 日志：记录了「清空」但不含 Key 明文')
  const logsDir = join(DATA, 'logs')
  const logText = walkFiles(logsDir).map((f) => read(f)).join('\n')
  ok(logText.includes('清空 API Key'), '日志有清空记录')
  ok(!logText.includes(SECRET) && !logText.includes(SECRET2), '日志不含 Key 明文')
  const logPage = await appApi.settings.logs({ keyword: '清空 API Key', limit: 50 })
  ok(logPage.entries.length > 0, '设置页日志能查到清空记录', String(logPage.entries.length))
  ok(logPage.entries.every((e) => !e.message.includes(SECRET)), '日志条目不含明文')

  head('⑥ 界面控件（静态检查）')
  const modelUi = read(join(SRC, 'ModelApiSettings.tsx'))
  ok(/type=\{showKey \? 'text' : 'password'\}/.test(modelUi), '显示/隐藏切换 input 类型')
  ok(/粘贴/.test(modelUi) && /pasteFromClipboard/.test(modelUi), '从剪贴板粘贴')
  ok(/清空/.test(modelUi) && /ConfirmAction/.test(modelUi), '清空需确认（ConfirmAction）')
  ok(/providers\.clearKey/.test(modelUi), '清空走 providers.clearKey')
  ok(/hasKey/.test(modelUi), '清空后状态 hasApiKey=false 落到界面')
  ok(!/secret\.(get|list)/.test(modelUi), '界面从不调用凭据读取')
  const clip = read(join(SRC, 'clipboard.ts'))
  ok(/export async function pasteText/.test(clip), 'clipboard.ts 提供 pasteText')
  ok(!/console\.(log|info|warn|error)/.test(clip), '剪贴板工具不打印内容')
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
console.log('✅ PASS —— U13-02 API Key 控件（显示/隐藏、粘贴、清空、不泄露掩码）')
