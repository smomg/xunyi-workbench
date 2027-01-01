import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  DocCategory,
  DocDetailResult,
  DocImportChoice,
  DocImportChoiceAction,
  DocImportIssueRow,
  DocImportPackageDetail,
  DocImportPackageRow,
  DocImportPreviewItem,
  DocImportPreviewResult,
  DocImportReport,
  DocRelatedPrompt,
  DocRelatedPromptCategory,
  DocUiCategory,
  DocUiCounts,
  DocUiRow,
  DocUiSort,
  DocUiStatus,
  DocUiStatusFilter,
  DocVersionRow,
} from '@shared/ipc-contract'
import {
  EDIT_FIELDS,
  categoryOfObjectType,
  quickEditFieldOf,
  relationEndCategory,
  type EditField,
} from '@shared/doc-fields'
import {
  DOC_IMPORT_MAX_BYTES_DEFAULT,
  formatDocImportMaxBytes,
} from '@shared/doc-import-limits'
import { issueScrollTop, resolveIssueField } from './validation-focus'
import { useUnsavedChanges } from './unsaved'
import i18n from './i18n'
import {
  blockingConflicts,
  decideAll,
  decisionKey,
  explicitDecisionOf,
  needsDecision,
  notImportedCount,
  statsOfReport,
  statsOfSummary,
} from '@shared/import-confirm'
import PageTitleBar from './PageTitleBar'
import GuideDialog from './GuideDialog'
import { Icon, type IconName } from './icons'
import { useProject } from './project-context'
import {
  Button,
  Dialog,
  EmptyState,
  FormField,
  PanelSplitter,
  Tooltip,
  clearPanelKey,
  defaultPanelWidth,
  readPanelBool,
  readPanelWidth,
  savePanelBool,
  savePanelWidth,
  type PanelSpec,
} from './ui'
import './doc-panel.css'

function docFieldLabel(category: string, key: string, fallback: string): string {
  const path = `docFields.fields.${category}.${key}`
  return i18n.exists(path) ? i18n.t(path) : fallback
}

function docOptionLabel(fieldKey: string, value: string, fallback: string): string {
  const path = `docFields.options.${fieldKey}.${value}`
  return i18n.exists(path) ? i18n.t(path) : fallback
}

/**
 * UI-05 资料管理：
 *   标题栏（导入资料 112×36 / 导入记录 96×36）
 *   左分类 220（全部 / 剧本 / 角色 / 场景 / 道具 / 分镜 + 导入历史）
 *   中列表（搜索 280 / 状态筛选 / 排序；表头 40、行 56）
 *   右详情 360（可折叠；字段 / 版本历史 / 编辑 / 删除）
 *
 * 读：doc.center / doc.detail / doc.versions / docImport.packages / docImport.packageDetail
 * 写：doc.update / doc.delete / docImport.previewFiles / docImport.commit
 * Renderer 不碰 fs；原文件位置由 packageDetail 给出绝对路径，再交 system.openPath。
 */

const CATS: { id: DocUiCategory; labelKey: string; icon: IconName }[] = [
  { id: 'all', labelKey: 'docs.categories.all', icon: 'docs' },
  { id: 'script', labelKey: 'docs.categories.script', icon: 'docs' },
  { id: 'character', labelKey: 'docs.categories.character', icon: 'assets' },
  { id: 'scene', labelKey: 'docs.categories.scene', icon: 'image' },
  { id: 'prop', labelKey: 'docs.categories.prop', icon: 'library' },
  { id: 'shot', labelKey: 'docs.categories.shot', icon: 'storyboard' },
  { id: 'prompt', labelKey: 'docs.categories.prompt', icon: 'docs' },
]

/** 空态文案里分类名词（小写单数，英文用） */
const CATEGORY_NOUN_KEYS: Record<Exclude<DocUiCategory, 'all'>, string> = {
  script: 'docs.nouns.script',
  character: 'docs.nouns.character',
  scene: 'docs.nouns.scene',
  prop: 'docs.nouns.prop',
  shot: 'docs.nouns.shot',
  prompt: 'docs.nouns.prompt',
}

/** 检查结果按资料类型展示条目数（UI-05 §9.2；顺序固定，数值来自解析结果） */
const TYPE_COUNT_ORDER = [
  { type: 'Script', labelKey: 'docs.import.typeCount.script' },
  { type: 'Character', labelKey: 'docs.import.typeCount.character' },
  { type: 'Scene', labelKey: 'docs.import.typeCount.scene' },
  { type: 'Prop', labelKey: 'docs.import.typeCount.prop' },
  { type: 'Shot', labelKey: 'docs.import.typeCount.shot' },
  { type: 'Prompt', labelKey: 'docs.import.typeCount.prompt' },
] as const

const STATUS_LABEL_KEYS: Record<DocUiStatus, string> = {
  normal: 'docs.status.normal',
  warning: 'docs.status.warning',
  error: 'docs.status.error',
  pending: 'docs.status.pending',
}

const STATUS_CLASS: Record<DocUiStatus, string> = {
  normal: 'c-ok',
  warning: 'c-pending',
  error: 'c-missing',
  pending: 'c-conflict',
}

/**
 * 预览条目与问题分类的匹配标签（只用于 previewItemOf 的等值判断，不展示给用户）。
 * 展示统一走 docs.types.*，避免界面语言影响匹配结果。
 */
const TYPE_MATCH_LABEL: Record<string, string> = {
  Project: '项目',
  Episode: '分集',
  Script: '剧本',
  SceneOccurrence: '场次',
  Character: '角色',
  Scene: '场景',
  Prop: '道具',
  Shot: '分镜',
  Prompt: '提示词',
  Relationship: '关系',
  Issue: '待确认',
}

const CATEGORY_MATCH_LABEL: Record<string, string> = {
  script: '剧本',
  character: '角色',
  scene: '场景',
  prop: '道具',
  shot: '分镜',
  prompt: '提示词',
  episode: '分集',
  project: '项目',
}

/** 对象类型（英文枚举）→ docs.types.* 展示 key */
const TYPE_LABEL_KEYS: Record<string, string> = {
  Project: 'docs.types.project',
  Episode: 'docs.types.episode',
  Script: 'docs.types.script',
  SceneOccurrence: 'docs.types.sceneOccurrence',
  Character: 'docs.types.character',
  Scene: 'docs.types.scene',
  Prop: 'docs.types.prop',
  Shot: 'docs.types.shot',
  Prompt: 'docs.types.prompt',
  Relationship: 'docs.types.relationship',
  Issue: 'docs.types.issue',
}

/** 资料分类 id → docs.types.* 展示 key */
const CATEGORY_LABEL_KEYS: Record<string, string> = {
  script: 'docs.types.script',
  character: 'docs.types.character',
  scene: 'docs.types.scene',
  prop: 'docs.types.prop',
  shot: 'docs.types.shot',
  prompt: 'docs.types.prompt',
  episode: 'docs.types.episode',
  project: 'docs.types.project',
  scene_occurrence: 'docs.types.sceneOccurrence',
  relationship: 'docs.types.relationship',
  issue: 'docs.types.issue',
}

function typeText(type: string): string {
  const key = TYPE_LABEL_KEYS[type]
  return key ? i18n.t(key) : type
}

function categoryText(category: string): string {
  const key = CATEGORY_LABEL_KEYS[category]
  return key ? i18n.t(key) : category
}

/** 与旧逻辑一致：先查分类标签，再查对象类型标签，都查不到用原值 */
function categoryOrTypeText(raw: string): string {
  const key = CATEGORY_LABEL_KEYS[raw] ?? TYPE_LABEL_KEYS[raw]
  return key ? i18n.t(key) : raw
}

function statusText(status: DocUiStatus): string {
  return i18n.t(STATUS_LABEL_KEYS[status])
}

function issueLevelText(level: string): string {
  return level === 'error'
    ? i18n.t('docs.import.level.error')
    : level === 'warning'
      ? i18n.t('docs.import.level.warning')
      : i18n.t('docs.import.level.info')
}

/** 提示词类型标签（@shared/prompt-draft 的中文标签在页面内按当前语言映射） */
function promptTypeText(promptType: string): string {
  const v = (promptType ?? '').trim()
  if (!v) return i18n.t('docs.promptTypes.prompt')
  if (v.toLowerCase() === 'image') return i18n.t('docs.promptTypes.image')
  if (v.toLowerCase() === 'video') return i18n.t('docs.promptTypes.video')
  return v
}

/** 提示词用途标签（同上） */
function promptPurposeText(purpose: string | null | undefined): string {
  const v = (purpose ?? '').trim()
  if (!v) return i18n.t('docs.promptPurposes.unlabeled')
  if (v === 'anchor') return i18n.t('docs.promptPurposes.anchor')
  if (v === 'shot_image') return i18n.t('docs.promptPurposes.shotImage')
  if (v === 'shot_video') return i18n.t('docs.promptPurposes.shotVideo')
  return v
}

const SUPPORTED = new Set(['md', 'markdown', 'txt', 'json', 'csv', 'xlsx', 'xls'])

/**
 * A-18：在预览条目里找到问题所属的那条资料（左侧问题 → 右侧内容）。
 * 分类名与对象类型可能是中文标签或英文枚举，按两种写法各匹配一次。
 */
function previewItemOf(
  preview: DocImportPreviewResult,
  issue: DocImportIssueRow,
): DocImportPreviewItem | null {
  return preview.items.find((it) =>
    it.objectId === issue.objectBizId &&
    (it.objectType.toLowerCase().replace(/_/g, '') === issue.category.replace(/_/g, '') ||
      TYPE_MATCH_LABEL[it.objectType] === (CATEGORY_MATCH_LABEL[issue.category] ?? ''))) ?? null
}

/**
 * A-01 面板宽度（UI-05 §7.1 / §17）：拖动改宽、min/max、按页面持久化、可恢复默认。
 * 左分类 220（窄屏可缩到 200，最大 280）；右详情默认 360 / 最小 300 / 最大 480。
 * 三个键都带 `wb.ui05.` 前缀，与其它页面分开存。
 */
const DOC_LEFT_SPEC: PanelSpec = { min: 200, max: 280, def: 220 }
const DOC_DETAIL_SPEC: PanelSpec = { min: 300, max: 480, def: 360 }
const DOC_LEFT_KEY = 'wb.ui05.left'
const DOC_DETAIL_KEY = 'wb.ui05.detail'
const DOC_DETAIL_OPEN_KEY = 'wb.ui05.detailOpen'

const ACTION_LABEL_KEYS: Record<string, string> = {
  create: 'docs.import.action.create',
  update: 'docs.import.action.update',
  skip: 'docs.import.action.skip',
  conflict: 'docs.import.action.conflict',
  clear: 'docs.import.action.clear',
  error: 'docs.import.action.error',
}

