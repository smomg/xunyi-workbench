import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
    AssetSummary,
    AssetPendingResult,
  AssetType,
  AssetVersionRow,
  AssetImportPreviewItem,
  WorkbenchAdoptedImageRow,
  WorkbenchAssetRefPick,
  WorkbenchDeleteInfo,
  WorkbenchImageParams,
  WorkbenchImportPreview,
  WorkbenchImportReport,
  WorkbenchShotDetail,
  WorkbenchShotFields,
  WorkbenchShotRef,
  WorkbenchTree,
  WorkbenchTreeEpisode,
    WorkbenchTreeScene,
    WorkbenchTreeShot,
    VideoGenResultRow,
    WorkbenchVideoContext,
    WorkbenchVideoEntry,
    WorkbenchVideoRow,
    VideoImportResult,
  } from '@shared/ipc-contract'
  import {
    findShotPrompt,
    resolveShotImagePromptDraft,
    withNoWatermark,
  } from '@shared/prompt-draft'
  import { defaultViewKind, viewKindTagLabel } from '@shared/view-kind'
  import { zhId } from '@shared/display-id'
  import ShotGenModal from './ShotGenModal'
  import VideoGenModal from './VideoGenModal'
  import { JOB_STATUS_LABEL, MEDIA_FILE_STATUS_LABEL } from '@shared/status'
import { DURATION_MISSING_LABEL, isShotDurationMissing } from '@shared/shot-rules'
import { useProject } from './project-context'
import { useUnsavedChanges } from './unsaved'
import {
  Button,
  Dialog,
  EmptyState,
  ErrorBlock,
  Skeleton,
    Tooltip,
    autoCollapseByPriority,
    clampPanelWidth,
    defaultPanelWidth,
    readPanelWidth,
    savePanelWidth,
    type PanelSpec,
  } from './ui'
  import {
    COMPARE_LIMIT,
    buildAssetPreviewItems,
    canStartCompare,
    pendingPreviewKey,
    pruneComparePick,
    resolvePreviewIndex,
    toggleComparePick,
    versionPreviewKey,
    type AssetPreviewItem,
  } from './asset-preview'
  import { AssetCompareDialog, AssetPreviewModal } from './AssetPanel'
  import './workbench-panel.css'

/**
 * UI-08 分镜工作台（V1.0，界面设计讨论9.txt）。
 *
 * 三栏：
 *   左 320（220–420，可折叠；与资产工作台共用宽度）分集 → 场次 → 镜头 结构树
 *   中 自适应（min 420）镜头信息栏 52 / 预览 / 图片候选区 180 / 上一个下一个
 *   右 360（320–460，可折叠）镜头信息 / 资产引用 两个标签
 *
 * 数据来自 `workbench.*`（doc_* 表）；图片候选复用 asset_type='shot' 的版本，
 * 采用 / 撤销采用 / 当前使用图片见 R-027 / R-033；生成结果显式保存（R-026）。
 */

const SHOT_SIZES = ['远景', '大远景', '全景', '中全景', '中景', '中近景', '近景', '特写', '大特写', '空镜']
const CAMERA_ANGLES = ['平视', '俯视', '仰视', '斜视']
const CAMERA_MOVEMENTS = ['固定', '推进', '拉远', '横移', '跟拍', '摇镜', '环绕']

/**
 * A-01 面板宽度规格：左与资产工作台共用 320（220–420），右 360（320–460），可折叠。
 * 拖动 / 持久化 / 恢复默认都按这里，不在各处写死。
 */
/** 与资产工作台 LEFT_SPEC 一致：左侧列表宽度保持一致 */
const WB_LEFT_SPEC: PanelSpec = { min: 220, max: 420, def: 320 }
/** 与资产工作台共用同一个左侧宽度键，切页后宽度保持一致 */
const WB_LEFT_WIDTH_KEY = 'wb.ui06.left'
const WB_RIGHT_SPEC: PanelSpec = { min: 320, max: 460, def: 360 }

function defaultLeftWidth(viewportW: number): number {
  return defaultPanelWidth(WB_LEFT_SPEC, viewportW < 1360, 280)
}

function defaultRightWidth(viewportW: number): number {
  return viewportW < 1440 ? 320 : 360
}

const IMAGE_TABS: { key: 'all' | 'candidate' | 'adopted'; label: string }[] = [
  { key: 'all', label: '全部首帧' },
  { key: 'candidate', label: '首帧候选' },
  { key: 'adopted', label: '已采用首帧' },
]

type ImageTab = 'all' | 'candidate' | 'adopted'
type RightTab = 'info' | 'refs'
type Kind = 'episode' | 'scene' | 'shot'
type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error'

interface Persisted {
  leftWidth: number
  rightWidth: number
  leftCollapsed: boolean
  rightCollapsed: boolean
  expandedEpisodes: string[]
  expandedScenes: string[]
  selectedShotId: string | null
  imageTab: ImageTab
  rightTab: RightTab
}

interface DialogField {
  label: string
  value: string
  number?: boolean
}

interface FormDialog {
  kind: 'episode-create' | 'episode-rename' | 'scene-create' | 'scene-rename' | 'shot-create' | 'shot-rename'
  title: string
  fields: DialogField[]
  /** 打开弹窗时的初始字段值：用于判断用户是否真的改过（重命名预填值不算 dirty） */
  initialValues?: string[]
  bizId?: string
  episodeId?: string
  sceneId?: string
  hint?: string
  width: number
  height: number
}

interface MoveDialog {
  kind: 'shot' | 'scene'
  bizId: string
  label: string
  currentId: string
  targetId: string
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function pad3(n: number): string {
  return String(n).padStart(3, '0')
}

function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function clock(): string {
  return new Date().toLocaleTimeString()
}

function storageKey(root: string): string {
  return `dsh.ui08.${root}`
}

function readPersisted(root: string): Persisted | null {
  try {
    const raw = localStorage.getItem(storageKey(root))
    if (!raw) return null
    const v = JSON.parse(raw) as Partial<Persisted>
    if (!v || typeof v !== 'object') return null
    return {
        leftWidth: Number(v.leftWidth) || 320,
      rightWidth: Number(v.rightWidth) || 360,
      leftCollapsed: v.leftCollapsed === true,
      rightCollapsed: v.rightCollapsed === true,
      expandedEpisodes: Array.isArray(v.expandedEpisodes) ? v.expandedEpisodes.map(String) : [],
      expandedScenes: Array.isArray(v.expandedScenes) ? v.expandedScenes.map(String) : [],
      selectedShotId: v.selectedShotId ? String(v.selectedShotId) : null,
      imageTab: v.imageTab === 'candidate' || v.imageTab === 'adopted' ? v.imageTab : 'all',
      rightTab: v.rightTab === 'refs' ? 'refs' : 'info',
    }
  } catch {
    return null
  }
}

function sceneLabelOf(scene: WorkbenchTreeScene): string {
  return scene.sceneNumber === null ? '未编号场次' : `第${pad2(scene.sceneNumber)}场`
}

function episodeLabelOf(episode: WorkbenchTreeEpisode): string {
  return `第${pad2(episode.episodeNumber)}集`
}

function shotLabelOf(episode: WorkbenchTreeEpisode, shot: WorkbenchTreeShot): string {
  return `${pad2(episode.episodeNumber)}-${pad3(shot.shotNumber)}`
}

interface ShotLocation {
  episode: WorkbenchTreeEpisode
  scene: WorkbenchTreeScene
  shot: WorkbenchTreeShot
}

function locateShot(tree: WorkbenchTree, shotId: string): ShotLocation | null {
  for (const episode of tree.episodes) {
    for (const scene of episode.scenes) {
      const shot = scene.shots.find((s) => s.shotBizId === shotId)
      if (shot) return { episode, scene, shot }
    }
  }
  return null
}

function fieldsOf(detail: WorkbenchShotDetail): WorkbenchShotFields {
  return {
    shotNumber: detail.shot.shotNumber,
    sceneOccurrenceBizId: detail.shot.sceneOccurrenceBizId,
    shotSize: detail.shot.shotSize,
    cameraAngle: detail.shot.cameraAngle,
    cameraMovement: detail.shot.cameraMovement,
    description: detail.shot.description,
    dialogue: detail.shot.dialogue,
    narration: detail.shot.narration,
    soundNote: detail.shot.soundNote,
    duration: detail.shot.duration,
    // 硬约束 3（E-06）：单镜音色覆盖原样进表单；null = 用角色默认
    voice: detail.shot.voice?.override ?? null,
  }
}

function optionList(values: readonly string[], current: string | null): string[] {
  const set = new Set(values)
  if (current) set.add(current)
  return [...set]
}

function typeLabel(t: AssetType): string {
  return t === 'character' ? '角色' : t === 'scene' ? '场景' : t === 'prop' ? '道具' : '镜头'
}

/** 左侧镜头行的图片状态文字色调（UI-08 §16.2：颜色必须同时有文字，不单独用颜色表达） */
function imageStatusTone(status: string): string {
  if (status === '已采用') return 'wb08-st-ok'
  if (status === '生成失败') return 'wb08-st-bad'
  if (status === '生成中' || status === '有候选') return 'wb08-st-run'
  return ''
}

/** 左侧镜头行的视频任务文字色调（UI-08 §4.5 + §16.2） */
function videoStatusTone(status: string): string {
  if (status === '已完成') return 'wb08-st-ok'
  if (status === '生成失败') return 'wb08-st-bad'
  if (status === '状态未知') return 'wb08-st-warn'
  if (status === '待提交' || status === '提交中' || status === '排队中' || status === '生成中') {
    return 'wb08-st-run'
  }
  return ''
}

/** 资产引用卡的选择键：同一资产在不同 kind 下不会撞键（B-02） */
  function refKey(kind: AssetType, assetBizId: string): string {
    return `${kind}:${assetBizId}`
  }

  type BatchPromptSource = 'manual' | 'shot_image' | 'description' | 'dialogue' | 'empty'
  /** 分集 / 场次下拉的「全部」哨兵值；与真实业务 ID、未分场空串都不同。 */
  const WB08_ALL_SCOPE = '__all__'

  /**
   * 批量首帧提示词与后台 promptFor 同口径：
   * 手动覆盖 → 导入的 shot_image → 镜头描述/台词（补无水印要求）。
   * 空字符串视为未覆盖，回到自动提示词。
   */
  function batchPromptBaseOf(
    d: WorkbenchShotDetail,
    manual?: string,
  ): { text: string; source: BatchPromptSource } {
    const manualText = String(manual ?? '').trim()
    if (manualText) return { text: manualText, source: 'manual' }
    const imported = findShotPrompt(d.prompts, 'shot_image')?.content?.trim()
      || d.prompts.find((p) => p.promptType === 'image' && String(p.content ?? '').trim())?.content?.trim()
      || ''
    if (imported) return { text: imported, source: 'shot_image' }
    const description = String(d.shot.description ?? '').trim()
    if (description) return { text: withNoWatermark(description), source: 'description' }
    const dialogue = String(d.shot.dialogue ?? '').trim()
    if (dialogue) return { text: withNoWatermark(dialogue), source: 'dialogue' }
    return { text: '', source: 'empty' }
  }

