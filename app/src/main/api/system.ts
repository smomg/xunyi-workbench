/**
 * systemApi —— 与工程无关的进程级信息。
 */

import { join } from 'node:path'
import { getAppMeta } from '../app-meta.ts'
import { effectiveDefaultProjectDir } from '../settings/app-settings.ts'
import { openAbsolutePath, type OpenPathResult, type PathOpener } from '../util/open-path.ts'

// E-31：打开路径的实现下沉到 util/open-path.ts；这里保留同名导出给旧调用方/契约。
export type { OpenPathResult, PathOpener }
export { OPEN_PATH_UNSUPPORTED } from '../util/open-path.ts'

export interface PingResult {
  pong: true
  at: number
  echo?: string
}

export interface SystemInfoResult {
  app: string
  appVersion: string
  electron: string
  chrome: string
  node: string
  v8: string
  platform: string
}

export const systemApi = {
  ping(req: { echo?: string } = {}): PingResult {
    return { pong: true, at: Date.now(), echo: req.echo }
  },

  /** 打开目录 / 文件：校验与注入的 opener 都来自 util/open-path。 */
  async openPath(req: { path: string }, opener: PathOpener | null): Promise<OpenPathResult> {
    return openAbsolutePath(req?.path, opener)
  },

  info(): SystemInfoResult {
    const meta = getAppMeta()
    return {
      app: meta.name,
      appVersion: meta.version,
      electron: process.versions.electron ?? '—',
      chrome: process.versions.chrome ?? '—',
      node: process.versions.node,
      v8: process.versions.v8,
      platform: `${process.platform} ${process.arch}`,
    }
  },

  /**
   * 新建项目的默认父目录：优先应用设置里的「默认项目位置」（R-002，只影响新建），
   * 否则 `用户文档/AI短剧项目`。路径由系统环境解析（不写死）；没有文档目录的环境返回空串。
   */
  defaultProjectDir(): { path: string } {
    const effective = effectiveDefaultProjectDir()
    if (effective.path) return { path: effective.path }
    const docs = getAppMeta().documentsDir?.trim()
    return { path: docs ? join(docs, 'AI短剧项目') : '' }
  },
}
