/**
 * 角色音色参考 —— 功能设计 6.5 / 9.7。
 *
 * 边界（硬约束）：
 *   · 音频不是独立环节：这里**不做**音频生成 / 剪辑 / 同步编辑；
 *   · 音色只是**可选参考输入**：一个角色最多一条，记录指向 `doc_media_file`；
 *   · 只有模型能力 `acceptsVoiceReference = true` 时才允许传给模型
 *     （由 `workbench/video-gen.ts` 在任务快照里决定，这里只负责读）。
 *
 * 音频复制到 `media/audio/<filename>`（不移动原文件），替换时旧文件保留。
 */

import type { DatabaseSync } from 'node:sqlite'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, extname } from 'node:path'
import type {
  ShotVoiceOverride,
  ShotVoiceResolved,
  VoiceProfile,
  VoiceReferenceDetail,
  VoiceReferenceFile,
} from '@shared/ipc-contract'
import { abs } from './layout.ts'
import { sha256Buffer } from './hash.ts'
import { withTransaction } from '../db/change-log.ts'
import { allocateReadableId } from '../domain/readable-id.ts'
import { relPathTaken } from '../domain/media-file-identity.ts'
import mainI18n from '../i18n.ts'

export class VoiceReferenceError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'VoiceReferenceError'
    this.code = code
  }
}

const VOICE_DIR = 'media/audio'

/** 功能设计 6.5：只收 .wav / .mp3 / .m4a */
const AUDIO_MIME: Record<string, string> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
}

/** `media/audio/<filename>`；同名已存在时 `<stem>_2<ext>` 往后挪，绝不覆盖旧文件 */
function freeRelPath(db: DatabaseSync, root: string, fileName: string): string {
  const base = basename(fileName)
  const ext = extname(base)
  const stem = base.slice(0, base.length - ext.length)
  let relPath = `${VOICE_DIR}/${base}`
  let n = 2
  while (relPathTaken(db, relPath) || existsSync(abs(root, relPath))) {
    relPath = `${VOICE_DIR}/${stem}_${n}${ext}`
    n += 1
  }
  return relPath
}

function assertCharacter(db: DatabaseSync, characterBizId: string): void {
  const row = db
    .prepare(`SELECT biz_id FROM doc_character WHERE biz_id = ? AND deleted_at IS NULL`)
    .get(characterBizId) as { biz_id?: string } | undefined
  if (!row) {
    throw new VoiceReferenceError(
      'characterNotFound',
      mainI18n.t('mainProjectMedia.voice.characterNotFound', { id: characterBizId }),
    )
  }
}

interface VoiceFileRow {
  file_biz_id: string
  rel_path: string
  file_name: string
  mime: string
  size: number
  sha256: string
  duration_sec: number | null
}

/** 读一个角色的音色参考文件行（没有为 null）；`getVoiceReference` 与 `getVoiceProfile` 共用 */
function readVoiceFileRow(db: DatabaseSync, characterBizId: string): VoiceFileRow | null {
  const row = db
    .prepare(
      `SELECT f.biz_id AS file_biz_id, f.rel_path, f.file_name, f.mime, f.size, f.sha256, f.duration_sec
       FROM doc_voice_reference r
       JOIN doc_media_file f ON f.biz_id = r.media_file_biz_id
       WHERE r.character_biz_id = ?`,
    )
    .get(characterBizId) as VoiceFileRow | undefined
  return row ?? null
}

function referenceFileOf(row: VoiceFileRow): VoiceReferenceFile {
  return {
    bizId: String(row.file_biz_id),
    relPath: String(row.rel_path),
    fileName: String(row.file_name),
    mime: String(row.mime),
    size: Number(row.size),
    sha256: String(row.sha256),
  }
}

/** 读一个角色的音色参考；没有返回 null（界面显示「未设置」） */
export function getVoiceReference(
  db: DatabaseSync,
  characterBizId: string,
): VoiceReferenceDetail | null {
  const row = readVoiceFileRow(db, characterBizId)
  if (!row) return null
  return {
    file: referenceFileOf(row),
    originalName: String(row.file_name),
    // 6.5 未规定时长探测方式；读不到就 null，不伪造
    duration: row.duration_sec === null || row.duration_sec === undefined
      ? null
      : Number(row.duration_sec),
  }
}

