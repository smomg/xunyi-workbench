import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AssetReviewStatus,
  ExportAssetType,
  ExportContent,
  ExportFolderNames,
  ExportMaterialRow,
  ExportMaterials,
  ExportNamingMode,
  ExportOtherMediaType,
  ExportPlan,
  ExportPlanAsset,
  ExportProgress,
  ExportProjectDocFormat,
  ExportProjectDocKind,
  ExportRecordDetail,
  ExportRecordRow,
  ExportReport,
  ExportScope,
  ExportStatus,
  ExportVersionMode,
  ExportWarning,
} from '@shared/ipc-contract'
import { DURATION_MISSING_LABEL } from '@shared/shot-rules'
import {
  DEFAULT_EXPORT_FOLDER_NAMES,
  folderNamesError,
} from '@shared/export-naming'
import { EXPORTS_DIR, projectDirOf } from '@shared/project-paths'
import { useProject } from './project-context'
import { useAppState } from './state/app-state'
import { Button, Drawer, EmptyState, Progress, StatusChip } from './ui'
import type { StatusValue } from './ui'
import {
  readExportConfig,
  writeExportConfig,
  type ExportRightConfig,
} from './export-config'
import {
  groupMaterials,
  isSceneSelected,
  sceneKeyOf,
  sceneLabelOf,
  shotIdsByScene,
  shotIdsOfScene,
  shotLabelOf,
  toggleSceneSelection,
  type EpisodeGroup,
} from './export-groups'
import './export-panel.css'

/**
 * UI-12 交付中心。
 *
 * 三栏：左分类（全部 / 图片 / 视频 / 按分集）240 · 中素材列表 · 右导出配置 360。
 * 中栏按分集 / 镜头分组，行显示缩略图、文件名 / 版本、类型、状态与勾选；
 * 默认勾选按 R-015（镜头图=当前采用、镜头视频=已采用、资产图=已采用默认，候选不选）。
 * 右栏：导出范围、内容（图片 / 视频 / 资产参考图）、版本（默认 / 手动）、目录、
 * 预检结果、开始导出。
 * 顶栏右侧「导出记录 / 刷新」；导出记录是 520 抽屉（列表 + 明细 + 打开文件夹）。
 *
 * 规则全在主进程（export.plan / export.run / export.records / export.recordDetail），
 * 界面只传业务 ID，不碰 fs（架构守则 5）；打开文件夹走 `export.openFolder`。
 */

const VERSION_MODES: { mode: ExportVersionMode; label: string }[] = [
  { mode: 'default', label: '默认版本' },
  { mode: 'manual', label: '手动选择' },
]

const SCOPE_LABEL: Record<ExportScope, string> = {
  project: '整个项目',
  episode: '指定分集',
  shots: '选中镜头',
}

const CONTENT_LABEL: Record<ExportContentKey, string> = {
  image: '分镜图片',
  video: '生成视频',
  assets: '资产参考图',
  otherMedia: '其他媒体',
  projectDocs: '项目资料',
}
type ExportContentKey = keyof ExportContent

/** U12-07：项目资料可分别勾选的类型（项目信息随资料固定生成） */
const DOC_KIND_LABEL: Record<ExportProjectDocKind, string> = {
  projectInfo: '项目信息',
  characters: '角色资料',
  scenes: '场景资料',
  props: '道具资料',
  shots: '分镜资料',
  script: '剧本',
}
const DOC_KIND_OPTIONS: ExportProjectDocKind[] = ['script', 'shots', 'characters', 'scenes', 'props']

const DOC_FORMAT_LABEL: Record<ExportProjectDocFormat, string> = {
  markdown: 'Markdown',
  json: 'JSON',
  csvMarkdown: 'CSV + Markdown',
}

/** U12-08：可修改的交付包顶层文件夹名称 */
const FOLDER_FIELDS: { key: keyof ExportFolderNames; label: string }[] = [
  { key: 'info', label: '交付说明' },
  { key: 'shotImage', label: '分镜图片' },
  { key: 'shotVideo', label: '生成视频' },
  { key: 'character', label: '角色参考' },
  { key: 'scene', label: '场景参考' },
  { key: 'prop', label: '道具参考' },
  { key: 'otherMedia', label: '其他素材' },
  { key: 'projectDocs', label: '项目资料' },
]

function contentLabelOf(content: ExportContent): string {
  return (Object.keys(CONTENT_LABEL) as ExportContentKey[])
    .filter((k) => content[k])
    .map((k) => CONTENT_LABEL[k])
    .join(' + ') || '未选择'
}

/** 06 其他素材的类型（§7.8：图片 / 视频 / 音频 / 其他） */
const OTHER_MEDIA_TYPE_LABEL: Record<ExportOtherMediaType, string> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  other: '其他',
}

const REVIEW_LABEL: Record<AssetReviewStatus, string> = {
  candidate: '候选',
  pending_review: '待审核',
  adopted: '已采用',
  rejected: '未采用',
  deleted: '已删除',
}

const REVIEW_CLASS: Record<AssetReviewStatus, string> = {
  candidate: 'c-pending',
  pending_review: 'c-pending',
  adopted: 'c-ok',
  rejected: 'c-missing',
  deleted: 'c-missing',
}

const STATUS_LABEL: Record<ExportStatus, string> = {
  queued: '等待执行',
  running: '进行中',
  done: '完成',
  partial: '部分失败',
  failed: '全部失败',
  interrupted: '已中断',
}

const STATUS_CHIP: Record<ExportStatus, StatusValue> = {
  queued: 'pending',
  running: 'running',
  done: 'success',
  partial: 'warning',
  failed: 'failed',
  interrupted: 'cancelled',
}

/** 交付记录状态筛选（U12-11 / UI-12 §13.3 六态） */
const RECORD_STATUS_FILTERS: { value: 'all' | ExportStatus; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'queued', label: STATUS_LABEL.queued },
  { value: 'running', label: STATUS_LABEL.running },
  { value: 'done', label: STATUS_LABEL.done },
  { value: 'partial', label: STATUS_LABEL.partial },
  { value: 'failed', label: STATUS_LABEL.failed },
  { value: 'interrupted', label: STATUS_LABEL.interrupted },
]

/** 进度阶段（U12-01）：只描述当前在做什么，不估算百分比 */
const PHASE_LABEL: Record<ExportProgress['phase'], string> = {
  prepare: '准备交付目录',
  copy: '正在复制素材',
  manifest: '正在写清单与说明',
  done: '交付完成',
}

const NAMING_LABEL: Record<ExportNamingMode, string> = {
  unified: '统一交付命名',
  original: '保留原始文件名',
}

const WARN_LABEL: Record<ExportWarning['kind'], string> = {
  unaudited: '未审核',
  noDefault: '未采用/无默认',
  missingFile: '文件缺失',
  nonDefault: '版本非默认',
  assetMissing: '资产参考图缺失',
  nameConflict: '文件名冲突',
}

/** 阻止级预检问题（源文件缺失 / 目录不可写 / 空间不足 / 镜头时长待补） */
const ISSUE_LABEL: Record<'missingFile' | 'dirNotWritable' | 'noSpace' | 'durationMissing', string> = {
  missingFile: '源文件缺失',
  dirNotWritable: '目录不可写',
  noSpace: '空间不足',
  durationMissing: '待补时长',
}

const WARN_CLASS: Record<ExportWarning['kind'], string> = {
  unaudited: 'c-pending',
  noDefault: 'c-orphan',
  missingFile: 'c-missing',
  nonDefault: 'c-pending',
  assetMissing: 'c-orphan',
  nameConflict: 'c-pending',
}

const ASSET_TYPE_LABEL: Record<Exclude<ExportAssetType, 'shot'>, string> = {
  character: '角色',
  scene: '场景',
  prop: '道具',
}

/** 与 `system.openPath` 的「没有 shell」提示一致；用于区分环境不支持与路径真的打不开 */
const OPEN_PATH_UNSUPPORTED = '当前环境不支持打开文件夹'

/** 左侧分类；episode 时范围 = 这一集 */
type Category =
  | { kind: 'all' }
  | { kind: 'image' }
  | { kind: 'video' }
  | { kind: 'episode'; episodeBizId: string }

/** 中栏分组（项目 → 集 → 场 → 镜头，U12-04） */
type MaterialEpisodeGroup = EpisodeGroup<ExportMaterialRow>

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 交付包内文件名（destRelPath 的最后一段），与打包结果一致 */
function basenameOf(relPath: string): string {
  const parts = String(relPath ?? '').split('/')
  return parts[parts.length - 1] || ''
}

function formatTime(ts: number | null): string {
  if (!ts) return '—'
  try {
    return new Date(ts).toLocaleString()
  } catch {
    return String(ts)
  }
}

function formatSize(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return '—'
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

/** 预检汇总用：0 字节显示 0 B；null / 非数显示未知（不假装计算完成） */
function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '未知'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function epLabel(n: number): string {
  return `EP${pad2(n)}`
}

function shortHash(hash: string | null): string {
  if (!hash) return '—'
  return hash.length > 16 ? `${hash.slice(0, 16)}…` : hash
}

// ---------- §8.4 预计目录结构（预检结果 → 树） ----------

interface TreeDir {
  name: string
  dirs: Map<string, TreeDir>
  files: string[]
}

function newTreeDir(name: string): TreeDir {
  return { name, dirs: new Map(), files: [] }
}

function addTreePath(root: TreeDir, relPath: string): void {
  const parts = relPath.split('/').filter(Boolean)
  if (parts.length === 0) return
  let node = root
  for (const dir of parts.slice(0, -1)) {
    let next = node.dirs.get(dir)
    if (!next) {
      next = newTreeDir(dir)
      node.dirs.set(dir, next)
    }
    node = next
  }
  node.files.push(parts[parts.length - 1])
}

function renderTree(node: TreeDir, prefix: string, isLast: boolean, out: string[]): void {
  out.push(`${prefix}${isLast ? '└─ ' : '├─ '}${node.name}/`)
  const nextPrefix = `${prefix}${isLast ? '   ' : '│  '}`
  const entries: (TreeDir | string)[] = [
    ...[...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name)),
    ...[...node.files].sort((a, b) => a.localeCompare(b)),
  ]
  entries.forEach((entry, i) => {
    const last = i === entries.length - 1
    if (typeof entry === 'string') out.push(`${nextPrefix}${last ? '└─ ' : '├─ '}${entry}`)
    else renderTree(entry, nextPrefix, last, out)
  })
}

/** 交付包预计目录结构（只展示本次有内容的目录；00 始终有说明与清单） */
function planTreeText(plan: ExportPlan): string {
  const root = newTreeDir(plan.packageName)
  addTreePath(root, '00_交付说明/README.md')
  addTreePath(root, '00_交付说明/交付清单.csv')
  for (const item of plan.items) addTreePath(root, item.destRelPath)
  for (const media of plan.otherMedia) addTreePath(root, `06_其他素材/${media.fileName}`)
  for (const doc of plan.projectDocs) addTreePath(root, `07_项目资料/${doc.destRelPath}`)
  const out = [`${plan.packageName}/`]
  const top = [...root.dirs.values()].sort((a, b) => a.name.localeCompare(b.name))
  top.forEach((dir, i) => renderTree(dir, '', i === top.length - 1, out))
  return out.join('\n')
}

