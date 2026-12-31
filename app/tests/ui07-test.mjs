#!/usr/bin/env node
/**
 * UI-07 图片生成工作区 + R-026 显式保存 自检。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON .cache/ui07-test.mjs
 *
 * 覆盖：
 *   ① 生成任务成功 → 结果 downloaded，但**没有** media_version（R-026）
 *   ② media.saveResult → 出现 candidate 版本；重复保存幂等
 *   ③ 保存后可 adopt / setDefault（走资产规则；候选不能直接设默认）
 *   ④ 模型未配置 → 提交前明确报错（不建任务）
 *   ⑤ 比例 / 数量不在能力内 → 明确拒绝（不静默丢参数，R-017）
 *   ⑥ 提示词空 → 拒绝
 *
 * 不启动 Electron、不联网；测试工程在 `.cache/ui07-*`，跑完删除。
 */

import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions, closeSession, sessionDb } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'
import {
  getProvider,
  mockAdapter,
  registerProvider,
  unregisterProvider,
} from '../src/main/providers/registry.ts'

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url))
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const DATA = join(ROOT_DIR, '.cache', `ui07-data-${STAMP}`)
const P = join(ROOT_DIR, '.cache', `ui07-proj-${STAMP}`)
mkdirSync(DATA, { recursive: true })
setAppMeta({ name: 'ui07-test', version: 'test', dataDir: DATA })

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

