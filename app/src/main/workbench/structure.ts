/**
 * UI-08 分镜结构写操作 —— 分集 / 场次 / 镜头。
 *
 * 规则（界面设计讨论9.txt）：
 *   · 显示编号可调，内部 ID 不变（§17.2）；结构移动不改镜头内容（§4.7）；
 *   · 删除一律逻辑删除（deleted_at），历史任务 / 图片 / 视频文件不动（§4.8 / §13.1 / R-035）；
 *   · 复制镜头复制文字与角色/道具引用，不复制任务与采用状态（§4.8）；
 *   · 所有写操作走事务 + change_log + doc_version（架构守则 3）。
 */

import type { DatabaseSync } from 'node:sqlite'
import type {
  WorkbenchDeleteInfo,
  WorkbenchShotFields,
  WorkbenchShotSaved,
} from '@shared/ipc-contract'
import { withTransaction } from '../db/change-log.ts'
import { metaOf } from '../doc-edit/meta.ts'
import { allocateId, registerId, retireId, usedIds } from '../doc-edit/ids.ts'
import { writeVersion } from '../doc-version/index.ts'
import { serializeShotVoiceOverride } from '../project/voice.ts'
import { WorkbenchError } from './shots.ts'
import { episodeLabel, sceneLabel, shotLabel } from './tree.ts'
import { isShotDurationMissing } from '../../shared/shot-rules.ts'
import { normalizeShotDuration } from '../domain/shot-duration.ts'
import mainI18n from '../i18n.ts'

function pad3(n: number): string {
  return String(n).padStart(3, '0')
}

interface Row {
  [key: string]: unknown
}

function aliveRow(db: DatabaseSync, table: string, bizId: string, what: string): Row {
  const row = db
    .prepare(`SELECT * FROM ${table} WHERE biz_id = ? AND deleted_at IS NULL LIMIT 1`)
    .get(bizId) as Row | undefined
  if (!row) {
    throw new WorkbenchError('notFound', mainI18n.t('mainWorkbenchCore.structure.notFound', { what, id: bizId }))
  }
  return row
}

function getEpisode(db: DatabaseSync, bizId: string): Row {
  return aliveRow(db, 'doc_episode', bizId, mainI18n.t('mainWorkbenchCore.structure.entity.episode'))
}

function getScene(db: DatabaseSync, bizId: string): Row {
  return aliveRow(db, 'doc_scene_occurrence', bizId, mainI18n.t('mainWorkbenchCore.structure.entity.scene'))
}

function getShot(db: DatabaseSync, bizId: string): Row {
  return aliveRow(db, 'doc_shot', bizId, mainI18n.t('mainWorkbenchCore.structure.entity.shot'))
}

function maxNumber(db: DatabaseSync, table: string, column: string, where = '', params: string[] = []): number {
  const sql = `SELECT MAX(${column}) AS n FROM ${table} ${where}`
  const row = db.prepare(sql).get(...(params as never[])) as { n?: number | null } | undefined
  return Number(row?.n ?? 0) || 0
}

function intAtLeast(v: unknown, min: number, label: string, code: string): number {
  const n = Number(v)
  if (!Number.isInteger(n) || n < min) {
    throw new WorkbenchError(
      code,
      mainI18n.t('mainWorkbenchCore.structure.integerAtLeast', { label, min, value: String(v) }),
    )
  }
  return n
}

function bizIdTaken(db: DatabaseSync, table: string, bizId: string): boolean {
  const row = db.prepare(`SELECT 1 AS hit FROM ${table} WHERE biz_id = ? LIMIT 1`).get(bizId)
  if (row) return true
  const idx = db
    .prepare(`SELECT 1 AS hit FROM doc_id_index WHERE biz_id = ? LIMIT 1`)
    .get(bizId)
  return idx !== undefined
}

function now(): number {
  return Date.now()
}

// ------------------------------------------------------------
// 新建
// ------------------------------------------------------------

export function createEpisode(
  db: DatabaseSync,
  req: { title?: string; episodeNumber?: number },
): { episodeBizId: string } {
  const title = String(req.title ?? '').trim()
  const explicit = req.episodeNumber !== undefined && req.episodeNumber !== null
  let num = explicit
    ? intAtLeast(
      req.episodeNumber,
      1,
      mainI18n.t('mainWorkbenchCore.structure.numberLabels.episode'),
      'badEpisodeNumber',
    )
    : maxNumber(db, 'doc_episode', 'episode_number') + 1

  if (explicit) {
    if (numConflict(db, num) || bizIdTaken(db, 'doc_episode', `EP${pad3(num)}`)) {
      throw new WorkbenchError(
        'duplicateEpisodeNumber',
        mainI18n.t('mainWorkbenchCore.structure.duplicateEpisodeNumber', { number: num }),
      )
    }
  } else {
    // 号永不复用：包含逻辑删除的分集
    while (numConflict(db, num)) num += 1
  }
  let bizId = `EP${pad3(num)}`
  while (!explicit && bizIdTaken(db, 'doc_episode', bizId)) {
    num += 1
    while (numConflict(db, num)) num += 1
    bizId = `EP${pad3(num)}`
  }

  const t = now()
  withTransaction(db, { actor: 'user', note: '新建分集' }, (tx) => {
    db.prepare(
      `INSERT INTO doc_episode(biz_id, episode_number, title, created_at, updated_at)
       VALUES(?,?,?,?,?)`,
    ).run(bizId, num, title || null, t, t)
    registerId(db, metaOf('episode')!, bizId, title || episodeLabel(num))
    writeVersion(db, {
      category: 'episode',
      objectBizId: bizId,
      source: 'create',
      summary: '分镜工作台新建分集',
      snapshot: db.prepare(`SELECT * FROM doc_episode WHERE biz_id = ?`).get(bizId),
    })
    tx.record({
      op: 'workbench-create-episode',
      entity: 'doc_episode',
      after: { biz_id: bizId, episode_number: num, title: title || null },
      note: `新建分集 ${episodeLabel(num)}`,
    })
  })
  return { episodeBizId: bizId }
}

