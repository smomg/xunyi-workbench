/**
 * 「查看原图」按需加载：只走主进程 `media.original`（Renderer 不碰 fs / db）。
 *
 * - 列表与初始预览仍走 `media.thumb`；本 hook 只在用户明确点「查看原图」时才请求原图；
 * - 路径白名单 / 不逃逸 / 30MB 上限由主进程负责，失败原因原样回传，界面不静默；
 * - root / relPath 变化（换图）时自动复位，旧请求晚回来也不会串到新图。
 *
 * 不放在 `ui/`：UI-15 规定 `ui/` 通用组件不调 window.api；这里属于页面数据接线。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import i18n from '../i18n'

export interface ImageOriginalState {
  /** 原图 data URL；未加载 / 复位后为 null */
  src: string | null
  /** 原图字节数；未加载为 null */
  bytes: number | null
  loading: boolean
  /** 失败原因（主进程错误文案）；未失败为 null */
  error: string | null
  /** 用户点「查看原图」时调用；已加载 / 加载中不重复请求 */
  load: () => void
}

interface OriginalState {
  key: string
  src: string | null
  bytes: number | null
  loading: boolean
  error: string | null
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function useImageOriginal(root: string, relPath: string): ImageOriginalState {
  const r = root.trim()
  const key = `${r}::${relPath}`
  const [state, setState] = useState<OriginalState>({
    key,
    src: null,
    bytes: null,
    loading: false,
    error: null,
  })
  const keyRef = useRef(key)
  keyRef.current = key
  const seqRef = useRef(0)
  const loadedKeyRef = useRef('')
  const loadingKeyRef = useRef('')

  useEffect(() => {
    seqRef.current += 1
    loadedKeyRef.current = ''
    loadingKeyRef.current = ''
    setState({ key, src: null, bytes: null, loading: false, error: null })
  }, [key])

  const load = useCallback(() => {
    const current = keyRef.current
    if (!r || !relPath) {
      setState({
        key: current,
        src: null,
        bytes: null,
        loading: false,
        error: i18n.t('ui.imageOriginal.missingPath'),
      })
      return
    }
    if (loadingKeyRef.current === current || loadedKeyRef.current === current) return
    loadingKeyRef.current = current
    setState({ key: current, src: null, bytes: null, loading: true, error: null })
    const id = ++seqRef.current
    void (async () => {
      try {
        const res = await window.api.query('media.original', { root: r, relPath })
        if (seqRef.current !== id || keyRef.current !== current) return
        loadingKeyRef.current = ''
        loadedKeyRef.current = current
        setState({ key: current, src: res.dataUrl, bytes: res.bytes, loading: false, error: null })
      } catch (e) {
        if (seqRef.current !== id || keyRef.current !== current) return
        loadingKeyRef.current = ''
        setState({ key: current, src: null, bytes: null, loading: false, error: errText(e) })
      }
    })()
  }, [r, relPath])

  return state.key === key
    ? { src: state.src, bytes: state.bytes, loading: state.loading, error: state.error, load }
    : { src: null, bytes: null, loading: false, error: null, load }
}
