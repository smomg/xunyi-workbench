/**
 * 媒体版本审核状态的**唯一写入入口**（R-029 / R-035 / UI-06 / UI-08 / UI-09）。
 *
 * 允许的转移表：
 *   图片：candidate → adopted；candidate → deleted；adopted → deleted
 *         adopted → candidate 仅**镜头图片**撤销采用（UI-08）
 *   视频：pending_review → adopted；pending_review → rejected；adopted → rejected
 *         * → deleted
 *
 * 表外路径一律拒绝（抛 MediaReviewError），绝不做「就近」写入。
 * `doc_media_version.review_status` 的 DB CHECK 不变（迁移 28）；这里只负责领域校验。
 *
 * 采用前的文件可读性校验、采用后的 doc_media_usage、撤销/删除后的引用清理
 * 仍由调用方负责 —— 本模块只改审核状态本身（并把非 adopted 的默认位清零）。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { MediaVersionReviewStatus } from '@shared/ipc-contract'
import { withTransaction } from '../db/change-log.ts'
import { isMediaVersionDeleted } from './media-default.ts'
import mainI18n from '../i18n.ts'

export type MediaReviewAction = 'adopt' | 'reject' | 'delete' | 'unadopt'

export type MediaReviewKind = 'image' | 'video'

export class MediaReviewError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'MediaReviewError'
    this.code = code
  }
}

export interface MediaReviewTransitionResult {
  versionBizId: string
  action: MediaReviewAction
  from: MediaVersionReviewStatus
  to: MediaVersionReviewStatus
  /** false = 幂等空操作（没有写库、没有写日志） */
  changed: boolean
  mediaKind: MediaReviewKind
  assetType: string
  isDefault: boolean
}

interface VersionRow {
  id: number
  biz_id: string
  asset_type: string
  media_kind: string
  review_status: string
  is_default: number
  deleted_at: number | null
}

interface ReviewRule {
  from: readonly MediaVersionReviewStatus[]
  to: MediaVersionReviewStatus
}

/**
 * 转移表 —— 与任务书逐行对应，不在这里加「便利路径」。
 * 图片没有 reject（删除即 rejected 的业务等价），视频没有 candidate（用 pending_review）。
 */
const REVIEW_TABLE: Record<MediaReviewKind, Partial<Record<MediaReviewAction, ReviewRule>>> = {
  image: {
    adopt: { from: ['candidate'], to: 'adopted' },
    delete: { from: ['candidate', 'adopted'], to: 'deleted' },
    // 仅镜头图片；asset_type 在 transitionReview 里单独校验
    unadopt: { from: ['adopted'], to: 'candidate' },
  },
  video: {
    adopt: { from: ['pending_review'], to: 'adopted' },
    reject: { from: ['pending_review', 'adopted'], to: 'rejected' },
    delete: { from: ['pending_review', 'adopted', 'rejected'], to: 'deleted' },
  },
}

const ACTION_OP: Record<MediaReviewAction, string> = {
  adopt: 'media-adopt',
  reject: 'media-reject',
  delete: 'media-delete',
  unadopt: 'workbench-unadopt-image',
}

const ACTION_NOTE_KEY: Record<MediaReviewAction, string> = {
  adopt: 'mainProjectMedia.review.noteAdopt',
  reject: 'mainProjectMedia.review.noteReject',
  delete: 'mainProjectMedia.review.noteDelete',
  unadopt: 'mainProjectMedia.review.noteUnadopt',
}

function actionNoteOf(action: MediaReviewAction): string {
  return mainI18n.t(ACTION_NOTE_KEY[action] as never) as string
}

function normalizeReviewStatus(raw: string): MediaVersionReviewStatus {
  // 与 media-assets.reviewStatusOf 一致：迁移前的 pending 归到 candidate，其它脏值按 candidate 兜底
  if (raw === 'pending') return 'candidate'
  if (raw === 'candidate' || raw === 'pending_review' || raw === 'adopted' || raw === 'rejected' || raw === 'deleted') {
    return raw
  }
  return 'candidate'
}

function kindOf(raw: string): MediaReviewKind {
  return raw === 'video' ? 'video' : 'image'
}

function readVersion(db: DatabaseSync, versionBizId: string): VersionRow {
  const row = db
    .prepare(
      `SELECT id, biz_id, asset_type, media_kind, review_status, is_default, deleted_at
       FROM doc_media_version WHERE biz_id = ?`,
    )
    .get(versionBizId) as VersionRow | undefined
  if (!row) {
    throw new MediaReviewError(
      'versionNotFound',
      mainI18n.t('mainProjectMedia.review.versionNotFound', { id: versionBizId }),
    )
  }
  return row
}

/**
 * 已删除 = `deleted_at` 有值（迁移 44 起**唯一**删除标记；E-17 / 新基线 05 §D2）。
 *
 * `review_status` 保持删除前的值（`deleted_prev_status` 另存一份前值供恢复用）；
 * 历史行可能还写着 `review_status='deleted'`（迁移 44 之前的口径），
 * 两者不一致时一律以 `deleted_at` 为准。
 */
function isDeleted(row: VersionRow): boolean {
  return isMediaVersionDeleted(row)
}

/**
 * 唯一入口：`transitionReview(db, version, action)`。
 *
 * - `version` 是 `doc_media_version.biz_id`
 * - 表外路径抛 `MediaReviewError`（versionDeleted / badReviewStatus / badAction / notShotImage）
 * - 目标状态已达成时是幂等空操作（`changed: false`）
 * - 目标不是 adopted 时顺带把 `is_default` 清零（删除/未采用/撤销都不再是默认）
 *
 * 不负责：采用前的文件校验、使用关系、镜头「当前使用图片」指针 —— 调用方在同一事务里做。
 */