  /** 批量后台在基础提示词后补上的参考资产行（与实际发送一致）。 */
  function batchPromptFinalOf(d: WorkbenchShotDetail, manual?: string): string {
    const base = batchPromptBaseOf(d, manual).text
    if (!base) return ''
    const names = [...d.characters, ...d.scenes, ...d.props].map((r) => r.name).filter(Boolean)
    return names.length > 0 && !base.includes('参考资产：')
      ? `${base}\n参考资产：${names.join('、')}`
      : base
  }

/** 版本号显示（V003）；没有持久化版本号时退回版本 ID */
function versionTag(versionNo: number | null | undefined, bizId: string): string {
  const n = Number(versionNo ?? 0)
  return n > 0 ? `V${String(n).padStart(3, '0')}` : bizId
}

export default function WorkbenchPanel({
  focus,
  onOpenAsset,
    onOpenVideoGen: _onOpenVideoGen,
}: {
  focus?: { shotBizId: string; episodeBizId: string | null; token: number } | null
  onOpenAsset?: (assetType: AssetType, assetBizId: string) => void
  onOpenTasks?: () => void
  onOpenVideoGen?: (context: WorkbenchVideoContext) => void
} = {}): React.JSX.Element {
  const { root } = useProject()
  const r = root.trim()

  const [tree, setTree] = useState<WorkbenchTree>({ episodes: [] })
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

    const [episodeId, setEpisodeId] = useState('')
    const [sceneId, setSceneId] = useState('')
      const [filterEpisodeId, setFilterEpisodeId] = useState(WB08_ALL_SCOPE)
      const [filterSceneId, setFilterSceneId] = useState(WB08_ALL_SCOPE)
      const [failedOnly, setFailedOnly] = useState(false)
  const [shotId, setShotId] = useState<string | null>(null)
  const [detail, setDetail] = useState<WorkbenchShotDetail | null>(null)

  const [form, setForm] = useState<WorkbenchShotFields>({})
  const [dirty, setDirty] = useState(false)
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [saveMsg, setSaveMsg] = useState('')

  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [expandedEpisodes, setExpandedEpisodes] = useState<Set<string>>(new Set())
  const [expandedScenes, setExpandedScenes] = useState<Set<string>>(new Set())

  const [leftWidth, setLeftWidth] = useState(() => (
    typeof window === 'undefined'
      ? WB_LEFT_SPEC.def
      : readPanelWidth(localStorage, WB_LEFT_WIDTH_KEY, WB_LEFT_SPEC, defaultLeftWidth(window.innerWidth))
  ))
  const [rightWidth, setRightWidth] = useState(360)
  const [leftCollapsed, setLeftCollapsed] = useState(false)
  const [rightCollapsed, setRightCollapsed] = useState(true)

  // 左侧宽度与资产工作台共用一个键：任一页面拖动后，切到另一页保持相同宽度。
  useEffect(() => {
    savePanelWidth(localStorage, WB_LEFT_WIDTH_KEY, leftWidth, WB_LEFT_SPEC)
  }, [leftWidth])

  const [imageTab, setImageTab] = useState<ImageTab>('all')
  const [rightTab, setRightTab] = useState<RightTab>('info')

  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [thumbTried, setThumbTried] = useState<Record<string, true>>({})
  const [assets, setAssets] = useState<AssetSummary[]>([])

  // ---- 资产引用卡：展开 / 选择该资产的已采用首帧版本（B-02） ----
  /** key = `${kind}:${assetBizId}` → 该资产全部首帧版本（含视图/版本号） */
  const [refImages, setRefImages] = useState<Record<string, AssetVersionRow[]>>({})
  /** 正在读版本列表的 key（null = 没有在读取） */
  const [refImagesBusy, setRefImagesBusy] = useState<string | null>(null)
  const [refOpen, setRefOpen] = useState<Record<string, true>>({})
  /** key → 用户显式选择的资产图片版本 ID（'' 未选 = 用默认并记录默认版本） */
  const [refPicks, setRefPicks] = useState<Record<string, string>>({})
  const [refError, setRefError] = useState<string | null>(null)

  const [dialog, setDialog] = useState<FormDialog | null>(null)
  const [moveDialog, setMoveDialog] = useState<MoveDialog | null>(null)
  const [delInfo, setDelInfo] = useState<WorkbenchDeleteInfo | null>(null)
  const [delBusy, setDelBusy] = useState(false)
  const [switchTarget, setSwitchTarget] = useState<string | null>(null)

    const [epMenu, setEpMenu] = useState<string | null>(null)
    const [sceneMenu, setSceneMenu] = useState<string | null>(null)
    const [shotMenu, setShotMenu] = useState<string | null>(null)
    const [imageMenu, setImageMenu] = useState<string | null>(null)
  const [picker, setPicker] = useState<{
    kind: AssetType
    filter: AssetType
    search: string
    selected: string[]
  } | null>(null)

  /**
   * B-27 完整入口（UI-08 §6.2 / §10.6）：生成前缺资产时，除了「关联已有资产」，
   * 还要能直接「新建资产并关联」——不离开生成工作区、不丢提示词。
   */
    /** 首帧图片大图预览（待保存结果 + 已保存版本，与资产工作台同一套查看/对比组件） */
    const [imagePreview, setImagePreview] = useState<{ key: string; index: number } | null>(null)
    const [compareMode, setCompareMode] = useState(false)
    const [comparePick, setComparePick] = useState<string[]>([])
    const [compareOpen, setCompareOpen] = useState<string[] | null>(null)
  const [pendingPreview, setPendingPreview] = useState<{ relPath: string; title: string } | null>(null)
  const [paramsModal, setParamsModal] = useState<{
    version: AssetVersionRow
    loading: boolean
    data: WorkbenchImageParams | null
    error: string | null
  } | null>(null)

  const [gen, setGen] = useState<{
  /** 打开首帧生成弹窗时的镜头；切换镜头后旧弹窗不再对应当前镜头 */
    shotBizId: string
    /** 镜头标签（第01集 / 01-003），工作区标题显示用；返回时据此保持上下文 */
    shotLabel: string
      initialPrompt: string
      autoPrompt: string
    } | null>(null)

    const [videoGenOpen, setVideoGenOpen] = useState<{ shotBizId: string; shotLabel: string } | null>(null)
    const [videoResults, setVideoResults] = useState<VideoGenResultRow[]>([])
    const [videoPreview, setVideoPreview] = useState<{ relPath: string; title: string } | null>(null)
    const [videoPreviewUrl, setVideoPreviewUrl] = useState<string | null>(null)
    const [videoPreviewError, setVideoPreviewError] = useState<string | null>(null)
  /** B-23：当前镜头进行中的视频任务（有值时视频入口禁用） */
    const [videoRunning, setVideoRunning] = useState<WorkbenchVideoEntry['runningJob']>(null)

    useEffect(() => {
      if (!videoPreview) { setVideoPreviewUrl(null); setVideoPreviewError(null); return }
      let alive = true
      setVideoPreviewUrl(null)
      setVideoPreviewError(null)
      void window.api.query('media.video', { root: r, relPath: videoPreview.relPath })
        .then((res) => { if (alive) setVideoPreviewUrl(res.dataUrl) })
        .catch((e) => { if (alive) setVideoPreviewError(errText(e)) })
      return () => { alive = false }
    }, [r, videoPreview])

  // ---- 多选镜头 + 批量提交（V1 验收清单 D） ----
  const [selectedShots, setSelectedShots] = useState<Set<string>>(new Set())
      const [batch, setBatch] = useState<{ kind: 'image' | 'video'; prompt: string } | null>(null)
      const [batchShotPrompts, setBatchShotPrompts] = useState<Record<string, string>>({})
      /** 分镜批量提示词编辑框：按内容自适应高度（与资产工作台批量同一套交互） */
      const batchShotPromptTextareaRef = useRef<HTMLTextAreaElement>(null)
      const [batchParams, setBatchParams] = useState({
        model: '',
        size: '',
          n: 1,
        duration: 5,
        aspectRatio: '',
      })
      /** 逐镜参数覆盖：空字符串表示沿用批次值 */
      const [batchShotParams, setBatchShotParams] = useState<Record<string, {
        model: string
        size: string
        n: string
        duration: string
        aspectRatio: string
      }>>({})
      /** 方案 B：逐镜显式启用临时参考素材，默认关闭 */
      const [batchUseTempRefs, setBatchUseTempRefs] = useState<Record<string, boolean>>({})
    /** 批量工作区：逐镜详情与关联资产图片版本（按镜头独立） */
    const [batchShotDetails, setBatchShotDetails] = useState<Record<string, WorkbenchShotDetail>>({})
    const [batchRefImages, setBatchRefImages] = useState<Record<string, AssetVersionRow[]>>({})
      const [batchCloseConfirm, setBatchCloseConfirm] = useState(false)
      /** 批量工作区当前聚焦的镜头；左侧勾选在批量期间锁定，只通过队列切换 */
      const [batchFocusShotId, setBatchFocusShotId] = useState<string | null>(null)
      const [batchBusy, setBatchBusy] = useState(false)
      /** 批量工作区内正在为聚焦镜头导入外部视频 */
      const [batchImportBusy, setBatchImportBusy] = useState(false)

    // 批量视频预检：已加载详情的镜头里，哪些还没有「已采用」的首帧。
    // 这些镜头不会进入提交列表；详情未加载 / 读取失败时不做误判，后端仍会兜底跳过。
    const batchVideoMissingIds = useMemo(() => {
      if (!batch || batch.kind !== 'video') return [] as string[]
      return [...selectedShots].filter((id) => {
        const d = batchShotDetails[id]
        if (!d) return false
        return !(d.versions ?? []).some((v) => (
          v.mediaType === 'image' && v.reviewStatus === 'adopted'
        ))
      })
    }, [batch, selectedShots, batchShotDetails])

    // 分镜批量：上方提示词编辑框随内容伸缩，宽度变化时按新换行重算（不出现内部纵向滚动）
    useEffect(() => {
      const el = batchShotPromptTextareaRef.current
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
    }, [batch, batchFocusShotId, batchShotDetails, batchShotPrompts])

  // ---- 参考素材（临时参考，不进入资产库） ----
  const [refPick, setRefPick] = useState<{
    rows: WorkbenchAdoptedImageRow[]
    selected: string[]
    loading: boolean
    error: string | null
    busy: boolean
  } | null>(null)

  const [imp, setImp] = useState<WorkbenchImportPreview | null>(null)
  const [impMode, setImpMode] = useState<'skip' | 'overwrite'>('skip')
  const [impReport, setImpReport] = useState<WorkbenchImportReport | null>(null)
  const [impBusy, setImpBusy] = useState(false)

  /** 镜头图片导入预览（B-04 / UI-08 §7.2）：确认前不写库 */
  const [imgImp, setImgImp] = useState<{
    items: AssetImportPreviewItem[]
    targetLabel: string
  } | null>(null)
  const [imgImpBusy, setImgImpBusy] = useState(false)

  // A-04：镜头编辑（含自动保存前窗口）/ 结构弹窗 / 生成弹窗里的真实草稿
  const formDialogDirty = dialog !== null
    && dialog.fields.some((f, i) => f.value !== (dialog.initialValues?.[i] ?? ''))
  const moveDialogDirty = moveDialog !== null
    && moveDialog.targetId !== ''
    && moveDialog.targetId !== moveDialog.currentId
    const batchDialogDirty = batch !== null && (
      batch.prompt.trim() !== ''
      || Object.entries(batchShotPrompts).some(([id, p]) => {
        const detail = batchShotDetails[id]
        return p.trim() !== '' && p.trim() !== (detail ? batchPromptBaseOf(detail).text : '')
      })
      || batchParams.model.trim() !== ''
      || batchParams.size.trim() !== ''
      || batchParams.n !== 1
      || batchParams.duration !== 5
      || batchParams.aspectRatio.trim() !== ''
      || Object.values(batchShotParams).some((p) => (
        p.model.trim() !== '' || p.size.trim() !== '' || p.n.trim() !== ''
        || p.duration.trim() !== '' || p.aspectRatio.trim() !== ''
      ))
      || Object.values(batchUseTempRefs).some(Boolean)
    )
    const impDialogDirty = imp !== null && impMode !== 'skip'
    const workbenchDirty = dirty || formDialogDirty || moveDialogDirty
      || batchDialogDirty || impDialogDirty
  useUnsavedChanges('workbench', workbenchDirty, '分镜工作台（镜头编辑 / 弹窗草稿）')

  // ---- 自动保存 / 切换镜头用的 ref（定时器里读最新值） ----
  const formRef = useRef<WorkbenchShotFields>({})
  const dirtyRef = useRef(false)
  const selectedRef = useRef<string | null>(null)
  const updatedAtRef = useRef(0)
  const saveTimer = useRef<number | null>(null)
  /** UI-08 §9.3 规则 3：「已保存」只短暂显示，随后回到 idle（不是常驻成功条） */
  const savedTimer = useRef<number | null>(null)
  const saveNowRef = useRef<() => Promise<boolean>>(async () => true)
  const hydratedRef = useRef(false)
  /** 每次输入 +1；保存返回时比对，避免把保存中的新输入误标成已保存 */
  const editSeq = useRef(0)

  const clearSaveTimer = useCallback((): void => {
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current)
      saveTimer.current = null
    }
  }, [])

  const clearSavedTimer = useCallback((): void => {
    if (savedTimer.current !== null) {
      window.clearTimeout(savedTimer.current)
      savedTimer.current = null
    }
  }, [])

  useEffect(() => () => {
    clearSaveTimer()
    clearSavedTimer()
  }, [clearSaveTimer, clearSavedTimer])

  const refreshTreeQuiet = useCallback(async (): Promise<WorkbenchTree | null> => {
    if (!r) return null
    try {
      const t = await window.api.cmd('workbench.tree', { root: r })
      setTree(t)
      return t
    } catch {
      return null
    }
  }, [r])

  const seedForm = useCallback((d: WorkbenchShotDetail): void => {
    const f = fieldsOf(d)
    editSeq.current++
    clearSavedTimer()
    formRef.current = f
    setForm(f)
    updatedAtRef.current = d.shot.updatedAt
    dirtyRef.current = false
    setDirty(false)
    setSaveState('idle')
    setSaveMsg('')
  }, [clearSavedTimer])

  const loadDetail = useCallback(async (id: string): Promise<WorkbenchShotDetail | null> => {
    if (!r) return null
    const d = await window.api.cmd('workbench.shotDetail', { root: r, shotBizId: id })
    setDetail(d)
    seedForm(d)
    return d
  }, [r, seedForm])

  const scheduleSave = useCallback((): void => {
    clearSaveTimer()
    saveTimer.current = window.setTimeout(() => {
      void saveNowRef.current()
    }, 800)
  }, [clearSaveTimer])

  const saveNow = useCallback(async (): Promise<boolean> => {
    const id = selectedRef.current
    if (!r || !id || !dirtyRef.current) return true
    clearSaveTimer()
    setSaveState('saving')
    setSaveMsg('保存中…')
    const seqAtStart = editSeq.current
    try {
      const res = await window.api.cmd('workbench.updateShot', {
        root: r,
        shotBizId: id,
        fields: formRef.current,
        expectedUpdatedAt: updatedAtRef.current,
      })
      updatedAtRef.current = res.updatedAt
      void refreshTreeQuiet()
      // 保存期间又输入了：这次响应只算旧内容落库，新内容继续待保存
      if (editSeq.current !== seqAtStart) {
        setSaveState('dirty')
        setSaveMsg('待保存…')
        scheduleSave()
        return false
      }
      dirtyRef.current = false
      setDirty(false)
      clearSavedTimer()
      setSaveState('saved')
      setSaveMsg(`已保存 ${clock()}`)
      // §9.3：显示短暂的「已保存」，2s 后回到 idle；期间又编辑则保留 dirty
      savedTimer.current = window.setTimeout(() => {
        savedTimer.current = null
        if (!dirtyRef.current) {
          setSaveState('idle')
          setSaveMsg('')
        }
      }, 2000)
      return true
    } catch (e) {
      setSaveState('error')
      setSaveMsg(`保存失败：${errText(e)}`)
      setError(`保存失败：${errText(e)}`)
      return false
    }
  }, [clearSaveTimer, clearSavedTimer, r, refreshTreeQuiet, scheduleSave])

  saveNowRef.current = saveNow

  const flushSave = useCallback(async (): Promise<boolean> => {
    if (!dirtyRef.current) return true
    return saveNowRef.current()
  }, [])

  const setField = useCallback(<K extends keyof WorkbenchShotFields>(key: K, value: WorkbenchShotFields[K]): void => {
    const next = { ...formRef.current, [key]: value }
    formRef.current = next
    editSeq.current++
    clearSavedTimer()
    setForm(next)
    dirtyRef.current = true
    setDirty(true)
    setSaveState('dirty')
    setSaveMsg('待保存…')
    scheduleSave()
  }, [clearSavedTimer, scheduleSave])

  // ---- 工程切换：读持久化 + 载入树 ----
  useEffect(() => {
    let alive = true
    clearSaveTimer()
    formRef.current = {}
    dirtyRef.current = false
    selectedRef.current = null
    setTree({ episodes: [] })
    setDetail(null)
    setShotId(null)
    setEpisodeId('')
    setSceneId('')
    setError(null)
    setNotice(null)
    setAssets([])
    setThumbs({})
    setThumbTried({})
    setDialog(null)
    setMoveDialog(null)
    setDelInfo(null)
    setSwitchTarget(null)
      setImagePreview(null)
      setCompareMode(false)
      setComparePick([])
      setCompareOpen(null)
    setParamsModal(null)
    setGen(null)
      setVideoGenOpen(null)
    setImp(null)
    setImpReport(null)
    setImageTab('all')
    setRightTab('info')
    setSearch('')
    setQuery('')
    setLoadFailed(false)
    hydratedRef.current = false

    if (!r) {
      setLoading(false)
      return () => { alive = false }
    }

    const saved = readPersisted(r)
    const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1440
      const sharedLeft = readPanelWidth(
        localStorage,
        WB_LEFT_WIDTH_KEY,
        WB_LEFT_SPEC,
        defaultLeftWidth(viewportW),
      )
      const nextLeft = clampPanelWidth(sharedLeft, WB_LEFT_SPEC)
    const nextRight = clampPanelWidth(saved?.rightWidth ?? defaultRightWidth(viewportW), WB_RIGHT_SPEC)
    let nextLeftCollapsed = saved?.leftCollapsed ?? false
      // 镜头详情是点击「详情」才展开的覆盖式抽屉，默认收起。
      const nextRightCollapsed = true
      const available = viewportW - 216
      if (!nextLeftCollapsed && nextLeft > available - 420 - 2) {
        nextLeftCollapsed = true
      }
    setLeftWidth(nextLeft)
    setRightWidth(nextRight)
    setLeftCollapsed(nextLeftCollapsed)
    setRightCollapsed(nextRightCollapsed)
    setImageTab(saved?.imageTab ?? 'all')
    setRightTab(saved?.rightTab ?? 'info')

    setLoading(true)
    void (async () => {
      try {
        const t = await window.api.cmd('workbench.tree', { root: r })
          if (!alive) return
          setTree(t)
            setFilterEpisodeId(WB08_ALL_SCOPE)
            setFilterSceneId(WB08_ALL_SCOPE)
            setFailedOnly(false)
        const allEpisodes = t.episodes.map((e) => e.episodeBizId)
        const allScenes = t.episodes.flatMap((e) =>
          e.scenes.filter((s) => s.sceneOccurrenceBizId).map((s) => String(s.sceneOccurrenceBizId)))
        setExpandedEpisodes(new Set(saved?.expandedEpisodes?.length ? saved.expandedEpisodes : allEpisodes))
        setExpandedScenes(new Set(saved?.expandedScenes?.length ? saved.expandedScenes : allScenes))
        const savedShot = saved?.selectedShotId ? locateShot(t, saved.selectedShotId) : null
        const first = savedShot ?? (() => {
          for (const ep of t.episodes) {
            for (const sc of ep.scenes) {
              if (sc.shots[0]) return { episode: ep, scene: sc, shot: sc.shots[0] }
            }
          }
          return null
        })()
        if (first) {
          setEpisodeId(first.episode.episodeBizId)
          setSceneId(first.scene.sceneOccurrenceBizId ?? '')
          setShotId(first.shot.shotBizId)
          selectedRef.current = first.shot.shotBizId
          await loadDetail(first.shot.shotBizId)
        } else {
          setEpisodeId(t.episodes[0]?.episodeBizId ?? '')
          setSceneId(t.episodes[0]?.scenes[0]?.sceneOccurrenceBizId ?? '')
        }
        try {
          const list = await window.api.cmd('asset.list', { root: r })
          if (alive) setAssets(list.filter((a) => a.assetType !== 'shot'))
        } catch {
          if (alive) setAssets([])
        }
      } catch (e) {
        if (alive) {
          setLoadFailed(true)
          setError(errText(e))
        }
      } finally {
        if (alive) {
          setLoading(false)
          hydratedRef.current = true
        }
      }
    })()

    return () => { alive = false }
  }, [r, clearSaveTimer, loadDetail, reloadKey])

  // 从任务中心跳转：定位到指定镜头
  const focusTokenRef = useRef<number | null>(null)
  const [pendingFocus, setPendingFocus] = useState<string | null>(null)
  useEffect(() => {
    if (!focus) return
    if (focusTokenRef.current === focus.token) return
    focusTokenRef.current = focus.token
    setPendingFocus(focus.shotBizId)
  }, [focus])
  useEffect(() => {
    if (!pendingFocus) return
    const loc = locateShot(tree, pendingFocus)
    if (!loc) return
    setPendingFocus(null)
    void (async () => {
      const ok = await flushSave()
      if (!ok) return
      setEpisodeId(loc.episode.episodeBizId)
      setSceneId(loc.scene.sceneOccurrenceBizId ?? '')
      setShotId(loc.shot.shotBizId)
      selectedRef.current = loc.shot.shotBizId
      await loadDetail(loc.shot.shotBizId)
    })()
  }, [pendingFocus, tree, flushSave, loadDetail])

  // B-23：当前镜头进行中的视频任务 —— 视频入口据此显示「生成中」并禁用重复提交。
  // 每 5 秒读一次；任务结束（成功 / 失败 / 取消）后按钮自动恢复。
  useEffect(() => {
    if (!r || !shotId) {
      setVideoRunning(null)
      return
    }
    let alive = true
    const read = async (): Promise<void> => {
      try {
        const entry: WorkbenchVideoEntry = await window.api.query('workbench.videoEntry', {
          root: r, shotBizId: shotId,
        })
        // 内容没变就不换 state：进行中任务对象每次都是新对象，避免无变化也重渲染
        if (alive) setVideoRunning((prev) => (
          JSON.stringify(prev) === JSON.stringify(entry.runningJob) ? prev : entry.runningJob
        ))
      } catch {
        if (alive) setVideoRunning(null)
      }
    }
    void read()
    const timer = window.setInterval(() => { void read() }, 5000)
    return () => { alive = false; window.clearInterval(timer) }
  }, [r, shotId])

  // B-26：窗口变窄时按 UI-08 §2.2 规则 7 自动折叠 —— 先右后左，
  // 中间栏不压到 420 以下；不自动展开（保留用户手动展开状态）。
  useEffect(() => {
    let timer = 0
    const apply = (): void => {
      const next = autoCollapseByPriority({
        viewportWidth: window.innerWidth,
        leftWidth,
        rightWidth,
        leftCollapsed,
        rightCollapsed,
      })
      if (next.rightCollapsed !== rightCollapsed) setRightCollapsed(next.rightCollapsed)
      if (next.leftCollapsed !== leftCollapsed) setLeftCollapsed(next.leftCollapsed)
    }
    const onResize = (): void => {
      window.clearTimeout(timer)
      timer = window.setTimeout(apply, 120)
    }
    window.addEventListener('resize', onResize)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('resize', onResize)
    }
  }, [leftWidth, rightWidth, leftCollapsed, rightCollapsed])

  // 搜索防抖 250ms
  useEffect(() => {
    const t = window.setTimeout(() => setQuery(search.trim()), 250)
    return () => window.clearTimeout(t)
  }, [search])

    // 点外部关闭树菜单
    useEffect(() => {
        if (!epMenu && !sceneMenu && !shotMenu && !imageMenu) return
    const onDown = (e: MouseEvent): void => {
      const el = e.target as HTMLElement | null
        if (el?.closest('.wb08-menu') || el?.closest('.wb08-menu-anchor')
          || el?.closest('.asset-card-menu') || el?.closest('.asset-more')) return
        setEpMenu(null)
        setSceneMenu(null)
          setShotMenu(null)
          setImageMenu(null)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
      }, [epMenu, sceneMenu, shotMenu, imageMenu])

  // 布局持久化
  useEffect(() => {
    if (!r || !hydratedRef.current) return
    const payload: Persisted = {
      leftWidth,
      rightWidth,
      leftCollapsed,
      rightCollapsed,
      expandedEpisodes: [...expandedEpisodes],
      expandedScenes: [...expandedScenes],
      selectedShotId: shotId,
      imageTab,
      rightTab,
    }
    try { localStorage.setItem(storageKey(r), JSON.stringify(payload)) } catch { /* 隐私模式 */ }
  }, [r, leftWidth, rightWidth, leftCollapsed, rightCollapsed, expandedEpisodes, expandedScenes, shotId, imageTab, rightTab])

  // 面板拖动
  const dragRef = useRef<{ side: 'left' | 'right'; startX: number; startW: number } | null>(null)
  useEffect(() => {
    const onMove = (e: PointerEvent): void => {
      const d = dragRef.current
      if (!d) return
      const dx = e.clientX - d.startX
      const workspaceW = Math.max(760, window.innerWidth - 216)
      const maxTotal = workspaceW - 420 - 2
      if (d.side === 'left') {
        const max = Math.min(WB_LEFT_SPEC.max, maxTotal - (rightCollapsed ? 40 : rightWidth))
        setLeftWidth(clampPanelWidth(Math.min(d.startW + dx, max), WB_LEFT_SPEC))
      } else {
        const max = Math.min(WB_RIGHT_SPEC.max, maxTotal - (leftCollapsed ? 40 : leftWidth))
        setRightWidth(clampPanelWidth(Math.min(d.startW - dx, max), WB_RIGHT_SPEC))
      }
    }
    const onUp = (): void => {
      dragRef.current = null
      document.body.classList.remove('wb08-resizing')
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [leftCollapsed, rightCollapsed, leftWidth, rightWidth])

  // 懒加载缩略图：镜头图片 + 资产默认图 + 本次生成结果
  useEffect(() => {
    if (!r) return
    const wanted = new Set<string>()
      for (const v of detail?.versions ?? []) if (v.mediaType === 'image') wanted.add(v.relPath)
      for (const p of detail?.pendingResults ?? []) if (p.localPath) wanted.add(p.localPath)
      for (const ref of detail?.refs ?? []) wanted.add(ref.relPath)
      for (const ref of detail?.autoReferences ?? []) {
        if (ref.image?.relPath) wanted.add(ref.image.relPath)
      }
      for (const d of Object.values(batchShotDetails)) {
        for (const ref of d.autoReferences ?? []) {
          if (ref.image?.relPath) wanted.add(ref.image.relPath)
        }
        for (const v of d.versions ?? []) if (v.mediaType === 'image') wanted.add(v.relPath)
        for (const v of d.videos ?? []) wanted.add(v.relPath)
      }
      for (const list of Object.values(batchRefImages)) {
        for (const v of list) wanted.add(v.relPath)
      }
    for (const a of assets) if (a.defaultVersion) wanted.add(a.defaultVersion.relPath)
    for (const row of refPick?.rows ?? []) wanted.add(row.relPath)
    for (const list of Object.values(refImages)) {
      for (const v of list) wanted.add(v.relPath)
    }
    const todo = [...wanted].filter((p) => !thumbs[p] && !thumbTried[p])
    if (todo.length === 0) return
    let alive = true
    void (async () => {
      const add: Record<string, string> = {}
      for (const relPath of todo) {
        try {
          const res = await window.api.query('media.thumb', { root: r, relPath, width: 640 })
          add[relPath] = res.dataUrl
        } catch {
          // 单张失败不影响其它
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
      }, [r, detail, batchShotDetails, batchRefImages, assets, refPick, refImages, thumbs, thumbTried])

  // ---- 选中 / 切换 ----
  const allShots = useMemo(() => {
    const out: ShotLocation[] = []
    for (const episode of tree.episodes) {
      for (const scene of episode.scenes) {
        for (const shot of scene.shots) out.push({ episode, scene, shot })
      }
    }
    return out
  }, [tree])

  const current = useMemo(
    () => (shotId ? allShots.find((x) => x.shot.shotBizId === shotId) ?? null : null),
    [allShots, shotId],
  )

  const currentEpisode = useMemo(
    () => tree.episodes.find((e) => e.episodeBizId === episodeId) ?? null,
    [tree, episodeId],
  )

  async function openShot(id: string): Promise<void> {
    const loc = locateShot(tree, id)
    if (loc) {
      setEpisodeId(loc.episode.episodeBizId)
      setSceneId(loc.scene.sceneOccurrenceBizId ?? '')
    }
    setShotId(id)
    selectedRef.current = id
    setError(null)
    setNotice(null)
    // B-02：换镜头 = 换一组资产引用，旧的版本选择一律作废
    setRefPicks({})
    setRefOpen({})
    setRefImages({})
    setRefError(null)
    try {
      await loadDetail(id)
    } catch (e) {
      setDetail(null)
      setError(errText(e))
    }
  }

    async function selectShot(id: string): Promise<void> {
      if (id === shotId) return
      const ok = await flushSave()
      if (!ok) {
        setSwitchTarget(id)
        return
      }
      await openShot(id)
    }

    async function openShotDetail(id: string): Promise<void> {
      if (id !== shotId) {
        const ok = await flushSave()
        if (!ok) { setSwitchTarget(id); return }
        await openShot(id)
      }
      setRightTab('info')
      setRightCollapsed(false)
    }

  async function selectEpisode(nextEpisodeId: string): Promise<void> {
    const ok = await flushSave()
    if (!ok) {
      setError('当前镜头还有未保存的修改，保存失败，已停在原镜头')
      return
    }
      const ep = tree.episodes.find((e) => e.episodeBizId === nextEpisodeId) ?? null
      setEpisodeId(nextEpisodeId)
      const sc = ep?.scenes.find((s) => s.sceneOccurrenceBizId !== null) ?? ep?.scenes[0] ?? null
      setSceneId(sc?.sceneOccurrenceBizId ?? '')
      setExpandedEpisodes((prev) => new Set([...prev, nextEpisodeId]))
      if (sc) {
        const scKey = sc.sceneOccurrenceBizId ?? `${nextEpisodeId}:unassigned`
        setExpandedScenes((prev) => new Set([...prev, scKey]))
      }
    if (sc?.shots[0]) await openShot(sc.shots[0].shotBizId)
    else {
      setShotId(null)
      selectedRef.current = null
      setDetail(null)
    }
  }

  async function selectScene(nextSceneId: string): Promise<void> {
    const ok = await flushSave()
    if (!ok) {
      setError('当前镜头还有未保存的修改，保存失败，已停在原镜头')
      return
    }
      setSceneId(nextSceneId)
      const sc = currentEpisode?.scenes.find((s) => (s.sceneOccurrenceBizId ?? '') === nextSceneId) ?? null
      if (episodeId) setExpandedEpisodes((prev) => new Set([...prev, episodeId]))
      if (sc) {
        const scKey = sc.sceneOccurrenceBizId ?? `${episodeId}:unassigned`
        setExpandedScenes((prev) => new Set([...prev, scKey]))
      }
    if (sc?.shots[0]) await openShot(sc.shots[0].shotBizId)
    else {
      setShotId(null)
      selectedRef.current = null
      setDetail(null)
    }
  }

  // ---- 结构操作 ----
  function openEpisodeCreate(): void {
    setDialog({
      kind: 'episode-create',
      title: '创建分集',
      width: 480,
      height: 280,
      fields: [
        { label: '分集名称', value: '' },
        { label: '分集编号（留空自动生成）', value: '', number: true },
      ],
    })
  }

  function openSceneCreate(epId: string): void {
    if (!epId) { setNotice('先创建分集'); return }
    setDialog({
      kind: 'scene-create',
      title: '创建场次',
      width: 480,
      // UI-08 §13.3：创建场次弹窗 480×300（所属分集 + 名称 + 编号）
      height: 300,
      episodeId: epId,
      fields: [
        { label: '场次名称', value: '' },
        { label: '场次编号（留空自动生成）', value: '', number: true },
      ],
    })
  }

  function openShotCreate(epId: string, scId: string): void {
    if (!epId || !scId) { setNotice('先创建分集和场次'); return }
    setDialog({
      kind: 'shot-create',
      title: '添加镜头',
      width: 480,
      height: 260,
      episodeId: epId,
      sceneId: scId,
      hint: '在当前场次末尾创建空白镜头；编号留空时由系统生成。',
      fields: [{ label: '镜头编号（留空自动生成）', value: '', number: true }],
    })
  }

  function openRename(kind: Kind, bizId: string, value: string): void {
    if (kind === 'episode') {
      setDialog({
        kind: 'episode-rename', title: '重命名分集', width: 480, height: 260, bizId,
        fields: [{ label: '分集名称', value }],
        initialValues: [value],
      })
    } else if (kind === 'scene') {
      setDialog({
        kind: 'scene-rename', title: '重命名场次', width: 480, height: 260, bizId,
        fields: [{ label: '场次名称', value }],
        initialValues: [value],
      })
    } else {
      setDialog({
        kind: 'shot-rename', title: '修改镜头编号', width: 480, height: 240, bizId,
        fields: [{ label: '镜头编号', value, number: true }],
        initialValues: [value],
      })
    }
  }

  async function submitDialog(): Promise<void> {
    if (!dialog || !r) return
    // B-24：创建场次必须明确所属分集（弹窗里可改），不允许空值静默落到别的分集
    if (dialog.kind === 'scene-create' && !String(dialog.episodeId ?? '').trim()) {
      setError('请选择场次所属分集')
      return
    }
    const vals = dialog.fields.map((f) => f.value.trim())
    setBusy('dialog')
    setError(null)
    setNotice(null)
    try {
      if (dialog.kind === 'episode-create') {
        const res = await window.api.cmd('workbench.createEpisode', {
          root: r,
          ...(vals[0] ? { title: vals[0] } : {}),
          ...(vals[1] ? { episodeNumber: Number(vals[1]) } : {}),
        })
        const t = await refreshTreeQuiet()
        setDialog(null)
        setEpisodeId(res.episodeBizId)
        setSceneId('')
        setShotId(null)
        selectedRef.current = null
        setDetail(null)
        if (t) setExpandedEpisodes((prev) => new Set([...prev, res.episodeBizId]))
        setNotice('分集已创建')
      } else if (dialog.kind === 'episode-rename') {
        await window.api.cmd('workbench.renameEpisode', {
          root: r, episodeBizId: String(dialog.bizId), title: vals[0],
        })
        await refreshTreeQuiet()
        setDialog(null)
        setNotice('分集已重命名')
      } else if (dialog.kind === 'scene-create') {
        const res = await window.api.cmd('workbench.createScene', {
          root: r,
          episodeBizId: String(dialog.episodeId),
          ...(vals[0] ? { name: vals[0] } : {}),
          ...(vals[1] ? { sceneNumber: Number(vals[1]) } : {}),
        })
        await refreshTreeQuiet()
        setDialog(null)
        setEpisodeId(String(dialog.episodeId))
        setSceneId(res.sceneOccurrenceBizId)
        setShotId(null)
        selectedRef.current = null
        setDetail(null)
        setExpandedScenes((prev) => new Set([...prev, res.sceneOccurrenceBizId]))
        setNotice('场次已创建')
      } else if (dialog.kind === 'scene-rename') {
        await window.api.cmd('workbench.renameScene', {
          root: r, sceneOccurrenceBizId: String(dialog.bizId), name: vals[0],
        })
        await refreshTreeQuiet()
        setDialog(null)
        setNotice('场次已重命名')
      } else if (dialog.kind === 'shot-create') {
        const res = await window.api.cmd('workbench.createShot', {
          root: r,
          episodeBizId: String(dialog.episodeId),
          sceneOccurrenceBizId: String(dialog.sceneId),
          ...(vals[0] ? { shotNumber: Number(vals[0]) } : {}),
        })
        const t = await refreshTreeQuiet()
        setDialog(null)
        if (t) {
          const loc = locateShot(t, res.shotBizId)
          if (loc) {
            setEpisodeId(loc.episode.episodeBizId)
            setSceneId(loc.scene.sceneOccurrenceBizId ?? '')
          }
        }
        setShotId(res.shotBizId)
        selectedRef.current = res.shotBizId
        await loadDetail(res.shotBizId)
        setRightTab('info')
        setNotice('镜头已创建并选中')
      } else {
        const res = await window.api.cmd('workbench.renameShot', {
          root: r, shotBizId: String(dialog.bizId), shotNumber: Number(vals[0]),
        })
        updatedAtRef.current = res.updatedAt
        await refreshTreeQuiet()
        if (shotId) await loadDetail(shotId)
        setDialog(null)
        setNotice('镜头编号已更新')
      }
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function reorder(kind: Kind, bizId: string, direction: 'up' | 'down'): Promise<void> {
    if (!r) return
    setBusy('reorder')
    setError(null)
    try {
      if (kind === 'episode') {
        await window.api.cmd('workbench.reorderEpisode', { root: r, episodeBizId: bizId, direction })
      } else if (kind === 'scene') {
        await window.api.cmd('workbench.reorderScene', { root: r, sceneOccurrenceBizId: bizId, direction })
      } else {
        await window.api.cmd('workbench.reorderShot', { root: r, shotBizId: bizId, direction })
      }
      await refreshTreeQuiet()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
      setEpMenu(null)
      setSceneMenu(null)
      setShotMenu(null)
    }
  }

  async function copyShot(bizId: string): Promise<void> {
    if (!r) return
    setBusy('copy')
    setError(null)
    try {
      const res = await window.api.cmd('workbench.copyShot', { root: r, shotBizId: bizId })
      const t = await refreshTreeQuiet()
      setShotMenu(null)
      if (t) {
        const loc = locateShot(t, res.shotBizId)
        if (loc) {
          setEpisodeId(loc.episode.episodeBizId)
          setSceneId(loc.scene.sceneOccurrenceBizId ?? '')
        }
      }
      setShotId(res.shotBizId)
      selectedRef.current = res.shotBizId
      await loadDetail(res.shotBizId)
      setNotice(`已复制镜头为 ${pad3(res.shotNumber)}（不含任务与采用状态）`)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  function openMove(kind: 'shot' | 'scene', bizId: string): void {
    setShotMenu(null)
    setSceneMenu(null)
    if (kind === 'shot') {
      const loc = locateShot(tree, bizId)
      setMoveDialog({
        kind,
        bizId,
        label: loc ? `${episodeLabelOf(loc.episode)} / ${shotLabelOf(loc.episode, loc.shot)}` : bizId,
        currentId: loc?.scene.sceneOccurrenceBizId ?? '',
        targetId: '',
      })
    } else {
      const ep = tree.episodes.find((e) => e.scenes.some((s) => s.sceneOccurrenceBizId === bizId))
      const sc = ep?.scenes.find((s) => s.sceneOccurrenceBizId === bizId)
      setMoveDialog({
        kind,
        bizId,
        label: sc && ep ? `${episodeLabelOf(ep)} / ${sceneLabelOf(sc)}` : bizId,
        currentId: ep?.episodeBizId ?? '',
        targetId: '',
      })
    }
  }

  async function submitMove(): Promise<void> {
    if (!moveDialog || !r || !moveDialog.targetId) return
    setBusy('move')
    setError(null)
    try {
      if (moveDialog.kind === 'shot') {
        await window.api.cmd('workbench.moveShot', {
          root: r,
          shotBizId: moveDialog.bizId,
          sceneOccurrenceBizId: moveDialog.targetId,
        })
      } else {
        await window.api.cmd('workbench.moveScene', {
          root: r,
          sceneOccurrenceBizId: moveDialog.bizId,
          episodeBizId: moveDialog.targetId,
        })
      }
      await refreshTreeQuiet()
      setMoveDialog(null)
      if (moveDialog.kind === 'shot' && shotId === moveDialog.bizId) {
        await loadDetail(moveDialog.bizId)
      }
      setNotice(moveDialog.kind === 'shot' ? '镜头已移动' : '场次已移动')
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function openDelete(kind: Kind, bizId: string): Promise<void> {
    if (!r) return
    setEpMenu(null)
    setSceneMenu(null)
    setShotMenu(null)
    setBusy('delete-info')
    setError(null)
    try {
      const info = await window.api.query('workbench.deleteInfo', { root: r, kind, bizId })
      setDelInfo(info)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function confirmDelete(): Promise<void> {
    if (!delInfo || !r) return
    setDelBusy(true)
    setError(null)
    try {
      if (delInfo.kind === 'shot') {
        await window.api.cmd('workbench.deleteShot', { root: r, shotBizId: delInfo.bizId })
      } else if (delInfo.kind === 'scene') {
        await window.api.cmd('workbench.deleteScene', { root: r, sceneOccurrenceBizId: delInfo.bizId })
      } else {
        await window.api.cmd('workbench.deleteEpisode', { root: r, episodeBizId: delInfo.bizId })
      }
      const t = await refreshTreeQuiet()
      setDelInfo(null)
      const still = t && shotId ? locateShot(t, shotId) : null
      if (!still) {
        dirtyRef.current = false
        setDirty(false)
        setShotId(null)
        selectedRef.current = null
        setDetail(null)
        const first = t?.episodes[0]?.scenes[0]?.shots[0]
        if (first && t) {
          const ep = t.episodes[0]
          setEpisodeId(ep.episodeBizId)
          setSceneId(ep.scenes[0].sceneOccurrenceBizId ?? '')
          setShotId(first.shotBizId)
          selectedRef.current = first.shotBizId
          await loadDetail(first.shotBizId)
        }
      }
      setNotice('已删除（逻辑删除；历史任务与文件保留）')
    } catch (e) {
      setError(errText(e))
    } finally {
      setDelBusy(false)
    }
  }

  // 拖拽排序：同一场次内
  const dragShot = useRef<string | null>(null)
  const [dragOver, setDragOver] = useState<string | null>(null)

  async function dropShot(targetId: string): Promise<void> {
    const from = dragShot.current
    dragShot.current = null
    setDragOver(null)
    if (!from || from === targetId || !r) return
    setBusy('drag')
    try {
      await window.api.cmd('workbench.reorderShot', {
        root: r, shotBizId: from, targetShotBizId: targetId,
      })
      await refreshTreeQuiet()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  // ---- 图片 ----
  const imageVersions = useMemo(
    () => (detail?.versions ?? []).filter((v) => v.mediaType === 'image'),
    [detail],
  )
  const adoptedImages = useMemo(
    () => imageVersions.filter((v) => v.reviewStatus === 'adopted'),
    [imageVersions],
  )
    const shownImages = useMemo(() => {
      if (imageTab === 'candidate') return imageVersions.filter((v) => v.reviewStatus === 'candidate')
      if (imageTab === 'adopted') return imageVersions.filter((v) => v.reviewStatus === 'adopted')
      return imageVersions
    }, [imageVersions, imageTab])
    /** 首帧查看/对比列表：待保存结果在前、已保存版本在后（与资产工作台同一份数据结构）。 */
    const shotPreviewItems = useMemo(
      () => buildAssetPreviewItems(detail?.pendingResults ?? [], imageVersions),
      [detail?.pendingResults, imageVersions],
    )
    const shotPreviewIndex = imagePreview
      ? resolvePreviewIndex(shotPreviewItems, imagePreview.key, imagePreview.index)
      : -1
    const compareItems = useMemo(
      () => (compareOpen ?? [])
        .map((key) => shotPreviewItems.find((item) => item.key === key))
        .filter((item): item is AssetPreviewItem => Boolean(item)),
      [compareOpen, shotPreviewItems],
    )

    // 保存 / 删除 / 切换镜头后列表会变：当前预览按 key 收敛，不存在则关闭。
    useEffect(() => {
      if (!imagePreview) return
      const index = shotPreviewItems.findIndex((item) => item.key === imagePreview.key)
      if (index < 0) {
        setImagePreview(null)
        return
      }
      if (index !== imagePreview.index) setImagePreview({ key: imagePreview.key, index })
    }, [imagePreview, shotPreviewItems])

    // 对比选择跟着列表收敛；不足两张时自动退出对比模式（与资产工作台一致）。
    useEffect(() => {
      if (!compareMode) return
      const valid = pruneComparePick(comparePick, shotPreviewItems.map((item) => item.key))
      if (valid.length !== comparePick.length) setComparePick(valid)
      if (shotPreviewItems.length < COMPARE_LIMIT) {
        setCompareMode(false)
        setComparePick([])
        setCompareOpen(null)
      }
    }, [compareMode, comparePick, shotPreviewItems])

    // 切换镜头时关闭上一镜的预览与对比，避免把 A 镜结果带到 B 镜。
    useEffect(() => {
      setImagePreview(null)
      setCompareMode(false)
      setComparePick([])
      setCompareOpen(null)
    }, [shotId])

  /** 本镜导入的 shot_image 提示词（有则单镜 / 批量都优先用） */

  const currentUse = detail?.currentUseImage ?? null
  const currentUseThumb = currentUse ? thumbs[currentUse.relPath] : undefined

    async function reloadAfterImage(): Promise<void> {
      if (!shotId) return
      await loadDetail(shotId)
      await refreshTreeQuiet()
    }

    function openShotPreview(key: string): void {
      const index = shotPreviewItems.findIndex((item) => item.key === key)
      if (index >= 0) setImagePreview({ key, index })
    }

    function enterCompareMode(): void {
      if (shotPreviewItems.length < COMPARE_LIMIT) {
        setNotice(`至少需要 ${COMPARE_LIMIT} 张可预览图片才能对比`)
        return
      }
      setImagePreview(null)
      setCompareMode(true)
      setComparePick([])
      setCompareOpen(null)
      setError(null)
      setNotice(`对比模式：点击图片选择两张（最多 ${COMPARE_LIMIT} 张），选好后点「开始对比」`)
    }

    function exitCompareMode(): void {
      setCompareMode(false)
      setComparePick([])
      setCompareOpen(null)
      setNotice(null)
    }

    function toggleCompare(key: string): void {
      if (!compareMode) return
      const next = toggleComparePick(comparePick, key, COMPARE_LIMIT)
      if (next.length === comparePick.length && !comparePick.includes(key)) {
        setNotice(`最多选择 ${COMPARE_LIMIT} 张图片`)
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
      setCompareOpen([first, second])
    }

    function startCompareFromPreview(item: AssetPreviewItem): void {
      if (shotPreviewItems.length < COMPARE_LIMIT) {
        setNotice(`至少需要 ${COMPARE_LIMIT} 张可预览图片才能对比`)
        return
      }
      setImagePreview(null)
      setCompareMode(true)
      setComparePick([item.key])
      setCompareOpen(null)
      setNotice('已选 1 张；请在图片上再选 1 张，然后点「开始对比」')
    }

    function closeCompare(): void {
      setCompareOpen(null)
      setCompareMode(false)
      setComparePick([])
    }

      async function imageAction(action: 'adopt' | 'unadopt' | 'current' | 'delete', target: AssetVersionRow): Promise<void> {
      if (!r) return
      if (!(await flushSave())) return
    setBusy(`image:${action}`)
    setError(null)
    setNotice(null)
    try {
      if (action === 'adopt') {
          await window.api.cmd('asset.adopt', { root: r, versionBizId: target.bizId })
        setNotice('已采用')
      } else if (action === 'unadopt') {
          await window.api.cmd('workbench.unadoptImage', { root: r, versionBizId: target.bizId })
        setNotice('已撤销采用（文件保留，历史任务引用不变）')
      } else if (action === 'current') {
        await window.api.cmd('workbench.setCurrentUse', {
            root: r, shotBizId: String(shotId), versionBizId: target.bizId,
        })
        setNotice('已设为当前使用图片')
      } else {
          await window.api.cmd('workbench.deleteImage', { root: r, versionBizId: target.bizId })
        setNotice('图片已逻辑删除（被历史任务引用的图片会被拒绝删除）')
      }
      await reloadAfterImage()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  /**
   * 重新定位镜头首帧候选（B-06 / UI-08 §17.4）：
   * 直接复用素材库 `mediaLibrary.relink` 的领域逻辑（哈希一致 + 事务 + change_log），
   * 更新的是该版本引用的 `doc_media_file`，版本行状态随之恢复。
   */
  async function relinkImage(v: AssetVersionRow, kind: 'image' | 'video' = 'image'): Promise<void> {
    if (!r) return
    const kindLabel = kind === 'video' ? '视频' : '图片'
    setBusy(`relink:${v.bizId}`)
    setError(null)
    setNotice(null)
    try {
      const picked = await window.api.cmd('mediaLibrary.pickFiles', {
        title: `重新定位镜头${kindLabel}`,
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
      setThumbTried((prev) => {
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
      await reloadAfterImage()
    } catch (e) {
      setError(`重新定位失败：${errText(e)}`)
    } finally {
      setBusy(null)
    }
  }

  /**
   * 镜头视频版本操作（外部导入与已保存的生成结果共用）：
   *   adopt   pending_review → adopted（asset.adopt）
   *   reject  pending_review / adopted → rejected（asset.reject；视频的"未采用"，不删文件）
   *   default / undefault  设默认 / 取消默认（仅 adopted 可设默认）
   *   delete  逻辑删除（workbench.deleteVideo；保留文件、任务历史与 result 来源关系）
   */
  async function videoAction(action: 'adopt' | 'reject' | 'default' | 'undefault' | 'delete', target: WorkbenchVideoRow): Promise<void> {
    if (!r) return
    if (!(await flushSave())) return
    setBusy(`video:${action}`)
    setError(null)
    setNotice(null)
    try {
      if (action === 'adopt') {
        await window.api.cmd('asset.adopt', { root: r, versionBizId: target.bizId })
        setNotice('视频已采用')
      } else if (action === 'reject') {
        await window.api.cmd('asset.reject', { root: r, versionBizId: target.bizId })
        setNotice(target.reviewStatus === 'adopted'
          ? '已撤销采用（标为未采用，文件与任务历史保留）'
          : '已标为暂不采用（文件与任务历史保留）')
      } else if (action === 'default') {
        await window.api.cmd('asset.setDefault', { root: r, versionBizId: target.bizId })
        setNotice('已设为默认视频')
      } else if (action === 'undefault') {
        await window.api.cmd('asset.clearDefault', { root: r, versionBizId: target.bizId })
        setNotice('已取消默认视频')
      } else {
        await window.api.cmd('workbench.deleteVideo', { root: r, versionBizId: target.bizId })
        setNotice('视频已逻辑删除（文件与任务历史保留）')
      }
      await reloadAfterImage()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function openParams(v: AssetVersionRow): Promise<void> {
    if (!r) return
    setParamsModal({ version: v, loading: true, data: null, error: null })
    try {
      const data = await window.api.query('workbench.imageParams', {
        root: r, versionBizId: v.bizId,
      })
      setParamsModal({ version: v, loading: false, data, error: null })
    } catch (e) {
      setParamsModal({ version: v, loading: false, data: null, error: errText(e) })
    }
  }

  /**
   * 镜头图片导入（B-04 / UI-08 §7.2）：先选文件 → 预览（缩略图 / 文件名 / 尺寸 / 目标镜头）
   * → 用户确认后才写库。取消 / 关闭预览不产生任何版本。
   */
  async function pickAndPreviewImages(): Promise<void> {
    if (!r || !shotId) return
    if (!(await flushSave())) return
    setBusy('import-preview')
    setError(null)
    setNotice(null)
    try {
      const picked = await window.api.cmd('mediaLibrary.pickFiles', {
        title: '导入镜头图片（可多选）',
        multi: true,
      })
      if (picked.unsupported) {
        setError('当前环境不支持系统文件选择框，请在桌面版导入图片。')
        return
      }
      if (picked.canceled || picked.files.length === 0) {
        setNotice('已取消导入')
        return
      }
      const preview = await window.api.cmd('asset.importPreview', {
        root: r,
        assetType: 'shot',
        assetBizId: shotId,
        files: picked.files,
      })
      const targetLabel = current
        ? shotLabelOf(current.episode, current.shot)
        : String(shotId)
      setImgImp({ items: preview.items, targetLabel })
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function confirmImageImport(): Promise<void> {
    if (!r || !shotId || !imgImp) return
    setImgImpBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await window.api.cmd('asset.importImages', {
        root: r,
        assetType: 'shot',
        assetBizId: shotId,
        files: imgImp.items.map((x) => x.file),
      })
      if (res.canceled) {
        setNotice('已取消导入')
        setImgImp(null)
        return
      }
      const parts = [`导入 ${res.imported} 张`, `跳过 ${res.skipped} 张（内容相同）`]
      if (res.rejected.length > 0) parts.push(`失败 ${res.rejected.length} 个`)
      setNotice(parts.join(' · '))
      if (res.rejected.length > 0) {
        setError(res.rejected.map((x) => `${x.file}：${x.reason}`).join('；'))
      }
      setImgImp(null)
      await reloadAfterImage()
    } catch (e) {
      // 保持预览打开：用户可修正后重试；单个文件的失败仍由 importImages 逐文件返回
      setError(errText(e))
    } finally {
      setImgImpBusy(false)
    }
  }

  /**
   * 导入外部视频到当前镜头（功能设计 9.6 / UI-09）：
   * 点击后弹系统文件选择框（mp4 / mov，可多选），Main 层复制到 media/videos/imported，
   * 建 pending_review 视频版本并写 shot usage —— 等同于把视频放进当前镜头资产；
   * 不建生成任务。导入成功后刷新镜头详情，新版本出现在视频列表并带完整版本操作。
   */
  function reportVideoImportResult(res: VideoImportResult): void {
    const parts = [`导入 ${res.imported} 个视频`]
    if (res.skipped > 0) parts.push(`跳过 ${res.skipped} 个（内容相同）`)
    if (res.rejected.length > 0) parts.push(`失败 ${res.rejected.length} 个`)
    const failedOutcomes = res.files.filter((f) => f.status === 'rejected')
    if (failedOutcomes.length > 0) {
      setNotice(parts.join(' · '))
      setError(failedOutcomes.map((f) => `${f.file}：${f.reason ?? '导入失败'}`).join('；'))
    } else if (res.imported === 0 && res.skipped > 0) {
      setNotice(`没有新增视频：${res.files.filter((f) => f.status === 'skipped')
        .map((f) => `${f.file}（${f.reason ?? '内容相同'}）`).join('；')}`)
    } else {
      setNotice(parts.join(' · '))
    }
  }

  async function importShotVideos(): Promise<void> {
    if (!r || !detail) return
    if (!(await flushSave())) return
    setBusy('import-video')
    setError(null)
    setNotice(null)
    try {
      const res = await window.api.cmd('videoImport.import', {
        root: r,
        episodeBizId: detail.shot.episodeBizId,
        shotBizId: detail.shot.shotBizId,
      })
        if (res.canceled) {
          setNotice('已取消导入视频')
          return
        }
        reportVideoImportResult(res)
        if (res.imported > 0) await reloadAfterImage()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  /**
   * 批量视频工作区：为当前聚焦镜头导入外部视频（mp4 / mov，可多选）。
   * 与单镜「导入视频」走同一个 videoImport.import 领域链（复制文件 + 建待审核视频版本 + shot usage）；
   * 导入成功后刷新该镜头的 batchShotDetails（队列「已有视频」与编辑器状态同步）并同步单镜详情。
   */
  async function importBatchFocusVideo(): Promise<void> {
    if (!r || !batch || batch.kind !== 'video' || batchImportBusy) return
    const focusShot = batchFocusShotId
    const d = focusShot ? batchShotDetails[focusShot] : undefined
    if (!focusShot || !d) {
      setError('镜头详情还没读取完成，请稍后再导入视频')
      return
    }
    setBatchImportBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await window.api.cmd('videoImport.import', {
        root: r,
        episodeBizId: d.shot.episodeBizId,
        shotBizId: focusShot,
      })
      if (res.canceled) {
        setNotice('已取消导入视频')
        return
      }
      reportVideoImportResult(res)
      if (res.imported > 0) {
        const next = await window.api.cmd('workbench.shotDetail', { root: r, shotBizId: focusShot })
        setBatchShotDetails((prev) => ({ ...prev, [focusShot]: next }))
        if (shotId === focusShot) await loadDetail(focusShot)
      }
    } catch (e) {
      setError(errText(e))
    } finally {
      setBatchImportBusy(false)
    }
  }

  /** 没有导入 shot_image 时的回退：按镜头字段现拼 */
  function fallbackImagePrompt(d: WorkbenchShotDetail): string {
    const refs = [
      ...d.characters.map((x) => x.name),
      ...d.scenes.map((x) => x.name),
      ...d.props.map((x) => x.name),
    ]
      return withNoWatermark([
        d.shot.description ?? '',
      d.shot.shotSize ? `景别：${d.shot.shotSize}` : '',
      d.shot.cameraAngle ? `角度：${d.shot.cameraAngle}` : '',
      d.shot.cameraMovement ? `运镜：${d.shot.cameraMovement}` : '',
      refs.length > 0 ? `参考资产：${refs.join('、')}` : '',
      ].filter(Boolean).join('\n'))
  }

  /**
   * 关联 / 新建资产后刷新自动提示词草稿（UI-08 §6.2：读取关联资产后再组织输入）。
   * 只对「自动生成」来源生效；用户手改过（source=manual）不覆盖。
   */
  /** 打开单镜首帧生成弹窗；提交后立即关闭，结果进入待保存首帧。 */
  function openGenerate(): void {
    if (!detail) return
    const resolved = resolveShotImagePromptDraft(detail.prompts, fallbackImagePrompt(detail))
    setGen({
      shotBizId: detail.shot.shotBizId,
      shotLabel: current ? shotLabelOf(current.episode, current.shot) : detail.shot.shotBizId,
      initialPrompt: resolved.draft,
      autoPrompt: fallbackImagePrompt(detail),
    })
  }

  // 切换镜头：旧弹窗属于上一镜，直接关闭
  useEffect(() => {
    if (!gen) return
    if (gen.shotBizId !== shotId) setGen(null)
  }, [gen, shotId])

  // ---- 视频入口 ----
  async function openVideo(): Promise<void> {
    if (!r || !shotId || !detail) return
    setError(null)
    try {
      const entry = await window.api.query('workbench.videoEntry', { root: r, shotBizId: shotId })
      setVideoRunning(entry.runningJob)
      if (entry.runningJob) {
        setError(entry.reason ?? `当前镜头有进行中的视频任务 ${entry.runningJob.jobBizId}，完成或取消后才能再次提交。`)
        return
      }
      if (!entry.enabled) {
        setError(entry.reason ?? '请先为当前镜头准备并采用一张图片。')
        return
      }
      setVideoGenOpen({ shotBizId: shotId, shotLabel: current ? shotLabelOf(current.episode, current.shot) : shotId })
    } catch (e) {
      setError(errText(e))
    }
  }

  async function resolvePendingVideo(resultBizId: string, adopt: boolean): Promise<void> {
    if (!r || !shotId || busy !== null) return
    setBusy(`video-result:${resultBizId}`)
    setError(null)
    setNotice(null)
    try {
      await window.api.cmd('videoGen.saveResult', { root: r, resultBizId })
      if (adopt) await window.api.cmd('videoGen.adoptResult', { root: r, resultBizId })
      setNotice(adopt ? '视频已保存并采用' : '视频已保存到当前镜头')
      await reloadAfterImage()
      const rows = await window.api.query('videoGen.results', { root: r, shotBizId: shotId })
      setVideoResults(rows)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

    // ---- 批量提交（V1 验收清单 D：多选镜头 → 批量出图 / 出视频） ----
      function toggleShotSelected(id: string): void {
      if (batch) return
    setSelectedShots((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

    function openBatch(kind: 'image' | 'video'): void {
      if (!r || selectedShots.size === 0 || batch) return
      setError(null)
      setNotice(null)
      setBatch({ kind, prompt: '' })
      setBatchShotPrompts({})
      setBatchParams({ model: '', size: '', n: 1, duration: 5, aspectRatio: '' })
      setBatchShotParams({})
      setBatchUseTempRefs({})
        setBatchShotDetails({})
        setBatchRefImages({})
        setBatchImportBusy(false)
        setBatchFocusShotId([...selectedShots][0] ?? null)
      setRightCollapsed(true)
      void loadBatchDetails([...selectedShots])
  }

    function closeBatchWorkspace(): void {
      if (batchBusy || batchImportBusy) return
    if (batchDialogDirty) {
      setBatchCloseConfirm(true)
      return
    }
    discardBatchWorkspace()
  }

    function discardBatchWorkspace(): void {
      setBatchCloseConfirm(false)
      setBatchImportBusy(false)
    setBatch(null)
    setBatchShotPrompts({})
    setBatchShotParams({})
    setBatchUseTempRefs({})
    setBatchShotDetails({})
    setBatchRefImages({})
    setBatchFocusShotId(null)
  }

  async function loadBatchDetails(ids: string[]): Promise<void> {
    if (!r) return
    const details: Record<string, WorkbenchShotDetail> = {}
    const images: Record<string, AssetVersionRow[]> = {}
    await Promise.all(ids.map(async (shotBizId) => {
      try {
        const d = await window.api.cmd('workbench.shotDetail', { root: r, shotBizId })
        details[shotBizId] = d
        const refs = [
          ...d.characters.map((x) => ({ kind: 'character' as const, bizId: x.bizId })),
          ...d.scenes.map((x) => ({ kind: 'scene' as const, bizId: x.bizId })),
          ...d.props.map((x) => ({ kind: 'prop' as const, bizId: x.bizId })),
        ]
        await Promise.all(refs.map(async (ref) => {
          try {
            const asset = await window.api.cmd('asset.detail', {
              root: r, assetType: ref.kind, assetBizId: ref.bizId,
            })
            images[refKey(ref.kind, ref.bizId)] = (asset.versions ?? [])
              .filter((v) => v.mediaKind === 'image')
          } catch {
            images[refKey(ref.kind, ref.bizId)] = []
          }
        }))
      } catch {
        details[shotBizId] = null as unknown as WorkbenchShotDetail
      }
    }))
    setBatchShotDetails((prev) => ({ ...prev, ...details }))
    setBatchRefImages((prev) => ({ ...prev, ...images }))
  }

  /** 与资产工作台待保存区一致：把一条已下载的镜头首帧结果保存为候选（不自动采用）。 */
  async function savePendingShotResult(p: AssetPendingResult): Promise<void> {
    const rootNow = r
    if (!rootNow || !shotId) return
    setBusy(`savePending:${p.resultBizId}`)
    setError(null)
    setNotice(null)
    try {
      const saved = await window.api.cmd('media.saveResult', {
        root: rootNow,
        resultBizId: p.resultBizId,
        assetType: 'shot',
        assetBizId: shotId,
      })
      setNotice(saved.reused
        ? `这条首帧结果已经保存过：${saved.versionBizId}（候选，未自动采用）`
        : `已保存为首帧候选 ${saved.versionBizId}（未自动采用、未设为当前使用首帧）`)
      await reloadAfterImage()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  /** 待保存区统一保存：逐条走同一个 media.saveResult，失败不吞掉。 */
  async function saveAllPendingShotResults(): Promise<void> {
    const rootNow = r
    const items = detail?.pendingResults ?? []
    if (!rootNow || !shotId || items.length === 0) return
    setBusy('savePendingAll')
    setError(null)
    setNotice(null)
    let savedCount = 0
    let reusedCount = 0
    const failed: string[] = []
    try {
      for (const p of items) {
        try {
          const res = await window.api.cmd('media.saveResult', {
            root: rootNow,
            resultBizId: p.resultBizId,
            assetType: 'shot',
            assetBizId: shotId,
          })
          if (res.reused) reusedCount += 1
          else savedCount += 1
        } catch (e) {
          failed.push(`${p.resultBizId}：${errText(e)}`)
        }
      }
      const parts = [`已保存 ${savedCount} 张首帧候选`]
      if (reusedCount > 0) parts.push(`${reusedCount} 张之前已保存`)
      if (failed.length > 0) parts.push(`失败 ${failed.length} 条`)
      parts.push('（未自动采用、未设为当前使用首帧）')
      setNotice(parts.join(' · '))
      if (failed.length > 0) setError(failed.join('；'))
      await reloadAfterImage()
    } finally {
      setBusy(null)
    }
  }

    async function submitBatch(): Promise<void> {
      if (!r || !batch || selectedShots.size === 0 || batchImportBusy) return
        const allSelectedIds = [...selectedShots]
        const missingFirstFrameIds = batch.kind === 'video'
          ? allSelectedIds.filter((id) => batchVideoMissingIds.includes(id))
          : []
        // 没有已采用首帧的镜头不进入创建任务请求（即使它仍在选中集合里）
        const submittableIds = allSelectedIds.filter((id) => !missingFirstFrameIds.includes(id))
        if (batch.kind === 'video' && submittableIds.length === 0) {
          setError('选中的镜头都还没有已采用的首帧，未提交任何视频任务。请先为首帧确认采用后再试。')
          return
        }
        setBatchBusy(true)
        setError(null)
        try {
            const shotConfigs: Record<string, {
              prompt?: string
              modelId?: string
            size?: string
            n?: number
            duration?: number
            aspectRatio?: string
            tempRefBizIds?: string[]
          }> = {}
            for (const shotBizId of submittableIds) {
            const cfg: (typeof shotConfigs)[string] = {}
            const prompt = (batchShotPrompts[shotBizId] ?? '').trim()
            if (prompt) cfg.prompt = prompt
            if (batch.kind === 'image' && batchUseTempRefs[shotBizId]) {
              const tempIds = (batchShotDetails[shotBizId]?.refs ?? []).map((x) => x.bizId)
              if (tempIds.length > 0) cfg.tempRefBizIds = tempIds
            }
            const p = batchShotParams[shotBizId]
            if (p) {
              if (p.model.trim()) cfg.modelId = p.model.trim()
              if (p.aspectRatio.trim()) cfg.aspectRatio = p.aspectRatio.trim()
              if (batch.kind === 'image') {
                if (p.size.trim()) cfg.size = p.size.trim()
                if (p.n.trim()) {
                  const n = Number(p.n)
                  if (Number.isInteger(n) && n >= 1 && n <= 8) cfg.n = n
                }
              } else {
                if (p.duration.trim()) {
                  const duration = Number(p.duration)
                  if (Number.isFinite(duration) && duration > 0) cfg.duration = duration
                }
              }
            }
            if (Object.keys(cfg).length > 0) shotConfigs[shotBizId] = cfg
          }
          const res = await window.api.cmd('job.batchCreate', {
          root: r,
          kind: batch.kind,
          shotBizIds: submittableIds,
          ...(batch.kind === 'image' && batch.prompt.trim() ? { prompt: batch.prompt.trim() } : {}),
          ...(Object.keys(shotConfigs).length > 0 ? { shotConfigs } : {}),
          ...(batchParams.model.trim() ? { modelId: batchParams.model.trim() } : {}),
          ...(batch.kind === 'image' && batchParams.size.trim() ? { size: batchParams.size.trim() } : {}),
          ...(batchParams.aspectRatio.trim() ? { aspectRatio: batchParams.aspectRatio.trim() } : {}),
          ...(batch.kind === 'image' ? { n: batchParams.n } : {
            duration: batchParams.duration,
          }),
      })
            setBatch(null)
            setBatchShotPrompts({})
            setBatchShotParams({})
            setBatchUseTempRefs({})
            setBatchFocusShotId(null)
        setSelectedShots(new Set())
        await refreshTreeQuiet()
        const focus = batchFocusShotId ?? null
        if (focus) {
          if (focus === shotId) await loadDetail(focus)
          else await openShot(focus)
        }
          const skipped = res.skipped
            setNotice(
              `已创建 ${res.jobs.length} 个任务（${submittableIds.length} 个镜头）。结果仍是临时结果：`
              + '首帧结果会在对应镜头的「待保存首帧」区自动出现，保存为候选（不自动采用）；'
              + '视频结果请在对应镜头的视频生成页查看和保存。'
              + (skipped.length + missingFirstFrameIds.length > 0
                ? `跳过 ${skipped.length + missingFirstFrameIds.length} 个镜头。`
                : ''),
            )
      } catch (e) {
      setError(errText(e))
    } finally {
      setBatchBusy(false)
    }
  }

    // 后台批量任务执行期间，普通分镜页停留镜头时静默刷新：新下载的首帧结果进入待保存区。
    useEffect(() => {
      if (!r || !shotId || batch !== null || gen !== null) return
      let alive = true
        const quietRefresh = async (): Promise<void> => {
          try {
            const [d, rows] = await Promise.all([
              window.api.cmd('workbench.shotDetail', { root: r, shotBizId: shotId }),
              window.api.query('videoGen.results', { root: r, shotBizId: shotId }),
            ])
            if (alive) {
              // 内容没变就不换 state：后台轮询不为同一份镜头详情 / 结果整页重渲染
              setDetail((prev) => (prev && JSON.stringify(prev) === JSON.stringify(d) ? prev : d))
              setVideoResults((prev) => (JSON.stringify(prev) === JSON.stringify(rows) ? prev : rows))
            }
        } catch { /* 后台刷新失败不打断当前编辑 */ }
      }
      void quietRefresh()
      const timer = window.setInterval(() => { void quietRefresh() }, 4000)
      const onJobs = (): void => { void quietRefresh() }
      window.addEventListener('wb:jobs-changed', onJobs)
      return () => {
        alive = false
        window.clearInterval(timer)
        window.removeEventListener('wb:jobs-changed', onJobs)
      }
    }, [r, shotId, batch, gen])

    // ---- 参考素材（临时参考：不进入资产库） ----
  async function importTempRefs(): Promise<void> {
    if (!r || !shotId) return
    setBusy('temp-ref-import')
    setError(null)
    setNotice(null)
    try {
      const res = await window.api.cmd('workbench.importTempRef', { root: r, shotBizId: shotId })
      if (res.canceled) {
        setNotice('已取消添加参考素材')
        return
      }
      setNotice(`参考素材：新增 ${res.imported} 张 · 跳过 ${res.skipped} 张（内容相同）`)
      if (res.rejected.length > 0) {
        setError(res.rejected.map((x) => `${x.file}：${x.reason}`).join('；'))
      }
      await loadDetail(shotId)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function openRefPicker(): Promise<void> {
    if (!r || !shotId) return
    setRefPick({ rows: [], selected: [], loading: true, error: null, busy: false })
    try {
      const rows = await window.api.query('workbench.adoptedImages', {
        root: r, excludeShotBizId: shotId,
      })
      setRefPick({ rows, selected: [], loading: false, error: null, busy: false })
    } catch (e) {
      setRefPick({ rows: [], selected: [], loading: false, error: errText(e), busy: false })
    }
  }

  async function addPickedRefs(): Promise<void> {
    if (!r || !shotId || !refPick) return
    setRefPick({ ...refPick, busy: true, error: null })
    try {
      for (const versionBizId of refPick.selected) {
        await window.api.cmd('workbench.addShotRef', {
          root: r, shotBizId: shotId, sourceVersionBizId: versionBizId,
        })
      }
      const count = refPick.selected.length
      setRefPick(null)
      setNotice(`已加入 ${count} 张参考素材（只引用其他镜头已采用图，不复制、不建版本）`)
      await loadDetail(shotId)
    } catch (e) {
      setRefPick({ ...refPick, busy: false, error: errText(e) })
    }
  }

  async function removeTempRef(ref: WorkbenchShotRef): Promise<void> {
    if (!r || !shotId) return
    setBusy(`temp-ref-remove:${ref.bizId}`)
    setError(null)
    try {
      await window.api.cmd('workbench.removeShotRef', {
        root: r, shotBizId: shotId, refBizId: ref.bizId,
      })
      setNotice('已移除参考素材（文件保留，历史任务快照不受影响）')
      await loadDetail(shotId)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  // ---- 资产引用 ----
  async function openPicker(kind: AssetType): Promise<void> {
    if (!r || !shotId) return
    try {
      const list = await window.api.cmd('asset.list', { root: r })
      setAssets(list.filter((a) => a.assetType !== 'shot'))
    } catch (e) {
      setError(errText(e))
      return
    }
    setPicker({ kind, filter: kind, search: '', selected: [] })
  }

  async function submitPicker(): Promise<void> {
    if (!r || !shotId || !picker) return
    setBusy('picker')
    setError(null)
    try {
      for (const id of picker.selected) {
        const asset = assets.find((a) => a.assetBizId === id)
        if (!asset) continue
        await window.api.cmd('workbench.addRef', {
          root: r, shotBizId: shotId, kind: asset.assetType, assetBizId: id,
        })
      }
      setPicker(null)
      if (!(await flushSave())) return
        await loadDetail(shotId)
      await refreshTreeQuiet()
      setNotice('资产引用已添加（只建关系，不复制资产）')
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function removeRef(kind: AssetType, assetBizId: string): Promise<void> {
    if (!r || !shotId) return
    if (!(await flushSave())) return
    setBusy('remove-ref')
    setError(null)
    try {
      await window.api.cmd('workbench.removeRef', {
        root: r, shotBizId: shotId, kind, assetBizId,
      })
      // B-02：引用解除后，它的版本选择一并丢弃，避免“幽灵选择”被带进下一次生成
      const key = refKey(kind, assetBizId)
      setRefPicks((prev) => {
        if (!(key in prev)) return prev
        const next = { ...prev }
        delete next[key]
        return next
      })
      setRefOpen((prev) => {
        if (!(key in prev)) return prev
        const next = { ...prev }
        delete next[key]
        return next
      })
      await loadDetail(shotId)
      await refreshTreeQuiet()
      setNotice('已解除引用（不删资产、不删图片、历史任务快照不变）')
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  // ---- 资产引用卡：展开该资产的已采用首帧版本并选择（B-02 / UI-08 §10.4–10.5） ----
  async function toggleRefImages(kind: AssetType, assetBizId: string): Promise<void> {
    if (!r) return
    const key = refKey(kind, assetBizId)
    if (refOpen[key]) {
      setRefOpen((prev) => {
        const next = { ...prev }
        delete next[key]
        return next
      })
      return
    }
    setRefOpen((prev) => ({ ...prev, [key]: true }))
    setRefError(null)
    setRefImagesBusy(key)
    try {
      const d = await window.api.cmd('asset.detail', {
        root: r, assetType: kind, assetBizId,
      })
      const images = d.versions.filter((v) => v.mediaKind === 'image')
      setRefImages((prev) => ({ ...prev, [key]: images }))
    } catch (e) {
      setRefError(errText(e))
    } finally {
      setRefImagesBusy(null)
    }
  }

  /**
   * 当前镜头显式选择的资产图片版本（B-02）。
   * 只有用户点过的项才进数组；没点的项由后端按默认图取并记录实际版本 ID。
   */
  function refPicksOf(d: WorkbenchShotDetail): WorkbenchAssetRefPick[] {
    const out: WorkbenchAssetRefPick[] = []
    for (const [kind, list] of [
      ['character', d.characters],
      ['scene', d.scenes],
      ['prop', d.props],
    ] as const) {
      for (const ref of list) {
        const key = refKey(kind, ref.bizId)
        const picked = refPicks[key]
        if (picked) out.push({ kind, assetBizId: ref.bizId, imageVersionBizId: picked })
      }
    }
    return out
  }

  // ---- 导入分镜 ----
  async function openImport(): Promise<void> {
    if (!r) return
    setBusy('import-preview')
    setError(null)
    setNotice(null)
    setImpReport(null)
    try {
      const res = await window.api.cmd('workbench.importPreview', {
        root: r,
        ...(episodeId ? { episodeBizId: episodeId } : {}),
        ...(sceneId ? { sceneOccurrenceBizId: sceneId } : {}),
      })
      if ('canceled' in res) {
        setNotice('已取消导入')
        return
      }
      setImp(res)
      setImpMode('skip')
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function commitImport(): Promise<void> {
    if (!r || !imp) return
    setImpBusy(true)
    setError(null)
    try {
      const res = await window.api.cmd('workbench.importCommit', {
        root: r, batchId: imp.batchId, mode: impMode,
      })
      setImpReport(res)
      await refreshTreeQuiet()
      if (res.errors.length > 0) {
        setError(res.errors.map((x) => `第 ${x.row} 行：${x.message}`).join('；'))
      } else {
        setNotice(`导入完成：新增 ${res.created}、更新 ${res.updated}、跳过 ${res.skipped}`)
      }
    } catch (e) {
      setError(errText(e))
    } finally {
      setImpBusy(false)
    }
  }

    // ---- 渲染：左树 ----
    const filteredEpisodes = useMemo(() => {
      const q = query.toLowerCase()
      // 分集 / 场次下拉是左侧列表的筛选：默认全部，选定后只显示对应范围。
      let episodes = filterEpisodeId !== WB08_ALL_SCOPE
        ? tree.episodes.filter((ep) => ep.episodeBizId === filterEpisodeId)
        : tree.episodes
      if (filterSceneId !== WB08_ALL_SCOPE) {
        episodes = episodes
          .map((ep) => ({
            ...ep,
            scenes: ep.scenes.filter((sc) => (sc.sceneOccurrenceBizId ?? '') === filterSceneId),
          }))
          .filter((ep) => ep.scenes.length > 0)
      }
      if (failedOnly) {
        episodes = episodes
          .map((ep) => {
            const scenes = ep.scenes
              .map((sc) => {
                const shots = sc.shots.filter((s) => s.generationFailed)
                return { ...sc, shots, shotCount: shots.length }
              })
              .filter((sc) => sc.shots.length > 0)
            return { ...ep, scenes, shotCount: scenes.reduce((n, sc) => n + sc.shots.length, 0) }
          })
          .filter((ep) => ep.scenes.length > 0)
      }
      if (!q) return episodes
      return episodes
        .map((ep) => ({
        ...ep,
        scenes: ep.scenes
          .map((sc) => ({
            ...sc,
            shots: sc.shots.filter((s) => {
              const label = `${padding(ep.episodeNumber, s.shotNumber)}`.toLowerCase()
              return label.includes(q)
                || String(s.shotNumber).includes(q)
                || (s.description ?? '').toLowerCase().includes(q)
                || (s.dialogue ?? '').toLowerCase().includes(q)
            }),
          }))
          .filter((sc) => sc.shots.length > 0),
      }))
      .filter((ep) => ep.scenes.length > 0)
      }, [tree, query, filterEpisodeId, filterSceneId, failedOnly])

      /** 当前筛选结果里的全部镜头，用于「全选」 */
      const filteredShotIds = useMemo(
        () => filteredEpisodes.flatMap((ep) => ep.scenes.flatMap((sc) => sc.shots.map((s) => s.shotBizId))),
        [filteredEpisodes],
      )
  
      const filterSceneOptions = useMemo(() => {
      const episodes = filterEpisodeId === WB08_ALL_SCOPE
        ? tree.episodes
        : tree.episodes.filter((ep) => ep.episodeBizId === filterEpisodeId)
      return episodes.flatMap((ep) => ep.scenes
        .filter((sc) => sc.sceneOccurrenceBizId)
        .map((sc) => ({
          value: String(sc.sceneOccurrenceBizId),
          label: filterEpisodeId === WB08_ALL_SCOPE
            ? `${episodeLabelOf(ep)} · ${sc.name ?? sceneLabelOf(sc)}`
            : (sc.name ?? sceneLabelOf(sc)),
        })))
    }, [tree, filterEpisodeId])

    function changeEpisodeFilter(next: string): void {
      setFilterEpisodeId(next)
      setFilterSceneId(WB08_ALL_SCOPE)
      if (next !== WB08_ALL_SCOPE) {
        setExpandedEpisodes((prev) => new Set([...prev, next]))
        const ep = tree.episodes.find((item) => item.episodeBizId === next)
        if (ep) {
          setExpandedScenes((prev) => new Set([
            ...prev,
            ...ep.scenes.map((sc) => sc.sceneOccurrenceBizId ?? `${ep.episodeBizId}:unassigned`),
          ]))
        }
      }
    }

    function changeSceneFilter(next: string): void {
      setFilterSceneId(next)
      if (next !== WB08_ALL_SCOPE) {
        const ep = tree.episodes.find((item) => (
          item.scenes.some((sc) => String(sc.sceneOccurrenceBizId ?? '') === next)
        ))
        if (ep) {
          setExpandedEpisodes((prev) => new Set([...prev, ep.episodeBizId]))
          setExpandedScenes((prev) => new Set([...prev, next]))
        }
      }
    }

  function padding(epNum: number, shotNum: number): string {
    return `${pad2(epNum)}-${pad3(shotNum)}`
  }

  function toggleSet(setter: React.Dispatch<React.SetStateAction<Set<string>>>, id: string): void {
    setter((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function renderShotRow(ep: WorkbenchTreeEpisode, s: WorkbenchTreeShot): React.JSX.Element {
      const selected = shotId === s.shotBizId
      return (
        <div className="wb08-shot-row" key={s.shotBizId}>
        <div
          className={`wb08-shot${selected ? ' on' : ''}${dragOver === s.shotBizId ? ' drag-over' : ''}`}
        draggable
        onDragStart={() => { dragShot.current = s.shotBizId }}
        onDragOver={(e) => { e.preventDefault(); if (dragShot.current) setDragOver(s.shotBizId) }}
        onDragLeave={() => setDragOver((cur) => (cur === s.shotBizId ? null : cur))}
        onDrop={(e) => { e.preventDefault(); void dropShot(s.shotBizId) }}
        onClick={() => void selectShot(s.shotBizId)}
        title={`${s.shotBizId} · 图片 ${s.imageStatus} · 视频 ${s.videoStatus}`}
      >
          <input
            type="checkbox"
            className="wb08-check"
            checked={selectedShots.has(s.shotBizId)}
            disabled={batch !== null}
            aria-label={`选择镜头 ${shotLabelOf(ep, s)}`}
            onClick={(e) => e.stopPropagation()}
            onChange={() => toggleShotSelected(s.shotBizId)}
          />
          <div className="wb08-shot-main">
          <span className="wb08-shot-no">{shotLabelOf(ep, s)}</span>
          <span className="wb08-shot-desc">{s.description || s.dialogue || '（无描述）'}</span>
          {s.durationMissing && (
            <span className="chip c-missing" title="台词与镜头时长要在拆镜时同时定死">
              {DURATION_MISSING_LABEL}
            </span>
          )}
            <span className="wb08-shot-status">
              <span className="wb08-shot-status-text">
                <span className={imageStatusTone(s.imageStatus)}>首帧：{s.imageStatus}</span>
                {'　'}
                <span className={videoStatusTone(s.videoStatus)}>视频：{s.videoStatus}</span>
              </span>
              {s.generationFailed && <span className="wb08-shot-fail">生成失败</span>}
            </span>
        </div>
        <Tooltip content="镜头操作">
          <button
            className="wb08-icon wb08-menu-anchor"
            onClick={(e) => {
              e.stopPropagation()
              setShotMenu((cur) => (cur === s.shotBizId ? null : s.shotBizId))
            }}
          >⋯</button>
        </Tooltip>
        {shotMenu === s.shotBizId && (
          <div className="wb08-menu" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => { setShotMenu(null); void selectShot(s.shotBizId) }}>打开镜头</button>
            <button disabled={busy !== null} onClick={() => void copyShot(s.shotBizId)}>复制镜头</button>
            <button onClick={() => void reorder('shot', s.shotBizId, 'up')}>向上移动</button>
            <button onClick={() => void reorder('shot', s.shotBizId, 'down')}>向下移动</button>
            <button onClick={() => openMove('shot', s.shotBizId)}>移动到其他场次</button>
            <button className="wb08-danger" onClick={() => void openDelete('shot', s.shotBizId)}>删除镜头</button>
          </div>
          )}
        </div>
          {batch === null && (
            <button
              type="button"
              className="ghost wb08-shot-detail"
              onClick={(e) => {
                e.stopPropagation()
                void openShotDetail(s.shotBizId)
              }}
            >详情</button>
          )}
        </div>
      )
  }

  function renderTree(): React.JSX.Element {
    if (loading) {
      // B-25 / UI-08 §15.1：左侧分镜结构骨架屏（不是一句「正在载入」）
      return (
        <div className="wb08-tree wb08-skel-pad" aria-busy="true" aria-label="正在载入分镜结构">
          <Skeleton lines={9} height={16} />
        </div>
      )
    }
    if (!r) return <div className="wb08-tree"><p className="empty">先选一个工程</p></div>
    if (loadFailed) {
      return (
        <div className="wb08-tree">
          <p className="wb08-bad">分镜数据加载失败（不是没有分镜）。</p>
          <button className="ghost" onClick={() => setReloadKey((v) => v + 1)}>重试</button>
        </div>
      )
    }
    if (tree.episodes.length === 0) {
      return (
        <div className="wb08-tree">
          <p className="empty">当前项目还没有分镜。</p>
          <button className="ghost" onClick={() => void openImport()}>导入分镜</button>
          <button className="ghost" onClick={openEpisodeCreate}>新建分集</button>
        </div>
      )
    }
    return (
      <div className="wb08-tree">
          {filteredEpisodes.length === 0 && (
            <p className="empty">{failedOnly ? '没有生成失败的镜头' : `没有匹配「${query}」的镜头`}</p>
          )}
          {filteredEpisodes.map((ep) => {
            const expanded = query || failedOnly ? true : expandedEpisodes.has(ep.episodeBizId)
          return (
            <div className="wb08-episode" key={ep.episodeBizId}>
              <div className={`wb08-ep-head${episodeId === ep.episodeBizId ? ' on' : ''}`}>
                <Tooltip content={expanded ? '折叠分集' : '展开分集'}>
                  <button
                    className="wb08-fold"
                    onClick={() => toggleSet(setExpandedEpisodes, ep.episodeBizId)}
                    aria-label={expanded ? '折叠分集' : '展开分集'}
                  >{expanded ? '▾' : '▸'}</button>
                </Tooltip>
                <button className="wb08-ep-title" onClick={() => void selectEpisode(ep.episodeBizId)}>
                  {episodeLabelOf(ep)}
                  {ep.title && <span className="wb08-ep-sub">{ep.title}</span>}
                </button>
                <span className="wb08-count">{ep.shotCount} 镜</span>
                <Tooltip content="分集操作">
                  <button
                    className="wb08-icon wb08-menu-anchor"
                    onClick={() => setEpMenu((cur) => (cur === ep.episodeBizId ? null : ep.episodeBizId))}
                  >⋯</button>
                </Tooltip>
                {epMenu === ep.episodeBizId && (
                  <div className="wb08-menu">
                    <button onClick={() => { setEpMenu(null); openSceneCreate(ep.episodeBizId) }}>新建场次</button>
                    <button onClick={() => { setEpMenu(null); openRename('episode', ep.episodeBizId, ep.title ?? '') }}>重命名分集</button>
                    <button onClick={() => void reorder('episode', ep.episodeBizId, 'up')}>上移分集</button>
                    <button onClick={() => void reorder('episode', ep.episodeBizId, 'down')}>下移分集</button>
                    <button className="wb08-danger" onClick={() => void openDelete('episode', ep.episodeBizId)}>删除分集</button>
                  </div>
                )}
              </div>
              {expanded && (
                <div className="wb08-scenes">
                  {ep.scenes.length === 0 && (
                    <p className="empty wb08-tree-empty">当前分集还没有场次。
                      <button className="ghost" onClick={() => openSceneCreate(ep.episodeBizId)}>新建场次</button>
                    </p>
                  )}
                  {ep.scenes.map((sc) => {
                    const scKey = sc.sceneOccurrenceBizId ?? `${ep.episodeBizId}:unassigned`
                      const scExpanded = query || failedOnly ? true : expandedScenes.has(scKey)
                    return (
                      <div className="wb08-scene" key={scKey}>
                        <div className={`wb08-scene-head${sceneId === (sc.sceneOccurrenceBizId ?? '') ? ' on' : ''}`}>
                          <Tooltip content={scExpanded ? '折叠场次' : '展开场次'}>
                            <button
                              className="wb08-fold"
                              onClick={() => toggleSet(setExpandedScenes, scKey)}
                              aria-label={scExpanded ? '折叠场次' : '展开场次'}
                            >{scExpanded ? '▾' : '▸'}</button>
                          </Tooltip>
                          <button
                            className="wb08-scene-title"
                            onClick={() => void selectScene(sc.sceneOccurrenceBizId ?? '')}
                          >
                            {sc.name ?? sceneLabelOf(sc)}
                          </button>
                          <span className="wb08-count">{sc.shotCount} 镜</span>
                          {sc.sceneOccurrenceBizId && (
                            <Tooltip content="场次操作">
                              <button
                                className="wb08-icon wb08-menu-anchor"
                                onClick={() => setSceneMenu((cur) => (cur === sc.sceneOccurrenceBizId ? null : sc.sceneOccurrenceBizId))}
                              >⋯</button>
                            </Tooltip>
                          )}
                          {sceneMenu === sc.sceneOccurrenceBizId && sc.sceneOccurrenceBizId && (
                            <div className="wb08-menu">
                              <button onClick={() => { setSceneMenu(null); openShotCreate(ep.episodeBizId, sc.sceneOccurrenceBizId!) }}>新建镜头</button>
                              <button onClick={() => { setSceneMenu(null); openRename('scene', sc.sceneOccurrenceBizId!, sc.name ?? '') }}>重命名场次</button>
                              <button onClick={() => void reorder('scene', sc.sceneOccurrenceBizId!, 'up')}>上移场次</button>
                              <button onClick={() => void reorder('scene', sc.sceneOccurrenceBizId!, 'down')}>下移场次</button>
                              <button onClick={() => openMove('scene', sc.sceneOccurrenceBizId!)}>移动到其他分集</button>
                              <button className="wb08-danger" onClick={() => void openDelete('scene', sc.sceneOccurrenceBizId!)}>删除场次</button>
                            </div>
                          )}
                        </div>
                        {scExpanded && (
                          <>
                            {sc.shots.length === 0 && <p className="empty wb08-tree-empty">当前场次还没有镜头。</p>}
                            {sc.shots.map((s) => renderShotRow(ep, s))}
                          </>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>
    )
  }

  // ---- 渲染：中间 ----
  function renderPreview(): React.JSX.Element {
    if (!detail) {
      if (loading) {
        // B-25：中间画面加载占位（与最终预览同尺寸，避免加载后跳动）
        return (
          <div className="wb08-preview wb08-skel-center" aria-busy="true" aria-label="正在载入镜头画面">
            <Skeleton width="38%" height={20} />
            <Skeleton height={248} />
            <Skeleton lines={4} height={12} />
          </div>
        )
      }
      if (!r) {
        return <div className="wb08-preview"><span className="wb08-empty-text">先选一个工程</span></div>
      }
      if (loadFailed) {
        return (
          <div className="wb08-preview">
            <ErrorBlock
              title="分镜数据加载失败"
              description="请重试；不能把加载失败当成「项目没有分镜」。"
              action={<Button variant="primary" onClick={() => setReloadKey((v) => v + 1)}>重试</Button>}
            />
          </div>
        )
      }
      if (!loading && tree.episodes.length === 0) {
        return (
          <div className="wb08-preview">
            <EmptyState
              title="当前项目还没有分镜。"
              description="可以导入分镜文件，或先新建分集与场次。"
              action={(
                <div className="row-actions">
                  <Button variant="primary" onClick={() => void openImport()}>导入分镜</Button>
                  <Button variant="ghost" onClick={openEpisodeCreate}>新建分集</Button>
                  <Button variant="ghost" onClick={() => openShotCreate(episodeId, sceneId)}>新建分镜</Button>
                </div>
              )}
            />
          </div>
        )
      }
      if (!loading && currentEpisode && currentEpisode.scenes.length === 0) {
        return (
          <div className="wb08-preview">
            <EmptyState
              title="当前分集还没有场次。"
              action={<Button variant="primary" onClick={() => openSceneCreate(currentEpisode.episodeBizId)}>新建场次</Button>}
            />
          </div>
        )
      }
      const sc = currentEpisode?.scenes.find((x) => (x.sceneOccurrenceBizId ?? '') === sceneId) ?? null
      if (!loading && sc && sc.shots.length === 0) {
        return (
          <div className="wb08-preview">
            <EmptyState
              title="当前场次还没有镜头。"
              action={<Button variant="primary" onClick={() => openShotCreate(episodeId, sceneId)}>添加镜头</Button>}
            />
          </div>
        )
      }
      return <div className="wb08-preview"><span className="wb08-empty-text">从左侧选一个镜头</span></div>
    }
    if (currentUse) {
      return (
          <div className="wb08-preview clickable" onClick={() => {
            openShotPreview(versionPreviewKey(currentUse.bizId))
          }}>
          {currentUseThumb
            ? <img src={currentUseThumb} alt={currentUse.bizId} />
            : (
              <span className="wb08-empty-text">
                图片加载失败：{currentUse.relPath}（记录保留）
                <button
                  className="ghost"
                  style={{ marginLeft: 8 }}
                  onClick={(e) => {
                    e.stopPropagation()
                    setThumbTried((prev) => {
                      const next = { ...prev }
                      delete next[currentUse.relPath]
                      return next
                    })
                  }}
                >重新加载</button>
              </span>
            )}
        </div>
      )
    }
      const hasImages = imageVersions.length > 0
      return (
        <div className="wb08-preview wb08-preview-compact">
        <EmptyState
          title={hasImages ? '尚未指定当前使用图片' : '当前镜头尚无画面'}
            description={hasImages
              ? '请在下方选择一张已采用首帧，点「设为当前使用图片」。不会自动挑一张。'
              : '你可以生成镜头图片或导入外部图片。'}
          />
      </div>
    )
  }

      function renderImageCard(v: AssetVersionRow): React.JSX.Element {
        const isCurrent = currentUse?.bizId === v.bizId
        const isCandidate = v.reviewStatus === 'candidate'
        const isAdopted = v.reviewStatus === 'adopted'
        const failed = v.fileStatus !== 'ok'
        const compareKey = versionPreviewKey(v.bizId)
        const pickedForCompare = comparePick.includes(compareKey)
        const openImage = (): void => {
          if (compareMode) toggleCompare(compareKey)
          else openShotPreview(compareKey)
        }
        return (
          <article
            key={v.bizId}
            className={`asset-img-card${isCurrent ? ' is-default' : ''}${pickedForCompare ? ' is-compare-picked' : ''}`}
          >
            <button
              type="button"
              className="asset-img-preview"
              onClick={openImage}
              title={compareMode ? '选择这张图片进行对比' : '查看大图'}
            >
              {thumbs[v.relPath]
                ? <img src={thumbs[v.relPath]} alt={v.fileName} />
                : <span className="asset-thumb-ph">无预览</span>}
            </button>
            {compareMode && (
              <label
                className="asset-img-check"
                title={`加入对比（最多 ${COMPARE_LIMIT} 张）`}
              >
                <input
                  type="checkbox"
                  checked={pickedForCompare}
                  onChange={() => toggleCompare(compareKey)}
                  aria-label={`选择 ${v.fileName} 进行对比`}
                />
              </label>
            )}
          <div className="asset-img-body">
            <div className="asset-img-row">
              <span className="asset-img-ver" title={zhId(v.bizId)}>版本{pad3(v.versionNo)}</span>
              <span className={`chip ${isAdopted ? 'c-ok' : isCandidate ? 'c-pending' : 'c-missing'}`}>
                {isAdopted ? '已采用' : isCandidate ? '候选' : v.reviewStatus}
              </span>
            </div>
            <div className="asset-img-row">
              {isCurrent && <span className="chip c-ok">当前使用</span>}
              {v.isDefault && !isCurrent && <span className="chip c-ok">默认</span>}
              {failed && (
                <span className="chip c-missing" title={v.fileStatusReason ?? MEDIA_FILE_STATUS_LABEL[v.fileStatus]}>
                  {MEDIA_FILE_STATUS_LABEL[v.fileStatus]}
                </span>
              )}
            </div>
            {v.fileStatusReason && (
              <div className="asset-img-row">
                <span className="muted asset-file-reason" title={v.fileStatusReason}>{v.fileStatusReason}</span>
              </div>
            )}
            <div className="asset-img-row">
              <span className="muted">{new Date(v.createdAt).toLocaleDateString()}</span>
            </div>
          </div>
          <Tooltip content="图片操作">
            <button
              className="asset-more"
              aria-label="图片操作"
              aria-haspopup="menu"
              aria-expanded={imageMenu === v.bizId}
              onClick={(e) => {
                e.stopPropagation()
                setImageMenu((cur) => (cur === v.bizId ? null : v.bizId))
              }}
            >⋯</button>
          </Tooltip>
          {imageMenu === v.bizId && (
            <div className="asset-card-menu" role="menu" onClick={(e) => e.stopPropagation()}>
                <button role="menuitem" onClick={() => { setImageMenu(null); openShotPreview(compareKey) }}>查看大图</button>
              <button role="menuitem" onClick={() => { setImageMenu(null); void openParams(v) }}>查看生成参数</button>
              {isCandidate && (
                <button role="menuitem" disabled={failed || busy !== null} onClick={() => { setImageMenu(null); void imageAction('adopt', v) }}>
                  确认采用
                </button>
              )}
              {isAdopted && !isCurrent && (
                <button role="menuitem" disabled={failed || busy !== null} onClick={() => { setImageMenu(null); void imageAction('current', v) }}>
                  设为当前使用
                </button>
              )}
              {isAdopted && (
                <button role="menuitem" disabled={busy !== null} onClick={() => { setImageMenu(null); void imageAction('unadopt', v) }}>
                  撤销采用
                </button>
              )}
              {failed && (
                <button role="menuitem" disabled={busy !== null} onClick={() => { setImageMenu(null); void relinkImage(v) }}>
                  重新定位文件…
                </button>
              )}
              <button role="menuitem" className="danger" disabled={busy !== null} onClick={() => { setImageMenu(null); void imageAction('delete', v) }}>
                删除图片
              </button>
            </div>
          )}
        </article>
      )
    }

  function renderCenter(): React.JSX.Element {
    const ep = current?.episode ?? null
    const sc = current?.scene ?? null
    const shot = current?.shot ?? null
    const pendingResults = detail?.pendingResults ?? []
    const videos = detail?.videos ?? []
      const pendingVideoResults = videoResults.filter((r) => (
        r.versionBizId === null && r.fileStatus === 'downloaded'
        && r.reviewStatus !== 'deleted' && r.reviewStatus !== 'rejected'
      ))
      if (!shot || !detail) {
        return (
          <section className="wb08-center wb08-center-single">
            {renderPreview()}
          </section>
        )
      }
      return (
      <section className="wb08-center wb08-center-single">
        <header className="asset-middle-head">
          <div className="asset-middle-title">
            <div className="wb08-center-title-row">
                <h2>{shotLabelOf(ep!, shot)}</h2>
                <Button variant="primary" disabled={busy !== null} onClick={openGenerate}>生成首帧</Button>
                <Button variant="ghost" disabled={busy !== null} onClick={() => void pickAndPreviewImages()}>导入图片</Button>
                {compareMode && (
                  <Button
                    variant="primary"
                    disabled={!canStartCompare(comparePick)}
                    onClick={() => startCompare(comparePick)}
                    title={canStartCompare(comparePick)
                      ? '并排查看这两张首帧'
                      : `还需要选择 ${COMPARE_LIMIT - comparePick.length} 张`}
                  >
                    开始对比{canStartCompare(comparePick) ? `（${COMPARE_LIMIT}）` : ''}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  disabled={busy !== null || (!compareMode && shotPreviewItems.length < COMPARE_LIMIT)}
                  onClick={() => { if (compareMode) exitCompareMode(); else enterCompareMode() }}
                  title={compareMode
                    ? '退出首帧对比选择'
                    : shotPreviewItems.length < COMPARE_LIMIT
                      ? `至少需要 ${COMPARE_LIMIT} 张可预览首帧才能对比`
                      : '选择两张首帧并排对比（已保存版本与待保存结果都能选）'}
                >
                  {compareMode ? '退出对比' : '对比图片'}
                </Button>
              </div>
            <span className="asset-meta">
              <span>{sc ? `${sceneLabelOf(sc)}${sc.name ? ` ${sc.name}` : ''}` : '（无场次）'}</span>
              <span>首帧 {imageVersions.length} 张</span>
              <span>视频 {videos.length} 条</span>
              <span>{currentUse ? `当前使用 版本${pad3(currentUse.versionNo)}` : '未指定当前使用首帧'}</span>
              {shot && <span className="muted">视频任务：{shot.videoStatus}</span>}
              {dirty && <span className="chip c-pending">待保存</span>}
            </span>
          </div>
        </header>

        {pendingResults.length > 0 && (
          <section className="asset-pending wb08-pending-results" aria-label="待保存首帧">
            <div className="asset-pending-head">
              <strong>待保存首帧</strong>
              <button
                className="primary asset-mini"
                disabled={busy !== null}
                onClick={() => void saveAllPendingShotResults()}
              >
                {busy === 'savePendingAll' ? '保存中…' : `全部保存（${pendingResults.length}）`}
              </button>
              </div>
              <div className="asset-pending-list">
                {pendingResults.map((p) => {
                  const pendingKey = pendingPreviewKey(p.resultBizId)
                  const pickedForCompare = comparePick.includes(pendingKey)
                  return (
                  <div
                    className={`wb08-pending-card${pickedForCompare ? ' is-compare-picked' : ''}`}
                    key={p.resultBizId}
                  >
                    {compareMode && (
                      <label
                        className="asset-img-check"
                        title={`加入对比（最多 ${COMPARE_LIMIT} 张）`}
                      >
                        <input
                          type="checkbox"
                          checked={pickedForCompare}
                          onChange={() => toggleCompare(pendingKey)}
                          aria-label={`选择 ${zhId(p.resultBizId)} 进行对比`}
                        />
                      </label>
                    )}
                    <button
                      className="wb08-pending-thumb"
                      title={compareMode
                        ? '选择这张图片进行对比'
                        : `${zhId(p.resultBizId)} · 查看结果`}
                      onClick={() => {
                        if (compareMode) {
                          toggleCompare(pendingKey)
                        } else if (p.localPath) {
                          openShotPreview(pendingKey)
                        }
                      }}
                    >
                      {p.localPath && thumbs[p.localPath]
                        ? <img src={thumbs[p.localPath]} alt={p.resultBizId} />
                        : <span className="wb08-noimg">无预览</span>}
                    </button>
                    <div className="wb08-pending-meta">
                      <span>{zhId(p.resultBizId)}</span>
                      <span className="muted">{zhId(p.jobBizId)}</span>
                    </div>
                    <button
                      className="primary asset-mini"
                      disabled={busy !== null}
                      onClick={() => void savePendingShotResult(p)}
                    >
                      {busy === `savePending:${p.resultBizId}` ? '保存中…' : '保存到当前镜头'}
                    </button>
                  </div>
                  )
                })}
              </div>
          </section>
          )}

          {compareMode && (
            <section className="asset-compare-bar" aria-label="首帧图片对比选择">
              <strong>图片对比</strong>
              <span className="muted">已选 {comparePick.length} / {COMPARE_LIMIT} 张</span>
              <span className="muted">
                点击图片或勾选框选择；至少 {COMPARE_LIMIT} 张、最多 {COMPARE_LIMIT} 张
              </span>
            </section>
          )}

          {imageVersions.length === 0 ? renderPreview() : (
          <section className="wb08-media-section wb08-media-images" aria-label="首帧图片">
            <div className="asset-view-bar">
              <div className="asset-view-tabs" role="tablist" aria-label="首帧图片筛选">
                {IMAGE_TABS.map((t) => (
                  <button
                    key={t.key}
                    role="tab"
                    aria-selected={imageTab === t.key}
                    className={`asset-view-tab${imageTab === t.key ? ' on' : ''}`}
                    onClick={() => setImageTab(t.key)}
                  >
                    {t.label}
                    <span className="asset-view-count">{
                      t.key === 'all' ? imageVersions.length
                        : t.key === 'candidate' ? imageVersions.filter((v) => v.reviewStatus === 'candidate').length
                          : adoptedImages.length
                    }</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="asset-img-grid wb08-shot-image-grid">
              {shownImages.length === 0 && (
                <p className="empty">{imageTab === 'candidate' ? '当前没有待审核图片' : imageTab === 'adopted' ? '还没有已采用首帧' : '这一镜还没有图片'}</p>
              )}
              {shownImages.map(renderImageCard)}
            </div>
          </section>
        )}

          <section className={`wb08-media-section wb08-media-videos${videos.length === 0 && pendingVideoResults.length === 0 ? ' is-empty' : ''}`} aria-label="视频">
          <div className="wb08-media-section-head">
            <div><b>视频</b><span className="muted">{videos.length} 条</span></div>
            <div className="row-actions">
              <Button
                variant="primary"
                disabled={!detail || adoptedImages.length === 0 || busy !== null || videoRunning !== null}
                title={videoRunning
                  ? `当前镜头有进行中的视频任务 ${videoRunning.jobBizId}（${JOB_STATUS_LABEL[videoRunning.status]}）`
                  : adoptedImages.length === 0 ? '请先为当前镜头准备并采用一张首帧图' : '选择首帧图并进入视频生成'}
                onClick={() => void openVideo()}
              >{videoRunning ? `视频任务进行中（${JOB_STATUS_LABEL[videoRunning.status]}）` : '生成视频'}</Button>
              <Button
                variant="ghost"
                disabled={!detail || busy !== null}
                title="选择本地视频（mp4 / mov）导入当前镜头，作为待审核视频版本；无需生成任务"
                onClick={() => void importShotVideos()}
              >{busy === 'import-video' ? '导入中…' : '导入视频'}</Button>
            </div>
          </div>
            {pendingVideoResults.length > 0 && (
              <div className="wb08-pending-videos">
                {pendingVideoResults.map((r) => (
                  <article className="wb08-pending-video" key={r.resultBizId}>
                    {r.localPath
                      ? (
                        <button
                          type="button"
                          className="wb08-pending-video-thumb"
                          onClick={() => setVideoPreview({ relPath: String(r.localPath), title: zhId(r.resultBizId) })}
                        >▶ 播放视频</button>
                      )
                      : <div className="wb08-video-pending-empty">视频已下载，等待保存</div>}
                    <div className="wb08-pending-video-meta">
                      <b>{zhId(r.resultBizId)}</b>
                      <span className="muted">{r.modelId}{r.duration ? ` · ${r.duration} 秒` : ''}</span>
                    </div>
                    <div className="row-actions">
                      <button
                        className="primary asset-mini"
                        disabled={busy !== null}
                        onClick={() => void resolvePendingVideo(r.resultBizId, false)}
                      >{busy === `video-result:${r.resultBizId}` ? '保存中…' : '保存到当前镜头'}</button>
                      <button
                        className="ghost asset-mini"
                        disabled={busy !== null}
                        onClick={() => void resolvePendingVideo(r.resultBizId, true)}
                      >保存并采用</button>
                    </div>
                  </article>
                ))}
              </div>
            )}
            {videos.length === 0 ? (
              pendingVideoResults.length === 0 ? <p className="empty">暂无视频</p> : null
          ) : (
            <div className="wb08-video-grid">
              {videos.map((v) => {
                const isDefault = detail?.defaultVideo?.bizId === v.bizId
                const adopted = v.reviewStatus === 'adopted'
                const pendingReview = v.reviewStatus === 'pending_review'
                const rejected = v.reviewStatus === 'rejected'
                const failed = v.fileStatus !== 'ok'
                return (
                  <article className={`asset-img-card wb08-video-card${isDefault ? ' is-default' : ''}`} key={v.bizId}>
                      <button
                        type="button"
                        className="asset-img-preview wb08-video-preview"
                        title="播放视频"
                        onClick={() => setVideoPreview({ relPath: v.relPath, title: `版本${pad3(v.versionNo)}` })}
                      >
                        {thumbs[v.relPath]
                          ? <img src={thumbs[v.relPath]} alt={v.fileName} />
                          : <span className="asset-thumb-ph">无预览</span>}
                        <span className="wb08-video-play">▶</span>
                      </button>
                    <div className="asset-img-body">
                      <div className="asset-img-row">
                        <span className="asset-img-ver" title={zhId(v.bizId)}>版本{pad3(v.versionNo)}</span>
                        <span className={`chip ${adopted ? 'c-ok' : pendingReview ? 'c-pending' : 'c-missing'}`}>
                          {adopted ? '已采用' : pendingReview ? '待审核' : rejected ? '未采用' : v.reviewStatus}
                        </span>
                      </div>
                      <div className="asset-img-row">
                        {isDefault && <span className="chip c-ok">默认</span>}
                        {v.inputMediaVersionBizId && <span className="muted">输入 {zhId(v.inputMediaVersionBizId)}</span>}
                        {failed && (
                          <span className="chip c-missing" title={v.fileStatusReason ?? MEDIA_FILE_STATUS_LABEL[v.fileStatus]}>
                            {MEDIA_FILE_STATUS_LABEL[v.fileStatus]}
                          </span>
                        )}
                      </div>
                      {v.fileStatusReason && (
                        <div className="asset-img-row">
                          <span className="muted asset-file-reason" title={v.fileStatusReason}>{v.fileStatusReason}</span>
                        </div>
                      )}
                    </div>
                    <Tooltip content="视频操作">
                      <button
                        className="asset-more"
                        aria-label="视频操作"
                        aria-haspopup="menu"
                        aria-expanded={imageMenu === v.bizId}
                        onClick={(e) => {
                          e.stopPropagation()
                          setImageMenu((cur) => (cur === v.bizId ? null : v.bizId))
                        }}
                      >⋯</button>
                    </Tooltip>
                    {imageMenu === v.bizId && (
                      <div className="asset-card-menu" role="menu" onClick={(e) => e.stopPropagation()}>
                        <button role="menuitem" onClick={() => { setImageMenu(null); void openParams(v) }}>查看生成参数</button>
                        {pendingReview && (
                          <button role="menuitem" disabled={failed || busy !== null} onClick={() => { setImageMenu(null); void videoAction('adopt', v) }}>
                            确认采用
                          </button>
                        )}
                        {pendingReview && (
                          <button role="menuitem" disabled={busy !== null} onClick={() => { setImageMenu(null); void videoAction('reject', v) }}>
                            暂不采用
                          </button>
                        )}
                        {adopted && (
                          <button role="menuitem" disabled={busy !== null} onClick={() => { setImageMenu(null); void videoAction('reject', v) }}>
                            撤销采用
                          </button>
                        )}
                        {adopted && !isDefault && (
                          <button role="menuitem" disabled={failed || busy !== null} onClick={() => { setImageMenu(null); void videoAction('default', v) }}>
                            设为默认
                          </button>
                        )}
                        {adopted && isDefault && (
                          <button role="menuitem" disabled={busy !== null} onClick={() => { setImageMenu(null); void videoAction('undefault', v) }}>
                            取消默认
                          </button>
                        )}
                        {v.fileStatus !== 'ok' && (
                          <button role="menuitem" disabled={busy !== null} onClick={() => { setImageMenu(null); void relinkImage(v, 'video') }}>
                            重新定位文件…
                          </button>
                        )}
                        <button role="menuitem" className="danger" disabled={busy !== null} onClick={() => { setImageMenu(null); void videoAction('delete', v) }}>
                          删除视频
                        </button>
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
          )}
        </section>
      </section>
    )
  }

  /** 批量工作区：中间区域显示当前已选镜头，而不是弹窗。 */
function renderBatchWorkspace(): React.JSX.Element {
      if (!batch) return <></>
      const ids = [...selectedShots]
      const focusId = batchFocusShotId && ids.includes(batchFocusShotId) ? batchFocusShotId : (ids[0] ?? null)
      const focusLoc = focusId ? allShots.find((x) => x.shot.shotBizId === focusId) : undefined
      const focusLabel = focusId ? (focusLoc ? shotLabelOf(focusLoc.episode, focusLoc.shot) : focusId) : ''
      const focusDetail = focusId ? batchShotDetails[focusId] : undefined
      const emptyParam = { model: '', size: '', n: '', duration: '', aspectRatio: '' }
      const focusParam = focusId ? (batchShotParams[focusId] ?? emptyParam) : emptyParam
      const hasOverride = (id: string): boolean => {
        const p = batchShotParams[id]
        return !!p && (p.model.trim() !== '' || p.size.trim() !== '' || p.n.trim() !== ''
          || p.duration.trim() !== '' || p.aspectRatio.trim() !== '')
      }
      const isPromptEdited = (id: string): boolean => {
        const d = batchShotDetails[id]
        const manual = batchShotPrompts[id]
        return !!d && manual !== undefined
          && manual.trim() !== '' && manual.trim() !== batchPromptBaseOf(d).text
      }
      const editedCount = ids.filter((id) => (
          isPromptEdited(id)
          || hasOverride(id)
          || (batch.kind === 'image' && !!batchUseTempRefs[id])
        )).length
      const focusTempCount = focusDetail?.refs.length ?? 0
      const focusAdopted = focusDetail?.versions.filter((v) => v.mediaType === 'image' && String(v.reviewStatus) === 'adopted').length ?? 0
      const focusCandidate = focusDetail?.versions.filter((v) => v.mediaType === 'image' && String(v.reviewStatus) === 'candidate').length ?? 0
      const focusPromptBase = focusDetail
        ? batchPromptBaseOf(focusDetail, focusId ? batchShotPrompts[focusId] : undefined)
        : { text: '', source: 'empty' as const }
      const focusPromptFinal = focusDetail && focusId
        ? batchPromptFinalOf(focusDetail, batchShotPrompts[focusId])
        : ''
      const focusPromptSourceLabel = {
        manual: '手动编辑',
        shot_image: '导入的镜头提示词',
        description: '镜头描述',
        dialogue: '台词',
        empty: '暂无提示词',
      }[focusPromptBase.source]
      const focusPromptEdited = focusId ? isPromptEdited(focusId) : false
        const setFocusParam = (
        field: 'model' | 'size' | 'n' | 'duration' | 'aspectRatio',
        value: string,
      ): void => {
        if (!focusId) return
        setBatchShotParams((prev) => ({
          ...prev,
            [focusId]: { ...focusParam, [field]: value },
          }))
        }
          const batchReferenceCards: {
            key: string
            relPath: string | null
            title: string
            subtitle: string
            missing: boolean
          }[] = []
          if (focusDetail) {
            const seenVersions = new Set<string>()
            const directKinds = [
              ['character', '角色', focusDetail.characters],
              ['scene', '场景', focusDetail.scenes],
              ['prop', '道具', focusDetail.props],
            ] as const
            for (const [kind, typeLabel, list] of directKinds) {
              for (const ref of list) {
                const versions = (batchRefImages[refKey(kind, ref.bizId)] ?? [])
                  .filter((v) => v.reviewStatus === 'adopted')
                const picked = versions.find((v) => v.viewKind === defaultViewKind(kind) && v.isDefault)
                  ?? versions.find((v) => v.isDefault)
                  ?? [...versions].sort((a, b) => b.versionNo - a.versionNo)[0]
                if (!picked) {
                  batchReferenceCards.push({
                    key: `${kind}:${ref.bizId}:missing`,
                    relPath: null,
                    title: ref.name,
                    subtitle: `${typeLabel} · 没有已采用图片`,
                    missing: true,
                  })
                  continue
                }
                if (seenVersions.has(picked.bizId)) continue
                seenVersions.add(picked.bizId)
                batchReferenceCards.push({
                  key: `${kind}:${ref.bizId}`,
                  relPath: picked.relPath,
                  title: ref.name,
                  subtitle: `${typeLabel} · ${viewKindTagLabel(picked.viewKind, kind)} · v${pad3(picked.versionNo)}${picked.isDefault ? ' · 默认' : ''}`,
                  missing: false,
                })
              }
            }
            for (const r of focusDetail.autoReferences ?? []) {
              if (!r.image) {
                batchReferenceCards.push({
                  key: `auto:${r.relationBizId}`,
                  relPath: null,
                  title: r.target.name,
                  subtitle: `自动引用 · ${r.source.name} → ${r.target.name} · 缺少已采用图`,
                  missing: true,
                })
                continue
              }
              if (seenVersions.has(r.image.versionBizId)) continue
              seenVersions.add(r.image.versionBizId)
              batchReferenceCards.push({
                key: `auto:${r.relationBizId}`,
                relPath: r.image.relPath,
                title: r.target.name,
                subtitle: `自动引用 · ${r.source.name} → ${r.target.name} · ${r.relationType === 'face' ? '面部特写' : r.relationType === 'body' ? '全身 / 三视图' : r.relationType} · ${viewKindTagLabel(r.image.viewKind, 'character')}`,
                missing: false,
              })
            }
          }
        return (
        <section className="wb08-center wb08-batch-workspace" aria-label="批量生成工作区">
          <div className="wb08-batch-head">
            <div>
                <b>{batch.kind === 'image' ? '批量首帧生成' : '批量视频生成'}</b>
                  <p className="muted">
                    已选 {ids.length} 镜 · 已编辑 {editedCount} 镜
                    {batch.kind === 'video' && (
                      <>
                        {' · '}
                        <span className="wb08-batch-note">没有首帧的分镜任务不会被提交</span>
                      </>
                    )}
                  </p>
            </div>
                <div className="row-actions">
                  <button className="ghost" disabled={batchBusy || batchImportBusy} onClick={closeBatchWorkspace}>取消</button>
                  <button
                    className="primary"
                    disabled={batchBusy || batchImportBusy || (batch.kind === 'video' && ids.length > 0
                      && batchVideoMissingIds.length === ids.length)}
                  title={batch.kind === 'video' && ids.length > 0
                    && batchVideoMissingIds.length === ids.length
                    ? '选中的镜头还没有已采用的首帧'
                    : undefined}
                  onClick={() => void submitBatch()}
                >
                  {batchBusy ? '提交中…' : batch.kind === 'image' ? '确认生成首帧' : '确认生成视频'}
                </button>
              </div>
              </div>
              <div className="wb08-batch-workspace-body">
            <div className="wb08-batch-params">
              <label className="wb08-modal-field">
                <span>模型（留空 = 默认）</span>
                <input value={batchParams.model} onChange={(e) => setBatchParams((p) => ({ ...p, model: e.target.value }))} />
              </label>
              {batch.kind === 'image' ? (
                <>
                  <label className="wb08-modal-field">
                    <span>尺寸</span>
                    <input value={batchParams.size} onChange={(e) => setBatchParams((p) => ({ ...p, size: e.target.value }))} placeholder="留空自动（按提示词比例）" />
                  </label>
                  <label className="wb08-modal-field">
                    <span>画面比例</span>
                    <input value={batchParams.aspectRatio} onChange={(e) => setBatchParams((p) => ({ ...p, aspectRatio: e.target.value }))} placeholder="自动（按提示词比例）" />
                  </label>
                  <label className="wb08-modal-field">
                    <span>每镜张数</span>
                    <input type="number" min={1} max={8} value={batchParams.n} onChange={(e) => setBatchParams((p) => ({ ...p, n: Math.max(1, Number(e.target.value) || 1) }))} />
                  </label>
                </>
              ) : (
                <>
                  <label className="wb08-modal-field">
                    <span>时长（秒）</span>
                    <input type="number" min={1} value={batchParams.duration} onChange={(e) => setBatchParams((p) => ({ ...p, duration: Math.max(1, Number(e.target.value) || 1) }))} />
                  </label>
                  <label className="wb08-modal-field">
                    <span>画面比例</span>
                    <input value={batchParams.aspectRatio} onChange={(e) => setBatchParams((p) => ({ ...p, aspectRatio: e.target.value }))} placeholder="自动（按提示词比例）" />
                  </label>
                </>
              )}
            </div>

            <div className="wb08-batch-queue-editor">
              <aside className="wb08-batch-queue" aria-label="已选镜头队列">
                {ids.length === 0 && <p className="asset-empty">没有选中的镜头。</p>}
                {ids.map((shotBizId, index) => {
                  const loc = allShots.find((x) => x.shot.shotBizId === shotBizId)
                  const label = loc ? shotLabelOf(loc.episode, loc.shot) : shotBizId
                    const p = batchShotParams[shotBizId]
                    const promptEdited = isPromptEdited(shotBizId)
                    const countText = batch.kind === 'image' ? `${p?.n.trim() || batchParams.n} 张` : '1 条'
                    const videoCount = batchShotDetails[shotBizId]?.videos?.length ?? 0
                  return (
                    <button
                      type="button"
                      key={shotBizId}
                      className={`wb08-batch-queue-item${focusId === shotBizId ? ' on' : ''}`}
                      onClick={() => setBatchFocusShotId(shotBizId)}
                    >
                      <span className="wb08-batch-queue-top">
                        <b>{label}</b>
                        <span className="muted">预计 {countText}</span>
                      </span>
                      <span className="wb08-batch-queue-desc">
                        {loc?.shot.description || loc?.shot.dialogue || '（无描述）'}
                      </span>
                      <span className="wb08-batch-queue-tags">
                        <span className={`chip ${promptEdited ? 'c-pending' : ''}`}>
                          {promptEdited ? '提示词已编辑' : '自动提示词'}
                        </span>
                          {hasOverride(shotBizId) && <span className="chip c-pending">逐镜参数</span>}
                          {batch.kind === 'image' && batchUseTempRefs[shotBizId] && <span className="chip c-ok">临时参考</span>}
                            {batch.kind === 'video' && batchVideoMissingIds.includes(shotBizId) && (
                              <span className="chip c-missing">缺少首帧</span>
                            )}
                            {batch.kind === 'video' && videoCount > 0 && (
                              <span className="chip">已有视频 {videoCount}</span>
                            )}
                        {index === 0 && ids.length > 1 ? <span className="muted">起始镜头</span> : null}
                      </span>
                    </button>
                  )
                })}
              </aside>

              {focusId ? (
                <div className="wb08-batch-editor" key={focusId} aria-label="当前镜头生成配置">
                  <header className="wb08-batch-editor-head">
                    <div>
                      <strong>{focusLabel}</strong>
                      <span className="asset-meta">
                        {focusLoc ? `${sceneLabelOf(focusLoc.scene)}${focusLoc.scene.name ? ` · ${focusLoc.scene.name}` : ''}` : '（无场次）'}
                      </span>
                    </div>
                      <div className="row-actions">
                        <span className="muted wb08-batch-editor-status">
                          {focusDetail
                            ? `已有首帧：已采用 ${focusAdopted} · 候选 ${focusCandidate}`
                              + (batch.kind === 'video' ? ` · 已有视频 ${focusDetail.videos?.length ?? 0} 条` : '')
                            : '正在读取首帧状态…'}
                        </span>
                        {batch.kind === 'video' && (
                          <button
                            type="button"
                            className="ghost asset-mini"
                            disabled={!focusDetail || batchImportBusy || batchBusy}
                            title="选择本地视频（mp4 / mov）导入当前聚焦镜头，作为待审核视频版本"
                            onClick={() => void importBatchFocusVideo()}
                          >{batchImportBusy ? '导入中…' : '导入视频'}</button>
                        )}
                      </div>
                  </header>

                  <div className="wb08-batch-editor-lower">
                      <div className="wb08-batch-prompt-col">
                          {focusDetail && batchReferenceCards.length > 0 && (
                            <div className="wb08-batch-refs-above">
                              <div className="wb08-batch-refs-head">
                                <span>引用资产</span>
                                <span className="muted">自动确定 · 不可手动更改</span>
                              </div>
                              <div className="wb08-batch-reference-gallery">
                                  {batchReferenceCards.map((card) => (
                                    <div
                                      className={`wb08-batch-reference-card${card.missing ? ' missing' : ''}`}
                                      key={card.key}
                                      title={`${card.title} · ${card.subtitle}`}
                                    >
                                      <span className="wb08-batch-reference-thumb">
                                        {card.missing
                                          ? <span className="asset-thumb-ph">缺图</span>
                                          : card.relPath && thumbs[card.relPath]
                                            ? <img src={thumbs[card.relPath]} alt={card.title} />
                                            : <span className="asset-thumb-ph">…</span>}
                                      </span>
                                      <span className="wb08-batch-reference-meta">
                                        <b>{card.title}</b>
                                        <span className="muted">{card.subtitle}</span>
                                      </span>
                                    </div>
                                  ))}
                              </div>
                            </div>
                          )}
                        <div className="wb08-batch-prompt-section">
                        <div className="wb08-batch-prompt-head">
                          <span>提示词</span>
                          <span className="muted">
                            来源：{focusPromptSourceLabel}
                            {focusPromptEdited ? ' · 已手动编辑' : ' · 自动带出，可直接修改'}
                          </span>
                        </div>
                          <textarea
                            ref={batchShotPromptTextareaRef}
                            rows={2}
                            value={focusDetail ? focusPromptBase.text : ''}
                          disabled={!focusDetail}
                          onChange={(e) => setBatchShotPrompts((prev) => ({ ...prev, [focusId]: e.target.value }))}
                          placeholder={focusDetail ? '该镜头没有可用提示词，请在这里填写本镜首帧提示词' : '提示词读取中…'}
                        />
                        <div className="wb08-batch-prompt-tools">
                          <button
                            type="button"
                            className="ghost asset-mini"
                            disabled={!focusPromptEdited}
                            onClick={() => setBatchShotPrompts((prev) => {
                              const next = { ...prev }
                              delete next[focusId]
                              return next
                            })}
                          >
                            恢复自动提示词
                          </button>
                        </div>
                        <div className="wb08-batch-preview">
                          <span>最终提示词（生成时实际发送）</span>
                          <pre>{focusPromptFinal || '（暂无提示词，该镜头会在提交时跳过并说明原因）'}</pre>
                        </div>
                      </div>

                      <details className="wb08-batch-shot-params">
                        <summary>逐镜参数（留空沿用批次设置）</summary>
                        <div className="wb08-batch-params">
                          <label className="wb08-modal-field">
                            <span>模型</span>
                            <input value={focusParam.model} onChange={(e) => setFocusParam('model', e.target.value)} placeholder="沿用批次模型" />
                          </label>
                          {batch.kind === 'image' ? (
                            <>
                              <label className="wb08-modal-field">
                                <span>尺寸</span>
                                <input value={focusParam.size} onChange={(e) => setFocusParam('size', e.target.value)} placeholder="沿用批次尺寸" />
                              </label>
                              <label className="wb08-modal-field">
                                <span>画面比例</span>
                                <input value={focusParam.aspectRatio} onChange={(e) => setFocusParam('aspectRatio', e.target.value)} placeholder="自动（按提示词比例）" />
                              </label>
                              <label className="wb08-modal-field">
                                <span>本镜张数</span>
                                <input type="number" min={1} max={8} value={focusParam.n} onChange={(e) => setFocusParam('n', e.target.value)} placeholder={`沿用批次（${batchParams.n}）`} />
                              </label>
                            </>
                          ) : (
                            <>
                              <label className="wb08-modal-field">
                                <span>时长（秒）</span>
                                <input type="number" min={1} value={focusParam.duration} onChange={(e) => setFocusParam('duration', e.target.value)} placeholder={`沿用批次（${batchParams.duration}）`} />
                              </label>
                              <label className="wb08-modal-field">
                                <span>画面比例</span>
                                <input value={focusParam.aspectRatio} onChange={(e) => setFocusParam('aspectRatio', e.target.value)} placeholder="沿用批次比例" />
                              </label>
                            </>
                          )}
                        </div>
                      </details>
                    </div>

                    <div className="wb08-batch-refs-panel">
                        <div className="wb08-batch-refs-head">
                          <span>分镜资产</span>
                          <span className="muted">首帧图 / 视频</span>
                        </div>
                        {focusDetail ? (
                          <div className="wb08-batch-shot-assets">
                            <section className="wb08-batch-asset-section">
                              <div className="wb08-batch-asset-section-head">
                                <b>首帧图</b>
                                <span className="muted">{focusDetail.versions.filter((v) => v.mediaType === 'image').length} 张</span>
                              </div>
                              {focusDetail.versions.filter((v) => v.mediaType === 'image').length === 0 ? (
                                <p className="muted">这个镜头还没有首帧图；可在批量中生成首帧，或先到分镜工作台单镜生成。</p>
                              ) : (
                                <div className="wb08-batch-asset-grid">
                                  {focusDetail.versions.filter((v) => v.mediaType === 'image').map((v) => (
                                    <button
                                      type="button"
                                      className="wb08-batch-asset-card"
                                      key={v.bizId}
                                      title={`${zhId(v.bizId)} · ${v.reviewStatus}`}
                                      onClick={() => setPendingPreview({ relPath: v.relPath, title: `${focusLabel} · 首帧 ${zhId(v.bizId)}` })}
                                    >
                                      <span className="wb08-batch-asset-thumb">
                                        {thumbs[v.relPath]
                                          ? <img src={thumbs[v.relPath]} alt={v.fileName} />
                                          : <span className="asset-thumb-ph">无预览</span>}
                                      </span>
                                      <span className="wb08-batch-asset-meta">
                                        <span>版本{pad3(v.versionNo)}</span>
                                        <span className={`chip ${v.reviewStatus === 'adopted' ? 'c-ok' : v.reviewStatus === 'candidate' ? 'c-pending' : ''}`}>
                                          {v.reviewStatus === 'adopted' ? '已采用' : v.reviewStatus === 'candidate' ? '候选' : v.reviewStatus}
                                        </span>
                                      </span>
                                      {v.bizId === focusDetail.currentUseImage?.bizId && (
                                        <span className="chip c-ok wb08-batch-asset-current">当前使用</span>
                                      )}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </section>
                            <section className="wb08-batch-asset-section wb08-batch-asset-videos">
                              <div className="wb08-batch-asset-section-head">
                                <b>视频</b>
                                <span className="muted">{focusDetail.videos.length} 条</span>
                              </div>
                              {focusDetail.videos.length === 0 ? (
                                <p className="muted">这个镜头还没有视频；生成视频后会在对应镜头的视频生成页查看与保存。</p>
                              ) : (
                                <div className="wb08-batch-asset-grid">
                                  {focusDetail.videos.map((v) => (
                                <div className="wb08-batch-asset-card" key={v.bizId} title={`${zhId(v.bizId)} · ${v.reviewStatus}`}>
                                      <span className="wb08-batch-asset-thumb">
                                        {thumbs[v.relPath]
                                          ? <img src={thumbs[v.relPath]} alt={v.fileName} />
                                          : <span className="asset-thumb-ph">无预览</span>}
                                      </span>
                                      <span className="wb08-batch-asset-meta">
                                        <span>版本{pad3(v.versionNo)}</span>
                                        <span className={`chip ${v.reviewStatus === 'adopted' ? 'c-ok' : v.reviewStatus === 'pending_review' ? 'c-pending' : ''}`}>
                                          {v.reviewStatus === 'adopted' ? '已采用' : v.reviewStatus === 'pending_review' ? '待审核' : v.reviewStatus}
                                        </span>
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </section>
                          </div>
                        ) : (
                          <p className="muted">分镜资产读取中…</p>
                        )}
                      {batch.kind === 'image' && (
                        <>
                          <label className="wb08-inline-check" title="默认关闭；开启后与关联资产参考图合并发送，超过模型上限会明确提示">
                            <input
                              type="checkbox"
                              checked={!!batchUseTempRefs[focusId]}
                              disabled={!focusDetail || focusTempCount === 0}
                              onChange={(e) => setBatchUseTempRefs((prev) => ({ ...prev, [focusId]: e.target.checked }))}
                            />
                            <span>使用临时参考素材（本镜 {focusTempCount} 张）</span>
                          </label>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <p className="asset-empty">没有选中的镜头。</p>
              )}
            </div>
          </div>
        </section>
      )
    }

function renderInfoTab(): React.JSX.Element {
    if (!detail && loading) {
      // B-25：右侧详情骨架屏
      return (
        <div className="wb08-skel-pad" aria-busy="true" aria-label="正在载入镜头详情">
          <Skeleton lines={12} height={14} />
        </div>
      )
    }
    if (!detail) return <p className="empty">从左侧选一个镜头</p>
    return (
      <div className="wb08-form">
        <label>
          <span>镜头编号</span>
          <input
            type="number"
            min={1}
            value={form.shotNumber ?? ''}
            onChange={(e) => setField('shotNumber', e.target.value === '' ? undefined : Number(e.target.value))}
          />
        </label>
        <label>
          <span>所属分集</span>
          <input readOnly value={current ? episodeLabelOf(current.episode) : ''} />
        </label>
        <label>
          <span>所属场次</span>
          <select
            value={form.sceneOccurrenceBizId ?? ''}
            onChange={(e) => setField('sceneOccurrenceBizId', e.target.value || null)}
          >
            <option value="">（未分场）</option>
            {(currentEpisode?.scenes ?? []).filter((s) => s.sceneOccurrenceBizId).map((s) => (
              <option key={String(s.sceneOccurrenceBizId)} value={String(s.sceneOccurrenceBizId)}>
                {sceneLabelOf(s)} {s.name ?? ''}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>景别</span>
          <select value={form.shotSize ?? ''} onChange={(e) => setField('shotSize', e.target.value || null)}>
            <option value="">（空）</option>
            {optionList(SHOT_SIZES, form.shotSize ?? null).map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
        <label>
          <span>镜头角度</span>
          <select value={form.cameraAngle ?? ''} onChange={(e) => setField('cameraAngle', e.target.value || null)}>
            <option value="">（空）</option>
            {optionList(CAMERA_ANGLES, form.cameraAngle ?? null).map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
        <label>
          <span>运镜方式</span>
          <select value={form.cameraMovement ?? ''} onChange={(e) => setField('cameraMovement', e.target.value || null)}>
            <option value="">（空）</option>
            {optionList(CAMERA_MOVEMENTS, form.cameraMovement ?? null).map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
        <label>
          <span>画面描述</span>
          <textarea
            className="wb08-desc"
            value={form.description ?? ''}
            onChange={(e) => setField('description', e.target.value || null)}
          />
        </label>
        <label>
          <span>台词</span>
          <textarea
            value={form.dialogue ?? ''}
            onChange={(e) => setField('dialogue', e.target.value || null)}
          />
        </label>
        <label>
          <span>声音说明</span>
          <textarea
            value={form.soundNote ?? ''}
            onChange={(e) => setField('soundNote', e.target.value || null)}
            placeholder="环境声、动作声等"
          />
        </label>
        <label>
          <span>镜头时长（秒）</span>
          <input
            type="number"
            min={0.1}
            step={0.1}
            value={form.duration ?? ''}
            onChange={(e) => setField('duration', e.target.value === '' ? null : Number(e.target.value))}
          />
          {isShotDurationMissing(form.duration) && (
            <em className="chip c-missing" title="台词与镜头时长要在拆镜时同时定死；补齐后才能生成 / 交付">
              {DURATION_MISSING_LABEL}（生成与交付会阻断）
            </em>
          )}
        </label>

        {/* 硬约束 3（E-06）：音色是拆镜输入；默认来自角色，这一镜可以覆盖 */}
        <fieldset className="wb08-voice">
          <legend>角色音色（默认用角色设定，可单镜覆盖）</legend>
          <label>
            <span>指定角色</span>
            <select
              value={form.voice?.characterBizId ?? ''}
              onChange={(e) => setField('voice', {
                characterBizId: e.target.value || null,
                description: form.voice?.description ?? null,
              })}
            >
              <option value="">（按镜头关联角色顺序取第一个有音色的）</option>
              {detail.characters.map((c) => (
                <option key={c.bizId} value={c.bizId}>{c.name}</option>
              ))}
            </select>
          </label>
          <label>
            <span>音色覆盖描述</span>
            <textarea
              value={form.voice?.description ?? ''}
              placeholder="留空 = 用角色默认音色"
              onChange={(e) => setField('voice', {
                characterBizId: form.voice?.characterBizId ?? null,
                description: e.target.value || null,
              })}
            />
          </label>
          <p className="wb08-tip">
            {detail.shot.voice.source === 'shot'
              ? '当前：单镜覆盖生效'
              : detail.shot.voice.source === 'character'
                ? `当前：角色默认${detail.shot.voice.characterName ? `（${detail.shot.voice.characterName}）` : ''}`
                : '当前：未设置（生成时快照会明确记录，不会伪造音色）'}
          </p>
        </fieldset>

        <div className={`wb08-save-state ${saveState === 'error' ? 'bad' : saveState === 'saved' ? 'ok' : ''}`}>
          {saveState === 'saving' ? '保存中…' : saveState === 'dirty' ? '待保存（停止输入 800ms 后自动保存）' : saveMsg || '修改后自动保存'}
        </div>
        {detail.versions.some((v) => v.mediaType === 'image') && (
            <p className="wb08-tip">镜头内容已修改时，现有首帧不会自动更新；如需匹配新描述，请重新生成首帧。</p>
        )}
      </div>
    )
  }

  function renderRefsTab(): React.JSX.Element {
    if (!detail && loading) {
      // B-25：右侧资产引用骨架屏
      return (
        <div className="wb08-skel-pad" aria-busy="true" aria-label="正在载入资产引用">
          <Skeleton lines={10} height={14} />
        </div>
      )
    }
    if (!detail) return <p className="empty">从左侧选一个镜头</p>
    const assetOf = (id: string): AssetSummary | undefined =>
      assets.find((a) => a.assetBizId === id)
      const allSections: {
      kind: 'character' | 'scene' | 'prop'
      label: string
      refs: { bizId: string; name: string }[]
    }[] = [
      { kind: 'character', label: '角色', refs: detail.characters },
      { kind: 'scene', label: '场景', refs: detail.scenes },
        { kind: 'prop', label: '道具', refs: detail.props },
      ]
      const sections = allSections.filter((sec) => sec.refs.length > 0)
      return (
        <div className="wb08-refs">
          {sections.length === 0 && <p className="empty">暂无引用资产</p>}
          {sections.map((sec) => (
          <div className="wb08-ref-section" key={sec.kind}>
            <div className="wb08-ref-head">
              <b>{sec.label}</b>
              <button className="ghost" disabled={busy !== null} onClick={() => void openPicker(sec.kind)}>
                + 添加{sec.label}
              </button>
            </div>
            {sec.refs.map((ref) => {
              const asset = assetOf(ref.bizId)
              const thumb = asset?.defaultVersion ? thumbs[asset.defaultVersion.relPath] : undefined
              const key = refKey(sec.kind, ref.bizId)
              const open = !!refOpen[key]
              const loading = refImagesBusy === key
              const images = refImages[key] ?? []
              const adopted = images.filter((v) => v.reviewStatus === 'adopted')
              const picked = refPicks[key] ?? ''
              const pickedVersion = adopted.find((v) => v.bizId === picked) ?? null
              const def = asset?.defaultVersion ?? null
              return (
                <div className="wb08-ref-card" key={ref.bizId}>
                  <button
                    className="wb08-ref-thumb"
                    title={asset ? '在资产工作台打开' : '资产记录不存在'}
                    onClick={() => { if (asset) onOpenAsset?.(asset.assetType, ref.bizId) }}
                  >
                    {thumb ? <img src={thumb} alt={ref.name} /> : <span className="wb08-noimg">无图</span>}
                  </button>
                  <div className="wb08-ref-meta">
                    <b>{ref.name}</b>
                          <span className="muted">{zhId(ref.bizId)}</span>
                    <span className="muted">
                        {pickedVersion
                          ? `已选 ${versionTag(pickedVersion.versionNo, pickedVersion.bizId)}`
                          : def
                            ? `默认图 ${versionTag(def.versionNo, def.bizId)}`
                            : '无可用已采用图'}
                      {' · '}
                      {asset?.status ?? '记录缺失'}
                    </span>
                    <button
                      className="ghost wb08-ref-expand"
                      disabled={busy !== null}
                        title="选择参考图版本"
                      onClick={() => void toggleRefImages(sec.kind, ref.bizId)}
                    >
                      {open ? '收起图片' : '展开图片 / 选择版本'}
                    </button>
                    {picked && (
                      <button
                        className="ghost wb08-ref-expand"
                        disabled={busy !== null}
                        title="回到「不显式选择」：生成时按默认图取，仍写入实际版本 ID"
                        onClick={() => setRefPicks((prev) => {
                          const next = { ...prev }
                          delete next[key]
                          return next
                        })}
                      >
                        恢复默认
                      </button>
                    )}
                  </div>
                  <Tooltip content="解除引用（只删关系）">
                    <button
                      className="wb08-icon"
                      disabled={busy !== null}
                      aria-label="解除引用"
                      onClick={() => void removeRef(sec.kind, ref.bizId)}
                    >×</button>
                  </Tooltip>
                  {open && (
                    <div className="wb08-ref-images">
                        {loading && <p className="empty">正在读取已采用图片…</p>}
                      {!loading && adopted.length === 0 && (
                        <p className="empty">
                            这个资产还没有已采用图片；可以继续按默认行为生成，或先去资产工作台采用一张。
                        </p>
                      )}
                      {!loading && adopted.map((v) => (
                        <button
                          key={v.bizId}
                          type="button"
                          className={`wb08-ref-img${picked === v.bizId ? ' on' : ''}`}
                          aria-pressed={picked === v.bizId}
                          title={`${v.bizId} · ${viewKindTagLabel(v.viewKind, sec.kind)}`}
                          onClick={() => setRefPicks((prev) => ({ ...prev, [key]: v.bizId }))}
                        >
                          <span className="wb08-ref-img-thumb">
                            {thumbs[v.relPath]
                              ? <img src={thumbs[v.relPath]} alt={v.fileName} />
                              : <span className="wb08-noimg">无预览</span>}
                          </span>
                          <span className="mono">{versionTag(v.versionNo, v.bizId)}</span>
                          <span className="muted">{viewKindTagLabel(v.viewKind, sec.kind)}</span>
                          {v.isDefault && <span className="chip c-ok">默认</span>}
                        </button>
                      ))}
                      {refError && <p className="wb08-bad">{refError}</p>}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ))}
        <div className="wb08-ref-section">
          <div className="wb08-ref-head">
            <b>参考素材（不进入资产库）</b>
            <div className="row-actions">
              <button className="ghost" disabled={busy !== null} onClick={() => void importTempRefs()}>
                + 本地图片
              </button>
              <button className="ghost" disabled={busy !== null} onClick={() => void openRefPicker()}>
                + 其他镜头已采用图
              </button>
            </div>
          </div>
          {(detail?.refs ?? []).length === 0 && (
            <p className="empty">
              还没有参考素材。这里的图片只作生成参考，不建资产版本、不参与采用 / 默认。
            </p>
          )}
          {(detail?.refs ?? []).map((ref) => (
            <div className="wb08-ref-card" key={ref.bizId}>
              <div className="wb08-ref-thumb">
                {thumbs[ref.relPath]
                  ? <img src={thumbs[ref.relPath]} alt={ref.bizId} />
                  : <span className="wb08-noimg">无预览</span>}
              </div>
              <div className="wb08-ref-meta">
                <b>{ref.sourceKind === 'shotVersion'
                  ? `来自镜头 ${ref.sourceShotLabel ?? ref.sourceShotBizId ?? ''} 的已采用图`
                  : '本地导入'}</b>
                      <span className="muted">{zhId(ref.bizId)}</span>
                <span className="muted mono">{ref.sha256.slice(0, 12)}…</span>
              </div>
              <Tooltip content="移除参考素材（文件保留）">
                <button
                  className="wb08-icon"
                  disabled={busy !== null}
                  aria-label="移除参考素材"
                  onClick={() => void removeTempRef(ref)}
                >×</button>
              </Tooltip>
            </div>
          ))}
        </div>
      </div>
    )
  }

  /**
   * 资产选择弹窗（640×560）。B-28：每项可直接跳到 UI-06 编辑资产；
   * 由 Shell 记录「从分镜进入资产」，资产页因此带「返回分镜工作台」入口。
   */
  function renderPickerModal(): React.JSX.Element | null {
    if (!picker) return null
    return (
      <Modal
        title={`添加${typeLabel(picker.kind)}`}
        width={640}
        height={560}
        onClose={() => setPicker(null)}
        footer={(
          <>
            <span className="muted">已选 {picker.selected.length}</span>
            <button className="ghost" onClick={() => setPicker(null)}>取消</button>
            <button className="primary" disabled={picker.selected.length === 0 || busy === 'picker'} onClick={() => void submitPicker()}>
              {busy === 'picker' ? '添加中…' : '确认添加'}
            </button>
          </>
        )}
      >
        <div className="wb08-picker-tabs">
          {(['character', 'scene', 'prop'] as AssetType[]).map((t) => (
            <button
              key={t}
              className={picker.filter === t ? 'on' : 'ghost'}
              onClick={() => setPicker({ ...picker, filter: t, search: '' })}
            >{typeLabel(t)}</button>
          ))}
        </div>
        <input
          className="wb08-search wb08-picker-search"
          placeholder="搜索资产名称 / 编号"
          value={picker.search}
          onChange={(e) => setPicker({ ...picker, search: e.target.value })}
        />
        <div className="wb08-picker-list">
          {refPickerVisible.length === 0 && <p className="empty">没有匹配的资产</p>}
          {refPickerVisible.map((a) => {
            const checked = picker.selected.includes(a.assetBizId)
            const thumb = a.defaultVersion ? thumbs[a.defaultVersion.relPath] : undefined
            return (
              <div
                key={a.assetBizId}
                role="button"
                tabIndex={0}
                className={`wb08-picker-item${checked ? ' on' : ''}`}
                onClick={() => {
                  const next = checked
                    ? picker.selected.filter((x) => x !== a.assetBizId)
                    : [...picker.selected, a.assetBizId]
                  setPicker({ ...picker, selected: next })
                }}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' && e.key !== ' ') return
                  e.preventDefault()
                  const next = checked
                    ? picker.selected.filter((x) => x !== a.assetBizId)
                    : [...picker.selected, a.assetBizId]
                  setPicker({ ...picker, selected: next })
                }}
              >
                <span className="wb08-picker-check">{checked ? '✓' : ''}</span>
                <span className="wb08-picker-thumb">
                  {thumb ? <img src={thumb} alt={a.name} /> : <span className="wb08-noimg">无图</span>}
                </span>
                <span className="wb08-picker-meta">
                  <b>{a.name}</b>
                        <span className="muted">{zhId(a.assetBizId)}</span>
                  <span className="muted">默认图片：{a.defaultVersion ? '已设置' : '（无）'} · {a.status}</span>
                  {/* B-28：需要编辑资产时跳转 UI-06；返回时由 Shell 提供「返回分镜工作台」 */}
                  <button
                    className="wb08-picker-open"
                    title="在资产工作台打开这个资产；返回后镜头选择保持不变"
                    onClick={(e) => {
                      e.stopPropagation()
                      onOpenAsset?.(a.assetType, a.assetBizId)
                    }}
                  >在资产工作台打开 ›</button>
                </span>
              </div>
            )
          })}
        </div>
        <p className="muted">只建立镜头与资产的引用关系，不复制资产；缺资产不会锁死工作台。</p>
      </Modal>
    )
  }

  /**
   * 首帧生成工作区 —— R-040：首帧生成在分镜工作区内打开（不是独立路由、不是弹窗）。
   *
   * 上下文固定为打开时的镜头（`gen.shotBizId` / `gen.shotLabel`）：
   * 「返回到分镜工作台」关掉工作区回到同一镜头，选中态与展开树都不丢。
   */
  const refPickerVisible = useMemo(() => {
    if (!picker) return []
    const q = picker.search.trim().toLowerCase()
    return assets.filter((a) => {
      if (a.assetType !== picker.filter) return false
      if (!q) return true
      return a.name.toLowerCase().includes(q) || a.assetBizId.toLowerCase().includes(q)
    })
  }, [picker, assets])

  const moveTargets = useMemo(() => {
    if (!moveDialog) return []
    if (moveDialog.kind === 'shot') {
      return tree.episodes.flatMap((ep) =>
        ep.scenes
          .filter((s) => s.sceneOccurrenceBizId && s.sceneOccurrenceBizId !== moveDialog.currentId)
          .map((s) => ({
            id: String(s.sceneOccurrenceBizId),
            label: `${episodeLabelOf(ep)} / ${sceneLabelOf(s)} ${s.name ?? ''}`,
          })))
    }
    return tree.episodes
      .filter((ep) => ep.episodeBizId !== moveDialog.currentId)
      .map((ep) => ({ id: ep.episodeBizId, label: `${episodeLabelOf(ep)} ${ep.title ?? ''}` }))
  }, [moveDialog, tree])

  // R-040：首帧生成在分镜工作区内打开 —— 整个工作台区域换成生成工作区，
  // 返回时回到同一镜头（不做独立路由，也不再用弹窗）。

  return (
    <div className="wb08-page">
      <div className="wb08-toolbar">
        <div className="wb08-toolbar-left">
          <span className="wb08-page-name">分镜工作台</span>
          <span className="page-subtitle wb08-page-subtitle">管理分集、场次、镜头与首帧</span>
        </div>
      </div>

      <div className="wb08-tabbar">
        <select
          className="wb08-ep-select"
          value={filterEpisodeId}
          onChange={(e) => changeEpisodeFilter(e.target.value)}
          title="筛选分集"
        >
          <option value={WB08_ALL_SCOPE}>全部分集</option>
          {tree.episodes.map((ep) => (
            <option key={ep.episodeBizId} value={ep.episodeBizId}>
              {episodeLabelOf(ep)}{ep.title ? ` ${ep.title}` : ''}
            </option>
          ))}
        </select>
        <select
          className="wb08-scene-select"
          value={filterSceneId}
          onChange={(e) => changeSceneFilter(e.target.value)}
          title="筛选场次"
        >
          <option value={WB08_ALL_SCOPE}>全部场次</option>
          {filterSceneOptions.map((sc) => (
            <option key={sc.value} value={sc.value}>{sc.label}</option>
          ))}
        </select>
        <button className="asset-btn-104" onClick={() => void openImport()} disabled={busy !== null}>导入分镜</button>
          <button
            className="asset-btn-104"
          onClick={() => {
            if (!episodeId) { setNotice('先创建分集和场次'); return }
            if (!sceneId) { setNotice('先创建场次'); return }
            openShotCreate(episodeId, sceneId)
          }}
            disabled={busy !== null}
          >添加镜头</button>
          <button className="asset-btn-104" onClick={openEpisodeCreate} disabled={busy !== null}>新建分集</button>
          <button
            className="asset-btn-104"
            onClick={() => { if (episodeId) openSceneCreate(episodeId) }}
            disabled={!episodeId || busy !== null}
          >新建场次</button>
          <button
            className="asset-btn-104"
            onClick={() => { if (episodeId && sceneId) openShotCreate(episodeId, sceneId) }}
            disabled={!episodeId || !sceneId || busy !== null}
          >新建镜头</button>
        </div>

      {error && <div className="wb08-banner bad">{error}<Tooltip content="关闭提示"><button className="wb08-banner-x" aria-label="关闭提示" onClick={() => setError(null)}>×</button></Tooltip></div>}
      {notice && <div className="wb08-banner ok">{notice}<Tooltip content="关闭提示"><button className="wb08-banner-x" aria-label="关闭提示" onClick={() => setNotice(null)}>×</button></Tooltip></div>}

      <div className="wb08-body">
        {leftCollapsed ? (
          <div className="wb08-rail">
            <button
              className="wb08-rail-btn"
              title="展开分镜列表"
              onClick={() => {
                const avail = window.innerWidth - 216 - 420 - 2
                  const max = Math.min(WB_LEFT_SPEC.max, avail - (rightCollapsed ? 40 : rightWidth))
                  setLeftWidth(Math.max(WB_LEFT_SPEC.min, Math.min(leftWidth, max)))
                setLeftCollapsed(false)
              }}
              >分镜列表 ›</button>
              <button
                className="wb08-rail-btn wb08-rail-batch"
                disabled={batch !== null || selectedShots.size === 0 || busy !== null || batchBusy}
                title={selectedShots.size === 0 ? '先展开分镜列表并勾选镜头' : `批量生成已选 ${selectedShots.size} 镜的首帧`}
                onClick={() => openBatch('image')}
              >批量首帧</button>
              <button
                className="wb08-rail-btn wb08-rail-batch"
                disabled={batch !== null || selectedShots.size === 0 || busy !== null || batchBusy}
                title={selectedShots.size === 0 ? '先展开分镜列表并勾选镜头' : `批量生成已选 ${selectedShots.size} 镜的视频`}
                onClick={() => openBatch('video')}
              >批量视频</button>
            </div>
        ) : (
            <aside className="wb08-left" style={{ width: leftWidth, flexBasis: leftWidth }}>
              <div className="wb08-left-head">
                <Tooltip content="折叠分镜列表">
                  <button className="wb08-icon" aria-label="折叠分镜列表" onClick={() => setLeftCollapsed(true)}>‹</button>
                </Tooltip>
                <input
                  className="wb08-search"
                  placeholder="搜索镜头编号 / 描述 / 台词"
                  aria-label="搜索分镜"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <div className="wb08-filterbar" role="group" aria-label="镜头筛选与批量操作">
                <button
                  type="button"
                  className={`wb08-filter${failedOnly ? ' on' : ''}`}
                  aria-pressed={failedOnly}
                  title="只显示最近一次生成有失败的镜头"
                  onClick={() => setFailedOnly((v) => !v)}
                >
                  生成失败
                </button>
                <button
                  type="button"
                  className="wb08-filter"
                  disabled={batch !== null || selectedShots.size === 0 || busy !== null}
                  title={selectedShots.size === 0 ? '先在列表中勾选镜头' : `批量生成已选 ${selectedShots.size} 镜的首帧`}
                  onClick={() => openBatch('image')}
                >
                  批量首帧
                </button>
                <button
                  type="button"
                  className="wb08-filter"
                  disabled={batch !== null || selectedShots.size === 0 || busy !== null}
                  title={selectedShots.size === 0 ? '先在列表中勾选镜头' : `批量生成已选 ${selectedShots.size} 镜的视频`}
                  onClick={() => openBatch('video')}
                >
                  批量视频
                </button>
              </div>
              <div className="wb08-selectbar" role="group" aria-label="镜头选择">
                  <span className="muted">已选 <b>{selectedShots.size}</b> 镜</span>
                  <button
                    type="button"
                    className="ghost"
                    disabled={batch !== null || filteredShotIds.length === 0}
                    title="全选当前筛选列表中的所有镜头"
                    onClick={() => setSelectedShots(new Set(filteredShotIds))}
                  >
                    全选
                  </button>
                  <button
                    type="button"
                    className="ghost"
                    disabled={batch !== null || selectedShots.size === 0}
                  onClick={() => setSelectedShots(new Set())}
                >清空选择</button>
              </div>
            {renderTree()}
          </aside>
        )}

        <div
          className="wb08-resizer"
          title="拖动调整左栏宽度"
          onPointerDown={(e) => {
            e.preventDefault()
            dragRef.current = { side: 'left', startX: e.clientX, startW: leftWidth }
            document.body.classList.add('wb08-resizing')
          }}
        />

            {batch ? renderBatchWorkspace() : renderCenter()}

          {!batch && !rightCollapsed && (
            <>
              <div className="wb08-detail-backdrop" onClick={() => setRightCollapsed(true)} />
              <aside className="wb08-right wb08-detail-drawer" style={{ width: rightWidth }} aria-label="镜头详情">
                <div className="wb08-tabs">
                  <button className={rightTab === 'info' ? 'on' : ''} onClick={() => setRightTab('info')}>镜头信息</button>
                  <button className={rightTab === 'refs' ? 'on' : ''} onClick={() => setRightTab('refs')}>
                    资产引用<span className="wb08-count">{detail ? detail.characters.length + detail.scenes.length + detail.props.length : 0}</span>
                  </button>
                  <Tooltip content="收起镜头详情">
                    <button className="wb08-icon" aria-label="收起镜头详情" onClick={() => setRightCollapsed(true)}>›</button>
                  </Tooltip>
                </div>
                <div className="wb08-right-scroll">
                  {rightTab === 'info' ? renderInfoTab() : renderRefsTab()}
                </div>
              </aside>
            </>
          )}
        </div>

      {/* ---- 表单弹窗 ---- */}
      {dialog && (
        <Modal
          title={dialog.title}
          width={dialog.width}
          height={dialog.height}
          onClose={() => setDialog(null)}
          footer={(
            <>
              <button className="ghost" onClick={() => setDialog(null)}>取消</button>
              <button className="primary" disabled={busy === 'dialog'} onClick={() => void submitDialog()}>
                {busy === 'dialog' ? '处理中…' : '确定'}
              </button>
            </>
          )}
        >
          {dialog.hint && <p className="muted">{dialog.hint}</p>}
          {/* B-24：创建场次补「所属分集」（默认当前分集，可改；空值不允许提交） */}
          {dialog.kind === 'scene-create' && (
            <label className="wb08-modal-field">
              <span>所属分集</span>
              <select
                value={dialog.episodeId ?? ''}
                onChange={(e) => setDialog({ ...dialog, episodeId: e.target.value })}
              >
                <option value="">（选择分集）</option>
                {tree.episodes.map((ep) => (
                  <option key={ep.episodeBizId} value={ep.episodeBizId}>
                    {episodeLabelOf(ep)}{ep.title ? ` ${ep.title}` : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          {dialog.fields.map((f, i) => (
            <label className="wb08-modal-field" key={f.label}>
              <span>{f.label}</span>
              <input
                type={f.number ? 'number' : 'text'}
                value={f.value}
                onChange={(e) => {
                  const fields = dialog.fields.slice()
                  fields[i] = { ...fields[i], value: e.target.value }
                  setDialog({ ...dialog, fields })
                }}
              />
            </label>
          ))}
        </Modal>
      )}

      {/* ---- 移动弹窗 ---- */}
      {moveDialog && (
        <Modal
          title={moveDialog.kind === 'shot' ? '移动镜头到其他场次' : '移动场次到其他分集'}
          width={520}
          height={300}
          onClose={() => setMoveDialog(null)}
          footer={(
            <>
              <button className="ghost" onClick={() => setMoveDialog(null)}>取消</button>
              <button className="primary" disabled={!moveDialog.targetId || busy === 'move'} onClick={() => void submitMove()}>
                {busy === 'move' ? '移动中…' : '确认移动'}
              </button>
            </>
          )}
        >
          <p className="muted">当前：{moveDialog.label}</p>
          <label className="wb08-modal-field">
            <span>目标{moveDialog.kind === 'shot' ? '场次' : '分集'}</span>
            <select
              value={moveDialog.targetId}
              onChange={(e) => setMoveDialog({ ...moveDialog, targetId: e.target.value })}
            >
              <option value="">（选择）</option>
              {moveTargets.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
            </select>
          </label>
          <p className="muted">移动只改结构关系和排序，不修改镜头内容。</p>
        </Modal>
      )}

      {/* ---- 删除确认 ---- */}
      {delInfo && (
        <Modal
          title={delInfo.kind === 'shot' ? '删除镜头' : delInfo.kind === 'scene' ? '删除场次' : '删除分集'}
          width={440}
          height={240}
          onClose={() => setDelInfo(null)}
          footer={(
            <>
              <button className="ghost" onClick={() => setDelInfo(null)}>取消</button>
              <button className="wb08-danger-btn" disabled={delBusy} onClick={() => void confirmDelete()}>
                {delBusy ? '删除中…' : '确认删除'}
              </button>
            </>
          )}
        >
          <p><b>{delInfo.label}</b></p>
          <div className="wb08-del-grid">
            <span>场次</span><b>{delInfo.sceneCount}</b>
            <span>镜头</span><b>{delInfo.shotCount}</b>
            <span>关联图片</span><b>{delInfo.imageCount}</b>
            <span>关联视频</span><b>{delInfo.videoCount}</b>
            <span>历史任务</span><b>{delInfo.taskCount}</b>
          </div>
          <p className="muted">删除为逻辑删除；历史任务记录和已生成文件不会自动物理删除。</p>
        </Modal>
      )}

      {/* ---- 切换镜头：保存失败 ---- */}
      {switchTarget && (
        <Modal
          title="当前镜头尚未保存"
          width={440}
          height={230}
          onClose={() => setSwitchTarget(null)}
          footer={(
            <>
              <button className="ghost" onClick={() => setSwitchTarget(null)}>取消</button>
              <button
                className="ghost"
                onClick={() => {
                  dirtyRef.current = false
                  setDirty(false)
                  setSaveState('idle')
                  setSaveMsg('')
                  const target = switchTarget
                  setSwitchTarget(null)
                  if (target) void openShot(target)
                }}
              >放弃修改并切换</button>
              <button
                className="primary"
                onClick={() => void (async () => {
                  const ok = await saveNowRef.current()
                  if (!ok) return
                  const target = switchTarget
                  setSwitchTarget(null)
                  if (target) await openShot(target)
                })()}
              >重试保存</button>
            </>
          )}
        >
          <p>{saveMsg || '保存失败，内容仍保留在表单里。'}</p>
          <p className="muted">不允许因切换镜头丢失未保存的修改：可以重试保存，或明确放弃这次修改。</p>
        </Modal>
      )}

      {/* ---- 批量逐镜结果 ---- */}
      {batchCloseConfirm && (
        <Modal
          title="放弃批量编辑？"
          width={460}
          height={220}
          onClose={() => setBatchCloseConfirm(false)}
          footer={(
            <>
              <button className="ghost" onClick={() => setBatchCloseConfirm(false)}>继续编辑</button>
              <button className="primary" onClick={discardBatchWorkspace}>放弃编辑</button>
            </>
          )}
        >
          <p>批量生成里还有未提交的逐镜提示词或参数修改，离开后这些修改不会提交。</p>
        </Modal>
      )}

      {/* ---- 从其他镜头选择参考图（按分集 / 镜头） ---- */}
      {refPick && (
        <Modal
          title="选择其他镜头的已采用首帧"
          width={640}
          height={560}
          onClose={() => { if (!refPick.busy) setRefPick(null) }}
          footer={(
            <>
              <span className="muted">已选 {refPick.selected.length}</span>
              <button className="ghost" disabled={refPick.busy} onClick={() => setRefPick(null)}>取消</button>
              <button
                className="primary"
                disabled={refPick.busy || refPick.selected.length === 0}
                onClick={() => void addPickedRefs()}
              >
                {refPick.busy ? '添加中…' : '加入参考素材'}
              </button>
            </>
          )}
        >
          <p className="muted">
            只列其他镜头「已采用」的图片；加入后只引用文件，不复制、不建资产版本。
          </p>
          {refPick.loading && <p className="muted">读取中…</p>}
          {refPick.error && <p className="wb08-bad">{refPick.error}</p>}
          {!refPick.loading && refPick.rows.length === 0 && (
            <p className="empty">其他镜头还没有已采用首帧。</p>
          )}
          <div className="wb08-picker-list">
            {refPick.rows.map((row) => {
              const checked = refPick.selected.includes(row.versionBizId)
              return (
                <label key={row.versionBizId} className={`wb08-picker-item${checked ? ' on' : ''}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => setRefPick({
                      ...refPick,
                      selected: checked
                        ? refPick.selected.filter((id) => id !== row.versionBizId)
                        : [...refPick.selected, row.versionBizId],
                    })}
                  />
                  <span className="wb08-picker-thumb">
                    {thumbs[row.relPath]
                      ? <img src={thumbs[row.relPath]} alt={row.versionBizId} />
                      : <span className="wb08-noimg">无图</span>}
                  </span>
                  <span>
                    <b>{row.episodeLabel} · {row.shotLabel}</b>
                    <span className="muted">{zhId(row.versionBizId)}</span>
                  </span>
                </label>
              )
            })}
          </div>
        </Modal>
      )}

      {/* ---- 资产选择 640×560 ---- */}
      {renderPickerModal()}

      {/* ---- 大图预览 1000×760 ---- */}
        {pendingPreview && (
          <Modal
            title={pendingPreview.title}
            width={900}
            height={700}
            onClose={() => setPendingPreview(null)}
            footer={<button className="primary" onClick={() => setPendingPreview(null)}>关闭</button>}
          >
            <div className="wb08-pending-preview">
              {thumbs[pendingPreview.relPath]
                ? <img src={thumbs[pendingPreview.relPath]} alt={pendingPreview.title} />
                : <span className="muted">预览读取中或无法读取</span>}
            </div>
          </Modal>
        )}

        {imagePreview && shotPreviewIndex >= 0 && shotPreviewItems[shotPreviewIndex] && (
          <AssetPreviewModal
            items={shotPreviewItems}
            index={shotPreviewIndex}
            onIndexChange={(i) => {
              const item = shotPreviewItems[i]
              if (item) setImagePreview({ key: item.key, index: i })
            }}
            onClose={() => setImagePreview(null)}
            onCompare={startCompareFromPreview}
          />
        )}
        {compareItems.length >= COMPARE_LIMIT && (
          <AssetCompareDialog items={compareItems} onClose={closeCompare} />
        )}

      {/* ---- 生成参数 ---- */}
      {paramsModal && (
        <Modal
          title="生成参数"
          width={560}
          height={420}
          onClose={() => setParamsModal(null)}
          footer={<button className="primary" onClick={() => setParamsModal(null)}>关闭</button>}
        >
          <div className="wb08-params">
              <div><span className="muted">版本</span><b>{zhId(paramsModal.version.bizId)}</b></div>
            <div><span className="muted">来源</span><b>{paramsModal.version.source === 'generated' ? '软件内生成' : '外部导入'}</b></div>
            <div><span className="muted">创建时间</span><b>{new Date(paramsModal.version.createdAt).toLocaleString()}</b></div>
          </div>
          {paramsModal.loading && <p className="muted">读取中…</p>}
          {paramsModal.error && <p className="wb08-bad">{paramsModal.error}</p>}
            {!paramsModal.loading && !paramsModal.error && !paramsModal.data && (
              <p className="empty">这个版本是外部导入的，没有生成任务参数。</p>
            )}
          {paramsModal.data && (
            <>
              <div className="wb08-params">
              <div><span className="muted">任务</span><b>{zhId(paramsModal.data.jobBizId)}</b></div>
                <div><span className="muted">模型</span><b>{paramsModal.data.providerId} / {paramsModal.data.modelId}</b></div>
                <div><span className="muted">提示词</span><span>{paramsModal.data.prompt}</span></div>
                {/* B-03：镜头详情可追溯「实际使用的资产图片版本」 */}
                <div>
                  <span className="muted">资产图片版本</span>
                  <b className="mono">
                    {Array.isArray(paramsModal.data.params.assetImageVersionIds)
                      && paramsModal.data.params.assetImageVersionIds.length > 0
                      ? (paramsModal.data.params.assetImageVersionIds as unknown[]).map(String).join('、')
                      : '（本镜没有资产图片版本）'}
                  </b>
                </div>
              </div>
              <pre className="wb08-pre">{JSON.stringify(paramsModal.data.params, null, 2)}</pre>
            </>
          )}
        </Modal>
      )}

      {/* ---- 导入镜头图片：预览 → 确认（B-04 / UI-08 §7.2） ---- */}
      {imgImp && (() => {
        const okCount = imgImp.items.filter((x) => x.ok).length
        const dupCount = imgImp.items.filter((x) => x.duplicate).length
        const badCount = imgImp.items.filter((x) => !x.ok && !x.duplicate).length
        return (
          <Modal
            title="导入镜头图片 · 预览"
            width={880}
            height={640}
            onClose={() => setImgImp(null)}
            footer={(
              <>
                <span className="muted">确认前不会复制文件、不会写库</span>
                <button className="ghost" disabled={imgImpBusy} onClick={() => setImgImp(null)}>取消</button>
                <button
                  className="primary"
                  disabled={imgImpBusy || okCount === 0}
                  title={okCount === 0 ? '没有可导入的图片' : ''}
                  onClick={() => void confirmImageImport()}
                >
                  {imgImpBusy ? '导入中…' : `确认导入（${okCount} 张）`}
                </button>
              </>
            )}
          >
            <div className="wb08-imp-summary">
              <span className="chip">目标镜头 {imgImp.targetLabel}</span>
              <span className="chip c-ok">可导入 {okCount}</span>
              {dupCount > 0 && <span className="chip c-pending">将跳过（内容相同）{dupCount}</span>}
              {badCount > 0 && <span className="chip c-missing">失败 {badCount}</span>}
              <span className="muted">逐文件检查；单个失败不会影响其它文件</span>
            </div>
            <div className="wb08-imgimp-list">
              {imgImp.items.map((it) => (
                <div className={`wb08-imgimp-row${it.ok ? '' : ' bad'}`} key={it.file}>
                  <span className="wb08-imgimp-thumb">
                    {it.thumbDataUrl
                      ? <img src={it.thumbDataUrl} alt={it.name} />
                      : <span className="wb08-noimg">无预览</span>}
                  </span>
                  <span className="wb08-imgimp-main">
                    <b title={it.file}>{it.name}</b>
                    <span className="mono muted wb08-imgimp-path" title={it.file}>{it.file}</span>
                  </span>
                  <span className="wb08-imgimp-dim">
                    {it.width && it.height ? `${it.width}×${it.height}` : '—'}
                  </span>
                  <span className="wb08-imgimp-size">{fmtBytes(it.size)}</span>
                  <span className={`chip ${it.ok ? 'c-ok' : it.duplicate ? 'c-pending' : 'c-missing'}`}>
                    {it.ok ? '可导入' : it.duplicate ? '将跳过' : '失败'}
                  </span>
                  <span className="wb08-imgimp-reason">{it.reason ?? ''}</span>
                </div>
              ))}
            </div>
          </Modal>
        )
      })()}

      {/* ---- 导入分镜 ---- */}
      {imp && (
        <Modal
          title="导入分镜 · 预览"
          width={860}
          height={620}
          onClose={() => setImp(null)}
          footer={(
            <>
              <label className="wb08-radio">
                <input type="radio" checked={impMode === 'skip'} onChange={() => setImpMode('skip')} />
                重复镜头跳过
              </label>
              <label className="wb08-radio">
                <input type="radio" checked={impMode === 'overwrite'} onChange={() => setImpMode('overwrite')} />
                重复镜头覆盖
              </label>
              <button className="ghost" onClick={() => setImp(null)}>取消</button>
              <button className="primary" disabled={impBusy} onClick={() => void commitImport()}>
                {impBusy ? '写入中…' : `确认导入（${imp.summary.newCount} 条）`}
              </button>
            </>
          )}
        >
          <div className="wb08-imp-summary">
            <span className="chip c-ok">新增 {imp.summary.newCount}</span>
            <span className="chip c-pending">冲突 / 覆盖时更新 {imp.summary.conflictCount}</span>
            <span className="chip c-missing">错误 {imp.summary.errorCount}</span>
            <span className="muted">共 {imp.summary.total} 行；错误行不会写入</span>
          </div>
          {imp.files.map((f) => (
            <div className="wb08-imp-file" key={f.fileName}>
              <b>{f.fileName}</b>
              <span className={`chip ${f.status === 'parsed' ? 'c-ok' : 'c-missing'}`}>
                {f.status === 'parsed' ? '已解析' : '解析失败'}
              </span>
              {f.storedRelPath && <span className="muted mono">{f.storedRelPath}</span>}
              {f.message && <span className="wb08-bad">{f.message}</span>}
            </div>
          ))}
          <div className="wb08-imp-table-wrap">
            <table className="wb08-imp-table">
              <thead>
                <tr>
                  <th>行</th><th>分集</th><th>场次</th><th>镜号</th><th>画面描述</th>
                  <th>景别</th><th>运镜</th><th>时长</th><th>状态 / 说明</th>
                </tr>
              </thead>
              <tbody>
                {imp.rows.map((row) => (
                  <tr key={`${row.index}-${row.shotNumber}`} className={row.status === 'error' ? 'bad' : row.status === 'conflict' ? 'warn' : ''}>
                    <td>{row.index}</td>
                    <td>{row.episodeLabel}</td>
                    <td>{row.sceneLabel}</td>
                    <td>{row.shotNumber || '—'}</td>
                    <td>{row.description}</td>
                    <td>{row.shotSize ?? '—'}</td>
                    <td>{row.cameraMovement ?? '—'}</td>
                    <td>{row.duration ?? '—'}</td>
                    <td>
                      <span className={`chip ${row.status === 'new' ? 'c-ok' : row.status === 'conflict' ? 'c-pending' : 'c-missing'}`}>
                        {row.status === 'new' ? '可导入' : row.status === 'conflict' ? '冲突' : '错误'}
                      </span>
                      {row.messages.length > 0 && <span className="muted"> {row.messages.join('；')}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
            {impReport && (
              <div className="wb08-imp-report">
                新增 {impReport.created} · 更新 {impReport.updated} · 跳过 {impReport.skipped}
                {impReport.errors.length > 0 && <span className="wb08-bad"> · {impReport.errors.length} 行失败</span>}
              </div>
            )}
          </Modal>
        )}
        {gen && detail && (
          <ShotGenModal
            root={r}
            shotBizId={gen.shotBizId}
            shotLabel={gen.shotLabel}
            initialPrompt={gen.initialPrompt}
            autoPrompt={gen.autoPrompt}
            detail={detail}
            assets={assets}
            assetRefs={refPicksOf(detail)}
            onClose={() => setGen(null)}
            onSubmitted={({ count }) => {
              setGen(null)
              setNotice(`已提交 ${count} 个首帧生成任务，完成后会出现在待保存首帧中`)
            }}
            onSettled={(message) => {
              if (message) {
                setNotice(null)
                setError(`提交首帧生成失败：${message}`)
              } else {
                void reloadAfterImage()
              }
            }}
            />
          )}
          {videoGenOpen && detail && videoGenOpen.shotBizId === detail.shot.shotBizId && (
            <VideoGenModal
              root={r}
              shotBizId={videoGenOpen.shotBizId}
              shotLabel={videoGenOpen.shotLabel}
              assetRefs={refPicksOf(detail)}
              onClose={() => setVideoGenOpen(null)}
              onSubmitted={({ count }) => {
                setVideoGenOpen(null)
                setNotice(`已提交 ${count} 个视频生成任务，完成后会出现在视频区`)
              }}
              onSettled={(message) => {
                if (message) {
                  setNotice(null)
                  setError(`提交视频生成失败：${message}`)
                } else {
                  void reloadAfterImage()
                }
              }}
            />
          )}
          {videoPreview && (
            <Modal
              title={`视频播放 · ${videoPreview.title}`}
              width={920}
              height={640}
              onClose={() => setVideoPreview(null)}
            >
              <div className="wb08-video-player">
                {videoPreviewError ? (
                  <p className="wb08-bad" role="alert">视频加载失败：{videoPreviewError}</p>
                ) : videoPreviewUrl ? (
                  <video src={videoPreviewUrl} controls autoPlay />
                ) : (
                  <p className="muted">正在加载视频…</p>
                )}
              </div>
            </Modal>
          )}
        </div>
    )
  }

/** 通用弹窗：UI-15 Dialog（页面覆盖尺寸；点遮罩关闭，保持原行为） */
function Modal({
  title,
  width,
  height,
  onClose,
  footer,
  children,
}: {
  title: string
  width: number
  height: number
  onClose: () => void
  footer?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Dialog
      title={title}
      onClose={onClose}
      maskClosable
      footer={footer}
      ariaLabel={title}
      style={{ width, height }}
    >
      {children}
    </Dialog>
  )
}
