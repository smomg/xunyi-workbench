/**
 * UI-15 Drawer：项目 / 任务 / 素材 / 资产详情（界面设计讨论16.txt:725-750）。
 *
 * 宽度：普通 360 / 复杂 480 / 最大 640；从右侧展开、主页面保持可见、内容独立滚动、
 * 支持关闭（Esc / 关闭按钮）、有未保存修改时由调用方决定是否提示。
 * 不适合承载复杂多步骤流程。
 */

import { useEffect, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import './ui.css'

export type DrawerSize = 'normal' | 'complex' | 'max'

export interface DrawerProps {
  open?: boolean
  title: ReactNode
  children?: ReactNode
  footer?: ReactNode
  size?: DrawerSize
  /** 明确宽度（px）；用于素材库 / 任务中心等需要用户拖拽并持久化的抽屉 */
  width?: number
  onClose: () => void
  ariaLabel?: string
}

export default function Drawer({
  open = true,
  title,
  children,
  footer,
  size = 'normal',
  width,
  onClose,
  ariaLabel,
}: DrawerProps): React.JSX.Element | null {
  const { t } = useTranslation()
  const ref = useRef<HTMLElement>(null)

  useEffect(() => {
    if (!open) return
    ref.current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  return (
    <div
      className="ui-drawer-mask"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <aside
        className="ui-drawer"
        data-size={size}
        style={width ? { width, maxWidth: 'calc(100vw - 24px)' } : undefined}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel ?? (typeof title === 'string' ? title : undefined)}
        tabIndex={-1}
        ref={ref}
      >
        <header className="ui-drawer-header">
          <h2 className="ui-drawer-title">{title}</h2>
          <button type="button" className="ui-dialog-close" aria-label={t('common.close')} onClick={onClose}>
            ×
          </button>
        </header>
        <div className="ui-drawer-body">{children}</div>
        {footer !== undefined && <footer className="ui-drawer-footer">{footer}</footer>}
      </aside>
    </div>
  )
}
