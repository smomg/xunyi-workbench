/**
 * UI-12 右栏配置持久化（U12-12 / UI-12 §17）。
 *
 * 保存的是「下次进入时的初始值」：范围、内容勾选、命名规则、版本策略、最近输出目录。
 * 不保存：临时选中状态、已关闭的预览、未完成的检查结果（那些每次重新算）。
 *
 * 纯函数 + 注入的 storage（localStorage 形状），因此在 Node 里可直接单测；
 * 键按项目区分：同一项目换页回来沿用上次配置，切换项目互不污染。
 */

import type {
  ExportContent,
  ExportFolderNames,
  ExportNamingMode,
  ExportProjectDocFormat,
  ExportProjectDocKind,
  ExportScope,
  ExportVersionMode,
} from '@shared/ipc-contract'
import { DEFAULT_EXPORT_FOLDER_NAMES } from '../../shared/export-naming.ts'

export interface ExportRightConfig {
  scope: ExportScope
  episodeBizId: string
  /** 范围 = 选中镜头时恢复的镜头（失效 ID 由主进程预检跳过） */
  shotBizIds: string[]
  content: ExportContent
  versionMode: ExportVersionMode
  namingMode: ExportNamingMode
  /** U12-08：上次使用的交付包文件夹名称 */
  folderNames: ExportFolderNames
  /** U12-07：上次勾选的项目资料类型与格式 */
  projectDocKinds: ExportProjectDocKind[]
  projectDocFormat: ExportProjectDocFormat
  /** 最近使用的交付父目录 */
  targetDir: string
  /** 其他媒体勾选（失效 ID 由主进程过滤） */
  otherMediaIds: string[]
}

export interface ExportConfigStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export const DEFAULT_EXPORT_RIGHT_CONFIG: ExportRightConfig = {
  scope: 'project',
  episodeBizId: '',
  shotBizIds: [],
  content: { image: true, video: true, assets: true, otherMedia: false, projectDocs: false },
  versionMode: 'default',
  namingMode: 'unified',
  folderNames: { ...DEFAULT_EXPORT_FOLDER_NAMES },
  projectDocKinds: ['characters', 'scenes', 'props', 'shots', 'script'],
  projectDocFormat: 'markdown',
  targetDir: '',
  otherMediaIds: [],
}

export const EXPORT_CONFIG_PREFIX = 'wb.ui12.config.'

export function exportConfigKey(root: string): string {
  return `${EXPORT_CONFIG_PREFIX}${String(root ?? '').trim()}`
}

function isScope(v: unknown): v is ExportScope {
  return v === 'project' || v === 'episode' || v === 'shots'
}

function isVersionMode(v: unknown): v is ExportVersionMode {
  return v === 'default' || v === 'manual'
}

function isNamingMode(v: unknown): v is ExportNamingMode {
  return v === 'unified' || v === 'original'
}

const DOC_KINDS: readonly ExportProjectDocKind[] = [
  'projectInfo', 'characters', 'scenes', 'props', 'shots', 'script',
]

function docKindsOf(v: unknown): ExportProjectDocKind[] {
  if (!Array.isArray(v)) return [...DEFAULT_EXPORT_RIGHT_CONFIG.projectDocKinds]
  const picked = v
    .map((x) => String(x))
    .filter((x): x is ExportProjectDocKind => (DOC_KINDS as readonly string[]).includes(x))
  return [...new Set(picked)]
}

function docFormatOf(v: unknown): ExportProjectDocFormat {
  return v === 'json' || v === 'csvMarkdown' || v === 'markdown'
    ? v
    : DEFAULT_EXPORT_RIGHT_CONFIG.projectDocFormat
}

function folderNamesOf(v: unknown): ExportFolderNames {
  const raw = (v ?? {}) as Partial<Record<keyof ExportFolderNames, unknown>>
  const out = { ...DEFAULT_EXPORT_FOLDER_NAMES }
  for (const key of Object.keys(out) as (keyof ExportFolderNames)[]) {
    const value = String(raw[key] ?? '').trim()
    if (value) out[key] = value
  }
  return out
}

function stringList(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return [...new Set(v.map((x) => String(x ?? '').trim()).filter(Boolean))]
}

function contentOf(v: unknown): ExportContent {
  const raw = (v ?? {}) as Partial<Record<keyof ExportContent, unknown>>
  const pick = (value: unknown, fallback: boolean): boolean =>
    typeof value === 'boolean' ? value : fallback
  return {
    image: pick(raw.image, true),
    video: pick(raw.video, true),
    assets: pick(raw.assets, true),
    otherMedia: pick(raw.otherMedia, false),
    projectDocs: pick(raw.projectDocs, false),
  }
}

/** 解析存储值：坏 JSON / 非法枚举一律回落到默认值，不让旧配置弄坏页面 */
export function parseExportConfig(raw: string | null | undefined): ExportRightConfig {
  if (!raw) return { ...DEFAULT_EXPORT_RIGHT_CONFIG, content: { ...DEFAULT_EXPORT_RIGHT_CONFIG.content } }
  try {
    const parsed = JSON.parse(raw) as Partial<ExportRightConfig> | null
    if (!parsed || typeof parsed !== 'object') throw new Error('bad config')
    return {
      scope: isScope(parsed.scope) ? parsed.scope : 'project',
      episodeBizId: String(parsed.episodeBizId ?? '').trim(),
      shotBizIds: stringList(parsed.shotBizIds),
      content: contentOf(parsed.content),
      versionMode: isVersionMode(parsed.versionMode) ? parsed.versionMode : 'default',
      namingMode: isNamingMode(parsed.namingMode) ? parsed.namingMode : 'unified',
      folderNames: folderNamesOf(parsed.folderNames),
      projectDocKinds: docKindsOf(parsed.projectDocKinds),
      projectDocFormat: docFormatOf(parsed.projectDocFormat),
      targetDir: String(parsed.targetDir ?? '').trim(),
      otherMediaIds: stringList(parsed.otherMediaIds),
    }
  } catch {
    return { ...DEFAULT_EXPORT_RIGHT_CONFIG, content: { ...DEFAULT_EXPORT_RIGHT_CONFIG.content } }
  }
}

export function readExportConfig(
  storage: ExportConfigStorage | null | undefined,
  root: string,
): ExportRightConfig {
  const key = exportConfigKey(root)
  if (!key || !root.trim() || !storage) return parseExportConfig(null)
  try {
    return parseExportConfig(storage.getItem(key))
  } catch {
    // 隐私模式 / 存储被禁用：退回默认值，页面照常可用
    return parseExportConfig(null)
  }
}

export function writeExportConfig(
  storage: ExportConfigStorage | null | undefined,
  root: string,
  config: ExportRightConfig,
): boolean {
  if (!root.trim() || !storage) return false
  try {
    storage.setItem(exportConfigKey(root), JSON.stringify({
      scope: config.scope,
      episodeBizId: config.episodeBizId,
      shotBizIds: config.shotBizIds,
      content: config.content,
      versionMode: config.versionMode,
      namingMode: config.namingMode,
      folderNames: config.folderNames,
      projectDocKinds: config.projectDocKinds,
      projectDocFormat: config.projectDocFormat,
      targetDir: config.targetDir,
      otherMediaIds: config.otherMediaIds,
    }))
    return true
  } catch {
    return false
  }
}
