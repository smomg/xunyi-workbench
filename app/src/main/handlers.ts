/**
 * IPC 名字 → 应用层方法。**这里不再写业务**。
 *
 * 类型映射保证：契约里加一个名字而这里没实现 → 编译报错。
 * 业务在 `api/` 各模块里，领域在 `project/` 与 `domain/` 里。
 */

import type {
  CommandMap,
  CommandName,
  DesktopNotificationInput,
  QueryMap,
  QueryName,
} from '@shared/ipc-contract'
import { defaultDiagnosticsFileName } from './api/settings.ts'
import { recoverInterruptedExports } from './project/export.ts'
import { logOpenDiagnostics } from './project/diagnostics.ts'
import { projectLogInfo } from './project/project-log.ts'
import { logWarn } from './settings/log.ts'
import { releaseAllProjectLocks } from './project/project-lock.ts'
import mainI18n from './i18n.ts'
import {
  closeAllSessions,
  llmApi,
  mediaApi,
  mediaLibraryApi,
  projectApi,
  registryApi,
  providersApi,
  secretsApi,
  settingsApi,
  systemApi,
  styleApi,
  docImportApi,
  docQueryApi,
  guideApi,
  docEditApi,
  assetApi,
  voiceApi,
  assetGenApi,
  imageEditApi,
  workbenchApi,
  videoGenApi,
  videoImportApi,
  exportApi,
  jobsApi,
  taskCenterApi,
  searchApi,
  withSession,
} from './api/index.ts'

export type CmdHandlers = {
  [K in CommandName]: (req: CommandMap[K]['req']) => CommandMap[K]['res'] | Promise<CommandMap[K]['res']>
}
export type QueryHandlers = {
  [K in QueryName]: (req: QueryMap[K]['req']) => QueryMap[K]['res'] | Promise<QueryMap[K]['res']>
}

/** `--project <路径>` 启动参数；main 在 ready 之前设置。 */
let launchProjectRoot: string | null = null

export function setLaunchProjectRoot(root: string | null): void {
  launchProjectRoot = root
}

/**
 * 系统目录选择器。**main 层注入**（electron dialog），api 层不碰 electron。
 * web 测试台不注入 → 返回 null，界面上退化成手填路径。
 */
/** 文件选择器（同样是 main 注入；web 测试台没有） */
let filePicker:
  | ((opts: {
    title?: string
    multi?: boolean
    filters?: { name: string; extensions: string[] }[]
  }) => Promise<string[]>)
  | null = null

export function setFilePicker(
  fn: ((opts: {
    title?: string
    multi?: boolean
    filters?: { name: string; extensions: string[] }[]
  }) => Promise<string[]>) | null,
): void {
  filePicker = fn
}

let directoryPicker:
  | ((opts: { title?: string; defaultPath?: string }) => Promise<string | null>)
  | null = null

export function setDirectoryPicker(
  fn: ((opts: { title?: string; defaultPath?: string }) => Promise<string | null>) | null,
): void {
  directoryPicker = fn
}

/**
 * 打开目录 / 文件。main 层注入（Electron 的 shell.openPath）；
 * 没注入 = web 测试台 / 测试脚本，命令会回「当前环境不支持打开文件夹」。
 */
let pathOpener: ((target: string) => Promise<string>) | null = null

export function setPathOpener(
  fn: ((target: string) => Promise<string>) | null,
): void {
  pathOpener = fn
}

/** 保存文件对话框（同样是 main 注入；web 测试台没有） */
export interface SaveFilePickerOptions {
  title?: string
  defaultPath?: string
  filters?: { name: string; extensions: string[] }[]
}

let saveFilePicker: ((opts: SaveFilePickerOptions) => Promise<string | null>) | null = null

export function setSaveFilePicker(
  fn: ((opts: SaveFilePickerOptions) => Promise<string | null>) | null,
): void {
  saveFilePicker = fn
}

/**
 * 桌面通知。main 层注入（Electron Notification），api/领域层不碰 electron。
 * 未注入（web 测试台）→ 返回 shown:false，不影响任务。
 */
let desktopNotifier: ((input: DesktopNotificationInput) => { shown: boolean; reason?: string }) | null = null

export function setDesktopNotifier(
  fn: ((input: DesktopNotificationInput) => { shown: boolean; reason?: string }) | null,
): void {
  desktopNotifier = fn
}

