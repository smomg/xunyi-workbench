/**
 * 迁移 57：把「能从任务快照唯一还原」的媒体版本用途/视图回填到 `view_kind`（R-032）。
 *
 * 背景：保存生成结果时视图没传下去（`media.saveResult` 不传 viewKind / 资产页待保存
 * 结果没有带视图），于是 `doc_media_version.view_kind` 在存量库里几乎全是空串；
 * 资产页中栏的「三视图 / 面部特写」筛选因此切不过去，标签也只能显示成默认视图。
 *
 * 回填口径（**不猜**）：
 *   · 只看 `view_kind = ''` 且带 `media_file_biz_id` 的版本；
 *   · 通过 `doc_job_result.media_file_biz_id` 找到引用同一文件的任务结果，
 *     读任务快照 `request_json.viewKind`；
 *   · 快照里的视图必须在该资产类型的注册表里（`@shared/view-kind`），
 *     且快照 `assetType` 与版本所属资产类型一致（角色 / 场景 / 道具的视图表不同）；
 *   · 能还原出的合法视图**恰好一个** → 写入；0 个（无映射）或多个（歧义）→ 保持空串。
 *
 * 镜头图片没有「用途/视图」维度，跳过。已逻辑删除的版本也照常回填（数据保留，不删行）。
 * 每回填一行写一条 `change_log`（op=media-version-view-kind-backfill），可追溯、可回滚。
 *
 * 用 TS 实现而不是纯 SQL：旧库的 SQLite 不一定编进 JSON1（见 `asset-pending.ts` 同一顾虑），
 * 而迁移失败会挡住整个工程升级，所以在 JS 里解析快照。
 */

import type { DatabaseSync } from 'node:sqlite'
import { isRegisteredViewKind } from '../../../shared/view-kind.ts'

/** 有视图维度的资产类型（与 `@shared/view-kind` 的注册表一致） */
const VIEW_ASSET_TYPES = ['character', 'scene', 'prop'] as const
type ViewAssetType = (typeof VIEW_ASSET_TYPES)[number]

function isViewAssetType(raw: string): raw is ViewAssetType {
  return (VIEW_ASSET_TYPES as readonly string[]).includes(raw)
}

interface VersionRow {
  id: number
  biz_id: string
  asset_type: string
  asset_biz_id: string
  media_file_biz_id: string
}

interface ResultSnapshotRow {
  request_json: string | null
}

interface Snapshot {
  assetType: string
  viewKind: string
}

/** 解析任务请求快照；不是对象 / JSON 坏了都返回 null（不猜） */
function parseSnapshot(requestJson: string | null): Snapshot | null {
  try {
    const parsed = JSON.parse(String(requestJson ?? '')) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    const obj = parsed as Record<string, unknown>
    return {
      assetType: String(obj.assetType ?? '').trim(),
      viewKind: String(obj.viewKind ?? '').trim(),
    }
  } catch {
    return null
  }
}

/** 从引用同一媒体文件的任务结果里，还原出唯一合法的目标视图；还原不出 / 有歧义 → null */
function uniqueViewKindOf(
  db: DatabaseSync,
  version: VersionRow,
  assetType: ViewAssetType,
): string | null {
  const rows = db
    .prepare(
      `SELECT j.request_json AS request_json
         FROM doc_job_result r
         JOIN doc_job j ON j.id = r.job_id
        WHERE r.media_file_biz_id = ?`,
    )
    .all(String(version.media_file_biz_id)) as unknown as ResultSnapshotRow[]

  const kinds = new Set<string>()
  for (const row of rows) {
    const snap = parseSnapshot(row.request_json)
    if (!snap || !snap.viewKind) continue
    // 快照记了资产类型就必须与版本一致（角色 / 场景 / 道具的视图注册表不同）；
    // 没记资产类型的快照仍按版本所属类型的注册表校验，不接受注册表外的值。
    if (snap.assetType && snap.assetType !== assetType) continue
    if (!isRegisteredViewKind(snap.viewKind, assetType)) continue
    kinds.add(snap.viewKind)
  }
  if (kinds.size !== 1) return null
  return [...kinds][0] ?? null
}

/** 迁移 57 的数据动作。必须在迁移框架的单个事务里执行。 */
export function runViewKindBackfill(db: DatabaseSync): void {
  const versions = db
    .prepare(
      `SELECT id, biz_id, asset_type, asset_biz_id, media_file_biz_id
         FROM doc_media_version
        WHERE view_kind = ''
          AND media_file_biz_id IS NOT NULL
          AND media_file_biz_id <> ''
        ORDER BY id`,
    )
    .all() as unknown as VersionRow[]

  const update = db.prepare(
    `UPDATE doc_media_version SET view_kind = ? WHERE id = ? AND view_kind = ''`,
  )
  const log = db.prepare(
    `INSERT INTO change_log(at, actor, op, entity, entity_id, before_json, after_json, note)
     VALUES(?, 'system', 'media-version-view-kind-backfill', 'doc_media_version', ?, ?, ?, ?)`,
  )

  for (const version of versions) {
    const assetType = String(version.asset_type ?? '')
    // 镜头图片没有视图维度；未知资产类型也不猜
    if (!isViewAssetType(assetType)) continue
    const viewKind = uniqueViewKindOf(db, version, assetType)
    if (!viewKind) continue

    const changed = update.run(viewKind, version.id)
    if (Number(changed.changes ?? 0) === 0) continue

    log.run(
      Date.now(),
      version.id,
      JSON.stringify({ biz_id: version.biz_id, view_kind: '' }),
      JSON.stringify({ biz_id: version.biz_id, view_kind: viewKind }),
      `按任务快照回填用途/视图：${version.biz_id} → ${viewKind}（来自任务结果的文件身份映射）`,
    )
  }
}
