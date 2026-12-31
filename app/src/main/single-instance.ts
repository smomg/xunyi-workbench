/**
 * 单实例（设计《05-数据库完整性治理》§2 D8 / §4 第 6 步）。
 *
 * 为什么需要：两个进程同时打开同一个工程库，`MAX+1` 发号与写入会竞争（D8）。
 * 做法：主进程启动时 `app.requestSingleInstanceLock()`：
 *   · 拿不到锁 → 已有实例在跑，本进程**直接退出**（不建窗口、不迁移、不注册 IPC）；
 *   · 拿到锁 → 监听 `second-instance`，把已有窗口还原/显示/聚焦。
 *
 * 本文件只放**纯判断**，Electron 的 API 调用留在 `main/index.ts`：测试可以不启动 Electron
 * 直接验规则。工程锁文件（`<root>/.wb-project.lock`）由 `project/project-lock.ts` 实现
 * （E-19）：单实例负责同机进程互斥，工程锁负责跨机 / 跨进程提示与强制打开留痕。
 */

export type SingleInstanceRole = 'primary' | 'secondary'

/** 拿到锁 = 主实例；拿不到 = 第二个实例，应退出 */
export function singleInstanceRole(lockAcquired: boolean): SingleInstanceRole {
  return lockAcquired ? 'primary' : 'secondary'
}

export type SecondInstanceAction = 'none' | 'focus' | 'restore-and-focus'

export interface ExistingWindows {
  /** 存活窗口数（已销毁的不算） */
  count: number
  /** 第一个存活窗口是否最小化 */
  minimized: boolean
  /** 第一个存活窗口是否可见 */
  visible: boolean
}

/**
 * 第二个实例到来时对已有窗口做什么：
 * 没有窗口 → 什么都不做（下次 activate 会新建）；最小化 → 还原并聚焦；否则显示并聚焦。
 */
export function secondInstanceAction(windows: ExistingWindows): SecondInstanceAction {
  if (windows.count <= 0) return 'none'
  if (windows.minimized) return 'restore-and-focus'
  return 'focus'
}
