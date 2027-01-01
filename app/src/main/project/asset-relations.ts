/**
 * 道具 → 角色引用（`doc_relationship.relation_kind='asset_reference'`）的资产侧领域实现。
 *
 * 与 `workbench/asset-reference.ts` 的分工：
 *   - 本模块负责**读**（资产详情里的正 / 反向引用、会用到哪张角色图）和**写**
 *     （新增 / 修改 / 删除一条引用）；
 *   - 生成端仍由 `workbench/asset-reference.ts` 解析参考图，两者共用
 *     `pickCharacterReferenceImage`，保证「详情里显示的图」=「生成时真正用的图」。
 *
 * 三条边界：
 *   · 方向固定：source = 道具，target = 角色；relation_type 只 face / body；
 *   · 关系不是状态：写操作走事务 + change_log，**不调用** `transition()`；
 *   · 不恢复 anchor 实体 / 锚点 UI —— 角色可用参考图只看 `doc_media_version`。
 */

import type { DatabaseSync } from 'node:sqlite'
import type {
  AssetReferenceImage,
  AssetReferenceRemoveResult,
  AssetReferenceUpsertResult,
  AssetReferenceUsage,
  AssetReferenceView,
  AssetType,
} from '@shared/ipc-contract'
import { createDoc, deleteDoc, updateDoc } from '../doc-edit/index.ts'
import { detectAssetReferenceCycles } from '../doc-import/validate.ts'
import mainI18n from '../i18n.ts'

export const ASSET_REFERENCE_KIND = 'asset_reference'

/** relation_type 只表示「用角色哪类参考」，不是任意关系名 */
const USAGES: readonly AssetReferenceUsage[] = ['face', 'body']

/** face 优先 closeup；body 优先 turnaround，其次 portrait */
const PREFERRED_VIEWS: Record<AssetReferenceUsage, readonly string[]> = {
  face: ['closeup'],
  body: ['turnaround', 'portrait'],
}

/** 资产引用写操作的错误：code 原样送到 Renderer（界面按 code 分支） */
export class AssetReferenceError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'AssetReferenceError'
    this.code = code
  }
}

function fail(code: string, message: string): never {
  throw new AssetReferenceError(code, message)
}

/** relation_type → face / body；非法值返回 null（不伪造默认值） */
export function usageOf(raw: string | null | undefined): AssetReferenceUsage | null {
  const v = String(raw ?? '').trim().toLowerCase()
  return (USAGES as readonly string[]).includes(v) ? (v as AssetReferenceUsage) : null
}

/** 生成端实际会用的角色参考图（已采用 + 版本未删 + 文件 active） */
export interface CharacterReferenceImage {
  versionBizId: string
  mediaFileBizId: string
  relPath: string
  fileName: string
  viewKind: string
}

const CHARACTER_IMAGE_SELECT = `
  SELECT v.biz_id AS biz_id,
         v.media_file_biz_id AS media_file_biz_id,
         v.view_kind AS view_kind,
         f.rel_path AS rel_path,
         f.file_name AS file_name
  FROM doc_media_version v
  JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
  WHERE v.asset_type = 'character'
    AND v.asset_biz_id = ?
    AND v.media_kind = 'image'
    AND v.deleted_at IS NULL
    AND f.lifecycle = 'active'
    AND v.review_status = 'adopted'
`

interface CharacterImageRow {
  biz_id: string
  media_file_biz_id: string
  view_kind: string | null
  rel_path: string
  file_name: string
}

/**
 * 取角色「可用参考图」：优先该用途对应视图的已采用图（默认图优先、新图优先），
 * 否则取角色当前的默认 / 最新已采用图；没有返回 null。
 *
 * 候选图不算可用 —— 参考图必须是用户采用过的。
 */
