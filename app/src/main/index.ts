import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, screen, shell, Tray } from 'electron'
import { appendFileSync, existsSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  CHANNEL,
  type DesktopNotificationInput,
  type EventMessage,
  type InvokeRequest,
  type InvokeResponse,
  type UnsavedStateSnapshot,
} from '@shared/ipc-contract'
import { setAppMeta } from './app-meta.ts'
import { closeQuietly, openDb } from './db/connection.ts'
import {
  commandHandlers,
  onProjectOpened,
  queryHandlers,
  setDesktopNotifier,
  setDirectoryPicker,
  setFilePicker,
  setLaunchProjectRoot,
  setPathOpener,
  setSaveFilePicker,
  shutdownHandlers,
} from './handlers.ts'
import { recoverJobs } from './api/jobs.ts'
import { settingsApi } from './api/settings.ts'
import { setExportProgressSink } from './api/export.ts'
import { setSettingsProgressSink } from './settings/progress.ts'
import { checkpointAllSessions, sessionDb } from './api/session.ts'
import { ensureJobLoop, stopAllJobLoops } from './jobs/loop.ts'
import { registerConfiguredProviders } from './providers/configured.ts'
import { verifyMediaFiles } from './project/media-verify.ts'
import {
  readAppSettings,
  saveWindowState,
  type CloseAction,
  type WindowState,
} from './settings/app-settings.ts'
import { shouldShowDesktopNotification } from './settings/desktop-notifications.ts'
import { logInfo } from './settings/log.ts'
import { restoreWindowBounds, shouldConfirmClose, shouldHideToTray } from './window-state.ts'
import { secondInstanceAction, singleInstanceRole } from './single-instance.ts'
import { buildClosePrompt, emptyUnsavedSnapshot, parseUnsavedSnapshot } from './unsaved-state.ts'
import mainI18n, {
  initMainLanguage,
  setMainLanguageChangedHandler,
  setMainSystemLocale,
} from './i18n.ts'

const rendererUrl = process.env.ELECTRON_RENDERER_URL
/** --smoke：隐藏窗口跑一次端到端自检，结果写文件后退出。Electron 在 Windows 是 GUI 子系统，stdout 抓不到。 */
const SMOKE = process.argv.includes('--smoke')
/** --screenshot <png 路径> [--page <导航序号>]：给界面拍照，拍完退出。开发期自检视觉用。 */
const SHOT_IDX = process.argv.indexOf('--screenshot')
const SHOT_PATH = SHOT_IDX >= 0 ? process.argv[SHOT_IDX + 1] : null
const SHOT_PAGE = (() => {
  const i = process.argv.indexOf('--page')
  return i >= 0 ? Number(process.argv[i + 1]) : 0
})()
/** --eval <js>：截图前在页面里跑一段 JS（验证交互用） */
const SHOT_EVAL = (() => {
  const i = process.argv.indexOf('--eval')
  return i >= 0 ? process.argv[i + 1] : null
})()

/** 用 cwd 而不是 app.getAppPath()：后者在 app ready 之前会抛，日志会静默丢失。 */
const SMOKE_DIR = process.cwd()
/** 非 smoke 模式下也能开日志：设 WORKBENCH_DEBUG=1 */
const DEBUG = SMOKE || process.env.WORKBENCH_DEBUG === '1'

function smokeLog(step: string, extra?: unknown): void {
  if (!DEBUG) return
  const line = `${new Date().toISOString()} ${step}${extra === undefined ? '' : ' ' + JSON.stringify(extra)}\n`
  try { appendFileSync(join(SMOKE_DIR, 'workbench-log.txt'), line, 'utf8') } catch { /* ignore */ }
}

// ---- 受限环境钩子（必须在 app ready 之前）----
// 有些环境下 Chromium 沙箱初始化不了，Electron 会静默退出；userData 若不可写也会静默失败。
// 正式打包运行时不需要这两行。
if (process.env.WORKBENCH_NO_SANDBOX === '1') {
  app.commandLine.appendSwitch('no-sandbox')
}
if (process.env.WORKBENCH_USER_DATA) {
  app.setPath('userData', process.env.WORKBENCH_USER_DATA)
}