// ------------------------------------------------------------
// 角色音色设定（默认值）+ 单镜覆盖（硬约束 3 / E-06）
// ------------------------------------------------------------

interface CharacterRow {
  biz_id: string
  name: string
  voice_profile_json: string | null
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    /* 坏 JSON 当没有设定；不伪造 */
  }
  return null
}

function readCharacterRow(db: DatabaseSync, characterBizId: string): CharacterRow | null {
  return (db
    .prepare(
      `SELECT biz_id, name, voice_profile_json
       FROM doc_character WHERE biz_id = ? AND deleted_at IS NULL`,
    )
    .get(characterBizId) as CharacterRow | undefined) ?? null
}

/** 角色音色**描述**（doc_character.voice_profile_json）的解析结果 */
function parseVoiceProfileJson(raw: string | null | undefined): {
  description: string | null
  source: 'split' | 'manual' | null
  updatedAt: number | null
} | null {
  const obj = parseJsonObject(raw)
  if (!obj) return null
  const description = typeof obj.description === 'string' && obj.description.trim()
    ? obj.description.trim()
    : null
  if (!description) return null
  const source = obj.source === 'split' ? 'split' : 'manual'
  const updatedAt = typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
    ? Number(obj.updatedAt)
    : null
  return { description, source, updatedAt }
}

/**
 * 读角色音色设定（描述 + 可选参考样本）。
 *
 * 都没有时返回 null —— 界面显示「未设置」，**不编造默认音色**。
 */
export function getVoiceProfile(db: DatabaseSync, characterBizId: string): VoiceProfile | null {
  const row = readCharacterRow(db, characterBizId)
  if (!row) {
    throw new VoiceReferenceError(
      'characterNotFound',
      mainI18n.t('mainProjectMedia.voice.characterNotFound', { id: characterBizId }),
    )
  }
  const profile = parseVoiceProfileJson(row.voice_profile_json)
  const fileRow = readVoiceFileRow(db, characterBizId)
  if (!profile && !fileRow) return null
  return {
    characterBizId: String(row.biz_id),
    characterName: String(row.name ?? row.biz_id),
    description: profile?.description ?? null,
    source: profile?.source ?? null,
    reference: fileRow ? referenceFileOf(fileRow) : null,
    updatedAt: profile?.updatedAt ?? null,
  }
}

/**
 * 设置 / 修改角色音色**描述**（默认值来源）。
 *
 * - 传 null / 空串 = 清掉描述（参考样本不动）；
 * - 参考样本仍由 `importVoiceReference` 管，这里不碰 `doc_voice_reference`；
 * - 写操作走事务 + change_log（架构守则 3）。
 */
export function setVoiceProfile(
  db: DatabaseSync,
  input: { characterBizId: string; description: string | null; source?: 'split' | 'manual' },
): VoiceProfile | null {
  const characterBizId = String(input.characterBizId ?? '').trim()
  const row = readCharacterRow(db, characterBizId)
  if (!row) {
    throw new VoiceReferenceError(
      'characterNotFound',
      mainI18n.t('mainProjectMedia.voice.characterNotFound', { id: characterBizId }),
    )
  }
  const description = String(input.description ?? '').trim()
  const before = row.voice_profile_json
  const next = description
    ? JSON.stringify({
      description,
      source: input.source === 'split' ? 'split' : 'manual',
      updatedAt: Date.now(),
    })
    : null
  if ((before ?? null) === next) return getVoiceProfile(db, characterBizId)
  withTransaction(db, {
    actor: 'user',
    note: mainI18n.t('mainProjectMedia.voice.profileSetNote'),
  }, (tx) => {
    db.prepare(`UPDATE doc_character SET voice_profile_json = ?, updated_at = ? WHERE biz_id = ?`)
      .run(next, Date.now(), characterBizId)
    tx.record({
      op: 'voice-profile-set',
      entity: 'doc_character',
      before: { biz_id: characterBizId, voice_profile_json: before ?? null },
      after: { biz_id: characterBizId, voice_profile_json: next },
      note: description
        ? mainI18n.t('mainProjectMedia.voice.profileSetRecordNote')
        : mainI18n.t('mainProjectMedia.voice.profileClearRecordNote'),
    })
  })
  return getVoiceProfile(db, characterBizId)
}

