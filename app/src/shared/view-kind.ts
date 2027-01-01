/**
 * 用途/视图（R-032）的**唯一注册表**。
 *
 * 资产图片（UI-06）、图片生成（UI-07）与保存结果都从这里取
 * 「有哪些视图、各叫什么」；不许在界面里另写一份中文名，
 * 也不许靠字符串恰好相同来对视图与媒体版本 `view_kind`。
 *
 * 约定：
 *   - 空串 `''` = 还没有指定用途（旧数据 / 未选视图）；界面上归到该资产的默认视图
 *     （角色定妆照 / 场景空镜 / 道具单品特写），但**不把空串改写成默认值**。
 *   - 新增视图只改这里一处：同时决定界面展示名与媒体侧 `view_kind` 取值。
 */

import type { AnchorKind, ViewKind } from './ipc-contract.ts'

export interface ViewKindOption {
  kind: ViewKind
  /** 中文展示名：定妆照 / 三视图 / 面部特写 / 空镜 / 机位1…9 / 单品特写 / 局部细节 */
  label: string
}

const CHARACTER_VIEWS: readonly ViewKindOption[] = [
  { kind: 'portrait', label: '定妆照' },
  { kind: 'turnaround', label: '三视图' },
  { kind: 'closeup', label: '面部特写' },
]

const SCENE_ANGLE_LABELS = [
  '正面', '左前', '右前', '左侧', '右侧', '左后', '右后', '俯视', '仰视',
] as const

const SCENE_VIEWS: readonly ViewKindOption[] = [
  { kind: 'empty', label: '空镜' },
  ...SCENE_ANGLE_LABELS.map((_, i) => ({
    kind: `angle_${i + 1}` as ViewKind,
    label: `机位${i + 1}`,
  })),
]

const PROP_VIEWS: readonly ViewKindOption[] = [
  { kind: 'hero', label: '单品特写' },
  { kind: 'detail', label: '局部细节' },
]

const REGISTRY: Record<AnchorKind, readonly ViewKindOption[]> = {
  character: CHARACTER_VIEWS,
  scene: SCENE_VIEWS,
  prop: PROP_VIEWS,
}

/** 一类对象的全部视图（顺序即界面顺序） */
export function viewsFor(kind: AnchorKind): ViewKindOption[] {
  return REGISTRY[kind].map((v) => ({ ...v }))
}

/** 每类对象的默认视图（角色定妆照 / 场景空镜 / 道具单品） */
export const DEFAULT_VIEW_KIND: Record<AnchorKind, ViewKind> = {
  character: 'portrait',
  scene: 'empty',
  prop: 'hero',
}

export function defaultViewKind(kind: AnchorKind): ViewKind {
  return DEFAULT_VIEW_KIND[kind]
}

const ALL_OPTIONS: readonly ViewKindOption[] = [
  ...CHARACTER_VIEWS,
  ...SCENE_VIEWS,
  ...PROP_VIEWS,
]

const LABEL_BY_KIND = new Map<string, string>(ALL_OPTIONS.map((v) => [v.kind, v.label]))

/** 英文展示名：与中文注册表一一对应（只影响提示词 / 展示，不改变 view_kind 取值）。 */
const EN_VIEW_LABELS: Readonly<Record<string, string>> = {
  portrait: 'Character portrait',
  turnaround: 'Turnaround',
  closeup: 'Face close-up',
  empty: 'Empty scene',
  angle_1: 'Camera 1',
  angle_2: 'Camera 2',
  angle_3: 'Camera 3',
  angle_4: 'Camera 4',
  angle_5: 'Camera 5',
  angle_6: 'Camera 6',
  angle_7: 'Camera 7',
  angle_8: 'Camera 8',
  angle_9: 'Camera 9',
  hero: 'Product close-up',
  detail: 'Detail close-up',
}

/** `view_kind` → 中文名；空串给该类资产的默认视图名；未知值原样返回（不伪造） */
export function viewKindLabel(viewKind: string, assetType: AnchorKind, language: string = 'zh-CN'): string {
  const raw = String(viewKind ?? '').trim()
  if (language === 'en-US') {
    const key = raw || defaultViewKind(assetType)
    return EN_VIEW_LABELS[key] ?? key
  }
  if (!raw) return LABEL_BY_KIND.get(defaultViewKind(assetType)) ?? defaultViewKind(assetType)
  return LABEL_BY_KIND.get(raw) ?? raw
}

/** 这个 `view_kind` 是不是该类资产登记的视图（空串 = 未指定，也算合法） */
export function isRegisteredViewKind(viewKind: string, assetType: AnchorKind): boolean {
  const raw = String(viewKind ?? '').trim()
  if (!raw) return true
  return REGISTRY[assetType].some((v) => v.kind === raw)
}

/**
 * 一批版本行里实际出现过的视图（注册表顺序在前，未知值按出现顺序在后）。
 * UI-06 中栏的视图切换标签用它 —— 只列**该资产已有**的视图，不列空视图。
 */
export function viewKindsPresent<T extends { viewKind?: string | null }>(
  rows: T[],
  assetType: AnchorKind,
): string[] {
  const present = new Set(rows.map((r) => String(r.viewKind ?? '')))
  const out: string[] = []
  for (const v of REGISTRY[assetType]) {
    if (present.has(v.kind)) out.push(v.kind)
  }
  for (const kind of present) {
    if (!out.includes(kind) && !REGISTRY[assetType].some((v) => v.kind === kind)) out.push(kind)
  }
  return out
}

/**
 * 视图筛选里「未标注」的独立筛选项（`view_kind = ''` 的旧版本 / 没指定用途的版本）。
 *
 * 不能用空串表示它：`filterByViewKind` 里空串一直是「不筛 / 全部」的旧约定，
 * 换掉会让所有调用方语义漂移。所以未标注单独给一个哨兵值。
 */
export const UNLABELED_VIEW = '__unlabeled__'

/**
 * 按视图筛选版本；`'all'`（或空串）= 不筛，`UNLABELED_VIEW` = 只要未标注的。
 *
 * 「选具体视图只显示该视图」的严格口径在这里；界面上的「全部」仍然显示所有行。
 */
export function filterByViewKind<T extends { viewKind?: string | null }>(
  rows: T[],
  viewKind: string,
): T[] {
  const target = String(viewKind ?? '').trim()
  if (!target || target === 'all') return rows
  if (target === UNLABELED_VIEW) return rows.filter((r) => String(r.viewKind ?? '') === '')
  return rows.filter((r) => String(r.viewKind ?? '') === target)
}

/**
 * 版本卡片 / 视图标签上的中文名：**空串显示「未标注」**，不伪装成该资产的默认视图。
 *
 * 默认视图名只在「默认（定妆照）」这类选择项里用 `viewKindLabel('')`；
 * 展示一条实际版本属于哪个视图时用这个，避免旧数据（`view_kind=''`）被误读成定妆照。
 */
export function viewKindTagLabel(viewKind: string, assetType: AnchorKind, language: string = 'zh-CN'): string {
  const raw = String(viewKind ?? '').trim()
  if (!raw) return language === 'en-US' ? 'Unlabeled' : '未标注'
  return viewKindLabel(raw, assetType, language)
}
