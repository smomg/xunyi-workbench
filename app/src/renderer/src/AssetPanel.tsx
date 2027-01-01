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
import { useTranslation } from 'react-i18next'
import type {
  AnchorKind,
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
} from '@shared/prompt-draft'
import { buildViewPrompt } from '@shared/view-prompt'
import { EDIT_FIELDS, editFieldOf } from '@shared/doc-fields'
import {
  UNLABELED_VIEW,
  defaultViewKind,
  filterByViewKind,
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
  COMPARE_LIMIT,
  buildAssetPreviewItems,
  canStartCompare,
  clampPreviewIndex,
  pendingPreviewKey,
  pruneComparePick,
  resolvePreviewIndex,
  stepPreviewIndex,
  toggleComparePick,
  versionPreviewKey,
  type AssetPreviewItem,
} from './asset-preview'
import i18n from './i18n'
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

/** 引用类型的显示标签（与后端 relation_type 一一对应，不认别的值） */
function referenceUsageLabel(relationType: string): string {
  if (relationType === 'face') return i18n.t('assets.referenceUsage.face')
  if (relationType === 'body') return i18n.t('assets.referenceUsage.body')
  return i18n.t('assets.referenceUsage.invalid', {
    type: relationType || i18n.t('assets.referenceUsage.empty'),
  })
}

/** 资产类型标签（角色 / 场景 / 道具 / 镜头） */
function typeLabel(assetType: AssetType): string {
  return i18n.t(`assets.types.${assetType}`)
}

/** 视图注册表只提供中文 label；按 kind 映射到当前语言的文案，未知值原样显示。 */
function viewKindText(viewKind: string, assetType: AnchorKind): string {
  const raw = String(viewKind ?? '').trim()
  if (!raw) return viewKindText(defaultViewKind(assetType), assetType)
  const key = `assets.viewKinds.${raw}`
  return i18n.exists(key) ? i18n.t(key) : raw
}

/** 版本标签上的视图名：空串是「未标注」，不冒充默认视图。 */
function viewKindTagText(viewKind: string, assetType: AnchorKind): string {
  const raw = String(viewKind ?? '').trim()
  return raw ? viewKindText(raw, assetType) : i18n.t('assets.viewKinds.unlabeled')
}

/** 业务编号的本地化短称（沿用 zhId 的前缀约定，只做展示）。 */
const ID_PREFIX_KEYS: Record<string, string> = {
  CHAR: 'character',
  CHARACTER: 'character',
  PROP: 'prop',
  SCENE: 'scene',
  EP: 'episode',
  SHOT: 'shot',
  MV: 'version',
  JOB: 'job',
  RES: 'result',
  REF: 'reference',
  REL: 'relation',
  MF: 'media',
  FILE: 'file',
  PKG: 'package',
  BG: 'batch',
  BATCH: 'batch',
  IMG: 'image',
  VID: 'video',
}

function idText(raw: unknown): string {
  const s = String(raw ?? '').trim()
  if (!s) return '—'
  const epShot = /^EP(\d+)_SH(\d+)$/i.exec(s)
  if (epShot) return i18n.t('assets.ids.epShot', { ep: epShot[1], shot: epShot[2] })
  for (const [prefix, key] of Object.entries(ID_PREFIX_KEYS)) {
    if (!s.toUpperCase().startsWith(`${prefix}_`)) continue
    const rest = s.slice(prefix.length + 1)
    if (!/^\d+$/.test(rest)) continue
    return i18n.t(`assets.ids.${key}`, { n: rest.padStart(3, '0') })
  }
  return s
}

function versionText(versionNo: number | undefined): string {
  const n = Number(versionNo ?? 0)
  return n > 0
    ? i18n.t('assets.ids.versionLabel', { n: String(n).padStart(3, '0') })
    : i18n.t('assets.ids.noVersion')
}

/** @shared/status 的中文标签在展示层按当前语言映射，不改源文件。 */
function fileStatusLabel(status: string): string {
  const key = `assets.fileStatus.${status}`
  return i18n.exists(key) ? i18n.t(key) : status
}

function mediaFileStatusLabel(status: string): string {
  const key = `assets.mediaFileStatus.${status}`
  return i18n.exists(key) ? i18n.t(key) : status
}

/** 图片状态内部值仍是中文（业务判断用）；仅展示时映射文案。 */
function imageStatusLabel(status: '候选' | '已采用' | '当前默认'): string {
  if (status === '当前默认') return i18n.t('assets.imageStatus.currentDefault')
  if (status === '已采用') return i18n.t('assets.imageStatus.adopted')
  return i18n.t('assets.imageStatus.candidate')
}

function assetSourceLabel(source: string): string {
  const key = `assets.sources.${source}`
  return i18n.exists(key) ? i18n.t(key) : source
}

/** 删除资产时的引用分类标签（主进程带回中文 label，这里按 kind 映射）。 */
function deleteRefLabel(kind: string, fallback: string): string {
  const key = `assets.deleteAsset.refLabels.${kind}`
  return i18n.exists(key) ? i18n.t(key) : fallback
}

/**
 * asset-preview 是纯逻辑模块（有测试断言中文返回值），不能改源文件；
 * 预览 / 对比展示时在这里按当前语言重新映射。
 */
function previewVersionText(item: AssetPreviewItem): string {
  if (item.kind === 'pending') return i18n.t('assets.image.unsaved')
  return versionText(item.version?.versionNo)
}

function previewSourceText(item: AssetPreviewItem): string {
  if (item.kind === 'pending') return i18n.t('assets.sources.pending')
  return item.version ? assetSourceLabel(item.version.source) : item.sourceText
}

function promptPurposeText(purpose: string | null | undefined): string {
  const v = (purpose ?? '').trim()
  if (!v) return i18n.t('assets.promptPurpose.unlabeled')
  const key = `assets.promptPurpose.${v}`
  return i18n.exists(key) ? i18n.t(key) : v
}

function promptTypeText(promptType: string | null | undefined): string {
  const v = (promptType ?? '').trim()
  if (!v) return i18n.t('assets.promptType.default')
  const key = `assets.promptType.${v.toLowerCase()}`
  return i18n.exists(key) ? i18n.t(key) : v
}

/** doc-fields 的字段中文名：按资产类型 + 字段 key 映射，未知字段原样显示。 */
function editFieldLabel(assetType: AssetType, key: string, fallback: string): string {
  const fieldKey = `assets.edit.fields.${assetType}.${key}`
  return i18n.exists(fieldKey) ? i18n.t(fieldKey) : fallback
}

/** 枚举值显示名（主体类型 / 画面人物）：按字段 key + 枚举值映射。 */
function editOptionLabel(fieldKey: string, value: string, fallback: string): string {
  const key = fieldKey === 'subject_type'
    ? `assets.edit.options.subjectType.${value}`
    : fieldKey === 'contains_person'
      ? `assets.edit.options.containsPerson.${value}`
      : ''
  return key && i18n.exists(key) ? i18n.t(key) : fallback
}

/** 任务栏「资产快捷入口」跳过来时要选中的资产（token 让重复点同一个也生效） */
export interface AssetFocus {
  assetType: AssetType
  assetBizId: string
  token: number
}

/** B-07：设计稿 §5.1 四选项；顺序固定「全部资产 / 角色 / 场景 / 道具」 */
const TYPE_TABS: { type: AssetTab; labelKey: string }[] = [
  { type: 'all', labelKey: 'assets.tabs.all' },
  { type: 'character', labelKey: 'assets.types.character' },
  { type: 'scene', labelKey: 'assets.types.scene' },
  { type: 'prop', labelKey: 'assets.types.prop' },
]

/** 新建资产只能选三类（「全部」不是实体类型） */
const CREATE_TABS = TYPE_TABS.filter(
  (t): t is { type: AssetKindTab; labelKey: string } => t.type !== 'all',
)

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
const PROFILE_FIELDS: Record<AssetKindTab, { key: string; labelKey: string }[]> = {
  character: [
    { key: 'subject_type', labelKey: 'assets.profileFields.subjectType' },
    { key: 'appearance', labelKey: 'assets.profileFields.appearance' },
    { key: 'clothing', labelKey: 'assets.profileFields.clothing' },
    { key: 'visual_prompt', labelKey: 'assets.profileFields.visualPrompt' },
  ],
  scene: [
    { key: 'description', labelKey: 'assets.profileFields.environment' },
    { key: 'location_type', labelKey: 'assets.profileFields.locationType' },
    { key: 'fixed_elements', labelKey: 'assets.profileFields.fixedElements' },
    { key: 'visual_prompt', labelKey: 'assets.profileFields.visualPrompt' },
  ],
  prop: [
    { key: 'description', labelKey: 'assets.profileFields.appearanceDescription' },
    { key: 'special_features', labelKey: 'assets.profileFields.specialFeatures' },
    { key: 'visual_prompt', labelKey: 'assets.profileFields.visualPrompt' },
    { key: 'contains_person', labelKey: 'assets.profileFields.containsPerson' },
  ],
}

/** 资料字段的展示值：空 → ''（调用方显示「（未填写）」）；JSON 数组按指定分隔符拼接（默认「、」） */
function profileValueText(v: string | number | null | undefined, separator = '、'): string {
  if (v === null || v === undefined) return ''
  const s = String(v).trim()
  if (!s) return ''
  if (s.startsWith('[')) {
    try {
      const parsed = JSON.parse(s) as unknown
      if (Array.isArray(parsed)) return parsed.map((x) => String(x)).join(separator)
    } catch { /* 不是合法 JSON：原样显示 */ }
  }
  return s
}

/** B-12 编辑弹窗回填：列表列（别名 / 固定元素）按当前语言的分隔符便于人改，保存时 doc.update 会转回 JSON */
function editValueText(v: string | number | null | undefined): string {
  return profileValueText(v, i18n.t('assets.listSeparator'))
}