function numConflict(db: DatabaseSync, num: number): boolean {
  return db
    .prepare(`SELECT 1 AS hit FROM doc_episode WHERE episode_number = ? LIMIT 1`)
    .get(num) !== undefined
}

export function createScene(
  db: DatabaseSync,
  req: { episodeBizId: string; name?: string; sceneNumber?: number },
): { sceneOccurrenceBizId: string } {
  const episode = getEpisode(db, String(req.episodeBizId ?? ''))
  const episodeBizId = String(episode.biz_id)
  const name = String(req.name ?? '').trim()

  let num: number
  if (req.sceneNumber === undefined || req.sceneNumber === null) {
    num = maxNumber(db, 'doc_scene_occurrence', 'scene_number', 'WHERE episode_biz_id = ?', [episodeBizId]) + 1
  } else {
    num = intAtLeast(
      req.sceneNumber,
      1,
      mainI18n.t('mainWorkbenchCore.structure.numberLabels.scene'),
      'badSceneNumber',
    )
    const dup = db
      .prepare(
        `SELECT 1 AS hit FROM doc_scene_occurrence
         WHERE episode_biz_id = ? AND scene_number = ? AND deleted_at IS NULL LIMIT 1`,
      )
      .get(episodeBizId, num)
    if (dup) {
      throw new WorkbenchError(
        'duplicateSceneNumber',
        mainI18n.t('mainWorkbenchCore.structure.duplicateSceneNumber', {
          episode: episodeLabel(Number(episode.episode_number)),
          number: num,
        }),
      )
    }
  }

  const meta = metaOf('scene_occurrence')!
  const bizId = allocateId(db, meta, { episodeBizId }).bizId
  const t = now()
  withTransaction(db, { actor: 'user', note: '新建场次' }, (tx) => {
    db.prepare(
      `INSERT INTO doc_scene_occurrence(
         biz_id, episode_biz_id, scene_number, name, created_at, updated_at)
       VALUES(?,?,?,?,?,?)`,
    ).run(bizId, episodeBizId, num, name || null, t, t)
    registerId(db, meta, bizId, name || sceneLabel(num))
    writeVersion(db, {
      category: 'scene_occurrence',
      objectBizId: bizId,
      source: 'create',
      summary: '分镜工作台新建场次',
      snapshot: db.prepare(`SELECT * FROM doc_scene_occurrence WHERE biz_id = ?`).get(bizId),
    })
    tx.record({
      op: 'workbench-create-scene',
      entity: 'doc_scene_occurrence',
      after: { biz_id: bizId, episode_biz_id: episodeBizId, scene_number: num, name: name || null },
      note: `新建场次 ${sceneLabel(num)}`,
    })
  })
  return { sceneOccurrenceBizId: bizId }
}

export interface ShotContentRow {
  biz_id: string
  episode_biz_id: string
  scene_occurrence_biz_id: string | null
  scene_biz_id: string | null
  shot_number: number
  shot_description: string | null
  shot_size: string | null
  camera_angle: string | null
  camera_movement: string | null
  character_action: string | null
  dialogue: string | null
  narration: string | null
  sound_note: string | null
  duration: number | null
  /** 迁移 52：单镜音色覆盖（复制镜头时一起带过去） */
  voice_cfg_json: string | null
  source_script_reference: string | null
  notes: string | null
}

export function createShot(
  db: DatabaseSync,
  req: {
    episodeBizId: string
    sceneOccurrenceBizId: string
    shotNumber?: number
    /**
     * 镜头时长（硬约束 1）。新建空镜头可以先不给（草稿），
     * 给了就必须 > 0；没给 = 待补时长，生成 / 交付前会被阻断。
     */
    duration?: number
  },
): { shotBizId: string; shotNumber: number } {
  const episode = getEpisode(db, String(req.episodeBizId ?? ''))
  const scene = getScene(db, String(req.sceneOccurrenceBizId ?? ''))
  const episodeBizId = String(episode.biz_id)
  if (String(scene.episode_biz_id) !== episodeBizId) {
    throw new WorkbenchError(
      'sceneNotInEpisode',
      mainI18n.t('mainWorkbenchCore.structure.sceneNotInEpisode', {
        scene: String(scene.biz_id),
        episode: episodeBizId,
      }),
    )
  }

  let shotNumber: number
  if (req.shotNumber === undefined || req.shotNumber === null) {
    shotNumber = maxNumber(db, 'doc_shot', 'shot_number', 'WHERE episode_biz_id = ?', [episodeBizId]) + 1
  } else {
    shotNumber = intAtLeast(
      req.shotNumber,
      1,
      mainI18n.t('mainWorkbenchCore.structure.numberLabels.shot'),
      'badShotNumber',
    )
    if (shotNumberTaken(db, episodeBizId, shotNumber)) {
      throw new WorkbenchError(
        'duplicateShotNumber',
        mainI18n.t('mainWorkbenchCore.structure.duplicateShotNumber', {
          episode: episodeLabel(Number(episode.episode_number)),
          number: shotNumber,
        }),
      )
    }
  }

  const meta = metaOf('shot')!
  const bizId = allocateId(db, meta, { episodeBizId }).bizId
  const sceneBizId = scene.scene_biz_id === null || scene.scene_biz_id === undefined
    ? null
    : String(scene.scene_biz_id)
  // 给了时长就必须合法；没给 = 待补时长（不高报，也不补假值）
  const duration = req.duration === undefined || req.duration === null
    ? null
    : normalizeShotDuration(
      req.duration,
      mainI18n.t('mainWorkbenchCore.structure.shotRef', { shot: shotNumber }),
    )
  const t = now()
  withTransaction(db, { actor: 'user', note: '新建镜头' }, (tx) => {
    db.prepare(
      `INSERT INTO doc_shot(
         biz_id, episode_biz_id, scene_occurrence_biz_id, scene_biz_id, shot_number,
         duration, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?)`,
    ).run(
      bizId,
      episodeBizId,
      String(scene.biz_id),
      sceneBizId,
      shotNumber,
      duration,
      t,
      t,
    )
    registerId(db, meta, bizId, `镜头 ${shotNumber}`)
    writeVersion(db, {
      category: 'shot',
      objectBizId: bizId,
      source: 'create',
      summary: '分镜工作台新建镜头',
      snapshot: db.prepare(`SELECT * FROM doc_shot WHERE biz_id = ?`).get(bizId),
    })
    tx.record({
      op: 'workbench-create-shot',
      entity: 'doc_shot',
      after: {
        biz_id: bizId,
        episode_biz_id: episodeBizId,
        scene_occurrence_biz_id: String(scene.biz_id),
        shot_number: shotNumber,
      },
      note: `新建镜头 ${shotLabel(Number(episode.episode_number), shotNumber)}`,
    })
  })
  return { shotBizId: bizId, shotNumber }
}

