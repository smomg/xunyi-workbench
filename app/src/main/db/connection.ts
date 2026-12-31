import { DatabaseSync } from 'node:sqlite'
import type { MaintainCheckpointResult } from '@shared/ipc-contract'

/**
 * 数据库连接。`node:sqlite` 同进程，不起 worker（AD-2）。
 * WAL + 外键 + 忙等，是这套 schema 必须的三条 PRAGMA。
 */
export function openDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec('PRAGMA synchronous = NORMAL')
  // Windows 上安全软件可能瞬时拒绝在 %TEMP% 创建 SQLite statement journal；
  // 临时存储放内存，避免导入等批量写入被 SQLITE_CANTOPEN 打断。
  db.exec('PRAGMA temp_store = MEMORY')
  return db
}

export function closeQuietly(db: DatabaseSync | undefined): void {
  try { db?.close() } catch { /* 已关闭 */ }
}

/**
 * WAL 收尾（设计 §2 D6）：把 WAL 写回主库并截断。
 * `busy=0` 才代表这次真的做完；有别的连接在写时 busy=1，调用方按结果提示即可。
 * **不能在事务里调用**（SQLite 会报错），调之前先提交。
 */
export function walCheckpoint(db: DatabaseSync): MaintainCheckpointResult {
  const row = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as
    | { busy?: number; log?: number; checkpointed?: number }
    | undefined
  const busy = Number(row?.busy ?? 0)
  return {
    ok: busy === 0,
    busy,
    logFrames: Number(row?.log ?? 0),
    checkpointedFrames: Number(row?.checkpointed ?? 0),
  }
}
