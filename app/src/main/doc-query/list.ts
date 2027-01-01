/**
 * 资料中心列表 —— 按分类读 doc_*（只读）。
 *
 * 返回给 Renderer 的每一行只有 id / type / name / sub / updatedAt，
 * 具体字段在 `doc.detail` 里按 biz_id 取。
 * 关键词在内存里过滤（数据量小，且关系/引用名是 join 出来的，SQL LIKE 反而绕）。
 */

import type { DatabaseSync } from 'node:sqlite'
import { isShotDurationMissing } from '../../shared/shot-rules.ts'
import type { DocCategory, DocListRow } from '@shared/ipc-contract'
import {
  OBJECT_TYPE_LABEL,
  OWNER_TYPE_LABEL,
  RELATION_KIND_LABEL,
  cut,
  formatLabel,
  guideEnumLabel,
  importStatusLabel,
  issueStatusLabel,
  objectTypeLabel,
  promptTypeLabel,
  relationTypeLabel,
  renderValue,
  summaryLabel,
} from './labels.ts'
import {
  categoryOfObjectType,
  categoryOfOwnerType,
  loadNameMaps,
  nameIn,
  relationEndCategory,
} from './names.ts'
import mainI18n from '../i18n.ts'

const LIMIT = 1000

function text(v: unknown): string {
  return v === null || v === undefined ? '' : String(v)
}

function num(v: unknown): number {
  return Number(v) || 0
}

function pad3(n: number): string {
  return String(n).padStart(3, '0')
}

function joinParts(parts: (string | null | undefined)[], sep = ' · '): string {
  return parts.map((p) => (p ?? '').trim()).filter(Boolean).join(sep)
}

function query(db: DatabaseSync, sql: string): Record<string, unknown>[] {
  return db.prepare(sql).all() as unknown as Record<string, unknown>[]
}

function projectRows(db: DatabaseSync): DocListRow[] {
  return query(db, `SELECT biz_id, name, project_type, description, updated_at
    FROM doc_project_info WHERE deleted_at IS NULL ORDER BY id LIMIT ${LIMIT}`).map((r) => ({
    id: text(r.biz_id),
    type: OBJECT_TYPE_LABEL.Project,
    name: text(r.name) || text(r.biz_id),
    sub: joinParts([text(r.project_type), cut(text(r.description), 50)]),
    updatedAt: num(r.updated_at),
  }))
}

function episodeRows(db: DatabaseSync): DocListRow[] {
  return query(db, `SELECT biz_id, episode_number, title, summary, updated_at
                    FROM doc_episode WHERE deleted_at IS NULL
                    ORDER BY episode_number LIMIT ${LIMIT}`).map((r) => {
    const ep = `EP${pad3(num(r.episode_number))}`
    return {
      id: text(r.biz_id),
      type: OBJECT_TYPE_LABEL.Episode,
      name: text(r.title) || ep,
      sub: joinParts([ep, cut(text(r.summary), 50)]),
      updatedAt: num(r.updated_at),
    }
  })
}

function scriptRows(db: DatabaseSync): DocListRow[] {
  const maps = loadNameMaps(db)
  return query(db, `SELECT biz_id, episode_biz_id, title, content_format, source_name, updated_at
                    FROM doc_script WHERE deleted_at IS NULL ORDER BY id DESC LIMIT ${LIMIT}`).map((r) => ({
    id: text(r.biz_id),
    type: formatLabel(text(r.content_format) || null),
    name: text(r.title) || text(r.biz_id),
    sub: joinParts([
      nameIn(maps, 'episode', text(r.episode_biz_id)),
      text(r.source_name),
    ]),
    updatedAt: num(r.updated_at),
  }))
}

function sceneOccurrenceRows(db: DatabaseSync): DocListRow[] {
  const maps = loadNameMaps(db)
  const rows = query(db, `SELECT o.biz_id, o.episode_biz_id, o.scene_biz_id, o.scene_number,
                                 o.name, o.location_description, o.updated_at,
                                 e.episode_number, e.title AS ep_title, sc.name AS scene_name
                          FROM doc_scene_occurrence o
                          LEFT JOIN doc_episode e ON e.biz_id = o.episode_biz_id
                          LEFT JOIN doc_scene sc ON sc.biz_id = o.scene_biz_id
                          WHERE o.deleted_at IS NULL
                          ORDER BY e.episode_number, o.scene_number, o.id LIMIT ${LIMIT}`)
  return rows.map((r) => {
    const no = num(r.scene_number)
    // 迁移 32：优先场次 name；没有则回退地点描述，再没有才用编号
    const desc = cut(text(r.name), 30) || cut(text(r.location_description), 30)
    return {
      id: text(r.biz_id),
      type: OBJECT_TYPE_LABEL.SceneOccurrence,
      name: desc || (no > 0
        ? mainI18n.t('mainDocEdit.list.sceneOccurrenceName', { number: no })
        : text(r.biz_id)),
      sub: joinParts([
        nameIn(maps, 'episode', text(r.episode_biz_id)),
        text(r.scene_name),
      ]),
      updatedAt: num(r.updated_at),
    }
  })
}

