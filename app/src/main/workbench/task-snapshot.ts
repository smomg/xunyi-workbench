/**
 * 任务中心跨项目任务快照缓存（U10-03 / 11.txt §15.5）。
 *
 * 任务数据只存在于各自 `project.db`；项目打不开时若没有缓存就「查无此任务」。
 * 这里把**上次成功读取到的任务行 + 请求快照 + 结果摘要**存进全局 `app_state`，
 * 项目不可访问时用它展示历史行，详情只读。缓存的定位：
 *
 *   · 只用于**展示历史**，绝不是第二套任务库：不写任务状态、不参与调度；
 *   · 每次成功读取项目时刷新；项目可读时永远以项目库为准；
 *   · 只保留最近若干任务（`MAX_JOBS_PER_PROJECT`），避免 app_state 无限膨胀；
 *   · 坏 JSON / 旧版本一律当作没有缓存，不让任务中心整页失败。
 */

import type { TaskCenterResultRow, TaskCenterRow } from '@shared/ipc-contract'

export const TASK_SNAPSHOT_KEY = 'taskCenter.snapshots.v1'
export const TASK_SNAPSHOT_VERSION = 1
export const MAX_JOBS_PER_PROJECT = 300
export const MAX_PROJECTS = 60

/** 缓存的一行任务：列表行 + 详情要用的请求快照与结果摘要 */
export interface CachedTaskJob {
  row: TaskCenterRow
  request: Record<string, unknown> | null
  results: TaskCenterResultRow[]
  /** 失败信息（已脱敏由调用方保证；这里只存原值） */
  errorType: string | null
  errorMessage: string | null
  retryable: boolean
  /** 最近一次状态变化时间（详情兜底用） */
  updatedAt: number
  /** 缓存该行的时间（只用于说明「快照时间」，不参与排序） */
  cachedAt: number
}

export interface CachedTaskProject {
  path: string
  name: string
  updatedAt: number
  jobs: CachedTaskJob[]
}

export interface TaskSnapshotFile {
  version: number
  projects: Record<string, CachedTaskProject>
}

/** 注入式存储：生产用 registry 的 app_state，测试用内存 Map */
export interface TaskSnapshotStore {
  get(key: string): string | null
  set(key: string, value: string | null): void
}

export function projectSnapshotKey(path: string): string {
  const abs = String(path ?? '').trim()
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

function emptyFile(): TaskSnapshotFile {
  return { version: TASK_SNAPSHOT_VERSION, projects: {} }
}

function asProjectList(value: unknown): Record<string, CachedTaskProject> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, CachedTaskProject> = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const p = raw as Partial<CachedTaskProject> | null
    if (!p || typeof p !== 'object' || !Array.isArray(p.jobs)) continue
    out[key] = {
      path: String(p.path ?? key),
      name: String(p.name ?? ''),
      updatedAt: Number(p.updatedAt ?? 0),
      jobs: p.jobs.filter((j): j is CachedTaskJob => (
        Boolean(j) && typeof j === 'object' && Boolean((j as CachedTaskJob).row)
      )),
    }
  }
  return out
}

export function readSnapshotFile(store: TaskSnapshotStore): TaskSnapshotFile {
  try {
    const raw = store.get(TASK_SNAPSHOT_KEY)
    if (!raw) return emptyFile()
    const parsed = JSON.parse(raw) as Partial<TaskSnapshotFile> | null
    if (!parsed || typeof parsed !== 'object') return emptyFile()
    if (parsed.version !== TASK_SNAPSHOT_VERSION) return emptyFile()
    return { version: TASK_SNAPSHOT_VERSION, projects: asProjectList(parsed.projects) }
  } catch {
    return emptyFile()
  }
}

export interface TaskSnapshotDraft {
  path: string
  name: string
  jobs: CachedTaskJob[]
  now?: number
}

/** 一行任务的内容是否与已缓存的一致（比较时忽略「本次缓存时间」cachedAt） */
function sameJobContent(a: CachedTaskJob, b: CachedTaskJob): boolean {
  if (
    a.updatedAt !== b.updatedAt ||
    a.errorType !== b.errorType ||
    a.errorMessage !== b.errorMessage ||
    a.retryable !== b.retryable
  ) return false
  return JSON.stringify(a.row) === JSON.stringify(b.row)
    && JSON.stringify(a.request) === JSON.stringify(b.request)
    && JSON.stringify(a.results) === JSON.stringify(b.results)
}

/** 项目快照内容是否一致（忽略项目 updatedAt 与每行 cachedAt 这类纯时间戳） */
function sameProjectContent(existing: CachedTaskProject | undefined, next: {
  path: string
  name: string
  jobs: CachedTaskJob[]
}): boolean {
  if (!existing) return false
  if (existing.path !== next.path || existing.name !== next.name) return false
  const jobs = next.jobs.slice(0, MAX_JOBS_PER_PROJECT)
  if (existing.jobs.length !== jobs.length) return false
  for (let i = 0; i < jobs.length; i += 1) {
    if (!sameJobContent(existing.jobs[i], jobs[i])) return false
  }
  return true
}

/**
 * 批量写入 / 刷新项目的快照（纯性能优化：同一轮读取只读一次、只写一次整份 JSON）。
 * 语义与逐个调用 writeProjectSnapshot 相同：jobs 由调用方按「最新在前」给，这里只截断；
 * 项目数超过上限时按 updatedAt 保留最近的若干个。没有有效路径时什么都不写。
 * 内容没有变化（只差本轮的 cachedAt / updatedAt 时间戳）时不重写整份 JSON，保留上次的时间戳。
 */
export function writeProjectSnapshots(
  store: TaskSnapshotStore,
  projects: readonly TaskSnapshotDraft[],
): void {
  const valid = projects.filter((p) => projectSnapshotKey(p.path))
  if (valid.length === 0) return
  const file = readSnapshotFile(store)
  const fallbackNow = Date.now()
  let changed = false
  for (const project of valid) {
    const key = projectSnapshotKey(project.path)
    if (sameProjectContent(file.projects[key], project)) continue
    file.projects[key] = {
      path: project.path,
      name: project.name,
      updatedAt: project.now ?? fallbackNow,
      jobs: project.jobs.slice(0, MAX_JOBS_PER_PROJECT),
    }
    changed = true
  }
  if (!changed) return
  const keys = Object.keys(file.projects)
  if (keys.length > MAX_PROJECTS) {
    keys
      .sort((a, b) => (file.projects[b]?.updatedAt ?? 0) - (file.projects[a]?.updatedAt ?? 0))
      .slice(MAX_PROJECTS)
      .forEach((k) => { delete file.projects[k] })
  }
  try {
    store.set(TASK_SNAPSHOT_KEY, JSON.stringify(file))
  } catch {
    // 偏好写不进去不影响任务列表；下次读取项目时会再试
  }
}

/**
 * 写入 / 刷新一个项目的快照。jobs 由调用方按「最新在前」给；这里只截断。
 * 项目数超过上限时按 updatedAt 保留最近的若干个。
 */
export function writeProjectSnapshot(
  store: TaskSnapshotStore,
  project: { path: string; name: string; jobs: CachedTaskJob[]; now?: number },
): void {
  writeProjectSnapshots(store, [project])
}

export function cachedProjectOf(
  store: TaskSnapshotStore,
  path: string,
): CachedTaskProject | null {
  const key = projectSnapshotKey(path)
  if (!key) return null
  return readSnapshotFile(store).projects[key] ?? null
}
