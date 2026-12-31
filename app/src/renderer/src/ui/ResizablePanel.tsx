/**
 * ResizablePanel / PanelSplitter —— UI-01 §10.2 / §19.1 / §19.3。
 *
 * 只负责「拖动 6 px 分隔线」这一层交互；宽度值、持久化键、min/max 由页面传入，
 * 通用组件不碰业务、不读项目数据（守则：通用组件只做展示与基础交互）。
 *
 * 用法：
 *   <PanelSplitter label="拖动调整详情宽度" side="right" width={w} spec={SPEC}
 *     onChange={setW} />
 */

import { clampPanelWidth, resizePanelWidth, type PanelSpec } from './layout-logic'

export interface PanelResizeOptions {
  /** 分隔线在面板的哪一侧：left = 拖它改左面板，right = 拖它改右面板 */
  side: 'left' | 'right'
  /** 拖动开始时的宽度 */
  width: number
  spec: PanelSpec
  /** 窗口剩余空间允许的上限（可选；不足 max 时压住，避免中栏被挤没） */
  maxTotal?: number
  onChange: (width: number) => void
  /** 拖动结束后回调（需要时再持久化，避免每帧写盘） */
  onEnd?: () => void
}

/**
 * 开始拖动：立刻挂 window 级 pointermove / pointerup，拖动期间锁光标。
 */
export function beginPanelResize(
  e: React.PointerEvent<HTMLElement>,
  opts: PanelResizeOptions,
): void {
  e.preventDefault()
  const startX = e.clientX
  const startWidth = opts.width
  const invert = opts.side === 'right'
  const apply = (clientX: number): void => {
    opts.onChange(resizePanelWidth(startWidth, clientX - startX, opts.spec, {
      invert,
      ...(opts.maxTotal === undefined ? {} : { maxTotal: opts.maxTotal }),
    }))
  }
  const move = (ev: PointerEvent): void => apply(ev.clientX)
  const up = (): void => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    document.body.classList.remove('ui-panel-resizing')
    opts.onEnd?.()
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  document.body.classList.add('ui-panel-resizing')
}

export default function PanelSplitter({
  label,
  side,
  width,
  spec,
  maxTotal,
  onChange,
  onEnd,
  className,
}: {
  label: string
  side: 'left' | 'right'
  width: number
  spec: PanelSpec
  maxTotal?: number
  onChange: (width: number) => void
  onEnd?: () => void
  className?: string
}): React.JSX.Element {
  const invert = side === 'right'
  return (
    <div
      className={`ui-splitter${className ? ` ${className}` : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      title={label}
      tabIndex={0}
      onPointerDown={(e) => beginPanelResize(e, {
        side,
        width,
        spec,
        ...(maxTotal === undefined ? {} : { maxTotal }),
        onChange,
        ...(onEnd ? { onEnd } : {}),
      })}
      onKeyDown={(e) => {
        // 键盘等价操作：方向键 8 px 步进，与拖动方向一致（右栏向左拖变宽）
        const step = e.key === 'ArrowLeft' ? -8 : e.key === 'ArrowRight' ? 8 : 0
        if (step === 0) return
        e.preventDefault()
        const delta = invert ? -step : step
        onChange(clampPanelWidth(width + delta, spec))
      }}
    />
  )
}
