/**
 * UI-02 我的项目（启动默认工作页面）。
 *
 * 数据全部来自全局项目注册表（`registry.list` / `registry.stats`）；
 * 项目状态来自主进程的真实检查（路径 / project.db），不用创作进度替代。
 * 本页只做项目入口与管理，不在本页编辑项目内容。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ProjectHealth, ProjectListItem, ProjectRegistryStats } from '@shared/ipc-contract'
import type { LegacyToastKind as ToastKind } from './state/app-state'
import PageTitleBar from './PageTitleBar'
import NewProjectDialog from './NewProjectDialog'
import { Icon } from './icons'
import { Button, Tooltip } from './ui'
import { copyText } from './clipboard'
import { filterArchived } from './projects-visibility'
import { useUnsavedChanges } from './unsaved'
import './projects.css'

type Mode = 'grid' | 'list'
type FilterKey = 'all' | 'recent_opened' | 'recent_created' | 'attention'
type SortKey = 'recent' | 'created' | 'name'
type SortDir = 'asc' | 'desc'

const HEALTH_LABEL: Record<ProjectHealth, string> = {
  normal: '正常',
  path_unavailable: '路径不可用',
  db_error: '数据检查异常',
  needs_relocate: '需要重新定位',
}

const HEALTH_REASON: Record<ProjectHealth, string> = {
  normal: '',
  path_unavailable: '项目文件位置不可用',
  db_error: '项目数据库无法读取',
  needs_relocate: '需要重新定位项目',
}

const HEALTH_CLASS: Record<ProjectHealth, string> = {
  normal: 'ok',
  path_unavailable: 'bad',
  db_error: 'warn',
  needs_relocate: 'warn',
}

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: '全部项目' },
  { key: 'recent_opened', label: '最近打开' },
  { key: 'recent_created', label: '最近创建' },
  { key: 'attention', label: '需要处理' },
]

const SORTS: { key: SortKey; label: string }[] = [
  { key: 'recent', label: '最近打开时间' },
  { key: 'created', label: '创建时间' },
  { key: 'name', label: '项目名称' },
]

const LS_MODE = 'wb.projects.mode'
const LS_FILTER = 'wb.projects.filter'
const LS_SORT = 'wb.projects.sort'
const LS_DIR = 'wb.projects.dir'

function readLS<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key)
    return v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback
  } catch {
    return fallback
  }
}

function writeLS(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* 隐私模式忽略 */
  }
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function fmtDate(ts: number): string {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(ts))
  } catch {
    return '—'
  }
}

function fmtDateTime(ts: number): string {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ts))
  } catch {
    return '—'
  }
}

function recentText(ts: number | null): string {
  return ts === null ? '最近打开：从未打开' : `最近打开：${fmtDateTime(ts)}`
}

function projectListKey(row: ProjectListItem): string {
  return row.path
}

/** 已读过的封面 data URL（切模式 / 重渲染不重复读盘，UI-02 §17.3） */
const COVER_CACHE = new Map<string, string>()

/** 换了封面（路径可能还是 cover.png）时，旧缓存必须作废 */
function forgetCovers(path: string): void {
  const prefix = path + '\u0000'
  for (const key of [...COVER_CACHE.keys()]) {
    if (key.startsWith(prefix)) COVER_CACHE.delete(key)
  }
}

/**
 * 项目封面（UI-02 §7.5 / §8.3）：
 * 有封面就 cover 填充（16:9），没有就用统一占位图；读失败也退回占位，
 * **绝不从工程里随机找图**。文件只经 Main 读（Renderer 不碰 fs）。
 */
function ProjectCover({
  row,
  compact = false,
  epoch = 0,
}: {
  row: ProjectListItem
  compact?: boolean
  /** 封面被替换 / 清除后 +1，触发重新读图（同一路径缓存已作废） */
  epoch?: number
}): React.JSX.Element {
  const relPath = row.coverRelPath
  const key = `${row.path}\u0000${relPath ?? ''}`
  const [url, setUrl] = useState<string | null>(() => (relPath ? COVER_CACHE.get(key) ?? null : null))

  useEffect(() => {
    if (!relPath) { setUrl(null); return }
    const cached = COVER_CACHE.get(key)
    if (cached) { setUrl(cached); return }
    let alive = true
    void window.api
      .query('media.thumb', { root: row.path, relPath, width: 640 })
      .then((r) => {
        COVER_CACHE.set(key, r.dataUrl)
        if (alive) setUrl(r.dataUrl)
      })
      .catch(() => { if (alive) setUrl(null) })
    return () => { alive = false }
  }, [key, relPath, row.path, epoch])

  if (url) return <img className="project-cover-img" src={url} alt={`${row.name} 封面`} />
  return (
    <>
      <div className="cover-grid" />
      <div className="cover-art"><Icon name="storyboard" size={compact ? 20 : 40} /></div>
    </>
  )
}

