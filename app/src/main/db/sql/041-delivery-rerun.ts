/**
 * 迁移 41：交付中心「再次交付 / 只重试失败项」所需的配置快照（UI-12 §13.5）。
 *
 * 历史记录之前只存了 scope / content / version_mode / target_dir —— 不足以还原
 * 「当时选的是哪些分集 / 镜头 / 手动版本 / 其他媒体」。这里补上这些原始选择，
 * 再次交付时先载入它们重新预检，用户确认后才执行（不直接导出）。
 *
 * `total_bytes` 存预检的预计总大小；`retry_of_export_id` 让「只重试失败项」的
 * 新记录能指回原记录（原记录保持不动）。
 *
 * 都是可演进的文本 / 整数列，按项目约定不设 CHECK。
 */
export const SQL_041_DELIVERY_RERUN = `
ALTER TABLE doc_export ADD COLUMN episode_biz_id TEXT;
ALTER TABLE doc_export ADD COLUMN shot_biz_ids TEXT;
ALTER TABLE doc_export ADD COLUMN manual_versions TEXT;
ALTER TABLE doc_export ADD COLUMN other_media_ids TEXT;
ALTER TABLE doc_export ADD COLUMN total_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE doc_export ADD COLUMN retry_of_export_id INTEGER;
`
