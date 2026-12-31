#!/usr/bin/env node
/**
 * 视频生成链路自检 —— 异步任务 + 轮询 + 下载 + 使用关系 + 工作台视频区。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON .cache/video-test.mjs
 *
 * 不启动 Electron、不联网（本地 http 服务提供几百字节的假 mp4）、不写 %APPDATA%。
 * 测试工程与临时数据都在 `.cache/video-test-*`，结束后删除。
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { appApi, closeAllSessions, sessionDb } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'
import { mockAdapter } from '../src/main/providers/registry.ts'
import { startJobLoop } from '../src/main/jobs/loop.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const ROOT = join(APP, '.cache', `video-test-${STAMP}`)
const DATA = join(APP, '.cache', `video-test-data-${STAMP}`)
const SHOT = 'SHOT_TEST_0001'

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)

/** 几百字节的假 mp4（ftyp + mdat；下载链路不解析内容，只验字节与哈希） */
function fakeMp4() {
  const ftyp = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypisom', 'ascii'),
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
    Buffer.from('isomiso2', 'ascii'),
  ])
  const body = Buffer.alloc(300, 0x21)
  const size = Buffer.alloc(4)
  size.writeUInt32BE(body.length + 8, 0)
  const mdat = Buffer.concat([size, Buffer.from('mdat', 'ascii'), body])
  return Buffer.concat([ftyp, mdat])
}

const MP4 = fakeMp4()
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

