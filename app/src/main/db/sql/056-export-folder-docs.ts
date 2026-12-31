/**
 * 迁移 56：交付文件夹名称 + 项目资料类型 / 格式（U12-07 / U12-08）。
 *
 * - `folder_names`：交付包顶层文件夹名称的 JSON（只存用户改过的项）；NULL = 默认名称。
 * - `doc_kinds`：项目资料分类型勾选（projectInfo / script / shots / characters / scenes / props）；
 *   NULL = 全部类型（兼容旧记录）。
 * - `doc_format`：项目资料格式（markdown / json / csvMarkdown）；NULL = csvMarkdown（旧行为）。
 *
 * 三列都允许 NULL，读取时回落到默认值；不回写、不改变历史交付包里的文件。
 * 状态列仍是文本枚举（会演进），这里不建 CHECK。
 */
export const SQL_056_EXPORT_FOLDER_DOCS = `
ALTER TABLE doc_export ADD COLUMN folder_names TEXT;
ALTER TABLE doc_export ADD COLUMN doc_kinds TEXT;
ALTER TABLE doc_export ADD COLUMN doc_format TEXT;
`
