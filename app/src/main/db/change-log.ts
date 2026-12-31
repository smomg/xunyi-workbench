/**
 * 变更日志 + 事务封装 —— 架构守则第 3 条：所有写操作写 `change_log`，事务化、可回滚。
 *
 * 用法：
 *   withTransaction(db, { actor: 'user', note: '重命名候选' }, (tx) => {
 *     const before = readSomething()
 *     doTheWrite()
 *     tx.record({ op: 'rename', entity: 'candidate', entityId: 12, before, after: readSomething() })
 *   })
 *
 * change_log 的写入**和业务写入在同一个事务里** —— 业务回滚，日志也一起回滚。
 * 不会出现"日志说有、数据说没有"。
 */

import type { DatabaseSync } from 'node:sqlite'

export type ChangeActor = 'user' | 'system' | 'external'

export interface ChangeInput {
  actor: ChangeActor
  op: string
  entity: string
  entityId?: number | null
  before?: unknown
  after?: unknown
  note?: string
}

export interface TxContext {
  /** 收集一条日志，事务提交时统一写入；回滚则一起丢弃 */
  record(entry: Omit<ChangeInput, 'actor'> & { actor?: ChangeActor }): void
}

export interface TxMeta {
  actor: ChangeActor
  note?: string
}

/** 事务嵌套深度：外层用 BEGIN/COMMIT，内层用 SAVEPOINT/RELEASE */
const depth = new WeakMap<DatabaseSync, number>()
let savepointSeq = 0

function insertLog(db: DatabaseSync, e: ChangeInput): number {
  const r = db
    .prepare(
      `INSERT INTO change_log(at, actor, op, entity, entity_id, before_json, after_json, note)
       VALUES(?,?,?,?,?,?,?,?)`,
    )
    .run(
      Date.now(),
      e.actor,
      e.op,
      e.entity,
      e.entityId ?? null,
      e.before === undefined ? null : JSON.stringify(e.before),
      e.after === undefined ? null : JSON.stringify(e.after),
      e.note ?? null,
    )
  return Number(r.lastInsertRowid)
}

/**
 * 事务 + 自动留痕。
 *
 * ⚠ fn 必须是**同步**函数。`node:sqlite` 是同步 API，事务不能跨 await；
 * 传入 async 函数会破坏原子性，所以这里直接拒绝。
 */
export function withTransaction<T>(db: DatabaseSync, meta: TxMeta, fn: (tx: TxContext) => T): T {
  const d = depth.get(db) ?? 0
  const outer = d === 0
  const sp = `sp_${d}_${savepointSeq++}`
  const pending: ChangeInput[] = []
  const tx: TxContext = {
    record: (entry) => {
      pending.push({ actor: meta.actor, ...entry })
    },
  }

  if (outer) db.exec('BEGIN IMMEDIATE')
  else db.exec(`SAVEPOINT ${sp}`)
  depth.set(db, d + 1)

  try {
    const value = fn(tx)
    if (value && typeof (value as { then?: unknown }).then === 'function') {
      throw new Error('withTransaction 的 fn 必须是同步函数 —— 事务不能跨 await')
    }
    for (const e of pending) insertLog(db, e)
    if (outer) db.exec('COMMIT')
    else db.exec(`RELEASE ${sp}`)
    depth.set(db, d)
    return value
  } catch (err) {
    try {
      if (outer) db.exec('ROLLBACK')
      else db.exec(`ROLLBACK TO ${sp}; RELEASE ${sp}`)
    } catch { /* 事务可能已被 SQLite 自动回滚 */ }
    depth.set(db, d)
    throw err
  }
}

export function isInTransaction(db: DatabaseSync): boolean {
  return (depth.get(db) ?? 0) > 0
}

// ---------- 只读查询（调试与「操作历史」界面用） ----------

export interface ChangeLogRow {
  id: number
  at: number
  actor: string
  op: string
  entity: string
  entityId: number | null
  before: unknown
  after: unknown
  note: string | null
}

export function readChangeLog(db: DatabaseSync, limit = 50): ChangeLogRow[] {
  const rows = db
    .prepare(
      `SELECT id, at, actor, op, entity, entity_id, before_json, after_json, note
       FROM change_log ORDER BY at DESC, id DESC LIMIT ?`,
    )
    .all(limit) as Record<string, unknown>[]
  return rows.map((r) => ({
    id: Number(r.id),
    at: Number(r.at),
    actor: String(r.actor),
    op: String(r.op),
    entity: String(r.entity),
    entityId: r.entity_id === null ? null : Number(r.entity_id),
    before: r.before_json ? JSON.parse(String(r.before_json)) : null,
    after: r.after_json ? JSON.parse(String(r.after_json)) : null,
    note: r.note === null ? null : String(r.note),
  }))
}

export function countChangeLog(db: DatabaseSync): number {
  const r = db.prepare(`SELECT COUNT(*) AS n FROM change_log`).get() as { n: number } | undefined
  return r?.n ?? 0
}
