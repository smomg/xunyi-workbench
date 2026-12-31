#!/usr/bin/env node
/**
 * UI-10 任务中心验收脚本（1–8）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON .cache/ui10-test.mjs
 *
 * 直接调应用层 appApi，不走 IPC、不开窗口。测试工程建在工作区：
 *   .tmp-ui10-a / .tmp-ui10-b / .tmp-ui10-data / .tmp-ui10-fixtures
 * 结束（无论成败）关闭会话、关掉本地测试服务器并删除；不写 %APPDATA%、不碰 app/.userdata。
 */

import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions, withSession } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'
import { mockAdapter, registerProvider, unregisterProvider } from '../src/main/providers/registry.ts'
import { MOCK_PROVIDER_ID, MOCK_IMAGE_MODEL, MOCK_VIDEO_MODEL } from '../src/main/providers/mock.ts'
import { stopAllJobLoops } from '../src/main/jobs/loop.ts'

const ROOT_A = fileURLToPath(new URL('../.tmp-ui10-a', import.meta.url))
const ROOT_B = fileURLToPath(new URL('../.tmp-ui10-b', import.meta.url))
const DATA = fileURLToPath(new URL('../.tmp-ui10-data', import.meta.url))
const FIXTURES = fileURLToPath(new URL('../.tmp-ui10-fixtures', import.meta.url))

/** 任务中心读全局注册表 —— 测试用独立 dataDir，绝不碰真实 %APPDATA% */
setAppMeta({ dataDir: DATA })

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) {
    pass += 1
    console.log(`  ✅ ${name}${detail === undefined ? '' : `　${detail}`}`)
  } else {
    fail += 1
    fails.push(name)
    console.log(`  ❌ ${name}${detail === undefined ? '' : `　${detail}`}`)
  }
}
const head = (t) => console.log(`\n${t}`)

