/**
 * 项目内固定目录名 / 默认路径（渲染层与主进程共用）。
 *
 * 目录本身由主进程 `main/project/layout.ts`（`PROJECT_DIRS`）创建；
 * 这里只提供**名字**和**拼给人看的绝对路径**，供需在界面上显示默认值、
 * 或把默认路径交给目录选择对话框。渲染层不在这里读写文件（Renderer 不碰 fs）。
 */

/** 交付产物（与 layout.ts 的 EXPORTS_ROOT 一致） */
export const EXPORTS_DIR = 'exports'
/** 项目备份快照（与 layout.ts 的 BACKUPS_ROOT 一致） */
export const BACKUPS_DIR = 'backups'
/** 项目级日志（与 layout.ts 的 LOGS_ROOT 一致） */
export const LOGS_DIR = 'logs'

/**
 * 把项目根与项目内相对目录拼成绝对路径。
 *
 * 只做字符串拼接：Windows 根（含反斜杠 / 盘符）用反斜杠，其余用斜杠；
 * 空根或空相对目录返回空串（调用方据此显示「未选择」而不是编一个路径）。
 */
export function projectDirOf(root: string, rel: string): string {
  const base = String(root ?? '').trim().replace(/[\\/]+$/, '')
  const part = String(rel ?? '')
    .trim()
    .replace(/^[\\/]+/, '')
    .replace(/[\\/]+/g, '/')
  if (!base || !part) return ''
  const sep = base.includes('\\') || /^[A-Za-z]:/.test(base) ? '\\' : '/'
  return base + sep + part.split('/').join(sep)
}
