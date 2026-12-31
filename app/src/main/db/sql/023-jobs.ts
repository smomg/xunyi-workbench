/**
 * 迁移 23：任务执行基础设施 v1（新基线，独立于旧 `task` 表）。
 *
 * 对应《技术架构设计方案》第八章：
 *   主状态（status）与阶段（phase）分开 —— 8.2
 *   先写库再提交，每次任务留一份请求快照 —— 8.4
 *   每次提交/查询/取结果都留 attempt，可回溯 —— 8.5
 *   结果单独成表，一条任务可有多条结果 —— 8.7
 *
 * 与旧 `task` 表**无关**：旧调度继续用旧表，新任务链路只读写 `doc_job*`。
 * 前缀 doc_ 与新基线资料表一致（doc_character / doc_media_*）。
 */
export const SQL_023_JOBS = `
-- ------------------------------------------------------------
-- 1. 任务主表
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS doc_job (
  id              INTEGER PRIMARY KEY,
  biz_id          TEXT NOT NULL UNIQUE,          -- JOB_000001
  kind            TEXT NOT NULL,                 -- image | video
  status          TEXT NOT NULL DEFAULT 'waiting', -- waiting|running|needs_confirm|completed|partial|failed|cancelled
  phase           TEXT NOT NULL DEFAULT 'submit',  -- submit|generate|fetch
  provider_id     TEXT NOT NULL,
  model_id        TEXT NOT NULL,
  episode_biz_id  TEXT,
  shot_biz_id     TEXT,
  request_json    TEXT,                          -- 提交内容快照（提示词/参数/参考版本）
  provider_job_id TEXT,
  error_code      TEXT,
  error_type      TEXT,
  error_message   TEXT,
  retryable       INTEGER NOT NULL DEFAULT 0,
  submitted_at    INTEGER,
  finished_at     INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  CHECK (kind IN ('image', 'video')),
  CHECK (status IN ('waiting', 'running', 'needs_confirm', 'completed', 'partial', 'failed', 'cancelled')),
  CHECK (phase IN ('submit', 'generate', 'fetch'))
);

CREATE INDEX IF NOT EXISTS doc_job_status_idx ON doc_job(status);
CREATE INDEX IF NOT EXISTS doc_job_kind_idx ON doc_job(kind);
CREATE INDEX IF NOT EXISTS doc_job_shot_idx ON doc_job(shot_biz_id);

-- ------------------------------------------------------------
-- 2. 尝试记录（每次提交 / 查询 / 取结果一行）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS doc_job_attempt (
  id              INTEGER PRIMARY KEY,
  job_id          INTEGER NOT NULL REFERENCES doc_job(id) ON DELETE CASCADE,
  attempt_no      INTEGER NOT NULL,
  phase           TEXT NOT NULL,                 -- submit|generate|fetch
  ok              INTEGER NOT NULL DEFAULT 0,
  error_type      TEXT,
  provider_job_id TEXT,
  started_at      INTEGER NOT NULL,
  finished_at     INTEGER,
  note            TEXT
);

CREATE INDEX IF NOT EXISTS doc_job_attempt_job_idx ON doc_job_attempt(job_id);

-- ------------------------------------------------------------
-- 3. 请求快照（创建任务时写一份，之后不再改）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS doc_job_snapshot (
  id           INTEGER PRIMARY KEY,
  job_id       INTEGER NOT NULL REFERENCES doc_job(id) ON DELETE CASCADE,
  request_json TEXT,
  created_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS doc_job_snapshot_job_idx ON doc_job_snapshot(job_id);

-- ------------------------------------------------------------
-- 4. 结果（异步任务可能多张图 / 多段视频）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS doc_job_result (
  id          INTEGER PRIMARY KEY,
  biz_id      TEXT NOT NULL UNIQUE,              -- RES_000001
  job_id      INTEGER NOT NULL REFERENCES doc_job(id) ON DELETE CASCADE,
  media_type  TEXT NOT NULL,                     -- image|video
  result_url  TEXT,
  local_path  TEXT,
  status      TEXT NOT NULL DEFAULT 'pending',   -- pending|downloaded|failed
  width       INTEGER,
  height      INTEGER,
  duration    REAL,
  meta_json   TEXT,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS doc_job_result_job_idx ON doc_job_result(job_id);
`
