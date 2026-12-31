/**
 * 主题（UI-01 §8.4 / UI-15）：深色 / 浅色两套 CSS 变量；新用户默认深色；
 * 切换立即生效、不改布局；偏好持久化到 localStorage。
 *
 * 颜色令牌本身写在 `styles.css` 的 `:root` / `html[data-theme="light"]` 里，
 * 这里只负责「读出偏好 → 写 documentElement.dataset.theme」。
 *
 * 全应用共享同一份主题状态（ThemeProvider）：工具栏切换与「设置 → 通用」里的
 * 主题选择读写的必须是同一个值，不能各存一份。
 */

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react'

export type Theme = 'dark' | 'light'

const THEME_KEY = 'wb.theme'

export function readTheme(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark'
  } catch {
    return 'dark'
  }
}

export function applyTheme(theme: Theme): void {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = theme
}

/** 在 createRoot 之前调用，避免首帧闪成错误主题 */
export function applyStoredTheme(): void {
  applyTheme(readTheme())
}

interface ThemeContextValue {
  theme: Theme
  setTheme: (next: Theme) => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

export function ThemeProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [theme, setThemeState] = useState<Theme>(readTheme)

  useEffect(() => {
    applyTheme(theme)
    try {
      localStorage.setItem(THEME_KEY, theme)
    } catch {
      /* 隐私模式写不进就只影响下次启动 */
    }
  }, [theme])

  const setTheme = useCallback((next: Theme) => setThemeState(next), [])
  return createElement(ThemeContext.Provider, { value: { theme, setTheme } }, children)
}

/** 必须在 ThemeProvider 内使用；没有 Provider 属于接线错误，直接报出来 */
export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme 必须在 ThemeProvider 内使用（App 已包）')
  return ctx
}
