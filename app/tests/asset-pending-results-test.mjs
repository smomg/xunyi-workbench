#!/usr/bin/env node
/**
 * 资产工作台「生成结果（待保存）」自检 —— R-026「生成 ≠ 保存 ≠ 采用」的可见性缺口。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/asset-pending-results-test.mjs
 *
 * 背景（本脚本要证明的行为）：
 *   UI-07 生成成功后结果只是落盘文件（`doc_media_file` + `doc_job_result`），**不自动建版本**，
 *   以前资产工作台只读 `doc_media_version`，于是「刚生成的图看不见」。
 *
 * 判定口径（`project/asset-pending.ts`，由 `asset.detail.pendingResults` 带出）：
 *   · `doc_job.kind = 'image'`；
 *   · 任务请求快照的 assetType / assetBizId 指向当前资产；
 *   · `doc_job_result.file_status = 'downloaded'`；
 *   · 这份文件在该资产下还没有任何 `doc_media_version`。
 *
 * 覆盖：
 *   ① 没有任务时 pendingResults = []
 *   ② 生成成功 → pendingResults 有 1 条（6 个字段齐全），仍没有版本（生成 ≠ 保存）
 *   ③ 资产隔离：别的资产 / 别的 media_type（video）都不算
 *   ④ 点「保存为候选」（media.saveResult）→ pendingResults 清空、versions +1、仍是 candidate、不设默认
 *   ⑤ 重复保存幂等：同一版本、不建第二版
 *   ⑥ 语义与 UI 静态接线（AssetPanel 区块位置 / 按钮 / 保存后刷新 / 载入不自动保存）
 */

import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const TS = new Date().toISOString().replace(/[:.]/g, '-')
const DATA = join(process.cwd(), '.cache', `pending-data-${TS}`)
const ROOT = join(process.cwd(), '.cache', `pending-proj-${TS}`)
mkdirSync(DATA, { recursive: true })

const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'pending', version: '0', dataDir: DATA })
const { appApi, closeAllSessions, sessionDb } = await import('../src/main/api/index.ts')
const { registerProvider } = await import('../src/main/providers/registry.ts')

/**
 * 测试图片服务商：每次返回**内容不同**的 data URL（身份 = sha256，
 * 每次相同会让 saveResult 的「同资产同哈希」幂等把两条结果并成一版）。
 */
const PROVIDER = 'pending-gen'
const MODEL = 'pending-image-1'
const PNG_HEAD = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
let seq = 0
function uniquePngDataUrl() {
  seq += 1
  const bytes = Buffer.concat([PNG_HEAD, Buffer.from(`-pending-${seq}-${Date.now()}`)])
  return `data:image/png;base64,${bytes.toString('base64')}`
}
registerProvider({
  providerId: PROVIDER,
  getProviderInfo: () => ({
    providerId: PROVIDER,
    name: '待保存结果测试服务商',
    protocol: 'mock',
    taskCapability: {
      asyncJob: true,
      query: true,
      cancel: false,
      idempotencyKey: false,
      queryByRequestId: false,
      resultRetentionMs: 3600 * 1000,
      costQuery: false,
    },
  }),
  getModelCapabilities: () => [{
    providerId: PROVIDER,
    modelId: MODEL,
    kind: 'image',
    textToImage: true,
    imageToImage: false,
    textToVideo: false,
    imageToVideo: false,
    multiReference: false,
    firstLastFrame: false,
    localEdit: false,
    aspectRatios: ['1:1'],
    sizes: ['1024x1024'],
    durationsSec: [],
    resolutions: [],
    candidateCount: 1,
    audio: false,
    costEstimate: false,
  }],
  validateRequest: () => ({ ok: true }),
  submitJob: async () => ({ accepted: 'accepted', providerJobId: `pending-${seq + 1}` }),
  queryJob: async (providerJobId) => ({ state: 'succeeded', providerJobId, progress: 100 }),
  cancelJob: async () => ({ cancelled: false, note: '测试服务商不支持取消' }),
  fetchResult: async () => [{
    mediaType: 'image',
    url: uniquePngDataUrl(),
    width: 1,
    height: 1,
    duration: null,
    meta: { mimeType: 'image/png', mock: true },
  }],
  testConnection: async () => ({ ok: true, message: 'ok', latencyMs: 0 }),
})

