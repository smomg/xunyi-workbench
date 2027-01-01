/**
 * 交换格式 `operation: clear`（E-34）—— 解析、范围校验、逻辑清空。
 *
 * 语法（Markdown YAML Front Matter；大小写不敏感，逗号支持 , ， 、 ; 空格）：
 *
 *   ---
 *   operation: clear
 *   clear_types: Character, Prop          # 清空这些类型的全部存活资料（可省略）
 *   clear_ids: CHAR_001, PROP_002         # 只清空这些 ID（可省略；可与 types 组合）
 *   ---
 *
 * 规则：
 *   · `clear_types` / `clear_ids` 至少给一个；都给 = 取交集（ID 必须属于指定类型）；
 *   · 只给 `clear_ids` 时按 ID 反查类型；
 *   · 目标集合为空 / 类型非法 / ID 不存在 / 试图清空 Project → 预览直接报错；
 *   · 一次只能清空一个文件声明的范围（多文件清空无法判定合并语义，直接拒绝）；
 *   · 清空 = 逻辑删除（`deleted_at`），行、版本、原始文件都保留，号不复用；
 *   · 预览默认全部 `keep`，**必须用户逐条明确选「清空 / 应用」才执行**。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { ClearScope, DocObjectType } from './types.ts'
import { TABLE_SPEC } from './types.ts'
import mainI18n from '../i18n.ts'

/** 库里的行（列名即 snake_case 字段名）—— 与 preview.ts 的 DbRow 同形 */
type DbRow = Record<string, unknown>

const CLEAR_TYPE_NAMES: Record<string, DocObjectType> = {
  episode: 'Episode',
  episodes: 'Episode',
  script: 'Script',
  scripts: 'Script',
  scene: 'Scene',
  scenes: 'Scene',
  sceneoccurrence: 'SceneOccurrence',
  sceneoccurrences: 'SceneOccurrence',
  character: 'Character',
  characters: 'Character',
  prop: 'Prop',
  props: 'Prop',
  shot: 'Shot',
  shots: 'Shot',
  prompt: 'Prompt',
  prompts: 'Prompt',
  relationship: 'Relationship',
  relationships: 'Relationship',
  issue: 'Issue',
  issues: 'Issue',
}

function normalizeTypeToken(raw: string): string {
  return raw.replace(/[\s_-]/g, '').toLowerCase()
}

