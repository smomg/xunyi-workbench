/**
 * 预览 —— 与 doc_* 现有资料比对，产出 create / update / skip / conflict / clear / error。
 *
 * 只写 `doc_import_package` 与 `doc_import_record`（预览本身可回看、可审计），
 * **不动任何 doc_ 资料表**。用户确认后再走 commit。
 *
 * 比对规则：
 *   - 同 ID 内容一致 → skip
 *   - 同 ID 内容不同 → update（用户可逐条保留旧值）
 *   - 会造成唯一约束冲突 / ID 已被别的类型占用 → conflict
 *   - 对象内部数组由非空变空 → clear（默认保留旧值，需显式选择）
 *   - 校验不通过 → error
 */

import type { DatabaseSync } from 'node:sqlite'
import type {
  DocObjectType,
  ExchangeDoc,
  ExchangeObject,
  ImportFileDraft,
  ImportIssueDraft,
  PreviewAction,
  PreviewField,
  PreviewItem,
  PreviewResult,
  PreviewSummary,
} from './types.ts'
import type { ImportMode } from './import-mode.ts'
import type { ClearScope } from './types.ts'
import { CATEGORY_OF_TYPE, OBJECT_ORDER, TABLE_SPEC, mapKey, objectsOf } from './types.ts'
import { collapseDuplicateObjects, strField } from './normalize.ts'
import { validate } from './validate.ts'
import { dedupeRelationships } from './json.ts'
import type { ClearTarget } from './clear.ts'
import { sha256Text } from '../project/hash.ts'
import { withTransaction } from '../db/change-log.ts'
import mainI18n from '../i18n.ts'

const REF_TARGET_PREVIEW: Record<string, DocObjectType> = {
  episode_biz_id: 'Episode',
  scene_biz_id: 'Scene',
  scene_occurrence_biz_id: 'SceneOccurrence',
}

const ANY_REF_PREVIEW = new Set(['owner_biz_id', 'source_biz_id', 'target_biz_id', 'object_biz_id'])

/** 预览比对前把引用换成正式 ID（否则 TMP_ → 正式 的同一对象会被误判成 update） */
function resolvePreviewRef(db: DatabaseSync, field: string, value: string): string | null {
  if (ANY_REF_PREVIEW.has(field)) {
    for (const type of OBJECT_ORDER) {
      const hit = lookupExistingId(db, type, value)
      if (hit) return hit
    }
    return null
  }
  const target = REF_TARGET_PREVIEW[field]
  if (!target) return null
  return lookupExistingId(db, target, value)
}

/** 库里的行（列名即 snake_case 字段名） */
export type DbRow = Record<string, unknown>

const JSON_COLUMNS = new Set<string>()
for (const spec of Object.values(TABLE_SPEC)) {
  for (const c of spec.jsonColumns) JSON_COLUMNS.add(c)
}

/** 读取某个对象的现有行（Project 用 id=1）；逻辑删除的行不算存在。 */
export function readRow(db: DatabaseSync, type: DocObjectType, bizId: string): DbRow | undefined {
  if (type === 'Project') {
    return db.prepare(`SELECT * FROM doc_project_info WHERE id = 1 AND deleted_at IS NULL`).get() as
      | DbRow
      | undefined
  }
  return db
    .prepare(`SELECT * FROM ${TABLE_SPEC[type].table} WHERE biz_id = ? AND deleted_at IS NULL`)
    .get(bizId) as DbRow | undefined
}

/** Project 是单例：库里有行就算同一个项目（ID 只是别名）。 */
function existingProjectId(db: DatabaseSync): string | null {
  const row = readRow(db, 'Project', '')
  return row ? String(row.biz_id) : null
}

/**
 * 交换 ID → 库里正式 ID。
 * 先按 biz_id 直查；再查 doc_id_index 的别名行（第一次导入时登记的 TMP_ → 正式）。
 */
