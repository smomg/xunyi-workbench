/**
 * 迁移 32：UI-08 场次名称。
 *
 * `doc_scene_occurrence` 原来没有名称列，界面把「场次名称」写进
 * location_description；现在单独增 `name TEXT`，地点描述保留原义。
 *
 * 回填规则（老库一次性补齐，新写入没有 name 时也按同一规则）：
 *   name = COALESCE(location_description, '场次 ' || COALESCE(scene_number, id))
 *
 * 只在场次表增列，不改其它表；可演进的文本列，按项目约定不设 NOT NULL / CHECK。
 */
export const SQL_032_SCENE_NAME = `
ALTER TABLE doc_scene_occurrence ADD COLUMN name TEXT;

UPDATE doc_scene_occurrence
SET name = COALESCE(location_description, '场次 ' || COALESCE(scene_number, id));
`
