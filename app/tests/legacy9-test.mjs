#!/usr/bin/env node
/**
 * legacy9 自检 —— 磁盘不足暂停下载 + 余额不足暂停服务商 + 错误类型对齐。
 *
 *   node .cache/legacy9-test.mjs
 *
 * 依赖文档：
 *   《总体设计》4.4 / 第五部分验收「磁盘空间不足时暂停下载」「API 余额不足有明确提示」
 *   E12 第六轮 表 3：DISK_FULL 暂停下载 / INSUFFICIENT_BALANCE 暂停该服务商相关任务 /
 *                     CONTENT_REJECTED 明确显示服务商拒绝 / RESULT_EXPIRED 结果已过期
 *   技术架构 §13.2 必须模拟的异常：7) 磁盘空间不足、8) API Key 失效（同类鉴权链路）
 *
 * 覆盖 5 个场景：
 *   1) 空间不足 → download_failed / disk_full、任务 succeeded、可重新下载
 *   2) 402 → insufficient_balance、服务商进入暂停
 *   3) 暂停后提交 → 保持 pending、不发生请求
 *   4) 恢复服务商 → 可提交
 *   5) content_rejected 映射（含「判不出来保持原分类」与 result_expired 判据）
 */

import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'
import { appSettingsFile } from '../src/main/settings/app-settings.ts'
import { mockAdapter, registerProvider, unregisterProvider } from '../src/main/providers/registry.ts'
import { OpenAIImageAdapter } from '../src/main/providers/openai-image.ts'
import { MOCK_PNG_BASE64 } from '../src/main/providers/mock.ts'
import {
  DISK_FULL_MESSAGE,
  MIN_FREE_RESERVE_BYTES,
  setFreeSpaceProbeForTest,
} from '../src/main/jobs/disk-space.ts'
import { DownloadError, downloadFailureErrorType } from '../src/main/jobs/download.ts'
import {
  INSUFFICIENT_BALANCE_MESSAGE,
  looksLikeContentRejected,
  looksLikeInsufficientBalance,
} from '../src/main/providers/error-classify.ts'
import { ProviderError } from '../src/main/providers/types.ts'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const STAMP = Date.now()
const ROOT = join(HERE, `legacy9-${STAMP}`)
/** 应用数据目录放 .cache 里（不碰 %APPDATA%、不碰 app/.userdata） */
const DATA = join(HERE, `legacy9-data-${STAMP}`)

const PROVIDER = 'legacy9-p402'
const MODEL = 'legacy9-img'

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

// ---------- 假服务商：真 OpenAIImageAdapter + 注入 fetch ----------
let mode = '402'
let calls = 0
const adapter = new OpenAIImageAdapter({
  config: { baseUrl: 'https://api.legacy9.test/v1', model: MODEL },
  providerId: PROVIDER,
  getApiKey: async () => 'test-key',
  fetchImpl: async () => {
    calls += 1
    if (mode === '402') {
      return jsonResponse(402, { error: { code: 'insufficient_balance', message: '余额不足，请充值' } })
    }
    if (mode === 'content') {
      return jsonResponse(400, {
        error: { code: 'content_policy_violation', message: 'rejected by the safety system' },
      })
    }
    if (mode === 'plain400') {
      return jsonResponse(400, { error: { code: 'invalid_request_error', message: 'bad size' } })
    }
    return jsonResponse(200, { data: [{ b64_json: MOCK_PNG_BASE64 }] })
  },
})

registerProvider(adapter)

const createJob = (providerId, modelId, prompt) => appApi.jobs.create({
  root: ROOT,
  kind: 'image',
  providerId,
  modelId,
  shotBizId: 'S002',
  request: { prompt, assetType: 'shot', assetBizId: 'S002' },
})

const getJob = (bizId) => appApi.jobs.get({ root: ROOT, jobBizId: bizId })