// ---- 单实例锁（设计《05-数据库完整性治理》§2 D8 / §4 第 6 步）----
// 必须在建窗口 / 打开工程库之前：第二个实例直接退出，避免两个进程同时写同一个工程库
// （MAX+1 发号与写入会竞争）。工程锁文件（project.lock）属未裁决项，本批不实现。
const singleInstance = singleInstanceRole(app.requestSingleInstanceLock())
if (singleInstance === 'secondary') {
  smokeLog('single-instance-secondary')
  app.quit()
} else {
  app.on('second-instance', () => {
    const windows = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
    const first = windows[0]
    const action = secondInstanceAction({
      count: windows.length,
      minimized: first?.isMinimized() ?? false,
      visible: first?.isVisible() ?? false,
    })
    if (!first || action === 'none') return
    if (action === 'restore-and-focus' && first.isMinimized()) first.restore()
    first.show()
    first.focus()
  })
}

/** Main → Renderer 单向推送。进度一律走这里，Renderer 不轮询。 */
function broadcast(msg: EventMessage): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(CHANNEL.event, msg)
  }
}

// ---- 关闭行为 / 窗口状态（UI-01 §3.2、R-024）----

/** 正在真正退出：before-quit 之后 close 不再弹确认，避免死循环 */
let quitting = false
/** 「退出软件？」确认框已打开：防止连点关闭弹多个 */
let closePromptOpen = false
/** 拖动 / 缩放结束后的节流保存定时器 */
let windowStateTimer: ReturnType<typeof setTimeout> | null = null

/**
 * A-04：Renderer 上报的未保存编辑汇总（按 webContents id 缓存）。
 * 关闭握手只读这份缓存，不向 Renderer 执行 JS；窗口销毁 / 渲染进程退出时清掉。
 */
const unsavedByWebContents = new Map<number, UnsavedStateSnapshot>()

function unsavedSnapshotFor(win: BrowserWindow): UnsavedStateSnapshot {
  return unsavedByWebContents.get(win.webContents.id) ?? emptyUnsavedSnapshot()
}

/**
 * 弹关闭确认（A-04 + R-024 共用）。
 * 返回内容由纯函数 buildClosePrompt 决定：没有需要拦的情况就不弹。
 * 只有用户选「仍要退出 / 退出」才置 quitting 并 app.quit()，避免死循环。
 */
function showClosePrompt(win: BrowserWindow, action: CloseAction, unsaved: UnsavedStateSnapshot): void {
  if (closePromptOpen) return
  const content = localizeClosePrompt(
    buildClosePrompt({ closeAction: action, quitting, unsaved }),
    action,
    unsaved,
  )
  if (!content) return
  closePromptOpen = true
  void dialog.showMessageBox(win, { ...content }).then(({ response }) => {
    closePromptOpen = false
    if (response === 1) {
      quitting = true
      app.quit()
    }
  }).catch((err) => {
    closePromptOpen = false
    smokeLog('close-prompt-failed', (err as Error)?.message ?? String(err))
  })
}

/** 关闭确认保持纯函数的中文默认值（供单测），主进程按当前语言重写显示文案。 */
function localizeClosePrompt(
  content: ReturnType<typeof buildClosePrompt>,
  closeAction: CloseAction,
  unsaved: UnsavedStateSnapshot,
): ReturnType<typeof buildClosePrompt> {
  if (!content || mainI18n.language !== 'en-US') return content
  const count = Math.max(0, Math.min(unsaved.count, unsaved.keys.length))
  const t = mainI18n.t.bind(mainI18n)
  if (count === 0) {
    return {
      ...content,
      title: t('main.close.title'),
      message: t('main.close.quitMessage'),
      detail: t('main.close.baseDetail'),
      buttons: [t('common.cancel'), t('main.close.quit')],
    }
  }
  const labels = unsaved.labels.slice(0, count).filter((l) => l.trim().length > 0).join(', ')
    || t('main.close.unsavedCount', { count })
  return {
    ...content,
    title: t('main.close.title'),
    message: closeAction === 'prompt'
      ? t('main.close.unsavedPrompt', { count })
      : t('main.close.unsavedQuit', { count }),
    detail: t('main.close.unsavedDetail', { labels, base: t('main.close.baseDetail') }),
    buttons: [t('common.cancel'), t('main.close.stillQuit')],
  }
}

/**
 * 托盘图标（E-43 / R-024）。内嵌 32×32 PNG data URL，避免依赖打包资源路径；
 * 只在用户选择「最小化到托盘」并第一次关闭窗口时创建。
 */