export function lookupExistingId(
  db: DatabaseSync,
  type: DocObjectType,
  sourceId: string,
): string | null {
  const alive = (id: string): string | null => {
    const hit = type === 'Project'
      ? db.prepare(`SELECT 1 AS ok FROM doc_project_info WHERE id = 1 AND deleted_at IS NULL`).get()
      : db
        .prepare(`SELECT 1 AS ok FROM ${TABLE_SPEC[type].table} WHERE biz_id = ? AND deleted_at IS NULL`)
        .get(id)
    return hit ? id : null
  }
  if (type === 'Project') {
    const row = readRow(db, 'Project', sourceId)
    if (row && String(row.biz_id) === sourceId) return sourceId
    const alias = db
      .prepare(`SELECT object_name FROM doc_id_index WHERE object_type = 'alias:Project' AND biz_id = ?`)
      .get(sourceId) as { object_name?: string } | undefined
    return alias?.object_name ? alive(String(alias.object_name)) : null
  }
  const direct = db
    .prepare(`SELECT biz_id FROM ${TABLE_SPEC[type].table} WHERE biz_id = ? AND deleted_at IS NULL`)
    .get(sourceId) as { biz_id?: string } | undefined
  if (direct?.biz_id) return String(direct.biz_id)
  const alias = db
    .prepare(`SELECT object_name FROM doc_id_index WHERE object_type = ? AND biz_id = ?`)
    .get(`alias:${type}`, sourceId) as { object_name?: string } | undefined
  return alias?.object_name ? alive(String(alias.object_name)) : null
}

/**
 * 库中已有对象的类型（含 TMP 别名）：
 * `ID → DocObjectType`，关系两端类型校验用（只看逻辑未删的行）。
 */
export function listKnownIdTypes(db: DatabaseSync): Map<string, DocObjectType> {
  const out = new Map<string, DocObjectType>()
  for (const type of OBJECT_ORDER) {
    const rows = db
      .prepare(`SELECT biz_id AS id FROM ${TABLE_SPEC[type].table} WHERE deleted_at IS NULL`)
      .all()
    for (const r of rows as { id?: string }[]) {
      if (r.id) out.set(String(r.id), type)
    }
  }
  const alias = db
    .prepare(`SELECT object_type, biz_id FROM doc_id_index WHERE object_type LIKE 'alias:%'`)
    .all() as { object_type?: string; biz_id?: string }[]
  for (const r of alias) {
    const type = String(r.object_type ?? '').slice('alias:'.length) as DocObjectType
    if (!(type in TABLE_SPEC) || !r.biz_id) continue
    out.set(String(r.biz_id), type)
  }
  return out
}

/** 库中已有的全部业务 ID（含别名），用于"引用可以指向之前导入的对象" */
export function listKnownIds(db: DatabaseSync): Set<string> {
  const out = new Set<string>()
  for (const type of OBJECT_ORDER) {
    const spec = TABLE_SPEC[type]
    const rows = db
      .prepare(`SELECT biz_id AS id FROM ${spec.table} WHERE deleted_at IS NULL`)
      .all()
    for (const r of rows as { id?: string }[]) {
      if (r.id) out.add(String(r.id))
    }
  }
  const alias = db.prepare(`SELECT biz_id FROM doc_id_index`).all()
  for (const r of alias as { biz_id?: string }[]) {
    if (r.biz_id) out.add(String(r.biz_id))
  }
  return out
}

