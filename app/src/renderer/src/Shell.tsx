/**
 * UI-01 应用外壳。
 *
 *   ApplicationToolbar 48
 *   ApplicationBody
 *     MainNavigation 216 / 64
 *     Workspace
 *       PageTitleBar 56
 *       Content
 *
 * 全局导航与项目内部导航互斥；没有当前项目时显示全局导航与「我的项目」。
 * 全局搜索未实现 → 不显示按钮；面板拖动、快捷键本次不做。
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AssetType, ProjectListItem } from '@shared/ipc-contract'
import { useProject } from './project-context'
import { useTheme } from './theme'
import { useAppState } from './state/app-state'
import { useTaskShell } from './state/tasks'
import {
  Button,
  GlobalSearch,
  LoadingBlock,
  Tooltip,
  isEditableTarget,
  resolveGlobalShortcut,
  type GlobalSearchItemLike,
  type GlobalShortcutAction,
} from './ui'
import { runGlobalSearch, type GlobalSearchData } from './global-search-data'
import { Icon, type IconName } from './icons'
import PageTitleBar from './PageTitleBar'
import MyProjectsPage from './MyProjectsPage'
import TaskCenterPage from './TaskCenterPage'
import MediaLibraryPage from './MediaLibraryPage'
import SettingsPage from './SettingsPage'
import ProjectSettingsPage from './ProjectSettingsPage'
import OverviewPanel from './OverviewPanel'
import { filterArchived } from './projects-visibility'
import i18n from './i18n'
import DocPanel, { type DocPanelFocus } from './DocPanel'
import AssetPanel, { type AssetFocus } from './AssetPanel'
import WorkbenchPanel from './WorkbenchPanel'
import ExportPanel from './ExportPanel'
import './shell.css'

type GlobalView = 'projects' | 'tasks' | 'library' | 'settings'
type ProjectView =
  | 'overview'
  | 'docs'
  | 'assets'
  | 'workbench'
  | 'exports'
  | 'project-settings'
type Route =
  | { kind: 'global'; view: GlobalView }
  | { kind: 'project'; view: ProjectView }

type ToolbarMenu = 'project' | 'theme' | null

const GLOBAL_ITEMS: { view: GlobalView; labelKey: string; icon: IconName }[] = [
  { view: 'projects', labelKey: 'shell.nav.projects', icon: 'projects' },
  { view: 'tasks', labelKey: 'shell.nav.tasks', icon: 'tasks' },
  { view: 'library', labelKey: 'shell.nav.library', icon: 'library' },
]

const PROJECT_ITEMS: { view: ProjectView; labelKey: string; icon: IconName }[] = [
  { view: 'overview', labelKey: 'shell.nav.overview', icon: 'overview' },
  { view: 'docs', labelKey: 'shell.nav.docs', icon: 'docs' },
  { view: 'assets', labelKey: 'shell.nav.assets', icon: 'assets' },
  { view: 'workbench', labelKey: 'shell.nav.workbench', icon: 'storyboard' },
  { view: 'exports', labelKey: 'shell.nav.exports', icon: 'delivery' },
]

const PROJECT_TITLE_KEY: Record<Exclude<ProjectView, 'project-settings'>, string> = {
  overview: 'shell.nav.overview',
  docs: 'shell.nav.docs',
  assets: 'shell.nav.assets',
  workbench: 'shell.nav.workbench',
  exports: 'shell.nav.exports',
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function readCollapsed(): boolean {
  try {
    const v = localStorage.getItem('wb.nav.collapsed')
    if (v === '1') return true
    if (v === '0') return false
  } catch { /* 隐私模式 */ }
  return typeof window !== 'undefined' && window.innerWidth < 1360
}

const GLOBAL_VIEWS: GlobalView[] = ['projects', 'tasks', 'library', 'settings']
const PROJECT_VIEWS: ProjectView[] = [
    'overview', 'docs', 'assets', 'workbench', 'exports', 'project-settings',
]

/** A-02：按文档 §6.6 记住当前导航选中项（与「上次项目」分开存） */
function readSavedRoute(): Route | null {
  try {
    const raw = localStorage.getItem('wb.nav.route')
    if (!raw) return null
    const parsed = JSON.parse(raw) as { kind?: string; view?: string }
    if (parsed.kind === 'global' && GLOBAL_VIEWS.includes(parsed.view as GlobalView)) {
      return { kind: 'global', view: parsed.view as GlobalView }
    }
    if (parsed.kind === 'project' && PROJECT_VIEWS.includes(parsed.view as ProjectView)) {
      return { kind: 'project', view: parsed.view as ProjectView }
    }
  } catch { /* 隐私模式 / 坏数据 */ }
  return null
}

