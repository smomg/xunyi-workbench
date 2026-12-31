/**
 * 重新定位项目（UI-02 §8.6）。
 *
 * 工程目录被移动 / 重命名后，注册表里的路径就失效了。用户选一个新位置，
 * 这里负责回答一个问题：**新位置还是不是原来那个工程？**
 *
 * 判定顺序（缺一不可，任何一步失败都拒绝，且不改动原记录）：
 *   1. 路径必须是绝对路径；
 *   2. 新位置必须是工程目录 —— 有 `project.db`，且库里有工程表 `project`；
 *   3. 新位置根目录必须有 `manifest.json` 且 `kind = 'project'` —— 它的 `entityId` 就是工程身份；
 *   4. 身份必须与旧记录一致。旧记录优先用注册表里的 `entity_id`（迁移 37 起记录），
 *      老记录没有时才回读旧位置（老位置还在、只是被复制过的情况）。
 *
 * 为什么不用文件夹名判断身份：UI-02 §8.6 明确禁止（文件夹名只是别名）。
 * 也正因为要校验身份，**不覆盖**：新位置已经登记为另一个项目时直接拒绝。
 */

import { existsSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ProjectRegistryRow } from '@shared/ipc-contract'
import { FILES } from '../project/layout.ts'
import { readManifest } from '../project/manifest.ts'
import { getProject, relocateProject } from './store.ts'

function requireAbsolute(p: unknown, what: string): string {
  const v = typeof p === 'string' ? p.trim() : ''
  if (!v) throw new Error(what + '不能为空')
  if (!isAbsolute(v)) throw new Error(what + '必须是绝对路径：' + v)
  return v
}

/**
 * 读一个位置的工程身份：不是工程目录 / 读不到 → 抛可读原因。
 * 只读打开库（readOnly），绝不迁移、绝不建表（不把文件夹「顺手」变成工程）。
 */
export function readProjectIdentity(root: string): { entityId: string } {
  let isDir = false
  try {
    isDir = existsSync(root) && statSync(root).isDirectory()
  } catch {
    // 权限不足 / 盘符不可达：与「不存在」同样处理，理由照实说
    isDir = false
  }
  if (!isDir) throw new Error('选中的位置不是可访问的文件夹：' + root)
  const dbPath = join(root, FILES.db)
  if (!existsSync(dbPath)) {
    throw new Error('选中的文件夹不是工程目录（找不到 project.db）：' + root)
  }

  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
    const hit = db.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'project'`,
    ).get() as { name?: string } | undefined
    if (hit?.name !== 'project') {
      throw new Error('选中的文件夹不是工程目录（数据库里没有工程表）：' + root)
    }
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('选中的')) throw e
    throw new Error('选中的文件夹不是工程目录（数据库无法读取）：' + root)
  } finally {
    try { db?.close() } catch { /* 已关闭 */ }
  }

  let manifest: ReturnType<typeof readManifest> = null
  try {
    manifest = readManifest(root)
  } catch (e) {
    throw new Error('选中的文件夹无法确认工程身份：' + (e as Error).message)
  }
  if (!manifest) throw new Error('选中的文件夹不是工程目录（找不到 manifest.json）：' + root)
  if (manifest.kind !== 'project') {
    throw new Error('选中的是工程内的子目录（manifest kind = ' + manifest.kind + '），请选择工程根目录：' + root)
  }
  return { entityId: manifest.entityId }
}

/** 老记录没有 entity_id 时的兜底：回读旧位置的 manifest（读不到就当没有身份） */
function identityOfOldPath(path: string): string {
  try {
    if (!existsSync(path) || !statSync(path).isDirectory()) return ''
    const m = readManifest(path)
    return m && m.kind === 'project' ? m.entityId.trim() : ''
  } catch {
    return ''
  }
}

/**
 * 重新定位：校验通过才改注册表路径；任何一步失败都抛错，原记录保持不动。
 */
export function relocate(input: { path: string; newRoot: string }): ProjectRegistryRow {
  const from = requireAbsolute(input.path, '原项目路径')
  const to = requireAbsolute(input.newRoot, '新的项目位置')
  if (from === to) throw new Error('新的项目位置与原位置相同')

  const row = getProject(from)
  if (!row) throw new Error('注册表里没有这个项目：' + from)

  // 先判「是不是工程目录」，再比身份 —— 顺序决定错误原因是否可读
  const next = readProjectIdentity(to)
  const prev = row.entityId?.trim() || identityOfOldPath(from)
  if (!prev) {
    throw new Error(
      '注册表没有记录原项目的身份（entityId），无法确认新位置是同一个工程。'
      + '请先回到原位置打开一次项目，再重新定位。',
    )
  }
  if (prev !== next.entityId) {
    throw new Error('新位置的项目身份与原项目不一致，已拒绝重新定位（原记录未改动）。')
  }

  return relocateProject(from, to)
}
