/**
 * 迁移 36 —— 项目注册表增加封面路径（全局 `app.db`，不是工程库 `project.db`）。
 *
 * 封面文件放在工程目录里（`<工程>/cover/cover.<ext>`），注册表只记相对路径；
 * 这样项目目录被整体搬走 / 备份时封面跟着走，注册表也不必存绝对路径。
 *
 * 注意：这是 **app.db** 的迁移，由 `db/app-migrations.ts` 执行；
 * `db/migrations.ts`（工程库 1–35）不包含它。
 */
export const SQL_036_PROJECT_COVER = `
ALTER TABLE project_registry ADD COLUMN cover_rel_path TEXT;
`
