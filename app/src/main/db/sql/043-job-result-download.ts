/**
 * 迁移 43：任务结果下载进度与断点续传（8.6「保存下载进度」/ 8.7「使用临时文件」）。
 *
 * 只加两列，不改既有语义：
 *   bytes_downloaded  已写入 `.part` 的字节数（每 ≥1MB 更新一次；失败时保留）
 *   temp_rel_path     未完成下载的临时文件（工程内相对路径，形如
 *                     `media/images/shots/IMG_000001.png.part`）；成功后清空
 *
 * 不新增状态值：文件状态仍由 `file_status`（R-004）表达。
 */
export const SQL_043_JOB_RESULT_DOWNLOAD = `
ALTER TABLE doc_job_result ADD COLUMN bytes_downloaded INTEGER DEFAULT 0;
ALTER TABLE doc_job_result ADD COLUMN temp_rel_path TEXT;
`
