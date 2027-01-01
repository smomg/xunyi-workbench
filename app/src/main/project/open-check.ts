/**
 * 打开工程前的只读校验（UI-02 §9.1）。
 *
 * 顺序固定：目录存在 → project.db 存在 → SQLite 完整性 → manifest 身份与注册表一致。
 * 只读、不建库、不迁移、不删注册表记录；任何一步失败都返回可读原因，
 * 由调用方决定怎么显示（`project.info` 抛错、`registry.list` 标 health）。
 */

import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { FILES } from './layout.ts'
import { readManifest, type Manifest } from './manifest.ts'
import { lockWarningOf, readProjectLock } from './project-lock.ts'
import { getProject } from '../registry/store.ts'
import mainI18n from '../i18n.ts'

export type ProjectOpenFailureCode =
  | 'path_missing'
  | 'path_not_directory'
  | 'db_missing'
  | 'db_unreadable'
  | 'db_integrity'
  | 'db_quick_check'
  | 'manifest_missing'
  | 'manifest_invalid'
  | 'identity_mismatch'

export interface ProjectOpenCheck {
  ok: boolean
  code: ProjectOpenFailureCode | null
  /** 给用户看的具体原因；ok = null */
  reason: string | null
  /** 工程 manifest 的 entityId（能读到才有） */
  entityId: string | null
  /**
   * 不阻断打开的提示（任务 C / E-19）：`<root>/.wb-project.lock` 存在、24h 内，
   * 且被另一台电脑或另一个进程占用。打开继续，界面提示一次即可；
   * 强制打开时的 change_log 由 `project.info` 在接管锁时写。
   */
  warning: string | null
}

export interface ProjectOpenCheckOptions {
  /**
   * 已知的注册表身份：
   * - 不传 = 现读注册表；
   * - null = 注册表没有记录（或旧记录没有 entityId），跳过身份比对。
   */
  registryEntityId?: string | null
  /**
   * 是否执行 `PRAGMA integrity_check`。
   * 打开前检查必须做；项目列表为了首屏速度只做轻量检查。
   */
  integrity?: boolean
}

function fail(
  code: ProjectOpenFailureCode,
  reason: string,
  entityId: string | null = null,
): ProjectOpenCheck {
  return { ok: false, code, reason, entityId, warning: null }
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function registryEntityOf(path: string): string | null {
  try {
    return getProject(path)?.entityId ?? null
  } catch {
    // 注册表读不到不该让「打开工程」变成另一个错误；身份比对跳过。
    return null
  }
}

function readProjectManifest(path: string): { manifest: Manifest | null; error: string | null } {
  try {
    return { manifest: readManifest(path), error: null }
  } catch (e) {
    return { manifest: null, error: errText(e) }
  }
}

export function checkProjectOpen(
  root: string,
  opts: ProjectOpenCheckOptions = {},
): ProjectOpenCheck {
  const path = root.trim()
  if (!path) return fail('path_missing', mainI18n.t('mainProjectCore.openCheck.pathEmpty'))

  try {
    if (!statSync(path).isDirectory()) {
      return fail('path_not_directory', mainI18n.t('mainProjectCore.openCheck.pathNotDirectory', { path }))
    }
  } catch {
    return fail('path_missing', mainI18n.t('mainProjectCore.openCheck.pathMissing', { path }))
  }

  const dbPath = join(path, FILES.db)
  if (!existsSync(dbPath)) {
    return fail('db_missing', mainI18n.t('mainProjectCore.openCheck.dbMissing', { path }))
  }

  let db: DatabaseSync | null = null
  try {
    // 打开前只读：绝不能因为一次打开把缺失的库建出来或把库迁移坏。
    db = new DatabaseSync(dbPath, { readOnly: true })
    if (opts.integrity !== false) {
      const row = db.prepare('PRAGMA integrity_check').get() as Record<string, unknown> | undefined
      const integrity = String(row?.integrity_check ?? '').trim()
      if (integrity.toLowerCase() !== 'ok') {
        return fail(
          'db_integrity',
          mainI18n.t('mainProjectCore.openCheck.dbIntegrity', {
            result: integrity || mainI18n.t('mainProjectCore.openCheck.unknownResult'),
          }),
        )
      }
    }
    // 设计 §2 D6：完整性检查之后再跑一次 quick_check。
    // 它是 integrity_check 的快速版本，能先暴露明显的页损坏；失败时给出可操作的提示，
    // 而不是笼统的「打不开」。
    const quickRow = db.prepare('PRAGMA quick_check').get() as Record<string, unknown> | undefined
    const quick = String(quickRow?.quick_check ?? '').trim()
    if (quick.toLowerCase() !== 'ok') {
      return fail(
        'db_quick_check',
        mainI18n.t('mainProjectCore.openCheck.dbQuickCheck', {
          result: quick || mainI18n.t('mainProjectCore.openCheck.unknownResult'),
        }),
      )
    }
    const hit = db
      .prepare(`SELECT 1 AS hit FROM sqlite_master WHERE type = 'table' AND name = 'project'`)
      .get() as { hit?: number } | undefined
    if (!hit?.hit) {
      return fail(
        'db_unreadable',
        mainI18n.t('mainProjectCore.openCheck.dbNotProject', { path }),
      )
    }
  } catch (e) {
    return fail('db_unreadable', mainI18n.t('mainProjectCore.openCheck.dbOpenFailed', { error: errText(e) }))
  } finally {
    try { db?.close() } catch { /* 已关闭 */ }
  }

  const { manifest, error } = readProjectManifest(path)
  if (error) {
    return fail('manifest_invalid', mainI18n.t('mainProjectCore.openCheck.manifestUnreadable', { error }))
  }
  if (!manifest) {
    return fail('manifest_missing', mainI18n.t('mainProjectCore.openCheck.manifestMissing', { path }))
  }
  if (manifest.kind !== 'project') {
    return fail(
      'manifest_invalid',
      mainI18n.t('mainProjectCore.openCheck.manifestKind', { kind: String(manifest.kind) }),
      manifest.entityId,
    )
  }

  const registryEntityId = opts.registryEntityId === undefined
    ? registryEntityOf(path)
    : opts.registryEntityId
  if (registryEntityId && registryEntityId !== manifest.entityId) {
    return fail(
      'identity_mismatch',
      mainI18n.t('mainProjectCore.openCheck.identityMismatch', {
        registry: registryEntityId,
        manifest: manifest.entityId,
      }),
      manifest.entityId,
    )
  }

  // 工程锁只在「24h 内、另一台电脑 / 另一个进程」时给一句提示，**不阻断打开**（任务 C / E-19）；
  // 提示与接管都走 project-lock.ts 的同一套判定。
  const warning = lockWarningOf(readProjectLock(path))

  return { ok: true, code: null, reason: null, entityId: manifest.entityId, warning }
}
