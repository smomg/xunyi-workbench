/**
 * 「当前项目已存在对象与 ID 索引」—— E14-A 5.5 的 ID_Index 只读视图。
 *
 * 只列**现有**资料（deleted_at IS NULL），九类主要对象（E14-A 2.1）：
 * Project / Episode / Script / SceneOccurrence / Character / Scene / Prop / Shot / Prompt。
 * status 一律 active：逻辑删除的对象不再出现在索引里（仍由 doc_id_index 保证号不复用）。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { GuideIndexEntry } from '../../shared/ai-instructions.ts'

interface IndexSource {
  /** E14-A 的对象英文标识 */
  type: string
  table: string
  /** 人读名称表达式 */
  name: string
}

const SOURCES: readonly IndexSource[] = [
  { type: 'Project', table: 'doc_project_info', name: `COALESCE(NULLIF(name, ''), biz_id)` },
  { type: 'Episode', table: 'doc_episode', name: `COALESCE(NULLIF(title, ''), biz_id)` },
  { type: 'Script', table: 'doc_script', name: `COALESCE(NULLIF(title, ''), biz_id)` },
  {
    type: 'SceneOccurrence',
    table: 'doc_scene_occurrence',
    name: `COALESCE(NULLIF(name, ''), NULLIF(location_description, ''), biz_id)`,
  },
  { type: 'Character', table: 'doc_character', name: `COALESCE(NULLIF(name, ''), biz_id)` },
  { type: 'Scene', table: 'doc_scene', name: `COALESCE(NULLIF(name, ''), biz_id)` },
  { type: 'Prop', table: 'doc_prop', name: `COALESCE(NULLIF(name, ''), biz_id)` },
  { type: 'Shot', table: 'doc_shot', name: `COALESCE(NULLIF(shot_description, ''), biz_id)` },
  { type: 'Prompt', table: 'doc_prompt', name: `COALESCE(NULLIF(purpose, ''), substr(content, 1, 40), biz_id)` },
]

/** 索引行是单行文本：换行折成空格，其余原样 */
function flat(v: unknown): string {
  return String(v ?? '').replace(/\s+/g, ' ').trim()
}

export function projectAppendixEntries(db: DatabaseSync): GuideIndexEntry[] {
  const out: GuideIndexEntry[] = []
  for (const src of SOURCES) {
    const rows = db
      .prepare(`SELECT biz_id, ${src.name} AS object_name FROM ${src.table} WHERE deleted_at IS NULL ORDER BY biz_id`)
      .all() as { biz_id: string; object_name: string | null }[]
    for (const row of rows) {
      out.push({
        objectType: src.type,
        objectId: flat(row.biz_id),
        objectName: flat(row.object_name) || flat(row.biz_id),
        status: 'active',
      })
    }
  }
  return out
}
