/**
 * 引用完整性与文件哈希审计（设计《05-数据库完整性治理》§2 D1 / D3）。
 *
 * 两个函数都**只读**：不建表、不修数据、不删除行，跑多少次结果都一样。
 * 应用层用法：
 *   · `project.refCheck` / `project.hashAudit`（显式查询）
 *   · 打开工程时写一条诊断日志（`project/diagnostics.ts`）
 *   · `project.maintain` 输出里带 hashAudit 统计
 *   · 迁移 46/47 的返回里带 refCheck 样本（`db/migrations.ts`）
 *
 * 触发器的口径是「被引用行**存在**」（不要求未删，软删保留历史）；
 * 这里与触发器保持一致：**不过滤 deleted_at**，否则软删父对象的子引用会被误报。
 *
 * 局限（不发挥）：
 *   · `doc_relationship` 只认设计列出的 5 种 relation_kind（character_relation / asset_reference / asset_variant / shot_character / shot_prop）；其它 kind 不校验、不报告。
 *   · `doc_media_usage.target_type='asset'` 没有对象表，跳过；其它未登记类型同样跳过。
 *   · `doc_prompt.owner_type` / `doc_issue.object_type` 用并集逐表查，
 *     类型写错（不在登记表里）＝找不到对应对象，按孤儿报告 —— 无法验证即视为未通过。
 */

import type { DatabaseSync } from 'node:sqlite'
import type {
  HashAuditResult,
  HashAuditSample,
  RefCheckResult,
  RefCheckSample,
} from '@shared/ipc-contract'

/** 一次 refCheck 最多带多少条样本（byKind 里的计数不受此限制） */
export const REF_CHECK_SAMPLE_LIMIT = 20
/** 重复哈希最多报多少个分组 */
export const HASH_AUDIT_SAMPLE_LIMIT = 10
/** 每个重复分组最多带几个文件行样本 */
export const HASH_AUDIT_FILE_SAMPLE_LIMIT = 5

interface RefSpec {
  /** 检查项名（就是类型里的 byKind 键） */
  kind: string
  /** 应存在的目标表（样本里给人看） */
  target: string
  /** 选出「引用有值、目标不存在」的行：row_biz_id + ref_biz_id */
  sql: string
}

/** 可空引用：有值且非空串才校验 */
function nullableRef(
  kind: string,
  table: string,
  column: string,
  targetTable: string,
): RefSpec {
  return {
    kind,
    target: targetTable,
    sql: `SELECT s.biz_id AS row_biz_id, s.${column} AS ref_biz_id
            FROM ${table} s
           WHERE s.${column} IS NOT NULL
             AND s.${column} <> ''
             AND NOT EXISTS (SELECT 1 FROM ${targetTable} t WHERE t.biz_id = s.${column})`,
  }
}

