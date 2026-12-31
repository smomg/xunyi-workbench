/**
 * 状态字典 —— 新基线《03-UI裁决与状态字典》R-026～R-035 的实现基线。
 *
 * 四层状态各管各的，谁都不许顶替谁（E-16：两层不混用）：
 *   任务主状态  job.status          8 态（R-028）
 *   任务阶段    job.phase           submit / generate / fetch（保留，不等于状态）
 *   文件状态    doc_job_result.file_status / doc_media_file.status
 *                                   not_downloaded / downloading / downloaded /
 *                                   download_failed / file_missing / file_invalid（R-004）
 *                                   —— file_missing / file_invalid **只在文件层**，不进 review_status
 *   审核状态    doc_media_version.review_status
 *                                   图片 candidate / adopted；视频 pending_review / adopted / rejected（R-029）
 *
 * 删除标记与审核状态并列，不是审核取值：`doc_media_version.deleted_at` 有值 = 已删除，
 * `review_status` 保持删除前的值（E-17 / 05 §D2 / R-047）。列里的 `deleted`
 * 只是迁移 44 之前写下的历史值，新写入不再产生。
 *
 * 这里是**唯一**的取值与中文文案定义处：主进程、Renderer、迁移测试都从这里取。
 * 项目约定「会演进的枚举不写进 SQL CHECK」；任务主状态是 R-028 钉死的 8 态，
 * 迁移 27 仍用 CHECK 兜底（改一次就要重建表，认了）。
 */

// ---------- 任务 ----------

/** R-028：8 态。原「等待提交」「已完成」并入「待提交」「成功」。 */
export type JobStatus =
  | 'pending'
  | 'submitting'
  | 'queued'
  | 'generating'
  | 'succeeded'
  | 'failed'
  | 'unknown'
  | 'cancelled'

/** 阶段保留，但不等于状态：一个任务可以在 submit 阶段排队，也可以在 fetch 阶段成功。 */
export type JobPhase = 'submit' | 'generate' | 'fetch'

export const JOB_STATUSES: readonly JobStatus[] = [
  'pending',
  'submitting',
  'queued',
  'generating',
  'succeeded',
  'failed',
  'unknown',
  'cancelled',
]

export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  pending: '待提交',
  submitting: '提交中',
  queued: '排队中',
  generating: '生成中',
  succeeded: '成功',
  failed: '失败',
  unknown: '状态未知',
  cancelled: '已取消',
}

export const JOB_PHASE_LABEL: Record<JobPhase, string> = {
  submit: '提交',
  generate: '生成',
  fetch: '取结果',
}

/**
 * 错误类型的中文文案 —— 只收录文档点名的几种（E12 第六轮表 3）：
 *   INSUFFICIENT_BALANCE 余额不足 / CONTENT_REJECTED 内容被拒绝 /
 *   RESULT_EXPIRED 结果已过期 / DISK_FULL 磁盘空间不足。
 * 不认识的错误类型原样显示，**不新建错误类型**。
 */
export const JOB_ERROR_TYPE_LABEL: Record<string, string> = {
  insufficient_balance: '余额不足',
  content_rejected: '内容被拒绝',
  result_expired: '结果已过期',
  disk_full: '磁盘空间不足',
  download_failed: '下载失败',
  generation_failed: '生成失败',
  submit_timeout: '提交超时',
  submit_rejected: '服务商拒绝受理',
  rate_limit: '服务商限流',
  auth: '鉴权失败',
  unsupported: '能力不支持',
  provider_error: '服务商故障',
}

/** 错误类型 → 中文；没登记的原样返回（调用方自己决定怎么展示） */
export function jobErrorTypeText(raw: string | null | undefined): string {
  if (!raw) return '—'
  return JOB_ERROR_TYPE_LABEL[raw] ?? raw
}

const TERMINAL_JOB_STATUS: ReadonlySet<JobStatus> = new Set<JobStatus>([
  'succeeded',
  'failed',
  'cancelled',
])

/** 终态：不再有任何自动流转（用户重试是显式人工动作，不算流转）。 */
export function isTerminalJobStatus(s: JobStatus): boolean {
  return TERMINAL_JOB_STATUS.has(s)
}

