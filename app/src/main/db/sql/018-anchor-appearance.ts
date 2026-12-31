/**
 * 迁移 18：锚点「外观设定」结构化槽位。
 *
 * `anchor.appearance_json` —— 六个槽位（形体 / 头部 / 毛发 / 服饰 / 标志物 / 神态），
 * 形态多变、会演进，按项目约定放 JSON 不占列。旧数据默认 `{}`（等于没填，提示词里整行省略）。
 *
 * 与 `desc` 的分工：desc 来自剧本/资产（只读），appearance 是用户补的设定（可编辑）。
 */
export const SQL_018_ANCHOR_APPEARANCE = `ALTER TABLE anchor ADD COLUMN appearance_json TEXT NOT NULL DEFAULT '{}';
`
