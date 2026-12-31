import { useEffect, useMemo, useState } from 'react'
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
  viewKindLabel,
  viewsFor,
} from '@shared/view-kind'
import { zhId, zhVersionLabel } from '@shared/display-id'
import { Dialog, Button } from './ui'
import type { GenImageContext } from './AssetGenPage'

const COUNTS = [1, 2, 4] as const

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
      })
      : buildAssetPromptDraft({
        assetName: detail.name || ctx.assetName,
        assetType: ctx.assetType,
        description: ctx.description,
        visualPrompt: detail.fields.visual_prompt == null ? null : String(detail.fields.visual_prompt),
        projectVisualStyle: detail.projectVisualStyle ?? null,
      })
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
    }).prompt
  }, [detail, anchorPrompt, assetKind, ctx.assetName, ctx.assetType, ctx.description, viewKind])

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
    if (!currentModel) { setError('尚未配置可用的图片生成服务'); return }
    if (!assetKind || !prompt.trim()) { setError('提示词不能为空'); return }
    if (currentModel.aspectRatios.length > 0 && !currentModel.aspectRatios.includes(aspectRatio)) {
      setError(`当前模型不支持比例 ${aspectRatio}`)
      return
    }
    if (!COUNTS.includes(count as (typeof COUNTS)[number])) { setError('生成数量只能是 1、2 或 4 张'); return }
    const seed = seedText.trim() === '' ? undefined : Number(seedText)
    if (seed !== undefined && (!Number.isInteger(seed) || seed < 0)) {
      setError('随机种子必须是非负整数')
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
      title={`生成图片 · ${ctx.assetName}`}
      ariaLabel="单资产图片生成参数"
      onClose={onClose}
      busy={busy}
      style={{ width: 'min(680px, 94vw)', maxWidth: '94vw', maxHeight: '88vh' }}
      bodyStyle={{ overflowY: 'auto', padding: '14px 18px' }}
      footer={(
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>取消</Button>
            <Button variant="primary" loading={busy} disabled={busy || loading || !currentModel} onClick={submit}>
              生成图片
          </Button>
        </>
      )}
    >
      <div className="asset-gen-modal">
        {loading && <p className="muted">正在读取资产与模型…</p>}
        {detailState === 'error' && <p className="asset-warn" role="alert">{error}</p>}
        {detailState === 'ready' && (
          <>
            <div className="asset-gen-modal-grid">
              <label>
                <span>目标视图</span>
                <select
                  value={viewKind}
                  disabled={busy}
                  onChange={(e) => {
                    setViewKind(e.target.value)
                    setAspectTouched(false)
                  }}
                >
                  {(assetKind ? viewsFor(assetKind) : []).map((v) => (
                    <option key={v.kind} value={v.kind}>{v.label}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>模型</span>
                <select value={modelKey} disabled={busy || availableModels.length === 0} onChange={(e) => changeModel(e.target.value)}>
                  {availableModels.length === 0 && <option value="">尚未配置可用模型</option>}
                  {availableModels.map((m) => (
                    <option key={`${m.providerId}::${m.modelId}`} value={`${m.providerId}::${m.modelId}`}>
                      {m.providerName} · {m.modelId}
                    </option>
                  ))}
                </select>
              </label>
              {currentModel && currentModel.aspectRatios.length > 0 && (
                <label>
                  <span>画面比例</span>
                  <select
                    value={aspectRatio}
                    disabled={busy}
                    title="未手动选择时自动跟随提示词中的比例"
                    onChange={(e) => { setAspectTouched(true); setAspectRatio(e.target.value) }}
                  >
                    {currentModel.aspectRatios.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </label>
              )}
              <label>
                <span>生成张数</span>
                <select value={count} disabled={busy} onChange={(e) => setCount(Number(e.target.value))}>
                  {COUNTS.map((c) => <option key={c} value={c}>{c} 张</option>)}
                </select>
              </label>
              {currentModel && currentModel.sizes.length > 0 && (
                <label>
                  <span>尺寸</span>
                  <select value={size} disabled={busy} onChange={(e) => setSize(e.target.value)}>
                    <option value="">自动（按比例映射）</option>
                    {currentModel.sizes.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </label>
              )}
              {currentModel && currentModel.resolutions.length > 0 && (
                <label>
                  <span>分辨率</span>
                  <select value={resolution} disabled={busy} onChange={(e) => setResolution(e.target.value)}>
                    <option value="">模型默认</option>
                    {currentModel.resolutions.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </label>
              )}
            </div>
            <label className="asset-gen-modal-prompt">
              <span>提示词</span>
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
                按当前视图重建提示词
              </button>
            </label>
            {currentModel && (
              <details className="asset-gen-modal-advanced">
                <summary>高级设置</summary>
                <div className="asset-gen-modal-grid">
                  {currentModel.supportsNegativePrompt && (
                    <label className="asset-gen-modal-wide">
                      <span>反向提示词</span>
                      <input value={negativePrompt} disabled={busy} onChange={(e) => setNegativePrompt(e.target.value)} />
                    </label>
                  )}
                  {currentModel.qualityLevels.length > 0 && (
                    <label>
                      <span>质量</span>
                      <select value={quality} disabled={busy} onChange={(e) => setQuality(e.target.value)}>
                        <option value="">模型默认</option>
                        {currentModel.qualityLevels.map((q) => <option key={q} value={q}>{q}</option>)}
                      </select>
                    </label>
                  )}
                  {currentModel.supportsSeed && (
                    <label>
                      <span>随机种子</span>
                      <input value={seedText} disabled={busy} placeholder="留空随机" onChange={(e) => setSeedText(e.target.value)} />
                    </label>
                  )}
                  {currentModel.outputFormats.length > 0 && (
                    <label>
                      <span>输出格式</span>
                      <select value={outputFormat} disabled={busy} onChange={(e) => setOutputFormat(e.target.value)}>
                        <option value="">模型默认</option>
                        {currentModel.outputFormats.map((f) => <option key={f} value={f}>{f}</option>)}
                      </select>
                    </label>
                  )}
                </div>
                </details>
              )}
              {(ownViewRefs.length > 0 || autoRefs.length > 0) && (
                <section className="asset-gen-modal-refs" aria-label="引用资产">
                  <div className="asset-gen-modal-refs-head">
                    <b>引用资产</b>
                  </div>
                  <div className="asset-gen-modal-refs-grid">
                    {ownViewRefs.map((v) => (
                      <div className="asset-gen-modal-ref-card" key={v.bizId}>
                        <span className="asset-gen-modal-ref-thumb">
                          <ModalThumb
                            root={ctx.projectRoot}
                            relPath={v.relPath}
                            alt={viewKindLabel(v.viewKind, assetKind ?? 'character')}
                          />
                        </span>
                        <span className="asset-gen-modal-ref-meta">
                          <b>{viewKindLabel(v.viewKind, assetKind ?? 'character')}</b>
                          <span>{zhVersionLabel(v.versionNo)} · {zhId(v.bizId)}</span>
                        </span>
                      </div>
                    ))}
                    {autoRefs.map((r) => (
                      <div className={`asset-gen-modal-ref-card${r.image ? '' : ' missing'}`} key={r.relationBizId}>
                        <span className="asset-gen-modal-ref-thumb">
                          {r.image
                            ? <ModalThumb root={ctx.projectRoot} relPath={r.image.relPath} alt={r.target.name} />
                            : <span className="asset-thumb-ph">缺图</span>}
                        </span>
                        <span className="asset-gen-modal-ref-meta">
                          <b>{r.target.name}</b>
                          <span>
                            {r.image
                              ? `${viewKindLabel(r.image.viewKind, 'character')} · ${zhId(r.image.versionBizId)}`
                              : '没有可用已采用图'}
                          </span>
                          <span>{r.source.name} → {r.target.name}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}
              {availableModels.length === 0 && <p className="asset-warn">请先在“模型与接口设置”中配置可用的图片模型。</p>}
            {error && <p className="asset-warn" role="alert">{error}</p>}
          </>
        )}
      </div>
    </Dialog>
  )
}
