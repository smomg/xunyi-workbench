/**
 * UI-10 任务中心（全局页面）—— 跨项目任务聚合与操作。
 *
 * 边界（R-012 / R-013 / R-028 / R-004）：
 *   - 任务记录在各自 `project.db` 的 `doc_job*`；任务中心只**只读聚合**，不建第二套任务库；
 *   - 状态只能经 `jobs/store.updateJob` 改（R-028 流转表），本模块不直接 UPDATE status；
 *   - 任务状态与文件状态分开（R-004）：任务 succeeded 时结果仍可能 download_failed；
 *   - 刷新只查询、绝不重新提交；重试建**新任务**、原任务不动；取消失败保留原状态；
 *   - 清理已完成展示记录只影响列表，不删任务（R-013）。
 *
 * 项目打不开时的取舍：任务数据只存在于项目库，库都读不到就没有可展示的历史行；
 * 此时项目仍进入筛选下拉，并记录进 `unavailableProjects`（界面提示「所属项目当前不可访问」）。
 * 库能打开但工程主表缺失时，任务行照常展示并标 `projectUnavailable`。
 */

import { DatabaseSync } from 'node:sqlite'
import { existsSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import type {
  AssetType,
  FileStatus,
  JobAttemptRow,
  JobKind,
  JobResultRow,
  JobRow,
  JobStatus,
  TaskCenterBatchRetryResult,
  TaskCenterCancelResult,
  TaskCenterDetail,
  TaskCenterHideResult,
  TaskCenterListResult,
  TaskCenterParam,
  TaskCenterProjectOption,
  TaskCenterQuery,
  TaskCenterBatchInfo,
  TaskCenterRedownloadResult,
  TaskCenterRefreshResult,
  TaskCenterResultRow,
  TaskCenterRetryResult,
  TaskCenterRow,
  TaskCenterSubmitOneResult,
  TaskCenterSummary,
  TaskCenterVideoContextResult,
} from '@shared/ipc-contract'
import { FILE_STATUS_LABEL } from '../../shared/status.ts'
import { FILES } from '../project/layout.ts'
import { getAppState, listProjects, setAppState } from '../registry/store.ts'
import {
  addAttempt,
  getJob,
  getJobRow,
  JobError,
  listResults,
  markResultFailed,
} from '../jobs/store.ts'
import { continueJobById, submitPendingJob } from '../jobs/worker.ts'
import { ensureJobLoop } from '../jobs/loop.ts'
import { getProvider, hasProvider, listProviders } from '../providers/registry.ts'
import { retryAsNewJob } from '../jobs/retry.ts'
import { cancelJob } from '../jobs/cancel.ts'
import { downloadJobResults } from '../jobs/result-download.ts'
import { episodeLabel, sceneLabel, shotLabel } from './tree.ts'
import { videoContext } from './images.ts'
import {
  cachedProjectOf,
  writeProjectSnapshots,
  type CachedTaskJob,
  type TaskSnapshotDraft,
  type TaskSnapshotStore,
} from './task-snapshot.ts'
import mainI18n from '../i18n.ts'

/** 任务中心自己的错误类型（code 与消息一起给界面） */
export class TaskCenterError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'TaskCenterError'
    this.code = code
  }
}

const HIDDEN_KEY = 'taskCenter.hiddenCompleted'
const TERMINAL_HIDDEN: readonly JobStatus[] = ['succeeded', 'cancelled']
const CANCELABLE: readonly JobStatus[] = ['queued', 'generating']

const JOB_COLUMNS = `id, biz_id, kind, status, phase, provider_id, model_id,
  episode_biz_id, shot_biz_id, request_json, provider_job_id,
  error_code, error_type, error_message, retryable,
  submitted_at, finished_at, created_at, updated_at`

interface RawJob {
  id: number
  biz_id: string
  kind: string
  status: string
  phase: string
  provider_id: string
  model_id: string
  episode_biz_id: string | null
  shot_biz_id: string | null
  request_json: string | null
  provider_job_id: string | null
  error_code: string | null
  error_type: string | null
  error_message: string | null
  retryable: number
  submitted_at: number | null
  finished_at: number | null
  created_at: number
  updated_at: number
}

interface RawResult {
  id: number
  biz_id: string
  job_id: number
  media_type: string
  result_url: string | null
  local_path: string | null
  file_status: string
  width: number | null
  height: number | null
  duration: number | null
  meta_json: string | null
}

interface ShotLite {
  shotNumber: number
  episodeBizId: string
  sceneOccurrenceBizId: string | null
  description: string | null
}

interface OccurrenceLite {
  sceneNumber: number | null
  sceneBizId: string | null
}

interface ProjectBundle {
  path: string
  name: string
  /** 工程有效（目录 + project.db + project 主表都在） */
  valid: boolean
  /** 库能打开（能读 doc_job） */
  readable: boolean
  error: string | null
  jobs: Array<RawJob & { request: Record<string, unknown> | null }>
  results: Map<number, RawResult[]>
  shots: Map<string, ShotLite>
  episodes: Map<string, number>
  occurrences: Map<string, OccurrenceLite>
  scenes: Map<string, string>
  characters: Map<string, string>
  props: Map<string, string>
}

// ---------- 基础工具 ----------

function parseJson(text: string | null): Record<string, unknown> | null {
  if (!text) return null
  try {
    const v = JSON.parse(text) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function projectKey(path: string): string {
  const abs0 = resolve(path)
  return process.platform === 'win32' ? abs0.toLowerCase() : abs0
}

function hiddenIdentity(path: string, jobBizId: string): string {
  return `${projectKey(path)}\u0000${jobBizId}`
}

function readHiddenKeys(): Set<string> {
  try {
    const raw = getAppState(HIDDEN_KEY)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((v): v is string => typeof v === 'string'))
  } catch {
    // 展示偏好坏了不能挡住任务列表；当作没清理过
    return new Set()
  }
}

function writeHiddenKeys(keys: Set<string>): void {
  try {
    setAppState(HIDDEN_KEY, keys.size > 0 ? JSON.stringify([...keys].slice(-5000)) : null)
  } catch {
    // 写不了偏好也不影响业务，只是下次还得清理
  }
}

/** U10-03 快照缓存的存储适配（app_state；测试可注入内存实现） */
const snapshotStore: TaskSnapshotStore = {
  get(key) { return getAppState(key) },
  set(key, value) { setAppState(key, value) },
}

/** 敏感信息脱敏（UI-10 §8.8 / §17.4）：API Key、Bearer、常见 token 一律不原样展示 */
export function scrubSensitive(text: string | null | undefined): string | null {
  if (!text) return null
  return String(text)
    .replace(/\b(sk|pk|ak)-[A-Za-z0-9_-]{8,}/g, '$1-***')
    .replace(/(api[_-]?key|access[_-]?token|authorization|secret)\s*[:=]\s*[^\s,;]+/gi, '$1=***')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***')
}

function statusLabelOf(status: JobStatus): string {
  const key = `mainWorkbenchCore.jobStatus.${status}`
  return mainI18n.exists(key) ? (mainI18n.t(key as never) as string) : String(status)
}

function fileStatusOf(raw: string): FileStatus {
  return Object.prototype.hasOwnProperty.call(FILE_STATUS_LABEL, raw) ? (raw as FileStatus) : 'not_downloaded'
}

function fileStatusLabelOf(status: FileStatus): string {
  const key = `mainWorkbenchCore.fileStatus.${status}`
  return mainI18n.exists(key) ? (mainI18n.t(key as never) as string) : status
}

function providerNameOf(providerId: string): string {
  try {
    return listProviders().find((p) => p.providerId === providerId)?.name ?? providerId
  } catch {
    return providerId
  }
}

function cancelableOf(providerId: string, status: JobStatus): boolean {
  if (!CANCELABLE.includes(status)) return false
  if (!hasProvider(providerId)) return false
  try {
    return getProvider(providerId).getProviderInfo().taskCapability.cancel === true
  } catch {
    return false
  }
}

function emptyBundle(path: string, name: string, error: string | null): ProjectBundle {
  return {
    path,
    name,
    valid: false,
    readable: false,
    error,
    jobs: [],
    results: new Map(),
    shots: new Map(),
    episodes: new Map(),
    occurrences: new Map(),
    scenes: new Map(),
    characters: new Map(),
    props: new Map(),
  }
}

function rowsOf<T>(fn: () => T[]): T[] {
  try {
    return fn()
  } catch {
    // 旧库可能缺表；缺表 = 这类信息暂不可用，不让整个列表失败
    return []
  }
}

/** 只读打开项目库；打不开返回 null（不创建、不迁移、不写任何东西） */
function openProjectReadOnly(path: string): DatabaseSync | null {
  const dbPath = join(path, FILES.db)
  if (!existsSync(dbPath)) return null
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 5000')
    return db
  } catch {
    return null
  }
}

