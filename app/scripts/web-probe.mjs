#!/usr/bin/env node
/**
 * 打一发 web 测试台的 /api 并打印结果（命令行调试用）。
 *
 *   node scripts/web-probe.mjs --name system.info
 *   node scripts/web-probe.mjs --kind cmd --name project.create --root "D:\some\proj" --name-field "我的工程"
 *   node scripts/web-probe.mjs --name project.reconcile --root "C:\work\demo-project"
 *   node scripts/web-probe.mjs --payload '{"root":"..."}' --name project.info
 *
 * 不给 --port 时默认 5280（web-server 的默认端口）。
 */

const argv = process.argv.slice(2)
const arg = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d }
const has = (n) => argv.includes('--' + n)

const port = Number(arg('port', '5280'))
const kind = arg('kind', 'query')
const name = arg('name')
if (!name) {
  console.error('缺 --name')
  process.exit(2)
}

let payload = {}
if (has('payload')) {
  payload = JSON.parse(arg('payload'))
} else if (has('root')) {
  payload = { root: arg('root') }
  if (has('name-field')) payload.name = arg('name-field')
  if (has('ep')) payload.episodeId = Number(arg('ep'))
  if (has('sub')) payload.subjectType = arg('sub')
  if (has('sid')) payload.subjectId = Number(arg('sid'))
  if (has('rel')) payload.relPath = arg('rel')
  if (has('at')) payload.atSec = Number(arg('at'))
  // 维护专用：--maint cache_clean|trash_purge|log_rotate|vacuum|backup
  if (has('maint')) payload.kind = arg('maint')
  if (has('all')) payload.all = true
  // 标记专用：--shot 3 --mark 越轴
  if (has('shot')) payload.shotId = Number(arg('shot'))
  if (has('mark')) payload.kind = arg('mark')
}

const url = `http://127.0.0.1:${port}/api/invoke`
const res = await fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ kind, name, payload }),
})
const body = await res.json()

console.log(`${kind} ${name} → ${body.ok ? 'ok' : 'FAILED'}`)
if (!body.ok) {
  console.error('  ' + (body.error?.message ?? JSON.stringify(body.error)))
  process.exit(1)
}
console.log(JSON.stringify(body.data, null, 2))
