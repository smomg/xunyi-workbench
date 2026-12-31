/**
 * 工程会话 —— 一个工程一个长连接，不再每次调用开关库。
 *
 * 之前每个 handler 都 `openDb → 用 → close`：单次能跑，但一次 UI 操作往往要连打
 * 三四个查询（镜头表 + 过期 + 成本），每次都重开 WAL、重建连接，纯浪费。
 *
 * 这里只做缓存与生命周期，**不碰业务**。
 */

import type { DatabaseSync } from 'node:sqlite'
import { closeQuietly, openDb, walCheckpoint } from '../db/connection.ts'
import { join, resolve } from 'node:path'
import { FILES } from '../project/layout.ts'

interface Session {
  db: DatabaseSync
  openedAt: number
  lastUsedAt: number
}

const sessions = new Map<string, Session>()

/** 规范化：同一个工程的大小写/尾斜杠不同不该开两个连接 */
export function normalizeRoot(root: string): string {
  const abs = resolve(root)
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

function dbPathOf(root: string): string {
  return join(root, FILES.db)
}

/**
 * 直接取工程连接。
 * 用于**跨 await 的长任务**（导出渲染几十秒）—— 这种场景不能把连接包在回调里。
 * 注意：长任务期间别在同一工程上并发写。
 */
export function sessionDb(root: string): DatabaseSync {
  const key = normalizeRoot(root)
  let s = sessions.get(key)
  if (!s) {
    s = { db: openDb(dbPathOf(root)), openedAt: Date.now(), lastUsedAt: Date.now() }
    sessions.set(key, s)
  }
  s.lastUsedAt = Date.now()
  return s.db
}

/** 取（或建）工程会话。同一 root 复用连接。 */
export function withSession<T>(root: string, fn: (db: DatabaseSync) => T): T {
  return fn(sessionDb(root))
}

/** 显式关掉某个工程的会话（工程被删/被换时用） */
export function closeSession(root: string): void {
  const key = normalizeRoot(root)
  const s = sessions.get(key)
  if (!s) return
  closeQuietly(s.db)
  sessions.delete(key)
}

/** 关掉全部 —— 应用退出前调 */
export function closeAllSessions(): void {
  for (const [, s] of sessions) closeQuietly(s.db)
  sessions.clear()
}

/**
 * 退出前给每个打开的工程做一次 WAL checkpoint（设计 §2 D6）。
 * 在关连接之前调：之后 WAL 文件正常截断，下次打开不必重放一大段日志。
 * 不删任何数据；某个库 busy 或已关闭都只记结果，不拦截退出。
 */
export function checkpointAllSessions(): { checked: number; ok: number } {
  let checked = 0
  let ok = 0
  for (const [, s] of sessions) {
    checked += 1
    try {
      if (walCheckpoint(s.db).ok) ok += 1
    } catch {
      /* 已关闭 / 打不开：跳过，退出流程继续 */
    }
  }
  return { checked, ok }
}

/** 当前打开着的会话数（自检与诊断用） */
export function sessionCount(): number {
  return sessions.size
}

/** 空闲多久的会话可以被回收（默认 10 分钟） */
export const IDLE_CLOSE_MS = 10 * 60 * 1000

/** 回收空闲会话。W21 的队列空闲时定期调它。 */
export function reclaimIdleSessions(now = Date.now()): string[] {
  const closed: string[] = []
  for (const [key, s] of sessions) {
    if (now - s.lastUsedAt > IDLE_CLOSE_MS) {
      closeQuietly(s.db)
      sessions.delete(key)
      closed.push(key)
    }
  }
  return closed
}
