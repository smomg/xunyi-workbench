/**
 * UI-03「新建项目」的创建业务。
 *
 * 界面只给「父目录 + 显示名称 + 简介」，目录名、目录创建、库初始化、注册表登记
 * 全在这里完成；Renderer 不碰 fs / db（架构守则 5）。
 *
 * 规则（`界面设计讨论4.txt` §3.2 / §5 / §6.3）：
 *   · 名称：trim 后非空、≤50 Unicode 字符、无控制字符
 *   · 目录：父目录不存在时按用户确认的路径创建；目标目录已存在时拒绝覆盖
 *   · 失败：只回滚**本次创建出来**的目标目录，绝不删用户原有文件
 */

import { accessSync, constants, existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { CreateProjectResult } from '@shared/ipc-contract'
import { validateProjectName } from '../../shared/project-name.ts'
import { createProject } from './create.ts'
import { rememberProject } from '../registry/store.ts'
import mainI18n from '../i18n.ts'

export interface CreateProjectInParentInput {
  parentDir: string
  name: string
  description?: string
}

export class CreateProjectFormError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'CreateProjectFormError'
    this.code = code
  }
}

function fail(code: string, message: string): never {
  throw new CreateProjectFormError(code, message)
}

/** 用户可见的文件夹名：显示名称与目录名分离，非法字符替换为下划线 */
export function safeProjectDirName(name: string): string {
  let dir = name
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim()
  if (!dir) dir = 'project'
  // Windows 设备名不能当目录名
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(dir)) dir = '_' + dir
  return dir.slice(0, 80)
}

function fsErrorCode(e: unknown): string {
  return typeof (e as { code?: unknown })?.code === 'string' ? String((e as { code: string }).code) : ''
}

/** 校验父目录并返回规范化绝对路径；不存在则按用户选定的路径创建 */
function prepareParent(raw: string): string {
  const text = raw.trim()
  if (!text) fail('path_required', mainI18n.t('mainProjectCore.createForm.pathRequired'))
  if (!isAbsolute(text)) fail('path_inaccessible', mainI18n.t('mainProjectCore.createForm.pathInaccessible'))

  const parent = resolve(text)
  try {
    if (existsSync(parent)) {
      if (!statSync(parent).isDirectory()) {
        fail('path_inaccessible', mainI18n.t('mainProjectCore.createForm.pathInaccessible'))
      }
      accessSync(parent, constants.W_OK)
    } else {
      // UI-03：路径不存在时，允许在用户确认的父路径下创建必要目录
      mkdirSync(parent, { recursive: true })
    }
  } catch (e) {
    if (e instanceof CreateProjectFormError) throw e
    const code = fsErrorCode(e)
    if (code === 'EACCES' || code === 'EPERM') {
      fail('path_not_writable', mainI18n.t('mainProjectCore.createForm.pathNotWritable'))
    }
    fail('path_inaccessible', mainI18n.t('mainProjectCore.createForm.pathInaccessible'))
  }
  return parent
}

export function createProjectInParent(input: CreateProjectInParentInput): CreateProjectResult {
  const checked = validateProjectName(input.name)
  if (!checked.ok) fail(checked.code, checked.message)

  const parent = prepareParent(String(input.parentDir ?? ''))
  const target = join(parent, safeProjectDirName(checked.name))

  if (existsSync(target)) {
    fail('target_exists', mainI18n.t('mainProjectCore.createForm.targetExists'))
  }

  try {
    mkdirSync(target)
  } catch (e) {
    const code = fsErrorCode(e)
    if (code === 'EACCES' || code === 'EPERM') {
      fail('path_not_writable', mainI18n.t('mainProjectCore.createForm.pathNotWritable'))
    }
    fail('dir_create_failed', mainI18n.t('mainProjectCore.createForm.dirCreateFailed'))
  }

  try {
    const result = createProject({ root: target, name: checked.name })
    try {
      rememberProject({
        path: target,
        name: checked.name,
        description: input.description?.trim() || undefined,
        // 启动自动打开（R-041）要校验身份：建项目时就把 entityId 记下来
        entityId: result.entityId,
      })
    } catch {
      throw new CreateProjectFormError(
        'registry_failed',
        mainI18n.t('mainProjectCore.createForm.registryFailed'),
      )
    }
    return result
  } catch (e) {
    // 只回滚本次创建出来的目录；用户原有文件不在这个目录里
    try {
      rmSync(target, { recursive: true, force: true })
    } catch {
      /* 回滚失败保留现场，错误信息里说明失败原因 */
    }
    if (e instanceof CreateProjectFormError) throw e
    throw new CreateProjectFormError(
      'create_failed',
      mainI18n.t('mainProjectCore.createForm.createFailed'),
    )
  }
}
