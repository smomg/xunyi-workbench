import { existsSync, mkdirSync, chmodSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 目录结构 —— 技术需求文档 §7.4。
 * 这里是唯一定义处：建目录、判断区、分级只读，全部读这张表。
 */

export type Zone =
  | 'script' | 'asset' | 'storyboard' | 'take' | 'audio'
  | 'subtitle' | 'proxy' | 'delivery' | 'trash' | 'cache' | 'backup'
  | 'origin' | 'log'

export interface DirSpec {
  /** 相对项目根的 POSIX 路径 */
  rel: string
  zone: Zone
  /** 用户能否直接在资源管理器里改（DR-4 分级只读） */
  userWritable: boolean
  note: string
}

/** 剧本目录：新链写 `imports/scripts/`；旧项目仍可能读 `01_剧本/`。 */
export const SCRIPT_DIR = 'imports/scripts'
export const LEGACY_SCRIPT_DIR = '01_剧本'
export const MEDIA_ROOT = 'media'
export const IMPORTS_ROOT = 'imports'
export const EXPORTS_ROOT = 'exports'
export const BACKUPS_ROOT = 'backups'
export const LOGS_ROOT = 'logs'

/**
 * DR-4：`media/images/characters` 等资产区只读，`imports/scripts`、`exports` 可写，
 * 用文件属性而不是 ACL。只读区里的 manifest/params/chosen 是应用自己的账本，
 * 由应用写入时临时解除，不给用户改。
 *
 * **新项目只建这张表里的目录。** 旧项目仍可能带 `01_剧本 … 08_交付`、`00_原始`
 * 等历史目录：它们在下面 `LEGACY_DIRS` 里登记 zone / 可写性供只读兼容，但不再创建。
 */
export const PROJECT_DIRS: readonly DirSpec[] = [
  { rel: MEDIA_ROOT, zone: 'asset', userWritable: false, note: '新链媒体根：图片 / 视频 / 音频 / 参考图' },
  { rel: 'media/images/characters', zone: 'asset', userWritable: false, note: '角色参考图（生成 / 导入）' },
  { rel: 'media/images/scenes', zone: 'asset', userWritable: false, note: '场景参考图' },
  { rel: 'media/images/props', zone: 'asset', userWritable: false, note: '道具参考图' },
  { rel: 'media/images/shots', zone: 'take', userWritable: false, note: '镜头首帧候选图' },
  { rel: 'media/videos/shots', zone: 'take', userWritable: false, note: '镜头视频候选（最贵，别误删）' },
  { rel: 'media/videos/imported', zone: 'take', userWritable: false, note: '外部导入视频（不移动原文件）' },
  { rel: 'media/audio', zone: 'audio', userWritable: false, note: '角色音色样本 / 对白音轨' },
  { rel: 'media/refs', zone: 'asset', userWritable: false, note: '镜头参考图（REF_*）' },
  { rel: 'media/imported', zone: 'asset', userWritable: false, note: '导入的资产图片' },
  { rel: 'media/other', zone: 'asset', userWritable: true, note: '其他媒体（未归属镜头 / 资产）' },
  { rel: 'media/temp', zone: 'cache', userWritable: true, note: '可丢：半截下载 / 临时转码' },
  { rel: IMPORTS_ROOT, zone: 'origin', userWritable: true, note: '新链导入根：原始文件只进不改' },
  { rel: 'imports/scripts', zone: 'script', userWritable: true, note: '剧本与拆镜源文本（新路径）' },
  { rel: 'imports/source-files', zone: 'origin', userWritable: false, note: '资料导入原件（只进不改）' },
  { rel: 'imports/storyboard', zone: 'storyboard', userWritable: true, note: '分镜导入原件（解析失败也保留）' },
  { rel: EXPORTS_ROOT, zone: 'delivery', userWritable: true, note: '交付产物（新路径；本轮只建目录）' },
  { rel: BACKUPS_ROOT, zone: 'backup', userWritable: true, note: '备份快照（新路径；本轮只建目录）' },
  { rel: LOGS_ROOT, zone: 'log', userWritable: true, note: '项目内日志（本轮只建目录，日志仍写 dataDir/logs）' },
  { rel: '_回收站', zone: 'trash', userWritable: true, note: '删除先进这里（DR-3）' },
  { rel: '.cache', zone: 'cache', userWritable: true, note: '可丢：缩略图 / 临时转码 / 探针结果' },
]

/**
 * 旧目录 —— **老项目只读兼容，不再新建**。
 *
 * 打开旧项目时 `01_剧本 … 08_交付` 可能还在；`zoneOf` / `userWritable` 继续认它们，
 * 但 `ensureLayout` 只创建 `PROJECT_DIRS`。`08_交付`、`.backup` 的实际写入本轮不迁移。
 */
export const LEGACY_DIRS: readonly DirSpec[] = [
  { rel: '00_原始', zone: 'origin', userWritable: false, note: '旧原始上传区；仅兼容，不再新建' },
  { rel: LEGACY_SCRIPT_DIR, zone: 'script', userWritable: true, note: '旧剧本目录；只读兼容，新写入 imports/scripts' },
  { rel: '02_资产', zone: 'asset', userWritable: false, note: '旧资产目录；仅兼容' },
  { rel: '03_分镜', zone: 'storyboard', userWritable: true, note: '旧分镜目录；仅兼容' },
  { rel: '04_抽卡', zone: 'take', userWritable: false, note: '旧抽卡目录；仅兼容' },
  { rel: '05_音频', zone: 'audio', userWritable: false, note: '旧音频目录；仅兼容' },
  { rel: '06_字幕', zone: 'subtitle', userWritable: false, note: '旧字幕目录；仅兼容' },
  { rel: '07_代理', zone: 'proxy', userWritable: true, note: '旧代理目录；仅兼容' },
  { rel: '08_交付', zone: 'delivery', userWritable: true, note: '旧交付目录；仅兼容，08_交付/manifest 不再新建' },
  { rel: '.backup', zone: 'backup', userWritable: true, note: '旧备份快照；仅兼容（新项目用 backups/）' },
]

const ALL_DIRS: readonly DirSpec[] = [...PROJECT_DIRS, ...LEGACY_DIRS]

/**
 * 原始上传区 —— **不进 PROJECT_DIRS**（建工程时不建）。
 *
 * 用户第一次往某个环节导入文件时才创建 `00_原始/<环节>/`。
 * 里面是用户给的原始资产：**只进不改、永不覆盖、不版本化**。
 * 身份仍是 content_hash，对账只判「缺失 / 被篡改」，没有孤儿和冲突。
 */
export const ORIGIN_ROOT = '00_原始'

/** 按环节建一层目录；缺的补上。返回相对路径。 */
export function ensureOriginDir(root: string, kind: OriginKind): string {
  const rel = `${ORIGIN_ROOT}/${kind}`
  mkdirSync(abs(root, rel), { recursive: true })
  return rel
}

export type OriginKind = '剧本' | '分镜' | '参考图' | '音色' | '抽卡'

/** 项目根下的固定文件名 */
export const FILES = {
  db: 'project.db',
  snapshot: 'project.json',
  manifest: 'manifest.json',
} as const

/** 把 POSIX 相对路径转成当前平台绝对路径 */
export function abs(root: string, rel: string): string {
  return join(root, ...rel.split('/'))
}

export function specOf(rel: string): DirSpec | undefined {
  return ALL_DIRS.find((d) => d.rel === rel)
}

export function zoneOf(rel: string): Zone | undefined {
  // 原始上传区不在目录表里（按需创建），单独判
  if (rel === ORIGIN_ROOT || rel.startsWith(ORIGIN_ROOT + '/')) return 'origin'
  // 取最长前缀匹配：media/images/shots/IMG_000001.png → media/images/shots
  let best: DirSpec | undefined
  for (const d of ALL_DIRS) {
    if (rel === d.rel || rel.startsWith(d.rel + '/')) {
      if (!best || d.rel.length > best.rel.length) best = d
    }
  }
  return best?.zone
}

export function userWritable(rel: string): boolean {
  let best: DirSpec | undefined
  for (const d of ALL_DIRS) {
    if (rel === d.rel || rel.startsWith(d.rel + '/')) {
      if (!best || d.rel.length > best.rel.length) best = d
    }
  }
  return best?.userWritable ?? true
}

/**
 * 集目录名：`ep01` → `第一集`。
 *
 * **库里、文件名里仍是 ep01（身份）**；只有目录名用中文 —— 项目约定
 * 「目录名可中文（人读），文件名纯 ID（程序读）」。
 */
export function episodeDirName(epCode: string): string {
  const n = Number(String(epCode ?? '').replace(/\D+/g, ''))
  if (!Number.isFinite(n) || n <= 0) return String(epCode ?? '未命名集')
  const cn = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九']
  const zh = (x: number): string => {
    if (x < 10) return cn[x]
    if (x < 20) return '十' + (x % 10 ? cn[x % 10] : '')
    if (x < 100) return cn[Math.floor(x / 10)] + '十' + (x % 10 ? cn[x % 10] : '')
    return String(x)
  }
  return '第' + zh(n) + '集'
}

export interface EnsureLayoutResult {
  created: string[]
  existed: string[]
}

/**
 * 幂等：已存在的不动，缺的补上。
 * **只建 `PROJECT_DIRS`（新目录）**；旧项目的 `01_剧本 … 08_交付` 不删除、不补建。
 */
export function ensureLayout(root: string): EnsureLayoutResult {
  const created: string[] = []
  const existed: string[] = []
  mkdirSync(root, { recursive: true })
  for (const d of PROJECT_DIRS) {
    const p = abs(root, d.rel)
    if (existsSync(p)) { existed.push(d.rel); continue }
    mkdirSync(p, { recursive: true })
    created.push(d.rel)
  }
  return { created, existed }
}

/**
 * DR-4：用文件属性做只读。Windows 上 chmod 只映射到只读位，正好够。
 * 只对「媒体文件」调用；manifest/params/chosen 由应用管理，不设只读。
 */
export function setFileReadonly(filePath: string, readonly: boolean): void {
  chmodSync(filePath, readonly ? 0o444 : 0o666)
}