async function catches(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

function countJobs(root) {
  return withSession(root, (db) => Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_job`).get().n ?? 0))
}

async function runToTerminal(root, jobBizId) {
  for (let i = 0; i < 10; i += 1) {
    const job = await appApi.jobs.get({ root, jobBizId })
    if (['succeeded', 'failed', 'cancelled', 'unknown'].includes(job.status)) return job
    await appApi.jobs.runOnce({ root })
  }
  return appApi.jobs.get({ root, jobBizId })
}

/** 本地测试服务：第一次 /flaky.png 返回 404（下载失败），之后返回一张 PNG（重新下载成功） */
let flakyHits = 0
const server = createServer((req, res) => {
  if (req.url.startsWith('/flaky.png')) {
    flakyHits += 1
    if (flakyHits === 1) {
      res.statusCode = 404
      res.end('not found')
      return
    }
    res.setHeader('content-type', 'image/png')
    res.end(PNG)
    return
  }
  res.statusCode = 404
  res.end('not found')
})

let flakyUrl = ''

/** 不支持取消的服务商（用于 §12.1「只有服务商支持取消才显示取消」） */
const NO_CANCEL_PROVIDER = 'no-cancel-provider'
registerProvider({
  providerId: NO_CANCEL_PROVIDER,
  getProviderInfo: () => ({
    providerId: NO_CANCEL_PROVIDER,
    name: '不支持取消的测试服务商',
    protocol: 'mock',
    taskCapability: {
      asyncJob: true,
      query: true,
      cancel: false,
      idempotencyKey: false,
      queryByRequestId: false,
      resultRetentionMs: 3600000,
      costQuery: false,
    },
  }),
  getModelCapabilities: () => [{
    providerId: NO_CANCEL_PROVIDER,
    modelId: 'no-cancel-image',
    kind: 'image',
    textToImage: true,
    imageToImage: false,
    textToVideo: false,
    imageToVideo: false,
    multiReference: false,
    firstLastFrame: false,
    localEdit: false,
    aspectRatios: ['1:1'],
    sizes: [],
    durationsSec: [],
    resolutions: [],
    candidateCount: 1,
    audio: false,
    costEstimate: false,
  }],
  validateRequest: () => ({ ok: true }),
  submitJob: async () => ({ accepted: 'accepted', providerJobId: 'nc-1' }),
  queryJob: async (providerJobId) => ({ state: 'running', providerJobId, progress: 50 }),
  cancelJob: async () => ({ cancelled: false, note: '该服务商不支持取消' }),
  fetchResult: async () => [],
  testConnection: async () => ({ ok: true, message: 'ok', latencyMs: 0 }),
})

/** 单条提交用：queue-image 受理后停在排队中；invalid-image 校验失败（提交失败保持待提交） */
const SUBMIT_TEST_PROVIDER = 'submit-test-provider'
function submitTestModel(modelId) {
  return {
    providerId: SUBMIT_TEST_PROVIDER,
    modelId,
    kind: 'image',
    textToImage: true,
    imageToImage: false,
    textToVideo: false,
    imageToVideo: false,
    multiReference: false,
    firstLastFrame: false,
    localEdit: false,
    aspectRatios: ['1:1'],
    sizes: [],
    durationsSec: [],
    resolutions: [],
    candidateCount: 1,
    audio: false,
    costEstimate: false,
  }
}
registerProvider({
  providerId: SUBMIT_TEST_PROVIDER,
  getProviderInfo: () => ({
    providerId: SUBMIT_TEST_PROVIDER,
    name: '单条提交测试服务商',
    protocol: 'mock',
    taskCapability: {
      asyncJob: true,
      query: true,
      cancel: false,
      idempotencyKey: false,
      queryByRequestId: false,
      resultRetentionMs: 3600000,
      costQuery: false,
    },
  }),
  getModelCapabilities: () => [
    submitTestModel('queue-image'),
    submitTestModel('invalid-image'),
  ],
  validateRequest: (req) => (req.modelId === 'invalid-image'
    ? { ok: false, code: 'invalid_request', message: '测试服务商拒绝该请求' }
    : { ok: true }),
  submitJob: async () => ({ accepted: 'accepted', providerJobId: 'submit-test-1' }),
  queryJob: async (providerJobId) => ({ state: 'pending', providerJobId, progress: 0 }),
  cancelJob: async () => ({ cancelled: false, note: '测试服务商不支持取消' }),
  fetchResult: async () => [],
  testConnection: async () => ({ ok: true, message: 'ok', latencyMs: 0 }),
})

for (const dir of [ROOT_A, ROOT_B, DATA, FIXTURES]) rmSync(dir, { recursive: true, force: true })
mkdirSync(FIXTURES, { recursive: true })

try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  flakyUrl = `http://127.0.0.1:${server.address().port}/flaky.png`
  mockAdapter.setLatency(0)
  mockAdapter.setBehavior('success')
  mockAdapter.setResultUrl(null)
  mockAdapter.setResultFormat('url')

  head('① 两个项目各建任务 → 跨项目聚合 / 项目名 / 筛选')
  await appApi.project.create({ root: ROOT_A, name: '项目甲' })
  await appApi.project.create({ root: ROOT_B, name: '项目乙' })

  const ep = await appApi.workbench.createEpisode({ root: ROOT_A, title: '第一集' })
  const scene = await appApi.workbench.createScene({
    root: ROOT_A,
    episodeBizId: ep.episodeBizId,
    name: '雨夜门口',
  })
  const shot = await appApi.workbench.createShot({
    root: ROOT_A,
    episodeBizId: ep.episodeBizId,
    sceneOccurrenceBizId: scene.sceneOccurrenceBizId,
  })
  await appApi.workbench.updateShot({
    root: ROOT_A,
    shotBizId: shot.shotBizId,
    fields: { description: '她推门进入房间，雨水顺着伞沿滴落。', duration: 5 },
  })
  const charA = await appApi.asset.create({ root: ROOT_A, assetType: 'character', name: '女主' })
  const charB = await appApi.asset.create({ root: ROOT_B, assetType: 'character', name: '男主' })

  const VIDEO_PROMPT = '镜头缓缓推进，雨水落下，电影感光效。'
  const videoJob = await appApi.jobs.create({
    root: ROOT_A,
    kind: 'video',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_VIDEO_MODEL,
    episodeBizId: ep.episodeBizId,
    shotBizId: shot.shotBizId,
    request: {
      prompt: VIDEO_PROMPT,
      duration: 5,
      aspectRatio: '16:9',
      resolution: '720p',
      assetType: 'shot',
      assetBizId: shot.shotBizId,
      shot: {
        bizId: shot.shotBizId,
        shotNumber: 1,
        episodeBizId: ep.episodeBizId,
        description: '她推门进入房间',
      },
    },
  })
  const videoDone = await runToTerminal(ROOT_A, videoJob.bizId)
  ok(videoDone.status === 'succeeded', '项目甲视频任务成功', videoDone.status)

  const IMAGE_PROMPT = '雨夜门口，蓝色雨伞，电影感，特写。'
  const imageJob = await appApi.jobs.create({
    root: ROOT_B,
    kind: 'image',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    request: { prompt: IMAGE_PROMPT, aspectRatio: '16:9', n: 1, assetType: 'character', assetBizId: charB.bizId },
  })
  const imageDone = await runToTerminal(ROOT_B, imageJob.bizId)
  ok(imageDone.status === 'succeeded', '项目乙图片任务成功', imageDone.status)

  const all = await appApi.taskCenter.list({})
  ok(all.rows.length === 2 && all.total === 2, '列表聚合两个项目共 2 条', `rows=${all.rows.length} total=${all.total}`)
  const rowVideo = all.rows.find((r) => r.projectPath === ROOT_A && r.jobBizId === videoJob.bizId)
  const rowImage = all.rows.find((r) => r.projectPath === ROOT_B && r.jobBizId === imageJob.bizId)
  ok(rowVideo?.projectName === '项目甲', '视频任务项目名 = 项目甲', rowVideo?.projectName)
  ok(rowImage?.projectName === '项目乙', '图片任务项目名 = 项目乙', rowImage?.projectName)
  ok(rowVideo?.type === 'video' && rowImage?.type === 'image', '类型正确', `${rowVideo?.type}/${rowImage?.type}`)
  ok(rowVideo?.content.summary.includes('第01集') && rowVideo?.content.summary.includes('第01场') &&
    rowVideo?.content.summary.includes('01-001'), '视频内容含分集/场次/镜头号', rowVideo?.content.summary)
  ok(rowImage?.content.summary === '男主', '图片内容为资产名', rowImage?.content.summary)
  ok(all.projects.length === 2 && all.projects.every((p) => p.available), '项目下拉含 2 个可访问项目', String(all.projects.length))

  const byProjectA = await appApi.taskCenter.list({ projectPath: ROOT_A })
  ok(byProjectA.total === 1 && byProjectA.rows[0].projectPath === ROOT_A, '项目筛选生效', `total=${byProjectA.total}`)
  const byTypeImage = await appApi.taskCenter.list({ type: 'image' })
  ok(byTypeImage.total === 1 && byTypeImage.rows[0].jobBizId === imageJob.bizId, '类型筛选（图片）', `total=${byTypeImage.total}`)
  const byTypeVideo = await appApi.taskCenter.list({ type: 'video' })
  ok(byTypeVideo.total === 1 && byTypeVideo.rows[0].jobBizId === videoJob.bizId, '类型筛选（视频）', `total=${byTypeVideo.total}`)
  const byStatus = await appApi.taskCenter.list({ status: 'succeeded' })
  ok(byStatus.total === 2, '状态筛选（成功）', `total=${byStatus.total}`)
  const noneFailed = await appApi.taskCenter.list({ status: 'failed' })
  ok(noneFailed.total === 0, '状态筛选（失败）为空', `total=${noneFailed.total}`)
  const timeFiltered = await appApi.taskCenter.list({ timeFrom: Date.now() - 3600_000 })
  ok(timeFiltered.total === 2, '时间筛选（最近 1 小时）', `total=${timeFiltered.total}`)
  const timeEmpty = await appApi.taskCenter.list({ timeTo: Date.now() - 86_400_000 })
  ok(timeEmpty.total === 0, '时间筛选（昨天以前）为空', `total=${timeEmpty.total}`)

  head('② keyword：命中任务 ID / 服务商任务 ID / 镜头号 / 资产名 / 提示词；不搜结果内容')
  // JOB 编号在各自项目库内独立（JOB_000001），全局不唯一；加一条让编号在跨项目范围内唯一
  const uniqueJob = await appApi.jobs.create({
    root: ROOT_A,
    kind: 'image',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    request: { prompt: '唯一编号任务', assetType: 'character', assetBizId: charA.bizId },
  })
  await runToTerminal(ROOT_A, uniqueJob.bizId)
  ok(uniqueJob.bizId !== videoJob.bizId, '新任务编号在本项目内递增', uniqueJob.bizId)

  const videoRowDetail = await appApi.jobs.get({ root: ROOT_A, jobBizId: videoJob.bizId })
  const kwJob = await appApi.taskCenter.list({ keyword: uniqueJob.bizId })
  ok(kwJob.total === 1 && kwJob.rows[0].jobBizId === uniqueJob.bizId, '命中任务 ID', `total=${kwJob.total}`)
  const kwProvider = await appApi.taskCenter.list({ keyword: videoRowDetail.providerJobId })
  ok(kwProvider.total === 1 && kwProvider.rows[0].jobBizId === videoJob.bizId, '命中服务商任务 ID', `total=${kwProvider.total}`)
  const kwShot = await appApi.taskCenter.list({ keyword: '01-001' })
  ok(kwShot.total === 1 && kwShot.rows[0].jobBizId === videoJob.bizId, '命中镜头号 01-001', `total=${kwShot.total}`)
  const kwAsset = await appApi.taskCenter.list({ keyword: '男主' })
  ok(kwAsset.total === 1 && kwAsset.rows[0].jobBizId === imageJob.bizId, '命中资产名', `total=${kwAsset.total}`)
  const kwPrompt = await appApi.taskCenter.list({ keyword: '蓝色雨伞' })
  ok(kwPrompt.total === 1 && kwPrompt.rows[0].jobBizId === imageJob.bizId, '命中提示词摘要', `total=${kwPrompt.total}`)
  const kwResultContent = await appApi.taskCenter.list({ keyword: 'mock://results' })
  ok(kwResultContent.total === 0, '不检索结果视频/文件内容', `total=${kwResultContent.total}`)

  head('③ summary 五数（状态未知不计失败、已取消不计运行中）')
  mockAdapter.setBehavior('generation_failed')
  const failedJob = await appApi.jobs.create({
    root: ROOT_A,
    kind: 'image',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    request: { prompt: '失败任务', assetType: 'character', assetBizId: charA.bizId },
  })
  const failedDone = await runToTerminal(ROOT_A, failedJob.bizId)
  ok(failedDone.status === 'failed', '构造失败任务', failedDone.status)

  mockAdapter.setBehavior('unknown_state')
  const unknownJob = await appApi.jobs.create({
    root: ROOT_A,
    kind: 'image',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    request: { prompt: '状态未知任务', assetType: 'character', assetBizId: charA.bizId },
  })
  const unknownDone = await runToTerminal(ROOT_A, unknownJob.bizId)
  ok(unknownDone.status === 'unknown', '构造状态未知任务', unknownDone.status)
  mockAdapter.setBehavior('success')

  const runningJob = await appApi.jobs.create({
    root: ROOT_A,
    kind: 'video',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_VIDEO_MODEL,
    episodeBizId: ep.episodeBizId,
    shotBizId: shot.shotBizId,
    request: {
      prompt: '运行中任务',
      duration: 5,
      aspectRatio: '16:9',
      assetType: 'shot',
      assetBizId: shot.shotBizId,
    },
  })
  await appApi.jobs.runOnce({ root: ROOT_A })
  const runningNow = await appApi.jobs.get({ root: ROOT_A, jobBizId: runningJob.bizId })
  ok(runningNow.status === 'generating', '构造生成中任务', runningNow.status)

  const pendingJob = await appApi.jobs.create({
    root: ROOT_A,
    kind: 'image',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    request: { prompt: '待取消任务', assetType: 'character', assetBizId: charA.bizId },
  })
  await appApi.jobs.cancel({ root: ROOT_A, jobBizId: pendingJob.bizId })
  const cancelledRow = await appApi.taskCenter.list({ status: 'cancelled' })
  ok(cancelledRow.total === 1, '构造已取消任务', `total=${cancelledRow.total}`)

  const countBeforeRefresh = countJobs(ROOT_A)
  const refreshed = await appApi.taskCenter.refresh({ projectPath: ROOT_A, jobBizIds: [unknownJob.bizId] })
  ok(refreshed.queried === 1 && refreshed.updated === 0, 'refresh 只查询未完成任务（状态未变）', JSON.stringify(refreshed))
  const unknownAfterRefresh = await appApi.jobs.get({ root: ROOT_A, jobBizId: unknownJob.bizId })
  ok(unknownAfterRefresh.status === 'unknown', 'refresh 不把状态未知判成失败', unknownAfterRefresh.status)
  ok(countJobs(ROOT_A) === countBeforeRefresh, 'refresh 不重新提交（任务数不变）', String(countJobs(ROOT_A)))

  const sum = await appApi.taskCenter.summary({})
  ok(sum.all === 7, '全部 = 7', String(sum.all))
  ok(sum.succeeded === 3, '成功 = 3', String(sum.succeeded))
  ok(sum.failed === 1, '失败 = 1（状态未知不计入失败）', String(sum.failed))
  ok(sum.unknown === 1, '状态未知 = 1', String(sum.unknown))
  ok(sum.running === 1, '运行中 = 1（已取消不计入运行中）', String(sum.running))
  ok(sum.cancelled === 1, '已取消 = 1（单列，不混进 5 个统计）', String(sum.cancelled))
  ok(sum.succeeded + sum.failed + sum.unknown + sum.cancelled + sum.running === sum.all, '五数 + 已取消 = 全部')

  head('④ detail：快照 / 结果 / attempts')
  const detail = await appApi.taskCenter.detail({ projectPath: ROOT_A, jobBizId: videoJob.bizId })
  ok(detail.snapshot !== null && detail.snapshot.prompt === VIDEO_PROMPT, '详情返回提交时快照', String(detail.snapshot?.prompt).slice(0, 24))
  ok(detail.input.some((p) => p.name === '视频提示词' && p.value === VIDEO_PROMPT), '输入信息含视频提示词')
  ok(detail.input.some((p) => p.name === '视频时长' && p.value === '5'), '输入信息含视频时长')
  ok(detail.params.some((p) => p.name === '模型 ID' && p.value === MOCK_VIDEO_MODEL), '模型参数含模型 ID')
  ok(detail.params.some((p) => p.name === '服务商 ID' && p.value === MOCK_PROVIDER_ID), '模型参数含服务商 ID')
  ok(detail.results.length === 1, '结果 1 条', String(detail.results.length))
  ok(detail.results[0].fileStatus === 'download_failed', '任务成功但文件下载失败（两层状态分开）', detail.results[0].fileStatus)
  ok(detail.results[0].bytesDownloaded === 0 && detail.results[0].totalBytes === null,
    '下载未开始：进度 0、总大小未知（只显示真实值）',
    `${detail.results[0].bytesDownloaded}/${detail.results[0].totalBytes}`)
  ok(detail.results[0].resumable === false, '无 .part 时不可「继续下载」')
  ok(detail.attempts.length >= 2, 'attempts 记录提交与查询', String(detail.attempts.length))
  ok(detail.error === null, '成功任务没有错误段')

  const failedDetail = await appApi.taskCenter.detail({ projectPath: ROOT_A, jobBizId: failedJob.bizId })
  ok(failedDetail.error !== null && failedDetail.error.errorType !== null, '失败详情含错误类型', failedDetail.error?.errorType)

  head('⑤ retry：建新任务、原任务不变；输入失效拒绝')
  mockAdapter.setBehavior('generation_failed')
  const retrySource = await appApi.jobs.create({
    root: ROOT_B,
    kind: 'image',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    request: { prompt: '重试来源任务', assetType: 'character', assetBizId: charB.bizId },
  })
  const retryFailed = await runToTerminal(ROOT_B, retrySource.bizId)
  ok(retryFailed.status === 'failed', '准备失败任务', retryFailed.status)
  mockAdapter.setBehavior('success')
  const jobCountBeforeRetry = countJobs(ROOT_B)

  const retried = await appApi.taskCenter.retry({ projectPath: ROOT_B, jobBizId: retrySource.bizId })
  ok(retried.jobBizId !== retrySource.bizId && retried.sourceJobBizId === retrySource.bizId, '创建了新任务并记录来源', `${retried.sourceJobBizId} → ${retried.jobBizId}`)
  const sourceAfter = await appApi.jobs.get({ root: ROOT_B, jobBizId: retrySource.bizId })
  ok(sourceAfter.status === 'failed', '原任务保持失败不变', sourceAfter.status)
  const newJobRow = await appApi.jobs.get({ root: ROOT_B, jobBizId: retried.jobBizId })
  ok(newJobRow.request?.retriedFrom === retrySource.bizId, '新任务快照记 retriedFrom')
  ok(countJobs(ROOT_B) === jobCountBeforeRetry + 1, '任务数 +1（不是覆盖）', String(countJobs(ROOT_B)))

  // 输入文件失效：先建一个失败任务（带参考图），再删掉参考图文件
  const pngPath = join(FIXTURES, 'ref.png')
  writeFileSync(pngPath, PNG)
  await appApi.asset.importImages({
    root: ROOT_B,
    assetType: 'character',
    assetBizId: charB.bizId,
    files: [pngPath],
  })
  const charDetail = await appApi.asset.detail({ root: ROOT_B, assetType: 'character', assetBizId: charB.bizId })
  const refVersion = charDetail.versions.find((v) => v.mediaKind === 'image')
  ok(refVersion !== undefined, '参考图版本已导入', refVersion?.bizId)
  mockAdapter.setBehavior('generation_failed')
  const invalidSource = await appApi.jobs.create({
    root: ROOT_B,
    kind: 'image',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    request: {
      prompt: '输入失效任务',
      assetType: 'character',
      assetBizId: charB.bizId,
      referenceImages: [{ bizId: refVersion.bizId, relPath: refVersion.relPath }],
    },
  })
  const invalidFailed = await runToTerminal(ROOT_B, invalidSource.bizId)
  ok(invalidFailed.status === 'failed', '输入失效来源任务失败', invalidFailed.status)
  mockAdapter.setBehavior('success')
  rmSync(join(ROOT_B, ...refVersion.relPath.split('/')), { force: true })
  const countBeforeInvalid = countJobs(ROOT_B)
  const invalidRetry = await catches(() => appApi.taskCenter.retry({ projectPath: ROOT_B, jobBizId: invalidSource.bizId }))
  ok(invalidRetry?.code === 'inputFileMissing', '输入文件失效 → 拒绝重试', invalidRetry?.code)
  ok(countJobs(ROOT_B) === countBeforeInvalid, '拒绝时没有建任务', String(countJobs(ROOT_B)))

  head('⑥ cancel：不支持时不显示 / 报错且状态保持；支持时取消成功')
  const noCancelJob = await appApi.jobs.create({
    root: ROOT_B,
    kind: 'image',
    providerId: NO_CANCEL_PROVIDER,
    modelId: 'no-cancel-image',
    request: { prompt: '不支持取消的任务' },
  })
  await appApi.jobs.runOnce({ root: ROOT_B })
  const noCancelRow = await appApi.taskCenter.list({ projectPath: ROOT_B, keyword: noCancelJob.bizId })
  ok(noCancelRow.rows.length === 1 && noCancelRow.rows[0].cancelable === false, '服务商不支持 → 行上不可取消（界面不显示）', String(noCancelRow.rows[0]?.cancelable))
  const noCancelErr = await catches(() => appApi.taskCenter.cancel({ projectPath: ROOT_B, jobBizId: noCancelJob.bizId }))
  ok(noCancelErr?.code === 'unsupported', '服务商不支持 → 取消报错', noCancelErr?.code)
  const noCancelAfter = await appApi.jobs.get({ root: ROOT_B, jobBizId: noCancelJob.bizId })
  ok(noCancelAfter.status === 'generating', '取消失败保留原状态', noCancelAfter.status)

  const runningRow = await appApi.taskCenter.list({ projectPath: ROOT_A, keyword: runningJob.bizId })
  ok(runningRow.rows[0]?.cancelable === true, 'mock 服务商支持取消 → 行上可取消')
  const cancelResult = await appApi.taskCenter.cancel({ projectPath: ROOT_A, jobBizId: runningJob.bizId })
  ok(cancelResult.status === 'cancelled', '取消成功 → 已取消', cancelResult.status)
  const cancelledAfter = await appApi.jobs.get({ root: ROOT_A, jobBizId: runningJob.bizId })
  ok(cancelledAfter.status === 'cancelled', '状态落库为已取消', cancelledAfter.status)

  head('⑦ redownload：下载失败 → 成功；不新增任务')
  mockAdapter.setResultUrl(flakyUrl)
  const flakyJob = await appApi.jobs.create({
    root: ROOT_B,
    kind: 'image',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    request: { prompt: '重新下载测试', assetType: 'character', assetBizId: charB.bizId },
  })
  const flakyDone = await runToTerminal(ROOT_B, flakyJob.bizId)
  const flakyDetail = await appApi.taskCenter.detail({ projectPath: ROOT_B, jobBizId: flakyJob.bizId })
  ok(flakyDone.status === 'succeeded', '任务成功（文件下载失败）', flakyDone.status)
  ok(flakyDetail.results[0]?.fileStatus === 'download_failed', '首次下载失败记录在结果上', flakyDetail.results[0]?.fileStatus)
  ok(flakyDetail.results[0]?.bytesDownloaded === 0 && flakyDetail.results[0]?.resumable === false,
    '404 没有留下 .part：进度 0、不可续传',
    `${flakyDetail.results[0]?.bytesDownloaded}/${flakyDetail.results[0]?.resumable}`)

  const countBeforeRedownload = countJobs(ROOT_B)
  const redownload = await appApi.taskCenter.redownload({ projectPath: ROOT_B, jobBizId: flakyJob.bizId })
  ok(redownload.downloaded === 1 && redownload.failed === 0, '重新下载成功 1 条', `downloaded=${redownload.downloaded}`);
  ok(redownload.results[0]?.fileStatus === 'downloaded', '结果文件状态 → 已下载', redownload.results[0]?.fileStatus)
  ok(redownload.results[0]?.bytesDownloaded === 0,
    '下载完成后进度清零（界面行只显示真实值）', String(redownload.results[0]?.bytesDownloaded))
  ok(redownload.results[0]?.resumable === false, '已下载结果不再显示「继续下载」')
  ok(countJobs(ROOT_B) === countBeforeRedownload, '没有新增任务', `${countBeforeRedownload} → ${countJobs(ROOT_B)}`)
  const afterJob = await appApi.jobs.get({ root: ROOT_B, jobBizId: flakyJob.bizId })
  ok(afterJob.status === 'succeeded', '任务状态保持成功（不重新生成）', afterJob.status)
  const localPath = redownload.results[0]?.localPath
  ok(localPath && existsSync(join(ROOT_B, ...localPath.split('/'))), '结果文件已经落盘', localPath)
  const savedBytes = localPath ? readFileSync(join(ROOT_B, ...localPath.split('/'))).length : 0
  ok(savedBytes === PNG.length, '落盘内容与下载内容一致', String(savedBytes))
  mockAdapter.setResultUrl(null)

  const hideResult = await appApi.taskCenter.hideCompleted({ projectPath: ROOT_B })
  ok(hideResult.hidden >= 1, '清理已完成展示记录', String(hideResult.hidden))
  const afterHide = await appApi.taskCenter.list({ projectPath: ROOT_B })
  ok(afterHide.rows.every((r) => r.status !== 'succeeded' && r.status !== 'cancelled'), '已完成任务从列表隐藏')
  const rawCount = countJobs(ROOT_B)
  ok(rawCount === countBeforeRedownload, '隐藏不删除任务记录', String(rawCount))
  const restore = await appApi.taskCenter.hideCompleted({ hidden: false })
  ok(restore.hiddenCount === 0, '恢复展示', String(restore.hiddenCount))

  head('⑧ submitOne：只提交这一条 pending；失败保持待提交')
  const pendingA = await appApi.jobs.create({
    root: ROOT_A,
    kind: 'image',
    providerId: SUBMIT_TEST_PROVIDER,
    modelId: 'queue-image',
    request: { prompt: '待提交任务 A' },
  })
  const pendingB = await appApi.jobs.create({
    root: ROOT_A,
    kind: 'image',
    providerId: SUBMIT_TEST_PROVIDER,
    modelId: 'queue-image',
    request: { prompt: '待提交任务 B' },
  })
  const countBeforeSubmitOne = countJobs(ROOT_A)
  const submitOne = await appApi.taskCenter.submitOne({
    projectPath: ROOT_A,
    jobBizId: pendingA.bizId,
  })
  ok(submitOne.jobBizId === pendingA.bizId && submitOne.status === 'queued',
    '提交指定任务 → 排队中', `${submitOne.jobBizId}/${submitOne.status}`)
  const aAfterSubmit = await appApi.jobs.get({ root: ROOT_A, jobBizId: pendingA.bizId })
  const bAfterSubmit = await appApi.jobs.get({ root: ROOT_A, jobBizId: pendingB.bizId })
  ok(aAfterSubmit.status === 'queued', '该条离开待提交（排队中）', aAfterSubmit.status)
  ok(bAfterSubmit.status === 'pending', '另一条 pending 不受影响（不像 runOnce 连带提交）', bAfterSubmit.status)
  ok(countJobs(ROOT_A) === countBeforeSubmitOne, '没有新建任务（只提交已有这一条）', String(countJobs(ROOT_A)))

  const submitAgain = await catches(() => appApi.taskCenter.submitOne({
    projectPath: ROOT_A,
    jobBizId: pendingA.bizId,
  }))
  ok(submitAgain?.code === 'badState', '非待提交 → 拒绝并给状态原因', submitAgain?.message)
  const aAfterAgain = await appApi.jobs.get({ root: ROOT_A, jobBizId: pendingA.bizId })
  ok(aAfterAgain.status === 'queued', '拒绝时原状态不变', aAfterAgain.status)

  const invalidPending = await appApi.jobs.create({
    root: ROOT_A,
    kind: 'image',
    providerId: SUBMIT_TEST_PROVIDER,
    modelId: 'invalid-image',
    request: { prompt: '校验失败任务' },
  })
  const submitInvalid = await catches(() => appApi.taskCenter.submitOne({
    projectPath: ROOT_A,
    jobBizId: invalidPending.bizId,
  }))
  ok(submitInvalid !== null && /待提交/.test(submitInvalid.message), '提交失败给出原因', submitInvalid?.message)
  const invalidAfter = await appApi.jobs.get({ root: ROOT_A, jobBizId: invalidPending.bizId })
  ok(invalidAfter.status === 'pending', '提交失败保留 pending（不变成 failed）', invalidAfter.status)

  head('⑨ 暂停后续提交 / 恢复队列（V1 清单 G）')
  const q0 = await appApi.taskCenter.queueState({})
  ok(q0.paused === false, '默认未暂停')

  // 暂停前先让一条任务进入运行中（验证「运行中任务继续」）
  const runningWhilePaused = await appApi.jobs.create({
    root: ROOT_A,
    kind: 'video',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_VIDEO_MODEL,
    episodeBizId: ep.episodeBizId,
    shotBizId: shot.shotBizId,
    request: {
      prompt: '队列暂停时继续运行的任务',
      duration: 5,
      aspectRatio: '16:9',
      assetType: 'shot',
      assetBizId: shot.shotBizId,
    },
  })
  await appApi.jobs.runOnce({ root: ROOT_A })
  const runningBefore = await appApi.jobs.get({ root: ROOT_A, jobBizId: runningWhilePaused.bizId })
  ok(runningBefore.status === 'generating', '准备一条运行中任务', runningBefore.status)

  const paused = await appApi.taskCenter.pauseQueue({})
  ok(paused.paused === true, '暂停后续提交')
  const settingsOnDisk = JSON.parse(readFileSync(join(DATA, 'app-settings.json'), 'utf8'))
  ok(settingsOnDisk.queuePaused === true, '暂停开关写在应用级设置（跨项目）')

  const pendingPaused = await appApi.jobs.create({
    root: ROOT_A,
    kind: 'image',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    request: { prompt: '暂停期间保持待提交', assetType: 'character', assetBizId: charA.bizId },
  })
  const runPaused = await appApi.jobs.runOnce({ root: ROOT_A })
  ok(runPaused.queuePaused === true && runPaused.processed === 0,
    '暂停时 pending 不提交', `processed=${runPaused.processed}`)
  const pendingAfterPause = await appApi.jobs.get({ root: ROOT_A, jobBizId: pendingPaused.bizId })
  ok(pendingAfterPause.status === 'pending', 'pending 保持待提交', pendingAfterPause.status)

  const runningAfterPause = await appApi.jobs.get({ root: ROOT_A, jobBizId: runningWhilePaused.bizId })
  ok(runningAfterPause.status !== 'generating', '运行中任务继续推进（不因暂停停住）',
    runningAfterPause.status)

  const submitBlocked = await catches(() => appApi.taskCenter.submitOne({
    projectPath: ROOT_A,
    jobBizId: pendingPaused.bizId,
  }))
  ok(submitBlocked?.code === 'queuePaused', '暂停时单条提交被拒（明确原因）', submitBlocked?.code)
  const stillPending = await appApi.jobs.get({ root: ROOT_A, jobBizId: pendingPaused.bizId })
  ok(stillPending.status === 'pending', '被拒后任务仍待提交', stillPending.status)

  const resumed = await appApi.taskCenter.resumeQueue({})
  ok(resumed.paused === false, '恢复队列')
  const runResumed = await appApi.jobs.runOnce({ root: ROOT_A })
  ok(runResumed.queuePaused === false, '恢复后本轮不再标记暂停')
  const submittedAfterResume = await appApi.jobs.get({ root: ROOT_A, jobBizId: pendingPaused.bizId })
  ok(submittedAfterResume.status !== 'pending', '恢复后 pending 重新提交',
    submittedAfterResume.status)

  // 收尾：只取消仍未提交的任务（服务商可能不支持取消已提交任务）
  for (const id of [pendingB.bizId, invalidPending.bizId]) {
    try {
      const j = await appApi.jobs.get({ root: ROOT_A, jobBizId: id })
      if (j.status === 'pending' || !j.providerJobId) {
        await appApi.jobs.cancel({ root: ROOT_A, jobBizId: id })
      }
    } catch { /* 已进入不可取消状态就跳过 */ }
  }
  stopAllJobLoops()
} finally {
  stopAllJobLoops()
  closeAllSessions()
  await new Promise((resolve) => server.close(resolve))
  try { unregisterProvider(NO_CANCEL_PROVIDER) } catch { /* ignore */ }
  try { unregisterProvider(SUBMIT_TEST_PROVIDER) } catch { /* ignore */ }
  for (const dir of [ROOT_A, ROOT_B, DATA, FIXTURES]) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log(`失败项：${fails.join('、')}`)
  process.exit(1)
}
console.log('✅ PASS —— UI-10 任务中心（跨项目聚合 / 筛选 / 详情 / 重试 / 取消 / 重新下载）')
