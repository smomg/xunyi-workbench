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
import { FILE_STATUS_LABEL, JOB_PHASE_LABEL, JOB_STATUS_LABEL } from '@shared/status'
import { buildAnchorPromptDraft, buildAssetPromptDraft } from '@shared/prompt-draft'
import { pickInitialModel } from '@shared/model-selection'
import { isPromptHandEdited } from '@shared/asset-gen-switch'
import { buildViewPrompt, TOOL_ASPECT_RATIOS, viewPromptSpec } from '@shared/view-prompt'
import {
  defaultViewKind,
  isRegisteredViewKind,
  viewKindLabel,
  viewsFor,
} from '@shared/view-kind'
import { Icon } from './icons'
import { Tooltip, useOverlayFocus } from './ui'
  import { useImageOriginal } from './hooks/useImageOriginal'
  import { zhId } from '@shared/display-id'
import { useUnsavedChanges } from './unsaved'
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

const TYPE_LABEL: Record<AssetType, string> = {
  character: '角色',
  scene: '场景',
  prop: '道具',
  shot: '镜头',
}

const PROMPT_SOURCE_LABEL: Record<PromptSource, string> = {
  assetProfile: '根据资产资料生成',
  anchorPrompt: '使用锚点提示词',
  manual: '用户手动编辑',
  history: '根据历史任务复制',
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
const MODEL_STATUS_LABEL: Record<ImageModelStatus, string> = {
  available: '可用',
          notConfigured: '未配置接口',
  configError: '配置错误',
  unavailable: '暂不可用',
  capabilityUnknown: '能力信息未知',
}

/** B-19：参考图用途 */
const REF_PURPOSE_LABEL: Record<ReferencePurpose, string> = {
  appearance: '外观参考',
  style: '风格参考',
  composition: '构图参考',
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

const REF_SOURCE_LABEL: Record<RefSource, string> = {
  asset: '资产已有图',
  mediaLibrary: '素材库',
  local: '本地导入',
}

/** 取路径里的文件名（Renderer 不引 node:path） */
function baseNameOf(p: string): string {
  const parts = String(p ?? '').split(/[\\/]/)
  return parts[parts.length - 1] || p
}

const REVIEW_LABEL: Record<AssetReviewStatus, string> = {
  candidate: '候选',
  adopted: '已采用',
  deleted: '已删除',
  pending_review: '待审核',
  rejected: '未采用',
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
  useUnsavedChanges('assetGen', assetGenDirty, '资产生成（提示词 / 描述草稿）')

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
    if (!r) { setDetailState('error'); setDetailError('没有当前工程'); return }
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
      setError(`模型清单读取失败：${errText(e)}`)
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
    })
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
      })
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
    }).prompt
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
      setNotice('提示词已手动编辑，切视图未覆盖；可恢复初始提示词后重试')
      return
    }
    const source: PromptSource = promptSource === 'assetProfile'
      ? 'assetProfile'
      : (anchorPrompt ? 'anchorPrompt' : 'assetProfile')
    const draft = buildViewPromptDraft(buildBasePromptDraft(source))
    setInitialPrompt(draft)
    setPrompt(draft)
    setPromptSource(source)
    setNotice(`已按「${viewKindLabel(viewKind, assetKind)}」重建提示词`)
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
      setNotice(`新模型不支持比例 ${aspectRatio}，已改为 ${next.aspectRatios[0]}`)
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
      setNotice(`参考图最多 ${maxRefs} 张；先移除一张再加`)
      return
    }
    const fresh = rows.filter((r) => !selectedRefs.some((x) => x.key === r.key))
    const take = fresh.slice(0, room)
    if (fresh.length > take.length) {
      setNotice(`参考图最多 ${maxRefs} 张，只添加了前 ${take.length} 张`)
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
    if (!r) { setError('先打开一个项目'); return }
    setBusy('refImport')
    setError(null)
    setNotice(null)
    try {
      const picked = await window.api.cmd('mediaLibrary.pickFiles', {
        title: '选择参考图片',
        multi: true,
      })
      if (picked.unsupported) {
        setError('当前环境不支持系统文件选择框，请用桌面版。')
        return
      }
      if (picked.canceled || picked.files.length === 0) {
        setNotice('已取消本地导入')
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
        setError('选中的文件里没有可用的图片（只支持常见图片格式）')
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
      const parts = [`导入 ${res.imported} 张`]
      if (res.skipped > 0) parts.push(`跳过 ${res.skipped} 张（内容相同）`)
      if (res.rejected.length > 0) parts.push(`拒绝 ${res.rejected.length} 个`)
      parts.push('（已加入参考图，不建资产候选）')
      setNotice(parts.join(' · '))
    } catch (e) {
      setError(`本地导入参考图失败：${errText(e)}`)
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
    setNotice('已恢复初始提示词（本次未提交的修改被覆盖）')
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
      if (!anchorPrompt) { setNotice('当前资产没有可用于图片生成的锚点提示词'); return }
      const draft = buildViewPromptDraft(buildAnchorPromptDraft({
        promptContent: anchorPrompt.content,
        projectVisualStyle: detail?.projectVisualStyle ?? null,
      }))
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
      setError('复制失败：当前环境不允许访问剪贴板')
    }
  }

  // ---------- 更换资产（B-05 / UI-07 §4.4） ----------
  async function openAssetPicker(): Promise<void> {
    const r = rootRef.current
    if (!r) { setError('先打开一个项目'); return }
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
        ? `已切换到${TYPE_LABEL[target.assetType]}「${target.name}」，当前提示词已保留`
        : `已切换到${TYPE_LABEL[target.assetType]}「${target.name}」，提示词将按新资产重建`,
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
      { label: '当前资产是否存在', ok: assetOk, reason: assetOk ? null : '资产信息没有读到' },
      { label: '提示词是否为空', ok: promptOk, reason: promptOk ? null : '提示词不能为空' },
      { label: '模型是否可用', ok: modelOk, reason: modelOk ? null : '尚未配置可用的图片生成服务' },
        { label: '接口配置是否有效', ok: apiOk, reason: apiOk ? null : '服务商地址 / 模型 / 接口密钥不完整' },
      {
        label: '参数是否符合模型要求',
        ok: paramOk,
        reason: paramOk
          ? null
          : !aspectOk
            ? `当前模型不支持比例 ${aspectRatio}`
            : `生成数量必须在 1–${MAX_COUNT} 张之间`,
      },
      {
        label: '参考图片是否可读取',
        ok: refsOk,
        reason: refsOk ? null : '有参考图读不到（缩略图加载失败）',
      },
    ]
  }, [detailState, detail, current.assetBizId, prompt, currentModel, aspectRatio, count, selectedRefs, thumbFailed])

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
    if (!r) { setError('先打开一个项目'); return }
    if (!currentModel) { setError('尚未配置可用的图片生成服务'); return }

    const text = (opts?.promptOverride ?? prompt).trim()
    if (!text) { setError('提示词不能为空'); return }
    const aspect = opts?.aspectOverride ?? aspectRatio
    if (currentModel.aspectRatios.length > 0 && !currentModel.aspectRatios.includes(aspect)) {
      setError(`模型 ${currentModel.modelId} 不支持比例 ${aspect}`)
      return
    }
    const n = opts?.countOverride ?? count
    if (!Number.isInteger(n) || n < 1 || n > MAX_COUNT) {
      setError(`生成数量必须在 1–${MAX_COUNT} 张之间`)
      return
    }
    const badRef = selectedRefs.find((v) => thumbFailed[v.relPath])
    if (badRef) {
      setError(`参考图读不到：${badRef.relPath} —— 先移除它再提交`)
      return
    }
    // B-16：高级参数先做本地范围校验，最终仍由主进程按能力登记复核
    const seed = seedText.trim() === '' ? undefined : Number(seedText)
    if (seed !== undefined && (!Number.isInteger(seed) || seed < 0)) {
      setError(`随机种子必须是非负整数：${seedText}`)
      return
    }
    const styleStrength = styleStrengthText.trim() === '' ? undefined : Number(styleStrengthText)
    if (styleStrength !== undefined && (!Number.isFinite(styleStrength) || styleStrength < 0 || styleStrength > 1)) {
      setError(`风格强度必须在 0–1 之间：${styleStrengthText}`)
      return
    }
    const referenceWeight = referenceWeightText.trim() === '' ? undefined : Number(referenceWeightText)
    if (referenceWeight !== undefined && (!Number.isFinite(referenceWeight) || referenceWeight < 0 || referenceWeight > 1)) {
      setError(`参考图权重必须在 0–1 之间：${referenceWeightText}`)
      return
    }

    setBusy('generate')
    setError(null)
    setNotice('正在提交…')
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
          ? `已创建 ${createdIds.length} 个任务（每张一个任务；批次 ${job.batchGroupId ?? '—'}）：`
            + `${JOB_STATUS_LABEL[job.status] ?? job.status}`
          : `任务 ${job.jobBizId}：${JOB_STATUS_LABEL[job.status] ?? job.status}`,
      )
      window.dispatchEvent(new Event('wb:jobs-changed'))
      const d = await window.api.query('job.get', { root: r, jobBizId: job.jobBizId })
      setJobDetail(d)
      if (d.status === 'failed') {
        setError(`生成失败：${d.errorMessage ?? d.errorType ?? '未知原因'}（提示词与参数已保留）`)
      } else if (d.status === 'unknown') {
        setError('任务状态未知：系统会继续查询服务商，不会自动重复提交')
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
          ? `这条结果已经保存过：${saved.versionBizId}（候选，未自动采用）`
          : `已保存为候选 ${saved.versionBizId}（未自动采用、未设为默认；去资产工作台审核）`,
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
        setNotice(`已删除候选 ${saved.bizId}（逻辑删除：列表隐藏，文件与任务记录保留）`)
        await loadDetail()
      } else {
        setDiscarded((prev) => [...prev, r.bizId])
        setNotice('已从结果区移除（还没保存成候选：文件与任务记录保留，可重新保存）')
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
    if (!rootNow) { setError('先打开一个项目'); return }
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
          failed.push(`${id}：文件未下载，不能保存`)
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
          failed.push(`${id}：${errText(e)}`)
        }
      }
      const parts = [`已保存 ${savedCount} 张`]
      if (reusedCount > 0) parts.push(`${reusedCount} 张之前已保存`)
      if (failed.length > 0) parts.push(`失败 ${failed.length} 条`)
      parts.push('（保存为候选，未自动采用）')
      setNotice(parts.join(' · '))
      if (failed.length > 0) setError(failed.join('；'))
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
          failed.push(`${id}：${errText(e)}`)
        }
      }
      if (toDiscard.length > 0) setDiscarded((prev) => [...prev, ...toDiscard])
      const parts = [`已处理 ${ids.length} 条`]
      if (deletedCount > 0) parts.push(`已保存候选 ${deletedCount} 条（逻辑删除）`)
      if (removedCount > 0) parts.push(`未保存的 ${removedCount} 条只从结果区移除`)
      if (failed.length > 0) parts.push(`失败 ${failed.length} 条`)
      parts.push('（文件与任务记录保留）')
      setNotice(parts.join(' · '))
      if (failed.length > 0) setError(failed.join('；'))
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
    const notes: string[] = ['已复制原任务提示词']

    let aspect = oldAspect
    if (currentModel) {
      const usable = oldAspect && currentModel.aspectRatios.includes(oldAspect)
      if (oldAspect && !usable) notes.push(`比例 ${oldAspect} 当前模型不支持，改用 ${aspectRatio}`)
      if (!usable) aspect = aspectRatio
    }
    let n = Number.isFinite(oldN) && oldN >= 1 ? Math.floor(oldN) : 1
    if (n > MAX_COUNT) {
      notes.push(`数量 ${n} 超过单任务上限，改用 1`)
      n = 1
    }
    setAspectTouched(true)
    setAspectRatio(aspect || '1:1')
    setCount(n)
    setNotice(notes.join('；'))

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
    const parts = [`导入 ${res.imported} 张`]
    if (res.skipped > 0) parts.push(`跳过 ${res.skipped} 张（内容相同）`)
    if (res.rejected.length > 0) parts.push(`拒绝 ${res.rejected.length} 个`)
    parts.push('（进入候选，未自动采用）')
    setNotice(parts.join(' · '))
    if (res.rejected.length > 0) {
      setError(res.rejected.slice(0, 3).map((x) => `${x.file}：${x.reason}`).join('；'))
    }
  }

  /** 拖拽导入：路径由 preload（webUtils.getPathForFile）取好，多文件一次导入 */
  async function importPaths(paths: string[]): Promise<void> {
    const rootNow = rootRef.current
    if (!rootNow) { setError('先打开一个项目'); return }
    if (paths.length === 0) {
      setError('当前版本无法读取拖拽文件的路径，请点「导入外部图片」选择文件。')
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
      if (res.canceled) { setNotice('已取消导入'); return }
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
    if (!rootNow) { setError('先打开一个项目'); return }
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
      if (res.canceled) { setNotice('已取消导入'); return }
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
      setError('当前版本无法读取拖拽文件的路径，请点「导入外部图片」选择文件。')
      return
    }
    if (paths.length < all.length) {
      setNotice(`有 ${all.length - paths.length} 个文件取不到路径，已跳过；其余正在导入。`)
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
          <h1 className="page-title" title="图片生成工作区">图片生成工作区</h1>
          <span className="page-subtitle" title={assetName}>当前资产：{assetName}</span>
          <button className="asset-btn-104" onClick={onBack} title="返回资产工作台（采用与默认图在那边做）">
            返回资产工作台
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
            title="把外部 AI 工具生成的图片导入当前资产（进入候选）；可记录工具名"
          >
            导入外部图片
          </button>
          <button
            className="ag-btn-88"
            onClick={() => setHistoryOpen(true)}
            disabled={!root}
            title="查看本资产的生成历史与当时的提示词/参数快照"
          >
            生成历史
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
          <section className="ag-panel ag-left" aria-label="当前生成对象">
            <header className="ag-panel-head">
              <h2>当前生成对象</h2>
              <div className="ag-panel-head-actions">
                <button
                  className="ghost asset-mini"
                  onClick={() => void openAssetPicker()}
                  title="更换角色 / 场景 / 道具（会重建上下文与提示词）"
                >
                  更换资产
                </button>
                <Tooltip content="折叠生成对象面板">
                  <button
                    className="icon-plain"
                    aria-label="折叠生成对象面板"
                    onClick={() => setLeftOpen(false)}
                  >
                    <Icon name="chevron-left" size={16} />
                  </button>
                </Tooltip>
              </div>
            </header>

            {detailState === 'loading' && <p className="asset-empty">正在加载资产…</p>}
            {detailState === 'error' && (
              <div className="asset-empty asset-empty-block">
                <strong>资产数据暂时无法读取。</strong>
                {detailError && <span className="muted">{detailError}</span>}
                <button className="ghost" onClick={() => void loadDetail()}>重试</button>
              </div>
            )}

            {detailState === 'ready' && (
              <>
                <div className="ag-object-thumb">
                  {defaultImage && thumbs[defaultImage.relPath]
                    ? <img src={thumbs[defaultImage.relPath]} alt={defaultImage.fileName} />
                    : defaultImage
                      ? <span className="asset-thumb-ph">默认图无法预览</span>
                      : <span className="asset-thumb-ph">未设置默认图</span>}
                </div>

                <dl className="asset-kv ag-kv">
                  <dt>资产名称</dt><dd>{assetName}</dd>
                  <dt>资产类型</dt><dd>{TYPE_LABEL[current.assetType]}</dd>
        <dt>资产编号</dt><dd>{zhId(current.assetBizId)}</dd>
                  <dt>当前默认图</dt>
        <dd>{defaultImage ? <span>{zhId(defaultImage.bizId)}</span> : '未设置'}</dd>
                  <dt>已有候选</dt><dd>{candidateCount} 张</dd>
                  <dt>已采用</dt><dd>{adoptedCount} 张</dd>
                </dl>

                <label className="ag-desc-label">
                  <span>本次生成使用的描述（临时，不回写资产）</span>
                  <textarea
                    className="ag-desc"
                    rows={5}
                    value={draftDescription}
                    onChange={(e) => setDraftDescription(e.target.value)}
                    placeholder="可临时调整；要永久修改请回到资产工作台编辑"
                  />
                </label>
              </>
            )}
          </section>
        ) : (
          <button
            className="asset-collapsed-strip"
            title="展开生成对象"
            aria-label="展开生成对象"
            onClick={() => setLeftOpen(true)}
          >
            » 对象
          </button>
        )}

        <div className="ag-divider" />

        {/* ---------------- 中：生成设置 / 任务状态 / 结果 ---------------- */}
        <section
          className={`ag-panel ag-middle${dropActive ? ' drop-over' : ''}`}
          aria-label="生成设置与结果"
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
              松开即可导入外部图片到当前资产（进入候选，可多张一起拖入）
            </div>
          )}
          <header className="ag-middle-head">
            <div className="ag-mode">
              <button
                className={`asset-filter${mode === 'standard' ? ' on' : ''}`}
                aria-pressed={mode === 'standard'}
                onClick={() => setMode('standard')}
                title="标准生成：只展示提示词、比例、数量与生成按钮"
              >
                标准生成
              </button>
              <button
                className={`asset-filter${mode === 'advanced' ? ' on' : ''}`}
                aria-pressed={mode === 'advanced'}
                onClick={() => setMode('advanced')}
                title="高级设置：只显示当前模型实际支持的参数（R-017）"
              >
                高级设置
              </button>
              <span className="muted ag-mode-hint">
                {mode === 'standard' ? '必要参数' : '模型能力内的高级参数'}
              </span>
            </div>
            <div className="ag-summary">
              <span>模型：{currentModel ? currentModel.modelId : '未配置'}</span>
              <span>比例：{aspectRatio || '—'}</span>
              <span>数量：{count} 张</span>
              <span>预计任务数：{count}（每张一个任务）</span>
            </div>
          </header>

          {noModel && (
            <div className="ag-empty-block">
              <strong>尚未配置可用的图片生成服务。</strong>
            <span className="muted">先在「模型与接口设置」里填服务商地址、模型与接口密钥。</span>
              <button
                className="primary"
                onClick={() => onOpenModelSettings?.()}
                disabled={!onOpenModelSettings}
            title={onOpenModelSettings ? '进入模型与接口设置' : '当前入口不可用'}
              >
            前往模型与接口设置
              </button>
            </div>
          )}

          {/* 任务状态区 */}
          <section className="ag-block" aria-label="任务状态">
            <h3>任务状态</h3>
            {!activeJob && (
              <p className="asset-empty">
                当前资产还没有图片生成记录。在右侧填好提示词后点「生成图片」。
              </p>
            )}
            {activeJob && (
              <div className="ag-job-card">
                <div className="ag-job-row">
          <span>{zhId(activeJob.bizId)}</span>
                  <span className={`chip ${activeJob.status === 'succeeded' ? 'c-ok' : activeJob.status === 'failed' ? 'c-missing' : 'c-pending'}`}>
                    {JOB_STATUS_LABEL[activeJob.status]}
                  </span>
                  <span className="muted">{JOB_PHASE_LABEL[activeJob.phase] ?? activeJob.phase}</span>
                  {jobRunning && <span className="muted">（自动刷新中，不用重复提交）</span>}
                </div>
                <div className="ag-job-row muted">
                  <span>模型 {activeJob.modelId}</span>
                  <span>提交 {fmtTime(activeJob.submittedAt ?? activeJob.createdAt)}</span>
                  <span>生成数量 {String((activeJob.request ?? {}).n ?? 1)} 张</span>
                </div>
                {activeJob.status === 'failed' && (
                  <p className="ag-warn">
                    生成失败：{activeJob.errorMessage ?? activeJob.errorType ?? '未知原因'}。
                    提示词与参数已保留，可修改后重新提交。
                  </p>
                )}
                {activeJob.status === 'succeeded' && activeJob.errorCode === 'partial_failure' && (
                  <p className="ag-warn">
                    部分失败：{activeJob.errorMessage ?? '有单次请求失败'}。
                    成功结果已保留，失败的单张可单独重新生成。
                  </p>
                )}
                {activeJob.status === 'unknown' && (
                  <p className="ag-warn">
                    任务状态未知：系统会继续查询服务商，<b>不会自动重复提交</b>。
                    请到任务中心确认后再决定是否重新生成。
                  </p>
                )}
                {/* B-20 / UI-07 §12.2：任务卡必须有「查看详情」入口（跳任务中心并定位） */}
                <div className="row-actions">
                  <button
                    className="ghost asset-mini"
                    disabled={!onOpenTask}
                    title={onOpenTask
                      ? '到任务中心查看这条任务的完整详情与结果'
                      : '当前入口不可用（未注入任务中心跳转）'}
                    onClick={() => onOpenTask?.(activeJob.bizId)}
                  >
                    查看详情
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* 生成结果区（主要操作区） */}
          <section className="ag-block ag-results" aria-label="生成结果">
            <div className="ag-block-head">
              <h3>生成结果</h3>
              <div className="row-actions">
                {results.length > 0 && (
                  <>
                    <button
                      className="ghost asset-mini"
                      disabled={!!busy || unsavedDownloadable.length === 0}
                      title="把本次所有已下载且未保存的结果统一保存为候选（不自动采用）"
                      onClick={() => void saveSelected(unsavedDownloadable.map((r) => r.bizId))}
                    >
                      统一保存（{unsavedDownloadable.length}）
                    </button>
                    <button
                      className="ghost asset-mini"
                      disabled={!!busy || checkedInResults.length === 0 || checkedSavableCount === 0}
                      title={checkedSavableCount === 0
                        ? '选中的结果还没有下载完成，不能保存'
                        : '把选中的已下载结果保存为候选（不自动采用）'}
                      onClick={() => setDialog({ kind: 'batchSave', ids: checkedInResults })}
                    >
                      保存选中（{checkedInResults.length}）
                    </button>
                    <button
                      className="ghost asset-mini danger"
                      disabled={!!busy || checkedInResults.length === 0}
                      title="删除选中的结果：已保存的做逻辑删除，未保存的只从结果区移除"
                      onClick={() => setDialog({ kind: 'batchDelete', ids: checkedInResults })}
                    >
                      删除选中（{checkedInResults.length}）
                    </button>
                  </>
                )}
                {activeJob && (
                  <>
                    <button className="ghost asset-mini" onClick={() => void loadJobs()}>刷新任务</button>
                    <button
                      className="ghost asset-mini"
                      disabled={!!busy}
                      onClick={() => void regenerate(activeJob)}
                      title="复制当前任务的提示词与兼容参数，新建一条任务"
                    >
                      重新生成
                    </button>
                  </>
                )}
              </div>
            </div>

            {!activeJob && (
              <p className="asset-empty">还没有结果。生成成功后结果先落盘，不会自动成为候选，要手动「保存到当前资产」。</p>
            )}
            {activeJob && results.length === 0 && (
              <p className="asset-empty">
                {activeJob.status === 'succeeded' || activeJob.status === 'failed'
                  ? '这次没有可展示的图片结果（下载失败或已被移除）。'
                  : '正在等待结果…'}
              </p>
            )}

            {results.length > 0 && (
              <div className="ag-grid">
                {results.map((r) => {
                  const saved = selectedResultHasSaved(r)
                  const relPath = r.localPath ?? ''
                  return (
                    <article className="ag-card" key={r.bizId}>
                      <label className="ag-card-check" title="勾选后可批量保存 / 删除">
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
                        title="查看大图"
                      >
                        {relPath && thumbs[relPath]
                          ? <img src={thumbs[relPath]} alt={r.bizId} />
                          : thumbFailed[relPath]
                            ? <span className="asset-thumb-fail">图片文件无法读取</span>
                            : <span className="asset-thumb-ph">加载中…</span>}
                      </button>
                      <div className="ag-card-body">
                        <div className="ag-card-row">
                          <span className="mono">{activeJob?.bizId ?? '—'}</span>
                          <span className={saved ? statusChipClass(saved.reviewStatus) : 'chip c-pending'}>
                            {saved ? REVIEW_LABEL[saved.reviewStatus] : '生成结果'}
                          </span>
                        </div>
                        <div className="ag-card-row muted">
                          <span>{activeJob?.modelId ?? '—'}</span>
                          <span>{fmtTime(activeJob?.finishedAt ?? r.createdAt)}</span>
                        </div>
                        <div className="ag-card-row muted">
                          <span>文件 {FILE_STATUS_LABEL[r.fileStatus]}</span>
                          <span>{saved ? saved.bizId : '未保存'}</span>
                        </div>
        {saved && <p className="ag-card-saved">已保存为候选 {zhId(saved.bizId)}</p>}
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
                          查看大图
                        </button>
                        <button
                          className="primary asset-mini"
                          disabled={!!busy || r.fileStatus !== 'downloaded' || !!saved}
                          title={saved ? '已保存过，再点不会重复建版本' : '建一个候选版本（不自动采用、不自动设默认）'}
                          onClick={() => void saveResult(r)}
                        >
                          {busy === `save:${r.bizId}` ? '保存中…' : saved ? '已保存' : '保存到当前资产'}
                        </button>
                        <button
                          className="ghost asset-mini"
                          disabled={!!busy}
                          onClick={() => void deleteResult(r)}
                        >
                          {saved ? '删除候选' : '移除结果'}
                        </button>
                        <button
                          className="ghost asset-mini"
                          disabled={!activeJob}
                          onClick={() => {
                            if (!activeJob) return
                            setDialog({ kind: 'params', job: activeJob, result: r })
                          }}
                        >
                          查看参数
                        </button>
                        <button
                          className="ghost asset-mini"
                          disabled={!!busy || !activeJob}
                          onClick={() => { if (activeJob) void regenerate(activeJob) }}
                        >
                          重新生成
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
          <section className="ag-panel ag-right" aria-label="生成参数">
            <header className="ag-panel-head">
              <h2>生成参数</h2>
              <Tooltip content="折叠参数面板">
                <button
                  className="icon-plain"
                  aria-label="折叠参数面板"
                  onClick={() => setRightOpen(false)}
                >
                  <Icon name="chevron-right" size={16} />
                </button>
              </Tooltip>
            </header>

            <div className="ag-scroll">
              {/* 模型选择（B-21：五态 + 未配置占位，不只显示可用项） */}
              <section className="ag-section">
                <h3>模型</h3>
                {modelState === 'loading' && <p className="asset-empty">正在读取模型清单…</p>}
                {modelState === 'error' && <p className="asset-empty">模型清单读取失败，点右上角「重试」。</p>}
                {modelState === 'ready' && availableModels.length === 0 && (
                  <div className="ag-empty-inline">
                    <p className="ag-warn">尚未配置可用的图片生成服务</p>
                    {models.length > 0 && (
                      <ul className="ag-model-reasons">
                        {models.map((m) => (
                          <li key={`${m.providerId}::${m.modelId || m.status}`} className="ag-warn">
                            {m.providerName}
                            {m.modelId ? ` / ${m.modelId}` : ''}（{MODEL_STATUS_LABEL[m.status]}）：
                            {m.reason ?? '当前不可用'}
                          </li>
                        ))}
                      </ul>
                    )}
                    <button
                      className="ghost"
                      onClick={() => onOpenModelSettings?.()}
                      disabled={!onOpenModelSettings}
                    >
                      前往模型与接口设置
                    </button>
                  </div>
                )}
                {availableModels.length > 0 && (
                  <>
                    <label className="ag-field">
                      <span>服务商 / 模型</span>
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
                            {m.providerName} / {m.modelId || '（未配置模型）'}（{MODEL_STATUS_LABEL[m.status]}）
                            {defaultModel?.providerId === m.providerId && defaultModel.modelId === m.modelId
                              ? '（默认）'
                              : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                    {currentModel && (
                      <div className="ag-model-summary">
                        <span className={currentModel.status === 'available' ? 'chip c-ok' : 'chip c-missing'}>
                          {MODEL_STATUS_LABEL[currentModel.status]}
                        </span>
                        <span className="muted">
                          {currentModel.providerName} · {currentModel.modelId}
                        </span>
                        <p className="ag-note">
                          能力来自适配器登记（比例 {currentModel.aspectRatios.join('/') || '—'}，
                          参考图最多 {currentModel.maxReferenceImages} 张
                          {currentModel.referencePurposes.length > 0
                            ? `，参考用途：${currentModel.referencePurposes.map((p) => REF_PURPOSE_LABEL[p]).join('/')}`
                            : '，不区分参考用途'}）
                          ；生成张数由工具层按单张请求拆分，不受模型「一次候选数」限制。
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
                            {m.modelId ? ` / ${m.modelId}` : ''}（{MODEL_STATUS_LABEL[m.status]}）：
                            {m.reason ?? '当前不可用'}
                          </p>
                          <button
                            className="ghost asset-mini"
                            onClick={() => onOpenModelSettings?.()}
                            disabled={!onOpenModelSettings}
                          >
                            前往模型与接口设置
                          </button>
                        </div>
                      ))}
                  </>
                )}
              </section>

              {/* 提示词 */}
              <section className="ag-section">
                <div className="ag-section-head">
                  <h3>提示词</h3>
                  <span className="chip c-pending">{PROMPT_SOURCE_LABEL[promptSource]}</span>
                </div>
                <label className="ag-field">
                  <span>提示词来源</span>
                  <select
                    value={promptSource}
                    onChange={(e) => applyPromptSource(e.target.value as PromptSource)}
                    aria-label="提示词来源"
                  >
                    <option value="assetProfile">根据资产资料生成</option>
                    <option value="anchorPrompt" disabled={!anchorPrompt}>
                      {anchorPrompt ? '使用锚点提示词' : '使用锚点提示词（当前资产没有）'}
                    </option>
                    <option value="manual">用户手动编辑</option>
                    <option value="history">根据历史任务复制</option>
                  </select>
                </label>
                {anchorPrompt
        ? <p className="ag-note">锚点提示词：{zhId(anchorPrompt.bizId)}（{anchorPrompt.purpose ?? 'anchor'}）</p>
                  : <p className="ag-note">当前资产没有锚点提示词，默认根据资产资料生成。</p>}
                <textarea
                  className="ag-prompt"
                  value={prompt}
                  onChange={(e) => onPromptEdit(e.target.value)}
                  onInput={autoGrowPrompt}
                  placeholder="描述你想要的一张图（可手动改）"
                  aria-label="生成提示词"
                />
                <div className="ag-prompt-actions">
                  <button className="ghost asset-mini" onClick={resetPrompt}>恢复初始提示词</button>
                  <button className="ghost asset-mini" onClick={() => onPromptEdit('')}>清空</button>
                  <button
                    className="ghost asset-mini"
                    onClick={() => void copyPrompt(prompt, '提示词已复制')}
                    disabled={!prompt.trim()}
                  >
                    复制
                  </button>
                </div>
              </section>

              {/* 目标视图（R-032 / B-01）：结果保存进哪个用途，由这里决定 */}
              <section className="ag-section">
                <h3>目标视图（用途）</h3>
                {viewOptions.length === 0
                  ? <p className="asset-empty">当前资产类型没有用途/视图维度</p>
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
                            {v.label}
                          </button>
                        ))}
                      </div>
                      <p className="ag-note">
                        保存结果时写入「{assetKind ? viewKindLabel(viewKind, assetKind) : viewKind}」；
                        采用与设默认按视图分别进行（R-032）。
                      </p>
                    </>
                  )}
              </section>

              {/* 比例 */}
              <section className="ag-section">
                <h3>图片比例</h3>
                {aspectChoices.length === 0 && <p className="asset-empty">当前模型没有登记可用比例</p>}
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
                <h3>生成数量</h3>
                <div className="ag-chips">
                  {countChoices.map((c) => (
                    <button
                      key={c.value}
                      className={`asset-filter${count === c.value ? ' on' : ''}`}
                      aria-pressed={count === c.value}
                      disabled={!c.enabled}
                      onClick={() => setCount(c.value)}
                    >
                      {c.value} 张
                    </button>
                  ))}
                </div>
                <p className="ag-note">
                  预计提交任务数：{count} 条；选 {count} 张会拆成 {count} 次单图请求提交到同一任务
                  （不依赖服务商是否支持一次多张）。
                </p>
              </section>

              {/* 费用 */}
              <section className="ag-section">
                <h3>费用</h3>
                <p className="ag-note">
                  费用以服务商实际计费为准。
                  {currentModel?.costEstimate
                    ? '（该服务商支持费用预估，本版没有接入价格表，不编造价格）'
                    : ''}
                </p>
              </section>

              {/* B-14 / B-16：只有高级模式才展示高级区；参数逐项按能力登记显示 */}
              {mode === 'advanced' && (
                <section className="ag-section">
                  <h3>高级设置</h3>
                  {!currentModel && <p className="asset-empty">先在「模型」里选一个可用模型</p>}
                  {currentModel && (
                    <div className="ag-advanced">
                      {currentModel.sizes.length > 0 && (
                        <label className="ag-field">
                          <span>尺寸</span>
                          <select value={size} onChange={(e) => setSize(e.target.value)}>
                            <option value="">模型默认</option>
                            {currentModel.sizes.map((s) => <option key={s} value={s}>{s}</option>)}
                          </select>
                        </label>
                      )}
                      {currentModel.resolutions.length > 0 && (
                        <label className="ag-field">
                          <span>分辨率</span>
                          <select value={resolution} onChange={(e) => setResolution(e.target.value)}>
                            <option value="">模型默认</option>
                            {currentModel.resolutions.map((s) => <option key={s} value={s}>{s}</option>)}
                          </select>
                        </label>
                      )}
                      {currentModel.supportsNegativePrompt && (
                        <label className="ag-field">
                          <span>负面提示词</span>
                          <textarea
                            rows={3}
                            value={negativePrompt}
                            onChange={(e) => setNegativePrompt(e.target.value)}
                            placeholder="不希望出现的内容；只对登记了该能力的模型可见"
                          />
                        </label>
                      )}
                      {currentModel.qualityLevels.length > 0 && (
                        <label className="ag-field">
                          <span>质量等级</span>
                          <select value={quality} onChange={(e) => setQuality(e.target.value)}>
                            <option value="">模型默认</option>
                            {currentModel.qualityLevels.map((q) => <option key={q} value={q}>{q}</option>)}
                          </select>
                        </label>
                      )}
                      {currentModel.supportsSeed && (
                        <label className="ag-field">
                          <span>随机种子</span>
                          <input
                            value={seedText}
                            onChange={(e) => setSeedText(e.target.value)}
                            inputMode="numeric"
                            placeholder="留空 = 模型随机"
                          />
                        </label>
                      )}
                      {currentModel.supportsStyleStrength && (
                        <label className="ag-field">
                          <span>风格强度（0–1）</span>
                          <input
                            value={styleStrengthText}
                            onChange={(e) => setStyleStrengthText(e.target.value)}
                            inputMode="decimal"
                            placeholder="留空 = 模型默认"
                          />
                        </label>
                      )}
                      {currentModel.supportsReferenceWeight && (
                        <label className="ag-field">
                          <span>参考图权重（0–1）</span>
                          <input
                            value={referenceWeightText}
                            onChange={(e) => setReferenceWeightText(e.target.value)}
                            inputMode="decimal"
                            placeholder="留空 = 模型默认"
                          />
                        </label>
                      )}
                      {currentModel.outputFormats.length > 0 && (
                        <label className="ag-field">
                          <span>输出格式</span>
                          <select value={outputFormat} onChange={(e) => setOutputFormat(e.target.value)}>
                            <option value="">模型默认</option>
                            {currentModel.outputFormats.map((f) => <option key={f} value={f}>{f}</option>)}
                          </select>
                        </label>
                      )}
                      {!hasAdvancedParams && (
                        <p className="ag-note">
                          当前模型没有登记额外高级参数，按 R-017 不显示（不按模型名猜参数）。
                        </p>
                      )}
                    </div>
                  )}
                </section>
              )}
              {mode === 'standard' && (
                <p className="ag-note ag-standard-note">
                  标准生成只展示提示词、比例、数量与生成按钮；更多参数在「高级设置」。
                </p>
              )}

              {/* B-17 / B-18 / B-19：参考图三来源 + 文件名 + 用途 */}
              <section className="ag-section">
                <h3>参考图（手动 {selectedRefs.length} / {maxRefs} 张）</h3>
                <div className="ag-ref-summary" aria-label="参考图张数汇总">
                  <span>手动参考 <strong>{selectedRefs.length}</strong> 张</span>
                  <span>自动引用 <strong>{autoReferences.length}</strong> 张</span>
                  <span>
                    本次将发送 <strong>{referenceSendCount}</strong> 张
                    {`（手动 ${selectedRefs.length} + 自动 ${autoReferences.length}`}
                    {autoRefDuplicateCount > 0
                      ? `，与手动重复 ${autoRefDuplicateCount} 张已去重）`
                      : '）'}
                  </span>
                </div>

                {current.assetType === 'prop' && containsPerson === 'character'
                  && autoReferenceRows.length === 0 && (
                    <p className="ag-note ag-fail" aria-label="道具缺少角色引用">
                      道具声明画面中会出现已建角色（contains_person=character），
                      但还没有 asset_reference（道具 → 角色）；生成会缺少角色参考图，
                      请先到资产详情的「引用资产」里补一条引用。
                    </p>
                  )}

                {/* 自动引用：来自 asset.detail.references（道具 → 角色），生成前必须看得见 */}
                {autoReferenceRows.length > 0 && (
                  <div className="ag-auto-refs" aria-label="自动引用（道具引用角色）">
                    <h4 className="ag-subhead">自动引用（道具 → 角色）</h4>
                    {autoReferences.length === 0 ? (
                      <p className="ag-note ag-fail">
                          角色还没有可用已采用图，生成会失败；
                        先去角色资产采用一张图，或到资产详情的「引用资产」里改掉这条引用。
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
                                  ? '面部特写'
                                  : r.relationType === 'body'
                                    ? '全身 / 三视图'
                                    : `非法类型：${r.relationType || '（空）'}`}
                              </span>
                              <span className="muted">
                                {r.image.versionBizId} · {viewKindLabel(r.image.viewKind, 'character')}
                              </span>
                            </span>
                          </article>
                        ))}
                      </div>
                    )}
                    {autoReferencesMissing.length > 0 && autoReferences.length > 0 && (
                      <p className="ag-note ag-fail">
                          角色还没有可用已采用图，生成会失败：
                        {autoReferencesMissing
                          .map((r) => `「${r.target.name}」（${r.relationType}）`)
                          .join('、')}
                      </p>
                    )}
                    <p className="ag-note">
                      自动引用由后端在提交时并入参考图；与手动参考相同的图不会重复发送。
                      引用错了到道具详情的「引用资产」里改。
                    </p>
                  </div>
                )}

                <div className="row-actions ag-ref-sources">
                  <button
                    className="ghost asset-mini"
                    disabled={!!busy}
        title="从当前项目素材库里选图片（按素材编号引用，不建资产版本）"
                    onClick={openLibrary}
                  >
                    从素材库选择
                  </button>
                  <button
                    className="ghost asset-mini"
                    disabled={!!busy}
                    title="选本地图片 → 登记进项目素材库 → 作为参考图（不建资产候选）"
                    onClick={() => void importLocalRefs()}
                  >
                    {busy === 'refImport' ? '导入中…' : '本地导入为参考'}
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
                              ? <span className="asset-thumb-fail">读不到</span>
                              : <span className="asset-thumb-ph">…</span>}
                        </span>
                        <div className="ag-ref-selected-main">
                          <span className="ag-ref-file" title={r.relPath || r.fileName}>{r.fileName}</span>
                          <span className="muted ag-ref-id">
                            {REF_SOURCE_LABEL[r.source]} · {r.versionBizId ?? r.mediaFileBizId}
                          </span>
                          <label className="ag-ref-purpose">
                            <span>用途</span>
                            <select
                              value={r.purpose ?? ''}
                              disabled={!supportsRefPurposes}
                              title={supportsRefPurposes
                                ? '参考图用途（UI-07 §9.5）'
                                : '当前模型未登记参考图用途能力，按普通参考传入'}
                              onChange={(e) => setRefPurpose(r.key, e.target.value as ReferencePurpose | '')}
                            >
                              <option value="">普通参考</option>
                              {(currentModel?.referencePurposes ?? REF_PURPOSE_ORDER).map((p) => (
                                <option key={p} value={p}>{REF_PURPOSE_LABEL[p]}</option>
                              ))}
                            </select>
                          </label>
                        </div>
                        <button
                          className="ghost asset-mini danger"
                          onClick={() => removeRef(r.key)}
                          title="从本次参考图里移除（不删除文件）"
                        >
                          移除
                        </button>
                      </article>
                    ))}
                  </div>
                )}

                <h4 className="ag-subhead">当前资产已有图片</h4>
                {assetRefCandidates.length === 0 && (
                  <p className="asset-empty">当前资产还没有可作参考的图片</p>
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
                            ? <span className="asset-thumb-fail">读不到</span>
                            : <span className="asset-thumb-ph">…</span>}
                      </span>
                      <span className="ag-ref-meta">
                        <span className="ag-ref-file" title={v.fileName}>{v.fileName}</span>
                        <span className="muted">{REVIEW_LABEL[v.reviewStatus]} · {zhId(v.bizId)}</span>
                      </span>
                    </label>
                  ))}
                </div>
                <p className="ag-note">
                  {currentModel && !currentModel.supportsMultiReference
                    ? '当前模型不支持多参考图，最多选 1 张。'
                    : `参考图最多 ${maxRefs} 张（UI-07 §9.4）；读不到的文件不允许提交。`}
                </p>
              </section>
            </div>

            {/* 提交 */}
            <div className="ag-submit">
              <button
                className="primary ag-submit-btn"
                disabled={!canSubmit || noModel}
                title={firstFail ? `提交前校验未通过：${firstFail.label}` : '创建图片任务'}
                onClick={() => void doGenerate()}
              >
                {busy === 'generate' ? '正在提交…' : '生成图片'}
              </button>
              {firstFail && (
                <p className="ag-note ag-fail">校验未通过：{firstFail.label}
                  {firstFail.reason ? `（${firstFail.reason}）` : ''}
                </p>
              )}
            </div>
          </section>
        ) : (
          <button
            className="asset-collapsed-strip"
            title="展开生成参数"
            aria-label="展开生成参数"
            onClick={() => setRightOpen(true)}
          >
            « 参数
          </button>
        )}
      </div>

      {/* ---------------- 弹窗：批量保存 / 批量删除选中结果 ---------------- */}
      {dialog?.kind === 'batchSave' && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label="保存选中结果">
          <div className="asset-dialog asset-confirm-dialog">
            <header className="asset-dialog-head">
              <h2>保存选中结果</h2>
            </header>
            <div className="asset-dialog-body">
              <p>将保存选中的 {dialog.ids.length} 条结果到当前资产，是否继续？</p>
              <p className="muted">
                只有已下载完成的结果可以保存；保存后是候选，不自动采用、不自动设为默认。
              </p>
              {checkedSavableCount < dialog.ids.length && (
                <p className="asset-warn">
                  其中有 {dialog.ids.length - checkedSavableCount} 条还没下载完成，将跳过。
                </p>
              )}
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setDialog(null)} disabled={!!busy}>取消</button>
              <button
                className="primary"
                onClick={() => void saveSelected(dialog.ids)}
                disabled={!!busy || checkedSavableCount === 0}
              >
                {busy === 'saveBatch' ? '保存中…' : '确认保存'}
              </button>
            </footer>
          </div>
        </div>
      )}

      {dialog?.kind === 'batchDelete' && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label="删除选中结果">
          <div className="asset-dialog asset-confirm-dialog">
            <header className="asset-dialog-head">
              <h2>删除选中结果</h2>
            </header>
            <div className="asset-dialog-body">
              <p>将删除选中的 {dialog.ids.length} 条结果，是否继续？</p>
              <p>
                已保存为候选的做逻辑删除（从候选列表隐藏，文件与任务记录保留）；
                还没保存的只从本次结果区移除，不删除文件、不影响任务记录。
              </p>
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setDialog(null)} disabled={!!busy}>取消</button>
              <button
                className="danger"
                onClick={() => void deleteSelected(dialog.ids)}
                disabled={!!busy}
              >
                {busy === 'deleteBatch' ? '删除中…' : '确认删除'}
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* ---------------- B-22 弹窗：导入外部图片（可记录外部工具名） ---------------- */}
      {importOpen && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label="导入外部图片">
          <div className="asset-dialog asset-confirm-dialog">
            <header className="asset-dialog-head">
              <h2>导入外部图片</h2>
              <Tooltip content="关闭">
                <button className="icon-plain" aria-label="关闭" onClick={() => setImportOpen(false)}>×</button>
              </Tooltip>
            </header>
            <div className="asset-dialog-body">
              <p className="muted">
                导入到 {TYPE_LABEL[current.assetType]}「{assetName}」的「
                {assetKind ? viewKindLabel(viewKind, assetKind) : '未指定'}」视图；
                进入候选，不自动采用、不自动设默认。
              </p>
              <label className="ag-field">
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
              <button className="ghost" onClick={() => setImportOpen(false)} disabled={!!busy}>取消</button>
              <button className="primary" onClick={() => void importExternal()} disabled={!!busy}>
                {busy === 'import' ? '导入中…' : '选择文件并导入'}
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* ---------------- B-17 弹窗：从素材库选择参考图 ---------------- */}
      {libOpen && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label="从素材库选择参考图">
          <div className="asset-dialog ag-library-dialog">
            <header className="asset-dialog-head">
              <h2>从素材库选择参考图</h2>
              <Tooltip content="关闭">
                <button className="icon-plain" aria-label="关闭" onClick={() => setLibOpen(false)}>
                  <Icon name="close" size={16} />
                </button>
              </Tooltip>
            </header>
            <div className="ag-history-filter">
              <input
                className="ag-picker-search"
              placeholder="搜索文件名 / 素材编号"
                value={libQuery}
                onChange={(e) => setLibQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void loadLibrary(libQuery) }}
              />
              <button className="ghost asset-mini" onClick={() => void loadLibrary(libQuery)}>
                搜索
              </button>
              <span className="muted">
                已选 {selectedRefs.length} / {maxRefs}；点一行加入参考图
              </span>
            </div>
            <div className="asset-dialog-body ag-library-body">
              {libState === 'loading' && <p className="asset-empty">正在读取素材库…</p>}
              {libState === 'error' && <p className="ag-warn">素材库读取失败：{libError}</p>}
              {libState === 'ready' && libRows.length === 0 && (
                <p className="asset-empty">没有匹配的图片素材。可以先用「本地导入为参考」。</p>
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
                      ? `文件状态：${row.status}；先修好文件再引用`
                      : selected ? '已经在参考图里' : '加入参考图'}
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
                    <span className="muted">{row.mediaType} · {row.status}{broken ? '（不可用）' : ''}</span>
                    <span className="chip">{selected ? '已加入' : '加入'}</span>
                  </button>
                )
              })}
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setLibOpen(false)}>关闭</button>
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
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label="查看生成参数">
          <div className="asset-dialog asset-info-dialog">
            <header className="asset-dialog-head">
              <h2>生成参数快照</h2>
              <Tooltip content="关闭">
                <button className="icon-plain" aria-label="关闭" onClick={() => setDialog(null)}>
                  <Icon name="close" size={16} />
                </button>
              </Tooltip>
            </header>
            <div className="asset-dialog-body">
              <dl className="asset-kv">
                <dt>任务编号</dt><dd>{zhId(dialog.job.bizId)}</dd>
                <dt>服务商 / 模型</dt><dd>{dialog.job.providerId} / {dialog.job.modelId}</dd>
                <dt>任务状态</dt><dd>{JOB_STATUS_LABEL[dialog.job.status]}</dd>
                <dt>提交时间</dt><dd>{fmtTime(dialog.job.submittedAt ?? dialog.job.createdAt)}</dd>
                <dt>结果编号</dt><dd className="mono">{dialog.result?.bizId ?? '—'}</dd>
                <dt>文件状态</dt><dd>{dialog.result ? FILE_STATUS_LABEL[dialog.result.fileStatus] : '—'}</dd>
                <dt>落盘路径</dt><dd className="mono">{dialog.result?.localPath ?? '—'}</dd>
                <dt>提示词</dt>
                <dd className="ag-pre">{String((dialog.job.request ?? {}).prompt ?? '（无快照）')}</dd>
                <dt>参数</dt>
                <dd className="ag-pre">{JSON.stringify(snapshotOf(dialog.job), null, 2)}</dd>
              </dl>
            </div>
            <footer className="asset-dialog-foot">
              <button
                className="ghost"
                onClick={() => void copyPrompt(String((dialog.job.request ?? {}).prompt ?? ''), '已复制当时的提示词')}
              >
                复制当时的提示词
              </button>
              <button className="ghost" onClick={() => setDialog(null)}>关闭</button>
            </footer>
          </div>
        </div>
      )}

      {/* ---------------- 弹窗：生成历史 ---------------- */}
      {historyOpen && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label="生成历史">
          <div className="asset-dialog ag-history-dialog">
            <header className="asset-dialog-head">
              <h2>生成历史 · {assetName}</h2>
              <Tooltip content="关闭">
                <button className="icon-plain" aria-label="关闭" onClick={() => setHistoryOpen(false)}>
                  <Icon name="close" size={16} />
                </button>
              </Tooltip>
            </header>
            <div className="ag-history-filter">
              <label className="ag-field">
                <span>状态筛选</span>
                <select
                  value={historyStatus}
                  onChange={(e) => setHistoryStatus(e.target.value as JobStatus | 'all')}
                >
                  <option value="all">全部状态</option>
                  {(Object.keys(JOB_STATUS_LABEL) as JobStatus[]).map((s) => (
                    <option key={s} value={s}>{JOB_STATUS_LABEL[s]}</option>
                  ))}
                </select>
              </label>
              <span className="muted">共 {historyJobs.length} 条（按本资产筛选）</span>
            </div>
            <div className="asset-dialog-body ag-history-body">
              {historyJobs.length === 0 && <p className="asset-empty">该资产还没有符合筛选的生成记录。</p>}
              {historyJobs.map((j) => (
                <div className={`ag-history-row${activeJobId === j.bizId ? ' on' : ''}`} key={j.bizId}>
                  <div className="ag-history-main">
                            <span>{zhId(j.bizId)}</span>
                    <span>{assetName}</span>
                    <span className="muted">{fmtTime(j.createdAt)}</span>
                    <span>{j.providerId}</span>
                    <span>{j.modelId}</span>
                    <span className="chip">{JOB_STATUS_LABEL[j.status]}</span>
                    <span className="muted">
                      {String((j.request ?? {}).requestedCount ?? (j.request ?? {}).n ?? 1)} 张
                      {typeof (j.request ?? {}).batchGroupId === 'string'
                        ? ` · 批次 ${String((j.request ?? {}).batchGroupId)}`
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
                      查看当时提示词 / 参数
                    </button>
                    <button
                      className="ghost asset-mini"
                      disabled={!onOpenTask}
                      title={onOpenTask ? '到任务中心定位这条任务' : '当前入口不可用'}
                      onClick={() => { setHistoryOpen(false); onOpenTask?.(j.bizId) }}
                    >
                      查看详情
                    </button>
                    <button
                      className="ghost asset-mini"
                      disabled={!!busy}
                      onClick={() => { setHistoryOpen(false); void regenerate(j) }}
                    >
                      按这条重新生成
                    </button>
                  </div>
                  <p className="ag-history-prompt">{String((j.request ?? {}).prompt ?? '（无提示词快照）')}</p>
                </div>
              ))}
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setHistoryOpen(false)}>关闭</button>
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
          <div className="asset-overlay" role="dialog" aria-modal="true" aria-label="更换资产">
            <div className="asset-dialog ag-picker-dialog">
              <header className="asset-dialog-head">
                <h2>更换资产</h2>
                <Tooltip content="关闭">
                  <button className="icon-plain" aria-label="关闭" onClick={() => setPicker(null)}>
                    <Icon name="close" size={16} />
                  </button>
                </Tooltip>
              </header>
              <div className="asset-dialog-body">
                <p className="muted ag-picker-hint">
                  只切换本页的生成对象；不会修改全局默认模型，也不会写资产资料。
                </p>
                <div className="ag-picker-tabs">
                  {(['character', 'scene', 'prop'] as const).map((t) => (
                    <button
                      key={t}
                      className={`asset-filter${picker.type === t ? ' on' : ''}`}
                      onClick={() => setPicker({ ...picker, type: t })}
                    >
                      {TYPE_LABEL[t]}
                    </button>
                  ))}
                </div>
                <input
                  className="ag-picker-search"
                  placeholder="搜索名称 / 编号 / 描述"
                  value={picker.query}
                  onChange={(e) => setPicker({ ...picker, query: e.target.value })}
                />
                {picker.state === 'loading' && <p className="asset-empty">正在读取资产…</p>}
                {picker.state === 'error' && (
                  <p className="wb08-bad">读取资产失败：{picker.error}</p>
                )}
                {picker.state === 'ready' && rows.length === 0 && (
                  <p className="asset-empty">没有匹配的{TYPE_LABEL[picker.type]}。</p>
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
                            {a.description ?? '（无描述）'}
                          </span>
                          <span className="chip">{a.status}</span>
                          <span className="muted">采用 {a.adoptedCount} / 共 {a.versionCount}</span>
                          {isCurrent && <span className="chip c-ok">当前</span>}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
              <footer className="asset-dialog-foot">
                <button className="ghost" onClick={() => setPicker(null)}>关闭</button>
              </footer>
            </div>
          </div>
        )
      })()}

      {/* ---------------- 弹窗：切换前确认提示词（B-05） ---------------- */}
      {pendingSwitch && (
        <div className="asset-overlay" role="dialog" aria-modal="true" aria-label="更换资产前确认提示词">
          <div className="asset-dialog ag-switch-dialog">
            <header className="asset-dialog-head">
              <h2>当前提示词已手动修改</h2>
              <Tooltip content="关闭">
                <button className="icon-plain" aria-label="关闭" onClick={() => setPendingSwitch(null)}>
                  <Icon name="close" size={16} />
                </button>
              </Tooltip>
            </header>
            <div className="asset-dialog-body">
              <p>
                切换到{TYPE_LABEL[pendingSwitch.assetType]}「{pendingSwitch.name}」后，
                当前提示词要保留还是按新资产重新生成？
              </p>
              <dl className="asset-kv">
                <dt>当前资产</dt>
              <dd>{current.assetName}（{zhId(current.assetBizId)}）</dd>
                <dt>目标资产</dt>
              <dd>{pendingSwitch.name}（{zhId(pendingSwitch.assetBizId)}）</dd>
              </dl>
              <p className="muted">
                「保留提示词」只保留文本；资产详情、已有候选与任务列表仍会切到新资产重建。
              </p>
            </div>
            <footer className="asset-dialog-foot">
              <button className="ghost" onClick={() => setPendingSwitch(null)}>取消切换</button>
              <button className="ghost" onClick={() => applyAssetSwitch(pendingSwitch, false)}>
                放弃修改并重建
              </button>
              <button className="primary" onClick={() => applyAssetSwitch(pendingSwitch, true)}>
                保留提示词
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
    <div className="asset-overlay" role="dialog" aria-modal="true" aria-label="图片大图预览">
      <div className="asset-preview-dialog">
        <header className="asset-dialog-head">
          <h2>
            图片预览
            <span className="mono asset-preview-ver">{title}</span>
            {versionBizId && <span className="chip chip-accent">{versionBizId}</span>}
          </h2>
          <Tooltip content="关闭">
            <button className="icon-plain" aria-label="关闭" onClick={onClose}>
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
              ? <span className="asset-thumb-fail">图片文件无法读取</span>
              : <span className="asset-thumb-ph">加载中…</span>}
          {original.error && (
            <div className="asset-original-error" role="alert">
              原图加载失败：{original.error}
            </div>
          )}
        </div>
        <footer className="asset-preview-foot">
          <div className="row-actions">
            <button
              className="ghost"
              disabled={original.loading}
              title="从主进程读取原始图片（不走缩略图；单张最大 30MB）"
              onClick={() => original.load()}
            >
              {original.loading
                ? '正在加载原图…'
                : original.error
                  ? '重试查看原图'
                  : original.src
                    ? '原图已加载'
                    : '查看原图'}
            </button>
          </div>
          <div className="muted">{relPath || '—'}（按比例缩放，不拉伸）</div>
        </footer>
      </div>
    </div>
  )
}
