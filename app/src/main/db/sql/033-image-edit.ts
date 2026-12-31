/**
 * 迁移 33：任务种类新增 `image_edit`（UI-06「界面八：图片局部优化」，功能设计 8.5）。
 *
 * 局部优化是一条独立任务（kind='image_edit'），与普通出图（image）分开记：
 *   · 快照里带基础版本、基础文件哈希、区域、遮罩哈希、修改要求、模型参数；
 *   · 结果仍落成图片素材，保存走同一条 `media.saveResult`（R-026）。
 *
 * SQLite 改不了 CHECK，和迁移 27 一样**重建表 + 显式列清单搬数据**。
 * doc_job 是父表（attempt / snapshot / result 都有 ON DELETE CASCADE），
 * 所以 migration 登记时必须 `disableForeignKeys: true`：
 * 建新表 → 搬数据 → DROP 旧表（关外键后不级联） → 改名回 doc_job。
 */
export const SQL_033_IMAGE_EDIT = `
CREATE TABLE doc_job_new (
  id              INTEGER PRIMARY KEY,
  biz_id          TEXT NOT NULL UNIQUE,          -- JOB_000001
  kind            TEXT NOT NULL,                 -- image | video | image_edit
  status          TEXT NOT NULL DEFAULT 'pending',
                  -- pending|submitting|queued|generating|succeeded|failed|unknown|cancelled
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
  CHECK (kind IN ('image', 'video', 'image_edit')),
  CHECK (status IN ('pending', 'submitting', 'queued', 'generating',
                    'succeeded', 'failed', 'unknown', 'cancelled')),
  CHECK (phase IN ('submit', 'generate', 'fetch'))
);

INSERT INTO doc_job_new(
  id, biz_id, kind, status, phase, provider_id, model_id,
  episode_biz_id, shot_biz_id, request_json, provider_job_id,
  error_code, error_type, error_message, retryable,
  submitted_at, finished_at, created_at, updated_at
)
SELECT
  id, biz_id, kind, status, phase, provider_id, model_id,
  episode_biz_id, shot_biz_id, request_json, provider_job_id,
  error_code, error_type, error_message, retryable,
  submitted_at, finished_at, created_at, updated_at
FROM doc_job;

-- 此时外键已关（migrations.ts 的 disableForeignKeys）：DROP 旧表不级联
DROP TABLE doc_job;
ALTER TABLE doc_job_new RENAME TO doc_job;

CREATE INDEX IF NOT EXISTS doc_job_status_idx ON doc_job(status);
CREATE INDEX IF NOT EXISTS doc_job_kind_idx ON doc_job(kind);
CREATE INDEX IF NOT EXISTS doc_job_shot_idx ON doc_job(shot_biz_id);
`
