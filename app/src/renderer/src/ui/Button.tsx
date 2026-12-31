/**
 * UI-15 Button（Primary / Secondary / Text(ghost) / Danger）。
 *
 * 尺寸：默认高 36、小型 28、大型 40；最小宽 72（主要操作 88）。
 * 状态：Default / Hover / Pressed / Focus / Disabled / Loading。
 * Loading 显示图标、禁止重复点击、保留尺寸（界面设计讨论16.txt:195-300）。
 *
 * 纯展示组件：不含业务逻辑，不访问 db / fs / 外部 API（讨论20 R-022）。
 */

import type { ButtonHTMLAttributes, ReactNode } from 'react'
import './ui.css'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
export type ButtonSize = 'sm' | 'md' | 'lg'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  /** 执行中：显示 spinner、禁用点击、尺寸不变 */
  loading?: boolean
  children?: ReactNode
}

export default function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  disabled,
  className,
  children,
  type = 'button',
  ...rest
}: ButtonProps): React.JSX.Element {
  return (
    <button
      {...rest}
      type={type}
      className={['ui-btn', className].filter(Boolean).join(' ')}
      data-variant={variant}
      data-size={size}
      data-loading={loading ? 'true' : undefined}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {loading && <span className="ui-spinner" aria-hidden="true" />}
      {children}
    </button>
  )
}
