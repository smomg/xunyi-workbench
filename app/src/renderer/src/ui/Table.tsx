/**
 * UI-15 §11 Table：通用表格（项目 / 任务 / 资料 / 备份 / 日志）。
 *
 * 尺寸：表头 40、普通行 52、紧凑行 40、单元格左右 12（令牌在 tokens.css）。
 * 行为按页面需要启用：排序 / 行选中 / 单行操作通过列 render 提供，组件不写业务。
 * 大数据量：传 `pageSize` 时组件只渲染当前页并提供分页（U15-06），否则由页面自行控制。
 *
 * 长内容：单元格默认单行截断，`title` 由调用方给（或用列 titleOf）。
 */

import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import './ui.css'

export interface TableColumn<T> {
  key: string
  header: ReactNode
  width?: number | string
  align?: 'left' | 'center' | 'right'
  /** 单元格内容；调用方负责标题 / 按钮 / 标签 */
  render: (row: T, index: number) => ReactNode
  /** 长文本悬停显示完整内容 */
  titleOf?: (row: T, index: number) => string | undefined
  className?: string
}

export interface TableProps<T> {
  columns: TableColumn<T>[]
  rows: T[]
  rowKey: (row: T, index: number) => string
  loading?: boolean
  /** 空状态节点（不传时显示默认文案） */
  empty?: ReactNode
  /** 加载失败节点；与空状态严格区分 */
  error?: ReactNode
  compact?: boolean
  className?: string
  onRowClick?: (row: T, index: number) => void
  /** 行附加样式（例如选中行） */
  rowClassName?: (row: T, index: number) => string | undefined
  ariaLabel?: string
  /** U15-06：每页行数；不传 = 全部渲染（页面自己分页 / 虚拟滚动） */
  pageSize?: number
}

export default function Table<T>({
  columns,
  rows,
  rowKey,
  loading = false,
  empty,
  error,
  compact = false,
  className,
  onRowClick,
  rowClassName,
  ariaLabel,
  pageSize,
}: TableProps<T>): React.JSX.Element {
  const { t } = useTranslation()
  const [page, setPage] = useState(0)
  const pageCount = pageSize && pageSize > 0 ? Math.max(1, Math.ceil(rows.length / pageSize)) : 1
  const currentPage = Math.min(page, pageCount - 1)
  const visible = pageSize && pageSize > 0
    ? rows.slice(currentPage * pageSize, (currentPage + 1) * pageSize)
    : rows

  // 数据量或分页大小变化后回到第一页，避免停在已不存在的页
  useEffect(() => { setPage(0) }, [rows.length, pageSize])

  return (
    <div className={['ui-table-wrap', className].filter(Boolean).join(' ')}>
      <table className="ui-table" data-compact={compact ? 'true' : undefined} aria-label={ariaLabel}>
        <thead>
          <tr>
            {columns.map((col) => (
              <th
                key={col.key}
                style={{ width: col.width, textAlign: col.align }}
                className={col.className}
              >
                {col.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading ? (
            <tr className="ui-table-state-row">
              <td colSpan={columns.length}>{t('ui.table.loading')}</td>
            </tr>
          ) : error ? (
            <tr className="ui-table-state-row">
              <td colSpan={columns.length}>{error}</td>
            </tr>
          ) : rows.length === 0 ? (
            <tr className="ui-table-state-row">
              <td colSpan={columns.length}>{empty ?? t('ui.table.empty')}</td>
            </tr>
          ) : (
            visible.map((row, index) => {
              const globalIndex = pageSize && pageSize > 0 ? currentPage * pageSize + index : index
              return (
                <tr
                  key={rowKey(row, globalIndex)}
                  className={[onRowClick ? 'ui-table-row-clickable' : '', rowClassName?.(row, globalIndex) ?? '']
                    .filter(Boolean)
                    .join(' ') || undefined}
                  onClick={onRowClick ? () => onRowClick(row, globalIndex) : undefined}
                >
                  {columns.map((col) => (
                    <td
                      key={col.key}
                      style={{ textAlign: col.align }}
                      className={col.className}
                      title={col.titleOf?.(row, globalIndex)}
                    >
                      {col.render(row, globalIndex)}
                    </td>
                  ))}
                </tr>
              )
            })
          )}
        </tbody>
      </table>
      {pageCount > 1 && (
        <div className="ui-table-pager" role="navigation" aria-label={t('ui.table.paginationAria')}>
          <span className="ui-table-pager-hint">
            {t('ui.table.pageInfo', { page: currentPage + 1, pages: pageCount, total: rows.length })}
          </span>
          <button
            type="button"
            className="ui-btn"
            disabled={currentPage === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
          >
            {t('ui.table.previous')}
          </button>
          <button
            type="button"
            className="ui-btn"
            disabled={currentPage >= pageCount - 1}
            onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
          >
            {t('ui.table.next')}
          </button>
        </div>
      )}
    </div>
  )
}
