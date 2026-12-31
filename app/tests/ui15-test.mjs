/**
 * UI-15 收口自测（不引依赖、不需要 Electron / 浏览器）。
 *
 * 检查：
 *   1. 组件清单文件齐全，索引导出完整
 *   2. ui/ 组件无业务依赖：不引 db / fs / electron / api / project-context / window.api
 *   3. tokens.css 覆盖 UI-15 的颜色 / 字号 / 间距 / 控件 / 弹窗 / 抽屉 / 通知令牌，且两套主题
 *   4. 新页面 CSS 已令牌化（无 hex / 无语义 rgba），legacy 不在范围内
 *   5. 页面状态 reducer 行为（初始/加载/正常/空/错误/保存中）
 *   6. 通知逻辑：最多 3 条、类型时长、持续通知不自动消失
 *   7. 采用范围（页面 import 了哪些 ui 组件）与全局状态接线
 *
 * 运行：node .cache/ui15-test.mjs
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const SRC = resolve(ROOT, 'src/renderer/src')
const UI = resolve(SRC, 'ui')

let passed = 0
let failed = 0

function ok(name, cond, detail = '') {
  if (cond) {
    passed += 1
    console.log(`PASS  ${name}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

function read(p) {
  return readFileSync(p, 'utf8')
}

// ---------- 1. 组件清单 ----------
const REQUIRED_UI = [
  'Button.tsx', 'TextInput.tsx', 'TextArea.tsx', 'Select.tsx', 'Checkbox.tsx',
  'RadioGroup.tsx', 'Dialog.tsx', 'Drawer.tsx', 'Toast.tsx', 'Tooltip.tsx',
  'EmptyState.tsx', 'LoadingBlock.tsx', 'ErrorBlock.tsx', 'StatusChip.tsx',
  'FormField.tsx', 'tokens.css', 'ui.css', 'index.ts', 'page-state.ts', 'toast-logic.ts',
]
const uiFiles = readdirSync(UI)
for (const f of REQUIRED_UI) {
  ok(`ui/${f} 存在`, uiFiles.includes(f))
}

const indexText = read(resolve(UI, 'index.ts'))
for (const name of ['Button', 'TextInput', 'TextArea', 'Select', 'Checkbox', 'RadioGroup',
  'Dialog', 'Drawer', 'ToastStack', 'useToasts', 'Tooltip', 'EmptyState', 'LoadingBlock',
  'ErrorBlock', 'StatusChip', 'FormField', 'pageReducer', 'toastDuration']) {
  ok(`index.ts 导出 ${name}`, new RegExp(`\\b${name}\\b`).test(indexText))
}

// ---------- 2. ui/ 无业务依赖 ----------
const MODULE_FILES = uiFiles.filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
const FORBIDDEN_IMPORT = /from\s+['"](electron|node:(fs|path|child_process)|fs|path|better-sqlite3|\.\.\/(project-context|web-api|state\/|hooks\/|shared\/|api)|.*ipc-contract)/
for (const f of MODULE_FILES) {
  const text = read(resolve(UI, f))
  ok(`ui/${f} 不引 db/fs/electron/业务模块`, !FORBIDDEN_IMPORT.test(text))
  ok(`ui/${f} 不调 window.api`, !/window\.api/.test(text))
  ok(`ui/${f} 不直接 fetch`, !/\bfetch\(/.test(text))
}
// 纯逻辑模块必须无 import（可被 node 直接单测）
for (const f of ['page-state.ts', 'toast-logic.ts']) {
  ok(`ui/${f} 无外部依赖`, !/^\s*import\s/m.test(read(resolve(UI, f))))
}

// ---------- 3. tokens ----------
const tokens = read(resolve(UI, 'tokens.css'))
const TOKEN_CASES = [
  '--app-background', '--navigation-background', '--panel-background', '--elevated-background',
  '--border', '--text-primary', '--text-secondary', '--text-disabled', '--accent',
  '--success', '--warning', '--danger',
  '--fs-page-title: 20px', '--fs-module-title: 16px', '--fs-subtitle: 14px',
  '--fs-body: 13px', '--fs-aux: 12px',
  '--space-xs: 4px', '--space-s: 8px', '--space-m: 12px', '--space-l: 16px',
  '--space-xl: 20px', '--space-xxl: 24px', '--space-xxxl: 32px',
  '--radius-tag: 4px', '--radius-input: 6px', '--radius-card: 8px', '--radius-dialog: 10px',
  '--btn-height-sm: 28px', '--btn-height: 36px', '--btn-height-lg: 40px',
  '--btn-min-width: 72px', '--input-height: 36px', '--table-head-height: 40px',
  '--table-row-height: 52px', '--dialog-confirm-width: 420px',
  '--dialog-confirm-height: 220px', '--dialog-normal-width: 560px',
  '--dialog-complex-width: 640px', '--dialog-wide-width: 900px',
  '--drawer-width-normal: 360px',
  '--drawer-width-complex: 480px', '--drawer-width-max: 640px',
  '--toast-width: 320px', '--toast-max: 3',
]
for (const c of TOKEN_CASES) ok(`tokens 含 ${c}`, tokens.includes(c))
const uiCssText = read(resolve(UI, 'ui.css'))

/**
 * U15-04：弹窗头部 / 底栏高度**不写死数值**。
 *
 * 设计稿标题区 64–76、底栏 64–72（界面设计讨论16.txt:665-721），当前令牌是 56 / 60，
 * 属「视觉风格暂缓」范围。这里只校验两件事：
 *   ① 令牌存在且是合理的像素值；
 *   ② `.ui-dialog-header` / `.ui-dialog-footer` 通过 `var()` 引用令牌，而不是写死 px。
 * 等后续按设计修正到 64 / 64 时，本测试不需要改 —— 只改令牌一处。
 */
