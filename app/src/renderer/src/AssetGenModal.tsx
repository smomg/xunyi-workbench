import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  AnchorKind,
  AssetDetail,
  DefaultModelRefView,
  ImageModelOption,
  PromptSource,
} from '@shared/ipc-contract'
import { pickInitialModel } from '@shared/model-selection'
import { buildAnchorPromptDraft, buildAssetPromptDraft } from '@shared/prompt-draft'
import { buildViewPrompt, viewPromptSpec } from '@shared/view-prompt'
import { inferAspectRatioFromText } from '@shared/aspect-ratio'
import {
  defaultViewKind,
  isRegisteredViewKind,
  viewsFor,
} from '@shared/view-kind'
import { Dialog, Button } from './ui'
import type { GenImageContext } from './AssetGenPage'
import i18n from './i18n'

const COUNTS = [1, 2, 4] as const

/** 视图标签按当前语言显示（注册表里的 label 只有中文，不能直接展示）。 */
function viewKindText(viewKind: string, assetType: AnchorKind): string {
  const raw = String(viewKind ?? '').trim()
  if (!raw) return viewKindText(defaultViewKind(assetType), assetType)
  const key = `assetGenModal.viewKinds.${raw}`
  return i18n.exists(key) ? i18n.t(key) : raw
}

/** 业务编号的本地化短称（沿用 zhId 的前缀约定，只做展示）。 */
const ID_PREFIX_KEYS: Record<string, string> = {
  CHAR: 'character',
  CHARACTER: 'character',
  PROP: 'prop',
  SCENE: 'scene',
  EP: 'episode',
  SHOT: 'shot',
  MV: 'version',
  JOB: 'job',
  RES: 'result',
  REF: 'reference',
  REL: 'relation',
  MF: 'media',
  FILE: 'file',
  PKG: 'package',
  BG: 'batch',
  BATCH: 'batch',
  IMG: 'image',
  VID: 'video',
}

function idText(raw: unknown): string {
  const s = String(raw ?? '').trim()
  if (!s) return '—'
  const epShot = /^EP(\d+)_SH(\d+)$/i.exec(s)
  if (epShot) return i18n.t('assetGenModal.ids.epShot', { ep: epShot[1], shot: epShot[2] })
  for (const [prefix, key] of Object.entries(ID_PREFIX_KEYS)) {
    if (!s.toUpperCase().startsWith(`${prefix}_`)) continue
    const rest = s.slice(prefix.length + 1)
    if (!/^\d+$/.test(rest)) continue
    return i18n.t(`assetGenModal.ids.${key}`, { n: rest.padStart(3, '0') })
  }
  return s
}

function versionText(versionNo: number | undefined): string {
  const n = Number(versionNo ?? 0)
  return n > 0
    ? i18n.t('assetGenModal.ids.versionLabel', { n: String(n).padStart(3, '0') })
    : i18n.t('assetGenModal.ids.noVersion')
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function ModalThumb({ root, relPath, alt }: { root: string; relPath: string; alt: string }): React.JSX.Element {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    setSrc(null)
    void window.api.query('media.thumb', { root, relPath, width: 160 })
      .then((res) => { if (alive) setSrc(res.dataUrl) })
      .catch(() => { /* 缩略图失败时显示占位 */ })
    return () => { alive = false }
  }, [root, relPath])
  return src
    ? <img src={src} alt={alt} />
    : <span className="asset-thumb-ph">…</span>
}

/**
 * 资产工作台单资产生成弹窗：提交参数后关闭，任务在后台运行，结果显示到资产详情的待保存结果。
 * 不导航到独立生成页面，不改变采用 / 默认图片规则。
 */