const REF_SPECS: readonly RefSpec[] = [
  // ---------- doc_shot ----------
  nullableRef('doc_shot.episode_biz_id', 'doc_shot', 'episode_biz_id', 'doc_episode'),
  nullableRef(
    'doc_shot.scene_occurrence_biz_id',
    'doc_shot',
    'scene_occurrence_biz_id',
    'doc_scene_occurrence',
  ),
  nullableRef('doc_shot.scene_biz_id', 'doc_shot', 'scene_biz_id', 'doc_scene'),
  // ---------- doc_script ----------
  nullableRef('doc_script.episode_biz_id', 'doc_script', 'episode_biz_id', 'doc_episode'),
  // ---------- doc_scene_occurrence ----------
  nullableRef(
    'doc_scene_occurrence.episode_biz_id',
    'doc_scene_occurrence',
    'episode_biz_id',
    'doc_episode',
  ),
  nullableRef(
    'doc_scene_occurrence.scene_biz_id',
    'doc_scene_occurrence',
    'scene_biz_id',
    'doc_scene',
  ),
  // ---------- doc_prompt：owner_type + owner_biz_id ----------
  {
    kind: 'doc_prompt.owner_biz_id',
    target: 'project|episode|character|scene|prop|shot',
    sql: `SELECT s.biz_id AS row_biz_id, s.owner_biz_id AS ref_biz_id
            FROM doc_prompt s
           WHERE NOT EXISTS (
             SELECT 1 FROM doc_project_info t
              WHERE lower(trim(s.owner_type)) = 'project' AND t.biz_id = s.owner_biz_id
             UNION ALL
             SELECT 1 FROM doc_episode t
              WHERE lower(trim(s.owner_type)) = 'episode' AND t.biz_id = s.owner_biz_id
             UNION ALL
             SELECT 1 FROM doc_character t
              WHERE lower(trim(s.owner_type)) = 'character' AND t.biz_id = s.owner_biz_id
             UNION ALL
             SELECT 1 FROM doc_scene t
              WHERE lower(trim(s.owner_type)) = 'scene' AND t.biz_id = s.owner_biz_id
             UNION ALL
             SELECT 1 FROM doc_prop t
              WHERE lower(trim(s.owner_type)) = 'prop' AND t.biz_id = s.owner_biz_id
             UNION ALL
             SELECT 1 FROM doc_shot t
              WHERE lower(trim(s.owner_type)) = 'shot' AND t.biz_id = s.owner_biz_id
           )`,
  },
  // ---------- doc_relationship：按 relation_kind 查两端 ----------
  {
    kind: 'doc_relationship.character_relation.source_biz_id',
    target: 'doc_character',
    sql: `SELECT s.biz_id AS row_biz_id, s.source_biz_id AS ref_biz_id
            FROM doc_relationship s
           WHERE s.relation_kind = 'character_relation'
             AND NOT EXISTS (SELECT 1 FROM doc_character t WHERE t.biz_id = s.source_biz_id)`,
  },
  {
    kind: 'doc_relationship.character_relation.target_biz_id',
    target: 'doc_character',
    sql: `SELECT s.biz_id AS row_biz_id, s.target_biz_id AS ref_biz_id
            FROM doc_relationship s
           WHERE s.relation_kind = 'character_relation'
             AND NOT EXISTS (SELECT 1 FROM doc_character t WHERE t.biz_id = s.target_biz_id)`,
  },
  {
    kind: 'doc_relationship.shot_character.source_biz_id',
    target: 'doc_shot',
    sql: `SELECT s.biz_id AS row_biz_id, s.source_biz_id AS ref_biz_id
            FROM doc_relationship s
           WHERE s.relation_kind = 'shot_character'
             AND NOT EXISTS (SELECT 1 FROM doc_shot t WHERE t.biz_id = s.source_biz_id)`,
  },
  {
    kind: 'doc_relationship.shot_character.target_biz_id',
    target: 'doc_character',
    sql: `SELECT s.biz_id AS row_biz_id, s.target_biz_id AS ref_biz_id
            FROM doc_relationship s
           WHERE s.relation_kind = 'shot_character'
             AND NOT EXISTS (SELECT 1 FROM doc_character t WHERE t.biz_id = s.target_biz_id)`,
  },
  {
    kind: 'doc_relationship.shot_prop.source_biz_id',
    target: 'doc_shot',
    sql: `SELECT s.biz_id AS row_biz_id, s.source_biz_id AS ref_biz_id
            FROM doc_relationship s
           WHERE s.relation_kind = 'shot_prop'
             AND NOT EXISTS (SELECT 1 FROM doc_shot t WHERE t.biz_id = s.source_biz_id)`,
  },
  {
    kind: 'doc_relationship.shot_prop.target_biz_id',
    target: 'doc_prop',
    sql: `SELECT s.biz_id AS row_biz_id, s.target_biz_id AS ref_biz_id
            FROM doc_relationship s
           WHERE s.relation_kind = 'shot_prop'
             AND NOT EXISTS (SELECT 1 FROM doc_prop t WHERE t.biz_id = s.target_biz_id)`,
  },
  // asset_reference：source 道具 → target 角色（道具外观依赖角色身份）
  {
    kind: 'doc_relationship.asset_reference.source_biz_id',
    target: 'doc_prop',
    sql: `SELECT s.biz_id AS row_biz_id, s.source_biz_id AS ref_biz_id
            FROM doc_relationship s
           WHERE s.relation_kind = 'asset_reference'
             AND NOT EXISTS (SELECT 1 FROM doc_prop t WHERE t.biz_id = s.source_biz_id)`,
  },
  {
    kind: 'doc_relationship.asset_reference.target_biz_id',
    target: 'doc_character',
    sql: `SELECT s.biz_id AS row_biz_id, s.target_biz_id AS ref_biz_id
            FROM doc_relationship s
           WHERE s.relation_kind = 'asset_reference'
             AND NOT EXISTS (SELECT 1 FROM doc_character t WHERE t.biz_id = s.target_biz_id)`,
  },
  // asset_variant：变体 → 直接本体，两端同为 Character / Scene / Prop 之一
  {
    kind: 'doc_relationship.asset_variant.source_biz_id',
    target: 'doc_character|doc_scene|doc_prop',
    sql: `SELECT s.biz_id AS row_biz_id, s.source_biz_id AS ref_biz_id
            FROM doc_relationship s
           WHERE s.relation_kind = 'asset_variant'
             AND NOT EXISTS (
               SELECT 1 FROM doc_character t WHERE t.biz_id = s.source_biz_id
               UNION ALL
               SELECT 1 FROM doc_scene t WHERE t.biz_id = s.source_biz_id
               UNION ALL
               SELECT 1 FROM doc_prop t WHERE t.biz_id = s.source_biz_id
             )`,
  },
  {
    kind: 'doc_relationship.asset_variant.target_biz_id',
    target: 'doc_character|doc_scene|doc_prop',
    sql: `SELECT s.biz_id AS row_biz_id, s.target_biz_id AS ref_biz_id
            FROM doc_relationship s
           WHERE s.relation_kind = 'asset_variant'
             AND NOT EXISTS (
               SELECT 1 FROM doc_character t WHERE t.biz_id = s.target_biz_id
               UNION ALL
               SELECT 1 FROM doc_scene t WHERE t.biz_id = s.target_biz_id
               UNION ALL
               SELECT 1 FROM doc_prop t WHERE t.biz_id = s.target_biz_id
             )`,
  },
  {
    kind: 'doc_relationship.asset_variant.same_type',
    target: 'doc_character|doc_scene|doc_prop（与 source 同类型）',
    sql: `SELECT s.biz_id AS row_biz_id, s.target_biz_id AS ref_biz_id
            FROM doc_relationship s
           WHERE s.relation_kind = 'asset_variant'
             AND (
               (EXISTS (SELECT 1 FROM doc_character t WHERE t.biz_id = s.source_biz_id)
                AND EXISTS (SELECT 1 FROM doc_scene t WHERE t.biz_id = s.target_biz_id))
               OR (EXISTS (SELECT 1 FROM doc_character t WHERE t.biz_id = s.source_biz_id)
                   AND EXISTS (SELECT 1 FROM doc_prop t WHERE t.biz_id = s.target_biz_id))
               OR (EXISTS (SELECT 1 FROM doc_scene t WHERE t.biz_id = s.source_biz_id)
                   AND EXISTS (SELECT 1 FROM doc_character t WHERE t.biz_id = s.target_biz_id))
               OR (EXISTS (SELECT 1 FROM doc_scene t WHERE t.biz_id = s.source_biz_id)
                   AND EXISTS (SELECT 1 FROM doc_prop t WHERE t.biz_id = s.target_biz_id))
               OR (EXISTS (SELECT 1 FROM doc_prop t WHERE t.biz_id = s.source_biz_id)
                   AND EXISTS (SELECT 1 FROM doc_character t WHERE t.biz_id = s.target_biz_id))
               OR (EXISTS (SELECT 1 FROM doc_prop t WHERE t.biz_id = s.source_biz_id)
                   AND EXISTS (SELECT 1 FROM doc_scene t WHERE t.biz_id = s.target_biz_id))
             )`,
  },
  // ---------- doc_issue：object_type + object_biz_id（可空）----------
  {
    kind: 'doc_issue.object_biz_id',
    target: 'project|episode|script|scene|scene_occurrence|character|prop|shot|prompt|relationship|issue',
    sql: `SELECT s.biz_id AS row_biz_id, s.object_biz_id AS ref_biz_id
            FROM doc_issue s
           WHERE s.object_biz_id IS NOT NULL
             AND s.object_biz_id <> ''
             AND NOT EXISTS (
               SELECT 1 FROM doc_project_info t
                WHERE lower(trim(s.object_type)) = 'project' AND t.biz_id = s.object_biz_id
               UNION ALL
               SELECT 1 FROM doc_episode t
                WHERE lower(trim(s.object_type)) = 'episode' AND t.biz_id = s.object_biz_id
               UNION ALL
               SELECT 1 FROM doc_script t
                WHERE lower(trim(s.object_type)) = 'script' AND t.biz_id = s.object_biz_id
               UNION ALL
               SELECT 1 FROM doc_scene t
                WHERE lower(trim(s.object_type)) = 'scene' AND t.biz_id = s.object_biz_id
               UNION ALL
               SELECT 1 FROM doc_scene_occurrence t
                WHERE lower(trim(s.object_type)) IN ('sceneoccurrence', 'scene_occurrence')
                  AND t.biz_id = s.object_biz_id
               UNION ALL
               SELECT 1 FROM doc_character t
                WHERE lower(trim(s.object_type)) = 'character' AND t.biz_id = s.object_biz_id
               UNION ALL
               SELECT 1 FROM doc_prop t
                WHERE lower(trim(s.object_type)) = 'prop' AND t.biz_id = s.object_biz_id
               UNION ALL
               SELECT 1 FROM doc_shot t
                WHERE lower(trim(s.object_type)) = 'shot' AND t.biz_id = s.object_biz_id
               UNION ALL
               SELECT 1 FROM doc_prompt t
                WHERE lower(trim(s.object_type)) = 'prompt' AND t.biz_id = s.object_biz_id
               UNION ALL
               SELECT 1 FROM doc_relationship t
                WHERE lower(trim(s.object_type)) = 'relationship' AND t.biz_id = s.object_biz_id
               UNION ALL
               SELECT 1 FROM doc_issue t
                WHERE lower(trim(s.object_type)) = 'issue' AND t.biz_id = s.object_biz_id
             )`,
  },
  // ---------- doc_media_usage：按 target_type（asset 跳过）----------
  {
    kind: 'doc_media_usage.target_biz_id.shot',
    target: 'doc_shot',
    sql: `SELECT CAST(s.id AS TEXT) AS row_biz_id, s.target_biz_id AS ref_biz_id
            FROM doc_media_usage s
           WHERE lower(trim(s.target_type)) = 'shot'
             AND NOT EXISTS (SELECT 1 FROM doc_shot t WHERE t.biz_id = s.target_biz_id)`,
  },
  {
    kind: 'doc_media_usage.target_biz_id.job',
    target: 'doc_job',
    sql: `SELECT CAST(s.id AS TEXT) AS row_biz_id, s.target_biz_id AS ref_biz_id
            FROM doc_media_usage s
           WHERE lower(trim(s.target_type)) = 'job'
             AND NOT EXISTS (SELECT 1 FROM doc_job t WHERE t.biz_id = s.target_biz_id)`,
  },
  {
    kind: 'doc_media_usage.target_biz_id.result',
    target: 'doc_job_result',
    sql: `SELECT CAST(s.id AS TEXT) AS row_biz_id, s.target_biz_id AS ref_biz_id
            FROM doc_media_usage s
           WHERE lower(trim(s.target_type)) = 'result'
             AND NOT EXISTS (SELECT 1 FROM doc_job_result t WHERE t.biz_id = s.target_biz_id)`,
  },
]

