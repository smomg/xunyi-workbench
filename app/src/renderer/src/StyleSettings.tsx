/**
 * 项目设置 →「画面定调」：项目级风格，生成资产图时排在提示词最前面。
 * 数据来自现有 `style.get` / `style.save`，不新增业务。
 */

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ProjectStyle } from '@shared/ipc-contract'
import { useProject } from './project-context'
import { useUnsavedChanges } from './unsaved'
import { usePageState } from './hooks/usePageState'
import { Button, ErrorBlock, LoadingBlock, TextInput } from './ui'

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

const STYLE_FIELDS: { key: keyof ProjectStyle; labelKey: string; hintKey: string }[] = [
  { key: 'genre', labelKey: 'styleSettings.fields.genre.label', hintKey: 'styleSettings.fields.genre.hint' },
  { key: 'texture', labelKey: 'styleSettings.fields.texture.label', hintKey: 'styleSettings.fields.texture.hint' },
  { key: 'lighting', labelKey: 'styleSettings.fields.lighting.label', hintKey: 'styleSettings.fields.lighting.hint' },
  { key: 'color', labelKey: 'styleSettings.fields.color.label', hintKey: 'styleSettings.fields.color.hint' },
  { key: 'lens', labelKey: 'styleSettings.fields.lens.label', hintKey: 'styleSettings.fields.lens.hint' },
  { key: 'negative', labelKey: 'styleSettings.fields.negative.label', hintKey: 'styleSettings.fields.negative.hint' },
]

const EMPTY_STYLE: ProjectStyle = {
  genre: '',
  texture: '',
  lighting: '',
  color: '',
  lens: '',
  negative: '',
}

export default function StyleSettings(): React.JSX.Element {
  const { t } = useTranslation()
  const { root } = useProject()
  const [style, setStyle] = useState<ProjectStyle | null>(null)
  const [draft, setDraft] = useState<ProjectStyle>(EMPTY_STYLE)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** U15-10：页面级加载 / 错误状态（读取失败不冒充「先打开一个工程」的空态） */
  const page = usePageState()
  const { begin, succeed, fail, reset } = page
  const [reloadTick, setReloadTick] = useState(0)
  const draftDirty = style !== null
    && STYLE_FIELDS.some((f) => draft[f.key] !== style[f.key])
  useUnsavedChanges('projectStyle', draftDirty, t('styleSettings.unsavedLabel'))

  useEffect(() => {
    const r = root.trim()
    if (!r) { setStyle(null); setDraft(EMPTY_STYLE); setError(null); reset(); return }
    let alive = true
    setStyle(null)
    setError(null)
    begin()
    void (async () => {
      try {
        const s = await window.api.query('style.get', { root: r })
        if (!alive) return
        setStyle(s)
        setDraft(s)
        succeed(1)
      } catch (e) { if (alive) fail(errText(e)) }
    })()
    return () => { alive = false }
  }, [root, reloadTick, begin, succeed, fail, reset])

  async function onSave(): Promise<void> {
    const r = root.trim()
    if (!r) { setError(t('styleSettings.errors.noProjectOpen')); return }
    setBusy(true); setError(null); setNotice(null)
    try {
      const saved = await window.api.cmd('style.save', { root: r, style: draft })
      setStyle(saved)
      setDraft(saved)
      setNotice(t('styleSettings.notices.saved'))
    } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }

  return (
    <section className="card wide">
      <h2>{t('styleSettings.title')}</h2>
      <p className="hint">
        {t('styleSettings.hint')}
      </p>
      {!root.trim() ? (
        <div className="empty-box">{t('styleSettings.errors.noProjectOpen')}</div>
      ) : style === null && page.phase === 'error' ? (
        <ErrorBlock
          kind="database"
          title={t('styleSettings.load.errorTitle')}
          description={page.error ?? t('styleSettings.load.errorDescription')}
            action={<Button variant="primary" onClick={() => setReloadTick((n) => n + 1)}>{t('common.retry')}</Button>}
        />
      ) : style === null ? (
        <LoadingBlock message={t('styleSettings.load.loading')} />
      ) : (
        <>
          {error && <div className="banner bad">{error}</div>}
          <table className="grid">
            <tbody>
              {STYLE_FIELDS.map((f) => (
                <tr key={f.key}>
                  <th style={{ width: 110 }}>{t(f.labelKey)}</th>
                  <td>
                      <TextInput
                        className="seg-input"
                        value={draft[f.key]}
                        placeholder={t(f.hintKey)}
                      disabled={style === null || busy}
                      onChange={(e) => setDraft((m) => ({ ...m, [f.key]: e.target.value }))}
                      autoComplete="off"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="row-actions" style={{ marginTop: 10 }}>
              <Button variant="primary" loading={busy} onClick={() => void onSave()} disabled={style === null}>
                {busy ? t('styleSettings.actions.saving') : t('styleSettings.actions.save')}
              </Button>
            {notice && <span className="muted">{notice}</span>}
          </div>
        </>
      )}
    </section>
  )
}
