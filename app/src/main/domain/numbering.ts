/**
 * 编号与排序 —— 技术需求文档 §7.2 / §7.3。
 *
 * 三层规则里，只有「分配规则」是系统硬约束：
 *   ① 顺序分配 ② 永不重排 ③ 永不复用
 * 格式模板统一不配；显示标签才由用户配。
 *
 * 本模块**只提供"取下一个"**，没有"归还"或"重置"的入口 —— 这就是"永不复用"的实现方式。
 */

import type { DatabaseSync } from 'node:sqlite'
import { getSubject } from './subject-registry.ts'

// ---------- 格式 ----------

export function formatSeq(prefix: string, n: number, width: number): string {
  return prefix + String(n).padStart(width, '0')
}

/** `S001`…`S999`（宽度 3，与 §7.2 一致） */
export const formatShotNo = (n: number): string => formatSeq('S', n, 3)
/** `v001`… */
export const formatVersion = (n: number): string => formatSeq('v', n, 3)
/** `ep01`… */
export const formatEpisodeCode = (n: number): string => formatSeq('ep', n, 2)

export function parseSeq(value: string, prefix: string): number | null {
  if (!value.startsWith(prefix)) return null
  const digits = value.slice(prefix.length)
  if (!/^\d+$/.test(digits)) return null
  const n = Number(digits)
  return Number.isSafeInteger(n) ? n : null
}

// ---------- 镜头号（seq 表，按集隔离） ----------

export class SeqError extends Error {
  readonly detail: string
  constructor(message: string, detail = '') {
    super(message)
    this.name = 'SeqError'
    this.detail = detail
  }
}

export interface AllocatedNumber {
  value: number
  /** 可以直接给界面显示 / 写进文件名的标签 */
  label: string
}

/**
 * 取下一个镜头号。只增不减：这里从不重置、从不回退、也不提供释放接口。
 * 调用方负责包事务。
 */
export function allocShotNo(db: DatabaseSync, episodeId: number): AllocatedNumber {
  const row = db
    .prepare(`SELECT next_val FROM seq WHERE scope='shot' AND episode_id=?`)
    .get(episodeId) as { next_val: number } | undefined
  const next = row?.next_val ?? 1

  if (row) db.prepare(`UPDATE seq SET next_val=? WHERE scope='shot' AND episode_id=?`).run(next + 1, episodeId)
  else db.prepare(`INSERT INTO seq(scope,episode_id,next_val) VALUES('shot',?,?)`).run(episodeId, next + 1)

  return { value: next, label: formatShotNo(next) }
}

/** 当前下一个会是多少（只读，不动序列）。 */
export function peekShotNo(db: DatabaseSync, episodeId: number): number {
  const row = db
    .prepare(`SELECT next_val FROM seq WHERE scope='shot' AND episode_id=?`)
    .get(episodeId) as { next_val: number } | undefined
  return row?.next_val ?? 1
}

// ---------- 版本号（subject_seq 表，按主体隔离） ----------

/**
 * 候选主体类型（`candidate.subject_type`）。
 *
 * E-13 起不再是字面量联合：候选主体注册在 `domain/subject-registry.ts`，
 * 加新候选类型 = 注册一行（`registerCandidateSubject`），不改这里的类型与业务分支。
 * 现有三类：frame（镜头首帧图）/ video（镜头视频）/ anchor（锚点参考图）。
 */
export type CandidateSubject = string

/**
 * 有版本号的主体类型 —— 注册表里的键（E-13，见 `domain/subject-registry.ts`）。
 *
 * 仍保留 `SubjectType` 这个名字给旧调用方；实际取值由注册表决定，`allocVersion()`
 * 遇到未注册类型会明确报 `unknownSubject`，不再由这里的字面量联合兜底。
 *
 * 现有注册行（一类一行，声明表 / 列 / 序号键 / 版本读取）：
 *   candidate:<frame|video|anchor>  候选（表 candidate）
 *   candidate                       裸写法（早期测试 / 旧数据）
 *   split_plan / asset_set          拆镜方案 / 资产集
 *   doc_version / media_version     资料版本 / 媒体版本（R-046）
 *   bible / script_version / artifact  剧本包 / 剧本版本 / 交付产物（E-08）
 */
export type SubjectType = string

/**
 * 候选主体的序列键。加新候选类型先 `registerCandidateSubject()`（注册一行），
 * 未注册的类型会在 `allocVersion()` / 指针查询处明确报 `unknownSubject`，不静默发号。
 * 裸 `'candidate'` 保留给早期测试，新代码请用带后缀的形式。
 */
