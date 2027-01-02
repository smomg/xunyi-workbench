/**
 * IPC 契约 —— 全项目唯一的进程间接口定义。
 *
 * 三处共用：Main（实现）、Preload（转发）、Renderer（调用）。
 * 加一个 API 只需在这里加一行，漏实现会编译报错。
 *
 * 三类通道（架构 §7）：
 *   Command  改状态，Main 里必须有 handler
 *   Query    只读，Main 里必须有 handler
 *   Event    Main → Renderer 单向推送，不轮询
 */

// 状态字典的唯一出处是 `shared/status.ts`（R-028 / R-029）；
// 这里只做转出，避免三端各写一套字面量。
import type {
  FileStatus,
  JobPhase,
  JobStatus,
  MediaFileStatus,
  MediaLifecycle,
  MediaVersionReviewStatus,
  VideoReviewStatus,
} from './status.ts'
// 资料中心「整理创作资料」的 ID 索引条目（排版与文本在 shared/ai-instructions.ts）
  import type { GuideIndexEntry } from './ai-instructions.ts'
  import type { AppLanguage } from './i18n/language.ts'
// 规范包的文件清单（组装在 shared/guide-package.ts）
import type { GuidePackageFileInfo } from './guide-package.ts'

export type {
  FileStatus,
  JobPhase,
  JobStatus,
  MediaFileStatus,
  MediaLifecycle,
  MediaReviewStatus,
  MediaVersionReviewStatus,
  VideoReviewStatus,
} from './status.ts'

// ---------- 通用类型 ----------

export interface SystemInfo {
  app: string
  appVersion: string
  electron: string
  chrome: string
  node: string
  v8: string
  platform: string
}

/**
 * A-04：渲染层上报给主进程的未保存编辑汇总。
 * 主进程只存这份缓存，关闭窗口时用来决定是否拦截并弹确认。
 */
export interface UnsavedStateSnapshot {
  /** 未保存编辑的项数（按页面 / 编辑会话 key 去重） */
  count: number
  /** 未保存编辑的 key（例如 assetGen / assets / workbench） */
  keys: string[]
  /** 与 keys 对应的中文名称，用于关闭确认文案 */
  labels: string[]
}

// ---------- 领域 DTO（纯数据，Renderer 与 Main 共用；不可引入 node: 依赖） ----------

export interface ProjectCounts {
  episodes: number
  segments: number
  shots: number
  candidates: number
  artifacts: number
}

export interface CreateProjectResult {
  root: string
  entityId: string
  dbPath: string
  schemaVersion: number
  targetVersion: number
  isNew: boolean
  dirs: { created: string[]; existed: number }
  counts: ProjectCounts
}

export interface ProjectInfo {
  root: string
  entityId: string
  name: string
  schemaVersion: number
  targetVersion: number
  dirsPresent: number
  dirsExpected: number
  counts: ProjectCounts
  /** 资料中心项目对象（doc_project_info.biz_id）；工程还没导入项目资料时为 null */
  projectBizId: string | null
  /** 项目整体视觉定位（doc_project_info.visual_style） */
  visualStyle: string | null
  /** 项目简介（doc_project_info.description） */
  description: string | null
  /**
   * 打开工程时的非阻断提示（任务 C / E-19）：工程锁 24h 内，
   * 且被另一台电脑或另一个进程占用时返回「该工程可能被占用…」；
   * 打开继续（允许强制打开），强制打开由主进程写 change_log。
   */
  openWarning: string | null
}

// ---------- 工程维护（设计《05-数据库完整性治理》§2 D5 / D6） ----------

/**
 * `project.maintain` 入参：**手动触发**，不做后台定时。
 * 所有动作都可选；不传就不做那件事（`change_log` / 导入原件绝不自动清）。
 */
export interface ProjectMaintainInput {
  root: string
  /** 执行 `PRAGMA wal_checkpoint(TRUNCATE)`；不传 = 做（默认 true） */
  walCheckpoint?: boolean
  /** 每个对象保留最近 N 版（不传 = 取设置 docVersionKeep，默认 200；范围 50–2000） */
  docVersionKeep?: number
  /** 清理 change_log：只有显式传天数 / 行数才清，否则只报告 */
  pruneChangeLog?: { olderThanDays?: number; keepRows?: number }
  /** 清理 imports/source-files 里未被导入包引用的旧文件：只有显式传天数才清 */
  pruneImports?: { olderThanDays?: number }
}

/** `PRAGMA wal_checkpoint(TRUNCATE)` 的结果：busy=0 才代表这次真的做完 */
export interface MaintainCheckpointResult {
  ok: boolean
  busy: number
  logFrames: number
  checkpointedFrames: number
}

export interface MaintainDocVersionResult {
  /** 本次生效的保留数 */
  keep: number
  deletedRows: number
}

export interface MaintainChangeLogResult {
  /** 清理前总行数 */
  rows: number
  /** 清理前最早一条时间；空表 = null */
  oldestAt: number | null
  deletedRows: number
}

export interface MaintainImportsResult {
  /** 扫到的文件数 */
  scannedFiles: number
  deletedFiles: number
  freedBytes: number
}

/** `project.maintain` 的返回：删了多少、放了多大、checkpoint 结果 */
export interface ProjectMaintainResult {
  root: string
  checkpoint: MaintainCheckpointResult | null
  docVersions: MaintainDocVersionResult
  changeLog: MaintainChangeLogResult
  imports: MaintainImportsResult
  /** 文件 sha256 重复统计（只报告；唯一约束待裁决，不在本批） */
  hashAudit: HashAuditResult
  /** 数据库行删除总数（doc_version + change_log） */
  deletedRows: number
  /** 磁盘释放字节（被删的导入原件） */
  freedBytes: number
}

// ---------- 引用完整性 / 文件哈希审计（设计《05-数据库完整性治理》§2 D1 / D3） ----------

/**
 * 一条孤儿引用样本。
 * 触发器只拦「写入时指向不存在的对象」，管不到删除；历史数据里的孤儿由这里报告。
 */
export interface RefCheckSample {
  /** 检查项，如 `doc_shot.episode_biz_id` */
  kind: string
  /** 引用方的 biz_id（`doc_media_usage` 没有 biz_id，用行号） */
  rowBizId: string | null
  /** 找不到的引用值 */
  refBizId: string
  /** 应存在的目标表（多表映射时写成 `a|b`） */
  target: string
}

/** `project.refCheck` 的返回：孤儿引用总数 / 按类型计数 / 截断样本 */
export interface RefCheckResult {
  total: number
  byKind: Record<string, number>
  samples: RefCheckSample[]
}

/** 一组重复 sha256 */
export interface HashAuditSample {
  sha256: string
  /** 这一组有多少行 */
  count: number
  /** 这一组的文件 biz_id 样本（最多 5 个） */
  fileBizIds: string[]
}

/**
 * `project.hashAudit` 的返回：文件总数 / 重复组数 / 重复行数 / 截断样本。
 * **只报告**：`doc_media_file.sha256` 的唯一约束待裁决，本批不加 UNIQUE。
 */
export interface HashAuditResult {
  totalFiles: number
  duplicateGroups: number
  /** 落在重复组里的行数（含每组第一行） */
  duplicateRows: number
  samples: HashAuditSample[]
}

/** 全局项目注册表的一行（`<dataDir>/app.db`，与工程库无关） */
export interface ProjectRegistryRow {
  path: string
  name: string
  description: string | null
  archived: boolean
  createdAt: number
  lastOpenedAt: number | null
  formatVersion: number | null
  /**
   * 项目封面在工程目录内的相对路径（`cover/cover.<ext>`；没设置 = null）。
   * 文件系统操作只在主进程（架构守则 5），界面用 `media.thumb` 读 data URL。
   */
  coverRelPath: string | null
  /**
   * 工程 manifest.json 里的 `entityId`（项目身份，与路径无关；UI-02 §8.6）。
   * 注册表记它只为一件事：重新定位时校验「新位置还是不是同一个工程」。
   * 老记录没有（null）→ 定位时无法校验身份，按拒绝处理。
   */
  entityId: string | null
}

/**
 * 项目系统状态 —— UI-02 §8.5 四个允许值。
 * 必须由主进程的真实检查（目录 / project.db 是否存在、能否打开）得出，
 * 不得用创作进度替代。
 */
export type ProjectHealth = 'normal' | 'path_unavailable' | 'db_error' | 'needs_relocate'

/** 注册表一行 + 本次检查结果（`registry.list` 返回） */
export interface ProjectListItem extends ProjectRegistryRow {
  health: ProjectHealth
  /**
   * 本次检查的具体原因（`normal` = null）。
   * UI-02 §9.2：打开失败必须给明确原因，不能只显示「数据库异常」。
   */
  healthReason: string | null
}

/** 我的项目统计区（UI-02 §5）：全部 / 最近 7 天打开 / 仅系统异常 */
export interface ProjectRegistryStats {
  total: number
  recent: number
  needsAttention: number
}

/**
 * 启动自动打开上次项目的决策结果（R-041）。
 *
 * - `open`   → 进入 `path`（等价于点卡片打开）
 * - `none`   → 没有历史项目，停在「我的项目」
 * - `reject` → 有候选但校验失败，停在「我的项目」并用 `reason` 提示一次
 */
export interface StartupDecision {
  action: 'open' | 'none' | 'reject'
  /** 候选来源：`explicit` = `--project <路径>`；`lastOpened` = 注册表里最近打开的项目 */
  source: 'explicit' | 'lastOpened' | 'none'
  path: string | null
  name: string | null
  /** `reject` 时给用户看的具体原因；其余为 null */
  reason: string | null
}

/** 素材库只读列表的一行（`doc_media_file`） */
export interface MediaFileRow {
  bizId: string
  relPath: string
  fileName: string
  mime: string
  size: number
  sourceType: string
  lifecycle: string
  status: string
  createdAt: number
}

// ---------- UI-11 素材库（全局页面，跨项目聚合） ----------

/** 素材类型：由 mime 派生（image/* / video/* / audio/* / 其他） */
export type MediaLibraryType = 'image' | 'video' | 'audio' | 'other'

/**
 * 业务关系状态（UI-11 §4.2 / §8.5）：
 *   candidate = 有未删除的媒体版本，但没有一个 adopted；
 *   adopted   = 至少一个未删除版本 review_status = adopted；
 *   unlinked  = 没有任何媒体版本（只有文件记录）。
 * 它是**业务关系**，不是文件系统状态（文件状态另见 MediaFileStatus）。
 */
export type MediaLibraryBizStatus = 'candidate' | 'adopted' | 'unlinked'

/** 素材库排序（UI-11 §8.9）；默认最近添加 */
export type MediaLibrarySort =
  | 'added_desc'
  | 'added_asc'
  | 'name_asc'
  | 'name_desc'
  | 'size_desc'
  | 'size_asc'

/** 来源筛选（UI-11 §8.7）：只认登记值，不自行推断 */
export type MediaLibrarySourceType = 'imported' | 'generated'

/**
 * 来源细分（U11-03 / UI-11 §8.7，派生值，不新增存储列）：
 *   imported        外部导入（未归属任何业务对象）
 *   generated       生成（登记了 generated，但归因不到具体任务类型）
 *   image_generated AI 图片生成（尚未落成镜头 / 资产版本的生成图）
 *   video_generated AI 视频生成（尚未落成镜头版本的生成视频）
 *   image_edit      局部优化结果
 *   asset_image     资产图片（角色 / 场景 / 道具的参考图版本）
 *   shot_image      镜头图片
 *   video_result    视频生成结果（已落成镜头视频版本）
 *   other           其他文件（txt / md / json 等）
 *   unknown         未知来源（登记值缺失，界面显示「未知来源」）
 * 派生顺序见 `media-library/index.ts` 的 `sourceKindOf`；不猜、无法归因就 unknown。
 */
export type MediaLibrarySourceKind =
  | 'imported'
  | 'generated'
  | 'image_generated'
  | 'video_generated'
  | 'image_edit'
  | 'asset_image'
  | 'shot_image'
  | 'video_result'
  | 'other'
  | 'unknown'

/** 素材库查询：全部可选；不传 = 不过滤（lifecycle 不传 = 全部生命周期） */
export interface MediaLibraryQuery {
  /** 指定项目（绝对路径）；不传 = 全部已登记项目 */
  projectPath?: string
  type?: MediaLibraryType
  status?: MediaFileStatus
  lifecycle?: MediaLifecycle
  /** 业务关系状态（候选 / 已采用 / 未关联） */
  bizStatus?: MediaLibraryBizStatus
  /** 来源类型（登记原值：导入 / 生成） */
  sourceType?: MediaLibrarySourceType
  /** 来源细分（UI-11 §8.7 的 7+1 类；派生值） */
  sourceKind?: MediaLibrarySourceKind
  /** 添加时间下界（epoch ms）；时间筛选由界面换算成这个值 */
  createdAfter?: number
  /** 排序；默认最近添加 */
  sort?: MediaLibrarySort
  /** 文件名 / 项目名 / 文件 ID（不搜文件内容） */
  keyword?: string
  /** 默认 50，上限 500 */
  limit?: number
  offset?: number
}

/** 左侧分类统计（UI-11 §7.3）：数量必须来自数据库实际统计 */
export interface MediaLibraryStats {
  /** 全部未删除素材 */
  total: number
  image: number
  video: number
  audio: number
  other: number
  /** 已删除（回收站）素材 */
  deleted: number
}

/** 素材库列表的一行：物理文件 + 所属项目 + 引用计数 */
export interface MediaLibraryRow {
  /** 项目绝对路径（跨项目聚合，界面按它跳转） */
  projectPath: string
  projectName: string
  /** 物理文件 ID（doc_media_file.biz_id） */
  bizId: string
  /** 原始文件名 */
  fileName: string
  /** 显示名称（UI-11 §14）；没改过名时等于原始文件名 */
  displayName: string
  /** 存储名（rel_path 的文件名部分） */
  storageName: string
  /** 相对项目根的 POSIX 路径（只是别名，身份仍是 sha256） */
  relPath: string
  mime: string
  mediaType: MediaLibraryType
  size: number
  /** 图片 / 视频的像素宽高；读不到为 null（不伪造） */
  width: number | null
  height: number | null
  /** 视频 / 音频时长（秒）；读不到为 null */
  durationSec: number | null
  sourceType: string
  /** 来源细分（U11-03，派生自登记值 + 归属对象 + 任务类型） */
  sourceKind: MediaLibrarySourceKind
  /** 业务关系状态：候选 / 已采用 / 未关联 */
  bizStatus: MediaLibraryBizStatus
  lifecycle: MediaLifecycle
  /** 按磁盘现状计算：文件不存在 = file_missing；否则沿用登记状态 */
  status: MediaFileStatus
  createdAt: number
  /** 业务引用数（资产 / 镜头 / 任务 / 交付，去重） */
  refCount: number
}

export interface MediaLibraryListResult {
  rows: MediaLibraryRow[]
  total: number
}

/** 引用类型：资产 / 镜头 / 任务 / 交付 */
export type MediaLibraryRefKind = 'asset' | 'shot' | 'job' | 'delivery'

/** 一条业务引用（详情抽屉的「关联对象」） */
export interface MediaLibraryRef {
  kind: MediaLibraryRefKind
  bizId: string
  name: string
  /** kind=asset 时可跳转资产工作台（character / scene / prop） */
  assetType?: AssetType
  /** kind=shot 时用于切集 */
  episodeBizId?: string
  /** 业务状态（候选 / 已采用 / 任务状态 / 交付状态） */
  status?: string
}

export interface MediaLibraryDetail {
  row: MediaLibraryRow
  /** 磁盘上是否真的存在 */
  exists: boolean
  /** 绝对路径（只给界面显示与定位，读写走主进程） */
  absPath: string
  refs: MediaLibraryRef[]
  /** 导入方式（素材库导入 / 外部视频导入 / 资产图片导入 / 任务生成 …） */
  importMethod: string
  /** 来源业务模块（素材库 / 分镜 / 资产工作台 / 任务中心 …） */
  sourceModule: string
  /** 来源任务 ID（doc_job.biz_id）；来自 AI 生成任务时才有 */
  sourceJobBizId: string
}

/** mediaLibrary.import 的逐文件结果 */
export interface MediaLibraryImportFileResult {
  file: string
  status: 'imported' | 'skipped' | 'failed'
  bizId?: string
  /** 跳过时指向已存在的素材 ID（哈希相同） */
  duplicateOf?: string
  reason?: string
}

/** mediaLibrary.import 的逐文件结果 */
export interface MediaLibraryImportResult {
  imported: number
  skipped: number
  rejected: { file: string; reason: string }[]
  /** 新导入的文件（原名 + 分配的素材 ID） */
  files: { file: string; bizId: string }[]
  /** 逐文件成功 / 跳过 / 失败（UI-11 §13.6） */
  results: MediaLibraryImportFileResult[]
  canceled?: boolean
}

/** mediaLibrary.importCheck：导入预览（不复制文件、不写库） */
export interface MediaLibraryImportCheckItem {
  /** 用户选中的原始绝对路径 */
  file: string
  name: string
  /** 支持的类型；不支持的格式为 unsupported */
  mediaType: MediaLibraryType | 'unsupported'
  size: number
  exists: boolean
  /** 是否已存在相同文件（按 sha256，不按文件名） */
  duplicate: boolean
  /** 命中的已有素材 ID */
  duplicateOf?: string
  /** 不能导入的原因 */
  reason?: string
}

export interface MediaLibraryImportCheckResult {
  projectPath: string
  items: MediaLibraryImportCheckItem[]
}

/** mediaLibrary.pickFiles：Main 层弹系统文件选择框 */
export interface MediaLibraryPickResult {
  canceled: boolean
  /** 当前环境没有系统文件选择框（web 测试台） */
  unsupported?: boolean
  files: string[]
}

/** mediaLibrary.exportFile 的逐文件结果 */
export interface MediaLibraryExportItem {
  bizId: string
  /** 所属项目绝对路径（批量跨项目导出时用于分组展示） */
  projectPath?: string
  /** 导出后的文件名（同名时自动加序号，不覆盖） */
  fileName: string
  /** 目标目录里的绝对路径 */
  targetPath: string
}

/** 批量导出的分组：一个项目一组（跨项目一次导到一个文件夹） */
export interface MediaLibraryExportGroup {
  projectPath: string
  fileBizIds: string[]
}

/** mediaLibrary.trashBatch 的逐条结果 */
export interface MediaLibraryBatchTrashItem {
  projectPath: string
  bizId: string
  displayName: string
  /** 被拒绝的原因（有引用 / 项目不可访问 / 找不到 …） */
  reason?: string
  refCount?: number
}

/**
 * mediaLibrary.trashBatch：批量逻辑删除（U11-01）。
 * 逐条独立：有业务引用的素材拒绝并放 `refused`，不影响其他条目。
 */
export interface MediaLibraryBatchTrashResult {
  ok: boolean
  deleted: MediaLibraryBatchTrashItem[]
  refused: MediaLibraryBatchTrashItem[]
}

export interface MediaLibraryExportResult {
  ok: boolean
  canceled?: boolean
  exported: MediaLibraryExportItem[]
  failed: { file: string; bizId?: string; reason: string }[]
  /** 整体失败（未选目录 / 目录不可写 …） */
  error?: string
}

/**
 * 素材库写操作的统一结果。
 * 拒绝不是异常：trash / purge 有引用时返回 ok:false + refCount，界面据此展示引用列表。
 */
export interface MediaLibraryMutationResult {
  ok: boolean
  row?: MediaLibraryRow
  refCount?: number
  reason?:
    | 'notFound'
    | 'projectUnavailable'
    | 'deleted'
    | 'referenced'
    | 'hashMismatch'
    | 'typeMismatch'
    | 'notMissing'
    | 'pathTaken'
    | 'badPath'
    | 'ioError'
  message?: string
}

export interface MediaLibraryLocateResult {
  ok: boolean
  error?: string
  /** 被打开的文件夹（绝对路径） */
  path: string
  /** 文件本身是否还在 */
  exists: boolean
}

/**
 * 项目概览五项统计 —— 口径见《03-UI裁决与状态字典》R-037，由主进程业务层统一计算。
 * 前端只负责显示，不得再自行写 SQL 推同一指标。
 *
 * A-16：单项读取失败时该值为 null，其它项照常返回；是否失败由 `ProjectOverview.modules` 说明。
 */
export interface ProjectOverviewStats {
  /** 资料数 = 分集 + 剧本 + 场次 + 角色 + 场景 + 道具 + 提示词（不含分镜） */
  materials: number | null
  /** 资产数 = 已建立的角色 / 场景 / 道具资产主体数（不看有没有图片） */
  assets: number | null
  /** 分镜数 = 镜头记录数 */
  shots: number | null
  /** 已保存视频数 = 本地已保存（媒体文件 active / ok）的视频文件数，不要求已采用 */
  savedVideos: number | null
  /** 待处理任务 = 5 个流程态 + 结果 file_status=download_failed 的任务 */
  pendingTasks: number | null
}

/** 概览里一个可独立读取的模块的加载结果（A-16 / UI-04 §9.3） */
export interface ProjectOverviewModuleStatus {
  /** false = 这个模块这次没读出来；界面显示「暂不可用」+ 重试，不影响其它模块 */
  ok: boolean
  /** 失败原因（单个模块的诊断信息；不暴露给用户时也不清空） */
  error: string | null
}

/** 概览所有模块的加载状态：五项统计各一项，活动 / 待处理 / 分集各一项 */
export interface ProjectOverviewModules {
  stats: Record<keyof ProjectOverviewStats, ProjectOverviewModuleStatus>
  recentActivity: ProjectOverviewModuleStatus
  pendingItems: ProjectOverviewModuleStatus
  episodes: ProjectOverviewModuleStatus
}

/** 项目活动的一行（change_log，已过滤任务/系统噪音；与任务历史分开，见 R-025） */
export interface ProjectActivityRow {
  op: string
  entity: string
  note: string | null
  at: number
}

/**
 * 概览「待处理事项」的来源（UI-04 §7.1 / §7.3）。
 * 优先级由高到低：project（项目数据异常）> job（任务失败）> doc_issue（资料校验）
 * > review（等待审核）> reminder（普通提醒）。
 */
export type ProjectPendingKind = 'project' | 'job' | 'doc_issue' | 'review' | 'reminder'

/** 概览「待处理事项」的操作入口；只有确实支持的操作才由主进程给出 */
export type ProjectPendingAction = 'docs' | 'assets' | 'shots' | 'tasks' | 'recheck'

/** 概览「待处理事项」一行（UI-04 §7.2：图标 / 标题 + 辅助说明 / 时间 + 操作入口） */
export interface ProjectPendingItem {
  kind: ProjectPendingKind
  title: string
  detail: string | null
  /** 发生时间（毫秒时间戳）；同一优先级内按它倒序 */
  at: number
  action: ProjectPendingAction
  /**
   * A-15：任务类事项对应的任务号。点它直接定位任务中心里这条任务；
   * 其它类型没有任务号 = null（界面按 action 跳对应模块）。
   */
  jobBizId: string | null
}

/** 概览页分集概况的一行 */
export interface ProjectOverviewEpisode {
  bizId: string
  title: string | null
  shotCount: number
}

/** 项目概况页（UI-04）要的数据 —— 全部来自新基线 `doc_*` 表与 change_log */
export interface ProjectOverview {
  name: string
  path: string
  createdAt: number
  /** 项目简介：来自全局注册表（UI-04 §4.1）；没有简介 = null（不是空串） */
  description: string | null
  /** 最近打开时间：来自全局注册表；从未打开 = null（UI-04 §4.1） */
  lastOpenedAt: number | null
  /** 项目封面相对路径（`cover/cover.<ext>`）；没有封面 = null，界面用 `media.thumb` 读（UI-04 §4.2） */
  coverRelPath: string | null
  stats: ProjectOverviewStats
  /** A-16：每个模块这次的加载状态；单模块失败不把整页 stats 置空 */
  modules: ProjectOverviewModules
  /** 最近 8 条项目活动，按时间倒序 */
  recentActivity: ProjectActivityRow[]
  /** 待处理事项：按 UI-04 §7.3 优先级排序，最多 5 条（§7.2） */
  pendingItems: ProjectPendingItem[]
  episodes: ProjectOverviewEpisode[]
}

// ---------- 素材文件核对（13.2 第 6 条：库有记录但文件丢失） ----------

/** 一条「库有登记、磁盘上没有（或大小为 0）」的素材文件 */
export interface MissingMediaFile {
  /** 相对工程根的 POSIX 路径（身份仍是 sha256，路径只是别名） */
  relPath: string
  /** 引用这条文件的资产版本；没有版本引用的孤立文件为 null */
  versionBizId: string | null
  assetType: string | null
  assetBizId: string | null
}

/** `media.verify` 写回的一条物理文件状态（只在确实变化时出现） */
export interface MediaVerifyMarkedFile {
  fileBizId: string
  relPath: string
  /** file_missing = 磁盘上没有；file_invalid = 存在但为空/不可用 */
  status: 'file_missing' | 'file_invalid'
  previousStatus: MediaFileStatus
  /** 同步标成同状态的任务结果条数；任务主状态保持 succeeded */
  resultsMarked: number
}

/**
 * `media.verify` 的结果：查了多少、缺了哪些。
 *
 * `mediaApi.verify` 会**写回**文件状态（`doc_media_file.status` +
 * `doc_job_result.file_status`），任务主状态不动；只读核对（如概况页）
 * 走 `verifyMediaFiles`，结果里没有 `marked`。
 */
export interface MediaVerifyResult {
  checked: number
  missing: MissingMediaFile[]
  marked?: MediaVerifyMarkedFile[]
}

// ---------- 对账报告（DR-7） ----------

export interface ReconcileOkItem {
  relPath: string
  hash: string
}

export interface ReconcileReboundItem {
  id: number
  from: string
  to: string
  hash: string
}

export interface ReconcileConflictItem {
  id: number
  relPath: string
  beforeHash: string
  afterHash: string
}

export interface ReconcilePendingItem {
  id: number
  wasPath: string
  candidates: string[]
  hash: string
}

export interface ReconcileOrphanItem {
  relPath: string
  hash: string
}

export interface ReconcileMissingItem {
  id: number
  relPath: string
  hash: string
}

export type ReconcileBucket = 'ok' | 'rebound' | 'conflict' | 'pending' | 'orphan' | 'missing'

export interface ReconcileReport {
  root: string
  scannedAt: string
  /** 索引里的行数 */
  indexRows: number
  /** 盘上扫到的文件数（不含账本与回收站） */
  diskFiles: number
  ok: ReconcileOkItem[]
  rebound: ReconcileReboundItem[]
  conflict: ReconcileConflictItem[]
  pending: ReconcilePendingItem[]
  orphan: ReconcileOrphanItem[]
  missing: ReconcileMissingItem[]
  /** manifest 层面的问题（解析失败 / 缺 entityId / 记录的哈希对不上） */
  manifestIssues: string[]
  /** 无 conflict / pending / orphan / missing 才算健康 */
  healthy: boolean
}

export interface ReconcileApplyResult {
  applied: number
  states: Record<ReconcileBucket, number>
}

// ---------- 集与镜头（进度展示用 DTO，纯数据） ----------

export type Severity = 'ok' | 'warn' | 'block'
export type Remedy = 'shorten' | 'lengthen' | 'split'

export interface EpisodeRow {
  id: number
  epCode: string
  /** 集名（序章 / 番外 …）；null = 显示「第 N 集」 */
  name: string | null
  orderIdx: number
  state: string
  subtitleState: string
  shotCount: number
  lockedCount: number
  /** 已过拆镜（S2 及以后）的镜头数 */
  splitCount: number
  /** 分镜进度 0–1（已确认分镜 / 总镜头） */
  splitRatio: number
  /** 定稿率 0–1（S13/S14 / 总镜头）——验收之后才有意义 */
  lockRatio: number
}

