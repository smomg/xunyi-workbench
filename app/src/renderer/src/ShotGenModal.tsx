import { useEffect, useMemo, useState } from 'react'
import type {
  AssetSummary,
  DefaultModelRefView,
  ImageModelOption,
  WorkbenchAssetRefPick,
  WorkbenchShotDetail,
} from '@shared/ipc-contract'
import { viewKindLabel } from '@shared/view-kind'
import { zhId, zhVersionLabel } from '@shared/display-id'
import { pickInitialModel } from '@shared/model-selection'
import { Button, Dialog } from './ui'

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function ShotThumb({ root, relPath, alt }: { root: string; relPath: string; alt: string }): React.JSX.Element {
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
 * 分镜工作台单镜首帧生成弹窗：参数在弹窗内配置，提交后立即关闭；
 * 结果由现有待保存首帧区域展示，仍不自动采用。
 */
export default function ShotGenModal({
  root,
  shotBizId,
  shotLabel,
  initialPrompt,
  autoPrompt,
  detail,
  assets,
  assetRefs,
  onClose,
  onSubmitted,
  onSettled,
}: {
  root: string
  shotBizId: string
  shotLabel: string
  initialPrompt: string
  autoPrompt: string
  detail: WorkbenchShotDetail
  assets: AssetSummary[]
  assetRefs: WorkbenchAssetRefPick[]
  onClose: () => void
  onSubmitted: (info: { count: number }) => void
  onSettled?: (error: string | null) => void
}): React.JSX.Element {
  const [prompt, setPrompt] = useState(initialPrompt)
  const [models, setModels] = useState<ImageModelOption[]>([])
  const [modelKey, setModelKey] = useState('')
    // 尺寸默认留空：后端先按提示词里的比例（如「16:9 横屏」）映射同比例尺寸，
    // 完全没识别到比例时才用模型默认尺寸。这里填了值则始终以显式尺寸为准。
    const [size, setSize] = useState('')
    const [aspectRatio, setAspectRatio] = useState('')
  const [n, setN] = useState(1)
  const [useTempRefs, setUseTempRefs] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void Promise.all([
      window.api.query('assetGen.models'),
      window.api.query('providers.defaults').catch(() => null as { image: DefaultModelRefView | null } | null),
    ]).then(([list, defaults]) => {
      if (!alive) return
      const available = list.filter((m) => m.status === 'available')
      setModels(available)
      const picked = pickInitialModel(list, defaults?.image ?? null)
      if (picked) setModelKey(`${picked.providerId}::${picked.modelId}`)
    }).catch(() => { /* 模型清单读取失败时显示未配置 */ })
    return () => { alive = false }
  }, [])
  const currentModel = models.find((m) => `${m.providerId}::${m.modelId}` === modelKey) ?? null

  const referenceCards = useMemo(() => {
    const cards: {
      key: string
      title: string
      subtitle: string
      relPath: string | null
    }[] = []
    const seen = new Set<string>()
    const direct = [
      ['character', '角色', detail.characters],
      ['scene', '场景', detail.scenes],
      ['prop', '道具', detail.props],
    ] as const
    for (const [, typeLabel, list] of direct) {
      for (const ref of list) {
        const asset = assets.find((a) => a.assetBizId === ref.bizId)
        const dv = asset?.defaultVersion ?? null
        if (dv) {
          if (seen.has(dv.relPath)) continue
          seen.add(dv.relPath)
        }
        cards.push({
          key: `${typeLabel}:${ref.bizId}`,
          title: ref.name,
          subtitle: dv ? `${typeLabel} · ${zhVersionLabel(dv.versionNo)}` : `${typeLabel} · 缺图`,
          relPath: dv?.relPath ?? null,
        })
      }
    }
    for (const r of detail.autoReferences ?? []) {
      if (r.image) {
        if (seen.has(r.image.relPath)) continue
        seen.add(r.image.relPath)
      }
      cards.push({
        key: `auto:${r.relationBizId}`,
        title: r.target.name,
        subtitle: r.image
          ? `自动引用 · ${viewKindLabel(r.image.viewKind, 'character')} · ${zhId(r.image.versionBizId)}`
          : '自动引用 · 缺图',
        relPath: r.image?.relPath ?? null,
      })
    }
    return cards
  }, [detail, assets])
  const missingRefs: string[] = []
  if (
    detail.characters.some((c) => c.hasImage === false)
    || (detail.autoReferences ?? []).some((r) => r.image === null)
  ) missingRefs.push('角色')
  if (detail.scenes.some((s) => s.hasImage === false)) missingRefs.push('场景')
  if (detail.props.some((p) => p.hasImage === false)) missingRefs.push('道具')

  function submit(): void {
    if (!prompt.trim()) { setError('提示词不能为空'); return }
    if (!Number.isInteger(n) || n < 1 || n > 8) { setError('生成数量必须在 1–8 张之间'); return }
    if (!currentModel) { setError('尚未配置可用的图片生成服务'); return }
    setBusy(true)
    setError(null)
    try {
      const request = window.api.cmd('workbench.generateImage', {
        root,
        shotBizId,
        prompt: prompt.trim(),
          providerId: currentModel.providerId,
          modelId: currentModel.modelId,
          ...(size.trim() ? { size: size.trim() } : {}),
          ...(aspectRatio ? { aspectRatio } : {}),
          n,
        ...(assetRefs.length > 0 ? { assetRefs } : {}),
        ...(useTempRefs && detail.refs.length > 0
          ? { tempRefBizIds: detail.refs.map((r) => r.bizId) }
          : {}),
      })
      // 请求发出后立即关闭弹窗，生图在后台继续。
      onSubmitted({ count: n })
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

  return (
    <Dialog
      title={`生成首帧 · ${shotLabel}`}
      ariaLabel="单镜首帧生成参数"
      onClose={onClose}
      busy={busy}
      style={{ width: 'min(680px, 94vw)', maxWidth: '94vw', maxHeight: '88vh' }}
      bodyStyle={{ overflowY: 'auto', padding: '14px 18px' }}
      footer={(
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>取消</Button>
          <Button variant="primary" loading={busy} disabled={busy || !currentModel} onClick={submit}>生成首帧</Button>
        </>
      )}
    >
      <div className="asset-gen-modal">
        <div className="asset-gen-modal-grid">
          <label>
            <span>模型</span>
              <select
                value={modelKey}
                disabled={busy || models.length === 0}
                onChange={(e) => { setModelKey(e.target.value); setAspectRatio('') }}
              >
              {models.length === 0 && <option value="">尚未配置可用模型</option>}
              {models.map((m) => (
                <option key={`${m.providerId}::${m.modelId}`} value={`${m.providerId}::${m.modelId}`}>
                  {m.providerName} · {m.modelId}
                </option>
              ))}
            </select>
            </label>
            {currentModel && currentModel.aspectRatios.length > 0 && (
              <label>
                <span>画面比例</span>
                <select value={aspectRatio} disabled={busy} onChange={(e) => setAspectRatio(e.target.value)}>
                  <option value="">自动（按提示词比例）</option>
                  {currentModel.aspectRatios.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </label>
            )}
            <label>
              <span>尺寸</span>
              <input value={size} disabled={busy} onChange={(e) => setSize(e.target.value)} placeholder="留空自动（按提示词比例）" />
            </label>
          <label>
            <span>生成张数</span>
            <input
              type="number"
              min={1}
              max={8}
              value={n}
              disabled={busy}
              onChange={(e) => setN(Math.max(1, Number(e.target.value) || 1))}
            />
          </label>
        </div>
        <label className="asset-gen-modal-prompt">
          <span>提示词</span>
          <textarea
            rows={9}
            value={prompt}
            disabled={busy}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <button
            type="button"
            className="ghost asset-mini"
            disabled={busy || !autoPrompt}
            onClick={() => setPrompt(autoPrompt)}
          >
            恢复自动提示词
          </button>
        </label>
        {detail.refs.length > 0 && (
          <label className="wb08-temp-ref-toggle">
            <input
              type="checkbox"
              checked={useTempRefs}
              disabled={busy}
              onChange={(e) => setUseTempRefs(e.target.checked)}
            />
            <span>使用临时参考素材（{detail.refs.length} 张）</span>
          </label>
        )}
        {missingRefs.length > 0 && (
          <div className="wb08-asset-warning" role="status">
            <b>当前镜头没有可用的{missingRefs.join(' / ')}参考图</b>
            <span className="muted">不阻止生成；补充缺失的资产关联后，画面一致性会更稳定。</span>
          </div>
        )}
        {referenceCards.length > 0 && (
          <section className="asset-gen-modal-refs" aria-label="引用资产">
            <div className="asset-gen-modal-refs-head"><b>引用资产</b></div>
            <div className="asset-gen-modal-refs-grid">
              {referenceCards.map((card) => (
                <div className={`asset-gen-modal-ref-card${card.relPath ? '' : ' missing'}`} key={card.key}>
                  <span className="asset-gen-modal-ref-thumb">
                    {card.relPath
                      ? <ShotThumb root={root} relPath={card.relPath} alt={card.title} />
                      : <span className="asset-thumb-ph">缺图</span>}
                  </span>
                  <span className="asset-gen-modal-ref-meta">
                    <b>{card.title}</b>
                    <span>{card.subtitle}</span>
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}
        {error && <p className="asset-warn" role="alert">{error}</p>}
      </div>
    </Dialog>
  )
}
