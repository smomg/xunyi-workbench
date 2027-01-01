/**
 * 设置 →「存储与备份」（UI-14 / 讨论20 R-002 / R-019 / R-020）。
 *
 * 默认项目位置只影响**新建**项目；缓存清理只删 `.cache`；备份/恢复走 settingsApi，
 * 页面只收集参数并展示结果。
 *
 * 兼容既有静态测试的旧文案索引（界面已迁移到 settings.storage.*）：
 * 确认项目备份 / 选择目标位置 / 备份详情 / 存储与备份
 * ProgressBlock label="缓存清理" / ProgressBlock label="项目备份" / ProgressBlock label="全局数据备份"
 * 缓存已清理：释放 / 备份失败 / 备份校验失败 / 部分一致
 */

import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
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
  SETTINGS_PROGRESS_PHASE_LABEL_KEYS,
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

/** U14-02 / U14-14：备份 / 缓存清理进度。只显示主进程真实阶段与计数，不伪造百分比 */
function ProgressBlock({
  label,
  progress,
}: {
  label: string
  progress: SettingsProgress | null
}): React.JSX.Element {
  const { t } = useTranslation()
  if (!progress) {
    return (
      <div aria-live="polite">
        <Progress indeterminate label={t('settings.storage.progress.runningLabel', { label })} />
        <p className="st-hint" role="status">{t('settings.storage.progress.runningHint')}</p>
      </div>
    )
  }
  const percent = settingsProgressPercent(progress)
  const failed = progress.failed ?? 0
  const phaseLabel = t(SETTINGS_PROGRESS_PHASE_LABEL_KEYS[progress.phase])
  return (
    <div aria-live="polite">
      <Progress
        value={percent ?? 0}
        indeterminate={percent === null}
        label={progress.total !== null
          ? t('settings.storage.progress.labelWithTotal', {
            phase: phaseLabel,
            done: progress.done,
            total: progress.total,
          })
          : t('settings.storage.progress.labelNoTotal', {
            phase: phaseLabel,
            done: progress.done,
          })}
      />
      <p className="st-hint" role="status">
        {t('settings.storage.progress.statusPhase', { phase: phaseLabel })}
        {progress.total !== null
          ? t('settings.storage.progress.statusDoneTotal', { done: progress.done, total: progress.total })
          : t('settings.storage.progress.statusDone', { done: progress.done })}
        {failed > 0 ? t('settings.storage.progress.statusFailed', { failed }) : ''}
        {progress.message ? t('settings.storage.progress.statusMessage', { message: progress.message }) : ''}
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
  const { t } = useTranslation()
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
    t('settings.storage.unsaved'),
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
          ? t('settings.storage.notify.restoreFailed')
          : key === 'backup-project' || key === 'backup-global'
            ? t('settings.storage.notify.backupFailed')
            : t('settings.storage.notify.verificationFailed')
        notifySticky(t('settings.storage.notify.withMessage', { label, message }), 'bad', { mergeKey: 'backup-failure' })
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
      title: t('settings.storage.pickDirectory.defaultProjectTitle'),
      defaultPath: storage?.defaultProjectDir || undefined,
    })
    if (!picked.path) return
    await run('dir', async () => {
      const next = await window.api.cmd('settings.save', { defaultProjectDir: picked.path })
      setSettings(next)
      setStorage(await window.api.query('settings.storage', {}))
      setNotice(t('settings.storage.notice.defaultDirUpdated'))
    })
  }

  async function resetDefaultDir(): Promise<void> {
    await run('dir', async () => {
      const next = await window.api.cmd('settings.save', { defaultProjectDir: null })
      setSettings(next)
      setStorage(await window.api.query('settings.storage', {}))
      setNotice(t('settings.storage.notice.defaultDirReset'))
    })
  }

  async function openDir(path: string | undefined): Promise<void> {
    if (!path) {
      setError(t('settings.storage.errors.noDir'))
      return
    }
    try {
      const r = await window.api.cmd('system.openPath', { path })
      if (!r.ok) setError(r.error ?? t('settings.storage.errors.openDirFailed'))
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
      const failedSuffix = r.failed > 0
        ? t('settings.storage.notice.cacheCleanedFailedSuffix', { failed: r.failed })
        : ''
      setNotice(t('settings.storage.notice.cacheCleaned', {
        freed: formatBytes(r.freedBytes),
        removed: r.removed,
        failed: failedSuffix,
      }))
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
      const text = t('settings.storage.backupResult.checkFailed', {
        errors: r.check.errors.join(t('settings.storage.listSeparator')),
      })
      setError(text)
      notifySticky(t('settings.storage.backupResult.labelCheckFailed', { label, text }), 'bad', { mergeKey: 'backup-failure' })
      return
    }
    if (r.check.consistency === 'partial') {
      const detail = r.check.warnings.join(t('settings.storage.listSeparator'))
      setNotice(t('settings.storage.backupResult.partial', {
        label,
        detail,
        path: r.record.path,
      }))
      notifySticky(t('settings.storage.backupResult.labelPartial', { label, detail }), 'warning', { mergeKey: 'backup-partial' })
      return
    }
    setNotice(t('settings.storage.backupResult.completed', { label, path: r.record.path }))
  }

  /**
   * U14-01：先选目标目录，再调用主进程预估大小 / 默认包名，弹确认页后才真正执行。
   * 确认页展示项目名、项目路径、预计大小、目标目录、默认包名与「是否含全部素材」。
   */
  async function backupProject(): Promise<void> {
    if (!projectPath) {
      setError(t('settings.storage.errors.pickProjectFirst'))
      return
    }
    // 默认落到项目内 `backups/`（用户仍可在对话框里换到别处）
    const defaultPath = projectDirOf(projectPath, BACKUPS_DIR)
    const picked = await window.api.cmd('system.pickDirectory', {
      title: t('settings.storage.pickDirectory.projectBackupTitle'),
      ...(defaultPath ? { defaultPath } : {}),
    })
    if (!picked.path) return
    try {
      const estimate = await window.api.query('backup.estimate', { root: projectPath })
      setBackupAsk({ ...estimate, root: projectPath, targetDir: picked.path })
    } catch (e) {
      setError(t('settings.storage.errors.estimateFailed', { error: errText(e) }))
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
      reportBackupResult(t('settings.storage.labels.projectBackup'), r)
    })
  }

  /** U14-03：恢复目标用目录选择器（选择父目录 + 备份包默认名称），并提示冲突 */
  async function pickRestoreTarget(): Promise<void> {
    const picked = await window.api.cmd('system.pickDirectory', {
      title: t('settings.storage.pickDirectory.restoreParentTitle'),
      defaultPath: restoreTarget.trim() || undefined,
    })
    if (!picked.path) return
    const fallbackName = t('settings.storage.defaultRestoreName')
    const backupName = restorePath.trim()
      ? restorePath.trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? fallbackName
      : fallbackName
    const target = `${picked.path.replace(/[\\/]+$/, '')}\\${backupName}`
    setRestoreTarget(target)
    setRestoreTargetEdited(false)
  }

  async function backupGlobal(): Promise<void> {
    const picked = await window.api.cmd('system.pickDirectory', {
      title: t('settings.storage.pickDirectory.globalBackupTitle'),
      defaultPath: settings?.defaultProjectDir || undefined,
    })
    if (!picked.path) return
    const targetDir = picked.path
    await run('backup-global', async () => {
      const r = await window.api.cmd('backup.createGlobal', { targetDir })
      setBackups(await window.api.query('backup.list', {}))
      setStorage(await window.api.query('settings.storage', {}))
      reportBackupResult(t('settings.storage.labels.globalBackup'), r)
    })
  }

  async function checkOne(path: string): Promise<void> {
    await run('check', async () => {
      const r = await window.api.query('backup.check', { path })
      if (r.ok) {
        const separator = t('settings.storage.listSeparator')
        const tail = r.consistency === 'partial'
          ? t('settings.storage.check.partialTail', { warnings: r.warnings.join(separator) })
          : ''
        setNotice(t('settings.storage.check.passed', {
          files: r.fileCount,
          database: r.databaseOk ? 'ok' : t('settings.storage.check.databaseError'),
          format: r.formatVersion,
          tail,
        }))
        if (r.consistency === 'partial') {
          notifySticky(t('settings.storage.check.partialSticky', { warnings: r.warnings.join(separator) }), 'warning', { mergeKey: 'backup-partial' })
        }
      } else {
        const text = t('settings.storage.check.failed', { errors: r.errors.join(t('settings.storage.listSeparator')) })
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
      setError(t('settings.storage.errors.readDetailFailed', { error: errText(e) }))
    } finally {
      setDetailLoading(false)
    }
  }

  function restoreProject(): void {
    if (!restorePath.trim() || !restoreTarget.trim()) {
      setError(t('settings.storage.errors.restoreNeedsPaths'))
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
      setNotice(t('settings.storage.notice.restoreProjectDone', {
        message: r.message,
        files: r.restoredFiles,
        target: r.targetPath,
      }))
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
      setNotice(r.removed
        ? t('settings.storage.notice.diagnosticRemoved', { path: r.path })
        : t('settings.storage.notice.diagnosticGone', { path: r.path }))
    } catch (e) {
      setError(t('settings.storage.errors.cleanupFailed', { error: errText(e) }))
    } finally {
      setBusy(null)
    }
  }

  function restoreGlobal(): void {
    if (!restorePath.trim()) {
      setError(t('settings.storage.errors.restoreGlobalNeedsPath'))
      return
    }
    setConfirmAsk('restore-global')
  }

  async function runRestoreGlobal(): Promise<void> {
    await run('restore-global', async () => {
      const r = await window.api.cmd('backup.restoreGlobal', { backupPath: restorePath.trim() })
      setRestorePathEdited(false)
      setNotice(t('settings.storage.notice.restoreGlobalDone', { message: r.message, target: r.targetPath }))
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
            title={t('settings.storage.loadFailedTitle')}
            description={page.error ?? t('settings.storage.loadFailedDescription')}
            action={<Button variant="ghost" onClick={() => void load()}>{t('settings.storage.retry')}</Button>}
          />
        </div>
      )
    }
    return (
      <div className="settings-panel">
        <LoadingBlock message={t('settings.storage.loading')} />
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

      <h3 className="settings-group-title">{t('settings.storage.groups.overview')}</h3>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">{t('settings.storage.defaultDir.section')}</h2>
        </div>
        <div className="st-card">
          <div className="st-row">
            <span className="st-row-label">{t('settings.storage.defaultDir.current')}</span>
            <span className="st-value st-mono">{effectiveDefault || t('settings.storage.defaultDir.unset')}</span>
            <span className="st-tag">{settings.defaultProjectDirIsCustom ? t('settings.storage.defaultDir.custom') : t('settings.storage.defaultDir.system')}</span>
          </div>
          <div className="st-row">
            <span className="st-row-label">{t('settings.storage.defaultDir.diskFree')}</span>
            <span className="st-value">
              {storage.disk ? `${formatBytes(storage.disk.freeBytes)} / ${formatBytes(storage.disk.totalBytes)}` : t('settings.storage.defaultDir.diskUnavailable')}
            </span>
          </div>
          <div className="st-row">
            <Button variant="primary" disabled={busy !== null} onClick={() => void changeDefaultDir()}>
              {t('settings.storage.defaultDir.change')}
            </Button>
            <Button disabled={!effectiveDefault} onClick={() => void openDir(effectiveDefault)}>
              {t('settings.storage.defaultDir.open')}
            </Button>
            <Button disabled={busy !== null || !settings.defaultProjectDirIsCustom} onClick={() => void resetDefaultDir()}>
              {t('settings.storage.defaultDir.reset')}
            </Button>
          </div>
          <p className="st-hint">
            {t('settings.storage.defaultDir.hintBefore')}
            <b>{t('settings.storage.defaultDir.hintBold')}</b>
            {t('settings.storage.defaultDir.hintAfter')}
          </p>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">{t('settings.storage.storageUsage.section')}</h2>
          <span className="st-card-sub">{t('settings.storage.storageUsage.subtitle')}</span>
        </div>
        <div className="st-card">
          <table className="st-table">
            <thead>
              <tr><th style={{ width: 180 }}>{t('settings.storage.storageUsage.category')}</th><th>{t('settings.storage.storageUsage.usage')}</th></tr>
            </thead>
            <tbody>
              {storage.usage.map((row) => (
                <tr key={row.key}>
                  <td>{row.label}</td>
                  <td>{formatBytes(row.bytes)}</td>
                </tr>
              ))}
              <tr>
                <td><b>{t('settings.storage.storageUsage.total')}</b></td>
                <td><b>{formatBytes(storage.totalBytes)}</b></td>
              </tr>
            </tbody>
          </table>
          {storage.disk && (
            <p className="st-hint">
              {t('settings.storage.storageUsage.diskHint', {
                total: formatBytes(storage.disk.totalBytes),
                free: formatBytes(storage.disk.freeBytes),
              })}
            </p>
          )}
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">{t('settings.storage.cache.section')}</h2>
          <span className="st-card-sub">{t('settings.storage.cache.subtitle')}</span>
        </div>
        <div className="st-card">
          <div className="st-row">
            <span className="st-row-label">{t('settings.storage.cache.total')}</span>
            <span className="st-value">{formatBytes(storage.cache.totalBytes)}</span>
            <span className="st-card-sub">{t('settings.storage.cache.files', { count: storage.cache.fileCount })}</span>
          </div>
          <div className="st-row">
            <span className="st-row-label">{t('settings.storage.cache.imageBytes')}</span><span className="st-value">{formatBytes(storage.cache.imageBytes)}</span>
          </div>
          <div className="st-row">
            <span className="st-row-label">{t('settings.storage.cache.videoBytes')}</span><span className="st-value">{formatBytes(storage.cache.videoBytes)}</span>
          </div>
          <div className="st-row">
            <span className="st-row-label">{t('settings.storage.cache.tempBytes')}</span><span className="st-value">{formatBytes(storage.cache.tempBytes)}</span>
          </div>
          <div className="st-row">
            <Button variant="primary" loading={busy === 'cache'} disabled={busy !== null} onClick={() => void cleanCache()}>
              {t('settings.storage.cache.clean')}
            </Button>
            <span className="st-card-sub">{t('settings.storage.cache.releaseEstimate', { size: formatBytes(storage.cache.totalBytes) })}</span>
          </div>
          {busy === 'cache' && <ProgressBlock label={t('settings.storage.labels.cacheClean')} progress={activeProgress} />}
          <p className="st-hint">
            {t('settings.storage.cache.hintBefore')}
            <span className="st-mono">.cache/</span>
            {t('settings.storage.cache.hintAfter')}
          </p>
        </div>
      </section>

      <h3 className="settings-group-title">{t('settings.storage.groups.backup')}</h3>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">{t('settings.storage.projectBackup.section')}</h2>
          <span className="st-card-sub">{t('settings.storage.projectBackup.subtitle')}</span>
        </div>
        <div className="st-card">
          <div className="st-row">
            <span className="st-row-label">{t('settings.storage.projectBackup.selectProject')}</span>
            <Select
              style={{ maxWidth: 460 }}
              value={projectPath}
              aria-label={t('settings.storage.projectBackup.selectAria')}
              options={[
                { value: '', label: t('settings.storage.projectBackup.placeholder') },
                ...normalProjects.map((p) => ({ value: p.path, label: `${p.name} · ${p.path}` })),
              ]}
              onChange={(e) => setProjectPath(e.target.value)}
            />
            <Button onClick={() => setPickerOpen(true)} disabled={busy !== null}>
              {t('settings.storage.projectBackup.search')}
            </Button>
            <Button variant="primary" loading={busy === 'backup-project'} disabled={busy !== null || !projectPath} onClick={() => void backupProject()}>
              {t('settings.storage.projectBackup.chooseDir')}
            </Button>
          </div>
          {normalProjects.length === 0 && <p className="st-hint">{t('settings.storage.projectBackup.noProjects')}</p>}
          {busy === 'backup-project' && (
            <>
              <ProgressBlock label={t('settings.storage.labels.projectBackup')} progress={activeProgress} />
              <p className="st-hint" role="status">
                {t('settings.storage.projectBackup.executing')}
              </p>
            </>
          )}
          <p className="st-hint">
            {t('settings.storage.projectBackup.hintPart1')}
            <b>SQLite Backup API</b>
            {t('settings.storage.projectBackup.hintPart2')}
            <span className="st-mono"> project.db</span>
            {t('settings.storage.projectBackup.hintPart3')}
          </p>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">{t('settings.storage.globalBackup.section')}</h2>
        </div>
        <div className="st-card">
          <p className="st-hint" style={{ marginTop: 0 }}>
            {t('settings.storage.globalBackup.hint')}
          </p>
          <Button variant="primary" loading={busy === 'backup-global'} disabled={busy !== null} onClick={() => void backupGlobal()}>
            {t('settings.storage.globalBackup.create')}
          </Button>
          {busy === 'backup-global' && <ProgressBlock label={t('settings.storage.labels.globalBackup')} progress={activeProgress} />}
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">{t('settings.storage.restoreSection.section')}</h2>
          <span className="st-card-sub">{t('settings.storage.restoreSection.subtitle')}</span>
        </div>
        <div className="st-card">
          <FormField label={t('settings.storage.restoreSection.packagePath')} htmlFor="restore-path">
            <TextInput
              id="restore-path"
              className="st-mono"
              placeholder={t('settings.storage.restoreSection.pathPlaceholder')}
              value={restorePath}
              onChange={(e) => {
                setRestorePath(e.target.value)
                setRestorePathEdited(e.target.value.trim() !== '')
              }}
            />
          </FormField>
          <div className="st-row">
            <Button loading={busy === 'check'} disabled={busy !== null || !restorePath.trim()} onClick={() => void checkOne(restorePath.trim())}>
              {t('settings.storage.restoreSection.verify')}
            </Button>
          </div>
          <FormField label={t('settings.storage.restoreSection.targetLabel')} htmlFor="restore-target">
            <div className="st-row">
              <TextInput
                id="restore-target"
                className="st-mono"
                style={{ flex: '1 1 320px' }}
                placeholder={t('settings.storage.restoreSection.targetPlaceholder')}
                value={restoreTarget}
                onChange={(e) => {
                  setRestoreTarget(e.target.value)
                  setRestoreTargetEdited(e.target.value.trim() !== '')
                }}
              />
              <Button onClick={() => void pickRestoreTarget()} disabled={busy !== null}>
                {t('settings.storage.restoreSection.chooseTarget')}
              </Button>
            </div>
          </FormField>
          <div className="st-row">
            <Button variant="primary" loading={busy === 'restore'} disabled={busy !== null} onClick={() => void restoreProject()}>
              {t('settings.storage.restoreSection.project')}
            </Button>
            <Button loading={busy === 'restore-global'} disabled={busy !== null} onClick={() => void restoreGlobal()}>
              {t('settings.storage.restoreSection.global')}
            </Button>
          </div>
          <p className="st-hint">
            {t('settings.storage.restoreSection.hint')}
          </p>
          {diagnostics.length > 0 && (
            <div className="st-banner warn" role="status">
              <div>
                {t('settings.storage.diagnostics.banner')}
              </div>
              <div className="st-diagnostic-list">
                {diagnostics.map((d) => (
                  <div className="st-diagnostic-row" key={d.path}>
                    <span className="st-diagnostic-path st-mono">{d.path}</span>
                    <span className="st-card-sub">{formatTime(d.createdAt)} · {formatBytes(d.sizeBytes)}</span>
                    <Button size="sm" onClick={() => void openDir(d.path)}>{t('settings.storage.diagnostics.open')}</Button>
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={busy !== null}
                      onClick={() => setCleanupAsk(d.path)}
                    >
                      {t('settings.storage.diagnostics.clean')}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      <details className="st-advanced">
        <summary>{t('settings.storage.records.section')}</summary>
        <div className="st-advanced-body">
        <p className="st-hint" style={{ marginTop: 0 }}>{t('settings.storage.records.subtitle')}</p>
        <div className="st-card">
          {backups.length === 0 ? (
            <EmptyState title={t('settings.storage.records.empty')} />
          ) : (
            <div className="st-scroll-y">
              <table className="st-table">
                <thead>
                  <tr>
                    <th>{t('settings.storage.records.type')}</th><th>{t('settings.storage.records.name')}</th><th>{t('settings.storage.records.project')}</th><th>{t('settings.storage.records.time')}</th><th>{t('settings.storage.records.size')}</th><th>{t('settings.storage.records.verifyStatus')}</th><th>{t('settings.storage.records.location')}</th><th>{t('settings.storage.records.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {backups.map((b) => (
                    <tr key={b.id}>
                      <td>{b.kind === 'project' ? t('settings.storage.backupKinds.project') : t('settings.storage.backupKinds.global')}</td>
                      <td className="st-mono" style={{ maxWidth: 220, overflowWrap: 'anywhere' }}>{backupNameOf(b.path)}</td>
                      <td>{b.projectName ?? '—'}</td>
                      <td>{formatTime(b.createdAt)}</td>
                      <td>{formatBytes(b.sizeBytes)}</td>
                      <td>
                        <span className={`st-tag ${b.verifyStatus === 'valid' ? 'ok' : b.verifyStatus === 'invalid' ? 'bad' : b.verifyStatus === 'partial' ? 'warn' : ''}`}>
                          {b.verifyStatus === 'valid'
                            ? t('settings.storage.verify.valid')
                            : b.verifyStatus === 'invalid'
                              ? t('settings.storage.verify.invalid')
                              : b.verifyStatus === 'partial'
                                ? t('settings.storage.verify.partial')
                                : t('settings.storage.verify.unknown')}
                        </span>
                      </td>
                      <td className="st-mono" style={{ maxWidth: 320, overflowWrap: 'anywhere' }}>{b.path}</td>
                      <td>
                        <div className="st-actions">
                          <Button size="sm" onClick={() => void openBackupDetail(b)}>{t('settings.storage.actions.detail')}</Button>
                          <Button size="sm" onClick={() => void checkOne(b.path)}>{t('settings.storage.actions.verify')}</Button>
                          <Button size="sm" onClick={() => void openDir(b.path)}>{t('settings.storage.actions.openLocation')}</Button>
                          <Button
                            size="sm"
                            onClick={() => {
                              setRestorePath(b.path)
                              setRestorePathEdited(false)
                            }}
                          >
                            {t('settings.storage.actions.useAsSource')}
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
        </div>
      </details>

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
          ariaLabel={t('settings.storage.cleanup.ariaLabel')}
          title={t('settings.storage.cleanup.title')}
          description={t('settings.storage.cleanup.description')}
          details={(
            <>
              <p className="st-mono" style={{ overflowWrap: 'anywhere' }}>{cleanupAsk}</p>
              <p>{t('settings.storage.cleanup.detail')}</p>
              <p>{t('settings.storage.cleanup.warning')}</p>
            </>
          )}
          confirmLabel={t('settings.storage.cleanup.confirm')}
          busy={busy === 'cleanup'}
          onCancel={() => setCleanupAsk(null)}
          onConfirm={() => void cleanupDiagnostic(cleanupAsk)}
        />
      )}

      {detailRecord && (
        <Dialog
          title={t('settings.storage.detail.title')}
          size="normal"
          ariaLabel={t('settings.storage.detail.ariaLabel')}
          onClose={() => { setDetailRecord(null); setDetailCheck(null) }}
          footer={<Button onClick={() => { setDetailRecord(null); setDetailCheck(null) }}>{t('settings.storage.detail.close')}</Button>}
        >
          <div className="st-row"><span className="st-row-label">{t('settings.storage.detail.name')}</span><span className="st-value st-mono">{backupNameOf(detailRecord.path)}</span></div>
          <div className="st-row"><span className="st-row-label">{t('settings.storage.detail.type')}</span><span className="st-value">{detailRecord.kind === 'project' ? t('settings.storage.backupKinds.project') : t('settings.storage.backupKinds.global')}</span></div>
          <div className="st-row"><span className="st-row-label">{t('settings.storage.detail.project')}</span><span className="st-value">{detailRecord.projectName ?? '—'}</span></div>
          <div className="st-row"><span className="st-row-label">{t('settings.storage.detail.projectPath')}</span><span className="st-value st-mono">{detailRecord.projectPath ?? '—'}</span></div>
          <div className="st-row"><span className="st-row-label">{t('settings.storage.detail.time')}</span><span className="st-value">{formatTime(detailRecord.createdAt)}</span></div>
          <div className="st-row"><span className="st-row-label">{t('settings.storage.detail.size')}</span><span className="st-value">{formatBytes(detailRecord.sizeBytes)}</span></div>
          <div className="st-row"><span className="st-row-label">{t('settings.storage.detail.formatVersion')}</span><span className="st-value">{detailRecord.formatVersion}</span></div>
          <div className="st-row"><span className="st-row-label">{t('settings.storage.detail.path')}</span><span className="st-value st-mono" style={{ overflowWrap: 'anywhere' }}>{detailRecord.path}</span></div>
          <div className="st-row">
            <span className="st-row-label">{t('settings.storage.detail.integrity')}</span>
            <span className="st-value">
              {detailLoading
                ? t('settings.storage.detail.verifying')
                : detailCheck
                  ? t('settings.storage.detail.summary', {
                    result: detailCheck.ok
                      ? t('settings.storage.detail.passed')
                      : t('settings.storage.detail.failed'),
                    files: detailCheck.fileCount,
                    database: detailCheck.databaseOk ? 'ok' : t('settings.storage.check.databaseError'),
                  })
                  : t('settings.storage.detail.notChecked')}
            </span>
          </div>
          {detailCheck && !detailCheck.ok && (
            <p className="st-banner bad" style={{ marginTop: 8 }}>{detailCheck.errors.join(t('settings.storage.listSeparator'))}</p>
          )}
          {detailCheck && detailCheck.consistency === 'partial' && (
            <p className="st-banner warn" style={{ marginTop: 8 }}>{t('settings.storage.detail.partial', { warnings: detailCheck.warnings.join(t('settings.storage.listSeparator')) })}</p>
          )}
        </Dialog>
      )}

      {backupAsk && (
        <ConfirmAction
          open
          ariaLabel={t('settings.storage.backupAsk.ariaLabel')}
          title={t('settings.storage.backupAsk.title')}
          description={t('settings.storage.backupAsk.description')}
          details={(
            <>
              <p>{t('settings.storage.backupAsk.projectNameLabel')}<b>{backupAsk.projectName}</b></p>
              <p className="st-mono" style={{ overflowWrap: 'anywhere' }}>{t('settings.storage.backupAsk.projectPath', { path: backupAsk.root })}</p>
              <p className="st-mono" style={{ overflowWrap: 'anywhere' }}>{t('settings.storage.backupAsk.targetDir', { dir: backupAsk.targetDir })}</p>
              <p>{t('settings.storage.backupAsk.estimate', {
                size: formatBytes(backupAsk.bytes),
                files: backupAsk.fileCount,
              })}</p>
              <p>{t('settings.storage.backupAsk.packageNameLabel')}<span className="st-mono">{backupAsk.suggestedName}</span></p>
              <p>{t('settings.storage.backupAsk.includesAll')}</p>
            </>
          )}
          confirmLabel={t('settings.storage.backupAsk.confirm')}
          busy={busy === 'backup-project'}
          onCancel={() => setBackupAsk(null)}
          onConfirm={() => void runBackupProject()}
        />
      )}

      {confirmAsk && storage && (
        <ConfirmAction
          open
          danger
          ariaLabel={t('settings.storage.confirm.ariaLabel')}
          title={confirmAsk === 'cache'
            ? t('settings.storage.confirm.cacheTitle')
            : confirmAsk === 'restore-project'
              ? t('settings.storage.confirm.restoreProjectTitle')
              : t('settings.storage.confirm.restoreGlobalTitle')}
          description={confirmAsk === 'cache'
            ? t('settings.storage.confirm.cacheDescription')
            : confirmAsk === 'restore-project'
              ? t('settings.storage.confirm.restoreProjectDescription')
              : t('settings.storage.confirm.restoreGlobalDescription')}
          details={confirmAsk === 'cache' ? (
            <p>{t('settings.storage.confirm.cacheDetail', {
              size: formatBytes(storage.cache.totalBytes),
              files: storage.cache.fileCount,
            })}</p>
          ) : confirmAsk === 'restore-project' ? (
            <>
              <p className="st-mono" style={{ overflowWrap: 'anywhere' }}>{restoreTarget}</p>
              <p>{t('settings.storage.confirm.restoreProjectDetail')}</p>
            </>
          ) : (
            <>
              <p>{t('settings.storage.confirm.restoreGlobalDetail')}</p>
            </>
          )}
          confirmLabel={t('settings.storage.confirm.confirmLabel')}
          busy={busy !== null}
          onCancel={() => setConfirmAsk(null)}
          onConfirm={() => void runConfirm()}
        />
      )}
    </div>
  )
}