export default function AssetGenModal({
    ctx,
    onClose,
    onSubmitted,
    onSettled,
}: {
  ctx: GenImageContext
  onClose: () => void
  onSubmitted: (info: { count: number }) => void
  onSettled?: (error: string | null) => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const assetKind: AnchorKind | null = ctx.assetType === 'shot' ? null : ctx.assetType
  const [detail, setDetail] = useState<AssetDetail | null>(null)
  const [detailState, setDetailState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [models, setModels] = useState<ImageModelOption[]>([])
  const [modelKey, setModelKey] = useState('')

  const initialView = String(ctx.initialViewKind ?? '').trim()
  const [viewKind, setViewKind] = useState(() => (
    assetKind && initialView && isRegisteredViewKind(initialView, assetKind)
      ? initialView
      : assetKind ? defaultViewKind(assetKind) : ''
  ))
  const [prompt, setPrompt] = useState('')
  const [promptSource, setPromptSource] = useState<PromptSource>('assetProfile')
  const [promptTouched, setPromptTouched] = useState(false)
  const [aspectRatio, setAspectRatio] = useState('')
  const [aspectTouched, setAspectTouched] = useState(false)
  const [count, setCount] = useState(1)
  const [size, setSize] = useState('')
  const [resolution, setResolution] = useState('')
  const [negativePrompt, setNegativePrompt] = useState('')
  const [quality, setQuality] = useState('')
  const [seedText, setSeedText] = useState('')
  const [outputFormat, setOutputFormat] = useState('')

  const availableModels = useMemo(
    () => models.filter((m) => m.status === 'available'),
    [models],
  )
  const currentModel = availableModels.find((m) => `${m.providerId}::${m.modelId}` === modelKey) ?? null
  const autoRefs = detail?.references ?? []
  const autoImageRefs = autoRefs.filter((r) => r.image !== null)

  /** 生成某个视图时，默认引用该资产其他视图已采用的图片（每个视图取一张）。 */
  const ownViewRefs = useMemo(() => {
    if (!detail) return []
    const byView = new Map<string, AssetDetail['versions'][number]>()
    for (const v of detail.versions ?? []) {
      if (v.mediaKind !== 'image' || v.reviewStatus !== 'adopted') continue
      if (v.viewKind === viewKind) continue
      const old = byView.get(v.viewKind)
      if (!old || (v.isDefault && !old.isDefault) || (v.isDefault === old.isDefault && v.versionNo > old.versionNo)) {
        byView.set(v.viewKind, v)
      }
    }
    const autoCount = ctx.assetType === 'prop' ? autoImageRefs.length : 0
    const max = currentModel
      ? Math.max(0, currentModel.maxReferenceImages - autoCount)
      : 2
    return [...byView.values()]
      .sort((a, b) => (Number(b.isDefault) - Number(a.isDefault)) || b.versionNo - a.versionNo)
      .slice(0, Math.min(max, 2))
  }, [detail, viewKind, currentModel, ctx.assetType, autoImageRefs.length])

  useEffect(() => {
    let alive = true
    setDetailState('loading')
    setError(null)
    void (async () => {
      try {
        const [d, list, defaults] = await Promise.all([
          window.api.cmd('asset.detail', {
            root: ctx.projectRoot,
            assetType: ctx.assetType,
            assetBizId: ctx.assetBizId,
          }),
          window.api.query('assetGen.models'),
          window.api.query('providers.defaults').catch(() => null as { image: DefaultModelRefView | null } | null),
        ])
        if (!alive) return
        setDetail(d)
        setDetailState('ready')
        setModels(list)
        const picked = pickInitialModel(list, defaults?.image ?? null)
        if (picked) setModelKey(`${picked.providerId}::${picked.modelId}`)
      } catch (e) {
        if (!alive) return
        setDetailState('error')
        setError(errText(e))
      }
    })()
    return () => { alive = false }
  }, [ctx.projectRoot, ctx.assetType, ctx.assetBizId])

  const anchorPrompt = useMemo(() => (detail?.prompts ?? []).find((p) => (
    p.promptType.trim().toLowerCase() === 'image'
    && (p.purpose ?? '').trim().toLowerCase() === 'anchor'
  )) ?? null, [detail])

  const autoPrompt = useMemo(() => {
    if (!detail || !assetKind) return ''
    const base = anchorPrompt
      ? buildAnchorPromptDraft({
        promptContent: anchorPrompt.content,
        projectVisualStyle: detail.projectVisualStyle ?? null,
      }, i18n.language)
      : buildAssetPromptDraft({
        assetName: detail.name || ctx.assetName,
        assetType: ctx.assetType,
        description: ctx.description,
        visualPrompt: detail.fields.visual_prompt == null ? null : String(detail.fields.visual_prompt),
        projectVisualStyle: detail.projectVisualStyle ?? null,
      }, i18n.language)
    const containsPerson = ctx.assetType === 'prop'
      ? String(detail.fields.contains_person ?? '').trim()
      : ''
    const legacyUnknownPerson = String(detail.fields.notes ?? '').includes('画面内人物为无名者')
    const hasUnknownPerson = ctx.assetType === 'prop' && (
      containsPerson === 'unnamed'
      || (containsPerson === '' && legacyUnknownPerson)
    )
    const hasAssetReference = ctx.assetType === 'prop' && (
      containsPerson === 'character'
        ? true
        : containsPerson === 'none'
          ? false
          : (detail.references ?? []).length > 0
    )
    return buildViewPrompt({
      assetType: assetKind,
      viewKind,
      basePrompt: base,
      hasAssetReference,
      hasUnknownPerson,
      containsPerson,
      subjectType: ctx.assetType === 'character' ? String(detail.fields.subject_type ?? '').trim() : '',
    }, i18n.language).prompt
  }, [detail, anchorPrompt, assetKind, ctx.assetName, ctx.assetType, ctx.description, viewKind, i18n.language])

  useEffect(() => {
    if (!detail) return
    if (promptTouched) return
    setPrompt(autoPrompt)
    setPromptSource(anchorPrompt ? 'anchorPrompt' : 'assetProfile')
  }, [autoPrompt, detail, anchorPrompt, promptTouched])

  // 提示词里的比例也要按当前模型支持列表筛选（模型可能不支持第一个比例）。
  const promptAspect = currentModel
    ? inferAspectRatioFromText(prompt, currentModel.aspectRatios)
    : null
  const desiredAspect = promptAspect
    ?? (assetKind ? viewPromptSpec(assetKind, viewKind).defaultAspectRatio : null)
  useEffect(() => {
    if (!currentModel) return
    const ratios = currentModel.aspectRatios
    if (ratios.length === 0) {
      if (aspectRatio) setAspectRatio('')
      return
    }
    const desired = !aspectTouched && desiredAspect && ratios.includes(desiredAspect)
      ? desiredAspect
      : ratios.includes(aspectRatio) ? aspectRatio : ratios[0]!
    if (desired !== aspectRatio) setAspectRatio(desired)
  }, [currentModel, desiredAspect, aspectTouched, aspectRatio])

  function changeModel(nextKey: string): void {
    setModelKey(nextKey)
    const next = availableModels.find((m) => `${m.providerId}::${m.modelId}` === nextKey)
    setAspectTouched(false)
    if (!next || !next.aspectRatios.includes(aspectRatio)) setAspectRatio(next?.aspectRatios[0] ?? '')
    if (!next || !next.sizes.includes(size)) setSize('')
    if (!next || !next.resolutions.includes(resolution)) setResolution('')
    if (!next || !next.qualityLevels.includes(quality)) setQuality('')
    if (!next || !next.outputFormats.includes(outputFormat)) setOutputFormat('')
  }

    function submit(): void {
    if (!currentModel) { setError(t('assetGenModal.errors.noModel')); return }
    if (!assetKind || !prompt.trim()) { setError(t('assetGenModal.errors.emptyPrompt')); return }
    if (currentModel.aspectRatios.length > 0 && !currentModel.aspectRatios.includes(aspectRatio)) {
      setError(t('assetGenModal.errors.unsupportedAspect', { ratio: aspectRatio }))
      return
    }
    if (!COUNTS.includes(count as (typeof COUNTS)[number])) { setError(t('assetGenModal.errors.invalidCount')); return }
    const seed = seedText.trim() === '' ? undefined : Number(seedText)
    if (seed !== undefined && (!Number.isInteger(seed) || seed < 0)) {
      setError(t('assetGenModal.errors.invalidSeed'))
      return
    }
    setBusy(true)
    setError(null)
    try {
        const request = window.api.cmd('assetGen.generateImage', {
        root: ctx.projectRoot,
        assetType: ctx.assetType,
        assetBizId: ctx.assetBizId,
        prompt: prompt.trim(),
        providerId: currentModel.providerId,
        modelId: currentModel.modelId,
        ...(aspectRatio ? { aspectRatio } : {}),
        ...(size && currentModel.sizes.includes(size) ? { size } : {}),
        ...(resolution && currentModel.resolutions.includes(resolution) ? { resolution } : {}),
        n: count,
        ...(negativePrompt.trim() && currentModel.supportsNegativePrompt
          ? { negativePrompt: negativePrompt.trim() }
          : {}),
        ...(quality && currentModel.qualityLevels.includes(quality) ? { quality } : {}),
        ...(seed !== undefined && currentModel.supportsSeed ? { seed } : {}),
        ...(outputFormat && currentModel.outputFormats.includes(outputFormat) ? { outputFormat } : {}),
          promptSource,
          ...(viewKind ? { viewKind } : {}),
          ...(ownViewRefs.length > 0
            ? { referenceImages: ownViewRefs.map((v) => ({ versionBizId: v.bizId })) }
            : {}),
        })
        // 请求发出后立即关闭弹窗；任务继续在后台执行，不等待生图完成。
        onSubmitted({ count })
        void request.then(() => {
          window.dispatchEvent(new Event('wb:jobs-changed'))
          onSettled?.(null)
        }).catch((e) => {
          onSettled?.(errText(e))
        })
      } catch (e) {
        setError(errText(e))
        setBusy(false)
      }
  }

  const loading = detailState === 'loading'
  return (
    <Dialog
      title={t('assetGenModal.title', { assetName: ctx.assetName })}
      ariaLabel={t('assetGenModal.ariaLabel')}
      onClose={onClose}
      busy={busy}
      style={{ width: 'min(680px, 94vw)', maxWidth: '94vw', maxHeight: '88vh' }}
      bodyStyle={{ overflowY: 'auto', padding: '14px 18px' }}
      footer={(
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
            <Button variant="primary" loading={busy} disabled={busy || loading || !currentModel} onClick={submit}>
              {t('assetGenModal.generate')}
          </Button>
        </>
      )}
    >
      <div className="asset-gen-modal">
        {loading && <p className="muted">{t('assetGenModal.loading')}</p>}
        {detailState === 'error' && <p className="asset-warn" role="alert">{error}</p>}
        {detailState === 'ready' && (
          <>
            <div className="asset-gen-modal-grid">
              <label>
                <span>{t('assetGenModal.fields.targetView')}</span>
                <select
                  value={viewKind}
                  disabled={busy}
                  onChange={(e) => {
                    setViewKind(e.target.value)
                    setAspectTouched(false)
                  }}
                >
                  {(assetKind ? viewsFor(assetKind) : []).map((v) => (
                    <option key={v.kind} value={v.kind}>{viewKindText(v.kind, assetKind ?? 'character')}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>{t('assetGenModal.fields.model')}</span>
                <select value={modelKey} disabled={busy || availableModels.length === 0} onChange={(e) => changeModel(e.target.value)}>
                  {availableModels.length === 0 && <option value="">{t('assetGenModal.noAvailableModels')}</option>}
                  {availableModels.map((m) => (
                    <option key={`${m.providerId}::${m.modelId}`} value={`${m.providerId}::${m.modelId}`}>
                      {m.providerName} · {m.modelId}
                    </option>
                  ))}
                </select>
              </label>
              {currentModel && currentModel.aspectRatios.length > 0 && (
                <label>
                  <span>{t('assetGenModal.fields.aspectRatio')}</span>
                  <select
                    value={aspectRatio}
                    disabled={busy}
                    title={t('assetGenModal.fields.aspectHint')}
                    onChange={(e) => { setAspectTouched(true); setAspectRatio(e.target.value) }}
                  >
                    {currentModel.aspectRatios.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </label>
              )}
              <label>
                <span>{t('assetGenModal.fields.count')}</span>
                <select value={count} disabled={busy} onChange={(e) => setCount(Number(e.target.value))}>
                  {COUNTS.map((c) => <option key={c} value={c}>{t('assetGenModal.countOption', { count: c })}</option>)}
                </select>
              </label>
              {currentModel && currentModel.sizes.length > 0 && (
                <label>
                  <span>{t('assetGenModal.fields.size')}</span>
                  <select value={size} disabled={busy} onChange={(e) => setSize(e.target.value)}>
                    <option value="">{t('assetGenModal.sizeAuto')}</option>
                    {currentModel.sizes.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </label>
              )}
              {currentModel && currentModel.resolutions.length > 0 && (
                <label>
                  <span>{t('assetGenModal.fields.resolution')}</span>
                  <select value={resolution} disabled={busy} onChange={(e) => setResolution(e.target.value)}>
                    <option value="">{t('assetGenModal.modelDefault')}</option>
                    {currentModel.resolutions.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </label>
              )}
            </div>
            <label className="asset-gen-modal-prompt">
              <span>{t('assetGenModal.fields.prompt')}</span>
              <textarea
                rows={9}
                value={prompt}
                disabled={busy}
                onChange={(e) => { setPrompt(e.target.value); setPromptSource('manual'); setPromptTouched(true) }}
              />
              <button
                type="button"
                className="ghost asset-mini"
                disabled={busy}
                onClick={() => {
                  setPrompt(autoPrompt)
                  setPromptSource(anchorPrompt ? 'anchorPrompt' : 'assetProfile')
                  setPromptTouched(false)
                  setAspectTouched(false)
                }}
              >
                {t('assetGenModal.rebuildPrompt')}
              </button>
            </label>
            {currentModel && (
              <details className="asset-gen-modal-advanced">
                <summary>{t('assetGenModal.advanced')}</summary>
                <div className="asset-gen-modal-grid">
                  {currentModel.supportsNegativePrompt && (
                    <label className="asset-gen-modal-wide">
                      <span>{t('assetGenModal.fields.negativePrompt')}</span>
                      <input value={negativePrompt} disabled={busy} onChange={(e) => setNegativePrompt(e.target.value)} />
                    </label>
                  )}
                  {currentModel.qualityLevels.length > 0 && (
                    <label>
                      <span>{t('assetGenModal.fields.quality')}</span>
                      <select value={quality} disabled={busy} onChange={(e) => setQuality(e.target.value)}>
                        <option value="">{t('assetGenModal.modelDefault')}</option>
                        {currentModel.qualityLevels.map((q) => <option key={q} value={q}>{q}</option>)}
                      </select>
                    </label>
                  )}
                  {currentModel.supportsSeed && (
                    <label>
                      <span>{t('assetGenModal.fields.seed')}</span>
                      <input value={seedText} disabled={busy} placeholder={t('assetGenModal.seedPlaceholder')} onChange={(e) => setSeedText(e.target.value)} />
                    </label>
                  )}
                  {currentModel.outputFormats.length > 0 && (
                    <label>
                      <span>{t('assetGenModal.fields.outputFormat')}</span>
                      <select value={outputFormat} disabled={busy} onChange={(e) => setOutputFormat(e.target.value)}>
                        <option value="">{t('assetGenModal.modelDefault')}</option>
                        {currentModel.outputFormats.map((f) => <option key={f} value={f}>{f}</option>)}
                      </select>
                    </label>
                  )}
                </div>
                </details>
              )}
              {(ownViewRefs.length > 0 || autoRefs.length > 0) && (
                <section className="asset-gen-modal-refs" aria-label={t('assetGenModal.refs.title')}>
                  <div className="asset-gen-modal-refs-head">
                    <b>{t('assetGenModal.refs.title')}</b>
                  </div>
                  <div className="asset-gen-modal-refs-grid">
                    {ownViewRefs.map((v) => (
                      <div className="asset-gen-modal-ref-card" key={v.bizId}>
                        <span className="asset-gen-modal-ref-thumb">
                          <ModalThumb
                            root={ctx.projectRoot}
                            relPath={v.relPath}
                            alt={viewKindText(v.viewKind, assetKind ?? 'character')}
                          />
                        </span>
                        <span className="asset-gen-modal-ref-meta">
                          <b>{viewKindText(v.viewKind, assetKind ?? 'character')}</b>
                          <span>{versionText(v.versionNo)} · {idText(v.bizId)}</span>
                        </span>
                      </div>
                    ))}
                    {autoRefs.map((r) => (
                      <div className={`asset-gen-modal-ref-card${r.image ? '' : ' missing'}`} key={r.relationBizId}>
                        <span className="asset-gen-modal-ref-thumb">
                          {r.image
                            ? <ModalThumb root={ctx.projectRoot} relPath={r.image.relPath} alt={r.target.name} />
                            : <span className="asset-thumb-ph">{t('assetGenModal.refs.missingImage')}</span>}
                        </span>
                        <span className="asset-gen-modal-ref-meta">
                          <b>{r.target.name}</b>
                          <span>
                            {r.image
                              ? `${viewKindText(r.image.viewKind, 'character')} · ${idText(r.image.versionBizId)}`
                              : t('assetGenModal.refs.noAdoptedImage')}
                          </span>
                          <span>{r.source.name} → {r.target.name}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}
              {availableModels.length === 0 && <p className="asset-warn">{t('assetGenModal.noAvailableModelsHint')}</p>}
            {error && <p className="asset-warn" role="alert">{error}</p>}
          </>
        )}
      </div>
    </Dialog>
  )
}
