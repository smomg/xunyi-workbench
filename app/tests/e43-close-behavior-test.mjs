#!/usr/bin/env node
/**
 * E-43 自检：关闭行为（R-024）—— 退出 / 退出前提示 / 最小化到托盘。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/e43-close-behavior-test.mjs
 *
 * 断言：
 *   · 设置新增 closeAction='tray'，可写入 / 读回，非法旧值回落 prompt；
 *   · 关闭行为是纯函数：tray 隐藏窗口、prompt 弹确认、quit 直接退；
 *   · main 有 Tray / 托盘菜单（显示主窗口 / 退出）/ 双击恢复 / 退出时销毁；
 *   · tray 关闭只 hide，不删任务表；窗口隐藏后任务轮询继续（静态断言）。
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  defaultSettings,
  readAppSettings,
  writeAppSettings,
} from '../src/main/settings/app-settings.ts'
import { shouldConfirmClose, shouldHideToTray } from '../src/main/window-state.ts'

let pass = 0
const fails = []
function ok(cond, name, detail = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? '　' + detail : ''}`) }
  else { fails.push(name); console.log(`  ❌ ${name}${detail ? '　' + detail : ''}`) }
}
function head(t) { console.log(`\n${t}`) }
const read = (rel) => readFileSync(join(process.cwd(), rel), 'utf8')

const TS = new Date().toISOString().replace(/[:.]/g, '-')
const DIR = join(process.cwd(), '.cache', `e43-${TS}`)
mkdirSync(DIR, { recursive: true })

try {
  // ------------------------------------------------------------
  head('① 设置：closeAction 支持 tray，读回归一化')
  ok(defaultSettings().closeAction === 'prompt', '默认仍是退出前提示')
  const saved = writeAppSettings({ ...defaultSettings(), closeAction: 'tray' }, DIR)
  ok(saved.closeAction === 'tray', '写入 tray 成功')
  ok(readAppSettings(DIR).closeAction === 'tray', '读回 tray 成功')
  writeFileSync(join(DIR, 'app-settings.json'), JSON.stringify({ version: 1, closeAction: 'weird' }), 'utf8')
  ok(readAppSettings(DIR).closeAction === 'prompt', '非法值回落 prompt（不存假配置）')
  writeFileSync(join(DIR, 'app-settings.json'), JSON.stringify({ version: 1, closeAction: 'quit' }), 'utf8')
  ok(readAppSettings(DIR).closeAction === 'quit', 'quit 仍可读回')

  // ------------------------------------------------------------
  head('② 关闭行为纯函数')
  ok(shouldHideToTray('tray', false) === true, 'tray + 非退出 → 隐藏到托盘')
  ok(shouldHideToTray('tray', true) === false, 'tray + 正在退出 → 不隐藏（真退出）')
  ok(shouldHideToTray('prompt', false) === false, 'prompt 不隐藏到托盘')
  ok(shouldHideToTray('quit', false) === false, 'quit 不隐藏到托盘')
  ok(shouldConfirmClose('prompt', false) === true, 'prompt 关闭 → 弹确认')
  ok(shouldConfirmClose('tray', false) === false, 'tray 关闭 → 不弹确认')
  ok(shouldConfirmClose('quit', false) === false, 'quit 关闭 → 不弹确认')
  ok(shouldConfirmClose('prompt', true) === false, '正在退出时不再弹确认（防死循环）')

  // ------------------------------------------------------------
  head('③ main：Tray / 恢复 / 退出菜单 / 销毁')
  const main = read('src/main/index.ts')
  const zh = JSON.parse(read('src/shared/i18n/locales/zh-CN.json'))
  ok(/import\s*\{[^}]*\bTray\b[^}]*\}\s*from\s*'electron'/.test(main), 'main 引入 Tray')
  ok(/nativeImage\.createFromDataURL/.test(main), '托盘图标内嵌 data URL（不依赖外部资源路径）')
  ok(/function ensureTray\(/.test(main), '有 ensureTray()')
  ok(/tray\.setContextMenu\(/.test(main)
    && /label:\s*mainI18n\.t\('main\.showMainWindow'\)/.test(main)
    && zh.main?.showMainWindow === '显示主窗口',
    '托盘菜单有「显示主窗口」', 'key main.showMainWindow → zh 显示主窗口')
  ok(/label:\s*mainI18n\.t\('main\.quit'\)/.test(main)
    && zh.main?.quit === '退出',
    '托盘菜单有「退出」', 'key main.quit → zh 退出')
  ok(/tray\.on\('double-click'/.test(main), '双击托盘恢复窗口')
  ok(/destroyTray\(\)/.test(main), '退出时销毁托盘')
  ok(/shouldHideToTray\(action, quitting\)/.test(main) && /win\.hide\(\)/.test(main),
    'tray 分支只 hide 窗口（不 close / 不 quit）')
  ok(/tray\.setToolTip\(mainI18n\.t\('main\.trayTooltip'\)\)/.test(main)
    && /任务在后台继续运行/.test(zh.main?.trayTooltip ?? ''),
    'tray 工具提示明确任务在后台继续', 'key main.trayTooltip → zh 任务在后台继续运行')
  ok(!/DELETE\s+FROM\s+doc_job/i.test(main), '关闭/托盘路径不删除任务表')
  const trayBranchStart = main.indexOf('if (shouldHideToTray(action, quitting))')
  const trayBranchEnd = main.indexOf('if (!shouldConfirmClose(action, quitting))')
  const trayBranch = trayBranchStart >= 0 && trayBranchEnd > trayBranchStart
    ? main.slice(trayBranchStart, trayBranchEnd)
    : ''
  ok(trayBranch.length > 0 && !/app\.quit\(\)/.test(trayBranch), 'tray 分支不退出应用（只隐藏）')

  // ------------------------------------------------------------
  head('④ 设置界面：出现「最小化到托盘」')
  const general = read('src/renderer/src/GeneralSettings.tsx')
    ok(/CLOSE_LABEL_KEYS/.test(general), '关闭行为选项使用语言 key')
    ok(/"closeTray":\s*"最小化到托盘"/.test(read('src/shared/i18n/locales/zh-CN.json')),
      '中文语言包有「最小化到托盘」')
  ok(/value:\s*'tray'/.test(general), '关闭行为下拉提供 tray')
  ok(!/最小化到托盘 V1\.0 明确不实现/.test(general), '删除「托盘 V1.0 不实现」说明')
  const settingsApi = read('src/main/api/settings.ts')
  ok(/patch\.closeAction !== 'tray'/.test(settingsApi), 'settings.save 接受 tray')
  const contract = read('src/shared/ipc-contract.ts')
  ok(/export type CloseActionView = 'prompt' \| 'quit' \| 'tray'/.test(contract), '契约 CloseActionView 含 tray')
} catch (err) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', err)
} finally {
  rmSync(DIR, { recursive: true, force: true })
}

console.log('\n' + (fails.length === 0 ? '✅ PASS' : '❌ FAIL') + ` —— 通过 ${pass} / 失败 ${fails.length}`)
if (fails.length > 0) {
  for (const f of fails) console.log('  - ' + f)
  process.exit(1)
}
