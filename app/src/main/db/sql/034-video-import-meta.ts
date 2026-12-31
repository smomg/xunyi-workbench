/**
 * 迁移 34：外部视频导入（功能设计 9.6）需要记录「能读到时的时长 / 分辨率」。
 *
 * 这三项是**物理文件属性**，不是版本属性：
 *   · 同一份文件被多处引用时，规格不会因为版本不同而变化；
 *   · 生成结果继续存在 `doc_job_result` 上（服务商返回的规格），不搬过来；
 *   · 外部导入没有任务、没有 `doc_job_result`，所以落在这里。
 *
 * 三列可空：本机没有 ffprobe 或读不出来时保持 NULL —— **不得伪造**。
 * 只加列，不重建表，不需要关外键。
 */
export const SQL_034_VIDEO_IMPORT_META = `
ALTER TABLE doc_media_file ADD COLUMN duration_sec REAL;
ALTER TABLE doc_media_file ADD COLUMN width INTEGER;
ALTER TABLE doc_media_file ADD COLUMN height INTEGER;
`
