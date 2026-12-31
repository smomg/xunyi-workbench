/**
 * 迁移 40：素材「显示名称」（UI-11 §14）。
 *
 * 重命名只改软件里的显示名称，**不改物理文件名、不改 rel_path、不改素材 ID、
 * 不改引用关系**。原始文件名留在 `file_name`，界面两个都展示。
 *
 * 只加列，可空；空 = 还没改过名，显示名称回退到 `file_name`。
 *
 * 注意：迁移 39 被其它窗口的「镜头引用」功能占用，本迁移顺延到 40。
 */
export const SQL_040_MEDIA_DISPLAY_NAME = `
ALTER TABLE doc_media_file ADD COLUMN display_name TEXT;
`
