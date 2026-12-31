/**
 * 业务页自绘浮层的焦点收口（P3 / UI-15 §22 焦点与 Esc 规则）。
 *
 * 背景：`ui/Dialog` 从 A-05 起统一处理「焦点移入 / Tab 陷阱 / Esc 只关最上层 /
 * 关闭后焦点回到触发控件」。但 UI-06 / UI-07 / UI-08 仍有部分 2019 年前后风格的
 * 自绘 `asset-overlay` 弹窗，它们只有 `role="dialog"`，没有焦点管理。
 *
 * 本 hook 给这些存量浮层补上同一套行为，新代码仍应优先使用 `ui/Dialog`。
 * 不参与 Dialog 的 `dialogStack`；两者同时打开属于过渡期个例，业务页保证一次只开一类。
 */

import { useEffect, useRef } from 'react'

const overlayStack: symbol[] = []

function focusableIn(box: HTMLElement): HTMLElement[] {
  return Array.from(
    box.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), ' +
      'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.offsetWidth > 0 || el.offsetHeight > 0)
}

export interface OverlayFocusOptions {
  /** 正在执行不可中断操作：不响应 Esc（与 Dialog 的 busy 一致） */
  busy?: boolean
  /** 浮层选择器；默认匹配 UI-06 / UI-07 的 `.asset-overlay`，UI-08 大图传 `.wb08-mask` */
  selector?: string
  /** 当前浮层标识；同一页从一个弹窗直接切到另一个时用它重新聚焦 */
  key?: string
}

/**
 * @param active 是否有自绘浮层打开
 * @param onClose 关闭当前最上层浮层
 */
export function useOverlayFocus(
  active: boolean,
  onClose: () => void,
  options: OverlayFocusOptions = {},
): void {
  const { busy = false, selector = '.asset-overlay', key = '' } = options
  const idRef = useRef<symbol>(Symbol('overlay-focus'))
  const closeRef = useRef(onClose)
  const busyRef = useRef(busy)
  closeRef.current = onClose
  busyRef.current = busy

  useEffect(() => {
    if (!active) return
    const id = idRef.current
    const previousFocus = document.activeElement as HTMLElement | null
    overlayStack.push(id)

    const currentBox = (): HTMLElement | null => {
      const all = Array.from(document.querySelectorAll<HTMLElement>(selector))
      return all.length > 0 ? all[all.length - 1] ?? null : null
    }

    const box = currentBox()
    if (box) {
      if (!box.hasAttribute('tabindex')) box.setAttribute('tabindex', '-1')
      // 优先把焦点放到第一个输入控件；纯确认框退到主按钮，最后才落到容器。
      const preferred = box.querySelector<HTMLElement>(
        'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), ' +
        'button.primary:not([disabled]), button:not([disabled])',
      )
      ;(preferred ?? box).focus()
    }

    const onKey = (e: KeyboardEvent): void => {
      // 只有最上层浮层处理键，避免一次 Esc 关掉多层
      if (overlayStack[overlayStack.length - 1] !== id) return
      if (e.key === 'Escape') {
        if (busyRef.current) return
        e.stopPropagation()
        closeRef.current()
        return
      }
      if (e.key !== 'Tab') return
      const layer = currentBox()
      if (!layer) return
      const list = focusableIn(layer)
      if (list.length === 0) {
        e.preventDefault()
        layer.focus()
        return
      }
      const first = list[0]!
      const last = list[list.length - 1]!
      const activeEl = document.activeElement as HTMLElement | null
      if (e.shiftKey && (activeEl === first || activeEl === layer || !activeEl || !layer.contains(activeEl))) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && (activeEl === last || activeEl === layer)) {
        e.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      const index = overlayStack.lastIndexOf(id)
      if (index >= 0) overlayStack.splice(index, 1)
      if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === 'function') {
        previousFocus.focus()
      }
    }
  }, [active, selector, key])
}
