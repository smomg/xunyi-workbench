/**
 * 启动检查：应用级「未完成任务」只读汇总（UI-14 §5.3-B）。
 *
 * 只读任务中心聚合结果，**不刷新服务商状态、不重新提交、不改变任何任务状态**。
 * 是否执行这次检查由应用设置 `checkUnfinishedTasks` 决定（默认开启），
 * 界面拿到结果后只做启动提示。
 */

import type { UnfinishedTasksSummaryView } from '../../shared/ipc-contract.ts'
import { listTaskCenter } from '../workbench/task-center.ts'

/** 未完成 = 待提交 / 提交中 / 排队中 / 生成中 / 状态未知 */
export function unfinishedTasksSummary(): UnfinishedTasksSummaryView {
  const result = listTaskCenter({ limit: 1000 })
  let pending = 0
  let running = 0
  let unknown = 0
  let downloadFailed = 0
  const projects = new Set<string>()

  for (const row of result.rows) {
    if (row.projectUnavailable) continue
    if (row.fileStatus === 'download_failed') downloadFailed += 1
    if (row.status === 'pending') pending += 1
    else if (row.status === 'submitting' || row.status === 'queued' || row.status === 'generating') running += 1
    else if (row.status === 'unknown') unknown += 1
    else continue
    projects.add(row.projectPath)
  }

  return {
    pending,
    running,
    unknown,
    downloadFailed,
    total: pending + running + unknown,
    projectCount: projects.size,
    /** 结果被聚合接口的条数上限截断：界面不得把它当作完整统计 */
    truncated: result.total > result.rows.length,
  }
}