/**
 * 扫描孤儿引用。只读；`byKind` 给全量计数，`samples` 截断（默认最多 20 条）。
 * 返回的 `total` 是**所有**孤儿数，不是 samples 的长度。
 */
export function refCheck(db: DatabaseSync): RefCheckResult {
  const byKind: Record<string, number> = {}
  const samples: RefCheckSample[] = []
  let total = 0

  for (const spec of REF_SPECS) {
    const counted = db
      .prepare(`SELECT COUNT(*) AS n FROM (${spec.sql})`)
      .get() as { n?: number } | undefined
    const n = Number(counted?.n ?? 0)
    if (n === 0) continue
    total += n
    byKind[spec.kind] = n
    if (samples.length >= REF_CHECK_SAMPLE_LIMIT) continue
    const rest = REF_CHECK_SAMPLE_LIMIT - samples.length
    const rows = db
      .prepare(`SELECT * FROM (${spec.sql}) LIMIT ?`)
      .all(rest) as { row_biz_id?: string | null; ref_biz_id?: string | null }[]
    for (const row of rows) {
      samples.push({
        kind: spec.kind,
        rowBizId: row.row_biz_id === null || row.row_biz_id === undefined
          ? null
          : String(row.row_biz_id),
        refBizId: String(row.ref_biz_id ?? ''),
        target: spec.target,
      })
    }
  }

  return { total, byKind, samples }
}

