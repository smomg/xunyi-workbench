/**
 * 项目概览（UI-04）—— 只读统计，供「项目概览」首页用。
 *
 * 五项统计口径严格按《03-UI裁决与状态字典》R-037（R-003 的落地）：
 *   资料数    = 分集 + 剧本 + 场次 + 角色 + 场景 + 道具 + 提示词的正式记录数（不含分镜）
 *   资产数    = 已建立的角色 / 场景 / 道具资产主体数（不看有没有图片）
 *   分镜数    = 镜头记录数
 *   已保存视频 = 本地已保存（media_file.lifecycle=active）的视频版本数，不要求已采用
 *   待处理任务 = pending/submitting/queued/generating/unknown + 结果 download_failed
 *
 * 数字必须由这里统一算（R-003 末条：页面不得自行用不同 SQL 条件计算同一个指标）。
 * 最近活动取 change_log；任务生命周期（job-* / task-*）属于任务历史，不进项目活动（R-025）。
 * A-16：表缺失 / 查询失败**不再静默兜成 0**，改为该模块 `{ok:false,error}`，
 * 页面单卡显示「暂不可用」并可单独重试；其它模块继续正常返回。
 */

import type { DatabaseSync } from 'node:sqlite'
import type {
  ProjectActivityRow,
  ProjectOverview,
  ProjectOverviewEpisode,
  ProjectOverviewModuleStatus,
  ProjectOverviewModules,
  ProjectOverviewStats,
  ProjectPendingItem,
  ProjectPendingKind,
} from '@shared/ipc-contract'
import { verifyMediaFiles } from './media-verify.ts'
import mainI18n from '../i18n.ts'

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

interface ModuleRead<T> {
  value: T
  status: ProjectOverviewModuleStatus
}

/**
 * A-16：单模块读取。失败只影响这一项，其它模块照常返回（UI-04 §9.3）。
 * 不吞成 0 / 空数组 —— 界面要能按 `status.ok` 显示「暂不可用」+ 重试。
 */
function readModule<T>(read: () => T, fallback: T): ModuleRead<T> {
  try {
    return { value: read(), status: { ok: true, error: null } }
  } catch (e) {
    return { value: fallback, status: { ok: false, error: errText(e) } }
  }
}

/** 单值计数：表缺失 / 字段缺失时抛错，由 readStats 记到该模块的 status */
function count(db: DatabaseSync, sql: string): number {
  const row = db.prepare(sql).get() as { n?: number } | undefined
  return Number(row?.n ?? 0)
}

function rows<T>(db: DatabaseSync, sql: string): T[] {
  return db.prepare(sql).all() as T[]
}

function projectName(db: DatabaseSync): string {
  try {
    const row = db.prepare('SELECT name FROM project WHERE id = 1').get() as
      | { name?: string }
      | undefined
    return row?.name ?? ''
  } catch {
    return ''
  }
}

function projectCreatedAt(db: DatabaseSync): number {
  try {
    const row = db.prepare('SELECT created_at FROM project WHERE id = 1').get() as
      | { created_at?: number }
      | undefined
    return Number(row?.created_at ?? 0)
  } catch {
    return 0
  }
}

