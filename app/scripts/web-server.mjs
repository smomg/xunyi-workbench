#!/usr/bin/env node
/**
 * web 测试台 —— 把渲染进程跑在浏览器里，主进程逻辑跑在这个 Node 进程里。
 *
 * ⚠ **这是开发测试台，不是产品形态。**
 *   产品的进程间通信是 Electron IPC，不开 HTTP 端口（架构 AD-1 不变）。
 *   这里存在的唯一理由：开发期改界面不用反复开 Electron 窗口。
 *
 * 它直接复用真实的 commandHandlers / queryHandlers —— 走的是同一套领域代码，
 * 不是 mock。所以在这里验通的行为，在 Electron 里行为一致。
 *
 *   node scripts/web-server.mjs                       # http://127.0.0.1:5280
 *   node scripts/web-server.mjs --project <工程>       # 启动即打开该工程
 *   node scripts/web-server.mjs --port 5290
 */

import { createServer } from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { setAppMeta } from '../src/main/app-meta.ts'
import { commandHandlers, onProjectOpened, queryHandlers, setLaunchProjectRoot, shutdownHandlers } from '../src/main/handlers.ts'
import { setExportProgressSink } from '../src/main/api/export.ts'
import { setSettingsProgressSink } from '../src/main/settings/progress.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const STATIC_DIR = join(APP, 'out', 'renderer')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  })
  res.end(text)
}

function readBody(req) {
  return new Promise((resolvePromise, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > 8 * 1024 * 1024) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

export function startWebServer({ port = 5280, host = '127.0.0.1', project = null, dataDir = null } = {}) {
  setAppMeta({
      name: 'xunyi-workbench',
    version: '0.1.0 (web dev)',
    // 凭据文件放这里，不落工程目录；测试可传入临时目录
    dataDir: dataDir ? resolve(dataDir) : join(APP, '.web-data'),
  })
  if (project) {
    setLaunchProjectRoot(resolve(project))
    onProjectOpened(resolve(project))   // 打开工程：只读诊断与交付中断恢复
  }

  /** SSE 客户端 */
  const clients = new Set()

  const broadcast = (name, payload) => {
    const frame = `data: ${JSON.stringify({ name, payload })}\n\n`
    for (const res of clients) {
      try { res.write(frame) } catch { clients.delete(res) }
    }
  }

  // 交付进度（U12-01）：和 Electron 走同一条领域层回调，只是事件通道换成 SSE
  setExportProgressSink((progress) => broadcast('export.progress', progress))
  // 备份 / 缓存清理进度（U14-02 / U14-14）：同一条领域层回调，事件通道换成 SSE
  setSettingsProgressSink((progress) => broadcast('settings.progress', progress))

  async function handleInvoke(req, res) {
    let parsed
    try {
      parsed = JSON.parse((await readBody(req)) || '{}')
    } catch {
      return sendJson(res, 400, { ok: false, error: { message: '请求体不是合法 JSON' } })
    }
    const { kind, name, payload } = parsed
    const table = kind === 'cmd' ? commandHandlers : kind === 'query' ? queryHandlers : null
    if (!table) return sendJson(res, 400, { ok: false, error: { message: `未知通道类型：${kind}` } })

    const handler = table[name]
    if (typeof handler !== 'function') {
      return sendJson(res, 200, { ok: false, error: { message: `未知${kind === 'cmd' ? '命令' : '查询'}：${name}` } })
    }
    try {
      const data = await handler(payload ?? {})
      sendJson(res, 200, { ok: true, data })
    } catch (e) {
      sendJson(res, 200, { ok: false, error: { message: e?.message ?? String(e) } })
    }
  }

  function handleEvents(req, res) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    })
    res.write(': connected\n\n')
    clients.add(res)
    // 与主进程一致：连上就发一条 ready
    res.write(`data: ${JSON.stringify({ name: 'system.ready', payload: { at: Date.now() } })}\n\n`)
    req.on('close', () => clients.delete(res))
  }

  function serveStatic(pathname, res) {
    const urlPath = pathname === '/' ? '/index.html' : pathname
    const target = normalize(join(STATIC_DIR, decodeURIComponent(urlPath)))
    if (!target.startsWith(STATIC_DIR + sep) && target !== STATIC_DIR) {
      res.writeHead(403).end('forbidden')
      return
    }
    if (!existsSync(target) || !statSync(target).isFile()) {
      // 单页应用回退
      const index = join(STATIC_DIR, 'index.html')
      if (!existsSync(index)) {
        res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('渲染产物不存在，先跑：pnpm build')
        return
      }
      const html = readFileSync(index)
      res.writeHead(200, { 'content-type': MIME['.html'], 'content-length': html.length })
      res.end(html)
      return
    }
    const body = readFileSync(target)
    res.writeHead(200, {
      'content-type': MIME[extname(target)] ?? 'application/octet-stream',
      'content-length': body.length,
      'cache-control': 'no-store',
    })
    res.end(body)
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${host}:${port}`)
    if (url.pathname === '/api/invoke') {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, error: { message: '只接受 POST' } })
      void handleInvoke(req, res)
      return
    }
    if (url.pathname === '/api/events') return handleEvents(req, res)
    if (url.pathname === '/api/health') return sendJson(res, 200, { ok: true })
    return serveStatic(url.pathname, res)
  })

  return new Promise((resolvePromise, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      // port 传 0 时由系统分配，必须从 address() 取实际端口
      const addr = server.address()
      const actualPort = typeof addr === 'object' && addr ? addr.port : port
      resolvePromise({
        server,
        port: actualPort,
        host,
        url: `http://${host}:${actualPort}`,
        broadcast,
        close: () => new Promise((r) => {
          for (const c of clients) c.end()
          server.close(() => {
            // 会话持着 project.db 的句柄 —— 不关会导致调用方清理时 EPERM
                      shutdownHandlers()
            r()
          })
        }),
      })
    })
  })
}

// 直接运行时启动
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const argv = process.argv.slice(2)
  const arg = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d }
  const port = Number(arg('port', '5280'))
  const project = arg('project', null)

  if (!existsSync(join(STATIC_DIR, 'index.html'))) {
    console.error('渲染产物不存在：' + STATIC_DIR)
    console.error('先跑：pnpm build')
    process.exit(1)
  }

  const s = await startWebServer({ port, project })
  console.log('web 测试台：' + s.url)
  if (project) console.log('启动工程：' + resolve(project))
  console.log('（开发测试台，产品形态仍是 Electron + IPC）')
  process.on('SIGINT', () => { void s.close().then(() => process.exit(0)) })
}
