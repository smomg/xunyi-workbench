/**
 * 任务结果落盘（8.6 / 8.7 的共用一段）。
 *
 * worker（提交后取结果）、任务中心（重新下载）、启动恢复（续传未完成下载）
 * 三处都走这里，保证「标下载中 → 写进度 → 成功/失败只改结果行」只有一份实现。
 *
 * R-004：下载失败**不重新生成**，任务主状态不动；失败原因 / 分类只落在结果行。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { JobResultRow, JobRow, AssetType } from '@shared/ipc-contract'
import {
  downloadFailureErrorType,
  downloadImageResult,
  downloadVideoResult,
  rootOfDb,
  type DownloadProgress,
} from './download.ts'
import {
  addAttempt,
  getJobById,
  listResults,
  markResultDownloaded,
  markResultDownloading,
  markResultFailed,
  setResultDownloadProgress,
} from './store.ts'
import { recordMediaUsage } from '../project/media-usage.ts'
import mainI18n from '../i18n.ts'

export interface DownloadSummary {
  total: number
  downloaded: number
  failed: number
  lastError: string | null
}

const ASSET_TYPES: readonly AssetType[] = ['character', 'scene', 'prop', 'shot']

function assetOfJob(job: JobRow): { assetType: AssetType; assetBizId: string | null } {
  const req = job.request ?? {}
  const rawType = req.assetType
  const assetType = ASSET_TYPES.includes(rawType as AssetType) ? (rawType as AssetType) : 'shot'
  const rawId = req.assetBizId
  const assetBizId = typeof rawId === 'string' && rawId.trim()
    ? rawId.trim()
    : job.shotBizId
  return { assetType, assetBizId }
}

/** 进度落库：值来自下载器（≥1MB 一次）；写库失败不能打断正在进行的下载 */
function progressWriter(db: DatabaseSync, resultId: number) {
  return (p: DownloadProgress): void => {
    try {
      setResultDownloadProgress(db, resultId, {
        bytesDownloaded: p.bytesDownloaded,
        tempRelPath: p.tempRelPath,
        totalBytes: p.totalBytes,
      })
    } catch {
      /* 进度只是辅助信息；写不进去不影响下载本身 */
    }
  }
}

export interface DownloadJobResultsOptions {
  /** 与 rows 对齐的结果地址；缺省/空则用 row.resultUrl */
  urls?: (string | null | undefined)[]
  /** 服务商登记的结果保留期限（判 result_expired 用） */
  resultRetentionMs?: number | null
  /** 视频结果落盘后是否登记输入图片使用关系（worker 的既有语义） */
  recordUsage?: boolean
}

/**
 * 把一批已登记的结果行落盘（不建版本，R-026）。
 *
 * 每一行独立处理：一条失败不影响其它条；任务主状态由此函数之外决定。
 */