export default function ExportPanel(): React.JSX.Element {
  const { root } = useProject()
  // U15-01：导出失败 / 部分失败是持续通知，切页不消失（同类合并）
  const { notifySticky } = useAppState()
  const [category, setCategory] = useState<Category>({ kind: 'all' })
  const [scope, setScope] = useState<ExportScope>('project')
  const [episodeBizId, setEpisodeBizId] = useState('')
  /** 手动勾选的镜头（shotBizId）；非空时导出范围 = 选中镜头 */
  const [selectedShots, setSelectedShots] = useState<string[]>([])
  const [includeImage, setIncludeImage] = useState(true)
  const [includeVideo, setIncludeVideo] = useState(true)
  const [includeAssetRefs, setIncludeAssetRefs] = useState(true)
  const [includeOtherMedia, setIncludeOtherMedia] = useState(false)
  const [includeProjectDocs, setIncludeProjectDocs] = useState(false)
  /** U12-07：资料类型 / 格式（默认 Markdown；勾选后写入交付记录） */
  const [docKinds, setDocKinds] = useState<ExportProjectDocKind[]>(
    ['characters', 'scenes', 'props', 'shots', 'script'],
  )
  const [docFormat, setDocFormat] = useState<ExportProjectDocFormat>('markdown')
  /** U12-08：交付包顶层文件夹名称（用户可改；只影响本次交付） */
  const [folderNames, setFolderNames] = useState<ExportFolderNames>({ ...DEFAULT_EXPORT_FOLDER_NAMES })
  const [foldersOpen, setFoldersOpen] = useState(false)
  const [folderError, setFolderError] = useState<string | null>(null)
  const [otherMediaIds, setOtherMediaIds] = useState<string[]>([])
  /** U12-16：其他媒体筛选：名称 / 类型 / 来源 */
  const [otherFilterName, setOtherFilterName] = useState('')
  const [otherFilterType, setOtherFilterType] = useState<'all' | ExportOtherMediaType>('all')
  const [otherFilterSource, setOtherFilterSource] = useState<'all' | 'imported' | 'generated'>('all')
  const [packageName, setPackageName] = useState('')
  const [versionMode, setVersionMode] = useState<ExportVersionMode>('default')
  /** 文件命名规则（U12-03）：统一交付命名 / 保留原始文件名 */
  const [namingMode, setNamingMode] = useState<ExportNamingMode>('unified')
  const [manualVersions, setManualVersions] = useState<string[]>([])
  const [materials, setMaterials] = useState<ExportMaterials | null>(null)
  const [targetDir, setTargetDir] = useState('')
  const [plan, setPlan] = useState<ExportPlan | null>(null)
  /**
   * U12-08：实时预计目录结构。选择变化时防抖调用只读的 export.plan（不落库、不复制），
   * 与正式预检用同一套规则，避免界面自己写一套「猜目录」逻辑。
   */
  const [previewPlan, setPreviewPlan] = useState<ExportPlan | null>(null)
  const [previewBusy, setPreviewBusy] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [report, setReport] = useState<ExportReport | null>(null)
  /** 复制进度（U12-01）：只来自主进程事件；null = 还没收到事件（不伪造百分比） */
  const [progress, setProgress] = useState<ExportProgress | null>(null)
  /** 续跑中断记录后，结果卡提示来源 */
  const [resumedFromId, setResumedFromId] = useState<number | null>(null)
  const [records, setRecords] = useState<ExportRecordRow[]>([])
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [activeRecordId, setActiveRecordId] = useState<number | null>(null)
  const [detail, setDetail] = useState<ExportRecordDetail | null>(null)
  const [recordFilter, setRecordFilter] = useState<'all' | ExportStatus>('all')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** 警告允许用户确认后继续（UI-12 §8.6 / §10）；有警告时必须显式勾选 */
  const [ackWarnings, setAckWarnings] = useState(false)
  /** 再次交付：来自哪条历史记录（只影响「不覆盖历史包」与轨迹，不直接导出） */
  const [redeliverFromId, setRedeliverFromId] = useState<number | null>(null)
  /** 图片缩略图缓存（relPath → data URL）；视频不取缩略图，只显示占位 + 时长 */
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [thumbTried, setThumbTried] = useState<Record<string, boolean>>({})
  const [openError, setOpenError] = useState<string | null>(null)
  const [drawerOpenError, setDrawerOpenError] = useState<string | null>(null)
  /** root 切换时先别把旧配置写进新项目（U12-12） */
  const skipConfigSaveRef = useRef(false)

  const loadMaterials = useCallback(async (): Promise<void> => {
    const r = root.trim()
    if (!r) {
      setMaterials(null)
      return
    }
    try {
      // 命名规则 + 文件夹名称决定列表预览的交付路径（与主进程同一套函数）
      const m = await window.api.query('export.materials', {
        root: r,
        namingMode,
        folderNames,
      })
      setMaterials(m)
      setPackageName((prev) => (prev.trim() ? prev : m.defaultPackageName))
    } catch (e) {
      setMaterials(null)
      setError(errText(e))
    }
  }, [root, namingMode, folderNames])

  const loadRecords = useCallback(async (): Promise<ExportRecordRow[]> => {
    const r = root.trim()
    if (!r) {
      setRecords([])
      return []
    }
    try {
      const rows = await window.api.cmd('export.records', { root: r })
      setRecords(rows)
      return rows
    } catch (e) {
      setRecords([])
      setError(errText(e))
      return []
    }
  }, [root])

  useEffect(() => { void loadMaterials() }, [loadMaterials])
  useEffect(() => { void loadRecords() }, [loadRecords])

  // U12-01：主进程按真实完成数量推 `export.progress`；这里只接收、只画进度条。
  // 收不到事件时进度区显示「导出中」不确定动画（不伪造百分比）。
  useEffect(() => {
    const r = root.trim()
    return window.api.on((msg) => {
      if (msg.name !== 'export.progress') return
      const p = msg.payload as ExportProgress | null
      if (!p || typeof p !== 'object') return
      if (r && p.root !== r) return
      setProgress(p)
    })
  }, [root])

  // 换工程：旧选择、旧检查结果、旧记录全部作废；右栏配置按项目恢复（U12-12 / §17）
  useEffect(() => {
    const saved: ExportRightConfig = readExportConfig(localStorage, root)
    skipConfigSaveRef.current = true
    setCategory({ kind: 'all' })
    setScope(saved.scope)
    setEpisodeBizId(saved.episodeBizId)
    setSelectedShots(saved.shotBizIds)
    setIncludeImage(saved.content.image)
    setIncludeVideo(saved.content.video)
    setIncludeAssetRefs(saved.content.assets)
    setIncludeOtherMedia(saved.content.otherMedia)
    setIncludeProjectDocs(saved.content.projectDocs)
    setOtherMediaIds(saved.otherMediaIds)
    setDocKinds(saved.projectDocKinds)
    setDocFormat(saved.projectDocFormat)
    setFolderNames(saved.folderNames)
    setFolderError(null)
    setFoldersOpen(false)
    setPreviewPlan(null)
    setPreviewBusy(false)
    setPreviewError(null)
    setPackageName('')
    setVersionMode(saved.versionMode)
    setNamingMode(saved.namingMode)
    setManualVersions([])
    setMaterials(null)
    // 交付父目录：保存过的优先；没保存过默认落在项目内 `exports/`（用户仍可改）
    setTargetDir(saved.targetDir.trim() || projectDirOf(root, EXPORTS_DIR))
    setPlan(null)
    setReport(null)
    setProgress(null)
    setResumedFromId(null)
    setRecords([])
    setDrawerOpen(false)
    setActiveRecordId(null)
    setDetail(null)
    setRecordFilter('all')
    setBusy(null)
    setError(null)
    setNotice(null)
    setAckWarnings(false)
    setRedeliverFromId(null)
    setThumbs({})
    setThumbTried({})
    setOpenError(null)
    setDrawerOpenError(null)
  }, [root])

  // U12-08：选择变化时实时推算预计目录结构（防抖，只读；不落库、不复制）
  useEffect(() => {
    const r = root.trim()
    if (!r) {
      setPreviewPlan(null)
      setPreviewError(null)
      return
    }
    if (!includeImage && !includeVideo && !includeAssetRefs && !includeOtherMedia && !includeProjectDocs) {
      setPreviewPlan(null)
      setPreviewError(null)
      return
    }
    let alive = true
    setPreviewBusy(true)
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const p = await window.api.cmd('export.plan', {
            root: r,
            scope,
            selection: content,
            versionMode,
            namingMode,
            folderNames,
            projectDocKinds: docKinds,
            projectDocFormat: docFormat,
            ...(scope === 'episode' ? { episodeBizId } : {}),
            ...(scope === 'shots' ? { shotBizIds: selectedShots } : {}),
            ...(versionMode === 'manual' ? { manualVersions } : {}),
            ...(includeOtherMedia && otherMediaIds.length > 0 ? { otherMediaIds } : {}),
            ...(packageName.trim() ? { packageName: packageName.trim() } : {}),
          })
          if (!alive) return
          setPreviewPlan(p)
          setPreviewError(null)
        } catch (e) {
          if (!alive) return
          setPreviewPlan(null)
          setPreviewError(errText(e))
        } finally {
          if (alive) setPreviewBusy(false)
        }
      })()
    }, 300)
    return () => {
      alive = false
      window.clearTimeout(timer)
      setPreviewBusy(false)
    }
  }, [
    root, scope, episodeBizId, selectedShots, includeImage, includeVideo,
    includeAssetRefs, includeOtherMedia, includeProjectDocs, versionMode,
    namingMode, folderNames, docKinds, docFormat, otherMediaIds, packageName,
  ])
  // 根切换时 root effect 会先置 skip，避免把上一个项目的配置写进新项目。
  useEffect(() => {
    if (!root.trim()) return
    if (skipConfigSaveRef.current) {
      skipConfigSaveRef.current = false
      return
    }
    writeExportConfig(localStorage, root, {
      scope,
      episodeBizId,
      shotBizIds: selectedShots,
      content,
      versionMode,
      namingMode: namingMode,
      folderNames,
      projectDocKinds: docKinds,
      projectDocFormat: docFormat,
      targetDir,
      otherMediaIds,
    })
  }, [
    root, scope, episodeBizId, selectedShots, includeImage, includeVideo,
    includeAssetRefs, includeOtherMedia, includeProjectDocs, versionMode,
    namingMode, folderNames, docKinds, docFormat, targetDir, otherMediaIds,
  ])

  const episodes = materials?.episodes ?? []
  const counts = materials?.counts ?? {
    all: 0, images: 0, videos: 0, adopted: 0, defaultVersions: 0, pending: 0,
    assets: 0, otherMedia: 0,
  }
  const allItems = materials?.items ?? []
  const otherMediaCandidates = materials?.otherMedia ?? []
  /** U12-16：按名称 / 类型 / 来源筛选其他媒体（勾选状态不受筛选影响） */
  const visibleOtherMedia = useMemo(() => {
    const keyword = otherFilterName.trim().toLowerCase()
    return otherMediaCandidates.filter((m) => (
      (otherFilterType === 'all' || m.mediaType === otherFilterType)
      && (otherFilterSource === 'all' || m.sourceType === otherFilterSource)
      && (!keyword || m.fileName.toLowerCase().includes(keyword))
    ))
  }, [otherMediaCandidates, otherFilterName, otherFilterType, otherFilterSource])

  const hasShotSelection = selectedShots.length > 0
  const scopeName = scope === 'shots'
    ? `已选 ${selectedShots.length} 个镜头`
    : scope === 'episode'
      ? epLabel(episodes.find((e) => e.episodeBizId === episodeBizId)?.episodeNumber ?? 0)
      : '整个项目'

  /** 五类内容勾选；全 false = 一项都没勾 */
  const content: ExportContent = {
    image: includeImage,
    video: includeVideo,
    assets: includeAssetRefs,
    otherMedia: includeOtherMedia,
    projectDocs: includeProjectDocs,
  }
  const hasContent = includeImage || includeVideo || includeAssetRefs
    || includeOtherMedia || includeProjectDocs

  /** 交付记录六态筛选（U12-11）：计数来自真实记录，不伪造 0 状态 */
  const recordCounts = useMemo(() => {
    const counts: Record<'all' | ExportStatus, number> = {
      all: records.length, queued: 0, running: 0, done: 0, partial: 0, failed: 0, interrupted: 0,
    }
    for (const r of records) counts[r.status] += 1
    return counts
  }, [records])
  const filteredRecords = useMemo(
    () => (recordFilter === 'all' ? records : records.filter((r) => r.status === recordFilter)),
    [records, recordFilter],
  )
  const interruptedRecords = useMemo(
    () => records.filter((r) => r.status === 'interrupted'),
    [records],
  )


  const visibleItems = useMemo(() => {
    let list = allItems.filter((i) => i.assetType === 'shot')
    if (category.kind === 'image') list = list.filter((i) => i.mediaKind === 'image')
    if (category.kind === 'video') list = list.filter((i) => i.mediaKind === 'video')
    if (category.kind === 'episode') {
      list = list.filter((i) => i.episodeBizId === category.episodeBizId)
    }
    return list
  }, [allItems, category])

  const sortedItems = useMemo(
    () => [...visibleItems].sort(
      (a, b) =>
        a.episodeNumber - b.episodeNumber
        || a.shotNumber - b.shotNumber
        || a.mediaKind.localeCompare(b.mediaKind)
        || a.versionNo - b.versionNo,
    ),
    [visibleItems],
  )

  // 中栏：项目 → 集 → 场 → 镜头（U12-04）；场次节点按 sceneNumber 归组
  const groups = useMemo((): MaterialEpisodeGroup[] => (
    groupMaterials(sortedItems, (episodeBizId) => (
      episodes.find((e) => e.episodeBizId === episodeBizId)?.title ?? null
    ))
  ), [sortedItems, episodes])

  const assetGroups = useMemo((): ExportPlanAsset[] => {
    const assets = materials?.assets
    if (!assets || category.kind === 'video') return []
    return [...assets.character, ...assets.scene, ...assets.prop]
  }, [materials, category])

  /**
   * 整场勾选的镜头集合按**全部素材行**算（不受当前分类筛选影响）：
   * 选「第01场」= 该场所有镜头，即使列表正按「图片」筛也一样。
   */
  const sceneShotIds = useMemo(() => shotIdsByScene(allItems), [allItems])

  const versionNoByBiz = useMemo(
    () => new Map(allItems.map((i) => [i.versionBizId, i.versionNo])),
    [allItems],
  )

  const adoptedCount = allItems.filter((i) => i.reviewStatus === 'adopted').length

  // 图片缩略图懒加载（只取当前列表里的图片；失败记一笔，避免反复重试）
  useEffect(() => {
    const r = root.trim()
    if (!r) return
    const todo = [...new Set(
      [...sortedItems, ...assetGroups.flatMap((g) => g.materials)]
        .filter((i) => i.mediaKind === 'image')
        .map((i) => i.relPath),
    )].filter((p) => !thumbs[p] && !thumbTried[p])
    if (todo.length === 0) return
    let alive = true
    void (async () => {
      const add: Record<string, string> = {}
      for (const relPath of todo) {
        try {
          const res = await window.api.query('media.thumb', { root: r, relPath, width: 128 })
          add[relPath] = res.dataUrl
        } catch {
          // 单张失败不影响其他行（明细行仍显示文件名）
        }
      }
      if (!alive) return
      setThumbs((prev) => ({ ...prev, ...add }))
      setThumbTried((prev) => {
        const next = { ...prev }
        for (const p of todo) next[p] = true
        return next
      })
    })()
    return () => { alive = false }
  }, [sortedItems, assetGroups, root, thumbs, thumbTried])

  function categoryName(c: Category): string {
    if (c.kind === 'all') return '全部素材'
    if (c.kind === 'image') return '图片'
    if (c.kind === 'video') return '视频'
    const ep = episodes.find((e) => e.episodeBizId === c.episodeBizId)
    return ep ? epLabel(ep.episodeNumber) : c.episodeBizId
  }

  function invalidate(): void {
    setPlan(null)
    setReport(null)
    setError(null)
    setNotice(null)
    setAckWarnings(false)
  }

  function pickCategory(next: Category): void {
    setManualVersions([])
    setSelectedShots([])
    setCategory(next)
    if (next.kind === 'episode') {
      setScope('episode')
      setEpisodeBizId(next.episodeBizId)
    } else {
      setScope('project')
      setEpisodeBizId('')
    }
    invalidate()
  }

  function pickScope(next: ExportScope): void {
    setError(null)
    if (next === 'episode' && episodes.length === 0) {
      setError('还没有分集，无法按分集导出')
      return
    }
    if (next === 'shots' && selectedShots.length === 0) {
      setError('先在中间列表勾选镜头（「选这一镜」），再选「选中镜头」')
      return
    }
    if (next === 'episode' && !episodeBizId) {
      setEpisodeBizId(episodes[0]?.episodeBizId ?? '')
    }
    setScope(next)
    invalidate()
  }

  function toggleContent(kind: ExportContentKey): void {
    if (kind === 'image') setIncludeImage((v) => !v)
    else if (kind === 'video') setIncludeVideo((v) => !v)
    else if (kind === 'assets') setIncludeAssetRefs((v) => !v)
    else if (kind === 'otherMedia') setIncludeOtherMedia((v) => !v)
    else setIncludeProjectDocs((v) => !v)
    invalidate()
  }

  function toggleOtherMedia(fileBizId: string): void {
    setOtherMediaIds((prev) => (prev.includes(fileBizId)
      ? prev.filter((x) => x !== fileBizId)
      : [...prev, fileBizId]))
    invalidate()
  }

  /** U12-07：资料类型单独勾选（项目信息固定生成，不在这里） */
  function toggleDocKind(kind: ExportProjectDocKind): void {
    if (kind === 'projectInfo') return
    setDocKinds((prev) => (prev.includes(kind)
      ? prev.filter((x) => x !== kind)
      : [...prev, kind]))
    invalidate()
  }

  /** U12-08：修改一个顶层文件夹名称；非法值先本地提示，预检时后端还会再校验 */
  function patchFolderName(key: keyof ExportFolderNames, value: string): void {
    setFolderNames((prev) => {
      const next = { ...prev, [key]: value }
      const err = folderNamesError(next)
      setFolderError(err)
      return next
    })
    invalidate()
  }

  function resetFolderNames(): void {
    setFolderNames({ ...DEFAULT_EXPORT_FOLDER_NAMES })
    setFolderError(null)
    invalidate()
  }

  function pickVersionMode(mode: ExportVersionMode): void {
    setVersionMode(mode)
    setManualVersions([])
    invalidate()
  }

  function toggleManual(versionBizId: string): void {
    setManualVersions((prev) => (prev.includes(versionBizId)
      ? prev.filter((x) => x !== versionBizId)
      : [...prev, versionBizId]))
    invalidate()
  }

  /** 勾选 / 取消一个镜头；非空即把导出范围切到「选中镜头」 */
  function toggleShot(shotBizId: string): void {
    const next = selectedShots.includes(shotBizId)
      ? selectedShots.filter((x) => x !== shotBizId)
      : [...selectedShots, shotBizId]
    setSelectedShots(next)
    setScope(next.length > 0 ? 'shots' : category.kind === 'episode' ? 'episode' : 'project')
    invalidate()
  }

  function clearShotSelection(): void {
    setSelectedShots([])
    setScope(category.kind === 'episode' ? 'episode' : 'project')
    invalidate()
  }

  /** 整场勾选 / 取消（U12-04）：把该场下所有镜头并入「选中镜头」，与既有范围兼容 */
  function toggleScene(ids: string[], on: boolean): void {
    const next = toggleSceneSelection(selectedShots, ids, on)
    setSelectedShots(next)
    setScope(next.length > 0 ? 'shots' : category.kind === 'episode' ? 'episode' : 'project')
    invalidate()
  }

  /** 命名规则（U12-03）：改规则后重新取中间列表，让预览文件名与交付包一致 */
  function pickNamingMode(mode: ExportNamingMode): void {
    setNamingMode(mode)
    invalidate()
  }

  function durationText(seconds: number | null): string {
    // 硬约束 1：缺时长不是 0 秒，也不是「未知」，是待补 —— 交付前会被拦
    if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return DURATION_MISSING_LABEL
    return `${seconds.toFixed(1)}s`
  }

  function inputVersionLabel(item: ExportMaterialRow): string {
    if (!item.inputMediaVersionBizId) return '未记录'
    const no = versionNoByBiz.get(item.inputMediaVersionBizId)
    return no ? `V${pad2(no)}` : item.inputMediaVersionBizId
  }

  function baseReq(): {
    root: string
    scope: ExportScope
    selection: ExportContent
    versionMode: ExportVersionMode
    namingMode: ExportNamingMode
    folderNames: ExportFolderNames
    projectDocKinds: ExportProjectDocKind[]
    projectDocFormat: ExportProjectDocFormat
    episodeBizId?: string
    shotBizIds?: string[]
    manualVersions?: string[]
    otherMediaIds?: string[]
    packageName?: string
    targetDir?: string
  } {
    if (!hasContent) {
      throw new Error('内容至少勾选一项（图片 / 视频 / 资产参考图 / 其他媒体 / 项目资料）')
    }
    const dir = targetDir.trim()
    const name = packageName.trim()
    return {
      root: root.trim(),
      scope,
      selection: content,
      versionMode,
      namingMode,
      folderNames,
      projectDocKinds: docKinds,
      projectDocFormat: docFormat,
      ...(scope === 'episode' ? { episodeBizId } : {}),
      ...(scope === 'shots' ? { shotBizIds: selectedShots } : {}),
      ...(versionMode === 'manual' ? { manualVersions } : {}),
      ...(includeOtherMedia && otherMediaIds.length > 0 ? { otherMediaIds } : {}),
      ...(name ? { packageName: name } : {}),
      ...(dir ? { targetDir: dir } : {}),
    }
  }

  function validate(): boolean {
    if (!root.trim()) {
      setError('先选一个工程')
      return false
    }
    if (!hasContent) {
      setError('内容至少勾选一项（图片 / 视频 / 资产参考图 / 其他媒体 / 项目资料）')
      return false
    }
    if (!packageName.trim()) {
      setError('交付名称不能为空')
      return false
    }
    if (packageName.trim() !== packageName || /[<>:"/\\|?*\u0000-\u001F]/.test(packageName)) {
      setError('交付名称含非法字符或首尾空格（\\ / : * ? " < > |）')
      return false
    }
    if (scope === 'episode' && !episodeBizId) {
      setError('导出范围是「指定分集」，但没有选择分集')
      return false
    }
    if (scope === 'shots' && selectedShots.length === 0) {
      setError('导出范围是「选中镜头」，但没有选择镜头')
      return false
    }
    if (versionMode === 'manual' && (content.image || content.video || content.assets)
      && manualVersions.length === 0) {
      setError('手动选择模式下至少勾一个已采用（adopted）版本')
      return false
    }
    const folderErr = folderNamesError(folderNames)
    if (folderErr) {
      setFolderError(folderErr)
      setError(folderErr)
      return false
    }
    setFolderError(null)
    if (includeProjectDocs && docKinds.length === 0) {
      setError('勾选项目资料后至少选择一种资料类型（剧本 / 分镜 / 角色 / 场景 / 道具）')
      return false
    }
    return true
  }

  async function pickTargetDir(): Promise<void> {
    setError(null)
    setNotice(null)
    try {
      const defaultPath = targetDir.trim() || projectDirOf(root, EXPORTS_DIR)
      const r = await window.api.cmd('system.pickDirectory', {
        title: '选择交付目录',
        ...(defaultPath ? { defaultPath } : {}),
      })
      if (!r.path) {
        setNotice('已取消选择导出目录')
        return
      }
      setTargetDir(r.path)
      setPlan(null)
      setReport(null)
    } catch (e) {
      setError(errText(e))
    }
  }

  async function onPlan(): Promise<void> {
    if (!validate()) return
    setBusy('plan')
    setError(null)
    setNotice(null)
    try {
      const p = await window.api.cmd('export.plan', baseReq())
      setPlan(p)
      setReport(null)
      setAckWarnings(false)
      const sizeText = formatBytes(p.totalBytes)
      const freeText = p.freeBytes === null ? '剩余空间未知' : `剩余 ${formatBytes(p.freeBytes)}`
      setNotice(
        `预检完成：计划交付 ${p.stats.items} 个文件 · 约 ${sizeText}（${freeText}）`
        + ` · ${p.errors.length} 个阻止项 / ${p.warnings.length} 条警告`,
      )
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function onRun(): Promise<void> {
    if (!validate()) return
    if (!targetDir.trim()) {
      setError('先选一个导出目录')
      return
    }
    if (!plan) {
      setError('参数改过了，请先预检再导出')
      return
    }
    if (plan.errors.length > 0) {
      setError(`预检有 ${plan.errors.length} 个阻止项，先解决再导出：${plan.errors[0]?.message ?? ''}`)
      return
    }
    if (plan.warnings.length > 0 && !ackWarnings) {
      setError('预检有警告，请先勾选「已了解警告，继续导出」再导出')
      return
    }
    setBusy('run')
    setError(null)
    setNotice(null)
    setProgress(null)
    setResumedFromId(null)
    try {
      const r = await window.api.cmd('export.run', {
        ...baseReq(),
        targetDir: targetDir.trim(),
        ...(redeliverFromId !== null ? { fromExportId: redeliverFromId } : {}),
      })
      setReport(r)
      setPlan(null)
      setRedeliverFromId(null)
      setAckWarnings(false)
      setOpenError(null)
      setNotice(
        `交付完成：成功 ${r.succeeded} · 失败 ${r.failed} · 跳过 ${r.skipped}`
        + (r.reused > 0 ? ` · 复用已有相同文件 ${r.reused}` : ''),
      )
      if (r.failed > 0) {
        notifySticky(
          `导出部分失败：${r.failed} / ${r.total} 个文件未交付（成功 ${r.succeeded}、跳过 ${r.skipped}），可打开失败明细重试`,
          'warning',
          { mergeKey: 'export-failure' },
        )
      }
      await loadRecords()
    } catch (e) {
      const text = errText(e)
      setError(text)
      notifySticky(`导出失败：${text}`, 'bad', { mergeKey: 'export-failure' })
    } finally {
      setBusy(null)
      setProgress(null)
    }
  }

  /**
   * 续跑已中断的交付（U12-02）：写回原交付目录；
   * 已有同哈希文件跳过、内容不同加唯一后缀，不覆盖。
   */
  async function resumeDelivery(record: ExportRecordRow): Promise<void> {
    const r = root.trim()
    if (!r) { setError('先选一个工程'); return }
    setBusy('resume')
    setError(null)
    setNotice(null)
    setProgress(null)
    try {
      const rep = await window.api.cmd('export.run', { root: r, resumeExportId: record.id })
      setReport(rep)
      setResumedFromId(record.id)
      setPlan(null)
      setOpenError(null)
      setNotice(
        `续跑完成：成功 ${rep.succeeded} · 复用已有相同文件 ${rep.reused} · 仍失败 ${rep.failed}`
        + ` · 跳过 ${rep.skipped}（原记录保持「已中断」，本次是新记录）`,
      )
      if (rep.failed > 0) {
        notifySticky(
          `续跑交付仍有 ${rep.failed} 个文件失败，可在失败明细里只重试失败项`,
          'warning',
          { mergeKey: 'export-failure' },
        )
      }
      await loadRecords()
    } catch (e) {
      const text = errText(e)
      setError(text)
      notifySticky(`续跑交付失败：${text}`, 'bad', { mergeKey: 'export-failure' })
    } finally {
      setBusy(null)
      setProgress(null)
    }
  }

  /** 部分失败后只重试失败项：写回同一交付目录，已成功文件不覆盖 */
  async function retryFailed(exportId: number): Promise<void> {
    const r = root.trim()
    if (!r) { setError('先选一个工程'); return }
    setBusy('retry')
    setError(null)
    setNotice(null)
    setProgress(null)
    setResumedFromId(null)
    try {
      const report2 = await window.api.cmd('export.run', {
        root: r,
        fromExportId: exportId,
        retryFailedOnly: true,
      })
      setReport(report2)
      setPlan(null)
      setOpenError(null)
      setNotice(
        `只重试失败项完成：成功 ${report2.succeeded} · 仍失败 ${report2.failed} · 跳过 ${report2.skipped}`
        + (report2.reused > 0 ? ` · 复用已有相同文件 ${report2.reused}` : '')
        + '（写回同一交付目录，已成功文件未覆盖）',
      )
      if (report2.failed > 0) {
        notifySticky(
          `只重试失败项：仍有 ${report2.failed} 个文件未交付`,
          'warning',
          { mergeKey: 'export-failure' },
        )
      }
      await loadRecords()
    } catch (e) {
      const text = errText(e)
      setError(text)
      notifySticky(`只重试失败项失败：${text}`, 'bad', { mergeKey: 'export-failure' })
    } finally {
      setBusy(null)
      setProgress(null)
    }
  }

  /** 再次交付：只载入历史配置（包名 / 范围 / 内容 / 版本选择），不直接导出 */
  async function loadRerun(record: ExportRecordRow, known?: ExportRecordDetail | null): Promise<void> {
    setDrawerOpenError(null)
    try {
      const d = known ?? await window.api.cmd('export.recordDetail', {
        root: root.trim(),
        exportId: record.id,
      })
      const r = d.rerun
      // 老记录可能没存范围明细：缺分集 / 镜头时退回「整个项目」，避免还原出一个空选择
      const restoredScope = (r.scope === 'episode' && !r.episodeBizId)
        || (r.scope === 'shots' && r.shotBizIds.length === 0)
        ? 'project'
        : r.scope
      setScope(restoredScope)
      setEpisodeBizId(r.episodeBizId ?? '')
      setSelectedShots(r.shotBizIds)
      setIncludeImage(r.content.image)
      setIncludeVideo(r.content.video)
      setIncludeAssetRefs(r.content.assets)
      setIncludeOtherMedia(r.content.otherMedia)
      setIncludeProjectDocs(r.content.projectDocs)
      setOtherMediaIds(r.otherMediaIds)
      setVersionMode(r.versionMode)
      setNamingMode(r.namingMode)
      setFolderNames({ ...r.folderNames })
      setFolderError(null)
      setDocKinds(r.projectDocKinds)
      setDocFormat(r.projectDocFormat)
      setManualVersions(r.manualVersions)
      setPackageName(r.packageName)
      setTargetDir(r.targetDir)
      setRedeliverFromId(record.id)
      setResumedFromId(null)
      setPlan(null)
      setReport(null)
      setAckWarnings(false)
      setError(null)
      setDrawerOpen(false)
      setOpenError(null)
      setNotice(
        `已载入「${r.packageName}」的交付配置（不直接导出）：请先预检、确认后再导出；`
        + '同名包目录会自动换新（-2），不覆盖历史交付包。',
      )
    } catch (e) {
      setDrawerOpenError(errText(e))
    }
  }

  async function openFolder(path: string, where: 'result' | 'drawer'): Promise<void> {
    const setMsg = where === 'result' ? setOpenError : setDrawerOpenError
    setMsg(null)
    try {
      const r = await window.api.cmd('export.openFolder', { path })
      if (r.ok) {
        setNotice('已在资源管理器里打开交付目录')
        return
      }
      setMsg(r.error ?? '打开文件夹失败')
      if (where === 'result' && r.error === OPEN_PATH_UNSUPPORTED) {
        setNotice('当前环境不支持打开文件夹（web / 测试台没有 shell）')
      }
    } catch (e) {
      setMsg(errText(e))
    }
  }

  /** U12-10：查看交付清单（打开文件本身，不是所在目录） */
  async function openManifest(path: string): Promise<void> {
    setOpenError(null)
    try {
      const r = await window.api.cmd('system.openPath', { path })
      if (r.ok) return
      setOpenError(r.error ?? '打开交付清单失败')
    } catch (e) {
      setOpenError(errText(e))
    }
  }

  /** U12-10：以本次结果重新载入交付配置（不直接导出） */
  async function againFromReport(): Promise<void> {
    if (!report) return
    const rows = records.length > 0 ? records : await loadRecords()
    const row = rows.find((r) => r.id === report.exportId)
    if (!row) {
      setError('找不到这次交付的记录，无法再次导出')
      return
    }
    await loadRerun(row)
  }

  /** U12-10：返回交付中心（清掉结果卡，回到配置区） */
  function returnToCenter(): void {
    setReport(null)
    setResumedFromId(null)
    setNotice('已返回交付中心：可继续调整范围 / 内容后重新预检。')
  }

  async function openDrawer(): Promise<void> {
    setDrawerOpen(true)
    setDrawerOpenError(null)
    const rows = await loadRecords()
    // 打开后默认选最新一条，明细才有内容
    if (rows[0]) await selectRecord(rows[0].id)
    else {
      setActiveRecordId(null)
      setDetail(null)
    }
  }

  async function selectRecord(exportId: number): Promise<void> {
    setActiveRecordId(exportId)
    setDetail(null)
    setDrawerOpenError(null)
    try {
      const d = await window.api.cmd('export.recordDetail', { root: root.trim(), exportId })
      setDetail(d)
    } catch (e) {
      setDrawerOpenError(errText(e))
    }
  }

  function refresh(): void {
    invalidate()
    void loadMaterials()
    void loadRecords()
  }

  /** U12-06 新建交付：重置内容 / 范围 / 版本 / 输出目录，保留历史记录与已保存的最近配置 */
  function newDelivery(): void {
    setCategory({ kind: 'all' })
    setScope('project')
    setEpisodeBizId('')
    setSelectedShots([])
    setIncludeImage(true)
    setIncludeVideo(true)
    setIncludeAssetRefs(true)
    setIncludeOtherMedia(false)
    setIncludeProjectDocs(false)
    setOtherMediaIds([])
    setVersionMode('default')
    setNamingMode('unified')
    setManualVersions([])
    setDocKinds(['characters', 'scenes', 'props', 'shots', 'script'])
    setDocFormat('markdown')
    setFolderNames({ ...DEFAULT_EXPORT_FOLDER_NAMES })
    setFolderError(null)
    setFoldersOpen(false)
    setPreviewPlan(null)
    setPackageName(materials?.defaultPackageName ?? '')
    setTargetDir('')
    setPlan(null)
    setReport(null)
    setProgress(null)
    setResumedFromId(null)
    setRedeliverFromId(null)
    setAckWarnings(false)
    setError(null)
    setOpenError(null)
    setNotice('已新建交付配置：范围 / 内容 / 版本 / 目录已重置；交付历史保留。')
  }

  function renderMaterialRow(item: ExportMaterialRow): React.JSX.Element {
    const pickable = versionMode === 'manual' && item.reviewStatus === 'adopted'
    return (
      <div
        className={`exp-material${item.selected ? ' on' : ''}${item.fileState === 'missing' ? ' missing' : ''}`}
        key={item.versionBizId}
      >
        {versionMode === 'manual'
          ? (
            <input
              type="checkbox"
              checked={manualVersions.includes(item.versionBizId)}
              disabled={!pickable}
              onChange={() => toggleManual(item.versionBizId)}
              aria-label={`选择版本 ${item.versionBizId}`}
              title={pickable ? '勾选后进入本次交付' : '只有已采用版本能手动选择'}
            />
          )
          : (
            <input
              type="checkbox"
              checked={item.selectedByDefault}
              disabled
              onChange={() => { /* 默认勾选由 R-015 决定 */ }}
              title="默认勾选按 R-015；要调整请切到「手动选择」"
              aria-label={`默认选择 ${item.versionBizId}`}
            />
          )}
        {item.mediaKind === 'image'
          ? (
            <span className="exp-thumb" title={item.relPath}>
              {thumbs[item.relPath]
                ? <img src={thumbs[item.relPath]} alt="" loading="lazy" />
                : <span className="exp-thumb-ph" aria-hidden>图</span>}
            </span>
          )
          : (
            <span className="exp-thumb exp-thumb-video" title="视频：占位图标 + 镜头时长">
              <span aria-hidden>▶</span>
              <em>{durationText(item.duration)}</em>
            </span>
          )}
        <span className="chip c-rebound">
          {item.mediaKind === 'image' ? '图片' : '视频'}
        </span>
        <span className="muted">V{pad2(item.versionNo)}</span>
        {item.isDefault ? <span className="chip c-ok">默认</span> : null}
        <span className={`chip ${REVIEW_CLASS[item.reviewStatus]}`}>
          {REVIEW_LABEL[item.reviewStatus]}
        </span>
        {item.mediaKind === 'video' && (
          <span className="muted">输入图 {inputVersionLabel(item)}</span>
        )}
        {item.fileState === 'missing' && <span className="chip c-missing">文件缺失</span>}
        {/* 这里显示的是交付后的文件名（与交付包一致）；原始素材名放在悬停提示里 */}
        <span
          className="exp-material-file"
          title={`交付名：${basenameOf(item.destRelPath ?? "") || item.fileName}\n原文件名：${item.fileName}\n原始路径：${item.relPath}`}
        >
          {basenameOf(item.destRelPath ?? "") || item.fileName}
        </span>
        <span className="muted exp-size">{formatSize(item.size)}</span>
      </div>
    )
  }

  const working = busy !== null
  const adoptedRows = visibleItems.filter((i) => i.reviewStatus === 'adopted')
  const emptyNoAdopted = materials !== null && allItems.length > 0 && adoptedCount === 0

  return (
    <div className="export-page">
      <header className="exp-topbar">
        <div className="exp-title">
          <h1>交付中心</h1>
          <p className="muted">把已确认的图片、视频与资产参考图整理成交付包；复制不移动、不覆盖，不改默认版本。</p>
        </div>
        <div className="exp-topbar-actions">
          <button className="ghost" onClick={() => void openDrawer()}>
            交付历史{records.length > 0 ? ` · ${records.length}` : ''}
          </button>
          <button className="ghost" disabled={working} onClick={newDelivery}>
            新建交付
          </button>
          <button className="ghost" disabled={working} onClick={refresh}>
            刷新
          </button>
        </div>
      </header>

      {error && <p className="exp-error">{error}</p>}
      {notice && <p className="muted">{notice}</p>}

      {interruptedRecords.length > 0 && (
        <div className="exp-interrupted" role="status">
          <span>
            检测到 <b>{interruptedRecords.length}</b> 条中断的交付记录：可继续写回原交付目录，
            已有的相同文件会跳过，不覆盖。
          </span>
          <button
            className="ghost"
            disabled={working}
            onClick={() => void resumeDelivery(interruptedRecords[0])}
          >
            {busy === 'resume' ? '续跑中…' : `继续最近一条（${interruptedRecords[0].packageName}）`}
          </button>
          <button className="ghost" onClick={() => void openDrawer()}>查看全部</button>
        </div>
      )}

      <div className="exp-layout2">
        {/* ---------- 左：分类（水平筛选条，设计稿左栏顶部） ---------- */}
        <aside className="card exp-cats">
          <h2>交付内容</h2>
          <div className="exp-cat-list inline">
            <button
              className={category.kind === 'all' ? 'on' : 'ghost'}
              onClick={() => pickCategory({ kind: 'all' })}
            >
              全部素材
              <span className="exp-cat-count">{counts.all}</span>
            </button>
            <button
              className={category.kind === 'image' ? 'on' : 'ghost'}
              onClick={() => pickCategory({ kind: 'image' })}
            >
              图片
              <span className="exp-cat-count">{counts.images}</span>
            </button>
            <button
              className={category.kind === 'video' ? 'on' : 'ghost'}
              onClick={() => pickCategory({ kind: 'video' })}
            >
              视频
              <span className="exp-cat-count">{counts.videos}</span>
            </button>
            {episodes.map((ep) => {
              const on = category.kind === 'episode' && category.episodeBizId === ep.episodeBizId
              return (
                <button
                  key={ep.episodeBizId}
                  className={on ? 'on' : 'ghost'}
                  onClick={() => pickCategory({ kind: 'episode', episodeBizId: ep.episodeBizId })}
                  title={ep.title ?? ep.episodeBizId}
                >
                  {epLabel(ep.episodeNumber)}
                  <span className="exp-cat-count">{ep.itemCount}</span>
                </button>
              )
            })}
          </div>
          <div className="exp-cat-foot inline">
            <span>已采用 {counts.adopted}</span>
            <span>默认 {counts.defaultVersions}</span>
            <span>待审核 {counts.pending}</span>
            <span>资产参考图 {counts.assets}</span>
          </div>
        </aside>

        {/* ---------- 中：项目 → 集 → 场 → 镜头（U12-04） ---------- */}
        <section className="card exp-materials">
          <div className="exp-material-head">
            <h2>
              {categoryName(category)}
              <span className="muted"> · {sortedItems.length} 个镜头版本</span>
            </h2>
            <span className="muted">导出范围：{scopeName}</span>
          </div>
          {materials && (
            <div className="exp-project-head" title="分组：项目 → 集 → 场 → 镜头">
              <span className="exp-crumb-project">{materials.projectName || '项目'}</span>
              <span className="muted">
                {groups.length} 集 · {groups.reduce((n, g) => n + g.sceneCount, 0)} 场 ·{' '}
                {groups.reduce((n, g) => n + g.shotCount, 0)} 镜
              </span>
            </div>
          )}

          {!root.trim() && <p className="empty">先选一个工程</p>}
          {root.trim() && materials === null && <p className="empty">读取素材中…</p>}
          {root.trim() && materials !== null && allItems.length === 0 && (
            <p className="empty">
              还没有镜头素材：先在分镜工作台生成或导入图片 / 视频，再回来交付。
            </p>
          )}
          {root.trim() && emptyNoAdopted && (
            <p className="empty">
              没有已采用的素材：先在资产工作台 / 分镜工作台采用图片或视频，候选素材默认不交付。
            </p>
          )}
          {root.trim() && materials !== null && allItems.length > 0 && sortedItems.length === 0
            && assetGroups.length === 0 && (
            <p className="empty">这个分类下没有素材</p>
          )}

          <div className="exp-material-groups">
            {groups.map((g) => (
              <div className="exp-material-ep" key={g.episodeBizId}>
                <div className="exp-material-ep-head">
                  <b>{g.label}</b>
                  {g.title && <span className="muted">{g.title}</span>}
                  <span className="muted">{g.sceneCount} 场 · {g.shotCount} 镜</span>
                </div>
                {g.scenes.map((scene) => {
                  const sceneIds = sceneShotIds.get(sceneKeyOf(g.episodeBizId, scene.sceneNumber))
                    ?? shotIdsOfScene(scene)
                  const allOn = isSceneSelected(selectedShots, sceneIds)
                  return (
                    <div className="exp-scene" key={`${g.episodeBizId}:${scene.sceneNumber}`}>
                      <div className={`exp-scene-head${allOn ? ' on' : ''}`}>
                        <label className="exp-shot-pick" title="勾选整场：该场下所有镜头进入「选中镜头」">
                          <input
                            type="checkbox"
                            checked={allOn}
                            onChange={(e) => toggleScene(sceneIds, e.target.checked)}
                            aria-label={`选择整场 ${g.label} / ${sceneLabelOf(scene.sceneNumber)}`}
                          />
                          选这一场
                        </label>
                        <b>{sceneLabelOf(scene.sceneNumber)}</b>
                        <span className="muted">{sceneIds.length} 镜</span>
                      </div>
                      {scene.shots.map((s) => {
                        const imageRows = s.rows.filter((r) => r.mediaKind === 'image')
                        const videoRows = s.rows.filter((r) => r.mediaKind === 'video')
                        const imageAdopted = imageRows.some((r) => r.reviewStatus === 'adopted')
                        const videoAdopted = videoRows.some((r) => r.reviewStatus === 'adopted')
                        const deliverable = s.rows.filter((r) => r.selected).length
                        const description = s.rows.find((r) => r.shotDescription)?.shotDescription ?? null
                        return (
                        <div
                          className={`exp-shot-block${selectedShots.includes(s.shotBizId) ? ' on' : ''}`}
                          key={`${g.episodeBizId}:${s.shotBizId}`}
                        >
                          <div className="exp-shot-block-head">
                            <label className="exp-shot-pick" title="勾选后导出范围改为「选中镜头」">
                              <input
                                type="checkbox"
                                checked={selectedShots.includes(s.shotBizId)}
                                onChange={() => toggleShot(s.shotBizId)}
                                aria-label={`选择镜头 ${g.label} / ${shotLabelOf(s.shotNumber)}`}
                              />
                              选这一镜
                            </label>
                            <b>{g.label} / {shotLabelOf(s.shotNumber)}</b>
                            <span className={`chip ${imageAdopted ? 'c-ok' : 'c-pending'}`}>
                              图片{imageAdopted ? '已采用' : '未采用'}
                            </span>
                            <span className={`chip ${videoAdopted ? 'c-ok' : 'c-pending'}`}>
                              视频{videoAdopted ? '已采用' : '未采用'}
                            </span>
                            <span className="muted">可交付 {deliverable} 个文件</span>
                          </div>
                          {description && (
                            <p className="muted exp-shot-desc" title={description}>{description}</p>
                          )}
                          <div className="exp-material-rows">
                            {s.rows.map((item) => renderMaterialRow(item))}
                          </div>
                        </div>
                        )
                      })}
                    </div>
                  )
                })}
              </div>
            ))}

            {assetGroups.length > 0 && (
              <div className="exp-material-ep exp-assets">
                <div className="exp-material-ep-head">
                  <b>资产参考图</b>
                  <span className="muted">{assetGroups.length} 个资产</span>
                </div>
                {assetGroups.map((group) => (
                  <div
                    className="exp-shot-block"
                    key={`${group.assetType}:${group.assetBizId}`}
                  >
                    <div className="exp-shot-block-head">
                      <b>
                        {ASSET_TYPE_LABEL[group.assetType as Exclude<ExportAssetType, 'shot'>]}
                        {' · '}
                        {group.name}
                      </b>
                      <span className="muted">{group.assetBizId}</span>
                    </div>
                    <div className="exp-material-rows">
                      {group.materials.map((item) => renderMaterialRow(item))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* ---------- 右：导出配置（360） ---------- */}
        <aside className="card exp-config">
          <h2>导出配置</h2>

          <div className="exp-config-block">
            <span className="exp-config-label">导出范围</span>
            <div className="exp-seg">
              {(['project', 'episode', 'shots'] as ExportScope[]).map((s) => (
                <button
                  key={s}
                  className={scope === s ? 'on' : 'ghost'}
                  onClick={() => pickScope(s)}
                >
                  {SCOPE_LABEL[s]}
                </button>
              ))}
            </div>
            {scope === 'episode' && (
              <select
                className="exp-select"
                value={episodeBizId}
                onChange={(e) => { setEpisodeBizId(e.target.value); invalidate() }}
                aria-label="选择分集"
              >
                {episodes.map((e) => (
                  <option key={e.episodeBizId} value={e.episodeBizId}>
                    {epLabel(e.episodeNumber)}{e.title ? ` · ${e.title}` : ''}
                  </option>
                ))}
              </select>
            )}
            {scope === 'shots' && (
              <div className="exp-config-row">
                <span className="muted">已选 {selectedShots.length} 个镜头</span>
                <button className="ghost" onClick={clearShotSelection}>清空选中</button>
              </div>
            )}
            {!hasShotSelection && (
              <p className="muted exp-hint">
                在中间列表勾选「选这一场」或「选这一镜」可改为「选中镜头」；取消全部勾选回到项目范围。
              </p>
            )}
          </div>

          <div className="exp-config-block">
            <span className="exp-config-label">内容</span>
            <div className="exp-config-row exp-content-checks">
              <label className="exp-check">
                <input type="checkbox" checked={includeImage} onChange={() => toggleContent('image')} />
                图片
              </label>
              <label className="exp-check">
                <input type="checkbox" checked={includeVideo} onChange={() => toggleContent('video')} />
                视频
              </label>
              <label className="exp-check">
                <input type="checkbox" checked={includeAssetRefs} onChange={() => toggleContent('assets')} />
                资产参考图
              </label>
              <label className="exp-check">
                <input type="checkbox" checked={includeOtherMedia} onChange={() => toggleContent('otherMedia')} />
                其他媒体
              </label>
              <label className="exp-check">
                <input type="checkbox" checked={includeProjectDocs} onChange={() => toggleContent('projectDocs')} />
                项目资料
              </label>
            </div>
            {includeOtherMedia && (
              <div className="exp-other-media">
                <p className="muted exp-hint">
                  素材库中未归属镜头 / 资产的图片、视频、音频、其他文件（{otherMediaCandidates.length} 个）；勾选后复制到 06_其他素材。
                </p>
                {otherMediaCandidates.length === 0 && (
                  <p className="empty">素材库里还没有未归属镜头 / 资产的其他素材</p>
                )}
                {otherMediaCandidates.length > 0 && (
                  <div className="exp-other-filters" role="group" aria-label="其他媒体筛选">
                    <input
                      className="path-input"
                      value={otherFilterName}
                      placeholder="按名称筛选"
                      aria-label="其他媒体名称筛选"
                      onChange={(e) => setOtherFilterName(e.target.value)}
                    />
                    <select
                      className="exp-select"
                      value={otherFilterType}
                      aria-label="其他媒体类型筛选"
                      onChange={(e) => setOtherFilterType(e.target.value as 'all' | ExportOtherMediaType)}
                    >
                      <option value="all">全部类型</option>
                      {(['image', 'video', 'audio', 'other'] as ExportOtherMediaType[]).map((t) => (
                        <option key={t} value={t}>{OTHER_MEDIA_TYPE_LABEL[t]}</option>
                      ))}
                    </select>
                    <select
                      className="exp-select"
                      value={otherFilterSource}
                      aria-label="其他媒体来源筛选"
                      onChange={(e) => setOtherFilterSource(e.target.value as 'all' | 'imported' | 'generated')}
                    >
                      <option value="all">全部来源</option>
                      <option value="imported">外部导入</option>
                      <option value="generated">生成</option>
                    </select>
                    <span className="muted">显示 {visibleOtherMedia.length} / {otherMediaCandidates.length}</span>
                  </div>
                )}
                <div className="exp-other-list">
                  {visibleOtherMedia.map((m) => (
                    <label className="exp-check exp-other-row" key={m.fileBizId}>
                      <input
                        type="checkbox"
                        checked={otherMediaIds.includes(m.fileBizId)}
                        onChange={() => toggleOtherMedia(m.fileBizId)}
                      />
                      <span className="exp-other-name" title={m.relPath}>{m.fileName}</span>
                      <span className="muted">{OTHER_MEDIA_TYPE_LABEL[m.mediaType] ?? '其他'}</span>
                      <span className="muted">{m.sourceType === 'generated' ? '生成' : '外部导入'}</span>
                      <span className="muted exp-size">{formatSize(m.size)}</span>
                      {m.fileState === 'missing' && <span className="chip c-missing">文件缺失</span>}
                    </label>
                  ))}
                </div>
              </div>
            )}
            {includeProjectDocs && (
              <div className="exp-doc-options">
                <p className="muted exp-hint">
                  项目信息固定生成；以下资料按需勾选（默认「资料内容」未勾选时不产生 07 目录）。
                </p>
                <div className="exp-config-row exp-content-checks">
                  {DOC_KIND_OPTIONS.map((kind) => (
                    <label className="exp-check" key={kind}>
                      <input
                        type="checkbox"
                        checked={docKinds.includes(kind)}
                        onChange={() => toggleDocKind(kind)}
                      />
                      {DOC_KIND_LABEL[kind]}
                    </label>
                  ))}
                </div>
                <div className="exp-config-row">
                  <span className="muted">资料格式</span>
                  <div className="exp-seg">
                    {(['markdown', 'json', 'csvMarkdown'] as ExportProjectDocFormat[]).map((f) => (
                      <button
                        key={f}
                        className={docFormat === f ? 'on' : 'ghost'}
                        onClick={() => { setDocFormat(f); invalidate() }}
                      >
                        {DOC_FORMAT_LABEL[f]}
                      </button>
                    ))}
                  </div>
                </div>
                <p className="muted exp-hint">
                  资料导出使用这里明确选择的格式；剧本保持原文件文本，随资料一起复制。
                </p>
              </div>
            )}
            {!hasContent && (
              <p className="exp-error">
                未选择交付内容：至少勾选图片 / 视频 / 资产参考图 / 其他媒体 / 项目资料之一。
              </p>
            )}
          </div>

          <div className="exp-config-block">
            <span className="exp-config-label">交付名称</span>
            <input
              className="path-input"
              value={packageName}
              maxLength={80}
              onChange={(e) => { setPackageName(e.target.value); setPlan(null); setReport(null) }}
              placeholder={materials?.defaultPackageName ?? '<项目名>_交付_<时间戳>'}
              aria-label="交付名称"
            />
            <p className="muted exp-hint">
              默认 &lt;项目名&gt;_交付_&lt;YYYYMMDD-HHmmss&gt;；不能为空、最多 80 字符，不能含 \ / : * ? " &lt; &gt; |
            </p>
          </div>

          {/* U12-03 命名规则：统一交付命名（默认）/ 保留原始文件名 */}
          <div className="exp-config-block">
            <span className="exp-config-label">文件命名规则</span>
            <div className="exp-seg">
              {(['unified', 'original'] as ExportNamingMode[]).map((mode) => (
                <button
                  key={mode}
                  className={namingMode === mode ? 'on' : 'ghost'}
                  onClick={() => pickNamingMode(mode)}
                >
                  {NAMING_LABEL[mode]}
                </button>
              ))}
            </div>
            <p className="muted exp-hint">
              {namingMode === 'unified'
                ? '统一交付命名：EP01_SC01_SH001_IMAGE_V01.ext（分集_场次_镜头_素材类型_版本号）'
                : '保留原始文件名：如 IMG_000001.png；同名冲突自动追加 -2 / -3，不覆盖'}
            </p>
            <p className="muted exp-hint">
              中间列表显示的是交付包内的实际文件名；清单记录原始名与交付名。
            </p>
          </div>

          {/* U12-08 文件夹名称：用户可改；只影响本次交付，记录里保存以便再次交付还原 */}
          <div className="exp-config-block">
            <div className="exp-config-row">
              <span className="exp-config-label">文件夹名称</span>
              <button className="ghost" onClick={() => setFoldersOpen((v) => !v)}>
                {foldersOpen ? '收起' : '修改'}
              </button>
              {foldersOpen && (
                <button className="ghost" onClick={resetFolderNames}>恢复默认</button>
              )}
            </div>
            {foldersOpen && (
              <div className="exp-folder-names">
                {FOLDER_FIELDS.map(({ key, label }) => (
                  <label className="exp-check exp-folder-row" key={key}>
                    <span className="muted">{label}</span>
                    <input
                      className="path-input"
                      value={folderNames[key]}
                      maxLength={60}
                      aria-label={`${label}文件夹名称`}
                      onChange={(e) => patchFolderName(key, e.target.value)}
                    />
                  </label>
                ))}
                {folderError && <p className="exp-error">{folderError}</p>}
              </div>
            )}
            {!foldersOpen && (
              <p className="muted exp-hint">
                默认使用 00_交付说明 / 01_分镜图片 / …；只创建本次有内容的目录。
              </p>
            )}
          </div>

          <div className="exp-config-block">
            <span className="exp-config-label">版本</span>
            <div className="exp-config-row">
              {VERSION_MODES.map((m) => (
                <button
                  key={m.mode}
                  className={versionMode === m.mode ? 'on' : 'ghost'}
                  onClick={() => pickVersionMode(m.mode)}
                >
                  {m.label}
                </button>
              ))}
            </div>
            {versionMode === 'manual'
              ? (
                <>
                  <div className="exp-config-row">
                    <span className="muted">已勾选 {manualVersions.length} 个版本</span>
                    <button
                      className="ghost"
                      disabled={adoptedRows.length === 0}
                      onClick={() => {
                        setManualVersions(adoptedRows.map((i) => i.versionBizId))
                        invalidate()
                      }}
                    >
                      全选已采用
                    </button>
                    <button
                      className="ghost"
                      disabled={manualVersions.length === 0}
                      onClick={() => { setManualVersions([]); invalidate() }}
                    >
                      清空
                    </button>
                  </div>
                  <p className="muted exp-hint">
                    在中间列表勾选已采用版本；候选 / 未采用不导出，也不改变默认版本。
                  </p>
                </>
              )
              : (
                <p className="muted exp-hint">
                  默认版本：镜头图 = 当前采用，镜头视频 = 已采用，资产图 = 已采用默认；候选不选。
                </p>
              )}
          </div>

          <div className="exp-config-block">
            <span className="exp-config-label">交付目录</span>
            <div className="exp-config-row">
              <input
                className="path-input"
                value={targetDir}
                onChange={(e) => { setTargetDir(e.target.value); setPlan(null); setReport(null) }}
                placeholder="选一个目录；交付包会建成 <项目名>_交付_<时间戳>/"
              />
              <button className="ghost" onClick={() => void pickTargetDir()}>选择目录</button>
            </div>
            <p className="muted exp-hint">
              目录结构：00_交付说明 · 01_分镜图片/第01集/第01场/EP01_SC01_SH001_IMAGE_V01.png ·
              02_生成视频/第01集/第01场/EP01_SC01_SH001_VIDEO_V01.mp4 · 03_角色参考 · 04_场景参考 ·
              05_道具参考 · 06_其他素材 · 07_项目资料；只创建本次有内容的目录，
              同名文件不覆盖（追加 -2），目标已有相同文件直接跳过。
            </p>
          </div>

          {/* U12-01 交付进度：只按主进程真实完成数量画；没事件时不显示百分比 */}
          {working && (busy === 'run' || busy === 'retry' || busy === 'resume') && (
            <div className="exp-config-block exp-progress-block" aria-live="polite">
              <span className="exp-config-label">交付进度</span>
              {progress === null
                ? (
                  <>
                    <Progress indeterminate label="导出中…" />
                    <p className="muted exp-hint">
                      正在导出：还没收到进度事件，不显示百分比（不伪造进度）。
                    </p>
                  </>
                )
                : (
                  <>
                    <Progress
                      value={progress.total > 0 ? (progress.done / progress.total) * 100 : 0}
                      indeterminate={progress.total === 0}
                      label={`${PHASE_LABEL[progress.phase]} · 已完成 ${progress.done} / ${progress.total}`}
                    />
                    <div className="exp-summary">
                      <span className="muted">阶段 <b>{PHASE_LABEL[progress.phase]}</b></span>
                      <span className="muted">总文件 <b>{progress.total}</b></span>
                      <span className="muted">已完成 <b className="v good">{progress.done}</b></span>
                      <span className="muted">失败 <b className={progress.failed > 0 ? 'v bad' : ''}>{progress.failed}</b></span>
                    </div>
                    {progress.currentFile && (
                      <p className="muted exp-hint exp-current-file" title={progress.currentFile}>
                        当前文件：{progress.currentFile}
                      </p>
                    )}
                    {progress.failedItems.length > 0 && (
                      <ul className="exp-fail-list">
                        {progress.failedItems.map((f, i) => (
                          <li key={`${f.srcRelPath}:${i}`}>
                            <span className="muted">{f.assetBizId || '—'}</span>
                            <code>{f.destRelPath ?? f.srcRelPath ?? '—'}</code>
                            <span className="v bad">{f.reason}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
            </div>
          )}

          {/* U12-08 实时预计目录结构：选择变化时立即推算，不必先跑完整预检 */}
          <div className="exp-config-block">
            <span className="exp-config-label">预计目录结构（实时）</span>
            {!hasContent && <p className="empty">先勾选至少一类交付内容</p>}
            {hasContent && previewBusy && !previewPlan && <p className="muted">正在推算目录结构…</p>}
            {hasContent && previewError && (
              <p className="exp-error">无法推算目录结构：{previewError}</p>
            )}
            {hasContent && previewPlan && (
              <>
                <pre className="exp-tree">{planTreeText(previewPlan)}</pre>
                <div className="exp-summary">
                  <span>镜头 <b>{previewPlan.stats.shots}</b></span>
                  <span>文件 <b>{previewPlan.stats.items}</b></span>
                  <span className="muted">图片 {previewPlan.stats.images} · 视频 {previewPlan.stats.videos}</span>
                  <span className="muted">资产图 {previewPlan.stats.assets}</span>
                  <span className="muted">
                    其他媒体 {previewPlan.stats.otherMedia}（音频 {previewPlan.stats.audio}） ·
                    项目资料 {previewPlan.stats.projectDocs}
                  </span>
                  <span className="muted">预计总大小 {formatBytes(previewPlan.totalBytes)}</span>
                </div>
                <p className="muted exp-hint">
                  已选 <b>{selectedShots.length}</b> 个镜头 · 跳过 {previewPlan.stats.skipped} 项；
                  预检会再核对文件与磁盘空间。
                </p>
              </>
            )}
          </div>

          <div className="exp-config-block">
            <span className="exp-config-label">交付检查</span>
            {!plan && (
              <p className="muted exp-hint">
                先预检；改过范围 / 内容 / 命名 / 目录后要重新预检。检查在底部操作栏执行。
              </p>
            )}
            {redeliverFromId !== null && (
              <div className="row-actions">
                <span className="muted exp-hint">
                  再次交付：已载入历史配置，确认无误后预检并导出；同名包目录会自动换新，不覆盖历史包。
                </span>
                <button
                  className="ghost"
                  onClick={() => {
                    setRedeliverFromId(null)
                    setNotice('已退出再次交付：下次导出按当前配置新建交付包')
                  }}
                >
                  取消再次交付
                </button>
              </div>
            )}

            {plan && (
              <div className="exp-plan">
                <div className="exp-summary">
                  <span>镜头 <b>{plan.stats.shots}</b></span>
                  <span>文件 <b>{plan.stats.items}</b></span>
                  <span className="muted">图片 {plan.stats.images} · 视频 {plan.stats.videos}</span>
                  <span className="muted">资产图 {plan.stats.assets}</span>
                  <span className="muted">
                    其他媒体 {plan.stats.otherMedia}（音频 {plan.stats.audio}）· 项目资料 {plan.stats.projectDocs}
                  </span>
                  <span className="muted">跳过 {plan.stats.skipped}</span>
                  <span className="muted">包名 {plan.packageName}</span>
                </div>

                <div className="exp-plan-size" role="group" aria-label="预计大小与磁盘空间">
                  <span>预计总大小 <b>{formatBytes(plan.totalBytes)}</b></span>
                  <span>
                    目标磁盘剩余{' '}
                    <b className={plan.errors.some((e) => e.kind === 'noSpace') ? 'v bad' : undefined}>
                      {plan.freeBytes === null ? '未知（系统读不到）' : formatBytes(plan.freeBytes)}
                    </b>
                  </span>
                </div>

                {/* 目录结构在右栏「预计目录结构（实时）」里展示，预检不再重复一份 */}

                {/* U12-09：阻止项与提示项分开显示，不混在同一个列表里 */}
                <div
                  className={`exp-check-group${plan.errors.length > 0 ? ' blocked' : ' ok'}`}
                  role={plan.errors.length > 0 ? 'alert' : undefined}
                >
                  <div className="exp-check-head">
                    <b>阻止项（{plan.errors.length}）</b>
                    <span className="muted">
                      {plan.errors.length > 0 ? '解决后才能导出' : '没有阻止项'}
                    </span>
                  </div>
                  {plan.errors.length > 0 && (
                    <ul className="exp-warn-list">
                      {plan.errors.map((issue, i) => (
                        <li key={`${issue.kind}:${issue.assetBizId ?? issue.label}:${i}`}>
                          <span className="chip c-missing">{ISSUE_LABEL[issue.kind]}</span>
                          <b className="exp-warn-label">{issue.label}</b>
                          <span>{issue.message}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className={`exp-check-group${plan.warnings.length > 0 ? ' warn' : ' ok'}`}>
                  <div className="exp-check-head">
                    <b>提示项（{plan.warnings.length}）</b>
                    <span className="muted">
                      {plan.warnings.length > 0 ? '允许确认后继续' : '没有提示项'}
                    </span>
                  </div>
                  {plan.warnings.length === 0
                    ? <p className="empty">没有提示项</p>
                    : (
                      <>
                        <div className="exp-warn-counts">
                          <span className={`chip ${WARN_CLASS.unaudited}`}>未审核 {plan.stats.unaudited}</span>
                          <span className={`chip ${WARN_CLASS.noDefault}`}>未采用/无默认 {plan.stats.noDefault}</span>
                          <span className={`chip ${WARN_CLASS.nonDefault}`}>版本非默认 {plan.stats.nonDefault}</span>
                          <span className={`chip ${WARN_CLASS.assetMissing}`}>资产参考图缺失 {plan.stats.assetMissing}</span>
                          <span className={`chip ${WARN_CLASS.nameConflict}`}>文件名冲突 {plan.stats.nameConflicts}</span>
                        </div>
                        <ul className="exp-warn-list">
                          {plan.warnings.map((w, i) => (
                            <li key={`${w.kind}:${w.assetBizId}:${i}`}>
                              <span className={`chip ${WARN_CLASS[w.kind]}`}>{WARN_LABEL[w.kind]}</span>
                              <b className="exp-warn-label">{w.label}</b>
                              <span>{w.message}</span>
                            </li>
                          ))}
                        </ul>
                        {plan.errors.length === 0 && (
                          <label className="exp-check exp-ack">
                            <input
                              type="checkbox"
                              checked={ackWarnings}
                              onChange={(e) => setAckWarnings(e.target.checked)}
                            />
                            已了解上述 {plan.warnings.length} 条提示，继续导出
                          </label>
                        )}
                      </>
                    )}
                </div>

                {plan.skipped.length > 0 && (
                  <details className="exp-details">
                    <summary>跳过明细（{plan.skipped.length}）</summary>
                    <ul className="exp-warn-list">
                      {plan.skipped.map((s, i) => (
                        <li key={`${s.assetBizId}:${s.mediaKind ?? 'x'}:${i}`}>
                          <span className="muted">{s.assetBizId || '—'}</span>
                          <span>{s.reason}</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>

      {report && (
        <section className="card exp-report-card">
          <h2>
            交付结果
            <StatusChip status={STATUS_CHIP[report.status]} label={STATUS_LABEL[report.status]} />
          </h2>
          <div className="exp-summary">
            <span>包名 <b>{report.packageName}</b></span>
            <span>文件 <b>{report.total}</b></span>
            <span>成功 <b className="v good">{report.succeeded}</b></span>
            <span>失败 <b className={report.failed > 0 ? 'v bad' : 'muted'}>{report.failed}</b></span>
            <span>跳过 <b>{report.skipped}</b></span>
            {report.reused > 0 && <span className="muted">复用已有相同文件 <b>{report.reused}</b></span>}
            <span className="muted">总大小 <b>{formatBytes(report.totalBytes)}</b></span>
            <span className="muted">完成时间 <b>{formatTime(report.finishedAt)}</b></span>
            <span className="muted">命名 {NAMING_LABEL[report.namingMode]}</span>
          </div>
          <div className="exp-path-row">
            <span className="muted">交付目录</span>
            <code className="exp-path">{report.packageDir}</code>
            <button className="ghost" onClick={() => void openFolder(report.packageDir, 'result')}>
              打开文件夹
            </button>
          </div>
          {openError && <p className="exp-error">打开失败：{openError}</p>}
          {report.manifestPath && (
            <div className="exp-path-row">
              <span className="muted">交付清单</span>
              <code className="exp-path">{report.manifestPath}</code>
              <button className="ghost" onClick={() => void openManifest(report.manifestPath!)}>
                查看交付清单
              </button>
            </div>
          )}
          <div className="row-actions">
            <button className="ghost" disabled={working} onClick={() => void againFromReport()}>
              再次导出
            </button>
            <button className="ghost" disabled={working} onClick={returnToCenter}>
              返回交付中心
            </button>
            <span className="muted">再次导出只载入本次配置，确认后重新预检 / 导出。</span>
          </div>
          {report.failures.length > 0 && (
            <>
              <h3 className="exp-subhead">失败明细（{report.failures.length}）</h3>
              <ul className="exp-fail-list">
                {report.failures.map((f, i) => (
                  <li key={`${f.assetBizId}:${f.srcRelPath}:${i}`}>
                    <span className="muted">{f.assetBizId}</span>
                    <code>{f.srcRelPath}</code>
                    <span className="v bad">{f.reason}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {report.retryOfExportId !== null && (
            <p className="muted">
              {resumedFromId !== null
                ? `本次是「续跑中断交付」：原交付记录 #${report.retryOfExportId} 保持「已中断」不动，本记录是新的续跑结果。`
                : `本次是「只重试失败项」：原交付记录 #${report.retryOfExportId} 保持不动。`}
            </p>
          )}
          {report.failed > 0 && (
            <div className="row-actions">
              <Button
                variant="primary"
                disabled={working}
                loading={busy === 'retry'}
                onClick={() => void retryFailed(report.exportId)}
              >
                {busy === 'retry' ? '重试中…' : '只重试失败项'}
              </Button>
              <span className="muted">写回同一交付目录，已成功文件不覆盖</span>
            </div>
          )}
          <p className="muted">
            「打开文件夹」走主进程的 export.openFolder（复用 system.openPath）；web / 测试环境没有 shell 时会提示不支持。
          </p>
        </section>
      )}

      {/* U12-05 / §5.2 §11.1：底部固定 72px 交付操作栏；小窗口也保持可见 */}
      <footer className="exp-actionbar" aria-label="交付操作">
        <div className="exp-actionbar-info">
          <b className="exp-actionbar-name">{packageName.trim() || '未命名交付'}</b>
          <span className="muted exp-actionbar-dir" title={targetDir || '未选择交付目录'}>
            {targetDir.trim() || '未选择交付目录'}
          </span>
          <span className="muted">
            {contentLabelOf(content)} · {NAMING_LABEL[namingMode]}
          </span>
          {plan
            ? (
              <span className={plan.errors.length > 0 ? 'v bad' : plan.warnings.length > 0 ? 'v warn' : 'v good'}>
                {plan.errors.length > 0
                  ? `阻止 ${plan.errors.length} 项`
                  : plan.warnings.length > 0
                    ? `提示 ${plan.warnings.length} 项，确认后可导出`
                    : '检查通过'}
              </span>
            )
            : <span className="muted">尚未预检</span>}
        </div>
        <div className="exp-actionbar-buttons">
          <Button
            variant="primary"
            disabled={working}
            loading={busy === 'plan'}
            onClick={() => void onPlan()}
          >
            {busy === 'plan' ? '预检中…' : '预检'}
          </Button>
          <Button
            variant="primary"
            disabled={
              working || !plan || !targetDir.trim()
              || plan.errors.length > 0
              || (plan.warnings.length > 0 && !ackWarnings)
            }
            loading={busy === 'run'}
            onClick={() => void onRun()}
          >
            {busy === 'run' ? '导出中…' : '生成交付包'}
          </Button>
        </div>
      </footer>

      {drawerOpen && (
        <Drawer
          title={<span>交付历史 <span className="muted">{records.length} 条</span></span>}
          size="complex"
          ariaLabel="导出记录"
          onClose={() => setDrawerOpen(false)}
        >
          {drawerOpenError && <p className="exp-error">{drawerOpenError}</p>}
          {records.length === 0 && <EmptyState title="还没有交付记录" />}

          {records.length > 0 && (
            <div className="exp-record-filter" role="group" aria-label="按交付状态筛选">
              {RECORD_STATUS_FILTERS.map((f) => {
                const count = f.value === 'all'
                  ? recordCounts.all
                  : recordCounts[f.value as ExportStatus]
                return (
                  <button
                    key={f.value}
                    className={recordFilter === f.value ? 'on' : 'ghost'}
                    onClick={() => setRecordFilter(f.value)}
                  >
                    {f.label}
                    <span className="exp-cat-count">{count}</span>
                  </button>
                )
              })}
            </div>
          )}

          {records.length > 0 && filteredRecords.length === 0 && (
            <p className="empty">当前状态下没有交付记录。</p>
          )}

          <div className="exp-record-list">
              {filteredRecords.map((r) => (
                <div
                  className={`exp-record${activeRecordId === r.id ? ' on' : ''}`}
                  key={r.id}
                >
                  <div className="exp-record-main">
                    <StatusChip status={STATUS_CHIP[r.status]} label={STATUS_LABEL[r.status]} />
                    <b>{r.packageName}</b>
                    <span className="muted">{r.bizId}</span>
                    <span className="muted">{formatTime(r.createdAt)}</span>
                  </div>
                  <div className="exp-record-meta">
                    <span>{SCOPE_LABEL[r.scope]} · {contentLabelOf(r.content)}</span>
                    <span>成功 {r.succeeded} / 失败 {r.failed} / 跳过 {r.skipped} / 共 {r.total}</span>
                  </div>
                  <div className="exp-record-meta">
                    <code className="exp-path" title={r.targetDir}>{r.targetDir}</code>
                    <button className="ghost" onClick={() => void selectRecord(r.id)}>明细</button>
                    <button className="ghost" onClick={() => void loadRerun(r)}>再次交付</button>
                    {r.status === 'interrupted' && (
                      <button
                        className="ghost"
                        disabled={working}
                        title="写回同一交付目录：已有相同文件跳过、不同加唯一后缀，不覆盖"
                        onClick={() => void resumeDelivery(r)}
                      >
                        {busy === 'resume' ? '续跑中…' : '继续交付'}
                      </button>
                    )}
                    {r.failed > 0 && (
                      <button className="ghost" disabled={working} onClick={() => void retryFailed(r.id)}>
                        只重试失败项
                      </button>
                    )}
                    <button
                      className="ghost"
                      onClick={() => void openFolder(r.targetDir, 'drawer')}
                    >
                      打开文件夹
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {detail && (
              <div className="exp-record-detail">
                <h3 className="exp-subhead">交付明细（{detail.items.length}）</h3>
                <div className="exp-summary">
                  <span>名称 <b>{detail.record.packageName}</b></span>
                  <span className="muted">创建 {formatTime(detail.record.createdAt)}</span>
                  <span className="muted">完成 {formatTime(detail.record.finishedAt)}</span>
                </div>
                <div className="exp-record-meta">
                  <span>{SCOPE_LABEL[detail.rerun.scope]} · {contentLabelOf(detail.rerun.content)}</span>
                  <span>
                    {detail.rerun.versionMode === 'manual'
                      ? `手动版本 ${detail.rerun.manualVersions.length} 个`
                      : '默认版本'}
                  </span>
                  <span>{NAMING_LABEL[detail.rerun.namingMode]}</span>
                  <span>输出目录 {detail.rerun.targetDir}</span>
                </div>
                <div className="row-actions">
                  <button className="ghost" onClick={() => void loadRerun(detail.record, detail)}>再次交付</button>
                  {detail.record.status === 'interrupted' && (
                    <button
                      className="ghost"
                      disabled={working}
                      title="写回同一交付目录：已有相同文件跳过、不同加唯一后缀，不覆盖"
                      onClick={() => void resumeDelivery(detail.record)}
                    >
                      {busy === 'resume' ? '续跑中…' : '继续交付'}
                    </button>
                  )}
                  {detail.record.failed > 0 && (
                    <button className="ghost" disabled={working} onClick={() => void retryFailed(detail.record.id)}>
                      只重试失败项
                    </button>
                  )}
                  <span className="muted">再次交付只载入配置，不直接导出</span>
                </div>
                <ul className="exp-detail-list">
                  {detail.items.map((it, i) => (
                    <li key={`${it.versionBizId ?? 'x'}:${i}`}>
                      <span className={`chip ${it.status === 'done' ? 'c-ok' : it.status === 'failed' ? 'c-missing' : 'c-pending'}`}>
                        {it.status === 'done' ? '已交付' : it.status === 'failed' ? '失败' : '跳过'}
                      </span>
                      <span className="muted">{it.assetType === 'shot' ? '镜头' : ASSET_TYPE_LABEL[it.assetType as Exclude<ExportAssetType, 'shot'>]}</span>
                      <span className="muted">{it.mediaKind === 'image' ? '图片' : it.mediaKind === 'video' ? '视频' : '—'}</span>
                      <span className="exp-detail-ver">{it.versionBizId ?? '—'}</span>
                      <span className="exp-material-file" title={it.destRelPath ?? ''}>
                        {it.destRelPath ?? it.srcFileName ?? '—'}
                      </span>
                      {it.contentHash && (
                        <code className="exp-hash" title={it.contentHash}>{shortHash(it.contentHash)}</code>
                      )}
                      {it.reason && <span className="v bad">{it.reason}</span>}
                    </li>
                  ))}
                </ul>
                <p className="muted exp-hint">
                  记录保存的是交付当时的版本快照（版本 ID / 原始文件名 / 哈希）；之后换默认或删素材不会改变这条记录。
                </p>
              </div>
            )}
        </Drawer>
      )}
    </div>
  )
}
