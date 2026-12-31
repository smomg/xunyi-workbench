#!/usr/bin/env node
/**
 * E-15 自检：视频结果显式保存（R-026「生成 ≠ 保存 ≠ 采用」）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/e15-video-save-test.mjs
 *
 * 口径（`workbench/video-gen.ts` + `project/media-result.ts`）：
 *   · 生成成功后结果只是落盘文件（`doc_media_file` + `doc_job_result`），不建版本；
 *   · 必须显式「保存到当前镜头」才建 `pending_review` 版本；
 *   · 采用 / 暂不采用 / 删除都**不再隐式建版本**，未保存时明确 `resultNotSaved`；
 *   · 保存幂等（同一条结果重复保存返回同一版本），保存不采用、不设默认。
 */

import { existsSync } from 'node:fs'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const TS = new Date().toISOString().replace(/[:.]/g, '-')
const DATA = join(process.cwd(), '.cache', `e15-data-${TS}`)
const ROOT = join(process.cwd(), '.cache', `e15-proj-${TS}`)
mkdirSync(DATA, { recursive: true })

const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'e15', version: '0', dataDir: DATA })
const { appApi, closeAllSessions, sessionDb } = await import('../src/main/api/index.ts')
const { mockAdapter } = await import('../src/main/providers/registry.ts')
const { MOCK_PROVIDER_ID, MOCK_VIDEO_MODEL } = await import('../src/main/providers/mock.ts')

let pass = 0
const fails = []
const ok = (cond, name, detail = '') => {
  if (cond) { pass += 1; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)

const VIDEO_BYTES = Buffer.from('00000020667479706d703432000000006d70343169736f6d', 'hex')
/** 每个用例内容不同（saveResult 对「同资产 + 同哈希」会复用，R-046） */
const videoUrlWith = (tag) =>
  `data:video/mp4;base64,${Buffer.concat([VIDEO_BYTES, Buffer.from(`-${tag}`)]).toString('base64')}`

const PNG_HEAD = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
function writePng(path, seed) {
  writeFileSync(path, Buffer.concat([PNG_HEAD, Buffer.from(`-${seed}`)]))
}

async function catches(fn) {
  try { await fn(); return null } catch (e) { return e }
}

let shotBizId = ''
const rowOne = (sql, ...args) => sessionDb(ROOT).prepare(sql).get(...args)
const videoVersionCount = () => Number(
  rowOne(
    `SELECT COUNT(*) AS n FROM doc_media_version
      WHERE asset_type = 'shot' AND asset_biz_id = ? AND media_kind = 'video'`,
    shotBizId,
  ).n ?? 0,
)

/** 推到终态（mock：第 1 次查询生成中、第 2 次成功） */
async function runJob(jobBizId) {
  for (let i = 0; i < 8; i += 1) {
    const j = await appApi.jobs.get({ root: ROOT, jobBizId })
    if (j.status === 'succeeded' || j.status === 'failed' || j.status === 'cancelled') return j
    await appApi.jobs.runOnce({ root: ROOT })
  }
  return appApi.jobs.get({ root: ROOT, jobBizId })
}

let inputVersionId = ''

async function submit(label, tag) {
  mockAdapter.setResultUrl(videoUrlWith(tag))
  const gen = await appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId, mediaVersionBizId: inputVersionId },
    prompt: `E-15 显式保存：${label}，镜头缓慢推进。`,
    model: { providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL },
    duration: 5,
    aspectRatio: '16:9',
    resolution: '720p',
  })
  const job = await runJob(gen.jobBizId)
  const results = await appApi.videoGen.results({ root: ROOT, shotBizId })
  const result = results.find((r) => r.jobBizId === job.bizId && r.fileStatus === 'downloaded')
  return { job, result }
}