function tokenPx(name) {
  const m = tokens.match(new RegExp(`${name}:\\s*([0-9.]+)px`))
  return m ? Number(m[1]) : NaN
}
for (const [name, lo, hi] of [
  // U15-04：按设计范围校验（标题区 64–76、底栏 64–72），不再把偏差写成通过条件
  ['--dialog-header-height', 64, 76],
  ['--dialog-footer-height', 64, 72],
]) {
  const v = tokenPx(name)
  ok(`${name} 由令牌定义且像素值合理（${lo}–${hi}）`, Number.isFinite(v) && v >= lo && v <= hi, String(v))
  ok(`${name} 被 ui.css 用 var() 引用`, uiCssText.includes(`var(${name})`))
}
ok('弹窗头部高度不写死 px', !/\.ui-dialog-header\s*\{[^}]*height:\s*\d+px/s.test(uiCssText))
ok('弹窗底栏高度不写死 px', !/\.ui-dialog-footer\s*\{[^}]*min-height:\s*\d+px/s.test(uiCssText))
const lightIdx = tokens.indexOf('html[data-theme="light"]')
const lightBlock = lightIdx >= 0 ? tokens.slice(lightIdx) : ''
ok('tokens 有深色 :root 段', tokens.includes(':root {'))
ok('tokens 有浅色主题段', lightIdx >= 0)
for (const c of ['--app-background', '--accent', '--success', '--warning', '--danger']) {
  ok(`浅色主题重定义 ${c}`, lightBlock.includes(c))
}

// ---------- 4. 新页面 CSS 令牌化 ----------
const PAGE_CSS = [
'doc-panel.css', 'asset-panel.css', 'workbench-panel.css',
  'export-panel.css', 'task-center.css', 'media-library.css', 'settings-page.css',
]
for (const f of PAGE_CSS) {
  const text = read(resolve(SRC, f))
  const hex = text.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []
  const coloredRgba = (text.match(/rgba?\([^)]*\)/g) ?? []).filter(
    (x) => !/(0,\s*0,\s*0|255,\s*255,\s*255)/.test(x),
  )
  ok(`${f} 无硬编码 hex 颜色`, hex.length === 0, hex.slice(0, 3).join(','))
  ok(`${f} 无颜色 rgba`, coloredRgba.length === 0, coloredRgba.slice(0, 2).join(','))
  ok(`${f} 使用令牌变量`, /var\(--/.test(text))
}
const legacyDir = resolve(SRC, 'legacy')
ok('legacy 旧页面已按 E-37 删除（不再有未挂载页面）', !existsSync(legacyDir))

// ---------- 5. 页面状态 reducer ----------
const { initialPageState, pageReducer } = await import(
  pathToFileURL(resolve(UI, 'page-state.ts')).href
)
ok('初始态 = initial', initialPageState().phase === 'initial')
let s = pageReducer(initialPageState(), { type: 'load' })
ok('load → loading', s.phase === 'loading')
s = pageReducer(s, { type: 'loaded', count: 3 })
ok('loaded(count>0) → ready', s.phase === 'ready' && s.count === 3)
s = pageReducer(pageReducer(initialPageState(), { type: 'load' }), { type: 'loaded', count: 0 })
ok('loaded(count=0) → empty', s.phase === 'empty')
let e = pageReducer(initialPageState(), { type: 'failed', message: 'boom' })
ok('failed → error 且不是空态', e.phase === 'error' && e.error === 'boom' && e.phase !== 'empty')
let ready = pageReducer(pageReducer(initialPageState(), { type: 'load' }), { type: 'loaded', count: 2 })
let saving = pageReducer(ready, { type: 'save-start' })
ok('save-start → saving', saving.phase === 'saving')
ok('saved → 回到 ready', pageReducer(saving, { type: 'saved' }).phase === 'ready')
ok('save-failed → error', pageReducer(saving, { type: 'save-failed', message: 'x' }).phase === 'error')
let empty = pageReducer(pageReducer(initialPageState(), { type: 'load' }), { type: 'loaded', count: 0 })
ok('空态保存后回到 empty', pageReducer(pageReducer(empty, { type: 'save-start' }), { type: 'saved' }).phase === 'empty')
ok('loading 中 save-start 不生效（不允许假保存）', pageReducer(pageReducer(initialPageState(), { type: 'load' }), { type: 'save-start' }).phase === 'loading')
ok('reset → initial', pageReducer(saving, { type: 'reset' }).phase === 'initial')