function shotNumberTaken(db: DatabaseSync, episodeBizId: string, shotNumber: number, except = ''): boolean {
  const row = db
    .prepare(
      `SELECT 1 AS hit FROM doc_shot
       WHERE episode_biz_id = ? AND shot_number = ? AND biz_id <> ? LIMIT 1`,
    )
    .get(episodeBizId, shotNumber, except)
  return row !== undefined
}

// ------------------------------------------------------------
// 重命名 / 自动保存
// ------------------------------------------------------------

export function renameEpisode(
  db: DatabaseSync,
  req: { episodeBizId: string; title: string },
): { updated: true } {
  const row = getEpisode(db, String(req.episodeBizId ?? ''))
  const title = String(req.title ?? '').trim()
  withTransaction(db, { actor: 'user', note: '重命名分集' }, (tx) => {
    db.prepare(`UPDATE doc_episode SET title = ?, updated_at = ? WHERE biz_id = ?`)
      .run(title || null, now(), String(row.biz_id))
    const after = db.prepare(`SELECT * FROM doc_episode WHERE biz_id = ?`).get(String(row.biz_id))
    writeVersion(db, {
      category: 'episode',
      objectBizId: String(row.biz_id),
      source: 'edit',
      summary: '重命名分集',
      snapshot: after,
    })
    tx.record({
      op: 'workbench-rename-episode',
      entity: 'doc_episode',
      before: { title: row.title ?? null },
      after: { title: title || null },
      note: `重命名分集 ${String(row.biz_id)}`,
    })
  })
  return { updated: true }
}

export function renameScene(
  db: DatabaseSync,
  req: { sceneOccurrenceBizId: string; name: string },
): { updated: true } {
  const row = getScene(db, String(req.sceneOccurrenceBizId ?? ''))
  const name = String(req.name ?? '').trim()
  withTransaction(db, { actor: 'user', note: '重命名场次' }, (tx) => {
    db.prepare(`UPDATE doc_scene_occurrence SET name = ?, updated_at = ? WHERE biz_id = ?`)
      .run(name || null, now(), String(row.biz_id))
    const after = db.prepare(`SELECT * FROM doc_scene_occurrence WHERE biz_id = ?`).get(String(row.biz_id))
    writeVersion(db, {
      category: 'scene_occurrence',
      objectBizId: String(row.biz_id),
      source: 'edit',
      summary: '重命名场次',
      snapshot: after,
    })
    tx.record({
      op: 'workbench-rename-scene',
      entity: 'doc_scene_occurrence',
      before: { name: row.name ?? null },
      after: { name: name || null },
      note: `重命名场次 ${String(row.biz_id)}`,
    })
  })
  return { updated: true }
}

const SHOT_TEXT_COLUMNS: Record<string, string> = {
  shotSize: 'shot_size',
  cameraAngle: 'camera_angle',
  cameraMovement: 'camera_movement',
  description: 'shot_description',
  dialogue: 'dialogue',
  narration: 'narration',
  soundNote: 'sound_note',
}

