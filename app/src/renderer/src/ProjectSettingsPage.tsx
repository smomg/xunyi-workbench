/**
 * 项目设置页 —— 当前项目基本信息（只读） + 项目级「整体视觉定位」编辑。
 * 其他项目级设置本次未实现，不伪造入口。
 */

import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ProjectInfo } from '@shared/ipc-contract'
import { useProject } from './project-context'
import PageTitleBar from './PageTitleBar'
import StyleSettings from './StyleSettings'
import { useUnsavedChanges } from './unsaved'

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export default function ProjectSettingsPage(): React.JSX.Element {
  const { t } = useTranslation()
  const { root } = useProject()
  const [info, setInfo] = useState<ProjectInfo | null>(null)
  const [error, setError] = useState<string | null>(null)

  // 整体视觉定位（doc_project_info.visual_style）
  const [visualStyle, setVisualStyle] = useState('')
  const [savedStyle, setSavedStyle] = useState('')
  const [styleError, setStyleError] = useState<string | null>(null)
  const [styleNotice, setStyleNotice] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    const r = root.trim()
    if (!r) {
      setInfo(null)
      setVisualStyle('')
      setSavedStyle('')
      setError(null)
      return
    }
    try {
      const next = await window.api.query('project.info', { root: r })
      setInfo(next)
      setVisualStyle(next.visualStyle ?? '')
      setSavedStyle(next.visualStyle ?? '')
      setError(null)
    } catch (e) {
      setError(errText(e))
    }
  }, [root])

  useEffect(() => {
    setStyleError(null)
    setStyleNotice(null)
    void load()
  }, [load])

  /**
   * 保存整体视觉定位：先读 doc.detail 拿最新 updatedAt（冲突保护），
   * 再走现有 doc.update（category='project'）只改 visual_style。
   * 失败保留输入，不吞掉用户改的内容。
   */
  async function saveVisualStyle(): Promise<void> {
    const r = root.trim()
    if (!r) { setStyleError(t('projectSettings.errors.noProjectOpen')); return }
    const bizId = info?.projectBizId
    if (!bizId) {
      setStyleError(t('projectSettings.errors.noProjectInfo'))
      return
    }
    setSaving(true)
    setStyleError(null)
    setStyleNotice(null)
    try {
      const detail = await window.api.query('doc.detail', {
        root: r,
        category: 'project',
        id: bizId,
      })
      await window.api.cmd('doc.update', {
        root: r,
        category: 'project',
        bizId,
        fields: { visual_style: visualStyle },
        expectedUpdatedAt: detail.updatedAt,
      })
      await load()
      setStyleNotice(t('projectSettings.notices.visualStyleSaved'))
    } catch (e) {
      setStyleError(errText(e))
    } finally {
      setSaving(false)
    }
  }

  const styleDirty = visualStyle !== savedStyle
  const canSaveStyle = !!info?.projectBizId && !saving
  useUnsavedChanges('projectSettings', styleDirty, t('projectSettings.unsavedLabel'))

  return (
    <>
      <PageTitleBar title={t('projectSettings.title')} />
      <div className="workspace-scroll">
        <section className="card wide">
          <h2>{t('projectSettings.info.title')}</h2>
          {error ? (
            <div className="banner bad">{error}</div>
          ) : (
            <dl className="kv">
              <dt>{t('projectSettings.info.name')}</dt><dd>{info?.name || '—'}</dd>
              <dt>{t('projectSettings.info.location')}</dt><dd style={{ wordBreak: 'break-all' }}>{root || '—'}</dd>
              <dt>{t('projectSettings.info.identifier')}</dt><dd className="mono">{info?.entityId || '—'}</dd>
              <dt>{t('projectSettings.info.libraryVersion')}</dt><dd>{info ? `${info.schemaVersion} / ${info.targetVersion}` : '—'}</dd>
              <dt>{t('projectSettings.info.directoriesComplete')}</dt><dd>{info ? `${info.dirsPresent} / ${info.dirsExpected}` : '—'}</dd>
            </dl>
          )}

          <div className="project-style-edit" style={{ marginTop: 16 }}>
            <h3>{t('projectSettings.visual.title')}</h3>
            <p className="muted">
              {t('projectSettings.visual.hint')}
            </p>
            {info && !info.projectBizId && (
              <div className="banner warn">
                {t('projectSettings.visual.noProjectInfo')}
              </div>
            )}
            <textarea
              className="ui-textarea"
              rows={4}
              value={visualStyle}
              disabled={!canSaveStyle}
              placeholder={t('projectSettings.visual.placeholder')}
              aria-label={t('projectSettings.visual.title')}
              onChange={(e) => { setVisualStyle(e.target.value); setStyleError(null) }}
            />
            {styleError && <div className="banner bad">{styleError}</div>}
            {styleNotice && <div className="banner good">{styleNotice}</div>}
            <div className="row-actions">
              <button
                className="primary"
                disabled={!canSaveStyle || !styleDirty}
                onClick={() => void saveVisualStyle()}
              >
                {saving ? t('projectSettings.actions.saving') : t('projectSettings.actions.save')}
              </button>
              <button
                className="ghost"
                disabled={saving || !styleDirty}
                onClick={() => { setVisualStyle(savedStyle); setStyleError(null) }}
              >
                {t('projectSettings.actions.revert')}
              </button>
            </div>
          </div>
        </section>
        <StyleSettings />
      </div>
    </>
  )
}
