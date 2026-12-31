/**
 * 迁移 54（E-32）：可读 ID 统一发号表 `readable_id`。
 *
 * 背景：MV_ / JOB_ / RES_ / EXP_ / IMG_ / VID_ / AUD_ / OTH_ / VR_ / REF_
 * 原先各自在 9 个文件里复制"扫全表取 max+1"。`max+1` 在删掉最高号后会复用，
 * 也不并发安全。这里改为独立序列表：
 *
 *   readable_id(prefix TEXT PRIMARY KEY, next_val INTEGER NOT NULL)
 *
 * 为什么不用 `subject_seq`：
 *   `subject_seq` 的语义是"每个主体一条版本序列"（subject_type + subject_id），
 *   可读 ID 的序列键是**前缀**，不绑定主体；用它需要为每个前缀伪造 subject 行，
 *   反而把两套语义混在一起。独立表更直接，且一张表就能覆盖所有 ID 类型。
 *
 * 发号规则（见 domain/readable-id.ts）：同一事务内 UPSERT next_val+1 后返回，
 * 删除数据不会回退；迁移时按现有全部业务表回填 next = max(号)+1，避免撞号。
 *
 * 回填用 GLOB 'PREFIX_[0-9]*' + CAST(substr(...))：只认"前缀_数字"形态，
 * 手写测试 ID（如 JOB_A15_... / MV_TEST_1）不会被当成序号。
 */
export const SQL_054_READABLE_ID = `
CREATE TABLE IF NOT EXISTS readable_id (
  prefix   TEXT PRIMARY KEY,
  next_val INTEGER NOT NULL
);

INSERT INTO readable_id(prefix, next_val)
VALUES
  ('MV',  COALESCE((SELECT MAX(CAST(substr(biz_id, 4) AS INTEGER)) FROM doc_media_version WHERE biz_id GLOB 'MV_[0-9]*'), 0) + 1),
  ('JOB', COALESCE((SELECT MAX(CAST(substr(biz_id, 5) AS INTEGER)) FROM doc_job            WHERE biz_id GLOB 'JOB_[0-9]*'), 0) + 1),
  ('RES', COALESCE((SELECT MAX(CAST(substr(biz_id, 5) AS INTEGER)) FROM doc_job_result     WHERE biz_id GLOB 'RES_[0-9]*'), 0) + 1),
  ('EXP', COALESCE((SELECT MAX(CAST(substr(biz_id, 5) AS INTEGER)) FROM doc_export         WHERE biz_id GLOB 'EXP_[0-9]*'), 0) + 1),
  ('IMG', COALESCE((SELECT MAX(CAST(substr(biz_id, 5) AS INTEGER)) FROM doc_media_file     WHERE biz_id GLOB 'IMG_[0-9]*'), 0) + 1),
  ('VID', COALESCE((SELECT MAX(CAST(substr(biz_id, 5) AS INTEGER)) FROM doc_media_file     WHERE biz_id GLOB 'VID_[0-9]*'), 0) + 1),
  ('AUD', COALESCE((SELECT MAX(CAST(substr(biz_id, 5) AS INTEGER)) FROM doc_media_file     WHERE biz_id GLOB 'AUD_[0-9]*'), 0) + 1),
  ('OTH', COALESCE((SELECT MAX(CAST(substr(biz_id, 5) AS INTEGER)) FROM doc_media_file     WHERE biz_id GLOB 'OTH_[0-9]*'), 0) + 1),
  ('VR',  COALESCE((SELECT MAX(CAST(substr(biz_id, 4) AS INTEGER)) FROM doc_voice_reference WHERE biz_id GLOB 'VR_[0-9]*'), 0) + 1),
  ('REF', COALESCE((SELECT MAX(CAST(substr(biz_id, 5) AS INTEGER)) FROM doc_shot_ref      WHERE biz_id GLOB 'REF_[0-9]*'), 0) + 1);
`
