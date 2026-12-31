#!/usr/bin/env node
/**
 * 任务执行基础设施 v1 自检（新基线，独立于旧 queue/task）。
 *
 *   node .cache/jobs-test.mjs
 *
 * 覆盖 8 个场景（R-028 状态字典）：成功 / 提交超时 / 状态未知裁决后重提 /
 * 生成失败重试 / 查询未知状态 / 并发上限 / 重启恢复 / 取消。
 */

import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions, withSession } from '../src/main/api/index.ts'
import { mockAdapter, registerProvider } from '../src/main/providers/registry.ts'
import { recover } from '../src/main/jobs/recover.ts'
import { openDb, closeQuietly } from '../src/main/db/connection.ts'
import { poolStatus, resetPoolPeaks } from '../src/main/jobs/worker.ts'
import { jobPoolConcurrency, jobPollIntervalMs } from '../src/main/settings/app-settings.ts'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const ROOT = join(HERE, `jobs-${Date.now()}`)
const DB = join(ROOT, 'project.db')

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)
const rejection = async (fn) => {
  try { await fn(); return null } catch (e) { return e }
}

const img = (prompt) => ({ kind: 'image', providerId: 'mock', modelId: 'mock-image-1', request: { prompt } })

/** R-045 取消语义用：声明不支持取消的服务商（能提交，能停在 queued / generating / unknown） */
const NO_CANCEL_PROVIDER = 'jobs-no-cancel'
function noCancelModel(modelId) {
  return {
    providerId: NO_CANCEL_PROVIDER,
    modelId,
    kind: 'image',
    textToImage: true,
    imageToImage: false,
    textToVideo: false,
    imageToVideo: false,
    multiReference: false,
    firstLastFrame: false,
    localEdit: false,
    aspectRatios: ['1:1'],
    sizes: [],
    durationsSec: [],
    resolutions: [],
    candidateCount: 1,
    audio: false,
    costEstimate: false,
  }
}
registerProvider({
  providerId: NO_CANCEL_PROVIDER,
  getProviderInfo: () => ({
    providerId: NO_CANCEL_PROVIDER,
    name: '不支持取消的测试服务商',
    protocol: 'mock',
    taskCapability: {
      asyncJob: true,
      query: true,
      cancel: false,
      idempotencyKey: false,
      queryByRequestId: false,
      resultRetentionMs: 3600000,
      costQuery: false,
    },
  }),
  getModelCapabilities: () => ['nc-queued', 'nc-generating', 'nc-unknown'].map(noCancelModel),
  validateRequest: () => ({ ok: true }),
  submitJob: async (req) => ({ accepted: 'accepted', providerJobId: `nc-${req.modelId}` }),
  queryJob: async (providerJobId) => {
    if (providerJobId.endsWith('queued')) return { state: 'pending', providerJobId, progress: 0 }
    if (providerJobId.endsWith('unknown')) return { state: 'unknown', providerJobId }
    return { state: 'running', providerJobId, progress: 50 }
  },
  cancelJob: async () => ({ cancelled: false, note: '该服务商不支持取消' }),
  fetchResult: async () => [],
  testConnection: async () => ({ ok: true, message: 'ok', latencyMs: 0 }),
})

