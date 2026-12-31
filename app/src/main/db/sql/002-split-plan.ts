export const SQL_002_SPLIT_PLAN = `-- 迁移 2：拆镜方案从「按段落」改成「按集」（整版返工）
--   v1 里的 split_plan 是 segment 级、且从未使用过（0 行），直接重建。

DROP TABLE IF EXISTS split_plan;
DROP TABLE IF EXISTS split_plan_row;

CREATE TABLE IF NOT EXISTS split_plan (
  id            INTEGER PRIMARY KEY,
  episode_id    INTEGER NOT NULL REFERENCES episode(id) ON DELETE CASCADE,
  version       INTEGER NOT NULL,
  rows_json     TEXT NOT NULL,
  prompt_json   TEXT,
  model         TEXT,
  source_kind   TEXT NOT NULL DEFAULT 'api',
  tokens_in     INTEGER,
  tokens_out    INTEGER,
  elapsed_ms    INTEGER,
  state         TEXT NOT NULL DEFAULT 'draft',
  source_hash   TEXT,
  created_at    INTEGER NOT NULL,
  UNIQUE (episode_id, version)
);
CREATE INDEX IF NOT EXISTS idx_plan_ep ON split_plan(episode_id, version);

CREATE TABLE IF NOT EXISTS split_plan_row (
  id           INTEGER PRIMARY KEY,
  plan_id      INTEGER NOT NULL REFERENCES split_plan(id) ON DELETE CASCADE,
  row_idx      INTEGER NOT NULL,
  state        TEXT NOT NULL DEFAULT 'pending',
  shot_id      INTEGER REFERENCES shot(id) ON DELETE SET NULL,
  UNIQUE (plan_id, row_idx)
);
`
