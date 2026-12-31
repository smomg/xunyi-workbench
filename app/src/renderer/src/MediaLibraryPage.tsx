/**
 * UI-11 素材库（全局页面）。
 *
 * 结构：标题工具栏 56 / 筛选区两行 / 左侧分类（真实统计）+ 中间网格或列表 / 右侧详情抽屉。
 * 职责（R-007 / R-014 / R-016 / R-034 / R-035）：
 *   · 跨项目查看文件、引用关系、文件状态；
 *   · 文件级操作：导入 / 导出 / 重命名显示名称 / 重新定位 / 定位 / 隐藏 / 恢复 / 删除；
 *   · 不做标签管理（R-034）、不改业务审核、不改资产默认图与镜头采用图；
 *   · 数据全部来自 `mediaLibrary.*`（主进程跨项目聚合），界面不伪造行。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AssetType,
  MediaLibraryBizStatus,
  MediaLibraryDetail,
  MediaLibraryImportCheckResult,
  MediaLibraryImportResult,
  MediaLibraryListResult,
  MediaLibraryQuery,
  MediaLibraryRef,
  MediaLibraryRow,
  MediaLibrarySort,
  MediaLibrarySourceKind,
  MediaLibraryStats,
  MediaLibraryType,
  ProjectListItem,
} from '@shared/ipc-contract'
import {
  MEDIA_FILE_STATUS_LABEL,
  MEDIA_LIFECYCLE_LABEL,
  type MediaFileStatus,
  type MediaLifecycle,
} from '@shared/status'
import PageTitleBar from './PageTitleBar'
import { Icon } from './icons'
import {
  Button,
  Checkbox,
  Dialog,
  Drawer,
  EmptyState,
  ErrorBlock,
  LoadingBlock,
  Menu,
  MenuItem,
  TextInput,
} from './ui'
import { copyText } from './clipboard'
import { useUnsavedChanges } from './unsaved'
import { useAppState } from './state/app-state'
import MediaPreviewDialog from './MediaPreviewDialog'
import { useProject } from './project-context'
import {
  isPageSelected,
  isSelected,
  mediaRowKey,
  selectedCount,
  selectionAfterClick,
  toggleKey,
  togglePage,
  type Selection,
} from './media-library-select'
import './media-library.css'

const PAGE_SIZE = 50
const VIEW_KEY = 'wb.media.view'
const SORT_KEY = 'wb.media.sort'
const FILTERS_KEY = 'wb.media.filters'
/** U11-09：分类栏 / 详情抽屉宽度持久化 */
const SIDE_WIDTH_KEY = 'wb.media.sideWidth'
const DRAWER_WIDTH_KEY = 'wb.media.drawerWidth'
const SIDE_MIN = 180
const SIDE_MAX = 280
const DRAWER_MIN = 360
const DRAWER_MAX = 640

const TYPE_LABEL: Record<MediaLibraryType, string> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  other: '其他',
}

const TYPE_FILTERS: { value: 'all' | MediaLibraryType; label: string }[] = [
  { value: 'all', label: '全部类型' },
  { value: 'image', label: '图片' },
  { value: 'video', label: '视频' },
  { value: 'audio', label: '音频' },
  { value: 'other', label: '其他' },
]

/** §8.5：候选 / 已采用 / 未关联是业务关系状态；文件缺失 / 文件异常是文件状态。 */
type StatusFilter = 'all' | MediaLibraryBizStatus | 'file_missing' | 'file_invalid'
const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: '全部状态' },
  { value: 'candidate', label: '候选' },
  { value: 'adopted', label: '已采用' },
  { value: 'unlinked', label: '未关联' },
  { value: 'file_missing', label: '文件缺失' },
  { value: 'file_invalid', label: '文件异常' },
]

const SOURCE_KIND_LABEL: Record<MediaLibrarySourceKind, string> = {
  imported: '外部导入',
  generated: 'AI 生成',
  image_generated: 'AI 图片生成',
  video_generated: 'AI 视频生成',
  image_edit: '局部优化',
  asset_image: '资产图片',
  shot_image: '镜头图片',
  video_result: '视频生成结果',
  other: '其他',
  unknown: '未知来源',
}

type SourceFilter = 'all' | MediaLibrarySourceKind
/** UI-11 §8.7：来源筛选补全（派生自已登记数据；无法确定时显示「未知来源」） */
const SOURCE_FILTERS: { value: SourceFilter; label: string }[] = [
  { value: 'all', label: '全部来源' },
  { value: 'imported', label: SOURCE_KIND_LABEL.imported },
  { value: 'image_generated', label: SOURCE_KIND_LABEL.image_generated },
  { value: 'video_generated', label: SOURCE_KIND_LABEL.video_generated },
  { value: 'generated', label: 'AI 生成（未细分）' },
  { value: 'image_edit', label: SOURCE_KIND_LABEL.image_edit },
  { value: 'asset_image', label: SOURCE_KIND_LABEL.asset_image },
  { value: 'shot_image', label: SOURCE_KIND_LABEL.shot_image },
  { value: 'video_result', label: SOURCE_KIND_LABEL.video_result },
  { value: 'other', label: SOURCE_KIND_LABEL.other },
  { value: 'unknown', label: SOURCE_KIND_LABEL.unknown },
]

type TimeFilter = 'all' | '24h' | '7d' | '30d'
const TIME_FILTERS: { value: TimeFilter; label: string; ms?: number }[] = [
  { value: 'all', label: '全部时间' },
  { value: '24h', label: '最近 24 小时', ms: 24 * 3600 * 1000 },
  { value: '7d', label: '最近 7 天', ms: 7 * 24 * 3600 * 1000 },
  { value: '30d', label: '最近 30 天', ms: 30 * 24 * 3600 * 1000 },
]

const SORT_OPTIONS: { value: MediaLibrarySort; label: string }[] = [
  { value: 'added_desc', label: '最近添加' },
  { value: 'added_asc', label: '最早添加' },
  { value: 'name_asc', label: '名称升序' },
  { value: 'name_desc', label: '名称降序' },
  { value: 'size_desc', label: '文件大小从大到小' },
  { value: 'size_asc', label: '文件大小从小到大' },
]

const REF_KIND_LABEL: Record<MediaLibraryRef['kind'], string> = {
  asset: '资产',
  shot: '镜头',
  job: '任务',
  delivery: '交付',
}

const BIZ_STATUS_LABEL: Record<MediaLibraryBizStatus, string> = {
  candidate: '候选',
  adopted: '已采用',
  unlinked: '未关联',
}

type ViewMode = 'grid' | 'list'
type LifecycleView = 'active' | 'deleted'

interface Filters extends PersistedFilters {
  keyword: string
}

type ConfirmState =
  | { kind: 'trash'; row: MediaLibraryRow }
  | { kind: 'purge'; row: MediaLibraryRow; checked: boolean }
  | { kind: 'refs'; refs: MediaLibraryRef[]; message: string }
  | { kind: 'batchTrash'; rows: MediaLibraryRow[]; blocked: MediaLibraryRow[] }

interface Banner {
  text: string
  tone: 'good' | 'warn' | 'bad'
}

interface RenameState {
  row: MediaLibraryRow
  current: string
  value: string
  error: string
}

interface ImportState {
  targetPath: string
  files: string[]
  check: MediaLibraryImportCheckResult | null
  excluded: Set<string>
  result: MediaLibraryImportResult | null
  checking: boolean
  busy: boolean
  error: string | null
}

interface Props {
  onOpenShot: (projectPath: string, shotBizId: string) => void
  onOpenAsset: (projectPath: string, assetType: AssetType, assetBizId: string) => void
  /** 「查看生成任务」跳任务中心（可选；没注入时只显示任务 ID） */
  onOpenTask?: (projectPath: string, jobBizId: string) => void
  /** 全局搜索 / 其他模块跳转：按项目 + 文件名过滤；给素材 ID 时进入后自动打开详情 */
  focus?: {
    projectPath?: string
    keyword: string
    token: number
    type?: MediaLibraryType
    /** U11-11：携带素材 ID 时进入后自动定位并打开详情 */
    fileBizId?: string
  } | null
}

const THUMB_CACHE = new Map<string, string>()

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function readView(): ViewMode {
  try {
    return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid'
  } catch {
    return 'grid'
  }
}

function readSort(): MediaLibrarySort {
  try {
    const v = localStorage.getItem(SORT_KEY) as MediaLibrarySort | null
    if (v && SORT_OPTIONS.some((s) => s.value === v)) return v
  } catch { /* 隐私模式 */ }
  return 'added_desc'
}

/** U11-09：读取持久化宽度（越界 / 坏值回落默认） */
function readWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const n = Number(localStorage.getItem(key))
    if (Number.isFinite(n) && n >= min && n <= max) return Math.floor(n)
  } catch { /* 隐私模式 */ }
  return fallback
}

interface PersistedFilters {
  projectPath: string
  type: 'all' | MediaLibraryType
  status: StatusFilter
  source: SourceFilter
  time: TimeFilter
}

const DEFAULT_FILTERS: PersistedFilters = {
  projectPath: '', type: 'all', status: 'all', source: 'all', time: 'all',
}

/** UI-11 §21：最近使用的筛选条件 + 项目范围；逐项校验，坏值回落，不让旧偏好弄坏页面 */
function readFilters(): PersistedFilters {
  try {
    const raw = localStorage.getItem(FILTERS_KEY)
    if (!raw) return DEFAULT_FILTERS
    const parsed = JSON.parse(raw) as Partial<PersistedFilters> | null
    if (!parsed || typeof parsed !== 'object') return DEFAULT_FILTERS
    const type: PersistedFilters['type'] = parsed.type === 'image'
      || parsed.type === 'video'
      || parsed.type === 'audio'
      || parsed.type === 'other'
      ? parsed.type
      : 'all'
    const status = STATUS_FILTERS.some((s) => s.value === parsed.status)
      ? parsed.status as StatusFilter
      : 'all'
    const source = SOURCE_FILTERS.some((s) => s.value === parsed.source)
      ? parsed.source as SourceFilter
      : 'all'
    const time = TIME_FILTERS.some((t) => t.value === parsed.time)
      ? parsed.time as TimeFilter
      : 'all'
    return {
      projectPath: String(parsed.projectPath ?? ''),
      type,
      status,
      source,
      time,
    }
  } catch {
    return DEFAULT_FILTERS
  }
}

function sizeText(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function timeText(ts: number): string {
  if (!ts) return '—'
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(new Date(ts))
  } catch {
    return '—'
  }
}

