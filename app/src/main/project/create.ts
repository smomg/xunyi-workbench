import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { closeQuietly, openDb } from '../db/connection.ts'
import { migrate, TARGET_VERSION } from '../db/migrations.ts'
import { abs, ensureLayout, FILES, PROJECT_DIRS, setFileReadonly } from './layout.ts'
import { readManifest, writeManifest } from './manifest.ts'
import mainI18n from '../i18n.ts'

/**
 * 建工程：目录树 + 库 + manifest + 只读快照。
 * 幂等 —— 已存在的工程不会重建，也不会覆盖已有 entityId。
 */

import type {
  CreateProjectResult,
  ProjectCounts,
  ProjectInfo,
} from '@shared/ipc-contract'

export interface CreateProjectInput {
  root: string
  name: string
}

function countOf(db: DatabaseSync, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number } | undefined
  return row?.n ?? 0
}

/** 只读快照：写之前先解除只读，写完再锁上（DR：project.json 派生、不可写回）。 */
function writeReadonlyJson(file: string, data: unknown): void {
  if (existsSync(file)) setFileReadonly(file, false)
  writeFileSync(file, JSON.stringify(data, null, 2), 'utf8')
  setFileReadonly(file, true)
}

export function createProject(input: CreateProjectInput): CreateProjectResult {
  const root = input.root
  const dbPath = join(root, FILES.db)
  const isNew = !existsSync(dbPath)

  /**
   * **就在选中的目录里建目录树** —— 这是对的：
   * 版本管理要靠这套目录（候选共存、chosen.json 指针、交付区 manifest），
   * 没有目录结构就没有地方落版本。
   *
   * 只**新增**自己的目录与文件，绝不删改目录里已有的东西（可以共存在用户已有的稿件旁边）。
   */
  const dirs = ensureLayout(root)

  const db = openDb(dbPath)
  let schemaVersion = 0
  let counts: ProjectCounts = { episodes: 0, segments: 0, shots: 0, candidates: 0, artifacts: 0 }
  try {
    schemaVersion = migrate(db).to
    db.prepare(`UPDATE project SET name = ? WHERE id = 1`).run(input.name)
    counts = {
      episodes: countOf(db, 'doc_episode'),
      segments: 0,
      shots: countOf(db, 'doc_shot'),
      candidates: countOf(db, 'doc_media_version'),
      artifacts: countOf(db, 'doc_export'),
    }
  } finally {
    closeQuietly(db)
  }

  // 项目级 manifest：entityId 是身份，与路径无关
  const existingRoot = readManifest(root)
  const rootManifest = existingRoot
    ? existingRoot
    : writeManifest(root, { entityId: randomUUID(), kind: 'project' })

  // 交付区 manifest（08_交付/manifest.json）不再新建：
  // 老项目已有文件原样保留，交付目录的迁移留到 exports/ 落地那一轮。

  // 只读快照：给人和外部工具看的镜像，不可写回
  writeReadonlyJson(join(root, FILES.snapshot), {
    note: mainI18n.t('mainProjectCore.create.snapshotNote'),
    generatedAt: new Date().toISOString(),
    entityId: rootManifest.entityId,
    project: { name: input.name },
    schemaVersion,
    counts,
  })

  return {
    root,
    entityId: rootManifest.entityId,
    dbPath,
    schemaVersion,
    targetVersion: TARGET_VERSION,
    isNew,
    dirs: { created: dirs.created, existed: dirs.existed.length },
    counts,
  }
}

/** 只读查询：工程当前状态。不改任何东西。传 db 就复用会话连接。 */
export function readProjectInfo(root: string, shared?: DatabaseSync): ProjectInfo {
  const dbPath = join(root, FILES.db)
  if (!shared && !existsSync(dbPath)) {
    throw new Error(mainI18n.t('mainProjectCore.create.notProjectDir', { root }))
  }

  const manifest = readManifest(root)
  const db = shared ?? openDb(dbPath)
  let name = ''
  let schemaVersion = 0
  let counts: ProjectCounts = { episodes: 0, segments: 0, shots: 0, candidates: 0, artifacts: 0 }
  let projectBizId: string | null = null
  let visualStyle: string | null = null
  let description: string | null = null
  try {
    // UI-02 §9.2：不能把空文件 / 别的库当成工程再「顺手迁移」出空项目
    const hasProjectTable = db.prepare(
      `SELECT 1 AS hit FROM sqlite_master WHERE type = 'table' AND name = 'project'`,
    ).get() as { hit?: number } | undefined
    if (!hasProjectTable?.hit) {
      throw new Error(mainI18n.t('mainProjectCore.create.dbMissingProjectTable', { root }))
    }
    schemaVersion = migrate(db).to
    const row = db.prepare(`SELECT name FROM project WHERE id = 1`).get() as { name?: string } | undefined
    name = row?.name ?? ''
    // 项目设置页要显示 / 编辑 doc_project_info.visual_style；没有项目资料时都为 null
    const docProject = db
      .prepare(
        `SELECT biz_id, visual_style, description
         FROM doc_project_info WHERE id = 1 AND deleted_at IS NULL`,
      )
      .get() as { biz_id?: string; visual_style?: string | null; description?: string | null } | undefined
    projectBizId = docProject?.biz_id ? String(docProject.biz_id) : null
    visualStyle = docProject?.visual_style ? String(docProject.visual_style) : null
    description = docProject?.description ? String(docProject.description) : null
    counts = {
      episodes: countOf(db, 'doc_episode'),
      segments: 0,
      shots: countOf(db, 'doc_shot'),
      candidates: countOf(db, 'doc_media_version'),
      artifacts: countOf(db, 'doc_export'),
    }
  } finally {
    // 共享连接由会话层管，不在这里关
    if (!shared) closeQuietly(db)
  }

  const dirsPresent = PROJECT_DIRS.filter((d) => existsSync(abs(root, d.rel))).length

  return {
    root,
    entityId: manifest?.entityId ?? '',
    name,
    schemaVersion,
    targetVersion: TARGET_VERSION,
    dirsPresent,
    dirsExpected: PROJECT_DIRS.length,
    counts,
    projectBizId,
    visualStyle,
    description,
    // 工程锁提示由打开路径（api/project.ts）补齐；只读信息本身不知道锁
    openWarning: null,
  }
}

/** 快照文件内容（供界面显示「派生结果」） */
export function readSnapshot(root: string): unknown {
  const p = join(root, FILES.snapshot)
  if (!existsSync(p)) return null
  return JSON.parse(readFileSync(p, 'utf8'))
}
