/**
 * 导入批次详情 —— UI-05 §12.3 导入记录详情。
 *
 * 返回：原始文件（含可打开位置的绝对路径）、解析摘要、分级问题、关联资料。
 * 只读，不写库。
 */

import type { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import type {
  DocImportFileRow,
  DocImportIssueRow,
  DocImportPackageDetail,
  DocImportPackageRow,
} from '@shared/ipc-contract'
import type { ImportFileDraft, ImportIssueLevel } from './types.ts'
import { CATEGORY_OF_TYPE } from './types.ts'
import { listPackages, numericSummary } from './commit.ts'
import mainI18n from '../i18n.ts'

interface PackageDbRow {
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
  stored_rel_path: string | null
  original_name: string | null
  file_size: number | null
}

function absOf(root: string, rel: string | null): string | null {
  if (!rel) return null
  return join(root, ...rel.split('/'))
}

function filesOf(root: string, pkg: PackageDbRow): DocImportFileRow[] {
  let drafts: ImportFileDraft[] = []
  if (pkg.summary_json) {
    try {
      const parsed = JSON.parse(pkg.summary_json) as { files?: ImportFileDraft[] }
      if (Array.isArray(parsed.files)) drafts = parsed.files
    } catch { /* 旧批次没有 files，走下面的兜底 */ }
  }
  if (drafts.length === 0 && (pkg.original_name || pkg.stored_rel_path)) {
    drafts = [{
      fileName: pkg.original_name ?? pkg.file_name ?? mainI18n.t('mainDocs.packages.unknownFile'),
      format: pkg.file_format,
      size: Number(pkg.file_size ?? 0),
      status: 'parsed',
      storedRelPath: pkg.stored_rel_path,
      objectCount: 0,
    }]
  }
  return drafts.map((d) => ({
    fileName: d.fileName,
    format: d.format,
    size: Number(d.size) || 0,
    status: d.status,
    storedRelPath: d.storedRelPath,
    absPath: absOf(root, d.storedRelPath),
    objectCount: Number(d.objectCount) || 0,
    ...(d.message ? { message: d.message } : {}),
  }))
}

function issuesOf(db: DatabaseSync, packageId: number): DocImportIssueRow[] {
  const rows = db
    .prepare(
      `SELECT id, file_name, category, object_biz_id, level, field_path, message
       FROM doc_import_issue WHERE package_id = ?
       ORDER BY CASE level WHEN 'error' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, id`,
    )
    .all(packageId) as {
    id: number
    file_name: string | null
    category: string | null
    object_biz_id: string | null
    level: string
    field_path: string | null
    message: string | null
  }[]
  return rows.map((r) => ({
    id: Number(r.id),
    fileName: r.file_name ?? '',
    category: r.category ?? '',
    objectBizId: r.object_biz_id ?? '',
    level: (r.level as ImportIssueLevel) ?? 'info',
    fieldPath: r.field_path ?? '',
    message: r.message ?? '',
  }))
}

/** 批次里记录过的对象 → 已写入的正式对象（名称从 doc_id_index 取） */
function objectsOf(
  db: DatabaseSync,
  packageId: number,
): DocImportPackageDetail['objects'] {
  const records = db
    .prepare(
      `SELECT object_type, object_biz_id, action, after_json
       FROM doc_import_record WHERE package_id = ? ORDER BY id`,
    )
    .all(packageId) as {
    object_type: string
    object_biz_id: string | null
    action: string
    after_json: string | null
  }[]
  const out: DocImportPackageDetail['objects'] = []
  const nameOf = db.prepare(
    `SELECT object_name FROM doc_id_index WHERE object_type = ? AND biz_id = ? LIMIT 1`,
  )
  const aliasOf = db.prepare(
    `SELECT object_name FROM doc_id_index WHERE object_type = ? AND biz_id = ? LIMIT 1`,
  )
  for (const rec of records) {
    if (!(rec.object_type in CATEGORY_OF_TYPE)) continue
    const category = CATEGORY_OF_TYPE[rec.object_type as keyof typeof CATEGORY_OF_TYPE]
    let sourceId = rec.object_biz_id ?? ''
    let existing: string | null = null
    try {
      const payload = rec.after_json ? (JSON.parse(rec.after_json) as {
        id?: string
        existing_biz_id?: string | null
      }) : {}
      sourceId = payload.id ?? sourceId
      existing = payload.existing_biz_id ?? null
    } catch { /* 旧记录格式 */ }
    if (!sourceId) continue
    const formal = existing
      ?? (aliasOf.get(`alias:${rec.object_type}`, sourceId) as { object_name?: string } | undefined)?.object_name
      ?? sourceId
    const name = (nameOf.get(rec.object_type, formal) as { object_name?: string } | undefined)?.object_name
    out.push({
      category,
      objectBizId: String(formal),
      action: rec.action,
      name: name ? String(name) : String(formal),
    })
  }
  return out
}

export function packageDetail(
  db: DatabaseSync,
  opts: { root: string; packageId: number },
): DocImportPackageDetail {
  const pkg = db
    .prepare(
      `SELECT id, biz_id, file_name, file_format, import_mode, operation, status, summary_json,
              created_at, confirmed_at, stored_rel_path, original_name, file_size
       FROM doc_import_package WHERE id = ?`,
    )
    .get(opts.packageId) as PackageDbRow | undefined
  if (!pkg) {
    throw new Error(mainI18n.t('mainDocs.packages.notFound', { id: opts.packageId }))
  }

  const row: DocImportPackageRow = {
    id: Number(pkg.id),
    bizId: pkg.biz_id,
    fileName: pkg.file_name,
    fileFormat: pkg.file_format,
    importMode: pkg.import_mode,
    operation: pkg.operation === 'clear' ? 'clear' : 'import',
    status: pkg.status,
    summary: numericSummary(pkg.summary_json),
    createdAt: Number(pkg.created_at),
    confirmedAt: pkg.confirmed_at === null ? null : Number(pkg.confirmed_at),
  }

  return {
    package: row,
    files: filesOf(opts.root, pkg),
    summary: row.summary ?? {},
    issues: issuesOf(db, opts.packageId),
    objects: objectsOf(db, opts.packageId),
  }
}

/** 给 packageDetail 之外的地方（列表状态）复用：批次统计 */
export function packageRows(db: DatabaseSync): DocImportPackageRow[] {
  return listPackages(db)
}
