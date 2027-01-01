/**
 * UI-05 资料管理列表 —— 五类资料（剧本 / 角色 / 场景 / 道具 / 分镜）+ 全部。
 *
 * 只读；所有查询都过滤 `deleted_at IS NULL`（讨论20 R-014 逻辑删除）。
 * 来源来自 doc_version 最新一条，状态来自已确认导入批次的问题等级与待确认资料。
 */

import type { DatabaseSync } from 'node:sqlite'
import type {
  DocUiCategory,
  DocUiCounts,
  DocUiListReq,
  DocUiListResult,
  DocUiRow,
  DocUiStatus,
} from '@shared/ipc-contract'
import mainI18n from '../i18n.ts'

type RealCategory = Exclude<DocUiCategory, 'all'>

const CATS: RealCategory[] = ['script', 'character', 'scene', 'prop', 'shot', 'prompt']

const SHOT_SIZE_KEYS: Record<string, string> = {
  远景: 'workbench.options.shotSizes.far',
  大远景: 'workbench.options.shotSizes.extremeFar',
  全景: 'workbench.options.shotSizes.full',
  中全景: 'workbench.options.shotSizes.mediumFull',
  中景: 'workbench.options.shotSizes.medium',
  中近景: 'workbench.options.shotSizes.mediumClose',
  近景: 'workbench.options.shotSizes.close',
  特写: 'workbench.options.shotSizes.closeUp',
  大特写: 'workbench.options.shotSizes.extremeCloseUp',
  空镜: 'workbench.options.shotSizes.empty',
}

/** 分类 → 表 / 名称列 / 搜素列 */
const SPEC: Record<RealCategory, {
  table: string
  select: string
  codeExpr: string
  nameExpr: string
  search: string[]
}> = {
  script: {
    table: 'doc_script',
    select: `biz_id, title, content, updated_at`,
    codeExpr: `biz_id`,
    nameExpr: `COALESCE(NULLIF(title, ''), biz_id)`,
    search: ['title', 'content', 'biz_id'],
  },
  character: {
    table: 'doc_character',
    select: `biz_id, name, identity, gender, appearance, personality, background, notes, updated_at`,
    codeExpr: `biz_id`,
    nameExpr: `COALESCE(NULLIF(name, ''), biz_id)`,
    search: ['name', 'identity', 'appearance', 'personality', 'background', 'notes', 'biz_id'],
  },
  scene: {
    table: 'doc_scene',
    select: `biz_id, name, location_type, description, fixed_elements, lighting, visual_style, notes, updated_at`,
    codeExpr: `biz_id`,
    nameExpr: `COALESCE(NULLIF(name, ''), biz_id)`,
    search: ['name', 'location_type', 'description', 'fixed_elements', 'lighting', 'visual_style', 'notes', 'biz_id'],
  },
  prop: {
    table: 'doc_prop',
    select: `biz_id, name, category, description, special_features, notes, updated_at`,
    codeExpr: `biz_id`,
    nameExpr: `COALESCE(NULLIF(name, ''), biz_id)`,
    search: ['name', 'category', 'description', 'special_features', 'notes', 'biz_id'],
  },
  shot: {
    table: 'doc_shot',
    select: `biz_id, shot_number, shot_description, dialogue, narration, character_action, shot_size, camera_movement, updated_at`,
    codeExpr: `CASE WHEN shot_number IS NULL THEN biz_id ELSE 'S' || printf('%03d', shot_number) END`,
    nameExpr: `COALESCE(NULLIF(shot_description, ''), biz_id)`,
    search: ['shot_description', 'dialogue', 'narration', 'character_action', 'biz_id'],
  },
  prompt: {
    table: 'doc_prompt',
    select: `biz_id, owner_type, owner_biz_id, prompt_type, purpose, content, updated_at`,
    codeExpr: `biz_id`,
    // 提示词没有名称列：显示内容前 40 字，空内容回退 biz_id
    nameExpr: `COALESCE(NULLIF(substr(content, 1, 40), ''), biz_id)`,
    search: ['content', 'biz_id', 'owner_biz_id'],
  },
}

function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v)
}

function cut(s: string, max = 60): string {
  const t = s.trim()
  return t.length > max ? `${t.slice(0, max)}…` : t
}