const TRAY_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAcklEQVR4nO3XMQrAIBQD0H+LDp28UQ/dM/Q6Cg6FQkXQSMznD5nzxsSOM1kjGZzfntWlXQyj/INglb+IADDLa7QA13MHAI7QBCARugAUQhuAQOgDZhEQwAzCD2AU4QswgtAaJKsA9FEagC2u2RbnlHLPC5kGh8EexYCBAAAAAElFTkSuQmCC'

let tray: Tray | null = null

/** 显示 / 恢复主窗口（托盘菜单、双击托盘、二次启动共用） */
function showMainWindow(): void {
  const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
  if (!win) {
    createWindow()
    return
  }
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function buildTrayMenu(): Electron.Menu {
  return Menu.buildFromTemplate([
    { label: mainI18n.t('main.showMainWindow'), click: () => showMainWindow() },
    { type: 'separator' },
    { label: mainI18n.t('main.trayBackgroundTasks'), enabled: false },
    { type: 'separator' },
    {
      label: mainI18n.t('main.quit'),
      click: () => {
        const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
        if (!win) {
          quitting = true
          app.quit()
          return
        }
        const unsaved = unsavedSnapshotFor(win)
        if (unsaved.count === 0) {
          quitting = true
          app.quit()
          return
        }
        // 托盘菜单的「退出」是真退出：有未保存编辑时同样先确认
        if (!win.isVisible()) win.show()
        showClosePrompt(win, 'quit', unsaved)
      },
    },
  ])
}

/** 语言切换后刷新已存在的托盘文案；托盘尚未创建时保持惰性创建。 */
function refreshTrayLanguage(): void {
  if (!tray || tray.isDestroyed()) return
  tray.setToolTip(mainI18n.t('main.trayTooltip'))
  tray.setContextMenu(buildTrayMenu())
}

/** 创建托盘（幂等）；托盘菜单提供「显示主窗口 / 退出」。 */
function ensureTray(): Tray {
  if (tray && !tray.isDestroyed()) return tray
  const icon = nativeImage.createFromDataURL(TRAY_ICON_DATA_URL)
  tray = new Tray(icon.resize({ width: 16, height: 16 }))
  tray.setToolTip(mainI18n.t('main.trayTooltip'))
  tray.setContextMenu(buildTrayMenu())
  tray.on('double-click', () => showMainWindow())
  return tray
}

function destroyTray(): void {
  if (tray && !tray.isDestroyed()) tray.destroy()
  tray = null
}

function windowStateOf(win: BrowserWindow): WindowState {
  return {
    // 最大化时 getBounds() 返回的是屏幕边界；用 getNormalBounds() 保存还原后的位置尺寸。
    bounds: win.getNormalBounds(),
    maximized: win.isMaximized(),
  }
}

function persistWindowState(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  try {
    saveWindowState(windowStateOf(win))
  } catch (e) {
    smokeLog('window-state-save-failed', (e as Error)?.message ?? String(e))
  }
}

function scheduleWindowStateSave(win: BrowserWindow): void {
  if (windowStateTimer) clearTimeout(windowStateTimer)
  windowStateTimer = setTimeout(() => {
    windowStateTimer = null
    persistWindowState(win)
  }, 500)
}

/** Electron 通知对象必须持有引用，否则可能在点击前被 GC。 */
const liveNotifications = new Set<Notification>()

function showDesktopNotification(input: DesktopNotificationInput): { shown: boolean; reason?: string } {
  const focused = BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.isFocused())
  const kind = input.kind === 'system' ? 'system' : 'task'
  if (!shouldShowDesktopNotification(readAppSettings(), focused, kind)) {
    return { shown: false, reason: focused ? 'window-focused' : 'disabled' }
  }
  if (!Notification.isSupported()) return { shown: false, reason: 'unsupported' }

  const title = String(input.title ?? '').trim() || mainI18n.t('app.name')
  const body = String(input.body ?? '').trim()
  const notification = new Notification({ title, body })
  liveNotifications.add(notification)
  notification.on('close', () => liveNotifications.delete(notification))
  notification.on('click', () => {
    liveNotifications.delete(notification)
    const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    if (input.projectPath && input.jobBizId) {
      win.webContents.send(CHANNEL.event, {
        name: 'notification.task',
        payload: { projectPath: input.projectPath, jobBizId: input.jobBizId },
      })
    }
  })
  notification.show()
  return { shown: true }
}

