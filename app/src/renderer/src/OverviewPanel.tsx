import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  ProjectOverview,
  ProjectOverviewStats,
  ProjectPendingItem,
  ProjectOverviewModuleStatus,
} from '@shared/ipc-contract'
import { useProject } from './project-context'
import { useAppState } from './state/app-state'
import PageTitleBar from './PageTitleBar'
import { Icon, type IconName } from './icons'
import { Button, Tooltip } from './ui'
import { copyText } from './clipboard'
import i18n from './i18n'
import './project-panels.css'

/**
 * UI-04 项目概览。
 *
 * 只读：核心工作入口 / 五项统计 / 基本信息 / 待处理事项 / 最近活动。
 * 数字全部来自 `project.overview` 的业务口径（R-037），本页不写任何 SQL、不自行推算。
 * 统计卡 0 也允许点击；**核心入口不因前置模块未完成而禁用**（UI-04 §6）。
 */

/** 本页可去的位置：四个核心入口 + 统计卡 + 项目设置；「返回我的项目」走外壳回调 */
export type OverviewTarget =
  | 'docs'
  | 'assets'
  | 'workbench'
  | 'exports'
  | 'tasks'
  | 'project-settings'

const STAT_ITEMS: {
  key: keyof ProjectOverview['stats']
  labelKey: string
  hintKey: string
  target: OverviewTarget
}[] = [
  { key: 'materials', labelKey: 'overview.stats.materials', hintKey: 'overview.stats.materialsHint', target: 'docs' },
  { key: 'assets', labelKey: 'overview.stats.assets', hintKey: 'overview.stats.assetsHint', target: 'assets' },
  { key: 'shots', labelKey: 'overview.stats.shots', hintKey: 'overview.stats.shotsHint', target: 'workbench' },
  { key: 'savedVideos', labelKey: 'overview.stats.savedVideos', hintKey: 'overview.stats.savedVideosHint', target: 'workbench' },
  { key: 'pendingTasks', labelKey: 'overview.stats.pendingTasks', hintKey: 'overview.stats.pendingTasksHint', target: 'tasks' },
]

/** 概览里可单独重试的模块：五项统计各算一个，其它分区各算一个（A-16） */
type OverviewModuleKey = keyof ProjectOverviewStats | 'pendingItems' | 'recentActivity' | 'episodes'

function moduleStatusOf(
  data: ProjectOverview | null,
  key: OverviewModuleKey,
): ProjectOverviewModuleStatus | null {
  if (!data) return null
  if (key === 'pendingItems') return data.modules.pendingItems
  if (key === 'recentActivity') return data.modules.recentActivity
  if (key === 'episodes') return data.modules.episodes
  return data.modules.stats[key] ?? null
}

/**
 * 单模块重试：请求整份概览，但只把目标模块合并回当前数据。
 * 其它卡保持原值，不出现「重试一张卡，其它卡闪成空」。
 */
function mergeRetriedModule(
  current: ProjectOverview,
  fresh: ProjectOverview,
  key: OverviewModuleKey,
): ProjectOverview {
  if (key === 'pendingItems') {
    return {
      ...current,
      pendingItems: fresh.pendingItems,
      modules: { ...current.modules, pendingItems: fresh.modules.pendingItems },
    }
  }
  if (key === 'recentActivity') {
    return {
      ...current,
      recentActivity: fresh.recentActivity,
      modules: { ...current.modules, recentActivity: fresh.modules.recentActivity },
    }
  }
  if (key === 'episodes') {
    return {
      ...current,
      episodes: fresh.episodes,
      modules: { ...current.modules, episodes: fresh.modules.episodes },
    }
  }
  const stats = { ...current.stats }
  stats[key] = fresh.stats[key]
  const statModules = { ...current.modules.stats }
  statModules[key] = fresh.modules.stats[key]
  return {
    ...current,
    stats,
    modules: { ...current.modules, stats: statModules },
  }
}