const server = createServer((req, res) => {
  if (req.url === '/fake.mp4') {
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': String(MP4.length) })
    res.end(MP4)
    return
  }
  res.writeHead(404, { 'content-type': 'text/plain' })
  res.end('not found')
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const BASE = `http://127.0.0.1:${server.address().port}`

setAppMeta({ name: 'video-test', version: 'test', dataDir: DATA })

let loop = null
try {
  mkdirSync(DATA, { recursive: true })
  await appApi.project.create({ root: ROOT, name: '视频链路自检' })
  const db = sessionDb(ROOT)

  // 工作台的镜头来自 doc_shot（资料导入写的表）；这里直接插入一条
  // 迁移 46 之后 doc_shot.episode_biz_id 必须指向存在的集，所以先补 EP001
  const now = Date.now()
  db.prepare(
    `INSERT INTO doc_episode(biz_id, episode_number, title, created_at, updated_at)
     VALUES('EP001', 1, '视频链路自检集', ?, ?)`,
  ).run(now, now)
  db.prepare(
    `INSERT INTO doc_shot(biz_id, episode_biz_id, shot_number, shot_description, shot_size,
                          dialogue, duration, created_at, updated_at)
     VALUES(?,?,?,?,?,?,?,?,?)`,
  ).run(SHOT, 'EP001', 1, '雨夜门口，她回头', '中景', '我等你很久了。', 3, now, now)

  // 输入图（首帧）：走真实导入 + 采用
  const imgPath = join(DATA, 'frame.png')
  writeFileSync(imgPath, PNG)
  const imported = await appApi.asset.importImages({
    root: ROOT, assetType: 'shot', assetBizId: SHOT, files: [imgPath],
  })
  const detail0 = await appApi.asset.detail({ root: ROOT, assetType: 'shot', assetBizId: SHOT })
  const INPUT = detail0.versions[0]?.bizId
  await appApi.asset.adopt({ root: ROOT, versionBizId: INPUT })
  ok(imported.imported === 1 && detail0.versions[0].mediaType === 'image', '输入图已导入（image）', INPUT)

  mockAdapter.resetStats()
  mockAdapter.setLatency(0)
  mockAdapter.setResultUrl(`${BASE}/fake.mp4`)

  head('① mock 视频：submit → runOnce 两次（queued/generating → succeeded）')
  const created = await appApi.jobs.create({
    root: ROOT,
    kind: 'video',
    providerId: 'mock',
    modelId: 'mock-video-1',
    episodeBizId: 'EP001',
    shotBizId: SHOT,
    request: {
      prompt: '雨夜，她回头',
      duration: 3,
      aspectRatio: '16:9',
      inputMediaVersionBizId: INPUT,
      assetType: 'shot',
      assetBizId: SHOT,
    },
  })
  const r1 = await appApi.jobs.runOnce({ root: ROOT })
  const j1 = await appApi.jobs.get({ root: ROOT, jobBizId: created.bizId })
  ok(r1.processed === 1, '第一轮提交了 1 条', JSON.stringify(r1))
  ok(j1.status === 'generating' && j1.phase === 'generate', '第一轮后：generating / generate（云端 processing）',
    `${j1.status}/${j1.phase}`)
  ok(typeof j1.providerJobId === 'string' && j1.providerJobId.startsWith('mock-video-'), '拿到 providerJobId',
    j1.providerJobId)
  ok(mockAdapter.getStats().queries === 1, '查询了 1 次（processing）', String(mockAdapter.getStats().queries))

  const r2 = await appApi.jobs.runOnce({ root: ROOT })
  const j2 = await appApi.jobs.get({ root: ROOT, jobBizId: created.bizId })
  ok(r2.polled === 1, '第二轮轮询了 1 条', JSON.stringify(r2))
  ok(j2.status === 'succeeded' && j2.phase === 'fetch', '第二轮后：succeeded / fetch', `${j2.status}/${j2.phase}`)
  ok(mockAdapter.getStats().queries === 2, '共查询 2 次（第二次 succeeded）', String(mockAdapter.getStats().queries))
  ok(j2.attempts.some((a) => a.note && a.note.includes('生成中')), 'attempt 里看得到"生成中"')

  head('② 落盘：media/videos/shots/VID_000001.mp4 + candidate 版本 + downloaded')
  const result = j2.results[0]
  ok(j2.results.length === 1 && result.mediaType === 'video', '结果 1 条且是 video', String(j2.results.length))
  ok(result.fileStatus === 'downloaded', 'result fileStatus = downloaded', result.fileStatus)
  ok(result.localPath === 'media/videos/shots/VID_000001.mp4', '落盘路径固定 VID_000001.mp4', result.localPath)
  const absVideo = join(ROOT, ...String(result.localPath).split('/'))
  ok(existsSync(absVideo), '文件真的在盘上', absVideo)
  const bytes = statSync(absVideo).size
  ok(bytes === MP4.length && bytes > 200, '字节数与假 mp4 一致', `${bytes} bytes`)
  const fileHash = createHash('sha256').update(readFileSync(absVideo)).digest('hex')
  const fileRow = db.prepare(
    `SELECT biz_id, rel_path, mime, size, sha256 FROM doc_media_file WHERE rel_path = ?`,
  ).get(result.localPath)
  ok(fileRow.sha256 === fileHash, 'sha256 与文件一致（身份=哈希）', fileHash.slice(0, 12) + '…')
  ok(fileRow.biz_id === 'VID_000001' && fileRow.mime === 'video/mp4', 'doc_media_file = VID_000001 / video/mp4',
    `${fileRow.biz_id} ${fileRow.mime}`)
  const resultLink = db.prepare(
    `SELECT media_file_biz_id FROM doc_job_result WHERE biz_id = ?`,
  ).get(result.bizId)
  ok(resultLink.media_file_biz_id === fileRow.biz_id,
    '迁移 49：下载结果写入 media_file_biz_id（身份，不是只靠路径）',
    `${resultLink.media_file_biz_id} / ${fileRow.biz_id}`)
  const verRow = db.prepare(
    `SELECT v.biz_id, v.review_status, v.asset_type, v.asset_biz_id
     FROM doc_media_version v JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
     WHERE f.rel_path = ?`,
  ).get(result.localPath)
  ok(!verRow, 'R-026：视频下载后**没有**自动建 media_version', JSON.stringify(verRow ?? null))

  // 用户在工作台点「保存到当前镜头」才建版本（R-026）
  const savedVideo = await appApi.media.saveResult({
    root: ROOT, resultBizId: result.bizId, assetType: 'shot', assetBizId: SHOT,
  })
  ok(savedVideo.reviewStatus === 'pending_review', '保存后视频 review_status = pending_review', savedVideo.reviewStatus)
  ok(savedVideo.assetType === 'shot' && savedVideo.assetBizId === SHOT, '版本挂在镜头下',
    `${savedVideo.assetType}/${savedVideo.assetBizId}`)
  const savedAgain = await appApi.media.saveResult({
    root: ROOT, resultBizId: result.bizId, assetType: 'shot', assetBizId: SHOT,
  })
  ok(savedAgain.reused === true && savedAgain.versionBizId === savedVideo.versionBizId,
    '重复保存视频结果幂等', savedVideo.versionBizId)

  head('③ 输入图片版本被记录（doc_media_usage → detail 可见）')
  const usage = db.prepare(
    `SELECT media_version_biz_id, target_type, target_biz_id FROM doc_media_usage
     WHERE target_type = 'job' AND target_biz_id = ?`,
  ).all(created.bizId)
  ok(usage.length === 1, 'usage 一条', String(usage.length))
  ok(usage[0]?.media_version_biz_id === INPUT, 'usage 指向输入图版本', usage[0]?.media_version_biz_id)
  const shotDetail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: SHOT })
  const videoRow = shotDetail.videos?.[0]
  ok(shotDetail.versions.length === 2, 'detail.versions 含图片 + 视频', String(shotDetail.versions.length))
  ok(shotDetail.versions.some((v) => v.mediaType === 'video'), 'versions 用 mediaType 区分')
  ok(videoRow?.inputMediaVersionBizId === INPUT, 'detail.videos 里能看到输入图版本', videoRow?.inputMediaVersionBizId)
  ok(videoRow?.relPath === result.localPath && videoRow?.reviewStatus === 'pending_review', 'detail.videos 含 relPath / status',
    videoRow?.relPath)

  const listed = await appApi.workbench.listVideos({ root: ROOT, shotBizId: SHOT })
  ok(listed.length === 1 && listed[0].bizId === savedVideo.versionBizId, 'workbench.listVideos 返回该视频', String(listed.length))

  head('④ 输入版本不存在 → 明确报错')
  const jobsBefore = db.prepare(`SELECT COUNT(*) AS n FROM doc_job`).get().n
  let badInput = null
  try {
    await appApi.workbench.generateVideo({
      root: ROOT, shotBizId: SHOT, inputMediaVersionBizId: 'MV_999999',
      prompt: '不存在的输入图', providerId: 'mock', modelId: 'mock-video-1',
    })
  } catch (e) { badInput = e }
  ok(badInput !== null, '抛错而不是建任务')
  ok(badInput?.code === 'inputVersionNotFound', '错误码 inputVersionNotFound', badInput?.code)
  ok(/不存在/.test(badInput?.message ?? ''), '错误信息说明版本不存在', badInput?.message)
  ok(db.prepare(`SELECT COUNT(*) AS n FROM doc_job`).get().n === jobsBefore, '没有多余任务落库')

  head('⑤ 下载 404 → result download_failed / 任务 succeeded / 不重新生成')
  mockAdapter.setResultUrl(`${BASE}/missing.mp4`)
  const gen404 = await appApi.workbench.generateVideo({
    root: ROOT, shotBizId: SHOT, inputMediaVersionBizId: INPUT,
    prompt: '雨夜 404', providerId: 'mock', modelId: 'mock-video-1', duration: 3, aspectRatio: '16:9',
  })
  const before404 = await appApi.jobs.get({ root: ROOT, jobBizId: gen404.jobBizId })
  ok(before404.status === 'generating' && before404.providerJobId !== null, 'generateVideo 建了视频任务并提交',
    `${before404.status}/${before404.phase}`)
  await appApi.jobs.runOnce({ root: ROOT })
  await appApi.jobs.runOnce({ root: ROOT })
  const after404 = await appApi.jobs.get({ root: ROOT, jobBizId: gen404.jobBizId })
  ok(after404.status === 'succeeded', '任务仍是 succeeded（下载失败不重生成）', after404.status)
  ok(after404.providerJobId === before404.providerJobId, 'providerJobId 没变（没有重新提交）')
  const failed = after404.results[0]
  ok(failed.fileStatus === 'download_failed', 'result fileStatus = download_failed', failed.fileStatus)
  ok(/HTTP 404/.test(String(failed.meta?.downloadError ?? '')), '失败原因带 HTTP 404', String(failed.meta?.downloadError))
  ok(after404.attempts.filter((a) => a.phase === 'submit').length === 1, '只有一次 submit attempt',
    String(after404.attempts.filter((a) => a.phase === 'submit').length))
  const videoCount = db.prepare(
    `SELECT COUNT(*) AS n FROM doc_media_version v JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
     WHERE v.asset_type = 'shot' AND v.asset_biz_id = ? AND f.mime LIKE 'video/%'`,
  ).get(SHOT).n
  ok(videoCount === 1, '没有新增视频版本', String(videoCount))

  head('⑥ stop() 后 loop 不再跑（计数器）')
  mockAdapter.setResultUrl(`${BASE}/fake.mp4`)
  const loopJob = await appApi.jobs.create({
    root: ROOT, kind: 'video', providerId: 'mock', modelId: 'mock-video-1',
    episodeBizId: 'EP001', shotBizId: SHOT,
    request: {
      prompt: '循环任务', duration: 3, aspectRatio: '16:9', inputMediaVersionBizId: INPUT,
      assetType: 'shot', assetBizId: SHOT,
    },
  })
  let loopErrors = 0
  loop = startJobLoop(sessionDb(ROOT), { intervalMs: 30, onError: () => { loopErrors += 1 } })
  await sleep(220)
  const runsBefore = loop.runs
  ok(runsBefore >= 2, 'loop 真的跑了好几轮', String(runsBefore))
  const loopRow = await appApi.jobs.get({ root: ROOT, jobBizId: loopJob.bizId })
  ok(loopRow.status !== 'pending', 'loop 把 pending 任务推进了', `${loopRow.status}/${loopRow.phase}`)
  loop.stop()
  const runsAtStop = loop.runs
  ok(loop.stopped === true, 'stop 后 stopped = true')
  await sleep(180)
  ok(loop.runs === runsAtStop, 'stop 后轮数不再增加', `${runsAtStop} → ${loop.runs}`)
  ok(loopErrors === 0, '没有触发 onError', String(loopErrors))
} catch (e) {
  fail++
  fails.push('未捕获异常：' + (e?.stack ?? e))
  console.log('  ❌ 未捕获异常：', e?.stack ?? e)
} finally {
  try { loop?.stop() } catch { /* ignore */ }
  mockAdapter.setResultUrl(null)
  mockAdapter.setLatency(8)
  closeAllSessions()
  await new Promise((resolve) => server.close(resolve))
  for (const d of [ROOT, DATA]) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
  console.log('\n测试工程已删除：', ROOT)
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— 视频任务（异步轮询 + 下载 + 使用关系 + 工作台视频区）可用')
process.exit(0)
