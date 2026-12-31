/**
 * 资料版本 —— UI-05 §13「每次正式修改资料后应形成可追溯版本记录」。
 *
 * 一条 doc_version = 某对象在某次 create / edit / import 后的快照。
 * version_no 在同一 (object_category, object_biz_id) 内递增，唯一约束兜底。
 * 这里不做版本合并 / 回滚（V1.0 只要求查看，§13.3）。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { DocCategory, DocVersionRow, DocVersionSource } from '@shared/ipc-contract'
import type { DocObjectType } from '../doc-import/types.ts'
import { allocVersion, docVersionSeqKey } from '../domain/numbering.ts'
import { readSubjectVersion } from '../domain/subject-registry.ts'

/** 交换模型对象类型 → 资料分类（doc_version.object_category 的取值） */
export const CATEGORY_OF_TYPE: Record<DocObjectType, Exclude<DocCategory, 'import'>> = {
  Project: 'project',
  Episode: 'episode',
  Script: 'script',
  SceneOccurrence: 'scene_occurrence',
  Character: 'character',
  Scene: 'scene',
  Prop: 'prop',
  Shot: 'shot',
  Prompt: 'prompt',
  Relationship: 'relationship',
  Issue: 'issue',
}

export interface WriteVersionInput {
  category: Exclude<DocCategory, 'import'>
  objectBizId: string
  source: DocVersionSource
  summary?: string | null
  /** 写入后的整行快照（列名 → 值） */
  snapshot?: unknown
}

/**
 * 写一条版本；返回新版本号。调用方负责放进自己的事务。
 *
 * R-046：版本号只由 `subject_seq` 发号（`doc_version:<category>:<bizId>`），
 * 不再 `MAX(version_no)+1` —— 删掉最高版本行后重新发号继续 +1，不回收。
 */
export function writeVersion(db: DatabaseSync, input: WriteVersionInput): number {
  const versionNo = allocVersion(
    db,
    'doc_version',
    docVersionSeqKey(input.category, input.objectBizId),
  ).value
  db.prepare(
    `INSERT INTO doc_version(
       object_category, object_biz_id, version_no, source, summary, snapshot_json, created_at)
     VALUES(?,?,?,?,?,?,?)`,
  ).run(
    input.category,
    input.objectBizId,
    versionNo,
    input.source,
    input.summary ?? null,
    input.snapshot === undefined ? null : JSON.stringify(input.snapshot),
    Date.now(),
  )
  return versionNo
}

/**
 * 某个对象的最新版本号；没有版本返回 0。
 * 读侧也走注册表（E-13：`doc_version` 注册行的版本读取），不在这里另写一份查询。
 */
export function latestVersionNo(
  db: DatabaseSync,
  category: Exclude<DocCategory, 'import'>,
  objectBizId: string,
): number {
  return readSubjectVersion(db, 'doc_version', docVersionSeqKey(category, objectBizId))
}

/** 版本来源中文（UI-05 §13.2） */
function sourceLabelOf(source: DocVersionSource, versionNo: number): string {
  if (source === 'create') return '手动创建'
  if (source === 'edit') return '手动编辑'
  return versionNo <= 1 ? '首次导入' : '后续导入'
}

/** 快照 JSON → 对象；空 / 坏数据返回 null（不伪造内容） */
function parseSnapshot(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    /* 坏快照按「没有内容」处理 */
  }
  return null
}

/** 版本列表（新 → 旧）。`doc.versions` 的数据源；带快照内容（UI-05 版本历史可查看）。 */
export function listVersions(
  db: DatabaseSync,
  opts: { category: Exclude<DocCategory, 'import'>; objectBizId: string },
): DocVersionRow[] {
  const rows = db
    .prepare(
      `SELECT version_no, source, summary, snapshot_json, created_at
       FROM doc_version
       WHERE object_category = ? AND object_biz_id = ?
       ORDER BY version_no DESC`,
    )
    .all(opts.category, opts.objectBizId) as {
    version_no: number
    source: string
    summary: string | null
    snapshot_json: string | null
    created_at: number
  }[]
  return rows.map((r) => {
    const source = (r.source as DocVersionSource) ?? 'import'
    const versionNo = Number(r.version_no)
    return {
      versionNo,
      source,
      sourceLabel: sourceLabelOf(source, versionNo),
      summary: r.summary === null ? '' : String(r.summary),
      snapshot: parseSnapshot(r.snapshot_json),
      createdAt: Number(r.created_at),
    }
  })
}

/** 最新一条版本（列表「来源」列用）；没有返回 null */
export function latestVersion(
  db: DatabaseSync,
  category: Exclude<DocCategory, 'import'>,
  objectBizId: string,
): DocVersionRow | null {
  const row = db
    .prepare(
      `SELECT version_no, source, summary, snapshot_json, created_at FROM doc_version
       WHERE object_category = ? AND object_biz_id = ?
       ORDER BY version_no DESC LIMIT 1`,
    )
    .get(category, objectBizId) as
    | {
      version_no: number
      source: string
      summary: string | null
      snapshot_json: string | null
      created_at: number
    }
    | undefined
  if (!row) return null
  const source = (row.source as DocVersionSource) ?? 'import'
  const versionNo = Number(row.version_no)
  return {
    versionNo,
    source,
    sourceLabel: sourceLabelOf(source, versionNo),
    summary: row.summary === null ? '' : String(row.summary),
    snapshot: parseSnapshot(row.snapshot_json),
    createdAt: Number(row.created_at),
  }
}
