#!/usr/bin/env node
/**
 * A-01 面板宽度与布局持久化验收。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/a01-layout-persistence-test.mjs
 *
 * 覆盖：
 *   ① 纯逻辑：min/max 夹取、拖动增量（左右方向）、坏值不炸
 *   ② 持久化：拖动后写入 localStorage（内存实现）、重读同一值、按页面分键互不影响
 *   ③ 恢复默认：清键后回到规格默认值；窄屏用紧凑默认宽度，且不越界
 *   ④ 接线：资料管理 / 资产工作台 / 分镜工作台都用通用分隔线与恢复默认入口，
 *      资料三栏不再写死宽度，窄屏媒体查询接管列宽
 */

import { readFileSync } from 'node:fs'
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

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: (k) => { map.delete(k) },
    keys: () => [...map.keys()],
  }
}

head('① 纯逻辑：夹取 / 拖动方向 / 坏值')
const {
  clampPanelWidth,
  parsePanelWidth,
  readPanelWidth,
  savePanelWidth,
  readPanelBool,
  savePanelBool,
  clearPanelKey,
  defaultPanelWidth,
  resizePanelWidth,
} = await import(pathToFileURL(join(SRC, 'ui', 'layout-logic.ts')).href)

const DETAIL = { min: 300, max: 480, def: 360 }
ok(clampPanelWidth(360, DETAIL) === 360, '范围内保持原值')
ok(clampPanelWidth(100, DETAIL) === 300, '低于最小宽 → 最小宽', String(clampPanelWidth(100, DETAIL)))
ok(clampPanelWidth(9999, DETAIL) === 480, '超过最大宽 → 最大宽', String(clampPanelWidth(9999, DETAIL)))
ok(clampPanelWidth(Number.NaN, DETAIL) === 360, 'NaN → 默认值（不产生 0 宽面板）')
ok(parsePanelWidth(null, DETAIL) === null, '没存过 = null')
ok(parsePanelWidth('abc', DETAIL) === null, '坏值 = null')
ok(parsePanelWidth('420', DETAIL) === 420, '正常存值解析')

ok(resizePanelWidth(360, 40, DETAIL) === 400, '左栏向右拖 +40')
ok(resizePanelWidth(360, -40, DETAIL, { invert: true }) === 400, '右栏向左拖 +40（方向反转）')
ok(resizePanelWidth(360, 500, DETAIL) === 480, '拖动也受最大宽约束')
ok(resizePanelWidth(360, 500, DETAIL, { maxTotal: 400 }) === 400, '窗口剩余空间不足时额外压上限')

head('② 持久化：拖动后写入、重读一致、按页面分键')
const storage = memoryStorage()
ok(readPanelWidth(storage, 'wb.ui05.detail', DETAIL) === 360, '首次读取 = 默认 360')

// 模拟拖动结束后的保存
savePanelWidth(storage, 'wb.ui05.detail', 420, DETAIL)
ok(storage.getItem('wb.ui05.detail') === '420', '拖动后写入 localStorage', storage.getItem('wb.ui05.detail'))
ok(readPanelWidth(storage, 'wb.ui05.detail', DETAIL) === 420, '刷新后读回同一宽度')

savePanelWidth(storage, 'wb.ui05.detail', 9999, DETAIL)
ok(readPanelWidth(storage, 'wb.ui05.detail', DETAIL) === 480, '越界存值再读仍夹在最大宽')

// 按页面分键：资料 / 资产 / 分镜互不影响
savePanelWidth(storage, 'wb.ui06.left', 280, { min: 220, max: 420, def: 320 })
ok(readPanelWidth(storage, 'wb.ui05.detail', DETAIL) === 480, '资产页写入不影响资料页')
ok(readPanelWidth(storage, 'wb.ui06.left', { min: 220, max: 420, def: 320 }) === 280, '资产页读回自己的宽度')
ok(storage.keys().length === 2, '两个页面各存各的键', storage.keys().join(','))

head('③ 恢复默认 / 折叠记忆 / 窄屏默认')
clearPanelKey(storage, 'wb.ui05.detail')
ok(storage.getItem('wb.ui05.detail') === null, '恢复默认 = 删除本页键')
ok(readPanelWidth(storage, 'wb.ui05.detail', DETAIL) === 360, '删键后回到规格默认值')