function show(v: unknown): string {
  if (v === null || v === undefined) return ''
  if (Array.isArray(v) || typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

function isEmptyArray(v: unknown): boolean {
  return Array.isArray(v) && v.length === 0
}

function storedArrayLength(raw: unknown): number {
  if (typeof raw !== 'string' || !raw) return 0
  try {
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? arr.length : 0
  } catch {
    return 0
  }
}

/** 单字段是否不同（JSON 列按 JSON 文本比） */
function differs(field: string, incoming: unknown, row: DbRow | undefined): boolean {
  if (!row) return true
  const before = row[field]
  if (before === null || before === undefined) return true
  if (JSON_COLUMNS.has(field)) {
    return String(before) !== JSON.stringify(incoming)
  }
  if (typeof incoming === 'number') {
    return Number(before) !== incoming
  }
  return String(before) !== String(incoming)
}

/** 对象内部数组为空 → 需要预览提示清空 */
function clearInfo(
  db: DatabaseSync,
  type: DocObjectType,
  obj: ExchangeObject,
  row: DbRow | undefined,
): { path: string; before: string } | null {
  if (!row) return null
  for (const field of ['aliases', 'fixed_elements']) {
    if (!(field in obj.fields)) continue
    if (!isEmptyArray(obj.fields[field])) continue
    if (storedArrayLength(row[field]) > 0) {
      return { path: field, before: String(row[field]) }
    }
  }
  // 镜头与角色/道具的简单关联：空数组 = 清空现有 shot_character / shot_prop
  if (type === 'Shot') {
    const formal = String(row.biz_id)
    for (const [field, kind] of [['characters', 'shot_character'], ['props', 'shot_prop']] as const) {
      if (!(field in obj.fields) || !isEmptyArray(obj.fields[field])) continue
      const r = db
        .prepare(
          `SELECT COUNT(*) AS n FROM doc_relationship
           WHERE relation_kind = ? AND source_biz_id = ?`,
        )
        .get(kind, formal) as { n?: number } | undefined
      if (Number(r?.n ?? 0) > 0) {
        return {
          path: field,
          before: mainI18n.t('mainDocs.preview.relationCount', { count: Number(r?.n) }),
        }
      }
    }
  }
  return null
}

/** ID 是否已被别的类型占用（跨类型撞 ID → conflict，不自动改类型） */
function idUsedByOtherType(db: DatabaseSync, type: DocObjectType, id: string): string | null {
  for (const other of OBJECT_ORDER) {
    if (other === type || other === 'Project') continue
    if (other === 'Issue') continue
    const spec = TABLE_SPEC[other]
    const row = db
      .prepare(`SELECT biz_id FROM ${spec.table} WHERE biz_id = ? AND deleted_at IS NULL`)
      .get(id) as { biz_id?: string } | undefined
    if (row?.biz_id) return other
  }
  const idx = db
    .prepare(
      `SELECT object_type FROM doc_id_index
       WHERE biz_id = ? AND object_type NOT LIKE 'alias:%' LIMIT 1`,
    )
    .get(id) as { object_type?: string } | undefined
  if (idx?.object_type && idx.object_type !== type) return idx.object_type
  return null
}

/** 唯一约束冲突（Episode 集号 / Shot 集内镜号） */
function uniqueConflict(
  db: DatabaseSync,
  type: DocObjectType,
  obj: ExchangeObject,
  formalId: string,
): string | null {
  if (type === 'Episode') {
    const n = obj.fields.episode_number
    if (typeof n !== 'number') return null
    const row = db
      .prepare(
        `SELECT biz_id FROM doc_episode
         WHERE episode_number = ? AND biz_id <> ? AND deleted_at IS NULL`,
      )
      .get(n, formalId) as { biz_id?: string } | undefined
    if (row?.biz_id) {
      return mainI18n.t('mainDocs.preview.episodeNumberInUse', { number: n, id: row.biz_id })
    }
  }
  if (type === 'Shot') {
    const n = obj.fields.shot_number
    const epId = strField(obj, 'episode_biz_id')
    if (typeof n !== 'number' || !epId) return null
    const epFormal = lookupExistingId(db, 'Episode', epId) ?? epId
    const row = db
      .prepare(
        `SELECT biz_id FROM doc_shot
         WHERE episode_biz_id = ? AND shot_number = ? AND biz_id <> ? AND deleted_at IS NULL`,
      )
      .get(epFormal, n, formalId) as { biz_id?: string } | undefined
    if (row?.biz_id) {
      return mainI18n.t('mainDocs.preview.shotNumberInUse', { number: n, id: row.biz_id })
    }
  }
  return null
}

/** 把 shots[].characters / shots[].props 变成关系对象（去重后追加到 doc） */
export function injectImplicitRelationships(doc: ExchangeDoc): void {
  let seq = 0
  const existing = new Set(
    doc.relationships.map((r) =>
      `${r.fields.relation_kind ?? ''}|${r.fields.source_biz_id ?? ''}|${r.fields.target_biz_id ?? ''}`,
    ),
  )
  for (const shot of doc.shots) {
    const pairs: [string, string, string][] = [
      ['characters', 'shot_character', 'Character'],
      ['props', 'shot_prop', 'Prop'],
    ]
    for (const [field, kind] of pairs) {
      const targets = shot.fields[field]
      if (!Array.isArray(targets)) continue
      for (const target of targets) {
        if (typeof target !== 'string') continue
        const key = `${kind}|${shot.id}|${target}`
        if (existing.has(key)) continue
        existing.add(key)
        const rel: ExchangeObject = {
          type: 'Relationship',
          id: `AUTO_REL_${shot.id}_${++seq}`,
          fields: {
            relation_kind: kind,
            source_biz_id: shot.id,
            target_biz_id: target,
          },
        }
        doc.relationships.push(rel)
      }
    }
  }
  dedupeRelationships(doc)
}

function collectErrors(
  errors: { objectType: DocObjectType; objectId: string; message: string }[],
): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const e of errors) {
    const key = mapKey(e.objectType, e.objectId)
    const list = map.get(key) ?? []
    list.push(e.message)
    map.set(key, list)
  }
  return map
}