/** 提示词预览：前 2 行；超出时末尾补「…」 */
function promptPreview(text: string, maxLines = 2): string {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
  const head = lines.slice(0, maxLines).join('\n')
  return lines.length > maxLines ? `${head}\n…` : head
}

  const FILTERS: { key: FilterKey; labelKey: string }[] = [
    { key: 'hasImage', labelKey: 'assets.filters.hasImage' },
    { key: 'noImage', labelKey: 'assets.filters.noImage' },
    { key: 'failed', labelKey: 'assets.filters.failed' },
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
  if (a.versionCount === 0) return i18n.t('assets.summary.noImages')
  const parts: string[] = []
  if (a.pendingCount > 0) parts.push(i18n.t('assets.summary.pending', { count: a.pendingCount }))
  if (a.adoptedCount > 0) parts.push(i18n.t('assets.summary.adopted', { count: a.adoptedCount }))
  if (parts.length === 0) parts.push(i18n.t('assets.summary.hasImages'))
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
  }, i18n.language)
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
  const { t } = useTranslation()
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
    t('assets.unsavedLabel'),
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
    ? t('assets.viewKinds.all')
    : viewFilter === UNLABELED_VIEW
      ? t('assets.viewKinds.unlabeled')
      : viewKindTagText(viewFilter, assetKindOf(activeDetail.assetType))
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
      setNotice(t('assets.notices.compareChanged'))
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
      setError(t('assets.errors.referencePropOnly'))
      return
    }
    if (!draft.characterBizId) {
      setError(t('assets.errors.referencePickCharacter'))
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
        ? t('assets.notices.referenceCreated', { id: res.relationBizId })
        : t('assets.notices.referenceUpdated', { id: res.relationBizId }))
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
      setNotice(t('assets.notices.referenceRemoved', { id: row.relationBizId }))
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
    setNotice(t('assets.notices.batchModeEntered'))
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
      setError(t('assets.errors.batchNothingPicked'))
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
          if (!detail) throw lastError ?? new Error(t('assets.errors.assetDetailReadFailed'))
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
          }, i18n.language)
          : null
        const profilePrompt = buildAssetPromptDraft({
          assetName: detail.name || a.name,
          assetType: kind,
          description: String(detail.fields[DESCR_FIELD[kind]] ?? ''),
          visualPrompt: detail.fields.visual_prompt == null
            ? null
            : String(detail.fields.visual_prompt),
          projectVisualStyle: detail.projectVisualStyle,
        }, i18n.language)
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
      setBatchError(t('assets.notices.batchDetailFailed', {
        names: failed.map(([, info]) => info.name).join(t('assets.listSeparator')),
      }))
      }
      if (available.length === 0) {
        setBatchError(t('assets.errors.batchNoImageService'))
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
      setBatchError(t('assets.notices.batchDetailFailed', {
        names: failedDetails.map((a) => a.name).join(t('assets.listSeparator')),
      }))
      return
    }
    for (const a of picked) {
      const key = batchAssetKey(a)
      if (!(key in batchPromptEdits)) continue
      const value = (batchPromptEdits[key] ?? '').trim()
      if (!value) {
        setBatchError(t('assets.errors.promptEmpty'))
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
        setBatchError(t('assets.errors.mustBeNumber', { label }))
        return NaN
      }
      return n
    }
    const seedValue = advancedNumber(t('assets.batch.fields.seed'), batchSeedText)
    const styleStrengthValue = advancedNumber(t('assets.batch.fields.styleStrength'), batchStyleStrengthText)
    const referenceWeightValue = advancedNumber(t('assets.batch.fields.referenceWeight'), batchReferenceWeightText)
    if ([seedValue, styleStrengthValue, referenceWeightValue].some((v) => Number.isNaN(v))) return
    if (seedValue !== undefined && (!Number.isInteger(seedValue) || seedValue < 0)) {
      setBatchError(t('assets.errors.seedNonNegative'))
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
        t('assets.notices.batchSubmitted', {
          jobs: res.jobs.length,
          assets: picked.length,
          images: totalExpected,
          batch: res.batchGroupId,
        })
        + (skipped.length > 0 ? t('assets.notices.batchSkipped', { count: skipped.length }) : ''),
      )
      if (skipped.length > 0) {
        setError(t('assets.notices.batchSkippedAssets', {
          list: skipped.map((s) => t('assets.notices.itemWithReasonParens', {
            item: s.assetBizId,
            reason: s.reason,
          })).join(t('assets.semicolonSeparator')),
        }))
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
        ? t('assets.notices.pendingAlreadySaved', { id: saved.versionBizId })
        : t('assets.notices.pendingSaved', { id: saved.versionBizId }))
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
          failed.push(t('assets.notices.itemWithReason', { item: p.resultBizId, reason: errText(e) }))
        }
      }
      const parts = [t('assets.notices.savedCount', { count: savedCount })]
      if (reusedCount > 0) parts.push(t('assets.notices.reusedCount', { count: reusedCount }))
      if (failed.length > 0) parts.push(t('assets.notices.failedCount', { count: failed.length }))
      parts.push(t('assets.notices.savedAsCandidateNote'))
      setNotice(parts.join(' · '))
      if (failed.length > 0) setError(failed.join(t('assets.semicolonSeparator')))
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
              failed.push(t('assets.notices.itemWithReason', {
                item: `${a.name}/${p.resultBizId}`,
                reason: errText(e),
              }))
            }
          }
        } catch (e) {
          failed.push(t('assets.notices.itemWithReason', { item: a.name, reason: errText(e) }))
        }
      }
      const parts = [t('assets.notices.categorySaveSaved', { count: savedCount })]
      if (reusedCount > 0) parts.push(t('assets.notices.reusedCount', { count: reusedCount }))
      if (failed.length > 0) parts.push(t('assets.notices.failedCount', { count: failed.length }))
      parts.push(t('assets.notices.savedAsCandidateNote'))
      setNotice(parts.join(' · '))
      if (failed.length > 0) setError(failed.join(t('assets.semicolonSeparator')))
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
        title: t('assets.relink.dialogTitle'),
        multi: false,
      })
      if (picked.unsupported) {
        setError(t('assets.errors.relinkUnsupported'))
        return
      }
      if (picked.canceled || picked.files.length === 0) {
        setNotice(t('assets.notices.relinkCancelled'))
        return
      }
      const res = await window.api.cmd('mediaLibrary.relink', {
        projectPath: r,
        fileBizId: v.mediaFileBizId,
        newPath: picked.files[0]!,
      })
      if (!res.ok) {
        setError(res.message ?? t('assets.errors.relinkFailed'))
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
      setNotice(t('assets.notices.relinkSucceeded'))
      await refresh()
    } catch (e) {
      setError(t('assets.notices.relinkFailedWithError', { error: errText(e) }))
    } finally {
      setBusy(null)
    }
  }

  /** 导入结果 → 摘要（按钮导入与拖拽导入共用同一套文案） */
  function reportImport(r: AssetImportResult): void {
    const parts = [t('assets.notices.importedCount', { count: r.imported })]
    if (r.skipped > 0) parts.push(t('assets.notices.importSkipped', { count: r.skipped }))
    if (r.rejected.length > 0) parts.push(t('assets.notices.importRejectedCount', { count: r.rejected.length }))
    parts.push(t('assets.notices.importCandidateNote'))
    setNotice(parts.join(' · '))
    if (r.rejected.length > 0) {
      setError(r.rejected.slice(0, 3).map((x) => t('assets.notices.itemWithReason', {
        item: x.file,
        reason: x.reason,
      })).join(t('assets.semicolonSeparator')))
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
        setNotice(t('assets.notices.importCancelled'))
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
      setError(t('assets.errors.pickAssetFirst'))
      return
    }
    if (paths.length === 0) {
      setError(t('assets.errors.dropPathUnavailable'))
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
        setNotice(t('assets.notices.importCancelled'))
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
      setError(t('assets.errors.dropPathUnavailable'))
      return
    }
    if (paths.length < all.length) {
      setNotice(t('assets.notices.dropSomePathsSkipped', { count: all.length - paths.length }))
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
        setNotice(t('assets.notices.voiceImportCancelled'))
        return
      }
      setVoice(r)
      setVoiceAudio(null)
      setNotice(voice
        ? t('assets.notices.voiceReplaced', { name: r.originalName })
        : t('assets.notices.voiceSet', { name: r.originalName }))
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
      setNotice(r.removed ? t('assets.notices.voiceRemoved') : t('assets.notices.voiceNone'))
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
      setError(t('assets.notices.voicePlayFailed', { error: errText(e) }))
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
      setNotice(profile?.description
        ? t('assets.notices.voiceProfileSaved')
        : t('assets.notices.voiceProfileCleared'))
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
        setError(t('assets.notices.adoptBlockedAll', {
          ids: blocked.join(t('assets.listSeparator')),
        }))
        setDialog(null)
        return
      }
      if (send.length === 1) {
        await window.api.cmd('asset.adopt', { root: root.trim(), versionBizId: send[0] })
        setNotice(t('assets.notices.adoptedOne', { id: send[0] }))
      } else {
        const r = await window.api.cmd('asset.adoptBatch', {
          root: root.trim(),
          versionBizIds: send,
        })
        const parts = [t('assets.notices.adoptedCount', { count: r.adopted })]
        if (r.alreadyAdopted > 0) parts.push(t('assets.notices.alreadyAdoptedCount', { count: r.alreadyAdopted }))
        if (r.skipped.length + blocked.length > 0) {
          parts.push(t('assets.notices.skippedCount', { count: r.skipped.length + blocked.length }))
        }
        parts.push(t('assets.notices.notSetDefaultNote'))
        setNotice(parts.join(' · '))
        const reasons = [
          ...r.skipped.map((s) => t('assets.notices.itemWithReason', {
            item: s.versionBizId,
            reason: s.reason,
          })),
          ...blocked.map((id) => t('assets.notices.itemWithReason', {
            item: id,
            reason: t('assets.notices.fileUnreadableReason'),
          })),
        ]
        if (reasons.length > 0) setError(reasons.join(t('assets.semicolonSeparator')))
      }
      if (blocked.length > 0) {
        setError((prev) => [
          prev,
          t('assets.notices.blockedNotAdopted', {
            ids: blocked.join(t('assets.listSeparator')),
          }),
        ].filter(Boolean).join(t('assets.semicolonSeparator')))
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
      setNotice(t('assets.notices.defaultSet', { id: v.bizId }))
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
        ? t('assets.notices.defaultCleared', { id: v.bizId })
        : t('assets.notices.defaultNotCurrent', { id: v.bizId }))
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
      setNotice(t('assets.notices.versionDeleted', { id: v.bizId }))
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
        setError(r.message ?? t('assets.errors.assetDeleteReferenced'))
        return
      }
      setDialog(null)
      setDeleteRefs(null)
      setSelected(null)
      setDetail(null)
      setDetailState('idle')
      setChecked([])
      setNotice(r.message ?? t('assets.notices.assetDeleted'))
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
    if (!r) { setError(t('assets.errors.pickProjectFirst')); return }
    const name = createName.trim()
    if (!name) { setError(t('assets.errors.assetNameRequired')); return }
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
      setNotice(t('assets.notices.assetCreated', {
        type: typeLabel(createType),
        id: created.bizId,
      }))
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
    if (!name) { setError(t('assets.errors.assetNameRequired')); return }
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
      setNotice(t('assets.notices.assetProfileSaved'))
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
      setNotice(t('assets.notices.compareNeedTwo', { count: COMPARE_LIMIT }))
      return
    }
    setCompareMode(true)
    setComparePick([])
    setError(null)
    setNotice(t('assets.notices.compareModeEntered', { count: COMPARE_LIMIT }))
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
      setNotice(t('assets.notices.compareLimitReached', { count: COMPARE_LIMIT }))
      return
    }
    setComparePick(next)
  }

  function startCompare(keys: readonly string[]): void {
    if (!canStartCompare(keys)) {
      setNotice(t('assets.notices.compareNeedSelected', { count: COMPARE_LIMIT }))
      return
    }
    const [first, second] = keys
    if (!first || !second) return
    setDialog({ kind: 'compare', keys: [first, second] })
  }

  /** 预览里点「对比」：收起预览、进入对比模式，并把当前这张先选上 */
  function startCompareFromPreview(item: AssetPreviewItem): void {
    if (previewItems.length < COMPARE_LIMIT) {
      setNotice(t('assets.notices.compareNeedTwo', { count: COMPARE_LIMIT }))
      return
    }
    setDialog(null)
    setCompareMode(true)
    setComparePick([item.key])
    setNotice(t('assets.notices.comparePickedOne'))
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
      setError(t('assets.errors.copyFailed'))
      return
    }
    setCopiedPrompt(p.bizId)
    setNotice(t('assets.notices.promptCopied', { id: p.bizId }))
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
      }, i18n.language).prompt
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
      }, i18n.language).prompt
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
        title={t('assets.title')}
        subtitle={t('assets.subtitle')}
      />

      <div className="asset-tabbar" role="tablist" aria-label={t('assets.aria.assetTypes')}>
        {TYPE_TABS.map((tabItem) => (
          <button
            key={tabItem.type}
            role="tab"
            aria-selected={tab === tabItem.type}
            className={`asset-tab${tab === tabItem.type ? ' on' : ''}`}
            onClick={() => pickTab(tabItem.type)}
          >
            {t(tabItem.labelKey)}
            <span className="asset-tab-count">{typeCounts[tabItem.type]}</span>
          </button>
        ))}
        <div className="asset-tabbar-actions">
            <>
              {onBack && (
                <button
                  className="asset-btn-104"
                  onClick={onBack}
                  title={t('assets.actions.backTitle')}
                >
                  {t('assets.actions.back')}
                </button>
              )}
              {batchMode ? (
                <button
                  className="asset-btn-104"
                  onClick={exitBatchMode}
                  disabled={working}
                  title={t('assets.actions.exitMultiTitle')}
                >
                  {t('assets.actions.exitMulti')}
                </button>
              ) : (
                <button
                  className="asset-btn-104"
                  onClick={enterBatchMode}
                  disabled={!hasRoot || working}
                  title={t('assets.actions.enterMultiTitle')}
                >
                  {t('assets.actions.multi')}
                </button>
              )}
              <button
                className="asset-btn-104"
                onClick={() => void openBatchGenerate()}
                disabled={!hasRoot || working || batchPicked.length === 0}
                title={batchPicked.length === 0
                  ? t('assets.actions.batchGenDisabledTitle')
                  : t('assets.actions.batchGenTitle', { count: batchPicked.length })}
              >
                {batchPicked.length > 0
                  ? t('assets.actions.batchGenWithCount', { count: batchPicked.length })
                  : t('assets.actions.batchGen')}
              </button>
                <button
                  className="asset-btn-104"
                onClick={() => openCreateAsset()}
                disabled={!hasRoot}
              >
                {t('assets.actions.newAsset')}
              </button>
              <Tooltip content={t('assets.actions.refreshTooltip')}>
                <button
                  className="asset-btn-36"
                  onClick={() => void refresh()}
                  disabled={!hasRoot || working}
                  aria-label={t('assets.actions.refreshAria')}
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
        <section className="asset-panel asset-left" aria-label={t('assets.aria.assetList')}>
          <input
            className="asset-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('assets.search.placeholder')}
            aria-label={t('assets.search.aria')}
          />

          <div className="asset-filterbar" role="group" aria-label={t('assets.aria.filters')}>
            {FILTERS.map((f) => (
              <button
                key={f.key}
                className={`asset-filter${filter === f.key ? ' on' : ''}`}
                onClick={() => setFilter(filter === f.key ? 'all' : f.key)}
                aria-pressed={filter === f.key}
              >
                {t(f.labelKey)}
              </button>
            ))}
            <Button
              size="sm"
              variant="secondary"
              className="asset-filter-save"
              disabled={!hasRoot || busy !== null || categoryAssets.length === 0}
              loading={busy === 'saveCategoryAll'}
              title={t('assets.actions.saveCategoryTitle', {
                type: tab === 'all' ? t('assets.tabs.all') : typeLabel(tab),
              })}
              onClick={() => void saveCategoryPendingResults()}
            >
              {t('assets.actions.saveAll')}
            </Button>
          </div>

          {!hasRoot && <p className="asset-empty">{t('assets.empty.pickProject')}</p>}

          {hasRoot && listState === 'loading' && (
            <p className="asset-empty">{t('assets.empty.loadingAssets')}</p>
          )}

          {hasRoot && listState === 'error' && (
            <ErrorBlock
              title={t('assets.errors.listLoadTitle')}
              description={listError ?? t('assets.errors.listLoadDescription')}
              action={<Button variant="ghost" onClick={() => void loadAssets()}>{t('common.retry')}</Button>}
            />
          )}

          {hasRoot && listState === 'ready' && assets.length === 0 && (
            <EmptyState
              title={t('assets.empty.noAssetsTitle')}
              description={t('assets.empty.noAssetsDescription')}
              action={(
                <div className="row-actions">
                  {onOpenDocs && (
                    <Button variant="ghost" onClick={() => onOpenDocs()}>{t('assets.empty.goDocs')}</Button>
                  )}
                  <Button variant="primary" onClick={() => openCreateAsset()}>
                    {t('assets.actions.newAsset')}
                  </Button>
                </div>
              )}
            />
          )}

          {hasRoot && listState === 'ready' && assets.length > 0 && visible.length === 0 && (
            <EmptyState title={t('assets.empty.noMatchTitle')} description={t('assets.empty.noMatchDescription')} />
          )}

          <div className="asset-list" role="list">
            {batchMode && (
              <div className="asset-batchbar" role="group" aria-label={t('assets.aria.batchBar')}>
                <span>{t('assets.batch.pickedCount', { count: batchPicked.length })}</span>
                <button
                  className="ghost asset-mini"
                  onClick={() => setBatchPicked(visible.filter((a) => a.assetType !== 'shot').map(batchAssetKey))}
                  disabled={visible.length === 0}
                >
                  {t('assets.batch.selectAll')}
                </button>
                <button
                  className="ghost asset-mini"
                  onClick={() => setBatchPicked([])}
                  disabled={batchPicked.length === 0}
                >
                  {t('assets.batch.clear')}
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
                      aria-label={t('assets.batch.pickAssetAria', { name: a.name })}
                    />
                  )}
                  <button
                    role="listitem"
                    className={`asset-item${isSel ? ' on' : ''}${isPicked ? ' picked' : ''}`}
                    onClick={() => {
                      if (batchMode) toggleBatchPick(a)
                      else pickAsset(a)
                    }}
                   title={`${a.name} · ${idText(a.assetBizId)}`}
                  >
                    <span className="asset-item-thumb">
                      {cover
                        ? <img src={cover} alt={a.name} />
                        : coverFailed
                          ? <span className="asset-thumb-fail">{t('assets.image.unreadable')}</span>
                          : <span className="asset-thumb-ph">{t('assets.image.noDefault')}</span>}
                    </span>
                    <span className="asset-item-main">
                      <span className="asset-item-name">
                        {a.name}
                        {tab === 'all' && <em className="asset-item-type">{typeLabel(a.assetType)}</em>}
                      </span>
                  <span className="asset-item-id">{idText(a.assetBizId)}</span>
                        <span className="asset-item-status">
                          <span className="asset-item-status-text">
                            {summaryOf(a)}
                            {a.defaultVersion && <em className="asset-item-default">{t('assets.image.defaultSet')}</em>}
                          </span>
                          {a.generationFailed && <span className="asset-item-fail">{t('assets.image.generationFailed')}</span>}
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
                      {t('assets.actions.details')}
                    </Button>
                  )}
                </div>
              )
            })}
          </div>
        </section>

        <PanelSplitter
          label={t('assets.aria.resizeLeft')}
          side="left"
          width={leftWidth}
          spec={LEFT_SPEC}
          onChange={setLeftWidth}
        />

        {batchOpen ? (
          <section className="asset-panel asset-batch-workspace" aria-label={t('assets.aria.batchWorkspace')}>
            <header className="asset-batch-head">
              <div>
                <h2>{t('assets.batch.title')}</h2>
                <p className="muted">
                  {t('assets.batch.subtitle')}
                  {' · '}{t('assets.batch.summary', { assets: batchPickedAssets.length, tasks: batchTotalCount })}
                </p>
              </div>
              <div className="row-actions">
                <Button
                  variant="ghost"
                  disabled={batchBusy}
                  onClick={requestCloseBatch}
                >
                  {t('common.cancel')}
                </Button>
                <Button
                  variant="primary"
                  loading={batchBusy}
                  onClick={() => void submitBatchGenerate()}
                  disabled={batchBusy || batchState !== 'ready' || batchPickedAssets.length === 0}
                >
                  {batchBusy ? t('assets.batch.submitting') : t('assets.batch.generateTasks', { count: batchTotalCount })}
                </Button>
                <Button
                  variant="ghost"
                  disabled={batchBusy}
                  onClick={requestCloseBatch}
                >
                  {t('assets.batch.backToWorkspace')}
                </Button>
              </div>
            </header>

            {batchState === 'loading' && <p className="muted">{t('assets.batch.loading')}</p>}
            {batchState === 'error' && <p className="asset-error" role="alert">{batchError}</p>}
            {batchState === 'ready' && batchError && <p className="asset-error" role="alert">{batchError}</p>}

            {batchState === 'ready' && (
              <>
                  <div className="asset-batch-form">
                      {batchViewKinds.map((kind) => (
                        <label
                          key={kind}
                          className="asset-batch-field"
                          title={t('assets.batch.kindViewTitle', { type: typeLabel(kind) })}
                        >
                          <span>{t('assets.batch.kindViewLabel', { type: typeLabel(kind) })}</span>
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
                            <option value="">{t('assets.batch.defaultByType')}</option>
                            {viewsFor(kind).map((v) => (
                              <option key={v.kind} value={v.kind}>{viewKindText(v.kind, kind)}</option>
                            ))}
                          </select>
                        </label>
                      ))}
                    <label className="asset-batch-field">
                    <span>{t('assets.batch.defaultCount')}</span>
                    <select value={batchCount} onChange={(e) => setBatchCount(Number(e.target.value))}>
                      {[1, 2, 4].map((c) => <option key={c} value={c}>{t('assets.batch.countOption', { count: c })}</option>)}
                    </select>
                  </label>
                  <label className="asset-batch-field">
                    <span>{t('assets.batch.imageModel')}</span>
                    <select value={batchModelKey} onChange={(e) => {
                      setBatchModelKey(e.target.value)
                      setBatchAspect('')
                      setBatchSize('')
                    }}>
                      <option value="">
                        {batchModels.length > 0
                          ? t('assets.batch.defaultModel', {
                            provider: batchModels[0]!.providerName,
                            model: batchModels[0]!.modelId,
                          })
                          : t('assets.batch.defaultModelUnconfigured')}
                      </option>
                      {batchModels.map((m) => (
                        <option key={`${m.providerId}::${m.modelId}`} value={`${m.providerId}::${m.modelId}`}>
                          {m.providerName} · {m.modelId}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="asset-batch-field">
                    <span>{t('assets.batch.aspect')}</span>
                    <select value={batchAspect} onChange={(e) => setBatchAspect(e.target.value)}>
                      <option value="">{t('assets.batch.aspectAuto')}</option>
                      {(batchSelectedModel?.aspectRatios ?? []).map((r) => (
                        <option key={r} value={r}>{r}</option>
                      ))}
                    </select>
                  </label>
                  <label className="asset-batch-field">
                    <span>{t('assets.batch.size')}</span>
                    <select value={batchSize} onChange={(e) => setBatchSize(e.target.value)}>
                      <option value="">{t('assets.batch.sizeAuto')}</option>
                      {(batchSelectedModel?.sizes ?? []).map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </label>
                  <label className="asset-batch-field">
                    <span>{t('assets.batch.source')}</span>
                    <select
                      value={batchSource}
                      onChange={(e) => setBatchSource(e.target.value as PromptSource)}
                    >
                      <option value="anchorPrompt">{t('assets.batch.sourceAnchor')}</option>
                      <option value="assetProfile">{t('assets.batch.sourceProfile')}</option>
                    </select>
                  </label>
                </div>

                <div className="asset-batch-workspace-body">
                  <aside className="asset-batch-queue" aria-label={t('assets.batch.queueAria')}>
                    <div className="asset-batch-queue-head">
                      <span>{t('assets.batch.queueCount', { count: batchPickedAssets.length })}</span>
                      {batchFocusAsset && (
                        <span className="asset-batch-queue-status">
                          {t('assets.batch.queueStatus', {
                            adopted: batchFocusInfo?.imageVersions.filter((v) => String(v.reviewStatus) === 'adopted').length ?? 0,
                            candidates: batchFocusInfo?.imageVersions.filter((v) => String(v.reviewStatus) === 'candidate').length ?? 0,
                            view: batchFocusInfo?.viewCounts?.[batchFocusView]
                              ? t('assets.batch.viewCountNote', { count: batchFocusInfo.viewCounts[batchFocusView] })
                              : '',
                          })}
                        </span>
                      )}
                    </div>
                    {batchPickedAssets.length === 0 && (
                      <p className="asset-empty">{t('assets.batch.queueEmpty')}</p>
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
                                ? <span className="asset-thumb-fail">{t('assets.image.unreadable')}</span>
                                : <span className="asset-thumb-ph">{t('assets.image.noDefault')}</span>}
                          </span>
                          <span className="asset-batch-queue-main">
                            <span className="asset-batch-name">
                              <em className="asset-item-type">{typeLabel(a.assetType)}</em>
                              {info?.name ?? a.name}
                            </span>
                            <span className="muted">
                                {batchViewForAsset(a)
                                  ? viewKindText(batchViewForAsset(a), assetKindOf(a.assetType))
                                  : t('assets.batch.defaultView')}
                              {' · '}{t('assets.batch.imagesCount', { count })}
                            </span>
                            <span className="muted">
                              {custom ? t('assets.batch.promptEdited') : t('assets.batch.promptAuto')}
                              {refs.length > 0 ? ` · ${t('assets.batch.referenceCount', { count: refs.length })}` : ''}
                            </span>
                          </span>
                        </button>
                      )
                    })}
                  </aside>

                  <div className="asset-batch-editor" aria-label={t('assets.batch.editorAria')}>
                    {!batchFocusAsset ? (
                      <p className="asset-empty">{t('assets.batch.editorEmpty')}</p>
                    ) : (
                      <>
                        <header className="asset-batch-editor-head">
                          <div className="asset-batch-editor-title">
                            <strong>{batchFocusInfo?.name ?? batchFocusAsset.name}</strong>
                            <span className="asset-meta">
                        {typeLabel(batchFocusAsset.assetType)} · {idText(batchFocusAsset.assetBizId)}
                            </span>
                          </div>
                          <div className="asset-batch-editor-controls">
                            <label className="asset-batch-field">
                              <span>{t('assets.batch.targetView')}</span>
                              <select
                                      value={batchViews[batchFocusKey] ?? batchKindViews[batchFocusKind]}
                                onChange={(e) => setBatchViews((prev) => ({
                                  ...prev,
                                  [batchFocusKey]: e.target.value,
                                }))}
                              >
                                <option value="">{t('assets.batch.defaultWithView', { view: viewKindText('', batchFocusKind) })}</option>
                                {viewsFor(batchFocusKind).map((v) => (
                                  <option key={v.kind} value={v.kind}>
                                    {viewKindText(v.kind, batchFocusKind)}
                                    {(batchFocusInfo?.viewCounts?.[v.kind] ?? 0) > 0
                                      ? t('assets.batch.viewCount', { count: batchFocusInfo?.viewCounts?.[v.kind] ?? 0 })
                                      : ''}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="asset-batch-field">
                              <span>{t('assets.batch.assetCount')}</span>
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
                                {[1, 2, 4].map((c) => <option key={c} value={c}>{t('assets.batch.countOption', { count: c })}</option>)}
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
                              {t('assets.batch.importImages')}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => {
                                pickAsset(batchFocusAsset)
                                setRightOpen(true)
                              }}
                            >
                              {t('assets.batch.viewDetails')}
                            </Button>
                          </div>
                        </header>

                        <div className="asset-batch-lower">
                          <div className="asset-batch-prompt-col">
                          <div className="asset-batch-prompt-section">
                            <div className="asset-batch-prompt-head">
                              <span>{t('assets.batch.promptHead')}</span>
                            </div>
                            <label className="asset-batch-field">
                            <span>{t('assets.batch.promptLabel')}</span>
                              <textarea
                                  ref={batchPromptTextareaRef}
                                  rows={2}
                                  value={batchFocusPrompt}
                                onChange={(e) => setBatchPromptEdits((prev) => ({
                                  ...prev,
                                  [batchFocusKey]: e.target.value,
                                }))}
                                placeholder={t('assets.batch.promptPlaceholder')}
                              />
                            </label>
                            <div className="asset-batch-preview">
                              <span>{t('assets.batch.previewLabel')}</span>
                              <pre>{batchFocusFinalPrompt || t('assets.batch.previewEmpty')}</pre>
                            </div>
                          </div>
                          <div className="asset-batch-advanced">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setBatchAdvancedOpen((v) => !v)}
                            >
                              {t('assets.batch.advanced')} {batchAdvancedOpen ? t('assets.batch.collapse') : t('assets.batch.expand')}
                            </Button>
                            {batchAdvancedOpen && !batchHasAdvancedFields && (
                              <p className="muted asset-batch-advanced-empty">
                                {t('assets.batch.noAdvanced')}
                              </p>
                            )}
                            {batchAdvancedOpen && (
                              <div className="asset-batch-advanced-grid">
                                {(batchSelectedModel?.resolutions ?? []).length > 0 && (
                                  <label className="asset-batch-field">
                                    <span>{t('assets.batch.resolution')}</span>
                                    <select
                                      value={batchResolution}
                                      onChange={(e) => setBatchResolution(e.target.value)}
                                    >
                                      <option value="">{t('assets.batch.modelDefault')}</option>
                                      {(batchSelectedModel?.resolutions ?? []).map((r) => (
                                        <option key={r} value={r}>{r}</option>
                                      ))}
                                    </select>
                                  </label>
                                )}
                                {batchSelectedModel?.supportsNegativePrompt && (
                                  <label className="asset-batch-field asset-batch-advanced-wide">
                                    <span>{t('assets.batch.negativePrompt')}</span>
                                    <textarea
                                      rows={2}
                                      value={batchNegativePrompt}
                                      onChange={(e) => setBatchNegativePrompt(e.target.value)}
                                      placeholder={t('assets.batch.negativePlaceholder')}
                                    />
                                  </label>
                                )}
                                {(batchSelectedModel?.qualityLevels ?? []).length > 0 && (
                                  <label className="asset-batch-field">
                                    <span>{t('assets.batch.quality')}</span>
                                    <select value={batchQuality} onChange={(e) => setBatchQuality(e.target.value)}>
                                      <option value="">{t('assets.batch.modelDefault')}</option>
                                      {(batchSelectedModel?.qualityLevels ?? []).map((q) => (
                                        <option key={q} value={q}>{q}</option>
                                      ))}
                                    </select>
                                  </label>
                                )}
                                {batchSelectedModel?.supportsSeed && (
                                  <label className="asset-batch-field">
                                    <span>{t('assets.batch.seed')}</span>
                                    <input
                                      type="number"
                                      min={0}
                                      value={batchSeedText}
                                      onChange={(e) => setBatchSeedText(e.target.value)}
                                      placeholder={t('assets.batch.seedPlaceholder')}
                                    />
                                  </label>
                                )}
                                {batchSelectedModel?.supportsStyleStrength && (
                                  <label className="asset-batch-field">
                                    <span>{t('assets.batch.styleStrength')}</span>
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
                                    <span>{t('assets.batch.referenceWeight')}</span>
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
                                    <span>{t('assets.batch.outputFormat')}</span>
                                    <select
                                      value={batchOutputFormat}
                                      onChange={(e) => setBatchOutputFormat(e.target.value)}
                                    >
                                      <option value="">{t('assets.batch.modelDefault')}</option>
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
                                <div className="asset-batch-auto-refs" aria-label={t('assets.batch.autoRefs')}>
                                  <div className="asset-batch-auto-refs-head">
                                    {t('assets.batch.autoRefs')}{batchAutoReferences.length > 0 ? t('assets.batch.autoRefsCount', { count: batchAutoReferences.length }) : ''}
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
                                          {idText(r.image.versionBizId)} · {viewKindText(r.image.viewKind, 'character')}
                                        </span>
                                      </span>
                                    </div>
                                  ))}
                                  {batchAutoReferencesMissing.map((r) => (
                                    <p className="asset-batch-auto-missing" key={r.relationBizId}>
                                        {t('assets.batch.autoRefMissing', { name: r.target.name })}
                                    </p>
                                  ))}
                                </div>
                              )}

                          </div>

                          <div className="asset-batch-side-col">
                          <div className="asset-batch-refs">
                            <div className="asset-batch-refs-head">
                              <span>{t('assets.batch.refs', { count: batchSelectedModel?.maxReferenceImages ?? 4 })}</span>
                              <div className="row-actions">
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={!batchFocusAsset}
                                  onClick={() => openBatchLibrary()}
                                >
                                  {t('assets.batch.library')}
                                </Button>
                                {batchRefs[batchFocusKey] && batchRefs[batchFocusKey]!.length > 0 && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => setBatchRefs((prev) => ({ ...prev, [batchFocusKey]: [] }))}
                                  >
                                    {t('assets.batch.clearRefs')}
                                  </Button>
                                )}
                              </div>
                              </div>
                              {batchFocusVersions.length === 0 && batchFocusLibraryRefs.length === 0 ? (
                                  batchFocusReferences.length === 0
                                    ? <p className="muted">{t('assets.batch.noImages')}</p>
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
                                          {viewKindText(v.viewKind, batchFocusKind)} · {String(v.reviewStatus)}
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
                                      <span className="muted">{t('assets.batch.library')}</span>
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
          aria-label={t('assets.aria.imageWorkspace')}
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
              {t('assets.dropHint')}
            </div>
          )}
          {!selected && (
            <div className="asset-empty asset-empty-center">
              {listState === 'error' ? (
                <>
                  <strong>{t('assets.errors.dataUnavailable')}</strong>
                  {listError && <span className="muted">{listError}</span>}
                  <button className="ghost" onClick={() => void loadAssets()}>{t('common.retry')}</button>
                </>
              ) : (
                <>
                  <strong>
                    {listState === 'loading'
                      ? t('assets.empty.loadingAssets')
                      : assets.length === 0
                        ? t('assets.empty.noAssetsTitle')
                        : t('assets.empty.pickFromLeft')}
                  </strong>
                  <span className="muted">{t('assets.empty.middleHint')}</span>
                </>
              )}
            </div>
          )}

          {selected && (detailState === 'loading' || detailState === 'idle') && (
            <div className="asset-empty asset-empty-center">{t('assets.empty.loadingAssetImages')}</div>
          )}

          {selected && detailState === 'error' && (
            <div className="asset-empty asset-empty-center">
              <strong>{t('assets.errors.dataUnavailable')}</strong>
              {detailError && <span className="muted">{detailError}</span>}
              <button className="ghost" onClick={() => void loadDetail(selected)}>{t('common.retry')}</button>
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
                        title={t('assets.actions.genWithContextTitle')}
                      >
                        {t('assets.actions.generateImage')}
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
                        title={t('assets.actions.importTitle')}
                      >
                        {t('assets.actions.importImages')}
                      </button>
                      {compareMode && (
                        <button
                          className="primary"
                          disabled={!canStartCompare(comparePick)}
                          onClick={() => startCompare(comparePick)}
                          title={canStartCompare(comparePick)
                            ? t('assets.compare.viewSelectedTitle')
                            : t('assets.compare.needMore', { count: COMPARE_LIMIT - comparePick.length })}
                        >
                          {canStartCompare(comparePick)
                            ? t('assets.compare.startWithCount', { count: COMPARE_LIMIT })
                            : t('assets.compare.start')}
                        </button>
                      )}
                      <button
                        className="ghost"
                        onClick={() => { if (compareMode) exitCompareMode(); else enterCompareMode() }}
                        disabled={working || (!compareMode && previewItems.length < COMPARE_LIMIT)}
                        title={compareMode
                          ? t('assets.compare.exitTitle')
                          : previewItems.length < COMPARE_LIMIT
                            ? t('assets.compare.needTwoTitle', { count: COMPARE_LIMIT })
                            : t('assets.compare.enterTitle')}
                      >
                          {compareMode ? t('assets.compare.exit') : t('assets.compare.enter')}
                        </button>
                      </div>
                  </div>
                  <span className="asset-meta">
                    <span>{typeLabel(activeDetail.assetType)}</span>
                    <span>{t('assets.meta.imagesCount', { count: imageVersions.length })}</span>
                    <span>{t('assets.meta.viewLabel', { view: activeViewLabel })}</span>
                    <span>
                      {defaultImage
              ? (viewFilter === 'all'
                ? t('assets.meta.currentDefaultAll', {
                  version: versionText(defaultImage.versionNo),
                  id: idText(defaultImage.bizId),
                })
                : t('assets.meta.currentDefaultView', {
                  version: versionText(defaultImage.versionNo),
                  id: idText(defaultImage.bizId),
                }))
                        : viewFilter === 'all' ? t('assets.meta.noCurrentDefault') : t('assets.meta.noViewDefault')}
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
                      {t('assets.actions.batchAdopt', { count: selectedCandidates.length })}
                    </button>
                  </div>
                )}
              </header>

              {/*
                R-026：生成结果（待保存）—— 放在中栏图片区上方（不是页面顶部 banner）。
                任务只把文件落盘，这里就地展示并「保存为候选」；空时不显示整块。
              */}
              {pendingResults.length > 0 && (
                <section className="asset-pending" aria-label={t('assets.pending.title')}>
                  <div className="asset-pending-head">
                    <strong>{t('assets.pending.title')}</strong>
                    <span className="muted">
                      {t('assets.pending.description', { count: pendingResults.length })}
                    </span>
                    <button
                      className="primary asset-mini"
                      disabled={working}
                      onClick={() => void saveAllPendingResults()}
                      title={t('assets.pending.saveAllTitle')}
                    >
                      {busy === 'savePendingAll'
                        ? t('assets.pending.saving')
                        : t('assets.pending.saveAll', { count: pendingResults.length })}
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
                            title={compareMode
                              ? t('assets.image.chooseForCompare')
                              : t('assets.image.viewLargeUnsaved')}
                          >
                            {relPath && thumbs[relPath]
                              ? <img src={thumbs[relPath]} alt={fileName} />
                              : relPath && thumbFailed[relPath]
                                ? <span className="asset-thumb-fail">{t('assets.image.unreadableLong')}</span>
                                : <span className="asset-thumb-ph">{t('assets.image.loading')}</span>}
                          </button>
                          {compareMode && (
                            <label
                              className="asset-img-check"
                              title={t('assets.compare.addTitle', { count: COMPARE_LIMIT })}
                            >
                              <input
                                type="checkbox"
                                checked={pickedForCompare}
                                onChange={() => toggleCompare(previewKey)}
                                aria-label={t('assets.compare.pickAria', { name: fileName })}
                              />
                            </label>
                          )}
                          <div className="asset-img-body">
                            <div className="asset-img-row">
                <span className="asset-img-ver" title={p.jobBizId}>{idText(p.jobBizId)}</span>
                              <span className="chip c-pending">{t('assets.image.unsaved')}</span>
                              <span
                                className="chip"
                                title={t('assets.pending.viewTitle')}
                              >
                                {viewKindTagText(p.viewKind, assetKindOf(activeDetail.assetType))}
                              </span>
                            </div>
                            <div className="asset-img-row">
                              <span className="asset-pending-name" title={p.localPath ?? p.resultBizId}>
                                {fileName}
                              </span>
                            </div>
                            <div className="asset-img-row">
                              <span className="muted">{fmtTime(p.createdAt)}</span>
                              <span className="muted">{fileStatusLabel(p.fileStatus)}</span>
                            </div>
                          </div>
                          <div className="asset-img-row">
                            <button
                              className="primary asset-mini"
                              disabled={working}
                              title={t('assets.pending.saveOneTitle')}
                              onClick={() => void savePendingResult(p)}
                            >
                              {busy === `savePending:${p.resultBizId}`
                                ? t('assets.pending.saving')
                                : t('assets.pending.saveOne')}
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
                  <section className="asset-compare-bar" aria-label={t('assets.compare.barAria')}>
                    <strong>{t('assets.compare.barTitle')}</strong>
                    <span className="muted">{t('assets.compare.selectedCount', { count: comparePick.length, limit: COMPARE_LIMIT })}</span>
                    <span className="muted">
                      {t('assets.compare.barHint', { count: COMPARE_LIMIT })}
                    </span>
                  </section>
              )}

              {/* R-032：中栏按用途/视图分组 —— 视图切换 + 每个视图的候选 / 采用 / 默认 */}
              <div className="asset-view-bar">
                <div className="asset-view-tabs" role="tablist" aria-label={t('assets.aria.views')}>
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
                    {t('assets.viewKinds.all')}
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
                        title={t('assets.views.title', {
                          kind,
                          candidates,
                          adopted,
                          defaultNote: hasDefault ? t('assets.views.titleDefault') : '',
                        })}
                        onClick={() => {
                          setViewFilter(kind)
                          setImportViewKind(kind)
                        }}
                      >
                        {viewKindText(kind, assetKindOf(activeDetail.assetType))}
                        <span className="asset-view-count">
                          {rows.length > 0
                            ? t('assets.views.count', { count: rows.length })
                            : t('assets.views.none')}
                          {hasDefault ? t('assets.views.default') : ''}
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
                        title={t('assets.views.extraTitle', { kind })}
                        onClick={() => {
                          setViewFilter(kind)
                          setImportViewKind(kind)
                        }}
                      >
                        {viewKindTagText(kind, assetKindOf(activeDetail.assetType))}
                        <em className="asset-view-empty">{t('assets.views.unregistered')}</em>
                        <span className="asset-view-count">{t('assets.views.count', { count: rows.length })}</span>
                      </button>
                    )
                  })}
                  {unlabeledCount > 0 && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={viewFilter === UNLABELED_VIEW}
                      className={`asset-view-tab${viewFilter === UNLABELED_VIEW ? ' on' : ''}`}
                  title={t('assets.views.unlabeledTitle')}
                      onClick={() => {
                        setViewFilter(UNLABELED_VIEW)
                        setImportViewKind(defaultViewKind(assetKindOf(activeDetail.assetType)))
                      }}
                    >
                      {t('assets.viewKinds.unlabeled')}
                      <em className="asset-view-empty">{t('assets.views.legacyTag')}</em>
                      <span className="asset-view-count">{t('assets.views.count', { count: unlabeledCount })}</span>
                    </button>
                  )}
                </div>
                </div>

              {imageVersions.length === 0 && (
                <div className="asset-empty asset-empty-center">
                  <strong>{t('assets.empty.noImagesTitle')}</strong>
                  <div className="row-actions">
                    <button className="primary" onClick={openGen}>{t('assets.actions.generateImage')}</button>
                    <button className="ghost" onClick={() => void onImport()} disabled={working}>{t('assets.actions.importImages')}</button>
                  </div>
                </div>
              )}

              {imageVersions.length > 0 && (
                <>
                  {shownVersions.length === 0 && (
                    <p className="asset-inline-note">{t('assets.views.emptyViewNote')}</p>
                  )}
                  {candidateCount === 0 && shownVersions.length > 0 && (
                    <p className="asset-inline-note">{t('assets.views.noPendingReview')}</p>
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
                            title={compareMode ? t('assets.image.chooseForCompare') : t('assets.image.view')}
                          >
                            {thumb
                              ? <img src={thumb} alt={v.fileName} />
                              : failed
                                ? <span className="asset-thumb-fail">{t('assets.image.unreadableLong')}</span>
                                : <span className="asset-thumb-ph">{t('assets.image.loading')}</span>}
                          </button>
                          {isCandidate && !compareMode && (
                            <label
                              className="asset-img-check"
                              title={failed
                                ? t('assets.image.unreadableSkipTitle')
                                : t('assets.image.selectForBatchTitle')}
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
                              title={t('assets.compare.addTitle', { count: COMPARE_LIMIT })}
                            >
                              <input
                                type="checkbox"
                                checked={pickedForCompare}
                                onChange={() => toggleCompare(previewKey)}
                                aria-label={t('assets.compare.pickAria', { name: v.fileName })}
                              />
                            </label>
                          )}
                          <div className="asset-img-body">
                            <div className="asset-img-row">
                              <span className="asset-img-ver" title={v.bizId}>
                                {v.versionNo > 0 ? versionText(v.versionNo) : v.bizId}
                              </span>
                              <span className={statusChipClass(status)}>{imageStatusLabel(status)}</span>
                              {v.fileStatus !== 'ok' && (
                                <span
                                  className="chip c-missing"
                                  title={v.fileStatusReason ?? mediaFileStatusLabel(v.fileStatus)}
                                >
                                  {mediaFileStatusLabel(v.fileStatus)}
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
                                <span className="chip" title={t('assets.image.viewPurposeTitle')}>
                                  {viewKindTagText(v.viewKind, assetKindOf(activeDetail.assetType))}
                                </span>
                                {v.isDefault && <span className="chip c-ok">{t('assets.image.thisViewDefault')}</span>}
                                <div className="asset-img-actions">
                                  <button
                                    type="button"
                                    className="ghost asset-mini"
                                    disabled={busy !== null || !isCandidate || failed}
                                    title={failed
                                      ? t('assets.image.adoptDisabledUnreadable')
                                      : isCandidate ? '' : t('assets.image.adoptOnlyCandidate')}
                                    onClick={() => { setMenuFor(null); void runAdopt([v.bizId]) }}
                                    >
                                    {t('assets.image.adopt')}
                                  </button>
                                  <button
                                    type="button"
                                    className="ghost asset-mini"
                                    disabled={busy !== null || v.isDefault || v.reviewStatus !== 'adopted'}
                                    title={v.isDefault
                                      ? t('assets.image.alreadyDefault')
                                      : v.reviewStatus === 'adopted' ? '' : t('assets.image.candidateCannotDefault')}
                                    onClick={() => {
                                      setMenuFor(null)
                                      if (defaultImage) setDialog({ kind: 'default', version: v })
                                      else void doSetDefault(v)
                                    }}
                                    >
                                    {t('assets.image.setDefault')}
                                  </button>
                                  <button
                                    type="button"
                                    className="ghost asset-mini"
                                    disabled={busy !== null || !v.isDefault}
                                    title={t('assets.image.clearDefaultTitle')}
                                    onClick={() => { setMenuFor(null); void doClearDefault(v) }}
                                    >
                                    {busy === `clear-default:${v.bizId}` ? t('assets.image.clearing') : t('assets.image.clearDefault')}
                                  </button>
                                  <button
                                    type="button"
                                    className="ghost asset-mini danger"
                                    disabled={busy !== null || v.isDefault}
                                    title={v.isDefault ? t('assets.image.deleteDefaultFirstTitle') : ''}
                                    onClick={() => {
                                      setMenuFor(null)
                                      setDeleteRefusal(null)
                                      setDialog({ kind: 'delete', version: v })
                                    }}
                                    >
                                    {t('assets.image.delete')}
                                  </button>
                                </div>
                              </div>
                            <div className="asset-img-row">
                              <span className="muted">{assetSourceLabel(v.source)}</span>
                              <span className="muted">{fmtTime(v.createdAt)}</span>
                            </div>
                            {editInfo && (
                              <button
                                type="button"
                                className="chip c-ok asset-edit-chip"
                                title={t('assets.image.editInfoTitle')}
                                onClick={() => setDialog({ kind: 'editInfo', row: editInfo })}
                              >
                                {t('assets.image.fromEdit')}
                              </button>
                            )}
                          </div>
                          {failed && (
                            <button className="ghost asset-img-retry" onClick={() => retryThumb(v.relPath)}>
                              {t('assets.image.reload')}
                            </button>
                          )}
                          <Tooltip content={t('assets.image.actionsTooltip')}>
                            <button
                              className="asset-more"
                              aria-label={t('assets.image.moreAria')}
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
                                {t('assets.image.view')}
                              </button>
                                <button role="menuitem" onClick={() => { setMenuFor(null); setDialog({ kind: 'info', version: v }) }}>
                                  {t('assets.image.viewVersionInfo')}
                                </button>
                              {v.fileStatus !== 'ok' && (
                                <button
                                  role="menuitem"
                                  disabled={busy !== null}
                                  title={v.fileStatusReason ?? t('assets.image.relinkTitle')}
                                  onClick={() => { setMenuFor(null); void relinkVersion(v) }}
                                >
                                  {t('assets.image.relink')}
                                </button>
                              )}
                              {v.mediaType === 'image' && !failed && (
                                <button
                                  role="menuitem"
                                  onClick={() => { setMenuFor(null); setDialog({ kind: 'edit', version: v }) }}
                                >
                                  {t('assets.image.localRefine')}
                                </button>
                              )}
                              </div>
                          )}
                        </article>
                      )
                    })}
                  </div>
                  <p className="asset-inline-note">
                    {t('assets.image.footerNote')}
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
              aria-label={t('assets.aria.detail')}
            >
              <header className="asset-right-head">
                <div className="asset-right-title">
                  <h2>{activeDetail?.name ?? t('assets.detail.titleFallback')}</h2>
                  {activeDetail && (
                    <span className="asset-meta">
                {typeLabel(activeDetail.assetType)} · {idText(activeDetail.assetBizId)}
                    </span>
                  )}
                </div>
                <div className="row-actions">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={beginEdit}
                    disabled={!activeDetail || working}
                    title={t('assets.actions.editProfileTitle')}
                  >
                    {t('assets.actions.editProfile')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="danger"
                    disabled={!activeDetail || working}
                    title={t('assets.actions.deleteTitle')}
                    onClick={() => {
                      if (!activeDetail) return
                      setDeleteRefs(null)
                      setDialog({ kind: 'deleteAsset' })
                      setError(null)
                      setNotice(null)
                    }}
                  >
                    {t('assets.actions.delete')}
                  </Button>
                  <Tooltip content={t('assets.actions.collapseDetailTooltip')}>
                    <button
                      className="icon-plain"
                      aria-label={t('assets.actions.collapseDetailAria')}
                      onClick={() => setRightOpen(false)}
                    >
                      <Icon name="chevron-right" size={16} />
                    </button>
                  </Tooltip>
                </div>
              </header>

              {selected && activeDetail && (
                <div className="asset-detail-tabs" role="tablist" aria-label={t('assets.aria.detailTabs')}>
                  {([
                    ['overview', t('assets.tabs.overview')],
                    ['profile', t('assets.tabs.profile')],
                    ['prompts', t('assets.tabs.prompts', { count: activeDetail.prompts.length })],
                    ['relations', t('assets.tabs.relations', {
                      count: related.length + references.length + referencedBy.length + variantCount,
                    })],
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

              {!selected && <p className="asset-empty">{t('assets.detail.pickAsset')}</p>}
              {selected && (detailState === 'loading' || detailState === 'idle') && <p className="asset-empty">{t('assets.detail.loading')}</p>}
              {selected && detailState === 'error' && (
                <div className="asset-empty asset-empty-block">
                  <strong>{t('assets.errors.dataUnavailable')}</strong>
                  {detailError && <span className="muted">{detailError}</span>}
                  <button className="ghost" onClick={() => void loadDetail(selected)}>{t('common.retry')}</button>
                </div>
              )}

              {selected && activeDetail && (
                <>
                  {detailTab === 'overview' && (
                    <>
                  <dl className="asset-kv asset-detail-fields">
                    <dt>{t('assets.detail.fields.name')}</dt>
                    <dd>{activeDetail.name}</dd>

                    <dt>{t('assets.detail.fields.id')}</dt>
                  <dd className="mono">{idText(activeDetail.assetBizId)}</dd>

                    <dt>{t('assets.detail.fields.type')}</dt>
                    <dd>{typeLabel(activeDetail.assetType)}</dd>

                    <dt>{t('assets.detail.fields.description')}</dt>
                    <dd>
                      {String(activeDetail.fields[DESCR_FIELD[selected.assetType]] ?? '') || t('assets.detail.emptyValue')}
                    </dd>

                    <dt>{t('assets.detail.fields.source')}</dt>
                    <dd>
                  <span>{t('assets.detail.sourceRecord', {
                    type: typeLabel(activeDetail.assetType),
                    id: idText(activeDetail.assetBizId),
                  })}</span>
                      {onOpenDocs && (
                        <button
                          className="ghost asset-mini"
                          title={t('assets.detail.openSourceTitle')}
                          onClick={() => onOpenDocs({
                            category: selected.assetType,
                            bizId: selected.assetBizId,
                          })}
                        >
                          {t('assets.detail.openSource')}
                        </button>
                      )}
                    </dd>

                    <dt>{t('assets.detail.fields.currentDefault')}</dt>
                    <dd>
                      {defaultImage ? (
                        <span className="asset-default-cell">
                          {thumbs[defaultImage.relPath]
                            ? <img src={thumbs[defaultImage.relPath]} alt={defaultImage.fileName} />
                            : <span className="asset-thumb-ph">{t('assets.image.noPreview')}</span>}
                <span className="mono">{idText(defaultImage.bizId)}</span>
                        </span>
                      ) : t('assets.detail.notSet')}
                    </dd>

                    <dt>{t('assets.detail.fields.adoptedCount')}</dt>
                    <dd>{adoptedCount}</dd>

                    <dt>{t('assets.detail.fields.candidateCount')}</dt>
                    <dd>{imageVersions.filter((v) => v.reviewStatus === 'candidate').length}</dd>

                    <dt>{t('assets.detail.fields.createdAt')}</dt>
                    <dd>{fmtTime(activeDetail.createdAt)}</dd>

                    <dt>{t('assets.detail.fields.updatedAt')}</dt>
                    <dd>{fmtTime(activeDetail.updatedAt)}</dd>
                  </dl>

                    </>
                  )}

                  {detailTab === 'profile' && (
                    <>
                  <h3 className="asset-subhead">{t('assets.profile.heading')}</h3>
                  <dl className="asset-kv asset-profile">
                    {PROFILE_FIELDS[selected.assetType].map((f) => {
                      const rawText = profileValueText(activeDetail.fields[f.key], t('assets.listSeparator'))
                      const def = editFieldOf(selected.assetType, f.key)
                      const rawLabel = def?.optionLabels?.[rawText] ?? rawText
                      const text = rawText
                        ? editOptionLabel(f.key, rawText, rawLabel)
                        : rawLabel
                      return (
                        <Fragment key={f.key}>
                          <dt>{t(f.labelKey)}</dt>
                          <dd className={text ? '' : 'asset-profile-empty'}>{text || t('assets.detail.emptyValue')}</dd>
                        </Fragment>
                      )
                    })}
                  </dl>
                    </>
                  )}

                  {detailTab === 'prompts' && (
                    <>
                  <h3 className="asset-subhead">{t('assets.prompts.heading', { count: activeDetail.prompts.length })}</h3>
                  {activeDetail.prompts.length === 0
                    ? <p className="asset-empty">{t('assets.prompts.empty')}</p>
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
                                title={t('assets.prompts.toggleTitle', {
                                  id: p.bizId,
                                  action: expanded ? t('assets.prompts.collapse') : t('assets.prompts.expandFull'),
                                })}
                                onClick={() => togglePrompt(p.bizId)}
                              >
                                <span className="asset-prompt-type">{promptTypeText(p.promptType)}</span>
                                <span className="asset-prompt-purpose">{promptPurposeText(p.purpose)}</span>
                                <span className="asset-prompt-more">{expanded ? t('assets.prompts.collapse') : t('assets.prompts.expand')}</span>
                              </button>
                              <div className={`asset-prompt-text${expanded ? ' expanded' : ''}`}>
                                {expanded ? p.content : promptPreview(p.content)}
                              </div>
                              <div className="row-actions">
                                <button
                                  className="ghost asset-prompt-copy"
                                  onClick={() => void copyPrompt(p)}
                                  title={t('assets.prompts.copyTitle')}
                                >
                                  {t('assets.prompts.copy')}
                                </button>
                                {copiedPrompt === p.bizId && <span className="muted">{t('assets.prompts.copied')}</span>}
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
                  <h3 className="asset-subhead">{t('assets.relations.heading', { count: related.length })}</h3>
                  {related.length === 0
                    ? <p className="asset-empty">{t('assets.relations.empty', { type: typeLabel(activeDetail.assetType) })}</p>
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
                      <h3 className="asset-subhead">{t('assets.variants.heading', { count: variantCount })}</h3>
                      <p className="muted">
                        {t('assets.variants.note')}
                      </p>
                      {variantFrom && (
                        <article className="asset-ref-item">
                          <div className="asset-ref-head">
                            <span className="chip">{t('assets.variants.from')}</span>
                            <span className="asset-ref-role">{variantFrom.target.name}</span>
                            <span className="muted mono asset-ref-id">{idText(variantFrom.target.bizId)}</span>
                          </div>
                          {variantFrom.description && <p className="asset-ref-desc">{variantFrom.description}</p>}
                          {variantChain && variantChain.chain.length > 1 && (
                            <p className="muted">
                              {t('assets.variants.chain', {
                                chain: variantChain.chain.map((n) => t('assets.variants.chainItem', {
                                  name: n.name,
                                  id: idText(n.bizId),
                                })).join(' → '),
                              })}
                            </p>
                          )}
                          {variantChain?.cycle && <p className="muted">{t('assets.variants.cycle')}</p>}
                          {variantChain?.truncated && <p className="muted">{t('assets.variants.truncated')}</p>}
                        </article>
                      )}
                      {variantChildren.length > 0 && (
                        <>
                          <h4 className="asset-ref-editor-title">{t('assets.variants.children', { count: variantChildren.length })}</h4>
                          <div className="asset-ref-list">
                            {variantChildren.map((row) => (
                              <article className="asset-ref-item" key={row.relationBizId}>
                                <div className="asset-ref-head">
                                  <span className="chip">{t('assets.variants.childChip')}</span>
                                  <span className="asset-ref-role">{row.source.name}</span>
                                  <span className="muted mono asset-ref-id">{idText(row.source.bizId)}</span>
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
                      <h3 className="asset-subhead">{t('assets.references.heading', { count: references.length })}</h3>
                      <p className="muted">
                        {t('assets.references.note')}
                      </p>
                      {references.length === 0
                        ? <p className="asset-empty">{t('assets.references.empty')}</p>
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
                                <p className="asset-ref-desc">{row.description || t('assets.references.reasonEmpty')}</p>
                                <p className={row.image ? 'muted' : 'muted asset-ref-missing'}>
                                  {row.image
                                    ? t('assets.references.auto', {
                                      id: row.image.versionBizId,
                                      view: viewKindText(row.image.viewKind, 'character'),
                                    })
                                    : t('assets.references.missing')}
                                </p>
                                <div className="row-actions">
                                  <button
                                    className="ghost asset-mini"
                                    disabled={working || refBusy}
                                    title={t('assets.references.editTitle')}
                                    onClick={() => beginEditReference(row)}
                                  >
                                    {t('assets.references.edit')}
                                  </button>
                                  <button
                                    className="ghost asset-mini danger"
                                    disabled={working || refBusy}
                                    title={t('assets.references.deleteTitle')}
                                    onClick={() => void removeReference(row)}
                                  >
                                    {refBusy ? t('assets.references.processing') : t('assets.references.delete')}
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
                              {refDraft.relationBizId
                                ? t('assets.references.editHeading')
                                : t('assets.references.addHeading')}
                            </h4>
                            <label className="asset-field-row">
                              <span>{t('assets.references.editor.target')} <em className="asset-req">*</em></span>
                              <select
                                value={refDraft.characterBizId}
                                disabled={refBusy}
                                onChange={(e) => setRefDraft((cur) =>
                                  cur ? { ...cur, characterBizId: e.target.value } : cur)}
                              >
                                <option value="">{t('assets.references.editor.selectCharacter')}</option>
                                {characterOptions.map((c) => (
                                  <option key={c.assetBizId} value={c.assetBizId}>
                                    {t('assets.references.editor.characterOption', { name: c.name, id: c.assetBizId })}
                                  </option>
                                ))}
                              </select>
                            </label>
                            {characterOptions.length === 0 && (
                              <p className="muted">
                                {t('assets.references.editor.noCharacters')}
                              </p>
                            )}
                            <label className="asset-field-row">
                              <span>{t('assets.references.editor.usage')}</span>
                              <select
                                value={refDraft.usage}
                                disabled={refBusy}
                                onChange={(e) => setRefDraft((cur) => (
                                  cur
                                    ? { ...cur, usage: e.target.value === 'body' ? 'body' : 'face' }
                                    : cur
                                ))}
                              >
                                <option value="face">{t('assets.referenceUsage.face')}</option>
                                <option value="body">{t('assets.referenceUsage.body')}</option>
                              </select>
                            </label>
                            <label className="asset-field-row">
                              <span>{t('assets.references.editor.reason')}</span>
                              <textarea
                                rows={2}
                                value={refDraft.description}
                                disabled={refBusy}
                                placeholder={t('assets.references.editor.reasonPlaceholder')}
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
                                  ? t('assets.references.editor.saving')
                                  : refDraft.relationBizId
                                    ? t('assets.references.editor.save')
                                    : t('assets.references.editor.add')}
                              </button>
                              <button
                                className="ghost"
                                disabled={refBusy}
                                onClick={() => setRefDraft(null)}
                              >
                                {t('common.cancel')}
                              </button>
                            </div>
                          </div>
                        )
                        : (
                          <div className="row-actions">
                            <button
                              className="ghost asset-mini"
                              disabled={working || refBusy}
                              title={t('assets.references.addTitle')}
                              onClick={beginAddReference}
                            >
                              {t('assets.references.add')}
                            </button>
                          </div>
                        )}
                    </>
                  )}

                  {/* 角色：被哪些道具引用（只读；反向关系由 asset.detail.referencedBy 给出） */}
                  {activeDetail.assetType === 'character' && (
                    <>
                      <h3 className="asset-subhead">{t('assets.referencedBy.heading', { count: referencedBy.length })}</h3>
                      {referencedBy.length === 0
                        ? <p className="asset-empty">{t('assets.referencedBy.empty')}</p>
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
                                <p className="asset-ref-desc">{row.description || t('assets.references.reasonEmpty')}</p>
                                <p className={row.image ? 'muted' : 'muted asset-ref-missing'}>
                                  {row.image
                                    ? t('assets.referencedBy.auto', { id: row.image.versionBizId })
                                    : t('assets.referencedBy.missing')}
                                </p>
                              </article>
                            ))}
                          </div>
                        )}
                        <p className="muted">{t('assets.referencedBy.readonly')}</p>
                      </>
                    )}
                      </>
                    )}

                    {/* 6.5：音色参考只在角色详情出现；不是锚点，也不是独立音频环节 */}
                    {detailTab === 'profile' && activeDetail.assetType === 'character' && (
                    <>
                      <h3 className="asset-subhead">{t('assets.voice.heading')}</h3>
                      <p className="muted">{t('assets.voice.note')}</p>
                      <label className="asset-field-row asset-voice-profile">
                        <span>{t('assets.voice.profile')}</span>
                        <textarea
                          value={voiceDesc}
                          placeholder={t('assets.voice.placeholder')}
                          onChange={(e) => setVoiceDesc(e.target.value)}
                        />
                      </label>
                      <div className="row-actions">
                        <button
                          className="ghost asset-mini"
                          disabled={working}
                          title={voiceProfile?.source === 'split'
                            ? t('assets.voice.fromSplitTitle')
                            : t('assets.voice.saveTitle')}
                          onClick={() => void onVoiceProfileSave()}
                        >
                          {busy === 'voice:profile' ? t('assets.voice.saving') : t('assets.voice.save')}
                        </button>
                      </div>
                      <p className="muted">{t('assets.voice.sample', {
                        state: voice ? t('assets.voice.uploaded') : t('assets.voice.notUploaded'),
                      })}</p>
                      {voice ? (
                        <dl className="asset-kv">
                          <dt>{t('assets.voice.file')}</dt>
                          <dd className="mono asset-break">{voice.originalName}</dd>
                          <dt>{t('assets.voice.path')}</dt>
                          <dd className="mono asset-break">{voice.file.relPath}</dd>
                          <dt>{t('assets.voice.duration')}</dt>
                          <dd>{voice.duration === null
                            ? t('assets.voice.durationUnknown')
                            : t('assets.voice.durationSeconds', { seconds: voice.duration })}</dd>
                        </dl>
                      ) : (
                        <p className="asset-empty">{t('assets.voice.notSet')}</p>
                      )}
                      <div className="row-actions">
                        <button
                          className={voice ? 'ghost' : 'primary'}
                          onClick={() => void onVoiceImport()}
                          disabled={working}
                        >
                          {busy === 'voice:import'
                            ? t('assets.voice.choosing')
                            : voice ? t('assets.voice.replace') : t('assets.voice.upload')}
                        </button>
                        {voice && (
                          <>
                            <button
                              className="ghost"
                              onClick={() => void onVoicePlay()}
                              disabled={working}
                            >
                              {busy === 'voice:play' ? t('assets.voice.reading') : t('assets.voice.play')}
                            </button>
                            <button
                              className="ghost"
                              onClick={() => void onVoiceRemove()}
                              disabled={working}
                            >
                              {busy === 'voice:remove' ? t('assets.voice.removing') : t('assets.voice.remove')}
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
          title={t('assets.batchDiscard.title')}
          ariaLabel={t('assets.batchDiscard.title')}
          maskClosable
          onClose={() => setBatchDiscardConfirm(false)}
          footer={(
            <>
              <Button variant="ghost" onClick={() => setBatchDiscardConfirm(false)}>
                {t('assets.batchDiscard.keepEditing')}
              </Button>
              <Button variant="danger" onClick={confirmDiscardBatch}>
                {t('assets.batchDiscard.discard')}
              </Button>
            </>
          )}
        >
          <p>{t('assets.batchDiscard.body')}</p>
          <p className="muted">{t('assets.batchDiscard.bodyMuted')}</p>
        </Dialog>
      )}

      {batchLibOpen && (
        <Dialog
          title={t('assets.libraryDialog.title')}
          ariaLabel={t('assets.libraryDialog.title')}
          size="complex"
          maskClosable
          onClose={() => setBatchLibOpen(false)}
          footer={(
            <Button variant="ghost" onClick={() => setBatchLibOpen(false)}>{t('common.close')}</Button>
          )}
        >
          <div className="asset-batch-lib-filter">
            <input
              className="asset-batch-lib-search"
              placeholder={t('assets.libraryDialog.searchPlaceholder')}
              value={batchLibQuery}
              onChange={(e) => setBatchLibQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void loadBatchLibrary(batchLibQuery) }}
            />
            <Button variant="ghost" size="sm" onClick={() => void loadBatchLibrary(batchLibQuery)}>
              {t('assets.libraryDialog.search')}
            </Button>
            <span className="muted">
              {t('assets.libraryDialog.selected', {
                count: batchRefs[batchLibKey]?.length ?? 0,
                max: batchSelectedModel?.maxReferenceImages ?? 4,
              })}
            </span>
          </div>
          {batchLibState === 'loading' && <p className="asset-empty">{t('assets.libraryDialog.loading')}</p>}
          {batchLibState === 'error' && (
            <p className="asset-error" role="alert">{t('assets.libraryDialog.loadFailed', { error: batchLibError })}</p>
          )}
          {batchLibState === 'ready' && batchLibRows.length === 0 && (
            <p className="asset-empty">{t('assets.libraryDialog.noMatch')}</p>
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
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label={t('assets.create.title')}>
          <div className="asset-dialog asset-create-dialog">
            <header className="asset-dialog-head">
              <h2>{t('assets.create.title')}</h2>
              <Tooltip content={t('common.close')}>
                <button className="icon-plain" aria-label={t('common.close')} onClick={() => setCreateOpen(false)}>
                  <Icon name="close" size={16} />
                </button>
              </Tooltip>
            </header>
            <div className="asset-dialog-body">
              <label className="asset-field-row">
                <span>{t('assets.create.type')} <em className="asset-req">*</em></span>
                <select value={createType} onChange={(e) => setCreateType(e.target.value as AssetKindTab)}>
                  {CREATE_TABS.map((tabItem) => (
                    <option key={tabItem.type} value={tabItem.type}>{t(tabItem.labelKey)}</option>
                  ))}
                </select>
              </label>
              <label className="asset-field-row">
                <span>{t('assets.create.name')} <em className="asset-req">*</em></span>
                <input
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                  placeholder={t('assets.create.namePlaceholder')}
                />
              </label>
              <label className="asset-field-row">
                <span>{t('assets.create.id')}</span>
                <input value={t('assets.create.idValue')} readOnly disabled />
              </label>
              <label className="asset-field-row">
                <span>{t('assets.create.description')}</span>
                <textarea
                  rows={4}
                  value={createDesc}
                  onChange={(e) => setCreateDesc(e.target.value)}
                  placeholder={t('assets.create.descriptionPlaceholder')}
                />
              </label>
              <p className="muted">{t('assets.create.note')}</p>
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setCreateOpen(false)} disabled={working}>{t('common.cancel')}</button>
              <button
                className="primary"
                onClick={() => void onCreateAsset()}
                disabled={working || !createName.trim()}
              >
                {busy === 'create' ? t('assets.create.creating') : t('assets.create.create')}
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* ---------------- B-22 导入图片：可选外部工具名（UI-07 §15.4） ---------------- */}
      {importOpen && selected && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label={t('assets.importDialog.title')}>
          <div className="asset-dialog asset-create-dialog">
            <header className="asset-dialog-head">
              <h2>{t('assets.importDialog.title')}</h2>
              <Tooltip content={t('common.close')}>
                <button
                  className="icon-plain"
                  aria-label={t('common.close')}
                  onClick={() => setImportOpen(false)}
                >
                  <Icon name="close" size={16} />
                </button>
              </Tooltip>
            </header>
            <div className="asset-dialog-body">
              <p className="muted">
                {t('assets.importDialog.target', {
                  type: typeLabel(selected.assetType),
                  name: activeDetail?.name ?? selected.assetBizId,
                })}
              </p>
              <label className="asset-field-row">
                <span>{t('assets.importDialog.view')}</span>
                <select
                  value={importViewKind}
                  onChange={(e) => setImportViewKind(e.target.value)}
                >
                  {viewsFor(assetKindOf(selected.assetType)).map((v) => (
                    <option key={v.kind} value={v.kind}>{viewKindText(v.kind, assetKindOf(selected.assetType))}</option>
                  ))}
                </select>
              </label>
              <label className="asset-field-row">
                <span>{t('assets.importDialog.tool')}</span>
                <input
                  value={importTool}
                  onChange={(e) => setImportTool(e.target.value)}
                      placeholder={t('assets.importDialog.toolPlaceholder')}
                  maxLength={60}
                />
              </label>
          <p className="muted">{t('assets.importDialog.note')}</p>
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setImportOpen(false)} disabled={working}>{t('common.cancel')}</button>
              <button
                className="primary"
                onClick={() => void onImport()}
                disabled={working}
              >
                {busy === 'import' ? t('assets.importDialog.importing') : t('assets.importDialog.chooseAndImport')}
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* ---------------- B-12 编辑资料：名称 / 描述 / 外貌 / 服装 / 画面提示词 … ---------------- */}
      {dialog?.kind === 'editAsset' && selected && activeDetail && editForm && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label={t('assets.edit.ariaLabel')}>
          <div className="asset-dialog asset-edit-dialog">
            <header className="asset-dialog-head">
              <h2>{t('assets.edit.title', { type: typeLabel(selected.assetType) })}</h2>
              <Tooltip content={t('common.close')}>
                <button
                  className="icon-plain"
                  aria-label={t('common.close')}
                  onClick={() => { setDialog(null); setEditForm(null) }}
                >
                  <Icon name="close" size={16} />
                </button>
              </Tooltip>
            </header>
            <div className="asset-dialog-body">
              <p className="muted">
                {t('assets.edit.note', {
                  id: activeDetail.assetBizId,
                  separator: t('assets.listSeparator'),
                })}
              </p>
              {EDIT_FIELDS[selected.assetType].map((f) => (
                <label className="asset-field-row" key={f.key}>
                  <span>
                    {editFieldLabel(selected.assetType, f.key, f.label)}
                  {f.required && <em className="asset-req"> *</em>}
                </span>
                  {f.options && f.options.length > 0
                    ? (
                      <select
                        value={editForm[f.key] ?? ''}
                        onChange={(e) => setEditForm((prev) => ({ ...(prev ?? {}), [f.key]: e.target.value }))}
                      >
                        {!f.required && !f.defaultValue && <option value="">{t('assets.edit.unset')}</option>}
                        {f.options.map((o) => (
                          <option key={o} value={o}>
                            {editOptionLabel(f.key, o, f.optionLabels?.[o] ?? o)}
                          </option>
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
                  {t('assets.edit.docsHintBefore')}
                  {' '}
                  <button
                    className="link-button"
                    onClick={() => {
                      setDialog(null)
                      onOpenDocs({ category: selected.assetType, bizId: selected.assetBizId })
                    }}
                  >
                    {t('assets.detail.openSource')}
                  </button>
                  {t('assets.edit.docsHintAfter')}
                </p>
              )}
            </div>
            <footer className="asset-dialog-foot">
              <button
                className="ghost"
                onClick={() => { setDialog(null); setEditForm(null) }}
                disabled={working}
              >
                {t('common.cancel')}
              </button>
              <button className="primary" onClick={() => void saveEdit()} disabled={working}>
                {busy === 'edit' ? t('assets.edit.saving') : t('assets.edit.save')}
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
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label={t('assets.versionInfo.title')}>
          <div className="asset-dialog asset-info-dialog">
            <header className="asset-dialog-head">
              <h2>{t('assets.versionInfo.title')}</h2>
              <Tooltip content={t('common.close')}>
                <button className="icon-plain" aria-label={t('common.close')} onClick={() => setDialog(null)}>
                  <Icon name="close" size={16} />
                </button>
              </Tooltip>
            </header>
            <div className="asset-dialog-body">
              <dl className="asset-kv">
                <dt>{t('assets.versionInfo.versionId')}</dt><dd>{idText(dialog.version.bizId)}</dd>
                <dt>{t('assets.versionInfo.fileName')}</dt><dd>{dialog.version.fileName}</dd>
                <dt>{t('assets.versionInfo.mediaFile')}</dt><dd className="mono">{dialog.version.mediaFileBizId}</dd>
                <dt>{t('assets.versionInfo.path')}</dt><dd className="mono">{dialog.version.relPath}</dd>
                <dt>{t('assets.versionInfo.type')}</dt><dd>{dialog.version.mime}</dd>
                <dt>{t('assets.versionInfo.size')}</dt><dd>{fmtBytes(dialog.version.size)}</dd>
                    <dt>{t('assets.versionInfo.fingerprint')}</dt><dd className="mono asset-break">{dialog.version.sha256}</dd>
                <dt>{t('assets.versionInfo.source')}</dt>
                <dd>
                  {assetSourceLabel(dialog.version.source)}
                  {dialog.version.sourceTool ? t('assets.versionInfo.sourceTool', { tool: dialog.version.sourceTool }) : ''}
                </dd>
                <dt>{t('assets.versionInfo.status')}</dt><dd>{imageStatusLabel(imageStatusOf(dialog.version))}</dd>
                <dt>{t('assets.detail.fields.createdAt')}</dt><dd>{fmtTime(dialog.version.createdAt)}</dd>
                <dt>{t('assets.versionInfo.references')}</dt>
                <dd>
                  {t('assets.versionInfo.usage', {
                    shots: dialog.version.usage.shot,
                    jobs: dialog.version.usage.job,
                  })}
                </dd>
              </dl>
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setDialog(null)}>{t('common.close')}</button>
            </footer>
          </div>
        </div>
      )}

      {dialog?.kind === 'default' && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label={t('assets.defaultDialog.ariaLabel')}>
          <div className="asset-dialog asset-confirm-dialog">
            <header className="asset-dialog-head">
              <h2>{t('assets.defaultDialog.title')}</h2>
            </header>
            <div className="asset-dialog-body">
              <p>{t('assets.defaultDialog.body')}</p>
                <p className="muted">{t('assets.defaultDialog.new')}<span>{idText(dialog.version.bizId)}</span></p>
              {defaultImage && (
                <p className="muted">{t('assets.defaultDialog.current')}<span>{idText(defaultImage.bizId)}</span>{t('assets.defaultDialog.currentSuffix')}</p>
              )}
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setDialog(null)} disabled={working}>{t('common.cancel')}</button>
              <button
                className="primary"
                onClick={() => void doSetDefault(dialog.version)}
                disabled={working}
              >
                {busy?.startsWith('default:') ? t('assets.defaultDialog.setting') : t('assets.defaultDialog.confirm')}
              </button>
            </footer>
          </div>
        </div>
      )}

      {dialog?.kind === 'delete' && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label={t('assets.deleteDialog.ariaLabel')}>
          <div className="asset-dialog asset-confirm-dialog">
            <header className="asset-dialog-head">
              <h2>{t('assets.deleteDialog.title')}</h2>
            </header>
            <div className="asset-dialog-body">
              <p>
                {t('assets.deleteDialog.before')}<span>{idText(dialog.version.bizId)}</span>{t('assets.deleteDialog.after')}
              </p>
              {(dialog.version.usage.shot > 0 || dialog.version.usage.job > 0) && (
                <p className="asset-warn">
                  {t('assets.deleteDialog.referenced', {
                    shots: dialog.version.usage.shot,
                    jobs: dialog.version.usage.job,
                  })}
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
                {t('common.cancel')}
              </button>
              {deleteRefusal?.versionBizId === dialog.version.bizId ? (
                <button
                  className="danger"
                  onClick={() => void doDelete(dialog.version, { force: true })}
                  disabled={working}
                >
                  {busy?.startsWith('delete:') ? t('assets.deleteDialog.deleting') : t('assets.deleteDialog.force')}
                </button>
              ) : (
                <button
                  className="danger"
                  onClick={() => void doDelete(dialog.version)}
                  disabled={working}
                >
                  {busy?.startsWith('delete:') ? t('assets.deleteDialog.deleting') : t('assets.deleteDialog.delete')}
                </button>
              )}
            </footer>
          </div>
        </div>
      )}

      {dialog?.kind === 'deleteAsset' && selected && activeDetail && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label={t('assets.deleteAsset.ariaLabel')}>
          <div className="asset-dialog asset-confirm-dialog">
            <header className="asset-dialog-head">
              <h2>{t('assets.deleteAsset.title')}</h2>
            </header>
            <div className="asset-dialog-body">
              <p>
                {t('assets.deleteAsset.before')}{typeLabel(selected.assetType)}{' '}
                <b>{activeDetail.name}</b>{t('assets.deleteAsset.afterName')}<span>{idText(activeDetail.assetBizId)}</span>{t('assets.deleteAsset.end')}
              </p>
              <p>
                {t('assets.deleteAsset.body')}
              </p>
              <p className="muted">{t('assets.deleteAsset.checkNote')}</p>
              {deleteRefs && deleteRefs.reason === 'referenced' && (
                <>
                  <p className="asset-warn">
                    {t('assets.deleteAsset.cannotDelete', { message: deleteRefs.message })}
                  </p>
                  <ul className="asset-delete-refs">
                    {deleteRefs.refs.map((r) => (
                      <li key={r.kind}>
                        {deleteRefLabel(r.kind, r.label)}{t('assets.colon')}<b>{r.count}</b>
                      </li>
                    ))}
                  </ul>
                  <p className="asset-warn">{t('assets.deleteAsset.releaseHint')}</p>
                </>
              )}
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setDialog(null)} disabled={working}>
                {t('common.cancel')}
              </button>
              <button className="danger" onClick={() => void doDeleteAsset()} disabled={working}>
                {busy === 'deleteAsset'
                  ? t('assets.deleteAsset.checking')
                  : deleteRefs ? t('assets.deleteAsset.recheck') : t('assets.deleteAsset.confirm')}
              </button>
            </footer>
          </div>
        </div>
      )}

            {dialog?.kind === 'batch' && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label={t('assets.adoptDialog.ariaLabel')}>
          <div className="asset-dialog asset-confirm-dialog">
            <header className="asset-dialog-head">
              <h2>{t('assets.adoptDialog.title')}</h2>
            </header>
            <div className="asset-dialog-body">
              <p>{t('assets.adoptDialog.body', { count: dialog.ids.length })}</p>
              <p className="muted">{t('assets.adoptDialog.note')}</p>
              {batchBlockedCount > 0 && (
                <p className="asset-warn">
                  {t('assets.adoptDialog.blocked', { count: batchBlockedCount })}
                </p>
              )}
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setDialog(null)} disabled={working}>{t('common.cancel')}</button>
              <button
                className="primary"
                onClick={() => void runAdopt(dialog.ids)}
                disabled={working}
              >
                {busy === 'adopt' ? t('assets.adoptDialog.adopting') : t('assets.adoptDialog.confirm')}
              </button>
            </footer>
          </div>
        </div>
      )}
      {dialog?.kind === 'editInfo' && (
        <Dialog
          title={t('assets.editInfo.title')}
          ariaLabel={t('assets.editInfo.title')}
          maskClosable
          onClose={() => setDialog(null)}
          footer={<Button variant="ghost" onClick={() => setDialog(null)}>{t('common.close')}</Button>}
        >
          <dl className="asset-kv">
            <dt>{t('assets.editInfo.baseVersion')}</dt><dd className="mono">{dialog.row.baseVersionBizId || '—'}</dd>
            <dt>{t('assets.editInfo.baseFileHash')}</dt><dd className="mono asset-break">{dialog.row.baseFileSha256 || '—'}</dd>
            <dt>{t('assets.editInfo.region')}</dt>
            <dd className="mono">
              x {dialog.row.region.x} · y {dialog.row.region.y} · w {dialog.row.region.w} · h {dialog.row.region.h}
            </dd>
            <dt>{t('assets.editInfo.requirement')}</dt><dd className="asset-break">{dialog.row.requirement || '—'}</dd>
            <dt>{t('assets.editInfo.maskHash')}</dt><dd className="mono asset-break">{dialog.row.maskHash || '—'}</dd>
            <dt>{t('assets.editInfo.model')}</dt>
            <dd className="mono">{dialog.row.providerId} / {dialog.row.modelId}{dialog.row.size ? ` · ${dialog.row.size}` : ''}</dd>
            <dt>{t('assets.editInfo.job')}</dt>
                  <dd>{idText(dialog.row.jobBizId)} · {dialog.row.status}</dd>
            <dt>{t('assets.editInfo.result')}</dt>
            <dd className="mono">
              {dialog.row.result
                ? `${dialog.row.result.resultBizId} · ${dialog.row.result.fileStatus}`
                : t('assets.editInfo.noResult')}
            </dd>
            <dt>{t('assets.editInfo.newCandidate')}</dt>
            <dd className="mono">{dialog.row.result?.savedVersionBizId ?? t('assets.editInfo.notSaved')}</dd>
            {dialog.row.errorMessage && <><dt>{t('assets.editInfo.failureReason')}</dt><dd className="asset-warn">{dialog.row.errorMessage}</dd></>}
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
            setNotice(t('assets.notices.newCandidateFromEdit', { id: versionBizId }))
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
              setNotice(t('assets.notices.generationSubmitted', { count }))
            }}
            onSettled={(message) => {
              if (message) {
                setNotice(null)
                setError(t('assets.notices.generationSubmitFailed', { message }))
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
  const { t } = useTranslation()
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
        title={t('assets.original.viewTitle', { name: fileName })}
        aria-label={t('assets.original.viewTitle', { name: fileName })}
        onClick={openOriginal}
      >
        {thumb.src
          ? <img src={thumb.src} alt={fileName} />
          : thumb.failed
            ? <span className="asset-thumb-fail">{t('assets.original.noImage')}</span>
            : <span className="asset-thumb-ph">…</span>}
      </button>
      {open && (
        <Dialog
          title={fileName}
          ariaLabel={t('assets.original.viewTitle', { name: fileName })}
          maskClosable
          onClose={() => setOpen(false)}
          size="complex"
          bodyStyle={{ padding: 0, overflow: 'hidden' }}
        >
          <div className="asset-batch-ref-original">
            {original.error ? (
              <p className="asset-original-error" role="alert">{t('assets.original.loadFailed', { error: original.error })}</p>
            ) : null}
            {original.src
              ? <img src={original.src} alt={fileName} />
              : thumb.src
                ? <img src={thumb.src} alt={fileName} />
                : <span className="asset-thumb-ph">{t('assets.original.loading')}</span>}
          </div>
          <div className="row-actions" style={{ padding: 10 }}>
            <Button
              variant="ghost"
              loading={original.loading}
              onClick={() => original.load()}
            >
              {original.src
                ? t('assets.original.loaded')
                : original.error
                  ? t('assets.original.retry')
                  : t('assets.original.view')}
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
  const { t } = useTranslation()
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
          : <span className="asset-thumb-ph">{t('assets.image.noPreview')}</span>}
      </span>
      <span className="asset-batch-lib-main">
        <span>{row.displayName || row.fileName}</span>
                        <span className="muted">{idText(row.bizId)}</span>
      </span>
      <span className="muted">{row.mediaType} · {row.status}</span>
      <span className="chip">{selected ? t('assets.libraryDialog.added') : t('assets.libraryDialog.add')}</span>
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
  const { t } = useTranslation()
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
          {t('assets.preview.title')}
          <span className="asset-preview-index">{t('assets.preview.index', { index: index + 1, total: items.length })}</span>
          {item.isDefault && <span className="chip chip-accent">{t('assets.image.currentDefault')}</span>}
          {item.kind === 'pending' && <span className="chip c-pending">{t('assets.image.unsaved')}</span>}
        </span>
      )}
      ariaLabel={t('assets.preview.ariaLabel', { index: index + 1, total: items.length })}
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
              title={t('assets.preview.prevTitle')}
              onClick={() => onIndexChange(stepPreviewIndex(index, items.length, -1))}
            >
              {t('assets.preview.prev')}
            </Button>
            <Button
              variant="ghost"
              disabled={!hasMultiple}
              title={t('assets.preview.nextTitle')}
              onClick={() => onIndexChange(stepPreviewIndex(index, items.length, 1))}
            >
              {t('assets.preview.next')}
            </Button>
            {onCompare && (
              <Button
                variant="ghost"
                disabled={!hasMultiple}
                title={hasMultiple
                  ? t('assets.preview.compareTitle')
                  : t('assets.compare.needTwoTitle', { count: COMPARE_LIMIT })}
                onClick={() => onCompare(item)}
              >
                {t('assets.preview.compare')}
              </Button>
            )}
          </div>
          <div className="row-actions">
            <Button variant="ghost" onClick={() => setZoom('fit')}>{t('assets.preview.fit')}</Button>
            <Button
              variant="ghost"
              disabled={original.loading}
              title={t('assets.preview.originalTitle')}
              onClick={() => {
                original.load()
                setZoom(1)
              }}
            >
              {original.loading
                ? t('assets.original.loading')
                : original.error
                  ? t('assets.original.retry')
                  : original.src
                    ? t('assets.original.loaded')
                    : t('assets.original.view')}
            </Button>
            <Button variant="ghost" onClick={() => setZoom((z) => (z === 'fit' ? 1 : Math.min(4, z * 1.25)))}>{t('assets.preview.zoomIn')}</Button>
            <Button variant="ghost" onClick={() => setZoom((z) => (z === 'fit' ? 0.8 : Math.max(0.2, z / 1.25)))}>{t('assets.preview.zoomOut')}</Button>
          </div>
          <div className="asset-preview-info">
            <div className="asset-preview-file" title={item.fileName}>{item.fileName}</div>
            <div className="asset-preview-meta">
              <span className="chip">{previewVersionText(item)}</span>
              <span>{previewSourceText(item)}</span>
              {original.src && <span className="chip chip-accent">{t('assets.preview.original')}</span>}
                          {item.jobBizId && <span title={item.jobBizId}>{idText(item.jobBizId)}</span>}
              <span className="muted">{fmtTime(item.createdAt)}</span>
            </div>
            {item.kind === 'pending' && (
              <div className="asset-warn" role="note">
                {t('assets.preview.unsavedNote')}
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
            ? <span className="asset-thumb-fail">{t('assets.image.unreadableLong')}</span>
            : <span className="asset-thumb-ph">{t('assets.image.loading')}</span>}
        {original.error && (
          <div className="asset-original-error" role="alert">
            {t('assets.original.loadFailed', { error: original.error })}
          </div>
        )}
      </div>
    </Dialog>
  )
}

  /** 对比里的一侧：复用 media.thumb 取大图；只展示，不提供采用 / 默认操作 */
  function ComparePane({ item }: { item: AssetPreviewItem }): React.JSX.Element {
    const { t } = useTranslation()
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

    const zoomLabel = zoom === 'fit' ? t('assets.compare.zoomFit') : `${Math.round(zoom * 100)}%`
    const promptEmpty = promptState.status === 'ready'
      ? ''
      : promptState.status === 'loading'
        ? t('assets.compare.promptLoading')
        : promptState.status === 'error'
          ? t('assets.compare.promptFailed')
          : item.sourceText === '导入'
            ? t('assets.compare.promptImported')
            : t('assets.compare.promptMissing')

    return (
      <figure className="asset-compare-cell">
        <div
          className={`asset-compare-stage${zoom === 'fit' ? '' : ' zoomed'}`}
          ref={stageRef}
          title={t('assets.compare.stageTitle')}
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
              ? <span className="asset-thumb-fail">{t('assets.image.unreadableLong')}</span>
              : <span className="asset-thumb-ph">{t('assets.image.loading')}</span>}
        </div>
        {original.error && <div className="asset-original-error" role="alert">{t('assets.original.loadFailed', { error: original.error })}</div>}
      <figcaption className="asset-compare-meta">
        <span className="asset-compare-name" title={item.fileName}>{item.fileName}</span>
        <span className="chip">{previewVersionText(item)}</span>
        <span>{previewSourceText(item)}</span>
        {item.isDefault && <span className="chip chip-accent">{t('assets.image.currentDefault')}</span>}
        {item.kind === 'pending' && <span className="chip c-pending">{t('assets.image.unsaved')}</span>}
        <span className="muted">{fmtTime(item.createdAt)}</span>
        <Button
          size="sm"
          variant="ghost"
          loading={original.loading}
          disabled={!item.relPath}
          onClick={() => original.load()}
        >
            {original.src
              ? t('assets.compare.originalLoaded')
              : original.loading
                ? t('assets.image.loading')
                : t('assets.original.view')}
          </Button>
        </figcaption>
        <div className="asset-compare-zoom">
          <span className="muted asset-compare-zoom-hint">{t('assets.compare.zoomHint')}</span>
          <div className="row-actions">
            <Button
              size="sm"
              variant="ghost"
              disabled={zoom === 'fit'}
              title={t('assets.compare.fitTitle')}
              onClick={() => setZoom('fit')}
            >
              {t('assets.preview.fit')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={zoom !== 'fit' && zoom <= 0.2}
              title={t('assets.compare.zoomOutTitle')}
              onClick={() => zoomBy(1 / 1.25)}
            >
              {t('assets.preview.zoomOut')}
            </Button>
            <span className="asset-compare-zoom-value" aria-live="polite">{zoomLabel}</span>
            <Button
              size="sm"
              variant="ghost"
              disabled={zoom !== 'fit' && zoom >= 4}
              title={t('assets.compare.zoomInTitle')}
              onClick={() => zoomBy(1.25)}
            >
              {t('assets.preview.zoomIn')}
            </Button>
          </div>
        </div>
        <div className="asset-compare-prompt">
          <span className="asset-compare-prompt-label">{t('assets.compare.promptLabel')}</span>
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
  const { t } = useTranslation()
  return (
    <Dialog
      title={t('assets.compare.dialogTitle')}
      ariaLabel={t('assets.compare.dialogTitle')}
      maskClosable
      onClose={onClose}
      style={{ width: 'min(1180px, 94vw)', maxWidth: '94vw', height: '82vh', maxHeight: '88vh' }}
      bodyStyle={{ padding: 0, overflow: 'hidden', display: 'flex' }}
      footerStyle={{ padding: '8px 16px' }}
      footer={(
        <div className="asset-compare-foot">
          <span className="muted">{t('assets.compare.dialogNote')}</span>
          <Button variant="ghost" onClick={onClose}>{t('assets.compare.exit')}</Button>
        </div>
      )}
    >
      <div className="asset-compare-grid">
        {items.slice(0, COMPARE_LIMIT).map((item) => <ComparePane key={item.key} item={item} />)}
      </div>
    </Dialog>
  )
}
