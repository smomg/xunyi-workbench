#!/usr/bin/env node
/**
 * UI-09 视频生成工作区验收脚本（1–7）。
 *
 *   node .cache/ui09-test.mjs
 *
 * 直接调应用层 appApi，不走 IPC、不开窗口。测试工程建在工作区 `.tmp-ui09-test`，
 * 结束（无论成败）关闭会话并删除；不写 %APPDATA%、不碰 app/.userdata。
 */

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createProject } from '../src/main/project/create.ts'
import {
  appApi,
  closeAllSessions,
  withSession,
} from '../src/main/api/index.ts'
import { mockAdapter, registerProvider, unregisterProvider } from '../src/main/providers/registry.ts'
import {
  MOCK_PROVIDER_ID,
  MOCK_VIDEO_MODEL,
} from '../src/main/providers/mock.ts'

const ROOT = fileURLToPath(new URL('../.tmp-ui09-test', import.meta.url))
const FIXTURES = fileURLToPath(new URL('../.tmp-ui09-fixtures', import.meta.url))

/** 不支持首尾帧 / 多参考图的视频服务商（验证能力门控） */
const NO_FLF_PROVIDER = 'ui09-no-flf'
registerProvider({
  providerId: NO_FLF_PROVIDER,
  getProviderInfo: () => ({
    providerId: NO_FLF_PROVIDER,
    name: '无首尾帧测试服务商',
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
    providerId: NO_FLF_PROVIDER,
    modelId: 'no-flf-video',
    kind: 'video',
    textToImage: false,
    imageToImage: false,
    textToVideo: true,
    imageToVideo: true,
    multiReference: false,
    firstLastFrame: false,
    localEdit: false,
    inpaint: false,
    aspectRatios: ['16:9'],
    sizes: [],
    durationsSec: [5],
    resolutions: [],
    candidateCount: 1,
    audio: false,
    costEstimate: false,
  }],
  validateRequest: () => ({ ok: true }),
  submitJob: async () => ({ accepted: 'accepted', providerJobId: 'no-flf-1' }),
  queryJob: async () => ({ state: 'running', providerJobId: 'no-flf-1' }),
  cancelJob: async () => ({ cancelled: false }),
  fetchResult: async () => [],
  testConnection: async () => ({ ok: true }),
})

/** 下载链路只校验 data URL / MIME / 字节数，不解析容器；给一段非空 mp4 头即可 */
const VIDEO_BYTES = Buffer.from(
  '00000020667479706d703432000000006d70343169736f6d',
  'hex',
)
const VIDEO_URL = `data:video/mp4;base64,${VIDEO_BYTES.toString('base64')}`
/**
 * R-046：`saveResult` 对「同镜头 + 同哈希」复用已有版本，
 * 而 mock 的默认结果字节完全相同。需要"各自一版"的用例用这段加尾巴造不同内容。
 */
function videoUrlWith(tag) {
  const bytes = Buffer.concat([VIDEO_BYTES, Buffer.from(`-${tag}`)])
  return `data:video/mp4;base64,${bytes.toString('base64')}`
}

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) {
    pass++
    console.log(`  ✅ ${name}${detail ? `　${detail}` : ''}`)
  } else {
    fail++
    fails.push(name)
    console.log(`  ❌ ${name}${detail ? `　${detail}` : ''}`)
  }
}
const head = (t) => console.log(`\n${t}`)

function writePng(path, seed) {
  const headBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  writeFileSync(path, Buffer.concat([headBytes, Buffer.from(`-${seed}`)]))
}

