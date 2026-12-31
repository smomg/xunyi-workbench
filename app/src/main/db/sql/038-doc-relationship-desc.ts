/**
 * 迁移 38：资料导入内核修正（E14-E 失败项 12 / 13）。
 *
 * 两件事：
 *   1 重建 `doc_relationship`，唯一键从 `(relation_kind, source_biz_id, target_biz_id)`
 *     改为 `(relation_kind, source_biz_id, target_biz_id, description)`：
 *     E14-A 允许"只差描述"的两条关系共存（TC-518）。原键会把第二条挡在 UNIQUE 上。
 *     `description` 同时改为 `NOT NULL DEFAULT ''` —— SQLite 的 UNIQUE 把 NULL 视为
 *     互不相等，保留 NULL 会让同一关系的重复行绕过约束。历史数据完整保留：
 *     按旧唯一语义先去重（同一旧键只留最早一行），再把 NULL 描述归一成 ''。
 *   2 `doc_character` / `doc_scene` / `doc_prop` 增加 `visual_prompt` 内部列：
 *     E14-D 示例包给角色/场景/道具都带视觉提示词，原实现按未知字段丢弃（D-17.3）。
 *     放进提示词表会改变 E14-D 的基准对象数（15 业务对象），故用内部列保留原文。
 */
export const SQL_038_DOC_RELATIONSHIP_DESC = `
-- ------------------------------------------------------------
-- 1. E14-D 扩展字段：视觉提示词原文
-- ------------------------------------------------------------
ALTER TABLE doc_character ADD COLUMN visual_prompt TEXT;
ALTER TABLE doc_scene ADD COLUMN visual_prompt TEXT;
ALTER TABLE doc_prop ADD COLUMN visual_prompt TEXT;

-- ------------------------------------------------------------
-- 2. 重建 doc_relationship（唯一键含 description，保留数据）
-- ------------------------------------------------------------
CREATE TABLE doc_relationship_new (
  id            INTEGER PRIMARY KEY,
  biz_id        TEXT NOT NULL UNIQUE,
  relation_kind TEXT NOT NULL,
  source_biz_id TEXT NOT NULL,
  target_biz_id TEXT NOT NULL,
  relation_type TEXT,
  description   TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL,
  deleted_at    INTEGER,
  UNIQUE (relation_kind, source_biz_id, target_biz_id, description)
);

INSERT INTO doc_relationship_new(
  id, biz_id, relation_kind, source_biz_id, target_biz_id,
  relation_type, description, created_at, deleted_at)
SELECT
  r.id, r.biz_id, r.relation_kind, r.source_biz_id, r.target_biz_id,
  r.relation_type, COALESCE(r.description, ''), r.created_at, r.deleted_at
FROM doc_relationship r
WHERE r.id IN (
  SELECT MIN(r2.id)
  FROM doc_relationship r2
  GROUP BY r2.relation_kind, r2.source_biz_id, r2.target_biz_id, COALESCE(r2.description, '')
);

DROP TABLE doc_relationship;
ALTER TABLE doc_relationship_new RENAME TO doc_relationship;

CREATE INDEX IF NOT EXISTS doc_relationship_lookup_idx
  ON doc_relationship(relation_kind, source_biz_id, target_biz_id);
`
