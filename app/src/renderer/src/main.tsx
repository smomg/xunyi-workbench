import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { installWebApi } from './web-api'
import { applyStoredTheme } from './theme'
import { applyLanguageSetting } from './i18n'
import './styles.css'

// 浏览器里没有 preload：用 /api 顶上（仅开发测试台；Electron 里直接跳过）
installWebApi()
applyStoredTheme()

const el = document.getElementById('root')
if (!el) throw new Error('缺少 #root')
const container: HTMLElement = el

async function boot(): Promise<void> {
  try {
    const settings = await window.api.query('settings.get', {})
    await applyLanguageSetting(settings.language)
  } catch {
    // 设置还没读到不阻塞启动；先按系统语言决定界面文案。
    await applyLanguageSetting('system')
  }
  createRoot(container).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
}

void boot()