export interface ShotRow {
  id: number
  code: string
  orderIdx: number
  /** 对应方案里的行号（方案内镜序 = planRowIdx + 1）；手工建的镜头为 null */
  planRowIdx: number | null
  /** 这条镜头属于哪一版方案（手工建为 null） */
  planVersion: number | null
  sceneNo: number
  shotSize: string | null
  duration: number | null
  prompt: string | null
  dialogue: string | null
  /** S0–S15，具体码由领域层定义；这里只透传给界面 */
  state: string
  stateLabel: string
  charCount: number
  /** 字/秒；无台词为 null */
  ratio: number | null
  severity: Severity
  validationMessage: string
  remedies: Remedy[]
  /** 当前状态下允许的转移 id（界面据此决定按钮亮不亮） */
  legalActions: string[]
  chosenCandidateId: number | null
  /** IR-8：5 格进度条（分镜 / 首帧 / 抽卡 / 验收 / 定稿） */
  phases: PhaseCell[]
  /** 运镜 */
  camera: string | null
}

// ---------- 进度与待办（IR-8 / IR-4） ----------

export type PhaseKey = 'storyboard' | 'frame' | 'take' | 'review' | 'lock'
/** 灰 未开始 / 蓝 进行中 / 黄 等人工 / 绿 已完成 / 红 失败或返工 */
export type PhaseStatus = 'todo' | 'active' | 'wait' | 'done' | 'fail'

export interface PhaseCell {
  key: PhaseKey
  label: string
  status: PhaseStatus
}

export interface TodoItem {
  kind: string
  shotCodes: string[]
  message: string
  /** 是否阻塞下游（排在前面的依据） */
  blocksDownstream: boolean
}

// ---------- 标记（W27 交付面的"看片批注"） ----------
/**
 * 标记 **不是返工**：它是一句批注，不动镜头状态。
 * 返工是"这一镜要重做"，会推 S13/S14 → S15 并让产物过期。
 */


// ---------- 一镜的版本记录（只记录，不判过期） ----------

export interface TimelineAssetRef {
  versionLabel: string
  entityCount: number
  createdAt: number
}

export interface TimelineCand {
  label: string
  createdAt: number
  /** 是不是当前选中的那张 */
  chosen: boolean
  /** 生成这张时用的提示词（可空：导入的或早期数据没有） */
  prompt: string | null
}

export interface TimelineEvent {
  at: number
  actor: string
  text: string
}

export interface ShotTimeline {
  /** 这一集当前的资产版本（生成时用的是当时最新那版） */
  assetSet: TimelineAssetRef | null
  frames: TimelineCand[]
  videos: TimelineCand[]
  events: TimelineEvent[]
}

// ---------- 视频（一个镜头的候选视频，含音频） ----------

export interface VideoCandidateRow {
  id: number
  /** v001 */
  label: string
  relPath: string
  model: string | null
  duration: number | null
  createdAt: number
}

// ---------- 首帧（一个镜头的候选图） ----------

export interface FrameCandidateRow {
  id: number
  /** v001 */
  label: string
  relPath: string
  createdAt: number
}

// ---------- 项目级资产库（人物 / 场景 / 道具，全剧唯一） ----------

export interface ProjectAssetRow {
  id: number
  kind: 'character' | 'scene' | 'prop'
  name: string
  desc: string
  sourceEpisodeId: number | null
  createdAt: number
  updatedAt: number
}

export interface ProjectAssetConflict {
  kind: 'character' | 'scene' | 'prop'
  name: string
  /** 库里已有的（第一次为准） */
  existing: string
  /** 这次拆镜给出的 */
  incoming: string
}

// ---------- 提示词资产 ----------

export interface PromptTemplateRow {
  id: number
  agentKey: string
  version: number
  /** v001 */
  versionLabel: string
  roleText: string
  rulesText: string
  inputDesc: string | null
  outputTmpl: string | null
  note: string | null
  /** draft / adopted / archived */
  state: string
  createdAt: number
}

// ---------- 资产类型 / 用途视图（doc_media_version.view_kind） ----------

/** 资料中心的三类可视资产（角色 / 场景 / 道具）；镜头图片不走这套视图 */
export type AnchorKind = 'character' | 'scene' | 'prop'

/**
 * 用途 / 视图（R-032，落在 `doc_media_version.view_kind`）。
 * 注册表与中文名在 `@shared/view-kind`，这里只定取值。
 */
export type ViewKind =
  | 'portrait'
  | 'turnaround'
  | 'closeup'
  | 'empty'
  | 'angle_1'
  | 'angle_2'
  | 'angle_3'
  | 'angle_4'
  | 'angle_5'
  | 'angle_6'
  | 'angle_7'
  | 'angle_8'
  | 'angle_9'
  | 'hero'
  | 'detail'

// ---------- 项目画面定调（全项目一套，资产图共用） ----------

export interface ProjectStyle {
  /** 题材，如 现实悬疑 · 小城 */
  genre: string
  /** 质感词，如 电影质感、胶片颗粒、纪实 */
  texture: string
  /** 光比，如 柔和侧光、低照度 */
  lighting: string
  /** 色彩，如 冷灰偏青 */
  color: string
  /** 镜头语言，如 35mm 浅景深 */
  lens: string
  /** 负面词，如 变形、多余手指、文字、水印、模糊 */
  negative: string
}

// ---------- 资产集（一集的人物/场景/道具，整版管理） ----------

export interface SplitAssetItem {
  name: string
  desc: string
  /** 结构化外观字段：角色 13 项 / 场景 7 项 / 道具 6 项；空字段不存这个键 */
  appearance?: Record<string, string>
}

export interface SplitAssets {
  characters: SplitAssetItem[]
  scenes: SplitAssetItem[]
  props: SplitAssetItem[]
}

// ---------- 拆镜方案（split_plan，集级整版） ----------

/** 方案里的一行（AI 返回的形状，未落库） */
export interface SplitPlanRowInput {
  shotSize: string
  duration: number
  dialogue: string
  prompt: string
  /** 场次号；原文有场次标记时由工具填，没有就是 null */
  scene?: number | null
  /** 这句台词是谁说的（名字；无台词为 null） */
  speaker?: string | null
  /** 这一镜有谁（名字） */
  characters?: string[]
  /** 这一镜在哪（场景名） */
  sceneName?: string | null
  /** 这一镜的关键道具（名字） */
  props?: string[]
  camera?: string | null
}

export interface SplitPlanRow extends SplitPlanRowInput {
  rowIdx: number
  /** pending / adopted / skipped */
  state: string
  shotId: number | null
}

export interface SplitPlan {
  id: number
  episodeId: number
  /** **临时方案为 null**（生成时不分版本号，保留入库才分配） */
  version: number | null
  /** v001 / 临时 */
  versionLabel: string
  /** temp / draft / adopted / archived */
  state: string
  model: string | null
  /** api / local */
  sourceKind: string
  tokensIn: number | null
  tokensOut: number | null
  elapsedMs: number | null
  createdAt: number
  rows: SplitPlanRow[]
  /** 这一版给出的人物/场景/道具描述（临时方案也有） */
  assets?: SplitAssets | null
}

/** 拆镜方案里的一行（**还没落库**，采纳才变成镜头） */
export interface ProposedShot {
  shotSize: string
  duration: number
  dialogue: string
  prompt: string
  /** 这句台词谁说的（无台词为 null） */
  speaker?: string | null
  /** 这一镜有谁 */
  characters?: string[]
  /** 这一镜在哪（场景名） */
  sceneName?: string | null
  /** 关键道具 */
  props?: string[]
  /** 运镜：固定 / 缓推 / 横移 / 越肩 / 急推急停 … */
  camera?: string | null
}

/** 一版方案附带的人物/场景/道具描述 */
export interface ProposedAssets {
  characters: { name: string; desc: string; appearance?: Record<string, string> }[]
  scenes: { name: string; desc: string; appearance?: Record<string, string> }[]
  props: { name: string; desc: string; appearance?: Record<string, string> }[]
}

export interface SplitSuggestion {
  shots: ProposedShot[]
  /** 模型原话（排障用，不入库） */
  raw: string
  elapsedMs: number
  /** 越界的行（字数 ÷ 时长 超硬上限）—— 让人看见，不偷偷改 */
  issues: { index: number; reason: string }[]
  usage?: { inputTokens: number; outputTokens: number }
}

/**
 * 标记 **不是返工**：它是一句批注，不动镜头状态。
 * 返工是"这一镜要重做"，会推 S13/S14 → S15 并让产物过期。
 */
export interface MarkRow {
  id: number
  shotId: number
  shotCode: string
  kind: string
  /** open / fixed */
  state: string
  note: string | null
  atMs: number | null
  createdAt: number
}

// ---------- 维护（W29） ----------

export interface MaintResult {
  kind: string
  freedBytes: number
  detail: Record<string, unknown>
}

export interface MaintRunRow {
  id: number
  kind: string
  startedAt: number
  endedAt: number | null
  freedBytes: number
  ok: boolean
  detail: Record<string, unknown> | null
}

export interface BackupRow {
  name: string
  bytes: number
  at: number
}

export interface CreateShotResult {
  shot: ShotRow
}

// ---------- 过期传播（W12） ----------

export interface StaleReason {
  kind: string
  entityId: number | null
  label: string
  at: string
}

export interface StalenessInfo {
  reasons: StaleReason[]
  stale: boolean
  staleArtifacts: number
}

export interface ClearStaleResult {
  cleared: boolean
  subtitleFrom: string
  subtitleTo: string
}

// ---------- 候选版本谱系（W13） ----------

/**
 * 候选主体类型（`candidate.subject_type`）。
 *
 * E-13 起改为注册表驱动：主体类型在 `main/domain/subject-registry.ts` 注册
 * （表 / 列 / 序号键 / 版本读取），新增类型只加注册行，不再改这个共享联合。
 * 现有三类：frame（镜头首帧图）/ video（镜头视频）/ anchor（锚点参考图）。
 */
export type CandidateSubject = string

export interface CandidateRow {
  id: number
  subjectType: string
  subjectId: number
  version: number
  /** 显示标签 v001 */
  label: string
  status: string
  rejectReason: string | null
  relPath: string | null
  contentHash: string | null
  source: string
  cost: number
  /** 是不是当前指针指向的那一个（指针 ≠ 版本，回退只改指针） */
  isChosen: boolean
  createdAt: number
}

export interface ChooseCandidateResult {
  candidate: CandidateRow
  /** 这次选择推进了镜头状态（S12 → S13）；没推进为 null */
  advancedTo: string | null
  /** 这次选择让下游过期了 */
  propagated: boolean
}

// ---------- 成本归集（W15） ----------

export interface CostStageRow {
  stage: string
  est: number
  real: number
  /** (real - est) / est；两边都有值才算，否则 null */
  deviation: number | null
}

export interface CostCorrectionRow {
  stage: string
  estSum: number
  realSum: number
  /** 从历史现算的修正系数，夹在 [0.2, 5] */
  factor: number
  samples: number
}

export interface CostSummary {
  episodeId: number
  est: number
  real: number
  currency: string
  byStage: CostStageRow[]
  byShot: { shotId: number | null; amount: number }[]
  corrections: CostCorrectionRow[]
}

export interface CostEstimate {
  stage: string
  /** 按模型标价算出来的基础值 */
  base: number
  factor: number
  /** base × factor */
  amount: number
  samples: number
}

// ---------- 队列（W21） ----------

export interface TaskRow {
  id: number
  kind: string
  state: string
  priority: number
  shotId: number | null
  anchorId: number | null
  remoteId: string | null
  errorKind: string | null
  errorMsg: string | null
  retries: number
  costEst: number | null
  costReal: number | null
  candidateId: number | null
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
}

export interface QueueStats {
  byKind: Record<'image' | 'video', Record<string, number>>
  imagePool: number
  videoPool: number
  circuitOpen: boolean
  circuitReason: string | null
  paused: boolean
}

export interface CancelTaskResult {
  mode: 'remove' | 'abandon' | 'refuse'
  reason: string
}

// ---------- 字幕（W26） ----------

export interface SubtitleLineRow {
  id: number
  orderIdx: number
  startMs: number
  endMs: number
  text: string
  shotId: number | null
  confirmed: boolean
  updatedAt: number
}

/** 可用的强制对齐器（E-03：文本 + 音频 → 对齐，不做 ASR 转写） */
export interface SubtitleAlignerInfo {
  name: string
  label: string
  requires: string
}

/** 检测到但不能用的对齐器（例如 whisper-cli 缺模型文件） */
export interface SubtitleAlignerUnavailable {
  name: string
  label: string
  reason: string
}

export interface SubtitleAlignerStatus {
  /** 配置里写的名字；null = 未配置 */
  configured: string | null
  /** 当前真正可用的名字；null = 不可用 */
  active: string | null
  activeLabel: string | null
  available: SubtitleAlignerInfo[]
  unavailable: SubtitleAlignerUnavailable[]
  /** 未配置 / 配置不可用时的说明与配置方法 */
  hint: string
}

export interface SubtitleAudioStatus {
  found: boolean
  relPath: string | null
  source: 'episode-audio' | 'proxy' | 'final-cut' | null
}

export interface SubtitleTrack {
  episodeId: number
  /** C0 无字幕 / C1 已对齐 / C2 待校对 / C3 已校对 / C4 已过期 */
  state: string
  stateLabel: string
  lines: SubtitleLineRow[]
  allConfirmed: boolean
  legalActions: string[]
  /** 强制对齐器状态（E-03）。没配置就不许出现「可点但必失败」的对齐按钮 */
  aligner: SubtitleAlignerStatus
  /** 该集音频（对白音轨 / 代理 / 成片）；没有就 audioMissing */
  audio: SubtitleAudioStatus
  /** 状态合法 + 有音频 + 有对齐器 */
  canAlign: boolean
}

export interface SubtitleExport {
  relPath: string
  lines: number
}

// ---------- 交付（W27） ----------

export interface DeliveryShotRow {
  shotId: number
  code: string
  orderIdx: number
  durationSec: number
  candidateId: number | null
  relPath: string | null
  absPath: string | null
  exists: boolean
  /** null = 这一镜没问题 */
  issue: string | null
}

export interface DeliveryPreflight {
  episodeId: number
  epCode: string
  /** 全部镜头都能导出才为 true */
  ready: boolean
  shots: DeliveryShotRow[]
  issues: string[]
  totalDurationSec: number
}

export interface ExportResult {
  artifactId: number
  relPath: string
  absPath: string
  version: number
  width: number
  height: number
  durationSec: number
  sizeBytes: number
  shots: number
}

export interface AssetPackResult {
  dirRel: string
  dir: string
  files: { code: string; name: string; bytes: number }[]
  totalDurationSec: number
}

export interface ArtifactRow {
  id: number
  kind: string
  version: number
  relPath: string | null
  state: string
  createdAt: number
  exists: boolean
}

// ---------- 凭据库（W8） ----------

/**
 * 凭据的**元信息** —— 注意只有键名和时间。
 * 值永不经过 IPC 往界面走。
 */
export interface SecretMetaRow {
  ref: string
  updatedAt: number
}

export interface SecretBackendInfo {
  /** DPAPI 是否可用（不可用则拒绝存任何东西） */
  available: boolean
  /** 凭据文件路径（便于排查，不含任何值） */
  file: string
  platform: string
}

// ---------- 图片服务商（OpenAI 兼容） ----------

/**
 * 服务商配置视图 —— 给设置界面用。
 * `apiKeyMasked` 形如 `sk-****1234`；**明文永不经过 IPC**。
 */
export interface ProviderConfigView {
  providerId: string
  baseUrl: string
  model: string
  imageSize: string
  hasApiKey: boolean
  apiKeyMasked: string | null
}

export interface ProviderTestResult {
  ok: boolean
  message?: string
  latencyMs?: number
}

// ---------- 设置：模型与 API（UI-13） ----------

export type ProviderTypeView = 'openai-image' | 'openai-compatible' | 'vylai-queue'
export type AuthTypeView = 'bearer' | 'none'
export type ProviderStatusView =
  | 'unconfigured'
  | 'untested'
  | 'connected'
  | 'failed'
  | 'incomplete'
  | 'unavailable'
export type ModelKindView = 'image' | 'video'
/** 快速配置自动匹配模型能力的来源：服务商信息 / 预设精确登记 / 系列模板 / 基础能力 */
export type ModelCapabilityMatchSource = 'provider' | 'preset' | 'family' | 'base'
export type ModelStatusView =
  | 'unverified'
  | 'available'
  | 'unavailable'
  | 'incomplete'
  | 'provider_error'
  | 'disabled'
export type ConnectionCategoryView =
  | 'ok'
  | 'auth'
  | 'network'
  | 'rejected'
  | 'rate_limit'
  | 'unavailable'
  | 'unsupported'
  | 'timeout'
  | 'unknown'
export type CredentialStatusView = 'configured' | 'missing' | 'read_error'

/** 模型能力 —— 与适配器 `ModelCapability` 同口径；这里只是可编辑的配置视图 */
export interface ModelCapabilitiesView {
  textToImage: boolean
  imageToImage: boolean
  textToVideo: boolean
  imageToVideo: boolean
  multiReference: boolean
  firstLastFrame: boolean
  localEdit: boolean
  audio: boolean
  aspectRatios: string[]
  sizes: string[]
  resolutions: string[]
  durationsSec: number[]
  /**
   * 已废弃：不再作为「一次候选数」能力在界面暴露，保存时也不再提交。
   * 保留可选字段只为读取旧 providers.json；缺失 / 非法时后端按 1 兼容。
   */
  candidateCount?: number
  costEstimate: boolean
}

export interface ProviderLastTestView {
  ok: boolean
  category: ConnectionCategoryView
  message: string
  latencyMs: number
  at: number
}

export interface ProviderView {
  id: string
  name: string
  type: ProviderTypeView
  typeLabel: string
  baseUrl: string
  /** 卡片上脱敏展示（去 query / userinfo） */
  baseUrlMasked: string
  authType: AuthTypeView
  credentialRef: string
  defaultModelId: string | null
  /** U13-08：备注（UI-13 §5.5 字段；不参与适配器行为） */
  note: string
  timeoutMs: number
  /** 扩展请求头（高级配置；值里不放密钥） */
  extraHeaders: Record<string, string>
  status: ProviderStatusView
  statusLabel: string
  modelCount: number
  lastTest: ProviderLastTestView | null
  credentialStatus: CredentialStatusView
  hasApiKey: boolean
  /** 只有掩码；明文永不经过 IPC */
  apiKeyMasked: string | null
  createdAt: number
  updatedAt: number
}

export interface ModelView {
  providerId: string
  providerName: string
  modelId: string
  displayName: string
  kind: ModelKindView
  kindLabel: string
  capabilities: ModelCapabilitiesView
  capabilitySummary: string[]
  capabilitySource: 'adapter' | 'manual'
  capabilityVerified: boolean
  verifiedAt: number | null
  note: string
  status: ModelStatusView
  statusLabel: string
  disabled: boolean
  createdAt: number
  updatedAt: number
}

export interface DefaultModelRefView {
  providerId: string
  modelId: string
}

/** 因余额不足被暂停的服务商（E12 第六轮表 3 INSUFFICIENT_BALANCE） */
export interface PausedProviderView {
  providerId: string
  /** 展示名；服务商已被删除时回落到 providerId */
  name: string
}

export interface ProviderDefaultsView {
  image: DefaultModelRefView | null
  video: DefaultModelRefView | null
}

export interface ProviderConnectionView {
  ok: boolean
  category: ConnectionCategoryView
  categoryLabel: string
  message: string
  latencyMs: number
  at: number
}

/** 远程模型列表（UI-13 §8.3）：适配器支持 listModels 时从服务商拉取 */
export interface ProviderRemoteModelView {
  modelId: string
  displayName: string
  /** 适配器能判断类型时给出；拿不到为 null（由用户选择图片 / 视频） */
  kind: ModelKindView | null
  /** 本地已经配置过 */
  configured: boolean
  /** 服务商返回的能力元数据（仅包含服务商真实给出的字段） */
  capabilities?: Partial<ModelCapabilitiesView>
}
/** 模型列表结果分类：成功 / 空 / 不支持 / 认证 / 网络 / 超时 / 限流 / 不可用 / 被拒 / 未知 */
export type ModelListCategory =
  | 'ok'
  | 'empty'
  | 'unsupported'
  | 'auth'
  | 'network'
  | 'timeout'
  | 'rate_limit'
  | 'unavailable'
  | 'rejected'
  | 'unknown'
export interface ProviderModelListResult {
  /** 适配器是否支持获取模型列表；false 时界面必须明确提示手动填写模型 ID */
  supported: boolean
  models: ProviderRemoteModelView[]
  /** 人读说明：不支持 / 为空 / 获取失败原因 */
  message: string
  /** 错误 / 空结果分类；界面据此选择提示颜色与下一步操作 */
  category: ModelListCategory
}

export interface ProviderSaveInput {
  name: string
  type: ProviderTypeView
  baseUrl: string
  authType: AuthTypeView
  apiKey?: string
  defaultModelId?: string | null
  /** U13-08：备注（可选；空字符串表示清空） */
  note?: string
  timeoutMs?: number
  /** 网关需要的非密钥请求头（可选；值里不要放 API Key） */
  extraHeaders?: Record<string, string>
  /** 声明支持局部优化（/images/edits）；不传 = 保持原值 / false */
  supportsInpaint?: boolean
}

/** 快速配置结果：是否已经「连接 + 有可用图片模型 + 默认模型」 */
export type ProviderQuickConnectStatus = 'ready' | 'no_model' | 'connection_failed'

/** 快速配置从哪拿到模型：服务商列表 / 预设兜底 / 用户手填 */
export type ProviderQuickConnectModelSource = 'remote' | 'preset' | 'manual' | 'none'

/**
 * 快速配置请求（UI-13）：
 *   · 只要求预设 id + 服务商名称 + API Key；
 *   · 其余字段全部可选，供「高级配置」覆盖预设值（类型 / 地址 / 认证 / 超时 / 请求头 / 手动模型 ID）；
 *   · `providerId` 用于失败后重试：更新同一服务商，不重复新增。
 */
export interface ProviderQuickConnectInput {
  presetId: string
  name?: string
  apiKey?: string
  providerId?: string
  /** 覆盖预设地址（高级配置 / 测试用；快速表单默认不展示） */
  baseUrl?: string
  /** 覆盖预设服务商类型（高级配置） */
  type?: ProviderTypeView
  /** 覆盖预设认证方式（高级配置） */
  authType?: AuthTypeView
  timeoutMs?: number
  extraHeaders?: Record<string, string>
  /** 拉不到模型列表时使用的手动模型 ID（高级配置） */
  manualModelId?: string
}

export interface ProviderQuickConnectResult {
  ok: boolean
  status: ProviderQuickConnectStatus
  presetId: string
  provider: ProviderView
  connection: ProviderConnectionView
  modelSource: ProviderQuickConnectModelSource
  /** 本次新增的模型（重试时可能为空） */
  addedModels: ModelView[]
  /** 本次就绪的图片模型（新增或已存在） */
  model: ModelView | null
  /** 当前全局默认图片模型（快速流程只在没有默认时自动设置） */
  defaultModel: DefaultModelRefView | null
  /** 本次是否改了全局默认图片模型 */
  defaultChanged: boolean
  /** 一句人话结果说明 */
  message: string
  /** 失败时的一句话原因（界面只显示这一句） */
  reason: string | null
}

/** 快速配置第一步：连接服务商并探测可选模型（不添加任何模型） */
export type ProviderQuickPrepareStatus = 'connected' | 'connection_failed'

export interface ProviderQuickPrepareInput {
  presetId: string
  name?: string
  apiKey?: string
  /** 重试时更新同一个服务商，不重复新增 */
  providerId?: string
  baseUrl?: string
  type?: ProviderTypeView
  authType?: AuthTypeView
  timeoutMs?: number
  extraHeaders?: Record<string, string>
}

/** 可选模型：远端列表优先，预设已知模型补在末尾兜底 */
export interface ProviderQuickModelOption {
  modelId: string
  displayName: string
  /** 适配器 / 预设能确认类型时给出；拿不到为 null（必须由用户显式选择图片 / 视频） */
  kind: ModelKindView | null
  source: 'remote' | 'preset'
  /** 本地已经配置过 */
  configured: boolean
  /** 服务商返回的能力元数据（优先于预设 / 系列模板 / 基础能力） */
  capabilities?: Partial<ModelCapabilitiesView>
}

export interface ProviderQuickPrepareResult {
  ok: boolean
  status: ProviderQuickPrepareStatus
  presetId: string
  provider: ProviderView
  connection: ProviderConnectionView
  models: ProviderQuickModelOption[]
  /** 当前服务商实际支持的模型类型（视频协议未接入时为 ['image']） */
  supportedKinds: ModelKindView[]
  /** 一句人话结果说明 */
  message: string
  /** 失败时的一句话原因 */
  reason: string | null
}

/** 快速配置第二步：把用户选中的模型加入服务商并自检 */
export interface ProviderQuickAddModelInput {
  presetId: string
  providerId: string
  modelId: string
  displayName?: string
  kind: ModelKindView
  source?: 'remote' | 'preset' | 'manual'
  /** 服务商返回的能力元数据（从模型列表带入，优先于预设 / 系列模板） */
  capabilities?: Partial<ModelCapabilitiesView>
}

export type ProviderQuickAddModelStatus = 'ready' | 'verification_failed'

export interface ProviderQuickAddModelResult {
  ok: boolean
  status: ProviderQuickAddModelStatus
  provider: ProviderView
  /** 本次添加 / 复用的模型 */
  model: ModelView | null
  /** 本次是否新建了模型记录（已存在时为 false） */
  added: boolean
  modelSource: Exclude<ProviderQuickConnectModelSource, 'none'>
  /** 添加完成后的全局默认图片 / 视频模型 */
  defaults: ProviderDefaultsView
  /** 本次是否改了该类型的全局默认模型 */
  defaultChanged: boolean
  /** 未知模型按基础能力添加，需要用户之后核对能力 */
  needsCapabilityReview: boolean
  /** 本次新建模型的能力匹配来源；复用已有模型时为 null（保留原有配置） */
  capabilitySource: ModelCapabilityMatchSource | null
  /** 命中的模型系列名称（family 时有值，例如 Seedream 5.0 / Seedance 2.5） */
  capabilityFamily: string | null
  /** 一句人话结果说明 */
  message: string
  reason: string | null
}

export interface ModelSaveInput {
  providerId: string
  modelId: string
  displayName?: string
  kind: ModelKindView
  note?: string
  capabilities?: Partial<ModelCapabilitiesView>
}

/** 添加模型（自动能力匹配）：保存前按服务商预设 / 模型系列模板 / 基础能力自动填入能力 */
export interface ModelCreateAutoInput {
  providerId: string
  modelId: string
  displayName?: string
  kind: ModelKindView
  note?: string
  /** 服务商返回的能力元数据（从模型列表带入，优先于预设 / 系列模板） */
  capabilities?: Partial<ModelCapabilitiesView>
}

export interface ModelCreateAutoResult {
  model: ModelView
  capabilitySource: ModelCapabilityMatchSource
  capabilityFamily: string | null
  needsCapabilityReview: boolean
  verified: boolean
  errors: string[]
}

// ---------- 设置：系统设置（UI-14） ----------

export type CloseActionView = 'prompt' | 'quit' | 'tray'
export type LogLevelView = 'INFO' | 'WARN' | 'ERROR'