/** 应用退出前收尾：删本进程写的工程锁，再关掉所有工程会话 */
export function shutdownHandlers(): void {
  try { releaseAllProjectLocks() } catch { /* 锁删除失败不阻断退出 */ }
  closeAllSessions()
}

/**
 * 工程打开时要做的事（宿主在启动时调）。
 * 两件：把上次残留的 running 任务放回队列 —— **关掉不丢**；
 * 再跑一遍只读诊断（阶段 ② 引用完整性 / 文件哈希）—— 有孤儿只写诊断日志，不修不删。
 */
export function onProjectOpened(root: string): { recovered: number } {
  try {
    return withSession(root, (db) => {
      // 项目级日志（`<root>/logs/`）：与全局日志并存，写失败不影响打开
      projectLogInfo(root, 'project', `打开项目：${root}`)
      // U12-02：上次退出时未完成的交付标为「已中断」（可续跑）；恢复失败只记日志
      try {
        const interrupted = recoverInterruptedExports(db)
        if (interrupted.count > 0) {
          logWarn('export', `启动恢复：${interrupted.count} 条未完成交付已标为「已中断」`)
        }
      } catch (e) {
        logWarn('export', `交付中断恢复失败：${(e as Error)?.message ?? String(e)}`)
      }
      logOpenDiagnostics(root, db)
      return { recovered: 0 }
    })
  } catch {
    // 工程还没建好（比如首次启动就指向一个空目录）→ 不阻塞启动
    return { recovered: 0 }
  }
}

