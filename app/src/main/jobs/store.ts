/**
 * 任务持久化 —— 8.3「任务持久化」+ 8.4「先持久化任务，再发起 API 请求」。
 *
 * 只负责读写 `doc_job*` 四张表；**不提交、不查询、不下载**（那是 worker 的事）。
 * 所有写操作都走 `withTransaction` 并写 `change_log`（架构守则第 3 条）。
 * 状态只在这里改 —— 别处不直接 UPDATE doc_job。
 */

import type { DatabaseSync } from 'node:sqlite'
import type {
  JobAttemptRow,
  JobDetail,
  JobKind,
  JobPhase,
  JobResultRow,
  JobRow,
  JobStatus,
} from '@shared/ipc-contract'
// 运行时直跑（api-smoke）不走 vite alias，值导入一律用相对路径
import { FILE_STATUSES, nextJobStatusAllowed } from '../../shared/status.ts'
import type { FileStatus } from '../../shared/status.ts'
import type { FetchResult } from '../providers/types.ts'
import { withTransaction } from '../db/change-log.ts'
import { allocateReadableId } from '../domain/readable-id.ts'
import { resolveMediaFile } from '../domain/media-file-identity.ts'
import { logWarn } from '../settings/log.ts'
import mainI18n from '../i18n.ts'

export class JobError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'JobError'
    this.code = code
  }
}

const KINDS: readonly JobKind[] = ['image', 'video', 'image_edit']

interface RawJob {
  id: number
  biz_id: string
  kind: string
  status: string
  phase: string
  provider_id: string
  model_id: string
  episode_biz_id: string | null
  shot_biz_id: string | null
  request_json: string | null
  provider_job_id: string | null
  error_code: string | null
  error_type: string | null
  error_message: string | null
  retryable: number
  submitted_at: number | null
  finished_at: number | null
  created_at: number
  updated_at: number
}

const SELECT = `SELECT id, biz_id, kind, status, phase, provider_id, model_id,
                       episode_biz_id, shot_biz_id, request_json, provider_job_id,
                       error_code, error_type, error_message, retryable,
                       submitted_at, finished_at, created_at, updated_at
                FROM doc_job`

