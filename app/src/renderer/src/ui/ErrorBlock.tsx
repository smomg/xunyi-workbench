/**
 * UI-15 ErrorBlock（文档称 ErrorState）：数据加载失败、操作失败、系统异常
 * （界面设计讨论16.txt:968-1007）。
 *
 * 统一结构：错误标题、用户可理解说明、必要时错误编号、可执行的下一步操作。
 * U15-07：按错误分类（输入 / 文件系统 / 数据库 / 网络 / 服务商 / 权限 / 未知）
 * 给出默认标题与分类标签；调用方不传 kind 时保持原行为。
 * 技术细节写日志，不暴露堆栈。
 */

import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import './ui.css'

export type ErrorKind =
  | 'input'
  | 'filesystem'
  | 'database'
  | 'network'
  | 'provider'
  | 'permission'
  | 'unknown'

const KIND_LABEL_KEY: Record<ErrorKind, string> = {
  input: 'ui.error.kinds.input',
  filesystem: 'ui.error.kinds.filesystem',
  database: 'ui.error.kinds.database',
  network: 'ui.error.kinds.network',
  provider: 'ui.error.kinds.provider',
  permission: 'ui.error.kinds.permission',
  unknown: 'ui.error.kinds.unknown',
}

const KIND_TITLE_KEY: Record<ErrorKind, string> = {
  input: 'ui.error.titles.input',
  filesystem: 'ui.error.titles.filesystem',
  database: 'ui.error.titles.database',
  network: 'ui.error.titles.network',
  provider: 'ui.error.titles.provider',
  permission: 'ui.error.titles.permission',
  unknown: 'ui.error.titles.unknown',
}

export interface ErrorBlockProps {
  title?: string
  description: string
  /** 错误编号/代码（可选） */
  code?: string
  /** U15-07：错误分类；不传按通用「加载失败」 */
  kind?: ErrorKind
  action?: ReactNode
  className?: string
}

export default function ErrorBlock({
  title,
  description,
  code,
  kind,
  action,
  className,
}: ErrorBlockProps): React.JSX.Element {
  const { t } = useTranslation()
  const resolvedTitle = title ?? (kind ? t(KIND_TITLE_KEY[kind]) : t('ui.error.defaultTitle'))
  return (
    <div
      className={['ui-error', className].filter(Boolean).join(' ')}
      role="alert"
      data-kind={kind}
    >
      <div className="ui-error-title">{resolvedTitle}</div>
      {kind && <div className="ui-error-kind">{t(KIND_LABEL_KEY[kind])}</div>}
      <div className="ui-error-desc">{description}</div>
      {code !== undefined && <div className="ui-error-code">{code}</div>}
      {action !== undefined && <div className="ui-error-actions">{action}</div>}
    </div>
  )
}
