/**
 * 恢复协调器 —— 8.6「软件重启」+ 状态字典 R-028。
 *
 * 启动时扫描**非终态**任务（pending / submitting / queued / generating），按状态决定怎么接：
 *   pending                    → 留在队列（不在这里提交，避免启动时打爆服务商）
 *   submitting（无远端任务号）   → unknown（提交阶段状态未知，绝不自动重提）
 *   submitting（有远端任务号）   → unknown（无法确认是否已受理，保守处理）
 *   queued / generating        → 按阶段续跑：generate 重查云端，fetch 重取结果
 *
 * unknown 任务**不在这里动**：它等用户裁决（或轮询查询确认），恢复流程不许替用户决定。
 * 终态（succeeded / failed / cancelled）不碰。恢复过程限制并发（8.6 最后一句）。
 */

import type { DatabaseSync } from 'node:sqlite'
import { addAttempt, getJobById, updateJob } from './store.ts'
import { continueJob, DEFAULT_CONCURRENCY, MAX_CONCURRENCY } from './worker.ts'
import { resumeIncompleteDownloads } from './result-download.ts'
import mainI18n from '../i18n.ts'

export interface RecoverResult {
  /** 扫描到的非终态任务数 */
  scanned: number
  /** pending → 回队列（数量） */
  pending: number
  /** 重启时无法确认 → unknown（数量；不自动重提） */
  unknown: number
  /** 续跑后仍在进行（云端还在生成 / 下次再查） */
  resumed: number
  succeeded: number
  failed: number
  /** 启动时继续下载（断点续传）的结果条数 */
  downloadsResumed: number
  /** 续传后仍失败的结果条数（保留 .part 等人工「继续下载」） */
  downloadsFailed: number
}

export interface RecoverOptions {
  /** 默认 2；上限 8 */
  concurrency?: number
}

function clamp(n: number | undefined): number {
  const v = Number(n ?? DEFAULT_CONCURRENCY)
  if (!Number.isFinite(v) || v < 1) return DEFAULT_CONCURRENCY
  return Math.min(MAX_CONCURRENCY, Math.floor(v))
}

function toUnknown(db: DatabaseSync, jobId: number, out: RecoverResult, message: string): void {
  addAttempt(db, jobId, {
    phase: 'submit',
    ok: false,
    errorType: 'recover_unknown',
    note: message,
  })
  updateJob(db, jobId, {
    status: 'unknown',
    phase: 'submit',
    errorCode: 'submit_unknown',
    errorType: 'submit_timeout',
    errorMessage: mainI18n.t('mainJobs.recover.unknownMessage'),
    retryable: false,
  })
  out.unknown += 1
}

async function recoverOne(db: DatabaseSync, jobId: number, out: RecoverResult): Promise<void> {
  const row = getJobById(db, jobId)

  if (row.status === 'pending') {
    out.pending += 1
    return
  }
  // unknown 等裁决；终态不碰
  if (row.status === 'unknown') return

  if (row.status === 'submitting') {
    toUnknown(
      db,
      jobId,
      out,
      row.providerJobId
        ? mainI18n.t('mainJobs.recover.submittingWithProviderNote', {
          providerJobId: row.providerJobId,
        })
        : mainI18n.t('mainJobs.recover.submittingWithoutProviderNote'),
    )
    return
  }

  if (row.status !== 'queued' && row.status !== 'generating') return

  if (!row.providerJobId) {
    toUnknown(db, jobId, out, mainI18n.t('mainJobs.recover.activeWithoutProviderNote'))
    return
  }

  if (row.phase === 'generate' || row.phase === 'fetch') {
    try {
      const after = await continueJob(db, row.bizId)
      if (after.status === 'succeeded') out.succeeded += 1
      else if (after.status === 'failed') out.failed += 1
      else out.resumed += 1
    } catch (e) {
      addAttempt(db, jobId, {
        phase: row.phase,
        ok: false,
        errorType: 'recover_failed',
        providerJobId: row.providerJobId,
        note: mainI18n.t('mainJobs.recover.resumeFailedNote', {
          message: (e as Error)?.message ?? String(e),
        }),
      })
      out.resumed += 1
    }
    return
  }

  // 理论上不会到这里（submit 阶段且状态已是 queued/generating）：保守处理，转 unknown
  toUnknown(db, jobId, out, mainI18n.t('mainJobs.recover.unknownSubmitPhaseNote', {
    bizId: row.bizId,
  }))
}

/**
 * 启动恢复。返回各类计数（宿主可据此决定是否提示用户）。
 */
export async function recover(db: DatabaseSync, opts: RecoverOptions = {}): Promise<RecoverResult> {
  const out: RecoverResult = {
    scanned: 0,
    pending: 0,
    unknown: 0,
    resumed: 0,
    succeeded: 0,
    failed: 0,
    downloadsResumed: 0,
    downloadsFailed: 0,
  }

  const rows = db
    .prepare(
      `SELECT id FROM doc_job
       WHERE status IN ('pending', 'submitting', 'queued', 'generating')
       ORDER BY id`,
    )
    .all() as { id: number }[]
  out.scanned = rows.length

  if (rows.length > 0) {
    const concurrency = clamp(opts.concurrency)
    let next = 0
    async function lane(): Promise<void> {
      while (next < rows.length) {
        const id = Number(rows[next].id)
        next += 1
        await recoverOne(db, id, out)
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, rows.length) }, () => lane()))
  }

  // 8.6「恢复已完成任务的结果获取」「检查临时文件」：
  // 未完成下载（downloading，或 download_failed 且有 .part）继续取结果；
  // 只重取结果文件，绝不重新提交已接受的任务。
  try {
    const downloads = await resumeIncompleteDownloads(db)
    out.downloadsResumed = downloads.resumed
    out.downloadsFailed = downloads.failed
  } catch (e) {
    // 续传失败不能挡住启动；结果行已按失败落库（.part 保留）
    console.error('[recover] 继续未完成下载失败：', e)
  }

  return out
}
