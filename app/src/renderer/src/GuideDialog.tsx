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

  useEffect(() => { loadFiles() }, [loadFiles])

  const savePackage = useCallback(async (): Promise<void> => {
    setBusy(true)
    setSaveError(null)
    try {
      const r = await window.api.cmd('guide.savePackage', { root })
      if (r.path) notifyToast(`已下载规范包：${r.path}`, 'success')
    } catch (e) {
      setSaveError(errText(e))
    } finally {
      setBusy(false)
    }
  }, [root, notifyToast])

  return (
    <Dialog
      title="整理创作资料"
      size="normal"
      ariaLabel="整理创作资料"
      onClose={onClose}
      footer={<Button variant="ghost" onClick={onClose}>关闭</Button>}
    >
      <p className="guide-subtitle">给免费 AI 的标准规范包（v2.3.9 暂时定版）</p>

      <ol className="guide-steps">
        <li>下载并解压规范包。</li>
        <li>把 01 / 02 / 03 / 04、<code>validate.py</code> 和剧本交给 AI；生成结果一次性导入。</li>
      </ol>

      <div className="guide-block">
        <div className="guide-block-head">
          <span className="guide-label">包内文件</span>
          <span className="muted guide-hint">
            {files ? `${files.length} 个文件` : listError ? '清单读取失败' : '正在读取清单…'}
          </span>
        </div>
        {files && (
          <ul className="guide-package-files">
            {files.map((f) => (
              <li key={f.name}>
                <span>{f.name}</span>
                <span className="muted">约 {f.chars} 字</span>
              </li>
            ))}
          </ul>
        )}
        {listError && (
          <div className="guide-error">
            <p className="err guide-hint">读取包清单失败：{listError}</p>
            <Button variant="secondary" size="sm" onClick={loadFiles}>重试</Button>
          </div>
        )}
      </div>

      <div className="guide-block">
        <Button variant="primary" loading={busy} onClick={() => void savePackage()}>
          下载规范包（ZIP）
        </Button>
        {saveError && (
          <div className="guide-error">
            <p className="err guide-hint">下载失败：{saveError}</p>
            <Button variant="secondary" size="sm" onClick={() => void savePackage()}>重试</Button>
          </div>
        )}
      </div>
    </Dialog>
  )
}
