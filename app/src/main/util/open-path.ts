/**
 * 打开路径（文件夹 / 文件）—— 领域/工具层，不依赖 electron。
 *
 * E-31：`exportApi` / `mediaApi` 原先为了 `openPath` 横向 import `api/system.ts`。
 * 打开路径本质是系统能力 + 参数校验，不是某个 API 的业务；把它下沉到这里，
 * `systemApi` 只做转发，其他 Api 只依赖本工具，不再 api→api。
 *
 * 真实打开动作由 Main 层注入（Electron `shell.openPath`）；web / 测试台不注入时
 * 明确返回 `ok:false`，不伪造成功。
 */

import { isAbsolute } from 'node:path'

/** `openPath` 的返回值；error 是 shell 给的错误字符串，不是异常 */
export interface OpenPathResult {
  ok: boolean
  error?: string
}

/**
 * 打开路径的实现由 Main 层注入（真实 Electron 用 shell.openPath）；
 * 没注入 = web / 测试台，明确告诉人「当前环境不支持」。
 */
export type PathOpener = (path: string) => Promise<string>

export const OPEN_PATH_UNSUPPORTED = '当前环境不支持打开文件夹'

/**
 * 打开目录 / 文件。允许工作区之外的绝对路径（导出目录常在别处），
 * 但空路径、相对路径一律拒绝 —— 不让人在资源管理器里"打开"当前目录。
 */
export async function openAbsolutePath(
  target: string,
  opener: PathOpener | null,
): Promise<OpenPathResult> {
  const path = String(target ?? '').trim()
  if (!path) return { ok: false, error: '没有给要打开的路径' }
  if (!isAbsolute(path)) return { ok: false, error: `只能打开绝对路径：${path}` }
  if (!opener) return { ok: false, error: OPEN_PATH_UNSUPPORTED }
  try {
    const err = await opener(path)
    return err ? { ok: false, error: String(err) } : { ok: true }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}
