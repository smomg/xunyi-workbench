#!/usr/bin/env node
/**
 * 图片局部优化（UI-06 界面八 / 功能设计 8.5）自检。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON .cache/image-edit-test.mjs
 *
 * 覆盖：
 *   ① 不支持 inpaint 的模型 → 明确拒绝、不建任务
 *   ② 正常提交 → 任务 succeeded、结果保存成新候选、原图/默认不变
 *   ③ 快照含基础版本 / 区域 / mask hash / requirement / 模型
 *   ④ mask 非法 → 拒绝、不建任务
 *   ⑤ 空 requirement → 拒绝、不建任务
 *   ⑥ 局部优化历史查询正确
 *
 * 全程用 mock 适配器，不联网、不启动 Electron；测试工程在 `.cache/image-edit-*`，跑完删除。
 */

import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import {
  appApi,
  closeAllSessions,
  closeSession,
  sessionDb,
} from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'
import { MOCK_PNG_BASE64 } from '../src/main/providers/mock.ts'
import {
  mockAdapter,
  registerProvider,
  unregisterProvider,
} from '../src/main/providers/registry.ts'

/**
 * R-046 之后 `saveResult` 对「同资产 + 同哈希」复用已有版本：
 * mock 的 b64 结果字节完全相同，基础图与局部优化结果会被判成同一内容。
 * 这里让基础图走一个**内容不同**的 data URL，局部优化仍走 mock 的 b64 结果，
 * 两条断言（新候选 / 原图不变）才在测各自的东西。
 */
const BASE_PNG_DATA_URL = `data:image/png;base64,${
  Buffer.concat([Buffer.from(MOCK_PNG_BASE64, 'base64'), Buffer.from('-base-image')]).toString('base64')
}`

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url))
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const DATA = join(ROOT_DIR, '.cache', `image-edit-data-${STAMP}`)
const P = join(ROOT_DIR, '.cache', `image-edit-proj-${STAMP}`)
mkdirSync(DATA, { recursive: true })
setAppMeta({ name: 'image-edit-test', version: 'test', dataDir: DATA })

/** 造一张真正的 PNG 遮罩（2×2 RGBA 全透明），让 mask hash 与基础图 hash 不同 */
function crc32(buf) {
  let c = ~0
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1))
  }
  return ~c >>> 0
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const typeBuf = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])))
  return Buffer.concat([len, typeBuf, data, crc])
}
function makeMaskPng(w, h) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8   // bit depth
  ihdr[9] = 6   // RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h) // 每行 filter byte 0 + 全 0 像素
  const idat = deflateSync(raw)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}