/** 最新版本（来源 / 版本号） */
function versionMap(db: DatabaseSync): Map<string, { versionNo: number; source: string }> {
  const out = new Map<string, { versionNo: number; source: string }>()
  const rows = db
    .prepare(
      `SELECT object_category, object_biz_id, version_no, source FROM doc_version
       ORDER BY version_no ASC`,
    )
    .all() as { object_category: string; object_biz_id: string; version_no: number; source: string }[]
  for (const r of rows) {
    out.set(`${r.object_category}:${r.object_biz_id}`, {
      versionNo: Number(r.version_no),
      source: str(r.source),
    })
  }
  return out
}

/** 已确认导入批次里出现过的错误 / 警告 */
function issueMap(db: DatabaseSync): Map<string, DocUiStatus> {
  const out = new Map<string, DocUiStatus>()
  const rows = db
    .prepare(
      `SELECT i.object_biz_id, i.level
       FROM doc_import_issue i
       JOIN doc_import_package p ON p.id = i.package_id
       WHERE p.status = 'confirmed' AND i.object_biz_id IS NOT NULL AND i.object_biz_id <> ''`,
    )
    .all() as { object_biz_id: string; level: string }[]
  for (const r of rows) {
    const key = str(r.object_biz_id)
    if (r.level === 'error') out.set(key, 'error')
    else if (r.level === 'warning' && out.get(key) !== 'error') out.set(key, 'warning')
  }
  return out
}

/** 还有待确认 Issue 的对象 */
function pendingSet(db: DatabaseSync): Set<string> {
  const out = new Set<string>()
  const rows = db
    .prepare(
      `SELECT object_biz_id FROM doc_issue
       WHERE deleted_at IS NULL AND status = 'pending' AND object_biz_id IS NOT NULL`,
    )
    .all() as { object_biz_id: string }[]
  for (const r of rows) out.add(str(r.object_biz_id))
  return out
}

function statusOf(
  bizId: string,
  issues: Map<string, DocUiStatus>,
  pending: Set<string>,
): DocUiStatus {
  if (issues.get(bizId) === 'error') return 'error'
  if (pending.has(bizId)) return 'pending'
  if (issues.get(bizId) === 'warning') return 'warning'
  return 'normal'
}

function sourceOf(v: { versionNo: number; source: string } | undefined): string {
  if (!v) return mainI18n.t('docLabels.sources.unknown')
  if (v.source === 'create') return mainI18n.t('docLabels.sources.manual')
  if (v.source === 'edit') return mainI18n.t('docLabels.sources.manual')
  // import：首次导入 / 后续导入
  return v.versionNo <= 1
    ? mainI18n.t('docLabels.sources.initialImport')
    : mainI18n.t('docLabels.sources.subsequentImport')
}

function rowsOfCategory(
  db: DatabaseSync,
  category: RealCategory,
  keyword: string,
  versions: Map<string, { versionNo: number; source: string }>,
  issues: Map<string, DocUiStatus>,
  pending: Set<string>,
): DocUiRow[] {
  const spec = SPEC[category]
  const where = ['deleted_at IS NULL']
  const params: string[] = []
  if (keyword) {
    where.push(`(${spec.search.map((c) => `COALESCE(${c}, '') LIKE ?`).join(' OR ')})`)
    for (let i = 0; i < spec.search.length; i++) params.push(`%${keyword}%`)
  }
  const rows = db
    .prepare(`SELECT ${spec.select} FROM ${spec.table} WHERE ${where.join(' AND ')}`)
    .all(...(params as never[])) as Record<string, unknown>[]
  return rows.map((r) => {
    const bizId = str(r.biz_id)
    const v = versions.get(`${category}:${bizId}`)
    return {
      id: bizId,
      category,
      name: cut(str(evalExpr(r, category)) || bizId),
      code: str(evalCode(r, category)) || bizId,
      typeLabel: typeLabelOf(category, r),
      source: sourceOf(v),
      status: statusOf(bizId, issues, pending),
      updatedAt: Number(r.updated_at) || 0,
      versionNo: v?.versionNo ?? 0,
    }
  })
}

