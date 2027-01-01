/**
 * 全局任务通知的纯逻辑（无 React、无 DOM、无 localStorage）。
 *
 * 依据 UI-15 Notification（界面设计讨论16.txt:789-845）与任务中心 UI-10：
 *   · 任务「运行中 → 成功 / 失败 / 状态未知」时产生通知；
 *   · 结果文件状态变为「下载失败」时也产生通知（R-004：任务成功 ≠ 文件下载成功）；
 *   · 成功但结果下载失败时只报「下载失败」，不重复报成功；
 *   · 以「项目 + 任务 + 通知类型」去重，同一任务同一状态只推一次。
 */

import type { FileStatus, JobStatus, TaskCenterRow } from '@shared/ipc-contract'

/** UI-01 §5.5：运行中 = 提交中 / 排队中 / 生成中 */
export const TASK_RUNNING_STATUS: readonly JobStatus[] = ['submitting', 'queued', 'generating']

export interface TaskRowSnapshot {
  status: JobStatus
  fileStatus: FileStatus | null
}

export type TaskNoticeType = 'succeeded' | 'failed' | 'unknown' | 'download_failed'
export type TaskNoticeKind = 'success' | 'warning' | 'error'

export interface TaskNotice {
  /** 「项目 + 任务 + 通知类型」唯一键，用于去重 */
  key: string
  type: TaskNoticeType
  kind: TaskNoticeKind
  row: TaskCenterRow
  message: string
}

export interface TaskNoticeResult {
  notices: TaskNotice[]
  next: Map<string, TaskRowSnapshot>
}

export function taskRowKey(row: Pick<TaskCenterRow, 'projectPath' | 'jobBizId'>): string {
  return `${row.projectPath}::${row.jobBizId}`
}

export function isTaskRunning(status: JobStatus): boolean {
  return TASK_RUNNING_STATUS.includes(status)
}

export function taskNoticeSubject(row: TaskCenterRow): string {
  const s = row.content.summary
  return s && s !== '未关联资产 / 镜头' && s !== 'Unlinked asset / shot' ? s : row.jobBizId
}

export function taskKindText(kind: TaskCenterRow['type']): string {
  return kind === 'video' ? '视频生成' : '图片生成'
}

/**
 * 比较前后两次任务列表，返回本轮应推送的通知。
 *
 * @param previous 上一次的任务快照；null 表示首次观察（不通知历史任务）
 * @param rows     本轮任务列表
 * @param seen     已推送过的通知键；本函数会就地写入新键
 */
export function collectTaskNotices(
  previous: Map<string, TaskRowSnapshot> | null,
  rows: TaskCenterRow[],
  seen: Set<string>,
): TaskNoticeResult {
  const next = new Map<string, TaskRowSnapshot>()
  const notices: TaskNotice[] = []

  for (const row of rows) {
    const rowKey = taskRowKey(row)
    const snapshot: TaskRowSnapshot = { status: row.status, fileStatus: row.fileStatus }
    next.set(rowKey, snapshot)

    if (!previous) continue
    const before = previous.get(rowKey)
    if (!before) continue
    const wasRunning = isTaskRunning(before.status)
    const downloadBecameFailed = row.fileStatus === 'download_failed' && before.fileStatus !== 'download_failed'
    if (!wasRunning && !downloadBecameFailed) continue
    if (before.status === row.status && before.fileStatus === row.fileStatus) continue

    const candidates: { type: TaskNoticeType; kind: TaskNoticeKind; message: string }[] = []
    if (wasRunning && row.status === 'succeeded' && row.fileStatus !== 'download_failed') {
      candidates.push({
        type: 'succeeded',
        kind: 'success',
        message: `${taskNoticeSubject(row)} ${taskKindText(row.type)}完成。`,
      })
    }
    if (wasRunning && row.status === 'failed') {
      candidates.push({
        type: 'failed',
        kind: 'error',
        message: `${taskNoticeSubject(row)} ${taskKindText(row.type)}失败，点击查看原因。`,
      })
    }
    if (wasRunning && row.status === 'unknown') {
      candidates.push({
        type: 'unknown',
        kind: 'warning',
        message: `${taskNoticeSubject(row)} 任务状态未知，点击查看详情。`,
      })
    }
    if (downloadBecameFailed) {
      candidates.push({
        type: 'download_failed',
        kind: 'warning',
        message: `${taskNoticeSubject(row)} 结果下载失败，点击查看。`,
      })
    }

    for (const c of candidates) {
      const key = `${rowKey}:${c.type}`
      if (seen.has(key)) continue
      seen.add(key)
      notices.push({ key, type: c.type, kind: c.kind, row, message: c.message })
    }
  }

  return { notices, next }
}
