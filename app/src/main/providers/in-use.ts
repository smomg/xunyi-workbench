/**
 * 运行中任务占用检查 —— 删除服务商 / 模型前的安全闸门（UI-13 §11）。
 *
 * 服务商与模型是**应用级配置**，而任务记录在各自工程的 `project.db`；
 * 所以这里跨已登记工程只读扫描 `doc_job`，只数「还会继续跑」的四态：
 *   pending / submitting / queued / generating
 * 终态（succeeded / failed / unknown / cancelled）不算占用。
 *
 * 打不开的项目直接跳过：一个坏项目不能挡住全局配置的删除；
 * 但也绝不因此把数量当成 0 之外的东西 —— 能读几个工程就统计几个。
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { FILES } from '../project/layout.ts'
import { listProjects } from '../registry/store.ts'

/** 「运行中」口径：R-028 的 8 态里还会继续推进的四态 */
export const RUNNING_JOB_STATUSES = ['pending', 'submitting', 'queued', 'generating'] as const

export interface RunningJobUsage {
  /** 运行中任务数 */
  runningJobs: number
  /** 有运行中任务的工程名（去重，用于提示影响范围） */
  projects: string[]
}

/**
 * 统计某个服务商（可选再限定模型）在当前已登记工程里的运行中任务数。
 * 只读：不创建库、不迁移、不改任何任务。
 */
export function countRunningJobs(filter: { providerId: string; modelId?: string }): RunningJobUsage {
  const providerId = String(filter.providerId ?? '').trim()
  const modelId = filter.modelId === undefined ? null : String(filter.modelId).trim()
  if (!providerId || modelId === '') return { runningJobs: 0, projects: [] }

  let runningJobs = 0
  const projects: string[] = []
  const sql = modelId
    ? `SELECT COUNT(*) AS n FROM doc_job
       WHERE provider_id = ? AND model_id = ? AND status IN ('pending', 'submitting', 'queued', 'generating')`
    : `SELECT COUNT(*) AS n FROM doc_job
       WHERE provider_id = ? AND status IN ('pending', 'submitting', 'queued', 'generating')`

  for (const project of listProjects()) {
    const dbPath = join(project.path, FILES.db)
    if (!existsSync(dbPath)) continue
    let db: DatabaseSync | null = null
    try {
      db = new DatabaseSync(dbPath, { readOnly: true })
      db.exec('PRAGMA busy_timeout = 3000')
      const row = db.prepare(sql).get(
        ...(modelId ? [providerId, modelId] : [providerId]),
      ) as { n?: number } | undefined
      const n = Number(row?.n ?? 0)
      if (Number.isFinite(n) && n > 0) {
        runningJobs += n
        projects.push(project.name || project.path)
      }
    } catch {
      // 单个工程不可读 → 跳过，不影响其它工程；删除仍由「有数量才拒绝」保护
    } finally {
      try { db?.close() } catch { /* 已关闭 */ }
    }
  }
  return { runningJobs, projects }
}
