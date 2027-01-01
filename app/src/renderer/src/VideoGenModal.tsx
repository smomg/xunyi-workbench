import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  DefaultModelRefView,
  VideoGenContext,
  VideoModelOption,
  WorkbenchAssetRefPick,
  WorkbenchVideoEntry,
} from '@shared/ipc-contract'
import { pickInitialModel } from '@shared/model-selection'
import { buildVideoPrompt, resolveVideoPromptDraft } from '@shared/prompt-draft'
import { inferAspectRatioFromText } from '@shared/aspect-ratio'
import { Button, Dialog } from './ui'

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function VideoThumb({ root, relPath, alt }: { root: string; relPath: string; alt: string }): React.JSX.Element {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    setSrc(null)
    void window.api.query('media.thumb', { root, relPath, width: 160 })
      .then((res) => { if (alive) setSrc(res.dataUrl) })
      .catch(() => { /* 缩略图失败时显示占位 */ })
    return () => { alive = false }
  }, [root, relPath])
  return src ? <img src={src} alt={alt} /> : <span className="asset-thumb-ph">…</span>
}

/**
 * 分镜单镜视频生成弹窗：选首帧、模型与视频参数，提交后立即关闭；
 * 结果由工作台视频区 / 待保存视频展示。
 */
export default function VideoGenModal({
  root,
  shotBizId,
  shotLabel,
  assetRefs,
  onClose,
  onSubmitted,
  onSettled,
}: {
  root: string
  shotBizId: string
  shotLabel: string
  assetRefs: WorkbenchAssetRefPick[]
  onClose: () => void
  onSubmitted: (info: { count: number }) => void
  onSettled?: (error: string | null) => void
}): React.JSX.Element {
  const { t, i18n } = useTranslation()
  const [entry, setEntry] = useState<WorkbenchVideoEntry | null>(null)
  const [inputId, setInputId] = useState('')
  const [ctx, setCtx] = useState<VideoGenContext | null>(null)
  const [models, setModels] = useState<VideoModelOption[]>([])
  const [modelKey, setModelKey] = useState('')
  const [prompt, setPrompt] = useState('')
  const [autoPrompt, setAutoPrompt] = useState('')
  const [promptTouched, setPromptTouched] = useState(false)
  const [durationSel, setDurationSel] = useState('5')
  const [manualDuration, setManualDuration] = useState('')
  const [aspectRatio, setAspectRatio] = useState('')
  const [aspectTouched, setAspectTouched] = useState(false)
  const [resolution, setResolution] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(null)
    void Promise.all([
      window.api.query('workbench.videoEntry', { root, shotBizId }),
      window.api.query('videoGen.models', { root }),
      window.api.query('providers.defaults').catch(() => null as { video: DefaultModelRefView | null } | null),
    ]).then(([videoEntry, modelList, defaults]) => {
      if (!alive) return
      setEntry(videoEntry)
      setInputId(videoEntry.adoptedImages[0]?.bizId ?? '')
      const available = modelList.filter((m) => m.status === 'available' && m.providerId !== 'mock')
      setModels(available)
      const picked = pickInitialModel(available, defaults?.video ?? null)
      if (picked) setModelKey(`${picked.providerId}::${picked.modelId}`)
      if (!videoEntry.enabled) setError(videoEntry.reason ?? t('videoGen.errors.cannotGenerate'))
    }).catch((e) => { if (alive) setError(errText(e)) })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [root, shotBizId])

  useEffect(() => {
    if (!inputId) { setCtx(null); return }
    let alive = true
    setError(null)
    void window.api.query('videoGen.context', {
      root,
      shotBizId,
      mediaVersionBizId: inputId,
      ...(assetRefs.length > 0 ? { assetRefs } : {}),
    }).then((next) => {
      if (!alive) return
      setCtx(next)
      const resolved = resolveVideoPromptDraft(next, i18n.language)
      setAutoPrompt(buildVideoPrompt(next, i18n.language))
      if (!promptTouched) setPrompt(resolved.draft)
    }).catch((e) => {
      if (!alive) return
      setCtx(null)
      setError(errText(e))
    })
    return () => { alive = false }
  }, [root, shotBizId, inputId, assetRefs, promptTouched, i18n.language])

  const currentModel = models.find((m) => `${m.providerId}::${m.modelId}` === modelKey) ?? null

  useEffect(() => {
    if (!currentModel) return
    if (durationSel === 'manual') return
    if (durationSel === 'auto' && !currentModel.durationAuto) {
      setDurationSel(String(currentModel.durationsSec[0] ?? 5))
      return
    }
    if (durationSel !== 'auto' && !currentModel.durationsSec.includes(Number(durationSel))) {
      setDurationSel(String(currentModel.durationsSec[0] ?? 5))
    }
    if (currentModel.aspectFromInput) {
      if (aspectRatio) setAspectRatio('')
    } else {
      const promptAspect = inferAspectRatioFromText(prompt, currentModel.aspectRatios)
      // 与后端一致：没手选时优先提示词比例，识别不到才回退模型默认（优先 16:9，否则第一个）。
      const fallback = currentModel.aspectRatios.includes('16:9')
        ? '16:9'
        : (currentModel.aspectRatios[0] ?? '')
      const desired = aspectTouched
        ? (currentModel.aspectRatios.includes(aspectRatio) ? aspectRatio : fallback)
        : (promptAspect ?? fallback)
      if (desired !== aspectRatio) setAspectRatio(desired)
    }
    if (resolution && !currentModel.resolutions.includes(resolution)) setResolution(currentModel.resolutions[0] ?? '')
  }, [currentModel, durationSel, aspectRatio, resolution, prompt, aspectTouched])

  const imageOptions = entry?.adoptedImages ?? []
  const canSubmit = !loading && !busy && !!ctx && !!currentModel && imageOptions.length > 0

  function submit(): void {
    if (!ctx || !currentModel || !inputId) {
      setError(t('videoGen.errors.cannotGenerate'))
      return
    }
    if (currentModel.promptRequired && !prompt.trim()) {
      setError(t('videoGen.errors.emptyPrompt'))
      return
    }
    let duration: number
    if (durationSel === 'auto') {
      if (!currentModel.durationAuto) { setError(t('videoGen.errors.autoDurationUnsupported')); return }
      duration = -1
    } else if (durationSel === 'manual') {
      duration = Number(manualDuration)
      if (!manualDuration.trim() || !Number.isInteger(duration) || !currentModel.durationsSec.includes(duration)) {
        setError(t('videoGen.errors.manualDurationInvalid', {
          values: currentModel.durationsSec.join(' / '),
        }))
        return
      }
    } else {
      duration = Number(durationSel)
      if (!currentModel.durationsSec.includes(duration)) { setError(t('videoGen.errors.durationUnsupported')); return }
    }
    if (!currentModel.aspectFromInput && currentModel.aspectRatios.length > 0 && !currentModel.aspectRatios.includes(aspectRatio)) {
      setError(t('videoGen.errors.aspectUnsupported'))
      return
    }
    if (resolution && !currentModel.resolutions.includes(resolution)) {
      setError(t('videoGen.errors.resolutionUnsupported'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const request = window.api.cmd('videoGen.generate', {
        root,
        context: {
          shotBizId,
          mediaVersionBizId: inputId,
          ...(assetRefs.length > 0 ? { assetRefs } : {}),
        },
        prompt: prompt.trim(),
        model: { providerId: currentModel.providerId, modelId: currentModel.modelId },
        duration,
        ...(!currentModel.aspectFromInput && aspectRatio ? { aspectRatio } : {}),
        ...(resolution ? { resolution } : {}),
      })
      onSubmitted({ count: 1 })
      void request.then(() => {
        window.dispatchEvent(new Event('wb:jobs-changed'))
        onSettled?.(null)
      }).catch((e) => onSettled?.(errText(e)))
    } catch (e) {
      setError(errText(e))
      setBusy(false)
    }
  }

  return (
    <Dialog
      title={t('videoGen.title', { label: shotLabel })}
      ariaLabel={t('videoGen.ariaLabel')}
      onClose={onClose}
      busy={busy}
      style={{ width: 'min(680px, 94vw)', maxWidth: '94vw', maxHeight: '88vh' }}
      bodyStyle={{ overflowY: 'auto', padding: '14px 18px' }}
      footer={(
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={busy} disabled={!canSubmit} onClick={submit}>{t('videoGen.generate')}</Button>
        </>
      )}
    >
      <div className="asset-gen-modal">
        {loading && <p className="muted">{t('videoGen.loading')}</p>}
        {imageOptions.length > 0 && (
          <div className="asset-gen-modal-grid">
            <label className="asset-gen-modal-wide">
              <span>{t('videoGen.fields.inputFrame')}</span>
              <select value={inputId} disabled={busy} onChange={(e) => { setInputId(e.target.value); setAspectTouched(false) }}>
                {imageOptions.map((img) => (
                  <option key={img.bizId} value={img.bizId}>
                    {t('videoGen.versionOption', { number: String(img.versionNo).padStart(3, '0') })}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{t('videoGen.fields.model')}</span>
              <select value={modelKey} disabled={busy || models.length === 0} onChange={(e) => { setModelKey(e.target.value); setAspectTouched(false); setError(null) }}>
                {models.length === 0 && <option value="">{t('videoGen.options.noModels')}</option>}
                {models.map((m) => (
                  <option key={`${m.providerId}::${m.modelId}`} value={`${m.providerId}::${m.modelId}`}>
                    {m.providerName} · {m.modelId}
                  </option>
                ))}
              </select>
            </label>
            {currentModel && (
              <label>
                <span>{t('videoGen.fields.duration')}</span>
                <div className={`wb08-duration-control${durationSel === 'manual' ? ' is-manual' : ''}`}>
                  <select value={durationSel} disabled={busy} onChange={(e) => {
                    setDurationSel(e.target.value)
                    setError(null)
                  }}>
                    {currentModel.durationsSec.map((d) => <option key={d} value={String(d)}>{t('videoGen.options.seconds', { seconds: d })}</option>)}
                    {currentModel.durationAuto && <option value="auto">{t('videoGen.options.autoDuration')}</option>}
                    <option value="manual">{t('videoGen.options.manualDuration')}</option>
                  </select>
                  {durationSel === 'manual' && (
                    <>
                      <input
                        type="number"
                        min={Math.min(...currentModel.durationsSec)}
                        max={Math.max(...currentModel.durationsSec)}
                        step={1}
                        value={manualDuration}
                        disabled={busy}
                        placeholder={t('videoGen.placeholders.seconds')}
                        aria-label={t('videoGen.manualSecondsAria')}
                        onChange={(e) => { setManualDuration(e.target.value); setError(null) }}
                      />
                      <span>{t('videoGen.secondsUnit')}</span>
                    </>
                  )}
                </div>
              </label>
            )}
            {currentModel && !currentModel.aspectFromInput && currentModel.aspectRatios.length > 0 && (
              <label>
                <span>{t('videoGen.fields.aspectRatio')}</span>
                <select value={aspectRatio} disabled={busy} onChange={(e) => { setAspectTouched(true); setAspectRatio(e.target.value) }}>
                  {currentModel.aspectRatios.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </label>
            )}
            {currentModel && currentModel.resolutions.length > 0 && (
              <label>
                <span>{t('videoGen.fields.resolution')}</span>
                <select value={resolution || currentModel.resolutions[0] || ''} disabled={busy} onChange={(e) => setResolution(e.target.value)}>
                  {currentModel.resolutions.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </label>
            )}
          </div>
        )}
        {entry && imageOptions.length > 0 && (
          <div className="asset-gen-modal-refs" aria-label={t('videoGen.fields.inputFrame')}>
            <div className="asset-gen-modal-refs-head"><b>{t('videoGen.fields.inputFrame')}</b></div>
            <div className="asset-gen-modal-refs-grid">
              {imageOptions.filter((img) => img.bizId === inputId).map((img) => (
                <div className="asset-gen-modal-ref-card" key={img.bizId}>
                  <span className="asset-gen-modal-ref-thumb">
                    <VideoThumb root={root} relPath={img.relPath} alt={t('videoGen.versionAlt', { number: img.versionNo })} />
                  </span>
                  <span className="asset-gen-modal-ref-meta">
                    <b>{t('videoGen.versionLabel', { number: String(img.versionNo).padStart(3, '0') })}</b>
                    <span>{img.relPath}</span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
        <label className="asset-gen-modal-prompt">
          <span>{t('videoGen.fields.prompt')}</span>
          <textarea
            rows={8}
            value={prompt}
            disabled={busy || loading}
            onChange={(e) => { setPrompt(e.target.value); setPromptTouched(true) }}
          />
          <button
            type="button"
            className="ghost asset-mini"
            disabled={busy || !autoPrompt}
            onClick={() => { setPrompt(autoPrompt); setPromptTouched(false); setAspectTouched(false) }}
          >
            {t('videoGen.actions.restoreAutoPrompt')}
          </button>
        </label>
        {error && <p className="asset-warn" role="alert">{error}</p>}
      </div>
    </Dialog>
  )
}