export function pickCharacterReferenceImage(
  db: DatabaseSync,
  characterBizId: string,
  usage: AssetReferenceUsage,
): CharacterReferenceImage | null {
  for (const view of PREFERRED_VIEWS[usage]) {
    const row = db
      .prepare(
        `${CHARACTER_IMAGE_SELECT} AND v.view_kind = ?
         ORDER BY v.is_default DESC, v.id DESC LIMIT 1`,
      )
      .get(characterBizId, view) as CharacterImageRow | undefined
    if (row) return imageOf(row)
  }
  const fallback = db
    .prepare(`${CHARACTER_IMAGE_SELECT} ORDER BY v.is_default DESC, v.id DESC LIMIT 1`)
    .get(characterBizId) as CharacterImageRow | undefined
  return fallback ? imageOf(fallback) : null
}

function imageOf(row: CharacterImageRow): CharacterReferenceImage {
  return {
    versionBizId: String(row.biz_id),
    mediaFileBizId: String(row.media_file_biz_id),
    relPath: String(row.rel_path ?? ''),
    fileName: String(row.file_name ?? ''),
    viewKind: String(row.view_kind ?? ''),
  }
}

interface RelationViewRow {
  relation_biz_id: string
  source_biz_id: string
  target_biz_id: string
  relation_type: string | null
  description: string | null
  source_name: string | null
  target_name: string | null
  source_deleted_at: number | null
  target_deleted_at: number | null
}

const RELATION_VIEW_SELECT = `
  SELECT r.biz_id AS relation_biz_id,
         r.source_biz_id AS source_biz_id,
         r.target_biz_id AS target_biz_id,
         r.relation_type AS relation_type,
         r.description AS description,
         p.name AS source_name,
         p.deleted_at AS source_deleted_at,
         c.name AS target_name,
         c.deleted_at AS target_deleted_at
  FROM doc_relationship r
  LEFT JOIN doc_prop p ON p.biz_id = r.source_biz_id
  LEFT JOIN doc_character c ON c.biz_id = r.target_biz_id
  WHERE r.relation_kind = '${ASSET_REFERENCE_KIND}'
    AND r.deleted_at IS NULL
`

/**
 * 关系行 → 只读视图。
 * 目标角色存在且 relation_type 合法时解析「会用的那张图」；否则 image=null。
 */
function viewOf(db: DatabaseSync, row: RelationViewRow, direction: 'source' | 'target'): AssetReferenceView {
  const targetAlive = row.target_deleted_at === null && row.target_name !== null
  const usage = usageOf(row.relation_type)
  const image: AssetReferenceImage | null = targetAlive && usage
    ? pickCharacterReferenceImage(db, String(row.target_biz_id), usage)
    : null
  return {
    relationBizId: String(row.relation_biz_id),
    source: {
      assetType: 'prop',
      bizId: String(row.source_biz_id),
      name: String(row.source_name ?? row.source_biz_id),
    },
    target: {
      assetType: 'character',
      bizId: String(row.target_biz_id),
      name: String(row.target_name ?? row.target_biz_id),
    },
    relationType: String(row.relation_type ?? ''),
    description: row.description === null || String(row.description) === ''
      ? null
      : String(row.description),
    direction,
    image,
  }
}

/**
 * 资产详情用的正 / 反向引用。
 *   references    = 该资产作为 source（道具）的引用；
 *   referencedBy  = 该资产作为 target（角色）被哪些道具引用。
 *
 * 方向固定，所以按列名直接查：角色不会成为 source，场景两边都查不到（空数组）。
 */
export function listAssetReferenceViews(
  db: DatabaseSync,
  req: { assetType: AssetType; assetBizId: string },
): { references: AssetReferenceView[]; referencedBy: AssetReferenceView[] } {
  const bizId = String(req.assetBizId ?? '').trim()
  if (!bizId) return { references: [], referencedBy: [] }
  const outgoing = db
    .prepare(`${RELATION_VIEW_SELECT} AND r.source_biz_id = ? ORDER BY r.id`)
    .all(bizId) as unknown as RelationViewRow[]
  const incoming = db
    .prepare(`${RELATION_VIEW_SELECT} AND r.target_biz_id = ? ORDER BY r.id`)
    .all(bizId) as unknown as RelationViewRow[]
  return {
    references: outgoing.map((row) => viewOf(db, row, 'source')),
    referencedBy: incoming.map((row) => viewOf(db, row, 'target')),
  }
}

