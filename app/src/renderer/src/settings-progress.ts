/**
 * 备份 / 缓存清理进度展示的纯逻辑（U14-02 / U14-14）。
 *
 * 只消费主进程推来的 settings.progress；总数未知时不伪造百分比。
 */

import type { SettingsProgress, SettingsProgressPhase } from '@shared/ipc-contract'

export const SETTINGS_PROGRESS_PHASE_LABEL: Record<SettingsProgressPhase, string> = {
  prepare: '准备',
  snapshot: '数据库快照',
  copy: '复制文件',
  finalize: '清单与校验',
  delete: '删除缓存',
  done: '完成',
  failed: '未完成',
}

/**
 * 进度阶段对应的 i18n key。
 * 纯逻辑文件不直接依赖 i18n 初始化（测试会直接导入本模块）；界面用 t() 解析这些 key。
 * 上面的中文常量保留给既有测试 / 兼容调用，界面不再直接使用。
 */
export const SETTINGS_PROGRESS_PHASE_LABEL_KEYS: Record<SettingsProgressPhase, string> = {
  prepare: 'settings.progress.phase.prepare',
  snapshot: 'settings.progress.phase.snapshot',
  copy: 'settings.progress.phase.copy',
  finalize: 'settings.progress.phase.finalize',
  delete: 'settings.progress.phase.delete',
  done: 'settings.progress.phase.done',
  failed: 'settings.progress.phase.failed',
}

/** 进度百分比：总数未知 / 为 0 时返回 null（界面用不确定进度，不伪造百分比） */
export function settingsProgressPercent(p: SettingsProgress): number | null {
  if (p.total === null || !Number.isFinite(p.total) || p.total <= 0) return null
  const done = Number.isFinite(p.done) ? p.done : 0
  return Math.max(0, Math.min(100, (done / p.total) * 100))
}

/** 当前 busy 键对应的进度事件 kind；不匹配返回 null（不把别的操作进度画到当前区域） */
export function settingsProgressKindForBusy(busy: string | null): SettingsProgress['kind'] | null {
  if (busy === 'backup-project') return 'backupProject'
  if (busy === 'backup-global') return 'backupGlobal'
  if (busy === 'cache') return 'cleanCache'
  return null
}

export function isSettingsProgress(value: unknown): value is SettingsProgress {
  if (!value || typeof value !== 'object') return false
  const p = value as Partial<SettingsProgress>
  return (p.kind === 'backupProject' || p.kind === 'backupGlobal' || p.kind === 'cleanCache')
    && typeof p.phase === 'string'
    && p.phase in SETTINGS_PROGRESS_PHASE_LABEL
    && typeof p.done === 'number'
    && (p.total === null || typeof p.total === 'number')
    && typeof p.message === 'string'
    && (p.failed === undefined || typeof p.failed === 'number')
}
