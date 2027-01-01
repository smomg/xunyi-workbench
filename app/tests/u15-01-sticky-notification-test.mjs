#!/usr/bin/env node
/**
 * U15-01 持续通知验收（notifySticky 接线、同类合并、手动关闭、切页不消失）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/u15-01-sticky-notification-test.mjs
 *
 * 三层验证（不开窗口）：
 *   ① 纯逻辑：写入 / 同类合并计数 / 手动关闭 / 持续通知不自动消失 / 上限 3 条
 *   ② 接线：任务失败、备份失败、导出失败、项目/数据库异常都走 notifySticky；
 *      Windows 通知只在窗口未聚焦时发（并存但不重复轰炸）
 *   ③ 生命周期：通知状态与 ToastStack 挂在 AppStateProvider（App 级），
 *      页面只换内容、不重建 Provider —— 所以切页不消失
 */

import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const SRC = join(APP, 'src', 'renderer', 'src')

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) {
    pass += 1
    console.log('  ✅ ' + name + (detail === undefined ? '' : '　' + detail))
  } else {
    fail += 1
    fails.push(name)
    console.log('  ❌ ' + name + (detail === undefined ? '' : '　' + detail))
  }
}
const head = (t) => console.log('\n' + t)
const read = (p) => readFileSync(p, 'utf8')
const zh = JSON.parse(read(join(APP, 'src', 'shared', 'i18n', 'locales', 'zh-CN.json')))

head('① 纯逻辑：写入 / 合并 / 关闭 / 持续')
const {
  MAX_TOASTS, dismissToast, pushToast, toastDuration,
} = await import(pathToFileURL(join(SRC, 'ui', 'toast-logic.ts')).href)

ok(MAX_TOASTS === 3, '通知上限 3', String(MAX_TOASTS))

// 写入一条持续通知
let list = []
list = pushToast(list, {
  id: 1,
  kind: 'error',
  message: '备份失败：磁盘已满',
  sticky: true,
  mergeKey: 'backup-failure',
})
ok(list.length === 1 && list[0].sticky === true, '持续通知写入成功')
ok(toastDuration('error', true) === 0, '持续通知不自动消失（时长为 0）')

// 同类合并：同一 mergeKey 只留一条，次数 +1，消息换最新
list = pushToast(list, {
  id: 2,
  kind: 'error',
  message: '备份失败：目标目录不可写',
  sticky: true,
  mergeKey: 'backup-failure',
})
ok(list.length === 1, '同类合并后仍只有 1 条', String(list.length))
ok(list[0].count === 2, '合并计数 = 2', String(list[0].count))
ok(list[0].id === 1, '合并保留原 id（计时器不丢）', String(list[0].id))
ok(list[0].message.includes('不可写'), '消息换成最新一条', list[0].message)

// 不同类不合并
list = pushToast(list, {
  id: 3,
  kind: 'error',
  message: '导出失败：空间不足',
  sticky: true,
  mergeKey: 'export-failure',
})
ok(list.length === 2, '不同 mergeKey 不合并', String(list.length))

// 手动关闭
list = dismissToast(list, 1)
ok(list.length === 1 && list[0].mergeKey === 'export-failure', '手动关闭只移除那一条')

// 没有 mergeKey 的普通通知保持原行为：最多 3 条、保留最新
let plain = []
for (let i = 1; i <= 5; i += 1) {
  plain = pushToast(plain, { id: i, kind: 'info', message: `m${i}` })
}
ok(plain.length === 3 && plain.map((t) => t.id).join(',') === '3,4,5', '普通通知仍只保留最新 3 条')

head('② 接线：关键事件都走 notifySticky，Windows 通知不重复轰炸')
const appState = read(join(SRC, 'state', 'app-state.tsx'))
ok(/notifySticky/.test(appState) && /sticky: true/.test(appState), 'notifySticky 实现 = sticky: true')
ok(/mergeKey/.test(appState), 'notifySticky 支持同类合并键')
ok(/ToastStack/.test(appState), 'ToastStack 由 AppStateProvider 渲染')
ok(/dismissNotification/.test(appState), '提供手动关闭入口')

