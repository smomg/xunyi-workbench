/**
 * UI-15 图片预览（素材预览 / 大图查看）。
 *
 * 只负责渲染：图片地址由页面提供（Renderer 不能读 fs，地址来自主进程 data URL）。
 * zoom='fit' 时按容器适配；数字为相对缩放比例。加载中 / 加载失败由调用方给文案。
 */

import { useTranslation } from 'react-i18next'
import './ui.css'

export interface ImagePreviewProps {
  src: string | null
  alt?: string
  /** fit = 适应容器；数字 = 相对比例（1 = 100%） */
  zoom?: 'fit' | number
  /** 加载完成回传原始像素尺寸 */
  onNaturalSize?: (size: { width: number; height: number }) => void
  onError?: () => void
  loadingText?: string
  className?: string
}

export default function ImagePreview({
  src,
  alt = '',
  zoom = 'fit',
  onNaturalSize,
  onError,
  loadingText,
  className,
}: ImagePreviewProps): React.JSX.Element {
  const { t } = useTranslation()
  if (!src) {
    return <span className={['ui-preview-loading', className].filter(Boolean).join(' ')}>{loadingText ?? t('ui.imagePreview.loading')}</span>
  }
  return (
    <img
      className={['ui-image-preview', className].filter(Boolean).join(' ')}
      src={src}
      alt={alt}
      style={zoom === 'fit'
        ? { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }
        : { width: `${zoom * 100}%`, maxWidth: 'none', height: 'auto' }}
      onLoad={(e) => onNaturalSize?.({
        width: e.currentTarget.naturalWidth,
        height: e.currentTarget.naturalHeight,
      })}
      onError={onError}
    />
  )
}
