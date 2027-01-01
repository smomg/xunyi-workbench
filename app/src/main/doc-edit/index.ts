/**
 * 资料中心写操作 —— 新增 / 编辑 / 删除。
 *
 * 三条铁律（架构守则 3 + 界面设计 §5.4/5.5）：
 *   1. 正式 ID 只在创建时分配（见 ids.ts），分配后不再变；
 *   2. 删除先查引用，被引用就拒绝（`referenced`），删资料**不动**图片 / 视频 / 历史任务；
 *   3. 全部写操作走事务 + change_log；编辑带 expectedUpdatedAt 时先比版本，不等就 `editConflict` 且不写库。
 *
 * 编辑合并策略（§5.5「不同字段可以合并，同一字段冲突由用户选择」）：
 *   本轮先做「整行版本号」这一层 —— 库里的 updated_at 与编辑者拿到的值不一致就整体拒绝，
 *   由界面提示「重新载入」；字段级三方合并留到下一版。
 */

import type { DatabaseSync } from 'node:sqlite'
import type {
  DocCategory,
  DocCreateResult,
  DocDeleteResult,
  DocUpdateResult,
} from '@shared/ipc-contract'
import { withTransaction } from '../db/change-log.ts'
import { writeVersion } from '../doc-version/index.ts'
import { metaOf, type CategoryMeta, type DbRow } from './meta.ts'
import { allocateId, registerId, retireId } from './ids.ts'
import { assertRefs, countReferences, requireRow } from './refs.ts'
import {
  assertRequired,
  keepTableColumns,
  nameOf,
  sanitizeFields,
  withDerivedColumns,
} from './values.ts'
import {
  alreadyExists,
  editConflict,
  fieldRequired,
  notDeletable,
  referenced,
  unsupported,
} from './errors.ts'
import mainI18n from '../i18n.ts'
import { fieldLabel, listSeparator } from '../doc-query/labels.ts'

/** 取分类元信息；import 这种非资料分类直接拒绝 */
function requireMeta(category: DocCategory, what: string): CategoryMeta {
  const meta = metaOf(category)
  if (!meta) throw unsupported(category, what)
  return meta
}

/** 版本列（关系表用 created_at） */
function stampOf(meta: CategoryMeta, row: DbRow): number {
  const n = Number(row[meta.stampColumn])
  return Number.isFinite(n) ? n : 0
}

/** 表里这一行的整数主键（change_log.entity_id 用） */
function rowIdOf(row: DbRow): number | null {
  const n = Number(row.id)
  return Number.isFinite(n) ? n : null
}

function insertRow(db: DatabaseSync, meta: CategoryMeta, row: DbRow): void {
  const now = Date.now()
  const cols: string[] = []
  const vals: unknown[] = []
  if (meta.category === 'project') {
    cols.push('id')
    vals.push(1)
  }
  cols.push('biz_id')
  vals.push(row.biz_id)
  for (const k of meta.columns) {
    if (!(k in row)) continue
    cols.push(k)
    vals.push(row[k])
  }
  cols.push('created_at')
  vals.push(now)
  if (meta.stampColumn === 'updated_at') {
    cols.push('updated_at')
    vals.push(now)
  }
  db.prepare(
    `INSERT INTO ${meta.table}(${cols.join(',')})
     VALUES(${cols.map(() => '?').join(',')})`,
  ).run(...(vals as never[]))
}

