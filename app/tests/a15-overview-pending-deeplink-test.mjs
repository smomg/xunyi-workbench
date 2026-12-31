#!/usr/bin/env node
/**
 * A-15 概览「待处理任务」深链验收。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/a15-overview-pending-deeplink-test.mjs
 *
 * 覆盖：
 *   ① 契约：待处理事项带 `jobBizId`（任务类才有值，其它为 null）
 *   ② 后端：`project.overview` 的失败任务事项返回真实任务号与 action=tasks
 *   ③ 接线：概览点击走 `onOpenTask` → 外壳 `tasks.focusTask(root, jobBizId)` →
 *      任务中心按项目 + 任务号打开详情抽屉（不是只切页）
 *   ④ 「查看全部」带「待处理」筛选（不只切任务中心）
 */

import { mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const SRC = join(APP, 'src', 'renderer', 'src')
const SHARED = join(APP, 'src', 'shared')

const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const CACHE = join(process.cwd(), '.cache')
const DATA = join(CACHE, `a15-data-${STAMP}`)
const ROOT = join(CACHE, `a15-proj-${STAMP}`)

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

let closeAllSessions = null
try {
  rmSync(DATA, { recursive: true, force: true })
  rmSync(ROOT, { recursive: true, force: true })
  mkdirSync(DATA, { recursive: true })

  const { setAppMeta } = await import('../src/main/app-meta.ts')
  setAppMeta({ name: 'a15-test', version: '0.0.0-test', dataDir: DATA, documentsDir: CACHE })
  const api = await import('../src/main/api/index.ts')
  closeAllSessions = api.closeAllSessions

  head('① 契约：待处理事项带任务号')
  const contract = read(join(SHARED, 'ipc-contract.ts'))
  ok(/interface ProjectPendingItem[\s\S]{0,400}jobBizId: string \| null/.test(contract),
    'ProjectPendingItem 增加 jobBizId: string | null')

  head('② 后端：失败任务事项带真实任务号')
  await api.appApi.project.create({ root: ROOT, name: 'A15 深链' })
  const JOB_BIZ_ID = 'JOB_A15_DEEPLINK_001'
  const now = Date.now()
  const db = new DatabaseSync(join(ROOT, 'project.db'))
  try {
    db.prepare(
      `INSERT INTO doc_job(
         biz_id, kind, status, phase, provider_id, model_id,
         error_message, retryable, submitted_at, finished_at, created_at, updated_at
       ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      JOB_BIZ_ID, 'image', 'failed', 'generate', 'provider-test', 'model-test',
      '服务商超时', 1, now - 5000, now - 1000, now - 6000, now - 1000,
    )
  } finally {
    db.close()
  }

  const overview = await api.appApi.project.overview({ root: ROOT })
  const jobItem = overview.pendingItems.find((i) => i.kind === 'job')
  ok(Boolean(jobItem), '概览待处理事项里有任务失败项')
  ok(jobItem?.jobBizId === JOB_BIZ_ID, '事项带 jobBizId', String(jobItem?.jobBizId))
  ok(jobItem?.action === 'tasks', '事项 action=tasks', String(jobItem?.action))
  ok(overview.pendingItems.every((i) => Object.prototype.hasOwnProperty.call(i, 'jobBizId')),
    '每条事项都有 jobBizId 字段（没有任务号时为 null）')

  head('③ 接线：点击 → focusTask → 任务中心详情')
  const overviewPanel = read(join(SRC, 'OverviewPanel.tsx'))
  ok(/onOpenTask\?: \(jobBizId: string\) => void/.test(overviewPanel), '概览暴露 onOpenTask(jobBizId)')
  ok(/item\.action === 'tasks' && item\.jobBizId/.test(overviewPanel), '任务类事项优先按 jobBizId 深链')
  ok(/onOpenTask\(item\.jobBizId\)/.test(overviewPanel), '点击调用 onOpenTask(jobBizId)，不是只 onNavigate')
  ok(/查看全部/.test(overviewPanel) && /onOpenPendingTasks/.test(overviewPanel), '「查看全部」走待处理筛选入口')

  const shell = read(join(SRC, 'Shell.tsx'))
  ok(/onOpenTask=\{\(jobBizId\) => \{/.test(shell), '外壳接 onOpenTask')
  ok(/tasks\.focusTask\(root, jobBizId\)/.test(shell), '外壳复用 tasks.focusTask(root, jobBizId)')
  ok(/setTaskListFocus\(\{ pendingOnly: true/.test(shell), '查看全部带 pendingOnly 筛选参数')

  const taskCenter = read(join(SRC, 'TaskCenterPage.tsx'))
  ok(/taskCenter\.detail/.test(taskCenter) && /setDrawer\(\{ row: detail\.row, detail/.test(taskCenter),
    '任务中心按项目 + 任务号打开详情抽屉')
  ok(/isPendingRow/.test(taskCenter) && /pendingOnly/.test(taskCenter), '任务中心支持「待处理」筛选')
  ok(/fileStatus === 'download_failed'/.test(taskCenter), '待处理含结果下载失败（R-037 口径）')
} finally {
  try { if (closeAllSessions) closeAllSessions() } catch { /* ignore */ }
  try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* ignore */ }
  try { rmSync(DATA, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— A-15 概览待处理任务深链（jobBizId → 任务中心选中该任务）')
