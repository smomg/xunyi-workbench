/**
 * UI-08 资产引用（角色 / 场景 / 道具）。
 *
 * 引用是关系，不是复制（讨论20 R-008 / R-009）：
 *   · 角色、道具 → doc_relationship(shot_character / shot_prop)；
 *   · 场景 → doc_shot.scene_biz_id（一镜一个场景）；
 *   · 解除只删关系，不删资产主体、资产图片与历史任务快照。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { AssetType } from '@shared/ipc-contract'
import { withTransaction } from '../db/change-log.ts'
import { allocateId } from '../doc-edit/ids.ts'
import { metaOf } from '../doc-edit/meta.ts'
import { WorkbenchError } from './shots.ts'
import mainI18n from '../i18n.ts'

const TABLE_OF: Record<AssetType, string> = {
  character: 'doc_character',
  scene: 'doc_scene',
  prop: 'doc_prop',
  shot: 'doc_shot',
}

function getShot(db: DatabaseSync, shotBizId: string): Record<string, unknown> {
  const row = db
    .prepare(`SELECT * FROM doc_shot WHERE biz_id = ? AND deleted_at IS NULL LIMIT 1`)
    .get(shotBizId) as Record<string, unknown> | undefined
  if (!row) {
    throw new WorkbenchError(
      'shotNotFound',
      mainI18n.t('mainWorkbenchOps.shared.shotNotFound', { shotBizId }),
    )
  }
  return row
}

function assertAsset(db: DatabaseSync, kind: AssetType, assetBizId: string): void {
  if (kind === 'shot') {
    throw new WorkbenchError('badRefKind', mainI18n.t('mainWorkbenchOps.refs.shotNotRefKind'))
  }
  const row = db
    .prepare(`SELECT name FROM ${TABLE_OF[kind]} WHERE biz_id = ? AND deleted_at IS NULL LIMIT 1`)
    .get(assetBizId) as { name?: string } | undefined
  if (!row) {
    throw new WorkbenchError(
      'assetNotFound',
      mainI18n.t('mainWorkbenchOps.refs.assetNotFound', { kind, assetBizId }),
    )
  }
}

export function addRef(
  db: DatabaseSync,
  req: { shotBizId: string; kind: AssetType; assetBizId: string },
): { added: true } {
  const shot = getShot(db, req.shotBizId)
  assertAsset(db, req.kind, req.assetBizId)
  const shotBizId = String(shot.biz_id)

  if (req.kind === 'scene') {
    if (String(shot.scene_biz_id ?? '') === req.assetBizId) return { added: true }
    withTransaction(db, { actor: 'user', note: mainI18n.t('mainWorkbenchOps.refs.noteLinkScene') }, (tx) => {
      db.prepare(`UPDATE doc_shot SET scene_biz_id = ?, updated_at = ? WHERE biz_id = ?`)
        .run(req.assetBizId, Date.now(), shotBizId)
      tx.record({
        op: 'workbench-add-ref',
        entity: 'doc_shot',
        before: { scene_biz_id: shot.scene_biz_id ?? null },
        after: { scene_biz_id: req.assetBizId },
        note: mainI18n.t('mainWorkbenchOps.refs.recordLinkScene'),
      })
    })
    return { added: true }
  }

  const relationKind = req.kind === 'character' ? 'shot_character' : 'shot_prop'
  const existing = db
    .prepare(
      `SELECT biz_id, deleted_at FROM doc_relationship
       WHERE relation_kind = ? AND source_biz_id = ? AND target_biz_id = ? LIMIT 1`,
    )
    .get(relationKind, shotBizId, req.assetBizId) as
    | { biz_id: string; deleted_at: number | null }
    | undefined

  if (existing && existing.deleted_at === null) return { added: true }

  withTransaction(db, { actor: 'user', note: mainI18n.t('mainWorkbenchOps.refs.noteLinkAsset') }, (tx) => {
    if (existing) {
      db.prepare(`UPDATE doc_relationship SET deleted_at = NULL WHERE biz_id = ?`)
        .run(String(existing.biz_id))
    } else {
      const meta = metaOf('relationship')!
      const relId = allocateId(db, meta).bizId
      db.prepare(
        `INSERT INTO doc_relationship(
           biz_id, relation_kind, source_biz_id, target_biz_id, created_at)
         VALUES(?,?,?,?,?)`,
      ).run(relId, relationKind, shotBizId, req.assetBizId, Date.now())
    }
    tx.record({
      op: 'workbench-add-ref',
      entity: 'doc_relationship',
      after: { relation_kind: relationKind, source_biz_id: shotBizId, target_biz_id: req.assetBizId },
      note: mainI18n.t('mainWorkbenchOps.refs.recordAddRef'),
    })
  })
  return { added: true }
}

export function removeRef(
  db: DatabaseSync,
  req: { shotBizId: string; kind: AssetType; assetBizId: string },
): { removed: true } {
  const shot = getShot(db, req.shotBizId)
  const shotBizId = String(shot.biz_id)

  if (req.kind === 'scene') {
    if (!shot.scene_biz_id) return { removed: true }
    withTransaction(db, { actor: 'user', note: mainI18n.t('mainWorkbenchOps.refs.noteUnlinkScene') }, (tx) => {
      db.prepare(`UPDATE doc_shot SET scene_biz_id = NULL, updated_at = ? WHERE biz_id = ?`)
        .run(Date.now(), shotBizId)
      tx.record({
        op: 'workbench-remove-ref',
        entity: 'doc_shot',
        before: { scene_biz_id: shot.scene_biz_id },
        after: { scene_biz_id: null },
        note: mainI18n.t('mainWorkbenchOps.refs.recordUnlinkScene'),
      })
    })
    return { removed: true }
  }

  const relationKind = req.kind === 'character' ? 'shot_character' : 'shot_prop'
  withTransaction(db, { actor: 'user', note: mainI18n.t('mainWorkbenchOps.refs.noteUnlinkAsset') }, (tx) => {
    db.prepare(
      `UPDATE doc_relationship SET deleted_at = ?
       WHERE relation_kind = ? AND source_biz_id = ? AND target_biz_id = ? AND deleted_at IS NULL`,
    ).run(Date.now(), relationKind, shotBizId, req.assetBizId)
    tx.record({
      op: 'workbench-remove-ref',
      entity: 'doc_relationship',
      before: { relation_kind: relationKind, source_biz_id: shotBizId, target_biz_id: req.assetBizId },
      after: { deleted_at: Date.now() },
      note: mainI18n.t('mainWorkbenchOps.refs.recordUnlinkRef'),
    })
  })
  return { removed: true }
}
