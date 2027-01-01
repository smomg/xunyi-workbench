import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FILES } from './layout.ts'
import mainI18n from '../i18n.ts'

/**
 * 实体夹的账本（DR-2）：`manifest.json` 记 entityId + 各文件哈希。
 * 对账的最坏情况靠它重建（DR-8）。
 */

export const MANIFEST_SCHEMA_VERSION = 1

export type EntityKind = 'project' | 'character' | 'scene' | 'prop' | 'take' | 'delivery'

export interface ManifestFileEntry {
  /** 内容哈希，身份 */
  hash: string
  size: number
  mtimeMs?: number
  /** 文件在本实体里的角色：face / voice / video / thumb / audio … */
  role?: string
}

export interface Manifest {
  schemaVersion: number
  /** 实体身份，与路径无关；改名换夹都不影响 */
  entityId: string
  kind: EntityKind
  /** 文件名 → 记录。键是**别名**，以 hash 为准 */
  files: Record<string, ManifestFileEntry>
  updatedAt: string
}

export function manifestPath(dir: string): string {
  return join(dir, FILES.manifest)
}

export function readManifest(dir: string): Manifest | null {
  const p = manifestPath(dir)
  if (!existsSync(p)) return null
  const m = JSON.parse(readFileSync(p, 'utf8')) as Manifest
  if (typeof m.schemaVersion === 'number' && m.schemaVersion > MANIFEST_SCHEMA_VERSION) {
    throw new Error(
      mainI18n.t('mainProjectCore.manifest.versionTooNew', {
        actual: m.schemaVersion,
        supported: MANIFEST_SCHEMA_VERSION,
        path: p,
      }),
    )
  }
  if (!m.entityId) throw new Error(mainI18n.t('mainProjectCore.manifest.missingEntityId', { path: p }))
  return m
}

export interface WriteManifestInput {
  entityId: string
  kind: EntityKind
  files?: Record<string, ManifestFileEntry>
}

/** 原子写：先落 .tmp 再 rename，避免断电留半截文件。 */
export function writeManifest(dir: string, input: WriteManifestInput): Manifest {
  const manifest: Manifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    entityId: input.entityId,
    kind: input.kind,
    files: input.files ?? {},
    updatedAt: new Date().toISOString(),
  }
  const p = manifestPath(dir)
  const tmp = p + '.tmp'
  writeFileSync(tmp, JSON.stringify(manifest, null, 2), 'utf8')
  renameSync(tmp, p)
  return manifest
}

/** 只更新 files 表，保留 entityId / kind。 */
export function upsertFileEntry(
  dir: string,
  fileName: string,
  entry: ManifestFileEntry,
): Manifest {
  const cur = readManifest(dir)
  if (!cur) throw new Error(mainI18n.t('mainProjectCore.manifest.missing', { dir }))
  const files = { ...cur.files, [fileName]: entry }
  return writeManifest(dir, { entityId: cur.entityId, kind: cur.kind, files })
}