// ---------- 6. 通知逻辑 ----------
const { MAX_TOASTS, pushToast, toastDuration } = await import(
  pathToFileURL(resolve(UI, 'toast-logic.ts')).href
)
ok('通知上限 3', MAX_TOASTS === 3)
let list = []
for (let i = 1; i <= 5; i++) list = pushToast(list, { id: i, kind: 'info', message: `m${i}` })
ok('最多同时 3 条', list.length === 3)
ok('保留最新 3 条', list.map((t) => t.id).join(',') === '3,4,5')
ok('成功 3 秒', toastDuration('success') === 3000)
ok('信息 3 秒', toastDuration('info') === 3000)
ok('警告 5 秒', toastDuration('warning') === 5000)
ok('错误 5 秒', toastDuration('error') === 5000)
ok('持续通知不自动消失', toastDuration('error', true) === 0)
const toastUi = read(resolve(UI, 'Toast.tsx'))
ok('Toast 使用 sticky 可选关闭', /sticky/.test(toastUi) && /onDismiss/.test(toastUi))
ok('Toast 支持点击动作', /action/.test(toastUi))

// ---------- 7. 采用范围 + 全局状态接线 ----------
const ADOPTION = {
  'DocPanel.tsx': ['Dialog', 'EmptyState', 'Button'],
  'AssetPanel.tsx': ['Dialog', 'EmptyState', 'ErrorBlock', 'Button'],
  'WorkbenchPanel.tsx': ['Dialog', 'EmptyState', 'ErrorBlock', 'Button'],
  'ExportPanel.tsx': ['Drawer', 'EmptyState', 'Button', 'StatusChip'],
  'TaskCenterPage.tsx': ['Drawer', 'EmptyState', 'ErrorBlock', 'LoadingBlock'],
  'MediaLibraryPage.tsx': ['Drawer', 'Dialog', 'Checkbox', 'EmptyState', 'ErrorBlock', 'LoadingBlock', 'TextInput'],
  // U15-02：UI-13 / UI-14 设置页已换成通用组件（含服务商详情 Drawer）
  'ModelApiSettings.tsx': ['Drawer', 'Dialog', 'Button', 'TextInput', 'Select', 'Checkbox', 'FormField'],
  'StorageBackupSettings.tsx': ['Button', 'ConfirmAction', 'Select', 'TextInput', 'FormField'],
  'LogDiagnosticsSettings.tsx': ['Button', 'Select', 'TextInput', 'Table'],
  'GeneralSettings.tsx': ['RadioGroup', 'Select', 'TextInput', 'ErrorBlock', 'LoadingBlock'],
  'AboutSettings.tsx': ['ErrorBlock', 'LoadingBlock'],
}
for (const [file, comps] of Object.entries(ADOPTION)) {
  const text = read(resolve(SRC, file))
  ok(`${file} 从 ui/ 导入组件`, /from '\.\/ui'/.test(text))
  for (const c of comps) ok(`${file} 使用 ${c}`, new RegExp(`\\b${c}\\b`).test(text))
}

// ---------- 8. U15-02 legacy 控件门禁 + 未替换清单 ----------
/**
 * legacy 控件 = 业务页面里直接写 `<button className="ui-btn|primary|ghost|danger">`
 * 或 `<input/select className="ui-input|ui-select">`。
 * 门禁分两层：
 *   ① UI-13 / UI-14 设置页必须**零 legacy**（本波已收口）；
 *   ② 其它核心页允许暂时保留，但每个文件都必须在本文件的 allowlist
 *      （LEGACY_UNREPLACED）里登记 —— 新加 legacy 控件而没登记，测试直接失败。
 */
const LEGACY_BUTTON = /<button\b[^>]*className=(?:"[^"]*\b(?:ui-btn|primary|ghost|danger)\b|`[^`]*\b(?:ui-btn|primary|ghost|danger)\b`)/
const LEGACY_INPUT = /<(?:input|select)\b[^>]*className=(?:"[^"]*\b(?:ui-input|ui-select)\b|`[^`]*\b(?:ui-input|ui-select)\b`)/