interface RelationRow {
  biz_id: string
  relation_kind: string
  source_biz_id: string
  target_biz_id: string
  relation_type: string | null
  description: string | null
  created_at: number
}

function nameOfProp(db: DatabaseSync, propBizId: string): string | null {
  const row = db
    .prepare(`SELECT name FROM doc_prop WHERE biz_id = ? AND deleted_at IS NULL`)
    .get(propBizId) as { name?: string | null } | undefined
  return row ? String(row.name ?? propBizId) : null
}

function nameOfCharacter(db: DatabaseSync, characterBizId: string): string | null {
  const row = db
    .prepare(`SELECT name FROM doc_character WHERE biz_id = ? AND deleted_at IS NULL`)
    .get(characterBizId) as { name?: string | null } | undefined
  return row ? String(row.name ?? characterBizId) : null
}

/**
 * 新加的边会不会和已有 asset_reference 边一起成环。
 * 更新时排除被改的那条（它会被替换成新边）。
 */
function formsCycle(
  db: DatabaseSync,
  source: string,
  target: string,
  skipRelationBizId: string,
): boolean {
  const rows = db
    .prepare(
      `SELECT biz_id, source_biz_id, target_biz_id FROM doc_relationship
       WHERE relation_kind = '${ASSET_REFERENCE_KIND}' AND deleted_at IS NULL`,
    )
    .all() as { biz_id: string; source_biz_id: string; target_biz_id: string }[]
  const edges = rows
    .filter((r) => !skipRelationBizId || String(r.biz_id) !== skipRelationBizId)
    .map((r) => ({ source: String(r.source_biz_id), target: String(r.target_biz_id) }))
  edges.push({ source, target })
  const cycles = detectAssetReferenceCycles(edges)
  return cycles.some((cycle) => {
    for (let i = 0; i < cycle.length; i += 1) {
      if (cycle[i] === source && cycle[(i + 1) % cycle.length] === target) return true
    }
    return false
  })
}

export interface UpsertAssetReferenceInput {
  propBizId: string
  characterBizId: string
  usage: string
  description?: string | null
  relationBizId?: string | null
}

/**
 * 新建 / 修改一条道具 → 角色引用。
 *
 * 写操作复用资料中心的 `createDoc` / `updateDoc`（同一套事务、change_log、
 * 版本号与 ID 发号），本函数只补 asset_reference 的领域校验。
 */