export function candidateSeqKey(subject: CandidateSubject): SubjectType {
  return `candidate:${String(subject)}`
}

/** 资料版本的序列键（R-046：同一 (分类, 业务 ID) 内递增） */
export function docVersionSeqKey(category: string, bizId: string): string {
  return `${category}:${bizId}`
}

/** 媒体版本的序列键（R-046：同一 (资产类型, 资产 ID, 媒体类别) 内递增） */
export function mediaVersionSeqKey(
  assetType: string,
  assetBizId: string,
  mediaKind: string,
): string {
  return `${assetType}:${assetBizId}:${mediaKind}`
}

/** E-08：剧本包 bible 是项目级序列，单库单项目只有一个主体键 */
export const BIBLE_SEQ_KEY = 'project'

/** E-08：剧本版本的序列键 = 集主键（TEXT，E-33 之后不再依赖 SQLite 亲和性） */
export function scriptVersionSeqKey(episodeId: number): string {
  return String(episodeId)
}

/** E-08：产物版本的序列键 = `<episodeId>:<kind>`（与 artifact 唯一约束同粒度） */
export function artifactSeqKey(episodeId: number, kind: string): string {
  return `${episodeId}:${kind}`
}

/**
 * 取下一个版本号。`subjectId` 是**序列主体键**：
 * 早期候选传数字（沿用 `subject_seq.subject_id` 的整数写法），
 * R-046 的资料 / 媒体版本传上面的字符串键。
 *
 * E-33 起 `subject_seq.subject_id` 是 TEXT：这里统一 `String()` 再读写，
 * 不再依赖 SQLite 的列亲和性把数字偷偷转成文本。
 */
export function allocVersion(
  db: DatabaseSync,
  subjectType: SubjectType,
  subjectId: string | number,
): AllocatedNumber {
  // E-13：类型必须在注册表里；顺手用注册行的 seqKey 归一化主体键
  const reg = getSubject(subjectType)
  const type = reg.type
  const key = reg.seqKey(subjectId)
  const row = db
    .prepare(`SELECT next_val FROM subject_seq WHERE subject_type=? AND subject_id=?`)
    .get(type, key) as { next_val: number } | undefined
  const next = row?.next_val ?? 1

  if (row) {
    db.prepare(`UPDATE subject_seq SET next_val=? WHERE subject_type=? AND subject_id=?`)
      .run(next + 1, type, key)
  } else {
    db.prepare(`INSERT INTO subject_seq(subject_type,subject_id,next_val) VALUES(?,?,?)`)
      .run(type, key, next + 1)
  }

  return { value: next, label: formatVersion(next) }
}

export function peekVersion(
  db: DatabaseSync,
  subjectType: SubjectType,
  subjectId: string | number,
): number {
  const reg = getSubject(subjectType)
  const row = db
    .prepare(`SELECT next_val FROM subject_seq WHERE subject_type=? AND subject_id=?`)
    .get(reg.type, reg.seqKey(subjectId)) as { next_val: number } | undefined
  return row?.next_val ?? 1
}

// ---------- 排序值（order_idx，步长 10，插入取中间值） ----------

export const ORDER_STEP = 10

export class OrderSpaceExhaustedError extends Error {
  readonly prev: number
  readonly next: number
  constructor(prev: number, next: number) {
    super(`排序空间不足：${prev} 与 ${next} 之间插不进整数，需要重排（rebalance）`)
    this.name = 'OrderSpaceExhaustedError'
    this.prev = prev
    this.next = next
  }
}

/**
 * 算一个能插在 prev 与 next 之间的 order_idx。
 *  - 空列表        → 10
 *  - 插到最前      → next 的一半（至少 1）
 *  - 追加到最后    → prev + 10
 *  - 插在中间      → 取中点；挤不下就抛，让上层重排
 */
export function orderBetween(prev: number | null, next: number | null): number {
  if (prev === null && next === null) return ORDER_STEP
  if (prev === null) return Math.max(1, Math.floor((next as number) / 2))
  if (next === null) return prev + ORDER_STEP
  const mid = Math.floor((prev + next) / 2)
  if (mid <= prev) throw new OrderSpaceExhaustedError(prev, next)
  return mid
}

/** 剩余可插入次数为 0 时返回 true —— 上层据此决定是否整集重排。 */
export function needsReorder(prev: number | null, next: number | null): boolean {
  if (prev === null || next === null) return false
  return next - prev < 2
}
