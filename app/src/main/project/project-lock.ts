/**
 * 工程锁（设计《05》§2 D8，审计 E-19）—— 解决「另一台电脑 / 另一个进程同时打开同一个工程目录」的
 * **提示与接管留痕**；同机单实例仍由 `app.requestSingleInstanceLock()` 保证，本模块不改它。
 *
 * 文件：`<root>/.wb-project.lock`，内容 JSON：
 *   { pid, hostname, createdAt, startedAt, entityId }
 *   · `createdAt` / `startedAt` 是同一个时间（ms）；`startedAt` 是历史字段，继续写入以兼容旧锁。
 *
 * 规则（全部集中在本模块）：
 *   · 打开工程时写锁；关闭 / 切换工程时释放本进程写的锁；
 *   · 已有锁且 24h 内：
 *       - 同机同 pid  = 自己的锁，不提示；
 *       - 同机异 pid  = 另一个进程占用 → 提示「可能被占用」；
 *       - 异机        = 另一台电脑占用 → 提示「可能被占用」；
 *     两种情况都**允许强制打开**，但强制打开必须在项目库写 change_log
 *     （`project.lock.force_open`，含旧锁信息）并记应用日志；
 *   · 超过 24h 视为残留，可直接覆盖，不提示、不记强制打开；
 *   · 坏锁 / 读不到按没有锁处理（不阻断打开）。
 *
 * 纯判定（`projectLockStateOf` / `lockWarningOf`）与文件 IO、日志分开，测试不启动 Electron。
 */

import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname as osHostname } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { withTransaction } from '../db/change-log.ts'
import { logWarn } from '../settings/log.ts'
import mainI18n from '../i18n.ts'

export const PROJECT_LOCK_FILE = '.wb-project.lock'
/** 24h 内的异地 / 异进程锁才提示；更久视为残留 */
export const PROJECT_LOCK_TTL_MS = 24 * 60 * 60 * 1000
/** 原话由任务约定，界面与 open-check 都用这一句 */
export let PROJECT_LOCK_WARNING = mainI18n.t('mainProjectCore.lock.warning')
mainI18n.on('languageChanged', () => {
  PROJECT_LOCK_WARNING = mainI18n.t('mainProjectCore.lock.warning')
})

export interface ProjectLockInfo {
  pid: number
  hostname: string
  /** 写锁时间（ms）；与 `startedAt` 同值 */
  createdAt: number
  /** 历史字段（05 D8 的「时间」）；继续写入以兼容旧锁 */
  startedAt: number
  entityId: string
}

export type ProjectLockStatus = 'absent' | 'own' | 'stale' | 'occupied'
export type ProjectLockOwner = 'self' | 'other-host' | 'other-process'

export interface ProjectLockState {
  status: ProjectLockStatus
  /** occupied / stale 时说明占用方；own = self；absent = null */
  owner: ProjectLockOwner | null
}

export interface ProjectLockInspection extends ProjectLockState {
  lock: ProjectLockInfo | null
  /** 非阻断提示；只有 occupied 才有 */
  warning: string | null
}

/** 强制打开 / 残留覆盖的结果（测试与 API 用） */
export interface ProjectLockAcquisition {
  /** 是否因未过期占用而强制打开（此时已写 change_log + 应用日志） */
  forced: boolean
  /** 旧锁是否已过期（残留，直接覆盖） */
  stale: boolean
  previous: ProjectLockInfo | null
  lock: ProjectLockInfo
}

export function projectLockPath(root: string): string {
  return join(String(root ?? '').trim(), PROJECT_LOCK_FILE)
}

