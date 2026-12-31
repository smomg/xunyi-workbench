/**
 * 迁移 31：UI-12 交付中心 —— 交付名称、跳过计数、逐条版本快照。
 *
 * 交付记录必须能证明「当时交付的是哪一版」：
 *   doc_export_item 增 asset_type / asset_biz_id / src_file_name / content_hash，
 *   与已有 version_biz_id 一起构成版本快照；后续换默认、删素材都不影响历史记录。
 *   doc_export 增 package_name（交付名称）与 skipped（跳过条数），
 *   记录页不用再逐条数明细。
 *
 * 都是可演进的文本/整数列，按项目约定不设 CHECK。
 */
export const SQL_031_DELIVERY = `
ALTER TABLE doc_export ADD COLUMN package_name TEXT;
ALTER TABLE doc_export ADD COLUMN skipped INTEGER NOT NULL DEFAULT 0;

ALTER TABLE doc_export_item ADD COLUMN asset_type TEXT;
ALTER TABLE doc_export_item ADD COLUMN asset_biz_id TEXT;
ALTER TABLE doc_export_item ADD COLUMN src_file_name TEXT;
ALTER TABLE doc_export_item ADD COLUMN content_hash TEXT;
`
