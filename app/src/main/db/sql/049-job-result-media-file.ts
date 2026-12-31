/**
 * 迁移 49：任务结果与媒体文件身份关联（`doc_job_result.media_file_biz_id`）。
 *
 * 背景：结果行原来只有 `local_path`（路径别名），要反查「这条结果对应哪个文件」
 * 只能按 `local_path = rel_path` 匹配，违反架构守则 4（路径不是身份）。
 * 迁移 48 已保证 `doc_media_file(sha256)` 唯一，文件身份稳定，这里补一列直接引用。
 *
 * 回填：`local_path = rel_path` 且**唯一匹配**一个 `doc_media_file` 才写；
 * 匹配不到 / 有歧义一律保持 NULL（过渡期由代码回退按路径找）。
 *
 * 不改 `local_path` 列：它仍是下载记录的路径别名，历史与断点续传都依赖它。
 * 新下载 / 保存结果由代码写入 `media_file_biz_id`；索引供来源反查使用。
 */
export const SQL_049_JOB_RESULT_MEDIA_FILE = `
-- ------------------------------------------------------------
-- 1. 新列（可空：历史结果可能匹配不到文件，或本来就是未下载）
-- ------------------------------------------------------------
ALTER TABLE doc_job_result ADD COLUMN media_file_biz_id TEXT;

-- ------------------------------------------------------------
-- 2. 回填：local_path = rel_path 且唯一匹配才写；匹配不到 / 歧义保持 NULL
--    （rel_path 本身有 UNIQUE，COUNT=1 是防御性写法，不猜多行选哪条）
-- ------------------------------------------------------------
UPDATE doc_job_result
   SET media_file_biz_id = (
         SELECT f.biz_id FROM doc_media_file f WHERE f.rel_path = doc_job_result.local_path
       )
 WHERE local_path IS NOT NULL
   AND local_path <> ''
   AND (SELECT COUNT(*) FROM doc_media_file f WHERE f.rel_path = doc_job_result.local_path) = 1;

-- ------------------------------------------------------------
-- 3. 来源反查索引：文件 → 任务结果
-- ------------------------------------------------------------
CREATE INDEX IF NOT EXISTS doc_job_result_media_file_idx
  ON doc_job_result(media_file_biz_id);
`
