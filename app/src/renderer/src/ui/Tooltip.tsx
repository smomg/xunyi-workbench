/**
 * UI-15 Tooltip：解释图标按钮、缩写、辅助功能；悬停短暂延迟（500 ms）、
 * 内容简短、不遮挡操作目标、禁止隐藏关键业务信息（界面设计讨论16.txt:848-860）。
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import './ui.css'

export const TOOLTIP_DELAY_MS = 500

export interface TooltipProps {
  content: ReactNode
  children: ReactNode
  /** 延迟毫秒，默认 500 */
  delay?: number
  className?: string
}

export default function Tooltip({
  content,
  children,
  delay = TOOLTIP_DELAY_MS,
  className,
}: TooltipProps): React.JSX.Element {
  const [visible, setVisible] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const cancel = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
    }
  }, [])

  const show = useCallback(() => {
    cancel()
    timer.current = setTimeout(() => setVisible(true), delay)
  }, [cancel, delay])

  const hide = useCallback(() => {
    cancel()
    setVisible(false)
  }, [cancel])

  useEffect(() => cancel, [cancel])

  return (
    <span
      className={['ui-tooltip-wrap', className].filter(Boolean).join(' ')}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
    >
      {children}
      {visible && (
        <span className="ui-tooltip" role="tooltip">
          {content}
        </span>
      )}
    </span>
  )
}
