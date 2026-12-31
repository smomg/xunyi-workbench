/**
 * UI-15 §14 Menu：下拉 / 上下文菜单容器 + 菜单项。
 *
 * 规则：点击触发项打开；点击外部关闭；Esc 关闭；危险项与普通项视觉区分；
 * 菜单项文字明确、必须有实际功能（无功能项不实现）。
 *
 * 纯展示：开合状态由调用方持有；锚点元素不在组件内（调用方用相对定位容器包住）。
 */

import { useEffect, type ReactNode } from 'react'
import './ui.css'

export interface MenuProps {
  open: boolean
  onClose: () => void
  children?: ReactNode
  /** 菜单相对锚点的对齐方向 */
  align?: 'left' | 'right'
  /** 标题区（如「项目切换」） */
  meta?: ReactNode
  ariaLabel?: string
  className?: string
  /** 点击这些选择器内的元素不关闭（通常是触发按钮） */
  ignoreSelector?: string
}

export interface MenuItemProps {
  children?: ReactNode
  onClick?: () => void
  disabled?: boolean
  /** 当前选中（单选菜单） */
  selected?: boolean
  role?: 'menuitem' | 'menuitemradio'
  danger?: boolean
  icon?: ReactNode
  title?: string
}

export function MenuItem({
  children,
  onClick,
  disabled = false,
  selected = false,
  role = 'menuitem',
  danger = false,
  icon,
  title,
}: MenuItemProps): React.JSX.Element {
  return (
    <button
      type="button"
      className="ui-menu-item"
      role={role}
      aria-checked={role === 'menuitemradio' ? selected : undefined}
      data-selected={selected ? 'true' : undefined}
      data-danger={danger ? 'true' : undefined}
      disabled={disabled}
      title={title}
      onClick={onClick}
    >
      {icon !== undefined && <span className="ui-menu-icon">{icon}</span>}
      <span className="ui-menu-label">{children}</span>
      {selected && <span className="ui-menu-check" aria-hidden="true">✓</span>}
    </button>
  )
}

export default function Menu({
  open,
  onClose,
  children,
  align = 'left',
  meta,
  ariaLabel,
  className,
  ignoreSelector,
}: MenuProps): React.JSX.Element | null {
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      const target = e.target as HTMLElement | null
      if (ignoreSelector && target?.closest(ignoreSelector)) return
      if (target?.closest('.ui-menu')) return
      onClose()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, onClose, ignoreSelector])

  if (!open) return null
  return (
    <div
      className={['ui-menu', className].filter(Boolean).join(' ')}
      data-align={align}
      role="menu"
      aria-label={ariaLabel}
    >
      {meta !== undefined && <div className="ui-menu-meta">{meta}</div>}
      {children}
    </div>
  )
}
