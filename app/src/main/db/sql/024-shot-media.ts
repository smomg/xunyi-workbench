/**
 * 迁移 24：镜头图片资产 —— `doc_media_version.asset_type` 允许 `shot`。
 *
 * SQLite 改 CHECK 只能重建表。这份迁移照《01-资料模型与导入设计》§2 保持字段不变，
 * 只把约束扩成 `character / scene / prop / shot`，并原样搬数据、重建索引：
 *   - 部分唯一索引 `doc_media_version_default_uq` 必须重建，
 *     否则「同一资产最多一个默认」会失效。
 *   - 搬数据时显式列名，不依赖 `SELECT *` 的列顺序。
 *   - 版本号 IMG_ / MV_ 仍是独立序列，不受这次迁移影响。
 */
export const SQL_024_SHOT_MEDIA = `
-- ------------------------------------------------------------
-- 1. 新表：与 022 同字段，asset_type 多允许 shot
-- ------------------------------------------------------------
CREATE TABLE doc_media_version_new (
  id                INTEGER PRIMARY KEY,
  biz_id            TEXT NOT NULL UNIQUE,
  media_file_biz_id TEXT NOT NULL,
  asset_type        TEXT NOT NULL
                    CHECK (asset_type IN ('character', 'scene', 'prop', 'shot')),
  asset_biz_id      TEXT NOT NULL,
  review_status     TEXT NOT NULL DEFAULT 'pending',
  is_default        INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL
);

-- ------------------------------------------------------------
-- 2. 原样搬数据（旧库只有 character / scene / prop，必然满足新 CHECK）
-- ------------------------------------------------------------
INSERT INTO doc_media_version_new(
  id, biz_id, media_file_biz_id, asset_type, asset_biz_id,
  review_status, is_default, created_at
)
SELECT
  id, biz_id, media_file_biz_id, asset_type, asset_biz_id,
  review_status, is_default, created_at
FROM doc_media_version;

-- ------------------------------------------------------------
-- 3. 换表（旧索引随旧表一起消失）
-- ------------------------------------------------------------
DROP TABLE doc_media_version;
ALTER TABLE doc_media_version_new RENAME TO doc_media_version;

-- ------------------------------------------------------------
-- 4. 重建索引（与 022 保持一致；默认唯一索引是部分索引）
-- ------------------------------------------------------------
CREATE INDEX IF NOT EXISTS doc_media_version_asset_idx
  ON doc_media_version(asset_type, asset_biz_id);
CREATE INDEX IF NOT EXISTS doc_media_version_file_idx
  ON doc_media_version(media_file_biz_id);

CREATE UNIQUE INDEX IF NOT EXISTS doc_media_version_default_uq
  ON doc_media_version(asset_type, asset_biz_id)
  WHERE is_default = 1;
`
