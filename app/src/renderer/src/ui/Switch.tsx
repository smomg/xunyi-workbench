/**
 * UI-15 §8 Switch：即时生效的布尔设置（通知 / 启动行为 / 关闭行为 / 主题相关）。
 *
 * 规则：点击立即回调；保存失败由页面恢复旧值（组件本身不缓存业务状态）；
 * 开关不用于提交一次性任务。
 */

import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import './ui.css'

export interface SwitchProps {
  checked: boolean
  onChange?: (checked: boolean) => void
  label?: string
  /** 开关旁的简短说明（重要设置必须说明） */
  description?: string
  disabled?: boolean
  id?: string
  className?: string
  ariaLabel?: string
}

export default function Switch({
  checked,
  onChange,
  label,
  description,
  disabled = false,
  id,
  className,
  ariaLabel,
}: SwitchProps): React.JSX.Element {
  const { t } = useTranslation()
  const autoId = useId()
  const inputId = id ?? autoId
  return (
    <span className={['ui-switch-row', className].filter(Boolean).join(' ')}>
      <input
        id={inputId}
        className="ui-switch-input"
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel ?? (label ? undefined : t('ui.switch.aria'))}
        aria-checked={checked}
        onChange={(e) => onChange?.(e.target.checked)}
      />
      <label className="ui-switch-track" htmlFor={inputId} aria-hidden="true">
        <span className="ui-switch-thumb" />
      </label>
      {label !== undefined && <label className="ui-switch-label" htmlFor={inputId}>{label}</label>}
      {description !== undefined && <span className="ui-switch-desc">{description}</span>}
    </span>
  )
}
