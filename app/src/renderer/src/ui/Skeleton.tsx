/**
 * UI-15 §17.2 Skeleton：加载占位，尽量匹配最终内容布局。
 *
 * 纯展示，不做延迟动画队列；`lines` 用于列表 / 详情正文占位。
 */

import { useTranslation } from 'react-i18next'
import './ui.css'

export interface SkeletonProps {
  /** 块宽；默认 100% */
  width?: number | string
  height?: number | string
  /** 行数 > 1 时渲染多行文本占位 */
  lines?: number
  rounded?: boolean
  className?: string
  ariaLabel?: string
}

export default function Skeleton({
  width = '100%',
  height = 14,
  lines = 1,
  rounded = false,
  className,
  ariaLabel,
}: SkeletonProps): React.JSX.Element {
  const { t } = useTranslation()
  const count = Math.max(1, Math.floor(lines))
  return (
    <span
      className={['ui-skeleton', className].filter(Boolean).join(' ')}
      data-rounded={rounded ? 'true' : undefined}
      role="status"
      aria-label={ariaLabel ?? t('ui.skeleton.loading')}
      aria-busy="true"
    >
      {Array.from({ length: count }).map((_, i) => (
        <span
          key={i}
          className="ui-skeleton-line"
          style={{ width: i === 0 ? width : '92%', height }}
        />
      ))}
    </span>
  )
}