function registerIpc(): void {
  ipcMain.handle(CHANNEL.invoke, async (_e, req: InvokeRequest): Promise<InvokeResponse> => {
    try {
      if (req?.kind === 'cmd') {
        const h = commandHandlers[req.name as keyof typeof commandHandlers]
        if (!h) return { ok: false, error: { message: mainI18n.t('main.unknownCommand', { name: req.name }), code: 'unknownCommand' } }
        return { ok: true, data: await h(req.payload as never) }
      }
      if (req?.kind === 'query') {
        const h = queryHandlers[req.name as keyof typeof queryHandlers]
      if (!h) return { ok: false, error: { message: mainI18n.t('main.unknownQuery', { name: req.name }), code: 'unknownQuery' } }
        return { ok: true, data: await h(req.payload as never) }
      }
    return { ok: false, error: { message: mainI18n.t('main.badRequest'), code: 'badRequest' } }
    } catch (err) {
      const e = err as Error & { code?: string }
      // code 一起送过去：界面按 code 分支（editConflict / referenced …），不用认文案
      return { ok: false, error: { message: e?.message ?? String(err), code: e?.code } }
    }
  })
  // A-04：渲染层未保存编辑状态，单向同步；只保存校验后的快照，不写盘。
  ipcMain.on(CHANNEL.unsaved, (event, raw: unknown) => {
    const snapshot = parseUnsavedSnapshot(raw)
    unsavedByWebContents.set(event.sender.id, snapshot)
    smokeLog('unsaved-state', { count: snapshot.count, keys: snapshot.keys })
  })
}

function createWindow(): BrowserWindow {
  const saved = readAppSettings().windowState
  const displays = screen.getAllDisplays().map((d) => d.workArea)
  const primary = screen.getPrimaryDisplay().workArea
  const restored = restoreWindowBounds(saved, displays, primary)

  const win = new BrowserWindow({
    x: restored.bounds.x,
    y: restored.bounds.y,
    width: restored.bounds.width,
    height: restored.bounds.height,
    minWidth: 1180,
    minHeight: 700,
    show: false,
    backgroundColor: '#171B21',
        title: mainI18n.t('app.name'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })
  const wcId = win.webContents.id

  // 拖动 / 缩放结束时节流保存；真正退出时在 close / before-quit 里再存一次。
  win.on('resize', () => scheduleWindowStateSave(win))
  win.on('move', () => scheduleWindowStateSave(win))

  // R-024：quit 直接退出；prompt 先弹应用内确认；tray 隐藏到托盘（E-43）。
  win.on('close', (e) => {
    if (windowStateTimer) {
      clearTimeout(windowStateTimer)
      windowStateTimer = null
    }
    persistWindowState(win)
    const action = readAppSettings().closeAction
    if (shouldHideToTray(action, quitting)) {
      // 隐藏而不是关闭：任务轮询 / 文件核对 / 已提交的云端任务都继续，任务记录不删。
      e.preventDefault()
      win.hide()
      ensureTray()
      logInfo('app', '窗口已最小化到托盘；后台任务继续运行')
      return
    }
    if (!shouldConfirmClose(action, quitting)) {
      // closeAction='quit'（或正在退出）：平时直接放行；
      // 只有「这次真的会关窗」且还有未保存编辑时才拦截确认。托盘隐藏已在上面返回。
      if (quitting) return
      const unsaved = unsavedSnapshotFor(win)
      if (unsaved.count === 0) return
      e.preventDefault()
      showClosePrompt(win, action, unsaved)
      return
    }
    e.preventDefault()
    if (quitting || closePromptOpen) return
    showClosePrompt(win, action, unsavedSnapshotFor(win))
  })

  if (!SMOKE) {
    win.once('ready-to-show', () => {
      smokeLog('ready-to-show')
      if (restored.maximized) win.maximize()
      win.show()
    })
  }

  win.on('closed', () => {
    unsavedByWebContents.delete(wcId)
    smokeLog('window-closed')
  })
  win.webContents.on('did-fail-load', (_e, code, desc, url) => smokeLog('did-fail-load', { code, desc, url }))
  win.webContents.on('render-process-gone', (_e, details) => {
    unsavedByWebContents.delete(wcId)
    smokeLog('render-process-gone', details)
  })
  win.webContents.on('preload-error', (_e, preloadPath, error) => {
    smokeLog('preload-error', { preloadPath, error: String(error) })
  })
  win.webContents.on('console-message', (_e, level, message) => {
    smokeLog('renderer-console', { level, message })
  })

  // 外链一律走系统浏览器，不在应用内开窗
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  /**
   * 输入框右键菜单（剪切/复制/粘贴/全选）。
   * Electron 默认不弹任何菜单 —— 不给就得用 Ctrl+V，用户会以为"粘贴不了"。
   */
  win.webContents.on('context-menu', (_e, params) => {
    if (!params.isEditable) return
    const menu = Menu.buildFromTemplate([
      { role: 'cut', label: mainI18n.t('main.cut') },
      { role: 'copy', label: mainI18n.t('main.copy') },
      { role: 'paste', label: mainI18n.t('main.paste') },
      { type: 'separator' },
      { role: 'selectAll', label: mainI18n.t('main.selectAll') },
    ])
    menu.popup({ window: win })
  })

  if (rendererUrl) void win.loadURL(rendererUrl)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))

  return win
}

