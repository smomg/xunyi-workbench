/**
 * projectApi —— 工程级操作。
 */

import type {
  CreateProjectResult,
  HashAuditResult,
  ProjectInfo,
  ProjectMaintainInput,
  ProjectMaintainResult,
  ProjectOverview,
  RefCheckResult,
} from '@shared/ipc-contract'
import { createProject, readProjectInfo } from '../project/create.ts'
import { createProjectInParent } from '../project/create-form.ts'
import { readProjectOverview } from '../project/overview.ts'
import { checkProjectOpen } from '../project/open-check.ts'
import { logOpenDiagnostics } from '../project/diagnostics.ts'
import { maintainProject } from '../project/maintain.ts'
import { acquireProjectLock, releaseProjectLock } from '../project/project-lock.ts'
import { logWarn } from '../settings/log.ts'
import { refCheck, hashAudit } from '../db/integrity-audit.ts'
import { recoverInterruptedExports } from '../project/export.ts'
import { FILES } from '../project/layout.ts'
import { readAppSettingsSafe } from '../settings/app-settings.ts'
import { getProject, rememberProject } from '../registry/store.ts'
import { withSession } from './session.ts'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import mainI18n from '../i18n.ts'

/**
 * 注册表写入失败不能拖垮工程本身：
 * 脚本 / 测试场景没有 `dataDir`，或 app.db 恰好被占用时，建工程与读信息仍要成功。
 */
function rememberQuietly(root: string, name: string, entityId?: string): void {
  try {
    rememberProject({ path: root, name, entityId })
  } catch {
    /* ignore —— 注册表是便利设施，不是工程数据 */
  }
}

/**
 * 概览里来自全局注册表的三项（UI-04 §4.1 / §4.2）。
 * 注册表读不到时按「没有」处理：概览的其余部分照常，不因 app.db 缺失整页报错。
 */
function registryFields(
  root: string,
): Pick<ProjectOverview, 'description' | 'lastOpenedAt' | 'coverRelPath'> {
  try {
    const row = getProject(root)
    return {
      description: row?.description ?? null,
      lastOpenedAt: row?.lastOpenedAt ?? null,
      coverRelPath: row?.coverRelPath ?? null,
    }
  } catch {
    return { description: null, lastOpenedAt: null, coverRelPath: null }
  }
}

/**
 * 打开工程前的只读校验（UI-02 §9.1）：
 * 目录 / project.db / 完整性 / 注册表 entityId ↔ manifest。
 * 失败直接抛出**具体原因**，绝不自动建空库、绝不删除注册表记录。
 */
function assertOpenable(root: string): void {
  const check = checkProjectOpen(root)
  if (!check.ok) throw new Error(check.reason ?? mainI18n.t('mainApi.project.cannotOpen'))
}

