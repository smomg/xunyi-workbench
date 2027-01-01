#!/usr/bin/env node
/**
 * 生成失败标记：后端汇总口径 + 资产/分镜列表静态接线。
 * 只测试纯读取汇总，不联网、不写真实项目。
 */
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { failedGenerationKeys } from '../src/main/project/generation-failures.ts'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(APP, rel), 'utf8')
const zh = JSON.parse(read('src/shared/i18n/locales/zh-CN.json'))
let pass = 0
const fails = []
function ok(cond, name) {
  if (cond) { pass += 1; console.log(`  ✅ ${name}`) }
  else { fails.push(name); console.log(`  ❌ ${name}`) }
}

const db = new DatabaseSync(':memory:')
db.exec(`CREATE TABLE doc_job (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  biz_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  shot_biz_id TEXT,
  request_json TEXT
)`)
let n = 0
function job(bizId, kind, status, shotBizId, req) {
  n += 1
  db.prepare(
    'INSERT INTO doc_job (id, biz_id, kind, status, shot_biz_id, request_json) VALUES (?,?,?,?,?,?)',
  ).run(n, bizId, kind, status, shotBizId, JSON.stringify(req))
}
const assetReq = (type, id, batch, extra = {}) => ({ assetType: type, assetBizId: id, ...(batch ? { batchGroupId: batch } : {}), ...extra })

job('J1', 'image', 'failed', null, assetReq('prop', 'P1', 'g1'))
job('J2', 'image', 'failed', null, assetReq('prop', 'P2', 'g2'))
job('J3', 'image', 'succeeded', null, assetReq('prop', 'P2', 'g2'))
job('J4', 'image', 'failed', null, assetReq('prop', 'P3', 'old'))
job('J5', 'image', 'succeeded', null, assetReq('prop', 'P3', 'new'))
job('J6', 'image', 'failed', null, assetReq('prop', 'P4', 'gr'))
job('J7', 'image', 'succeeded', null, assetReq('prop', 'P4', 'gr', { retriedFrom: 'J6' }))
job('J8', 'image', 'failed', null, assetReq('prop', 'P5', 'gr2'))
job('J9', 'image', 'failed', null, assetReq('prop', 'P5', 'gr2', { retriedFrom: 'J8' }))
job('J10', 'image_edit', 'failed', null, assetReq('prop', 'P6', 'edit'))
job('J11', 'image', 'failed', 'S1', { assetType: 'shot', assetBizId: 'S1', batchGroupId: 's1' })
job('J12', 'video', 'failed', 'S2', { assetType: 'shot', assetBizId: 'S2', batchGroupId: 's2' })
job('J13', 'image', 'failed', 'S3', { assetType: 'shot', assetBizId: 'S3', batchGroupId: 'old' })
job('J14', 'image', 'succeeded', 'S3', { assetType: 'shot', assetBizId: 'S3', batchGroupId: 'new' })
job('J15', 'video', 'failed', 'S4', { assetType: 'shot', assetBizId: 'S4', batchGroupId: 'sr' })
job('J16', 'video', 'succeeded', 'S4', { assetType: 'shot', assetBizId: 'S4', batchGroupId: 'sr', retriedFrom: 'J15' })

const keys = failedGenerationKeys(db)
ok(keys.assets.has('prop:P1'), '单条 failed 任务标记生成失败')
ok(keys.assets.has('prop:P2'), '同批一张失败一张成功仍标记生成失败')
ok(!keys.assets.has('prop:P3'), '后续新一轮成功清除旧失败')
ok(!keys.assets.has('prop:P4'), '失败任务重试成功清除失败')
ok(keys.assets.has('prop:P5'), '重试仍失败保留失败标记')
ok(!keys.assets.has('prop:P6'), '局部优化任务不冒充生成失败')
ok(keys.shots.has('S1') && keys.shots.has('S2'), '镜头首帧 / 视频失败均标记')
ok(!keys.shots.has('S3'), '镜头后续新一轮成功清除旧失败')
ok(!keys.shots.has('S4'), '镜头失败任务重试成功清除失败')

const assetPanel = read('src/renderer/src/AssetPanel.tsx')
const assetCss = read('src/renderer/src/asset-panel.css')
ok(assetPanel.includes("filter === 'failed' && !a.generationFailed"), '资产列表筛选只保留 generationFailed')
ok(assetPanel.includes("{ key: 'failed', labelKey: 'assets.filters.failed' }")
  && zh.assets?.filters?.failed === '生成失败', '资产筛选栏有生成失败按钮')
ok(assetPanel.includes('asset-item-fail') && assetCss.includes('.asset-item-fail'), '资产行有红色生成失败提示')
const wb = read('src/renderer/src/WorkbenchPanel.tsx')
const wbCss = read('src/renderer/src/workbench-panel.css')
ok(wb.includes('failedOnly') && wb.includes('s.generationFailed'), '分镜列表按 generationFailed 筛选')
ok(wb.includes('wb08-filter') && wb.includes('wb08-shot-fail'), '分镜有生成失败按钮和红色提示')
ok(wbCss.includes('.wb08-shot-fail') && wbCss.includes('.wb08-filter.on'), '分镜失败提示与筛选按钮有样式')
ok(read('src/shared/ipc-contract.ts').includes('generationFailed') &&
  read('src/main/workbench/tree.ts').includes('generationFailed: failedShots.has'), '契约与 workload tree 接通失败标记')
ok(read('src/main/project/media-assets.ts').includes('generationFailed: failedKeys.has'), '资产摘要接通失败标记')

console.log(`\n通过 ${pass} / 失败 ${fails.length}`)
if (fails.length) process.exit(1)
console.log('✅ PASS —— 生成失败标记与筛选')
