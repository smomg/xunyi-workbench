/**
 * 交付文件命名（U12-03，UI-12 §9.2 / §9.3）—— **交付命名的唯一出处**（纯函数）。
 *
 * 放在 shared：主进程（复制落盘）与渲染层（列表预览）用同一套规则，
 * 界面显示的文件名与交付包里的实际文件名不会两套。这里不碰 fs / db。
 *
 * 两套规则：
 *   unified  统一交付命名（默认）：`EP01_SC01_SH001_IMAGE_V01.png`
 *            = 分集编号_场次编号_镜头编号_素材类型_版本号.扩展名
 *   original 保留原始文件名
 *
 * 资产参考图沿用既有交付规范：`CHAR_<资产编号>_V<版本>.ext` / `SCENE_…` / `PROP_…`。
 * 同名冲突由主进程追加 `-2` / `-3`（`main/project/export-naming.ts`），绝不覆盖。
 */

import type {
  ExportFolderNames,
  ExportMediaKind,
  ExportNamingMode,
} from './ipc-contract.ts'

/** 交付包顶层目录（§8.4） */
export const INFO_DIR = '00_交付说明'
export const SHOT_IMAGE_DIR = '01_分镜图片'
export const SHOT_VIDEO_DIR = '02_生成视频'
export const OTHER_DIR = '06_其他素材'
export const DOCS_DIR = '07_项目资料'

export const ASSET_DIR: Record<'character' | 'scene' | 'prop', string> = {
  character: '03_角色参考',
  scene: '04_场景参考',
  prop: '05_道具参考',
}

/** 交付包顶层文件夹默认名称（U12-08）：界面首屏与老记录还原都用这一份 */
export const DEFAULT_EXPORT_FOLDER_NAMES: ExportFolderNames = {
  info: INFO_DIR,
  shotImage: SHOT_IMAGE_DIR,
  shotVideo: SHOT_VIDEO_DIR,
  character: ASSET_DIR.character,
  scene: ASSET_DIR.scene,
  prop: ASSET_DIR.prop,
  otherMedia: OTHER_DIR,
  projectDocs: DOCS_DIR,
}

/** 未登记 / 空值回落默认：文件夹配置只覆盖用户真正改过的项 */
export function normalizeFolderNames(
  input: Partial<ExportFolderNames> | null | undefined,
): ExportFolderNames {
  const out = { ...DEFAULT_EXPORT_FOLDER_NAMES }
  if (!input || typeof input !== 'object') return out
  for (const key of Object.keys(out) as (keyof ExportFolderNames)[]) {
    const value = String(input[key] ?? '').trim()
    if (value) out[key] = value
  }
  return out
}

