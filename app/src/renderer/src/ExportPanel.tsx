import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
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
  shotIdsByScene,
  shotIdsOfScene,
  shotLabelOf,
  toggleSceneSelection,
  type EpisodeGroup,
} from './export-groups'
import i18n from './i18n'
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

const VERSION_MODES: { mode: ExportVersionMode; labelKey: string }[] = [
  { mode: 'default', labelKey: 'exports.versionModes.default' },
  { mode: 'manual', labelKey: 'exports.versionModes.manual' },
]

const SCOPE_LABEL: Record<ExportScope, string> = {
  project: 'exports.scope.project',
  episode: 'exports.scope.episode',
  shots: 'exports.scope.shots',
}

const CONTENT_LABEL: Record<ExportContentKey, string> = {
  image: 'exports.content.image',
  video: 'exports.content.video',
  assets: 'exports.content.assets',
  otherMedia: 'exports.content.otherMedia',
  projectDocs: 'exports.content.projectDocs',
}
type ExportContentKey = keyof ExportContent

/** U12-07：项目资料可分别勾选的类型（项目信息随资料固定生成） */
const DOC_KIND_LABEL: Record<ExportProjectDocKind, string> = {
  projectInfo: 'exports.docKinds.projectInfo',
  characters: 'exports.docKinds.characters',
  scenes: 'exports.docKinds.scenes',
  props: 'exports.docKinds.props',
  shots: 'exports.docKinds.shots',
  script: 'exports.docKinds.script',
}
const DOC_KIND_OPTIONS: ExportProjectDocKind[] = ['script', 'shots', 'characters', 'scenes', 'props']

const DOC_FORMAT_LABEL: Record<ExportProjectDocFormat, string> = {
  markdown: 'Markdown',
  json: 'JSON',
  csvMarkdown: 'CSV + Markdown',
}

/** U12-08：可修改的交付包顶层文件夹名称 */
const FOLDER_FIELDS: { key: keyof ExportFolderNames; labelKey: string }[] = [
  { key: 'info', labelKey: 'exports.folders.info' },
  { key: 'shotImage', labelKey: 'exports.folders.shotImage' },
  { key: 'shotVideo', labelKey: 'exports.folders.shotVideo' },
  { key: 'character', labelKey: 'exports.folders.character' },
  { key: 'scene', labelKey: 'exports.folders.scene' },
  { key: 'prop', labelKey: 'exports.folders.prop' },
  { key: 'otherMedia', labelKey: 'exports.folders.otherMedia' },
  { key: 'projectDocs', labelKey: 'exports.folders.projectDocs' },
]

function contentLabelOf(content: ExportContent): string {
  return (Object.keys(CONTENT_LABEL) as ExportContentKey[])
    .filter((k) => content[k])
    .map((k) => i18n.t(CONTENT_LABEL[k]))
    .join(' + ') || i18n.t('exports.content.none')
}

/** 06 其他素材的类型（§7.8：图片 / 视频 / 音频 / 其他） */
const OTHER_MEDIA_TYPE_LABEL: Record<ExportOtherMediaType, string> = {
  image: 'exports.media.image',
  video: 'exports.media.video',
  audio: 'exports.media.audio',
  other: 'exports.media.other',
}

const REVIEW_LABEL: Record<AssetReviewStatus, string> = {
  candidate: 'exports.review.candidate',
  pending_review: 'exports.review.pending_review',
  adopted: 'exports.review.adopted',
  rejected: 'exports.review.rejected',
  deleted: 'exports.review.deleted',
}

const REVIEW_CLASS: Record<AssetReviewStatus, string> = {
  candidate: 'c-pending',
  pending_review: 'c-pending',
  adopted: 'c-ok',
  rejected: 'c-missing',
  deleted: 'c-missing',
}

