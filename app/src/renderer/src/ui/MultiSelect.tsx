/**
 * UI-15 §7.2 MultiSelect：多选下拉。必须显示已选数量、已选项目和清除入口。
 *
 * 纯展示：选项与已选值由调用方提供；点击外部 / Esc 关闭菜单。
 */

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import './ui.css'

export interface MultiSelectOption {
  value: string
  label: string
  disabled?: boolean
}

export interface MultiSelectProps {
  options: MultiSelectOption[]
  value: string[]
  onChange?: (value: string[]) => void
  placeholder?: string
  disabled?: boolean
  id?: string
  className?: string
  ariaLabel?: string
  /** 已选标签最多显示几个，其余折叠为「+N」 */
  maxTags?: number
}

export default function MultiSelect({
  options,
  value,
  onChange,
  placeholder,
  disabled = false,
  id,
  className,
  ariaLabel,
  maxTags = 3,
}: MultiSelectProps): React.JSX.Element {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const selected = value.map((v) => options.find((o) => o.value === v)).filter(Boolean) as MultiSelectOption[]

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (rootRef.current?.contains(e.target as Node)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  function toggle(option: MultiSelectOption): void {
    if (option.disabled) return
    const next = value.includes(option.value)
      ? value.filter((v) => v !== option.value)
      : [...value, option.value]
    onChange?.(next)
  }

  const shown = selected.slice(0, maxTags)
  const rest = selected.length - shown.length

  return (
    <div ref={rootRef} className={['ui-multiselect', className].filter(Boolean).join(' ')}>
      <button
        id={id}
        type="button"
        className="ui-multiselect-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="ui-multiselect-values">
          {selected.length === 0 && <span className="ui-multiselect-placeholder">{placeholder ?? t('ui.multiSelect.placeholder')}</span>}
          {shown.map((o) => (
            <span key={o.value} className="ui-multiselect-tag">{o.label}</span>
          ))}
          {rest > 0 && <span className="ui-multiselect-tag">+{rest}</span>}
        </span>
        <span className="ui-multiselect-count">{t('ui.multiSelect.selectedCount', { count: selected.length })}</span>
        <span className="ui-multiselect-caret" aria-hidden="true">▾</span>
      </button>

      {open && (
        <div className="ui-multiselect-menu" role="listbox" aria-multiselectable="true" aria-label={ariaLabel}>
          <div className="ui-multiselect-menu-head">
            <span>{t('ui.multiSelect.menuHead')}</span>
            <button
              type="button"
              className="ui-multiselect-clear"
              onClick={() => onChange?.([])}
              disabled={selected.length === 0}
            >
              {t('ui.multiSelect.clear')}
            </button>
          </div>
          {options.length === 0 ? (
            <div className="ui-multiselect-empty">{t('ui.multiSelect.empty')}</div>
          ) : (
            options.map((option) => {
              const checked = value.includes(option.value)
              return (
                <label key={option.value} className={`ui-multiselect-option${option.disabled ? ' disabled' : ''}`}>
                  <input
                    type="checkbox"
                    role="option"
                    aria-selected={checked}
                    checked={checked}
                    disabled={option.disabled}
                    onChange={() => toggle(option)}
                  />
                  <span>{option.label}</span>
                </label>
              )
            })
          )}
        </div>
      )}
    </div>
  )
}