function emptySummary(): PreviewSummary {
  return { total: 0, create: 0, update: 0, skip: 0, conflict: 0, clear: 0, error: 0 }
}

function bump(summary: PreviewSummary, action: PreviewAction): void {
  summary.total++
  summary[action]++
}

/**
 * E-34：清空操作的预览。
 *
 * 与普通导入的区别：
 *   · 不对交换文档做字段比对（清空不看正文对象）；
 *   · 每个目标都是一条 `action = 'clear'`，默认 keep —— 用户必须逐条明确选「清空」；
 *   · 批次写 `operation = 'clear'` + `clear_scope_json`，commit 据此只处理这些目标。
 */
function buildClearPreview(
  db: DatabaseSync,
  doc: ExchangeDoc,
  mode: ImportMode,
  opts: PreviewBuildOptions,
): PreviewInternalResult {
  const scope = opts.clearScope
  const targets = opts.clearTargets ?? []
  if (!scope) throw new Error(mainI18n.t('mainDocs.preview.clearScopeMissing'))
  if (targets.length === 0) throw new Error(mainI18n.t('mainDocs.clear.noTargets'))

  // clear 只看 Front Matter 范围；正文对象一律忽略，并明确告警（避免误以为会导入）
  const bodyObjects = OBJECT_ORDER.reduce((n, type) => n + objectsOf(doc, type).length, 0)
  if (bodyObjects > 0) {
    doc.warnings.push({
      message: mainI18n.t('mainDocs.preview.clearBodyIgnored', { count: bodyObjects }),
    })
  }

  const items: PreviewItem[] = []
  const objects = new Map<string, ExchangeObject>()
  const summary = emptySummary()
  for (const target of targets) {
    const key = mapKey(target.type, target.bizId)
    items.push({
      objectType: target.type,
      objectId: target.bizId,
      action: 'clear',
      fields: [{
        path: '*',
        before: mainI18n.t('mainDocs.preview.clearWholeDocument'),
        after: mainI18n.t('mainDocs.preview.clearLogicalDelete'),
        reason: 'clear-operation',
      }],
      issues: [mainI18n.t('mainDocs.preview.clearIssue')],
    })
    objects.set(key, { type: target.type, id: target.bizId, fields: {} })
    bump(summary, 'clear')
  }

  const issueDrafts: ImportIssueDraft[] = [...(opts.issues ?? [])]
  issueDrafts.push({
    fileName: doc.meta.fileName ?? '',
    level: 'info',
    fieldPath: 'clear',
    message: mainI18n.t('mainDocs.preview.clearInfo', { count: targets.length }),
  })
  for (const w of doc.warnings) {
    issueDrafts.push({
      fileName: w.fileName || doc.meta.fileName || '',
      category: w.objectType ? CATEGORY_OF_TYPE[w.objectType] : undefined,
      objectBizId: w.objectId,
      level: 'warning',
      fieldPath: w.fieldPath,
      message: w.message,
    })
  }

  const now = Date.now()
  const bizId = opts.bizId ?? `PKG_${now}_${Math.random().toString(36).slice(2, 8)}`
  const files = opts.files ?? []
  const first = files[0]
  const fileName = files.length > 1
    ? mainI18n.t('mainDocs.preview.multiFileLabel', {
      first: first?.fileName ?? doc.meta.fileName ?? '',
      count: files.length,
    })
    : (first?.fileName ?? doc.meta.fileName ?? null)
  const fileFormat = files.length > 1 ? 'multi' : (first?.format ?? doc.meta.format)
  const fileSize = files.reduce((sum, f) => sum + (Number(f.size) || 0), 0)
  const summaryJson = JSON.stringify({ ...summary, files })
  let packageId = 0
  const issueRecords: ImportIssueRecord[] = []

  withTransaction(db, {
    actor: 'external',
    note: mainI18n.t('mainDocs.preview.clearPreviewNote'),
  }, (tx) => {
    const info = db
      .prepare(
        `INSERT INTO doc_import_package(
           biz_id, file_name, file_format, file_hash, schema_version,
           import_mode, status, summary_json, created_at, confirmed_at,
           stored_rel_path, original_name, file_size, issues_json,
           operation, clear_scope_json)
         VALUES(?,?,?,?,?,?, 'previewed', ?,?,NULL,?,?,?,?, 'clear', ?)`,
      )
      .run(
        bizId,
        fileName,
        fileFormat,
        doc.meta.fileHash ?? '',
        'doc-import-v2',
        mode,
        summaryJson,
        now,
        first?.storedRelPath ?? null,
        first?.fileName ?? null,
        fileSize,
        JSON.stringify(issueDrafts),
        JSON.stringify(scope),
      )
    packageId = Number(info.lastInsertRowid)

    const insertIssue = db.prepare(
      `INSERT INTO doc_import_issue(
         package_id, file_name, category, object_biz_id, level, field_path, message)
       VALUES(?,?,?,?,?,?,?)`,
    )
    for (const draft of issueDrafts) {
      const r = insertIssue.run(
        packageId,
        draft.fileName || null,
        draft.category ?? null,
        draft.objectBizId ?? null,
        draft.level,
        draft.fieldPath ?? null,
        draft.message,
      )
      issueRecords.push({ ...draft, id: Number(r.lastInsertRowid) })
    }

    const insert = db.prepare(
      `INSERT INTO doc_import_record(
         package_id, object_type, object_biz_id, action, field_path, before_json, after_json, reason)
       VALUES(?,?,?, 'clear', NULL, ?, ?, ?)`,
    )
    for (const target of targets) {
      const payload = {
        id: target.bizId,
        fields: {},
        existing_biz_id: target.bizId,
      }
      insert.run(
        packageId,
        target.type,
        target.bizId,
        JSON.stringify(target.row),
        JSON.stringify(payload),
        mainI18n.t('mainDocs.preview.clearPendingReason'),
      )
    }
    tx.record({
      op: 'doc-import-preview',
      entity: 'doc_import_package',
      entityId: packageId,
      after: { file: fileName, status: 'previewed', operation: 'clear', scope, summary },
    })
  })

  return { packageId, items, summary, files, issues: issueRecords, objects }
}

