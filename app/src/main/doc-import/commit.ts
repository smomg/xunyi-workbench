/**
 * 提交 —— 用户确认后把预览写成正式资料。
 *
 * 规则（《01-资料模型与导入设计》§3 / §4）：
 *   - 正式 ID 在提交时分配：EP001 / SCRIPT_001 / CHAR_001 / SCENE_001 /
 *     PROP_001 / EP001_OCC001 / EP001_SH001 / PROMPT_001 / REL_001 / ISSUE_001；
 *   - 分配后同步替换全部引用，旧临时 ID 不进入正式表；
 *   - 按对象分事务单元：失败单元回滚，其他单元照常；
 *   - 每个成功单元都写 change_log。
 *
 * 临时 ID → 正式 ID 的对应关系登记在 doc_id_index（别名行 object_type='alias:<Type>'），
 * 再次导入同一份文件才能"全部 skip"而不是重复创建。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { DocCategory } from '@shared/ipc-contract'
import type {
  DocObjectType,
  ExchangeObject,
  ImportChoice,
  ImportChoiceAction,
  ImportDetail,
  ImportOptions,
  ImportReport,
  PreviewAction,
} from './types.ts'
import { OBJECT_ORDER, TABLE_SPEC, mapKey } from './types.ts'
import { CATEGORY_OF_TYPE } from './types.ts'
import { lookupExistingId, readRow, type DbRow } from './preview.ts'
import { isImportMode } from './import-mode.ts'
import { clearReason, logicallyDeleteDoc } from './clear.ts'
import { strField } from './normalize.ts'
import { sha256Text } from '../project/hash.ts'
import { withTransaction } from '../db/change-log.ts'
import { writeVersion } from '../doc-version/index.ts'
import mainI18n from '../i18n.ts'

/** SQLITE_CANTOPEN：瞬时打不开临时 / 辅助文件时，对整个事务单元做有限重试。 */
const CANT_OPEN_RETRY_DELAYS = [20, 60, 150]
function isSqliteCantOpenError(err: unknown): boolean {
  const e = err as { errcode?: unknown; message?: unknown } | null
  if (!e) return false
  if (Number(e.errcode) === 14) return true
  return /unable to open database file/i.test(String(e.message ?? ''))
}
function withCantOpenRetry<T>(fn: () => T): T {
  let retry = 0
  for (;;) {
    try {
      return fn()
    } catch (err) {
      if (!isSqliteCantOpenError(err) || retry >= CANT_OPEN_RETRY_DELAYS.length) throw err
      const end = Date.now() + CANT_OPEN_RETRY_DELAYS[retry++]
      while (Date.now() < end) { /* 短暂同步等待；导入提交本来就在主线程同步执行 */ }
    }
  }
}

interface PkgRow {
  id: number
  biz_id: string
  file_name: string | null
  file_format: string
  import_mode: string
  operation: string
  clear_scope_json: string | null
  status: string
  summary_json: string | null
}

interface RecRow {
  id: number
  object_type: string
  object_biz_id: string | null
  action: string
  after_json: string | null
  before_json: string | null
  reason: string | null
}

interface Unit {
  type: DocObjectType
  obj: ExchangeObject
  action: PreviewAction
  existingId: string | null
  row: DbRow | undefined
  recordId: number
  /** 预览里记下的原因（冲突/错误说明），提交时随结果带回 */
  reason: string | null
}

const REF_TARGET: Record<string, DocObjectType> = {
  episode_biz_id: 'Episode',
  scene_biz_id: 'Scene',
  scene_occurrence_biz_id: 'SceneOccurrence',
  owner_biz_id: 'Project',
  source_biz_id: 'Character',
  target_biz_id: 'Character',
  object_biz_id: 'Project',
}

const ANY_REF = new Set(['owner_biz_id', 'source_biz_id', 'target_biz_id', 'object_biz_id'])

const PREFIX: Record<DocObjectType, string> = {
  Project: 'PROJECT_',
  Episode: 'EP',
  Script: 'SCRIPT_',
  Scene: 'SCENE_',
  SceneOccurrence: '',
  Character: 'CHAR_',
  Prop: 'PROP_',
  Shot: '',
  Prompt: 'PROMPT_',
  Relationship: 'REL_',
  Issue: 'ISSUE_',
}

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

function tableIds(db: DatabaseSync, type: DocObjectType): string[] {
  const spec = TABLE_SPEC[type]
  const rows = db.prepare(`SELECT biz_id FROM ${spec.table}`).all() as { biz_id?: string }[]
  return rows.map((r) => String(r.biz_id)).filter(Boolean)
}

