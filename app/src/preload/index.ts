import { contextBridge, ipcRenderer, webUtils } from 'electron'
import {
  CHANNEL,
  type EventMessage,
  type InvokeResponse,
  type WorkbenchApi,
} from '@shared/ipc-contract'

/**
 * 唯一的 Renderer → Main 通道。
 * Renderer 拿不到 ipcRenderer、拿不到 node、拿不到 fs —— 只有这三个方法 + 拖拽文件路径。
 */

/** Main 送回的 code 挂到 Error 上，界面按 code 分支（editConflict / referenced …） */
function fail(error: { message: string; code?: string }): never {
  throw Object.assign(new Error(error.message), { code: error.code })
}

const api: WorkbenchApi = {
  async cmd(name, payload) {
    const r = (await ipcRenderer.invoke(CHANNEL.invoke, { kind: 'cmd', name, payload })) as InvokeResponse
    if (!r.ok) fail(r.error)
    return r.data as never
  },

  async query(name, payload) {
    const r = (await ipcRenderer.invoke(CHANNEL.invoke, { kind: 'query', name, payload })) as InvokeResponse
    if (!r.ok) fail(r.error)
    return r.data as never
  },

  on(listener) {
    const handler = (_e: unknown, msg: EventMessage): void => listener(msg)
    ipcRenderer.on(CHANNEL.event, handler as never)
    return () => {
      ipcRenderer.off(CHANNEL.event, handler as never)
    }
  },

  /**
   * A-04：未保存编辑状态单向同步给 Main。
   * 用 send 而不是 invoke：关闭窗口时 Main 只需读最新缓存，不需要来回等响应。
   */
  unsaved: {
    report(snapshot) {
      try {
        ipcRenderer.send(CHANNEL.unsaved, snapshot)
      } catch {
        /* 窗口已销毁等情况下静默忽略 */
      }
    },
  },

  /**
   * 拖拽文件的绝对路径：Electron 32+ 才有 `webUtils.getPathForFile`。
   * 取不到（非本地文件 / 浏览器测试台）返回 null，界面回退到「点按钮选文件」。
   */
  files: {
    pathForFile(file: File): string | null {
      try {
        const path = webUtils.getPathForFile(file)
        return path && path.trim() ? path : null
      } catch {
        return null
      }
    },
  },
}

contextBridge.exposeInMainWorld('api', api)