export function upsertAssetReference(
  db: DatabaseSync,
  input: UpsertAssetReferenceInput,
): AssetReferenceUpsertResult {
  const propBizId = String(input.propBizId ?? '').trim()
  const characterBizId = String(input.characterBizId ?? '').trim()
  if (!propBizId) {
    fail('assetReferenceBadSource', mainI18n.t('mainProjectMedia.relations.badSource'))
  }
  if (!characterBizId) {
    fail('assetReferenceBadTarget', mainI18n.t('mainProjectMedia.relations.badTarget'))
  }
  if (propBizId === characterBizId) {
    fail(
      'assetReferenceSelf',
      mainI18n.t('mainProjectMedia.relations.selfReference', { id: propBizId }),
    )
  }
  const usage = usageOf(input.usage)
  if (!usage) {
    fail(
      'assetReferenceBadUsage',
      mainI18n.t('mainProjectMedia.relations.badUsage', {
        usage: String(input.usage ?? ''),
      }),
    )
  }

  const propName = nameOfProp(db, propBizId)
  if (propName === null) {
    fail(
      'assetReferenceSourceNotProp',
      mainI18n.t('mainProjectMedia.relations.sourceNotProp', { id: propBizId }),
    )
  }
  const characterName = nameOfCharacter(db, characterBizId)
  if (characterName === null) {
    fail(
      'assetReferenceTargetNotCharacter',
      mainI18n.t('mainProjectMedia.relations.targetNotCharacter', { id: characterBizId }),
    )
  }

  const relationBizId = String(input.relationBizId ?? '').trim()
  let before: RelationRow | null = null
  if (relationBizId) {
    before = (db
      .prepare(
        `SELECT biz_id, relation_kind, source_biz_id, target_biz_id, relation_type, description, created_at
         FROM doc_relationship WHERE biz_id = ? AND deleted_at IS NULL`,
      )
      .get(relationBizId) ?? null) as RelationRow | null
    if (!before || String(before.relation_kind) !== ASSET_REFERENCE_KIND) {
      fail(
        'assetReferenceNotFound',
        mainI18n.t('mainProjectMedia.relations.notFound', { id: relationBizId }),
      )
    }
    if (String(before.source_biz_id) !== propBizId) {
      fail(
        'assetReferenceNotFound',
        mainI18n.t('mainProjectMedia.relations.notOwnedByProp', {
          relation: relationBizId,
          prop: propBizId,
          source: String(before.source_biz_id),
        }),
      )
    }
  }

  // 同一道具对同一角色只保留一条引用：改参考类型请按 relationBizId 更新
  const dup = db
    .prepare(
      `SELECT biz_id FROM doc_relationship
       WHERE relation_kind = '${ASSET_REFERENCE_KIND}'
         AND deleted_at IS NULL
         AND source_biz_id = ? AND target_biz_id = ?
         AND biz_id <> ?`,
    )
    .get(propBizId, characterBizId, relationBizId) as { biz_id?: string } | undefined
  if (dup) {
    fail(
      'assetReferenceDuplicate',
      mainI18n.t('mainProjectMedia.relations.duplicate', {
        prop: propName,
        character: characterName,
        id: String(dup.biz_id),
      }),
    )
  }

  if (formsCycle(db, propBizId, characterBizId, relationBizId)) {
    fail(
      'assetReferenceCycle',
      mainI18n.t('mainProjectMedia.relations.cycle', {
        prop: propBizId,
        character: characterBizId,
      }),
    )
  }

  const description = String(input.description ?? '').trim()
  const fields: Record<string, string> = {
    source_biz_id: propBizId,
    target_biz_id: characterBizId,
    relation_type: usage,
    description,
  }

  if (before) {
    updateDoc(db, {
      category: 'relationship',
      bizId: relationBizId,
      fields,
      expectedUpdatedAt: Number(before.created_at ?? 0),
    })
    return { relationBizId, created: false }
  }

  const created = createDoc(db, {
    category: 'relationship',
    fields,
    relationKind: ASSET_REFERENCE_KIND,
  })
  return { relationBizId: created.bizId, created: true }
}

/**
 * 按 relationBizId 删除一条道具引用（逻辑删除）。
 * 复用 `deleteDoc`：事务 + change_log + 版本记录都在那里；不动图片 / 任务。
 */
export function removeAssetReference(
  db: DatabaseSync,
  input: { relationBizId: string },
): AssetReferenceRemoveResult {
  const relationBizId = String(input.relationBizId ?? '').trim()
  if (!relationBizId) {
    fail(
      'assetReferenceNotFound',
      mainI18n.t('mainProjectMedia.relations.relationIdRequired'),
    )
  }
  const row = db
    .prepare(
      `SELECT biz_id, relation_kind FROM doc_relationship
       WHERE biz_id = ? AND deleted_at IS NULL`,
    )
    .get(relationBizId) as { biz_id?: string; relation_kind?: string } | undefined
  if (!row || String(row.relation_kind) !== ASSET_REFERENCE_KIND) {
    fail(
      'assetReferenceNotFound',
      mainI18n.t('mainProjectMedia.relations.notFound', { id: relationBizId }),
    )
  }
  deleteDoc(db, { category: 'relationship', bizId: relationBizId })
  return { removed: true, relationBizId }
}