/** 镜头的关联角色（按 doc_character.id 升序，即镜头关联顺序） */
function shotCharacters(db: DatabaseSync, shotBizId: string): { bizId: string; name: string }[] {
  return (db
    .prepare(
      `SELECT c.biz_id, c.name
       FROM doc_relationship r
       JOIN doc_character c ON c.biz_id = r.target_biz_id
       WHERE r.relation_kind = 'shot_character' AND r.source_biz_id = ?
         AND r.deleted_at IS NULL AND c.deleted_at IS NULL
       ORDER BY c.id`,
    )
    .all(shotBizId) as { biz_id?: string; name?: string }[]
  ).map((r) => ({ bizId: String(r.biz_id), name: String(r.name ?? r.biz_id) }))
}

/** 读单镜覆盖（doc_shot.voice_cfg_json）；没有为 null */
export function readShotVoiceOverride(db: DatabaseSync, shotBizId: string): ShotVoiceOverride | null {
  const row = db
    .prepare(`SELECT voice_cfg_json FROM doc_shot WHERE biz_id = ? AND deleted_at IS NULL`)
    .get(shotBizId) as { voice_cfg_json?: string | null } | undefined
  if (!row?.voice_cfg_json) return null
  const obj = parseJsonObject(String(row.voice_cfg_json))
  if (!obj) return null
  const description = typeof obj.description === 'string' && obj.description.trim()
    ? obj.description.trim()
    : null
  const characterBizId = typeof obj.characterBizId === 'string' && obj.characterBizId.trim()
    ? obj.characterBizId.trim()
    : null
  if (!description && !characterBizId) return null
  return { description, characterBizId }
}

/**
 * 校验并序列化单镜覆盖（写库前调用；不自己开事务）。
 *
 * 指定的角色必须真的关联在这一镜上 —— 否则明确报错，不悄悄忽略。
 * 全部为空 -> null（= 这一镜用角色默认）。
 */
export function serializeShotVoiceOverride(
  db: DatabaseSync,
  shotBizId: string,
  override: ShotVoiceOverride | null | undefined,
): string | null {
  if (!override) return null
  const description = String(override.description ?? '').trim() || null
  const characterBizId = String(override.characterBizId ?? '').trim() || null
  if (!description && !characterBizId) return null
  if (characterBizId) {
    const refs = shotCharacters(db, shotBizId)
    if (!refs.some((r) => r.bizId === characterBizId)) {
      throw new VoiceReferenceError(
        'voiceCharacterNotInShot',
        mainI18n.t('mainProjectMedia.voice.overrideCharacterNotInShot', { id: characterBizId }),
      )
    }
  }
  return JSON.stringify({ description, characterBizId, updatedAt: Date.now() })
}

/**
 * 解析一个镜头的最终音色：单镜覆盖优先，否则取角色默认。
 *
 * 解析顺序（都不命中 -> source='missing'，由界面 / 任务快照明确记录）：
 *   ① 单镜覆盖的 description；
 *   ② 覆盖指定角色的描述，或按关联顺序第一个有设定（描述 / 样本）的角色；
 *   ③ 都没有 -> missing。
 */
export function resolveShotVoice(db: DatabaseSync, shotBizId: string): ShotVoiceResolved {
  const exists = db
    .prepare(`SELECT 1 AS hit FROM doc_shot WHERE biz_id = ? AND deleted_at IS NULL`)
    .get(shotBizId) as { hit?: number } | undefined
  if (exists?.hit !== 1) {
    throw new VoiceReferenceError(
      'shotNotFound',
      mainI18n.t('mainProjectMedia.voice.shotNotFound', { id: shotBizId }),
    )
  }
  const override = readShotVoiceOverride(db, shotBizId)
  const refs = shotCharacters(db, shotBizId)

  // 选「音色角色」：覆盖指定的优先，否则按关联顺序找第一个有设定（描述 / 样本）的
  let target: { bizId: string; name: string } | null = null
  if (override?.characterBizId) {
    target = refs.find((r) => r.bizId === override.characterBizId) ?? null
    if (!target) {
      // 覆盖指定的角色后来被解除了引用：不猜别的角色，按未设置处理
      return {
        source: override.description ? 'shot' : 'missing',
        characterBizId: override.characterBizId,
        characterName: null,
        description: override.description,
        reference: null,
        overridden: Boolean(override.description),
        override,
      }
    }
  } else {
    for (const ref of refs) {
      const profile = getVoiceProfile(db, ref.bizId)
      if (profile) {
        target = ref
        break
      }
    }
  }

  const profile = target ? getVoiceProfile(db, target.bizId) : null
  const defaultDescription = profile?.description ?? null
  const description = override?.description ?? defaultDescription
  const reference = profile?.reference ?? null
  const source: ShotVoiceResolved['source'] = override?.description
    ? 'shot'
    : defaultDescription || reference
      ? 'character'
      : 'missing'
  return {
    source,
    characterBizId: target?.bizId ?? override?.characterBizId ?? null,
    characterName: target?.name ?? null,
    description,
    reference,
    overridden: Boolean(override?.description),
    override,
  }
}