/** 新建一条资料 → 分配正式 ID → 返回它 */
export function createDoc(
  db: DatabaseSync,
  input: {
    category: DocCategory
    fields?: Record<string, string>
    /**
     * 关系类型的内部指定（只有 `category='relationship'` 时生效）。
     *
     * `relation_kind` 不在界面可编辑字段里（资料中心的老关系编辑只做角色↔角色），
     * 但领域层需要建指定 kind 的关系 —— 例如道具 → 角色引用 `asset_reference`。
     * 不传 = 维持原有默认 `character_relation`。
     */
    relationKind?: string
  },
): DocCreateResult {
  const meta = requireMeta(input.category, mainI18n.t('mainDocEdit.actions.create'))
  const payload = keepTableColumns(
    meta,
    withDerivedColumns(meta, sanitizeFields(meta.category, input.fields)),
  )
  // 关系类型由领域层内部指定（不经过界面字段校验）；默认值仍在这里兜底
  if (meta.category === 'relationship' && input.relationKind) {
    payload.relation_kind = input.relationKind
  }
  // doc_relationship.description 是 NOT NULL DEFAULT ''：
  // 界面把「关系说明」清空时写空串，不能写 NULL
  if (meta.category === 'relationship' && payload.description === null) {
    payload.description = ''
  }

  // 项目是单例：库里已有就别再建
  if (meta.category === 'project') {
    const existing = db
      .prepare(`SELECT biz_id FROM doc_project_info WHERE id = 1 LIMIT 1`)
      .get() as { biz_id?: string } | undefined
    if (existing) throw alreadyExists(meta.label, String(existing.biz_id ?? 'PROJECT_001'))
  }

  // 库里的默认值（不给就补，给了就用用户的）
  if (meta.category === 'relationship' && !payload.relation_kind) {
    payload.relation_kind = 'character_relation'
  }
  if (meta.category === 'issue' && !payload.status) payload.status = 'pending'

  // shot / scene_occurrence 的 ID 依赖所属集：先要它，再发号
  let episodeBizId = ''
  if (meta.category === 'shot' || meta.category === 'scene_occurrence') {
    episodeBizId = String(payload.episode_biz_id ?? '').trim()
    if (!episodeBizId) {
      throw fieldRequired(meta.label, 'episode_biz_id', fieldLabel(meta.category, 'episode_biz_id'))
    }
  }

  const alloc = allocateId(db, meta, {
    episodeBizId,
    episodeNumber: payload.episode_number === undefined ? null : Number(payload.episode_number),
  })
  const merged: DbRow = { ...payload, ...alloc.auto, biz_id: alloc.bizId }

  assertRequired(meta, merged, null)
  assertRefs(db, meta, merged)

  withTransaction(db, { actor: 'user', note: mainI18n.t('mainDocEdit.audit.createNote', { label: meta.label }) }, (tx) => {
    insertRow(db, meta, merged)
    registerId(db, meta, alloc.bizId, nameOf(merged))
    const after = requireRow(db, meta, alloc.bizId)
    writeVersion(db, {
      category: meta.category as Exclude<DocCategory, 'import'>,
      objectBizId: alloc.bizId,
      source: 'create',
      summary: mainI18n.t('mainDocEdit.audit.createSummary', { label: meta.label }),
      snapshot: after,
    })
    tx.record({
      op: 'doc-create',
      entity: meta.table,
      entityId: rowIdOf(after),
      after,
      note: `${meta.label} ${alloc.bizId}`,
    })
  })

  return { bizId: alloc.bizId }
}

/**
 * 改一条资料。
 *
 * - 只改传了的字段（没传的列保持原值）；
 * - `expectedUpdatedAt` 给了就必须与库里的版本列相等，否则 `editConflict`（不写库）；
 * - 必填只拦「这次把必填改空」，历史残缺资料还能继续编辑。
 */
