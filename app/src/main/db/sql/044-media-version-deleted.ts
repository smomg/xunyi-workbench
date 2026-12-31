/**
 * 迁移 44：删除语义统一 —— `deleted_at` 成为媒体版本的唯一删除标记（设计 §2 D2 / §4 第 1 步）。
 *
 * 现状是四套删除语义并存（D2）：`doc_media_version` 只靠 `review_status='deleted'`，
 * 而 `doc_media_file` / 资产主体用 `deleted_at`。这次把版本也补上 `deleted_at`：
 *
 *   ① `deleted_at INTEGER`           —— 删除时间（ms）。NULL = 未删除，查询一律按它过滤。
 *   ② `deleted_prev_status TEXT`     —— 删除前的审核状态；恢复时原样写回，
 *                                       所以恢复不会把已删版本自动变成候选。
 *
 * 回填规则（任务书逐条对应，不按 is_default 猜）：
 *   · 现有 `review_status='deleted'` 的行 → `deleted_at = now`
 *   · 删除前状态无法从库里得知（旧代码只写了 deleted），按默认取：
 *       图片 → candidate；视频 → pending_review
 *   · `review_status` 保持 `deleted` 不变 —— 迁移只补标记，不改历史事实
 *
 * 不建索引：文档没有要求，alive 查询继续走已有的 (asset_type, asset_biz_id) 索引。
 */
export const SQL_044_MEDIA_VERSION_DELETED = `
-- ------------------------------------------------------------
-- 1. 两个新列（都可空：未删除 / 迁移前无记录）
-- ------------------------------------------------------------
ALTER TABLE doc_media_version ADD COLUMN deleted_at INTEGER;
ALTER TABLE doc_media_version ADD COLUMN deleted_prev_status TEXT;

-- ------------------------------------------------------------
-- 2. 回填：review_status='deleted' → deleted_at + 删除前状态
--    时间与其它迁移一致用毫秒（strftime('%s') 是秒）
-- ------------------------------------------------------------
UPDATE doc_media_version
   SET deleted_at = CAST(strftime('%s','now') AS INTEGER) * 1000,
       deleted_prev_status = CASE
         WHEN media_kind = 'video' THEN 'pending_review'
         ELSE 'candidate'
       END
 WHERE review_status = 'deleted';
`
