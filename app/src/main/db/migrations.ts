import type { DatabaseSync } from 'node:sqlite'
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { SQL_001_INIT } from './sql/001-init.ts'
import { SQL_002_SPLIT_PLAN } from './sql/002-split-plan.ts'
import { SQL_003_SHOT_PLAN_REF } from './sql/003-shot-plan-ref.ts'
import { SQL_004_EPISODE_NAME } from './sql/004-episode-name.ts'
import { SQL_005_DESCRIPTOR } from './sql/005-descriptor.ts'
import { SQL_006_ASSET_SET } from './sql/006-asset-set.ts'
import { SQL_007_ANCHOR_PROMPT } from './sql/007-anchor-prompt.ts'
import { SQL_008_SCRIPT_PACK } from './sql/008-script-pack.ts'
import { SQL_009_PROMPT } from './sql/009-prompt.ts'
import { SQL_010_SHOT_CAMERA } from './sql/010-shot-camera.ts'
import { SQL_011_PROJECT_ASSET } from './sql/011-project-asset.ts'
import { SQL_012_ASSET_SET_PROJECT } from './sql/012-asset-set-project.ts'
import { SQL_013_EPISODE_SCRIPT_FILE } from './sql/013-episode-script-file.ts'
import { SQL_014_DROP_PROMPT } from './sql/014-drop-prompt.ts'
import { SQL_015_ANCHOR_PROJECT } from './sql/015-anchor-project.ts'
import { SQL_016_ANCHOR_CODE_CN } from './sql/016-anchor-code-cn.ts'
import { SQL_017_ANCHOR_VIEWS } from './sql/017-anchor-views.ts'
import { SQL_018_ANCHOR_APPEARANCE } from './sql/018-anchor-appearance.ts'
import { SQL_019_CHARACTER_MARKS } from './sql/019-character-marks-to-accessory.ts'
import { SQL_020_SCENE_PROP_SLOTS } from './sql/020-scene-prop-slots.ts'
import { SQL_021_DOC_IMPORT } from './sql/021-doc-import.ts'
import { SQL_022_MEDIA } from './sql/022-media.ts'
import { SQL_023_JOBS } from './sql/023-jobs.ts'
import { SQL_024_SHOT_MEDIA } from './sql/024-shot-media.ts'
import { SQL_025_MEDIA_KIND } from './sql/025-media-kind.ts'
import { SQL_026_EXPORTS } from './sql/026-exports.ts'
import { SQL_027_STATUS } from './sql/027-status.ts'
import { SQL_028_MEDIA_LAYERS } from './sql/028-media-layers.ts'
import { SQL_029_DOC_VERSION } from './sql/029-doc-version.ts'
import { SQL_030_STORYBOARD } from './sql/030-storyboard.ts'
import { SQL_031_DELIVERY } from './sql/031-delivery.ts'
import { SQL_032_SCENE_NAME } from './sql/032-scene-name.ts'
import { SQL_033_IMAGE_EDIT } from './sql/033-image-edit.ts'
import { SQL_034_VIDEO_IMPORT_META } from './sql/034-video-import-meta.ts'
import { SQL_035_VOICE_REFERENCE } from './sql/035-voice-reference.ts'
import { SQL_038_DOC_RELATIONSHIP_DESC } from './sql/038-doc-relationship-desc.ts'
import { SQL_039_SHOT_REF } from './sql/039-shot-ref.ts'
import { SQL_040_MEDIA_DISPLAY_NAME } from './sql/040-media-display-name.ts'
import { SQL_041_DELIVERY_RERUN } from './sql/041-delivery-rerun.ts'
import { SQL_042_VERSION_NO } from './sql/042-version-no.ts'
import { SQL_043_JOB_RESULT_DOWNLOAD } from './sql/043-job-result-download.ts'
import { SQL_044_MEDIA_VERSION_DELETED } from './sql/044-media-version-deleted.ts'
import { SQL_045_MEDIA_REVIEW_TRIGGER } from './sql/045-media-review-trigger.ts'
import { SQL_046_REF_INTEGRITY } from './sql/046-ref-integrity.ts'
import { SQL_047_HASH_AUDIT } from './sql/047-hash-audit.ts'
import { runMediaFileMerge } from './sql/048-media-file-merge.ts'
import { SQL_049_JOB_RESULT_MEDIA_FILE } from './sql/049-job-result-media-file.ts'
import { SQL_050_SUBJECT_SEQ_TEXT } from './sql/050-subject-seq.ts'
import { SQL_051_EXPORT_NAMING } from './sql/051-export-naming.ts'
import { SQL_052_VOICE_INPUT } from './sql/052-voice-input.ts'
import { SQL_053_MEDIA_SOURCE_TOOL } from './sql/053-media-source-tool.ts'
import { SQL_054_READABLE_ID } from './sql/054-readable-id.ts'
import { SQL_055_IMPORT_CLEAR } from './sql/055-import-clear.ts'
import { SQL_056_EXPORT_FOLDER_DOCS } from './sql/056-export-folder-docs.ts'
import { runViewKindBackfill } from './sql/057-media-version-view-kind.ts'
import { SQL_058_DROP_LEGACY_TABLES } from './sql/058-drop-legacy-tables.ts'
import { SQL_059_PROP_CONTAINS_PERSON } from './sql/059-prop-contains-person.ts'
import { SQL_060_CHARACTER_SUBJECT_TYPE } from './sql/060-character-subject-type.ts'
import { walCheckpoint } from './connection.ts'
import { refCheck } from './integrity-audit.ts'
import type { RefCheckResult } from '@shared/ipc-contract'

