/**
 * 引用校验与引用计数。
 *
 * 两件事：
 *   1. 写之前：引用字段（episode_biz_id / scene_biz_id / owner_biz_id / source_biz_id …）
 *      指向的对象必须存在，否则 `refNotFound` —— 不许写出悬空 ID。
 *   2. 删之前：被别的资料引用着就拒绝（`referenced`，带计数）—— 删资料不动图片/视频/历史任务。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { DocCategory } from '@shared/ipc-contract'
// 运行时要取值：用相对路径（`@shared` 只是打包别名，node 直接跑脚本时解析不了）
import { categoryOfObjectType, relationEndCategory } from '../../shared/doc-fields.ts'
import { metaOf, type CategoryMeta, type DbRow } from './meta.ts'
import { notFound, refNotFound } from './errors.ts'
import mainI18n from '../i18n.ts'

/** 目标分类固定的引用列 */
const FIXED_REF: Record<string, DocCategory> = {
  episode_biz_id: 'episode',
  scene_biz_id: 'scene',
  scene_occurrence_biz_id: 'scene_occurrence',
}

/** 这一列存的是哪一类对象的 biz_id；不是引用列返回 null */
export function refTargetOf(
  category: DocCategory,
  key: string,
  row: DbRow,
): DocCategory | null {
  const fixed = FIXED_REF[key]
  if (fixed) return fixed
  if (key === 'owner_biz_id' && category === 'prompt') {
    return categoryOfObjectType(row.owner_type as string | null)
  }
  if (key === 'object_biz_id' && category === 'issue') {
    return categoryOfObjectType(row.object_type as string | null)
  }
  if ((key === 'source_biz_id' || key === 'target_biz_id') && category === 'relationship') {
    return relationEndCategory(
      (row.relation_kind as string | null) ?? null,
      key === 'source_biz_id' ? 'source' : 'target',
    )
  }
  return null
}

/** 某个 biz_id 在目标分类里存在吗 */
export function refExists(db: DatabaseSync, category: DocCategory, bizId: string): boolean {
  const meta = metaOf(category)
  if (!meta) return false
  const row = db
    .prepare(`SELECT 1 AS ok FROM ${meta.table} WHERE biz_id = ? AND deleted_at IS NULL LIMIT 1`)
    .get(bizId)
  return row !== undefined
}

/**
 * 校验合并后整行的引用字段。
 * `row` 是「库里旧值 + 本次改动」的结果，所以只查非空引用。
 */
export function assertRefs(db: DatabaseSync, meta: CategoryMeta, row: DbRow): void {
  for (const key of meta.columns) {
    const raw = row[key]
    if (raw === null || raw === undefined) continue
    const value = String(raw).trim()
    if (!value) continue
    const target = refTargetOf(meta.category, key, row)
    if (!target) continue
    const targetMeta = metaOf(target)
    if (!targetMeta) {
      throw refNotFound(key, value, target)
    }
    if (!refExists(db, target, value)) {
      throw refNotFound(key, value, targetMeta.label)
    }
  }
}

/** 被引用的一条规则：labelKey 是主进程语言包的 key，sql 只有 1–2 个 `?`（都是 bizId） */
interface RefRule {
  labelKey: string
  sql: string
  params?: number
}