async function catches(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

function videoJobCount() {
  return withSession(ROOT, (db) =>
    Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_job WHERE kind = 'video'`).get().n ?? 0),
  )
}

/** 这一镜的视频版本数（E-15：未显式保存就不该有版本） */
function videoVersionCount() {
  return withSession(ROOT, (db) => Number(
    db.prepare(
      `SELECT COUNT(*) AS n FROM doc_media_version
        WHERE asset_type = 'shot' AND asset_biz_id = ? AND media_kind = 'video'`,
    ).get(s1Id).n ?? 0,
  ))
}

/** 建任务后把它推到终态（视频 mock 第 1 次查询生成中、第 2 次成功） */
async function runJob(jobBizId) {
  for (let i = 0; i < 8; i += 1) {
    const j = await appApi.jobs.get({ root: ROOT, jobBizId })
    if (j.status === 'succeeded' || j.status === 'failed' || j.status === 'cancelled') return j
    await appApi.jobs.runOnce({ root: ROOT })
  }
  return appApi.jobs.get({ root: ROOT, jobBizId })
}

function videoPrompt(label) {
  return `${label}：人物缓缓转身，镜头轻微推进，写实电影光效。`
}

async function submit(label) {
  const r = await appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: s1Id, mediaVersionBizId: v1Id },
    prompt: videoPrompt(label),
    model: { providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL },
    duration: 5,
    aspectRatio: '16:9',
    resolution: '720p',
  })
  return runJob(r.jobBizId)
}

function snapshotOfJob(job) {
  return job.request?.snapshot ?? null
}

for (const dir of [ROOT, FIXTURES]) rmSync(dir, { recursive: true, force: true })
mkdirSync(FIXTURES, { recursive: true })

let s1Id = ''
let s2Id = ''
let v1Id = ''
let v1Sha = ''
let candidateId = ''
let charId = ''
let sceneAssetId = ''

try {
  createProject({ root: ROOT, name: 'UI-09 验收工程' })

  head('① 准备：分集 / 场次 / 镜头 / 输入图片 / 资产引用')
  const ep = await appApi.workbench.createEpisode({ root: ROOT, title: '第一集' })
  const sc = await appApi.workbench.createScene({
    root: ROOT, episodeBizId: ep.episodeBizId, name: '雨夜门口',
  })
  const s1 = await appApi.workbench.createShot({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
  })
  const s2 = await appApi.workbench.createShot({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
  })
  s1Id = s1.shotBizId
  s2Id = s2.shotBizId
  await appApi.workbench.updateShot({
    root: ROOT,
    shotBizId: s1Id,
    fields: {
      shotSize: '近景',
      cameraAngle: '平视',
      cameraMovement: '推进',
      description: '她推门进入房间，雨水顺着伞沿滴落。',
      dialogue: '我等你很久了。',
      soundNote: '雨声、开门声',
      duration: 5,
    },
  })

  const char = await appApi.asset.create({ root: ROOT, assetType: 'character', name: '女主' })
  charId = char.bizId
  const sceneAsset = await appApi.asset.create({ root: ROOT, assetType: 'scene', name: '客厅' })
  sceneAssetId = sceneAsset.bizId
  await appApi.workbench.addRef({
    root: ROOT, shotBizId: s1Id, kind: 'character', assetBizId: charId,
  })
  await appApi.workbench.addRef({
    root: ROOT, shotBizId: s1Id, kind: 'scene', assetBizId: sceneAssetId,
  })

  const shotImg1 = join(FIXTURES, 'shot-a.png')
  const shotImg2 = join(FIXTURES, 'shot-b.png')
  const shotImg3 = join(FIXTURES, 'shot-c.png')
  writePng(shotImg1, 'a')
  writePng(shotImg2, 'b')
  writePng(shotImg3, 'c')
  const imported = await appApi.asset.importImages({
    root: ROOT, assetType: 'shot', assetBizId: s1Id,
    files: [shotImg1, shotImg2, shotImg3],
  })
  ok(imported.imported === 3, '导入 3 张镜头图片', String(imported.imported))
  let detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: s1Id })
  const images = detail.versions.filter((v) => v.mediaType === 'image')
  v1Id = images[0].bizId
  candidateId = images[1].bizId
  await appApi.asset.adopt({ root: ROOT, versionBizId: v1Id })

  // 角色资产图（进入上下文时作为资产引用快照）
  const charImg = join(FIXTURES, 'char.png')
  writePng(charImg, 'char')
  await appApi.asset.importImages({
    root: ROOT, assetType: 'character', assetBizId: charId, files: [charImg],
  })
  const charDetail = await appApi.asset.detail({
    root: ROOT, assetType: 'character', assetBizId: charId,
  })
  const charVersion = charDetail.versions.find((v) => v.mediaKind === 'image')
  if (charVersion) await appApi.asset.adopt({ root: ROOT, versionBizId: charVersion.bizId })

  // 第二个镜头：一张已采用图（用于「文件不存在」失败项）
  const s2Img = join(FIXTURES, 'shot-s2.png')
  writePng(s2Img, 's2')
  await appApi.asset.importImages({
    root: ROOT, assetType: 'shot', assetBizId: s2Id, files: [s2Img],
  })
  detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: s2Id })
  const s2Version = detail.versions.find((v) => v.mediaType === 'image')
  if (s2Version) await appApi.asset.adopt({ root: ROOT, versionBizId: s2Version.bizId })

  const ctx = await appApi.videoGen.context({
    root: ROOT, shotBizId: s1Id, mediaVersionBizId: v1Id,
  })
  v1Sha = ctx.imageVersion.sha256
  ok(ctx.canSubmit === true && ctx.checks.length === 7, '上下文 7 项校验全过',
    `checks=${ctx.checks.length}`)
  ok(ctx.imageFile.size > 0 && ctx.imageVersion.reviewStatus === 'adopted', '上下文含文件信息 / 已采用')

  const models = await appApi.videoGen.models({ root: ROOT })
  ok(models.some((m) => m.providerId === MOCK_PROVIDER_ID && m.modelId === MOCK_VIDEO_MODEL),
    '模型清单来自适配器登记', models.map((m) => m.modelId).join(','))

  head('② 校验 11 项：逐项构造失败 → 明确报错且不建任务')

  const before1 = videoJobCount()
  const badCtx = await catches(() => appApi.videoGen.context({
    root: ROOT, shotBizId: s1Id, mediaVersionBizId: 'MV_NOT_EXIST',
  }))
  ok(badCtx?.code === 'inputVersionNotFound', '缺少有效图片版本 → 进入失败', badCtx?.code)
  ok(String(badCtx?.message ?? '').includes('MV_NOT_EXIST'), '失败原因含版本号')
  const emptyCtx = await catches(() => appApi.videoGen.context({
    root: ROOT, shotBizId: s1Id, mediaVersionBizId: '',
  }))
  ok(emptyCtx?.code === 'inputVersionMissing', '空图片版本 ID → 进入失败', emptyCtx?.code)

  const notAdopted = await catches(() => appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: s1Id, mediaVersionBizId: candidateId },
    prompt: videoPrompt('未采用'),
    model: { providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL },
    duration: 5, aspectRatio: '16:9',
  }))
  ok(notAdopted?.code === 'inputVersionNotAdopted', '图片未采用被拒', notAdopted?.code)

  detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: s2Id })
  const s2v = detail.versions.find((v) => v.mediaType === 'image')
  const s2Abs = join(ROOT, ...s2v.relPath.split('/'))
  rmSync(s2Abs, { force: true })
  const fileGone = await catches(() => appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: s2Id, mediaVersionBizId: s2v.bizId },
    prompt: videoPrompt('文件不存在'),
    model: { providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL },
    duration: 5, aspectRatio: '16:9',
  }))
  ok(fileGone?.code === 'inputFileMissing', '输入图片文件不存在被拒', fileGone?.code)

  const noProvider = await catches(() => appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: s1Id, mediaVersionBizId: v1Id },
    prompt: videoPrompt('模型未配置'),
    model: { providerId: 'not-registered', modelId: 'x' },
    duration: 5, aspectRatio: '16:9',
  }))
  ok(noProvider?.code === 'provider_not_found', '模型未配置被拒', noProvider?.code)
  const badModel = await catches(() => appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: s1Id, mediaVersionBizId: v1Id },
    prompt: videoPrompt('模型不可用'),
    model: { providerId: MOCK_PROVIDER_ID, modelId: 'no-such-model' },
    duration: 5, aspectRatio: '16:9',
  }))
  ok(badModel?.code === 'modelUnavailable', '模型不可用被拒', badModel?.code)

  const badDuration = await catches(() => appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: s1Id, mediaVersionBizId: v1Id },
    prompt: videoPrompt('时长不支持'),
    model: { providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL },
    duration: 7, aspectRatio: '16:9',
  }))
  ok(badDuration?.code === 'badDuration', '时长不支持被拒', badDuration?.code)
  const badAspect = await catches(() => appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: s1Id, mediaVersionBizId: v1Id },
    prompt: videoPrompt('比例不支持'),
    model: { providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL },
    duration: 5, aspectRatio: '4:3',
  }))
  ok(badAspect?.code === 'badAspect', '比例不支持被拒', badAspect?.code)
  const badResolution = await catches(() => appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: s1Id, mediaVersionBizId: v1Id },
    prompt: videoPrompt('分辨率不支持'),
    model: { providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL },
    duration: 5, aspectRatio: '16:9', resolution: '4k',
  }))
  ok(badResolution?.code === 'badResolution', '分辨率不支持被拒', badResolution?.code)

  const emptyPrompt = await catches(() => appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: s1Id, mediaVersionBizId: v1Id },
    prompt: '   ',
    model: { providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL },
    duration: 5, aspectRatio: '16:9',
  }))
  ok(emptyPrompt?.code === 'emptyPrompt', '提示词为空被拒', emptyPrompt?.code)

  const badRef = await catches(() => appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: s1Id, mediaVersionBizId: v1Id },
    prompt: videoPrompt('参考图失效'),
    model: { providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL },
    duration: 5, aspectRatio: '16:9',
    referenceImages: [{ versionBizId: 'MV_NOT_EXIST' }],
  }))
  ok(badRef?.code === 'badReference' || badRef?.code === 'referenceNotFound',
    '额外参考图无效被拒', badRef?.code)
  const badAdvanced = await catches(() => appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: s1Id, mediaVersionBizId: v1Id },
    prompt: videoPrompt('高级参数未登记'),
    model: { providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL },
    duration: 5, aspectRatio: '16:9',
    advanced: { motionStrength: 0.8 },
  }))
  ok(badAdvanced?.code === 'unsupportedAdvanced', '未登记的高级参数被拒', badAdvanced?.code)

  ok(videoJobCount() === before1, '全部校验失败均未建任务',
    `jobs=${videoJobCount()}`)

  head('③ 成功提交 → 19 项任务快照')
  mockAdapter.setBehavior('success')
  mockAdapter.setResultUrl(VIDEO_URL)
  mockAdapter.setLatency(0)
  const job3 = await submit('快照测试')
  ok(job3.status === 'succeeded', '任务提交并完成', job3.status)
  const snap = snapshotOfJob(job3)
  ok(Boolean(snap), '任务请求含 snapshot')
  const snapshotKeys = [
    'projectId', 'episodeId', 'sceneId', 'shotId', 'shotSnapshot',
    'shotImageVersionId', 'shotImageFileHash',
    'characterAssetIds', 'sceneAssetId', 'propAssetIds', 'assetImageVersionIds',
    'userPrompt', 'submittedPrompt', 'modelId', 'providerId',
    'params', 'createdAt', 'status', 'providerJobId',
  ]
  ok(snapshotKeys.every((k) => Object.prototype.hasOwnProperty.call(snap ?? {}, k)),
    '快照含 19 项关键字段', `keys=${Object.keys(snap ?? {}).length}`)
  ok(snap.shotImageVersionId === v1Id, '快照固定输入图片版本', snap.shotImageVersionId)
  ok(snap.shotImageFileHash === v1Sha, '快照含输入图片文件哈希')
  ok(snap.userPrompt === snap.submittedPrompt && snap.userPrompt === videoPrompt('快照测试'),
    '用户提示词 / 实际提交提示词分开保存且值正确')
  ok(snap.characterAssetIds.includes(charId) && snap.sceneAssetId === sceneAssetId,
    '快照含资产引用（角色 / 场景）',
    `${snap.characterAssetIds.join(',')} / ${snap.sceneAssetId}`)
  ok(snap.assetImageVersionIds.length >= 1, '快照含实际使用的资产图片版本')
  ok(snap.params.duration === 5 && snap.params.aspectRatio === '16:9'
    && snap.params.resolution === '720p', '快照含参数')

  head('④ 结果下载 → fileStatus=downloaded 且无版本（R-026）')
  let results = await appApi.videoGen.results({ root: ROOT, shotBizId: s1Id })
  const r3 = results.find((r) => r.jobBizId === job3.bizId)
  ok(r3?.fileStatus === 'downloaded', '结果文件状态 = downloaded', r3?.fileStatus)
  ok(r3?.versionBizId === null && r3?.reviewStatus === null, '下载后未自动建版本（R-026）')
  ok(Boolean(r3?.localPath) && existsSync(join(ROOT, ...String(r3.localPath).split('/'))),
    '结果文件已落盘', r3?.localPath)

  head('⑤ 显式保存 → 采用 / 暂不采用 / 删除（E-15 / R-026：不再隐式建版本）')

  // ① 未保存就采用 → 明确失败，且一条版本都不建
  mockAdapter.setResultUrl(videoUrlWith('adopt'))
  const jobA = await submit('采用测试')
  results = await appApi.videoGen.results({ root: ROOT, shotBizId: s1Id })
  const rA = results.find((r) => r.jobBizId === jobA.bizId && r.fileStatus === 'downloaded')
  ok(rA?.versionBizId === null && rA?.reviewStatus === null, '刚下载的结果只有文件，没有版本')
  const versionsBeforeAdopt = videoVersionCount()
  const adoptUnsaved = await catches(() =>
    appApi.videoGen.adoptResult({ root: ROOT, resultBizId: rA.resultBizId }))
  ok(adoptUnsaved?.code === 'resultNotSaved', '未保存直接采用 → resultNotSaved', adoptUnsaved?.code)
  ok(videoVersionCount() === versionsBeforeAdopt, '未保存采用没有建版本',
    String(videoVersionCount()))

  // ② 显式保存（幂等）→ 才能采用
  const savedA = await appApi.videoGen.saveResult({ root: ROOT, resultBizId: rA.resultBizId })
  ok(savedA.reviewStatus === 'pending_review' && savedA.reused === false,
    '「保存到当前镜头」→ 候选待审核（不自动采用）',
    `${savedA.versionBizId}/${savedA.reviewStatus}`)
  const savedAgain = await appApi.videoGen.saveResult({ root: ROOT, resultBizId: rA.resultBizId })
  ok(savedAgain.versionBizId === savedA.versionBizId && savedAgain.reused === true,
    '重复保存幂等：同一版本，不建第二版', savedAgain.versionBizId)
  ok(videoVersionCount() === versionsBeforeAdopt + 1, '保存只建一版',
    String(videoVersionCount()))
  const adoptOut = await appApi.videoGen.adoptResult({ root: ROOT, resultBizId: rA.resultBizId })
  ok(adoptOut.reviewStatus === 'adopted', 'adoptResult → adopted', adoptOut.reviewStatus)
  ok(adoptOut.versionBizId === savedA.versionBizId, '采用的就是保存出来的那一版',
    adoptOut.versionBizId)
  ok(adoptOut.shotVideoStatus === '已完成', '采用后分镜视频状态更新', adoptOut.shotVideoStatus)
  const adoptedRow = withSession(ROOT, (db) => db.prepare(
    `SELECT review_status FROM doc_media_version WHERE biz_id = ?`,
  ).get(adoptOut.versionBizId))
  ok(adoptedRow?.review_status === 'adopted', '版本落库为 adopted', adoptedRow?.review_status)
  ok(videoVersionCount() === versionsBeforeAdopt + 1, '采用没有另建版本', String(videoVersionCount()))

  // ③ 暂不采用：未保存 → 失败；保存后 → rejected，且不新建版本
  mockAdapter.setResultUrl(videoUrlWith('reject'))
  const jobB = await submit('暂不采用测试')
  results = await appApi.videoGen.results({ root: ROOT, shotBizId: s1Id })
  const rB = results.find((r) => r.jobBizId === jobB.bizId && r.fileStatus === 'downloaded')
  const versionsBeforeReject = videoVersionCount()
  const rejectUnsaved = await catches(() =>
    appApi.videoGen.rejectResult({ root: ROOT, resultBizId: rB.resultBizId }))
  ok(rejectUnsaved?.code === 'resultNotSaved', '未保存暂不采用 → resultNotSaved', rejectUnsaved?.code)
  ok(videoVersionCount() === versionsBeforeReject, '未保存暂不采用没有建版本')
  const savedB = await appApi.videoGen.saveResult({ root: ROOT, resultBizId: rB.resultBizId })
  const rejectOut = await appApi.videoGen.rejectResult({ root: ROOT, resultBizId: rB.resultBizId })
  ok(rejectOut.reviewStatus === 'rejected', 'rejectResult → rejected', rejectOut.reviewStatus)
  ok(rejectOut.versionBizId === savedB.versionBizId, 'reject 复用已保存版本', rejectOut.versionBizId)
  const rejectedRow = withSession(ROOT, (db) => db.prepare(
    `SELECT review_status FROM doc_media_version WHERE biz_id = ?`,
  ).get(rejectOut.versionBizId))
  ok(rejectedRow?.review_status === 'rejected', '版本落库为 rejected', rejectedRow?.review_status)
  ok(videoVersionCount() === versionsBeforeReject + 1, 'reject 没有另建版本',
    String(videoVersionCount()))

  // ④ 删除：未保存 → 失败；保存后 → 逻辑删除（deleted_at 唯一标记，review_status 保持前值）
  mockAdapter.setResultUrl(videoUrlWith('delete'))
  const jobC = await submit('删除测试')
  results = await appApi.videoGen.results({ root: ROOT, shotBizId: s1Id })
  const rC = results.find((r) => r.jobBizId === jobC.bizId && r.fileStatus === 'downloaded')
  const versionsBeforeDelete = videoVersionCount()
  const deleteUnsaved = await catches(() =>
    appApi.videoGen.deleteResult({ root: ROOT, resultBizId: rC.resultBizId }))
  ok(deleteUnsaved?.code === 'resultNotSaved', '未保存删除 → resultNotSaved', deleteUnsaved?.code)
  ok(videoVersionCount() === versionsBeforeDelete, '未保存删除没有建版本')
  const savedC = await appApi.videoGen.saveResult({ root: ROOT, resultBizId: rC.resultBizId })
  const deleteOut = await appApi.videoGen.deleteResult({ root: ROOT, resultBizId: rC.resultBizId })
  ok(deleteOut.reviewStatus === 'deleted', 'deleteResult → deleted', deleteOut.reviewStatus)
  ok(deleteOut.versionBizId === savedC.versionBizId, 'delete 复用已保存版本', deleteOut.versionBizId)
  const deletedRow = withSession(ROOT, (db) => db.prepare(
    `SELECT review_status, deleted_at, deleted_prev_status FROM doc_media_version WHERE biz_id = ?`,
  ).get(deleteOut.versionBizId))
  ok(deletedRow?.review_status === 'pending_review',
    '删除后 review_status 保持删除前值（E-17，不写 deleted）', deletedRow?.review_status)
  ok(Number(deletedRow?.deleted_at) > 0 && deletedRow?.deleted_prev_status === 'pending_review',
    '删除写 deleted_at 与删除前状态（迁移 44 / E-17）',
    `${deletedRow?.deleted_at}/${deletedRow?.deleted_prev_status}`)
  ok(existsSync(join(ROOT, ...String(rC.localPath).split('/'))), '删除不物理删文件')
  ok(videoVersionCount() === versionsBeforeDelete + 1, 'delete 没有另建版本',
    String(videoVersionCount()))
  // R-046：内容不同 → 三个结果各自一版；同内容才复用（见 legacy13）
  ok(new Set([adoptOut.versionBizId, rejectOut.versionBizId, deleteOut.versionBizId]).size === 3,
    '三个视频结果各自一版（内容不同不互相复用）',
    `${adoptOut.versionBizId}/${rejectOut.versionBizId}/${deleteOut.versionBizId}`)
  const jobStill = await appApi.jobs.get({ root: ROOT, jobBizId: jobC.bizId })
  ok(jobStill.status === 'succeeded' && jobStill.results.length === 1,
    '删除不影响任务历史', `${jobStill.status}/${jobStill.results.length}`)

  head('⑥ 重复提交保护')
  const dupPrompt = videoPrompt('幂等保护')
  const dup1 = await appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: s1Id, mediaVersionBizId: v1Id },
    prompt: dupPrompt,
    model: { providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL },
    duration: 5, aspectRatio: '16:9',
  })
  const jobsAfterDup1 = videoJobCount()
  const dup2 = await appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: s1Id, mediaVersionBizId: v1Id },
    prompt: dupPrompt,
    model: { providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL },
    duration: 5, aspectRatio: '16:9',
  })
  ok(dup1.jobBizId === dup2.jobBizId && dup2.reused === true,
    '同参数连续提交 → 同一条任务', `${dup1.jobBizId} / reused=${dup2.reused}`)
  ok(videoJobCount() === jobsAfterDup1, '重复提交未建第二条任务', String(videoJobCount()))
  ok(dup1.idempotencyKey === dup2.idempotencyKey, '幂等键一致')

  head('⑦ 下载失败：任务 succeeded、结果 download_failed、可重新下载、不重新生成')
  mockAdapter.setResultUrl('mock://results/fail/1')
  const jobF = await submit('下载失败测试')
  ok(jobF.status === 'succeeded', '下载失败但任务 = succeeded', jobF.status)
  let resultsF = await appApi.videoGen.results({ root: ROOT, shotBizId: s1Id })
  const rF = resultsF.find((r) => r.jobBizId === jobF.bizId)
  ok(rF?.fileStatus === 'download_failed', '结果文件状态 = download_failed', rF?.fileStatus)
  ok(Boolean(rF?.downloadError), '保留下载错误信息', rF?.downloadError)
  ok(rF?.versionBizId === null, '下载失败不建版本')

  const submitsBefore = mockAdapter.getStats().submits
  const jobsBeforeRedownload = videoJobCount()
  mockAdapter.setResultUrl(VIDEO_URL)
  const redl = await appApi.videoGen.redownload({ root: ROOT, jobBizId: jobF.bizId })
  ok(redl.attempted === 1 && redl.downloaded === 1, '重新下载成功',
    `attempted=${redl.attempted} downloaded=${redl.downloaded}`)
  resultsF = await appApi.videoGen.results({ root: ROOT, shotBizId: s1Id })
  const rF2 = resultsF.find((r) => r.jobBizId === jobF.bizId)
  ok(rF2?.fileStatus === 'downloaded', '重新下载后 fileStatus=downloaded', rF2?.fileStatus)
  ok(mockAdapter.getStats().submits === submitsBefore, '重新下载没有重新提交（无新提交）')
  ok(videoJobCount() === jobsBeforeRedownload, '重新下载没有新建任务（不重新生成）')
  const jobFAfter = await appApi.jobs.get({ root: ROOT, jobBizId: jobF.bizId })
  ok(jobFAfter.status === 'succeeded', '重新下载不改任务状态', jobFAfter.status)

  const history = await appApi.videoGen.history({ root: ROOT, shotBizId: s1Id })
  ok(history.length > 0 && history.length <= 5, '历史最多 5 条', String(history.length))

  head('⑧ 参考素材 / 其他镜头参考图 / 首尾帧（V1 清单 D / F）')
  const s3 = await appApi.workbench.createShot({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
  })
  const s3Img = join(FIXTURES, 'shot-s3.png')
  writePng(s3Img, 's3-ref')
  await appApi.asset.importImages({
    root: ROOT, assetType: 'shot', assetBizId: s3.shotBizId, files: [s3Img],
  })
  const s3Detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: s3.shotBizId })
  const s3Version = s3Detail.versions.find((v) => v.mediaType === 'image')
  await appApi.asset.adopt({ root: ROOT, versionBizId: s3Version.bizId })

  const tempFile = join(FIXTURES, 'ref-temp.png')
  writePng(tempFile, 'ref-temp')
  const tempRes = await appApi.workbench.importTempRef({
    root: ROOT, shotBizId: s1Id, files: [tempFile],
  })
  ok(tempRes.imported === 1 && tempRes.refs.length === 1, '导入镜头参考素材（临时参考）',
    String(tempRes.imported))
  const ctx2 = await appApi.videoGen.context({
    root: ROOT, shotBizId: s1Id, mediaVersionBizId: v1Id,
  })
  ok(ctx2.tempRefs.length === 1 && ctx2.tempRefs[0].bizId === tempRes.refs[0].bizId,
    'UI-09 上下文带回参考素材（不建资产版本）')

  const others = await appApi.workbench.adoptedImages({
    root: ROOT, excludeShotBizId: s1Id,
  })
  ok(others.some((r) => r.versionBizId === s3Version.bizId),
    '可列出其他镜头的已采用图', others.map((r) => r.shotLabel).join(','))

  const g1 = await appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: s1Id, mediaVersionBizId: v1Id },
    prompt: videoPrompt('参考素材加首尾帧'),
    model: { providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL },
    duration: 5, aspectRatio: '16:9',
    referenceImages: [{ tempRefBizId: tempRes.refs[0].bizId }],
    lastFrame: { versionBizId: v1Id },
  })
  const j1 = await appApi.jobs.get({ root: ROOT, jobBizId: g1.jobBizId })
  ok(j1.request.lastFrameImageVersionId === v1Id, '任务固定尾帧版本 ID', j1.request.lastFrameImageVersionId)
  ok(Array.isArray(j1.request.referenceImages)
    && j1.request.referenceImages[0].kind === 'tempRef'
    && j1.request.referenceImages[0].bizId === tempRes.refs[0].bizId,
  '任务快照记录参考素材（kind=tempRef）')
  const snap1 = j1.request.snapshot ?? {}
  ok(snap1.params.lastFrameVersionId === v1Id, '任务快照 params 记录首尾帧版本 ID')
  ok(snap1.params.lastFrameTempRefBizId === null &&
    snap1.params.lastFrameImage?.bizId === v1Id, '尾帧文件身份进快照')
  ok(snap1.params.referenceImages[0]?.kind === 'tempRef' &&
    snap1.params.referenceImages[0]?.sha256 === tempRes.refs[0].sha256,
  '快照记录参考素材文件哈希')

  const g2 = await appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: s1Id, mediaVersionBizId: v1Id },
    prompt: videoPrompt('其他镜头参考图'),
    model: { providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL },
    duration: 5, aspectRatio: '16:9',
    referenceImages: [{ versionBizId: s3Version.bizId }],
  })
  const j2 = await appApi.jobs.get({ root: ROOT, jobBizId: g2.jobBizId })
  ok(j2.request.referenceImages?.[0]?.bizId === s3Version.bizId,
    '其他镜头已采用图可作本次生成参考图')

  const g3 = await appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: s1Id, mediaVersionBizId: v1Id },
    prompt: videoPrompt('尾帧来自参考素材'),
    model: { providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL },
    duration: 5, aspectRatio: '16:9',
    lastFrame: { tempRefBizId: tempRes.refs[0].bizId },
  })
  const j3 = await appApi.jobs.get({ root: ROOT, jobBizId: g3.jobBizId })
  ok(j3.request.snapshot?.params?.lastFrameTempRefBizId === tempRes.refs[0].bizId
    && j3.request.snapshot?.params?.lastFrameVersionId === null,
  '尾帧可来自临时参考素材（记录 ref ID）')

  const models2 = await appApi.videoGen.models({ root: ROOT })
  const mockModel = models2.find((m) => m.providerId === MOCK_PROVIDER_ID
    && m.modelId === MOCK_VIDEO_MODEL)
  ok(mockModel?.supportsFirstLastFrame === true && mockModel?.supportsMultiReference === true,
    '模型能力暴露 firstLastFrame / multiReference（界面据此显示）')

  const noFlf = await catches(() => appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: s1Id, mediaVersionBizId: v1Id },
    prompt: videoPrompt('不支持首尾帧'),
    model: { providerId: NO_FLF_PROVIDER, modelId: 'no-flf-video' },
    duration: 5, aspectRatio: '16:9',
    lastFrame: { versionBizId: v1Id },
  }))
  ok(noFlf?.code === 'firstLastFrameUnsupported', '模型不支持首尾帧 → 明确拒绝', noFlf?.code)

  const noRefCap = await catches(() => appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: s1Id, mediaVersionBizId: v1Id },
    prompt: videoPrompt('不支持多参考图'),
    model: { providerId: NO_FLF_PROVIDER, modelId: 'no-flf-video' },
    duration: 5, aspectRatio: '16:9',
    referenceImages: [{ versionBizId: v1Id }],
  }))
  ok(noRefCap?.code === 'badReference', '模型不支持多参考图 → 明确拒绝', noRefCap?.code)
} finally {
  try { unregisterProvider(NO_FLF_PROVIDER) } catch { /* ignore */ }
  closeAllSessions()
  for (const dir of [ROOT, FIXTURES]) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log(`失败项：${fails.join('、')}`)
  process.exit(1)
}
console.log('✅ PASS —— UI-09 1–7 后端链路可用')
