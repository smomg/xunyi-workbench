/**
 * 页面标题栏（UI-01 §9.2）：高 56 px、左右内边距 24、标题 20/600、副标题 12；
 * 每个页面最多一个视觉突出的主要操作。
 */

import type { ReactNode } from 'react'

export default function PageTitleBar({
  title,
  subtitle,
  actions,
}: {
  title: string
  subtitle?: string
  actions?: ReactNode
}): React.JSX.Element {
  return (
    <header className="page-title-bar">
      <div className="page-title-left">
        <h1 className="page-title" title={title}>{title}</h1>
        {subtitle ? <span className="page-subtitle" title={subtitle}>{subtitle}</span> : null}
      </div>
      {actions ? <div className="page-title-actions">{actions}</div> : null}
    </header>
  )
}