function readStats(
  db: DatabaseSync,
): { stats: ProjectOverviewStats; modules: ProjectOverviewModules['stats'] } {
  // R-037 1：分集 + 剧本 + 场次 + 角色 + 场景 + 道具 + 提示词（不含分镜）
  const materials = readModule(() => count(
    db,
    `SELECT (SELECT COUNT(*) FROM doc_episode WHERE deleted_at IS NULL)
          + (SELECT COUNT(*) FROM doc_script WHERE deleted_at IS NULL)
          + (SELECT COUNT(*) FROM doc_scene_occurrence WHERE deleted_at IS NULL)
          + (SELECT COUNT(*) FROM doc_character WHERE deleted_at IS NULL)
          + (SELECT COUNT(*) FROM doc_scene WHERE deleted_at IS NULL)
          + (SELECT COUNT(*) FROM doc_prop WHERE deleted_at IS NULL)
          + (SELECT COUNT(*) FROM doc_prompt WHERE deleted_at IS NULL) AS n`,
  ), null)
  // R-037 2：角色 / 场景 / 道具资产主体（不看有没有图片）
  const assets = readModule(() => count(
    db,
    `SELECT (SELECT COUNT(*) FROM doc_character WHERE deleted_at IS NULL)
          + (SELECT COUNT(*) FROM doc_scene WHERE deleted_at IS NULL)
          + (SELECT COUNT(*) FROM doc_prop WHERE deleted_at IS NULL) AS n`,
  ), null)
  // R-037 3：镜头记录数
  const shots = readModule(
    () => count(db, 'SELECT COUNT(*) AS n FROM doc_shot WHERE deleted_at IS NULL'),
    null,
  )
  // R-037 4：本地已保存的视频文件数，不要求已采用。
  // 「已保存」= 媒体文件 active（未逻辑删除）+ 文件本身 ok（未丢失/损坏），
  // 且版本未删除；候选视频同样计入（pending_review 不排除）。
  const savedVideos = readModule(() => count(
    db,
    `SELECT COUNT(*) AS n
       FROM doc_media_version v
       JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
      WHERE v.media_kind = 'video'
        AND v.deleted_at IS NULL
        AND f.lifecycle = 'active'
        AND f.status = 'ok'`,
  ), null)
  // R-037 5：仍在流程里的 5 态 + 任务成功但结果下载失败（R-004：文件状态独立于任务状态）
  const pendingTasks = readModule(() => count(
    db,
    `SELECT COUNT(*) AS n FROM doc_job j
      WHERE j.status IN ('pending', 'submitting', 'queued', 'generating', 'unknown')
         OR EXISTS (SELECT 1 FROM doc_job_result r
                    WHERE r.job_id = j.id AND r.file_status = 'download_failed')`,
  ), null)
  return {
    stats: {
      materials: materials.value,
      assets: assets.value,
      shots: shots.value,
      savedVideos: savedVideos.value,
      pendingTasks: pendingTasks.value,
    },
    modules: {
      materials: materials.status,
      assets: assets.status,
      shots: shots.status,
      savedVideos: savedVideos.status,
      pendingTasks: pendingTasks.status,
    },
  }
}

// ---------- 待处理事项（UI-04 §7） ----------

/** §7.3 事项优先级：数值越小越靠前（不得仅按发生时间排序） */
const PENDING_PRIORITY: Record<ProjectPendingKind, number> = {
  project: 1,
  job: 2,
  doc_issue: 3,
  review: 4,
  reminder: 5,
}

/** §7.2 列表默认最多显示 5 条 */
const PENDING_LIMIT = 5

function assetTypeLabel(type: string): string {
  const path = `docLabels.objectTypes.${type}`
  return mainI18n.exists(path) ? mainI18n.t(path as never) as string : type
}

function hasProjectRow(db: DatabaseSync): boolean {
  try {
    return Boolean(db.prepare(`SELECT 1 AS hit FROM project WHERE id = 1`).get())
  } catch {
    return false
  }
}

/** 项目数据异常：工程主表缺失 + 库里有登记、磁盘上找不到的素材文件（§7.1「项目文件缺失」） */
function pendingOfProjectData(db: DatabaseSync, root: string): ProjectPendingItem[] {
  const out: ProjectPendingItem[] = []
  if (!hasProjectRow(db)) {
    out.push({
      kind: 'project',
      title: mainI18n.t('mainOverview.projectDataTitle'),
      detail: mainI18n.t('mainOverview.projectDataDetail'),
      at: projectCreatedAt(db),
      action: 'recheck',
      jobBizId: null,
    })
  }

  // A-16：素材核对读不出来时抛给上层，整个「待处理事项」模块记为暂不可用，
  // 不在这里静默吞成「没有缺失文件」。
  const missing = verifyMediaFiles(db, root).missing
  if (missing.length === 0) return out

  const createdAt = new Map<string, number>()
  for (const r of rows<{ rel_path: unknown; created_at: unknown }>(
    db,
    `SELECT rel_path, created_at FROM doc_media_file`,
  )) {
    createdAt.set(String(r.rel_path ?? ''), Number(r.created_at ?? 0))
  }
  for (const m of missing) {
    out.push({
      kind: 'project',
      title: mainI18n.t('mainOverview.projectFileMissing'),
      detail: m.relPath,
      at: createdAt.get(m.relPath) ?? 0,
      action: 'recheck',
      jobBizId: null,
    })
  }
  return out
}

