#!/usr/bin/env node
/**
 * 假 OpenAI 服务器 —— 让适配层能在**没有 API Key** 的情况下被端到端验证。
 *
 * 支持按需返回各种失败，用来验「失败三类」的映射：
 *   /v1/chat/completions        正常返回
 *   /v1/fail/429                可重试（带 Retry-After）
 *   /v1/fail/500                可重试
 *   /v1/fail/400                需改输入
 *   /v1/fail/401                需改输入（key）
 *   /v1/fail/404                需改输入（模型名）
 *   /v1/fail/418                致命
 *   /v1/fail/bad-json           返回非 JSON
 *   /v1/fail/no-choices         返回 200 但结构不对
 *   /v1/models                  模型列表
 *
 * 也可以直接跑起来给手工调试用：
 *   node scripts/fake-openai.mjs --port 5310
 */

import { createServer } from 'node:http'

function sendJson(res, status, body, headers = {}) {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers })
  res.end(text)
}

export function startFakeOpenAi({ port = 5310, host = '127.0.0.1' } = {}) {
  const hits = []

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${host}:${port}`)
    hits.push({ method: req.method, path: url.pathname })

    if (url.pathname === '/v1/models') {
      return sendJson(res, 200, { data: [{ id: 'fake-llm-1' }, { id: 'fake-llm-2' }] })
    }

    // 前缀匹配：适配器会在 baseUrl 后面拼 /chat/completions
    const fail = url.pathname.match(/^\/v1\/fail\/([\w-]+)/)
    if (fail) {
      const kind = fail[1]
      if (kind === 'bad-json') {
        res.writeHead(200, { 'content-type': 'text/plain' })
        return res.end('这不是 JSON')
      }
      if (kind === 'no-choices') {
        return sendJson(res, 200, { id: 'x', usage: { prompt_tokens: 1, completion_tokens: 1 } })
      }
      if (kind === '200-ok') {
        return sendJson(res, 200, {
          choices: [{ message: { content: '{"ok":true}' } }],
          usage: { prompt_tokens: 12, completion_tokens: 34 },
        })
      }
      const status = Number(kind)
      if (Number.isFinite(status)) {
        const headers = status === 429 ? { 'retry-after': '2' } : {}
        return sendJson(res, status, { error: { code: 'fake_' + kind, message: '假错误 ' + kind } }, headers)
      }
      return sendJson(res, 500, { error: { message: '未知的 fail 种类：' + kind } })
    }

    if (url.pathname === '/v1/chat/completions' && req.method === 'POST') {
      let raw = ''
      req.on('data', (c) => { raw += c })
      req.on('end', () => {
        let payload = {}
        try { payload = JSON.parse(raw) } catch { /* 忽略 */ }
        const last = payload?.messages?.[payload.messages.length - 1]?.content ?? ''
        sendJson(res, 200, {
          id: 'chatcmpl-fake',
          object: 'chat.completion',
          model: payload?.model ?? 'fake',
          choices: [{ index: 0, message: { role: 'assistant', content: '回显：' + last } }],
          usage: { prompt_tokens: 20, completion_tokens: 8 },
        })
      })
      return
    }

    sendJson(res, 404, { error: { message: '没有这个路径：' + url.pathname } })
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      const addr = server.address()
      const actual = typeof addr === 'object' && addr ? addr.port : port
      resolve({
        server,
        port: actual,
        baseUrl: `http://${host}:${actual}/v1`,
        hits,
        close: () => new Promise((r) => server.close(() => r())),
      })
    })
  })
}

if (process.argv[1] && process.argv[1].endsWith('fake-openai.mjs')) {
  const port = Number(process.argv[process.argv.indexOf('--port') + 1]) || 5310
  const s = await startFakeOpenAi({ port })
  console.log('假 OpenAI：' + s.baseUrl)
}
