/**
 * 任务执行器 —— 8.3 的「队列调度 / 提交执行 / 状态查询 / 结果获取」。
 *
 * 一条任务的流水线（8.1 / R-028）：
 *   pending --(runOnce)--> submitting --(服务商受理)--> queued
 *   --> generating --(云端完成)--> fetch --> succeeded
 *
 * 铁规则（8.4 / 8.5 / 9.6 / R-004 / R-028）：
 *   - 先写库再提交（建任务时已入库）
 *   - 提交结果未知 → unknown，**不自动重提**
 *   - 生成失败 → failed，记录 error_type
 *   - 查询到未知状态 → unknown（不判失败），下一轮继续查询确认
 *   - 下载/取结果失败 → 任务仍走 succeeded，失败只落在 result.file_status（R-004）
 *
 * 只碰 doc_job* 与适配器，不碰旧 task 表。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { JobPoolStatus, JobResultRow, JobRow } from '@shared/ipc-contract'
import { getProvider, hasProvider } from '../providers/registry.ts'
import {
  type FetchResult,
  type JobRequest,
  ProviderError,
  type ProviderAdapter,
} from '../providers/types.ts'
import {
  addAttempt,
  addResult,
  getJobById,
  getJobRow,
  JobError,
  updateJob,
} from './store.ts'
import { JOB_STATUS_LABEL } from '../../shared/status.ts'
import { downloadJobResults, type DownloadSummary } from './result-download.ts'
import { rootOfDb } from './download.ts'
import { isProviderPaused, isQueuePaused, jobPollIntervalMs, jobPoolConcurrency, pauseProvider } from '../settings/app-settings.ts'
import mainI18n from '../i18n.ts'

/**
 * 旧参数 / 恢复流程的默认并发（恢复过程限制并发，8.6 最后一句）。
 * 注意：**任务池的默认值不在这里** —— 图池 / 视频池读应用设置（FR-5.3：6 / 4）。
 */
export const DEFAULT_CONCURRENCY = 2
/** 单池硬上限（设置允许 1–20） */
export const MAX_CONCURRENCY = 20

const POOL_HARD_MAX = 20

function clampPoolLimit(raw: number | undefined, fallback: number): number {
  const v = Number(raw)
  if (!Number.isFinite(v) || v < 1) return fallback
  return Math.min(POOL_HARD_MAX, Math.max(1, Math.floor(v)))
}

export type PoolKind = 'image' | 'video'

function poolKindOf(jobKind: string): PoolKind {
  // image 与 image_edit 都进图池；只有 video 进视频池
  return jobKind === 'video' ? 'video' : 'image'
}

/**
 * 双池独立计数（FR-5.3）。两池互不占额度；上限可由设置改变，
 * 释放时唤醒等待者（下一轮用新上限重新判断）。
 */
class PoolGate {
  private active = 0
  private peak = 0
  private waiters: (() => void)[] = []

  async acquire(limit: number): Promise<void> {
    while (this.active >= limit) {
      await new Promise<void>((resolve) => this.waiters.push(resolve))
    }
    this.active += 1
    if (this.active > this.peak) this.peak = this.active
  }

  release(): void {
    if (this.active > 0) this.active -= 1
    const next = this.waiters.shift()
    if (next) next()
  }

  async run<T>(limit: number, fn: () => Promise<T>): Promise<T> {
    await this.acquire(limit)
    try {
      return await fn()
    } finally {
      this.release()
    }
  }

  snapshot(limit: number): { active: number; limit: number; peak: number } {
    return { active: this.active, limit, peak: this.peak }
  }

  resetPeak(): void {
    this.peak = this.active
  }
}

const gates: Record<PoolKind, PoolGate> = { image: new PoolGate(), video: new PoolGate() }

/**
 * 当前双池实时占用（FR-5.3）：
 *   active = 此刻真正在执行的任务数（进程内实测，不估算）；
 *   limit  = 设置里的上限；peak = 进程内峰值（诊断 / 测试）。
 */
export function poolStatus(): JobPoolStatus {
  const limits = jobPoolConcurrency()
  return {
    image: gates.image.snapshot(limits.image),
    video: gates.video.snapshot(limits.video),
  }
}

/** 测试 / 诊断：把峰值重置为当前 active，不动正在执行的任务 */
export function resetPoolPeaks(): void {
  gates.image.resetPeak()
  gates.video.resetPeak()
}

function jobRequestOf(row: JobRow, db: DatabaseSync): JobRequest {
  return {
    // 适配器只认媒体种类；image_edit 在协议上仍是「图片编辑」请求
    kind: row.kind === 'video' ? 'video' : 'image',
    providerId: row.providerId,
    modelId: row.modelId,
    request: row.request ?? {},
    jobBizId: row.bizId,
    episodeBizId: row.episodeBizId,
    shotBizId: row.shotBizId,
    root: rootOfDb(db) ?? undefined,
  }
}

/**
 * image_edit 任务的来源信息 → 每条结果 `meta_json`（功能设计 8.5）：
 * 源图片 ID、修改区域、修改要求、模型与参数。
 * 结果本身仍是一条图片文件；保存为候选走 `media.saveResult`（R-026）。
 */
function editMetaOf(job: JobRow): Record<string, unknown> | null {
  if (job.kind !== 'image_edit') return null
  const r = job.request ?? {}
  return {
    source_version_biz_id: typeof r.baseVersionBizId === 'string' ? r.baseVersionBizId : null,
    region: r.region ?? null,
    requirement: typeof r.requirement === 'string' ? r.requirement : null,
    mask_hash: typeof r.maskHash === 'string' ? r.maskHash : null,
    model_params: {
      providerId: job.providerId,
      modelId: job.modelId,
      size: typeof r.size === 'string' ? r.size : null,
    },
  }
}

