/**
 * settingsApi —— 设置 → 通用 / 存储与备份 / 日志与诊断 / 关于（UI-14）。
 *
 * 页面只收集参数、展示结果；数据库快照、文件复制、校验、脱敏都在这里。
 */

import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { arch, release, type } from 'node:os'
import type {
  AboutInfoView,
  AppSettingsPatch,
  AppSettingsView,
  BackupCheckResultView,
  BackupKindView,
  BackupRecordView,
  BackupRunResultView,
  CacheCleanResultView,
  DiagnosticsExportResult,
  LogLevelView,
  LogPageView,
  RestoreResultView,
  RestoreDiagnosticView,
  StorageInfoView,
  UpdateCheckResultView,
} from '@shared/ipc-contract'
import { getAppMeta } from '../app-meta.ts'
import { registryDbPath } from '../registry/store.ts'
import {
  appSettingsFile,
  assertProjectDir,
  CONCURRENCY_MAX,
  CONCURRENCY_MIN,
  DOC_VERSION_KEEP_MAX,
  DOC_VERSION_KEEP_MIN,
  documentsDefaultDir,
  effectiveDefaultProjectDir,
  JOB_POLL_INTERVAL_MAX_MS,
  JOB_POLL_INTERVAL_MIN_MS,
  normalizeUpdateUrl,
  readAppSettings,
  writeAppSettings,
} from '../settings/app-settings.ts'
import {
  DOC_IMPORT_MAX_BYTES_MAX,
  DOC_IMPORT_MAX_BYTES_MIN,
  formatDocImportMaxBytes,
} from '../../shared/doc-import-limits.ts'
import { checkUpdatesFromUrl } from '../settings/update-check.ts'
import { refreshJobLoopIntervals } from '../jobs/loop.ts'
import {
  COPYRIGHT_NOTE,
  THIRD_PARTY_LICENSES,
  licenseSummary,
  licensesText,
} from '../settings/licenses.ts'
import { unfinishedTasksSummary } from '../settings/startup-check.ts'
import {
  checkBackup as checkBackupFile,
  cleanupRestoreDiagnostics,
  createGlobalBackup,
  createProjectBackup,
  estimateProjectBackup,
  listRestoreDiagnostics,
  restoreGlobalBackup,
  restoreProjectBackup,
} from '../settings/backup.ts'
import { listBackupRecords, type BackupRecord } from '../settings/backup-store.ts'
import { logInfo, logPage, listLogFiles, logsDir } from '../settings/log.ts'
import { projectLogError, projectLogInfo } from '../project/project-log.ts'
import { cleanCache, storageInfo } from '../settings/storage.ts'
import { emitSettingsProgress } from '../settings/progress.ts'
import { refreshConfiguredProviders } from '../providers/configured.ts'
import { buildZip } from '../util/zip.ts'
import { redactSecrets } from '../util/redact.ts'
import mainI18n, { applyMainLanguage } from '../i18n.ts'

function levelOf(raw: unknown): LogLevelView {
  return raw === 'WARN' || raw === 'ERROR' ? raw : 'INFO'
}

/** 数值设置：必须是范围内的整数；否则明确报错（不静默夹值，界面回滚原值） */
function integerInRange(label: string, raw: unknown, min: number, max: number): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(mainI18n.t('mainSettings.invalidInteger', {
      label,
      min,
      max,
      raw: String(raw),
    }))
  }
  return n
}

function settingsView(): AppSettingsView {
  const settings = readAppSettings()
  const effective = effectiveDefaultProjectDir()
  return {
      launchIntoProjects: true,
      closeAction: settings.closeAction,
      language: settings.language,
    defaultProjectDir: effective.isCustom ? effective.path : '',
    defaultProjectDirIsCustom: effective.isCustom,
    documentsDefaultDir: documentsDefaultDir(),
    logLevel: settings.logLevel,
    desktopNotifications: settings.desktopNotifications,
    notifyTaskComplete: settings.notifyTaskComplete,
    notifySystemError: settings.notifySystemError,
    checkUnfinishedTasks: settings.checkUnfinishedTasks,
    updateCheck: settings.updateCheck,
    updateUrl: settings.updateUrl ?? '',
    lastUpdateCheckAt: settings.lastUpdateCheckAt,
    concurrencyImage: settings.concurrency.image,
    concurrencyVideo: settings.concurrency.video,
    jobPollIntervalMs: settings.jobPollIntervalMs,
    docVersionKeep: settings.docVersionKeep,
    docImportMaxBytes: settings.docImportMaxBytes,
    settingsFile: appSettingsFile(),
  }
}