const ASSET_PREFIX: Record<'character' | 'scene' | 'prop', string> = {
  character: 'CHAR',
  scene: 'SCENE',
  prop: 'PROP',
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function pad3(n: number): string {
  return String(n).padStart(3, '0')
}

export function pad6(n: number): string {
  return String(n).padStart(6, '0')
}

/** 集标签：EP01 */
export function episodeLabel(n: number): string {
  return `EP${pad2(n)}`
}

/** 场标签段：SC01（统一交付命名里的场次段） */
export function sceneCode(n: number): string {
  return `SC${pad2(n)}`
}

/** 镜标签段：SH001（统一交付命名里的镜头段） */
export function shotCode(n: number): string {
  return `SH${pad3(n)}`
}

/** 集目录名：第01集（§8.4 三层结构：集 → 场 → 镜头） */
export function episodeFolder(n: number): string {
  return `第${pad2(n)}集`
}

/** 场目录名：第01场；镜头没有场次时归第01场（§8.4） */
export function sceneFolder(n: number): string {
  return `第${pad2(n)}场`
}

/** 场标签（界面 / 清单）：第01场 */
export function sceneLabel(n: number): string {
  return sceneFolder(n)
}

/** 原始格式：文件扩展名（不带点，小写）；交付清单「原始格式」 */
export function extOf(relPath: string): string {
  const name = String(relPath ?? '')
  const slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'))
  const base = slash >= 0 ? name.slice(slash + 1) : name
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : ''
}

function extWithDot(relPath: string): string {
  const ext = extOf(relPath)
  return ext ? `.${ext}` : ''
}

/** 素材类型段：IMAGE / VIDEO */
export function mediaKindCode(mediaKind: ExportMediaKind): string {
  return mediaKind === 'video' ? 'VIDEO' : 'IMAGE'
}

export interface ShotNameParts {
  episodeNumber: number
  sceneNumber: number
  shotNumber: number
  mediaKind: ExportMediaKind
  /** 持久化版本号（doc_media_version.version_no，从 1 起） */
  versionNo: number
  /** 源文件相对路径（取扩展名；没有扩展名时按媒体类型兜底） */
  srcRelPath: string
  /** 保留原始文件名时用 */
  srcFileName: string
  namingMode: ExportNamingMode
}

/**
 * 镜头交付文件名（U12-03）：
 *   unified  → `EP01_SC01_SH001_IMAGE_V01.png`
 *   original → 原始文件名（`IMG_000001.png`）
 */
export function shotDeliveryFileName(parts: ShotNameParts): string {
  const ext = extWithDot(parts.srcRelPath) || (parts.mediaKind === 'image' ? '.png' : '.mp4')
  if (parts.namingMode === 'original') {
    const raw = String(parts.srcFileName ?? '').trim()
    if (raw) return raw
    // 没有原始文件名（老数据）→ 退回统一命名，不编造空名字
  }
  return [
    episodeLabel(parts.episodeNumber),
    sceneCode(parts.sceneNumber),
    shotCode(parts.shotNumber),
    mediaKindCode(parts.mediaKind),
    `V${pad2(Math.max(1, Number(parts.versionNo) || 1))}`,
  ].join('_') + ext
}

export interface AssetNameParts {
  assetType: 'character' | 'scene' | 'prop'
  assetBizId: string
  versionNo: number
  srcRelPath: string
  srcFileName: string
  namingMode: ExportNamingMode
}

/**
 * 资产参考图交付文件名：
 *   unified  → `CHAR_CHR_000001_V01.png`（§9.2 资产文件命名）
 *   original → 原始文件名
 */
export function assetDeliveryFileName(parts: AssetNameParts): string {
  const ext = extWithDot(parts.srcRelPath) || '.png'
  if (parts.namingMode === 'original') {
    const raw = String(parts.srcFileName ?? '').trim()
    if (raw) return raw
  }
  return `${ASSET_PREFIX[parts.assetType]}_${parts.assetBizId}_V${
    pad2(Math.max(1, Number(parts.versionNo) || 1))
  }${ext}`
}

/** 镜头交付目录（交付包内相对路径，不含文件名） */
export function shotDeliveryDir(parts: {
  mediaKind: ExportMediaKind
  episodeNumber: number
  sceneNumber: number
}, folderNames: ExportFolderNames = DEFAULT_EXPORT_FOLDER_NAMES): string {
  const top = parts.mediaKind === 'image' ? folderNames.shotImage : folderNames.shotVideo
  return `${top}/${episodeFolder(parts.episodeNumber)}/${sceneFolder(parts.sceneNumber)}`
}

export function assetDeliveryDir(
  assetType: 'character' | 'scene' | 'prop',
  folderNames: ExportFolderNames = DEFAULT_EXPORT_FOLDER_NAMES,
): string {
  return folderNames[assetType]
}

/** Windows / 跨平台合法文件名段：不含保留标点、不以点或空格结尾、非系统保留名 */
const INVALID_FILE_CHARS = /[<>:"/\\|?*\u0000-\u001F]/
const RESERVED_FILE_NAME = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i

/**
 * 交付文件名是否合法（U12-03 验收「路径合法」）：
 * 非空、无非法字符、不以点 / 空格结尾、不是 Windows 系统保留名。
 */
export function isValidDeliveryFileName(name: string): boolean {
  const value = String(name ?? '')
  if (!value.trim()) return false
  if (value !== value.trim()) return false
  if (INVALID_FILE_CHARS.test(value)) return false
  if (/[. ]$/.test(value)) return false
  if (RESERVED_FILE_NAME.test(value)) return false
  return true
}

/**
 * 交付包文件夹名称校验（U12-08）：每个名称都是单级目录名，
 * 必须非空、无非法字符、不以点 / 空格结尾、非系统保留名，且同级不重名。
 * 返回 null = 合法；否则给一句人话（界面直接显示）。
 */
export function folderNamesError(
  input: Partial<ExportFolderNames> | null | undefined,
): string | null {
  const names = normalizeFolderNames(input)
  const seen = new Map<string, string>()
  const entries = Object.entries(names) as [keyof ExportFolderNames, string][]
  for (const [key, name] of entries) {
    if (name !== name.trim()) return `文件夹名称不能有首尾空格：${name}`
    if (!isValidDeliveryFileName(name)) {
      return `文件夹名称不合法：${name || '（空）'}（不能含 \\ / : * ? " < > |，不能是系统保留名）`
    }
    const lower = name.toLowerCase()
    if (seen.has(lower)) {
      return `文件夹名称重复：${seen.get(lower)} 与 ${key} 都是「${name}」`
    }
    seen.set(lower, key)
  }
  return null
}
