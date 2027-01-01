/**
 * UI-15 视频预览（素材预览 / 结果回看）。
 *
 * 只负责渲染原生 video 控件：播放 / 暂停 / 进度 / 音量 / 全屏由浏览器控件提供，
 * 不做剪辑。视频地址由页面提供（主进程 data URL / 本地协议）。
 */

import { useTranslation } from 'react-i18next'
import './ui.css'

export interface VideoPreviewProps {
  src: string | null
  poster?: string
  autoPlay?: boolean
  controls?: boolean
  loop?: boolean
  muted?: boolean
  /** 元数据加载完成回传时长（秒） */
  onDuration?: (durationSec: number) => void
  onError?: () => void
  loadingText?: string
  className?: string
}

export default function VideoPreview({
  src,
  poster,
  autoPlay = false,
  controls = true,
  loop = false,
  muted = false,
  onDuration,
  onError,
  loadingText,
  className,
}: VideoPreviewProps): React.JSX.Element {
  const { t } = useTranslation()
  if (!src) {
    return <span className={['ui-preview-loading', className].filter(Boolean).join(' ')}>{loadingText ?? t('ui.videoPreview.loading')}</span>
  }
  return (
    <video
      className={['ui-video-preview', className].filter(Boolean).join(' ')}
      src={src}
      poster={poster}
      controls={controls}
      autoPlay={autoPlay}
      loop={loop}
      muted={muted}
      preload="metadata"
      onLoadedMetadata={(e) => {
        const d = e.currentTarget.duration
        if (Number.isFinite(d) && d > 0) onDuration?.(d)
      }}
      onError={onError}
    />
  )
}