function dbSummary(): { path: string; exists: boolean; bytes: number; integrity: string } {
  const path = registryDbPath()
  if (!existsSync(path)) return { path: 'app.db', exists: false, bytes: 0, integrity: 'missing' }
  let integrity = 'unreadable'
  try {
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      const row = db.prepare('PRAGMA integrity_check').get() as Record<string, unknown> | undefined
      integrity = String(row?.integrity_check ?? '')
    } finally {
      db.close()
    }
  } catch {
    integrity = 'unreadable'
  }
  return {
    path: 'app.db',
    exists: true,
    bytes: statSync(path).size,
    integrity,
  }
}

function aboutView(): AboutInfoView {
  const meta = getAppMeta()
  return {
    name: mainI18n.t('app.name'),
    version: meta.version || '0.0.0',
    // U14-17：构建号来自打包环境变量；本地开发没有构建号时明确留空
    build: String(process.env.WB_BUILD ?? '').trim(),
    electron: process.versions.electron ?? mainI18n.t('main.notElectron'),
    chrome: process.versions.chrome ?? '—',
    node: process.versions.node,
    platform: `${process.platform} ${process.arch}`,
    os: `${type()} ${release()}`,
    copyright: COPYRIGHT_NOTE,
    licenses: THIRD_PARTY_LICENSES.map((x) => ({ ...x })),
    licensesNote: licenseSummary(),
  }
}

function recordView(record: BackupRecord): BackupRecordView {
  return {
    id: record.id,
    kind: record.kind,
    projectId: record.projectId,
    projectName: record.projectName,
    projectPath: record.projectPath,
    path: record.path,
    createdAt: record.createdAt,
    sizeBytes: record.sizeBytes,
    verifyStatus: record.verifyStatus,
    formatVersion: record.formatVersion,
  }
}