const MASK_DATA_URL = `data:image/png;base64,${makeMaskPng(2, 2).toString('base64')}`
const REGION = { x: 0, y: 0, w: 120, h: 90 }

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
async function expectError(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

/** 一个明确「不支持 inpaint」的图片服务商，只为测拒绝路径 */
const NO_INPAINT_ID = 'no-inpaint'
const noInpaintAdapter = {
  providerId: NO_INPAINT_ID,
  getProviderInfo: () => ({
    providerId: NO_INPAINT_ID,
    name: '不支持局部编辑的测试服务商',
    protocol: 'test',
    taskCapability: {
      asyncJob: false, query: false, cancel: false, idempotencyKey: false,
      queryByRequestId: false, resultRetentionMs: null, costQuery: false,
    },
  }),
  getModelCapabilities: () => [{
    providerId: NO_INPAINT_ID,
    modelId: 'no-inpaint-image',
    kind: 'image',
    textToImage: true,
    imageToImage: false,
    textToVideo: false,
    imageToVideo: false,
    multiReference: false,
    firstLastFrame: false,
    localEdit: false,
    inpaint: false,
    aspectRatios: ['1:1'],
    sizes: ['1024x1024'],
    durationsSec: [],
    resolutions: [],
    candidateCount: 1,
    audio: false,
    costEstimate: false,
  }],
  validateRequest: () => ({ ok: true }),
  submitJob: async () => { throw new Error('不该提交到不支持 inpaint 的适配器') },
  queryJob: async () => { throw new Error('不该查询') },
  cancelJob: async () => ({ cancelled: false }),
  fetchResult: async () => [],
  testConnection: async () => ({ ok: true }),
}

try {
  head('准备：建工程 + 一张已采用/默认的基础图')
  await appApi.project.create({ root: P, name: '局部优化自检' })
  const db = sessionDb(P)
  const character = await appApi.asset.create({
    root: P, assetType: 'character', name: '林晚', description: '短发，深色外套',
  })
  ok(!!character.bizId, '角色资产已创建', character.bizId)
  mockAdapter.setResultFormat('b64')
  // 基础图用内容不同的 data URL（见文件头 BASE_PNG_DATA_URL 的说明）
  mockAdapter.setResultUrl(BASE_PNG_DATA_URL)

  const gen = await appApi.assetGen.generateImage({
    root: P,
    assetType: 'character',
    assetBizId: character.bizId,
    prompt: '林晚，短发，深色外套，正面定妆照',
    providerId: 'mock',
    modelId: 'mock-image-1',
    aspectRatio: '1:1',
    n: 1,
  })
  mockAdapter.setResultUrl(null)
  ok(gen.status === 'succeeded', '基础图任务成功', gen.status)
  const baseJob = await appApi.jobs.get({ root: P, jobBizId: gen.jobBizId })
  const baseResult = baseJob.results[0]
  const baseSaved = await appApi.media.saveResult({
    root: P,
    resultBizId: baseResult.bizId,
    assetType: 'character',
    assetBizId: character.bizId,
  })
  await appApi.asset.adopt({ root: P, versionBizId: baseSaved.versionBizId })
  await appApi.asset.setDefault({ root: P, versionBizId: baseSaved.versionBizId })
  const detail0 = await appApi.asset.detail({
    root: P, assetType: 'character', assetBizId: character.bizId,
  })
  const baseVersion = detail0.versions.find((v) => v.bizId === baseSaved.versionBizId)
  ok(!!baseVersion, '基础版本已作为默认图片', baseVersion?.bizId)
  ok(baseVersion.reviewStatus === 'adopted' && baseVersion.isDefault, '基础版本 adopted + 默认')
  const baseSha = baseVersion.sha256
  const baseRelPath = baseVersion.relPath

  head('① 不支持 inpaint 的模型 → 明确拒绝、不建任务')
  registerProvider(noInpaintAdapter)
  const jobsBefore = Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_job`).get().n)
  const noInpaint = await expectError(() => appApi.imageEdit.create({
    root: P,
    baseVersionBizId: baseSaved.versionBizId,
    maskPngBase64: MASK_DATA_URL,
    region: REGION,
    requirement: '把外套换成深灰色',
    providerId: NO_INPAINT_ID,
    modelId: 'no-inpaint-image',
  }))
  ok(noInpaint?.code === 'modelNoInpaint', '错误码 modelNoInpaint', String(noInpaint?.code))
  ok(/不支持局部优化/.test(noInpaint?.message ?? ''), '错误信息说明不支持局部优化', noInpaint?.message)
  ok(
    Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_job`).get().n) === jobsBefore,
    '拒绝时没有建任务',
  )
  unregisterProvider(NO_INPAINT_ID)
  ok(
    (await appApi.imageEdit.models()).every((m) => m.supportsInpaint),
    '界面模型清单只含支持 inpaint 的模型',
  )

  head('② 正常提交 → succeeded、新候选、原图/默认不变')
  const created = await appApi.imageEdit.create({
    root: P,
    baseVersionBizId: baseSaved.versionBizId,
    maskPngBase64: MASK_DATA_URL,
    region: REGION,
    requirement: '把外套换成深灰色，保留发型',
    providerId: 'mock',
    modelId: 'mock-image-1',
    size: '1024x1024',
  })
  ok(created.status === 'succeeded', '局部优化任务 succeeded', created.status)
  const editJob = await appApi.jobs.get({ root: P, jobBizId: created.jobBizId })
  ok(editJob.kind === 'image_edit', '任务种类是 image_edit', editJob.kind)
  const editResult = editJob.results[0]
  ok(editResult?.fileStatus === 'downloaded', '结果文件 downloaded', String(editResult?.fileStatus))
  ok(!!editResult?.localPath, '结果记了 local_path', String(editResult?.localPath))
  ok(
    Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_media_version`).get().n) === 1,
    'R-026：生成后没有自动建候选（版本数仍是 1）',
  )
  const editSaved = await appApi.media.saveResult({
    root: P,
    resultBizId: editResult.bizId,
    assetType: 'character',
    assetBizId: character.bizId,
  })
  ok(editSaved.reviewStatus === 'candidate', '保存后是新候选', editSaved.reviewStatus)
  ok(editSaved.versionBizId !== baseSaved.versionBizId, '新候选是新版本', editSaved.versionBizId)

  const detail1 = await appApi.asset.detail({
    root: P, assetType: 'character', assetBizId: character.bizId,
  })
  ok(detail1.versions.length === 2, '资产里现在 2 个版本（原图 + 新候选）', String(detail1.versions.length))
  const baseAfter = detail1.versions.find((v) => v.bizId === baseSaved.versionBizId)
  ok(baseAfter.reviewStatus === 'adopted' && baseAfter.isDefault, '原图仍是 adopted + 默认')
  ok(baseAfter.sha256 === baseSha && baseAfter.relPath === baseRelPath, '原图内容与路径未被改写')
  const defAfter = detail1.versions.find((v) => v.isDefault)
  ok(defAfter?.bizId === baseSaved.versionBizId, '默认图片没有变成新候选', defAfter?.bizId)

  head('③ 快照含基础版本 / 区域 / mask hash / requirement / 模型')
  const snapRow = db.prepare(
    `SELECT s.request_json AS request_json
     FROM doc_job_snapshot s JOIN doc_job j ON j.id = s.job_id
     WHERE j.biz_id = ? ORDER BY s.id DESC LIMIT 1`,
  ).get(editJob.bizId)
  const snap = JSON.parse(String(snapRow?.request_json ?? '{}'))
  ok(snap.baseVersionBizId === baseSaved.versionBizId, '快照 baseVersionBizId', snap.baseVersionBizId)
  ok(snap.baseFileHash === baseSha, '快照 baseFile hash', String(snap.baseFileHash).slice(0, 12) + '…')
  ok(
    snap.region?.x === REGION.x && snap.region?.y === REGION.y
      && snap.region?.w === REGION.w && snap.region?.h === REGION.h,
    '快照 region', JSON.stringify(snap.region),
  )
  ok(/^[0-9a-f]{64}$/.test(String(snap.maskHash ?? '')), '快照 mask hash', String(snap.maskHash).slice(0, 12) + '…')
  ok(snap.maskHash !== baseSha, 'mask hash 独立于基础文件 hash')
  ok(snap.requirement === '把外套换成深灰色，保留发型', '快照 requirement', snap.requirement)
  ok(snap.model?.providerId === 'mock' && snap.model?.modelId === 'mock-image-1', '快照模型参数',
    JSON.stringify(snap.model))
  ok(editResult.meta?.source_version_biz_id === baseSaved.versionBizId, '结果 meta 记了源版本')
  ok(editResult.meta?.requirement === snap.requirement, '结果 meta 记了修改要求')

  head('④ mask 非法 → 拒绝、不建任务')
  const jobsBeforeMask = Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_job`).get().n)
  const notPng = await expectError(() => appApi.imageEdit.create({
    root: P,
    baseVersionBizId: baseSaved.versionBizId,
    // 合法 base64，但不是 PNG（"hello"）
    maskPngBase64: 'aGVsbG8=',
    region: REGION,
    requirement: '换背景',
    providerId: 'mock',
    modelId: 'mock-image-1',
  }))
  ok(notPng?.code === 'badMask', '非 PNG 遮罩 → badMask', String(notPng?.code))
  const badB64 = await expectError(() => appApi.imageEdit.create({
    root: P,
    baseVersionBizId: baseSaved.versionBizId,
    maskPngBase64: 'not base64!!',
    region: REGION,
    requirement: '换背景',
    providerId: 'mock',
    modelId: 'mock-image-1',
  }))
  ok(badB64?.code === 'badMask', '非 base64 遮罩 → badMask', String(badB64?.code))
  ok(
    Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_job`).get().n) === jobsBeforeMask,
    'mask 非法时没有建任务',
  )

  head('⑤ 空 requirement → 拒绝、不建任务')
  const emptyReq = await expectError(() => appApi.imageEdit.create({
    root: P,
    baseVersionBizId: baseSaved.versionBizId,
    maskPngBase64: MASK_DATA_URL,
    region: REGION,
    requirement: '   ',
    providerId: 'mock',
    modelId: 'mock-image-1',
  }))
  ok(emptyReq?.code === 'emptyRequirement', '空要求 → emptyRequirement', String(emptyReq?.code))
  ok(
    Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_job`).get().n) === jobsBeforeMask,
    '空要求时没有建任务',
  )

  head('⑥ 局部优化历史查询正确')
  const history = await appApi.imageEdit.list({
    root: P, assetType: 'character', assetBizId: character.bizId,
  })
  ok(history.length === 1, '历史 1 条', String(history.length))
  const row = history[0]
  ok(row.jobBizId === editJob.bizId, '历史指向该任务', row.jobBizId)
  ok(row.baseVersionBizId === baseSaved.versionBizId, '历史基础版本正确', row.baseVersionBizId)
  ok(
    row.region.x === REGION.x && row.region.y === REGION.y
      && row.region.w === REGION.w && row.region.h === REGION.h,
    '历史区域正确', JSON.stringify(row.region),
  )
  ok(row.requirement === '把外套换成深灰色，保留发型', '历史要求正确', row.requirement)
  ok(row.status === 'succeeded', '历史任务状态正确', row.status)
  ok(row.result?.savedVersionBizId === editSaved.versionBizId, '历史记下了新候选版本',
    row.result?.savedVersionBizId)
  ok(row.providerId === 'mock' && row.modelId === 'mock-image-1', '历史模型参数正确')
  ok(/^[0-9a-f]{64}$/.test(row.maskHash), '历史 mask hash 完整', row.maskHash.slice(0, 12) + '…')
  const otherHistory = await appApi.imageEdit.list({
    root: P, assetType: 'scene', assetBizId: 'SCENE_NOPE',
  })
  ok(otherHistory.length === 0, '别的资产查不到这条历史（0）')
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
} finally {
  try { mockAdapter.setResultFormat('url') } catch { /* ignore */ }
  try { unregisterProvider(NO_INPAINT_ID) } catch { /* ignore */ }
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
console.log('✅ PASS —— 图片局部优化（inpaint）链路可用')
