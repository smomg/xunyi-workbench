#!/usr/bin/env node
/**
 * 资产工作台第二批：批量提示词覆盖 + 详情分区。
 * 静态断言，确保 UI 覆盖入口、后端覆盖参数与详情分区没有断开。
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')
const zh = JSON.parse(read('src/shared/i18n/locales/zh-CN.json'))
let passed = 0
let failed = 0
function ok(cond, name) {
  if (cond) { passed++; console.log(`  ✅ ${name}`) }
  else { failed++; console.log(`  ❌ ${name}`) }
}

const panel = read('src/renderer/src/AssetPanel.tsx')
ok(panel.includes('batchPromptEdits') && !panel.includes('batchPromptModes'),
  '批量提示词默认展开可直接修改，不再有自定义/自动切换')
ok(!panel.includes('自定义提示词') && !panel.includes('恢复自动')
  && !JSON.stringify(zh.assets.batch).includes('自定义提示词')
  && !JSON.stringify(zh.assets.batch).includes('恢复自动'),
  '不再出现自定义/自动切换入口')
ok(panel.includes("t('assets.batch.previewLabel')") && panel.includes('buildViewPrompt')
  && zh.assets.batch.previewLabel === '最终提示词预览',
  '自定义提示词显示最终视图预览')
ok(panel.includes("promptSource: 'manual'"),
  '自定义覆盖按 manual 来源提交')
ok(panel.includes("t('assets.batch.promptLabel')")
  && zh.assets.batch.promptLabel === '提示词（含当前视图模板，可直接修改）',
  '编辑区提示词与单独生成一致，含当前视图模板')
  ok(panel.includes('const batchFocusAutoBase') &&
    panel.includes('const batchFocusAutoPrompt') &&
    panel.includes('basePrompt: batchFocusAutoBase') &&
    panel.includes('basePrompt: batchFocusPrompt'),
    '批量自动带出与最终预览都经过 buildViewPrompt')
  ok(panel.includes('detailError: string | null') &&
    panel.includes("t('assets.notices.batchDetailFailed'") &&
    zh.assets.notices.batchDetailFailed.includes('以下资产资料读取失败') &&
    panel.includes('for (let attempt = 0; attempt < 2; attempt += 1)'),
    '批量资产详情读取失败会重试并显式报错，不再静默使用短兜底')
  ok(panel.includes("batchFocusInfo && !batchFocusInfo.detailError") &&
    panel.includes("const failedDetails = picked.filter"),
    '详情未就绪或失败时不显示/提交自动短提示词')
ok(panel.includes('asset-batch-workspace') && panel.includes('batchFocusKey'),
  '批量生成使用中间工作区而不是弹窗')
ok(panel.includes("t('assets.batch.generateTasks', { count: batchTotalCount })")
  && zh.assets.batch.generateTasks === '生成 {{count}} 个任务'
  && !panel.includes('asset-batch-foot'),
  '取消/生成按钮移到顶部操作区，移除底部栏')
ok(!panel.includes('openGenFromBatch'), '已移除批量工作区的生成图片按钮逻辑')
ok(panel.includes('batchRefs') && panel.includes('referenceImages: refs.map'),
  '批量支持逐资产参考图并随 item 提交')

const backend = read('src/main/workbench/asset-gen.ts')
ok(backend.includes('resolveAssetPrompt(') && backend.includes('viewKind,'),
  '后端解析保留目标视图模板')
ok(backend.includes('item.referenceImages'), '后端按资产读取 referenceImages')

const contract = read('src/shared/ipc-contract.ts')
ok(contract.includes('AssetBatchGenerateItem') && contract.includes('referenceImages?: {'),
  '批量契约包含 referenceImages')
const api = read('src/main/api/assetGen.ts')
ok(api.includes('referenceImages: req.referenceImages'), '批量 API 透传 referenceImages')

const css = read('src/renderer/src/asset-panel.css')
ok(css.includes('asset-batch-prompt-editor') && css.includes('asset-batch-preview'),
  '批量提示词编辑/预览有布局样式')
ok(css.includes('grid-template-columns: 120px 120px') &&
  css.includes('grid-template-columns: minmax(0, 1fr) minmax(0, 3fr)'),
  '视图/张数等宽靠左，提示词与参考图按 1:3 并列')
  ok(css.includes('grid-template-columns: repeat(4, minmax(0, 1fr))') &&
    css.includes('overflow-y: auto'),
    '参考图一行四张缩略图且超出可滚动')
  ok(panel.includes('batchPromptTextareaRef') && panel.includes('scrollHeight')
    && panel.includes('ResizeObserver')
    && /\.asset-batch-prompt-section textarea\s*\{[\s\S]*?min-height:\s*84px[\s\S]*?height:\s*auto[\s\S]*?overflow-y:\s*hidden/s.test(css)
    && /\.asset-batch-preview pre\s*\{[\s\S]*?max-height:\s*none[\s\S]*?overflow:\s*visible/s.test(css)
    && !css.includes('height: 227px') && !css.includes('max-height: 150px'),
    '批量上下两个提示词框都按内容自适应高度，不出现内部纵向滚动')
  const promptTextareaCss = /\.asset-batch-prompt-section textarea\s*\{([\s\S]*?)\}/.exec(css)?.[1] ?? ''
  const previewPreCss = /\.asset-batch-preview pre\s*\{([\s\S]*?)\}/.exec(css)?.[1] ?? ''
  ok(promptTextareaCss.includes('font-size: 13px') && previewPreCss.includes('font-size: 13px'),
    '批量上下提示词框字号统一为较大的 13px')
  ok(promptTextareaCss.includes('line-height: 1.5') && previewPreCss.includes('line-height: 1.5')
    && promptTextareaCss.includes('padding: 7px 9px') && previewPreCss.includes('padding: 7px 9px'),
  '上下提示词框行高与内边距一致，输入与预览的文字位置对齐')
ok(css.includes('height: 150px') && css.includes('object-fit: contain'),
  '参考缩略图加高并完整显示整张图')
ok(panel.includes('BatchReferenceThumb') && panel.includes('useImageOriginal') &&
  panel.includes("t('assets.original.viewTitle', { name: fileName })")
  && zh.assets.original.viewTitle.startsWith('查看原图：'),
  '参考图显示缩略图并可点击查看原图')

ok(panel.includes('asset-detail-tabs') && panel.includes("detailTab === 'overview'") &&
  panel.includes("detailTab === 'profile'") && panel.includes("detailTab === 'prompts'") &&
  panel.includes("detailTab === 'relations'"),
  '详情抽屉有概览 / 资料 / 提示词 / 关系分区')
  ok(panel.includes('setDetailTab(\'overview\')'),
    '切换资产时详情分区回到概览')
  ok(panel.includes('batchDiscardConfirm') && panel.includes('requestCloseBatch') &&
    panel.includes("t('assets.batchDiscard.title')")
    && zh.assets.batchDiscard.title === '放弃批量编辑？',
    '批量取消/返回会检查未提交编辑并确认')
  ok(panel.includes('mediaLibrary.list') && panel.includes('BatchLibraryRow'),
    '批量参考图支持从素材库选择')
  ok(panel.includes('openBatchImport') && panel.includes("t('assets.batch.importImages')")
    && zh.assets.batch.importImages === '导入图片',
    '批量工作区有当前资产导入图片入口')
  ok(panel.includes('batchAdvancedOpen') && panel.includes("t('assets.batch.negativePrompt')")
    && zh.assets.batch.negativePrompt === '负向提示词',
    '批量工作区补入图片高级参数')
  ok(panel.includes('fallbackBatchPrompt(') && !panel.includes('profilePrompt: \'\''),
    '未生成过 / 详情失败的资产也有非空兜底提示词')
  ok(panel.includes('[detail, rightOpen, genCtx, batchOpen]') &&
    panel.includes('if (w <= 0) return'),
    '批量工作区往返后重新测量图片网格，不把列数误降为 1')

console.log(`\n通过 ${passed} / 失败 ${failed}`)
if (failed > 0) process.exit(1)
