/**
 * 迁移 59：道具画面人物显式声明 `doc_prop.contains_person`（B1 方案 A）。
 *
 * 背景：以前只能靠道具名称 / 类别里的「照片、相册、海报…」猜画面里有没有人。
 * 现在由资料显式声明：
 *   · none      画面不出现人物，不应有 asset_reference；
 *   · unnamed   画面里有无法立项的无名人物，不要求 asset_reference；
 *   · character 画面里出现已建角色，必须存在该道具的 asset_reference。
 * 旧数据（迁移前）统一为空字符串，表示「未声明」，继续走原来的名称兜底逻辑。
 * 不拆旧字段：category / notes / asset_reference 保持原样。值域由领域层校验，不建 CHECK。
 */
export const SQL_059_PROP_CONTAINS_PERSON = `
ALTER TABLE doc_prop ADD COLUMN contains_person TEXT NOT NULL DEFAULT '';
`
