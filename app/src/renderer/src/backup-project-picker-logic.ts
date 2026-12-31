/**
 * U14-13 · 备份项目选择窗的纯筛选逻辑（无 React / fs / db 依赖，可直接单测）。
 */

export interface BackupProjectLike {
  name: string
  path: string
}

/** 按项目名称或路径过滤；关键词忽略大小写与首尾空白；空关键词返回全部 */
export function filterBackupProjects<T extends BackupProjectLike>(
  projects: readonly T[],
  keyword: string,
): T[] {
  const q = keyword.trim().toLowerCase()
  if (!q) return [...projects]
  return projects.filter(
    (p) => p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q),
  )
}
