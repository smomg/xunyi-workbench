/**
 * 迁移 28：数据模型分层（0.2）—— 图片结果与视频结果各用一套审核状态。
 *
 * 三件事：
 *   ① doc_media_version 重建：review_status 允许
 *        candidate | adopted | deleted          （图片：R-029 图片行）
 *        pending_review | rejected              （视频：R-029 视频行）
 *      `view_kind` 已在 27 建好（'' = 未指定；角色定妆照 / 三视图 / 面部特写，
 *      场景空镜 / 机位1..9，道具单品 / 细节），本次只保留、不回填。
 *      来源（imported | generated）**不落新列**：它本来就是
 *      `doc_media_file.source_type`，按 media_file_biz_id JOIN 派生即可，
 *      避免同一个事实存两份。
 *   ② doc_media_usage 补 (target_type, target_biz_id) 索引。表在 22 已建好，
 *      不新增列、不新增 doc_media_ref 表 —— 「用在哪」继续由 usage 表达。
 *   ③ 回填：视频版本 candidate → pending_review；deleted 保持 deleted。
 *      图片结果不变（candidate / adopted / deleted）。
 *
 * SQLite 改 CHECK 只能重建表；搬数据用显式列清单，一行不丢。
 * 旧索引随旧表消失，所以换表后必须把资产索引、文件索引、默认唯一索引全部重建。
 * doc_media_version 没有被任何表外键引用，因此不需要 disableForeignKeys。
 */
export const SQL_028_MEDIA_LAYERS = `
-- ------------------------------------------------------------
-- 1. 重建 doc_media_version：审核状态扩成图片三值 + 视频三值
--    默认唯一索引维持 (asset_type, asset_biz_id, media_kind, view_kind)：
--    同一资产同一媒体类别同一用途/视图最多一个默认。
-- ------------------------------------------------------------
CREATE TABLE doc_media_version_new (
  id                INTEGER PRIMARY KEY,
  biz_id            TEXT NOT NULL UNIQUE,
  media_file_biz_id TEXT NOT NULL,
  asset_type        TEXT NOT NULL
                    CHECK (asset_type IN ('character', 'scene', 'prop', 'shot')),
  asset_biz_id      TEXT NOT NULL,
  media_kind        TEXT NOT NULL
                    CHECK (media_kind IN ('image', 'video')),
  view_kind         TEXT NOT NULL DEFAULT '',
  review_status     TEXT NOT NULL DEFAULT 'candidate'
                    CHECK (review_status IN ('candidate', 'adopted', 'deleted',
                                             'pending_review', 'rejected')),
  is_default        INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL
);

INSERT INTO doc_media_version_new(
  id, biz_id, media_file_biz_id, asset_type, asset_biz_id,
  media_kind, view_kind, review_status, is_default, created_at
)
SELECT
  id, biz_id, media_file_biz_id, asset_type, asset_biz_id,
  media_kind, view_kind,
  CASE
    -- 视频结果：候选改叫「待审核」；已删除保持删除
    WHEN media_kind = 'video' AND review_status IN ('candidate', 'pending') THEN 'pending_review'
    WHEN media_kind = 'video' AND review_status = 'rejected' THEN 'rejected'
    WHEN media_kind = 'video' AND review_status IN ('adopted', 'deleted', 'pending_review') THEN review_status
    -- 图片结果：旧写法的 pending 归到 candidate，rejected 归到 deleted（与 27 一致）
    WHEN review_status = 'pending' THEN 'candidate'
    WHEN review_status = 'rejected' THEN 'deleted'
    WHEN review_status IN ('candidate', 'adopted', 'deleted') THEN review_status
    -- 兜底：不给 CHECK 留任何会炸的值
    WHEN media_kind = 'video' THEN 'pending_review'
    ELSE 'candidate'
  END,
  is_default, created_at
FROM doc_media_version;

DROP TABLE doc_media_version;
ALTER TABLE doc_media_version_new RENAME TO doc_media_version;

CREATE INDEX IF NOT EXISTS doc_media_version_asset_idx
  ON doc_media_version(asset_type, asset_biz_id);
CREATE INDEX IF NOT EXISTS doc_media_version_file_idx
  ON doc_media_version(media_file_biz_id);

-- 同一资产 + 同一媒体类别 + 同一用途/视图 最多一个默认
CREATE UNIQUE INDEX IF NOT EXISTS doc_media_version_default_uq
  ON doc_media_version(asset_type, asset_biz_id, media_kind, view_kind)
  WHERE is_default = 1;

-- ------------------------------------------------------------
-- 2. 使用关系：按「谁在用」反查的索引（22 已建，这里保证升级库同样有）
-- ------------------------------------------------------------
CREATE INDEX IF NOT EXISTS doc_media_usage_target_idx
  ON doc_media_usage(target_type, target_biz_id);
`