export function transitionReview(
  db: DatabaseSync,
  version: string,
  action: MediaReviewAction,
  opts: { op?: string; note?: string } = {},
): MediaReviewTransitionResult {
  const versionBizId = String(version ?? '').trim()
  if (!versionBizId) {
    throw new MediaReviewError(
      'badVersion',
      mainI18n.t('mainProjectMedia.review.versionIdRequired'),
    )
  }

  const row = readVersion(db, versionBizId)
  const mediaKind = kindOf(row.media_kind)
  const assetType = String(row.asset_type ?? '')
  const stored = normalizeReviewStatus(String(row.review_status ?? ''))
  // 删除标记以 deleted_at 为准（迁移 44）：有值就是已删除，不管 review_status 里写了什么
  const current: MediaVersionReviewStatus = isDeleted(row) ? 'deleted' : stored
  // 删除前状态：正常情况就是当前状态；历史行（review_status 已是 deleted 但没有 deleted_at）按种类取默认
  const prevStatus: MediaVersionReviewStatus = stored === 'deleted'
    ? (mediaKind === 'video' ? 'pending_review' : 'candidate')
    : stored
  const rule = REVIEW_TABLE[mediaKind][action]

  if (!rule) {
    throw new MediaReviewError(
      'badAction',
      mainI18n.t('mainProjectMedia.review.badAction', {
        kind: mediaKind === 'video'
          ? mainI18n.t('mainProjectMedia.review.kindVideo')
          : mainI18n.t('mainProjectMedia.review.kindImage'),
        action,
      }),
    )
  }

  if (action === 'unadopt' && (mediaKind !== 'image' || assetType !== 'shot')) {
    throw new MediaReviewError(
      'notShotImage',
      mainI18n.t('mainProjectMedia.review.notShotImage'),
    )
  }

  // 幂等：已经是要到的状态。只补一次「非 adopted 不应占默认位」的清理。
  if (current === rule.to) {
    const wasDefault = Number(row.is_default) === 1
    if (rule.to !== 'adopted' && wasDefault) {
      withTransaction(db, { actor: 'user', note: opts.note ?? actionNoteOf(action) }, (tx) => {
        db.prepare(`UPDATE doc_media_version SET is_default = 0 WHERE biz_id = ?`).run(versionBizId)
        tx.record({
          op: opts.op ?? ACTION_OP[action],
          entity: 'doc_media_version',
          entityId: Number(row.id),
          before: { review_status: row.review_status, is_default: true },
          after: { review_status: rule.to, is_default: false },
        })
      })
      return {
        versionBizId,
        action,
        from: current,
        to: current,
        changed: true,
        mediaKind,
        assetType,
        isDefault: false,
      }
    }
    return {
      versionBizId,
      action,
      from: current,
      to: current,
      changed: false,
      mediaKind,
      assetType,
      isDefault: wasDefault,
    }
  }

  if (current === 'deleted') {
    throw new MediaReviewError(
      'versionDeleted',
      mainI18n.t('mainProjectMedia.review.versionDeleted', {
        id: versionBizId,
        target: rule.to,
      }),
    )
  }
  if (!rule.from.includes(current)) {
    throw new MediaReviewError(
      'badReviewStatus',
      mainI18n.t('mainProjectMedia.review.badReviewStatus', {
        kind: mediaKind === 'video'
          ? mainI18n.t('mainProjectMedia.review.kindVideo')
          : mainI18n.t('mainProjectMedia.review.kindImage'),
        current,
        action,
        target: rule.to,
      }),
    )
  }

  const wasDefault = Number(row.is_default) === 1
  const target = rule.to
  const clearDefault = target !== 'adopted'
  const op = opts.op ?? ACTION_OP[action]
  const note = opts.note ?? actionNoteOf(action)
  const now = Date.now()

  withTransaction(db, { actor: 'user', note }, (tx) => {
    if (target === 'deleted') {
      // E-17 / 05 §D2：删除只写 deleted_at（唯一标记）+ 删除前状态；
      // review_status 保持删除前的值不动（不再写 'deleted' 覆盖它）。
      db.prepare(
        `UPDATE doc_media_version
            SET is_default = 0, deleted_at = ?, deleted_prev_status = ?
          WHERE biz_id = ?`,
      ).run(now, prevStatus, versionBizId)
    } else if (clearDefault) {
      db.prepare(`UPDATE doc_media_version SET review_status = ?, is_default = 0 WHERE biz_id = ?`)
        .run(target, versionBizId)
    } else {
      db.prepare(`UPDATE doc_media_version SET review_status = ? WHERE biz_id = ?`)
        .run(target, versionBizId)
    }
    tx.record({
      op,
      entity: 'doc_media_version',
      entityId: Number(row.id),
      before: { review_status: row.review_status, is_default: wasDefault },
      after: target === 'deleted'
        ? {
            // 落库事实：review_status 不变（保持删除前值），删除标记只有 deleted_at
            review_status: prevStatus,
            is_default: false,
            deleted_at: now,
            deleted_prev_status: prevStatus,
          }
        : { review_status: target, is_default: clearDefault ? false : wasDefault },
    })
  })

  return {
    versionBizId,
    action,
    from: current,
    to: target,
    changed: true,
    mediaKind,
    assetType,
    isDefault: clearDefault ? false : wasDefault,
  }
}