export function updateShot(
  db: DatabaseSync,
  req: {
    shotBizId: string
    fields: WorkbenchShotFields
    expectedUpdatedAt?: number
  },
): WorkbenchShotSaved {
  const row = getShot(db, String(req.shotBizId ?? ''))
  const shotBizId = String(row.biz_id)
  const episodeBizId = String(row.episode_biz_id)

  if (
    req.expectedUpdatedAt !== undefined
    && req.expectedUpdatedAt !== null
    && Number(req.expectedUpdatedAt) !== Number(row.updated_at)
  ) {
    throw new WorkbenchError(
      'editConflict',
      mainI18n.t('mainWorkbenchCore.structure.editConflict', {
        actual: String(row.updated_at),
        expected: String(req.expectedUpdatedAt),
      }),
    )
  }

  const patch: Record<string, unknown> = {}
  const f = req.fields ?? {}

  for (const [key, column] of Object.entries(SHOT_TEXT_COLUMNS)) {
    if (f[key as keyof WorkbenchShotFields] === undefined) continue
    const raw = f[key as keyof WorkbenchShotFields]
    const s = raw === null || raw === undefined ? '' : String(raw).trim()
    patch[column] = s || null
  }

  if (f.duration !== undefined) {
    if (f.duration === null) {
      /*
       * 硬约束 1：拆镜时台词和时长同时定死。
       * 已有值被清空 → 拒绝；本来就没有（历史数据 / 草稿）→ 允许保存其它字段，
       * 但这一镜仍是「待补时长」，生成 / 交付前由领域层阻断（不静默补假值）。
       */
      if (!isShotDurationMissing(row.duration)) {
        throw new WorkbenchError(
          'durationRequired',
          mainI18n.t('mainWorkbenchCore.structure.durationCannotClear', { shot: shotBizId }),
        )
      }
      patch.duration = null
    } else {
      patch.duration = normalizeShotDuration(
        f.duration,
        mainI18n.t('mainWorkbenchCore.structure.shotRef', { shot: shotBizId }),
      )
    }
  }

  if (f.voice !== undefined) {
    // 单镜音色覆盖（硬约束 3）：null = 清掉覆盖、回落到角色默认；指定的角色必须关联在本镜
    patch.voice_cfg_json = serializeShotVoiceOverride(db, shotBizId, f.voice)
  }

  if (f.shotNumber !== undefined) {
    const n = intAtLeast(
      f.shotNumber,
      1,
      mainI18n.t('mainWorkbenchCore.structure.numberLabels.shot'),
      'badShotNumber',
    )
    if (shotNumberTaken(db, episodeBizId, n, shotBizId)) {
      throw new WorkbenchError(
        'duplicateShotNumber',
        mainI18n.t('mainWorkbenchCore.structure.duplicateShotNumberInEpisode', { number: n }),
      )
    }
    patch.shot_number = n
  }

  if (f.sceneOccurrenceBizId !== undefined) {
    if (f.sceneOccurrenceBizId === null) {
      patch.scene_occurrence_biz_id = null
      patch.scene_biz_id = null
    } else {
      const target = getScene(db, String(f.sceneOccurrenceBizId))
      if (String(target.episode_biz_id) !== episodeBizId) {
        throw new WorkbenchError(
          'sceneNotInEpisode',
          mainI18n.t('mainWorkbenchCore.structure.sceneNotInSameEpisode', {
            scene: String(target.biz_id),
          }),
        )
      }
      patch.scene_occurrence_biz_id = String(target.biz_id)
      patch.scene_biz_id = target.scene_biz_id ?? null
    }
  }

  if (Object.keys(patch).length === 0) {
    return { shotBizId, updatedAt: Number(row.updated_at) }
  }

  const t = now()
  withTransaction(db, { actor: 'user', note: '自动保存镜头资料' }, (tx) => {
    const cols = Object.keys(patch)
    db.prepare(
      `UPDATE doc_shot SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE biz_id = ?`,
    ).run(...([...cols.map((c) => patch[c]), t, shotBizId] as never[]))
    const after = db.prepare(`SELECT * FROM doc_shot WHERE biz_id = ?`).get(shotBizId)
    writeVersion(db, {
      category: 'shot',
      objectBizId: shotBizId,
      source: 'edit',
      summary: `自动保存：${cols.join('、')}`,
      snapshot: after,
    })
    tx.record({
      op: 'workbench-update-shot',
      entity: 'doc_shot',
      before: { [Object.keys(patch)[0] ?? 'updated_at']: row[Object.keys(patch)[0] ?? 'updated_at'] },
      after: patch,
      note: `镜头 ${shotBizId} 自动保存（不触发重新生成）`,
    })
  })
  return { shotBizId, updatedAt: t }
}

export function renameShot(
  db: DatabaseSync,
  req: { shotBizId: string; shotNumber: number },
): WorkbenchShotSaved {
  return updateShot(db, { shotBizId: req.shotBizId, fields: { shotNumber: req.shotNumber } })
}

// ------------------------------------------------------------
// 排序 / 移动
// ------------------------------------------------------------

export function reorderEpisode(
  db: DatabaseSync,
  req: { episodeBizId: string; direction: 'up' | 'down' },
): { updated: true } {
  const rows = db
    .prepare(
      `SELECT biz_id, episode_number FROM doc_episode
       WHERE deleted_at IS NULL ORDER BY episode_number, id`,
    )
    .all() as { biz_id: string; episode_number: number }[]
  const idx = rows.findIndex((r) => String(r.biz_id) === req.episodeBizId)
  if (idx < 0) {
    throw new WorkbenchError(
      'notFound',
      mainI18n.t('mainWorkbenchCore.structure.episodeNotFound', { id: req.episodeBizId }),
    )
  }
  const j = req.direction === 'up' ? idx - 1 : idx + 1
  if (j < 0 || j >= rows.length) return { updated: true }

  const ordered = rows.slice()
  const tmp = ordered[idx]
  ordered[idx] = ordered[j]
  ordered[j] = tmp

  // 号不能与逻辑删除的分集冲突；先写负数临时号避免唯一约束，再落最终号
  const deletedNumbers = new Set<number>(
    (db.prepare(`SELECT episode_number FROM doc_episode WHERE deleted_at IS NOT NULL`).all() as {
      episode_number: number
    }[]).map((r) => Number(r.episode_number)),
  )
  const final: { bizId: string; number: number }[] = []
  let next = 1
  for (const r of ordered) {
    while (deletedNumbers.has(next)) next += 1
    final.push({ bizId: String(r.biz_id), number: next })
    next += 1
  }

  withTransaction(db, { actor: 'user', note: '调整分集顺序' }, (tx) => {
    final.forEach((r, i) => {
      db.prepare(`UPDATE doc_episode SET episode_number = ? WHERE biz_id = ?`).run(-(i + 1), r.bizId)
    })
    for (const r of final) {
      db.prepare(`UPDATE doc_episode SET episode_number = ?, updated_at = ? WHERE biz_id = ?`)
        .run(r.number, now(), r.bizId)
    }
    tx.record({
      op: 'workbench-reorder-episode',
      entity: 'doc_episode',
      before: rows.map((r) => `${r.biz_id}:${r.episode_number}`),
      after: final.map((r) => `${r.bizId}:${r.number}`),
      note: `分集 ${req.direction === 'up' ? '上移' : '下移'}`,
    })
  })
  return { updated: true }
}