export interface PreviewBuildOptions {
  /** 本批次的原始文件（复制 + 解析结果） */
  files?: ImportFileDraft[]
  /** 解析阶段产生的问题（文件读取失败、Excel 公式告警…） */
  issues?: ImportIssueDraft[]
  /** 对象（mapKey）→ 所属文件名（检查结果页定位问题用） */
  objectFiles?: Map<string, string>
  /** 批次 biz_id（原文件复制时已用它命名，必须与包一致） */
  bizId?: string
  /** 多文件合并时发现的"同 ID 不同内容"（TC-619）；预览标 conflict 并展示原因 */
  conflicts?: Map<string, string[]>
  /** E-34：clear 操作的规范化范围（存在 = 清空预览，不再走导入比对） */
  clearScope?: ClearScope
  /** E-34：已校验的清空目标（API 层先 collectClearTargets，避免预览里再报一次） */
  clearTargets?: ClearTarget[]
}

/** 域内的问题行（写入 doc_import_issue 后带 id） */
export interface ImportIssueRecord extends ImportIssueDraft {
  id: number
}

export interface PreviewInternalResult extends PreviewResult {
  packageId: number
  items: PreviewItem[]
  summary: PreviewSummary
  files: ImportFileDraft[]
  issues: ImportIssueRecord[]
  /** 预览记录里的对象快照（commit 用；不经过 IPC） */
  objects: Map<string, ExchangeObject>
}