/**
 * 迁移机制：`meta.schema_version` 是唯一进度标记。
 *
 * 规矩：
 *  - 每个迁移一段 SQL，只增不改；已发布的迁移永不修改。
 *  - 每个迁移在**一个事务里**执行，失败整体回滚。
 *  - 迁移号必须连续，`TARGET_VERSION` 由代码算，不手写。
 *
 * 号段约定（设计《05-数据库完整性治理》§2 D7）：
 *  - **工程库 `project.db`：1–199**。已用 1–35、38–60；现有 36/37 是 app.db 的历史号段，
 *    保持不动；新工程库迁移从 **61** 起（54 = E-32 可读 ID 统一发号，55 = E-34 clear 操作；
 *    56 = U12-07/08 交付文件夹；57 = R-032 用途/视图回填；52 = E-06 音色是拆镜输入；
 *    53 = B-22 外部工具名；59 = B1 道具画面人物显式声明；60 = C4 角色主体类型）。
 *  - **全局 `app.db`（项目注册表等）：200–299**。现有 36/37 保持不动，新迁移从 **200** 起；
 *    实现见 `app-migrations.ts`。
 */

export interface Migration {
  version: number
  name: string
  /** 纯 SQL 迁移；与 `run` 二选一 */
  sql?: string
  /**
   * 需要 TS 逻辑的迁移（如扫 sqlite_master、按组改引用），与 `sql` 二选一。
   * 在迁移框架的事务里执行；抛错 → 整体回滚（迁移前备份仍在）。
   */
  run?: (db: DatabaseSync) => void
  /**
   * 重建**被外键引用的父表**时必须打开：
   * `PRAGMA foreign_keys` 在事务里是 no-op，而开着外键 DROP 父表会把子表行级联删掉
   * （触发 ON DELETE CASCADE）。所以迁移期间要在事务外关外键，结束再打开。
   */
  disableForeignKeys?: boolean
  /**
   * 在 BEGIN 之前做一次 `PRAGMA wal_checkpoint(TRUNCATE)`。
   * 设计《05》§4 要求迁移前 checkpoint；SQLite 明令 checkpoint 不能在事务里，
   * 所以放在事务外（迁移前备份机制也会做一次）。
   */
  checkpointBefore?: boolean
}

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: 'init', sql: SQL_001_INIT },
  { version: 2, name: 'split-plan-episode', sql: SQL_002_SPLIT_PLAN },
  { version: 3, name: 'shot-plan-ref', sql: SQL_003_SHOT_PLAN_REF },
  { version: 4, name: 'episode-name', sql: SQL_004_EPISODE_NAME },
  { version: 5, name: 'descriptor', sql: SQL_005_DESCRIPTOR },
  { version: 6, name: 'asset-set', sql: SQL_006_ASSET_SET },
  { version: 7, name: 'anchor-prompt', sql: SQL_007_ANCHOR_PROMPT },
  { version: 8, name: 'script-pack', sql: SQL_008_SCRIPT_PACK },
  { version: 9, name: 'prompt', sql: SQL_009_PROMPT },
  { version: 10, name: 'shot-camera', sql: SQL_010_SHOT_CAMERA },
  { version: 11, name: 'project-asset', sql: SQL_011_PROJECT_ASSET },
  { version: 12, name: 'asset-set-project', sql: SQL_012_ASSET_SET_PROJECT },
  { version: 13, name: 'episode-script-file', sql: SQL_013_EPISODE_SCRIPT_FILE },
  { version: 14, name: 'drop-prompt', sql: SQL_014_DROP_PROMPT },
  { version: 15, name: 'anchor-project', sql: SQL_015_ANCHOR_PROJECT },
  { version: 16, name: 'anchor-code-cn', sql: SQL_016_ANCHOR_CODE_CN },
  { version: 17, name: 'anchor-views', sql: SQL_017_ANCHOR_VIEWS },
  { version: 18, name: 'anchor-appearance', sql: SQL_018_ANCHOR_APPEARANCE },
  { version: 19, name: 'character-marks-to-accessory', sql: SQL_019_CHARACTER_MARKS },
  { version: 20, name: 'scene-prop-slots', sql: SQL_020_SCENE_PROP_SLOTS },
  { version: 21, name: 'doc-import', sql: SQL_021_DOC_IMPORT },
  { version: 22, name: 'media', sql: SQL_022_MEDIA },
  { version: 23, name: 'jobs', sql: SQL_023_JOBS },
  { version: 24, name: 'shot-media', sql: SQL_024_SHOT_MEDIA },
  { version: 25, name: 'media-kind', sql: SQL_025_MEDIA_KIND },
  { version: 26, name: 'exports', sql: SQL_026_EXPORTS },
  { version: 27, name: 'status-dictionary', sql: SQL_027_STATUS, disableForeignKeys: true },
  { version: 28, name: 'media-layers', sql: SQL_028_MEDIA_LAYERS },
  { version: 29, name: 'doc-version', sql: SQL_029_DOC_VERSION },
  { version: 30, name: 'storyboard', sql: SQL_030_STORYBOARD },
  { version: 31, name: 'delivery', sql: SQL_031_DELIVERY },
  { version: 32, name: 'scene-name', sql: SQL_032_SCENE_NAME },
  { version: 33, name: 'image-edit', sql: SQL_033_IMAGE_EDIT, disableForeignKeys: true },
  { version: 34, name: 'video-import-meta', sql: SQL_034_VIDEO_IMPORT_META },
  { version: 35, name: 'voice-reference', sql: SQL_035_VOICE_REFERENCE },
  { version: 38, name: 'doc-relationship-desc', sql: SQL_038_DOC_RELATIONSHIP_DESC },
  { version: 39, name: 'shot-ref', sql: SQL_039_SHOT_REF },
  { version: 40, name: 'media-display-name', sql: SQL_040_MEDIA_DISPLAY_NAME },
  { version: 41, name: 'delivery-rerun', sql: SQL_041_DELIVERY_RERUN },
  { version: 42, name: 'version-no', sql: SQL_042_VERSION_NO },
  { version: 43, name: 'job-result-download', sql: SQL_043_JOB_RESULT_DOWNLOAD },
  { version: 44, name: 'media-version-deleted', sql: SQL_044_MEDIA_VERSION_DELETED },
  { version: 45, name: 'media-review-trigger', sql: SQL_045_MEDIA_REVIEW_TRIGGER },
  { version: 46, name: 'ref-integrity', sql: SQL_046_REF_INTEGRITY },
  // 47 只登记号段：文件 sha256 唯一待裁决，本批只报告（见 sql/047-hash-audit.ts）
  { version: 47, name: 'hash-audit', sql: SQL_047_HASH_AUDIT },
  // 48：按 sha256 合并重复文件 + 唯一索引（数据动作在 sql/048-media-file-merge.ts）
  { version: 48, name: 'media-file-merge', run: runMediaFileMerge, checkpointBefore: true },
  // 49：doc_job_result.media_file_biz_id + 回填 + 索引
  { version: 49, name: 'job-result-media-file', sql: SQL_049_JOB_RESULT_MEDIA_FILE },
  // 50：E-33 subject_seq 键改 TEXT；E-08 bible/script_version/artifact 并入序列
  { version: 50, name: 'subject-seq-text', sql: SQL_050_SUBJECT_SEQ_TEXT },
  // 51：U12-02/U12-03 交付命名规则（状态 queued/interrupted 是文本枚举，不用改表）
  { version: 51, name: 'export-naming', sql: SQL_051_EXPORT_NAMING },
  // 52：E-06 音色是拆镜输入（角色默认 doc_character.voice_profile_json + 单镜覆盖 doc_shot.voice_cfg_json）
  { version: 52, name: 'voice-input', sql: SQL_052_VOICE_INPUT },
  // 53：B-22 外部工具名只作来源记录（doc_media_file.source_tool）
  { version: 53, name: 'media-source-tool', sql: SQL_053_MEDIA_SOURCE_TOOL },
  // 54：E-32 可读 ID 统一发号表（MV_/JOB_/RES_/EXP_/IMG_/VID_/AUD_/OTH_/VR_/REF_）
  { version: 54, name: 'readable-id', sql: SQL_054_READABLE_ID },
  // 55：E-34 交换格式 operation: clear（批次标记 + 清空范围）
  { version: 55, name: 'import-clear', sql: SQL_055_IMPORT_CLEAR },
  // 56：U12-07/U12-08 交付文件夹名称 + 项目资料类型 / 格式（全部可空，老记录回落默认）
  { version: 56, name: 'export-folder-docs', sql: SQL_056_EXPORT_FOLDER_DOCS },
  // 57：R-032 用途/视图回填（view_kind='' 的版本按任务快照唯一还原，不唯一保持空）
  { version: 57, name: 'media-version-view-kind', run: runViewKindBackfill },
  // 58：旧项目兼容取消，删除旧流水线表；历史迁移保留，新库建完即删
  {
    version: 58,
    name: 'drop-legacy-tables',
    sql: SQL_058_DROP_LEGACY_TABLES,
    disableForeignKeys: true,
  },
  // 59：B1 道具画面人物显式声明（none / unnamed / character；旧数据空串走旧逻辑）
  { version: 59, name: 'prop-contains-person', sql: SQL_059_PROP_CONTAINS_PERSON },
  // 60：C4 角色主体类型（human / animal / object；旧数据默认 human，不拆字段）
  { version: 60, name: 'character-subject-type', sql: SQL_060_CHARACTER_SUBJECT_TYPE },
]

