/**
 * 迁移 37 —— 项目注册表记录工程身份 `entity_id`（全局 `app.db`，不是工程库 `project.db`）。
 *
 * 工程身份是根 `manifest.json` 的 `entityId`（与路径无关）。注册表原本只记路径，
 * 于是「重新定位」（UI-02 §8.6）没有可比对的旧身份；补这一列后，
 * 新位置必须与旧记录的 entityId 一致才允许改路径 —— 不靠文件夹名判断身份。
 *
 * 注意：这是 **app.db** 的迁移，由 `db/app-migrations.ts` 执行。
 */
export const SQL_037_REGISTRY_ENTITY = `
ALTER TABLE project_registry ADD COLUMN entity_id TEXT;
`