function parseJson(text: string | null): Record<string, unknown> | null {
  if (!text) return null
  try {
    const v = JSON.parse(text) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function toRow(r: RawJob): JobRow {
  return {
    id: Number(r.id),
    bizId: String(r.biz_id),
    kind: r.kind === 'video' ? 'video' : r.kind === 'image_edit' ? 'image_edit' : 'image',
    status: r.status as JobStatus,
    phase: r.phase as JobPhase,
    providerId: String(r.provider_id),
    modelId: String(r.model_id),
    episodeBizId: r.episode_biz_id,
    shotBizId: r.shot_biz_id,
    request: parseJson(r.request_json),
    providerJobId: r.provider_job_id,
    errorCode: r.error_code,
    errorType: r.error_type,
    errorMessage: r.error_message,
    retryable: Number(r.retryable) === 1,
    submittedAt: r.submitted_at === null ? null : Number(r.submitted_at),
    finishedAt: r.finished_at === null ? null : Number(r.finished_at),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  }
}

// ---------- 查询 ----------

export function getJobRow(db: DatabaseSync, jobBizId: string): JobRow {
  const raw = db.prepare(`${SELECT} WHERE biz_id = ?`).get(jobBizId) as RawJob | undefined
  if (!raw) throw new JobError('jobNotFound', mainI18n.t('mainJobs.common.jobNotFound', { jobBizId }))
  return toRow(raw)
}

export function getJobById(db: DatabaseSync, id: number): JobRow {
  const raw = db.prepare(`${SELECT} WHERE id = ?`).get(id) as RawJob | undefined
  if (!raw) throw new JobError('jobNotFound', mainI18n.t('mainJobs.store.jobNotFoundById', { id }))
  return toRow(raw)
}

export function listJobs(db: DatabaseSync, filter: { status?: JobStatus } = {}): JobRow[] {
  const where: string[] = []
  const args: string[] = []
  if (filter.status) {
    where.push('status = ?')
    args.push(filter.status)
  }
  const sql = `${SELECT}${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 500`
  return (db.prepare(sql).all(...args) as unknown as RawJob[]).map(toRow)
}

/** 按主状态计数（全局任务面板的角标）；没有的状态记 0。键 = R-028 的 8 态 */
export type JobStatusCounts = Record<JobStatus, number>

export function countJobsByStatus(db: DatabaseSync): JobStatusCounts {
  const counts: JobStatusCounts = {
    pending: 0,
    submitting: 0,
    queued: 0,
    generating: 0,
    succeeded: 0,
    failed: 0,
    unknown: 0,
    cancelled: 0,
  }
  const rows = db
    .prepare(`SELECT status, COUNT(*) AS n FROM doc_job GROUP BY status`)
    .all() as { status?: string; n?: number }[]
  for (const r of rows) {
    const status = String(r.status ?? '') as JobStatus
    if (status in counts) counts[status] = Number(r.n ?? 0)
  }
  return counts
}

function listAttempts(db: DatabaseSync, jobId: number): JobAttemptRow[] {
  const rows = db
    .prepare(
      `SELECT id, attempt_no, phase, ok, error_type, provider_job_id,
              started_at, finished_at, note
       FROM doc_job_attempt WHERE job_id = ? ORDER BY attempt_no`,
    )
    .all(jobId) as Record<string, unknown>[]
  return rows.map((r) => ({
    id: Number(r.id),
    attemptNo: Number(r.attempt_no),
    phase: String(r.phase) as JobPhase,
    ok: Number(r.ok) === 1,
    errorType: r.error_type === null ? null : String(r.error_type),
    providerJobId: r.provider_job_id === null ? null : String(r.provider_job_id),
    startedAt: Number(r.started_at),
    finishedAt: r.finished_at === null ? null : Number(r.finished_at),
    note: r.note === null ? null : String(r.note),
  }))
}

export function listResults(db: DatabaseSync, jobId: number): JobResultRow[] {
  const rows = db
    .prepare(
      `SELECT id, biz_id, job_id, media_type, result_url, local_path, file_status,
              media_file_biz_id, width, height, duration, meta_json,
              bytes_downloaded, temp_rel_path, created_at
       FROM doc_job_result WHERE job_id = ? ORDER BY id`,
    )
    .all(jobId) as Record<string, unknown>[]
  return rows.map((r) => ({
    id: Number(r.id),
    bizId: String(r.biz_id),
    jobId: Number(r.job_id),
    mediaType: r.media_type === 'video' ? 'video' : 'image',
    resultUrl: r.result_url === null ? null : String(r.result_url),
    localPath: r.local_path === null ? null : String(r.local_path),
    // E-30：结果行直接持有文件身份（迁移 49）；旧结果为 null，读取方明确知道要回退
    mediaFileBizId: r.media_file_biz_id === null || r.media_file_biz_id === undefined
      ? null
      : String(r.media_file_biz_id),
    // 以 file_status 为准；老库/脏值一律当「未下载」
    fileStatus: fileStatusOf(r.file_status),
    width: r.width === null ? null : Number(r.width),
    height: r.height === null ? null : Number(r.height),
    duration: r.duration === null ? null : Number(r.duration),
    meta: parseJson(r.meta_json === null ? null : String(r.meta_json)),
    bytesDownloaded: Number(r.bytes_downloaded ?? 0) || 0,
    tempRelPath: r.temp_rel_path === null || r.temp_rel_path === undefined
      ? null
      : String(r.temp_rel_path),
    createdAt: Number(r.created_at),
  }))
}

/** 文件状态收敛到字典内的 6 值；认不出的按 not_downloaded（宁可重试下载，不谎报已下载） */
function fileStatusOf(raw: unknown): FileStatus {
  const s = String(raw ?? '')
  return (FILE_STATUSES as readonly string[]).includes(s) ? (s as FileStatus) : 'not_downloaded'
}

/** 旧 status 列暂时保留，写新值时顺手同步一份，方便老工具对账 */
function legacyResultStatus(s: FileStatus): 'pending' | 'downloaded' | 'failed' {
  if (s === 'downloaded') return 'downloaded'
  if (s === 'download_failed' || s === 'file_missing' || s === 'file_invalid') return 'failed'
  return 'pending'
}

/** 详情 = 行 + 全部尝试 + 全部结果 */
export function getJob(db: DatabaseSync, jobBizId: string): JobDetail {
  const row = getJobRow(db, jobBizId)
  return {
    ...row,
    attempts: listAttempts(db, row.id),
    results: listResults(db, row.id),
  }
}

// ---------- 写：创建 ----------

export interface CreateJobInput {
  kind: JobKind
  providerId: string
  modelId: string
  episodeBizId?: string | null
  shotBizId?: string | null
  request?: Record<string, unknown>
}

/**
 * 建任务：**先写库再提交**。
 * 同一事务里写 doc_job 与 doc_job_snapshot（提交内容的快照），之后不再改。
 */
export function createJob(db: DatabaseSync, input: CreateJobInput): JobRow {
  if (!KINDS.includes(input.kind)) {
    throw new JobError('badKind', mainI18n.t('mainJobs.store.unknownJobKind', {
      kind: String(input.kind),
    }))
  }
  if (!input.providerId) throw new JobError('badProvider', mainI18n.t('mainJobs.store.providerIdRequired'))
  if (!input.modelId) throw new JobError('badModel', mainI18n.t('mainJobs.store.modelIdRequired'))
  if (input.request !== undefined && (input.request === null || typeof input.request !== 'object')) {
    throw new JobError('badRequest', mainI18n.t('mainJobs.store.requestMustBeObject'))
  }

  const now = Date.now()
  const requestJson = JSON.stringify(input.request ?? {})

  return withTransaction(db, { actor: 'user', note: '创建任务' }, (tx) => {
    const bizId = allocateReadableId(db, 'JOB')
    const info = db
      .prepare(
        `INSERT INTO doc_job(
           biz_id, kind, status, phase, provider_id, model_id,
           episode_biz_id, shot_biz_id, request_json, retryable,
           created_at, updated_at
         ) VALUES(?,?, 'pending', 'submit', ?,?,?,?,?, 0, ?, ?)`,
      )
      .run(
        bizId,
        input.kind,
        input.providerId,
        input.modelId,
        input.episodeBizId ?? null,
        input.shotBizId ?? null,
        requestJson,
        now,
        now,
      )
    const id = Number(info.lastInsertRowid)

    db.prepare(`INSERT INTO doc_job_snapshot(job_id, request_json, created_at) VALUES(?,?,?)`).run(
      id,
      requestJson,
      now,
    )

    tx.record({
      op: 'job-create',
      entity: 'doc_job',
      entityId: id,
      before: null,
      after: { biz_id: bizId, kind: input.kind, provider: input.providerId, model: input.modelId },
    })

    return toRow(db.prepare(`${SELECT} WHERE id = ?`).get(id) as unknown as RawJob)
  })
}

// ---------- 写：状态 ----------

export interface JobPatch {
  status?: JobStatus
  phase?: JobPhase
  providerJobId?: string | null
  errorCode?: string | null
  errorType?: string | null
  errorMessage?: string | null
  retryable?: boolean
  submittedAt?: number | null
  finishedAt?: number | null
}

const PATCH_COLUMNS: Record<keyof JobPatch, string> = {
  status: 'status',
  phase: 'phase',
  providerJobId: 'provider_job_id',
  errorCode: 'error_code',
  errorType: 'error_type',
  errorMessage: 'error_message',
  retryable: 'retryable',
  submittedAt: 'submitted_at',
  finishedAt: 'finished_at',
}

/** 状态/阶段/错误只经这里改；`retryable` 存 0/1 */
export function updateJob(db: DatabaseSync, jobId: number, patch: JobPatch): JobRow {
  const before = getJobById(db, jobId)
  // 流转只认 R-028 的表（含两条人工回退）；越级写入直接拒绝，避免页面/轮询各写一套
  if (patch.status && !nextJobStatusAllowed(before.status, patch.status)) {
    throw new JobError(
      'badTransition',
      mainI18n.t('mainJobs.store.badTransition', {
        bizId: before.bizId,
        from: before.status,
        to: patch.status,
      }),
    )
  }
  const sets: string[] = []
  const args: (string | number | null)[] = []

  for (const key of Object.keys(patch) as (keyof JobPatch)[]) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue
    const value = patch[key]
    sets.push(`${PATCH_COLUMNS[key]} = ?`)
    args.push(typeof value === 'boolean' ? (value ? 1 : 0) : value === undefined ? null : value)
  }
  if (sets.length === 0) return before

  sets.push('updated_at = ?')
  args.push(Date.now())

  withTransaction(db, { actor: 'system', note: '任务状态更新' }, (tx) => {
    db.prepare(`UPDATE doc_job SET ${sets.join(', ')} WHERE id = ?`).run(...args, jobId)
    tx.record({
      op: 'job-update',
      entity: 'doc_job',
      entityId: jobId,
      before: { status: before.status, phase: before.phase, providerJobId: before.providerJobId },
      after: { patch },
    })
  })

  return getJobById(db, jobId)
}

// ---------- 写：尝试 ----------

export interface AddAttemptInput {
  phase: JobPhase
  ok: boolean
  errorType?: string | null
  providerJobId?: string | null
  startedAt?: number
  finishedAt?: number | null
  note?: string | null
}

/** 每次提交 / 查询 / 取结果都留一条；attempt_no 自增，历史不覆盖 */
export function addAttempt(db: DatabaseSync, jobId: number, input: AddAttemptInput): JobAttemptRow {
  const startedAt = input.startedAt ?? Date.now()
  const finishedAt = input.finishedAt === undefined ? Date.now() : input.finishedAt

  return withTransaction(db, { actor: 'system', note: '记录任务尝试' }, (tx) => {
    const row = db
      .prepare(`SELECT COALESCE(MAX(attempt_no), 0) AS n FROM doc_job_attempt WHERE job_id = ?`)
      .get(jobId) as { n?: number } | undefined
    const attemptNo = Number(row?.n ?? 0) + 1
    const info = db
      .prepare(
        `INSERT INTO doc_job_attempt(
           job_id, attempt_no, phase, ok, error_type, provider_job_id,
           started_at, finished_at, note
         ) VALUES(?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        jobId,
        attemptNo,
        input.phase,
        input.ok ? 1 : 0,
        input.errorType ?? null,
        input.providerJobId ?? null,
        startedAt,
        finishedAt,
        input.note ?? null,
      )
    const id = Number(info.lastInsertRowid)
    tx.record({
      op: 'job-attempt',
      entity: 'doc_job_attempt',
      entityId: id,
      before: null,
      after: { job_id: jobId, attempt_no: attemptNo, phase: input.phase, ok: input.ok, error_type: input.errorType ?? null },
    })
    return {
      id,
      attemptNo,
      phase: input.phase,
      ok: input.ok,
      errorType: input.errorType ?? null,
      providerJobId: input.providerJobId ?? null,
      startedAt,
      finishedAt,
      note: input.note ?? null,
    }
  })
}

// ---------- 写：结果 ----------

/** 结果开始下载：file_status = downloading（界面可显示「下载中」，失败会再落到 download_failed） */
export function markResultDownloading(db: DatabaseSync, resultId: number): void {
  const before = db
    .prepare(`SELECT file_status FROM doc_job_result WHERE id = ?`)
    .get(resultId) as { file_status?: string } | undefined
  if (!before) throw new JobError('resultNotFound', mainI18n.t('mainJobs.store.resultNotFound', { id: resultId }))

  withTransaction(db, { actor: 'system', note: '开始下载结果' }, (tx) => {
    db.prepare(`UPDATE doc_job_result SET file_status = 'downloading' WHERE id = ?`).run(resultId)
    tx.record({
      op: 'job-result-downloading',
      entity: 'doc_job_result',
      entityId: resultId,
      before: { file_status: before.file_status ?? 'not_downloaded' },
      after: { file_status: 'downloading' },
    })
  })
}

/**
 * 结果下载成功：记 local_path、清临时文件与进度，置 file_status=downloaded（任务状态不动）。
 *
 * `mediaFileBizId` 由下载器直接给出（下载时刚登记的文件身份）；缺省时优先沿用结果行
 * 已有的 `media_file_biz_id`，最后才按 rel_path 回退（**仅旧调用方兼容**，会写 WARN 日志）。
 * 身份能确定就写进 `doc_job_result.media_file_biz_id`，以后反查文件不必再按路径猜。
 */
export function markResultDownloaded(
  db: DatabaseSync,
  resultId: number,
  localPath: string,
  mediaFileBizId?: string | null,
): void {
  const before = db
    .prepare(
      `SELECT file_status, local_path, media_file_biz_id, bytes_downloaded, temp_rel_path
         FROM doc_job_result WHERE id = ?`,
    )
    .get(resultId) as
    | {
      file_status?: string
      local_path?: string | null
      media_file_biz_id?: string | null
      bytes_downloaded?: number
      temp_rel_path?: string | null
    }
    | undefined
  if (!before) throw new JobError('resultNotFound', mainI18n.t('mainJobs.store.resultNotFound', { id: resultId }))

  // E-30：身份优先（本次下载给的 ID > 结果行已登记的 ID > 过渡期路径回退）
  const explicit = String(mediaFileBizId ?? '').trim()
  const known = explicit || String(before.media_file_biz_id ?? '').trim()
  const resolved = known
    ? resolveMediaFile(db, { bizId: known })
    : resolveMediaFile(db, { relPath: localPath })
  const fileBizId = resolved?.file.bizId ?? ''

  withTransaction(db, { actor: 'system', note: '结果下载完成' }, (tx) => {
    const sets = [
      `file_status = 'downloaded'`,
      `status = 'downloaded'`,
      'local_path = ?',
      'bytes_downloaded = 0',
      'temp_rel_path = NULL',
    ]
    const args: (string | null)[] = [localPath]
    if (fileBizId) {
      sets.push('media_file_biz_id = ?')
      args.push(fileBizId)
    }
    db.prepare(`UPDATE doc_job_result SET ${sets.join(', ')} WHERE id = ?`)
      .run(...args, resultId)
    tx.record({
      op: 'job-result-downloaded',
      entity: 'doc_job_result',
      entityId: resultId,
      before: {
        file_status: before.file_status ?? 'not_downloaded',
        local_path: before.local_path ?? null,
        media_file_biz_id: before.media_file_biz_id ?? null,
        bytes_downloaded: Number(before.bytes_downloaded ?? 0),
        temp_rel_path: before.temp_rel_path ?? null,
      },
      after: {
        file_status: 'downloaded',
        local_path: localPath,
        media_file_biz_id: fileBizId || (before.media_file_biz_id ?? null),
        bytes_downloaded: 0,
        temp_rel_path: null,
      },
    })
  })
}

export interface ResultDownloadProgressInput {
  bytesDownloaded: number
  /** `.part` 相对路径；null = 还没有临时文件 */
  tempRelPath: string | null
  /** 服务端声明的总大小；省略 = 不改 meta 里的旧值 */
  totalBytes?: number | null
}

/**
 * 下载进度（8.6「保存下载进度」）：只更新 `bytes_downloaded` / `temp_rel_path`，
 * **不改 file_status**。调用方（下载器）已按 ≥1MB 节流。
 *
 * 总大小不是新列：存在 `meta_json.downloadTotalBytes`（与 downloadError 同处）。
 */
export function setResultDownloadProgress(
  db: DatabaseSync,
  resultId: number,
  input: ResultDownloadProgressInput,
): void {
  const before = db
    .prepare(`SELECT bytes_downloaded, temp_rel_path, meta_json FROM doc_job_result WHERE id = ?`)
    .get(resultId) as
    | { bytes_downloaded?: number; temp_rel_path?: string | null; meta_json?: string | null }
    | undefined
  if (!before) throw new JobError('resultNotFound', mainI18n.t('mainJobs.store.resultNotFound', { id: resultId }))

  const bytes = Math.max(0, Math.floor(Number(input.bytesDownloaded ?? 0) || 0))
  const temp = input.tempRelPath ?? null

  const sets = ['bytes_downloaded = ?', 'temp_rel_path = ?']
  const args: (number | string | null)[] = [bytes, temp]

  let meta: Record<string, unknown> | null = null
  if (input.totalBytes !== undefined) {
    meta = {}
    if (before.meta_json) {
      try {
        const parsed = JSON.parse(before.meta_json) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          meta = parsed as Record<string, unknown>
        }
      } catch {
        meta = {}
      }
    }
    if (input.totalBytes === null) delete meta.downloadTotalBytes
    else meta.downloadTotalBytes = Math.max(0, Math.floor(input.totalBytes))
    sets.push('meta_json = ?')
    args.push(JSON.stringify(meta))
  }

  withTransaction(db, { actor: 'system', note: '记录下载进度' }, (tx) => {
    db.prepare(`UPDATE doc_job_result SET ${sets.join(', ')} WHERE id = ?`).run(...args, resultId)
    tx.record({
      op: 'job-result-progress',
      entity: 'doc_job_result',
      entityId: resultId,
      before: {
        bytes_downloaded: Number(before.bytes_downloaded ?? 0),
        temp_rel_path: before.temp_rel_path ?? null,
      },
      after: { bytes_downloaded: bytes, temp_rel_path: temp },
    })
  })
}

/**
 * 结果下载失败：只把这条结果标 download_failed（任务仍是 succeeded，**不重新生成**）。
 *
 * `errorType` 是该结果的错误分类（`disk_full` / `result_expired` / `download_failed`），
 * 落在 `meta_json.downloadErrorType`（不新增列、不改状态字典）。
 */
export function markResultFailed(
  db: DatabaseSync,
  resultId: number,
  note: string,
  errorType: string | null = null,
): void {
  const before = db
    .prepare(`SELECT file_status, local_path, meta_json FROM doc_job_result WHERE id = ?`)
    .get(resultId) as { file_status?: string; local_path?: string | null; meta_json?: string | null } | undefined
  if (!before) throw new JobError('resultNotFound', mainI18n.t('mainJobs.store.resultNotFound', { id: resultId }))

  let meta: Record<string, unknown> = {}
  if (before.meta_json) {
    try {
      const parsed = JSON.parse(before.meta_json) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        meta = parsed as Record<string, unknown>
      }
    } catch {
      // 旧 meta 坏了就覆盖成只有错误信息，别让下载失败也写不进去
    }
  }
  meta.downloadError = note
  if (errorType) meta.downloadErrorType = errorType
  else delete meta.downloadErrorType

  withTransaction(db, { actor: 'system', note: '结果下载失败' }, (tx) => {
    db.prepare(
      `UPDATE doc_job_result SET file_status = 'download_failed', status = 'failed', meta_json = ?
       WHERE id = ?`,
    ).run(JSON.stringify(meta), resultId)
    tx.record({
      op: 'job-result-failed',
      entity: 'doc_job_result',
      entityId: resultId,
      before: { file_status: before.file_status ?? 'not_downloaded', local_path: before.local_path ?? null },
      after: { file_status: 'download_failed', note, error_type: errorType },
    })
  })
}

/**
 * 文件核对发现「已下载的结果文件」缺失 / 异常：
 * 只改这条结果的文件状态，**任务主状态保持 succeeded**（R-004 / 13.2 第 6 条）。
 *
 * 只处理 `file_status = 'downloaded'` 的行 —— 未下载 / 下载失败本来就没有可用文件，
 * 不能被这里的核对覆盖成另一个含义。返回实际改动的结果条数。
 *
 * `mediaFileBizId` 给出时按**文件身份**定位结果（优先）；只有旧结果行
 * （`media_file_biz_id IS NULL`）才按 `local_path` 回退，并写 WARN 日志。
 */
export function markResultsFileStatusByPath(
  db: DatabaseSync,
  localPath: string,
  fileStatus: Extract<FileStatus, 'file_missing' | 'file_invalid'>,
  note: string,
  mediaFileBizId?: string | null,
): number {
  const relPath = String(localPath ?? '').trim()
  const fileBizId = String(mediaFileBizId ?? '').trim()
  if (!relPath && !fileBizId) return 0

  const byId = fileBizId
    ? db
      .prepare(
        `SELECT id, file_status FROM doc_job_result
          WHERE file_status = 'downloaded' AND media_file_biz_id = ?`,
      )
      .all(fileBizId) as { id: number; file_status?: string }[]
    : []
  // 过渡期兼容：只有还没回填文件身份的旧结果才按路径匹配
  const byPath = relPath
    ? db
      .prepare(
        `SELECT id, file_status FROM doc_job_result
          WHERE file_status = 'downloaded' AND media_file_biz_id IS NULL AND local_path = ?`,
      )
      .all(relPath) as { id: number; file_status?: string }[]
    : []
  if (byPath.length > 0 && fileBizId) {
    logWarn(
      'media-identity',
      `文件核对按路径回退到 ${byPath.length} 条旧结果行（缺少 media_file_biz_id）：${relPath}`,
    )
  }
  const rows = [...byId, ...byPath]

  let marked = 0
  for (const r of rows) {
    const id = Number(r.id)
    withTransaction(db, { actor: 'system', note: '结果文件核对' }, (tx) => {
      db.prepare(`UPDATE doc_job_result SET file_status = ?, status = 'failed' WHERE id = ?`)
        .run(fileStatus, id)
      tx.record({
        op: 'job-result-file-check',
        entity: 'doc_job_result',
        entityId: id,
        before: { file_status: r.file_status ?? 'downloaded', local_path: relPath, media_file_biz_id: fileBizId || null },
        after: { file_status: fileStatus, local_path: relPath, media_file_biz_id: fileBizId || null },
        note,
      })
    })
    marked += 1
  }
  return marked
}

/** 结果入表；没下载的 localPath 为空，file_status = not_downloaded */
export function addResult(db: DatabaseSync, jobId: number, r: FetchResult): JobResultRow {
  return withTransaction(db, { actor: 'system', note: '登记任务结果' }, (tx) => {
    const bizId = allocateReadableId(db, 'RES')
    const fileStatus: FileStatus = r.localPath ? 'downloaded' : 'not_downloaded'
    const info = db
      .prepare(
        `INSERT INTO doc_job_result(
           biz_id, job_id, media_type, result_url, local_path, status, file_status,
           width, height, duration, meta_json, created_at
         ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        bizId,
        jobId,
        r.mediaType,
        r.url,
        r.localPath ?? null,
        legacyResultStatus(fileStatus),
        fileStatus,
        r.width ?? null,
        r.height ?? null,
        r.duration ?? null,
        r.meta ? JSON.stringify(r.meta) : null,
        Date.now(),
      )
    const id = Number(info.lastInsertRowid)
    tx.record({
      op: 'job-result',
      entity: 'doc_job_result',
      entityId: id,
      before: null,
      after: { biz_id: bizId, job_id: jobId, media_type: r.mediaType, url: r.url, file_status: fileStatus },
    })
    return {
      id,
      bizId,
      jobId,
      mediaType: r.mediaType,
      resultUrl: r.url,
      localPath: r.localPath ?? null,
      mediaFileBizId: null,
      fileStatus,
      width: r.width ?? null,
      height: r.height ?? null,
      duration: r.duration ?? null,
      meta: r.meta ?? null,
      bytesDownloaded: 0,
      tempRelPath: null,
      createdAt: Date.now(),
    }
  })
}
