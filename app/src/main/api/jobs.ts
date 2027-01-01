/**
 * jobsApi —— 任务执行基础设施 v1 的应用层入口。
 *
 * 只管「会话 + 领域函数」；提交/查询/恢复全在 `main/jobs/`，
 * 适配器全在 `main/providers/`。与旧 queue/task 链路**完全独立**。
 */

import type {
  BatchJobResult,
  JobDetail,
  JobKind,
  JobPoolStatus,
  JobRow,
  JobStatus,
  JobSummary,
} from '@shared/ipc-contract'
import {
  addAttempt,
  countJobsByStatus,
  createJob,
  getJob,
  getJobRow,
  JobError,
  listJobs,
  updateJob,
} from '../jobs/store.ts'
import { runOnce, type RunOnceResult, poolStatus } from '../jobs/worker.ts'
import { ensureJobLoop } from '../jobs/loop.ts'
import { recover, type RecoverOptions, type RecoverResult } from '../jobs/recover.ts'
import { cancelJob } from '../jobs/cancel.ts'
import { retryAsNewJob } from '../jobs/retry.ts'
import { batchGenerateImages, batchGenerateVideos } from '../workbench/batch.ts'
import { sessionDb, withSession } from './session.ts'
import mainI18n from '../i18n.ts'

export interface JobCreateInput {
  root: string
  kind: JobKind
  providerId: string
  modelId: string
  episodeBizId?: string
  shotBizId?: string
  request?: Record<string, unknown>
}

export const jobsApi = {
  /** 先写库（含请求快照），状态 waiting；提交由 runOnce 做 */
  async create(req: JobCreateInput): Promise<JobRow> {
    return withSession(req.root, (db) => {
      const job = createJob(db, {
        kind: req.kind,
        providerId: req.providerId,
        modelId: req.modelId,
        episodeBizId: req.episodeBizId ?? null,
        shotBizId: req.shotBizId ?? null,
        request: req.request ?? {},
      })
      // 轮询由调用方（工作台/重试）确保：这里只落库，避免测试与手动 runOnce 抢任务
      return job
    })
  },

  /** 批量建任务：每镜一条；只入库，不 runOnce（交给轮询） */
  async batchCreate(req: {
    root: string
    kind: JobKind
    shotBizIds: string[]
    providerId?: string
    modelId?: string
    prompt?: string
    size?: string
    n?: number
          duration?: number
          aspectRatio?: string
          tempRefBizIds?: string[]
      shotConfigs?: Record<string, {
        prompt?: string
        assetRefs?: import('@shared/ipc-contract').WorkbenchAssetRefPick[]
        providerId?: string
        modelId?: string
        size?: string
        n?: number
        duration?: number
        aspectRatio?: string
      }>
  }): Promise<BatchJobResult> {
    return withSession(req.root, (db) => {
      const r = req.kind === 'video'
        ? batchGenerateVideos(db, {
          shotBizIds: req.shotBizIds,
          providerId: req.providerId,
          modelId: req.modelId,
          promptOverride: req.prompt,
            duration: req.duration,
            aspectRatio: req.aspectRatio,
            shotConfigs: req.shotConfigs,
        })
        : batchGenerateImages(db, {
          shotBizIds: req.shotBizIds,
          providerId: req.providerId,
          modelId: req.modelId,
          promptOverride: req.prompt,
            size: req.size,
            n: req.n,
            aspectRatio: req.aspectRatio,
            shotConfigs: req.shotConfigs,
        })
      return { jobs: r.created, skipped: r.skipped }
    })
  },

  /** 状态计数（顶栏角标 / 全局任务面板）—— 与 R-028 的 8 态一一对应 */
  async summary(req: { root: string }): Promise<JobSummary> {
    return withSession(req.root, (db) => {
      const c = countJobsByStatus(db)
      return {
        pending: c.pending,
        submitting: c.submitting,
        queued: c.queued,
        generating: c.generating,
        succeeded: c.succeeded,
        failed: c.failed,
        unknown: c.unknown,
        cancelled: c.cancelled,
      }
    })
  },

  async runOnce(req: { root: string; concurrency?: number }): Promise<RunOnceResult> {
    return runOnce(sessionDb(req.root), { concurrency: req.concurrency })
  },

  /** 双并发池实时占用（FR-5.3）：active 是进程内实测值，不是估算 */
  pools(): JobPoolStatus {
    return poolStatus()
  },

  /**
   * 取消（R-045）：未提交可本地取消；已提交必须服务商确认；
   * unknown 不得本地取消，保持原状态等人工裁决。
   */
  async cancel(req: { root: string; jobBizId: string }): Promise<JobRow> {
    return cancelJob(sessionDb(req.root), req.jobBizId)
  },

  /**
   * 用户重试：只允许 failed（unknown 必须先走 resolveNeedsConfirm 确认「未接受」）。
   * R-045：重试 = 新建任务，原任务保持 failed 不动；返回的是**新任务**。
   */
  async retry(req: { root: string; jobBizId: string }): Promise<JobRow> {
    return withSession(req.root, async (db) => {
      const created = await retryAsNewJob(db, req.root, req.jobBizId)
      return getJobRow(db, created.jobBizId)
    })
  },

  /**
   * 「状态未知」裁决：retry = 用户确认服务商未接受 → 回 pending；cancel = 放弃。
   * R-028：unknown 不得自动重提，只有这条人工路径能回队列。
   * （IPC 名字沿用 job.resolveNeedsConfirm，语义由 needs_confirm 升级为 unknown。）
   */
  async resolveNeedsConfirm(req: {
    root: string
    jobBizId: string
    decision: 'retry' | 'cancel'
  }): Promise<JobRow> {
    const updated = withSession(req.root, (db) => {
      const row = getJobRow(db, req.jobBizId)
      if (row.status !== 'unknown') {
        throw new JobError('badState', mainI18n.t('mainApi.jobs.unknownStatusOnly', { status: row.status }))
      }
      if (req.decision === 'retry') {
        addAttempt(db, row.id, {
          phase: 'submit',
          ok: false,
          errorType: 'confirmed_unaccepted',
          note: mainI18n.t('mainApi.jobs.noteResubmit'),
        })
        return updateJob(db, row.id, {
          status: 'pending',
          phase: 'submit',
          providerJobId: null,
          errorCode: null,
          errorType: null,
          errorMessage: null,
          retryable: false,
          submittedAt: null,
          finishedAt: null,
        })
      }
      addAttempt(db, row.id, {
        phase: 'submit',
        ok: false,
        errorType: 'cancelled',
        note: mainI18n.t('mainApi.jobs.noteAbandon'),
      })
      return updateJob(db, row.id, {
        status: 'cancelled',
        errorCode: null,
        errorType: null,
        errorMessage: null,
        retryable: false,
        finishedAt: Date.now(),
      })
    })
    // 裁决为「确认未接受」时任务回到 pending，需要轮询接手
    if (req.decision === 'retry') ensureJobLoop(sessionDb(req.root), req.root)
    return updated
  },

  async list(req: { root: string; status?: JobStatus }): Promise<JobRow[]> {
    return withSession(req.root, (db) => listJobs(db, { status: req.status }))
  },

  async get(req: { root: string; jobBizId: string }): Promise<JobDetail> {
    return withSession(req.root, (db) => getJob(db, req.jobBizId))
  },
}

/** 启动恢复（8.6）：宿主在打开工程后调它；不阻塞 IPC。 */
export async function recoverJobs(root: string, opts: RecoverOptions = {}): Promise<RecoverResult> {
  return recover(sessionDb(root), opts)
}
