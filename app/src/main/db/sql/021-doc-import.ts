/**
 * 迁移 21：资料导入内核 —— 交换模型落库表。
 *
 * 全部带 `doc_` 前缀，与既有 shot / script / scene 生产链路并存，互不影响。
 * 外键**不强制**指向 doc_episode 等：导入允许"先引用后建"，引用完整性由
 * 领域层 validate() 与提交顺序保证；这里只补查询用的索引。
 *
 * 字段按《01-资料模型与导入设计》§2 抄；引用字段一律 TEXT（外部 ID）。
 * 唯一偏离：doc_issue 增加 reason —— 设计 §2.4 把 reason 列为必需字段，
 * 但 §2.1 的 issue 表没有该列，缺了会丢数据。
 */
export const SQL_021_DOC_IMPORT = `
-- ------------------------------------------------------------
-- 1. 资料对象
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS doc_project_info (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  biz_id        TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  project_type  TEXT,
  description   TEXT,
  visual_style  TEXT,
  aspect_ratio  TEXT,
  language      TEXT,
  notes         TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS doc_episode (
  id              INTEGER PRIMARY KEY,
  biz_id          TEXT NOT NULL UNIQUE,
  episode_number  INTEGER NOT NULL,
  title           TEXT,
  summary         TEXT,
  estimated_duration REAL,
  notes           TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  UNIQUE (episode_number)
);

CREATE TABLE IF NOT EXISTS doc_script (
  id             INTEGER PRIMARY KEY,
  biz_id         TEXT NOT NULL UNIQUE,
  episode_biz_id TEXT,
  title          TEXT,
  content        TEXT NOT NULL,
  content_hash   TEXT NOT NULL,
  content_format TEXT,
  source_name    TEXT,
  notes          TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS doc_scene (
  id             INTEGER PRIMARY KEY,
  biz_id         TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL,
  location_type  TEXT,
  description    TEXT,
  fixed_elements TEXT,
  lighting       TEXT,
  visual_style   TEXT,
  notes          TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS doc_scene_occurrence (
  id                   INTEGER PRIMARY KEY,
  biz_id               TEXT NOT NULL UNIQUE,
  episode_biz_id       TEXT NOT NULL,
  scene_biz_id         TEXT,
  scene_number         INTEGER,
  time_of_day          TEXT,
  interior_exterior    TEXT,
  location_description TEXT,
  script_reference     TEXT,
  notes                TEXT,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS doc_character (
  id           INTEGER PRIMARY KEY,
  biz_id       TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  aliases      TEXT,
  gender       TEXT,
  age          TEXT,
  identity     TEXT,
  appearance   TEXT,
  clothing     TEXT,
  personality  TEXT,
  background   TEXT,
  notes        TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS doc_prop (
  id               INTEGER PRIMARY KEY,
  biz_id           TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  category         TEXT,
  description      TEXT,
  special_features TEXT,
  notes            TEXT,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS doc_shot (
  id                      INTEGER PRIMARY KEY,
  biz_id                  TEXT NOT NULL UNIQUE,
  episode_biz_id          TEXT NOT NULL,
  scene_occurrence_biz_id TEXT,
  scene_biz_id            TEXT,
  shot_number             INTEGER NOT NULL,
  shot_description        TEXT,
  shot_size               TEXT,
  camera_angle            TEXT,
  camera_movement         TEXT,
  character_action        TEXT,
  dialogue                TEXT,
  narration               TEXT,
  duration                REAL,
  source_script_reference TEXT,
  notes                   TEXT,
  created_at              INTEGER NOT NULL,
  updated_at              INTEGER NOT NULL,
  UNIQUE (episode_biz_id, shot_number)
);

CREATE TABLE IF NOT EXISTS doc_prompt (
  id           INTEGER PRIMARY KEY,
  biz_id       TEXT NOT NULL UNIQUE,
  owner_type   TEXT NOT NULL,
  owner_biz_id TEXT NOT NULL,
  prompt_type  TEXT NOT NULL,
  purpose      TEXT,
  content      TEXT NOT NULL,
  notes        TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS doc_relationship (
  id            INTEGER PRIMARY KEY,
  biz_id        TEXT NOT NULL UNIQUE,
  relation_kind TEXT NOT NULL,
  source_biz_id TEXT NOT NULL,
  target_biz_id TEXT NOT NULL,
  relation_type TEXT,
  description   TEXT,
  created_at    INTEGER NOT NULL,
  UNIQUE (relation_kind, source_biz_id, target_biz_id)
);

CREATE TABLE IF NOT EXISTS doc_issue (
  id               INTEGER PRIMARY KEY,
  biz_id           TEXT NOT NULL UNIQUE,
  object_type      TEXT,
  object_biz_id    TEXT,
  field_path       TEXT,
  issue_type       TEXT,
  description      TEXT NOT NULL,
  reason           TEXT,
  original_content TEXT,
  ai_suggestion    TEXT,
  status           TEXT NOT NULL DEFAULT 'pending',
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

-- ------------------------------------------------------------
-- 2. 导入过程表
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS doc_import_package (
  id             INTEGER PRIMARY KEY,
  biz_id         TEXT NOT NULL UNIQUE,
  file_name      TEXT,
  file_format    TEXT NOT NULL,
  file_hash      TEXT NOT NULL,
  schema_version TEXT,
  import_mode    TEXT NOT NULL,
  status         TEXT NOT NULL,
  summary_json   TEXT,
  created_at     INTEGER NOT NULL,
  confirmed_at   INTEGER
);

CREATE TABLE IF NOT EXISTS doc_import_record (
  id            INTEGER PRIMARY KEY,
  package_id    INTEGER NOT NULL REFERENCES doc_import_package(id) ON DELETE CASCADE,
  object_type   TEXT NOT NULL,
  object_biz_id TEXT,
  action        TEXT NOT NULL,
  field_path    TEXT,
  before_json   TEXT,
  after_json    TEXT,
  reason        TEXT
);

CREATE TABLE IF NOT EXISTS doc_id_index (
  object_type TEXT NOT NULL,
  biz_id      TEXT NOT NULL,
  object_name TEXT,
  status      TEXT NOT NULL DEFAULT 'active',
  PRIMARY KEY (object_type, biz_id)
);

-- ------------------------------------------------------------
-- 3. 索引（引用字段用于按业务 ID 回查）
-- ------------------------------------------------------------
CREATE INDEX IF NOT EXISTS doc_script_episode_idx
  ON doc_script(episode_biz_id);
CREATE INDEX IF NOT EXISTS doc_scene_occurrence_episode_idx
  ON doc_scene_occurrence(episode_biz_id);
CREATE INDEX IF NOT EXISTS doc_shot_episode_idx
  ON doc_shot(episode_biz_id);
CREATE INDEX IF NOT EXISTS doc_shot_scene_idx
  ON doc_shot(scene_biz_id);
CREATE INDEX IF NOT EXISTS doc_prompt_owner_idx
  ON doc_prompt(owner_biz_id);
CREATE INDEX IF NOT EXISTS doc_relationship_lookup_idx
  ON doc_relationship(relation_kind, source_biz_id, target_biz_id);
CREATE INDEX IF NOT EXISTS doc_issue_object_idx
  ON doc_issue(object_biz_id);
CREATE INDEX IF NOT EXISTS doc_import_record_package_idx
  ON doc_import_record(package_id);
`
