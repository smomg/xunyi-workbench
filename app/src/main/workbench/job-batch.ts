/**
 * 任务层拆批的批次号 —— 一张图一个任务（问题 6/8）只共享这一个字符串。
 *
 * 为什么单独一个文件：资产出图、分镜出图、批量出图都要给「同一批任务」一个
 * 可追溯的 `batchGroupId`；任务中心的「按批次看整批」只认快照里的这个字段，
 * 不另建批次表（任务仍然是 `doc_job` 的唯一事实来源）。
 */

import { randomUUID } from 'node:crypto'

/**
 * 新批次号：`BG-<时间36进制>-<6位随机>`。
 * 只用于展示与筛选，不参与调度；同一批任务在创建时共享同一个值。
 */
export function newBatchGroupId(): string {
  return `BG-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`
}
