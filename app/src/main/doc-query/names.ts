/**
 * 资料对象名索引 —— 列表 / 详情要把 biz_id 还原成人能读的名字。
 *
 * 一张小表一张 Map，按分类存；查不到就退回原始 ID。
 * 关系 / 待确认 / 提示词这些“引用别人的对象”靠它显示来源对象名。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { DocCategory } from '@shared/ipc-contract'
import { cut } from './labels.ts'

export type NameMaps = Record<DocCategory, Map<string, string>>

function pad3(n: number): string {
  return String(n).padStart(3, '0')
}

function emptyMaps(): NameMaps {
  return {
    project: new Map(),
    episode: new Map(),
    script: new Map(),
    scene_occurrence: new Map(),
    character: new Map(),
    scene: new Map(),
    prop: new Map(),
    shot: new Map(),
    prompt: new Map(),
    relationship: new Map(),
    issue: new Map(),
    import: new Map(),
  }
}

function fill(
  db: DatabaseSync,
  table: string,
  sql: string,
  map: Map<string, string>,
  label: (r: Record<string, unknown>) => string,
): void {
  if (!tableExists(db, table)) return
  const rows = db.prepare(sql).all() as unknown as Record<string, unknown>[]
  for (const r of rows) {
    const id = String(r.biz_id ?? '')
    if (id) map.set(id, label(r))
  }
}

const tables = new WeakMap<DatabaseSync, Set<string>>()
function tableExists(db: DatabaseSync, table: string): boolean {
  let set = tables.get(db)
  if (!set) {
    const rows = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'doc_%'`)
      .all() as { name?: string }[]
    set = new Set<string>()
    for (const r of rows) if (r.name) set.add(r.name)
    tables.set(db, set)
  }
  return set.has(table)
}

export function loadNameMaps(db: DatabaseSync): NameMaps {
  const maps = emptyMaps()
  fill(db, 'doc_project_info', `SELECT biz_id, name FROM doc_project_info WHERE deleted_at IS NULL`, maps.project,
    (r) => String(r.name ?? r.biz_id ?? ''))
  fill(db, 'doc_episode', `SELECT biz_id, episode_number, title FROM doc_episode WHERE deleted_at IS NULL`, maps.episode,
    (r) => `EP${pad3(Number(r.episode_number) || 0)}${r.title ? ' ' + String(r.title) : ''}`)
  fill(db, 'doc_script', `SELECT biz_id, title FROM doc_script WHERE deleted_at IS NULL`, maps.script,
    (r) => String(r.title ?? r.biz_id ?? ''))
  fill(db, 'doc_scene_occurrence',
    `SELECT biz_id, scene_number, name, location_description FROM doc_scene_occurrence WHERE deleted_at IS NULL`,
    maps.scene_occurrence,
    (r) => {
      const label = String(r.name ?? r.location_description ?? '').trim()
      return label || `第${r.scene_number ?? '?'}场`
    })
  fill(db, 'doc_character', `SELECT biz_id, name FROM doc_character WHERE deleted_at IS NULL`, maps.character,
    (r) => String(r.name ?? r.biz_id ?? ''))
  fill(db, 'doc_scene', `SELECT biz_id, name FROM doc_scene WHERE deleted_at IS NULL`, maps.scene,
    (r) => String(r.name ?? r.biz_id ?? ''))
  fill(db, 'doc_prop', `SELECT biz_id, name FROM doc_prop WHERE deleted_at IS NULL`, maps.prop,
    (r) => String(r.name ?? r.biz_id ?? ''))
  fill(db, 'doc_shot', `SELECT biz_id, shot_number FROM doc_shot WHERE deleted_at IS NULL`, maps.shot,
    (r) => `S${pad3(Number(r.shot_number) || 0)}`)
  fill(db, 'doc_prompt', `SELECT biz_id, purpose, content FROM doc_prompt WHERE deleted_at IS NULL`, maps.prompt,
    (r) => String(r.purpose ?? cut(r.content as string | null, 24) ?? r.biz_id ?? ''))
  fill(db, 'doc_issue', `SELECT biz_id, description FROM doc_issue WHERE deleted_at IS NULL`, maps.issue,
    (r) => cut(r.description as string | null, 30))
  fill(db, 'doc_import_package', `SELECT biz_id, file_name FROM doc_import_package`, maps.import,
    (r) => String(r.file_name ?? r.biz_id ?? ''))
  return maps
}

/** 对象类型（E14 的 PascalCase，也兼容小写 / snake_case）→ 资料分类 */
export function categoryOfObjectType(type: string | null | undefined): DocCategory | null {
  const map: Record<string, DocCategory> = {
    project: 'project',
    episode: 'episode',
    script: 'script',
    sceneoccurrence: 'scene_occurrence',
    character: 'character',
    scene: 'scene',
    prop: 'prop',
    shot: 'shot',
    prompt: 'prompt',
    relationship: 'relationship',
    issue: 'issue',
    import: 'import',
  }
  if (!type) return null
  return map[type.toLowerCase().replace(/_/g, '')] ?? null
}

/** prompt.owner_type 是小写：project / episode / character … */
export function categoryOfOwnerType(type: string | null | undefined): DocCategory | null {
  return categoryOfObjectType(type)
}

/**
 * 关系两端：character_relation 是角色↔角色；asset_reference 是道具→角色；
 * shot_character / shot_prop 的 source 是镜头。
 */
export function relationEndCategory(kind: string | null, end: 'source' | 'target'): DocCategory {
  if (kind === 'asset_reference') return end === 'source' ? 'prop' : 'character'
  if (kind === 'shot_character') return end === 'source' ? 'shot' : 'character'
  if (kind === 'shot_prop') return end === 'source' ? 'shot' : 'prop'
  return 'character'
}

/** 在指定分类里按 biz_id 找名字，找不到退回 ID */
export function nameIn(maps: NameMaps, category: DocCategory, bizId: string | null | undefined): string {
  const id = (bizId ?? '').trim()
  if (!id) return ''
  return maps[category].get(id) ?? id
}
