/**
 * UI-15 §21 全局搜索（只读）。
 *
 * 范围：项目名 / 素材文件名 / 任务内容。
 * 不做的事（与 UI-15 一致）：不搜剧本正文、不搜完整提示词、不写库、不刷新任务状态。
 *
 * 跨项目读取各项目 `project.db` 时**只读打开**，打不开的项目直接跳过（不建库、不迁移）。
 */

import type {
  GlobalSearchHit,
  GlobalSearchResult,
} from '../../shared/ipc-contract.ts'
import { JOB_STATUS_LABEL } from '../../shared/status.ts'
import { listProjects } from '../registry/store.ts'
import { listMediaLibrary } from '../media-library/index.ts'
import { listTaskCenter } from '../workbench/task-center.ts'

const MAX_PER_TYPE = 12
const MAX_TOTAL = 60

function pushHit(hits: GlobalSearchHit[], hit: GlobalSearchHit, counts: Map<string, number>): boolean {
  const used = counts.get(hit.type) ?? 0
  if (used >= MAX_PER_TYPE || hits.length >= MAX_TOTAL) return false
  hits.push(hit)
  counts.set(hit.type, used + 1)
  return true
}

export function globalSearch(keyword: string, limit?: number): GlobalSearchResult {
  const kw = keyword.trim()
  if (!kw) return { keyword: '', hits: [], truncated: false }
  const cap = Number.isFinite(limit) && (limit as number) > 0
    ? Math.min(Math.max(Math.floor(limit as number), 1), MAX_TOTAL)
    : MAX_TOTAL

  const projects = listProjects().filter((p) => !p.archived)
  const hits: GlobalSearchHit[] = []
  const counts = new Map<string, number>()
  let truncated = false
  const full = (): boolean => hits.length >= cap
  const lowered = kw.toLowerCase()

  // 1) 项目名
  for (const project of projects) {
    if (full()) { truncated = true; break }
    if (!project.name.toLowerCase().includes(lowered)) continue
    if (!pushHit(hits, {
      type: 'project',
      id: project.path,
      title: project.name || project.path,
      subtitle: `项目 · ${project.path}`,
      projectPath: project.path,
      projectName: project.name || project.path,
    }, counts)) { truncated = true; break }
  }

    // 2) 素材文件名（跨项目，复用素材库同一套查询与筛选口径）
  if (!full()) {
    try {
      const media = listMediaLibrary({
        keyword: kw,
        lifecycle: 'active',
        limit: MAX_PER_TYPE,
      })
      for (const row of media.rows) {
        if (!pushHit(hits, {
          type: 'media',
          id: row.bizId,
          title: row.displayName || row.fileName,
          subtitle: `素材 · ${row.fileName} · ${row.projectName}`,
          projectPath: row.projectPath,
          projectName: row.projectName,
          fileBizId: row.bizId,
        }, counts)) { truncated = true; break }
      }
      if (media.total > media.rows.length) truncated = true
    } catch {
      // 单个项目库坏了不影响其它分组
    }
  }

    // 3) 任务（内容摘要；状态未知不自动重提，仅展示）
  if (!full()) {
    try {
      const tasks = listTaskCenter({ keyword: kw, limit: MAX_PER_TYPE })
      for (const row of tasks.rows) {
        if (!pushHit(hits, {
          type: 'task',
          id: row.jobBizId,
          title: row.content.summary || row.jobBizId,
          subtitle: `任务 · ${JOB_STATUS_LABEL[row.status] ?? row.status} · ${row.projectName}`,
          projectPath: row.projectPath,
          projectName: row.projectName,
          jobBizId: row.jobBizId,
        }, counts)) { truncated = true; break }
      }
      if (tasks.total > tasks.rows.length) truncated = true
    } catch {
      // 任务聚合失败不影响其它分组
    }
  }

  return { keyword: kw, hits: hits.slice(0, cap), truncated }
}
