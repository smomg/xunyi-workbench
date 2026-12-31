#!/usr/bin/env node
/**
 * A-04 自检：关闭窗口前的跨页面未保存编辑确认。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/a04-unsaved-close-test.mjs
 *
 * 覆盖：
 *   ① Renderer 统一未保存注册表（纯逻辑）：key / owner / 计数 / 订阅 / 注销；
 *   ② Main 关闭握手纯逻辑：快照校验 + 确认文案（保留 R-024 prompt/quit/tray 语义）；
 *   ③ 静态接线：contract / preload / web-api / main / 各页面 hook 接入；
 *   ④ 关闭确认不走 executeJavaScript，托盘隐藏不弹未保存确认。
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  clearUnsavedChanges,
  getUnsavedSnapshot,
  registerUnsaved,
  resetUnsavedForTests,
  setUnsavedChanges,
  subscribeUnsaved,
} from '../src/renderer/src/unsaved-core.ts'
import {
  buildClosePrompt,
  emptyUnsavedSnapshot,
  parseUnsavedSnapshot,
} from '../src/main/unsaved-state.ts'

let pass = 0
const fails = []
function ok(cond, name, detail = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? '　' + detail : ''}`) }
  else { fails.push(name); console.log(`  ❌ ${name}${detail ? '　' + detail : ''}`) }
}
function head(t) { console.log(`\n${t}`) }
const read = (rel) => readFileSync(join(process.cwd(), rel), 'utf8')

try {
  // ------------------------------------------------------------
  head('① Renderer 未保存注册表（纯逻辑）')
  resetUnsavedForTests()
  ok(getUnsavedSnapshot().count === 0, '初始没有未保存编辑')

  const events = []
  const unsub = subscribeUnsaved((s) => events.push(s))
  setUnsavedChanges('assetGen', true, '资产生成（提示词）')
  let snap = getUnsavedSnapshot()
  ok(snap.count === 1 && snap.keys[0] === 'assetGen' && snap.labels[0] === '资产生成（提示词）',
    'set 后计 1 项并带中文 label', JSON.stringify(snap))
  ok(events.length === 1 && events[0].count === 1, '变化会通知订阅者')
  setUnsavedChanges('assetGen', true, '资产生成（提示词）')
  ok(events.length === 1, '状态未变不重复通知（避免关闭握手抖动）')
  setUnsavedChanges('assets', true, '')
  snap = getUnsavedSnapshot()
  ok(snap.count === 2 && snap.keys.includes('assets') && snap.labels[1] === 'assets',
    '两个页面同时 dirty 计 2 项；无 label 回落 key', JSON.stringify(snap))
  setUnsavedChanges('assetGen', false, '资产生成（提示词）')
  ok(getUnsavedSnapshot().count === 1, 'dirty=false 后不再计数')
  clearUnsavedChanges('assets')
  ok(getUnsavedSnapshot().count === 0, 'clear 清掉整个 key')
  unsub()

  // 同 key 多个 owner（页面 + 弹窗）：只有 dirty 的 owner 计数，注销互不影响
  resetUnsavedForTests()
  const offA = registerUnsaved('assets', true, '页面编辑')
  const offB = registerUnsaved('assets', false, '弹窗编辑')
  ok(getUnsavedSnapshot().count === 1, '同 key 只算 1 项未保存编辑')
  offA()
  ok(getUnsavedSnapshot().count === 0, '注销 dirty owner 后归零（另一个 owner 无影响）')
  const offC = registerUnsaved('imageEdit', true, '局部优化')
  offC()
  ok(getUnsavedSnapshot().count === 0, 'register 返回的注销函数生效')
  offB()
  resetUnsavedForTests()

  // ------------------------------------------------------------
  head('② Main 快照校验 / 关闭确认纯逻辑')
  ok(emptyUnsavedSnapshot().count === 0 && Array.isArray(emptyUnsavedSnapshot().keys),
    'emptyUnsavedSnapshot 返回空快照')
  ok(parseUnsavedSnapshot(null).count === 0, '非对象快照忽略')
  ok(parseUnsavedSnapshot({ keys: 'x' }).count === 0, 'keys 不是数组时忽略')
  const parsed = parseUnsavedSnapshot({
    count: 999,
    keys: ['assetGen', 'assetGen', '', 42, 'workbench'],
    labels: ['资产生成', '重复', '空', '数字', '分镜'],
  })
  ok(parsed.count === 2 && parsed.keys.length === 2, 'keys 去重并由有效项重算 count', JSON.stringify(parsed))
  ok(parsed.keys[0] === 'assetGen' && parsed.labels[0] === '资产生成'
    && parsed.keys[1] === 'workbench' && parsed.labels[1] === '分镜', 'keys / labels 对齐')
  const many = parseUnsavedSnapshot({ keys: Array.from({ length: 100 }, (_, i) => `k${i}`), labels: [] })
  ok(many.count === 64 && many.keys.length === 64, '超长 key 列表被截断到 64 项')
  const longKey = parseUnsavedSnapshot({ keys: ['k'.repeat(500)], labels: ['l'.repeat(500)] })
  ok(longKey.keys[0].length === 80 && longKey.labels[0].length === 120, '长 key / label 被截断')

  const dirty = { count: 2, keys: ['assetGen', 'workbench'], labels: ['资产生成', '分镜工作台'] }
  const clean = emptyUnsavedSnapshot()
  ok(buildClosePrompt({ closeAction: 'prompt', quitting: true, unsaved: dirty }) === null,
    '正在退出时不再弹确认（防死循环）')
  ok(buildClosePrompt({ closeAction: 'tray', quitting: false, unsaved: dirty }) === null,
    'tray 隐藏分支不弹未保存确认（内存状态保留）')
  ok(buildClosePrompt({ closeAction: 'quit', quitting: false, unsaved: clean }) === null,
    'quit 且无未保存编辑：保持原行为直接退出')
  const plainPrompt = buildClosePrompt({ closeAction: 'prompt', quitting: false, unsaved: clean })
  ok(plainPrompt !== null && plainPrompt.message === '退出软件？'
    && plainPrompt.buttons.join('/') === '取消/退出'
    && plainPrompt.detail.includes('已提交到服务商的云端任务会继续运行'),
  'prompt 且无未保存编辑：保留原退出确认文案', JSON.stringify(plainPrompt))
  const dirtyPrompt = buildClosePrompt({ closeAction: 'prompt', quitting: false, unsaved: dirty })
  ok(dirtyPrompt !== null && dirtyPrompt.message.includes('2 处未保存')
    && dirtyPrompt.detail.includes('资产生成') && dirtyPrompt.detail.includes('分镜工作台')
    && dirtyPrompt.buttons.join('/') === '取消/仍要退出',
  'prompt + 未保存编辑：只弹一个确认框，列出未保存项', JSON.stringify(dirtyPrompt))
  ok(dirtyPrompt.defaultId === 0 && dirtyPrompt.cancelId === 0,
    '默认按钮是取消（回车/关闭不误退）')
  const dirtyQuit = buildClosePrompt({ closeAction: 'quit', quitting: false, unsaved: dirty })
  ok(dirtyQuit !== null && dirtyQuit.buttons.join('/') === '取消/仍要退出'
    && dirtyQuit.message.includes('仍要退出'),
  'quit + 未保存编辑：补弹确认，取消则不退出', JSON.stringify(dirtyQuit))

  // ------------------------------------------------------------
  head('③ 静态接线：contract / preload / web-api / main')
  const contract = read('src/shared/ipc-contract.ts')
  ok(/export interface UnsavedStateSnapshot/.test(contract), '契约定义 UnsavedStateSnapshot')
  ok(/unsaved:\s*'ipc:unsaved'/.test(contract), '契约新增单向 CHANNEL.unsaved')
  ok(/unsaved:\s*\{\s*\n?\s*report\(snapshot: UnsavedStateSnapshot\): void/.test(contract),
    'WorkbenchApi 暴露 unsaved.report(snapshot)')
  const preload = read('src/preload/index.ts')
  ok(/ipcRenderer\.send\(CHANNEL\.unsaved, snapshot\)/.test(preload), 'preload 用 send 上报未保存快照')
  ok(/unsaved:\s*\{/.test(preload), 'preload 暴露 window.api.unsaved')
  const webApi = read('src/renderer/src/web-api.ts')
  ok(/unsaved:\s*\{\s*\n?\s*report:\s*\(\)\s*=>\s*undefined/.test(webApi),
    'web 测试台有 unsaved.report 空实现（接口形状一致）')
  const main = read('src/main/index.ts')
  ok(/ipcMain\.on\(CHANNEL\.unsaved/.test(main), 'main 注册 CHANNEL.unsaved 监听')
  ok(/parseUnsavedSnapshot\(raw\)/.test(main), 'main 校验 Renderer 上报快照')
  ok(/buildClosePrompt\(\{ closeAction: action, quitting, unsaved \}\)/.test(main),
    'main 复用纯函数生成关闭确认文案')
  ok(/function showClosePrompt\(win: BrowserWindow, action: CloseAction, unsaved: UnsavedStateSnapshot\)/.test(main),
    'main 有统一 showClosePrompt（防重复弹窗）')
  ok(/if \(closePromptOpen\) return/.test(main), 'showClosePrompt 防连点重复弹窗')
  ok(/if \(response === 1\) \{\s*\n?\s*quitting = true\s*\n?\s*app\.quit\(\)/.test(main),
    '只在用户选「退出 / 仍要退出」后置 quitting 并 app.quit()')
  const closeStart = main.indexOf("win.on('close'")
  const closeEnd = main.indexOf("win.on('closed'")
  const closeHandler = closeStart >= 0 && closeEnd > closeStart ? main.slice(closeStart, closeEnd) : ''
  ok(closeHandler.length > 0 && /e\.preventDefault\(\)/.test(closeHandler),
    'close handler 先 preventDefault 再弹确认')
  ok(closeHandler.length > 0 && !/executeJavaScript/.test(closeHandler),
    '关闭握手不执行 Renderer JS（避免 executeJavaScript）')
  ok(/if \(shouldHideToTray\(action, quitting\)\)/.test(main)
    && !/showClosePrompt/.test(main.slice(main.indexOf('if (shouldHideToTray(action, quitting))'),
      main.indexOf('if (!shouldConfirmClose(action, quitting))'))),
  '托盘隐藏分支不调用未保存确认（按原逻辑直接 hide）')
  ok(/showClosePrompt\(win, 'quit', unsaved\)/.test(main),
    '托盘菜单「退出」有未保存编辑时同样确认')
  ok(/unsavedByWebContents\.delete\(wcId\)/.test(main), '窗口关闭 / 渲染进程退出时清掉缓存')

  // ------------------------------------------------------------
  head('④ 静态接线：Renderer hook 与主要页面')
  const unsaved = read('src/renderer/src/unsaved.ts')
  ok(/export function useUnsavedChanges\(key: string, dirty: boolean, label\?: string\)/.test(unsaved),
    'unsaved.ts 提供 useUnsavedChanges(key, dirty, label)')
  ok(/subscribeUnsaved\(reportToMain\)/.test(unsaved), '注册表变化实时上报主进程')
  ok(/api\.unsaved\.report\(snapshot\)/.test(unsaved), '通过 window.api.unsaved.report 上报')
  ok(!/from\s+['"](electron|node:fs|node:path|fs|better-sqlite3)/.test(unsaved)
    && !/from\s+['"](electron|node:fs|node:path|fs|better-sqlite3)/.test(read('src/renderer/src/unsaved-core.ts')),
  '未保存注册表不碰 fs / db / electron（Renderer 守则）')

  const PAGES = [
    ['src/renderer/src/AssetGenPage.tsx', 'assetGen', 'AssetGenPage'],
    ['src/renderer/src/AssetPanel.tsx', 'assets', 'AssetPanel'],
    ['src/renderer/src/DocPanel.tsx', 'docs', 'DocPanel'],
    ['src/renderer/src/NewProjectDialog.tsx', 'newProject', 'NewProjectDialog'],
    ['src/renderer/src/WorkbenchPanel.tsx', 'workbench', 'WorkbenchPanel'],
  ]
  for (const [file, key, label] of PAGES) {
    const src = read(file)
    ok(src.includes("from './unsaved'"), `${label} 引入 unsaved hook`)
    ok(new RegExp(`useUnsavedChanges\\(\\s*'${key}'|useUnsavedChanges\\(\\s*\\n?\\s*'${key}'`).test(src),
      `${label} 登记 key=${key}`)
  }
  const extra = [
    ['src/renderer/src/ProjectSettingsPage.tsx', 'projectSettings'],
    ['src/renderer/src/ImageEditDialog.tsx', 'imageEdit'],
    ['src/renderer/src/MediaLibraryPage.tsx', 'mediaLibrary'],
    ['src/renderer/src/MyProjectsPage.tsx', 'projectRename'],
    ['src/renderer/src/StyleSettings.tsx', 'projectStyle'],
  ]
  for (const [file, key] of extra) {
    const src = read(file)
    ok(src.includes("from './unsaved'") && src.includes(`'${key}'`), `${key} 已接入（${file.split('/').pop()}）`)
  }
  ok(!read('src/renderer/src/GuideDialog.tsx').includes("from './unsaved'"),
    'GuideDialog 未改动（不接未保存注册表）')
  ok(!read('src/renderer/src/GuideDialog.tsx').includes('useUnsavedChanges'),
    'GuideDialog 不出现 useUnsavedChanges（按要求不改）')
} catch (err) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', err)
}

console.log('\n' + (fails.length === 0 ? '✅ PASS' : '❌ FAIL') + ` —— 通过 ${pass} / 失败 ${fails.length}`)
if (fails.length > 0) {
  for (const f of fails) console.log('  - ' + f)
  process.exit(1)
}
