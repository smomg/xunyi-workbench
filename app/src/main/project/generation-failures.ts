/**
 * 由任务状态汇总「当前仍失败的生成」。
 *
 * 口径：同一资产 / 镜头的最近一轮生成（batchGroupId；没有批次号的单任务按 job id）
 * 里只要还有未被重试替代的 failed 任务，就认为该对象生成失败。
 * 后续新一轮成功会覆盖旧失败；重试成功（新任务 request.retriedFrom 指向失败任务）
 * 也会消掉原失败，不会永远挂红字。
 */
import type { DatabaseSync } from 'node:sqlite'

interface FailureJobRow {
  id: number
  biz_id: string
  kind: string
  status: string
  shot_biz_id: string | null
  request_json: string | null
}

interface ParsedJob extends FailureJobRow {
  req: Record<string, unknown>
}

export interface FailedGenerationKeys {
  /** 形如 `${assetType}:${assetBizId}`，用于 AssetSummary */
  assets: Set<string>
  /** shotBizId */
  shots: Set<string>
}

export function assetFailureKey(assetType: string, assetBizId: string): string {
  return `${assetType}:${assetBizId}`
}

/** 一次扫描 doc_job；调用方各自拿到不可变的 Set 使用。 */
export function failedGenerationKeys(db: DatabaseSync): FailedGenerationKeys {
  const raw = db
    .prepare(
      `SELECT id, biz_id, kind, status, shot_biz_id, request_json
       FROM doc_job
       WHERE kind IN ('image', 'video')
       ORDER BY id`,
    )
    .all() as unknown as FailureJobRow[]

  const jobs: ParsedJob[] = raw.map((r) => {
    let req: Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(String(r.request_json ?? '')) as unknown
      if (parsed && typeof parsed === 'object') req = parsed as Record<string, unknown>
    } catch {
      /* 旧任务快照损坏时不影响其它任务识别 */
    }
    return { ...r, req }
  })

  const retriedSources = new Set<string>()
  for (const j of jobs) {
    const from = typeof j.req.retriedFrom === 'string' ? j.req.retriedFrom.trim() : ''
    if (from) retriedSources.add(from)
  }

  interface Group {
    latestGroup: string
    groups: Map<string, { bizId: string; status: string }[]>
  }
  const byTarget = new Map<string, Group>()
  for (const j of jobs) {
    const assetType = String(j.req.assetType ?? '').trim()
    const assetBizId = String(j.req.assetBizId ?? '').trim()
    const kind = String(j.kind ?? '')
    const shotId = String(j.shot_biz_id ?? '').trim()
    let target = ''
    let assetKey = ''
    if (assetType === 'character' || assetType === 'scene' || assetType === 'prop') {
      if (!assetBizId) continue
      assetKey = assetFailureKey(assetType, assetBizId)
      target = `asset:${assetKey}`
    } else if (shotId) {
      target = `shot:${shotId}`
    } else {
      continue
    }
    // 画面局部优化任务不是「资产列表 / 镜头列表」的新一轮参考图生成，不参与标记。
    if (assetKey && kind !== 'image') continue
    const batchId = typeof j.req.batchGroupId === 'string' ? j.req.batchGroupId.trim() : ''
    const groupId = batchId || `single:${j.id}`
    const groupKey = `${target}|${groupId}`
    let entry = byTarget.get(target)
    if (!entry) {
      entry = { latestGroup: groupKey, groups: new Map() }
      byTarget.set(target, entry)
    }
    entry.latestGroup = groupKey
    const list = entry.groups.get(groupKey)
    if (list) list.push({ bizId: j.biz_id, status: j.status })
    else entry.groups.set(groupKey, [{ bizId: j.biz_id, status: j.status }])
  }

  const out: FailedGenerationKeys = { assets: new Set(), shots: new Set() }
  for (const [target, entry] of byTarget) {
    const latest = entry.groups.get(entry.latestGroup) ?? []
    const hasUnresolvedFailure = latest.some((j) => (
      j.status === 'failed' && !retriedSources.has(j.bizId)
    ))
    if (!hasUnresolvedFailure) continue
    if (target.startsWith('asset:')) out.assets.add(target.slice('asset:'.length))
    else if (target.startsWith('shot:')) out.shots.add(target.slice('shot:'.length))
  }
  return out
}
