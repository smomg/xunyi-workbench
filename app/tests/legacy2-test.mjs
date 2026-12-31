/**
 * Legacy2 静态验收（UI-15 组件补接）。
 *
 * 1. 业务代码（不含 legacy/）无 window.confirm
 * 2. 业务页面里 icon-only 的 <button> 均被 <Tooltip> 包裹
 * 3. FormField 已用于 4 处表单
 * 4. 全局任务通知去重逻辑（同任务同状态只推一次）
 *
 * 运行：node .cache/legacy2-test.mjs
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const srcRoot = join(root, 'src', 'renderer', 'src')

const GREEN = '\x1b[32m'
const RED = '\x1b[31m'
const RESET = '\x1b[0m'

let passed = 0
let failed = 0

function check(name, ok, detail = '') {
  if (ok) {
    passed += 1
    console.log(`${GREEN}PASS${RESET} ${name}`)
  } else {
    failed += 1
    console.log(`${RED}FAIL${RESET} ${name}${detail ? `\n     ${detail}` : ''}`)
  }
}

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, acc)
    else acc.push(full)
  }
  return acc
}

const allSource = walk(srcRoot).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
const rel = (f) => relative(root, f).split(sep).join('/')
const isLegacy = (f) => rel(f).includes('/legacy/')
const isUiLib = (f) => rel(f).includes('/renderer/src/ui/')
const read = (f) => readFileSync(f, 'utf8')
const businessTsx = allSource.filter((f) => f.endsWith('.tsx') && !isLegacy(f) && !isUiLib(f))

// ---------- 1. window.confirm ----------
{
  const offenders = []
  for (const f of allSource) {
    if (isLegacy(f)) continue
    if (read(f).includes('window.confirm')) offenders.push(rel(f))
  }
  check('业务代码无 window.confirm（legacy/ 除外）', offenders.length === 0, offenders.join(', '))
}

// ---------- 2. icon-only button 必须被 Tooltip 包裹 ----------
function tooltipIntervals(text) {
  const starts = [...text.matchAll(/<Tooltip\b/g)].map((m) => m.index)
  const ends = [...text.matchAll(/<\/Tooltip>/g)].map((m) => m.index + '</Tooltip>'.length)
  return starts.map((s, i) => [s, ends[i] ?? Number.POSITIVE_INFINITY])
}

function isIconOnly(inner) {
  if (/[\u4e00-\u9fff]/.test(inner)) return false
  const noIcon = inner
    .replace(/<Icon\b[^>]*\/>/g, '')
    .replace(/<Icon\b[^>]*>\s*<\/Icon>/g, '')
  if (noIcon.trim() === '') return true
  const stripped = noIcon.replace(/\s+/g, '')
  if (/^[×⋯‹›▾▸«»⟩]+$/.test(stripped)) return true
  // 纯 JSX 表达式里的图标字形，例如 {expanded ? '▾' : '▸'}
  if (!/<[A-Za-z]/.test(noIcon)) {
    const quoted = [...noIcon.matchAll(/'([^']*)'|"([^"]*)"/g)].map((m) => m[1] ?? m[2] ?? '')
    if (quoted.length > 0 && quoted.every((s) => /^[×⋯‹›▾▸«»⟩]+$/.test(s.trim()))) return true
  }
  return false
}

/** 找到 <button> 开始标签的结束位置（跳过字符串与 JSX 表达式里的 >） */
function tagEnd(text, start) {
  let quote = null
  let brace = 0
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (ch === '\\') i += 1
      else if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch
    else if (ch === '{') brace += 1
    else if (ch === '}') brace = Math.max(0, brace - 1)
    else if (ch === '>' && brace === 0) return i
  }
  return -1
}

function buttonMatches(text) {
  const out = []
  let from = 0
  for (;;) {
    const start = text.indexOf('<button', from)
    if (start < 0) break
    const openEnd = tagEnd(text, start)
    if (openEnd < 0) break
    const close = text.indexOf('</button>', openEnd)
    if (close < 0) break
    out.push({ start, end: close + '</button>'.length, inner: text.slice(openEnd + 1, close) })
    from = close + '</button>'.length
  }
  return out
}

