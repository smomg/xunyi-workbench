/**
 * 全局项目注册表 —— `<dataDir>/app.db`。
 *
 * 工程自己的数据在 `project.db`（一项目一库）；这里只记「本机见过哪些工程」，
 * 供启动页列项目、恢复上次打开的工程。**只删注册表不删目录**。
 *
 * 与应用数据目录（凭据、配置）同级；工程会被复制 / 分享 / 备份，所以绝不放进工程目录。
 */

import type { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { ProjectRegistryRow } from '@shared/ipc-contract'
import { getAppMeta } from '../app-meta.ts'
import { openDb } from '../db/connection.ts'
import { migrateApp } from '../db/app-migrations.ts'
import mainI18n from '../i18n.ts'

export const REGISTRY_FILE = 'app.db'

/** app_state 里「上次打开的项目」的键名 */
export const LAST_OPENED_KEY = 'lastOpenedProject'

const DDL = `
CREATE TABLE IF NOT EXISTS project_registry (
  path TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_opened_at INTEGER,
  format_version INTEGER
);
CREATE TABLE IF NOT EXISTS app_state (key TEXT PRIMARY KEY, value TEXT);
`

export function registryDbPath(dir?: string): string {
  const base = dir ?? getAppMeta().dataDir
  if (!base) throw new Error(mainI18n.t('mainRegistry.errors.dataDirMissing'))
  return join(base, REGISTRY_FILE)
}

function toRow(raw: Record<string, unknown>): ProjectRegistryRow {
  return {
    path: String(raw.path ?? ''),
    name: String(raw.name ?? ''),
    description: raw.description === null || raw.description === undefined
      ? null
      : String(raw.description),
    archived: Number(raw.archived ?? 0) === 1,
    createdAt: Number(raw.created_at ?? 0),
    lastOpenedAt: raw.last_opened_at === null || raw.last_opened_at === undefined
      ? null
      : Number(raw.last_opened_at),
    formatVersion: raw.format_version === null || raw.format_version === undefined
      ? null
      : Number(raw.format_version),
    coverRelPath: raw.cover_rel_path === null || raw.cover_rel_path === undefined
      ? null
      : String(raw.cover_rel_path),
    entityId: raw.entity_id === null || raw.entity_id === undefined
      ? null
      : String(raw.entity_id),
  }
}

function readRow(db: DatabaseSync, path: string): ProjectRegistryRow | null {
  const raw = db.prepare('SELECT * FROM project_registry WHERE path = ?').get(path) as
    | Record<string, unknown>
    | undefined
  return raw ? toRow(raw) : null
}

/** 读注册表里的一条（没有 = null，不抛错） */
export function getProject(path: string): ProjectRegistryRow | null {
  const p = path.trim()
  if (!p) return null
  return withDb((db) => readRow(db, p))
}

function writeLastOpened(db: DatabaseSync, path: string): void {
  db.prepare(
    `INSERT INTO app_state(key, value) VALUES(?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(LAST_OPENED_KEY, path)
}

/**
 * 打开 / 建表 / 用 / 关。每次调用独立开关连接：
 * 注册表写得很少，换来的是不残留句柄（测试删 dataDir、Windows 上需要）。
 */
function withDb<T>(fn: (db: DatabaseSync) => T): T {
  const file = registryDbPath()
  mkdirSync(dirname(file), { recursive: true })
  const db = openDb(file)
  try {
    // 基线 DDL（迁移 35 时的样子）→ 再跑 app.db 迁移链（当前 36：cover_rel_path）
    db.exec(DDL)
    migrateApp(db)
    return fn(db)
  } finally {
    try { db.close() } catch { /* 已关闭 */ }
  }
}

/** 列表：未归档的在前，其余按最近打开倒序；同时间按创建时间倒序 */
export function listProjects(): ProjectRegistryRow[] {
  return withDb((db) => {
    const rows = db
      .prepare(
        `SELECT * FROM project_registry
         ORDER BY archived ASC, COALESCE(last_opened_at, 0) DESC, created_at DESC`,
      )
      .all() as Record<string, unknown>[]
    return rows.map(toRow)
  })
}

export interface RememberProjectInput {
  path: string
  name?: string
  description?: string
  /** 工程 manifest 的 entityId（UI-02 §8.6 重新定位要比对身份）；不传 = 保留原值 */
  entityId?: string
}

/**
 * 记住一个工程并标记为最近打开：存在则更新名称 / 描述 / last_opened，不存在则插入。
 * 名称不传（或为空）时保留原名；新记录用目录名兜底。
 */
export function rememberProject(input: RememberProjectInput): ProjectRegistryRow {
  const path = input.path.trim()
  if (!path) throw new Error(mainI18n.t('mainRegistry.errors.pathRequired'))
  const givenName = input.name?.trim() ?? ''
  const givenEntity = input.entityId?.trim() || null
  const now = Date.now()

  return withDb((db) => {
    const existing = readRow(db, path)
    if (existing) {
      db.prepare(
        `UPDATE project_registry
         SET name = ?, description = COALESCE(?, description), last_opened_at = ?,
             entity_id = COALESCE(?, entity_id)
         WHERE path = ?`,
      ).run(givenName || existing.name, input.description ?? null, now, givenEntity, path)
    } else {
      db.prepare(
        `INSERT INTO project_registry(path, name, description, archived, created_at, last_opened_at, format_version, entity_id)
         VALUES(?,?,?,0,?,?,NULL,?)`,
      ).run(path, givenName || basename(path), input.description ?? null, now, now, givenEntity)
    }
    writeLastOpened(db, path)
    return readRow(db, path) as ProjectRegistryRow
  })
}

/** 重命名（只改注册表里的显示名，不动工程库） */
export function renameProject(path: string, name: string): ProjectRegistryRow {
  const p = path.trim()
  const n = name.trim()
  if (!p) throw new Error(mainI18n.t('mainRegistry.errors.pathRequired'))
  if (!n) throw new Error(mainI18n.t('mainRegistry.errors.nameRequired'))

  return withDb((db) => {
    const r = db.prepare('UPDATE project_registry SET name = ? WHERE path = ?').run(n, p)
    if (Number(r.changes) === 0) {
      throw new Error(mainI18n.t('mainRegistry.errors.projectNotFound', { path: p }))
    }
    return readRow(db, p) as ProjectRegistryRow
  })
}

/** 归档 / 取消归档 */
export function archiveProject(path: string, archived: boolean): ProjectRegistryRow {
  const p = path.trim()
  if (!p) throw new Error(mainI18n.t('mainRegistry.errors.pathRequired'))

  return withDb((db) => {
    const r = db
      .prepare('UPDATE project_registry SET archived = ? WHERE path = ?')
      .run(archived ? 1 : 0, p)
    if (Number(r.changes) === 0) {
      throw new Error(mainI18n.t('mainRegistry.errors.projectNotFound', { path: p }))
    }
    return readRow(db, p) as ProjectRegistryRow
  })
}

/**
 * 改注册表里的路径 —— 重新定位（UI-02 §8.6）。
 * 只改 `project_registry.path`；工程文件、显示名、归档状态、封面路径都不动。
 * 身份校验不在这里（要读新目录的 manifest），由 `registry/relocate.ts` 先做。
 */
export function relocateProject(path: string, newRoot: string): ProjectRegistryRow {
  const from = path.trim()
  const to = newRoot.trim()
  if (!from) throw new Error(mainI18n.t('mainRegistry.errors.pathRequired'))
  if (!to) throw new Error(mainI18n.t('mainRegistry.errors.newRootRequired'))
  if (from === to) throw new Error(mainI18n.t('mainRegistry.errors.sameLocation'))

  return withDb((db) => {
    // 不覆盖别的记录：新位置已经被登记过时直接拒绝（path 是主键，硬写会撞约束）
    if (readRow(db, to)) {
      throw new Error(mainI18n.t('mainRegistry.errors.locationTaken', { path: to }))
    }
    const r = db.prepare('UPDATE project_registry SET path = ? WHERE path = ?').run(to, from)
    if (Number(r.changes) === 0) {
      throw new Error(mainI18n.t('mainRegistry.errors.projectNotFound', { path: from }))
    }
    // 「上次打开」指向老路径时一并改，避免下次启动去开一个已经不存在的位置
    db.prepare('UPDATE app_state SET value = ? WHERE key = ? AND value = ?')
      .run(to, LAST_OPENED_KEY, from)
    return readRow(db, to) as ProjectRegistryRow
  })
}

/**
 * 写封面相对路径（`cover/cover.<ext>`；null = 移除）。
 * 只改注册表，不碰文件 —— 复制 / 删除文件在 `registry/cover.ts`。
 */
export function setProjectCover(path: string, relPath: string | null): ProjectRegistryRow {
  const p = path.trim()
  if (!p) throw new Error(mainI18n.t('mainRegistry.errors.pathRequired'))

  return withDb((db) => {
    const r = db
      .prepare('UPDATE project_registry SET cover_rel_path = ? WHERE path = ?')
      .run(relPath, p)
    if (Number(r.changes) === 0) {
      throw new Error(mainI18n.t('mainRegistry.errors.projectNotFound', { path: p }))
    }
    return readRow(db, p) as ProjectRegistryRow
  })
}

/** 从列表移除 —— 只删注册表，**不删目录、不删 project.db** */
export function removeProject(path: string): { removed: boolean } {
  const p = path.trim()
  if (!p) throw new Error(mainI18n.t('mainRegistry.errors.pathRequired'))

  return withDb((db) => {
    const r = db.prepare('DELETE FROM project_registry WHERE path = ?').run(p)
    // 上次打开的项目被移出列表 → 顺手清掉，避免下次启动打开一个不该出现的工程
    db.prepare('DELETE FROM app_state WHERE key = ? AND value = ?').run(LAST_OPENED_KEY, p)
    return { removed: Number(r.changes) > 0 }
  })
}

/**
 * 只更新「上次打开」这一个指针（不新增记录）。
 *
 * R-041 的启动判定按 `project_registry.last_opened_at` 取最新，所以这里
 * 同步把已有行的 last_opened_at 也推上去；两处指针必须一致，否则
 * 「注册表里最近打开」与 `app_state` 会各说各话。
 */
export function setLastOpened(path: string): void {
  const p = path.trim()
  if (!p) return
  const now = Date.now()
  withDb((db) => {
    db.prepare('UPDATE project_registry SET last_opened_at = ? WHERE path = ?').run(now, p)
    writeLastOpened(db, p)
  })
}

/**
 * 通用 app_state 读写 —— 只放**界面偏好**（如任务中心的已完成展示清理记录），
 * 业务数据一律进 project.db。
 */
export function getAppState(key: string): string | null {
  return withDb((db) => {
    const row = db.prepare('SELECT value FROM app_state WHERE key = ?').get(key) as
      | { value?: string }
      | undefined
    return row?.value ?? null
  })
}

export function setAppState(key: string, value: string | null): void {
  withDb((db) => {
    if (value === null) {
      db.prepare('DELETE FROM app_state WHERE key = ?').run(key)
      return
    }
    db.prepare(
      `INSERT INTO app_state(key, value) VALUES(?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(key, value)
  })
}

export function getLastOpened(): string | null {
  return withDb((db) => {
    const row = db.prepare('SELECT value FROM app_state WHERE key = ?').get(LAST_OPENED_KEY) as
      | { value?: string }
      | undefined
    const value = row?.value?.trim() ?? ''
    return value || null
  })
}