export interface AppSettingsView {
  /** R-041：启动自动打开上次项目（不可用则回「我的项目」），不提供开关 */
  launchIntoProjects: true
  closeAction: CloseActionView
    /** 用户选择：跟随系统 / 简体中文 / English */
    language: AppLanguage
  /** 空串 = 还没设置（用系统文档目录默认） */
  defaultProjectDir: string
  defaultProjectDirIsCustom: boolean
  documentsDefaultDir: string
  logLevel: LogLevelView
  /** UI-14 §5.5：桌面通知（默认开启） */
  desktopNotifications: boolean
  /** UI-14 §5.5-B：任务完成通知（默认开启；与 desktopNotifications 组合） */
  notifyTaskComplete: boolean
  /** UI-14 §5.5-C：系统异常通知（默认开启；与 desktopNotifications 组合） */
  notifySystemError: boolean
  /** UI-14 §5.3-B：启动时检查未完成任务（默认开启；只提示，不自动执行） */
  checkUnfinishedTasks: boolean
  /** UI-14 §5.3-C：启动时检查更新（默认开启） */
  updateCheck: boolean
  /** 空串 = 未配置更新服务 */
  updateUrl: string
  /** U14-17：最近一次检查更新的时间（epoch ms；null = 从未检查） */
  lastUpdateCheckAt: number | null
  /** 双并发池上限（FR-5.3）：图池默认 6 / 视频池默认 4，范围 1–20 */
  concurrencyImage: number
  concurrencyVideo: number
  /** 任务轮询间隔毫秒（默认 5000，范围 1000–60000） */
  jobPollIntervalMs: number
  /** 每个对象保留的资料版本数（默认 200，范围 50–2000；只在 project.maintain 时生效） */
  docVersionKeep: number
  /** 资料导入单文件上限（字节，默认 8 MB，范围 1–128 MB；界面显示与主进程校验共用） */
  docImportMaxBytes: number
  settingsFile: string
}

export interface AppSettingsPatch {
    closeAction?: CloseActionView
    language?: AppLanguage
  defaultProjectDir?: string | null
  logLevel?: LogLevelView
  desktopNotifications?: boolean
  notifyTaskComplete?: boolean
  notifySystemError?: boolean
  checkUnfinishedTasks?: boolean
  updateCheck?: boolean
  updateUrl?: string | null
  concurrencyImage?: number
  concurrencyVideo?: number
  jobPollIntervalMs?: number
  docVersionKeep?: number
  /** 资料导入单文件上限（字节，1–128 MB；主进程校验值必须是范围内的整数） */
  docImportMaxBytes?: number
}

export interface StorageUsageRow {
  key: 'project' | 'image' | 'video' | 'audio' | 'cache' | 'global'
  label: string
  bytes: number
}

export interface DiskSpaceView {
  totalBytes: number
  freeBytes: number
}

export interface CacheStatsView {
  totalBytes: number
  imageBytes: number
  videoBytes: number
  tempBytes: number
  fileCount: number
  dirs: string[]
}

export interface StorageInfoView {
  defaultProjectDir: string
  defaultProjectDirIsCustom: boolean
  documentsDefaultDir: string
  disk: DiskSpaceView | null
  usage: StorageUsageRow[]
  totalBytes: number
  cache: CacheStatsView
}

export interface CacheCleanResultView {
  freedBytes: number
  removed: number
  failed: number
  cache: CacheStatsView
}

/**
 * 备份 / 缓存清理进度事件（U14-02 / U14-14）。
 * 主进程只按真实阶段和真实计数推送；界面不根据文件名或大小估算百分比。
 */
export type SettingsProgressKind = 'backupProject' | 'backupGlobal' | 'cleanCache'

export type SettingsProgressPhase =
  | 'prepare'
  | 'snapshot'
  | 'copy'
  | 'finalize'
  | 'delete'
  | 'done'
  | 'failed'

export interface SettingsProgress {
  kind: SettingsProgressKind
  phase: SettingsProgressPhase
  /** 已成功处理的数量（已复制文件数 / 已删除缓存文件数） */
  done: number
  /** 计划处理的总数；无法提前取得时为 null（界面显示不确定进度，不伪造百分比） */
  total: number | null
  /** 逐文件失败数（缓存删除失败等）；没有失败可省略 */
  failed?: number
  /** 当前阶段或结果的中文说明 */
  message: string
}

export interface LogEntryView {
  at: number
  time: string
  level: LogLevelView
  module: string
  message: string
}

export interface LogPageView {
  dir: string
  fileCount: number
  bytes: number
  latestAt: number | null
  status: 'ok' | 'empty' | 'error'
  entries: LogEntryView[]
}

export interface DiagnosticsExportResult {
  path: string
  bytes: number
  included: string[]
}

export interface AboutInfoView {
  name: string
  version: string
  /** U14-17：构建号（没有构建号时为空串，界面显示「本地开发构建」） */
  build: string
  electron: string
  node: string
  chrome: string
  platform: string
  os: string
  /** 版权与第三方许可（真实文本，不含占位；来源见 app/src/main/settings/licenses.ts） */
  copyright: string
  licenses: ThirdPartyLicenseView[]
  licensesNote: string
}

/** 第三方依赖的版本 / 许可 / 文本来源（关于页与诊断包共用） */
export interface ThirdPartyLicenseView {
  name: string
  version: string
  license: string
  scope: 'production' | 'dev' | 'host'
  source: string
}

/** 启动检查：未完成任务只读汇总（UI-14 §5.3-B；不得据此自动提交） */
export interface UnfinishedTasksSummaryView {
  /** pending + running + unknown */
  total: number
  pending: number
  /** submitting / queued / generating */
  running: number
  unknown: number
  /** 结果文件下载失败的任务数（单独统计，不混进未完成） */
  downloadFailed: number
  projectCount: number
  /** 聚合接口条数上限截断 → 不是完整统计 */
  truncated: boolean
}

// ---------- UI-15 §21 全局搜索 ----------

export type GlobalSearchHitType = 'project' | 'media' | 'task'

export interface GlobalSearchHit {
  type: GlobalSearchHitType
  /** 稳定 ID：项目用路径，资料用 biz_id，镜头用 biz_id，素材用 biz_id，任务用任务号 */
  id: string
  title: string
  subtitle: string
  projectPath: string
  projectName: string
  /** type=media 时的文件业务 ID（用于素材库筛选定位） */
  fileBizId?: string
  /** type=task 时的任务号（用于任务中心定位） */
  jobBizId?: string
}

export interface GlobalSearchResult {
  keyword: string
  hits: GlobalSearchHit[]
  /** 某类结果被单项上限截断（界面提示「结果过多，仅显示前 N 条」） */
  truncated: boolean
}

/**
 * UI-14 §12.3 更新检查结果。
 * 未配置时只返回 { configured:false, currentVersion }，界面不得显示「有新版本」。
 */
export type UpdateCheckResultView =
  | {
      configured: false
      currentVersion: string
      /** U14-17：本次检查发生的时间（即使未配置更新服务也记录） */
      checkedAt: number
    }
  | {
      configured: true
      status: 'update_available' | 'up_to_date' | 'error'
      currentVersion: string
      latestVersion?: string
      url?: string
      notes?: string
      checkedAt: number
      error?: string
    }

/** 桌面通知请求（Renderer → Main；Main 再判断开关与窗口焦点） */
export interface DesktopNotificationInput {
  title: string
  body: string
  projectPath?: string
  jobBizId?: string
  /** 通知类别：任务完成 / 系统异常（分别由 notifyTaskComplete / notifySystemError 控制） */
  kind?: 'task' | 'system'
}

export type BackupKindView = 'project' | 'global'
/** U14-18：partial = 包内文件可校验，但引用清单有缺失 / 复制期间有写入 */
export type BackupVerifyStatusView = 'valid' | 'partial' | 'invalid' | 'unknown'

export interface BackupRecordView {
  id: string
  kind: BackupKindView
  projectId: string | null
  projectName: string | null
  projectPath: string | null
  path: string
  createdAt: number
  sizeBytes: number
  verifyStatus: BackupVerifyStatusView
  formatVersion: number
}

export interface BackupCheckResultView {
  ok: boolean
  path: string
  formatVersion: number
  appVersion: string | null
  projectId: string | null
  projectName: string | null
  createdAt: string | null
  databaseOk: boolean
  fileCount: number
  errors: string[]
  /** U14-18：一致性结论；旧格式备份为 unknown（无法证明引用清单齐全） */
  consistency: 'consistent' | 'partial' | 'unknown'
  /** 不阻止恢复、但必须让人看到的说明（缺失文件 / 复制期间变化） */
  warnings: string[]
  /** 数据库引用清单（doc_media_file.rel_path）条数 */
  referencedFiles: number
  /** 按其登记 sha256 校验通过的引用文件数 */
  verifiedFiles: number
  /** 缺失文件的项目内相对路径 */
  missingFiles: string[]
  /** 复制期间变化文件的项目内相对路径 */
  changedFiles: string[]
}

export interface BackupRunResultView {
  record: BackupRecordView
  check: BackupCheckResultView
}

/** U14-01：备份前确认页的预估信息（不执行备份） */
export interface BackupEstimateView {
  projectName: string
  /** 预计复制字节数（不含缓存；备份包还会加上数据库快照与清单开销） */
  bytes: number
  fileCount: number
  /** 主进程将要使用的默认包名（不含最终去重后缀） */
  suggestedName: string
}

export interface RestoreResultView {
  ok: boolean
  targetPath: string
  projectId: string | null
  restoredFiles: number
  message: string
}

/**
 * U14-04：恢复失败保留的诊断目录。
 * 目录名固定是 `<目标目录>.failed-<毫秒时间戳>`；成功恢复不会留下任何目录。
 */
export interface RestoreDiagnosticView {
  path: string
  targetDir: string
  createdAt: number
  sizeBytes: number
}

// ---------- 资料导入内核（新基线 v1：Markdown / JSON） ----------

export type DocImportObjectType =
  | 'Project'
  | 'Episode'
  | 'Script'
  | 'Scene'
  | 'SceneOccurrence'
  | 'Character'
  | 'Prop'
  | 'Shot'
  | 'Prompt'
  | 'Relationship'
  | 'Issue'

export type DocImportAction = 'create' | 'update' | 'skip' | 'conflict' | 'clear' | 'error'

export interface DocImportFieldChange {
  path: string
  before?: string
  after?: string
  reason?: string
}

export interface DocImportPreviewItem {
  objectType: DocImportObjectType
  objectId: string
  action: DocImportAction
  fields: DocImportFieldChange[]
  issues: string[]
  plannedId?: string
}

export interface DocImportSummary {
  total: number
  create: number
  update: number
  skip: number
  conflict: number
  clear: number
  error: number
}

/**
 * 导入模式（E-20）：来自 Markdown YAML Front Matter 的 `operation`。
 * 无声明默认 incremental；非法值由 preview 直接报错，不回退默认。
 * full 只表示整包提交，清空仍由各条目已有的 clear 规则决定，不静默删除。
 */
export type DocImportMode = 'full' | 'incremental'

/** 交换格式操作类型（E-34）：普通导入 / 明确清空 */
export type DocImportOperation = 'import' | 'clear'

export interface DocImportPreviewResult {
  packageId: number
  /** E-34：本次是普通导入还是 clear 操作 */
  operation: DocImportOperation
  /** 本批次落库的 import_mode（UI 与测试可直接核对） */
  importMode: DocImportMode
  items: DocImportPreviewItem[]
  summary: DocImportSummary
  /**
   * 按资料类型统计的解析条目数（UI-05 §9.2：剧本 1 份 / 角色 8 条 …）。
   * 直接来自本次解析结果，不用界面猜。
   */
  byType: Partial<Record<DocImportObjectType, number>>
  /** 本批次参与解析的文件（多文件时按选择顺序） */
  files: DocImportFileRow[]
  /** 检查结果页左侧问题列表（按 error / warning / info） */
  issues: DocImportIssueRow[]
}

/** 用户逐条选择。asNew = 作为新资料导入（分配新 biz_id，不覆盖旧对象） */
export type DocImportChoiceAction = 'apply' | 'keep' | 'skip' | 'clear' | 'asNew'

export interface DocImportChoice {
  objectType: DocImportObjectType
  objectId: string
  action: DocImportChoiceAction
}

export interface DocImportDetail {
  objectType: DocImportObjectType
  objectId: string
  action: DocImportAction | 'keep' | 'skip'
  message?: string
}

export interface DocImportReport {
  packageId: number
  created: number
  updated: number
  skipped: number
  conflicts: number
  errors: number
  issues: number
  details: DocImportDetail[]
}

export interface DocImportPackageRow {
  id: number
  bizId: string
  fileName: string | null
  fileFormat: string
  importMode: string
  /** E-34：import（普通导入）| clear（清空操作） */
  operation: DocImportOperation
  status: string
  summary: Record<string, number> | null
  createdAt: number
  confirmedAt: number | null
}

// ---------- UI-05 资料管理 v2：原始文件 / 问题分级 / 版本 / 逻辑删除 ----------

/** 导入问题的三个等级（UI-05 §10.2）：error 阻止提交，warning 需确认，info 直接继续 */
export type DocImportIssueLevel = 'error' | 'warning' | 'info'

export interface DocImportIssueRow {
  id: number
  fileName: string
  /** 资料分类（script / character / scene / prop / shot / …） */
  category: string
  objectBizId: string
  level: DocImportIssueLevel
  fieldPath: string
  message: string
}

/** 一个批次里的单个原始文件（一个 package 可含多个文件） */
export interface DocImportFileRow {
  fileName: string
  /** md / json / txt / csv / xlsx / xls */
  format: string
  size: number
  /** parsed 参与解析；failed 读取或解析失败（原文件仍保留） */
  status: 'parsed' | 'failed'
  /** 项目根下的 POSIX 相对路径：imports/source-files/<batch>-<原名> */
  storedRelPath: string | null
  /** 由项目根拼好的绝对路径，给 system.openPath 用 */
  absPath: string | null
  /** 解析出的对象条数 */
  objectCount: number
  /** 失败原因 */
  message?: string
}

export interface DocImportPackageDetail {
  package: DocImportPackageRow
  files: DocImportFileRow[]
  summary: Record<string, number>
  issues: DocImportIssueRow[]
  /** 本批次写入 / 涉及的资料（object_category + biz_id + action） */
  objects: {
    category: string
    objectBizId: string
    action: string
    name: string
  }[]
}

/** 版本来源：import 导入 / edit 手动编辑 / create 手动创建 */
export type DocVersionSource = 'import' | 'edit' | 'create'

export interface DocVersionRow {
  versionNo: number
  source: DocVersionSource
  /** 来源中文（首次导入 / 后续导入 / 手动编辑 / 手动创建） */
  sourceLabel: string
  summary: string
  /**
   * 这一版的整行快照（`doc_version.snapshot_json` 解析结果）；
   * 老数据没有快照时为 null —— 不伪造内容。
   */
  snapshot: Record<string, unknown> | null
  createdAt: number
}

/** UI-05 左侧分类：五类资料 + 提示词 + 全部 */
export type DocUiCategory = 'all' | 'script' | 'character' | 'scene' | 'prop' | 'shot' | 'prompt'

/** UI-05 状态筛选值 */
export type DocUiStatus = 'normal' | 'warning' | 'error' | 'pending'

export type DocUiStatusFilter = 'all' | DocUiStatus

/** UI-05 排序：更新时间 / 名称 */
export type DocUiSort = 'updated_desc' | 'updated_asc' | 'name_asc'

export interface DocUiRow {
  id: string
  category: Exclude<DocUiCategory, 'all'>
  name: string
  /** 名称列的编号 / 辅助标识 */
  code: string
  /** 类型列（角色 / 场景 / 道具 / 剧本 / 分镜 + 子类型） */
  typeLabel: string
  /** 来源：初始导入 / 后续导入 / 手动创建 / 未知来源 */
  source: string
  status: DocUiStatus
  updatedAt: number
  versionNo: number
}

export interface DocUiCounts {
  all: number
  script: number
  character: number
  scene: number
  prop: number
  shot: number
  /** 提示词（doc_prompt） */
  prompt: number
  /** 「导入历史」角标（导入批次数） */
  import: number
}

export interface DocUiListResult {
  rows: DocUiRow[]
  counts: DocUiCounts
}

export interface DocUiListReq {
  root: string
  category: DocUiCategory
  keyword?: string
  status?: DocUiStatusFilter
  sort?: DocUiSort
}

// ---------- 资料中心查询 v1（只读） ----------

/** 资料中心内部左侧分类；`import` 读 doc_import_package，其余读 doc_* 资料表 */
export type DocCategory =
  | 'project'
  | 'episode'
  | 'script'
  | 'scene_occurrence'
  | 'character'
  | 'scene'
  | 'prop'
  | 'shot'
  | 'prompt'
  | 'relationship'
  | 'issue'
  | 'import'

/** 中间列表的一行：id = biz_id（import 分类也是包的 biz_id） */
export interface DocListRow {
  id: string
  /** 列表「类型」列：子类型 / 状态 / 文件格式，已翻成中文 */
  type: string
  /** 名称（分集标题 / 角色名 / 镜头描述 / 导入文件名…） */
  name: string
  /** 次级说明（所属分集 / 景别时长 / 关系两端 / 文件状态…） */
  sub: string
  updatedAt: number
}

/** 右侧详情的一个字段：label 一律中文 */
export interface DocDetailField {
  key: string
  label: string
  value: string
  /**
   * 原始值（列里的原样内容，引用字段是 biz_id）。
   * 编辑表单要按它回填 —— `value` 是给人看的（名字（ID）/「、」分隔 / 时间格式），回填会走样。
   */
  raw?: string
}

export interface DocDetailResult {
  /** 对象类型的中文名（项目 / 分集 / 角色 / 关系 / 导入记录…） */
  type: string
  fields: DocDetailField[]
  /**
   * 这一行最后一次写入的时间（毫秒）。编辑保存时原样带回，
   * Main 拿它跟库里的 updated_at 比 —— 不等就是别人改过了（`editConflict`）。
   * 关系表没有 updated_at，用 created_at。
   */
  updatedAt: number
  /** UI-05 详情顶部：当前版本号（无版本 0） */
  currentVersion?: number
  /** UI-05 详情顶部：资料来源 */
  source?: string
  /** UI-05 详情顶部：资料状态 */
  status?: DocUiStatus
}

/**
 * 「资料详情 → 相关提示词」可查询的分类：只有角色 / 场景 / 道具。
 * 提示词本身（owner_type='prompt' 之外）不属于这三类，查询会直接报错。
 */
export type DocRelatedPromptCategory = 'character' | 'scene' | 'prop'

/** 资料详情里的「相关提示词」一行（doc_prompt，只读） */
export interface DocRelatedPrompt {
  bizId: string
  /** image / video */
  promptType: string
  /** anchor / shot_image / shot_video / 其他原样 */
  purpose: string | null
  content: string
  updatedAt: number
}

/** `doc.create` 的结果：创建时分配的正式 ID（PROJECT_001 / CHAR_001 / EP001_SH001…） */
export interface DocCreateResult {
  bizId: string
}

/** `doc.update` 的结果 */
export interface DocUpdateResult {
  updated: true
}

/** `doc.delete` 的结果 */
export interface DocDeleteResult {
  deleted: true
}

// ---------- 资产中心 v1（角色 / 场景 / 道具的图片） ----------

/** 四类有参考图的资产；character / scene / prop 与 doc_* 表对应，shot 对应 doc_shot */
export type AssetType = 'character' | 'scene' | 'prop' | 'shot'

/**
 * 资产的准备状态（派生，不入库）：
 *   未准备 还没有任何版本
 *   待审核 有 pending 版本，但还没有 adopted
 *   已准备 至少一版 adopted
 */
export type AssetStatus = '未准备' | '待审核' | '已准备'

/**
 * 资产 / 镜头媒体版本的审核状态（R-029 / 迁移 28 分层）：
 *   图片 candidate / adopted / deleted
 *   视频 pending_review / adopted / rejected / deleted
 * 具体允许哪一组由 media_kind 决定，领域层校验。
 */
export type AssetReviewStatus = MediaVersionReviewStatus

/** 版本来源（doc_media_file.source_type）：导入的图 / 生成的图 */
export type AssetSource = 'imported' | 'generated'

export interface AssetDefaultVersion {
  bizId: string
  relPath: string
  /**
   * 持久化版本号（`doc_media_version.version_no`），界面显示「V003」。
   * 旧调用方可以不带；带的时候必须与版本行一致，不另算下标。
   */
  versionNo?: number
  /** 用途/视图（R-032）；空串 = 未指定 */
  viewKind?: string
}

export interface AssetSummary {
  assetType: AssetType
  assetBizId: string
  name: string
  /**
   * 资产文字描述（角色取 `background`，场景/道具取 `description`）。
   * UI-06 左栏搜索范围 = 名称 / 编号 / 描述，所以摘要里要带上它。
   */
  description: string | null
  status: AssetStatus
  /** 待审核版本数 */
  pendingCount: number
  /** 已采用版本数 */
  adoptedCount: number
    /** 参考图总数（含 rejected） */
    versionCount: number
    /** 最近一轮生成中仍有未解决失败（后续成功 / 重试成功会清除） */
    generationFailed: boolean
    /** 当前默认图；没有为 null */
    defaultVersion: AssetDefaultVersion | null
  /**
   * 这一资产最新一版（按版本创建顺序最后一版）的来源；没有版本为 null。
   * 资产中心「来源筛选」用它过滤 —— 不看全部版本，只看最新的那一版。
   */
  latestSource: AssetSource | null
}

export interface AssetVersionRow {
  bizId: string
  /**
   * 同一 (资产, 媒体类别) 内持久化的版本号（R-046，`doc_media_version.version_no`）。
   * UI / 交付一律显示它，不再用数组下标重算；删掉中间版本后其余版本号不重排。
   */
  versionNo: number
  mediaFileBizId: string
  relPath: string
  fileName: string
  mime: string
  /** 图片还是视频（镜头候选两类共存；mime 推导） */
  mediaType: 'image' | 'video'
  /** 媒体类别（库里的 media_kind）；默认指针按它分开算 */
  mediaKind: 'image' | 'video'
  /**
   * 用途/视图（`doc_media_version.view_kind`，R-032）。
   * 空串 = 还没有指定用途（旧数据 / 未选视图），界面归到该资产的默认视图。
   */
  viewKind: string
  size: number
  sha256: string
  /** 这一版是导入的还是生成的（doc_media_file.source_type） */
  source: AssetSource
  /** 外部工具名（B-22 / UI-07 §15.4）：用户导入时主动填写才有；生成图为 null */
  sourceTool: string | null
  reviewStatus: AssetReviewStatus
  isDefault: boolean
  createdAt: number
  /**
   * 这一版被谁引用（doc_media_usage）：镜头 / 任务。
   * UI-06 删除图片时用它提示「已被引用」——不阻止逻辑删除（R-014），但必须让用户看见。
   */
  usage: { shot: number; job: number }
  /**
   * 物理文件健康状态（B-06 / UI-06 §8.4、UI-08 §17.4）：
   * 读版本行时同时核对磁盘，文件不在 → file_missing，空/不可用 → file_invalid。
   * 卡片据此显示持久异常徽标，而不是只靠缩略图加载失败去猜。
   */
  fileStatus: MediaFileStatus
  /** 异常说明；fileStatus='ok' 时为 null（不新增数据库列，按状态推导） */
  fileStatusReason: string | null
}

/** 资产所属对象的提示词（doc_prompt；按 id 升序） */
export interface AssetPrompt {
  bizId: string
  /** image / video */
  promptType: string
  /** anchor = 锚点提示词；其他用途原样显示 */
  purpose: string | null
  content: string
}

/**
 * 一条「已下载、但还没保存成媒体版本」的图片生成结果（R-026）。
 *
 * 判定口径（`project/asset-pending.ts`，与 `project/media-result.ts` 的保存逻辑同源）：
 * 任务是 `doc_job.kind='image'`、请求快照的 assetType/assetBizId 指向当前资产、
 * 结果 `file_status='downloaded'`、并且这份文件在该资产下还没有任何 `doc_media_version`
 * （保存过、哪怕后来删掉了，也不再算「待保存」）。
 *
 * 资产工作台把它放进「生成结果（待保存）」区块，用户点「保存为候选」才调
 * `media.saveResult` 建版本；本结构只读，保存后该条从这里消失、出现在正常版本列表。
 */
export interface AssetPendingResult {
  /** `doc_job_result.biz_id`（保存时 `media.saveResult.resultBizId` 用它） */
  resultBizId: string
  /** `doc_job.biz_id`：任务号（界面展示，保存后仍可回任务中心追溯） */
  jobBizId: string
  /** 已落盘文件的工程内相对路径（缩略图走 `media.thumb`）；旧数据可能为 null */
  localPath: string | null
  /** 结果引用的媒体文件身份（迁移 49）；NULL = 迁移前的旧结果，保存时按路径回退 */
  mediaFileBizId: string | null
  /**
   * 任务快照里记的目标用途/视图（`doc_job.request_json.viewKind`，R-032）。
   *
   * 已按注册表校验：不是该资产类型的合法视图 / 任务没记 → 空串（= 未标注）。
   * 界面保存时原样传给 `media.saveResult`，后端**仍以任务快照兜底**，不靠这一层保证正确。
   */
  viewKind: string
  /** 下载层文件状态；目前只会返回 downloaded（R-004） */
  fileStatus: FileStatus
  /** 结果行创建时间（用户可见的「生成时间」） */
  createdAt: number
}

/** 道具引用角色时用角色的哪类参考：face=面部特写 / body=全身 · 三视图 */
export type AssetReferenceUsage = 'face' | 'body'

/** 引用关系的一端（source 是道具，target 是角色） */
export interface AssetReferenceEnd {
  assetType: AssetType
  bizId: string
  /** 资产名；对象已删除 / 查不到时回退成 bizId */
  name: string
}

/** 这条引用实际会带给生成端的角色参考图（已采用 + 文件有效） */
export interface AssetReferenceImage {
  versionBizId: string
  mediaFileBizId: string
  relPath: string
  fileName: string
  /** 图片用途/视图：closeup / turnaround / portrait … */
  viewKind: string
}

/**
 * 一条 `doc_relationship.relation_kind='asset_reference'` 关系的只读视图。
 *
 * 归属：`AssetDetail.references` = 本资产作为 source（道具）的引用；
 * `AssetDetail.referencedBy` = 本资产作为 target（角色）被谁引用。
 */
export interface AssetReferenceView {
  relationBizId: string
  source: AssetReferenceEnd
  target: AssetReferenceEnd
  /**
   * 正常只可能是 `face` / `body`。
   * 历史脏数据原样返回（界面标为非法、可修改），不在这里伪造默认值。
   */
  relationType: string
  description: string | null
  /** source = 本资产是引用方（道具）；target = 本资产是被引用方（角色） */
  direction: 'source' | 'target'
  /**
   * 生成时会用的角色参考图；`null` = 关系存在但角色还没有可用已采用图 ——
   * 与生成端 `assetReferenceMissing` 同口径（不会静默退化成纯文字生成）。
   */
  image: AssetReferenceImage | null
}

/** `asset.upsertReference` 的结果 */
export interface AssetReferenceUpsertResult {
  relationBizId: string
  /** true = 新建；false = 按 relationBizId 更新了已有引用 */
  created: boolean
}

/** `asset.removeReference` 的结果（逻辑删除，关系行仍保留可追溯） */
export interface AssetReferenceRemoveResult {
  removed: boolean
  relationBizId: string
}

/** 资产变体关系（asset_variant）只读展示：source = 变体，target = 直接本体 */
export type AssetVariantAssetType = 'character' | 'scene' | 'prop'

export interface AssetVariantEndView {
  bizId: string
  name: string
  /** 三类型之一；关系异常 / 找不到对象时为 null（名称回退 ID） */
  assetType: AssetVariantAssetType | null
}

export interface AssetVariantView {
  relationBizId: string
  source: AssetVariantEndView
  target: AssetVariantEndView
  relationType: string
  description: string | null
}

/** 以本资产为起点的上级链：本资产 → 直接本体 → …（不含下级变体） */
export interface AssetVariantChainView {
  chain: AssetVariantEndView[]
  /** 关系中存在环（异常数据，正常导入不会产生） */
  cycle: boolean
  /** 还有更上一级，但超过链上对象上限，未继续展开 */
  truncated: boolean
}

