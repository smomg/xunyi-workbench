/**
 * registryApi —— 本机项目列表（全局 app.db）。
 *
 * 与工程库无关：这里只记路径与显示信息，读写都不进 project.db。
 * 目录不存在 / 不是工程时由 `project.info` 判，注册表不替它做校验。
 */

import type {
  ProjectHealth,
  ProjectListItem,
  ProjectRegistryRow,
  ProjectRegistryStats,
  StartupDecision,
} from '@shared/ipc-contract'
import {
  archiveProject,
  getLastOpened,
  listProjects,
  rememberProject,
  removeProject,
  renameProject,
} from '../registry/store.ts'
import { clearCover, setCover } from '../registry/cover.ts'
import { relocate } from '../registry/relocate.ts'
import { checkProjectOpen } from '../project/open-check.ts'
import mainI18n from '../i18n.ts'

/** 「最近打开」统计口径：最近 7 天（UI-02 §5.3） */
const RECENT_MS = 7 * 24 * 60 * 60 * 1000

/**
 * 系统状态检查 —— 只读，不改项目、不创建空库。
 * 目录 / project.db / 工程表 / manifest 身份，全部走同一个打开前检查；
 * 列表为了首屏速度跳过 `integrity_check`（真正打开时由 project.info 做）。
 *
 * A-11：同一页面会连续调用 `registry.list` + `registry.stats`；两次都逐项检查会让
 * 「项目异常检查」变成 2N 次磁盘探测。这里按路径 + 注册身份做 1 秒短缓存：
 * 只合并同一轮页面加载的两次调用，不会让用户点「重新检查」后长时间看到旧结果。
 */
const HEALTH_CACHE_TTL_MS = 1000
const healthCache = new Map<string, { at: number; health: ProjectHealth; reason: string | null }>()

function inspectProjectHealth(
  path: string,
  registryEntityId: string | null,
): { health: ProjectHealth; reason: string | null } {
  const key = `${path}\u0000${registryEntityId ?? ''}`
  const now = Date.now()
  const cached = healthCache.get(key)
  if (cached && now - cached.at < HEALTH_CACHE_TTL_MS) {
    return { health: cached.health, reason: cached.reason }
  }
  const check = checkProjectOpen(path, { registryEntityId, integrity: false })
  let result: { health: ProjectHealth; reason: string | null }
  if (check.ok) result = { health: 'normal', reason: null }
  else {
    switch (check.code) {
      case 'path_missing':
      case 'path_not_directory':
        result = { health: 'path_unavailable', reason: check.reason }
        break
      case 'identity_mismatch':
      case 'manifest_missing':
      case 'manifest_invalid':
        result = { health: 'needs_relocate', reason: check.reason }
        break
      default:
        result = { health: 'db_error', reason: check.reason }
    }
  }
  // 防止长期运行无限增长：超过 2000 条时直接清空（下一次调用会重新探测）
  if (healthCache.size > 2000) healthCache.clear()
  healthCache.set(key, { at: now, ...result })
  return result
}

function withHealth(row: ProjectRegistryRow): ProjectListItem {
  const { health, reason } = inspectProjectHealth(row.path, row.entityId)
  return { ...row, health, healthReason: reason }
}

/**
 * 「上次打开」候选：未归档、有 last_opened_at，取时间最新的一条。
 * 与「我的项目」的排序口径一致（UI-02 §6.4）；已归档的不算日常入口。
 */
function latestOpenedRow(rows: ProjectRegistryRow[]): ProjectRegistryRow | null {
  let best: ProjectRegistryRow | null = null
  for (const row of rows) {
    if (row.archived || row.lastOpenedAt === null) continue
    if (!best || row.lastOpenedAt > (best.lastOpenedAt ?? 0)) best = row
  }
  return best
}

export const registryApi = {
  list(): ProjectListItem[] {
    return listProjects().map(withHealth)
  },

  /** 我的项目统计：全部 / 最近 7 天打开 / 仅系统异常 */
  stats(): ProjectRegistryStats {
    const rows = listProjects()
    const since = Date.now() - RECENT_MS
    let recent = 0
    let needsAttention = 0
    for (const row of rows) {
      if (row.lastOpenedAt !== null && row.lastOpenedAt >= since) recent += 1
      if (inspectProjectHealth(row.path, row.entityId).health !== 'normal') needsAttention += 1
    }
    return { total: rows.length, recent, needsAttention }
  },

  remember(req: { path: string; name?: string; description?: string; entityId?: string }): ProjectRegistryRow {
    return rememberProject(req)
  },

  rename(req: { path: string; name: string }): ProjectRegistryRow {
    return renameProject(req.path, req.name)
  },

  archive(req: { path: string; archived: boolean }): ProjectRegistryRow {
    return archiveProject(req.path, req.archived)
  },

  /** UI-02 §8.6：重新定位（校验新位置是同一个工程才改路径，不覆盖） */
  relocate(req: { path: string; newRoot: string }): ProjectRegistryRow {
    return relocate(req)
  },

  remove(req: { path: string }): { removed: boolean } {
    return removeProject(req.path)
  },

  /** 设置封面：复制到 `<工程>/cover/cover.<ext>` 并更新注册表（png/jpg/webp ≤10MB） */
  setCover(req: { path: string; sourceFile: string }): ProjectRegistryRow {
    return setCover(req)
  },

  /** 移除封面：删文件 + 清空 `cover_rel_path` */
  clearCover(req: { path: string }): ProjectRegistryRow {
    return clearCover(req)
  },

  lastOpened(): { path: string | null } {
    return { path: getLastOpened() }
  },

  /**
   * 启动决策（R-041）—— 只读，不建库、不修复、不删除记录。
   *
   * 1. 显式 `--project <路径>` 最优先：健康 → 进入；否则回「我的项目」并给原因
   *    （**不**回退到上次项目：用户明确指定了目标）。
   * 2. 否则取注册表里 lastOpened 最新的未归档项目：用 `checkProjectOpen`
   *    做完整校验（目录 / project.db / integrity_check / manifest 身份）。
   * 3. 没有历史 → `none`；候选校验失败 → `reject` + 具体原因，记录保持不动。
   */
  startup(req: { explicitPath?: string | null } = {}): StartupDecision {
    const explicit = (req.explicitPath ?? '').trim()
    if (explicit) {
      const check = checkProjectOpen(explicit, { integrity: true })
      if (check.ok) {
        return {
          action: 'open', source: 'explicit', path: explicit, name: null, reason: null,
        }
      }
      return {
        action: 'reject',
        source: 'explicit',
        path: explicit,
        name: null,
        reason: check.reason ?? mainI18n.t('mainApi.registry.explicitCannotOpen'),
      }
    }

    const candidate = latestOpenedRow(listProjects())
    if (!candidate) {
      return { action: 'none', source: 'none', path: null, name: null, reason: null }
    }

    const check = checkProjectOpen(candidate.path, {
      registryEntityId: candidate.entityId,
      integrity: true,
    })
    if (check.ok) {
      return {
        action: 'open',
        source: 'lastOpened',
        path: candidate.path,
        name: candidate.name,
        reason: null,
      }
    }
    return {
      action: 'reject',
      source: 'lastOpened',
      path: candidate.path,
      name: candidate.name,
      reason: check.reason ?? mainI18n.t('mainApi.registry.lastOpenedCannotOpen'),
    }
  },
}