function indexIds(db: DatabaseSync): string[] {
  const rows = db.prepare(`SELECT biz_id FROM doc_id_index`).all() as { biz_id?: string }[]
  return rows.map((r) => String(r.biz_id)).filter(Boolean)
}

function loadUnits(db: DatabaseSync, pkg: PkgRow): Unit[] {
  const recs = db
    .prepare(`SELECT * FROM doc_import_record WHERE package_id = ? ORDER BY id`)
    .all(pkg.id) as unknown as RecRow[]
  const units: Unit[] = []
  const orderIdx = new Map<DocObjectType, number>()
  OBJECT_ORDER.forEach((t, i) => orderIdx.set(t, i))
  for (const rec of recs) {
    const type = rec.object_type as DocObjectType
    if (!(type in TABLE_SPEC)) continue
    if (!rec.after_json) continue
    let payload: { id?: string; fields?: Record<string, unknown>; existing_biz_id?: string | null }
    try {
      payload = JSON.parse(rec.after_json)
    } catch {
      continue
    }
    const id = payload.id ?? rec.object_biz_id ?? ''
    if (!id) continue
    const existingId = payload.existing_biz_id ?? lookupExistingId(db, type, id)
    units.push({
      type,
      obj: { type, id, fields: payload.fields ?? {} },
      action: rec.action as PreviewAction,
      existingId,
      row: existingId ? readRow(db, type, existingId) : undefined,
      recordId: rec.id,
      reason: rec.reason,
    })
  }
  units.sort((a, b) => (orderIdx.get(a.type) ?? 99) - (orderIdx.get(b.type) ?? 99) || a.recordId - b.recordId)
  return units
}

/** 解析引用：先查本次映射，再查库里别名/正式 ID */
function resolveId(
  db: DatabaseSync,
  id: string,
  mapping: Map<string, string>,
): string | null {
  for (const type of OBJECT_ORDER) {
    const hit = mapping.get(mapKey(type, id))
    if (hit) return hit
  }
  for (const type of OBJECT_ORDER) {
    const hit = lookupExistingId(db, type, id)
    if (hit) return hit
  }
  return null
}

function nameOf(obj: ExchangeObject): string {
  const f = obj.fields
  const candidate = f.name ?? f.title ?? f.relation_kind ?? f.description
  if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  return obj.id
}

function writeRow(
  db: DatabaseSync,
  type: DocObjectType,
  formalId: string,
  fields: Record<string, unknown>,
  isCreate: boolean,
): void {
  const spec = TABLE_SPEC[type]
  const now = Date.now()
  const payload: Record<string, unknown> = {}
  for (const col of spec.columns) {
    if (!(col in fields)) continue
    const v = fields[col]
    if (type === 'Issue' && col === 'status') continue
    if (col === 'content_hash') continue
    if (spec.jsonColumns.includes(col)) {
      payload[col] = typeof v === 'string' ? v : JSON.stringify(v)
    } else {
      payload[col] = v
    }
  }
  if (type === 'Script') {
    const content = typeof fields.content === 'string' ? fields.content : null
    if (content !== null) payload.content_hash = sha256Text(content)
  }
  if (type === 'Issue' && isCreate && !payload.status) payload.status = 'pending'
  // 迁移 38：唯一键含 description，空描述统一写 ''（NULL 在 SQLite 的 UNIQUE 里互不相等）
  if (type === 'Relationship' && isCreate && payload.description === undefined) payload.description = ''

  if (type === 'Project') {
    if (isCreate) {
      const cols = ['id', 'biz_id', ...Object.keys(payload), 'created_at', 'updated_at']
      const vals = [1, formalId, ...Object.values(payload), now, now]
      db.prepare(
        `INSERT INTO doc_project_info(${cols.join(',')})
         VALUES(${cols.map(() => '?').join(',')})`,
      ).run(...(vals as never[]))
    } else {
      const cols = [...Object.keys(payload), 'updated_at']
      if (cols.length === 1) return
      db.prepare(
        `UPDATE doc_project_info SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = 1`,
      ).run(...([...Object.values(payload), now] as never[]))
    }
    return
  }

  // doc_relationship 没有 updated_at（关系是不可变边，改了就删了重建）
  const hasUpdated = type !== 'Relationship'
  if (isCreate) {
    const cols = ['biz_id', ...Object.keys(payload), 'created_at', ...(hasUpdated ? ['updated_at'] : [])]
    const vals = [formalId, ...Object.values(payload), now, ...(hasUpdated ? [now] : [])]
    db.prepare(
      `INSERT INTO ${spec.table}(${cols.join(',')})
       VALUES(${cols.map(() => '?').join(',')})`,
    ).run(...(vals as never[]))
  } else {
    if (Object.keys(payload).length === 0) {
      if (hasUpdated) {
        db.prepare(`UPDATE ${spec.table} SET updated_at = ? WHERE biz_id = ?`).run(now, formalId)
      }
      return
    }
    const cols = [...Object.keys(payload), ...(hasUpdated ? ['updated_at'] : [])]
    const vals = [...Object.values(payload), ...(hasUpdated ? [now] : []), formalId]
    db.prepare(
      `UPDATE ${spec.table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE biz_id = ?`,
    ).run(...(vals as never[]))
  }
}

