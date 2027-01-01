/**
 * UI-07《图片生成工作区》—— 三栏：左生成对象 280 / 中生成设置与结果 自适应 / 右参数面板 320。
 *
 * 依据：`GPT讨论稿/界面细节设计/界面设计讨论8.txt`（UI-07 全文）、
 * 讨论20 R-004 / R-005 / R-006 / R-017、`新基线/03-UI裁决与状态字典.md` R-026 / R-029 / R-032。
 *
 * 边界：
 *   - 本页只负责「输入提示词 → 选模型与参数 → 建任务 → 看结果 → 保存为候选」（R-006）；
 *   - 正式采用 / 设置默认图片属于 UI-06（R-027），本页不做；
 *   - **生成结果不自动成为候选**（R-026）：必须点「保存到当前资产」才建版本；
 *   - 模型能力只认适配器登记（R-017），不按模型名猜参数。
 *
 * 数据全部来自 `asset.detail` / `assetGen.*` / `media.*` / `job.*`（Renderer 不碰 fs / db）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  AnchorKind,
  AssetDetail,
  AssetImportResult,
  AssetReferenceImage,
  AssetReferenceView,
  AssetReviewStatus,
  AssetSummary,
  AssetType,
  AssetVersionRow,
  DefaultModelRefView,
  ImageModelOption,
  ImageModelStatus,
  JobDetail,
  JobResultRow,
  JobRow,
  JobStatus,
  MediaLibraryRow,
  PromptSource,
  ReferencePurpose,
} from '@shared/ipc-contract'
import { JOB_STATUSES } from '@shared/status'
import { buildAnchorPromptDraft, buildAssetPromptDraft } from '@shared/prompt-draft'
import { pickInitialModel } from '@shared/model-selection'
import { isPromptHandEdited } from '@shared/asset-gen-switch'
import { buildViewPrompt, TOOL_ASPECT_RATIOS, viewPromptSpec } from '@shared/view-prompt'
import {
  defaultViewKind,
  isRegisteredViewKind,
  viewsFor,
} from '@shared/view-kind'
import { Icon } from './icons'
import { Tooltip, useOverlayFocus } from './ui'
  import { useImageOriginal } from './hooks/useImageOriginal'
import { localizedId as zhId } from './display-id-text'
import { useUnsavedChanges } from './unsaved'
import i18n from './i18n'
import './asset-gen.css'

/** 从 UI-06「生成图片」带入 UI-07 的上下文（R-026 / UI-06 §10.2） */
export interface GenImageContext {
  /** 当前项目 ID（PROJECT_001） */
  projectId: string
  /** 项目名（给人看） */
  projectName: string
  /** 工程根（生成任务落盘用） */
  projectRoot: string
  assetType: AssetType
  assetBizId: string
  assetName: string
  /** 资产文字描述（资产表里的 background / description）；本页只读 + 临时改 */
  description: string
  /** 当前已有图片信息（完整版本行，含 relPath，供参考图与大图用） */
  versions: AssetVersionRow[]
  /**
   * B-01：从 UI-06 带入的目标用途/视图（R-032）。
   * 不传时按资产类型取默认视图（角色定妆照 / 场景空镜 / 道具单品）。
   */
  initialViewKind?: string
}

const TYPE_LABEL_KEY: Record<AssetType, string> = {
  character: 'assetGen.types.character',
  scene: 'assetGen.types.scene',
  prop: 'assetGen.types.prop',
  shot: 'assetGen.types.shot',
}

const PROMPT_SOURCE_KEY: Record<PromptSource, string> = {
  assetProfile: 'assetGen.promptSource.assetProfile',
  anchorPrompt: 'assetGen.promptSource.anchorPrompt',
  manual: 'assetGen.promptSource.manual',
  history: 'assetGen.promptSource.history',
}

/** UI-07 §7.1 的 5 种比例（顺序即界面顺序；实际显示按模型能力过滤）。清单与视图模板共用一份 */
const ASPECT_RATIOS: readonly string[] = TOOL_ASPECT_RATIOS
/**
 * UI-07 §7.2：生成数量 1 / 2 / 4，**始终可选**。
 * 张数是任务层拆分（N 张 = N 条 n=1 任务，问题 6），不再按模型 candidateCount 禁用。
 */
const COUNTS = [1, 2, 4] as const
const MAX_COUNT = Math.max(...COUNTS)
/** 参考图最多 4 张（UI-07 §9.3） */
const MAX_REFS = 4

/** B-21：图片模型五态文案，与视频侧 U09-01 完全同口径 */
const MODEL_STATUS_KEY: Record<ImageModelStatus, string> = {
  available: 'assetGen.modelStatus.available',
  notConfigured: 'assetGen.modelStatus.notConfigured',
  configError: 'assetGen.modelStatus.configError',
  unavailable: 'assetGen.modelStatus.unavailable',
  capabilityUnknown: 'assetGen.modelStatus.capabilityUnknown',
}

/** B-19：参考图用途 */
const REF_PURPOSE_KEY: Record<ReferencePurpose, string> = {
  appearance: 'assetGen.refPurpose.appearance',
  style: 'assetGen.refPurpose.style',
  composition: 'assetGen.refPurpose.composition',
}

const REF_PURPOSE_ORDER: ReferencePurpose[] = ['appearance', 'style', 'composition']

/**
 * B-17：参考图三种来源。资产已有图走 versionBizId；
 * 素材库 / 本地导入先登记到 `doc_media_file`，再以 mediaFileBizId 提交。
 */
type RefSource = 'asset' | 'mediaLibrary' | 'local'

interface SelectedRef {
  /** 列表 key：v:<versionId> / f:<fileId> */
  key: string
  source: RefSource
  versionBizId?: string
  mediaFileBizId?: string
  fileName: string
  relPath: string
  reviewStatus?: AssetReviewStatus
  /** B-19：模型支持用途区分时才写 */
  purpose?: ReferencePurpose
}

const REF_SOURCE_KEY: Record<RefSource, string> = {
  asset: 'assetGen.refSource.asset',
  mediaLibrary: 'assetGen.refSource.mediaLibrary',
  local: 'assetGen.refSource.local',
}

/** 取路径里的文件名（Renderer 不引 node:path） */
function baseNameOf(p: string): string {
  const parts = String(p ?? '').split(/[\\/]/)
  return parts[parts.length - 1] || p
}

const REVIEW_KEY: Record<AssetReviewStatus, string> = {
  candidate: 'assetGen.review.candidate',
  adopted: 'assetGen.review.adopted',
  deleted: 'assetGen.review.deleted',
  pending_review: 'assetGen.review.pending_review',
  rejected: 'assetGen.review.rejected',
}

type Dialog =
  | { kind: 'preview'; relPath: string; title: string; versionBizId?: string }
  | { kind: 'params'; job: JobRow; result?: JobResultRow }
  | { kind: 'batchSave'; ids: string[] }
  | { kind: 'batchDelete'; ids: string[] }
  | null

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function fmtTime(ts: number | null): string {
  if (!ts) return '—'
  try {
    return new Date(ts).toLocaleString()
  } catch {
    return String(ts)
  }
}

function readBool(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key)
    if (v === '1') return true
    if (v === '0') return false
  } catch { /* 隐私模式 */ }
  return fallback
}

/** 任务是否还在跑（决定要不要继续轮询） */
function isRunning(status: JobStatus): boolean {
  return status === 'pending' || status === 'submitting' || status === 'queued'
    || status === 'generating' || status === 'unknown'
}

function statusChipClass(status: AssetReviewStatus): string {
  if (status === 'adopted') return 'chip c-ok'
  if (status === 'candidate' || status === 'pending_review') return 'chip c-pending'
  return 'chip'
}

/** view_kind → 当前语言展示名；空串按默认视图，未知值原样返回（与 viewKindLabel 同口径） */
function viewKindText(viewKind: string, assetType: AnchorKind): string {
  const raw = String(viewKind ?? '').trim()
  const kind = raw || defaultViewKind(assetType)
  const key = `assetGen.viewKind.${kind}`
  return i18n.exists(key) ? i18n.t(key) : (raw || kind)
}

