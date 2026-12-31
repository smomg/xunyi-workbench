#!/usr/bin/env node
/**
 * legacy14 自检 —— 双并发池 / 轮询间隔 / 可重试失败自动重试 / 下载进度与断点续传。
 *
 *   node tests/legacy14-test.mjs
 *
 * 覆盖：
 *   ① 迁移 43（doc_job_result.bytes_downloaded / temp_rel_path）
 *   ② 设置项 concurrency 6/4（1–20 校验）、jobPollIntervalMs（1000–60000 校验）
 *   ③ 8 图 + 6 视频：图池峰值 ≤6、视频池峰值 ≤4，两池独立（总计 10 并发）
 *   ④ loop 读设置；设置变更后下一拍生效
 *   ⑤ 云端生成失败（5xx）自动重试 ≤2：2 次失败后成功 → succeeded，3 次生成尝试、不新建 Job
 *   ⑥ 3 次失败 → failed；内容拒绝（不可重试）直接 failed；提交超时 → unknown 不重提
 *   ⑦ 下载中断保留 .part 与进度；启动恢复续传；只请求剩余字节
 *   ⑧ 服务端忽略 Range（200）→ 从头下载；最终大小与 sha256 校验通过
 *
 * 测试工程建在工作区（app/.tmp-legacy14-*），结束删除；不碰 app/.userdata 与 %APPDATA%。
 */

import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'
import { mockAdapter } from '../src/main/providers/registry.ts'
import { MOCK_PROVIDER_ID, MOCK_IMAGE_MODEL, MOCK_VIDEO_MODEL } from '../src/main/providers/mock.ts'
import { poolStatus, resetPoolPeaks, runOnce } from '../src/main/jobs/worker.ts'
import { startJobLoop } from '../src/main/jobs/loop.ts'
import { jobPoolConcurrency, jobPollIntervalMs } from '../src/main/settings/app-settings.ts'
import { openDb, closeQuietly } from '../src/main/db/connection.ts'
import { recover } from '../src/main/jobs/recover.ts'

const ROOT = fileURLToPath(new URL('../.tmp-legacy14-proj', import.meta.url))
const DATA = fileURLToPath(new URL('../.tmp-legacy14-data', import.meta.url))
const DB = join(ROOT, 'project.db')

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) {
    pass += 1
    console.log(`  ✅ ${name}${detail === undefined ? '' : `　${detail}`}`)
  } else {
    fail += 1
    fails.push(name)
    console.log(`  ❌ ${name}${detail === undefined ? '' : `　${detail}`}`)
  }
}
const head = (t) => console.log(`\n${t}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function catches(fn) {
  try { await fn(); return null } catch (e) { return e }
}
function countJobs() {
  const db = openDb(DB)
  try { return Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_job`).get().n ?? 0) } finally { closeQuietly(db) }
}
function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

// ---------- 本地 HTTP 服务：支持 Range / 忽略 Range / 中途断开 ----------
const BODY = Buffer.alloc(3 * 1024 * 1024 + 137)
for (let i = 0; i < BODY.length; i += 1) BODY[i] = (i * 31 + 7) % 251

const INTERRUPT_AT = 2 * 1024 * 1024 + 97
let serverMode = 'silent' // interrupt | range | ignore-range | silent
const requests = []
const server = createServer((req, res) => {
  if (!req.url.startsWith('/media.png')) {
    res.statusCode = 404
    res.end('not found')
    return
  }
  const range = String(req.headers.range ?? '')
  requests.push({ range: range || null, mode: serverMode })
  if (serverMode === 'silent') {
    res.statusCode = 500
    res.end('silent')
    return
  }
  const total = BODY.length
  res.setHeader('content-type', 'image/png')
  if (serverMode === 'ignore-range') {
    // 不支持 Range：即使带了 Range 也回 200 全量
    res.setHeader('content-length', String(total))
    res.end(BODY)
    return
  }
  const m = /^bytes=(\d+)-$/.exec(range)
  if (m) {
    const start = Number(m[1])
    if (start >= total) {
      res.statusCode = 416
      res.setHeader('content-range', `bytes */${total}`)
      res.end()
      return
    }
    res.statusCode = 206
    res.setHeader('content-range', `bytes ${start}-${total - 1}/${total}`)
    res.setHeader('content-length', String(total - start))
    res.end(BODY.subarray(start))
    return
  }
  if (serverMode === 'interrupt') {
    res.setHeader('content-length', String(total))
    res.write(BODY.subarray(0, INTERRUPT_AT), () => {
      setTimeout(() => { try { req.socket.destroy() } catch { /* ignore */ } }, 40)
    })
    return
  }
  res.setHeader('content-length', String(total))
  res.end(BODY)
})

