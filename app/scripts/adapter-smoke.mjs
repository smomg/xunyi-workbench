#!/usr/bin/env node
/**
 * 适配层自检 —— 用假 OpenAI 服务器验协议、错误分类、计价、注册表。
 * **不需要任何 API Key。**
 *
 *   node scripts/adapter-smoke.mjs
 */

import { startFakeOpenAi } from './fake-openai.mjs'
import { AdapterError, isRetryable } from '../src/main/adapters/types.ts'
import { createLlmAdapter, registeredProtocols, UnknownProtocolError } from '../src/main/adapters/registry.ts'
import { MAX_AUTO_RETRIES, backoffMs, kindOfStatus, parseRetryAfter } from '../src/main/adapters/errors.ts'
import { costOf, describePricing, estimateCost, PricingError, round4, sumCost } from '../src/main/adapters/cost.ts'
import { buildAuthHeaders, parseChatBody } from '../src/main/adapters/openai-compatible.ts'

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)

const fake = await startFakeOpenAi({ port: 0 })
const conn = {
  name: '假网关',
  protocol: 'openai-compatible',
  baseUrl: fake.baseUrl,
  authKind: 'bearer',
  credentialRef: 'fake',
}
const model = {
  name: '假 LLM',
  modelId: 'fake-llm-1',
  kind: 'llm',
  capability: { fromText: true },
  pricing: { unit: '1k_tokens', price: 0.002, currency: 'CNY' },
}
const credentials = { resolve: async () => 'sk-fake-123' }

