#!/usr/bin/env node
/**
 * 假供应商 —— 一个服务器同时扮演 DashScope（图）与可灵（视频）。
 *
 * 让生成链路能在**没有任何真 key** 的情况下端到端验证：
 *   ① 提交 → 拿 task_id
 *   ② 轮询两次（第一次 pending，第二次 done）
 *   ③ 下载产物
 *
 * 失败也是可编排的：在 prompt 里塞标记即可
 *   [[AUTH]]     401 → needs_input
 *   [[RATE]]     429 → retryable
 *   [[POLICY]]   400 + content policy → needs_input
 *   [[BOOM]]     500 → retryable
 *   [[STUCK]]    永远 processing（用来验超时）
 *
 *   node scripts/fake-vendor.mjs --port 5311
 */

import { createServer } from 'node:http'

/** 1x1 透明 PNG */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
/** 随便一段字节，当"视频"用（我们不解码，只验搬运） */
const MP4 = Buffer.concat([Buffer.from('FAKE'), Buffer.alloc(2048, 7)])

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

export function startFakeVendor({ port = 5311, host = '127.0.0.1' } = {}) {
  const tasks = new Map()   // id → { kind, polls, marker }
  let seq = 0
  const hits = []
  // 产物 URL 必须用**实际端口**（port=0 时请求端口是 0，真实端口在 listen 后才知道）
  let actualPort = port
  const baseOf = () => `http://${host}:${actualPort}`

  const markerOf = (text) => {
    const m = String(text ?? '').match(/\[\[(AUTH|RATE|POLICY|BOOM|STUCK)\]\]/)
    return m ? m[1] : null
  }

  /** 返回 true 表示"已经回过响应了"，调用方直接 return */
  function failFor(res, marker) {
    if (marker === 'AUTH') { json(res, 401, { code: 'InvalidApiKey', message: 'api key invalid' }); return true }
    if (marker === 'RATE') { json(res, 429, { code: 'Throttling', message: 'rate limit' }); return true }
    if (marker === 'POLICY') { json(res, 400, { code: 'DataInspectionFailed', message: 'content policy violation' }); return true }
    if (marker === 'BOOM') { json(res, 500, { code: 'InternalError', message: 'boom' }); return true }
    return false
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${host}:${port}`)
    hits.push({ method: req.method, path: url.pathname })

    // 产物下载
    if (url.pathname === '/files/img.png') {
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(PNG)
    }
    if (url.pathname === '/files/vid.mp4') {
      res.writeHead(200, { 'content-type': 'video/mp4' })
      return res.end(MP4)
    }

    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      // ---------- DashScope ----------
      if (url.pathname.endsWith('/services/aigc/text2image/image-synthesis') && req.method === 'POST') {
        let body = {}
        try { body = JSON.parse(raw) } catch { /* ignore */ }
        if (!req.headers.authorization) {
          return json(res, 401, { code: 'InvalidApiKey', message: 'no auth header' })
        }
        const marker = markerOf(body?.input?.prompt)
        if (marker && failFor(res, marker)) return
        const id = 'ds-' + (++seq)
        tasks.set(id, { kind: 'image', polls: 0, marker })
        return json(res, 200, { output: { task_id: id, task_status: 'PENDING' }, request_id: 'req-' + seq })
      }

      if (url.pathname.startsWith('/api/v1/tasks/') && req.method === 'GET') {
        const id = decodeURIComponent(url.pathname.split('/').pop())
        const t = tasks.get(id)
        if (!t) return json(res, 404, { code: 'TaskNotFound', message: 'no such task' })
        t.polls += 1
        if (t.marker === 'STUCK' || t.polls < 2) {
          return json(res, 200, { output: { task_id: id, task_status: t.polls === 0 ? 'PENDING' : 'RUNNING' } })
        }
        return json(res, 200, {
          output: {
            task_id: id,
            task_status: 'SUCCEEDED',
            results: [{ url: `${baseOf()}/files/img.png` }],
          },
          usage: { image_count: 1 },
        })
      }

      // ---------- 可灵 ----------
      if (url.pathname === '/v1/videos/text2video' && req.method === 'POST') {
        let body = {}
        try { body = JSON.parse(raw) } catch { /* ignore */ }
        if (!req.headers.authorization?.startsWith('Bearer ')) {
          return json(res, 401, { code: 1002, message: 'unauthorized' })
        }
        const marker = markerOf(body?.prompt)
        if (marker && failFor(res, marker)) return
        const id = 'kl-' + (++seq)
        tasks.set(id, { kind: 'video', polls: 0, marker })
        return json(res, 200, { code: 0, message: 'SUCCEEDED', data: { task_id: id, task_status: 'submitted' } })
      }

      if (url.pathname.startsWith('/v1/videos/text2video/') && req.method === 'GET') {
        const id = decodeURIComponent(url.pathname.split('/').pop())
        const t = tasks.get(id)
        if (!t) return json(res, 404, { code: 1004, message: 'task not found' })
        t.polls += 1
        if (t.marker === 'STUCK' || t.polls < 2) {
          return json(res, 200, { code: 0, data: { task_id: id, task_status: 'processing' } })
        }
        return json(res, 200, {
          code: 0,
          data: {
            task_id: id,
            task_status: 'succeed',
            task_result: { videos: [{ id: 'v-' + id, url: `${baseOf()}/files/vid.mp4`, duration: '5' }] },
          },
        })
      }

      json(res, 404, { code: 'NotFound', message: 'no route: ' + url.pathname })
    })
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      const addr = server.address()
      actualPort = typeof addr === 'object' && addr ? addr.port : port
      resolve({
        server,
        port: actualPort,
        baseUrl: `http://${host}:${actualPort}`,
        hits,
        tasks,
        close: () => new Promise((r) => server.close(() => r())),
      })
    })
  })
}

if (process.argv[1] && process.argv[1].endsWith('fake-vendor.mjs')) {
  const i = process.argv.indexOf('--port')
  const port = i >= 0 ? Number(process.argv[i + 1]) : 5311
  const s = await startFakeVendor({ port })
  console.log('假供应商：' + s.baseUrl)
  console.log('  DashScope 图  POST /api/v1/services/aigc/text2image/image-synthesis')
  console.log('  可灵 视频     POST /v1/videos/text2video')
}
