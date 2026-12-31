-- 历史 v1，已弃用；真实结构见 migrations.ts（app/src/main/db/migrations.ts）。已停止更新。
-- 表结构权威：app/src/main/db/migrations.ts；逐版目的与影响见 新基线/07-数据库迁移索引.md。
-- 本文件只用于 tools/init-db.mjs 建「旧结构冒烟库」与追溯 001 基线，不得当作现行库结构。
-- ============================================================
  --  寻意 · 短剧工作台 · 数据模型 DDL
--  对应 技术需求文档 v3.3 §7 · 架构设计 v1.1
--  SQLite 3.37+ · WAL · foreign_keys=ON
--
--  设计约定（见 架构.html §5 耦合审计）：
--   1) 会演进的枚举一律不设 CHECK —— 合法性由领域层转移表 / 注册表校验
--      （SQLite 改 CHECK 要重建表，这是"牵一发动全身"的主要来源）
--   2) 形态多变的数据放 JSON：生成参数 / 模型能力 / 文件指纹 / 存储策略
--   3) 只有稳定的结构不变式才用 CHECK（如 project.id = 1）
--   4) 复用只看"产物形态是否相同"，不同形态宁可两张小表
-- ============================================================

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ------------------------------------------------------------
-- 0. 元信息
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- ------------------------------------------------------------
-- 1. 项目（单库单项目，字段留扩展）
--    storage_policy_json：运行时数据的淘汰策略，可配置不硬编码
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS project (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  name        TEXT    NOT NULL,
  width       INTEGER NOT NULL DEFAULT 1080,
  height      INTEGER NOT NULL DEFAULT 1920,   -- 短剧默认竖屏
  fps         INTEGER NOT NULL DEFAULT 30,
  image_pool  INTEGER NOT NULL DEFAULT 6,      -- 图池并发
  video_pool  INTEGER NOT NULL DEFAULT 4,      -- 视频池并发
  cps_comfort REAL    NOT NULL DEFAULT 5.0,    -- 字/秒 舒适区
  cps_limit   REAL    NOT NULL DEFAULT 6.5,    -- 字/秒 硬上限
  concat_path TEXT,                            -- Concat 可执行路径
  jianying_path TEXT,                          -- 剪映草稿目录
  storage_policy_json TEXT NOT NULL DEFAULT '{"trash_days":7,"trash_max_mb":5120,"cache_max_mb":10240,"log_keep":5000,"backup_keep":5,"vacuum_every":200}',
  created_at  INTEGER NOT NULL
);

