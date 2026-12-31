/**
 * 全局 `app.db` 的迁移链 —— 与工程库（`db/migrations.ts`）分开。
 *
 * 为什么分开：`app.db` 只放「本机见过哪些工程」和界面偏好，没有 `meta` 表，
 * 也不该为了复用工程库的迁移器而在里面建一张 `meta`。这里用 SQLite 自带的
 * `PRAGMA user_version` 当进度标记，语义与工程库的 `meta.schema_version` 一致。
 *
 * 规矩照抄工程库：
 *  - 每个迁移在一个事务里执行，失败整体回滚；
 *  - 号段约定（设计《05-数据库完整性治理》§2 D7）：工程库 1–199、app.db 200–299；
 *    现有 36/37 是 app.db 的历史号段，保持不动；新 app.db 迁移从 200 起；
 *  - 已发布的迁移永不修改。
 *
 * 基线 DDL（`registry/store.ts` 的 `DDL`）保持迁移 35 时的样子（没有 cover 列），
 * 新库先建基线表、再由迁移 36 加列 —— 新库与老库走同一条迁移路径。
 */

import type { DatabaseSync } from 'node:sqlite'
import { SQL_036_PROJECT_COVER } from './sql/036-project-cover.ts'
import { SQL_037_REGISTRY_ENTITY } from './sql/037-registry-entity.ts'

export interface AppMigration {
  version: number
  name: string
  sql: string
}

export const APP_MIGRATIONS: readonly AppMigration[] = [
  { version: 36, name: 'project-cover', sql: SQL_036_PROJECT_COVER },
  { version: 37, name: 'registry-entity', sql: SQL_037_REGISTRY_ENTITY },
]

export const APP_TARGET_VERSION = APP_MIGRATIONS.reduce(
  (max, m) => Math.max(max, m.version),
  0,
)

/** 读 app.db 的当前 schema 版本（`PRAGMA user_version`，空库 = 0） */
export function appVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined
  const v = Number(row?.user_version ?? 0)
  return Number.isFinite(v) ? v : 0
}

export function migrateApp(db: DatabaseSync): { from: number; to: number; applied: number[] } {
  const from = appVersion(db)
  const applied: number[] = []
  const ordered = [...APP_MIGRATIONS].sort((a, b) => a.version - b.version)

  for (const m of ordered) {
    if (m.version <= from) continue
    db.exec('BEGIN')
    try {
      db.exec(m.sql)
      // PRAGMA 不能参数化；版本号来自本文件里的常量，不是外部输入
      db.exec(`PRAGMA user_version = ${Math.trunc(m.version)}`)
      db.exec('COMMIT')
      applied.push(m.version)
    } catch (err) {
      db.exec('ROLLBACK')
      throw new Error(`app.db 迁移 ${m.version}（${m.name}）失败：${(err as Error).message}`)
    }
  }

  return { from, to: appVersion(db), applied }
}