const STATUS_LABEL: Record<ExportStatus, string> = {
  queued: 'exports.status.queued',
  running: 'exports.status.running',
  done: 'exports.status.done',
  partial: 'exports.status.partial',
  failed: 'exports.status.failed',
  interrupted: 'exports.status.interrupted',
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
const RECORD_STATUS_FILTERS: { value: 'all' | ExportStatus; labelKey: string }[] = [
  { value: 'all', labelKey: 'exports.recordFilters.all' },
  { value: 'queued', labelKey: STATUS_LABEL.queued },
  { value: 'running', labelKey: STATUS_LABEL.running },
  { value: 'done', labelKey: STATUS_LABEL.done },
  { value: 'partial', labelKey: STATUS_LABEL.partial },
  { value: 'failed', labelKey: STATUS_LABEL.failed },
  { value: 'interrupted', labelKey: STATUS_LABEL.interrupted },
]

/** 进度阶段（U12-01）：只描述当前在做什么，不估算百分比 */
const PHASE_LABEL: Record<ExportProgress['phase'], string> = {
  prepare: 'exports.phases.prepare',
  copy: 'exports.phases.copy',
  manifest: 'exports.phases.manifest',
  done: 'exports.phases.done',
}

const NAMING_LABEL: Record<ExportNamingMode, string> = {
  unified: 'exports.naming.unified',
  original: 'exports.naming.original',
}

const WARN_LABEL: Record<ExportWarning['kind'], string> = {
  unaudited: 'exports.warnings.unaudited',
  noDefault: 'exports.warnings.noDefault',
  missingFile: 'exports.warnings.missingFile',
  nonDefault: 'exports.warnings.nonDefault',
  assetMissing: 'exports.warnings.assetMissing',
  nameConflict: 'exports.warnings.nameConflict',
}

/** 阻止级预检问题（源文件缺失 / 目录不可写 / 空间不足 / 镜头时长待补） */
const ISSUE_LABEL: Record<'missingFile' | 'dirNotWritable' | 'noSpace' | 'durationMissing', string> = {
  missingFile: 'exports.issues.missingFile',
  dirNotWritable: 'exports.issues.dirNotWritable',
  noSpace: 'exports.issues.noSpace',
  durationMissing: 'exports.issues.durationMissing',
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
  character: 'exports.assetTypes.character',
  scene: 'exports.assetTypes.scene',
  prop: 'exports.assetTypes.prop',
}

/** 与 `system.openPath` 的「没有 shell」提示一致；仅用于和主进程原文比较，不直接显示 */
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
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return i18n.t('exports.common.unknown')
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

/**
 * 共享校验函数 `folderNamesError` 返回的是中文原文；这里只按固定句式映射到
 * 当前语言的提示，其余内容原样返回（属于运行时文案，不是界面硬编码标签）。
 */
function folderErrorText(raw: string | null): string | null {
  if (!raw) return raw
  const edge = raw.match(/^文件夹名称不能有首尾空格：([\s\S]*)$/)
  if (edge) return i18n.t('exports.folderErrors.edgeSpaces', { name: edge[1] })
  const invalid = raw.match(/^文件夹名称不合法：([\s\S]*)（不能含 [^）]*）$/)
  if (invalid) {
    const name = invalid[1] === '（空）' ? i18n.t('exports.folderErrors.emptyName') : invalid[1]
    return i18n.t('exports.folderErrors.invalid', { name })
  }
  const duplicate = raw.match(/^文件夹名称重复：([\s\S]*) 与 ([A-Za-z]+) 都是「([\s\S]*)」$/)
  if (duplicate) {
    const field = FOLDER_FIELDS.find((f) => f.key === duplicate[2])
    return i18n.t('exports.folderErrors.duplicate', {
      first: duplicate[1],
      key: field ? i18n.t(field.labelKey) : duplicate[2],
      name: duplicate[3],
    })
  }
  return raw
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
  const { t } = useTranslation()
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
    ? t('exports.scope.shotsSelected', { count: selectedShots.length })
    : scope === 'episode'
      ? epLabel(episodes.find((e) => e.episodeBizId === episodeBizId)?.episodeNumber ?? 0)
      : t(SCOPE_LABEL.project)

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
    if (c.kind === 'all') return t('exports.categories.all')
    if (c.kind === 'image') return t('exports.categories.image')
    if (c.kind === 'video') return t('exports.categories.video')
    const ep = episodes.find((e) => e.episodeBizId === c.episodeBizId)
    return ep ? epLabel(ep.episodeNumber) : c.episodeBizId
  }

  function sceneLabelText(sceneNumber: number): string {
    const n = sceneNumber > 0 ? sceneNumber : 1
    return t('exports.materials.sceneLabel', { number: pad2(n) })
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
      setError(t('exports.errors.noEpisodes'))
      return
    }
    if (next === 'shots' && selectedShots.length === 0) {
      setError(t('exports.errors.pickShotFirst'))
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
      setFolderError(folderErrorText(err))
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
    if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return t('exports.material.durationMissing')
    return `${seconds.toFixed(1)}s`
  }

  function inputVersionLabel(item: ExportMaterialRow): string {
    if (!item.inputMediaVersionBizId) return t('exports.material.inputUnrecorded')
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
      throw new Error(t('exports.errors.noContent'))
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
      setError(t('exports.errors.selectProject'))
      return false
    }
    if (!hasContent) {
      setError(t('exports.errors.noContent'))
      return false
    }
    if (!packageName.trim()) {
      setError(t('exports.errors.packageNameEmpty'))
      return false
    }
    if (packageName.trim() !== packageName || /[<>:"/\\|?*\u0000-\u001F]/.test(packageName)) {
      setError(t('exports.errors.packageNameInvalid'))
      return false
    }
    if (scope === 'episode' && !episodeBizId) {
      setError(t('exports.errors.episodeMissing'))
      return false
    }
    if (scope === 'shots' && selectedShots.length === 0) {
      setError(t('exports.errors.shotsMissing'))
      return false
    }
    if (versionMode === 'manual' && (content.image || content.video || content.assets)
      && manualVersions.length === 0) {
      setError(t('exports.errors.manualVersionMissing'))
      return false
    }
    const rawFolderErr = folderNamesError(folderNames)
    if (rawFolderErr) {
      const folderErr = folderErrorText(rawFolderErr) ?? rawFolderErr
      setFolderError(folderErr)
      setError(folderErr)
      return false
    }
    setFolderError(null)
    if (includeProjectDocs && docKinds.length === 0) {
      setError(t('exports.errors.docKindsMissing'))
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
        title: t('exports.dialogs.pickTargetDir'),
        ...(defaultPath ? { defaultPath } : {}),
      })
      if (!r.path) {
        setNotice(t('exports.notices.pickDirCanceled'))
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
      const freeText = p.freeBytes === null
        ? t('exports.notices.freeUnknown')
        : t('exports.notices.freeRemaining', { size: formatBytes(p.freeBytes) })
      setNotice(
        t('exports.notices.planDone', {
          files: p.stats.items,
          size: sizeText,
          free: freeText,
          errors: p.errors.length,
          warnings: p.warnings.length,
        }),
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
      setError(t('exports.errors.targetDirMissing'))
      return
    }
    if (!plan) {
      setError(t('exports.errors.planStale'))
      return
    }
    if (plan.errors.length > 0) {
      setError(t('exports.errors.planBlocked', {
        count: plan.errors.length,
        message: plan.errors[0]?.message ?? '',
      }))
      return
    }
    if (plan.warnings.length > 0 && !ackWarnings) {
      setError(t('exports.errors.planWarningsUnacked'))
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
        t('exports.notices.runDone', {
          succeeded: r.succeeded,
          failed: r.failed,
          skipped: r.skipped,
        })
        + (r.reused > 0 ? t('exports.notices.reusedSuffix', { count: r.reused }) : ''),
      )
      if (r.failed > 0) {
        notifySticky(
          t('exports.notifications.partialFailed', {
            failed: r.failed,
            total: r.total,
            succeeded: r.succeeded,
            skipped: r.skipped,
          }),
          'warning',
          { mergeKey: 'export-failure' },
        )
      }
      await loadRecords()
    } catch (e) {
      const text = errText(e)
      setError(text)
      notifySticky(t('exports.notifications.runFailed', { error: text }), 'bad', { mergeKey: 'export-failure' })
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
    if (!r) { setError(t('exports.errors.selectProject')); return }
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
        t('exports.notices.resumeDone', {
          succeeded: rep.succeeded,
          reused: rep.reused,
          failed: rep.failed,
          skipped: rep.skipped,
        }),
      )
      if (rep.failed > 0) {
        notifySticky(
          t('exports.notifications.resumeStillFailed', { failed: rep.failed }),
          'warning',
          { mergeKey: 'export-failure' },
        )
      }
      await loadRecords()
    } catch (e) {
      const text = errText(e)
      setError(text)
      notifySticky(t('exports.notifications.resumeFailed', { error: text }), 'bad', { mergeKey: 'export-failure' })
    } finally {
      setBusy(null)
      setProgress(null)
    }
  }

  /** 部分失败后只重试失败项：写回同一交付目录，已成功文件不覆盖 */
  async function retryFailed(exportId: number): Promise<void> {
    const r = root.trim()
    if (!r) { setError(t('exports.errors.selectProject')); return }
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
        t('exports.notices.retryDone', {
          succeeded: report2.succeeded,
          failed: report2.failed,
          skipped: report2.skipped,
        })
        + (report2.reused > 0 ? t('exports.notices.reusedSuffix', { count: report2.reused }) : '')
        + t('exports.notices.retryDoneSuffix'),
      )
      if (report2.failed > 0) {
        notifySticky(
          t('exports.notifications.retryStillFailed', { failed: report2.failed }),
          'warning',
          { mergeKey: 'export-failure' },
        )
      }
      await loadRecords()
    } catch (e) {
      const text = errText(e)
      setError(text)
      notifySticky(t('exports.notifications.retryFailed', { error: text }), 'bad', { mergeKey: 'export-failure' })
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
        t('exports.notices.rerunLoaded', { packageName: r.packageName }),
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
        setNotice(t('exports.notices.folderOpened'))
        return
      }
      setMsg(r.error ?? t('exports.errors.openFolderFailed'))
      if (where === 'result' && r.error === OPEN_PATH_UNSUPPORTED) {
        setNotice(t('exports.notices.folderOpenUnsupported'))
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
      setOpenError(r.error ?? t('exports.errors.openManifestFailed'))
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
      setError(t('exports.errors.rerunNotFound'))
      return
    }
    await loadRerun(row)
  }

  /** U12-10：返回交付中心（清掉结果卡，回到配置区） */
  function returnToCenter(): void {
    setReport(null)
    setResumedFromId(null)
    setNotice(t('exports.notices.returnedToCenter'))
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
    setNotice(t('exports.notices.newDeliveryCreated'))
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
              aria-label={t('exports.material.selectVersionAria', { id: item.versionBizId })}
              title={pickable ? t('exports.material.pickTitle') : t('exports.material.pickDisabledTitle')}
            />
          )
          : (
            <input
              type="checkbox"
              checked={item.selectedByDefault}
              disabled
              onChange={() => { /* 默认勾选由 R-015 决定 */ }}
              title={t('exports.material.defaultTitle')}
              aria-label={t('exports.material.defaultSelectAria', { id: item.versionBizId })}
            />
          )}
        {item.mediaKind === 'image'
          ? (
            <span className="exp-thumb" title={item.relPath}>
              {thumbs[item.relPath]
                ? <img src={thumbs[item.relPath]} alt="" loading="lazy" />
                : <span className="exp-thumb-ph" aria-hidden>{t('exports.material.imagePlaceholder')}</span>}
            </span>
          )
          : (
            <span className="exp-thumb exp-thumb-video" title={t('exports.material.videoThumbTitle')}>
              <span aria-hidden>▶</span>
              <em>{durationText(item.duration)}</em>
            </span>
          )}
        <span className="chip c-rebound">
          {item.mediaKind === 'image' ? t('exports.media.image') : t('exports.media.video')}
        </span>
        <span className="muted">V{pad2(item.versionNo)}</span>
        {item.isDefault ? <span className="chip c-ok">{t('exports.material.defaultChip')}</span> : null}
        <span className={`chip ${REVIEW_CLASS[item.reviewStatus]}`}>
          {t(REVIEW_LABEL[item.reviewStatus])}
        </span>
        {item.mediaKind === 'video' && (
          <span className="muted">{t('exports.material.inputImage', { version: inputVersionLabel(item) })}</span>
        )}
        {item.fileState === 'missing' && <span className="chip c-missing">{t(WARN_LABEL.missingFile)}</span>}
        {/* 这里显示的是交付后的文件名（与交付包一致）；原始素材名放在悬停提示里 */}
        <span
          className="exp-material-file"
          title={t('exports.material.fileTitle', {
            name: basenameOf(item.destRelPath ?? '') || item.fileName,
            fileName: item.fileName,
            relPath: item.relPath,
          })}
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
          <h1>{t('exports.title')}</h1>
          <p className="muted">{t('exports.subtitle')}</p>
        </div>
        <div className="exp-topbar-actions">
          <button className="ghost" onClick={() => void openDrawer()}>
            {t('exports.topbar.history')}{records.length > 0 ? ` · ${records.length}` : ''}
          </button>
          <button className="ghost" disabled={working} onClick={newDelivery}>
            {t('exports.topbar.newDelivery')}
          </button>
          <button className="ghost" disabled={working} onClick={refresh}>
            {t('exports.topbar.refresh')}
          </button>
        </div>
      </header>

      {error && <p className="exp-error">{error}</p>}
      {notice && <p className="muted">{notice}</p>}

      {interruptedRecords.length > 0 && (
        <div className="exp-interrupted" role="status">
          <span>
            {t('exports.interrupted.summary', { count: interruptedRecords.length })}
          </span>
          <button
            className="ghost"
            disabled={working}
            onClick={() => void resumeDelivery(interruptedRecords[0])}
          >
            {busy === 'resume'
              ? t('exports.busy.resuming')
              : t('exports.interrupted.resumeLatest', { packageName: interruptedRecords[0].packageName })}
          </button>
          <button className="ghost" onClick={() => void openDrawer()}>{t('exports.interrupted.viewAll')}</button>
        </div>
      )}

      <div className="exp-layout2">
        {/* ---------- 左：分类（水平筛选条，设计稿左栏顶部） ---------- */}
        <aside className="card exp-cats">
          <h2>{t('exports.categories.title')}</h2>
          <div className="exp-cat-list inline">
            <button
              className={category.kind === 'all' ? 'on' : 'ghost'}
              onClick={() => pickCategory({ kind: 'all' })}
            >
              {t('exports.categories.all')}
              <span className="exp-cat-count">{counts.all}</span>
            </button>
            <button
              className={category.kind === 'image' ? 'on' : 'ghost'}
              onClick={() => pickCategory({ kind: 'image' })}
            >
              {t('exports.categories.image')}
              <span className="exp-cat-count">{counts.images}</span>
            </button>
            <button
              className={category.kind === 'video' ? 'on' : 'ghost'}
              onClick={() => pickCategory({ kind: 'video' })}
            >
              {t('exports.categories.video')}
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
            <span>{t('exports.categories.adoptedCount', { count: counts.adopted })}</span>
            <span>{t('exports.categories.defaultCount', { count: counts.defaultVersions })}</span>
            <span>{t('exports.categories.pendingCount', { count: counts.pending })}</span>
            <span>{t('exports.categories.assetCount', { count: counts.assets })}</span>
          </div>
        </aside>

        {/* ---------- 中：项目 → 集 → 场 → 镜头（U12-04） ---------- */}
        <section className="card exp-materials">
          <div className="exp-material-head">
            <h2>
              {categoryName(category)}
              <span className="muted">{t('exports.materials.shotVersionCount', { count: sortedItems.length })}</span>
            </h2>
            <span className="muted">{t('exports.materials.exportScope', { scope: scopeName })}</span>
          </div>
          {materials && (
            <div className="exp-project-head" title={t('exports.materials.groupTitle')}>
              <span className="exp-crumb-project">{materials.projectName || t('exports.materials.projectFallback')}</span>
              <span className="muted">
                {t('exports.materials.groupSummary', {
                  episodes: groups.length,
                  scenes: groups.reduce((n, g) => n + g.sceneCount, 0),
                  shots: groups.reduce((n, g) => n + g.shotCount, 0),
                })}
              </span>
            </div>
          )}

          {!root.trim() && <p className="empty">{t('exports.materials.noProject')}</p>}
          {root.trim() && materials === null && <p className="empty">{t('exports.materials.loading')}</p>}
          {root.trim() && materials !== null && allItems.length === 0 && (
            <p className="empty">
              {t('exports.materials.noItems')}
            </p>
          )}
          {root.trim() && emptyNoAdopted && (
            <p className="empty">
              {t('exports.materials.noAdopted')}
            </p>
          )}
          {root.trim() && materials !== null && allItems.length > 0 && sortedItems.length === 0
            && assetGroups.length === 0 && (
            <p className="empty">{t('exports.materials.emptyCategory')}</p>
          )}

          <div className="exp-material-groups">
            {groups.map((g) => (
              <div className="exp-material-ep" key={g.episodeBizId}>
                <div className="exp-material-ep-head">
                  <b>{g.label}</b>
                  {g.title && <span className="muted">{g.title}</span>}
                  <span className="muted">{t('exports.materials.sceneShotSummary', {
                    scenes: g.sceneCount,
                    shots: g.shotCount,
                  })}</span>
                </div>
                {g.scenes.map((scene) => {
                  const sceneIds = sceneShotIds.get(sceneKeyOf(g.episodeBizId, scene.sceneNumber))
                    ?? shotIdsOfScene(scene)
                  const allOn = isSceneSelected(selectedShots, sceneIds)
                  return (
                    <div className="exp-scene" key={`${g.episodeBizId}:${scene.sceneNumber}`}>
                      <div className={`exp-scene-head${allOn ? ' on' : ''}`}>
                        <label className="exp-shot-pick" title={t('exports.materials.scenePickTitle')}>
                          <input
                            type="checkbox"
                            checked={allOn}
                            onChange={(e) => toggleScene(sceneIds, e.target.checked)}
                            aria-label={t('exports.materials.scenePickAria', {
                              episode: g.label,
                              scene: sceneLabelText(scene.sceneNumber),
                            })}
                          />
                          {t('exports.materials.scenePickLabel')}
                        </label>
                        <b>{sceneLabelText(scene.sceneNumber)}</b>
                        <span className="muted">{t('exports.materials.shotCountShort', { count: sceneIds.length })}</span>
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
                            <label className="exp-shot-pick" title={t('exports.materials.shotPickTitle')}>
                              <input
                                type="checkbox"
                                checked={selectedShots.includes(s.shotBizId)}
                                onChange={() => toggleShot(s.shotBizId)}
                                aria-label={t('exports.materials.shotPickAria', {
                                  episode: g.label,
                                  shot: shotLabelOf(s.shotNumber),
                                })}
                              />
                              {t('exports.materials.shotPickLabel')}
                            </label>
                            <b>{g.label} / {shotLabelOf(s.shotNumber)}</b>
                            <span className={`chip ${imageAdopted ? 'c-ok' : 'c-pending'}`}>
                              {imageAdopted
                                ? t('exports.materials.imageAdopted')
                                : t('exports.materials.imageNotAdopted')}
                            </span>
                            <span className={`chip ${videoAdopted ? 'c-ok' : 'c-pending'}`}>
                              {videoAdopted
                                ? t('exports.materials.videoAdopted')
                                : t('exports.materials.videoNotAdopted')}
                            </span>
                            <span className="muted">{t('exports.materials.deliverableCount', { count: deliverable })}</span>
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
                  <b>{t('exports.materials.assetsTitle')}</b>
                  <span className="muted">{t('exports.materials.assetsCount', { count: assetGroups.length })}</span>
                </div>
                {assetGroups.map((group) => (
                  <div
                    className="exp-shot-block"
                    key={`${group.assetType}:${group.assetBizId}`}
                  >
                    <div className="exp-shot-block-head">
                      <b>
                        {t(ASSET_TYPE_LABEL[group.assetType as Exclude<ExportAssetType, 'shot'>])}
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
          <h2>{t('exports.config.title')}</h2>

          <div className="exp-config-block">
            <span className="exp-config-label">{t('exports.config.scope')}</span>
            <div className="exp-seg">
              {(['project', 'episode', 'shots'] as ExportScope[]).map((s) => (
                <button
                  key={s}
                  className={scope === s ? 'on' : 'ghost'}
                  onClick={() => pickScope(s)}
                >
                  {t(SCOPE_LABEL[s])}
                </button>
              ))}
            </div>
            {scope === 'episode' && (
              <select
                className="exp-select"
                value={episodeBizId}
                onChange={(e) => { setEpisodeBizId(e.target.value); invalidate() }}
                aria-label={t('exports.config.episodeSelectAria')}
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
                <span className="muted">{t('exports.scope.shotsSelected', { count: selectedShots.length })}</span>
                <button className="ghost" onClick={clearShotSelection}>{t('exports.config.clearSelection')}</button>
              </div>
            )}
            {!hasShotSelection && (
              <p className="muted exp-hint">
                {t('exports.config.shotHint')}
              </p>
            )}
          </div>

          <div className="exp-config-block">
            <span className="exp-config-label">{t('exports.config.content')}</span>
            <div className="exp-config-row exp-content-checks">
              <label className="exp-check">
                <input type="checkbox" checked={includeImage} onChange={() => toggleContent('image')} />
                {t('exports.media.image')}
              </label>
              <label className="exp-check">
                <input type="checkbox" checked={includeVideo} onChange={() => toggleContent('video')} />
                {t('exports.media.video')}
              </label>
              <label className="exp-check">
                <input type="checkbox" checked={includeAssetRefs} onChange={() => toggleContent('assets')} />
                {t('exports.content.assets')}
              </label>
              <label className="exp-check">
                <input type="checkbox" checked={includeOtherMedia} onChange={() => toggleContent('otherMedia')} />
                {t('exports.content.otherMedia')}
              </label>
              <label className="exp-check">
                <input type="checkbox" checked={includeProjectDocs} onChange={() => toggleContent('projectDocs')} />
                {t('exports.content.projectDocs')}
              </label>
            </div>
            {includeOtherMedia && (
              <div className="exp-other-media">
                <p className="muted exp-hint">
                  {t('exports.config.otherMediaHint', { count: otherMediaCandidates.length })}
                </p>
                {otherMediaCandidates.length === 0 && (
                  <p className="empty">{t('exports.config.otherMediaEmpty')}</p>
                )}
                {otherMediaCandidates.length > 0 && (
                  <div className="exp-other-filters" role="group" aria-label={t('exports.config.otherMediaFilterAria')}>
                    <input
                      className="path-input"
                      value={otherFilterName}
                      placeholder={t('exports.config.otherMediaNamePlaceholder')}
                      aria-label={t('exports.config.otherMediaNameAria')}
                      onChange={(e) => setOtherFilterName(e.target.value)}
                    />
                    <select
                      className="exp-select"
                      value={otherFilterType}
                      aria-label={t('exports.config.otherMediaTypeAria')}
                      onChange={(e) => setOtherFilterType(e.target.value as 'all' | ExportOtherMediaType)}
                    >
                      <option value="all">{t('exports.config.typeAll')}</option>
                      {(['image', 'video', 'audio', 'other'] as ExportOtherMediaType[]).map((mediaType) => (
                        <option key={mediaType} value={mediaType}>{t(OTHER_MEDIA_TYPE_LABEL[mediaType])}</option>
                      ))}
                    </select>
                    <select
                      className="exp-select"
                      value={otherFilterSource}
                      aria-label={t('exports.config.otherMediaSourceAria')}
                      onChange={(e) => setOtherFilterSource(e.target.value as 'all' | 'imported' | 'generated')}
                    >
                      <option value="all">{t('exports.config.sourceAll')}</option>
                      <option value="imported">{t('exports.config.sourceImported')}</option>
                      <option value="generated">{t('exports.config.sourceGenerated')}</option>
                    </select>
                    <span className="muted">{t('exports.config.otherMediaShowing', {
                      visible: visibleOtherMedia.length,
                      total: otherMediaCandidates.length,
                    })}</span>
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
                      <span className="muted">{t(OTHER_MEDIA_TYPE_LABEL[m.mediaType] ?? 'exports.media.other')}</span>
                      <span className="muted">{m.sourceType === 'generated'
                        ? t('exports.config.sourceGenerated')
                        : t('exports.config.sourceImported')}</span>
                      <span className="muted exp-size">{formatSize(m.size)}</span>
                      {m.fileState === 'missing' && <span className="chip c-missing">{t(WARN_LABEL.missingFile)}</span>}
                    </label>
                  ))}
                </div>
              </div>
            )}
            {includeProjectDocs && (
              <div className="exp-doc-options">
                <p className="muted exp-hint">
                  {t('exports.config.docsHint')}
                </p>
                <div className="exp-config-row exp-content-checks">
                  {DOC_KIND_OPTIONS.map((kind) => (
                    <label className="exp-check" key={kind}>
                      <input
                        type="checkbox"
                        checked={docKinds.includes(kind)}
                        onChange={() => toggleDocKind(kind)}
                      />
                      {t(DOC_KIND_LABEL[kind])}
                    </label>
                  ))}
                </div>
                <div className="exp-config-row">
                  <span className="muted">{t('exports.config.docFormatLabel')}</span>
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
                  {t('exports.config.docsExportHint')}
                </p>
              </div>
            )}
            {!hasContent && (
              <p className="exp-error">
                {t('exports.config.noContent')}
              </p>
            )}
          </div>

          <div className="exp-config-block">
            <span className="exp-config-label">{t('exports.config.packageName')}</span>
            <input
              className="path-input"
              value={packageName}
              maxLength={80}
              onChange={(e) => { setPackageName(e.target.value); setPlan(null); setReport(null) }}
              placeholder={materials?.defaultPackageName ?? t('exports.config.packageNamePlaceholder')}
              aria-label={t('exports.config.packageName')}
            />
            <p className="muted exp-hint">
              {t('exports.config.packageNameHint')}
            </p>
          </div>

          {/* U12-03 命名规则：统一交付命名（默认）/ 保留原始文件名 */}
          <div className="exp-config-block">
            <span className="exp-config-label">{t('exports.config.naming')}</span>
            <div className="exp-seg">
              {(['unified', 'original'] as ExportNamingMode[]).map((mode) => (
                <button
                  key={mode}
                  className={namingMode === mode ? 'on' : 'ghost'}
                  onClick={() => pickNamingMode(mode)}
                >
                  {t(NAMING_LABEL[mode])}
                </button>
              ))}
            </div>
            <p className="muted exp-hint">
              {namingMode === 'unified'
                ? t('exports.config.namingUnifiedHint')
                : t('exports.config.namingOriginalHint')}
            </p>
            <p className="muted exp-hint">
              {t('exports.config.namingListHint')}
            </p>
          </div>

          {/* U12-08 文件夹名称：用户可改；只影响本次交付，记录里保存以便再次交付还原 */}
          <div className="exp-config-block">
            <div className="exp-config-row">
              <span className="exp-config-label">{t('exports.config.folders')}</span>
              <button className="ghost" onClick={() => setFoldersOpen((v) => !v)}>
                {foldersOpen ? t('exports.config.foldersCollapse') : t('exports.config.foldersEdit')}
              </button>
              {foldersOpen && (
                <button className="ghost" onClick={resetFolderNames}>{t('exports.config.foldersReset')}</button>
              )}
            </div>
            {foldersOpen && (
              <div className="exp-folder-names">
                {FOLDER_FIELDS.map(({ key, labelKey }) => (
                  <label className="exp-check exp-folder-row" key={key}>
                    <span className="muted">{t(labelKey)}</span>
                    <input
                      className="path-input"
                      value={folderNames[key]}
                      maxLength={60}
                      aria-label={t('exports.config.folderNameAria', { label: t(labelKey) })}
                      onChange={(e) => patchFolderName(key, e.target.value)}
                    />
                  </label>
                ))}
                {folderError && <p className="exp-error">{folderError}</p>}
              </div>
            )}
            {!foldersOpen && (
              <p className="muted exp-hint">
                {t('exports.config.foldersDefaultHint')}
              </p>
            )}
          </div>

          <div className="exp-config-block">
            <span className="exp-config-label">{t('exports.config.version')}</span>
            <div className="exp-config-row">
              {VERSION_MODES.map((m) => (
                <button
                  key={m.mode}
                  className={versionMode === m.mode ? 'on' : 'ghost'}
                  onClick={() => pickVersionMode(m.mode)}
                >
                  {t(m.labelKey)}
                </button>
              ))}
            </div>
            {versionMode === 'manual'
              ? (
                <>
                  <div className="exp-config-row">
                    <span className="muted">{t('exports.config.manualCount', { count: manualVersions.length })}</span>
                    <button
                      className="ghost"
                      disabled={adoptedRows.length === 0}
                      onClick={() => {
                        setManualVersions(adoptedRows.map((i) => i.versionBizId))
                        invalidate()
                      }}
                    >
                      {t('exports.config.selectAllAdopted')}
                    </button>
                    <button
                      className="ghost"
                      disabled={manualVersions.length === 0}
                      onClick={() => { setManualVersions([]); invalidate() }}
                    >
                      {t('exports.config.clear')}
                    </button>
                  </div>
                  <p className="muted exp-hint">
                    {t('exports.config.manualHint')}
                  </p>
                </>
              )
              : (
                <p className="muted exp-hint">
                  {t('exports.config.defaultVersionHint')}
                </p>
              )}
          </div>

          <div className="exp-config-block">
            <span className="exp-config-label">{t('exports.config.targetDirLabel')}</span>
            <div className="exp-config-row">
              <input
                className="path-input"
                value={targetDir}
                onChange={(e) => { setTargetDir(e.target.value); setPlan(null); setReport(null) }}
                placeholder={t('exports.config.targetDirPlaceholder')}
              />
              <button className="ghost" onClick={() => void pickTargetDir()}>{t('exports.config.pickDir')}</button>
            </div>
            <p className="muted exp-hint">
              {t('exports.config.targetDirHint')}
            </p>
          </div>

          {/* U12-01 交付进度：只按主进程真实完成数量画；没事件时不显示百分比 */}
          {working && (busy === 'run' || busy === 'retry' || busy === 'resume') && (
            <div className="exp-config-block exp-progress-block" aria-live="polite">
              <span className="exp-config-label">{t('exports.progress.title')}</span>
              {progress === null
                ? (
                  <>
                    <Progress indeterminate label={t('exports.busy.exporting')} />
                    <p className="muted exp-hint">
                      {t('exports.progress.indeterminateHint')}
                    </p>
                  </>
                )
                : (
                  <>
                    <Progress
                      value={progress.total > 0 ? (progress.done / progress.total) * 100 : 0}
                      indeterminate={progress.total === 0}
                      label={t('exports.progress.label', {
                        phase: t(PHASE_LABEL[progress.phase]),
                        done: progress.done,
                        total: progress.total,
                      })}
                    />
                    <div className="exp-summary">
                      <span className="muted">{t('exports.progress.phase')} <b>{t(PHASE_LABEL[progress.phase])}</b></span>
                      <span className="muted">{t('exports.progress.totalFiles')} <b>{progress.total}</b></span>
                      <span className="muted">{t('exports.progress.done')} <b className="v good">{progress.done}</b></span>
                      <span className="muted">{t('exports.progress.failed')} <b className={progress.failed > 0 ? 'v bad' : ''}>{progress.failed}</b></span>
                    </div>
                    {progress.currentFile && (
                      <p className="muted exp-hint exp-current-file" title={progress.currentFile}>
                        {t('exports.progress.currentFile', { file: progress.currentFile })}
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
            <span className="exp-config-label">{t('exports.preview.title')}</span>
            {!hasContent && <p className="empty">{t('exports.preview.noContent')}</p>}
            {hasContent && previewBusy && !previewPlan && <p className="muted">{t('exports.preview.computing')}</p>}
            {hasContent && previewError && (
              <p className="exp-error">{t('exports.preview.error', { error: previewError })}</p>
            )}
            {hasContent && previewPlan && (
              <>
                <pre className="exp-tree">{planTreeText(previewPlan)}</pre>
                <div className="exp-summary">
                  <span>{t('exports.preview.shots')} <b>{previewPlan.stats.shots}</b></span>
                  <span>{t('exports.preview.files')} <b>{previewPlan.stats.items}</b></span>
                  <span className="muted">{t('exports.preview.imagesVideos', {
                    images: previewPlan.stats.images,
                    videos: previewPlan.stats.videos,
                  })}</span>
                  <span className="muted">{t('exports.preview.assets', { assets: previewPlan.stats.assets })}</span>
                  <span className="muted">
                    {t('exports.preview.otherMediaDocs', {
                      otherMedia: previewPlan.stats.otherMedia,
                      audio: previewPlan.stats.audio,
                      docs: previewPlan.stats.projectDocs,
                    })}
                  </span>
                  <span className="muted">{t('exports.preview.totalSize', {
                    size: formatBytes(previewPlan.totalBytes),
                  })}</span>
                </div>
                <p className="muted exp-hint">
                  {t('exports.preview.selectedSummary', {
                    count: selectedShots.length,
                    skipped: previewPlan.stats.skipped,
                  })}
                </p>
              </>
            )}
          </div>

          <div className="exp-config-block">
            <span className="exp-config-label">{t('exports.check.title')}</span>
            {!plan && (
              <p className="muted exp-hint">
                {t('exports.check.hint')}
              </p>
            )}
            {redeliverFromId !== null && (
              <div className="row-actions">
                <span className="muted exp-hint">
                  {t('exports.check.redeliverHint')}
                </span>
                <button
                  className="ghost"
                  onClick={() => {
                    setRedeliverFromId(null)
                    setNotice(t('exports.notices.exitRedeliver'))
                  }}
                >
                  {t('exports.check.cancelRedeliver')}
                </button>
              </div>
            )}

            {plan && (
              <div className="exp-plan">
                <div className="exp-summary">
                  <span>{t('exports.plan.shots')} <b>{plan.stats.shots}</b></span>
                  <span>{t('exports.plan.files')} <b>{plan.stats.items}</b></span>
                  <span className="muted">{t('exports.plan.imagesVideos', {
                    images: plan.stats.images,
                    videos: plan.stats.videos,
                  })}</span>
                  <span className="muted">{t('exports.plan.assets', { assets: plan.stats.assets })}</span>
                  <span className="muted">
                    {t('exports.plan.otherMediaDocs', {
                      otherMedia: plan.stats.otherMedia,
                      audio: plan.stats.audio,
                      docs: plan.stats.projectDocs,
                    })}
                  </span>
                  <span className="muted">{t('exports.plan.skipped', { count: plan.stats.skipped })}</span>
                  <span className="muted">{t('exports.plan.packageName', { name: plan.packageName })}</span>
                </div>

                <div className="exp-plan-size" role="group" aria-label={t('exports.plan.sizeAria')}>
                  <span>{t('exports.plan.estimatedTotal')} <b>{formatBytes(plan.totalBytes)}</b></span>
                  <span>
                    {t('exports.plan.freeSpace')}{' '}
                    <b className={plan.errors.some((e) => e.kind === 'noSpace') ? 'v bad' : undefined}>
                      {plan.freeBytes === null ? t('exports.plan.freeUnknown') : formatBytes(plan.freeBytes)}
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
                    <b>{t('exports.check.errorsTitle', { count: plan.errors.length })}</b>
                    <span className="muted">
                      {plan.errors.length > 0 ? t('exports.check.errorsResolve') : t('exports.check.errorsNone')}
                    </span>
                  </div>
                  {plan.errors.length > 0 && (
                    <ul className="exp-warn-list">
                      {plan.errors.map((issue, i) => (
                        <li key={`${issue.kind}:${issue.assetBizId ?? issue.label}:${i}`}>
                          <span className="chip c-missing">{t(ISSUE_LABEL[issue.kind])}</span>
                          <b className="exp-warn-label">{issue.label}</b>
                          <span>{issue.message}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className={`exp-check-group${plan.warnings.length > 0 ? ' warn' : ' ok'}`}>
                  <div className="exp-check-head">
                    <b>{t('exports.check.warningsTitle', { count: plan.warnings.length })}</b>
                    <span className="muted">
                      {plan.warnings.length > 0 ? t('exports.check.warningsContinue') : t('exports.check.warningsNone')}
                    </span>
                  </div>
                  {plan.warnings.length === 0
                    ? <p className="empty">{t('exports.check.warningsNone')}</p>
                    : (
                      <>
                        <div className="exp-warn-counts">
                          <span className={`chip ${WARN_CLASS.unaudited}`}>{t('exports.check.counts.unaudited', {
                            count: plan.stats.unaudited,
                          })}</span>
                          <span className={`chip ${WARN_CLASS.noDefault}`}>{t('exports.check.counts.noDefault', {
                            count: plan.stats.noDefault,
                          })}</span>
                          <span className={`chip ${WARN_CLASS.nonDefault}`}>{t('exports.check.counts.nonDefault', {
                            count: plan.stats.nonDefault,
                          })}</span>
                          <span className={`chip ${WARN_CLASS.assetMissing}`}>{t('exports.check.counts.assetMissing', {
                            count: plan.stats.assetMissing,
                          })}</span>
                          <span className={`chip ${WARN_CLASS.nameConflict}`}>{t('exports.check.counts.nameConflict', {
                            count: plan.stats.nameConflicts,
                          })}</span>
                        </div>
                        <ul className="exp-warn-list">
                          {plan.warnings.map((w, i) => (
                            <li key={`${w.kind}:${w.assetBizId}:${i}`}>
                              <span className={`chip ${WARN_CLASS[w.kind]}`}>{t(WARN_LABEL[w.kind])}</span>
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
                            {t('exports.check.ack', { count: plan.warnings.length })}
                          </label>
                        )}
                      </>
                    )}
                </div>

                {plan.skipped.length > 0 && (
                  <details className="exp-details">
                    <summary>{t('exports.check.skippedDetails', { count: plan.skipped.length })}</summary>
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
            {t('exports.report.title')}
            <StatusChip status={STATUS_CHIP[report.status]} label={t(STATUS_LABEL[report.status])} />
          </h2>
          <div className="exp-summary">
            <span>{t('exports.report.packageName')} <b>{report.packageName}</b></span>
            <span>{t('exports.report.files')} <b>{report.total}</b></span>
            <span>{t('exports.report.succeeded')} <b className="v good">{report.succeeded}</b></span>
            <span>{t('exports.report.failed')} <b className={report.failed > 0 ? 'v bad' : 'muted'}>{report.failed}</b></span>
            <span>{t('exports.report.skipped')} <b>{report.skipped}</b></span>
            {report.reused > 0 && <span className="muted">{t('exports.report.reused')} <b>{report.reused}</b></span>}
            <span className="muted">{t('exports.report.totalSize')} <b>{formatBytes(report.totalBytes)}</b></span>
            <span className="muted">{t('exports.report.finishedAt')} <b>{formatTime(report.finishedAt)}</b></span>
            <span className="muted">{t('exports.report.naming')} {t(NAMING_LABEL[report.namingMode])}</span>
          </div>
          <div className="exp-path-row">
            <span className="muted">{t('exports.report.dir')}</span>
            <code className="exp-path">{report.packageDir}</code>
            <button className="ghost" onClick={() => void openFolder(report.packageDir, 'result')}>
              {t('exports.actions.openFolder')}
            </button>
          </div>
          {openError && <p className="exp-error">{t('exports.report.openFailed', { error: openError })}</p>}
          {report.manifestPath && (
            <div className="exp-path-row">
              <span className="muted">{t('exports.report.manifest')}</span>
              <code className="exp-path">{report.manifestPath}</code>
              <button className="ghost" onClick={() => void openManifest(report.manifestPath!)}>
                {t('exports.report.openManifest')}
              </button>
            </div>
          )}
          <div className="row-actions">
            <button className="ghost" disabled={working} onClick={() => void againFromReport()}>
              {t('exports.report.again')}
            </button>
            <button className="ghost" disabled={working} onClick={returnToCenter}>
              {t('exports.report.back')}
            </button>
            <span className="muted">{t('exports.report.againHint')}</span>
          </div>
          {report.failures.length > 0 && (
            <>
              <h3 className="exp-subhead">{t('exports.report.failuresTitle', { count: report.failures.length })}</h3>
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
                ? t('exports.report.resumedNote', { id: report.retryOfExportId })
                : t('exports.report.retryNote', { id: report.retryOfExportId })}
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
                {busy === 'retry' ? t('exports.busy.retrying') : t('exports.actions.retryFailed')}
              </Button>
              <span className="muted">{t('exports.report.retryHint')}</span>
            </div>
          )}
          <p className="muted">
            {t('exports.report.footerHint')}
          </p>
        </section>
      )}

      {/* U12-05 / §5.2 §11.1：底部固定 72px 交付操作栏；小窗口也保持可见 */}
      <footer className="exp-actionbar" aria-label={t('exports.actionbar.aria')}>
        <div className="exp-actionbar-info">
          <b className="exp-actionbar-name">{packageName.trim() || t('exports.actionbar.unnamed')}</b>
          <span className="muted exp-actionbar-dir" title={targetDir || t('exports.actionbar.noTargetDir')}>
            {targetDir.trim() || t('exports.actionbar.noTargetDir')}
          </span>
          <span className="muted">
            {contentLabelOf(content)} · {t(NAMING_LABEL[namingMode])}
          </span>
          {plan
            ? (
              <span className={plan.errors.length > 0 ? 'v bad' : plan.warnings.length > 0 ? 'v warn' : 'v good'}>
                {plan.errors.length > 0
                  ? t('exports.actionbar.blocked', { count: plan.errors.length })
                  : plan.warnings.length > 0
                    ? t('exports.actionbar.warnings', { count: plan.warnings.length })
                    : t('exports.actionbar.passed')}
              </span>
            )
            : <span className="muted">{t('exports.actionbar.notChecked')}</span>}
        </div>
        <div className="exp-actionbar-buttons">
          <Button
            variant="primary"
            disabled={working}
            loading={busy === 'plan'}
            onClick={() => void onPlan()}
          >
            {busy === 'plan' ? t('exports.busy.checking') : t('exports.actionbar.check')}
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
            {busy === 'run' ? t('exports.busy.exporting') : t('exports.actionbar.run')}
          </Button>
        </div>
      </footer>

      {drawerOpen && (
        <Drawer
          title={<span>{t('exports.drawer.title')} <span className="muted">{t('exports.drawer.count', { count: records.length })}</span></span>}
          size="complex"
          ariaLabel={t('exports.drawer.aria')}
          onClose={() => setDrawerOpen(false)}
        >
          {drawerOpenError && <p className="exp-error">{drawerOpenError}</p>}
          {records.length === 0 && <EmptyState title={t('exports.drawer.empty')} />}

          {records.length > 0 && (
            <div className="exp-record-filter" role="group" aria-label={t('exports.drawer.filterAria')}>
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
                    {t(f.labelKey)}
                    <span className="exp-cat-count">{count}</span>
                  </button>
                )
              })}
            </div>
          )}

          {records.length > 0 && filteredRecords.length === 0 && (
            <p className="empty">{t('exports.drawer.filterEmpty')}</p>
          )}

          <div className="exp-record-list">
              {filteredRecords.map((r) => (
                <div
                  className={`exp-record${activeRecordId === r.id ? ' on' : ''}`}
                  key={r.id}
                >
                  <div className="exp-record-main">
                    <StatusChip status={STATUS_CHIP[r.status]} label={t(STATUS_LABEL[r.status])} />
                    <b>{r.packageName}</b>
                    <span className="muted">{r.bizId}</span>
                    <span className="muted">{formatTime(r.createdAt)}</span>
                  </div>
                  <div className="exp-record-meta">
                    <span>{t(SCOPE_LABEL[r.scope])} · {contentLabelOf(r.content)}</span>
                    <span>{t('exports.drawer.summary', {
                      succeeded: r.succeeded,
                      failed: r.failed,
                      skipped: r.skipped,
                      total: r.total,
                    })}</span>
                  </div>
                  <div className="exp-record-meta">
                    <code className="exp-path" title={r.targetDir}>{r.targetDir}</code>
                    <button className="ghost" onClick={() => void selectRecord(r.id)}>{t('exports.drawer.details')}</button>
                    <button className="ghost" onClick={() => void loadRerun(r)}>{t('exports.drawer.again')}</button>
                    {r.status === 'interrupted' && (
                      <button
                        className="ghost"
                        disabled={working}
                        title={t('exports.drawer.resumeTitle')}
                        onClick={() => void resumeDelivery(r)}
                      >
                        {busy === 'resume' ? t('exports.busy.resuming') : t('exports.drawer.resume')}
                      </button>
                    )}
                    {r.failed > 0 && (
                      <button className="ghost" disabled={working} onClick={() => void retryFailed(r.id)}>
                        {t('exports.actions.retryFailed')}
                      </button>
                    )}
                    <button
                      className="ghost"
                      onClick={() => void openFolder(r.targetDir, 'drawer')}
                    >
                      {t('exports.actions.openFolder')}
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {detail && (
              <div className="exp-record-detail">
                <h3 className="exp-subhead">{t('exports.drawer.detailTitle', { count: detail.items.length })}</h3>
                <div className="exp-summary">
                  <span>{t('exports.drawer.name')} <b>{detail.record.packageName}</b></span>
                  <span className="muted">{t('exports.drawer.created', { time: formatTime(detail.record.createdAt) })}</span>
                  <span className="muted">{t('exports.drawer.finished', { time: formatTime(detail.record.finishedAt) })}</span>
                </div>
                <div className="exp-record-meta">
                  <span>{t(SCOPE_LABEL[detail.rerun.scope])} · {contentLabelOf(detail.rerun.content)}</span>
                  <span>
                    {detail.rerun.versionMode === 'manual'
                      ? t('exports.drawer.manualVersions', { count: detail.rerun.manualVersions.length })
                      : t('exports.versionModes.default')}
                  </span>
                  <span>{t(NAMING_LABEL[detail.rerun.namingMode])}</span>
                  <span>{t('exports.drawer.targetDir', { dir: detail.rerun.targetDir })}</span>
                </div>
                <div className="row-actions">
                  <button className="ghost" onClick={() => void loadRerun(detail.record, detail)}>{t('exports.drawer.again')}</button>
                  {detail.record.status === 'interrupted' && (
                    <button
                      className="ghost"
                      disabled={working}
                      title={t('exports.drawer.resumeTitle')}
                      onClick={() => void resumeDelivery(detail.record)}
                    >
                      {busy === 'resume' ? t('exports.busy.resuming') : t('exports.drawer.resume')}
                    </button>
                  )}
                  {detail.record.failed > 0 && (
                    <button className="ghost" disabled={working} onClick={() => void retryFailed(detail.record.id)}>
                      {t('exports.actions.retryFailed')}
                    </button>
                  )}
                  <span className="muted">{t('exports.drawer.againHint')}</span>
                </div>
                <ul className="exp-detail-list">
                  {detail.items.map((it, i) => (
                    <li key={`${it.versionBizId ?? 'x'}:${i}`}>
                      <span className={`chip ${it.status === 'done' ? 'c-ok' : it.status === 'failed' ? 'c-missing' : 'c-pending'}`}>
                        {it.status === 'done'
                          ? t('exports.drawer.itemDelivered')
                          : it.status === 'failed'
                            ? t('exports.drawer.itemFailed')
                            : t('exports.drawer.itemSkipped')}
                      </span>
                      <span className="muted">{it.assetType === 'shot'
                        ? t('exports.drawer.itemKindShot')
                        : t(ASSET_TYPE_LABEL[it.assetType as Exclude<ExportAssetType, 'shot'>])}</span>
                      <span className="muted">{it.mediaKind === 'image'
                        ? t('exports.media.image')
                        : it.mediaKind === 'video' ? t('exports.media.video') : '—'}</span>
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
                  {t('exports.drawer.snapshotHint')}
                </p>
              </div>
            )}
        </Drawer>
      )}
    </div>
  )
}
