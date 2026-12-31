/**
 * 桌面通知的纯判定（UI-14 §5.5 / UI-15）：
 *   · 用户关闭桌面通知 → 不弹；
 *   · 任务完成通知 / 系统异常通知是两个独立开关，按通知类别再判一次；
 *   · 窗口已聚焦 → 不弹（应用内 Toast 已经能看到）。
 * 真正的 Electron Notification 只在 main/index.ts 里创建。
 *
 * 缺字段按开启处理：老配置文件没有这两个字段时，行为与默认值（开启）一致。
 */

import type { AppSettingsFile } from './app-settings.ts'

export type DesktopNotificationKind = 'task' | 'system'

export function shouldShowDesktopNotification(
  settings: Pick<AppSettingsFile, 'desktopNotifications' | 'notifyTaskComplete' | 'notifySystemError'>,
  windowFocused: boolean,
  kind: DesktopNotificationKind = 'task',
): boolean {
  if (!settings.desktopNotifications) return false
  if (kind === 'system' ? settings.notifySystemError === false : settings.notifyTaskComplete === false) {
    return false
  }
  return !windowFocused
}
