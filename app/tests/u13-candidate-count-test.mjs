#!/usr/bin/env node
/**
 * U13-候选数：移除「一次候选数」能力项 + 生成页 1/2/4 不受 candidateCount 限制
 * + N 张由**任务层**拆成 N 条 n=1 任务（适配器不再拆请求，问题 6）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/u13-candidate-count-test.mjs
 *
 * 覆盖：
 *   ① 设置能力编辑器没有候选数字段，保存不再提交 candidateCount（静态断言）
 *   ② 旧 providers.json（缺字段 / 非法值）读取不崩，内部按 1 兼容；能力摘要不再展示候选数
 *   ③ 适配器：n=1 → 只调 1 次；n=2 → 明确拒绝（不把单任务拆成多次请求）
 *   ④ 任务层：n=2 = 2 条 n=1 任务，各 1 条结果；一条失败不拖累另一条
 *   ⑤ UI-07 不再有 maxCount / 按 candidateCount 禁用 2/4 的逻辑（静态断言）
 *
 * 不联网（假 fetch 与 data URL 图片）；临时数据只写 `app/.cache/u13-cand-*`。
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const DATA = join(APP, '.cache', `u13-cand-data-${STAMP}`)
const ROOT = join(APP, '.cache', `u13-cand-proj-${STAMP}`)
mkdirSync(DATA, { recursive: true })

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
async function caught(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const PNG_HEAD = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
let pngSeq = 0
function uniquePngDataUrl() {
  pngSeq += 1
  const bytes = Buffer.concat([PNG_HEAD, Buffer.from(`-u13-cand-${pngSeq}-${Date.now()}`)])
  return `data:image/png;base64,${bytes.toString('base64')}`
}

const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'u13-cand-test', version: '0.0.0-test', dataDir: DATA })

const { appApi, closeAllSessions, closeSession } = await import('../src/main/api/index.ts')
const { OpenAIImageAdapter } = await import('../src/main/providers/openai-image.ts')
const { ProviderError } = await import('../src/main/providers/types.ts')
const { capabilitySummary, readProviderStore } = await import('../src/main/providers/config.ts')
const { registerProvider, unregisterProvider } = await import('../src/main/providers/registry.ts')

const RENDERER = join(APP, 'src', 'renderer', 'src')
const read = (p) => readFileSync(p, 'utf8')
const zh = JSON.parse(read(join(APP, 'src', 'shared', 'i18n', 'locales', 'zh-CN.json')))

try {
  // -------------------------------------------------------------------------
  // ① 设置：能力编辑器移除候选数
  // -------------------------------------------------------------------------
  head('① 设置能力编辑器：没有候选数字段，保存不提交 candidateCount')
  const settings = read(join(RENDERER, 'ModelApiSettings.tsx'))
  ok(!/label="一次候选数"/.test(settings), '能力编辑器无「一次候选数」输入')
  ok(!/setCandidateCount/.test(settings), '编辑器没有候选数状态')
  ok(!/candidateCount\s*:/.test(settings), '保存的能力对象不含 candidateCount 字段')
  ok(/settings\.modelApi\.capEditor\.bottomHint/.test(settings)
    && /手动配置/.test(zh.settings?.modelApi?.capEditor?.bottomHint ?? '')
    && /尚未验证/.test(zh.settings?.modelApi?.capEditor?.bottomHint ?? ''),
    '界面保留手动配置与未验证提示，不再展示废弃实现细节')
  const contract = read(join(APP, 'src', 'shared', 'ipc-contract.ts'))
  ok(/candidateCount\?: number/.test(contract), '能力视图里 candidateCount 改为可选（兼容旧配置）')
  ok(!/maxCount: number/.test(contract), '图片模型选项不再暴露 maxCount')

  // -------------------------------------------------------------------------
  // ② 旧配置读取不崩
  // -------------------------------------------------------------------------
  head('② 旧 providers.json：缺候选数 / 非法值都按 1 读取，不崩')
  const legacyProvider = {
    id: 'u13-cand-legacy',
    name: '旧配置服务商',
    type: 'openai-compatible',
    baseUrl: 'https://legacy.invalid/v1',
    authType: 'none',
    credentialRef: 'provider.u13-cand-legacy.apiKey',
    defaultModelId: null,
    note: '',
    timeoutMs: 5000,
    createdAt: 1,
    updatedAt: 1,
    lastTest: null,
  }
  const legacyBase = {
    providerId: legacyProvider.id,
    displayName: '旧模型',
    kind: 'image',
    disabled: false,
    capabilitySource: 'manual',
    capabilityVerified: true,
    verifiedAt: 1,
    note: '',
    createdAt: 1,
    updatedAt: 1,
  }
  writeFileSync(join(DATA, 'providers.json'), JSON.stringify({
    version: 2,
    providers: [legacyProvider],
    models: [
      {
        ...legacyBase,
        modelId: 'legacy-missing-count',
        // 旧数据可能没有这个字段
        capabilities: { textToImage: true, aspectRatios: ['1:1'], sizes: ['1024x1024'] },
      },
      {
        ...legacyBase,
        modelId: 'legacy-bad-count',
        // 旧数据可能写坏
        capabilities: { textToImage: true, candidateCount: 0, aspectRatios: ['1:1'], sizes: ['1024x1024'] },
      },
    ],
    defaults: { image: null, video: null },
  }, null, 2), 'utf8')

  const legacyStore = readProviderStore()
  ok(legacyStore.models.length === 2, '旧配置读到 2 个模型', String(legacyStore.models.length))
  ok(legacyStore.models.every((m) => m.capabilities.candidateCount === 1),
    '缺失 / 非法 candidateCount 都按 1 兼容',
    legacyStore.models.map((m) => m.capabilities.candidateCount).join(','))
  ok(legacyStore.models.every((m) => !capabilitySummary('image', m.capabilities).some((s) => s.startsWith('候选'))),
    '能力摘要不再展示候选数')
  rmSync(join(DATA, 'providers.json'), { force: true })

  // -------------------------------------------------------------------------
  // ③ 适配器不再拆请求：单任务只接受 n=1
  // -------------------------------------------------------------------------
  head('③ 适配器：n=1 → 一次请求；n=2 → 明确拒绝（张数由任务层拆成多条任务）')
  const ADAPTER_PROVIDER = 'u13-cand-adapter'
  const ADAPTER_MODEL = 'u13-cand-img'

  function makeAdapter(fetchImpl, providerId = ADAPTER_PROVIDER, modelId = ADAPTER_MODEL) {
    return new OpenAIImageAdapter({
      config: {
        baseUrl: 'https://adapter.u13-cand.test/v1',
        model: modelId,
        imageSize: '1024x1024',
        authType: 'none',
      },
      providerId,
      getApiKey: async () => null,
      fetchImpl,
    })
  }

  function jobRequest(n) {
    return {
      kind: 'image',
      providerId: ADAPTER_PROVIDER,
      modelId: ADAPTER_MODEL,
      request: { prompt: '雨夜街道，霓虹灯', aspectRatio: '1:1', n },
    }
  }

  {
    const calls = []
    const adapter = makeAdapter(async (_url, init) => {
      calls.push(JSON.parse(String(init?.body ?? '{}')))
      return jsonResponse(200, { data: [{ url: uniquePngDataUrl() }] })
    })
    const r = await adapter.submitJob(jobRequest(1))
    ok(calls.length === 1, 'n=1：只调用 1 次', String(calls.length))
    ok(calls[0]?.n === 1, 'n=1 的请求体 n=1', String(calls[0]?.n))
    ok(r.accepted === 'accepted' && r.immediate?.length === 1, '返回 1 张')
    ok(adapter.validateRequest(jobRequest(1)).ok === true, 'n=1 通过校验')

    const err = await caught(() => adapter.submitJob(jobRequest(2)))
    ok(calls.length === 1, 'n=2 没有发出额外请求（适配器不再拆单）', String(calls.length))
    ok(err instanceof ProviderError, 'n=2 → 抛 ProviderError', err?.constructor?.name)
    ok(/n=1/.test(err?.message ?? ''), '错误信息说明单任务只接 n=1', err?.message)
    ok(adapter.validateRequest(jobRequest(2)).ok === false, 'validateRequest 也拒绝 n=2')
  }

  // -------------------------------------------------------------------------
  // ④ 任务层：n=2 = 两条 n=1 任务（问题 6）
  // -------------------------------------------------------------------------
  head('④ 任务层：n=2 = 2 条 n=1 任务，各 1 条结果；一条失败不拖累另一条')
  await appApi.project.create({ root: ROOT, name: 'U13 候选数拆单' })
  const character = await appApi.asset.create({
    root: ROOT, assetType: 'character', name: '林晚', description: '短发',
  })

  const JOB_PROVIDER = 'u13-cand-job'
  const JOB_MODEL = 'u13-cand-job-img'

  /** 注册同一适配器的两种 fetch 行为：全成功 / 第 2 次 HTTP 调用失败 */
  function registerJobAdapter(behaviour) {
    let call = 0
    const adapter = makeAdapter(async () => {
      call += 1
      if (behaviour === 'partial' && call === 2) {
        return jsonResponse(500, { error: { message: 'mock 500' } })
      }
      return jsonResponse(200, { data: [{ url: uniquePngDataUrl() }] })
    }, JOB_PROVIDER, JOB_MODEL)
    registerProvider(adapter)
    return adapter
  }

  registerJobAdapter('all-ok')
  const genAll = await appApi.assetGen.generateImage({
    root: ROOT,
    assetType: 'character',
    assetBizId: character.bizId,
    prompt: 'n=2 拆成两条单图任务',
    providerId: JOB_PROVIDER,
    modelId: JOB_MODEL,
    aspectRatio: '1:1',
    n: 2,
  })
  ok(genAll.jobBizIds?.length === 2, 'n=2 → 返回 2 条任务号', String(genAll.jobBizIds?.length))
  const allJobs = (await appApi.jobs.list({ root: ROOT }))
    .filter((j) => j.request?.batchGroupId === genAll.batchGroupId)
  ok(allJobs.length === 2, '任务中心看到 2 条任务（不再是一个任务 2 结果）', String(allJobs.length))
  ok(allJobs.every((j) => j.status === 'succeeded'), '两条任务都成功',
    allJobs.map((j) => j.status).join(','))
  ok(allJobs.every((j) => j.request?.n === 1), '每条任务 n=1', allJobs.map((j) => j.request?.n).join(','))
  ok(allJobs.every((j) => j.request?.requestedCount === 2 && j.request?.submittedCount === 2),
    '快照 requestedCount / submittedCount = 2（用户选的总张数）',
    allJobs.map((j) => `${j.request?.requestedCount}/${j.request?.submittedCount}`).join(','))
  ok(allJobs.every((j) => j.request?.perCallN === 1 && j.request?.providerSupportsN === false),
    '快照 perCallN=1 / providerSupportsN=false')
  const allDetails = await Promise.all(
    allJobs.map((j) => appApi.jobs.get({ root: ROOT, jobBizId: j.bizId })))
  ok(allDetails.every((d) => d.results.length === 1), '每个任务各 1 条结果',
    allDetails.map((d) => d.results.length).join(','))
  ok(allDetails.reduce((n, d) => n + d.results.length, 0) === 2, '两条任务合计 2 张结果')
  ok(allJobs.map((j) => j.request?.batchIndex).sort().join(',') === '1,2',
    '快照 batchIndex = 1,2', allJobs.map((j) => j.request?.batchIndex).join(','))
  ok(allJobs.every((j) => j.request?.batchAssetCount === 1 && j.request?.batchCountPerAsset === 2),
    '快照批次资产数 / 每资产张数 = 1 / 2')

  registerJobAdapter('partial')
  const genPartial = await appApi.assetGen.generateImage({
    root: ROOT,
    assetType: 'character',
    assetBizId: character.bizId,
    prompt: '第 2 条任务失败，第 1 张保留',
    providerId: JOB_PROVIDER,
    modelId: JOB_MODEL,
    aspectRatio: '1:1',
    n: 2,
  })
  const partialJobs = (await appApi.jobs.list({ root: ROOT }))
    .filter((j) => j.request?.batchGroupId === genPartial.batchGroupId)
  ok(partialJobs.length === 2, '仍然拆成 2 条任务', String(partialJobs.length))
  ok(partialJobs.some((j) => j.status === 'succeeded') && partialJobs.some((j) => j.status === 'failed'),
    '一条成功、一条失败（失败互不影响）', partialJobs.map((j) => j.status).join(','))
  const partialDetails = await Promise.all(
    partialJobs.map((j) => appApi.jobs.get({ root: ROOT, jobBizId: j.bizId })))
  ok(partialDetails.reduce((n, d) => n + d.results.length, 0) === 1,
    '成功的任务保留 1 张结果', String(partialDetails.reduce((n, d) => n + d.results.length, 0)))

  // -------------------------------------------------------------------------
  // ⑥ UI-07 数量选择不再受模型能力限制
  // -------------------------------------------------------------------------
  head('⑥ UI-07：1/2/4 始终可选，不再有 maxCount 禁用逻辑')
  const page = read(join(RENDERER, 'AssetGenPage.tsx'))
  ok(!/maxCount/.test(page), '生成页不再读 maxCount')
  ok(/const COUNTS = \[1, 2, 4\]/.test(page), '数量候选仍是 1/2/4')
  ok(!/count > .*\.maxCount/.test(page), '没有按 candidateCount 禁用 2/4 的逻辑')
  ok(/assetGen\.validation\.countRange/.test(page)
    && /max:\s*MAX_COUNT/.test(page)
    && /const MAX_COUNT = Math\.max\(\.\.\.COUNTS\)/.test(page)
    && zh.assetGen?.validation?.countRange === '生成数量必须在 1–{{max}} 张之间',
    '校验只留工具层 1–4 上限')

  unregisterProvider(JOB_PROVIDER)
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
} finally {
  try { unregisterProvider('u13-cand-job') } catch { /* ignore */ }
  try { closeAllSessions() } catch { /* ignore */ }
  try { closeSession(ROOT) } catch { /* ignore */ }
  try { rmSync(ROOT, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
  try { rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
  console.log('\n测试工程已删除：', ROOT)
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length > 0) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— 候选数能力项已移除；N 张 = 任务层拆成 N 条 n=1 任务')
