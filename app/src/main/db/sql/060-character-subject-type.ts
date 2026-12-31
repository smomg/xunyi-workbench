/**
 * 迁移 60：角色主体类型 `doc_character.subject_type`（C4）。
 *
 * 背景：角色 / 场景 / 道具共用同一套锚点话术时，非人角色（动物、物体）也会被要求
 * 「同一张脸 / 同一发型 / 同一服装 / 同一身高」。用显式的主体类型区分锚点一致性话术：
 *   · human   人，沿用人类专用话术（旧数据的默认值）；
 *   · animal  动物，同一物种 / 毛色 / 花纹 / 体型 / 配饰位置；
 *   · object  物体，同一外形轮廓 / 材质 / 尺寸 / 配饰 / 状态。
 * 旧数据统一为 human，不拆旧字段；值域由领域层（导入校验 / 规范校验器）校验，不建 CHECK。
 */
export const SQL_060_CHARACTER_SUBJECT_TYPE = `
ALTER TABLE doc_character ADD COLUMN subject_type TEXT NOT NULL DEFAULT 'human';
`