export async function downloadJobResults(
  db: DatabaseSync,
  job: JobRow,
  rows: JobResultRow[],
  opts: DownloadJobResultsOptions = {},
): Promise<DownloadSummary> {
  const out: DownloadSummary = { total: 0, downloaded: 0, failed: 0, lastError: null }
  const { assetType, assetBizId } = assetOfJob(job)
  const root = rootOfDb(db)
  const inputVersion = typeof job.request?.inputMediaVersionBizId === 'string'
    ? job.request.inputMediaVersionBizId.trim()
    : ''

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (row.mediaType !== 'image' && row.mediaType !== 'video') continue
    const url = String(opts.urls?.[i] ?? row.resultUrl ?? '').trim()
    if (!url) continue
    out.total += 1

    if (!root) {
      out.failed += 1
      out.lastError = mainI18n.t('mainJobs.resultDownload.rootMissing')
      markResultFailed(db, row.id, out.lastError)
      continue
    }
    if (!assetBizId) {
      out.failed += 1
      out.lastError = mainI18n.t('mainJobs.resultDownload.assetMissing')
      markResultFailed(db, row.id, out.lastError)
      continue
    }

    const metaMime = row.meta?.mimeType
    const mimeType = typeof metaMime === 'string' ? metaMime : null
    try {
      markResultDownloading(db, row.id)
      const common = {
        jobId: job.id,
        urlOrDataUrl: url,
        mimeType,
        resumePartRelPath: row.tempRelPath,
        onProgress: progressWriter(db, row.id),
      }
      const dl = row.mediaType === 'video'
        ? await downloadVideoResult(db, root, { ...common, assetBizId })
        : await downloadImageResult(db, root, { ...common, assetType, assetBizId })
      // 视频结果必须记下输入图片版本（任务请求快照里的 inputMediaVersionBizId）
      if (opts.recordUsage !== false && row.mediaType === 'video' && inputVersion) {
        recordMediaUsage(db, {
          mediaVersionBizId: inputVersion,
          targetType: 'job',
          targetBizId: job.bizId,
        })
      }
      markResultDownloaded(db, row.id, dl.relPath, dl.mediaFileBizId)
      out.downloaded += 1
    } catch (e) {
      const message = (e as Error)?.message ?? String(e)
      out.failed += 1
      out.lastError = message
      // 磁盘满 / 结果过期（有 retention 时）/ 其它下载失败 —— 只落在结果行（R-004）
      markResultFailed(db, row.id, message, downloadFailureErrorType(e, opts.resultRetentionMs ?? null))
    }
  }
  return out
}

/** 结果行是否处于「未完成下载」：downloading，或 download_failed 且有 .part */
export function isIncompleteDownload(r: JobResultRow): boolean {
  if (r.fileStatus === 'downloading') return true
  return r.fileStatus === 'download_failed' && !!r.tempRelPath
}

export interface ResumeDownloadsResult {
  /** 续传（含从头重下）的结果条数 */
  resumed: number
  downloaded: number
  failed: number
}

/**
 * 启动恢复：继续未完成的下载（8.6「恢复已完成任务的结果获取」「检查临时文件」）。
 *
 * 只重取**结果文件**，不重新提交、不重新生成；`.part` 存在时断点续传。
 * 失败保留 `.part` 与进度，等用户点「继续下载」。
 */
export async function resumeIncompleteDownloads(db: DatabaseSync): Promise<ResumeDownloadsResult> {
  const out: ResumeDownloadsResult = { resumed: 0, downloaded: 0, failed: 0 }
  const rows = db
    .prepare(
      `SELECT r.id, r.job_id
         FROM doc_job_result r
        WHERE r.file_status = 'downloading'
           OR (r.file_status = 'download_failed' AND r.temp_rel_path IS NOT NULL)
        ORDER BY r.id`,
    )
    .all() as { id: number; job_id: number }[]
  if (rows.length === 0) return out

  const byJob = new Map<number, number[]>()
  for (const r of rows) {
    const list = byJob.get(Number(r.job_id)) ?? []
    list.push(Number(r.id))
    byJob.set(Number(r.job_id), list)
  }

  for (const [jobId, resultIds] of byJob) {
    let job: JobRow
    try {
      job = getJobById(db, jobId)
    } catch {
      continue
    }
    const wanted = new Set(resultIds)
    const targets = listResults(db, jobId).filter((r) => wanted.has(r.id))
    if (targets.length === 0) continue
    out.resumed += targets.length
    const summary = await downloadJobResults(db, job, targets, {
      urls: targets.map((r) => r.resultUrl),
      resultRetentionMs: null,
      recordUsage: job.kind === 'video',
    })
    try {
      addAttempt(db, jobId, {
        phase: 'fetch',
        ok: summary.failed === 0,
        errorType: summary.failed > 0 ? 'download_failed' : null,
        providerJobId: job.providerJobId,
        note: mainI18n.t('mainJobs.resultDownload.resumeSummaryNote', {
          count: targets.length,
          downloaded: summary.downloaded,
          failed: summary.failed,
        }),
      })
    } catch {
      /* attempt 写不进去不影响下载结果 */
    }
    out.downloaded += summary.downloaded
    out.failed += summary.failed
  }
  return out
}