const LEGACY_UNREPLACED = {
    'AssetGenPage.tsx': '图片生成页：按钮/输入下一批替换（U15-02 剩余）',
    'AssetGenModal.tsx': '单资产生成弹窗：原生控件下一批替换（U15-02 剩余）',
    'ShotGenModal.tsx': '单镜首帧生成弹窗：原生控件下一批替换（U15-02 剩余）',
    'VideoGenModal.tsx': '单镜视频生成弹窗：原生控件下一批替换（U15-02 剩余）',
  'AssetPanel.tsx': '资产中心：按钮下一批替换（U15-02 剩余）',
  'DocPanel.tsx': '资料中心：按钮下一批替换（U15-02 剩余）',
  'ExportPanel.tsx': '交付中心：按钮/选择下一批替换（U15-02 剩余）',
  'MediaLibraryPage.tsx': '素材库：按钮/输入下一批替换（U15-02 剩余）',
  'MyProjectsPage.tsx': '我的项目：按钮/输入/原生筛选下拉下一批替换（U15-02 剩余）',
  'NewProjectDialog.tsx': '新建项目：按钮/路径输入下一批替换（U15-02 剩余）',
  'OverviewPanel.tsx': '概览：按钮/输入下一批替换（U15-02 剩余）',
  'ProjectSettingsPage.tsx': '项目设置：保存/撤销按钮下一批替换（U15-02 剩余）',
  'Shell.tsx': '外壳：个别按钮下一批替换（U15-02 剩余）',
  'StyleSettings.tsx': '项目设置·画面定调：保存按钮与输入下一批替换（U15-02 剩余）',
  'TaskCenterPage.tsx': '任务中心：按钮下一批替换（U15-02 剩余）',
  'TaskPanel.tsx': '任务面板：按钮下一批替换（U15-02 剩余）',
  'WorkbenchPanel.tsx': '分镜工作区：按钮最多，下一批替换（U15-02 剩余）',
}

const SETTINGS_PAGES = [
  'SettingsPage.tsx', 'GeneralSettings.tsx', 'ModelApiSettings.tsx',
  'StorageBackupSettings.tsx', 'LogDiagnosticsSettings.tsx', 'AboutSettings.tsx',
]
const pageFiles = readdirSync(SRC)
  .filter((f) => f.endsWith('.tsx') || f.endsWith('.ts'))
  .filter((f) => f !== 'main.tsx')
const legacyFiles = pageFiles.filter((f) => {
  const text = read(resolve(SRC, f))
  return LEGACY_BUTTON.test(text) || LEGACY_INPUT.test(text)
})
for (const f of SETTINGS_PAGES) {
  ok(`${f} 零 legacy 按钮/输入`, !legacyFiles.includes(f))
}
for (const f of legacyFiles) {
  ok(`${f} 的 legacy 控件已登记未替换清单`, Object.prototype.hasOwnProperty.call(LEGACY_UNREPLACED, f))
}
const appTsx = read(resolve(SRC, 'App.tsx'))
ok('App.tsx 建立应用/项目状态边界', /AppStateProvider/.test(appTsx))
ok('App.tsx 建立任务状态边界', /TasksProvider/.test(appTsx))
ok('App.tsx 保留项目上下文', /ProjectProvider/.test(appTsx))

const shellTsx = read(resolve(SRC, 'Shell.tsx'))
ok('Shell 订阅应用状态', /useAppState\(\)/.test(shellTsx))
ok('Shell 订阅任务状态', /useTaskShell\(\)/.test(shellTsx))
ok('Shell 渲染状态横幅', /app-status-banner/.test(shellTsx))
ok('Shell 不再自建 toast', !/useToasts\(\)/.test(shellTsx))

const appState = read(resolve(SRC, 'state/app-state.tsx'))
ok('应用状态 4 值', ['booting', 'ready', 'quitting', 'error'].every((v) => appState.includes(`'${v}'`)))
ok('项目状态 5 值', ['none', 'opening', 'open', 'path-error', 'db-error'].every((v) => appState.includes(`'${v}'`)))
ok('持续通知入口', /notifySticky/.test(appState))
ok('项目错误分类', /classifyProjectError/.test(appState))

const tasksState = read(resolve(SRC, 'state/tasks.tsx'))
ok('任务状态由 Provider 维护', /TasksProvider/.test(tasksState))
ok('任务变化事件订阅', /wb:jobs-changed/.test(tasksState))
ok('无项目时清空任务状态（不伪造）', /setSummary\(null\)/.test(tasksState))

const hookText = read(resolve(SRC, 'hooks/usePageState.ts'))
ok('usePageState hook 存在且复用纯 reducer', /pageReducer/.test(hookText) && /useReducer/.test(hookText))

const about = read(resolve(SRC, 'AboutSettings.tsx'))
ok('Settings 子页实际使用 usePageState', /usePageState/.test(about))

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
