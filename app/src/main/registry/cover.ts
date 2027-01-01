/**
 * 项目封面 —— 复制 / 删除封面文件，并同步注册表。
 *
 * 位置固定：`<工程>/cover/cover.<ext>`。放工程目录里，项目被整体搬走 / 备份时封面跟着走；
 * 注册表只存相对路径（`cover_rel_path`），绝不存绝对路径。
 *
 * 依据（UI-02 §7.5 / UI-04 §4.2）：
 *   · 有封面才显示，没封面用占位，**不从工程随机选图当封面**；
 *   · 只做「用户设置的文件」，不做随机封面、不生成封面。
 *
 * 限制：png / jpg / webp，单文件 ≤ 10MB（任务 5b）。
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  rmdirSync,
  statSync,
} from 'node:fs'
import { extname, join, resolve } from 'node:path'
import type { ProjectRegistryRow } from '@shared/ipc-contract'
import { getProject, setProjectCover } from './store.ts'
import mainI18n from '../i18n.ts'

/** 封面目录（相对工程根）与文件名前缀 */
export const COVER_DIR = 'cover'
export const COVER_BASENAME = 'cover'

/** 单张封面最大 10MB */
export const MAX_COVER_BYTES = 10 * 1024 * 1024

/** 允许的扩展名（`.jpeg` 与 `.jpg` 是同一种格式，一并收） */
const ALLOWED_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp'])

/** 稳定错误码：界面 / 测试按 code 分支，不认文案 */
export class CoverError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'CoverError'
    this.code = code
  }
}

/** 清掉目录里旧的 `cover.*`（换过扩展名时不能留下第二张） */
function removeStaleCovers(dir: string, keep: string): void {
  for (const name of readdirSync(dir)) {
    if (name === keep) continue
    if (!/^cover\.(png|jpe?g|webp)$/i.test(name)) continue
    rmSync(join(dir, name), { force: true })
  }
}

/**
 * 设置封面：校验 → 复制到 `<工程>/cover/cover.<ext>` → 更新注册表。
 * 先确认项目在注册表里，避免往一个不认识的位置写文件。
 */
export function setCover(input: { path: string; sourceFile: string }): ProjectRegistryRow {
  const projectPath = (input.path ?? '').trim()
  const source = (input.sourceFile ?? '').trim()
  if (!projectPath) throw new Error(mainI18n.t('mainRegistry.errors.pathRequired'))
  if (!getProject(projectPath)) {
    throw new Error(mainI18n.t('mainRegistry.errors.projectNotFound', { path: projectPath }))
  }
  if (!source) throw new CoverError('coverMissing', mainI18n.t('mainRegistry.errors.coverMissing'))

  const ext = extname(source).toLowerCase()
  if (!ALLOWED_EXT.has(ext)) {
    throw new CoverError(
      'coverFormat',
      mainI18n.t('mainRegistry.errors.coverFormat', {
        format: ext ? ext.replace('.', '').toUpperCase() : mainI18n.t('mainRegistry.format.unknown'),
      }),
    )
  }
  if (!existsSync(source)) {
    throw new CoverError('coverMissing', mainI18n.t('mainRegistry.errors.coverFileMissing', { path: source }))
  }
  const st = statSync(source)
  if (!st.isFile()) {
    throw new CoverError('coverMissing', mainI18n.t('mainRegistry.errors.coverNotFile', { path: source }))
  }
  if (st.size > MAX_COVER_BYTES) {
    const mb = (st.size / 1024 / 1024).toFixed(1)
    throw new CoverError('coverTooLarge', mainI18n.t('mainRegistry.errors.coverTooLarge', { mb }))
  }
  if (!existsSync(projectPath) || !statSync(projectPath).isDirectory()) {
    throw new CoverError(
      'projectUnavailable',
      mainI18n.t('mainRegistry.errors.projectUnavailable', { path: projectPath }),
    )
  }

  const dir = join(projectPath, COVER_DIR)
  mkdirSync(dir, { recursive: true })
  const fileName = `${COVER_BASENAME}${ext}`
  const target = join(dir, fileName)
  // 用工程根校验落点，避免 source 与 target 相同导致的自我拷贝
  if (resolve(source) !== resolve(target)) copyFileSync(source, target)
  removeStaleCovers(dir, fileName)

  return setProjectCover(projectPath, `${COVER_DIR}/${fileName}`)
}

/**
 * 移除封面：删 `cover/cover.<ext>` → 清空注册表路径。
 * 没设过封面也能调（幂等）；工程目录不在时只清注册表，不报错。
 */
export function clearCover(input: { path: string }): ProjectRegistryRow {
  const projectPath = (input.path ?? '').trim()
  if (!projectPath) throw new Error(mainI18n.t('mainRegistry.errors.pathRequired'))
  if (!getProject(projectPath)) {
    throw new Error(mainI18n.t('mainRegistry.errors.projectNotFound', { path: projectPath }))
  }

  const dir = join(projectPath, COVER_DIR)
  if (existsSync(dir) && statSync(dir).isDirectory()) {
    removeStaleCovers(dir, '')
    // 目录空了就删掉；里面还有别的文件就留着（不是我们的东西不动）
    try {
      if (readdirSync(dir).length === 0) rmdirSync(dir)
    } catch {
      /* 目录被占用 / 权限不足：封面路径已清空，不影响列表 */
    }
  }

  return setProjectCover(projectPath, null)
}
