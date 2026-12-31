/**
 * UI-15 Checkbox：独立开关式选择；4 种状态（未选中 / 已选中 / 禁用 / 半选中）
 * （界面设计讨论16.txt:440-451）。半选中仅用于树形批量选择；父级半选不得误认全部选中。
 */

import { useEffect, useRef, type ChangeEvent, type ReactNode } from 'react'
import './ui.css'

export interface CheckboxProps {
  checked: boolean
  onChange?: (checked: boolean) => void
  label?: ReactNode
  disabled?: boolean
  /** 半选中（仅树形批量选择需要） */
  indeterminate?: boolean
  id?: string
  name?: string
  className?: string
}

export default function Checkbox({
  checked,
  onChange,
  label,
  disabled = false,
  indeterminate = false,
  id,
  name,
  className,
}: CheckboxProps): React.JSX.Element {
  const ref = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate && !checked
  }, [indeterminate, checked])

  function handleChange(e: ChangeEvent<HTMLInputElement>): void {
    onChange?.(e.target.checked)
  }

  return (
    <label className={['ui-check', className].filter(Boolean).join(' ')}>
      <input
        ref={ref}
        id={id}
        name={name}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-checked={indeterminate && !checked ? 'mixed' : checked}
        onChange={handleChange}
      />
      {label !== undefined && <span className="ui-check-label">{label}</span>}
    </label>
  )
}