export function reorderScene(
  db: DatabaseSync,
  req: { sceneOccurrenceBizId: string; direction: 'up' | 'down' },
): { updated: true } {
  const scene = getScene(db, req.sceneOccurrenceBizId)
  const episodeBizId = String(scene.episode_biz_id)
  const rows = db
    .prepare(
      `SELECT biz_id, scene_number FROM doc_scene_occurrence
       WHERE episode_biz_id = ? AND deleted_at IS NULL ORDER BY scene_number, id`,
    )
    .all(episodeBizId) as { biz_id: string; scene_number: number | null }[]
  const idx = rows.findIndex((r) => String(r.biz_id) === String(scene.biz_id))
  const j = req.direction === 'up' ? idx - 1 : idx + 1
  if (idx < 0 || j < 0 || j >= rows.length) return { updated: true }
  const ordered = rows.slice()
  const tmp = ordered[idx]
  ordered[idx] = ordered[j]
  ordered[j] = tmp

  withTransaction(db, { actor: 'user', note: '调整场次顺序' }, (tx) => {
    ordered.forEach((r, i) => {
      db.prepare(`UPDATE doc_scene_occurrence SET scene_number = ?, updated_at = ? WHERE biz_id = ?`)
        .run(i + 1, now(), String(r.biz_id))
    })
    tx.record({
      op: 'workbench-reorder-scene',
      entity: 'doc_scene_occurrence',
      before: rows.map((r) => `${r.biz_id}:${r.scene_number ?? ''}`),
      after: ordered.map((r, i) => `${r.biz_id}:${i + 1}`),
      note: `场次 ${req.direction === 'up' ? '上移' : '下移'}`,
    })
  })
  return { updated: true }
}

export function reorderShot(
  db: DatabaseSync,
  req: {
    shotBizId: string
    targetShotBizId?: string
    direction?: 'up' | 'down'
  },
): { updated: true } {
  const shot = getShot(db, req.shotBizId)
  const sceneId = shot.scene_occurrence_biz_id === null || shot.scene_occurrence_biz_id === undefined
    ? ''
    : String(shot.scene_occurrence_biz_id)
  const rows = db
    .prepare(
      sceneId
        ? `SELECT biz_id, shot_number FROM doc_shot
           WHERE scene_occurrence_biz_id = ? AND deleted_at IS NULL ORDER BY shot_number, id`
        : `SELECT biz_id, shot_number FROM doc_shot
           WHERE episode_biz_id = ? AND scene_occurrence_biz_id IS NULL AND deleted_at IS NULL
           ORDER BY shot_number, id`,
    )
    .all(...(sceneId ? [sceneId] : [String(shot.episode_biz_id)])) as {
    biz_id: string
    shot_number: number
  }[]
  const idx = rows.findIndex((r) => String(r.biz_id) === req.shotBizId)
  if (idx < 0) return { updated: true }

  let j = idx
  if (req.targetShotBizId) {
    j = rows.findIndex((r) => String(r.biz_id) === req.targetShotBizId)
  } else if (req.direction) {
    j = req.direction === 'up' ? idx - 1 : idx + 1
  }
  if (j < 0 || j >= rows.length || j === idx) return { updated: true }

  const ordered = rows.slice()
  const [moved] = ordered.splice(idx, 1)
  ordered.splice(j, 0, moved)
  // 用同一组镜号重新分配：镜号集合不变，分集内唯一约束不会破
  const numbers = rows.map((r) => Number(r.shot_number)).sort((a, b) => a - b)

  withTransaction(db, { actor: 'user', note: '调整镜头顺序' }, (tx) => {
    ordered.forEach((r, i) => {
      db.prepare(`UPDATE doc_shot SET shot_number = ?, updated_at = ? WHERE biz_id = ?`)
        .run(-(i + 1), now(), String(r.biz_id))
    })
    ordered.forEach((r, i) => {
      db.prepare(`UPDATE doc_shot SET shot_number = ?, updated_at = ? WHERE biz_id = ?`)
        .run(numbers[i], now(), String(r.biz_id))
    })
    tx.record({
      op: 'workbench-reorder-shot',
      entity: 'doc_shot',
      before: rows.map((r) => `${r.biz_id}:${r.shot_number}`),
      after: ordered.map((r, i) => `${r.biz_id}:${numbers[i]}`),
      note: '镜头排序（只改结构顺序）',
    })
  })
  return { updated: true }
}