export function updateDoc(
  db: DatabaseSync,
  input: {
    category: DocCategory
    bizId: string
    fields?: Record<string, string>
    expectedUpdatedAt?: number
  },
): DocUpdateResult {
  const meta = requireMeta(input.category, mainI18n.t('mainDocEdit.actions.update'))
  const bizId = (input.bizId ?? '').trim()
  const before = requireRow(db, meta, bizId)

  const current = stampOf(meta, before)
  const expected = input.expectedUpdatedAt
  if (expected !== undefined && expected !== null && Number(expected) !== current) {
    throw editConflict(Number(expected), current, bizId)
  }

  const payload = keepTableColumns(
    meta,
    withDerivedColumns(meta, sanitizeFields(meta.category, input.fields)),
  )
  // 关系说明列是 NOT NULL DEFAULT ''：清空时写空串（SQLite 不接受 NULL）
  if (meta.category === 'relationship' && payload.description === null) {
    payload.description = ''
  }
  if (Object.keys(payload).length === 0) return { updated: true }

  const merged: DbRow = { ...before, ...payload }
  assertRequired(meta, merged, before)
  assertRefs(db, meta, merged)

  withTransaction(db, { actor: 'user', note: mainI18n.t('mainDocEdit.audit.updateNote', { label: meta.label }) }, (tx) => {
    const cols = [...Object.keys(payload)]
    const vals: unknown[] = cols.map((c) => payload[c])
    if (meta.stampColumn === 'updated_at') {
      cols.push('updated_at')
      vals.push(Date.now())
    }
    vals.push(bizId)
    db.prepare(
      `UPDATE ${meta.table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE biz_id = ?`,
    ).run(...(vals as never[]))
    const after = requireRow(db, meta, bizId)
    writeVersion(db, {
      category: meta.category as Exclude<DocCategory, 'import'>,
      objectBizId: bizId,
      source: 'edit',
      summary: mainI18n.t('mainDocEdit.audit.updateSummary', {
        fields: Object.keys(payload).join(listSeparator()),
      }),
      snapshot: after,
    })
    tx.record({
      op: 'doc-update',
      entity: meta.table,
      entityId: rowIdOf(before),
      before,
      after,
      note: `${meta.label} ${bizId}`,
    })
  })

  return { updated: true }
}

/**
 * 删一条资料。
 *
 * 被引用就拒绝并返回引用计数；成功时只删资料行 + 写 change_log，
 * 已经生成的图片 / 视频 / 历史任务一律保留（设计 §5.6）。
 */
export function deleteDoc(
  db: DatabaseSync,
  input: { category: DocCategory; bizId: string },
): DocDeleteResult {
  const meta = requireMeta(input.category, mainI18n.t('mainDocEdit.actions.delete'))
  if (meta.category === 'project') {
    throw notDeletable(meta.label, mainI18n.t('mainDocEdit.errors.singletonReason'))
  }
  const bizId = (input.bizId ?? '').trim()
  const before = requireRow(db, meta, bizId)

  const refs = countReferences(db, meta.category, bizId)
  if (refs.length > 0) throw referenced(meta.label, bizId, refs)

  withTransaction(db, { actor: 'user', note: mainI18n.t('mainDocEdit.audit.deleteNote', { label: meta.label }) }, (tx) => {
    // 逻辑删除（讨论20 R-014）：保留记录、版本与原始文件；列表 / 详情默认过滤
    const deletedAt = Date.now()
    db.prepare(`UPDATE ${meta.table} SET deleted_at = ? WHERE biz_id = ?`).run(deletedAt, bizId)
    // 号不复用：索引行留着，只标 deleted
    retireId(db, meta, bizId)
    // 删除也留一条版本（与镜头删除一致）；版本号照常 +1，不回收
    writeVersion(db, {
      category: meta.category as Exclude<DocCategory, 'import'>,
      objectBizId: bizId,
      source: 'edit',
      summary: mainI18n.t('mainDocEdit.audit.deleteSummary', { label: meta.label }),
      snapshot: { ...before, deleted_at: deletedAt },
    })
    tx.record({
      op: 'doc-delete',
      entity: meta.table,
      entityId: rowIdOf(before),
      before,
      after: { deleted_at: deletedAt },
      note: mainI18n.t('mainDocEdit.audit.deleteRecordNote', { label: meta.label, id: bizId }),
    })
  })

  return { deleted: true }
}
