/**
 * 迁移 53：外部工具名（B-22 / UI-07 §15.4）。
 *
 * 用户从外部 AI 工具导入图片时，可主动填写工具名（如「Midjourney」「即梦」）。
 * 它只是**来源记录**，不参与身份（身份仍是 sha256），不改 rel_path / 文件名。
 * 可空：生成图为 null；用户没填也为 null。
 *
 * 号段：工程库 1–199，52 已用（E-06 音色），本迁移从 53 起。
 */
export const SQL_053_MEDIA_SOURCE_TOOL = `
ALTER TABLE doc_media_file ADD COLUMN source_tool TEXT;
`
