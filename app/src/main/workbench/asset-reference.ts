/**
 * 道具 → 角色引用（`doc_relationship.relation_kind = 'asset_reference'`）的领域实现。
 *
 * 语义（已与用户确认）：
 *   · 道具的外观依赖角色身份 —— 照片 / 海报 / 奖状 / 屏幕等「画面里出现某人」的道具，
 *     生图时需要把该角色的参考图一起交给模型；
 *   · 方向固定：source = 道具，target = 角色；relation_type 只表示用哪类参考：
 *     face → 优先面部特写（view_kind=closeup）
 *     body → 优先全身 / 三视图（view_kind=turnaround → portrait）
 *   · 与 shot_character / shot_prop 不同：那是「镜头里出场」，这是「道具外观依赖角色」。
 *
 * 三条边界：
 *   · 只读：不建关系、不改角色版本、不写库；
 *   · 缺可用参考图 → 明确抛 `assetReferenceMissing`，绝不静默退化成纯文字生成；
 *   · 参考图用途写 `appearance`（模型能力登记了才写；未登记时按普通参考处理）。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { ReferencePurpose } from '@shared/ipc-contract'
import type { ModelCapability } from '../providers/types.ts'
import type { ReferenceImageInput } from './asset-gen.ts'
// 运行时要取值：与资产详情共用「哪张角色图可用」的唯一实现
import {
  pickCharacterReferenceImage,
  usageOf,
} from '../project/asset-relations.ts'
import { WorkbenchError } from './shots.ts'
import mainI18n from '../i18n.ts'

export type AssetReferenceUsage = 'face' | 'body'

/** 一条道具 → 角色引用的任务快照（写入 `doc_job.request_json.assetReferences`） */
export interface AssetReferenceSnapshot {
  relationBizId: string
  /** 来源：道具 */
  source: { assetType: 'prop'; assetBizId: string }
  /** 目标：角色 */
  target: { assetType: 'character'; assetBizId: string; name: string }
  /** 这条引用用角色的哪类参考：face / body */
  usage: AssetReferenceUsage
  /** 用户写的引用理由（关系表 description） */
  description: string | null
  /** 实际选中的角色图片版本 */
  imageVersionBizId: string
  mediaFileBizId: string
  viewKind: string
  /** 模型登记 appearance 用途时写 appearance；否则 null（普通参考） */
  purpose: ReferencePurpose | null
}

export interface AssetReferenceResolution {
  /** 交给生成端的参考图（已按版本去重） */
  images: ReferenceImageInput[]
  /** 任务快照（source / target / usage 全在这里，历史可追溯） */
  snapshots: AssetReferenceSnapshot[]
}

interface RelationRow {
  biz_id: string
  target_biz_id: string
  relation_type: string | null
  description: string | null
  character_name: string | null
  character_deleted_at: number | null
}

function characterMissingMessage(
  propLabel: string,
  characterBizId: string,
  characterName: string | null,
  usage: AssetReferenceUsage,
): string {
  return mainI18n.t('mainWorkbenchOps.assetReference.characterMissing', {
    prop: propLabel,
    character: characterName ?? characterBizId,
    usage,
  })
}

function imageMissingMessage(
  propLabel: string,
  characterName: string,
  usage: AssetReferenceUsage,
): string {
  const want = usage === 'face'
    ? mainI18n.t('mainWorkbenchOps.assetReference.wantFace')
    : mainI18n.t('mainWorkbenchOps.assetReference.wantBody')
  return mainI18n.t('mainWorkbenchOps.assetReference.imageMissing', {
    prop: propLabel,
    character: characterName,
    usage,
    want,
  })
}

/**
 * 解析一个道具的全部 asset_reference（参考图 + 任务快照）：
 *   · 每条关系的目标角色必须存在；
 *   · 每条关系都要能取到可用参考图，否则明确报错（不静默跳过）；
 *   · 同一角色版本被多条关系选中时，参考图只提交一次（快照仍逐条保留）。
 *
 * `capability` 只用于判断是否登记了 `appearance` 用途；不传则按普通参考处理。
 * 模型能力只认适配器登记（R-017），不按模型名猜。
 */
