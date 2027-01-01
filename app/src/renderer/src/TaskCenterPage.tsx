/**
 * UI-10 任务中心（全局页面）。
 *
 * 结构：标题工具栏 56 / 五个统计卡 76 / 筛选区 / 任务表格（行 64、表头 42）/ 右侧详情抽屉 520。
 * 职责（R-012）：只做任务管理 —— 全局查看、统一筛选、详情、重试 / 取消 / 重新下载；
 * 不做生成参数编辑。所有数据来自 `taskCenter.*`（主进程聚合各项目库），界面不伪造任务。
 * 任务完成通知已统一由 App 级 TasksProvider 推送（UI-15 §15），本页不再重复通知。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  AssetType,
  JobKind,
  JobPoolStatus,
  JobStatus,
  TaskCenterDetail,
  TaskCenterListResult,
  TaskCenterQuery,
  TaskCenterResultRow,
  TaskCenterRow,
  TaskCenterSummary,
} from '@shared/ipc-contract'
  import { JOB_STATUS_LABEL } from '@shared/status'
import { localizedId } from './display-id-text'
import PageTitleBar from './PageTitleBar'
import { Icon } from './icons'
import { Drawer, EmptyState, ErrorBlock, LoadingBlock, Tooltip } from './ui'
import type { TaskFocus } from './state/tasks'
import i18n from './i18n'
import './task-center.css'

type TimeFilter = 'all' | 'today' | '7d' | '30d' | 'custom'
type StatusFilter = 'all' | JobStatus
type ActionKind = 'submit' | 'cancel' | 'retry' | 'requery' | 'redownload'

interface Filters {
  projectPath: string
  type: 'all' | JobKind
  status: StatusFilter
  time: TimeFilter
  /** U10-04：排序字段与方向（写入偏好） */
  sort: 'createdAt' | 'finishedAt' | 'status'
  sortOrder: 'asc' | 'desc'
}

/** A-15：概览「查看全部」带来的列表定位（只看待处理任务，不改持久化筛选） */
export interface TaskListFocus {
  pendingOnly: boolean
  token: number
}

interface DrawerState {
  row: TaskCenterRow
  detail: TaskCenterDetail | null
  loading: boolean
  error: string | null
}

interface PreviewState {
  row: TaskCenterRow
  result: TaskCenterResultRow
  kind: 'image' | 'video'
  url: string | null
  error: string | null
}

interface ConfirmState {
  kind: 'cancel' | 'retry'
  row: TaskCenterRow
}

const STATUS_FILTERS: { value: StatusFilter; labelKey: string }[] = [
  { value: 'all', labelKey: 'taskCenter.filters.statusAll' },
  ...(['pending', 'submitting', 'queued', 'generating', 'succeeded', 'failed', 'unknown', 'cancelled'] as JobStatus[])
    .map((s) => ({ value: s as StatusFilter, labelKey: `taskCenter.status.${s}` })),
]

const TIME_FILTERS: { value: TimeFilter; labelKey: string }[] = [
  { value: 'all', labelKey: 'taskCenter.filters.timeAll' },
  { value: 'today', labelKey: 'taskCenter.filters.today' },
  { value: '7d', labelKey: 'taskCenter.filters.last7d' },
  { value: '30d', labelKey: 'taskCenter.filters.last30d' },
  { value: 'custom', labelKey: 'taskCenter.filters.custom' },
]

const STATUS_CLASS: Record<JobStatus, string> = {
  pending: 'tc-c-neutral',
  submitting: 'tc-c-info',
  queued: 'tc-c-neutral',
  generating: 'tc-c-info',
  succeeded: 'tc-c-good',
  failed: 'tc-c-bad',
  unknown: 'tc-c-warn',
  cancelled: 'tc-c-neutral',
}

const ACTIVE_STATUS: readonly JobStatus[] = ['submitting', 'queued', 'generating']
const COMPLETED_STATUS: readonly JobStatus[] = ['succeeded', 'cancelled']
const FILTER_KEY = 'wb.tasks.filters'
/** U10-02：每页条数（主进程仍允许更大的 limit；这里用「加载更多」保证旧任务可访问） */
const PAGE_SIZE = 200

/**
 * 问题 3：页面停留时自动刷新任务列表与当前详情（4s，在 3–5s 区间内）。
 * 后端轮询器每 5s 推进任务状态；这里只静默读取，内容没变不重绘。
 */
const TASK_AUTO_REFRESH_MS = 4000

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function saveJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* 隐私模式 / 配额满：偏好存不下不影响任务 */
  }
}

