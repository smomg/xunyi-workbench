import type { WorkbenchApi } from '@shared/ipc-contract'

declare global {
  interface Window {
    /**
     * 新基线接口（唯一 IPC 契约）。
     *
     * E-37：旧流水线页面（`renderer/src/legacy/`）已删除，对应 IPC 从未注册；
     * 旧链路的领域逻辑只保留给测试/脚本直接 import，不再暴露给 Renderer。
     */
    api: WorkbenchApi
  }
}

export {}
