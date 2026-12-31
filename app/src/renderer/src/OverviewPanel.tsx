import { useCallback, useEffect, useState } from 'react'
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
  label: string
  hint: string
  target: OverviewTarget
}[] = [
  { key: 'materials', label: '资料', hint: '已导入的有效资料', target: 'docs' },
  { key: 'assets', label: '资产', hint: '已建立的资产主体', target: 'assets' },
  { key: 'shots', label: '分镜', hint: '当前镜头总数', target: 'workbench' },
  { key: 'savedVideos', label: '视频', hint: '已保存到本地', target: 'workbench' },
  { key: 'pendingTasks', label: '待处理任务', hint: '需要你处理的任务', target: 'tasks' },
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
  title: string
  desc: string
  action: string
}[] = [
  {
    target: 'docs',
    icon: 'docs',
    title: '资料管理',
    desc: '导入和检查剧本、角色、场景、道具及分镜资料。',
    action: '进入资料管理',
  },
  {
    target: 'assets',
    icon: 'image',
    title: '资产工作台',
    desc: '管理角色、场景、道具资产及其图片版本。',
    action: '进入资产工作台',
  },
  {
    target: 'workbench',
    icon: 'storyboard',
    title: '分镜工作台',
    desc: '管理分镜、镜头图片，审核并组织镜头素材。',
    action: '进入分镜工作台',
  },
  {
    target: 'exports',
    icon: 'delivery',
    title: '交付中心',
    desc: '整理和导出已经确认的视频及相关素材。',
    action: '进入交付中心',
  },
]

/** change_log 的 op → 用户能看懂的操作名；没登记的原样显示（不猜） */
const OP_LABEL: Record<string, string> = {
  'doc-create': '新增资料',
  'doc-update': '编辑资料',
  'doc-delete': '删除资料',
  'doc-import-confirm': '导入资料',
  'media-import': '导入图片',
  'media-adopt': '采用素材',
  'media-set-default': '设为默认',
  'media-view-kind': '设置视图',
  'shot-create': '创建镜头',
  'shot-update': '编辑镜头',
  'shot-paste': '粘贴镜头',
  'split-plan-create': '创建拆镜方案',
  'episode-create': '创建分集',
  'script-import': '导入剧本',
  'script-clear': '清空剧本',
  'segment-update': '编辑段落',
  'asset-pack': '打包素材',
  'artifact-create': '创建交付',
  'export-start': '开始导出',
  'export-finish': '导出完成',
  'mark-create': '标记问题',
  'mark-resolve': '标记已修',
  'style-save': '保存风格',
  'subtitle-align': '字幕对齐',
  'subtitle-update': '校对字幕',
  'subtitle-export': '导出字幕',
  'subtitle-import': '导入字幕',
  adopt: '对账采用',
  trash: '移入回收站',
  'candidate-create': '创建候选',
  'candidate-choose': '采用候选',
  'candidate-reject': '淘汰候选',
  'candidate-unchoose': '取消采用',
  'import-script-pack': '导入剧本包',
}