function registerId(
  db: DatabaseSync,
  type: DocObjectType,
  sourceId: string,
  formalId: string,
  name: string,
  withAlias = true,
): void {
  db.prepare(
    `INSERT INTO doc_id_index(object_type, biz_id, object_name, status)
     VALUES(?,?,?, 'active')
     ON CONFLICT(object_type, biz_id) DO UPDATE SET object_name = excluded.object_name`,
  ).run(type, formalId, name)
  if (withAlias && sourceId !== formalId) {
    db.prepare(
      `INSERT INTO doc_id_index(object_type, biz_id, object_name, status)
       VALUES(?,?,?, 'active')
       ON CONFLICT(object_type, biz_id) DO UPDATE SET object_name = excluded.object_name`,
    ).run(`alias:${type}`, sourceId, formalId)
  }
}

/** 正式 ID 分配：调用前 mapping 里已有"已有对象"的映射。 */
function allocateIds(
  db: DatabaseSync,
  units: Unit[],
  mapping: Map<string, string>,
): void {
  const counters = new Map<string, number>()
  const counterFor = (key: string, ids: string[], prefix: string): number => {
    const cur = counters.get(key) ?? maxSuffix(ids, prefix)
    return cur
  }
  const index = indexIds(db)
  for (const unit of units) {
    const key = mapKey(unit.type, unit.obj.id)
    if (mapping.has(key)) continue
    const ids = [...tableIds(db, unit.type), ...index]
    let formal: string
    if (unit.type === 'Project') {
      formal = 'PROJECT_001'
    } else if (unit.type === 'SceneOccurrence' || unit.type === 'Shot') {
      const epRef = strField(unit.obj, 'episode_biz_id') ?? ''
      const epFormal = mapping.get(mapKey('Episode', epRef)) ?? lookupExistingId(db, 'Episode', epRef) ?? epRef
      const prefix = unit.type === 'SceneOccurrence' ? `${epFormal}_OCC` : `${epFormal}_SH`
      const ck = `id:${prefix}`
      const next = counterFor(ck, ids, prefix) + 1
      counters.set(ck, next)
      formal = `${prefix}${pad3(next)}`
    } else {
      const prefix = PREFIX[unit.type]
      const ck = `id:${prefix}`
      const next = counterFor(ck, ids, prefix) + 1
      counters.set(ck, next)
      formal = `${prefix}${pad3(next)}`
    }
    if (ids.includes(formal)) {
      // 极端情况下 doc_id_index 里已有但表里没有：继续往后找
      let n = 1
      while (ids.includes(`${formal}_${n}`)) n++
      formal = `${formal}_${n}`
    }
    mapping.set(key, formal)
  }
}

function applyChoices(
  unit: Unit,
  choice: ImportChoiceAction | undefined,
): 'apply' | 'skip' | 'conflict' | 'error' | 'clear' | 'keep' | 'asNew' {
  if (unit.action === 'error') return 'error'
  // asNew：作为新资料导入（分配新 biz_id），不覆盖旧对象；error 项仍被拦
  if (choice === 'asNew') return 'asNew'
  if (unit.action === 'skip' && choice !== 'skip') return 'skip'
  if (choice === 'skip') return 'skip'
  switch (unit.action) {
    case 'create': return choice === 'keep' ? 'skip' : 'apply'
    // 同 ID 内容变化必须由用户显式选择，未选择一律保留旧值（E14：不得自动选择新旧）
    case 'update': return choice === 'apply' ? 'apply' : 'keep'
    case 'conflict': return choice === 'apply' ? 'apply' : choice === 'keep' ? 'keep' : 'conflict'
    case 'clear':
      if (choice === 'clear') return 'clear'
      if (choice === 'apply') return 'apply'
      return 'keep'
    default: return 'skip'
  }
}

/** 可选关联字段：无效时只忽略该关联，不阻断对象（E14-A §3.4 / §3.8，TC-514） */
const OPTIONAL_REF_FIELDS = new Set(['scene_biz_id', 'scene_occurrence_biz_id'])