/** 期望抛错时拿错误对象（同时校验 code） */
async function expectError(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

const snapMock = (() => {
  const caps = mockAdapter.getModelCapabilities()
  return { caps }
})()

try {
  head('准备：建工程 + 一个角色资产')
  await appApi.project.create({ root: P, name: 'UI-07 自检' })
  const db = sessionDb(P)
  const character = await appApi.asset.create({
    root: P, assetType: 'character', name: '林晚', description: '短发，深色外套',
  })
  ok(!!character.bizId, '角色资产已创建', character.bizId)
  mockAdapter.setResultFormat('b64') // 走真实下载落盘

  const imageMock = snapMock.caps.find((c) => c.kind === 'image')
  ok(!!imageMock, 'mock 登记了图片模型', imageMock?.modelId)
  ok(
    (await appApi.assetGen.models()).every((m) => m.providerId !== 'mock'),
    '模型清单不列测试服务商（mock）',
  )
  ok(
    (await appApi.assetGen.models()).some((m) => m.providerId === 'openai-image' && m.status === 'notConfigured'),
    '未配置真实服务商时给 notConfigured 占位',
  )

  head('① 生成成功 → 结果 downloaded，但没有 media_version')
  const gen = await appApi.assetGen.generateImage({
    root: P,
    assetType: 'character',
    assetBizId: character.bizId,
    prompt: '林晚，短发，深色外套，正面定妆照',
    providerId: 'mock',
    modelId: 'mock-image-1',
    aspectRatio: '1:1',
    n: 1,
    promptSource: 'assetProfile',
  })
  ok(gen.status === 'succeeded', '任务成功', gen.status)
  const job = await appApi.jobs.get({ root: P, jobBizId: gen.jobBizId })
  const result = job.results[0]
  ok(job.results.length === 1, '任务有 1 条结果', String(job.results.length))
  ok(result?.fileStatus === 'downloaded', '结果文件状态 downloaded', String(result?.fileStatus))
  ok(!!result?.localPath, '结果记了 local_path', String(result?.localPath))
  ok(
    Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_media_version`).get().n) === 0,
    'R-026：生成后没有任何 media_version',
  )
  ok(
    Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_media_file`).get().n) === 1,
    'R-026：只登记了 doc_media_file（1 个文件）',
  )
  const detail0 = await appApi.asset.detail({ root: P, assetType: 'character', assetBizId: character.bizId })
  ok(detail0.versions.length === 0, '资产详情里还没有候选版本', String(detail0.versions.length))

  head('② saveResult → candidate；重复保存幂等')
  const saved = await appApi.media.saveResult({
    root: P,
    resultBizId: result.bizId,
    assetType: 'character',
    assetBizId: character.bizId,
  })
  ok(saved.reviewStatus === 'candidate', '保存后是 candidate', saved.reviewStatus)
  ok(saved.mediaKind === 'image', '保存后的 mediaKind=image', saved.mediaKind)
  ok(saved.reused === false, '第一次保存 reused=false', String(saved.reused))
  const detail1 = await appApi.asset.detail({ root: P, assetType: 'character', assetBizId: character.bizId })
  ok(detail1.versions.length === 1, '资产详情出现 1 个候选', String(detail1.versions.length))
  ok(detail1.versions[0].reviewStatus === 'candidate', '候选状态正确', detail1.versions[0].reviewStatus)
  ok(detail1.versions[0].relPath === result.localPath, '版本指向同一条落盘文件', detail1.versions[0].relPath)

  const savedAgain = await appApi.media.saveResult({
    root: P,
    resultBizId: result.bizId,
    assetType: 'character',
    assetBizId: character.bizId,
  })
  ok(savedAgain.reused === true, '重复保存 reused=true', String(savedAgain.reused))
  ok(savedAgain.versionBizId === saved.versionBizId, '重复保存返回同一版本',
    `${saved.versionBizId} → ${savedAgain.versionBizId}`)
  ok(
    Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_media_version`).get().n) === 1,
    '重复保存没有新建版本',
  )

  head('③ 保存后可 adopt / setDefault（走资产规则）')
  const candidateDefault = await expectError(() =>
    appApi.asset.setDefault({ root: P, versionBizId: saved.versionBizId }))
  ok(candidateDefault?.code === 'notAdopted', '候选不能直接设默认', String(candidateDefault?.code))

  const adopted = await appApi.asset.adopt({ root: P, versionBizId: saved.versionBizId })
  ok(adopted.reviewStatus === 'adopted', '采用成功', adopted.reviewStatus)
  const asDefault = await appApi.asset.setDefault({ root: P, versionBizId: saved.versionBizId })
  ok(asDefault.isDefault === true, '采用后可以设默认', String(asDefault.isDefault))
  const detail2 = await appApi.asset.detail({ root: P, assetType: 'character', assetBizId: character.bizId })
  ok(
    detail2.versions.some((v) => v.bizId === saved.versionBizId && v.reviewStatus === 'adopted' && v.isDefault),
    '资产详情：同一版 adopted + 默认',
  )
  const listed = await appApi.asset.list({ root: P })
  const row = listed.find((a) => a.assetBizId === character.bizId)
  ok(row?.defaultVersion?.bizId === saved.versionBizId, 'listAssets.defaultVersion 指向它',
    row?.defaultVersion?.bizId)

  head('④ 模型未配置 → 提交前明确报错（不建任务）')
  const jobsBefore = Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_job`).get().n)
  unregisterProvider('mock')
  const noModel = await expectError(() => appApi.assetGen.generateImage({
    root: P,
    assetType: 'character',
    assetBizId: character.bizId,
    prompt: '没有模型也要直说',
  }))
  ok(noModel?.code === 'noImageModel', '错误码 noImageModel', String(noModel?.code))
  ok(/尚未配置可用的图片生成服务/.test(noModel?.message ?? ''), '错误信息说明未配置', noModel?.message)
  const explicitMissing = await expectError(() => appApi.assetGen.generateImage({
    root: P,
    assetType: 'character',
    assetBizId: character.bizId,
    prompt: '指定一个没注册的服务商',
    providerId: 'openai-image',
  }))
  ok(explicitMissing?.code === 'provider_not_found', '指定未配置服务商 → provider_not_found',
    String(explicitMissing?.code))
  ok(
    Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_job`).get().n) === jobsBefore,
    '校验失败没有建任务',
  )
  registerProvider(mockAdapter)

  head('⑤ 比例不在能力内 / 数量超工具上限 → 明确拒绝')
  const cap = getProvider('mock').getModelCapabilities().find((c) => c.kind === 'image')
  ok(!cap.aspectRatios.includes('3:2'), 'mock 不支持 3:2（作为反例）', cap.aspectRatios.join('/'))
  const badAspect = await expectError(() => appApi.assetGen.generateImage({
    root: P,
    assetType: 'character',
    assetBizId: character.bizId,
    prompt: '比例不受支持',
    providerId: 'mock',
    modelId: 'mock-image-1',
    aspectRatio: '3:2',
  }))
  ok(badAspect?.code === 'badAspect', '不支持的比例 → badAspect', String(badAspect?.code))
  ok(/不支持比例 3:2/.test(badAspect?.message ?? ''), '错误信息点名比例', badAspect?.message)

  // U13-候选数：张数不再看模型 candidateCount（mock 登记 1，也不该拒绝 4 张）；
  // 只校验工具上限 1–4，超过才拒绝。
  const overCount = await expectError(() => appApi.assetGen.generateImage({
    root: P,
    assetType: 'character',
    assetBizId: character.bizId,
    prompt: '数量超出工具上限',
    providerId: 'mock',
    modelId: 'mock-image-1',
    aspectRatio: '1:1',
    n: 5,
  }))
  ok(overCount?.code === 'badCount', '数量超工具上限 → badCount', String(overCount?.code))
  ok(/生成数量必须是 1–4 的整数/.test(overCount?.message ?? ''), '错误信息给出工具上限 1–4', overCount?.message)

  const fourCount = await appApi.assetGen.generateImage({
    root: P,
    assetType: 'character',
    assetBizId: character.bizId,
    prompt: 'mock 登记 candidateCount=1 也应接受 4 张',
    providerId: 'mock',
    modelId: 'mock-image-1',
    aspectRatio: '1:1',
    n: 4,
  })
  ok(fourCount.status === 'succeeded', 'candidateCount=1 的模型也接受 4 张', fourCount.status)
  const fourJob = await appApi.jobs.get({ root: P, jobBizId: fourCount.jobBizId })
  ok(fourJob.request?.requestedCount === 4 && fourJob.request?.submittedCount === 4,
    '快照记录 requestedCount / submittedCount = 4',
    `${fourJob.request?.requestedCount}/${fourJob.request?.submittedCount}`)
  ok(fourJob.request?.perCallN === 1 && fourJob.request?.providerSupportsN === false,
    '快照记录 perCallN=1 / providerSupportsN=false',
    `${fourJob.request?.perCallN}/${fourJob.request?.providerSupportsN}`)
  const jobsAfterFour = Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_job`).get().n)

  const badSize = await expectError(() => appApi.assetGen.generateImage({
    root: P,
    assetType: 'character',
    assetBizId: character.bizId,
    prompt: '尺寸不在能力内',
    providerId: 'mock',
    modelId: 'mock-image-1',
    size: '999x999',
  }))
  ok(badSize?.code === 'badSize', '不支持尺寸 → badSize', String(badSize?.code))

  head('⑥ 提示词空 → 拒绝')
  const emptyPrompt = await expectError(() => appApi.assetGen.generateImage({
    root: P,
    assetType: 'character',
    assetBizId: character.bizId,
    prompt: '   ',
    providerId: 'mock',
    modelId: 'mock-image-1',
  }))
  ok(emptyPrompt?.code === 'emptyPrompt', '空提示词 → emptyPrompt', String(emptyPrompt?.code))

  const noAsset = await expectError(() => appApi.assetGen.generateImage({
    root: P,
    assetType: 'character',
    assetBizId: 'CHAR_NOPE',
    prompt: '资产不存在',
    providerId: 'mock',
    modelId: 'mock-image-1',
  }))
  ok(noAsset?.code === 'assetNotFound', '资产不存在 → assetNotFound', String(noAsset?.code))
  ok(
    Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_job`).get().n) === jobsAfterFour,
    '⑤⑥ 的所有拒绝都没有建任务',
  )
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
} finally {
  try { mockAdapter.setResultFormat('url') } catch { /* ignore */ }
  closeAllSessions()
  try { closeSession(P) } catch { /* ignore */ }
  try { rmSync(P, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
  try { rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
  console.log('\n测试工程已删除：', P)
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— UI-07 + R-026 显式保存可用')
