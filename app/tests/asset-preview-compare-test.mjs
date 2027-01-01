#!/usr/bin/env node
/**
 * 资产图片「预览 / 上一张下一张 / 对比 / 四列铺满」自检（问题 4/5/7/9）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/asset-preview-compare-test.mjs
 *
 * 两部分：
 *   ① 纯逻辑（`src/renderer/src/asset-preview.ts`）：预览列表、首尾循环、下标收敛、
 *      对比选择最多 2 张 / 列表变化剔除；
 *   ② 静态接线（AssetPanel.tsx / asset-panel.css）：待保存图可点、AssetPreviewModal 列表化、
 *      ←/→、对比入口与 Dialog、4 列 1fr 铺满、待保存提示。
 *
 * 不启动 Electron、不建库、不联网。
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  COMPARE_LIMIT,
  buildAssetPreviewItems,
  canStartCompare,
  clampPreviewIndex,
  pendingPreviewItem,
  pruneComparePick,
  resolvePreviewIndex,
  stepPreviewIndex,
  toggleComparePick,
  versionPreviewItem,
} from '../src/renderer/src/asset-preview.ts'

const APP = new URL('..', import.meta.url)
const read = (rel) => readFileSync(new URL(rel, APP), 'utf8')
/** 产品中文文案在语言包里；源码只保留 i18n key，不再内联中文字面量。 */
const zhCN = JSON.parse(read('src/shared/i18n/locales/zh-CN.json'))
const tr = (key) => key.split('.').reduce((obj, part) => (obj == null ? undefined : obj[part]), zhCN)
const fill = (text, vars = {}) => String(text ?? '').replace(/\{\{(\w+)\}\}/g,
  (_, name) => String(vars[name] ?? ''))

let pass = 0
const fails = []
function ok(cond, name, detail = '') {
  if (cond) {
    pass += 1
    console.log(`  ✅ ${name}${detail ? '　' + detail : ''}`)
  } else {
    fails.push(name)
    console.log(`  ❌ ${name}${detail ? '　' + detail : ''}`)
  }
}
function head(t) {
  console.log(`\n${t}`)
}

// ---------- 测试夹具（只带预览逻辑会读到的字段） ----------
function pending(over = {}) {
  return {
    resultBizId: 'RES_1',
    jobBizId: 'JOB_1',
    localPath: 'media/images/generated/r1.png',
    mediaFileBizId: 'MF_1',
    fileStatus: 'downloaded',
    createdAt: 2000,
    ...over,
  }
}
function version(over = {}) {
  return {
    bizId: 'MV_1',
    versionNo: 1,
    relPath: 'media/images/asset/a.png',
    fileName: 'a.png',
    source: 'imported',
    reviewStatus: 'candidate',
    isDefault: false,
    createdAt: 1000,
    mediaKind: 'image',
    mediaType: 'image',
    ...over,
  }
}

