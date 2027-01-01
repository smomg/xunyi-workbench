/**
 * UI-15 §17.3 Progress：进度来自真实执行状态。
 *
 * value 必填为 0–100；无法获取精确进度时由调用方传 indeterminate，
 * 显示「不确定进度」动画，**不伪造百分比**（UI-15 §17.3）。
 */

import { useTranslation } from 'react-i18next'
import './ui.css'

export interface ProgressProps {
  /** 0–100；indeterminate 时忽略 */
  value?: number
  label?: string
  /** 显示百分比数字（仅确定进度） */
  showValue?: boolean
  indeterminate?: boolean
  size?: 'sm' | 'md'
  className?: string
}

export default function Progress({
  value = 0,
  label,
  showValue = true,
  indeterminate = false,
  size = 'md',
  className,
}: ProgressProps): React.JSX.Element {
  const { t } = useTranslation()
  const clamped = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0))
  return (
    <div className={['ui-progress', className].filter(Boolean).join(' ')} data-size={size}>
      {(label !== undefined || (showValue && !indeterminate)) && (
        <div className="ui-progress-head">
          {label !== undefined && <span className="ui-progress-label">{label}</span>}
          {showValue && !indeterminate && <span className="ui-progress-value">{Math.round(clamped)}%</span>}
        </div>
      )}
      <div
        className="ui-progress-track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={indeterminate ? undefined : Math.round(clamped)}
        aria-label={label ?? t('ui.progress.label')}
        data-indeterminate={indeterminate ? 'true' : undefined}
      >
        <span
          className="ui-progress-bar"
          style={indeterminate ? undefined : { width: `${clamped}%` }}
        />
      </div>
    </div>
  )
}