interface PreparedFields {
  fields: Record<string, unknown>
  /** 必要引用缺失 → 阻断该事务单元 */
  missing: string[]
  /** 可选关联无效 → 忽略字段，对象照常写入 */
  dropped: string[]
}

/** 引用替换 + 缺引用检查（主对象与随事务关系共用） */
function resolveWriteFields(
  db: DatabaseSync,
  unit: Unit,
  decision: 'apply' | 'clear' | 'asNew',
  mapping: Map<string, string>,
  failed: Set<string>,
): PreparedFields {
  const fields: Record<string, unknown> = {}
  const missing: string[] = []
  const dropped: string[] = []
  const allowEmptyArray = decision === 'clear'
  for (const [field, value] of Object.entries(unit.obj.fields)) {
    if (field === 'characters' || field === 'props') continue
    if (unit.type === 'Issue' && field === 'status') continue
    if (!TABLE_SPEC[unit.type].columns.includes(field)) continue
    if (Array.isArray(value) && value.length === 0 && !allowEmptyArray) continue

    if (typeof value === 'string' && REF_TARGET[field] !== undefined) {
      const resolved = ANY_REF.has(field)
        ? resolveId(db, value, mapping)
        : (mapping.get(mapKey(REF_TARGET[field], value)) ?? lookupExistingId(db, REF_TARGET[field], value))
      if (resolved) {
        if (failed.has(resolved)) {
          missing.push(mainI18n.t('mainDocs.commit.fieldObjectWriteFailed', { field, value }))
        } else {
          fields[field] = resolved
        }
      } else if (OPTIONAL_REF_FIELDS.has(field)) {
        dropped.push(`${field}=${value}`)
      } else {
        missing.push(mainI18n.t('mainDocs.commit.refMissing', { field, value }))
      }
    } else {
      fields[field] = value
    }
  }
  return { fields, missing, dropped }
}

interface GroupPlan {
  unit: Unit
  formalId: string
  decision: 'apply' | 'clear' | 'asNew'
  isCreate: boolean
  fields: Record<string, unknown>
}

/** shot 的 shot_character / shot_prop 关系：与 shot 同一事务单元（TC-910） */
function shotRelationGroups(units: Unit[]): Map<string, Unit[]> {
  const groups = new Map<string, Unit[]>()
  const shotIds = new Set(units.filter((u) => u.type === 'Shot').map((u) => u.obj.id))
  for (const unit of units) {
    if (unit.type !== 'Relationship') continue
    const kind = strField(unit.obj, 'relation_kind') ?? ''
    if (kind !== 'shot_character' && kind !== 'shot_prop') continue
    const source = strField(unit.obj, 'source_biz_id')
    if (!source || !shotIds.has(source)) continue
    const list = groups.get(source) ?? []
    list.push(unit)
    groups.set(source, list)
  }
  return groups
}

/**
 * E-34：提交 clear 操作。
 *
 * 只处理预览时落进 `doc_import_record(action='clear')` 的目标，不清任何其他资料；
 * 每一条都要用户显式给 `clear` 或 `apply` 才执行，否则默认保留（skip）。
 * 清空是逻辑删除（deleted_at），行 / 版本 / 原始文件保留，号不复用。
 */