try {
  head('① 正常调用')
  const llm = createLlmAdapter(conn, { credentials })
  const r = await llm.chat(model, { messages: [{ role: 'user', content: '你好' }] })
  ok(r.text === '回显：你好', 'chat 返回并回显', r.text)
  ok(r.usage?.inputTokens === 20 && r.usage?.outputTokens === 8, '解析 usage', JSON.stringify(r.usage))
  ok(r.elapsedMs >= 0, '记录耗时', r.elapsedMs + 'ms')

  head('② 错误三类映射')
  const cases = [
    ['429', 'retryable', true],
    ['500', 'retryable', true],
    ['400', 'needs_input', false],
    ['401', 'needs_input', false],
    ['404', 'needs_input', false],
    ['418', 'fatal', false],
  ]
  for (const [kind, expect, expectRetry] of cases) {
    const failUrlRoot = fake.baseUrl.replace(/\/v1$/, '/v1/fail/' + kind)
    const a2 = createLlmAdapter({ ...conn, baseUrl: failUrlRoot }, { credentials })
    let caught = null
    try {
      await a2.chat(model, { messages: [{ role: 'user', content: 'x' }] })
    } catch (e) { caught = e }
    ok(caught instanceof AdapterError, `HTTP ${kind} 抛 AdapterError`, caught?.message?.slice(0, 60))
    ok(caught?.kind === expect, `HTTP ${kind} → ${expect}`, String(caught?.kind))
    ok(isRetryable(caught) === expectRetry, `HTTP ${kind} 可重试=${expectRetry}`)
  }

  head('③ 重试建议与退避')
  {
    const a = createLlmAdapter({ ...conn, baseUrl: fake.baseUrl.replace(/\/v1$/, '/v1/fail/429') }, { credentials })
    let caught = null
    try { await a.chat(model, { messages: [{ role: 'user', content: 'x' }] }) } catch (e) { caught = e }
    ok(caught?.retryAfterMs === 2000, 'Retry-After: 2 → 2000ms', String(caught?.retryAfterMs))
  }
  ok(MAX_AUTO_RETRIES === 2, '自动重试上限 2 次（需求定的）')
  ok(backoffMs(0) === 800 && backoffMs(1) === 1600, '指数退避 0.8s → 1.6s')
  ok(backoffMs(0, 5000) === 5000, '服务端建议更长时取服务端')
  ok(backoffMs(10) === 30000, '封顶 30s')
  ok(parseRetryAfter('3') === 3000, 'parseRetryAfter 秒数')
  ok(kindOfStatus(503) === 'retryable' && kindOfStatus(422) === 'needs_input', '状态分类', '503/422')

  head('④ 响应结构异常')
  {
    const a = createLlmAdapter({ ...conn, baseUrl: fake.baseUrl.replace(/\/v1$/, '/v1/fail/bad-json') }, { credentials })
    let caught = null
    try { await a.chat(model, { messages: [{ role: 'user', content: 'x' }] }) } catch (e) { caught = e }
    ok(caught?.code === 'badJson', '非 JSON → badJson', caught?.message?.slice(0, 40))
  }
  {
    const a = createLlmAdapter({ ...conn, baseUrl: fake.baseUrl.replace(/\/v1$/, '/v1/fail/no-choices') }, { credentials })
    let caught = null
    try { await a.chat(model, { messages: [{ role: 'user', content: 'x' }] }) } catch (e) { caught = e }
    ok(caught?.code === 'badResponse', '缺 choices → badResponse', caught?.message?.slice(0, 50))
  }
  {
    let caught = null
    try { parseChatBody({ choices: [] }) } catch (e) { caught = e }
    ok(caught?.kind === 'needs_input', 'parseChatBody 直接调用也分类正确')
  }

  head('⑤ 网络失败归为可重试')
  {
    const a = createLlmAdapter({ ...conn, baseUrl: 'http://127.0.0.1:1/v1' }, { credentials, defaultTimeoutMs: 2000 })
    let caught = null
    try { await a.chat(model, { messages: [{ role: 'user', content: 'x' }] }) } catch (e) { caught = e }
    ok(caught instanceof AdapterError && caught.kind === 'retryable', '连不上 → retryable', caught?.code)
  }

  head('⑥ 凭据与鉴权头')
  {
    const none = createLlmAdapter({ ...conn, credentialRef: undefined }, { credentials })
    let caught = null
    try { await none.chat(model, { messages: [{ role: 'user', content: 'x' }] }) } catch (e) { caught = e }
    ok(caught?.code === 'missingCredential' && caught.kind === 'needs_input', '缺凭据 → needs_input')

    ok(buildAuthHeaders({ ...conn, authKind: 'bearer' }, 'k')['authorization'] === 'Bearer k', 'bearer 头')
    ok(buildAuthHeaders({ ...conn, authKind: 'custom-header', authHeader: 'x-api-key' }, 'k')['x-api-key'] === 'k', '自定义头')
    ok(Object.keys(buildAuthHeaders({ ...conn, authKind: 'none' }, null)).length === 0, 'none 不加头')
    const extra = buildAuthHeaders({ ...conn, authKind: 'none', extraHeaders: { 'x-trace': '1' } }, null)
    ok(extra['x-trace'] === '1', '额外静态头保留')
  }

  head('⑦ 模型种类守卫')
  {
    let caught = null
    try {
      await llm.chat({ ...model, kind: 'video' }, { messages: [{ role: 'user', content: 'x' }] })
    } catch (e) { caught = e }
    ok(caught?.code === 'wrongModelKind', '拿非 llm 模型调 chat 被拒', caught?.message)
  }

  head('⑧ 模型列表')
  {
    const listed = await llm.listModels()
    ok(Array.isArray(listed) && listed.length === 2, 'listModels', listed.join(','))
  }

  head('⑨ 注册表（加协议不改分支）')
  ok(registeredProtocols().includes('openai-compatible'), 'openai-compatible 已注册', registeredProtocols().join(','))
  {
    let caught = null
    try { createLlmAdapter({ ...conn, protocol: 'custom-http' }) } catch (e) { caught = e }
    ok(caught instanceof UnknownProtocolError, '未注册协议 → UnknownProtocolError', caught?.message)
  }

  head('⑩ 计价换算')
  ok(costOf({ unit: '1k_tokens', price: 0.002, currency: 'CNY' }, { inputTokens: 20 }) === 0.00004, '20 tokens × 0.002/1k = 0.00004（不能抹成 0）', String(costOf({ unit: '1k_tokens', price: 0.002, currency: 'CNY' }, { inputTokens: 20 })))
  ok(costOf({ unit: 'image', price: 0.1, currency: 'CNY' }, { images: 4 }) === 0.4, '4 张 × 0.1')
  ok(costOf({ unit: 'second', price: 0.5, currency: 'CNY' }, { seconds: 5 }) === 2.5, '5 秒 × 0.5')
  ok(costOf({ unit: 'free', price: 99, currency: 'CNY' }, { requests: 1 }) === 0, 'free 就是 0（FR-3）')
  ok(costOf(undefined, { requests: 1 }) === 0, '没有定价 → 0')
  {
    let caught = null
    try { costOf({ unit: 'banana', price: 1, currency: 'CNY' }, {}) } catch (e) { caught = e }
    ok(caught instanceof PricingError, '未知单位抛错（不静默算 0）')
  }
  ok(round4(0.000004) === 0, '显示用 round4 会把微小额抹成 0（所以账本用 round6）')
  ok(sumCost([{ amount: 0.1 }, { amount: 0.2 }]) === 0.3, '金额汇总')
  ok(estimateCost({ unit: 'second', price: 0.5, currency: 'CNY' }, { seconds: 6 }).amount === 3, '提交前预估')
  ok(describePricing({ unit: '1k_tokens', price: 0.002, currency: 'CNY' }) === '0.002 CNY/1k 输入 tokens', '人读单价', describePricing({ unit: '1k_tokens', price: 0.002, currency: 'CNY' }))

  head('⑪ 请求体构造（抓包核对）')
  ok(fake.hits.some((h) => h.path === '/v1/chat/completions' && h.method === 'POST'), '确实打了 chat/completions')
  ok(fake.hits.some((h) => h.path === '/v1/models'), '确实打了 models')
} finally {
  await fake.close()
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) { console.log('失败项：' + fails.join('、')); process.exit(1) }
console.log('✅ PASS —— 适配层协议 / 错误三类 / 计价 / 注册表 都成立（无需 API Key）')
