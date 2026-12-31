import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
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
import { promptPurposeLabel, promptShortTypeLabel } from '@shared/prompt-draft'
import {
  DOC_IMPORT_MAX_BYTES_DEFAULT,
  formatDocImportMaxBytes,
} from '@shared/doc-import-limits'
import { issueScrollTop, resolveIssueField } from './validation-focus'
import { useUnsavedChanges } from './unsaved'
import {
  blockingConflicts,
  decideAll,
  decisionKey,
  explicitDecisionOf,
  needsDecision,
  notImportedCount,
  statsLine,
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

const CATS: { id: DocUiCategory; label: string; icon: IconName }[] = [
  { id: 'all', label: '全部资料', icon: 'docs' },
  { id: 'script', label: '剧本', icon: 'docs' },
  { id: 'character', label: '角色', icon: 'assets' },
  { id: 'scene', label: '场景', icon: 'image' },
  { id: 'prop', label: '道具', icon: 'library' },
  { id: 'shot', label: '分镜', icon: 'storyboard' },
  { id: 'prompt', label: '提示词', icon: 'docs' },
]

/** 检查结果按资料类型展示条目数（UI-05 §9.2；顺序固定，数值来自解析结果） */
const TYPE_COUNT_ORDER = [
  { type: 'Script', label: '剧本', unit: '份' },
  { type: 'Character', label: '角色', unit: '条' },
  { type: 'Scene', label: '场景', unit: '条' },
  { type: 'Prop', label: '道具', unit: '条' },
  { type: 'Shot', label: '分镜', unit: '条' },
  { type: 'Prompt', label: '提示词', unit: '条' },
] as const

const STATUS_LABEL: Record<DocUiStatus, string> = {
  normal: '正常',
  warning: '有警告',
  error: '有错误',
  pending: '待确认',
}

const STATUS_CLASS: Record<DocUiStatus, string> = {
  normal: 'c-ok',
  warning: 'c-pending',
  error: 'c-missing',
  pending: 'c-conflict',
}

const TYPE_LABEL: Record<string, string> = {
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

const CATEGORY_LABEL: Record<string, string> = {
  script: '剧本',
  character: '角色',
  scene: '场景',
  prop: '道具',
  shot: '分镜',
  prompt: '提示词',
  episode: '分集',
  project: '项目',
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
      TYPE_LABEL[it.objectType] === (CATEGORY_LABEL[issue.category] ?? ''))) ?? null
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

const ACTION_LABEL: Record<string, string> = {
  create: '新增',
  update: '有变化',
  skip: '无变化',
  conflict: '冲突',
  clear: '清空',
  error: '错误',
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

const PARSE_PHASES = ['正在读取文件', '正在识别资料结构', '正在解析内容', '正在检查数据']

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
    return new Date(ts).toLocaleString()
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
const DOC_SAVE_FAILED_TEXT = '资料未能保存，请检查项目文件状态后重试。'

function docSaveFailure(e: unknown): string | null {
  const code = typeof (e as { code?: unknown })?.code === 'string' ? String((e as { code: string }).code) : ''
  if (code === 'dbWriteFailed' || code === 'dbError') return DOC_SAVE_FAILED_TEXT
  const msg = errText(e)
  if (/SQLITE_|database is locked|disk I\/O error|database disk image is malformed|constraint failed/i.test(msg)) {
    return DOC_SAVE_FAILED_TEXT
  }
  return null
}

/** 导入记录状态（UI-05 §12.2：成功 / 部分成功 / 失败） */
function recordStatus(p: DocImportPackageRow): { label: string; cls: string } {
  if (p.status !== 'confirmed') return { label: p.status === 'previewed' ? '预览中' : '未完成', cls: 'c-orphan' }
  const failed = Number(p.summary?.error ?? 0)
  const done = Number(p.summary?.create ?? 0) + Number(p.summary?.update ?? 0)
  if (failed > 0) return done > 0 ? { label: '部分成功', cls: 'c-pending' } : { label: '失败', cls: 'c-missing' }
  return { label: '成功', cls: 'c-ok' }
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
    setNotice('已恢复默认布局')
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
      setNotice('这一类资料不支持手动新增')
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
    if (!root.trim()) { setNotice('先选一个工程'); return }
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
        setNotice('已新增')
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
    if (Object.keys(changed).length === 0) { setEditor(null); setNotice('没有改动'); return }
    try {
      await window.api.cmd('doc.update', {
        root: r,
        category: editor.category,
        bizId: editor.bizId,
        fields: changed,
        expectedUpdatedAt: editor.updatedAt,
      })
      setEditor(null)
      setNotice('已保存')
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
        setNotice('已保存')
        setSelected({ id: quick.id, category: quick.category })
      }
    } catch (e) {
      // 冲突时保留输入框：旧 updatedAt 还在，重试仍会冲突，不会被静默覆盖
      if (quickIdRef.current === mine) setQuickError(errText(e))
      else setNotice('上一条名称未保存：' + errText(e))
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
      setNotice('已删除（逻辑删除；版本与原始文件保留）')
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
    if (!root.trim()) { setNotice('先选一个工程'); return }
    setGuideOpen(true)
  }

  // ---------- 导入向导 ----------

  function openWizard(): void {
    if (!root.trim()) { setNotice('先选一个工程'); return }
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
  useUnsavedChanges('docs', editorDirty || quickDirty || wizardDirty, '资料管理（编辑 / 导入草稿）')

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
          ...(SUPPORTED.has(format) ? {} : { message: '该文件格式暂不支持。' }),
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
      setWizardError('当前版本无法读取拖拽文件的路径，请点击选择文件。')
      return
    }
    if (paths.length < all.length) {
      setWizardError(`有 ${all.length - paths.length} 个文件取不到路径，已跳过；其余已加入。`)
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
      setWizardError(gateNow.message)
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
    if (!r) { setNotice('先选一个工程'); return }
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
      if (!r.ok) setRecordsError(r.error ?? '打开失败')
    } catch (e) {
      setRecordsError(errText(e))
    }
  }

  // ---------- 渲染 ----------

  const currentCatLabel = CATS.find((c) => c.id === category)?.label ?? '资料'

  return (
    <div className="doc-page">
      <PageTitleBar
        title="资料管理"
        subtitle="管理项目剧本及制作资料。"
        actions={
          <>
            <button className="primary doc-btn-import" onClick={openWizard}>导入资料</button>
            <button className="ghost doc-btn-records" onClick={() => void openRecords()}>导入记录</button>
            <button className="ghost doc-btn-guide" onClick={openGuide}>整理创作资料</button>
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
                  <span className="doc-cat-label">{c.label}</span>
                </span>
                <span className="doc-cat-count">{counts[c.id]}</span>
              </button>
            ))}
          </div>
          <div className="doc-cats-foot">
            <button className="ghost doc-add" onClick={openCreate}>+ 新增</button>
            <button className={`doc-cat${recordsOpen ? ' on' : ''}`} onClick={() => void openRecords()}>
              <span className="doc-cat-main">
                <Icon name="refresh" size={18} />
                <span className="doc-cat-label">导入历史</span>
              </span>
              <span className="doc-cat-count">{counts.import}</span>
            </button>
          </div>
        </aside>

        <PanelSplitter
          label="拖动调整分类栏宽度"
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
              placeholder="搜索资料名称 / 编号 / 正文"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
            />
            <select className="doc-select" value={status} onChange={(e) => setStatus(e.target.value as DocUiStatusFilter)}>
              <option value="all">全部状态</option>
              <option value="normal">正常</option>
              <option value="warning">有警告</option>
              <option value="error">有错误</option>
              <option value="pending">待确认</option>
            </select>
            <select className="doc-select" value={sort} onChange={(e) => setSort(e.target.value as DocUiSort)}>
              <option value="updated_desc">更新时间（新→旧）</option>
              <option value="updated_asc">更新时间（旧→新）</option>
              <option value="name_asc">名称排序</option>
            </select>
            <button className="ghost doc-refresh" onClick={() => void loadCenter()} title="刷新列表">刷新</button>
            <button
              className="ghost doc-refresh"
              onClick={resetLayout}
              title="恢复默认布局：分类栏 220、详情 360，并按窗口宽度恢复详情展开"
            >
              恢复默认布局
            </button>
            {!detailOpen && (
              <button className="ghost doc-refresh" onClick={() => setDetailOpen(true)}>展开详情</button>
            )}
          </div>

          <div className="doc-table-head">
            <span className="col-name">名称</span>
            <span className="col-type">类型</span>
            <span className="col-source">来源</span>
            <span className="col-status">状态</span>
            <span className="col-time">更新时间</span>
            <span className="col-action">操作</span>
          </div>

          <div className="doc-table-body">
            {listLoading && <p className="muted doc-pane-msg">正在读取…</p>}
            {listError && <p className="err doc-pane-msg">{listError}</p>}
            {quickError && <p className="err doc-pane-msg">{quickError}</p>}
            {notice && <p className="muted doc-pane-msg">{notice}</p>}
            {!listLoading && !listError && rows.length === 0 && (
              <EmptyState
                title={keyword.trim()
                  ? '没有找到匹配的资料。'
                  : counts.all === 0
                    ? '当前项目还没有资料。'
                    : `当前还没有${currentCatLabel === '全部资料' ? '' : currentCatLabel}资料。`}
                description={!keyword.trim() && counts.all === 0
                  ? '可以使用免费 AI 整理剧本、角色、场景、道具和分镜资料，然后导入标准资料包。'
                  : undefined}
                action={!keyword.trim()
                  ? <Button variant="ghost" onClick={openWizard}>导入资料</Button>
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
                        aria-label={`编辑${row.typeLabel}名称`}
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
                          title={quickEditFieldOf(row.category) ? `${row.name}（双击编辑名称）` : row.name}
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
                    <span className={`chip ${STATUS_CLASS[row.status]}`}>{STATUS_LABEL[row.status]}</span>
                  </span>
                  <span className="col-time">{timeText(row.updatedAt)}</span>
                  <span className="col-action">
                    <button
                      className="ghost doc-row-btn"
                      onClick={(e) => { e.stopPropagation(); setSelected({ id: row.id, category: row.category }); setDetailOpen(true) }}
                    >
                      详情
                    </button>
                    <span className="doc-row-more-wrap">
                      <Tooltip content="更多操作">
                        <button
                          className="ghost doc-row-more"
                          aria-label={`${row.name} 的更多操作`}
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
                            查看详情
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
                            编辑资料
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
                            查看版本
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
                            删除资料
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
            label="拖动调整详情面板宽度"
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
              <span className="doc-detail-title">资料详情</span>
              <Tooltip content="折叠详情面板">
                <button className="ghost doc-collapse" onClick={() => setDetailOpen(false)} aria-label="折叠详情面板">⟩</button>
              </Tooltip>
            </div>
            {!selected && <EmptyState title="在左边选一条资料，这里显示它的字段。" />}
            {detailError && <p className="err doc-pane-msg">{detailError}</p>}
            {detail && selected && (
              <>
                <div className="doc-detail-head">
                  <div className="doc-detail-name">
                    <b>{detail.fields.find((f) => f.key === 'name' || f.key === 'title')?.value || selected.id}</b>
                    <span className="doc-detail-id mono">{selected.id}</span>
                  </div>
                  <span className={`chip ${STATUS_CLASS[detail.status ?? 'normal']}`}>
                    {STATUS_LABEL[detail.status ?? 'normal']}
                  </span>
                </div>
                <p className="doc-detail-meta">
                  {detail.type} · 当前版本 v{String(detail.currentVersion ?? 0).padStart(3, '0')} · {detail.source ?? '未知来源'}
                </p>
                <div className="doc-detail-actions">
                  <button className="ghost" onClick={startEdit}>编辑</button>
                  <button className="ghost" onClick={() => void showVersions()}>
                    {versions ? '收起版本历史' : '版本历史'}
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
                    删除
                  </button>
                </div>

                {versionError && <p className="err">{versionError}</p>}
                {versions && (
                  <div className="doc-versions">
                    {versions.length === 0 && <p className="muted">还没有版本记录。</p>}
                    {versions.map((v) => (
                      <div className="doc-version" key={v.versionNo}>
                        <span className="doc-version-no">v{String(v.versionNo).padStart(3, '0')}</span>
                        <span className="doc-version-source">{v.sourceLabel}</span>
                        <span className="doc-version-time">{timeText(v.createdAt)}</span>
                        <span className="doc-version-summary">{v.summary || '—'}</span>
                        {v.snapshot && (
                          <details className="doc-version-snap">
                            <summary>查看这一版内容</summary>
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
                      <span className="doc-field-label">{f.label}</span>
                      <span className={`doc-field-value${f.value.length > 120 ? ' long' : ''}`}>{f.value}</span>
                    </div>
                  ))}
                </div>

                {RELATED_PROMPT_CATEGORIES.has(selected.category) && (
                  <div className="doc-related-prompts">
                    <div className="doc-related-head">
                      相关提示词
                      <span className="doc-related-count">{relatedPrompts.length}</span>
                    </div>
                    {relatedError && <p className="err doc-related-empty">{relatedError}</p>}
                    {!relatedError && relatedPrompts.length === 0 && (
                      <p className="muted doc-related-empty">暂无关联提示词</p>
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
                          <span className="chip">{promptShortTypeLabel(p.promptType)}</span>
                          <span className="muted">{promptPurposeLabel(p.purpose)}</span>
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
        <div className="modal" role="dialog" aria-label="导入资料">
          <div className="modal-box doc-wizard">
            <header className="doc-wizard-head">
              <h3>导入资料</h3>
              <div className="doc-steps">
                {['选择文件', '解析资料', '检查结果', '确认导入'].map((label, i) => {
                  // A-22：结果页不是「第 5 步」，而是流程结束后的成功页：4 步全部打勾
                  const idx = stage === 'files' ? 0 : stage === 'parsing' ? 1 : stage === 'check' ? 2 : 3
                  const on = stage !== 'result' && i === idx
                  const done = stage === 'result' || i < idx
                  return (
                    <span key={label} className={`doc-step${on ? ' on' : ''}${done ? ' done' : ''}`}>
                      <i>{done ? '✓' : i + 1}</i>{label}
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
                      <summary>查看详情</summary>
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
                    <strong>将资料文件拖到这里，或点击选择文件</strong>
                    <span className="muted">
                      支持 .md / .txt / .json / .csv / .xlsx / .xls；优先推荐 Markdown 或 JSON 标准资料包
                    </span>
                    <span className="muted">
                      单个文件最大 {formatDocImportMaxBytes(maxFileBytes)}（可在 设置 → 通用设置 修改）
                    </span>
                  </div>

                  {files.length === 0 && <p className="muted">还没有选择文件。</p>}
                  {files.length > 0 && (
                    <>
                      <div className="doc-file-list">
                        {files.map((f) => (
                          <div className="doc-file-row" key={f.path}>
                            <span className="doc-file-name" title={f.path}>{f.name}</span>
                            <span className="doc-file-cell">{f.format.toUpperCase() || '未知'}</span>
                            <span className="doc-file-cell">{sizeText(f.size)}</span>
                            <span className={`doc-file-cell ${f.supported ? '' : 'err'}`}>
                              {f.supported ? (f.size ? '待解析' : '已选择') : '该文件格式暂不支持。'}
                            </span>
                            <button className="ghost doc-file-remove" onClick={() => removeFile(f.path)}>移除</button>
                          </div>
                        ))}
                      </div>
                      <div className="row-actions">
                        <button className="ghost" onClick={() => setFiles([])}>清空全部</button>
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
                    aria-label="正在解析资料"
                    aria-valuetext={`正在解析 ${files.length} 个文件`}
                  />
                  <p>正在解析 {files.length} 个文件…</p>
                  <p className="muted">
                    解析会依次执行：{PARSE_PHASES.join(' → ')}。界面不显示无法确认的百分比或伪造阶段进度。
                  </p>
                </div>
              )}

              {stage === 'check' && preview && (
                <div className="doc-check-stage">
                  <div className="doc-check-left">
                    <div className="doc-check-summary">
                      <span className="chip">文件 {preview.files.length}</span>
                      <span className="chip">类型 {typeCount}</span>
                      <span className="chip">条目 {preview.summary.total}</span>
                      <span className="chip c-missing">错误 {issueCounts.error}</span>
                      <span className="chip c-pending">警告 {issueCounts.warning}</span>
                      <span className="chip c-orphan">提示 {issueCounts.info}</span>
                    </div>
                    {/* UI-05 §9.2：按资料类型给出条目数（数值来自本次解析结果） */}
                    <div className="doc-check-types">
                      {TYPE_COUNT_ORDER.map((t) => {
                        const n = preview.byType?.[t.type] ?? 0
                        if (n === 0) return null
                        return (
                          <span className="chip" key={t.type}>{t.label} {n} {t.unit}</span>
                        )
                      })}
                    </div>
                    <div className="doc-issues">
                      {preview.issues.length === 0 && <p className="muted">没有发现问题。</p>}
                      {preview.issues.map((issue) => (
                        <button
                          key={issue.id}
                          className={`doc-issue${issueSel === issue.id ? ' on' : ''} lv-${issue.level}`}
                          onClick={() => setIssueSel(issue.id)}
                        >
                          <span className={`chip ${issue.level === 'error' ? 'c-missing' : issue.level === 'warning' ? 'c-pending' : 'c-orphan'}`}>
                            {issue.level === 'error' ? '错误' : issue.level === 'warning' ? '警告' : '提示'}
                          </span>
                          <span className="doc-issue-file">{issue.fileName || '—'}</span>
                          <span className="doc-issue-obj">
                            {CATEGORY_LABEL[issue.category] ?? TYPE_LABEL[issue.category] ?? issue.category}
                            {issue.objectBizId ? ` / ${issue.objectBizId}` : ''}
                          </span>
                          <span className="doc-issue-msg">{issue.message}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="doc-check-right" ref={checkRightRef}>
                    {issueSel === null && <p className="muted">点击左侧问题，查看对应资料内容。</p>}
                    {issueFocus && (() => {
                      const { issue, item, target } = issueFocus
                      return (
                        <div className="doc-check-content">
                          <div className="doc-check-content-head">
                            <b>{CATEGORY_LABEL[issue.category] ?? issue.category} {issue.objectBizId}</b>
                            <span className="muted">{issue.fileName}</span>
                          </div>
                          <p className={issue.level === 'error' ? 'err' : 'muted'}>
                            {issue.fieldPath ? `字段 ${issue.fieldPath}：` : ''}{issue.message}
                          </p>
                          {item && !target.found && (
                            <p className="muted doc-field-hint" role="status">
                              这条问题没有对应的字段差异，已定位到条目顶部。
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
                                      {f.before ?? '（空）'} → {f.after ?? '（空）'}
                                    </span>
                                  </div>
                                )
                              })}
                              {item.fields.length === 0 && <p className="muted">这条资料没有字段变化。</p>}
                            </div>
                          )}
                          {!item && <p className="muted">该问题属于文件级检查，没有对应的资料条目。</p>}
                        </div>
                      )
                    })()}
                  </div>
                </div>
              )}

              {stage === 'confirm' && preview && (
                <div className="doc-confirm-stage">
                  {gate.message && (
                    <div className="doc-gate" role="alert">
                      <b>{gate.message}</b>
                      <span className="muted">
                        同 ID 有变化 / 冲突 / 清空，都必须逐条表态：跳过、作为新资料，或更新。
                        系统不会替你选新或旧。
                      </span>
                    </div>
                  )}
                  <div className="doc-confirm-summary">
                    <div><b>{preview.files.length}</b><span>文件数量</span></div>
                    <div><b>{typeCount}</b><span>资料类型</span></div>
                    <div><b>{preview.summary.total}</b><span>资料总条目</span></div>
                    <div className={issueCounts.error ? 'bad' : ''}><b>{issueCounts.error}</b><span>错误</span></div>
                    <div className={issueCounts.warning ? 'warn' : ''}><b>{issueCounts.warning}</b><span>警告</span></div>
                    <div className={gate.count ? 'bad' : ''}><b>{gate.count}</b><span>待处理冲突</span></div>
                  </div>

                  {issueCounts.warning > 0 && (
                    <label className="doc-warn-confirm">
                      <input type="checkbox" checked={warningsOk} onChange={(e) => setWarningsOk(e.target.checked)} />
                      我已查看并确认 {issueCounts.warning} 条警告，继续导入。
                    </label>
                  )}

                  {duplicateItems.length > 0 && (
                    <div className="doc-duplicates">
                      <div className="doc-bulk">
                        <span className="muted">
                          以下 {duplicateItems.length} 条与项目里已有资料重复，必须逐条选择处理方式（更新会展示差异）。
                        </span>
                        <button className="ghost doc-bulk-skip" onClick={() => applyBulk('skip')}>全部跳过</button>
            <button className="ghost doc-bulk-update" onClick={() => applyBulk('update')}>全部更新（仅更新或冲突项）</button>
                      </div>
                      {duplicateItems.map((it) => {
                        const k = decisionKey(it.objectType, it.objectId)
                        const choice = explicitDecisionOf(it, decisions)
                        const pending = needsDecision(it) && choice === undefined
                        return (
                          <div className={`doc-dup${pending ? ' pending' : ''}`} key={k}>
                            <div className="doc-dup-head">
                              <span className={`chip ${ACTION_CLASS[it.action]}`}>{ACTION_LABEL[it.action] ?? it.action}</span>
                              <span>{TYPE_LABEL[it.objectType] ?? it.objectType} {it.objectId}</span>
                              <span className={`chip ${pending ? 'c-missing' : 'c-ok'}`}>
                                {pending ? '未处理' : '已处理'}
                              </span>
                            </div>
                            {it.fields.length > 0 && (
                              <ul className="doc-diff">
                                {it.fields.slice(0, 6).map((f, i) => (
                                  <li key={i}>{f.path}：{f.before ?? '（空）'} → {f.after ?? '（空）'}</li>
                                ))}
                              </ul>
                            )}
                            <div className="row-actions">
                              <button className={choice === 'skip' ? 'primary' : 'ghost'} onClick={() => setDecision(it, 'skip')}>跳过</button>
                              {it.action === 'clear' ? (
                                <button className={choice === 'clear' ? 'primary' : 'ghost'} onClick={() => setDecision(it, 'clear')}>清空</button>
                              ) : (
                                <>
                                  <button className={choice === 'asNew' ? 'primary' : 'ghost'} onClick={() => setDecision(it, 'asNew')}>作为新资料</button>
                                  <button className={choice === 'apply' ? 'primary' : 'ghost'} onClick={() => setDecision(it, 'apply')}>更新</button>
                                </>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}

                  <div className="doc-confirm-opts">
                    <span className="muted">无变化条目会自动跳过；错误条目不会写入。</span>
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
                    <h4>{stats.error > 0 ? '资料导入完成（部分失败）' : '资料导入完成'}</h4>
                    <div className="doc-confirm-summary">
                      <div className="good"><b>{stats.create}</b><span>创建</span></div>
                      <div className="good"><b>{stats.update}</b><span>更新</span></div>
                      <div><b>{stats.skip}</b><span>跳过</span></div>
                      <div className={stats.conflict ? 'warn' : ''}><b>{stats.conflict}</b><span>冲突未导入</span></div>
                      <div className={stats.error ? 'bad' : ''}><b>{stats.error}</b><span>错误</span></div>
                    </div>
                    {missing > 0 && (
                      <div className="doc-gate warn" role="alert">
                        <b>有 {missing} 条未导入</b>
                        <span className="muted">
                          跳过 {stats.skip} 条（无变化 / 保留旧值 / 你选择了跳过）；
                          冲突未导入 {stats.conflict} 条（同 ID 内容不同，没有明确选择就保留旧值）。
                          需要这些内容时，请回到「检查结果」重新选择后再导入一次。
                        </span>
                      </div>
                    )}
                    {notWritten.length > 0 && (
                      <ul className="doc-diff">
                        {notWritten.slice(0, 8).map((d, i) => (
                          <li key={i}>
                            {TYPE_LABEL[d.objectType] ?? d.objectType} {d.objectId}：
                            {d.action === 'error'
                              ? (d.message ?? '未写入')
                              : d.action === 'conflict'
                                ? '冲突未导入（同 ID 内容不同，未明确选择）'
                                : '跳过（未导入）'}
                          </li>
                        ))}
                        {notWritten.length > 8 && <li>…等 {notWritten.length} 条未导入明细</li>}
                      </ul>
                    )}
                  </div>
                )
              })()}
            </div>

            <footer className="doc-wizard-foot">
              {stage === 'files' && (
                <>
                  <button className="ghost" onClick={requestCloseWizard}>取消</button>
                  <button className="primary" onClick={() => void startParse()} disabled={files.length === 0}>
                    开始解析
                  </button>
                </>
              )}
              {stage === 'parsing' && <button className="ghost" disabled>解析中…</button>}
              {stage === 'check' && (
                <>
                  <button className="ghost" onClick={() => setStage('files')}>上一步</button>
                  <button className="primary" onClick={() => setStage('confirm')}>下一步</button>
                  {issueCounts.error > 0 && <span className="err">存在错误，确认导入将不可用。</span>}
                </>
              )}
              {stage === 'confirm' && (
                <>
                  <button className="ghost" onClick={() => setStage('check')} disabled={busy}>上一步</button>
                  {gate.message && <span className="err doc-gate-hint">{gate.message}</span>}
                  <button
                    className="primary"
                    onClick={() => void doCommit()}
                    disabled={busy || gate.count > 0 || issueCounts.error > 0 || (issueCounts.warning > 0 && !warningsOk)}
                    title={gate.message ?? undefined}
                  >
                    {busy ? '写入中…' : '确认导入'}
                  </button>
                </>
              )}
              {stage === 'result' && (
                <>
                  <button className="ghost" onClick={() => { closeWizard(); void loadCenter() }}>查看资料</button>
                  <button className="primary" onClick={closeWizard}>完成</button>
                </>
              )}
            </footer>
          </div>
        </div>
      )}

      {/* 关闭导入向导前的未保存确认（Esc / 取消） */}
      {discardAsk && (
        <Dialog
          title="放弃本次导入？"
          size="confirm"
          ariaLabel="放弃本次导入"
          onClose={() => setDiscardAsk(false)}
          footer={(
            <>
              <Button variant="ghost" onClick={() => setDiscardAsk(false)}>继续编辑</Button>
              <Button variant="danger" onClick={closeWizard}>放弃并关闭</Button>
            </>
          )}
        >
          <p className="muted">
            已选择 {files.length} 个文件，解析结果尚未写入项目。关闭后需要重新选择文件并解析。
          </p>
        </Dialog>
      )}

      {/* ---------- 导入记录 ---------- */}
      {recordsOpen && (
        <div className="modal" role="dialog" aria-label="导入记录">
          <div className="modal-box doc-records">
            <header className="doc-records-head">
              <h3>导入记录</h3>
              <button className="ghost" onClick={() => { setRecordsOpen(false); setPkgDetail(null) }}>关闭</button>
            </header>
            {recordsError && <p className="err">{recordsError}</p>}
            <div className="doc-records-body">
              <div className="doc-records-list">
                {packages.length === 0 && <p className="muted">还没有导入记录。</p>}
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
                      <span className="doc-record-stats">{statsLine(statsOfSummary(p.summary))}</span>
                      <span className={`chip ${st.cls}`}>{st.label}</span>
                    </button>
                  )
                })}
              </div>
              <div className="doc-records-detail">
                {!pkgDetail && <p className="muted">选择左侧批次查看原始文件、解析结果、校验结果与关联资料。</p>}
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
                    <p className="muted">批次 {pkgDetail.package.bizId} · {timeText(pkgDetail.package.createdAt)}</p>

                    <h4>原始文件</h4>
                    {pkgDetail.files.map((f) => (
                      <div className="doc-record-file-row" key={`${f.fileName}-${f.storedRelPath ?? ''}`}>
                        <span>{f.fileName}</span>
                        <span className="muted">{f.format.toUpperCase()} · {sizeText(f.size)} · {f.status === 'failed' ? '解析失败' : '已解析'}</span>
                        <button
                          className="ghost"
                          disabled={!f.absPath}
                          onClick={() => void openLocation(f.absPath)}
                        >
                          打开文件位置
                        </button>
                        {f.message && <span className="err">{f.message}</span>}
                      </div>
                    ))}

                    <h4>解析与导入摘要</h4>
                    <div className="doc-confirm-summary small">
                      <div><b>{Number(pkgDetail.summary.total ?? 0)}</b><span>条目</span></div>
                      <div className="good"><b>{pkgStats.create}</b><span>创建</span></div>
                      <div className="good"><b>{pkgStats.update}</b><span>更新</span></div>
                      <div><b>{pkgStats.skip}</b><span>跳过</span></div>
                      <div className={pkgStats.conflict ? 'warn' : ''}>
                        <b>{pkgStats.conflict}</b><span>冲突未导入</span>
                      </div>
                      <div className={pkgStats.error ? 'bad' : ''}>
                        <b>{pkgStats.error}</b><span>错误</span>
                      </div>
                    </div>

                    <h4>校验结果</h4>
                    {pkgDetail.issues.length === 0 && <p className="muted">没有记录问题。</p>}
                    <div className="doc-issues compact">
                      {pkgDetail.issues.map((i: DocImportIssueRow) => (
                        <div key={i.id} className={`doc-issue lv-${i.level}`}>
                          <span className={`chip ${i.level === 'error' ? 'c-missing' : i.level === 'warning' ? 'c-pending' : 'c-orphan'}`}>
                            {i.level === 'error' ? '错误' : i.level === 'warning' ? '警告' : '提示'}
                          </span>
                          <span className="doc-issue-file">{i.fileName || '—'}</span>
                          <span className="doc-issue-msg">{i.message}</span>
                        </div>
                      ))}
                    </div>

                    <h4>关联资料</h4>
                    {pkgDetail.objects.length === 0 && <p className="muted">没有关联资料。</p>}
                    <div className="doc-record-objects">
                      {pkgDetail.objects.map((o, i) => (
                        <span className="chip" key={`${o.category}:${o.objectBizId}:${i}`}>
                          {CATEGORY_LABEL[o.category] ?? o.category} · {o.name}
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
          title="新增资料"
          size="confirm"
          ariaLabel="选择资料类型"
          onClose={() => setTypePickOpen(false)}
          footer={<Button variant="ghost" onClick={() => setTypePickOpen(false)}>取消</Button>}
        >
          <p className="muted">当前是「全部资料」，先选要新增哪一类。</p>
          <div className="doc-type-pick">
            {CATS.filter((c) => c.id !== 'all').map((c) => (
              <Button
                key={c.id}
                variant="ghost"
                onClick={() => startCreate(c.id as DocCategory)}
              >
                {c.label}
              </Button>
            ))}
          </div>
        </Dialog>
      )}

      {/* ---------- 编辑 / 新增 ---------- */}
      {editor && (
        <Dialog
          title={editor.mode === 'create' ? '新增资料' : '编辑资料'}
          size="normal"
          ariaLabel={editor.mode === 'create' ? '新增资料' : '编辑资料'}
          onClose={() => setEditor(null)}
          busy={editor.busy}
          footer={(
            <>
              <Button variant="ghost" onClick={() => setEditor(null)} disabled={editor.busy}>取消</Button>
              <Button variant="primary" onClick={() => void saveEditor()} loading={editor.busy}>
                {editor.busy ? '保存中…' : '保存'}
              </Button>
            </>
          )}
        >
          <p className="doc-detail-id mono">
            {editor.mode === 'create' ? CATEGORY_LABEL[editor.category] ?? editor.category : editor.bizId}
          </p>
          {editor.error && <p className="err">{editor.error}</p>}
          <div className="doc-form">
            {EDIT_FIELDS[editor.category].map((f) => (
              <FormField
                key={f.key}
                label={f.label}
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
          title="删除这一条？"
          size="confirm"
          ariaLabel="确认删除"
          onClose={() => setDeleteAsk(null)}
          footer={(
            <>
              <Button variant="ghost" onClick={() => setDeleteAsk(null)} disabled={deleteAsk.busy}>
                {deleteAsk.error ? '知道了' : '取消'}
              </Button>
              {!deleteAsk.error && (
                <Button variant="danger" onClick={() => void confirmDelete()} loading={deleteAsk.busy}>
                  {deleteAsk.busy ? '删除中…' : '确认删除'}
                </Button>
              )}
            </>
          )}
        >
          <p className="muted">
            {deleteAsk.label} {deleteAsk.bizId}：删除为逻辑删除，资料不再显示；版本与原始文件保留。
            若被其他资料引用，会提示并拒绝删除。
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
        <option value="">（不选）</option>
        {f.options.map((o) => (
          <option key={o} value={o}>{f.optionLabels?.[o] ?? o}</option>
        ))}
      </select>
    )
  }

  const refCat = refTargetFor(f, { ...ctx, ...values })
  if (f.ref || f.refFrom) {
    const list = refCat ? (options[refCat] ?? []) : []
    return (
      <select id={id} className="doc-form-input" value={value} onChange={(e) => onChange(f.key, e.target.value)}>
        <option value="">{value && f.refFrom ? `（找不到：${value}）` : '（不选）'}</option>
        {list.map((r) => (
          <option key={r.id} value={r.id}>{`${r.name}（${r.id}）`}</option>
        ))}
        {value && !list.some((r) => r.id === value) && (
          <option value={value}>{`${value}（当前值）`}</option>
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