let pass = 0
const fails = []
const ok = (cond, name, detail = '') => {
  if (cond) { pass += 1; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)
const j = (v) => JSON.stringify(v)

const db = () => sessionDb(ROOT)
const countOf = (sql, ...args) => Number(db().prepare(sql).get(...args)?.n ?? 0)
const detailOf = (assetType, assetBizId) =>
  appApi.asset.detail({ root: ROOT, assetType, assetBizId })
/** 保存过几次结果（change_log 里的 saveResult 留痕） */
const saveLogCount = () =>
  countOf(`SELECT COUNT(*) AS n FROM change_log WHERE op = 'media-save-result'`)

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'unknown'])
/** 推进任务到终态（最多 10 轮；测试服务商第一轮提交、随后一次轮询即成功） */
async function settle(jobBizId) {
  for (let i = 0; i < 10; i += 1) {
    const job = await appApi.jobs.get({ root: ROOT, jobBizId })
    if (TERMINAL.has(job.status)) return job
    await appApi.jobs.runOnce({ root: ROOT })
    await new Promise((r) => setTimeout(r, 20))
  }
  return appApi.jobs.get({ root: ROOT, jobBizId })
}

/** UI-07 生成一张图（不自动保存）；返回任务详情 + 已下载结果 */
async function generate(assetType, assetBizId, prompt) {
  const gen = await appApi.assetGen.generateImage({
    root: ROOT,
    assetType,
    assetBizId,
    prompt,
    providerId: PROVIDER,
    modelId: MODEL,
    viewKind: 'portrait',
  })
  const job = await settle(gen.jobBizId)
  const result = job.results.find((r) => r.mediaType === 'image' && r.fileStatus === 'downloaded')
  return { job, result }
}

