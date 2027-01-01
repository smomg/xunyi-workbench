/**
 * 工程维护（设计《05-数据库完整性治理》§2 D5 / D6）—— 手动触发的增长治理与完整性收尾。
 *
 * 做五件事，都可选/只报告：
 *   ① WAL checkpoint(TRUNCATE)：把 WAL 写回主库并截断（退出前也会做一次，见 main/index.ts）
 *   ② doc_version 每对象保留最近 N 版（默认取设置 docVersionKeep = 200，范围 50–2000）
 *   ③ change_log：默认只**报告**行数与最早时间；显式传天数 / 行数才删
 *   ④ imports/source-files：显式传天数才清，且只删**没有被 doc_import_package 引用**的旧文件
 *   ⑤ doc_media_file 重复 sha256 **只报告**（设计《05》§2 D3）：唯一约束待裁决，本批不加 UNIQUE
 *
 * 约束（设计 §5 全局影响矩阵）：
 *   · 删数据的动作在**同一个事务**里做完；checkpoint 在提交之后（事务中做 checkpoint 无意义）
 *   · 不回溯删、不自动清 change_log、不碰 doc_media_version / 交付记录 / 任务快照
 *   · 只删磁盘上的导入原件，不删任何库行：历史导入包记录保持可读
 *
 * 导入原件的「被引用」判据：`copyOriginal` 把文件命名成 `<package.biz_id>-<原名>`，
 * 所以文件名以某个包的 biz_id 开头就是被引用（见 api/docImport.ts）。
 */

import type { DatabaseSync } from 'node:sqlite'
import { existsSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type {
  MaintainChangeLogResult,
  MaintainCheckpointResult,
  MaintainDocVersionResult,
  MaintainImportsResult,
  ProjectMaintainInput,
  ProjectMaintainResult,
} from '@shared/ipc-contract'
import { withTransaction } from '../db/change-log.ts'
import { walCheckpoint } from '../db/connection.ts'
import { hashAudit } from '../db/integrity-audit.ts'
import {
  DEFAULT_DOC_VERSION_KEEP,
  DOC_VERSION_KEEP_MAX,
  DOC_VERSION_KEEP_MIN,
} from '../settings/app-settings.ts'
import mainI18n from '../i18n.ts'

export class MaintainError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'MaintainError'
    this.code = code
  }
}

const DAY_MS = 24 * 60 * 60 * 1000

function intInRange(label: string, raw: unknown, min: number, max: number): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) {
    throw new MaintainError(
      'badOption',
      mainI18n.t('mainProjectCore.maintain.integerRange', {
        label,
        min,
        max,
        value: String(raw),
      }),
    )
  }
  return n
}

function daysOption(label: string, raw: unknown): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) {
    throw new MaintainError(
      'badOption',
      mainI18n.t('mainProjectCore.maintain.daysPositive', { label, value: String(raw) }),
    )
  }
  return n
}

/** ① WAL checkpoint(TRUNCATE)：busy=0 才代表这次真的写回并截断（实现在 db/connection.ts） */
export { walCheckpoint }

/**
 * ② doc_version 每对象保留最近 N 版。
 * 按 (object_category, object_biz_id) 分组，版本号大的留下；被删的行**不回收**版本号（R-046）。
 */
function pruneDocVersions(db: DatabaseSync, keep: number): MaintainDocVersionResult {
  let deletedRows = 0
  withTransaction(
    db,
    { actor: 'system', note: mainI18n.t('mainProjectCore.maintain.notes.docVersionPrune', { keep }) },
    (tx) => {
      const result = db
        .prepare(
          `DELETE FROM doc_version
            WHERE id IN (
              SELECT id FROM (
                SELECT id,
                       ROW_NUMBER() OVER (
                         PARTITION BY object_category, object_biz_id
                         ORDER BY version_no DESC, id DESC
                       ) AS rn
                  FROM doc_version
              )
              WHERE rn > ?
            )`,
        )
        .run(keep)
      deletedRows = Number(result.changes ?? 0)
      if (deletedRows > 0) {
        tx.record({
          op: 'doc-version-prune',
          entity: 'doc_version',
          before: null,
          after: { keep, deletedRows },
          note: mainI18n.t('mainProjectCore.maintain.notes.docVersionPruned', { keep }),
        })
      }
    },
  )
  return { keep, deletedRows }
}

/** ③ change_log：不传参只报告；传了才删（天数 / 保留行数各自独立） */
function pruneChangeLog(
  db: DatabaseSync,
  input: NonNullable<ProjectMaintainInput['pruneChangeLog']> | undefined,
): MaintainChangeLogResult {
  const total = db.prepare(`SELECT COUNT(*) AS n, MIN(at) AS oldest FROM change_log`).get() as
    | { n?: number; oldest?: number | null }
    | undefined
  const rows = Number(total?.n ?? 0)
  const oldestRaw = total?.oldest
  const oldestAt = oldestRaw === null || oldestRaw === undefined ? null : Number(oldestRaw)

  let deletedRows = 0
  if (input) {
    const days = input.olderThanDays === undefined
      ? null
      : daysOption(mainI18n.t('mainProjectCore.maintain.labels.changeLogDays'), input.olderThanDays)
    const keepRows = input.keepRows === undefined
      ? null
      : intInRange(
        mainI18n.t('mainProjectCore.maintain.labels.changeLogRows'),
        input.keepRows,
        0,
        Number.MAX_SAFE_INTEGER,
      )
    if (days !== null || keepRows !== null) {
      withTransaction(
        db,
        { actor: 'system', note: mainI18n.t('mainProjectCore.maintain.notes.changeLogPrune') },
        () => {
          if (days !== null) {
            const cutoff = Date.now() - days * DAY_MS
            const r = db.prepare(`DELETE FROM change_log WHERE at < ?`).run(cutoff)
            deletedRows += Number(r.changes ?? 0)
          }
          if (keepRows !== null) {
            const r = db
              .prepare(
                `DELETE FROM change_log
                  WHERE id NOT IN (SELECT id FROM change_log ORDER BY at DESC, id DESC LIMIT ?)`,
              )
              .run(keepRows)
            deletedRows += Number(r.changes ?? 0)
          }
        },
      )
    }
  }

  return { rows, oldestAt, deletedRows }
}