export const settingsApi = {
  get(): AppSettingsView {
    return settingsView()
  },

  /** 变更立即保存；校验失败抛错，界面恢复原值（UI-14 234-239） */
  save(patch: AppSettingsPatch): AppSettingsView {
    const current = readAppSettings()
    const next = { ...current }
      if (patch.closeAction !== undefined) {
      if (patch.closeAction !== 'prompt' && patch.closeAction !== 'quit' && patch.closeAction !== 'tray') {
        throw new Error(mainI18n.t('mainSettings.invalidCloseAction', { value: String(patch.closeAction) }))
      }
        next.closeAction = patch.closeAction
      }
      if (patch.language !== undefined) {
        if (patch.language !== 'system' && patch.language !== 'zh-CN' && patch.language !== 'en-US') {
          throw new Error(mainI18n.t('mainSettings.invalidLanguage', { value: String(patch.language) }))
        }
        next.language = patch.language
      }
    if (patch.logLevel !== undefined) {
      const level = levelOf(patch.logLevel)
      if (level !== patch.logLevel) {
        throw new Error(mainI18n.t('mainSettings.invalidLogLevel', { value: String(patch.logLevel) }))
      }
      next.logLevel = level
    }
    if (patch.desktopNotifications !== undefined) {
      if (typeof patch.desktopNotifications !== 'boolean') {
        throw new Error(mainI18n.t('mainSettings.booleanRequired', {
          field: mainI18n.t('mainSettings.fields.desktopNotifications'),
        }))
      }
      next.desktopNotifications = patch.desktopNotifications
    }
    if (patch.notifyTaskComplete !== undefined) {
      if (typeof patch.notifyTaskComplete !== 'boolean') {
        throw new Error(mainI18n.t('mainSettings.booleanRequired', {
          field: mainI18n.t('mainSettings.fields.notifyTaskComplete'),
        }))
      }
      next.notifyTaskComplete = patch.notifyTaskComplete
    }
    if (patch.notifySystemError !== undefined) {
      if (typeof patch.notifySystemError !== 'boolean') {
        throw new Error(mainI18n.t('mainSettings.booleanRequired', {
          field: mainI18n.t('mainSettings.fields.notifySystemError'),
        }))
      }
      next.notifySystemError = patch.notifySystemError
    }
    if (patch.checkUnfinishedTasks !== undefined) {
      if (typeof patch.checkUnfinishedTasks !== 'boolean') {
        throw new Error(mainI18n.t('mainSettings.booleanRequired', {
          field: mainI18n.t('mainSettings.fields.checkUnfinishedTasks'),
        }))
      }
      next.checkUnfinishedTasks = patch.checkUnfinishedTasks
    }
    if (patch.updateCheck !== undefined) {
      if (typeof patch.updateCheck !== 'boolean') {
        throw new Error(mainI18n.t('mainSettings.booleanRequired', {
          field: mainI18n.t('mainSettings.fields.updateCheck'),
        }))
      }
      next.updateCheck = patch.updateCheck
    }
    if (patch.updateUrl !== undefined) {
      if (patch.updateUrl !== null && patch.updateUrl.trim() !== '') {
        const url = normalizeUpdateUrl(patch.updateUrl)
        if (!url) throw new Error(mainI18n.t('mainSettings.invalidUpdateUrl'))
        next.updateUrl = url
      } else {
        next.updateUrl = null
      }
    }
    if (patch.defaultProjectDir !== undefined) {
      next.defaultProjectDir = patch.defaultProjectDir === null || patch.defaultProjectDir === ''
        ? null
        : assertProjectDir(patch.defaultProjectDir)
    }
    if (patch.concurrencyImage !== undefined) {
      next.concurrency = {
        ...next.concurrency,
        image: integerInRange(
          mainI18n.t('mainSettings.labels.imagePool'),
          patch.concurrencyImage,
          CONCURRENCY_MIN,
          CONCURRENCY_MAX,
        ),
      }
    }
    if (patch.concurrencyVideo !== undefined) {
      next.concurrency = {
        ...next.concurrency,
        video: integerInRange(
          mainI18n.t('mainSettings.labels.videoPool'),
          patch.concurrencyVideo,
          CONCURRENCY_MIN,
          CONCURRENCY_MAX,
        ),
      }
    }
    if (patch.jobPollIntervalMs !== undefined) {
      next.jobPollIntervalMs = integerInRange(
        mainI18n.t('mainSettings.labels.pollInterval'),
        patch.jobPollIntervalMs,
        JOB_POLL_INTERVAL_MIN_MS,
        JOB_POLL_INTERVAL_MAX_MS,
      )
    }
    if (patch.docVersionKeep !== undefined) {
      next.docVersionKeep = integerInRange(
        mainI18n.t('mainSettings.labels.docVersionKeep'),
        patch.docVersionKeep,
        DOC_VERSION_KEEP_MIN,
        DOC_VERSION_KEEP_MAX,
      )
    }
    if (patch.docImportMaxBytes !== undefined) {
      const bytes = Number(patch.docImportMaxBytes)
      if (!Number.isInteger(bytes) || bytes < DOC_IMPORT_MAX_BYTES_MIN || bytes > DOC_IMPORT_MAX_BYTES_MAX) {
        throw new Error(mainI18n.t('mainSettings.invalidDocImportMaxBytes', {
          min: formatDocImportMaxBytes(DOC_IMPORT_MAX_BYTES_MIN),
          max: formatDocImportMaxBytes(DOC_IMPORT_MAX_BYTES_MAX),
          raw: String(patch.docImportMaxBytes),
        }))
      }
      next.docImportMaxBytes = bytes
    }
    writeAppSettings(next)
    applyMainLanguage(next.language)
    // 轮询间隔变更后下一拍生效（不改显式固定间隔的 loop）
    refreshJobLoopIntervals()
    logInfo('settings', `保存应用设置（closeAction=${next.closeAction}, logLevel=${next.logLevel}, desktopNotifications=${next.desktopNotifications}, taskNotify=${next.notifyTaskComplete}, systemNotify=${next.notifySystemError}, checkUnfinished=${next.checkUnfinishedTasks}, imagePool=${next.concurrency.image}, videoPool=${next.concurrency.video}, jobPollIntervalMs=${next.jobPollIntervalMs}）`)
    return settingsView()
  },

  /** UI-14 §12.3：未配置返回 configured:false；已配置才请求更新清单。 */
  async checkUpdates(): Promise<UpdateCheckResultView> {
    const settings = readAppSettings()
    const currentVersion = aboutView().version
    // U14-17：最近检查时间落 app-settings，重启后仍可显示
    const checkedAt = Date.now()
    writeAppSettings({ ...settings, lastUpdateCheckAt: checkedAt })
    if (!settings.updateUrl) return { configured: false, currentVersion, checkedAt }
    const result = await checkUpdatesFromUrl(settings.updateUrl, currentVersion)
    if (result.configured && result.status === 'update_available') {
      logInfo('update', `发现新版本 ${result.latestVersion ?? ''}（当前 ${currentVersion}）`)
    } else if (result.configured && result.status === 'error') {
      logInfo('update', `检查更新失败：${result.error ?? '未知错误'}`)
    }
    return result
  },

  storage(): StorageInfoView {
    return storageInfo()
  },

  cleanCache(): CacheCleanResultView {
    try {
      const result = cleanCache()
      logInfo('settings', `清理缓存：释放 ${result.freedBytes} 字节，失败 ${result.failed}`)
      return result
    } catch (e) {
      emitSettingsProgress({
        kind: 'cleanCache',
        phase: 'failed',
        done: 0,
        total: null,
        message: mainI18n.t('mainSettings.cacheCleanFailed', { error: (e as Error)?.message ?? String(e) }),
      })
      throw e
    }
  },

  logs(req: { level?: LogLevelView; keyword?: string; limit?: number; sinceAt?: number } = {}): LogPageView {
    return logPage({
      ...(req.level ? { level: req.level } : {}),
      ...(req.keyword ? { keyword: req.keyword } : {}),
      ...(req.limit ? { limit: req.limit } : {}),
      ...(Number.isFinite(req.sinceAt) && (req.sinceAt as number) > 0 ? { sinceAt: req.sinceAt } : {}),
    })
  },

  /** UI-14 §5.3-B：启动时只读检查未完成任务；不刷新服务商状态，也不重新提交 */
  unfinishedTasks(): ReturnType<typeof unfinishedTasksSummary> {
    return unfinishedTasksSummary()
  },

  about(): AboutInfoView {
    return aboutView()
  },

  backups(filter: { kind?: BackupKindView; projectPath?: string } = {}): BackupRecordView[] {
    return listBackupRecords({
      ...(filter.kind ? { kind: filter.kind } : {}),
      ...(filter.projectPath ? { projectPath: filter.projectPath } : {}),
    }).map(recordView)
  },

  checkBackup(path: string): BackupCheckResultView {
    return checkBackupFile(path)
  },

  /** U14-01：备份前确认信息（只读，不创建目录） */
  estimateBackup(root: string) {
    return estimateProjectBackup(root)
  },

  async backupProject(input: { root: string; targetDir?: string }): Promise<BackupRunResultView> {
    try {
      const result = await createProjectBackup(input)
      logInfo('backup', `项目备份完成：${result.record.path}`)
      projectLogInfo(input.root, 'backup', `项目备份完成：${result.record.path}`)
      return { record: recordView(result.record), check: result.check }
    } catch (e) {
      emitSettingsProgress({
        kind: 'backupProject',
        phase: 'failed',
        done: 0,
        total: null,
        message: mainI18n.t('mainSettings.projectBackupFailed', { error: (e as Error)?.message ?? String(e) }),
      })
      // 项目级日志与全局日志并存：失败也必须留痕（写失败不影响抛错）
      projectLogError(input.root, 'backup', `项目备份失败：${(e as Error)?.message ?? String(e)}`)
      throw e
    }
  },

  async backupGlobal(input: { targetDir?: string }): Promise<BackupRunResultView> {
    try {
      const result = await createGlobalBackup(input)
      logInfo('backup', `全局备份完成：${result.record.path}`)
      return { record: recordView(result.record), check: result.check }
    } catch (e) {
      emitSettingsProgress({
        kind: 'backupGlobal',
        phase: 'failed',
        done: 0,
        total: null,
        message: mainI18n.t('mainSettings.globalBackupFailed', { error: (e as Error)?.message ?? String(e) }),
      })
      throw e
    }
  },

  async restoreProject(input: { backupPath: string; targetDir: string }): Promise<RestoreResultView> {
    const result = await restoreProjectBackup(input)
    // U14-05：恢复后全局索引 / 设置可能已变，重建内存中的服务商适配器注册表
    refreshConfiguredProviders()
    logInfo('backup', `项目恢复完成：${result.targetPath}`)
    return result
  },

  async restoreGlobal(input: { backupPath: string }): Promise<RestoreResultView> {
    const result = await restoreGlobalBackup(input)
    // U14-05：app.db / app-settings.json / providers.json 都被覆盖，必须重建注册表
    refreshConfiguredProviders()
    logInfo('backup', `全局恢复完成：${result.targetPath}`)
    return result
  },

  /** U14-04：某个恢复目标留下的诊断目录（只读扫描；不创建、不删除任何东西） */
  restoreDiagnostics(input: { targetDir: string }): RestoreDiagnosticView[] {
    return listRestoreDiagnostics(input.targetDir)
  },

  /**
   * U14-04：用户确认后清理恢复诊断目录。
   * 只接受 `<目标>.failed-<ts>` / `<目标>.restoring-<ts>`；目录里含 manifest.json 的有效备份一律拒绝。
   */
  cleanupDiagnostics(input: { path: string }): { path: string; removed: boolean } {
    const result = cleanupRestoreDiagnostics(input)
    logInfo('backup', `清理恢复诊断目录：${result.path}（${result.removed ? '已删除' : '已不存在'}）`)
    return result
  },

  /**
   * 导出诊断包（脱敏，不含 Key / 凭据 / 项目文件）。
   * 目标路径由调用方（保存对话框）决定。
   */
  exportDiagnostics(input: { targetPath: string }): DiagnosticsExportResult {
    const target = String(input.targetPath ?? '').trim()
    if (!target) throw new Error(mainI18n.t('mainSettings.diagnosticsPathMissing'))
    const dir = logsDir()
    mkdirSync(dir, { recursive: true })
    const about = aboutView()
    const db = dbSummary()
    const now = new Date()
    const entries: { name: string; data: Buffer | string; mtime?: Date }[] = []
    const included: string[] = []

    const manifest = {
      format: 'xunyi-workbench-diagnostics',
      formatVersion: 1,
      createdAt: now.toISOString(),
      app: { name: about.name, version: about.version },
      environment: {
        electron: about.electron,
        chrome: about.chrome,
        node: about.node,
        platform: about.platform,
        os: about.os,
        arch: arch(),
      },
      database: db,
      redaction: mainI18n.t('mainSettings.diagnosticsRedaction'),
      files: [
        'manifest.json',
        'about.json',
        'environment.json',
        'README.txt',
        'licenses.txt',
        ...listLogFiles().map((f) => `logs/${f.name}`),
      ],
    }
    entries.push({ name: 'manifest.json', data: JSON.stringify(manifest, null, 2) + '\n', mtime: now })
    entries.push({ name: 'about.json', data: JSON.stringify(about, null, 2) + '\n', mtime: now })
    entries.push({
      name: 'environment.json',
      data: JSON.stringify({
        versions: process.versions,
        platform: process.platform,
        arch: process.arch,
        os: { type: type(), release: release() },
        database: db,
      }, null, 2) + '\n',
      mtime: now,
    })
    entries.push({
      name: 'README.txt',
      data: [
        mainI18n.t('mainSettings.diagnosticsTitle'),
        mainI18n.t('mainSettings.diagnosticsGeneratedAt', { time: now.toISOString() }),
        '',
        mainI18n.t('mainSettings.diagnosticsIncludes'),
        mainI18n.t('mainSettings.diagnosticsExcludes'),
        mainI18n.t('mainSettings.diagnosticsSensitive'),
        '',
      ].join('\n'),
      mtime: now,
    })
    included.push('manifest.json', 'about.json', 'environment.json', 'README.txt')
    entries.push({
      name: 'licenses.txt',
      data: licensesText(),
      mtime: now,
    })
    included.push('licenses.txt')

    for (const file of listLogFiles()) {
      let text = ''
      try { text = readFileSync(file.path, 'utf8') } catch { continue }
      const safe = redactSecrets(text)
      entries.push({ name: `logs/${file.name}`, data: safe, mtime: new Date(file.mtimeMs) })
      included.push(`logs/${file.name}`)
    }

    mkdirSync(dirname(target), { recursive: true })
    const zip = buildZip(entries)
    writeFileSync(target, zip)
    return { path: target, bytes: zip.length, included }
  },
}

/** 导出路径默认值（界面用） */
export function defaultDiagnosticsFileName(at = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${mainI18n.t('mainSettings.diagnosticsFilePrefix')}_${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}_${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}.zip`
}