export const commandHandlers: CmdHandlers = {
  'system.ping': (req) => systemApi.ping(req),
  'llm.ping': () => llmApi.ping(),
  'system.pickDirectory': async (req) => {
    if (!directoryPicker) return { path: null }
    return { path: await directoryPicker(req ?? {}) }
  },
  'system.openPath': (req) => systemApi.openPath(req, pathOpener),
  'system.notify': (req) => desktopNotifier
    ? desktopNotifier(req)
    : { shown: false, reason: 'unsupported' },

  // ---------- 工程 ----------
  'project.create': (req) => projectApi.create(req),
  'project.createInParent': (req) => projectApi.createInParent(req),
  'project.maintain': (req) => projectApi.maintain(req),
  'project.releaseLock': (req) => projectApi.releaseLock(req),

  // ---------- 全局项目注册表 ----------
  'registry.remember': (req) => registryApi.remember(req),
  'registry.rename': (req) => registryApi.rename(req),
  'registry.archive': (req) => registryApi.archive(req),
  'registry.relocate': (req) => registryApi.relocate(req),
  'registry.remove': (req) => registryApi.remove(req),
  'registry.setCover': (req) => registryApi.setCover(req),
  'registry.clearCover': (req) => registryApi.clearCover(req),
  // 选封面文件：对话框只在 main 层；api 层不碰 electron（同 system.pickDirectory）
  'registry.pickCover': async (req) => {
    if (!filePicker) return { canceled: true as const }
    const paths = await filePicker({
      title: req?.title ?? mainI18n.t('mainApi.handlers.pickCoverTitle'),
      multi: false,
      filters: [{ name: mainI18n.t('mainApi.handlers.filters.images'), extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    })
    const path = paths[0]
    return path ? { canceled: false as const, path } : { canceled: true as const }
  },

  // ---------- 画面定调 ----------
  'style.save': (req) => styleApi.save(req),

  // ---------- 成本 ----------

  // ---------- 凭据库 ----------
  'secret.set': (req) => secretsApi.set(req),
  'secret.remove': (req) => secretsApi.remove(req),

  // ---------- 图片服务商（OpenAI 兼容） ----------
  'provider.save': (req) => providersApi.save(req),
  'provider.testConnection': (req) => providersApi.testDraftConnection(req),

  // ---------- 设置：模型与 API（UI-13） ----------
  'providers.create': (req) => providersApi.create(req),
  'providers.quickConnect': (req) => providersApi.quickConnect(req),
  'providers.quickPrepare': (req) => providersApi.quickPrepare(req),
  'providers.quickAddModel': (req) => providersApi.quickAddModel(req),
  'providers.update': (req) => providersApi.update(req),
  'providers.clearKey': (req) => providersApi.clearKey(req),
  'providers.remove': (req) => providersApi.remove(req),
  'providers.testConnection': (req) => providersApi.testConnection(req),
  'providers.setDefaultModel': (req) => providersApi.setDefaultModel(req),
  'providers.resume': (req) => providersApi.resume(req),
  'models.create': (req) => providersApi.createModel(req),
  'models.createAuto': (req) => providersApi.createModelAuto(req),
  'models.update': (req) => providersApi.updateModel(req),
  'models.remove': (req) => providersApi.removeModel(req),
  'models.verify': (req) => providersApi.verifyModel(req),

  // ---------- 设置：系统设置（UI-14） ----------
  'settings.save': (req) => settingsApi.save(req),
  'settings.checkUpdates': () => settingsApi.checkUpdates(),
  'storage.cleanCache': () => settingsApi.cleanCache(),
  'backup.createProject': (req) => settingsApi.backupProject(req),
  'backup.createGlobal': (req) => settingsApi.backupGlobal(req),
  'backup.restoreProject': (req) => settingsApi.restoreProject(req),
  'backup.restoreGlobal': (req) => settingsApi.restoreGlobal(req),
  'backup.cleanupDiagnostics': (req) => settingsApi.cleanupDiagnostics(req),
  'logs.export': async (req) => {
    let target = req.targetPath?.trim()
    if (!target) {
      if (!saveFilePicker) throw new Error(mainI18n.t('mainApi.handlers.errors.noSaveDialogDiagnostics'))
      target = await saveFilePicker({
        title: mainI18n.t('mainApi.handlers.titles.exportDiagnostics'),
        defaultPath: defaultDiagnosticsFileName(),
        filters: [{ name: mainI18n.t('mainApi.handlers.filters.zip'), extensions: ['zip'] }],
      }) ?? undefined
      if (!target) return { path: null }
    }
    return settingsApi.exportDiagnostics({ targetPath: target })
  },

  // ---------- 资料导入（新基线 v1） ----------
  'docImport.pickPreview': async (req) => {
    if (!filePicker) return { canceled: true }
    const paths = await filePicker({ title: req.title ?? mainI18n.t('mainApi.handlers.titles.importStandardDocs'), multi: false })
    const filePath = paths[0]
    if (!filePath) return { canceled: true }
    const r = await docImportApi.preview({ root: req.root, filePath })
    return { ...r, canceled: false, filePath }
  },
  'docImport.preview': (req) => docImportApi.preview(req),
  'docImport.previewFiles': (req) => docImportApi.previewFiles(req),
  'docImport.pickFiles': async (req) => {
    if (!filePicker) return { canceled: true }
    const filePaths = await filePicker({
      title: req.title ?? mainI18n.t('mainApi.handlers.titles.importDocs'),
      multi: true,
      filters: [{
        name: mainI18n.t('mainApi.handlers.filters.documents'),
        extensions: ['md', 'markdown', 'txt', 'json', 'csv', 'xlsx', 'xls'],
      }],
    })
    if (filePaths.length === 0) return { canceled: true }
    return { canceled: false, filePaths }
  },
  'docImport.commit': (req) => docImportApi.commit(req),
  'docImport.exportExcel': async (req) => {
    if (!saveFilePicker) throw new Error(mainI18n.t('mainApi.handlers.errors.noSaveDialogExcel'))
    const target = await saveFilePicker({
      title: req.mode === 'template'
        ? mainI18n.t('mainApi.handlers.titles.exportExcelTemplate')
        : mainI18n.t('mainApi.handlers.titles.exportCurrentDocs'),
      defaultPath: req.mode === 'template'
        ? mainI18n.t('mainApi.handlers.defaultNames.templateXlsx')
        : mainI18n.t('mainApi.handlers.defaultNames.currentDocsXlsx'),
      filters: [{ name: mainI18n.t('mainApi.handlers.filters.excel'), extensions: ['xlsx'] }],
    })
    if (!target) return { path: null }
    return docImportApi.exportExcel({ root: req.root, mode: req.mode, filePath: target })
  },
  // 标准资料模板（E14-A 10/11/12）：保存框在 main，写文件在 api
  'guide.saveTemplate': async (req) => {
    if (!saveFilePicker) throw new Error(mainI18n.t('mainApi.handlers.errors.noSaveDialogTemplate'))
    const name = req.kind === 'md'
      ? mainI18n.t('mainApi.handlers.defaultNames.templateMd')
      : req.kind === 'json'
        ? mainI18n.t('mainApi.handlers.defaultNames.templateJson')
        : mainI18n.t('mainApi.handlers.defaultNames.templateXlsx')
    const filters = req.kind === 'md'
      ? [{ name: mainI18n.t('mainApi.handlers.filters.markdown'), extensions: ['md'] }]
      : req.kind === 'json'
        ? [{ name: mainI18n.t('mainApi.handlers.filters.json'), extensions: ['json'] }]
        : [{ name: mainI18n.t('mainApi.handlers.filters.excel'), extensions: ['xlsx'] }]
    const target = await saveFilePicker({ title: mainI18n.t('mainApi.handlers.titles.saveTemplate'), defaultPath: name, filters })
    if (!target) return { path: null }
    return guideApi.saveTemplate({ root: req.root, kind: req.kind, filePath: target })
  },
  // 规范包（README + 01/02/03）：一次下载，把解压后的文件与剧本一起给 AI
  'guide.savePackage': async (req) => {
    if (!saveFilePicker) throw new Error(mainI18n.t('mainApi.handlers.errors.noSaveDialogPackage'))
    const target = await saveFilePicker({
      title: mainI18n.t('mainApi.handlers.titles.downloadPackage'),
      defaultPath: mainI18n.t('mainApi.handlers.defaultNames.packageZip'),
      filters: [{ name: mainI18n.t('mainApi.handlers.filters.zip'), extensions: ['zip'] }],
    })
    if (!target) return { path: null }
    return guideApi.savePackage({ root: req.root, filePath: target })
  },

  // ---------- 资料中心写操作（新增 / 编辑 / 删除） ----------
  'doc.create': (req) => docEditApi.create(req),
  'doc.update': (req) => docEditApi.update(req),
  'doc.delete': (req) => docEditApi.remove(req),

  // ---------- 资产中心 v1 ----------
  'asset.list': (req) => assetApi.list(req),
  'asset.detail': (req) => assetApi.detail(req),
  'asset.create': (req) => assetApi.create(req),
  'asset.relatedShots': (req) => assetApi.relatedShots(req),
  'asset.importImages': async (req) => {
    // 拖拽导入：Renderer 已用 files.pathForFile 取到绝对路径，直接走领域校验
    if (req.files && req.files.length > 0) {
      const r = await assetApi.importImages({
        root: req.root,
        assetType: req.assetType,
        assetBizId: req.assetBizId,
        files: req.files,
        ...(req.viewKind ? { viewKind: req.viewKind } : {}),
      })
      return { ...r, canceled: false }
    }
    if (!filePicker) return { canceled: true }
    const files = await filePicker({
      title: mainI18n.t('mainApi.handlers.titles.importImages'),
      multi: true,
      filters: [{ name: mainI18n.t('mainApi.handlers.filters.images'), extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    })
    if (files.length === 0) return { canceled: true }
    const r = await assetApi.importImages({
      root: req.root,
      assetType: req.assetType,
      assetBizId: req.assetBizId,
      files,
      ...(req.viewKind ? { viewKind: req.viewKind } : {}),
    })
    return { ...r, canceled: false }
  },
  'asset.importPreview': (req) => assetApi.importPreview(req),
  'asset.delete': (req) => assetApi.delete(req),
  'asset.adopt': (req) => assetApi.adopt(req),
  'asset.adoptBatch': (req) => assetApi.adoptBatch(req),
  'asset.reject': (req) => assetApi.reject(req),
  'asset.setDefault': (req) => assetApi.setDefault(req),
  'asset.clearDefault': (req) => assetApi.clearDefault(req),
  // 道具 → 角色引用（asset_reference）：新增 / 修改 / 删除
  'asset.upsertReference': (req) => assetApi.upsertReference(req),
  'asset.removeReference': (req) => assetApi.removeReference(req),

  // ---------- 角色音色参考（功能设计 6.5） ----------
  'voice.import': async (req) => {
    if (!filePicker) return { canceled: true }
    const files = await filePicker({
      title: mainI18n.t('mainApi.handlers.titles.pickVoiceReference'),
      multi: false,
      filters: [{ name: mainI18n.t('mainApi.handlers.filters.audio'), extensions: ['wav', 'mp3', 'm4a'] }],
    })
    const file = files[0]
    if (!file) return { canceled: true }
    const r = await voiceApi.import({
      root: req.root,
      characterBizId: req.characterBizId,
      file,
    })
    return { ...r, canceled: false }
  },
  'voice.remove': (req) => voiceApi.remove(req),
  'voice.setProfile': (req) => voiceApi.setProfile(req),

  // ---------- 分镜工作台 v1 ----------
  'workbench.listShots': (req) => workbenchApi.listShots(req),
  'workbench.shotDetail': (req) => workbenchApi.shotDetail(req),
  'workbench.generateImage': (req) => workbenchApi.generateImage(req),
  'workbench.generateVideo': (req) => workbenchApi.generateVideo(req),
  'workbench.listVideos': (req) => workbenchApi.listVideos(req),
  'workbench.tree': (req) => workbenchApi.tree(req),
  'workbench.createEpisode': (req) => workbenchApi.createEpisode(req),
  'workbench.createScene': (req) => workbenchApi.createScene(req),
  'workbench.createShot': (req) => workbenchApi.createShot(req),
  'workbench.renameEpisode': (req) => workbenchApi.renameEpisode(req),
  'workbench.renameScene': (req) => workbenchApi.renameScene(req),
  'workbench.renameShot': (req) => workbenchApi.renameShot(req),
  'workbench.reorderEpisode': (req) => workbenchApi.reorderEpisode(req),
  'workbench.reorderScene': (req) => workbenchApi.reorderScene(req),
  'workbench.reorderShot': (req) => workbenchApi.reorderShot(req),
  'workbench.moveShot': (req) => workbenchApi.moveShot(req),
  'workbench.moveScene': (req) => workbenchApi.moveScene(req),
  'workbench.copyShot': (req) => workbenchApi.copyShot(req),
  'workbench.deleteShot': (req) => workbenchApi.deleteShot(req),
  'workbench.deleteScene': (req) => workbenchApi.deleteScene(req),
  'workbench.deleteEpisode': (req) => workbenchApi.deleteEpisode(req),
  'workbench.updateShot': (req) => workbenchApi.updateShot(req),
  'workbench.setCurrentUse': (req) => workbenchApi.setCurrentUse(req),
  'workbench.clearCurrentUse': (req) => workbenchApi.clearCurrentUse(req),
  'workbench.unadoptImage': (req) => workbenchApi.unadoptImage(req),
  'workbench.deleteImage': (req) => workbenchApi.deleteImage(req),
  'workbench.deleteVideo': (req) => workbenchApi.deleteVideo(req),
  'workbench.addRef': (req) => workbenchApi.addRef(req),
  'workbench.removeRef': (req) => workbenchApi.removeRef(req),
  'workbench.importTempRef': async (req) => {
    // 拖拽导入：Renderer 已用 files.pathForFile 取到绝对路径，直接走领域校验
    let files = req.files ?? []
    if (files.length === 0) {
      if (!filePicker) return { canceled: true }
      files = await filePicker({
        title: mainI18n.t('mainApi.handlers.titles.pickShotTempRefs'),
        multi: true,
        filters: [{ name: mainI18n.t('mainApi.handlers.filters.images'), extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
      })
      if (files.length === 0) return { canceled: true }
    }
    const r = await workbenchApi.importTempRef({
      root: req.root,
      shotBizId: req.shotBizId,
      files,
    })
    return { ...r, canceled: false }
  },
  'workbench.addShotRef': (req) => workbenchApi.addShotRef(req),
  'workbench.removeShotRef': (req) => workbenchApi.removeShotRef(req),
  'workbench.importPreview': async (req) => {
    let paths = req.filePaths ?? []
    if (paths.length === 0) {
      if (!filePicker) throw new Error(mainI18n.t('mainApi.handlers.errors.noFileDialogStoryboard'))
      paths = await filePicker({
        title: mainI18n.t('mainApi.handlers.titles.importStoryboard'),
        multi: true,
        filters: [
          { name: mainI18n.t('mainApi.handlers.filters.storyboard'), extensions: ['md', 'txt', 'json', 'csv', 'xlsx', 'xls'] },
        ],
      })
    }
    if (paths.length === 0) return { canceled: true }
    return workbenchApi.previewImport({
      root: req.root,
      ...(req.episodeBizId ? { episodeBizId: req.episodeBizId } : {}),
      ...(req.sceneOccurrenceBizId ? { sceneOccurrenceBizId: req.sceneOccurrenceBizId } : {}),
      filePaths: paths,
    })
  },
  'workbench.importCommit': (req) => workbenchApi.importCommit(req),

  // ---------- UI-09 视频生成工作区 ----------
  'videoGen.generate': (req) => videoGenApi.generate(req),
  'videoGen.saveResult': (req) => videoGenApi.saveResult(req),
  'videoGen.adoptResult': (req) => videoGenApi.adoptResult(req),
  'videoGen.rejectResult': (req) => videoGenApi.rejectResult(req),
  'videoGen.deleteResult': (req) => videoGenApi.deleteResult(req),
  'videoGen.redownload': (req) => videoGenApi.redownload(req),
  /** 9.6 外部视频导入：弹框（mp4 / mov，多选）→ 复制 + 建待审核视频版本 */
  'videoImport.import': async (req) => {
    let files = (req.files ?? []).map((f) => String(f ?? '').trim()).filter(Boolean)
    if (files.length === 0) {
      if (!filePicker) return { canceled: true }
      files = await filePicker({
        title: mainI18n.t('mainApi.handlers.titles.importExternalVideos'),
        multi: true,
        filters: [{ name: mainI18n.t('mainApi.handlers.filters.video'), extensions: ['mp4', 'mov'] }],
      })
      if (files.length === 0) return { canceled: true }
    }
    const r = await videoImportApi.import({
      root: req.root,
      episodeBizId: req.episodeBizId,
      shotBizId: req.shotBizId,
      files,
      adoptDirectly: req.adoptDirectly,
    })
    return { ...r, canceled: false }
  },

  // ---------- UI-07 图片生成工作区 ----------
  'assetGen.generateImage': (req) => assetGenApi.generateImage(req),
  'assetGen.generateBatch': (req) => assetGenApi.generateBatch(req),
  'media.saveResult': (req) => mediaApi.saveResult(req),
  'media.openLocation': (req) => mediaApi.openLocation(req, pathOpener),

  // ---------- UI-06 界面八：图片局部优化 ----------
  'imageEdit.create': (req) => imageEditApi.create(req),

  // ---------- UI-11 素材库（全局页面，跨项目） ----------
  'mediaLibrary.import': async (req) => {
    let files = (req.files ?? []).map((f) => String(f ?? '').trim()).filter(Boolean)
    if (files.length === 0) {
      if (!filePicker) return { imported: 0, skipped: 0, rejected: [], files: [], results: [], canceled: true }
      files = await filePicker({
        title: mainI18n.t('mainApi.handlers.titles.importMaterials'),
        multi: true,
        filters: [
          { name: mainI18n.t('mainApi.handlers.filters.materials'), extensions: ['png', 'jpg', 'jpeg', 'webp', 'mp4', 'mov', 'webm', 'mp3', 'wav', 'm4a', 'aac', 'txt', 'md', 'json'] },
        ],
      })
      if (files.length === 0) return { imported: 0, skipped: 0, rejected: [], files: [], results: [], canceled: true }
    }
    return mediaLibraryApi.importFiles({ projectPath: req.projectPath, files })
  },
  'mediaLibrary.hide': (req) => mediaLibraryApi.hide(req),
  'mediaLibrary.restore': (req) => mediaLibraryApi.restore(req),
  'mediaLibrary.trash': (req) => mediaLibraryApi.trash(req),
  'mediaLibrary.purge': (req) => mediaLibraryApi.purge(req),
  'mediaLibrary.locate': (req) => mediaLibraryApi.locate(req, pathOpener),
  'mediaLibrary.relink': (req) => mediaLibraryApi.relink(req),
  'mediaLibrary.rename': (req) => mediaLibraryApi.rename(req),
  'mediaLibrary.importCheck': (req) => mediaLibraryApi.importCheck(req),
  'mediaLibrary.pickFiles': async (req) => {
    if (!filePicker) return { canceled: true, unsupported: true, files: [] }
    const files = await filePicker({
      title: req?.title ?? mainI18n.t('mainApi.handlers.titles.pickMaterials'),
      multi: req?.multi !== false,
      filters: [
        { name: mainI18n.t('mainApi.handlers.filters.materials'), extensions: ['png', 'jpg', 'jpeg', 'webp', 'mp4', 'mov', 'webm', 'mp3', 'wav', 'm4a', 'aac', 'txt', 'md', 'json'] },
      ],
    })
    return { canceled: files.length === 0, files }
  },
  'mediaLibrary.exportFile': async (req) => {
    let targetDir = String(req.targetDir ?? '').trim()
    if (!targetDir) {
      if (!directoryPicker) {
        return {
          ok: false,
          canceled: true,
          exported: [],
          failed: [],
          error: mainI18n.t('mainApi.handlers.errors.exportDirUnsupported'),
        }
      }
      targetDir = (await directoryPicker({ title: mainI18n.t('mainApi.handlers.titles.exportMaterials') })) ?? ''
      if (!targetDir) return { ok: false, canceled: true, exported: [], failed: [] }
    }
    return mediaLibraryApi.exportFiles({
      projectPath: req.projectPath,
      fileBizIds: req.fileBizIds,
      targetDir,
    })
  },
  'mediaLibrary.exportBatch': async (req) => {
    let targetDir = String(req.targetDir ?? '').trim()
    if (!targetDir) {
      if (!directoryPicker) {
        return {
          ok: false,
          canceled: true,
          exported: [],
          failed: [],
          error: mainI18n.t('mainApi.handlers.errors.exportDirUnsupported'),
        }
      }
      targetDir = (await directoryPicker({ title: mainI18n.t('mainApi.handlers.titles.exportMaterialsBatch') })) ?? ''
      if (!targetDir) return { ok: false, canceled: true, exported: [], failed: [] }
    }
    return mediaLibraryApi.exportBatch({ groups: req.groups, targetDir })
  },
  'mediaLibrary.trashBatch': (req) => mediaLibraryApi.trashBatch(req),

  // ---------- UI-12 交付中心 ----------
  'export.plan': (req) => exportApi.plan(req),
  'export.run': (req) => exportApi.run(req),
  'export.records': (req) => exportApi.records(req),
  'export.recordDetail': (req) => exportApi.recordDetail(req),
  'export.openFolder': (req) => exportApi.openFolder(req, pathOpener),

  // ---------- 任务执行基础设施 v1 ----------
  'job.create': (req) => jobsApi.create(req),
  'job.runOnce': (req) => jobsApi.runOnce(req),
  'job.cancel': (req) => jobsApi.cancel(req),
  'job.retry': (req) => jobsApi.retry(req),
  'job.resolveNeedsConfirm': (req) => jobsApi.resolveNeedsConfirm(req),
  'job.batchCreate': (req) => jobsApi.batchCreate(req),

  // ---------- UI-10 任务中心（跨项目） ----------
  'taskCenter.refresh': (req) => taskCenterApi.refresh(req),
  'taskCenter.submitOne': (req) => taskCenterApi.submitOne(req),
  'taskCenter.retry': (req) => taskCenterApi.retry(req),
  'taskCenter.retryBatch': (req) => taskCenterApi.retryBatch(req),
  'taskCenter.cancel': (req) => taskCenterApi.cancel(req),
  'taskCenter.redownload': (req) => taskCenterApi.redownload(req),
  'taskCenter.hideCompleted': (req) => taskCenterApi.hideCompleted(req),
  'taskCenter.pauseQueue': () => taskCenterApi.pauseQueue(),
  'taskCenter.resumeQueue': () => taskCenterApi.resumeQueue(),

}

export const queryHandlers: QueryHandlers = {
  'system.info': () => systemApi.info(),
  'system.launchProject': () => ({ root: launchProjectRoot }),
  'system.defaultProjectDir': () => systemApi.defaultProjectDir(),

  'project.info': (req) => projectApi.info(req),
  'project.overview': (req) => projectApi.overview(req),
  'project.refCheck': (req) => projectApi.refCheck(req),
  'project.hashAudit': (req) => projectApi.hashAudit(req),
  'registry.list': () => registryApi.list(),
  'registry.stats': () => registryApi.stats(),
  'registry.lastOpened': () => registryApi.lastOpened(),
  'registry.startup': (req) => registryApi.startup(req),


  'secret.list': () => secretsApi.list(),
  'secret.backend': () => secretsApi.backend(),
  'provider.get': () => providersApi.get(),

  // ---------- 设置：模型与 API（UI-13） ----------
  'providers.list': () => providersApi.list(),
  'providers.detail': (req) => providersApi.detail(req),
  'providers.listModels': (req) => providersApi.listModels(req),
  'models.list': (req) => providersApi.models(req),
  'providers.defaults': () => providersApi.defaults(),
  'providers.paused': () => providersApi.paused(),

  // ---------- 设置：系统设置（UI-14） ----------
  'settings.get': () => settingsApi.get(),
  'settings.storage': () => settingsApi.storage(),
  'settings.logs': (req) => settingsApi.logs(req),
  'settings.unfinishedTasks': () => settingsApi.unfinishedTasks(),
  'search.global': (req) => searchApi.global(req),
  'settings.about': () => settingsApi.about(),
  'backup.list': (req) => settingsApi.backups(req),
  'backup.check': (req) => settingsApi.checkBackup(req.path),
  'backup.estimate': (req) => settingsApi.estimateBackup(req.root),
  'backup.restoreDiagnostics': (req) => settingsApi.restoreDiagnostics(req),

  'media.video': (req) => mediaApi.video(req),
  'media.audio': (req) => mediaApi.audio(req),
  'style.get': (req) => styleApi.get(req),

  'docImport.packages': (req) => docImportApi.packages(req),
  'docImport.packageDetail': (req) => docImportApi.packageDetail(req),
  // 现有资料 ID 索引（E14-A 5.5）：给「整理创作资料」附在指令后
  'guide.projectAppendix': (req) => guideApi.projectAppendix(req),
  // 规范包清单（内存组装，不读盘）
  'guide.packageContents': () => guideApi.packageContents(),
  'doc.center': (req) => docQueryApi.center(req),
  'doc.versions': (req) => docQueryApi.versions(req),
  'doc.list': (req) => docQueryApi.list(req),
  'doc.detail': (req) => docQueryApi.detail(req),
  'doc.relatedPrompts': (req) => docQueryApi.relatedPrompts(req),

  'media.thumb': (req) => mediaApi.thumb(req),
  'media.original': (req) => mediaApi.original(req),
  'media.verify': (req) => mediaApi.verify(req),
  'media.list': (req) => mediaApi.list(req),
  'mediaLibrary.list': (req) => mediaLibraryApi.list(req),
  'mediaLibrary.detail': (req) => mediaLibraryApi.detail(req),
  'mediaLibrary.stats': (req) => mediaLibraryApi.stats(req),
  'mediaLibrary.references': (req) => mediaLibraryApi.references(req),

  'job.list': (req) => jobsApi.list(req),
  'job.get': (req) => jobsApi.get(req),
  'job.summary': (req) => jobsApi.summary(req),
  'job.pools': () => jobsApi.pools(),
  'taskCenter.list': (req) => taskCenterApi.list(req),
  'taskCenter.summary': (req) => taskCenterApi.summary(req),
  'taskCenter.detail': (req) => taskCenterApi.detail(req),
  'taskCenter.videoContext': (req) => taskCenterApi.videoContext(req),
  'taskCenter.queueState': () => taskCenterApi.queueState(),
  'workbench.listEpisodes': (req) => workbenchApi.listEpisodes(req),
  'workbench.deleteInfo': (req) => workbenchApi.deleteInfo(req),
  'workbench.videoEntry': (req) => workbenchApi.videoEntry(req),
  'workbench.videoContext': (req) => workbenchApi.videoContext(req),
  'workbench.adoptedImages': (req) => workbenchApi.adoptedImages(req),
  'workbench.imageParams': (req) => workbenchApi.imageParams(req),
  'videoGen.models': (req) => videoGenApi.models(req),
  'videoGen.context': (req) => videoGenApi.context(req),
  'videoGen.results': (req) => videoGenApi.results(req),
  'videoGen.history': (req) => videoGenApi.history(req),
  'videoImport.list': (req) => videoImportApi.list(req),
  'assetGen.models': () => assetGenApi.models(),
  'voice.get': (req) => voiceApi.get(req),
  'voice.getProfile': (req) => voiceApi.getProfile(req),
  'voice.resolveShot': (req) => voiceApi.resolveShot(req),
  'imageEdit.models': () => imageEditApi.models(),
  'imageEdit.list': (req) => imageEditApi.list(req),
  'export.materials': (req) => exportApi.materials(req),
}
