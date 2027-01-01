/**
 * UI-11 §12 素材预览窗口。
 *
 * 图片：居中适配 / 放大 / 缩小 / 适应窗口 / 查看原图（按需读原图）/ 原始尺寸与文件名。
 * 视频：播放 / 暂停 / 进度 / 音量 / 全屏（原生 controls）。
 * 音频：播放 / 暂停 / 进度 / 音量（原生 controls），不做编辑。
 * 不支持预览：显示「当前文件暂不支持在线预览。」并给「打开文件位置 / 导出文件」。
 *
 * 预览失败不等于文件损坏（§12.5）—— 文案只说"暂不支持在线预览"。
 */

  import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { MediaLibraryType } from '@shared/ipc-contract'
import { Dialog, ImagePreview, VideoPreview } from './ui'
import { useImageOriginal } from './hooks/useImageOriginal'
import { Icon } from './icons'
import i18n from './i18n'

interface Props {
  projectPath: string
  relPath: string
  mediaType: MediaLibraryType
  displayName: string
  fileName: string
  /** 图片 / 视频像素尺寸（读不到为 null） */
  width: number | null
  height: number | null
  durationSec: number | null
  /** 文件在磁盘上是否存在 */
  exists: boolean
  /** 文件缺失 / 类型不支持预览时的提示（可空） */
  missingHint?: string
  busy?: boolean
  onClose: () => void
  onOpenLocation: () => void
  onExport: () => void
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function durationText(sec: number | null): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return i18n.t('mediaLibrary.values.unknown')
  const total = Math.round(sec)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

export default function MediaPreviewDialog({
  projectPath,
  relPath,
  mediaType,
  displayName,
  fileName,
  width,
  height,
  durationSec,
  exists,
  missingHint,
  busy = false,
  onClose,
  onOpenLocation,
  onExport,
}: Props): React.JSX.Element {
  const { t } = useTranslation()
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [videoUrl, setVideoUrl] = useState<string | null>(null)
  const [audioUrl, setAudioUrl] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
    const [zoom, setZoom] = useState<'fit' | number>('fit')
    const stageRef = useRef<HTMLDivElement>(null)
    const panRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null)
  const [mediaDuration, setMediaDuration] = useState<number | null>(durationSec)

  const kind = useMemo<'image' | 'video' | 'audio' | 'unsupported'>(() => {
    if (mediaType === 'image') return 'image'
    if (mediaType === 'video') return 'video'
    if (mediaType === 'audio') return 'audio'
    return 'unsupported'
  }, [mediaType])
  /** 原图按需加载：只在用户点「查看原图」时才读；列表 / 初次预览仍走 media.thumb */
  const original = useImageOriginal(
    kind === 'image' ? projectPath : '',
    kind === 'image' ? relPath : '',
  )

  useEffect(() => {
    setImageUrl(null)
    setVideoUrl(null)
    setAudioUrl(null)
    setLoadError(null)
    setZoom('fit')
    setNatural(null)
    if (!exists || kind === 'unsupported') return
    let alive = true
    void (async () => {
      try {
        if (kind === 'image') {
          const r = await window.api.query('media.thumb', { root: projectPath, relPath, width: 1920 })
          if (alive) setImageUrl(r.dataUrl)
        } else if (kind === 'video') {
          const r = await window.api.query('media.video', { root: projectPath, relPath })
          if (alive) setVideoUrl(r.dataUrl)
        } else if (kind === 'audio') {
          const r = await window.api.query('media.audio', { root: projectPath, relPath })
          if (alive) setAudioUrl(r.dataUrl)
        }
      } catch (e) {
        if (alive) setLoadError(errText(e))
      }
    })()
    return () => { alive = false }
  }, [exists, kind, projectPath, relPath])

  const shownWidth = width ?? natural?.width ?? null
  const shownHeight = height ?? natural?.height ?? null
  const sizeText = shownWidth && shownHeight ? `${shownWidth} × ${shownHeight}` : t('mediaLibrary.values.unknown')

  const fallbackText = !exists
    ? (missingHint || t('mediaLibrary.preview.missing'))
    : loadError
      ? t('mediaLibrary.preview.loadFailed')
      : kind === 'unsupported'
        ? t('mediaLibrary.preview.unsupported')
        : ''
  /** 原图已读到时，即使缩略图失败也展示原图，不再显示兜底文案 */
  const fallbackVisible = fallbackText !== '' && !(kind === 'image' && original.src !== null)

  const stage = fallbackVisible === false && (
    kind === 'image' ? (
      <ImagePreview
        className="ml-preview-image"
        src={original.src ?? imageUrl}
        alt={displayName}
        zoom={zoom}
        loadingText={t('mediaLibrary.preview.loadingImage')}
        onNaturalSize={setNatural}
      />
    ) : kind === 'video' ? (
      <VideoPreview
        className="ml-preview-video"
        src={videoUrl}
        controls
        autoPlay
        loadingText={t('mediaLibrary.preview.loadingVideo')}
        onDuration={setMediaDuration}
      />
    ) : kind === 'audio' ? (
      audioUrl
        ? (
          <div className="ml-preview-audio">
            <Icon name="audio" size={48} />
            <div className="ml-preview-audio-name">{displayName}</div>
            <audio
              src={audioUrl}
              controls
              autoPlay
              preload="metadata"
              onLoadedMetadata={(e) => {
                const d = e.currentTarget.duration
                if (Number.isFinite(d) && d > 0) setMediaDuration(d)
              }}
            />
          </div>
        )
        : <span className="ml-preview-loading">{t('mediaLibrary.preview.loadingAudio')}</span>
    ) : null
  )

