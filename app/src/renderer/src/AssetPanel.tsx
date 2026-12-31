/**
 * UI-06《资产工作台》—— 三栏：左资产列表 320 / 中图片工作区 自适应 / 右资产详情 360。
 *
 * 依据：`GPT讨论稿/界面细节设计/界面设计讨论7.txt`（UI-06 全文）、讨论20 R-005/R-006/R-007/R-009/R-014。
 *
 * 边界（R-005 / R-006 / R-009）：
 *   - 候选 / 已采用 / 当前默认 三个概念分开；不自动采用、不自动设默认；
 *   - 资产图片 ≠ 镜头图片（本页只管资产图片）；
 *   - 生成参数与任务管理属于 UI-07，本页「生成图片」只带 6 项上下文跳到 UI-07 入口页。
 *
 * 数据全部来自 `asset.*` / `doc.update` / `media.thumb`（列表缩略图）与
 * `media.original`（按需查看原图）（Renderer 不碰 fs / db）。
 */

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  AssetDeleteResult,
  AssetDetail,
  AssetImportResult,
  AssetPendingResult,
  AssetPrompt,
  AssetReferenceView,
  AssetSummary,
  AssetType,
  AssetVersionRow,
    ImageEditHistoryRow,
    ImageModelOption,
    MediaLibraryRow,
  PromptSource,
  VoiceProfile,
  VoiceReferenceDetail,
} from '@shared/ipc-contract'
import {
  buildAnchorPromptDraft,
  buildAssetPromptDraft,
  promptPurposeLabel,
  promptShortTypeLabel,
} from '@shared/prompt-draft'
  import { buildViewPrompt } from '@shared/view-prompt'
  import { zhId } from '@shared/display-id'
import { EDIT_FIELDS, editFieldOf } from '@shared/doc-fields'
import { FILE_STATUS_LABEL, MEDIA_FILE_STATUS_LABEL } from '@shared/status'
import {
  UNLABELED_VIEW,
  defaultViewKind,
  filterByViewKind,
  viewKindLabel,
  viewKindTagLabel,
  viewKindsPresent,
  viewsFor,
} from '@shared/view-kind'
import { useProject } from './project-context'
import PageTitleBar from './PageTitleBar'
import { Icon } from './icons'
  import type { GenImageContext } from './AssetGenPage'
  import AssetGenModal from './AssetGenModal'
import ImageEditDialog from './ImageEditDialog'
import {
  Button,
  Dialog,
  EmptyState,
  ErrorBlock,
  PanelSplitter,
  Tooltip,
  defaultPanelWidth,
    readPanelWidth,
  savePanelBool,
  savePanelWidth,
  useOverlayFocus,
  type PanelSpec,
} from './ui'
import { useImageOriginal } from './hooks/useImageOriginal'
import { copyText } from './clipboard'
import { useUnsavedChanges } from './unsaved'
import {
  ASSET_SOURCE_LABEL,
  COMPARE_LIMIT,
  buildAssetPreviewItems,
  canStartCompare,
  clampPreviewIndex,
  pendingPreviewKey,
  pruneComparePick,
  resolvePreviewIndex,
  stepPreviewIndex,
  toggleComparePick,
  versionLabel,
  versionPreviewKey,
  type AssetPreviewItem,
} from './asset-preview'
import './asset-panel.css'

  /** 资产类型标签页：B-07 增加「全部资产」；镜头图片走 UI-08 */
  type AssetTab = 'all' | 'character' | 'scene' | 'prop'
  /** 可单独选中的资产类型（不含「全部」） */
  type AssetKindTab = Exclude<AssetTab, 'all'>
  /** 批量生成顶部按资产类型分别设置的目标视图（每类一个下拉） */
  type BatchKindViewMap = Record<AssetKindTab, string>
  const BATCH_KIND_ORDER: readonly AssetKindTab[] = ['character', 'scene', 'prop']
  const EMPTY_BATCH_KIND_VIEWS: BatchKindViewMap = { character: '', scene: '', prop: '' }

  type FilterKey = 'all' | 'hasImage' | 'noImage' | 'failed' | 'pending' | 'adopted' | 'noDefault'

interface Selection {
  assetType: AssetKindTab
  assetBizId: string
}

/**
 * 引用资产（asset_reference）编辑草稿：
 * `relationBizId` 为空 = 新增；否则按 relationBizId 修改已有引用。
 */
interface RefDraft {
  relationBizId?: string
  characterBizId: string
  usage: 'face' | 'body'
  description: string
}

/** 引用类型的中文标签（与后端 relation_type 一一对应，不认别的值） */
function referenceUsageLabel(relationType: string): string {
  if (relationType === 'face') return '面部特写'
  if (relationType === 'body') return '全身 / 三视图'
  return `非法类型：${relationType || '（空）'}`
}

/** 任务栏「资产快捷入口」跳过来时要选中的资产（token 让重复点同一个也生效） */
export interface AssetFocus {
  assetType: AssetType
  assetBizId: string
  token: number
}

/** B-07：设计稿 §5.1 四选项；顺序固定「全部资产 / 角色 / 场景 / 道具」 */
const TYPE_TABS: { type: AssetTab; label: string }[] = [
  { type: 'all', label: '全部资产' },
  { type: 'character', label: '角色' },
  { type: 'scene', label: '场景' },
  { type: 'prop', label: '道具' },
]

/** 新建资产只能选三类（「全部」不是实体类型） */
const CREATE_TABS = TYPE_TABS.filter(
  (t): t is { type: AssetKindTab; label: string } => t.type !== 'all',
)

const TYPE_LABEL: Record<AssetType, string> = {
  character: '角色',
  scene: '场景',
  prop: '道具',
  shot: '镜头',
}

/** 资产文字描述落在哪一列（角色没有 description 列，用 background） */
const DESCR_FIELD: Record<AssetKindTab, string> = {
  character: 'background',
  scene: 'description',
  prop: 'description',
}

/**
 * 右栏「资料字段」：只读展示资料管理里的关键字段（顺序固定）。
 * 与 `shared/doc-templates.ts` 的字段中文名一致；空值显示「（未填写）」。
 */
const PROFILE_FIELDS: Record<AssetKindTab, { key: string; label: string }[]> = {
  character: [
    { key: 'subject_type', label: '主体类型' },
    { key: 'appearance', label: '外貌' },
    { key: 'clothing', label: '常规服装' },
    { key: 'visual_prompt', label: '画面提示词' },
  ],
  scene: [
    { key: 'description', label: '环境描述' },
    { key: 'location_type', label: '空间类型' },
    { key: 'fixed_elements', label: '固定元素' },
    { key: 'visual_prompt', label: '画面提示词' },
  ],
  prop: [
    { key: 'description', label: '外观描述' },
    { key: 'special_features', label: '特殊特征' },
    { key: 'visual_prompt', label: '画面提示词' },
    { key: 'contains_person', label: '画面人物' },
  ],
}

/** 资料字段的展示值：空 → ''（调用方显示「（未填写）」）；JSON 数组 → 「、」分隔 */
function profileValueText(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return ''
  const s = String(v).trim()
  if (!s) return ''
  if (s.startsWith('[')) {
    try {
      const parsed = JSON.parse(s) as unknown
      if (Array.isArray(parsed)) return parsed.map((x) => String(x)).join('、')
    } catch { /* 不是合法 JSON：原样显示 */ }
  }
  return s
}

/** B-12 编辑弹窗回填：列表列（别名 / 固定元素）用「、」便于人改，保存时 doc.update 会转回 JSON */
function editValueText(v: string | number | null | undefined): string {
  return profileValueText(v)
}

/** 提示词预览：前 2 行；超出时末尾补「…」 */
function promptPreview(text: string, maxLines = 2): string {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
  const head = lines.slice(0, maxLines).join('\n')
  return lines.length > maxLines ? `${head}\n…` : head
}

  const FILTERS: { key: FilterKey; label: string }[] = [
    { key: 'hasImage', label: '有图' },
    { key: 'noImage', label: '无图' },
    { key: 'failed', label: '生成失败' },
  ]

/**
 * 面板宽度规格（UI-01 §10.2 普通列表面板 最小 220 / 320 / 420；UI-06 §7 详情 300 / 360 / 480）。
 * A-01：拖动改宽、min/max 夹取、按页面持久化、可恢复默认。
 */
const LEFT_SPEC: PanelSpec = { min: 220, max: 420, def: 320 }
const RIGHT_SPEC: PanelSpec = { min: 300, max: 480, def: 360 }
/** 三个键都带 `wb.ui06.` 前缀，和资料管理 / 分镜工作台分开存 */
const LEFT_KEY = 'wb.ui06.left'
const RIGHT_KEY = 'wb.ui06.right'
const RIGHT_OPEN_KEY = 'wb.ui06.rightOpen'

type DialogState =
  | { kind: 'default'; version: AssetVersionRow }
  | { kind: 'delete'; version: AssetVersionRow }
  | { kind: 'deleteAsset' }
  | { kind: 'batch'; ids: string[] }
  | { kind: 'preview'; key: string; index: number }
  | { kind: 'compare'; keys: [string, string] }
  | { kind: 'info'; version: AssetVersionRow }
  | { kind: 'edit'; version: AssetVersionRow }
  | { kind: 'editAsset' }
  | { kind: 'editInfo'; row: ImageEditHistoryRow }
  | null

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** IPC 错误码（Main 进程把领域错误的 `code` 原样带回） */
function errCode(e: unknown): string {
  const code = (e as { code?: unknown })?.code
  return typeof code === 'string' ? code : ''
}

function fmtTime(ts: number): string {
  if (!ts) return '—'
  try {
    return new Date(ts).toLocaleString()
  } catch {
    return String(ts)
  }
}

function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

/** 图片状态：当前默认 → 已采用 → 候选（同一张不同时显示两种） */
function imageStatusOf(v: AssetVersionRow): '候选' | '已采用' | '当前默认' {
  if (v.isDefault) return '当前默认'
  if (v.reviewStatus === 'adopted') return '已采用'
  return '候选'
}

function statusChipClass(s: '候选' | '已采用' | '当前默认'): string {
  if (s === '当前默认') return 'chip chip-accent'
  if (s === '已采用') return 'chip c-ok'
  return 'chip c-pending'
}

/** 列表项「图片状态摘要」（UI-06 §6.4 的四个示例） */
function summaryOf(a: AssetSummary): string {
  if (a.versionCount === 0) return '暂无图片'
  const parts: string[] = []
  if (a.pendingCount > 0) parts.push(`${a.pendingCount} 张候选待审核`)
  if (a.adoptedCount > 0) parts.push(`已采用 ${a.adoptedCount} 张`)
  if (parts.length === 0) parts.push('有图片')
  return parts.join(' · ')
}

/**
 * 视图注册表只覆盖角色 / 场景 / 道具；镜头图片走 UI-08，资产中心不会展示。
 * 这里只做类型兜底（shot → character），不在业务上把镜头当角色。
 */
function assetKindOf(assetType: AssetType): 'character' | 'scene' | 'prop' {
  return assetType === 'shot' ? 'character' : assetType
}

/** 多选 / 批量生成的资产键（类型 + ID；同一 ID 在不同类型下不会撞） */
function batchAssetKey(a: { assetType: AssetType; assetBizId: string }): string {
  return `${a.assetType}:${a.assetBizId}`
}

interface BatchAssetPromptInfo {
  anchorPrompt: string | null
  profilePrompt: string
  viewContext: {
    subjectType: string
    containsPerson: string
    hasAssetReference: boolean
    hasUnknownPerson: boolean
  }
}

interface BatchReferencePick {
  key: string
  versionBizId?: string
  mediaFileBizId?: string
  fileName: string
  relPath: string
  source: 'version' | 'library'
  viewKind?: string
  reviewStatus?: string
}

function batchBasePrompt(
  info: BatchAssetPromptInfo | undefined,
  source: PromptSource,
): string {
  if (!info) return ''
  return source === 'anchorPrompt' && info.anchorPrompt
    ? info.anchorPrompt
    : info.profilePrompt
}

/** 详情读取失败 / 尚未生成过图片时的兜底草稿：至少保留资产名、类型和标准构图，不显示空白。 */
function fallbackBatchPrompt(asset: { name: string; assetType: AssetType }): string {
  return buildAssetPromptDraft({
    assetName: asset.name,
    assetType: assetKindOf(asset.assetType),
    description: '',
    visualPrompt: null,
    projectVisualStyle: null,
  })
}

