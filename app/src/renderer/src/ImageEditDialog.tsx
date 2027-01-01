/**
 * UI-06「界面八：图片局部优化」弹窗（功能设计 8.5 / 界面设计 §10 / UI-15 复杂弹窗 640）。
 *
 * 结构：原图画布（框选 / 涂抹切换、清除）→ 修改要求 → 模型（只列 inpaint）→ 尺寸 →
 *      [取消] [生成新候选]；下方显示任务状态。
 *
 * 边界（R-026 / R-035）：
 *   - 原图始终保留；结果只新建候选，不覆盖原图、不改默认、不自动采用；
 *   - 失败**保留表单内容**并显示原因；
 *   - 没有支持 inpaint 的模型时按钮禁用并说明（R-017）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useUnsavedChanges } from './unsaved'
import type {
  AssetType,
  AssetVersionRow,
  ImageEditRegion,
  ImageModelOption,
  JobStatus,
} from '@shared/ipc-contract'
import { Button, Dialog } from './ui'
import './image-edit.css'
import i18n from './i18n'

/** 涂抹笔刷直径（原图像素） */
const BRUSH = 28

type Mode = 'rect' | 'brush'

interface Point {
  x: number
  y: number
}

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

function statusText(status: JobStatus): string {
  return i18n.t(`imageEditDialog.status.${status}`)
}

const TERMINAL: readonly JobStatus[] = ['succeeded', 'failed', 'cancelled']

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