/** 任务失败（§7.1「资产生成任务失败 / 视频生成任务失败」）；A-15：带 jobBizId 供任务中心定位 */
function pendingOfJobs(db: DatabaseSync): ProjectPendingItem[] {
  return rows<{ biz_id: unknown; kind: unknown; finished_at: unknown; updated_at: unknown }>(
    db,
    `SELECT biz_id, kind, finished_at, updated_at
       FROM doc_job
      WHERE status = 'failed'
      ORDER BY COALESCE(finished_at, updated_at) DESC, id DESC`,
  ).map((r) => ({
    kind: 'job',
    title: r.kind === 'video'
      ? mainI18n.t('mainOverview.videoTaskFailed')
      : mainI18n.t('mainOverview.imageTaskFailed'),
    detail: mainI18n.t('mainOverview.taskDetail', { id: String(r.biz_id ?? '') }),
    at: Number(r.finished_at ?? r.updated_at ?? 0),
    action: 'tasks',
    jobBizId: String(r.biz_id ?? '') || null,
  }))
}

/** 资料校验问题（doc_issue 仍是 pending 的行） */
function pendingOfDocIssues(db: DatabaseSync): ProjectPendingItem[] {
  return rows<{
    biz_id: unknown
    object_type: unknown
    object_biz_id: unknown
    description: unknown
    created_at: unknown
  }>(
    db,
    `SELECT biz_id, object_type, object_biz_id, description, created_at
       FROM doc_issue
      WHERE status = 'pending' AND deleted_at IS NULL
      ORDER BY created_at DESC, id DESC`,
  ).map((r) => {
    const description = String(r.description ?? '').trim()
    return {
      kind: 'doc_issue',
      title: mainI18n.t('mainOverview.docIssueTitle'),
      detail: description.length > 120 ? `${description.slice(0, 120)}…` : description || String(r.biz_id ?? ''),
      at: Number(r.created_at ?? 0),
      action: 'docs',
      jobBizId: null,
    }
  })
}

/**
 * 等待用户审核（R-029：图片=候选，视频=待审核）。
 * 镜头级结果去分镜工作台（shots），资产级结果去资产工作台（assets）。
 */
function pendingOfReviews(db: DatabaseSync): ProjectPendingItem[] {
  return rows<{
    biz_id: unknown
    asset_type: unknown
    asset_biz_id: unknown
    media_kind: unknown
    created_at: unknown
  }>(
    db,
    `SELECT biz_id, asset_type, asset_biz_id, media_kind, created_at
       FROM doc_media_version
      WHERE (media_kind = 'image' AND review_status = 'candidate')
         OR (media_kind = 'video' AND review_status = 'pending_review')
      ORDER BY created_at DESC, id DESC`,
  ).map((r) => {
    const assetType = String(r.asset_type ?? '')
    return {
      kind: 'review',
      title: r.media_kind === 'video'
        ? mainI18n.t('mainOverview.videoReviewPending')
        : mainI18n.t('mainOverview.imageReviewPending'),
      detail: `${assetTypeLabel(assetType)} ${String(r.asset_biz_id ?? '')}`.trim(),
      at: Number(r.created_at ?? 0),
      action: assetType === 'shot' ? 'shots' : 'assets',
      jobBizId: null,
    }
  })
}

/**
 * 待处理事项：优先级（§7.3）→ 发生时间倒序 → 标题，取前 5 条（§7.2）。
 * 「普通提醒」文档只给了优先级位置，没规定数据来源，V1 不产生（不虚构事项，§7.5）。
 */
