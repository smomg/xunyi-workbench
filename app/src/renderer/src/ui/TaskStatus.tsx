/**
 * UI-15 §9 / §25 TaskStatus：后台任务状态的统一呈现。
 *
 * 只负责视觉：业务状态名由任务服务定义，调用方传入 label 与 tone；
 * 组件不把不同业务状态合并成一个通用字段，也不自行推断状态。
 * 运行中可带真实进度（来自任务服务）；没有精确进度时不显示百分比。
 */

import type { ReactNode } from 'react'
import './ui.css'

export type TaskStatusTone =
  | 'neutral'
  | 'accent'
  | 'success'
  | 'warning'
  | 'danger'
  | 'cancelled'

export interface TaskStatusProps {
  /** 业务状态文案（任务服务定义：待提交 / 提交中 / 排队中 / 生成中 / 成功 / 失败 / 状态未知 / 已取消） */
  label: ReactNode
  tone?: TaskStatusTone
  /** 0–100；仅运行中且有真实进度时传 */
  progress?: number | null
  /** 进度无法精确时显示不确定进度动画（不伪造百分比） */
  indeterminate?: boolean
  /** 兼容页面已有状态样式（替换时视觉不变） */
  className?: string
  title?: string
}

export default function TaskStatus({
  label,
  tone = 'neutral',
  progress = null,
  indeterminate = false,
  className,
  title,
}: TaskStatusProps): React.JSX.Element {
  const hasProgress = progress !== null && Number.isFinite(progress)
  return (
    <span
      className={['ui-task-status', className].filter(Boolean).join(' ')}
      data-tone={tone}
      title={title}
    >
      <span className="ui-status-dot" aria-hidden="true" />
      <span className="ui-task-status-label">{label}</span>
      {(hasProgress || indeterminate) && (
        <span
          className="ui-task-status-progress"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={indeterminate ? undefined : Math.round(progress as number)}
          data-indeterminate={indeterminate && !hasProgress ? 'true' : undefined}
        >
          {!indeterminate && hasProgress && (
            <span className="ui-task-status-bar" style={{ width: `${Math.max(0, Math.min(100, progress as number))}%` }} />
          )}
        </span>
      )}
    </span>
  )
}