try {
  head('① 预览列表：待保存结果 + 已保存版本（问题 4/5）')
  const candidate = versionPreviewItem(version())
  ok(candidate.key === 'v:MV_1' && candidate.kind === 'version', '已保存版本 key/kind 正确')
  ok(candidate.versionText === '版本001', '版本号显示 版本001', candidate.versionText)
  ok(candidate.sourceText === '导入', '来源显示「导入」', candidate.sourceText)
  ok(candidate.canAdopt === true && candidate.canSetDefault === false,
    '候选：可采用、不能设默认')

  const adopted = versionPreviewItem(version({
    bizId: 'MV_2', versionNo: 2, reviewStatus: 'adopted', isDefault: false,
  }))
  ok(adopted.canAdopt === false && adopted.canSetDefault === true,
    '已采用非默认：不能重复采用、可设默认')

  const def = versionPreviewItem(version({
    bizId: 'MV_3', versionNo: 3, reviewStatus: 'adopted', isDefault: true,
  }))
  ok(def.isDefault === true && def.canSetDefault === false, '当前默认：isDefault=true、不可再设默认')

  const p = pendingPreviewItem(pending())
  ok(p.key === 'p:RES_1' && p.kind === 'pending', '待保存结果 key/kind 正确')
  ok(p.fileName === 'r1.png', '待保存文件名取落盘路径', p.fileName)
  ok(p.versionText === '未保存' && p.sourceText === '生成结果（待保存）',
    '待保存显示「未保存 / 生成结果（待保存）」', `${p.versionText} / ${p.sourceText}`)
  ok(p.canAdopt === false && p.canSetDefault === false && p.isDefault === false,
    '待保存结果不能采用、不能设默认、无默认标记')
  ok(p.jobBizId === 'JOB_1' && p.createdAt === 2000, '待保存带任务号与生成时间')

  const noPath = pendingPreviewItem(pending({ resultBizId: 'RES_NOPATH', localPath: null }))
  ok(noPath.relPath === '' && noPath.fileName === 'RES_NOPATH',
    '旧数据 localPath=null 时文件名回退到 resultBizId', noPath.fileName)

  const items = buildAssetPreviewItems(
    [pending(), pending({ resultBizId: 'RES_2', localPath: 'media/images/generated/r2.png', createdAt: 3000 })],
    [version(), version({ bizId: 'MV_2', versionNo: 2, reviewStatus: 'adopted', isDefault: true })],
  )
  ok(items.length === 4, '列表 = 待保存 2 + 已保存 2', String(items.length))
  ok(items.slice(0, 2).every((x) => x.kind === 'pending')
    && items.slice(2).every((x) => x.kind === 'version'),
  '顺序与中栏一致：待保存区在前、版本网格在后')
  ok(items[2]?.key === 'v:MV_1' && items[3]?.key === 'v:MV_2', '版本顺序保持传入顺序')

  head('② 上一张 / 下一张：首尾循环（问题 5）')
  ok(stepPreviewIndex(0, 4, 1) === 1, '下一张 0 → 1')
  ok(stepPreviewIndex(3, 4, 1) === 0, '末尾下一张循环到第一张')
  ok(stepPreviewIndex(0, 4, -1) === 3, '首张上一张循环到最后一张')
  ok(stepPreviewIndex(1, 4, 3) === 0, '多步 +3 也循环', String(stepPreviewIndex(1, 4, 3)))
  ok(stepPreviewIndex(0, 1, 1) === 0 && stepPreviewIndex(0, 0, 1) === 0,
    '单张 / 空列表不会越界')

  head('③ 列表变化：索引安全收敛（问题 5）')
  const list = [versionPreviewItem(version()), versionPreviewItem(version({ bizId: 'MV_2', versionNo: 2 }))]
  ok(resolvePreviewIndex(list, 'v:MV_2', 0) === 1, 'key 还在 → 用它的新下标')
  ok(resolvePreviewIndex(list, 'v:GONE', 99) === 1, 'key 不在 → 旧下标夹到末尾，不越界')
  ok(resolvePreviewIndex(list, 'v:GONE', -5) === 0, '旧下标为负 → 收敛到 0')
  ok(resolvePreviewIndex([], 'v:X', 2) === -1, '空列表 → -1（调用方关弹窗）')
  ok(clampPreviewIndex(Number.NaN, 3) === 0 && clampPreviewIndex(0, 0) === 0,
    '非法 / 空列表下标收敛到 0')

  head('④ 对比选择：至少 2 张、最多 2 张（问题 7）')
  ok(COMPARE_LIMIT === 2, '对比上限固定 2 张')
  let picks = []
  picks = toggleComparePick(picks, 'v:A')
  ok(picks.length === 1 && !canStartCompare(picks), '只选 1 张不能开始对比')
  picks = toggleComparePick(picks, 'p:B')
  ok(picks.length === 2 && canStartCompare(picks), '选满 2 张可以开始对比')
  const atMax = toggleComparePick(picks, 'v:C')
  ok(atMax.length === 2 && !atMax.includes('v:C') && atMax !== picks,
    '第 3 张被拒绝（仍 2 张，返回新数组但不追加）')
  const removed = toggleComparePick(picks, 'v:A')
  ok(removed.length === 1 && !removed.includes('v:A'), '再点已选图片 = 取消选择')

  ok(pruneComparePick(['v:A', 'v:B', 'p:C'], ['v:A', 'v:B']).join(',') === 'v:A,v:B',
    '列表变化后剔除已删除 / 已保存后消失的项')
  ok(canStartCompare(['v:A']) === false && canStartCompare([]) === false,
    '不足 2 张时明确不可开始')

  head('⑤ 静态接线：待保存图可点 + 预览列表化（问题 4/5）')
  const panel = read('src/renderer/src/AssetPanel.tsx')
  const css = read('src/renderer/src/asset-panel.css')

  const pendingBlock = panel.slice(
    panel.indexOf('className="asset-pending-list"'),
    panel.indexOf('className="asset-view-bar"'),
  )
  ok(pendingBlock.length > 0, '找到待保存区块')
  ok(pendingBlock.includes('<button') && pendingBlock.includes('className="asset-img-preview"')
    && pendingBlock.includes('openPreview(previewKey)'),
  '待保存缩略图改成可点击按钮并打开同一预览')
  ok(pendingBlock.includes('pendingPreviewKey(p.resultBizId)'), '待保存预览 key 稳定（resultBizId）')
  ok(pendingBlock.includes('asset-img-check') && pendingBlock.includes('toggleCompare(previewKey)'),
    '待保存卡片也能加入对比（不参与采用 / 默认）')

  const previewStart = panel.indexOf('function AssetPreviewModal(')
  const previewEnd = panel.indexOf('function ComparePane(')
  const previewSrc = previewStart > -1 && previewEnd > previewStart
    ? panel.slice(previewStart, previewEnd)
    : ''
  ok(previewSrc.length > 0, '找到 AssetPreviewModal（复用同一个组件）')
  ok(previewSrc.includes('items: AssetPreviewItem[]') && previewSrc.includes('index: number'),
    'AssetPreviewModal 接收可预览图片列表 + 当前下标')
  ok(previewSrc.includes("t('assets.preview.index'") && previewSrc.includes('index: index + 1')
    && previewSrc.includes('total: items.length')
    && fill(tr('assets.preview.index'), { index: 1, total: 4 }) === '第 1 / 4 张',
  '显示 index / total')
  ok(previewSrc.includes("t('assets.preview.prev')") && previewSrc.includes("t('assets.preview.next')")
    && tr('assets.preview.prev') === '上一张' && tr('assets.preview.next') === '下一张',
  '有上一张 / 下一张按钮')
  ok(previewSrc.includes("e.key !== 'ArrowLeft'") && previewSrc.includes("e.key !== 'ArrowRight'"),
    '键盘 ← / → 切换')
  ok(previewSrc.includes('stepPreviewIndex(index, items.length, 1)')
    && previewSrc.includes('stepPreviewIndex(index, items.length, -1)'),
  '切换走首尾循环 helper（不写越界下标）')
  ok(previewSrc.includes('setZoom(\'fit\')') && /\[item\?\.key\]/.test(previewSrc),
    '切换后缩放复位')
  ok(previewSrc.includes('item.fileName') && previewSrc.includes('previewVersionText(item)')
    && previewSrc.includes('previewSourceText(item)') && previewSrc.includes('item.isDefault'),
  '切换后文件名 / 版本 / 来源 / 默认标记都来自当前 item')
  ok(previewSrc.includes("t('assets.preview.unsavedNote')")
    && String(tr('assets.preview.unsavedNote')).includes('未保存，保存后才能采用'),
  '待保存预览提示「未保存，保存后才能采用」')
  ok(!previewSrc.includes('runAdopt') && !previewSrc.includes('doSetDefault')
    && !previewSrc.includes('media.saveResult'),
  '预览本身不提供采用 / 默认 / 保存入口（R-026 显式保存不变）')
  ok(panel.includes('items={previewItems}') && panel.includes('index={previewIndex}')
    && panel.includes('onIndexChange={changePreviewIndex}') && panel.includes('onCompare={startCompareFromPreview}'),
  '面板把预览列表 / 下标 / 切换 / 对比入口传给同一弹窗')
  ok(panel.includes('resolvePreviewIndex(previewItems, dialog.key, dialog.index)')
    && panel.includes('clampPreviewIndex(dialog.index, previewItems.length)')
    && panel.includes('if (previewItems.length === 0)'),
  '列表变化时按 key 找、找不到夹取、空列表关闭（安全收敛）')

  head('⑥ 静态接线：图片对比（问题 7）')
  ok(panel.includes('const [compareMode, setCompareMode]')
    && panel.includes('const [comparePick, setComparePick]'),
  '独立的对比模式 / 选择状态（不与批量采用的 checked 混用）')
  ok(panel.includes('COMPARE_LIMIT')
      && panel.includes("t('assets.compare.needMore'")
      && panel.includes("t('assets.compare.needTwoTitle'")
      && panel.includes("t('assets.compare.barHint'")
      && panel.includes("t('assets.compare.addTitle'")
      && String(tr('assets.compare.barHint')).includes('至少')
      && String(tr('assets.compare.barHint')).includes('最多'),
    '下限 / 上限提示')
    ok(panel.includes("t('assets.compare.startWithCount'") && panel.includes("t('assets.compare.start')")
      && panel.includes("t('assets.compare.exit')"),
      '有开始对比 / 退出对比入口')
    const titleActionsIdx = panel.indexOf('className="asset-title-actions"')
    const genActionIdx = panel.indexOf("t('assets.actions.generateImage')", titleActionsIdx)
    const importActionIdx = panel.indexOf("t('assets.actions.importImages')", titleActionsIdx)
    const startCompareIdx = Math.min(
      ...["t('assets.compare.startWithCount'", "t('assets.compare.start')"]
        .map((needle) => panel.indexOf(needle, titleActionsIdx))
        .filter((idx) => idx >= 0),
    )
    const exitCompareIdx = panel.indexOf("t('assets.compare.exit')", titleActionsIdx)
    ok(titleActionsIdx > -1 && startCompareIdx > titleActionsIdx && exitCompareIdx > startCompareIdx,
      '开始对比位于资产名后、退出对比按钮前（仅对比模式显示）')
    ok(genActionIdx > titleActionsIdx && genActionIdx < importActionIdx
      && importActionIdx < startCompareIdx,
    '对比模式按钮顺序：生成图片 → 导入图片 → 开始对比 → 退出对比')
    const compareBarStart = panel.indexOf('className="asset-compare-bar"')
    const compareBarEnd = panel.indexOf('</section>', compareBarStart)
    const compareBarSrc = compareBarStart > -1 && compareBarEnd > compareBarStart
      ? panel.slice(compareBarStart, compareBarEnd)
      : ''
    ok(compareBarSrc.length > 0 && !compareBarSrc.includes('assets.compare.start')
      && !compareBarSrc.includes('assets.compare.exit') && !compareBarSrc.includes('row-actions'),
    '对比选择提示条不再放开始 / 退出按钮（避免与资产头按钮重复）')
    ok(panel.includes("setDialog({ kind: 'compare'"), '对比视图走 DialogState（同一 Dialog 体系）')
  ok(panel.includes('<AssetCompareDialog items={comparePair}'), '对比弹窗组件')
  ok(panel.includes("t('assets.compare.dialogTitle')") && panel.includes("t('assets.compare.dialogNote')")
    && String(tr('assets.compare.dialogNote')).includes('左右并排对比'),
    '对比 Dialog 标题与说明')
  ok(panel.includes('item.fileName') && panel.includes('previewVersionText(item)')
    && panel.includes('previewSourceText(item)'),
  '对比两侧各自显示文件名 / 版本 / 来源')
  ok(panel.includes("t('assets.compare.dialogNote')")
    && String(tr('assets.compare.dialogNote')).includes('待保存结果只能查看，不能采用或设为默认'),
  '对比里明确待保存不参与采用 / 默认')
  const compareStart = panel.indexOf('function AssetCompareDialog(')
  const compareSrc = compareStart > -1 ? panel.slice(compareStart) : ''
    ok(compareSrc.length > 0 && !compareSrc.includes('runAdopt') && !compareSrc.includes('doSetDefault'),
      '对比弹窗没有采用 / 设为默认按钮')
    const paneStart = panel.indexOf('function ComparePane(')
    const paneSrc = paneStart > -1 && compareStart > paneStart
      ? panel.slice(paneStart, compareStart)
      : ''
    ok(paneSrc.length > 0
      && paneSrc.includes("window.api.query('workbench.imageParams'")
      && paneSrc.includes("window.api.query('job.get'")
      && paneSrc.includes('request?.prompt'),
    '对比两侧按版本任务 / 待保存结果任务读取实际发送的提示词')
    ok(paneSrc.includes("t('assets.compare.promptLabel')") && paneSrc.includes('asset-compare-prompt-text')
      && paneSrc.includes("t('assets.compare.promptImported')")
      && paneSrc.includes("t('assets.compare.promptMissing')")
      && tr('assets.compare.promptLabel') === '生成提示词（实际发送）'
      && tr('assets.compare.promptImported') === '导入图片，没有生成提示词'
      && tr('assets.compare.promptMissing') === '未记录生成提示词',
    '对比底部显示提示词；导入图 / 旧任务没有提示词时有明确说明')
    ok(paneSrc.includes("addEventListener('wheel'") && paneSrc.includes("{ passive: false }")
      && paneSrc.includes('e.preventDefault()') && paneSrc.includes('deltaY'),
    '对比图片支持滚轮缩放（非被动监听，缩放时不联动滚动）')
    ok(paneSrc.includes("maxHeight: 'none'") && paneSrc.includes("maxWidth: 'none'"),
      '放大同时解除宽度和高度上限：竖图可放大、横图高度也会溢出（上下拖动的前提）')
    ok(/\.asset-compare-stage\.zoomed img\s*\{[\s\S]*?flex:\s*0 0 auto[\s\S]*?margin:\s*auto/s.test(css),
      '放大图不被 flex 压缩；未溢出方向保持居中，溢出方向可滚动')
    ok(paneSrc.includes('useLayoutEffect') && paneSrc.includes('zoomAnchorRef')
      && paneSrc.includes('stage.scrollLeft = Math.max') && paneSrc.includes('stage.scrollTop = Math.max'),
    '缩放前记录光标锚点、绘制前恢复滚动，放大时不跳到左上角')
    ok(paneSrc.includes('asset-compare-stage${zoom ===') && paneSrc.includes('setPointerCapture')
      && paneSrc.includes('stage.scrollLeft') && paneSrc.includes('stage.scrollTop')
      && paneSrc.includes("onPointerMove"),
    '放大后按住左键拖动平移（指针捕获 + 滚动舞台）')
    ok(paneSrc.includes("t('assets.preview.fit')") && paneSrc.includes("t('assets.preview.zoomIn')")
      && paneSrc.includes("t('assets.preview.zoomOut')") && paneSrc.includes("t('assets.compare.zoomHint')")
      && tr('assets.preview.fit') === '适应窗口' && tr('assets.preview.zoomIn') === '放大'
      && tr('assets.preview.zoomOut') === '缩小'
      && tr('assets.compare.zoomHint') === '滚轮缩放 · 放大后拖动平移'
      && paneSrc.includes('zoomBy('),
    '对比有适应窗口 / 放大 / 缩小按钮与操作提示')
    ok(/\.asset-compare-stage\s*\{[\s\S]*?overflow:\s*auto/s.test(css)
      && /\.asset-compare-stage\.zoomed\s*\{[\s\S]*?cursor:\s*grab/s.test(css)
      && /\.asset-compare-prompt-text\s*\{[\s\S]*?white-space:\s*pre-wrap/s.test(css),
    '对比舞台可滚动、放大后抓手光标、提示词保留换行且可滚动')
    ok(panel.includes('onCompare={startCompareFromPreview}') && panel.includes('startCompareFromPreview'),
      '预览内「对比」入口接线')
  ok(panel.includes('{isCandidate && !compareMode && ('),
    '对比模式隐藏批量采用勾选框，避免与采用冲突')
  ok(panel.includes('!compareMode && selectedCandidates.length > 0'),
    '对比模式隐藏批量采用按钮')

  head('⑦ 四列铺满（问题 9）')
  ok(panel.includes('repeat(${cols}, minmax(0, 1fr))'),
    '网格列宽用 1fr 等分铺满')
  ok(!panel.includes('minmax(0, 200px)'),
    '不再把每列卡在 200px（右侧空白的根因）')
  ok(/\.asset-img-grid\s*\{[^}]*display:\s*grid/s.test(css), '网格仍是 CSS Grid（保持现有列数断点）')
  ok(/\.asset-img-preview img\s*\{[^}]*object-fit:\s*cover/s.test(css),
    '缩略图 object-fit: cover（不拉伸变形）')
  ok(/\.asset-img-preview\s*\{[^}]*aspect-ratio:\s*1 \/ 1/s.test(css),
    '卡片预览保持 1:1')
  ok(/minmax\(0,\s*1fr\)/.test(panel), '列轨道允许压缩（窄屏不溢出）')

  head('⑧ 不破坏既有保存 / 采用 / 删除逻辑')
  ok(panel.includes("window.api.cmd('media.saveResult'"), '保存仍走 media.saveResult')
  ok(panel.includes('savePendingResult') && panel.includes("t('assets.pending.saveOne')")
    && tr('assets.pending.saveOne') === '保存为候选',
    '待保存卡片仍有「保存为候选」')
  ok(panel.includes("setDialog({ kind: 'delete', version: v })")
    && panel.includes("setDialog({ kind: 'batch', ids: selectedCandidates })"),
  '删除 / 批量采用入口仍在')
  ok(panel.includes("t('assets.actions.batchAdopt', { count: selectedCandidates.length })")
    && fill(tr('assets.actions.batchAdopt'), { count: 3 }) === '批量采用（3）',
    '批量采用按钮文案未变')
  const toggleCompareStart = panel.indexOf('function toggleCompare(')
  const toggleCompareEnd = panel.indexOf('function startCompare(', toggleCompareStart)
  const toggleCompareSrc = toggleCompareStart > -1 && toggleCompareEnd > toggleCompareStart
    ? panel.slice(toggleCompareStart, toggleCompareEnd)
    : ''
  ok(toggleCompareSrc.length > 0 && !toggleCompareSrc.includes('media.saveResult')
    && !toggleCompareSrc.includes('runAdopt') && !toggleCompareSrc.includes('doSetDefault'),
  '对比选择不会顺手保存 / 采用（R-026 不变）')
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— 资产图片：待保存可预览、上一张/下一张、图片对比、四列铺满')
