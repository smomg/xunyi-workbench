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
import { useTranslation } from 'react-i18next'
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
import type { MediaFileStatus, MediaLifecycle } from '@shared/status'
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
import i18n from './i18n'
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

const TYPE_FILTERS: { value: 'all' | MediaLibraryType; labelKey: string }[] = [
  { value: 'all', labelKey: 'mediaLibrary.filters.typeAll' },
  { value: 'image', labelKey: 'mediaLibrary.types.image' },
  { value: 'video', labelKey: 'mediaLibrary.types.video' },
  { value: 'audio', labelKey: 'mediaLibrary.types.audio' },
  { value: 'other', labelKey: 'mediaLibrary.types.other' },
]

/** §8.5：候选 / 已采用 / 未关联是业务关系状态；文件缺失 / 文件异常是文件状态。 */
type StatusFilter = 'all' | MediaLibraryBizStatus | 'file_missing' | 'file_invalid'
const STATUS_FILTERS: { value: StatusFilter; labelKey: string }[] = [
  { value: 'all', labelKey: 'mediaLibrary.filters.statusAll' },
  { value: 'candidate', labelKey: 'mediaLibrary.bizStatus.candidate' },
  { value: 'adopted', labelKey: 'mediaLibrary.bizStatus.adopted' },
  { value: 'unlinked', labelKey: 'mediaLibrary.bizStatus.unlinked' },
  { value: 'file_missing', labelKey: 'mediaLibrary.fileStatus.file_missing' },
  { value: 'file_invalid', labelKey: 'mediaLibrary.filters.statusFileInvalid' },
]

const SOURCE_KIND_KEY: Record<MediaLibrarySourceKind, string> = {
  imported: 'mediaLibrary.sourceKind.imported',
  generated: 'mediaLibrary.sourceKind.generated',
  image_generated: 'mediaLibrary.sourceKind.image_generated',
  video_generated: 'mediaLibrary.sourceKind.video_generated',
  image_edit: 'mediaLibrary.sourceKind.image_edit',
  asset_image: 'mediaLibrary.sourceKind.asset_image',
  shot_image: 'mediaLibrary.sourceKind.shot_image',
  video_result: 'mediaLibrary.sourceKind.video_result',
  other: 'mediaLibrary.sourceKind.other',
  unknown: 'mediaLibrary.sourceKind.unknown',
}

type SourceFilter = 'all' | MediaLibrarySourceKind
/** UI-11 §8.7：来源筛选补全（派生自已登记数据；无法确定时显示「未知来源」） */
const SOURCE_FILTERS: { value: SourceFilter; labelKey: string }[] = [
  { value: 'all', labelKey: 'mediaLibrary.filters.sourceAll' },
  { value: 'imported', labelKey: SOURCE_KIND_KEY.imported },
  { value: 'image_generated', labelKey: SOURCE_KIND_KEY.image_generated },
  { value: 'video_generated', labelKey: SOURCE_KIND_KEY.video_generated },
  { value: 'generated', labelKey: 'mediaLibrary.filters.sourceUndivided' },
  { value: 'image_edit', labelKey: SOURCE_KIND_KEY.image_edit },
  { value: 'asset_image', labelKey: SOURCE_KIND_KEY.asset_image },
  { value: 'shot_image', labelKey: SOURCE_KIND_KEY.shot_image },
  { value: 'video_result', labelKey: SOURCE_KIND_KEY.video_result },
  { value: 'other', labelKey: SOURCE_KIND_KEY.other },
  { value: 'unknown', labelKey: SOURCE_KIND_KEY.unknown },
]

type TimeFilter = 'all' | '24h' | '7d' | '30d'
const TIME_FILTERS: { value: TimeFilter; labelKey: string; ms?: number }[] = [
  { value: 'all', labelKey: 'mediaLibrary.filters.timeAll' },
  { value: '24h', labelKey: 'mediaLibrary.filters.time24h', ms: 24 * 3600 * 1000 },
  { value: '7d', labelKey: 'mediaLibrary.filters.time7d', ms: 7 * 24 * 3600 * 1000 },
  { value: '30d', labelKey: 'mediaLibrary.filters.time30d', ms: 30 * 24 * 3600 * 1000 },
]

const SORT_OPTIONS: { value: MediaLibrarySort; labelKey: string }[] = [
  { value: 'added_desc', labelKey: 'mediaLibrary.filters.sortAddedDesc' },
  { value: 'added_asc', labelKey: 'mediaLibrary.filters.sortAddedAsc' },
  { value: 'name_asc', labelKey: 'mediaLibrary.filters.sortNameAsc' },
  { value: 'name_desc', labelKey: 'mediaLibrary.filters.sortNameDesc' },
  { value: 'size_desc', labelKey: 'mediaLibrary.filters.sortSizeDesc' },
  { value: 'size_asc', labelKey: 'mediaLibrary.filters.sortSizeAsc' },
]

const REF_KIND_KEY: Record<MediaLibraryRef['kind'], string> = {
  asset: 'mediaLibrary.refKinds.asset',
  shot: 'mediaLibrary.refKinds.shot',
  job: 'mediaLibrary.refKinds.job',
  delivery: 'mediaLibrary.refKinds.delivery',
}

const BIZ_STATUS_KEY: Record<MediaLibraryBizStatus, string> = {
  candidate: 'mediaLibrary.bizStatus.candidate',
  adopted: 'mediaLibrary.bizStatus.adopted',
  unlinked: 'mediaLibrary.bizStatus.unlinked',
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
    return new Intl.DateTimeFormat(i18n.language === 'en-US' ? 'en-US' : 'zh-CN', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(new Date(ts))
  } catch {
    return '—'
  }
}

function durationText(sec: number | null): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return i18n.t('mediaLibrary.values.unknown')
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
  if (status === 'file_invalid') return i18n.t('mediaLibrary.fileStatus.file_invalid')
  return i18n.t(`mediaLibrary.fileStatus.${status}`)
}

function sourceText(kind: MediaLibrarySourceKind | string): string {
  const key = SOURCE_KIND_KEY[kind as MediaLibrarySourceKind]
  if (key) return i18n.t(key)
  // §8.7：无法确定来源时显示「未知来源」，不自行推断
  return kind ? String(kind) : i18n.t('mediaLibrary.sourceKind.unknown')
}

function typeInitial(type: MediaLibraryType): string {
  return i18n.t(`mediaLibrary.typeInitials.${type}`)
}

function typeText(type: MediaLibraryType): string {
  return i18n.t(`mediaLibrary.types.${type}`)
}

