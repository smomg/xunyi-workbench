/**
 * 资产图片「大图预览 / 图片对比」的纯逻辑（问题 4/5/7）。
 *
 * 只做数据整形与下标收敛，不碰 React / fs / db：
 *   - 预览列表 = 待保存结果（R-026，还只是文件）+ 已保存的图片版本；
 *   - 上一张 / 下一张 = 首尾循环；
 *   - 对比 = 最多选 2 张，选中项随列表变化安全收敛。
 *
 * 这样既能让 Renderer 复用同一个 `AssetPreviewModal`，也能在 Node 里直接自检。
 */

import type {
  AssetPendingResult,
  AssetReviewStatus,
  AssetVersionRow,
} from '@shared/ipc-contract'
import { zhVersionLabel } from '../../shared/display-id.ts'

/** 来源中文名（导入 / 生成）；生成结果尚未保存时由 preview item 另给文案 */
export const ASSET_SOURCE_LABEL: Record<'imported' | 'generated', string> = {
  imported: '导入',
  generated: '生成',
}

/** 持久化版本号的界面显示（R-046：不按下标重算） */
export function versionLabel(versionNo: number | undefined): string {
  return zhVersionLabel(versionNo)
}

/**
 * 预览 / 对比用的一张图。
 * 已保存版本与待保存结果用 `kind` 区分：后者不能采用、不能设默认。
 */
export interface AssetPreviewItem {
  /** 稳定 key：`v:<versionBizId>` / `p:<resultBizId>`；切换与对比选择都用它 */
  key: string
  kind: 'version' | 'pending'
  /** 已保存 = version.bizId；待保存 = resultBizId */
  bizId: string
  /** 生成任务号；已保存版本没有（保存后仍可回任务中心追溯，但界面不在这里显示） */
  jobBizId: string | null
  /** 工程内相对路径（缩略图走 media.thumb）；旧待保存结果可能为空串 */
  relPath: string
  fileName: string
  /** V001 / 未保存 */
  versionText: string
  /** 导入 / 生成 / 生成结果（待保存） */
  sourceText: string
  isDefault: boolean
  /** 候选 / 已采用 / rejected；待保存为 null */
  reviewStatus: AssetReviewStatus | null
  /** 只有候选版本可以「采用」 */
  canAdopt: boolean
  /** 只有已采用且不是默认的版本可以「设为默认」 */
  canSetDefault: boolean
  createdAt: number
  version: AssetVersionRow | null
  pending: AssetPendingResult | null
}

/** 预览 / 对比 key：与资产版本 ID 分开，避免两类结果撞 key */
export function versionPreviewKey(versionBizId: string): string {
  return `v:${versionBizId}`
}

export function pendingPreviewKey(resultBizId: string): string {
  return `p:${resultBizId}`
}

/** 从落盘路径取文件名；路径缺失时退回结果 ID（界面不显示空白） */
function fileBaseName(relPath: string, fallback: string): string {
  const name = String(relPath).split(/[\\/]/).pop() ?? ''
  return name || fallback
}

/** 已下载、还没保存的生成结果 → 预览项（只读；采用 / 默认永远不可用） */
export function pendingPreviewItem(p: AssetPendingResult): AssetPreviewItem {
  const relPath = p.localPath ?? ''
  return {
    key: pendingPreviewKey(p.resultBizId),
    kind: 'pending',
    bizId: p.resultBizId,
    jobBizId: p.jobBizId,
    relPath,
    fileName: fileBaseName(relPath, p.resultBizId),
    versionText: '未保存',
    sourceText: '生成结果（待保存）',
    isDefault: false,
    reviewStatus: null,
    canAdopt: false,
    canSetDefault: false,
    createdAt: p.createdAt,
    version: null,
    pending: p,
  }
}

/** 已保存的图片版本 → 预览项 */
export function versionPreviewItem(v: AssetVersionRow): AssetPreviewItem {
  return {
    key: versionPreviewKey(v.bizId),
    kind: 'version',
    bizId: v.bizId,
    jobBizId: null,
    relPath: v.relPath,
    fileName: v.fileName,
    versionText: versionLabel(v.versionNo),
    sourceText: ASSET_SOURCE_LABEL[v.source],
    isDefault: v.isDefault,
    reviewStatus: v.reviewStatus,
    canAdopt: v.reviewStatus === 'candidate',
    canSetDefault: v.reviewStatus === 'adopted' && !v.isDefault,
    createdAt: v.createdAt,
    version: v,
    pending: null,
  }
}

/**
 * 当前资产的可预览图片列表：待保存结果 + 已保存图片版本。
 * 顺序与中栏视觉顺序一致（待保存区在上、版本网格在下）。
 */
export function buildAssetPreviewItems(
  pendingResults: readonly AssetPendingResult[],
  versions: readonly AssetVersionRow[],
): AssetPreviewItem[] {
  return [
    ...pendingResults.map(pendingPreviewItem),
    ...versions.map(versionPreviewItem),
  ]
}

/** 下标收敛到 [0, length-1]；空列表返回 0（调用方要另行判断空列表） */
export function clampPreviewIndex(index: number, length: number): number {
  if (length <= 0) return 0
  if (!Number.isFinite(index)) return 0
  return Math.min(length - 1, Math.max(0, Math.trunc(index)))
}

/** 首尾循环：index + delta 超界时绕回另一端 */
export function stepPreviewIndex(index: number, length: number, delta: number): number {
  if (length <= 0) return 0
  const base = clampPreviewIndex(index, length)
  const step = Number.isFinite(delta) ? Math.trunc(delta) : 0
  return ((base + step) % length + length) % length
}

/**
 * 列表变化后的当前下标：
 *   - key 还在 → 用它的新下标（保存 / 删除后顺序可能变）；
 *   - key 不在了 → 用上一次下标夹取到新范围（安全收敛，不越界）；
 *   - 空列表 → -1（调用方关闭弹窗）。
 */
export function resolvePreviewIndex(
  items: readonly AssetPreviewItem[],
  key: string,
  fallbackIndex: number,
): number {
  if (items.length === 0) return -1
  const found = items.findIndex((item) => item.key === key)
  if (found >= 0) return found
  return clampPreviewIndex(fallbackIndex, items.length)
}

/** 对比最多选 2 张 */
export const COMPARE_LIMIT = 2

/**
 * 切换一张图片的对比选择：
 *   - 已选 → 取消；
 *   - 未选且未满 2 张 → 追加；
 *   - 已满 2 张 → 原样返回（界面据此提示「最多 2 张」）。
 */
export function toggleComparePick(
  picks: readonly string[],
  key: string,
  limit = COMPARE_LIMIT,
): string[] {
  if (picks.includes(key)) return picks.filter((pick) => pick !== key)
  if (picks.length >= limit) return [...picks]
  return [...picks, key]
}

/** 列表变化后过滤掉已不存在的选择（保存 / 删除 / 换资产） */
export function pruneComparePick(
  picks: readonly string[],
  validKeys: readonly string[],
): string[] {
  const allowed = new Set(validKeys)
  return picks.filter((key) => allowed.has(key))
}

/** 2 张才允许开始对比 */
export function canStartCompare(picks: readonly string[]): boolean {
  return picks.length === COMPARE_LIMIT
}
