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
import './ui.css'

export type ErrorKind =
  | 'input'
  | 'filesystem'
  | 'database'
  | 'network'
  | 'provider'
  | 'permission'
  | 'unknown'

const KIND_LABEL: Record<ErrorKind, string> = {
  input: '输入有误',
  filesystem: '文件系统',
  database: '数据库',
  network: '网络',
  provider: '服务商',
  permission: '权限',
  unknown: '未知错误',
}

const KIND_TITLE: Record<ErrorKind, string> = {
  input: '请检查填写内容',
  filesystem: '文件操作失败',
  database: '数据读写失败',
  network: '网络连接失败',
  provider: '服务商返回错误',
  permission: '没有访问权限',
  unknown: '操作失败',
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
  const resolvedTitle = title ?? (kind ? KIND_TITLE[kind] : '加载失败')
  return (
    <div
      className={['ui-error', className].filter(Boolean).join(' ')}
      role="alert"
      data-kind={kind}
    >
      <div className="ui-error-title">{resolvedTitle}</div>
      {kind && <div className="ui-error-kind">{KIND_LABEL[kind]}</div>}
      <div className="ui-error-desc">{description}</div>
      {code !== undefined && <div className="ui-error-code">{code}</div>}
      {action !== undefined && <div className="ui-error-actions">{action}</div>}
    </div>
  )
}
