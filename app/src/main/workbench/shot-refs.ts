/**
 * 镜头参考素材（临时参考）—— V1 验收清单 D「可以添加临时参考素材」。
 *
 * 规则：
 *   · **不进入资产库**：只建 `doc_media_file` + `doc_shot_ref`，不建 `doc_media_version`；
 *     没有版本号、没有采用 / 默认状态（R-026 / R-027 不适用于它）。
 *   · 两路来源：本地图片导入（复制进 `media/refs/`）；其他镜头的已采用图（只引用文件）。
 *   · 同一镜头同一文件只保留一条有效参考；移除是逻辑移除，文件保留（历史任务快照可能引用）。
 *   · 生成时把 ref 的 biz_id / 文件哈希写进任务快照（见 `workbench/video-gen.ts`）。
 */

import { existsSync, mkdirSync, readFileSync, rmSync, copyFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { WorkbenchAdoptedImageRow, WorkbenchShotRef } from '@shared/ipc-contract'
import { withTransaction } from '../db/change-log.ts'
import { allocateReadableId } from '../domain/readable-id.ts'
import { abs } from '../project/layout.ts'
import { sha256Buffer } from '../project/hash.ts'
import { WorkbenchError } from './shots.ts'
import mainI18n from '../i18n.ts'

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp'])

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function pad3(n: number): string {
  return String(n).padStart(3, '0')
}

function mimeOf(ext: string): string {
  switch (ext) {
    case '.png': return 'image/png'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.webp': return 'image/webp'
    default: return 'application/octet-stream'
  }
}

interface ShotRefRow {
  biz_id: string
  shot_biz_id: string
  media_file_biz_id: string
  source_kind: string
  source_version_biz_id: string | null
  source_shot_biz_id: string | null
  created_at: number
  rel_path: string
  file_name: string
  mime: string
  sha256: string
}

function getShot(db: DatabaseSync, shotBizId: string): { biz_id: string } {
  const row = db
    .prepare(`SELECT biz_id FROM doc_shot WHERE biz_id = ? AND deleted_at IS NULL LIMIT 1`)
    .get(shotBizId) as { biz_id?: string } | undefined
  if (!row) {
    throw new WorkbenchError(
      'shotNotFound',
      mainI18n.t('mainWorkbenchOps.shared.shotNotFound', { shotBizId }),
    )
  }
  return { biz_id: String(row.biz_id) }
}

function shotLabelOf(db: DatabaseSync, shotBizId: string): string | null {
  const row = db
    .prepare(
      `SELECT s.shot_number, e.episode_number
       FROM doc_shot s
       LEFT JOIN doc_episode e ON e.biz_id = s.episode_biz_id
       WHERE s.biz_id = ?`,
    )
    .get(shotBizId) as { shot_number?: number; episode_number?: number } | undefined
  if (!row) return null
  return `${pad2(Number(row.episode_number ?? 0))}-${pad3(Number(row.shot_number ?? 0))}`
}

function rowOf(db: DatabaseSync, row: ShotRefRow): WorkbenchShotRef {
  return {
    bizId: row.biz_id,
    shotBizId: row.shot_biz_id,
    sourceKind: row.source_kind === 'shotVersion' ? 'shotVersion' : 'import',
    mediaFileBizId: row.media_file_biz_id,
    relPath: row.rel_path,
    mime: row.mime,
    sha256: row.sha256,
    sourceVersionBizId: row.source_version_biz_id,
    sourceShotBizId: row.source_shot_biz_id,
    sourceShotLabel: row.source_shot_biz_id ? shotLabelOf(db, row.source_shot_biz_id) : null,
    createdAt: Number(row.created_at),
  }
}

const REF_SELECT = `
  SELECT r.biz_id, r.shot_biz_id, r.media_file_biz_id, r.source_kind,
         r.source_version_biz_id, r.source_shot_biz_id, r.created_at,
         f.rel_path, f.file_name, f.mime, f.sha256
  FROM doc_shot_ref r
  JOIN doc_media_file f ON f.biz_id = r.media_file_biz_id
`

/** 镜头的有效参考素材（按加入顺序） */
export function listShotRefs(db: DatabaseSync, shotBizId: string): WorkbenchShotRef[] {
  const rows = db
    .prepare(`${REF_SELECT} WHERE r.shot_biz_id = ? AND r.removed_at IS NULL ORDER BY r.id`)
    .all(shotBizId) as unknown as ShotRefRow[]
  return rows.map((r) => rowOf(db, r))
}

/** 单条参考素材（视频生成校验用）；不属于该镜头时明确报错 */
export function readShotRef(
  db: DatabaseSync,
  req: { shotBizId: string; refBizId: string },
): WorkbenchShotRef {
  const row = db
    .prepare(`${REF_SELECT} WHERE r.biz_id = ? AND r.removed_at IS NULL`)
    .get(req.refBizId) as ShotRefRow | undefined
  if (!row) {
    throw new WorkbenchError(
      'refNotFound',
      mainI18n.t('mainWorkbenchOps.shotRefs.refNotFound', { refBizId: req.refBizId }),
    )
  }
  if (row.shot_biz_id !== req.shotBizId) {
    throw new WorkbenchError(
      'refNotShot',
      mainI18n.t('mainWorkbenchOps.shotRefs.refWrongShot', {
        refBizId: req.refBizId,
        ownerShotBizId: row.shot_biz_id,
        shotBizId: req.shotBizId,
      }),
    )
  }
  if (!String(row.mime).startsWith('image/')) {
    throw new WorkbenchError(
      'refNotImage',
      mainI18n.t('mainWorkbenchOps.shotRefs.refNotImage', { refBizId: req.refBizId }),
    )
  }
  return rowOf(db, row)
}

/** 所有镜头的「已采用图片」（弹窗按分集 / 镜头分组由界面完成） */
export function listAdoptedShotImages(
  db: DatabaseSync,
  req: { excludeShotBizId?: string } = {},
): WorkbenchAdoptedImageRow[] {
  const exclude = String(req.excludeShotBizId ?? '').trim()
  const rows = db
    .prepare(
      `SELECT s.biz_id AS shot_biz_id, s.shot_number, e.biz_id AS episode_biz_id,
              e.episode_number, v.biz_id AS version_biz_id, f.rel_path, v.created_at
       FROM doc_media_version v
       JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
       JOIN doc_shot s ON s.biz_id = v.asset_biz_id
       LEFT JOIN doc_episode e ON e.biz_id = s.episode_biz_id
       WHERE v.asset_type = 'shot' AND v.media_kind = 'image'
         AND v.review_status = 'adopted' AND v.deleted_at IS NULL AND f.lifecycle = 'active'
         AND s.deleted_at IS NULL
         AND (? = '' OR s.biz_id <> ?)
       ORDER BY e.episode_number, s.shot_number, v.id`,
    )
    .all(exclude, exclude) as {
    shot_biz_id: string
    shot_number: number
    episode_biz_id: string | null
    episode_number: number | null
    version_biz_id: string
    rel_path: string
    created_at: number
  }[]
  return rows.map((r) => ({
    episodeBizId: String(r.episode_biz_id ?? ''),
    episodeLabel: mainI18n.t('mainWorkbenchOps.shared.episodeLabel', {
      episode: pad2(Number(r.episode_number ?? 0)),
    }),
    shotBizId: String(r.shot_biz_id),
    shotLabel: `${pad2(Number(r.episode_number ?? 0))}-${pad3(Number(r.shot_number ?? 0))}`,
    versionBizId: String(r.version_biz_id),
    relPath: String(r.rel_path),
    createdAt: Number(r.created_at),
  }))
}

export interface ImportTempRefResult {
  imported: number
  skipped: number
  rejected: { file: string; reason: string }[]
  refs: WorkbenchShotRef[]
}

/**
 * 导入本地图片作为镜头参考素材：复制到 `media/refs/REF_xxxxxx.ext`，
 * 只建 `doc_media_file`（不建版本）。同一镜头已有同 sha256 的参考 → skipped。
 */
export function importTempRefs(
  db: DatabaseSync,
  root: string,
  req: { shotBizId: string; files: string[] },
): ImportTempRefResult {
  if (!String(root ?? '').trim()) {
    throw new WorkbenchError('badRoot', mainI18n.t('mainWorkbenchOps.shared.badRoot'))
  }
  getShot(db, req.shotBizId)

  const rejected: { file: string; reason: string }[] = []
  const accepted: { src: string; ext: string; fileName: string; size: number; sha256: string }[] = []
  const seen = new Set<string>()
  let skipped = 0

  const existingHashes = new Set(
    listShotRefs(db, req.shotBizId).map((r) => r.sha256),
  )

  for (const file of req.files ?? []) {
    const name = basename(file)
    const ext = extname(file).toLowerCase()
    if (!IMAGE_EXT.has(ext)) {
      rejected.push({
        file: name,
        reason: mainI18n.t('mainWorkbenchOps.shotRefs.unsupportedImageType', {
          ext: ext || mainI18n.t('mainWorkbenchOps.shared.noExtension'),
        }),
      })
      continue
    }
    if (!existsSync(file)) {
      rejected.push({ file: name, reason: mainI18n.t('mainWorkbenchOps.shotRefs.fileMissing') })
      continue
    }
    let buf: Buffer
    try {
      buf = readFileSync(file)
    } catch (e) {
      rejected.push({
        file: name,
        reason: mainI18n.t('mainWorkbenchOps.shotRefs.readFailed', { error: (e as Error).message }),
      })
      continue
    }
    const sha256 = sha256Buffer(buf)
    if (seen.has(sha256) || existingHashes.has(sha256)) {
      skipped++
      continue
    }
    seen.add(sha256)
    accepted.push({ src: file, ext, fileName: name, size: buf.byteLength, sha256 })
  }

  if (accepted.length === 0) return { imported: 0, skipped, rejected, refs: listShotRefs(db, req.shotBizId) }

  const destRelDir = 'media/refs'
  mkdirSync(abs(root, destRelDir), { recursive: true })

  const now = Date.now()
  const copied: string[] = []
  let imported = 0

  try {
    withTransaction(db, { actor: 'user', note: mainI18n.t('mainWorkbenchOps.shotRefs.noteImportRefs') }, (tx) => {
      for (const a of accepted) {
        // 身份 = sha256（迁移 48 起全库唯一）：同内容已登记就复用文件行，
        // 只给当前镜头加一条参考关系，不复制第二份文件。
        const existing = db
          .prepare(
            `SELECT biz_id, rel_path FROM doc_media_file
              WHERE sha256 = ? AND lifecycle <> 'deleted'
              ORDER BY id LIMIT 1`,
          )
          .get(a.sha256) as { biz_id?: string; rel_path?: string } | undefined

        let fileBizId = ''
        let relPath = ''
        if (existing?.biz_id) {
          fileBizId = String(existing.biz_id)
          relPath = String(existing.rel_path ?? '')
        } else {
          // E-32：文件可读 ID 与引用行 ID 各自从统一发号器取；路径用文件 ID（别名）
          fileBizId = allocateReadableId(db, 'IMG')
          relPath = `${destRelDir}/${fileBizId}${a.ext}`
          while (existsSync(abs(root, relPath))) {
            fileBizId = allocateReadableId(db, 'IMG')
            relPath = `${destRelDir}/${fileBizId}${a.ext}`
          }

          copyFileSync(a.src, abs(root, relPath))
          copied.push(abs(root, relPath))

          db.prepare(
            `INSERT INTO doc_media_file(
               biz_id, rel_path, file_name, mime, size, sha256, source_type,
               lifecycle, status, created_at
             ) VALUES(?,?,?,?,?,?, 'imported', 'active', 'ok', ?)`,
          ).run(fileBizId, relPath, a.fileName, mimeOf(a.ext), a.size, a.sha256, now)
        }

        const refBizId = allocateReadableId(db, 'REF')

        db.prepare(
          `INSERT INTO doc_shot_ref(
             biz_id, shot_biz_id, media_file_biz_id, source_kind, created_at
           ) VALUES(?,?,?, 'import', ?)`,
        ).run(refBizId, req.shotBizId, fileBizId, now)

        tx.record({
          op: 'workbench-import-temp-ref',
          entity: 'doc_shot_ref',
          before: null,
          after: {
            biz_id: refBizId,
            shot_biz_id: req.shotBizId,
            media_file: { biz_id: fileBizId, rel_path: relPath, sha256: a.sha256 },
          },
          note: mainI18n.t('mainWorkbenchOps.shotRefs.recordImportRef', { fileName: a.fileName }),
        })
        imported++
      }
    })
  } catch (e) {
    for (const p of copied) {
      try { rmSync(p, { force: true }) } catch { /* 尽力而为 */ }
    }
    throw e
  }

  return { imported, skipped, rejected, refs: listShotRefs(db, req.shotBizId) }
}

/**
 * 从其他镜头的已采用图片加入参考素材：只引用已有文件，不复制、不建版本。
 * 同一镜头同一文件已存在 → 幂等返回现有那条。
 */
export function addShotRefFromVersion(
  db: DatabaseSync,
  root: string,
  req: { shotBizId: string; sourceVersionBizId: string },
): WorkbenchShotRef {
  if (!String(root ?? '').trim()) {
    throw new WorkbenchError('badRoot', mainI18n.t('mainWorkbenchOps.shared.badRoot'))
  }
  getShot(db, req.shotBizId)
  const v = db
    .prepare(
      `SELECT v.biz_id, v.media_file_biz_id, v.asset_type, v.asset_biz_id,
              v.media_kind, v.review_status, f.lifecycle, f.mime, f.rel_path
       FROM doc_media_version v
       JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
       WHERE v.biz_id = ?`,
    )
    .get(req.sourceVersionBizId) as {
    biz_id?: string
    media_file_biz_id?: string
    asset_type?: string
    asset_biz_id?: string
    media_kind?: string
    review_status?: string
    lifecycle?: string
    mime?: string
    rel_path?: string
  } | undefined
  if (!v) {
    throw new WorkbenchError(
      'versionNotFound',
      mainI18n.t('mainWorkbenchOps.shared.imageVersionNotFound', {
        versionBizId: req.sourceVersionBizId,
      }),
    )
  }
  if (v.asset_type !== 'shot') {
    throw new WorkbenchError(
      'versionNotShot',
      mainI18n.t('mainWorkbenchOps.shotRefs.versionNotShot'),
    )
  }
  if (v.media_kind !== 'image' || !String(v.mime ?? '').startsWith('image/')) {
    throw new WorkbenchError(
      'versionNotImage',
      mainI18n.t('mainWorkbenchOps.shared.versionNotImage', {
        versionBizId: req.sourceVersionBizId,
      }),
    )
  }
  if (v.review_status !== 'adopted') {
    throw new WorkbenchError(
      'versionNotAdopted',
      mainI18n.t('mainWorkbenchOps.shotRefs.versionNotAdopted', {
        versionBizId: req.sourceVersionBizId,
        reviewStatus: v.review_status,
      }),
    )
  }
  if (v.lifecycle !== 'active') {
    throw new WorkbenchError(
      'versionFileGone',
      mainI18n.t('mainWorkbenchOps.shotRefs.versionFileUnavailable', {
        versionBizId: req.sourceVersionBizId,
        lifecycle: v.lifecycle,
      }),
    )
  }
  if (!existsSync(abs(root, String(v.rel_path ?? '')))) {
    throw new WorkbenchError(
      'versionFileMissing',
      mainI18n.t('mainWorkbenchOps.shotRefs.versionFileMissing', {
        versionBizId: req.sourceVersionBizId,
        relPath: v.rel_path,
      }),
    )
  }

  const existing = db
    .prepare(
      `SELECT biz_id FROM doc_shot_ref
       WHERE shot_biz_id = ? AND media_file_biz_id = ? AND removed_at IS NULL`,
    )
    .get(req.shotBizId, String(v.media_file_biz_id)) as { biz_id?: string } | undefined

  if (existing) {
    const row = db
      .prepare(`${REF_SELECT} WHERE r.biz_id = ?`)
      .get(String(existing.biz_id)) as ShotRefRow | undefined
    if (row) return rowOf(db, row)
  }

  const now = Date.now()
  const refBizId = allocateReadableId(db, 'REF')
  withTransaction(db, { actor: 'user', note: mainI18n.t('mainWorkbenchOps.shotRefs.noteAddFromVersion') }, (tx) => {
    db.prepare(
      `INSERT INTO doc_shot_ref(
         biz_id, shot_biz_id, media_file_biz_id, source_kind,
         source_version_biz_id, source_shot_biz_id, created_at
       ) VALUES(?,?,?, 'shotVersion', ?,?,?)`,
    ).run(
      refBizId,
      req.shotBizId,
      String(v.media_file_biz_id),
      String(v.biz_id),
      String(v.asset_biz_id),
      now,
    )
    tx.record({
      op: 'workbench-add-shot-ref',
      entity: 'doc_shot_ref',
      before: null,
      after: {
        biz_id: refBizId,
        shot_biz_id: req.shotBizId,
        source_version_biz_id: String(v.biz_id),
        source_shot_biz_id: String(v.asset_biz_id),
      },
      note: mainI18n.t('mainWorkbenchOps.shotRefs.recordAddFromVersion'),
    })
  })

  const row = db.prepare(`${REF_SELECT} WHERE r.biz_id = ?`).get(refBizId) as ShotRefRow | undefined
  if (!row) {
    throw new WorkbenchError(
      'refNotFound',
      mainI18n.t('mainWorkbenchOps.shotRefs.refWriteFailed', { refBizId }),
    )
  }
  return rowOf(db, row)
}

/** 移除参考素材：只写 removed_at，不删文件（历史任务快照仍可追溯） */
export function removeShotRef(
  db: DatabaseSync,
  req: { shotBizId: string; refBizId: string },
): { removed: true } {
  getShot(db, req.shotBizId)
  const row = db
    .prepare(
      `SELECT biz_id, shot_biz_id, removed_at FROM doc_shot_ref WHERE biz_id = ?`,
    )
    .get(req.refBizId) as { biz_id?: string; shot_biz_id?: string; removed_at?: number | null } | undefined
  if (!row) {
    throw new WorkbenchError(
      'refNotFound',
      mainI18n.t('mainWorkbenchOps.shotRefs.refNotFound', { refBizId: req.refBizId }),
    )
  }
  if (String(row.shot_biz_id) !== req.shotBizId) {
    throw new WorkbenchError(
      'refNotShot',
      mainI18n.t('mainWorkbenchOps.shotRefs.refNotOwnedByShot', {
        refBizId: req.refBizId,
        shotBizId: req.shotBizId,
      }),
    )
  }
  if (row.removed_at) return { removed: true }

  withTransaction(db, { actor: 'user', note: mainI18n.t('mainWorkbenchOps.shotRefs.noteRemoveRef') }, (tx) => {
    db.prepare(`UPDATE doc_shot_ref SET removed_at = ? WHERE biz_id = ?`).run(Date.now(), req.refBizId)
    tx.record({
      op: 'workbench-remove-shot-ref',
      entity: 'doc_shot_ref',
      before: { biz_id: req.refBizId, removed_at: null },
      after: { biz_id: req.refBizId, removed_at: Date.now() },
      note: mainI18n.t('mainWorkbenchOps.shotRefs.recordRemoveRef'),
    })
  })
  return { removed: true }
}