function routeKey(route: Route): string {
  return `${route.kind}:${route.view}`
}

export default function Shell(): React.JSX.Element {
  const { t } = useTranslation()
  const { root, projName, ready, openProject } = useProject()
  const { theme, setTheme } = useTheme()
  const {
    appPhase, appError, projectPhase, projectError,
    notify, notifyToast, notifySticky, setProjectPhase, beginProjectOpen, reportProjectFailure, clearAppError,
  } = useAppState()
  // 任务状态由任务服务（App 级 TasksProvider）维护，外壳只订阅角标（不订阅每轮轮询都会变的明细）
  const tasks = useTaskShell()
  const badge = tasks.unfinished
  const savedRouteRef = useRef<Route | null>(readSavedRoute())
  const [route, setRoute] = useState<Route>(() => {
    const saved = savedRouteRef.current
    return saved && saved.kind === 'global' ? saved : { kind: 'global', view: 'projects' }
  })
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const [menu, setMenu] = useState<ToolbarMenu>(null)
  const [switchRows, setSwitchRows] = useState<ProjectListItem[]>([])
  const [switchLoading, setSwitchLoading] = useState(false)

  const [focusShot, setFocusShot] = useState<{
    shotBizId: string
    episodeBizId: string | null
    token: number
  } | null>(null)
  const [focusAsset, setFocusAsset] = useState<AssetFocus | null>(null)
  /** B-28：从分镜工作台进入资产工作台时为 true，资产页据此提供「返回分镜」 */
  const [assetFromWorkbench, setAssetFromWorkbench] = useState(false)
  /** A-15：概览「查看全部」→ 任务中心只筛待处理任务 */
  const [taskListFocus, setTaskListFocus] = useState<{ pendingOnly: boolean; token: number } | null>(null)

  // UI-15 §21 全局搜索 + §22 快捷键
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchData, setSearchData] = useState<GlobalSearchData | null>(null)
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const searchToken = useRef(0)
  /** 搜索跳转到资料 / 素材库里定位 */
  const [docFocus, setDocFocus] = useState<DocPanelFocus | null>(null)
  const [libraryFocus, setLibraryFocus] = useState<{
    projectPath?: string
    keyword: string
    token: number
    /** A-14：概览「视频」统计卡进入素材库时只筛视频 */
    type?: 'video'
    /** U11-11：全局搜索命中素材时带素材 ID，进入后自动打开详情 */
    fileBizId?: string
  } | null>(null)
  /** 启动检查只跑一次；系统异常通知同一条错误只发一次 */
  const startupChecked = useRef(false)
  const systemNotified = useRef<string | null>(null)

  // 全局任务通知点击：切到任务中心，任务中心再按 taskFocus 定位详情
  useEffect(() => {
    if (tasks.taskFocus) setRoute({ kind: 'global', view: 'tasks' })
  }, [tasks.taskFocus])

  // B-28：离开资产页就清掉「从分镜进入」标记，避免下次从别处进入仍显示「返回分镜」
  useEffect(() => {
    if (!(route.kind === 'project' && route.view === 'assets')) setAssetFromWorkbench(false)
  }, [route])

  const enterProject = useCallback(async (path: string): Promise<void> => {
    beginProjectOpen()
    try {
      await openProject(path)
      setRoute({ kind: 'project', view: 'overview' })
    } catch (e) {
      reportProjectFailure(e)
      throw e
    }
  }, [openProject, beginProjectOpen, reportProjectFailure])

  const returnToProjects = useCallback(async (): Promise<void> => {
    setMenu(null)
    beginProjectOpen()
    try {
      await openProject('')
      setProjectPhase('none')
      setRoute({ kind: 'global', view: 'projects' })
    } catch (e) {
      reportProjectFailure(e)
    }
  }, [openProject, beginProjectOpen, reportProjectFailure, setProjectPhase])

  const openShot = useCallback((shotBizId: string, episodeBizId: string | null) => {
    setFocusShot({ shotBizId, episodeBizId, token: Date.now() })
    setRoute({ kind: 'project', view: 'workbench' })
  }, [])

  const openAsset = useCallback((assetType: AssetType, assetBizId: string) => {
    setFocusAsset({ assetType, assetBizId, token: Date.now() })
    setRoute({ kind: 'project', view: 'assets' })
  }, [])

  /** B-28：分镜工作台 → 资产工作台（保留返回入口） */
  const openAssetFromWorkbench = useCallback((assetType: AssetType, assetBizId: string) => {
    setAssetFromWorkbench(true)
    openAsset(assetType, assetBizId)
  }, [openAsset])

  /**
   * U10-01：任务中心视频任务 → UI-09。
   * 上下文由主进程按**提交时快照**构造（镜头 + 输入图片版本），再定位到该任务。
   */
  const openVideoFromTask = useCallback(async (
    projectPath: string,
    jobBizId: string,
  ): Promise<void> => {
    try {
      if (projectPath !== root) await openProject(projectPath)
      const r = await window.api.query('taskCenter.videoContext', { projectPath, jobBizId })
      openShot(r.context.shotBizId, r.context.episodeBizId || null)
      setRoute({ kind: 'project', view: 'workbench' })
    } catch (e) {
      notify(i18n.t('shell.cannotOpenVideoGen', { error: errText(e) }), 'bad')
    }
  }, [root, openProject, notify, openShot])

  const openSearch = useCallback(() => {
    setSearchOpen(true)
    setSearchError(null)
  }, [])

  const closeSearch = useCallback(() => setSearchOpen(false), [])

  /** 快捷键与工具栏按钮走同一套跳转（UI-15 §22） */
  const runShortcut = useCallback((action: GlobalShortcutAction) => {
    if (action === 'search') openSearch()
    else if (action === 'settings') { setMenu(null); setRoute({ kind: 'global', view: 'settings' }) }
    else if (action === 'projects') { setMenu(null); setRoute({ kind: 'global', view: 'projects' }) }
    else if (action === 'tasks') { setMenu(null); setRoute({ kind: 'global', view: 'tasks' }) }
    else { setMenu(null); setRoute({ kind: 'global', view: 'library' }) }
  }, [openSearch])

  // UI-15 §22：输入框聚焦时不触发全局快捷键；打开搜索时 Esc 关闭
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (searchOpen && e.key === 'Escape') {
        setSearchOpen(false)
        return
      }
      // U15-08：有 Dialog / Drawer / 其它浮层打开时，快捷键只属于当前操作上下文，
      // 不让 Ctrl+1/2/3 在弹窗里把页面跳走（搜索的 Esc 已在上面单独处理）。
      if (!searchOpen && document.querySelector('[aria-modal="true"], .ui-drawer-overlay')) return
      const action = resolveGlobalShortcut({
        key: e.key,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        editable: isEditableTarget(document.activeElement as unknown as {
          tagName?: string
          isContentEditable?: boolean
          getAttribute?: (name: string) => string | null
        } | null),
      })
      if (!action) return
      // 搜索打开时只允许 Esc；其余全局跳转等关闭搜索后再生效
      if (searchOpen) return
      e.preventDefault()
      runShortcut(action)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [runShortcut, searchOpen])

  // 全局搜索：输入防抖 250 ms；过期响应丢弃
  useEffect(() => {
    if (!searchOpen) return
    if (!searchQuery.trim()) {
      setSearchData(null)
      setSearchError(null)
      setSearchLoading(false)
      return
    }
    setSearchLoading(true)
    const token = searchToken.current + 1
    searchToken.current = token
    const timer = window.setTimeout(() => {
      void runGlobalSearch(searchQuery)
        .then((data) => {
          if (token !== searchToken.current) return
          setSearchData(data)
          setSearchError(null)
        })
        .catch((e) => {
          if (token !== searchToken.current) return
          setSearchData(null)
          setSearchError(errText(e))
        })
        .finally(() => {
          if (token === searchToken.current) setSearchLoading(false)
        })
    }, 250)
    return () => window.clearTimeout(timer)
  }, [searchOpen, searchQuery])

  // UI-14 §5.3-B：启动时只读检查未完成任务并提示；不自动刷新服务商状态、不自动重提
  useEffect(() => {
    if (startupChecked.current) return
    startupChecked.current = true
    void (async () => {
      try {
        const settings = await window.api.query('settings.get', {})
        if (!settings.checkUnfinishedTasks) return
        const summary = await window.api.query('settings.unfinishedTasks', {})
        if (summary.total === 0) return
        const parts: string[] = []
        if (summary.pending > 0) parts.push(i18n.t('shell.startupPending', { count: summary.pending }))
        if (summary.running > 0) parts.push(i18n.t('shell.startupRunning', { count: summary.running }))
        if (summary.unknown > 0) parts.push(i18n.t('shell.startupUnknown', { count: summary.unknown }))
        notifyToast(
          i18n.t('shell.startupSummary', {
            total: summary.total,
            parts: parts.join(' / '),
            truncated: summary.truncated ? i18n.t('shell.startupTruncated') : '',
          }),
          'warning',
          {
            sticky: true,
            action: { label: i18n.t('shell.viewTasks'), onClick: () => setRoute({ kind: 'global', view: 'tasks' }) },
          },
        )
      } catch {
        // 启动检查失败不阻塞主界面（UI-14 §5.3-B）
      }
    })()
  }, [notifyToast])

  // UI-14 §5.5-C + UI-15 §26：应用异常 / 项目路径异常 / 数据库异常 → 应用内**持续**通知
  // （切页不消失、可手动关闭）+ 窗口未聚焦时才发 Windows 通知，同一错误只发一次。
  useEffect(() => {
    const message = appPhase === 'error'
      ? (appError ?? i18n.t('shell.unknownAppError'))
      : (projectPhase === 'db-error' || projectPhase === 'path-error')
        ? (projectError ?? i18n.t('shell.projectError'))
        : ''
    if (!message || systemNotified.current === message) return
    systemNotified.current = message
    const title = appPhase === 'error' ? i18n.t('shell.appErrorTitle') : i18n.t('shell.projectErrorTitle')
    notifySticky(i18n.t('shell.errorNotice', { title, message }), 'bad', { mergeKey: `app-anomaly:${title}` })
    if (document.hasFocus()) return
    void window.api.cmd('system.notify', {
      kind: 'system',
      title,
      body: message,
    }).catch(() => { /* 通知失败不影响界面 */ })
  }, [appPhase, appError, projectPhase, projectError, notifySticky])

    /** 搜索结果跳转：项目 / 素材 / 任务 */
  async function selectSearchItem(item: GlobalSearchItemLike): Promise<void> {
    setSearchOpen(false)
    try {
      if (item.type === 'project') {
        await enterProject(item.projectPath ?? item.id)
        return
      }
      if (!item.projectPath) return
      if (item.type === 'task' && item.jobBizId) {
        setRoute({ kind: 'global', view: 'tasks' })
        tasks.focusTask(item.projectPath, item.jobBizId)
        return
      }
      if (item.type === 'media') {
        setRoute({ kind: 'global', view: 'library' })
        setLibraryFocus({
          projectPath: item.projectPath,
          keyword: item.title,
          token: Date.now(),
          ...(item.fileBizId ? { fileBizId: item.fileBizId } : {}),
        })
        return
      }
    } catch (e) {
      notify(i18n.t('shell.cannotJumpToSearchResult', { error: errText(e) }), 'bad')
    }
  }

  // 当前项目变化：进入项目 → 恢复上次页面（A-02），没有记录时进项目概览；
  // 回到无项目 → 恢复上次全局页面，默认「我的项目」。
  useLayoutEffect(() => {
    const saved = savedRouteRef.current
    if (root.trim()) {
      savedRouteRef.current = null
      if (saved?.kind === 'project') {
        // project-settings 需要有效项目，刷新后回到概览
        setRoute(saved.view === 'project-settings' ? { kind: 'project', view: 'overview' } : saved)
      } else if (!saved || (saved.kind === 'global' && saved.view === 'projects')) {
        setRoute({ kind: 'project', view: 'overview' })
      }
    } else if (saved?.kind === 'project') {
      // 项目还没打开：保留上次的项目页面，等 root 就绪后再恢复
      setRoute({ kind: 'global', view: 'projects' })
    } else {
      savedRouteRef.current = null
      setRoute(saved?.kind === 'global' ? saved : { kind: 'global', view: 'projects' })
    }
  }, [root])

  useEffect(() => {
    try { localStorage.setItem('wb.nav.route', JSON.stringify(route)) } catch { /* 隐私模式 */ }
  }, [route])

  /**
   * A-03：按页面保存/恢复滚动位置（UI-01 §17.2）。只处理外壳 `.workspace-scroll`；
   * 资产 / 分镜 / 交付等三栏独立滚动页面不在范围内（各栏自己滚动）。
   */
  useEffect(() => {
    const scroller = document.querySelector<HTMLElement>('.app-workspace .workspace-scroll')
    if (!scroller) return
    const key = `wb.scroll.${routeKey(route)}`
    let saved = 0
    try { saved = Number(localStorage.getItem(key) ?? '0') } catch { /* 隐私模式 */ }
    if (Number.isFinite(saved) && saved > 0) {
      // 等异步内容撑开高度后再恢复一次，避免被浏览器夹到 0
      scroller.scrollTop = saved
      requestAnimationFrame(() => { scroller.scrollTop = saved })
    }
    let raf = 0
    const onScroll = (): void => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        try { localStorage.setItem(key, String(scroller.scrollTop)) } catch { /* 隐私模式 */ }
      })
    }
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(raf)
      try { localStorage.setItem(key, String(scroller.scrollTop)) } catch { /* 隐私模式 */ }
    }
  }, [route])

  useEffect(() => {
    try { localStorage.setItem('wb.nav.collapsed', collapsed ? '1' : '0') } catch { /* 隐私模式 */ }
  }, [collapsed])

  // 工具栏角标改用 App 级 TasksProvider 的任务状态（页面卸载不清任务状态，讨论20 R-021）

  // 项目切换菜单打开时读取注册表
  useEffect(() => {
    if (menu !== 'project') return
    let alive = true
    setSwitchLoading(true)
    void window.api.query('registry.list', {})
      // 归档项目不进「项目切换」这种日常入口（UI-02 §11.1：归档只隐藏，不删除）
      .then((rows) => { if (alive) setSwitchRows(filterArchived(rows, false)) })
      .catch(() => { if (alive) setSwitchRows([]) })
      .finally(() => { if (alive) setSwitchLoading(false) })
    return () => { alive = false }
  }, [menu])

  // 点外部 / Esc 关闭工具栏菜单
  useEffect(() => {
    if (!menu) return
    const onDown = (e: MouseEvent): void => {
      const target = e.target as HTMLElement | null
      if (target?.closest('.popover') || target?.closest('.toolbar-menu-anchor')) return
      setMenu(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMenu(null)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menu])

  async function switchProject(path: string): Promise<void> {
    setMenu(null)
    try {
      await enterProject(path)
    } catch (e) {
      notify(i18n.t('shell.cannotOpenProject', { error: errText(e) }), 'bad')
    }
  }

  if (!ready) {
    return (
      <div className="app-shell">
        <div className="boot-screen">
        <LoadingBlock message={i18n.t('shell.loadingProjectsBlock')} block />
        </div>
      </div>
    )
  }

  const hasProject = root.trim().length > 0

  // 应用状态 / 项目状态横幅（UI-15 §16：异常必须在全局可见处提示，不能只藏在某个页面）
  const bannerTitle =
    appPhase === 'error' ? i18n.t('shell.appErrorTitle')
      : projectPhase === 'path-error' ? i18n.t('shell.projectPathError')
        : projectPhase === 'db-error' ? i18n.t('shell.projectDatabaseError')
          : ''
  const bannerMessage =
    appPhase === 'error'
      ? (appError ?? i18n.t('shell.unknownErrorBanner'))
      : (projectError ?? '')
  const showBanner = bannerTitle !== ''

  function dismissBanner(): void {
    if (appPhase === 'error') clearAppError()
    else setProjectPhase(root.trim() ? 'open' : 'none')
  }

  function navItem(
    active: boolean,
    label: string,
    icon: IconName,
    onClick: () => void,
    key?: string,
    count?: number,
  ): React.JSX.Element {
    return (
      <button
        key={key ?? label}
        className={`nav-item${active ? ' on' : ''}`}
        title={label}
        aria-current={active ? 'page' : undefined}
        onClick={onClick}
      >
        <span className="nav-icon"><Icon name={icon} /></span>
        <span className="nav-text">{label}</span>
        {count !== undefined && count > 0 && (
          <span className="nav-badge">{count > 99 ? '99+' : count}</span>
        )}
      </button>
    )
  }

  function renderGlobal(): React.JSX.Element {
    if (route.kind !== 'global') return <div />
    if (route.view === 'projects') {
      return <MyProjectsPage onOpenProject={enterProject} notify={notify} />
    }
    if (route.view === 'tasks') {
      return (
        <TaskCenterPage
          focus={tasks.taskFocus}
          onFocusConsumed={tasks.clearTaskFocus}
          listFocus={taskListFocus}
          onListFocusConsumed={() => setTaskListFocus(null)}
          onOpenShot={(projectPath, shotBizId) => {
            void (async () => {
              try {
                if (projectPath !== root) await openProject(projectPath)
                openShot(shotBizId, null)
              } catch (e) {
                notify(i18n.t('shell.cannotOpenProject', { error: errText(e) }), 'bad')
              }
            })()
          }}
          onOpenAsset={(projectPath, assetType, assetBizId) => {
            void (async () => {
              try {
                if (projectPath !== root) await openProject(projectPath)
                openAsset(assetType, assetBizId)
              } catch (e) {
                notify(i18n.t('shell.cannotOpenProject', { error: errText(e) }), 'bad')
              }
            })()
          }}
          onOpenVideoGen={(projectPath, jobBizId) => {
            void openVideoFromTask(projectPath, jobBizId)
          }}
        />
      )
    }
    if (route.view === 'library') {
      return (
        <MediaLibraryPage
          focus={libraryFocus}
          onOpenShot={(projectPath, shotBizId) => {
            void (async () => {
              try {
                if (projectPath !== root) await openProject(projectPath)
                openShot(shotBizId, null)
              } catch (e) {
                notify(i18n.t('shell.cannotOpenProject', { error: errText(e) }), 'bad')
              }
            })()
          }}
          onOpenAsset={(projectPath, assetType, assetBizId) => {
            void (async () => {
              try {
                if (projectPath !== root) await openProject(projectPath)
                openAsset(assetType, assetBizId)
              } catch (e) {
                notify(i18n.t('shell.cannotOpenProject', { error: errText(e) }), 'bad')
              }
            })()
          }}
          onOpenTask={(projectPath, jobBizId) => {
            tasks.focusTask(projectPath, jobBizId)
          }}
        />
      )
    }
    return (
      <SettingsPage
        onOpenAssets={hasProject ? () => setRoute({ kind: 'project', view: 'assets' }) : undefined}
      />
    )
  }

  function renderProject(): React.JSX.Element {
    if (route.kind !== 'project') return <div />
    if (route.view === 'project-settings') return <ProjectSettingsPage />
    // 概览页自带标题栏（项目概览 / 项目设置 / 更多操作），不套通用 PageTitleBar
    if (route.view === 'overview') {
      return (
        <OverviewPanel
          onNavigate={(view) => {
            if (view === 'tasks') setRoute({ kind: 'global', view: 'tasks' })
            else setRoute({ kind: 'project', view })
          }}
          onOpenVideoLibrary={() => {
            // A-14：视频结果列表的稳定入口是素材库「视频」筛选（video-gen 需要镜头上下文）
            setRoute({ kind: 'global', view: 'library' })
            setLibraryFocus({ projectPath: root, keyword: '', token: Date.now(), type: 'video' })
          }}
          onReturnToProjects={() => void returnToProjects()}
          onOpenTask={(jobBizId) => {
            // A-15：不是只切页——定位到这条任务（任务中心打开对应详情）
            setRoute({ kind: 'global', view: 'tasks' })
            tasks.focusTask(root, jobBizId)
          }}
          onOpenPendingTasks={() => {
            // A-15：「查看全部」进入任务中心并按「待处理」筛选，不是只看全部任务
            setTaskListFocus({ pendingOnly: true, token: Date.now() })
            setRoute({ kind: 'global', view: 'tasks' })
          }}
        />
      )
    }
    // UI-12 交付中心自带标题栏（副标题 + 导出记录 / 刷新）与三栏独立滚动，
    // 不套通用 PageTitleBar 与 workspace-scroll
    if (route.view === 'exports') {
      return <ExportPanel />
    }
    const title = t(PROJECT_TITLE_KEY[route.view])
    // UI-05 资料管理自带标题栏（副标题 + 导入资料 / 导入记录），不再套通用标题栏
    if (route.view === 'docs') {
      return (
        <div className="workspace-scroll">
          <DocPanel focus={docFocus} />
        </div>
      )
    }
    // UI-06 资产工作台自带标题栏（副标题 + 导入图片 / 新建资产 / 刷新）与三栏滚动区，
    // 不套通用 PageTitleBar 与 workspace-scroll（否则三区无法独立滚动）
    if (route.view === 'assets') {
      return (
        <AssetPanel
          focus={focusAsset}
          onBack={assetFromWorkbench
            ? () => {
              setAssetFromWorkbench(false)
              setRoute({ kind: 'project', view: 'workbench' })
            }
            : undefined}
          onOpenDocs={(target) => {
            // B-13：带上分类 + 对象 ID，资料管理直接定位到这条记录
            setDocFocus({
              ...(target ? { category: target.category, bizId: target.bizId } : {}),
              keyword: '',
              token: Date.now(),
            })
            setRoute({ kind: 'project', view: 'docs' })
          }}
          onOpenModelSettings={() => setRoute({ kind: 'global', view: 'settings' })}
          onOpenTask={(jobBizId) => {
            // B-20：任务卡「查看详情」→ 任务中心定位到该任务（A-15 已有入口）
            setRoute({ kind: 'global', view: 'tasks' })
            tasks.focusTask(root, jobBizId)
          }}
        />
      )
    }
    // UI-08 分镜工作台自带 56px 页面工具栏与三栏独立滚动，不套 PageTitleBar / workspace-scroll
    if (route.view === 'workbench') {
      return (
        <WorkbenchPanel
          focus={focusShot}
          onOpenAsset={openAssetFromWorkbench}
          onOpenTasks={() => setRoute({ kind: 'global', view: 'tasks' })}
        />
      )
    }
    return (
      <>
        <PageTitleBar title={title} />
        <div className="workspace-scroll"><ExportPanel /></div>
      </>
    )
  }

  return (
    <div className="app-shell">
      <header className="app-toolbar">
        <div className="toolbar-left">
          {hasProject ? (
            <>
              <Tooltip content={t('shell.backToProjects')}>
                <button className="toolbar-brand" aria-label={t('shell.backToProjects')} onClick={() => void returnToProjects()}>
                  <span className="toolbar-logo"><Icon name="logo" size={20} /></span>
                </button>
              </Tooltip>
              <button
                className="toolbar-project toolbar-menu-anchor"
                title={projName || t('shell.projectSwitcher')}
                aria-haspopup="menu"
                aria-expanded={menu === 'project'}
                onClick={() => setMenu((m) => (m === 'project' ? null : 'project'))}
              >
                <span className="toolbar-project-name">{projName || t('shell.unnamedProject')}</span>
                <Icon name="chevron-down" size={16} className="chevron" />
              </button>

              {menu === 'project' && (
                <div className="popover left" role="menu">
                  <div className="popover-meta">{t('shell.projectSwitcher')}</div>
                  {switchLoading && <div className="popover-meta">{t('shell.loadingProjects')}</div>}
                  {!switchLoading && switchRows.length === 0 && (
                    <div className="popover-meta">{t('shell.noProjects')}</div>
                  )}
                  {switchRows.slice(0, 6).map((row) => (
                    <button
                      key={row.path}
                      className={`popover-item switch-item${row.path === root ? ' selected' : ''}`}
                      role="menuitem"
                      onClick={() => void switchProject(row.path)}
                    >
                      <span className="switch-name">{row.name}</span>
                      <span className="switch-path">{row.path}</span>
                      {row.path === root && <span className="check">✓</span>}
                    </button>
                  ))}
                  <div className="popover-sep" />
                  <button className="popover-item" role="menuitem" onClick={() => void returnToProjects()}>
                    <Icon name="back" size={16} />{t('shell.backToProjects')}
                  </button>
                </div>
              )}
            </>
          ) : (
            <button
              className="toolbar-brand"
              title={t('shell.myProjects')}
              onClick={() => setRoute({ kind: 'global', view: 'projects' })}
            >
              <span className="toolbar-logo"><Icon name="logo" size={20} /></span>
            <span className="toolbar-brand-name">{t('app.name')}</span>
            </button>
          )}
        </div>

        <div className="toolbar-right">
          <Tooltip content={t('shell.globalSearchShortcut')}>
            <button
              className="icon-btn"
              aria-label={t('shell.globalSearch')}
              onClick={() => { setMenu(null); openSearch() }}
            >
              <Icon name="search" />
            </button>
          </Tooltip>

          <Tooltip content={theme === 'dark' ? t('shell.switchToLightTheme') : t('shell.switchToDarkTheme')}>
            <button
              className={`icon-btn toolbar-menu-anchor${menu === 'theme' ? ' on' : ''}`}
              aria-label={t('shell.themeToggle')}
              aria-haspopup="menu"
              aria-expanded={menu === 'theme'}
              onClick={() => setMenu((m) => (m === 'theme' ? null : 'theme'))}
            >
              <Icon name={theme === 'dark' ? 'moon' : 'sun'} />
            </button>
          </Tooltip>

          <Tooltip content={t('shell.openSettings')}>
            <button
              className={`icon-btn${route.kind === 'global' && route.view === 'settings' ? ' on' : ''}`}
              aria-label={t('shell.settings')}
              onClick={() => { setMenu(null); setRoute({ kind: 'global', view: 'settings' }) }}
            >
              <Icon name="settings" />
            </button>
          </Tooltip>

          {menu === 'theme' && (
            <div className="popover right" role="menu">
              <button
                className={`popover-item${theme === 'dark' ? ' selected' : ''}`}
                role="menuitemradio"
                aria-checked={theme === 'dark'}
                onClick={() => { setTheme('dark'); setMenu(null) }}
              >
                <Icon name="moon" size={16} />{t('shell.dark')}
                {theme === 'dark' && <span className="check">✓</span>}
              </button>
              <button
                className={`popover-item${theme === 'light' ? ' selected' : ''}`}
                role="menuitemradio"
                aria-checked={theme === 'light'}
                onClick={() => { setTheme('light'); setMenu(null) }}
              >
                <Icon name="sun" size={16} />{t('shell.light')}
                {theme === 'light' && <span className="check">✓</span>}
              </button>
            </div>
          )}
        </div>
      </header>

      {showBanner && (
        <div className="app-status-banner" role="alert" data-tone="danger">
          <div className="app-status-main">
            <b className="app-status-title">{bannerTitle}</b>
            <span className="app-status-text">{bannerMessage}</span>
          </div>
          <div className="app-status-actions">
            {(projectPhase === 'path-error' || projectPhase === 'db-error') && (
              <Button size="sm" onClick={() => void returnToProjects()}>{t('shell.backToProjects')}</Button>
            )}
            <Button size="sm" variant="ghost" onClick={dismissBanner}>{t('shell.close')}</Button>
          </div>
        </div>
      )}

      <div className="app-body">
        <nav className={`app-nav${collapsed ? ' collapsed' : ''}`} aria-label={hasProject ? t('shell.projectInternalNav') : t('shell.globalNav')}>
          <div className="nav-brand" title={hasProject ? (projName || t('shell.unnamedProject')) : t('app.name')}>
            <span className="brand-icon"><Icon name={hasProject ? 'projects' : 'logo'} /></span>
            <span className="nav-brand-text">{hasProject ? (projName || t('shell.unnamedProject')) : t('app.shortName')}</span>
          </div>

          <div className="nav-group-label">{hasProject ? t('shell.projectWorkspace') : t('shell.workspace')}</div>
          <div className="nav-items">
            {hasProject
              ? PROJECT_ITEMS.map((item) => navItem(
                route.kind === 'project' && route.view === item.view,
                t(item.labelKey),
                item.icon,
                () => setRoute({ kind: 'project', view: item.view }),
                item.view,
              ))
              : GLOBAL_ITEMS.map((item) => navItem(
                route.kind === 'global' && route.view === item.view,
                t(item.labelKey),
                item.icon,
                () => setRoute({ kind: 'global', view: item.view }),
                item.view,
                item.view === 'tasks' ? badge : undefined,
              ))}
            {hasProject && navItem(
              route.kind === 'global' && route.view === 'tasks',
              t('shell.nav.tasks'),
              'tasks',
              () => { setMenu(null); setRoute({ kind: 'global', view: 'tasks' }) },
              'tasks',
              badge,
            )}
          </div>

          <div className="nav-spacer" />

          <div className="nav-footer">
            {hasProject ? (
              <>
                {navItem(false, t('shell.backToProjects'), 'back', () => void returnToProjects(), 'back-projects')}
                {navItem(route.kind === 'project' && route.view === 'project-settings', t('shell.projectSettings'), 'project-settings', () => setRoute({ kind: 'project', view: 'project-settings' }), 'project-settings')}
              </>
            ) : (
              navItem(route.kind === 'global' && route.view === 'settings', t('shell.settings'), 'settings', () => setRoute({ kind: 'global', view: 'settings' }), 'settings')
            )}
            <Tooltip content={collapsed ? t('shell.expandNav') : t('shell.collapseNav')}>
              <button
                className="nav-collapse"
                aria-label={collapsed ? t('shell.expandNav') : t('shell.collapseNav')}
                aria-expanded={!collapsed}
                onClick={() => setCollapsed((v) => !v)}
              >
                <Icon name={collapsed ? 'chevron-right' : 'chevron-left'} size={16} />
                <span className="nav-text">{collapsed ? t('shell.expandNav') : t('shell.collapseNav')}</span>
              </button>
            </Tooltip>
          </div>
        </nav>

        <main className="app-workspace">
          {route.kind === 'global' ? renderGlobal() : renderProject()}
        </main>
      </div>

      <GlobalSearch
        open={searchOpen}
        keyword={searchQuery}
        groups={searchData?.groups ?? []}
        loading={searchLoading}
        error={searchError}
        truncated={searchData?.truncated ?? false}
        onKeywordChange={setSearchQuery}
        onSelect={(item) => void selectSearchItem(item)}
        onClose={closeSearch}
      />
    </div>
  )
}
