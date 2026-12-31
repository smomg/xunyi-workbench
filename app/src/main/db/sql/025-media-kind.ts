/**
 * 迁移 25：媒体版本区分图片 / 视频 —— 「图片默认」与「视频默认」相互独立（界面状态机 19.4）。
 *
 * 旧模型只有一个默认指针：同一资产（尤其是镜头）最多一个默认，
 * 视频设默认会把默认图清掉。但那恰恰是两种不同的东西：
 *   镜头有「默认图」（首帧）与「默认视频」（成片候选），二者必须并存。
 *
 * 做法：
 *   · 新增列 `media_kind`（image | video），NOT NULL，由 mime 回填：
 *     版本 JOIN 物理文件，`mime LIKE 'video/%'` → video，否则 image。
 *   · 部分唯一索引扩成 (asset_type, asset_biz_id, media_kind) WHERE is_default=1，
 *     即「同一资产的同一媒体类别最多一个默认」。
 *   · 其余索引原样重建，不丢查询能力。
 *
 * SQLite 改约束只能重建表；搬数据显式列名，不依赖 SELECT * 的列顺序。
 * 旧索引随旧表一起消失，所以必须在换表后重建齐全。
 */
export const SQL_025_MEDIA_KIND = `
-- ------------------------------------------------------------
-- 1. 新表：与 024 同字段，多一列 media_kind（image | video）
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
  review_status     TEXT NOT NULL DEFAULT 'pending',
  is_default        INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL
);

-- ------------------------------------------------------------
-- 2. 搬数据并按物理文件的 mime 回填 media_kind
--    LEFT JOIN：即使有孤儿版本（文件记录缺失）也不丢行，按 image 兜底
-- ------------------------------------------------------------
INSERT INTO doc_media_version_new(
  id, biz_id, media_file_biz_id, asset_type, asset_biz_id,
  media_kind, review_status, is_default, created_at
)
SELECT
  v.id, v.biz_id, v.media_file_biz_id, v.asset_type, v.asset_biz_id,
  CASE WHEN f.mime LIKE 'video/%' THEN 'video' ELSE 'image' END,
  v.review_status, v.is_default, v.created_at
FROM doc_media_version v
LEFT JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id;

-- ------------------------------------------------------------
-- 3. 换表（旧索引随旧表一起消失）
-- ------------------------------------------------------------
DROP TABLE doc_media_version;
ALTER TABLE doc_media_version_new RENAME TO doc_media_version;

-- ------------------------------------------------------------
-- 4. 重建索引：默认唯一索引按媒体类别分开
--    —— 图片默认与视频默认可以并存，同类仍然只有一个
-- ------------------------------------------------------------
CREATE INDEX IF NOT EXISTS doc_media_version_asset_idx
  ON doc_media_version(asset_type, asset_biz_id);
CREATE INDEX IF NOT EXISTS doc_media_version_file_idx
  ON doc_media_version(media_file_biz_id);

CREATE UNIQUE INDEX IF NOT EXISTS doc_media_version_default_uq
  ON doc_media_version(asset_type, asset_biz_id, media_kind)
  WHERE is_default = 1;
`