/**
 * 四个核心工作入口（UI-04 §6，文案为设计原文，不改写）。
 * 图标：资料=文件类 / 资产=素材类 / 分镜=布局类 / 交付=导出类。
 */
const ENTRY_CARDS: {
  target: OverviewTarget
  icon: IconName
  titleKey: string
  descKey: string
  actionKey: string
}[] = [
  {
    target: 'docs',
    icon: 'docs',
    titleKey: 'overview.entries.docs.title',
    descKey: 'overview.entries.docs.desc',
    actionKey: 'overview.entries.docs.action',
  },
  {
    target: 'assets',
    icon: 'image',
    titleKey: 'overview.entries.assets.title',
    descKey: 'overview.entries.assets.desc',
    actionKey: 'overview.entries.assets.action',
  },
  {
    target: 'workbench',
    icon: 'storyboard',
    titleKey: 'overview.entries.workbench.title',
    descKey: 'overview.entries.workbench.desc',
    actionKey: 'overview.entries.workbench.action',
  },
  {
    target: 'exports',
    icon: 'delivery',
    titleKey: 'overview.entries.exports.title',
    descKey: 'overview.entries.exports.desc',
    actionKey: 'overview.entries.exports.action',
  },
]

/** change_log 的 op → 用户能看懂的操作名；没登记的原样显示（不猜） */
const OP_LABEL_KEYS: Record<string, string> = {
  'doc-create': 'overview.activity.ops.doc-create',
  'doc-update': 'overview.activity.ops.doc-update',
  'doc-delete': 'overview.activity.ops.doc-delete',
  'doc-import-confirm': 'overview.activity.ops.doc-import-confirm',
  'media-import': 'overview.activity.ops.media-import',
  'media-adopt': 'overview.activity.ops.media-adopt',
  'media-set-default': 'overview.activity.ops.media-set-default',
  'media-view-kind': 'overview.activity.ops.media-view-kind',
  'shot-create': 'overview.activity.ops.shot-create',
  'shot-update': 'overview.activity.ops.shot-update',
  'shot-paste': 'overview.activity.ops.shot-paste',
  'split-plan-create': 'overview.activity.ops.split-plan-create',
  'episode-create': 'overview.activity.ops.episode-create',
  'script-import': 'overview.activity.ops.script-import',
  'script-clear': 'overview.activity.ops.script-clear',
  'segment-update': 'overview.activity.ops.segment-update',
  'asset-pack': 'overview.activity.ops.asset-pack',
  'artifact-create': 'overview.activity.ops.artifact-create',
  'export-start': 'overview.activity.ops.export-start',
  'export-finish': 'overview.activity.ops.export-finish',
  'mark-create': 'overview.activity.ops.mark-create',
  'mark-resolve': 'overview.activity.ops.mark-resolve',
  'style-save': 'overview.activity.ops.style-save',
  'subtitle-align': 'overview.activity.ops.subtitle-align',
  'subtitle-update': 'overview.activity.ops.subtitle-update',
  'subtitle-export': 'overview.activity.ops.subtitle-export',
  'subtitle-import': 'overview.activity.ops.subtitle-import',
  adopt: 'overview.activity.ops.adopt',
  trash: 'overview.activity.ops.trash',
  'candidate-create': 'overview.activity.ops.candidate-create',
  'candidate-choose': 'overview.activity.ops.candidate-choose',
  'candidate-reject': 'overview.activity.ops.candidate-reject',
  'candidate-unchoose': 'overview.activity.ops.candidate-unchoose',
  'import-script-pack': 'overview.activity.ops.import-script-pack',
}