/** 给界面拍照：切到指定导航页 → 等渲染 → 存 PNG → 退出。 */
async function runScreenshot(win: BrowserWindow, outPath: string): Promise<void> {
  smokeLog('screenshot-mode', { outPath, page: SHOT_PAGE })
  win.webContents.on('console-message', (_e, level, message) => {
    smokeLog('renderer-console', { level, message })
  })

  win.webContents.once('did-finish-load', async () => {
    try {
      // 必须真正显示出来：隐藏窗口的 capturePage 会一直挂着
      win.show()
      win.focus()
      await new Promise((r) => setTimeout(r, 1500))

      // 按导航序号点一下（0 = 默认页）
      if (SHOT_PAGE > 0) {
        const n = await win.webContents.executeJavaScript(`(() => {
          const btns = document.querySelectorAll('.nav button')
          const b = btns[${SHOT_PAGE}]
          if (b) b.click()
          return btns.length
        })()`)
        smokeLog('nav-clicked', { page: SHOT_PAGE, buttons: n })
        await new Promise((r) => setTimeout(r, 1500))
      }

      if (SHOT_EVAL) {
        const r = await win.webContents.executeJavaScript(SHOT_EVAL)
        smokeLog('eval-result', r)
        await new Promise((r2) => setTimeout(r2, 4500))
      }

      const img = await Promise.race([
        win.webContents.capturePage(),
        new Promise<null>((r) => setTimeout(() => r(null), 8000)),
      ])
      if (!img) throw new Error('capturePage 超时（窗口可能没真正显示）')
      writeFileSync(outPath, img.toPNG())
      smokeLog('screenshot-saved', { outPath, bytes: img.toPNG().length })
    } catch (e) {
      smokeLog('screenshot-failed', (e as Error).message)
    } finally {
      app.exit(0)
    }
  })
}