let mediaUrl = ''

for (const dir of [ROOT, DATA]) rmSync(dir, { recursive: true, force: true })
mkdirSync(DATA, { recursive: true })
setAppMeta({ dataDir: DATA })

try {
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  mediaUrl = `http://127.0.0.1:${server.address().port}/media.png`
  mockAdapter.setLatency(1)
  mockAdapter.setBehavior('success')
  mockAdapter.setResultFormat('url')
  mockAdapter.setResultUrl(null)

  // ---------- 0 迁移 / 默认值 ----------
  head('0) 迁移 43 + 设置默认值')
  const proj = await appApi.project.create({ root: ROOT, name: 'legacy14 自检' })
  ok(proj.schemaVersion >= 43, 'schema_version ≥ 43', String(proj.schemaVersion))
  {
    const db = openDb(DB)
    try {
      const cols = db.prepare(`PRAGMA table_info(doc_job_result)`).all().map((r) => String(r.name))
      ok(cols.includes('bytes_downloaded') && cols.includes('temp_rel_path'),
        'doc_job_result 有 bytes_downloaded / temp_rel_path', cols.filter((c) => /bytes|temp/.test(c)).join(','))
    } finally { closeQuietly(db) }
  }
  const defaults = await appApi.settings.get()
  ok(defaults.concurrencyImage === 6 && defaults.concurrencyVideo === 4,
    '默认并发池 6 / 4', `${defaults.concurrencyImage}/${defaults.concurrencyVideo}`)
  ok(defaults.jobPollIntervalMs === 5000, '默认轮询间隔 5000ms', String(defaults.jobPollIntervalMs))
  const poolsDefault = jobPoolConcurrency()
  ok(poolsDefault.image === 6 && poolsDefault.video === 4,
    '设置读取函数返回 6 / 4', `${poolsDefault.image}/${poolsDefault.video}`)

  // ---------- 1 设置校验 ----------
  head('1) 设置范围校验（1–20 / 1000–60000）')
  const badImg = await catches(() => appApi.settings.save({ concurrencyImage: 21 }))
  ok(badImg !== null, '图片并发池 21 → 拒绝', badImg?.message)
  const badVideo = await catches(() => appApi.settings.save({ concurrencyVideo: 0 }))
  ok(badVideo !== null, '视频并发池 0 → 拒绝', badVideo?.message)
  const badPoll = await catches(() => appApi.settings.save({ jobPollIntervalMs: 500 }))
  ok(badPoll !== null, '轮询间隔 500 → 拒绝', badPoll?.message)
  const saved = await appApi.settings.save({ concurrencyImage: 6, concurrencyVideo: 4, jobPollIntervalMs: 5000 })
  ok(saved.concurrencyImage === 6 && saved.concurrencyVideo === 4 && saved.jobPollIntervalMs === 5000,
    '保存 6 / 4 / 5000', `${saved.concurrencyImage}/${saved.concurrencyVideo}/${saved.jobPollIntervalMs}`)

  // ---------- 2 双并发池 ----------
  head('2) 双并发池：8 图 + 6 视频，图 ≤6、视频 ≤4、两池独立')
  mockAdapter.setLatency(25)
  mockAdapter.resetStats()
  resetPoolPeaks()
  for (let i = 1; i <= 8; i += 1) {
    await appApi.jobs.create({
      root: ROOT, kind: 'image', providerId: MOCK_PROVIDER_ID, modelId: MOCK_IMAGE_MODEL,
      request: { prompt: `图池任务 ${i}` },
    })
  }
  for (let i = 1; i <= 6; i += 1) {
    await appApi.jobs.create({
      root: ROOT, kind: 'video', providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL,
      request: { prompt: `视频池任务 ${i}`, duration: 5, aspectRatio: '16:9' },
    })
  }
  resetPoolPeaks()
  const r2 = await appApi.jobs.runOnce({ root: ROOT })
  const ps = poolStatus()
  const st2 = mockAdapter.getStats()
  ok(ps.image.peak === 6, '图池峰值 = 6', String(ps.image.peak))
  ok(ps.image.peak <= ps.image.limit, '图池峰值不超过上限', `${ps.image.peak}/${ps.image.limit}`)
  ok(ps.video.peak === 4, '视频池峰值 = 4', String(ps.video.peak))
  ok(ps.video.peak <= ps.video.limit, '视频池峰值不超过上限', `${ps.video.peak}/${ps.video.limit}`)
  ok(r2.processed === 14, '一轮推进 14 条任务', String(r2.processed))
  ok(st2.maxConcurrent === 10, '两池合计峰值 10（互不占额度）', String(st2.maxConcurrent))
  ok(ps.image.limit === 6 && ps.video.limit === 4, '池上限来自设置 6 / 4', `${ps.image.limit}/${ps.video.limit}`)
  // 收尾：把 6 条视频推到终态（第 2 次查询才成功）
  await appApi.jobs.runOnce({ root: ROOT })
  await appApi.jobs.runOnce({ root: ROOT })
  mockAdapter.setLatency(1)

  // ---------- 3 轮询间隔 ----------
  head('3) loop 读设置；设置变更后下一拍生效')
  let loop = null
  {
    const db = openDb(DB)
    try {
      await appApi.settings.save({ jobPollIntervalMs: 1000 })
      loop = startJobLoop(db, { onError: () => { /* 不吞也不炸 */ } })
      await sleep(1400)
      ok(loop.runs >= 1, '1 秒间隔下已跑过一拍', String(loop.runs))
      await appApi.settings.save({ jobPollIntervalMs: 60000 })
      const runsAfterChange = loop.runs
      await sleep(1200)
      ok(loop.runs === runsAfterChange, '改成 60 秒后下一拍不再按 1 秒触发',
        `${runsAfterChange} → ${loop.runs}`)
      ok(jobPollIntervalMs() === 60000, 'loop 读到新间隔 60000', String(jobPollIntervalMs()))
    } finally {
      try { loop?.stop() } catch { /* ignore */ }
      closeQuietly(db)
      await appApi.settings.save({ jobPollIntervalMs: 5000 })
    }
  }

  // ---------- 4 可重试失败自动重试 ----------
  head('4) 云端生成失败自动重试 ≤2（attempt 递增、不新建 Job）')
  mockAdapter.setBehavior('generation_flaky')
  mockAdapter.setFlakyFailures(2)
  const jobsBefore = countJobs()
  mockAdapter.resetStats()
  const retryJob = await appApi.jobs.create({
    root: ROOT, kind: 'image', providerId: MOCK_PROVIDER_ID, modelId: MOCK_IMAGE_MODEL,
    request: { prompt: '连续失败 2 次后成功' },
  })
  await appApi.jobs.runOnce({ root: ROOT })
  const dRetry = await appApi.jobs.get({ root: ROOT, jobBizId: retryJob.bizId })
  const genAttempts = dRetry.attempts.filter((a) => a.phase === 'generate')
  const st4 = mockAdapter.getStats()
  ok(dRetry.status === 'succeeded', '2 次失败后第 3 次成功 → succeeded', dRetry.status)
  ok(genAttempts.length === 3, '生成阶段尝试 3 次（≤2 次自动重试）', String(genAttempts.length))
  ok(genAttempts[0].ok === false && genAttempts[1].ok === false && genAttempts[2].ok === true,
    '前两次失败、第三次成功', genAttempts.map((a) => (a.ok ? 'ok' : 'x')).join(','))
  ok(genAttempts[0].errorType === 'provider_error' && genAttempts[1].errorType === 'provider_error',
    '失败类型是明确可重试的 provider_error（5xx）', genAttempts.map((a) => a.errorType).join(','))
  const nos = dRetry.attempts.map((a) => a.attemptNo)
  ok(nos.every((n, i) => i === 0 || n > nos[i - 1]), 'attempt_no 严格递增，历史保留', nos.join(','))
  ok(st4.submits === 3, '共提交 3 次（初次 + 2 次自动重试）', String(st4.submits))
  ok(countJobs() === jobsBefore + 1, '只新建 1 个 Job（自动重试不新建任务）', String(countJobs()))

  mockAdapter.setFlakyFailures(3)
  const jobsBeforeExhaust = countJobs()
  const exhaustJob = await appApi.jobs.create({
    root: ROOT, kind: 'image', providerId: MOCK_PROVIDER_ID, modelId: MOCK_IMAGE_MODEL,
    request: { prompt: '连续失败 3 次' },
  })
  await appApi.jobs.runOnce({ root: ROOT })
  const dExhaust = await appApi.jobs.get({ root: ROOT, jobBizId: exhaustJob.bizId })
  ok(dExhaust.status === 'failed', '用尽 2 次自动重试后 failed', dExhaust.status)
  ok(dExhaust.attempts.filter((a) => a.phase === 'generate').length === 3,
    '生成尝试 3 次后停止', String(dExhaust.attempts.filter((a) => a.phase === 'generate').length))
  ok(dExhaust.errorType === 'provider_error' && dExhaust.retryable === true,
    '失败保留可重试分类等人工处理', `${dExhaust.errorType}/${dExhaust.retryable}`)
  ok(countJobs() === jobsBeforeExhaust + 1, '用尽后也没有新建 Job', String(countJobs()))

  head('5) 不可自动重试：内容拒绝 / 提交超时')
  mockAdapter.setBehavior('generation_content_rejected')
  mockAdapter.resetStats()
  const rejectedJob = await appApi.jobs.create({
    root: ROOT, kind: 'image', providerId: MOCK_PROVIDER_ID, modelId: MOCK_IMAGE_MODEL,
    request: { prompt: '内容拒绝' },
  })
  await appApi.jobs.runOnce({ root: ROOT })
  const dRejected = await appApi.jobs.get({ root: ROOT, jobBizId: rejectedJob.bizId })
  const stRejected = mockAdapter.getStats()
  ok(dRejected.status === 'failed' && dRejected.errorType === 'content_rejected',
    '内容拒绝直接 failed', `${dRejected.status}/${dRejected.errorType}`)
  ok(stRejected.submits === 1, '没有重新提交', String(stRejected.submits))
  ok(dRejected.attempts.filter((a) => a.phase === 'generate').length === 1,
    '只尝试 1 次', String(dRejected.attempts.filter((a) => a.phase === 'generate').length))

  mockAdapter.setBehavior('submit_timeout')
  mockAdapter.resetStats()
  const timeoutJob = await appApi.jobs.create({
    root: ROOT, kind: 'image', providerId: MOCK_PROVIDER_ID, modelId: MOCK_IMAGE_MODEL,
    request: { prompt: '提交超时' },
  })
  await appApi.jobs.runOnce({ root: ROOT })
  const dTimeout = await appApi.jobs.get({ root: ROOT, jobBizId: timeoutJob.bizId })
  const submitsAfterTimeout = mockAdapter.getStats().submits
  await appApi.jobs.runOnce({ root: ROOT })
  ok(dTimeout.status === 'unknown', '提交超时 → unknown', dTimeout.status)
  ok(mockAdapter.getStats().submits === submitsAfterTimeout, '再跑一轮也不自动重提',
    `${submitsAfterTimeout} → ${mockAdapter.getStats().submits}`)
  mockAdapter.setBehavior('success')
  mockAdapter.setFlakyFailures(0)

  // ---------- 6 下载：中断 / 续传 / Range ----------
  head('6) 下载中断保留 .part 与进度；启动恢复只请求剩余字节')
  const char = await appApi.asset.create({ root: ROOT, assetType: 'character', name: '下载测试' })
  mockAdapter.setResultUrl(mediaUrl)

  async function createImageJob(prompt) {
    return appApi.jobs.create({
      root: ROOT, kind: 'image', providerId: MOCK_PROVIDER_ID, modelId: MOCK_IMAGE_MODEL,
      request: { prompt, assetType: 'character', assetBizId: char.bizId },
    })
  }

  serverMode = 'interrupt'
  requests.length = 0
  const resumeJob = await createImageJob('下载中断后续传')
  await appApi.jobs.runOnce({ root: ROOT })
  const dPartial = await appApi.jobs.get({ root: ROOT, jobBizId: resumeJob.bizId })
  const partial = dPartial.results[0]
  const partAbs = partial?.tempRelPath ? join(ROOT, ...partial.tempRelPath.split('/')) : ''
  const partSize = partAbs && existsSync(partAbs) ? statSync(partAbs).size : 0
  ok(dPartial.status === 'succeeded', '任务成功（下载失败只落在结果行）', dPartial.status)
  ok(partial?.fileStatus === 'download_failed', '结果 file_status = download_failed', String(partial?.fileStatus))
  ok(partial?.bytesDownloaded > 0 && partial.bytesDownloaded <= partSize,
    '进度已落库且不超过 .part 实际大小', `${partial?.bytesDownloaded}/${partSize}`)
  ok(partial?.tempRelPath !== null && partSize > 0, '保留 .part 与 temp_rel_path', String(partial?.tempRelPath))
  const tcPartial = await appApi.taskCenter.detail({ projectPath: ROOT, jobBizId: resumeJob.bizId })
  ok(tcPartial.results[0].totalBytes === BODY.length, '详情显示服务端声明的总大小',
    String(tcPartial.results[0].totalBytes))
  ok(tcPartial.results[0].resumable === true, '详情标记可「继续下载」')

  // 启动恢复：服务端支持 Range → 只请求剩余字节
  serverMode = 'range'
  requests.length = 0
  const submitsBeforeRecover = mockAdapter.getStats().submits
  closeAllSessions()
  {
    const db = openDb(DB)
    try {
      const rec = await recover(db)
      ok(rec.downloadsResumed === 1, 'recover 续传 1 条未完成结果', String(rec.downloadsResumed))
      ok(rec.downloaded === 1 || rec.downloadsFailed === 0, 'recover 内续传成功', JSON.stringify(rec))
    } finally { closeQuietly(db) }
  }
  const dResumed = await appApi.jobs.get({ root: ROOT, jobBizId: resumeJob.bizId })
  const resumed = dResumed.results[0]
  const resumedAbs = resumed?.localPath ? join(ROOT, ...resumed.localPath.split('/')) : ''
  const rangeReq = requests.find((r) => r.range)
  ok(rangeReq !== undefined && rangeReq.range === `bytes=${partSize}-`,
    '续传请求带 Range: bytes=已下载字节-', rangeReq?.range ?? '（无）')
  ok(resumed?.fileStatus === 'downloaded', '续传后 file_status = downloaded', String(resumed?.fileStatus))
  ok(resumed?.tempRelPath === null && resumed?.bytesDownloaded === 0, '成功后清 temp/进度')
  ok(resumedAbs && statSync(resumedAbs).size === BODY.length, '最终大小 = 服务端总长',
    resumedAbs ? String(statSync(resumedAbs).size) : 'missing')
  ok(resumedAbs && sha256(readFileSync(resumedAbs)) === sha256(BODY), '最终 sha256 校验通过')
  ok(!partAbs || !existsSync(partAbs), '完成后 .part 已删除')
  ok(mockAdapter.getStats().submits === submitsBeforeRecover, '恢复没有重新提交任务')

  // ---------- 7 服务端忽略 Range：从头下载 ----------
  head('7) 服务端不支持 Range（200）→ 从头下载，校验通过')
  serverMode = 'interrupt'
  requests.length = 0
  const ignoreJob = await createImageJob('忽略 Range 从头下载')
  await appApi.jobs.runOnce({ root: ROOT })
  const dIgnorePartial = await appApi.jobs.get({ root: ROOT, jobBizId: ignoreJob.bizId })
  ok(dIgnorePartial.results[0]?.fileStatus === 'download_failed', '先构造下载中断',
    String(dIgnorePartial.results[0]?.fileStatus))

  serverMode = 'ignore-range'
  requests.length = 0
  const redownload = await appApi.taskCenter.redownload({ projectPath: ROOT, jobBizId: ignoreJob.bizId })
  const ignoreReq = requests.find((r) => r.range)
  const dIgnore = await appApi.jobs.get({ root: ROOT, jobBizId: ignoreJob.bizId })
  const ignoreAbs = dIgnore.results[0]?.localPath ? join(ROOT, ...dIgnore.results[0].localPath.split('/')) : ''
  ok(redownload.downloaded === 1 && redownload.failed === 0, '继续下载成功 1 条',
    `${redownload.downloaded}/${redownload.failed}`)
  ok(ignoreReq !== undefined, '确实带了 Range（服务端不支持）', ignoreReq?.range ?? '（无）')
  ok(dIgnore.results[0]?.fileStatus === 'downloaded', '结果 downloaded', String(dIgnore.results[0]?.fileStatus))
  ok(ignoreAbs && statSync(ignoreAbs).size === BODY.length, '200 从头下载后大小正确',
    ignoreAbs ? String(statSync(ignoreAbs).size) : 'missing')
  ok(ignoreAbs && sha256(readFileSync(ignoreAbs)) === sha256(BODY), '从头下载的 sha256 校验通过')
  ok(dIgnore.results[0]?.tempRelPath === null && dIgnore.results[0]?.bytesDownloaded === 0,
    '成功后清 temp/进度')

  // ---------- 8 下载失败不自动重新生成 ----------
  head('8) 下载失败不自动重新生成（任务不重提交）')
  const submitsBeforeDownloadFail = mockAdapter.getStats().submits
  serverMode = 'silent'
  const failJob = await createImageJob('下载 500 失败')
  await appApi.jobs.runOnce({ root: ROOT })
  const dFail = await appApi.jobs.get({ root: ROOT, jobBizId: failJob.bizId })
  ok(dFail.status === 'succeeded', '下载失败后任务仍 succeeded（R-004）', dFail.status)
  ok(dFail.results[0]?.fileStatus === 'download_failed', '结果 download_failed', String(dFail.results[0]?.fileStatus))
  ok(mockAdapter.getStats().submits === submitsBeforeDownloadFail + 1,
    '只产生 1 次提交（没有为下载失败重新生成）',
    `${submitsBeforeDownloadFail} → ${mockAdapter.getStats().submits}`)
} catch (e) {
  fail += 1
  fails.push('未捕获异常')
  console.log('  ❌ 未捕获异常：', e?.stack ?? e)
} finally {
  mockAdapter.setBehavior('success')
  mockAdapter.setFlakyFailures(0)
  mockAdapter.setResultUrl(null)
  mockAdapter.setLatency(8)
  serverMode = 'silent'
  closeAllSessions()
  await new Promise((resolve) => server.close(resolve))
  for (const dir of [ROOT, DATA]) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log(`失败项：${fails.join('、')}`)
  process.exit(1)
}
console.log('✅ PASS —— legacy14（双并发池 / 轮询间隔 / 自动重试 / 下载续传）')