try {
  head('① 准备：工程 + 两个角色（A 有生成结果、B 没有）')
  await appApi.project.create({ root: ROOT, name: '待保存结果自检' })
  const charA = await appApi.asset.create({ root: ROOT, assetType: 'character', name: '林晚' })
  const charB = await appApi.asset.create({ root: ROOT, assetType: 'character', name: '陆沉' })
  const emptyA = await detailOf('character', charA.bizId)
  ok(Array.isArray(emptyA.pendingResults) && emptyA.pendingResults.length === 0,
    '没有生成任务时 pendingResults = 空数组', j(emptyA.pendingResults))
  ok(emptyA.versions.length === 0, '基线：没有媒体版本', String(emptyA.versions.length))

  head('② 生成成功 → 结果已下载，但还没有版本（生成 ≠ 保存）')
  const a = await generate('character', charA.bizId, '雨夜门口的定妆照，正面光。')
  ok(a.job.status === 'succeeded', '任务成功', a.job.status)
  ok(Boolean(a.result), '结果已下载', String(a.result?.fileStatus))
  ok(countOf(`SELECT COUNT(*) AS n FROM doc_media_version`) === 0,
    '生成不自动建 doc_media_version（R-026）',
    String(countOf(`SELECT COUNT(*) AS n FROM doc_media_version`)))

  const afterGenA = await detailOf('character', charA.bizId)
  ok(afterGenA.pendingResults.length === 1, 'asset.detail.pendingResults 有 1 条',
    String(afterGenA.pendingResults.length))
  const p = afterGenA.pendingResults[0] ?? {}
  ok(p.resultBizId === a.result.bizId, 'pendingResults 带 resultBizId', String(p.resultBizId))
  ok(p.jobBizId === a.job.bizId, '带任务号 jobBizId', String(p.jobBizId))
  ok(p.localPath === a.result.localPath && Boolean(p.localPath), '带落盘路径 localPath', String(p.localPath))
  ok(p.mediaFileBizId === a.result.mediaFileBizId && Boolean(p.mediaFileBizId),
    '带媒体文件身份 mediaFileBizId', String(p.mediaFileBizId))
  ok(p.viewKind === 'portrait', '带任务快照的目标视图 viewKind=portrait（R-032）', String(p.viewKind))
  ok(p.fileStatus === 'downloaded', '带文件状态 downloaded', String(p.fileStatus))
  ok(Number(p.createdAt) > 0, '带结果创建时间 createdAt', String(p.createdAt))
  ok(afterGenA.versions.length === 0, '保存前 versions 仍为 0（没有自动建版本）',
    String(afterGenA.versions.length))
  ok(saveLogCount() === 0, '只读查询没有写 media-save-result 留痕', String(saveLogCount()))

  head('③ 口径隔离：别的资产 / 别的 media_type 不算待保存')
  const emptyB = await detailOf('character', charB.bizId)
  ok(emptyB.pendingResults.length === 0, '别的资产看不到这条结果（按 assetType/assetBizId 过滤）',
    String(emptyB.pendingResults.length))

  // 同一个资产的一条 **video** 任务结果（已下载）不该出现在资产图片的待保存区
  db().prepare(
    `INSERT INTO doc_job(biz_id, kind, status, phase, provider_id, model_id, request_json, created_at, updated_at)
     VALUES('JOB_TESTVID', 'video', 'succeeded', 'fetch', 'raw', 'raw', ?, ?, ?)`,
  ).run(JSON.stringify({ assetType: 'character', assetBizId: charA.bizId }), Date.now(), Date.now())
  db().prepare(
    `INSERT INTO doc_job_result(biz_id, job_id, media_type, local_path, status, file_status, created_at)
     SELECT 'RES_TESTVID', id, 'video', 'media/videos/raw.mp4', 'succeeded', 'downloaded', ?
       FROM doc_job WHERE biz_id = 'JOB_TESTVID'`,
  ).run(Date.now())
  const withVideo = await detailOf('character', charA.bizId)
  ok(withVideo.pendingResults.length === 1 && withVideo.pendingResults[0].resultBizId !== 'RES_TESTVID',
    '只认 doc_job.kind=image，video 结果不进资产图片待保存区',
    j(withVideo.pendingResults.map((x) => x.resultBizId)))

  head('④ 无 JSON1 的退路：解析请求快照后过滤，结果一致')
  const { readPendingResults } = await import('../src/main/project/asset-pending.ts')
  const realDb = db()
  /** 模拟「SQLite 没编进 JSON1」：任何带 json_extract 的语句在 prepare 阶段就失败 */
  const noJsonDb = {
    prepare(sql) {
      if (String(sql).includes('json_extract')) throw new Error('no such function: json_extract')
      return realDb.prepare(sql)
    },
  }
  const fallbackA = readPendingResults(noJsonDb, { assetType: 'character', assetBizId: charA.bizId })
  ok(fallbackA.length === 1 && fallbackA[0].resultBizId === withVideo.pendingResults[0].resultBizId,
    '没有 JSON1 也查得到（解析 request_json 后过滤）', j(fallbackA.map((x) => x.resultBizId)))
  ok(fallbackA[0]?.viewKind === 'portrait', '退路同样带回任务快照的 viewKind',
    String(fallbackA[0]?.viewKind))
  ok(readPendingResults(noJsonDb, { assetType: 'character', assetBizId: charB.bizId }).length === 0,
    '退路同样按 assetType/assetBizId 过滤')

  head('⑤ 保存为候选：pendingResults 清空、versions +1，仍是候选、不设默认')
  const saved = await appApi.media.saveResult({
    root: ROOT,
    resultBizId: p.resultBizId,
    assetType: 'character',
    assetBizId: charA.bizId,
  })
  ok(saved.reused === false, '第一次保存新建版本（reused=false）', String(saved.reused))
  ok(saved.reviewStatus === 'candidate', '保存 = 候选（不是采用）', saved.reviewStatus)
  ok(saved.versionNo === 1, '版本号 v001', String(saved.versionNo))
  ok(saved.assetType === 'character' && saved.assetBizId === charA.bizId, '保存到当前资产',
    `${saved.assetType}/${saved.assetBizId}`)
    ok(saved.viewKind === 'portrait',
      '请求没给 viewKind → 从任务快照回填 portrait（不再丢视图）', String(saved.viewKind))
    const savedParams = await appApi.workbench.imageParams({
      root: ROOT,
      versionBizId: saved.versionBizId,
    })
    ok(Boolean(savedParams?.prompt)
      && savedParams.prompt === a.job.request.prompt
      && savedParams.prompt.includes('雨夜门口的定妆照，正面光。'),
    '保存后仍能按版本查回生成时实际发送的提示词（对比里显示）',
    String(savedParams?.prompt ?? '').slice(0, 32))

    const afterSaveA = await detailOf('character', charA.bizId)
  ok(afterSaveA.pendingResults.length === 0, '保存后 pendingResults 为空',
    String(afterSaveA.pendingResults.length))
  ok(afterSaveA.versions.length === 1, '保存后 versions 增加 1', String(afterSaveA.versions.length))
  const v = afterSaveA.versions[0] ?? {}
  ok(v.bizId === saved.versionBizId, '版本列表里就是刚保存的那一版', String(v.bizId))
  ok(v.reviewStatus === 'candidate', '版本仍是候选（未自动采用）', String(v.reviewStatus))
  ok(v.isDefault === false, '保存不自动设默认（R-027）', String(v.isDefault))
  const row = db().prepare(
    `SELECT review_status, is_default, view_kind FROM doc_media_version WHERE biz_id = ?`,
  ).get(saved.versionBizId)
  ok(row?.review_status === 'candidate' && Number(row?.is_default) === 0, '库里的版本/默认位也未被自动改',
    `${row?.review_status}/${row?.is_default}`)
  ok(row?.view_kind === 'portrait', '库里的 view_kind 也写了 portrait（不是空串）', String(row?.view_kind))
  ok(saveLogCount() === 1, '保存写了一条 change_log（事务沿用 media.saveResult）', String(saveLogCount()))

  head('⑥ 重复保存幂等：同一版本、不建第二版')
  const savedAgain = await appApi.media.saveResult({
    root: ROOT,
    resultBizId: p.resultBizId,
    assetType: 'character',
    assetBizId: charA.bizId,
  })
  ok(savedAgain.reused === true && savedAgain.versionBizId === saved.versionBizId,
    '重复保存返回同一版本（reused=true）', savedAgain.versionBizId)
  const afterAgain = await detailOf('character', charA.bizId)
  ok(afterAgain.versions.length === 1, '重复保存不建第二版', String(afterAgain.versions.length))
  ok(afterAgain.pendingResults.length === 0, '重复保存后 pendingResults 仍为空',
    String(afterAgain.pendingResults.length))

  head('⑦ 第二个资产各自独立（版本号按资产隔离）')
  const b = await generate('character', charB.bizId, '档案室的定妆照，侧逆光。')
  ok(b.job.status === 'succeeded' && Boolean(b.result), '第二个资产也生成了一张可保存的图',
    `${b.job.status}/${b.result?.fileStatus}`)
  const afterGenB = await detailOf('character', charB.bizId)
  ok(afterGenB.pendingResults.length === 1, '第二个资产 pendingResults 有 1 条',
    String(afterGenB.pendingResults.length))
  ok((await detailOf('character', charA.bizId)).pendingResults.length === 0,
    '第一个资产不会因为第二个资产的任务而多出待保存项')
  const savedB = await appApi.media.saveResult({
    root: ROOT,
    resultBizId: afterGenB.pendingResults[0].resultBizId,
    assetType: 'character',
    assetBizId: charB.bizId,
  })
  ok(savedB.versionNo === 1, '第二个资产的版本号从 v001 起（按资产隔离）', String(savedB.versionNo))
  ok(savedB.viewKind === 'portrait', '第二个资产同样从任务快照回填视图', String(savedB.viewKind))
  ok((await detailOf('character', charB.bizId)).pendingResults.length === 0, '第二个资产保存后清空')
  ok(saveLogCount() === 2, '两次保存两条留痕', String(saveLogCount()))

  head('⑧ 资产工作台静态接线（AssetPanel）')
  const SRC = join(process.cwd(), 'src/renderer/src')
  const panel = readFileSync(join(SRC, 'AssetPanel.tsx'), 'utf8')
  const css = readFileSync(join(SRC, 'asset-panel.css'), 'utf8')
  const contract = readFileSync(join(process.cwd(), 'src/shared/ipc-contract.ts'), 'utf8')
  const pendingSrc = readFileSync(join(process.cwd(), 'src/main/project/asset-pending.ts'), 'utf8')
  const assetsSrc = readFileSync(join(process.cwd(), 'src/main/project/media-assets.ts'), 'utf8')
  /** 产品中文文案已迁入语言包；源码只检查 i18n key，中文值单独核对。 */
  const zhRaw = readFileSync(join(process.cwd(), 'src/shared/i18n/locales/zh-CN.json'), 'utf8')
  const zhCN = JSON.parse(zhRaw)
  const tr = (key) => key.split('.').reduce((obj, part) => (obj == null ? undefined : obj[part]), zhCN)
  const fill = (text, vars = {}) => String(text ?? '').replace(/\{\{(\w+)\}\}/g,
    (_, name) => String(vars[name] ?? ''))

  ok(panel.includes("t('assets.pending.title')") && tr('assets.pending.title') === '生成结果（待保存）',
    '中栏有「生成结果（待保存）」区块')
  ok(panel.includes('aria-label={t(\'assets.pending.title\')}'), '区块有 aria-label（可定位、可访问）')
  const headIdx = panel.indexOf('className="asset-middle-head"')
  const blockIdx = panel.indexOf('className="asset-pending"')
  const barIdx = panel.indexOf('className="asset-view-bar"')
  const gridIdx = panel.indexOf('className="asset-img-grid"')
    ok(headIdx > -1 && blockIdx > headIdx && blockIdx < barIdx && blockIdx < gridIdx,
      '区块在中栏图片区（资产头之下、视图栏与图片网格之上），不是顶部页 banner',
      j([headIdx, blockIdx, barIdx]))
      const titleRowIdx = panel.indexOf('className="asset-middle-title-row"')
      const genBtnIdx = panel.indexOf("t('assets.actions.generateImage')", titleRowIdx)
      const importBtnIdx = panel.indexOf("t('assets.actions.importImages')", titleRowIdx)
      const compareBtnIdx = panel.indexOf("t('assets.compare.enter')", titleRowIdx)
      const metaIdx = panel.indexOf('className="asset-meta"', titleRowIdx)
      ok(titleRowIdx > headIdx && titleRowIdx < genBtnIdx && genBtnIdx < importBtnIdx
        && importBtnIdx < compareBtnIdx && compareBtnIdx < metaIdx,
        '资产名后按钮顺序：生成图片 → 导入图片 → 对比图片（同一行、元信息之前）',
        j([titleRowIdx, genBtnIdx, importBtnIdx, compareBtnIdx, metaIdx]))
      ok(!panel.slice(0, titleRowIdx).includes("t('assets.actions.importImages')")
        && !panel.slice(0, titleRowIdx).includes("t('assets.actions.importTitle')"),
        '顶部工具栏不再放导入图片按钮（已移到资产名后的操作区）')
    ok(panel.includes('className="asset-title-actions"')
      && /\.asset-middle-title-row\s*\{[\s\S]*?display:\s*flex/.test(css)
      && /\.asset-title-actions\s*\{[\s\S]*?flex:\s*0 0 auto/.test(css),
      '资产名 + 操作按钮同一行，按钮组不压缩，名字过长时可省略')
    ok(/\.asset-middle-title-row\s*\{[\s\S]*?column-gap:\s*15px[\s\S]*?row-gap:\s*8px/s.test(css),
      '资产名与后方按钮之间预留一个字宽（15px），换行间距 8px')
      ok(!panel.includes('新图片视图') && !zhRaw.includes('新图片视图') && !panel.includes('asset-view-import')
      && !css.includes('.asset-view-import'),
    '移除右上角多余的「新图片视图」下拉（导入弹窗与视图标签仍可指定目标视图）')
    ok(panel.includes('setImportViewKind(kind)') && panel.includes("initialViewKind: importViewKind || defaultViewKind(selected.assetType)"),
      '生成目标视图仍跟随当前视图标签 / 资产类型默认值')
    ok(panel.includes('{pendingResults.length > 0 && ('), '没有待保存结果时整块不渲染')
  ok(panel.includes("window.api.query('media.thumb'"), '缩略图仍走 media.thumb（Renderer 不碰文件）')
  ok(/for \(const p of activeDetail\?\.pendingResults \?\? \[\]\)/.test(panel),
    '缩略图请求包含待保存结果（生成完就能看到图）')
  ok(panel.includes("thumbFailed[relPath]"), '图片读不到时显示明确占位（不静默空白）')

  const saveFnStart = panel.indexOf('async function savePendingResult(')
  const saveAllStart = panel.indexOf('async function saveAllPendingResults(')
  const saveFn = saveFnStart > -1 && saveAllStart > saveFnStart
    ? panel.slice(saveFnStart, saveAllStart)
    : ''
  ok(saveFn.length > 0, '单张保存函数 savePendingResult 存在')
  ok(saveFn.includes('resultBizId: p.resultBizId')
    && saveFn.includes('assetType: sel.assetType')
    && saveFn.includes('assetBizId: sel.assetBizId'),
  '单张保存传 resultBizId + 当前资产（assetType/assetBizId）')
  ok(saveFn.includes("window.api.cmd('media.saveResult'"), '保存仍走 media.saveResult（不自造写库路径）')
  ok(saveFn.includes('...(p.viewKind ? { viewKind: p.viewKind } : {})'),
    '保存时把待保存结果的任务快照 viewKind 一起传下去（R-032 不回退成空）')
  ok(saveFn.includes('await refresh()'), '保存后刷新 detail（图片进入正常版本列表）')
  ok(!saveFn.includes('asset.adopt') && !saveFn.includes('asset.setDefault'),
    '保存不自动采用 / 不自动设默认')
  ok(panel.includes("t('assets.pending.saveAll'") && fill(tr('assets.pending.saveAll'), { count: 3 }) === '全部保存（3）',
    '区块有「全部保存」入口')
  ok(panel.includes("t('assets.pending.saveOne')") && tr('assets.pending.saveOne') === '保存为候选',
    '每张卡片有「保存为候选」按钮')

  const loadStart = panel.indexOf('const loadDetail = useCallback(')
  const loadEnd = panel.indexOf('// 首次 / 换工程')
  const loadFn = loadStart > -1 && loadEnd > loadStart ? panel.slice(loadStart, loadEnd) : ''
  ok(loadFn.length > 0 && !loadFn.includes('media.saveResult') && !loadFn.includes('savePendingResult('),
    '载入详情不会自动保存（R-026：只在用户点击时保存）')

  ok(css.includes('.asset-pending') && css.includes('.asset-pending-list'),
    '样式沿用资产卡片，新增待保存区块样式')
  ok(css.includes('.asset-pending-list > .asset-img-card'), '待保存卡片复用 .asset-img-card')

  ok(contract.includes('pendingResults: AssetPendingResult[]'),
    'AssetDetail 带 pendingResults（复用 asset.detail，不新增写接口）')
  ok(!contract.includes("'asset.pendingResults'"), '没有另造 asset.pendingResults 命令')
  ok(assetsSrc.includes('pendingResults: readPendingResults(db, {'),
    'assetDetail 里挂上只读查询')
  ok(pendingSrc.includes("j.kind = 'image'"), '口径：doc_job.kind = image')
  ok(pendingSrc.includes("r.file_status = 'downloaded'"), '口径：result.file_status = downloaded')
  ok(pendingSrc.includes('FROM doc_media_version v'), '口径：还在 doc_media_version 里查是否已保存')
  ok(pendingSrc.includes('json_extract'), '口径：优先用 json_extract 匹配请求快照')
  ok(pendingSrc.includes('function queryWithoutJson'), '无 JSON1 时有解析后过滤的退路')
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
} finally {
  closeAllSessions()
  for (const d of [ROOT, DATA]) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
  }
  console.log('\n测试数据已删除')
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— 资产工作台能看到并就地保存「刚生成、还没保存」的图（R-026 不变）')