/** 端到端自检：Renderer 里的 window.api 真的能打到 Main，再打回来。 */
async function runSmoke(win: BrowserWindow): Promise<void> {  const out: Record<string, unknown> = { startedAt: new Date().toISOString() }
  smokeLog('window-created')

  const smokeRoot = join(SMOKE_DIR, '.smoke-project')

  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    smokeLog('did-fail-load', { code, desc, url })
  })
  win.webContents.on('render-process-gone', (_e, details) => {
    smokeLog('render-process-gone', details)
  })
  win.webContents.on('console-message', (_e, level, message) => {
    smokeLog('renderer-console', { level, message })
  })

  win.webContents.once('did-finish-load', async () => {
    smokeLog('did-finish-load')
    try {
      const r = await win.webContents.executeJavaScript(`(async () => {
        const hasApi = typeof window.api === 'object' && window.api !== null
        if (!hasApi) return { hasApi: false, error: 'window.api 不存在' }
          // 新基线：没有工程时整屏是项目列表，有工程时是导航 + 各个面板。
          // 两种都算「界面挂上了」，不再假定默认页是剧本页。
          // 冷启动时首屏可能要几百毫秒到几秒，轮询等待（最多 5 秒）避免把加载中误判为未挂载。
          let hasPanel = false
          for (let i = 0; i < 50 && !hasPanel; i++) {
            await new Promise((r) => setTimeout(r, 100))
            const hasShell = !!document.querySelector('.app-shell')
            const hasNavOrList = !!document.querySelector('.app-nav') || !!document.querySelector('.projects-page')
            hasPanel = hasShell && hasNavOrList
          }
        const info = await window.api.query('system.info')
        const pong = await window.api.cmd('system.ping', { echo: 'smoke' })

        // ---- W6：建工程 + 读回 + 幂等 ----
        const root = ${JSON.stringify(smokeRoot)}
        const created = await window.api.cmd('project.create', { root, name: '自检项目' })
        const readback = await window.api.query('project.info', { root })
        const again = await window.api.cmd('project.create', { root, name: '自检项目' })

        // ---- 新基线：工程概况（只读） ----
        const overview = await window.api.query('project.overview', { root })

        return {
          hasApi: true,
          hasPanel,
          electron: info.electron, chrome: info.chrome, node: info.node,
          platform: info.platform,
          pong: pong.pong, echo: pong.echo, at: pong.at,
          hasNodeRequire: typeof require !== 'undefined',
          project: {
            created, readback,
            idempotent: again.isNew === false && again.entityId === created.entityId,
            overview,
          },
        }
      })()`)
      Object.assign(out, { renderer: r })
      out.pass =
        r?.hasApi === true &&
        r?.hasPanel === true &&
        r?.pong === true &&
        r?.hasNodeRequire === false &&
        r?.project?.overview !== null && typeof r?.project?.overview === 'object'
    } catch (e) {
      out.pass = false
      out.error = (e as Error)?.message ?? String(e)
    }

    // ---- Main 侧独立核对磁盘事实（不信 Renderer 回报 ----
    const checks: Record<string, boolean> = {}
    try {
      const dbFile = join(smokeRoot, 'project.db')
      checks.dbExists = existsSync(dbFile)
      checks.rootManifest = existsSync(join(smokeRoot, 'manifest.json'))
      checks.snapshot = existsSync(join(smokeRoot, 'project.json'))
      // 新目录规范：media / imports / exports / backups / logs + 保留目录
      checks.dirMedia = existsSync(join(smokeRoot, 'media'))
      checks.dirImports = existsSync(join(smokeRoot, 'imports'))
      checks.dirScripts = existsSync(join(smokeRoot, 'imports', 'scripts'))
      checks.dirExports = existsSync(join(smokeRoot, 'exports'))
      checks.dirBackups = existsSync(join(smokeRoot, 'backups'))
      checks.dirLogs = existsSync(join(smokeRoot, 'logs'))
      checks.dirTrash = existsSync(join(smokeRoot, '_回收站'))
      checks.dirCache = existsSync(join(smokeRoot, '.cache'))
      checks.snapshotReadonly = snapshotIsReadonly(join(smokeRoot, 'project.json'))
      // 打开库数一下表，确认迁移真跑了
      const db = openDb(dbFile)
      try {
        const t = db.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'`).get() as { n: number }
        checks.tables = (t?.n ?? 0) >= 20
        const v = db.prepare(`SELECT value FROM meta WHERE key='schema_version'`).get() as { value?: string }
        checks.schemaVersion = Number(v?.value ?? 0) >= 1
      } finally { closeQuietly(db) }
    } catch (e) {
      checks.error = false
      out.diskError = (e as Error)?.message ?? String(e)
    }
    out.disk = checks
    if (Object.values(checks).some((v) => v !== true)) out.pass = false

    out.main = {
      electron: process.versions.electron,
      node: process.versions.node,
      chrome: process.versions.chrome,
    }
    out.finishedAt = new Date().toISOString()
    smokeLog('result', out.pass)
    try {
      writeFileSync(join(SMOKE_DIR, 'smoke-result.json'), JSON.stringify(out, null, 2), 'utf8')
    } catch { /* 写不进就靠日志 */ }
    app.exit(out.pass ? 0 : 3)
  })
}

/** Windows 上只读位体现为「写权限位被清掉」 */
function snapshotIsReadonly(file: string): boolean {
  try {
    const st = statSync(file)
    return (st.mode & 0o200) === 0
  } catch {
    return false
  }
}

smokeLog('module-loaded', { argv: process.argv.slice(0, 4) })