export interface AssetDetail {
  assetType: AssetType
  assetBizId: string
  name: string
  /** 资料字段（只读），键是 doc_* 表的列名 */
  fields: Record<string, string | number | null>
  /** 项目整体视觉定位（doc_project_info.visual_style）；生成提示词草稿用 */
  projectVisualStyle: string | null
  /** 该资产（owner_type + owner_biz_id）的提示词，按 id 升序 */
  prompts: AssetPrompt[]
  versions: AssetVersionRow[]
  /**
   * 这个资产刚生成好、还没保存成候选版本的图片（R-026）。
   * 空数组 = 没有待保存结果；只读查询，不建版本、不自动保存。
   */
  pendingResults: AssetPendingResult[]
  /**
   * 本资产作为 source 的道具引用（asset_reference）：道具 → 角色。
   * 道具详情「引用资产」用它；生图页的自动参考图也以它为准（不再在前端另查数据库）。
   */
  references: AssetReferenceView[]
  /**
   * 本资产作为 target 的道具引用（asset_reference）：哪些道具引用了它。
   * 角色详情「被引用」只读展示；其它资产类型为空数组。
   */
    referencedBy: AssetReferenceView[]
    /** 变体来源（只读）：本资产是变体时的直接本体关系；本体 / 非变体为 null */
    variantFrom: AssetVariantView | null
    /** 直接变体（只读）：以本资产为直接本体的变体关系 */
    variants: AssetVariantView[]
    /** 上级链（只读）：本资产 → 直接本体 → …；非链式对象为单元素 [本资产] */
    variantChain: AssetVariantChainView
    /** 资产记录创建时间（doc_* 表 created_at） */
  createdAt: number
  /** 资产资料最近更新时间（doc_* 表 updated_at） */
  updatedAt: number
}

/** `asset.adoptBatch` 的结果（批量采用：只改采用状态，不设默认） */
export interface AssetBatchAdoptResult {
  /** 真的从「候选」变成「已采用」的张数 */
  adopted: number
  /** 已在采用状态、本来就幂等的张数 */
  alreadyAdopted: number
  /** 没被采用的（附原因，例如已删除 / 状态不允许） */
  skipped: { versionBizId: string; reason: string }[]
}

/**
 * 删除资产时的一类引用计数（UI-06 §14：删除前检查关联图片 / 分镜 / 任务）。
 * V1.0 只统计任务书列出的三类；其他依赖关系文档未列明，不在这里发挥。
 */
export interface AssetDeleteRef {
  kind: 'shot' | 'mediaVersion' | 'job'
  /** 给人看的中文名：镜头引用 / 媒体版本 / 历史任务 */
  label: string
  count: number
}

/**
 * `asset.delete` 的结果。有引用不是异常：
 * 返回 ok:false + reason:'referenced' + 计数，界面提示先解除引用（UI-06 §14）。
 */
export interface AssetDeleteResult {
  ok: boolean
  deleted: boolean
  reason?: 'referenced'
  /** 引用总数（ok:false 时 > 0） */
  refCount: number
  refs: AssetDeleteRef[]
  message?: string
}

/** 资产中心「关联镜头」一行（按分集、镜号排序） */
export interface AssetRelatedShot {
  shotBizId: string
  /** EP01 / EP02（集号优先取 doc_episode.episode_number，缺资料时从 biz_id 兜底） */
  episodeLabel: string
  shotNumber: number
  shotSize: string | null
}

export interface AssetImportRejected {
  file: string
  reason: string
}

export interface AssetImportResult {
  imported: number
  skipped: number
  rejected: AssetImportRejected[]
}

/** `asset.importPreview` 的逐文件预览（B-04 / UI-08 §7.2）：只检查，不复制、不写库 */
export interface AssetImportPreviewItem {
  /** 用户选中的原始绝对路径；确认导入时原样传回 asset.importImages */
  file: string
  /** 文件名（给人看） */
  name: string
  /** 字节数；读不到为 0 */
  size: number
  width: number | null
  height: number | null
  /** 可导入；重复 / 不支持 / 不可读时为 false（原因见 reason） */
  ok: boolean
  /** 失败或跳过的原因；可导入时为 null */
  reason: string | null
  /** 内容与本次选择或该资产已有图片相同（导入会跳过，不重复建版本） */
  duplicate: boolean
  /** 缩略图 data URL；读不出或文件过大时为 null */
  thumbDataUrl: string | null
}

export interface AssetImportPreviewResult {
  items: AssetImportPreviewItem[]
}

// ---------- 角色音色参考（功能设计 6.5） ----------

/** 音色参考指向的物理文件（`doc_media_file` 的只读子集） */
export interface VoiceReferenceFile {
  bizId: string
  relPath: string
  fileName: string
  mime: string
  size: number
  sha256: string
}

/**
 * `voice.get` 的返回值：一个角色最多一条音色参考，没有就是 null。
 * `duration` 读不到时为 null —— **不伪造**（功能设计 6.5 未规定扫描方式）。
 */
export interface VoiceReferenceDetail {
  file: VoiceReferenceFile
  /** 导入时的原始文件名（`doc_media_file.file_name`） */
  originalName: string
  duration: number | null
}

/**
 * 角色音色设定 —— **拆镜阶段的输入之一**（硬约束 3 / 功能设计 6.5）。
 *
 * 数据模型：描述文本存 `doc_character.voice_profile_json`，
 * 可选参考样本仍是 `doc_voice_reference`（迁移 35，一角色一条），**不另建表**。
 * 界面文案统一叫「角色音色」，不要叫「声音锚点」「配音环节」。
 */
export interface VoiceProfile {
  characterBizId: string
  characterName: string
  /** 音色设定文本（拆镜产出或人工补充）；没有为 null */
  description: string | null
  /** 描述来源：split = 拆镜产出 / manual = 人工填写 / null = 没有描述 */
  source: 'split' | 'manual' | null
  /** 可选参考样本（doc_voice_reference → doc_media_file）；没有为 null */
  reference: VoiceReferenceFile | null
  /** 最近一次设定时间；没有设定为 null */
  updatedAt: number | null
}

/**
 * 单镜音色覆盖（`doc_shot.voice_cfg_json`）。
 *
 * 「默认值来自角色，单镜可覆盖」：这里只存**覆盖掉的**字段，
 * 没覆盖的继续用角色默认；整条为 null = 这一镜完全用角色默认。
 */
export interface ShotVoiceOverride {
  /** 覆盖的音色描述；null / 空 = 不覆盖，用角色默认 */
  description: string | null
  /** 指定用哪个角色的音色（多角色镜头）；null = 按镜头关联角色顺序取第一个有音色的 */
  characterBizId: string | null
}

/**
 * 解析后的镜头音色：拆镜上下文 / 视频任务快照共用同一份。
 *
 * `source = missing` 表示这一镜（及其角色）还没有任何音色设定 ——
 * 界面要提示「未设置」，任务快照也要**明确记录**，不能当作没这回事。
 */
export interface ShotVoiceResolved {
  /** shot = 单镜覆盖生效 / character = 角色默认 / missing = 未设置 */
  source: 'shot' | 'character' | 'missing'
  characterBizId: string | null
  characterName: string | null
  /** 最终生效的音色描述；没有为 null */
  description: string | null
  /** 参考样本（角色级）；没有为 null */
  reference: VoiceReferenceFile | null
  /** 这一镜是否覆盖了角色默认 */
  overridden: boolean
  /** 单镜显式存储的覆盖值（原样回读，界面编辑用）；没有为 null */
  override: ShotVoiceOverride | null
}


/** 采用 / 淘汰 / 设默认之后的状态 */
export interface AssetVersionChange {
  versionBizId: string
  reviewStatus: AssetReviewStatus
  isDefault: boolean
}

// ---------- 生成结果的显式保存（R-026 / UI-07「保存到当前资产」） ----------

/**
 * `media.saveResult` 的结果：一条已落盘的任务结果被显式保存成媒体版本。
 *
 * R-026：任务成功只把文件落盘（`doc_media_file`）并记 `doc_job_result.local_path`，
 * **不自动建 `doc_media_version`**；用户点「保存到当前资产 / 当前镜头」才建版本，
 * 状态一律是候选（图片 `candidate` / 视频 `pending_review`），不自动采用、不自动默认。
 */
export interface MediaSaveResult {
  versionBizId: string
  /** 持久化版本号（R-046；同 (资产, 媒体类别) 内递增，永不复用） */
  versionNo: number
  mediaFileBizId: string
  relPath: string
  mediaKind: 'image' | 'video'
  reviewStatus: AssetReviewStatus
  assetType: AssetType
  assetBizId: string
  /** 用途/视图（R-032）；未指定为空串 */
  viewKind: string
  /** true = 这条结果本来就保存过（幂等返回，没有新建版本） */
  reused: boolean
}

// ---------- UI-06 界面八：图片局部优化（功能设计 8.5 / 界面设计 §10） ----------

/** 修改区域（原图像素坐标；x/y 左上角，w/h 宽高） */
export interface ImageEditRegion {
  x: number
  y: number
  w: number
  h: number
}

/**
 * 局部优化历史的一条（`imageEdit.list`）。
 *
 * 基础版本 / 区域 / 要求 / 模型参数都来自任务请求快照（创建后不再改）；
 * `result.savedVersionBizId` 是该结果被「保存为候选」后的版本号（没有保存为 null）。
 */
export interface ImageEditHistoryRow {
  jobBizId: string
  assetType: AssetType
  assetBizId: string
  baseVersionBizId: string
  /** 基础文件内容哈希（身份，不是路径） */
  baseFileSha256: string
  region: ImageEditRegion
  maskHash: string
  requirement: string
  providerId: string
  modelId: string
  size: string | null
  status: JobStatus
  errorMessage: string | null
  createdAt: number
  finishedAt: number | null
  result: {
    resultBizId: string
    fileStatus: FileStatus
    localPath: string | null
    /** 已保存成候选的版本号；未保存 / 已删除为 null */
    savedVersionBizId: string | null
  } | null
}

// ---------- 分镜工作台 v1（镜头列表 → 出图 → 候选审核） ----------

/** 镜头的完整资料字段（new 基线 doc_shot 的列） */
export interface WorkbenchShot {
  shotBizId: string
  episodeBizId: string
  shotNumber: number
  sceneOccurrenceBizId: string | null
  sceneBizId: string | null
  shotSize: string | null
  cameraAngle: string | null
  cameraMovement: string | null
  characterAction: string | null
  /** doc_shot.shot_description */
  description: string | null
  dialogue: string | null
  narration: string | null
  /** 声音说明：环境声 / 动作声（迁移 30） */
  soundNote: string | null
  duration: number | null
  /**
   * 硬约束 1（E-05）：历史数据 / 未定时的镜头 = true，界面标「待补时长」。
   * 生成 / 交付前领域层会明确阻断；不会把 null 偷改成假值。
   */
  durationMissing: boolean
  /** 音色（默认来自角色，单镜可覆盖；硬约束 3） */
  voice: ShotVoiceResolved
  sourceScriptReference: string | null
  notes: string | null
  /** 镜头级当前使用图片版本（R-033；迁移 30） */
  currentUseMediaVersionBizId: string | null
  /** 行版本戳（doc_shot.updated_at），自动保存的并发校验用 */
  updatedAt: number
}

/** 列表行：镜头 + 关联摘要 + 出图进度 */
export interface WorkbenchShotRow {
  shotBizId: string
  shotNumber: number
  episodeBizId: string
  shotSize: string | null
  duration: number | null
  /** 时长未定（历史数据 / 刚建的草稿）：界面显示「待补时长」 */
  durationMissing: boolean
  description: string | null
  dialogue: string | null
  /** 关联角色名（按 doc_relationship 的 shot_character） */
  characterNames: string[]
  /** 关联场景名（shot.scene_biz_id → doc_scene.name）；没有为 null */
  sceneName: string | null
    /** 待审核的镜头媒体版本数（图片 + 视频） */
    pendingCount: number
    /** 最近一轮首帧 / 视频生成中仍有未解决失败 */
    generationFailed: boolean
    /** 当前默认图；没有为 null */
    defaultImage: AssetDefaultVersion | null
}

/** 镜头关联的角色 / 场景 / 道具（名称与 biz_id） */
  export interface WorkbenchRef {
    bizId: string
    name: string
    /** 该直接关联资产是否有可用的已采用图片（由 shotDetail 只读解析） */
    hasImage?: boolean
  }

/**
 * 镜头参考素材（临时参考）—— **不进入资产库**（V1 验收清单 D）。
 *
 * 没有 `doc_media_version`：不参与采用 / 默认 / 版本号；只在生成时作为参考图，
 * 并把具体身份（文件哈希）写进任务快照。移除是逻辑移除，文件不物理删除。
 */
export interface WorkbenchShotRef {
  bizId: string
  shotBizId: string
  sourceKind: 'import' | 'shotVersion'
  mediaFileBizId: string
  relPath: string
  mime: string
  sha256: string
  /** 来源版本（sourceKind='shotVersion' 时） */
  sourceVersionBizId: string | null
  sourceShotBizId: string | null
  /** 来源镜头显示编号（如 01-002）；导入的临时图为 null */
  sourceShotLabel: string | null
  createdAt: number
}

/** 「从其他镜头选择参考图」弹窗的一行：某分集 / 某镜头的某张已采用图片 */
export interface WorkbenchAdoptedImageRow {
  episodeBizId: string
  episodeLabel: string
  shotBizId: string
  /** 镜头显示编号（01-002） */
  shotLabel: string
  versionBizId: string
  relPath: string
  createdAt: number
}

/** 挂在镜头上的提示词 */
export interface WorkbenchPrompt {
  bizId: string
  promptType: string
  purpose: string | null
  content: string
}

/** 镜头详情：资料 + 关联 + 提示词 + 全部图片版本 */
export interface WorkbenchShotDetail {
  shot: WorkbenchShot
  characters: WorkbenchRef[]
  scenes: WorkbenchRef[]
  props: WorkbenchRef[]
  prompts: WorkbenchPrompt[]
  /** 全部媒体版本（图片 + 视频），用 mediaType 区分 */
  versions: AssetVersionRow[]
  /** 只挑视频版本（含生成时用的输入图片版本） */
  videos: WorkbenchVideoRow[]
  /** 当前默认图（= adopted + is_default 的图片）；没有为 null */
  defaultImage: AssetDefaultVersion | null
  /** 当前默认视频（= adopted + is_default 的视频）；与默认图相互独立 */
  defaultVideo: AssetDefaultVersion | null
  /** 镜头级当前使用图片（R-033）；没有或指针失效为 null */
  currentUseImage: AssetVersionRow | null
    /** 镜头参考素材（临时参考，不进入资产库；生成时写入任务快照） */
    refs: WorkbenchShotRef[]
    /** 已下载但还没保存成候选的镜头首帧结果（与资产工作台待保存区同一口径） */
    pendingResults: AssetPendingResult[]
    /** 本镜关联道具的自动引用（道具 → 角色；首帧生成时自动并入参考图） */
    autoReferences: AssetReferenceView[]
  }

/** 镜头的一条视频候选（doc_media_version 里 asset_type='shot' && mime=video/*） */
export interface WorkbenchVideoRow extends AssetVersionRow {
  /** 生成这段视频时用的输入图片版本（doc_media_usage → job）；老数据为 null */
  inputMediaVersionBizId: string | null
  /**
   * 下载层文件状态（doc_job_result.file_status，按 local_path 对回版本）；
   * 导入的视频没有任务结果行，为 null。
   * 与 AssetVersionRow.fileStatus（物理文件健康）是两层状态，R-004。
   */
  downloadStatus: FileStatus | null
}

/**
 * 分镜工作台左侧「按分集分组」与中间「当前镜头：EP01 / S001」用的集标签。
 * 只读 `doc_episode`（标题与集号），不参与生产。
 */
export interface WorkbenchEpisodeRow {
  /** doc_episode.biz_id */
  bizId: string
  episodeNumber: number
  title: string | null
  /** 这一集的镜头数（按 doc_shot.episode_biz_id 统计，可能为 0） */
  shotCount: number
}

/** 生成图片：建任务并立即跑一轮 */
export interface WorkbenchGenerateResult {
  jobBizId: string
  status: JobStatus
  /**
   * 任务层按张拆分后的全部任务（一张一个 n=1 任务）；单张时只有一条。
   * 界面据此聚合结果，任务中心据此看到 N 条任务。
   */
  jobBizIds?: string[]
  /** 本次拆分所属批次（多资产批量 / 单资产 N 张都会带），任务中心按它看整批 */
  batchGroupId?: string
}

/** 批量资产出图：一个资产（× 每资产张数）→ 若干条 n=1 任务 */
export interface AssetBatchGenerateItem {
  assetType: AssetType
  assetBizId: string
  /** 目标视图（R-032）；不传 = 按资产类型默认视图 */
  viewKind?: string
  /** 该资产生成几张（1/2/4）；不传用批次默认 */
  count?: number
  /** 显式提示词（不传 = 按来源解析：锚点提示词 → 资产资料） */
  prompt?: string
    /** 该资产的提示词来源覆盖 */
    promptSource?: PromptSource
    /** 该资产本次参考图（覆盖批次参考图；道具仍会并入自动角色引用） */
    referenceImages?: {
      versionBizId?: string
      mediaFileBizId?: string
      purpose?: ReferencePurpose
    }[]
}

/** 批量资产出图里被跳过的资产（没有提示词 / 资产不存在…） */
export interface AssetBatchGenerateSkip {
  assetType: AssetType
  assetBizId: string
  reason: string
}

/** 批量资产出图结果：建了哪些任务、跳过了谁 */
export interface AssetBatchGenerateResult {
  batchGroupId: string
  jobs: {
    jobBizId: string
    assetType: AssetType
    assetBizId: string
    viewKind: string
    status: JobStatus
  }[]
  skipped: AssetBatchGenerateSkip[]
}

// ---------- UI-08 分镜工作台 v2（树 / CRUD / 自动保存 / 图片 / 资产引用 / 导入 / 视频入口） ----------

/** 左侧镜头图片状态摘要 5 种（界面设计讨论9.txt:343-349） */
export type WorkbenchImageStatus = '未准备' | '生成中' | '有候选' | '已采用' | '生成失败'

/**
 * 左侧镜头视频状态摘要（界面设计讨论9.txt:351-358；R-028 8 态映射过来）：
 * 待提交 / 排队中 / 提交中 / 生成中 / 已完成 / 生成失败 / 状态未知 / 已取消。
 */
export type WorkbenchVideoStatus =
  | '未生成'
  | '待提交'
  | '排队中'
  | '提交中'
  | '生成中'
  | '已完成'
  | '生成失败'
  | '状态未知'
  | '已取消'

/** 树里的镜头行（左侧列表 + 中间信息栏） */
export interface WorkbenchTreeShot {
  shotBizId: string
  shotNumber: number
  episodeBizId: string
  sceneOccurrenceBizId: string | null
  description: string | null
  dialogue: string | null
  shotSize: string | null
  duration: number | null
  /** 时长未定：界面显示「待补时长」 */
  durationMissing: boolean
  imageStatus: WorkbenchImageStatus
  videoStatus: WorkbenchVideoStatus
  imageCount: number
  adoptedImageCount: number
  videoCount: number
  /** 最近一轮首帧 / 视频生成中仍有未解决失败 */
  generationFailed: boolean
  /** 镜头级「当前使用图片」（R-033）；没有为 null */
  currentUseImage: AssetDefaultVersion | null
}

/** 场次节点；sceneOccurrenceBizId=null 表示未归场的镜头 */
export interface WorkbenchTreeScene {
  sceneOccurrenceBizId: string | null
  sceneNumber: number | null
  /** 场次名称（doc_scene_occurrence.name）；没有为 null，界面回退到场次编号 */
  name: string | null
  locationDescription: string | null
  shotCount: number
  shots: WorkbenchTreeShot[]
}

export interface WorkbenchTreeEpisode {
  episodeBizId: string
  episodeNumber: number
  title: string | null
  sceneCount: number
  shotCount: number
  scenes: WorkbenchTreeScene[]
}

export interface WorkbenchTree {
  episodes: WorkbenchTreeEpisode[]
}

/** 删除前置检查（删除弹窗里的数量） */
export interface WorkbenchDeleteInfo {
  kind: 'shot' | 'scene' | 'episode'
  bizId: string
  label: string
  sceneCount: number
  shotCount: number
  imageCount: number
  videoCount: number
  taskCount: number
}

/** 镜头自动保存的可写字段（不触发重新生成，UI-08 §9.4） */
export interface WorkbenchShotFields {
  shotNumber?: number
  sceneOccurrenceBizId?: string | null
  shotSize?: string | null
  cameraAngle?: string | null
  cameraMovement?: string | null
  description?: string | null
  dialogue?: string | null
  narration?: string | null
  soundNote?: string | null
  /**
   * 镜头时长（硬约束 1）：必填且 > 0。
   * 传 null 只在「这一镜本来就没有时长（历史待补）」时允许；把已有值清空一律拒绝。
   */
  duration?: number | null
  /** 单镜音色覆盖；传 null = 清掉覆盖，回落到角色默认（硬约束 3） */
  voice?: ShotVoiceOverride | null
}

/** 一次保存后的版本戳（与 doc_shot.updated_at 对齐） */
export interface WorkbenchShotSaved {
  shotBizId: string
  updatedAt: number
}

/** 图片生成参数（“查看生成参数”读任务快照；导入图没有） */
export interface WorkbenchImageParams {
  jobBizId: string
  providerId: string
  modelId: string
  prompt: string
  params: Record<string, unknown>
  createdAt: number
}

/** 资产引用候选（弹窗用；来自 asset.list 的摘要子集） */
export interface WorkbenchRefCandidate {
  assetType: AssetType
  assetBizId: string
  name: string
  status: AssetSummary['status']
  defaultVersion: AssetDefaultVersion | null
  versionCount: number
}

/** 分镜导入：预览一行 */
export interface WorkbenchImportRow {
  index: number
  episodeLabel: string
  sceneLabel: string
  shotNumber: number
  description: string
  shotSize: string | null
  cameraMovement: string | null
  duration: number | null
  dialogue: string | null
  characters: string[]
  props: string[]
  /** new=可写入；conflict=同集同镜号已存在；error=该行不写入 */
  status: 'new' | 'conflict' | 'error'
  messages: string[]
}

export interface WorkbenchImportFile {
  fileName: string
  format: string
  storedRelPath: string | null
  status: 'parsed' | 'failed'
  message?: string
}

export interface WorkbenchImportPreview {
  batchId: string
  files: WorkbenchImportFile[]
  rows: WorkbenchImportRow[]
  summary: {
    newCount: number
    conflictCount: number
    errorCount: number
    total: number
  }
}

export interface WorkbenchImportReport {
  created: number
  updated: number
  skipped: number
  errors: { row: number; message: string }[]
}

/**
 * 当前镜头进行中的视频任务（B-23 / UI-08 §11.1）：
 * 有这条时视频入口禁用，避免对同一镜头重复提交；任务完成 / 取消后自然解除。
 */
export interface WorkbenchVideoRunningJob {
  jobBizId: string
  status: JobStatus
  providerId: string
  modelId: string
  createdAt: number
  submittedAt: number | null
}

/** 视频生成入口判定（UI-08 §11.1） */
export interface WorkbenchVideoEntry {
  enabled: boolean
  reason: string | null
  adoptedImages: AssetVersionRow[]
  /** 进行中（待提交 / 提交中 / 排队中 / 生成中）的视频任务；没有为 null */
  runningJob: WorkbenchVideoRunningJob | null
}

/**
 * 一条资产引用的图片版本选择（UI-08 §10.4 / B-02）：
 * `imageVersionBizId = null` 表示用户明确「不用这一项的图片」；
 * 整体不传 = 没选，按该资产的默认图（`is_default`）取，并记录实际版本 ID。
 */
export interface WorkbenchAssetRefPick {
  kind: AssetType
  assetBizId: string
  imageVersionBizId: string | null
}

/** 任务快照 / 视频上下文里的一条资产引用（实际使用的资产图片版本是显式字段） */
export interface WorkbenchAssetRefRow extends WorkbenchAssetRefPick {
  name: string
  /** 持久化版本号（显示 V003）；没有图片版本为 null */
  imageVersionNo: number | null
  /** 该版本的用途/视图；没有图片版本为 null */
  viewKind: string | null
  /** 这一版是不是该（资产, 视图）的默认图（`doc_media_version.is_default`） */
  isDefault: boolean
  /** true = 用户没选，按默认取；false = 用户显式选择（含显式「不用图」） */
  usedDefault: boolean
}

/** 传给 UI-09 的上下文（UI-08 §11.3 的 13 项快照的界面侧视图） */
export interface WorkbenchVideoContext {
  projectBizId: string | null
  projectName: string
  episodeBizId: string
  episodeLabel: string
  sceneOccurrenceBizId: string | null
  sceneLabel: string
  shotBizId: string
  shotNumber: number
  shotLabel: string
  shotSnapshot: {
    shotSize: string | null
    cameraAngle: string | null
    cameraMovement: string | null
    description: string | null
    dialogue: string | null
    soundNote: string | null
    /** 人物动作 / 表情 / 临时服装（doc_shot.character_action）；提示词草稿用 */
    characterAction: string | null
    duration: number | null
    /** 时长未定 → 生成前必须补齐（硬约束 1） */
    durationMissing: boolean
    /** 角色音色（默认值来自角色 + 单镜覆盖）：拆镜 / 提示词上下文的一部分（硬约束 3） */
    voice: ShotVoiceResolved
  }
  imageVersion: {
    bizId: string
    relPath: string
    fileName: string
    sha256: string
    reviewStatus: string
    createdAt: number
  }
  assetRefs: WorkbenchAssetRefRow[]
  /**
   * 本镜头的导入提示词（doc_prompt owner_type='shot' owner_biz_id=本镜头）。
   * 有 purpose='shot_video' / 'shot_image' 时 UI-09 优先用导入内容，没有才回退现拼。
   */
  shotPrompts: WorkbenchPrompt[]
  createdAt: number
}

// ---------- UI-09 视频生成工作区 ----------

/**
 * 视频模型状态 5 种（界面设计讨论10.txt:495-499）：
 * 可用 / 未配置 API / 配置错误 / 暂不可用 / 能力信息未知。
 * 状态只来自适配器注册与配置读取，界面不按模型名猜。
 */
export type VideoModelStatus =
  | 'available'
  | 'notConfigured'
  | 'configError'
  | 'unavailable'
  | 'capabilityUnknown'

/** 右栏模型选项：能力只来自适配器登记（R-017） */
  export interface VideoModelOption {
  providerId: string
  providerName: string
  modelId: string
  status: VideoModelStatus
  reason: string | null
  aspectRatios: string[]
    durationsSec: number[]
    /** 支持传 duration=-1，由模型在有效范围内自主选择时长 */
    durationAuto?: boolean
  resolutions: string[]
  supportsMultiReference: boolean
  /** 额外参考图上限（任务要求最多 4；模型不支持时为 0） */
  maxReferenceImages: number
  /**
   * 模型能力登记 firstLastFrame：只有 true 时 UI-09 才显示「尾帧图片」，
   * 任务快照才记录首尾帧版本 ID（V1 验收清单 F）。
   */
  supportsFirstLastFrame: boolean
  supportsAudio: boolean
  /** 模型能力登记 acceptsVoiceReference；只有 true 才把角色音色参考写进任务快照 */
  supportsVoiceReference: boolean
  /** 服务商能给出真实费用信息时才是 true（否则界面不显示估算数值） */
  costEstimate: boolean
  /**
   * U09-09：模型要求提示词时为 true（未登记 = true，保持既有「提示词必填」行为）。
   * 为 false 时允许空提示词提交。
   */
  promptRequired: boolean
  /**
   * U09-08：模型按输入图片自动定比例。为 true 时界面显示「跟随输入图片」并禁止手改，
   * 提交也不用传 aspectRatio。
   */
  aspectFromInput: boolean
}

/** 进入时 7 项校验的逐项结果（全部通过才会返回上下文） */
export interface VideoGenCheck {
  key: string
  label: string
  ok: boolean
  message: string | null
}

/** videoGen.context 的返回值：进入 UI-09 所需的全部输入信息 */
export interface VideoGenContext extends WorkbenchVideoContext {
  /** 项目整体视觉定位（doc_project_info.visual_style）；提示词草稿用 */
  projectVisualStyle: string | null
  /** 输入图片文件的物理信息（版本信息在 imageVersion） */
  imageFile: {
    mime: string
    size: number
    fileStatus: FileStatus
    source: string
  }
  /** 本镜头的参考素材（临时参考；可作额外参考图 / 尾帧图，不建资产版本） */
  tempRefs: WorkbenchShotRef[]
  checks: VideoGenCheck[]
  canSubmit: boolean
  reason: string | null
}

