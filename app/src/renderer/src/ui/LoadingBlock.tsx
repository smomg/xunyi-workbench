/**
 * UI-15 LoadingBlock：小型按钮操作 / 局部数据加载 / 短时间异步请求
 * （界面设计讨论16.txt:866-872、:906-915）。
 * 长时间操作必须带操作名称/阶段——由调用方传入 message。
 */

import { useTranslation } from 'react-i18next'
import './ui.css'

export interface LoadingBlockProps {
  message?: string
  /** 默认占满宽度并居中留白 */
  block?: boolean
  className?: string
}

export default function LoadingBlock({
  message,
  block = false,
  className,
}: LoadingBlockProps): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <div
      className={['ui-loading', block ? 'ui-loading--block' : '', className].filter(Boolean).join(' ')}
      role="status"
      aria-live="polite"
    >
      <span className="ui-spinner" aria-hidden="true" />
      <span>{message ?? t('ui.loading.default')}</span>
    </div>
  )
}
