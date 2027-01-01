/**
 * 媒体使用关系 —— `doc_media_usage` 的唯一写入口。
 *
 * 记录「这一版图/视频被谁用了」：
 *   资产/镜头采用 → target_type='asset'（角色/场景/道具）或 'shot'（镜头），
 *                   target_biz_id = 对应资产 / 镜头的 biz_id；
 *   视频生成     → target_type='job'，target_biz_id = 任务号，记输入图片版本。
 *
 * 表在迁移 22 里已经建好（`target_biz_id` 是通用列，没有 job 专用列），
 * 所以**不改表**；迁移 28 只补 (target_type, target_biz_id) 索引。
 */

import type { DatabaseSync } from 'node:sqlite'
import { withTransaction } from '../db/change-log.ts'
import mainI18n from '../i18n.ts'

export interface MediaUsageInput {
  /** 被引用的媒体版本（doc_media_version.biz_id） */
  mediaVersionBizId: string
  /** 谁在用：'asset' | 'shot'（采用）或 'job'（生成输入快照） */
  targetType: string
  targetBizId: string
}

/**
 * 记一条使用关系。`UNIQUE(media_version, target_type, target_biz_id)` 保证幂等：
 * 重取结果 / 重复恢复不会写出第二行。
 *
 * 返回是否真的新增了一行。
 */
export function recordMediaUsage(db: DatabaseSync, input: MediaUsageInput): boolean {
  const mediaVersionBizId = String(input.mediaVersionBizId ?? '').trim()
  const targetType = String(input.targetType ?? '').trim()
  const targetBizId = String(input.targetBizId ?? '').trim()
  if (!mediaVersionBizId || !targetType || !targetBizId) return false

  return withTransaction(db, {
    actor: 'system',
    note: mainI18n.t('mainProjectMedia.usage.note'),
  }, (tx) => {
    const info = db
      .prepare(
        `INSERT OR IGNORE INTO doc_media_usage(
           media_version_biz_id, target_type, target_biz_id, created_at
         ) VALUES(?,?,?,?)`,
      )
      .run(mediaVersionBizId, targetType, targetBizId, Date.now())
    if (Number(info.changes) === 0) return false

    tx.record({
      op: 'media-usage',
      entity: 'doc_media_usage',
      entityId: Number(info.lastInsertRowid),
      before: null,
      after: {
        media_version_biz_id: mediaVersionBizId,
        target_type: targetType,
        target_biz_id: targetBizId,
      },
    })
    return true
  })
}

/**
 * 反查：视频版本 → 生成它时用的输入图片版本。
 *
 * R-046 身份收口：全程不 JOIN `rel_path`，只走使用关系：
 *   视频版本 ← usage(target_type='result', target_biz_id = 结果 biz_id)
 *            → `doc_job_result` → `doc_job`
 *            → usage(target_type='job', target_biz_id = 任务 biz_id) → 输入图片版本
 *
 * 返回的键是**视频版本 ID**（`doc_media_version.biz_id`），不是落盘路径；
 * 分镜工作台与素材交付共用（project/export.ts 不横向 import workbench/shots.ts）。
 */
export function inputVersionByVideoVersion(db: DatabaseSync): Map<string, string> {
  const rows = db
    .prepare(
      `SELECT u_result.media_version_biz_id AS video_version,
              u_job.media_version_biz_id AS input_version
       FROM doc_media_usage u_result
       JOIN doc_job_result r ON r.biz_id = u_result.target_biz_id
       JOIN doc_job j ON j.id = r.job_id
       JOIN doc_media_usage u_job
         ON u_job.target_type = 'job' AND u_job.target_biz_id = j.biz_id
       WHERE u_result.target_type = 'result'
       ORDER BY u_result.id`,
    )
    .all() as { video_version?: string; input_version?: string }[]
  const out = new Map<string, string>()
  for (const r of rows) {
    const version = String(r.video_version ?? '')
    const input = String(r.input_version ?? '')
    if (!version || !input || out.has(version)) continue
    out.set(version, input)
  }
  return out
}
