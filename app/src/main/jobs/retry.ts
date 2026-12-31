/**
 * 重试 = 新建任务（R-045 / 8.5「用户主动重新生成：创建新的 Job」）。
 *
 * 任务中心与全局任务面板共用这一条路径：原任务保持 failed 不动，
 * 新任务从原请求快照重建并记 `retriedFrom` / `retriedAt`。
 *
 * 放在 jobs 领域层（而不是某个 api 里），避免 `api/jobs` 与 `api/taskCenter`
 * 横向互调（架构守则第 6 条）。错误一律用 JobError，调用方按自己的错误类型翻译。
 */

import type { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import type { JobRow, JobStatus } from '@shared/ipc-contract'
import { JOB_STATUS_LABEL } from '../../shared/status.ts'
import { abs } from '../project/layout.ts'
import { getProvider, hasProvider } from '../providers/registry.ts'
import { createJob, getJobRow, JobError } from './store.ts'
import { runOnce } from './worker.ts'
import { ensureJobLoop } from './loop.ts'

export interface RetryAsNewJobResult {
  /** 新任务（原任务保持 failed） */
  jobBizId: string
  status: JobStatus
  /** 被重试的原任务 */
  sourceJobBizId: string
}

function assertModelAvailable(job: JobRow): void {
  if (!hasProvider(job.providerId)) {
    throw new JobError(
      'modelUnavailable',
      `原任务的服务商 ${job.providerId} 已不可用，先到「模型与 API 设置」恢复配置`,
    )
  }
  const adapter = getProvider(job.providerId)
  const caps = adapter.getModelCapabilities().filter((c) => c.kind === job.kind && c.modelId === job.modelId)
  if (caps.length === 0) {
    throw new JobError('modelUnavailable', `原任务的模型 ${job.modelId} 已不可用，不能重新提交`)
  }
}

interface VersionFileRow {
  biz_id: string
  rel_path: string
  mime: string
  lifecycle: string
  status: string
  deleted_at: number | null
}

function checkVersionFile(db: DatabaseSync, root: string, versionBizId: string): void {
  const row = db
    .prepare(
      `SELECT v.biz_id, v.deleted_at, f.rel_path, f.mime, f.lifecycle, f.status
       FROM doc_media_version v
       JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
       WHERE v.biz_id = ?`,
    )
    .get(versionBizId) as VersionFileRow | undefined
  if (!row) throw new JobError('inputUnavailable', `原输入图片版本已不存在：${versionBizId}`)
  if (row.deleted_at !== null && row.deleted_at !== undefined) {
    throw new JobError('inputUnavailable', `原输入图片版本已删除：${versionBizId}`)
  }
  if (row.lifecycle !== 'active') {
    throw new JobError('inputUnavailable', `原输入图片已删除：${versionBizId}`)
  }
  if (!String(row.mime).startsWith('image/')) {
    throw new JobError('inputUnavailable', `原输入文件不是图片：${versionBizId}`)
  }
  if (!existsSync(abs(root, row.rel_path))) {
    throw new JobError('inputFileMissing', `原输入图片文件已失效：${row.rel_path}`)
  }
}

/** 校验原任务输入仍有效（文件 + 模型 + 关联对象） */
function assertInputsAvailable(db: DatabaseSync, root: string, job: JobRow): void {
  const request = job.request ?? {}

  const assetType = typeof request.assetType === 'string' ? request.assetType : job.kind === 'video' ? 'shot' : ''
  const assetBizId = typeof request.assetBizId === 'string' && request.assetBizId.trim()
    ? request.assetBizId.trim()
    : job.shotBizId

  if (job.kind === 'video') {
    const versionBizId = typeof request.inputMediaVersionBizId === 'string'
      ? request.inputMediaVersionBizId.trim()
      : ''
    if (!versionBizId) throw new JobError('inputUnavailable', '原任务没有记录输入图片版本，不能重新提交')
    checkVersionFile(db, root, versionBizId)
    if (!job.shotBizId) throw new JobError('inputUnavailable', '原任务没有关联镜头，不能重新提交')
    const shot = db.prepare(`SELECT 1 AS hit FROM doc_shot WHERE biz_id = ?`).get(job.shotBizId) as
      | { hit?: number }
      | undefined
    if (shot?.hit !== 1) throw new JobError('inputUnavailable', `原镜头已不存在：${job.shotBizId}`)
  } else if (assetType && assetBizId) {
    if (assetType === 'shot') {
      const shot = db.prepare(`SELECT 1 AS hit FROM doc_shot WHERE biz_id = ?`).get(assetBizId) as
        | { hit?: number }
        | undefined
      if (shot?.hit !== 1) throw new JobError('inputUnavailable', `原镜头已不存在：${assetBizId}`)
    } else if (assetType === 'character' || assetType === 'scene' || assetType === 'prop') {
      const table = assetType === 'character' ? 'doc_character' : assetType === 'scene' ? 'doc_scene' : 'doc_prop'
      const hit = db.prepare(`SELECT 1 AS hit FROM ${table} WHERE biz_id = ?`).get(assetBizId) as
        | { hit?: number }
        | undefined
      if (hit?.hit !== 1) throw new JobError('inputUnavailable', `原资产已不存在：${assetBizId}`)
    }
  }

  const refs = request.referenceImages
  if (Array.isArray(refs)) {
    for (const ref of refs) {
      if (!ref || typeof ref !== 'object' || Array.isArray(ref)) continue
      const row = ref as Record<string, unknown>
      const bizId = typeof row.bizId === 'string' ? row.bizId.trim() : ''
      if (bizId) checkVersionFile(db, root, bizId)
      // B-17：素材库 / 本地导入的参考图是 doc_media_file，不是版本
      const mediaFileBizId = typeof row.mediaFileBizId === 'string' ? row.mediaFileBizId.trim() : ''
      if (mediaFileBizId) {
        const file = db
          .prepare(`SELECT rel_path, lifecycle FROM doc_media_file WHERE biz_id = ?`)
          .get(mediaFileBizId) as { rel_path?: string; lifecycle?: string } | undefined
        if (!file) {
          throw new JobError('inputUnavailable', `原参考图文件已不存在：${mediaFileBizId}`)
        }
        if (String(file.lifecycle ?? '') !== 'active') {
          throw new JobError('inputUnavailable', `原参考图文件已删除：${mediaFileBizId}`)
        }
        if (!existsSync(abs(root, String(file.rel_path ?? '')))) {
          throw new JobError('inputUnavailable', `原参考图文件已失效：${String(file.rel_path ?? '')}`)
        }
      }
    }
  }
}

/**
 * 把一条 failed 任务重试成**新任务**并立刻尝试提交。
 * 原任务一个字节都不改（UI-10 §11.2 / §11.3 / R-045）。
 */
export async function retryAsNewJob(
  db: DatabaseSync,
  root: string,
  jobBizId: string,
): Promise<RetryAsNewJobResult> {
  const source = getJobRow(db, jobBizId)
  if (source.status === 'unknown') {
    // R-028：unknown 不得自动重提；必须先走人工裁决（确认未接受 → 回 pending）
    throw new JobError(
      'needsConfirm',
      '「状态未知」任务不能直接重试 —— 先确认服务商是否已接受（job.resolveNeedsConfirm）',
    )
  }
  if (source.status !== 'failed') {
    throw new JobError(
      'badState',
      `只有失败的任务能重新提交，当前是「${JOB_STATUS_LABEL[source.status]}」`,
    )
  }
  assertModelAvailable(source)
  assertInputsAvailable(db, root, source)

  const request: Record<string, unknown> = {
    ...(source.request ?? {}),
    retriedFrom: source.bizId,
    retriedAt: Date.now(),
  }
  const job = createJob(db, {
    kind: source.kind,
    providerId: source.providerId,
    modelId: source.modelId,
    episodeBizId: source.episodeBizId,
    shotBizId: source.shotBizId,
    request,
  })
  await runOnce(db)
  ensureJobLoop(db, root)
  const after = getJobRow(db, job.bizId)
  return { jobBizId: after.bizId, status: after.status, sourceJobBizId: source.bizId }
}