/** 解析锁文件内容；坏 JSON / 缺字段一律返回 null（当作没有锁，不阻断打开） */
export function parseProjectLock(raw: string | null | undefined): ProjectLockInfo | null {
  if (!raw || !String(raw).trim()) return null
  let data: unknown
  try {
    data = JSON.parse(String(raw))
  } catch {
    return null
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const o = data as Record<string, unknown>
  const pid = Number(o.pid)
  const hostname = String(o.hostname ?? '').trim()
  // 旧锁只有 startedAt，新锁两个都写：互相兜底。
  const createdAt = Number(o.createdAt ?? o.startedAt)
  const startedAt = Number(o.startedAt ?? o.createdAt)
  const entityId = String(o.entityId ?? '').trim()
  if (!Number.isFinite(pid) || pid <= 0) return null
  if (!hostname) return null
  if (!Number.isFinite(createdAt) || createdAt <= 0) return null
  if (!Number.isFinite(startedAt) || startedAt <= 0) return null
  return { pid, hostname, createdAt, startedAt, entityId }
}

/**
 * 锁状态（TTL / 同机异进程 / 异机）的唯一判定入口。
 * 顺序：过期优先于归属（过期锁一律当残留，可覆盖）。
 */
export function projectLockStateOf(
  lock: ProjectLockInfo | null,
  now = Date.now(),
  hostname = osHostname(),
  pid = process.pid,
): ProjectLockState {
  if (!lock) return { status: 'absent', owner: null }
  const sameHost = lock.hostname === hostname
  const owner: ProjectLockOwner = sameHost
    ? (Number(lock.pid) === pid ? 'self' : 'other-process')
    : 'other-host'
  if (now - Number(lock.createdAt) >= PROJECT_LOCK_TTL_MS) return { status: 'stale', owner }
  if (owner === 'self') return { status: 'own', owner }
  return { status: 'occupied', owner }
}

/**
 * 是否该提示「可能被占用」：24h 内 + 不是本进程的锁（异机或同机异进程）。
 * 过期、坏锁、自己的锁都不提示。
 */
export function lockWarningOf(
  lock: ProjectLockInfo | null,
  now = Date.now(),
  hostname = osHostname(),
  pid = process.pid,
): string | null {
  return projectLockStateOf(lock, now, hostname, pid).status === 'occupied'
    ? PROJECT_LOCK_WARNING
    : null
}

/** 读锁；文件不存在 / 坏内容都返回 null */
export function readProjectLock(root: string): ProjectLockInfo | null {
  const p = projectLockPath(root)
  if (!existsSync(p)) return null
  try {
    return parseProjectLock(readFileSync(p, 'utf8'))
  } catch {
    return null
  }
}

/** 读锁 + 判定状态（open-check / API 共用） */
export function inspectProjectLock(
  root: string,
  now = Date.now(),
  hostname = osHostname(),
  pid = process.pid,
): ProjectLockInspection {
  const lock = readProjectLock(root)
  const state = projectLockStateOf(lock, now, hostname, pid)
  return {
    ...state,
    lock,
    warning: state.status === 'occupied' ? PROJECT_LOCK_WARNING : null,
  }
}

/** 本进程写过锁的工程根（退出时统一删） */
const ownedRoots = new Set<string>()

/**
 * 写锁（打开工程时调用）。整体覆盖已有锁；24h 外的残留也在这里被覆盖。
 * 返回实际写入的内容（测试用）。
 */
export function writeProjectLock(
  root: string,
  entityId: string,
  now = Date.now(),
  hostname = osHostname(),
  pid = process.pid,
): ProjectLockInfo {
  const lock: ProjectLockInfo = {
    pid,
    hostname,
    createdAt: now,
    startedAt: now,
    entityId: String(entityId ?? ''),
  }
  const dir = String(root ?? '').trim()
  if (!dir) throw new Error(mainI18n.t('mainProjectCore.lock.rootEmpty'))
  // 已经是本进程的锁就不再重写：打开工程会被 project.info 频繁调用，
  // 反复写会把 createdAt 刷新成"刚打开"，让别的机器看到永远新鲜的锁。
  const current = readProjectLock(dir)
  if (
    current
    && current.pid === pid
    && current.hostname === hostname
    && current.entityId === String(entityId ?? '')
  ) {
    ownedRoots.add(dir)
    return current
  }
  writeFileSync(projectLockPath(dir), JSON.stringify(lock), 'utf8')
  ownedRoots.add(dir)
  return lock
}

function lockDetail(lock: ProjectLockInfo): string {
  const at = Number.isFinite(lock.createdAt)
    ? new Date(lock.createdAt).toISOString()
    : mainI18n.t('mainProjectCore.lock.unknownTime')
  return `pid=${lock.pid} host=${lock.hostname} createdAt=${at} entityId=${lock.entityId || '-'}`
}

/**
 * 打开工程时接管锁：
 *   · 无锁 / 自己的锁 / 过期残留 → 直接写锁；
 *   · 24h 内被另一台电脑或另一个进程占用 → **强制打开**：先接管锁，再在项目库写
 *     `change_log(op='project.lock.force_open')`（before = 旧锁，after = 新锁）并记应用日志。
 *
 * change_log 与业务写入同样留在项目库里；调用方负责在锁设施失败时不阻断打开。
 */
export function acquireProjectLock(
  db: DatabaseSync,
  root: string,
  entityId: string,
  now = Date.now(),
  hostname = osHostname(),
  pid = process.pid,
): ProjectLockAcquisition {
  const previous = readProjectLock(root)
  const state = projectLockStateOf(previous, now, hostname, pid)
  const lock = writeProjectLock(root, entityId, now, hostname, pid)
  if (state.status !== 'occupied' || !previous) {
    return { forced: false, stale: state.status === 'stale', previous, lock }
  }
  const detail = lockDetail(previous)
  withTransaction(
    db,
    { actor: 'system', note: mainI18n.t('mainProjectCore.lock.changeLogNote') },
    (tx) => {
      tx.record({
        op: 'project.lock.force_open',
        entity: 'project_lock',
        entityId: null,
        before: previous,
        after: lock,
        note: mainI18n.t('mainProjectCore.lock.forceOpenNote', {
          detail,
          owner: mainI18n.t(
            state.owner === 'other-host'
              ? 'mainProjectCore.lock.ownerOtherHost'
              : 'mainProjectCore.lock.ownerOtherProcess',
          ),
        }),
      })
    },
  )
  logWarn('project-lock', `强制打开工程 ${root}：原锁 ${detail}`)
  return { forced: true, stale: false, previous, lock }
}

/**
 * 删除本进程写的锁。别台机器写的锁不删（同机不同进程也不删，避免误删）。
 * 返回是否真的删了。
 */
export function releaseProjectLock(root: string): boolean {
  const dir = String(root ?? '').trim()
  if (!dir) return false
  const p = projectLockPath(dir)
  if (!existsSync(p)) {
    ownedRoots.delete(dir)
    return false
  }
  const lock = readProjectLock(dir)
  const isOurs = lock !== null
    && Number(lock.pid) === process.pid
    && lock.hostname === osHostname()
  ownedRoots.delete(dir)
  if (!isOurs) return false
  try {
    rmSync(p, { force: true })
    return true
  } catch {
    return false
  }
}

/** 退出 / 关闭应用时删除本进程写过的全部锁 */
export function releaseAllProjectLocks(): string[] {
  const roots = [...ownedRoots]
  const removed: string[] = []
  for (const root of roots) {
    if (releaseProjectLock(root)) removed.push(root)
  }
  return removed
}

/** 仅测试 / 诊断：当前进程持有锁的工程根（副本） */
export function ownedProjectRoots(): string[] {
  return [...ownedRoots]
}