function tableNames() {
  const db = openDb(DB)
  try {
    return db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'doc_job%' ORDER BY name`)
      .all().map((r) => r.name)
  } finally { closeQuietly(db) }
}

function countRows(table, where = '', args = []) {
  const db = openDb(DB)
  try {
    return db.prepare(`SELECT COUNT(*) AS n FROM ${table} ${where ? 'WHERE ' + where : ''}`).get(...args).n
  } finally { closeQuietly(db) }
}

try {
  // ---------- 0 迁移 ----------
  head('0) 迁移 27 / 43')
  const proj = await appApi.project.create({ root: ROOT, name: '任务基础设施自检' })
  // 迁移只会往后加：断言「至少到 43」而不是钉死当时的 32（原断言已随迁移 36–37 过期）
  ok(proj.schemaVersion >= 43, 'schema_version ≥ 43（含迁移 25–43）', String(proj.schemaVersion))
  ok(tableNames().join(',') === 'doc_job,doc_job_attempt,doc_job_result,doc_job_snapshot',
    '四张 doc_job* 表都在', tableNames().join(','))
  {
    const db = openDb(DB)
    try {
      const cols = db.prepare(`PRAGMA table_info(doc_job_result)`).all().map((r) => String(r.name))
      ok(cols.includes('bytes_downloaded') && cols.includes('temp_rel_path'),
        '迁移 43：下载进度 / 临时文件两列', cols.filter((c) => /bytes|temp/.test(c)).join(','))
    } finally { closeQuietly(db) }
  }
  const poolDefaults = jobPoolConcurrency()
  ok(poolDefaults.image === 6 && poolDefaults.video === 4,
    'FR-5.3 默认并发池 6 / 4', `${poolDefaults.image}/${poolDefaults.video}`)
  ok(jobPollIntervalMs() === 5000, '默认轮询间隔 5000ms', String(jobPollIntervalMs()))

  // ---------- 1 成功 ----------
  head('1) Mock 成功：create → runOnce → succeeded')
  mockAdapter.setBehavior('success')
  const j1 = await appApi.jobs.create({ root: ROOT, ...img('雨夜门口') })
  ok(j1.status === 'pending' && j1.phase === 'submit', 'create → pending/submit', `${j1.status}/${j1.phase}`)
  ok(/^JOB_\d{6}$/.test(j1.bizId), 'biz_id 形如 JOB_000001', j1.bizId)
  ok(countRows('doc_job_snapshot', 'job_id = ?', [j1.id]) === 1, '创建时写了 1 份请求快照')
  const r1 = await appApi.jobs.runOnce({ root: ROOT })
  ok(r1.processed === 1, 'runOnce 处理 1 条', String(r1.processed))
  const d1 = await appApi.jobs.get({ root: ROOT, jobBizId: j1.bizId })
  ok(d1.status === 'succeeded', '成功 → succeeded', d1.status)
  ok(d1.phase === 'fetch', '阶段停在 fetch', d1.phase)
  ok(d1.results.length === 1, 'doc_job_result 有 1 条', String(d1.results.length))
  ok(String(d1.results[0].resultUrl).startsWith('mock://'), '结果地址入库', String(d1.results[0].resultUrl))
  ok(d1.attempts.map((a) => a.phase).join(',') === 'submit,generate,fetch', 'attempt 三段完整',
    d1.attempts.map((a) => a.phase).join(','))
  ok(d1.attempts.every((a) => a.ok), '三条 attempt 都 ok')
  ok(d1.attempts.map((a) => a.attemptNo).join(',') === '1,2,3', 'attempt_no 连续', d1.attempts.map((a) => a.attemptNo).join(','))
  ok(d1.providerJobId === 'mock-image-success-1', 'provider_job_id 落库', String(d1.providerJobId))

  // ---------- 2 提交超时 ----------
  head('2) 提交超时：unknown，不自动重试')
  mockAdapter.setBehavior('submit_timeout')
  const j2 = await appApi.jobs.create({ root: ROOT, ...img('超时任务') })
  await appApi.jobs.runOnce({ root: ROOT })
  const d2 = await appApi.jobs.get({ root: ROOT, jobBizId: j2.bizId })
  ok(d2.status === 'unknown', 'status = unknown', d2.status)
  ok(d2.providerJobId === null, 'provider_job_id 为空')
  ok(d2.errorType === 'submit_timeout', 'error_type = submit_timeout', String(d2.errorType))
  ok(d2.attempts.at(-1).errorType === 'submit_timeout' && !d2.attempts.at(-1).ok, '最后一条 attempt 记为未知',
    String(d2.attempts.at(-1).note))
  const r2b = await appApi.jobs.runOnce({ root: ROOT })
  ok(r2b.processed === 0, '再跑一轮不自动重提（processed = 0）', String(r2b.processed))
  const d2b = await appApi.jobs.get({ root: ROOT, jobBizId: j2.bizId })
  ok(d2b.status === 'unknown' && d2b.attempts.length === d2.attempts.length, '状态与尝试都没变')

  // ---------- 3 待确认 → 重提 ----------
  head('3) unknown → resolveNeedsConfirm(retry) → 重新提交成功')
  // R-028：unknown 不得直接 retry，必须先走裁决
  let unknownRetry = null
  try { await appApi.jobs.retry({ root: ROOT, jobBizId: j2.bizId }) } catch (e) { unknownRetry = e }
  ok(unknownRetry?.code === 'needsConfirm', 'unknown 不能直接 retry（needsConfirm）', String(unknownRetry?.code))
  const resolved = await appApi.jobs.resolveNeedsConfirm({ root: ROOT, jobBizId: j2.bizId, decision: 'retry' })
  ok(resolved.status === 'pending', '裁决后回队列', resolved.status)
  mockAdapter.setBehavior('success')
  await appApi.jobs.runOnce({ root: ROOT })
  const d3 = await appApi.jobs.get({ root: ROOT, jobBizId: j2.bizId })
  ok(d3.status === 'succeeded', '重新提交 → succeeded', d3.status)
  ok(String(d3.providerJobId).startsWith('mock-image-success-'), '拿到新的服务商任务号', String(d3.providerJobId))
  ok(d3.attempts.some((a) => a.errorType === 'confirmed_unaccepted'), '留下"确认未接受"痕迹')
  // 只有 unknown 才需要裁决；succeeded 再裁决必须拒绝
  let doneResolve = null
  try { await appApi.jobs.resolveNeedsConfirm({ root: ROOT, jobBizId: d3.bizId, decision: 'retry' }) } catch (e) { doneResolve = e }
  ok(doneResolve?.code === 'badState', '非 unknown 不进入裁决（badState）', String(doneResolve?.code))

  // ---------- 4 生成失败 + 重试（R-045：新任务） ----------
  head('4) 生成失败 → failed；retry = 建新任务、原任务不变')
  mockAdapter.setBehavior('generation_failed')
  const j4 = await appApi.jobs.create({ root: ROOT, ...img('会失败的任务') })
  await appApi.jobs.runOnce({ root: ROOT })
  const d4 = await appApi.jobs.get({ root: ROOT, jobBizId: j4.bizId })
  ok(d4.status === 'failed', '生成失败 → failed', d4.status)
  ok(d4.errorType === 'generation_failed', 'error_type = generation_failed', String(d4.errorType))
  ok(d4.retryable === true, 'retryable 随错误结构落库', String(d4.retryable))
  const attemptsBefore = d4.attempts.length
  const jobsBefore = countRows('doc_job')
  mockAdapter.setBehavior('success')
  const retried = await appApi.jobs.retry({ root: ROOT, jobBizId: j4.bizId })
  ok(retried.bizId !== j4.bizId, '重试返回新任务（不是同记录回 pending）', `${j4.bizId} → ${retried.bizId}`)
  ok(retried.request?.retriedFrom === j4.bizId, '新任务快照记 retriedFrom')
  const d4still = await appApi.jobs.get({ root: ROOT, jobBizId: j4.bizId })
  ok(d4still.status === 'failed', '原任务保持 failed', d4still.status)
  ok(d4still.attempts.length === attemptsBefore, '原任务 attempt 历史不变', String(d4still.attempts.length))
  ok(countRows('doc_job') === jobsBefore + 1, '任务数 +1（新任务，不是覆盖）', String(countRows('doc_job')))
  const d4done = await appApi.jobs.get({ root: ROOT, jobBizId: retried.bizId })
  ok(d4done.status === 'succeeded', '新任务提交并完成', d4done.status)

  // ---------- 4b 可重试失败自动重试（≤2 次，不新建 Job） ----------
  head('4b) 云端生成失败 5xx 自动重试 2 次后成功')
  mockAdapter.setBehavior('generation_flaky')
  mockAdapter.setFlakyFailures(2)
  const jobsBeforeAuto = countRows('doc_job')
  mockAdapter.resetStats()
  const autoJob = await appApi.jobs.create({ root: ROOT, ...img('自动重试任务') })
  await appApi.jobs.runOnce({ root: ROOT })
  const dAuto = await appApi.jobs.get({ root: ROOT, jobBizId: autoJob.bizId })
  const genAuto = dAuto.attempts.filter((a) => a.phase === 'generate')
  ok(dAuto.status === 'succeeded', '两次失败后第三次成功', dAuto.status)
  ok(genAuto.length === 3 && !genAuto[0].ok && !genAuto[1].ok && genAuto[2].ok,
    '生成尝试 3 次（2 次自动重试）', genAuto.map((a) => (a.ok ? 'ok' : 'x')).join(','))
  ok(genAuto[0].errorType === 'provider_error', '按可重试分类记录错误', String(genAuto[0].errorType))
  ok(mockAdapter.getStats().submits === 3, '提交 3 次（每次重试新 attempt）',
    String(mockAdapter.getStats().submits))
  ok(countRows('doc_job') === jobsBeforeAuto + 1, '没有新建 Job', String(countRows('doc_job')))

  mockAdapter.setBehavior('generation_content_rejected')
  mockAdapter.resetStats()
  const rejectJob = await appApi.jobs.create({ root: ROOT, ...img('内容拒绝不重试') })
  await appApi.jobs.runOnce({ root: ROOT })
  const dReject = await appApi.jobs.get({ root: ROOT, jobBizId: rejectJob.bizId })
  ok(dReject.status === 'failed' && dReject.errorType === 'content_rejected',
    '内容拒绝不可自动重试，直接 failed', `${dReject.status}/${dReject.errorType}`)
  ok(mockAdapter.getStats().submits === 1, '内容拒绝没有重新提交', String(mockAdapter.getStats().submits))
  mockAdapter.setBehavior('success')
  mockAdapter.setFlakyFailures(0)

  // ---------- 5 未知状态 ----------
  head('5) 未知状态：unknown + attempt.note')
  mockAdapter.setBehavior('unknown_state')
  const j5 = await appApi.jobs.create({ root: ROOT, ...img('状态未知任务') })
  await appApi.jobs.runOnce({ root: ROOT })
  const d5 = await appApi.jobs.get({ root: ROOT, jobBizId: j5.bizId })
  ok(d5.status === 'unknown', '转 unknown（不判失败）', d5.status)
  ok(d5.phase === 'generate', '仍在 generate 阶段', d5.phase)
  ok(d5.errorType === null && d5.errorCode === null, '没有写错误（不是失败）')
  const note5 = d5.attempts.map((a) => a.note ?? '').join(' | ')
  ok(d5.attempts.some((a) => a.errorType === 'unknown_state' && note5.includes('未知状态')),
    'attempt.note 记了未知状态', note5.slice(-60))
  mockAdapter.setBehavior('success')

  // ---------- 6 并发 ----------
  head('6) 并发：5 个 pending，同时执行不超过 2（池上限可覆盖）')
  mockAdapter.setBehavior('success')
  const batch = []
  for (let i = 1; i <= 5; i++) batch.push(await appApi.jobs.create({ root: ROOT, ...img('并发任务 ' + i) }))
  mockAdapter.resetStats()
  resetPoolPeaks()
  const r6 = await appApi.jobs.runOnce({ root: ROOT, concurrency: 2 })
  const st = mockAdapter.getStats()
  const ps6 = poolStatus()
  ok(r6.processed === 5, '一轮处理 5 条', String(r6.processed))
  ok(st.maxConcurrent === 2, '峰值并发 = 2', String(st.maxConcurrent))
  ok(ps6.image.peak === 2, '图池峰值 = 2（用 concurrency 覆盖）', String(ps6.image.peak))
  ok(ps6.video.peak === 0, '视频池本轮未占用', String(ps6.video.peak))
  const completed6 = await appApi.jobs.list({ root: ROOT, status: 'succeeded' })
  ok(batch.every((j) => completed6.some((x) => x.bizId === j.bizId)), '5 条都 succeeded')
  ok(st.submits >= 5, 'mock 记录到至少 5 次提交', String(st.submits))

  // ---------- 7 重启恢复 ----------
  head('7) 恢复：手工置 generating/generate → 重开库 + recover → succeeded')
  const j7 = await appApi.jobs.create({ root: ROOT, ...img('恢复任务') })
  closeAllSessions()
  {
    const db = openDb(DB)
    try {
      db.prepare(
        `UPDATE doc_job SET status = 'generating', phase = 'generate', provider_job_id = ?, submitted_at = ?, updated_at = ?
         WHERE biz_id = ?`,
      ).run('mock-image-success-99', Date.now(), Date.now(), j7.bizId)
    } finally { closeQuietly(db) }
  }
  {
    const db = openDb(DB)
    try {
      const rec = await recover(db, { concurrency: 2 })
      ok(rec.scanned >= 1, 'recover 扫到非终态任务', String(rec.scanned))
      const raw = db.prepare(`SELECT status FROM doc_job WHERE biz_id = ?`).get(j7.bizId)
      ok(raw.status === 'succeeded', 'recover 内已恢复为 succeeded', raw.status)
    } finally { closeQuietly(db) }
  }
  const d7 = await appApi.jobs.get({ root: ROOT, jobBizId: j7.bizId })
  ok(d7.status === 'succeeded', '重开连接读回 succeeded', d7.status)
  ok(d7.results.length === 1, '恢复时补登记了结果', String(d7.results.length))
  ok(d7.attempts.some((a) => a.phase === 'fetch' && a.ok), '恢复走了 fetch 阶段（没有重提）',
    d7.attempts.map((a) => a.phase).join(','))

  // ---------- 8 取消 ----------
  head('8) 取消 pending 任务')
  const j8 = await appApi.jobs.create({ root: ROOT, ...img('要取消的任务') })
  const c8 = await appApi.jobs.cancel({ root: ROOT, jobBizId: j8.bizId })
  ok(c8.status === 'cancelled', 'pending → cancelled', c8.status)
  const pending8 = await appApi.jobs.list({ root: ROOT, status: 'pending' })
  ok(!pending8.some((x) => x.bizId === j8.bizId), '不在 pending 列表里')
  const r8 = await appApi.jobs.runOnce({ root: ROOT })
  ok(r8.processed === 0, '取消的任务不会被提交', String(r8.processed))

  // ---------- 9 取消：已提交必须服务商确认（R-045） ----------
  head('9) 取消：queued / generating / unknown 无适配器取消 → 拒绝，状态不动')
  const jq = await appApi.jobs.create({
    root: ROOT, kind: 'image', providerId: NO_CANCEL_PROVIDER, modelId: 'nc-queued', request: { prompt: '排队' },
  })
  await appApi.jobs.runOnce({ root: ROOT })
  const q = await appApi.jobs.get({ root: ROOT, jobBizId: jq.bizId })
  ok(q.status === 'queued', '构造 queued', q.status)
  const qErr = await rejection(() => appApi.jobs.cancel({ root: ROOT, jobBizId: jq.bizId }))
  ok(qErr?.code === 'unsupported', 'queued 无适配器取消 → unsupported', String(qErr?.code))
  ok((await appApi.jobs.get({ root: ROOT, jobBizId: jq.bizId })).status === 'queued', 'queued 状态保持')

  const jg = await appApi.jobs.create({
    root: ROOT, kind: 'image', providerId: NO_CANCEL_PROVIDER, modelId: 'nc-generating', request: { prompt: '生成中' },
  })
  await appApi.jobs.runOnce({ root: ROOT })
  ok((await appApi.jobs.get({ root: ROOT, jobBizId: jg.bizId })).status === 'generating', '构造 generating')
  const gErr = await rejection(() => appApi.jobs.cancel({ root: ROOT, jobBizId: jg.bizId }))
  ok(gErr?.code === 'unsupported', 'generating 无适配器取消 → unsupported', String(gErr?.code))
  ok((await appApi.jobs.get({ root: ROOT, jobBizId: jg.bizId })).status === 'generating', 'generating 状态保持')

  const ju = await appApi.jobs.create({
    root: ROOT, kind: 'image', providerId: NO_CANCEL_PROVIDER, modelId: 'nc-unknown', request: { prompt: '状态未知' },
  })
  await appApi.jobs.runOnce({ root: ROOT })
  ok((await appApi.jobs.get({ root: ROOT, jobBizId: ju.bizId })).status === 'unknown', '构造 unknown')
  const uErr = await rejection(() => appApi.jobs.cancel({ root: ROOT, jobBizId: ju.bizId }))
  ok(uErr !== null, 'unknown 不能本地取消（报错）', String(uErr?.code))
  ok((await appApi.jobs.get({ root: ROOT, jobBizId: ju.bizId })).status === 'unknown',
    'unknown 保持原状态，等人工裁决')

  // ---------- 10 取消：submitting 无远端任务号 = pending 语义 ----------
  head('10) submitting 无远端任务号 → 本地取消')
  const jsub = await appApi.jobs.create({ root: ROOT, ...img('提交中假任务') })
  withSession(ROOT, (db) => {
    db.prepare(`UPDATE doc_job SET status = 'submitting', phase = 'submit', submitted_at = ? WHERE biz_id = ?`)
      .run(Date.now(), jsub.bizId)
  })
  const csub = await appApi.jobs.cancel({ root: ROOT, jobBizId: jsub.bizId })
  ok(csub.status === 'cancelled', 'submitting 无 jobId → cancelled', csub.status)
  ok(csub.providerJobId === null, '本地取消不保留远端任务号')
} finally {
  closeAllSessions()
  try { rmSync(ROOT, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) { console.log('失败项：' + fails.join('、')); process.exit(1) }
console.log('✅ PASS —— 任务执行基础设施 v1（迁移 27 + providers + jobs）')