/**
 * 导入 / 替换一个角色的音色参考。
 * `file` 是 Main 进程选好的绝对路径（Renderer 不碰 fs）；测试可直接传路径。
 * 非 .wav / .mp3 / .m4a 一律拒绝。
 */
export function importVoiceReference(
  db: DatabaseSync,
  root: string,
  input: { characterBizId: string; file: string },
): VoiceReferenceDetail {
  const characterBizId = String(input.characterBizId ?? '').trim()
  if (!characterBizId) {
    throw new VoiceReferenceError(
      'badCharacter',
      mainI18n.t('mainProjectMedia.voice.characterIdRequired'),
    )
  }
  assertCharacter(db, characterBizId)

  const src = String(input.file ?? '').trim()
  if (!src) {
    throw new VoiceReferenceError('noFile', mainI18n.t('mainProjectMedia.voice.noFile'))
  }
  const name = basename(src)
  const ext = extname(src).toLowerCase()
  const mime = AUDIO_MIME[ext]
  if (!mime) {
    throw new VoiceReferenceError(
      'unsupportedAudio',
      mainI18n.t('mainProjectMedia.voice.unsupportedAudio', {
        ext: ext || mainI18n.t('mainProjectMedia.common.noExtensionPlain'),
      }),
    )
  }
  if (!existsSync(src)) {
    throw new VoiceReferenceError(
      'missingFile',
      mainI18n.t('mainProjectMedia.voice.missingFile', { file: name }),
    )
  }
  const st = statSync(src)
  if (!st.isFile()) {
    throw new VoiceReferenceError(
      'notFile',
      mainI18n.t('mainProjectMedia.voice.notFile', { file: name }),
    )
  }
  if (st.size <= 0) {
    throw new VoiceReferenceError(
      'emptyFile',
      mainI18n.t('mainProjectMedia.voice.emptyFile', { file: name }),
    )
  }

  let buf: Buffer
  try {
    buf = readFileSync(src)
  } catch (e) {
    throw new VoiceReferenceError(
      'unreadable',
      mainI18n.t('mainProjectMedia.voice.readFailed', { error: (e as Error).message }),
    )
  }
  const sha256 = sha256Buffer(buf)

  const existing = db
    .prepare(
      `SELECT biz_id, media_file_biz_id FROM doc_voice_reference WHERE character_biz_id = ?`,
    )
    .get(characterBizId) as { biz_id?: string | null; media_file_biz_id?: string } | undefined

  const now = Date.now()

  // 身份 = sha256（迁移 48 起全库唯一）：同内容已登记就复用文件行，不复制第二份
  const existingFile = db
    .prepare(
      `SELECT biz_id, rel_path FROM doc_media_file
        WHERE sha256 = ? AND lifecycle <> 'deleted'
        ORDER BY id LIMIT 1`,
    )
    .get(sha256) as { biz_id?: string; rel_path?: string } | undefined

  let relPath = ''
  let destAbs = ''
  let fileBizId = ''
  let copyFromSrc = false
  if (existingFile?.biz_id) {
    fileBizId = String(existingFile.biz_id)
    relPath = String(existingFile.rel_path ?? '')
  } else {
    relPath = freeRelPath(db, root, name)
    destAbs = abs(root, relPath)
    mkdirSync(abs(root, VOICE_DIR), { recursive: true })
    fileBizId = allocateReadableId(db, 'AUD')
    copyFromSrc = true
  }
  const refBizId = existing?.biz_id && String(existing.biz_id).trim()
    ? String(existing.biz_id)
    : allocateReadableId(db, 'VR')

  try {
    if (copyFromSrc) copyFileSync(src, destAbs)
    withTransaction(db, {
      actor: 'user',
      note: mainI18n.t('mainProjectMedia.voice.setNote'),
    }, (tx) => {
      if (copyFromSrc) {
        db.prepare(
          `INSERT INTO doc_media_file(
             biz_id, rel_path, file_name, mime, size, sha256, source_type,
             lifecycle, status, created_at
           ) VALUES(?,?,?,?,?,?, 'imported', 'active', 'ok', ?)`,
        ).run(fileBizId, relPath, name, mime, st.size, sha256, now)
      }

      if (existing) {
        db.prepare(
          `UPDATE doc_voice_reference
           SET media_file_biz_id = ?, created_at = ?
           WHERE character_biz_id = ?`,
        ).run(fileBizId, now, characterBizId)
      } else {
        db.prepare(
          `INSERT INTO doc_voice_reference(
             biz_id, character_biz_id, media_file_biz_id, note, created_at
           ) VALUES(?,?,?,NULL,?)`,
        ).run(refBizId, characterBizId, fileBizId, now)
      }

      tx.record({
        op: existing ? 'voice-replace' : 'voice-import',
        entity: 'doc_voice_reference',
        before: existing
          ? { character_biz_id: characterBizId, media_file_biz_id: existing.media_file_biz_id }
          : null,
        after: {
          biz_id: refBizId,
          character_biz_id: characterBizId,
          media_file_biz_id: fileBizId,
          rel_path: relPath,
          sha256,
        },
        note: existing
          ? mainI18n.t('mainProjectMedia.voice.replaceNote', { file: name })
          : mainI18n.t('mainProjectMedia.voice.importNote', { file: name }),
      })
    })
  } catch (e) {
    // 事务回滚了，磁盘副本也清掉（复用已有文件时没有副本，旧记录与旧文件不受影响）
    if (copyFromSrc) {
      try { rmSync(destAbs, { force: true }) } catch { /* 尽力而为 */ }
    }
    throw e
  }

  return getVoiceReference(db, characterBizId) as VoiceReferenceDetail
}