function commitClear(
  db: DatabaseSync,
  pkg: PkgRow,
  choices: Map<string, ImportChoiceAction>,
): ImportReport {
  const recs = db
    .prepare(
      `SELECT id, object_type, object_biz_id, action, after_json
       FROM doc_import_record WHERE package_id = ? AND action = 'clear' ORDER BY id`,
    )
    .all(pkg.id) as { id: number; object_type: string; object_biz_id: string | null; action: string; after_json: string | null }[]
  if (recs.length === 0) {
    throw new Error(mainI18n.t('mainDocs.commit.clearBatchNoTargets', { packageId: pkg.biz_id }))
  }

  const report: ImportReport = {
    packageId: pkg.id,
    created: 0,
    updated: 0,
    skipped: 0,
    conflicts: 0,
    errors: 0,
    issues: 0,
    details: [],
  }

  for (const rec of recs) {
    const type = rec.object_type as DocObjectType
    if (!(type in TABLE_SPEC) || type === 'Project') {
      report.errors++
      report.details.push({
        objectType: type,
        objectId: rec.object_biz_id ?? '',
        action: 'error',
        message: mainI18n.t('mainDocs.commit.clearBadTargetType'),
      })
      continue
    }
    let payload: { id?: string } = {}
    try {
      payload = rec.after_json ? (JSON.parse(rec.after_json) as { id?: string }) : {}
    } catch { /* 旧记录格式：退回 object_biz_id */ }
    const bizId = String(payload.id ?? rec.object_biz_id ?? '').trim()
    if (!bizId) {
      report.errors++
      report.details.push({
        objectType: type,
        objectId: '',
        action: 'error',
        message: mainI18n.t('mainDocs.commit.clearMissingBizId'),
      })
      continue
    }

    const key = mapKey(type, bizId)
    const choice = choices.get(key)
    if (choice !== 'clear' && choice !== 'apply') {
      report.skipped++
      report.details.push({
        objectType: type,
        objectId: bizId,
        action: 'keep',
        message: mainI18n.t('mainDocs.commit.clearNotConfirmed'),
      })
      continue
    }

    const before = readRow(db, type, bizId)
    if (!before) {
      report.errors++
      report.details.push({
        objectType: type,
        objectId: bizId,
        action: 'error',
        message: mainI18n.t('mainDocs.commit.clearTargetGone'),
      })
      continue
    }

    try {
      withCantOpenRetry(() => withTransaction(db, {
        actor: 'external',
        note: mainI18n.t('mainDocs.commit.clearChangeNote', { type }),
      }, (tx) => {
        const rowId = logicallyDeleteDoc(db, type, bizId)
        tx.record({
          op: 'doc-import-clear',
          entity: TABLE_SPEC[type].table,
          entityId: rowId,
          before,
          after: null,
          note: clearReason(pkg.biz_id),
        })
      }))
      report.updated++
      report.details.push({
        objectType: type,
        objectId: bizId,
        action: 'clear',
        message: mainI18n.t('mainDocs.commit.cleared'),
      })
    } catch (err) {
      report.errors++
      report.details.push({
        objectType: type,
        objectId: bizId,
        action: 'error',
        message: mainI18n.t('mainDocs.commit.clearFailed', { error: (err as Error).message }),
      })
    }
  }

  withCantOpenRetry(() => withTransaction(db, {
    actor: 'external',
    note: mainI18n.t('mainDocs.commit.clearCommitNote'),
  }, (tx) => {
    db.prepare(
      `UPDATE doc_import_package SET status = 'confirmed', confirmed_at = ?
       WHERE id = ? AND status = 'previewed'`,
    ).run(Date.now(), pkg.id)
    tx.record({
      op: 'doc-import-confirm',
      entity: 'doc_import_package',
      entityId: pkg.id,
      before: { status: pkg.status },
      after: {
        status: 'confirmed',
        operation: 'clear',
        clearScope: pkg.clear_scope_json,
        cleared: report.updated,
        skipped: report.skipped,
        errors: report.errors,
      },
    })
  }))

  return report
}