/** change_log 的 entity → 对象的用户叫法 */
const ENTITY_LABEL_KEYS: Record<string, string> = {
  doc_episode: 'overview.activity.entities.doc_episode',
  doc_script: 'overview.activity.entities.doc_script',
  doc_scene_occurrence: 'overview.activity.entities.doc_scene_occurrence',
  doc_character: 'overview.activity.entities.doc_character',
  doc_scene: 'overview.activity.entities.doc_scene',
  doc_prop: 'overview.activity.entities.doc_prop',
  doc_prompt: 'overview.activity.entities.doc_prompt',
  doc_shot: 'overview.activity.entities.doc_shot',
  doc_import_package: 'overview.activity.entities.doc_import_package',
  doc_media_file: 'overview.activity.entities.doc_media_file',
  doc_media_version: 'overview.activity.entities.doc_media_version',
  doc_export: 'overview.activity.entities.doc_export',
  doc_project_info: 'overview.activity.entities.doc_project_info',
  episode: 'overview.activity.entities.episode',
  shot: 'overview.activity.entities.shot',
  candidate: 'overview.activity.entities.candidate',
  mark: 'overview.activity.entities.mark',
  task: 'overview.activity.entities.task',
  project: 'overview.activity.entities.project',
}

function opLabel(op: string): string {
  const key = OP_LABEL_KEYS[op]
  return key ? i18n.t(key) : op
}

function entityLabel(entity: string): string {
  const key = ENTITY_LABEL_KEYS[entity]
  return key ? i18n.t(key) : entity
}

function entityIcon(entity: string): IconName {
  if (entity === 'doc_shot' || entity === 'shot') return 'storyboard'
  if (entity === 'doc_export') return 'delivery'
  if (entity === 'doc_import_package') return 'docs'
  if (entity === 'doc_character' || entity === 'doc_scene' || entity === 'doc_prop'
    || entity === 'doc_media_file' || entity === 'doc_media_version' || entity === 'candidate') {
    return 'image'
  }
  return 'overview'
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** 待处理事项的图标与右侧操作入口（UI-04 §7.2 / §7.4：只有确实支持的操作才展示） */
function pendingIcon(kind: ProjectPendingItem['kind']): IconName {
  if (kind === 'project') return 'refresh'
  if (kind === 'job') return 'tasks'
  if (kind === 'doc_issue') return 'docs'
  if (kind === 'review') return 'image'
  return 'overview'
}

const PENDING_ACTION_LABEL_KEYS: Record<ProjectPendingItem['action'], string> = {
  docs: 'overview.pendingActions.docs',
  assets: 'overview.pendingActions.assets',
  shots: 'overview.pendingActions.shots',
  tasks: 'overview.pendingActions.tasks',
  recheck: 'overview.pendingActions.recheck',
}

function pendingActionLabel(action: ProjectPendingItem['action']): string {
  return i18n.t(PENDING_ACTION_LABEL_KEYS[action])
}

function fmtDateTime(ts: number | null | undefined, locale: string): string {
  if (!ts) return '—'
  try {
    return new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ts))
  } catch {
    return '—'
  }
}

/** 项目封面缩略图（UI-04 §4.2：有封面才显示，120 × 80、3:2、圆角 6；无封面不造图） */
function CoverThumb({ root, relPath }: {
  root: string
  relPath: string
}): React.JSX.Element {
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    setUrl(null)
    setFailed(false)
    void window.api
      .query('media.thumb', { root, relPath, width: 240 })
      .then((r) => { if (alive) setUrl(r.dataUrl) })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [root, relPath])

  // 读图失败按「没有封面」处理：不拿占位图冒充封面（UI-04 §4.2）
  if (failed) return <></>
  if (!url) return <div className="ov-cover ov-cover-loading" aria-hidden="true" />
  return <img className="ov-cover" src={url} alt={i18n.t('overview.info.coverAlt')} />
}

/** 单模块「暂不可用」占位：说明 + 单独重试（A-16 / UI-04 §9.3） */
function UnavailableBlock({
  error,
  retrying,
  onRetry,
}: {
  error: string | null
  retrying: boolean
  onRetry: () => void
}): React.JSX.Element {
  return (
    <div className="ov-unavailable" role="status">
      <span className="ov-unavailable-title">{i18n.t('overview.unavailable')}</span>
      {error && <span className="ov-unavailable-error" title={error}>{error}</span>}
      <Button className="ov-unavailable-retry"
        disabled={retrying}
        onClick={onRetry}
      >
        {retrying ? i18n.t('overview.retrying') : i18n.t('common.retry')}
      </Button>
    </div>
  )
}

