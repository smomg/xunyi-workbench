/**
 * UI-15 FormField：label + 必填标记 + 错误文案（界面设计讨论16.txt:353-386）。
 * 校验错误必须显示在对应输入项附近，不得只用右上角通知。
 */

import type { ReactNode } from 'react'
import './ui.css'

export interface FormFieldProps {
  label: ReactNode
  required?: boolean
  /** 错误文案；设置后同时把 aria-invalid 语义交给子控件（子控件自行处理） */
  error?: string | null
  hint?: ReactNode
  htmlFor?: string
  children: ReactNode
  className?: string
}

export default function FormField({
  label,
  required = false,
  error,
  hint,
  htmlFor,
  children,
  className,
}: FormFieldProps): React.JSX.Element {
  return (
    <div className={['ui-form-field', className].filter(Boolean).join(' ')}>
      <label className="ui-form-label" htmlFor={htmlFor}>
        {label}
        {required && (
          <span className="ui-form-required" aria-hidden="true">
            *
          </span>
        )}
      </label>
      {children}
      {hint !== undefined && !error && <div className="ui-form-hint">{hint}</div>}
      {error && (
        <div className="ui-form-error" role="alert">
          {error}
        </div>
      )}
    </div>
  )
}
