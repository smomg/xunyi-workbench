/**
 * 迁移 35：角色音色参考（功能设计 6.5 / 9.7）。
 *
 * 一张小表，不并入视觉锚点（架构守则：复用只看产物形态是否相同）。
 *   · 一个角色最多一条音色参考（`character_biz_id` UNIQUE）；
 *   · 只记「参考哪个媒体文件」，文件本身仍由 `doc_media_file` 管；
 *   · 音频文件复制到 `media/audio/<filename>`（不移动、不转码）。
 *
 * 不做音频生成 / 剪辑 / 同步编辑：这里只是可选参考输入。
 */
export const SQL_035_VOICE_REFERENCE = `
CREATE TABLE IF NOT EXISTS doc_voice_reference (
  id                INTEGER PRIMARY KEY,
  biz_id            TEXT UNIQUE,
  character_biz_id  TEXT NOT NULL UNIQUE,
  media_file_biz_id TEXT NOT NULL,
  note              TEXT,
  created_at        INTEGER
);
`