export default function OverviewPanel({
  onNavigate,
  onReturnToProjects,
  onOpenTask,
  onOpenPendingTasks,
  onOpenVideoLibrary,
}: {
  onNavigate: (view: OverviewTarget) => void
  /** 返回「我的项目」（外壳负责清空当前工程并切路由） */
  onReturnToProjects: () => void
  /** A-15：待处理事项带任务号时，切任务中心并定位到这条任务（复用 tasks.focusTask） */
  onOpenTask?: (jobBizId: string) => void
  /** A-15：「查看全部」打开任务中心并只筛待处理任务 */
  onOpenPendingTasks?: () => void
  /** A-14：「视频」统计卡 → 素材库视频筛选（视频生成页需要镜头上下文） */
  onOpenVideoLibrary?: () => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const { root, projName, setProjName } = useProject()
  const { notify } = useAppState()
  const [data, setData] = useState<ProjectOverview | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [showErrorDetail, setShowErrorDetail] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameBusy, setRenameBusy] = useState(false)
  /** A-16：正在单独重试哪个模块（只让该卡显示重试中） */
  const [retrying, setRetrying] = useState<OverviewModuleKey | null>(null)

  const refresh = useCallback(async (): Promise<void> => {
    const r = root.trim()
    if (!r) { setData(null); setLoading(false); return }
    setLoading(true)
    try {
      setData(await window.api.query('project.overview', { root: r }))
      setError(null)
    } catch (e) {
      // UI-04 §9.2：读不到就报错，不拿上一次的缓存数字假装项目正常
      setData(null)
      setError(errText(e))
    } finally {
      setLoading(false)
    }
  }, [root])

  useEffect(() => { void refresh() }, [refresh])

  /** A-16：单模块重试 —— 只把这一块的新结果合并回来，其它卡保持原值 */
  const retryModule = useCallback(async (key: OverviewModuleKey): Promise<void> => {
    const r = root.trim()
    if (!r) return
    setRetrying(key)
    try {
      const fresh = await window.api.query('project.overview', { root: r })
      setData((cur) => (cur ? mergeRetriedModule(cur, fresh, key) : fresh))
      setError(null)
    } catch (e) {
      const moduleKey = key === 'pendingItems'
        ? 'overview.modules.pendingItems'
        : key === 'recentActivity'
          ? 'overview.modules.recentActivity'
          : key === 'episodes'
            ? 'overview.modules.episodes'
            : 'overview.modules.stats'
      notify(i18n.t('overview.notifications.retryModuleFailed', {
        module: i18n.t(moduleKey),
        error: errText(e),
      }), 'bad')
    } finally {
      setRetrying((cur) => (cur === key ? null : cur))
    }
  }, [root, notify])

  // 数据刷新（UI-04 §9.3）：任务状态变化时重读统计与待处理事项，
  // 不做整页轮询（§9.3「不要求每秒刷新全部数据」）
  useEffect(() => {
    const onJobsChanged = (): void => { void refresh() }
    window.addEventListener('wb:jobs-changed', onJobsChanged)
    return () => window.removeEventListener('wb:jobs-changed', onJobsChanged)
  }, [refresh])

  // 更多操作菜单：点外部 / Esc 关闭
  useEffect(() => {
    if (!menuOpen) return
    const onDown = (e: MouseEvent): void => {
      const target = e.target as HTMLElement | null
      if (target?.closest('.ov-more-anchor')) return
      setMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  /**
   * 待处理事项的操作入口：按条目给的目标跳转。
   * A-15：带 jobBizId 的任务事项直接定位任务中心里这条任务，而不是只切页面；
   * 没有可跳页面的「重新检查」= 重新读一次概览。
   */
  function openPending(item: ProjectPendingItem): void {
    if (item.action === 'tasks' && item.jobBizId) {
      if (onOpenTask) { onOpenTask(item.jobBizId); return }
      onNavigate('tasks')
      return
    }
    if (item.action === 'docs') onNavigate('docs')
    else if (item.action === 'assets') onNavigate('assets')
    else if (item.action === 'shots') onNavigate('workbench')
    else if (item.action === 'tasks') onNavigate('tasks')
    else void refresh()
  }

  /** 查看项目位置：打开工程所在文件夹（UI-04 §3.3 / 讨论3 §11.3） */
  async function openFolder(): Promise<void> {
    const r = data?.path || root
    setMenuOpen(false)
    try {
      const res = await window.api.cmd('system.openPath', { path: r })
      if (!res.ok) notify(res.error ?? i18n.t('overview.notifications.cannotOpenLocation'), 'bad')
    } catch (e) {
      notify(i18n.t('overview.notifications.cannotOpenLocationWithError', { error: errText(e) }), 'bad')
    }
  }

  /** 复制项目位置到剪贴板（讨论3 §11.4：成功给轻量通知） */
  async function copyPath(): Promise<void> {
    setMenuOpen(false)
    const ok = await copyText(data?.path || root)
    notify(ok
      ? i18n.t('overview.notifications.locationCopied')
      : i18n.t('overview.notifications.clipboardDenied'), ok ? 'good' : 'bad')
  }

  function startRename(): void {
    setMenuOpen(false)
    setRenameDraft(projName || data?.name || '')
    setRenaming(true)
  }

  /** 重命名复用 `registry.rename`：只改注册表显示名，不动工程库与目录（讨论3 §11.2） */
  async function saveRename(): Promise<void> {
    const next = renameDraft.trim()
    if (!next || !root.trim()) return
    setRenameBusy(true)
    try {
      await window.api.cmd('registry.rename', { path: root, name: next })
      setProjName(next)
      setRenaming(false)
      notify(i18n.t('overview.notifications.renamed'), 'good')
      await refresh()
    } catch (e) {
      notify(i18n.t('overview.notifications.renameFailed', { error: errText(e) }), 'bad')
    } finally {
      setRenameBusy(false)
    }
  }

  const pendingItems = data?.pendingItems ?? []

  // 显示名以「外壳当前项目名」优先：重命名后立刻生效（工程库里的 name 不在本页改写）
  const name = projName || data?.name || t('overview.unnamedProject')
  // 状态来自本页的真实读取结果，不是另算的进度（UI-04 §4.3 / §9.2）
  const status = error ? t('overview.status.error') : loading ? t('overview.status.loading') : t('overview.status.normal')
  const locale = i18n.language === 'en-US' ? 'en-US' : 'zh-CN'

  const stats = data?.stats
  // A-16：某项统计没读出来时不拿 0 假装「项目是空的」，也就不能弹空态引导
  const materialsReady = data?.modules.stats.materials.ok === true
  const shotsReady = data?.modules.stats.shots.ok === true
  const showEmpty = !loading && !error && data !== null
    && materialsReady && shotsReady
    && (stats?.materials === 0 || stats?.shots === 0)

  return (
    <>
      <PageTitleBar
        title={t('overview.title')}
        subtitle={t('overview.subtitle', { name, status })}
        actions={
          <>
            <Button className="w-88"
              onClick={() => onNavigate('project-settings')}
            >
              {t('overview.actions.projectSettings')}
            </Button>
            <div className="ov-more-anchor">
              <Tooltip content={t('overview.actions.more')}>
                <button
                  className={`icon-btn${menuOpen ? ' on' : ''}`}
                  aria-label={t('overview.actions.more')}
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onClick={() => setMenuOpen((v) => !v)}
                >
                  <Icon name="more" />
                </button>
              </Tooltip>
              {menuOpen && (
                <div className="popover right" role="menu">
                  <button className="popover-item" role="menuitem" onClick={() => void openFolder()}>
                    <Icon name="folder" size={16} />{t('overview.actions.viewLocation')}
                  </button>
                  <button className="popover-item" role="menuitem" onClick={() => void copyPath()}>
                    <Icon name="copy" size={16} />{t('overview.actions.copyLocation')}
                  </button>
                  <button className="popover-item" role="menuitem" onClick={startRename}>
                    <Icon name="pencil" size={16} />{t('overview.actions.renameProject')}
                  </button>
                  <div className="popover-sep" />
                  <button
                    className="popover-item"
                    role="menuitem"
                    onClick={() => { setMenuOpen(false); onReturnToProjects() }}
                  >
                    <Icon name="back" size={16} />{t('overview.actions.backToProjects')}
                  </button>
                </div>
              )}
            </div>
          </>
        }
      />

      <div className="workspace-scroll">
        <div className="overview-page">
          {error ? (
            <section className="card ov-error" role="alert">
              <h2>{t('overview.error.title')}</h2>
              <p className="ov-error-msg">{error}</p>
              <div className="ov-error-actions">
                <Button onClick={() => void refresh()}>{t('common.retry')}</Button>
                <Button onClick={() => setShowErrorDetail((v) => !v)}>
                  {showErrorDetail ? t('overview.error.hideDetail') : t('overview.error.showDetail')}
                </Button>
                <Button onClick={onReturnToProjects}>{t('overview.actions.backToProjects')}</Button>
              </div>
              {showErrorDetail && <pre className="err-detail">{error}</pre>}
            </section>
          ) : null}

          {/* 基本信息区（UI-04 §4.1 / §4.2）：左侧名称 / 简介 / 创建时间，右侧最近打开 / 存储位置 */}
          <section className="card ov-info" aria-label={t('overview.info.aria')}>
            <div className="ov-info-top">
              {data?.coverRelPath
                ? <CoverThumb root={data.path || root} relPath={data.coverRelPath} />
                : null}
              <div className="ov-info-main">
                <div className="ov-info-left">
                  <h2 className="ov-project-name" title={name}>{name}</h2>
                  <p className="ov-project-desc">
                    {data?.description?.trim() || t('overview.info.noDescription')}
                  </p>
                  <span className="ov-meta">
                    {t('overview.info.createdAt', { time: fmtDateTime(data?.createdAt, locale) })}
                  </span>
                </div>
                <div className="ov-info-right">
                  <span className="ov-meta">
                    {data?.lastOpenedAt
                      ? t('overview.info.lastOpened', { time: fmtDateTime(data.lastOpenedAt, locale) })
                      : t('overview.info.neverOpened')}
                  </span>
                  <Button onClick={() => void openFolder()}>
                    <Icon name="folder" size={16} />{t('overview.actions.openFolder')}
                  </Button>
                  <span className="ov-info-path mono" title={data?.path || root}>
                    {data?.path || root || '—'}
                  </span>
                </div>
              </div>
            </div>
            {/* 读不到数据时不出分集概况：避免把「读取失败」显示成「暂无分集」（§9.2） */}
            {!error && (
              <div className="ov-info-row ov-episodes-row">
                <span className="ov-info-label">{t('overview.modules.episodes')}</span>
                <span className="ov-info-value">
                  {data && !data.modules.episodes.ok ? (
                    <UnavailableBlock
                      error={data.modules.episodes.error}
                      retrying={retrying === 'episodes'}
                      onRetry={() => void retryModule('episodes')}
                    />
                  ) : data && data.episodes.length > 0 ? (
                    <span className="ov-episodes">
                      {data.episodes.map((ep) => (
                        <span className="ov-ep" key={ep.bizId} title={ep.title ?? ep.bizId}>
                          <span className="ov-ep-id">{ep.bizId}</span>
                          <span className="ov-ep-title">{ep.title?.trim() || t('overview.episodes.unnamed')}</span>
                          <span className="ov-ep-count">{t('overview.episodes.shotCount', { count: ep.shotCount })}</span>
                        </span>
                      ))}
                    </span>
                  ) : (
                    <span className="muted">{t('overview.episodes.empty')}</span>
                  )}
                </span>
              </div>
            )}
          </section>

          <section className="ov-stats" aria-label={t('overview.stats.aria')}>
            {STAT_ITEMS.map((item) => {
              const moduleStatus = moduleStatusOf(data, item.key)
              // A-16：单卡读取失败 → 本卡「暂不可用」+ 重试，其它卡照常显示
              if (data && moduleStatus && !moduleStatus.ok) {
                return (
                  <div className="ov-stat ov-stat-unavailable" key={item.key} title={moduleStatus.error ?? undefined}>
                    <span className="ov-stat-label">{t(item.labelKey)}</span>
                    <span className="ov-stat-num">{t('overview.unavailable')}</span>
                    <span className="ov-stat-hint">
                      <button
                        className="ov-stat-retry"
                        disabled={retrying === item.key}
                        onClick={() => void retryModule(item.key)}
                      >
                        {retrying === item.key ? t('overview.retrying') : t('common.retry')}
                      </button>
                      <span className="ov-stat-hint-text">{t(item.hintKey)}</span>
                    </span>
                  </div>
                )
              }
              return (
                <button
                  key={item.key}
                  className="ov-stat"
                  title={t('overview.stats.tooltip', { label: t(item.labelKey), hint: t(item.hintKey) })}
                  onClick={() => {
                    // A-15：「待处理任务」统计卡也带待处理筛选进入任务中心，而不是只看全部任务
                    if (item.key === 'pendingTasks' && onOpenPendingTasks) {
                      onOpenPendingTasks()
                      return
                    }
                    // A-14：「视频」统计卡 → 素材库视频结果列表，不再跳没有对应上下文的页面
                    if (item.key === 'savedVideos' && onOpenVideoLibrary) {
                      onOpenVideoLibrary()
                      return
                    }
                    onNavigate(item.target)
                  }}
                >
                  <span className="ov-stat-label">{t(item.labelKey)}</span>
                  <span className="ov-stat-num">{stats ? stats[item.key] ?? '—' : '—'}</span>
                  <span className="ov-stat-hint">{t(item.hintKey)}</span>
                </button>
              )
            })}
          </section>

          {showEmpty && data && (
            <section className="ov-empty">
              <p className="ov-empty-text">
                {stats?.materials === 0
                  ? t('overview.empty.noMaterials')
                  : t('overview.empty.noShots')}
              </p>
              <Button onClick={() => onNavigate('docs')}>{t('overview.empty.goDocs')}</Button>
            </section>
          )}

          {/* 核心工作入口（UI-04 §6）：两列，每卡 116 高；不因前置模块未完成而禁用 */}
          <section className="ov-entries" aria-label={t('overview.entries.title')}>
            <div className="ov-section-head">
              <h2>{t('overview.entries.title')}</h2>
            </div>
            <div className="ov-entry-grid">
              {ENTRY_CARDS.map((card) => (
                <article className="ov-entry" key={card.target}>
                  <span className="ov-entry-icon"><Icon name={card.icon} size={20} /></span>
                  <div className="ov-entry-text">
                    <h3 className="ov-entry-title">{t(card.titleKey)}</h3>
                    <p className="ov-entry-desc">{t(card.descKey)}</p>
                  </div>
                  <Button className="ov-entry-btn" onClick={() => onNavigate(card.target)}>
                    {t(card.actionKey)}
                  </Button>
                </article>
              ))}
            </div>
          </section>

          {/* 读不到数据时不出这一区：不用空态假装「项目运行正常」（UI-04 §7.5 / §9.2） */}
          {data && (
            <section className="card ov-pending-card">
              <div className="ov-section-head">
                <h2>{t('overview.modules.pendingItems')}</h2>
                <Button
                  onClick={() => (onOpenPendingTasks ? onOpenPendingTasks() : onNavigate('tasks'))}
                >
                  {t('overview.pending.viewAll')}
                </Button>
              </div>
              {!data.modules.pendingItems.ok ? (
                <UnavailableBlock
                  error={data.modules.pendingItems.error}
                  retrying={retrying === 'pendingItems'}
                  onRetry={() => void retryModule('pendingItems')}
                />
              ) : pendingItems.length > 0 ? (
                <ul className="ov-pending">
                  {pendingItems.map((item, i) => (
                    <li className="ov-pending-row" key={`${item.kind}-${item.at}-${i}`}>
                      <span className="ov-pending-icon"><Icon name={pendingIcon(item.kind)} size={20} /></span>
                      <button className="ov-pending-main" onClick={() => openPending(item)}>
                        <span className="ov-pending-title">{item.title}</span>
                        {item.detail && <span className="ov-pending-detail" title={item.detail}>{item.detail}</span>}
                      </button>
                      <span className="ov-pending-time">{fmtDateTime(item.at, locale)}</span>
                      <button className="ov-pending-action" onClick={() => openPending(item)}>
                        {pendingActionLabel(item.action)}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="ov-pending-empty">
                  <p>{t('overview.pending.emptyTitle')}</p>
                  <p className="muted">{t('overview.pending.emptyDesc')}</p>
                </div>
              )}
            </section>
          )}

          <section className="card ov-activity-card">
            <div className="ov-section-head">
              <h2>{t('overview.modules.recentActivity')}</h2>
              <span className="muted">{t('overview.activity.limit')}</span>
            </div>
            {data && !data.modules.recentActivity.ok ? (
              <UnavailableBlock
                error={data.modules.recentActivity.error}
                retrying={retrying === 'recentActivity'}
                onRetry={() => void retryModule('recentActivity')}
              />
            ) : data && data.recentActivity.length > 0 ? (
              <ul className="ov-activity">
                {data.recentActivity.map((a, i) => (
                  <li className="ov-activity-row" key={`${a.at}-${a.op}-${i}`}>
                    <span className="ov-activity-icon"><Icon name={entityIcon(a.entity)} size={20} /></span>
                    <span className="ov-activity-main">
                      <span className="ov-activity-op">{opLabel(a.op)}</span>
                      <span className="ov-activity-entity">
                        {entityLabel(a.entity)}
                      </span>
                      {a.note && <span className="ov-activity-note">{a.note}</span>}
                    </span>
                    <span className="ov-activity-time">{fmtDateTime(a.at, locale)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted ov-activity-empty">
                {loading ? t('overview.activity.loading') : t('overview.activity.empty')}
              </p>
            )}
          </section>
        </div>
      </div>

      {renaming && (
        <div className="dialog-overlay" role="presentation">
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="ov-rename-title">
            <div className="dialog-header">
              <h2 className="dialog-title" id="ov-rename-title">{t('overview.actions.renameProject')}</h2>
              <Tooltip content={t('common.close')}>
                <button
                  className="dialog-close"
                  aria-label={t('common.close')}
                  onClick={() => setRenaming(false)}
                  disabled={renameBusy}
                >
                  <Icon name="close" size={18} />
                </button>
              </Tooltip>
            </div>
            <div className="dialog-body">
              <input
                className="ui-input"
                value={renameDraft}
                autoFocus
                aria-label={t('overview.rename.nameAria')}
                onChange={(e) => setRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); void saveRename() }
                  if (e.key === 'Escape') setRenaming(false)
                }}
              />
            </div>
            <div className="dialog-footer">
              <Button className="w-88" onClick={() => setRenaming(false)} disabled={renameBusy}>
                {t('common.cancel')}
              </Button>
              <Button variant="primary" className="w-88"
                onClick={() => void saveRename()}
                disabled={renameBusy || !renameDraft.trim()}
              >
                {renameBusy ? t('overview.rename.saving') : t('overview.rename.save')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
