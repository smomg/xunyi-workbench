/**
 * UI-15 Dialog：短流程 / 确认 / 轻量表单（界面设计讨论16.txt:663-721）。
 *
 * 尺寸：确认 420×220、普通 480、复杂 640（标题区 56、底栏 60、按钮右对齐）。
 * 交互：Esc 只关闭最上层且允许关闭的弹窗；点遮罩关闭与否由业务风险决定；
 *       打开后焦点移入弹窗，关闭后焦点回到触发控件，Tab 在弹窗内循环
 *       （界面设计讨论2.txt:945-951、界面设计讨论16.txt:1283-1302）；
 *       正在执行不可中断的操作时不允许靠关弹窗假装取消。
 */

import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import './ui.css'

export type DialogSize = 'confirm' | 'normal' | 'complex'

export interface DialogProps {
  open?: boolean
  title: ReactNode
  children?: ReactNode
  footer?: ReactNode
  size?: DialogSize
  onClose: () => void
  /** 普通信息弹窗可为 true；危险/未保存表单保持 false */
  maskClosable?: boolean
  /** 正在执行不可中断的操作：不显示关闭入口、不响应 Esc / 遮罩 */
  busy?: boolean
  ariaLabel?: string
  /** 页面覆盖默认尺寸时用（UI-15 允许页面覆盖默认尺寸） */
  style?: CSSProperties
  /** 内容区样式（大型预览需要自己管理滚动/布局时用） */
  bodyStyle?: CSSProperties
  /** 底栏样式 */
  footerStyle?: CSSProperties
}

/** 当前打开的弹窗栈：Esc / Tab 只作用于最上层（A-05 / U15-03） */
const dialogStack: symbol[] = []

function focusableIn(box: HTMLElement): HTMLElement[] {
  return Array.from(
    box.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), ' +
      'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.offsetWidth > 0 || el.offsetHeight > 0)
}

export default function Dialog({
  open = true,
  title,
  children,
  footer,
  size = 'normal',
  onClose,
  maskClosable = false,
  busy = false,
  ariaLabel,
  style,
  bodyStyle,
  footerStyle,
}: DialogProps): React.JSX.Element | null {
  const { t } = useTranslation()
  const boxRef = useRef<HTMLDivElement>(null)
  const idRef = useRef<symbol>(Symbol('dialog'))
  const closeRef = useRef(onClose)
  const busyRef = useRef(busy)
  closeRef.current = onClose
  busyRef.current = busy

  useEffect(() => {
    if (!open) return
    const box = boxRef.current
    const id = idRef.current
    const previousFocus = document.activeElement as HTMLElement | null
    dialogStack.push(id)
    box?.focus()

    const onKey = (e: KeyboardEvent): void => {
      // 只有最上层弹窗处理键：下层弹窗保持打开，避免一次 Esc 全关
      if (dialogStack[dialogStack.length - 1] !== id) return
      if (e.key === 'Escape') {
        if (busyRef.current) return
        e.stopPropagation()
        closeRef.current()
        return
      }
      if (e.key !== 'Tab' || !box) return
      const list = focusableIn(box)
      if (list.length === 0) {
        e.preventDefault()
        box.focus()
        return
      }
      const first = list[0]
      const last = list[list.length - 1]
      const active = document.activeElement as HTMLElement | null
      if (e.shiftKey && (active === first || active === box || !active || !box.contains(active))) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && (active === last || active === box)) {
        e.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      const index = dialogStack.lastIndexOf(id)
      if (index >= 0) dialogStack.splice(index, 1)
      // A-05：关闭后焦点回到触发弹窗的控件；触发控件已卸载时不强抢焦点
      if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === 'function') {
        previousFocus.focus()
      }
    }
  }, [open])

  if (!open) return null

  return (
    <div
      className="ui-dialog-overlay"
      role="presentation"
      onMouseDown={(e) => {
        if (busy || !maskClosable) return
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="ui-dialog"
        data-size={size}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel ?? (typeof title === 'string' ? title : undefined)}
        tabIndex={-1}
        ref={boxRef}
        style={style}
      >
        <header className="ui-dialog-header">
          <h2 className="ui-dialog-title">{title}</h2>
          {!busy && (
            <button type="button" className="ui-dialog-close" aria-label={t('common.close')} onClick={onClose}>
              ×
            </button>
          )}
        </header>
        <div className="ui-dialog-body" style={bodyStyle}>{children}</div>
        {footer !== undefined && (
          <footer className="ui-dialog-footer" style={footerStyle}>{footer}</footer>
        )}
      </div>
    </div>
  )
}
