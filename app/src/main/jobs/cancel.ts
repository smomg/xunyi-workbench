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
import mainI18n from '../i18n.ts'

function labelOf(status: string): string {
  if (status in JOB_STATUS_LABEL) {
    const key = `taskCenter.status.${status}`
    return mainI18n.t(key as never) as string
  }
  return status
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
    throw new JobError('badState', mainI18n.t('mainJobs.cancel.alreadyFinished', {
      status: labelOf(row.status),
    }))
  }

  // 未提交：pending / submitting 且没有远端任务号 → 本地取消即可
  if ((row.status === 'pending' || row.status === 'submitting') && !row.providerJobId) {
    return localCancel(db, row, mainI18n.t('mainJobs.cancel.localNote'))
  }

  // 状态未知且查不到远端任务号：保留 unknown，交给人工裁决（R-045）
  if (row.status === 'unknown' && !row.providerJobId) {
    throw new JobError(
      'needsConfirm',
      mainI18n.t('mainJobs.cancel.unknownNeedsManual'),
    )
  }

  if (!row.providerJobId) {
    throw new JobError(
      'noProviderJobId',
      mainI18n.t('mainJobs.cancel.missingProviderJobId', {
        status: labelOf(row.status),
      }),
    )
  }

  if (!hasProvider(row.providerId)) {
    throw new JobError('provider_not_found', mainI18n.t('mainJobs.common.providerNotRegistered', {
      providerId: row.providerId,
    }))
  }
  const adapter = getProvider(row.providerId)
  if (!adapter.getProviderInfo().taskCapability.cancel) {
    throw new JobError(
      'unsupported',
      mainI18n.t('mainJobs.cancel.unsupported', {
        providerId: row.providerId,
        status: labelOf(row.status),
      }),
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
      note: mainI18n.t('mainJobs.cancel.callFailedNote', { message }),
    })
    throw new JobError('cancelFailed', mainI18n.t('mainJobs.cancel.callFailed', { message }))
  }

  addAttempt(db, row.id, {
    phase: row.phase,
    ok: result.cancelled,
    errorType: result.cancelled ? 'cancelled' : 'cancel_failed',
    providerJobId: row.providerJobId,
    note: result.note ?? (result.cancelled
      ? mainI18n.t('mainJobs.cancel.cancelledAtProvider')
      : mainI18n.t('mainJobs.cancel.providerNotCancelled')),
  })
  if (!result.cancelled) {
    throw new JobError('cancelFailed', result.note ?? mainI18n.t('mainJobs.cancel.providerRejected'))
  }

  return updateJob(db, row.id, { status: 'cancelled', finishedAt: Date.now() })
}
