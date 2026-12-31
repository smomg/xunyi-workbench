/**
 * UI-15 Textarea：多行、自动换行、垂直滚动、字数统计（需要时）、错误 / 禁用
 * （界面设计讨论16.txt:331-351）。默认高 120 px。
 */

import type { TextareaHTMLAttributes } from 'react'
import './ui.css'

export interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean
  /** 显示「已输入 / 上限」；上限未给出时不显示上限 */
  showCount?: boolean
  maxLength?: number
}

export default function TextArea({
  invalid = false,
  showCount = false,
  maxLength,
  className,
  value,
  ...rest
}: TextAreaProps): React.JSX.Element {
  const length = value === undefined || value === null ? 0 : String(value).length
  return (
    <span className="ui-textarea-wrap">
      <textarea
        {...rest}
        value={value}
        maxLength={maxLength}
        className={['ui-textarea', className].filter(Boolean).join(' ')}
        aria-invalid={invalid || undefined}
      />
      {showCount && (
        <span className="ui-textarea-count" aria-hidden="true">
          {length}{maxLength ? ` / ${maxLength}` : ''}
        </span>
      )}
    </span>
  )
}
