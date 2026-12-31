/**
 * 取消语义（R-045 / FR-5.4 / AR-8）—— `job.cancel` 与任务中心共用的唯一实现。
 *
 *   pending / submitting 且**没有** providerJobId → 本地取消（还没真正提交出去）
 *   queued / generating / unknown 且已有 providerJobId → 必须服务商确认：
 *     适配器声明支持取消才调用；不支持 / 拒绝 → 明确报错，原状态不动
 *   unknown 没有 providerJobId → **不得本地取消**，保持 unknown 等人工裁决
 *
 * 本模块只经 `jobs/store.updateJob` 改任务状态（R-028），并写 attempt 记录。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { JobRow } from '@shared/ipc-contract'
import { JOB_STATUS_LABEL, isTerminalJobStatus } from '../../shared/status.ts'
import { addAttempt, getJobRow, JobError, updateJob } from './store.ts'
import { getProvider, hasProvider } from '../providers/registry.ts'
import type { CancelResult } from '../providers/types.ts'

function labelOf(status: string): string {
  return JOB_STATUS_LABEL[status as keyof typeof JOB_STATUS_LABEL] ?? status
}

function localCancel(db: DatabaseSync, row: JobRow, note: string): JobRow {
  addAttempt(db, row.id, {
    phase: row.phase,
    ok: false,
    errorType: 'cancelled',
    note,
  })
  return updateJob(db, row.id, {
    status: 'cancelled',
    providerJobId: null,
    errorCode: null,
    errorType: null,
    errorMessage: null,
    retryable: false,
    finishedAt: Date.now(),
  })
}

/**
 * 取消一条任务。成功返回已落库的 cancelled 行；失败抛 JobError 且**不改状态**。
 */
export async function cancelJob(db: DatabaseSync, jobBizId: string): Promise<JobRow> {
  const row = getJobRow(db, jobBizId)

  if (isTerminalJobStatus(row.status)) {
    throw new JobError('badState', `任务已结束（${labelOf(row.status)}），没有可取消的东西`)
  }

  // 未提交：pending / submitting 且没有远端任务号 → 本地取消即可
  if ((row.status === 'pending' || row.status === 'submitting') && !row.providerJobId) {
    return localCancel(db, row, '用户取消（还没提交 / 没有远端任务号）')
  }

  // 状态未知且查不到远端任务号：保留 unknown，交给人工裁决（R-045）
  if (row.status === 'unknown' && !row.providerJobId) {
    throw new JobError(
      'needsConfirm',
      '「状态未知」任务没有服务商任务号，不能本地取消；请人工裁决（确认未接受 / 放弃）',
    )
  }

  if (!row.providerJobId) {
    throw new JobError(
      'noProviderJobId',
      `任务当前「${labelOf(row.status)}」但没有服务商任务号，无法向服务商确认取消；状态保持不变`,
    )
  }

  if (!hasProvider(row.providerId)) {
    throw new JobError('provider_not_found', `没有注册这个服务商：${row.providerId}`)
  }
  const adapter = getProvider(row.providerId)
  if (!adapter.getProviderInfo().taskCapability.cancel) {
    throw new JobError(
      'unsupported',
      `服务商 ${row.providerId} 不支持取消已提交任务；任务保持「${labelOf(row.status)}」`,
    )
  }

  let result: CancelResult
  try {
    result = await adapter.cancelJob(row.providerJobId)
  } catch (e) {
    const message = (e as Error)?.message ?? String(e)
    addAttempt(db, row.id, {
      phase: row.phase,
      ok: false,
      errorType: 'cancel_failed',
      providerJobId: row.providerJobId,
      note: `取消调用失败，保留原状态：${message}`,
    })
    throw new JobError('cancelFailed', `取消失败，任务保持原状态：${message}`)
  }

  addAttempt(db, row.id, {
    phase: row.phase,
    ok: result.cancelled,
    errorType: result.cancelled ? 'cancelled' : 'cancel_failed',
    providerJobId: row.providerJobId,
    note: result.note ?? (result.cancelled ? '已在服务商侧取消' : '服务商未能取消'),
  })
  if (!result.cancelled) {
    throw new JobError('cancelFailed', result.note ?? '服务商拒绝取消，任务保持原状态')
  }

  return updateJob(db, row.id, { status: 'cancelled', finishedAt: Date.now() })
}
