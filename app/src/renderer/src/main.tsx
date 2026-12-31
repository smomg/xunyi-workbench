import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { installWebApi } from './web-api'
import { applyStoredTheme } from './theme'
import './styles.css'

// 浏览器里没有 preload：用 /api 顶上（仅开发测试台；Electron 里直接跳过）
installWebApi()
applyStoredTheme()

const el = document.getElementById('root')
if (!el) throw new Error('缺少 #root')

createRoot(el).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