const tasks = read(join(SRC, 'state', 'tasks.tsx'))
ok(/if \(n\.kind === 'success'\)[\s\S]{0,300}notifyToast\(message, n\.kind,/.test(tasks)
  && /\} else \{[\s\S]{0,200}notifySticky\(message, n\.kind,/.test(tasks),
  '任务失败/状态未知/下载失败走 notifySticky', '')
ok(/notifyToast\(message, n\.kind, \{[\s\S]{0,160}action[\s\S]{0,160}mergeKey/.test(tasks),
  '任务完成用普通通知（带 action / 合并键，不刷持续条）')
ok(/mergeKey: `task:/.test(tasks), '任务通知同类合并')
ok(/if \(!document\.hasFocus\(\)\)/.test(tasks) && /system\.notify/.test(tasks),
  'Windows 通知只在窗口未聚焦时发（并存不重复）')

const backup = read(join(SRC, 'StorageBackupSettings.tsx'))
ok(/notifySticky\(/.test(backup), '备份/恢复/校验失败走 notifySticky')
ok(/settings\.storage\.notify\.backupFailed/.test(backup)
  && /settings\.storage\.notify\.verificationFailed/.test(backup)
  && /settings\.storage\.backupResult\.labelPartial/.test(backup)
  && /备份失败/.test(zh.settings?.storage?.notify?.backupFailed ?? '')
  && /备份校验失败/.test(zh.settings?.storage?.notify?.verificationFailed ?? '')
  && /部分一致/.test(zh.settings?.storage?.backupResult?.labelPartial ?? ''),
  '备份失败与「部分一致」都明确提示')
ok(/notifySystem\(/.test(backup), '保留 Windows 系统通知（并存）')

const exportPanel = read(join(SRC, 'ExportPanel.tsx'))
ok(/notifySticky\(t\('exports\.notifications\.runFailed'/.test(exportPanel)
  && /导出失败/.test(zh.exports?.notifications?.runFailed ?? ''),
  '交付导出失败走 notifySticky')
ok(/if \(r\.failed > 0\)\s*\{\s*notifySticky\(\s*t\('exports\.notifications\.partialFailed'/.test(exportPanel)
  && /if \(rep\.failed > 0\)\s*\{\s*notifySticky\(\s*t\('exports\.notifications\.resumeStillFailed'/.test(exportPanel)
  && /导出部分失败/.test(zh.exports?.notifications?.partialFailed ?? '')
  && /仍有 \{\{failed\}\} 个文件失败/.test(zh.exports?.notifications?.resumeStillFailed ?? ''),
  '部分失败也产生持续通知')

const mediaLib = read(join(SRC, 'MediaLibraryPage.tsx'))
ok(/notifySticky\(t\('mediaLibrary\.notifications\.exportNotifyFailed'/.test(mediaLib)
  && /notifySticky\(t\('mediaLibrary\.notifications\.batchExportNotify'/.test(mediaLib)
  && /素材导出失败/.test(zh.mediaLibrary?.notifications?.exportNotifyFailed ?? ''),
  '素材导出失败走 notifySticky')

const shell = read(join(SRC, 'Shell.tsx'))
ok(/notifySticky\(/.test(shell), '项目路径 / 数据库异常走 notifySticky')
ok(/系统异常|app-anomaly/.test(shell), '异常通知同类合并')
ok(/document\.hasFocus\(\)/.test(shell), '异常时也只在未聚焦时发 Windows 通知')

head('③ 生命周期：切页不消失')
const app = read(join(SRC, 'App.tsx'))
const providerOrder = ['<ProjectProvider>', '<AppStateProvider>', '<TasksProvider>', '<Shell />']
let cursor = -1
let ordered = true
for (const token of providerOrder) {
  const at = app.indexOf(token, cursor + 1)
  if (at < 0) { ordered = false; break }
  cursor = at
}
ok(ordered, 'Provider 自上而下包裹 Shell（通知状态在 Shell 之上）')

// 页面不得自建 toast 栈：否则切页会跟着卸载
const pageFiles = readdirSync(SRC).filter((f) => f.endsWith('.tsx') && f !== 'main.tsx')
const ownStack = pageFiles.filter((f) => {
  const text = read(join(SRC, f))
  return /useToasts\(\)/.test(text) || /<ToastStack/.test(text)
})
ok(ownStack.length === 0, '页面不自建 toast 栈（状态只在外壳）', ownStack.join('、'))
ok(/useToasts\(\)/.test(read(join(SRC, 'ui', 'Toast.tsx'))), 'useToasts 只在 ui/Toast 内')

const toastUi = read(join(SRC, 'ui', 'Toast.tsx'))
ok(/t\.sticky && onDismiss/.test(toastUi), '持续通知显示关闭按钮')
ok(/ui-toast-count/.test(toastUi), '合并后显示次数 ×N')
ok(/dismissToast/.test(toastUi), '关闭复用纯函数 dismissToast')

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— U15-01 持续通知（写入 / 合并 / 关闭 / 切页不消失）')
