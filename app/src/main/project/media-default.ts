/**
 * 媒体版本的「当前默认」—— **唯一事实源与唯一写入口**（E-09 / R-032 / R-033）。
 *
 * 口径：同一 `(asset_type, asset_biz_id, media_kind, view_kind)` 下最多一行
 * `doc_media_version.is_default = 1`，由部分唯一索引兜底（迁移 25 / 28 / 30）。
 * 「选默认 / 换默认 / 取消默认」三种动作只允许调本模块的函数：
 * 写库在事务里，并且写 `change_log`（架构守则 3）。
 *
 * 旧项目里的 `anchor_view.chosen_candidate_id` 只是历史镜像，读侧不再依赖它；
 * 新写入只落 `doc_media_version`。
 *
 * 与审核状态的分工：只有 `adopted` 的版本能成为默认（R-027：候选不得设为默认）；
 * 默认只按「同资产 + 同媒体类别 + 同视图」互斥，图片默认与视频默认互不影响（19.4）。
 */

import type { DatabaseSync } from 'node:sqlite'
import { withTransaction } from '../db/change-log.ts'
import mainI18n from '../i18n.ts'

export type DefaultMediaKind = 'image' | 'video'

/** 默认位的唯一键（R-032 的「同一资产同一用途」） */
export interface MediaDefaultKey {
  assetType: string
  assetBizId: string
  mediaKind: DefaultMediaKind
  /** 用途/视图；没有指定时是空串 */
  viewKind: string
}

export interface MediaDefaultRow extends MediaDefaultKey {
  versionBizId: string
  reviewStatus: string
  mediaFileBizId: string
  relPath: string
  sha256: string
}

export class MediaDefaultError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'MediaDefaultError'
    this.code = code
  }
}

interface VersionDbRow {
  id: number
  biz_id: string
  review_status: string
  is_default: number
  deleted_at: number | null
  asset_type: string
  asset_biz_id: string
  media_kind: string
  view_kind: string
  media_file_biz_id: string
  rel_path: string
  sha256: string
}

const SELECT_VERSION = `
  SELECT v.id AS id, v.biz_id AS biz_id, v.review_status AS review_status,
         v.is_default AS is_default, v.deleted_at AS deleted_at,
         v.asset_type AS asset_type, v.asset_biz_id AS asset_biz_id,
         v.media_kind AS media_kind, v.view_kind AS view_kind,
         v.media_file_biz_id AS media_file_biz_id,
         f.rel_path AS rel_path, f.sha256 AS sha256
  FROM doc_media_version v
  JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id`

function readVersion(db: DatabaseSync, versionBizId: string): VersionDbRow {
  const row = db.prepare(`${SELECT_VERSION} WHERE v.biz_id = ?`).get(versionBizId) as
    | VersionDbRow
    | undefined
  if (!row) {
    throw new MediaDefaultError(
      'versionNotFound',
      mainI18n.t('mainProjectMedia.default.versionNotFound', { id: versionBizId }),
    )
  }
  return row
}

function kindOf(raw: string): DefaultMediaKind {
  return raw === 'video' ? 'video' : 'image'
}

/** 迁移前的 `pending` 归到 candidate；其它脏值按 candidate 兜底（与审核模块同一口径） */
function normalizeReviewStatus(raw: string): string {
  return raw === 'pending' ? 'candidate' : raw
}

/** 已删 = `deleted_at` 有值（迁移 44 起唯一删除标记；旧行可能还写着 review_status='deleted'） */
export function isMediaVersionDeleted(row: {
  review_status?: string | null
  deleted_at?: number | null
}): boolean {
  if (row.deleted_at !== null && row.deleted_at !== undefined) return true
  return String(row.review_status ?? '') === 'deleted'
}

function keyOf(row: VersionDbRow, viewKind?: string): MediaDefaultKey {
  return {
    assetType: String(row.asset_type ?? ''),
    assetBizId: String(row.asset_biz_id ?? ''),
    mediaKind: kindOf(String(row.media_kind ?? '')),
    viewKind: viewKind ?? String(row.view_kind ?? ''),
  }
}

function toDefaultRow(row: VersionDbRow): MediaDefaultRow {
  return {
    versionBizId: row.biz_id,
    reviewStatus: normalizeReviewStatus(String(row.review_status ?? '')),
    assetType: String(row.asset_type ?? ''),
    assetBizId: String(row.asset_biz_id ?? ''),
    mediaKind: kindOf(String(row.media_kind ?? '')),
    viewKind: String(row.view_kind ?? ''),
    mediaFileBizId: row.media_file_biz_id,
    relPath: String(row.rel_path ?? ''),
    sha256: String(row.sha256 ?? ''),
  }
}

/** 读某个（资产, 媒体类别, 视图）的当前默认；没有就 null。只读，不改库。 */
export function defaultVersionOf(
  db: DatabaseSync,
  key: MediaDefaultKey,
): MediaDefaultRow | null {
  const row = db
    .prepare(
      `${SELECT_VERSION}
       WHERE v.asset_type = ? AND v.asset_biz_id = ? AND v.media_kind = ? AND v.view_kind = ?
         AND v.is_default = 1 AND v.deleted_at IS NULL
       ORDER BY v.id DESC
       LIMIT 1`,
    )
    .get(key.assetType, key.assetBizId, key.mediaKind, key.viewKind) as VersionDbRow | undefined
  return row ? toDefaultRow(row) : null
}

export interface SetMediaDefaultResult {
  versionBizId: string
  /** false = 本来就是这一版的默认（幂等空操作，没写库、没写日志） */
  changed: boolean
  /** 被换下来的旧默认；没有为 null */
  previousVersionBizId: string | null
  key: MediaDefaultKey
}

