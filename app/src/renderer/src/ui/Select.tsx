/**
 * UI-15 Select：当前选项明确标识、展开/收起（界面设计讨论16.txt:392-412）。
 * 高 36 px。
 *
 * U15-05 豁免：本组件使用原生 `<select>`（系统弹层）。原生弹层的最大高度、滚动、
 * 窗口边缘翻转由操作系统负责，无法用 CSS 强制 320 px；这是接受的实现差异，
 * `.ui-select-menu` 的 320 上限留给以后自绘下拉时使用。
 */

import type { SelectHTMLAttributes } from 'react'
import './ui.css'

export interface SelectOption {
  value: string
  label: string
  disabled?: boolean
}

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> {
  options: SelectOption[]
  /** 未选中时的占位项（value 为空字符串） */
  placeholder?: string
  invalid?: boolean
}

export default function Select({
  options,
  placeholder,
  invalid = false,
  className,
  value,
  ...rest
}: SelectProps): React.JSX.Element {
  return (
    <select
      {...rest}
      value={value}
      className={['ui-select', className].filter(Boolean).join(' ')}
      aria-invalid={invalid || undefined}
    >
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  )
}
