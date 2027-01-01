/**
 * 正式 ID 分配 —— 新建资料时由系统发号，用户看不见临时 ID。
 *
 * 规则（《01-资料模型与导入设计》§3 + E14-A）：
 *   project         PROJECT_001（单例）
 *   episode         EP00N（= episode_number 补零）
 *   script          SCRIPT_00N
 *   character       CHAR_00N
 *   scene           SCENE_00N
 *   prop            PROP_00N
 *   scene_occurrence EP00N_OCC00N（所属集）
 *   shot            EP00N_SH00N（所属集内递增）
 *   prompt          PROMPT_00N
 *   relationship    REL_00N
 *   issue           ISSUE_00N
 *
 * 已用过的号也登记在 `doc_id_index`，删掉的对象**不复用它的号**。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { DocCategory } from '@shared/ipc-contract'
import type { CategoryMeta } from './meta.ts'
import mainI18n from '../i18n.ts'

function pad3(n: number): string {
  return String(n).padStart(3, '0')
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function maxSuffix(ids: Iterable<string>, prefix: string): number {
  const re = new RegExp(`^${escapeRe(prefix)}(\\d+)$`)
  let max = 0
  for (const id of ids) {
    const m = re.exec(id)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return max
}

function tableIds(db: DatabaseSync, meta: CategoryMeta): string[] {
  const rows = db.prepare(`SELECT biz_id FROM ${meta.table}`).all() as { biz_id?: string }[]
  return rows.map((r) => String(r.biz_id ?? '')).filter(Boolean)
}

function indexIds(db: DatabaseSync, meta: CategoryMeta): string[] {
  const rows = db
    .prepare(`SELECT biz_id FROM doc_id_index WHERE object_type = ?`)
    .all(meta.type) as { biz_id?: string }[]
  return rows.map((r) => String(r.biz_id ?? '')).filter(Boolean)
}

/** 表里 + 索引里用过的全部 ID（分配时避开） */
export function usedIds(db: DatabaseSync, meta: CategoryMeta): Set<string> {
  return new Set([...tableIds(db, meta), ...indexIds(db, meta)])
}

export interface AllocInput {
  /** 已解析好的所属分集 biz_id（shot / scene_occurrence 用） */
  episodeBizId?: string | null
  /** 用户填的集数（episode 用）；没填就自动往下排 */
  episodeNumber?: number | null
}

export interface AllocResult {
  bizId: string
  /** 创建时要一起写进表的自动列（episode_number / shot_number） */
  auto: Record<string, number>
}

function nextWithPrefix(ids: Set<string>, prefix: string): string {
  let n = maxSuffix(ids, prefix) + 1
  while (ids.has(`${prefix}${pad3(n)}`)) n++
  return `${prefix}${pad3(n)}`
}

function mapByEpisode(db: DatabaseSync, table: string, epBiz: string): string[] {
  const rows = db
    .prepare(`SELECT biz_id FROM ${table} WHERE episode_biz_id = ?`)
    .all(epBiz) as { biz_id?: string }[]
  return rows.map((r) => String(r.biz_id ?? '')).filter(Boolean)
}

/** 分配正式 ID。创建失败（校验/事务回滚）不会留下号 —— 号只在这里算，不落库。 */
export function allocateId(
  db: DatabaseSync,
  meta: CategoryMeta,
  input: AllocInput = {},
): AllocResult {
  const used = usedIds(db, meta)

  switch (meta.category) {
    case 'project':
      return { bizId: 'PROJECT_001', auto: {} }

    case 'episode': {
      const rows = db
        .prepare(`SELECT episode_number FROM doc_episode`)
        .all() as { episode_number?: number }[]
      let n = Number(input.episodeNumber ?? 0)
      if (!Number.isFinite(n) || n <= 0) {
        n = rows.reduce((m, r) => Math.max(m, Number(r.episode_number) || 0), 0) + 1
      }
      let bizId = `EP${pad3(n)}`
      // 号被占（导入时集号与 ID 不匹配的旧数据）就继续往后找，别改用户的集数
      let guard = 0
      while (used.has(bizId) && guard++ < 10000) {
        n += 1
        bizId = `EP${pad3(n)}`
      }
      return { bizId, auto: { episode_number: n } }
    }

    case 'scene_occurrence': {
      const ep = (input.episodeBizId ?? '').trim()
      if (!ep) throw new Error(mainI18n.t('mainDocEdit.ids.sceneOccurrenceNeedsEpisode'))
      const ids = new Set([
        ...used,
        ...mapByEpisode(db, 'doc_scene_occurrence', ep),
      ])
      const prefix = `${ep}_OCC`
      let n = maxSuffix(ids, prefix) + 1
      let bizId = `${prefix}${pad3(n)}`
      while (ids.has(bizId)) bizId = `${prefix}${pad3(++n)}`
      return { bizId, auto: {} }
    }

    case 'shot': {
      const ep = (input.episodeBizId ?? '').trim()
      if (!ep) throw new Error(mainI18n.t('mainDocEdit.ids.shotNeedsEpisode'))
      const rows = db
        .prepare(`SELECT shot_number FROM doc_shot WHERE episode_biz_id = ?`)
        .all(ep) as { shot_number?: number }[]
      let n = rows.reduce((m, r) => Math.max(m, Number(r.shot_number) || 0), 0) + 1
      const prefix = `${ep}_SH`
      let bizId = `${prefix}${pad3(n)}`
      while (used.has(bizId)) bizId = `${prefix}${pad3(++n)}`
      return { bizId, auto: { shot_number: n } }
    }

    default: {
      const prefix: Partial<Record<DocCategory, string>> = {
        script: 'SCRIPT_',
        character: 'CHAR_',
        scene: 'SCENE_',
        prop: 'PROP_',
        prompt: 'PROMPT_',
        relationship: 'REL_',
        issue: 'ISSUE_',
      }
      const p = prefix[meta.category]
      if (!p) throw new Error(mainI18n.t('mainDocEdit.ids.unknownCategoryRule', { category: meta.category }))
      return { bizId: nextWithPrefix(used, p), auto: {} }
    }
  }
}

/** 把正式 ID 登记进 doc_id_index（active），让号永不复用 */
export function registerId(
  db: DatabaseSync,
  meta: CategoryMeta,
  bizId: string,
  name: string,
): void {
  db.prepare(
    `INSERT INTO doc_id_index(object_type, biz_id, object_name, status)
     VALUES(?,?,?, 'active')
     ON CONFLICT(object_type, biz_id) DO UPDATE SET object_name = excluded.object_name,
                                                    status = 'active'`,
  ).run(meta.type, bizId, name)
}

/** 删除时只把号标成 deleted，行留着 —— 之后分配 ID 仍会避开它 */
export function retireId(db: DatabaseSync, meta: CategoryMeta, bizId: string): void {
  db.prepare(
    `INSERT INTO doc_id_index(object_type, biz_id, object_name, status)
     VALUES(?,?, NULL, 'deleted')
     ON CONFLICT(object_type, biz_id) DO UPDATE SET status = 'deleted'`,
  ).run(meta.type, bizId)
}