const RULES: Partial<Record<DocCategory, RefRule[]>> = {
  episode: [
    { labelKey: 'mainDocEdit.refs.script', sql: `SELECT COUNT(*) AS n FROM doc_script WHERE episode_biz_id = ?` },
    {
      labelKey: 'mainDocEdit.refs.sceneOccurrence',
      sql: `SELECT COUNT(*) AS n FROM doc_scene_occurrence WHERE episode_biz_id = ?`,
    },
    { labelKey: 'mainDocEdit.refs.shot', sql: `SELECT COUNT(*) AS n FROM doc_shot WHERE episode_biz_id = ?` },
    { labelKey: 'mainDocEdit.refs.job', sql: `SELECT COUNT(*) AS n FROM doc_job WHERE episode_biz_id = ?` },
  ],
  scene_occurrence: [
    {
      labelKey: 'mainDocEdit.refs.shot',
      sql: `SELECT COUNT(*) AS n FROM doc_shot WHERE scene_occurrence_biz_id = ?`,
    },
  ],
  scene: [
    { labelKey: 'mainDocEdit.refs.shot', sql: `SELECT COUNT(*) AS n FROM doc_shot WHERE scene_biz_id = ?` },
    {
      labelKey: 'mainDocEdit.refs.sceneOccurrence',
      sql: `SELECT COUNT(*) AS n FROM doc_scene_occurrence WHERE scene_biz_id = ?`,
    },
    {
      labelKey: 'mainDocEdit.refs.mediaVersion',
      sql: `SELECT COUNT(*) AS n FROM doc_media_version WHERE asset_type = 'scene' AND asset_biz_id = ? AND deleted_at IS NULL`,
    },
    {
      labelKey: 'mainDocEdit.refs.prompt',
      sql: `SELECT COUNT(*) AS n FROM doc_prompt WHERE owner_type = 'scene' AND owner_biz_id = ?`,
    },
  ],
  character: [
    {
      labelKey: 'mainDocEdit.refs.relationship',
      sql: `SELECT COUNT(*) AS n FROM doc_relationship WHERE source_biz_id = ? OR target_biz_id = ?`,
      params: 2,
    },
    {
      labelKey: 'mainDocEdit.refs.mediaVersion',
      sql: `SELECT COUNT(*) AS n FROM doc_media_version WHERE asset_type = 'character' AND asset_biz_id = ? AND deleted_at IS NULL`,
    },
    {
      labelKey: 'mainDocEdit.refs.prompt',
      sql: `SELECT COUNT(*) AS n FROM doc_prompt WHERE owner_type = 'character' AND owner_biz_id = ?`,
    },
  ],
  prop: [
    {
      labelKey: 'mainDocEdit.refs.relationship',
      sql: `SELECT COUNT(*) AS n FROM doc_relationship WHERE source_biz_id = ? OR target_biz_id = ?`,
      params: 2,
    },
    {
      labelKey: 'mainDocEdit.refs.mediaVersion',
      sql: `SELECT COUNT(*) AS n FROM doc_media_version WHERE asset_type = 'prop' AND asset_biz_id = ? AND deleted_at IS NULL`,
    },
    {
      labelKey: 'mainDocEdit.refs.prompt',
      sql: `SELECT COUNT(*) AS n FROM doc_prompt WHERE owner_type = 'prop' AND owner_biz_id = ?`,
    },
  ],
  shot: [
    {
      labelKey: 'mainDocEdit.refs.relationship',
      sql: `SELECT COUNT(*) AS n FROM doc_relationship WHERE source_biz_id = ? OR target_biz_id = ?`,
      params: 2,
    },
    {
      labelKey: 'mainDocEdit.refs.mediaVersion',
      sql: `SELECT COUNT(*) AS n FROM doc_media_version WHERE asset_type = 'shot' AND asset_biz_id = ? AND deleted_at IS NULL`,
    },
    {
      labelKey: 'mainDocEdit.refs.prompt',
      sql: `SELECT COUNT(*) AS n FROM doc_prompt WHERE owner_type = 'shot' AND owner_biz_id = ?`,
    },
    { labelKey: 'mainDocEdit.refs.job', sql: `SELECT COUNT(*) AS n FROM doc_job WHERE shot_biz_id = ?` },
  ],
}

export interface RefCount {
  label: string
  count: number
}

/** 统计「谁会因为这条被删而断链」。只读，不改库。 */
export function countReferences(
  db: DatabaseSync,
  category: DocCategory,
  bizId: string,
): RefCount[] {
  const rules = RULES[category] ?? []
  const out: RefCount[] = []
  for (const rule of rules) {
    const n = rule.params === 2 ? [bizId, bizId] : [bizId]
    const row = db.prepare(rule.sql).get(...(n as never[])) as { n?: number } | undefined
    const count = Number(row?.n ?? 0)
    if (count > 0) {
      out.push({ label: mainI18n.t(rule.labelKey as never) as string, count })
    }
  }
  return out
}

/** 读一行；没有就 notFound（写操作都先过这里） */
export function requireRow(
  db: DatabaseSync,
  meta: CategoryMeta,
  bizId: string,
): DbRow {
  const row = db
    .prepare(`SELECT * FROM ${meta.table} WHERE biz_id = ? AND deleted_at IS NULL LIMIT 1`)
    .get(bizId) as DbRow | undefined
  if (!row) throw notFound(meta.label, bizId)
  return row
}
