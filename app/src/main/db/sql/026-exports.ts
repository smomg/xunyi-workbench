/**
 * 迁移 26：素材交付 v1 —— 导出记录与逐文件明细。
 *
 * 导出是「读版本 → 复制文件 → 写清单」的**只读业务**：
 *   · 不改任何默认版本（doc_media_version 只读）
 *   · 一次导出 = 一条 doc_export；每个尝试复制的文件 = 一条 doc_export_item
 *   · 失败的文件逐条记原因，其余继续；状态由历史行自证，不靠内存
 *
 * `doc_export.biz_id` 是外部引用（EXP_000001），自增 id 仅内部用。
 * scope / content / version_mode / status 都是会演进的枚举 ——
 * 按项目约定不设 CHECK，合法性由领域层校验。
 */
export const SQL_026_EXPORTS = `
-- ------------------------------------------------------------
-- 1. 导出记录
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS doc_export (
  id           INTEGER PRIMARY KEY,
  biz_id       TEXT NOT NULL UNIQUE,
  scope        TEXT NOT NULL,             -- project | episode | shots
  content      TEXT NOT NULL,             -- image | video | both
  version_mode TEXT NOT NULL,             -- default | manual
  target_dir   TEXT NOT NULL,             -- 实际交付目录（<targetDir>/<项目名>_<时间戳>）
  status       TEXT NOT NULL,             -- running | done | partial | failed
  total        INTEGER NOT NULL DEFAULT 0,
  succeeded    INTEGER NOT NULL DEFAULT 0,
  failed       INTEGER NOT NULL DEFAULT 0,
  manifest_path TEXT,
  created_at   INTEGER NOT NULL,
  finished_at  INTEGER
);

CREATE INDEX IF NOT EXISTS doc_export_created_idx
  ON doc_export(created_at DESC, id DESC);

-- ------------------------------------------------------------
-- 2. 逐文件明细
--    export_id 用自增 id 关联；删除记录时明细一并消失。
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS doc_export_item (
  id             INTEGER PRIMARY KEY,
  export_id      INTEGER NOT NULL REFERENCES doc_export(id) ON DELETE CASCADE,
  shot_biz_id    TEXT,
  media_kind     TEXT,                    -- image | video | NULL（整镜被跳过）
  version_biz_id TEXT,
  src_rel_path   TEXT,
  dest_rel_path  TEXT,
  status         TEXT NOT NULL,           -- done | failed | skipped
  reason         TEXT
);

CREATE INDEX IF NOT EXISTS doc_export_item_export_idx
  ON doc_export_item(export_id);
`