/** 一镜的一条视频结果（任务 + 结果文件 + 审核状态三层分开） */
export interface VideoGenResultRow {
  resultBizId: string
  jobBizId: string
  jobStatus: JobStatus
  providerId: string
  providerName: string
  modelId: string
  inputMediaVersionBizId: string | null
  /** 文件状态（R-004）：任务成功也可能下载失败 */
  fileStatus: FileStatus
  localPath: string | null
  duration: number | null
  width: number | null
  height: number | null
  size: number | null
  resultUrl: string | null
  downloadError: string | null
  createdAt: number
  /** 用户显式保存后生成的媒体版本；没保存时 null（R-026） */
  versionBizId: string | null
  reviewStatus: VideoReviewStatus | null
}

/**
 * 外部导入到某个镜头的一段视频（功能设计 9.6）。
 *
 * 它不是生成结果：没有任务、没有 `doc_job_result`，只是一条
 * `doc_media_version(asset_type='shot', media_kind='video')`
 * 加它引用的 `doc_media_file(source_type='imported')`。
 * 时长 / 分辨率读不到时为 null（不许伪造）。
 */
export interface ImportedVideoRow {
  versionBizId: string
  mediaFileBizId: string
  relPath: string
  /** 导入时的原始文件名（复制时保留，不随 VID_ 编号改名） */
  fileName: string
  size: number
  sha256: string
  duration: number | null
  width: number | null
  height: number | null
  reviewStatus: VideoReviewStatus
  createdAt: number
}

/** 导入时被拒绝的一个文件（格式 / 读取 / 归属问题） */
export interface VideoImportRejected {
  file: string
  reason: string
}

/** 逐个文件的结果：对话框逐行显示成功 / 跳过 / 失败原因（导入失败不吞其它文件） */
export interface VideoImportFileOutcome {
  file: string
  status: 'imported' | 'skipped' | 'rejected'
  reason: string | null
  /** 只有 status='imported' 才有 */
  versionBizId: string | null
}

/**
 * `videoImport.import` 的结果。
 *
 * 返回值保留 9.6 的三项统计（imported / skipped / rejected），
 * 另带 `files` 供对话框逐文件显示。
 */
export interface VideoImportResult {
  imported: number
  skipped: number
  rejected: VideoImportRejected[]
  files: VideoImportFileOutcome[]
}

/** 左侧历史生成记录（最近 5 条） */
export interface VideoGenHistoryRow {
  jobBizId: string
  status: JobStatus
  providerId: string
  providerName: string
  modelId: string
  inputMediaVersionBizId: string | null
  createdAt: number
  submittedAt: number | null
  finishedAt: number | null
  providerJobId: string | null
  resultCount: number
  downloadedCount: number
  failedCount: number
  hasVideoResult: boolean
  errorMessage: string | null
  /**
   * 服务商登记支持取消、且任务处于排队中 / 生成中（U09-05）：
   * 界面只在这条为 true 时显示「取消任务」，不支持的模型不显示。
   */
  cancelable: boolean
}

/** 审核结果：采用 / 暂不采用 / 删除（逻辑删除） */
export interface VideoGenReviewOutcome {
  resultBizId: string
  versionBizId: string
  reviewStatus: VideoReviewStatus
  shotBizId: string
  /** 更新后的分镜视频状态摘要（UI-08 左侧列表口径） */
  shotVideoStatus: WorkbenchVideoStatus
}

/** 重新下载（不重新生成）：只动结果文件状态 */
export interface VideoGenRedownloadOutcome {
  jobBizId: string
  jobStatus: JobStatus
  attempted: number
  downloaded: number
  failed: number
  results: { resultBizId: string; fileStatus: FileStatus; note: string | null }[]
}

/** 提交结果：幂等命中时 reused=true，返回的是同一条本地任务 */
export interface VideoGenGenerateResult extends WorkbenchGenerateResult {
  reused: boolean
  idempotencyKey: string
}

/**
 * 额外参考图 / 尾帧图的一种来源（二选一，恰好一个）：
 *   · versionBizId —— 任意镜头「已采用」图片版本（本镜 / 其他镜头）；
 *   · tempRefBizId —— 本镜头的参考素材（临时参考，不建资产版本）。
 */
export interface VideoReferenceInput {
  versionBizId?: string
  tempRefBizId?: string
}

/** 应用级队列暂停开关（UI-10「暂停后续提交 / 恢复队列」） */
export interface QueuePauseState {
  /** true = 暂停后续提交：pending 不提交，已提交的运行中任务继续 */
  paused: boolean
}

// ---------- UI-07 图片生成工作区（R-006 / R-017 / R-026） ----------

/** 提示词来源标签（UI-07 §6.3 的三种） */
export type PromptSource = 'assetProfile' | 'anchorPrompt' | 'manual' | 'history'

/**
 * 模型状态 5 种（UI-07 §8.3；B-21 与视频侧 U09-01 同一套五态）：
 * 可用 / 未配置 API / 配置错误 / 暂不可用 / 能力信息未知。
 * `configError` 只在真的做过连接测试且失败（非认证 / 非服务商不可用）时出现；没测过不算。
 */
export type ImageModelStatus = VideoModelStatus

/** 参考图用途（UI-07 §9.5）：外观 / 风格 / 构图；模型未登记时只作普通参考 */
export type ReferencePurpose = 'appearance' | 'style' | 'composition'

/**
 * UI-07 右栏的图片模型选项。
 *
 * 能力**只来自适配器登记**（R-017「模型名称只作展示名」）：
 * 比例 / 尺寸 / 分辨率 / 一次张数 / 参考图用途与高级参数都从这里取，界面不按模型名猜。
 * 未登记的能力字段一律为空 / false —— 界面据此**不显示**对应参数（B-16）。
 */
export interface ImageModelOption {
  providerId: string
  providerName: string
  modelId: string
  status: ImageModelStatus
  /** 状态原因（非 available 时给界面提示；可用时为 null） */
  reason: string | null
  aspectRatios: string[]
  sizes: string[]
  resolutions: string[]
  /**
   * 不再提供「一次最多几张」：1/2/4 始终可选，张数由工具层拆成 N 次单图请求。
   * 旧的 `candidateCount` 能力项已废弃（仅兼容旧配置）。
   */
  supportsMultiReference: boolean
  /** 参考图上限（最多 4；模型支持多参考时按登记数，否则 1） */
  maxReferenceImages: number
  /** 模型登记的参考图用途；空 = 不支持用途区分，只作普通参考 */
  referencePurposes: ReferencePurpose[]
  /** 未登记的能力字段一律 false / 空数组：界面不显示，提交也不接受 */
  supportsNegativePrompt: boolean
  qualityLevels: string[]
  supportsSeed: boolean
  supportsStyleStrength: boolean
  supportsReferenceWeight: boolean
  outputFormats: string[]
  /** 支持局部优化（inpaint）；只有 true 的模型进「图片局部优化」的模型列表 */
  supportsInpaint: boolean
  /** 服务商能给出可靠费用预估时才是 true（否则界面只显示「以实际计费为准」） */
  costEstimate: boolean
}

// ---------- 任务执行基础设施 v1（新基线，独立于旧 queue/task） ----------

/** 3 种任务：出图 / 出视频 / 图片局部优化（image_edit，UI-06 界面八） */
export type JobKind = 'image' | 'video' | 'image_edit'

/** 媒体种类（结果/素材只有图片或视频；image_edit 是任务种类，不是媒体种类） */
export type MediaKind = 'image' | 'video'

/** 主状态 —— 8 态，定义在 `shared/status.ts`（R-028）；与 phase（阶段）分开 */
// JobStatus 由文件头部 `export type { ... } from './status.ts'` 转出

/** 阶段：提交 / 服务商生成 / 取结果（保留，不等于状态） */
// JobPhase 同上，转出自 `shared/status.ts`

/** 一次提交 / 查询 / 取结果的尝试 */
export interface JobAttemptRow {
  id: number
  attemptNo: number
  phase: JobPhase
  ok: boolean
  errorType: string | null
  providerJobId: string | null
  startedAt: number
  finishedAt: number | null
  note: string | null
}

/** 一条结果（异步任务可能多张图 / 多段视频） */
export interface JobResultRow {
  id: number
  bizId: string
  jobId: number
  mediaType: MediaKind
  resultUrl: string | null
  localPath: string | null
  /**
   * `doc_media_file.biz_id`（文件身份，迁移 49）。
   * E-30：读文件优先用它 / sha256；null = 旧结果行，读取方才能明确走路径回退。
   */
  mediaFileBizId: string | null
  /**
   * 文件状态（R-004 / R-029）—— **与任务状态是两层**：
   * 任务可以 succeeded，而这条结果 download_failed。
   */
  fileStatus: FileStatus
  width: number | null
  height: number | null
  duration: number | null
  meta: Record<string, unknown> | null
  /** 已写入 `.part` 的字节数（下载失败时保留，成功清零） */
  bytesDownloaded: number
  /** 未完成下载的 `.part` 相对路径；没有则为 null */
  tempRelPath: string | null
  createdAt: number
}

/** 任务列表行 */
export interface JobRow {
  id: number
  bizId: string
  kind: JobKind
  status: JobStatus
  phase: JobPhase
  providerId: string
  modelId: string
  episodeBizId: string | null
  shotBizId: string | null
  request: Record<string, unknown> | null
  providerJobId: string | null
  errorCode: string | null
  errorType: string | null
  errorMessage: string | null
  retryable: boolean
  submittedAt: number | null
  finishedAt: number | null
  createdAt: number
  updatedAt: number
}

/** 任务详情 = 行 + 尝试记录 + 结果 */
export interface JobDetail extends JobRow {
  attempts: JobAttemptRow[]
  results: JobResultRow[]
}

/** 批量建任务里被跳过的镜头（没有默认图 / 没提示词 / 单条失败…） */
export interface BatchJobSkip {
  shotBizId: string
  reason: string
}

/** 批量建任务结果：创建的任务 + 跳过清单 */
export interface BatchJobResult {
  jobs: JobRow[]
  skipped: BatchJobSkip[]
}

/** 任务状态计数（顶栏「任务」角标与全局任务面板用）—— 与 R-028 的 8 态一一对应 */
export interface JobSummary {
  pending: number
  submitting: number
  queued: number
  generating: number
  succeeded: number
  failed: number
  unknown: number
  cancelled: number
}

/**
 * 双并发池的**实时**占用（FR-5.3）。
 * active 是当前真正在执行的任务数（进程内实测，不估算）；limit 是设置值。
 * peak 为进程启动以来的峰值（测试 / 诊断用）。
 */
export interface JobPoolStatus {
  image: { active: number; limit: number; peak: number }
  video: { active: number; limit: number; peak: number }
}

// ---------- UI-10 任务中心（跨项目任务聚合） ----------

/**
 * 任务中心筛选条件（UI-10 §6）。
 * `timeFrom` / `timeTo` 是**任务创建时间**（epoch ms，含边界）；
 * `projectPath` 不传 = 全部已登记项目；`keyword` 范围见 UI-10 §6.1（不搜结果内容）。
 */
export interface TaskCenterQuery {
  projectPath?: string
  type?: JobKind
  status?: JobStatus
  timeFrom?: number
  timeTo?: number
  keyword?: string
  /**
   * 列表排序（U10-04 / 11.txt §19）：按创建时间 / 完成时间 / 状态；
   * 省略 = createdAt 倒序（与既有行为一致）。状态按字典顺序（不是按中文名）。
   */
  sort?: 'createdAt' | 'finishedAt' | 'status'
  /** 排序方向；省略 = desc */
  sortOrder?: 'asc' | 'desc'
  limit?: number
  offset?: number
  /**
   * 只看向一个批次（批量资产出图 / 单资产 N 张的任务层拆分）。
   * 快照里没有 `batchGroupId` 的旧任务不受影响。
   */
  batchGroupId?: string
}

/** 任务所属批次（快照里的 batchGroupId 等字段；不在批次里为 null） */
export interface TaskCenterBatchInfo {
  groupId: string
  /** 批次里第几个资产（1 起） */
  assetIndex: number
  /** 本批次一共几个资产 */
  assetCount: number
  /** 每个资产出几张 */
  countPerAsset: number
  /** 该资产里的第几张（1 起） */
  index: number
}

/** 任务内容（UI-10 §7.5）：资产名 或 分集 / 场次 / 镜头号 */
export interface TaskCenterContent {
  assetType: AssetType | null
  assetBizId: string | null
  assetName: string | null
  shotBizId: string | null
  shotLabel: string | null
  episodeLabel: string | null
  sceneLabel: string | null
  /** 列表「任务内容」列的一行摘要 */
  summary: string
}

/** 任务中心列表行（跨项目聚合后的一行） */
export interface TaskCenterRow {
  jobBizId: string
  type: JobKind
  projectPath: string
  projectName: string
  /** 项目打不开 / 不是有效工程时为 true；历史行仍然展示（UI-10 §15.5） */
  projectUnavailable: boolean
  content: TaskCenterContent
  providerId: string
  providerName: string
  modelId: string
  modelName: string
  status: JobStatus
  providerJobId: string | null
  createdAt: number
  updatedAt: number
  submittedAt: number | null
  finishedAt: number | null
  /** R-004：任务成功 ≠ 文件下载成功，这里只汇总结果条目的文件状态 */
  fileStatus: FileStatus | null
  fileSummary: string
  /** 服务商声明支持取消，且状态在可取消范围（排队中 / 生成中） */
  cancelable: boolean
  hidden: boolean
  /**
   * 任务层按张拆分的批次信息（问题 6/8）：同一批任务共享 groupId，
   * 列表按「第几个资产 · 第几张」备注；旧任务没有这个字段。
   */
  batch?: TaskCenterBatchInfo | null
}

/** 项目筛选下拉项（包含不可访问项目，UI-10 §6.4） */
export interface TaskCenterProjectOption {
  path: string
  name: string
  available: boolean
}

export interface TaskCenterListResult {
  rows: TaskCenterRow[]
  total: number
  projects: TaskCenterProjectOption[]
  /** 打不开的项目路径（诊断信息；界面据此提示「所属项目当前不可访问」） */
  unavailableProjects: string[]
  /** 已被清理展示的已完成任务数（只影响列表，不删记录） */
  hiddenCount: number
}

/** 五个统计（任务中心顶部卡片）：状态未知不计失败，已取消不计运行中 */
export interface TaskCenterSummary {
  all: number
  running: number
  succeeded: number
  failed: number
  unknown: number
  cancelled: number
}

/** 任务结果（详情抽屉用；文件状态与任务状态分开） */
export interface TaskCenterResultRow {
  bizId: string
  mediaType: MediaKind
  fileStatus: FileStatus
  fileStatusLabel: string
  resultUrl: string | null
  localPath: string | null
  width: number | null
  height: number | null
  duration: number | null
  /** 下载失败原因（已脱敏） */
  downloadError: string | null
  /**
   * 结果行错误分类：disk_full（磁盘空间不足，下载已暂停）/
   * result_expired（结果已过期）/ download_failed（其它下载失败）。
   * 未失败为 null。
   */
  errorType: string | null
  /** 已下载字节（失败时保留，成功为 0） */
  bytesDownloaded: number
  /** 服务端声明的总大小；未知为 null */
  totalBytes: number | null
  /** 存在未完成的 `.part`，可「继续下载」（断点续传） */
  resumable: boolean
}

/** 详情里「标签 + 值」的一行 */
export interface TaskCenterParam {
  name: string
  value: string
}

export interface TaskCenterDetail {
  row: TaskCenterRow
  /** 提交时快照（doc_job_snapshot.request_json；不读当前已修改的镜头资料） */
  snapshot: Record<string, unknown> | null
  /** 输入信息（按任务类型给字段，UI-10 §8.5） */
  input: TaskCenterParam[]
  /** 实际提交给服务商的模型与参数（UI-10 §8.6） */
  params: TaskCenterParam[]
  results: TaskCenterResultRow[]
  attempts: JobAttemptRow[]
  /** 失败信息（已脱敏）；非失败为 null */
  error: { errorType: string | null; message: string | null; at: number | null; retryable: boolean } | null
  lastQueryAt: number | null
  providerStatus: string | null
  lastStatusChangeAt: number | null
  unknownReason: string | null
  /**
   * U10-03：所属项目不可访问时为 true —— 以下内容来自上次成功读取的**任务快照缓存**，
   * 只读，不代表此刻的云端真实状态。
   */
  snapshotOnly?: boolean
}

/** 任务中心 → UI-09：按任务快照构造的视频生成上下文（U10-01） */
export interface TaskCenterVideoContextResult {
  /** 任务的镜头与输入图片版本来自提交时快照 */
  context: WorkbenchVideoContext
  jobBizId: string
}

export interface TaskCenterRefreshResult {
  /** 本轮查询过的任务数 */
  queried: number
  /** 状态有变化的条数 */
  updated: number
  /** 查询失败（服务商不可访问 / 网络）的条数 */
  failed: number
}

/** 单条提交结果（UI-10 §7.9「待提交 → 提交」）：只提交这一条 */
export interface TaskCenterSubmitOneResult {
  jobBizId: string
  /** 提交后的状态（待提交以外的明确状态，如排队中 / 提交中） */
  status: JobStatus
}

export interface TaskCenterRetryResult {
  /** 新建的任务（原任务不动） */
  jobBizId: string
  status: JobStatus
  sourceJobBizId: string
}

/**
 * 批量重试结果：逐条独立成败，一条失败不影响其它条
 * （功能设计 10.2「一个失败不影响其他镜头」/ 10.3「失败任务由用户手动选择重试」）。
 */
export interface TaskCenterBatchRetryResult {
  /** 已重新提交的：原任务号 → 新建任务号 */
  retried: { jobBizId: string; newJobBizId: string }[]
  /** 被跳过的：原因直接给界面展示 */
  skipped: { jobBizId: string; reason: string }[]
}

export interface TaskCenterCancelResult {
  jobBizId: string
  status: JobStatus
}

export interface TaskCenterRedownloadResult {
  downloaded: number
  failed: number
  results: TaskCenterResultRow[]
}

export interface TaskCenterHideResult {
  /** 本次清理的条数 */
  hidden: number
  /** 当前累计清理的展示记录数 */
  hiddenCount: number
}

// ---------- UI-12 交付中心（按项目 / 分集 / 镜头导出素材包） ----------

export type ExportScope = 'project' | 'episode' | 'shots'
/**
 * 交付内容勾选（UI-12 五类）：分镜图片 / 生成视频 / 资产参考图 /
 * 其他媒体（素材库中未归属镜头 / 资产的图片、视频、音频、其他）/ 项目资料。至少勾一项。
 */
export interface ExportContent {
  image: boolean
  video: boolean
  assets: boolean
  otherMedia: boolean
  projectDocs: boolean
}
export type ExportVersionMode = 'default' | 'manual'
/**
 * 交付记录状态（U12-02）：
 *   queued 已排入（记录已写、还没开始复制）→ running 复制中 →
 *   done 全部完成 / partial 部分失败 / failed 全部失败；
 *   interrupted 上次进程在复制途中退出，启动时由主进程标出（可续跑）。
 */
export type ExportStatus = 'queued' | 'running' | 'done' | 'partial' | 'failed' | 'interrupted'
/**
 * 交付文件命名规则（U12-03，UI-12 §9.2）：
 *   unified  统一交付命名 `EP01_SC01_SH001_IMAGE_V01.png`（默认）
 *   original 保留原始文件名
 * 冲突一律自动追加唯一编号，不覆盖已有文件。
 */
export type ExportNamingMode = 'unified' | 'original'
export type ExportMediaKind = 'image' | 'video'
/** 交付文件大类：镜头素材 / 资产参考图 / 其他媒体 / 项目资料 */
export type ExportItemKind = AssetType | 'media' | 'projectDoc'
/** 其他媒体的素材库类型：未归属镜头 / 资产的图片、视频、音频、其他文件 */
export type ExportOtherMediaType = 'image' | 'video' | 'audio' | 'other'
/** 交付条目归属：镜头，或三类资产的参考图（R-015） */
export type ExportAssetType = AssetType
/** 源文件可用性：plan 阶段按磁盘与媒体文件 lifecycle 判定 */
export type ExportFileState = 'ok' | 'missing'
/** 来源：外部导入或生成（§12.2 交付清单「来源」；来自 doc_media_file.source_type） */
export type ExportSourceType = 'imported' | 'generated'

/** 素材库中可附带的「其他媒体」候选（未归属镜头 / 资产的 image / video / audio / other） */
export interface ExportOtherMediaItem {
  fileBizId: string
  fileName: string
  relPath: string
  mime: string
  mediaType: ExportOtherMediaType
  size: number
  /** 源文件 sha256 */
  contentHash: string
  /** 外部导入或生成 */
  sourceType: ExportSourceType
  fileState: ExportFileState
}

/**
 * 项目资料可单独勾选的类型（U12-07 / 13.txt §7.9）：
 * 剧本 / 分镜 / 角色 / 场景 / 道具；项目信息随资料一起生成。
 */
export type ExportProjectDocKind =
  | 'projectInfo'
  | 'characters'
  | 'scenes'
  | 'props'
  | 'shots'
  | 'script'

/**
 * 项目资料的导出格式（U12-07）：
 *   markdown    只生成 Markdown（用户明确选择）
 *   json        只生成 JSON（用户明确选择）
 *   csvMarkdown CSV + Markdown（兼容旧行为；接口省略格式时的默认值）
 */
export type ExportProjectDocFormat = 'markdown' | 'json' | 'csvMarkdown'

/**
 * 交付包顶层文件夹名称（U12-08 / 13.txt §8.4）：允许用户修改，只影响本次交付，
 * 记录里保存以便再次交付还原。每个名称都是**单级目录名**，不能含路径分隔符。
 */
export interface ExportFolderNames {
  /** 00_交付说明 */
  info: string
  /** 01_分镜图片 */
  shotImage: string
  /** 02_生成视频 */
  shotVideo: string
  /** 03_角色参考 */
  character: string
  /** 04_场景参考 */
  scene: string
  /** 05_道具参考 */
  prop: string
  /** 06_其他素材 */
  otherMedia: string
  /** 07_项目资料 */
  projectDocs: string
}

/** 07_项目资料 中要生成或复制的一份资料 */
export interface ExportProjectDoc {
  /** projectInfo / characters / scenes / props / shots / script */
  kind: ExportProjectDocKind
  /** 相对 07_项目资料 的文件名 */
  destRelPath: string
  /** 生成内容（生成类）；剧本类为源文件文本 */
  content: string
  /** 剧本类：工程内相对路径；生成类为 null */
  srcRelPath: string | null
  size: number
  contentHash: string
  /** 缺失 / 警告说明 */
  note: string | null
}

/** 交付前检查的告警（只告警不阻断；UI-12 完整性检查） */
export interface ExportWarning {
  /**
   * unaudited 未审核 / noDefault 未采用 · 无默认素材 / missingFile 文件缺失 /
   * nonDefault 手动选了非默认版本 / assetMissing 资产参考图缺失 /
   * nameConflict 交付包内文件名冲突（导出时自动加唯一后缀）
   */
  kind: 'unaudited' | 'noDefault' | 'missingFile' | 'nonDefault' | 'assetMissing' | 'nameConflict'
  assetType: ExportItemKind
  /** 镜头为 shotBizId；资产为 assetBizId；其他媒体为 fileBizId */
  assetBizId: string
  /** 人读标签：EP01_SH001 或资产名 */
  label: string
  message: string
}

/**
 * 阻止级预检问题（UI-12 §8.6 / §10）：
 * error 必须先解决才能导出；warning 允许用户确认后继续。
 * 这里只列 error；warning 复用 `ExportWarning`。
 */
export type ExportIssueKind = 'missingFile' | 'dirNotWritable' | 'noSpace' | 'durationMissing'
export interface ExportIssue {
  kind: ExportIssueKind
  /** 文件缺失 / 时长待补类才有归属；目录 / 空间类为 null */
  assetType: ExportItemKind | null
  assetBizId: string | null
  label: string
  message: string
}

/** 被跳过的条目（不进入交付，原因给人看） */
export interface ExportSkip {
  assetType: ExportItemKind
  assetBizId: string
  mediaKind: ExportMediaKind | ExportOtherMediaType | null
  reason: string
}

/** 一条已选中的待复制文件（镜头素材或资产参考图） */
export interface ExportPlanItem {
  assetType: ExportAssetType
  assetBizId: string
  /** 人读名称：资产名，或 EP01_SH001 这类镜头标签 */
  assetName: string
  /** 镜头项：所属分集与镜号；资产项为空串 / 0 */
  episodeBizId: string
  episodeNumber: number
  shotBizId: string
  shotNumber: number
  /** 镜头项：场次顺序号（无场次 = 1 → 第01场）；资产项为 0 */
  sceneNumber: number
  mediaKind: ExportMediaKind
  versionBizId: string
  /** 原始素材 ID（doc_media_file.biz_id）；交付清单「素材 ID」 */
  mediaFileBizId: string
  /** 外部导入或生成；交付清单「来源」 */
  sourceType: ExportSourceType
  /** 该资产该媒体类别的第几版（从 1 起）；中间列表显示 V01 */
  versionNo: number
  reviewStatus: AssetReviewStatus
  isDefault: boolean
  srcRelPath: string
  srcFileName: string
  /** 版本身份：源文件 sha256（只进交付记录明细，不进 CSV 清单） */
  contentHash: string
  /** 相对交付包根：01_分镜图片/第01集/第01场/镜头001.png 或 03_角色参考/... */
  destRelPath: string
  fileName: string
  mime: string
  size: number
  fileState: ExportFileState
  duration: number | null
  /** 分辨率文本；库里没有尺寸时为 null */
  resolution: string | null
}

export interface ExportPlanStats {
  /** 交付范围内的镜头数 */
  shots: number
  /** 计划交付的文件总数（镜头 + 资产 + 其他媒体 + 项目资料） */
  items: number
  images: number
  videos: number
  /** 计划交付的资产参考图数量 */
  assets: number
  /** 计划附带的其他媒体文件数（未归属镜头 / 资产的图片 / 视频 / 音频 / 其他） */
  otherMedia: number
  /** 其他媒体里的音频数量（U12-17：统计口径与 UI-11 一致，单独列出） */
  audio: number
  /** 计划生成 / 附带的项目资料文件数 */
  projectDocs: number
  skipped: number
  unaudited: number
  noDefault: number
  missingFiles: number
  nonDefault: number
  assetMissing: number
  /** 交付包内文件名冲突数（U12-09；导出时自动加唯一后缀，不覆盖） */
  nameConflicts: number
}

/** 「检查」的结果：只读，不落库、不改默认 */
export interface ExportPlan {
  scope: ExportScope
  /** 本次内容勾选 */
  selection: ExportContent
  versionMode: ExportVersionMode
  /** 交付文件命名规则（U12-03）：统一命名 / 保留原始文件名 */
  namingMode: ExportNamingMode
  /** 交付包顶层文件夹名称（U12-08）：用户可改，只影响本次交付 */
  folderNames: ExportFolderNames
  /** 项目资料分类型勾选（U12-07）；projectDocs 为 true 时生效 */
  projectDocKinds: ExportProjectDocKind[]
  /** 项目资料导出格式（U12-07） */
  projectDocFormat: ExportProjectDocFormat
  /** `<项目名>_交付_<YYYYMMDD-HHmmss>`，或用户填写的交付名称 */
  packageName: string
  createdAt: number
  /** 分组结构：分集 → 场次 → 镜头 → 素材（含未选中的版本） */
  episodes: ExportPlanEpisode[]
  /** 资产参考图组（角色 / 场景 / 道具） */
  assets: ExportAssets
  /** 镜头素材 + 资产参考图（待复制） */
  items: ExportPlanItem[]
  /** 其他媒体（未归属镜头 / 资产的图片 / 视频 / 音频 / 其他） */
  otherMedia: ExportOtherMediaItem[]
  /** 项目资料（生成类 + 当前剧本） */
  projectDocs: ExportProjectDoc[]
  skipped: ExportSkip[]
  warnings: ExportWarning[]
  /** 阻止级问题；非空时 canExport=false，export.run 拒绝执行 */
  errors: ExportIssue[]
  stats: ExportPlanStats
  /** 预计总大小（字节）：媒体文件实际大小 + 生成资料文本字节 */
  totalBytes: number
  /** 目标磁盘剩余空间（字节）；没给 targetDir 或系统读不到时为 null（未知，不假设计算完成） */
  freeBytes: number | null
  /** 是否允许导出：没有 error（含源文件缺失 / 目录不可写 / 空间不足） */
  canExport: boolean
  /** 本次选择的分集 / 镜头 / 手动版本 / 其他媒体（再次交付还原配置用） */
  episodeBizId: string | null
  shotBizIds: string[]
  manualVersions: string[]
  otherMediaIds: string[]
  /** 预检时给的父目录是否可写；没给 targetDir 时为 null */
  targetWritable: boolean | null
}