-- ------------------------------------------------------------
-- 2. 模型接入：通道 → 模型 → 路由
--    凭据本身不入库，只存凭据库引用名（AR-12/AR-13）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS connection (
  id             INTEGER PRIMARY KEY,
  name           TEXT NOT NULL UNIQUE,
  protocol       TEXT NOT NULL,   -- openai-compatible / native / custom-http（领域层注册表）
  base_url       TEXT NOT NULL,
  auth_kind      TEXT NOT NULL,   -- bearer / custom-header / none
  auth_header    TEXT,            -- auth_kind=custom-header 时的头名
  headers_json   TEXT,            -- 额外静态头
  credential_ref TEXT,            -- 凭据库里的键名，绝不存明文 key
  enabled        INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS model (
  id             INTEGER PRIMARY KEY,
  connection_id  INTEGER NOT NULL REFERENCES connection(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,                         -- 显示名
  model_id       TEXT NOT NULL,                         -- 传给 API 的 model 字段
  model_version  TEXT,                                  -- 精确到小版本，进参数快照（AR-10）
  kind           TEXT NOT NULL,                         -- llm/image/video（领域层校验，不用 CHECK）
  -- 能力矩阵：主体进 JSON —— 加能力零迁移（AR-4/AR-5）
  -- {
  --   from_text, from_image, with_audio, audio_ref, audio_driven,
  --   max_duration, resolutions, fps,
  --   extra_schema: { ... }   // 供应商专属参数，UI 动态渲染
  -- }
  capability_json TEXT NOT NULL DEFAULT '{}',
  -- 计价（稳定字段，留列，便于聚合查询）
  pricing_unit   TEXT,
  price          REAL NOT NULL DEFAULT 0,               -- 0 即"免费模型"（AR-3）
  currency       TEXT NOT NULL DEFAULT 'CNY',
  enabled        INTEGER NOT NULL DEFAULT 1,
  UNIQUE (connection_id, model_id)
);

-- 环节默认模型：用户定，工具不选（AR-6/AR-7）
CREATE TABLE IF NOT EXISTS route (
  scope    TEXT PRIMARY KEY,      -- script / storyboard / anchor / frame / video / …（领域层注册表）
  model_id INTEGER REFERENCES model(id) ON DELETE SET NULL
);

-- ------------------------------------------------------------
-- 3. 编号序列（永不扫盘、永不复用）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS seq (
  scope      TEXT    NOT NULL,             -- 目前只有 'shot'
  episode_id INTEGER NOT NULL DEFAULT 0,
  next_val   INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (scope, episode_id)
);

-- 版本号序列：按"主体"分配，删除后也不复用
-- 服务两类主体：媒体候选（candidate）与拆镜方案（split_plan）
CREATE TABLE IF NOT EXISTS subject_seq (
  subject_type TEXT    NOT NULL,
  subject_id   INTEGER NOT NULL,
  next_val     INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (subject_type, subject_id)
);

-- ------------------------------------------------------------
-- 4. 集 · 段落
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS episode (
  id             INTEGER PRIMARY KEY,
  ep_code        TEXT NOT NULL UNIQUE,                 -- ep01
  order_idx      INTEGER NOT NULL,
  state          TEXT NOT NULL DEFAULT 'E0',           -- E0..E5，领域层校验
  subtitle_state TEXT NOT NULL DEFAULT 'C0',           -- C0..C4，领域层校验
  art_version    INTEGER NOT NULL DEFAULT 0,           -- 产物版本号
  stale_reason_json TEXT,                              -- 产物过期原因清单
  created_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS segment (
  id           INTEGER PRIMARY KEY,
  episode_id   INTEGER NOT NULL REFERENCES episode(id) ON DELETE CASCADE,
  scene_no     INTEGER NOT NULL,
  order_idx    INTEGER NOT NULL,
  text         TEXT NOT NULL,
  start_offset INTEGER,                                -- 在剧本 md 中的字符位置
  end_offset   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_segment_ep ON segment(episode_id, order_idx);

-- 拆镜方案：**集级**，一份方案 = 这一集的一整版分镜（用户定：不满意就整版返工）
--   产物是「一组结构化镜头行」，不是媒体文件 → 独立成表，塞进 candidate 会带一片 NULL
--   **不落镜头表**：只有人确认后才建 shot（规则：AI 产出不直接落库）
CREATE TABLE IF NOT EXISTS split_plan (
  id            INTEGER PRIMARY KEY,
  episode_id    INTEGER NOT NULL REFERENCES episode(id) ON DELETE CASCADE,
  version       INTEGER NOT NULL,                     -- 1 → 第 1 版，永不复用
  rows_json     TEXT NOT NULL,                        -- [{shotSize,duration,dialogue,prompt,scene}]
  prompt_json   TEXT,                                 -- 生成时的提示词快照（规则可改，要能追溯）
  model         TEXT,                                 -- 用的模型（deepseek-chat / qwen2.5:14b …）
  source_kind   TEXT NOT NULL DEFAULT 'api',          -- api / local（免费本地端点也走 api 协议）
  tokens_in     INTEGER,
  tokens_out    INTEGER,
  elapsed_ms    INTEGER,
  state         TEXT NOT NULL DEFAULT 'draft',        -- draft / adopted / archived
  source_hash   TEXT,                                 -- 基于哪一份原文（segment 的 content_hash 汇总）
  created_at    INTEGER NOT NULL,
  UNIQUE (episode_id, version)
);
CREATE INDEX IF NOT EXISTS idx_plan_ep ON split_plan(episode_id, version);
-- 一行方案（落成镜头后写回"这行已被采纳"，避免重复入库）
CREATE TABLE IF NOT EXISTS split_plan_row (
  id           INTEGER PRIMARY KEY,
  plan_id      INTEGER NOT NULL REFERENCES split_plan(id) ON DELETE CASCADE,
  row_idx      INTEGER NOT NULL,                      -- 方案里的第几行（0 基）
  state        TEXT NOT NULL DEFAULT 'pending',       -- pending / adopted / skipped
  shot_id      INTEGER REFERENCES shot(id) ON DELETE SET NULL,
  UNIQUE (plan_id, row_idx)
);

-- ------------------------------------------------------------
-- 5. 候选（图 / 视频 / 拆镜方案统一）
--    身份 = content_hash；rel_path 只是别名
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS candidate (
  id             INTEGER PRIMARY KEY,
  subject_type   TEXT NOT NULL,                        -- anchor / frame / video（领域层注册表）
                                                       -- 注意：不含 split_plan —— 方案形态不同，走 split_plan 表
  subject_id     INTEGER NOT NULL,                     -- anchor.id / shot.id
  version        INTEGER NOT NULL,                     -- 1 → v001
  content_hash   TEXT,                                 -- sha256
  rel_path       TEXT,                                 -- 相对路径（别名，可被用户改）
  status         TEXT NOT NULL DEFAULT 'ok',           -- ok / failed / discarded
  reject_reason  TEXT,                                 -- 弃因（谱系来源）
  params_json    TEXT,                                 -- 模型/seed/入参/模型版本/时间/source
  source         TEXT NOT NULL DEFAULT 'generated',    -- generated / imported
  cost           REAL NOT NULL DEFAULT 0,              -- imported 记 0（FR-10.3）
  created_at     INTEGER NOT NULL,
  UNIQUE (subject_type, subject_id, version)
);
CREATE INDEX IF NOT EXISTS idx_cand_subject ON candidate(subject_type, subject_id);
CREATE INDEX IF NOT EXISTS idx_cand_hash    ON candidate(content_hash);

-- ------------------------------------------------------------
-- 6. 镜头（S### = 身份，order_idx = 顺序）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shot (
  id                 INTEGER PRIMARY KEY,
  episode_id         INTEGER NOT NULL REFERENCES episode(id) ON DELETE CASCADE,
  code               TEXT NOT NULL,                    -- S001，永不重排/复用
  order_idx          INTEGER NOT NULL,                 -- 步长 10，插入取中间值
  scene_no           INTEGER NOT NULL,
  segment_id         INTEGER REFERENCES segment(id) ON DELETE SET NULL,
  shot_size          TEXT,                             -- 景别
  duration           REAL,                             -- 秒（拆镜时定死）
  prompt             TEXT,
  dialogue           TEXT,                             -- 台词（拆镜时定死）
  characters_json    TEXT,                             -- 人物
  scene_ref          TEXT,                             -- 场景
  props_json         TEXT,                             -- 道具
  voice_cfg_json     TEXT,                             -- 音色设定/覆盖 {source,description,sample_hash}
  state              TEXT NOT NULL DEFAULT 'S0',      -- S0..S15，只由 shotApi.transition 改
  chosen_candidate_id INTEGER REFERENCES candidate(id) ON DELETE SET NULL,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  UNIQUE (episode_id, code)
);
CREATE INDEX IF NOT EXISTS idx_shot_ep_order ON shot(episode_id, order_idx);
CREATE INDEX IF NOT EXISTS idx_shot_state    ON shot(episode_id, state);

-- ------------------------------------------------------------
-- 7. 视觉锚点（角色级参考图；不含声音）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS anchor (
  id                  INTEGER PRIMARY KEY,
  episode_id          INTEGER NOT NULL REFERENCES episode(id) ON DELETE CASCADE,
  kind                TEXT NOT NULL,                   -- character / scene / prop（领域层注册表）
  code                TEXT NOT NULL,                   -- C01 / P03 / I02
  alias               TEXT NOT NULL,                   -- 女主 / 废墟广场（可改）
  chosen_candidate_id INTEGER REFERENCES candidate(id) ON DELETE SET NULL,
  created_at          INTEGER NOT NULL,
  UNIQUE (episode_id, code)
);
CREATE INDEX IF NOT EXISTS idx_anchor_ep ON anchor(episode_id, kind);

-- ------------------------------------------------------------
-- 8. 角色音色（生成参数，不是锚点）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS voice_profile (
  id             INTEGER PRIMARY KEY,
  episode_id     INTEGER NOT NULL REFERENCES episode(id) ON DELETE CASCADE,
  character_code TEXT NOT NULL,                        -- C01
  description    TEXT,                                 -- 音色设定文本（拆镜产出）
  sample_path    TEXT,                                 -- 当前样本（可空）
  sample_hash    TEXT,
  updated_at     INTEGER NOT NULL,
  UNIQUE (episode_id, character_code)
);

-- ------------------------------------------------------------
-- 9. 文件索引（对账 / 抗改名，见 DR-1～DR-8）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS file_index (
  id               INTEGER PRIMARY KEY,
  content_hash     TEXT NOT NULL,
  rel_path         TEXT NOT NULL,                      -- 当前已知位置（别名）
  size             INTEGER,
  fingerprint_json TEXT,                               -- 时长/分辨率/pHash
  state            TEXT NOT NULL DEFAULT 'ok',         -- ok / missing / orphan / pending / conflict
  last_seen_at     INTEGER,
  UNIQUE (rel_path)
);
CREATE INDEX IF NOT EXISTS idx_file_hash  ON file_index(content_hash);
CREATE INDEX IF NOT EXISTS idx_file_state ON file_index(state);

-- ------------------------------------------------------------
-- 10. 变更日志（事务化 / 可回滚）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS change_log (
  id          INTEGER PRIMARY KEY,
  at          INTEGER NOT NULL,
  actor       TEXT NOT NULL,                           -- user / system / external
  op          TEXT NOT NULL,                           -- import/rename/choose/delete/regenerate
  entity      TEXT NOT NULL,
  entity_id   INTEGER,
  before_json TEXT,
  after_json  TEXT,
  note        TEXT
);
CREATE INDEX IF NOT EXISTS idx_log_at ON change_log(at);

-- ------------------------------------------------------------
-- 11. 标记（问题标记 ≠ 返工）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS mark (
  id         INTEGER PRIMARY KEY,
  shot_id    INTEGER NOT NULL REFERENCES shot(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,                            -- 越轴/动线跳/节奏拖/情绪断/穿模/其他
  state      TEXT NOT NULL DEFAULT 'open',             -- open / fixed
  note       TEXT,
  at_ms      INTEGER,                                  -- 在整集代理中的时间点
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mark_open ON mark(state, shot_id);

-- ------------------------------------------------------------
-- 12. 字幕（集级单轨，无版本号；状态在 episode.subtitle_state）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS subtitle_line (
  id         INTEGER PRIMARY KEY,
  episode_id INTEGER NOT NULL REFERENCES episode(id) ON DELETE CASCADE,
  order_idx  INTEGER NOT NULL,
  start_ms   INTEGER NOT NULL,
  end_ms     INTEGER NOT NULL,
  text       TEXT NOT NULL,
  shot_id    INTEGER REFERENCES shot(id) ON DELETE SET NULL,
  confirmed  INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sub_ep ON subtitle_line(episode_id, order_idx);

-- ------------------------------------------------------------
-- 13. 任务队列
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS task (
  id           INTEGER PRIMARY KEY,
  kind         TEXT NOT NULL,                          -- image / video（领域层注册表）
  model_id     INTEGER REFERENCES model(id) ON DELETE SET NULL,
  shot_id      INTEGER REFERENCES shot(id) ON DELETE CASCADE,
  anchor_id    INTEGER REFERENCES anchor(id) ON DELETE CASCADE,
  state        TEXT NOT NULL DEFAULT 'queued',         -- queued / running / done / failed / abandoned
  priority     INTEGER NOT NULL DEFAULT 0,             -- 1 = 优先（有人在等）
  remote_id    TEXT,                                   -- 远端任务 ID
  request_json TEXT,
  error_kind   TEXT,                                   -- retryable / needs_input / fatal
  error_msg    TEXT,
  retries      INTEGER NOT NULL DEFAULT 0,
  cost_est     REAL,
  cost_real    REAL,
  created_at   INTEGER NOT NULL,
  started_at   INTEGER,
  finished_at  INTEGER,
  candidate_id INTEGER REFERENCES candidate(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_task_pick ON task(state, priority DESC, id);

-- ------------------------------------------------------------
-- 14. 成本账本（镜头级 + 环节级）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cost_entry (
  id         INTEGER PRIMARY KEY,
  episode_id INTEGER REFERENCES episode(id) ON DELETE CASCADE,
  shot_id    INTEGER REFERENCES shot(id) ON DELETE SET NULL,
  stage      TEXT NOT NULL,                            -- script/storyboard/anchor/frame/video/subtitle/…
                                                       -- 领域层校验，不锁枚举（加环节零迁移）
  model_id   INTEGER REFERENCES model(id) ON DELETE SET NULL,
  task_id    INTEGER REFERENCES task(id) ON DELETE SET NULL,
  amount     REAL NOT NULL,
  currency   TEXT NOT NULL DEFAULT 'CNY',
  estimated  INTEGER NOT NULL DEFAULT 0,               -- 1=预估 0=实际
  at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cost_stage ON cost_entry(episode_id, stage);
CREATE INDEX IF NOT EXISTS idx_cost_shot  ON cost_entry(shot_id);

-- ------------------------------------------------------------
-- 15. 产物（交付层）
--     只记「交付类」产物：video / package / draft
--     proxy 是可再生的运行时数据 → 归 .cache/，不入此表
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS artifact (
  id                INTEGER PRIMARY KEY,
  episode_id        INTEGER NOT NULL REFERENCES episode(id) ON DELETE CASCADE,
  kind              TEXT NOT NULL,                     -- video / package / draft（领域层注册表）
  version           INTEGER NOT NULL,
  rel_path          TEXT,
  state             TEXT NOT NULL DEFAULT 'ok',         -- ok / stale
  stale_reason_json TEXT,
  built_at          INTEGER,
  UNIQUE (episode_id, kind, version)
);

-- ------------------------------------------------------------
-- 16. 运行时数据维护（工具自身产生的数据）
--     淘汰策略在 project.storage_policy_json，执行留痕在 maintenance_run
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS maintenance_run (
  id          INTEGER PRIMARY KEY,
  kind        TEXT NOT NULL,          -- cache_clean / log_rotate / trash_purge / vacuum / backup / migrate
  started_at  INTEGER NOT NULL,
  ended_at    INTEGER,
  freed_bytes INTEGER,
  ok          INTEGER NOT NULL DEFAULT 1,
  detail_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_maint_at ON maintenance_run(started_at);

-- ------------------------------------------------------------
-- 17. 视图
-- ------------------------------------------------------------

-- 镜头看板：一行一个镜头，带候选数、已选、成本、标记数
CREATE VIEW IF NOT EXISTS v_shot_board AS
SELECT
  s.id,
  s.code,
  s.order_idx,
  s.scene_no,
  s.shot_size,
  s.duration,
  s.state,
  (SELECT COUNT(*) FROM candidate c
     WHERE c.subject_type='video' AND c.subject_id=s.id AND c.status='ok') AS vid_ok,
  (SELECT COUNT(*) FROM candidate c
     WHERE c.subject_type='frame' AND c.subject_id=s.id AND c.status='ok') AS frame_ok,
  s.chosen_candidate_id IS NOT NULL                                        AS picked,
  (SELECT COALESCE(SUM(amount),0) FROM cost_entry ce
     WHERE ce.shot_id=s.id AND ce.estimated=0)                             AS cost,
  (SELECT COUNT(*) FROM mark m
     WHERE m.shot_id=s.id AND m.state='open')                              AS marks
FROM shot s;

-- 集进度：各状态镜头数 + 定稿率
CREATE VIEW IF NOT EXISTS v_episode_progress AS
SELECT
  e.id,
  e.ep_code,
  e.state,
  e.subtitle_state,
  COUNT(s.id)                                                              AS total,
  SUM(CASE WHEN s.state IN ('S13','S14') THEN 1 ELSE 0 END)                AS locked,
  SUM(CASE WHEN s.state = 'S12'           THEN 1 ELSE 0 END)               AS to_review,
  SUM(CASE WHEN s.state IN ('S9','S10')   THEN 1 ELSE 0 END)               AS running,
  SUM(CASE WHEN s.state = 'S11'           THEN 1 ELSE 0 END)               AS failed,
  SUM(CASE WHEN s.state = 'S15'           THEN 1 ELSE 0 END)               AS redo,
  CASE WHEN COUNT(s.id)=0 THEN 0
       ELSE ROUND(1.0*SUM(CASE WHEN s.state IN ('S13','S14') THEN 1 ELSE 0 END)/COUNT(s.id),4)
  END                                                                      AS lock_ratio
FROM episode e
LEFT JOIN shot s ON s.episode_id = e.id
GROUP BY e.id;

-- 环节成本：钱花在哪一步
CREATE VIEW IF NOT EXISTS v_cost_by_stage AS
SELECT episode_id, stage,
       COALESCE(SUM(CASE WHEN estimated=1 THEN amount END),0) AS est,
       COALESCE(SUM(CASE WHEN estimated=0 THEN amount END),0) AS real
FROM cost_entry
GROUP BY episode_id, stage;

-- ------------------------------------------------------------
-- 18. 种子数据
-- ------------------------------------------------------------
INSERT OR IGNORE INTO meta(key,value) VALUES ('schema_version','1');

INSERT OR IGNORE INTO project(id,name,created_at)
VALUES (1,'未命名项目', CAST(strftime('%s','now') AS INTEGER)*1000);

INSERT OR IGNORE INTO seq(scope,episode_id,next_val) VALUES ('shot',0,1);
