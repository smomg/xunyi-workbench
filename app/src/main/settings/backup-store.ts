/**
 * 备份记录 —— `<dataDir>/app.db` 的 `backup_record` 表（UI-14）。
 *
 * 记录不能替代备份文件存在性证明：每次使用前重新检查（`界面设计讨论15.txt:829-837`）。
 * 字段口径 8 项：备份 ID / 类型 / 项目 ID / 路径 / 创建时间 / 大小 / 校验状态 / 格式版本。
 */

import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { registryDbPath } from '../registry/store.ts'
import { openDb } from '../db/connection.ts'

export type BackupKind = 'project' | 'global'
/**
 * 校验状态。`partial`（U14-18）= 备份包本身可校验，但数据库引用清单里有缺失 /
 * 复制期间项目目录发生变化 —— 只能算「部分一致」，不能标记为有效。
 * 只扩展取值，不改表结构（列是 TEXT，项目约定：会演进的枚举由领域层校验）。
 */
export type BackupVerifyStatus = 'valid' | 'partial' | 'invalid' | 'unknown'

export interface BackupRecord {
  id: string
  kind: BackupKind
  projectId: string | null
  projectName: string | null
  projectPath: string | null
  path: string
  createdAt: number
  sizeBytes: number
  verifyStatus: BackupVerifyStatus
  formatVersion: number
}

const DDL = `
CREATE TABLE IF NOT EXISTS backup_record (
  backup_id       TEXT PRIMARY KEY,
  kind            TEXT NOT NULL,
  project_id      TEXT,
  project_name    TEXT,
  project_path    TEXT,
  backup_path     TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  size_bytes      INTEGER NOT NULL,
  verify_status   TEXT NOT NULL,
  format_version  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_backup_record_kind ON backup_record(kind, created_at DESC);
`

function toRecord(raw: Record<string, unknown>): BackupRecord {
  return {
    id: String(raw.backup_id ?? ''),
    kind: raw.kind === 'global' ? 'global' : 'project',
    projectId: raw.project_id === null || raw.project_id === undefined ? null : String(raw.project_id),
    projectName: raw.project_name === null || raw.project_name === undefined ? null : String(raw.project_name),
    projectPath: raw.project_path === null || raw.project_path === undefined ? null : String(raw.project_path),
    path: String(raw.backup_path ?? ''),
    createdAt: Number(raw.created_at ?? 0),
    sizeBytes: Number(raw.size_bytes ?? 0),
    verifyStatus: raw.verify_status === 'valid' || raw.verify_status === 'invalid'
      || raw.verify_status === 'partial'
      ? raw.verify_status
      : 'unknown',
    formatVersion: Number(raw.format_version ?? 0),
  }
}

function withDb<T>(fn: (db: DatabaseSync) => T): T {
  const file = registryDbPath()
  mkdirSync(dirname(file), { recursive: true })
  const db = openDb(file)
  try {
    db.exec(DDL)
    return fn(db)
  } finally {
    try { db.close() } catch { /* 已关闭 */ }
  }
}

export function insertBackupRecord(record: BackupRecord): BackupRecord {
  withDb((db) => {
    db.prepare(
      `INSERT INTO backup_record(
         backup_id, kind, project_id, project_name, project_path,
         backup_path, created_at, size_bytes, verify_status, format_version
       ) VALUES(?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(backup_id) DO UPDATE SET
         size_bytes = excluded.size_bytes,
         verify_status = excluded.verify_status,
         format_version = excluded.format_version`,
    ).run(
      record.id,
      record.kind,
      record.projectId,
      record.projectName,
      record.projectPath,
      record.path,
      record.createdAt,
      record.sizeBytes,
      record.verifyStatus,
      record.formatVersion,
    )
  })
  return record
}

export function updateBackupVerifyStatus(id: string, status: BackupVerifyStatus): void {
  withDb((db) => {
    db.prepare('UPDATE backup_record SET verify_status = ? WHERE backup_id = ?').run(status, id)
  })
}

export function listBackupRecords(filter: { kind?: BackupKind; projectPath?: string } = {}): BackupRecord[] {
  return withDb((db) => {
    const where: string[] = []
    const args: (string | number)[] = []
    if (filter.kind) {
      where.push('kind = ?')
      args.push(filter.kind)
    }
    if (filter.projectPath) {
      where.push('project_path = ?')
      args.push(filter.projectPath)
    }
    const sql = `SELECT * FROM backup_record${where.length > 0 ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC`
    const rows = db.prepare(sql).all(...args) as Record<string, unknown>[]
    return rows.map(toRecord)
  })
}
