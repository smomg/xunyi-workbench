/**
 * 剪贴板读写（UI-02 §11.4「复制项目位置」/ U13-02「粘贴 API Key」）。
 *
 * 优先 navigator.clipboard；浏览器 / 旧环境拒绝时 copy 退回 execCommand（无第三方依赖）。
 * 不假装成功：copy 返回是否真的复制成功，paste 返回 null 表示读不到。
 * 剪贴板内容只在调用方手里存在一次，不缓存、不写日志。
 */

/** 复制纯文本到剪贴板；返回值 = 是否真的复制成功 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const el = document.createElement('textarea')
      el.value = text
      el.style.position = 'fixed'
      el.style.opacity = '0'
      document.body.appendChild(el)
      el.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(el)
      return ok
    } catch {
      return false
    }
  }
}

/**
 * 从剪贴板读纯文本（U13-02「粘贴 API Key」）。
 *
 * 只读一次、只交给调用方；不缓存、不写日志。
 * 返回 null = 当前环境不允许读剪贴板（界面必须提示用户改用 Ctrl+V，不假装成功）。
 */
export async function pasteText(): Promise<string | null> {
  try {
    const text = await navigator.clipboard.readText()
    return typeof text === 'string' ? text : null
  } catch {
    return null
  }
}