function actionText(action: string): string {
  const key = ACTION_LABEL_KEYS[action]
  return key ? i18n.t(key) : action
}

const ACTION_CLASS: Record<string, string> = {
  create: 'c-ok',
  update: 'c-pending',
  skip: 'c-orphan',
  conflict: 'c-conflict',
  clear: 'c-conflict',
  error: 'c-missing',
}

interface Editor {
  mode: 'create' | 'edit'
  bizId: string
  category: DocCategory
  values: Record<string, string>
  orig: Record<string, string>
  ctx: Record<string, string>
  updatedAt?: number
  error: string | null
  busy: boolean
}

/** 列表「名称」列就地编辑（任务 5b / 功能设计 5.4「表格快速编辑」） */
interface QuickEdit {
  id: string
  category: Exclude<DocUiCategory, 'all'>
  field: string
  value: string
  orig: string
  /** 这一行读出来时的 updated_at —— 保存时原样带回做冲突检查 */
  updatedAt: number
  error: string | null
}

interface DeleteAsk {
  category: DocCategory
  bizId: string
  label: string
  error: string | null
  busy: boolean
}

interface PickFile {
  path: string
  name: string
  format: string
  supported: boolean
  size: number
  /** 解析后的状态（阶段 1 为空） */
  parsed: 'pending' | 'parsed' | 'failed'
  message?: string
}

type WizardStage = 'files' | 'parsing' | 'check' | 'confirm' | 'result'

const PARSE_PHASE_KEYS = [
  'docs.import.parsePhases.read',
  'docs.import.parsePhases.structure',
  'docs.import.parsePhases.content',
  'docs.import.parsePhases.check',
]

function refTargetFor(field: EditField, ctx: Record<string, string>): DocCategory | null {
  if (field.ref) return field.ref
  if (!field.refFrom) return null
  const v = (ctx[field.refFrom] ?? '').trim()
  if (field.refFrom === 'relation_kind') {
    return relationEndCategory(v || 'character_relation', field.key === 'source_biz_id' ? 'source' : 'target')
  }
  return categoryOfObjectType(v)
}

function rawOf(detail: DocDetailResult): Record<string, string> {
  const out: Record<string, string> = {}
  for (const f of detail.fields) out[f.key] = f.raw ?? f.value
  return out
}

function timeText(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '—'
  try {
    const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN'
    return new Date(ts).toLocaleString(locale)
  } catch {
    return '—'
  }
}

