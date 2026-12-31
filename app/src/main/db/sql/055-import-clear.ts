/**
 * 迁移 55（E-34）：交换格式 `operation: clear` 的批次标记。
 *
 * 清空操作与普通导入共用 `doc_import_package` / `doc_import_record`：
 *   operation         import（默认）| clear
 *   clear_scope_json  清空范围（types / ids），预览时落库，提交时只按它执行
 *
 * 单独存列而不是塞进 summary_json：commit 要据此分支，且这是一次性裁决字段，
 * 不该和统计数字混在一起。
 */
export const SQL_055_IMPORT_CLEAR = `
ALTER TABLE doc_import_package ADD COLUMN operation TEXT NOT NULL DEFAULT 'import';
ALTER TABLE doc_import_package ADD COLUMN clear_scope_json TEXT;
`