// --project <路径>：启动即打开某个工程（开发与「用这个应用打开」都用得上）
// 只在主实例里做：第二个实例已 app.quit()，绝不能再碰工程库（设计 §2 D8）。
if (singleInstance === 'primary') {
  const i = process.argv.indexOf('--project')
  const p = i >= 0 ? process.argv[i + 1] : undefined
  if (p) {
    setLaunchProjectRoot(p)
    // 关掉不丢：上次残留的 running 任务放回队列
    const r = onProjectOpened(p)
    if (r.recovered > 0) smokeLog('queue-recovered', String(r.recovered))
    // 素材文件核对（13.2 第 6 条）：只写日志，不弹窗、不改数据
    try {
      const mv = verifyMediaFiles(sessionDb(p), p)
      if (mv.missing.length > 0) {
        console.warn(`[media-verify] ${mv.missing.length}/${mv.checked} 个已登记素材文件缺失或为空`)
        smokeLog('media-missing', JSON.stringify({ checked: mv.checked, missing: mv.missing.length }))
      }
    } catch (e) {
      smokeLog('media-verify-failed', (e as Error)?.message ?? String(e))
    }
    // 新任务链路（doc_job）启动恢复：重查云端 / 重取结果，不重提已接受任务（8.6）
    void recoverJobs(p)
      .then((j) => { if (j.scanned > 0) smokeLog('jobs-recovered', JSON.stringify(j)) })
      .catch((e) => smokeLog('jobs-recover-failed', (e as Error)?.message ?? String(e)))
  }
}
app.whenReady().then(() => {
  // 第二个实例已 app.quit()：不再注册 IPC / 建窗口 / 起调度
  if (singleInstance === 'secondary') return
  smokeLog('app-ready')
  setAppMeta({
    name: app.getName(),
    version: app.getVersion(),
    dataDir: app.getPath('userData'),
    documentsDir: app.getPath('documents'),
  })
  setMainSystemLocale(app.getLocale())
  setMainLanguageChangedHandler(refreshTrayLanguage)
  initMainLanguage()
  smokeLog('language-ready', mainI18n.language)
  try {
    // 把 providers.json 里已配置的服务商注册进注册表（没配置就只留 mock）
    try {
      const providers = registerConfiguredProviders()
      if (providers.length > 0) smokeLog('providers-registered', providers.join(','))
    } catch (e) {
      smokeLog('providers-register-failed', (e as Error)?.message ?? String(e))
    }
    registerIpc()
    // 系统目录选择器：只在真实 Electron 里注入；api 层不碰 electron。
    // 必须挂到窗口上（模态），否则对话框可能出现在窗口后面，用户以为"点了没反应"。
    setDirectoryPicker(async ({ title, defaultPath }) => {
      const opts = {
        title: title ?? mainI18n.t('main.pickDirectoryTitle'),
        properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[],
        buttonLabel: mainI18n.t('main.pickDirectoryButton'),
        ...(defaultPath ? { defaultPath } : {}),
      }
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts)
      return r.canceled ? null : (r.filePaths[0] ?? null)
    })
    // 打开目录 / 文件（素材交付结果区）：同样只在真实 Electron 里注入
    setPathOpener((target) => shell.openPath(target))
    // 文件选择器（导入原始文件用）：同样只在真实 Electron 里注入
    setFilePicker(async ({ title, multi, filters }) => {
      const opts = {
        title: title ?? mainI18n.t('main.pickFileTitle'),
        properties: (multi ? ['openFile', 'multiSelections'] : ['openFile']) as ('openFile' | 'multiSelections')[],
        buttonLabel: mainI18n.t('main.pickFileButton'),
        ...(filters ? { filters } : {}),
      }
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts)
      return r.canceled ? [] : r.filePaths
    })
    // 保存文件对话框（导出 Excel 用）
    setSaveFilePicker(async ({ title, defaultPath, filters }) => {
      const opts = {
        title: title ?? mainI18n.t('main.saveFileTitle'),
        defaultPath,
        filters,
        buttonLabel: mainI18n.t('main.saveFileButton'),
      }
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      const r = parent ? await dialog.showSaveDialog(parent, opts) : await dialog.showSaveDialog(opts)
      return r.canceled || !r.filePath ? null : r.filePath
    })
    // 桌面通知：Electron Notification 只在 main 层出现
    setDesktopNotifier(showDesktopNotification)
    // 交付进度（U12-01）：领域层按真实完成数量回调，这里推给渲染进程。
    // 没收到事件时界面只显示「导出中」不确定进度，不伪造百分比。
    setExportProgressSink((progress) => {
      broadcast({ name: 'export.progress', payload: progress })
    })
    // 备份 / 缓存清理进度（U14-02 / U14-14）：主进程按真实阶段推送，界面只接收展示。
    setSettingsProgressSink((progress) => {
      broadcast({ name: 'settings.progress', payload: progress })
    })
    smokeLog('ipc-registered')
    const win = createWindow()
    smokeLog('createWindow-returned')
    if (SMOKE) { void runSmoke(win); return }
    if (SHOT_PATH) { void runScreenshot(win, SHOT_PATH); return }
    broadcast({ name: 'system.ready', payload: { at: Date.now() } })

    // UI-14 §5.3-C：启动时检查更新（默认关）。失败只写日志，不阻塞、不弹窗、不安装。
    if (readAppSettings().updateCheck) {
      void settingsApi.checkUpdates()
        .then((r) => {
          if (!r.configured) logInfo('update', '启动检查更新：未配置更新服务')
          else if (r.status === 'update_available') logInfo('update', `启动检查更新：发现新版本 ${r.latestVersion ?? ''}`)
          else if (r.status === 'up_to_date') logInfo('update', '启动检查更新：当前已是最新版本')
          else logInfo('update', `启动检查更新失败：${r.error ?? '未知错误'}`)
        })
        .catch((e) => logInfo('update', `启动检查更新失败：${(e as Error)?.message ?? String(e)}`))
    }

    // 起了窗口就开始新任务链路的轮询执行器（有工程才起）。没配凭据也能起，只是不会真花钱。
    const launchRoot = process.argv[process.argv.indexOf('--project') + 1]
    if (process.argv.includes('--project') && launchRoot) {
      // 新任务链路（doc_job）的轮询执行器：每 5 秒跑一轮。
      // 走 ensureJobLoop：同一库只起一个；从界面打开工程建任务时也会复用它。
      try {
        ensureJobLoop(sessionDb(launchRoot), launchRoot, {
          onError: (e) => smokeLog('job-loop-failed', (e as Error)?.message ?? String(e)),
        })
        smokeLog('job-loop-started', launchRoot)
      } catch (e) {
        smokeLog('job-loop-start-failed', (e as Error)?.message ?? String(e))
      }
    }

    app.on('activate', () => {
      const existing = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
      if (existing) {
        existing.show()
        existing.focus()
      } else createWindow()
    })
  } catch (e) {
    smokeLog('error', (e as Error)?.message ?? String(e))
    if (SMOKE) app.exit(4)
  }
}).catch((e) => {
  smokeLog('whenReady-rejected', (e as Error)?.message ?? String(e))
})

