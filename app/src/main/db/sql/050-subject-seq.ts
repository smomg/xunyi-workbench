/**
 * 迁移 50：E-33 + E-08 —— subject_seq 键类型改为 TEXT，并给新版本主体补序列起点。
 *
 * 背景：
 *   · 001 DDL 把 `subject_seq.subject_id` 声明成 INTEGER，但 R-046 的
 *     `doc_version` / `media_version` 序列键是 `character:CHAR_001`、
 *     `shot:EP001_SH001:image` 这样的字符串；042 也按字符串写入。
 *     SQLite 靠列亲和性把「能转成整数的字符串」转成整数、其余原样存 TEXT，
 *     声明类型与真实取值不一致（导出/迁移工具会误判）。
 *   · E-08 把 bible / script_version / artifact 三个 `MAX(version)+1` 收口到 subject_seq，
 *     升级库必须从既有最大号 +1 继续，否则会与历史版本号撞车（UNIQUE / 文件名复用）。
 *
 * 做四件事：
 *   ① 重建 `subject_seq(subject_id TEXT)`，原样搬数据（`CAST(... AS TEXT)`）；
 *   ② bible          → subject_id='project'，next = MAX(version)+1；
 *   ③ script_version → subject_id=<episode.id>，next = COALESCE(script_version,0)+1；
 *   ④ artifact       → subject_id='<episode_id>:<kind>'，next = MAX(version)+1。
 * 没有历史行时不写序列 —— `allocVersion()` 默认从 1 起。
 *
 * 回滚/备份：迁移框架对 >=44 的迁移先在 `<工程>/.backup/` 复制 project.db
 * （保留最近 3 份）；本迁移失败整体回滚。SQLite 不支持原地改列类型，
 * 所以重建表是唯一路径；如需回退，用迁移前备份恢复，不提供反向迁移。
 *
 * `subject_seq` 没有被任何表外键引用，因此无需 disableForeignKeys。
 */
export const SQL_050_SUBJECT_SEQ_TEXT = `
-- ------------------------------------------------------------
-- 1. 重建为 TEXT 键（保留全部序列行；CAST 让历史整数键也落到文本域）
-- ------------------------------------------------------------
CREATE TABLE subject_seq_text (
  subject_type TEXT    NOT NULL,
  subject_id   TEXT    NOT NULL,
  next_val     INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (subject_type, subject_id)
);
INSERT INTO subject_seq_text(subject_type, subject_id, next_val)
SELECT subject_type, CAST(subject_id AS TEXT), next_val FROM subject_seq;
DROP TABLE subject_seq;
ALTER TABLE subject_seq_text RENAME TO subject_seq;

-- ------------------------------------------------------------
-- 2. E-08：bible 序列起点
-- ------------------------------------------------------------
INSERT INTO subject_seq(subject_type, subject_id, next_val)
SELECT 'bible', 'project', MAX(version) + 1
FROM bible
HAVING COUNT(*) > 0;

-- ------------------------------------------------------------
-- 3. E-08：剧本版本序列起点（按集；没写过剧本的集不占号）
-- ------------------------------------------------------------
INSERT INTO subject_seq(subject_type, subject_id, next_val)
SELECT 'script_version', CAST(id AS TEXT), COALESCE(script_version, 0) + 1
FROM episode
WHERE COALESCE(script_version, 0) > 0;

-- ------------------------------------------------------------
-- 4. E-08：产物版本序列起点（按 (episode, kind)，与 UNIQUE 同粒度）
-- ------------------------------------------------------------
INSERT INTO subject_seq(subject_type, subject_id, next_val)
SELECT 'artifact', CAST(episode_id AS TEXT) || ':' || kind, MAX(version) + 1
FROM artifact
GROUP BY episode_id, kind;
`
