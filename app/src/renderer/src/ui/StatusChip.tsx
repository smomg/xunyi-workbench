/**
 * UI-15 StatusTag（本仓库命名 StatusChip）：统一状态视觉呈现（界面设计讨论16.txt:478-541）。
 *
 * 基础状态 8 种 + 颜色：成功=成功色、失败=危险色、警告=警告色、进行中=强调色，
 * 待处理/未知/已取消/已停用=中性灰。不允许只通过颜色表达状态 —— 始终带文字。
 * StatusChip 只负责视觉呈现；业务状态名称由页面传入，不合并状态字段。
 */

import { useTranslation } from 'react-i18next'
import './ui.css'

export type StatusValue =
  | 'pending'
  | 'running'
  | 'success'
  | 'failed'
  | 'warning'
  | 'unknown'
  | 'cancelled'
  | 'disabled'

export type StatusTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

export const STATUS_TONE: Record<StatusValue, StatusTone> = {
  pending: 'neutral',
  running: 'accent',
  success: 'success',
  failed: 'danger',
  warning: 'warning',
  unknown: 'neutral',
  cancelled: 'neutral',
  disabled: 'neutral',
}

export const STATUS_LABEL: Record<StatusValue, string> = {
  pending: '待处理',
  running: '进行中',
  success: '成功',
  failed: '失败',
  warning: '警告',
  unknown: '未知',
  cancelled: '已取消',
  disabled: '已停用',
}

const STATUS_LABEL_KEY: Record<StatusValue, string> = {
  pending: 'ui.status.pending',
  running: 'ui.status.running',
  success: 'ui.status.success',
  failed: 'ui.status.failed',
  warning: 'ui.status.warning',
  unknown: 'ui.status.unknown',
  cancelled: 'ui.status.cancelled',
  disabled: 'ui.status.disabled',
}

export interface StatusChipProps {
  status?: StatusValue
  /** 业务状态文字（如「已采用」「文件缺失」）；缺省用基础状态名 */
  label?: string
  /** 直接指定色调（业务状态无对应基础状态时） */
  tone?: StatusTone
  className?: string
  title?: string
}

export default function StatusChip({
  status = 'unknown',
  label,
  tone,
  className,
  title,
}: StatusChipProps): React.JSX.Element {
  const { t } = useTranslation()
  const resolvedTone = tone ?? STATUS_TONE[status]
  return (
    <span
      className={['ui-status', className].filter(Boolean).join(' ')}
      data-tone={resolvedTone}
      data-status={status}
      title={title}
    >
      <span className="ui-status-dot" aria-hidden="true" />
      {label ?? t(STATUS_LABEL_KEY[status])}
    </span>
  )
}
