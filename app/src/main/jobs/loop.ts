/**
 * 轮询执行器 —— E12 8.3「定时轮询云端任务」。
 *
 * 为什么需要它：提交一次后，任务处于 running / generate，要等云端完成。
 * 不能靠界面上有人点一下才推进，所以主进程里起一个固定间隔的定时器，
 * 每轮调一次 `runOnce`（提交 waiting + 轮询 running）。
 *
 * 三条约束：
 *   ① 同一时间只跑一轮 —— 上一轮没结束就跳过这一拍
 *   ② 单轮失败不崩 —— 记日志（console + onError），下一拍继续
 *   ③ stop() 之后不再排新的一轮；已开始的那一轮会自然结束
 *
 * 与旧的 `scheduler.ts`（queue/task 链路）**完全独立**，互不引用。
 */

import type { DatabaseSync } from 'node:sqlite'
import { resolve } from 'node:path'
import { runOnce } from './worker.ts'
import { jobPollIntervalMs } from '../settings/app-settings.ts'

export interface JobLoopOptions {
  /**
   * 固定轮询间隔（测试 / 显式指定用）。不传 = **每拍读应用设置**
   * `jobPollIntervalMs`（默认 5000，范围 1000–60000）——设置变更后下一拍生效。
   */
  intervalMs?: number
  /** 单轮失败的回调（宿主可写日志/上报）；不抛 */
  onError?: (error: unknown) => void
}

export interface JobLoopHandle {
  stop(): void
  /** 设置变更后重排下一拍（显式 intervalMs 的 loop 不受影响） */
  reschedule(): void
  /** 已经跑过的轮数（测试用计数器） */
  readonly runs: number
  /** 出错的轮数 */
  readonly errors: number
  /** 当前是否有一轮在跑 */
  readonly inFlight: boolean
  readonly stopped: boolean
}

export const DEFAULT_JOB_LOOP_INTERVAL_MS = 5000
/** @deprecated 池并发改由设置驱动（6/4）；保留导出给旧调用方做常量引用 */
export const JOB_LOOP_CONCURRENCY = 2

function clampInterval(ms: number | undefined): number {
  const n = Number(ms ?? DEFAULT_JOB_LOOP_INTERVAL_MS)
  if (!Number.isFinite(n) || n < 1) return DEFAULT_JOB_LOOP_INTERVAL_MS
  return Math.floor(n)
}

/** 本拍等待时长：显式 intervalMs 优先；否则读设置（失败回落 5000） */
function intervalOf(fixedMs: number | undefined): number {
  if (fixedMs !== undefined) return clampInterval(fixedMs)
  try {
    return clampInterval(jobPollIntervalMs())
  } catch {
    return DEFAULT_JOB_LOOP_INTERVAL_MS
  }
}

/**
 * 起一个轮询定时器。
 *
 * 每拍结束后用**当时的设置**重新排下一拍（设置变更后下一拍生效）；
 * 显式传 `intervalMs` 时固定用该值（测试 / 宿主硬指定）。
 * 返回的 handle 只暴露计数与 stop —— 句柄不持有业务状态。
 */
export function startJobLoop(db: DatabaseSync, opts: JobLoopOptions = {}): JobLoopHandle {
  let stopped = false
  let inFlight = false
  let runs = 0
  let errors = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  async function tick(): Promise<void> {
    if (stopped || inFlight) return
    inFlight = true
    runs += 1
    try {
      // 并发由用户设置决定（图池 6 / 视频池 4，FR-5.3）
      await runOnce(db)
    } catch (e) {
      errors += 1
      // 失败不崩：日志留痕，下一拍照常跑
      console.error('[job-loop] 本轮轮询失败：', e)
      try {
        opts.onError?.(e)
      } catch { /* onError 自己抛了也不能弄死定时器 */ }
    } finally {
      inFlight = false
    }
  }

  function schedule(): void {
    if (stopped) return
    timer = setTimeout(() => {
      void tick().finally(() => { schedule() })
    }, intervalOf(opts.intervalMs))
    // 不要因为一个轮询定时器把进程钉住（Electron 退出 / 测试收尾都需要）
    if (typeof timer.unref === 'function') timer.unref()
  }

  // 第一拍延后到 interval（调用方通常已自己 runOnce 一轮；立即跑会与手动推进抢任务）
  schedule()

  const handle: JobLoopHandle = {
    stop(): void {
      stopped = true
      allLoops.delete(handle)
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
    },
    /** 设置变更（轮询间隔）后立刻按新值重排下一拍；固定间隔的 loop 不动 */
    reschedule(): void {
      if (stopped || opts.intervalMs !== undefined) return
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      schedule()
    },
    get runs(): number { return runs },
    get errors(): number { return errors },
    get inFlight(): boolean { return inFlight },
    get stopped(): boolean { return stopped },
  }
  allLoops.add(handle)
  return handle
}