function characterRows(db: DatabaseSync): DocListRow[] {
  return query(db, `SELECT biz_id, name, aliases, gender, identity, updated_at
    FROM doc_character WHERE deleted_at IS NULL
                    ORDER BY name COLLATE NOCASE LIMIT ${LIMIT}`).map((r) => ({
    id: text(r.biz_id),
    type: OBJECT_TYPE_LABEL.Character,
    name: text(r.name) || text(r.biz_id),
    sub: joinParts([
      text(r.identity),
      text(r.gender),
      renderValue('aliases', r.aliases),
    ]),
    updatedAt: num(r.updated_at),
  }))
}

function sceneRows(db: DatabaseSync): DocListRow[] {
  return query(db, `SELECT biz_id, name, location_type, description, updated_at
    FROM doc_scene WHERE deleted_at IS NULL
                    ORDER BY name COLLATE NOCASE LIMIT ${LIMIT}`).map((r) => ({
    id: text(r.biz_id),
    type: OBJECT_TYPE_LABEL.Scene,
    name: text(r.name) || text(r.biz_id),
    sub: joinParts([text(r.location_type), cut(text(r.description), 50)]),
    updatedAt: num(r.updated_at),
  }))
}

function propRows(db: DatabaseSync): DocListRow[] {
  return query(db, `SELECT biz_id, name, category, description, updated_at
    FROM doc_prop WHERE deleted_at IS NULL
                    ORDER BY name COLLATE NOCASE LIMIT ${LIMIT}`).map((r) => ({
    id: text(r.biz_id),
    type: OBJECT_TYPE_LABEL.Prop,
    name: text(r.name) || text(r.biz_id),
    sub: joinParts([text(r.category), cut(text(r.description), 50)]),
    updatedAt: num(r.updated_at),
  }))
}

function shotRows(db: DatabaseSync): DocListRow[] {
  const maps = loadNameMaps(db)
  const rows = query(db, `SELECT s.biz_id, s.episode_biz_id, s.shot_number, s.shot_description,
                                 s.shot_size, s.duration, s.updated_at, e.episode_number
                          FROM doc_shot s
                          LEFT JOIN doc_episode e ON e.biz_id = s.episode_biz_id
                          WHERE s.deleted_at IS NULL
                          ORDER BY e.episode_number, s.shot_number, s.id LIMIT ${LIMIT}`)
  return rows.map((r) => {
    const code = `S${pad3(num(r.shot_number))}`
    const desc = cut(text(r.shot_description), 30)
    return {
      id: text(r.biz_id),
      type: guideEnumLabel('shot_size', text(r.shot_size)) || OBJECT_TYPE_LABEL.Shot,
      name: desc ? `${code} ${desc}` : code,
      sub: joinParts([
        nameIn(maps, 'episode', text(r.episode_biz_id)),
        // 硬约束 1：历史 null / 0 不装成「有时长」，按「待补时长」标出来
        isShotDurationMissing(r.duration)
          ? mainI18n.t('mainDocEdit.list.durationMissing')
          : mainI18n.t('mainDocEdit.list.durationSeconds', { seconds: text(r.duration) }),
      ]),
      updatedAt: num(r.updated_at),
    }
  })
}

function promptRows(db: DatabaseSync): DocListRow[] {
  const maps = loadNameMaps(db)
  return query(db, `SELECT biz_id, owner_type, owner_biz_id, prompt_type, purpose, content, updated_at
                    FROM doc_prompt WHERE deleted_at IS NULL ORDER BY id DESC LIMIT ${LIMIT}`).map((r) => {
    const ownerCat = categoryOfOwnerType(text(r.owner_type))
    const ownerName = ownerCat ? nameIn(maps, ownerCat, text(r.owner_biz_id)) : text(r.owner_biz_id)
    return {
      id: text(r.biz_id),
      type: promptTypeLabel(text(r.prompt_type) || null),
      name: text(r.purpose) || cut(text(r.content), 40) || text(r.biz_id),
      sub: joinParts([OWNER_TYPE_LABEL[text(r.owner_type)] ?? text(r.owner_type), ownerName]),
      updatedAt: num(r.updated_at),
    }
  })
}

