/**
 * 我的项目列表的归档可见性（UI-02 §11.1）。
 *
 * 归档 = 「从日常工作入口隐藏，保留历史」（总体设计），**不是删除**：
 * 注册表里的记录、磁盘上的文件都还在，只是列表默认不显示。
 * 抽成纯函数，界面与自检共用同一份判断 —— 避免「测试过了、界面没过滤」。
 */

/** 默认排除已归档；`showArchived` 打开时原样返回（保持调用方给的顺序） */
export function filterArchived<T extends { archived: boolean }>(
  rows: readonly T[],
  showArchived: boolean,
): T[] {
  return showArchived ? [...rows] : rows.filter((r) => !r.archived)
}