function formatOf(row: MediaLibraryRow): string {
  const name = row.storageName || row.fileName
  const i = name.lastIndexOf('.')
  return i >= 0 ? name.slice(i + 1).toUpperCase() : i18n.t('mediaLibrary.values.unknown')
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
  const { t } = useTranslation()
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
  useUnsavedChanges('mediaLibrary', renameDirty || importDirty, t('mediaLibrary.unsaved'))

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
      setBanner({ text: i18n.t('mediaLibrary.banners.openMediaFailed', { error: errText(e) }), tone: 'bad' })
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
      message: message || t('mediaLibrary.referenced.defaultMessage'),
    })
  }

  async function askTrash(row: MediaLibraryRow): Promise<void> {
    if (row.refCount > 0) {
      showReferenced(await fetchRefs(row), t('mediaLibrary.referenced.trashMessage', { count: row.refCount }))
      return
    }
    setConfirm({ kind: 'trash', row })
  }

  async function askPurge(row: MediaLibraryRow): Promise<void> {
    if (row.refCount > 0) {
      showReferenced(await fetchRefs(row), t('mediaLibrary.referenced.purgeMessage', { count: row.refCount }))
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
        setBanner({ text: r.message ?? t('mediaLibrary.notifications.hideFailed'), tone: 'bad' })
        return
      }
      setBanner({ text: t('mediaLibrary.notifications.hidden'), tone: 'good' })
      await afterMutation(row)
    } catch (e) {
      setBanner({ text: t('mediaLibrary.notifications.hideFailedWithError', { error: errText(e) }), tone: 'bad' })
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
        setBanner({ text: r.message ?? t('mediaLibrary.notifications.restoreFailed'), tone: 'bad' })
        return
      }
      setBanner({ text: t('mediaLibrary.notifications.restored'), tone: 'good' })
      await afterMutation(row)
    } catch (e) {
      setBanner({ text: t('mediaLibrary.notifications.restoreFailedWithError', { error: errText(e) }), tone: 'bad' })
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
          showReferenced(await fetchRefs(row), r.message ?? t('mediaLibrary.notifications.referenced'))
        } else {
          setBanner({ text: r.message ?? t('mediaLibrary.notifications.trashFailed'), tone: 'bad' })
        }
        return
      }
      setConfirm(null)
      setBanner({ text: t('mediaLibrary.notifications.trashed'), tone: 'good' })
      await afterMutation(row)
    } catch (e) {
      setBanner({ text: t('mediaLibrary.notifications.trashFailedWithError', { error: errText(e) }), tone: 'bad' })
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
          showReferenced(await fetchRefs(row), r.message ?? t('mediaLibrary.notifications.purgeReferenced'))
        } else {
          setBanner({ text: r.message ?? t('mediaLibrary.notifications.purgeFailed'), tone: 'bad' })
        }
        return
      }
      setConfirm(null)
      setBanner({ text: t('mediaLibrary.notifications.purged'), tone: 'good' })
      await afterMutation(row)
    } catch (e) {
      setBanner({ text: t('mediaLibrary.notifications.purgeFailedWithError', { error: errText(e) }), tone: 'bad' })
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
        setBanner({ text: t('mediaLibrary.notifications.locationOpened'), tone: 'good' })
      } else if (!r.exists) {
        // §16.2 固定文案
        setBanner({ text: t('mediaLibrary.notifications.locationMissing'), tone: 'bad' })
      } else {
        setBanner({ text: r.error ?? t('mediaLibrary.notifications.locationFailed'), tone: 'warn' })
      }
    } catch (e) {
      setBanner({ text: t('mediaLibrary.notifications.locateFailed', { error: errText(e) }), tone: 'bad' })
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
      setBanner({ text: t('mediaLibrary.notifications.readPathFailed', { error: errText(e) }), tone: 'bad' })
      return
    }
    if (!exists || !absPath) {
      // §16.3：不能复制一个不存在的虚拟路径并让用户误以为成功
      setBanner({ text: t('mediaLibrary.notifications.copyPathMissing'), tone: 'bad' })
      return
    }
    const ok = await copyText(absPath)
    setBanner(
      ok
        ? { text: t('mediaLibrary.notifications.pathCopied'), tone: 'good' }
        : { text: t('mediaLibrary.notifications.clipboardDenied'), tone: 'bad' },
    )
  }

  async function exportRow(row: MediaLibraryRow): Promise<void> {
    if (isMissing(row)) {
      setBanner({ text: t('mediaLibrary.notifications.exportMissing'), tone: 'warn' })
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
        notifySticky(t('mediaLibrary.notifications.exportNotifyFailed', { error: r.error }), 'bad', { mergeKey: 'export-failure' })
        return
      }
      if (r.exported.length > 0) {
        setBanner({ text: t('mediaLibrary.notifications.exported', { path: r.exported[0].targetPath }), tone: 'good' })
      }
      if (r.failed.length > 0) {
        setBanner({ text: t('mediaLibrary.notifications.exportFailed', { error: r.failed[0].reason }), tone: 'bad' })
        notifySticky(t('mediaLibrary.notifications.exportNotifyFailed', { error: r.failed[0].reason }), 'bad', { mergeKey: 'export-failure' })
      }
    } catch (e) {
      setBanner({ text: t('mediaLibrary.notifications.exportFailed', { error: errText(e) }), tone: 'bad' })
      notifySticky(t('mediaLibrary.notifications.exportNotifyFailed', { error: errText(e) }), 'bad', { mergeKey: 'export-failure' })
    } finally {
      setBusy(false)
    }
  }

  // ---------- 批量导出 / 批量删除（U11-01） ----------

  /** 批量导出：跨项目一次选目录；缺失 / 已删除的素材明确跳过并计数 */
  async function exportSelected(): Promise<void> {
    const picked = selectedRows
    if (picked.length === 0) {
      setBanner({ text: t('mediaLibrary.notifications.exportNoneSelected'), tone: 'warn' })
      return
    }
    const exportable = picked.filter((r) => r.lifecycle === 'active' && r.status === 'ok')
    const skipped = picked.length - exportable.length
    if (exportable.length === 0) {
      setBanner({ text: t('mediaLibrary.notifications.exportNothingExportable'), tone: 'bad' })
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
        parts.push(t('mediaLibrary.notifications.batchExportedPart', { count: r.exported.length, path: r.exported[0].targetPath }))
      }
      if (skipped > 0) parts.push(t('mediaLibrary.notifications.batchSkippedPart', { count: skipped }))
      if (r.failed.length > 0) parts.push(t('mediaLibrary.notifications.batchFailedPart', { count: r.failed.length, reason: r.failed[0].reason }))
      if (r.error) parts.push(r.error)
      const tone: Banner['tone'] = r.failed.length > 0 || (r.error && r.exported.length === 0)
        ? 'bad'
        : skipped > 0 ? 'warn' : 'good'
      setBanner({ text: parts.join(t('mediaLibrary.pathSeparator')), tone })
      if (r.failed.length > 0) {
        notifySticky(t('mediaLibrary.notifications.batchExportNotify', { count: r.failed.length }), 'bad', { mergeKey: 'export-failure' })
      }
      if (r.exported.length > 0) clearSelection()
    } catch (e) {
      setBanner({ text: t('mediaLibrary.notifications.batchExportFailed', { error: errText(e) }), tone: 'bad' })
      notifySticky(t('mediaLibrary.notifications.batchExportNotifyFailed', { error: errText(e) }), 'bad', { mergeKey: 'export-failure' })
    } finally {
      setBusy(false)
    }
  }

  /** 批量删除前先按引用计数分组：有引用的进「阻止」列表，不混进确认删除数量 */
  function askBatchTrash(): void {
    const picked = selectedRows
    if (picked.length === 0) {
      setBanner({ text: t('mediaLibrary.notifications.deleteNoneSelected'), tone: 'warn' })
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
      const parts = [t('mediaLibrary.notifications.batchTrashDeletedPart', { count: r.deleted.length })]
      if (r.refused.length > 0) {
        const first = r.refused[0]
        parts.push(t('mediaLibrary.notifications.batchTrashRefusedPart', {
          count: r.refused.length,
          name: first.displayName,
          reason: first.reason ?? t('mediaLibrary.notifications.batchTrashRefusedFallback'),
        }))
      }
      if (confirm.blocked.length > 0) {
        parts.push(t('mediaLibrary.notifications.batchTrashBlockedPart', { count: confirm.blocked.length }))
      }
      setBanner({
        text: parts.join(t('mediaLibrary.pathSeparator')),
        tone: r.refused.length > 0 || confirm.blocked.length > 0 ? 'warn' : 'good',
      })
      await afterMutation(rows[0])
    } catch (e) {
      setBanner({ text: t('mediaLibrary.notifications.batchTrashFailed', { error: errText(e) }), tone: 'bad' })
    } finally {
      setBusy(false)
    }
  }

  async function relink(row: MediaLibraryRow): Promise<void> {
    setBusy(true)
    try {
      const picked = await window.api.cmd('mediaLibrary.pickFiles', {
        title: t('mediaLibrary.dialogTitles.relinkFiles'),
        multi: false,
      })
      if (picked.unsupported) {
        setBanner({ text: t('mediaLibrary.notifications.relinkUnsupported'), tone: 'warn' })
        return
      }
      if (picked.canceled || picked.files.length === 0) return
      const r = await window.api.cmd('mediaLibrary.relink', {
        projectPath: row.projectPath,
        fileBizId: row.bizId,
        newPath: picked.files[0],
      })
      if (!r.ok) {
        setBanner({ text: r.message ?? t('mediaLibrary.notifications.relinkFailed'), tone: 'bad' })
        return
      }
      setBanner({ text: t('mediaLibrary.notifications.relinked'), tone: 'good' })
      await afterMutation(row)
    } catch (e) {
      setBanner({ text: t('mediaLibrary.notifications.relinkFailedWithError', { error: errText(e) }), tone: 'bad' })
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
      setRename({ ...rename, error: t('mediaLibrary.notifications.renameEmpty') })
      return
    }
    if ([...name].length > 100) {
      setRename({ ...rename, error: t('mediaLibrary.notifications.renameTooLong') })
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
        setRename({ ...rename, error: r.message ?? t('mediaLibrary.notifications.renameFailed') })
        return
      }
      setRename(null)
      setBanner({ text: t('mediaLibrary.notifications.renamed'), tone: 'good' })
      reload()
      if (drawer && drawer.row.bizId === rename.row.bizId) {
        setDrawer({ row: { ...drawer.row, displayName: name } })
        reloadDetail()
      }
    } catch (e) {
      setRename({ ...rename, error: t('mediaLibrary.notifications.renameFailedWithError', { error: errText(e) }) })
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
      setImportState((s) => (s ? { ...s, checking: false, error: t('mediaLibrary.notifications.importCheckFailed', { error: errText(e) }) } : s))
    }
  }

  async function pickImportFiles(): Promise<void> {
    if (!importState) return
    if (!importState.targetPath) {
      setImportState({ ...importState, error: t('mediaLibrary.notifications.importNoProject') })
      return
    }
    try {
      const picked = await window.api.cmd('mediaLibrary.pickFiles', {
        title: t('mediaLibrary.dialogTitles.importFiles'),
        multi: true,
      })
      if (picked.unsupported) {
        setImportState({
          ...importState,
          error: t('mediaLibrary.notifications.importPickerUnsupported'),
        })
        return
      }
      if (picked.canceled || picked.files.length === 0) return
      setImportState({ ...importState, files: picked.files, error: null })
      await runImportCheck(importState.targetPath, picked.files)
    } catch (e) {
      setImportState({ ...importState, error: t('mediaLibrary.notifications.importPickFailed', { error: errText(e) }) })
    }
  }

  async function confirmImport(): Promise<void> {
    if (!importState || !importState.targetPath) return
    const files = importState.files.filter((f) => !importState.excluded.has(f))
    if (files.length === 0) {
      setImportState({ ...importState, error: t('mediaLibrary.notifications.importNothing') })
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
        text: t('mediaLibrary.notifications.importedSummary', {
          imported: r.imported,
          skipped: r.skipped,
          failed: r.rejected.length,
        }),
        tone: r.rejected.length > 0 ? 'warn' : 'good',
      })
    } catch (e) {
      setImportState((s) => (s ? { ...s, busy: false, error: t('mediaLibrary.notifications.importFailed', { error: errText(e) }) } : s))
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
          title={t('mediaLibrary.empty.loadErrorTitle')}
          description={t('mediaLibrary.empty.loadErrorDesc', { error })}
          action={<button className="ml-btn" onClick={reload}>{t('mediaLibrary.common.reload')}</button>}
        />
      )
    }
    if (loading && !list) {
      return <LoadingBlock message={t('mediaLibrary.empty.loading')} block />
    }
    if (projectUnavailable) {
      return (
        <ErrorBlock
          title={t('mediaLibrary.empty.projectUnavailableTitle')}
          description={t('mediaLibrary.empty.projectUnavailableDesc')}
        />
      )
    }
    if (allProjectsUnavailable) {
      return (
        <ErrorBlock
          title={t('mediaLibrary.empty.projectUnavailableTitle')}
          description={t('mediaLibrary.empty.allUnavailableDesc')}
        />
      )
    }
    if (lifecycleView === 'deleted' && !hasFilters) {
      return (
        <EmptyState
          title={t('mediaLibrary.empty.trashEmptyTitle')}
          description={t('mediaLibrary.empty.trashEmptyDesc')}
        />
      )
    }
    if (hasFilters) {
      return (
        <EmptyState
          title={t('mediaLibrary.empty.noMatchTitle')}
          action={<button className="ml-btn" onClick={clearFilters}>{t('mediaLibrary.common.clearFilters')}</button>}
        />
      )
    }
    return (
      <EmptyState
        title={t('mediaLibrary.empty.noMediaTitle')}
        description={t('mediaLibrary.empty.noMediaDesc')}
        action={<button className="ml-btn" onClick={openImport}>{t('mediaLibrary.empty.importAction')}</button>}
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
          ? <span className="ml-badge ml-c-neutral">{t('mediaLibrary.lifecycle.deleted')}</span>
          : <span className={`ml-badge ${tone}`}>{t(BIZ_STATUS_KEY[row.bizStatus])}</span>}
        {row.status !== 'ok' && (
          <span className="ml-badge ml-c-bad">
            {row.status === 'file_missing'
              ? t('mediaLibrary.fileStatus.file_missing')
              : t('mediaLibrary.fileStatus.file_invalid')}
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
                <span>{typeText(row.mediaType)}</span>
                <span>{sizeText(row.size)}</span>
              </div>
              <div className="ml-card-project" title={row.projectPath}>{row.projectName}</div>
              <div className="ml-card-foot">
                {statusBadges(row)}
                <span className="ml-card-source">{sourceText(row.sourceKind)}</span>
              </div>
              <div className="ml-card-ops">
                <button className="ml-link" onClick={(e) => { e.stopPropagation(); openDetail(row) }}>{t('mediaLibrary.common.details')}</button>
                <button className="ml-link" onClick={(e) => { e.stopPropagation(); setPreviewRow(row) }}>{t('mediaLibrary.common.preview')}</button>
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
              <th><button className="ml-th-sort" onClick={() => toggleSortBy('name')}>{t('mediaLibrary.table.media')}</button></th>
              <th>{t('mediaLibrary.table.type')}</th>
              <th>{t('mediaLibrary.table.project')}</th>
              <th className="ml-col-source">{t('mediaLibrary.table.source')}</th>
              <th>{t('mediaLibrary.table.status')}</th>
              <th><button className="ml-th-sort" onClick={() => toggleSortBy('size')}>{t('mediaLibrary.table.size')}</button></th>
              <th className="ml-col-time"><button className="ml-th-sort" onClick={() => toggleSortBy('added')}>{t('mediaLibrary.table.addedAt')}</button></th>
              <th>{t('mediaLibrary.table.actions')}</th>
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
                  <td>{typeText(row.mediaType)}</td>
                  <td>
                    <span className="ml-ellipsis" title={row.projectPath}>{row.projectName}</span>
                  </td>
                  <td className="ml-col-source">{sourceText(row.sourceKind)}</td>
                  <td>{statusBadges(row)}</td>
                  <td>{sizeText(row.size)}</td>
                  <td className="ml-col-time">{timeText(row.createdAt)}</td>
                  <td>
                    <span className="ml-ops" onClick={(e) => e.stopPropagation()}>
                      <button className="ml-link" disabled={busy} onClick={() => openDetail(row)}>{t('mediaLibrary.common.details')}</button>
                      <button className="ml-link" disabled={busy} onClick={() => setPreviewRow(row)}>{t('mediaLibrary.common.preview')}</button>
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
        <span>{t('mediaLibrary.pager.total', { total })}</span>
        <span>{t('mediaLibrary.pager.page', { page, pageCount })}</span>
        <button className="ml-btn" disabled={offset === 0 || loading} onClick={() => setOffset((v) => Math.max(0, v - PAGE_SIZE))}>{t('mediaLibrary.pager.prev')}</button>
        <button className="ml-btn" disabled={offset + PAGE_SIZE >= total || loading} onClick={() => setOffset((v) => v + PAGE_SIZE)}>{t('mediaLibrary.pager.next')}</button>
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
        title={t('mediaLibrary.title')}
        subtitle={t('mediaLibrary.subtitle')}
        actions={(
          <>
            <button className="ml-btn ml-btn-primary" disabled={busy} onClick={openImport}>
              <Icon name="plus" size={15} />{t('mediaLibrary.empty.importAction')}
            </button>
            <button className="ml-btn" disabled={loading} onClick={reload}>
              <Icon name="refresh" size={15} />{loading ? t('mediaLibrary.common.refreshing') : t('mediaLibrary.common.refresh')}
            </button>
          </>
        )}
      />

      <div className="workspace-scroll ml-scroll">
        {banner && (
          <div className={`ml-banner ${banner.tone}`} role="status">
            <span>{banner.text}</span>
            <button className="ml-link" onClick={() => setBanner(null)}>{t('mediaLibrary.common.close')}</button>
          </div>
        )}

        {error && rows.length > 0 && (
          <div className="ml-banner bad" role="alert">
            <span>{t('mediaLibrary.banners.loadFailed', { error })}</span>
            <button className="ml-link" onClick={reload}>{t('mediaLibrary.common.retry')}</button>
          </div>
        )}

        {unavailableProjects.length > 0 && !filters.projectPath && (
          <div className="ml-banner warn" role="status">
            {t('mediaLibrary.banners.unavailableProjects', {
              count: unavailableProjects.length,
              names: unavailableProjects.map((p) => p.name).slice(0, 4).join(t('mediaLibrary.listSeparator')),
              more: unavailableProjects.length > 4 ? t('mediaLibrary.banners.unavailableProjectsMore') : '',
            })}
          </div>
        )}

        <div className="ml-layout">
          <aside
            className="ml-side"
            aria-label={t('mediaLibrary.side.aria')}
            style={{ width: sideWidth, flexBasis: sideWidth }}
          >
            <div className="ml-side-title">{t('mediaLibrary.side.title')}</div>
            <button
              className={`ml-side-item${category === 'all' ? ' active' : ''}`}
              onClick={() => selectCategory('all')}
            >
              <span>{t('mediaLibrary.side.all')}</span><span className="ml-side-count">{stats?.total ?? 0}</span>
            </button>
            {(['image', 'video', 'audio', 'other'] as const).map((type) => (
              <button
                key={type}
                className={`ml-side-item${category === type ? ' active' : ''}`}
                onClick={() => selectCategory(type)}
              >
                <span>{typeText(type)}</span>
                <span className="ml-side-count">{stats ? stats[type] : 0}</span>
              </button>
            ))}
            <div className="ml-side-sep" />
            <button
              className={`ml-side-item${category === 'deleted' ? ' active' : ''}`}
              onClick={() => selectCategory('deleted')}
            >
              <span>{t('mediaLibrary.side.deleted')}</span><span className="ml-side-count">{stats?.deleted ?? 0}</span>
            </button>
          </aside>

          {/* U11-09：分类栏宽度可拖拽（持久化） */}
          <div
            className="ml-side-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label={t('mediaLibrary.side.resizeAria')}
            onMouseDown={startSideResize}
          />

          <div className="ml-main">
            <div className="ml-filters">
              <label className="ml-field-inline">
                <span>{t('mediaLibrary.filters.project')}</span>
                <select
                  className="ml-select project"
                  value={filters.projectPath}
                  aria-label={t('mediaLibrary.filters.projectAria')}
                  onChange={(e) => patchFilters({ projectPath: e.target.value })}
                >
                  <option value="">{t('mediaLibrary.filters.projectAll')}</option>
                  {/* U11-05：从项目内进入素材库时，可直接筛选「当前项目」 */}
                  {currentProjectRoot.trim() && (
                    <option value={currentProjectRoot}>
                      {t('mediaLibrary.filters.currentProject', {
                        name: projects.find((p) => p.path === currentProjectRoot)?.name ?? t('mediaLibrary.filters.openedProject'),
                      })}
                    </option>
                  )}
                  {projects.map((p) => (
                    <option key={p.path} value={p.path}>
                      {p.name}{p.health === 'normal' ? '' : t('mediaLibrary.filters.unavailableSuffix')}
                    </option>
                  ))}
                </select>
              </label>

              <label className="ml-search" title={t('mediaLibrary.filters.searchTitle')}>
                <Icon name="search" size={15} />
                <TextInput
                  value={search}
                  placeholder={t('mediaLibrary.filters.searchPlaceholder')}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>

              <label className="ml-field-inline">
                <span>{t('mediaLibrary.filters.type')}</span>
                <select
                  className="ml-select"
                  value={filters.type}
                  aria-label={t('mediaLibrary.filters.typeAria')}
                  onChange={(e) => patchFilters({ type: e.target.value as Filters['type'] })}
                >
                  {TYPE_FILTERS.map((tf) => <option key={tf.value} value={tf.value}>{t(tf.labelKey)}</option>)}
                </select>
              </label>

              <label className="ml-field-inline">
                <span>{t('mediaLibrary.filters.status')}</span>
                <select
                  className="ml-select"
                  value={filters.status}
                  aria-label={t('mediaLibrary.filters.statusAria')}
                  onChange={(e) => patchFilters({ status: e.target.value as StatusFilter })}
                >
                  {STATUS_FILTERS.map((sf) => <option key={sf.value} value={sf.value}>{t(sf.labelKey)}</option>)}
                </select>
              </label>
            </div>

            <div className="ml-toolbar2">
              <label className="ml-field-inline">
                <span>{t('mediaLibrary.filters.source')}</span>
                <select
                  className="ml-select"
                  value={filters.source}
                  aria-label={t('mediaLibrary.filters.sourceAria')}
                  onChange={(e) => patchFilters({ source: e.target.value as SourceFilter })}
                >
                  {SOURCE_FILTERS.map((sf) => <option key={sf.value} value={sf.value}>{t(sf.labelKey)}</option>)}
                </select>
              </label>

              <label className="ml-field-inline">
                <span>{t('mediaLibrary.filters.time')}</span>
                <select
                  className="ml-select"
                  value={filters.time}
                  aria-label={t('mediaLibrary.filters.timeAria')}
                  onChange={(e) => patchFilters({ time: e.target.value as TimeFilter })}
                >
                  {TIME_FILTERS.map((tf) => <option key={tf.value} value={tf.value}>{t(tf.labelKey)}</option>)}
                </select>
              </label>

              <label className="ml-field-inline">
                <span>{t('mediaLibrary.filters.sort')}</span>
                <select
                  className="ml-select"
                  value={sort}
                  aria-label={t('mediaLibrary.filters.sortAria')}
                  onChange={(e) => { setSort(e.target.value as MediaLibrarySort); setOffset(0) }}
                >
                  {SORT_OPTIONS.map((so) => <option key={so.value} value={so.value}>{t(so.labelKey)}</option>)}
                </select>
              </label>

              <div className="ml-view-toggle" role="group" aria-label={t('mediaLibrary.filters.viewMode')}>
                <button
                  className={`ml-btn${view === 'grid' ? ' active' : ''}`}
                  aria-pressed={view === 'grid'}
                  onClick={() => setView('grid')}
                >
                  <Icon name="grid" size={15} />{t('mediaLibrary.filters.grid')}
                </button>
                <button
                  className={`ml-btn${view === 'list' ? ' active' : ''}`}
                  aria-pressed={view === 'list'}
                  onClick={() => setView('list')}
                >
                  <Icon name="list" size={15} />{t('mediaLibrary.filters.list')}
                </button>
              </div>

              {hasFilters && (
                <button className="ml-link ml-clear" onClick={clearFilters}>{t('mediaLibrary.common.clearFilters')}</button>
              )}
            </div>

            {/* U11-01 / §10.4：批量操作前始终显示已选数量；只提供导出与删除 */}
            <div className="ml-batchbar" role="group" aria-label={t('mediaLibrary.batch.aria')}>
              <Checkbox
                checked={allPageSelected}
                indeterminate={somePageSelected}
                onChange={selectAllOnPage}
                label={t('mediaLibrary.batch.selectAll')}
              />
              <span className={`ml-batch-count${selectedCount(selected) > 0 ? ' on' : ''}`}>
                {t('mediaLibrary.batch.selected', { count: selectedCount(selected) })}
              </span>
              <button
                className="ml-btn"
                disabled={busy || selectedCount(selected) === 0}
                onClick={() => void exportSelected()}
              >
                <Icon name="delivery" size={14} />{t('mediaLibrary.batch.export')}
              </button>
              <button
                className="ml-btn ml-btn-danger"
                disabled={busy || selectedCount(selected) === 0 || lifecycleView === 'deleted'}
                title={lifecycleView === 'deleted'
                  ? t('mediaLibrary.batch.deleteTitleDeleted')
                  : t('mediaLibrary.batch.deleteTitle')}
                onClick={askBatchTrash}
              >
                <Icon name="trash" size={14} />{t('mediaLibrary.batch.delete')}
              </button>
              {selectedCount(selected) > 0 && (
                <button className="ml-link" onClick={clearSelection}>{t('mediaLibrary.common.clearSelection')}</button>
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
            ariaLabel={t('mediaLibrary.contextMenu.aria')}
            className="ml-context-menu"
          >
            <MenuItem onClick={() => { setContextMenu(null); openDetail(contextMenu.row) }}>
              {t('mediaLibrary.contextMenu.viewDetails')}
            </MenuItem>
            <MenuItem
              disabled={!previewable(contextMenu.row)}
              title={previewable(contextMenu.row) ? undefined : t('mediaLibrary.contextMenu.previewDisabled')}
              onClick={() => { setContextMenu(null); setPreviewRow(contextMenu.row) }}
            >
              {t('mediaLibrary.contextMenu.preview')}
            </MenuItem>
            <MenuItem
              disabled={!exportableRow(contextMenu.row)}
              title={exportableRow(contextMenu.row) ? undefined : t('mediaLibrary.contextMenu.exportDisabled')}
              onClick={() => { setContextMenu(null); void exportRow(contextMenu.row) }}
            >
              {t('mediaLibrary.contextMenu.export')}
            </MenuItem>
            <MenuItem
              disabled={!previewable(contextMenu.row)}
              title={previewable(contextMenu.row) ? undefined : t('mediaLibrary.contextMenu.openLocationDisabled')}
              onClick={() => { setContextMenu(null); void locate(contextMenu.row) }}
            >
              {t('mediaLibrary.contextMenu.openLocation')}
            </MenuItem>
            <MenuItem
              disabled={isMissing(contextMenu.row)}
              title={isMissing(contextMenu.row) ? t('mediaLibrary.contextMenu.copyPathDisabled') : undefined}
              onClick={() => { setContextMenu(null); void copyPath(contextMenu.row) }}
            >
              {t('mediaLibrary.contextMenu.copyPath')}
            </MenuItem>
            <MenuItem onClick={() => { setContextMenu(null); openRename(contextMenu.row) }}>
              {t('mediaLibrary.contextMenu.rename')}
            </MenuItem>
            <MenuItem onClick={() => { setContextMenu(null); openDetail(contextMenu.row) }}>
              {t('mediaLibrary.contextMenu.viewReferences')}
            </MenuItem>
            <MenuItem
              danger
              disabled={contextMenu.row.lifecycle === 'deleted'}
              title={contextMenu.row.lifecycle === 'deleted' ? t('mediaLibrary.contextMenu.deleteDisabled') : undefined}
              onClick={() => { setContextMenu(null); void askTrash(contextMenu.row) }}
            >
              {t('mediaLibrary.contextMenu.delete')}
            </MenuItem>
          </Menu>
        </div>
      )}

      {drawer && detailRow && (
        <Drawer
          title={<span className="ml-drawer-title">{t('mediaLibrary.drawer.title')} <span className="ml-mono" style={{ color: 'var(--text-secondary)' }}>{detailRow.bizId}</span></span>}
          size="complex"
          width={drawerWidth}
          ariaLabel={t('mediaLibrary.drawer.aria')}
          onClose={closeDrawer}
        >
          {/* U11-09：抽屉宽度可拖拽（持久化） */}
          <div
            className="ml-drawer-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label={t('mediaLibrary.drawer.resizeAria')}
            onMouseDown={startDrawerResize}
          />
          {detailLoading && !detail && <LoadingBlock message={t('mediaLibrary.drawer.loading')} />}
          {detailError && (
            <ErrorBlock
              title={t('mediaLibrary.drawer.loadErrorTitle')}
              description={detailError}
              action={<button className="ml-link" onClick={reloadDetail}>{t('mediaLibrary.common.reload')}</button>}
            />
          )}

          {detailRow && (
            <>
              <section className="ml-section">
                <div className="ml-section-head"><h3>{t('mediaLibrary.drawer.sections.preview')}</h3></div>
                <div className="ml-detail-preview">
                  {detailRow.mediaType === 'image' && detail?.exists
                    ? (
                      <button
                        className="ml-detail-thumb"
                        aria-label={t('mediaLibrary.drawer.openLargePreview')}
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
                      {detailRow.mediaType === 'video'
                        ? t('mediaLibrary.drawer.playVideo')
                        : detailRow.mediaType === 'audio'
                          ? t('mediaLibrary.drawer.playAudio')
                          : t('mediaLibrary.common.preview')}
                    </button>
                    {!detail?.exists && (
                      <div className="ml-drawer-note">
                        {t('mediaLibrary.drawer.missingPreviewNote')}
                      </div>
                    )}
                    {detailRow.mediaType === 'other' && (
                      <div className="ml-drawer-note">{t('mediaLibrary.drawer.otherPreviewNote')}</div>
                    )}
                  </div>
                </div>
              </section>

              <section className="ml-section">
                <div className="ml-section-head"><h3>{t('mediaLibrary.drawer.sections.basic')}</h3></div>
                <div className="ml-field">
                  <span className="ml-field-label">{t('mediaLibrary.drawer.fields.displayName')}</span>
                  <span className="ml-field-value">{detailRow.displayName || '—'}</span>
                  <span className="ml-field-label">{t('mediaLibrary.drawer.fields.originalFileName')}</span>
                  <span className="ml-field-value">{detailRow.fileName || '—'}</span>
                  <span className="ml-field-label">{t('mediaLibrary.drawer.fields.mediaId')}</span>
                  <span className="ml-field-value mono">{detailRow.bizId}</span>
                  <span className="ml-field-label">{t('mediaLibrary.drawer.fields.mediaType')}</span>
                  <span className="ml-field-value">{t('mediaLibrary.drawer.mediaTypeWithMime', {
                    type: typeText(detailRow.mediaType),
                    mime: detailRow.mime || t('mediaLibrary.values.unknown'),
                  })}</span>
                  <span className="ml-field-label">{t('mediaLibrary.drawer.fields.format')}</span>
                  <span className="ml-field-value">{formatOf(detailRow)}</span>
                  <span className="ml-field-label">{t('mediaLibrary.drawer.fields.size')}</span>
                  <span className="ml-field-value">{sizeText(detailRow.size)}</span>
                  <span className="ml-field-label">{t('mediaLibrary.drawer.fields.dimensions')}</span>
                  <span className="ml-field-value">
                    {detailRow.width && detailRow.height
                      ? `${detailRow.width} × ${detailRow.height}`
                      : t('mediaLibrary.values.unknown')}
                  </span>
                  <span className="ml-field-label">{t('mediaLibrary.drawer.fields.duration')}</span>
                  <span className="ml-field-value">
                    {detailRow.mediaType === 'video' || detailRow.mediaType === 'audio'
                      ? durationText(detailRow.durationSec)
                      : '—'}
                  </span>
                  <span className="ml-field-label">{t('mediaLibrary.drawer.fields.project')}</span>
                  <span className="ml-field-value">{detailRow.projectName}</span>
                  <span className="ml-field-label">{t('mediaLibrary.drawer.fields.addedAt')}</span>
                  <span className="ml-field-value">{timeText(detailRow.createdAt)}</span>
                  <span className="ml-field-label">{t('mediaLibrary.drawer.fields.lifecycle')}</span>
                  <span className="ml-field-value">
                    {i18n.exists(`mediaLibrary.lifecycle.${detailRow.lifecycle as MediaLifecycle}`)
                      ? t(`mediaLibrary.lifecycle.${detailRow.lifecycle as MediaLifecycle}`)
                      : detailRow.lifecycle}
                  </span>
                  <span className="ml-field-label">{t('mediaLibrary.drawer.fields.fileStatus')}</span>
                  <span className="ml-field-value">
                    {detailRow.lifecycle === 'deleted' && detail && !detail.exists
                      ? t('mediaLibrary.drawer.cleanedDeleted')
                      : fileStatusText(detailRow.status)}
                  </span>
                  <span className="ml-field-label">{t('mediaLibrary.drawer.fields.filePath')}</span>
                  <span className="ml-field-value mono">{detail?.absPath ?? detailRow.relPath}</span>
                </div>
                {detailRow.status === 'file_invalid' && (
                  <p className="ml-drawer-note">
                    {t('mediaLibrary.drawer.unreadableNote')}
                  </p>
                )}
              </section>

              <section className="ml-section">
                <div className="ml-section-head"><h3>{t('mediaLibrary.drawer.sections.source')}</h3></div>
                <div className="ml-field">
                  <span className="ml-field-label">{t('mediaLibrary.drawer.fields.sourceType')}</span>
                  <span className="ml-field-value">{sourceText(detailRow.sourceKind)}</span>
                  <span className="ml-field-label">{t('mediaLibrary.drawer.fields.sourceTaskId')}</span>
                  <span className="ml-field-value mono">
                    {detail?.sourceJobBizId || '—'}
                    {detail?.sourceJobBizId && onOpenTask && (
                      <button
                        className="ml-link ml-inline-link"
                        onClick={() => onOpenTask(detailRow.projectPath, detail.sourceJobBizId)}
                      >
                        {t('mediaLibrary.drawer.viewTask')}
                      </button>
                    )}
                  </span>
                  <span className="ml-field-label">{t('mediaLibrary.drawer.fields.sourceModule')}</span>
                  <span className="ml-field-value">{detail?.sourceModule || t('mediaLibrary.values.unknown')}</span>
                  <span className="ml-field-label">{t('mediaLibrary.drawer.fields.importedAt')}</span>
                  <span className="ml-field-value">{timeText(detailRow.createdAt)}</span>
                  <span className="ml-field-label">{t('mediaLibrary.drawer.fields.importMethod')}</span>
                  <span className="ml-field-value">{detail?.importMethod || t('mediaLibrary.values.unknown')}</span>
                </div>
              </section>

              <section className="ml-section" ref={refsRef}>
                <div className="ml-section-head">
                  <h3>{t('mediaLibrary.drawer.sections.references')}</h3>
                  <button className="ml-link" disabled={detailLoading} onClick={reloadDetail}>{t('mediaLibrary.drawer.refreshRefs')}</button>
                </div>
                {refs.length === 0 ? (
                  <p className="ml-drawer-note">{t('mediaLibrary.drawer.refsEmpty')}</p>
                ) : (
                  <div className="ml-ref-list">
                    {refs.map((ref) => (
                      <div className="ml-ref" key={`${ref.kind}:${ref.bizId}`}>
                        <span className="ml-ref-kind">{t(REF_KIND_KEY[ref.kind])}</span>
                        <span className="ml-ref-name" title={ref.name}>{ref.name}</span>
                        <span className="ml-ref-id">{ref.bizId}</span>
                        {(ref.kind === 'shot' || (ref.kind === 'asset' && ref.assetType && ref.assetType !== 'shot')) && (
                          <button className="ml-ref-jump" onClick={() => refJump(ref)}>{t('mediaLibrary.drawer.openRef')}</button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                <p className="ml-drawer-note">
                  {t('mediaLibrary.drawer.refsNote')}
                </p>
              </section>

              <section className="ml-section">
                <div className="ml-section-head"><h3>{t('mediaLibrary.drawer.sections.actions')}</h3></div>
                <div className="ml-actions">
                  <button
                    className="ml-btn"
                    disabled={busy || !detail?.exists}
                    onClick={() => void exportRow(detailRow)}
                  >
                    <Icon name="delivery" size={14} />{t('mediaLibrary.drawer.exportMedia')}
                  </button>
                  <button className="ml-btn" disabled={busy} onClick={() => void locate(detailRow)}>
                    <Icon name="folder" size={14} />{t('mediaLibrary.common.openLocation')}
                  </button>
                  <button
                    className="ml-btn"
                    disabled={busy || !detail?.exists}
                    onClick={() => void copyPath(detailRow)}
                  >
                    <Icon name="copy" size={14} />{t('mediaLibrary.drawer.copyPath')}
                  </button>
                  <button className="ml-btn" disabled={busy} onClick={() => openRename(detailRow)}>
                    <Icon name="pencil" size={14} />{t('mediaLibrary.drawer.rename')}
                  </button>
                  <button
                    className="ml-btn"
                    disabled={detailLoading}
                    onClick={() => refsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                  >
                    {t('mediaLibrary.drawer.viewRefs')}
                  </button>
                  {!detail?.exists && (
                    <button className="ml-btn" disabled={busy} onClick={() => void relink(detailRow)}>
                      {t('mediaLibrary.drawer.relink')}
                    </button>
                  )}
                  {detailRow.lifecycle !== 'deleted' && (
                    <button className="ml-btn ml-btn-danger" disabled={busy} onClick={() => void askTrash(detailRow)}>
                      <Icon name="trash" size={14} />{t('mediaLibrary.drawer.deleteMedia')}
                    </button>
                  )}
                </div>

                {!detail?.exists && (
                  <p className="ml-drawer-note">
                    {t('mediaLibrary.drawer.missingActionsNote')}
                  </p>
                )}
                {detail?.exists && detailRow.lifecycle === 'deleted' && (
                  <p className="ml-drawer-note">
                    {t('mediaLibrary.drawer.deletedActionsNote')}
                  </p>
                )}

                <div className="ml-section-head ml-section-sub"><h3>{t('mediaLibrary.drawer.sections.lifecycle')}</h3></div>
                <div className="ml-actions">
                  {detailRow.lifecycle === 'active' ? (
                    <button className="ml-btn" disabled={busy} onClick={() => void doHide(detailRow)}>{t('mediaLibrary.drawer.hide')}</button>
                  ) : (
                    <button className="ml-btn" disabled={busy} onClick={() => void doRestore(detailRow)}>{t('mediaLibrary.drawer.restore')}</button>
                  )}
                  <button className="ml-btn ml-btn-danger" disabled={busy} onClick={() => void askPurge(detailRow)}>
                    {t('mediaLibrary.drawer.purge')}
                  </button>
                </div>
                <p className="ml-drawer-note">
                  {t('mediaLibrary.drawer.lifecycleNote')}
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
          missingHint={previewRow.status === 'file_missing' ? t('mediaLibrary.preview.missing') : undefined}
          busy={busy}
          onClose={() => setPreviewRow(null)}
          onOpenLocation={() => void locate(previewRow)}
          onExport={() => void exportRow(previewRow)}
        />
      )}

      {rename && (
        <Dialog
          title={t('mediaLibrary.renameDialog.title')}
          size="confirm"
          ariaLabel={t('mediaLibrary.renameDialog.aria')}
          busy={busy}
          onClose={() => { if (!busy) setRename(null) }}
          footer={(
            <>
              <Button disabled={busy} onClick={() => setRename(null)}>{t('mediaLibrary.common.cancel')}</Button>
              <Button variant="primary" disabled={busy} onClick={() => void submitRename()}>{t('mediaLibrary.common.confirm')}</Button>
            </>
          )}
        >
          <div className="ml-rename">
            <p className="ml-rename-note">
              {t('mediaLibrary.renameDialog.note')}
            </p>
            <label className="ml-field-inline">
              <span>{t('mediaLibrary.renameDialog.currentName')}</span>
              <span className="ml-field-value">{rename.current || '—'}</span>
            </label>
            <label className="ml-field-inline">
              <span>{t('mediaLibrary.renameDialog.newName')}</span>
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
          title={t('mediaLibrary.importDialog.title')}
          size="complex"
          ariaLabel={t('mediaLibrary.importDialog.aria')}
          maskClosable={!importState.busy}
          busy={importState.busy}
          onClose={() => { if (!importState.busy) setImportState(null) }}
          footer={importResult ? (
            <Button onClick={() => setImportState(null)}>{t('mediaLibrary.common.done')}</Button>
          ) : (
            <>
              <Button disabled={importState.busy} onClick={() => setImportState(null)}>{t('mediaLibrary.common.cancel')}</Button>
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
                {importState.busy
                  ? t('mediaLibrary.importDialog.importing')
                  : importSelectedCount
                    ? t('mediaLibrary.importDialog.confirmImportCount', { count: importSelectedCount })
                    : t('mediaLibrary.importDialog.confirmImport')}
              </Button>
            </>
          )}
        >
          <div className="ml-import">
            <label className="ml-field-inline">
              <span>{t('mediaLibrary.importDialog.targetProject')}</span>
              <select
                className="ml-select project"
                value={importState.targetPath}
                aria-label={t('mediaLibrary.importDialog.targetAria')}
                disabled={importState.busy || Boolean(importResult)}
                onChange={(e) => {
                  const target = e.target.value
                  setImportState((s) => (s ? { ...s, targetPath: target, check: null, excluded: new Set(), error: null } : s))
                  if (target && importState.files.length > 0) void runImportCheck(target, importState.files)
                }}
              >
                <option value="">{t('mediaLibrary.importDialog.targetPlaceholder')}</option>
                {projects.map((p) => (
                  <option key={p.path} value={p.path}>
                    {p.name}{p.health === 'normal' ? '' : t('mediaLibrary.filters.unavailableSuffix')}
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
                  <Icon name="plus" size={14} />{t('mediaLibrary.importDialog.pickFiles')}
                </button>
                <span className="ml-drawer-note">
                  {t('mediaLibrary.importDialog.formatsNote')}
                </span>
              </div>
            )}

            {importState.error && <div className="ml-drawer-error">{importState.error}</div>}
            {importState.checking && <LoadingBlock message={t('mediaLibrary.importDialog.checking')} />}

            {importCheck && !importResult && (
              <>
                {importCheck.items.some((i) => i.duplicate) && (
                  <div className="ml-import-dupe-bar">
                    <span className="muted">
                      {t('mediaLibrary.importDialog.duplicatesFound', {
                        count: importCheck.items.filter((i) => i.duplicate).length,
                      })}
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
                      {t('mediaLibrary.importDialog.skipAllDuplicates')}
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
                      {t('mediaLibrary.importDialog.importAllDuplicates')}
                    </button>
                  </div>
                )}
                <div className="ml-import-list">
                {importCheck.items.map((item) => {
                  const excluded = importState.excluded.has(item.file)
                  const statusKind = !item.exists
                    ? 'unreadable'
                    : item.mediaType === 'unsupported'
                      ? 'unsupported'
                      : item.duplicate
                        ? 'duplicate'
                        : 'importable'
                  const statusText = t(`mediaLibrary.importDialog.itemStatus.${statusKind}`)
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
                      <span className="ml-import-type">
                        {item.mediaType === 'unsupported'
                          ? t('mediaLibrary.importDialog.unsupportedType')
                          : typeText(item.mediaType)}
                      </span>
                      <span className="ml-import-size">{sizeText(item.size)}</span>
                      <span className={`ml-badge ${statusKind === 'importable' ? 'ml-c-good' : statusKind === 'duplicate' ? 'ml-c-warn' : 'ml-c-bad'}`}>
                        {statusText}
                      </span>
                      <span className="ml-import-reason">
                        {item.duplicate && item.duplicateOf ? (
                          <>
                            {t('mediaLibrary.importDialog.duplicateSameFile')}
                            <button
                              className="ml-link"
                              onClick={() => {
                                setImportState(null)
                                void openDetailById(importCheck.projectPath, item.duplicateOf as string)
                              }}
                            >
                              {t('mediaLibrary.importDialog.viewExisting')}
                            </button>
                          </>
                        ) : item.reason ?? (item.duplicate ? t('mediaLibrary.importDialog.duplicateSameFile') : '')}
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
                  {t('mediaLibrary.importDialog.summary', {
                    imported: importResult.imported,
                    skipped: importResult.skipped,
                    failed: importResult.rejected.length,
                  })}
                </div>
                <div className="ml-import-list">
                  {importResult.results.map((r) => (
                    <div className="ml-import-row" key={`${r.file}:${r.status}`}>
                      <span className={`ml-badge ${r.status === 'imported' ? 'ml-c-good' : r.status === 'skipped' ? 'ml-c-warn' : 'ml-c-bad'}`}>
                        {r.status === 'imported'
                          ? t('mediaLibrary.importDialog.resultStatus.imported')
                          : r.status === 'skipped'
                            ? t('mediaLibrary.importDialog.resultStatus.skipped')
                            : t('mediaLibrary.importDialog.resultStatus.failed')}
                      </span>
                      <span className="ml-import-name" title={r.file}>{r.file.split(/[\\/]/).pop() || r.file}</span>
                      <span className="ml-import-reason">
                        {r.reason ?? (r.bizId ? t('mediaLibrary.importDialog.mediaId', { id: r.bizId }) : '')}
                      </span>
                    </div>
                  ))}
                </div>
                {importResult.rejected.length > 0 && (
                  <p className="ml-drawer-note">
                    {t('mediaLibrary.importDialog.rejectedFiles', {
                      files: importResult.rejected.map((r) => r.file).join(t('mediaLibrary.listSeparator')),
                    })}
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
              ? t('mediaLibrary.confirm.refsTitle')
              : confirm.kind === 'trash'
                ? t('mediaLibrary.confirm.trashTitle')
                : confirm.kind === 'batchTrash'
                  ? t('mediaLibrary.confirm.batchTrashTitle')
                  : t('mediaLibrary.confirm.purgeTitle')
          }
          size="confirm"
          ariaLabel={t('mediaLibrary.confirm.aria')}
          busy={busy}
          onClose={() => { if (!busy) setConfirm(null) }}
          footer={confirm.kind === 'refs' ? (
            <Button onClick={() => setConfirm(null)}>{t('mediaLibrary.common.cancel')}</Button>
          ) : confirm.kind === 'trash' ? (
            <>
              <Button disabled={busy} onClick={() => setConfirm(null)}>{t('mediaLibrary.common.cancel')}</Button>
              <Button variant="danger" disabled={busy} onClick={() => void doTrash(confirm.row)}>
                {t('mediaLibrary.confirm.confirmTrash')}
              </Button>
            </>
          ) : confirm.kind === 'batchTrash' ? (
            <>
              <Button disabled={busy} onClick={() => setConfirm(null)}>{t('mediaLibrary.common.cancel')}</Button>
              <Button
                variant="danger"
                disabled={busy || confirm.rows.length === 0}
                onClick={() => void doBatchTrash()}
              >
                {t('mediaLibrary.confirm.confirmBatchTrash', { count: confirm.rows.length })}
              </Button>
            </>
          ) : (
            <>
              <Button disabled={busy} onClick={() => setConfirm(null)}>{t('mediaLibrary.common.cancel')}</Button>
              <Button
                variant="danger"
                disabled={busy || !confirm.checked}
                onClick={() => void doPurge(confirm.row)}
              >
                {t('mediaLibrary.confirm.confirmPurge')}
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
                      <span className="ml-ref-kind">{t(REF_KIND_KEY[ref.kind])}</span>
                      <span className="ml-ref-name" title={ref.name}>{ref.name}</span>
                      <span className="ml-ref-id">{ref.bizId}</span>
                    </div>
                  ))}
                </div>
              )}
              <p>{t('mediaLibrary.confirm.refsAction')}</p>
            </>
          ) : confirm.kind === 'trash' ? (
            <>
              <p>{t('mediaLibrary.confirm.trashBody')}</p>
              <p className="ml-field-value mono">{confirm.row.displayName || confirm.row.fileName}</p>
            </>
          ) : confirm.kind === 'batchTrash' ? (
            <>
              <p>
                {t('mediaLibrary.confirm.batchPrefix', { total: confirm.rows.length + confirm.blocked.length })}
                <b>{confirm.rows.length}</b>
                {t('mediaLibrary.confirm.batchMiddle')}
                <b>{confirm.blocked.length}</b>
                {t('mediaLibrary.confirm.batchSuffix')}
              </p>
              {confirm.blocked.length > 0 && (
                <div className="ml-batch-blocked">
                  <div className="ml-drawer-note">{t('mediaLibrary.confirm.blockedTitle')}</div>
                  <ul>
                    {confirm.blocked.slice(0, 10).map((row) => (
                      <li key={mediaRowKey(row)}>
                        <span className="ml-field-value">{row.displayName}</span>
                        <span className="ml-drawer-note">
                          {row.lifecycle !== 'active'
                            ? t('mediaLibrary.confirm.blockedInTrash')
                            : t('mediaLibrary.confirm.blockedReferenced', { count: row.refCount })}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {confirm.blocked.length > 10 && (
                    <div className="ml-drawer-note">{t('mediaLibrary.confirm.blockedMore', { count: confirm.blocked.length })}</div>
                  )}
                </div>
              )}
              {confirm.rows.length === 0 && (
                <p className="ml-drawer-error">{t('mediaLibrary.confirm.nothingToDelete')}</p>
              )}
              <p className="ml-drawer-note">
                {t('mediaLibrary.confirm.batchNote')}
              </p>
            </>
          ) : (
            <>
              <p>{t('mediaLibrary.confirm.purgeBody')}</p>
              <p className="ml-field-value mono">{confirm.row.displayName || confirm.row.fileName}</p>
              <Checkbox
                checked={confirm.checked}
                onChange={(checked) => setConfirm({ ...confirm, checked })}
                label={t('mediaLibrary.confirm.purgeCheckbox')}
              />
            </>
          )}
        </Dialog>
      )}
    </>
  )
}
