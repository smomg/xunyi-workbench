#!/usr/bin/env node
/**
 * 问题 3 / 6 / 8 自检：
 *   · 问题 8：资产工作台多选资产 → 每个资产 × 每资产张数各一条 n=1 任务；
 *     快照记 assetType / assetBizId / viewKind / batchGroupId / batchAssetCount /
 *     batchCountPerAsset / batchIndex；任务中心能按 batchGroupId 看到整批。
 *   · 问题 6：UI-07 单资产 N 张 = N 条 n=1 任务（任务中心 N 条，结果按批次汇总）。
 *   · 问题 3：任务中心页面停留时自动刷新列表 + 当前详情（静态断言 + 复用 wb:jobs-changed）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/issues-3-6-8-test.mjs
 *
 * 不联网（mock 服务商返回内置小图）；临时数据只写 `app/.cache/issues368-*`，跑完删除。
 */

import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const DATA = join(APP, '.cache', `issues368-data-${STAMP}`)
const ROOT = join(APP, '.cache', `issues368-proj-${STAMP}`)
mkdirSync(DATA, { recursive: true })

const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'issues-3-6-8', version: '0', dataDir: DATA })
const { appApi, closeAllSessions, closeSession, sessionDb } = await import('../src/main/api/index.ts')
const { mockAdapter } = await import('../src/main/providers/registry.ts')
// 走真实下载落盘（默认 mock:// URL 不会落文件，也就不会出现在「待保存」区）
mockAdapter.setResultFormat('b64')

const read = (rel) => readFileSync(join(APP, rel), 'utf8')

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
const head = (t) => console.log(`\n${t}`)
const countOf = (db, table) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n ?? 0)