app.on('window-all-closed', () => {
  smokeLog('window-all-closed')
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  smokeLog('before-quit')
  // 退出前保存窗口状态；close 里可能已经存过，这里再存一次是幂等的。
  quitting = true
  destroyTray()
  if (windowStateTimer) {
    clearTimeout(windowStateTimer)
    windowStateTimer = null
  }
  for (const w of BrowserWindow.getAllWindows()) persistWindowState(w)
  // 收尾：先停轮询与旧调度（别在关库的时候还在写），再关会话。
  // 注意：这里只停本地查询/轮询，**不取消**已提交到云端的任务（UI-01 §3.4 / R-024）。
  try {
    stopAllJobLoops()
  } catch (e) { smokeLog('job-loop-stop-failed', String(e)) }
  // 退出前对各工程做一次 WAL checkpoint（设计 §2 D6）：必须在关会话之前，且只收尾不删数据。
  try {
    const cp = checkpointAllSessions()
    if (cp.checked > 0) smokeLog('wal-checkpoint', JSON.stringify(cp))
  } catch (e) { smokeLog('wal-checkpoint-failed', String(e)) }
  try { shutdownHandlers() } catch (e) { smokeLog('shutdown-failed', String(e)) }
})
process.on('uncaughtException', (e) => smokeLog('uncaughtException', String(e)))
process.on('unhandledRejection', (e) => smokeLog('unhandledRejection', String(e)))