function sizeText(n: number): string {
  if (!n) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/** 详情里「相关提示词」只对角色 / 场景 / 道具开放（与 Main 的校验一致） */
const RELATED_PROMPT_CATEGORIES = new Set<string>(['character', 'scene', 'prop'])

/** 提示词内容前 N 字（换行压成空格，避免详情行被撑开） */
function cutOneLine(text: string, max = 40): string {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max)}…` : t
}

function baseName(p: string): string {
  const parts = p.split(/[\\/]/)
  return parts[parts.length - 1] || p
}

function extOf(p: string): string {
  const name = baseName(p)
  const i = name.lastIndexOf('.')
  return i < 0 ? '' : name.slice(i + 1).toLowerCase()
}

function errText(e: unknown): string {
  if (e instanceof Error) return e.message
  return String(e)
}

/**
 * A-23：数据库保存失败必须显示固定文案，不得把 SQLite 原文直接当作成功以外的
 * 用户提示（原始信息折叠到「详情」里）。其它失败仍显示主进程返回的原因。
 */
function docSaveFailure(e: unknown): string | null {
  const code = typeof (e as { code?: unknown })?.code === 'string' ? String((e as { code: string }).code) : ''
  if (code === 'dbWriteFailed' || code === 'dbError') return i18n.t('docs.errors.saveFailed')
  const msg = errText(e)
  if (/SQLITE_|database is locked|disk I\/O error|database disk image is malformed|constraint failed/i.test(msg)) {
    return i18n.t('docs.errors.saveFailed')
  }
  return null
}

/** 导入记录状态（UI-05 §12.2：成功 / 部分成功 / 失败） */
function recordStatus(p: DocImportPackageRow): { label: string; cls: string } {
  if (p.status !== 'confirmed') {
    return {
      label: p.status === 'previewed' ? i18n.t('docs.records.status.previewing') : i18n.t('docs.records.status.incomplete'),
      cls: 'c-orphan',
    }
  }
  const failed = Number(p.summary?.error ?? 0)
  const done = Number(p.summary?.create ?? 0) + Number(p.summary?.update ?? 0)
  if (failed > 0) {
    return done > 0
      ? { label: i18n.t('docs.records.status.partial'), cls: 'c-pending' }
      : { label: i18n.t('docs.records.status.failed'), cls: 'c-missing' }
  }
  return { label: i18n.t('docs.records.status.succeeded'), cls: 'c-ok' }
}

/** 全局搜索 / 资产来源跳转定位：切到资料管理并带关键词或直接打开某条资料（token 每次变化都重新应用） */
export interface DocPanelFocus {
  category?: string
  keyword: string
  /** B-13：直接定位到这条资料的详情（资产工作台「打开来源资料」用） */
  bizId?: string
  token: number
}

export default function DocPanel({ focus }: { focus?: DocPanelFocus | null } = {}): React.JSX.Element {
  const { t } = useTranslation()
  const { root } = useProject()
  const [category, setCategory] = useState<DocUiCategory>('all')
  const [keyword, setKeyword] = useState('')
  const [debounced, setDebounced] = useState('')
  const [status, setStatus] = useState<DocUiStatusFilter>('all')
  const [sort, setSort] = useState<DocUiSort>('updated_desc')
  const [rows, setRows] = useState<DocUiRow[]>([])
  const [counts, setCounts] = useState<DocUiCounts>({ all: 0, script: 0, character: 0, scene: 0, prop: 0, shot: 0, prompt: 0, import: 0 })
  const [listLoading, setListLoading] = useState(false)
  const [listError, setListError] = useState<string | null>(null)

  const [selected, setSelected] = useState<{ id: string; category: Exclude<DocUiCategory, 'all'> } | null>(null)
  const [detail, setDetail] = useState<DocDetailResult | null>(null)
  const [detailError, setDetailError] = useState<string | null>(null)
  // A-01：按页面持久化的面板布局（分类栏宽度 / 详情宽度 / 详情折叠）
  const [detailOpen, setDetailOpen] = useState(() =>
    readPanelBool(localStorage, DOC_DETAIL_OPEN_KEY, window.innerWidth >= 1360))
  const [leftWidth, setLeftWidth] = useState(() =>
    readPanelWidth(
      localStorage,
      DOC_LEFT_KEY,
      DOC_LEFT_SPEC,
      defaultPanelWidth(DOC_LEFT_SPEC, window.innerWidth < 1360, 200),
    ))
  const [detailWidth, setDetailWidth] = useState(() =>
    readPanelWidth(localStorage, DOC_DETAIL_KEY, DOC_DETAIL_SPEC))
  const [versions, setVersions] = useState<DocVersionRow[] | null>(null)
  const [versionError, setVersionError] = useState<string | null>(null)
  /** 角色 / 场景 / 道具详情里的「相关提示词」（只读，点一条跳到提示词详情） */
  const [relatedPrompts, setRelatedPrompts] = useState<DocRelatedPrompt[]>([])
  const [relatedError, setRelatedError] = useState<string | null>(null)

  const [editor, setEditor] = useState<Editor | null>(null)
  /** 「全部资料」下点 +新增 时先选类型 */
  const [typePickOpen, setTypePickOpen] = useState(false)
  const [quick, setQuick] = useState<QuickEdit | null>(null)
  const [quickError, setQuickError] = useState<string | null>(null)
  const quickBusy = useRef(false)
  const quickCanceled = useRef(false)
  /** 当前正在就地编辑的行（防止上一条的异步回调关掉下一条的输入框） */
  const quickIdRef = useRef<string | null>(null)
  const [options, setOptions] = useState<Partial<Record<DocCategory, { id: string; name: string }[]>>>({})
  const [deleteAsk, setDeleteAsk] = useState<DeleteAsk | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** A-21：行尾「⋯」菜单（详情 / 编辑 / 版本 / 删除），与右侧详情面板共用 handler */
  const [rowMenuId, setRowMenuId] = useState<string | null>(null)
  const [rowAction, setRowAction] = useState<{
    id: string
    category: Exclude<DocUiCategory, 'all'>
    action: 'edit' | 'versions' | 'delete'
  } | null>(null)

  // ---------- 导入流程 ----------
  const [wizardOpen, setWizardOpen] = useState(false)
  const [stage, setStage] = useState<WizardStage>('files')
  const [files, setFiles] = useState<PickFile[]>([])
  const [preview, setPreview] = useState<DocImportPreviewResult | null>(null)
  const [issueSel, setIssueSel] = useState<number | null>(null)
  const [decisions, setDecisions] = useState<Record<string, DocImportChoiceAction>>({})
  const [warningsOk, setWarningsOk] = useState(false)
  const [report, setReport] = useState<DocImportReport | null>(null)
  const [wizardError, setWizardError] = useState<string | null>(null)
  /** A-23：数据库保存失败的原始信息，折叠在「详情」里 */
  const [wizardErrorRaw, setWizardErrorRaw] = useState<string | null>(null)
  /** A-19：导入单文件上限来自系统设置（打开向导时读取，界面显示与主进程校验同源） */
  const [maxFileBytes, setMaxFileBytes] = useState(DOC_IMPORT_MAX_BYTES_DEFAULT)
  /** 拖拽进入文件区的视觉反馈（UI-05 导入对话框） */
  const [dropActive, setDropActive] = useState(false)
  const [busy, setBusy] = useState(false)
  /** Esc / 取消关闭导入向导时，有未保存内容先确认（UI-05 §15.12） */
  const [discardAsk, setDiscardAsk] = useState(false)

  // ---------- 整理创作资料（免费 AI 指令） ----------
  const [guideOpen, setGuideOpen] = useState(false)

  // ---------- 导入记录 ----------
  const [recordsOpen, setRecordsOpen] = useState(false)
  const [packages, setPackages] = useState<DocImportPackageRow[]>([])
  const [pkgDetail, setPkgDetail] = useState<DocImportPackageDetail | null>(null)
  const [recordsError, setRecordsError] = useState<string | null>(null)

  const timer = useRef<number | null>(null)
  /** A-18：检查结果右侧滚动容器（点问题后滚到对应字段 / 条目顶部） */
  const checkRightRef = useRef<HTMLDivElement>(null)

  // 全局搜索结果跳转：定位到对应分类并填入关键词；不改变其它页面行为
  // B-13：带 bizId 时直接选中的那条资料并展开详情（不是只切到分类）
  useEffect(() => {
    if (!focus) return
    const cat = focus.category
    const valid = cat === 'script' || cat === 'character' || cat === 'scene' || cat === 'prop'
      || cat === 'shot' || cat === 'prompt'
    const nextCategory = valid ? cat : 'all'
    setCategory(nextCategory)
    if (focus.bizId && valid) {
      setKeyword('')
      setSelected({ id: focus.bizId, category: cat as Exclude<DocUiCategory, 'all'> })
      setDetailOpen(true)
      return
    }
    setKeyword(focus.keyword)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.token])

  // A-01：布局持久化（每个面板一个键，按页面分开）
  useEffect(() => {
    savePanelWidth(localStorage, DOC_LEFT_KEY, leftWidth, DOC_LEFT_SPEC)
  }, [leftWidth])
  useEffect(() => {
    savePanelWidth(localStorage, DOC_DETAIL_KEY, detailWidth, DOC_DETAIL_SPEC)
  }, [detailWidth])
  useEffect(() => {
    savePanelBool(localStorage, DOC_DETAIL_OPEN_KEY, detailOpen)
  }, [detailOpen])

  /** A-01：恢复默认布局 —— 清掉本页记忆，宽高回到 UI-05 的默认值 */
  function resetLayout(): void {
    clearPanelKey(localStorage, DOC_LEFT_KEY)
    clearPanelKey(localStorage, DOC_DETAIL_KEY)
    clearPanelKey(localStorage, DOC_DETAIL_OPEN_KEY)
    const compact = window.innerWidth < 1360
    setLeftWidth(defaultPanelWidth(DOC_LEFT_SPEC, compact, 200))
    setDetailWidth(DOC_DETAIL_SPEC.def)
    setDetailOpen(!compact)
    setNotice(i18n.t('docs.notices.layoutReset'))
  }

  const loadCenter = useCallback(async (): Promise<void> => {
    const r = root.trim()
    if (!r) { setRows([]); return }
    setListLoading(true)
    try {
      const res = await window.api.query('doc.center', {
        root: r,
        category,
        keyword: debounced.trim() || undefined,
        status,
        sort,
      })
      setRows(res.rows)
      setCounts(res.counts)
      setListError(null)
      setSelected((cur) => {
        if (cur && res.rows.some((x) => x.id === cur.id && x.category === cur.category)) return cur
        const first = res.rows[0]
        return first ? { id: first.id, category: first.category } : null
      })
    } catch (e) {
      setRows([])
      setListError(errText(e))
    } finally {
      setListLoading(false)
    }
  }, [root, category, debounced, status, sort])

  // 搜索 250 ms 防抖（UI-05 §6.1）
  useEffect(() => {
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setDebounced(keyword), 250)
    return () => { if (timer.current) window.clearTimeout(timer.current) }
  }, [keyword])

  useEffect(() => { void loadCenter() }, [loadCenter])

  // 详情
  useEffect(() => {
    const r = root.trim()
    if (!r || !selected) { setDetail(null); return }
    let alive = true
    setDetailError(null)
    setVersions(null)
    setVersionError(null)
    void (async () => {
      try {
        const d = await window.api.query('doc.detail', { root: r, category: selected.category, id: selected.id })
        if (alive) setDetail(d)
      } catch (e) {
        if (alive) { setDetail(null); setDetailError(errText(e)) }
      }
    })()
    return () => { alive = false }
  }, [root, selected])

  // A-21：行菜单先选中该行，等详情加载完再执行（编辑 / 版本 / 删除都需要 detail）
  useEffect(() => {
    if (!rowAction || !detail || !selected) return
    if (selected.id !== rowAction.id || selected.category !== rowAction.category) return
    const act = rowAction.action
    setRowAction(null)
    if (act === 'edit') startEdit()
    else if (act === 'versions') void showVersions()
    else {
      setDeleteAsk({
        category: selected.category,
        bizId: selected.id,
        label: detail.type,
        error: null,
        busy: false,
      })
    }
    // startEdit / showVersions 是组件内的函数声明，不放进依赖避免重复触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail, selected, rowAction])

  // 行菜单点外部 / Esc 关闭
  useEffect(() => {
    if (!rowMenuId) return
    const onDown = (e: MouseEvent): void => {
      const target = e.target as HTMLElement | null
      if (target?.closest('.doc-row-menu') || target?.closest('.doc-row-more')) return
      setRowMenuId(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setRowMenuId(null)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [rowMenuId])

  // 相关提示词（只查角色 / 场景 / 道具）：按 owner_type + owner_biz_id 取 doc_prompt
  useEffect(() => {
    const r = root.trim()
    const cat = selected?.category
    setRelatedPrompts([])
    setRelatedError(null)
    if (!r || !selected || !cat || !RELATED_PROMPT_CATEGORIES.has(cat)) return
    let alive = true
    void (async () => {
      try {
        const rows = await window.api.query('doc.relatedPrompts', {
          root: r,
          category: cat as DocRelatedPromptCategory,
          bizId: selected.id,
        })
        if (alive) setRelatedPrompts(rows)
      } catch (e) {
        if (alive) {
          setRelatedPrompts([])
          setRelatedError(errText(e))
        }
      }
    })()
    return () => { alive = false }
  }, [root, selected])

  // 引用下拉候选
  const editorRefCats = useMemo((): DocCategory[] => {
    if (!editor) return []
    const ctx = { ...editor.ctx, ...editor.values }
    const cats = new Set<DocCategory>()
    for (const f of EDIT_FIELDS[editor.category]) {
      const t = refTargetFor(f, ctx)
      if (t) cats.add(t)
    }
    return [...cats]
  }, [editor])

  useEffect(() => {
    const r = root.trim()
    if (!r || !editor) return
    for (const cat of editorRefCats) {
      if (options[cat]) continue
      const five = ['script', 'character', 'scene', 'prop', 'shot', 'prompt'].includes(cat)
      const req = five
        ? window.api.query('doc.center', { root: r, category: cat as Exclude<DocUiCategory, 'all'> })
          .then((res) => res.rows.map((x) => ({ id: x.id, name: x.name })))
        : window.api.query('doc.list', { root: r, category: cat })
          .then((res) => res.rows.map((x) => ({ id: x.id, name: x.name })))
      void req
        .then((rows) => setOptions((m) => ({ ...m, [cat]: rows })))
        .catch(() => setOptions((m) => ({ ...m, [cat]: [] })))
    }
  }, [root, editor, editorRefCats, options])

  function pickCategory(next: DocUiCategory): void {
    if (next === category) return
    setCategory(next)
    setSelected(null)
    setDetail(null)
    setVersions(null)
    setNotice(null)
  }

  /**
   * 点「相关提示词」里的一条：切到左侧「提示词」分类并打开这条提示词详情。
   * 同时清掉搜索词 / 状态筛选 —— 否则目标可能不在列表里，选中会被首行顶掉。
   */
  function openPrompt(p: DocRelatedPrompt): void {
    setNotice(null)
    setKeyword('')
    setDebounced('')
    setStatus('all')
    setDetailOpen(true)
    setCategory('prompt')
    setSelected({ id: p.bizId, category: 'prompt' })
  }

  // ---------- 编辑 / 删除 ----------

  function startEdit(): void {
    if (!detail || !selected) return
    const ctx = rawOf(detail)
    const values: Record<string, string> = {}
    for (const f of EDIT_FIELDS[selected.category]) values[f.key] = ctx[f.key] ?? ''
    setEditor({
      mode: 'edit',
      bizId: selected.id,
      category: selected.category,
      values,
      orig: { ...values },
      ctx,
      updatedAt: detail.updatedAt,
      error: null,
      busy: false,
    })
  }

  /**
   * 新增资料（任务 5b / 功能设计 5.4）：与编辑弹窗同一套 EDIT_FIELDS 表单，
   * 正式 ID 由 `doc.create` 分配；必填校验与错误提示也沿用编辑弹窗（由 Main 抛）。
   */
  function startCreate(cat: DocCategory): void {
    if (!EDIT_FIELDS[cat] || EDIT_FIELDS[cat].length === 0) {
      setNotice(i18n.t('docs.notices.createUnsupported'))
      return
    }
    const values: Record<string, string> = {}
    for (const f of EDIT_FIELDS[cat]) values[f.key] = ''
    setQuick(null)
    setQuickError(null)
    setTypePickOpen(false)
    setEditor({
      mode: 'create',
      bizId: '',
      category: cat,
      values,
      orig: {},
      ctx: {},
      error: null,
      busy: false,
    })
  }

  /** 分类栏底部「+ 新增」：当前分类已选就按它建；在「全部资料」先选类型 */
  function openCreate(): void {
    if (!root.trim()) { setNotice(i18n.t('docs.notices.selectProject')); return }
    if (category === 'all') { setTypePickOpen(true); return }
    startCreate(category)
  }

  async function saveEditor(): Promise<void> {
    if (!editor) return
    const r = root.trim()
    if (!r) return
    setEditor({ ...editor, busy: true, error: null })
    if (editor.mode === 'create') {
      try {
        const res = await window.api.cmd('doc.create', {
          root: r,
          category: editor.category,
          fields: editor.values,
        })
        setEditor(null)
        setNotice(i18n.t('docs.notices.created'))
        await loadCenter()
        setSelected({ id: res.bizId, category: editor.category as Exclude<DocUiCategory, 'all'> })
      } catch (e) {
        setEditor({ ...editor, busy: false, error: errText(e) })
      }
      return
    }
    const changed: Record<string, string> = {}
    for (const [k, v] of Object.entries(editor.values)) {
      if ((editor.orig[k] ?? '') !== v) changed[k] = v
    }
    if (Object.keys(changed).length === 0) { setEditor(null); setNotice(i18n.t('docs.notices.noChanges')); return }
    try {
      await window.api.cmd('doc.update', {
        root: r,
        category: editor.category,
        bizId: editor.bizId,
        fields: changed,
        expectedUpdatedAt: editor.updatedAt,
      })
      setEditor(null)
      setNotice(i18n.t('docs.notices.saved'))
      await loadCenter()
      setSelected({ id: editor.bizId, category: editor.category as Exclude<DocUiCategory, 'all'> })
    } catch (e) {
      setEditor({ ...editor, busy: false, error: errText(e) })
    }
  }

  // ---------- 表格快速编辑（名称列） ----------

  async function startQuick(row: DocUiRow): Promise<void> {
    const field = quickEditFieldOf(row.category)
    const r = root.trim()
    if (!field || !r) return
    // 列表的 name 是截断后的展示值；进编辑前读一次详情拿原值与真实 updatedAt，
    // 否则「保存」会把省略号写进库里。
    try {
      const d = await window.api.query('doc.detail', {
        root: r,
        category: row.category,
        id: row.id,
      })
      const hit = d.fields.find((x) => x.key === field)
      const value = hit?.raw ?? hit?.value ?? ''
      quickBusy.current = false
      quickCanceled.current = false
      quickIdRef.current = row.id
      setQuickError(null)
      setQuick({
        id: row.id,
        category: row.category,
        field,
        value,
        orig: value,
        updatedAt: d.updatedAt,
        error: null,
      })
    } catch (e) {
      setQuickError(errText(e))
    }
  }

  function cancelQuick(): void {
    quickCanceled.current = true
    quickBusy.current = false
    quickIdRef.current = null
    setQuick(null)
    setQuickError(null)
  }

  /**
   * 就地保存：走 `doc.update`，带 updatedAt 冲突保护；
   * 冲突提示与详情编辑一致（直接显示 Main 的错误文案），且**不写库**。
   */
  async function saveQuick(): Promise<void> {
    const r = root.trim()
    if (!quick || !r || quickBusy.current || quickCanceled.current) return
    if (quick.value === quick.orig) {
      quickIdRef.current = null
      setQuick(null)
      return
    }
    quickBusy.current = true
    const mine = quick.id
    if (quickIdRef.current === mine) setQuickError(null)
    try {
      await window.api.cmd('doc.update', {
        root: r,
        category: quick.category,
        bizId: quick.id,
        fields: { [quick.field]: quick.value },
        expectedUpdatedAt: quick.updatedAt,
      })
      await loadCenter()
      // 已经切到别的行去编辑时，只刷新列表，不抢焦点也不关别人的输入框
      if (quickIdRef.current === mine) {
        quickIdRef.current = null
        setQuick((cur) => (cur && cur.id === mine ? null : cur))
        setNotice(i18n.t('docs.notices.saved'))
        setSelected({ id: quick.id, category: quick.category })
      }
    } catch (e) {
      // 冲突时保留输入框：旧 updatedAt 还在，重试仍会冲突，不会被静默覆盖
      if (quickIdRef.current === mine) setQuickError(errText(e))
      else setNotice(i18n.t('docs.notices.previousRenameFailed', { error: errText(e) }))
    } finally {
      quickBusy.current = false
    }
  }

  async function confirmDelete(): Promise<void> {
    if (!deleteAsk) return
    const r = root.trim()
    if (!r) return
    setDeleteAsk({ ...deleteAsk, busy: true, error: null })
    try {
      await window.api.cmd('doc.delete', { root: r, category: deleteAsk.category, bizId: deleteAsk.bizId })
      setDeleteAsk(null)
      setSelected(null)
      setDetail(null)
      setNotice(i18n.t('docs.notices.deleted'))
      await loadCenter()
    } catch (e) {
      setDeleteAsk({ ...deleteAsk, busy: false, error: errText(e) })
    }
  }

  async function showVersions(): Promise<void> {
    const r = root.trim()
    if (!r || !selected) return
    setVersionError(null)
    if (versions) { setVersions(null); return }
    try {
      const list = await window.api.query('doc.versions', {
        root: r,
        category: selected.category,
        bizId: selected.id,
      })
      setVersions(list)
    } catch (e) {
      setVersionError(errText(e))
    }
  }

  // ---------- 整理创作资料 ----------

  function openGuide(): void {
    if (!root.trim()) { setNotice(i18n.t('docs.notices.selectProject')); return }
    setGuideOpen(true)
  }

  // ---------- 导入向导 ----------

  function openWizard(): void {
    if (!root.trim()) { setNotice(i18n.t('docs.notices.selectProject')); return }
    setWizardOpen(true)
    setStage('files')
    setFiles([])
    setPreview(null)
    setDecisions({})
    setWarningsOk(false)
    setReport(null)
    setWizardError(null)
    setIssueSel(null)
    // A-19：每次打开向导都读当前设置，避免界面还显示上次的上限
    void window.api.query('settings.get', {})
      .then((s) => setMaxFileBytes(s.docImportMaxBytes))
      .catch(() => { /* 读不到按共享默认值显示，实际校验仍由主进程同口径执行 */ })
  }

  function closeWizard(): void {
    setDiscardAsk(false)
    setWizardOpen(false)
    setPreview(null)
    setReport(null)
  }

  /** 向导里已有选择/解析结果但还没正式写入 → 关闭前必须确认 */
  const wizardDirty = stage !== 'result' && files.length > 0
  const editorDirty = editor !== null && (
    editor.mode === 'create'
      ? Object.values(editor.values).some((v) => String(v).trim() !== '')
      : Object.entries(editor.values).some(([k, v]) => (editor.orig[k] ?? '') !== v)
  )
  const quickDirty = quick !== null && quick.value !== quick.orig
  useUnsavedChanges('docs', editorDirty || quickDirty || wizardDirty, t('docs.unsavedChanges'))

  function requestCloseWizard(): void {
    if (wizardDirty) { setDiscardAsk(true); return }
    closeWizard()
  }

  // 导入向导 Esc 关闭；确认框打开时不再处理，避免一次 Esc 关两层
  useEffect(() => {
    if (!wizardOpen || discardAsk) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      requestCloseWizard()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wizardOpen, discardAsk, stage, files.length])

  // 导入记录只有查看，没有未保存修改：Esc 直接关闭
  useEffect(() => {
    if (!recordsOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      setRecordsOpen(false)
      setPkgDetail(null)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [recordsOpen])

  async function pickFiles(): Promise<void> {
    const r = root.trim()
    if (!r) return
    setWizardError(null)
    try {
      const res = await window.api.cmd('docImport.pickFiles', { root: r })
      if (res.canceled) return
      addPaths(res.filePaths)
    } catch (e) {
      setWizardError(errText(e))
    }
  }

  function addPaths(paths: string[]): void {
    setFiles((cur) => {
      const next = [...cur]
      for (const p of paths) {
        if (next.some((f) => f.path === p)) continue
        const format = extOf(p)
        next.push({
          path: p,
          name: baseName(p),
          format,
          supported: SUPPORTED.has(format),
          size: 0,
          parsed: 'pending',
          ...(SUPPORTED.has(format) ? {} : { message: i18n.t('docs.import.unsupportedFormat') }),
        })
      }
      return next
    })
  }

  function removeFile(path: string): void {
    setFiles((cur) => cur.filter((f) => f.path !== path))
  }

  /**
   * 拖拽进来的文件 → 绝对路径。
   * Renderer 不碰 fs；路径只能问 preload（Electron `webUtils.getPathForFile`）。
   * 取不到（浏览器测试台 / 非本地文件）时返回空数组，界面回退到「点击选择文件」。
   */
  function onDropFiles(fileList: FileList | null): void {
    setDropActive(false)
    const all = fileList ? Array.from(fileList) : []
    if (all.length === 0) return
    const paths: string[] = []
    for (const f of all) {
      const p = window.api.files.pathForFile(f)
      if (p) paths.push(p)
    }
    if (paths.length === 0) {
      setWizardError(i18n.t('docs.import.drop.noPath'))
      return
    }
    if (paths.length < all.length) {
      setWizardError(i18n.t('docs.import.drop.someSkipped', { count: all.length - paths.length }))
    } else {
      setWizardError(null)
    }
    addPaths(paths)
  }

  async function startParse(): Promise<void> {
    if (files.length === 0) return
    const r = root.trim()
    if (!r) return
    setStage('parsing')
    setWizardError(null)
    try {
      const res = await window.api.cmd('docImport.previewFiles', {
        root: r,
        filePaths: files.map((f) => f.path),
      })
      setPreview(res)
      // 用解析结果补全文件大小 / 状态
      setFiles((cur) => cur.map((f) => {
        const hit = res.files.find((x) => x.fileName === f.name)
        return hit
          ? { ...f, size: hit.size, parsed: hit.status, message: hit.message ?? f.message }
          : f
      }))
      // 新预览 = 新决策：不预置任何默认值。conflict / update / clear 必须由用户逐条表态，
      // 否则 blockingConflicts 会挡住确认（旧逻辑默认 keep ≈ 静默跳过，正是资料丢失的原因）。
      setDecisions({})
      setWarningsOk(false)
      setStage('check')
    } catch (e) {
      setWizardError(errText(e))
      setStage('files')
    }
  }

  const issueCounts = useMemo(() => {
    const out = { error: 0, warning: 0, info: 0 }
    for (const i of preview?.issues ?? []) out[i.level]++
    return out
  }, [preview])

  const typeCount = useMemo(() => {
    if (!preview) return 0
    return new Set(preview.items.map((i) => i.objectType)).size
  }, [preview])

  const duplicateItems = useMemo(
    () => (preview?.items ?? []).filter((it) => it.action === 'update' || it.action === 'conflict' || it.action === 'clear'),
    [preview],
  )

  /**
   * A-18：当前选中问题的定位目标。
   * 字段命中 → 高亮字段行并滚到它；未命中 / 文件级问题 → 滚到条目顶部并提示。
   */
  const issueFocus = useMemo(() => {
    if (!preview || issueSel === null) return null
    const issue = preview.issues.find((i) => i.id === issueSel)
    if (!issue) return null
    const item = previewItemOf(preview, issue)
    const target = resolveIssueField(item?.fields ?? [], issue.fieldPath)
    return { issue, item, target }
  }, [preview, issueSel])

  // 选中问题变化 → 右侧滚动到对应字段（找不到就回条目顶部）
  useEffect(() => {
    const right = checkRightRef.current
    if (!right || !issueFocus) return
    const rows = Array.from(right.querySelectorAll<HTMLElement>('[data-field-path]'))
    const row = issueFocus.target.found ? rows[issueFocus.target.index] ?? null : null
    const rowOffsetTop = row
      ? row.getBoundingClientRect().top - right.getBoundingClientRect().top + right.scrollTop
      : null
    right.scrollTo({
      top: issueScrollTop(issueFocus.target, rowOffsetTop),
      behavior: 'smooth',
    })
  }, [issueFocus])

  /** 确认门槛：还有多少条该表态却没表态（conflict / update / clear） */
  const gate = useMemo(
    () => blockingConflicts(preview?.items ?? [], decisions),
    [preview, decisions],
  )
  /** 门槛提示原文由 @shared/import-confirm 生成中文；界面按当前语言用同一计数重排 */
  const gateText = gate.count > 0 ? t('docs.import.gateBlocked', { count: gate.count }) : null

  function setDecision(it: DocImportPreviewItem, action: DocImportChoiceAction): void {
    setWizardError(null)
    setDecisions((m) => ({ ...m, [decisionKey(it.objectType, it.objectId)]: action }))
  }

  /** 批量表态：全部跳过 / 全部更新（仅 update / conflict；clear 仍要单独选） */
  function applyBulk(kind: 'skip' | 'update'): void {
    if (!preview) return
    setWizardError(null)
    setDecisions((cur) => decideAll(preview.items, cur, kind))
  }

  async function doCommit(): Promise<void> {
    if (!preview) return
    const r = root.trim()
    if (!r) return
    // 防御：按钮虽然 disabled，键盘 / 竞态仍可能走到这里 —— 有未处理冲突一律中止
    const gateNow = blockingConflicts(preview.items, decisions)
    if (gateNow.message) {
      setWizardError(i18n.t('docs.import.gateBlocked', { count: gateNow.count }))
      return
    }
    setBusy(true)
    setWizardError(null)
    setWizardErrorRaw(null)
    try {
      const choices: DocImportChoice[] = []
      for (const it of preview.items) {
        const d = decisions[decisionKey(it.objectType, it.objectId)]
        if (d) choices.push({ objectType: it.objectType, objectId: it.objectId, action: d })
      }
      const rep = await window.api.cmd('docImport.commit', {
        root: r,
        packageId: preview.packageId,
        choices,
      })
      setReport(rep)
      setStage('result')
      await loadCenter()
    } catch (e) {
      // A-23：数据库保存失败给固定文案；原始异常只折叠在详情里，且不得显示成功页
      const friendly = docSaveFailure(e)
      setWizardError(friendly ?? errText(e))
      setWizardErrorRaw(friendly ? errText(e) : null)
    } finally {
      setBusy(false)
    }
  }

  // ---------- 导入记录 ----------

  async function openRecords(): Promise<void> {
    const r = root.trim()
    if (!r) { setNotice(i18n.t('docs.notices.selectProject')); return }
    setRecordsOpen(true)
    setPkgDetail(null)
    setRecordsError(null)
    try {
      setPackages(await window.api.query('docImport.packages', { root: r }))
    } catch (e) {
      setRecordsError(errText(e))
    }
  }

  async function openPkg(id: number): Promise<void> {
    const r = root.trim()
    if (!r) return
    setRecordsError(null)
    try {
      setPkgDetail(await window.api.query('docImport.packageDetail', { root: r, packageId: id }))
    } catch (e) {
      setPkgDetail(null)
      setRecordsError(errText(e))
    }
  }

  async function openLocation(absPath: string | null): Promise<void> {
    if (!absPath) return
    try {
      const r = await window.api.cmd('system.openPath', { path: absPath })
      if (!r.ok) setRecordsError(r.error ?? i18n.t('docs.errors.openFailed'))
    } catch (e) {
      setRecordsError(errText(e))
    }
  }

  // ---------- 渲染 ----------

  return (
    <div className="doc-page">
      <PageTitleBar
        title={t('docs.title')}
        subtitle={t('docs.subtitle')}
        actions={
          <>
            <button className="primary doc-btn-import" onClick={openWizard}>{t('docs.actions.import')}</button>
            <button className="ghost doc-btn-records" onClick={() => void openRecords()}>{t('docs.actions.records')}</button>
            <button className="ghost doc-btn-guide" onClick={openGuide}>{t('docs.actions.organize')}</button>
          </>
        }
      />

      <div
        className={`doc-center${detailOpen ? '' : ' collapsed'}`}
        style={{
          '--doc-left-width': `${leftWidth}px`,
          '--doc-detail-width': `${detailWidth}px`,
        } as CSSProperties}
      >
        <aside className="doc-cats">
          <div className="doc-cats-list">
            {CATS.map((c) => (
              <button
                key={c.id}
                className={`doc-cat${category === c.id ? ' on' : ''}`}
                onClick={() => pickCategory(c.id)}
              >
                <span className="doc-cat-main">
                  <Icon name={c.icon} size={18} />
                  <span className="doc-cat-label">{t(c.labelKey)}</span>
                </span>
                <span className="doc-cat-count">{counts[c.id]}</span>
              </button>
            ))}
          </div>
          <div className="doc-cats-foot">
            <button className="ghost doc-add" onClick={openCreate}>+ {t('docs.actions.add')}</button>
            <button className={`doc-cat${recordsOpen ? ' on' : ''}`} onClick={() => void openRecords()}>
              <span className="doc-cat-main">
                <Icon name="refresh" size={18} />
                <span className="doc-cat-label">{t('docs.actions.importHistory')}</span>
              </span>
              <span className="doc-cat-count">{counts.import}</span>
            </button>
          </div>
        </aside>

        <PanelSplitter
          label={t('docs.splitter.categories')}
          side="left"
          width={leftWidth}
          spec={DOC_LEFT_SPEC}
          onChange={setLeftWidth}
          className="doc-splitter-left"
        />

        <section className="doc-list-pane">
          <div className="doc-list-toolbar">
            <input
              className="doc-search"
              placeholder={t('docs.search.placeholder')}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
            />
            <select className="doc-select" value={status} onChange={(e) => setStatus(e.target.value as DocUiStatusFilter)}>
              <option value="all">{t('docs.filter.allStatus')}</option>
              <option value="normal">{t('docs.status.normal')}</option>
              <option value="warning">{t('docs.status.warning')}</option>
              <option value="error">{t('docs.status.error')}</option>
              <option value="pending">{t('docs.status.pending')}</option>
            </select>
            <select className="doc-select" value={sort} onChange={(e) => setSort(e.target.value as DocUiSort)}>
              <option value="updated_desc">{t('docs.sort.updatedDesc')}</option>
              <option value="updated_asc">{t('docs.sort.updatedAsc')}</option>
              <option value="name_asc">{t('docs.sort.nameAsc')}</option>
            </select>
            <button className="ghost doc-refresh" onClick={() => void loadCenter()} title={t('docs.actions.refreshTitle')}>{t('docs.actions.refresh')}</button>
            <button
              className="ghost doc-refresh"
              onClick={resetLayout}
              title={t('docs.actions.resetLayoutTitle')}
            >
              {t('docs.actions.resetLayout')}
            </button>
            {!detailOpen && (
              <button className="ghost doc-refresh" onClick={() => setDetailOpen(true)}>{t('docs.actions.expandDetails')}</button>
            )}
          </div>

          <div className="doc-table-head">
            <span className="col-name">{t('docs.columns.name')}</span>
            <span className="col-type">{t('docs.columns.type')}</span>
            <span className="col-source">{t('docs.columns.source')}</span>
            <span className="col-status">{t('docs.columns.status')}</span>
            <span className="col-time">{t('docs.columns.updatedAt')}</span>
            <span className="col-action">{t('docs.columns.actions')}</span>
          </div>

          <div className="doc-table-body">
            {listLoading && <p className="muted doc-pane-msg">{t('docs.list.loading')}</p>}
            {listError && <p className="err doc-pane-msg">{listError}</p>}
            {quickError && <p className="err doc-pane-msg">{quickError}</p>}
            {notice && <p className="muted doc-pane-msg">{notice}</p>}
            {!listLoading && !listError && rows.length === 0 && (
              <EmptyState
                title={keyword.trim()
                  ? t('docs.empty.noMatch')
                  : counts.all === 0
                    ? t('docs.empty.noDocs')
                    : category === 'all'
                      ? t('docs.empty.noDocuments')
                      : t('docs.empty.noCategoryDocs', { category: t(CATEGORY_NOUN_KEYS[category]) })}
                description={!keyword.trim() && counts.all === 0
                  ? t('docs.empty.noDocsHint')
                  : undefined}
                action={!keyword.trim()
                  ? <Button variant="ghost" onClick={openWizard}>{t('docs.actions.import')}</Button>
                  : undefined}
              />
            )}
            {rows.map((row) => {
              const on = selected?.id === row.id && selected?.category === row.category
              return (
                <div
                  key={`${row.category}:${row.id}`}
                  className={`doc-table-row${on ? ' on' : ''}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelected({ id: row.id, category: row.category })}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setSelected({ id: row.id, category: row.category })
                    }
                  }}
                >
                  <span className="col-name">
                    {quick && quick.id === row.id && quick.category === row.category ? (
                      <input
                        className="doc-quick-input"
                        value={quick.value}
                        autoFocus
                        aria-label={t('docs.quickEdit.aria', { type: row.typeLabel })}
                        onChange={(e) => setQuick((cur) => (cur ? { ...cur, value: e.target.value } : cur))}
                        onClick={(e) => e.stopPropagation()}
                        onDoubleClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') { e.preventDefault(); void saveQuick() }
                          if (e.key === 'Escape') { e.preventDefault(); cancelQuick() }
                        }}
                        onBlur={() => void saveQuick()}
                      />
                    ) : (
                      <>
                        <b
                          title={quickEditFieldOf(row.category) ? t('docs.quickEdit.title', { name: row.name }) : row.name}
                          onDoubleClick={(e) => {
                            if (!quickEditFieldOf(row.category)) return
                            e.stopPropagation()
                            void startQuick(row)
                          }}
                        >{row.name}</b>
                        <i className="mono">{row.code !== row.name ? row.code : ''}</i>
                      </>
                    )}
                  </span>
                  <span className="col-type">{row.typeLabel}</span>
                  <span className="col-source">{row.source}</span>
                  <span className="col-status">
                    <span className={`chip ${STATUS_CLASS[row.status]}`}>{statusText(row.status)}</span>
                  </span>
                  <span className="col-time">{timeText(row.updatedAt)}</span>
                  <span className="col-action">
                    <button
                      className="ghost doc-row-btn"
                      onClick={(e) => { e.stopPropagation(); setSelected({ id: row.id, category: row.category }); setDetailOpen(true) }}
                    >
                      {t('docs.row.details')}
                    </button>
                    <span className="doc-row-more-wrap">
                      <Tooltip content={t('docs.row.more')}>
                        <button
                          className="ghost doc-row-more"
                          aria-label={t('docs.row.moreAria', { name: row.name })}
                          aria-haspopup="menu"
                          aria-expanded={rowMenuId === `${row.category}:${row.id}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            const key = `${row.category}:${row.id}`
                            setRowMenuId((cur) => (cur === key ? null : key))
                          }}
                        >
                          ⋯
                        </button>
                      </Tooltip>
                      {rowMenuId === `${row.category}:${row.id}` && (
                        <div className="doc-row-menu" role="menu" onClick={(e) => e.stopPropagation()}>
                          <button
                            role="menuitem"
                            onClick={() => {
                              setSelected({ id: row.id, category: row.category })
                              setDetailOpen(true)
                              setRowMenuId(null)
                            }}
                          >
                            {t('docs.row.viewDetails')}
                          </button>
                          <button
                            role="menuitem"
                            onClick={() => {
                              setSelected({ id: row.id, category: row.category })
                              setDetailOpen(true)
                              setRowMenuId(null)
                              setRowAction({
                                id: row.id,
                                category: row.category as Exclude<DocUiCategory, 'all'>,
                                action: 'edit',
                              })
                            }}
                          >
                            {t('docs.row.edit')}
                          </button>
                          <button
                            role="menuitem"
                            onClick={() => {
                              setSelected({ id: row.id, category: row.category })
                              setDetailOpen(true)
                              setRowMenuId(null)
                              setRowAction({
                                id: row.id,
                                category: row.category as Exclude<DocUiCategory, 'all'>,
                                action: 'versions',
                              })
                            }}
                          >
                            {t('docs.row.versions')}
                          </button>
                          <button
                            role="menuitem"
                            className="danger"
                            onClick={() => {
                              setSelected({ id: row.id, category: row.category })
                              setDetailOpen(true)
                              setRowMenuId(null)
                              setRowAction({
                                id: row.id,
                                category: row.category as Exclude<DocUiCategory, 'all'>,
                                action: 'delete',
                              })
                            }}
                          >
                            {t('docs.row.delete')}
                          </button>
                        </div>
                      )}
                    </span>
                  </span>
                </div>
              )
            })}
          </div>
        </section>

        {detailOpen && (
          <PanelSplitter
            label={t('docs.splitter.details')}
            side="right"
            width={detailWidth}
            spec={DOC_DETAIL_SPEC}
            onChange={setDetailWidth}
            className="doc-splitter-detail"
          />
        )}

        {detailOpen && (
          <section className="doc-detail-pane">
            <div className="doc-detail-top">
              <span className="doc-detail-title">{t('docs.detail.title')}</span>
              <Tooltip content={t('docs.detail.collapse')}>
                <button className="ghost doc-collapse" onClick={() => setDetailOpen(false)} aria-label={t('docs.detail.collapse')}>⟩</button>
              </Tooltip>
            </div>
            {!selected && <EmptyState title={t('docs.detail.selectHint')} />}
            {detailError && <p className="err doc-pane-msg">{detailError}</p>}
            {detail && selected && (
              <>
                <div className="doc-detail-head">
                  <div className="doc-detail-name">
                    <b>{detail.fields.find((f) => f.key === 'name' || f.key === 'title')?.value || selected.id}</b>
                    <span className="doc-detail-id mono">{selected.id}</span>
                  </div>
                  <span className={`chip ${STATUS_CLASS[detail.status ?? 'normal']}`}>
                    {t(`docs.status.${detail.status ?? 'normal'}`)}
                  </span>
                </div>
                <p className="doc-detail-meta">
                  {t('docs.detail.meta', {
                    type: detail.type,
                    version: String(detail.currentVersion ?? 0).padStart(3, '0'),
                    source: detail.source ?? t('docs.detail.unknownSource'),
                  })}
                </p>
                <div className="doc-detail-actions">
                  <button className="ghost" onClick={startEdit}>{t('docs.detail.edit')}</button>
                  <button className="ghost" onClick={() => void showVersions()}>
                    {versions ? t('docs.detail.hideVersions') : t('docs.detail.versions')}
                  </button>
                  <button
                    className="ghost danger"
                    onClick={() => setDeleteAsk({
                      category: selected.category,
                      bizId: selected.id,
                      label: detail.type,
                      error: null,
                      busy: false,
                    })}
                  >
                    {t('docs.detail.delete')}
                  </button>
                </div>

                {versionError && <p className="err">{versionError}</p>}
                {versions && (
                  <div className="doc-versions">
                    {versions.length === 0 && <p className="muted">{t('docs.detail.noVersions')}</p>}
                    {versions.map((v) => (
                      <div className="doc-version" key={v.versionNo}>
                        <span className="doc-version-no">v{String(v.versionNo).padStart(3, '0')}</span>
                        <span className="doc-version-source">{v.sourceLabel}</span>
                        <span className="doc-version-time">{timeText(v.createdAt)}</span>
                        <span className="doc-version-summary">{v.summary || '—'}</span>
                        {v.snapshot && (
                          <details className="doc-version-snap">
                            <summary>{t('docs.detail.viewSnapshot')}</summary>
                            <pre>{JSON.stringify(v.snapshot, null, 2)}</pre>
                          </details>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <div className="doc-fields">
                  {detail.fields.map((f) => (
                    <div className="doc-field" key={f.key}>
                      <span className="doc-field-label">
                        {selected ? docFieldLabel(selected.category, f.key, f.label) : f.label}
                      </span>
                      <span className={`doc-field-value${f.value.length > 120 ? ' long' : ''}`}>{f.value}</span>
                    </div>
                  ))}
                </div>

                {RELATED_PROMPT_CATEGORIES.has(selected.category) && (
                  <div className="doc-related-prompts">
                    <div className="doc-related-head">
                      {t('docs.detail.relatedPrompts')}
                      <span className="doc-related-count">{relatedPrompts.length}</span>
                    </div>
                    {relatedError && <p className="err doc-related-empty">{relatedError}</p>}
                    {!relatedError && relatedPrompts.length === 0 && (
                      <p className="muted doc-related-empty">{t('docs.detail.noRelatedPrompts')}</p>
                    )}
                    {relatedPrompts.map((p) => (
                      <button
                        key={p.bizId}
                        type="button"
                        className="doc-related-prompt"
                        title={`${p.bizId} · ${p.content}`}
                        onClick={() => openPrompt(p)}
                      >
                        <span className="doc-related-line">
                          <span className="mono doc-related-id">{p.bizId}</span>
                          <span className="chip">{promptTypeText(p.promptType)}</span>
                          <span className="muted">{promptPurposeText(p.purpose)}</span>
                        </span>
                        <span className="doc-related-content">{cutOneLine(p.content)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </section>
        )}
      </div>

      {/* ---------- 导入向导 ---------- */}
      {wizardOpen && (
        <div className="modal" role="dialog" aria-label={t('docs.import.title')}>
          <div className="modal-box doc-wizard">
            <header className="doc-wizard-head">
              <h3>{t('docs.import.title')}</h3>
              <div className="doc-steps">
                {[
                  'docs.import.steps.files',
                  'docs.import.steps.parse',
                  'docs.import.steps.check',
                  'docs.import.steps.confirm',
                ].map((labelKey, i) => {
                  // A-22：结果页不是「第 5 步」，而是流程结束后的成功页：4 步全部打勾
                  const idx = stage === 'files' ? 0 : stage === 'parsing' ? 1 : stage === 'check' ? 2 : 3
                  const on = stage !== 'result' && i === idx
                  const done = stage === 'result' || i < idx
                  return (
                    <span key={labelKey} className={`doc-step${on ? ' on' : ''}${done ? ' done' : ''}`}>
                      <i>{done ? '✓' : i + 1}</i>{t(labelKey)}
                    </span>
                  )
                })}
              </div>
            </header>

            <div className="doc-wizard-body">
              {wizardError && (
                <div className="err doc-wizard-error" role="alert">
                  <p>{wizardError}</p>
                  {wizardErrorRaw && (
                    <details className="doc-error-detail">
                      <summary>{t('docs.import.errorDetail')}</summary>
                      <pre>{wizardErrorRaw}</pre>
                    </details>
                  )}
                </div>
              )}

              {stage === 'files' && (
                <div className="doc-file-stage">
                  <div
                    className={`doc-dropzone${dropActive ? ' drag-over' : ''}`}
                    onClick={() => void pickFiles()}
                    onDragOver={(e) => {
                      e.preventDefault()
                      setDropActive(true)
                    }}
                    onDragLeave={() => setDropActive(false)}
                    onDrop={(e) => {
                      e.preventDefault()
                      onDropFiles(e.dataTransfer.files)
                    }}
                  >
                    <strong>{t('docs.import.drop.primary')}</strong>
                    <span className="muted">
                      {t('docs.import.drop.formats')}
                    </span>
                    <span className="muted">
                      {t('docs.import.drop.maxSize', { size: formatDocImportMaxBytes(maxFileBytes) })}
                    </span>
                  </div>

                  {files.length === 0 && <p className="muted">{t('docs.import.noFiles')}</p>}
                  {files.length > 0 && (
                    <>
                      <div className="doc-file-list">
                        {files.map((f) => (
                          <div className="doc-file-row" key={f.path}>
                            <span className="doc-file-name" title={f.path}>{f.name}</span>
                            <span className="doc-file-cell">{f.format.toUpperCase() || t('docs.import.unknownFormat')}</span>
                            <span className="doc-file-cell">{sizeText(f.size)}</span>
                            <span className={`doc-file-cell ${f.supported ? '' : 'err'}`}>
                              {f.supported
                                ? (f.size ? t('docs.import.fileStatus.pendingParse') : t('docs.import.fileStatus.selected'))
                                : t('docs.import.unsupportedFormat')}
                            </span>
                            <button className="ghost doc-file-remove" onClick={() => removeFile(f.path)}>{t('docs.import.remove')}</button>
                          </div>
                        ))}
                      </div>
                      <div className="row-actions">
                        <button className="ghost" onClick={() => setFiles([])}>{t('docs.import.clearAll')}</button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {stage === 'parsing' && (
                <div className="doc-parse-stage">
                  {/* A-20：解析进度不确定 —— 不按固定 450ms 伪造阶段百分比 */}
                  <div
                    className="doc-parse-indeterminate"
                    role="progressbar"
                    aria-label={t('docs.import.parsing.aria')}
                    aria-valuetext={t('docs.import.parsing.valueText', { count: files.length })}
                  />
                  <p>{t('docs.import.parsing.title', { count: files.length })}</p>
                  <p className="muted">
                    {t('docs.import.parsing.phases', {
                      phases: PARSE_PHASE_KEYS.map((key) => t(key)).join(' → '),
                    })}
                  </p>
                </div>
              )}

              {stage === 'check' && preview && (
                <div className="doc-check-stage">
                  <div className="doc-check-left">
                    <div className="doc-check-summary">
                      <span className="chip">{t('docs.import.summary.files', { count: preview.files.length })}</span>
                      <span className="chip">{t('docs.import.summary.types', { count: typeCount })}</span>
                      <span className="chip">{t('docs.import.summary.items', { count: preview.summary.total })}</span>
                      <span className="chip c-missing">{t('docs.import.summary.errors', { count: issueCounts.error })}</span>
                      <span className="chip c-pending">{t('docs.import.summary.warnings', { count: issueCounts.warning })}</span>
                      <span className="chip c-orphan">{t('docs.import.summary.notes', { count: issueCounts.info })}</span>
                    </div>
                    {/* UI-05 §9.2：按资料类型给出条目数（数值来自本次解析结果） */}
                    <div className="doc-check-types">
                      {TYPE_COUNT_ORDER.map((tc) => {
                        const n = preview.byType?.[tc.type] ?? 0
                        if (n === 0) return null
                        return (
                          <span className="chip" key={tc.type}>{t(tc.labelKey, { count: n })}</span>
                        )
                      })}
                    </div>
                    <div className="doc-issues">
                      {preview.issues.length === 0 && <p className="muted">{t('docs.import.noIssues')}</p>}
                      {preview.issues.map((issue) => (
                        <button
                          key={issue.id}
                          className={`doc-issue${issueSel === issue.id ? ' on' : ''} lv-${issue.level}`}
                          onClick={() => setIssueSel(issue.id)}
                        >
                          <span className={`chip ${issue.level === 'error' ? 'c-missing' : issue.level === 'warning' ? 'c-pending' : 'c-orphan'}`}>
                            {issueLevelText(issue.level)}
                          </span>
                          <span className="doc-issue-file">{issue.fileName || '—'}</span>
                          <span className="doc-issue-obj">
                            {categoryOrTypeText(issue.category)}
                            {issue.objectBizId ? ` / ${issue.objectBizId}` : ''}
                          </span>
                          <span className="doc-issue-msg">{issue.message}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="doc-check-right" ref={checkRightRef}>
                    {issueSel === null && <p className="muted">{t('docs.import.selectIssue')}</p>}
                    {issueFocus && (() => {
                      const { issue, item, target } = issueFocus
                      return (
                        <div className="doc-check-content">
                          <div className="doc-check-content-head">
                            <b>{categoryText(issue.category)} {issue.objectBizId}</b>
                            <span className="muted">{issue.fileName}</span>
                          </div>
                          <p className={issue.level === 'error' ? 'err' : 'muted'}>
                            {issue.fieldPath ? t('docs.import.fieldPrefix', { field: issue.fieldPath }) : ''}{issue.message}
                          </p>
                          {item && !target.found && (
                            <p className="muted doc-field-hint" role="status">
                              {t('docs.import.noFieldDiff')}
                            </p>
                          )}
                          {item && (
                            <div className="doc-preview-fields">
                              {item.fields.map((f, i) => {
                                const hit = target.found && target.index === i
                                return (
                                  <div
                                    className={`doc-field${hit ? ' doc-field-target' : ''}`}
                                    key={i}
                                    data-field-path={f.path}
                                  >
                                    <span className="doc-field-label">{f.path}</span>
                                    <span className="doc-field-value">
                                      {f.before ?? t('docs.import.emptyValue')} → {f.after ?? t('docs.import.emptyValue')}
                                    </span>
                                  </div>
                                )
                              })}
                              {item.fields.length === 0 && <p className="muted">{t('docs.import.noFieldChanges')}</p>}
                            </div>
                          )}
                          {!item && <p className="muted">{t('docs.import.fileLevelIssue')}</p>}
                        </div>
                      )
                    })()}
                  </div>
                </div>
              )}

              {stage === 'confirm' && preview && (
                <div className="doc-confirm-stage">
                  {gateText && (
                    <div className="doc-gate" role="alert">
                      <b>{gateText}</b>
                      <span className="muted">
                        {t('docs.import.gateExplain')}
                      </span>
                    </div>
                  )}
                  <div className="doc-confirm-summary">
                    <div><b>{preview.files.length}</b><span>{t('docs.import.summary.filesCount')}</span></div>
                    <div><b>{typeCount}</b><span>{t('docs.import.summary.typesCount')}</span></div>
                    <div><b>{preview.summary.total}</b><span>{t('docs.import.summary.totalItems')}</span></div>
                    <div className={issueCounts.error ? 'bad' : ''}><b>{issueCounts.error}</b><span>{t('docs.import.level.error')}</span></div>
                    <div className={issueCounts.warning ? 'warn' : ''}><b>{issueCounts.warning}</b><span>{t('docs.import.level.warning')}</span></div>
                    <div className={gate.count ? 'bad' : ''}><b>{gate.count}</b><span>{t('docs.import.summary.pendingConflicts')}</span></div>
                  </div>

                  {issueCounts.warning > 0 && (
                    <label className="doc-warn-confirm">
                      <input type="checkbox" checked={warningsOk} onChange={(e) => setWarningsOk(e.target.checked)} />
                      {t('docs.import.warningsConfirm', { count: issueCounts.warning })}
                    </label>
                  )}

                  {duplicateItems.length > 0 && (
                    <div className="doc-duplicates">
                      <div className="doc-bulk">
                        <span className="muted">
                          {t('docs.import.duplicatesIntro', { count: duplicateItems.length })}
                        </span>
                        <button className="ghost doc-bulk-skip" onClick={() => applyBulk('skip')}>{t('docs.import.skipAll')}</button>
            <button className="ghost doc-bulk-update" onClick={() => applyBulk('update')}>{t('docs.import.updateAll')}</button>
                      </div>
                      {duplicateItems.map((it) => {
                        const k = decisionKey(it.objectType, it.objectId)
                        const choice = explicitDecisionOf(it, decisions)
                        const pending = needsDecision(it) && choice === undefined
                        return (
                          <div className={`doc-dup${pending ? ' pending' : ''}`} key={k}>
                            <div className="doc-dup-head">
                              <span className={`chip ${ACTION_CLASS[it.action]}`}>{actionText(it.action)}</span>
                              <span>{typeText(it.objectType)} {it.objectId}</span>
                              <span className={`chip ${pending ? 'c-missing' : 'c-ok'}`}>
                                {pending ? t('docs.import.unhandled') : t('docs.import.handled')}
                              </span>
                            </div>
                            {it.fields.length > 0 && (
                              <ul className="doc-diff">
                                {it.fields.slice(0, 6).map((f, i) => (
                                  <li key={i}>{t('docs.import.diffLine', {
                                    path: f.path,
                                    before: f.before ?? t('docs.import.emptyValue'),
                                    after: f.after ?? t('docs.import.emptyValue'),
                                  })}</li>
                                ))}
                              </ul>
                            )}
                            <div className="row-actions">
                              <button className={choice === 'skip' ? 'primary' : 'ghost'} onClick={() => setDecision(it, 'skip')}>{t('docs.import.decide.skip')}</button>
                              {it.action === 'clear' ? (
                                <button className={choice === 'clear' ? 'primary' : 'ghost'} onClick={() => setDecision(it, 'clear')}>{t('docs.import.decide.clear')}</button>
                              ) : (
                                <>
                                  <button className={choice === 'asNew' ? 'primary' : 'ghost'} onClick={() => setDecision(it, 'asNew')}>{t('docs.import.decide.asNew')}</button>
                                  <button className={choice === 'apply' ? 'primary' : 'ghost'} onClick={() => setDecision(it, 'apply')}>{t('docs.import.decide.update')}</button>
                                </>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}

                  <div className="doc-confirm-opts">
                    <span className="muted">{t('docs.import.confirmNote')}</span>
                  </div>
                </div>
              )}

              {stage === 'result' && report && (() => {
                const stats = statsOfReport(report)
                const missing = notImportedCount(stats)
                const notWritten = report.details.filter(
                  (d) => d.action === 'error' || d.action === 'conflict' || d.action === 'skip' || d.action === 'keep',
                )
                return (
                  <div className="doc-result-stage">
                    <h4>{stats.error > 0 ? t('docs.import.resultTitlePartial') : t('docs.import.resultTitle')}</h4>
                    <div className="doc-confirm-summary">
                      <div className="good"><b>{stats.create}</b><span>{t('docs.import.stats.create')}</span></div>
                      <div className="good"><b>{stats.update}</b><span>{t('docs.import.stats.update')}</span></div>
                      <div><b>{stats.skip}</b><span>{t('docs.import.stats.skip')}</span></div>
                      <div className={stats.conflict ? 'warn' : ''}><b>{stats.conflict}</b><span>{t('docs.import.stats.conflict')}</span></div>
                      <div className={stats.error ? 'bad' : ''}><b>{stats.error}</b><span>{t('docs.import.stats.error')}</span></div>
                    </div>
                    {missing > 0 && (
                      <div className="doc-gate warn" role="alert">
                        <b>{t('docs.import.missing.title', { count: missing })}</b>
                        <span className="muted">
                          {t('docs.import.missing.body', { skip: stats.skip, conflict: stats.conflict })}
                        </span>
                      </div>
                    )}
                    {notWritten.length > 0 && (
                      <ul className="doc-diff">
                        {notWritten.slice(0, 8).map((d, i) => (
                          <li key={i}>
                            {t('docs.import.notWrittenDetail', {
                              item: `${typeText(d.objectType)} ${d.objectId}`,
                              reason: d.action === 'error'
                                ? (d.message ?? t('docs.import.notWritten'))
                                : d.action === 'conflict'
                                  ? t('docs.import.notWrittenConflict')
                                  : t('docs.import.notWrittenSkipped'),
                            })}
                          </li>
                        ))}
                        {notWritten.length > 8 && <li>{t('docs.import.moreNotWritten', { count: notWritten.length })}</li>}
                      </ul>
                    )}
                  </div>
                )
              })()}
            </div>

            <footer className="doc-wizard-foot">
              {stage === 'files' && (
                <>
                  <button className="ghost" onClick={requestCloseWizard}>{t('common.cancel')}</button>
                  <button className="primary" onClick={() => void startParse()} disabled={files.length === 0}>
                    {t('docs.import.startParse')}
                  </button>
                </>
              )}
              {stage === 'parsing' && <button className="ghost" disabled>{t('docs.import.parsingButton')}</button>}
              {stage === 'check' && (
                <>
                  <button className="ghost" onClick={() => setStage('files')}>{t('docs.import.prevStep')}</button>
                  <button className="primary" onClick={() => setStage('confirm')}>{t('docs.import.nextStep')}</button>
                  {issueCounts.error > 0 && <span className="err">{t('docs.import.errorsBlockConfirm')}</span>}
                </>
              )}
              {stage === 'confirm' && (
                <>
                  <button className="ghost" onClick={() => setStage('check')} disabled={busy}>{t('docs.import.prevStep')}</button>
                  {gateText && <span className="err doc-gate-hint">{gateText}</span>}
                  <button
                    className="primary"
                    onClick={() => void doCommit()}
                    disabled={busy || gate.count > 0 || issueCounts.error > 0 || (issueCounts.warning > 0 && !warningsOk)}
                    title={gateText ?? undefined}
                  >
                    {busy ? t('docs.import.committing') : t('docs.import.confirmImport')}
                  </button>
                </>
              )}
              {stage === 'result' && (
                <>
                  <button className="ghost" onClick={() => { closeWizard(); void loadCenter() }}>{t('docs.actions.viewDocuments')}</button>
                  <button className="primary" onClick={closeWizard}>{t('docs.actions.done')}</button>
                </>
              )}
            </footer>
          </div>
        </div>
      )}

      {/* 关闭导入向导前的未保存确认（Esc / 取消） */}
      {discardAsk && (
        <Dialog
          title={t('docs.import.discard.title')}
          size="confirm"
          ariaLabel={t('docs.import.discard.aria')}
          onClose={() => setDiscardAsk(false)}
          footer={(
            <>
              <Button variant="ghost" onClick={() => setDiscardAsk(false)}>{t('docs.import.discard.keepEditing')}</Button>
              <Button variant="danger" onClick={closeWizard}>{t('docs.import.discard.discardClose')}</Button>
            </>
          )}
        >
          <p className="muted">
            {t('docs.import.discard.body', { count: files.length })}
          </p>
        </Dialog>
      )}

      {/* ---------- 导入记录 ---------- */}
      {recordsOpen && (
        <div className="modal" role="dialog" aria-label={t('docs.records.title')}>
          <div className="modal-box doc-records">
            <header className="doc-records-head">
              <h3>{t('docs.records.title')}</h3>
              <button className="ghost" onClick={() => { setRecordsOpen(false); setPkgDetail(null) }}>{t('common.close')}</button>
            </header>
            {recordsError && <p className="err">{recordsError}</p>}
            <div className="doc-records-body">
              <div className="doc-records-list">
                {packages.length === 0 && <p className="muted">{t('docs.records.empty')}</p>}
                {packages.map((p) => {
                  const st = recordStatus(p)
                  return (
                    <button
                      key={p.id}
                      className={`doc-record${pkgDetail?.package.id === p.id ? ' on' : ''}`}
                      onClick={() => void openPkg(p.id)}
                    >
                      <span className="doc-record-file" title={p.fileName ?? ''}>{p.fileName || p.bizId}</span>
                      <span className="doc-record-cell">{timeText(p.confirmedAt ?? p.createdAt)}</span>
                      <span className="doc-record-stats">{t('docs.records.statsLine', { ...statsOfSummary(p.summary) })}</span>
                      <span className={`chip ${st.cls}`}>{st.label}</span>
                    </button>
                  )
                })}
              </div>
              <div className="doc-records-detail">
                {!pkgDetail && <p className="muted">{t('docs.records.selectBatch')}</p>}
                {pkgDetail && (() => {
                  const pkgStats = statsOfSummary(pkgDetail.summary)
                  return (
                  <>
                    <div className="doc-detail-head">
                      <b>{pkgDetail.package.fileName || pkgDetail.package.bizId}</b>
                      <span className={`chip ${recordStatus(pkgDetail.package).cls}`}>
                        {recordStatus(pkgDetail.package).label}
                      </span>
                    </div>
                    <p className="muted">{t('docs.records.batchLine', {
                      batch: pkgDetail.package.bizId,
                      time: timeText(pkgDetail.package.createdAt),
                    })}</p>

                    <h4>{t('docs.records.sourceFiles')}</h4>
                    {pkgDetail.files.map((f) => (
                      <div className="doc-record-file-row" key={`${f.fileName}-${f.storedRelPath ?? ''}`}>
                        <span>{f.fileName}</span>
                        <span className="muted">{f.format.toUpperCase()} · {sizeText(f.size)} · {f.status === 'failed' ? t('docs.records.fileFailed') : t('docs.records.fileParsed')}</span>
                        <button
                          className="ghost"
                          disabled={!f.absPath}
                          onClick={() => void openLocation(f.absPath)}
                        >
                          {t('docs.records.openLocation')}
                        </button>
                        {f.message && <span className="err">{f.message}</span>}
                      </div>
                    ))}

                    <h4>{t('docs.records.summaryTitle')}</h4>
                    <div className="doc-confirm-summary small">
                      <div><b>{Number(pkgDetail.summary.total ?? 0)}</b><span>{t('docs.records.totalItems')}</span></div>
                      <div className="good"><b>{pkgStats.create}</b><span>{t('docs.import.stats.create')}</span></div>
                      <div className="good"><b>{pkgStats.update}</b><span>{t('docs.import.stats.update')}</span></div>
                      <div><b>{pkgStats.skip}</b><span>{t('docs.import.stats.skip')}</span></div>
                      <div className={pkgStats.conflict ? 'warn' : ''}>
                        <b>{pkgStats.conflict}</b><span>{t('docs.import.stats.conflict')}</span>
                      </div>
                      <div className={pkgStats.error ? 'bad' : ''}>
                        <b>{pkgStats.error}</b><span>{t('docs.import.stats.error')}</span>
                      </div>
                    </div>

                    <h4>{t('docs.records.validationTitle')}</h4>
                    {pkgDetail.issues.length === 0 && <p className="muted">{t('docs.records.noIssues')}</p>}
                    <div className="doc-issues compact">
                      {pkgDetail.issues.map((i: DocImportIssueRow) => (
                        <div key={i.id} className={`doc-issue lv-${i.level}`}>
                          <span className={`chip ${i.level === 'error' ? 'c-missing' : i.level === 'warning' ? 'c-pending' : 'c-orphan'}`}>
                            {issueLevelText(i.level)}
                          </span>
                          <span className="doc-issue-file">{i.fileName || '—'}</span>
                          <span className="doc-issue-msg">{i.message}</span>
                        </div>
                      ))}
                    </div>

                    <h4>{t('docs.records.relatedTitle')}</h4>
                    {pkgDetail.objects.length === 0 && <p className="muted">{t('docs.records.noRelated')}</p>}
                    <div className="doc-record-objects">
                      {pkgDetail.objects.map((o, i) => (
                        <span className="chip" key={`${o.category}:${o.objectBizId}:${i}`}>
                          {categoryText(o.category)} · {o.name}
                        </span>
                      ))}
                    </div>
                  </>
                  )
                })()}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ---------- 新增：先选类型（当前分类是「全部资料」时） ---------- */}
      {typePickOpen && (
        <Dialog
          title={t('docs.editor.addTitle')}
          size="confirm"
          ariaLabel={t('docs.editor.typePickAria')}
          onClose={() => setTypePickOpen(false)}
          footer={<Button variant="ghost" onClick={() => setTypePickOpen(false)}>{t('common.cancel')}</Button>}
        >
          <p className="muted">{t('docs.editor.typePickHint')}</p>
          <div className="doc-type-pick">
            {CATS.filter((c) => c.id !== 'all').map((c) => (
              <Button
                key={c.id}
                variant="ghost"
                onClick={() => startCreate(c.id as DocCategory)}
              >
                {t(c.labelKey)}
              </Button>
            ))}
          </div>
        </Dialog>
      )}

      {/* ---------- 编辑 / 新增 ---------- */}
      {editor && (
        <Dialog
          title={editor.mode === 'create' ? t('docs.editor.addTitle') : t('docs.editor.editTitle')}
          size="normal"
          ariaLabel={editor.mode === 'create' ? t('docs.editor.addTitle') : t('docs.editor.editTitle')}
          onClose={() => setEditor(null)}
          busy={editor.busy}
          footer={(
            <>
              <Button variant="ghost" onClick={() => setEditor(null)} disabled={editor.busy}>{t('common.cancel')}</Button>
              <Button variant="primary" onClick={() => void saveEditor()} loading={editor.busy}>
                {editor.busy ? t('docs.editor.saving') : t('docs.editor.save')}
              </Button>
            </>
          )}
        >
          <p className="doc-detail-id mono">
            {editor.mode === 'create' ? categoryText(editor.category) : editor.bizId}
          </p>
          {editor.error && <p className="err">{editor.error}</p>}
          <div className="doc-form">
            {EDIT_FIELDS[editor.category].map((f) => (
              <FormField
                key={f.key}
                label={docFieldLabel(editor.category, f.key, f.label)}
                required={f.required}
                htmlFor={`doc-edit-${f.key}`}
                className="doc-form-field"
              >
                {renderControl(
                  f,
                  editor.values,
                  editor.ctx,
                  (k, v) => {
                    setEditor((cur) => (cur ? { ...cur, values: { ...cur.values, [k]: v } } : cur))
                  },
                  options,
                  `doc-edit-${f.key}`,
                )}
              </FormField>
            ))}
          </div>
        </Dialog>
      )}

      {/* ---------- 删除二次确认（UI-15 危险确认：对象 / 影响 / 可撤销性 / 是否删除覆盖） ---------- */}
      {deleteAsk && (
        <Dialog
          title={t('docs.delete.title')}
          size="confirm"
          ariaLabel={t('docs.delete.aria')}
          onClose={() => setDeleteAsk(null)}
          footer={(
            <>
              <Button variant="ghost" onClick={() => setDeleteAsk(null)} disabled={deleteAsk.busy}>
                {deleteAsk.error ? t('docs.delete.dismiss') : t('common.cancel')}
              </Button>
              {!deleteAsk.error && (
                <Button variant="danger" onClick={() => void confirmDelete()} loading={deleteAsk.busy}>
                  {deleteAsk.busy ? t('docs.delete.deleting') : t('docs.delete.confirm')}
                </Button>
              )}
            </>
          )}
        >
          <p className="muted">
            {t('docs.delete.body', { item: `${deleteAsk.label} ${deleteAsk.bizId}` })}
          </p>
          {deleteAsk.error && <p className="err">{deleteAsk.error}</p>}
        </Dialog>
      )}

      {/* ---------- 整理创作资料（免费 AI 指令） ---------- */}
      {guideOpen && <GuideDialog root={root.trim()} onClose={() => setGuideOpen(false)} />}
    </div>
  )
}

/** 一个表单控件：枚举下拉 / 引用下拉 / 多行 / 单行（沿用资料中心原有控件） */
function renderControl(
  f: EditField,
  values: Record<string, string>,
  ctx: Record<string, string>,
  onChange: (k: string, v: string) => void,
  options: Partial<Record<DocCategory, { id: string; name: string }[]>>,
  id: string,
): React.JSX.Element {
  const value = values[f.key] ?? ''

  if (f.options && f.options.length > 0) {
    return (
      <select id={id} className="doc-form-input" value={value} onChange={(e) => onChange(f.key, e.target.value)}>
        <option value="">{i18n.t('docs.editor.noneOption')}</option>
        {f.options.map((o) => (
          <option key={o} value={o}>
            {docOptionLabel(f.key, o, f.optionLabels?.[o] ?? o)}
          </option>
        ))}
      </select>
    )
  }

  const refCat = refTargetFor(f, { ...ctx, ...values })
  if (f.ref || f.refFrom) {
    const list = refCat ? (options[refCat] ?? []) : []
    return (
      <select id={id} className="doc-form-input" value={value} onChange={(e) => onChange(f.key, e.target.value)}>
        <option value="">
          {value && f.refFrom
            ? i18n.t('docs.editor.missingRef', { value })
            : i18n.t('docs.editor.noneOption')}
        </option>
        {list.map((r) => (
          <option key={r.id} value={r.id}>{i18n.t('docs.editor.optionWithId', { name: r.name, id: r.id })}</option>
        ))}
        {value && !list.some((r) => r.id === value) && (
          <option value={value}>{i18n.t('docs.editor.currentValue', { value })}</option>
        )}
      </select>
    )
  }

  if (f.multiline) {
    return (
      <textarea
        id={id}
        className="doc-form-input doc-form-textarea"
        rows={4}
        value={value}
        onChange={(e) => onChange(f.key, e.target.value)}
      />
    )
  }

  return (
    <input id={id} className="doc-form-input" value={value} onChange={(e) => onChange(f.key, e.target.value)} />
  )
}