/** 复制失败的文件明细 */
export interface ExportFailure {
  assetType: ExportItemKind
  assetBizId: string
  mediaKind: ExportMediaKind | ExportOtherMediaType
  srcRelPath: string
  destRelPath: string | null
  reason: string
}

export interface ExportReport {
  exportId: number
  bizId: string
  status: ExportStatus
  /** 实际交付目录：<targetDir>/<交付名称> */
  packageDir: string
  targetDir: string
  packageName: string
  selected: ExportContent
  namingMode: ExportNamingMode
  total: number
  succeeded: number
  failed: number
  skipped: number
  /**
   * 目标目录里已存在且哈希一致、本次未重复复制的文件数（U12-02 续跑）。
   * 计入 succeeded；不会被覆盖。
   */
  reused: number
  /** 本次交付文件的总大小（字节；复制完成后按实际落盘大小汇总） */
  totalBytes: number
  /** 交付清单（00_交付说明/交付清单.csv） */
  manifestPath: string | null
  warnings: ExportWarning[]
  failures: ExportFailure[]
  /** 「只重试失败项」产生的新记录：指向原交付记录；普通导出为 null */
  retryOfExportId: number | null
  createdAt: number
  finishedAt: number | null
}

/**
 * 交付进度事件（U12-01，UI-12 §11.4）：
 * 主进程按真实完成数量推送，**绝不估算百分比**。
 * 界面只按 done / total 画进度条；没有事件时退化为「导出中」不确定进度。
 */
export interface ExportProgress {
  root: string
  /** 复制前就已落库的交付记录 id */
  exportId: number
  bizId: string
  packageName: string
  /** prepare 准备 / copy 复制 / manifest 清单 / done 完成 */
  phase: 'prepare' | 'copy' | 'manifest' | 'done'
  /** 计划处理的总文件数 */
  total: number
  /** 已完成（含复用同哈希文件） */
  done: number
  /** 已失败 */
  failed: number
  /** 当前处理的交付包内相对路径；阶段切换时为 null */
  currentFile: string | null
  /** 失败明细逐条累积（界面逐条显示） */
  failedItems: ExportFailure[]
}

/** 交付记录（列表用） */
export interface ExportRecordRow {
  id: number
  bizId: string
  /** 交付名称（`<项目名>_交付_<YYYYMMDD-HHmmss>`） */
  packageName: string
  scope: ExportScope
  content: ExportContent
  versionMode: ExportVersionMode
  /** 交付命名规则（U12-03）；老记录没有该列时为 unified */
  namingMode: ExportNamingMode
  targetDir: string
  status: ExportStatus
  total: number
  succeeded: number
  failed: number
  skipped: number
  /** 本次交付文件总大小（字节；完成记录为实际值，老记录为 0 = 未知） */
  totalBytes: number
  manifestPath: string | null
  createdAt: number
  finishedAt: number | null
}

/** 交付记录明细的一条（版本快照：版本 ID / 原始文件名 / 哈希） */
export interface ExportRecordItem {
  assetType: ExportItemKind
  assetBizId: string
  mediaKind: ExportMediaKind | ExportOtherMediaType | null
  versionBizId: string | null
  srcFileName: string | null
  contentHash: string | null
  srcRelPath: string | null
  destRelPath: string | null
  status: 'done' | 'failed' | 'skipped'
  reason: string | null
}

/** 历史交付记录里保存的原始配置：再次交付时载入（不直接导出，用户确认后执行） */
export interface ExportRerunConfig {
  scope: ExportScope
  episodeBizId: string | null
  shotBizIds: string[]
  content: ExportContent
  versionMode: ExportVersionMode
  namingMode: ExportNamingMode
  /** 交付包顶层文件夹名称（U12-08）；老记录按默认值还原 */
  folderNames: ExportFolderNames
  /** 项目资料类型与格式（U12-07）；老记录按默认值还原 */
  projectDocKinds: ExportProjectDocKind[]
  projectDocFormat: ExportProjectDocFormat
  manualVersions: string[]
  otherMediaIds: string[]
  packageName: string
  /** 父目录（记录里存实际包目录；再次交付用它的父目录，避免覆盖历史包） */
  targetDir: string
}

export interface ExportRecordDetail {
  record: ExportRecordRow
  items: ExportRecordItem[]
  /** 再次交付所需配置；老记录缺字段时按空值/默认还原 */
  rerun: ExportRerunConfig
}

/** 分组里的一个镜头（交货范围） */
export interface ExportPlanShot {
  shotBizId: string
  shotNumber: number
  materials: ExportMaterialRow[]
}

/** 分组里的一个场次（U12-04：项目 → 集 → 场 → 镜头） */
export interface ExportPlanScene {
  /** 场次顺序号（无场次 = 1 → 第01场） */
  sceneNumber: number
  shots: ExportPlanShot[]
}

/**
 * 分组：一集 → 若干场次 → 镜头 → 素材行。
 * `shots` 是整集的扁平镜头列表（与旧结构兼容），`scenes` 是层级结构。
 */
export interface ExportPlanEpisode {
  episodeBizId: string
  episodeNumber: number
  title: string | null
  scenes: ExportPlanScene[]
  shots: ExportPlanShot[]
}

/** 分组：一个资产的参考图 */
export interface ExportPlanAsset {
  assetType: ExportAssetType
  assetBizId: string
  /** 资产名（doc_character / doc_scene / doc_prop 的 name） */
  name: string
  materials: ExportMaterialRow[]
}

/** 资产参考图组：三类资产分开（UI-12 右侧「资产参考图」） */
export interface ExportAssets {
  character: ExportPlanAsset[]
  scene: ExportPlanAsset[]
  prop: ExportPlanAsset[]
}

/** 素材交付中间列表的一行：一条镜头媒体版本 / 一条资产参考图版本 */
export interface ExportMaterialRow {
  assetType: ExportAssetType
  assetBizId: string
  /** 资产名；镜头行是 EP01/SH001 这类人读标签 */
  assetName: string
  shotBizId: string
  episodeBizId: string
  episodeNumber: number
  shotNumber: number
  /** 场次顺序号（无场次 = 1）；资产行为 0 */
  sceneNumber: number
  mediaKind: ExportMediaKind
  versionBizId: string
  /** 原始素材 ID（doc_media_file.biz_id）；资产行 / 镜头行都有 */
  mediaFileBizId: string
  /** 外部导入或生成 */
  sourceType: ExportSourceType
  /** 该资产该媒体类别的第几版（从 1 起）；中间列表显示 V01，交付文件名不带版本 */
  versionNo: number
  reviewStatus: AssetReviewStatus
  isDefault: boolean
  relPath: string
  fileName: string
  /** 交付包内相对路径（与交付结果一致；同名冲突由导出时加 -2） */
  destRelPath: string
  mime: string
  size: number
  /** 版本身份：源文件 sha256 */
  contentHash: string
  fileState: ExportFileState
  /** R-015 默认选择：镜头图=当前采用；镜头视频=已采用；资产图=已采用默认 */
  selectedByDefault: boolean
  /** 本次交付是否勾选（默认模式=selectedByDefault；手动模式=manualVersions 命中） */
  selected: boolean
  /** 视频的输入图片版本；图片或老数据为 null */
  inputMediaVersionBizId: string | null
  /** 镜头时长（秒，拆镜时定死）；资产行为 null */
  duration: number | null
  /** 镜头画面描述摘要（U12-15：镜头块头显示）；资产行为 null */
  shotDescription: string | null
}

/** 中间列表按分集分组的头（只读） */
export interface ExportMaterialEpisode {
  episodeBizId: string
  episodeNumber: number
  title: string | null
  shotCount: number
  itemCount: number
}

/** `export.materials` 的结果：全集素材清单 + 资产参考图 + 其他媒体 + 分类计数 */
export interface ExportMaterials {
  /** 项目名（用于默认交付名称） */
  projectName: string
  /** 当前时刻的默认交付名称：`<项目名>_交付_<YYYYMMDD-HHmmss>` */
  defaultPackageName: string
  episodes: ExportMaterialEpisode[]
  assets: ExportAssets
  /** 素材库中可附带的其他素材（未归属镜头 / 资产） */
  otherMedia: ExportOtherMediaItem[]
  items: ExportMaterialRow[]
  counts: {
    all: number
    images: number
    videos: number
    adopted: number
    defaultVersions: number
    pending: number
    assets: number
    otherMedia: number
  }
}


// ---------- Command：改状态 ----------

/** 标准资料模板类型：Markdown / JSON / Excel */
export type GuideTemplateKind = 'md' | 'json' | 'xlsx'

export interface CommandMap {
  /** 连接自检用，无副作用 */
  'system.ping': {
    req: { echo?: string }
    res: { pong: true; at: number; echo?: string }
  }
  /** 保存项目画面定调（全项目一套） */
  'style.save': {
    req: { root: string; style: ProjectStyle }
    res: ProjectStyle
  }
  /** 文本模型的连通性自检（设置页的「测试连接」） */
  'llm.ping': {
    req: Record<string, never>
    res: { ok: boolean; model: string; reply: string; elapsedMs: number }
  }
  /**
   * 弹系统目录选择框（Electron 的 dialog）。
   * 返回 null = 用户取消；web 测试台下永远 null（没有 dialog）。
   */
  'system.pickDirectory': {
    req: { title?: string; defaultPath?: string }
    res: { path: string | null }
  }
  /**
   * 用系统默认程序打开一个目录 / 文件（Electron 的 shell.openPath）。
   * 只收绝对路径；空路径直接拒绝。
   * 成功 = ok:true；失败 = ok:false + error（原样返回 shell 的错误字符串）。
   * web / 测试台没有 shell → ok:false「当前环境不支持打开文件夹」。
   */
  'system.openPath': {
    req: { path: string }
    res: { ok: boolean; error?: string }
  }
  /**
   * 按项目内相对路径打开文件所在位置（U09-03）：
   * 主进程先做路径校验（必须落在项目根内且文件存在），再交 `system.openPath`。
   * 渲染层不自己拼绝对路径。
   */
  'media.openLocation': {
    req: { root: string; relPath: string }
    res: { ok: boolean; error?: string }
  }
  /**
   * 桌面通知（UI-14 §5.5 / UI-15）。Main 侧决定是否真的弹：
   * desktopNotifications 关闭、或有窗口已聚焦时返回 shown:false。
   */
  'system.notify': {
    req: DesktopNotificationInput
    res: { shown: boolean; reason?: string }
  }
  /** 建工程：目录树 + 库 + manifest + 只读快照。幂等。 */
  'project.create': {
    req: { root: string; name: string }
    res: CreateProjectResult
  }
  /**
   * UI-03 新建项目：用户给「父目录 + 显示名称」，由存储层生成安全目录名，
   * 在父目录下建专属目录并初始化工程；目标目录已存在时拒绝，失败回滚半成品。
   */
  'project.createInParent': {
    req: { parentDir: string; name: string; description?: string }
    res: CreateProjectResult
  }
  /**
   * 工程维护（手动触发，不做后台定时）：
   * WAL checkpoint(TRUNCATE) / doc_version 每对象保留最近 N 版 /
   * 显式传参时清 change_log 与未被导入包引用的旧导入原件。
   */
  'project.maintain': {
    req: ProjectMaintainInput
    res: ProjectMaintainResult
  }
  /**
   * 关闭 / 切换工程时释放本进程写的工程锁 `<root>/.wb-project.lock`。
   * 只删 pid + hostname 都匹配当前进程的锁，别台机器的锁不动。
   */
  'project.releaseLock': {
    req: { root: string }
    res: { released: boolean }
  }

  // ---------- 全局项目注册表（<dataDir>/app.db） ----------

  /** 记住工程并标记为最近打开（存在则更新名称 + last_opened） */
  'registry.remember': {
    req: { path: string; name?: string; description?: string; entityId?: string }
    res: ProjectRegistryRow
  }
  /** 改注册表里的显示名（不动工程目录） */
  'registry.rename': {
    req: { path: string; name: string }
    res: ProjectRegistryRow
  }
  /** 归档 / 取消归档 */
  'registry.archive': {
    req: { path: string; archived: boolean }
    res: ProjectRegistryRow
  }
  /**
   * 重新定位项目（UI-02 §8.6）：工程目录被移动 / 重命名后，把注册表里的路径改到 `newRoot`。
   * 校验顺序：`newRoot` 必须是工程目录（有 project.db + 工程表）→ 新位置的身份（manifest.entityId）
   * 必须与旧记录一致，否则拒绝且**不覆盖**原记录；成功只改注册表路径，不动任何文件。
   */
  'registry.relocate': {
    req: { path: string; newRoot: string }
    res: ProjectRegistryRow
  }
  /** 从列表移除（只删注册表，不删目录、不删 project.db） */
  'registry.remove': {
    req: { path: string }
    res: { removed: boolean }
  }
  /**
   * 设置项目封面：把 `sourceFile` 复制成 `<工程>/cover/cover.<ext>`，
   * 再把注册表的 `cover_rel_path` 指向它。只收 png / jpg / webp，≤ 10MB。
   */
  'registry.setCover': {
    req: { path: string; sourceFile: string }
    res: ProjectRegistryRow
  }
  /** 移除项目封面：删掉 `cover/cover.<ext>` 并把注册表路径清空（没设过也能调） */
  'registry.clearCover': {
    req: { path: string }
    res: ProjectRegistryRow
  }
  /**
   * 弹文件选择框选封面图（png / jpg / webp）。
   * 为什么不复用 `docImport.pickFiles`：那个筛的是资料格式（md/json/xlsx…）。
   * 主进程没注入选择器（web 测试台）时返回 canceled。
   */
  'registry.pickCover': {
    req: { title?: string }
    res: { canceled: true } | { canceled: false; path: string }
  }
  /**
   * 人工指定某个记录的当前位置。
   * 同时解决三类：缺失（文件去哪了）、待确认（从候选里挑一个）、冲突（确认内容已变）。
   * 默认**校验内容哈希**；`allowHashChange` 表示"我确认这个位置上就是它，只是内容变了"。
   */

  // ---------- 凭据库 ----------

  /** 写入一条凭据（DPAPI 加密后落盘）。**值不回传**。 */
  'secret.set': {
    req: { ref: string; value: string }
    res: SecretMetaRow
  }
  /** 删除一条凭据 */
  'secret.remove': {
    req: { ref: string }
    res: { removed: boolean }
  }

  // ---------- 图片服务商（OpenAI 兼容） ----------

  /**
   * 保存服务商配置（providers.json）+ 可选更新 API Key（SecretStore），
   * 并**立即注册/刷新适配器** —— 之后 job.create 就能用 providerId='openai-image'。
   */
  'provider.save': {
    req: {
      baseUrl: string
      model: string
      imageSize?: string
      apiKey?: string
      extraHeaders?: Record<string, string>
      supportsInpaint?: boolean
    }
    res: ProviderConfigView
  }
  /** 测试连接（GET /models，任何 2xx 视为可用）。可带草稿值，未保存也能测。 */
  'provider.testConnection': {
    req: { baseUrl?: string; model?: string; imageSize?: string; apiKey?: string }
    res: ProviderTestResult
  }

  // ---------- 设置：模型与 API（UI-13，多服务商 + 模型） ----------

  'providers.create': {
    req: ProviderSaveInput
    res: ProviderView
  }
  /**
   * 快速配置（UI-13）：保存服务商 → 测试连接 → 拉模型列表 / 预设兜底
   * → 自动添加一张图片模型 → 没有全局默认图片模型时设为默认。
   * 失败只返回一句人话原因；不修改全局默认模型。
   */
  'providers.quickConnect': {
    req: ProviderQuickConnectInput
    res: ProviderQuickConnectResult
  }
  /**
   * 完整版快速配置第一步：保存服务商 → 测试连接 → 拉取模型列表 / 预设兜底，
   * 返回图片 / 视频可选模型，不自动添加模型。
   */
  'providers.quickPrepare': {
    req: ProviderQuickPrepareInput
    res: ProviderQuickPrepareResult
  }
  /**
   * 完整版快速配置第二步：按用户显式选择的模型 ID 与类型添加模型，
   * 做能力自检，并只在对应类型的全局默认模型为空时设为默认。
   */
  'providers.quickAddModel': {
    req: ProviderQuickAddModelInput
    res: ProviderQuickAddModelResult
  }
  'providers.update': {
    req: { providerId: string; patch: ProviderSaveInput }
    res: ProviderView
  }
  /**
   * U13-02：清空该服务商的 API Key —— 只删 SecretStore 里的凭据条目，
   * 不动 providers.json 的其余字段；返回最新视图（`hasApiKey=false`），永不回传明文。
   */
  'providers.clearKey': {
    req: { providerId: string }
    res: ProviderView
  }
  'providers.remove': {
    req: { providerId: string; force?: boolean }
    res: { removed: boolean; removedModels: number }
  }
  /** 测试并**记住**最近一次结果（状态刷新只认主动测试） */
  'providers.testConnection': {
    req: { providerId: string }
    res: ProviderConnectionView
  }
  'providers.setDefaultModel': {
    req: { kind: ModelKindView; ref: DefaultModelRefView | null }
    res: ProviderDefaultsView
  }
  /** 用户点「恢复」：把服务商移出余额不足暂停列表；返回最新列表 */
  'providers.resume': {
    req: { providerId: string }
    res: PausedProviderView[]
  }
  'models.create': {
    req: ModelSaveInput
    res: ModelView
  }
  /** 添加模型时自动匹配并写入能力，随后做一次结构自检 */
  'models.createAuto': {
    req: ModelCreateAutoInput
    res: ModelCreateAutoResult
  }
  'models.update': {
    req: { providerId: string; modelId: string; patch: Partial<ModelSaveInput> & { disabled?: boolean } }
    res: ModelView
  }
  'models.remove': {
    req: { providerId: string; modelId: string }
    res: { removed: boolean }
  }
  /** 能力自洽校验（结构校验，不提交真实生成任务、不产生费用） */
  'models.verify': {
    req: { providerId: string; modelId: string }
    res: { model: ModelView; ok: boolean; errors: string[] }
  }

  // ---------- 设置：系统设置（UI-14） ----------

  'settings.save': {
    req: AppSettingsPatch
    res: AppSettingsView
  }
  /** UI-14 §12.3：检查更新（只检查，不下载安装） */
  'settings.checkUpdates': {
    req: Record<string, never>
    res: UpdateCheckResultView
  }
  'storage.cleanCache': {
    req: Record<string, never>
    res: CacheCleanResultView
  }
  'backup.createProject': {
    req: { root: string; targetDir?: string }
    res: BackupRunResultView
  }
  'backup.createGlobal': {
    req: { targetDir?: string }
    res: BackupRunResultView
  }
  'backup.restoreProject': {
    req: { backupPath: string; targetDir: string }
    res: RestoreResultView
  }
  'backup.restoreGlobal': {
    req: { backupPath: string }
    res: RestoreResultView
  }
  /** U14-04：用户确认后清理 `<目标>.failed-*` 恢复诊断目录；含 manifest 的有效备份一律拒绝 */
  'backup.cleanupDiagnostics': {
    req: { path: string }
    res: { path: string; removed: boolean }
  }
  /** 导出诊断包（脱敏；不含 Key / 凭据 / 项目文件）。targetPath 省略时弹保存框。 */
  'logs.export': {
    req: { targetPath?: string }
    res: DiagnosticsExportResult | { path: null }
  }

  // ---------- 交付 ----------

  /**
   * 直接成片：Concat 建工程 → 导入 → 排时间线 → 导出。
   * **前置：预检必须过**（每镜都有选中视频且文件在）。
   */

  // ---------- 资料导入（新基线 v1） ----------

  /** 弹文件选择框（.md/.json/.xlsx），选中后直接出预览；取消返回 canceled */
  'docImport.pickPreview': {
    req: { root: string; title?: string }
    res: { canceled: true } | (DocImportPreviewResult & { canceled: false; filePath: string })
  }
  /** 读文件 → 解析 → 归一 → 校验 → 与 doc_* 比对；只写预览记录，不改正式资料 */
  'docImport.preview': {
    req: { root: string; filePath: string }
    res: DocImportPreviewResult
  }
  /** 用户确认后按对象分事务写入；临时 ID 换成正式 ID 并替换全部引用 */
  'docImport.commit': {
    req: { root: string; packageId: number; choices?: DocImportChoice[] }
    res: DocImportReport
  }
  /**
   * 导出 Excel（12 张表）。mode=template 空模板 / data 当前资料。
   * 主进程弹保存框并写文件；用户取消时 path=null。
   */
  'docImport.exportExcel': {
    req: { root: string; mode: 'template' | 'data' }
    res: { path: string | null }
  }
  /** 弹多选文件选择框（UI-05 第一步）；只负责拿路径，不解析 */
  'docImport.pickFiles': {
    req: { root: string; title?: string }
    res: { canceled: true } | { canceled: false; filePaths: string[] }
  }
  /**
   * 多文件预览：复制原始文件到 imports/source-files/ → 逐文件解析 →
   * 合并校验 → 写预览记录。单个文件失败不影响其他文件。
   */
  'docImport.previewFiles': {
    req: { root: string; filePaths: string[] }
    res: DocImportPreviewResult
  }
  /**
   * 保存标准资料模板（E14-A 10/11/12）。md/json 用 shared/doc-templates 的文本；
   * xlsx 复用 doc-import/excelExport 的 12 表模板。主进程弹保存框并写文件；
   * 用户取消时 path=null。
   */
  'guide.saveTemplate': {
    req: { root: string; kind: GuideTemplateKind }
    res: { path: string | null }
  }
  /**
   * 保存「规范包」ZIP（README + 01/02/03）。主进程弹保存框并写文件；
   * 用户取消时 path=null。
   */
  'guide.savePackage': {
    req: { root: string }
    res: { path: string | null }
  }

  // ---------- 资产中心 v1 ----------

  /** 角色 / 场景 / 道具三类资产 + 版本统计 + 默认图 */
  'asset.list': {
    req: { root: string }
    res: AssetSummary[]
  }
  /** 单个资产的资料字段 + 版本列表 */
  'asset.detail': {
    req: { root: string; assetType: AssetType; assetBizId: string }
    res: AssetDetail
  }
  /**
   * 新建资产（character / scene / prop）：内部走资料中心 createDoc，
   * 正式 ID 由领域层分配；同名拒绝（`duplicateName`）。`shot` 不走这里。
   */
  'asset.create': {
    req: { root: string; assetType: AssetType; name: string; description?: string }
    res: DocCreateResult
  }
  /** 这个资产被哪些镜头用到（角色：关系或 characters；场景：shot.scene 或场次；道具：关系或 props） */
  'asset.relatedShots': {
    req: { root: string; assetType: AssetType; assetBizId: string }
    res: AssetRelatedShot[]
  }
  /**
   * 导入图片：缺省 `files` 时主进程弹多选文件框（UI-06 / UI-07 按钮入口）；
   * 拖拽导入时由 Renderer 经 `window.api.files.pathForFile` 取到绝对路径后显式传入。
   */
  'asset.importImages': {
    req: {
      root: string
      assetType: AssetType
      assetBizId: string
      files?: string[]
      /** 导入到的用途/视图（R-032）；不传 = 空串（未指定） */
      viewKind?: string
      /** B-22 / UI-07 §15.4：用户主动填写的外部工具名（如「Midjourney」）；只作来源记录 */
      sourceTool?: string
    }
    res: { canceled: true } | (AssetImportResult & { canceled: false })
  }
  /**
   * 导入预览（B-04）：逐文件返回文件名 / 大小 / 像素尺寸 / 缩略图 / 失败原因。
   * **只读**：不复制文件、不写库；确认后才调 asset.importImages。
   */
  'asset.importPreview': {
    req: {
      root: string
      assetType: AssetType
      assetBizId: string
      files: string[]
    }
    res: AssetImportPreviewResult
  }
  /**
   * 逻辑删除资产主体（UI-06 §14 / R-014）：先查引用（镜头 / 媒体版本 / 历史任务），
   * 有引用返回 ok:false + 计数；无引用只标 deleted_at，图片文件、版本与历史任务保留。
   */
  'asset.delete': {
    req: { root: string; assetType: AssetType; assetBizId: string }
    res: AssetDeleteResult
  }
  /** 采用一版 */
  'asset.adopt': {
    req: { root: string; versionBizId: string }
    res: AssetVersionChange
  }
  /**
   * 批量采用（UI-06 §8.3）：一次确认把多张候选变已采用。
   * 只改采用状态，**不设默认**（默认必须由用户单独指定）。
   */
  'asset.adoptBatch': {
    req: { root: string; versionBizIds: string[] }
    res: AssetBatchAdoptResult
  }
  /** 淘汰一版（若它是默认，先清默认） */
  'asset.reject': {
    req: {
      root: string
      versionBizId: string
      /**
       * B-10：被任务 / 分镜引用的图片默认拒绝删除（与镜头图 deleteImage 同口径）。
       * 用户看过引用计数、明确坚持删除时才传 true（仍是逻辑删除）。
       */
      confirmReferenced?: boolean
    }
    res: AssetVersionChange
  }
  /**
   * 设为默认（只有 adopted 可以）。
   * 事实源是 `doc_media_version.is_default`，按 (资产, 媒体类别, 用途/视图) 唯一（R-032 / E-09）。
   * `viewKind` 指定在哪个用途/视图下设默认；与版本当前视图不同时，同一次动作把版本归入该视图。
   */
  'asset.setDefault': {
    req: { root: string; versionBizId: string; viewKind?: string }
    res: AssetVersionChange
  }
  /**
   * 取消默认（E-09）：只清默认位，不动采用状态与文件。
   * 与「设默认」同一个领域写入口；本来不是默认时是幂等空操作（`changed:false`）。
   */
  'asset.clearDefault': {
    req: { root: string; versionBizId: string }
    res: AssetVersionChange & { changed: boolean }
  }
  /**
   * 新建或修改一条道具 → 角色引用（`relation_kind='asset_reference'`）。
   *
   * - 不传 `relationBizId` = 新建；同一道具可引用多个角色。
   * - 传 `relationBizId` = 修改这条引用（source 仍是 `propBizId` 指向的道具；
   *   角色 / face·body / 理由都可以改）。
   * - 校验：source 必须是存在的道具、target 必须是存在的角色、usage 只 face / body、
   *   不得自引用 / 同一道具重复引用同一角色 / 形成环；写事务 + change_log。
   * - 关系不是状态：**不走** `transition()`，也不恢复已删除的锚点实体。
   */
  'asset.upsertReference': {
    req: {
      root: string
      /** source：道具 */
      propBizId: string
      /** target：角色 */
      characterBizId: string
      usage: AssetReferenceUsage
      /** 引用理由（关系表 description）；空串 = 清空 */
      description?: string
      /** 传了就更新这条；不传 = 新建 */
      relationBizId?: string
    }
    res: AssetReferenceUpsertResult
  }
  /** 按 relationBizId 删除一条道具引用（逻辑删除，写 change_log；不动图片 / 任务） */
  'asset.removeReference': {
    req: { root: string; relationBizId: string }
    res: AssetReferenceRemoveResult
  }