export function resolveAssetReferences(
  db: DatabaseSync,
  input: {
    propBizId: string
    capability?: Pick<ModelCapability, 'referencePurposes'> | null
  },
): AssetReferenceResolution {
  const propBizId = String(input.propBizId ?? '').trim()
  if (!propBizId) return { images: [], snapshots: [] }

  const prop = db
    .prepare(`SELECT name FROM doc_prop WHERE biz_id = ? AND deleted_at IS NULL`)
    .get(propBizId) as { name?: string | null } | undefined
  const propLabel = String(prop?.name ?? propBizId)

  const relations = db
    .prepare(
      `SELECT r.biz_id, r.target_biz_id, r.relation_type, r.description,
              c.name AS character_name, c.deleted_at AS character_deleted_at
       FROM doc_relationship r
       LEFT JOIN doc_character c ON c.biz_id = r.target_biz_id
       WHERE r.relation_kind = 'asset_reference'
         AND r.source_biz_id = ?
         AND r.deleted_at IS NULL
       ORDER BY r.id`,
    )
    .all(propBizId) as unknown as RelationRow[]

  if (relations.length === 0) return { images: [], snapshots: [] }

  const supportsAppearance = (input.capability?.referencePurposes ?? [])
    .includes('appearance')
  const purpose: ReferencePurpose | null = supportsAppearance ? 'appearance' : null
  const images: ReferenceImageInput[] = []
  const snapshots: AssetReferenceSnapshot[] = []
  const seenVersions = new Set<string>()

  for (const row of relations) {
    const targetBizId = String(row.target_biz_id ?? '')
    const usage = usageOf(row.relation_type)
    if (!usage) {
      throw new WorkbenchError(
        'assetReferenceBadUsage',
        mainI18n.t('mainWorkbenchOps.assetReference.badUsage', {
          prop: propLabel,
          relationBizId: String(row.biz_id),
          relationType: String(row.relation_type ?? ''),
        }),
      )
    }
    if (!row.character_name || row.character_deleted_at !== null) {
      throw new WorkbenchError(
        'assetReferenceMissing',
        characterMissingMessage(propLabel, targetBizId, row.character_name, usage),
      )
    }
    const characterName = String(row.character_name)
    const image = pickCharacterReferenceImage(db, targetBizId, usage)
    if (!image) {
      throw new WorkbenchError(
        'assetReferenceMissing',
        imageMissingMessage(propLabel, characterName, usage),
      )
    }

    snapshots.push({
      relationBizId: String(row.biz_id ?? ''),
      source: { assetType: 'prop', assetBizId: propBizId },
      target: { assetType: 'character', assetBizId: targetBizId, name: characterName },
      usage,
      description: row.description === null || row.description === '' ? null : String(row.description),
      imageVersionBizId: image.versionBizId,
      mediaFileBizId: image.mediaFileBizId,
      viewKind: image.viewKind,
      purpose,
    })
    if (!seenVersions.has(image.versionBizId)) {
      seenVersions.add(image.versionBizId)
      images.push({
        versionBizId: image.versionBizId,
        ...(purpose ? { purpose } : {}),
      })
    }
  }

  return { images, snapshots }
}

/** 只要参考图（生成端直接可用）；快照请用 `resolveAssetReferences`。 */
export function resolveAssetReferenceImages(
  db: DatabaseSync,
  input: {
    propBizId: string
    capability?: Pick<ModelCapability, 'referencePurposes'> | null
  },
): ReferenceImageInput[] {
  return resolveAssetReferences(db, input).images
}

function refKey(ref: ReferenceImageInput): string {
  const version = String(ref.versionBizId ?? '').trim()
  if (version) return `version:${version}`
  const file = String(ref.mediaFileBizId ?? '').trim()
  return file ? `file:${file}` : ''
}

/**
 * 合并显式参考图与自动引用参考图。
 *
 * - 显式列表原样保留（用户重复选同一张时，仍由模型上限校验去明确拒绝 ——
 *   不能在这里悄悄去重，否则「3 张 > 上限 2」会变成合法请求）；
 * - 自动引用只补显式里没有的版本 / 文件；同一版本重复时只补空缺的 purpose，
 *   不覆盖用户显式选择。
 */
export function mergeReferenceImages(
  explicit: ReferenceImageInput[] | undefined,
  auto: ReferenceImageInput[] | undefined,
): ReferenceImageInput[] {
  const out: ReferenceImageInput[] = (explicit ?? []).map((ref) => ({ ...ref }))
  const index = new Map<string, number>()
  out.forEach((ref, at) => {
    const key = refKey(ref)
    if (key && !index.has(key)) index.set(key, at)
  })
  for (const ref of auto ?? []) {
    const key = refKey(ref)
    if (!key) {
      out.push({ ...ref })
      continue
    }
    const at = index.get(key)
    if (at === undefined) {
      index.set(key, out.length)
      out.push({ ...ref })
      continue
    }
    const existing = out[at]!
    if (!existing.purpose && ref.purpose) out[at] = { ...existing, purpose: ref.purpose }
  }
  return out
}