/** 名称：分镜取画面描述前置镜号，其余取名称列 */
function evalExpr(r: Record<string, unknown>, category: RealCategory): string {
  if (category === 'shot') {
    const code = str(r.shot_number) ? `S${String(Number(r.shot_number)).padStart(3, '0')}` : ''
    const desc = str(r.shot_description)
    return desc ? `${code} ${cut(desc, 40)}` : code
  }
  if (category === 'script') return str(r.title)
  if (category === 'prompt') return cut(str(r.content), 40)
  return str(r.name)
}

function evalCode(r: Record<string, unknown>, category: RealCategory): string {
  if (category === 'shot') {
    const n = Number(r.shot_number)
    return Number.isFinite(n) && n > 0 ? `S${String(n).padStart(3, '0')}` : str(r.biz_id)
  }
  return str(r.biz_id)
}

function typeLabelOf(category: RealCategory, r: Record<string, unknown>): string {
  if (category === 'shot') {
    const size = str(r.shot_size)
    const sizeKey = SHOT_SIZE_KEYS[size]
    if (sizeKey && mainI18n.exists(sizeKey)) return mainI18n.t(sizeKey)
    return size || mainI18n.t('docLabels.rowTypes.shot')
  }
  if (category === 'scene') return str(r.location_type) || mainI18n.t('docLabels.rowTypes.scene')
  if (category === 'prop') return str(r.category) || mainI18n.t('docLabels.rowTypes.prop')
  if (category === 'character') return str(r.identity) || mainI18n.t('docLabels.rowTypes.character')
  if (category === 'prompt') {
    const t = str(r.prompt_type)
    if (t === 'image') return mainI18n.t('docLabels.promptTypes.image')
    if (t === 'video') return mainI18n.t('docLabels.promptTypes.video')
    return mainI18n.t('docLabels.defaults.prompt')
  }
  return mainI18n.t('docLabels.rowTypes.script')
}

function countOf(db: DatabaseSync, category: RealCategory): number {
  const r = db
    .prepare(`SELECT COUNT(*) AS n FROM ${SPEC[category].table} WHERE deleted_at IS NULL`)
    .get() as { n?: number } | undefined
  return Number(r?.n ?? 0)
}

export function listCenter(db: DatabaseSync, req: DocUiListReq): DocUiListResult {  const counts: DocUiCounts = {
    all: 0,
    script: 0,
    character: 0,
    scene: 0,
    prop: 0,
    shot: 0,
    prompt: 0,
    import: 0,
  }
  for (const cat of CATS) {
    counts[cat] = countOf(db, cat)
    counts.all += counts[cat]
  }
  const importRow = db
    .prepare(`SELECT COUNT(*) AS n FROM doc_import_package WHERE status = 'confirmed'`)
    .get() as { n?: number } | undefined
  counts.import = Number(importRow?.n ?? 0)

  const selected: RealCategory[] = req.category === 'all' ? CATS : [req.category]
  const versions = versionMap(db)
  const issues = issueMap(db)
  const pending = pendingSet(db)
  const keyword = (req.keyword ?? '').trim()
  let rows: DocUiRow[] = []
  for (const cat of selected) {
    rows = rows.concat(rowsOfCategory(db, cat, keyword, versions, issues, pending))
  }

  if (req.status && req.status !== 'all') rows = rows.filter((r) => r.status === req.status)

  const sort = req.sort ?? 'updated_desc'
  rows.sort((a, b) => {
    if (sort === 'updated_asc') return a.updatedAt - b.updatedAt
    if (sort === 'name_asc') return a.name.localeCompare(b.name, 'zh-Hans-CN')
    return b.updatedAt - a.updatedAt
  })
  return { rows, counts }
}

/** 详情顶部要的三项派生信息：当前版本 / 来源 / 状态 */
export function docUiMeta(
  db: DatabaseSync,
  category: Exclude<DocUiCategory, 'all'>,
  bizId: string,
): { versionNo: number; source: string; status: DocUiStatus } {
  const v = versionMap(db).get(`${category}:${bizId}`)
  return {
    versionNo: v?.versionNo ?? 0,
    source: sourceOf(v),
    status: statusOf(bizId, issueMap(db), pendingSet(db)),
  }
}