/** change_log 的 entity → 对象的用户叫法 */
const ENTITY_LABEL: Record<string, string> = {
  doc_episode: '分集',
  doc_script: '剧本',
  doc_scene_occurrence: '场次',
  doc_character: '角色',
  doc_scene: '场景',
  doc_prop: '道具',
  doc_prompt: '提示词',
  doc_shot: '镜头',
  doc_import_package: '导入包',
  doc_media_file: '媒体文件',
  doc_media_version: '媒体版本',
  doc_export: '交付',
  doc_project_info: '项目信息',
  episode: '分集',
  shot: '镜头',
  candidate: '候选',
  mark: '标记',
  task: '任务',
  project: '项目',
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

const PENDING_ACTION_LABEL: Record<ProjectPendingItem['action'], string> = {
  docs: '查看详情',
  assets: '前往审核',
  shots: '前往审核',
  tasks: '查看任务',
  recheck: '重新检查',
}

function fmtDateTime(ts: number | null | undefined): string {
  if (!ts) return '—'
  try {
    return new Intl.DateTimeFormat('zh-CN', {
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
  return <img className="ov-cover" src={url} alt="项目封面缩略图" />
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
      <span className="ov-unavailable-title">暂不可用</span>
      {error && <span className="ov-unavailable-error" title={error}>{error}</span>}
      <Button className="ov-unavailable-retry"
        disabled={retrying}
        onClick={onRetry}
      >
        {retrying ? '重试中…' : '重试'}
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
      notify(`「${key === 'pendingItems' ? '待处理事项' : key === 'recentActivity' ? '最近活动' : key === 'episodes' ? '分集概况' : '统计'}」重试失败：${errText(e)}`, 'bad')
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
      if (!res.ok) notify(res.error ?? '无法打开项目位置', 'bad')
    } catch (e) {
      notify('无法打开项目位置：' + errText(e), 'bad')
    }
  }

  /** 复制项目位置到剪贴板（讨论3 §11.4：成功给轻量通知） */
  async function copyPath(): Promise<void> {
    setMenuOpen(false)
    const ok = await copyText(data?.path || root)
    notify(ok ? '项目位置已复制' : '复制失败：当前环境不允许访问剪贴板', ok ? 'good' : 'bad')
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
      notify('项目已重命名', 'good')
      await refresh()
    } catch (e) {
      notify('重命名失败：' + errText(e), 'bad')
    } finally {
      setRenameBusy(false)
    }
  }

  const pendingItems = data?.pendingItems ?? []

  // 显示名以「外壳当前项目名」优先：重命名后立刻生效（工程库里的 name 不在本页改写）
  const name = projName || data?.name || '（未命名项目）'
  // 状态来自本页的真实读取结果，不是另算的进度（UI-04 §4.3 / §9.2）
  const status = error ? '数据异常' : loading ? '加载中' : '正常'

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
        title="项目概览"
        subtitle={`${name} · 状态：${status}`}
        actions={
          <>
            <Button className="w-88"
              onClick={() => onNavigate('project-settings')}
            >
              项目设置
            </Button>
            <div className="ov-more-anchor">
              <Tooltip content="更多操作">
                <button
                  className={`icon-btn${menuOpen ? ' on' : ''}`}
                  aria-label="更多操作"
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
                    <Icon name="folder" size={16} />查看项目位置
                  </button>
                  <button className="popover-item" role="menuitem" onClick={() => void copyPath()}>
                    <Icon name="copy" size={16} />复制项目位置
                  </button>
                  <button className="popover-item" role="menuitem" onClick={startRename}>
                    <Icon name="pencil" size={16} />重命名项目
                  </button>
                  <div className="popover-sep" />
                  <button
                    className="popover-item"
                    role="menuitem"
                    onClick={() => { setMenuOpen(false); onReturnToProjects() }}
                  >
                    <Icon name="back" size={16} />返回我的项目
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
              <h2>无法读取项目数据。</h2>
              <p className="ov-error-msg">{error}</p>
              <div className="ov-error-actions">
                <Button onClick={() => void refresh()}>重试</Button>
                <Button onClick={() => setShowErrorDetail((v) => !v)}>
                  {showErrorDetail ? '收起错误详情' : '查看错误详情'}
                </Button>
                <Button onClick={onReturnToProjects}>返回我的项目</Button>
              </div>
              {showErrorDetail && <pre className="err-detail">{error}</pre>}
            </section>
          ) : null}

          {/* 基本信息区（UI-04 §4.1 / §4.2）：左侧名称 / 简介 / 创建时间，右侧最近打开 / 存储位置 */}
          <section className="card ov-info" aria-label="项目基本信息">
            <div className="ov-info-top">
              {data?.coverRelPath
                ? <CoverThumb root={data.path || root} relPath={data.coverRelPath} />
                : null}
              <div className="ov-info-main">
                <div className="ov-info-left">
                  <h2 className="ov-project-name" title={name}>{name}</h2>
                  <p className="ov-project-desc">
                    {data?.description?.trim() || '尚未添加项目简介。'}
                  </p>
                  <span className="ov-meta">创建时间：{fmtDateTime(data?.createdAt)}</span>
                </div>
                <div className="ov-info-right">
                  <span className="ov-meta">
                    最近打开：{data?.lastOpenedAt ? fmtDateTime(data.lastOpenedAt) : '从未打开'}
                  </span>
                  <Button onClick={() => void openFolder()}>
                    <Icon name="folder" size={16} />打开项目文件夹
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
                <span className="ov-info-label">分集概况</span>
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
                          <span className="ov-ep-title">{ep.title?.trim() || '（未命名分集）'}</span>
                          <span className="ov-ep-count">{ep.shotCount} 镜</span>
                        </span>
                      ))}
                    </span>
                  ) : (
                    <span className="muted">暂无分集</span>
                  )}
                </span>
              </div>
            )}
          </section>

          <section className="ov-stats" aria-label="项目统计">
            {STAT_ITEMS.map((item) => {
              const moduleStatus = moduleStatusOf(data, item.key)
              // A-16：单卡读取失败 → 本卡「暂不可用」+ 重试，其它卡照常显示
              if (data && moduleStatus && !moduleStatus.ok) {
                return (
                  <div className="ov-stat ov-stat-unavailable" key={item.key} title={moduleStatus.error ?? undefined}>
                    <span className="ov-stat-label">{item.label}</span>
                    <span className="ov-stat-num">暂不可用</span>
                    <span className="ov-stat-hint">
                      <button
                        className="ov-stat-retry"
                        disabled={retrying === item.key}
                        onClick={() => void retryModule(item.key)}
                      >
                        {retrying === item.key ? '重试中…' : '重试'}
                      </button>
                      <span className="ov-stat-hint-text">{item.hint}</span>
                    </span>
                  </div>
                )
              }
              return (
                <button
                  key={item.key}
                  className="ov-stat"
                  title={`${item.label}：${item.hint}`}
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
                  <span className="ov-stat-label">{item.label}</span>
                  <span className="ov-stat-num">{stats ? stats[item.key] ?? '—' : '—'}</span>
                  <span className="ov-stat-hint">{item.hint}</span>
                </button>
              )
            })}
          </section>

          {showEmpty && data && (
            <section className="ov-empty">
              <p className="ov-empty-text">
                {stats?.materials === 0
                  ? '还没有导入资料。先到资料管理导入剧本、角色、场景和道具，再开始拆镜。'
                  : '资料已就绪，还没有分镜。到资料管理核对资料后，去分镜工作台完成拆镜。'}
              </p>
              <Button onClick={() => onNavigate('docs')}>前往资料管理</Button>
            </section>
          )}

          {/* 核心工作入口（UI-04 §6）：两列，每卡 116 高；不因前置模块未完成而禁用 */}
          <section className="ov-entries" aria-label="核心工作入口">
            <div className="ov-section-head">
              <h2>核心工作入口</h2>
            </div>
            <div className="ov-entry-grid">
              {ENTRY_CARDS.map((card) => (
                <article className="ov-entry" key={card.target}>
                  <span className="ov-entry-icon"><Icon name={card.icon} size={20} /></span>
                  <div className="ov-entry-text">
                    <h3 className="ov-entry-title">{card.title}</h3>
                    <p className="ov-entry-desc">{card.desc}</p>
                  </div>
                  <Button className="ov-entry-btn" onClick={() => onNavigate(card.target)}>
                    {card.action}
                  </Button>
                </article>
              ))}
            </div>
          </section>

          {/* 读不到数据时不出这一区：不用空态假装「项目运行正常」（UI-04 §7.5 / §9.2） */}
          {data && (
            <section className="card ov-pending-card">
              <div className="ov-section-head">
                <h2>待处理事项</h2>
                <Button
                  onClick={() => (onOpenPendingTasks ? onOpenPendingTasks() : onNavigate('tasks'))}
                >
                  查看全部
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
                      <span className="ov-pending-time">{fmtDateTime(item.at)}</span>
                      <button className="ov-pending-action" onClick={() => openPending(item)}>
                        {PENDING_ACTION_LABEL[item.action]}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="ov-pending-empty">
                  <p>目前没有待处理事项</p>
                  <p className="muted">项目运行正常，可以继续你的制作工作。</p>
                </div>
              )}
            </section>
          )}

          <section className="card ov-activity-card">
            <div className="ov-section-head">
              <h2>最近活动</h2>
              <span className="muted">最多显示最近 8 条</span>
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
                      <span className="ov-activity-op">{OP_LABEL[a.op] ?? a.op}</span>
                      <span className="ov-activity-entity">
                        {ENTITY_LABEL[a.entity] ?? a.entity}
                      </span>
                      {a.note && <span className="ov-activity-note">{a.note}</span>}
                    </span>
                    <span className="ov-activity-time">{fmtDateTime(a.at)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted ov-activity-empty">
                {loading ? '正在加载…' : '暂无项目活动记录'}
              </p>
            )}
          </section>
        </div>
      </div>

      {renaming && (
        <div className="dialog-overlay" role="presentation">
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="ov-rename-title">
            <div className="dialog-header">
              <h2 className="dialog-title" id="ov-rename-title">重命名项目</h2>
              <Tooltip content="关闭">
                <button
                  className="dialog-close"
                  aria-label="关闭"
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
                aria-label="项目名称"
                onChange={(e) => setRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); void saveRename() }
                  if (e.key === 'Escape') setRenaming(false)
                }}
              />
            </div>
            <div className="dialog-footer">
              <Button className="w-88" onClick={() => setRenaming(false)} disabled={renameBusy}>
                取消
              </Button>
              <Button variant="primary" className="w-88"
                onClick={() => void saveRename()}
                disabled={renameBusy || !renameDraft.trim()}
              >
                {renameBusy ? '保存中…' : '保存'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
