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
  import { FILE_STATUS_LABEL, JOB_STATUS_LABEL, jobErrorTypeText } from '@shared/status'
  import { zhId } from '@shared/display-id'
import PageTitleBar from './PageTitleBar'
import { Icon } from './icons'
import { Drawer, EmptyState, ErrorBlock, LoadingBlock, Tooltip } from './ui'
import type { TaskFocus } from './state/tasks'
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

const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: '全部状态' },
  ...(['pending', 'submitting', 'queued', 'generating', 'succeeded', 'failed', 'unknown', 'cancelled'] as JobStatus[])
    .map((s) => ({ value: s as StatusFilter, label: JOB_STATUS_LABEL[s] })),
]

const TIME_FILTERS: { value: TimeFilter; label: string }[] = [
  { value: 'all', label: '全部时间' },
  { value: 'today', label: '今天' },
  { value: '7d', label: '最近 7 天' },
  { value: '30d', label: '最近 30 天' },
  { value: 'custom', label: '自定义时间范围' },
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
  if (kind === 'video') return '视频生成'
  if (kind === 'image_edit') return '图片局部优化'
  return '图片生成'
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
  return JOB_STATUS_LABEL[status] ?? String(status)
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
      setBanner(s.paused
        ? '已暂停后续提交：待提交任务不会提交，运行中任务继续执行。'
        : '已恢复队列：待提交任务将重新交给队列提交。')
    } catch (e) {
      setBanner(`队列开关失败：${errText(e)}`)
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
      setBanner(`无法定位任务 ${f.jobBizId}：${errText(e)}`)
    }
  }

  async function refreshAll(): Promise<void> {
    setRefreshing(true)
    setBanner(null)
    try {
      const r = await window.api.cmd('taskCenter.refresh', filters.projectPath ? { projectPath: filters.projectPath } : {})
      if (r.failed > 0) {
        setBanner('暂时无法连接服务商，任务状态可能尚未更新。本地历史记录仍正常展示。')
      }
      await load(true)
    } catch (e) {
      setBanner(`刷新失败：${errText(e)}`)
    } finally {
      setRefreshing(false)
    }
  }

  async function runAction(row: TaskCenterRow, action: ActionKind): Promise<void> {
    // U10-03：项目不可访问时只有缓存快照，任何改状态的操作都不允许
    if (row.projectUnavailable) {
      setBanner('所属项目当前不可访问：历史任务快照只读，恢复项目位置后再操作。')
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
        setBanner(`任务 ${r.jobBizId} 已提交，当前状态「${statusText(r.status)}」。`)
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
        setBanner(`重新下载：成功 ${r.downloaded} 条 / 失败 ${r.failed} 条（未重新生成）`)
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
        setBanner(`任务 ${pending.row.jobBizId} 已取消。`)
      } else {
        const r = await window.api.cmd('taskCenter.retry', {
          projectPath: pending.row.projectPath,
          jobBizId: pending.row.jobBizId,
        })
        setBanner(`已创建新任务 ${r.jobBizId}（来源 ${r.sourceJobBizId}），原任务保持不变。`)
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
      setBanner(`批量重试：成功 ${r.retried.length} 条 / 跳过 ${r.skipped.length} 条。`)
      await load(true)
    } catch (e) {
      setBanner(`批量重试失败：${errText(e)}`)
    } finally {
      setBatchBusy(false)
    }
  }

  async function cleanupCompleted(): Promise<void> {
    setBanner(null)
    try {
      if (hiddenCount > 0) {
        await window.api.cmd('taskCenter.hideCompleted', { hidden: false })
        setBanner('已恢复已完成任务的展示（任务记录始终未删除）。')
      } else {
        const r = await window.api.cmd('taskCenter.hideCompleted', filters.projectPath
          ? { projectPath: filters.projectPath }
          : {})
        setBanner(`已清理 ${r.hidden} 条已完成任务的展示记录（仅列表，不删除历史数据）。`)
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
      setBanner(`已隐藏 ${hidden} 条已完成任务的展示（任务记录未删除）。`)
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
      setPreview({ row, result, kind: result.mediaType, url: null, error: result.fileStatusLabel })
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
        <button className="tc-link" disabled={busy} onClick={() => void openDetail(row)}>详情</button>
        {!row.projectUnavailable && row.status === 'pending' && (
          <button className="tc-link" disabled={busy} onClick={() => void runAction(row, 'submit')}>提交</button>
        )}
        {!row.projectUnavailable && (row.status === 'queued' || row.status === 'generating') && row.cancelable && (
          <button className="tc-link tc-danger" disabled={busy} onClick={() => void runAction(row, 'cancel')}>取消</button>
        )}
        {row.status === 'succeeded' && (
          <button className="tc-link" disabled={busy} onClick={() => void openDetail(row, true)}>查看结果</button>
        )}
        {!row.projectUnavailable && row.status === 'failed' && (
          <button className="tc-link" disabled={busy} onClick={() => void runAction(row, 'retry')}>重新提交</button>
        )}
        {!row.projectUnavailable && row.status === 'unknown' && (
          <button className="tc-link" disabled={busy} onClick={() => void runAction(row, 'requery')}>重新查询</button>
        )}
      </span>
    )
  }

  return (
    <>
      <PageTitleBar
        title="任务中心"
        subtitle="统一查看和管理图片、视频生成任务。"
        actions={(
          <>
            <button
              className={queuePaused ? 'tc-btn tc-btn-warn' : 'tc-btn'}
              disabled={queueBusy}
              title={queuePaused
                ? '恢复等待队列：待提交任务重新交给队列提交'
                : '暂停后续提交：待提交任务不会提交，运行中任务继续'}
              onClick={() => void toggleQueue()}
            >
              <span aria-hidden="true">{queuePaused ? '▶' : '⏸'}</span>
              {queueBusy ? '处理中…' : queuePaused ? '恢复队列' : '暂停后续提交'}
            </button>
            <button className="tc-btn" disabled={refreshing} onClick={() => void refreshAll()}>
              <Icon name="refresh" size={15} />{refreshing ? '正在刷新…' : '刷新任务状态'}
            </button>
            <button className="tc-btn" onClick={() => void cleanupCompleted()}>
              <Icon name="trash" size={15} />{hiddenCount > 0 ? '恢复已完成展示' : '清理已完成展示记录'}
            </button>
          </>
        )}
      />

      <div className="workspace-scroll tc-scroll">
        {queuePaused && (
          <div className="tc-banner tc-banner-warn" role="status">
            <span>
              队列已暂停后续提交：待提交（pending）任务不会提交，运行中任务继续；点「恢复队列」继续。
            </span>
            <button className="tc-link" disabled={queueBusy} onClick={() => void toggleQueue()}>
              恢复队列
            </button>
          </div>
        )}
        {banner && (
          <div className="tc-banner" role="status">
            <span>{banner}</span>
            <button className="tc-link" onClick={() => setBanner(null)}>关闭</button>
          </div>
        )}

        {batchResult && (
          <div className="tc-batch-result" role="status">
            <div className="tc-batch-result-head">
              <span>
                批量重试结果：成功 <b>{batchResult.retried.length}</b> 条 · 跳过{' '}
                <b>{batchResult.skipped.length}</b> 条
              </span>
              <button className="tc-link" onClick={() => setBatchResult(null)}>关闭</button>
            </div>
            {batchResult.retried.length > 0 && (
              <ul className="tc-batch-result-list">
                {batchResult.retried.map((r) => (
                  <li key={r.jobBizId}>
                    {r.jobBizId} → 新任务 {r.newJobBizId}
                  </li>
                ))}
              </ul>
            )}
            {batchResult.skipped.length > 0 && (
              <ul className="tc-batch-result-list tc-batch-result-skip">
                {batchResult.skipped.map((s) => (
              <li key={s.jobBizId}>{zhId(s.jobBizId)}：{s.reason}</li>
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
            <span className="tc-stat-label">全部任务</span>
          </button>
          <button className={`tc-stat tc-running${runningOnly ? ' on' : ''}`} onClick={() => clickSummary('running')}>
            <span className="tc-stat-value">{summary?.running ?? 0}</span>
            <span className="tc-stat-label">运行中</span>
          </button>
          <button className={`tc-stat tc-good${filters.status === 'succeeded' ? ' on' : ''}`} onClick={() => clickSummary('succeeded')}>
            <span className="tc-stat-value">{summary?.succeeded ?? 0}</span>
            <span className="tc-stat-label">成功</span>
          </button>
          <button className={`tc-stat tc-bad${filters.status === 'failed' ? ' on' : ''}`} onClick={() => clickSummary('failed')}>
            <span className="tc-stat-value">{summary?.failed ?? 0}</span>
            <span className="tc-stat-label">失败</span>
          </button>
          <button className={`tc-stat tc-warn${filters.status === 'unknown' ? ' on' : ''}`} onClick={() => clickSummary('unknown')}>
            <span className="tc-stat-value">{summary?.unknown ?? 0}</span>
            <span className="tc-stat-label">状态未知</span>
          </button>
        </div>

        {pools && (
          <div className="tc-pool-status" role="status" aria-label="并发池占用">
            <span>图池 <b>{pools.image.active}/{pools.image.limit}</b></span>
            <span>视频池 <b>{pools.video.active}/{pools.video.limit}</b></span>
            <span>（当前执行数 / 设置上限，实时）</span>
          </div>
        )}

        <div className="tc-filters">
          <label className="tc-search">
            <Icon name="search" size={15} />
            <input
              value={search}
              placeholder="搜索任务编号 / 项目 / 镜头号 / 资产 / 提示词"
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <select
            className="tc-select"
            value={filters.type}
            aria-label="类型筛选"
            onChange={(e) => setFilters((f) => ({ ...f, type: e.target.value as Filters['type'] }))}
          >
            <option value="all">全部类型</option>
            <option value="image">图片生成</option>
            <option value="video">视频生成</option>
          </select>
          <select
            className="tc-select"
            value={filters.status}
            aria-label="状态筛选"
            onChange={(e) => {
              setRunningOnly(false)
              setFilters((f) => ({ ...f, status: e.target.value as StatusFilter }))
            }}
          >
            {STATUS_FILTERS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
          <select
            className="tc-select"
            value={filters.projectPath}
            aria-label="项目筛选"
            onChange={(e) => setFilters((f) => ({ ...f, projectPath: e.target.value }))}
          >
            <option value="">全部项目</option>
            {projects.map((p) => (
              <option key={p.path} value={p.path}>{p.name}{p.available ? '' : '（不可访问）'}</option>
            ))}
          </select>
          <select
            className="tc-select"
            value={filters.time}
            aria-label="时间筛选"
            onChange={(e) => setFilters((f) => ({ ...f, time: e.target.value as TimeFilter }))}
          >
            {TIME_FILTERS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
          {/* U10-04：排序（表头也可点；排序方式写入偏好） */}
          <select
            className="tc-select"
            value={`${filters.sort}:${filters.sortOrder}`}
            aria-label="排序"
            onChange={(e) => {
              const [sort, sortOrder] = e.target.value.split(':')
              setFilters((f) => ({
                ...f,
                sort: sort as Filters['sort'],
                sortOrder: sortOrder === 'asc' ? 'asc' : 'desc',
              }))
            }}
          >
            <option value="createdAt:desc">创建时间 新→旧</option>
            <option value="createdAt:asc">创建时间 旧→新</option>
            <option value="finishedAt:desc">完成时间 新→旧</option>
            <option value="finishedAt:asc">完成时间 旧→新</option>
            <option value="status:asc">状态 正序</option>
            <option value="status:desc">状态 倒序</option>
          </select>
          {filters.time === 'custom' && (
            <span className="tc-custom-time">
              <input type="date" value={customFrom} aria-label="开始日期" onChange={(e) => setCustomFrom(e.target.value)} />
              <span>至</span>
              <input type="date" value={customTo} aria-label="结束日期" onChange={(e) => setCustomTo(e.target.value)} />
            </span>
          )}
        </div>

        {hasFilters && (
          <div className="tc-active-filters">
            <span className="tc-af-label">当前筛选</span>
            {filters.projectPath && <span className="tc-chip">{projects.find((p) => p.path === filters.projectPath)?.name ?? '指定项目'}</span>}
            {filters.type !== 'all' && <span className="tc-chip">{kindText(filters.type)}</span>}
            {filters.status !== 'all' && <span className="tc-chip">{statusText(filters.status)}</span>}
            {filters.time !== 'all' && (
              <span className="tc-chip">{TIME_FILTERS.find((t) => t.value === filters.time)?.label ?? '时间'}</span>
            )}
            {runningOnly && <span className="tc-chip">运行中</span>}
            {pendingOnly && <span className="tc-chip">待处理</span>}
            {keyword && <span className="tc-chip">关键词：{keyword}</span>}
            <button className="tc-link" onClick={clearFilters}>清除筛选</button>
          </div>
        )}

        {unavailable.length > 0 && (
          <div className="tc-banner tc-banner-warn" role="status">
            有项目当前不可访问：{unavailable.length} 个。仍可查看可读取项目的历史任务；所属项目不可访问的任务需先恢复项目位置。
          </div>
        )}

        {loadError ? (
          <ErrorBlock
            title="任务列表加载失败"
            description={loadError}
            action={<button className="tc-btn" onClick={() => void load()}>重新加载</button>}
          />
        ) : loading && !list ? (
          <LoadingBlock message="正在加载任务列表…" />
        ) : visibleRows.length === 0 ? (
          hasFilters ? (
            <EmptyState
              title="没有符合当前条件的任务。"
              action={<button className="tc-btn" onClick={clearFilters}>清除筛选</button>}
            />
          ) : (
            <EmptyState
              title="当前还没有生成任务。"
              description="在图片生成或视频生成工作区提交任务后，可以在这里统一查看进度。"
            />
          )
        ) : (
          <>
            {selected.size > 0 && (
              <div className="tc-batch">
                <span>已选 {selected.size} 项</span>
                <button
                  className="tc-btn"
                  disabled={completedSelected.length === 0}
                  onClick={() => void hideSelectedCompleted()}
                >
                  隐藏所选已完成（{completedSelected.length}）
                </button>
                <button
                  className="tc-btn tc-btn-primary"
                  disabled={failedSelected.length === 0 || batchBusy}
                  onClick={() => setBatchConfirm(failedSelected)}
                >
                  {batchBusy ? '正在批量重试…' : `批量重试失败（${failedSelected.length}）`}
                </button>
                <button className="tc-link" onClick={() => setSelected(new Set())}>取消选择</button>
                <span className="tc-batch-hint">V1.0 不提供批量取消 / 删除。</span>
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
                        aria-label="全选当前列表"
                      />
                    </th>
                    <th>任务编号</th>
                    <th>类型</th>
                    <th>所属项目</th>
                    <th>任务内容</th>
                    <th className="tc-col-model">模型</th>
                    <th>
                      <button className="tc-th-sort" onClick={() => toggleSort('status')}>
                        状态{filters.sort === 'status' ? (filters.sortOrder === 'asc' ? ' ↑' : ' ↓') : ''}
                      </button>
                    </th>
                    <th className="tc-col-time">
                      <button className="tc-th-sort" onClick={() => toggleSort('createdAt')}>
                        创建时间{filters.sort === 'createdAt' ? (filters.sortOrder === 'asc' ? ' ↑' : ' ↓') : ''}
                      </button>
                    </th>
                    <th>操作</th>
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
                            aria-label={`选择任务 ${row.jobBizId}`}
                          />
                        </td>
                        <td>
                          <button
                            className="tc-jobid"
                            title={`${row.jobBizId}（点击复制）`}
                            onClick={(e) => { e.stopPropagation(); void copyText(row.jobBizId) }}
                          >
                  {zhId(row.jobBizId)}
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
                          {row.projectUnavailable && <span className="tc-sub-warn">项目不可访问</span>}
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
                              title={`批次 ${row.batch.groupId}：点击只看这一批（共 ${row.batch.assetCount} 个资产 × ${row.batch.countPerAsset} 张）`}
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
                              批次 {row.batch.index}/{row.batch.countPerAsset}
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
                              {row.fileSummary}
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
              共 {totalShown} 条{list && list.total > visibleRows.length && !runningOnly ? `（当前显示 ${visibleRows.length} 条）` : ''}
              {hiddenCount > 0 ? ` · 已清理展示 ${hiddenCount} 条已完成任务` : ''}
              {list && list.total > list.rows.length && (
                <button className="tc-link" disabled={moreBusy} onClick={() => void loadMore()}>
                  {moreBusy ? '加载中…' : `加载更多（还有 ${list.total - list.rows.length} 条）`}
                </button>
              )}
            </div>
          </>
        )}
      </div>

      {/* 详情抽屉（UI-15 Drawer：右侧滑出 / Esc 关闭 / 内容独立滚动） */}
      {drawer && (
        <Drawer
            title={<span className="tc-drawer-title">任务详情 <span className="tc-drawer-id">{zhId(drawer.row.jobBizId)}</span></span>}
          size="complex"
          ariaLabel="任务详情"
          onClose={() => setDrawer(null)}
        >
          {drawer.loading && <LoadingBlock message="正在读取任务详情…" />}
          {drawer.error && (
            <ErrorBlock
              title="任务详情加载失败"
              description={drawer.error}
              action={<button className="tc-btn" onClick={() => void openDetail(drawer.row)}>重新加载</button>}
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
          <div className="tc-confirm" role="dialog" aria-label={confirm.kind === 'cancel' ? '确认取消任务' : '确认重新提交'}>
            <div className="tc-confirm-title">{confirm.kind === 'cancel' ? '取消任务' : '重新提交任务'}</div>
            <div className="tc-confirm-body">
              {confirm.kind === 'cancel'
                ? `任务 ${confirm.row.jobBizId} 将向服务商发起取消，取消可能无法撤回；服务商拒绝时任务保持原状态。`
                : `任务 ${confirm.row.jobBizId} 将按原快照创建一个新任务并重新提交，可能产生费用；原任务保持不变。`}
            </div>
            <div className="tc-confirm-actions">
              <button className="tc-btn" onClick={() => setConfirm(null)}>返回</button>
              <button className={`tc-btn ${confirm.kind === 'cancel' ? 'tc-btn-danger' : 'tc-btn-primary'}`} onClick={() => void runConfirm()}>
                {confirm.kind === 'cancel' ? '确认取消' : '确认重新提交'}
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
          <div className="tc-confirm" role="dialog" aria-label="确认批量重试失败任务">
            <div className="tc-confirm-title">批量重试失败任务</div>
            <div className="tc-confirm-body">
              将按各自原快照重新提交 {batchConfirm.length} 个失败任务，可能产生费用；
              原任务保持不变，输入已失效或状态已变化的条目会被跳过并给出原因。
            </div>
            <div className="tc-confirm-actions">
              <button className="tc-btn" onClick={() => setBatchConfirm(null)}>返回</button>
              <button className="tc-btn tc-btn-primary" onClick={() => void runBatchRetry()}>
                确认重试（{batchConfirm.length}）
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 结果预览 */}
      {preview && (
        <div className="tc-modal-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) setPreview(null) }}>
          <div className="tc-preview" role="dialog" aria-label="结果预览">
            <header className="tc-preview-head">
                <span>{zhId(preview.result.bizId)} · {FILE_STATUS_LABEL[preview.result.fileStatus]}</span>
              <Tooltip content="关闭预览">
                <button className="tc-icon-btn" aria-label="关闭预览" onClick={() => setPreview(null)}>
                  <Icon name="close" size={16} />
                </button>
              </Tooltip>
            </header>
            <div className="tc-preview-body">
              {preview.error && <p className="tc-empty-text">无法预览：{preview.error}</p>}
              {!preview.error && !preview.url && <p className="tc-empty-text">正在读取结果文件…</p>}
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
  const { row } = detail
  const [expandPrompt, setExpandPrompt] = useState(false)
  const promptItems = detail.input.filter((p) => p.name.includes('提示词'))
  const promptLong = promptItems.some((p) => p.value.length > 140)
  const pendingResults = detail.results.filter((r) => r.fileStatus !== 'downloaded')

  return (
    <>
      {readOnly && (
        <div className="tc-detail-snapshot" role="status">
          所属项目当前不可访问：以下为上次成功读取的<b>任务快照</b>，只读，
          不代表服务商此刻的实时状态；恢复项目位置后可重新查询。
        </div>
      )}
      <section className="tc-detail-sec">
        <h3>任务基本信息</h3>
                <Field label="任务编号">{zhId(row.jobBizId)}</Field>
        <Field label="任务类型">{kindText(row.type)}</Field>
        <Field label="所属项目">
          {row.projectName}
          {row.projectUnavailable ? <span className="tc-sub-warn">项目不可访问</span> : null}
        </Field>
        <Field label="所属资产 / 镜头">{row.content.summary}</Field>
        {row.batch && (
          <Field label="批次">
            <span className="mono">{row.batch.groupId}</span>
            {' · '}第 {row.batch.assetIndex}/{row.batch.assetCount} 个资产
            {' · '}第 {row.batch.index}/{row.batch.countPerAsset} 张
          </Field>
        )}
        <Field label="服务商名称">{row.providerName}</Field>
        <Field label="模型名称">{row.modelName}</Field>
        <Field label="创建时间">{formatExact(row.createdAt)}</Field>
        <Field label="开始时间">{formatExact(row.submittedAt)}</Field>
        <Field label="完成时间">{formatExact(row.finishedAt)}</Field>
      </section>

      <section className="tc-detail-sec">
        <h3>任务状态</h3>
        <Field label="当前状态">
          <span className={`tc-status ${STATUS_CLASS[row.status]}`}>{statusText(row.status)}</span>
        </Field>
        <Field label="最近一次查询时间">{formatExact(detail.lastQueryAt)}</Field>
        <Field label="服务商返回状态">{detail.providerStatus ?? '—'}</Field>
        <Field label="最近状态变化时间">{formatExact(detail.lastStatusChangeAt)}</Field>
        {detail.unknownReason && <Field label="状态未知原因">{detail.unknownReason}</Field>}
        <Field label="服务商任务 ID" mono>{row.providerJobId ?? '—'}</Field>
        {/* 详情操作（U10）：失败重试 / 取消 / 下载，与列表行同一套动作 */}
        <div className="tc-detail-actions">
          {!readOnly && row.status === 'pending' && (
            <button className="tc-btn" disabled={busy} onClick={() => onAction('submit')}>提交任务</button>
          )}
          {!readOnly && (row.status === 'queued' || row.status === 'generating') && row.cancelable && (
            <button className="tc-btn tc-btn-danger" disabled={busy} onClick={() => onAction('cancel')}>取消任务</button>
          )}
          {!readOnly && row.status === 'failed' && (
            <button className="tc-btn tc-btn-primary" disabled={busy} onClick={() => onAction('retry')}>重新提交任务</button>
          )}
          {!readOnly && row.status === 'unknown' && (
            <button className="tc-btn" disabled={busy} onClick={() => onAction('requery')}>重新查询状态</button>
          )}
          {!readOnly && row.status === 'succeeded' && pendingResults.length > 0 && (
            <button className="tc-btn" disabled={busy} onClick={() => onAction('redownload')}>重新下载失败结果</button>
          )}
        </div>
        {row.status === 'failed' && (
          <Field label="失败原因">{detail.error?.message ?? '任务失败，服务商未返回原因。'}</Field>
        )}
      </section>

      <section className="tc-detail-sec">
        <h3>输入信息</h3>
        {detail.input.map((p) => (
          <Field key={p.name} label={p.name}>
            {p.name.includes('提示词') && promptLong && !expandPrompt ? (
              <>
                {p.value.slice(0, 140)}…
                <button className="tc-link" onClick={() => setExpandPrompt(true)}>展开</button>
              </>
            ) : p.name.includes('提示词') && promptLong ? (
              <>
                {p.value}
                <button className="tc-link" onClick={() => setExpandPrompt(false)}>收起</button>
              </>
            ) : (
              p.value
            )}
          </Field>
        ))}
        <p className="tc-detail-note">以上为任务提交时的快照，不读取当前已修改的镜头资料。</p>
      </section>

      <section className="tc-detail-sec">
        <h3>模型与参数</h3>
        {detail.params.map((p) => <Field key={p.name} label={p.name}>{p.value}</Field>)}
      </section>

      <section className="tc-detail-sec">
        <div ref={resultsRef} />
        <h3>任务结果</h3>
        {detail.results.length === 0 && (
          <p className="tc-empty-text">
            {row.status === 'succeeded' ? '任务已成功，结果文件尚未完整保存。' : '暂无结果文件。'}
          </p>
        )}
        {detail.results.map((r) => (
          <div className="tc-result" key={r.bizId}>
            <ResultThumb row={row} result={r} onOpen={() => onPreview(r)} />
            <div className="tc-result-meta">
                      <div className="tc-result-line"><b>{zhId(r.bizId)}</b><span>{r.fileStatusLabel}</span></div>
              <div className="tc-result-line">
                {r.width && r.height ? `${r.width}×${r.height}` : '尺寸未知'}
                {r.duration ? ` · ${r.duration}s` : ''}
              </div>
              {(r.fileStatus !== 'downloaded' || r.bytesDownloaded > 0) && (
                <div className="tc-result-line">
                  已下载 {formatBytes(r.bytesDownloaded)} / 总大小 {formatBytes(r.totalBytes)}
                  {r.totalBytes === null ? '（服务端未声明）' : ''}
                </div>
              )}
              {r.localPath && <div className="tc-result-path" title={r.localPath}>{r.localPath}</div>}
              {r.downloadError && (
                <div className="tc-result-error">
                  {r.errorType === 'disk_full'
                    ? r.downloadError
                    : r.errorType === 'result_expired'
                      ? `结果已过期，无法获取原结果：${r.downloadError}`
                      : `下载失败：${r.downloadError}`}
                </div>
              )}
              {r.errorType === 'disk_full' && (
                <div className="tc-detail-note">
                  磁盘空间不足，下载已暂停；空间恢复后点「重新下载」即可，不需要重新生成。
                </div>
              )}
              <div className="tc-result-actions">
                <button className="tc-link" onClick={() => onPreview(r)}>查看结果</button>
                {row.fileStatus !== null && r.fileStatus !== 'downloaded' && !readOnly && (
                  <button className="tc-link" disabled={busy} onClick={() => onAction('redownload')}>
                    {r.resumable ? '继续下载' : '重新下载'}
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
        {pendingResults.length > 0 && row.status === 'succeeded' && (
          <p className="tc-detail-note">任务已成功，但有 {pendingResults.length} 条结果文件尚未完整保存。</p>
        )}
        <div className="tc-result-actions">
          {row.content.shotBizId && <button className="tc-btn" onClick={onJumpShot}>打开分镜工作台</button>}
          {row.type === 'image' && row.content.assetType && row.content.assetType !== 'shot' && row.content.assetBizId && (
            <button className="tc-btn" onClick={onJumpAsset}>打开资产工作台</button>
          )}
          {/* U10-01：视频任务 → UI-09 对应结果区域 */}
          {row.type === 'video' && row.content.shotBizId && (
            <button className="tc-btn tc-btn-primary" onClick={onJumpVideo}>在分镜工作台查看</button>
          )}
        </div>
      </section>

      <section className="tc-detail-sec">
        <h3>错误信息</h3>
        {detail.error ? (
          <>
            <Field label="错误类型">{jobErrorTypeText(detail.error.errorType)}</Field>
            <Field label="服务商返回错误信息">{detail.error.message ?? '—'}</Field>
            <Field label="错误发生时间">{formatExact(detail.error.at)}</Field>
            <Field label="可恢复性说明">{detail.error.retryable ? '可修正后重新提交' : '需要按错误原因处理后重新提交'}</Field>
          </>
        ) : (
          <p className="tc-empty-text">没有错误信息。</p>
        )}
      </section>

      <section className="tc-detail-sec">
        <h3>操作记录</h3>
        {detail.attempts.length === 0 && <p className="tc-empty-text">还没有操作记录。</p>}
        {detail.attempts.map((a) => (
          <div className="tc-attempt" key={a.id}>
            <span className={`tc-attempt-dot ${a.ok ? 'ok' : 'bad'}`} />
            <span className="tc-attempt-time">{formatExact(a.finishedAt ?? a.startedAt)}</span>
            <span className="tc-attempt-phase">{a.phase}</span>
            <span className="tc-attempt-note">{a.note ?? a.errorType ?? '—'}</span>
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
    <button className="tc-thumb" onClick={onOpen} title={relPath ?? '结果尚未下载'}>
      {src
        ? <img src={src} alt={result.bizId} />
        : <span className="tc-thumb-ph">{error ? '文件缺失' : relPath ? '加载中…' : '未下载'}</span>}
    </button>
  )
}
