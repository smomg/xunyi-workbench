/**
 * UI-15 RadioGroup：少量互斥选项（2–5 个，超过用下拉）；状态未规定
 * （界面设计讨论16.txt:432-438）。
 */

import type { ReactNode } from 'react'
import './ui.css'

export interface RadioOption {
  value: string
  label: ReactNode
  disabled?: boolean
}

export interface RadioGroupProps {
  name: string
  value: string
  options: RadioOption[]
  onChange: (value: string) => void
  inline?: boolean
  disabled?: boolean
  ariaLabel?: string
  className?: string
}

export default function RadioGroup({
  name,
  value,
  options,
  onChange,
  inline = false,
  disabled = false,
  ariaLabel,
  className,
}: RadioGroupProps): React.JSX.Element {
  return (
    <div
      className={['ui-radio-group', inline ? 'ui-radio-group--inline' : '', className]
        .filter(Boolean)
        .join(' ')}
      role="radiogroup"
      aria-label={ariaLabel}
    >
      {options.map((o) => (
        <label key={o.value} className="ui-radio">
          <input
            type="radio"
            name={name}
            value={o.value}
            checked={value === o.value}
            disabled={disabled || o.disabled}
            onChange={() => onChange(o.value)}
          />
          <span className="ui-radio-label">{o.label}</span>
        </label>
      ))}
    </div>
  )
}