/**
 * R-028 / R-045 的合法流转表。
 *
 *   pending → submitting → queued → generating → succeeded / failed / cancelled
 *   submitting / queued / generating → unknown → queued / generating / failed（查询确认后）
 *
 * 人工回退只剩一条：unknown → pending（用户确认「服务商未接受」，R-028 不得自动重提）。
 * `failed → pending` 已删除（R-045）：重试 = **新建任务**，原任务保持 failed 不动。
 *
 * 取消写 `cancelled` 的条件不只看状态（R-045）：
 *   pending / submitting 且无 providerJobId → 本地取消；
 *   queued / generating / unknown 且已提交 → 必须服务商确认取消（适配器支持才允许调用）；
 *   unknown 无远端任务号 → 不得本地取消，保持 unknown 等人工裁决。
 *
 * 同步服务商例外：submitting → succeeded（提交响应直接带回结果，没有 queued/generating）。
 *
 * 同一状态到自身视为合法（幂等写入 / 重复查询）。
 */
const NEXT_JOB_STATUS: Record<JobStatus, readonly JobStatus[]> = {
  pending: ['submitting', 'cancelled'],
  // 同步服务商：提交响应里直接带回结果，没有 queued/generating，提交即成功
  submitting: ['queued', 'succeeded', 'unknown', 'failed', 'cancelled'],
  queued: ['generating', 'unknown', 'failed', 'cancelled'],
  generating: ['succeeded', 'failed', 'unknown', 'cancelled'],
  // unknown 不得直接判失败；只有查询确认后才允许回 queued / generating 或判 failed。
  // pending 是人工回退：用户确认服务商未接受（job.resolveNeedsConfirm → retry）。
  // cancelled 同样只由人工裁决（放弃）写入，cancel API 不得把 unknown 本地取消。
  unknown: ['queued', 'generating', 'failed', 'cancelled', 'pending'],
  succeeded: [],
  // R-045：重试建新任务；同记录 failed → pending 的回退路径已删除
  failed: [],
  cancelled: [],
}

export function nextJobStatusAllowed(from: JobStatus, to: JobStatus): boolean {
  if (from === to) return true
  return (NEXT_JOB_STATUS[from] ?? []).includes(to)
}

/**
 * 人工回退（确认未接受后重新排队）。
 * 只给 jobs API 的 `job.resolveNeedsConfirm` 用；failed 不在其中（R-045 重试=新任务）。
 */
export function isManualJobRequeue(from: JobStatus, to: JobStatus): boolean {
  return to === 'pending' && from === 'unknown'
}

// ---------- 文件 ----------

/** R-004 / R-029：下载层状态。任务成功但下载失败，只落在这里（任务仍是 succeeded）。 */
export type FileStatus =
  | 'not_downloaded'
  | 'downloading'
  | 'downloaded'
  | 'download_failed'
  | 'file_missing'
  | 'file_invalid'

export const FILE_STATUSES: readonly FileStatus[] = [
  'not_downloaded',
  'downloading',
  'downloaded',
  'download_failed',
  'file_missing',
  'file_invalid',
]

export const FILE_STATUS_LABEL: Record<FileStatus, string> = {
  not_downloaded: '未下载',
  downloading: '下载中',
  downloaded: '已下载',
  download_failed: '下载失败',
  file_missing: '文件缺失',
  file_invalid: '文件异常',
}

/**
 * 物理文件自身的健康状态（`doc_media_file.status`）：
 * ok / file_missing / file_invalid。与下载层 FileStatus 是两回事 ——
 * 一个文件可能「已下载」但后来被用户在资源管理器删掉（file_missing）。
 */
export type MediaFileStatus = 'ok' | 'file_missing' | 'file_invalid'

export const MEDIA_FILE_STATUS_LABEL: Record<MediaFileStatus, string> = {
  ok: '正常',
  file_missing: '文件缺失',
  file_invalid: '文件异常',
}

/** R-035：素材文件本体也逻辑删除。hidden = 从当前列表隐藏（筛选），deleted = 删除。 */
export type MediaLifecycle = 'active' | 'hidden' | 'deleted'

