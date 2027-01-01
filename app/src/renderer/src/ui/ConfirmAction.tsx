/**
 * UI-15 §20 ConfirmAction：重要操作前的确认。
 *
 * 普通确认：说明 + 取消 + 确认；危险确认必须展示操作对象、影响范围、是否可撤销。
 * 永久删除等高风险操作可要求输入指定名称确认（requireText）。
 * 不得把所有普通操作都做成繁琐的二次确认。
 *
 * 纯展示：确认 / 取消回调由页面实现，正在执行时禁止重复点击。
 */

import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import Button from './Button'
import Dialog from './Dialog'
import './ui.css'

export interface ConfirmActionProps {
  open: boolean
  title: ReactNode
  /** 用户可读的操作说明 */
  description?: ReactNode
  /** 操作对象 / 影响范围 / 是否可撤销（危险操作必填） */
  details?: ReactNode
  danger?: boolean
  confirmLabel?: string
  cancelLabel?: string
  busy?: boolean
  /** 高风险：要求输入这段文字才能确认 */
  requireText?: string
  onConfirm: () => void
  onCancel: () => void
  ariaLabel?: string
}

export default function ConfirmAction({
  open,
  title,
  description,
  details,
  danger = false,
  confirmLabel,
  cancelLabel,
  busy = false,
  requireText,
  onConfirm,
  onCancel,
  ariaLabel,
}: ConfirmActionProps): React.JSX.Element | null {
  const { t } = useTranslation()
  const [typed, setTyped] = useState('')

  useEffect(() => {
    if (!open) setTyped('')
  }, [open])

  if (!open) return null
  const needType = typeof requireText === 'string' && requireText.length > 0
  const canConfirm = !busy && (!needType || typed.trim() === requireText)

  return (
    <Dialog
      title={title}
      size="confirm"
      ariaLabel={ariaLabel ?? t('ui.confirm.aria')}
      busy={busy}
      onClose={onCancel}
      footer={(
        <>
          <Button variant="ghost" onClick={onCancel} disabled={busy}>{cancelLabel ?? t('common.cancel')}</Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            onClick={onConfirm}
            disabled={!canConfirm}
            loading={busy}
          >
            {busy ? t('ui.confirm.busy') : confirmLabel ?? t('ui.confirm.confirm')}
          </Button>
        </>
      )}
    >
      <div className="ui-confirm">
        {description !== undefined && <p className="ui-confirm-desc">{description}</p>}
        {details !== undefined && <div className="ui-confirm-details">{details}</div>}
        {danger && <p className="ui-confirm-risk">{t('ui.confirm.danger')}</p>}
        {needType && (
          <label className="ui-confirm-type">
            <span>{t('ui.confirm.typePrompt', { text: requireText })}</span>
            <input
              className="ui-text-input"
              value={typed}
              disabled={busy}
              onChange={(e) => setTyped(e.target.value)}
              aria-label={t('ui.confirm.typeAria')}
            />
          </label>
        )}
      </div>
    </Dialog>
  )
}