/**
 * 设为默认（选默认 / 换默认的唯一入口）。
 *
 * - 只有 `adopted` 能当默认（R-027）；已删版本直接拒绝；
 * - 旧默认按同一键清掉（唯一索引兜底，这里先清避免撞索引）；
 * - `opts.viewKind` 给了且与库里的不同 → 同一次事务里把这个版本挪到该视图（R-032 用途维度）。
 *
 * 抛 `MediaDefaultError`：versionNotFound / versionDeleted / notAdopted / badKey。
 */
export function setMediaDefault(
  db: DatabaseSync,
  versionBizId: string,
  opts: { viewKind?: string; note?: string } = {},
): SetMediaDefaultResult {
  const id = String(versionBizId ?? '').trim()
  if (!id) {
    throw new MediaDefaultError(
      'badKey',
      mainI18n.t('mainProjectMedia.default.versionIdRequired'),
    )
  }

  const row = readVersion(db, id)
  if (isMediaVersionDeleted(row)) {
    throw new MediaDefaultError(
      'versionDeleted',
      mainI18n.t('mainProjectMedia.default.versionDeleted', { id }),
    )
  }
  const reviewStatus = normalizeReviewStatus(String(row.review_status ?? ''))
  if (reviewStatus !== 'adopted') {
    throw new MediaDefaultError(
      'notAdopted',
      mainI18n.t('mainProjectMedia.default.notAdopted', { status: reviewStatus }),
    )
  }

  const key = keyOf(row, opts.viewKind === undefined ? undefined : String(opts.viewKind ?? ''))
  const alreadyHere =
    Number(row.is_default) === 1 && String(row.view_kind ?? '') === key.viewKind

  const previous = db
    .prepare(
      `SELECT biz_id FROM doc_media_version
       WHERE asset_type = ? AND asset_biz_id = ? AND media_kind = ? AND view_kind = ?
         AND is_default = 1 AND biz_id <> ? AND deleted_at IS NULL
       ORDER BY id DESC LIMIT 1`,
    )
    .get(key.assetType, key.assetBizId, key.mediaKind, key.viewKind, id) as
    | { biz_id: string }
    | undefined

  if (alreadyHere) {
    return {
      versionBizId: id,
      changed: false,
      previousVersionBizId: previous ? previous.biz_id : null,
      key,
    }
  }

  const note = opts.note ?? (key.mediaKind === 'video'
    ? mainI18n.t('mainProjectMedia.default.defaultVideoNote')
    : mainI18n.t('mainProjectMedia.default.defaultImageNote'))
  withTransaction(db, { actor: 'user', note }, (tx) => {
    // 先清同一键的旧默认（部分唯一索引 WHERE is_default=1 不允许两行）
    db.prepare(
      `UPDATE doc_media_version SET is_default = 0
       WHERE asset_type = ? AND asset_biz_id = ? AND media_kind = ? AND view_kind = ?
         AND is_default = 1 AND biz_id <> ?`,
    ).run(key.assetType, key.assetBizId, key.mediaKind, key.viewKind, id)
    if (String(row.view_kind ?? '') !== key.viewKind) {
      db.prepare(`UPDATE doc_media_version SET view_kind = ?, is_default = 1 WHERE biz_id = ?`)
        .run(key.viewKind, id)
    } else {
      db.prepare(`UPDATE doc_media_version SET is_default = 1 WHERE biz_id = ?`).run(id)
    }
    tx.record({
      op: 'media-set-default',
      entity: 'doc_media_version',
      entityId: Number(row.id),
      before: {
        asset_type: key.assetType,
        asset_biz_id: key.assetBizId,
        media_kind: key.mediaKind,
        view_kind: key.viewKind,
        previous_biz_id: previous ? previous.biz_id : null,
      },
      after: { biz_id: id, media_kind: key.mediaKind, view_kind: key.viewKind, is_default: true },
    })
  })

  return {
    versionBizId: id,
    changed: true,
    previousVersionBizId: previous ? previous.biz_id : null,
    key,
  }
}

export interface ClearMediaDefaultResult {
  versionBizId: string
  changed: boolean
  previousVersionBizId: string | null
  key: MediaDefaultKey
}

/**
 * 取消默认（唯一入口）：只清默认位，不动审核状态、不动文件。
 * 目标本来就不是默认 → 幂等空操作（`changed: false`，不写库不写日志）。
 */
export function clearMediaDefault(
  db: DatabaseSync,
  versionBizId: string,
  opts: { note?: string } = {},
): ClearMediaDefaultResult {
  const id = String(versionBizId ?? '').trim()
  if (!id) {
    throw new MediaDefaultError(
      'badKey',
      mainI18n.t('mainProjectMedia.default.versionIdRequired'),
    )
  }

  const row = readVersion(db, id)
  const key = keyOf(row)
  if (Number(row.is_default) !== 1) {
    return { versionBizId: id, changed: false, previousVersionBizId: null, key }
  }

  withTransaction(db, {
    actor: 'user',
    note: opts.note ?? mainI18n.t('mainProjectMedia.default.clearNote'),
  }, (tx) => {
    db.prepare(`UPDATE doc_media_version SET is_default = 0 WHERE biz_id = ?`).run(id)
    tx.record({
      op: 'media-clear-default',
      entity: 'doc_media_version',
      entityId: Number(row.id),
      before: { biz_id: id, is_default: true, view_kind: key.viewKind },
      after: { biz_id: id, is_default: false, view_kind: key.viewKind },
    })
  })
  return { versionBizId: id, changed: true, previousVersionBizId: id, key }
}