export function commitPreview(
  db: DatabaseSync,
  packageId: number,
  options: ImportOptions = {},
): ImportReport {
  const pkg = db
    .prepare(`SELECT id, biz_id, file_name, file_format, import_mode, operation,
                     clear_scope_json, status, summary_json
              FROM doc_import_package WHERE id = ?`)
    .get(packageId) as PkgRow | undefined
  if (!pkg) throw new Error(mainI18n.t('mainDocs.commit.packageNotFound', { id: packageId }))
  if (pkg.status !== 'previewed') {
    throw new Error(mainI18n.t('mainDocs.commit.badStatus', { status: pkg.status }))
  }
  // E-20：模式在预览时按 YAML operation 判定并落库；提交只接受这两个值。
  // full 的语义是「整包提交」——清空只由各条目已有的 clear 规则决定，不因 full 静默删除未出现的对象。
  if (!isImportMode(pkg.import_mode)) {
    throw new Error(mainI18n.t('mainDocs.commit.unknownMode', { mode: pkg.import_mode }))
  }

  const choices = new Map<string, ImportChoiceAction>()
  for (const c of options.choices ?? []) {
    choices.set(mapKey(c.objectType, c.objectId), c.action)
  }

  // E-34：清空批次走独立提交路径，不进入普通导入的写行逻辑
  if (String(pkg.operation ?? 'import') === 'clear') {
    return commitClear(db, pkg, choices)
  }

  const units = loadUnits(db, pkg)
  /** 选择「作为新资料」的对象：不沿用已有 ID，重新发号 */
  const asNew = new Set<string>()
  for (const unit of units) {
    const key = mapKey(unit.type, unit.obj.id)
    if (choices.get(key) === 'asNew' && unit.action !== 'error') asNew.add(key)
  }
  const mapping = new Map<string, string>()
  for (const unit of units) {
    if (!unit.existingId) continue
    const key = mapKey(unit.type, unit.obj.id)
    if (asNew.has(key)) continue
    mapping.set(key, unit.existingId)
  }
  allocateIds(db, units, mapping)

  const report: ImportReport = {
    packageId,
    created: 0,
    updated: 0,
    skipped: 0,
    conflicts: 0,
    errors: 0,
    issues: 0,
    details: [],
  }
  const failed = new Set<string>()
  const detail = (
    unit: Unit,
    action: ImportDetail['action'],
    message?: string,
  ): void => {
    report.details.push({
      objectType: unit.type,
      objectId: unit.obj.id,
      action,
      message,
    })
  }

  const shotGroups = shotRelationGroups(units)
  /** 已经随 shot 事务处理过的关系（避免重复写入） */
  const groupedRelations = new Set<string>()

  for (const unit of units) {
    const key = mapKey(unit.type, unit.obj.id)
    if (groupedRelations.has(key)) continue
    const choice = choices.get(key)
    const decision = applyChoices(unit, choice)
    const formalId = mapping.get(key) ?? unit.existingId ?? unit.obj.id
    if (decision === 'error') {
      report.errors++
      detail(
        unit,
        'error',
        unit.action === 'error'
          ? (unit.reason ?? mainI18n.t('mainDocs.commit.validationFailed'))
          : undefined,
      )
      continue
    }
    if (decision === 'conflict') {
      report.conflicts++
      detail(unit, 'conflict', unit.reason ?? mainI18n.t('mainDocs.commit.conflictNeedsChoice'))
      continue
    }
    if (decision === 'keep') {
      report.skipped++
      detail(unit, 'keep')
      continue
    }
    if (decision === 'skip') {
      report.skipped++
      detail(unit, 'skip')
      if (unit.action === 'create' && !unit.existingId) failed.add(formalId)
      continue
    }

    // 主对象是 shot 时：shot_character / shot_prop 关系与它同事务写入
    const relGroup = unit.type === 'Shot' ? [...(shotGroups.get(unit.obj.id) ?? [])] : []
    const groupPlans: GroupPlan[] = []
    for (const rel of relGroup) {
      const relKey = mapKey(rel.type, rel.obj.id)
      groupedRelations.add(relKey)
      const relDecision = applyChoices(rel, choices.get(relKey))
      const relFormal = mapping.get(relKey) ?? rel.existingId ?? rel.obj.id
      if (relDecision === 'error') {
        report.errors++
        failed.add(relFormal)
        detail(
          rel,
          'error',
          rel.action === 'error'
            ? (rel.reason ?? mainI18n.t('mainDocs.commit.validationFailed'))
            : undefined,
        )
        continue
      }
      if (relDecision === 'conflict') {
        report.conflicts++
        detail(rel, 'conflict', rel.reason ?? mainI18n.t('mainDocs.commit.conflictNeedsChoice'))
        continue
      }
      if (relDecision === 'keep') {
        report.skipped++
        detail(rel, 'keep')
        continue
      }
      if (relDecision === 'skip') {
        report.skipped++
        failed.add(relFormal)
        detail(rel, 'skip')
        continue
      }
      const relPrep = resolveWriteFields(db, rel, relDecision, mapping, failed)
      if (relPrep.missing.length > 0) {
        report.errors++
        failed.add(relFormal)
        detail(rel, 'error', relPrep.missing.join(mainI18n.t('mainDocs.common.sentenceSeparator')))
        continue
      }
      groupPlans.push({
        unit: rel,
        formalId: relFormal,
        decision: relDecision,
        isCreate: relDecision === 'asNew' ? true : !rel.existingId,
        fields: relPrep.fields,
      })
    }

    // 引用替换 + 缺引用检查
    const prep = resolveWriteFields(db, unit, decision, mapping, failed)
    if (prep.missing.length > 0) {
      report.errors++
      detail(unit, 'error', prep.missing.join(mainI18n.t('mainDocs.common.sentenceSeparator')))
      failed.add(formalId)
      for (const plan of groupPlans) {
        report.errors++
        failed.add(plan.formalId)
        detail(plan.unit, 'error', mainI18n.t('mainDocs.commit.relationSkippedAfterMainFailure'))
      }
      continue
    }
    const dropNote = prep.dropped.length > 0
      ? mainI18n.t('mainDocs.commit.droppedOptionalRefs', {
        refs: prep.dropped.join(mainI18n.t('mainDocs.common.sentenceSeparator')),
      })
      : undefined

    // 空数组清空（关系型）
    const clearShotRels: [string, string][] = []
    if (unit.type === 'Shot' && decision === 'clear') {
      if (Array.isArray(unit.obj.fields.characters) && unit.obj.fields.characters.length === 0) {
        clearShotRels.push(['shot_character', formalId])
      }
      if (Array.isArray(unit.obj.fields.props) && unit.obj.fields.props.length === 0) {
        clearShotRels.push(['shot_prop', formalId])
      }
    }

    // asNew：强制执行「新建」，忽略已有对象；formalId 已由 allocateIds 发新号
    const isCreate = decision === 'asNew' ? true : !unit.existingId
    try {
      withCantOpenRetry(() => withTransaction(db, {
        actor: 'external',
        note: mainI18n.t(
          isCreate ? 'mainDocs.commit.importNoteCreate' : 'mainDocs.commit.importNoteUpdate',
        ),
      }, (tx) => {
        const before = unit.existingId ? readRow(db, unit.type, unit.existingId) : null
        writeRow(db, unit.type, formalId, prep.fields, isCreate)
        // 迁移 32：新建场次没给 name 时按回填规则补（表内 id，与新库回填一致）
        if (unit.type === 'SceneOccurrence' && isCreate) {
          db.prepare(
            `UPDATE doc_scene_occurrence
             SET name = COALESCE(location_description, '场次 ' || COALESCE(scene_number, id))
             WHERE biz_id = ? AND name IS NULL`,
          ).run(formalId)
        }
        for (const [kind, source] of clearShotRels) {
          db.prepare(
            `DELETE FROM doc_relationship WHERE relation_kind = ? AND source_biz_id = ?`,
          ).run(kind, source)
        }
        // asNew 不覆盖来源 ID 的别名映射（旧对象仍是这个外部 ID 的正主）
        registerId(db, unit.type, unit.obj.id, formalId, nameOf(unit.obj), decision !== 'asNew')
        const after = readRow(db, unit.type, formalId)
        // 版本：每次正式导入一条（UI-05 §13）
        writeVersion(db, {
          category: CATEGORY_OF_TYPE[unit.type] as Exclude<DocCategory, 'import'>,
          objectBizId: formalId,
          source: 'import',
          summary: decision === 'asNew'
            ? mainI18n.t('mainDocs.commit.versionSummaryAsNew', { packageId: pkg.biz_id })
            : mainI18n.t('mainDocs.commit.versionSummary', { packageId: pkg.biz_id }),
          snapshot: after ?? null,
        })
        tx.record({
          op: isCreate ? 'doc-import-create' : 'doc-import-update',
          entity: TABLE_SPEC[unit.type].table,
          entityId: after ? Number(after.id) : null,
          before,
          after,
          note: mainI18n.t('mainDocs.commit.changeLogNote', { packageId: pkg.biz_id }),
        })
        // 同一事务单元：主对象的关系记录（关系写失败 → 主对象一起回滚，TC-910）
        for (const plan of groupPlans) {
          const relBefore = plan.isCreate
            ? null
            : (plan.unit.existingId ? readRow(db, 'Relationship', plan.unit.existingId) : null)
          writeRow(db, 'Relationship', plan.formalId, plan.fields, plan.isCreate)
          registerId(db, 'Relationship', plan.unit.obj.id, plan.formalId, nameOf(plan.unit.obj), plan.decision !== 'asNew')
          const relAfter = readRow(db, 'Relationship', plan.formalId)
          writeVersion(db, {
            category: 'relationship',
            objectBizId: plan.formalId,
            source: 'import',
            summary: mainI18n.t('mainDocs.commit.versionSummary', { packageId: pkg.biz_id }),
            snapshot: relAfter ?? null,
          })
          tx.record({
            op: plan.isCreate ? 'doc-import-create' : 'doc-import-update',
            entity: 'doc_relationship',
            entityId: relAfter ? Number(relAfter.id) : null,
            before: relBefore,
            after: relAfter,
            note: mainI18n.t('mainDocs.commit.changeLogNoteRelation', { packageId: pkg.biz_id }),
          })
        }
      }))
      if (isCreate) report.created++
      else report.updated++
      if (unit.type === 'Issue') report.issues++
      detail(
        unit,
        isCreate ? 'create' : 'update',
        decision === 'asNew' ? mainI18n.t('mainDocs.commit.importedAsNew') : dropNote,
      )
      for (const plan of groupPlans) {
        if (plan.isCreate) report.created++
        else report.updated++
        detail(plan.unit, plan.isCreate ? 'create' : 'update',
          plan.decision === 'asNew' ? mainI18n.t('mainDocs.commit.importedAsNew') : undefined)
      }
    } catch (err) {
      report.errors++
      failed.add(formalId)
      detail(
        unit,
        'error',
        mainI18n.t('mainDocs.commit.writeFailed', { error: (err as Error).message }),
      )
      for (const plan of groupPlans) {
        report.errors++
        failed.add(plan.formalId)
        detail(plan.unit, 'error', mainI18n.t('mainDocs.commit.relationRolledBack'))
      }
    }
  }

  // 未被采用的 create / asNew 也要阻断后续引用（否则会写出悬空 ID）
  for (const unit of units) {
    const key = mapKey(unit.type, unit.obj.id)
    const pendingCreate = unit.action === 'create' && !unit.existingId
    if (!pendingCreate && !asNew.has(key)) continue
    const formal = mapping.get(key)
    if (!formal) continue
    const written = report.details.some(
      (d) => d.objectType === unit.type && d.objectId === unit.obj.id && d.action === 'create',
    )
    if (!written) failed.add(formal)
  }

  let summaryBase: Record<string, unknown> = {}
  try {
    summaryBase = pkg.summary_json ? JSON.parse(pkg.summary_json) as Record<string, unknown> : {}
  } catch {
    summaryBase = {}
  }
  const commitSummaryJson = JSON.stringify({
    ...summaryBase,
    total: report.created + report.updated + report.skipped + report.conflicts + report.errors,
    create: report.created,
    update: report.updated,
    skip: report.skipped,
    conflict: report.conflicts,
    error: report.errors,
  })
  withCantOpenRetry(() => withTransaction(db, {
    actor: 'external',
    note: mainI18n.t('mainDocs.commit.importCommitNote'),
  }, (tx) => {
    db.prepare(
      `UPDATE doc_import_package
       SET status = 'confirmed', confirmed_at = ?, summary_json = ?
       WHERE id = ? AND status = 'previewed'`,
    ).run(Date.now(), commitSummaryJson, packageId)
    tx.record({
      op: 'doc-import-confirm',
      entity: 'doc_import_package',
      entityId: packageId,
      before: { status: pkg.status },
      after: {
        status: 'confirmed',
        importMode: pkg.import_mode,
        created: report.created,
        updated: report.updated,
        skipped: report.skipped,
        conflicts: report.conflicts,
        errors: report.errors,
      },
    })
  }))

  return report
}

