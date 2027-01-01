/**
 * 下载前的磁盘空间检查 —— 《总体设计》4.4「空间不足时暂停下载」+
 * E12 第六轮表 3 `DISK_FULL | 磁盘空间不足 | 暂停下载`。
 *
 * 规则（任务书）：
 *   · 下载前检查目标盘剩余空间（Node `fs.statfs`）；
 *   · 留 100MB 余量；
 *   · **拿不到容量时跳过检查、不报错** —— 不能因为算不出空间就把结果判坏。
 *
 * 检查失败只表示「这一次下载没做」，任务主状态仍是 succeeded（R-004）；
 * 失败原因记在结果行上，空间恢复后由用户点「重新下载」重取，不重新生成。
 */

import { statfsSync } from 'node:fs'
import mainI18n from '../i18n.ts'

/** 至少留 100MB，不把盘写满 */
export const MIN_FREE_RESERVE_BYTES = 100 * 1024 * 1024

/** 结果行上的固定文案（任务书原文，不改写）；按当前语言取 */
export function diskFullMessage(): string {
  return mainI18n.t('mainJobs.disk.fullMessage')
}

/**
 * @deprecated 用 diskFullMessage()，语言切换后仍能取到当前语言；
 * 保留导出给既有调用方 / 测试做默认（简体中文）比较。
 */
export const DISK_FULL_MESSAGE = diskFullMessage()

/** 测试注入点：给定路径返回可用字节；返回 null = 拿不到容量 */
export type FreeSpaceProbe = (path: string) => number | null

let probe: FreeSpaceProbe | null = null

/** 仅测试用：注入 / 撤销容量探针。生产路径只读真实 statfs。 */
export function setFreeSpaceProbeForTest(next: FreeSpaceProbe | null): void {
  probe = next
}

/** 目标路径所在盘的可用字节；拿不到（路径不存在 / 平台不支持）返回 null */
export function freeBytesOf(path: string): number | null {
  const target = String(path ?? '').trim()
  if (!target) return null
  if (probe) {
    try {
      const value = probe(target)
      if (value === null || value === undefined) return null
      const n = Number(value)
      return Number.isFinite(n) && n >= 0 ? n : null
    } catch {
      return null
    }
  }
  try {
    const stats = statfsSync(target)
    const free = Number(stats.bavail) * Number(stats.bsize)
    return Number.isFinite(free) && free >= 0 ? free : null
  } catch {
    return null
  }
}

export interface SpaceCheck {
  /** true = 可以下载；拿不到容量时也是 true（跳过检查） */
  ok: boolean
  /** 可用字节；null = 拿不到容量 */
  freeBytes: number | null
}

/**
 * 下载前检查：可用空间 ≥ 100MB + 预计大小。
 * `estimatedBytes` 未知时传 0（只保底留 100MB 余量）。
 */
export function checkDownloadSpace(targetPath: string, estimatedBytes = 0): SpaceCheck {
  const freeBytes = freeBytesOf(targetPath)
  if (freeBytes === null) return { ok: true, freeBytes: null }
  const need = MIN_FREE_RESERVE_BYTES + Math.max(0, Number(estimatedBytes) || 0)
  return { ok: freeBytes >= need, freeBytes }
}