/** 只删记录，不删文件（功能设计 6.1 资产删除规则同样适用：文件保留） */
export function removeVoiceReference(
  db: DatabaseSync,
  characterBizId: string,
): { removed: boolean } {
  const row = db
    .prepare(
      `SELECT biz_id, character_biz_id, media_file_biz_id FROM doc_voice_reference
       WHERE character_biz_id = ?`,
    )
    .get(characterBizId) as
    | { biz_id: string; character_biz_id: string; media_file_biz_id: string }
    | undefined
  if (!row) return { removed: false }

  withTransaction(db, {
    actor: 'user',
    note: mainI18n.t('mainProjectMedia.voice.removeNote'),
  }, (tx) => {
    db.prepare(`DELETE FROM doc_voice_reference WHERE character_biz_id = ?`).run(characterBizId)
    tx.record({
      op: 'voice-remove',
      entity: 'doc_voice_reference',
      before: {
        biz_id: row.biz_id,
        character_biz_id: row.character_biz_id,
        media_file_biz_id: row.media_file_biz_id,
      },
      after: null,
    })
  })
  return { removed: true }
}

/**
 * 镜头角色里第一个有音色参考的（按传入顺序，即镜头关联角色顺序）。
 *
 * 一个镜头可能关联多个角色，而任务快照只放一条 `voiceReference`；
 * 功能设计未规定多角色时选谁 —— 这里取第一个，不做猜测性混合。
 */
export function findVoiceReferenceForCharacters(
  db: DatabaseSync,
  characterBizIds: string[],
): { characterBizId: string; mediaFileBizId: string } | null {
  const ids = characterBizIds.map((s) => String(s ?? '').trim()).filter(Boolean)
  if (ids.length === 0) return null
  const rows = db
    .prepare(
      `SELECT character_biz_id, media_file_biz_id FROM doc_voice_reference
       WHERE character_biz_id IN (${ids.map(() => '?').join(',')})`,
    )
    .all(...ids) as { character_biz_id?: string; media_file_biz_id?: string }[]
  const byCharacter = new Map<string, string>()
  for (const r of rows) {
    byCharacter.set(String(r.character_biz_id ?? ''), String(r.media_file_biz_id ?? ''))
  }
  for (const id of ids) {
    const file = byCharacter.get(id)
    if (file) return { characterBizId: id, mediaFileBizId: file }
  }
  return null
}
