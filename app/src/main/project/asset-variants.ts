/**
 * 资产变体关系（doc_relationship.relation_kind='asset_variant'）的只读领域实现。
 *
 * 约定（规范包 v2.1.0 R-53）：
 *   · source = 变体，target = 直接本体，relation_type 固定 variant；
 *   · 两端同为 Character / Scene / Prop，且同类型；
 *   · 只在定义该变体的资产补充包内写；每个变体至多一个直接本体；
 *   · 允许链（变体 → 直接本体 → …），但禁环，链上对象最多 3 个（最多 2 条边）。
 *
 * 本模块只读。变体关系的写入由导入流程负责；编辑入口、变体锚点自动带本体参考图在第二期。
 */
import type { DatabaseSync } from 'node:sqlite'
import type {
  AssetDetail,
  AssetVariantAssetType,
  AssetVariantChainView,
  AssetVariantEndView,
  AssetVariantView,
} from '../../shared/ipc-contract.ts'

export const ASSET_VARIANT_KIND = 'asset_variant'
export const ASSET_VARIANT_RELATION_TYPE = 'variant'
/** 链上对象总数上限：本体 + 最多 2 个变体 */
export const ASSET_VARIANT_MAX_OBJECTS = 3
/** 链上关系边上限：对象数 - 1 */
export const ASSET_VARIANT_MAX_EDGES = ASSET_VARIANT_MAX_OBJECTS - 1

export interface AssetVariantRelation {
  relationBizId: string
  sourceBizId: string
  targetBizId: string
  relationType: string
  description: string
}

export interface AssetVariantChain {
  /** 从传入对象开始：变体 → 直接本体 → … */
  chain: string[]
  /** 关系中存在环（异常数据，正常导入不会产生） */
  cycle: boolean
  /** 还有更上一级，但超过链上对象上限，未继续展开 */
  truncated: boolean
}

interface VariantRow {
  biz_id: string
  source_biz_id: string
  target_biz_id: string
  relation_type: string | null
  description: string | null
}

function toRelation(row: VariantRow): AssetVariantRelation {
  return {
    relationBizId: String(row.biz_id),
    sourceBizId: String(row.source_biz_id),
    targetBizId: String(row.target_biz_id),
    relationType: String(row.relation_type ?? ''),
    description: String(row.description ?? ''),
  }
}

/** 取一个变体的直接本体关系；异常多行时取最早一条（校验层应已报重复）。 */
export function getAssetVariantBase(db: DatabaseSync, variantBizId: string): AssetVariantRelation | null {
  const row = db
    .prepare(
      `SELECT biz_id, source_biz_id, target_biz_id, relation_type, description
         FROM doc_relationship
        WHERE relation_kind = ? AND source_biz_id = ? AND deleted_at IS NULL
        ORDER BY id LIMIT 1`,
    )
    .get(ASSET_VARIANT_KIND, variantBizId) as VariantRow | undefined
  return row ? toRelation(row) : null
}

/** 某个本体直接派生出的全部变体关系。 */
export function listAssetVariantsOfBase(db: DatabaseSync, baseBizId: string): AssetVariantRelation[] {
  const rows = db
    .prepare(
      `SELECT biz_id, source_biz_id, target_biz_id, relation_type, description
         FROM doc_relationship
        WHERE relation_kind = ? AND target_biz_id = ? AND deleted_at IS NULL
        ORDER BY id`,
    )
    .all(ASSET_VARIANT_KIND, baseBizId) as unknown as VariantRow[]
  return rows.map(toRelation)
}

/** 沿 target（直接本体）向上解析链；用于查询本体、后续生成顺序与 UI 展示。 */
export function resolveAssetVariantChain(db: DatabaseSync, bizId: string): AssetVariantChain {
  const chain = [bizId]
  const seen = new Set<string>(chain)
  let cur = bizId
  let cycle = false
  let truncated = false
  for (;;) {
    const base = getAssetVariantBase(db, cur)
    if (!base) break
    const next = base.targetBizId
    if (seen.has(next)) {
      cycle = true
      break
    }
    if (chain.length >= ASSET_VARIANT_MAX_OBJECTS) {
      truncated = true
      break
    }
    chain.push(next)
    seen.add(next)
    cur = next
  }
  return { chain, cycle, truncated }
}

const VARIANT_ASSET_TABLES: { assetType: AssetVariantAssetType; table: string }[] = [
  { assetType: 'character', table: 'doc_character' },
  { assetType: 'scene', table: 'doc_scene' },
  { assetType: 'prop', table: 'doc_prop' },
]

/** 关系端点的只读名称 / 类型：按业务 ID 在三种资产表里查找；查不到回退为 ID + null。 */
function readVariantEnd(db: DatabaseSync, bizId: string): AssetVariantEndView {
  for (const t of VARIANT_ASSET_TABLES) {
    const row = db
      .prepare(`SELECT name FROM ${t.table} WHERE biz_id = ? AND deleted_at IS NULL`)
      .get(bizId) as { name?: string | null } | undefined
    if (row) {
      const name = String(row.name ?? '').trim() || bizId
      return { bizId, name, assetType: t.assetType }
    }
  }
  return { bizId, name: bizId, assetType: null }
}

function toVariantView(db: DatabaseSync, rel: AssetVariantRelation): AssetVariantView {
  return {
    relationBizId: rel.relationBizId,
    source: readVariantEnd(db, rel.sourceBizId),
    target: readVariantEnd(db, rel.targetBizId),
    relationType: rel.relationType,
    description: rel.description.trim() ? rel.description : null,
  }
}

/**
 * 资产详情用的只读变体汇总：直接本体关系（变体来源）/ 直接变体 / 以本资产为起点的上级链。
 * 只读、不写库；名称 / 类型仅用于界面展示。
 */
export function readAssetVariantSummary(
  db: DatabaseSync,
  assetBizId: string,
): Pick<AssetDetail, 'variantFrom' | 'variants' | 'variantChain'> {
  const base = getAssetVariantBase(db, assetBizId)
  const variantFrom = base ? toVariantView(db, base) : null
  const variants = listAssetVariantsOfBase(db, assetBizId).map((rel) => toVariantView(db, rel))
  const resolved = resolveAssetVariantChain(db, assetBizId)
  const variantChain: AssetVariantChainView = {
    chain: resolved.chain.map((id) => readVariantEnd(db, id)),
    cycle: resolved.cycle,
    truncated: resolved.truncated,
  }
  return { variantFrom, variants, variantChain }
}