export default function ImageEditDialog({
  root,
  assetType,
  assetBizId,
  baseVersion,
  onClose,
  onSaved,
}: {
  root: string
  assetType: AssetType
  assetBizId: string
  baseVersion: AssetVersionRow
  onClose: () => void
  /** 新候选建好后通知父级刷新候选列表 */
  onSaved: (versionBizId: string) => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const [models, setModels] = useState<ImageModelOption[]>([])
  const [modelState, setModelState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [providerId, setProviderId] = useState('')
  const [modelId, setModelId] = useState('')
  const [size, setSize] = useState('')

  const [requirement, setRequirement] = useState('')
  const [mode, setMode] = useState<Mode>('rect')
  const [rect, setRect] = useState<Rect | null>(null)
  const [strokes, setStrokes] = useState<Point[][]>([])

  const [src, setSrc] = useState<string | null>(null)
  const [imgSize, setImgSize] = useState<{ w: number; h: number } | null>(null)
  const [imgError, setImgError] = useState<string | null>(null)

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<JobStatus | null>(null)
  const [savedVersion, setSavedVersion] = useState<string | null>(null)

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rectStart = useRef<Point | null>(null)
  const brushPoints = useRef<Point[] | null>(null)
  /** 最近一次成功生成新候选时的表单快照：之后继续修改仍算未保存草稿 */
  const savedDraftRef = useRef('')
  const draftSnapshot = JSON.stringify({ requirement: requirement.trim(), rect, strokes })
  const hasDraft = requirement.trim() !== '' || rect !== null || strokes.length > 0
  useUnsavedChanges(
    'imageEdit',
    hasDraft && draftSnapshot !== savedDraftRef.current,
    t('imageEditDialog.unsavedLabel'),
  )

  // ---------- 读模型（只列 inpaint） ----------
  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const list = await window.api.query('imageEdit.models')
        if (!alive) return
        setModels(list)
        setModelState('ready')
        const first = list[0]
        if (first) {
          setProviderId(first.providerId)
          setModelId(first.modelId)
        }
      } catch {
        if (!alive) return
        setModels([])
        setModelState('error')
      }
    })()
    return () => { alive = false }
  }, [])

  // ---------- 读原图（只读，绝不改文件） ----------
  useEffect(() => {
    let alive = true
    setSrc(null)
    setImgSize(null)
    setImgError(null)
    void (async () => {
      try {
        const res = await window.api.query('media.thumb', {
          root,
          relPath: baseVersion.relPath,
          width: 1400,
        })
        if (alive) setSrc(res.dataUrl)
      } catch (e) {
        if (alive) setImgError(errText(e))
      }
    })()
    return () => { alive = false }
  }, [root, baseVersion.relPath])

  const currentModel = useMemo(
    () => models.find((m) => m.providerId === providerId && m.modelId === modelId) ?? models[0] ?? null,
    [models, providerId, modelId],
  )

  useEffect(() => {
    if (!currentModel) return
    if (currentModel.providerId !== providerId) setProviderId(currentModel.providerId)
    if (currentModel.modelId !== modelId) setModelId(currentModel.modelId)
    if (size && !currentModel.sizes.includes(size)) setSize('')
  }, [currentModel, providerId, modelId, size])

  // ---------- 画布：把已记录的选区/笔迹画在透明层上 ----------
  const redraw = useCallback((): void => {
    const canvas = canvasRef.current
    if (!canvas || !imgSize) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    if (rect && rect.w > 0 && rect.h > 0) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.32)'
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h)
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)'
      ctx.lineWidth = Math.max(1, Math.round(canvas.width / 600))
      ctx.strokeRect(rect.x, rect.y, rect.w, rect.h)
    }
    if (strokes.length > 0) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)'
      ctx.lineWidth = BRUSH
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      for (const stroke of strokes) {
        if (stroke.length === 0) continue
        ctx.beginPath()
        ctx.moveTo(stroke[0].x, stroke[0].y)
        for (const p of stroke.slice(1)) ctx.lineTo(p.x, p.y)
        // 单点也要画出来
        if (stroke.length === 1) ctx.lineTo(stroke[0].x + 0.1, stroke[0].y)
        ctx.stroke()
      }
    }
  }, [rect, strokes, imgSize])

  useEffect(() => { redraw() }, [redraw])

  // ---------- 指针交互 ----------
  function toCanvasPoint(e: React.PointerEvent<HTMLCanvasElement>): Point {
    const canvas = e.currentTarget
    const box = canvas.getBoundingClientRect()
    const scaleX = canvas.width / Math.max(1, box.width)
    const scaleY = canvas.height / Math.max(1, box.height)
    return {
      x: Math.round((e.clientX - box.left) * scaleX),
      y: Math.round((e.clientY - box.top) * scaleY),
    }
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>): void {
    if (busy || !imgSize) return
    e.currentTarget.setPointerCapture(e.pointerId)
    const p = toCanvasPoint(e)
    if (mode === 'rect') {
      rectStart.current = p
      setRect({ x: p.x, y: p.y, w: 0, h: 0 })
      return
    }
    brushPoints.current = [p]
    setStrokes((prev) => [...prev, [p]])
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>): void {
    if (busy || !imgSize) return
    if (mode === 'rect') {
      const start = rectStart.current
      if (!start) return
      const p = toCanvasPoint(e)
      setRect({
        x: Math.min(start.x, p.x),
        y: Math.min(start.y, p.y),
        w: Math.abs(p.x - start.x),
        h: Math.abs(p.y - start.y),
      })
      return
    }
    const points = brushPoints.current
    if (!points) return
    points.push(toCanvasPoint(e))
    setStrokes((prev) => {
      const next = prev.slice()
      next[next.length - 1] = points.slice()
      return next
    })
  }

  function onPointerUp(): void {
    if (mode === 'rect') {
      rectStart.current = null
      setRect((r) => (r && r.w >= 3 && r.h >= 3 ? r : null))
      return
    }
    brushPoints.current = null
  }

  function clearMask(): void {
    rectStart.current = null
    brushPoints.current = null
    setRect(null)
    setStrokes([])
  }

  const hasMask = Boolean(rect && rect.w >= 3 && rect.h >= 3) || strokes.length > 0
  const canSubmit = !busy && !!currentModel && !!imgSize && hasMask && requirement.trim().length > 0

  // ---------- 生成遮罩（黑底白区，原图分辨率 PNG） ----------
  function buildMask(): { dataUrl: string; region: ImageEditRegion } {
    if (!imgSize) throw new Error(t('imageEditDialog.errors.imageNotReady'))
    const canvas = document.createElement('canvas')
    canvas.width = imgSize.w
    canvas.height = imgSize.h
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error(t('imageEditDialog.errors.noCanvas2d'))

    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#FFFFFF'
    ctx.strokeStyle = '#FFFFFF'

    let minX = Number.POSITIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY

    if (rect && rect.w >= 3 && rect.h >= 3) {
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h)
      minX = Math.min(minX, rect.x)
      minY = Math.min(minY, rect.y)
      maxX = Math.max(maxX, rect.x + rect.w)
      maxY = Math.max(maxY, rect.y + rect.h)
    }

    if (strokes.length > 0) {
      ctx.lineWidth = BRUSH
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      for (const stroke of strokes) {
        if (stroke.length === 0) continue
        ctx.beginPath()
        ctx.moveTo(stroke[0].x, stroke[0].y)
        for (const p of stroke.slice(1)) ctx.lineTo(p.x, p.y)
        if (stroke.length === 1) ctx.lineTo(stroke[0].x + 0.1, stroke[0].y)
        ctx.stroke()
        for (const p of stroke) {
          minX = Math.min(minX, p.x - BRUSH / 2)
          minY = Math.min(minY, p.y - BRUSH / 2)
          maxX = Math.max(maxX, p.x + BRUSH / 2)
          maxY = Math.max(maxY, p.y + BRUSH / 2)
        }
      }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
      throw new Error(t('imageEditDialog.errors.maskRequired'))
    }
    const x = Math.max(0, Math.floor(minX))
    const y = Math.max(0, Math.floor(minY))
    const w = Math.max(1, Math.min(imgSize.w - x, Math.ceil(maxX) - x))
    const h = Math.max(1, Math.min(imgSize.h - y, Math.ceil(maxY) - y))
    return { dataUrl: canvas.toDataURL('image/png'), region: { x, y, w, h } }
  }

  // ---------- 提交 ----------
  async function submit(): Promise<void> {
    if (!currentModel) {
      setError(t('imageEditDialog.errors.noInpaintModel'))
      return
    }
    setBusy(true)
    setError(null)
    setSavedVersion(null)
    setStatus(null)
    try {
      const mask = buildMask()
      const created = await window.api.cmd('imageEdit.create', {
        root,
        baseVersionBizId: baseVersion.bizId,
        maskPngBase64: mask.dataUrl,
        region: mask.region,
        requirement: requirement.trim(),
        providerId: currentModel.providerId,
        modelId: currentModel.modelId,
        ...(size ? { size } : {}),
      })
      setStatus(created.status)

      // 同步服务商一轮就结束；异步服务商轮询到终态（失败不改表单）
      let current = created.status
      for (let i = 0; i < 40 && !TERMINAL.includes(current); i += 1) {
        await sleep(700)
        const detail = await window.api.query('job.get', { root, jobBizId: created.jobBizId })
        current = detail.status
        setStatus(current)
      }

      const detail = await window.api.query('job.get', { root, jobBizId: created.jobBizId })
      if (detail.status !== 'succeeded') {
        setError(detail.errorMessage ?? t('imageEditDialog.errors.jobNotSucceeded', { status: statusText(detail.status) }))
        return
      }
      const result = detail.results.find((r) => r.mediaType === 'image' && r.fileStatus === 'downloaded')
      if (!result) {
        setError(t('imageEditDialog.errors.noResult'))
        return
      }
      // 这里就是用户的显式「生成新候选」：保存为候选（R-026 / R-035，不覆盖原图）
      // 局部优化沿用基础版本的用途/视图（R-032）：改一张「三视图」不会掉进未标注
      const saved = await window.api.cmd('media.saveResult', {
        root,
        resultBizId: result.bizId,
        assetType,
        assetBizId,
        ...(baseVersion.viewKind ? { viewKind: baseVersion.viewKind } : {}),
      })
      setSavedVersion(saved.versionBizId)
      savedDraftRef.current = draftSnapshot
      onSaved(saved.versionBizId)
    } catch (e) {
      // 失败保留表单内容：只有错误信息变化
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const noModel = modelState === 'ready' && models.length === 0

  return (
    <Dialog
      title={t('imageEditDialog.title')}
      size="complex"
      ariaLabel={t('imageEditDialog.title')}
      busy={busy}
      onClose={onClose}
      maskClosable={false}
      bodyStyle={{ display: 'flex', flexDirection: 'column', gap: 12, maxHeight: '70vh', overflowY: 'auto' }}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            onClick={() => void submit()}
            disabled={!canSubmit}
            title={
              noModel
                ? t('imageEditDialog.disabled.noModel')
                : !hasMask
                  ? t('imageEditDialog.disabled.noMask')
                  : !requirement.trim()
                    ? t('imageEditDialog.disabled.noRequirement')
                    : ''
            }
          >
            {busy ? t('imageEditDialog.generating') : t('imageEditDialog.generateNewCandidate')}
          </Button>
        </>
      )}
    >
      <p className="ie-note">
        {t('imageEditDialog.notePrefix')}
        <span className="mono">{baseVersion.bizId}</span>
        {t('imageEditDialog.noteBody')}
      </p>

      {/* 原图画布 */}
      <section className="ie-section">
        <div className="ie-section-head">
          <h3>{t('imageEditDialog.originalImage')}</h3>
          <div className="ie-tools">
            <div className="ie-mode" role="group" aria-label={t('imageEditDialog.editMode')}>
              <button
                type="button"
                className={mode === 'rect' ? 'is-active' : ''}
                onClick={() => setMode('rect')}
                disabled={busy}
              >
                {t('imageEditDialog.mode.rect')}
              </button>
              <button
                type="button"
                className={mode === 'brush' ? 'is-active' : ''}
                onClick={() => setMode('brush')}
                disabled={busy}
              >
                {t('imageEditDialog.mode.brush')}
              </button>
            </div>
            <Button variant="ghost" size="sm" onClick={clearMask} disabled={busy || !hasMask}>
              {t('imageEditDialog.clear')}
            </Button>
          </div>
        </div>
        <div className="ie-stage">
          {imgError && <p className="ie-error">{t('imageEditDialog.imageLoadFailed', { error: imgError })}</p>}
          {!imgError && !src && <p className="ie-placeholder">{t('imageEditDialog.loadingImage')}</p>}
          {src && (
            <div className="ie-canvas-wrap">
              <img
                src={src}
                alt={baseVersion.fileName}
                onLoad={(e) => setImgSize({
                  w: e.currentTarget.naturalWidth,
                  h: e.currentTarget.naturalHeight,
                })}
                draggable={false}
              />
              <canvas
                ref={canvasRef}
                width={imgSize?.w ?? 1}
                height={imgSize?.h ?? 1}
                className={`ie-canvas mode-${mode}`}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
              />
            </div>
          )}
        </div>
        <p className="ie-hint">
          {mode === 'rect'
            ? t('imageEditDialog.hint.rect')
            : t('imageEditDialog.hint.brush')}
          {hasMask ? t('imageEditDialog.hint.maskRecorded') : ''}
        </p>
      </section>

      {/* 修改要求 */}
      <label className="ie-field">
        <span>{t('imageEditDialog.requirement')} <em className="ie-req">*</em></span>
        <textarea
          rows={3}
          value={requirement}
          onChange={(e) => setRequirement(e.target.value)}
          placeholder={t('imageEditDialog.requirementPlaceholder')}
          disabled={busy}
        />
      </label>

      {/* 模型 + 尺寸 */}
      <div className="ie-row">
        <label className="ie-field">
          <span>{t('imageEditDialog.model')}</span>
          {modelState === 'loading' && <span className="ie-placeholder">{t('imageEditDialog.loadingModels')}</span>}
          {modelState === 'error' && <span className="ie-error">{t('imageEditDialog.modelsLoadFailed')}</span>}
          {noModel && (
            <span className="ie-placeholder">
              {t('imageEditDialog.noModelHint')}
            </span>
          )}
          {models.length > 0 && (
            <select
              value={currentModel ? `${currentModel.providerId}::${currentModel.modelId}` : ''}
              onChange={(e) => {
                const [p, m] = e.target.value.split('::')
                setProviderId(p ?? '')
                setModelId(m ?? '')
              }}
              disabled={busy}
            >
              {models.map((m) => (
                <option key={`${m.providerId}::${m.modelId}`} value={`${m.providerId}::${m.modelId}`}>
                  {m.providerName} / {m.modelId}
                </option>
              ))}
            </select>
          )}
        </label>

        {currentModel && currentModel.sizes.length > 0 && (
          <label className="ie-field ie-field-narrow">
            <span>{t('imageEditDialog.size')}</span>
            <select value={size} onChange={(e) => setSize(e.target.value)} disabled={busy}>
              <option value="">{t('imageEditDialog.modelDefault')}</option>
              {currentModel.sizes.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
        )}
      </div>

      {/* 任务状态 / 失败原因 */}
      {(status || savedVersion || error) && (
        <div className="ie-status">
          {status && <span>{t('imageEditDialog.jobStatus', { status: statusText(status) })}</span>}
          {savedVersion && (
            <span className="ie-ok">
              {t('imageEditDialog.savedBefore')}
              <span className="mono">{savedVersion}</span>
              {t('imageEditDialog.savedAfter')}
            </span>
          )}
          {error && <span className="ie-error">{t('imageEditDialog.failureReason', { error })}</span>}
        </div>
      )}
      {busy && !status && <p className="ie-hint">{t('imageEditDialog.submitting')}</p>}
    </Dialog>
  )
}
