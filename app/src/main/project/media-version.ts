/**
 * 媒体版本的唯一入口 —— R-046「版本号唯一发号器」。
 *
 * 三件事只在这里做，别处不许重复实现：
 *   ① `MV_000001` 可读 ID：`allocateReadableId(db, 'MV')`（统一发号器，E-32）
 *   ② 版本号：`allocVersion('media_version', '<assetType>:<assetBizId>:<mediaKind>')`
 *      —— 按 (资产类型, 资产 ID, 媒体类别) 独立递增，持久化在 `doc_media_version.version_no`
 *   ③ 建行：INSERT 时一定写 version_no（既有库由迁移 42 回填）
 *
 * 三条创建路径都走这里：资产图片导入（media-assets）、生成结果保存（media-result）、
 * 外部视频导入（video-import）。身份仍是 `content_hash`，`rel_path` 只是别名。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { AssetReviewStatus, AssetType } from '@shared/ipc-contract'
import { allocVersion, mediaVersionSeqKey } from '../domain/numbering.ts'
import { allocateReadableId } from '../domain/readable-id.ts'
import { recordMediaUsage } from './media-usage.ts'

export class MediaVersionError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'MediaVersionError'
    this.code = code
  }
}

/**
 * 全库唯一的媒体版本可读 ID（`MV_000001`）。
 *
 * E-32：不再扫表 MAX+1 —— 统一走 `domain/readable-id.ts` 的持久化序列。
 * 可读 ID 与业务版本号仍是两条线（版本号走 `allocVersion`）。
 */

export interface CreateMediaVersionInput {
  /** `doc_media_file.biz_id`（文件身份已由调用方按 sha256 登记） */
  mediaFileBizId: string
  assetType: AssetType
  assetBizId: string
  mediaKind: 'image' | 'video'
  /** 用途/视图（R-032）；不传为空串 */
  viewKind?: string
  /** 新版本初态：图片 candidate / 视频 pending_review（R-029） */
  reviewStatus: AssetReviewStatus
  /** 顺手记一条使用关系（target_type = job / result / shot / asset） */
  usage?: { targetType: string; targetBizId: string }
}

export interface CreatedMediaVersion {
  versionBizId: string
  versionNo: number
}

/**
 * 建一条媒体版本。调用方负责自己的事务与 change_log；
 * 版本号只从这里发，删版本也不回收（`subject_seq` 只增不减）。
 */
export function createMediaVersion(
  db: DatabaseSync,
  input: CreateMediaVersionInput,
): CreatedMediaVersion {
  const versionBizId = allocateReadableId(db, 'MV')
  const versionNo = allocVersion(
    db,
    'media_version',
    mediaVersionSeqKey(input.assetType, input.assetBizId, input.mediaKind),
  ).value

  db.prepare(
    `INSERT INTO doc_media_version(
       biz_id, media_file_biz_id, asset_type, asset_biz_id, media_kind,
       view_kind, review_status, is_default, version_no, created_at
     ) VALUES(?,?,?,?,?,?,?,0,?,?)`,
  ).run(
    versionBizId,
    input.mediaFileBizId,
    input.assetType,
    input.assetBizId,
    input.mediaKind,
    String(input.viewKind ?? '').trim(),
    input.reviewStatus,
    versionNo,
    Date.now(),
  )

  if (input.usage) {
    recordMediaUsage(db, {
      mediaVersionBizId: versionBizId,
      targetType: input.usage.targetType,
      targetBizId: input.usage.targetBizId,
    })
  }

  return { versionBizId, versionNo }
}
