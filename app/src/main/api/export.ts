/**
 * exportApi —— UI-12 交付中心的应用层入口。
 *
 * 只做「会话 + 领域函数」的拼装；规则在 `project/export.ts`。
 * 目录选择由 Main 层注入（`system.pickDirectory`），这里只接收绝对路径；
 * 打开文件夹走 `util/open-path.ts`（E-31：不再横向 import 其他 Api）。
 */

import type { DatabaseSync } from 'node:sqlite'
import type {
  ExportContent,
  ExportFolderNames,
  ExportMaterials,
  ExportNamingMode,
  ExportPlan,
  ExportProgress,
  ExportProjectDocFormat,
  ExportProjectDocKind,
  ExportRecordDetail,
  ExportRecordRow,
  ExportReport,
  ExportScope,
  ExportVersionMode,
} from '@shared/ipc-contract'
import { withSession } from './session.ts'
import {
  openAbsolutePath,
  type OpenPathResult,
  type PathOpener,
} from '../util/open-path.ts'
import {
  deliveryRecordDetail,
  ExportError,
  exportPackage,
  listDeliveryRecords,
  listMaterials,
  planExport,
  resumeExport,
  retryFailedExport,
} from '../project/export.ts'
import {
  projectLogError,
  projectLogInfo,
  projectLogWarn,
} from '../project/project-log.ts'
import mainI18n from '../i18n.ts'

interface PlanReq {
  root: string
  scope: ExportScope
  episodeBizId?: string
  shotBizIds?: string[]
  selection: ExportContent
  versionMode: ExportVersionMode
  namingMode?: ExportNamingMode
  folderNames?: Partial<ExportFolderNames>
  projectDocKinds?: ExportProjectDocKind[]
  projectDocFormat?: ExportProjectDocFormat
  manualVersions?: string[]
  otherMediaIds?: string[]
  packageName?: string
  targetDir?: string
}

/** export.run：普通导出必填 scope/selection/versionMode/targetDir；重试 / 续跑 / 再次交付可省 */
interface RunReq {
  root: string
  scope?: ExportScope
  episodeBizId?: string
  shotBizIds?: string[]
  selection?: ExportContent
  versionMode?: ExportVersionMode
  namingMode?: ExportNamingMode
  folderNames?: Partial<ExportFolderNames>
  projectDocKinds?: ExportProjectDocKind[]
  projectDocFormat?: ExportProjectDocFormat
  manualVersions?: string[]
  otherMediaIds?: string[]
  packageName?: string
  targetDir?: string
  fromExportId?: number
  retryFailedOnly?: boolean
  /** 续跑已中断的交付：写回原包目录，已有同哈希文件跳过、不同加后缀（U12-02） */
  resumeExportId?: number
}

/**
 * 交付进度推送口（U12-01）。Main 层注入（Electron = webContents.send，
 * web 测试台 = SSE）；没注入（纯 Node 自检）时静默跳过，复制逻辑不受影响。
 */
let progressSink: ((progress: ExportProgress) => void) | null = null

export function setExportProgressSink(fn: ((progress: ExportProgress) => void) | null): void {
  progressSink = fn
}

function progressOf(): ((progress: ExportProgress) => void) | undefined {
  const sink = progressSink
  if (!sink) return undefined
  return (progress) => {
    try {
      sink(progress)
    } catch {
      // 推送失败不能影响交付本身（渲染进程正在关 / 断线）
    }
  }
}

function planInput(root: string, req: PlanReq) {
  return {
    root,
    scope: req.scope,
    episodeBizId: req.episodeBizId,
    shotBizIds: req.shotBizIds,
    selection: req.selection,
    versionMode: req.versionMode,
    namingMode: req.namingMode,
    folderNames: req.folderNames,
    projectDocKinds: req.projectDocKinds,
    projectDocFormat: req.projectDocFormat,
    manualVersions: req.manualVersions,
    otherMediaIds: req.otherMediaIds,
    packageName: req.packageName,
    targetDir: req.targetDir,
  }
}