  // ---------- 角色音色参考（功能设计 6.5） ----------

  /**
   * 主进程弹单文件框（.wav / .mp3 / .m4a）→ 复制到 `media/audio/`（不移动）→
   * 建 media_file（source_type='imported'）→ upsert 该角色的音色参考。
   * 替换时旧文件保留。非音频文件抛错拒绝。
   */
  'voice.import': {
    req: { root: string; characterBizId: string }
    res: { canceled: true } | (VoiceReferenceDetail & { canceled: false })
  }
  /** 移除该角色的音色参考记录；**不删音频文件** */
  'voice.remove': {
    req: { root: string; characterBizId: string }
    res: { removed: boolean }
  }
  /**
   * 设置 / 修改角色音色**描述**（默认值来源；参考样本走 voice.import）。
   * 描述写 `doc_character.voice_profile_json`，与样本引用分开；传空 = 清掉描述。
   */
  'voice.setProfile': {
    req: { root: string; characterBizId: string; description: string | null }
    res: VoiceProfile | null
  }

  // ---------- 分镜工作台 v1 ----------

  /** 镜头列表（按集筛）；带关联角色/场景摘要与待审核数、默认图 */
  'workbench.listShots': {
    req: { root: string; episodeBizId?: string }
    res: WorkbenchShotRow[]
  }
  /** 单个镜头的资料 + 关联角色/场景/道具 + 提示词 + 图片版本 */
  'workbench.shotDetail': {
    req: { root: string; shotBizId: string }
    res: WorkbenchShotDetail
  }
  /**
   * 建 image 任务（请求快照含镜头 / 资产引用 / 实际使用的资产图片版本 / prompt/size/n）
   * 并立即 runOnce 一轮。
   */
  'workbench.generateImage': {
    req: {
      root: string
      shotBizId: string
      prompt: string
      providerId?: string
      modelId?: string
      size?: string
      n?: number
      /** 用户在资产引用卡里显式选的图片版本（B-02 / B-03）；不传 = 按默认并记录实际版本 */
      assetRefs?: WorkbenchAssetRefPick[]
    }
    res: WorkbenchGenerateResult
  }
  /**
   * 建 video 任务：输入必须是该镜头的 adopted/pending 图片版本。
   * 请求快照记下具体版本号；结果下载后写 doc_media_usage(target_type='job')。
   */
  'workbench.generateVideo': {
    req: {
      root: string
      shotBizId: string
      inputMediaVersionBizId: string
      prompt: string
      providerId?: string
      modelId?: string
      duration?: number
      aspectRatio?: string
    }
    res: WorkbenchGenerateResult
  }
  /** 这一镜的视频版本（含 relPath / review_status / 输入图片版本号） */
  'workbench.listVideos': {
    req: { root: string; shotBizId: string }
    res: WorkbenchVideoRow[]
  }

  // ---------- UI-08 分镜工作台 v2 ----------

  /** 分集 → 场次 → 镜头 三级结构（默认过滤逻辑删除） */
  'workbench.tree': {
    req: { root: string; episodeBizId?: string }
    res: WorkbenchTree
  }
  'workbench.createEpisode': {
    req: { root: string; title?: string; episodeNumber?: number }
    res: { episodeBizId: string }
  }
  'workbench.createScene': {
    req: { root: string; episodeBizId: string; name?: string; sceneNumber?: number }
    res: { sceneOccurrenceBizId: string }
  }
  'workbench.createShot': {
    req: { root: string; episodeBizId: string; sceneOccurrenceBizId: string; shotNumber?: number }
    res: { shotBizId: string; shotNumber: number }
  }
  'workbench.renameEpisode': {
    req: { root: string; episodeBizId: string; title: string }
    res: { updated: true }
  }
  'workbench.renameScene': {
    req: { root: string; sceneOccurrenceBizId: string; name: string }
    res: { updated: true }
  }
  'workbench.renameShot': {
    req: { root: string; shotBizId: string; shotNumber: number }
    res: WorkbenchShotSaved
  }
  'workbench.reorderEpisode': {
    req: { root: string; episodeBizId: string; direction: 'up' | 'down' }
    res: { updated: true }
  }
  'workbench.reorderScene': {
    req: { root: string; sceneOccurrenceBizId: string; direction: 'up' | 'down' }
    res: { updated: true }
  }
  /** 镜头在同场次内重排（拖拽或上移/下移后调用） */
  'workbench.reorderShot': {
    req: { root: string; shotBizId: string; targetShotBizId?: string; direction?: 'up' | 'down' }
    res: { updated: true }
  }
  'workbench.moveShot': {
    req: { root: string; shotBizId: string; sceneOccurrenceBizId: string }
    res: { updated: true }
  }
  'workbench.moveScene': {
    req: { root: string; sceneOccurrenceBizId: string; episodeBizId: string }
    res: { updated: true }
  }
  'workbench.copyShot': {
    req: { root: string; shotBizId: string }
    res: { shotBizId: string; shotNumber: number }
  }
  'workbench.deleteShot': {
    req: { root: string; shotBizId: string }
    res: WorkbenchDeleteInfo
  }
  'workbench.deleteScene': {
    req: { root: string; sceneOccurrenceBizId: string }
    res: WorkbenchDeleteInfo
  }
  'workbench.deleteEpisode': {
    req: { root: string; episodeBizId: string }
    res: WorkbenchDeleteInfo
  }
  /** 镜头字段自动保存（只更新资料，不触发重新生成） */
  'workbench.updateShot': {
    req: { root: string; shotBizId: string; fields: WorkbenchShotFields; expectedUpdatedAt?: number }
    res: WorkbenchShotSaved
  }
  /** 设为当前使用图片：前提是这一镜已采用图片 */
  'workbench.setCurrentUse': {
    req: { root: string; shotBizId: string; versionBizId: string }
    res: { currentUseMediaVersionBizId: string | null }
  }
  'workbench.clearCurrentUse': {
    req: { root: string; shotBizId: string }
    res: { currentUseMediaVersionBizId: null }
  }
  /** 撤销采用：adopted → candidate；不删文件 */
  'workbench.unadoptImage': {
    req: { root: string; versionBizId: string }
    res: AssetVersionChange
  }
    /** 删除图片：被历史任务引用时拒绝（逻辑删除也不行） */
    'workbench.deleteImage': {
      req: { root: string; versionBizId: string }
      res: AssetVersionChange
    }
    /** 删除镜头视频（逻辑删除）：外部导入与已保存的生成结果共用；文件与任务历史保留 */
    'workbench.deleteVideo': {
      req: { root: string; versionBizId: string }
      res: AssetVersionChange
    }
  /** 资产引用：角色 / 场景 / 道具 */
  'workbench.addRef': {
    req: { root: string; shotBizId: string; kind: AssetType; assetBizId: string }
    res: { added: true }
  }
  'workbench.removeRef': {
    req: { root: string; shotBizId: string; kind: AssetType; assetBizId: string }
    res: { removed: true }
  }
  /**
   * 导入镜头参考素材（临时参考）：主进程弹图片框（或直接给 files），
   * 复制到 `media/refs/`、只建 `doc_media_file` + `doc_shot_ref`，**不建资产版本**。
   */
  'workbench.importTempRef': {
    req: { root: string; shotBizId: string; files?: string[] }
    res: { canceled: true } | {
      canceled: false
      imported: number
      skipped: number
      rejected: { file: string; reason: string }[]
      refs: WorkbenchShotRef[]
    }
  }
  /** 从其他镜头的「已采用图片」加入本镜头参考素材（只引用，不复制、不建版本） */
  'workbench.addShotRef': {
    req: { root: string; shotBizId: string; sourceVersionBizId: string }
    res: { added: true; ref: WorkbenchShotRef }
  }
  /** 移除镜头参考素材（逻辑移除；文件保留，历史任务快照不受影响） */
  'workbench.removeShotRef': {
    req: { root: string; shotBizId: string; refBizId: string }
    res: { removed: true }
  }
  /** 导入分镜：选文件 → 解析 → 校验 → 预览（原始文件已复制保留） */
  'workbench.importPreview': {
    req: {
      root: string
      episodeBizId?: string
      sceneOccurrenceBizId?: string
      /** 测试 / 非交互调用直接传路径；界面不传，由主进程弹文件框 */
      filePaths?: string[]
    }
    res: WorkbenchImportPreview | { canceled: true }
  }
  /** 确认导入：只写 new；conflict 默认跳过，mode=overwrite 才更新 */
  'workbench.importCommit': {
    req: { root: string; batchId: string; mode?: 'skip' | 'overwrite' }
    res: WorkbenchImportReport
  }

  // ---------- UI-09 视频生成工作区 ----------

  /**
   * 提交视频生成任务（UI-09 §9）。
   *
   * 提交前校验 11 项（界面设计讨论10.txt:627-641）：项目 / 镜头 / 输入图片版本 /
   * 文件可读 / 已采用 / 模型已配置 / 模型可用 / 提示词 / 参数符合能力 /
   * 额外参考图有效 / API 配置有效。
   * 任一不满足**明确报错且不建任务**；相同参数重复提交由幂等键收敛到同一条任务。
   */
  'videoGen.generate': {
    req: {
      root: string
      context: {
        shotBizId: string
        mediaVersionBizId: string
        /** UI-08 资产引用卡里显式选的图片版本（B-02）；不传 = 按默认 */
        assetRefs?: WorkbenchAssetRefPick[]
      }
      prompt: string
      model: { providerId: string; modelId: string }
      duration?: number
      aspectRatio?: string
      resolution?: string
      /** 高级参数：只有能力矩阵登记过的键才允许（当前未登记 → 传了会被拒） */
      advanced?: Record<string, unknown>
      /**
       * 额外参考图：具体媒体版本（任意镜头已采用图）或镜头参考素材（临时参考），
       * 最多 4 张且模型须支持多参考图。
       */
      referenceImages?: VideoReferenceInput[]
      /** 尾帧图片：只有模型能力 firstLastFrame=true 才允许（V1 验收清单 F） */
      lastFrame?: VideoReferenceInput
    }
    res: VideoGenGenerateResult
  }
  /**
   * 保存到当前镜头（E-15 / R-026）：生成结果先只是一份文件，点这里才建
   * `pending_review` 视频版本；保存不采用、不设默认，同一条结果重复保存幂等。
   * **采用 / 暂不采用 / 删除都不再隐式建版本**，未保存时明确报 `resultNotSaved`。
   */
  'videoGen.saveResult': {
    req: { root: string; resultBizId: string }
    res: MediaSaveResult
  }
  /** 确认采用：只改审核状态（pending_review → adopted），不建版本（R-027 / R-029 / E-15） */
  'videoGen.adoptResult': {
    req: { root: string; resultBizId: string }
    res: VideoGenReviewOutcome
  }
  /** 暂不采用：只改审核状态（→ rejected），保留文件与任务；未保存时 `resultNotSaved` */
  'videoGen.rejectResult': {
    req: { root: string; resultBizId: string }
    res: VideoGenReviewOutcome
  }
  /** 删除结果：只逻辑删除已保存的版本（文件与任务历史保留）；未保存时 `resultNotSaved` */
  'videoGen.deleteResult': {
    req: { root: string; resultBizId: string }
    res: VideoGenReviewOutcome
  }
  /** 下载失败后重新下载；不重新生成、不重新提交 */
  'videoGen.redownload': {
    req: { root: string; jobBizId: string }
    res: VideoGenRedownloadOutcome
  }
  /**
   * 9.6 外部视频导入：主进程弹多选文件框（mp4 / mov），复制到
   * `media/videos/imported/VID_000001.ext`（不移动原文件）。
   * 默认建「待审核」视频版本；adoptDirectly=true 时直接采用（仍不设默认）。
   * files 由 Main 弹框后传入（测试可直接给路径）。
   */
  'videoImport.import': {
    req: {
      root: string
      episodeBizId: string
      shotBizId: string
      files?: string[]
      adoptDirectly?: boolean
    }
    res: { canceled: true } | (VideoImportResult & { canceled: false })
  }

  // ---------- UI-07 图片生成工作区 ----------

  /**
   * UI-07 提交图片任务（R-006：生成参数与任务管理归本页）。
   *
   * 提交前校验 6 项（UI-07 §11）：资产存在 / 提示词非空 / 模型可用 /
   * API 配置有效 / 参数符合模型能力（R-017）/ 参考图文件可读。
   * 任一不满足**明确报错**，不静默丢参数。
   */
  'assetGen.generateImage': {
    req: {
      root: string
      assetType: AssetType
      assetBizId: string
      prompt: string
      providerId?: string
      modelId?: string
      aspectRatio?: string
      /** 能力矩阵里的尺寸（如 1024x1024）；与 aspectRatio 二选一即可 */
      size?: string
      resolution?: string
      n?: number
      /**
       * B-16 高级参数：**只有该模型能力矩阵登记过的键才接受**，
       * 未登记就传会被明确拒绝（R-017，不静默丢弃）。全部写进任务请求快照。
       */
      negativePrompt?: string
      quality?: string
      seed?: number
      styleStrength?: number
      referenceWeight?: number
      outputFormat?: string
      /**
       * 参考图（B-17）：来源三选一 ——
       *   · versionBizId     当前资产已有图片版本（doc_media_version）
       *   · mediaFileBizId   素材库 / 本地导入的图片文件（doc_media_file）
       * 最多 4 张且受模型能力限制；B-19 的用途只在模型登记时才写入快照。
       */
      referenceImages?: {
        versionBizId?: string
        mediaFileBizId?: string
        purpose?: ReferencePurpose
      }[]
      /** 提示词来源，只进请求快照（历史里看得到从哪来） */
      promptSource?: PromptSource
      /** 目标用途/视图（R-032，B-01）；保存结果时同值写入 doc_media_version.view_kind */
      viewKind?: string
    }
    res: WorkbenchGenerateResult
  }

  /**
   * 批量资产出图（问题 8）：资产工作台多选资产后一次提交。
   *
   * 每个资产 × 每资产张数各建**一条 n=1 任务**（N 个资产 × 每资产 2 张 = 2N 条），
   * 任务快照记 assetType / assetBizId / viewKind / batchGroupId / batchAssetCount /
   * batchCountPerAsset / batchIndex；结果仍按资产归属、仍是临时结果（R-026）。
   * 提示词默认用资产锚点提示词，没有锚点回退资产资料拼装（与 UI-07 同一套解析）。
   */
  'assetGen.generateBatch': {
    req: {
      root: string
      items: AssetBatchGenerateItem[]
      providerId?: string
      modelId?: string
      aspectRatio?: string
      size?: string
      resolution?: string
      negativePrompt?: string
      quality?: string
      seed?: number
      styleStrength?: number
      referenceWeight?: number
      outputFormat?: string
      /** 每资产默认张数（1/2/4）；item.count 优先 */
      count?: number
        /** 默认提示词来源（默认 anchorPrompt；没有锚点提示词回退资产资料） */
        promptSource?: PromptSource
        /** 批次默认参考图；item.referenceImages 优先 */
        referenceImages?: {
          versionBizId?: string
          mediaFileBizId?: string
          purpose?: ReferencePurpose
        }[]
      }
    res: AssetBatchGenerateResult
  }

  /**
   * R-026「保存到当前资产 / 当前镜头」：把一条已下载的任务结果建成媒体版本。
   *
   * 只建候选（图片 candidate / 视频 pending_review），不自动采用、不自动设默认；
   * 同一条结果重复保存幂等（返回同一个版本）。
   */
  'media.saveResult': {
    req: {
      root: string
      resultBizId: string
      assetType: AssetType
      assetBizId: string
      /** 用途/视图（R-032）；不传为空串 */
      viewKind?: string
    }
    res: MediaSaveResult
  }

  // ---------- UI-06 界面八：图片局部优化 ----------

  /**
   * 提交图片局部优化任务（`doc_job.kind = 'image_edit'`）。
   *
   * 校验：基础版本存在且文件可读 / 属于图片 / 模型支持 inpaint /
   *      mask 是合法 PNG / requirement 非空。任一不满足**明确报错，不建任务**。
   * 建任务时把基础版本、基础文件哈希、区域、遮罩哈希、要求、模型参数写进快照；
   * 建完立即 runOnce 一轮。原图与历史版本绝不覆盖（R-035）。
   */
  'imageEdit.create': {
    req: {
      root: string
      /** 基础版本（doc_media_version.biz_id）；资产类型与资产从它推导 */
      baseVersionBizId: string
      /** 遮罩 PNG（裸 base64 或 data URL） */
      maskPngBase64: string
      region: ImageEditRegion
      requirement: string
      providerId?: string
      modelId?: string
      /** 能力矩阵里的尺寸（如 1024x1024） */
      size?: string
    }
    res: WorkbenchGenerateResult
  }

  // ---------- UI-11 素材库（全局页面，跨项目） ----------

  /**
   * 导入素材到指定项目：复制文件 + 登记 `doc_media_file`（来源 imported，lifecycle=active）。
   * 不建业务版本、不关联资产/镜头（默认「未关联」）；同项目内相同 sha256 跳过。
   * files 不传时由 Main 层弹系统文件选择框；web 测试台没有选择框 → canceled。
   */
  'mediaLibrary.import': {
    req: { projectPath: string; files?: string[] }
    res: MediaLibraryImportResult
  }
  /** 从默认列表隐藏（只改 lifecycle=hidden，不删文件、不改业务关系） */
  'mediaLibrary.hide': {
    req: { projectPath: string; fileBizId: string }
    res: MediaLibraryMutationResult
  }
  /** 恢复：hidden / deleted → active（保留原素材 ID 与引用，文件丢失则标缺失） */
  'mediaLibrary.restore': {
    req: { projectPath: string; fileBizId: string }
    res: MediaLibraryMutationResult
  }
  /** 逻辑删除：lifecycle=deleted；有业务引用时拒绝并返回 refCount */
  'mediaLibrary.trash': {
    req: { projectPath: string; fileBizId: string }
    res: MediaLibraryMutationResult
  }
  /** 物理删除：V1 只在无任何引用时允许（文件消失，记录保留为已清理） */
  'mediaLibrary.purge': {
    req: { projectPath: string; fileBizId: string }
    res: MediaLibraryMutationResult
  }
  /** 打开文件所在文件夹（system.openPath；没有注入 opener 返回 ok:false） */
  'mediaLibrary.locate': {
    req: { projectPath: string; fileBizId: string }
    res: MediaLibraryLocateResult
  }
  /**
   * 重新定位缺失文件：必须内容哈希一致（身份是 sha256），类型类别也要一致；
   * 选中文件在工程内 → 更新 rel_path，在工程外 → 复制回登记的 rel_path。
   */
  'mediaLibrary.relink': {
    req: { projectPath: string; fileBizId: string; newPath: string }
    res: MediaLibraryMutationResult
  }
  /**
   * 重命名显示名称（UI-11 §14）：只改 `display_name`，不改物理文件名、
   * 不改 rel_path、不改素材 ID、不改引用关系；写 change_log。
   */
  'mediaLibrary.rename': {
    req: { projectPath: string; fileBizId: string; displayName: string }
    res: MediaLibraryMutationResult
  }
  /** 弹系统多选文件框（导入预览第一步）；web 测试台返回 unsupported */
  'mediaLibrary.pickFiles': {
    req: { title?: string; multi?: boolean }
    res: MediaLibraryPickResult
  }
  /** 导入预览：检查类型 / 大小 / 可读性 / 是否已存在相同文件（不复制、不写库） */
  'mediaLibrary.importCheck': {
    req: { projectPath: string; files: string[] }
    res: MediaLibraryImportCheckResult
  }
  /**
   * 导出素材到用户选择的目标文件夹（UI-11 §16.1）：
   * 保留原始内容、默认原始文件名、同名自动加序号不覆盖。
   * targetDir 不传时由 Main 层弹目录选择框；web 测试台返回 canceled。
   */
  'mediaLibrary.exportFile': {
    req: { projectPath: string; fileBizIds: string[]; targetDir?: string }
    res: MediaLibraryExportResult
  }
  /**
   * 批量导出（U11-01）：跨项目一次选一个目标文件夹，逐项目分组复制。
   * targetDir 不传时由 Main 层弹一次目录选择框；同名不覆盖（追加 (1)）。
   */
  'mediaLibrary.exportBatch': {
    req: { groups: MediaLibraryExportGroup[]; targetDir?: string }
    res: MediaLibraryExportResult
  }
  /**
   * 批量逻辑删除（U11-01 / R-014）：逐条检查引用，有引用的拒绝并放 `refused`，
   * 无引用的进回收站；单条失败不影响其他条目。批量操作前界面必须显示数量。
   */
  'mediaLibrary.trashBatch': {
    req: { items: { projectPath: string; fileBizId: string }[] }
    res: MediaLibraryBatchTrashResult
  }

  // ---------- UI-12 交付中心 ----------

  /**
   * 检查（只读）：按范围 / 内容 / 版本策略算分组、选中项与告警。
   * **不落库、不复制、不改默认版本**。
   */
  'export.plan': {
    req: {
      root: string
      scope: ExportScope
      /** scope=episode 时必填 */
      episodeBizId?: string
      /** scope=shots 时必填 */
      shotBizIds?: string[]
      /** 五类内容勾选，至少一项为 true */
      selection: ExportContent
      versionMode: ExportVersionMode
      /** 文件命名规则（U12-03）；省略 = unified 统一交付命名 */
      namingMode?: ExportNamingMode
      /** 交付包顶层文件夹名称（U12-08）；省略 = 默认名称 */
      folderNames?: Partial<ExportFolderNames>
      /** 项目资料分类型勾选（U12-07）；省略 = 全部类型 */
      projectDocKinds?: ExportProjectDocKind[]
      /** 项目资料导出格式（U12-07）；省略 = csvMarkdown（兼容旧行为） */
      projectDocFormat?: ExportProjectDocFormat
      /** versionMode=manual 时给 versionBizId 列表；必须是 adopted */
      manualVersions?: string[]
      /** 其他媒体：素材库 fileBizId 列表（仅未归属镜头 / 资产的图片 / 视频 / 音频 / 其他） */
      otherMediaIds?: string[]
      /** 交付名称；省略用 `<项目名>_交付_<YYYYMMDD-HHmmss>`；非法字符拒绝 */
      packageName?: string
      /** 选定的父目录；只用于判断是否可写，不创建目录 */
      targetDir?: string
    }
    res: ExportPlan
  }
  /**
   * 执行导出：内部先 plan 再复制 → 写清单 → 写 doc_export / doc_export_item。
   * 单个文件失败不阻断其余；已存在的同名文件不覆盖（追加 -2 / -3）。
   */
  'export.run': {
    req: {
      root: string
      /** 普通导出必填；只重试失败项（retryFailedOnly）时忽略 */
      scope?: ExportScope
      episodeBizId?: string
      shotBizIds?: string[]
      selection?: ExportContent
      versionMode?: ExportVersionMode
      /** 文件命名规则（U12-03）；省略 = unified */
      namingMode?: ExportNamingMode
      /** 交付包顶层文件夹名称（U12-08） */
      folderNames?: Partial<ExportFolderNames>
      /** 项目资料分类型勾选 / 格式（U12-07） */
      projectDocKinds?: ExportProjectDocKind[]
      projectDocFormat?: ExportProjectDocFormat
      manualVersions?: string[]
      otherMediaIds?: string[]
      packageName?: string
      /** 选定的父目录；交付包落在 <targetDir>/<交付名称>/ */
      targetDir?: string
      /**
       * 再次交付：历史记录 ID。配置由界面载入并确认；该参数只表示
       * 「不要覆盖历史交付包」——包目录重名时自动换新目录。
       */
      fromExportId?: number
      /** 只重试失败项：读 fromExportId 的失败明细，在同一交付目录内补齐 */
      retryFailedOnly?: boolean
      /**
       * 续跑中断的交付（U12-02）：按该记录的配置重跑，写回**同一交付目录**；
       * 目标已有同哈希文件跳过、不同则加唯一后缀（不覆盖）。此时其余参数忽略。
       */
      resumeExportId?: number
    }
    res: ExportReport
  }
  /** 交付记录（新→旧） */
  'export.records': {
    req: { root: string }
    res: ExportRecordRow[]
  }
  /** 一条交付记录的明细（版本快照 / 失败原因） */
  'export.recordDetail': {
    req: { root: string; exportId: number }
    res: ExportRecordDetail
  }
  /** 打开交付目录（复用 system.openPath；无 shell 返回 ok=false） */
  'export.openFolder': {
    req: { path: string }
    res: { ok: boolean; error?: string }
  }

  // ---------- 任务执行基础设施 v1 ----------

  /** 先写库（+ 请求快照）再提交；这里只入库，pending 等 runOnce */
  'job.create': {
    req: {
      root: string
      kind: JobKind
      providerId: string
      modelId: string
      episodeBizId?: string
      shotBizId?: string
      request?: Record<string, unknown>
    }
    res: JobRow
  }
  /** 跑一轮：取 pending，按并发提交 → 查询 → 取结果 */
  'job.runOnce': {
    req: { root: string; concurrency?: number }
    res: {
      processed: number
      /** 被暂停服务商（余额不足）挡下、保持 pending 的任务与原因 */
      skippedPaused: { jobBizId: string; reason: string }[]
      /** true = 本轮因应用级队列暂停而没有提交任何 pending（运行中任务照常轮询） */
      queuePaused: boolean
    }
  }
  /**
   * 取消（R-045）：pending / 未提交的 submitting 直接本地取消；
   * queued / generating / unknown 已提交须服务商确认，unknown 不得本地取消。
   */
  'job.cancel': {
    req: { root: string; jobBizId: string }
    res: JobRow
  }
  /** 用户重试（R-045）：只有 failed 允许；**新建任务**，原任务不变；返回新任务 */
  'job.retry': {
    req: { root: string; jobBizId: string }
    res: JobRow
  }
  /** 状态未知裁决：retry = 用户确认服务商未接受 → 回队列；cancel = 放弃（R-028 不自动重提） */
  'job.resolveNeedsConfirm': {
    req: { root: string; jobBizId: string; decision: 'retry' | 'cancel' }
    res: JobRow
  }
  /**
   * 批量建任务：每个镜头 **独立一条** doc_job，单条失败不影响其它。
   * 视频镜头没有已采用图片（或多张但未指定当前使用图）→ 进 skipped(原因)，不发任务。
   * 只入库、不 runOnce —— 提交交给后台轮询，界面不阻塞。
   */
  'job.batchCreate': {
    req: {
      root: string
      kind: JobKind
      shotBizIds: string[]
      providerId?: string
      modelId?: string
      /** 覆盖每个镜头自己的提示词 */
      prompt?: string
      /** 逐镜头覆盖：提示词 / 资产参考 / 模型参数；缺省沿用批次值 */
      shotConfigs?: Record<string, {
        prompt?: string
        assetRefs?: WorkbenchAssetRefPick[]
        providerId?: string
        modelId?: string
        size?: string
        n?: number
        duration?: number
        aspectRatio?: string
      }>
      size?: string
      n?: number
      duration?: number
      aspectRatio?: string
    }
    res: BatchJobResult
  }

  // ---------- UI-10 任务中心（跨项目） ----------

