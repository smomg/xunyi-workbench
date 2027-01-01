/**
 * 资料中心 ·「整理创作资料」弹窗（单屏）。
 *
 * 只做四件事：
 *   1 两步说明：下载解压 → 交给 AI，生成结果一次性导入。
 *   2 包内文件清单（guide.packageContents，仅内存组装、不读盘），显示文件名与大致字数。
 *   3 主按钮「下载规范包（ZIP）」（guide.savePackage，主进程弹保存框并写盘）。
 *   4 清单 / 下载出错时显示错误信息，并可重试。
 *
 * 本组件不读文件、不碰数据库；全部通过 window.api。
 */

import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Dialog } from './ui'
import { useAppState } from './state/app-state'
import './doc-guide.css'

export interface GuideDialogProps {
  root: string
  onClose: () => void
}

type PackageFile = { name: string; chars: number }

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export default function GuideDialog({ root, onClose }: GuideDialogProps): React.JSX.Element {
  const { t, i18n } = useTranslation()
  const { notifyToast } = useAppState()
  const [files, setFiles] = useState<PackageFile[] | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  const loadFiles = useCallback((): void => {
    setFiles(null)
    setListError(null)
    void window.api.query('guide.packageContents')
      .then((next) => setFiles(next))
      .catch((e) => setListError(errText(e)))
  }, [])

  useEffect(() => { loadFiles() }, [loadFiles, i18n.language])

  const savePackage = useCallback(async (): Promise<void> => {
    setBusy(true)
    setSaveError(null)
    try {
      const r = await window.api.cmd('guide.savePackage', { root })
      if (r.path) notifyToast(i18n.t('docs.guide.downloaded', { path: r.path }), 'success')
    } catch (e) {
      setSaveError(errText(e))
    } finally {
      setBusy(false)
    }
  }, [root, notifyToast])

  return (
    <Dialog
      title={t('docs.actions.organize')}
      size="normal"
      ariaLabel={t('docs.actions.organize')}
      onClose={onClose}
      footer={<Button variant="ghost" onClick={onClose}>{t('common.close')}</Button>}
    >
      <p className="guide-subtitle">{t('docs.guide.subtitle')}</p>

      <ol className="guide-steps">
        <li>{t('docs.guide.step1')}</li>
        <li>
          {t('docs.guide.step2BeforeCode')}<code>validate.py</code>{t('docs.guide.step2AfterCode')}
        </li>
      </ol>

      <div className="guide-block">
        <div className="guide-block-head">
          <span className="guide-label">{t('docs.guide.filesLabel')}</span>
          <span className="muted guide-hint">
            {files
              ? t('docs.guide.fileCount', { count: files.length })
              : listError
                ? t('docs.guide.listFailed')
                : t('docs.guide.listLoading')}
          </span>
        </div>
        {files && (
          <ul className="guide-package-files">
            {files.map((f) => (
              <li key={f.name}>
                <span>{f.name}</span>
                <span className="muted">{t('docs.guide.chars', { chars: f.chars })}</span>
              </li>
            ))}
          </ul>
        )}
        {listError && (
          <div className="guide-error">
            <p className="err guide-hint">{t('docs.guide.loadFailed', { error: listError })}</p>
            <Button variant="secondary" size="sm" onClick={loadFiles}>{t('common.retry')}</Button>
          </div>
        )}
      </div>

      <div className="guide-block">
        <Button variant="primary" loading={busy} onClick={() => void savePackage()}>
          {t('docs.guide.download')}
        </Button>
        {saveError && (
          <div className="guide-error">
            <p className="err guide-hint">{t('docs.guide.downloadFailed', { error: saveError })}</p>
            <Button variant="secondary" size="sm" onClick={() => void savePackage()}>{t('common.retry')}</Button>
          </div>
        )}
      </div>
    </Dialog>
  )
}