function splitTokens(raw: unknown): string[] {
  return String(raw ?? '')
    .split(/[\s,，、;；]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/** 解析 "Character, Prop" / "EP001_SH001, ..." 这类声明；保留输入顺序并去重。 */
export function parseClearTypes(raw: unknown): { types: DocObjectType[]; bad: string[] } {
  const types: DocObjectType[] = []
  const bad: string[] = []
  for (const token of splitTokens(raw)) {
    const type = CLEAR_TYPE_NAMES[normalizeTypeToken(token)]
    if (!type) {
      bad.push(token)
      continue
    }
    if (!types.includes(type)) types.push(type)
  }
  return { types, bad }
}

export function parseClearIds(raw: unknown): string[] {
  const ids: string[] = []
  for (const token of splitTokens(raw)) {
    if (!ids.includes(token)) ids.push(token)
  }
  return ids
}

export type ClearScopeParseResult =
  | { ok: true; scope: ClearScope }
  | { ok: false; reason: string }

/**
 * 解析并做静态校验（不查库）。`meta.operation` 必须已经等于 clear。
 * 返回的 scope 是规范化后的类型 + ID。
 */
export function parseClearScope(meta: {
  clearTypes?: string
  clearIds?: string
}): ClearScopeParseResult {
  const { types, bad } = parseClearTypes(meta.clearTypes)
  if (bad.length > 0) {
    return {
      ok: false,
      reason: mainI18n.t('mainDocs.clear.unknownTypes', {
        types: bad.join(mainI18n.t('mainDocs.common.listSeparator')),
        options: Object.keys(TABLE_SPEC)
          .filter((t) => t !== 'Project')
          .join(' / '),
      }),
    }
  }
  if (types.includes('Project' as DocObjectType)) {
    return { ok: false, reason: mainI18n.t('mainDocs.clear.projectSingleton') }
  }
  const ids = parseClearIds(meta.clearIds)
  if (types.length === 0 && ids.length === 0) {
    return {
      ok: false,
      reason: mainI18n.t('mainDocs.clear.scopeRequired'),
    }
  }
  return { ok: true, scope: { types, ids } }
}

export interface ClearTarget {
  type: DocObjectType
  bizId: string
  row: DbRow
}

export type ClearTargetsResult =
  | { ok: true; targets: ClearTarget[] }
  | { ok: false; reason: string }

function aliveRow(db: DatabaseSync, type: DocObjectType, bizId: string): DbRow | undefined {
  const spec = TABLE_SPEC[type]
  return db
    .prepare(`SELECT * FROM ${spec.table} WHERE biz_id = ? AND deleted_at IS NULL`)
    .get(bizId) as DbRow | undefined
}

function aliveRowsOfType(db: DatabaseSync, type: DocObjectType): DbRow[] {
  const spec = TABLE_SPEC[type]
  return db
    .prepare(`SELECT * FROM ${spec.table} WHERE deleted_at IS NULL ORDER BY id`)
    .all() as DbRow[]
}

/**
 * 把声明范围解析成具体的存活对象。任何一条 ID 找不到、或最终目标为空都报错；
 * 不做"跳过不存在的 ID"的静默处理。
 */
export function collectClearTargets(db: DatabaseSync, scope: ClearScope): ClearTargetsResult {
  const { types, ids } = scope
  if (types.length === 0 && ids.length === 0) {
    return { ok: false, reason: mainI18n.t('mainDocs.clear.emptyScope') }
  }

  const targets: ClearTarget[] = []
  const seen = new Set<string>()
  const notFound: string[] = []

  if (types.length > 0) {
    const idSet = new Set(ids)
    for (const type of types) {
      for (const row of aliveRowsOfType(db, type)) {
        const bizId = String(row.biz_id ?? '')
        if (!bizId) continue
        if (idSet.size > 0 && !idSet.has(bizId)) continue
        const key = `${type}:${bizId}`
        if (seen.has(key)) continue
        seen.add(key)
        targets.push({ type, bizId, row })
      }
    }
    // 指定了 ID 但不在这些类型里 → 明确报错
    for (const id of ids) {
      const hit = targets.some((t) => t.bizId === id)
      if (!hit) notFound.push(id)
    }
  } else {
    // 只给 ID：按 ID 反查类型（跨全部非 Project 类型）
    for (const id of ids) {
      let found: ClearTarget | null = null
      for (const type of Object.keys(TABLE_SPEC) as DocObjectType[]) {
        if (type === 'Project') continue
        const row = aliveRow(db, type, id)
        if (!row) continue
        if (found) {
          return { ok: false, reason: mainI18n.t('mainDocs.clear.idAmbiguous', { id }) }
        }
        found = { type, bizId: id, row }
      }
      if (found) {
        targets.push(found)
        seen.add(`${found.type}:${id}`)
      } else notFound.push(id)
    }
  }

  if (notFound.length > 0) {
    return {
      ok: false,
      reason: mainI18n.t('mainDocs.clear.idsMissing', {
        ids: notFound.join(mainI18n.t('mainDocs.common.listSeparator')),
      }),
    }
  }
  if (targets.length === 0) {
    return { ok: false, reason: mainI18n.t('mainDocs.clear.noTargets') }
  }
  return { ok: true, targets }
}

/**
 * 逻辑删除一条资料（调用方必须已在事务里）。行保留、号在 `doc_id_index` 标 deleted。
 * 返回整数主键给 change_log.entityId 用。
 */
export function logicallyDeleteDoc(
  db: DatabaseSync,
  type: DocObjectType,
  bizId: string,
): number | null {
  const spec = TABLE_SPEC[type]
  const row = db
    .prepare(`SELECT id FROM ${spec.table} WHERE biz_id = ? AND deleted_at IS NULL`)
    .get(bizId) as { id?: number } | undefined
  if (!row) return null
  const now = Date.now()
  if (type === 'Relationship') {
    db.prepare(`UPDATE ${spec.table} SET deleted_at = ? WHERE biz_id = ?`).run(now, bizId)
  } else {
    db.prepare(`UPDATE ${spec.table} SET deleted_at = ?, updated_at = ? WHERE biz_id = ?`)
      .run(now, now, bizId)
  }
  db.prepare(
    `INSERT INTO doc_id_index(object_type, biz_id, object_name, status)
     VALUES(?,?, NULL, 'deleted')
     ON CONFLICT(object_type, biz_id) DO UPDATE SET status = 'deleted'`,
  ).run(type, bizId)
  return Number.isFinite(Number(row.id)) ? Number(row.id) : null
}

/** 记录来源说明，写进 change_log.note；`reason` 是用户可读的补充。 */
export function clearReason(packageBizId: string, reason?: string): string {
  const suffix = reason && reason.trim()
    ? mainI18n.t('mainDocs.clear.reasonSuffix', { reason: reason.trim() })
    : ''
  return mainI18n.t('mainDocs.clear.reason', { packageId: packageBizId, suffix })
}
