/**
 * 迁移 22：资产中心 —— 图片文件 / 版本 / 使用关系。
 *
 * 三张表分开，对应《01-资料模型与导入设计》§1 原则 3：
 *   doc_media_file     物理文件（身份 = sha256，rel_path 只是别名）
 *   doc_media_version  某资产（角色/场景/道具）的一版参考图，带审核状态与默认标记
 *   doc_media_usage    版本被哪些镜头/资产/任务引用（v1 只建骨架）
 *
 * 「同一资产同一时刻最多一个默认」由**部分唯一索引**保证，不靠应用层自觉。
 * 版本号 IMG_ / MV_ 是独立序列（新表，尚无引用它们的历史数据），
 * 不复用 subject_seq —— 那套序列是镜头候选的。
 */
export const SQL_022_MEDIA = `
-- ------------------------------------------------------------
-- 1. 物理文件
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS doc_media_file (
  id          INTEGER PRIMARY KEY,
  biz_id      TEXT NOT NULL UNIQUE,
  rel_path    TEXT NOT NULL UNIQUE,
  file_name   TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  sha256      TEXT NOT NULL,
  source_type TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS doc_media_file_sha_idx
  ON doc_media_file(sha256);

-- ------------------------------------------------------------
-- 2. 资产版本
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS doc_media_version (
  id                INTEGER PRIMARY KEY,
  biz_id            TEXT NOT NULL UNIQUE,
  media_file_biz_id TEXT NOT NULL,
  asset_type        TEXT NOT NULL,
  asset_biz_id      TEXT NOT NULL,
  review_status     TEXT NOT NULL DEFAULT 'pending',
  is_default        INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS doc_media_version_asset_idx
  ON doc_media_version(asset_type, asset_biz_id);
CREATE INDEX IF NOT EXISTS doc_media_version_file_idx
  ON doc_media_version(media_file_biz_id);

-- 同一资产同一时刻最多一个默认
CREATE UNIQUE INDEX IF NOT EXISTS doc_media_version_default_uq
  ON doc_media_version(asset_type, asset_biz_id)
  WHERE is_default = 1;

-- ------------------------------------------------------------
-- 3. 使用关系
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS doc_media_usage (
  id                   INTEGER PRIMARY KEY,
  media_version_biz_id TEXT NOT NULL,
  target_type          TEXT NOT NULL,
  target_biz_id        TEXT NOT NULL,
  created_at           INTEGER NOT NULL,
  UNIQUE (media_version_biz_id, target_type, target_biz_id)
);

CREATE INDEX IF NOT EXISTS doc_media_usage_target_idx
  ON doc_media_usage(target_type, target_biz_id);
`