{
  const offenders = []
  let iconOnlyCount = 0
  for (const f of businessTsx) {
    const text = read(f)
    const intervals = tooltipIntervals(text)
    for (const m of buttonMatches(text)) {
      if (!isIconOnly(m.inner)) continue
      iconOnlyCount += 1
      const wrapped = intervals.some(([s, e]) => s < m.start && e >= m.end)
      if (!wrapped) {
        const line = text.slice(0, m.start).split('\n').length
        offenders.push(`${rel(f)}:${line} ${text.slice(m.start, m.end).slice(0, 90).replace(/\s+/g, ' ')}`)
      }
    }
  }
  check(
    `icon-only 按钮均被 Tooltip 包裹（检查 ${iconOnlyCount} 个）`,
    offenders.length === 0,
    offenders.join('\n     '),
  )
}

// ---------- 3. FormField 用于 4 处表单 ----------
{
  const targets = [
    'src/renderer/src/GeneralSettings.tsx',
    'src/renderer/src/ModelApiSettings.tsx',
    'src/renderer/src/NewProjectDialog.tsx',
    'src/renderer/src/DocPanel.tsx',
  ]
  const missing = []
  for (const t of targets) {
    const text = read(join(root, t))
    if (!/from '\.\/ui'/.test(text) || !text.includes('FormField') || !/<FormField\b/.test(text)) {
      missing.push(t)
    }
  }
  check('FormField 已用于 4 处表单', missing.length === 0, missing.join(', '))
}

// ---------- 4. 全局 Toast 去重 ----------
{
  const { collectTaskNotices, taskRowKey } = await import(
    '../src/renderer/src/state/task-notices.ts'
  )
  const { MAX_TOASTS, pushToast } = await import(
    '../src/renderer/src/ui/toast-logic.ts'
  )

  const row = (status, fileStatus = null) => ({
    projectPath: 'D:/proj',
    jobBizId: 'JOB001',
    type: 'image',
    status,
    fileStatus,
    content: { summary: '角色 A 参考图' },
  })

  const running = new Map([[taskRowKey(row('generating')), { status: 'generating', fileStatus: null }]])
  const seen = new Set()

  const first = collectTaskNotices(running, [row('succeeded')], seen)
  check('运行中 → 成功产生 1 条通知', first.notices.length === 1 && first.notices[0].type === 'succeeded')

  const second = collectTaskNotices(running, [row('succeeded')], seen)
  check('同任务同状态只推一次', second.notices.length === 0)

  const failedSeen = new Set()
  const failed = collectTaskNotices(running, [row('failed')], failedSeen)
  check('运行中 → 失败产生 error 通知', failed.notices.length === 1 && failed.notices[0].kind === 'error')

  const unknownSeen = new Set()
  const unknown = collectTaskNotices(running, [row('unknown')], unknownSeen)
  check('运行中 → 状态未知产生 warning 通知', unknown.notices.length === 1 && unknown.notices[0].kind === 'warning')

  const downloadSeen = new Set()
  const download = collectTaskNotices(running, [row('succeeded', 'download_failed')], downloadSeen)
  check(
    '成功但下载失败只报下载失败',
    download.notices.length === 1 && download.notices[0].type === 'download_failed',
  )

  const lateSeen = new Set()
  const latePrevious = new Map([['D:/proj::JOB001', { status: 'succeeded', fileStatus: null }]])
  const lateDownload = collectTaskNotices(latePrevious, [row('succeeded', 'download_failed')], lateSeen)
  check(
    '任务成功后结果才下载失败也会通知',
    lateDownload.notices.length === 1 && lateDownload.notices[0].type === 'download_failed',
  )

  const initial = collectTaskNotices(null, [row('failed')], new Set())
  check('首次观察历史任务不补发通知', initial.notices.length === 0)

  let queue = []
  for (let i = 0; i < 5; i += 1) {
    queue = pushToast(queue, { id: i, kind: 'info', message: `m${i}` }, MAX_TOASTS)
  }
  check('全局 Toast 最多 3 条', queue.length === 3 && MAX_TOASTS === 3)
}

console.log(`\n${failed === 0 ? GREEN : RED}${passed} passed, ${failed} failed${RESET}`)
process.exit(failed === 0 ? 0 : 1)
