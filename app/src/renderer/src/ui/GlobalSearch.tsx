/**
 * UI-15 §21 GlobalSearch：全局搜索窗口（纯展示）。
 *
 * 打开方式由调用方控制（Ctrl+K）；输入防抖与真实数据查询在页面层完成。
 * 行为：分组展示结果、键盘上下选择、Enter 打开、Esc 关闭、无结果空态。
 * 不搜索剧本正文 / 完整提示词；不显示虚构结果。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  flattenSearchGroups,
  moveSearchHighlight,
  shouldRunSearch,
  type SearchGroup,
  type SearchHitLike,
} from './global-search-logic'
import './ui.css'

/** 组件只依赖结构字段；页面可以传带跳转信息的扩展对象 */
export interface GlobalSearchItemLike extends SearchHitLike {
  projectPath?: string
  projectName?: string
  fileBizId?: string
  jobBizId?: string
}

export interface GlobalSearchProps {
  open: boolean
  keyword: string
  groups: SearchGroup<GlobalSearchItemLike>[]
  loading?: boolean
  error?: string | null
  truncated?: boolean
  onKeywordChange: (keyword: string) => void
  onSelect: (item: GlobalSearchItemLike) => void
  onClose: () => void
  placeholder?: string
}

export default function GlobalSearch({
  open,
  keyword,
  groups,
  loading = false,
  error = null,
  truncated = false,
  onKeywordChange,
  onSelect,
  onClose,
  placeholder,
}: GlobalSearchProps): React.JSX.Element | null {
  const { t, i18n } = useTranslation()
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const flat = useMemo(() => flattenSearchGroups(groups), [groups])
  const [highlight, setHighlight] = useState(0)

  useEffect(() => {
    if (!open) return
    setHighlight(0)
    const t = window.setTimeout(() => inputRef.current?.focus(), 0)
    return () => window.clearTimeout(t)
  }, [open])

  useEffect(() => {
    if (flat.length === 0) {
      if (highlight !== -1) setHighlight(-1)
      return
    }
    if (highlight < 0) setHighlight(0)
    else if (highlight >= flat.length) setHighlight(flat.length - 1)
  }, [flat.length, highlight])

  useEffect(() => {
    if (!open || highlight < 0) return
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${highlight}"]`)
    node?.scrollIntoView({ block: 'nearest' })
  }, [highlight, open])

  if (!open) return null

  const typed = shouldRunSearch(keyword)
  const empty = typed && !loading && !error && flat.length === 0

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'Escape') {
      e.stopPropagation()
      onClose()
      return
    }
    if (flat.length === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setHighlight((i) => moveSearchHighlight(i, 1, flat.length))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setHighlight((i) => moveSearchHighlight(i, -1, flat.length))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const item = flat[highlight] ?? flat[0]
      if (item) onSelect(item)
    }
  }

  return (
    <div
      className="ui-search-overlay"
      role="presentation"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div className="ui-search" role="dialog" aria-modal="true" aria-label={t('shell.search.dialogAria')}>
        <div className="ui-search-head">
          <input
            ref={inputRef}
            className="ui-search-input"
            value={keyword}
            placeholder={placeholder ?? t('shell.search.placeholder')}
            aria-label={t('shell.search.inputAria')}
            role="combobox"
            aria-expanded={flat.length > 0}
            aria-controls="ui-search-results"
            aria-activedescendant={highlight >= 0 ? `ui-search-item-${highlight}` : undefined}
            onChange={(e) => onKeywordChange(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <button type="button" className="ui-search-close" aria-label={t('shell.search.closeAria')} onClick={onClose}>{t('shell.search.close')}</button>
        </div>

        <div className="ui-search-body" id="ui-search-results" role="listbox" ref={listRef}>
          {!typed && <div className="ui-search-hint">{t('shell.search.hint')}</div>}
          {typed && loading && <div className="ui-search-hint">{t('shell.search.searching')}</div>}
          {typed && error && <div className="ui-search-error" role="alert">{error}</div>}
          {empty && (
            <div className="ui-search-empty">
              <div className="ui-search-empty-title">{t('shell.search.emptyTitle')}</div>
              <div className="ui-search-empty-desc">{t('shell.search.emptyDesc')}</div>
            </div>
          )}
          {typed && !loading && !error && groups.map((group) => (
            <section key={group.type} className="ui-search-group">
              <div className="ui-search-group-label">
                {t('shell.search.groupCount', {
                  label: i18n.exists(`shell.search.group.${group.type}`) ? t(`shell.search.group.${group.type}`) : group.label,
                  count: group.items.length,
                })}
              </div>
              {group.items.map((item) => {
                const index = flat.indexOf(item)
                return (
                  <button
                    key={`${group.type}:${item.id}`}
                    id={`ui-search-item-${index}`}
                    type="button"
                    className="ui-search-item"
                    role="option"
                    aria-selected={index === highlight}
                    data-index={index}
                    data-active={index === highlight ? 'true' : undefined}
                    onMouseEnter={() => setHighlight(index)}
                    onClick={() => onSelect(item)}
                  >
                    <span className="ui-search-item-title">{item.title}</span>
                    {item.subtitle !== undefined && <span className="ui-search-item-sub">{item.subtitle}</span>}
                  </button>
                )
              })}
            </section>
          ))}
        </div>

        <div className="ui-search-foot">
            <span>{t('shell.search.shortcuts')}</span>
          {truncated && <span className="ui-search-truncated">{t('shell.search.truncated', { count: flat.length })}</span>}
        </div>
      </div>
    </div>
  )
}
