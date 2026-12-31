/**
 * 备份 / 缓存清理进度推送口（U14-02 / U14-14）。
 *
 * Main 层注入（Electron = webContents.send，web 测试台 = SSE）；没注入（纯 Node 自检）时静默跳过。
 * 推送失败不能影响备份 / 清理本身（渲染进程可能正在关闭 / 断线）。
 */

import type { SettingsProgress } from '@shared/ipc-contract'

export type SettingsProgressSink = (progress: SettingsProgress) => void

let progressSink: SettingsProgressSink | null = null

export function setSettingsProgressSink(fn: SettingsProgressSink | null): void {
  progressSink = fn
}

export function emitSettingsProgress(progress: SettingsProgress): void {
  const sink = progressSink
  if (!sink) return
  try {
    sink(progress)
  } catch {
    // 推送失败不能影响备份 / 缓存清理本身
  }
}