  return (
    <Dialog
      title={(
        <span className="ml-preview-title">
          <span>{t('mediaLibrary.preview.title')}</span>
          <span className="ml-preview-sub">{displayName || fileName}</span>
        </span>
      )}
      ariaLabel={t('mediaLibrary.preview.aria')}
      maskClosable
      onClose={onClose}
      style={{ width: 900, height: 700, maxWidth: 'calc(100vw - 32px)', maxHeight: 'calc(100vh - 32px)' }}
      bodyStyle={{ display: 'flex', flexDirection: 'column', padding: 0, overflow: 'hidden', minHeight: 0 }}
      footerStyle={{ padding: 0 }}
      footer={(
        <div className="ml-preview-foot">
          <div className="ml-preview-tools">
            {kind === 'image' && fallbackVisible === false && (
              <>
                <button className="ml-btn" onClick={() => setZoom('fit')}>{t('mediaLibrary.preview.fit')}</button>
                <button
                  className="ml-btn"
                  disabled={original.loading}
                  title={t('mediaLibrary.preview.originalTitle')}
                  onClick={() => {
                    original.load()
                    setZoom(1)
                  }}
                >
                  {original.loading
                    ? t('mediaLibrary.preview.loadingOriginal')
                    : original.error
                      ? t('mediaLibrary.preview.retryOriginal')
                      : original.src
                        ? t('mediaLibrary.preview.originalLoaded')
                        : t('mediaLibrary.preview.viewOriginal')}
                </button>
                <button className="ml-btn" onClick={() => setZoom((z) => (z === 'fit' ? 1.25 : Math.min(4, z * 1.25)))}>{t('mediaLibrary.preview.zoomIn')}</button>
                <button className="ml-btn" onClick={() => setZoom((z) => (z === 'fit' ? 0.8 : Math.max(0.2, z / 1.25)))}>{t('mediaLibrary.preview.zoomOut')}</button>
                <span className="ml-preview-zoom">{zoom === 'fit' ? t('mediaLibrary.preview.fit') : `${Math.round(zoom * 100)}%`}</span>
              </>
            )}
          </div>
          <div className="ml-preview-meta">
            <span>{sizeText}</span>
            {(kind === 'video' || kind === 'audio') && <span>{t('mediaLibrary.preview.duration', { duration: durationText(mediaDuration) })}</span>}
            <span className="ml-ellipsis" title={fileName}>{fileName}</span>
          </div>
          <div className="ml-preview-actions">
            <button className="ml-btn" disabled={busy} onClick={onOpenLocation}>
              <Icon name="folder" size={14} />{t('mediaLibrary.common.openLocation')}
            </button>
            <button className="ml-btn" disabled={busy || !exists} onClick={onExport}>
              <Icon name="delivery" size={14} />{t('mediaLibrary.common.exportFile')}
            </button>
          </div>
        </div>
      )}
    >
      <div
        className={`ml-preview-stage${zoom !== 'fit' ? ' zoomed' : ''}`}
        ref={stageRef}
        onWheel={(e) => {
          if (kind !== 'image') return
          e.preventDefault()
          const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1
          setZoom((z) => Math.max(0.2, Math.min(4, (z === 'fit' ? 1 : z) * factor)))
        }}
        onPointerDown={(e) => {
          if (kind !== 'image' || zoom === 'fit' || e.button !== 0) return
          const stage = stageRef.current
          if (!stage) return
          panRef.current = {
            x: e.clientX,
            y: e.clientY,
            left: stage.scrollLeft,
            top: stage.scrollTop,
          }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          const pan = panRef.current
          const stage = stageRef.current
          if (!pan || !stage) return
          stage.scrollLeft = pan.left - (e.clientX - pan.x)
          stage.scrollTop = pan.top - (e.clientY - pan.y)
        }}
        onPointerUp={() => { panRef.current = null }}
        onPointerCancel={() => { panRef.current = null }}
      >
        {fallbackVisible
          ? (
            <div className="ml-preview-fallback">
              <div className="ml-preview-fallback-title">{fallbackText}</div>
              {loadError && exists && <div className="ml-preview-fallback-note">{t('mediaLibrary.preview.error', { error: loadError })}</div>}
              {!exists && <div className="ml-preview-fallback-note">{t('mediaLibrary.preview.relinkHint')}</div>}
              <div className="ml-preview-fallback-actions">
                <button className="ml-btn" disabled={busy} onClick={onOpenLocation}>{t('mediaLibrary.common.openLocation')}</button>
                <button className="ml-btn" disabled={busy || !exists} onClick={onExport}>{t('mediaLibrary.common.exportFile')}</button>
                {kind === 'image' && exists && (
                  <button
                    className="ml-btn"
                    disabled={original.loading}
                    title={t('mediaLibrary.preview.originalFallbackTitle')}
                    onClick={() => {
                      original.load()
                      setZoom('fit')
                    }}
                  >
                    {original.loading ? t('mediaLibrary.preview.loadingOriginal') : t('mediaLibrary.preview.viewOriginal')}
                  </button>
                )}
              </div>
            </div>
          )
          : stage}
        {original.error && (
          <div className="ml-preview-original-error" role="alert">
            {t('mediaLibrary.preview.originalLoadFailed', { error: original.error })}
          </div>
        )}
      </div>
    </Dialog>
  )
}