/**
 * 统计 `doc_media_file` 里重复的 sha256（设计 §2 D3）。
 *
 * **不加唯一索引**：存量可能重复，去重会合并文件行、改 `doc_media_version` 引用，
 * 属未裁决动作（唯一约束待裁决，不在本批）。这里只报告组数 / 行数 / 样本。
 */
export function hashAudit(db: DatabaseSync): HashAuditResult {
  const totalRow = db.prepare('SELECT COUNT(*) AS n FROM doc_media_file').get() as
    | { n?: number }
    | undefined
  const totalFiles = Number(totalRow?.n ?? 0)

  const groups = db
    .prepare(
      `SELECT sha256, COUNT(*) AS c
         FROM doc_media_file
        GROUP BY sha256
       HAVING COUNT(*) > 1
        ORDER BY c DESC, sha256`,
    )
    .all() as { sha256?: string | null; c?: number }[]

  const samples: HashAuditSample[] = []
  let duplicateRows = 0
  for (const g of groups) {
    const sha256 = String(g.sha256 ?? '')
    const count = Number(g.c ?? 0)
    duplicateRows += count
    if (samples.length >= HASH_AUDIT_SAMPLE_LIMIT) continue
    const ids = db
      .prepare(
        `SELECT biz_id FROM doc_media_file WHERE sha256 = ? ORDER BY id LIMIT ?`,
      )
      .all(sha256, HASH_AUDIT_FILE_SAMPLE_LIMIT) as { biz_id?: string | null }[]
    samples.push({
      sha256,
      count,
      fileBizIds: ids.map((r) => String(r.biz_id ?? '')),
    })
  }

  return {
    totalFiles,
    duplicateGroups: groups.length,
    duplicateRows,
    samples,
  }
}
