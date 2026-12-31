/**
 * 主体版本注册表 —— 架构守则 7「新候选类型 = 注册一个 subject」（E-13）。
 *
 * 为什么要有它：版本号是 `subject_seq` 里的 (subject_type, subject_id) 序列。
 * 过去 subject_type 是 `domain/numbering.ts` 的字面量联合、候选主体的表名 / 指针列
 * 是 `project/candidate.ts` 里的 `subjectType === 'anchor' ? 'anchor' : 'shot'` ——
 * 每加一种版本（音频候选、样式候选…）都要改共享类型 + 领域分支，正是耦合审计要消除的连坐。
 *
 * 现在：**一类版本 = 注册一行**。每行声明
 *   · 业务表 / 版本号列（版本落在哪、读哪一列）
 *   · 序号键（主体标识 → `subject_seq.subject_id`）
 *   · 版本读取（从业务表读当前最大版本号，不靠调用方自己写 MAX+1）
 *   · 候选类可选声明主体表与「选中指针」列（候选的 chosen 指针只查这里）
 *
 * `allocVersion()` 只认注册表：未知类型明确报 `unknownSubject`，不静默发号。
 * 版本永远只增不复用（注册行不提供"归还/重置"）。
 */

import type { DatabaseSync } from 'node:sqlite'

export class UnknownSubjectError extends Error {
  readonly code = 'unknownSubject'
  constructor(type: string) {
    super(`未注册的主体类型：${type}（已注册：${listSubjects().map((s) => s.type).join('、') || '无'}）`)
    this.name = 'UnknownSubjectError'
  }
}

/** 候选主体的「选中指针」：主体表 + 指针列（旧字段，只用于定位；默认事实源见 media-default） */
export interface SubjectPointer {
  /** 主体所在表（shot / anchor / …） */
  table: string
  /** 指向候选项的列（chosen_candidate_id） */
  column: string
  /** 错误信息里的中文主体名 */
  label: string
}

export interface SubjectRegistration {
  /** `subject_seq.subject_type` 的取值 */
  type: string
  /** 中文名（错误信息 / 自检输出） */
  label: string
  /** 版本号所在业务表；`null` = 没有独立版本表（预留） */
  table: string | null
  /** 业务表里的版本号列 */
  versionColumn: string | null
  /** 主体标识 → 序列键（写进 `subject_seq.subject_id`） */
  seqKey: (subject: string | number) => string
  /** 从业务表读当前最大版本号；没有行返回 0 */
  readVersion: (db: DatabaseSync, seqKey: string) => number
  /** 候选类：主体表 + 选中指针列（candidate.ts 只查这里，不写表名分支） */
  pointer?: SubjectPointer
}

const registry = new Map<string, SubjectRegistration>()

/**
 * 注册一类主体。重复注册直接报错 —— 注册表是启动期配置，
 * 重复说明有两处各自定义同一类型（正是要避免的"两个来源"）。
 */
export function registerSubject(def: SubjectRegistration): SubjectRegistration {
  const type = String(def.type ?? '').trim()
  if (!type) throw new Error('subject 注册缺少 type')
  if (registry.has(type)) {
    throw new Error(`主体类型重复注册：${type}（已注册：${registry.get(type)?.label ?? ''}）`)
  }
  if (typeof def.seqKey !== 'function') throw new Error(`subject ${type} 缺少 seqKey()`)
  if (typeof def.readVersion !== 'function') throw new Error(`subject ${type} 缺少 readVersion()`)
  const reg: SubjectRegistration = { ...def, type }
  registry.set(type, reg)
  return reg
}

/** 取注册行；未知类型明确报错（不返回假对象、不静默发号） */
export function getSubject(type: string): SubjectRegistration {
  const reg = registry.get(String(type ?? ''))
  if (!reg) throw new UnknownSubjectError(String(type ?? ''))
  return reg
}

export function hasSubject(type: string): boolean {
  return registry.has(String(type ?? ''))
}

/** 全部注册行（顺序 = 注册顺序；自检/诊断用） */
export function listSubjects(): SubjectRegistration[] {
  return [...registry.values()]
}

/** 候选主体的指针（未知类型 / 非候选类型明确报错） */
export function pointerOfCandidateSubject(subjectType: string): SubjectPointer {
  const reg = getSubject(candidateSubjectSeqType(subjectType))
  if (!reg.pointer) {
    throw new Error(`主体类型 ${subjectType} 不是候选主体（没有主体表 / 选中指针）`)
  }
  return reg.pointer
}

/** 候选主体 → 序列类型（`frame` → `candidate:frame`） */
export function candidateSubjectSeqType(subjectType: string): string {
  return `candidate:${subjectType}`
}

/** 从业务表读当前版本号（读侧唯一入口；写侧仍只走 allocVersion） */
export function readSubjectVersion(
  db: DatabaseSync,
  type: string,
  subject: string | number,
): number {
  const reg = getSubject(type)
  return reg.readVersion(db, reg.seqKey(subject))
}

// ---------- 读版本的小工具 ----------

function maxVersion(
  db: DatabaseSync,
  sql: string,
  ...args: (string | number)[]
): number {
  const row = db.prepare(sql).get(...(args as never[])) as { n?: number } | undefined
  return Number(row?.n ?? 0) || 0
}

function splitHead(key: string): [string, string] {
  const i = key.indexOf(':')
  if (i < 0) return [key, '']
  return [key.slice(0, i), key.slice(i + 1)]
}

function splitTail(key: string): [string, string] {
  const i = key.lastIndexOf(':')
  if (i < 0) return ['', key]
  return [key.slice(0, i), key.slice(i + 1)]
}

// ---------- 注册现有类型（一类一行；新增类型只加行，不加业务分支） ----------

/** 候选的三个现有主体：首帧图（镜头）/ 视频（镜头）/ 参考图（锚点） */
// 资料版本（按 分类 + 业务 ID 隔离）
registerSubject({
  type: 'doc_version',
  label: '资料版本',
  table: 'doc_version',
  versionColumn: 'version_no',
  seqKey: (subject) => String(subject),
  readVersion: (db, key) => {
    const [category, bizId] = splitHead(key)
    if (!category || !bizId) return 0
    return maxVersion(
      db,
      `SELECT MAX(version_no) AS n FROM doc_version WHERE object_category = ? AND object_biz_id = ?`,
      category,
      bizId,
    )
  },
})

// 媒体版本（按 资产类型 + 资产 ID + 媒体类别 隔离）
registerSubject({
  type: 'media_version',
  label: '媒体版本',
  table: 'doc_media_version',
  versionColumn: 'version_no',
  seqKey: (subject) => String(subject),
  readVersion: (db, key) => {
    const [head, mediaKind] = splitTail(key)
    const [assetType, assetBizId] = splitHead(head)
    if (!assetType || !assetBizId || !mediaKind) return 0
    return maxVersion(
      db,
      `SELECT MAX(version_no) AS n FROM doc_media_version
        WHERE asset_type = ? AND asset_biz_id = ? AND media_kind = ?`,
      assetType,
      assetBizId,
      mediaKind,
    )
  },
})