export const MEDIA_LIFECYCLE_LABEL: Record<MediaLifecycle, string> = {
  active: '正常',
  hidden: '已隐藏',
  deleted: '已删除',
}

// ---------- 审核 ----------

/**
 * 资产 / 镜头图片版本（R-029 图片行）。
 *
 * 当前有效取值只有 `candidate` / `adopted`；`deleted` 是迁移 44 之前的**历史列值**
 * （删除已改为 `doc_media_version.deleted_at`，R-047 / E-17），新写入不再产生。
 * 数组仍保留全集：DB CHECK / 迁移 / 旧行归一都按列全集判断。
 */
export type MediaReviewStatus = 'candidate' | 'adopted' | 'deleted'

export const MEDIA_REVIEW_STATUSES: readonly MediaReviewStatus[] = [
  'candidate',
  'adopted',
  'deleted',
]

/**
 * 图片版本的**当前有效**审核取值（03 §二；不含历史 `deleted`）。
 * 判断「已删」请用 `deleted_at`，不要用 review_status。
 */
export const ACTIVE_MEDIA_REVIEW_STATUSES: readonly MediaReviewStatus[] = [
  'candidate',
  'adopted',
]

export const MEDIA_REVIEW_STATUS_LABEL: Record<MediaReviewStatus, string> = {
  candidate: '候选',
  adopted: '已采用',
  deleted: '已删除',
}

/**
 * 视频结果审核（R-029 视频行）。
 *
 * 当前有效取值：`pending_review` / `adopted` / `rejected`；`deleted` 同上，是历史列值。
 * 迁移 27 先按图片集合兜底（pending→candidate、rejected→deleted）；
 * 迁移 28 起视频版本落自己的取值。
 */
export type VideoReviewStatus = 'pending_review' | 'adopted' | 'rejected' | 'deleted'

export const VIDEO_REVIEW_STATUSES: readonly VideoReviewStatus[] = [
  'pending_review',
  'adopted',
  'rejected',
  'deleted',
]

/** 视频结果的**当前有效**审核取值（03 §二；不含历史 `deleted`） */
export const ACTIVE_VIDEO_REVIEW_STATUSES: readonly VideoReviewStatus[] = [
  'pending_review',
  'adopted',
  'rejected',
]

export const VIDEO_REVIEW_STATUS_LABEL: Record<VideoReviewStatus, string> = {
  pending_review: '待审核',
  adopted: '已采用',
  rejected: '未采用',
  deleted: '已删除',
}

/**
 * 媒体版本的审核状态**列全集**：图片结果 ∪ 视频结果（含历史 `deleted`）。
 *
 * 同一列 `doc_media_version.review_status` 按 `media_kind` 取不同子集：
 *   image → candidate / adopted（+ 历史 deleted）
 *   video → pending_review / adopted / rejected（+ 历史 deleted）
 * 迁移 28 落实；领域层 adopt / reject 按 media_kind 校验。
 * 「当前有效子集」见 `ACTIVE_MEDIA_REVIEW_STATUSES` / `ACTIVE_VIDEO_REVIEW_STATUSES`，
 * 删除判定见 `isLegacyDeletedReviewStatus` 与 `doc_media_version.deleted_at`（E-17）。
 */
export type MediaVersionReviewStatus = MediaReviewStatus | VideoReviewStatus

export const MEDIA_VERSION_REVIEW_STATUSES: readonly MediaVersionReviewStatus[] = [
  'candidate',
  'pending_review',
  'adopted',
  'rejected',
  'deleted',
]

export const MEDIA_VERSION_REVIEW_STATUS_LABEL: Record<MediaVersionReviewStatus, string> = {
  candidate: '候选',
  pending_review: '待审核',
  adopted: '已采用',
  rejected: '未采用',
  deleted: '已删除',
}

/**
 * 旧行兼容：`review_status='deleted'` 是迁移 44 之前写下的历史值。
 * 新写入不再产生；判断是否已删请用 `doc_media_version.deleted_at`（R-047 / E-17）。
 */
export function isLegacyDeletedReviewStatus(raw: string | null | undefined): boolean {
  return String(raw ?? '') === 'deleted'
}
