/**
 * 可读 ID 统一发号（E-32）—— `MV_000001` / `JOB_000001` / `RES_000001` / `EXP_000001` …
 *
 * 规则：
 *   ① 唯一实现：所有可读 ID 都从 `allocateReadableId()` 取号，别处不再扫表 MAX+1；
 *   ② 单调、持久：`readable_id.next_val` 落库；删掉最高号也不回退、不复用；
 *   ③ 并发安全：发号是一条 `INSERT … ON CONFLICT DO UPDATE … RETURNING`，
 *      SQLite 在同一连接 / 事务里串行化；调用方照常包在自己的事务里；
 *   ④ 防撞号：如果目标表里已经存在同号（迁移后手工塞入的旧行 / 测试种子），
 *      继续往后取，绝不返回已占用的号。
 *
 * 为什么用独立 `readable_id` 表而不是 `subject_seq`：
 *   `subject_seq` 是"每个主体一条版本序列"（subject_type + subject_id），
 *   可读 ID 的序列键是**前缀**（JOB / MV / IMG …），不绑定主体；
 *   用 subject_seq 得为每个前缀伪造 subject 行，反而混淆两套语义。
 */

import type { DatabaseSync } from 'node:sqlite'

/** 可读 ID 的六位宽度（`JOB_000001`） */
export const READABLE_ID_WIDTH = 6

/**
 * 前缀 → 业务表。发号时顺手查目标表，防止返回已占用的号。
 * 未登记的前缀不查表（仍可发号，供将来扩展）。
 */
const PREFIX_TABLES: Record<string, string> = {
  MV: 'doc_media_version',
  JOB: 'doc_job',
  RES: 'doc_job_result',
  EXP: 'doc_export',
  IMG: 'doc_media_file',
  VID: 'doc_media_file',
  AUD: 'doc_media_file',
  OTH: 'doc_media_file',
  VR: 'doc_voice_reference',
  REF: 'doc_shot_ref',
}

export class ReadableIdError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'ReadableIdError'
    this.code = code
  }
}

export function formatReadableId(prefix: string, n: number, width = READABLE_ID_WIDTH): string {
  const p = String(prefix ?? '').trim().toUpperCase()
  if (!p) throw new ReadableIdError('badPrefix', '可读 ID 前缀不能为空')
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new ReadableIdError('badNumber', `可读 ID 序号必须是正整数：${String(n)}`)
  }
  return `${p}_${String(n).padStart(width, '0')}`
}

/** 只读：下一个会发出的序号（不动序列）。 */
export function peekReadableId(db: DatabaseSync, prefix: string): number {
  const row = db
    .prepare(`SELECT next_val FROM readable_id WHERE prefix = ?`)
    .get(String(prefix ?? '').trim().toUpperCase()) as { next_val?: number } | undefined
  return Number(row?.next_val ?? 1)
}

/** 序号是否已被目标表占用（用于迁移后补塞的旧行 / 测试种子）。 */
function isTaken(db: DatabaseSync, prefix: string, candidate: string): boolean {
  const table = PREFIX_TABLES[prefix]
  if (!table) return false
  const row = db
    .prepare(`SELECT 1 AS hit FROM ${table} WHERE biz_id = ? LIMIT 1`)
    .get(candidate) as { hit?: number } | undefined
  return row?.hit === 1
}

/**
 * 取下一个可读 ID（`<PREFIX>_000001`）。
 *
 * 调用方负责事务边界：和业务 INSERT 放同一事务时，业务回滚也会回滚发号；
 * 已提交的号只增不减。`readable_id` 行首次写入时为 2（本次发出 1）。
 */
export function allocateReadableId(
  db: DatabaseSync,
  prefix: string,
  width = READABLE_ID_WIDTH,
): string {
  const p = String(prefix ?? '').trim().toUpperCase()
  if (!p) throw new ReadableIdError('badPrefix', '可读 ID 前缀不能为空')

  // 最多跳 10000 个已占号；正常路径一次命中。
  for (let guard = 0; guard < 10_000; guard++) {
    const row = db
      .prepare(
        `INSERT INTO readable_id(prefix, next_val) VALUES(?, 2)
         ON CONFLICT(prefix) DO UPDATE SET next_val = next_val + 1
         RETURNING next_val`,
      )
      .get(p) as { next_val?: number } | undefined
    const n = Number(row?.next_val) - 1
    if (!Number.isSafeInteger(n) || n < 1) {
      throw new ReadableIdError('corruptSequence', `可读 ID 序列损坏：${p}.next_val=${String(row?.next_val)}`)
    }
    const candidate = formatReadableId(p, n, width)
    if (!isTaken(db, p, candidate)) return candidate
  }

  throw new ReadableIdError(
    'sequenceExhausted',
    `可读 ID 前缀 ${p} 连续 10000 个号都已被占用，请检查数据（没有更新任何业务行）`,
  )
}