function readFilters(): Filters {
  const f = loadJson<Partial<Filters>>(FILTER_KEY, {})
  const type = f.type === 'image' || f.type === 'video' ? f.type : 'all'
  const status = f.status && (f.status === 'all' || (f.status as string) in JOB_STATUS_LABEL)
    ? (f.status as StatusFilter)
    : 'all'
  const time = TIME_FILTERS.some((t) => t.value === f.time) ? (f.time as TimeFilter) : 'all'
  const sort = f.sort === 'finishedAt' || f.sort === 'status' ? f.sort : 'createdAt'
  const sortOrder = f.sortOrder === 'asc' ? 'asc' : 'desc'
  return {
    projectPath: typeof f.projectPath === 'string' ? f.projectPath : '',
    type,
    status,
    time,
    sort,
    sortOrder,
  }
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** YYYY-MM-DD HH:mm（本地时间，UI-10 §7.8） */
function formatTime(ts: number | null): string {
  if (ts === null || !Number.isFinite(ts)) return '—'
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 悬停看精确时间 */
function formatExact(ts: number | null): string {
  if (ts === null || !Number.isFinite(ts)) return '—'
  const d = new Date(ts)
  return `${formatTime(ts)}:${pad(d.getSeconds())}`
}

/** 字节数（真实值；未知显示 —，不估算） */
function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n) || n < 0) return '—'
  if (n < 1024) return `${Math.floor(n)} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function startOfToday(): number {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

function startOfDaysAgo(days: number): number {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - days)
  return d.getTime()
}

function dateInputToStart(value: string): number | undefined {
  if (!value) return undefined
  const t = new Date(`${value}T00:00:00`).getTime()
  return Number.isFinite(t) ? t : undefined
}

function dateInputToEnd(value: string): number | undefined {
  if (!value) return undefined
  const t = new Date(`${value}T23:59:59.999`).getTime()
  return Number.isFinite(t) ? t : undefined
}

function kindText(kind: JobKind): string {
  return i18n.t(`taskCenter.kinds.${kind}`)
}

function rowKey(row: TaskCenterRow): string {
  return `${row.projectPath}::${row.jobBizId}`
}

function sameRow(a: TaskCenterRow, b: TaskCenterRow): boolean {
  return rowKey(a) === rowKey(b)
}

function isActive(row: TaskCenterRow): boolean {
  return ACTIVE_STATUS.includes(row.status)
}

function isCompleted(row: TaskCenterRow): boolean {
  return COMPLETED_STATUS.includes(row.status)
}

/**
 * A-15「待处理」口径与概览一致（R-037）：5 个流程态（pending/submitting/queued/generating/unknown）
 * + 任务成功但结果下载失败（R-004 文件状态独立于任务状态）。
 */
function isPendingRow(row: TaskCenterRow): boolean {
  return row.status === 'pending' ||
    ACTIVE_STATUS.includes(row.status) ||
    row.status === 'unknown' ||
    row.fileStatus === 'download_failed'
}

function statusText(status: JobStatus): string {
  return i18n.t(`taskCenter.status.${status}`)
}

function fileStatusText(status: string): string {
  return i18n.t(`taskCenter.fileStatus.${status}`)
}

function phaseText(phase: string): string {
  return i18n.exists(`taskCenter.phases.${phase}`) ? i18n.t(`taskCenter.phases.${phase}`) : phase
}

function errorTypeText(raw: string | null | undefined): string {
  if (!raw) return '—'
  return i18n.exists(`taskCenter.errorTypes.${raw}`) ? i18n.t(`taskCenter.errorTypes.${raw}`) : raw
}

const FILE_SUMMARY_LABEL_KEYS: Record<string, string> = {
  已下载: 'taskCenter.fileStatus.downloaded',
  下载中: 'taskCenter.fileStatus.downloading',
  未下载: 'taskCenter.fileStatus.not_downloaded',
  下载失败: 'taskCenter.fileStatus.download_failed',
  文件缺失: 'taskCenter.fileStatus.file_missing',
  文件异常: 'taskCenter.fileStatus.file_invalid',
}

/** 主进程返回的文件状态摘要（如「已下载 2 · 下载失败 1」）按当前语言重排。 */
function fileSummaryText(summary: string): string {
  return summary.split(' · ').map((part) => {
    const match = part.match(/^(已下载|下载中|未下载|下载失败|文件缺失|文件异常)(?: (\d+))?$/)
    if (!match) return part
    const label = i18n.t(FILE_SUMMARY_LABEL_KEYS[match[1]])
    return match[2] ? `${label} ${match[2]}` : label
  }).join(' · ')
}

function isPromptParam(name: string): boolean {
  return /提示词|prompt/i.test(name)
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    try {
      document.execCommand('copy')
    } finally {
      document.body.removeChild(area)
    }
  }
}

export default function TaskCenterPage({
  focus = null,
  onFocusConsumed,
  listFocus = null,
  onListFocusConsumed,
  onOpenShot,
  onOpenAsset,
  onOpenVideoGen,
}: {
  /** 全局任务通知点击后请求定位的任务 */
  focus?: TaskFocus | null
  onFocusConsumed?: () => void
  /** A-15：概览「查看全部」请求的列表定位（待处理筛选） */
  listFocus?: TaskListFocus | null
  onListFocusConsumed?: () => void
  onOpenShot: (projectPath: string, shotBizId: string) => void
  onOpenAsset: (projectPath: string, assetType: AssetType, assetBizId: string) => void
  /** U10-01：视频任务 → UI-09（Shell 按任务快照构造上下文并定位任务） */
  onOpenVideoGen?: (projectPath: string, jobBizId: string) => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const [filters, setFilters] = useState<Filters>(readFilters)
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo] = useState('')
  const [search, setSearch] = useState('')
  const [keyword, setKeyword] = useState('')
  const [runningOnly, setRunningOnly] = useState(false)
  /** A-15：只看待处理任务（由概览深链打开；清除筛选可退出） */
  const [pendingOnly, setPendingOnly] = useState(false)

  const [list, setList] = useState<TaskCenterListResult | null>(null)
  const [summary, setSummary] = useState<TaskCenterSummary | null>(null)
  /** 双并发池实时占用（主进程实测；没有数据不显示数字） */
  const [pools, setPools] = useState<JobPoolStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [moreBusy, setMoreBusy] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [banner, setBanner] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  /** 应用级队列暂停（暂停后续提交 / 恢复队列） */
  const [queuePaused, setQueuePaused] = useState(false)
  const [queueBusy, setQueueBusy] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const [drawer, setDrawer] = useState<DrawerState | null>(null)
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  const [preview, setPreview] = useState<PreviewState | null>(null)

  // 问题 3：详情抽屉打开时也要自动刷新（用 ref 读最新一行，定时器不被 setDrawer 重置）
  const drawerRef = useRef<DrawerState | null>(null)
  useEffect(() => { drawerRef.current = drawer }, [drawer])
  const drawerRowKey = drawer ? rowKey(drawer.row) : ''

  useEffect(() => {
    if (!drawerRowKey) return
    let alive = true
    const refreshDetail = async (): Promise<void> => {
      const cur = drawerRef.current
      if (!cur) return
      try {
        const detail = await window.api.query('taskCenter.detail', {
          projectPath: cur.row.projectPath,
          jobBizId: cur.row.jobBizId,
        })
        if (!alive) return
        // 内容没变就不换 state：详情抽屉不因为轮询整块重绘
        setDrawer((d) => {
          if (!d || !sameRow(d.row, cur.row)) return d
          if (d.detail && JSON.stringify(d.detail) === JSON.stringify(detail)) return d
          return { ...d, detail, loading: false, error: null }
        })
      } catch {
        /* 详情刷新失败保持上一次成功内容；手动「重新加载」仍可用 */
      }
    }
    const timer = window.setInterval(() => { void refreshDetail() }, TASK_AUTO_REFRESH_MS)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [drawerRowKey])

  // 批量重试：二次确认 → 结果（retried / skipped 原因）
  const [batchConfirm, setBatchConfirm] = useState<TaskCenterRow[] | null>(null)
  const [batchResult, setBatchResult] = useState<{
    retried: { jobBizId: string; newJobBizId: string }[]
    skipped: { jobBizId: string; reason: string }[]
  } | null>(null)
  const [batchBusy, setBatchBusy] = useState(false)

  const focusToken = useRef(0)
  const listFocusToken = useRef(0)
  /** U10-05：「查看结果」打开详情后滚动到结果区 */
  const resultsAnchorRef = useRef<HTMLDivElement | null>(null)
  const [scrollResults, setScrollResults] = useState(0)

  // U10-05：「查看结果」打开详情后滚动到结果区（不改变详情内容，只是定位）
  useEffect(() => {
    if (!scrollResults || !drawer?.detail) return
    const t = window.setTimeout(() => {
      resultsAnchorRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    }, 30)
    return () => window.clearTimeout(t)
  }, [scrollResults, drawer?.detail])

  const timeRange = useMemo(() => {
    if (filters.time === 'today') return { timeFrom: startOfToday(), timeTo: undefined }
    if (filters.time === '7d') return { timeFrom: startOfDaysAgo(6), timeTo: undefined }
    if (filters.time === '30d') return { timeFrom: startOfDaysAgo(29), timeTo: undefined }
    if (filters.time === 'custom') {
      return { timeFrom: dateInputToStart(customFrom), timeTo: dateInputToEnd(customTo) }
    }
    return { timeFrom: undefined, timeTo: undefined }
  }, [filters.time, customFrom, customTo])

  const query = useMemo<TaskCenterQuery>(() => ({
    ...(filters.projectPath ? { projectPath: filters.projectPath } : {}),
    ...(filters.type !== 'all' ? { type: filters.type } : {}),
    ...(filters.status !== 'all' ? { status: filters.status as JobStatus } : {}),
    ...(timeRange.timeFrom !== undefined ? { timeFrom: timeRange.timeFrom } : {}),
    ...(timeRange.timeTo !== undefined ? { timeTo: timeRange.timeTo } : {}),
    ...(keyword ? { keyword } : {}),
    sort: filters.sort,
    sortOrder: filters.sortOrder,
    limit: PAGE_SIZE,
  }), [filters.projectPath, filters.type, filters.status, filters.time, filters.sort, filters.sortOrder, timeRange, keyword])

  // 搜索 250ms 防抖（UI-10 §6.1）
  useEffect(() => {
    const timer = setTimeout(() => setKeyword(search.trim()), 250)
    return () => clearTimeout(timer)
  }, [search])

  // 筛选条件持久化；搜索词不跨重启保存（UI-10 §19）
  useEffect(() => {
    saveJson(FILTER_KEY, filters)
  }, [filters])

  const load = useCallback(async (silent = false): Promise<void> => {
    if (!silent) setLoading(true)
    try {
      const [rowsResult, summaryResult] = await Promise.all([
        window.api.query('taskCenter.list', query),
        window.api.query('taskCenter.summary', query),
      ])
      // 问题 3：静默轮询时内容没变就不换 state，避免整表重绘闪烁
      setList((prev) => (prev && JSON.stringify(prev) === JSON.stringify(rowsResult) ? prev : rowsResult))
      setSummary((prev) => (prev && JSON.stringify(prev) === JSON.stringify(summaryResult) ? prev : summaryResult))
      setLoadError(null)
    } catch (e) {
      setLoadError(errText(e))
    } finally {
      setLoading(false)
    }
  }, [query])

  useEffect(() => {
    void load()
  }, [load])

  /**
   * 问题 3：页面停留时自动刷新（任务列表 + 当前详情）。
   *
   * · 4s 一轮静默拉取，不切页也能看到「运行中 → 成功 / 失败」；
   * · 任务状态由主进程轮询器推进，这里只读，不自己改状态；
   * · `wb:jobs-changed` 事件立刻补一拍（提交 / 重试 / 取消后即时）。
   */
  useEffect(() => {
    const timer = window.setInterval(() => { void load(true) }, TASK_AUTO_REFRESH_MS)
    const onChange = (): void => { void load(true) }
    window.addEventListener('wb:jobs-changed', onChange)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('wb:jobs-changed', onChange)
    }
  }, [load])

  /**
   * U10-02：加载更多（offset 分页）。主进程按筛选后的全量排序再切片，
   * 因此旧任务（>500 条之后）也能继续加载，不会因为页面固定 limit 而不可访问。
   */
  async function loadMore(): Promise<void> {
    if (!list || moreBusy) return
    if (list.rows.length >= list.total) return
    setMoreBusy(true)
    setLoadError(null)
    try {
      const res = await window.api.query('taskCenter.list', {
        ...query,
        offset: list.rows.length,
      })
      setList((prev) => {
        if (!prev) return res
        const seen = new Set(prev.rows.map(rowKey))
        const appended = res.rows.filter((row) => !seen.has(rowKey(row)))
        return { ...res, rows: [...prev.rows, ...appended] }
      })
    } catch (e) {
      setLoadError(errText(e))
    } finally {
      setMoreBusy(false)
    }
  }

  // 队列暂停状态（应用级开关，跨项目共享）
  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const s = await window.api.query('taskCenter.queueState', {})
        if (alive) setQueuePaused(s.paused)
      } catch {
        /* 读不到按未暂停展示 */
      }
    })()
    return () => { alive = false }
  }, [])

  // 双并发池实时占用（FR-5.3）：每 3 秒读一次主进程实测值
  useEffect(() => {
    let alive = true
    const read = async (): Promise<void> => {
      try {
        const next = await window.api.query('job.pools', {})
        if (alive) setPools((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
      } catch {
        /* 读不到就保持上一次的真实值 */
      }
    }
    void read()
    const timer = setInterval(() => { void read() }, 3000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])

  async function toggleQueue(): Promise<void> {    if (queueBusy) return
    setQueueBusy(true)
    setBanner(null)
    try {
      const s = queuePaused
        ? await window.api.cmd('taskCenter.resumeQueue', {})
        : await window.api.cmd('taskCenter.pauseQueue', {})
      setQueuePaused(s.paused)
      setBanner(s.paused ? t('taskCenter.queue.pauseSuccess') : t('taskCenter.queue.resumeSuccess'))
    } catch (e) {
      setBanner(t('taskCenter.queue.toggleFailed', { error: errText(e) }))
    } finally {
      setQueueBusy(false)
    }
  }

  // 全局任务通知 → 打开对应任务详情（同一 token 只消费一次）
  useEffect(() => {
    if (!focus || focus.token === focusToken.current) return
    focusToken.current = focus.token
    void openFocused(focus)
    onFocusConsumed?.()
  }, [focus, onFocusConsumed])

  // A-15：概览「查看全部」→ 只筛待处理任务（同一 token 只消费一次）
  useEffect(() => {
    if (!listFocus || listFocus.token === listFocusToken.current) return
    listFocusToken.current = listFocus.token
    setPendingOnly(listFocus.pendingOnly)
    setRunningOnly(false)
    setFilters((f) => ({ ...f, status: 'all' }))
    setSearch('')
    setKeyword('')
    onListFocusConsumed?.()
  }, [listFocus, onListFocusConsumed])

  // Esc 关闭最上层浮层
  useEffect(() => {
    if (!drawer && !preview && !confirm && !batchConfirm) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (preview) setPreview(null)
      else if (confirm) setConfirm(null)
      else if (batchConfirm) setBatchConfirm(null)
      else if (drawer) setDrawer(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawer, preview, confirm, batchConfirm])

  const projects = list?.projects ?? []
  const visibleRows = (list?.rows ?? []).filter((row) =>
    (!runningOnly || isActive(row)) &&
    (!pendingOnly || isPendingRow(row)),
  )
  const totalShown = runningOnly || pendingOnly ? visibleRows.length : list?.total ?? 0
  const hiddenCount = list?.hiddenCount ?? 0
  const unavailable = list?.unavailableProjects ?? []

  const hasFilters = filters.projectPath !== '' ||
    filters.type !== 'all' ||
    filters.status !== 'all' ||
    filters.time !== 'all' ||
    keyword !== '' ||
    runningOnly ||
    pendingOnly

  const completedSelected = visibleRows.filter((row) => selected.has(rowKey(row)) && isCompleted(row))
  const failedSelected = visibleRows.filter((row) => selected.has(rowKey(row)) && row.status === 'failed')
  const allVisibleSelected = visibleRows.length > 0 && visibleRows.every((row) => selected.has(rowKey(row)))

  async function openDetail(row: TaskCenterRow, focusResults = false): Promise<void> {
    setDrawer({ row, detail: null, loading: true, error: null })
    if (focusResults) setScrollResults((n) => n + 1)
    try {
      const detail = await window.api.query('taskCenter.detail', {
        projectPath: row.projectPath,
        jobBizId: row.jobBizId,
      })
      setDrawer((cur) => (cur && sameRow(cur.row, row) ? { ...cur, detail, loading: false } : cur))
    } catch (e) {
      setDrawer((cur) => (cur && sameRow(cur.row, row)
        ? { ...cur, loading: false, error: errText(e) }
        : cur))
    }
  }

  /** 全局通知点击后直接按项目 + 任务号打开详情，不受当前筛选影响 */
  async function openFocused(f: TaskFocus): Promise<void> {
    try {
      const detail = await window.api.query('taskCenter.detail', {
        projectPath: f.projectPath,
        jobBizId: f.jobBizId,
      })
      setDrawer({ row: detail.row, detail, loading: false, error: null })
    } catch (e) {
      setBanner(t('taskCenter.banners.locateFailed', { id: f.jobBizId, error: errText(e) }))
    }
  }

  async function refreshAll(): Promise<void> {
    setRefreshing(true)
    setBanner(null)
    try {
      const r = await window.api.cmd('taskCenter.refresh', filters.projectPath ? { projectPath: filters.projectPath } : {})
      if (r.failed > 0) {
        setBanner(t('taskCenter.banners.providerUnavailable'))
      }
      await load(true)
    } catch (e) {
      setBanner(t('taskCenter.banners.refreshFailed', { error: errText(e) }))
    } finally {
      setRefreshing(false)
    }
  }

  async function runAction(row: TaskCenterRow, action: ActionKind): Promise<void> {
    // U10-03：项目不可访问时只有缓存快照，任何改状态的操作都不允许
    if (row.projectUnavailable) {
      setBanner(t('taskCenter.banners.projectReadOnly'))
      return
    }
    if (action === 'cancel' || action === 'retry') {
      setConfirm({ kind: action, row })
      return
    }
    setBusyId(row.jobBizId)
    setBanner(null)
    try {
      if (action === 'submit') {
        const r = await window.api.cmd('taskCenter.submitOne', {
          projectPath: row.projectPath,
          jobBizId: row.jobBizId,
        })
        setBanner(t('taskCenter.banners.submitted', { id: r.jobBizId, status: statusText(r.status) }))
      } else if (action === 'requery') {
        await window.api.cmd('taskCenter.refresh', {
          projectPath: row.projectPath,
          jobBizIds: [row.jobBizId],
        })
      } else if (action === 'redownload') {
        const r = await window.api.cmd('taskCenter.redownload', {
          projectPath: row.projectPath,
          jobBizId: row.jobBizId,
        })
        setBanner(t('taskCenter.banners.redownloaded', { downloaded: r.downloaded, failed: r.failed }))
      }
      await load(true)
      if (drawer && sameRow(drawer.row, row)) await openDetail(row)
    } catch (e) {
      setBanner(errText(e))
    } finally {
      setBusyId(null)
    }
  }

  async function runConfirm(): Promise<void> {
    const pending = confirm
    if (!pending) return
    setConfirm(null)
    setBusyId(pending.row.jobBizId)
    setBanner(null)
    try {
      if (pending.kind === 'cancel') {
        await window.api.cmd('taskCenter.cancel', {
          projectPath: pending.row.projectPath,
          jobBizId: pending.row.jobBizId,
        })
        setBanner(t('taskCenter.banners.cancelled', { id: pending.row.jobBizId }))
      } else {
        const r = await window.api.cmd('taskCenter.retry', {
          projectPath: pending.row.projectPath,
          jobBizId: pending.row.jobBizId,
        })
        setBanner(t('taskCenter.banners.retryCreated', { id: r.jobBizId, source: r.sourceJobBizId }))
      }
      await load(true)
      if (drawer && sameRow(drawer.row, pending.row)) await openDetail(pending.row)
    } catch (e) {
      setBanner(errText(e))
    } finally {
      setBusyId(null)
    }
  }

  /**
   * 批量重试失败任务：一次一个命令，主进程逐条独立处理。
   * 只提交当前选中的 failed 条目；输入失效 / 状态变化的条目由主进程放进 skipped。
   */
  async function runBatchRetry(): Promise<void> {
    const rows = batchConfirm
    if (!rows || rows.length === 0) return
    setBatchConfirm(null)
    setBatchBusy(true)
    setBanner(null)
    setBatchResult(null)
    try {
      const paths = new Set(rows.map((row) => row.projectPath))
      const projectPath = paths.size === 1 ? [...paths][0] : undefined
      const r = await window.api.cmd('taskCenter.retryBatch', {
        ...(projectPath ? { projectPath } : {}),
        jobBizIds: rows.map((row) => row.jobBizId),
      })
      setBatchResult(r)
      setSelected(new Set())
      setBanner(t('taskCenter.banners.batchRetry', { retried: r.retried.length, skipped: r.skipped.length }))
      await load(true)
    } catch (e) {
      setBanner(t('taskCenter.banners.batchRetryFailed', { error: errText(e) }))
    } finally {
      setBatchBusy(false)
    }
  }

  async function cleanupCompleted(): Promise<void> {
    setBanner(null)
    try {
      if (hiddenCount > 0) {
        await window.api.cmd('taskCenter.hideCompleted', { hidden: false })
        setBanner(t('taskCenter.banners.completedRestored'))
      } else {
        const r = await window.api.cmd('taskCenter.hideCompleted', filters.projectPath
          ? { projectPath: filters.projectPath }
          : {})
        setBanner(t('taskCenter.banners.completedCleaned', { count: r.hidden }))
      }
      setSelected(new Set())
      await load(true)
    } catch (e) {
      setBanner(errText(e))
    }
  }

  async function hideSelectedCompleted(): Promise<void> {
    const groups = new Map<string, string[]>()
    for (const row of completedSelected) {
      const ids = groups.get(row.projectPath) ?? []
      ids.push(row.jobBizId)
      groups.set(row.projectPath, ids)
    }
    if (groups.size === 0) return
    setBanner(null)
    try {
      let hidden = 0
      for (const [projectPath, ids] of groups) {
        const r = await window.api.cmd('taskCenter.hideCompleted', { projectPath, jobBizIds: ids })
        hidden += r.hidden
      }
      setBanner(t('taskCenter.banners.selectedHidden', { count: hidden }))
      setSelected(new Set())
      await load(true)
    } catch (e) {
      setBanner(errText(e))
    }
  }

  function toggleSelect(row: TaskCenterRow): void {
    const key = rowKey(row)
    setSelected((cur) => {
      const next = new Set(cur)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function toggleAll(): void {
    setSelected((cur) => {
      const next = new Set(cur)
      if (allVisibleSelected) {
        for (const row of visibleRows) next.delete(rowKey(row))
      } else {
        for (const row of visibleRows) next.add(rowKey(row))
      }
      return next
    })
  }

  function clearFilters(): void {
    setFilters({ projectPath: '', type: 'all', status: 'all', time: 'all', sort: 'createdAt', sortOrder: 'desc' })
    setCustomFrom('')
    setCustomTo('')
    setSearch('')
    setKeyword('')
    setRunningOnly(false)
    setPendingOnly(false)
  }

  function clickSummary(key: 'all' | 'running' | 'succeeded' | 'failed' | 'unknown'): void {
    setPendingOnly(false)
    if (key === 'all') {
      setRunningOnly(false)
      setFilters((f) => ({ ...f, status: 'all' }))
      return
    }
    if (key === 'running') {
      setFilters((f) => ({ ...f, status: 'all' }))
      setRunningOnly((v) => !v)
      return
    }
    const active = filters.status === key && !runningOnly
    setRunningOnly(false)
    setFilters((f) => ({ ...f, status: active ? 'all' : key }))
  }

  /** U10-04：点表头切换排序（同字段反向；换字段用该字段的默认方向） */
  function toggleSort(field: Filters['sort']): void {
    setFilters((f) => f.sort === field
      ? { ...f, sortOrder: f.sortOrder === 'asc' ? 'desc' : 'asc' }
      : { ...f, sort: field, sortOrder: field === 'createdAt' ? 'desc' : 'asc' })
  }

  function openPreview(row: TaskCenterRow, result: TaskCenterResultRow): void {
    if (!result.localPath) {
      setPreview({ row, result, kind: result.mediaType, url: null, error: fileStatusText(result.fileStatus) })
      return
    }
    setPreview({ row, result, kind: result.mediaType, url: null, error: null })
    void (async () => {
      try {
        if (result.mediaType === 'video') {
          const r = await window.api.query('media.video', { root: row.projectPath, relPath: result.localPath! })
          setPreview((cur) => (cur && cur.result.bizId === result.bizId ? { ...cur, url: r.dataUrl } : cur))
        } else {
          const r = await window.api.query('media.thumb', {
            root: row.projectPath,
            relPath: result.localPath!,
            width: 1200,
          })
          setPreview((cur) => (cur && cur.result.bizId === result.bizId ? { ...cur, url: r.dataUrl } : cur))
        }
      } catch (e) {
        setPreview((cur) => (cur && cur.result.bizId === result.bizId ? { ...cur, error: errText(e) } : cur))
      }
    })()
  }

  function jumpShot(row: TaskCenterRow): void {
    if (!row.content.shotBizId) return
    onOpenShot(row.projectPath, row.content.shotBizId)
  }

  function jumpAsset(row: TaskCenterRow): void {
    const type = row.content.assetType
    const id = row.content.assetBizId
    if (!type || type === 'shot' || !id) return
    onOpenAsset(row.projectPath, type, id)
  }

  /** U10-01：视频任务 → UI-09（按任务快照定位） */
  function jumpVideo(row: TaskCenterRow): void {
    if (row.type !== 'video' || !row.content.shotBizId) return
    onOpenVideoGen?.(row.projectPath, row.jobBizId)
  }

  function actionButtons(row: TaskCenterRow): React.JSX.Element {
    const busy = busyId === row.jobBizId
    return (
      <span className="tc-row-actions" onClick={(e) => e.stopPropagation()}>
        <button className="tc-link" disabled={busy} onClick={() => void openDetail(row)}>{t('taskCenter.actions.details')}</button>
        {!row.projectUnavailable && row.status === 'pending' && (
          <button className="tc-link" disabled={busy} onClick={() => void runAction(row, 'submit')}>{t('taskCenter.actions.submit')}</button>
        )}
        {!row.projectUnavailable && (row.status === 'queued' || row.status === 'generating') && row.cancelable && (
          <button className="tc-link tc-danger" disabled={busy} onClick={() => void runAction(row, 'cancel')}>{t('taskCenter.actions.cancel')}</button>
        )}
        {row.status === 'succeeded' && (
          <button className="tc-link" disabled={busy} onClick={() => void openDetail(row, true)}>{t('taskCenter.actions.viewResults')}</button>
        )}
        {!row.projectUnavailable && row.status === 'failed' && (
          <button className="tc-link" disabled={busy} onClick={() => void runAction(row, 'retry')}>{t('taskCenter.actions.retry')}</button>
        )}
        {!row.projectUnavailable && row.status === 'unknown' && (
          <button className="tc-link" disabled={busy} onClick={() => void runAction(row, 'requery')}>{t('taskCenter.actions.requery')}</button>
        )}
      </span>
    )
  }

  return (
    <>
      <PageTitleBar
        title={t('taskCenter.title')}
        subtitle={t('taskCenter.subtitle')}
        actions={(
          <>
            <button
              className={queuePaused ? 'tc-btn tc-btn-warn' : 'tc-btn'}
              disabled={queueBusy}
              title={queuePaused
                ? t('taskCenter.toolbar.queueResumeTitle')
                : t('taskCenter.toolbar.queuePauseTitle')}
              onClick={() => void toggleQueue()}
            >
              <span aria-hidden="true">{queuePaused ? '▶' : '⏸'}</span>
              {queueBusy
                ? t('taskCenter.toolbar.queueBusy')
                : queuePaused ? t('taskCenter.toolbar.resumeQueue') : t('taskCenter.toolbar.pauseSubmissions')}
            </button>
            <button className="tc-btn" disabled={refreshing} onClick={() => void refreshAll()}>
              <Icon name="refresh" size={15} />{refreshing ? t('taskCenter.toolbar.refreshing') : t('taskCenter.toolbar.refresh')}
            </button>
            <button className="tc-btn" onClick={() => void cleanupCompleted()}>
              <Icon name="trash" size={15} />{hiddenCount > 0 ? t('taskCenter.toolbar.restoreCompleted') : t('taskCenter.toolbar.clearCompleted')}
            </button>
          </>
        )}
      />

      <div className="workspace-scroll tc-scroll">
        {queuePaused && (
          <div className="tc-banner tc-banner-warn" role="status">
            <span>{t('taskCenter.queue.pausedBanner')}</span>
            <button className="tc-link" disabled={queueBusy} onClick={() => void toggleQueue()}>
              {t('taskCenter.toolbar.resumeQueue')}
            </button>
          </div>
        )}
        {banner && (
          <div className="tc-banner" role="status">
            <span>{banner}</span>
            <button className="tc-link" onClick={() => setBanner(null)}>{t('common.close')}</button>
          </div>
        )}

        {batchResult && (
          <div className="tc-batch-result" role="status">
            <div className="tc-batch-result-head">
              <span>
                {t('taskCenter.batch.resultSummary', {
                  retried: batchResult.retried.length,
                  skipped: batchResult.skipped.length,
                })}
              </span>
              <button className="tc-link" onClick={() => setBatchResult(null)}>{t('common.close')}</button>
            </div>
            {batchResult.retried.length > 0 && (
              <ul className="tc-batch-result-list">
                {batchResult.retried.map((r) => (
                  <li key={r.jobBizId}>
                    {t('taskCenter.batch.newTask', { id: r.jobBizId, newId: r.newJobBizId })}
                  </li>
                ))}
              </ul>
            )}
            {batchResult.skipped.length > 0 && (
              <ul className="tc-batch-result-list tc-batch-result-skip">
                {batchResult.skipped.map((s) => (
              <li key={s.jobBizId}>{t('taskCenter.batch.skipped', { id: localizedId(s.jobBizId), reason: s.reason })}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="tc-stats">
          <button
            className={`tc-stat${filters.status === 'all' && !runningOnly ? ' on' : ''}`}
            onClick={() => clickSummary('all')}
          >
            <span className="tc-stat-value">{summary?.all ?? 0}</span>
            <span className="tc-stat-label">{t('taskCenter.stats.all')}</span>
          </button>
          <button className={`tc-stat tc-running${runningOnly ? ' on' : ''}`} onClick={() => clickSummary('running')}>
            <span className="tc-stat-value">{summary?.running ?? 0}</span>
            <span className="tc-stat-label">{t('taskCenter.stats.running')}</span>
          </button>
          <button className={`tc-stat tc-good${filters.status === 'succeeded' ? ' on' : ''}`} onClick={() => clickSummary('succeeded')}>
            <span className="tc-stat-value">{summary?.succeeded ?? 0}</span>
            <span className="tc-stat-label">{t('taskCenter.stats.succeeded')}</span>
          </button>
          <button className={`tc-stat tc-bad${filters.status === 'failed' ? ' on' : ''}`} onClick={() => clickSummary('failed')}>
            <span className="tc-stat-value">{summary?.failed ?? 0}</span>
            <span className="tc-stat-label">{t('taskCenter.stats.failed')}</span>
          </button>
          <button className={`tc-stat tc-warn${filters.status === 'unknown' ? ' on' : ''}`} onClick={() => clickSummary('unknown')}>
            <span className="tc-stat-value">{summary?.unknown ?? 0}</span>
            <span className="tc-stat-label">{t('taskCenter.stats.unknown')}</span>
          </button>
        </div>

        {pools && (
          <div className="tc-pool-status" role="status" aria-label={t('taskCenter.pools.aria')}>
            <span>{t('taskCenter.pools.image')} <b>{pools.image.active}/{pools.image.limit}</b></span>
            <span>{t('taskCenter.pools.video')} <b>{pools.video.active}/{pools.video.limit}</b></span>
            <span>{t('taskCenter.pools.note')}</span>
          </div>
        )}

        <div className="tc-filters">
          <label className="tc-search">
            <Icon name="search" size={15} />
            <input
              value={search}
              placeholder={t('taskCenter.filters.searchPlaceholder')}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <select
            className="tc-select"
            value={filters.type}
            aria-label={t('taskCenter.filters.typeAria')}
            onChange={(e) => setFilters((f) => ({ ...f, type: e.target.value as Filters['type'] }))}
          >
            <option value="all">{t('taskCenter.filters.typeAll')}</option>
            <option value="image">{t('taskCenter.kinds.image')}</option>
            <option value="video">{t('taskCenter.kinds.video')}</option>
          </select>
          <select
            className="tc-select"
            value={filters.status}
            aria-label={t('taskCenter.filters.statusAria')}
            onChange={(e) => {
              setRunningOnly(false)
              setFilters((f) => ({ ...f, status: e.target.value as StatusFilter }))
            }}
          >
            {STATUS_FILTERS.map((s) => <option key={s.value} value={s.value}>{t(s.labelKey)}</option>)}
          </select>
          <select
            className="tc-select"
            value={filters.projectPath}
            aria-label={t('taskCenter.filters.projectAria')}
            onChange={(e) => setFilters((f) => ({ ...f, projectPath: e.target.value }))}
          >
            <option value="">{t('taskCenter.filters.projectAll')}</option>
            {projects.map((p) => (
              <option key={p.path} value={p.path}>
                {p.name}{p.available ? '' : t('taskCenter.filters.projectUnavailableSuffix')}
              </option>
            ))}
          </select>
          <select
            className="tc-select"
            value={filters.time}
            aria-label={t('taskCenter.filters.timeAria')}
            onChange={(e) => setFilters((f) => ({ ...f, time: e.target.value as TimeFilter }))}
          >
            {TIME_FILTERS.map((tf) => <option key={tf.value} value={tf.value}>{t(tf.labelKey)}</option>)}
          </select>
          {/* U10-04：排序（表头也可点；排序方式写入偏好） */}
          <select
            className="tc-select"
            value={`${filters.sort}:${filters.sortOrder}`}
            aria-label={t('taskCenter.filters.sortAria')}
            onChange={(e) => {
              const [sort, sortOrder] = e.target.value.split(':')
              setFilters((f) => ({
                ...f,
                sort: sort as Filters['sort'],
                sortOrder: sortOrder === 'asc' ? 'asc' : 'desc',
              }))
            }}
          >
            <option value="createdAt:desc">{t('taskCenter.filters.sortCreatedDesc')}</option>
            <option value="createdAt:asc">{t('taskCenter.filters.sortCreatedAsc')}</option>
            <option value="finishedAt:desc">{t('taskCenter.filters.sortFinishedDesc')}</option>
            <option value="finishedAt:asc">{t('taskCenter.filters.sortFinishedAsc')}</option>
            <option value="status:asc">{t('taskCenter.filters.sortStatusAsc')}</option>
            <option value="status:desc">{t('taskCenter.filters.sortStatusDesc')}</option>
          </select>
          {filters.time === 'custom' && (
            <span className="tc-custom-time">
              <input type="date" value={customFrom} aria-label={t('taskCenter.filters.startDateAria')} onChange={(e) => setCustomFrom(e.target.value)} />
              <span>{t('taskCenter.filters.to')}</span>
              <input type="date" value={customTo} aria-label={t('taskCenter.filters.endDateAria')} onChange={(e) => setCustomTo(e.target.value)} />
            </span>
          )}
        </div>

        {hasFilters && (
          <div className="tc-active-filters">
            <span className="tc-af-label">{t('taskCenter.filters.active')}</span>
            {filters.projectPath && <span className="tc-chip">{projects.find((p) => p.path === filters.projectPath)?.name ?? t('taskCenter.filters.specifiedProject')}</span>}
            {filters.type !== 'all' && <span className="tc-chip">{kindText(filters.type)}</span>}
            {filters.status !== 'all' && <span className="tc-chip">{statusText(filters.status)}</span>}
            {filters.time !== 'all' && (
              <span className="tc-chip">
                {t(TIME_FILTERS.find((tf) => tf.value === filters.time)?.labelKey ?? 'taskCenter.filters.time')}
              </span>
            )}
            {runningOnly && <span className="tc-chip">{t('taskCenter.filters.running')}</span>}
            {pendingOnly && <span className="tc-chip">{t('taskCenter.filters.pending')}</span>}
            {keyword && <span className="tc-chip">{t('taskCenter.filters.keyword', { keyword })}</span>}
            <button className="tc-link" onClick={clearFilters}>{t('taskCenter.filters.clear')}</button>
          </div>
        )}

        {unavailable.length > 0 && (
          <div className="tc-banner tc-banner-warn" role="status">
            {t('taskCenter.filters.unavailableProjects', { count: unavailable.length })}
          </div>
        )}

        {loadError ? (
          <ErrorBlock
            title={t('taskCenter.load.listErrorTitle')}
            description={loadError}
            action={<button className="tc-btn" onClick={() => void load()}>{t('common.reload')}</button>}
          />
        ) : loading && !list ? (
          <LoadingBlock message={t('taskCenter.load.loadingList')} />
        ) : visibleRows.length === 0 ? (
          hasFilters ? (
            <EmptyState
              title={t('taskCenter.empty.noMatchTitle')}
              action={<button className="tc-btn" onClick={clearFilters}>{t('taskCenter.filters.clear')}</button>}
            />
          ) : (
            <EmptyState
              title={t('taskCenter.empty.title')}
              description={t('taskCenter.empty.description')}
            />
          )
        ) : (
          <>
            {selected.size > 0 && (
              <div className="tc-batch">
                <span>{t('taskCenter.batch.selected', { count: selected.size })}</span>
                <button
                  className="tc-btn"
                  disabled={completedSelected.length === 0}
                  onClick={() => void hideSelectedCompleted()}
                >
                  {t('taskCenter.batch.hideSelectedCompleted', { count: completedSelected.length })}
                </button>
                <button
                  className="tc-btn tc-btn-primary"
                  disabled={failedSelected.length === 0 || batchBusy}
                  onClick={() => setBatchConfirm(failedSelected)}
                >
                  {batchBusy
                    ? t('taskCenter.batch.retryingFailed')
                    : t('taskCenter.batch.retryFailed', { count: failedSelected.length })}
                </button>
                <button className="tc-link" onClick={() => setSelected(new Set())}>{t('taskCenter.batch.cancelSelection')}</button>
                <span className="tc-batch-hint">{t('taskCenter.batch.hint')}</span>
              </div>
            )}

            <div className="tc-table-wrap">
              <table className="tc-table">
                <colgroup>
                  <col className="tc-col-check" />
                  <col className="tc-col-id" />
                  <col className="tc-col-kind" />
                  <col className="tc-col-project" />
                  <col className="tc-col-content" />
                  <col className="tc-col-model" />
                  <col className="tc-col-status" />
                  <col className="tc-col-time" />
                  <col className="tc-col-actions" />
                </colgroup>
                <thead>
                  <tr>
                    <th className="tc-check-cell">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        onChange={toggleAll}
                        aria-label={t('taskCenter.table.selectAllAria')}
                      />
                    </th>
                    <th>{t('taskCenter.table.jobId')}</th>
                    <th>{t('taskCenter.table.kind')}</th>
                    <th>{t('taskCenter.table.project')}</th>
                    <th>{t('taskCenter.table.content')}</th>
                    <th className="tc-col-model">{t('taskCenter.table.model')}</th>
                    <th>
                      <button className="tc-th-sort" onClick={() => toggleSort('status')}>
                        {t('taskCenter.table.status')}{filters.sort === 'status' ? (filters.sortOrder === 'asc' ? ' ↑' : ' ↓') : ''}
                      </button>
                    </th>
                    <th className="tc-col-time">
                      <button className="tc-th-sort" onClick={() => toggleSort('createdAt')}>
                        {t('taskCenter.table.createdAt')}{filters.sort === 'createdAt' ? (filters.sortOrder === 'asc' ? ' ↑' : ' ↓') : ''}
                      </button>
                    </th>
                    <th>{t('taskCenter.table.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((row) => {
                    const checked = selected.has(rowKey(row))
                    return (
                      <tr
                        key={rowKey(row)}
                        className={`${checked ? 'selected' : ''}${row.status === 'failed' ? ' failed' : ''}`}
                        onClick={() => void openDetail(row)}
                      >
                        <td className="tc-check-cell" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSelect(row)}
                            aria-label={t('taskCenter.table.selectTaskAria', { id: row.jobBizId })}
                          />
                        </td>
                        <td>
                          <button
                            className="tc-jobid"
                            title={t('taskCenter.table.copyTitle', { id: row.jobBizId })}
                            onClick={(e) => { e.stopPropagation(); void copyText(row.jobBizId) }}
                          >
                  {localizedId(row.jobBizId)}
                          </button>
                        </td>
                        <td>
                          <span className={`tc-kind tc-kind-${row.type}`}>
                            <Icon name={row.type === 'video' ? 'storyboard' : 'image'} size={14} />
                            {kindText(row.type)}
                          </span>
                        </td>
                        <td className="tc-project" title={row.projectPath}>
                          <span className="tc-ellipsis">{row.projectName}</span>
                          {row.projectUnavailable && <span className="tc-sub-warn">{t('taskCenter.table.projectUnavailable')}</span>}
                        </td>
                        <td className="tc-content" title={row.content.summary}>
                          <span className="tc-ellipsis">{row.content.summary}</span>
                          {row.content.assetName && row.content.shotLabel && (
                            <span className="tc-sub">{row.content.shotLabel}</span>
                          )}
                          {row.batch && (
                            <button
                              type="button"
                              className="tc-batch-chip"
                              title={t('taskCenter.table.batchTitle', {
                                groupId: row.batch.groupId,
                                assets: row.batch.assetCount,
                                count: row.batch.countPerAsset,
                              })}
                              onClick={(e) => {
                                e.stopPropagation()
                                const groupId = row.batch?.groupId ?? ''
                                // 看整批：清掉可能把同批其它任务藏起来的状态 / 待处理筛选
                                setFilters((f) => ({ ...f, status: 'all' }))
                                setRunningOnly(false)
                                setPendingOnly(false)
                                setSearch(groupId)
                                setKeyword(groupId)
                              }}
                            >
                              {t('taskCenter.table.batchChip', { index: row.batch.index, count: row.batch.countPerAsset })}
                            </button>
                          )}
                        </td>
                        <td className="tc-model tc-col-model" title={`${row.providerName} / ${row.modelId}`}>
                          <span className="tc-ellipsis">{row.providerName} · {row.modelName}</span>
                        </td>
                        <td>
                          <span className={`tc-status ${STATUS_CLASS[row.status]}`}>{statusText(row.status)}</span>
                          {row.fileStatus && (
                            <span className={`tc-file ${row.fileStatus === 'download_failed' || row.fileStatus === 'file_missing' ? 'bad' : ''}`}>
                              {fileSummaryText(row.fileSummary)}
                            </span>
                          )}
                        </td>
                        <td className="tc-col-time" title={formatExact(row.createdAt)}>{formatTime(row.createdAt)}</td>
                        <td>{actionButtons(row)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <div className="tc-list-foot">
              {t('taskCenter.table.total', { total: totalShown })}
              {list && list.total > visibleRows.length && !runningOnly
                ? t('taskCenter.table.visibleSuffix', { count: visibleRows.length })
                : ''}
              {hiddenCount > 0 ? t('taskCenter.table.hiddenSuffix', { count: hiddenCount }) : ''}
              {list && list.total > list.rows.length && (
                <button className="tc-link" disabled={moreBusy} onClick={() => void loadMore()}>
                  {moreBusy
                    ? t('taskCenter.table.loadMoreBusy')
                    : t('taskCenter.table.loadMore', { count: list.total - list.rows.length })}
                </button>
              )}
            </div>
          </>
        )}
      </div>

      {/* 详情抽屉（UI-15 Drawer：右侧滑出 / Esc 关闭 / 内容独立滚动） */}
      {drawer && (
        <Drawer
            title={<span className="tc-drawer-title">{t('taskCenter.detail.title')} <span className="tc-drawer-id">{localizedId(drawer.row.jobBizId)}</span></span>}
          size="complex"
          ariaLabel={t('taskCenter.detail.aria')}
          onClose={() => setDrawer(null)}
        >
          {drawer.loading && <LoadingBlock message={t('taskCenter.load.detailLoading')} />}
          {drawer.error && (
            <ErrorBlock
              title={t('taskCenter.load.detailErrorTitle')}
              description={drawer.error}
              action={<button className="tc-btn" onClick={() => void openDetail(drawer.row)}>{t('common.reload')}</button>}
            />
          )}
          {drawer.detail && (
            <DetailSections
              detail={drawer.detail}
              busy={busyId === drawer.row.jobBizId}
              readOnly={drawer.detail.snapshotOnly === true}
              resultsRef={resultsAnchorRef}
              onAction={(action) => void runAction(drawer.row, action)}
              onPreview={(result) => openPreview(drawer.row, result)}
              onJumpShot={() => jumpShot(drawer.row)}
              onJumpAsset={() => jumpAsset(drawer.row)}
              onJumpVideo={() => jumpVideo(drawer.row)}
            />
          )}
        </Drawer>
      )}

      {/* 取消 / 重新提交确认 */}
      {confirm && (
        <div className="tc-modal-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) setConfirm(null) }}>
          <div
            className="tc-confirm"
            role="dialog"
            aria-label={confirm.kind === 'cancel' ? t('taskCenter.confirm.cancelAria') : t('taskCenter.confirm.retryAria')}
          >
            <div className="tc-confirm-title">
              {confirm.kind === 'cancel' ? t('taskCenter.confirm.cancelTitle') : t('taskCenter.confirm.retryTitle')}
            </div>
            <div className="tc-confirm-body">
              {confirm.kind === 'cancel'
                ? t('taskCenter.confirm.cancelBody', { id: confirm.row.jobBizId })
                : t('taskCenter.confirm.retryBody', { id: confirm.row.jobBizId })}
            </div>
            <div className="tc-confirm-actions">
              <button className="tc-btn" onClick={() => setConfirm(null)}>{t('common.back')}</button>
              <button className={`tc-btn ${confirm.kind === 'cancel' ? 'tc-btn-danger' : 'tc-btn-primary'}`} onClick={() => void runConfirm()}>
                {confirm.kind === 'cancel' ? t('taskCenter.confirm.confirmCancel') : t('taskCenter.confirm.confirmRetry')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 批量重试确认（UI-10 §14.2：可能产生费用的操作必须明确确认） */}
      {batchConfirm && (
        <div
          className="tc-modal-mask"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setBatchConfirm(null) }}
        >
          <div className="tc-confirm" role="dialog" aria-label={t('taskCenter.confirm.batchAria')}>
            <div className="tc-confirm-title">{t('taskCenter.confirm.batchTitle')}</div>
            <div className="tc-confirm-body">
              {t('taskCenter.confirm.batchBody', { count: batchConfirm.length })}
            </div>
            <div className="tc-confirm-actions">
              <button className="tc-btn" onClick={() => setBatchConfirm(null)}>{t('common.back')}</button>
              <button className="tc-btn tc-btn-primary" onClick={() => void runBatchRetry()}>
                {t('taskCenter.confirm.confirmBatchRetry', { count: batchConfirm.length })}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 结果预览 */}
      {preview && (
        <div className="tc-modal-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) setPreview(null) }}>
          <div className="tc-preview" role="dialog" aria-label={t('taskCenter.preview.aria')}>
            <header className="tc-preview-head">
                <span>{localizedId(preview.result.bizId)} · {fileStatusText(preview.result.fileStatus)}</span>
              <Tooltip content={t('taskCenter.preview.close')}>
                <button className="tc-icon-btn" aria-label={t('taskCenter.preview.close')} onClick={() => setPreview(null)}>
                  <Icon name="close" size={16} />
                </button>
              </Tooltip>
            </header>
            <div className="tc-preview-body">
              {preview.error && <p className="tc-empty-text">{t('taskCenter.preview.failed', { error: preview.error })}</p>}
              {!preview.error && !preview.url && <p className="tc-empty-text">{t('taskCenter.preview.loading')}</p>}
              {preview.url && preview.kind === 'image' && <img src={preview.url} alt={preview.result.bizId} />}
              {preview.url && preview.kind === 'video' && (
                <video src={preview.url} controls autoPlay />
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}

// ---------- 详情 7 段 ----------

function DetailSections({
  detail,
  busy,
  readOnly = false,
  resultsRef,
  onAction,
  onPreview,
  onJumpShot,
  onJumpAsset,
  onJumpVideo,
}: {
  detail: TaskCenterDetail
  busy: boolean
  /** U10-03：项目不可访问时的快照详情，只读，不提供任何会改状态的操作 */
  readOnly?: boolean
  resultsRef?: RefObject<HTMLDivElement | null>
  onAction: (action: ActionKind) => void
  onPreview: (result: TaskCenterResultRow) => void
  onJumpShot: () => void
  onJumpAsset: () => void
  onJumpVideo: () => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const { row } = detail
  const [expandPrompt, setExpandPrompt] = useState(false)
  const promptItems = detail.input.filter((p) => isPromptParam(p.name))
  const promptLong = promptItems.some((p) => p.value.length > 140)
  const pendingResults = detail.results.filter((r) => r.fileStatus !== 'downloaded')

  return (
    <>
      {readOnly && (
        <div className="tc-detail-snapshot" role="status">
          {t('taskCenter.detail.snapshotPrefix')}
          <b>{t('taskCenter.detail.snapshotBold')}</b>
          {t('taskCenter.detail.snapshotSuffix')}
        </div>
      )}
      <section className="tc-detail-sec">
        <h3>{t('taskCenter.detail.sections.basic')}</h3>
        <Field label={t('taskCenter.detail.fields.jobId')}>{localizedId(row.jobBizId)}</Field>
        <Field label={t('taskCenter.detail.fields.jobType')}>{kindText(row.type)}</Field>
        <Field label={t('taskCenter.detail.fields.project')}>
          {row.projectName}
          {row.projectUnavailable ? <span className="tc-sub-warn">{t('taskCenter.table.projectUnavailable')}</span> : null}
        </Field>
        <Field label={t('taskCenter.detail.fields.target')}>{row.content.summary}</Field>
        {row.batch && (
          <Field label={t('taskCenter.detail.fields.batch')}>
            <span className="mono">{row.batch.groupId}</span>
            {' · '}{t('taskCenter.detail.fields.assetIndex', { index: row.batch.assetIndex, total: row.batch.assetCount })}
            {' · '}{t('taskCenter.detail.fields.imageIndex', { index: row.batch.index, total: row.batch.countPerAsset })}
          </Field>
        )}
        <Field label={t('taskCenter.detail.fields.providerName')}>{row.providerName}</Field>
        <Field label={t('taskCenter.detail.fields.modelName')}>{row.modelName}</Field>
        <Field label={t('taskCenter.detail.fields.createdAt')}>{formatExact(row.createdAt)}</Field>
        <Field label={t('taskCenter.detail.fields.startedAt')}>{formatExact(row.submittedAt)}</Field>
        <Field label={t('taskCenter.detail.fields.finishedAt')}>{formatExact(row.finishedAt)}</Field>
      </section>

      <section className="tc-detail-sec">
        <h3>{t('taskCenter.detail.sections.status')}</h3>
        <Field label={t('taskCenter.detail.fields.currentStatus')}>
          <span className={`tc-status ${STATUS_CLASS[row.status]}`}>{statusText(row.status)}</span>
        </Field>
        <Field label={t('taskCenter.detail.fields.lastQueryAt')}>{formatExact(detail.lastQueryAt)}</Field>
        <Field label={t('taskCenter.detail.fields.providerStatus')}>{detail.providerStatus ?? '—'}</Field>
        <Field label={t('taskCenter.detail.fields.lastStatusChangeAt')}>{formatExact(detail.lastStatusChangeAt)}</Field>
        {detail.unknownReason && <Field label={t('taskCenter.detail.fields.unknownReason')}>{detail.unknownReason}</Field>}
        <Field label={t('taskCenter.detail.fields.providerJobId')} mono>{row.providerJobId ?? '—'}</Field>
        {/* 详情操作（U10）：失败重试 / 取消 / 下载，与列表行同一套动作 */}
        <div className="tc-detail-actions">
          {!readOnly && row.status === 'pending' && (
            <button className="tc-btn" disabled={busy} onClick={() => onAction('submit')}>{t('taskCenter.actions.submitTask')}</button>
          )}
          {!readOnly && (row.status === 'queued' || row.status === 'generating') && row.cancelable && (
            <button className="tc-btn tc-btn-danger" disabled={busy} onClick={() => onAction('cancel')}>{t('taskCenter.actions.cancelTask')}</button>
          )}
          {!readOnly && row.status === 'failed' && (
            <button className="tc-btn tc-btn-primary" disabled={busy} onClick={() => onAction('retry')}>{t('taskCenter.actions.retryTask')}</button>
          )}
          {!readOnly && row.status === 'unknown' && (
            <button className="tc-btn" disabled={busy} onClick={() => onAction('requery')}>{t('taskCenter.actions.requeryStatus')}</button>
          )}
          {!readOnly && row.status === 'succeeded' && pendingResults.length > 0 && (
            <button className="tc-btn" disabled={busy} onClick={() => onAction('redownload')}>{t('taskCenter.actions.redownloadFailedResults')}</button>
          )}
        </div>
        {row.status === 'failed' && (
          <Field label={t('taskCenter.detail.fields.failureReason')}>
            {detail.error?.message ?? t('taskCenter.detail.fields.failureNoReason')}
          </Field>
        )}
      </section>

      <section className="tc-detail-sec">
        <h3>{t('taskCenter.detail.sections.input')}</h3>
        {detail.input.map((p) => (
          <Field key={p.name} label={p.name}>
            {isPromptParam(p.name) && promptLong && !expandPrompt ? (
              <>
                {p.value.slice(0, 140)}…
                <button className="tc-link" onClick={() => setExpandPrompt(true)}>{t('taskCenter.actions.expand')}</button>
              </>
            ) : isPromptParam(p.name) && promptLong ? (
              <>
                {p.value}
                <button className="tc-link" onClick={() => setExpandPrompt(false)}>{t('taskCenter.actions.collapse')}</button>
              </>
            ) : (
              p.value
            )}
          </Field>
        ))}
        <p className="tc-detail-note">{t('taskCenter.detail.fields.inputNote')}</p>
      </section>

      <section className="tc-detail-sec">
        <h3>{t('taskCenter.detail.sections.params')}</h3>
        {detail.params.map((p) => <Field key={p.name} label={p.name}>{p.value}</Field>)}
      </section>

      <section className="tc-detail-sec">
        <div ref={resultsRef} />
        <h3>{t('taskCenter.detail.sections.results')}</h3>
        {detail.results.length === 0 && (
          <p className="tc-empty-text">
            {row.status === 'succeeded' ? t('taskCenter.results.noneSucceeded') : t('taskCenter.results.none')}
          </p>
        )}
        {detail.results.map((r) => (
          <div className="tc-result" key={r.bizId}>
            <ResultThumb row={row} result={r} onOpen={() => onPreview(r)} />
            <div className="tc-result-meta">
                      <div className="tc-result-line"><b>{localizedId(r.bizId)}</b><span>{fileStatusText(r.fileStatus)}</span></div>
              <div className="tc-result-line">
                {r.width && r.height ? `${r.width}×${r.height}` : t('taskCenter.results.dimensionsUnknown')}
                {r.duration ? ` · ${r.duration}s` : ''}
              </div>
              {(r.fileStatus !== 'downloaded' || r.bytesDownloaded > 0) && (
                <div className="tc-result-line">
                  {t('taskCenter.results.downloaded', {
                    downloaded: formatBytes(r.bytesDownloaded),
                    total: formatBytes(r.totalBytes),
                  })}
                  {r.totalBytes === null ? t('taskCenter.results.serverNotDeclared') : ''}
                </div>
              )}
              {r.localPath && <div className="tc-result-path" title={r.localPath}>{r.localPath}</div>}
              {r.downloadError && (
                <div className="tc-result-error">
                  {r.errorType === 'disk_full'
                    ? r.downloadError
                    : r.errorType === 'result_expired'
                      ? t('taskCenter.results.expired', { error: r.downloadError })
                      : t('taskCenter.results.downloadFailed', { error: r.downloadError })}
                </div>
              )}
              {r.errorType === 'disk_full' && (
                <div className="tc-detail-note">
                  {t('taskCenter.results.diskFullNote')}
                </div>
              )}
              <div className="tc-result-actions">
                <button className="tc-link" onClick={() => onPreview(r)}>{t('taskCenter.actions.viewResults')}</button>
                {row.fileStatus !== null && r.fileStatus !== 'downloaded' && !readOnly && (
                  <button className="tc-link" disabled={busy} onClick={() => onAction('redownload')}>
                    {r.resumable ? t('taskCenter.actions.resumeDownload') : t('taskCenter.actions.redownload')}
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
        {pendingResults.length > 0 && row.status === 'succeeded' && (
          <p className="tc-detail-note">{t('taskCenter.results.pendingNote', { count: pendingResults.length })}</p>
        )}
        <div className="tc-result-actions">
          {row.content.shotBizId && <button className="tc-btn" onClick={onJumpShot}>{t('taskCenter.actions.openStoryboard')}</button>}
          {row.type === 'image' && row.content.assetType && row.content.assetType !== 'shot' && row.content.assetBizId && (
            <button className="tc-btn" onClick={onJumpAsset}>{t('taskCenter.actions.openAsset')}</button>
          )}
          {/* U10-01：视频任务 → UI-09 对应结果区域 */}
          {row.type === 'video' && row.content.shotBizId && (
            <button className="tc-btn tc-btn-primary" onClick={onJumpVideo}>{t('taskCenter.actions.viewInStoryboard')}</button>
          )}
        </div>
      </section>

      <section className="tc-detail-sec">
        <h3>{t('taskCenter.detail.sections.error')}</h3>
        {detail.error ? (
          <>
            <Field label={t('taskCenter.detail.fields.errorType')}>{errorTypeText(detail.error.errorType)}</Field>
            <Field label={t('taskCenter.detail.fields.providerErrorMessage')}>{detail.error.message ?? '—'}</Field>
            <Field label={t('taskCenter.detail.fields.errorAt')}>{formatExact(detail.error.at)}</Field>
            <Field label={t('taskCenter.detail.fields.recoverability')}>
              {detail.error.retryable
                ? t('taskCenter.detail.fields.retryable')
                : t('taskCenter.detail.fields.nonRetryable')}
            </Field>
          </>
        ) : (
          <p className="tc-empty-text">{t('taskCenter.detail.fields.noError')}</p>
        )}
      </section>

      <section className="tc-detail-sec">
        <h3>{t('taskCenter.detail.sections.attempts')}</h3>
        {detail.attempts.length === 0 && <p className="tc-empty-text">{t('taskCenter.detail.fields.noAttempts')}</p>}
        {detail.attempts.map((a) => (
          <div className="tc-attempt" key={a.id}>
            <span className={`tc-attempt-dot ${a.ok ? 'ok' : 'bad'}`} />
            <span className="tc-attempt-time">{formatExact(a.finishedAt ?? a.startedAt)}</span>
            <span className="tc-attempt-phase">{phaseText(a.phase)}</span>
            <span className="tc-attempt-note">{a.note ?? (a.errorType ? errorTypeText(a.errorType) : '—')}</span>
          </div>
        ))}
      </section>
    </>
  )
}

function Field({
  label,
  children,
  mono = false,
}: {
  label: string
  children: ReactNode
  mono?: boolean
}): React.JSX.Element {
  return (
    <div className="tc-field">
      <span className="tc-field-label">{label}</span>
      <span className={`tc-field-value${mono ? ' mono' : ''}`}>{children}</span>
    </div>
  )
}

function ResultThumb({
  row,
  result,
  onOpen,
}: {
  row: TaskCenterRow
  result: TaskCenterResultRow
  onOpen: () => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const [src, setSrc] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const relPath = result.localPath

  useEffect(() => {
    let alive = true
    if (!relPath) {
      setSrc(null)
      setError(null)
      return () => { alive = false }
    }
    void window.api.query('media.thumb', { root: row.projectPath, relPath, width: 480 })
      .then((r) => { if (alive) setSrc(r.dataUrl) })
      .catch((e) => { if (alive) setError(errText(e)) })
    return () => { alive = false }
  }, [row.projectPath, relPath])

  return (
    <button className="tc-thumb" onClick={onOpen} title={relPath ?? t('taskCenter.results.thumbNotDownloaded')}>
      {src
        ? <img src={src} alt={result.bizId} />
        : (
          <span className="tc-thumb-ph">
            {error
              ? t('taskCenter.results.fileMissing')
              : relPath ? t('taskCenter.results.loading') : t('taskCenter.results.notDownloaded')}
          </span>
        )}
    </button>
  )
}