/**
 * A-08：卡片与列表共用同一份菜单，顺序按 UI-02 §11.1：
 * 打开 → 重命名 → 查看位置 → 复制位置 → 封面 → 分隔线 → 归档 → 删除。
 * 封面是设计外的已实现能力，放在复制位置之后、分隔线之前，避免主操作顺序漂移。
 */
function ProjectActionsMenu({
  row,
  coverBusy,
  onOpen,
  onRename,
  onSetCover,
  onClearCover,
  onViewLocation,
  onCopyPath,
  onArchive,
  onDelete,
}: {
  row: ProjectListItem
  coverBusy: boolean
  onOpen: () => void
  onRename: () => void
  onSetCover: () => void
  onClearCover: () => void
  onViewLocation: () => void
  onCopyPath: () => void
  onArchive: () => void
  onDelete: () => void
}): React.JSX.Element {
  return (
    <div className="project-menu" role="menu" onClick={(e) => e.stopPropagation()}>
      <button className="project-menu-item" role="menuitem" onClick={onOpen}>
        <Icon name="projects" size={16} />打开项目
      </button>
      <button className="project-menu-item" role="menuitem" onClick={onRename}>
        <Icon name="pencil" size={16} />重命名
      </button>
      <button className="project-menu-item" role="menuitem" onClick={onViewLocation}>
        <Icon name="folder" size={16} />查看项目位置
      </button>
      <button className="project-menu-item" role="menuitem" onClick={onCopyPath}>
        <Icon name="copy" size={16} />复制项目位置
      </button>
      <button
        className="project-menu-item"
        role="menuitem"
        disabled={coverBusy}
        onClick={onSetCover}
      >
        <Icon name="image" size={16} />设置封面
      </button>
      {row.coverRelPath && (
        <button
          className="project-menu-item"
          role="menuitem"
          disabled={coverBusy}
          onClick={onClearCover}
        >
          <Icon name="close" size={16} />移除封面
        </button>
      )}
      <div className="project-menu-sep" />
      <button className="project-menu-item" role="menuitem" onClick={onArchive}>
        <Icon name={row.archived ? 'refresh' : 'folder'} size={16} />
        {row.archived ? '取消归档' : '归档项目'}
      </button>
      <button className="project-menu-item danger" role="menuitem" onClick={onDelete}>
        <Icon name="trash" size={16} />删除项目
      </button>
    </div>
  )
}

/** A-10：项目数量多时分页，默认 50 个/页（封面仍按需缩略加载） */
const PROJECT_PAGE_SIZE = 50