export function moveShot(
  db: DatabaseSync,
  req: { shotBizId: string; sceneOccurrenceBizId: string },
): { updated: true } {
  const shot = getShot(db, req.shotBizId)
  const target = getScene(db, req.sceneOccurrenceBizId)
  const targetEpisode = String(target.episode_biz_id)
  const nextNumber = maxNumber(db, 'doc_shot', 'shot_number', 'WHERE episode_biz_id = ?', [targetEpisode]) + 1

  withTransaction(db, { actor: 'user', note: '移动镜头到其他场次' }, (tx) => {
    db.prepare(
      `UPDATE doc_shot SET episode_biz_id = ?, scene_occurrence_biz_id = ?,
              shot_number = ?, updated_at = ? WHERE biz_id = ?`,
    ).run(targetEpisode, String(target.biz_id), nextNumber, now(), String(shot.biz_id))
    const after = db.prepare(`SELECT * FROM doc_shot WHERE biz_id = ?`).get(String(shot.biz_id))
    writeVersion(db, {
      category: 'shot',
      objectBizId: String(shot.biz_id),
      source: 'edit',
      summary: '移动到其他场次',
      snapshot: after,
    })
    tx.record({
      op: 'workbench-move-shot',
      entity: 'doc_shot',
      before: {
        episode_biz_id: String(shot.episode_biz_id),
        scene_occurrence_biz_id: shot.scene_occurrence_biz_id,
        shot_number: Number(shot.shot_number),
      },
      after: {
        episode_biz_id: targetEpisode,
        scene_occurrence_biz_id: String(target.biz_id),
        shot_number: nextNumber,
      },
      note: '移动只改结构关系与排序，不改镜头内容',
    })
  })
  return { updated: true }
}

export function moveScene(
  db: DatabaseSync,
  req: { sceneOccurrenceBizId: string; episodeBizId: string },
): { updated: true } {
  const scene = getScene(db, req.sceneOccurrenceBizId)
  const target = getEpisode(db, req.episodeBizId)
  const sourceEpisode = String(scene.episode_biz_id)
  const targetEpisode = String(target.biz_id)
  if (sourceEpisode === targetEpisode) return { updated: true }

  const nextSceneNumber = maxNumber(
    db, 'doc_scene_occurrence', 'scene_number',
    'WHERE episode_biz_id = ?', [targetEpisode],
  ) + 1
  const shots = db
    .prepare(`SELECT biz_id FROM doc_shot WHERE scene_occurrence_biz_id = ? AND deleted_at IS NULL ORDER BY shot_number`)
    .all(String(scene.biz_id)) as { biz_id: string }[]
  let nextShotNumber = maxNumber(db, 'doc_shot', 'shot_number', 'WHERE episode_biz_id = ?', [targetEpisode]) + 1

  withTransaction(db, { actor: 'user', note: '移动场次到其他分集' }, (tx) => {
    db.prepare(`UPDATE doc_scene_occurrence SET episode_biz_id = ?, scene_number = ?, updated_at = ? WHERE biz_id = ?`)
      .run(targetEpisode, nextSceneNumber, now(), String(scene.biz_id))
    for (const s of shots) {
      db.prepare(`UPDATE doc_shot SET episode_biz_id = ?, shot_number = ?, updated_at = ? WHERE biz_id = ?`)
        .run(targetEpisode, nextShotNumber++, now(), String(s.biz_id))
    }
    tx.record({
      op: 'workbench-move-scene',
      entity: 'doc_scene_occurrence',
      before: { episode_biz_id: sourceEpisode, scene_number: scene.scene_number ?? null },
      after: { episode_biz_id: targetEpisode, scene_number: nextSceneNumber, shots: shots.length },
      note: '移动场次（镜头内容不变，镜号在目标分集内重新分配）',
    })
  })
  return { updated: true }
}

// ------------------------------------------------------------
// 复制
// ------------------------------------------------------------

