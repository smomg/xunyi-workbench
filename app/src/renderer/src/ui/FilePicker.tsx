/**
 * UI-15 FilePicker：文件 / 目录路径选择控件。
 *
 * 通用组件不弹系统对话框（Renderer 不许碰 fs）：点击「浏览」只回调 onBrowse，
 * 由页面拿系统选择器结果后回写 value。value 为空时显示占位文字。
 */

import TextInput from './TextInput'
import Button from './Button'
import { useTranslation } from 'react-i18next'
import './ui.css'

export interface FilePickerProps {
  value: string
  onChange?: (value: string) => void
  /** 点「浏览」时的回调（页面调用系统选择器）；不传则不显示浏览按钮 */
  onBrowse?: () => void
  placeholder?: string
  disabled?: boolean
  /** 清空入口；不传则不显示 */
  onClear?: () => void
  label?: string
  id?: string
  className?: string
  browseLabel?: string
  ariaLabel?: string
}

export default function FilePicker({
  value,
  onChange,
  onBrowse,
  placeholder,
  disabled = false,
  onClear,
  label,
  id,
  className,
  browseLabel,
  ariaLabel,
}: FilePickerProps): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <div className={['ui-file-picker', className].filter(Boolean).join(' ')}>
      {label !== undefined && <label className="ui-form-label" htmlFor={id}>{label}</label>}
      <div className="ui-file-picker-row">
        <TextInput
          id={id}
          value={value}
          placeholder={placeholder ?? t('ui.filePicker.placeholder')}
          disabled={disabled}
          aria-label={ariaLabel ?? label}
          onChange={(e) => onChange?.(e.target.value)}
        />
        {onClear !== undefined && value !== '' && (
          <Button variant="ghost" size="sm" onClick={onClear} disabled={disabled}>{t('ui.filePicker.clear')}</Button>
        )}
        {onBrowse !== undefined && (
          <Button variant="secondary" size="sm" onClick={onBrowse} disabled={disabled}>{browseLabel ?? t('ui.filePicker.browse')}</Button>
        )}
      </div>
    </div>
  )
}