export default function MyProjectsPage({
  onOpenProject,
  notify,
}: {
  onOpenProject: (path: string) => Promise<void>
  notify: (message: string, kind?: ToastKind) => void
}): React.JSX.Element {
  const [rows, setRows] = useState<ProjectListItem[]>([])
  const [stats, setStats] = useState<ProjectRegistryStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [showErrorDetail, setShowErrorDetail] = useState(false)

  const [searchInput, setSearchInput] = useState('')
  const [searchTerm, setSearchTerm] = useState('')
  const [filter, setFilter] = useState<FilterKey>(() => readLS(LS_FILTER, ['all', 'recent_opened', 'recent_created', 'attention'], 'all'))
  const [sort, setSort] = useState<SortKey>(() => readLS(LS_SORT, ['recent', 'created', 'name'], 'recent'))
  const [sortDir, setSortDir] = useState<SortDir>(() => readLS(LS_DIR, ['asc', 'desc'], 'desc'))
  const [mode, setMode] = useState<Mode>(() => readLS(LS_MODE, ['grid', 'list'], 'grid'))
  /** 归档项目默认不显示（UI-02 §11.1）；打开开关才参与列表 */
  const [showArchived, setShowArchived] = useState(false)
  const composingRef = useRef(false)

  const [menuPath, setMenuPath] = useState<string | null>(null)
  const [coverBusyPath, setCoverBusyPath] = useState<string | null>(null)
  const [coverEpoch, setCoverEpoch] = useState(0)
  const [renameTarget, setRenameTarget] = useState<ProjectListItem | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<ProjectListItem | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [openError, setOpenError] = useState<{
    title: string
    message: string
    path: string
    /** A-09：「查看详情」展开的原始诊断信息 */
    detail?: string
    /** 路径不可用才给「重新定位项目」（UI-02 §8.6） */
    canRelocate: boolean
  } | null>(null)
  const [openErrorDetail, setOpenErrorDetail] = useState(false)
  const [relocateBusy, setRelocateBusy] = useState(false)
  const [relocateError, setRelocateError] = useState<string | null>(null)
  const [newOpen, setNewOpen] = useState(false)
  const [page, setPage] = useState(0)
  const openingRef = useRef(false)
  const renameDirty = renameTarget !== null && renameDraft !== renameTarget.name
  useUnsavedChanges('projectRename', renameDirty, '项目重命名')

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const [list, s] = await Promise.all([
        window.api.query('registry.list', {}),
        window.api.query('registry.stats', {}),
      ])
      setRows(list)
      setStats(s)
      setError(null)
    } catch (e) {
      setError(errText(e))
      setRows([])
      setStats(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  // 搜索：250ms 防抖；中文输入法组合期间不提前过滤
  useEffect(() => {
    if (composingRef.current) return
    const timer = setTimeout(() => setSearchTerm(searchInput), 250)
    return () => clearTimeout(timer)
  }, [searchInput])

  useEffect(() => { writeLS(LS_MODE, mode) }, [mode])
  useEffect(() => { writeLS(LS_FILTER, filter) }, [filter])
  useEffect(() => { writeLS(LS_SORT, sort) }, [sort])
  useEffect(() => { writeLS(LS_DIR, sortDir) }, [sortDir])

  // 更多菜单：点外部关闭
  useEffect(() => {
    if (!menuPath) return
    const onDown = (e: MouseEvent): void => {
      const target = e.target as HTMLElement | null
      if (target?.closest('.project-menu') || target?.closest('.menu-anchor')) return
      setMenuPath(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMenuPath(null)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuPath])

  const visible = useMemo(() => {
    const q = searchTerm.trim().toLowerCase()
    // 默认排除已归档：归档只改注册表状态，不等于删除（UI-02 §11.1 / 讨论3 §11.5）
    let list = filterArchived(rows, showArchived)
    list = list.filter((r) => {
      if (!q) return true
      return r.name.toLowerCase().includes(q) || (r.description ?? '').toLowerCase().includes(q)
    })
    if (filter === 'attention') list = list.filter((r) => r.health !== 'normal')
    const dir = sortDir === 'asc' ? 1 : -1
    return [...list].sort((a, b) => {
      if (sort === 'name') {
        return a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' }) * dir
      }
      if (sort === 'created') return (a.createdAt - b.createdAt) * dir
      // 最近打开：从未打开的一律排在后面（UI-02 §6.4）
      if (a.lastOpenedAt === null && b.lastOpenedAt === null) return 0
      if (a.lastOpenedAt === null) return 1
      if (b.lastOpenedAt === null) return -1
      return (a.lastOpenedAt - b.lastOpenedAt) * dir
    })
  }, [rows, searchTerm, filter, sort, sortDir, showArchived])

  /** R-041：启动已自动进入上次项目；这里的「打开上次」仍保留为手动入口；已归档的不算「日常入口」 */
  const pageCount = Math.max(1, Math.ceil(visible.length / PROJECT_PAGE_SIZE))
  const currentPage = Math.min(page, pageCount - 1)
  const paged = visible.slice(currentPage * PROJECT_PAGE_SIZE, (currentPage + 1) * PROJECT_PAGE_SIZE)

  // 搜索 / 筛选 / 排序 / 归档开关变化后回到第一页
  useEffect(() => { setPage(0) }, [searchTerm, filter, sort, sortDir, showArchived, mode])

  const lastProject = useMemo(() => {
    let best: ProjectListItem | null = null
    for (const r of rows) {
      if (r.lastOpenedAt === null || r.archived) continue
      if (!best || r.lastOpenedAt > (best.lastOpenedAt ?? 0)) best = r
    }
    return best
  }, [rows])

  function changeFilter(next: FilterKey): void {
    setFilter(next)
    if (next === 'recent_opened') { setSort('recent'); setSortDir('desc') }
    if (next === 'recent_created') { setSort('created'); setSortDir('desc') }
  }

  function changeSort(next: SortKey): void {
    setSort(next)
    setSortDir(next === 'name' ? 'asc' : 'desc')
  }

  function toggleHeaderSort(next: SortKey): void {
    if (sort === next) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    else { setSort(next); setSortDir(next === 'name' ? 'asc' : 'desc') }
  }

  async function viewLocation(path: string): Promise<void> {
    try {
      const r = await window.api.cmd('system.openPath', { path })
      if (!r.ok) notify(r.error ?? '无法打开项目位置', 'bad')
    } catch (e) {
      notify('无法打开项目位置：' + errText(e), 'bad')
    }
  }

  async function copyPath(path: string): Promise<void> {
    const ok = await copyText(path)
    notify(ok ? '项目位置已复制' : '复制失败：当前环境不允许访问剪贴板', ok ? 'good' : 'bad')
  }

  /**
   * 设置封面（UI-02 §7.9「修改项目封面」）：选图 → 主进程复制到工程 cover/ →
   * 刷新列表让卡片立刻显示。文件系统操作全在 Main，Renderer 只拿路径。
   */
  async function setCover(row: ProjectListItem): Promise<void> {
    setMenuPath(null)
    if (coverBusyPath) return
    setCoverBusyPath(row.path)
    try {
      const picked = await window.api.cmd('registry.pickCover', {})
      if (picked.canceled) return
      await window.api.cmd('registry.setCover', { path: row.path, sourceFile: picked.path })
      forgetCovers(row.path)
      setCoverEpoch((n) => n + 1)
      notify('已设置项目封面', 'good')
      await refresh()
    } catch (e) {
      notify('设置封面失败：' + errText(e), 'bad')
    } finally {
      setCoverBusyPath(null)
    }
  }

  async function clearCover(row: ProjectListItem): Promise<void> {
    setMenuPath(null)
    if (coverBusyPath) return
    setCoverBusyPath(row.path)
    try {
      await window.api.cmd('registry.clearCover', { path: row.path })
      forgetCovers(row.path)
      setCoverEpoch((n) => n + 1)
      notify('已移除项目封面', 'good')
      await refresh()
    } catch (e) {
      notify('移除封面失败：' + errText(e), 'bad')
    } finally {
      setCoverBusyPath(null)
    }
  }

  /**
   * 归档 / 取消归档（UI-02 §11.1）：**只改注册表状态，不动任何文件**；
   * 删除仍是「只移除索引」，两者不得混为一谈（讨论3 §11.5）。
   */
  async function setArchived(row: ProjectListItem, archived: boolean): Promise<void> {
    setMenuPath(null)
    try {
      await window.api.cmd('registry.archive', { path: row.path, archived })
      notify(archived ? '已归档项目（项目文件未改动）' : '已取消归档', 'good')
      await refresh()
    } catch (e) {
      notify((archived ? '归档' : '取消归档') + '失败：' + errText(e), 'bad')
    }
  }

  /**
   * 重新定位项目（UI-02 §8.6）：选一个已有工程目录 → 主进程校验身份一致才改索引路径。
   * 失败必须给出原因，且原记录保持不变。
   */
  async function relocate(rowPath: string): Promise<void> {
    if (relocateBusy) return
    setRelocateError(null)
    setRelocateBusy(true)
    try {
      const picked = await window.api.cmd('system.pickDirectory', {
        title: '选择项目现在所在的文件夹',
        defaultPath: rowPath,
      })
      if (!picked.path) return
      await window.api.cmd('registry.relocate', { path: rowPath, newRoot: picked.path })
      setOpenError(null)
      notify('项目已重新定位', 'good')
      await refresh()
    } catch (e) {
      setRelocateError(errText(e))
      notify('重新定位失败：' + errText(e), 'bad')
    } finally {
      setRelocateBusy(false)
    }
  }

  async function openRow(row: ProjectListItem): Promise<void> {
    if (openingRef.current) return
    setMenuPath(null)
    setRelocateError(null)
    setOpenErrorDetail(false)
    if (row.health === 'path_unavailable') {
      setOpenError({
        title: '项目位置不可用',
        message: `${row.healthReason ?? '项目文件位置不可用。'}\n\n当前无法访问该项目的文件位置。可能原因：项目文件夹被移动或重命名、外部磁盘未连接、项目文件被删除、当前用户没有访问权限。`,
        path: row.path,
        detail: `${row.healthReason ?? '项目文件位置不可用。'}\n检查结果：${HEALTH_LABEL[row.health]}\n项目路径：${row.path}`,
        canRelocate: true,
      })
      return
    }
    if (row.health === 'needs_relocate') {
      setOpenError({
        title: '需要重新定位项目',
        message: `${row.healthReason ?? '项目身份无法确认。'}\n\n请重新选择项目现在所在的文件夹；只有身份校验通过才会更新项目索引。`,
        path: row.path,
        detail: `${row.healthReason ?? '项目身份无法确认。'}\n检查结果：${HEALTH_LABEL[row.health]}\n项目路径：${row.path}`,
        canRelocate: true,
      })
      return
    }
    if (row.health === 'db_error') {
      setOpenError({
        title: '无法打开项目',
        message: `${row.healthReason ?? '项目数据库无法正常访问。'}\n\n不会自动创建空项目数据库，也不会删除原有项目索引。`,
        path: row.path,
        detail: `${row.healthReason ?? '项目数据库无法正常访问。'}\n检查结果：${HEALTH_LABEL[row.health]}\n项目路径：${row.path}`,
        canRelocate: false,
      })
      return
    }
    openingRef.current = true
    try {
      await onOpenProject(row.path)
    } catch (e) {
      setOpenError({ title: '无法打开项目', message: errText(e), path: row.path, canRelocate: false })
    } finally {
      openingRef.current = false
    }
  }

  async function recheck(): Promise<void> {
    setOpenError(null)
    await refresh()
    notify('已重新检查项目状态', 'info')
  }

  function startRename(row: ProjectListItem): void {
    setMenuPath(null)
    setRenameTarget(row)
    setRenameDraft(row.name)
  }

  async function saveRename(): Promise<void> {
    if (!renameTarget) return
    const name = renameDraft.trim()
    if (!name) return
    setRenameBusy(true)
    try {
      await window.api.cmd('registry.rename', { path: renameTarget.path, name })
      setRenameTarget(null)
      notify('项目已重命名', 'good')
      await refresh()
    } catch (e) {
      notify('重命名失败：' + errText(e), 'bad')
    } finally {
      setRenameBusy(false)
    }
  }

  async function confirmDelete(): Promise<void> {
    if (!deleteTarget) return
    setDeleteBusy(true)
    try {
      await window.api.cmd('registry.remove', { path: deleteTarget.path })
      setDeleteTarget(null)
      setMenuPath(null)
      notify('已从项目列表移除（项目文件未删除）', 'good')
      await refresh()
    } catch (e) {
      notify('删除失败：' + errText(e), 'bad')
    } finally {
      setDeleteBusy(false)
    }
  }

  const isSearching = searchTerm.trim().length > 0
  const isFiltering = filter !== 'all'

  const statsCards = (
    <div className="projects-stats">
      <div className="stat-card">
        <div className="stat-label">全部项目</div>
        <div className="stat-value">{stats ? stats.total : '—'}</div>
      </div>
      <div className="stat-card" title="最近 7 天内打开过的项目">
        <div className="stat-label">最近打开</div>
        <div className="stat-value">{stats ? stats.recent : '—'}</div>
      </div>
      <div className="stat-card" title="仅统计存在明确系统异常、需要用户处理的项目">
        <div className="stat-label">需要处理</div>
        <div className="stat-value">{stats ? stats.needsAttention : '—'}</div>
      </div>
    </div>
  )

  return (
    <>
      <PageTitleBar
        title="我的项目"
        subtitle="管理和继续你的短剧制作项目。"
        actions={
          <>
            {lastProject && (
              <Button className="w-112"
                title={`打开上次：${lastProject.name}`}
                onClick={() => void openRow(lastProject)}
              >
                打开上次
              </Button>
            )}
            <Button variant="primary" className="w-112" onClick={() => setNewOpen(true)}>
              <Icon name="plus" size={16} />
              新建项目
            </Button>
          </>
        }
      />

      <div className="workspace-scroll">
        <div className="projects-page">
          {statsCards}

          {!error && (
            <div className="projects-toolbar">
              <div className="search-box">
                <span className="search-icon"><Icon name="search" size={16} /></span>
                <input
                  className="ui-input"
                  placeholder="搜索项目名称或项目简介"
                  value={searchInput}
                  aria-label="搜索项目名称或项目简介"
                  onChange={(e) => setSearchInput(e.target.value)}
                  onCompositionStart={() => { composingRef.current = true }}
                  onCompositionEnd={(e) => {
                    composingRef.current = false
                    setSearchInput(e.currentTarget.value)
                    setSearchTerm(e.currentTarget.value)
                  }}
                />
                {searchInput && (
                  <Tooltip content="清空搜索">
                    <button className="search-clear" aria-label="清空搜索" onClick={() => { setSearchInput(''); setSearchTerm('') }}>
                      <Icon name="close" size={14} />
                    </button>
                  </Tooltip>
                )}
              </div>

              <select
                className="ui-select filter-select"
                aria-label="筛选项目"
                value={filter}
                onChange={(e) => changeFilter(e.target.value as FilterKey)}
              >
                {FILTERS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
              </select>

              <select
                className="ui-select sort-select"
                aria-label="排序方式"
                value={sort}
                onChange={(e) => changeSort(e.target.value as SortKey)}
              >
                {SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>

              <span className="toolbar-spacer" />

              <button
                className={`ui-btn archive-toggle${showArchived ? ' on' : ''}`}
                aria-pressed={showArchived}
                title="已归档项目默认不显示；归档只改登记状态，不动文件"
                onClick={() => setShowArchived((v) => !v)}
              >
                <Icon name="folder" size={16} />
                显示归档
              </button>

              <div className="mode-toggle" role="group" aria-label="展示模式">
                <Tooltip content="卡片模式">
                  <button
                    className={`mode-btn${mode === 'grid' ? ' on' : ''}`}
                    aria-label="卡片模式"
                    aria-pressed={mode === 'grid'}
                    onClick={() => setMode('grid')}
                  >
                    <Icon name="grid" />
                  </button>
                </Tooltip>
                <Tooltip content="列表模式">
                  <button
                    className={`mode-btn${mode === 'list' ? ' on' : ''}`}
                    aria-label="列表模式"
                    aria-pressed={mode === 'list'}
                    onClick={() => setMode('list')}
                  >
                    <Icon name="list" />
                  </button>
                </Tooltip>
              </div>
            </div>
          )}

          {error ? (
            <div className="projects-error" role="alert">
              <h2 className="empty-title">无法读取项目列表</h2>
              <p className="empty-desc">项目索引暂时无法读取，请检查本地数据或重新尝试。</p>
              <div className="page-title-actions">
                <Button onClick={() => void refresh()}>重新加载</Button>
                <Button onClick={() => setShowErrorDetail((v) => !v)}>
                  {showErrorDetail ? '收起错误详情' : '查看错误详情'}
                </Button>
              </div>
              {showErrorDetail && <pre className="err-detail">{error}</pre>}
            </div>
          ) : loading ? (
            <div className="skeleton-grid" aria-label="正在加载项目列表">
              {Array.from({ length: 6 }, (_, i) => <div className="skeleton-card" key={i} />)}
            </div>
          ) : rows.length === 0 && !isSearching && !isFiltering ? (
            <div className="projects-empty">
              <div className="empty-art"><Icon name="projects" size={40} /></div>
              <h2 className="empty-title">还没有短剧项目</h2>
              <p className="empty-desc">创建你的第一个项目，开始整理剧本、角色、场景和分镜。</p>
              <Button variant="primary" onClick={() => setNewOpen(true)}>
                <Icon name="plus" size={16} />
                创建第一个项目
              </Button>
            </div>
          ) : visible.length === 0 ? (
            !isSearching && !isFiltering && !showArchived && rows.some((r) => r.archived) ? (
              <div className="projects-empty">
                <h2 className="empty-title">项目都在归档里</h2>
                <p className="empty-desc">
                  已归档的项目默认不显示；它们的文件和索引都还在，随时可以取消归档。
                </p>
                <Button onClick={() => setShowArchived(true)}>显示归档</Button>
              </div>
            ) : isSearching ? (
              <div className="projects-empty">
                <h2 className="empty-title">没有找到匹配的项目</h2>
                <p className="empty-desc">尝试修改搜索关键词或调整筛选条件。</p>
                <Button onClick={() => { setSearchInput(''); setSearchTerm('') }}>清空搜索条件</Button>
              </div>
            ) : (
              <div className="projects-empty">
                <h2 className="empty-title">当前筛选条件下没有项目。</h2>
                <Button onClick={() => changeFilter('all')}>清除筛选</Button>
              </div>
            )
          ) : mode === 'grid' ? (
            <div className="projects-grid">
              {paged.map((row) => (
                <article
                  className={`project-card${menuPath === row.path ? ' menu-open' : ''}`}
                  key={projectListKey(row)}
                  tabIndex={0}
                  role="button"
                  aria-label={`打开项目 ${row.name}`}
                  onClick={() => void openRow(row)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      void openRow(row)
                    }
                  }}
                >
                  <div className="project-cover">
                    <ProjectCover row={row} epoch={coverEpoch} />
                    {row.health !== 'normal' && (
                      <span className={`project-status-badge${row.health === 'db_error' ? ' bad' : ''}`}>
                        {HEALTH_LABEL[row.health]}
                      </span>
                    )}
                  </div>
                  <div className="project-info">
                    <div className="project-name" title={row.name}>
                      {row.name}
                      {row.archived && <span className="project-archived-tag">已归档</span>}
                    </div>
                    <div className="project-desc">{row.description?.trim() || '暂无项目简介'}</div>
                    <div className="project-meta">
                      <span className="meta-line">创建于 {fmtDate(row.createdAt)}</span>
                      <span className="meta-line">{recentText(row.lastOpenedAt)}</span>
                      {row.health !== 'normal' && (
                        <span className="meta-line meta-warn">异常：{row.healthReason ?? HEALTH_REASON[row.health]}</span>
                      )}
                    </div>
                  </div>

                  <Tooltip content="更多操作">
                    <button
                      className="project-more menu-anchor"
                      aria-label={`${row.name} 的更多操作`}
                      aria-haspopup="menu"
                      aria-expanded={menuPath === row.path}
                      onClick={(e) => {
                        e.stopPropagation()
                        setMenuPath((cur) => (cur === row.path ? null : row.path))
                      }}
                    >
                      <Icon name="more" size={18} />
                    </button>
                  </Tooltip>

                  {menuPath === row.path && (
                    <ProjectActionsMenu
                      row={row}
                      coverBusy={coverBusyPath === row.path}
                      onOpen={() => void openRow(row)}
                      onRename={() => startRename(row)}
                      onSetCover={() => void setCover(row)}
                      onClearCover={() => void clearCover(row)}
                      onViewLocation={() => { setMenuPath(null); void viewLocation(row.path) }}
                      onCopyPath={() => { setMenuPath(null); void copyPath(row.path) }}
                      onArchive={() => void setArchived(row, !row.archived)}
                      onDelete={() => { setMenuPath(null); setDeleteTarget(row) }}
                    />
                  )}
                </article>
              ))}
            </div>
          ) : (
            <div className="projects-table-wrap">
              <table className="projects-table">
                <colgroup>
                  <col />
                  <col style={{ width: 140 }} />
                  <col style={{ width: 160 }} />
                  <col style={{ width: 120 }} />
                  <col style={{ width: 72 }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>
                      <button className="th-sort" onClick={() => toggleHeaderSort('name')}>
                        项目
                        {sort === 'name' && <span className="dir">{sortDir === 'asc' ? '↑' : '↓'}</span>}
                      </button>
                    </th>
                    <th>
                      <button className="th-sort" onClick={() => toggleHeaderSort('created')}>
                        创建时间
                        {sort === 'created' && <span className="dir">{sortDir === 'asc' ? '↑' : '↓'}</span>}
                      </button>
                    </th>
                    <th>
                      <button className="th-sort" onClick={() => toggleHeaderSort('recent')}>
                        最近打开
                        {sort === 'recent' && <span className="dir">{sortDir === 'asc' ? '↑' : '↓'}</span>}
                      </button>
                    </th>
                    <th>项目状态</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {paged.map((row) => (
                    <tr
                      key={row.path}
                      tabIndex={0}
                      onClick={() => void openRow(row)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') { e.preventDefault(); void openRow(row) }
                      }}
                    >
                      <td>
                        <div className="proj-cell-main">
                          <div className="proj-thumb"><ProjectCover row={row} compact epoch={coverEpoch} /></div>
                          <div className="proj-cell-text">
                            <div className="proj-cell-name" title={row.name}>
                              {row.name}
                              {row.archived && <span className="project-archived-tag">已归档</span>}
                            </div>
                            <div className="proj-cell-desc">{row.description?.trim() || '暂无项目简介'}</div>
                          </div>
                        </div>
                      </td>
                      <td className="proj-time">{fmtDate(row.createdAt)}</td>
                      <td className="proj-time">{row.lastOpenedAt === null ? '从未打开' : fmtDateTime(row.lastOpenedAt)}</td>
                      <td>
                        <span className={`status-pill ${HEALTH_CLASS[row.health]}`}>{HEALTH_LABEL[row.health]}</span>
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <Tooltip content="更多操作">
                          <button
                            className="row-more menu-anchor"
                            aria-label={`${row.name} 的更多操作`}
                            aria-haspopup="menu"
                            aria-expanded={menuPath === row.path}
                            onClick={() => setMenuPath((cur) => (cur === row.path ? null : row.path))}
                          >
                            <Icon name="more" size={18} />
                          </button>
                        </Tooltip>
                        {menuPath === row.path && (
                          <ProjectActionsMenu
                            row={row}
                            coverBusy={coverBusyPath === row.path}
                            onOpen={() => void openRow(row)}
                            onRename={() => startRename(row)}
                            onSetCover={() => void setCover(row)}
                            onClearCover={() => void clearCover(row)}
                            onViewLocation={() => { setMenuPath(null); void viewLocation(row.path) }}
                            onCopyPath={() => { setMenuPath(null); void copyPath(row.path) }}
                            onArchive={() => void setArchived(row, !row.archived)}
                            onDelete={() => { setMenuPath(null); setDeleteTarget(row) }}
                          />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {pageCount > 1 && (
            <div className="projects-pager" role="navigation" aria-label="项目分页">
              <span className="page-hint">
                第 {currentPage + 1} / {pageCount} 页 · 共 {visible.length} 个项目
              </span>
              <Button
                size="sm"
                disabled={currentPage === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
                上一页
              </Button>
              <Button
                size="sm"
                disabled={currentPage >= pageCount - 1}
                onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
              >
                下一页
              </Button>
            </div>
          )}
        </div>
      </div>

      {newOpen && (
        <NewProjectDialog
          onClose={() => { setNewOpen(false); void refresh() }}
          onCreated={async (root) => { await onOpenProject(root) }}
          notify={notify}
        />
      )}

      {renameTarget && (
        <div className="dialog-overlay" role="presentation">
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="rename-title">
            <div className="dialog-header">
              <h2 className="dialog-title" id="rename-title">重命名项目</h2>
              <Tooltip content="关闭">
                <button className="dialog-close" aria-label="关闭" onClick={() => setRenameTarget(null)} disabled={renameBusy}>
                  <Icon name="close" size={18} />
                </button>
              </Tooltip>
            </div>
            <div className="dialog-body">
              <input
                className="ui-input"
                value={renameDraft}
                autoFocus
                aria-label="项目名称"
                onChange={(e) => setRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); void saveRename() }
                  if (e.key === 'Escape') setRenameTarget(null)
                }}
              />
            </div>
            <div className="dialog-footer">
              <Button className="w-88" onClick={() => setRenameTarget(null)} disabled={renameBusy}>取消</Button>
              <Button variant="primary" className="w-88" onClick={() => void saveRename()} disabled={renameBusy || !renameDraft.trim()}>
                {renameBusy ? '保存中…' : '保存'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="dialog-overlay" role="presentation">
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="delete-title">
            <div className="dialog-header">
              <h2 className="dialog-title" id="delete-title">删除项目？</h2>
              <Tooltip content="关闭">
                <button className="dialog-close" aria-label="关闭" onClick={() => setDeleteTarget(null)} disabled={deleteBusy}>
                  <Icon name="close" size={18} />
                </button>
              </Tooltip>
            </div>
            <div className="dialog-body">
              <p>删除项目将影响该项目的数据和文件。请确认是否继续。</p>
              <p className="page-hint">
                当前版本只会从项目列表中移除此项目，不会删除磁盘上的项目文件；移除后仍可通过项目目录重新打开。
              </p>
              <p className="dialog-path">{deleteTarget.path}</p>
            </div>
            <div className="dialog-footer">
              <Button className="w-88" autoFocus onClick={() => setDeleteTarget(null)} disabled={deleteBusy}>取消</Button>
              <Button variant="primary" className="w-88" onClick={() => void confirmDelete()} disabled={deleteBusy}>
                {deleteBusy ? '删除中…' : '删除项目'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {openError && (
        <div className="dialog-overlay" role="presentation">
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="open-error-title">
            <div className="dialog-header">
              <h2 className="dialog-title" id="open-error-title">{openError.title}</h2>
              <Tooltip content="关闭">
                <button className="dialog-close" aria-label="关闭" onClick={() => setOpenError(null)}>
                  <Icon name="close" size={18} />
                </button>
              </Tooltip>
            </div>
            <div className="dialog-body">
              <p style={{ whiteSpace: 'pre-wrap' }}>{openError.message}</p>
              {relocateError && (
                <p className="ov-error-msg" role="alert">重新定位失败：{relocateError}</p>
              )}
              {openErrorDetail && (
                <pre className="dialog-detail" aria-label="项目诊断详情">
                  {openError.detail ?? openError.message}
                  {'\n（诊断信息只用于定位问题，不会修改项目文件。）'}
                </pre>
              )}
              <p className="page-hint">项目位置：</p>
              <p className="dialog-path">{openError.path}</p>
            </div>
            <div className="dialog-footer">
              {openError.canRelocate && (
                <Button
                  disabled={relocateBusy}
                  onClick={() => void relocate(openError.path)}
                >
                  {relocateBusy ? '重新定位中…' : '重新定位项目'}
                </Button>
              )}
              <Button
                aria-expanded={openErrorDetail}
                onClick={() => setOpenErrorDetail((v) => !v)}
              >
                {openErrorDetail ? '收起详情' : '查看详情'}
              </Button>
              <Button onClick={() => void viewLocation(openError.path)}>查看位置</Button>
              <Button onClick={() => void recheck()}>重新检查</Button>
              <Button variant="primary" className="w-88" onClick={() => setOpenError(null)}>取消</Button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