export const TARGET_VERSION = MIGRATIONS.reduce((max, m) => Math.max(max, m.version), 0)

/** 读当前 schema 版本；没有 meta 表说明是空库，返回 0。 */
export function currentVersion(db: DatabaseSync): number {
  const hasMeta = db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='meta'`)
    .get()
  if (!hasMeta) return 0
  const row = db.prepare(`SELECT value FROM meta WHERE key='schema_version'`).get() as
    | { value?: string }
    | undefined
  const v = row?.value ? Number(row.value) : 0
  return Number.isFinite(v) ? v : 0
}

export interface MigrateResult {
  from: number
  to: number
  applied: number[]
  /** 本次迁移前的自动备份路径；没备份（空库 / 无新迁移）= null */
  backupPath: string | null
  /**
   * 迁移后立刻做一次只读引用审计（设计 §4 第 3 步「迁移结果附 refCheck 样本」）。
   * 触发器不校验存量，所以升级成功的库也可能有历史孤儿 —— 这里只报告最近 20 条样本，
   * 不修、不删。
   */
  refCheck: RefCheckResult
}

/**
 * 迁移前自动备份（设计 §6 第 1 条）—— 迁移不可回退，先给人留退路。
 *
 * 只要本次要执行 44 或更新的迁移（44 回填数据、45 建触发器），
 * 先把现有 project.db 复制到 `<工程>/.backup/pre-migrate-<from>-<ts>.db`，只保留最近 3 份。
 * 空库（from = 0）没有历史数据，不备份。
 * 备份失败就**停止迁移**并把打算写的路径告诉调用方 —— 宁可不开工，也不在没退路时改库。
 */
const BACKUP_FROM_VERSION = 44
const BACKUP_KEEP = 3
const BACKUP_DIR = '.backup'

/** 主库文件路径；`:memory:` 或读不到时返回空串 */
function mainDbFile(db: DatabaseSync): string {
  const rows = db.prepare('PRAGMA database_list').all() as { name?: string; file?: string }[]
  for (const r of rows) {
    if (String(r.name ?? '') === 'main') {
      const file = String(r.file ?? '').trim()
      return file === ':memory:' ? '' : file
    }
  }
  return ''
}

/** 只留最近 keep 份 pre-migrate 备份（按 mtime 从新到旧） */
function pruneBackups(dir: string, keep: number): void {
  let files: { name: string; at: number }[] = []
  try {
    files = readdirSync(dir)
      .filter((n) => n.startsWith('pre-migrate-') && n.endsWith('.db'))
      .map((n) => ({ name: n, at: statSync(join(dir, n)).mtimeMs }))
      .sort((a, b) => b.at - a.at)
  } catch {
    return
  }
  for (const f of files.slice(keep)) {
    try { rmSync(join(dir, f.name), { force: true }) } catch { /* 尽力而为 */ }
  }
}

function backupBeforeMigrate(db: DatabaseSync, from: number): string | null {
  const file = mainDbFile(db)
  if (!file || !existsSync(file)) return null
  // WAL 里还没写回主文件的页要先落盘，否则复制出来的是半张快照
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)') } catch { /* 读不到就按现有主文件复制 */ }
  const dir = join(dirname(file), BACKUP_DIR)
  const ts = new Date().toISOString().replace(/[:.]/g, '-')
  const target = join(dir, `pre-migrate-${from}-${ts}.db`)
  try {
    mkdirSync(dir, { recursive: true })
    copyFileSync(file, target)
  } catch (err) {
    throw new Error(
      `迁移前自动备份失败：${target}（${(err as Error).message}）；已停止迁移，工程库未改动`,
    )
  }
  pruneBackups(dir, BACKUP_KEEP)
  return target
}

export function migrate(db: DatabaseSync): MigrateResult {
  const from = currentVersion(db)
  const applied: number[] = []
  const ordered = [...MIGRATIONS].sort((a, b) => a.version - b.version)

  let backupPath: string | null = null
  if (from > 0 && ordered.some((m) => m.version > from && m.version >= BACKUP_FROM_VERSION)) {
    backupPath = backupBeforeMigrate(db, from)
  }

  for (const m of ordered) {
    if (m.version <= from) continue
    // 重建父表：必须在 BEGIN 之前关外键（事务里设 foreign_keys 无效）
    if (m.disableForeignKeys) db.exec('PRAGMA foreign_keys = OFF')
    // checkpoint 明令不能在事务里；放在 BEGIN 之前（迁移前备份已先做过一次）
    if (m.checkpointBefore) {
      try { walCheckpoint(db) } catch { /* busy / 只读副本：备份机制已尽力，继续迁移 */ }
    }
    db.exec('BEGIN')
    try {
      if (m.run) m.run(db)
      else db.exec(m.sql ?? '')
      db.prepare(
        `INSERT INTO meta(key,value) VALUES('schema_version',?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(String(m.version))
      db.exec('COMMIT')
      applied.push(m.version)
    } catch (err) {
      db.exec('ROLLBACK')
      throw new Error(
        `迁移 ${m.version}（${m.name}）失败：${(err as Error).message}` +
          (backupPath ? `（迁移前备份：${backupPath}）` : ''),
      )
    } finally {
      if (m.disableForeignKeys) db.exec('PRAGMA foreign_keys = ON')
    }
  }

  return { from, to: currentVersion(db), applied, backupPath, refCheck: refCheck(db) }
}
