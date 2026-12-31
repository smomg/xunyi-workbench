/**
 * 媒体文件身份解析（E-30 / 架构守则 4）—— **身份是 sha256，rel_path 只是别名**。
 *
 * 解析优先级（固定）：
 *   ① `biz_id`        —— 调用方已经知道文件身份时，只按 ID 找；找不到就返回 null，
 *                        绝不悄悄改用路径（否则会掩盖数据损坏）；
 *   ② `sha256`        —— 同内容不同路径 / 文件名改过也能找到同一条文件行；
 *   ③ `rel_path`      —— **仅过渡期兼容**：老结果行还没回填 `media_file_biz_id`、
 *                        或导入首次登记时确实没有 ID 可查。命中时写 WARN 日志。
 *
 * 路径回退的安全条件：若调用方同时给了期望 sha256，路径命中的行必须哈希一致；
 * 同路径不同内容（或同路径被换文件）一律拒绝并记 WARN —— 路径不是身份。
 *
 * 另外提供 `relPathTaken()`：它只回答"这个别名是否已被别的文件占用"，
 * 用于写入前保证 `doc_media_file.rel_path` 唯一，**不是**用来认文件。
 */

import type { DatabaseSync } from 'node:sqlite'
import { logWarn } from '../settings/log.ts'

export interface MediaFileIdentity {
  bizId: string
  relPath: string
  sha256: string
  mime: string
  size: number
  lifecycle: string
}

export type MediaFileResolveVia = 'biz_id' | 'sha256' | 'rel_path'

export interface MediaFileLookup {
  bizId?: string | null
  sha256?: string | null
  relPath?: string | null
  /** 显式禁止路径回退（例如"这次必须按身份认文件"的写路径） */
  allowRelPathFallback?: boolean
}

export interface ResolvedMediaFile {
  file: MediaFileIdentity
  via: MediaFileResolveVia
}

interface RawMediaFile {
  biz_id?: string
  rel_path?: string
  sha256?: string
  mime?: string
  size?: number
  lifecycle?: string
}

const SELECT = `SELECT biz_id, rel_path, sha256, mime, size, lifecycle FROM doc_media_file`

function trim(v: unknown): string {
  return String(v ?? '').trim()
}

function rowOf(raw: RawMediaFile | undefined): MediaFileIdentity | null {
  if (!raw?.biz_id) return null
  return {
    bizId: String(raw.biz_id),
    relPath: String(raw.rel_path ?? ''),
    sha256: String(raw.sha256 ?? ''),
    mime: String(raw.mime ?? ''),
    size: Number(raw.size ?? 0),
    lifecycle: String(raw.lifecycle ?? 'active'),
  }
}

/** 只按身份（biz_id / sha256）查，不做任何路径回退。 */
export function findMediaFileByBizId(db: DatabaseSync, bizId: string): MediaFileIdentity | null {
  const id = trim(bizId)
  if (!id) return null
  return rowOf(db.prepare(`${SELECT} WHERE biz_id = ?`).get(id) as RawMediaFile | undefined)
}

/** 按内容哈希查（同内容多行时取最早登记的一行；迁移 48 起 sha256 全库唯一）。 */
export function findMediaFileBySha256(db: DatabaseSync, sha256: string): MediaFileIdentity | null {
  const sha = trim(sha256)
  if (!sha) return null
  return rowOf(
    db
      .prepare(`${SELECT} WHERE sha256 = ? AND lifecycle <> 'deleted' ORDER BY id LIMIT 1`)
      .get(sha) as RawMediaFile | undefined,
  )
}

/** 别名唯一性（不是身份）：该 rel_path 是否已被另一个文件占用。 */
export function relPathTaken(
  db: DatabaseSync,
  relPath: string,
  exceptBizId?: string | null,
): boolean {
  const rel = trim(relPath)
  if (!rel) return false
  const except = trim(exceptBizId)
  const row = (except
    ? db.prepare(`${SELECT} WHERE rel_path = ? AND biz_id <> ? LIMIT 1`).get(rel, except)
    : db.prepare(`${SELECT} WHERE rel_path = ? LIMIT 1`).get(rel)) as RawMediaFile | undefined
  return Boolean(row?.biz_id)
}

function logFallback(message: string): void {
  // 日志写不进也不能影响业务（logWarn 自己会吞异常）
  logWarn('media-identity', message)
}

/**
 * 解析一条媒体文件：先 ID，再 sha256，最后（**仅过渡期**）按路径回退并记 WARN。
 * 返回 `via` 让调用方/测试能看出这次是不是走了路径。
 */
export function resolveMediaFile(
  db: DatabaseSync,
  lookup: MediaFileLookup,
): ResolvedMediaFile | null {
  const bizId = trim(lookup.bizId)
  if (bizId) {
    // 调用方给了身份就只认身份：找不到 = null，不拿路径掩盖
    const file = findMediaFileByBizId(db, bizId)
    return file ? { file, via: 'biz_id' } : null
  }

  const sha256 = trim(lookup.sha256)
  if (sha256) {
    const file = findMediaFileBySha256(db, sha256)
    if (file) return { file, via: 'sha256' }
  }

  const relPath = trim(lookup.relPath)
  if (!relPath || lookup.allowRelPathFallback === false) return null

  const raw = db.prepare(`${SELECT} WHERE rel_path = ?`).get(relPath) as RawMediaFile | undefined
  const file = rowOf(raw)
  if (!file) return null

  // 同路径不同内容：调用方期望的哈希与登记行不一致 → 拒绝
  if (sha256 && file.sha256 !== sha256) {
    logFallback(
      `拒绝按路径回退：${relPath} 登记的 sha256 与期望不一致（路径不是身份）`,
    )
    return null
  }

  logFallback(
    `按路径回退识别文件：${relPath}（缺少 biz_id/sha256；仅过渡期兼容，新代码应使用文件身份）`,
  )
  return { file, via: 'rel_path' }
}