savePanelBool(storage, 'wb.ui05.detailOpen', false)
ok(readPanelBool(storage, 'wb.ui05.detailOpen', true) === false, '折叠状态可持久化')
storage.setItem('wb.ui05.detailOpen', 'weird')
ok(readPanelBool(storage, 'wb.ui05.detailOpen', true) === true, '坏折叠值 → 回退默认')

const LEFT = { min: 200, max: 280, def: 220 }
ok(defaultPanelWidth(LEFT, false) === 220, '宽屏默认 220')
ok(defaultPanelWidth(LEFT, true, 200) === 200, '窄屏紧凑默认 200')
ok(defaultPanelWidth(LEFT, true, 10) === 200, '紧凑默认低于最小宽 → 夹到 200（窄屏不炸）')

head('④ 接线：三页都接通用分隔线 + 恢复默认布局')
const resizable = read(join(SRC, 'ui', 'ResizablePanel.tsx'))
ok(/role="separator"/.test(resizable), '分隔线带 role=separator')
ok(/onPointerDown/.test(resizable) && /pointermove/.test(resizable), '拖动事件接线')
ok(/clampPanelWidth|resizePanelWidth/.test(resizable), '拖动复用统一夹取逻辑')
ok(/ui-panel-resizing/.test(resizable), '拖动时锁光标')

const docPanel = read(join(SRC, 'DocPanel.tsx'))
ok(/PanelSplitter/.test(docPanel), '资料管理使用 PanelSplitter')
ok(/wb\.ui05\.left/.test(docPanel) && /wb\.ui05\.detail/.test(docPanel), '资料管理按页面保存宽度')
ok(/恢复默认布局/.test(docPanel), '资料管理有「恢复默认布局」')
ok(/savePanelWidth\(localStorage/.test(docPanel), '拖动后写持久化')
ok(/readPanelWidth\(\s*localStorage/.test(docPanel), '启动时读持久化')

const assetPanel = read(join(SRC, 'AssetPanel.tsx'))
ok(/PanelSplitter/.test(assetPanel), '资产工作台复用 PanelSplitter')
ok(/wb\.ui06\.left/.test(assetPanel) && /wb\.ui06\.right/.test(assetPanel), '资产工作台按页面保存宽度')
  ok(!/恢复默认布局/.test(assetPanel), '资产工作台已移除「恢复默认布局」')

  const workbench = read(join(SRC, 'WorkbenchPanel.tsx'))
  ok(/WB_LEFT_SPEC/.test(workbench) && /WB_RIGHT_SPEC/.test(workbench), '分镜工作台有 min/max 规格')
  ok(/clampPanelWidth/.test(workbench), '分镜工作台拖动复用统一夹取')
  ok(!/恢复默认布局/.test(workbench), '分镜工作台已按要求移除「恢复默认布局」入口')
  ok(/const WB_LEFT_SPEC: PanelSpec = \{ min: 220, max: 420, def: 320 \}/.test(workbench)
    && /const WB_LEFT_WIDTH_KEY = 'wb\.ui06\.left'/.test(workbench)
    && /readPanelWidth\(\s*localStorage,\s*WB_LEFT_WIDTH_KEY/.test(workbench)
    && /savePanelWidth\(localStorage, WB_LEFT_WIDTH_KEY/.test(workbench),
    '分镜左栏与资产工作台共用 220–420/320 规格和 wb.ui06.left 宽度键（切页宽度一致）')

const docCss = read(join(SRC, 'doc-panel.css'))
ok(/--doc-left-width/.test(docCss) && /--doc-detail-width/.test(docCss), '资料三栏宽度来自 CSS 变量')
ok(!/grid-template-columns:\s*220px\s+minmax/.test(docCss), '资料三栏不再写死 220px 列宽')
ok(/@media \(max-width: 1359px\)/.test(docCss) && /\.ui-splitter \{ display: none/.test(docCss),
  '窄屏隐藏分隔线，列宽交给 clamp（窄屏不炸）')

const uiCss = read(join(SRC, 'ui', 'ui.css'))
ok(/\.ui-splitter/.test(uiCss) && /cursor: col-resize/.test(uiCss), '通用分隔线样式在 ui.css')

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— A-01 面板宽度与布局持久化（拖动 / min-max / 按页面保存 / 恢复默认 / 窄屏）')