/**
 * ④ imports/source-files：只清「没被任何导入包引用」且「比给定天数更旧」的文件。
 * 不删目录、不删库里任何行；删一个记一个字节数。
 */
function pruneImports(
  db: DatabaseSync,
  root: string,
  input: NonNullable<ProjectMaintainInput['pruneImports']> | undefined,
): MaintainImportsResult {
  const empty: MaintainImportsResult = { scannedFiles: 0, deletedFiles: 0, freedBytes: 0 }
  if (!input) return empty
  const days = daysOption(mainI18n.t('mainProjectCore.maintain.labels.importDays'), input.olderThanDays)
  const dir = join(root, 'imports', 'source-files')
  if (!existsSync(dir)) return empty

  const prefixes = (
    db.prepare(`SELECT biz_id FROM doc_import_package`).all() as { biz_id?: string }[]
  )
    .map((r) => String(r.biz_id ?? '').trim())
    .filter(Boolean)
    .map((id) => `${id}-`)

  const cutoff = Date.now() - days * DAY_MS
  let scannedFiles = 0
  let deletedFiles = 0
  let freedBytes = 0

  let names: string[] = []
  try {
    names = readdirSync(dir)
  } catch {
    return empty
  }
  for (const name of names) {
    const path = join(dir, name)
    const sizeAndTime = statSyncSafe(path)
    if (!sizeAndTime) continue // 目录 / 读不到 → 不动
    scannedFiles += 1
    if (prefixes.some((p) => name.startsWith(p))) continue // 被导入包引用 → 不动
    if (sizeAndTime.mtimeMs > cutoff) continue // 还不够旧 → 不动
    try {
      unlinkSync(path)
      deletedFiles += 1
      freedBytes += sizeAndTime.size
    } catch {
      /* 单个文件删不掉不影响其它文件 */
    }
  }
  return { scannedFiles, deletedFiles, freedBytes }
}

function statSyncSafe(path: string): { size: number; mtimeMs: number } | null {
  try {
    const st = statSync(path)
    if (!st.isFile()) return null
    return { size: st.size, mtimeMs: st.mtimeMs }
  } catch {
    return null
  }
}

/**
 * 入口：`project.maintain`。
 *
 * 顺序固定：资料版本清理（事务）→ change_log 清理（事务）→ 导入原件清理（磁盘）→ checkpoint。
 * 顺序不能换：checkpoint 必须在所有写事务提交之后。
 */
export function maintainProject(
  db: DatabaseSync,
  input: ProjectMaintainInput,
  defaults: { docVersionKeep?: number } = {},
): ProjectMaintainResult {
  const root = String(input.root ?? '').trim()
  if (!root) throw new MaintainError('badRoot', mainI18n.t('mainProjectCore.maintain.rootRequired'))
  if (!existsSync(root)) {
    throw new MaintainError(
      'rootMissing',
      mainI18n.t('mainProjectCore.maintain.rootMissing', { root }),
    )
  }

  const fallbackKeep = defaults.docVersionKeep ?? DEFAULT_DOC_VERSION_KEEP
  const keep = input.docVersionKeep === undefined
    ? Math.min(
      DOC_VERSION_KEEP_MAX,
      Math.max(DOC_VERSION_KEEP_MIN, Math.round(fallbackKeep) || DEFAULT_DOC_VERSION_KEEP),
    )
    : intInRange(
      mainI18n.t('mainProjectCore.maintain.labels.docVersionKeep'),
      input.docVersionKeep,
      DOC_VERSION_KEEP_MIN,
      DOC_VERSION_KEEP_MAX,
    )

  const docVersions = pruneDocVersions(db, keep)
  const changeLog = pruneChangeLog(db, input.pruneChangeLog)
  const imports = pruneImports(db, root, input.pruneImports)
  // ⑤ 文件哈希只报告（不加唯一索引、不合并文件行）：唯一约束待裁决，不在本批
  const hashes = hashAudit(db)

  // 默认做 checkpoint；显式 false 才跳过（测试里用来单验清理逻辑）
  const checkpoint = input.walCheckpoint === false ? null : walCheckpoint(db)

  return {
    root,
    checkpoint,
    docVersions,
    changeLog,
    imports,
    hashAudit: hashes,
    deletedRows: docVersions.deletedRows + changeLog.deletedRows,
    freedBytes: imports.freedBytes,
  }
}

/**
 * 退出应用时用：只做 checkpoint，不删任何数据。
 * 拿不到库（打不开 / 已关闭）就安静跳过 —— 退出流程不能因为收尾报错卡住。
 */
export function checkpointQuietly(db: DatabaseSync): MaintainCheckpointResult | null {
  try {
    return walCheckpoint(db)
  } catch {
    return null
  }
}
