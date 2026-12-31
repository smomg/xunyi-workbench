/**
 * 面板宽度与布局持久化（UI-01 §10.2 / §10.4 / §19.3）。
 *
 * 规则：
 *   - 拖动改宽，低于最小宽 / 超过最大宽一律夹住（不写死像素）；
 *   - 按页面分别保存（每个面板一个 localStorage 键，键名带页面前缀）；
 *   - 可折叠（折叠状态与宽度分开存）；
 *   - 可恢复默认布局（删掉本页的面板键，回到默认宽度）。
 *
 * 本文件是纯函数（不碰 DOM / localStorage 全局），渲染进程传 localStorage，
 * 测试传一个内存实现即可验证「拖动后持久化 / 恢复默认 / 坏值不炸」。
 */

/** 一个面板的尺寸规格：最小值 / 最大值 / 默认值（单位 px） */
export interface PanelSpec {
  min: number
  max: number
  def: number
}

/** localStorage 的最小接口（测试用内存实现，避免依赖 jsdom） */
export interface LayoutStorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/** 夹到 [min, max]；非数字回落到默认宽度（不产生 NaN / 0 宽面板） */
export function clampPanelWidth(width: number, spec: PanelSpec): number {
  if (!Number.isFinite(width)) return spec.def
  return Math.round(Math.min(spec.max, Math.max(spec.min, width)))
}

/** 解析存下来的宽度：空 / 坏值 = null；超范围按夹取后的值（窗口变宽后仍可用） */
export function parsePanelWidth(raw: string | null | undefined, spec: PanelSpec): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const n = Number(raw)
  if (!Number.isFinite(n)) return null
  return clampPanelWidth(n, spec)
}

/** 读某页某面板宽度；没有 / 坏值 → fallback → 规格默认值 */
export function readPanelWidth(
  storage: LayoutStorageLike | null | undefined,
  key: string,
  spec: PanelSpec,
  fallback?: number,
): number {
  try {
    const parsed = parsePanelWidth(storage?.getItem(key) ?? null, spec)
    if (parsed !== null) return parsed
  } catch {
    // 隐私模式 / 存储被禁用：用默认值，不影响拖动本身
  }
  return clampPanelWidth(fallback ?? spec.def, spec)
}

/** 保存某页某面板宽度（夹取后存；写不进去不影响本次拖动） */
export function savePanelWidth(
  storage: LayoutStorageLike | null | undefined,
  key: string,
  width: number,
  spec: PanelSpec,
): void {
  try {
    storage?.setItem(key, String(clampPanelWidth(width, spec)))
  } catch {
    // 隐私模式 / 配额满：只影响下次启动，不影响当前布局
  }
}

/** 读折叠状态（'1' = 折叠 / '0' = 展开；其它值 = fallback） */
export function readPanelBool(
  storage: LayoutStorageLike | null | undefined,
  key: string,
  fallback: boolean,
): boolean {
  try {
    const v = storage?.getItem(key)
    if (v === '1') return true
    if (v === '0') return false
  } catch {
    // 隐私模式
  }
  return fallback
}

/** 保存折叠状态 */
export function savePanelBool(
  storage: LayoutStorageLike | null | undefined,
  key: string,
  value: boolean,
): void {
  try {
    storage?.setItem(key, value ? '1' : '0')
  } catch {
    // 隐私模式
  }
}

/** 删除某项持久化（「恢复默认布局」取消折叠记忆用） */
export function clearPanelKey(
  storage: LayoutStorageLike | null | undefined,
  key: string,
): void {
  try {
    storage?.removeItem(key)
  } catch {
    // 隐私模式
  }
}

/** 默认宽度：紧凑窗口用紧凑默认值（UI-05 §17 / UI-06 窄屏），否则用规格默认值 */
export function defaultPanelWidth(
  spec: PanelSpec,
  compact: boolean,
  compactDefault?: number,
): number {
  if (compact && compactDefault !== undefined) return clampPanelWidth(compactDefault, spec)
  return spec.def
}

/**
 * 分镜工作台窄屏自动折叠（UI-08 §2.2 规则 7 / B-26）：
 * 空间不足时**优先折叠右侧**，仍不足再折叠左侧；中间内容不得被压缩到最小宽以下。
 *
 * 纯函数：只返回「应该折叠成什么状态」，不读写 DOM / localStorage；
 * 永远不会自动展开（用户手动展开的状态由用户决定，窗口再变窄时再折叠）。
 */
export interface AutoCollapseInput {
  viewportWidth: number
  leftWidth: number
  rightWidth: number
  leftCollapsed: boolean
  rightCollapsed: boolean
  /** 外壳侧栏 + 工具栏等固定占用（与分镜工作台现有口径一致：216） */
  chromeWidth?: number
  /** 中间栏最小宽度（UI-08：min 420） */
  centerMin?: number
}

export interface AutoCollapseResult {
  leftCollapsed: boolean
  rightCollapsed: boolean
  /** 本轮因此规则折叠的面板（界面对外提示 / 测试断言用）；没折叠为 null */
  collapsed: 'right' | 'left' | null
}

export function autoCollapseByPriority(input: AutoCollapseInput): AutoCollapseResult {
  const chrome = Number.isFinite(input.chromeWidth) ? Number(input.chromeWidth) : 216
  const center = Number.isFinite(input.centerMin) ? Number(input.centerMin) : 420
  const leftWidth = Math.max(0, Number(input.leftWidth) || 0)
  const rightWidth = Math.max(0, Number(input.rightWidth) || 0)
  const available = Math.max(0, Number(input.viewportWidth) - chrome)
  // 折叠后的窄条（与页面 rail 宽度一致）
  const RAIL = 40
  let leftCollapsed = input.leftCollapsed === true
  let rightCollapsed = input.rightCollapsed === true
  let collapsed: 'right' | 'left' | null = null

  if (!rightCollapsed && leftWidth + rightWidth + center > available) {
    rightCollapsed = true
    collapsed = 'right'
  }
  const rightOccupied = rightCollapsed ? RAIL : rightWidth
  if (!leftCollapsed && leftWidth + rightOccupied + center > available) {
    leftCollapsed = true
    collapsed = 'left'
  }
  return { leftCollapsed, rightCollapsed, collapsed }
}

/** 拖动增量 → 新宽度；`invert` 用于右侧分隔线；`maxTotal` 避免中栏被挤成 0。 */
export function resizePanelWidth(
  startWidth: number,
  delta: number,
  spec: PanelSpec,
  opts: { invert?: boolean; maxTotal?: number } = {},
): number {
  const raw = startWidth + (opts.invert ? -delta : delta)
  const cap = opts.maxTotal === undefined ? spec.max : Math.min(spec.max, opts.maxTotal)
  return clampPanelWidth(Math.min(raw, cap), spec)
}