function durationText(sec: number | null): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return '未知'
  const total = Math.round(sec)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`
}

function fileStatusText(status: MediaFileStatus): string {
  // UI-11 §17.3：文件异常在页面上显示「文件无法读取」
  return status === 'file_invalid' ? '文件无法读取' : MEDIA_FILE_STATUS_LABEL[status]
}

function sourceText(kind: MediaLibrarySourceKind | string): string {
  const label = SOURCE_KIND_LABEL[kind as MediaLibrarySourceKind]
  if (label) return label
  // §8.7：无法确定来源时显示「未知来源」，不自行推断
  return kind ? String(kind) : '未知来源'
}

function typeInitial(type: MediaLibraryType): string {
  return type === 'image' ? '图' : type === 'video' ? '视' : type === 'audio' ? '音' : '文'
}

function formatOf(row: MediaLibraryRow): string {
  const name = row.storageName || row.fileName
  const i = name.lastIndexOf('.')
  return i >= 0 ? name.slice(i + 1).toUpperCase() : '未知'
}

function isMissing(row: MediaLibraryRow): boolean {
  return row.status === 'file_missing'
}

function previewable(row: MediaLibraryRow): boolean {
  return row.status === 'ok' && row.lifecycle !== 'deleted'
}

function exportableRow(row: MediaLibraryRow): boolean {
  return row.status === 'ok' && row.lifecycle === 'active'
}

function Thumb({ row, size = 48 }: { row: MediaLibraryRow; size?: number }): React.JSX.Element {
  const key = `${row.projectPath}\u0000${row.relPath}\u0000${size}`
  const [url, setUrl] = useState<string | null>(() => THUMB_CACHE.get(key) ?? null)

  useEffect(() => {
    if (row.status !== 'ok') return
    if (row.mediaType !== 'image' && row.mediaType !== 'video') return
    const cached = THUMB_CACHE.get(key)
    if (cached) { setUrl(cached); return }
    let alive = true
    void window.api
      .query('media.thumb', { root: row.projectPath, relPath: row.relPath, width: size })
      .then((r) => {
        THUMB_CACHE.set(key, r.dataUrl)
        if (alive) setUrl(r.dataUrl)
      })
      .catch(() => { /* 缩略图失败不影响素材记录（UI-11 §18） */ })
    return () => { alive = false }
  }, [key, row.mediaType, row.relPath, row.projectPath, row.status, size])

  const cls = size > 96 ? 'ml-thumb ml-thumb-lg' : 'ml-thumb'
  return (
    <span
      className={cls}
      aria-hidden="true"
      data-type={row.mediaType}
      style={size > 96 ? { width: size, height: size } : undefined}
    >
      {url
        ? <img src={url} alt="" />
        : <Icon name={row.mediaType === 'other' ? 'docs' : row.mediaType} size={size > 96 ? 36 : 16} />}
      {!url && size <= 96 && <span className="ml-thumb-fallback">{typeInitial(row.mediaType)}</span>}
    </span>
  )
}

export default function MediaLibraryPage({ onOpenShot, onOpenAsset, onOpenTask, focus }: Props): React.JSX.Element {
  // U15-01：导出失败走应用内持续通知（同类合并，切页不消失）
  const { notifySticky } = useAppState()
  /** U11-05：项目内进入时提供「当前项目」范围 */
  const { root: currentProjectRoot } = useProject()
  const [projects, setProjects] = useState<ProjectListItem[]>([])
  const [filters, setFilters] = useState<Filters>(() => ({ ...readFilters(), keyword: '' }))
  const [lifecycleView, setLifecycleView] = useState<LifecycleView>('active')
  const [view, setView] = useState<ViewMode>(readView)
  const [sort, setSort] = useState<MediaLibrarySort>(readSort)
  /** U11-09：分类栏 / 抽屉宽度（可拖拽，持久化） */
  const [sideWidth, setSideWidth] = useState(() => readWidth(SIDE_WIDTH_KEY, 220, SIDE_MIN, SIDE_MAX))
  const [drawerWidth, setDrawerWidth] = useState(() => readWidth(DRAWER_WIDTH_KEY, 480, DRAWER_MIN, DRAWER_MAX))
  const [search, setSearch] = useState('')
  const [offset, setOffset] = useState(0)
  const [list, setList] = useState<MediaLibraryListResult | null>(null)
  const [stats, setStats] = useState<MediaLibraryStats | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [banner, setBanner] = useState<Banner | null>(null)
  const [tick, setTick] = useState(0)
  /** 批量选择（U11-01）：键 = projectPath + \u0000 + bizId；行快照让翻页后仍能批量操作 */
  const [selected, setSelected] = useState<Selection>({})
  const [rowCache, setRowCache] = useState<Record<string, MediaLibraryRow>>({})
  const anchorRef = useRef<string | null>(null)
  /** 右键菜单（U11-02）：坐标 + 命中的行 */
  const [contextMenu, setContextMenu] = useState<{
    row: MediaLibraryRow
    x: number
    y: number
  } | null>(null)

  const [drawer, setDrawer] = useState<{ row: MediaLibraryRow } | null>(null)
  const [detail, setDetail] = useState<MediaLibraryDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)

  const [previewRow, setPreviewRow] = useState<MediaLibraryRow | null>(null)
  const [rename, setRename] = useState<RenameState | null>(null)
  const [importState, setImportState] = useState<ImportState | null>(null)

  const listReq = useRef(0)
  const detailReq = useRef(0)
  const refsRef = useRef<HTMLDivElement>(null)
  const renameDirty = rename !== null && rename.value !== rename.current
  const importDirty = importState !== null
    && importState.result === null
    && (importState.files.length > 0 || importState.check !== null)
  useUnsavedChanges('mediaLibrary', renameDirty || importDirty, '素材库（重命名 / 导入草稿）')

  const reload = useCallback((): void => { setTick((t) => t + 1) }, [])
  const clearSelection = useCallback((): void => {
    setSelected({})
    anchorRef.current = null
  }, [])
  const patchFilters = useCallback((patch: Partial<Filters>): void => {
    setFilters((f) => ({ ...f, ...patch }))
    setOffset(0)
    clearSelection()
  }, [clearSelection])

  // 全局搜索跳转：定位到所属项目 + 文件名，回到未删除素材视图
  useEffect(() => {
    if (!focus) return
    setLifecycleView('active')
    setSearch(focus.keyword)
    setFilters((f) => ({
      ...f,
      ...(focus.projectPath ? { projectPath: focus.projectPath } : {}),
      ...(focus.type ? { type: focus.type } : {}),
      keyword: focus.keyword,
    }))
    setOffset(0)
    setSelected({})
    anchorRef.current = null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.token])

  // 项目下拉：注册表（含不可访问项目，健康状态一起显示）
  useEffect(() => {
    let alive = true
    void window.api.query('registry.list', {})
      .then((rows) => { if (alive) setProjects(rows) })
      .catch(() => { if (alive) setProjects([]) })
    return () => { alive = false }
  }, [])

  // 搜索防抖 250 ms（UI-11 §8.3）
  useEffect(() => {
    const timer = setTimeout(() => {
      setFilters((f) => (f.keyword === search ? f : { ...f, keyword: search }))
      setOffset(0)
    }, 250)
    return () => clearTimeout(timer)
  }, [search])

  // 保存展示模式 / 排序偏好（§8.10 / §21）
  useEffect(() => {
    try { localStorage.setItem(VIEW_KEY, view) } catch { /* 隐私模式 */ }
  }, [view])
  useEffect(() => {
    try { localStorage.setItem(SORT_KEY, sort) } catch { /* 隐私模式 */ }
  }, [sort])

  // U11-09：分类栏 / 抽屉宽度写入偏好
  useEffect(() => {
    try { localStorage.setItem(SIDE_WIDTH_KEY, String(sideWidth)) } catch { /* 隐私模式 */ }
  }, [sideWidth])
  useEffect(() => {
    try { localStorage.setItem(DRAWER_WIDTH_KEY, String(drawerWidth)) } catch { /* 隐私模式 */ }
  }, [drawerWidth])

  function startSideResize(e: React.MouseEvent): void {
    e.preventDefault()
    const startX = e.clientX
    const start = sideWidth
    const move = (ev: MouseEvent): void => {
      setSideWidth(Math.min(SIDE_MAX, Math.max(SIDE_MIN, start + ev.clientX - startX)))
    }
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  function startDrawerResize(e: React.MouseEvent): void {
    e.preventDefault()
    const startX = e.clientX
    const start = drawerWidth
    const move = (ev: MouseEvent): void => {
      setDrawerWidth(Math.min(DRAWER_MAX, Math.max(DRAWER_MIN, start - (ev.clientX - startX))))
    }
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  // U11-04 / §21：筛选条件与项目范围写入偏好（临时选中状态不保存）
  useEffect(() => {
    try {
      localStorage.setItem(FILTERS_KEY, JSON.stringify({
        projectPath: filters.projectPath,
        type: filters.type,
        status: filters.status,
        source: filters.source,
        time: filters.time,
      }))
    } catch { /* 隐私模式 */ }
  }, [filters.projectPath, filters.type, filters.status, filters.source, filters.time])

  // 翻页后仍能对已选素材做批量操作：保留行快照（同一行以最新数据覆盖）
  useEffect(() => {
    if (!list) return
    setRowCache((prev) => {
      const next = { ...prev }
      for (const row of list.rows) next[mediaRowKey(row)] = row
      return next
    })
  }, [list])

  const timeCutoff = useMemo(() => {
    if (filters.time === 'all') return 0
    const opt = TIME_FILTERS.find((t) => t.value === filters.time)
    return opt?.ms ? Date.now() - opt.ms : 0
  }, [filters.time, tick])

  const queryBase = useMemo<MediaLibraryQuery>(() => {
    const q: MediaLibraryQuery = { sort }
    if (filters.projectPath) q.projectPath = filters.projectPath
    if (filters.type !== 'all') q.type = filters.type
    if (filters.status !== 'all') {
      if (filters.status === 'file_missing' || filters.status === 'file_invalid') {
        q.status = filters.status
      } else {
        q.bizStatus = filters.status
      }
    }
    if (filters.source !== 'all') q.sourceKind = filters.source
    if (timeCutoff > 0) q.createdAfter = timeCutoff
    if (filters.keyword.trim()) q.keyword = filters.keyword.trim()
    return q
  }, [filters, sort, timeCutoff])

  // 列表：切筛选 / 翻页 / 外部刷新都走这里；过期响应直接丢弃
  useEffect(() => {
    const token = listReq.current + 1
    listReq.current = token
    setLoading(true)
    const query: MediaLibraryQuery = { ...queryBase, lifecycle: lifecycleView, limit: PAGE_SIZE, offset }
    void window.api.query('mediaLibrary.list', query)
      .then((r) => {
        if (token !== listReq.current) return
        setList(r)
        setError(null)
      })
      .catch((e) => {
        if (token !== listReq.current) return
        setError(errText(e))
      })
      .finally(() => {
        if (token === listReq.current) setLoading(false)
      })
  }, [queryBase, lifecycleView, offset, tick])

  // 左侧分类真实统计（§7.3）；不把类型 / 状态算进去
  useEffect(() => {
    let alive = true
    const q: MediaLibraryQuery = { ...queryBase, limit: undefined, offset: undefined }
    delete q.type
    delete q.status
    delete q.bizStatus
    void window.api.query('mediaLibrary.stats', q)
      .then((r) => { if (alive) setStats(r) })
      .catch(() => { if (alive) setStats(null) })
    return () => { alive = false }
  }, [queryBase, tick])

  const selectedProject = useMemo(
    () => projects.find((p) => p.path === filters.projectPath) ?? null,
    [projects, filters.projectPath],
  )
  const projectUnavailable = Boolean(
    filters.projectPath && selectedProject && selectedProject.health !== 'normal',
  )
  const unavailableProjects = projects.filter((p) => p.health !== 'normal')
  const allProjectsUnavailable = projects.length > 0 && unavailableProjects.length === projects.length

  const rows = list?.rows ?? []
  const total = list?.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const page = Math.floor(offset / PAGE_SIZE) + 1

  const hasFilters = Boolean(
    filters.projectPath ||
    filters.type !== 'all' ||
    filters.status !== 'all' ||
    filters.source !== 'all' ||
    filters.time !== 'all' ||
    filters.keyword.trim(),
  )

  const clearFilters = useCallback((): void => {
    setSearch('')
    setFilters({
      projectPath: '', type: 'all', status: 'all', source: 'all', time: 'all', keyword: '',
    })
    setLifecycleView('active')
    setOffset(0)
    clearSelection()
  }, [clearSelection])

  // ---------- 批量选择（U11-01 / §10.4） ----------
  const rowKeys = rows.map(mediaRowKey)
  const selectedRows = useMemo(
    () => Object.keys(selected)
      .map((key) => rowCache[key])
      .filter((row): row is MediaLibraryRow => Boolean(row)),
    [selected, rowCache],
  )
  const allPageSelected = isPageSelected(selected, rowKeys)
  const somePageSelected = !allPageSelected && rowKeys.some((key) => isSelected(selected, key))

  function handleRowClick(row: MediaLibraryRow, e: React.MouseEvent): void {
    const key = mediaRowKey(row)
    const result = selectionAfterClick(selected, rowKeys, anchorRef.current, key, {
      toggle: e.ctrlKey || e.metaKey,
      range: e.shiftKey,
    })
    anchorRef.current = result.anchor
    setRowCache((prev) => ({ ...prev, [key]: row }))
    setSelected(result.selected)
  }

  function toggleRowSelection(row: MediaLibraryRow): void {
    const key = mediaRowKey(row)
    anchorRef.current = key
    setRowCache((prev) => ({ ...prev, [key]: row }))
    setSelected((prev) => toggleKey(prev, key))
  }

  function selectAllOnPage(): void {
    setSelected((prev) => togglePage(prev, rowKeys))
  }

  function openContextMenu(e: React.MouseEvent, row: MediaLibraryRow): void {
    e.preventDefault()
    e.stopPropagation()
    // 菜单 220 × 300 左右：贴边时向内收，避免被窗口裁掉
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 240))
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 320))
    setContextMenu({ row, x, y })
  }

  const loadDetail = useCallback(async (row: MediaLibraryRow): Promise<void> => {
    const token = detailReq.current + 1
    detailReq.current = token
    setDetailLoading(true)
    setDetailError(null)
    try {
      const d = await window.api.query('mediaLibrary.detail', {
        projectPath: row.projectPath,
        fileBizId: row.bizId,
      })
      if (token !== detailReq.current) return
      setDetail(d)
    } catch (e) {
      if (token !== detailReq.current) return
      setDetail(null)
      setDetailError(errText(e))
    } finally {
      if (token === detailReq.current) setDetailLoading(false)
    }
  }, [])

  const openDetail = useCallback((row: MediaLibraryRow): void => {
    setDrawer({ row })
    setDetail(null)
    void loadDetail(row)
  }, [loadDetail])

  const openDetailById = useCallback(async (projectPath: string, bizId: string): Promise<void> => {
    try {
      const d = await window.api.query('mediaLibrary.detail', { projectPath, fileBizId: bizId })
      setDrawer({ row: d.row })
      setDetail(d)
      setDetailError(null)
    } catch (e) {
      setBanner({ text: `打开素材失败：${errText(e)}`, tone: 'bad' })
    }
  }, [])

  // U11-11：外部跳转带素材 ID 时，进入后自动定位并打开详情
  useEffect(() => {
    const fileBizId = focus?.fileBizId?.trim()
    if (!fileBizId || !focus?.projectPath) return
    void openDetailById(focus.projectPath, fileBizId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.token])

  const closeDrawer = useCallback((): void => {
    detailReq.current += 1
    setDrawer(null)
    setDetail(null)
    setDetailError(null)
    setDetailLoading(false)
  }, [])

  const reloadDetail = useCallback((): void => {
    setDetail(null)
    if (drawer) void loadDetail(drawer.row)
  }, [drawer, loadDetail])

  async function fetchRefs(row: MediaLibraryRow): Promise<MediaLibraryRef[]> {
    if (detail && detail.row.bizId === row.bizId && detail.row.projectPath === row.projectPath) {
      return detail.refs
    }
    try {
      return await window.api.query('mediaLibrary.references', {
        projectPath: row.projectPath,
        fileBizId: row.bizId,
      })
    } catch {
      return []
    }
  }

  function showReferenced(refs: MediaLibraryRef[], message: string): void {
    setConfirm({
      kind: 'refs',
      refs,
      message: message || '该素材正在被以下业务对象引用，删除可能影响相关内容。',
    })
  }

  async function askTrash(row: MediaLibraryRow): Promise<void> {
    if (row.refCount > 0) {
      showReferenced(await fetchRefs(row), `该素材正在被 ${row.refCount} 个业务对象引用，删除可能影响相关内容。`)
      return
    }
    setConfirm({ kind: 'trash', row })
  }

  async function askPurge(row: MediaLibraryRow): Promise<void> {
    if (row.refCount > 0) {
      showReferenced(await fetchRefs(row), `该素材仍被 ${row.refCount} 个业务对象引用，不能物理删除。`)
      return
    }
    setConfirm({ kind: 'purge', row, checked: false })
  }

  async function afterMutation(row: MediaLibraryRow): Promise<void> {
    reload()
    if (drawer && drawer.row.bizId === row.bizId && drawer.row.projectPath === row.projectPath) {
      reloadDetail()
    }
  }

  async function doHide(row: MediaLibraryRow): Promise<void> {
    setBusy(true)
    try {
      const r = await window.api.cmd('mediaLibrary.hide', {
        projectPath: row.projectPath, fileBizId: row.bizId,
      })
      if (!r.ok) {
        setBanner({ text: r.message ?? '隐藏失败', tone: 'bad' })
        return
      }
      setBanner({ text: '已从默认列表隐藏。', tone: 'good' })
      await afterMutation(row)
    } catch (e) {
      setBanner({ text: `隐藏失败：${errText(e)}`, tone: 'bad' })
    } finally {
      setBusy(false)
    }
  }

  async function doRestore(row: MediaLibraryRow): Promise<void> {
    setBusy(true)
    try {
      const r = await window.api.cmd('mediaLibrary.restore', {
        projectPath: row.projectPath, fileBizId: row.bizId,
      })
      if (!r.ok) {
        setBanner({ text: r.message ?? '恢复失败', tone: 'bad' })
        return
      }
      setBanner({ text: '已恢复到默认素材列表。', tone: 'good' })
      await afterMutation(row)
    } catch (e) {
      setBanner({ text: `恢复失败：${errText(e)}`, tone: 'bad' })
    } finally {
      setBusy(false)
    }
  }

  async function doTrash(row: MediaLibraryRow): Promise<void> {
    setBusy(true)
    try {
      const r = await window.api.cmd('mediaLibrary.trash', {
        projectPath: row.projectPath, fileBizId: row.bizId,
      })
      if (!r.ok) {
        if (r.reason === 'referenced') {
          showReferenced(await fetchRefs(row), r.message ?? '该素材正在被业务对象引用。')
        } else {
          setBanner({ text: r.message ?? '删除失败', tone: 'bad' })
        }
        return
      }
      setConfirm(null)
      setBanner({ text: '已放入回收站（文件仍保留）。', tone: 'good' })
      await afterMutation(row)
    } catch (e) {
      setBanner({ text: `删除失败：${errText(e)}`, tone: 'bad' })
    } finally {
      setBusy(false)
    }
  }

  async function doPurge(row: MediaLibraryRow): Promise<void> {
    setBusy(true)
    try {
      const r = await window.api.cmd('mediaLibrary.purge', {
        projectPath: row.projectPath, fileBizId: row.bizId,
      })
      if (!r.ok) {
        if (r.reason === 'referenced') {
          showReferenced(await fetchRefs(row), r.message ?? '该素材仍被业务对象引用。')
        } else {
          setBanner({ text: r.message ?? '物理删除失败', tone: 'bad' })
        }
        return
      }
      setConfirm(null)
      setBanner({ text: '物理文件已删除，素材记录保留为「已清理」。', tone: 'good' })
      await afterMutation(row)
    } catch (e) {
      setBanner({ text: `物理删除失败：${errText(e)}`, tone: 'bad' })
    } finally {
      setBusy(false)
    }
  }

  async function locate(row: MediaLibraryRow): Promise<void> {
    setBusy(true)
    try {
      const r = await window.api.cmd('mediaLibrary.locate', {
        projectPath: row.projectPath, fileBizId: row.bizId,
      })
      if (r.ok) {
        setBanner({ text: '已在文件管理器中打开所在文件夹。', tone: 'good' })
      } else if (!r.exists) {
        // §16.2 固定文案
        setBanner({ text: '素材文件不存在，无法打开文件位置。', tone: 'bad' })
      } else {
        setBanner({ text: r.error ?? '无法打开文件夹', tone: 'warn' })
      }
    } catch (e) {
      setBanner({ text: `定位失败：${errText(e)}`, tone: 'bad' })
    } finally {
      setBusy(false)
    }
  }

  async function copyPath(row: MediaLibraryRow): Promise<void> {
    let absPath = ''
    let exists = false
    try {
      const d = await window.api.query('mediaLibrary.detail', {
        projectPath: row.projectPath, fileBizId: row.bizId,
      })
      absPath = d.absPath
      exists = d.exists
    } catch (e) {
      setBanner({ text: `读取文件路径失败：${errText(e)}`, tone: 'bad' })
      return
    }
    if (!exists || !absPath) {
      // §16.3：不能复制一个不存在的虚拟路径并让用户误以为成功
      setBanner({ text: '素材文件缺失，无法复制真实路径。', tone: 'bad' })
      return
    }
    const ok = await copyText(absPath)
    setBanner(
      ok
        ? { text: '已复制文件路径。', tone: 'good' }
        : { text: '复制失败：当前环境不允许写剪贴板。', tone: 'bad' },
    )
  }

  async function exportRow(row: MediaLibraryRow): Promise<void> {
    if (isMissing(row)) {
      setBanner({ text: '素材文件缺失，无法导出；请先重新定位文件。', tone: 'warn' })
      return
    }
    setBusy(true)
    try {
      const r = await window.api.cmd('mediaLibrary.exportFile', {
        projectPath: row.projectPath,
        fileBizIds: [row.bizId],
      })
      if (r.canceled) {
        if (r.error) setBanner({ text: r.error, tone: 'warn' })
        return
      }
      if (r.error && r.exported.length === 0) {
        setBanner({ text: r.error, tone: 'bad' })
        notifySticky(`素材导出失败：${r.error}`, 'bad', { mergeKey: 'export-failure' })
        return
      }
      if (r.exported.length > 0) {
        setBanner({ text: `已导出：${r.exported[0].targetPath}`, tone: 'good' })
      }
      if (r.failed.length > 0) {
        setBanner({ text: `导出失败：${r.failed[0].reason}`, tone: 'bad' })
        notifySticky(`素材导出失败：${r.failed[0].reason}`, 'bad', { mergeKey: 'export-failure' })
      }
    } catch (e) {
      setBanner({ text: `导出失败：${errText(e)}`, tone: 'bad' })
      notifySticky(`素材导出失败：${errText(e)}`, 'bad', { mergeKey: 'export-failure' })
    } finally {
      setBusy(false)
    }
  }

  // ---------- 批量导出 / 批量删除（U11-01） ----------

  /** 批量导出：跨项目一次选目录；缺失 / 已删除的素材明确跳过并计数 */
  async function exportSelected(): Promise<void> {
    const picked = selectedRows
    if (picked.length === 0) {
      setBanner({ text: '先勾选要导出的素材。', tone: 'warn' })
      return
    }
    const exportable = picked.filter((r) => r.lifecycle === 'active' && r.status === 'ok')
    const skipped = picked.length - exportable.length
    if (exportable.length === 0) {
      setBanner({ text: '选中的素材文件缺失 / 无法读取 / 已删除，无法导出。', tone: 'bad' })
      return
    }
    const byProject = new Map<string, string[]>()
    for (const row of exportable) {
      const list = byProject.get(row.projectPath)
      if (list) list.push(row.bizId)
      else byProject.set(row.projectPath, [row.bizId])
    }
    const groups = [...byProject.entries()].map(([projectPath, fileBizIds]) => ({
      projectPath,
      fileBizIds,
    }))
    setBusy(true)
    try {
      const r = await window.api.cmd('mediaLibrary.exportBatch', { groups })
      if (r.canceled) {
        if (r.error) setBanner({ text: r.error, tone: 'warn' })
        return
      }
      const parts: string[] = []
      if (r.exported.length > 0) {
        parts.push(`已导出 ${r.exported.length} 个（${r.exported[0].targetPath}）`)
      }
      if (skipped > 0) parts.push(`${skipped} 个文件缺失 / 无法读取 / 已删除，未导出`)
      if (r.failed.length > 0) parts.push(`${r.failed.length} 个失败：${r.failed[0].reason}`)
      if (r.error) parts.push(r.error)
      const tone: Banner['tone'] = r.failed.length > 0 || (r.error && r.exported.length === 0)
        ? 'bad'
        : skipped > 0 ? 'warn' : 'good'
      setBanner({ text: parts.join('；'), tone })
      if (r.failed.length > 0) {
        notifySticky(`素材批量导出：${r.failed.length} 个失败`, 'bad', { mergeKey: 'export-failure' })
      }
      if (r.exported.length > 0) clearSelection()
    } catch (e) {
      setBanner({ text: `批量导出失败：${errText(e)}`, tone: 'bad' })
      notifySticky(`素材批量导出失败：${errText(e)}`, 'bad', { mergeKey: 'export-failure' })
    } finally {
      setBusy(false)
    }
  }

  /** 批量删除前先按引用计数分组：有引用的进「阻止」列表，不混进确认删除数量 */
  function askBatchTrash(): void {
    const picked = selectedRows
    if (picked.length === 0) {
      setBanner({ text: '先勾选要删除的素材。', tone: 'warn' })
      return
    }
    const rows = picked.filter((r) => r.lifecycle === 'active' && r.refCount === 0)
    const blocked = picked.filter((r) => r.lifecycle !== 'active' || r.refCount > 0)
    setConfirm({ kind: 'batchTrash', rows, blocked })
  }

  async function doBatchTrash(): Promise<void> {
    if (!confirm || confirm.kind !== 'batchTrash') return
    const rows = confirm.rows
    if (rows.length === 0) {
      setConfirm(null)
      return
    }
    setBusy(true)
    try {
      const r = await window.api.cmd('mediaLibrary.trashBatch', {
        items: rows.map((row) => ({ projectPath: row.projectPath, fileBizId: row.bizId })),
      })
      setConfirm(null)
      const next: Selection = {}
      for (const refused of r.refused) next[`${refused.projectPath}\u0000${refused.bizId}`] = true
      setSelected(next)
      anchorRef.current = null
      const parts = [`已删除 ${r.deleted.length} 个素材（放入回收站）`]
      if (r.refused.length > 0) {
        const first = r.refused[0]
        parts.push(`${r.refused.length} 个未删除：${first.displayName}（${first.reason ?? '引用检查未通过'}）`)
      }
      if (confirm.blocked.length > 0) {
        parts.push(`${confirm.blocked.length} 个因仍被引用 / 已在回收站而跳过`)
      }
      setBanner({
        text: parts.join('；'),
        tone: r.refused.length > 0 || confirm.blocked.length > 0 ? 'warn' : 'good',
      })
      await afterMutation(rows[0])
    } catch (e) {
      setBanner({ text: `批量删除失败：${errText(e)}`, tone: 'bad' })
    } finally {
      setBusy(false)
    }
  }

  async function relink(row: MediaLibraryRow): Promise<void> {
    setBusy(true)
    try {
      const picked = await window.api.cmd('mediaLibrary.pickFiles', {
        title: '重新定位素材文件',
        multi: false,
      })
      if (picked.unsupported) {
        setBanner({ text: '当前环境不支持系统文件选择框，请在桌面版重新定位。', tone: 'warn' })
        return
      }
      if (picked.canceled || picked.files.length === 0) return
      const r = await window.api.cmd('mediaLibrary.relink', {
        projectPath: row.projectPath,
        fileBizId: row.bizId,
        newPath: picked.files[0],
      })
      if (!r.ok) {
        setBanner({ text: r.message ?? '重新定位失败', tone: 'bad' })
        return
      }
      setBanner({ text: '已重新定位；文件内容哈希与登记一致。', tone: 'good' })
      await afterMutation(row)
    } catch (e) {
      setBanner({ text: `重新定位失败：${errText(e)}`, tone: 'bad' })
    } finally {
      setBusy(false)
    }
  }

  function openRename(row: MediaLibraryRow): void {
    setRename({ row, current: row.displayName, value: row.displayName, error: '' })
  }

  async function submitRename(): Promise<void> {
    if (!rename) return
    const name = rename.value.trim()
    if (!name) {
      setRename({ ...rename, error: '显示名称不能为空。' })
      return
    }
    if ([...name].length > 100) {
      setRename({ ...rename, error: '显示名称最长 100 个字符。' })
      return
    }
    setBusy(true)
    try {
      const r = await window.api.cmd('mediaLibrary.rename', {
        projectPath: rename.row.projectPath,
        fileBizId: rename.row.bizId,
        displayName: name,
      })
      if (!r.ok) {
        setRename({ ...rename, error: r.message ?? '重命名失败' })
        return
      }
      setRename(null)
      setBanner({ text: '显示名称已更新（物理文件名与素材 ID 不变）。', tone: 'good' })
      reload()
      if (drawer && drawer.row.bizId === rename.row.bizId) {
        setDrawer({ row: { ...drawer.row, displayName: name } })
        reloadDetail()
      }
    } catch (e) {
      setRename({ ...rename, error: `重命名失败：${errText(e)}` })
    } finally {
      setBusy(false)
    }
  }

  // ---------- 导入（§13） ----------

  function openImport(): void {
    const defaultTarget = filters.projectPath || (projects.length === 1 ? projects[0].path : '')
    setImportState({
      targetPath: defaultTarget,
      files: [],
      check: null,
      excluded: new Set(),
      result: null,
      checking: false,
      busy: false,
      error: null,
    })
  }

  async function runImportCheck(target: string, files: string[]): Promise<void> {
    if (!target || files.length === 0) return
    setImportState((s) => (s ? { ...s, checking: true, error: null, result: null } : s))
    try {
      const check = await window.api.cmd('mediaLibrary.importCheck', { projectPath: target, files })
      setImportState((s) => (s ? {
        ...s,
        check,
        checking: false,
        // U11-10：检测到重复默认「跳过导入」；用户仍可手动勾选强制导入
        excluded: new Set<string>(
          check.items.filter((i) => i.duplicate).map((i) => i.file),
        ),
      } : s))
    } catch (e) {
      setImportState((s) => (s ? { ...s, checking: false, error: `检查文件失败：${errText(e)}` } : s))
    }
  }

  async function pickImportFiles(): Promise<void> {
    if (!importState) return
    if (!importState.targetPath) {
      setImportState({ ...importState, error: '请先选择目标项目。' })
      return
    }
    try {
      const picked = await window.api.cmd('mediaLibrary.pickFiles', {
        title: '导入素材',
        multi: true,
      })
      if (picked.unsupported) {
        setImportState({
          ...importState,
          error: '当前环境不支持系统文件选择框；请在桌面版导入素材。',
        })
        return
      }
      if (picked.canceled || picked.files.length === 0) return
      setImportState({ ...importState, files: picked.files, error: null })
      await runImportCheck(importState.targetPath, picked.files)
    } catch (e) {
      setImportState({ ...importState, error: `选择文件失败：${errText(e)}` })
    }
  }

  async function confirmImport(): Promise<void> {
    if (!importState || !importState.targetPath) return
    const files = importState.files.filter((f) => !importState.excluded.has(f))
    if (files.length === 0) {
      setImportState({ ...importState, error: '没有可导入的文件。' })
      return
    }
    setImportState({ ...importState, busy: true, error: null })
    try {
      const r = await window.api.cmd('mediaLibrary.import', {
        projectPath: importState.targetPath,
        files,
      })
      setImportState((s) => (s ? { ...s, busy: false, result: r } : s))
      setLifecycleView('active')
      setOffset(0)
      reload()
      setBanner({
        text: `导入完成：成功 ${r.imported} · 跳过 ${r.skipped}（重复 / 已存在） · 失败 ${r.rejected.length}`,
        tone: r.rejected.length > 0 ? 'warn' : 'good',
      })
    } catch (e) {
      setImportState((s) => (s ? { ...s, busy: false, error: `导入失败：${errText(e)}` } : s))
    }
  }

  // ---------- 分类 / 展示 ----------

  function selectCategory(category: 'all' | MediaLibraryType | 'deleted'): void {
    clearSelection()
    if (category === 'deleted') {
      setLifecycleView('deleted')
      setFilters((f) => ({ ...f, type: 'all' }))
      setOffset(0)
      return
    }
    setLifecycleView('active')
    // §8.4：点左侧图片分类 → 类型筛选同步为图片
    setFilters((f) => ({ ...f, type: category }))
    setOffset(0)
  }

  const category: 'all' | MediaLibraryType | 'deleted' =
    lifecycleView === 'deleted' ? 'deleted' : filters.type

  const detailRow = detail?.row ?? drawer?.row ?? null
  const refs = detail?.refs ?? []

  function refJump(ref: MediaLibraryRef): void {
    if (!detailRow) return
    if (ref.kind === 'shot') {
      onOpenShot(detailRow.projectPath, ref.bizId)
      return
    }
    if (ref.kind === 'asset' && ref.assetType && ref.assetType !== 'shot') {
      onOpenAsset(detailRow.projectPath, ref.assetType, ref.bizId)
    }
  }

  function renderEmpty(): React.JSX.Element {
    if (error) {
      return (
        <ErrorBlock
          title="素材库加载失败"
          description={`${error}。当前列表可能不完整，不影响已有素材文件。`}
          action={<button className="ml-btn" onClick={reload}>重新加载</button>}
        />
      )
    }
    if (loading && !list) {
      return <LoadingBlock message="正在加载素材…" block />
    }
    if (projectUnavailable) {
      return (
        <ErrorBlock
          title="项目不可访问"
          description="无法打开该项目的数据库。请检查项目位置是否被移动或删除，或先恢复项目后再查看素材。"
        />
      )
    }
    if (allProjectsUnavailable) {
      return (
        <ErrorBlock
          title="项目不可访问"
          description="已登记项目的数据库都打不开。请先恢复项目位置，再回来看素材。"
        />
      )
    }
    if (lifecycleView === 'deleted' && !hasFilters) {
      return (
        <EmptyState
          title="回收站里没有素材。"
          description="删除的素材会先进入这里，可以恢复或物理删除。"
        />
      )
    }
    if (hasFilters) {
      return (
        <EmptyState
          title="没有符合当前条件的素材。"
          action={<button className="ml-btn" onClick={clearFilters}>清除筛选</button>}
        />
      )
    }
    return (
      <EmptyState
        title="还没有素材。"
        description="导入图片、视频或音频后，会出现在这里。"
        action={<button className="ml-btn" onClick={openImport}>导入素材</button>}
      />
    )
  }

  function statusBadges(row: MediaLibraryRow): React.JSX.Element {
    const tone = row.lifecycle === 'deleted'
      ? 'ml-c-neutral'
      : row.bizStatus === 'adopted'
        ? 'ml-c-good'
        : 'ml-c-neutral'
    return (
      <span className="ml-badges">
        {row.lifecycle === 'deleted'
          ? <span className="ml-badge ml-c-neutral">已删除</span>
          : <span className={`ml-badge ${tone}`}>{BIZ_STATUS_LABEL[row.bizStatus]}</span>}
        {row.status !== 'ok' && (
          <span className="ml-badge ml-c-bad">
            {row.status === 'file_missing' ? '文件缺失' : '文件无法读取'}
          </span>
        )}
      </span>
    )
  }

  function renderGrid(): React.JSX.Element {
    return (
      <div className="ml-grid">
        {rows.map((row) => {
          const key = mediaRowKey(row)
          const checked = isSelected(selected, key)
          return (
            <div
              className={`ml-card${checked ? ' selected' : ''}`}
              key={key}
              role="button"
              tabIndex={0}
              onClick={(e) => handleRowClick(row, e)}
              onDoubleClick={() => setPreviewRow(row)}
              onContextMenu={(e) => openContextMenu(e, row)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') setPreviewRow(row)
                if (e.key === ' ') {
                  e.preventDefault()
                  toggleRowSelection(row)
                }
              }}
            >
              <span className="ml-card-check" onClick={(e) => e.stopPropagation()}>
                <Checkbox
                  checked={checked}
                  onChange={() => toggleRowSelection(row)}
                  label=""
                />
              </span>
              <div className="ml-card-thumb">
                <Thumb row={row} size={200} />
                {(row.mediaType === 'video' || row.mediaType === 'audio') && (
                  <span className="ml-card-duration">{durationText(row.durationSec)}</span>
                )}
              </div>
              <div className="ml-card-name" title={row.displayName}>{row.displayName}</div>
              <div className="ml-card-sub">
                <span>{TYPE_LABEL[row.mediaType]}</span>
                <span>{sizeText(row.size)}</span>
              </div>
              <div className="ml-card-project" title={row.projectPath}>{row.projectName}</div>
              <div className="ml-card-foot">
                {statusBadges(row)}
                <span className="ml-card-source">{sourceText(row.sourceKind)}</span>
              </div>
              <div className="ml-card-ops">
                <button className="ml-link" onClick={(e) => { e.stopPropagation(); openDetail(row) }}>详情</button>
                <button className="ml-link" onClick={(e) => { e.stopPropagation(); setPreviewRow(row) }}>预览</button>
              </div>
            </div>
          )
        })}
      </div>
    )
  }

  function toggleSortBy(field: 'name' | 'size' | 'added'): void {
    if (field === 'name') setSort((s) => (s === 'name_asc' ? 'name_desc' : 'name_asc'))
    else if (field === 'size') setSort((s) => (s === 'size_desc' ? 'size_asc' : 'size_desc'))
    else setSort((s) => (s === 'added_desc' ? 'added_asc' : 'added_desc'))
    setOffset(0)
  }

  function renderList(): React.JSX.Element {
    return (
      <div className="ml-table-wrap">
        <table className="ml-table">
          <colgroup>
            <col className="ml-col-check" />
            <col className="ml-col-file" />
            <col className="ml-col-type" />
            <col className="ml-col-project" />
            <col className="ml-col-source" />
            <col className="ml-col-status" />
            <col className="ml-col-size" />
            <col className="ml-col-time" />
            <col className="ml-col-ops" />
          </colgroup>
          <thead>
            <tr>
              <th className="ml-col-check">
                <Checkbox
                  checked={allPageSelected}
                  indeterminate={somePageSelected}
                  onChange={selectAllOnPage}
                  label=""
                />
              </th>
              <th><button className="ml-th-sort" onClick={() => toggleSortBy('name')}>素材</button></th>
              <th>类型</th>
              <th>所属项目</th>
              <th className="ml-col-source">来源</th>
              <th>状态</th>
              <th><button className="ml-th-sort" onClick={() => toggleSortBy('size')}>文件大小</button></th>
              <th className="ml-col-time"><button className="ml-th-sort" onClick={() => toggleSortBy('added')}>添加时间</button></th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const key = mediaRowKey(row)
              const checked = isSelected(selected, key)
              return (
                <tr
                  key={key}
                  className={checked ? 'selected' : ''}
                  onClick={(e) => handleRowClick(row, e)}
                  onDoubleClick={() => setPreviewRow(row)}
                  onContextMenu={(e) => openContextMenu(e, row)}
                >
                  <td className="ml-col-check" onClick={(e) => e.stopPropagation()}>
                    <Checkbox
                      checked={checked}
                      onChange={() => toggleRowSelection(row)}
                      label=""
                    />
                  </td>
                  <td>
                    <div className="ml-file-cell">
                      <Thumb row={row} />
                      <span className="ml-file-main">
                        <span className="ml-name" title={row.displayName}>{row.displayName}</span>
                        <span className="ml-sub mono" title={row.relPath}>
                          {row.bizId} · {row.fileName !== row.displayName ? row.fileName : row.storageName}
                        </span>
                      </span>
                    </div>
                  </td>
                  <td>{TYPE_LABEL[row.mediaType]}</td>
                  <td>
                    <span className="ml-ellipsis" title={row.projectPath}>{row.projectName}</span>
                  </td>
                  <td className="ml-col-source">{sourceText(row.sourceKind)}</td>
                  <td>{statusBadges(row)}</td>
                  <td>{sizeText(row.size)}</td>
                  <td className="ml-col-time">{timeText(row.createdAt)}</td>
                  <td>
                    <span className="ml-ops" onClick={(e) => e.stopPropagation()}>
                      <button className="ml-link" disabled={busy} onClick={() => openDetail(row)}>详情</button>
                      <button className="ml-link" disabled={busy} onClick={() => setPreviewRow(row)}>预览</button>
                    </span>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    )
  }

  function renderPager(): React.JSX.Element {
    return (
      <div className="ml-pager">
        <span>共 {total} 个素材</span>
        <span>第 {page} / {pageCount} 页</span>
        <button className="ml-btn" disabled={offset === 0 || loading} onClick={() => setOffset((v) => Math.max(0, v - PAGE_SIZE))}>上一页</button>
        <button className="ml-btn" disabled={offset + PAGE_SIZE >= total || loading} onClick={() => setOffset((v) => v + PAGE_SIZE)}>下一页</button>
      </div>
    )
  }

  const importCheck = importState?.check ?? null
  const importResult = importState?.result ?? null
  const importSelectedCount = !importState
    ? 0
    : importState.check
      ? importState.check.items.filter((i) => (
        i.exists && i.mediaType !== 'unsupported' && !importState.excluded.has(i.file)
      )).length
      : importState.files.filter((f) => !importState.excluded.has(f)).length

  return (
    <>
      <PageTitleBar
        title="素材库"
        subtitle="查看与管理所有项目的图片、视频、音频和其他素材文件。"
        actions={(
          <>
            <button className="ml-btn ml-btn-primary" disabled={busy} onClick={openImport}>
              <Icon name="plus" size={15} />导入素材
            </button>
            <button className="ml-btn" disabled={loading} onClick={reload}>
              <Icon name="refresh" size={15} />{loading ? '刷新中…' : '刷新'}
            </button>
          </>
        )}
      />

      <div className="workspace-scroll ml-scroll">
        {banner && (
          <div className={`ml-banner ${banner.tone}`} role="status">
            <span>{banner.text}</span>
            <button className="ml-link" onClick={() => setBanner(null)}>关闭</button>
          </div>
        )}

        {error && rows.length > 0 && (
          <div className="ml-banner bad" role="alert">
            <span>素材库加载失败：{error}（下面仍是上一次的列表）</span>
            <button className="ml-link" onClick={reload}>重试</button>
          </div>
        )}

        {unavailableProjects.length > 0 && !filters.projectPath && (
          <div className="ml-banner warn" role="status">
            有 {unavailableProjects.length} 个项目当前不可访问：{unavailableProjects.map((p) => p.name).slice(0, 4).join('、')}
            {unavailableProjects.length > 4 ? ' 等' : ''}。它们的历史素材暂时无法列出。
          </div>
        )}

        <div className="ml-layout">
          <aside
            className="ml-side"
            aria-label="素材分类"
            style={{ width: sideWidth, flexBasis: sideWidth }}
          >
            <div className="ml-side-title">分类</div>
            <button
              className={`ml-side-item${category === 'all' ? ' active' : ''}`}
              onClick={() => selectCategory('all')}
            >
              <span>全部素材</span><span className="ml-side-count">{stats?.total ?? 0}</span>
            </button>
            {(['image', 'video', 'audio', 'other'] as const).map((type) => (
              <button
                key={type}
                className={`ml-side-item${category === type ? ' active' : ''}`}
                onClick={() => selectCategory(type)}
              >
                <span>{TYPE_LABEL[type]}</span>
                <span className="ml-side-count">{stats ? stats[type] : 0}</span>
              </button>
            ))}
            <div className="ml-side-sep" />
            <button
              className={`ml-side-item${category === 'deleted' ? ' active' : ''}`}
              onClick={() => selectCategory('deleted')}
            >
              <span>已删除</span><span className="ml-side-count">{stats?.deleted ?? 0}</span>
            </button>
          </aside>

          {/* U11-09：分类栏宽度可拖拽（持久化） */}
          <div
            className="ml-side-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整分类栏宽度"
            onMouseDown={startSideResize}
          />

          <div className="ml-main">
            <div className="ml-filters">
              <label className="ml-field-inline">
                <span>项目</span>
                <select
                  className="ml-select project"
                  value={filters.projectPath}
                  aria-label="项目筛选"
                  onChange={(e) => patchFilters({ projectPath: e.target.value })}
                >
                  <option value="">全部项目</option>
                  {/* U11-05：从项目内进入素材库时，可直接筛选「当前项目」 */}
                  {currentProjectRoot.trim() && (
                    <option value={currentProjectRoot}>
                      当前项目（{projects.find((p) => p.path === currentProjectRoot)?.name ?? '已打开工程'}）
                    </option>
                  )}
                  {projects.map((p) => (
                    <option key={p.path} value={p.path}>
                      {p.name}{p.health === 'normal' ? '' : '（不可访问）'}
                    </option>
                  ))}
                </select>
              </label>

              <label className="ml-search" title="搜索显示名称 / 文件名 / 项目名 / 素材 ID">
                <Icon name="search" size={15} />
                <TextInput
                  value={search}
                  placeholder="搜索显示名称 / 文件名 / 素材 ID"
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>

              <label className="ml-field-inline">
                <span>类型</span>
                <select
                  className="ml-select"
                  value={filters.type}
                  aria-label="类型筛选"
                  onChange={(e) => patchFilters({ type: e.target.value as Filters['type'] })}
                >
                  {TYPE_FILTERS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
              </label>

              <label className="ml-field-inline">
                <span>状态</span>
                <select
                  className="ml-select"
                  value={filters.status}
                  aria-label="状态筛选"
                  onChange={(e) => patchFilters({ status: e.target.value as StatusFilter })}
                >
                  {STATUS_FILTERS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
              </label>
            </div>

            <div className="ml-toolbar2">
              <label className="ml-field-inline">
                <span>来源</span>
                <select
                  className="ml-select"
                  value={filters.source}
                  aria-label="来源筛选"
                  onChange={(e) => patchFilters({ source: e.target.value as SourceFilter })}
                >
                  {SOURCE_FILTERS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
              </label>

              <label className="ml-field-inline">
                <span>时间</span>
                <select
                  className="ml-select"
                  value={filters.time}
                  aria-label="时间筛选"
                  onChange={(e) => patchFilters({ time: e.target.value as TimeFilter })}
                >
                  {TIME_FILTERS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
              </label>

              <label className="ml-field-inline">
                <span>排序</span>
                <select
                  className="ml-select"
                  value={sort}
                  aria-label="排序"
                  onChange={(e) => { setSort(e.target.value as MediaLibrarySort); setOffset(0) }}
                >
                  {SORT_OPTIONS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
              </label>

              <div className="ml-view-toggle" role="group" aria-label="展示模式">
                <button
                  className={`ml-btn${view === 'grid' ? ' active' : ''}`}
                  aria-pressed={view === 'grid'}
                  onClick={() => setView('grid')}
                >
                  <Icon name="grid" size={15} />网格
                </button>
                <button
                  className={`ml-btn${view === 'list' ? ' active' : ''}`}
                  aria-pressed={view === 'list'}
                  onClick={() => setView('list')}
                >
                  <Icon name="list" size={15} />列表
                </button>
              </div>

              {hasFilters && (
                <button className="ml-link ml-clear" onClick={clearFilters}>清除筛选</button>
              )}
            </div>

            {/* U11-01 / §10.4：批量操作前始终显示已选数量；只提供导出与删除 */}
            <div className="ml-batchbar" role="group" aria-label="批量操作">
              <Checkbox
                checked={allPageSelected}
                indeterminate={somePageSelected}
                onChange={selectAllOnPage}
                label="全选当前页"
              />
              <span className={`ml-batch-count${selectedCount(selected) > 0 ? ' on' : ''}`}>
                已选 {selectedCount(selected)} 个
              </span>
              <button
                className="ml-btn"
                disabled={busy || selectedCount(selected) === 0}
                onClick={() => void exportSelected()}
              >
                <Icon name="delivery" size={14} />批量导出
              </button>
              <button
                className="ml-btn ml-btn-danger"
                disabled={busy || selectedCount(selected) === 0 || lifecycleView === 'deleted'}
                title={lifecycleView === 'deleted' ? '回收站里请逐条恢复或物理删除' : '先检查引用，有引用的素材会跳过'}
                onClick={askBatchTrash}
              >
                <Icon name="trash" size={14} />批量删除
              </button>
              {selectedCount(selected) > 0 && (
                <button className="ml-link" onClick={clearSelection}>清除选择</button>
              )}
            </div>

            {rows.length === 0 ? renderEmpty() : view === 'grid' ? renderGrid() : renderList()}
            {rows.length > 0 && renderPager()}
          </div>
        </div>
      </div>

      {/* U11-02 / §9.4：卡片 / 行右键菜单；不可执行项禁用并给原因 */}
      {contextMenu && (
        <div
          className="ml-context"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onContextMenu={(e) => e.preventDefault()}
        >
          <Menu
            open
            onClose={() => setContextMenu(null)}
            ariaLabel="素材操作"
            className="ml-context-menu"
          >
            <MenuItem onClick={() => { setContextMenu(null); openDetail(contextMenu.row) }}>
              查看详情
            </MenuItem>
            <MenuItem
              disabled={!previewable(contextMenu.row)}
              title={previewable(contextMenu.row) ? undefined : '素材文件缺失或已删除，无法预览'}
              onClick={() => { setContextMenu(null); setPreviewRow(contextMenu.row) }}
            >
              预览
            </MenuItem>
            <MenuItem
              disabled={!exportableRow(contextMenu.row)}
              title={exportableRow(contextMenu.row) ? undefined : '素材文件缺失或已删除，无法导出'}
              onClick={() => { setContextMenu(null); void exportRow(contextMenu.row) }}
            >
              导出
            </MenuItem>
            <MenuItem
              disabled={!previewable(contextMenu.row)}
              title={previewable(contextMenu.row) ? undefined : '素材文件缺失，无法打开文件位置'}
              onClick={() => { setContextMenu(null); void locate(contextMenu.row) }}
            >
              打开文件位置
            </MenuItem>
            <MenuItem
              disabled={isMissing(contextMenu.row)}
              title={isMissing(contextMenu.row) ? '素材文件缺失，无法复制路径' : undefined}
              onClick={() => { setContextMenu(null); void copyPath(contextMenu.row) }}
            >
              复制文件路径
            </MenuItem>
            <MenuItem onClick={() => { setContextMenu(null); openRename(contextMenu.row) }}>
              重命名显示名称
            </MenuItem>
            <MenuItem onClick={() => { setContextMenu(null); openDetail(contextMenu.row) }}>
              查看引用关系
            </MenuItem>
            <MenuItem
              danger
              disabled={contextMenu.row.lifecycle === 'deleted'}
              title={contextMenu.row.lifecycle === 'deleted' ? '已在回收站，请到详情里恢复或物理删除' : undefined}
              onClick={() => { setContextMenu(null); void askTrash(contextMenu.row) }}
            >
              删除
            </MenuItem>
          </Menu>
        </div>
      )}

      {drawer && detailRow && (
        <Drawer
          title={<span className="ml-drawer-title">素材详情 <span className="ml-mono" style={{ color: 'var(--text-secondary)' }}>{detailRow.bizId}</span></span>}
          size="complex"
          width={drawerWidth}
          ariaLabel="素材详情"
          onClose={closeDrawer}
        >
          {/* U11-09：抽屉宽度可拖拽（持久化） */}
          <div
            className="ml-drawer-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整详情抽屉宽度"
            onMouseDown={startDrawerResize}
          />
          {detailLoading && !detail && <LoadingBlock message="正在读取素材详情…" />}
          {detailError && (
            <ErrorBlock
              title="素材详情加载失败"
              description={detailError}
              action={<button className="ml-link" onClick={reloadDetail}>重新加载</button>}
            />
          )}

          {detailRow && (
            <>
              <section className="ml-section">
                <div className="ml-section-head"><h3>预览</h3></div>
                <div className="ml-detail-preview">
                  {detailRow.mediaType === 'image' && detail?.exists
                    ? (
                      <button
                        className="ml-detail-thumb"
                        aria-label="打开大图预览"
                        onClick={() => setPreviewRow(detailRow)}
                      >
                        <Thumb row={detailRow} size={96} />
                      </button>
                    )
                    : (
                      <div className="ml-detail-icon">
                        <Icon name={detailRow.mediaType === 'other' ? 'docs' : detailRow.mediaType} size={44} />
                      </div>
                    )}
                  <div className="ml-detail-preview-side">
                    <button
                      className="ml-btn"
                      disabled={!detail?.exists}
                      onClick={() => setPreviewRow(detailRow)}
                    >
                      {detailRow.mediaType === 'video' ? '播放视频' : detailRow.mediaType === 'audio' ? '试听音频' : '预览'}
                    </button>
                    {!detail?.exists && (
                      <div className="ml-drawer-note">
                        文件缺失：无法预览。请先「重新定位」找回原文件。
                      </div>
                    )}
                    {detailRow.mediaType === 'other' && (
                      <div className="ml-drawer-note">其他文件只显示类型与基本信息，不提供在线预览。</div>
                    )}
                  </div>
                </div>
              </section>

              <section className="ml-section">
                <div className="ml-section-head"><h3>基本信息</h3></div>
                <div className="ml-field">
                  <span className="ml-field-label">显示名称</span>
                  <span className="ml-field-value">{detailRow.displayName || '—'}</span>
                  <span className="ml-field-label">原始文件名</span>
                  <span className="ml-field-value">{detailRow.fileName || '—'}</span>
                  <span className="ml-field-label">素材 ID</span>
                  <span className="ml-field-value mono">{detailRow.bizId}</span>
                  <span className="ml-field-label">文件类型</span>
                  <span className="ml-field-value">{TYPE_LABEL[detailRow.mediaType]}（{detailRow.mime || '未知'}）</span>
                  <span className="ml-field-label">文件格式</span>
                  <span className="ml-field-value">{formatOf(detailRow)}</span>
                  <span className="ml-field-label">文件大小</span>
                  <span className="ml-field-value">{sizeText(detailRow.size)}</span>
                  <span className="ml-field-label">尺寸</span>
                  <span className="ml-field-value">
                    {detailRow.width && detailRow.height
                      ? `${detailRow.width} × ${detailRow.height}`
                      : '未知'}
                  </span>
                  <span className="ml-field-label">时长</span>
                  <span className="ml-field-value">
                    {detailRow.mediaType === 'video' || detailRow.mediaType === 'audio'
                      ? durationText(detailRow.durationSec)
                      : '—'}
                  </span>
                  <span className="ml-field-label">所属项目</span>
                  <span className="ml-field-value">{detailRow.projectName}</span>
                  <span className="ml-field-label">添加时间</span>
                  <span className="ml-field-value">{timeText(detailRow.createdAt)}</span>
                  <span className="ml-field-label">生命周期</span>
                  <span className="ml-field-value">
                    {MEDIA_LIFECYCLE_LABEL[detailRow.lifecycle as MediaLifecycle] ?? detailRow.lifecycle}
                  </span>
                  <span className="ml-field-label">文件状态</span>
                  <span className="ml-field-value">
                    {detailRow.lifecycle === 'deleted' && detail && !detail.exists
                      ? '已删除，文件已清理'
                      : fileStatusText(detailRow.status)}
                  </span>
                  <span className="ml-field-label">文件路径</span>
                  <span className="ml-field-value mono">{detail?.absPath ?? detailRow.relPath}</span>
                </div>
                {detailRow.status === 'file_invalid' && (
                  <p className="ml-drawer-note">
                    文件无法读取：可能已损坏、权限不足、被其他程序占用，或格式不受支持。
                  </p>
                )}
              </section>

              <section className="ml-section">
                <div className="ml-section-head"><h3>来源信息</h3></div>
                <div className="ml-field">
                  <span className="ml-field-label">来源类型</span>
                  <span className="ml-field-value">{sourceText(detailRow.sourceKind)}</span>
                  <span className="ml-field-label">来源任务 ID</span>
                  <span className="ml-field-value mono">
                    {detail?.sourceJobBizId || '—'}
                    {detail?.sourceJobBizId && onOpenTask && (
                      <button
                        className="ml-link ml-inline-link"
                        onClick={() => onOpenTask(detailRow.projectPath, detail.sourceJobBizId)}
                      >
                        查看生成任务
                      </button>
                    )}
                  </span>
                  <span className="ml-field-label">来源业务模块</span>
                  <span className="ml-field-value">{detail?.sourceModule || '未知'}</span>
                  <span className="ml-field-label">导入时间</span>
                  <span className="ml-field-value">{timeText(detailRow.createdAt)}</span>
                  <span className="ml-field-label">导入方式</span>
                  <span className="ml-field-value">{detail?.importMethod || '未知'}</span>
                </div>
              </section>

              <section className="ml-section" ref={refsRef}>
                <div className="ml-section-head">
                  <h3>关联对象</h3>
                  <button className="ml-link" disabled={detailLoading} onClick={reloadDetail}>刷新引用</button>
                </div>
                {refs.length === 0 ? (
                  <p className="ml-drawer-note">当前素材尚未关联业务对象。</p>
                ) : (
                  <div className="ml-ref-list">
                    {refs.map((ref) => (
                      <div className="ml-ref" key={`${ref.kind}:${ref.bizId}`}>
                        <span className="ml-ref-kind">{REF_KIND_LABEL[ref.kind]}</span>
                        <span className="ml-ref-name" title={ref.name}>{ref.name}</span>
                        <span className="ml-ref-id">{ref.bizId}</span>
                        {(ref.kind === 'shot' || (ref.kind === 'asset' && ref.assetType && ref.assetType !== 'shot')) && (
                          <button className="ml-ref-jump" onClick={() => refJump(ref)}>打开</button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                <p className="ml-drawer-note">
                  引用关系由对应业务模块维护；素材库不在这里改采用或默认图。文件物理位置与业务引用是两回事。
                </p>
              </section>

              <section className="ml-section">
                <div className="ml-section-head"><h3>操作</h3></div>
                <div className="ml-actions">
                  <button
                    className="ml-btn"
                    disabled={busy || !detail?.exists}
                    onClick={() => void exportRow(detailRow)}
                  >
                    <Icon name="delivery" size={14} />导出素材
                  </button>
                  <button className="ml-btn" disabled={busy} onClick={() => void locate(detailRow)}>
                    <Icon name="folder" size={14} />打开文件位置
                  </button>
                  <button
                    className="ml-btn"
                    disabled={busy || !detail?.exists}
                    onClick={() => void copyPath(detailRow)}
                  >
                    <Icon name="copy" size={14} />复制文件路径
                  </button>
                  <button className="ml-btn" disabled={busy} onClick={() => openRename(detailRow)}>
                    <Icon name="pencil" size={14} />重命名显示名称
                  </button>
                  <button
                    className="ml-btn"
                    disabled={detailLoading}
                    onClick={() => refsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                  >
                    查看引用关系
                  </button>
                  {!detail?.exists && (
                    <button className="ml-btn" disabled={busy} onClick={() => void relink(detailRow)}>
                      重新定位
                    </button>
                  )}
                  {detailRow.lifecycle !== 'deleted' && (
                    <button className="ml-btn ml-btn-danger" disabled={busy} onClick={() => void askTrash(detailRow)}>
                      <Icon name="trash" size={14} />删除素材
                    </button>
                  )}
                </div>

                {!detail?.exists && (
                  <p className="ml-drawer-note">
                    素材文件不存在：导出与复制路径入口已禁用，可先「重新定位」找回文件。
                  </p>
                )}
                {detail?.exists && detailRow.lifecycle === 'deleted' && (
                  <p className="ml-drawer-note">
                    该素材已删除：默认不提供导出入口，请先「恢复」再导出。
                  </p>
                )}

                <div className="ml-section-head ml-section-sub"><h3>生命周期</h3></div>
                <div className="ml-actions">
                  {detailRow.lifecycle === 'active' ? (
                    <button className="ml-btn" disabled={busy} onClick={() => void doHide(detailRow)}>隐藏</button>
                  ) : (
                    <button className="ml-btn" disabled={busy} onClick={() => void doRestore(detailRow)}>恢复</button>
                  )}
                  <button className="ml-btn ml-btn-danger" disabled={busy} onClick={() => void askPurge(detailRow)}>
                    物理删除
                  </button>
                </div>
                <p className="ml-drawer-note">
                  删除 = 逻辑删除（进回收站，可恢复）；物理删除会真正移除磁盘文件，且只在无任何业务引用时允许。
                </p>
              </section>
            </>
          )}
        </Drawer>
      )}

      {previewRow && (
        <MediaPreviewDialog
          projectPath={previewRow.projectPath}
          relPath={previewRow.relPath}
          mediaType={previewRow.mediaType}
          displayName={previewRow.displayName}
          fileName={previewRow.fileName}
          width={previewRow.width}
          height={previewRow.height}
          durationSec={previewRow.durationSec}
          exists={previewRow.status !== 'file_missing' && previewRow.lifecycle !== 'deleted'}
          missingHint={previewRow.status === 'file_missing' ? '素材文件不存在，无法预览。' : undefined}
          busy={busy}
          onClose={() => setPreviewRow(null)}
          onOpenLocation={() => void locate(previewRow)}
          onExport={() => void exportRow(previewRow)}
        />
      )}

      {rename && (
        <Dialog
          title="重命名显示名称"
          size="confirm"
          ariaLabel="重命名显示名称"
          busy={busy}
          onClose={() => { if (!busy) setRename(null) }}
          footer={(
            <>
              <Button disabled={busy} onClick={() => setRename(null)}>取消</Button>
              <Button variant="primary" disabled={busy} onClick={() => void submitRename()}>确认</Button>
            </>
          )}
        >
          <div className="ml-rename">
            <p className="ml-rename-note">
              只修改软件里的显示名称，不改物理文件名、不改素材 ID、不影响已有引用。
            </p>
            <label className="ml-field-inline">
              <span>当前名称</span>
              <span className="ml-field-value">{rename.current || '—'}</span>
            </label>
            <label className="ml-field-inline">
              <span>新名称（不能为空，最多 100 个字符）</span>
              <TextInput
                autoFocus
                value={rename.value}
                onChange={(e) => setRename({ ...rename, value: e.target.value, error: '' })}
              />
            </label>
            {rename.error && <div className="ml-drawer-error">{rename.error}</div>}
          </div>
        </Dialog>
      )}

      {importState && (
        <Dialog
          title="导入素材"
          size="complex"
          ariaLabel="导入素材"
          maskClosable={!importState.busy}
          busy={importState.busy}
          onClose={() => { if (!importState.busy) setImportState(null) }}
          footer={importResult ? (
            <Button onClick={() => setImportState(null)}>完成</Button>
          ) : (
            <>
              <Button disabled={importState.busy} onClick={() => setImportState(null)}>取消</Button>
              <Button
                variant="primary"
                disabled={
                  importState.busy ||
                  importState.checking ||
                  !importState.targetPath ||
                  importSelectedCount === 0
                }
                onClick={() => void confirmImport()}
              >
                {importState.busy ? '导入中…' : `确认导入${importSelectedCount ? `（${importSelectedCount}）` : ''}`}
              </Button>
            </>
          )}
        >
          <div className="ml-import">
            <label className="ml-field-inline">
              <span>目标项目</span>
              <select
                className="ml-select project"
                value={importState.targetPath}
                aria-label="导入目标项目"
                disabled={importState.busy || Boolean(importResult)}
                onChange={(e) => {
                  const target = e.target.value
                  setImportState((s) => (s ? { ...s, targetPath: target, check: null, excluded: new Set(), error: null } : s))
                  if (target && importState.files.length > 0) void runImportCheck(target, importState.files)
                }}
              >
                <option value="">请选择目标项目</option>
                {projects.map((p) => (
                  <option key={p.path} value={p.path}>
                    {p.name}{p.health === 'normal' ? '' : '（不可访问）'}
                  </option>
                ))}
              </select>
            </label>

            {!importResult && (
              <div className="ml-import-pick">
                <button
                  className="ml-btn"
                  disabled={importState.busy || importState.checking}
                  onClick={() => void pickImportFiles()}
                >
                  <Icon name="plus" size={14} />选择文件…
                </button>
                <span className="ml-drawer-note">
                  支持 PNG / JPG / JPEG / WEBP、MP4 / MOV / WEBM、MP3 / WAV / M4A / AAC，以及 txt / md / json。
                  导入默认「候选 / 未关联」，不会自动采用。
                </span>
              </div>
            )}

            {importState.error && <div className="ml-drawer-error">{importState.error}</div>}
            {importState.checking && <LoadingBlock message="正在检查文件类型、大小与重复…" />}

            {importCheck && !importResult && (
              <>
                {importCheck.items.some((i) => i.duplicate) && (
                  <div className="ml-import-dupe-bar">
                    <span className="muted">
                      检测到 {importCheck.items.filter((i) => i.duplicate).length} 个重复文件，默认跳过导入。
                    </span>
                    <button
                      className="ml-link"
                      onClick={() => setImportState({
                        ...importState,
                        excluded: new Set<string>(
                          importCheck.items.filter((i) => i.duplicate).map((i) => i.file),
                        ),
                      })}
                    >
                      全部跳过重复
                    </button>
                    <button
                      className="ml-link"
                      onClick={() => {
                        const next = new Set(importState.excluded)
                        for (const item of importCheck.items) {
                          if (item.duplicate) next.delete(item.file)
                        }
                        setImportState({ ...importState, excluded: next })
                      }}
                    >
                      全部导入重复
                    </button>
                  </div>
                )}
                <div className="ml-import-list">
                {importCheck.items.map((item) => {
                  const excluded = importState.excluded.has(item.file)
                  const statusText = !item.exists
                    ? '无法读取'
                    : item.mediaType === 'unsupported'
                      ? '不支持'
                      : item.duplicate
                        ? '重复'
                        : '可导入'
                  return (
                    <div className={`ml-import-row${excluded ? ' excluded' : ''}`} key={item.file}>
                      <Checkbox
                        checked={!excluded && item.exists && item.mediaType !== 'unsupported'}
                        disabled={!item.exists || item.mediaType === 'unsupported'}
                        onChange={(checked) => {
                          const next = new Set(importState.excluded)
                          if (checked) next.delete(item.file)
                          else next.add(item.file)
                          setImportState({ ...importState, excluded: next })
                        }}
                        label=""
                      />
                      <span className="ml-import-name" title={item.file}>{item.name}</span>
                      <span className="ml-import-type">{item.mediaType === 'unsupported' ? '不支持' : TYPE_LABEL[item.mediaType]}</span>
                      <span className="ml-import-size">{sizeText(item.size)}</span>
                      <span className={`ml-badge ${statusText === '可导入' ? 'ml-c-good' : statusText === '重复' ? 'ml-c-warn' : 'ml-c-bad'}`}>
                        {statusText}
                      </span>
                      <span className="ml-import-reason">
                        {item.duplicate && item.duplicateOf ? (
                          <>
                            检测到相同文件。
                            <button
                              className="ml-link"
                              onClick={() => {
                                setImportState(null)
                                void openDetailById(importCheck.projectPath, item.duplicateOf as string)
                              }}
                            >
                              查看已有素材
                            </button>
                          </>
                        ) : item.reason ?? (item.duplicate ? '检测到相同文件。' : '')}
                      </span>
                    </div>
                  )
                })}
                </div>
              </>
            )}

            {importResult && (
              <div className="ml-import-result">
                <div className="ml-import-summary">
                  成功 {importResult.imported} · 跳过 {importResult.skipped} · 失败 {importResult.rejected.length}
                </div>
                <div className="ml-import-list">
                  {importResult.results.map((r) => (
                    <div className="ml-import-row" key={`${r.file}:${r.status}`}>
                      <span className={`ml-badge ${r.status === 'imported' ? 'ml-c-good' : r.status === 'skipped' ? 'ml-c-warn' : 'ml-c-bad'}`}>
                        {r.status === 'imported' ? '成功' : r.status === 'skipped' ? '跳过' : '失败'}
                      </span>
                      <span className="ml-import-name" title={r.file}>{r.file.split(/[\\/]/).pop() || r.file}</span>
                      <span className="ml-import-reason">
                        {r.reason ?? (r.bizId ? `素材 ID ${r.bizId}` : '')}
                      </span>
                    </div>
                  ))}
                </div>
                {importResult.rejected.length > 0 && (
                  <p className="ml-drawer-note">
                    失败文件：{importResult.rejected.map((r) => r.file).join('、')}。单个失败不影响其他文件。
                  </p>
                )}
              </div>
            )}
          </div>
        </Dialog>
      )}

      {confirm && (
        <Dialog
          title={
            confirm.kind === 'refs'
              ? '素材仍被引用'
              : confirm.kind === 'trash'
                ? '删除素材'
                : confirm.kind === 'batchTrash'
                  ? '批量删除素材'
                  : '物理删除文件'
          }
          size="confirm"
          ariaLabel="确认操作"
          busy={busy}
          onClose={() => { if (!busy) setConfirm(null) }}
          footer={confirm.kind === 'refs' ? (
            <Button onClick={() => setConfirm(null)}>取消</Button>
          ) : confirm.kind === 'trash' ? (
            <>
              <Button disabled={busy} onClick={() => setConfirm(null)}>取消</Button>
              <Button variant="danger" disabled={busy} onClick={() => void doTrash(confirm.row)}>
                确认删除
              </Button>
            </>
          ) : confirm.kind === 'batchTrash' ? (
            <>
              <Button disabled={busy} onClick={() => setConfirm(null)}>取消</Button>
              <Button
                variant="danger"
                disabled={busy || confirm.rows.length === 0}
                onClick={() => void doBatchTrash()}
              >
                确认删除 {confirm.rows.length} 个
              </Button>
            </>
          ) : (
            <>
              <Button disabled={busy} onClick={() => setConfirm(null)}>取消</Button>
              <Button
                variant="danger"
                disabled={busy || !confirm.checked}
                onClick={() => void doPurge(confirm.row)}
              >
                确认物理删除
              </Button>
            </>
          )}
        >
          {confirm.kind === 'refs' ? (
            <>
              <p>{confirm.message}</p>
              {confirm.refs.length > 0 && (
                <div className="ml-ref-list">
                  {confirm.refs.map((ref) => (
                    <div className="ml-ref" key={`${ref.kind}:${ref.bizId}`}>
                      <span className="ml-ref-kind">{REF_KIND_LABEL[ref.kind]}</span>
                      <span className="ml-ref-name" title={ref.name}>{ref.name}</span>
                      <span className="ml-ref-id">{ref.bizId}</span>
                    </div>
                  ))}
                </div>
              )}
              <p>请在对应业务模块解除引用后再操作。</p>
            </>
          ) : confirm.kind === 'trash' ? (
            <>
              <p>删除后，该素材将从默认素材列表中隐藏。文件是否立即从磁盘删除，以系统回收策略为准。</p>
              <p className="ml-field-value mono">{confirm.row.displayName || confirm.row.fileName}</p>
            </>
          ) : confirm.kind === 'batchTrash' ? (
            <>
              <p>
                已选 {confirm.rows.length + confirm.blocked.length} 个素材：可删除{' '}
                <b>{confirm.rows.length}</b> 个；引用检查未通过 / 已在回收站{' '}
                <b>{confirm.blocked.length}</b> 个（跳过）。
              </p>
              {confirm.blocked.length > 0 && (
                <div className="ml-batch-blocked">
                  <div className="ml-drawer-note">以下素材仍被业务对象引用，已自动跳过：</div>
                  <ul>
                    {confirm.blocked.slice(0, 10).map((row) => (
                      <li key={mediaRowKey(row)}>
                        <span className="ml-field-value">{row.displayName}</span>
                        <span className="ml-drawer-note">
                          {row.lifecycle !== 'active' ? '已在回收站' : `被 ${row.refCount} 个业务对象引用`}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {confirm.blocked.length > 10 && (
                    <div className="ml-drawer-note">…等 {confirm.blocked.length} 个</div>
                  )}
                </div>
              )}
              {confirm.rows.length === 0 && (
                <p className="ml-drawer-error">没有可删除的素材：全部被引用或已在回收站。</p>
              )}
              <p className="ml-drawer-note">
                批量删除只做逻辑删除（进回收站，可恢复），不会物理删除文件；物理删除请到素材详情逐条确认。
              </p>
            </>
          ) : (
            <>
              <p>物理删除会真正从磁盘移除文件，无法撤销。只有没有任何业务引用时才允许。</p>
              <p className="ml-field-value mono">{confirm.row.displayName || confirm.row.fileName}</p>
              <Checkbox
                checked={confirm.checked}
                onChange={(checked) => setConfirm({ ...confirm, checked })}
                label="我确认要从磁盘永久删除这个文件"
              />
            </>
          )}
        </Dialog>
      )}
    </>
  )
}
