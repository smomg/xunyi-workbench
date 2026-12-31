/**
 * UI-15 EmptyState：无数据或当前条件无结果（界面设计讨论16.txt:919-965）。
 * 统一结构 4 段：图标（简单图形或文字）、标题、说明、可选操作按钮。
 * 4 种场景：初始空 / 搜索无结果 / 筛选无结果 / 功能尚未配置。
 * 不得把系统错误伪装成空状态（错误用 ErrorBlock）。
 */

import type { ReactNode } from 'react'
import './ui.css'

export interface EmptyStateProps {
  title: string
  description?: ReactNode
  action?: ReactNode
  /** 图标用文字/符号即可，不引图片资源 */
  icon?: ReactNode
  className?: string
}

export default function EmptyState({
  title,
  description,
  action,
  icon = '○',
  className,
}: EmptyStateProps): React.JSX.Element {
  return (
    <div className={['ui-empty', className].filter(Boolean).join(' ')}>
      <span className="ui-empty-icon" aria-hidden="true">{icon}</span>
      <div className="ui-empty-title">{title}</div>
      {description !== undefined && <div className="ui-empty-desc">{description}</div>}
      {action !== undefined && <div className="ui-empty-action">{action}</div>}
    </div>
  )
}
