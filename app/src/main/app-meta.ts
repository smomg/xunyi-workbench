/** 应用元信息 —— 把「取名字和版本」从 Electron 里解耦出来。 */

export interface AppMeta {
  name: string
  version: string
  /**
   * 应用数据目录（凭据、配置、日志）。
   * Electron 下是 `app.getPath('userData')`；web 测试台另给一个。
   * **绝不放工程目录** —— 工程会被复制/分享/备份。
   */
  dataDir: string
  /**
   * 用户文档目录（Electron `app.getPath('documents')`）。
   * 只作为「新建项目」的默认父目录来源，**不会**在启动时创建目录。
   */
  documentsDir?: string
}

let meta: AppMeta = { name: 'xunyi-workbench', version: '0.0.0', dataDir: '' }

export function setAppMeta(next: Partial<AppMeta>): void {
  meta = { ...meta, ...next }
}

export function getAppMeta(): AppMeta {
  return meta
}
