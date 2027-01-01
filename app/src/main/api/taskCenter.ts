/**
 * taskCenterApi —— UI-10 任务中心的应用层入口。
 *
 * 聚合/筛选/详情全在 `main/workbench/task-center.ts`（只读跨项目读库）；
 * 需要写库的动作（刷新状态 / 重试 / 取消 / 重新下载）经工程会话拿连接，
 * 仍然委托领域函数执行，API 层不写业务。
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type {
  QueuePauseState,
  TaskCenterBatchRetryResult,
  TaskCenterCancelResult,
  TaskCenterDetail,
  TaskCenterHideResult,
  TaskCenterListResult,
  TaskCenterQuery,
  TaskCenterRedownloadResult,
  TaskCenterRefreshResult,
  TaskCenterRetryResult,
  TaskCenterSubmitOneResult,
  TaskCenterSummary,
  TaskCenterVideoContextResult,
} from '@shared/ipc-contract'
import { isQueuePaused, pauseQueue, resumeQueue } from '../settings/app-settings.ts'
import {
  cancelTaskCenter,
  getTaskCenterDetail,
  getTaskCenterVideoContext,
  hideCompletedTasks,
  listTaskCenter,
  redownloadTaskCenter,
  refreshTaskCenter,
  retryBatchTaskCenter,
  retryTaskCenter,
  submitOneTaskCenter,
  summaryTaskCenter,
  TaskCenterError,
} from '../workbench/task-center.ts'
import { FILES } from '../project/layout.ts'
import { sessionDb, withSession } from './session.ts'
import mainI18n from '../i18n.ts'

/** 写动作前先确认是真工程：别让 openDb 在随便一个目录里造出空库 */
function assertProject(root: string): void {
  if (!root || !existsSync(join(root, FILES.db))) {
    throw new TaskCenterError('projectUnavailable', mainI18n.t('mainApi.taskCenter.projectUnavailable'))
  }
}

export const taskCenterApi = {
  list(req: TaskCenterQuery): TaskCenterListResult {
    return listTaskCenter(req)
  },

  summary(req: TaskCenterQuery): TaskCenterSummary {
    return summaryTaskCenter(req)
  },

  detail(req: { projectPath: string; jobBizId: string }): TaskCenterDetail {
    return getTaskCenterDetail(req.projectPath, req.jobBizId)
  },

  /** U10-01：视频任务按提交快照进入 UI-09（镜头 + 输入图片版本都来自快照） */
  videoContext(req: { projectPath: string; jobBizId: string }): TaskCenterVideoContextResult {
    return getTaskCenterVideoContext(req.projectPath, req.jobBizId)
  },

  refresh(req: { projectPath?: string; jobBizIds?: string[] }): Promise<TaskCenterRefreshResult> {
    return refreshTaskCenter(req, (root) => sessionDb(root))
  },

  /** 单条提交：只允许 pending，只提交这一条（失败保持 pending） */
  submitOne(req: { projectPath: string; jobBizId: string }): Promise<TaskCenterSubmitOneResult> {
    assertProject(req.projectPath)
    return withSession(req.projectPath, (db) =>
      submitOneTaskCenter(db, req.projectPath, req.jobBizId))
  },

  retry(req: { projectPath: string; jobBizId: string }): Promise<TaskCenterRetryResult> {
    assertProject(req.projectPath)
    return withSession(req.projectPath, (db) => retryTaskCenter(db, req.projectPath, req.jobBizId))
  },

  /** 批量重试：逐条独立成败；projectPath 省略时按任务号到已登记项目里定位 */
  retryBatch(req: {
    projectPath?: string
    jobBizIds: string[]
  }): Promise<TaskCenterBatchRetryResult> {
    const projectPath = req.projectPath?.trim() || undefined
    if (projectPath) assertProject(projectPath)
    return retryBatchTaskCenter(
      { projectPath, jobBizIds: req.jobBizIds ?? [] },
      (root) => sessionDb(root),
    )
  },

  cancel(req: { projectPath: string; jobBizId: string }): Promise<TaskCenterCancelResult> {
    assertProject(req.projectPath)
    return withSession(req.projectPath, (db) => cancelTaskCenter(db, req.jobBizId))
  },

  redownload(req: { projectPath: string; jobBizId: string }): Promise<TaskCenterRedownloadResult> {
    assertProject(req.projectPath)
    return withSession(req.projectPath, (db) => redownloadTaskCenter(db, req.projectPath, req.jobBizId))
  },

  hideCompleted(req: {
    projectPath?: string
    jobBizIds?: string[]
    hidden?: boolean
  }): TaskCenterHideResult {
    return hideCompletedTasks(req)
  },

  // ---------- 应用级队列暂停（V1 验收清单 G） ----------

  /** 暂停后续提交：pending 不提交，运行中任务继续轮询 */
  pauseQueue(): QueuePauseState {
    return pauseQueue()
  },

  /** 恢复队列：pending 重新交给轮询提交 */
  resumeQueue(): QueuePauseState {
    return resumeQueue()
  },

  /** 当前队列开关状态（界面顶部提示与按钮） */
  queueState(): QueuePauseState {
    return { paused: isQueuePaused() }
  },
}