try {
  setAppMeta({ dataDir: DATA })

  // ---------- 0 工程 ----------
  head('0) 建工程（迁移 23 + 37）')
  const proj = await appApi.project.create({ root: ROOT, name: 'legacy9 自检' })
  ok(proj.schemaVersion >= 35, 'schema 已升到最新', String(proj.schemaVersion))

  // ---------- 1 磁盘空间不足 ----------
  head('1) 磁盘空间不足 → 结果 download_failed / disk_full，任务 succeeded')
  mockAdapter.setBehavior('success')
  mockAdapter.setResultFormat('b64')
  const j1 = await createJob('mock', 'mock-image-1', '磁盘空间不足测试')
  setFreeSpaceProbeForTest(() => MIN_FREE_RESERVE_BYTES - 1)
  const run1 = await appApi.jobs.runOnce({ root: ROOT })
  ok(run1.processed === 1, 'runOnce 提交了任务', String(run1.processed))
  const d1 = await getJob(j1.bizId)
  ok(d1.status === 'succeeded', '任务仍是 succeeded（R-004）', d1.status)
  ok(d1.results.length === 1, '登记了 1 条结果', String(d1.results.length))
  ok(d1.results[0].fileStatus === 'download_failed', '结果 file_status = download_failed', d1.results[0].fileStatus)
  ok(d1.results[0].meta?.downloadErrorType === 'disk_full', '结果 error_type = disk_full',
    String(d1.results[0].meta?.downloadErrorType))
  ok(d1.results[0].meta?.downloadError === DISK_FULL_MESSAGE, '错误文案正确',
    String(d1.results[0].meta?.downloadError))
  ok(d1.attempts.every((a) => a.ok), '没有把下载失败记成任务失败', d1.attempts.map((a) => `${a.phase}:${a.ok}`).join(','))
  const tc1 = await appApi.taskCenter.detail({ projectPath: ROOT, jobBizId: j1.bizId })
  ok(tc1.results[0]?.errorType === 'disk_full', '任务中心详情带 disk_full', String(tc1.results[0]?.errorType))
  ok(tc1.results[0]?.downloadError === DISK_FULL_MESSAGE, '任务中心详情显示原因',
    String(tc1.results[0]?.downloadError))
  const run1b = await appApi.jobs.runOnce({ root: ROOT })
  ok(run1b.processed === 0, '不重试、不重新生成', String(run1b.processed))

  // 空间恢复 → 重新下载（复用 taskCenter.redownload，不重新生成）
  setFreeSpaceProbeForTest(null)
  const rd = await appApi.taskCenter.redownload({ projectPath: ROOT, jobBizId: j1.bizId })
  ok(rd.downloaded === 1 && rd.failed === 0, '空间恢复后重新下载成功', `成功 ${rd.downloaded} / 失败 ${rd.failed}`)
  const d1b = await getJob(j1.bizId)
  ok(d1b.status === 'succeeded', '重新下载不改任务状态', d1b.status)
  ok(d1b.results.length === 1 && d1b.results[0].fileStatus === 'downloaded', '结果已落盘',
    d1b.results[0].fileStatus)
  ok(d1b.providerJobId === d1.providerJobId, '没有重新提交（服务商任务号不变）',
    `${d1.providerJobId} → ${d1b.providerJobId}`)

  // ---------- 2 402 余额不足 ----------
  head('2) HTTP 402 → insufficient_balance + 服务商进入暂停')
  mode = '402'
  const j2 = await createJob(PROVIDER, MODEL, '余额不足测试')
  const callsBefore2 = calls
  await appApi.jobs.runOnce({ root: ROOT })
  const d2 = await getJob(j2.bizId)
  ok(calls > callsBefore2, '真的发出了 1 次提交请求', String(calls - callsBefore2))
  ok(d2.status === 'failed', '任务 failed', d2.status)
  ok(d2.errorType === 'insufficient_balance', 'error_type = insufficient_balance', String(d2.errorType))
  ok(d2.errorMessage === INSUFFICIENT_BALANCE_MESSAGE, '用户文案为任务书原文', String(d2.errorMessage))
  ok(d2.retryable === false, '不做自动重试', String(d2.retryable))
  const paused = await appApi.providers.paused()
  ok(paused.some((p) => p.providerId === PROVIDER), '服务商进入暂停列表',
    paused.map((p) => p.providerId).join(',') || '（空）')
  const settingsRaw = JSON.parse(readFileSync(appSettingsFile(), 'utf8'))
  ok(Array.isArray(settingsRaw.pausedProviders) && settingsRaw.pausedProviders.includes(PROVIDER),
    'app-settings.json 落盘 pausedProviders', JSON.stringify(settingsRaw.pausedProviders ?? null))

  // ---------- 3 暂停后提交 ----------
  head('3) 暂停后提交 → 任务保持 pending、不发生请求')
  mode = 'ok'
  const j3 = await createJob(PROVIDER, MODEL, '暂停期间的新任务')
  const callsBefore3 = calls
  const run3 = await appApi.jobs.runOnce({ root: ROOT })
  ok(run3.processed === 0, '不提交（processed = 0）', String(run3.processed))
  ok(run3.skippedPaused.some((x) => x.jobBizId === j3.bizId), 'runOnce 返回跳过清单')
  const reason3 = run3.skippedPaused.find((x) => x.jobBizId === j3.bizId)?.reason ?? ''
  ok(reason3.includes('已暂停') && reason3.includes('恢复'), '给出明确原因', reason3)
  ok(calls === callsBefore3, '没有发出任何请求', String(calls - callsBefore3))
  const d3 = await getJob(j3.bizId)
  ok(d3.status === 'pending', '任务保持 pending', d3.status)
  ok(d3.attempts.length === 0, '没有产生请求 / 扣费尝试记录', String(d3.attempts.length))
  let submitOneErr = null
  try {
    await appApi.taskCenter.submitOne({ projectPath: ROOT, jobBizId: j3.bizId })
  } catch (e) {
    submitOneErr = e
  }
  ok(Boolean(submitOneErr && String(submitOneErr.message).includes('已暂停')),
    '单条提交同样被挡下并返回原因', String(submitOneErr?.message ?? '（没有报错）'))

  // ---------- 4 恢复服务商 ----------
  head('4) 恢复服务商 → 可以提交')
  const afterResume = await appApi.providers.resume({ providerId: PROVIDER })
  ok(!afterResume.some((p) => p.providerId === PROVIDER), '恢复后移出暂停列表')
  const callsBefore4 = calls
  const run4 = await appApi.jobs.runOnce({ root: ROOT })
  ok(run4.processed === 1 && run4.skippedPaused.length === 0, '恢复后正常提交',
    `processed ${run4.processed} / skipped ${run4.skippedPaused.length}`)
  ok(calls > callsBefore4, '真的发出了提交请求')
  const d4 = await getJob(j3.bizId)
  ok(d4.status === 'succeeded', '暂停任务恢复后完成', d4.status)
  ok(d4.results.length === 1 && d4.results[0].fileStatus === 'downloaded', '结果已落盘',
    String(d4.results[0]?.fileStatus))

  // ---------- 5 错误类型对齐 ----------
  head('5) content_rejected 映射 / 判不出来保持原分类 / result_expired 判据')
  mode = 'content'
  const j5 = await createJob(PROVIDER, MODEL, '内容审核拒绝测试')
  await appApi.jobs.runOnce({ root: ROOT })
  const d5 = await getJob(j5.bizId)
  ok(d5.status === 'failed', '内容审核拒绝 → failed', d5.status)
  ok(d5.errorType === 'content_rejected', 'error_type = content_rejected', String(d5.errorType))
  ok(String(d5.errorMessage).includes('内容被拒绝'), '文案含「内容被拒绝」', String(d5.errorMessage))

  mode = 'plain400'
  const j5b = await createJob(PROVIDER, MODEL, '普通 400')
  await appApi.jobs.runOnce({ root: ROOT })
  const d5b = await getJob(j5b.bizId)
  ok(d5b.errorType === 'bad_request', '判不出来的 400 保持原有分类（bad_request）', String(d5b.errorType))

  ok(downloadFailureErrorType(new DownloadError('http', 'HTTP 404', 404), 3600_000) === 'result_expired',
    '有 retention + 404 → result_expired')
  ok(downloadFailureErrorType(new DownloadError('http', 'HTTP 404', 404), null) === 'download_failed',
    '没有 retention 时保持 download_failed')
  ok(downloadFailureErrorType(new DownloadError('disk_full', DISK_FULL_MESSAGE), null) === 'disk_full',
    '磁盘满 → disk_full')
  ok(downloadFailureErrorType(new Error('socket hang up'), null) === 'download_failed',
    '其它下载失败 → download_failed')

  ok(looksLikeInsufficientBalance(402, '') === true, 'HTTP 402 判为余额不足')
  ok(looksLikeInsufficientBalance(429, '{"error":{"code":"insufficient_quota"}}') === true,
    '响应体含 quota → 余额不足')
  ok(looksLikeInsufficientBalance(400, '账户余额不足') === true, '响应体含「余额」→ 余额不足')
  ok(looksLikeContentRejected(400, '{"error":{"code":"content_policy_violation"}}') === true,
    'content_policy 信号 → 内容被拒绝')
  ok(looksLikeContentRejected(400, '{"error":{"message":"bad size"}}') === false,
    '普通 400 不误判为内容拒绝')
  ok(looksLikeInsufficientBalance(401, 'invalid api key') === false, '鉴权失败不被归成余额不足')
  ok(new ProviderError({ message: 'x', errorCode: 'auth', errorType: 'auth' }).errorType === 'auth',
    '既有错误结构不受影响')
} finally {
  setFreeSpaceProbeForTest(null)
  unregisterProvider(PROVIDER)
  closeAllSessions()
  try { rmSync(ROOT, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  try { rmSync(DATA, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) { console.log('失败项：' + fails.join('、')); process.exit(1) }
console.log('✅ PASS —— legacy9（磁盘不足暂停下载 + 余额不足暂停服务商 + 错误类型对齐）')
