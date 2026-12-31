/**
 * 迁移 27：落地状态字典（新基线《03-UI裁决与状态字典》R-028 / R-029 / R-032 / R-035）。
 *
 * SQLite 不能改 CHECK、不能删列，凡是约束变化一律**重建表 + 显式列清单搬数据**，
 * 一行不丢；旧索引随旧表消失，所以换表后必须按原样重建。
 *
 * 四件事：
 *   ① doc_job          主状态改 8 态（waiting/running/needs_confirm/completed/partial 全部映射）
 *   ② doc_job_result   新增 file_status（文件状态独立于任务状态，R-004），回填旧 status
 *   ③ doc_media_file   新增 lifecycle / deleted_at / status（逻辑删除 + 文件健康）
 *   ④ doc_media_version 审核状态改 candidate/adopted/deleted，新增 view_kind，
 *                      默认唯一索引扩成 (asset_type, asset_biz_id, media_kind, view_kind)
 *
 * 为什么 doc_job 要「新表 → 搬数据 → 丢旧表 → 改名」：
 *   doc_job_attempt / doc_job_snapshot / doc_job_result 都有
 *   `REFERENCES doc_job(id) ON DELETE CASCADE`。直接 DROP doc_job 会把子表行级联删掉，
 *   而 RENAME 旧表又会把子表的外键指向改写成新名字。
 *   所以这条迁移由 migrations.ts 在**事务外**关掉外键（disableForeignKeys）：
 *   建 doc_job_new → 搬数据 → DROP doc_job（此时无级联）→ 把 doc_job_new 改名回 doc_job。
 *   子表外键的文本始终是 `doc_job`，新表一改名就重新接上，一行子数据不动。
 */
export const SQL_027_STATUS = `
-- ------------------------------------------------------------
-- 1. 任务主表：7 旧状态 → 8 新状态
--    waiting→pending；running 按 phase（submit→submitting，
--    generate→generating，fetch→generating）；needs_confirm→unknown；
--    completed/partial→succeeded；failed→failed；cancelled→cancelled。
--    已经落在新值上的行原样保留（迁移可重入 / 修复库也能过）。
-- ------------------------------------------------------------
CREATE TABLE doc_job_new (
  id              INTEGER PRIMARY KEY,
  biz_id          TEXT NOT NULL UNIQUE,          -- JOB_000001
  kind            TEXT NOT NULL,                 -- image | video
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
  CHECK (kind IN ('image', 'video')),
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
  id, biz_id, kind,
  CASE status
    WHEN 'waiting'       THEN 'pending'
    WHEN 'running'       THEN CASE phase
                                WHEN 'submit'   THEN 'submitting'
                                WHEN 'generate' THEN 'generating'
                                WHEN 'fetch'    THEN 'generating'
                                ELSE 'pending'
                              END
    WHEN 'needs_confirm' THEN 'unknown'
    WHEN 'completed'     THEN 'succeeded'
    WHEN 'partial'       THEN 'succeeded'
    WHEN 'failed'        THEN 'failed'
    WHEN 'cancelled'     THEN 'cancelled'
    WHEN 'pending'       THEN 'pending'
    WHEN 'submitting'    THEN 'submitting'
    WHEN 'queued'        THEN 'queued'
    WHEN 'generating'    THEN 'generating'
    WHEN 'succeeded'     THEN 'succeeded'
    WHEN 'unknown'       THEN 'unknown'
    ELSE 'unknown'
  END,
  phase, provider_id, model_id,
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

-- ------------------------------------------------------------
-- 2. 任务结果：新增文件状态列（R-004 / R-029）
--    旧 status 列暂时保留，但代码只读写 file_status。
--    回填：pending→not_downloaded、downloaded→downloaded、failed→download_failed。
-- ------------------------------------------------------------
ALTER TABLE doc_job_result
  ADD COLUMN file_status TEXT NOT NULL DEFAULT 'not_downloaded';

UPDATE doc_job_result
   SET file_status = CASE status
                       WHEN 'downloaded' THEN 'downloaded'
                       WHEN 'failed'     THEN 'download_failed'
                       ELSE 'not_downloaded'
                     END;

-- ------------------------------------------------------------
-- 3. 物理文件：逻辑删除 + 文件健康（R-035）
--    lifecycle  active | hidden | deleted
--    status     ok | file_missing | file_invalid
-- ------------------------------------------------------------
ALTER TABLE doc_media_file ADD COLUMN lifecycle TEXT NOT NULL DEFAULT 'active';
ALTER TABLE doc_media_file ADD COLUMN deleted_at INTEGER;
ALTER TABLE doc_media_file ADD COLUMN status TEXT NOT NULL DEFAULT 'ok';

-- ------------------------------------------------------------
-- 4. 资产版本：审核状态 + 用途/视图（R-029 / R-032）
--    review_status: pending→candidate、adopted→adopted、rejected→deleted
--    view_kind 为空串 = 未指定（角色定妆照/三视图… 由 0.2 接入，先建列）
--    默认唯一：同一资产同一媒体类别同一视图最多一个默认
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
  view_kind         TEXT NOT NULL DEFAULT '',
  review_status     TEXT NOT NULL DEFAULT 'candidate',
  is_default        INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL
);

INSERT INTO doc_media_version_new(
  id, biz_id, media_file_biz_id, asset_type, asset_biz_id,
  media_kind, view_kind, review_status, is_default, created_at
)
SELECT
  id, biz_id, media_file_biz_id, asset_type, asset_biz_id,
  media_kind, '',
  CASE review_status
    WHEN 'pending'      THEN 'candidate'
    WHEN 'rejected'     THEN 'deleted'
    WHEN 'candidate'    THEN 'candidate'
    WHEN 'adopted'      THEN 'adopted'
    WHEN 'deleted'      THEN 'deleted'
    ELSE review_status
  END,
  is_default, created_at
FROM doc_media_version;

DROP TABLE doc_media_version;
ALTER TABLE doc_media_version_new RENAME TO doc_media_version;

CREATE INDEX IF NOT EXISTS doc_media_version_asset_idx
  ON doc_media_version(asset_type, asset_biz_id);
CREATE INDEX IF NOT EXISTS doc_media_version_file_idx
  ON doc_media_version(media_file_biz_id);

-- 同一资产 + 同一媒体类别 + 同一用途/视图 最多一个默认
CREATE UNIQUE INDEX IF NOT EXISTS doc_media_version_default_uq
  ON doc_media_version(asset_type, asset_biz_id, media_kind, view_kind)
  WHERE is_default = 1;
`
