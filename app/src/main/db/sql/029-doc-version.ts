/**
 * 迁移 29：UI-05 资料管理 v2 —— 原始文件、版本、导入问题、逻辑删除。
 *
 * 四块：
 *   1. `doc_import_package` 补原始文件列（stored_rel_path / original_name /
 *      file_size / issues_json）。一个批次可含多个文件时，完整文件清单放
 *      `summary_json.files`；这四列保留第一个文件，兼容单文件调用方。
 *   2. `doc_version`：每次正式 create / update / import 一条，
 *      version_no 同一对象内递增，`UNIQUE(object_category, object_biz_id, version_no)`。
 *   3. `doc_import_issue`：解析/校验问题，按 error / warning / info 分级，
 *      带所属文件与对象，供检查结果页与导入记录详情使用。
 *   4. 11 张 doc_* 资料表加 `deleted_at`：删除资料改为逻辑删除（讨论20 R-014），
 *      查询默认 `deleted_at IS NULL`；原始文件与版本记录保留。
 */
export const SQL_029_DOC_VERSION = `
-- ------------------------------------------------------------
-- 1. 导入批次的原始文件与问题
-- ------------------------------------------------------------
ALTER TABLE doc_import_package ADD COLUMN stored_rel_path TEXT;
ALTER TABLE doc_import_package ADD COLUMN original_name TEXT;
ALTER TABLE doc_import_package ADD COLUMN file_size INTEGER;
ALTER TABLE doc_import_package ADD COLUMN issues_json TEXT;

-- ------------------------------------------------------------
-- 2. 资料版本
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS doc_version (
  id              INTEGER PRIMARY KEY,
  object_category TEXT NOT NULL,
  object_biz_id   TEXT NOT NULL,
  version_no      INTEGER NOT NULL,
  source          TEXT NOT NULL,            -- import | edit | create
  summary         TEXT,
  snapshot_json   TEXT,
  created_at      INTEGER NOT NULL,
  UNIQUE (object_category, object_biz_id, version_no)
);

CREATE INDEX IF NOT EXISTS doc_version_object_idx
  ON doc_version(object_category, object_biz_id, version_no);

-- ------------------------------------------------------------
-- 3. 导入问题（按文件 + 对象 + 等级）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS doc_import_issue (
  id            INTEGER PRIMARY KEY,
  package_id    INTEGER NOT NULL REFERENCES doc_import_package(id) ON DELETE CASCADE,
  file_name     TEXT,
  category      TEXT,
  object_biz_id TEXT,
  level         TEXT NOT NULL,              -- error | warning | info
  field_path    TEXT,
  message       TEXT
);

CREATE INDEX IF NOT EXISTS doc_import_issue_package_idx
  ON doc_import_issue(package_id);
CREATE INDEX IF NOT EXISTS doc_import_issue_object_idx
  ON doc_import_issue(object_biz_id);

-- ------------------------------------------------------------
-- 4. 逻辑删除（讨论20 R-014：V1.0 普通删除以逻辑删除为主）
-- ------------------------------------------------------------
ALTER TABLE doc_project_info ADD COLUMN deleted_at INTEGER;
ALTER TABLE doc_episode ADD COLUMN deleted_at INTEGER;
ALTER TABLE doc_script ADD COLUMN deleted_at INTEGER;
ALTER TABLE doc_scene ADD COLUMN deleted_at INTEGER;
ALTER TABLE doc_scene_occurrence ADD COLUMN deleted_at INTEGER;
ALTER TABLE doc_character ADD COLUMN deleted_at INTEGER;
ALTER TABLE doc_prop ADD COLUMN deleted_at INTEGER;
ALTER TABLE doc_shot ADD COLUMN deleted_at INTEGER;
ALTER TABLE doc_prompt ADD COLUMN deleted_at INTEGER;
ALTER TABLE doc_relationship ADD COLUMN deleted_at INTEGER;
ALTER TABLE doc_issue ADD COLUMN deleted_at INTEGER;

CREATE INDEX IF NOT EXISTS doc_script_alive_idx ON doc_script(deleted_at);
CREATE INDEX IF NOT EXISTS doc_scene_alive_idx ON doc_scene(deleted_at);
CREATE INDEX IF NOT EXISTS doc_character_alive_idx ON doc_character(deleted_at);
CREATE INDEX IF NOT EXISTS doc_prop_alive_idx ON doc_prop(deleted_at);
CREATE INDEX IF NOT EXISTS doc_shot_alive_idx ON doc_shot(deleted_at);
`
