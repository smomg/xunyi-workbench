/**
 * UI-15 §10 Card：普通信息卡片（设置卡片 / 统计 / 摘要 / 任务详情）。
 *
 * 默认圆角 8、边框 1、内边距 20（与设置页 `.st-card` 完全一致，替换不改变视觉）。
 * 可选标题区与底部操作区；SelectableCard / ClickableCard 通过 selected / onClick 表达。
 */

import type { CSSProperties, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import './ui.css'

export interface CardProps {
  title?: ReactNode
  subtitle?: ReactNode
  /** 标题右侧的轻量操作（如刷新按钮） */
  extra?: ReactNode
  children?: ReactNode
  footer?: ReactNode
  /** 可选中卡片：选中时边框强调色 + 选中标记，不只靠背景色 */
  selected?: boolean
  onClick?: () => void
  /** 点击后的行为说明（可点击卡片必须明确） */
  clickHint?: string
  className?: string
  style?: CSSProperties
  ariaLabel?: string
}

export default function Card({
  title,
  subtitle,
  extra,
  children,
  footer,
  selected,
  onClick,
  clickHint,
  className,
  style,
  ariaLabel,
}: CardProps): React.JSX.Element {
  const { t } = useTranslation()
  const clickable = typeof onClick === 'function'
  return (
    <section
      className={['ui-card', className].filter(Boolean).join(' ')}
      style={style}
      data-selected={selected ? 'true' : undefined}
      data-clickable={clickable ? 'true' : undefined}
      aria-label={ariaLabel}
      title={clickHint}
      onClick={clickable
        ? (e) => {
          // 卡片内部的独立操作（菜单 / 删除按钮等）不能触发卡片点击（UI-15 §10.3）
          const target = e.target as HTMLElement | null
          if (target?.closest('button, a, input, select, textarea')) return
          onClick?.()
        }
        : undefined}
      onKeyDown={clickable
        ? (e) => {
          if (e.target !== e.currentTarget) return
          if (e.key !== 'Enter' && e.key !== ' ') return
          e.preventDefault()
          onClick?.()
        }
        : undefined}
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
    >
      {(title !== undefined || extra !== undefined) && (
        <header className="ui-card-head">
          <div className="ui-card-heading">
            {title !== undefined && <h3 className="ui-card-title">{title}</h3>}
            {subtitle !== undefined && <span className="ui-card-sub">{subtitle}</span>}
          </div>
          {selected && <span className="ui-card-selected" aria-label={t('ui.card.selected')}>✓</span>}
          {extra !== undefined && <div className="ui-card-extra">{extra}</div>}
        </header>
      )}
      <div className="ui-card-body">{children}</div>
      {footer !== undefined && <footer className="ui-card-foot">{footer}</footer>}
    </section>
  )
}