export default function AssetGenPage({
  ctx,
  onBack,
  onOpenModelSettings,
  onOpenTask,
}: {
  ctx: GenImageContext
  onBack: () => void
  /** 「前往模型与接口设置」（UI-13）；没注入时按钮禁用 */
  onOpenModelSettings?: () => void
  /** B-20：任务卡「查看详情」→ 任务中心定位到该任务；没注入时按钮禁用 */
  onOpenTask?: (jobBizId: string) => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const root = ctx.projectRoot.trim()

  /**
   * 当前生成对象（B-05）：从 UI-06 带入，可在本页「更换资产」后切换。
   * 只改本页状态；不写回资产、不改变全局默认模型（U13-01）。
   */
  const [current, setCurrent] = useState<{
    assetType: AssetType
    assetBizId: string
    assetName: string
    description: string
  }>(() => ({
    assetType: ctx.assetType,
    assetBizId: ctx.assetBizId,
    assetName: ctx.assetName,
    description: ctx.description,
  }))

  /** UI-07 只给角色 / 场景 / 道具出图；视图注册表也只接受这三类 */
  const assetKind: AnchorKind | null = current.assetType === 'shot' ? null : current.assetType

  // ---------- 目标用途/视图（R-032 / B-01） ----------
  const [viewKind, setViewKind] = useState<string>(() => {
    if (!assetKind) return ''
    const wanted = String(ctx.initialViewKind ?? '').trim()
    return wanted && isRegisteredViewKind(wanted, assetKind) ? wanted : defaultViewKind(assetKind)
  })
  const viewOptions = assetKind ? viewsFor(assetKind) : []

  // ---------- 资产（本页只读；描述可临时改，不回写） ----------
  const [detail, setDetail] = useState<AssetDetail | null>(null)
  const [detailState, setDetailState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [detailError, setDetailError] = useState<string | null>(null)
  const [draftDescription, setDraftDescription] = useState(current.description)

  // ---------- 模型 / 参数 ----------
  const [models, setModels] = useState<ImageModelOption[]>([])
  const [modelState, setModelState] = useState<'loading' | 'ready' | 'error'>('loading')
  /** 设置里的默认图片模型（U13-01）；只在打开页面时决定初始选择，切模型不回写 */
  const [defaultModel, setDefaultModel] = useState<DefaultModelRefView | null>(null)
  const [providerId, setProviderId] = useState('')
  const [modelId, setModelId] = useState('')

  const [prompt, setPrompt] = useState('')
  const [promptSource, setPromptSource] = useState<PromptSource>('assetProfile')
  const [initialPrompt, setInitialPrompt] = useState('')
  const [aspectRatio, setAspectRatio] = useState('1:1')
  /** 用户是否手动点过比例：视图切换只在不手改时跟随视图默认比例 */
  const [aspectTouched, setAspectTouched] = useState(false)
  const [count, setCount] = useState<number>(1)
  /**
   * B-14：标准生成 / 高级设置两种模式互斥。标准模式只保留必要参数并隐藏高级区；
   * 高级模式展开当前模型登记过的高级参数。切换不清空已选值。
   */
  const [mode, setMode] = useState<'standard' | 'advanced'>('standard')
  const [size, setSize] = useState('')
  const [resolution, setResolution] = useState('')
  // B-16 高级参数：只有模型能力登记时才显示 / 提交
  const [negativePrompt, setNegativePrompt] = useState('')
  const [quality, setQuality] = useState('')
  const [seedText, setSeedText] = useState('')
  const [styleStrengthText, setStyleStrengthText] = useState('')
  const [referenceWeightText, setReferenceWeightText] = useState('')
  const [outputFormat, setOutputFormat] = useState('')
  // B-17 参考图：三类来源统一成一个选择列表
  const [selectedRefs, setSelectedRefs] = useState<SelectedRef[]>([])
  /** 素材库选择弹窗 */
  const [libOpen, setLibOpen] = useState(false)
  const [libQuery, setLibQuery] = useState('')
  const [libRows, setLibRows] = useState<MediaLibraryRow[]>([])
  const [libState, setLibState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [libError, setLibError] = useState<string | null>(null)
  /** B-22：导入外部图片时可选填的外部工具名 */
  const [importOpen, setImportOpen] = useState(false)
  const [importTool, setImportTool] = useState('')

  // ---------- 任务 / 结果 ----------
  const [jobs, setJobs] = useState<JobRow[]>([])
  const [activeJobId, setActiveJobId] = useState<string | null>(null)
  const [jobDetail, setJobDetail] = useState<JobDetail | null>(null)
  /**
   * 问题 6：一次生成 N 张 = N 条 n=1 任务。结果区按这批任务**汇总展示**
   * （按批次/资产），而不是只看第一条任务；用户点历史任务时收敛回那一条。
   */
  const [resultJobIds, setResultJobIds] = useState<string[]>([])
  const [batchDetails, setBatchDetails] = useState<JobDetail[]>([])
  const [discarded, setDiscarded] = useState<string[]>([])
  /** 结果网格的勾选（UI-07 §14.3：保存选中 / 删除选中） */
  const [checkedResults, setCheckedResults] = useState<string[]>([])
  /** 本次保存返回的版本 ID；即使详情刷新短暂竞态，也能立即更新结果卡状态。 */
  const [savedResultIds, setSavedResultIds] = useState<Record<string, string>>({})
  /** 拖拽外部图片进入本页时的视觉反馈 */
  const [dropActive, setDropActive] = useState(false)

  // ---------- 缩略图 ----------
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [thumbTried, setThumbTried] = useState<Record<string, true>>({})
  const [thumbFailed, setThumbFailed] = useState<Record<string, true>>({})

  // ---------- 界面 ----------
  // B-15 / UI-07 §19：1180–1359 px 两侧面板默认折叠；用户存过偏好则按用户存的选择。
  const [leftOpen, setLeftOpen] = useState(() =>
    readBool('wb.ui07.leftOpen', window.innerWidth >= 1360))
  const [rightOpen, setRightOpen] = useState(() =>
    readBool('wb.ui07.rightOpen', window.innerWidth >= 1360))
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyStatus, setHistoryStatus] = useState<JobStatus | 'all'>('all')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [dialog, setDialog] = useState<Dialog>(null)

  // ---------- 更换资产（B-05 / 讨论8 §4.4） ----------
  const [picker, setPicker] = useState<{
    type: 'character' | 'scene' | 'prop'
    query: string
    assets: AssetSummary[]
    state: 'loading' | 'ready' | 'error'
    error: string | null
  } | null>(null)
  /** 已手改提示词时的二次确认：选中的目标资产先在 pending 里等用户决定 */
  const [pendingSwitch, setPendingSwitch] = useState<AssetSummary | null>(null)

  // A-04：提示词手改 / 描述临时修改会在退出时丢失，登记为未保存编辑
  const assetGenDirty = isPromptHandEdited(prompt, initialPrompt, promptSource)
    || draftDescription !== current.description
  useUnsavedChanges('assetGen', assetGenDirty, t('assetGen.unsaved.label'))

  // P3 焦点：本页存量弹窗仍用 .asset-overlay，补 Esc / Tab 陷阱 / 关闭后焦点归还
  // （与 ui/Dialog 一致；新代码优先用 ui/Dialog）。从最上层往下关，一次只关一个。
  useOverlayFocus(
    dialog !== null || picker !== null || pendingSwitch !== null
      || importOpen || historyOpen || libOpen,
    () => {
      if (pendingSwitch) setPendingSwitch(null)
      else if (picker) setPicker(null)
      else if (importOpen) setImportOpen(false)
      else if (historyOpen) setHistoryOpen(false)
      else if (libOpen) setLibOpen(false)
      else setDialog(null)
    },
    { busy: busy !== null,
      key: pendingSwitch ? 'switch'
        : picker ? 'picker'
          : importOpen ? 'import'
            : historyOpen ? 'history'
              : libOpen ? 'library'
                : (dialog?.kind ?? '') },
  )

  const rootRef = useRef(root)
  useEffect(() => { rootRef.current = root }, [root])

  // ---------- 读取：资产详情 ----------
  const loadDetail = useCallback(async (): Promise<void> => {
    const r = rootRef.current
    if (!r) { setDetailState('error'); setDetailError(i18n.t('assetGen.errors.noProject')); return }
    setDetailState('loading')
    setDetailError(null)
    try {
      const d = await window.api.cmd('asset.detail', {
        root: r,
        assetType: current.assetType,
        assetBizId: current.assetBizId,
      })
      setDetail(d)
      setDetailState('ready')
    } catch (e) {
      setDetail(null)
      setDetailState('error')
      setDetailError(errText(e))
    }
  }, [current.assetType, current.assetBizId])

  // ---------- 读取：模型清单（R-017）+ 默认图片模型（U13-01） ----------
  const loadModels = useCallback(async (): Promise<void> => {
    setModelState('loading')
    try {
      const list = await window.api.query('assetGen.models')
      setModels(list)
      // 默认模型读不到不影响本页（按「没有默认」处理，回落第一个可用）
      try {
        const defaults = await window.api.query('providers.defaults')
        setDefaultModel(defaults.image)
      } catch {
        setDefaultModel(null)
      }
      setModelState('ready')
    } catch (e) {
      setModels([])
      setDefaultModel(null)
      setModelState('error')
      setError(i18n.t('assetGen.errors.modelsLoadFailed', { error: errText(e) }))
    }
  }, [])

  // ---------- 读取：本资产的任务 ----------
  const loadJobs = useCallback(async (): Promise<void> => {
    const r = rootRef.current
    if (!r) return
    try {
      const all = await window.api.query('job.list', { root: r })
      const mine = all.filter((j) => {
        const req = j.request ?? {}
        return req.assetBizId === current.assetBizId && req.assetType === current.assetType
      })
      setJobs(mine)
      setActiveJobId((cur) => {
        if (cur && mine.some((j) => j.bizId === cur)) return cur
        return mine[0]?.bizId ?? null
      })
    } catch {
      // 任务列表失败不阻塞本页（模型/资产仍可用）
    }
  }, [current.assetType, current.assetBizId])

  const loadJobDetail = useCallback(async (jobBizId: string | null): Promise<void> => {
    const r = rootRef.current
    if (!r || !jobBizId) { setJobDetail(null); return }
    try {
      setJobDetail(await window.api.query('job.get', { root: r, jobBizId }))
    } catch {
      setJobDetail(null)
    }
  }, [])

  /** 读这批任务的全部详情（结果区按批次汇总；单张时就是一条） */
  const loadBatchDetails = useCallback(async (ids: string[]): Promise<void> => {
    const r = rootRef.current
    if (!r || ids.length === 0) { setBatchDetails([]); return }
    const rows = await Promise.all(ids.map(async (jobBizId) => {
      try {
        return await window.api.query('job.get', { root: r, jobBizId })
      } catch {
        return null
      }
    }))
    setBatchDetails(rows.filter((d): d is JobDetail => d !== null))
  }, [])

  const refreshAll = useCallback(async (): Promise<void> => {
    await Promise.all([loadDetail(), loadJobs()])
  }, [loadDetail, loadJobs])

  // 首次进入
  useEffect(() => {
    void loadModels()
    void refreshAll()
  }, [loadModels, refreshAll])

  // 资产所属对象的锚点提示词（purpose=anchor + prompt_type=image）；没有就回退资产资料
  const anchorPrompt = useMemo(() => {
    const list = detail?.prompts ?? []
    return list.find((p) =>
      p.promptType.trim().toLowerCase() === 'image'
      && (p.purpose ?? '').trim().toLowerCase() === 'anchor') ?? null
  }, [detail])

  /** 按资产资料拼草稿（visual_prompt 优先；描述用本页临时值） */
  function buildProfileDraft(): string {
    return buildAssetPromptDraft({
      assetName: detail?.name || current.assetName,
      assetType: current.assetType,
      description: draftDescriptionRef.current,
      visualPrompt: detail?.fields.visual_prompt == null
        ? null
        : String(detail.fields.visual_prompt),
      projectVisualStyle: detail?.projectVisualStyle ?? null,
    }, i18n.language)
  }

  /**
   * 道具生成时的 asset_reference 判定：以 `asset.detail.references` 为准
   * （与后端解析同一份数据；角色 / 场景恒为空）。
   * B1：画面人物先看显式声明 `detail.fields.contains_person`；旧数据空值回退 notes 标记。
   */
  const containsPerson = current.assetType === 'prop'
    ? String(detail?.fields?.contains_person ?? '').trim()
    : ''
  // C4：角色主体类型（human / animal / object）；空 = human，只影响角色视图文案
  const subjectType = current.assetType === 'character'
    ? String(detail?.fields?.subject_type ?? '').trim()
    : ''
  const legacyUnknownPersonNote = String(detail?.fields?.notes ?? '').includes('画面内人物为无名者')
  const hasAssetReference = current.assetType === 'prop' && (
    containsPerson === 'character'
      ? true
      : containsPerson === 'none'
        ? false
        : (detail?.references ?? []).length > 0
  )
  const hasUnknownPerson = current.assetType === 'prop' && (
    containsPerson === 'unnamed'
      ? true
      : containsPerson === '' && legacyUnknownPersonNote
  )

  /** 基础描述（**不含**视图模板）：按来源取锚点提示词或资产资料；不传时锚点优先 */
  function buildBasePromptDraft(source?: PromptSource): string {
    const fromAnchor = source ? source === 'anchorPrompt' : !!anchorPrompt
    return fromAnchor && anchorPrompt
      ? buildAnchorPromptDraft({
        promptContent: anchorPrompt.content,
        projectVisualStyle: detail?.projectVisualStyle ?? null,
      }, i18n.language)
      : buildProfileDraft()
  }

  /**
   * 基础描述 + 当前视图模板（R-032，`shared/view-prompt.ts`）。
   * 旧混合稿会先清掉旧视图排版；重复调用不会叠加视图段，也不会双重视觉定位。
   */
  function buildViewPromptDraft(base: string): string {
    if (!assetKind) return base
    return buildViewPrompt({
      assetType: assetKind,
      viewKind,
      basePrompt: base,
      hasAssetReference,
      hasUnknownPerson,
      containsPerson,
      subjectType,
    }, i18n.language).prompt
  }

  // 资产信息到达后重建初始提示词草稿：切换资产 / 刷新都重建；默认锚点提示词优先。
  // 用户手改过则保留（切换资产除外）。初始加载也按当前 viewKind 应用视图模板。
  const assetKey = `${current.assetType}:${current.assetBizId}`
  const draftDescriptionRef = useRef(draftDescription)
  useEffect(() => { draftDescriptionRef.current = draftDescription }, [draftDescription])
  const seededAssetKey = useRef<string | null>(null)
  /** 切换资产时用户选择「保留当前提示词」：只重建上下文，不覆盖文本 */
  const keepPromptOnSwitch = useRef(false)
  /** 已应用过视图模板的视图值：初始 / 切换资产由下面的 seed 应用，用户切视图走视图 effect */
  const appliedViewRef = useRef(viewKind)
  useEffect(() => {
    if (detailState !== 'ready' || !detail) return
    if (detail.assetType !== current.assetType || detail.assetBizId !== current.assetBizId) return
    const assetChanged = seededAssetKey.current !== assetKey
    if (!assetChanged && promptSource === 'manual') return
    seededAssetKey.current = assetKey
    appliedViewRef.current = viewKind
    const draft = buildViewPromptDraft(buildBasePromptDraft())
    const source: PromptSource = anchorPrompt ? 'anchorPrompt' : 'assetProfile'
    setInitialPrompt(draft)
    if (assetChanged && keepPromptOnSwitch.current) {
      // B-05：用户选「保留」→ 上下文（初始草稿 / 来源）照常重建，文本不覆盖
      keepPromptOnSwitch.current = false
      return
    }
    setPrompt(draft)
    setPromptSource(source)
  }, [detailState, detail, anchorPrompt, current.assetName, current.assetType, current.assetBizId, assetKey, promptSource])

  /**
   * 目标视图切换（R-032）：提示词未手改（source = anchorPrompt / assetProfile）时
   * 按「基础描述 + 当前视图模板」重建；手改（manual / history）不覆盖，只提示。
   */
  useEffect(() => {
    if (appliedViewRef.current === viewKind) return
    appliedViewRef.current = viewKind
    if (!assetKind || detailState !== 'ready' || !detail) return
    if (promptSource === 'manual' || promptSource === 'history'
      || isPromptHandEdited(prompt, initialPrompt, promptSource)) {
      setNotice(i18n.t('assetGen.notices.viewSwitchSkippedManual'))
      return
    }
    const source: PromptSource = promptSource === 'assetProfile'
      ? 'assetProfile'
      : (anchorPrompt ? 'anchorPrompt' : 'assetProfile')
    const draft = buildViewPromptDraft(buildBasePromptDraft(source))
    setInitialPrompt(draft)
    setPrompt(draft)
    setPromptSource(source)
    setNotice(i18n.t('assetGen.notices.promptRebuiltForView', { view: viewKindText(viewKind, assetKind) }))
  }, [viewKind, assetKind, detailState, detail, anchorPrompt, promptSource, prompt, initialPrompt])

  // 模型选定：默认图片模型在可用清单里就选它，否则第一个可用（U13-01）。
  // 页面内的临时切换只改本页状态，不写回 providers.defaults。
  const availableModels = useMemo(
    () => models.filter((m) => m.status === 'available'),
    [models],
  )
  const currentModel = useMemo(() => {
    const byProvider = availableModels.filter((m) => m.providerId === providerId)
    const hit = byProvider.find((m) => m.modelId === modelId)
    return hit ?? pickInitialModel(availableModels, defaultModel)
  }, [availableModels, providerId, modelId, defaultModel])

  /** 切换模型：保留兼容参数，不静默丢提示词（UI-07 §8.3）；模型状态由清单决定 */
  function applyModelChoice(next: ImageModelOption): void {
    if (next.status !== 'available') return
    if (next.aspectRatios.length > 0 && !next.aspectRatios.includes(aspectRatio)) {
      setAspectRatio(next.aspectRatios[0]!)
      setNotice(i18n.t('assetGen.notices.aspectFallback', { old: aspectRatio, next: next.aspectRatios[0] }))
    }
    if (size && !next.sizes.includes(size)) setSize('')
    if (resolution && !next.resolutions.includes(resolution)) setResolution('')
    if (quality && !next.qualityLevels.includes(quality)) setQuality('')
    if (outputFormat && !next.outputFormats.includes(outputFormat)) setOutputFormat('')
    setProviderId(next.providerId)
    setModelId(next.modelId)
  }

  useEffect(() => {
    if (!currentModel) return
    if (currentModel.providerId !== providerId) setProviderId(currentModel.providerId)
    if (currentModel.modelId !== modelId) setModelId(currentModel.modelId)
  }, [currentModel, providerId, modelId])

  // 参数按能力自愈：比例不被当前模型支持时回落（数量 1/2/4 不受模型能力限制）
  useEffect(() => {
    if (!currentModel) return
    if (currentModel.aspectRatios.length > 0 && !currentModel.aspectRatios.includes(aspectRatio)) {
      setAspectRatio(currentModel.aspectRatios[0]!)
    }
  }, [currentModel, aspectRatio])

  /**
   * 初始 / 换资产后，比例跟随当前视图的默认值；用户手动点过比例后不再覆盖。
   * 放在模型能力自愈之后，避免被“模型不支持当前比例”回退到第一项。
   */
  useEffect(() => {
    if (!assetKind || detailState !== 'ready' || !detail || aspectTouched) return
    const want = viewPromptSpec(assetKind, viewKind).defaultAspectRatio
    if (!want || want === aspectRatio) return
    const supported = !currentModel
      || currentModel.aspectRatios.length === 0
      || currentModel.aspectRatios.includes(want)
    if (supported) setAspectRatio(want)
  }, [assetKind, viewKind, detailState, detail, currentModel, aspectRatio, aspectTouched])

  // B-16 / B-21：切换模型后清掉新模型没有登记的高级参数（界面本就不显示）
  useEffect(() => {
    if (!currentModel) return
    if (!currentModel.supportsNegativePrompt) setNegativePrompt('')
    if (currentModel.qualityLevels.length === 0) setQuality('')
    if (!currentModel.supportsSeed) setSeedText('')
    if (!currentModel.supportsStyleStrength) setStyleStrengthText('')
    if (!currentModel.supportsReferenceWeight) setReferenceWeightText('')
    if (currentModel.outputFormats.length === 0) setOutputFormat('')
    if (currentModel.sizes.length === 0) setSize('')
    if (currentModel.resolutions.length === 0) setResolution('')
  }, [currentModel])

  // 布局状态记忆（模型选择不再记忆：每次打开都按默认模型 / 第一个可用初始化，U13-01）
  useEffect(() => {
    try { localStorage.setItem('wb.ui07.leftOpen', leftOpen ? '1' : '0') } catch { /* 隐私模式 */ }
  }, [leftOpen])
  useEffect(() => {
    try { localStorage.setItem('wb.ui07.rightOpen', rightOpen ? '1' : '0') } catch { /* 隐私模式 */ }
  }, [rightOpen])

  // 选中任务 → 读详情
  useEffect(() => {
    void loadJobDetail(activeJobId)
  }, [activeJobId, loadJobDetail])

  // 批次里的每条任务 → 读详情（结果区汇总展示；单张时只有一条）
  useEffect(() => {
    void loadBatchDetails(resultJobIds)
  }, [resultJobIds, loadBatchDetails])

  // 任务在跑：轮询整批（状态未知也继续查，但**不自动重新提交**，R-028）
  useEffect(() => {
    const ids = resultJobIds.length > 0
      ? resultJobIds
      : (activeJobId ? [activeJobId] : [])
    if (ids.length === 0) return
    const anyRunning = ids.some((id) => {
      const row = jobs.find((j) => j.bizId === id)
      return row ? isRunning(row.status) : false
    })
    if (!anyRunning) return
    const timer = window.setInterval(() => {
      void (async () => {
        await loadJobs()
        if (activeJobId) await loadJobDetail(activeJobId)
        await loadBatchDetails(ids)
      })()
    }, 4000)
    return () => window.clearInterval(timer)
  }, [activeJobId, jobs, resultJobIds, loadJobs, loadJobDetail, loadBatchDetails])

  // 任务变化事件（提交后 / 别的页面触发）
  useEffect(() => {
    const onChange = (): void => { void loadJobs() }
    window.addEventListener('wb:jobs-changed', onChange)
    return () => window.removeEventListener('wb:jobs-changed', onChange)
  }, [loadJobs])

  // ---------- 缩略图（主进程 media.thumb） ----------
  const imageVersions = useMemo(
    () => (detail?.versions ?? []).filter((v) => v.mediaKind === 'image'),
    [detail],
  )
  const defaultImage = useMemo(
    () => imageVersions.find((v) => v.isDefault) ?? null,
    [imageVersions],
  )
  const adoptedCount = imageVersions.filter((v) => v.reviewStatus === 'adopted').length
  const candidateCount = imageVersions.filter((v) => v.reviewStatus === 'candidate').length
  const savedByRelPath = useMemo(() => {
    const map = new Map<string, AssetVersionRow>()
    for (const v of imageVersions) map.set(v.relPath, v)
    return map
  }, [imageVersions])

  /**
   * 道具 → 角色引用（asset_reference）在生图页的展示口径：
   * 自动引用来**已经读到的 `asset.detail.references`**（与后端解析同一份数据），
   * 前端不重复查数据库、也不自己猜 view_kind。
   */
  type ResolvedAutoReference = AssetReferenceView & { image: AssetReferenceImage }
  /** 只有道具生成才有「道具 → 角色」自动引用（角色 / 场景详情 references 恒为空） */
  const autoReferenceRows = useMemo(
    () => (current.assetType === 'prop' ? detail?.references ?? [] : []),
    [detail, current.assetType],
  )
  /** 角色已有可用已采用图、生成时会自动带上的引用 */
  const autoReferences = useMemo(
    () => autoReferenceRows.filter(
      (r): r is ResolvedAutoReference => r.image !== null,
    ),
    [autoReferenceRows],
  )
  /** 关系存在但角色还没有可用已采用图：后端会 assetReferenceMissing，界面先提示 */
  const autoReferencesMissing = useMemo(
    () => autoReferenceRows.filter((r) => r.image === null),
    [autoReferenceRows],
  )
  /** 手动参考图的去重键（与后端 mergeReferenceImages 同口径：优先 version，其次 file） */
  const manualRefKeys = useMemo(
    () => new Set(selectedRefs.map((r) => (
      r.versionBizId
        ? `version:${r.versionBizId}`
        : r.mediaFileBizId ? `file:${r.mediaFileBizId}` : ''
    )).filter(Boolean)),
    [selectedRefs],
  )
  /** 自动引用里已被手动选中的张数（后端合并会去重，不再重复发送） */
  const autoRefDuplicateCount = useMemo(
    () => autoReferences.filter(
      (r) => manualRefKeys.has(`version:${r.image.versionBizId}`),
    ).length,
    [autoReferences, manualRefKeys],
  )
  /** 本次实际会发送的张数 = 手动 N + 自动 M − 重复 */
  const referenceSendCount =
    selectedRefs.length + autoReferences.length - autoRefDuplicateCount

  const activeJob = useMemo(
    () => jobs.find((j) => j.bizId === activeJobId) ?? null,
    [jobs, activeJobId],
  )

  /** 本页只展示当前批次（或当前任务）的**图片结果**；被用户移除的不混进来 */
  const results = useMemo(() => {
    const details = resultJobIds.length > 0
      ? batchDetails
      : (jobDetail ? [jobDetail] : [])
    const seen = new Set<string>()
    const list: JobResultRow[] = []
    for (const detail of details) {
      for (const r of detail.results) {
        if (r.mediaType !== 'image') continue
        if (seen.has(r.bizId) || discarded.includes(r.bizId)) continue
        seen.add(r.bizId)
        list.push(r)
      }
    }
    return list
  }, [jobDetail, batchDetails, resultJobIds, discarded])

  /** 勾选只对当前结果区有效（任务切换 / 结果移除后自动忽略） */
  const checkedInResults = useMemo(
    () => checkedResults.filter((id) => results.some((r) => r.bizId === id)),
    [checkedResults, results],
  )
  const checkedResultsRows = useMemo(
    () => results.filter((r) => checkedInResults.includes(r.bizId)),
    [results, checkedInResults],
  )
  const checkedSavableCount = checkedResultsRows.filter((r) => r.fileStatus === 'downloaded').length
  const unsavedDownloadable = results.filter((r) => (
    r.fileStatus === 'downloaded' && !savedByRelPath.get(r.localPath ?? '')
  ))

  useEffect(() => {
    if (!root) return
    const wanted = new Set<string>()
    for (const v of imageVersions) wanted.add(v.relPath)
    for (const r of selectedRefs) {
      if (r.relPath) wanted.add(r.relPath)
    }
    // 自动引用（道具 → 角色）的缩略图：与手动参考同样预取，生成前能看见用的是哪张
    for (const r of autoReferenceRows) {
      if (r.image?.relPath) wanted.add(r.image.relPath)
    }
    for (const r of jobDetail?.results ?? []) {
      if (r.localPath) wanted.add(r.localPath)
    }
    for (const detail of batchDetails) {
      for (const r of detail.results) {
        if (r.localPath) wanted.add(r.localPath)
      }
    }
    const todo = [...wanted].filter((p) => !thumbs[p] && !thumbTried[p])
    if (todo.length === 0) return
    let alive = true
    void (async () => {
      const add: Record<string, string> = {}
      const bad: Record<string, true> = {}
      for (const relPath of todo) {
        try {
          const res = await window.api.query('media.thumb', { root, relPath, width: 480 })
          add[relPath] = res.dataUrl
        } catch {
          bad[relPath] = true
        }
      }
      if (!alive) return
      setThumbs((prev) => ({ ...prev, ...add }))
      setThumbFailed((prev) => ({ ...prev, ...bad }))
      setThumbTried((prev) => {
        const next = { ...prev }
        for (const p of todo) next[p] = true
        return next
      })
    })()
    return () => { alive = false }
  }, [root, imageVersions, selectedRefs, autoReferenceRows, jobDetail, batchDetails, thumbs, thumbTried])

  // ---------- 派生：可选比例 / 数量 / 参考图 ----------
  const aspectChoices = useMemo(() => {
    if (!currentModel) return [...ASPECT_RATIOS]
    const supported = ASPECT_RATIOS.filter((r) => currentModel.aspectRatios.includes(r))
    // 模型登记的比例可能不在 5 项里（如 4:7）：如实列出来，不硬套 5 项
    const extra = currentModel.aspectRatios.filter((r) => !(ASPECT_RATIOS as readonly string[]).includes(r))
    return [...supported, ...extra]
  }, [currentModel])

  // 1/2/4 始终可选：张数是工具层拆分，不再查模型 candidateCount
  const countChoices = useMemo(() => COUNTS.map((c) => ({ value: c, enabled: true })), [])

  const assetRefCandidates = useMemo(
    () => imageVersions.filter((v) => v.reviewStatus !== 'deleted'),
    [imageVersions],
  )
  /** 参考图上限：全局最多 4 张，模型登记了更小上限时取更小值 */
  const maxRefs = Math.min(
    MAX_REFS,
    Math.max(0, currentModel?.maxReferenceImages ?? MAX_REFS),
  )
  const supportsRefPurposes = (currentModel?.referencePurposes.length ?? 0) > 0

  function addRefs(rows: SelectedRef[]): void {
    const room = maxRefs - selectedRefs.length
    if (room <= 0) {
      setNotice(i18n.t('assetGen.notices.refsFullRemoveFirst', { max: maxRefs }))
      return
    }
    const fresh = rows.filter((r) => !selectedRefs.some((x) => x.key === r.key))
    const take = fresh.slice(0, room)
    if (fresh.length > take.length) {
      setNotice(i18n.t('assetGen.notices.refsTruncated', { max: maxRefs, added: take.length }))
    }
    if (take.length > 0) setSelectedRefs((prev) => [...prev, ...take])
  }

  function removeRef(key: string): void {
    setSelectedRefs((prev) => prev.filter((r) => r.key !== key))
  }

  function setRefPurpose(key: string, purpose: ReferencePurpose | ''): void {
    setSelectedRefs((prev) => prev.map((r) => (
      r.key === key ? { ...r, ...(purpose ? { purpose } : { purpose: undefined }) } : r
    )))
  }

  /** 资产已有图：勾选 / 取消 */
  function toggleAssetRef(v: AssetVersionRow): void {
    const key = `v:${v.bizId}`
    if (selectedRefs.some((r) => r.key === key)) {
      removeRef(key)
      return
    }
    addRefs([{
      key,
      source: 'asset',
      versionBizId: v.bizId,
      fileName: v.fileName,
      relPath: v.relPath,
      reviewStatus: v.reviewStatus,
    }])
  }

  /** B-17：素材库列表（当前项目、只看图片） */
  const loadLibrary = useCallback(async (keyword: string): Promise<void> => {
    const r = rootRef.current
    if (!r) return
    setLibState('loading')
    setLibError(null)
    try {
      const res = await window.api.query('mediaLibrary.list', {
        projectPath: r,
        type: 'image',
        lifecycle: 'active',
        ...(keyword.trim() ? { keyword: keyword.trim() } : {}),
        limit: 200,
        offset: 0,
      })
      setLibRows(res.rows)
      setLibState('ready')
    } catch (e) {
      setLibRows([])
      setLibState('error')
      setLibError(errText(e))
    }
  }, [])

  function openLibrary(): void {
    setLibOpen(true)
    setLibQuery('')
    void loadLibrary('')
  }

  /**
   * B-17 本地导入为参考：选本地图片 → 登记进项目素材库（`mediaLibrary.import`，
   * **不建资产候选版本**）→ 以 mediaFileBizId 加进参考图列表。
   */
  async function importLocalRefs(): Promise<void> {
    const r = rootRef.current
    if (!r) { setError(i18n.t('assetGen.errors.openProjectFirst')); return }
    setBusy('refImport')
    setError(null)
    setNotice(null)
    try {
      const picked = await window.api.cmd('mediaLibrary.pickFiles', {
        title: i18n.t('assetGen.refImport.pickTitle'),
        multi: true,
      })
      if (picked.unsupported) {
        setError(i18n.t('assetGen.refImport.unsupported'))
        return
      }
      if (picked.canceled || picked.files.length === 0) {
        setNotice(i18n.t('assetGen.refImport.canceled'))
        return
      }
      const check = await window.api.cmd('mediaLibrary.importCheck', {
        projectPath: r,
        files: picked.files,
      })
      const imageFiles = check.items
        .filter((x) => x.mediaType === 'image' && x.exists)
        .map((x) => x.file)
      if (imageFiles.length === 0) {
        setError(i18n.t('assetGen.refImport.noImages'))
        return
      }
      const res = await window.api.cmd('mediaLibrary.import', {
        projectPath: r,
        files: imageFiles,
      })
      const rows: SelectedRef[] = []
      const addByFile = async (fileBizId: string, fallbackName: string): Promise<void> => {
        try {
          const d = await window.api.query('mediaLibrary.detail', {
            projectPath: r,
            fileBizId,
          })
          rows.push({
            key: `f:${fileBizId}`,
            source: 'local',
            mediaFileBizId: fileBizId,
            fileName: d.row.displayName || d.row.fileName || fallbackName,
            relPath: d.row.relPath,
          })
        } catch {
          // 详情读不到也先带上 ID；提交前仍会校验文件可读
          rows.push({
            key: `f:${fileBizId}`,
            source: 'local',
            mediaFileBizId: fileBizId,
            fileName: fallbackName,
            relPath: '',
          })
        }
      }
      for (const f of res.files) await addByFile(f.bizId, baseNameOf(f.file))
      for (const f of res.results) {
        if (f.status === 'skipped' && f.duplicateOf) {
          await addByFile(f.duplicateOf, baseNameOf(f.file))
        }
      }
      addRefs(rows)
      const parts = [i18n.t('assetGen.summary.imported', { n: res.imported })]
      if (res.skipped > 0) parts.push(i18n.t('assetGen.summary.skipped', { n: res.skipped }))
      if (res.rejected.length > 0) parts.push(i18n.t('assetGen.summary.rejected', { n: res.rejected.length }))
      parts.push(i18n.t('assetGen.refImport.note'))
      setNotice(parts.join(' · '))
    } catch (e) {
      setError(i18n.t('assetGen.refImport.failed', { error: errText(e) }))
    } finally {
      setBusy(null)
    }
  }

  // ---------- 提示词操作 ----------
  function onPromptEdit(text: string): void {
    setPrompt(text)
    setPromptSource('manual')
  }

  /**
   * 恢复初始提示词：按当前资产 + **当前视图**重建。
   * 手改挡住过视图切换时，恢复后就是当前视图的稿（等于「恢复初始提示词后重试」）。
   */
  function resetPrompt(): void {
    const draft = buildViewPromptDraft(buildBasePromptDraft())
    const source: PromptSource = anchorPrompt ? 'anchorPrompt' : 'assetProfile'
    setInitialPrompt(draft)
    setPrompt(draft)
    setPromptSource(source)
    setNotice(i18n.t('assetGen.notices.promptReset'))
  }

  /**
   * UI-07 §6.1：提示词框默认 180，随内容自动扩展，最大 320（超过后内部滚动），最小 120。
   * 仍允许用户手动拖拽 resize（CSS resize: vertical）；这里只负责内容变长时的自动增高。
   */
  function autoGrowPrompt(e: { currentTarget: HTMLTextAreaElement }): void {
    const el = e.currentTarget
    el.style.height = '180px'
    const next = Math.max(120, Math.min(320, el.scrollHeight + 2))
    if (next > 180) el.style.height = `${next}px`
  }

  /**
   * 切换提示词来源：
   *   资产资料 / 锚点提示词 → 重新生成草稿（并补当前视图模板）；
   *   manual / history → 只改来源标记（文本保持用户当前内容）。
   */
  function applyPromptSource(next: PromptSource): void {
    if (next === 'anchorPrompt') {
      if (!anchorPrompt) { setNotice(i18n.t('assetGen.notices.noAnchorPrompt')); return }
      const draft = buildViewPromptDraft(buildAnchorPromptDraft({
        promptContent: anchorPrompt.content,
        projectVisualStyle: detail?.projectVisualStyle ?? null,
      }, i18n.language))
      setInitialPrompt(draft)
      setPrompt(draft)
      setPromptSource('anchorPrompt')
      return
    }
    if (next === 'assetProfile') {
      const draft = buildViewPromptDraft(buildProfileDraft())
      setInitialPrompt(draft)
      setPrompt(draft)
      setPromptSource('assetProfile')
      return
    }
    setPromptSource(next)
  }

  /**
   * 切换目标视图：提示词重建由视图 effect 负责；默认比例只在
   * 「用户没手改过比例」且「当前模型登记了该比例」时跟视图走。
   */
  function selectViewKind(next: string): void {
    if (next === viewKind) return
    setViewKind(next)
    if (!assetKind) return
    const want = viewPromptSpec(assetKind, next).defaultAspectRatio
    if (!want || aspectTouched || want === aspectRatio) return
    const supported = !currentModel
      || currentModel.aspectRatios.length === 0
      || currentModel.aspectRatios.includes(want)
    if (supported) setAspectRatio(want)
  }

  async function copyPrompt(text: string, note: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text)
      setNotice(note)
    } catch {
      setError(i18n.t('assetGen.errors.copyFailed'))
    }
  }

  // ---------- 更换资产（B-05 / UI-07 §4.4） ----------
  async function openAssetPicker(): Promise<void> {
    const r = rootRef.current
    if (!r) { setError(i18n.t('assetGen.errors.openProjectFirst')); return }
    const type = current.assetType === 'shot' ? 'character' : current.assetType
    setError(null)
    setNotice(null)
    setPicker({ type, query: '', assets: [], state: 'loading', error: null })
    try {
      const list = await window.api.cmd('asset.list', { root: r })
      setPicker((prev) => prev
        ? {
          ...prev,
          assets: list.filter((a) => a.assetType !== 'shot'),
          state: 'ready',
        }
        : prev)
    } catch (e) {
      setPicker((prev) => prev
        ? { ...prev, state: 'error', error: errText(e) }
        : prev)
    }
  }

  /**
   * 真正切换生成对象（B-05）：重建资产详情、任务列表与上下文；
   * 不写资产、不改变全局默认模型。keepPrompt=true 时保留用户手改的提示词文本，
   * 但初始草稿 / 来源仍按新资产重建。
   */
  function applyAssetSwitch(target: AssetSummary, keepPrompt: boolean): void {
    if (target.assetType === 'shot') return
    if (target.assetType === current.assetType && target.assetBizId === current.assetBizId) {
      setPicker(null)
      setPendingSwitch(null)
      return
    }
    keepPromptOnSwitch.current = keepPrompt
    setCurrent({
      assetType: target.assetType,
      assetBizId: target.assetBizId,
      assetName: target.name,
      description: target.description ?? '',
    })
    // 上下文立刻清空，等新资产详情到达后再重建提示词
    setDetail(null)
    setDetailState('loading')
    setDetailError(null)
    setDraftDescription(target.description ?? '')
    setViewKind(defaultViewKind(target.assetType))
    setSelectedRefs([])
    setCheckedResults([])
    setDiscarded([])
    setJobs([])
    setActiveJobId(null)
    setJobDetail(null)
    setResultJobIds([])
    setBatchDetails([])
    setPicker(null)
    setPendingSwitch(null)
    setError(null)
    setNotice(
      keepPrompt
        ? i18n.t('assetGen.notices.assetSwitchedKeepPrompt', {
          type: i18n.t(TYPE_LABEL_KEY[target.assetType]), name: target.name,
        })
        : i18n.t('assetGen.notices.assetSwitchedRebuild', {
          type: i18n.t(TYPE_LABEL_KEY[target.assetType]), name: target.name,
        }),
    )
  }

  /** 选中目标：提示词已手改 → 先问是否保留；否则直接切换 */
  function pickAsset(target: AssetSummary): void {
    if (target.assetType === 'shot') return
    if (target.assetType === current.assetType && target.assetBizId === current.assetBizId) return
    setPicker(null)
    if (isPromptHandEdited(prompt, initialPrompt, promptSource)) {
      setPendingSwitch(target)
      return
    }
    applyAssetSwitch(target, false)
  }

  // ---------- 提交前校验 6 项（UI-07 §11） ----------
  interface Check {
    label: string
    ok: boolean
    reason: string | null
  }

  const checks: Check[] = useMemo(() => {
    const assetOk = detailState === 'ready' && !!detail && detail.assetBizId === current.assetBizId
    const promptOk = prompt.trim().length > 0
    const modelOk = !!currentModel && currentModel.status === 'available'
    // API 配置：只有「可用」的状态才代表地址 / 模型 / Key 都通过了注册（R-017 + §8.2）
    const apiOk = modelOk
    const aspectOk = !currentModel
      || currentModel.aspectRatios.length === 0
      || currentModel.aspectRatios.includes(aspectRatio)
    const countOk = !!currentModel && count >= 1 && count <= MAX_COUNT
    const paramOk = aspectOk && countOk
    const refsOk = selectedRefs.every((v) => !thumbFailed[v.relPath])
    return [
      {
        label: t('assetGen.checks.asset.label'),
        ok: assetOk,
        reason: assetOk ? null : t('assetGen.checks.asset.reason'),
      },
      {
        label: t('assetGen.checks.prompt.label'),
        ok: promptOk,
        reason: promptOk ? null : t('assetGen.checks.prompt.reason'),
      },
      {
        label: t('assetGen.checks.model.label'),
        ok: modelOk,
        reason: modelOk ? null : t('assetGen.checks.model.reason'),
      },
      {
        label: t('assetGen.checks.api.label'),
        ok: apiOk,
        reason: apiOk ? null : t('assetGen.checks.api.reason'),
      },
      {
        label: t('assetGen.checks.params.label'),
        ok: paramOk,
        reason: paramOk
          ? null
          : !aspectOk
            ? t('assetGen.validation.aspectUnsupported', { aspect: aspectRatio })
            : t('assetGen.validation.countRange', { max: MAX_COUNT }),
      },
      {
        label: t('assetGen.checks.refs.label'),
        ok: refsOk,
        reason: refsOk ? null : t('assetGen.checks.refs.reason'),
      },
    ]
  }, [t, detailState, detail, current.assetBizId, prompt, currentModel, aspectRatio, count, selectedRefs, thumbFailed])

  const firstFail = checks.find((c) => !c.ok) ?? null
  const canSubmit = !firstFail && !busy

  // ---------- 提交任务 ----------
  async function doGenerate(opts?: {
    promptOverride?: string
    aspectOverride?: string
    countOverride?: number
    source?: PromptSource
  }): Promise<void> {
    const r = rootRef.current
    if (!r) { setError(i18n.t('assetGen.errors.openProjectFirst')); return }
    if (!currentModel) { setError(i18n.t('assetGen.errors.noModelService')); return }

    const text = (opts?.promptOverride ?? prompt).trim()
    if (!text) { setError(i18n.t('assetGen.errors.promptEmpty')); return }
    const aspect = opts?.aspectOverride ?? aspectRatio
    if (currentModel.aspectRatios.length > 0 && !currentModel.aspectRatios.includes(aspect)) {
      setError(i18n.t('assetGen.errors.modelAspectUnsupported', { model: currentModel.modelId, aspect }))
      return
    }
    const n = opts?.countOverride ?? count
    if (!Number.isInteger(n) || n < 1 || n > MAX_COUNT) {
      setError(i18n.t('assetGen.validation.countRange', { max: MAX_COUNT }))
      return
    }
    const badRef = selectedRefs.find((v) => thumbFailed[v.relPath])
    if (badRef) {
      setError(i18n.t('assetGen.errors.refUnreadable', { path: badRef.relPath }))
      return
    }
    // B-16：高级参数先做本地范围校验，最终仍由主进程按能力登记复核
    const seed = seedText.trim() === '' ? undefined : Number(seedText)
    if (seed !== undefined && (!Number.isInteger(seed) || seed < 0)) {
      setError(i18n.t('assetGen.errors.seedInvalid', { value: seedText }))
      return
    }
    const styleStrength = styleStrengthText.trim() === '' ? undefined : Number(styleStrengthText)
    if (styleStrength !== undefined && (!Number.isFinite(styleStrength) || styleStrength < 0 || styleStrength > 1)) {
      setError(i18n.t('assetGen.errors.styleStrengthRange', { value: styleStrengthText }))
      return
    }
    const referenceWeight = referenceWeightText.trim() === '' ? undefined : Number(referenceWeightText)
    if (referenceWeight !== undefined && (!Number.isFinite(referenceWeight) || referenceWeight < 0 || referenceWeight > 1)) {
      setError(i18n.t('assetGen.errors.referenceWeightRange', { value: referenceWeightText }))
      return
    }

    setBusy('generate')
    setError(null)
    setNotice(i18n.t('assetGen.actions.submitting'))
    try {
      const job = await window.api.cmd('assetGen.generateImage', {
        root: r,
        assetType: current.assetType,
        assetBizId: current.assetBizId,
        prompt: text,
        providerId: currentModel.providerId,
        modelId: currentModel.modelId,
        ...(aspect ? { aspectRatio: aspect } : {}),
        // B-14：标准模式只用必要参数（模型默认），高级模式才提交高级区里的值
        ...(mode === 'advanced' && size && currentModel.sizes.includes(size) ? { size } : {}),
        ...(mode === 'advanced' && resolution && currentModel.resolutions.includes(resolution)
          ? { resolution }
          : {}),
        n,
        // B-16：只有模型登记过的参数才提交（界面也只在这些情况显示输入框）
        ...(mode === 'advanced' && negativePrompt.trim() && currentModel.supportsNegativePrompt
          ? { negativePrompt: negativePrompt.trim() }
          : {}),
        ...(mode === 'advanced' && quality && currentModel.qualityLevels.includes(quality)
          ? { quality }
          : {}),
        ...(mode === 'advanced' && seed !== undefined && currentModel.supportsSeed ? { seed } : {}),
        ...(mode === 'advanced' && styleStrength !== undefined && currentModel.supportsStyleStrength
          ? { styleStrength }
          : {}),
        ...(mode === 'advanced' && referenceWeight !== undefined && currentModel.supportsReferenceWeight
          ? { referenceWeight }
          : {}),
        ...(mode === 'advanced' && outputFormat && currentModel.outputFormats.includes(outputFormat)
          ? { outputFormat }
          : {}),
        // B-17 / B-19：来源与用途随任务快照记录；用途只在模型登记时提交
        ...(selectedRefs.length > 0
          ? {
            referenceImages: selectedRefs.map((v) => ({
              ...(v.versionBizId
                ? { versionBizId: v.versionBizId }
                : { mediaFileBizId: v.mediaFileBizId ?? '' }),
              ...(v.purpose && supportsRefPurposes ? { purpose: v.purpose } : {}),
            })),
          }
          : {}),
        promptSource: opts?.source ?? promptSource,
        // R-032：任务快照记下目标用途/视图，保存结果时用同一值建版本
        ...(viewKind ? { viewKind } : {}),
      })
      // 问题 6：一张一个任务 —— N 张会返回 N 条任务号，结果区按这批汇总
      const createdIds = job.jobBizIds && job.jobBizIds.length > 0 ? job.jobBizIds : [job.jobBizId]
      setActiveJobId(job.jobBizId)
      setResultJobIds(createdIds)
      setNotice(
        createdIds.length > 1
          ? i18n.t('assetGen.notices.jobsCreated', {
            n: createdIds.length,
            batch: job.batchGroupId ?? '—',
            status: i18n.t(`assetGen.jobStatus.${job.status}`, { defaultValue: job.status }),
          })
          : i18n.t('assetGen.notices.jobCreated', {
            id: job.jobBizId,
            status: i18n.t(`assetGen.jobStatus.${job.status}`, { defaultValue: job.status }),
          }),
      )
      window.dispatchEvent(new Event('wb:jobs-changed'))
      const d = await window.api.query('job.get', { root: r, jobBizId: job.jobBizId })
      setJobDetail(d)
      if (d.status === 'failed') {
        setError(i18n.t('assetGen.notices.generateFailed', {
        reason: d.errorMessage ?? d.errorType ?? i18n.t('assetGen.common.unknownReason'),
      }))
      } else if (d.status === 'unknown') {
        setError(i18n.t('assetGen.notices.statusUnknown'))
      }
      await loadJobs()
    } catch (e) {
      // 失败保留设置：只报错，不清提示词 / 参数
      setError(errText(e))
      setNotice(null)
    } finally {
      setBusy(null)
    }
  }

  // ---------- 结果操作 ----------
  async function saveResult(r: JobResultRow): Promise<void> {
    const rootNow = rootRef.current
    if (!rootNow) return
    setBusy(`save:${r.bizId}`)
    setError(null)
    setNotice(null)
    try {
      const saved = await window.api.cmd('media.saveResult', {
        root: rootNow,
        resultBizId: r.bizId,
        assetType: current.assetType,
        assetBizId: current.assetBizId,
        ...(viewKind ? { viewKind } : {}),
      })
      setNotice(
        saved.reused
          ? i18n.t('assetGen.notices.resultAlreadySaved', { version: saved.versionBizId })
          : i18n.t('assetGen.notices.resultSaved', { version: saved.versionBizId }),
      )
      setSavedResultIds((prev) => ({ ...prev, [r.bizId]: saved.versionBizId }))
      await loadDetail()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function deleteResult(r: JobResultRow): Promise<void> {
    const rootNow = rootRef.current
    if (!rootNow) return
    const saved = r.localPath ? savedByRelPath.get(r.localPath) : undefined
    setBusy(`del:${r.bizId}`)
    setError(null)
    setNotice(null)
    try {
      if (saved) {
        // 已保存 → 逻辑删除那个候选版本（R-035：文件与记录保留）
        await window.api.cmd('asset.reject', { root: rootNow, versionBizId: saved.bizId })
        setNotice(i18n.t('assetGen.notices.candidateDeleted', { id: saved.bizId }))
        await loadDetail()
      } else {
        setDiscarded((prev) => [...prev, r.bizId])
        setNotice(i18n.t('assetGen.notices.resultRemoved'))
      }
      setCheckedResults((prev) => prev.filter((id) => id !== r.bizId))
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  function toggleResultCheck(id: string): void {
    setCheckedResults((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  /**
   * 保存选中（UI-07 §14.3）：只处理已下载的结果；逐条走 media.saveResult（幂等）。
   * 未下载 / 保存失败的结果进失败清单，不静默吞掉。
   */
  async function saveSelected(ids: string[]): Promise<void> {
    const rootNow = rootRef.current
    if (!rootNow) { setError(i18n.t('assetGen.errors.openProjectFirst')); return }
    setBusy('saveBatch')
    setError(null)
    setNotice(null)
    let savedCount = 0
    let reusedCount = 0
    const failed: string[] = []
    try {
      for (const id of ids) {
        const r = results.find((x) => x.bizId === id)
        if (!r) continue
        if (r.fileStatus !== 'downloaded') {
          failed.push(i18n.t('assetGen.batch.itemNotDownloaded', { id }))
          continue
        }
        try {
          const res = await window.api.cmd('media.saveResult', {
            root: rootNow,
            resultBizId: r.bizId,
            assetType: current.assetType,
            assetBizId: current.assetBizId,
            ...(viewKind ? { viewKind } : {}),
          })
          if (res.reused) reusedCount++
          else savedCount++
          setSavedResultIds((prev) => ({ ...prev, [r.bizId]: res.versionBizId }))
        } catch (e) {
          failed.push(i18n.t('assetGen.batch.itemFailed', { id, error: errText(e) }))
        }
      }
      const parts = [i18n.t('assetGen.batch.savedCount', { n: savedCount })]
      if (reusedCount > 0) parts.push(i18n.t('assetGen.batch.reusedCount', { n: reusedCount }))
      if (failed.length > 0) parts.push(i18n.t('assetGen.batch.failedCount', { n: failed.length }))
      parts.push(i18n.t('assetGen.batchSave.note'))
      setNotice(parts.join(' · '))
      if (failed.length > 0) setError(failed.join(i18n.t('assetGen.separators.semicolon')))
      setCheckedResults([])
      setDialog(null)
      await loadDetail()
    } finally {
      setBusy(null)
    }
  }

  /**
   * 删除选中（UI-07 §14.3）：
   *   已保存为候选的 → 逻辑删除候选（文件与任务记录保留）；
   *   未保存的 → 只从本次结果区移除，不碰文件与任务记录。
   */
  async function deleteSelected(ids: string[]): Promise<void> {
    const rootNow = rootRef.current
    if (!rootNow) return
    setBusy('deleteBatch')
    setError(null)
    setNotice(null)
    let deletedCount = 0
    let removedCount = 0
    const failed: string[] = []
    const toDiscard: string[] = []
    try {
      for (const id of ids) {
        const r = results.find((x) => x.bizId === id)
        if (!r) continue
        const saved = r.localPath ? savedByRelPath.get(r.localPath) : undefined
        if (!saved) {
          toDiscard.push(r.bizId)
          removedCount++
          continue
        }
        try {
          await window.api.cmd('asset.reject', { root: rootNow, versionBizId: saved.bizId })
          deletedCount++
        } catch (e) {
          failed.push(i18n.t('assetGen.batch.itemFailed', { id, error: errText(e) }))
        }
      }
      if (toDiscard.length > 0) setDiscarded((prev) => [...prev, ...toDiscard])
      const parts = [i18n.t('assetGen.batchDelete.processed', { n: ids.length })]
      if (deletedCount > 0) parts.push(i18n.t('assetGen.batchDelete.deletedCandidates', { n: deletedCount }))
      if (removedCount > 0) parts.push(i18n.t('assetGen.batchDelete.removedUnsaved', { n: removedCount }))
      if (failed.length > 0) parts.push(i18n.t('assetGen.batch.failedCount', { n: failed.length }))
      parts.push(i18n.t('assetGen.batchDelete.note'))
      setNotice(parts.join(' · '))
      if (failed.length > 0) setError(failed.join(i18n.t('assetGen.separators.semicolon')))
      setCheckedResults([])
      setDialog(null)
      await loadDetail()
    } finally {
      setBusy(null)
    }
  }

  async function regenerate(job: JobRow): Promise<void> {
    const req = job.request ?? {}
    const oldPrompt = typeof req.prompt === 'string' ? req.prompt : ''
    const oldAspect = typeof req.aspectRatio === 'string' ? req.aspectRatio : ''
    // 一条任务的 n 恒为 1；用户当时选的总张数在 requestedCount（旧任务回退 n）
    const oldN = Number(req.requestedCount ?? req.n ?? 1)

    setPrompt(oldPrompt)
    setPromptSource('history')
    const notes: string[] = [i18n.t('assetGen.regenerate.copiedPrompt')]

    let aspect = oldAspect
    if (currentModel) {
      const usable = oldAspect && currentModel.aspectRatios.includes(oldAspect)
      if (oldAspect && !usable) notes.push(i18n.t('assetGen.regenerate.aspectFallback', { old: oldAspect, next: aspectRatio }))
      if (!usable) aspect = aspectRatio
    }
    let n = Number.isFinite(oldN) && oldN >= 1 ? Math.floor(oldN) : 1
    if (n > MAX_COUNT) {
      notes.push(i18n.t('assetGen.regenerate.countFallback', { n }))
      n = 1
    }
    setAspectTouched(true)
    setAspectRatio(aspect || '1:1')
    setCount(n)
    setNotice(notes.join(i18n.t('assetGen.separators.semicolon')))

    await doGenerate({
      promptOverride: oldPrompt,
      aspectOverride: aspect || '1:1',
      countOverride: n,
      source: 'history',
    })
  }

  // ---------- 导入外部图片（沿用 asset.importImages：进入候选，R-026 之外的导入路径） ----------
  /** 导入结果摘要：按钮选择与拖拽导入共用 */
  function reportImport(res: AssetImportResult): void {
    const parts = [i18n.t('assetGen.summary.imported', { n: res.imported })]
    if (res.skipped > 0) parts.push(i18n.t('assetGen.summary.skipped', { n: res.skipped }))
    if (res.rejected.length > 0) parts.push(i18n.t('assetGen.summary.rejected', { n: res.rejected.length }))
    parts.push(i18n.t('assetGen.externalImport.note'))
    setNotice(parts.join(' · '))
    if (res.rejected.length > 0) {
      setError(res.rejected.slice(0, 3)
        .map((x) => i18n.t('assetGen.externalImport.rejectedItem', { file: x.file, reason: x.reason }))
        .join(i18n.t('assetGen.separators.semicolon')))
    }
  }

  /** 拖拽导入：路径由 preload（webUtils.getPathForFile）取好，多文件一次导入 */
  async function importPaths(paths: string[]): Promise<void> {
    const rootNow = rootRef.current
    if (!rootNow) { setError(i18n.t('assetGen.errors.openProjectFirst')); return }
    if (paths.length === 0) {
      setError(i18n.t('assetGen.errors.dropPathUnavailable'))
      return
    }
    setBusy('import')
    setError(null)
    setNotice(null)
    try {
      const res = await window.api.cmd('asset.importImages', {
        root: rootNow,
        assetType: current.assetType,
        assetBizId: current.assetBizId,
        files: paths,
        ...(viewKind ? { viewKind } : {}),
        ...(importTool.trim() ? { sourceTool: importTool.trim() } : {}),
      })
      if (res.canceled) { setNotice(i18n.t('assetGen.notices.importCanceled')); return }
      reportImport(res)
      await loadDetail()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  /** 按钮入口：先弹「外部工具名称（可选）」，确认后主进程弹文件选择框 */
  async function importExternal(): Promise<void> {
    const rootNow = rootRef.current
    if (!rootNow) { setError(i18n.t('assetGen.errors.openProjectFirst')); return }
    setBusy('import')
    setError(null)
    setNotice(null)
    try {
      const res = await window.api.cmd('asset.importImages', {
        root: rootNow,
        assetType: current.assetType,
        assetBizId: current.assetBizId,
        ...(viewKind ? { viewKind } : {}),
        ...(importTool.trim() ? { sourceTool: importTool.trim() } : {}),
      })
      if (res.canceled) { setNotice(i18n.t('assetGen.notices.importCanceled')); return }
      setImportOpen(false)
      reportImport(res)
      await loadDetail()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  /**
   * 拖放：多文件取路径；取不到（浏览器测试台 / 非本地文件）回退提示点按钮。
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
      setError(i18n.t('assetGen.errors.dropPathUnavailable'))
      return
    }
    if (paths.length < all.length) {
      setNotice(i18n.t('assetGen.notices.dropPathsSkipped', { n: all.length - paths.length }))
    }
    void importPaths(paths)
  }

  // ---------- 渲染 ----------
  const assetName = detail?.name ?? current.assetName
  const noModel = modelState === 'ready' && availableModels.length === 0
  /** B-16：当前模型登记了任何高级参数才显示高级区；否则说明「未登记，不显示」 */
  const hasAdvancedParams = !!currentModel && (
    currentModel.sizes.length > 0
    || currentModel.resolutions.length > 0
    || currentModel.supportsNegativePrompt
    || currentModel.qualityLevels.length > 0
    || currentModel.supportsSeed
    || currentModel.supportsStyleStrength
    || currentModel.supportsReferenceWeight
    || currentModel.outputFormats.length > 0
  )
  const jobRunning = activeJob ? isRunning(activeJob.status) : false
  const selectedResultHasSaved = (r: JobResultRow): AssetVersionRow | undefined =>
    (r.localPath ? savedByRelPath.get(r.localPath) : undefined)
    ?? (savedResultIds[r.bizId]
      ? imageVersions.find((v) => v.bizId === savedResultIds[r.bizId])
      : undefined)

  const historyJobs = useMemo(
    () => jobs.filter((j) => historyStatus === 'all' || j.status === historyStatus),
    [jobs, historyStatus],
  )

  return (
    <div className="asset-page ag-page">
      <header className="page-title-bar ag-titlebar">
        <div className="page-title-left">
          <h1 className="page-title" title={t('assetGen.title')}>{t('assetGen.title')}</h1>
          <span className="page-subtitle" title={assetName}>{t('assetGen.header.currentAsset', { name: assetName })}</span>
          <button className="asset-btn-104" onClick={onBack} title={t('assetGen.header.backTitle')}>
            {t('assetGen.header.back')}
          </button>
        </div>
        <div className="page-title-actions">
          <button
            className="ag-btn-112"
            onClick={() => {
              setImportTool('')
              setImportOpen(true)
              setError(null)
              setNotice(null)
            }}
            disabled={!!busy || !root}
            title={t('assetGen.header.importTitle')}
          >
            {t('assetGen.header.import')}
          </button>
          <button
            className="ag-btn-88"
            onClick={() => setHistoryOpen(true)}
            disabled={!root}
            title={t('assetGen.header.historyTitle')}
          >
            {t('assetGen.header.history')}
          </button>
        </div>
      </header>

      {error && <p className="asset-error" role="alert">{error}</p>}
      {notice && <p className="asset-notice">{notice}</p>}

      <div
        className={`ag-wb${leftOpen ? '' : ' left-collapsed'}${rightOpen ? '' : ' right-collapsed'}`}
        style={{
          gridTemplateColumns: leftOpen
            ? (rightOpen ? '280px 1px minmax(0, 1fr) 1px 320px' : '280px 1px minmax(0, 1fr) 1px 32px')
            : (rightOpen ? '32px 1px minmax(0, 1fr) 1px 320px' : '32px 1px minmax(0, 1fr) 1px 32px'),
        }}
      >
        {/* ---------------- 左：生成对象 ---------------- */}
        {leftOpen ? (
          <section className="ag-panel ag-left" aria-label={t('assetGen.left.aria')}>
            <header className="ag-panel-head">
              <h2>{t('assetGen.left.title')}</h2>
              <div className="ag-panel-head-actions">
                <button
                  className="ghost asset-mini"
                  onClick={() => void openAssetPicker()}
                  title={t('assetGen.left.switchTitle')}
                >
                  {t('assetGen.left.switch')}
                </button>
                <Tooltip content={t('assetGen.left.collapse')}>
                  <button
                    className="icon-plain"
                    aria-label={t('assetGen.left.collapse')}
                    onClick={() => setLeftOpen(false)}
                  >
                    <Icon name="chevron-left" size={16} />
                  </button>
                </Tooltip>
              </div>
            </header>

            {detailState === 'loading' && <p className="asset-empty">{t('assetGen.left.loading')}</p>}
            {detailState === 'error' && (
              <div className="asset-empty asset-empty-block">
                <strong>{t('assetGen.left.loadErrorTitle')}</strong>
                {detailError && <span className="muted">{detailError}</span>}
                <button className="ghost" onClick={() => void loadDetail()}>{t('assetGen.actions.retry')}</button>
              </div>
            )}

            {detailState === 'ready' && (
              <>
                <div className="ag-object-thumb">
                  {defaultImage && thumbs[defaultImage.relPath]
                    ? <img src={thumbs[defaultImage.relPath]} alt={defaultImage.fileName} />
                    : defaultImage
                      ? <span className="asset-thumb-ph">{t('assetGen.left.defaultPreviewFailed')}</span>
                      : <span className="asset-thumb-ph">{t('assetGen.left.defaultNotSet')}</span>}
                </div>

                <dl className="asset-kv ag-kv">
                  <dt>{t('assetGen.left.assetName')}</dt><dd>{assetName}</dd>
                  <dt>{t('assetGen.left.assetType')}</dt><dd>{t(TYPE_LABEL_KEY[current.assetType])}</dd>
        <dt>{t('assetGen.left.assetId')}</dt><dd>{zhId(current.assetBizId)}</dd>
                  <dt>{t('assetGen.left.currentDefaultImage')}</dt>
        <dd>{defaultImage ? <span>{zhId(defaultImage.bizId)}</span> : t('assetGen.left.notSet')}</dd>
                  <dt>{t('assetGen.left.candidateLabel')}</dt><dd>{t('assetGen.common.imageCount', { n: candidateCount })}</dd>
                  <dt>{t('assetGen.left.adoptedLabel')}</dt><dd>{t('assetGen.common.imageCount', { n: adoptedCount })}</dd>
                </dl>

                <label className="ag-desc-label">
                  <span>{t('assetGen.left.descriptionLabel')}</span>
                  <textarea
                    className="ag-desc"
                    rows={5}
                    value={draftDescription}
                    onChange={(e) => setDraftDescription(e.target.value)}
                    placeholder={t('assetGen.left.descriptionPlaceholder')}
                  />
                </label>
              </>
            )}
          </section>
        ) : (
          <button
            className="asset-collapsed-strip"
            title={t('assetGen.left.expand')}
            aria-label={t('assetGen.left.expand')}
            onClick={() => setLeftOpen(true)}
          >
            {t('assetGen.left.expandStrip')}
          </button>
        )}

        <div className="ag-divider" />

        {/* ---------------- 中：生成设置 / 任务状态 / 结果 ---------------- */}
        <section
          className={`ag-panel ag-middle${dropActive ? ' drop-over' : ''}`}
          aria-label={t('assetGen.middle.aria')}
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
          {dropActive && (
            <div className="ag-drop-hint" role="status">
              {t('assetGen.middle.dropHint')}
            </div>
          )}
          <header className="ag-middle-head">
            <div className="ag-mode">
              <button
                className={`asset-filter${mode === 'standard' ? ' on' : ''}`}
                aria-pressed={mode === 'standard'}
                onClick={() => setMode('standard')}
                title={t('assetGen.middle.standardTitle')}
              >
                {t('assetGen.middle.standard')}
              </button>
              <button
                className={`asset-filter${mode === 'advanced' ? ' on' : ''}`}
                aria-pressed={mode === 'advanced'}
                onClick={() => setMode('advanced')}
                title={t('assetGen.middle.advancedTitle')}
              >
                {t('assetGen.middle.advanced')}
              </button>
              <span className="muted ag-mode-hint">
                {mode === 'standard' ? t('assetGen.middle.modeHintStandard') : t('assetGen.middle.modeHintAdvanced')}
              </span>
            </div>
            <div className="ag-summary">
              <span>{t('assetGen.middle.summaryModel', { model: currentModel ? currentModel.modelId : t('assetGen.common.notConfigured') })}</span>
              <span>{t('assetGen.middle.summaryAspect', { aspect: aspectRatio || '—' })}</span>
              <span>{t('assetGen.middle.summaryCount', { n: count })}</span>
              <span>{t('assetGen.middle.summaryTasks', { n: count })}</span>
            </div>
          </header>

          {noModel && (
            <div className="ag-empty-block">
              <strong>{t('assetGen.middle.noModelTitle')}</strong>
            <span className="muted">{t('assetGen.middle.noModelHint')}</span>
              <button
                className="primary"
                onClick={() => onOpenModelSettings?.()}
                disabled={!onOpenModelSettings}
            title={onOpenModelSettings ? t('assetGen.actions.openModelSettingsTitle') : t('assetGen.actions.entryUnavailable')}
              >
            {t('assetGen.actions.openModelSettings')}
              </button>
            </div>
          )}

          {/* 任务状态区 */}
          <section className="ag-block" aria-label={t('assetGen.job.aria')}>
            <h3>{t('assetGen.job.title')}</h3>
            {!activeJob && (
              <p className="asset-empty">{t('assetGen.job.empty')}</p>
            )}
            {activeJob && (
              <div className="ag-job-card">
                <div className="ag-job-row">
          <span>{zhId(activeJob.bizId)}</span>
                  <span className={`chip ${activeJob.status === 'succeeded' ? 'c-ok' : activeJob.status === 'failed' ? 'c-missing' : 'c-pending'}`}>
                    {t(`assetGen.jobStatus.${activeJob.status}`, { defaultValue: activeJob.status })}
                  </span>
                  <span className="muted">{t(`assetGen.jobPhase.${activeJob.phase}`, { defaultValue: activeJob.phase })}</span>
                  {jobRunning && <span className="muted">{t('assetGen.job.autoRefreshing')}</span>}
                </div>
                <div className="ag-job-row muted">
                  <span>{t('assetGen.job.model', { model: activeJob.modelId })}</span>
                  <span>{t('assetGen.job.submittedAt', { time: fmtTime(activeJob.submittedAt ?? activeJob.createdAt) })}</span>
                  <span>{t('assetGen.job.requestedCount', { n: String((activeJob.request ?? {}).n ?? 1) })}</span>
                </div>
                {activeJob.status === 'failed' && (
                  <p className="ag-warn">
                    {t('assetGen.job.failed', {
                      reason: activeJob.errorMessage ?? activeJob.errorType ?? t('assetGen.common.unknownReason'),
                    })}
                  </p>
                )}
                {activeJob.status === 'succeeded' && activeJob.errorCode === 'partial_failure' && (
                  <p className="ag-warn">
                    {t('assetGen.job.partialFailure', {
                      reason: activeJob.errorMessage ?? t('assetGen.job.partialFailureDefault'),
                    })}
                  </p>
                )}
                {activeJob.status === 'unknown' && (
                  <p className="ag-warn">
                    {t('assetGen.job.unknownPrefix')}<b>{t('assetGen.job.unknownEmphasis')}</b>{t('assetGen.job.unknownSuffix')}
                  </p>
                )}
                {/* B-20 / UI-07 §12.2：任务卡必须有「查看详情」入口（跳任务中心并定位） */}
                <div className="row-actions">
                  <button
                    className="ghost asset-mini"
                    disabled={!onOpenTask}
                    title={onOpenTask
                      ? t('assetGen.job.viewDetailsTitle')
                      : t('assetGen.job.viewDetailsUnavailableTitle')}
                    onClick={() => onOpenTask?.(activeJob.bizId)}
                  >
                    {t('assetGen.actions.viewDetails')}
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* 生成结果区（主要操作区） */}
          <section className="ag-block ag-results" aria-label={t('assetGen.results.aria')}>
            <div className="ag-block-head">
              <h3>{t('assetGen.results.title')}</h3>
              <div className="row-actions">
                {results.length > 0 && (
                  <>
                    <button
                      className="ghost asset-mini"
                      disabled={!!busy || unsavedDownloadable.length === 0}
                      title={t('assetGen.results.saveAllTitle')}
                      onClick={() => void saveSelected(unsavedDownloadable.map((r) => r.bizId))}
                    >
                      {t('assetGen.results.saveAll', { n: unsavedDownloadable.length })}
                    </button>
                    <button
                      className="ghost asset-mini"
                      disabled={!!busy || checkedInResults.length === 0 || checkedSavableCount === 0}
                      title={checkedSavableCount === 0
                        ? t('assetGen.results.saveSelectedDisabledTitle')
                        : t('assetGen.results.saveSelectedTitle')}
                      onClick={() => setDialog({ kind: 'batchSave', ids: checkedInResults })}
                    >
                      {t('assetGen.results.saveSelected', { n: checkedInResults.length })}
                    </button>
                    <button
                      className="ghost asset-mini danger"
                      disabled={!!busy || checkedInResults.length === 0}
                      title={t('assetGen.results.deleteSelectedTitle')}
                      onClick={() => setDialog({ kind: 'batchDelete', ids: checkedInResults })}
                    >
                      {t('assetGen.results.deleteSelected', { n: checkedInResults.length })}
                    </button>
                  </>
                )}
                {activeJob && (
                  <>
                    <button className="ghost asset-mini" onClick={() => void loadJobs()}>{t('assetGen.results.refreshJobs')}</button>
                    <button
                      className="ghost asset-mini"
                      disabled={!!busy}
                      onClick={() => void regenerate(activeJob)}
                      title={t('assetGen.results.regenerateTitle')}
                    >
                      {t('assetGen.actions.regenerate')}
                    </button>
                  </>
                )}
              </div>
            </div>

            {!activeJob && (
              <p className="asset-empty">{t('assetGen.results.emptyNoJob')}</p>
            )}
            {activeJob && results.length === 0 && (
              <p className="asset-empty">
                {activeJob.status === 'succeeded' || activeJob.status === 'failed'
                  ? t('assetGen.results.emptyNoImages')
                  : t('assetGen.results.waiting')}
              </p>
            )}

            {results.length > 0 && (
              <div className="ag-grid">
                {results.map((r) => {
                  const saved = selectedResultHasSaved(r)
                  const relPath = r.localPath ?? ''
                  return (
                    <article className="ag-card" key={r.bizId}>
                      <label className="ag-card-check" title={t('assetGen.results.checkTitle')}>
                        <input
                          type="checkbox"
                          checked={checkedInResults.includes(r.bizId)}
                          onChange={() => toggleResultCheck(r.bizId)}
                        />
                      </label>
                      <button
                        className="ag-card-thumb"
                        onClick={() => setDialog({
                          kind: 'preview',
                          relPath,
                          title: `${activeJob?.bizId ?? ''} / ${r.bizId}`,
                          ...(saved ? { versionBizId: saved.bizId } : {}),
                        })}
                        title={t('assetGen.results.viewLarge')}
                      >
                        {relPath && thumbs[relPath]
                          ? <img src={thumbs[relPath]} alt={r.bizId} />
                          : thumbFailed[relPath]
                            ? <span className="asset-thumb-fail">{t('assetGen.common.imageUnreadable')}</span>
                            : <span className="asset-thumb-ph">{t('assetGen.common.loading')}</span>}
                      </button>
                      <div className="ag-card-body">
                        <div className="ag-card-row">
                          <span className="mono">{activeJob?.bizId ?? '—'}</span>
                          <span className={saved ? statusChipClass(saved.reviewStatus) : 'chip c-pending'}>
                            {saved ? t(REVIEW_KEY[saved.reviewStatus]) : t('assetGen.results.generatedResult')}
                          </span>
                        </div>
                        <div className="ag-card-row muted">
                          <span>{activeJob?.modelId ?? '—'}</span>
                          <span>{fmtTime(activeJob?.finishedAt ?? r.createdAt)}</span>
                        </div>
                        <div className="ag-card-row muted">
                          <span>{t('assetGen.results.file', { status: t(`assetGen.fileStatus.${r.fileStatus}`) })}</span>
                          <span>{saved ? saved.bizId : t('assetGen.results.unsaved')}</span>
                        </div>
        {saved && <p className="ag-card-saved">{t('assetGen.results.savedAsCandidate', { id: zhId(saved.bizId) })}</p>}
                      </div>
                      <div className="ag-card-actions">
                        <button
                          className="ghost asset-mini"
                          onClick={() => setDialog({
                            kind: 'preview',
                            relPath,
                            title: `${activeJob?.bizId ?? ''} / ${r.bizId}`,
                            ...(saved ? { versionBizId: saved.bizId } : {}),
                          })}
                        >
                          {t('assetGen.results.viewLarge')}
                        </button>
                        <button
                          className="primary asset-mini"
                          disabled={!!busy || r.fileStatus !== 'downloaded' || !!saved}
                          title={saved ? t('assetGen.results.saveDisabledTitle') : t('assetGen.results.saveTitle')}
                          onClick={() => void saveResult(r)}
                        >
                          {busy === `save:${r.bizId}` ? t('assetGen.actions.saving') : saved ? t('assetGen.actions.saved') : t('assetGen.actions.saveToAsset')}
                        </button>
                        <button
                          className="ghost asset-mini"
                          disabled={!!busy}
                          onClick={() => void deleteResult(r)}
                        >
                          {saved ? t('assetGen.actions.deleteCandidate') : t('assetGen.actions.removeResult')}
                        </button>
                        <button
                          className="ghost asset-mini"
                          disabled={!activeJob}
                          onClick={() => {
                            if (!activeJob) return
                            setDialog({ kind: 'params', job: activeJob, result: r })
                          }}
                        >
                          {t('assetGen.actions.viewParams')}
                        </button>
                        <button
                          className="ghost asset-mini"
                          disabled={!!busy || !activeJob}
                          onClick={() => { if (activeJob) void regenerate(activeJob) }}
                        >
                          {t('assetGen.actions.regenerate')}
                        </button>
                      </div>
                    </article>
                  )
                })}
              </div>
            )}

          </section>
        </section>

        <div className="ag-divider" />

        {/* ---------------- 右：参数面板 ---------------- */}
        {rightOpen ? (
          <section className="ag-panel ag-right" aria-label={t('assetGen.right.aria')}>
            <header className="ag-panel-head">
              <h2>{t('assetGen.right.title')}</h2>
              <Tooltip content={t('assetGen.right.collapse')}>
                <button
                  className="icon-plain"
                  aria-label={t('assetGen.right.collapse')}
                  onClick={() => setRightOpen(false)}
                >
                  <Icon name="chevron-right" size={16} />
                </button>
              </Tooltip>
            </header>

            <div className="ag-scroll">
              {/* 模型选择（B-21：五态 + 未配置占位，不只显示可用项） */}
              <section className="ag-section">
                <h3>{t('assetGen.right.model')}</h3>
                {modelState === 'loading' && <p className="asset-empty">{t('assetGen.right.modelLoading')}</p>}
                {modelState === 'error' && <p className="asset-empty">{t('assetGen.right.modelLoadError')}</p>}
                {modelState === 'ready' && availableModels.length === 0 && (
                  <div className="ag-empty-inline">
                    <p className="ag-warn">{t('assetGen.right.noModelAvailable')}</p>
                    {models.length > 0 && (
                      <ul className="ag-model-reasons">
                        {models.map((m) => (
                          <li key={`${m.providerId}::${m.modelId || m.status}`} className="ag-warn">
                            {m.providerName}
                            {m.modelId ? ` / ${m.modelId}` : ''}（{t(MODEL_STATUS_KEY[m.status])}）：
                            {m.reason ?? t('assetGen.right.currentlyUnavailable')}
                          </li>
                        ))}
                      </ul>
                    )}
                    <button
                      className="ghost"
                      onClick={() => onOpenModelSettings?.()}
                      disabled={!onOpenModelSettings}
                    >
                      {t('assetGen.actions.openModelSettings')}
                    </button>
                  </div>
                )}
                {availableModels.length > 0 && (
                  <>
                    <label className="ag-field">
                      <span>{t('assetGen.right.providerModel')}</span>
                      <select
                        value={currentModel ? `${currentModel.providerId}::${currentModel.modelId}` : ''}
                        onChange={(e) => {
                          const [p, m] = e.target.value.split('::')
                          const next = models.find((x) => x.providerId === p && x.modelId === m)
                          if (next) applyModelChoice(next)
                        }}
                      >
                        {models.map((m) => (
                          <option
                            key={`${m.providerId}::${m.modelId || m.status}`}
                            value={`${m.providerId}::${m.modelId}`}
                            disabled={m.status !== 'available'}
                          >
                            {m.providerName} / {m.modelId || t('assetGen.right.unconfiguredModel')}（{t(MODEL_STATUS_KEY[m.status])}）
                            {defaultModel?.providerId === m.providerId && defaultModel.modelId === m.modelId
                              ? t('assetGen.right.defaultSuffix')
                              : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                    {currentModel && (
                      <div className="ag-model-summary">
                        <span className={currentModel.status === 'available' ? 'chip c-ok' : 'chip c-missing'}>
                          {t(MODEL_STATUS_KEY[currentModel.status])}
                        </span>
                        <span className="muted">
                          {currentModel.providerName} · {currentModel.modelId}
                        </span>
                        <p className="ag-note">
                          {t('assetGen.right.capabilityNote', {
                            ratios: currentModel.aspectRatios.join('/') || '—',
                            max: currentModel.maxReferenceImages,
                            refPurposes: currentModel.referencePurposes.length > 0
                              ? t('assetGen.right.refPurposes', {
                                purposes: currentModel.referencePurposes.map((p) => t(REF_PURPOSE_KEY[p])).join('/'),
                              })
                              : t('assetGen.right.noRefPurposes'),
                          })}
                        </p>
                      </div>
                    )}
                    {/* 清单里还有不可用模型：逐条给原因与设置入口 */}
                    {models
                      .filter((m) => m.status !== 'available')
                      .map((m) => (
                        <div key={`${m.providerId}::${m.modelId || m.status}`} className="ag-model-blocked">
                          <p className="ag-warn">
                            {m.providerName}
                            {m.modelId ? ` / ${m.modelId}` : ''}（{t(MODEL_STATUS_KEY[m.status])}）：
                            {m.reason ?? t('assetGen.right.currentlyUnavailable')}
                          </p>
                          <button
                            className="ghost asset-mini"
                            onClick={() => onOpenModelSettings?.()}
                            disabled={!onOpenModelSettings}
                          >
                            {t('assetGen.actions.openModelSettings')}
                          </button>
                        </div>
                      ))}
                  </>
                )}
              </section>

              {/* 提示词 */}
              <section className="ag-section">
                <div className="ag-section-head">
                  <h3>{t('assetGen.right.prompt')}</h3>
                  <span className="chip c-pending">{t(PROMPT_SOURCE_KEY[promptSource])}</span>
                </div>
                <label className="ag-field">
                  <span>{t('assetGen.right.promptSource')}</span>
                  <select
                    value={promptSource}
                    onChange={(e) => applyPromptSource(e.target.value as PromptSource)}
                    aria-label={t('assetGen.right.promptSource')}
                  >
                    <option value="assetProfile">{t('assetGen.promptSource.assetProfile')}</option>
                    <option value="anchorPrompt" disabled={!anchorPrompt}>
                      {anchorPrompt
                        ? t('assetGen.right.anchorPromptOption')
                        : t('assetGen.right.anchorPromptMissingOption')}
                    </option>
                    <option value="manual">{t('assetGen.promptSource.manual')}</option>
                    <option value="history">{t('assetGen.promptSource.history')}</option>
                  </select>
                </label>
                {anchorPrompt
        ? <p className="ag-note">{t('assetGen.right.anchorPromptInfo', { id: zhId(anchorPrompt.bizId), purpose: anchorPrompt.purpose ?? 'anchor' })}</p>
                  : <p className="ag-note">{t('assetGen.right.noAnchorPromptNote')}</p>}
                <textarea
                  className="ag-prompt"
                  value={prompt}
                  onChange={(e) => onPromptEdit(e.target.value)}
                  onInput={autoGrowPrompt}
                  placeholder={t('assetGen.right.promptPlaceholder')}
                  aria-label={t('assetGen.right.promptAria')}
                />
                <div className="ag-prompt-actions">
                  <button className="ghost asset-mini" onClick={resetPrompt}>{t('assetGen.actions.resetPrompt')}</button>
                  <button className="ghost asset-mini" onClick={() => onPromptEdit('')}>{t('assetGen.actions.clear')}</button>
                  <button
                    className="ghost asset-mini"
                    onClick={() => void copyPrompt(prompt, t('assetGen.notices.promptCopied'))}
                    disabled={!prompt.trim()}
                  >
                    {t('assetGen.actions.copy')}
                  </button>
                </div>
              </section>

              {/* 目标视图（R-032 / B-01）：结果保存进哪个用途，由这里决定 */}
              <section className="ag-section">
                <h3>{t('assetGen.right.targetView')}</h3>
                {viewOptions.length === 0
                  ? <p className="asset-empty">{t('assetGen.right.noViews')}</p>
                  : (
                    <>
                      <div className="ag-chips">
                        {viewOptions.map((v) => (
                          <button
                            key={v.kind}
                            className={`asset-filter${viewKind === v.kind ? ' on' : ''}`}
                            aria-pressed={viewKind === v.kind}
                            onClick={() => selectViewKind(v.kind)}
                          >
                            {t(`assetGen.viewKind.${v.kind}`)}
                          </button>
                        ))}
                      </div>
                      <p className="ag-note">
                        {t('assetGen.right.viewSaveNote', {
                          view: assetKind ? viewKindText(viewKind, assetKind) : viewKind,
                        })}
                      </p>
                    </>
                  )}
              </section>

              {/* 比例 */}
              <section className="ag-section">
                <h3>{t('assetGen.right.aspect')}</h3>
                {aspectChoices.length === 0 && <p className="asset-empty">{t('assetGen.right.noAspect')}</p>}
                <div className="ag-chips">
                  {aspectChoices.map((r) => (
                    <button
                      key={r}
                      className={`asset-filter${aspectRatio === r ? ' on' : ''}`}
                      aria-pressed={aspectRatio === r}
                      onClick={() => { setAspectTouched(true); setAspectRatio(r) }}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </section>

              {/* 数量 */}
              <section className="ag-section">
                <h3>{t('assetGen.right.count')}</h3>
                <div className="ag-chips">
                  {countChoices.map((c) => (
                    <button
                      key={c.value}
                      className={`asset-filter${count === c.value ? ' on' : ''}`}
                      aria-pressed={count === c.value}
                      disabled={!c.enabled}
                      onClick={() => setCount(c.value)}
                    >
                      {t('assetGen.right.countOption', { n: c.value })}
                    </button>
                  ))}
                </div>
                <p className="ag-note">
                  {t('assetGen.right.countNote', { n: count })}
                </p>
              </section>

              {/* 费用 */}
              <section className="ag-section">
                <h3>{t('assetGen.right.cost')}</h3>
                <p className="ag-note">
                  {t('assetGen.right.costNote')}
                  {currentModel?.costEstimate ? t('assetGen.right.costEstimateNote') : ''}
                </p>
              </section>

              {/* B-14 / B-16：只有高级模式才展示高级区；参数逐项按能力登记显示 */}
              {mode === 'advanced' && (
                <section className="ag-section">
                  <h3>{t('assetGen.right.advanced')}</h3>
                  {!currentModel && <p className="asset-empty">{t('assetGen.right.pickModelFirst')}</p>}
                  {currentModel && (
                    <div className="ag-advanced">
                      {currentModel.sizes.length > 0 && (
                        <label className="ag-field">
                          <span>{t('assetGen.right.size')}</span>
                          <select value={size} onChange={(e) => setSize(e.target.value)}>
                            <option value="">{t('assetGen.right.modelDefault')}</option>
                            {currentModel.sizes.map((s) => <option key={s} value={s}>{s}</option>)}
                          </select>
                        </label>
                      )}
                      {currentModel.resolutions.length > 0 && (
                        <label className="ag-field">
                          <span>{t('assetGen.right.resolution')}</span>
                          <select value={resolution} onChange={(e) => setResolution(e.target.value)}>
                            <option value="">{t('assetGen.right.modelDefault')}</option>
                            {currentModel.resolutions.map((s) => <option key={s} value={s}>{s}</option>)}
                          </select>
                        </label>
                      )}
                      {currentModel.supportsNegativePrompt && (
                        <label className="ag-field">
                          <span>{t('assetGen.right.negativePrompt')}</span>
                          <textarea
                            rows={3}
                            value={negativePrompt}
                            onChange={(e) => setNegativePrompt(e.target.value)}
                            placeholder={t('assetGen.right.negativePromptPlaceholder')}
                          />
                        </label>
                      )}
                      {currentModel.qualityLevels.length > 0 && (
                        <label className="ag-field">
                          <span>{t('assetGen.right.quality')}</span>
                          <select value={quality} onChange={(e) => setQuality(e.target.value)}>
                            <option value="">{t('assetGen.right.modelDefault')}</option>
                            {currentModel.qualityLevels.map((q) => <option key={q} value={q}>{q}</option>)}
                          </select>
                        </label>
                      )}
                      {currentModel.supportsSeed && (
                        <label className="ag-field">
                          <span>{t('assetGen.right.seed')}</span>
                          <input
                            value={seedText}
                            onChange={(e) => setSeedText(e.target.value)}
                            inputMode="numeric"
                            placeholder={t('assetGen.right.seedPlaceholder')}
                          />
                        </label>
                      )}
                      {currentModel.supportsStyleStrength && (
                        <label className="ag-field">
                          <span>{t('assetGen.right.styleStrength')}</span>
                          <input
                            value={styleStrengthText}
                            onChange={(e) => setStyleStrengthText(e.target.value)}
                            inputMode="decimal"
                            placeholder={t('assetGen.right.leaveBlankDefault')}
                          />
                        </label>
                      )}
                      {currentModel.supportsReferenceWeight && (
                        <label className="ag-field">
                          <span>{t('assetGen.right.referenceWeight')}</span>
                          <input
                            value={referenceWeightText}
                            onChange={(e) => setReferenceWeightText(e.target.value)}
                            inputMode="decimal"
                            placeholder={t('assetGen.right.leaveBlankDefault')}
                          />
                        </label>
                      )}
                      {currentModel.outputFormats.length > 0 && (
                        <label className="ag-field">
                          <span>{t('assetGen.right.outputFormat')}</span>
                          <select value={outputFormat} onChange={(e) => setOutputFormat(e.target.value)}>
                            <option value="">{t('assetGen.right.modelDefault')}</option>
                            {currentModel.outputFormats.map((f) => <option key={f} value={f}>{f}</option>)}
                          </select>
                        </label>
                      )}
                      {!hasAdvancedParams && (
                        <p className="ag-note">
                          {t('assetGen.right.noAdvancedParams')}
                        </p>
                      )}
                    </div>
                  )}
                </section>
              )}
              {mode === 'standard' && (
                <p className="ag-note ag-standard-note">
                  {t('assetGen.right.standardNote')}
                </p>
              )}

              {/* B-17 / B-18 / B-19：参考图三来源 + 文件名 + 用途 */}
              <section className="ag-section">
                <h3>{t('assetGen.right.refsTitle', { n: selectedRefs.length, max: maxRefs })}</h3>
                <div className="ag-ref-summary" aria-label={t('assetGen.right.refsSummaryAria')}>
                  <span>{t('assetGen.right.manualRefsPrefix')}<strong>{selectedRefs.length}</strong>{t('assetGen.right.refsUnit')}</span>
                  <span>{t('assetGen.right.autoRefsPrefix')}<strong>{autoReferences.length}</strong>{t('assetGen.right.refsUnit')}</span>
                  <span>
                    {t('assetGen.right.sendPrefix')}<strong>{referenceSendCount}</strong>
                    {t('assetGen.right.sendUnit', {
                      manual: selectedRefs.length,
                      auto: autoReferences.length,
                    })}
                    {autoRefDuplicateCount > 0
                      ? t('assetGen.right.sendDedupSuffix', { n: autoRefDuplicateCount })
                      : t('assetGen.right.sendClose')}
                  </span>
                </div>

                {current.assetType === 'prop' && containsPerson === 'character'
                  && autoReferenceRows.length === 0 && (
                    <p className="ag-note ag-fail" aria-label={t('assetGen.right.propMissingRefAria')}>
                      {t('assetGen.right.propMissingRefNote')}
                    </p>
                  )}

                {/* 自动引用：来自 asset.detail.references（道具 → 角色），生成前必须看得见 */}
                {autoReferenceRows.length > 0 && (
                  <div className="ag-auto-refs" aria-label={t('assetGen.right.autoRefsAria')}>
                    <h4 className="ag-subhead">{t('assetGen.right.autoRefsTitle')}</h4>
                    {autoReferences.length === 0 ? (
                      <p className="ag-note ag-fail">
                        {t('assetGen.right.autoRefNoAdopted')}
                      </p>
                    ) : (
                      <div className="ag-auto-ref-list">
                        {autoReferences.map((r) => (
                          <article className="ag-ref-auto" key={r.relationBizId}>
                            <span className="ag-ref-thumb">
                              {r.image.relPath && thumbs[r.image.relPath]
                                ? <img src={thumbs[r.image.relPath]} alt={r.target.name} />
                                : <span className="asset-thumb-ph">…</span>}
                            </span>
                            <span className="ag-ref-auto-main">
                              <span className="ag-ref-auto-role">{r.target.name}</span>
                              <span className="muted">
                                {r.relationType === 'face'
                                  ? t('assetGen.relation.face')
                                  : r.relationType === 'body'
                                    ? t('assetGen.relation.body')
                                    : t('assetGen.relation.invalid', {
                                      type: r.relationType || t('assetGen.relation.empty'),
                                    })}
                              </span>
                              <span className="muted">
                                {r.image.versionBizId} · {viewKindText(r.image.viewKind, 'character')}
                              </span>
                            </span>
                          </article>
                        ))}
                      </div>
                    )}
                    {autoReferencesMissing.length > 0 && autoReferences.length > 0 && (
                      <p className="ag-note ag-fail">
                        {t('assetGen.right.autoRefsMissingPrefix')}
                        {autoReferencesMissing
                          .map((r) => t('assetGen.right.autoRefsMissingItem', {
                            name: r.target.name,
                            relation: r.relationType,
                          }))
                          .join(t('assetGen.separators.list'))}
                      </p>
                    )}
                    <p className="ag-note">
                      {t('assetGen.right.autoRefsNote')}
                    </p>
                  </div>
                )}

                <div className="row-actions ag-ref-sources">
                  <button
                    className="ghost asset-mini"
                    disabled={!!busy}
        title={t('assetGen.right.pickFromLibraryTitle')}
                    onClick={openLibrary}
                  >
                    {t('assetGen.actions.pickFromLibrary')}
                  </button>
                  <button
                    className="ghost asset-mini"
                    disabled={!!busy}
                    title={t('assetGen.right.localImportTitle')}
                    onClick={() => void importLocalRefs()}
                  >
                    {busy === 'refImport' ? t('assetGen.actions.importing') : t('assetGen.actions.localImportAsRef')}
                  </button>
                </div>

                {selectedRefs.length > 0 && (
                  <div className="ag-selected-refs">
                    {selectedRefs.map((r) => (
                      <article className="ag-ref-selected" key={r.key}>
                        <span className="ag-ref-thumb">
                          {r.relPath && thumbs[r.relPath]
                            ? <img src={thumbs[r.relPath]} alt={r.fileName} />
                            : r.relPath && thumbFailed[r.relPath]
                              ? <span className="asset-thumb-fail">{t('assetGen.common.unreadable')}</span>
                              : <span className="asset-thumb-ph">…</span>}
                        </span>
                        <div className="ag-ref-selected-main">
                          <span className="ag-ref-file" title={r.relPath || r.fileName}>{r.fileName}</span>
                          <span className="muted ag-ref-id">
                            {t(REF_SOURCE_KEY[r.source])} · {r.versionBizId ?? r.mediaFileBizId}
                          </span>
                          <label className="ag-ref-purpose">
                            <span>{t('assetGen.right.purpose')}</span>
                            <select
                              value={r.purpose ?? ''}
                              disabled={!supportsRefPurposes}
                              title={supportsRefPurposes
                                ? t('assetGen.right.refPurposeTitle')
                                : t('assetGen.right.refPurposeUnsupportedTitle')}
                              onChange={(e) => setRefPurpose(r.key, e.target.value as ReferencePurpose | '')}
                            >
                              <option value="">{t('assetGen.right.plainReference')}</option>
                              {(currentModel?.referencePurposes ?? REF_PURPOSE_ORDER).map((p) => (
                                <option key={p} value={p}>{t(REF_PURPOSE_KEY[p])}</option>
                              ))}
                            </select>
                          </label>
                        </div>
                        <button
                          className="ghost asset-mini danger"
                          onClick={() => removeRef(r.key)}
                          title={t('assetGen.right.removeRefTitle')}
                        >
                          {t('assetGen.actions.remove')}
                        </button>
                      </article>
                    ))}
                  </div>
                )}

                <h4 className="ag-subhead">{t('assetGen.right.assetImagesTitle')}</h4>
                {assetRefCandidates.length === 0 && (
                  <p className="asset-empty">{t('assetGen.right.noAssetImages')}</p>
                )}
                <div className="ag-ref-list">
                  {assetRefCandidates.map((v) => (
                    <label className="ag-ref-item" key={v.bizId}>
                      <input
                        type="checkbox"
                        checked={selectedRefs.some((r) => r.versionBizId === v.bizId)}
                        onChange={() => toggleAssetRef(v)}
                      />
                      <span className="ag-ref-thumb">
                        {thumbs[v.relPath]
                          ? <img src={thumbs[v.relPath]} alt={v.fileName} />
                          : thumbFailed[v.relPath]
                            ? <span className="asset-thumb-fail">{t('assetGen.common.unreadable')}</span>
                            : <span className="asset-thumb-ph">…</span>}
                      </span>
                      <span className="ag-ref-meta">
                        <span className="ag-ref-file" title={v.fileName}>{v.fileName}</span>
                        <span className="muted">{t(REVIEW_KEY[v.reviewStatus])} · {zhId(v.bizId)}</span>
                      </span>
                    </label>
                  ))}
                </div>
                <p className="ag-note">
                  {currentModel && !currentModel.supportsMultiReference
                    ? t('assetGen.right.singleRefNote')
                    : t('assetGen.right.refsMaxNote', { max: maxRefs })}
                </p>
              </section>
            </div>

            {/* 提交 */}
            <div className="ag-submit">
              <button
                className="primary ag-submit-btn"
                disabled={!canSubmit || noModel}
                title={firstFail
                  ? t('assetGen.submit.precheckTitle', { label: firstFail.label })
                  : t('assetGen.submit.createTitle')}
                onClick={() => void doGenerate()}
              >
                {busy === 'generate' ? t('assetGen.actions.submitting') : t('assetGen.actions.generate')}
              </button>
              {firstFail && (
                <p className="ag-note ag-fail">
                  {t('assetGen.submit.failed', { label: firstFail.label })}
                  {firstFail.reason ? t('assetGen.submit.failedReason', { reason: firstFail.reason }) : ''}
                </p>
              )}
            </div>
          </section>
        ) : (
          <button
            className="asset-collapsed-strip"
            title={t('assetGen.right.expand')}
            aria-label={t('assetGen.right.expand')}
            onClick={() => setRightOpen(true)}
          >
            {t('assetGen.right.expandStrip')}
          </button>
        )}
      </div>

      {/* ---------------- 弹窗：批量保存 / 批量删除选中结果 ---------------- */}
      {dialog?.kind === 'batchSave' && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label={t('assetGen.batchSave.aria')}>
          <div className="asset-dialog asset-confirm-dialog">
            <header className="asset-dialog-head">
              <h2>{t('assetGen.batchSave.title')}</h2>
            </header>
            <div className="asset-dialog-body">
              <p>{t('assetGen.batchSave.confirm', { n: dialog.ids.length })}</p>
              <p className="muted">
                {t('assetGen.batchSave.hint')}
              </p>
              {checkedSavableCount < dialog.ids.length && (
                <p className="asset-warn">
                  {t('assetGen.batchSave.skipHint', { n: dialog.ids.length - checkedSavableCount })}
                </p>
              )}
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setDialog(null)} disabled={!!busy}>{t('assetGen.actions.cancel')}</button>
              <button
                className="primary"
                onClick={() => void saveSelected(dialog.ids)}
                disabled={!!busy || checkedSavableCount === 0}
              >
                {busy === 'saveBatch' ? t('assetGen.actions.saving') : t('assetGen.batchSave.confirmAction')}
              </button>
            </footer>
          </div>
        </div>
      )}

      {dialog?.kind === 'batchDelete' && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label={t('assetGen.batchDelete.aria')}>
          <div className="asset-dialog asset-confirm-dialog">
            <header className="asset-dialog-head">
              <h2>{t('assetGen.batchDelete.title')}</h2>
            </header>
            <div className="asset-dialog-body">
              <p>{t('assetGen.batchDelete.confirm', { n: dialog.ids.length })}</p>
              <p>
                {t('assetGen.batchDelete.hint')}
              </p>
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setDialog(null)} disabled={!!busy}>{t('assetGen.actions.cancel')}</button>
              <button
                className="danger"
                onClick={() => void deleteSelected(dialog.ids)}
                disabled={!!busy}
              >
                {busy === 'deleteBatch' ? t('assetGen.actions.deleting') : t('assetGen.batchDelete.confirmAction')}
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* ---------------- B-22 弹窗：导入外部图片（可记录外部工具名） ---------------- */}
      {importOpen && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label={t('assetGen.externalImport.aria')}>
          <div className="asset-dialog asset-confirm-dialog">
            <header className="asset-dialog-head">
              <h2>{t('assetGen.externalImport.title')}</h2>
              <Tooltip content={t('assetGen.actions.close')}>
                <button className="icon-plain" aria-label={t('assetGen.actions.close')} onClick={() => setImportOpen(false)}>×</button>
              </Tooltip>
            </header>
            <div className="asset-dialog-body">
              <p className="muted">
                {t('assetGen.externalImport.description', {
                  type: t(TYPE_LABEL_KEY[current.assetType]),
                  asset: assetName,
                  view: assetKind
                    ? viewKindText(viewKind, assetKind)
                    : t('assetGen.externalImport.unspecifiedView'),
                })}
              </p>
              <label className="ag-field">
                <span>{t('assetGen.externalImport.toolLabel')}</span>
                <input
                  value={importTool}
                  onChange={(e) => setImportTool(e.target.value)}
                      placeholder={t('assetGen.externalImport.toolPlaceholder')}
                  maxLength={60}
                />
              </label>
          <p className="muted">{t('assetGen.externalImport.hint')}</p>
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setImportOpen(false)} disabled={!!busy}>{t('assetGen.actions.cancel')}</button>
              <button className="primary" onClick={() => void importExternal()} disabled={!!busy}>
                {busy === 'import' ? t('assetGen.actions.importing') : t('assetGen.externalImport.chooseAndImport')}
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* ---------------- B-17 弹窗：从素材库选择参考图 ---------------- */}
      {libOpen && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label={t('assetGen.library.aria')}>
          <div className="asset-dialog ag-library-dialog">
            <header className="asset-dialog-head">
              <h2>{t('assetGen.library.title')}</h2>
              <Tooltip content={t('assetGen.actions.close')}>
                <button className="icon-plain" aria-label={t('assetGen.actions.close')} onClick={() => setLibOpen(false)}>
                  <Icon name="close" size={16} />
                </button>
              </Tooltip>
            </header>
            <div className="ag-history-filter">
              <input
                className="ag-picker-search"
              placeholder={t('assetGen.library.searchPlaceholder')}
                value={libQuery}
                onChange={(e) => setLibQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void loadLibrary(libQuery) }}
              />
              <button className="ghost asset-mini" onClick={() => void loadLibrary(libQuery)}>
                {t('assetGen.library.search')}
              </button>
              <span className="muted">
                {t('assetGen.library.selectedHint', { n: selectedRefs.length, max: maxRefs })}
              </span>
            </div>
            <div className="asset-dialog-body ag-library-body">
              {libState === 'loading' && <p className="asset-empty">{t('assetGen.library.loading')}</p>}
              {libState === 'error' && <p className="ag-warn">{t('assetGen.library.loadFailed', { error: libError ?? '' })}</p>}
              {libState === 'ready' && libRows.length === 0 && (
                <p className="asset-empty">{t('assetGen.library.empty')}</p>
              )}
              {libState === 'ready' && libRows.map((row) => {
                const selected = selectedRefs.some((r) => r.mediaFileBizId === row.bizId)
                const broken = row.status !== 'ok'
                return (
                  <button
                    key={row.bizId}
                    className={`ag-library-item${selected ? ' on' : ''}`}
                    disabled={selected || broken}
                    title={broken
                      ? t('assetGen.library.brokenTitle', { status: row.status })
                      : selected ? t('assetGen.library.selectedTitle') : t('assetGen.library.addTitle')}
                    onClick={() => {
                      addRefs([{
                        key: `f:${row.bizId}`,
                        source: 'mediaLibrary',
                        mediaFileBizId: row.bizId,
                        fileName: row.displayName || row.fileName,
                        relPath: row.relPath,
                      }])
                    }}
                  >
                    <span className="ag-library-thumb">
                      <RemoteThumb root={root} relPath={row.relPath} alt={row.fileName} />
                    </span>
                    <span className="ag-library-main">
                      <span className="ag-ref-file" title={row.relPath}>
                        {row.displayName || row.fileName}
                      </span>
                        <span className="muted">{zhId(row.bizId)}</span>
                    </span>
                    <span className="muted">{row.mediaType} · {row.status}{broken ? t('assetGen.library.unavailableSuffix') : ''}</span>
                    <span className="chip">{selected ? t('assetGen.library.added') : t('assetGen.library.add')}</span>
                  </button>
                )
              })}
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setLibOpen(false)}>{t('assetGen.actions.close')}</button>
            </footer>
          </div>
        </div>
      )}

      {/* ---------------- 弹窗：大图 ---------------- */}
      {dialog?.kind === 'preview' && (
        <PreviewModal
          root={root}
          relPath={dialog.relPath}
          title={dialog.title}
          versionBizId={dialog.versionBizId}
          onClose={() => setDialog(null)}
        />
      )}

      {/* ---------------- 弹窗：生成参数快照 ---------------- */}
      {dialog?.kind === 'params' && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label={t('assetGen.params.aria')}>
          <div className="asset-dialog asset-info-dialog">
            <header className="asset-dialog-head">
              <h2>{t('assetGen.params.title')}</h2>
              <Tooltip content={t('assetGen.actions.close')}>
                <button className="icon-plain" aria-label={t('assetGen.actions.close')} onClick={() => setDialog(null)}>
                  <Icon name="close" size={16} />
                </button>
              </Tooltip>
            </header>
            <div className="asset-dialog-body">
              <dl className="asset-kv">
                <dt>{t('assetGen.params.jobId')}</dt><dd>{zhId(dialog.job.bizId)}</dd>
                <dt>{t('assetGen.params.providerModel')}</dt><dd>{dialog.job.providerId} / {dialog.job.modelId}</dd>
                <dt>{t('assetGen.params.status')}</dt><dd>{t(`assetGen.jobStatus.${dialog.job.status}`, { defaultValue: dialog.job.status })}</dd>
                <dt>{t('assetGen.params.submittedAt')}</dt><dd>{fmtTime(dialog.job.submittedAt ?? dialog.job.createdAt)}</dd>
                <dt>{t('assetGen.params.resultId')}</dt><dd className="mono">{dialog.result?.bizId ?? '—'}</dd>
                <dt>{t('assetGen.params.fileStatus')}</dt><dd>{dialog.result ? t(`assetGen.fileStatus.${dialog.result.fileStatus}`) : '—'}</dd>
                <dt>{t('assetGen.params.localPath')}</dt><dd className="mono">{dialog.result?.localPath ?? '—'}</dd>
                <dt>{t('assetGen.params.prompt')}</dt>
                <dd className="ag-pre">{String((dialog.job.request ?? {}).prompt ?? t('assetGen.params.noSnapshot'))}</dd>
                <dt>{t('assetGen.params.params')}</dt>
                <dd className="ag-pre">{JSON.stringify(snapshotOf(dialog.job), null, 2)}</dd>
              </dl>
            </div>
            <footer className="asset-dialog-foot">
              <button
                className="ghost"
                onClick={() => void copyPrompt(
                  String((dialog.job.request ?? {}).prompt ?? ''),
                  t('assetGen.notices.snapshotPromptCopied'),
                )}
              >
                {t('assetGen.params.copyPrompt')}
              </button>
              <button className="ghost" onClick={() => setDialog(null)}>{t('assetGen.actions.close')}</button>
            </footer>
          </div>
        </div>
      )}

      {/* ---------------- 弹窗：生成历史 ---------------- */}
      {historyOpen && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label={t('assetGen.history.aria')}>
          <div className="asset-dialog ag-history-dialog">
            <header className="asset-dialog-head">
              <h2>{t('assetGen.history.title', { asset: assetName })}</h2>
              <Tooltip content={t('assetGen.actions.close')}>
                <button className="icon-plain" aria-label={t('assetGen.actions.close')} onClick={() => setHistoryOpen(false)}>
                  <Icon name="close" size={16} />
                </button>
              </Tooltip>
            </header>
            <div className="ag-history-filter">
              <label className="ag-field">
                <span>{t('assetGen.history.statusFilter')}</span>
                <select
                  value={historyStatus}
                  onChange={(e) => setHistoryStatus(e.target.value as JobStatus | 'all')}
                >
                  <option value="all">{t('assetGen.history.allStatuses')}</option>
                  {JOB_STATUSES.map((s) => (
                    <option key={s} value={s}>{t(`assetGen.jobStatus.${s}`)}</option>
                  ))}
                </select>
              </label>
              <span className="muted">{t('assetGen.history.count', { n: historyJobs.length })}</span>
            </div>
            <div className="asset-dialog-body ag-history-body">
              {historyJobs.length === 0 && <p className="asset-empty">{t('assetGen.history.empty')}</p>}
              {historyJobs.map((j) => (
                <div className={`ag-history-row${activeJobId === j.bizId ? ' on' : ''}`} key={j.bizId}>
                  <div className="ag-history-main">
                            <span>{zhId(j.bizId)}</span>
                    <span>{assetName}</span>
                    <span className="muted">{fmtTime(j.createdAt)}</span>
                    <span>{j.providerId}</span>
                    <span>{j.modelId}</span>
                    <span className="chip">{t(`assetGen.jobStatus.${j.status}`, { defaultValue: j.status })}</span>
                    <span className="muted">
                      {t('assetGen.common.imageCount', { n: String((j.request ?? {}).requestedCount ?? (j.request ?? {}).n ?? 1) })}
                      {typeof (j.request ?? {}).batchGroupId === 'string'
                        ? t('assetGen.history.batchSuffix', { batch: String((j.request ?? {}).batchGroupId) })
                        : ''}
                    </span>
                  </div>
                  <div className="row-actions">
                    <button
                      className="ghost asset-mini"
                      onClick={() => {
                        setActiveJobId(j.bizId)
                        setResultJobIds([j.bizId])
                        setHistoryOpen(false)
                        setDialog({ kind: 'params', job: j })
                      }}
                    >
                      {t('assetGen.history.viewSnapshot')}
                    </button>
                    <button
                      className="ghost asset-mini"
                      disabled={!onOpenTask}
                      title={onOpenTask ? t('assetGen.history.locateTitle') : t('assetGen.actions.entryUnavailable')}
                      onClick={() => { setHistoryOpen(false); onOpenTask?.(j.bizId) }}
                    >
                      {t('assetGen.actions.viewDetails')}
                    </button>
                    <button
                      className="ghost asset-mini"
                      disabled={!!busy}
                      onClick={() => { setHistoryOpen(false); void regenerate(j) }}
                    >
                      {t('assetGen.history.regenerateFrom')}
                    </button>
                  </div>
                  <p className="ag-history-prompt">{String((j.request ?? {}).prompt ?? t('assetGen.history.noPromptSnapshot'))}</p>
                </div>
              ))}
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setHistoryOpen(false)}>{t('assetGen.actions.close')}</button>
            </footer>
          </div>
        </div>
      )}
      {/* ---------------- 弹窗：更换资产（B-05 / UI-07 §4.4） ---------------- */}
      {picker && (() => {
        const q = picker.query.trim().toLowerCase()
        const rows = picker.assets
          .filter((a) => a.assetType === picker.type)
          .filter((a) => !q
            || a.name.toLowerCase().includes(q)
            || a.assetBizId.toLowerCase().includes(q)
            || (a.description ?? '').toLowerCase().includes(q))
        return (
          <div className="asset-overlay" role="dialog" aria-modal="true" aria-label={t('assetGen.picker.aria')}>
            <div className="asset-dialog ag-picker-dialog">
              <header className="asset-dialog-head">
                <h2>{t('assetGen.picker.title')}</h2>
                <Tooltip content={t('assetGen.actions.close')}>
                  <button className="icon-plain" aria-label={t('assetGen.actions.close')} onClick={() => setPicker(null)}>
                    <Icon name="close" size={16} />
                  </button>
                </Tooltip>
              </header>
              <div className="asset-dialog-body">
                <p className="muted ag-picker-hint">
                  {t('assetGen.picker.hint')}
                </p>
                <div className="ag-picker-tabs">
                  {(['character', 'scene', 'prop'] as const).map((kind) => (
                    <button
                      key={kind}
                      className={`asset-filter${picker.type === kind ? ' on' : ''}`}
                      onClick={() => setPicker({ ...picker, type: kind })}
                    >
                      {t(TYPE_LABEL_KEY[kind])}
                    </button>
                  ))}
                </div>
                <input
                  className="ag-picker-search"
                  placeholder={t('assetGen.picker.searchPlaceholder')}
                  value={picker.query}
                  onChange={(e) => setPicker({ ...picker, query: e.target.value })}
                />
                {picker.state === 'loading' && <p className="asset-empty">{t('assetGen.picker.loading')}</p>}
                {picker.state === 'error' && (
                  <p className="wb08-bad">{t('assetGen.picker.loadFailed', { error: picker.error ?? '' })}</p>
                )}
                {picker.state === 'ready' && rows.length === 0 && (
                  <p className="asset-empty">{t('assetGen.picker.empty', { type: t(TYPE_LABEL_KEY[picker.type]) })}</p>
                )}
                {picker.state === 'ready' && rows.length > 0 && (
                  <div className="ag-picker-list">
                    {rows.map((a) => {
                      const isCurrent = a.assetType === current.assetType && a.assetBizId === current.assetBizId
                      return (
                        <button
                          key={`${a.assetType}:${a.assetBizId}`}
                          className={`ag-picker-item${isCurrent ? ' on' : ''}`}
                          disabled={isCurrent}
                          onClick={() => pickAsset(a)}
                        >
                          <span className="ag-picker-item-name">{a.name}</span>
                            <span className="muted">{zhId(a.assetBizId)}</span>
                          <span className="ag-picker-item-desc" title={a.description ?? ''}>
                            {a.description ?? t('assetGen.picker.noDescription')}
                          </span>
                          <span className="chip">{a.status}</span>
                          <span className="muted">{t('assetGen.picker.adoptedOfTotal', { adopted: a.adoptedCount, total: a.versionCount })}</span>
                          {isCurrent && <span className="chip c-ok">{t('assetGen.picker.current')}</span>}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
              <footer className="asset-dialog-foot">
                <button className="ghost" onClick={() => setPicker(null)}>{t('assetGen.actions.close')}</button>
              </footer>
            </div>
          </div>
        )
      })()}

      {/* ---------------- 弹窗：切换前确认提示词（B-05） ---------------- */}
      {pendingSwitch && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label={t('assetGen.switch.aria')}>
          <div className="asset-dialog ag-switch-dialog">
            <header className="asset-dialog-head">
              <h2>{t('assetGen.switch.title')}</h2>
              <Tooltip content={t('assetGen.actions.close')}>
                <button className="icon-plain" aria-label={t('assetGen.actions.close')} onClick={() => setPendingSwitch(null)}>
                  <Icon name="close" size={16} />
                </button>
              </Tooltip>
            </header>
            <div className="asset-dialog-body">
              <p>
                {t('assetGen.switch.question', {
                  type: t(TYPE_LABEL_KEY[pendingSwitch.assetType]),
                  name: pendingSwitch.name,
                })}
              </p>
              <dl className="asset-kv">
                <dt>{t('assetGen.switch.currentAsset')}</dt>
              <dd>{t('assetGen.switch.assetLabel', { name: current.assetName, id: zhId(current.assetBizId) })}</dd>
                <dt>{t('assetGen.switch.targetAsset')}</dt>
              <dd>{t('assetGen.switch.assetLabel', { name: pendingSwitch.name, id: zhId(pendingSwitch.assetBizId) })}</dd>
              </dl>
              <p className="muted">
                {t('assetGen.switch.hint')}
              </p>
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setPendingSwitch(null)}>{t('assetGen.switch.cancel')}</button>
              <button className="ghost" onClick={() => applyAssetSwitch(pendingSwitch, false)}>
                {t('assetGen.switch.discard')}
              </button>
              <button className="primary" onClick={() => applyAssetSwitch(pendingSwitch, true)}>
                {t('assetGen.switch.keep')}
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  )
}
function snapshotOf(job: JobRow): Record<string, unknown> {
  const req = job.request ?? {}
  const out: Record<string, unknown> = {}
  for (const key of [
    'prompt',
    'aspectRatio',
    'size',
    'resolution',
    'n',
    'promptSource',
    'negativePrompt',
    'quality',
    'seed',
    'styleStrength',
    'referenceWeight',
    'outputFormat',
    'viewKind',
  ]) {
    if (req[key] !== undefined) out[key] = req[key]
  }
  if (Array.isArray(req.referenceImages)) {
    // B-18 / B-19：快照里保留每张参考图的来源、文件名、用途（可追溯）
    out.referenceImages = (req.referenceImages as {
      bizId?: string
      mediaFileBizId?: string
      fileName?: string
      purpose?: string
      source?: string
    }[]).map((r) => ({
      ...(r.bizId ? { versionBizId: r.bizId } : {}),
      ...(r.mediaFileBizId ? { mediaFileBizId: r.mediaFileBizId } : {}),
      ...(r.fileName ? { fileName: r.fileName } : {}),
      ...(r.source ? { source: r.source } : {}),
      ...(r.purpose ? { purpose: r.purpose } : {}),
    }))
  }
  return out
}

/** 素材库行缩略图：按需向主进程要 data URL（Renderer 不碰 fs） */
function RemoteThumb({
  root,
  relPath,
  alt,
}: {
  root: string
  relPath: string
  alt: string
}): React.JSX.Element {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!root || !relPath) { setFailed(true); return }
    let alive = true
    void (async () => {
      try {
        const res = await window.api.query('media.thumb', { root, relPath, width: 160 })
        if (alive) setSrc(res.dataUrl)
      } catch {
        if (alive) setFailed(true)
      }
    })()
    return () => { alive = false }
  }, [root, relPath])
  if (src) return <img src={src} alt={alt} />
  if (failed) return <span className="asset-thumb-fail">×</span>
  return <span className="asset-thumb-ph">…</span>
}

/** 大图预览：默认按比例缩放不拉伸；Esc 关闭 */
function PreviewModal({
  root,
  relPath,
  title,
  versionBizId,
  onClose,
}: {
  root: string
  relPath: string
  title: string
  versionBizId?: string
  onClose: () => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const original = useImageOriginal(root, relPath)

  useEffect(() => {
    if (!root || !relPath) { setFailed(true); return }
    let alive = true
    void (async () => {
      try {
        const res = await window.api.query('media.thumb', { root, relPath, width: 1600 })
        if (alive) setSrc(res.dataUrl)
      } catch {
        if (alive) setFailed(true)
      }
    })()
    return () => { alive = false }
  }, [root, relPath])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="asset-overlay" role="dialog" aria-modal="true" aria-label={t('assetGen.preview.aria')}>
      <div className="asset-preview-dialog">
        <header className="asset-dialog-head">
          <h2>
            {t('assetGen.preview.title')}
            <span className="mono asset-preview-ver">{title}</span>
            {versionBizId && <span className="chip chip-accent">{versionBizId}</span>}
          </h2>
          <Tooltip content={t('assetGen.actions.close')}>
            <button className="icon-plain" aria-label={t('assetGen.actions.close')} onClick={onClose}>
              <Icon name="close" size={16} />
            </button>
          </Tooltip>
        </header>
        <div className="asset-preview-stage">
          {(original.src ?? src)
            ? (
              <img
                src={(original.src ?? src) as string}
                alt={title}
                style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }}
              />
            )
            : failed
              ? <span className="asset-thumb-fail">{t('assetGen.common.imageUnreadable')}</span>
              : <span className="asset-thumb-ph">{t('assetGen.common.loading')}</span>}
          {original.error && (
            <div className="asset-original-error" role="alert">
              {t('assetGen.preview.originalFailed', { error: original.error })}
            </div>
          )}
        </div>
        <footer className="asset-preview-foot">
          <div className="row-actions">
            <button
              className="ghost"
              disabled={original.loading}
              title={t('assetGen.preview.loadOriginalTitle')}
              onClick={() => original.load()}
            >
              {original.loading
                ? t('assetGen.preview.loadingOriginal')
                : original.error
                  ? t('assetGen.preview.retryOriginal')
                  : original.src
                    ? t('assetGen.preview.originalLoaded')
                    : t('assetGen.preview.viewOriginal')}
            </button>
          </div>
          <div className="muted">{relPath || '—'}{t('assetGen.preview.fitNote')}</div>
        </footer>
      </div>
    </div>
  )
}