function relationshipRows(db: DatabaseSync): DocListRow[] {
  const maps = loadNameMaps(db)
  return query(db, `SELECT biz_id, relation_kind, source_biz_id, target_biz_id,
                           relation_type, description, created_at
                    FROM doc_relationship WHERE deleted_at IS NULL
                    ORDER BY id DESC LIMIT ${LIMIT}`).map((r) => {
    const kind = text(r.relation_kind)
    const source = nameIn(maps, relationEndCategory(kind, 'source'), text(r.source_biz_id))
    const target = nameIn(maps, relationEndCategory(kind, 'target'), text(r.target_biz_id))
    const arrow = `${source || text(r.source_biz_id)} → ${target || text(r.target_biz_id)}`
    return {
      id: text(r.biz_id),
      type: RELATION_KIND_LABEL[kind] ?? OBJECT_TYPE_LABEL.Relationship,
      name: relationTypeLabel(kind || null, text(r.relation_type)),
      sub: joinParts([arrow, cut(text(r.description), 40)]),
      updatedAt: num(r.created_at),
    }
  })
}

function issueRows(db: DatabaseSync): DocListRow[] {
  const maps = loadNameMaps(db)
  return query(db, `SELECT biz_id, object_type, object_biz_id, field_path, issue_type,
                           description, status, updated_at
                    FROM doc_issue WHERE deleted_at IS NULL ORDER BY id DESC LIMIT ${LIMIT}`).map((r) => {
    const objType = text(r.object_type)
    const cat = categoryOfObjectType(objType)
    const objName = cat ? nameIn(maps, cat, text(r.object_biz_id)) : text(r.object_biz_id)
    return {
      id: text(r.biz_id),
      type: issueStatusLabel(text(r.status)),
      name: cut(text(r.description), 48) || text(r.biz_id),
      sub: joinParts([
        objectTypeLabel(objType),
        objName,
        text(r.field_path) || text(r.issue_type),
      ]),
      updatedAt: num(r.updated_at),
    }
  })
}

function summaryText(raw: string): string {
  if (!raw) return ''
  try {
    const o = JSON.parse(raw) as Record<string, unknown>
    const parts: string[] = []
    for (const key of ['create', 'update', 'skip', 'conflict', 'error'] as const) {
      const n = Number(o[key])
      if (Number.isFinite(n) && n !== 0) parts.push(`${summaryLabel(key)} ${n}`)
    }
    return parts.join(' · ')
  } catch {
    return ''
  }
}

function importRows(db: DatabaseSync): DocListRow[] {
  return query(db, `SELECT biz_id, file_name, file_format, import_mode, status,
                           summary_json, created_at, confirmed_at
                    FROM doc_import_package ORDER BY id DESC LIMIT ${LIMIT}`).map((r) => ({
    id: text(r.biz_id),
    type: formatLabel(text(r.file_format) || null),
    name: text(r.file_name) || text(r.biz_id),
    sub: joinParts([
      importStatusLabel(text(r.status)),
      summaryText(text(r.summary_json)),
    ]),
    updatedAt: num(r.confirmed_at) || num(r.created_at),
  }))
}

const BUILDERS: Record<DocCategory, (db: DatabaseSync) => DocListRow[]> = {
  project: projectRows,
  episode: episodeRows,
  script: scriptRows,
  scene_occurrence: sceneOccurrenceRows,
  character: characterRows,
  scene: sceneRows,
  prop: propRows,
  shot: shotRows,
  prompt: promptRows,
  relationship: relationshipRows,
  issue: issueRows,
  import: importRows,
}

export function listDocs(
  db: DatabaseSync,
  opts: { category: DocCategory; keyword?: string },
): DocListRow[] {
  const builder = BUILDERS[opts.category]
  if (!builder) {
    throw new Error(mainI18n.t('mainDocEdit.list.unknownCategory', { category: opts.category }))
  }
  const rows = builder(db)
  const keyword = (opts.keyword ?? '').trim().toLowerCase()
  if (!keyword) return rows
  return rows.filter((r) =>
    `${r.id} ${r.type} ${r.name} ${r.sub}`.toLowerCase().includes(keyword),
  )
}

/** 给未来可能的分页留个形状（当前固定上限 1000） */
export const DOC_LIST_LIMIT = LIMIT