/** 所有进程内的 loop（设置变更时逐个体检） */
const allLoops = new Set<JobLoopHandle>()

/**
 * 设置保存后调用：让所有「读设置」的 loop 立刻按新的 `jobPollIntervalMs` 重排下一拍。
 * 不改动显式传了 `intervalMs` 的 loop（测试 / 宿主硬指定）。
 */
export function refreshJobLoopIntervals(): void {
  for (const handle of allLoops) {
    try { handle.reschedule() } catch { /* 单个 loop 失败不挡其它 */ }
  }
}

/**
 * 按「库」登记正在跑的 loop。
 *
 * 键必须用**库文件路径**而不是工程根字符串：同一个库可能从不同写法（尾斜杠、
 * 大小写、相对/绝对路径）被传进来，但一个进程里同一时刻只能有一个 loop 跑它，
 * 否则两边同时提交/轮询同一批任务。
 */
const activeLoops = new Map<string, JobLoopHandle>()

function dbFileOf(db: DatabaseSync): string | null {
  try {
    const rows = db.prepare(`PRAGMA database_list`).all() as { name?: string; file?: string }[]
    const main = rows.find((r) => r.name === 'main')
    const file = main?.file ? String(main.file) : ''
    if (!file) return null
    const abs = resolve(file)
    return process.platform === 'win32' ? abs.toLowerCase() : abs
  } catch {
    return null
  }
}

function loopKeyOf(db: DatabaseSync, root: string | undefined): string {
  const file = dbFileOf(db)
  if (file) return `db:${file}`
  // 内存库没有文件路径：退化为工程根；再没有就只可能有一个进程内内存库
  const r = String(root ?? '').trim()
  if (!r) return 'db::memory:'
  const abs = resolve(r)
  return `root:${process.platform === 'win32' ? abs.toLowerCase() : abs}`
}

/**
 * 幂等启动轮询：同一个库已经有一个 loop 在跑就直接复用它，不新起定时器。
 *
 * 为什么需要它：`startJobLoop` 原来只在 `--project` 启动分支调用；
 * 从界面打开工程时没人起 loop，视频任务建完就停在 waiting。
 * 现在「建任务的地方」都调一次这里，宿主不必知道 loop 的生命周期。
 *
 * `opts` 只对**首次**启动生效（先到先得）—— 已经跑起来的 loop 不改间隔，
 * 避免界面操作把宿主设定的节奏改掉。
 */
export function ensureJobLoop(
  db: DatabaseSync,
  root: string | undefined,
  opts: JobLoopOptions = {},
): JobLoopHandle {
  const key = loopKeyOf(db, root)
  const existing = activeLoops.get(key)
  if (existing && !existing.stopped) return existing

  const handle = startJobLoop(db, opts)
  activeLoops.set(key, handle)
  return handle
}

/** 停掉全部 loop（应用退出前调，保证关库时没有人在写） */
export function stopAllJobLoops(): void {
  for (const [, handle] of activeLoops) {
    try { handle.stop() } catch { /* 单个失败不挡其它 */ }
  }
  activeLoops.clear()
}

/** 当前登记在跑的 loop 数（诊断/测试用） */
export function jobLoopCount(): number {
  let n = 0
  for (const [, handle] of activeLoops) if (!handle.stopped) n += 1
  return n
}