try {
  head('① 准备：镜头 + 已采用输入图 + 生成一条成功结果')
  await appApi.project.create({ root: ROOT, name: 'E-15 视频显式保存' })
  const ep = await appApi.workbench.createEpisode({ root: ROOT, title: '第一集' })
  const sc = await appApi.workbench.createScene({
    root: ROOT, episodeBizId: ep.episodeBizId, name: '雨夜街头',
  })
  const shot = await appApi.workbench.createShot({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
    duration: 3,
  })
  shotBizId = shot.shotBizId
  const img = join(DATA, 'input.png')
  writePng(img, 'input')
  await appApi.asset.importImages({
    root: ROOT, assetType: 'shot', assetBizId: shotBizId, files: [img],
  })
  const shotDetail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId })
  inputVersionId = shotDetail.versions.find((v) => v.mediaType === 'image').bizId
  await appApi.asset.adopt({ root: ROOT, versionBizId: inputVersionId })
  mockAdapter.setLatency(0)
  mockAdapter.setBehavior('success')

  head('② 生成成功 → 结果只有文件，没有版本')
  const a = await submit('未保存', 'a')
  ok(a.job.status === 'succeeded', '任务成功', a.job.status)
  ok(Boolean(a.result), '结果已下载', String(a.result?.fileStatus))
  ok(a.result?.versionBizId === null && a.result?.reviewStatus === null,
    '下载后不自动建版本（R-026）', String(a.result?.versionBizId))
  ok(videoVersionCount() === 0, '库里没有视频版本', String(videoVersionCount()))
  ok(existsSync(join(ROOT, ...String(a.result?.localPath).split('/'))), '结果文件已落盘',
    a.result?.localPath)

  head('③ 未保存：采用 / 暂不采用 / 删除都必须失败，且不建版本')
  const adoptUnsaved = await catches(() =>
    appApi.videoGen.adoptResult({ root: ROOT, resultBizId: a.result.resultBizId }))
  ok(adoptUnsaved?.code === 'resultNotSaved', '未保存采用 → resultNotSaved', adoptUnsaved?.code)
  ok(String(adoptUnsaved?.message ?? '').includes('保存到当前镜头'), '报错说清要先保存',
    String(adoptUnsaved?.message ?? '').slice(0, 40))
  const rejectUnsaved = await catches(() =>
    appApi.videoGen.rejectResult({ root: ROOT, resultBizId: a.result.resultBizId }))
  ok(rejectUnsaved?.code === 'resultNotSaved', '未保存暂不采用 → resultNotSaved', rejectUnsaved?.code)
  const deleteUnsaved = await catches(() =>
    appApi.videoGen.deleteResult({ root: ROOT, resultBizId: a.result.resultBizId }))
  ok(deleteUnsaved?.code === 'resultNotSaved', '未保存删除 → resultNotSaved', deleteUnsaved?.code)
  ok(videoVersionCount() === 0, '三个动作都没有隐式建版本（E-15）', String(videoVersionCount()))
  ok(existsSync(join(ROOT, ...String(a.result.localPath).split('/'))), '未保存结果的文件还在')

  head('④ 显式保存 → 候选待审核；幂等，不采用、不设默认')
  const saved = await appApi.videoGen.saveResult({ root: ROOT, resultBizId: a.result.resultBizId })
  ok(saved.reviewStatus === 'pending_review', '保存 → pending_review（候选待审核）', saved.reviewStatus)
  ok(saved.reused === false && saved.versionNo === 1, '第一次保存新建 v1',
    `${saved.versionNo}/${saved.reused}`)
  ok(saved.assetType === 'shot' && saved.assetBizId === shotBizId, '保存到当前镜头', saved.assetBizId)
  ok(videoVersionCount() === 1, '只建了一条版本', String(videoVersionCount()))
  const savedRow = rowOne(
    `SELECT review_status, is_default, deleted_at FROM doc_media_version WHERE biz_id = ?`,
    saved.versionBizId,
  )
  ok(savedRow?.review_status === 'pending_review' && Number(savedRow?.is_default) === 0,
    '保存不自动采用、不设默认', `${savedRow?.review_status}/${savedRow?.is_default}`)
  ok(savedRow?.deleted_at === null, '保存后未删除', String(savedRow?.deleted_at))

  const savedAgain = await appApi.videoGen.saveResult({ root: ROOT, resultBizId: a.result.resultBizId })
  ok(savedAgain.versionBizId === saved.versionBizId && savedAgain.reused === true,
    '重复保存幂等：同一版本（reused=true）', savedAgain.versionBizId)
  ok(videoVersionCount() === 1, '重复保存不建第二版', String(videoVersionCount()))

  head('⑤ 保存后才能采用：只改 review_status，不建版本')
  const adopted = await appApi.videoGen.adoptResult({ root: ROOT, resultBizId: a.result.resultBizId })
  ok(adopted.reviewStatus === 'adopted' && adopted.versionBizId === saved.versionBizId,
    '采用的就是保存出来的那一版', `${adopted.versionBizId}/${adopted.reviewStatus}`)
  ok(videoVersionCount() === 1, '采用没有另建版本', String(videoVersionCount()))
  ok(Number(rowOne(
    `SELECT is_default FROM doc_media_version WHERE biz_id = ?`, saved.versionBizId,
  ).is_default) === 0, '采用不自动设默认（R-027）')

  head('⑥ 第二条结果：各自独立保存/审核，不互相复用')
  const b = await submit('第二条', 'b')
  ok(b.result.versionBizId === null, '第二条结果同样需要显式保存')
  const savedB = await appApi.videoGen.saveResult({ root: ROOT, resultBizId: b.result.resultBizId })
  ok(savedB.versionBizId !== saved.versionBizId && savedB.versionNo === 2,
    '内容不同 → 另建 v2', `${savedB.versionBizId}/v${savedB.versionNo}`)
  const rejected = await appApi.videoGen.rejectResult({ root: ROOT, resultBizId: b.result.resultBizId })
  ok(rejected.reviewStatus === 'rejected' && rejected.versionBizId === savedB.versionBizId,
    '暂不采用复用已保存版本', `${rejected.versionBizId}/${rejected.reviewStatus}`)
  ok(videoVersionCount() === 2, '暂不采用不建版本', String(videoVersionCount()))
  const bStatus = rowOne(
    `SELECT review_status FROM doc_media_version WHERE biz_id = ?`, savedB.versionBizId,
  ).review_status
  ok(bStatus === 'rejected', '暂不采用后版本落库 rejected', String(bStatus))

  head('⑦ 删除：只逻辑删除已保存版本（deleted_at），不建版本')
  const before = videoVersionCount()
  const deleted = await appApi.videoGen.deleteResult({ root: ROOT, resultBizId: b.result.resultBizId })
  ok(deleted.reviewStatus === 'deleted' && deleted.versionBizId === savedB.versionBizId,
    '删除已保存版本 → deleted', `${deleted.versionBizId}/${deleted.reviewStatus}`)
  ok(videoVersionCount() === before, '删除不建版本', String(videoVersionCount()))
  const delRow = rowOne(
    `SELECT review_status, deleted_at, deleted_prev_status FROM doc_media_version WHERE biz_id = ?`,
    savedB.versionBizId,
  )
  ok(Number(delRow?.deleted_at) > 0 && delRow?.deleted_prev_status === 'rejected'
    && delRow?.review_status === 'rejected',
  '删除只写 deleted_at，review_status 保持删除前的 rejected（E-17）',
  `${delRow?.review_status}/${delRow?.deleted_at}/${delRow?.deleted_prev_status}`)
  ok(existsSync(join(ROOT, ...String(b.result.localPath).split('/'))), '删除不物理删文件')
  const deletedAgain = await appApi.videoGen.deleteResult({ root: ROOT, resultBizId: b.result.resultBizId })
  ok(deletedAgain.reviewStatus === 'deleted', '重复删除幂等', deletedAgain.reviewStatus)

  head('⑧ change_log：保存 / 采用 / 删除都留痕')
  const ops = sessionDb(ROOT).prepare(
    `SELECT op, COUNT(*) AS n FROM change_log
      WHERE op IN ('media-save-result', 'media-adopt', 'video-result-delete')
      GROUP BY op`,
  ).all().map((r) => `${r.op}:${r.n}`)
  ok(ops.some((x) => x.startsWith('media-save-result:')), '保存写 media-save-result', ops.join(','))
  ok(ops.some((x) => x.startsWith('media-adopt:')), '采用写 media-adopt', ops.join(','))
  ok(ops.some((x) => x.startsWith('video-result-delete:')), '删除写 video-result-delete', ops.join(','))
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
console.log('✅ PASS —— E-15 视频结果显式保存（generate ≠ save ≠ adopt）')