/** 登记结果；局部优化再加一份来源 meta（不改任务主状态） */
function addResults(db: DatabaseSync, job: JobRow, results: FetchResult[]): JobResultRow[] {
  const editMeta = editMetaOf(job)
  return results.map((r) => addResult(db, job.id, editMeta
    ? { ...r, meta: { ...(r.meta ?? {}), ...editMeta } }
    : r))
}

/** 把任何异常收敛成 ProviderError，保证 error_type 一定写得出来 */
function asProviderError(e: unknown): ProviderError {
  if (e instanceof ProviderError) return e
  if (e instanceof JobError) {
    return new ProviderError({ message: e.message, errorCode: e.code, errorType: e.code, retryable: false })
  }
  const err = e as Error
  return new ProviderError({
    message: err?.message ?? String(e),
    errorCode: 'unknown',
    errorType: 'unknown',
    retryable: false,
  })
}

/**
 * 余额不足 → 把服务商加入暂停列表（E12 第六轮表 3 INSUFFICIENT_BALANCE）。
 * 写应用设置失败不能掩盖任务本身的失败原因，这里只吞掉设置写入异常。
 */
function pauseProviderOfJob(db: DatabaseSync, jobId: number): void {
  try {
    pauseProvider(getJobById(db, jobId).providerId)
  } catch {
    /* 应用设置不可写（如无数据目录）时跳过暂停，任务错误照常落库 */
  }
}

function failJob(db: DatabaseSync, jobId: number, err: ProviderError, phase: 'submit' | 'generate' | 'fetch'): JobRow {
  const balance = err.errorType === 'insufficient_balance'
  if (balance) pauseProviderOfJob(db, jobId)
  return updateJob(db, jobId, {
    status: 'failed',
    phase,
    errorCode: err.errorCode,
    errorType: err.errorType,
    // 任务书规定文案：不改写成服务商原文
    errorMessage: balance ? mainI18n.t('mainProviders.openaiImage.insufficientBalance') : err.message,
    retryable: err.retryable,
    finishedAt: Date.now(),
  })
}

/**
 * 提交前检查暂停列表：命中时**不建请求、不扣费**，任务保持 pending。
 * 返回明确原因（给任务中心 / 接口调用方展示）。
 */
function pausedSubmitReason(providerId: string): string | null {
  try {
    if (!isProviderPaused(providerId)) return null
  } catch {
    return null
  }
  return mainI18n.t('mainJobs.worker.pausedSubmitReason', { providerId })
}

/** 任务状态文案按当前语言取；未知状态原样返回（与 JOB_STATUS_LABEL 的兜底一致） */
function statusLabelOf(status: string): string {
  if (status in JOB_STATUS_LABEL) {
    const key = `taskCenter.status.${status}`
    return mainI18n.t(key as never) as string
  }
  return status
}

// ---------- 取结果 ----------

/** 服务商登记的结果保留期限；拿不到按 null（= 未知，不据此判结果过期） */
function resultRetentionOf(adapter: ProviderAdapter): number | null {
  try {
    return adapter.getProviderInfo().taskCapability.resultRetentionMs
  } catch {
    return null
  }
}

/**
 * 取到结果后立刻落盘（8.7）。
 *
 * 具体落盘 / 断点续传 / 进度在 `jobs/result-download.ts`：
 * 图片 → IMG_，视频 → VID_；只登记 `doc_media_file` 并写 `doc_job_result.local_path`
 * / `file_status`。**不建 doc_media_version**（R-026）。视频落盘成功后额外写一条
 * `doc_media_usage`，把「任务用了哪一版输入图片」固定下来。
 *
 * 下载失败**不重新生成**：只把这一条 result 标 failed 并记下原因，任务仍 succeeded（R-004）。
 */
async function downloadResults(
  db: DatabaseSync,
  job: JobRow,
  rows: JobResultRow[],
  results: FetchResult[],
  resultRetentionMs: number | null = null,
): Promise<DownloadSummary> {
  return downloadJobResults(db, job, rows, {
    urls: results.map((r) => r.url),
    resultRetentionMs,
    recordUsage: true,
  })
}

async function doFetch(
  db: DatabaseSync,
  jobId: number,
  adapter: ProviderAdapter,
  providerJobId: string,
): Promise<void> {
  const started = Date.now()
  // 取结果属于「生成中」的后半程（phase=fetch）；从 queued 恢复过来时也先落到 generating
  updateJob(db, jobId, { status: 'generating', phase: 'fetch' })
  let results: FetchResult[]
  try {
    results = await adapter.fetchResult(providerJobId)
  } catch (e) {
    const pe = asProviderError(e)
    addAttempt(db, jobId, {
      phase: 'fetch',
      ok: false,
      errorType: pe.errorType,
      providerJobId,
      startedAt: started,
      note: mainI18n.t('mainJobs.worker.fetchFailedNote', { message: pe.message }),
    })
    // 8.5：下载失败 → 恢复原任务结果获取，不直接重新生成（状态停 generating）
    return
  }

  if (results.length === 0) {
    const pe = new ProviderError({
      message: mainI18n.t('mainJobs.worker.emptyResultAddresses'),
      errorCode: 'empty_result',
      errorType: 'generation_failed',
      retryable: false,
    })
    addAttempt(db, jobId, {
      phase: 'fetch',
      ok: false,
      errorType: pe.errorType,
      providerJobId,
      startedAt: started,
      note: pe.message,
    })
    failJob(db, jobId, pe, 'fetch')
    return
  }

  const job = getJobById(db, jobId)
  const rows: JobResultRow[] = addResults(db, job, results)
  const summary = await downloadResults(db, job, rows, results, resultRetentionOf(adapter))
  addAttempt(db, jobId, {
    phase: 'fetch',
    ok: true,
    providerJobId,
    startedAt: started,
    note: summary.total === 0
      ? mainI18n.t('mainJobs.worker.fetchRegisteredNoDownload', { count: rows.length })
      : summary.failed > 0 && summary.lastError
        ? mainI18n.t('mainJobs.worker.fetchSummaryWithError', {
          count: rows.length,
          downloaded: summary.downloaded,
          failed: summary.failed,
          lastError: summary.lastError,
        })
        : mainI18n.t('mainJobs.worker.fetchSummary', {
          count: rows.length,
          downloaded: summary.downloaded,
          failed: summary.failed,
        }),
  })
  // 下载失败**不重新生成**：任务按"结果已取到"结束（succeeded），失败只记在 result 上（R-004）
  updateJob(db, jobId, {
    status: 'succeeded',
    phase: 'fetch',
    errorCode: null,
    errorType: null,
    errorMessage: null,
    retryable: false,
    finishedAt: Date.now(),
  })
}