  /** 刷新任务状态：只向服务商查询未完成任务，**绝不重新提交**（UI-10 §4.3） */
  'taskCenter.refresh': {
    req: { projectPath?: string; jobBizIds?: string[] }
    res: TaskCenterRefreshResult
  }
  /**
   * 单条提交（UI-10 §7.9）：只允许 pending，只提交这一条，
   * 不像 `job.runOnce` 那样连带提交其它 pending；失败时任务保持 pending 并返回原因。
   */
  'taskCenter.submitOne': {
    req: { projectPath: string; jobBizId: string }
    res: TaskCenterSubmitOneResult
  }
  /** 失败任务重新提交：从快照建**新任务**，原任务不动（UI-10 §11.2） */
  'taskCenter.retry': {
    req: { projectPath: string; jobBizId: string }
    res: TaskCenterRetryResult
  }
  /**
   * 批量重试失败任务：只处理 failed 且原输入仍有效的条目，逐条 try/catch、互不影响。
   * 不传 projectPath 时按任务号到已登记项目里定位。
   */
  'taskCenter.retryBatch': {
    req: { projectPath?: string; jobBizIds: string[] }
    res: TaskCenterBatchRetryResult
  }
  /** 取消：仅服务商支持且状态可取消；失败保留原状态（UI-10 §12） */
  'taskCenter.cancel': {
    req: { projectPath: string; jobBizId: string }
    res: TaskCenterCancelResult
  }
  /** 重新下载结果：不重新生成、不新增任务（UI-10 §13.3） */
  'taskCenter.redownload': {
    req: { projectPath: string; jobBizId: string }
    res: TaskCenterRedownloadResult
  }
  /**
   * 清理 / 恢复「已完成任务」的展示记录：只改列表显示，不删任务记录（UI-10 §4.2）。
   * 不传 jobBizIds = 清理当前项目（或全部项目）的全部终态任务；hidden:false = 恢复。
   */
  'taskCenter.hideCompleted': {
    req: { projectPath?: string; jobBizIds?: string[]; hidden?: boolean }
    res: TaskCenterHideResult
  }
  /**
   * 暂停后续提交（应用级队列开关，V1 验收清单 G）：
   * pending 不再提交，已提交的运行中任务继续轮询；设置写在应用级 `app-settings.json`。
   */
  'taskCenter.pauseQueue': {
    req: Record<string, never>
    res: QueuePauseState
  }
  /** 恢复队列：pending 重新交给轮询提交 */
  'taskCenter.resumeQueue': {
    req: Record<string, never>
    res: QueuePauseState
  }

  // ---------- 维护（W29） ----------

  /**
   * 对话拆镜：把某一段交给 LLM 拆成镜头行。
   * **不写库** —— 返回方案，人采纳了才落表（FR-2.7 采纳前零污染）。
   */

  // ---------- 资料中心写操作（新增 / 编辑 / 删除） ----------
  /** 新建一条资料：正式 ID 由系统分配（PROJECT_001 / EP001 / CHAR_001 …） */
  'doc.create': {
    req: { root: string; category: DocCategory; fields: Record<string, string> }
    res: DocCreateResult
  }
  /**
   * 改一条资料：只改传了的字段。带 `expectedUpdatedAt` 时先比库里的 updated_at，
   * 不等就抛 `editConflict`（不写库）—— 不允许静默覆盖。
   */
  'doc.update': {
    req: {
      root: string
      category: DocCategory
      bizId: string
      fields: Record<string, string>
      expectedUpdatedAt?: number
    }
    res: DocUpdateResult
  }
  /** 删一条资料：仍被引用时抛 `referenced`（带引用计数），不删图片/视频/历史任务 */
  'doc.delete': {
    req: { root: string; category: DocCategory; bizId: string }
    res: DocDeleteResult
  }
}

// ---------- Query：只读 ----------

export interface QueryMap {
  'system.info': {
    req: Record<string, never>
    res: SystemInfo
  }
  /** 读工程状态，不改任何东西 */
  'project.info': {
    req: { root: string }
    res: ProjectInfo
  }
  /** 项目概况（分集 / 镜头 / 待处理任务 / 素材 / 最近变更） */
  'project.overview': {
    req: { root: string }
    res: ProjectOverview
  }
  /**
   * 引用完整性审计（只读）：扫描 doc_* 之间的孤儿引用。
   * 触发器（迁移 46）只拦新写入；这里是给历史数据和删除后果用的报告，**不修不删**。
   */
  'project.refCheck': {
    req: { root: string }
    res: RefCheckResult
  }
  /**
   * 文件哈希审计（只读）：统计 doc_media_file 里重复的 sha256。
   * **只报告**：唯一约束待裁决，本批不加 UNIQUE。
   */
  'project.hashAudit': {
    req: { root: string }
    res: HashAuditResult
  }
  /** 本机见过的工程（未归档在前，最近打开倒序），附本次系统状态检查结果 */
  'registry.list': {
    req: Record<string, never>
    res: ProjectListItem[]
  }
  /** 我的项目统计：全部 / 最近 7 天打开 / 需要处理（仅系统异常） */
  'registry.stats': {
    req: Record<string, never>
    res: ProjectRegistryStats
  }
  /** 新建项目的默认父目录（实际路径由系统环境解析，不写死） */
  'system.defaultProjectDir': {
    req: Record<string, never>
    res: { path: string }
  }
  /** 素材库：已登记媒体文件（只读） */
  'media.list': {
    req: { root: string }
    res: MediaFileRow[]
  }
  /** UI-11 素材库：跨已登记项目聚合（只读打开各项目库） */
  'mediaLibrary.list': {
    req: MediaLibraryQuery
    res: MediaLibraryListResult
  }
  /** UI-11 素材库详情：文件信息 + 路径存在性 + 引用列表 */
  'mediaLibrary.detail': {
    req: { projectPath: string; fileBizId: string }
    res: MediaLibraryDetail
  }
  /** UI-11 素材库：左侧分类真实数量（§7.3） */
  'mediaLibrary.stats': {
    req: MediaLibraryQuery
    res: MediaLibraryStats
  }
  /** UI-11 素材库：只刷新引用列表（详情内用） */
  'mediaLibrary.references': {
    req: { projectPath: string; fileBizId: string }
    res: MediaLibraryRef[]
  }
  /** 上次打开的项目路径；没有为 null */
  'registry.lastOpened': {
    req: Record<string, never>
    res: { path: string | null }
  }
  /**
   * 启动决策（R-041）：显式 `--project` 优先；否则取注册表里 lastOpened 最新的项目，
   * 用打开前校验（目录 / 库 / 完整性 / 身份）判断能不能直接进入。
   * 只读：不建库、不修复、不删除注册表记录。
   */
  'registry.startup': {
    req: { explicitPath?: string | null }
    res: StartupDecision
  }
  /** 启动时 `--project <路径>` 指定的工程；没指定为 null */
  'system.launchProject': {
    req: Record<string, never>
    res: { root: string | null }
  }
  /** 凭据列表 —— 只有键名与时间，**没有值** */
  'secret.list': {
    req: Record<string, never>
    res: SecretMetaRow[]
  }
  /** 凭据后端是否可用（DPAPI） */
  'secret.backend': {
    req: Record<string, never>
    res: SecretBackendInfo
  }
  /** 图片服务商配置（密钥只回掩码） */
  'provider.get': {
    req: Record<string, never>
    res: ProviderConfigView
  }
  // ---------- 设置：模型与 API（UI-13） ----------
  'providers.list': {
    req: Record<string, never>
    res: ProviderView[]
  }
  'providers.detail': {
    req: { providerId: string }
    res: { provider: ProviderView; models: ModelView[] }
  }
  /** 从服务商拉取模型列表（适配器支持 listModels 时）；不支持时 supported=false */
  'providers.listModels': {
    req: { providerId: string }
    res: ProviderModelListResult
  }
  'models.list': {
    req: { providerId?: string }
    res: ModelView[]
  }
  'providers.defaults': {
    req: Record<string, never>
    res: ProviderDefaultsView
  }
  /** 因余额不足被暂停的服务商（设置页显示「已暂停：服务商 X（余额不足）」） */
  'providers.paused': {
    req: Record<string, never>
    res: PausedProviderView[]
  }
  // ---------- 设置：系统设置（UI-14） ----------
  'settings.get': {
    req: Record<string, never>
    res: AppSettingsView
  }
  'settings.storage': {
    req: Record<string, never>
    res: StorageInfoView
  }
  'settings.logs': {
    req: { level?: LogLevelView; keyword?: string; limit?: number; sinceAt?: number }
    res: LogPageView
  }
  'settings.unfinishedTasks': {
    req: Record<string, never>
    res: UnfinishedTasksSummaryView
  }
  /** UI-15 §21 全局搜索：项目名 / 资料名 / 镜头号 / 素材文件名 / 任务（只读） */
  'search.global': {
    req: { keyword: string; limit?: number }
    res: GlobalSearchResult
  }
  'settings.about': {
    req: Record<string, never>
    res: AboutInfoView
  }
  'backup.list': {
    req: { kind?: BackupKindView; projectPath?: string }
    res: BackupRecordView[]
  }
  'backup.check': {
    req: { path: string }
    res: BackupCheckResultView
  }
  /** U14-01：备份前展示项目名 / 路径 / 预计大小 / 默认包名（只读，不创建目录） */
  'backup.estimate': {
    req: { root: string }
    res: BackupEstimateView
  }
  /** U14-04：列出某个恢复目标留下的诊断目录（只读扫描，不创建、不删除） */
  'backup.restoreDiagnostics': {
    req: { targetDir: string }
    res: RestoreDiagnosticView[]
  }
  'media.thumb': {
    req: { root: string; relPath: string; atSec?: number; width?: number }
    res: { dataUrl: string; kind: string }
  }
  /**
   * 查看原图（按需读取，只读、不写缓存）。路径白名单 / 不逃逸与 media.thumb 相同，
   * 仅图片，单张最大 30MB；超限 / 非图片 / 越权路径返回明确错误。
   */
  'media.original': {
    req: { root: string; relPath: string }
    res: { dataUrl: string; bytes: number }
  }
  /**
   * 素材文件核对：遍历 `doc_media_file`，查 `<root>/<rel_path>` 是否存在且非空。
   * **只报告，不改数据**（启动时与「概况」页共用同一函数）。
   */
  'media.verify': {
    req: { root: string }
    res: MediaVerifyResult
  }
  /** 维护历史 */
  /** 整段视频（data URL，播放用） */
  'media.video': {
    req: { root: string; relPath: string }
    res: { dataUrl: string; bytes: number }
  }
  /** 整段音频（data URL，音色参考试听用） */
  'media.audio': {
    req: { root: string; relPath: string }
    res: { dataUrl: string; bytes: number }
  }
  /** 项目画面定调（缺字段给默认值） */
  'style.get': {
    req: { root: string }
    res: ProjectStyle
  }
  /** 导入记录（新→旧） */
  'docImport.packages': {
    req: { root: string }
    res: DocImportPackageRow[]
  }
  /** 导入记录详情：原始文件、解析摘要、问题、关联资料（UI-05 §12.3） */
  'docImport.packageDetail': {
    req: { root: string; packageId: number }
    res: DocImportPackageDetail
  }
  /**
   * 现有资料的对象类型 / ID / 名称清单（E14-A 5.5 ID_Index），供增量整理指令附加。
   * entries 是结构化索引，text 是由 shared/ai-instructions 排好的可复制文本。
   */
  'guide.projectAppendix': {
    req: { root: string }
    res: { entries: GuideIndexEntry[]; text: string }
  }
  /** 规范包的文件名与大致字数（内存组装，不读盘，供界面展示） */
  'guide.packageContents': {
    req: Record<string, never>
    res: GuidePackageFileInfo[]
  }
  /** UI-05 资料列表：五类资料 + 全部的资料行与真实数量 */
  'doc.center': {
    req: DocUiListReq
    res: DocUiListResult
  }
  /** 资料版本历史（UI-05 §13.3），新→旧 */
  'doc.versions': {
    req: { root: string; category: DocCategory; bizId: string }
    res: DocVersionRow[]
  }
  /** 资料中心列表：按分类读 doc_*（只读） */
  'doc.list': {
    req: { root: string; category: DocCategory; keyword?: string }
    res: { rows: DocListRow[] }
  }
  /** 资料中心详情：按分类 + biz_id 读字段（label 中文，只读） */
  'doc.detail': {
    req: { root: string; category: DocCategory; id: string }
    res: DocDetailResult
  }
  /**
   * 资料详情「相关提示词」：owner_type=category + owner_biz_id=bizId 的 doc_prompt
   * （deleted_at IS NULL，按 id 升序）。category 只接受 character / scene / prop。
   */
  'doc.relatedPrompts': {
    req: { root: string; category: DocRelatedPromptCategory; bizId: string }
    res: DocRelatedPrompt[]
  }
  /** 角色音色参考；没有设置时返回 null（不伪造） */
  'voice.get': {
    req: { root: string; characterBizId: string }
    res: VoiceReferenceDetail | null
  }
  /**
   * 角色音色设定（描述文本 + 可选参考样本）——拆镜阶段的输入之一。
   * 没有任何设定时返回 null；界面显示「未设置」，不编造默认音色。
   */
  'voice.getProfile': {
    req: { root: string; characterBizId: string }
    res: VoiceProfile | null
  }
  /** 解析一个镜头的音色（单镜覆盖优先，否则取角色默认；都没有 -> source=missing） */
  'voice.resolveShot': {
    req: { root: string; shotBizId: string }
    res: ShotVoiceResolved
  }
  /** 任务列表（新→旧）；可按主状态筛 */
  'job.list': {
    req: { root: string; status?: JobStatus }
    res: JobRow[]
  }
  /** 任务详情：含全部 attempt 与结果 */
  'job.get': {
    req: { root: string; jobBizId: string }
    res: JobDetail
  }
  /** 任务状态计数（顶栏角标 + 全局任务面板） */
  'job.summary': {
    req: { root: string }
    res: JobSummary
  }
  /** 双并发池实时占用（FR-5.3；active 为进程内实测值） */
  'job.pools': {
    req: Record<string, never>
    res: JobPoolStatus
  }
  /** UI-10 任务中心：跨项目任务列表（只读；项目打不开时不删除历史） */
  'taskCenter.list': {
    req: TaskCenterQuery
    res: TaskCenterListResult
  }
  /** UI-10 任务中心：五个统计（优先于页面自行用不同 SQL 计算同一指标） */
  'taskCenter.summary': {
    req: TaskCenterQuery
    res: TaskCenterSummary
  }
  /** UI-10 任务中心：任务详情（快照 / 参数 / 结果 / 操作记录，敏感信息脱敏） */
  'taskCenter.detail': {
    req: { projectPath: string; jobBizId: string }
    res: TaskCenterDetail
  }
  /** UI-10 → UI-09：视频任务按快照进入视频生成工作区并定位该任务（U10-01） */
  'taskCenter.videoContext': {
    req: { projectPath: string; jobBizId: string }
    res: TaskCenterVideoContextResult
  }
  /** 应用级队列是否暂停（UI-10 顶部提示与按钮） */
  'taskCenter.queueState': {
    req: Record<string, never>
    res: QueuePauseState
  }
  /** 分集标签（分镜工作台左侧分组 / 中间「当前镜头」用；只读 doc_episode） */
  'workbench.listEpisodes': {
    req: { root: string }
    res: WorkbenchEpisodeRow[]
  }
  /**
   * 「从其他镜头选择参考图」弹窗的数据：全部镜头的已采用图片，
   * 按分集 / 镜头分组由界面完成（本查询只给带标签的平铺列表）。
   */
  'workbench.adoptedImages': {
    req: { root: string; excludeShotBizId?: string }
    res: WorkbenchAdoptedImageRow[]
  }
  /** 删除前置检查：删除弹窗里的图片 / 任务 / 镜头数量 */
  'workbench.deleteInfo': {
    req: { root: string; kind: 'shot' | 'scene' | 'episode'; bizId: string }
    res: WorkbenchDeleteInfo
  }
  /** 视频生成按钮判定：无已采用图片 → enabled=false + 文档原文提示 */
  'workbench.videoEntry': {
    req: { root: string; shotBizId: string }
    res: WorkbenchVideoEntry
  }
  /** 进入 UI-09 前的上下文（校验图片版本 / 已采用 / 文件完整） */
  'workbench.videoContext': {
    req: {
      root: string
      shotBizId: string
      imageVersionBizId: string
      /** 用户在资产引用卡里显式选的图片版本（B-02）；不传 = 按默认 */
      assetRefs?: WorkbenchAssetRefPick[]
    }
    res: WorkbenchVideoContext
  }
  /** 查看生成参数：按版本 rel_path 对回任务快照；导入图返回 null */
  'workbench.imageParams': {
    req: { root: string; versionBizId: string }
    res: WorkbenchImageParams | null
  }

  // ---------- UI-09 视频生成工作区 ----------

  /** 可用视频模型（状态 / 能力摘要只来自适配器登记与配置，R-017） */
  'videoGen.models': {
    req: { root: string }
    res: VideoModelOption[]
  }
  /** 进入 UI-09 的上下文；7 项校验失败时抛错并给明确原因 */
  'videoGen.context': {
    req: {
      root: string
      shotBizId: string
      mediaVersionBizId: string
      /** 用户在 UI-08 资产引用卡里显式选的图片版本；不传 = 按默认 */
      assetRefs?: WorkbenchAssetRefPick[]
    }
    res: VideoGenContext
  }
  /** 这一镜的视频结果（任务状态 / 文件状态 / 审核状态三层分开） */
  'videoGen.results': {
    req: { root: string; shotBizId: string }
    res: VideoGenResultRow[]
  }
  /** 最近 5 条历史任务（默认 5） */
  'videoGen.history': {
    req: { root: string; shotBizId: string; limit?: number; includeJobBizId?: string }
    res: VideoGenHistoryRow[]
  }
  /** 这一镜外部导入的视频（9.6；不含逻辑删除，按导入顺序） */
  'videoImport.list': {
    req: { root: string; shotBizId: string }
    res: ImportedVideoRow[]
  }

  /**
   * UI-07 右栏的图片模型清单：已注册适配器登记的能力（R-017）。
   * 没有可用模型时返回空数组 —— 界面据此显示「尚未配置可用的图片生成服务」。
   */
  'assetGen.models': {
    req: Record<string, never>
    res: ImageModelOption[]
  }

  // ---------- UI-06 界面八：图片局部优化 ----------

  /**
   * 局部优化可用的模型清单 —— **只列支持 inpaint 且可用的模型**。
   * 能力只来自适配器登记（R-017）；清单为空时界面禁用「生成新候选」并说明。
   */
  'imageEdit.models': {
    req: Record<string, never>
    res: ImageModelOption[]
  }
  /** 该资产的局部优化历史（基础版本 / 区域 / 要求 / 结果），按时间倒序 */
  'imageEdit.list': {
    req: { root: string; assetType: AssetType; assetBizId: string }
    res: ImageEditHistoryRow[]
  }
  /**
   * 素材交付中间列表（只读）：全部镜头媒体版本 + 是否默认 / 是否采用 / 视频输入图。
   * 不参与 export.plan 的筛选，只给界面渲染分类与素材行。
   * namingMode 决定 destRelPath 预览的文件名规则（U12-03）。
   */
  'export.materials': {
    req: {
      root: string
      namingMode?: ExportNamingMode
      /** U12-08：文件夹名称改变时预览的 destRelPath 同步变化 */
      folderNames?: Partial<ExportFolderNames>
    }
    res: ExportMaterials
  }
}

// ---------- Event：Main → Renderer ----------

export interface EventMap {
  'system.ready': { at: number }
  'system.log': { level: 'info' | 'warn' | 'error'; message: string }
  /** 队列动过了：界面据此刷新任务与候选，**不轮询** */
  'queue.updated': {
    root: string
    attempted: number
    done: number
    failed: number
    retried: number
    circuitOpen: boolean
  }
  /** 点击系统通知：窗口已聚焦，界面据此打开任务中心对应任务 */
  'notification.task': {
    projectPath: string
    jobBizId: string
  }
  /**
   * 交付复制进度（U12-01）：按真实完成数量推送，界面只据此画进度条与失败明细。
   * 没有事件时界面只能显示「导出中」不确定进度，不伪造百分比。
   */
  'export.progress': ExportProgress
  /**
   * 备份 / 缓存清理进度（U14-02 / U14-14）：按真实阶段与计数推送。
   * 成功结束只发 done，抛错只发 failed；界面最终提示仍以调用返回结果为准。
   */
  'settings.progress': SettingsProgress
}

// ---------- 派生 ----------

export type CommandName = keyof CommandMap
export type QueryName = keyof QueryMap
export type EventName = keyof EventMap

export type CommandReq<K extends CommandName> = CommandMap[K]['req']
export type CommandRes<K extends CommandName> = CommandMap[K]['res']
export type QueryReq<K extends QueryName> = QueryMap[K]['req']
export type QueryRes<K extends QueryName> = QueryMap[K]['res']
export type EventPayload<K extends EventName> = EventMap[K]

/** 所有名字的联合，用于 Main 侧完整性检查 */
export const COMMAND_NAMES = [
  'system.ping',
  'system.pickDirectory',
  'system.openPath',
  'media.openLocation',
  'system.notify',
  'llm.ping',
  'style.save',
  'project.create',
  'project.createInParent',
  'project.maintain',
  'registry.remember',
  'registry.rename',
  'registry.archive',
  'registry.relocate',
  'registry.remove',
  'registry.setCover',
  'registry.clearCover',
  'registry.pickCover',
  'secret.set',
  'secret.remove',
  'provider.save',
  'provider.testConnection',
  'providers.create',
  'providers.update',
  'providers.remove',
  'providers.testConnection',
  'providers.setDefaultModel',
  'providers.resume',
  'models.create',
  'models.update',
  'models.remove',
  'models.verify',
  'settings.save',
  'settings.checkUpdates',
  'storage.cleanCache',
  'backup.createProject',
  'backup.createGlobal',
  'backup.restoreProject',
  'backup.restoreGlobal',
  'backup.cleanupDiagnostics',
  'logs.export',
  'docImport.pickPreview',
  'docImport.preview',
  'docImport.commit',
  'docImport.exportExcel',
  'docImport.pickFiles',
  'docImport.previewFiles',
  'guide.saveTemplate',
  'guide.savePackage',
  'asset.list',
  'asset.detail',
  'asset.create',
  'asset.relatedShots',
  'asset.importImages',
  'asset.importPreview',
  'asset.delete',
  'asset.adopt',
  'asset.adoptBatch',
  'asset.reject',
  'asset.setDefault',
  'asset.clearDefault',
  'asset.upsertReference',
  'asset.removeReference',
  'voice.import',
  'voice.remove',
  'voice.setProfile',
  'workbench.listShots',
  'workbench.shotDetail',
  'workbench.generateImage',
  'workbench.generateVideo',
  'workbench.listVideos',
  'workbench.tree',
  'workbench.createEpisode',
  'workbench.createScene',
  'workbench.createShot',
  'workbench.renameEpisode',
  'workbench.renameScene',
  'workbench.renameShot',
  'workbench.reorderEpisode',
  'workbench.reorderScene',
  'workbench.reorderShot',
  'workbench.moveShot',
  'workbench.moveScene',
  'workbench.copyShot',
  'workbench.deleteShot',
  'workbench.deleteScene',
  'workbench.deleteEpisode',
  'workbench.updateShot',
  'workbench.setCurrentUse',
  'workbench.clearCurrentUse',
    'workbench.unadoptImage',
    'workbench.deleteImage',
    'workbench.deleteVideo',
  'workbench.addRef',
  'workbench.removeRef',
  'workbench.importTempRef',
  'workbench.addShotRef',
  'workbench.removeShotRef',
  'workbench.importPreview',
  'workbench.importCommit',
  'videoGen.generate',
  'videoGen.saveResult',
  'videoGen.adoptResult',
  'videoGen.rejectResult',
  'videoGen.deleteResult',
  'videoGen.redownload',
  'videoImport.import',
  'assetGen.generateImage',
  'assetGen.generateBatch',
  'media.saveResult',
  'mediaLibrary.import',
  'mediaLibrary.hide',
  'mediaLibrary.restore',
  'mediaLibrary.trash',
  'mediaLibrary.purge',
  'mediaLibrary.locate',
  'mediaLibrary.relink',
  'mediaLibrary.rename',
  'mediaLibrary.pickFiles',
  'mediaLibrary.importCheck',
  'mediaLibrary.exportFile',
  'export.plan',
  'export.run',
  'export.records',
  'export.recordDetail',
  'export.openFolder',
  'job.create',
  'job.runOnce',
  'job.cancel',
  'job.retry',
  'job.resolveNeedsConfirm',
  'job.batchCreate',
  'taskCenter.refresh',
  'taskCenter.submitOne',
  'taskCenter.retry',
  'taskCenter.retryBatch',
  'taskCenter.cancel',
  'taskCenter.redownload',
  'taskCenter.hideCompleted',
  'taskCenter.pauseQueue',
  'taskCenter.resumeQueue',
  'doc.create',
  'doc.update',
  'doc.delete',
] as const satisfies readonly CommandName[]
export const QUERY_NAMES = [
  'system.info',
  'system.launchProject',
  'project.info',
  'project.overview',
  'project.refCheck',
  'project.hashAudit',
  'registry.list',
  'registry.stats',
  'registry.lastOpened',
  'registry.startup',
  'system.defaultProjectDir',
  'media.list',
  'mediaLibrary.list',
  'mediaLibrary.detail',
  'mediaLibrary.stats',
  'mediaLibrary.references',
  'secret.list',
  'secret.backend',
  'provider.get',
  'providers.list',
  'providers.detail',
  'providers.listModels',
  'models.list',
  'providers.defaults',
  'providers.paused',
  'settings.get',
  'settings.storage',
  'settings.logs',
  'settings.unfinishedTasks',
  'search.global',
  'settings.about',
  'backup.list',
  'backup.check',
  'backup.estimate',
  'backup.restoreDiagnostics',
  'media.thumb',
  'media.original',
  'media.video',
  'media.audio',
  'style.get',
  'docImport.packages',
  'docImport.packageDetail',
  'guide.projectAppendix',
  'guide.packageContents',
  'doc.center',
  'doc.versions',
  'doc.list',
  'doc.detail',
  'doc.relatedPrompts',
  'voice.get',
  'voice.getProfile',
  'voice.resolveShot',
  'job.list',
  'job.get',
  'job.summary',
  'job.pools',
  'taskCenter.list',
  'taskCenter.summary',
  'taskCenter.detail',
  'taskCenter.videoContext',
  'taskCenter.queueState',
  'workbench.listEpisodes',
  'workbench.deleteInfo',
  'workbench.videoEntry',
  'workbench.videoContext',
  'workbench.adoptedImages',
  'workbench.imageParams',
  'videoGen.models',
  'videoGen.context',
  'videoGen.results',
  'videoGen.history',
  'videoImport.list',
  'assetGen.models',
  'export.materials',
] as const satisfies readonly QueryName[]
export const EVENT_NAMES = [
  'system.ready',
  'system.log',
  'queue.updated',
  'notification.task',
  'export.progress',
  'settings.progress',
] as const satisfies readonly EventName[]

// ---------- 通道名 ----------

export const CHANNEL = {
  /** 单一 invoke 通道，按 {kind,name} 分发 —— 避免每加一个 API 加一个 ipcMain.handle */
  invoke: 'ipc:invoke',
  /** 单一事件通道 */
  event: 'ipc:event',
  /** A-04：Renderer → Main 单向同步未保存编辑状态（不经过 invoke，关闭握手立即可读） */
  unsaved: 'ipc:unsaved',
} as const

// ---------- 线上报文 ----------

export type InvokeRequest =
  | { kind: 'cmd'; name: CommandName; payload: unknown }
  | { kind: 'query'; name: QueryName; payload: unknown }

export type InvokeResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: { message: string; code?: string } }

export interface EventMessage {
  name: EventName
  payload: unknown
}

// ---------- Renderer 侧 window.api 的形状 ----------

export interface WorkbenchApi {
  cmd<K extends CommandName>(name: K, payload: CommandReq<K>): Promise<CommandRes<K>>
  query<K extends QueryName>(name: K, payload?: QueryReq<K>): Promise<QueryRes<K>>
  /** 订阅事件，返回取消函数 */
  on(listener: (msg: EventMessage) => void): () => void
  /**
   * A-04：把当前未保存编辑汇总同步给主进程（只读前端状态，不落盘）。
   * 浏览器测试台里为空实现；Electron 里走 preload 单向 IPC。
   */
  unsaved: {
    report(snapshot: UnsavedStateSnapshot): void
  }
  /**
   * 拖拽文件的绝对路径（Electron `webUtils.getPathForFile`）。
   * Renderer 不碰 fs，只能向 Main 问路径；取不到（浏览器 / 非本地文件）返回 null。
   */
  files: {
    pathForFile(file: File): string | null
  }
}
