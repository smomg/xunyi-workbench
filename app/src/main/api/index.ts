/**
 * 应用层 API 汇总。
 *
 * 分模块，每个模块只依赖**领域函数 + 会话**，不认识 IPC、不认识 electron。
 * `handlers.ts` 只做「IPC 名字 → 这里的方法」的映射，不再写业务。
 *
 * 新基线模块：
 *   system / project / registry / episode / candidate / cost / secrets / providers / settings
 *   media / mediaLibrary / llm / frame / video / style
 *   docImport / docQuery / docEdit / asset / assetGen / workbench / videoGen / export / jobs / taskCenter
 *   media      读候选画面（data URL）
 *
 * 旧流水线（shot / splitPlan / delivery / subtitle / mark / maintenance / origin / reconcile）
 * 已隔离到 `main/legacy/api/`，**不在这里、也不注册 IPC**。
 */

export { systemApi } from './system.ts'
export { projectApi } from './project.ts'
export { registryApi } from './registry.ts'
export { secretsApi } from './secrets.ts'
export { providersApi } from './providers.ts'
export { settingsApi } from './settings.ts'
export { mediaApi } from './media.ts'
export { mediaLibraryApi } from './mediaLibrary.ts'
export { llmApi } from './llm.ts'
export { styleApi } from './style.ts'
export { docImportApi } from './docImport.ts'
export { docQueryApi } from './docQuery.ts'
export { guideApi } from './guide.ts'
export { docEditApi } from './docEdit.ts'
export { assetApi } from './asset.ts'
export { voiceApi } from './voice.ts'
export { assetGenApi } from './assetGen.ts'
export { imageEditApi } from './imageEdit.ts'
export { workbenchApi } from './workbench.ts'
export { videoGenApi } from './videoGen.ts'
export { videoImportApi } from './videoImport.ts'
export { exportApi, setExportProgressSink } from './export.ts'
export { jobsApi, recoverJobs } from './jobs.ts'
export { taskCenterApi } from './taskCenter.ts'
export { searchApi } from './search.ts'
export {
  checkpointAllSessions,
  closeAllSessions,
  closeSession,
  normalizeRoot,
  reclaimIdleSessions,
  sessionCount,
  sessionDb,
  withSession,
} from './session.ts'

import { systemApi } from './system.ts'
import { projectApi } from './project.ts'
import { registryApi } from './registry.ts'
import { secretsApi } from './secrets.ts'
import { providersApi } from './providers.ts'
import { settingsApi } from './settings.ts'
import { mediaApi } from './media.ts'
import { mediaLibraryApi } from './mediaLibrary.ts'
import { llmApi } from './llm.ts'
import { styleApi } from './style.ts'
import { docImportApi } from './docImport.ts'
import { docQueryApi } from './docQuery.ts'
import { guideApi } from './guide.ts'
import { docEditApi } from './docEdit.ts'
import { assetApi } from './asset.ts'
import { voiceApi } from './voice.ts'
import { assetGenApi } from './assetGen.ts'
import { imageEditApi } from './imageEdit.ts'
import { workbenchApi } from './workbench.ts'
import { videoGenApi } from './videoGen.ts'
import { videoImportApi } from './videoImport.ts'
import { exportApi } from './export.ts'
import { jobsApi } from './jobs.ts'
import { taskCenterApi } from './taskCenter.ts'
import { searchApi } from './search.ts'

/** 一个对象拿到全部应用能力（测试与脚本用）。**不含已隔离的旧流水线**。 */
export const appApi = {
  system: systemApi,
  project: projectApi,
  registry: registryApi,
  secrets: secretsApi,
  providers: providersApi,
  settings: settingsApi,
  media: mediaApi,
  mediaLibrary: mediaLibraryApi,
  llm: llmApi,
  style: styleApi,
  docImport: docImportApi,
  docQuery: docQueryApi,
  guide: guideApi,
  docEdit: docEditApi,
  asset: assetApi,
  voice: voiceApi,
  assetGen: assetGenApi,
  imageEdit: imageEditApi,
  workbench: workbenchApi,
  videoGen: videoGenApi,
  videoImport: videoImportApi,
  export: exportApi,
  jobs: jobsApi,
  taskCenter: taskCenterApi,
  search: searchApi,
} as const

export type AppApi = typeof appApi