// ---------- 生成阶段（查询 → 可能取结果） ----------

/**
 * 可重试失败自动重试（FR-5.5 / 8.7「可重试：超时 / 429 / 5xx，自动重试 ≤2」）。
 *
 * 边界（绝不自动重试）：
 *   · 提交超时 / unknown（8.4：不自动重提）
 *   · 内容拒绝 / 余额不足 / 参数错误（需改输入 / 致命）
 *   · 下载失败（8.5：只恢复结果获取，不重新生成）
 * 只处理**云端生成失败**里明确登记为可重试的类型；其它一律直接 failed 等人工。
 */
export const AUTO_RETRY_MAX = 2

const AUTO_RETRYABLE_GENERATION_ERROR_TYPES: ReadonlySet<string> = new Set([
  'rate_limit',    // 429
  'provider_error', // 5xx
  'network',       // 网络中断
  'timeout',       // 生成阶段超时
])

/** 本任务已用掉的自动重试次数（attempt.note 留痕，历史不覆盖） */
function autoRetryUsed(db: DatabaseSync, jobId: number): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM doc_job_attempt
        WHERE job_id = ? AND phase = 'generate' AND ok = 0
          AND (note LIKE '%自动重试%' OR note LIKE '%auto-retry %/%')`,
    )
    .get(jobId) as { n?: number } | undefined
  return Number(row?.n ?? 0)
}

function isAutoRetryableGenerationError(err: ProviderError): boolean {
  return err.retryable === true && AUTO_RETRYABLE_GENERATION_ERROR_TYPES.has(err.errorType)
}

/** 提交一次自动重试；受理后立刻重新查询（attempt_no 递增，不新建 Job） */
async function autoRetryGeneration(
  db: DatabaseSync,
  jobId: number,
  adapter: ProviderAdapter,
  retryNo: number,
): Promise<void> {
  const row = getJobById(db, jobId)
  const started = Date.now()
  const req = jobRequestOf(row, db)

  let submit: Awaited<ReturnType<ProviderAdapter['submitJob']>>
  try {
    submit = await adapter.submitJob(req)
  } catch (e) {
    const pe = asProviderError(e)
    addAttempt(db, jobId, {
      phase: 'submit',
      ok: false,
      errorType: pe.errorType,
      startedAt: started,
      note: mainI18n.t('mainJobs.worker.autoRetrySubmitFailedNote', { message: pe.message }),
    })
    failJob(db, jobId, pe, 'submit')
    return
  }

  const hasImmediate = Array.isArray(submit.immediate) && submit.immediate.length > 0
  if (submit.accepted !== 'unknown' && !hasImmediate
    && (submit.accepted === 'rejected' || !submit.providerJobId)) {
    const pe = new ProviderError({
      message: submit.note ?? mainI18n.t('mainJobs.worker.autoRetryRejected'),
      errorCode: 'submit_rejected',
      errorType: 'submit_rejected',
      retryable: false,
    })
    addAttempt(db, jobId, {
      phase: 'submit',
      ok: false,
      errorType: pe.errorType,
      startedAt: started,
      note: pe.message,
    })
    failJob(db, jobId, pe, 'submit')
    return
  }

  // unknown / 同步返回 / 已受理都交给共用落库；retryNo 让它把状态停在 generating
  await completeAcceptedSubmission(db, jobId, adapter, submit, started, { retryNo })
}

/** 查询报错前的判断：当前状态、错误类型、已用次数三者都允许才重试 */
function canAutoRetryGeneration(db: DatabaseSync, jobId: number, err: ProviderError): boolean {
  if (!isAutoRetryableGenerationError(err)) return false
  try {
    // R-045：unknown 只等人工裁决，恢复/轮询都不替用户决定
    if (getJobById(db, jobId).status === 'unknown') return false
  } catch {
    return false
  }
  return autoRetryUsed(db, jobId) < AUTO_RETRY_MAX
}

async function queryAndAdvance(
  db: DatabaseSync,
  jobId: number,
  adapter: ProviderAdapter,
  providerJobId: string,
): Promise<void> {
  const started = Date.now()
  let q
  try {
    q = await adapter.queryJob(providerJobId)
  } catch (e) {
    const pe = asProviderError(e)
    addAttempt(db, jobId, {
      phase: 'generate',
      ok: false,
      errorType: pe.errorType,
      providerJobId,
      startedAt: started,
      note: mainI18n.t('mainJobs.worker.queryFailedNote', { message: pe.message }),
    })
    // 连查询都没成功 → 不能断言失败；下次 recover / runOnce 再查
    return
  }

  if (q.state === 'failed') {
    const err = q.error ?? new ProviderError({
      message: mainI18n.t('mainJobs.worker.generationFailedNoReason'),
      errorCode: 'generation_failed',
      errorType: 'generation_failed',
      retryable: false,
    })
    if (canAutoRetryGeneration(db, jobId, err)) {
      const retryNo = autoRetryUsed(db, jobId) + 1
      addAttempt(db, jobId, {
        phase: 'generate',
        ok: false,
        errorType: err.errorType,
        providerJobId,
        startedAt: started,
        note: mainI18n.t('mainJobs.worker.autoRetryScheduledNote', {
          errorType: err.errorType,
          message: err.message,
          retryNo,
          max: AUTO_RETRY_MAX,
        }),
      })
      await autoRetryGeneration(db, jobId, adapter, retryNo)
      return
    }
    addAttempt(db, jobId, {
      phase: 'generate',
      ok: false,
      errorType: err.errorType,
      providerJobId,
      startedAt: started,
      note: mainI18n.t('mainJobs.worker.generationFailedNote', { message: err.message }),
    })
    failJob(db, jobId, err, 'generate')
    return
  }

  if (q.state === 'unknown') {
    // 9.6 / R-028：未知状态不能直接映射成失败；进 unknown，下一轮继续查询确认
    addAttempt(db, jobId, {
      phase: 'generate',
      ok: false,
      errorType: 'unknown_state',
      providerJobId,
      startedAt: started,
      note: q.error
        ? mainI18n.t('mainJobs.worker.unknownStateNoteWithError', { message: q.error.message })
        : mainI18n.t('mainJobs.worker.unknownStateNote'),
    })
    updateJob(db, jobId, { status: 'unknown', phase: 'generate' })
    return
  }

  if (q.state === 'pending' || q.state === 'running') {
    // 排队中 / 生成中 是两态：服务商已受理但还没开始 → queued
    const next = q.state === 'pending' ? 'queued' : 'generating'
    const stateLabel = q.state === 'pending'
      ? mainI18n.t('mainJobs.worker.cloudQueued')
      : mainI18n.t('mainJobs.worker.cloudGenerating')
    addAttempt(db, jobId, {
      phase: 'generate',
      ok: true,
      providerJobId,
      startedAt: started,
      note: typeof q.progress === 'number'
        ? mainI18n.t('mainJobs.worker.cloudProgressNoteWithProgress', {
          state: stateLabel,
          progress: q.progress,
        })
        : mainI18n.t('mainJobs.worker.cloudProgressNote', { state: stateLabel }),
    })
    updateJob(db, jobId, { status: next, phase: 'generate' })
    return
  }

  // succeeded
  addAttempt(db, jobId, {
    phase: 'generate',
    ok: true,
    providerJobId,
    startedAt: started,
    note: mainI18n.t('mainJobs.worker.cloudCompletedNote'),
  })
  updateJob(db, jobId, { status: 'generating', phase: 'fetch' })
  await doFetch(db, jobId, adapter, providerJobId)
}

/**
 * 从当前阶段接着跑（恢复 / 轮询共用）：generate 重新查询，fetch 重新取结果。
 * **绝不重新提交** —— 8.6。
 */
export async function continueJob(db: DatabaseSync, jobBizId: string): Promise<JobRow> {
  const found = db.prepare(`SELECT id FROM doc_job WHERE biz_id = ?`).get(jobBizId) as
    | { id?: number }
    | undefined
  if (!found) throw new JobError('jobNotFound', mainI18n.t('mainJobs.common.jobNotFound', { jobBizId }))
  return continueJobById(db, Number(found.id))
}

/** 按本地 id 续跑一条已提交任务（不重新提交） */
export async function continueJobById(db: DatabaseSync, jobId: number): Promise<JobRow> {
  const row = getJobById(db, jobId)
  if (!row.providerJobId) {
    throw new JobError('noProviderJobId', mainI18n.t('mainJobs.worker.noProviderJobIdContinue', {
      bizId: row.bizId,
    }))
  }
  const adapter = getProvider(row.providerId)
  if (row.phase === 'fetch') await doFetch(db, jobId, adapter, row.providerJobId)
  else await queryAndAdvance(db, jobId, adapter, row.providerJobId)
  return getJobById(db, jobId)
}

/**
 * 轮询一条已提交任务：查云端（generate）或重取结果（fetch）。
 * queued / generating / unknown 都要轮询 —— unknown 靠查询确认后回到
 * queued|generating 或 failed（R-028），**绝不能靠轮询重新提交**。
 * 查询出错不判失败，保留原状态等下一轮；服务商没了才明确失败。
 */
async function processRunningJob(db: DatabaseSync, jobId: number): Promise<void> {
  const row = getJobById(db, jobId)
  if (row.status !== 'queued' && row.status !== 'generating' && row.status !== 'unknown') return
  if (!row.providerJobId) return

  if (!hasProvider(row.providerId)) {
    const pe = new ProviderError({
      message: mainI18n.t('mainJobs.common.providerNotRegistered', { providerId: row.providerId }),
      errorCode: 'provider_not_found',
      errorType: 'unsupported',
      retryable: false,
    })
    addAttempt(db, jobId, {
      phase: row.phase,
      ok: false,
      errorType: pe.errorType,
      providerJobId: row.providerJobId,
      note: mainI18n.t('mainJobs.worker.pollFailedNote', { message: pe.message }),
    })
    failJob(db, jobId, pe, row.phase)
    return
  }

  try {
    await continueJobById(db, jobId)
  } catch (e) {
    const pe = asProviderError(e)
    addAttempt(db, jobId, {
      phase: row.phase,
      ok: false,
      errorType: pe.errorType,
      providerJobId: row.providerJobId,
      note: mainI18n.t('mainJobs.worker.pollExceptionRetainedNote', { message: pe.message }),
    })
  }
}

// ---------- 单条任务：提交 ----------

async function processPendingJob(db: DatabaseSync, jobId: number): Promise<void> {
  const row = getJobById(db, jobId)
  if (row.status !== 'pending') return

  const started = Date.now()
  updateJob(db, jobId, {
    status: 'submitting',
    phase: 'submit',
    submittedAt: started,
    errorCode: null,
    errorType: null,
    errorMessage: null,
    retryable: false,
  })

  let adapter: ProviderAdapter
  try {
    adapter = getProvider(row.providerId)
  } catch (e) {
    const pe = new ProviderError({
      message: asProviderError(e).message,
      errorCode: 'provider_not_found',
      errorType: 'unsupported',
      retryable: false,
    })
    addAttempt(db, jobId, { phase: 'submit', ok: false, errorType: pe.errorType, startedAt: started, note: pe.message })
    failJob(db, jobId, pe, 'submit')
    return
  }

  const req = jobRequestOf(row, db)
  const v = adapter.validateRequest(req)
  if (!v.ok) {
    const pe = new ProviderError({
      message: v.message,
      errorCode: v.code,
      errorType: 'unsupported',
      retryable: false,
    })
    addAttempt(db, jobId, { phase: 'submit', ok: false, errorType: pe.errorType, startedAt: started, note: pe.message })
    failJob(db, jobId, pe, 'submit')
    return
  }

  let submit
  try {
    submit = await adapter.submitJob(req)
  } catch (e) {
    const pe = asProviderError(e)
    addAttempt(db, jobId, {
      phase: 'submit',
      ok: false,
      errorType: pe.errorType,
      startedAt: started,
      note: mainI18n.t('mainJobs.worker.submitFailedNote', { message: pe.message }),
    })
    failJob(db, jobId, pe, 'submit')
    return
  }

  // 同步服务商：提交响应里直接带回结果 → 直接入库并完成，跳过 generate/fetch。
  // 注意必须放在 rejected/!providerJobId 之前：同步适配器没有远端任务号。
  const hasImmediate = Array.isArray(submit.immediate) && submit.immediate.length > 0
  if (submit.accepted !== 'unknown' && !hasImmediate
    && (submit.accepted === 'rejected' || !submit.providerJobId)) {
    const pe = new ProviderError({
      message: submit.note ?? mainI18n.t('mainJobs.worker.providerRejected'),
      errorCode: 'submit_rejected',
      errorType: 'submit_rejected',
      retryable: false,
    })
    addAttempt(db, jobId, {
      phase: 'submit',
      ok: false,
      errorType: pe.errorType,
      startedAt: started,
      note: pe.message,
    })
    failJob(db, jobId, pe, 'submit')
    return
  }

  await completeAcceptedSubmission(db, jobId, adapter, submit, started)
}

/**
 * 已受理 / 未知 / 同步返回三种结果的状态落库（runOnce 与单条提交共用）。
 *
 * 调用方必须已把任务写成「提交中」，且已排除「服务商明确拒绝」；
 * 这里只按 R-028 把 submitting 推到 unknown / succeeded / queued（或自动重试时 generating）。
 */
async function completeAcceptedSubmission(
  db: DatabaseSync,
  jobId: number,
  adapter: ProviderAdapter,
  submit: Awaited<ReturnType<ProviderAdapter['submitJob']>>,
  started: number,
  opts: { retryNo?: number } = {},
): Promise<void> {
  if (submit.accepted === 'unknown') {
    const note = submit.note ?? mainI18n.t('mainJobs.worker.submitUnknownNote')
    addAttempt(db, jobId, {
      phase: 'submit',
      ok: false,
      errorType: 'submit_timeout',
      startedAt: started,
      note,
    })
    // 8.4 / R-028：不能确认 → unknown，不自动重提
    updateJob(db, jobId, {
      status: 'unknown',
      phase: 'submit',
      providerJobId: null,
      errorCode: 'submit_unknown',
      errorType: 'submit_timeout',
      errorMessage: note,
      retryable: false,
      submittedAt: started,
    })
    return
  }

  // 同步服务商：提交响应里直接带回结果
  if (submit.immediate && submit.immediate.length > 0) {
    const fetched: FetchResult[] = submit.immediate.map((r) => ({
      mediaType: r.mediaType,
      url: r.resultUrl,
      ...(r.mimeType ? { meta: { ...(r.meta ?? {}), mimeType: r.mimeType } } : (r.meta ? { meta: r.meta } : {})),
    }))
    const job = getJobById(db, jobId)
    const rows: JobResultRow[] = addResults(db, job, fetched)
    const summary = await downloadResults(db, job, rows, fetched, resultRetentionOf(adapter))
    // 拆单请求的部分失败：成功结果保留、任务仍成功，失败逐条落在 attempt / 任务错误字段
    const partialFailures = submit.partialFailures ?? []
    const partialSummary = partialFailures.length > 0
      ? mainI18n.t('mainJobs.worker.partialFailureSummary', {
        count: partialFailures.length,
        details: partialFailures
          .map((f) => mainI18n.t('mainJobs.worker.partialFailureItem', {
            index: f.index,
            message: f.message,
          }))
          .join(mainI18n.t('mainJobs.common.listSeparator')),
        rows: rows.length,
      })
      : null
    if (partialSummary) {
      addAttempt(db, jobId, {
        phase: 'submit',
        ok: false,
        errorType: 'partial_failure',
        startedAt: started,
        note: partialSummary,
      })
    }
    addAttempt(db, jobId, {
      phase: 'submit',
      ok: true,
      startedAt: started,
      note: mainI18n.t('mainJobs.worker.syncReturnNote', { count: rows.length })
        + (summary.total > 0
          ? mainI18n.t('mainJobs.worker.syncReturnDownloadSummary', {
            downloaded: summary.downloaded,
            failed: summary.failed,
          })
            + (summary.failed > 0 && summary.lastError
              ? mainI18n.t('mainJobs.worker.syncReturnLastError', { lastError: summary.lastError })
              : '')
          : ''),
    })
    updateJob(db, jobId, {
      status: 'succeeded',
      // 同步返回没有 generate/fetch，阶段就停在 submit
      phase: 'submit',
      providerJobId: null,
      // 部分失败不是任务失败（R-028）：状态仍 succeeded，错误字段只作「部分结果」留痕
      errorCode: partialSummary ? 'partial_failure' : null,
      errorType: partialSummary ? 'partial_failure' : null,
      errorMessage: partialSummary,
      retryable: false,
      submittedAt: started,
      finishedAt: Date.now(),
    })
    return
  }

  if (!submit.providerJobId) {
    throw new Error(mainI18n.t('mainJobs.worker.missingProviderJobIdInternal'))
  }
  const providerJobId = submit.providerJobId
  const retryNo = opts.retryNo
  const retrying = retryNo !== undefined
  addAttempt(db, jobId, {
    phase: 'submit',
    ok: true,
    providerJobId,
    startedAt: started,
    note: retrying && retryNo !== undefined
      ? submit.note
        ? mainI18n.t('mainJobs.worker.autoRetryAcceptedWithNote', {
          retryNo,
          max: AUTO_RETRY_MAX,
          note: submit.note,
        })
        : mainI18n.t('mainJobs.worker.autoRetryAccepted', {
          retryNo,
          max: AUTO_RETRY_MAX,
        })
      : submit.note ?? mainI18n.t('mainJobs.worker.accepted'),
  })
  // 自动重试时任务已经处于 generating，不能再经 queued（R-028 不允许 generating→queued）
  updateJob(db, jobId, {
    status: retrying ? 'generating' : 'queued',
    phase: 'generate',
    providerJobId,
    submittedAt: started,
  })

  await queryAndAdvance(db, jobId, adapter, providerJobId)
}

/**
 * 只提交**一条** pending 任务（任务中心「提交」，UI-10 §7.9）。
 *
 * 与 `runOnce` 的区别：
 *   · 只处理指定任务号，不连带提交其它 pending，也不轮询已提交任务；
 *   · 提交**之前**的失败（状态不是 pending / 服务商不可用 / 请求校验失败 /
 *     服务商明确拒绝）一律保持 pending 并抛原因 —— 不把本地记录弄成失败；
 *   · 服务商明确受理后才写「提交中」，之后按 R-028 正常流转。
 *
 * 代价：提交调用期间任务仍是 pending（界面同步等待），换来失败可重试、不丢记录。
 */
export async function submitPendingJob(db: DatabaseSync, jobBizId: string): Promise<JobRow> {
  const row = getJobRow(db, jobBizId)
  if (row.status !== 'pending') {
    throw new JobError(
      'badState',
      mainI18n.t('mainJobs.worker.submitBadState', { status: statusLabelOf(row.status) }),
    )
  }

  // 余额不足暂停：任务保持待提交，不建请求、不扣费（任务书 2）
  const paused = pausedSubmitReason(row.providerId)
  if (paused) {
    throw new JobError('providerPaused', mainI18n.t('mainJobs.worker.providerPausedPending', {
      reason: paused,
    }))
  }

  // 应用级队列暂停：同样不提交（V1 验收清单 G）
  let queuePaused = false
  try {
    queuePaused = isQueuePaused()
  } catch {
    queuePaused = false
  }
  if (queuePaused) {
    throw new JobError(
      'queuePaused',
      mainI18n.t('mainJobs.worker.queuePaused'),
    )
  }

  let adapter: ProviderAdapter
  try {
    adapter = getProvider(row.providerId)
  } catch (e) {
    const message = asProviderError(e).message
    addAttempt(db, row.id, {
      phase: 'submit',
      ok: false,
      errorType: 'provider_not_found',
      note: mainI18n.t('mainJobs.worker.providerUnavailablePending', { message }),
    })
    throw new JobError('provider_not_found', mainI18n.t('mainJobs.worker.providerUnavailablePending', {
      message,
    }))
  }

  const req = jobRequestOf(row, db)
  const started = Date.now()
  const v = adapter.validateRequest(req)
  if (!v.ok) {
    addAttempt(db, row.id, {
      phase: 'submit',
      ok: false,
      errorType: 'unsupported',
      startedAt: started,
      note: mainI18n.t('mainJobs.worker.invalidRequestPending', { message: v.message }),
    })
    throw new JobError('invalidRequest', mainI18n.t('mainJobs.worker.invalidRequestPending', {
      message: v.message,
    }))
  }

  let submit: Awaited<ReturnType<ProviderAdapter['submitJob']>>
  try {
    submit = await adapter.submitJob(req)
  } catch (e) {
    const pe = asProviderError(e)
    addAttempt(db, row.id, {
      phase: 'submit',
      ok: false,
      errorType: pe.errorType,
      startedAt: started,
      note: mainI18n.t('mainJobs.worker.submitFailedPendingNote', { message: pe.message }),
    })
    throw new JobError('submitFailed', mainI18n.t('mainJobs.worker.submitFailedPending', {
      message: pe.message,
    }))
  }

  const hasImmediate = Array.isArray(submit.immediate) && submit.immediate.length > 0
  if (submit.accepted !== 'unknown' && !hasImmediate
    && (submit.accepted === 'rejected' || !submit.providerJobId)) {
    const message = submit.note ?? mainI18n.t('mainJobs.worker.providerRejected')
    addAttempt(db, row.id, {
      phase: 'submit',
      ok: false,
      errorType: 'submit_rejected',
      startedAt: started,
      note: mainI18n.t('mainJobs.worker.submitFailedPendingNote', { message }),
    })
    throw new JobError('submit_rejected', mainI18n.t('mainJobs.worker.submitFailedPending', {
      message,
    }))
  }

  // 服务商已受理（含 unknown / 同步返回）：先写提交中，再按结果落状态
  updateJob(db, row.id, {
    status: 'submitting',
    phase: 'submit',
    submittedAt: started,
    errorCode: null,
    errorType: null,
    errorMessage: null,
    retryable: false,
  })
  await completeAcceptedSubmission(db, row.id, adapter, submit, started)
  return getJobById(db, row.id)
}

// ---------- 跑一轮 ----------

export interface RunOnceOptions {
  /**
   * 旧参数：同时覆盖两个池的上限（测试 / 兼容用）。
   * 不传 = 读应用设置（图池 6 / 视频池 4，FR-5.3）。
   */
  concurrency?: number
  /** 只覆盖图池上限（1–20） */
  imageConcurrency?: number
  /** 只覆盖视频池上限（1–20） */
  videoConcurrency?: number
}

export interface RunOnceResult {
  processed: number
  /** 本轮轮询的已提交任务数（generate / fetch） */
  polled: number
  /**
   * 因服务商被暂停（余额不足）而**没有提交**的任务：
   * 任务保持 pending，不建请求、不扣费；reason 直接给界面展示。
   */
  skippedPaused: { jobBizId: string; reason: string }[]
  /** true = 本轮因应用级队列暂停而没有提交任何 pending（运行中任务照常轮询） */
  queuePaused: boolean
}

interface JobRef {
  id: number
  kind: string
}

function refsOf(db: DatabaseSync, sql: string): JobRef[] {
  return (db.prepare(sql).all() as { id: number; kind: string }[])
    .map((r) => ({ id: Number(r.id), kind: String(r.kind) }))
}

interface WorkItem {
  id: number
  mode: 'submit' | 'poll'
}

/** 用固定并发把一批任务分给若干泳道 */
async function runPool(
  concurrency: number,
  items: WorkItem[],
  fn: (item: WorkItem) => Promise<void>,
): Promise<void> {
  let next = 0
  async function lane(): Promise<void> {
    while (next < items.length) {
      const item = items[next]
      next += 1
      await fn(item)
    }
  }
  const lanes = Math.min(concurrency, items.length)
  await Promise.all(Array.from({ length: lanes }, () => lane()))
}

/**
 * 跑一轮：按任务 kind 分**两个独立池**（FR-5.3）提交 pending + 轮询已提交任务。
 *
 * 两池并行执行、互不占额度：image / image_edit → 图池，video → 视频池。
 * 池内「提交」与「轮询」共用同一批泳道，所以同一池的并发不会超过上限。
 *
 * 是**单步**，不常驻：真实应用由 `jobs/loop.ts` 的定时器反复调。
 * 两个快照都在处理前取：本轮刚提交的任务下一轮才轮询。
 * 轮询覆盖 queued / generating / unknown，**绝不重新提交**。
 */
/**
 * U10-07：单条任务的轮询间隔（纯函数，测试可直接 import）。
 *
 *   · 按已运行时长逐步拉长：<30s 用设置间隔，<2min ×2，<10min ×4，再久 ×8；
 *   · 连续查询失败指数退避（×2 / ×4 / ×8，最多 ×8）；
 *   · 设置值作为下限，60s 作为上限（设置范围本来就是 1–60s）。
 * 返回的毫秒数不含抖动；调用方按 `nextAt` 跳过本轮。
 */
export function nextPollDelayMs(
  baseMs: number,
  elapsedMs: number,
  consecutiveFailures: number,
): number {
  const base = Number.isFinite(baseMs) && baseMs >= 1000
    ? Math.min(60_000, Math.floor(baseMs))
    : 5000
  const elapsed = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0
  const ageFactor = elapsed < 30_000 ? 1 : elapsed < 2 * 60_000 ? 2 : elapsed < 10 * 60_000 ? 4 : 8
  const failFactor = consecutiveFailures <= 0
    ? 1
    : Math.min(8, 2 ** Math.min(3, Math.floor(consecutiveFailures)))
  return Math.min(60_000, Math.max(base, base * ageFactor * failFactor))
}

/**
 * 每条 active 任务的下次查询时间与连续失败次数（本进程内；不写库）。
 * 按 DatabaseSync 分开：不同项目的 doc_job.id 会重号，不能共用一个 Map。
 */
const pollSchedules = new WeakMap<DatabaseSync, Map<number, { nextAt: number; failures: number }>>()

function pollScheduleOf(db: DatabaseSync): Map<number, { nextAt: number; failures: number }> {
  let map = pollSchedules.get(db)
  if (!map) {
    map = new Map()
    pollSchedules.set(db, map)
  }
  return map
}

export async function runOnce(db: DatabaseSync, opts: RunOnceOptions = {}): Promise<RunOnceResult> {
  const settingsLimits = jobPoolConcurrency()
  const imageLimit = clampPoolLimit(opts.imageConcurrency ?? opts.concurrency, settingsLimits.image)
  const videoLimit = clampPoolLimit(opts.videoConcurrency ?? opts.concurrency, settingsLimits.video)

  // 应用级队列暂停（V1 验收清单 G）：pending 不提交、运行中任务继续轮询。
  // 读不到设置按「未暂停」处理，绝不因为设置文件问题卡住任务。
  let queuePaused = false
  try {
    queuePaused = isQueuePaused()
  } catch {
    queuePaused = false
  }

  const pending = queuePaused
    ? []
    : refsOf(db, `SELECT id, kind FROM doc_job WHERE status = 'pending' ORDER BY id`)
  const activeRaw = db
    .prepare(
      `SELECT id, kind, created_at, submitted_at FROM doc_job
       WHERE status IN ('queued', 'generating', 'unknown')
         AND provider_job_id IS NOT NULL AND phase IN ('generate', 'fetch')
       ORDER BY id`,
    )
    .all() as { id: number; kind: string; created_at: number; submitted_at: number | null }[]
  let pollBaseMs = 5000
  try {
    pollBaseMs = jobPollIntervalMs()
  } catch {
    pollBaseMs = 5000
  }
  const now0 = Date.now()
  // U10-07：按每条任务的 nextAt 跳过本轮（运行越久间隔越长；查询失败指数退避）
  const schedule = pollScheduleOf(db)
  const active = activeRaw
    .filter((r) => (schedule.get(Number(r.id))?.nextAt ?? 0) <= now0)
    .map((r) => ({ id: Number(r.id), kind: String(r.kind) }))

  const workOf = (kind: PoolKind): WorkItem[] => [
    ...pending
      .filter((r) => poolKindOf(r.kind) === kind)
      .map((r) => ({ id: r.id, mode: 'submit' as const })),
    ...active
      .filter((r) => poolKindOf(r.kind) === kind)
      .map((r) => ({ id: r.id, mode: 'poll' as const })),
  ]

  let processed = 0
  let polled = 0
  const skippedPaused: { jobBizId: string; reason: string }[] = []

  async function submitOne(id: number): Promise<void> {
    // 余额不足暂停的服务商：任务保持 pending，不提交、不扣费、不写尝试记录
    let jobBizId = ''
    try {
      const row = getJobById(db, id)
      jobBizId = row.bizId
      const paused = pausedSubmitReason(row.providerId)
      if (paused) {
        skippedPaused.push({ jobBizId, reason: paused })
        return
      }
    } catch {
      /* 读不到行就交给下面按异常处理 */
    }
    processed += 1
    try {
      await processPendingJob(db, id)
    } catch (e) {
      // 兜底：任何没预料到的异常也要落成失败，不能让任务永远停在非终态
      const pe = asProviderError(e)
      try {
        addAttempt(db, id, {
          phase: 'submit',
          ok: false,
          errorType: pe.errorType,
          note: mainI18n.t('mainJobs.worker.executorExceptionNote', { message: pe.message }),
        })
        failJob(db, id, pe, 'submit')
      } catch { /* 库都写不进去就没办法了 */ }
    }
  }

  async function pollOne(id: number): Promise<void> {
    polled += 1
    let before: JobRow | null = null
    try {
      before = getJobById(db, id)
    } catch {
      before = null
    }
    try {
      await processRunningJob(db, id)
    } catch (e) {
      // processRunningJob 自己会兜底；这里只防"连错误都写不进去"
      const pe = asProviderError(e)
      try {
        addAttempt(db, id, {
          phase: 'generate',
          ok: false,
          errorType: pe.errorType,
          note: mainI18n.t('mainJobs.worker.pollExceptionNote', { message: pe.message }),
        })
      } catch { /* ignore */ }
    }
    // U10-07：任务状态 / 尝试没有变化 = 本轮没拿到有效结果 → 加大退避
    try {
      const after = getJobById(db, id)
      const changed = !before
        || after.status !== before.status
        || after.updatedAt !== before.updatedAt
      const prev = schedule.get(id)
      const failures = changed ? 0 : (prev?.failures ?? 0) + 1
      if (after.status === 'succeeded' || after.status === 'failed' || after.status === 'cancelled') {
        schedule.delete(id)
      } else {
        const elapsed = Date.now() - Number(after.submittedAt ?? after.createdAt ?? Date.now())
        schedule.set(id, {
          nextAt: Date.now() + nextPollDelayMs(pollBaseMs, elapsed, failures),
          failures,
        })
      }
    } catch {
      /* 读不到行：不安排下一拍，下一轮按初始间隔再试 */
    }
  }

  async function runPoolOf(kind: PoolKind, limit: number): Promise<void> {
    const items = workOf(kind)
    if (items.length === 0) return
    const gate = gates[kind]
    await runPool(limit, items, async (item) => {
      // 池门在任务真正执行前拿额度：跨工程 / 跨 loop 也不会超过同一池上限
      await gate.run(limit, async () => {
        if (item.mode === 'submit') await submitOne(item.id)
        else await pollOne(item.id)
      })
    })
  }

  await Promise.all([
    runPoolOf('image', imageLimit),
    runPoolOf('video', videoLimit),
  ])

  return { processed, polled, skippedPaused, queuePaused }
}