export const projectApi = {
  async create(req: { root: string; name: string }): Promise<CreateProjectResult> {
    // 建工程要写目录树 + 迁移，走独立连接（此时会话可能还不存在）
    const result = await createProject({ root: req.root, name: req.name })
    rememberQuietly(result.root, req.name, result.entityId)
    return result
  },

  /** UI-03：父目录 + 名称 → 生成安全目录名并建工程；失败回滚半成品 */
  async createInParent(req: {
    parentDir: string
    name: string
    description?: string
  }): Promise<CreateProjectResult> {
    return createProjectInParent(req)
  },

  async info(req: { root: string }): Promise<ProjectInfo> {
    // 打开前校验同时读工程锁：占用时只返回 warning，不拒绝打开
    const check = checkProjectOpen(req.root)
    if (!check.ok) throw new Error(check.reason ?? mainI18n.t('mainApi.project.cannotOpen'))
    const dbPath = join(req.root, FILES.db)
    if (!existsSync(dbPath)) throw new Error(mainI18n.t('mainApi.project.missingProjectDb', { root: req.root }))
    const info = withSession(req.root, (db) => {
      const read = readProjectInfo(req.root, db)
      // 打开工程即跑只读诊断（设计 §4 第 3、4 步）：有孤儿 / 重复哈希只写诊断日志，
      // 不自动修、不删除，也不阻塞打开。
      logOpenDiagnostics(req.root, db)
      // U12-02：上次退出（关窗口 / 崩溃）时还在复制中的交付记录标为「已中断」。
      // 单实例锁保证本进程没在跑它们；本进程正在执行的记录由领域层跳过。
      // 恢复失败只记日志：打开工程本身不能被交付历史拖住。
      try {
        const recovered = recoverInterruptedExports(db)
        if (recovered.count > 0) {
          logWarn('export', `恢复 ${recovered.count} 条未完成交付为「已中断」（${recovered.ids.join(',')}）`)
        }
      } catch (err) {
        logWarn('export', `交付中断恢复失败：${(err as Error).message}`)
      }
      // 打开 = 写工程锁（任务 C / E-19）：
      //   · 无锁 / 自己的锁 / 过期残留 → 直接写；
      //   · 24h 内被另一台电脑或另一个进程占用 → 允许强制打开，但必须写
      //     change_log(op='project.lock.force_open')，含旧锁信息。
      try {
        acquireProjectLock(db, req.root, read.entityId)
      } catch (err) {
        // 锁只是提示设施，写不进 / 记不了日志都不阻断打开；仍然留下诊断线索。
        logWarn('project-lock', `工程锁写入失败：${(err as Error).message}`)
      }
      return read
    })
    // E1：info 是界面最常打的只读接口，顺手刷新「最近打开」，启动页与列表才有数据。
    rememberQuietly(info.root, info.name, info.entityId)
    return { ...info, openWarning: check.warning }
  },

  /** 关闭 / 切换工程时删掉本进程写的锁（不删别的机器的锁） */
  async releaseLock(req: { root: string }): Promise<{ released: boolean }> {
    return { released: releaseProjectLock(req.root) }
  },

  /**
   * 引用完整性审计（只读，设计 §2 D1）：扫描 doc_* 之间的孤儿引用。
   * 迁移 46 的触发器只拦新写入；这里报告历史数据与删除造成的孤儿，**不修不删**。
   */
  async refCheck(req: { root: string }): Promise<RefCheckResult> {
    assertOpenable(req.root)
    const dbPath = join(req.root, FILES.db)
    if (!existsSync(dbPath)) throw new Error(mainI18n.t('mainApi.project.missingProjectDb', { root: req.root }))
    return withSession(req.root, (db) => refCheck(db))
  },

  /**
   * 文件哈希审计（只读，设计 §2 D3）：统计 doc_media_file 重复 sha256。
   * **只报告**：唯一约束待裁决，本批不加 UNIQUE。
   */
  async hashAudit(req: { root: string }): Promise<HashAuditResult> {
    assertOpenable(req.root)
    const dbPath = join(req.root, FILES.db)
    if (!existsSync(dbPath)) throw new Error(mainI18n.t('mainApi.project.missingProjectDb', { root: req.root }))
    return withSession(req.root, (db) => hashAudit(db))
  },

  /** 概览：五项统计 / 最近活动 / 分集概况（口径见 R-037，新基线 doc_* 表） */
  async overview(req: { root: string }): Promise<ProjectOverview> {
    assertOpenable(req.root)
    const dbPath = join(req.root, FILES.db)
    if (!existsSync(dbPath)) throw new Error(mainI18n.t('mainApi.project.missingProjectDb', { root: req.root }))
    const base = withSession(req.root, (db) => readProjectOverview(db, req.root))
    // 简介 / 最近打开 / 封面来自全局注册表（UI-04 §4.1 / §4.2）
    return { ...base, ...registryFields(req.root) }
  },

  /** 工程是否存在（不抛错） */
  async exists(req: { root: string }): Promise<{ exists: boolean }> {
    return { exists: existsSync(join(req.root, FILES.db)) }
  },

  /**
   * 工程维护（设计 §2 D5 / D6，手动触发）：
   * 资料版本保留最近 N 版 / 显式清理 change_log / 显式清理未引用的导入原件 / WAL checkpoint。
   * 打不开的工程直接报原因，绝不因为维护把库建出来。
   */
  async maintain(req: ProjectMaintainInput): Promise<ProjectMaintainResult> {
    assertOpenable(req.root)
    const dbPath = join(req.root, FILES.db)
    if (!existsSync(dbPath)) throw new Error(mainI18n.t('mainApi.project.missingProjectDb', { root: req.root }))
    return withSession(req.root, (db) =>
      maintainProject(db, req, { docVersionKeep: readAppSettingsSafe().docVersionKeep }),
    )
  },
}