export function copyShot(
  db: DatabaseSync,
  req: { shotBizId: string },
): { shotBizId: string; shotNumber: number } {
  const src = getShot(db, req.shotBizId) as unknown as ShotContentRow
  const episodeBizId = String(src.episode_biz_id)
  const sceneId = src.scene_occurrence_biz_id ? String(src.scene_occurrence_biz_id) : ''
  if (!sceneId) {
    throw new WorkbenchError('noScene', mainI18n.t('mainWorkbenchCore.structure.shotNoScene'))
  }
  const shotNumber = maxNumber(db, 'doc_shot', 'shot_number', 'WHERE episode_biz_id = ?', [episodeBizId]) + 1
  const meta = metaOf('shot')!
  const bizId = allocateId(db, meta, { episodeBizId }).bizId
  const t = now()

  withTransaction(db, { actor: 'user', note: '复制镜头' }, (tx) => {
    db.prepare(
      `INSERT INTO doc_shot(
         biz_id, episode_biz_id, scene_occurrence_biz_id, scene_biz_id, shot_number,
         shot_description, shot_size, camera_angle, camera_movement, character_action,
         dialogue, narration, sound_note, duration, voice_cfg_json,
         source_script_reference, notes, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      bizId,
      episodeBizId,
      sceneId,
      src.scene_biz_id ?? null,
      shotNumber,
      src.shot_description ?? null,
      src.shot_size ?? null,
      src.camera_angle ?? null,
      src.camera_movement ?? null,
      src.character_action ?? null,
      src.dialogue ?? null,
      src.narration ?? null,
      src.sound_note ?? null,
      src.duration ?? null,
      src.voice_cfg_json ?? null,
      src.source_script_reference ?? null,
      src.notes ?? null,
      t,
      t,
    )
    registerId(db, meta, bizId, `镜头 ${shotNumber}（复制）`)

    // 只复制引用关系；不复制图片版本 / 采用状态 / 生成任务
    const rels = db
      .prepare(
        `SELECT relation_kind, target_biz_id, relation_type, description
         FROM doc_relationship
         WHERE source_biz_id = ? AND relation_kind IN ('shot_character','shot_prop')
           AND deleted_at IS NULL`,
      )
      .all(String(src.biz_id)) as {
      relation_kind: string
      target_biz_id: string
      relation_type: string | null
      description: string | null
    }[]
    const relMeta = metaOf('relationship')!
    for (const r of rels) {
      const relId = allocateId(db, relMeta).bizId
      db.prepare(
        `INSERT INTO doc_relationship(
           biz_id, relation_kind, source_biz_id, target_biz_id, relation_type, description, created_at)
         VALUES(?,?,?,?,?,?,?)`,
      ).run(
        relId,
        r.relation_kind,
        bizId,
        String(r.target_biz_id),
        r.relation_type ?? null,
        r.description ?? null,
        t,
      )
    }
    writeVersion(db, {
      category: 'shot',
      objectBizId: bizId,
      source: 'create',
      summary: `复制自 ${String(src.biz_id)}（不含任务 / 采用状态）`,
      snapshot: db.prepare(`SELECT * FROM doc_shot WHERE biz_id = ?`).get(bizId),
    })
    tx.record({
      op: 'workbench-copy-shot',
      entity: 'doc_shot',
      after: { biz_id: bizId, copied_from: String(src.biz_id), shot_number: shotNumber, refs: rels.length },
      note: '复制镜头：复制文字与引用，不复制任务与采用状态',
    })
  })
  return { shotBizId: bizId, shotNumber }
}

// ------------------------------------------------------------
// 删除前置检查 / 删除（逻辑）
// ------------------------------------------------------------

function mediaCounts(db: DatabaseSync, shotIds: string[]): { imageCount: number; videoCount: number } {
  if (shotIds.length === 0) return { imageCount: 0, videoCount: 0 }
  const rows = db
    .prepare(
      `SELECT v.media_kind, COUNT(*) AS n
       FROM doc_media_version v
       JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
       WHERE v.asset_type = 'shot'
         AND v.asset_biz_id IN (${shotIds.map(() => '?').join(',')})
         AND v.deleted_at IS NULL AND f.lifecycle = 'active'
       GROUP BY v.media_kind`,
    )
    .all(...shotIds) as { media_kind: string; n: number }[]
  let imageCount = 0
  let videoCount = 0
  for (const r of rows) {
    if (r.media_kind === 'video') videoCount += Number(r.n)
    else imageCount += Number(r.n)
  }
  return { imageCount, videoCount }
}

export function deleteInfo(
  db: DatabaseSync,
  req: { kind: 'shot' | 'scene' | 'episode'; bizId: string },
): WorkbenchDeleteInfo {
  if (req.kind === 'shot') {
    const shot = getShot(db, req.bizId)
    const episode = getEpisode(db, String(shot.episode_biz_id))
    const media = mediaCounts(db, [String(shot.biz_id)])
    const job = db
      .prepare(`SELECT COUNT(*) AS n FROM doc_job WHERE shot_biz_id = ?`)
      .get(String(shot.biz_id)) as { n?: number } | undefined
    return {
      kind: 'shot',
      bizId: String(shot.biz_id),
      label: shotLabel(Number(episode.episode_number), Number(shot.shot_number)),
      sceneCount: 0,
      shotCount: 1,
      imageCount: media.imageCount,
      videoCount: media.videoCount,
      taskCount: Number(job?.n ?? 0),
    }
  }

  if (req.kind === 'scene') {
    const scene = getScene(db, req.bizId)
    const episode = getEpisode(db, String(scene.episode_biz_id))
    const shotIds = (db
      .prepare(`SELECT biz_id FROM doc_shot WHERE scene_occurrence_biz_id = ? AND deleted_at IS NULL`)
      .all(String(scene.biz_id)) as { biz_id: string }[]).map((r) => String(r.biz_id))
    const media = mediaCounts(db, shotIds)
    const job = shotIds.length === 0
      ? { n: 0 }
      : db.prepare(
        `SELECT COUNT(*) AS n FROM doc_job WHERE shot_biz_id IN (${shotIds.map(() => '?').join(',')})`,
      ).get(...shotIds) as { n?: number }
    const sceneName = String(scene.name ?? scene.location_description ?? '').trim()
    const label = `${sceneLabel(scene.scene_number === null ? null : Number(scene.scene_number))} ${sceneName}`.trim()
    return {
      kind: 'scene',
      bizId: String(scene.biz_id),
      label: label || mainI18n.t('mainWorkbenchCore.structure.sceneFallbackLabel', {
        episode: episodeLabel(Number(episode.episode_number)),
      }),
      sceneCount: 1,
      shotCount: shotIds.length,
      imageCount: media.imageCount,
      videoCount: media.videoCount,
      taskCount: Number(job.n ?? 0),
    }
  }

  const episode = getEpisode(db, req.bizId)
  const episodeBizId = String(episode.biz_id)
  const sceneRow = db
    .prepare(`SELECT COUNT(*) AS n FROM doc_scene_occurrence WHERE episode_biz_id = ? AND deleted_at IS NULL`)
    .get(episodeBizId) as { n?: number } | undefined
  const shotIds = (db
    .prepare(`SELECT biz_id FROM doc_shot WHERE episode_biz_id = ? AND deleted_at IS NULL`)
    .all(episodeBizId) as { biz_id: string }[]).map((r) => String(r.biz_id))
  const media = mediaCounts(db, shotIds)
  const job = db
    .prepare(`SELECT COUNT(*) AS n FROM doc_job WHERE episode_biz_id = ?`)
    .get(episodeBizId) as { n?: number } | undefined
  return {
    kind: 'episode',
    bizId: episodeBizId,
    label: `${episodeLabel(Number(episode.episode_number))} ${String(episode.title ?? '')}`.trim(),
    sceneCount: Number(sceneRow?.n ?? 0),
    shotCount: shotIds.length,
    imageCount: media.imageCount,
    videoCount: media.videoCount,
    taskCount: Number(job?.n ?? 0),
  }
}

function softDeleteShot(db: DatabaseSync, shot: Row, txNote: string): void {
  db.prepare(`UPDATE doc_shot SET deleted_at = ?, updated_at = ? WHERE biz_id = ?`)
    .run(now(), now(), String(shot.biz_id))
  const after = db.prepare(`SELECT * FROM doc_shot WHERE biz_id = ?`).get(String(shot.biz_id))
  writeVersion(db, {
    category: 'shot',
    objectBizId: String(shot.biz_id),
    source: 'edit',
    summary: txNote,
    snapshot: after,
  })
  retireId(db, metaOf('shot')!, String(shot.biz_id))
}

export function deleteShot(db: DatabaseSync, req: { shotBizId: string }): WorkbenchDeleteInfo {
  const info = deleteInfo(db, { kind: 'shot', bizId: req.shotBizId })
  const shot = getShot(db, req.shotBizId)
  withTransaction(db, { actor: 'user', note: '删除镜头（逻辑删除）' }, (tx) => {
    softDeleteShot(db, shot, '删除镜头（逻辑删除；历史任务与文件保留）')
    tx.record({
      op: 'workbench-delete-shot',
      entity: 'doc_shot',
      before: {
        biz_id: String(shot.biz_id),
        shot_number: Number(shot.shot_number),
        episode_biz_id: String(shot.episode_biz_id),
      },
      after: { deleted_at: now() },
      note: '逻辑删除；不删历史任务与已生成文件',
    })
  })
  return info
}

export function deleteScene(
  db: DatabaseSync,
  req: { sceneOccurrenceBizId: string },
): WorkbenchDeleteInfo {
  const info = deleteInfo(db, { kind: 'scene', bizId: req.sceneOccurrenceBizId })
  const scene = getScene(db, req.sceneOccurrenceBizId)
  const shots = db
    .prepare(`SELECT * FROM doc_shot WHERE scene_occurrence_biz_id = ? AND deleted_at IS NULL`)
    .all(String(scene.biz_id)) as Row[]
  withTransaction(db, { actor: 'user', note: '删除场次（逻辑删除）' }, (tx) => {
    for (const shot of shots) softDeleteShot(db, shot, '随场次删除（逻辑删除）')
    db.prepare(`UPDATE doc_scene_occurrence SET deleted_at = ?, updated_at = ? WHERE biz_id = ?`)
      .run(now(), now(), String(scene.biz_id))
    retireId(db, metaOf('scene_occurrence')!, String(scene.biz_id))
    tx.record({
      op: 'workbench-delete-scene',
      entity: 'doc_scene_occurrence',
      before: { biz_id: String(scene.biz_id), shots: shots.length },
      after: { deleted_at: now() },
      note: '逻辑删除场次；镜头随场次逻辑删除，历史任务与文件保留',
    })
  })
  return info
}

export function deleteEpisode(
  db: DatabaseSync,
  req: { episodeBizId: string },
): WorkbenchDeleteInfo {
  const info = deleteInfo(db, { kind: 'episode', bizId: req.episodeBizId })
  const episode = getEpisode(db, req.episodeBizId)
  const episodeBizId = String(episode.biz_id)
  const scenes = db
    .prepare(`SELECT * FROM doc_scene_occurrence WHERE episode_biz_id = ? AND deleted_at IS NULL`)
    .all(episodeBizId) as Row[]
  const shots = db
    .prepare(`SELECT * FROM doc_shot WHERE episode_biz_id = ? AND deleted_at IS NULL`)
    .all(episodeBizId) as Row[]
  withTransaction(db, { actor: 'user', note: '删除分集（逻辑删除）' }, (tx) => {
    for (const shot of shots) softDeleteShot(db, shot, '随分集删除（逻辑删除）')
    for (const scene of scenes) {
      db.prepare(`UPDATE doc_scene_occurrence SET deleted_at = ?, updated_at = ? WHERE biz_id = ?`)
        .run(now(), now(), String(scene.biz_id))
      retireId(db, metaOf('scene_occurrence')!, String(scene.biz_id))
    }
    db.prepare(`UPDATE doc_episode SET deleted_at = ?, updated_at = ? WHERE biz_id = ?`)
      .run(now(), now(), episodeBizId)
    retireId(db, metaOf('episode')!, episodeBizId)
    tx.record({
      op: 'workbench-delete-episode',
      entity: 'doc_episode',
      before: {
        biz_id: episodeBizId,
        scenes: scenes.length,
        shots: shots.length,
      },
      after: { deleted_at: now() },
      note: '逻辑删除分集；场次与镜头一起逻辑删除，历史任务与文件保留',
    })
  })
  return info
}

// 供导入 / 测试复用：某分集里现有镜号（只读）
export function aliveShotNumbers(db: DatabaseSync, episodeBizId: string): Set<number> {
  const rows = db
    .prepare(`SELECT shot_number FROM doc_shot WHERE episode_biz_id = ? AND deleted_at IS NULL`)
    .all(episodeBizId) as { shot_number: number }[]
  return new Set(rows.map((r) => Number(r.shot_number)))
}

// 供导入：新建镜头时避免与已用 ID 冲突
export function nextShotNumber(db: DatabaseSync, episodeBizId: string): number {
  return maxNumber(db, 'doc_shot', 'shot_number', 'WHERE episode_biz_id = ?', [episodeBizId]) + 1
}

// 供导入 / 结构创建：分集里已有 biz_id 集合（含逻辑删除，避免号复用）
export function usedEpisodeBizIds(db: DatabaseSync): Set<string> {
  return usedIds(db, metaOf('episode')!)
}