/** export.run 的实体：普通导出 / 只重试失败项 / 续跑中断记录 */
async function runExport(db: DatabaseSync, req: RunReq): Promise<ExportReport> {
  const fromId = Number(req.fromExportId)
  const hasFrom = Number.isFinite(fromId) && fromId > 0
  const resumeId = Number(req.resumeExportId)
  const hasResume = Number.isFinite(resumeId) && resumeId > 0
  const onProgress = progressOf()

  if (hasResume) {
    return resumeExport(db, req.root, resumeId, onProgress)
  }
  if (req.retryFailedOnly) {
    if (!hasFrom) {
      throw new ExportError('missingRecord', mainI18n.t('mainApi.export.missingRecord'))
    }
    return retryFailedExport(db, req.root, fromId, onProgress)
  }

  const targetDir = String(req.targetDir ?? '').trim()
  if (!targetDir) throw new ExportError('badTarget', mainI18n.t('mainExport.errors.noExportDir'))
  if (!req.scope || !req.selection || !req.versionMode) {
    throw new ExportError('badRequest', mainI18n.t('mainApi.export.badRequest'))
  }
  const plan = planExport(db, {
    root: req.root,
    scope: req.scope,
    episodeBizId: req.episodeBizId,
    shotBizIds: req.shotBizIds,
    selection: req.selection,
    versionMode: req.versionMode,
    namingMode: req.namingMode,
    folderNames: req.folderNames,
    projectDocKinds: req.projectDocKinds,
    projectDocFormat: req.projectDocFormat,
    manualVersions: req.manualVersions,
    otherMediaIds: req.otherMediaIds,
    packageName: req.packageName,
    targetDir,
  })
  if (!plan.canExport) {
    const detail = plan.errors
      .map((e) => e.message)
      .slice(0, 3)
      .join(mainI18n.t('mainApi.export.detailSeparator'))
    throw new ExportError('precheckFailed', mainI18n.t('mainApi.export.precheckFailed', { detail }))
  }
  if (plan.stats.items === 0) {
    throw new ExportError('noItems', mainI18n.t('mainApi.export.noItems'))
  }
  return exportPackage(db, req.root, plan, targetDir, {
    ...(hasFrom ? { freshPackageDir: true } : {}),
    ...(onProgress ? { onProgress } : {}),
  })
}

export const exportApi = {
  /** 只读检查：分组 + 默认选择 + 告警，不落库 */
  async plan(req: PlanReq): Promise<ExportPlan> {
    return withSession(req.root, (db) => planExport(db, planInput(req.root, req)))
  },

  /**
   * 执行导出：内部先 plan 再执行；targetDir 只作为父目录。
   * `retryFailedOnly` = 只重试失败项（同一交付目录）；
   * `resumeExportId` = 续跑中断记录（同一交付目录，已有同哈希文件跳过）；
   * `fromExportId` = 再次交付（配置由界面载入并确认；包目录重名时换新，不覆盖历史）。
   */
  async run(req: RunReq): Promise<ExportReport> {
    // 复制要跨 await（异步 fs，主进程不被逐文件 IO 卡住）—— 所以直接取会话连接，
    // 不把长任务包在同步回调里（与 api/session.ts 的说明一致）。
    try {
      const report = await withSession(req.root, (db) => runExport(db, req))
      // 项目级日志（`<root>/logs/`）：只记结果摘要，不记文件内容
      const summary = `${report.packageName}：成功 ${report.succeeded} / 失败 ${report.failed}`
        + ` / 跳过 ${report.skipped} → ${report.packageDir}`
      if (report.failed > 0 || report.status === 'partial') {
        projectLogWarn(req.root, 'export', `导出部分失败：${summary}`)
      } else {
        projectLogInfo(req.root, 'export', `导出完成：${summary}`)
      }
      return report
    } catch (e) {
      projectLogError(req.root, 'export', `导出失败：${(e as Error)?.message ?? String(e)}`)
      throw e
    }
  },

  /** 交付记录（新→旧） */
  async records(req: { root: string }): Promise<ExportRecordRow[]> {
    return withSession(req.root, (db) => listDeliveryRecords(db))
  },

  /** 一条交付记录的明细（版本快照 / 失败原因） */
  async recordDetail(req: { root: string; exportId: number }): Promise<ExportRecordDetail> {
    return withSession(req.root, (db) => deliveryRecordDetail(db, req.exportId))
  },

  /** 中间列表：镜头版本 + 资产参考图 + 其他媒体候选（只读） */
  async materials(req: {
    root: string
    namingMode?: ExportNamingMode
    folderNames?: Partial<ExportFolderNames>
  }): Promise<ExportMaterials> {
    return withSession(req.root, (db) => listMaterials(db, req.root, req.namingMode, req.folderNames))
  },

  /** 打开交付目录：领域/工具层校验 + Main 注入的 opener（无 opener 时返回 ok=false） */
  async openFolder(req: { path: string }, opener: PathOpener | null): Promise<OpenPathResult> {
    return openAbsolutePath(req?.path, opener)
  },
}
