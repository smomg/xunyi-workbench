/**
 * 设置 →「存储与备份」（UI-14 / 讨论20 R-002 / R-019 / R-020）。
 *
 * 默认项目位置只影响**新建**项目；缓存清理只删 `.cache`；备份/恢复走 settingsApi，
 * 页面只收集参数并展示结果。
 */

import { useCallback, useEffect, useState } from 'react'
import type {
  AppSettingsView,
  BackupCheckResultView,
  BackupEstimateView,
  BackupRecordView,
  BackupRunResultView,
  ProjectListItem,
  RestoreDiagnosticView,
  SettingsProgress,
  StorageInfoView,
} from '@shared/ipc-contract'
import { errText, formatBytes, formatTime } from './settings-format'
import { BACKUPS_DIR, projectDirOf } from '@shared/project-paths'
import { backupPathDraftDirty } from './settings-draft'
import {
  isSettingsProgress,
  SETTINGS_PROGRESS_PHASE_LABEL,
  settingsProgressKindForBusy,
  settingsProgressPercent,
} from './settings-progress'
import { usePageState } from './hooks/usePageState'
import { useUnsavedChanges } from './unsaved'
import {
  Button,
  ConfirmAction,
  Dialog,
  EmptyState,
  ErrorBlock,
  FormField,
  LoadingBlock,
  Progress,
  Select,
  TextInput,
} from './ui'
import BackupProjectPicker from './BackupProjectPicker'
import { useAppState } from './state/app-state'

const RESET_CONFIRM =
  '本操作只会删除可重新生成的缓存文件，不会删除项目原始资料、图片、视频、音频和正式生成结果。'

/** U14-02 / U14-14：备份 / 缓存清理进度。只显示主进程真实阶段与计数，不伪造百分比 */
function ProgressBlock({
  label,
  progress,
}: {
  label: string
  progress: SettingsProgress | null
}): React.JSX.Element {
  if (!progress) {
    return (
      <div aria-live="polite">
        <Progress indeterminate label={`${label}中…`} />
        <p className="st-hint" role="status">正在执行，尚未收到主进程进度（不显示百分比）。</p>
      </div>
    )
  }
  const percent = settingsProgressPercent(progress)
  const failed = progress.failed ?? 0
  const phaseLabel = SETTINGS_PROGRESS_PHASE_LABEL[progress.phase]
  return (
    <div aria-live="polite">
      <Progress
        value={percent ?? 0}
        indeterminate={percent === null}
        label={`${phaseLabel} · 已处理 ${progress.done}${progress.total !== null ? ` / ${progress.total}` : ''}`}
      />
      <p className="st-hint" role="status">
        阶段：{phaseLabel}
        {progress.total !== null ? ` · 已处理 ${progress.done} / ${progress.total}` : ` · 已处理 ${progress.done}`}
        {failed > 0 ? ` · 失败 ${failed}` : ''}
        {progress.message ? ` · ${progress.message}` : ''}
      </p>
    </div>
  )
}

/** U14-13：记录里的「备份名称」= 包目录名（路径最后一段） */
function backupNameOf(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
}

type ConfirmAsk = 'cache' | 'restore-project' | 'restore-global'

