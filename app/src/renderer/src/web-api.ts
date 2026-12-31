/**
 * 浏览器里的 `window.api` —— **仅供 web 测试台使用**。
 *
 * 产品形态是 Electron + IPC（架构 AD-1），这里只是让同一套界面能在浏览器里跑起来，
 * 便于开发期快速验证。接口形状与 preload 暴露的完全一致，所以界面代码一行不用改。
 *
 * 生效条件：`window.api` 不存在时才安装；Electron 里 preload 已经装好了，这里直接跳过。
 */

import type { EventMessage, WorkbenchApi } from '@shared/ipc-contract'

export function installWebApi(): void {
  if (typeof window === 'undefined') return
  if (window.api) return

  const invoke = async (kind: 'cmd' | 'query', name: string, payload: unknown): Promise<unknown> => {
    const res = await fetch('/api/invoke', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind, name, payload }),
    })
    const body = (await res.json()) as
      | { ok: true; data: unknown }
      | { ok: false; error: { message: string } }
    if (!body.ok) throw new Error(body.error?.message ?? `IPC ${name} 失败`)
    return body.data
  }

  const api: WorkbenchApi = {
    cmd: ((name: string, payload: unknown) => invoke('cmd', name, payload)) as WorkbenchApi['cmd'],
    query: ((name: string, payload: unknown) => invoke('query', name, payload)) as WorkbenchApi['query'],
    on(listener) {
      const es = new EventSource('/api/events')
      const handler = (ev: MessageEvent): void => {
        try {
          listener(JSON.parse(ev.data as string) as EventMessage)
        } catch {
          /* 忽略坏帧 */
        }
      }
      es.addEventListener('message', handler as EventListener)
      return () => es.close()
    },
    // A-04：浏览器测试台没有原生关闭窗口握手，未保存状态在这里是空实现
    unsaved: {
      report: () => undefined,
    },
    // 浏览器拿不到本地文件路径：拖拽导入会回退到「点按钮选文件」的提示
    files: {
      pathForFile: () => null,
    },
  }

  window.api = api
  console.info('[web] window.api 已由 /api 提供（开发测试台）')
}