function readPendingItems(db: DatabaseSync, root: string): ProjectPendingItem[] {
  const all = [
    ...pendingOfProjectData(db, root),
    ...pendingOfJobs(db),
    ...pendingOfDocIssues(db),
    ...pendingOfReviews(db),
  ]
  all.sort((a, b) => {
    const p = PENDING_PRIORITY[a.kind] - PENDING_PRIORITY[b.kind]
    if (p !== 0) return p
    if (b.at !== a.at) return b.at - a.at
    return a.title < b.title ? -1 : a.title > b.title ? 1 : 0
  })
  return all.slice(0, PENDING_LIMIT)
}

/**
 * 系统噪音：预览、对账、派生状态、使用关系等机器记录不是「项目活动」。
 * 任务生命周期（job-* / task-*）另由任务历史负责（R-025），也不进这里。
 */const NOISE_OPS = [
  'doc-import-preview',
  'reconcile',
  'media-usage',
  'stale-propagate',
  'stale-clear',
  'derive-state',
  // E-07：文件索引的机器写入不是「项目活动」
  'file-upsert',
  'file-state',
  'file-delete',
  'file-touch',
] as const

function readRecentActivity(db: DatabaseSync): ProjectActivityRow[] {
  // NOISE_OPS 是代码内常量，直接内联成 SQL 字面量；不拼用户输入，无注入面
  const noise = NOISE_OPS.map((op) => `'${op}'`).join(',')
  return rows<{ op: unknown; entity: unknown; note: unknown; at: unknown }>(
    db,
    `SELECT op, entity, note, at
       FROM change_log
      WHERE actor <> 'system'
        AND op NOT LIKE 'job-%'
        AND op NOT LIKE 'task-%'
        AND op NOT IN (${noise})
      ORDER BY at DESC, id DESC
      LIMIT 8`,
  ).map((r) => ({
    op: String(r.op ?? ''),
    entity: String(r.entity ?? ''),
    note: r.note === null || r.note === undefined ? null : String(r.note),
    at: Number(r.at ?? 0),
  }))
}

function readEpisodes(db: DatabaseSync): ProjectOverviewEpisode[] {
  return rows<{ biz_id: unknown; title: unknown; shotCount: unknown }>(
    db,
    `SELECT e.biz_id, e.title, COUNT(s.id) AS shotCount
       FROM doc_episode e
       LEFT JOIN doc_shot s ON s.episode_biz_id = e.biz_id
      GROUP BY e.biz_id
      ORDER BY e.episode_number ASC, e.id ASC`,
  ).map((r) => ({
    bizId: String(r.biz_id ?? ''),
    title: r.title === null || r.title === undefined ? null : String(r.title),
    shotCount: Number(r.shotCount ?? 0),
  }))
}

/**
 * 概览里「工程库之外」的三项（简介 / 最近打开 / 封面）来自全局注册表，
 * 由 `api/project.ts` 拼上 —— 领域层不读 app.db（守则：工程库只认 project.db）。
 */
export type ProjectOverviewBase = Omit<
  ProjectOverview,
  'description' | 'lastOpenedAt' | 'coverRelPath'
>

export function readProjectOverview(db: DatabaseSync, root: string): ProjectOverviewBase {
  const statsRead = readStats(db)
  const activity = readModule(() => readRecentActivity(db), [])
  const pending = readModule(() => readPendingItems(db, root), [])
  const episodes = readModule(() => readEpisodes(db), [])
  return {
    name: projectName(db),
    path: root,
    createdAt: projectCreatedAt(db),
    stats: statsRead.stats,
    // A-16：每模块独立的加载状态；单模块失败时页面显示「暂不可用」+ 重试
    modules: {
      stats: statsRead.modules,
      recentActivity: activity.status,
      pendingItems: pending.status,
      episodes: episodes.status,
    },
    recentActivity: activity.value,
    pendingItems: pending.value,
    episodes: episodes.value,
  }
}