/**
 * 与库里资料比对并写预览记录。
 * 返回 packageId + items + summary + files + issues；对象快照只给 commit 用。
 */
export function buildPreview(
  db: DatabaseSync,
  doc: ExchangeDoc,
  mode: ImportMode = 'incremental',
  opts: PreviewBuildOptions = {},
): PreviewInternalResult {
  // E-34：clear 是独立操作 —— 不做导入比对，只把"要清空哪些存活资料"落成预览。
  if (opts.clearScope) return buildClearPreview(db, doc, mode, opts)
  injectImplicitRelationships(doc)
  // 同 ID 重复：同内容去重、不同内容标内部冲突（TC-213 / TC-508 / TC-509）
  const conflicts = new Map<string, string[]>(opts.conflicts ?? [])
  for (const [key, reasons] of collapseDuplicateObjects(doc)) {
    const list = conflicts.get(key) ?? []
    for (const reason of reasons) if (!list.includes(reason)) list.push(reason)
    conflicts.set(key, list)
  }
  const known = listKnownIds(db)
  const knownTypes = listKnownIdTypes(db)
  // 库里已有的对象：增量导入只给部分字段时，缺字段 = 沿用旧值，不按必填报错（E14-C §5.1）
  const existing = new Set<string>()
  for (const type of OBJECT_ORDER) {
    for (const obj of objectsOf(doc, type)) {
      const hit = type === 'Project'
        ? existingProjectId(db)
        : lookupExistingId(db, type, obj.id)
      if (hit) existing.add(mapKey(type, obj.id))
    }
  }
  const { errors, warnings } = validate(
    doc,
    known,
    existing,
    (id) => knownTypes.get(id) ?? null,
  )
  // 解析阶段的结构错误（未闭合围栏等）：对象级并入校验错误 → 该项 error；
  // 文件级只进问题清单（level=error）
  const parseObjectErrors = doc.errors
    .filter((e) => e.objectType && e.objectId)
    .map((e) => ({
      objectType: e.objectType as DocObjectType,
      objectId: e.objectId as string,
      code: e.fieldPath ?? 'parse-error',
      message: e.message,
    }))
  const allErrors = [...errors, ...parseObjectErrors]
  const errorMap = collectErrors(allErrors)

  const items: PreviewItem[] = []
  const objects = new Map<string, ExchangeObject>()
  const summary = emptySummary()

  for (const type of OBJECT_ORDER) {
    for (const obj of objectsOf(doc, type)) {
      const key = mapKey(type, obj.id)
      const errs = errorMap.get(key) ?? []
      const existingId = type === 'Project'
        ? existingProjectId(db)
        : lookupExistingId(db, type, obj.id)
      const row = existingId ? readRow(db, type, existingId) : undefined
      const fields: PreviewField[] = []
      const itemIssues: string[] = [...errs]
      let action: PreviewAction

      if (errs.length > 0) {
        action = 'error'
      } else {
        const collision = type === 'Project' ? null : idUsedByOtherType(db, type, obj.id)
        const uq = existingId ? uniqueConflict(db, type, obj, existingId) : null
        if (collision) {
          action = 'conflict'
          itemIssues.push(mainI18n.t('mainDocs.preview.idUsedByType', { type: collision }))
        } else if (uq) {
          action = 'conflict'
          itemIssues.push(uq)
        } else {
          const clear = clearInfo(db, type, obj, row)
          for (const [field, value] of Object.entries(obj.fields)) {
            if (type === 'Shot' && (field === 'characters' || field === 'props')) continue
            if (type === 'Issue' && field === 'status') continue
            if (!TABLE_SPEC[type].columns.includes(field)) continue
            const cmpValue = typeof value === 'string'
              ? (resolvePreviewRef(db, field, value) ?? value)
              : value
            if (!differs(field, cmpValue, row)) continue
            fields.push({
              path: field,
              before: row ? show(row[field]) : undefined,
              after: show(cmpValue),
              // E14-C：与库里已有资料不同 = 更新冲突，原因交给用户看
              reason: row ? 'content-conflict' : undefined,
            })
          }
          if (type === 'Script' && typeof obj.fields.content === 'string') {
            const hash = sha256Text(obj.fields.content)
            if (!row || String(row.content_hash ?? '') !== hash) {
              fields.push({
                path: 'content_hash',
                before: row ? show(row.content_hash) : undefined,
                after: hash,
                reason: row ? 'content-conflict' : undefined,
              })
            }
          }
          if (clear) {
            fields.push({ path: clear.path, before: clear.before, after: '[]', reason: 'empty-array' })
            action = 'clear'
          } else if (!row) {
            action = 'create'
          } else if (fields.length > 0) {
            action = 'update'
            itemIssues.push(
              mainI18n.t('mainDocs.preview.contentConflict', {
                fields: fields
                  .map((f) => f.path)
                  .join(mainI18n.t('mainDocs.common.listSeparator')),
              }),
            )
          } else {
            action = 'skip'
          }
        }
      }

      // 本次导入资料内部同 ID 不同内容 → conflict（E14-A / TC-509 / TC-619）
      const conflictReasons = conflicts.get(key)
      if (conflictReasons && conflictReasons.length > 0 && action !== 'error') {
        itemIssues.push(...conflictReasons)
        action = 'conflict'
      }

      const item: PreviewItem = {
        objectType: type,
        objectId: obj.id,
        action,
        fields,
        issues: itemIssues,
      }
      items.push(item)
      objects.set(key, obj)
      bump(summary, action)
    }
  }

  // 校验错误里没有对应对象的（例如重复 ID 的第二条）补成 error 项，避免摘要漏计
  const itemKeys = new Set(items.map((i) => mapKey(i.objectType, i.objectId)))
  for (const e of allErrors) {
    const key = mapKey(e.objectType, e.objectId)
    if (itemKeys.has(key)) continue
    itemKeys.add(key)
    items.push({
      objectType: e.objectType,
      objectId: e.objectId,
      action: 'error',
      fields: [],
      issues: [e.message],
    })
    bump(summary, 'error')
  }

  // ---------- 检查结果页的问题清单（分级） ----------
  const issueDrafts: ImportIssueDraft[] = [...(opts.issues ?? [])]
  const fileOf = (type: DocObjectType, id: string): string =>
    opts.objectFiles?.get(mapKey(type, id)) ?? doc.meta.fileName ?? ''
  for (const e of allErrors) {
    issueDrafts.push({
      fileName: fileOf(e.objectType, e.objectId),
      category: CATEGORY_OF_TYPE[e.objectType],
      objectBizId: e.objectId,
      level: 'error',
      fieldPath: e.code,
      message: e.message,
    })
  }
  for (const w of warnings) {
    issueDrafts.push({
      fileName: fileOf(w.objectType, w.objectId),
      category: CATEGORY_OF_TYPE[w.objectType],
      objectBizId: w.objectId,
      level: 'warning',
      fieldPath: w.fieldPath ?? w.code,
      message: w.message,
    })
  }
  // 解析阶段的问题：未知字段 / 类型错误 / 公式 / 超长文本…（TC-108 / 205 / 306 / 313 / 314）
  for (const w of doc.warnings) {
    issueDrafts.push({
      fileName: w.fileName || (w.objectType && w.objectId
        ? fileOf(w.objectType, w.objectId)
        : (doc.meta.fileName ?? '')),
      category: w.objectType ? CATEGORY_OF_TYPE[w.objectType] : undefined,
      objectBizId: w.objectId,
      level: 'warning',
      fieldPath: w.fieldPath,
      message: w.message,
    })
  }
  // 对象级解析错误已并入 allErrors；这里只补文件级结构错误（如未闭合围栏）
  for (const e of doc.errors) {
    if (e.objectType && e.objectId) continue
    issueDrafts.push({
      fileName: e.fileName || doc.meta.fileName || '',
      level: 'error',
      fieldPath: e.fieldPath ?? 'parse-error',
      message: e.message,
    })
  }
  for (const file of opts.files ?? []) {
    if (file.status === 'failed') {
      issueDrafts.push({
        fileName: file.fileName,
        level: 'error',
        fieldPath: 'file',
        message: mainI18n.t('mainDocs.preview.fileReadFailed', {
          reason: file.message ?? mainI18n.t('mainDocs.preview.unknownReason'),
        }),
      })
    } else {
      issueDrafts.push({
        fileName: file.fileName,
        level: 'info',
        fieldPath: 'file',
        message: mainI18n.t('mainDocs.preview.parseDone', { count: file.objectCount }),
      })
    }
  }

  const now = Date.now()
  const bizId = opts.bizId ?? `PKG_${now}_${Math.random().toString(36).slice(2, 8)}`
  const files = opts.files ?? []
  const first = files[0]
  const fileName = files.length > 1
    ? mainI18n.t('mainDocs.preview.multiFileLabel', {
      first: first?.fileName ?? doc.meta.fileName ?? '',
      count: files.length,
    })
    : (first?.fileName ?? doc.meta.fileName ?? null)
  const fileFormat = files.length > 1 ? 'multi' : (first?.format ?? doc.meta.format)
  const fileSize = files.reduce((sum, f) => sum + (Number(f.size) || 0), 0)
  const summaryJson = JSON.stringify({ ...summary, files })
  let packageId = 0
  const issueRecords: ImportIssueRecord[] = []
  withTransaction(db, {
    actor: 'external',
    note: mainI18n.t('mainDocs.preview.importPreviewNote'),
  }, (tx) => {
    const info = db
      .prepare(
        `INSERT INTO doc_import_package(
           biz_id, file_name, file_format, file_hash, schema_version,
           import_mode, status, summary_json, created_at, confirmed_at,
           stored_rel_path, original_name, file_size, issues_json,
           operation, clear_scope_json)
         VALUES(?,?,?,?,?,?, 'previewed', ?,?,NULL,?,?,?,?, 'import', NULL)`,
      )
      .run(
        bizId,
        fileName,
        fileFormat,
        doc.meta.fileHash ?? '',
        'doc-import-v2',
        mode,
        summaryJson,
        now,
        first?.storedRelPath ?? null,
        first?.fileName ?? null,
        fileSize,
        JSON.stringify(issueDrafts),
      )
    packageId = Number(info.lastInsertRowid)

    const insertIssue = db.prepare(
      `INSERT INTO doc_import_issue(
         package_id, file_name, category, object_biz_id, level, field_path, message)
       VALUES(?,?,?,?,?,?,?)`,
    )
    for (const draft of issueDrafts) {
      const r = insertIssue.run(
        packageId,
        draft.fileName || null,
        draft.category ?? null,
        draft.objectBizId ?? null,
        draft.level,
        draft.fieldPath ?? null,
        draft.message,
      )
      issueRecords.push({ ...draft, id: Number(r.lastInsertRowid) })
    }

    const insert = db.prepare(
      `INSERT INTO doc_import_record(
         package_id, object_type, object_biz_id, action, field_path, before_json, after_json, reason)
       VALUES(?,?,?,?,?,?,?,?)`,
    )
    for (const item of items) {
      const obj = objects.get(mapKey(item.objectType, item.objectId))
      const existingId = item.objectType === 'Project'
        ? existingProjectId(db)
        : obj ? lookupExistingId(db, item.objectType, obj.id) : null
      const row = existingId ? readRow(db, item.objectType, existingId) : undefined
      const payload = {
        id: item.objectId,
        fields: obj?.fields ?? {},
        existing_biz_id: existingId,
      }
      insert.run(
        packageId,
        item.objectType,
        item.objectId,
        item.action,
        null,
        row ? JSON.stringify(row) : null,
        JSON.stringify(payload),
        item.issues.length
          ? item.issues.join(mainI18n.t('mainDocs.common.sentenceSeparator'))
          : null,
      )
    }
    tx.record({
      op: 'doc-import-preview',
      entity: 'doc_import_package',
      entityId: packageId,
      after: { file: fileName, files: files.map((f) => f.fileName), status: 'previewed', summary },
    })
  })

  return { packageId, items, summary, files, issues: issueRecords, objects }
}