function loadProject(path: string, name: string): ProjectBundle {
  try {
    if (!path || !existsSync(path) || !statSync(path).isDirectory()) {
      return emptyBundle(
        path,
        name || basename(path),
        mainI18n.t('mainWorkbenchCore.taskCenter.loadErrorDirMissing'),
      )
    }
  } catch {
    return emptyBundle(
      path,
      name || basename(path),
      mainI18n.t('mainWorkbenchCore.taskCenter.loadErrorDirInaccessible'),
    )
  }
  const db = openProjectReadOnly(path)
  if (!db) {
    return emptyBundle(
      path,
      name || basename(path),
      mainI18n.t('mainWorkbenchCore.taskCenter.loadErrorDbCannotOpen'),
    )
  }

  try {
    let valid = false
    let projectName = ''
    try {
      const hit = db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'project'`)
        .get() as { name?: string } | undefined
      valid = hit?.name === 'project'
      const info = db
        .prepare(`SELECT name FROM doc_project_info WHERE id = 1`)
        .get() as { name?: string } | undefined
      projectName = String(info?.name ?? '').trim()
    } catch {
      valid = false
    }

    const jobs = rowsOf(() =>
      db.prepare(`SELECT ${JOB_COLUMNS} FROM doc_job ORDER BY created_at DESC, id DESC`).all() as unknown as RawJob[],
    ).map((r) => ({ ...r, request: parseJson(r.request_json) }))

    const results = new Map<number, RawResult[]>()
    for (const r of rowsOf(() =>
      db.prepare(
        `SELECT id, biz_id, job_id, media_type, result_url, local_path, file_status,
                width, height, duration, meta_json
         FROM doc_job_result ORDER BY id`,
      ).all() as unknown as RawResult[],
    )) {
      const list = results.get(Number(r.job_id)) ?? []
      list.push(r)
      results.set(Number(r.job_id), list)
    }

    const shots = new Map<string, ShotLite>()
    for (const r of rowsOf(() =>
      db.prepare(
        `SELECT biz_id, shot_number, episode_biz_id, scene_occurrence_biz_id, shot_description
         FROM doc_shot`,
      ).all() as Record<string, unknown>[],
    )) {
      shots.set(String(r.biz_id), {
        shotNumber: Number(r.shot_number ?? 0),
        episodeBizId: String(r.episode_biz_id ?? ''),
        sceneOccurrenceBizId: r.scene_occurrence_biz_id === null ? null : String(r.scene_occurrence_biz_id),
        description: r.shot_description === null ? null : String(r.shot_description),
      })
    }

    const episodes = new Map<string, number>()
    for (const r of rowsOf(() =>
      db.prepare(`SELECT biz_id, episode_number FROM doc_episode`).all() as Record<string, unknown>[],
    )) {
      episodes.set(String(r.biz_id), Number(r.episode_number ?? 0))
    }

    const occurrences = new Map<string, OccurrenceLite>()
    for (const r of rowsOf(() =>
      db.prepare(`SELECT biz_id, scene_number, scene_biz_id FROM doc_scene_occurrence`).all() as Record<string, unknown>[],
    )) {
      occurrences.set(String(r.biz_id), {
        sceneNumber: r.scene_number === null ? null : Number(r.scene_number),
        sceneBizId: r.scene_biz_id === null ? null : String(r.scene_biz_id),
      })
    }

    const scenes = new Map<string, string>()
    for (const r of rowsOf(() =>
      db.prepare(`SELECT biz_id, name FROM doc_scene`).all() as Record<string, unknown>[],
    )) {
      scenes.set(String(r.biz_id), String(r.name ?? ''))
    }

    const characters = new Map<string, string>()
    for (const r of rowsOf(() =>
      db.prepare(`SELECT biz_id, name FROM doc_character`).all() as Record<string, unknown>[],
    )) {
      characters.set(String(r.biz_id), String(r.name ?? ''))
    }

    const props = new Map<string, string>()
    for (const r of rowsOf(() =>
      db.prepare(`SELECT biz_id, name FROM doc_prop`).all() as Record<string, unknown>[],
    )) {
      props.set(String(r.biz_id), String(r.name ?? ''))
    }

    return {
      path,
      name: name || projectName || basename(path),
      valid,
      readable: true,
      error: valid
        ? null
        : mainI18n.t('mainWorkbenchCore.taskCenter.loadErrorProjectTableMissing'),
      jobs,
      results,
      shots,
      episodes,
      occurrences,
      scenes,
      characters,
      props,
    }
  } finally {
    try {
      db.close()
    } catch {
      /* 已关闭 */
    }
  }
}

// ---------- 行映射 ----------

function assetNameOf(bundle: ProjectBundle, type: string, bizId: string): string | null {
  if (type === 'character') return bundle.characters.get(bizId) ?? null
  if (type === 'prop') return bundle.props.get(bizId) ?? null
  if (type === 'scene') return bundle.scenes.get(bizId) ?? null
  return null
}

function shotNumberOf(bundle: ProjectBundle, raw: RawJob, request: Record<string, unknown> | null): {
  shot: ShotLite | null
  shotNumber: number | null
  episodeNumber: number | null
  sceneNumber: number | null
  sceneName: string | null
} {
  const shot = raw.shot_biz_id ? bundle.shots.get(String(raw.shot_biz_id)) ?? null : null
  let shotNumber = shot?.shotNumber ?? null
  let episodeNumber = shot ? bundle.episodes.get(shot.episodeBizId) ?? null : null
  let sceneNumber: number | null = null
  let sceneName: string | null = null

  const snapshotShot = request?.shot
  if (snapshotShot && typeof snapshotShot === 'object' && !Array.isArray(snapshotShot)) {
    const s = snapshotShot as Record<string, unknown>
    if (shotNumber === null && typeof s.shotNumber === 'number') shotNumber = s.shotNumber
  }

  const occurrenceId = shot?.sceneOccurrenceBizId ?? null
  if (occurrenceId) {
    const occ = bundle.occurrences.get(occurrenceId) ?? null
    sceneNumber = occ?.sceneNumber ?? null
    const sceneId = occ?.sceneBizId ?? null
    sceneName = sceneId ? bundle.scenes.get(sceneId) ?? null : null
  }
  if (episodeNumber === null && raw.episode_biz_id) {
    episodeNumber = bundle.episodes.get(String(raw.episode_biz_id)) ?? null
  }
  return { shot, shotNumber, episodeNumber, sceneNumber, sceneName }
}

function contentOf(bundle: ProjectBundle, raw: RawJob, request: Record<string, unknown> | null): TaskCenterRow['content'] {
  const assetTypeRaw = typeof request?.assetType === 'string' ? request.assetType : ''
  const assetType: AssetType | null =
    assetTypeRaw === 'character' || assetTypeRaw === 'scene' || assetTypeRaw === 'prop' || assetTypeRaw === 'shot'
      ? assetTypeRaw
      : null
  const assetBizId = typeof request?.assetBizId === 'string' && request.assetBizId.trim()
    ? request.assetBizId.trim()
    : raw.shot_biz_id
  const info = shotNumberOf(bundle, raw, request)
  const episode = info.episodeNumber === null ? null : episodeLabel(info.episodeNumber)
  const scene = info.sceneNumber === null ? null : sceneLabel(info.sceneNumber)
  const shot = info.shotNumber === null
    ? null
    : info.episodeNumber === null
      ? `S${String(info.shotNumber).padStart(3, '0')}`
      : shotLabel(info.episodeNumber, info.shotNumber)

  const assetName = assetType && assetType !== 'shot' && assetBizId
    ? assetNameOf(bundle, assetType, assetBizId)
    : null

  let summary = ''
  if (raw.kind === 'video') {
    summary = [episode, scene, shot].filter(Boolean).join(' · ')
  } else if (assetName) {
    summary = assetName
  } else if (shot) {
    summary = shot
  }
  if (!summary) summary = mainI18n.t('mainWorkbenchCore.taskCenter.unlinked')

  return {
    assetType,
    assetBizId: assetBizId ?? null,
    assetName,
    shotBizId: raw.shot_biz_id ?? null,
    shotLabel: shot,
    episodeLabel: episode,
    sceneLabel: scene,
    summary,
  }
}

interface FileAggregate {
  status: FileStatus | null
  summary: string
  hasDownloadFailed: boolean
}

function summarizeFiles(rows: RawResult[]): FileAggregate {
  if (rows.length === 0) return { status: null, summary: '—', hasDownloadFailed: false }
  const counts = new Map<FileStatus, number>()
  for (const r of rows) {
    const s = fileStatusOf(String(r.file_status ?? ''))
    counts.set(s, (counts.get(s) ?? 0) + 1)
  }
  const parts: string[] = []
  const labels: FileStatus[] = [
    'downloaded',
    'downloading',
    'not_downloaded',
    'download_failed',
    'file_missing',
    'file_invalid',
  ]
  for (const key of labels) {
    const n = counts.get(key) ?? 0
    if (n > 0) {
      parts.push(key === 'downloaded'
        ? mainI18n.t('mainWorkbenchCore.taskCenter.fileSummary.downloadedCount', { count: n })
        : mainI18n.t('mainWorkbenchCore.taskCenter.fileSummary.count', {
          label: fileStatusLabelOf(key),
          count: n,
        }))
    }
  }
  // 行上只放一个「最需要处理」的状态；多结果明细在详情里看
  const priority: FileStatus[] = [
    'download_failed',
    'file_missing',
    'file_invalid',
    'downloading',
    'not_downloaded',
    'downloaded',
  ]
  const status = priority.find((s) => (counts.get(s) ?? 0) > 0) ?? null
  return {
    status,
    summary: parts.join(' · '),
    hasDownloadFailed: (counts.get('download_failed') ?? 0) > 0,
  }
}

function requestPrompt(request: Record<string, unknown> | null): string {
  if (!request) return ''
  const direct = typeof request.prompt === 'string' ? request.prompt : ''
  if (direct.trim()) return direct
  const user = typeof request.userPrompt === 'string' ? request.userPrompt : ''
  if (user.trim()) return user
  const snapshot = request.snapshot
  if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)) {
    const p = (snapshot as Record<string, unknown>).userPrompt
    if (typeof p === 'string') return p
  }
  return ''
}

function rowOf(bundle: ProjectBundle, raw: RawJob & { request: Record<string, unknown> | null }): TaskCenterRow {
  const status = raw.status as JobStatus
  const files = summarizeFiles(bundle.results.get(Number(raw.id)) ?? [])
  return {
    jobBizId: String(raw.biz_id),
    type: raw.kind === 'video' ? 'video' : 'image',
    projectPath: bundle.path,
    projectName: bundle.name,
    projectUnavailable: !bundle.valid,
    content: contentOf(bundle, raw, raw.request),
    providerId: String(raw.provider_id),
    providerName: providerNameOf(String(raw.provider_id)),
    modelId: String(raw.model_id),
    modelName: String(raw.model_id),
    status,
    providerJobId: raw.provider_job_id,
    createdAt: Number(raw.created_at),
    updatedAt: Number(raw.updated_at),
    submittedAt: raw.submitted_at === null ? null : Number(raw.submitted_at),
    finishedAt: raw.finished_at === null ? null : Number(raw.finished_at),
    fileStatus: files.status,
    fileSummary: files.summary,
    cancelable: cancelableOf(String(raw.provider_id), status),
    hidden: false,
    batch: batchInfoOf(raw.request),
  }
}

/**
 * 快照里的批次信息（任务层按张拆分时写入）：
 *   batchGroupId / batchAssetIndex / batchAssetCount / batchCountPerAsset / batchIndex。
 * 没有 `batchGroupId` 的旧任务返回 null（不伪造批次）。
 */
function batchInfoOf(request: Record<string, unknown> | null): TaskCenterBatchInfo | null {
  const groupId = typeof request?.batchGroupId === 'string' ? request.batchGroupId.trim() : ''
  if (!groupId) return null
  const numOf = (raw: unknown, fallback: number): number => {
    const n = Number(raw)
    return Number.isFinite(n) && n >= 1 ? n : fallback
  }
  const requested = numOf(request?.requestedCount, 1)
  return {
    groupId,
    assetIndex: numOf(request?.batchAssetIndex, 1),
    assetCount: numOf(request?.batchAssetCount, 1),
    countPerAsset: numOf(request?.batchCountPerAsset, requested),
    index: numOf(request?.batchIndex, 1),
  }
}

// ---------- 搜索 / 筛选 ----------

function haystackOf(bundle: ProjectBundle, row: TaskCenterRow, request: Record<string, unknown> | null): string {
  const info = shotNumberOf(bundle, {
    id: 0, biz_id: row.jobBizId, kind: row.type, status: row.status, phase: 'submit',
    provider_id: row.providerId, model_id: row.modelId, episode_biz_id: null, shot_biz_id: row.content.shotBizId,
    request_json: null, provider_job_id: row.providerJobId, error_code: null, error_type: null,
    error_message: null, retryable: 0, submitted_at: null, finished_at: null,
    created_at: row.createdAt, updated_at: row.updatedAt,
  } as RawJob, request)
  const shotForms = info.shotNumber === null
    ? []
    : [
      info.episodeNumber === null
        ? `S${String(info.shotNumber).padStart(3, '0')}`
        : shotLabel(info.episodeNumber, info.shotNumber),
      `S${String(info.shotNumber).padStart(3, '0')}`,
    ]
  return [
    row.jobBizId,
    row.providerJobId ?? '',
    row.projectName,
    row.content.assetName ?? '',
    row.content.summary,
    ...shotForms,
    requestPrompt(request),
    // 批次号可搜：任务中心用「批次」chip 把整批筛出来（问题 6/8）
    row.batch?.groupId ?? '',
  ]
    .join('\n')
    .toLowerCase()
}

function matchesKeyword(haystack: string, keyword: string): boolean {
  const words = keyword.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return words.every((w) => haystack.includes(w))
}

function withinTime(row: TaskCenterRow, from: number | undefined, to: number | undefined): boolean {
  if (from !== undefined && row.createdAt < from) return false
  if (to !== undefined && row.createdAt > to) return false
  return true
}

interface CollectOptions {
  /** 统计口径不应用状态筛选（点击统计卡后其余数字不归零） */
  applyStatus: boolean
  /** 列表分页；统计不截断 */
  paginate: boolean
}

function collectProjects(query: TaskCenterQuery): { bundles: ProjectBundle[]; options: TaskCenterProjectOption[] } {
  const registered = listProjects()
  const options: TaskCenterProjectOption[] = []
  const bundles: ProjectBundle[] = []
  const wanted = query.projectPath?.trim() ?? ''

  // 下拉始终列出全部已登记项目（筛选成单个项目后仍能切回别的项目）
  const optionBundles = registered.map((p) => loadProject(p.path, p.name))
  for (const bundle of optionBundles) {
    options.push({
      path: bundle.path,
      name: bundle.name,
      available: bundle.readable && bundle.valid,
    })
  }

  if (!wanted) {
    bundles.push(...optionBundles)
    return { bundles, options }
  }

  const hit = optionBundles.find((b) => projectKey(b.path) === projectKey(wanted))
  if (hit) bundles.push(hit)
  else bundles.push(loadProject(wanted, basename(wanted)))
  return { bundles, options }
}

function collect(query: TaskCenterQuery, opts: CollectOptions): {
  rows: TaskCenterRow[]
  total: number
  options: TaskCenterProjectOption[]
  unavailable: string[]
  hiddenCount: number
  hasDownloadFailed: boolean
} {
  const { bundles, options } = collectProjects(query)
  const hidden = readHiddenKeys()
  const keyword = query.keyword?.trim() ?? ''
  const batchGroupId = query.batchGroupId?.trim() ?? ''
  const type = query.type
  const status = query.status
  const rows: TaskCenterRow[] = []
  const unavailable: string[] = []
  let hasDownloadFailed = false
  // 性能优化：同一轮只收集快照草稿，循环结束后一次性写入（快照格式与语义不变）
  const snapshotDrafts: TaskSnapshotDraft[] = []

  for (const bundle of bundles) {
    // U10-03：项目可读时刷新快照；不可读时用上次缓存的榜单行（标 projectUnavailable）
    let rowsForProject: TaskCenterRow[] = []
    if (!bundle.readable) {
      unavailable.push(bundle.path)
      rowsForProject = cachedRowsOf(bundle.path)
      for (const row of rowsForProject) {
        const key = hiddenIdentity(row.projectPath, row.jobBizId)
        if (hidden.has(key)) continue
        if (type && row.type !== type) continue
        if (opts.applyStatus && status && row.status !== status) continue
        if (batchGroupId && row.batch?.groupId !== batchGroupId) continue
        if (!withinTime(row, query.timeFrom, query.timeTo)) continue
        if (keyword && !matchesKeyword(haystackOf(bundle, row, null), keyword)) continue
        if (row.fileStatus === 'download_failed') hasDownloadFailed = true
        rows.push(row)
      }
      continue
    }
    if (!bundle.valid) unavailable.push(bundle.path)
    snapshotDrafts.push(snapshotDraftOf(bundle))
    for (const raw of bundle.jobs) {
      const row = rowOf(bundle, raw)
      const key = hiddenIdentity(bundle.path, row.jobBizId)
      if (hidden.has(key)) {
        row.hidden = true
        continue
      }
      if (type && row.type !== type) continue
      if (opts.applyStatus && status && row.status !== status) continue
      if (batchGroupId && row.batch?.groupId !== batchGroupId) continue
      if (!withinTime(row, query.timeFrom, query.timeTo)) continue
      if (keyword && !matchesKeyword(haystackOf(bundle, row, raw.request), keyword)) continue
      if (row.fileStatus === 'download_failed') hasDownloadFailed = true
      rows.push(row)
    }
  }
  writeProjectSnapshots(snapshotStore, snapshotDrafts)

  // U10-04：排序由界面指定（创建 / 完成时间、状态），默认仍是创建时间倒序
  const sortField = query.sort === 'finishedAt' || query.sort === 'status' ? query.sort : 'createdAt'
  const direction = query.sortOrder === 'asc' ? 1 : -1
  rows.sort((a, b) => {
    let diff = 0
    if (sortField === 'finishedAt') {
      diff = (a.finishedAt ?? 0) - (b.finishedAt ?? 0)
    } else if (sortField === 'status') {
      diff = a.status.localeCompare(b.status)
    } else {
      diff = a.createdAt - b.createdAt
    }
    if (diff === 0) diff = a.createdAt - b.createdAt
    if (diff === 0) diff = a.jobBizId < b.jobBizId ? -1 : a.jobBizId > b.jobBizId ? 1 : 0
    return diff * direction
  })
  const total = rows.length
  if (!opts.paginate) {
    return { rows, total, options, unavailable, hiddenCount: hidden.size, hasDownloadFailed }
  }
  const limitRaw = query.limit === undefined ? 200 : Number(query.limit)
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(1000, Math.floor(limitRaw))) : 200
  const offsetRaw = query.offset === undefined ? 0 : Number(query.offset)
  const offset = Number.isFinite(offsetRaw) ? Math.max(0, Math.floor(offsetRaw)) : 0
  return {
    rows: rows.slice(offset, offset + limit),
    total,
    options,
    unavailable,
    hiddenCount: hidden.size,
    hasDownloadFailed,
  }
}

/** 任务中心列表（跨项目聚合） */
export function listTaskCenter(query: TaskCenterQuery): TaskCenterListResult {
  const r = collect(query, { applyStatus: true, paginate: true })
  return {
    rows: r.rows,
    total: r.total,
    projects: r.options,
    unavailableProjects: r.unavailable,
    hiddenCount: r.hiddenCount,
  }
}

/** 五个统计 + 已取消：同一套筛选（不含状态），不自行拼另一条 SQL 口径 */
export function summaryTaskCenter(query: TaskCenterQuery): TaskCenterSummary {
  const { rows } = collect(query, { applyStatus: false, paginate: false })
  const summary: TaskCenterSummary = {
    all: rows.length,
    running: 0,
    succeeded: 0,
    failed: 0,
    unknown: 0,
    cancelled: 0,
  }
  for (const row of rows) {
    if (row.status === 'submitting' || row.status === 'queued' || row.status === 'generating') summary.running += 1
    else if (row.status === 'succeeded') summary.succeeded += 1
    else if (row.status === 'failed') summary.failed += 1
    else if (row.status === 'unknown') summary.unknown += 1
    else if (row.status === 'cancelled') summary.cancelled += 1
  }
  return summary
}

// ---------- 详情 ----------

function formatValue(v: unknown): string {
  if (v === null || v === undefined) return '—'
  if (typeof v === 'string') return v || '—'
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  try {
    return JSON.stringify(v)
  } catch {
    return String(v)
  }
}

function inputParamsOf(kind: JobKind, request: Record<string, unknown> | null): TaskCenterParam[] {
  const r = request ?? {}
  const out: TaskCenterParam[] = []
  if (kind === 'video') {
    out.push({
      name: mainI18n.t('mainWorkbenchCore.taskCenter.params.shotId'),
      value: formatValue(r.shotBizId ?? r.assetBizId ?? '—'),
    })
    out.push({
      name: mainI18n.t('mainWorkbenchCore.taskCenter.params.shotImageVersionId'),
      value: formatValue(r.inputMediaVersionBizId),
    })
    const snapshotShot = r.shot
    if (snapshotShot && typeof snapshotShot === 'object' && !Array.isArray(snapshotShot)) {
      const s = snapshotShot as Record<string, unknown>
      out.push({
        name: mainI18n.t('mainWorkbenchCore.taskCenter.params.shotDescriptionSnapshot'),
        value: formatValue(s.description),
      })
    }
    out.push({
      name: mainI18n.t('mainWorkbenchCore.taskCenter.params.videoPrompt'),
      value: formatValue(r.prompt ?? r.userPrompt),
    })
    out.push({
      name: mainI18n.t('mainWorkbenchCore.taskCenter.params.extraReferenceImageVersionIds'),
      value: formatValue(r.referenceImages),
    })
    out.push({
      name: mainI18n.t('mainWorkbenchCore.taskCenter.params.videoDuration'),
      value: formatValue(r.duration),
    })
    out.push({
      name: mainI18n.t('mainWorkbenchCore.taskCenter.params.videoAspectRatio'),
      value: formatValue(r.aspectRatio),
    })
    out.push({
      name: mainI18n.t('mainWorkbenchCore.taskCenter.params.resolution'),
      value: formatValue(r.resolution),
    })
  } else {
    // 镜头出图（B-03）：镜头 ID + 角色/场景/道具引用 + 各自实际使用的图片版本 + prompt/size/n
    const shotId = r.shotId ?? r.shotBizId ?? (r.assetType === 'shot' ? r.assetBizId : undefined)
    if (shotId !== undefined && shotId !== null) {
      out.push({
        name: mainI18n.t('mainWorkbenchCore.taskCenter.params.shotId'),
        value: formatValue(shotId),
      })
    }
    out.push({
      name: mainI18n.t('mainWorkbenchCore.taskCenter.params.assetOrShotId'),
      value: formatValue(r.assetBizId ?? r.shotBizId),
    })
    if (Array.isArray(r.characterAssetIds)) {
      out.push({
        name: mainI18n.t('mainWorkbenchCore.taskCenter.params.characterRefs'),
        value: formatValue(r.characterAssetIds),
      })
    }
    if (r.sceneAssetId !== undefined) {
      out.push({
        name: mainI18n.t('mainWorkbenchCore.taskCenter.params.sceneRef'),
        value: formatValue(r.sceneAssetId),
      })
    }
    if (Array.isArray(r.propAssetIds)) {
      out.push({
        name: mainI18n.t('mainWorkbenchCore.taskCenter.params.propRefs'),
        value: formatValue(r.propAssetIds),
      })
    }
    if (Array.isArray(r.assetImageVersionIds)) {
      out.push({
        name: mainI18n.t('mainWorkbenchCore.taskCenter.params.assetImageVersionIds'),
        value: formatValue(r.assetImageVersionIds),
      })
    }
    if (Array.isArray(r.assetRefs)) {
      out.push({
        name: mainI18n.t('mainWorkbenchCore.taskCenter.params.assetRefDetails'),
        value: r.assetRefs
          .map((raw) => {
            if (!raw || typeof raw !== 'object') return formatValue(raw)
            const ref = raw as Record<string, unknown>
            const version = ref.imageVersionBizId === null || ref.imageVersionBizId === undefined
              ? mainI18n.t('mainWorkbenchCore.taskCenter.assetRef.noImageVersion')
              : String(ref.imageVersionBizId)
            const tag = ref.usedDefault === true
              ? mainI18n.t('mainWorkbenchCore.taskCenter.assetRef.defaultTag')
              : mainI18n.t('mainWorkbenchCore.taskCenter.assetRef.selectedTag')
            return `${formatValue(ref.kind)} ${formatValue(ref.name)} ${formatValue(ref.assetBizId)} → ${version}${tag}`
          })
          .join(mainI18n.t('mainWorkbenchCore.taskCenter.assetRef.joiner')),
      })
    }
    out.push({
      name: mainI18n.t('mainWorkbenchCore.taskCenter.params.imagePrompt'),
      value: formatValue(r.prompt),
    })
    out.push({
      name: mainI18n.t('mainWorkbenchCore.taskCenter.params.imageSize'),
      value: formatValue(r.size),
    })
    out.push({
      name: mainI18n.t('mainWorkbenchCore.taskCenter.params.referenceImageVersionIds'),
      value: formatValue(r.referenceImages),
    })
    out.push({
      name: mainI18n.t('mainWorkbenchCore.taskCenter.params.imageAspectRatio'),
      value: formatValue(r.aspectRatio),
    })
    // 问题 6：一条任务只请求 1 张；「生成数量」保留为用户这次选的总张数（历史标签不变）
    out.push({
      name: mainI18n.t('mainWorkbenchCore.taskCenter.params.requestedCount'),
      value: formatValue(r.requestedCount ?? r.n),
    })
    out.push({
      name: mainI18n.t('mainWorkbenchCore.taskCenter.params.taskCount'),
      value: formatValue(r.n),
    })
    const batch = batchInfoOf(request)
    if (batch) {
      out.push({
        name: mainI18n.t('mainWorkbenchCore.taskCenter.params.batch'),
        value: mainI18n.t('mainWorkbenchCore.taskCenter.params.batchValue', {
          groupId: batch.groupId,
          assetIndex: batch.assetIndex,
          assetCount: batch.assetCount,
          index: batch.index,
          countPerAsset: batch.countPerAsset,
        }),
      })
    }
  }
  return out
}

/** 实际提交给服务商的参数：请求快照里的全部条目（不含仅用于展示的输入字段） */
function modelParamsOf(providerId: string, modelId: string, request: Record<string, unknown> | null): TaskCenterParam[] {
  const out: TaskCenterParam[] = [
    { name: mainI18n.t('mainWorkbenchCore.taskCenter.params.providerId'), value: providerId },
    { name: mainI18n.t('mainWorkbenchCore.taskCenter.params.modelId'), value: modelId },
    { name: mainI18n.t('mainWorkbenchCore.taskCenter.params.modelName'), value: modelId },
  ]
  const skip = new Set([
    'prompt', 'userPrompt', 'assetType', 'assetBizId', 'shot', 'snapshot',
    'inputMedia', 'idempotencyKey',
    'shotId', 'shotBizId', 'characterAssetIds', 'sceneAssetId', 'propAssetIds',
    'assetImageVersionIds', 'assetRefs', 'size',
  ])
  for (const [key, value] of Object.entries(request ?? {})) {
    if (skip.has(key)) continue
    out.push({ name: key, value: formatValue(value) })
  }
  return out
}

function resultRowOf(r: JobResultRow): TaskCenterResultRow {
  const meta = r.meta ?? {}
  const downloadError = typeof meta.downloadError === 'string' ? meta.downloadError : null
  const rawType = typeof meta.downloadErrorType === 'string' ? meta.downloadErrorType : null
  const rawTotal = Number(meta.downloadTotalBytes)
  const totalBytes = Number.isFinite(rawTotal) && rawTotal > 0 ? rawTotal : null
  const bytesDownloaded = Number.isFinite(r.bytesDownloaded) && r.bytesDownloaded > 0
    ? r.bytesDownloaded
    : 0
  return {
    bizId: r.bizId,
    mediaType: r.mediaType,
    fileStatus: r.fileStatus,
    fileStatusLabel: fileStatusLabelOf(r.fileStatus),
    resultUrl: r.resultUrl,
    localPath: r.localPath,
    width: r.width,
    height: r.height,
    duration: r.duration,
    downloadError: scrubSensitive(downloadError),
    // 失败但没登记分类 → 归到既有分类 download_failed（不虚构新类型）
    errorType: r.fileStatus === 'download_failed' ? (rawType ?? 'download_failed') : rawType,
    bytesDownloaded,
    totalBytes,
    // 有临时文件或已写入进度 → 可「继续下载」（断点续传）
    resumable: bytesDownloaded > 0 || r.tempRelPath !== null,
  }
}

/** 缓存行里的结果摘要（RawResult 没有下载进度列，按公开字段映射） */
function cachedResultOf(r: RawResult): TaskCenterResultRow {
  const meta = parseJson(r.meta_json)
  const downloadError = typeof meta?.downloadError === 'string' ? meta.downloadError : null
  const rawType = typeof meta?.downloadErrorType === 'string' ? meta.downloadErrorType : null
  return {
    bizId: String(r.biz_id),
    mediaType: r.media_type === 'video' ? 'video' : 'image',
    fileStatus: fileStatusOf(String(r.file_status ?? '')),
    fileStatusLabel: fileStatusLabelOf(fileStatusOf(String(r.file_status ?? ''))),
    resultUrl: r.result_url,
    localPath: r.local_path,
    width: r.width === null ? null : Number(r.width),
    height: r.height === null ? null : Number(r.height),
    duration: r.duration === null ? null : Number(r.duration),
    downloadError: scrubSensitive(downloadError),
    errorType: rawType,
    bytesDownloaded: 0,
    totalBytes: null,
    resumable: false,
  }
}

/** U10-03：项目可读时生成它的任务快照草稿（最近 MAX_JOBS_PER_PROJECT 条，写入时截断） */
function snapshotDraftOf(bundle: ProjectBundle): TaskSnapshotDraft {
  const jobs: CachedTaskJob[] = bundle.jobs.map((raw) => ({
    row: rowOf(bundle, raw),
    request: raw.request,
    results: (bundle.results.get(Number(raw.id)) ?? []).map(cachedResultOf),
    errorType: raw.error_type,
    errorMessage: scrubSensitive(raw.error_message),
    retryable: Number(raw.retryable) === 1,
    updatedAt: Number(raw.updated_at),
    cachedAt: Date.now(),
  }))
  return { path: bundle.path, name: bundle.name, jobs, now: Date.now() }
}

/** 项目不可访问时把缓存行还原成列表行（标注 projectUnavailable，绝不当作实时状态） */
function cachedRowsOf(path: string): TaskCenterRow[] {
  const cached = cachedProjectOf(snapshotStore, path)
  if (!cached) return []
  return cached.jobs.map((job) => ({ ...job.row, projectUnavailable: true, hidden: false }))
}

/** 任务详情：快照 / 输入 / 模型参数 / 结果 / 错误 / 操作记录 */
export function getTaskCenterDetail(projectPath: string, jobBizId: string): TaskCenterDetail {
  const path = String(projectPath ?? '').trim()
  const bizId = String(jobBizId ?? '').trim()
  if (!path) throw new TaskCenterError('badProject', mainI18n.t('mainWorkbenchCore.taskCenter.badProject'))
  if (!bizId) throw new TaskCenterError('badJob', mainI18n.t('mainWorkbenchCore.taskCenter.badJob'))

  const bundle = loadProject(path, basename(path))
  if (!bundle.readable) {
    // U10-03：项目不可访问时返回上次成功读取的快照（只读，不代表云端实时状态）
    const cached = cachedProjectOf(snapshotStore, path)
    const job = cached?.jobs.find((j) => j.row.jobBizId === bizId)
    if (!cached || !job) {
      throw new TaskCenterError(
        'projectUnavailable',
        mainI18n.t('mainWorkbenchCore.taskCenter.projectUnavailableNoSnapshot'),
      )
    }
    const row: TaskCenterRow = { ...job.row, projectUnavailable: true }
    return {
      row,
      snapshot: job.request,
      input: inputParamsOf(row.type, job.request),
      params: modelParamsOf(row.providerId, row.modelId, job.request),
      results: job.results,
      attempts: [],
      error: row.status === 'failed'
        ? {
          errorType: scrubSensitive(job.errorType),
          message: scrubSensitive(job.errorMessage),
          at: row.finishedAt ?? row.updatedAt,
          retryable: job.retryable,
        }
        : null,
      lastQueryAt: null,
      providerStatus: null,
      lastStatusChangeAt: job.updatedAt,
      unknownReason: row.status === 'unknown'
        ? scrubSensitive(job.errorMessage) ?? mainI18n.t('mainWorkbenchCore.taskCenter.unknownReasonSnapshot')
        : null,
      snapshotOnly: true,
    }
  }

  const db = openProjectReadOnly(path)
  if (!db) {
    throw new TaskCenterError('projectUnavailable', mainI18n.t('mainWorkbenchCore.taskCenter.projectUnavailable'))
  }
  try {
    const job = getJob(db, bizId)
    const raw = bundle.jobs.find((j) => j.biz_id === bizId)
    if (!raw) {
      throw new TaskCenterError(
        'jobNotFound',
        mainI18n.t('mainWorkbenchCore.taskCenter.jobNotFound', { job: bizId }),
      )
    }
    const row = rowOf(bundle, raw)
    const snapshotRow = db
      .prepare(`SELECT request_json FROM doc_job_snapshot WHERE job_id = ? ORDER BY id DESC LIMIT 1`)
      .get(job.id) as { request_json?: string | null } | undefined
    const snapshot = parseJson(snapshotRow?.request_json ?? null)
    const request = snapshot ?? raw.request

    const attempts: JobAttemptRow[] = job.attempts.map((a) => ({ ...a, note: scrubSensitive(a.note) }))
    const queryAttempts = attempts.filter((a) => a.phase === 'generate' || a.phase === 'fetch')
    const lastQuery = queryAttempts.length > 0 ? queryAttempts[queryAttempts.length - 1] : null
    const lastAttempt = attempts.length > 0 ? attempts[attempts.length - 1] : null
    const unknownReason = job.status === 'unknown'
      ? scrubSensitive(job.errorMessage) ??
        lastAttempt?.note ??
        mainI18n.t('mainWorkbenchCore.taskCenter.unknownReasonDefault')
      : null

    return {
      row,
      snapshot,
      input: inputParamsOf(row.type, request),
      params: modelParamsOf(row.providerId, row.modelId, request),
      results: job.results.map(resultRowOf),
      attempts,
      error: job.status === 'failed'
        ? {
          errorType: scrubSensitive(job.errorType),
          message: scrubSensitive(job.errorMessage),
          at: job.finishedAt ?? job.updatedAt,
          retryable: job.retryable,
        }
        : null,
      lastQueryAt: lastQuery ? lastQuery.finishedAt ?? lastQuery.startedAt : null,
      providerStatus: lastQuery?.note ?? null,
      lastStatusChangeAt: job.updatedAt,
      unknownReason,
    }
  } catch (e) {
    if (e instanceof TaskCenterError) throw e
    if (e instanceof JobError && e.code === 'jobNotFound') {
      throw new TaskCenterError('jobNotFound', e.message)
    }
    throw new TaskCenterError(
      'detailFailed',
      mainI18n.t('mainWorkbenchCore.taskCenter.detailFailed', { error: (e as Error).message }),
    )
  } finally {
    try {
      db.close()
    } catch {
      /* 已关闭 */
    }
  }
}

/**
 * U10-01：任务中心 → UI-09。
 *
 * 视频任务的镜头与输入图片版本一律取**提交时快照**（不读当前镜头），
 * 再交给 UI-08/09 共用的 `videoContext` 做输入校验；快照缺失 / 输入版本已不可用时
 * 明确报错，不猜、不回退到当前默认图。
 */
export function getTaskCenterVideoContext(
  projectPath: string,
  jobBizId: string,
): TaskCenterVideoContextResult {
  const path = String(projectPath ?? '').trim()
  const bizId = String(jobBizId ?? '').trim()
  if (!path) throw new TaskCenterError('badProject', mainI18n.t('mainWorkbenchCore.taskCenter.badProject'))
  if (!bizId) throw new TaskCenterError('badJob', mainI18n.t('mainWorkbenchCore.taskCenter.badJob'))
  const bundle = loadProject(path, basename(path))
  if (!bundle.readable) {
    throw new TaskCenterError('projectUnavailable', mainI18n.t('mainWorkbenchCore.taskCenter.projectUnavailable'))
  }
  const db = openProjectReadOnly(path)
  if (!db) {
    throw new TaskCenterError('projectUnavailable', mainI18n.t('mainWorkbenchCore.taskCenter.projectUnavailable'))
  }
  try {
    const job = getJob(db, bizId)
    const raw = bundle.jobs.find((j) => j.biz_id === bizId)
    if (!raw) {
      throw new TaskCenterError(
        'jobNotFound',
        mainI18n.t('mainWorkbenchCore.taskCenter.jobNotFound', { job: bizId }),
      )
    }
    if (job.kind !== 'video') {
      throw new TaskCenterError(
        'notVideoJob',
        mainI18n.t('mainWorkbenchCore.taskCenter.notVideoJob', { job: bizId }),
      )
    }
    const snapshotRow = db
      .prepare(`SELECT request_json FROM doc_job_snapshot WHERE job_id = ? ORDER BY id DESC LIMIT 1`)
      .get(job.id) as { request_json?: string | null } | undefined
    const request = parseJson(snapshotRow?.request_json ?? null) ?? raw.request ?? job.request ?? {}
    const shotRaw = request.shot
    const shotFromSnapshot = shotRaw && typeof shotRaw === 'object' && !Array.isArray(shotRaw)
      ? (shotRaw as Record<string, unknown>).bizId
      : undefined
    const shotBizId = [shotFromSnapshot, request.assetBizId, raw.shot_biz_id, job.shotBizId]
      .find((v): v is string => typeof v === 'string' && v.trim() !== '')
    const inputRaw = request.inputMediaVersionBizId
      ?? (request.inputMedia && typeof request.inputMedia === 'object'
        ? (request.inputMedia as Record<string, unknown>).bizId
        : undefined)
    const inputMediaVersionBizId = typeof inputRaw === 'string' && inputRaw.trim() ? inputRaw : null
    if (!shotBizId) {
      throw new TaskCenterError(
        'snapshotIncomplete',
        mainI18n.t('mainWorkbenchCore.taskCenter.snapshotNoShot'),
      )
    }
    if (!inputMediaVersionBizId) {
      throw new TaskCenterError(
        'snapshotIncomplete',
        mainI18n.t('mainWorkbenchCore.taskCenter.snapshotNoInputVersion'),
      )
    }
    const context = videoContext(db, { shotBizId, imageVersionBizId: inputMediaVersionBizId })
    return { context, jobBizId: job.bizId }
  } catch (e) {
    if (e instanceof TaskCenterError) throw e
    throw new TaskCenterError(
      'videoContextFailed',
      mainI18n.t('mainWorkbenchCore.taskCenter.videoContextFailed', { error: (e as Error).message }),
    )
  } finally {
    try {
      db.close()
    } catch {
      /* 已关闭 */
    }
  }
}

// ---------- 刷新（只查询，不重提） ----------

function targetRoots(projectPath?: string): { path: string; name: string }[] {
  const wanted = projectPath?.trim() ?? ''
  const registered = listProjects()
  if (wanted) {
    const hit = registered.find((p) => projectKey(p.path) === projectKey(wanted))
    return [{ path: wanted, name: hit?.name || basename(wanted) }]
  }
  return registered.map((p) => ({ path: p.path, name: p.name }))
}

/**
 * 刷新任务状态：只对已提交的 queued / generating / unknown 调服务商查询。
 * **不提交 pending**（UI-10 §4.3：刷新过程不允许重新提交任务）。
 */
export async function refreshTaskCenter(
  target: { projectPath?: string; jobBizIds?: string[] },
  getDb: (root: string) => DatabaseSync,
): Promise<TaskCenterRefreshResult> {
  const wanted = new Set((target.jobBizIds ?? []).map((s) => String(s)))
  let queried = 0
  let updated = 0
  let failed = 0

  for (const root of targetRoots(target.projectPath)) {
    if (!existsSync(join(root.path, FILES.db))) {
      failed += 1
      continue
    }
    let db: DatabaseSync
    try {
      db = getDb(root.path)
    } catch {
      failed += 1
      continue
    }
    let rows: { id: number; biz_id: string; status: string }[] = []
    try {
      rows = db
        .prepare(
          `SELECT id, biz_id, status FROM doc_job
           WHERE status IN ('queued', 'generating', 'unknown')
             AND provider_job_id IS NOT NULL
           ORDER BY id`,
        )
        .all() as { id: number; biz_id: string; status: string }[]
    } catch {
      failed += 1
      continue
    }
    for (const row of rows) {
      if (wanted.size > 0 && !wanted.has(String(row.biz_id))) continue
      queried += 1
      const before = String(row.status)
      try {
        const after = await continueJobById(db, Number(row.id))
        if (String(after.status) !== before) updated += 1
      } catch {
        // 单条查询失败不判失败、不改状态（UI-10 §4.3 / §9.3）
        failed += 1
      }
    }
  }
  return { queried, updated, failed }
}

// ---------- 单条提交（pending → 提交中 / 排队） ----------

/**
 * 只提交任务中心里的一条「待提交」任务（UI-10 §7.9）。
 *
 * 与 `job.runOnce` 的区别：只动这一条，不连带提交其它 pending，也不轮询已提交任务。
 * 只有 pending 允许提交；服务商不可用 / 请求校验失败 / 明确拒绝时**保持 pending**
 * 并把原因抛给界面（不会像 runOnce 那样留下一条 failed）。
 */
export async function submitOneTaskCenter(
  db: DatabaseSync,
  root: string,
  jobBizId: string,
): Promise<TaskCenterSubmitOneResult> {
  const row = getJobRow(db, jobBizId)
  if (row.status !== 'pending') {
    throw new TaskCenterError(
      'badState',
      mainI18n.t('mainWorkbenchCore.taskCenter.submitBadState', {
        status: statusLabelOf(row.status),
      }),
    )
  }

  let after: JobRow
  try {
    after = await submitPendingJob(db, jobBizId)
  } catch (e) {
    const reason = e instanceof JobError || e instanceof TaskCenterError
      ? e.message
      : (e as Error)?.message ?? String(e)
    // 提交阶段失败时 worker 保证任务仍是 pending；落库异常才可能已经离开 pending
    let currentStatus: JobStatus | null = null
    try {
      currentStatus = getJobRow(db, jobBizId).status
    } catch {
      currentStatus = null
    }
    const message = currentStatus === 'pending'
      ? reason
      : mainI18n.t('mainWorkbenchCore.taskCenter.submitFailedWithStatus', {
        status: currentStatus
          ? statusLabelOf(currentStatus)
          : mainI18n.t('mainWorkbenchCore.taskCenter.statusUnknownFallback'),
        error: reason,
      })
    throw new TaskCenterError(e instanceof JobError ? e.code : 'submitFailed', message)
  }

  // 排队 / 生成中的任务交给后台轮询（与重试一致）
  ensureJobLoop(db, root)
  return { jobBizId: after.bizId, status: after.status }
}

// ---------- 重试（新任务） ----------

/**
 * 重新提交：读原快照 → 建**新任务** → 提交。原任务保持 failed 不动（UI-10 §11.2 / §11.3）。
 * 实际规则在 `jobs/retry.ts`（jobs API 与任务中心共用，R-045）；这里只翻译错误类型。
 */
export async function retryTaskCenter(db: DatabaseSync, root: string, jobBizId: string): Promise<TaskCenterRetryResult> {
  try {
    return await retryAsNewJob(db, root, jobBizId)
  } catch (e) {
    if (e instanceof JobError) throw new TaskCenterError(e.code, e.message)
    throw e
  }
}

// ---------- 批量重试（逐条独立） ----------

function retryReasonOf(e: unknown): string {
  if (e instanceof TaskCenterError) return e.message
  if (e instanceof JobError) return e.message
  return e instanceof Error ? e.message : String(e)
}

/**
 * 批量重试：只处理 failed 且原输入仍有效的任务，逐条 try/catch、互不影响。
 *
 * 原任务保持不动，每条成功重试都新建一个任务（与单条重试完全相同）；
 * 输入失效 / 模型下线 / 状态不是 failed 的条目进 skipped 并带上原因。
 * 任务号在项目内唯一，跨项目按 `(projectPath, jobBizId)` 定位；重复任务号只处理一次。
 */
export async function retryBatchTaskCenter(
  target: { projectPath?: string; jobBizIds: string[] },
  getDb: (root: string) => DatabaseSync,
): Promise<TaskCenterBatchRetryResult> {
  const result: TaskCenterBatchRetryResult = { retried: [], skipped: [] }
  const wanted: string[] = []
  const seen = new Set<string>()
  for (const value of target.jobBizIds ?? []) {
    const id = String(value ?? '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    wanted.push(id)
  }
  if (wanted.length === 0) return result

  // 先定位每条任务属于哪个项目、当前是什么状态（多项目时照样逐条处理）
  const location = new Map<string, { root: string; status: JobStatus }>()
  for (const root of targetRoots(target.projectPath)) {
    const bundle = loadProject(root.path, root.name)
    if (!bundle.readable) continue
    for (const raw of bundle.jobs) {
      const id = String(raw.biz_id)
      if (!seen.has(id) || location.has(id)) continue
      location.set(id, { root: bundle.path, status: String(raw.status) as JobStatus })
    }
  }

  for (const jobBizId of wanted) {
    const hit = location.get(jobBizId)
    if (!hit) {
      result.skipped.push({
        jobBizId,
        reason: mainI18n.t('mainWorkbenchCore.taskCenter.retrySkippedNotFound'),
      })
      continue
    }
    if (hit.status !== 'failed') {
      result.skipped.push({
        jobBizId,
        reason: mainI18n.t('mainWorkbenchCore.taskCenter.retrySkippedNotFailed', {
          status: statusLabelOf(hit.status),
        }),
      })
      continue
    }
    try {
      const created = await retryTaskCenter(getDb(hit.root), hit.root, jobBizId)
      result.retried.push({ jobBizId, newJobBizId: created.jobBizId })
    } catch (e) {
      // 一条失败不影响其它条（10.2）
      result.skipped.push({ jobBizId, reason: retryReasonOf(e) })
    }
  }
  return result
}

// ---------- 取消 ----------

/**
 * 取消（R-045）：与 `job.cancel` 同一实现（`jobs/cancel.ts`）——
 * 未提交可本地取消；已提交必须服务商确认；unknown 不得本地取消。
 * 服务商拒绝 / 取消调用失败 → 保留原状态并报错（UI-10 §12.3）。
 */
export async function cancelTaskCenter(db: DatabaseSync, jobBizId: string): Promise<TaskCenterCancelResult> {
  try {
    const updated = await cancelJob(db, jobBizId)
    return { jobBizId: updated.bizId, status: updated.status }
  } catch (e) {
    if (e instanceof JobError) throw new TaskCenterError(e.code, e.message)
    throw e
  }
}

// ---------- 重新下载 ----------

/** 服务商登记的结果保留期限；拿不到按 null（不据此判结果过期） */
function resultRetentionOf(providerId: string): number | null {
  if (!hasProvider(providerId)) return null
  try {
    return getProvider(providerId).getProviderInfo().taskCapability.resultRetentionMs
  } catch {
    return null
  }
}

/**
 * 重新下载：只重取**结果文件**，不重新生成、不新增任务（UI-10 §13.3）。
 * 任务状态保持 succeeded；下载结果只写 result.file_status。
 */
export async function redownloadTaskCenter(
  db: DatabaseSync,
  _root: string,
  jobBizId: string,
): Promise<TaskCenterRedownloadResult> {
  const job = getJobRow(db, jobBizId)
  if (job.status !== 'succeeded') {
    throw new TaskCenterError(
      'badState',
      mainI18n.t('mainWorkbenchCore.taskCenter.redownloadBadState', {
        status: statusLabelOf(job.status),
      }),
    )
  }
  const results = listResults(db, job.id)
  const redownloadable: readonly FileStatus[] = ['not_downloaded', 'download_failed', 'file_missing', 'file_invalid']
  const targets = results.filter((r) => redownloadable.includes(r.fileStatus))
  if (targets.length === 0) {
    throw new TaskCenterError(
      'noResults',
      mainI18n.t('mainWorkbenchCore.taskCenter.redownloadNoResults'),
    )
  }

  let downloaded = 0
  let failed = 0
  const retention = resultRetentionOf(job.providerId)
  const downloadable: JobResultRow[] = []
  const urls: string[] = []
  for (const result of targets) {
    const url = String(result.resultUrl ?? '').trim()
    if (!url) {
      markResultFailed(
        db,
        result.id,
        mainI18n.t('mainWorkbenchCore.taskCenter.resultUrlEmpty'),
        'download_failed',
      )
      failed += 1
      continue
    }
    downloadable.push(result)
    urls.push(url)
  }
  if (downloadable.length > 0) {
    // `.part` 存在时自动断点续传（Range）；进度按 ≥1MB 写库
    const summary = await downloadJobResults(db, job, downloadable, {
      urls,
      resultRetentionMs: retention,
      recordUsage: false,
    })
    downloaded += summary.downloaded
    failed += summary.failed
  }

  addAttempt(db, job.id, {
    phase: 'fetch',
    ok: failed === 0,
    errorType: failed > 0 ? 'download_failed' : null,
    providerJobId: job.providerJobId,
    note: `重新下载结果：成功 ${downloaded} / 失败 ${failed}（不重新生成）`,
  })

  return {
    downloaded,
    failed,
    results: listResults(db, job.id).map(resultRowOf),
  }
}

// ---------- 清理已完成展示记录 ----------

/**
 * 清理 / 恢复「已完成任务」的展示记录（UI-10 §4.2 / R-013）。
 * 只改 app_state 里的展示偏好，**不删 doc_job**；`hidden:false` 恢复全部。
 */
export function hideCompletedTasks(req: {
  projectPath?: string
  jobBizIds?: string[]
  hidden?: boolean
}): TaskCenterHideResult {
  const stored = readHiddenKeys()
  if (req.hidden === false) {
    writeHiddenKeys(new Set())
    return { hidden: 0, hiddenCount: 0 }
  }

  const wantedIds = (req.jobBizIds ?? []).map((v) => String(v))
  const targets: { path: string; jobBizId: string; status: string }[] = []

  if (wantedIds.length > 0) {
    if (!req.projectPath?.trim()) {
      throw new TaskCenterError(
        'badProject',
        mainI18n.t('mainWorkbenchCore.taskCenter.hideNeedsProject'),
      )
    }
    const path = req.projectPath.trim()
    const bundle = loadProject(path, basename(path))
    if (!bundle.readable) {
      throw new TaskCenterError(
        'projectUnavailable',
        mainI18n.t('mainWorkbenchCore.taskCenter.projectUnavailable'),
      )
    }
    const wanted = new Set(wantedIds)
    for (const raw of bundle.jobs) {
      if (wanted.has(String(raw.biz_id))) {
        targets.push({ path: bundle.path, jobBizId: String(raw.biz_id), status: String(raw.status) })
      }
    }
  } else {
    for (const root of targetRoots(req.projectPath)) {
      const bundle = loadProject(root.path, root.name)
      if (!bundle.readable) continue
      for (const raw of bundle.jobs) {
        targets.push({ path: bundle.path, jobBizId: String(raw.biz_id), status: String(raw.status) })
      }
    }
  }

  let added = 0
  for (const t of targets) {
    if (!TERMINAL_HIDDEN.includes(t.status as JobStatus)) continue
    const key = hiddenIdentity(t.path, t.jobBizId)
    if (!stored.has(key)) {
      stored.add(key)
      added += 1
    }
  }
  writeHiddenKeys(stored)
  return { hidden: added, hiddenCount: stored.size }
}