/** 关系两端的类型推断（校验和 commit 共用的小工具） */
export function refTypeOf(field: string, sourceOnwerType?: string): DocObjectType | null {
  if (field === 'owner_biz_id') {
    const t = (sourceOnwerType ?? '').toLowerCase()
    const map: Record<string, DocObjectType> = {
      project: 'Project',
      episode: 'Episode',
      character: 'Character',
      scene: 'Scene',
      prop: 'Prop',
      shot: 'Shot',
    }
    return map[t] ?? null
  }
  return REF_TARGET[field] ?? null
}

/** 供 API 层读列表 */
export interface ImportPackageRow {
  id: number
  bizId: string
  fileName: string | null
  fileFormat: string
  importMode: string
  operation: 'import' | 'clear'
  status: string
  summary: Record<string, number> | null
  createdAt: number
  confirmedAt: number | null
}

export function listPackages(db: DatabaseSync, limit = 100): ImportPackageRow[] {
  const rows = db
    .prepare(
      `SELECT id, biz_id, file_name, file_format, import_mode, operation, status,
              summary_json, created_at, confirmed_at
       FROM doc_import_package ORDER BY id DESC LIMIT ?`,
    )
    .all(limit) as {
    id: number
    biz_id: string
    file_name: string | null
    file_format: string
    import_mode: string
    operation: string
    status: string
    summary_json: string | null
    created_at: number
    confirmed_at: number | null
  }[]
  return rows.map((r) => ({
    id: Number(r.id),
    bizId: r.biz_id,
    fileName: r.file_name,
    fileFormat: r.file_format,
    importMode: r.import_mode,
    operation: r.operation === 'clear' ? 'clear' : 'import',
    status: r.status,
    summary: numericSummary(r.summary_json),
    createdAt: Number(r.created_at),
    confirmedAt: r.confirmed_at === null ? null : Number(r.confirmed_at),
  }))
}

/** summary_json 里既有计数也有 files 数组：这里只取数字键，给列表用 */
export function numericSummary(raw: string | null): Record<string, number> | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number') out[k] = v
    }
    return out
  } catch {
    return null
  }
}

/** 保留给调用方做"选了什么"的显式类型检查 */
export function choiceOf(choices: ImportChoice[] | undefined, type: DocObjectType, id: string): ImportChoiceAction | undefined {
  return choices?.find((c) => c.objectType === type && c.objectId === id)?.action
}
