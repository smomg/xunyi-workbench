import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  AssetSummary,
  DefaultModelRefView,
  ImageModelOption,
  WorkbenchAssetRefPick,
  WorkbenchShotDetail,
} from '@shared/ipc-contract'
import { localizedId as zhId } from './display-id-text'
import { pickInitialModel } from '@shared/model-selection'
import { Button, Dialog } from './ui'
import i18n from './i18n'

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

const VIEW_KIND_KEYS: Record<string, string> = {
  portrait: 'shotGen.viewKinds.portrait',
  turnaround: 'shotGen.viewKinds.turnaround',
  closeup: 'shotGen.viewKinds.closeup',
  empty: 'shotGen.viewKinds.empty',
  angle_1: 'shotGen.viewKinds.angle_1',
  angle_2: 'shotGen.viewKinds.angle_2',
  angle_3: 'shotGen.viewKinds.angle_3',
  angle_4: 'shotGen.viewKinds.angle_4',
  angle_5: 'shotGen.viewKinds.angle_5',
  angle_6: 'shotGen.viewKinds.angle_6',
  angle_7: 'shotGen.viewKinds.angle_7',
  angle_8: 'shotGen.viewKinds.angle_8',
  angle_9: 'shotGen.viewKinds.angle_9',
  hero: 'shotGen.viewKinds.hero',
  detail: 'shotGen.viewKinds.detail',
}

function viewKindText(kind: string): string {
  const value = kind || 'portrait'
  const key = VIEW_KIND_KEYS[value]
  return key ? i18n.t(key) : value
}

function versionText(versionNo: number | undefined): string {
  const n = Number(versionNo ?? 0)
  return n > 0
    ? i18n.t('shotGen.versionLabel', { number: String(n).padStart(3, '0') })
    : i18n.t('shotGen.noVersion')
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
  const { t } = useTranslation()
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
      ['character', i18n.t('shotGen.assetType.character'), detail.characters],
      ['scene', i18n.t('shotGen.assetType.scene'), detail.scenes],
      ['prop', i18n.t('shotGen.assetType.prop'), detail.props],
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
          subtitle: dv
            ? i18n.t('shotGen.ref.typeVersion', { type: typeLabel, version: versionText(dv.versionNo) })
            : i18n.t('shotGen.ref.typeMissing', { type: typeLabel }),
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
          ? i18n.t('shotGen.ref.auto', {
            viewKind: viewKindText(r.image.viewKind),
            id: zhId(r.image.versionBizId),
          })
          : i18n.t('shotGen.ref.autoMissing'),
        relPath: r.image?.relPath ?? null,
      })
    }
    return cards
  }, [detail, assets, i18n.language])
  const missingRefs: string[] = []
  if (
    detail.characters.some((c) => c.hasImage === false)
    || (detail.autoReferences ?? []).some((r) => r.image === null)
  ) missingRefs.push(t('shotGen.assetType.character'))
  if (detail.scenes.some((s) => s.hasImage === false)) missingRefs.push(t('shotGen.assetType.scene'))
  if (detail.props.some((p) => p.hasImage === false)) missingRefs.push(t('shotGen.assetType.prop'))

  function submit(): void {
    if (!prompt.trim()) { setError(t('shotGen.errors.emptyPrompt')); return }
    if (!Number.isInteger(n) || n < 1 || n > 8) { setError(t('shotGen.errors.countRange')); return }
    if (!currentModel) { setError(t('shotGen.errors.noService')); return }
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
      title={t('shotGen.title', { label: shotLabel })}
      ariaLabel={t('shotGen.ariaLabel')}
      onClose={onClose}
      busy={busy}
      style={{ width: 'min(680px, 94vw)', maxWidth: '94vw', maxHeight: '88vh' }}
      bodyStyle={{ overflowY: 'auto', padding: '14px 18px' }}
      footer={(
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={busy} disabled={busy || !currentModel} onClick={submit}>{t('shotGen.generate')}</Button>
        </>
      )}
    >
      <div className="asset-gen-modal">
        <div className="asset-gen-modal-grid">
          <label>
            <span>{t('shotGen.fields.model')}</span>
              <select
                value={modelKey}
                disabled={busy || models.length === 0}
                onChange={(e) => { setModelKey(e.target.value); setAspectRatio('') }}
              >
              {models.length === 0 && <option value="">{t('shotGen.options.noModels')}</option>}
              {models.map((m) => (
                <option key={`${m.providerId}::${m.modelId}`} value={`${m.providerId}::${m.modelId}`}>
                  {m.providerName} · {m.modelId}
                </option>
              ))}
            </select>
            </label>
            {currentModel && currentModel.aspectRatios.length > 0 && (
              <label>
                <span>{t('shotGen.fields.aspectRatio')}</span>
                <select value={aspectRatio} disabled={busy} onChange={(e) => setAspectRatio(e.target.value)}>
                  <option value="">{t('shotGen.options.autoAspect')}</option>
                  {currentModel.aspectRatios.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </label>
            )}
            <label>
              <span>{t('shotGen.fields.size')}</span>
              <input value={size} disabled={busy} onChange={(e) => setSize(e.target.value)} placeholder={t('shotGen.placeholders.size')} />
            </label>
          <label>
            <span>{t('shotGen.fields.count')}</span>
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
          <span>{t('shotGen.fields.prompt')}</span>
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
            {t('shotGen.actions.restoreAutoPrompt')}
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
            <span>{t('shotGen.tempRefs', { count: detail.refs.length })}</span>
          </label>
        )}
        {missingRefs.length > 0 && (
          <div className="wb08-asset-warning" role="status">
            <b>{t('shotGen.missingRefsTitle', { types: missingRefs.join(' / ') })}</b>
            <span className="muted">{t('shotGen.missingRefsNote')}</span>
          </div>
        )}
        {referenceCards.length > 0 && (
          <section className="asset-gen-modal-refs" aria-label={t('shotGen.referencesAria')}>
            <div className="asset-gen-modal-refs-head"><b>{t('shotGen.referencesTitle')}</b></div>
            <div className="asset-gen-modal-refs-grid">
              {referenceCards.map((card) => (
                <div className={`asset-gen-modal-ref-card${card.relPath ? '' : ' missing'}`} key={card.key}>
                  <span className="asset-gen-modal-ref-thumb">
                    {card.relPath
                      ? <ShotThumb root={root} relPath={card.relPath} alt={card.title} />
                      : <span className="asset-thumb-ph">{t('shotGen.missingImage')}</span>}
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