export default function StorageBackupSettings(): React.JSX.Element {
  const { notifySticky } = useAppState()
  const [settings, setSettings] = useState<AppSettingsView | null>(null)
  const [storage, setStorage] = useState<StorageInfoView | null>(null)
  const [projects, setProjects] = useState<ProjectListItem[]>([])
  const [backups, setBackups] = useState<BackupRecordView[]>([])
  const [projectPath, setProjectPath] = useState('')
  const [restorePath, setRestorePath] = useState('')
  const [restoreTarget, setRestoreTarget] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  /** U14-02 / U14-14：最近一条 settings.progress 事件（只来自主进程） */
  const [progress, setProgress] = useState<SettingsProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [confirmAsk, setConfirmAsk] = useState<ConfirmAsk | null>(null)
  /** U14-04：恢复失败时保留下来的诊断目录（`<目标>.failed-*`） */
  const [diagnostics, setDiagnostics] = useState<RestoreDiagnosticView[]>([])
  /** U14-04：待确认清理的诊断目录路径 */
  const [cleanupAsk, setCleanupAsk] = useState<string | null>(null)
  /** U14-01：备份前确认页（项目 / 目标目录 / 预估大小 / 默认包名） */
  const [backupAsk, setBackupAsk] = useState<(BackupEstimateView & {
    root: string
    targetDir: string
  }) | null>(null)
  /** U14-13：备份记录详情（manifest 校验摘要） */
  const [detailRecord, setDetailRecord] = useState<BackupRecordView | null>(null)
  const [detailCheck, setDetailCheck] = useState<BackupCheckResultView | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  /** U14-13：独立可搜索的项目选择窗 */
  const [pickerOpen, setPickerOpen] = useState(false)
  /** A-04：只有用户手填过的恢复路径才算未保存草稿（记录 / 选择器带入的不算） */
  const [restorePathEdited, setRestorePathEdited] = useState(false)
  const [restoreTargetEdited, setRestoreTargetEdited] = useState(false)
  /** U15-10：页面级加载 / 错误状态；读取失败不冒充「没有项目 / 没有备份」 */
  const page = usePageState()
  const { load: runLoad } = page
  useUnsavedChanges(
    'storageBackupRestorePaths',
    backupPathDraftDirty({ restorePath, restorePathEdited, restoreTarget, restoreTargetEdited }),
    '存储与备份（恢复路径草稿）',
  )

  const load = useCallback(async (): Promise<void> => {
    await runLoad(async () => {
      const [s, st, list, b] = await Promise.all([
        window.api.query('settings.get', {}),
        window.api.query('settings.storage', {}),
        window.api.query('registry.list', {}),
        window.api.query('backup.list', {}),
      ])
      setSettings(s)
      setStorage(st)
      setProjects(list)
      setBackups(b)
      setProjectPath((cur) => cur || list.find((p) => p.health === 'normal')?.path || '')
      return list.length + b.length
    })
  }, [runLoad])

  useEffect(() => { void load() }, [load])

  // U14-02 / U14-14：主进程推什么就显示什么；最终结果仍由调用返回值决定。
  useEffect(() => window.api.on((msg) => {
    if (msg.name !== 'settings.progress') return
    if (!isSettingsProgress(msg.payload)) return
    setProgress(msg.payload)
  }), [])

  /**
   * U14-04：只读扫描「这个恢复目标有没有留下诊断目录」。
   * 成功恢复不会留下任何目录；失败留下的 `.failed-*` 在这里列出来，由用户确认后清理。
   */
  const refreshDiagnostics = useCallback(async (targetDir: string): Promise<void> => {
    const target = targetDir.trim()
    if (!target) {
      setDiagnostics([])
      return
    }
    try {
      setDiagnostics(await window.api.query('backup.restoreDiagnostics', { targetDir: target }))
    } catch {
      // 诊断扫描失败不能影响备份 / 恢复主流程
      setDiagnostics([])
    }
  }, [])

  // 恢复目标一改就重新扫描（不自动删除任何东西）
  useEffect(() => { void refreshDiagnostics(restoreTarget) }, [restoreTarget, refreshDiagnostics])

  async function run<T>(key: string, fn: () => Promise<T>, done?: (r: T) => void): Promise<void> {
    setProgress(null)
    setBusy(key)
    setError(null)
    setNotice(null)
    try {
      const r = await fn()
      done?.(r)
    } catch (e) {
      const message = errText(e)
      setError(message)
      // UI-15 §26：备份 / 恢复 / 校验失败是**持续通知** —— 切页不消失、可手动关闭；
      // 同时在页面内保留 banner 作就地提示。同类合并，连点只累计次数。
      if (key !== 'dir') {
        const label = key.startsWith('restore')
          ? '数据恢复失败'
          : key === 'backup-project' || key === 'backup-global'
            ? '备份失败'
            : '备份校验失败'
        notifySticky(`${label}：${message}`, 'bad', { mergeKey: 'backup-failure' })
        // 与 系统 通知并存：Main 会按「系统异常通知」开关与窗口焦点再判一次，聚焦时不重复弹
        notifySystem(label, message)
      }
    } finally {
      setProgress(null)
      setBusy(null)
    }
  }

  function notifySystem(title: string, body: string): void {
    void window.api.cmd('system.notify', { kind: 'system', title, body })
      .catch(() => { /* 通知失败不影响页面与数据 */ })
  }

  async function changeDefaultDir(): Promise<void> {
    const picked = await window.api.cmd('system.pickDirectory', {
      title: '选择默认项目位置（只影响新建项目）',
      defaultPath: storage?.defaultProjectDir || undefined,
    })
    if (!picked.path) return
    await run('dir', async () => {
      const next = await window.api.cmd('settings.save', { defaultProjectDir: picked.path })
      setSettings(next)
      setStorage(await window.api.query('settings.storage', {}))
      setNotice('默认项目位置已更新；已有项目的位置不会变化。')
    })
  }

  async function resetDefaultDir(): Promise<void> {
    await run('dir', async () => {
      const next = await window.api.cmd('settings.save', { defaultProjectDir: null })
      setSettings(next)
      setStorage(await window.api.query('settings.storage', {}))
      setNotice('已恢复系统默认位置；已有项目的位置不会变化。')
    })
  }

  async function openDir(path: string | undefined): Promise<void> {
    if (!path) {
      setError('当前没有可打开的目录')
      return
    }
    try {
      const r = await window.api.cmd('system.openPath', { path })
      if (!r.ok) setError(r.error ?? '无法打开目录')
    } catch (e) {
      setError(errText(e))
    }
  }

  function cleanCache(): void {
    if (!storage) return
    setConfirmAsk('cache')
  }

  async function runCleanCache(): Promise<void> {
    await run('cache', async () => {
      const r = await window.api.cmd('storage.cleanCache', {})
      setStorage(await window.api.query('settings.storage', {}))
      setNotice(`缓存已清理：释放 ${formatBytes(r.freedBytes)}，删除 ${r.removed} 个文件${r.failed > 0 ? `，失败 ${r.failed} 个` : ''}`)
    })
  }

  /**
   * 备份结果落到界面 + 全局持续通知（U14-18 / U15-01）：
   *   · 校验失败 → 页面 banner + 持续通知（可关闭，切页不消失）
   *   · 部分一致（引用清单有缺失 / 复制期间有写入）→ 同样必须让人看到，不算「完成」
   *   · 只有一致且校验通过才是普通完成提示
   */
  function reportBackupResult(label: string, r: BackupRunResultView): void {
    if (!r.check.ok) {
      const text = `备份已生成但校验未通过：${r.check.errors.join('；')}`
      setError(text)
      notifySticky(`${label}校验未通过：${text}`, 'bad', { mergeKey: 'backup-failure' })
      return
    }
    if (r.check.consistency === 'partial') {
      const detail = r.check.warnings.join('；')
      setNotice(`${label}已生成，但只是「部分一致」：${detail}。位置：${r.record.path}`)
      notifySticky(`${label}部分一致：${detail}`, 'warning', { mergeKey: 'backup-partial' })
      return
    }
    setNotice(`${label}完成：${r.record.path}`)
  }

  /**
   * U14-01：先选目标目录，再调用主进程预估大小 / 默认包名，弹确认页后才真正执行。
   * 确认页展示项目名、项目路径、预计大小、目标目录、默认包名与「是否含全部素材」。
   */
  async function backupProject(): Promise<void> {
    if (!projectPath) {
      setError('请先选择要备份的项目')
      return
    }
    // 默认落到项目内 `backups/`（用户仍可在对话框里换到别处）
    const defaultPath = projectDirOf(projectPath, BACKUPS_DIR)
    const picked = await window.api.cmd('system.pickDirectory', {
      title: '选择项目备份目标目录',
      ...(defaultPath ? { defaultPath } : {}),
    })
    if (!picked.path) return
    try {
      const estimate = await window.api.query('backup.estimate', { root: projectPath })
      setBackupAsk({ ...estimate, root: projectPath, targetDir: picked.path })
    } catch (e) {
      setError(`无法预估备份大小：${errText(e)}`)
    }
  }

  async function runBackupProject(): Promise<void> {
    const ask = backupAsk
    if (!ask) return
    setBackupAsk(null)
    await run('backup-project', async () => {
      const r = await window.api.cmd('backup.createProject', { root: ask.root, targetDir: ask.targetDir })
      setBackups(await window.api.query('backup.list', {}))
      setStorage(await window.api.query('settings.storage', {}))
      setRestorePath(r.record.path)
      setRestorePathEdited(false)
      reportBackupResult('项目备份', r)
    })
  }

  /** U14-03：恢复目标用目录选择器（选择父目录 + 备份包默认名称），并提示冲突 */
  async function pickRestoreTarget(): Promise<void> {
    const picked = await window.api.cmd('system.pickDirectory', {
      title: '选择恢复目标的父目录',
      defaultPath: restoreTarget.trim() || undefined,
    })
    if (!picked.path) return
    const backupName = restorePath.trim()
      ? restorePath.trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '恢复项目'
      : '恢复项目'
    const target = `${picked.path.replace(/[\\/]+$/, '')}\\${backupName}`
    setRestoreTarget(target)
    setRestoreTargetEdited(false)
  }

  async function backupGlobal(): Promise<void> {
    const picked = await window.api.cmd('system.pickDirectory', {
      title: '选择全局数据备份目标目录',
      defaultPath: settings?.defaultProjectDir || undefined,
    })
    if (!picked.path) return
    const targetDir = picked.path
    await run('backup-global', async () => {
      const r = await window.api.cmd('backup.createGlobal', { targetDir })
      setBackups(await window.api.query('backup.list', {}))
      setStorage(await window.api.query('settings.storage', {}))
      reportBackupResult('全局数据备份', r)
    })
  }

  async function checkOne(path: string): Promise<void> {
    await run('check', async () => {
      const r = await window.api.query('backup.check', { path })
      if (r.ok) {
        const tail = r.consistency === 'partial' ? `；部分一致：${r.warnings.join('；')}` : ''
        setNotice(`备份校验通过：${r.fileCount} 个文件，数据库完整性 ${r.databaseOk ? 'ok' : '异常'}，格式版本 ${r.formatVersion}${tail}`)
        if (r.consistency === 'partial') {
          notifySticky(`备份部分一致：${r.warnings.join('；')}`, 'warning', { mergeKey: 'backup-partial' })
        }
      } else {
        const text = `备份校验失败：${r.errors.join('；')}`
        setError(text)
        notifySticky(text, 'bad', { mergeKey: 'backup-failure' })
      }
    })
  }

  /** U14-13：查看备份详情（manifest 摘要 + 本次校验结果） */
  async function openBackupDetail(record: BackupRecordView): Promise<void> {
    setDetailRecord(record)
    setDetailCheck(null)
    setDetailLoading(true)
    try {
      setDetailCheck(await window.api.query('backup.check', { path: record.path }))
    } catch (e) {
      setError(`读取备份详情失败：${errText(e)}`)
    } finally {
      setDetailLoading(false)
    }
  }

  function restoreProject(): void {
    if (!restorePath.trim() || !restoreTarget.trim()) {
      setError('恢复项目需要填写备份包路径和新的目标目录')
      return
    }
    setConfirmAsk('restore-project')
  }

  async function runRestoreProject(): Promise<void> {
    await run('restore', async () => {
      const r = await window.api.cmd('backup.restoreProject', {
        backupPath: restorePath.trim(),
        targetDir: restoreTarget.trim(),
      })
      setProjects(await window.api.query('registry.list', {}))
      setRestorePathEdited(false)
      setRestoreTargetEdited(false)
      setNotice(`${r.message}（${r.restoredFiles} 个文件，目标 ${r.targetPath}）`)
    })
    // 成功时这里应当是空列表；失败时列出保留下来的诊断目录（不自动删）
    await refreshDiagnostics(restoreTarget)
  }

  /**
   * U14-04：用户确认后清理诊断目录。
   * 主进程还会再校验目录名与 manifest —— 有效备份包不会被删。
   */
  async function cleanupDiagnostic(path: string): Promise<void> {
    setCleanupAsk(null)
    setBusy('cleanup')
    setError(null)
    setNotice(null)
    try {
      const r = await window.api.cmd('backup.cleanupDiagnostics', { path })
      await refreshDiagnostics(restoreTarget)
      setNotice(r.removed ? `诊断目录已清理：${r.path}` : `诊断目录已不存在：${r.path}`)
    } catch (e) {
      setError(`清理诊断目录失败：${errText(e)}`)
    } finally {
      setBusy(null)
    }
  }

  function restoreGlobal(): void {
    if (!restorePath.trim()) {
      setError('请先填写全局数据备份包路径')
      return
    }
    setConfirmAsk('restore-global')
  }

  async function runRestoreGlobal(): Promise<void> {
    await run('restore-global', async () => {
      const r = await window.api.cmd('backup.restoreGlobal', { backupPath: restorePath.trim() })
      setRestorePathEdited(false)
      setNotice(`${r.message}（目标 ${r.targetPath}）`)
      await load()
    })
  }

  async function runConfirm(): Promise<void> {
    const ask = confirmAsk
    if (!ask) return
    setConfirmAsk(null)
    if (ask === 'cache') await runCleanCache()
    else if (ask === 'restore-project') await runRestoreProject()
    else await runRestoreGlobal()
  }

  if (!storage || !settings) {
    if (page.phase === 'error') {
      return (
        <div className="settings-panel">
          <ErrorBlock
            kind="database"
            title="存储信息读取失败"
            description={page.error ?? '请重试；读取失败不代表项目和备份为空。'}
            action={<Button variant="ghost" onClick={() => void load()}>重试</Button>}
          />
        </div>
      )
    }
    return (
      <div className="settings-panel">
        <LoadingBlock message="正在统计存储空间…" />
      </div>
    )
  }

  const normalProjects = projects.filter((p) => p.health === 'normal')
  const effectiveDefault = settings.defaultProjectDir || settings.documentsDefaultDir
  const busyProgressKind = settingsProgressKindForBusy(busy)
  const activeProgress = progress && busyProgressKind === progress.kind ? progress : null

  return (
    <div className="settings-panel">
      {(error ?? page.error) && <div className="st-banner bad" role="alert">{error ?? page.error}</div>}
      {notice && <div className="st-banner good">{notice}</div>}

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">默认项目位置</h2>
        </div>
        <div className="st-card">
          <div className="st-row">
            <span className="st-row-label">当前默认目录</span>
            <span className="st-value st-mono">{effectiveDefault || '未设置'}</span>
            <span className="st-tag">{settings.defaultProjectDirIsCustom ? '自定义' : '系统默认'}</span>
          </div>
          <div className="st-row">
            <span className="st-row-label">所在磁盘剩余</span>
            <span className="st-value">
              {storage.disk ? `${formatBytes(storage.disk.freeBytes)} / ${formatBytes(storage.disk.totalBytes)}` : '无法读取'}
            </span>
          </div>
          <div className="st-row">
            <Button variant="primary" disabled={busy !== null} onClick={() => void changeDefaultDir()}>
              修改位置
            </Button>
            <Button disabled={!effectiveDefault} onClick={() => void openDir(effectiveDefault)}>
              打开文件夹
            </Button>
            <Button disabled={busy !== null || !settings.defaultProjectDirIsCustom} onClick={() => void resetDefaultDir()}>
              恢复默认位置
            </Button>
          </div>
          <p className="st-hint">
            依据 R-002：修改默认项目位置<b>只影响之后新建的项目</b>，不会移动或改名已有项目。
            已有项目的实际位置以项目自身记录为准。
          </p>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">存储空间</h2>
          <span className="st-card-sub">按实际文件统计，不使用估算值</span>
        </div>
        <div className="st-card">
          <table className="st-table">
            <thead>
              <tr><th style={{ width: 180 }}>类别</th><th>占用</th></tr>
            </thead>
            <tbody>
              {storage.usage.map((row) => (
                <tr key={row.key}>
                  <td>{row.label}</td>
                  <td>{formatBytes(row.bytes)}</td>
                </tr>
              ))}
              <tr>
                <td><b>软件数据总占用</b></td>
                <td><b>{formatBytes(storage.totalBytes)}</b></td>
              </tr>
            </tbody>
          </table>
          {storage.disk && (
            <p className="st-hint">
              磁盘总容量 {formatBytes(storage.disk.totalBytes)}，剩余 {formatBytes(storage.disk.freeBytes)}。
              空间不足只会警告，不会自动删除任何文件。
            </p>
          )}
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">缓存管理</h2>
          <span className="st-card-sub">可重建缓存</span>
        </div>
        <div className="st-card">
          <div className="st-row">
            <span className="st-row-label">缓存总量</span>
            <span className="st-value">{formatBytes(storage.cache.totalBytes)}</span>
            <span className="st-card-sub">{storage.cache.fileCount} 个文件</span>
          </div>
          <div className="st-row">
            <span className="st-row-label">图片缩略图</span><span className="st-value">{formatBytes(storage.cache.imageBytes)}</span>
          </div>
          <div className="st-row">
            <span className="st-row-label">视频预览</span><span className="st-value">{formatBytes(storage.cache.videoBytes)}</span>
          </div>
          <div className="st-row">
            <span className="st-row-label">临时文件</span><span className="st-value">{formatBytes(storage.cache.tempBytes)}</span>
          </div>
          <div className="st-row">
            <Button variant="primary" loading={busy === 'cache'} disabled={busy !== null} onClick={() => void cleanCache()}>
              清理缓存
            </Button>
            <span className="st-card-sub">预计可释放 {formatBytes(storage.cache.totalBytes)}</span>
          </div>
          {busy === 'cache' && <ProgressBlock label="缓存清理" progress={activeProgress} />}
          <p className="st-hint">
            只删除可重新生成的缓存文件（<span className="st-mono">.cache/</span>），
            不会删除项目原始资料、图片、视频、音频和正式生成结果。
          </p>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">项目备份</h2>
          <span className="st-card-sub">完整项目：数据库 + 正式素材 + 项目配置</span>
        </div>
        <div className="st-card">
          <div className="st-row">
            <span className="st-row-label">选择项目</span>
            <Select
              style={{ maxWidth: 460 }}
              value={projectPath}
              aria-label="选择要备份的项目"
              options={[
                { value: '', label: '请选择项目' },
                ...normalProjects.map((p) => ({ value: p.path, label: `${p.name} · ${p.path}` })),
              ]}
              onChange={(e) => setProjectPath(e.target.value)}
            />
            <Button onClick={() => setPickerOpen(true)} disabled={busy !== null}>
              搜索选择项目
            </Button>
            <Button variant="primary" loading={busy === 'backup-project'} disabled={busy !== null || !projectPath} onClick={() => void backupProject()}>
              选择目录并备份
            </Button>
          </div>
          {normalProjects.length === 0 && <p className="st-hint">当前没有可备份的项目。</p>}
          {busy === 'backup-project' && (
            <>
              <ProgressBlock label="项目备份" progress={activeProgress} />
              <p className="st-hint" role="status">
                备份执行中：检查项目 → 数据库快照 → 复制文件 → 清单与校验。完成前不会出现在备份记录里。
              </p>
            </>
          )}
          <p className="st-hint">
            数据库使用 <b>SQLite Backup API</b> 生成一致性快照（R-020），不直接复制正在写入的
            <span className="st-mono"> project.db</span>。备份包不含 接口密钥、系统 安全凭据或可重建缓存。
            未通过校验的备份不会标记为有效。
          </p>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">全局数据备份</h2>
        </div>
        <div className="st-card">
          <p className="st-hint" style={{ marginTop: 0 }}>
            范围：全局项目索引（app.db）、应用设置、服务商配置元数据。不包含 接口密钥、系统 安全凭据、
            项目数据库、项目媒体文件或缓存（R-019）。
          </p>
          <Button variant="primary" loading={busy === 'backup-global'} disabled={busy !== null} onClick={() => void backupGlobal()}>
            创建全局备份
          </Button>
          {busy === 'backup-global' && <ProgressBlock label="全局数据备份" progress={activeProgress} />}
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">数据恢复</h2>
          <span className="st-card-sub">先校验，失败不覆盖</span>
        </div>
        <div className="st-card">
          <FormField label="备份包路径" htmlFor="restore-path">
            <TextInput
              id="restore-path"
              className="st-mono"
              placeholder="选择备份记录或粘贴备份目录"
              value={restorePath}
              onChange={(e) => {
                setRestorePath(e.target.value)
                setRestorePathEdited(e.target.value.trim() !== '')
              }}
            />
          </FormField>
          <div className="st-row">
            <Button loading={busy === 'check'} disabled={busy !== null || !restorePath.trim()} onClick={() => void checkOne(restorePath.trim())}>
              校验备份
            </Button>
          </div>
          <FormField label="恢复项目到新目录" htmlFor="restore-target">
            <div className="st-row">
              <TextInput
                id="restore-target"
                className="st-mono"
                style={{ flex: '1 1 320px' }}
                placeholder="必须是尚不存在的目录；可先选父目录"
                value={restoreTarget}
                onChange={(e) => {
                  setRestoreTarget(e.target.value)
                  setRestoreTargetEdited(e.target.value.trim() !== '')
                }}
              />
              <Button onClick={() => void pickRestoreTarget()} disabled={busy !== null}>
                选择目标位置
              </Button>
            </div>
          </FormField>
          <div className="st-row">
            <Button variant="primary" loading={busy === 'restore'} disabled={busy !== null} onClick={() => void restoreProject()}>
              恢复项目备份
            </Button>
            <Button loading={busy === 'restore-global'} disabled={busy !== null} onClick={() => void restoreGlobal()}>
              恢复全局数据备份
            </Button>
          </div>
          <p className="st-hint">
            恢复属高风险操作。恢复前检查格式版本、数据库完整性和每个文件的校验值；
            校验失败不创建、不覆盖目标。V1.0 不提供直接覆盖已有项目的恢复选项。
          </p>
          {diagnostics.length > 0 && (
            <div className="st-banner warn" role="status">
              <div>
                上次恢复没有完成：源备份包没有被改动，半成品目录作为诊断现场保留下来
                （里面没有 manifest.json，不是有效备份）。确认不再需要后再清理。
              </div>
              <div className="st-diagnostic-list">
                {diagnostics.map((d) => (
                  <div className="st-diagnostic-row" key={d.path}>
                    <span className="st-diagnostic-path st-mono">{d.path}</span>
                    <span className="st-card-sub">{formatTime(d.createdAt)} · {formatBytes(d.sizeBytes)}</span>
                    <Button size="sm" onClick={() => void openDir(d.path)}>打开目录</Button>
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={busy !== null}
                      onClick={() => setCleanupAsk(d.path)}
                    >
                      清理诊断目录
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">备份记录</h2>
          <span className="st-card-sub">记录不能替代文件存在性证明，使用前会重新校验</span>
        </div>
        <div className="st-card">
          {backups.length === 0 ? (
            <EmptyState title="当前没有备份记录。" />
          ) : (
            <div className="st-scroll-y">
              <table className="st-table">
                <thead>
                  <tr>
                    <th>类型</th><th>备份名称</th><th>项目</th><th>备份时间</th><th>大小</th><th>校验状态</th><th>位置</th><th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {backups.map((b) => (
                    <tr key={b.id}>
                      <td>{b.kind === 'project' ? '项目备份' : '全局备份'}</td>
                      <td className="st-mono" style={{ maxWidth: 220, overflowWrap: 'anywhere' }}>{backupNameOf(b.path)}</td>
                      <td>{b.projectName ?? '—'}</td>
                      <td>{formatTime(b.createdAt)}</td>
                      <td>{formatBytes(b.sizeBytes)}</td>
                      <td>
                        <span className={`st-tag ${b.verifyStatus === 'valid' ? 'ok' : b.verifyStatus === 'invalid' ? 'bad' : b.verifyStatus === 'partial' ? 'warn' : ''}`}>
                          {b.verifyStatus === 'valid' ? '有效' : b.verifyStatus === 'invalid' ? '无效' : b.verifyStatus === 'partial' ? '部分一致' : '未知'}
                        </span>
                      </td>
                      <td className="st-mono" style={{ maxWidth: 320, overflowWrap: 'anywhere' }}>{b.path}</td>
                      <td>
                        <div className="st-actions">
                          <Button size="sm" onClick={() => void openBackupDetail(b)}>详情</Button>
                          <Button size="sm" onClick={() => void checkOne(b.path)}>校验</Button>
                          <Button size="sm" onClick={() => void openDir(b.path)}>打开位置</Button>
                          <Button
                            size="sm"
                            onClick={() => {
                              setRestorePath(b.path)
                              setRestorePathEdited(false)
                            }}
                          >
                            用作恢复源
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {pickerOpen && (
        <BackupProjectPicker
          projects={normalProjects}
          selectedPath={projectPath}
          onCancel={() => setPickerOpen(false)}
          onConfirm={(path) => {
            setProjectPath(path)
            setPickerOpen(false)
          }}
        />
      )}

      {cleanupAsk && (
        <ConfirmAction
          open
          danger
          ariaLabel="确认清理恢复诊断目录"
          title="清理恢复诊断目录？"
          description="只删除这次恢复失败时保留下来的半成品目录；源备份包与项目数据都不动。"
          details={(
            <>
              <p className="st-mono" style={{ overflowWrap: 'anywhere' }}>{cleanupAsk}</p>
              <p>
                目录里有数据库副本和已经复制过来的文件，没有 manifest.json —— 它不是有效备份，
                不能用来恢复项目。主进程会再校验一次目录名与 manifest，确属有效备份会直接拒绝。
              </p>
              <p>清理后无法再据此排查这次恢复失败的原因；源备份包随时可以重新尝试恢复。</p>
            </>
          )}
          confirmLabel="确认清理"
          busy={busy === 'cleanup'}
          onCancel={() => setCleanupAsk(null)}
          onConfirm={() => void cleanupDiagnostic(cleanupAsk)}
        />
      )}

      {detailRecord && (
        <Dialog
          title="备份详情"
          size="normal"
          ariaLabel="备份详情"
          onClose={() => { setDetailRecord(null); setDetailCheck(null) }}
          footer={<Button onClick={() => { setDetailRecord(null); setDetailCheck(null) }}>关闭</Button>}
        >
          <div className="st-row"><span className="st-row-label">备份名称</span><span className="st-value st-mono">{backupNameOf(detailRecord.path)}</span></div>
          <div className="st-row"><span className="st-row-label">类型</span><span className="st-value">{detailRecord.kind === 'project' ? '项目备份' : '全局备份'}</span></div>
          <div className="st-row"><span className="st-row-label">项目</span><span className="st-value">{detailRecord.projectName ?? '—'}</span></div>
          <div className="st-row"><span className="st-row-label">项目路径</span><span className="st-value st-mono">{detailRecord.projectPath ?? '—'}</span></div>
          <div className="st-row"><span className="st-row-label">备份时间</span><span className="st-value">{formatTime(detailRecord.createdAt)}</span></div>
          <div className="st-row"><span className="st-row-label">大小</span><span className="st-value">{formatBytes(detailRecord.sizeBytes)}</span></div>
          <div className="st-row"><span className="st-row-label">格式版本</span><span className="st-value">{detailRecord.formatVersion}</span></div>
          <div className="st-row"><span className="st-row-label">包位置</span><span className="st-value st-mono" style={{ overflowWrap: 'anywhere' }}>{detailRecord.path}</span></div>
          <div className="st-row">
            <span className="st-row-label">完整性</span>
            <span className="st-value">
              {detailLoading
                ? '正在校验…'
                : detailCheck
                  ? (detailCheck.ok ? '通过' : '未通过') +
                    ` · ${detailCheck.fileCount} 个文件 · 数据库 ${detailCheck.databaseOk ? 'ok' : '异常'}`
                  : '未校验'}
            </span>
          </div>
          {detailCheck && !detailCheck.ok && (
            <p className="st-banner bad" style={{ marginTop: 8 }}>{detailCheck.errors.join('；')}</p>
          )}
          {detailCheck && detailCheck.consistency === 'partial' && (
            <p className="st-banner warn" style={{ marginTop: 8 }}>部分一致：{detailCheck.warnings.join('；')}</p>
          )}
        </Dialog>
      )}

      {backupAsk && (
        <ConfirmAction
          open
          ariaLabel="确认项目备份"
          title="确认项目备份？"
          description="备份会复制项目数据库与正式素材，不会修改原项目。"
          details={(
            <>
              <p>项目名称：<b>{backupAsk.projectName}</b></p>
              <p className="st-mono" style={{ overflowWrap: 'anywhere' }}>项目路径：{backupAsk.root}</p>
              <p className="st-mono" style={{ overflowWrap: 'anywhere' }}>目标目录：{backupAsk.targetDir}</p>
              <p>预计大小：{formatBytes(backupAsk.bytes)}（{backupAsk.fileCount} 个文件，不含缓存）</p>
              <p>默认备份包名：<span className="st-mono">{backupAsk.suggestedName}</span></p>
              <p>包含全部素材：是（数据库 + 正式素材 + 项目配置；不含 .cache 与凭据）。</p>
            </>
          )}
          confirmLabel="开始备份"
          busy={busy === 'backup-project'}
          onCancel={() => setBackupAsk(null)}
          onConfirm={() => void runBackupProject()}
        />
      )}

      {confirmAsk && storage && (
        <ConfirmAction
          open
          danger
          ariaLabel="确认高风险操作"
          title={confirmAsk === 'cache' ? '清理缓存？' : confirmAsk === 'restore-project' ? '恢复项目备份？' : '恢复全局数据？'}
          description={confirmAsk === 'cache'
            ? RESET_CONFIRM
            : confirmAsk === 'restore-project'
              ? '恢复会把备份包还原到新目录：'
              : '全局数据恢复会先校验备份包；校验失败不会覆盖当前数据。'}
          details={confirmAsk === 'cache' ? (
            <p>预计可释放：{formatBytes(storage.cache.totalBytes)}（{storage.cache.fileCount} 个文件）。</p>
          ) : confirmAsk === 'restore-project' ? (
            <>
              <p className="st-mono" style={{ overflowWrap: 'anywhere' }}>{restoreTarget}</p>
              <p>
                恢复前会先校验格式、数据库完整性和文件校验值；校验失败不会创建或覆盖任何目标。
                V1.0 不提供直接覆盖已有项目的恢复选项。
              </p>
            </>
          ) : (
            <>
              <p>恢复前会自动创建当前全局数据快照；接口密钥 与 系统 凭据不随全局备份恢复。</p>
            </>
          )}
          confirmLabel="确认执行"
          busy={busy !== null}
          onCancel={() => setConfirmAsk(null)}
          onConfirm={() => void runConfirm()}
        />
      )}
    </div>
  )
}
