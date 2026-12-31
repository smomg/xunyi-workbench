#!/usr/bin/env node
/**
 * 凭据库自检 —— 验 DPAPI 加密、值只进不出、明文绝不落盘。
 *
 *   node scripts/secret-smoke.mjs
 */

import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setAppMeta } from '../src/main/app-meta.ts'
import { isDpapiAvailable, protect, resetDpapiCache, unprotect } from '../src/main/secrets/dpapi.ts'
import {
  assertRef,
  getSecretStore,
  resetSecretStore,
  SECRETS_FILE,
  secretResolver,
  SecretStore,
  SecretError,
} from '../src/main/secrets/store.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const DATA = join(APP, '.tmp-secrets')

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)

rmSync(DATA, { recursive: true, force: true })
mkdirSync(DATA, { recursive: true })
setAppMeta({ name: 'xunyi-workbench', version: 'test', dataDir: DATA })
resetDpapiCache()
resetSecretStore()

const PLAIN = 'sk-test-绝密-1234567890'

try {
  head('① DPAPI 后端')
  const avail = await isDpapiAvailable()
  ok(avail === true, 'DPAPI 可用（Windows 当前用户）', String(avail))
  if (!avail) {
    console.log('  ⏭ SKIP —— 非 Windows 或 DPAPI 不可用')
    process.exit(0)
  }

  const cipher = await protect(PLAIN)
  ok(cipher.length > 0 && cipher !== PLAIN, '密文与明文不同', cipher.slice(0, 16) + '…')
  ok(!cipher.includes('sk-test'), '密文里搜不到明文片段')
  ok(cipher.length >= PLAIN.length, '密文不比明文短（有认证头）', `${cipher.length} vs ${PLAIN.length}`)
  ok((await unprotect(cipher)) === PLAIN, '解密回到原文（含中文）')

  // 同一段明文两次加密结果应不同（DPAPI 带随机 IV）
  ok((await protect(PLAIN)) !== cipher, '两次加密密文不同（有随机化）')

  head('② 存取')
  const store = new SecretStore(DATA)
  ok(store.file.endsWith(SECRETS_FILE), '凭据文件路径', store.file)

  await store.set('llm.main', PLAIN)
  ok((await store.get('llm.main')) === PLAIN, '写入后读回原文')
  ok(store.has('llm.main'), 'has() 能判断存在')

  const meta = store.list()
  ok(meta.length === 1 && meta[0].ref === 'llm.main', '列表只有键名', JSON.stringify(meta))
  ok(!JSON.stringify(meta).includes('sk-test'), '列表里没有明文')
  ok(typeof meta[0].updatedAt === 'number' && meta[0].updatedAt > 0, '带更新时间')

  ok((await store.get('no.such.key')) === null, '读不存在的键 → null')

  head('③ 明文绝不落盘')
  const raw = readFileSync(store.file, 'utf8')
  ok(!raw.includes('sk-test'), '文件里搜不到明文')
  ok(!raw.includes('绝密'), '文件里搜不到明文（中文段）')
  ok(raw.includes('llm.main'), '文件里有键名（这是必要的）')
  const j = JSON.parse(raw)
  ok(typeof j.entries['llm.main'].cipher === 'string' && j.entries['llm.main'].cipher.length > 20, '值是密文')

  head('④ 值只进不出（IPC 层）')
  ok(typeof store.list === 'function', 'list 存在')
  const listJson = JSON.stringify(store.list())
  ok(!/value|plain|secretText/i.test(listJson), 'list 结果里没有任何值字段', listJson)

  head('⑤ 输入校验')
  let e1 = null
  try { assertRef('') } catch (e) { e1 = e }
  ok(e1 instanceof SecretError && e1.code === 'badRef', '空键名被拒')

  let e2 = null
  try { assertRef('../etc/passwd') } catch (e) { e2 = e }
  ok(e2 instanceof SecretError, '路径穿越被拒', e2?.message)

  let e3 = null
  try { await store.set('a b', 'x') } catch (e) { e3 = e }
  ok(e3?.code === 'badRef', '带空格的键名被拒')

  let e4 = null
  try { await store.set('ok.ref', '   ') } catch (e) { e4 = e }
  ok(e4?.code === 'emptyValue', '空值被拒（要删请用 remove）', e4?.message)

  head('⑥ 删除')
  ok(store.remove('llm.main') === true, 'remove 返回 true')
  ok(store.remove('llm.main') === false, '再删一次返回 false')
  ok((await store.get('llm.main')) === null, '删后读不到')
  ok(store.list().length === 0, '列表空了')

  head('⑦ 适配层接线（CredentialResolver）')
  await store.set('video.kling', 'kling-secret')
  const r1 = secretResolver(store)
  ok((await r1.resolve('video.kling')) === 'kling-secret', '从凭据库取到')
  ok((await r1.resolve('nope')) === null, '取不到 → null')

  process.env.WORKBENCH_KEY_ENV_ONLY = 'from-env'
  ok((await r1.resolve('env.only')) === 'from-env', '回落环境变量（开发期方便）', 'WORKBENCH_KEY_ENV_ONLY')
  delete process.env.WORKBENCH_KEY_ENV_ONLY

  head('⑧ 损坏文件不静默清空')
  const store2 = new SecretStore(join(DATA, 'sub'))
  await store2.set('k', 'v')
  const { writeFileSync } = await import('node:fs')
  writeFileSync(store2.file, '{ 这不是 JSON', 'utf8')
  const store3 = new SecretStore(join(DATA, 'sub'))
  ok(store3.list().length === 0, '坏文件 → 当作空，但应用能起')
  const broken = (await import('node:fs')).readdirSync(join(DATA, 'sub')).filter((f) => f.includes('.broken-'))
  ok(broken.length === 1, '原文件被备份留证', broken[0] ?? '')

  head('⑨ 单例与重置')
  resetSecretStore()
  const s1 = getSecretStore(DATA)
  const s2 = getSecretStore(DATA)
  ok(s1 === s2, '同一目录返回同一实例')
  ok(existsSync(s1.file), '文件确实存在')
} finally {
  resetSecretStore()
  resetDpapiCache()
  try { rmSync(DATA, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* ignore */ }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) { console.log('失败项：' + fails.join('、')); process.exit(1) }
console.log('✅ PASS —— 凭据库：DPAPI 加密、值只进不出、明文不落盘')
