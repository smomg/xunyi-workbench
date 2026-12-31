/**
 * 迁移 51：交付命名规则 + 中断续跑标记（U12-02 / U12-03）。
 *
 * `naming_mode`：交付文件命名规则 —— `unified`（默认，统一交付命名
 *   `EP01_SC01_SH001_IMAGE_V01.ext`）/ `original`（保留原始文件名）。
 *   再次交付 / 续跑要能还原当时的规则，所以写进记录而不是只留在界面状态里。
 *
 * 状态列 `doc_export.status` 是文本、不设 CHECK（项目约定：会演进的枚举放领域层），
 * 因此新增的 `queued / interrupted` 不需要改表结构；这里只补命名规则列。
 *
 * 老记录没有该列（NULL）→ 读取时按 `unified` 兜底，不写回、不改历史包。
 */
export const SQL_051_EXPORT_NAMING = `
ALTER TABLE doc_export ADD COLUMN naming_mode TEXT;
`