try {
  head('① 准备：工程 + 两个角色（一个有锚点提示词）+ 一个场景')
  await appApi.project.create({ root: ROOT, name: '问题 3/6/8 自检' })
  const db = sessionDb(ROOT)
  const { runOnce } = await import('../src/main/jobs/worker.ts')
  /** 批量接口只建任务并启动队列；测试里手动把队列跑完 */
  async function drainBatch(groupId) {
    for (let i = 0; i < 80; i += 1) {
      const rows = (await appApi.jobs.list({ root: ROOT }))
        .filter((j) => j.request?.batchGroupId === groupId)
      if (rows.length > 0 && rows.every((j) => j.status !== 'pending' && j.status !== 'submitting' && j.status !== 'queued' && j.status !== 'generating')) return
      await runOnce(db)
      await new Promise((r) => setTimeout(r, 10))
    }
  }
  const charA = await appApi.asset.create({
    root: ROOT, assetType: 'character', name: '林晚', description: '短发，深色外套',
  })
  const charB = await appApi.asset.create({
    root: ROOT, assetType: 'character', name: '沈舟', description: '高个子，风衣',
  })
  const scene = await appApi.asset.create({
    root: ROOT, assetType: 'scene', name: '雨夜街道', description: '潮湿的石板路，霓虹灯',
  })
  const now = Date.now()
  db.prepare(
    `INSERT INTO doc_prompt(biz_id, owner_type, owner_biz_id, prompt_type, purpose, content, created_at, updated_at)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run('PROMPT_ANCHOR_CHAR_A', 'character', charA.bizId, 'image', 'anchor', '林晚，短发，深色外套，正面定妆照', now, now)
  ok(countOf(db, 'doc_prompt') === 1, '角色 A 有锚点提示词', charA.bizId)

  head('② 问题 8：2 资产 × 每资产 2 张 = 4 条 n=1 任务（默认锚点提示词 + 默认视图）')
  const batch = await appApi.assetGen.generateBatch({
    root: ROOT,
    providerId: 'mock',
    modelId: 'mock-image-1',
    aspectRatio: '1:1',
    count: 2,
    items: [
      { assetType: 'character', assetBizId: charA.bizId },
      { assetType: 'character', assetBizId: charB.bizId },
    ],
  })
  await drainBatch(batch.batchGroupId)
  ok(!!batch.batchGroupId, '返回批次号', batch.batchGroupId)
  ok(batch.skipped.length === 0, '没有资产被跳过', JSON.stringify(batch.skipped))
  ok(batch.jobs.length === 4, '2 资产 × 2 张 = 4 个任务', String(batch.jobs.length))
  ok(batch.jobs.every((j) => ['pending','submitting','queued','generating','succeeded'].includes(j.status)), '4 条任务已建（异步执行）',
    batch.jobs.map((j) => j.status).join(','))

  const jobs = (await appApi.jobs.list({ root: ROOT }))
    .filter((j) => j.request?.batchGroupId === batch.batchGroupId)
  ok(jobs.length === 4, '库里有 4 条任务', String(jobs.length))
  ok(jobs.every((j) => j.status === 'succeeded'), '4 条任务都成功',
    jobs.map((j) => j.status).join(','))
  ok(jobs.every((j) => j.request?.n === 1), '每条任务 n=1（一张一个任务）',
    jobs.map((j) => j.request?.n).join(','))
  ok(jobs.every((j) => j.request?.requestedCount === 2 && j.request?.perCallN === 1),
    '快照 requestedCount=2 / perCallN=1')
  ok(jobs.every((j) => j.request?.batchAssetCount === 2 && j.request?.batchCountPerAsset === 2),
    '快照 batchAssetCount=2 / batchCountPerAsset=2')
  ok(jobs.every((j) => j.request?.viewKind === 'portrait'), '默认视图 = 角色定妆照 portrait')
  ok(jobs.every((j) => j.request?.aspectRatio === '1:1'), '批量参数 aspectRatio=1:1')
  ok(jobs.filter((j) => j.request?.assetBizId === charA.bizId)
    .map((j) => j.request?.batchIndex).sort().join(',') === '1,2', '角色 A 的 batchIndex = 1,2')
  ok(jobs.filter((j) => j.request?.assetBizId === charB.bizId)
    .map((j) => j.request?.batchAssetIndex).join(',') === '2,2', '角色 B 是批次第 2 个资产')

  const promptA = jobs.find((j) => j.request?.assetBizId === charA.bizId)?.request?.prompt ?? ''
  const promptB = jobs.find((j) => j.request?.assetBizId === charB.bizId)?.request?.prompt ?? ''
  ok(promptA.includes('林晚，短发，深色外套，正面定妆照'), '角色 A 用锚点提示词', promptA)
  ok(promptB.includes('沈舟的角色定妆照') && promptB.includes('外观：高个子，风衣'),
    '角色 B 没有锚点 → 用资产资料拼', promptB.split('\n')[0])
  const sources = new Set(jobs.map((j) => j.request?.promptSource))
  ok(sources.has('anchorPrompt') && sources.has('assetProfile'),
    '快照如实记来源（anchorPrompt / assetProfile）', [...sources].join(','))

  head('③ 结果按资产归属、仍是临时结果（R-026：没有自动建版本）')
  ok(countOf(db, 'doc_media_version') === 0, '生成后没有任何媒体版本', String(countOf(db, 'doc_media_version')))
  const detailA = await appApi.asset.detail({ root: ROOT, assetType: 'character', assetBizId: charA.bizId })
  const detailB = await appApi.asset.detail({ root: ROOT, assetType: 'character', assetBizId: charB.bizId })
  ok(detailA.pendingResults.length === 2 && detailB.pendingResults.length === 2,
    '各资产「待保存」区各 2 条结果',
    `${detailA.pendingResults.length}/${detailB.pendingResults.length}`)
  ok(detailA.versions.length === 0 && detailB.versions.length === 0, '还没有候选版本（需手动保存）')

  head('④ 任务中心：按 batchGroupId 看到整批 4 条')
  const listed = appApi.taskCenter.list({ projectPath: ROOT, batchGroupId: batch.batchGroupId })
  ok(listed.rows.length === 4, '任务中心列表 4 条', String(listed.rows.length))
  ok(listed.rows.every((r) => r.batch?.groupId === batch.batchGroupId), '每行都带批次信息')
  ok(listed.rows.every((r) => r.batch?.assetCount === 2 && r.batch?.countPerAsset === 2),
    '批次备注：2 个资产 × 2 张')
  ok(listed.rows.filter((r) => r.batch?.assetIndex === 2).length === 2, '第 2 个资产有 2 条任务')
  const byKeyword = appApi.taskCenter.list({ projectPath: ROOT, keyword: batch.batchGroupId })
  ok(byKeyword.rows.length === 4, '批次号可被关键词搜索（整批筛出）', String(byKeyword.rows.length))
  const detailRow = listed.rows[0]
  const taskDetail = appApi.taskCenter.detail({ projectPath: ROOT, jobBizId: detailRow.jobBizId })
  ok(taskDetail.input.some((p) => p.name === '批次' && p.value.includes(batch.batchGroupId)),
    '任务详情「输入信息」显示批次')
  ok(taskDetail.input.some((p) => p.name === '生成数量' && p.value === '2'),
    '任务详情「生成数量」= 用户选择的总张数')
  ok(taskDetail.input.some((p) => p.name === '本次任务数量' && p.value === '1'),
    '任务详情「本次任务数量」= 1（一张一个任务）')

  head('⑤ 视图：目标视图可指定；不指定 = 该类型默认视图（场景空镜）')
  const sceneBatch = await appApi.assetGen.generateBatch({
    root: ROOT,
    providerId: 'mock',
    modelId: 'mock-image-1',
    count: 1,
    items: [{ assetType: 'scene', assetBizId: scene.bizId }],
  })
  await drainBatch(sceneBatch.batchGroupId)
  const sceneJobs = (await appApi.jobs.list({ root: ROOT }))
    .filter((j) => j.request?.batchGroupId === sceneBatch.batchGroupId)
  ok(sceneJobs.length === 1, '场景 1 张 = 1 条任务', String(sceneJobs.length))
  ok(sceneJobs[0]?.request?.viewKind === 'empty', '场景默认视图 = empty（空镜）',
    String(sceneJobs[0]?.request?.viewKind))

  const viewBatch = await appApi.assetGen.generateBatch({
    root: ROOT,
    providerId: 'mock',
    modelId: 'mock-image-1',
    count: 1,
    items: [{ assetType: 'character', assetBizId: charA.bizId, viewKind: 'turnaround', count: 1 }],
  })
  const viewJobs = (await appApi.jobs.list({ root: ROOT }))
    .filter((j) => j.request?.batchGroupId === viewBatch.batchGroupId)
  ok(viewJobs[0]?.request?.viewKind === 'turnaround', '显式目标视图进快照', String(viewJobs[0]?.request?.viewKind))
  ok(String(viewJobs[0]?.request?.prompt ?? '').includes('三视图'),
    '批量生成提示词包含三视图模板', String(viewJobs[0]?.request?.prompt ?? '').slice(0, 80))

  const customPromptBatch = await appApi.assetGen.generateBatch({
    root: ROOT,
    providerId: 'mock',
    modelId: 'mock-image-1',
    count: 1,
    items: [{
      assetType: 'character',
      assetBizId: charA.bizId,
      viewKind: 'turnaround',
      count: 1,
      prompt: '角色自定义描述',
      promptSource: 'manual',
    }],
  })
  const customPromptJobs = (await appApi.jobs.list({ root: ROOT }))
    .filter((j) => j.request?.batchGroupId === customPromptBatch.batchGroupId)
  const customPrompt = String(customPromptJobs[0]?.request?.prompt ?? '')
  ok(customPrompt.includes('角色自定义描述') && customPrompt.includes('三视图'),
    '批量自定义提示词仍追加视图模板', customPrompt.slice(0, 100))
  ok(customPromptJobs[0]?.request?.promptSource === 'manual',
    '批量自定义提示词来源记为 manual')

  const singleView = await appApi.assetGen.generateImage({
    root: ROOT,
    assetType: 'character',
    assetBizId: charA.bizId,
    prompt: '林晚，短发，深色外套，正面定妆照',
    viewKind: 'turnaround',
    providerId: 'mock',
    modelId: 'mock-image-1',
    n: 1,
  })
  const singleViewJob = await appApi.jobs.get({ root: ROOT, jobBizId: singleView.jobBizId })
  ok(String(singleViewJob.request?.prompt ?? '').includes('三视图'),
    '单资产生成也走同一视图模板解析')

  head('⑥ 批量里单个资产失败只跳过它（不拖垮其它资产）')
  const mixed = await appApi.assetGen.generateBatch({
    root: ROOT,
    providerId: 'mock',
    modelId: 'mock-image-1',
    count: 1,
    items: [
      { assetType: 'character', assetBizId: 'CHAR_NOPE' },
      { assetType: 'character', assetBizId: charB.bizId },
    ],
  })
  ok(mixed.skipped.length === 1 && mixed.skipped[0]?.reason.includes('没有这个'),
    '不存在的资产进 skipped 并给原因', JSON.stringify(mixed.skipped))
  ok(mixed.jobs.length === 1, '好的资产照常建任务', String(mixed.jobs.length))
  const badView = await appApi.assetGen.generateBatch({
    root: ROOT,
    providerId: 'mock',
    modelId: 'mock-image-1',
    items: [{
      assetType: 'character', assetBizId: charA.bizId, viewKind: 'angle_1', count: 1,
    }],
  })
  ok(badView.skipped.length === 1 && badView.skipped[0]?.reason.includes('用途/视图'),
    '不合法视图进 skipped 并明确说明（R-032）', JSON.stringify(badView.skipped))
  ok(badView.jobs.length === 0, '不合法视图不建任务', String(badView.jobs.length))

  head('⑦ 问题 6：单资产 N 张 = N 条任务（UI-07 同一入口）')
  const single = await appApi.assetGen.generateImage({
    root: ROOT,
    assetType: 'character',
    assetBizId: charA.bizId,
    prompt: '单资产 2 张',
    providerId: 'mock',
    modelId: 'mock-image-1',
    aspectRatio: '1:1',
    n: 2,
  })
  ok(single.jobBizIds?.length === 2, 'n=2 → 返回 2 条任务号', String(single.jobBizIds?.length))
  const singleJobs = (await appApi.jobs.list({ root: ROOT }))
    .filter((j) => j.request?.batchGroupId === single.batchGroupId)
  ok(singleJobs.length === 2, '任务中心看到 2 条任务', String(singleJobs.length))
  ok(singleJobs.every((j) => j.request?.n === 1 && j.request?.requestedCount === 2),
    '每条 n=1 且 requestedCount=2')

  head('⑧ 问题 3：任务中心自动刷新（静态约束 + 事件驱动）')
  const page = read('src/renderer/src/TaskCenterPage.tsx')
  const auto = /const TASK_AUTO_REFRESH_MS = (\d+)/.exec(page)
  ok(auto !== null, '任务中心定义自动刷新间隔')
  const interval = Number(auto?.[1] ?? 0)
  ok(interval >= 3000 && interval <= 5000, '刷新间隔在 3–5 秒之间', `${interval}ms`)
  ok(/setInterval\(\(\) => \{ void load\(true\) \}/.test(page), '列表按静默方式定时刷新（不显示整页 loading）')
  ok(/addEventListener\('wb:jobs-changed'/.test(page), '复用 wb:jobs-changed 事件立即补一拍')
  ok(/JSON\.stringify\(prev\) === JSON\.stringify/.test(page), '内容没变不换 state（避免整表重绘闪烁）')
  ok(/refreshDetail/.test(page) && /'taskCenter\.detail'/.test(page), '当前打开的任务详情也自动刷新')
  ok(/运行中/.test(page) || /ACTIVE_STATUS/.test(page), '运行中任务沿用现有状态口径')

  head('⑨ 界面静态约束：多选 / 批量生成 / 每张一个任务')
  const assetPanel = read('src/renderer/src/AssetPanel.tsx')
  ok(/assetGen\.generateBatch/.test(assetPanel), '资产工作台调用批量接口')
  ok(/批量生成/.test(assetPanel), '工具条有「批量生成」')
  ok(/toggleBatchPick/.test(assetPanel) && /多选/.test(assetPanel), '支持多选资产')
  ok(/每个资产生成数量/.test(assetPanel), '弹窗可配每资产生成数量')
  ok(/提示词来源/.test(assetPanel) && /anchorPrompt/.test(assetPanel), '弹窗可配提示词来源（默认锚点）')
  ok(/目标视图/.test(assetPanel), '弹窗可配目标视图（默认或已有视图）')
  const adapter = read('src/main/providers/openai-image.ts')
  ok(!/for \(let index = 1; index <= n/.test(adapter), '适配器不再按 n 循环拆请求')
  ok(/一次任务只接受 n=1/.test(adapter), '适配器明确拒绝 n>1（张数只在任务层拆）')
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
} finally {
  try { mockAdapter.setResultFormat('url') } catch { /* ignore */ }
  closeAllSessions()
  try { closeSession(ROOT) } catch { /* ignore */ }
  try { rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
  try { rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
  console.log('\n测试工程已删除：', ROOT)
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— 问题 3/6/8：批量按张拆任务 + 任务中心批次 + 自动刷新')