export default function AssetPanel({
  focus,
  onOpenDocs,
    onOpenModelSettings: _onOpenModelSettings,
    onOpenTask: _onOpenTask,
  onBack,
}: {
  focus?: AssetFocus | null
  /** B-13：带上分类 + 对象 ID，打开资料管理里对应的那条资料 */
  onOpenDocs?: (target?: { category: string; bizId: string }) => void
  /** UI-07「前往模型与 API 设置」的入口（UI-13 在全局设置里） */
  onOpenModelSettings?: () => void
  /** UI-07 任务卡「查看详情」→ 任务中心定位到该任务（B-20） */
  onOpenTask?: (jobBizId: string) => void
  /** B-28：从分镜工作台跳来编辑资产时，提供「返回分镜工作台」入口 */
  onBack?: () => void
} = {}): React.JSX.Element {
  const { root, projName } = useProject()
  const [projectId, setProjectId] = useState('')

  // ---------- 数据 ----------
  const [assets, setAssets] = useState<AssetSummary[]>([])
  const [listState, setListState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [listError, setListError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Selection | null>(null)
  const [detail, setDetail] = useState<AssetDetail | null>(null)
  const [detailState, setDetailState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [detailError, setDetailError] = useState<string | null>(null)
  const [related, setRelated] = useState<{ shotBizId: string; episodeLabel: string; shotNumber: number; shotSize: string | null }[]>([])
  /** 该资产的局部优化历史（基础版本 / 区域 / 要求 / 结果） */
  const [editHistory, setEditHistory] = useState<ImageEditHistoryRow[]>([])
  /** 角色音色参考（功能设计 6.5）：只有角色详情展示 */
  const [voice, setVoice] = useState<VoiceReferenceDetail | null>(null)
  const [voiceAudio, setVoiceAudio] = useState<string | null>(null)
  /** 角色音色**设定**（描述文本，拆镜输入之一；硬约束 3 / E-06） */
  const [voiceProfile, setVoiceProfile] = useState<VoiceProfile | null>(null)
  const [voiceDesc, setVoiceDesc] = useState('')
  /** 道具 → 角色引用编辑草稿（null = 没在编辑） */
  const [refDraft, setRefDraft] = useState<RefDraft | null>(null)
  const [refBusy, setRefBusy] = useState(false)

  // ---------- 缩略图（主进程 media.thumb） ----------
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [thumbTried, setThumbTried] = useState<Record<string, true>>({})
  const [thumbFailed, setThumbFailed] = useState<Record<string, true>>({})

  // ---------- 界面状态 ----------
  const [tab, setTab] = useState<AssetTab>('all')
  /** 中栏视图切换（R-032）：'all' 或某个 view_kind（'' = 未指定，归默认视图） */
  const [viewFilter, setViewFilter] = useState<string>('all')
  /** 导入 / 生成目标视图（空串 = 不指定用途）；跟随视图切换，可单独改 */
  const [importViewKind, setImportViewKind] = useState<string>('')
  const [query, setQuery] = useState('')
  const [queryDebounced, setQueryDebounced] = useState('')
  const [filter, setFilter] = useState<FilterKey>('all')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [dialog, setDialog] = useState<DialogState>(null)
  const [checked, setChecked] = useState<string[]>([])
  /** 图片对比（问题 7）：模式 + 已选的预览项 key（最多 2 张；与批量采用的 checked 分开） */
  const [compareMode, setCompareMode] = useState(false)
  const [comparePick, setComparePick] = useState<string[]>([])
  /** 拖拽导入的视觉反馈（UI-06 中栏） */
  const [dropActive, setDropActive] = useState(false)
  /** 删除资产的引用检查结果：有引用时留在二次确认弹窗里给用户看 */
  const [deleteRefs, setDeleteRefs] = useState<AssetDeleteResult | null>(null)
  /** B-10：图片被任务 / 分镜引用时后端拒绝删除，这里保留提示 + 「仍然删除」入口 */
  const [deleteRefusal, setDeleteRefusal] = useState<{ versionBizId: string; message: string } | null>(null)
  /** B-22：导入时可选填的外部工具名（只作来源记录） */
  const [importOpen, setImportOpen] = useState(false)
  const [importTool, setImportTool] = useState('')

  // 布局：左/右宽度可拖（6 px 拖动区），右栏可折叠；宽度按页面独立保存（A-01）
  const [leftWidth, setLeftWidth] = useState(() =>
    readPanelWidth(
      localStorage,
      LEFT_KEY,
      LEFT_SPEC,
      defaultPanelWidth(LEFT_SPEC, window.innerWidth < 1360, 280),
    ))
    const [rightWidth] = useState(() =>
      readPanelWidth(localStorage, RIGHT_KEY, RIGHT_SPEC))
  // 详情默认不展开；由资产卡片的「详情」按需打开覆盖式抽屉
  const [rightOpen, setRightOpen] = useState(false)
  const [detailTab, setDetailTab] = useState<'overview' | 'profile' | 'prompts' | 'relations'>('overview')

  // 新建资产对话框
  const [createOpen, setCreateOpen] = useState(false)
  const [createType, setCreateType] = useState<AssetKindTab>('character')
  const [createName, setCreateName] = useState('')
  const [createDesc, setCreateDesc] = useState('')

  /** B-12：编辑弹窗覆盖资料管理的全部可编辑字段（名称 / 描述 / 外貌 / 服装 / 画面提示词…） */
  const [editForm, setEditForm] = useState<Record<string, string> | null>(null)
  const [editExpectedAt, setEditExpectedAt] = useState(0)

  // 右栏「提示词」块：哪些已展开全文、哪一条刚复制成功
  const [expandedPrompts, setExpandedPrompts] = useState<Record<string, true>>({})
  const [copiedPrompt, setCopiedPrompt] = useState<string | null>(null)

  // UI-07 入口
  const [genCtx, setGenCtx] = useState<GenImageContext | null>(null)

  // ---------- 问题 8：多选资产 → 批量生成 ----------
  /** 多选模式（左侧列表出现勾选框） */
  const [batchMode, setBatchMode] = useState(false)
  /** 已勾选资产（key = `${assetType}:${assetBizId}`；显示顺序按列表） */
  const [batchPicked, setBatchPicked] = useState<string[]>([])
  const [batchOpen, setBatchOpen] = useState(false)
  /** 每个资产生成数量（1/2/4） */
  const [batchCount, setBatchCount] = useState(2)
    /** 每资产目标视图；'' = 默认视图（按资产类型） */
    const [batchViews, setBatchViews] = useState<Record<string, string>>({})
      /** 批次按资产类型分别统一的目标视图；'' = 该类各资产按默认视图 */
      const [batchKindViews, setBatchKindViews] = useState<BatchKindViewMap>(EMPTY_BATCH_KIND_VIEWS)
  /** 提示词来源：默认锚点提示词（没有锚点提示词由后端回退资产资料） */
  const [batchSource, setBatchSource] = useState<PromptSource>('anchorPrompt')
  /** '' = 默认图片模型；否则 `${providerId}::${modelId}` */
  const [batchModelKey, setBatchModelKey] = useState('')
  const [batchModels, setBatchModels] = useState<ImageModelOption[]>([])
  /** 批量生成参数：'' = 模型默认 */
  const [batchAspect, setBatchAspect] = useState('')
  const [batchSize, setBatchSize] = useState('')
  const [batchDetails, setBatchDetails] = useState<Record<string, {
    name: string
    /** 每个视图已有的图片张数（view_kind → n）；只在选项旁标「已有 N 张」，不决定选项集合 */
    viewCounts: Record<string, number>
    hasAnchorPrompt: boolean
    anchorPrompt: string | null
    profilePrompt: string
    viewContext: BatchAssetPromptInfo['viewContext']
    imageVersions: AssetVersionRow[]
    /** 道具 → 角色的自动引用（与单资产生成页同源） */
    references: AssetReferenceView[]
    /** 资产详情读取失败原因；有值时提示词不可当作正常自动草稿 */
    detailError: string | null
    }>>({})
  /** 每个资产的提示词覆盖草稿（含当前视图模板，与单独生成弹窗一致）；未写过 = 自动带出完整提示词 */
  const [batchPromptEdits, setBatchPromptEdits] = useState<Record<string, string>>({})
  /** 每个资产的张数覆盖；缺省用批次 default */
  const [batchCounts, setBatchCounts] = useState<Record<string, number>>({})
  /** 每个资产的参考图（已有版本 / 素材库），按资产独立保存 */
  const [batchRefs, setBatchRefs] = useState<Record<string, BatchReferencePick[]>>({})
  /** 批量工作区当前聚焦的资产 key */
  const [batchFocusKey, setBatchFocusKey] = useState('')
  /** 批量提示词编辑框：按内容自适应高度，不出现内部纵向滚动 */
  const batchPromptTextareaRef = useRef<HTMLTextAreaElement>(null)
  const [batchDiscardConfirm, setBatchDiscardConfirm] = useState(false)
  const [batchDiscardAction, setBatchDiscardAction] = useState<'close' | 'exit'>('close')
  const [batchLibOpen, setBatchLibOpen] = useState(false)
  const [batchLibKey, setBatchLibKey] = useState('')
  const [batchLibQuery, setBatchLibQuery] = useState('')
  const [batchLibRows, setBatchLibRows] = useState<MediaLibraryRow[]>([])
  const [batchLibState, setBatchLibState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [batchLibError, setBatchLibError] = useState<string | null>(null)
  const [batchAdvancedOpen, setBatchAdvancedOpen] = useState(false)
  const [batchResolution, setBatchResolution] = useState('')
  const [batchNegativePrompt, setBatchNegativePrompt] = useState('')
  const [batchQuality, setBatchQuality] = useState('')
  const [batchSeedText, setBatchSeedText] = useState('')
  const [batchStyleStrengthText, setBatchStyleStrengthText] = useState('')
  const [batchReferenceWeightText, setBatchReferenceWeightText] = useState('')
  const [batchOutputFormat, setBatchOutputFormat] = useState('')
  const [batchState, setBatchState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [batchError, setBatchError] = useState<string | null>(null)
  const [batchBusy, setBatchBusy] = useState(false)

  const gridRef = useRef<HTMLDivElement>(null)
  const [cols, setCols] = useState(3)
  /** 批量生成当前选中的模型（空 key = 第一个可用） */
  const batchSelectedModel = batchModels.find((m) => `${m.providerId}::${m.modelId}` === batchModelKey)
    ?? batchModels[0]
    ?? null
  const batchHasAdvancedFields = !!batchSelectedModel && (
    (batchSelectedModel.resolutions?.length ?? 0) > 0
    || batchSelectedModel.supportsNegativePrompt
    || (batchSelectedModel.qualityLevels?.length ?? 0) > 0
    || batchSelectedModel.supportsSeed
    || batchSelectedModel.supportsStyleStrength
    || batchSelectedModel.supportsReferenceWeight
    || (batchSelectedModel.outputFormats?.length ?? 0) > 0
  )

  // 详情读取用最新工程根（避免换工程时旧闭包把详情读回旧资产）
  const rootRef = useRef(root)
  /** A-04：各弹窗打开时的基线快照；只有真的改过才算未保存编辑 */
  const refDraftBaseRef = useRef('')
  const createBaseRef = useRef('')
  const editBaseRef = useRef('')
  const importBaseRef = useRef('')
  const batchBaseRef = useRef<{
    count: number
    source: PromptSource
    modelKey: string
    aspect: string
    size: string
  } | null>(null)

  const refDraftDirty = refDraft !== null && JSON.stringify(refDraft) !== refDraftBaseRef.current
  const createDirty = createOpen
    && JSON.stringify({ type: createType, name: createName, desc: createDesc }) !== createBaseRef.current
  const editDirty = dialog?.kind === 'editAsset' && editForm !== null
    && JSON.stringify(editForm) !== editBaseRef.current
  const importDirty = importOpen
    && JSON.stringify({ viewKind: importViewKind, tool: importTool }) !== importBaseRef.current
  const voiceDirty = voiceDesc !== (voiceProfile?.description ?? '')
  const batchDirty = batchOpen && batchBaseRef.current !== null && (
    batchCount !== batchBaseRef.current.count
    || batchSource !== batchBaseRef.current.source
    || batchModelKey !== batchBaseRef.current.modelKey
      || batchAspect !== batchBaseRef.current.aspect
      || batchSize !== batchBaseRef.current.size
      || Object.values(batchViews).some((v) => v !== '')
        || Object.values(batchKindViews).some((v) => v !== '')
      || Object.keys(batchPromptEdits).length > 0
      || Object.values(batchCounts).some((v) => v !== batchCount)
      || Object.values(batchRefs).some((v) => v.length > 0)
      || batchResolution !== ''
      || batchNegativePrompt.trim() !== ''
      || batchQuality !== ''
      || batchSeedText.trim() !== ''
      || batchStyleStrengthText.trim() !== ''
      || batchReferenceWeightText.trim() !== ''
      || batchOutputFormat !== ''
    )
  useUnsavedChanges(
    'assets',
    refDraftDirty || createDirty || editDirty || importDirty || voiceDirty || batchDirty,
    '资产工作台（编辑 / 引用 / 批量生成草稿）',
  )
  useEffect(() => { rootRef.current = root }, [root])

  // ---------- 读取 ----------
  const loadAssets = useCallback(async (): Promise<void> => {
    const r = root.trim()
    if (!r) {
      setAssets([])
      setListState('ready')
      return
    }
    setListState('loading')
    setListError(null)
    try {
      setAssets(await window.api.cmd('asset.list', { root: r }))
      setListState('ready')
    } catch (e) {
      setAssets([])
      setListState('error')
      setListError(errText(e))
    }
  }, [root])

  const loadDetail = useCallback(async (sel: Selection): Promise<void> => {
    const r = rootRef.current.trim()
    if (!r) {
      setDetail(null)
      setDetailState('idle')
      return
    }
    setDetailState('loading')
    setDetailError(null)
    setDetail(null)
    setRelated([])
    setVoice(null)
    setVoiceAudio(null)
    setVoiceProfile(null)
    setVoiceDesc('')
    try {
      const d = await window.api.cmd('asset.detail', {
        root: r,
        assetType: sel.assetType,
        assetBizId: sel.assetBizId,
      })
      setDetail(d)
      setDetailState('ready')
      // 音色参考只在角色详情里出现（6.5；不是锚点，也不是独立音频环节）
      if (sel.assetType === 'character') {
        try {
          setVoice(await window.api.query('voice.get', {
            root: r,
            characterBizId: sel.assetBizId,
          }))
        } catch {
          setVoice(null)
        }
        try {
          const profile = await window.api.query('voice.getProfile', {
            root: r,
            characterBizId: sel.assetBizId,
          })
          setVoiceProfile(profile)
          setVoiceDesc(profile?.description ?? '')
        } catch {
          setVoiceProfile(null)
          setVoiceDesc('')
        }
      }
      try {
        setEditHistory(await window.api.query('imageEdit.list', {
          root: r,
          assetType: sel.assetType,
          assetBizId: sel.assetBizId,
        }))
      } catch {
        // 历史读不到不阻塞资产详情；卡片上不显示「来自局部优化」标记
        setEditHistory([])
      }
      try {
        setRelated(await window.api.cmd('asset.relatedShots', {
          root: r,
          assetType: sel.assetType,
          assetBizId: sel.assetBizId,
        }))
      } catch {
        setRelated([])
      }
    } catch (e) {
      setDetail(null)
      setDetailState('error')
      setDetailError(errText(e))
    }
  }, [])

  // 首次 / 换工程
  useEffect(() => {
    void loadAssets()
  }, [loadAssets])

  useEffect(() => {
    const r = root.trim()
    setSelected(null)
    setDetail(null)
    setDetailState('idle')
    setRelated([])
    setEditHistory([])
    setVoice(null)
    setVoiceAudio(null)
    setVoiceProfile(null)
    setVoiceDesc('')
    setRefDraft(null)
    setThumbs({})
    setThumbTried({})
    setThumbFailed({})
    setQuery('')
    setQueryDebounced('')
    setFilter('all')
    setChecked([])
    setCompareMode(false)
    setComparePick([])
    setViewFilter('all')
    setImportViewKind('')
    setCreateOpen(false)
    setEditForm(null)
    setEditExpectedAt(0)
    setExpandedPrompts({})
    setCopiedPrompt(null)
    setDialog(null)
    setMenuFor(null)
    setGenCtx(null)
    setBatchMode(false)
    setBatchPicked([])
    setBatchOpen(false)
    setBatchError(null)
    if (!r) { setProjectId(''); return }
    let alive = true
    void (async () => {
      try {
        const info = await window.api.query('project.info', { root: r })
        if (alive) setProjectId(info.entityId)
      } catch {
        if (alive) setProjectId('')
      }
    })()
    return () => { alive = false }
  }, [root])

  // 搜索防抖 250 ms
  useEffect(() => {
    const t = window.setTimeout(() => setQueryDebounced(query), 250)
    return () => window.clearTimeout(t)
  }, [query])

  // 分镜工作台的资产快捷入口
  useEffect(() => {
    if (!focus) return
    if (focus.assetType === 'shot') return
    setTab(focus.assetType)
    setSelected({ assetType: focus.assetType, assetBizId: focus.assetBizId })
    setQuery('')
    setQueryDebounced('')
    setFilter('all')
    setError(null)
    setNotice(null)
    setGenCtx(null)
    setDialog(null)
    setMenuFor(null)
    setCompareMode(false)
    setComparePick([])
  }, [focus])

  // 选中 → 读详情
  useEffect(() => {
    if (!selected) return
    void loadDetail(selected)
    setChecked([])
    setEditForm(null)
    setDialog(null)
    setMenuFor(null)
    setDeleteRefs(null)
    setDeleteRefusal(null)
    setDropActive(false)
    setExpandedPrompts({})
    setCopiedPrompt(null)
    setCompareMode(false)
    setComparePick([])
    setRefDraft(null)
    setRefBusy(false)
    setDetailTab('overview')
  }, [selected, loadDetail])

  // 生图在后台完成后，资产页停留期间静默刷新当前详情，待保存结果/候选会自动出现。
  useEffect(() => {
    if (!selected || !root.trim()) return
    let alive = true
    const quietRefresh = async (): Promise<void> => {
      try {
        const d = await window.api.cmd('asset.detail', {
          root: rootRef.current.trim(),
          assetType: selected.assetType,
          assetBizId: selected.assetBizId,
        })
        // 内容没变就不换 state：后台轮询不为同一份详情整页重渲染
        if (alive) setDetail((prev) => (prev && JSON.stringify(prev) === JSON.stringify(d) ? prev : d))
      } catch { /* 后台刷新失败不打断当前界面 */ }
    }
    const timer = window.setInterval(() => { void quietRefresh() }, 4000)
    const onJobs = (): void => { void quietRefresh() }
    window.addEventListener('wb:jobs-changed', onJobs)
    return () => {
      alive = false
      window.clearInterval(timer)
      window.removeEventListener('wb:jobs-changed', onJobs)
    }
  }, [selected, root])

  // 布局保存（A-01：每个面板一个键，按页面分开）
  useEffect(() => {
    savePanelWidth(localStorage, LEFT_KEY, leftWidth, LEFT_SPEC)
  }, [leftWidth])
  useEffect(() => {
    savePanelWidth(localStorage, RIGHT_KEY, rightWidth, RIGHT_SPEC)
  }, [rightWidth])
  useEffect(() => {
    savePanelBool(localStorage, RIGHT_OPEN_KEY, rightOpen)
  }, [rightOpen])

  // 网格列数（B-08 / UI-06 §17）：卡片最小 200、间距 16，按中栏宽度自适应；
  // 1600 px 以上窗口最多 4 列；列宽用 1fr 等分铺满（不再把每列卡在 200px，
  // 否则宽屏右侧会留一条空白），窄屏仍按现有断点降为 3 / 2 / 1 列。
  useEffect(() => {
    const el = gridRef.current
    if (!el) return
      const measure = (): void => {
        const w = el.clientWidth
        // 批量工作区替换中间区域时旧网格会短暂变成 0 宽，不能把列数误降成 1。
        if (w <= 0) return
        const maxCols = window.innerWidth >= 1600 ? 4 : 3
        setCols(Math.max(1, Math.min(maxCols, Math.floor((w + 16) / (200 + 16)))))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    window.addEventListener('resize', measure)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', measure)
    }
    }, [detail, rightOpen, genCtx, batchOpen])

  // 点空白关掉卡片更多菜单
  useEffect(() => {
    if (!menuFor) return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as HTMLElement | null
      if (t?.closest('.asset-card-menu') || t?.closest('.asset-more')) return
      setMenuFor(null)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [menuFor])

  // ---------- 派生 ----------
  const visible = useMemo(() => {
    const q = queryDebounced.trim().toLowerCase()
    return assets.filter((a) => {
      if (tab !== 'all' && a.assetType !== tab) return false
      if (a.assetType === 'shot') return false
        if (filter === 'hasImage' && a.versionCount === 0) return false
        if (filter === 'noImage' && a.versionCount > 0) return false
        if (filter === 'failed' && !a.generationFailed) return false
        if (filter === 'pending' && a.pendingCount === 0) return false
      if (filter === 'adopted' && a.adoptedCount === 0) return false
      if (filter === 'noDefault' && a.defaultVersion !== null) return false
      if (!q) return true
      return a.name.toLowerCase().includes(q)
        || a.assetBizId.toLowerCase().includes(q)
        || (a.description ?? '').toLowerCase().includes(q)
    })
  }, [assets, tab, queryDebounced, filter])

  const typeCounts = useMemo(() => {
    const out: Record<AssetTab, number> = { all: 0, character: 0, scene: 0, prop: 0 }
    for (const a of assets) {
      if (a.assetType === 'character' || a.assetType === 'scene' || a.assetType === 'prop') {
        out.all++
        out[a.assetType]++
      }
    }
    return out
  }, [assets])

  /** 当前资产类别下的全部资产（全部 / 角色 / 场景 / 道具），不按搜索与有图筛选缩小。 */
  const categoryAssets = useMemo(
    () => assets.filter((a) => (
      a.assetType !== 'shot' && (tab === 'all' || a.assetType === tab)
    )),
    [assets, tab],
  )

  /** 问题 8：已勾选的资产（按列表顺序；镜头不进批量资产出图） */
  const batchPickedAssets = useMemo(
    () => assets.filter((a) => (
      a.assetType !== 'shot' && batchPicked.includes(batchAssetKey(a))
    )),
    [assets, batchPicked],
  )
    /** 本次批量选中资产包含的类别（固定按角色 → 场景 → 道具排序），每类各出一个统一目标视图下拉。 */
    const batchViewKinds = useMemo(() => {
      const selected = new Set(batchPickedAssets.map((a) => assetKindOf(a.assetType)))
      return BATCH_KIND_ORDER.filter((kind) => selected.has(kind))
    }, [batchPickedAssets])

  useEffect(() => {
    if (!batchOpen) return
    if (batchPickedAssets.length === 0) {
      if (batchFocusKey) setBatchFocusKey('')
      return
    }
    if (!batchPickedAssets.some((a) => batchAssetKey(a) === batchFocusKey)) {
      setBatchFocusKey(batchAssetKey(batchPickedAssets[0]!))
    }
  }, [batchOpen, batchPickedAssets, batchFocusKey])

  const activeDetail = useMemo(() => {
    if (!selected || !detail) return null
    if (detail.assetType !== selected.assetType || detail.assetBizId !== selected.assetBizId) return null
    return detail
  }, [detail, selected])

  /** 中栏只看图片版本（视频结果不属于资产工作台） */
  const imageVersions = useMemo(
    () => (activeDetail?.versions ?? []).filter((v) => v.mediaKind === 'image'),
    [activeDetail],
  )
  /**
   * 生成结果（待保存）R-026：任务只把文件落盘，还没建 `doc_media_version`。
   * 来源是只读的 `asset.detail.pendingResults`；保存仍走 `media.saveResult`。
   */
  const pendingResults = useMemo<AssetPendingResult[]>(
    () => activeDetail?.pendingResults ?? [],
    [activeDetail],
  )

  // 缩略图懒加载（列表封面 + 图片卡片）
  // A：左列表封面按**当前列表实际可见的资产**预取 —— 「全部资产」tab 下每行的
  // defaultVersion.relPath 都要加载，不再只加载 `assetType === tab` 那一类；
  // 范围仍只取 visible（已按 tab / 筛选 / 关键词收敛），不做全量。
  useEffect(() => {
    const r = root.trim()
    if (!r) return
    const wanted = new Set<string>()
    for (const a of visible) {
      if (a.defaultVersion) wanted.add(a.defaultVersion.relPath)
    }
    for (const v of activeDetail?.versions ?? []) wanted.add(v.relPath)
    // R-026：待保存的生成结果同样只要缩略图（渲染层不碰文件）
      for (const p of activeDetail?.pendingResults ?? []) {
        if (p.localPath) wanted.add(p.localPath)
      }
      for (const d of Object.values(batchDetails)) {
        for (const ref of d.references ?? []) {
          if (ref.image?.relPath) wanted.add(ref.image.relPath)
        }
      }
    const todo = [...wanted].filter((p) => !thumbs[p] && !thumbTried[p])
    if (todo.length === 0) return
    let alive = true
    void (async () => {
      // 小批并发 + 每批落地：一次切换可能有几十张默认图，串行等全部完成会让列表长时间空白。
      const CONCURRENCY = 4
      for (let i = 0; i < todo.length; i += CONCURRENCY) {
        const chunk = todo.slice(i, i + CONCURRENCY)
        const add: Record<string, string> = {}
        const bad: Record<string, true> = {}
        await Promise.all(chunk.map(async (relPath) => {
          try {
            const res = await window.api.query('media.thumb', { root: r, relPath, width: 320 })
            add[relPath] = res.dataUrl
          } catch {
            bad[relPath] = true
          }
        }))
        if (!alive) return
        setThumbs((prev) => ({ ...prev, ...add }))
        setThumbFailed((prev) => ({ ...prev, ...bad }))
        setThumbTried((prev) => {
          const next = { ...prev }
          for (const p of chunk) next[p] = true
          return next
        })
      }
    })()
    return () => { alive = false }
    }, [visible, activeDetail, batchDetails, root, thumbs, thumbTried])

  /**
   * 当前资产的可预览图片（问题 4/5/7）：待保存结果 + 已保存版本。
   * 大图预览、上一张 / 下一张、图片对比都用这一份列表；待保存项 canAdopt=false。
   */
  const previewItems = useMemo(
    () => buildAssetPreviewItems(pendingResults, imageVersions),
    [pendingResults, imageVersions],
  )
  /** 预览弹窗当前下标：按稳定 key 找；列表变化时退回落点下标（收敛后由 effect 写回 key） */
  const previewIndex = dialog?.kind === 'preview'
    ? resolvePreviewIndex(previewItems, dialog.key, dialog.index)
    : -1
  /** 对比弹窗的两张图；任一张在列表里找不到时为空（effect 会退出对比） */
  const comparePair = dialog?.kind === 'compare'
    ? dialog.keys
      .map((key) => previewItems.find((item) => item.key === key))
      .filter((item): item is AssetPreviewItem => Boolean(item))
    : []
  /**
   * C（R-032）：中栏视图切换标签 = 该资产类型的**完整注册表**（角色 定妆照/三视图/面部特写，
   * 场景空镜 + 机位1–9，道具单品特写/局部细节），不只看已有版本 ——
   * 否则「三视图」还没有图时标签根本不存在，用户永远切不过去。
   * 每个标签旁显示该视图已有的张数（0 也显示，表明「可以选、但还没图」）。
   */
  const registeredViews = useMemo(
    () => (activeDetail ? viewsFor(assetKindOf(activeDetail.assetType)) : []),
    [activeDetail],
  )
  /** 该资产已有图片的用途/视图（含注册表之外的旧值；空串 = 未标注单列） */
  const presentViewKinds = useMemo(
    () => (activeDetail ? viewKindsPresent(imageVersions, assetKindOf(activeDetail.assetType)) : []),
    [activeDetail, imageVersions],
  )
  /** `view_kind=''`（旧数据 / 没指定用途）的张数：单列「未标注」标签，不冒充默认视图 */
  const unlabeledCount = useMemo(
    () => imageVersions.filter((v) => String(v.viewKind ?? '') === '').length,
    [imageVersions],
  )
  /** 注册表之外的旧视图值（未知字符串原样列出，不伪造中文名） */
  const extraViewKinds = useMemo(
    () => presentViewKinds.filter(
      (k) => k !== '' && !registeredViews.some((v) => v.kind === k),
    ),
    [presentViewKinds, registeredViews],
  )
  /** 可以停在的视图值（注册表 + 旧值）；空视图也在内，选它不自动跳走 */
  const viewTabKinds = useMemo(() => {
    const out: string[] = registeredViews.map((v) => v.kind)
    for (const k of extraViewKinds) if (!out.includes(k)) out.push(k)
    return out
  }, [registeredViews, extraViewKinds])
  /** 当前视图下要显示的图片；'all' = 全部，未标注 = 只显示空串 */
  const shownVersions = useMemo(
    () => filterByViewKind(imageVersions, viewFilter),
    [imageVersions, viewFilter],
  )
  /** 当前视图的默认图（视图隔离：只认同一 view_kind 的 is_default） */
  const defaultImage = useMemo(() => {
    if (viewFilter === 'all') return imageVersions.find((v) => v.isDefault) ?? null
    if (viewFilter === UNLABELED_VIEW) {
      return imageVersions.find(
        (v) => v.isDefault && String(v.viewKind ?? '') === '',
      ) ?? null
    }
    return imageVersions.find((v) => v.isDefault && v.viewKind === viewFilter) ?? null
  }, [imageVersions, viewFilter])
  /** 当前视图名（'all' 时不适用） */
  const activeViewLabel = !activeDetail || viewFilter === 'all'
    ? '全部'
    : viewFilter === UNLABELED_VIEW
      ? '未标注'
      : viewKindTagLabel(viewFilter, assetKindOf(activeDetail.assetType))
  /** 候选版本 → 它是哪次局部优化的结果（卡片标注「来自局部优化」用） */
  const editByVersion = useMemo(() => {
    const map = new Map<string, ImageEditHistoryRow>()
    for (const row of editHistory) {
      if (row.result?.savedVersionBizId) map.set(row.result.savedVersionBizId, row)
    }
    return map
  }, [editHistory])
  const candidateCount = imageVersions.filter((v) => v.reviewStatus === 'candidate').length
  const adoptedCount = imageVersions.filter((v) => v.reviewStatus === 'adopted').length
  const selectedCandidates = useMemo(
    () => checked.filter((id) => imageVersions.some((v) => v.bizId === id && v.reviewStatus === 'candidate')),
    [checked, imageVersions],
  )
  /** 批量采用弹窗里要提示「其中 N 张文件不可读，将跳过」 */
  const batchBlockedCount = dialog?.kind === 'batch'
    ? dialog.ids.filter((id) => {
      const v = imageVersions.find((x) => x.bizId === id)
      return !!v && !!thumbFailed[v.relPath]
    }).length
    : 0

  // 视图切换收敛：所选视图不再属于该资产类型（换资产 / 旧值被清掉）→ 回到「全部」。
  // 注册表里的空视图**不重置** —— 这正是「选三视图 / 面部特写中间区域不切换」的修复点。
  useEffect(() => {
    if (viewFilter === 'all') return
    if (viewFilter === UNLABELED_VIEW) {
      if (unlabeledCount === 0) setViewFilter('all')
      return
    }
    if (!viewTabKinds.includes(viewFilter)) setViewFilter('all')
  }, [viewFilter, viewTabKinds, unlabeledCount])

  // 预览列表变化（保存 / 删除 / 刷新）时索引安全收敛：当前 key 不在了就夹取到新范围；
  // 列表空了直接关弹窗，绝不把越界下标交给子组件。
  useEffect(() => {
    if (dialog?.kind !== 'preview') return
    if (previewItems.length === 0) {
      setDialog(null)
      return
    }
    if (previewItems.some((item) => item.key === dialog.key)) return
    const next = clampPreviewIndex(dialog.index, previewItems.length)
    const item = previewItems[next]
    if (item) setDialog({ kind: 'preview', key: item.key, index: next })
  }, [dialog, previewItems])

  // 对比选择跟着列表收敛：被保存 / 删除的图从已选里剔掉；不足 2 张自动退出对比模式。
  useEffect(() => {
    if (!compareMode) return
    const valid = pruneComparePick(comparePick, previewItems.map((item) => item.key))
    if (valid.length !== comparePick.length) setComparePick(valid)
    if (previewItems.length < COMPARE_LIMIT) {
      setCompareMode(false)
      setComparePick([])
      setDialog((cur) => (cur?.kind === 'compare' ? null : cur))
    }
  }, [compareMode, comparePick, previewItems])

  // 对比弹窗里的两张图被删掉时退出，并提示重新选择，避免并排展示陈旧数据。
  useEffect(() => {
    if (dialog?.kind !== 'compare') return
    const keys = new Set(previewItems.map((item) => item.key))
    if (dialog.keys.some((key) => !keys.has(key))) {
      setDialog(null)
      setCompareMode(false)
      setComparePick([])
      setNotice('对比的图片已变化，请重新选择')
    }
  }, [dialog, previewItems])

  // ---------- 操作 ----------
  function pickTab(next: AssetTab): void {
    setTab(next)
    setSelected(null)
    setDetail(null)
    setDetailState('idle')
    setRelated([])
    setChecked([])
    setCompareMode(false)
    setComparePick([])
    setViewFilter('all')
    setImportViewKind(next === 'all' ? '' : defaultViewKind(next))
    setError(null)
    setNotice(null)
    setDialog(null)
    setMenuFor(null)
    setBatchPicked([])
    setRefDraft(null)
  }

  function pickAsset(a: AssetSummary): void {
    if (a.assetType === 'shot') return
    setSelected({ assetType: a.assetType, assetBizId: a.assetBizId })
    setViewFilter('all')
    setImportViewKind(defaultViewKind(a.assetType))
    setError(null)
    setNotice(null)
    setGenCtx(null)
  }

  async function refresh(): Promise<void> {
    setError(null)
    await loadAssets()
    if (selected) await loadDetail(selected)
  }

  // ---------- 道具 → 角色引用（asset_reference：可见 / 可改） ----------
  /** 正 / 反向引用都来自 `asset.detail`，不在前端另查数据库 */
  const references = useMemo<AssetReferenceView[]>(
    () => activeDetail?.references ?? [],
    [activeDetail],
  )
  const referencedBy = useMemo<AssetReferenceView[]>(
    () => activeDetail?.referencedBy ?? [],
    [activeDetail],
  )
  /** 资产变体（asset_variant）：只读展示，来自 asset.detail；不在此编辑，也不改变生成 */
  const variantFrom = activeDetail?.variantFrom ?? null
  const variantChildren = activeDetail?.variants ?? []
  const variantChain = activeDetail?.variantChain ?? null
  const variantCount = (variantFrom ? 1 : 0) + variantChildren.length
  /** 引用编辑的目标角色候选（资产列表里的角色） */
  const characterOptions = useMemo(
    () => assets.filter((a) => a.assetType === 'character'),
    [assets],
  )

  /** 打开「新增引用」草稿：默认第一个角色、face */
  function beginAddReference(): void {
    const draft: RefDraft = {
      characterBizId: characterOptions[0]?.assetBizId ?? '',
      usage: 'face',
      description: '',
    }
    refDraftBaseRef.current = JSON.stringify(draft)
    setRefDraft(draft)
    setError(null)
    setNotice(null)
  }

  /** 打开「修改引用」草稿：回填当前角色 / face·body / 理由 */
  function beginEditReference(row: AssetReferenceView): void {
    const draft: RefDraft = {
      relationBizId: row.relationBizId,
      characterBizId: row.target.bizId,
      usage: row.relationType === 'body' ? 'body' : 'face',
      description: row.description ?? '',
    }
    refDraftBaseRef.current = JSON.stringify(draft)
    setRefDraft(draft)
    setError(null)
    setNotice(null)
  }

  /**
   * 保存引用：新建 / 修改都走 `asset.upsertReference`（后端事务 + change_log）。
   * 成功后刷新详情；失败时保留草稿并把错误给用户改。
   */
  async function saveReference(): Promise<void> {
    const sel = selected
    const draft = refDraft
    const r = rootRef.current.trim()
    if (!sel || !draft || !r) return
    if (sel.assetType !== 'prop') {
      setError('只有道具可以建立「引用资产」（道具 → 角色）')
      return
    }
    if (!draft.characterBizId) {
      setError('先选择要引用的角色')
      return
    }
    setRefBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await window.api.cmd('asset.upsertReference', {
        root: r,
        propBizId: sel.assetBizId,
        characterBizId: draft.characterBizId,
        usage: draft.usage,
        description: draft.description.trim(),
        ...(draft.relationBizId ? { relationBizId: draft.relationBizId } : {}),
      })
      setRefDraft(null)
      setNotice(res.created
        ? `已新增引用 ${res.relationBizId}（生成道具图时会自动带上该角色的已采用图）`
        : `已更新引用 ${res.relationBizId}`)
      await refresh()
    } catch (e) {
      setError(errText(e))
    } finally {
      setRefBusy(false)
    }
  }

  /** 删除一条引用（逻辑删除；不动角色图片与历史任务） */
  async function removeReference(row: AssetReferenceView): Promise<void> {
    const r = rootRef.current.trim()
    if (!r) return
    setRefBusy(true)
    setError(null)
    setNotice(null)
    try {
      await window.api.cmd('asset.removeReference', {
        root: r,
        relationBizId: row.relationBizId,
      })
      if (refDraft?.relationBizId === row.relationBizId) setRefDraft(null)
      setNotice(`已删除引用 ${row.relationBizId}（关系行逻辑删除，图片与历史任务保留）`)
      await refresh()
    } catch (e) {
      setError(errText(e))
    } finally {
      setRefBusy(false)
    }
  }

  // ---------- 问题 8：多选资产 → 批量生成（每个资产 × 每张 = 一条任务） ----------
  function enterBatchMode(): void {
    setBatchMode(true)
    setBatchPicked([])
    setError(null)
    setNotice('多选模式：勾选资产后点「批量生成」')
  }

    function exitBatchMode(): void {
      if (batchBusy) return
      if (batchOpen && batchDirty) {
        setBatchDiscardAction('exit')
        setBatchDiscardConfirm(true)
        return
      }
      setBatchMode(false)
      setBatchPicked([])
      setBatchOpen(false)
      setBatchError(null)
    }

    function requestCloseBatch(): void {
      if (batchBusy) return
      if (batchDirty) {
        setBatchDiscardAction('close')
        setBatchDiscardConfirm(true)
        return
      }
      setBatchOpen(false)
    }

    function confirmDiscardBatch(): void {
      setBatchDiscardConfirm(false)
      if (batchDiscardAction === 'exit') {
        setBatchMode(false)
        setBatchPicked([])
        setBatchOpen(false)
        setBatchError(null)
      } else {
        setBatchOpen(false)
      }
    }

  function toggleBatchPick(a: AssetSummary): void {
    if (a.assetType === 'shot') return
    const key = batchAssetKey(a)
    setBatchPicked((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))
  }

  /**
   * 打开批量生成弹窗：读模型清单 + 每个选中资产的**已有视图计数**。
   *
   * D（R-032）：每个资产的目标视图选项来自该资产类型的注册表（下方渲染时用 viewsFor），
   * 这里只负责拿名字、锚点提示词有无与「已有 N 张」的计数 —— 空数据时也有完整选项，
   * 不会退化成只剩「默认 / 定妆照」。
   */
  async function openBatchGenerate(): Promise<void> {
    const picked = batchPickedAssets
    if (picked.length === 0) {
      setError('先在左侧勾选要批量生成的资产（多选模式下点资产行前面的勾选框）')
      return
    }
    setBatchOpen(true)
    setBatchError(null)
    setBatchState('loading')
    setBatchModels([])
    setBatchDetails({})
      setBatchViews({})
        setBatchKindViews({ ...EMPTY_BATCH_KIND_VIEWS })
    setBatchPromptEdits({})
    setBatchCounts({})
    setBatchRefs({})
    setBatchFocusKey(picked[0] ? batchAssetKey(picked[0]) : '')
    setBatchLibOpen(false)
    setBatchAdvancedOpen(false)
    setBatchResolution('')
    setBatchNegativePrompt('')
    setBatchQuality('')
    setBatchSeedText('')
    setBatchStyleStrengthText('')
    setBatchReferenceWeightText('')
    setBatchOutputFormat('')
    setBatchModelKey('')
    batchBaseRef.current = null
    try {
      const [models, defaults] = await Promise.all([
        window.api.query('assetGen.models'),
        window.api.query('providers.defaults').catch(() => null),
      ])
      const available = models.filter((m) => m.status === 'available')
      setBatchModels(available)
      const preferred = defaults?.image
        ? available.find((m) => m.providerId === defaults.image?.providerId
          && m.modelId === defaults.image?.modelId)
        : undefined
      const preferredKey = preferred ? `${preferred.providerId}::${preferred.modelId}` : ''
      setBatchModelKey(preferredKey)

      const entries = await Promise.all(picked.map(async (a) => {
        const key = batchAssetKey(a)
        try {
          let detail: AssetDetail | null = null
          let lastError: unknown = null
          // 第一次进入批量偶尔会先于会话/IPC 就绪：短暂重试，避免把“读取失败”静默当成短提示词。
          for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
              detail = await window.api.cmd('asset.detail', {
                root: root.trim(),
                assetType: a.assetType,
                assetBizId: a.assetBizId,
              })
              break
            } catch (e) {
              lastError = e
              if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 120))
            }
          }
          if (!detail) throw lastError ?? new Error('资产详情读取失败')
          const imageRows = (detail.versions ?? []).filter((v) => v.mediaKind === 'image')
        const viewCounts: Record<string, number> = {}
        for (const v of imageRows) {
          const kind = String(v.viewKind ?? '')
          if (!kind) continue
          viewCounts[kind] = (viewCounts[kind] ?? 0) + 1
        }
        const anchor = (detail.prompts ?? []).find((p) => (
          p.promptType.trim().toLowerCase() === 'image'
          && (p.purpose ?? '').trim().toLowerCase() === 'anchor'
          && String(p.content ?? '').trim().length > 0
        )) ?? null
        const kind = assetKindOf(a.assetType)
        const anchorPrompt = anchor
          ? buildAnchorPromptDraft({
            promptContent: anchor.content,
            projectVisualStyle: detail.projectVisualStyle,
          })
          : null
        const profilePrompt = buildAssetPromptDraft({
          assetName: detail.name || a.name,
          assetType: kind,
          description: String(detail.fields[DESCR_FIELD[kind]] ?? ''),
          visualPrompt: detail.fields.visual_prompt == null
            ? null
            : String(detail.fields.visual_prompt),
          projectVisualStyle: detail.projectVisualStyle,
        })
        const containsPerson = kind === 'prop'
          ? String(detail.fields.contains_person ?? '').trim()
          : ''
        const hasAssetReference = kind === 'prop' && (
          containsPerson === 'character'
            ? true
            : containsPerson === 'none'
              ? false
              : (detail.references ?? []).length > 0
        )
        const hasUnknownPerson = kind === 'prop' && (
          containsPerson === 'unnamed'
            ? true
            : containsPerson === '' && String(detail.fields.notes ?? '').includes('画面内人物为无名者')
        )
        return [key, {
          name: detail.name,
          viewCounts,
          hasAnchorPrompt: anchor !== null,
          anchorPrompt,
            profilePrompt,
            imageVersions: imageRows,
            references: detail.references ?? [],
            viewContext: {
            subjectType: kind === 'character' ? String(detail.fields.subject_type ?? '').trim() : '',
            containsPerson,
            hasAssetReference,
              hasUnknownPerson,
            },
            detailError: null,
          }] as const
        } catch (e) {
          return [key, {
            name: a.name,
          viewCounts: {},
          hasAnchorPrompt: false,
          anchorPrompt: null,
            profilePrompt: fallbackBatchPrompt(a),
            imageVersions: [],
            references: [],
            viewContext: {
            subjectType: '',
            containsPerson: '',
              hasAssetReference: false,
              hasUnknownPerson: false,
            },
            detailError: errText(e),
          }] as const
        }
      }))
      const failed = entries.filter(([, info]) => info.detailError)
      setBatchDetails(Object.fromEntries(entries))
      setBatchViews(Object.fromEntries(entries.map(([key]) => [key, ''])))
      batchBaseRef.current = {
        count: batchCount,
        source: batchSource,
        modelKey: preferredKey,
        aspect: batchAspect,
        size: batchSize,
      }
      setBatchState('ready')
      if (failed.length > 0) {
      setBatchError(`以下资产资料读取失败：${failed.map(([, info]) => info.name).join('、')}；请返回后重试`)
      }
      if (available.length === 0) {
        setBatchError('还没有可用的图片生成服务：先在「模型与接口设置」里配置服务商与接口密钥')
      }
    } catch (e) {
      setBatchState('error')
      setBatchError(errText(e))
    }
  }

  async function loadBatchLibrary(keyword: string): Promise<void> {
    const r = root.trim()
    if (!r) return
    setBatchLibState('loading')
    setBatchLibError(null)
    try {
      const res = await window.api.query('mediaLibrary.list', {
        projectPath: r,
        type: 'image',
        lifecycle: 'active',
        ...(keyword.trim() ? { keyword: keyword.trim() } : {}),
        limit: 200,
        offset: 0,
      })
      setBatchLibRows(res.rows)
      setBatchLibState('ready')
    } catch (e) {
      setBatchLibRows([])
      setBatchLibState('error')
      setBatchLibError(errText(e))
    }
  }

  function openBatchLibrary(): void {
    if (!batchFocusKey) return
    setBatchLibKey(batchFocusKey)
    setBatchLibQuery('')
    setBatchLibOpen(true)
    void loadBatchLibrary('')
  }

  function addBatchLibraryRef(row: MediaLibraryRow): void {
    const key = batchLibKey || batchFocusKey
    if (!key) return
    const maxRefs = batchSelectedModel?.maxReferenceImages ?? 4
    setBatchRefs((prev) => {
      const current = prev[key] ?? []
      if (current.some((r) => r.mediaFileBizId === row.bizId)) return prev
      if (current.length >= maxRefs) return prev
      return {
        ...prev,
        [key]: [
          ...current,
          {
            key: `f:${row.bizId}`,
            mediaFileBizId: row.bizId,
            fileName: row.displayName || row.fileName,
            relPath: row.relPath,
            source: 'library',
          },
        ],
      }
    })
  }

      function openBatchImport(): void {
        if (!batchFocusAsset || batchBusy) return
        const kind = assetKindOf(batchFocusAsset.assetType)
        const view = batchViews[batchFocusKey]
          || batchKindViews[kind]
          || defaultViewKind(kind)
    pickAsset(batchFocusAsset)
    setImportViewKind(view)
    importBaseRef.current = JSON.stringify({ viewKind: view, tool: importTool })
    setImportOpen(true)
  }

  /**
   * 提交批量生成：每个资产 × 每资产张数 = N 条 n=1 任务（任务层拆分）。
   * 只建任务 / 落文件；结果仍是临时结果，保存走「待保存」区的 media.saveResult（R-026）。
   */
  async function submitBatchGenerate(): Promise<void> {
    const picked = batchPickedAssets
    const r = root.trim()
    if (!r || picked.length === 0 || batchBusy) return
    const failedDetails = picked.filter((a) => batchDetails[batchAssetKey(a)]?.detailError)
    if (failedDetails.length > 0) {
      setBatchError(`以下资产资料读取失败：${failedDetails.map((a) => a.name).join('、')}；请返回后重试`)
      return
    }
    for (const a of picked) {
      const key = batchAssetKey(a)
      if (!(key in batchPromptEdits)) continue
      const value = (batchPromptEdits[key] ?? '').trim()
      if (!value) {
        setBatchError('提示词不能为空；请填写内容')
        return
      }
    }
    const advancedNumber = (
      label: string,
      raw: string,
    ): number | undefined => {
      if (!raw.trim()) return undefined
      const n = Number(raw)
      if (!Number.isFinite(n)) {
        setBatchError(`${label}必须是数字`)
        return NaN
      }
      return n
    }
    const seedValue = advancedNumber('种子', batchSeedText)
    const styleStrengthValue = advancedNumber('风格强度', batchStyleStrengthText)
    const referenceWeightValue = advancedNumber('参考图权重', batchReferenceWeightText)
    if ([seedValue, styleStrengthValue, referenceWeightValue].some((v) => Number.isNaN(v))) return
    if (seedValue !== undefined && (!Number.isInteger(seedValue) || seedValue < 0)) {
      setBatchError('种子必须是非负整数')
      return
    }
    setBatchBusy(true)
    setBatchError(null)
    setError(null)
    setNotice(null)
    try {
      const totalExpected = picked.reduce((sum, a) => (
        sum + (batchCounts[batchAssetKey(a)] ?? batchCount)
      ), 0)
      const model = batchModelKey
        ? {
          providerId: batchModelKey.split('::')[0] ?? '',
          modelId: batchModelKey.split('::')[1] ?? '',
        }
        : {}
      const res = await window.api.cmd('assetGen.generateBatch', {
        root: r,
        items: picked.map((a) => {
          const key = batchAssetKey(a)
              const viewKind = batchViewForAsset(a)
          const custom = key in batchPromptEdits
          const prompt = custom
            ? (batchPromptEdits[key] ?? '').trim()
            : ''
          const refs = batchRefs[key] ?? []
          return {
            assetType: a.assetType,
            assetBizId: a.assetBizId,
            count: batchCounts[key] ?? batchCount,
            ...(viewKind ? { viewKind } : {}),
            ...(custom && prompt ? { prompt, promptSource: 'manual' as const } : {}),
            ...(refs.length > 0
              ? {
                referenceImages: refs.map((r) => (
                  r.versionBizId
                    ? { versionBizId: r.versionBizId }
                    : { mediaFileBizId: r.mediaFileBizId ?? '' }
                )),
              }
              : {}),
          }
        }),
        count: batchCount,
        promptSource: batchSource,
        ...(batchAspect ? { aspectRatio: batchAspect } : {}),
        ...(batchSize ? { size: batchSize } : {}),
        ...(batchResolution && batchSelectedModel?.resolutions.includes(batchResolution)
          ? { resolution: batchResolution }
          : {}),
        ...(batchNegativePrompt.trim() && batchSelectedModel?.supportsNegativePrompt
          ? { negativePrompt: batchNegativePrompt.trim() }
          : {}),
        ...(batchQuality && batchSelectedModel?.qualityLevels.includes(batchQuality)
          ? { quality: batchQuality }
          : {}),
        ...(seedValue !== undefined && batchSelectedModel?.supportsSeed
          ? { seed: seedValue }
          : {}),
        ...(styleStrengthValue !== undefined && batchSelectedModel?.supportsStyleStrength
          ? { styleStrength: styleStrengthValue }
          : {}),
        ...(referenceWeightValue !== undefined && batchSelectedModel?.supportsReferenceWeight
          ? { referenceWeight: referenceWeightValue }
          : {}),
        ...(batchOutputFormat && batchSelectedModel?.outputFormats.includes(batchOutputFormat)
          ? { outputFormat: batchOutputFormat }
          : {}),
        ...model,
      })
      window.dispatchEvent(new Event('wb:jobs-changed'))
      const skipped = res.skipped
      setNotice(
        `已创建 ${res.jobs.length} 个任务（${picked.length} 个资产，共 ${totalExpected} 张；`
        + `批次 ${res.batchGroupId}）。每张一个任务，结果仍是临时结果：`
        + '在各资产的「待保存」区或生成页保存（不自动采用）。'
        + (skipped.length > 0 ? `跳过 ${skipped.length} 个资产。` : ''),
      )
      if (skipped.length > 0) {
        setError(`以下资产没有生成：${skipped.map((s) => `${s.assetBizId}（${s.reason}）`).join('；')}`)
      }
      setBatchOpen(false)
      setBatchMode(false)
      setBatchPicked([])
      await refresh()
    } catch (e) {
      setBatchError(errText(e))
    } finally {
      setBatchBusy(false)
    }
  }

  /**
   * R-026「生成 ≠ 保存 ≠ 采用」：把一条刚生成、还没保存的图片结果就地保存成候选。
   *
   * 保存本身走 `media.saveResult`（事务 / change_log / 版本号都在领域层），
   * 这里只提供当前资产与结果 ID；保存后刷新详情 —— 图片从「待保存」进入正常版本列表。
   * 不自动采用、不自动设默认（R-027）。
   */
  async function savePendingResult(p: AssetPendingResult): Promise<void> {
    const r = rootRef.current.trim()
    const sel = selected
    if (!r || !sel) return
    setBusy(`savePending:${p.resultBizId}`)
    setError(null)
    setNotice(null)
    try {
      const saved = await window.api.cmd('media.saveResult', {
        root: r,
        resultBizId: p.resultBizId,
        assetType: sel.assetType,
        assetBizId: sel.assetBizId,
        // B：把任务快照里的目标视图一起带下去（不再存成空 view_kind）
        ...(p.viewKind ? { viewKind: p.viewKind } : {}),
      })
      setNotice(saved.reused
        ? `这条结果已经保存过：${saved.versionBizId}（候选，未自动采用）`
        : `已保存为候选 ${saved.versionBizId}（未自动采用、未设为默认；可在下方版本列表审核）`)
      await refresh()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  /**
   * 全部保存（R-026）：逐条走同一个 `media.saveResult`（幂等），不另造批量写法。
   * 单条失败不影响其它条，失败原因逐条汇总给用户看；保存后不自动采用。
   */
  async function saveAllPendingResults(): Promise<void> {
    const r = rootRef.current.trim()
    const sel = selected
    if (!r || !sel || pendingResults.length === 0) return
    setBusy('savePendingAll')
    setError(null)
    setNotice(null)
    let savedCount = 0
    let reusedCount = 0
    const failed: string[] = []
    try {
      for (const p of pendingResults) {
        try {
          const res = await window.api.cmd('media.saveResult', {
            root: r,
            resultBizId: p.resultBizId,
            assetType: sel.assetType,
            assetBizId: sel.assetBizId,
            // B：逐条带各自任务快照的视图（批次里不同视图混在一起也各归各位）
            ...(p.viewKind ? { viewKind: p.viewKind } : {}),
          })
          if (res.reused) reusedCount += 1
          else savedCount += 1
        } catch (e) {
          failed.push(`${p.resultBizId}：${errText(e)}`)
        }
      }
      const parts = [`已保存 ${savedCount} 张`]
      if (reusedCount > 0) parts.push(`${reusedCount} 张之前已保存`)
      if (failed.length > 0) parts.push(`失败 ${failed.length} 条`)
      parts.push('（保存为候选，未自动采用、未设为默认）')
      setNotice(parts.join(' · '))
      if (failed.length > 0) setError(failed.join('；'))
      await refresh()
    } finally {
      setBusy(null)
    }
  }

  /**
   * 当前类别统一保存：按「全部 / 角色 / 场景 / 道具」扫描该类别下所有资产的
   * 待保存结果，逐条走同一个 media.saveResult（幂等、不自动采用/设默认）。
   */
  async function saveCategoryPendingResults(): Promise<void> {
    const r = root.trim()
    if (!r || categoryAssets.length === 0 || busy) return
    setBusy('saveCategoryAll')
    setError(null)
    setNotice(null)
    let savedCount = 0
    let reusedCount = 0
    const failed: string[] = []
    try {
      for (const a of categoryAssets) {
        try {
          const detail = await window.api.cmd('asset.detail', {
            root: r,
            assetType: a.assetType,
            assetBizId: a.assetBizId,
          })
          for (const p of detail.pendingResults ?? []) {
            try {
              const res = await window.api.cmd('media.saveResult', {
                root: r,
                resultBizId: p.resultBizId,
                assetType: a.assetType,
                assetBizId: a.assetBizId,
                ...(p.viewKind ? { viewKind: p.viewKind } : {}),
              })
              if (res.reused) reusedCount++
              else savedCount++
            } catch (e) {
              failed.push(`${a.name}/${p.resultBizId}：${errText(e)}`)
            }
          }
        } catch (e) {
          failed.push(`${a.name}：${errText(e)}`)
        }
      }
      const parts = [`当前类别统一保存：已保存 ${savedCount} 张`]
      if (reusedCount > 0) parts.push(`${reusedCount} 张之前已保存`)
      if (failed.length > 0) parts.push(`失败 ${failed.length} 条`)
      parts.push('（保存为候选，未自动采用、未设为默认）')
      setNotice(parts.join(' · '))
      if (failed.length > 0) setError(failed.join('；'))
      await refresh()
    } finally {
      setBusy(null)
    }
  }

  /**
   * 重新定位缺失文件（B-06 / UI-06 §8.4、UI-06 §15.4）：
   * 复用素材库的 `mediaLibrary.relink` 领域逻辑（哈希一致才接受、事务 + change_log），
   * 不在资产模块里复制一套路径校验。
   */
  async function relinkVersion(v: AssetVersionRow): Promise<void> {
    const r = rootRef.current.trim()
    if (!r) return
    setBusy(`relink:${v.bizId}`)
    setError(null)
    setNotice(null)
    try {
      const picked = await window.api.cmd('mediaLibrary.pickFiles', {
        title: '重新定位图片文件',
        multi: false,
      })
      if (picked.unsupported) {
        setError('当前环境不支持系统文件选择框，请在桌面版重新定位。')
        return
      }
      if (picked.canceled || picked.files.length === 0) {
        setNotice('已取消重新定位')
        return
      }
      const res = await window.api.cmd('mediaLibrary.relink', {
        projectPath: r,
        fileBizId: v.mediaFileBizId,
        newPath: picked.files[0]!,
      })
      if (!res.ok) {
        setError(res.message ?? '重新定位失败')
        return
      }
      // 文件回来了：清掉这张图的缩略图失败缓存，刷新后再取一次
      setThumbTried((prev) => {
        const next = { ...prev }
        delete next[v.relPath]
        return next
      })
      setThumbFailed((prev) => {
        const next = { ...prev }
        delete next[v.relPath]
        return next
      })
      setThumbs((prev) => {
        const next = { ...prev }
        delete next[v.relPath]
        return next
      })
      setNotice('已重新定位；文件内容哈希与登记一致，状态恢复正常。')
      await refresh()
    } catch (e) {
      setError(`重新定位失败：${errText(e)}`)
    } finally {
      setBusy(null)
    }
  }

  /** 导入结果 → 摘要（按钮导入与拖拽导入共用同一套文案） */
  function reportImport(r: AssetImportResult): void {
    const parts = [`导入 ${r.imported} 张`]
    if (r.skipped > 0) parts.push(`跳过 ${r.skipped} 张（内容相同）`)
    if (r.rejected.length > 0) parts.push(`拒绝 ${r.rejected.length} 个`)
    parts.push('（进入候选，未自动采用）')
    setNotice(parts.join(' · '))
    if (r.rejected.length > 0) {
      setError(r.rejected.slice(0, 3).map((x) => `${x.file}：${x.reason}`).join('；'))
    }
  }

  async function onImport(): Promise<void> {
    if (!selected) return
    setBusy('import')
    setError(null)
    setNotice(null)
    try {
      const r = await window.api.cmd('asset.importImages', {
        root: root.trim(),
        assetType: selected.assetType,
        assetBizId: selected.assetBizId,
        ...(importViewKind ? { viewKind: importViewKind } : {}),
        ...(importTool.trim() ? { sourceTool: importTool.trim() } : {}),
      })
      if (r.canceled) {
        setNotice('已取消导入')
        return
      }
      reportImport(r)
      setImportOpen(false)
      await refresh()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  /**
   * 拖拽导入：路径已由 preload（webUtils.getPathForFile）取好，直接交给主进程校验。
   * 多文件一次导入；同内容 / 不支持的类型由 importImages 汇总返回。
   */
  async function importPaths(paths: string[]): Promise<void> {
    if (!selected) {
      setError('先在左侧选择一个资产')
      return
    }
    if (paths.length === 0) {
      setError('当前版本无法读取拖拽文件的路径，请点「导入图片」选择文件。')
      return
    }
    setBusy('import')
    setError(null)
    setNotice(null)
    try {
      const r = await window.api.cmd('asset.importImages', {
        root: root.trim(),
        assetType: selected.assetType,
        assetBizId: selected.assetBizId,
        files: paths,
        ...(importViewKind ? { viewKind: importViewKind } : {}),
        ...(importTool.trim() ? { sourceTool: importTool.trim() } : {}),
      })
      if (r.canceled) {
        setNotice('已取消导入')
        return
      }
      reportImport(r)
      await refresh()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  /**
   * 中栏拖放：取不到路径（浏览器测试台 / 非本地文件）时回退提示去点按钮。
   * Renderer 不碰 fs，路径只能问 preload。
   */
  function onDropFiles(fileList: FileList | null): void {
    setDropActive(false)
    if (busy) return
    const all = fileList ? Array.from(fileList) : []
    if (all.length === 0) return
    const paths: string[] = []
    for (const f of all) {
      const p = window.api.files.pathForFile(f)
      if (p) paths.push(p)
    }
    if (paths.length === 0) {
      setError('当前版本无法读取拖拽文件的路径，请点「导入图片」选择文件。')
      return
    }
    if (paths.length < all.length) {
      setNotice(`有 ${all.length - paths.length} 个文件取不到路径，已跳过；其余正在导入。`)
    }
    void importPaths(paths)
  }

  // ---------- 音色参考（功能设计 6.5：只做参考输入，不做音频生成 / 剪辑） ----------

  async function onVoiceImport(): Promise<void> {
    if (!selected || selected.assetType !== 'character') return
    setBusy('voice:import')
    setError(null)
    setNotice(null)
    try {
      const r = await window.api.cmd('voice.import', {
        root: root.trim(),
        characterBizId: selected.assetBizId,
      })
      if (r.canceled) {
        setNotice('已取消选择音频')
        return
      }
      setVoice(r)
      setVoiceAudio(null)
      setNotice(`音色参考已${voice ? '替换' : '设置'}：${r.originalName}（旧文件保留，不移除）`)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function onVoiceRemove(): Promise<void> {
    if (!selected || selected.assetType !== 'character') return
    setBusy('voice:remove')
    setError(null)
    setNotice(null)
    try {
      const r = await window.api.cmd('voice.remove', {
        root: root.trim(),
        characterBizId: selected.assetBizId,
      })
      setVoice(null)
      setVoiceAudio(null)
      setNotice(r.removed ? '已移除角色音色（音频文件保留）' : '这个角色没有角色音色')
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function onVoicePlay(): Promise<void> {
    if (!voice) return
    setBusy('voice:play')
    setError(null)
    try {
      const r = await window.api.query('media.audio', {
        root: root.trim(),
        relPath: voice.file.relPath,
      })
      setVoiceAudio(r.dataUrl)
    } catch (e) {
      setError(`音频试听失败：${errText(e)}`)
    } finally {
      setBusy(null)
    }
  }

  /**
   * 保存角色音色**描述**（默认值；音色是拆镜输入，不是后置环节）。
   * 参考样本走 voice.import；两者互不覆盖。
   */
  async function onVoiceProfileSave(): Promise<void> {
    if (!selected || selected.assetType !== 'character') return
    setBusy('voice:profile')
    setError(null)
    setNotice(null)
    try {
      const profile = await window.api.cmd('voice.setProfile', {
        root: root.trim(),
        characterBizId: selected.assetBizId,
        description: voiceDesc.trim() || null,
      })
      setVoiceProfile(profile)
      setVoiceDesc(profile?.description ?? '')
      setNotice(profile?.description ? '角色音色设定已保存（拆镜时会作为输入）' : '已清空角色音色设定')
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function runAdopt(ids: string[]): Promise<void> {
    // 文件 failed（缩略图读不到）的不送去采用：先在界面拦住，批量时跳过并汇总
    const blocked = ids.filter((id) => {
      const v = imageVersions.find((x) => x.bizId === id)
      return !!v && !!thumbFailed[v.relPath]
    })
    const send = ids.filter((id) => !blocked.includes(id))

    setBusy('adopt')
    setError(null)
    setNotice(null)
    try {
      if (send.length === 0) {
        setError(`文件无法读取，不能采用：${blocked.join('、')}；请先恢复文件或重新导入。`)
        setDialog(null)
        return
      }
      if (send.length === 1) {
        await window.api.cmd('asset.adopt', { root: root.trim(), versionBizId: send[0] })
        setNotice(`已采用 ${send[0]}（未自动设为默认）`)
      } else {
        const r = await window.api.cmd('asset.adoptBatch', {
          root: root.trim(),
          versionBizIds: send,
        })
        const parts = [`已采用 ${r.adopted} 张`]
        if (r.alreadyAdopted > 0) parts.push(`原本已采用 ${r.alreadyAdopted} 张`)
        if (r.skipped.length + blocked.length > 0) {
          parts.push(`跳过 ${r.skipped.length + blocked.length} 张`)
        }
        parts.push('（未自动设为默认）')
        setNotice(parts.join(' · '))
        const reasons = [
          ...r.skipped.map((s) => `${s.versionBizId}：${s.reason}`),
          ...blocked.map((id) => `${id}：图片文件无法读取`),
        ]
        if (reasons.length > 0) setError(reasons.join('；'))
      }
      if (blocked.length > 0) {
        setError((prev) => [prev, `文件不可读未采用：${blocked.join('、')}`].filter(Boolean).join('；'))
      }
      setChecked([])
      setDialog(null)
      await refresh()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function doSetDefault(v: AssetVersionRow): Promise<void> {
    setBusy(`default:${v.bizId}`)
    setError(null)
    setNotice(null)
    try {
      await window.api.cmd('asset.setDefault', {
        root: root.trim(),
        versionBizId: v.bizId,
        // R-032：在某个视图下点「设默认」= 把这一版归入该视图并设为它的默认
        ...(viewFilter !== 'all' ? { viewKind: viewFilter } : {}),
      })
      setNotice(`已设为当前默认：${v.bizId}（旧图片保留，历史任务不受影响）`)
      setDialog(null)
      await refresh()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function doClearDefault(v: AssetVersionRow): Promise<void> {
    setBusy(`clear-default:${v.bizId}`)
    setError(null)
    setNotice(null)
    try {
      const out = await window.api.cmd('asset.clearDefault', {
        root: root.trim(), versionBizId: v.bizId,
      })
      setNotice(out.changed
        ? `已取消当前默认：${v.bizId}（采用状态与文件不变；如需默认请重新指定）`
        : `${v.bizId} 本来就不是当前默认`)
      setDialog(null)
      await refresh()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  /**
   * 删除一张资产图片（逻辑删除）。
   * B-10 / UI-06 §9.4：被任务 / 分镜引用时后端先拒绝（versionReferenced），
   * 界面把引用提示留在弹窗里；用户点「仍然删除」才带 confirmReferenced 再提交。
   */
  async function doDelete(v: AssetVersionRow, opts: { force?: boolean } = {}): Promise<void> {
    setBusy(`delete:${v.bizId}`)
    setError(null)
    setNotice(null)
    try {
      await window.api.cmd('asset.reject', {
        root: root.trim(),
        versionBizId: v.bizId,
        ...(opts.force ? { confirmReferenced: true } : {}),
      })
      setDeleteRefusal(null)
      setNotice(`已删除 ${v.bizId}（逻辑删除：列表隐藏，版本记录与文件保留）`)
      setDialog(null)
      setChecked((prev) => prev.filter((id) => id !== v.bizId))
      await refresh()
    } catch (e) {
      if (errCode(e) === 'versionReferenced') {
        // 不关弹窗：让用户看到引用计数与「仍然删除」
        setDeleteRefusal({ versionBizId: v.bizId, message: errText(e) })
        return
      }
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  /**
   * 删除资产（UI-06 §14）：二次确认 → 后端查引用。
   * 有引用：把计数留在弹窗里，提示先解除；无引用：逻辑删除并刷新列表。
   */
  async function doDeleteAsset(): Promise<void> {
    if (!selected) return
    setBusy('deleteAsset')
    setError(null)
    setNotice(null)
    setDeleteRefs(null)
    try {
      const r = await window.api.cmd('asset.delete', {
        root: root.trim(),
        assetType: selected.assetType,
        assetBizId: selected.assetBizId,
      })
      if (!r.ok) {
        setDeleteRefs(r)
        setError(r.message ?? '这个资产还有引用，不能删除；请先解除引用。')
        return
      }
      setDialog(null)
      setDeleteRefs(null)
      setSelected(null)
      setDetail(null)
      setDetailState('idle')
      setChecked([])
      setNotice(r.message ?? '已删除资产（逻辑删除）')
      await loadAssets()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  /** 打开「新建资产」弹窗：记录空表单基线，自动填入的值不算未保存编辑 */
  function openCreateAsset(): void {
    const nextType = tab === 'all' ? 'character' : tab
    setCreateType(nextType)
    setCreateName('')
    setCreateDesc('')
    createBaseRef.current = JSON.stringify({ type: nextType, name: '', desc: '' })
    setCreateOpen(true)
    setError(null)
    setNotice(null)
  }

  async function onCreateAsset(): Promise<void> {
    const r = root.trim()
    if (!r) { setError('先选一个项目'); return }
    const name = createName.trim()
    if (!name) { setError('资产名称不能为空'); return }
    setBusy('create')
    setError(null)
    setNotice(null)
    try {
      const created = await window.api.cmd('asset.create', {
        root: r,
        assetType: createType,
        name,
        ...(createDesc.trim() ? { description: createDesc.trim() } : {}),
      })
      setCreateOpen(false)
      setCreateName('')
      setCreateDesc('')
      setTab(createType)
      setQuery('')
      setQueryDebounced('')
      setFilter('all')
      await loadAssets()
      setSelected({ assetType: createType, assetBizId: created.bizId })
      setNotice(`已新建${TYPE_LABEL[createType]} ${created.bizId}（未生成图片、未创建任务）`)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  /** B-12 / UI-06 §12.3：编辑弹窗覆盖资料管理的全部可编辑字段 */
  function beginEdit(): void {
    if (!activeDetail || !selected) return
    const form: Record<string, string> = {}
    for (const f of EDIT_FIELDS[selected.assetType]) {
      form[f.key] = editValueText(activeDetail.fields[f.key])
    }
    editBaseRef.current = JSON.stringify(form)
    setEditForm(form)
    setEditExpectedAt(activeDetail.updatedAt)
    setDialog({ kind: 'editAsset' })
    setError(null)
    setNotice(null)
  }

  async function saveEdit(): Promise<void> {
    if (!selected || !activeDetail || !editForm) return
    const name = String(editForm.name ?? '').trim()
    if (!name) { setError('资产名称不能为空'); return }
    setBusy('edit')
    setError(null)
    setNotice(null)
    try {
      await window.api.cmd('doc.update', {
        root: root.trim(),
        category: selected.assetType,
        bizId: selected.assetBizId,
        fields: { ...editForm, name },
        expectedUpdatedAt: editExpectedAt,
      })
      setEditForm(null)
      setDialog(null)
      setNotice('已保存资产资料（不自动重新生成图片）')
      await refresh()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  function openGen(): void {
    if (!selected || !activeDetail) return
    setGenCtx({
      projectId,
      projectName: projName,
      projectRoot: root.trim(),
      assetType: selected.assetType,
      assetBizId: selected.assetBizId,
      assetName: activeDetail.name,
      description: String(activeDetail.fields[DESCR_FIELD[selected.assetType]] ?? ''),
      // 完整版本行：UI-07 要用 relPath 做参考图与缩略图（R-026：本页只读，不改审核状态）
      versions: imageVersions,
      // B-01：生成目标视图由中栏当前视图/导入视图带过去，UI-07 可以再改
      initialViewKind: importViewKind || defaultViewKind(selected.assetType),
    })
  }

  function retryThumb(relPath: string): void {
    setThumbTried((prev) => {
      const next = { ...prev }
      delete next[relPath]
      return next
    })
    setThumbFailed((prev) => {
      const next = { ...prev }
      delete next[relPath]
      return next
    })
  }

  function toggleCheck(id: string): void {
    setChecked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  // ---------- 问题 4/5：大图预览 ----------
  /** 用稳定 key 打开预览（已保存版本与待保存结果同一套弹窗） */
  function openPreview(key: string): void {
    const index = previewItems.findIndex((item) => item.key === key)
    if (index < 0) return
    setDialog({ kind: 'preview', key, index })
  }

  /** 上一张 / 下一张：首尾循环；关掉时写回 key，列表变化后仍能收敛 */
  function changePreviewIndex(next: number): void {
    if (previewItems.length === 0) return
    const index = clampPreviewIndex(next, previewItems.length)
    const item = previewItems[index]
    if (!item) return
    setDialog({ kind: 'preview', key: item.key, index })
  }

  // ---------- 问题 7：图片对比 ----------
  function enterCompareMode(): void {
    if (previewItems.length < COMPARE_LIMIT) {
      setNotice(`至少需要 ${COMPARE_LIMIT} 张可预览图片才能对比`)
      return
    }
    setCompareMode(true)
    setComparePick([])
    setError(null)
    setNotice(`对比模式：点击图片选择两张（最多 ${COMPARE_LIMIT} 张），选好后点「开始对比」`)
  }

  function exitCompareMode(): void {
    setCompareMode(false)
    setComparePick([])
    setNotice(null)
  }

  function toggleCompare(key: string): void {
    if (!compareMode) return
    const next = toggleComparePick(comparePick, key)
    if (next.length === comparePick.length && !comparePick.includes(key)) {
      setNotice(`对比最多选 ${COMPARE_LIMIT} 张；请先取消一张再选`)
      return
    }
    setComparePick(next)
  }

  function startCompare(keys: readonly string[]): void {
    if (!canStartCompare(keys)) {
      setNotice(`至少选择 ${COMPARE_LIMIT} 张图片才能开始对比`)
      return
    }
    const [first, second] = keys
    if (!first || !second) return
    setDialog({ kind: 'compare', keys: [first, second] })
  }

  /** 预览里点「对比」：收起预览、进入对比模式，并把当前这张先选上 */
  function startCompareFromPreview(item: AssetPreviewItem): void {
    if (previewItems.length < COMPARE_LIMIT) {
      setNotice(`至少需要 ${COMPARE_LIMIT} 张可预览图片才能对比`)
      return
    }
    setDialog(null)
    setCompareMode(true)
    setComparePick([item.key])
    setNotice('已选 1 张；请在图片上再选 1 张，然后点「开始对比」')
  }

  function closeCompare(): void {
    setDialog(null)
    setCompareMode(false)
    setComparePick([])
  }

  function togglePrompt(bizId: string): void {
    setExpandedPrompts((prev) => {
      const next = { ...prev }
      if (next[bizId]) delete next[bizId]
      else next[bizId] = true
      return next
    })
  }

  async function copyPrompt(p: AssetPrompt): Promise<void> {
    const ok = await copyText(p.content)
    if (!ok) {
      setError('复制失败：当前环境不允许操作剪贴板')
      return
    }
    setCopiedPrompt(p.bizId)
    setNotice(`已复制提示词内容：${p.bizId}`)
    window.setTimeout(() => {
      setCopiedPrompt((cur) => (cur === p.bizId ? null : cur))
    }, 2000)
  }

  // 拖动分隔条由通用 PanelSplitter 处理（A-01）；这里只保留布局重置入口

  // P3 焦点：UI-06 的存量自绘弹窗（.asset-overlay）补 Esc / Tab 陷阱 / 焦点归还；
  // preview / compare / editInfo / edit 已使用 ui/Dialog，不重复接管。
  const legacyDialogOpen = createOpen || importOpen
    || (dialog !== null
      && dialog.kind !== 'preview'
      && dialog.kind !== 'compare'
      && dialog.kind !== 'editInfo'
      && dialog.kind !== 'edit')
  useOverlayFocus(legacyDialogOpen, () => {
    if (createOpen) setCreateOpen(false)
    else if (importOpen) setImportOpen(false)
    else setDialog(null)
  }, {
    busy: busy !== null,
    key: createOpen ? 'create' : importOpen ? 'import' : legacyDialogOpen ? (dialog?.kind ?? '') : '',
  })

  const hasRoot = root.trim().length > 0
  const working = busy !== null
  const batchFocusAsset = batchPickedAssets.find((a) => batchAssetKey(a) === batchFocusKey) ?? null
  const batchFocusInfo = batchFocusKey ? batchDetails[batchFocusKey] : undefined
  const batchTotalCount = batchPickedAssets.reduce(
    (sum, a) => sum + (batchCounts[batchAssetKey(a)] ?? batchCount),
    0,
  )
    const batchFocusKind = batchFocusAsset ? assetKindOf(batchFocusAsset.assetType) : 'character'
    const batchViewForAsset = (a: AssetSummary): string => {
      const kind = assetKindOf(a.assetType)
      return batchViews[batchAssetKey(a)] || batchKindViews[kind] || ''
    }
    const batchFocusView = batchFocusKey && batchFocusAsset
      ? (batchViewForAsset(batchFocusAsset) || defaultViewKind(batchFocusKind))
      : ''
    const batchFocusAutoBase = batchFocusInfo && !batchFocusInfo.detailError
      ? batchBasePrompt(batchFocusInfo, batchSource)
      : ''
    const batchFocusAutoPrompt = batchFocusAsset && batchFocusAutoBase
      ? buildViewPrompt({
        assetType: batchFocusKind,
        viewKind: batchFocusView,
        basePrompt: batchFocusAutoBase,
        ...(batchFocusInfo?.viewContext ?? {}),
      }).prompt
      : ''
    const batchFocusPrompt = batchFocusKey === ''
      ? ''
      : (batchPromptEdits[batchFocusKey] ?? batchFocusAutoPrompt)
    const batchFocusFinalPrompt = batchFocusAsset
      ? buildViewPrompt({
        assetType: batchFocusKind,
        viewKind: batchFocusView,
        basePrompt: batchFocusPrompt,
        ...(batchFocusInfo?.viewContext ?? {}),
      }).prompt
      : batchFocusPrompt

    // 批量工作区上方的提示词编辑框随内容伸缩（宽度变化时重算换行后的高度）。
    useEffect(() => {
      const el = batchPromptTextareaRef.current
      if (!el) return
      const resize = (): void => {
        el.style.height = 'auto'
        el.style.height = `${el.scrollHeight + 2}px`
      }
      resize()
      let observer: ResizeObserver | null = null
      if (typeof ResizeObserver !== 'undefined') {
        let lastWidth = el.clientWidth
        observer = new ResizeObserver(() => {
          if (el.clientWidth === lastWidth) return
          lastWidth = el.clientWidth
          resize()
        })
        observer.observe(el)
      }
      return () => observer?.disconnect()
    }, [batchFocusPrompt, batchFocusKey, batchOpen])

    const batchFocusRefs = batchFocusKey ? (batchRefs[batchFocusKey] ?? []) : []
    const batchFocusVersions = batchFocusInfo?.imageVersions ?? []
    const batchFocusLibraryRefs = batchFocusRefs.filter((r) => r.source === 'library')
    const batchFocusReferences = batchFocusInfo?.references ?? []
    const batchAutoReferences = batchFocusReferences.filter(
      (r): r is AssetReferenceView & { image: NonNullable<AssetReferenceView['image']> } => r.image !== null,
    )
    const batchAutoReferencesMissing = batchFocusReferences.filter((r) => r.image === null)

  return (
    <div className="asset-page">
      <PageTitleBar
        title="资产工作台"
        subtitle="管理角色、场景和道具视觉资产"
      />

      <div className="asset-tabbar" role="tablist" aria-label="资产类型">
        {TYPE_TABS.map((t) => (
          <button
            key={t.type}
            role="tab"
            aria-selected={tab === t.type}
            className={`asset-tab${tab === t.type ? ' on' : ''}`}
            onClick={() => pickTab(t.type)}
          >
            {t.label}
            <span className="asset-tab-count">{typeCounts[t.type]}</span>
          </button>
        ))}
        <div className="asset-tabbar-actions">
            <>
              {onBack && (
                <button
                  className="asset-btn-104"
                  onClick={onBack}
                  title="返回分镜工作台：镜头选择与展开状态保留"
                >
                  ← 返回分镜
                </button>
              )}
              {batchMode ? (
                <button
                  className="asset-btn-104"
                  onClick={exitBatchMode}
                  disabled={working}
                  title="退出多选模式（已勾选的资产会被清空）"
                >
                  退出多选
                </button>
              ) : (
                <button
                  className="asset-btn-104"
                  onClick={enterBatchMode}
                  disabled={!hasRoot || working}
                  title="勾选多个资产，一次提交批量出图（每张一个任务）"
                >
                  多选
                </button>
              )}
              <button
                className="asset-btn-104"
                onClick={() => void openBatchGenerate()}
                disabled={!hasRoot || working || batchPicked.length === 0}
                title={batchPicked.length === 0
                  ? '先在多选模式下勾选资产'
                  : `对已勾选的 ${batchPicked.length} 个资产批量生成（每个资产 × 张数 = 若干条任务）`}
              >
                批量生成{batchPicked.length > 0 ? `（${batchPicked.length}）` : ''}
              </button>
                <button
                  className="asset-btn-104"
                onClick={() => openCreateAsset()}
                disabled={!hasRoot}
              >
                新建资产
              </button>
              <Tooltip content="刷新资产列表">
                <button
                  className="asset-btn-36"
                  onClick={() => void refresh()}
                  disabled={!hasRoot || working}
                  aria-label="刷新"
                >
                  <Icon name="refresh" size={16} />
                </button>
              </Tooltip>
            </>
        </div>
      </div>

      {error && <p className="asset-error" role="alert">{error}</p>}
      {notice && <p className="asset-notice">{notice}</p>}

      <div
        className="asset-wb"
        style={{ gridTemplateColumns: `${leftWidth}px 6px minmax(0, 1fr)` }}
      >
        {/* ---------------- 左栏：搜索 / 筛选 / 资产列表 ---------------- */}
        <section className="asset-panel asset-left" aria-label="资产列表">
          <input
            className="asset-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索资产名称 / 编号 / 描述"
            aria-label="搜索资产"
          />

          <div className="asset-filterbar" role="group" aria-label="资产筛选">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                className={`asset-filter${filter === f.key ? ' on' : ''}`}
                onClick={() => setFilter(filter === f.key ? 'all' : f.key)}
                aria-pressed={filter === f.key}
              >
                {f.label}
              </button>
            ))}
            <Button
              size="sm"
              variant="secondary"
              className="asset-filter-save"
              disabled={!hasRoot || busy !== null || categoryAssets.length === 0}
              loading={busy === 'saveCategoryAll'}
              title={`统一保存当前分类（${tab === 'all' ? '全部资产' : TYPE_LABEL[tab]}）下所有资产的待保存图片`}
              onClick={() => void saveCategoryPendingResults()}
            >
              全部保存
            </Button>
          </div>

          {!hasRoot && <p className="asset-empty">先选一个项目</p>}

          {hasRoot && listState === 'loading' && (
            <p className="asset-empty">正在加载资产…</p>
          )}

          {hasRoot && listState === 'error' && (
            <ErrorBlock
              title="资产数据暂时无法读取"
              description={listError ?? '请重试，不能把加载失败当成「项目没有资产」。'}
              action={<Button variant="ghost" onClick={() => void loadAssets()}>重试</Button>}
            />
          )}

          {hasRoot && listState === 'ready' && assets.length === 0 && (
            <EmptyState
              title="当前项目还没有视觉资产。"
              description="可以从资料管理导入角色、场景和道具资料，也可以直接创建资产。"
              action={(
                <div className="row-actions">
                  {onOpenDocs && (
                    <Button variant="ghost" onClick={() => onOpenDocs()}>前往资料管理</Button>
                  )}
                  <Button variant="primary" onClick={() => openCreateAsset()}>
                    新建资产
                  </Button>
                </div>
              )}
            />
          )}

          {hasRoot && listState === 'ready' && assets.length > 0 && visible.length === 0 && (
            <EmptyState title="没有匹配的资产" description="换个关键词或筛选条件试试。" />
          )}

          <div className="asset-list" role="list">
            {batchMode && (
              <div className="asset-batchbar" role="group" aria-label="批量选择操作">
                <span>已选 {batchPicked.length} 个</span>
                <button
                  className="ghost asset-mini"
                  onClick={() => setBatchPicked(visible.filter((a) => a.assetType !== 'shot').map(batchAssetKey))}
                  disabled={visible.length === 0}
                >
                  全选当前列表
                </button>
                <button
                  className="ghost asset-mini"
                  onClick={() => setBatchPicked([])}
                  disabled={batchPicked.length === 0}
                >
                  清空
                </button>
              </div>
            )}
            {visible.map((a) => {
              const isSel = selected?.assetType === a.assetType && selected?.assetBizId === a.assetBizId
              const isPicked = batchPicked.includes(batchAssetKey(a))
              const cover = a.defaultVersion ? thumbs[a.defaultVersion.relPath] : undefined
              const coverFailed = a.defaultVersion ? thumbFailed[a.defaultVersion.relPath] : false
              return (
                <div className="asset-item-row" key={`${a.assetType}:${a.assetBizId}`}>
                  {batchMode && (
                    <input
                      type="checkbox"
                      className="asset-item-pick"
                      checked={isPicked}
                      onChange={() => toggleBatchPick(a)}
                      aria-label={`选择 ${a.name}`}
                    />
                  )}
                  <button
                    role="listitem"
                    className={`asset-item${isSel ? ' on' : ''}${isPicked ? ' picked' : ''}`}
                    onClick={() => {
                      if (batchMode) toggleBatchPick(a)
                      else pickAsset(a)
                    }}
                  title={`${a.name} · ${zhId(a.assetBizId)}`}
                  >
                    <span className="asset-item-thumb">
                      {cover
                        ? <img src={cover} alt={a.name} />
                        : coverFailed
                          ? <span className="asset-thumb-fail">无法读取</span>
                          : <span className="asset-thumb-ph">无默认图</span>}
                    </span>
                    <span className="asset-item-main">
                      <span className="asset-item-name">
                        {a.name}
                        {tab === 'all' && <em className="asset-item-type">{TYPE_LABEL[a.assetType]}</em>}
                      </span>
                  <span className="asset-item-id">{zhId(a.assetBizId)}</span>
                        <span className="asset-item-status">
                          <span className="asset-item-status-text">
                            {summaryOf(a)}
                            {a.defaultVersion && <em className="asset-item-default">默认图片已设置</em>}
                          </span>
                          {a.generationFailed && <span className="asset-item-fail">生成失败</span>}
                        </span>
                    </span>
                  </button>
                  {!batchMode && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="asset-item-detail"
                      onClick={() => {
                        pickAsset(a)
                        setRightOpen(true)
                      }}
                    >
                      详情
                    </Button>
                  )}
                </div>
              )
            })}
          </div>
        </section>

        <PanelSplitter
          label="拖动调整左栏宽度"
          side="left"
          width={leftWidth}
          spec={LEFT_SPEC}
          onChange={setLeftWidth}
        />

        {batchOpen ? (
          <section className="asset-panel asset-batch-workspace" aria-label="批量生成工作区">
            <header className="asset-batch-head">
              <div>
                <h2>批量生成资产图片</h2>
                <p className="muted">
                  每个资产使用与单资产页相同的提示词、视图和参考图配置。
                  {' · '}已选 {batchPickedAssets.length} 个资产 · 共 {batchTotalCount} 个任务
                </p>
              </div>
              <div className="row-actions">
                <Button
                  variant="ghost"
                  disabled={batchBusy}
                  onClick={requestCloseBatch}
                >
                  取消
                </Button>
                <Button
                  variant="primary"
                  loading={batchBusy}
                  onClick={() => void submitBatchGenerate()}
                  disabled={batchBusy || batchState !== 'ready' || batchPickedAssets.length === 0}
                >
                  {batchBusy ? '提交中…' : `生成 ${batchTotalCount} 个任务`}
                </Button>
                <Button
                  variant="ghost"
                  disabled={batchBusy}
                  onClick={requestCloseBatch}
                >
                  返回图片工作区
                </Button>
              </div>
            </header>

            {batchState === 'loading' && <p className="muted">正在读取资产与模型清单…</p>}
            {batchState === 'error' && <p className="asset-error" role="alert">{batchError}</p>}
            {batchState === 'ready' && batchError && <p className="asset-error" role="alert">{batchError}</p>}

            {batchState === 'ready' && (
              <>
                  <div className="asset-batch-form">
                      {batchViewKinds.map((kind) => (
                        <label
                          key={kind}
                          className="asset-batch-field"
                          title={`统一指定本批${TYPE_LABEL[kind]}资产的目标视图`}
                        >
                          <span>{TYPE_LABEL[kind]}视图</span>
                          <select
                            value={batchKindViews[kind]}
                            onChange={(e) => {
                              const next = e.target.value
                              setBatchKindViews((prev) => ({ ...prev, [kind]: next }))
                              if (next) {
                                // 该类统一视图生效时清掉同类的逐资产覆盖，避免旧覆盖压住新选择。
                                setBatchViews((prev) => {
                                  const copy = { ...prev }
                                  for (const a of batchPickedAssets) {
                                    if (assetKindOf(a.assetType) === kind) delete copy[batchAssetKey(a)]
                                  }
                                  return copy
                                })
                              }
                            }}
                          >
                            <option value="">默认（按资产类型）</option>
                            {viewsFor(kind).map((v) => (
                              <option key={v.kind} value={v.kind}>{v.label}</option>
                            ))}
                          </select>
                        </label>
                      ))}
                    <label className="asset-batch-field">
                    <span>默认每资产张数</span>
                    <select value={batchCount} onChange={(e) => setBatchCount(Number(e.target.value))}>
                      {[1, 2, 4].map((c) => <option key={c} value={c}>{c} 张</option>)}
                    </select>
                  </label>
                  <label className="asset-batch-field">
                    <span>图片模型</span>
                    <select value={batchModelKey} onChange={(e) => {
                      setBatchModelKey(e.target.value)
                      setBatchAspect('')
                      setBatchSize('')
                    }}>
                      <option value="">
                        {batchModels.length > 0
                          ? `默认图片模型（${batchModels[0]!.providerName} · ${batchModels[0]!.modelId}）`
                          : '默认图片模型（未配置）'}
                      </option>
                      {batchModels.map((m) => (
                        <option key={`${m.providerId}::${m.modelId}`} value={`${m.providerId}::${m.modelId}`}>
                          {m.providerName} · {m.modelId}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="asset-batch-field">
                    <span>画面比例</span>
                    <select value={batchAspect} onChange={(e) => setBatchAspect(e.target.value)}>
                      <option value="">自动（按提示词比例，缺省按模型）</option>
                      {(batchSelectedModel?.aspectRatios ?? []).map((r) => (
                        <option key={r} value={r}>{r}</option>
                      ))}
                    </select>
                  </label>
                  <label className="asset-batch-field">
                    <span>尺寸</span>
                    <select value={batchSize} onChange={(e) => setBatchSize(e.target.value)}>
                      <option value="">自动（按比例映射，缺省按模型）</option>
                      {(batchSelectedModel?.sizes ?? []).map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </label>
                  <label className="asset-batch-field">
                    <span>默认提示词来源</span>
                    <select
                      value={batchSource}
                      onChange={(e) => setBatchSource(e.target.value as PromptSource)}
                    >
                      <option value="anchorPrompt">资产锚点提示词（没有则用资产资料）</option>
                      <option value="assetProfile">资产资料（名称 / 描述 / 画面提示词）</option>
                    </select>
                  </label>
                </div>

                <div className="asset-batch-workspace-body">
                  <aside className="asset-batch-queue" aria-label="已选资产队列">
                    <div className="asset-batch-queue-head">
                      <span>已选资产 {batchPickedAssets.length}</span>
                      {batchFocusAsset && (
                        <span className="asset-batch-queue-status">
                          已有：已采用 {batchFocusInfo?.imageVersions.filter((v) => String(v.reviewStatus) === 'adopted').length ?? 0}
                          {' · '}候选 {batchFocusInfo?.imageVersions.filter((v) => String(v.reviewStatus) === 'candidate').length ?? 0}
                          {batchFocusInfo?.viewCounts?.[batchFocusView]
                            ? ` · 当前视图 ${batchFocusInfo.viewCounts[batchFocusView]} 张`
                            : ''}
                        </span>
                      )}
                    </div>
                    {batchPickedAssets.length === 0 && (
                      <p className="asset-empty">在左侧勾选资产后，这里会显示批量队列。</p>
                    )}
                    {batchPickedAssets.map((a) => {
                      const key = batchAssetKey(a)
                      const info = batchDetails[key]
                      const cover = a.defaultVersion ? thumbs[a.defaultVersion.relPath] : undefined
                      const failed = a.defaultVersion ? !!thumbFailed[a.defaultVersion.relPath] : false
                      const count = batchCounts[key] ?? batchCount
                      const custom = key in batchPromptEdits
                      const refs = batchRefs[key] ?? []
                      return (
                        <button
                          type="button"
                          key={key}
                          className={`asset-batch-queue-item${batchFocusKey === key ? ' on' : ''}`}
                          onClick={() => setBatchFocusKey(key)}
                        >
                          <span className="asset-item-thumb">
                            {cover
                              ? <img src={cover} alt={a.name} />
                              : failed
                                ? <span className="asset-thumb-fail">无法读取</span>
                                : <span className="asset-thumb-ph">无默认图</span>}
                          </span>
                          <span className="asset-batch-queue-main">
                            <span className="asset-batch-name">
                              <em className="asset-item-type">{TYPE_LABEL[a.assetType]}</em>
                              {info?.name ?? a.name}
                            </span>
                            <span className="muted">
                                {batchViewForAsset(a)
                                  ? viewKindLabel(batchViewForAsset(a), assetKindOf(a.assetType))
                                  : '默认视图'}
                              {' · '}{count} 张
                            </span>
                            <span className="muted">
                              {custom ? '提示词已编辑' : '自动提示词'}
                              {refs.length > 0 ? ` · 参考 ${refs.length}` : ''}
                            </span>
                          </span>
                        </button>
                      )
                    })}
                  </aside>

                  <div className="asset-batch-editor" aria-label="当前资产生成配置">
                    {!batchFocusAsset ? (
                      <p className="asset-empty">先从左侧资产队列选择一个资产。</p>
                    ) : (
                      <>
                        <header className="asset-batch-editor-head">
                          <div className="asset-batch-editor-title">
                            <strong>{batchFocusInfo?.name ?? batchFocusAsset.name}</strong>
                            <span className="asset-meta">
                        {TYPE_LABEL[batchFocusAsset.assetType]} · {zhId(batchFocusAsset.assetBizId)}
                            </span>
                          </div>
                          <div className="asset-batch-editor-controls">
                            <label className="asset-batch-field">
                              <span>目标视图</span>
                              <select
                                      value={batchViews[batchFocusKey] ?? batchKindViews[batchFocusKind]}
                                onChange={(e) => setBatchViews((prev) => ({
                                  ...prev,
                                  [batchFocusKey]: e.target.value,
                                }))}
                              >
                                <option value="">默认（{viewKindLabel('', batchFocusKind)}）</option>
                                {viewsFor(batchFocusKind).map((v) => (
                                  <option key={v.kind} value={v.kind}>
                                    {v.label}
                                    {(batchFocusInfo?.viewCounts?.[v.kind] ?? 0) > 0
                                      ? `（已有 ${batchFocusInfo?.viewCounts?.[v.kind] ?? 0} 张）`
                                      : ''}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="asset-batch-field">
                              <span>本资产张数</span>
                              <select
                                value={batchCounts[batchFocusKey] ?? batchCount}
                                onChange={(e) => {
                                  const next = Number(e.target.value)
                                  setBatchCounts((prev) => {
                                    const copy = { ...prev }
                                    if (next === batchCount) delete copy[batchFocusKey]
                                    else copy[batchFocusKey] = next
                                    return copy
                                  })
                                }}
                              >
                                {[1, 2, 4].map((c) => <option key={c} value={c}>{c} 张</option>)}
                              </select>
                            </label>
                          </div>
                          <div className="row-actions">
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={batchBusy}
                              onClick={openBatchImport}
                            >
                              导入图片
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                pickAsset(batchFocusAsset)
                                setRightOpen(true)
                              }}
                            >
                              查看详情
                            </Button>
                          </div>
                        </header>

                        <div className="asset-batch-lower">
                          <div className="asset-batch-prompt-col">
                          <div className="asset-batch-prompt-section">
                            <div className="asset-batch-prompt-head">
                              <span>提示词（默认展开，直接修改）</span>
                            </div>
                            <label className="asset-batch-field">
                            <span>提示词（含当前视图模板，可直接修改）</span>
                              <textarea
                                  ref={batchPromptTextareaRef}
                                  rows={2}
                                  value={batchFocusPrompt}
                                onChange={(e) => setBatchPromptEdits((prev) => ({
                                  ...prev,
                                  [batchFocusKey]: e.target.value,
                                }))}
                                placeholder="填写该资产的提示词……"
                              />
                            </label>
                            <div className="asset-batch-preview">
                              <span>最终提示词预览</span>
                              <pre>{batchFocusFinalPrompt || '（空）'}</pre>
                            </div>
                          </div>
                          <div className="asset-batch-advanced">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setBatchAdvancedOpen((v) => !v)}
                            >
                              高级参数 {batchAdvancedOpen ? '收起' : '展开'}
                            </Button>
                            {batchAdvancedOpen && !batchHasAdvancedFields && (
                              <p className="muted asset-batch-advanced-empty">
                                当前模型没有登记可选高级参数，生成会按模型默认设置执行。
                              </p>
                            )}
                            {batchAdvancedOpen && (
                              <div className="asset-batch-advanced-grid">
                                {(batchSelectedModel?.resolutions ?? []).length > 0 && (
                                  <label className="asset-batch-field">
                                    <span>分辨率</span>
                                    <select
                                      value={batchResolution}
                                      onChange={(e) => setBatchResolution(e.target.value)}
                                    >
                                      <option value="">默认（模型）</option>
                                      {(batchSelectedModel?.resolutions ?? []).map((r) => (
                                        <option key={r} value={r}>{r}</option>
                                      ))}
                                    </select>
                                  </label>
                                )}
                                {batchSelectedModel?.supportsNegativePrompt && (
                                  <label className="asset-batch-field asset-batch-advanced-wide">
                                    <span>负向提示词</span>
                                    <textarea
                                      rows={2}
                                      value={batchNegativePrompt}
                                      onChange={(e) => setBatchNegativePrompt(e.target.value)}
                                      placeholder="不希望出现在画面里的内容"
                                    />
                                  </label>
                                )}
                                {(batchSelectedModel?.qualityLevels ?? []).length > 0 && (
                                  <label className="asset-batch-field">
                                    <span>质量</span>
                                    <select value={batchQuality} onChange={(e) => setBatchQuality(e.target.value)}>
                                      <option value="">默认（模型）</option>
                                      {(batchSelectedModel?.qualityLevels ?? []).map((q) => (
                                        <option key={q} value={q}>{q}</option>
                                      ))}
                                    </select>
                                  </label>
                                )}
                                {batchSelectedModel?.supportsSeed && (
                                  <label className="asset-batch-field">
                                    <span>种子</span>
                                    <input
                                      type="number"
                                      min={0}
                                      value={batchSeedText}
                                      onChange={(e) => setBatchSeedText(e.target.value)}
                                      placeholder="留空 = 随机"
                                    />
                                  </label>
                                )}
                                {batchSelectedModel?.supportsStyleStrength && (
                                  <label className="asset-batch-field">
                                    <span>风格强度</span>
                                    <input
                                      type="number"
                                      step="0.05"
                                      value={batchStyleStrengthText}
                                      onChange={(e) => setBatchStyleStrengthText(e.target.value)}
                                      placeholder="0–1"
                                    />
                                  </label>
                                )}
                                {batchSelectedModel?.supportsReferenceWeight && (
                                  <label className="asset-batch-field">
                                    <span>参考图权重</span>
                                    <input
                                      type="number"
                                      step="0.05"
                                      value={batchReferenceWeightText}
                                      onChange={(e) => setBatchReferenceWeightText(e.target.value)}
                                      placeholder="0–1"
                                    />
                                  </label>
                                )}
                                {(batchSelectedModel?.outputFormats ?? []).length > 0 && (
                                  <label className="asset-batch-field">
                                    <span>输出格式</span>
                                    <select
                                      value={batchOutputFormat}
                                      onChange={(e) => setBatchOutputFormat(e.target.value)}
                                    >
                                      <option value="">默认（模型）</option>
                                      {(batchSelectedModel?.outputFormats ?? []).map((f) => (
                                        <option key={f} value={f}>{f}</option>
                                      ))}
                                    </select>
                                  </label>
                                )}
                              </div>
                            )}
                          </div>

                              {batchFocusKind === 'prop' && batchFocusReferences.length > 0 && (
                                <div className="asset-batch-auto-refs" aria-label="自动引用（道具 → 角色）">
                                  <div className="asset-batch-auto-refs-head">
                                    自动引用（道具 → 角色）{batchAutoReferences.length > 0 ? ` · ${batchAutoReferences.length} 张` : ''}
                                  </div>
                                  {batchAutoReferences.map((r) => (
                                    <div className="asset-batch-auto-ref" key={r.relationBizId}>
                                      <span className="asset-batch-auto-thumb">
                                        {r.image.relPath && thumbs[r.image.relPath]
                                          ? <img src={thumbs[r.image.relPath]} alt={r.target.name} />
                                          : <span className="asset-thumb-ph">…</span>}
                                      </span>
                                      <span className="asset-batch-auto-main">
                                        <b>{r.target.name}</b>
                                        <span className="muted">{referenceUsageLabel(r.relationType)}</span>
                                        <span className="muted">
                                          {zhId(r.image.versionBizId)} · {viewKindLabel(r.image.viewKind, 'character')}
                                        </span>
                                      </span>
                                    </div>
                                  ))}
                                  {batchAutoReferencesMissing.map((r) => (
                                    <p className="asset-batch-auto-missing" key={r.relationBizId}>
                                        自动缺少「{r.target.name}」的可用已采用图，提交会失败。
                                    </p>
                                  ))}
                                </div>
                              )}

                          </div>

                          <div className="asset-batch-side-col">
                          <div className="asset-batch-refs">
                            <div className="asset-batch-refs-head">
                              <span>参考图（最多 {batchSelectedModel?.maxReferenceImages ?? 4} 张）</span>
                              <div className="row-actions">
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={!batchFocusAsset}
                                  onClick={() => openBatchLibrary()}
                                >
                                  素材库
                                </Button>
                                {batchRefs[batchFocusKey] && batchRefs[batchFocusKey]!.length > 0 && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => setBatchRefs((prev) => ({ ...prev, [batchFocusKey]: [] }))}
                                  >
                                    清空参考
                                  </Button>
                                )}
                              </div>
                              </div>
                                {batchFocusVersions.length === 0 && batchFocusLibraryRefs.length === 0 ? (
                                  batchFocusReferences.length === 0
                                    ? <p className="muted">这个资产还没有可用图片；可先到资产页导入图片。</p>
                                    : null
                              ) : (
                              <div className="asset-batch-ref-list">
                                {batchFocusVersions.map((v) => {
                                  const checked = batchFocusRefs.some((r) => r.versionBizId === v.bizId)
                                  const maxRefs = batchSelectedModel?.maxReferenceImages ?? 4
                                  return (
                                    <div className="asset-batch-ref" key={v.bizId}>
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        disabled={!checked && batchFocusRefs.length >= maxRefs}
                                        onChange={() => setBatchRefs((prev) => {
                                          const current = prev[batchFocusKey] ?? []
                                          return {
                                            ...prev,
                                            [batchFocusKey]: checked
                                              ? current.filter((r) => r.versionBizId !== v.bizId)
                                              : [
                                                ...current,
                                                {
                                                  key: `v:${v.bizId}`,
                                                  versionBizId: v.bizId,
                                                  fileName: v.fileName,
                                                  relPath: v.relPath,
                                                  source: 'version',
                                                  viewKind: v.viewKind,
                                                  reviewStatus: String(v.reviewStatus),
                                                },
                                              ],
                                          }
                                        })}
                                      />
                                      <BatchReferenceThumb relPath={v.relPath} fileName={v.fileName} />
                                      <span className="asset-batch-ref-meta">
                                        <span>{v.fileName}</span>
                                        <span className="muted">
                                          {viewKindLabel(v.viewKind, batchFocusKind)} · {String(v.reviewStatus)}
                                        </span>
                                      </span>
                                    </div>
                                  )
                                })}
                                {batchFocusLibraryRefs.map((r) => (
                                  <div className="asset-batch-ref" key={r.key}>
                                    <input
                                      type="checkbox"
                                      checked
                                      onChange={() => setBatchRefs((prev) => ({
                                        ...prev,
                                        [batchFocusKey]: (prev[batchFocusKey] ?? []).filter((x) => x.key !== r.key),
                                      }))}
                                    />
                                    <BatchReferenceThumb relPath={r.relPath} fileName={r.fileName} />
                                    <span className="asset-batch-ref-meta">
                                      <span>{r.fileName}</span>
                                      <span className="muted">素材库</span>
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>

                          </div>
                        </div>
                      </>
                    )}
                  </div>
                </div>

              </>
            )}
          </section>
        ) : (
          <>
        {/* ---------------- 中栏：图片工作区 ---------------- */}
        <section
          className={`asset-panel asset-middle${dropActive ? ' drop-over' : ''}`}
          aria-label="图片工作区"
          onDragOver={(e) => {
            e.preventDefault()
            if (selected) setDropActive(true)
          }}
          onDragLeave={() => setDropActive(false)}
          onDrop={(e) => {
            e.preventDefault()
            onDropFiles(e.dataTransfer.files)
          }}
        >
          {dropActive && (
            <div className="asset-drop-hint" role="status">
              松开即可导入图片到当前资产（可多张一起拖入）
            </div>
          )}
          {!selected && (
            <div className="asset-empty asset-empty-center">
              {listState === 'error' ? (
                <>
                  <strong>资产数据暂时无法读取。</strong>
                  {listError && <span className="muted">{listError}</span>}
                  <button className="ghost" onClick={() => void loadAssets()}>重试</button>
                </>
              ) : (
                <>
                  <strong>
                    {listState === 'loading'
                      ? '正在加载资产…'
                      : assets.length === 0
                        ? '当前项目还没有视觉资产。'
                        : '从左侧选择一个资产'}
                  </strong>
                  <span className="muted">中栏用来管理该资产的候选、已采用与当前默认图片。</span>
                </>
              )}
            </div>
          )}

          {selected && (detailState === 'loading' || detailState === 'idle') && (
            <div className="asset-empty asset-empty-center">正在加载资产图片…</div>
          )}

          {selected && detailState === 'error' && (
            <div className="asset-empty asset-empty-center">
              <strong>资产数据暂时无法读取。</strong>
              {detailError && <span className="muted">{detailError}</span>}
              <button className="ghost" onClick={() => void loadDetail(selected)}>重试</button>
            </div>
          )}

          {selected && activeDetail && (
            <>
              <header className="asset-middle-head">
                <div className="asset-middle-title">
                  <div className="asset-middle-title-row">
                    <h2 title={activeDetail.name}>{activeDetail.name}</h2>
                    <div className="asset-title-actions">
                      <button
                        className="primary"
                        onClick={openGen}
                        disabled={working}
                        title="带着资产上下文进入图片生成；目标视图跟随当前视图"
                      >
                        生成图片
                      </button>
                      <button
                        className="ghost"
                        onClick={() => {
                          if (!selected) return
                          importBaseRef.current = JSON.stringify({ viewKind: importViewKind, tool: importTool })
                          setImportOpen(true)
                          setError(null)
                          setNotice(null)
                        }}
                        disabled={working}
                        title="导入图片到当前资产（进入候选）"
                      >
                        导入图片
                      </button>
                      {compareMode && (
                        <button
                          className="primary"
                          disabled={!canStartCompare(comparePick)}
                          onClick={() => startCompare(comparePick)}
                          title={canStartCompare(comparePick)
                            ? '并排查看这两张图片'
                            : `还需要选择 ${COMPARE_LIMIT - comparePick.length} 张`}
                        >
                          开始对比{canStartCompare(comparePick) ? `（${COMPARE_LIMIT}）` : ''}
                        </button>
                      )}
                      <button
                        className="ghost"
                        onClick={() => { if (compareMode) exitCompareMode(); else enterCompareMode() }}
                        disabled={working || (!compareMode && previewItems.length < COMPARE_LIMIT)}
                        title={compareMode
                          ? '退出图片对比选择'
                          : previewItems.length < COMPARE_LIMIT
                            ? `至少需要 ${COMPARE_LIMIT} 张可预览图片才能对比`
                            : '选择两张图片并排对比（已保存版本与待保存结果都能选）'}
                      >
                          {compareMode ? '退出对比' : '对比图片'}
                        </button>
                      </div>
                  </div>
                  <span className="asset-meta">
                    <span>{TYPE_LABEL[activeDetail.assetType]}</span>
                    <span>图片 {imageVersions.length} 张</span>
                    <span>视图：{activeViewLabel}</span>
                    <span>
                      {defaultImage
              ? `${viewFilter === 'all' ? '当前默认' : '本视图默认'} ${versionLabel(defaultImage.versionNo)}（${zhId(defaultImage.bizId)}）`
                        : viewFilter === 'all' ? '未设置当前默认图片' : '本视图未设默认图片'}
                    </span>
                  </span>
                </div>
                {!compareMode && selectedCandidates.length > 0 && (
                  <div className="row-actions">
                    <button
                      className="primary"
                      onClick={() => setDialog({ kind: 'batch', ids: selectedCandidates })}
                      disabled={working}
                    >
                      批量采用（{selectedCandidates.length}）
                    </button>
                  </div>
                )}
              </header>

              {/*
                R-026：生成结果（待保存）—— 放在中栏图片区上方（不是页面顶部 banner）。
                任务只把文件落盘，这里就地展示并「保存为候选」；空时不显示整块。
              */}
              {pendingResults.length > 0 && (
                <section className="asset-pending" aria-label="生成结果（待保存）">
                  <div className="asset-pending-head">
                    <strong>生成结果（待保存）</strong>
                    <span className="muted">
                      {pendingResults.length} 张已下载、还没保存成候选版本（保存后进入下方版本列表，不自动采用）
                    </span>
                    <button
                      className="primary asset-mini"
                      disabled={working}
                      onClick={() => void saveAllPendingResults()}
                      title="逐张保存为候选（幂等；不自动采用、不自动设默认）"
                    >
                      {busy === 'savePendingAll' ? '保存中…' : `全部保存（${pendingResults.length}）`}
                    </button>
                  </div>
                  <div className="asset-pending-list">
                    {pendingResults.map((p) => {
                      const relPath = p.localPath ?? ''
                      const fileName = relPath
                        ? (relPath.split(/[\\/]/).pop() || p.resultBizId)
                        : p.resultBizId
                      const previewKey = pendingPreviewKey(p.resultBizId)
                      const pickedForCompare = comparePick.includes(previewKey)
                      return (
                        <article
                          className={`asset-img-card${pickedForCompare ? ' is-compare-picked' : ''}`}
                          key={p.resultBizId}
                        >
                          <button
                            type="button"
                            className="asset-img-preview"
                            onClick={() => { if (compareMode) toggleCompare(previewKey); else openPreview(previewKey) }}
                            title={compareMode ? '选择这张图片进行对比' : '查看大图（未保存；保存后才能采用）'}
                          >
                            {relPath && thumbs[relPath]
                              ? <img src={thumbs[relPath]} alt={fileName} />
                              : relPath && thumbFailed[relPath]
                                ? <span className="asset-thumb-fail">图片文件无法读取</span>
                                : <span className="asset-thumb-ph">加载中…</span>}
                          </button>
                          {compareMode && (
                            <label
                              className="asset-img-check"
                              title={`加入对比（最多 ${COMPARE_LIMIT} 张）`}
                            >
                              <input
                                type="checkbox"
                                checked={pickedForCompare}
                                onChange={() => toggleCompare(previewKey)}
                                aria-label={`选择 ${fileName} 进行对比`}
                              />
                            </label>
                          )}
                          <div className="asset-img-body">
                            <div className="asset-img-row">
                <span className="asset-img-ver" title={p.jobBizId}>{zhId(p.jobBizId)}</span>
                              <span className="chip c-pending">未保存</span>
                              <span
                                className="chip"
                                title="保存后归入这个用途/视图（取自任务快照；后端保存时以同一份快照兜底）"
                              >
                                {viewKindTagLabel(p.viewKind, assetKindOf(activeDetail.assetType))}
                              </span>
                            </div>
                            <div className="asset-img-row">
                              <span className="asset-pending-name" title={p.localPath ?? p.resultBizId}>
                                {fileName}
                              </span>
                            </div>
                            <div className="asset-img-row">
                              <span className="muted">{fmtTime(p.createdAt)}</span>
                              <span className="muted">{FILE_STATUS_LABEL[p.fileStatus]}</span>
                            </div>
                          </div>
                          <div className="asset-img-row">
                            <button
                              className="primary asset-mini"
                              disabled={working}
                              title="建一个候选版本（不自动采用、不自动设为默认）"
                              onClick={() => void savePendingResult(p)}
                            >
                              {busy === `savePending:${p.resultBizId}` ? '保存中…' : '保存为候选'}
                            </button>
                          </div>
                        </article>
                      )
                    })}
                  </div>
                </section>
              )}

              {/* 问题 7：对比选择条 —— 至少 2 张、最多 2 张；不进入删除 / 采用菜单 */}
              {compareMode && (
                  <section className="asset-compare-bar" aria-label="图片对比选择">
                    <strong>图片对比</strong>
                    <span className="muted">已选 {comparePick.length} / {COMPARE_LIMIT} 张</span>
                    <span className="muted">
                      点击图片或勾选框选择；至少 {COMPARE_LIMIT} 张、最多 {COMPARE_LIMIT} 张
                    </span>
                  </section>
              )}

              {/* R-032：中栏按用途/视图分组 —— 视图切换 + 每个视图的候选 / 采用 / 默认 */}
              <div className="asset-view-bar">
                <div className="asset-view-tabs" role="tablist" aria-label="图片用途/视图">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewFilter === 'all'}
                    className={`asset-view-tab${viewFilter === 'all' ? ' on' : ''}`}
                    onClick={() => {
                      setViewFilter('all')
                      setImportViewKind(defaultViewKind(assetKindOf(activeDetail.assetType)))
                    }}
                  >
                    全部
                    <span className="asset-view-count">{imageVersions.length}</span>
                  </button>
                  {/*
                    C（R-032）：标签来自**完整注册表**，不只看已有版本 ——
                    已有版本的在旁显示张数，没有的显示「暂无」；选空视图不会自动跳回「全部」。
                  */}
                  {registeredViews.map((view) => {
                    const kind = view.kind
                    const rows = imageVersions.filter((v) => v.viewKind === kind)
                    const candidates = rows.filter((v) => v.reviewStatus === 'candidate').length
                    const adopted = rows.filter((v) => v.reviewStatus === 'adopted').length
                    const hasDefault = rows.some((v) => v.isDefault)
                    return (
                      <button
                        key={kind}
                        type="button"
                        role="tab"
                        aria-selected={viewFilter === kind}
                        className={`asset-view-tab${viewFilter === kind ? ' on' : ''}`}
                        title={`视图 = ${kind} · 候选 ${candidates} · 采用 ${adopted}${hasDefault ? ' · 已设默认' : ''}`}
                        onClick={() => {
                          setViewFilter(kind)
                          setImportViewKind(kind)
                        }}
                      >
                        {view.label}
                        <span className="asset-view-count">
                          {rows.length > 0 ? `${rows.length} 张` : '暂无'}
                          {hasDefault ? ' · 默认' : ''}
                        </span>
                      </button>
                    )
                  })}
                  {extraViewKinds.map((kind) => {
                    const rows = imageVersions.filter((v) => v.viewKind === kind)
                    return (
                      <button
                        key={kind}
                        type="button"
                        role="tab"
                        aria-selected={viewFilter === kind}
                        className={`asset-view-tab${viewFilter === kind ? ' on' : ''}`}
                        title={`视图 = ${kind}（不在当前资产类型的注册表里，原样显示）`}
                        onClick={() => {
                          setViewFilter(kind)
                          setImportViewKind(kind)
                        }}
                      >
                        {viewKindTagLabel(kind, assetKindOf(activeDetail.assetType))}
                        <em className="asset-view-empty">未登记</em>
                        <span className="asset-view-count">{rows.length} 张</span>
                      </button>
                    )
                  })}
                  {unlabeledCount > 0 && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={viewFilter === UNLABELED_VIEW}
                      className={`asset-view-tab${viewFilter === UNLABELED_VIEW ? ' on' : ''}`}
                  title="旧数据没有指定用途：只显示视图为空的图片（迁移 57 能还原的会自动还原）"
                      onClick={() => {
                        setViewFilter(UNLABELED_VIEW)
                        setImportViewKind(defaultViewKind(assetKindOf(activeDetail.assetType)))
                      }}
                    >
                      未标注
                      <em className="asset-view-empty">旧数据</em>
                      <span className="asset-view-count">{unlabeledCount} 张</span>
                    </button>
                  )}
                </div>
                </div>

              {imageVersions.length === 0 && (
                <div className="asset-empty asset-empty-center">
                  <strong>该资产还没有图片。</strong>
                  <div className="row-actions">
                    <button className="primary" onClick={openGen}>生成图片</button>
                    <button className="ghost" onClick={() => void onImport()} disabled={working}>导入图片</button>
                  </div>
                </div>
              )}

              {imageVersions.length > 0 && (
                <>
                  {shownVersions.length === 0 && (
                    <p className="asset-inline-note">这个视图还没有图片。</p>
                  )}
                  {candidateCount === 0 && shownVersions.length > 0 && (
                    <p className="asset-inline-note">当前没有待审核图片。</p>
                  )}
                  <div
                    className="asset-img-grid"
                    ref={gridRef}
                    style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
                  >
                    {shownVersions.map((v) => {
                      const thumb = thumbs[v.relPath]
                      const failed = thumbFailed[v.relPath]
                      const status = imageStatusOf(v)
                      const isCandidate = v.reviewStatus === 'candidate'
                      const editInfo = editByVersion.get(v.bizId)
                      const previewKey = versionPreviewKey(v.bizId)
                      const pickedForCompare = comparePick.includes(previewKey)
                      return (
                        <article
                          className={`asset-img-card${v.isDefault ? ' is-default' : ''}${pickedForCompare ? ' is-compare-picked' : ''}`}
                          key={v.bizId}
                        >
                          <button
                            className="asset-img-preview"
                            onClick={() => { if (compareMode) toggleCompare(previewKey); else openPreview(previewKey) }}
                            title={compareMode ? '选择这张图片进行对比' : '查看大图'}
                          >
                            {thumb
                              ? <img src={thumb} alt={v.fileName} />
                              : failed
                                ? <span className="asset-thumb-fail">图片文件无法读取</span>
                                : <span className="asset-thumb-ph">加载中…</span>}
                          </button>
                          {isCandidate && !compareMode && (
                            <label
                              className="asset-img-check"
                              title={failed ? '文件无法读取：批量采用会自动跳过' : '选中后可批量采用'}
                            >
                              <input
                                type="checkbox"
                                checked={checked.includes(v.bizId)}
                                onChange={() => toggleCheck(v.bizId)}
                              />
                            </label>
                          )}
                          {compareMode && (
                            <label
                              className="asset-img-check"
                              title={`加入对比（最多 ${COMPARE_LIMIT} 张）`}
                            >
                              <input
                                type="checkbox"
                                checked={pickedForCompare}
                                onChange={() => toggleCompare(previewKey)}
                                aria-label={`选择 ${v.fileName} 进行对比`}
                              />
                            </label>
                          )}
                          <div className="asset-img-body">
                            <div className="asset-img-row">
                              <span className="asset-img-ver" title={v.bizId}>
                                {v.versionNo > 0 ? versionLabel(v.versionNo) : v.bizId}
                              </span>
                              <span className={statusChipClass(status)}>{status}</span>
                              {v.fileStatus !== 'ok' && (
                                <span
                                  className="chip c-missing"
                                  title={v.fileStatusReason ?? MEDIA_FILE_STATUS_LABEL[v.fileStatus]}
                                >
                                  {MEDIA_FILE_STATUS_LABEL[v.fileStatus]}
                                </span>
                              )}
                            </div>
                            {v.fileStatusReason && (
                              <div className="asset-img-row">
                                <span className="muted asset-file-reason" title={v.fileStatusReason}>
                                  {v.fileStatusReason}
                                </span>
                              </div>
                            )}
                              <div className="asset-img-row asset-img-view-row">
                                <span className="chip" title="用途/视图（R-032）">
                                  {viewKindTagLabel(v.viewKind, assetKindOf(activeDetail.assetType))}
                                </span>
                                {v.isDefault && <span className="chip c-ok">本视图默认</span>}
                                <div className="asset-img-actions">
                                  <button
                                    type="button"
                                    className="ghost asset-mini"
                                    disabled={busy !== null || !isCandidate || failed}
                                    title={failed
                                      ? '图片文件无法读取，不能采用；请恢复文件或重新导入'
                                      : isCandidate ? '' : '只有候选图片可以确认采用'}
                                    onClick={() => { setMenuFor(null); void runAdopt([v.bizId]) }}
                                  >
                                    确认采用
                                  </button>
                                  <button
                                    type="button"
                                    className="ghost asset-mini"
                                    disabled={busy !== null || v.isDefault || v.reviewStatus !== 'adopted'}
                                    title={v.isDefault
                                      ? '已经是当前默认图片'
                                      : v.reviewStatus === 'adopted' ? '' : '候选图片不能直接设为默认'}
                                    onClick={() => {
                                      setMenuFor(null)
                                      if (defaultImage) setDialog({ kind: 'default', version: v })
                                      else void doSetDefault(v)
                                    }}
                                  >
                                    设为当前默认
                                  </button>
                                  <button
                                    type="button"
                                    className="ghost asset-mini"
                                    disabled={busy !== null || !v.isDefault}
                                    title="只取消默认位，采用状态与文件不变"
                                    onClick={() => { setMenuFor(null); void doClearDefault(v) }}
                                  >
                                    {busy === `clear-default:${v.bizId}` ? '取消中…' : '取消默认'}
                                  </button>
                                  <button
                                    type="button"
                                    className="ghost asset-mini danger"
                                    disabled={busy !== null || v.isDefault}
                                    title={v.isDefault ? '删除前必须先指定其他默认图片' : ''}
                                    onClick={() => {
                                      setMenuFor(null)
                                      setDeleteRefusal(null)
                                      setDialog({ kind: 'delete', version: v })
                                    }}
                                  >
                                    删除图片
                                  </button>
                                </div>
                              </div>
                            <div className="asset-img-row">
                              <span className="muted">{ASSET_SOURCE_LABEL[v.source]}</span>
                              <span className="muted">{fmtTime(v.createdAt)}</span>
                            </div>
                            {editInfo && (
                              <button
                                type="button"
                                className="chip c-ok asset-edit-chip"
                                title="查看这次局部优化的基础版本、区域与要求"
                                onClick={() => setDialog({ kind: 'editInfo', row: editInfo })}
                              >
                                来自局部优化
                              </button>
                            )}
                          </div>
                          {failed && (
                            <button className="ghost asset-img-retry" onClick={() => retryThumb(v.relPath)}>
                              重新加载
                            </button>
                          )}
                          <Tooltip content="图片操作">
                            <button
                              className="asset-more"
                              aria-label="更多操作"
                              aria-haspopup="menu"
                              aria-expanded={menuFor === v.bizId}
                              onClick={() => setMenuFor((m) => (m === v.bizId ? null : v.bizId))}
                            >
                              <Icon name="more" size={16} />
                            </button>
                          </Tooltip>
                          {menuFor === v.bizId && (
                            <div className="asset-card-menu" role="menu">
                              <button role="menuitem" onClick={() => { setMenuFor(null); openPreview(previewKey) }}>
                                查看大图
                              </button>
                                <button role="menuitem" onClick={() => { setMenuFor(null); setDialog({ kind: 'info', version: v }) }}>
                                  查看版本信息
                                </button>
                              {v.fileStatus !== 'ok' && (
                                <button
                                  role="menuitem"
                                  disabled={busy !== null}
                                  title={v.fileStatusReason ?? '文件缺失或异常，可重新定位'}
                                  onClick={() => { setMenuFor(null); void relinkVersion(v) }}
                                >
                                  重新定位文件…
                                </button>
                              )}
                              {v.mediaType === 'image' && !failed && (
                                <button
                                  role="menuitem"
                                  onClick={() => { setMenuFor(null); setDialog({ kind: 'edit', version: v }) }}
                                >
                                  局部优化
                                </button>
                              )}
                              </div>
                          )}
                        </article>
                      )
                    })}
                  </div>
                  <p className="asset-inline-note">
                    勾选候选图片可批量采用；采用不代表设为默认，默认图片需单独指定。
                  </p>
                </>
              )}
            </>
          )}
        </section>
          </>
        )}

        {rightOpen ? (
          <>
            <div className="asset-detail-backdrop" onClick={() => setRightOpen(false)} />
            {/* ---------------- 右栏：资产详情 ---------------- */}
            <section
              className="asset-panel asset-right asset-detail-drawer"
              style={{ width: rightWidth }}
              aria-label="资产详情"
            >
              <header className="asset-right-head">
                <div className="asset-right-title">
                  <h2>{activeDetail?.name ?? '资产详情'}</h2>
                  {activeDetail && (
                    <span className="asset-meta">
                {TYPE_LABEL[activeDetail.assetType]} · {zhId(activeDetail.assetBizId)}
                    </span>
                  )}
                </div>
                <div className="row-actions">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={beginEdit}
                    disabled={!activeDetail || working}
                    title="编辑名称 / 描述 / 外貌 / 服装 / 画面提示词等资料字段"
                  >
                    编辑资料
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="danger"
                    disabled={!activeDetail || working}
                    title="逻辑删除这个资产；有引用时不会删除"
                    onClick={() => {
                      if (!activeDetail) return
                      setDeleteRefs(null)
                      setDialog({ kind: 'deleteAsset' })
                      setError(null)
                      setNotice(null)
                    }}
                  >
                    删除
                  </Button>
                  <Tooltip content="折叠资产详情">
                    <button
                      className="icon-plain"
                      aria-label="折叠详情面板"
                      onClick={() => setRightOpen(false)}
                    >
                      <Icon name="chevron-right" size={16} />
                    </button>
                  </Tooltip>
                </div>
              </header>

              {selected && activeDetail && (
                <div className="asset-detail-tabs" role="tablist" aria-label="资产详情分区">
                  {([
                    ['overview', '概览'],
                    ['profile', '资料'],
                    ['prompts', `提示词 ${activeDetail.prompts.length}`],
                    ['relations', `关系 ${related.length + references.length + referencedBy.length + variantCount}`],
                  ] as const).map(([key, label]) => (
                    <button
                      key={key}
                      role="tab"
                      aria-selected={detailTab === key}
                      className={`asset-detail-tab${detailTab === key ? ' on' : ''}`}
                      onClick={() => setDetailTab(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}

              {!selected && <p className="asset-empty">从左侧选一个资产</p>}
              {selected && (detailState === 'loading' || detailState === 'idle') && <p className="asset-empty">加载中…</p>}
              {selected && detailState === 'error' && (
                <div className="asset-empty asset-empty-block">
                  <strong>资产数据暂时无法读取。</strong>
                  {detailError && <span className="muted">{detailError}</span>}
                  <button className="ghost" onClick={() => void loadDetail(selected)}>重试</button>
                </div>
              )}

              {selected && activeDetail && (
                <>
                  {detailTab === 'overview' && (
                    <>
                  <dl className="asset-kv asset-detail-fields">
                    <dt>名称</dt>
                    <dd>{activeDetail.name}</dd>

                    <dt>编号</dt>
                  <dd className="mono">{zhId(activeDetail.assetBizId)}</dd>

                    <dt>类型</dt>
                    <dd>{TYPE_LABEL[activeDetail.assetType]}</dd>

                    <dt>文字描述</dt>
                    <dd>
                      {String(activeDetail.fields[DESCR_FIELD[selected.assetType]] ?? '') || '（未填写）'}
                    </dd>

                    <dt>来源资料</dt>
                    <dd>
                  <span>资料管理 · {TYPE_LABEL[activeDetail.assetType]} {zhId(activeDetail.assetBizId)}</span>
                      {onOpenDocs && (
                        <button
                          className="ghost asset-mini"
                          title="打开资料管理里对应的这条资料（定位到记录）"
                          onClick={() => onOpenDocs({
                            category: selected.assetType,
                            bizId: selected.assetBizId,
                          })}
                        >
                          打开来源资料
                        </button>
                      )}
                    </dd>

                    <dt>当前默认图</dt>
                    <dd>
                      {defaultImage ? (
                        <span className="asset-default-cell">
                          {thumbs[defaultImage.relPath]
                            ? <img src={thumbs[defaultImage.relPath]} alt={defaultImage.fileName} />
                            : <span className="asset-thumb-ph">无预览</span>}
                <span className="mono">{zhId(defaultImage.bizId)}</span>
                        </span>
                      ) : '未设置'}
                    </dd>

                    <dt>已采用数</dt>
                    <dd>{adoptedCount}</dd>

                    <dt>候选数</dt>
                    <dd>{imageVersions.filter((v) => v.reviewStatus === 'candidate').length}</dd>

                    <dt>创建时间</dt>
                    <dd>{fmtTime(activeDetail.createdAt)}</dd>

                    <dt>最近更新</dt>
                    <dd>{fmtTime(activeDetail.updatedAt)}</dd>
                  </dl>

                    </>
                  )}

                  {detailTab === 'profile' && (
                    <>
                  <h3 className="asset-subhead">资料字段</h3>
                  <dl className="asset-kv asset-profile">
                    {PROFILE_FIELDS[selected.assetType].map((f) => {
                      const rawText = profileValueText(activeDetail.fields[f.key])
                      const def = editFieldOf(selected.assetType, f.key)
                      const text = def?.optionLabels?.[rawText] ?? rawText
                      return (
                        <Fragment key={f.key}>
                          <dt>{f.label}</dt>
                          <dd className={text ? '' : 'asset-profile-empty'}>{text || '（未填写）'}</dd>
                        </Fragment>
                      )
                    })}
                  </dl>
                    </>
                  )}

                  {detailTab === 'prompts' && (
                    <>
                  <h3 className="asset-subhead">提示词（{activeDetail.prompts.length}）</h3>
                  {activeDetail.prompts.length === 0
                    ? <p className="asset-empty">暂无提示词</p>
                    : (
                      <div className="asset-prompt-list">
                        {activeDetail.prompts.map((p) => {
                          const expanded = !!expandedPrompts[p.bizId]
                          return (
                            <article className="asset-prompt" key={p.bizId}>
                              <button
                                type="button"
                                className="asset-prompt-head"
                                aria-expanded={expanded}
                                title={`${p.bizId}：${expanded ? '收起' : '展开全文'}`}
                                onClick={() => togglePrompt(p.bizId)}
                              >
                                <span className="asset-prompt-type">{promptShortTypeLabel(p.promptType)}</span>
                                <span className="asset-prompt-purpose">{promptPurposeLabel(p.purpose)}</span>
                                <span className="asset-prompt-more">{expanded ? '收起' : '展开'}</span>
                              </button>
                              <div className={`asset-prompt-text${expanded ? ' expanded' : ''}`}>
                                {expanded ? p.content : promptPreview(p.content)}
                              </div>
                              <div className="row-actions">
                                <button
                                  className="ghost asset-prompt-copy"
                                  onClick={() => void copyPrompt(p)}
                                  title="复制这条提示词的全文"
                                >
                                  复制
                                </button>
                                {copiedPrompt === p.bizId && <span className="muted">已复制</span>}
                              </div>
                            </article>
                          )
                        })}
                      </div>
                    )}
                    </>
                  )}

                  {detailTab === 'relations' && (
                    <>
                  <h3 className="asset-subhead">关联镜头（{related.length}）</h3>
                  {related.length === 0
                    ? <p className="asset-empty">还没有镜头用到这个{TYPE_LABEL[activeDetail.assetType]}</p>
                    : (
                      <div className="asset-related">
                        {related.map((s) => (
                          <span className="chip" key={s.shotBizId} title={s.shotBizId}>
                            {s.episodeLabel} / S{String(s.shotNumber).padStart(3, '0')}
                            {s.shotSize ? ` · ${s.shotSize}` : ''}
                          </span>
                        ))}
                      </div>
                    )}

                  {/* 资产变体（asset_variant）：只读，不改数据与生成 */}
                  {variantCount > 0 && (
                    <>
                      <h3 className="asset-subhead">资产变体（{variantCount}）</h3>
                      <p className="muted">
                        只读展示：变体关系由资产补充包导入，当前页面不修改；生成时暂不自动带入直接本体参考图
                      </p>
                      {variantFrom && (
                        <article className="asset-ref-item">
                          <div className="asset-ref-head">
                            <span className="chip">变体自</span>
                            <span className="asset-ref-role">{variantFrom.target.name}</span>
                            <span className="muted mono asset-ref-id">{zhId(variantFrom.target.bizId)}</span>
                          </div>
                          {variantFrom.description && <p className="asset-ref-desc">{variantFrom.description}</p>}
                          {variantChain && variantChain.chain.length > 1 && (
                            <p className="muted">
                              变体链：{variantChain.chain.map((n) => `${n.name}（${zhId(n.bizId)}）`).join(' → ')}
                            </p>
                          )}
                          {variantChain?.cycle && <p className="muted">关系数据存在环，请检查导入来源</p>}
                          {variantChain?.truncated && <p className="muted">链超过 3 个对象，仅显示前 3 个</p>}
                        </article>
                      )}
                      {variantChildren.length > 0 && (
                        <>
                          <h4 className="asset-ref-editor-title">直接变体（{variantChildren.length}）</h4>
                          <div className="asset-ref-list">
                            {variantChildren.map((row) => (
                              <article className="asset-ref-item" key={row.relationBizId}>
                                <div className="asset-ref-head">
                                  <span className="chip">直接变体</span>
                                  <span className="asset-ref-role">{row.source.name}</span>
                                  <span className="muted mono asset-ref-id">{zhId(row.source.bizId)}</span>
                                </div>
                                {row.description && <p className="asset-ref-desc">{row.description}</p>}
                              </article>
                            ))}
                          </div>
                        </>
                      )}
                    </>
                  )}

                  {/* 道具 → 角色引用（asset_reference）：可见、可改、生成前可核对 */}
                  {activeDetail.assetType === 'prop' && (
                    <>
                      <h3 className="asset-subhead">引用资产（{references.length}）</h3>
                      <p className="muted">
                        道具画面里出现某角色的身份时，生成道具图会自动带上该角色的已采用参考图
                      </p>
                      {references.length === 0
                        ? <p className="asset-empty">未引用角色</p>
                        : (
                          <div className="asset-ref-list">
                            {references.map((row) => (
                              <article className="asset-ref-item" key={row.relationBizId}>
                                <div className="asset-ref-head">
                                  <span className="asset-ref-role" title={row.target.bizId}>
                                    {row.target.name}
                                  </span>
                                  <span className={row.relationType === 'face' || row.relationType === 'body'
                                    ? 'chip'
                                    : 'chip c-missing'}
                                  >
                                    {referenceUsageLabel(row.relationType)}
                                  </span>
                                  <span className="muted mono asset-ref-id">{row.relationBizId}</span>
                                </div>
                                <p className="asset-ref-desc">{row.description || '（未填写理由）'}</p>
                                <p className={row.image ? 'muted' : 'muted asset-ref-missing'}>
                                  {row.image
                                    ? `自动参考：${row.image.versionBizId}（${viewKindLabel(row.image.viewKind, 'character')}）`
                                    : '角色还没有可用已采用图 —— 生成这个道具会报错，先去角色资产采用一张图'}
                                </p>
                                <div className="row-actions">
                                  <button
                                    className="ghost asset-mini"
                                    disabled={working || refBusy}
                                    title="修改目标角色 / 面部或全身 / 理由"
                                    onClick={() => beginEditReference(row)}
                                  >
                                    修改
                                  </button>
                                  <button
                                    className="ghost asset-mini danger"
                                    disabled={working || refBusy}
                                    title="删除这条引用（不动角色图片与历史任务）"
                                    onClick={() => void removeReference(row)}
                                  >
                                    {refBusy ? '处理中…' : '删除'}
                                  </button>
                                </div>
                              </article>
                            ))}
                          </div>
                        )}

                      {refDraft
                        ? (
                          <div className="asset-ref-editor">
                            <h4 className="asset-ref-editor-title">
                              {refDraft.relationBizId ? '修改引用' : '新增引用'}
                            </h4>
                            <label className="asset-field-row">
                              <span>目标角色 <em className="asset-req">*</em></span>
                              <select
                                value={refDraft.characterBizId}
                                disabled={refBusy}
                                onChange={(e) => setRefDraft((cur) =>
                                  cur ? { ...cur, characterBizId: e.target.value } : cur)}
                              >
                                <option value="">选择角色…</option>
                                {characterOptions.map((c) => (
                                  <option key={c.assetBizId} value={c.assetBizId}>
                                    {c.name}（{c.assetBizId}）
                                  </option>
                                ))}
                              </select>
                            </label>
                            {characterOptions.length === 0 && (
                              <p className="muted">
                                还没有角色资产：先在左侧「角色」里新建角色，再来建引用。
                              </p>
                            )}
                            <label className="asset-field-row">
                              <span>参考类型</span>
                              <select
                                value={refDraft.usage}
                                disabled={refBusy}
                                onChange={(e) => setRefDraft((cur) => (
                                  cur
                                    ? { ...cur, usage: e.target.value === 'body' ? 'body' : 'face' }
                                    : cur
                                ))}
                              >
                                <option value="face">面部特写</option>
                                <option value="body">全身 / 三视图</option>
                              </select>
                            </label>
                            <label className="asset-field-row">
                              <span>引用理由</span>
                              <textarea
                                rows={2}
                                value={refDraft.description}
                                disabled={refBusy}
                                placeholder="例：相册里的合影包含周敏"
                                onChange={(e) => setRefDraft((cur) =>
                                  cur ? { ...cur, description: e.target.value } : cur)}
                              />
                            </label>
                            <div className="row-actions">
                              <button
                                className="primary"
                                disabled={refBusy || working}
                                onClick={() => void saveReference()}
                              >
                                {refBusy
                                  ? '保存中…'
                                  : refDraft.relationBizId ? '保存修改' : '添加引用'}
                              </button>
                              <button
                                className="ghost"
                                disabled={refBusy}
                                onClick={() => setRefDraft(null)}
                              >
                                取消
                              </button>
                            </div>
                          </div>
                        )
                        : (
                          <div className="row-actions">
                            <button
                              className="ghost asset-mini"
                              disabled={working || refBusy}
                              title="让这个道具的外观引用某个角色：生成道具图时自动带角色参考图"
                              onClick={beginAddReference}
                            >
                              新增引用
                            </button>
                          </div>
                        )}
                    </>
                  )}

                  {/* 角色：被哪些道具引用（只读；反向关系由 asset.detail.referencedBy 给出） */}
                  {activeDetail.assetType === 'character' && (
                    <>
                      <h3 className="asset-subhead">被引用（{referencedBy.length}）</h3>
                      {referencedBy.length === 0
                        ? <p className="asset-empty">还没有道具引用这个角色</p>
                        : (
                          <div className="asset-ref-list">
                            {referencedBy.map((row) => (
                              <article className="asset-ref-item asset-ref-readonly" key={row.relationBizId}>
                                <div className="asset-ref-head">
                                  <span className="asset-ref-role" title={row.source.bizId}>
                                    {row.source.name}
                                  </span>
                                  <span className={row.relationType === 'face' || row.relationType === 'body'
                                    ? 'chip'
                                    : 'chip c-missing'}
                                  >
                                    {referenceUsageLabel(row.relationType)}
                                  </span>
                                </div>
                                <p className="asset-ref-desc">{row.description || '（未填写理由）'}</p>
                                <p className={row.image ? 'muted' : 'muted asset-ref-missing'}>
                                  {row.image
                                    ? `会用这张参考：${row.image.versionBizId}`
                                    : '这个角色还没有可用已采用图 —— 引用它的道具生成会报错'}
                                </p>
                              </article>
                            ))}
                          </div>
                        )}
                        <p className="muted">只读：引用在道具详情里修改</p>
                      </>
                    )}
                      </>
                    )}

                    {/* 6.5：音色参考只在角色详情出现；不是锚点，也不是独立音频环节 */}
                    {detailTab === 'profile' && activeDetail.assetType === 'character' && (
                    <>
                      <h3 className="asset-subhead">角色音色</h3>
                      <p className="muted">拆镜阶段的输入之一：默认按这里的设定，单镜可覆盖</p>
                      <label className="asset-field-row asset-voice-profile">
                        <span>音色设定</span>
                        <textarea
                          value={voiceDesc}
                          placeholder="例：低沉沙哑的中年男声，语速偏慢，尾音下沉"
                          onChange={(e) => setVoiceDesc(e.target.value)}
                        />
                      </label>
                      <div className="row-actions">
                        <button
                          className="ghost asset-mini"
                          disabled={working}
                          title={voiceProfile?.source === 'split' ? '拆镜产出，可人工修改' : '保存后作为拆镜输入'}
                          onClick={() => void onVoiceProfileSave()}
                        >
                          {busy === 'voice:profile' ? '保存中…' : '保存音色设定'}
                        </button>
                      </div>
                      <p className="muted">参考样本（可选）：{voice ? '已上传' : '未上传'}</p>
                      {voice ? (
                        <dl className="asset-kv">
                          <dt>文件</dt>
                          <dd className="mono asset-break">{voice.originalName}</dd>
                          <dt>落盘路径</dt>
                          <dd className="mono asset-break">{voice.file.relPath}</dd>
                          <dt>时长</dt>
                          <dd>{voice.duration === null ? '未知（不伪造）' : `${voice.duration} 秒`}</dd>
                        </dl>
                      ) : (
                        <p className="asset-empty">未设置</p>
                      )}
                      <div className="row-actions">
                        <button
                          className={voice ? 'ghost' : 'primary'}
                          onClick={() => void onVoiceImport()}
                          disabled={working}
                        >
                          {busy === 'voice:import'
                            ? '选择中…'
                            : voice ? '替换角色音色' : '上传角色音色'}
                        </button>
                        {voice && (
                          <>
                            <button
                              className="ghost"
                              onClick={() => void onVoicePlay()}
                              disabled={working}
                            >
                              {busy === 'voice:play' ? '读取中…' : '播放试听'}
                            </button>
                            <button
                              className="ghost"
                              onClick={() => void onVoiceRemove()}
                              disabled={working}
                            >
                              {busy === 'voice:remove' ? '移除中…' : '移除'}
                            </button>
                          </>
                        )}
                      </div>
                      {voiceAudio && (
                        <audio controls autoPlay src={voiceAudio} style={{ width: '100%' }} />
                      )}
                    </>
                  )}
                </>
              )}
            </section>
          </>
        ) : null}
      </div>

      {/* ---------------- 弹窗 ---------------- */}
      {batchDiscardConfirm && (
        <Dialog
          title="放弃批量编辑？"
          ariaLabel="放弃批量编辑？"
          maskClosable
          onClose={() => setBatchDiscardConfirm(false)}
          footer={(
            <>
              <Button variant="ghost" onClick={() => setBatchDiscardConfirm(false)}>
                继续编辑
              </Button>
              <Button variant="danger" onClick={confirmDiscardBatch}>
                放弃编辑
              </Button>
            </>
          )}
        >
          <p>当前批量生成里还有未提交的提示词 / 视图 / 张数 / 参考图修改。</p>
          <p className="muted">离开后这些修改不会提交。</p>
        </Dialog>
      )}

      {batchLibOpen && (
        <Dialog
          title="从素材库选择参考图"
          ariaLabel="从素材库选择参考图"
          size="complex"
          maskClosable
          onClose={() => setBatchLibOpen(false)}
          footer={(
            <Button variant="ghost" onClick={() => setBatchLibOpen(false)}>关闭</Button>
          )}
        >
          <div className="asset-batch-lib-filter">
            <input
              className="asset-batch-lib-search"
              placeholder="搜索文件名 / 素材 ID"
              value={batchLibQuery}
              onChange={(e) => setBatchLibQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void loadBatchLibrary(batchLibQuery) }}
            />
            <Button variant="ghost" size="sm" onClick={() => void loadBatchLibrary(batchLibQuery)}>
              搜索
            </Button>
            <span className="muted">
              已选 {batchRefs[batchLibKey]?.length ?? 0} / {batchSelectedModel?.maxReferenceImages ?? 4}
            </span>
          </div>
          {batchLibState === 'loading' && <p className="asset-empty">正在读取素材库…</p>}
          {batchLibState === 'error' && (
            <p className="asset-error" role="alert">素材库读取失败：{batchLibError}</p>
          )}
          {batchLibState === 'ready' && batchLibRows.length === 0 && (
            <p className="asset-empty">没有匹配的图片素材。</p>
          )}
          {batchLibState === 'ready' && (
            <div className="asset-batch-lib-list">
              {batchLibRows.map((row) => {
                const selected = (batchRefs[batchLibKey] ?? [])
                  .some((r) => r.mediaFileBizId === row.bizId)
                const broken = row.status !== 'ok'
                return (
                  <BatchLibraryRow
                    key={row.bizId}
                    row={row}
                    selected={selected}
                    disabled={selected || broken}
                    onPick={() => addBatchLibraryRef(row)}
                  />
                )
              })}
            </div>
          )}
        </Dialog>
      )}

      {createOpen && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label="新建资产">
          <div className="asset-dialog asset-create-dialog">
            <header className="asset-dialog-head">
              <h2>新建资产</h2>
              <Tooltip content="关闭">
                <button className="icon-plain" aria-label="关闭" onClick={() => setCreateOpen(false)}>
                  <Icon name="close" size={16} />
                </button>
              </Tooltip>
            </header>
            <div className="asset-dialog-body">
              <label className="asset-field-row">
                <span>资产类型 <em className="asset-req">*</em></span>
                <select value={createType} onChange={(e) => setCreateType(e.target.value as AssetKindTab)}>
                  {CREATE_TABS.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
                </select>
              </label>
              <label className="asset-field-row">
                <span>资产名称 <em className="asset-req">*</em></span>
                <input
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                  placeholder="同类型内不能重名"
                />
              </label>
              <label className="asset-field-row">
                <span>资产编号</span>
                <input value="系统生成（保存后分配）" readOnly disabled />
              </label>
              <label className="asset-field-row">
                <span>资产描述</span>
                <textarea
                  rows={4}
                  value={createDesc}
                  onChange={(e) => setCreateDesc(e.target.value)}
                  placeholder="可选"
                />
              </label>
              <p className="muted">创建后只建资产记录，不生成图片、不创建图片任务。</p>
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setCreateOpen(false)} disabled={working}>取消</button>
              <button
                className="primary"
                onClick={() => void onCreateAsset()}
                disabled={working || !createName.trim()}
              >
                {busy === 'create' ? '创建中…' : '创建'}
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* ---------------- B-22 导入图片：可选外部工具名（UI-07 §15.4） ---------------- */}
      {importOpen && selected && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label="导入图片">
          <div className="asset-dialog asset-create-dialog">
            <header className="asset-dialog-head">
              <h2>导入图片</h2>
              <Tooltip content="关闭">
                <button
                  className="icon-plain"
                  aria-label="关闭"
                  onClick={() => setImportOpen(false)}
                >
                  <Icon name="close" size={16} />
                </button>
              </Tooltip>
            </header>
            <div className="asset-dialog-body">
              <p className="muted">
                导入到 {TYPE_LABEL[selected.assetType]} {activeDetail?.name ?? selected.assetBizId}
                （进入候选，不自动采用、不自动设默认）。
              </p>
              <label className="asset-field-row">
                <span>图片用途/视图</span>
                <select
                  value={importViewKind}
                  onChange={(e) => setImportViewKind(e.target.value)}
                >
                  {viewsFor(assetKindOf(selected.assetType)).map((v) => (
                    <option key={v.kind} value={v.kind}>{v.label}</option>
                  ))}
                </select>
              </label>
              <label className="asset-field-row">
                <span>外部工具名称（可选）</span>
                <input
                  value={importTool}
                  onChange={(e) => setImportTool(e.target.value)}
                      placeholder="如即梦 / 其他；只作来源记录"
                  maxLength={60}
                />
              </label>
          <p className="muted">确认后弹出系统文件选择框；支持常见图片格式。</p>
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setImportOpen(false)} disabled={working}>取消</button>
              <button
                className="primary"
                onClick={() => void onImport()}
                disabled={working}
              >
                {busy === 'import' ? '导入中…' : '选择文件并导入'}
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* ---------------- B-12 编辑资料：名称 / 描述 / 外貌 / 服装 / 画面提示词 … ---------------- */}
      {dialog?.kind === 'editAsset' && selected && activeDetail && editForm && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label="编辑资产资料">
          <div className="asset-dialog asset-edit-dialog">
            <header className="asset-dialog-head">
              <h2>编辑资料 · {TYPE_LABEL[selected.assetType]}</h2>
              <Tooltip content="关闭">
                <button
                  className="icon-plain"
                  aria-label="关闭"
                  onClick={() => { setDialog(null); setEditForm(null) }}
                >
                  <Icon name="close" size={16} />
                </button>
              </Tooltip>
            </header>
            <div className="asset-dialog-body">
              <p className="muted">
                这里编辑的是资料管理里的同一份数据（{activeDetail.assetBizId}）；
                保存不会自动重新生成图片。列表字段（别名 / 固定元素）用「、」分隔。
              </p>
              {EDIT_FIELDS[selected.assetType].map((f) => (
                <label className="asset-field-row" key={f.key}>
                  <span>
                    {f.label}
                  {f.required && <em className="asset-req"> *</em>}
                </span>
                  {f.options && f.options.length > 0
                    ? (
                      <select
                        value={editForm[f.key] ?? ''}
                        onChange={(e) => setEditForm((prev) => ({ ...(prev ?? {}), [f.key]: e.target.value }))}
                      >
                        {!f.required && !f.defaultValue && <option value="">（未声明）</option>}
                        {f.options.map((o) => (
                          <option key={o} value={o}>{f.optionLabels?.[o] ?? o}</option>
                        ))}
                      </select>
                    )
                    : f.multiline
                    ? (
                      <textarea
                        rows={f.key === 'content' ? 8 : 3}
                        value={editForm[f.key] ?? ''}
                        onChange={(e) => setEditForm((prev) => ({ ...(prev ?? {}), [f.key]: e.target.value }))}
                      />
                    )
                    : (
                      <input
                        value={editForm[f.key] ?? ''}
                        onChange={(e) => setEditForm((prev) => ({ ...(prev ?? {}), [f.key]: e.target.value }))}
                        {...(f.numeric ? { inputMode: 'decimal' as const } : {})}
                      />
                    )}
                </label>
              ))}
              {onOpenDocs && (
                <p className="muted">
                  需要导入 / 版本对比 / 关系编辑，请
                  {' '}
                  <button
                    className="link-button"
                    onClick={() => {
                      setDialog(null)
                      onOpenDocs({ category: selected.assetType, bizId: selected.assetBizId })
                    }}
                  >
                    打开来源资料
                  </button>
                  。
                </p>
              )}
            </div>
            <footer className="asset-dialog-foot">
              <button
                className="ghost"
                onClick={() => { setDialog(null); setEditForm(null) }}
                disabled={working}
              >
                取消
              </button>
              <button className="primary" onClick={() => void saveEdit()} disabled={working}>
                {busy === 'edit' ? '保存中…' : '保存资料'}
              </button>
            </footer>
          </div>
        </div>
      )}

      {dialog?.kind === 'preview' && previewIndex >= 0 && previewItems[previewIndex] && (
        <AssetPreviewModal
          items={previewItems}
          index={previewIndex}
          onIndexChange={changePreviewIndex}
          onClose={() => setDialog(null)}
          onCompare={startCompareFromPreview}
        />
      )}

      {dialog?.kind === 'compare' && comparePair.length === COMPARE_LIMIT && (
        <AssetCompareDialog items={comparePair} onClose={closeCompare} />
      )}

      {dialog?.kind === 'info' && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label="版本信息">
          <div className="asset-dialog asset-info-dialog">
            <header className="asset-dialog-head">
              <h2>版本信息</h2>
              <Tooltip content="关闭">
                <button className="icon-plain" aria-label="关闭" onClick={() => setDialog(null)}>
                  <Icon name="close" size={16} />
                </button>
              </Tooltip>
            </header>
            <div className="asset-dialog-body">
              <dl className="asset-kv">
                <dt>版本编号</dt><dd>{zhId(dialog.version.bizId)}</dd>
                <dt>文件名</dt><dd>{dialog.version.fileName}</dd>
                <dt>媒体文件</dt><dd className="mono">{dialog.version.mediaFileBizId}</dd>
                <dt>落盘路径</dt><dd className="mono">{dialog.version.relPath}</dd>
                <dt>类型</dt><dd>{dialog.version.mime}</dd>
                <dt>大小</dt><dd>{fmtBytes(dialog.version.size)}</dd>
                    <dt>文件指纹</dt><dd className="mono asset-break">{dialog.version.sha256}</dd>
                <dt>来源</dt>
                <dd>
                  {ASSET_SOURCE_LABEL[dialog.version.source]}
                  {dialog.version.sourceTool ? ` · 外部工具：${dialog.version.sourceTool}` : ''}
                </dd>
                <dt>状态</dt><dd>{imageStatusOf(dialog.version)}</dd>
                <dt>创建时间</dt><dd>{fmtTime(dialog.version.createdAt)}</dd>
                <dt>被引用</dt>
                <dd>
                  镜头 {dialog.version.usage.shot} 次 · 任务 {dialog.version.usage.job} 次
                </dd>
              </dl>
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setDialog(null)}>关闭</button>
            </footer>
          </div>
        </div>
      )}

      {dialog?.kind === 'default' && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label="设置当前默认图片">
          <div className="asset-dialog asset-confirm-dialog">
            <header className="asset-dialog-head">
              <h2>设为当前默认图片</h2>
            </header>
            <div className="asset-dialog-body">
              <p>更改后，后续新建任务默认使用新的图片版本。已经提交的任务不受影响。</p>
                <p className="muted">新默认：<span>{zhId(dialog.version.bizId)}</span></p>
              {defaultImage && (
                <p className="muted">当前默认：<span>{zhId(defaultImage.bizId)}</span>（旧图片保留）</p>
              )}
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setDialog(null)} disabled={working}>取消</button>
              <button
                className="primary"
                onClick={() => void doSetDefault(dialog.version)}
                disabled={working}
              >
                {busy?.startsWith('default:') ? '设置中…' : '确认更换'}
              </button>
            </footer>
          </div>
        </div>
      )}

      {dialog?.kind === 'delete' && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label="删除图片">
          <div className="asset-dialog asset-confirm-dialog">
            <header className="asset-dialog-head">
              <h2>删除图片</h2>
            </header>
            <div className="asset-dialog-body">
              <p>
                将删除 <span>{zhId(dialog.version.bizId)}</span>：
                从资产图片列表移除（逻辑删除），版本记录与原始文件保留，历史任务使用的图片版本不受影响。
              </p>
              {(dialog.version.usage.shot > 0 || dialog.version.usage.job > 0) && (
                <p className="asset-warn">
                  该图片已被引用：镜头 {dialog.version.usage.shot} 次 · 任务 {dialog.version.usage.job} 次。
                  本操作不做物理删除，也不会改写历史任务。
                </p>
              )}
              {deleteRefusal?.versionBizId === dialog.version.bizId && (
                <p className="asset-warn" role="alert">
                  {deleteRefusal.message}
                </p>
              )}
            </div>
            <footer className="asset-dialog-foot">
              <button
                className="ghost"
                onClick={() => { setDialog(null); setDeleteRefusal(null) }}
                disabled={working}
              >
                取消
              </button>
              {deleteRefusal?.versionBizId === dialog.version.bizId ? (
                <button
                  className="danger"
                  onClick={() => void doDelete(dialog.version, { force: true })}
                  disabled={working}
                >
                  {busy?.startsWith('delete:') ? '删除中…' : '仍然删除（逻辑删除）'}
                </button>
              ) : (
                <button
                  className="danger"
                  onClick={() => void doDelete(dialog.version)}
                  disabled={working}
                >
                  {busy?.startsWith('delete:') ? '删除中…' : '删除'}
                </button>
              )}
            </footer>
          </div>
        </div>
      )}

      {dialog?.kind === 'deleteAsset' && selected && activeDetail && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label="删除资产">
          <div className="asset-dialog asset-confirm-dialog">
            <header className="asset-dialog-head">
              <h2>删除资产</h2>
            </header>
            <div className="asset-dialog-body">
              <p>
                即将删除 {TYPE_LABEL[selected.assetType]}{' '}
                <b>{activeDetail.name}</b>（<span>{zhId(activeDetail.assetBizId)}</span>）。
              </p>
              <p>
                删除为逻辑删除：资产从列表隐藏；图片文件、版本记录与历史任务全部保留，
                不会静默删除关联图片或历史任务数据。
              </p>
              <p className="muted">删除前会检查镜头引用、媒体版本与历史任务；有引用时不会删除。</p>
              {deleteRefs && deleteRefs.reason === 'referenced' && (
                <>
                  <p className="asset-warn">
                    还不能删除：{deleteRefs.message}
                  </p>
                  <ul className="asset-delete-refs">
                    {deleteRefs.refs.map((r) => (
                      <li key={r.kind}>
                        {r.label}：<b>{r.count}</b>
                      </li>
                    ))}
                  </ul>
                  <p className="asset-warn">请先在分镜 / 任务里解除引用，再回来删除。</p>
                </>
              )}
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setDialog(null)} disabled={working}>
                取消
              </button>
              <button className="danger" onClick={() => void doDeleteAsset()} disabled={working}>
                {busy === 'deleteAsset' ? '检查并删除中…' : deleteRefs ? '重新检查' : '确认删除'}
              </button>
            </footer>
          </div>
        </div>
      )}

            {dialog?.kind === 'batch' && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label="批量采用">
          <div className="asset-dialog asset-confirm-dialog">
            <header className="asset-dialog-head">
              <h2>批量采用</h2>
            </header>
            <div className="asset-dialog-body">
              <p>即将采用 {dialog.ids.length} 张图片，是否继续？</p>
              <p className="muted">批量只改变采用状态，不自动设置默认图片。</p>
              {batchBlockedCount > 0 && (
                <p className="asset-warn">
                  其中 {batchBlockedCount} 张图片文件无法读取，将自动跳过；请先恢复文件或重新导入。
                </p>
              )}
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setDialog(null)} disabled={working}>取消</button>
              <button
                className="primary"
                onClick={() => void runAdopt(dialog.ids)}
                disabled={working}
              >
                {busy === 'adopt' ? '采用中…' : '确认采用'}
              </button>
            </footer>
          </div>
        </div>
      )}
      {dialog?.kind === 'editInfo' && (
        <Dialog
          title="局部优化记录"
          ariaLabel="局部优化记录"
          maskClosable
          onClose={() => setDialog(null)}
          footer={<Button variant="ghost" onClick={() => setDialog(null)}>关闭</Button>}
        >
          <dl className="asset-kv">
            <dt>基础版本</dt><dd className="mono">{dialog.row.baseVersionBizId || '—'}</dd>
            <dt>基础文件哈希</dt><dd className="mono asset-break">{dialog.row.baseFileSha256 || '—'}</dd>
            <dt>修改区域</dt>
            <dd className="mono">
              x {dialog.row.region.x} · y {dialog.row.region.y} · w {dialog.row.region.w} · h {dialog.row.region.h}
            </dd>
            <dt>修改要求</dt><dd className="asset-break">{dialog.row.requirement || '—'}</dd>
            <dt>遮罩哈希</dt><dd className="mono asset-break">{dialog.row.maskHash || '—'}</dd>
            <dt>模型</dt>
            <dd className="mono">{dialog.row.providerId} / {dialog.row.modelId}{dialog.row.size ? ` · ${dialog.row.size}` : ''}</dd>
            <dt>任务</dt>
                  <dd>{zhId(dialog.row.jobBizId)} · {dialog.row.status}</dd>
            <dt>结果</dt>
            <dd className="mono">
              {dialog.row.result
                ? `${dialog.row.result.resultBizId} · ${dialog.row.result.fileStatus}`
                : '没有结果'}
            </dd>
            <dt>新候选</dt>
            <dd className="mono">{dialog.row.result?.savedVersionBizId ?? '尚未保存为候选'}</dd>
            {dialog.row.errorMessage && <><dt>失败原因</dt><dd className="asset-warn">{dialog.row.errorMessage}</dd></>}
          </dl>
        </Dialog>
      )}

        {dialog?.kind === 'edit' && selected && (
        <ImageEditDialog
          root={root}
          assetType={selected.assetType}
          assetBizId={selected.assetBizId}
          baseVersion={dialog.version}
          onClose={() => setDialog(null)}
          onSaved={(versionBizId) => {
            setNotice(`已生成新候选 ${versionBizId}（未自动采用；原图与历史版本保留）`)
            if (selected) void loadDetail(selected)
          }}
        />
        )}

        {genCtx && (
          <AssetGenModal
            ctx={genCtx}
            onClose={() => setGenCtx(null)}
            onSubmitted={({ count }) => {
              setGenCtx(null)
              setNotice(`已提交 ${count} 个图片生成任务，完成后会出现在待保存结果中`)
            }}
            onSettled={(message) => {
              if (message) {
                setNotice(null)
                setError(`提交生成失败：${message}`)
              } else {
                void refresh()
              }
            }}
          />
        )}
  
      </div>
  )
}
/**
 * 媒体缩略 / 大图加载：只走主进程 `media.thumb`（Renderer 不碰文件）。
 * 状态按路径打标：切换图片时旧图不会残留一帧，失败也不会串到下一张。
 */
/** 批量参考图缩略图：点击后按需读取原图并打开查看窗（不拖慢列表）。 */
function BatchReferenceThumb({
  relPath,
  fileName,
}: {
  relPath: string
  fileName: string
}): React.JSX.Element {
  const { root } = useProject()
  const thumb = useMediaThumb(relPath, 320)
  const original = useImageOriginal(root, relPath)
  const [open, setOpen] = useState(false)
  const openOriginal = (): void => {
    setOpen(true)
    original.load()
  }
  return (
    <>
      <button
        type="button"
        className="asset-batch-ref-thumb"
        title={`查看原图：${fileName}`}
        aria-label={`查看原图：${fileName}`}
        onClick={openOriginal}
      >
        {thumb.src
          ? <img src={thumb.src} alt={fileName} />
          : thumb.failed
            ? <span className="asset-thumb-fail">无图</span>
            : <span className="asset-thumb-ph">…</span>}
      </button>
      {open && (
        <Dialog
          title={fileName}
          ariaLabel={`查看原图：${fileName}`}
          maskClosable
          onClose={() => setOpen(false)}
          size="complex"
          bodyStyle={{ padding: 0, overflow: 'hidden' }}
        >
          <div className="asset-batch-ref-original">
            {original.error ? (
              <p className="asset-original-error" role="alert">原图加载失败：{original.error}</p>
            ) : null}
            {original.src
              ? <img src={original.src} alt={fileName} />
              : thumb.src
                ? <img src={thumb.src} alt={fileName} />
                : <span className="asset-thumb-ph">正在读取原图…</span>}
          </div>
          <div className="row-actions" style={{ padding: 10 }}>
            <Button
              variant="ghost"
              loading={original.loading}
              onClick={() => original.load()}
            >
              {original.src ? '原图已加载' : original.error ? '重试查看原图' : '查看原图'}
            </Button>
          </div>
        </Dialog>
      )}
    </>
  )
}

/** 素材库选择行：缩略图 + 文件名 + 状态；点击加入当前资产参考图。 */
function BatchLibraryRow({
  row,
  selected,
  disabled,
  onPick,
}: {
  row: MediaLibraryRow
  selected: boolean
  disabled: boolean
  onPick: () => void
}): React.JSX.Element {
  const thumb = useMediaThumb(row.relPath, 320)
  return (
    <button
      type="button"
      className={`asset-batch-lib-row${selected ? ' on' : ''}`}
      disabled={disabled}
      onClick={onPick}
    >
      <span className="asset-batch-lib-thumb">
        {thumb.src
          ? <img src={thumb.src} alt={row.fileName} />
          : <span className="asset-thumb-ph">无预览</span>}
      </span>
      <span className="asset-batch-lib-main">
        <span>{row.displayName || row.fileName}</span>
                        <span className="muted">{zhId(row.bizId)}</span>
      </span>
      <span className="muted">{row.mediaType} · {row.status}</span>
      <span className="chip">{selected ? '已加入' : '加入'}</span>
    </button>
  )
}

function useMediaThumb(
  relPath: string,
  width: number,
): { src: string | null; failed: boolean } {
  const { root } = useProject()
  const [loaded, setLoaded] = useState<{ path: string; src: string } | null>(null)
  const [failedPath, setFailedPath] = useState<string | null>(null)

  useEffect(() => {
    const r = root.trim()
    if (!r || !relPath) {
      setLoaded(null)
      setFailedPath(relPath || null)
      return
    }
    let alive = true
    void (async () => {
      try {
        const res = await window.api.query('media.thumb', { root: r, relPath, width })
        if (alive) setLoaded({ path: relPath, src: res.dataUrl })
      } catch {
        if (alive) setFailedPath(relPath)
      }
    })()
    return () => { alive = false }
  }, [root, relPath, width])

  return {
    src: loaded?.path === relPath ? loaded.src : null,
    failed: !relPath || failedPath === relPath,
  }
}

/**
 * 大图预览模态（问题 4/5）：默认 900 × 700，按比例缩放不拉伸。
 *
 * - items = 当前资产的可预览图片（待保存结果 + 已保存版本）；
 * - 显示「第 n / 总数」；上一张 / 下一张（← / →，首尾循环）；
 * - 切换后文件名、版本号、来源、默认标记同步更新，缩放复位；
 * - 待保存结果只是文件：预览里明确「未保存，保存后才能采用」，不提供采用 / 默认入口。
 */
  export function AssetPreviewModal({
  items,
  index,
  onIndexChange,
  onClose,
  onCompare,
}: {
  items: AssetPreviewItem[]
  index: number
  onIndexChange: (index: number) => void
  onClose: () => void
  onCompare?: (item: AssetPreviewItem) => void
}): React.JSX.Element | null {
  const item = items[index]
  const [zoom, setZoom] = useState<number | 'fit'>('fit')
  const stageRef = useRef<HTMLDivElement>(null)
  const panRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const { src, failed } = useMediaThumb(item?.relPath ?? '', 1400)
  const { root } = useProject()
  const original = useImageOriginal(root, item?.relPath ?? '')

  // 切换图片后缩放复位（不把上一张的放大倍数带到下一张）
  useEffect(() => {
    setZoom('fit')
  }, [item?.key])

  // 键盘 ← / → 切换：首尾循环；Esc 关闭仍由 Dialog 统一处理
  useEffect(() => {
    if (items.length < 2) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      if (e.altKey || e.ctrlKey || e.metaKey) return
      e.preventDefault()
      onIndexChange(stepPreviewIndex(index, items.length, e.key === 'ArrowRight' ? 1 : -1))
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [index, items.length, onIndexChange])

  if (!item) return null

  const hasMultiple = items.length >= 2
  return (
    <Dialog
      title={(
        <span>
          图片预览
          <span className="asset-preview-index">第 {index + 1} / {items.length} 张</span>
          {item.isDefault && <span className="chip chip-accent">当前默认</span>}
          {item.kind === 'pending' && <span className="chip c-pending">未保存</span>}
        </span>
      )}
      ariaLabel={`图片大图预览：第 ${index + 1} 张，共 ${items.length} 张`}
      maskClosable
      onClose={onClose}
      style={{ width: 900, height: 700, maxHeight: '88vh' }}
      bodyStyle={{ display: 'flex', flexDirection: 'column', padding: 0, overflow: 'hidden' }}
      footerStyle={{ padding: 0 }}
      footer={(
        <div className="asset-preview-foot">
          <div className="row-actions">
            <Button
              variant="ghost"
              disabled={!hasMultiple}
              title="上一张（←，首尾循环）"
              onClick={() => onIndexChange(stepPreviewIndex(index, items.length, -1))}
            >
              上一张
            </Button>
            <Button
              variant="ghost"
              disabled={!hasMultiple}
              title="下一张（→，首尾循环）"
              onClick={() => onIndexChange(stepPreviewIndex(index, items.length, 1))}
            >
              下一张
            </Button>
            {onCompare && (
              <Button
                variant="ghost"
                disabled={!hasMultiple}
                title={hasMultiple ? '把当前图片加入对比选择（最多 2 张）' : '至少需要 2 张可预览图片才能对比'}
                onClick={() => onCompare(item)}
              >
                对比
              </Button>
            )}
          </div>
          <div className="row-actions">
            <Button variant="ghost" onClick={() => setZoom('fit')}>适应窗口</Button>
            <Button
              variant="ghost"
              disabled={original.loading}
              title="从主进程读取原始图片（不走列表缩略图；单张最大 30MB）"
              onClick={() => {
                original.load()
                setZoom(1)
              }}
            >
              {original.loading
                ? '正在加载原图…'
                : original.error
                  ? '重试查看原图'
                  : original.src
                    ? '原图已加载'
                    : '查看原图'}
            </Button>
            <Button variant="ghost" onClick={() => setZoom((z) => (z === 'fit' ? 1 : Math.min(4, z * 1.25)))}>放大</Button>
            <Button variant="ghost" onClick={() => setZoom((z) => (z === 'fit' ? 0.8 : Math.max(0.2, z / 1.25)))}>缩小</Button>
          </div>
          <div className="asset-preview-info">
            <div className="asset-preview-file" title={item.fileName}>{item.fileName}</div>
            <div className="asset-preview-meta">
              <span className="chip">{item.versionText}</span>
              <span>{item.sourceText}</span>
              {original.src && <span className="chip chip-accent">原图</span>}
                          {item.jobBizId && <span title={item.jobBizId}>{zhId(item.jobBizId)}</span>}
              <span className="muted">{fmtTime(item.createdAt)}</span>
            </div>
            {item.kind === 'pending' && (
              <div className="asset-warn" role="note">
                未保存，保存后才能采用；保存后才会进入版本列表。
              </div>
            )}
          </div>
        </div>
      )}
    >
      <div
        className={`asset-preview-stage${zoom !== 'fit' ? ' zoomed' : ''}`}
        ref={stageRef}
        onWheel={(e) => {
          e.preventDefault()
          const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1
          setZoom((z) => {
            const base = z === 'fit' ? 1 : z
            return Math.max(0.2, Math.min(4, base * factor))
          })
        }}
        onPointerDown={(e) => {
          if (zoom === 'fit' || e.button !== 0) return
          const stage = stageRef.current
          if (!stage) return
          panRef.current = {
            x: e.clientX,
            y: e.clientY,
            left: stage.scrollLeft,
            top: stage.scrollTop,
          }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          const pan = panRef.current
          const stage = stageRef.current
          if (!pan || !stage) return
          stage.scrollLeft = pan.left - (e.clientX - pan.x)
          stage.scrollTop = pan.top - (e.clientY - pan.y)
        }}
        onPointerUp={() => { panRef.current = null }}
        onPointerCancel={() => { panRef.current = null }}
      >
        {(original.src ?? src)
          ? (
            <img
              src={(original.src ?? src) as string}
              alt={item.fileName}
              draggable={false}
              style={zoom === 'fit'
                ? { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }
                : { width: `${zoom * 100}%`, height: 'auto', maxWidth: 'none' }}
            />
          )
          : failed
            ? <span className="asset-thumb-fail">图片文件无法读取</span>
            : <span className="asset-thumb-ph">加载中…</span>}
        {original.error && (
          <div className="asset-original-error" role="alert">
            原图加载失败：{original.error}
          </div>
        )}
      </div>
    </Dialog>
  )
}

  /** 对比里的一侧：复用 media.thumb 取大图；只展示，不提供采用 / 默认操作 */
  function ComparePane({ item }: { item: AssetPreviewItem }): React.JSX.Element {
    const { root } = useProject()
    const { src, failed } = useMediaThumb(item.relPath, 1400)
    const original = useImageOriginal(root, item.relPath ?? '')
    const shown = original.src ?? src
    const [zoom, setZoom] = useState<number | 'fit'>('fit')
    const stageRef = useRef<HTMLDivElement>(null)
    const panRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
    /** 缩放前光标在舞台内容里的相对位置；渲染后按它恢复滚动，避免放大时跳到左上角 */
    const zoomAnchorRef = useRef<{
      x: number
      y: number
      offsetX: number
      offsetY: number
    } | null>(null)
    const [promptState, setPromptState] = useState<{
      status: 'loading' | 'ready' | 'missing' | 'error'
      text: string
    }>({ status: 'loading', text: '' })

    // 换图后缩放复位，不把上一张的放大倍数带到另一侧
    useEffect(() => {
      setZoom('fit')
      panRef.current = null
      zoomAnchorRef.current = null
    }, [item.key])

    // 对比时看到的提示词必须是这张图生成时**实际发送**的提示词：
    // 已保存版本按版本 → 结果 → 任务快照反查；待保存结果直接读对应任务的请求快照。
    useEffect(() => {
      let alive = true
      setPromptState({ status: 'loading', text: '' })
      void (async () => {
        try {
          let text = ''
          if (item.kind === 'version') {
            const data = await window.api.query('workbench.imageParams', {
              root,
              versionBizId: item.bizId,
            })
            text = String(data?.prompt ?? '').trim()
          } else if (item.jobBizId) {
            const job = await window.api.query('job.get', { root, jobBizId: item.jobBizId })
            const request = job?.request
            text = typeof request?.prompt === 'string' ? request.prompt.trim() : ''
          }
          if (alive) setPromptState({ status: text ? 'ready' : 'missing', text })
        } catch {
          if (alive) setPromptState({ status: 'error', text: '' })
        }
      })()
      return () => { alive = false }
    }, [root, item.kind, item.bizId, item.jobBizId])

    // 滚轮缩放：用非被动监听，避免放大时同时滚动舞台
    useEffect(() => {
      const stage = stageRef.current
      if (!stage) return
      const onWheel = (e: WheelEvent): void => {
        e.preventDefault()
        const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1
        const rect = stage.getBoundingClientRect()
        const offsetX = e.clientX - rect.left
        const offsetY = e.clientY - rect.top
        setZoom((z) => {
          const base = z === 'fit' ? 1 : z
          const next = Math.max(0.2, Math.min(4, base * factor))
          if (next === z) return z
          zoomAnchorRef.current = {
            x: (stage.scrollLeft + offsetX) / Math.max(1, stage.scrollWidth),
            y: (stage.scrollTop + offsetY) / Math.max(1, stage.scrollHeight),
            offsetX,
            offsetY,
          }
          return next
        })
      }
      stage.addEventListener('wheel', onWheel, { passive: false })
      return () => stage.removeEventListener('wheel', onWheel)
    }, [])

    // 在浏览器绘制前恢复光标锚点，缩放过程中鼠标指向的位置不漂移
    useLayoutEffect(() => {
      const stage = stageRef.current
      const anchor = zoomAnchorRef.current
      if (!stage || !anchor) return
      zoomAnchorRef.current = null
      stage.scrollLeft = Math.max(0, anchor.x * stage.scrollWidth - anchor.offsetX)
      stage.scrollTop = Math.max(0, anchor.y * stage.scrollHeight - anchor.offsetY)
    }, [zoom])

    function zoomBy(factor: number): void {
      const stage = stageRef.current
      setZoom((z) => {
        const base = z === 'fit' ? 1 : z
        const next = Math.max(0.2, Math.min(4, base * factor))
        if (next === z) return z
        if (stage) {
          const offsetX = stage.clientWidth / 2
          const offsetY = stage.clientHeight / 2
          zoomAnchorRef.current = {
            x: (stage.scrollLeft + offsetX) / Math.max(1, stage.scrollWidth),
            y: (stage.scrollTop + offsetY) / Math.max(1, stage.scrollHeight),
            offsetX,
            offsetY,
          }
        }
        return next
      })
    }

    const zoomLabel = zoom === 'fit' ? '适应' : `${Math.round(zoom * 100)}%`
    const promptEmpty = promptState.status === 'ready'
      ? ''
      : promptState.status === 'loading'
        ? '正在读取提示词…'
        : promptState.status === 'error'
          ? '提示词读取失败'
          : item.sourceText === '导入' ? '导入图片，没有生成提示词' : '未记录生成提示词'

    return (
      <figure className="asset-compare-cell">
        <div
          className={`asset-compare-stage${zoom === 'fit' ? '' : ' zoomed'}`}
          ref={stageRef}
          title="滚轮缩放；放大后可按住左键拖动平移"
          onPointerDown={(e) => {
            if (zoom === 'fit' || e.button !== 0) return
            const stage = stageRef.current
            if (!stage) return
            panRef.current = {
              x: e.clientX,
              y: e.clientY,
              left: stage.scrollLeft,
              top: stage.scrollTop,
            }
            e.preventDefault()
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            const pan = panRef.current
            const stage = stageRef.current
            if (!pan || !stage) return
            stage.scrollLeft = pan.left - (e.clientX - pan.x)
            stage.scrollTop = pan.top - (e.clientY - pan.y)
          }}
          onPointerUp={() => { panRef.current = null }}
          onPointerCancel={() => { panRef.current = null }}
          onLostPointerCapture={() => { panRef.current = null }}
        >
          {shown
            ? (
              <img
                src={shown}
                alt={item.fileName}
                draggable={false}
                style={zoom === 'fit'
                  ? { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }
                  // 放大后必须同时解除 max-width / max-height：只解宽度的话，
                  // 竖图仍被舞台高度卡住（不放大），横图高度也永远不溢出（不能上下拖）。
                  : { width: `${zoom * 100}%`, height: 'auto', maxWidth: 'none', maxHeight: 'none' }}
              />
            )
            : failed
              ? <span className="asset-thumb-fail">图片文件无法读取</span>
              : <span className="asset-thumb-ph">加载中…</span>}
        </div>
        {original.error && <div className="asset-original-error" role="alert">原图加载失败：{original.error}</div>}
      <figcaption className="asset-compare-meta">
        <span className="asset-compare-name" title={item.fileName}>{item.fileName}</span>
        <span className="chip">{item.versionText}</span>
        <span>{item.sourceText}</span>
        {item.isDefault && <span className="chip chip-accent">当前默认</span>}
        {item.kind === 'pending' && <span className="chip c-pending">未保存</span>}
        <span className="muted">{fmtTime(item.createdAt)}</span>
        <Button
          size="sm"
          variant="ghost"
          loading={original.loading}
          disabled={!item.relPath}
          onClick={() => original.load()}
        >
            {original.src ? '原图' : original.loading ? '加载中…' : '查看原图'}
          </Button>
        </figcaption>
        <div className="asset-compare-zoom">
          <span className="muted asset-compare-zoom-hint">滚轮缩放 · 放大后拖动平移</span>
          <div className="row-actions">
            <Button
              size="sm"
              variant="ghost"
              disabled={zoom === 'fit'}
              title="恢复为完整显示，不裁剪"
              onClick={() => setZoom('fit')}
            >
              适应窗口
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={zoom !== 'fit' && zoom <= 0.2}
              title="缩小（也可以滚轮向下）"
              onClick={() => zoomBy(1 / 1.25)}
            >
              缩小
            </Button>
            <span className="asset-compare-zoom-value" aria-live="polite">{zoomLabel}</span>
            <Button
              size="sm"
              variant="ghost"
              disabled={zoom !== 'fit' && zoom >= 4}
              title="放大（也可以滚轮向上）"
              onClick={() => zoomBy(1.25)}
            >
              放大
            </Button>
          </div>
        </div>
        <div className="asset-compare-prompt">
          <span className="asset-compare-prompt-label">生成提示词（实际发送）</span>
          {promptState.status === 'ready'
            ? <pre className="asset-compare-prompt-text">{promptState.text}</pre>
            : <span className="asset-compare-prompt-empty muted">{promptEmpty}</span>}
        </div>
      </figure>
    )
  }

/**
 * 图片对比（问题 7）：同一个 ui/Dialog，左右并排；各自文件名 / 版本 / 来源。
 * 待保存结果可以拿来对比，但这里不提供采用 / 设为默认（R-026 的显式保存不受影响）。
 */
  export function AssetCompareDialog({
  items,
  onClose,
}: {
  items: AssetPreviewItem[]
  onClose: () => void
}): React.JSX.Element {
  return (
    <Dialog
      title="图片对比"
      ariaLabel="图片对比"
      maskClosable
      onClose={onClose}
      style={{ width: 'min(1180px, 94vw)', maxWidth: '94vw', height: '82vh', maxHeight: '88vh' }}
      bodyStyle={{ padding: 0, overflow: 'hidden', display: 'flex' }}
      footerStyle={{ padding: '8px 16px' }}
      footer={(
        <div className="asset-compare-foot">
          <span className="muted">左右并排对比；待保存结果只能查看，不能采用或设为默认。</span>
          <Button variant="ghost" onClick={onClose}>退出对比</Button>
        </div>
      )}
    >
      <div className="asset-compare-grid">
        {items.slice(0, COMPARE_LIMIT).map((item) => <ComparePane key={item.key} item={item} />)}
      </div>
    </Dialog>
  )
}
