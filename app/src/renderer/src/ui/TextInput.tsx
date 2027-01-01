/**
 * UI-15 Input：单行文本、占位文字、清空按钮、错误 / 禁用 / 聚焦（界面设计讨论16.txt:314-329）。
 * 高 36 px、左右内边距 10 px；错误通过 aria-invalid 表达（颜色 + 边框，不只靠颜色）。
 */

import type { InputHTMLAttributes } from 'react'
import { useTranslation } from 'react-i18next'
import './ui.css'

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  /** 校验失败：边框危险色 + aria-invalid */
  invalid?: boolean
  /** 清空按钮（受控值非空时显示） */
  clearable?: boolean
  onClear?: () => void
}

export default function TextInput({
  invalid = false,
  clearable = false,
  onClear,
  className,
  value,
  ...rest
}: TextInputProps): React.JSX.Element {
  const { t } = useTranslation()
  const hasValue = value !== undefined && value !== null && String(value).length > 0
  const input = (
    <input
      {...rest}
      value={value}
      className={['ui-text-input', className].filter(Boolean).join(' ')}
      aria-invalid={invalid || undefined}
    />
  )
  if (!clearable || !onClear) return input
  return (
    <span className="ui-input-wrap">
      {input}
      {hasValue && (
        <button
          type="button"
          className="ui-input-clear"
          aria-label={t('ui.input.clear')}
          tabIndex={-1}
          onClick={onClear}
        >
          ×
        </button>
      )}
    </span>
  )
}
