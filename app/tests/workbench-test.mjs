#!/usr/bin/env node
/**
 * 分镜工作台 v1 自检（迁移 24 / 结果下载 / **R-026 显式保存** / 候选审核）
 *
 * R-026 之后：生成成功只把文件落盘（doc_media_file + doc_job_result.local_path），
 * **不再自动建 doc_media_version**；必须调 media.saveResult 才成为候选。
 */
import { mkdirSync, writeFileSync, existsSync, statSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'

const CACHE = join(process.cwd(), '.cache')
const DATA = join(CACHE, 'wb-data-' + Date.now())
mkdirSync(DATA, { recursive: true })
const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'w', version: '0', dataDir: DATA })
const { appApi, closeAllSessions, sessionDb } = await import('../src/main/api/index.ts')
const { mockAdapter } = await import('../src/main/providers/registry.ts')

let pass = 0
let fail = 0
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fail++; console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}

const ROOT = join(CACHE, 'wb-root-' + Date.now())
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

const server = createServer((req, res) => {
  // R-046：saveResult 对「同资产 + 同哈希」复用版本，测试用图必须内容互不相同
  if (req.url === '/ok.png') {
    res.writeHead(200, { 'content-type': 'image/png' }); res.end(Buffer.concat([PNG, Buffer.from('-3')])); return
  }
  if (req.url === '/ok2.png') {
    res.writeHead(200, { 'content-type': 'image/png' }); res.end(Buffer.concat([PNG, Buffer.from('-2')])); return
  }
  res.writeHead(404); res.end('nope')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const port = server.address().port

/** 取任务第一条已下载结果 */
async function firstResult(jobBizId) {
  const d = await appApi.jobs.get({ root: ROOT, jobBizId })
  return d.results[0]
}

try {
  await appApi.project.create({ root: ROOT, name: '工作台自检' })
  const file = join(CACHE, 'wb-doc-' + Date.now() + '.json')
  writeFileSync(file, JSON.stringify({
    episodes: [{ episode_id: 'TMP_EPISODE_001', episode_number: 1 }],
    characters: [{ character_id: 'TMP_CHARACTER_001', name: '林晚', appearance: { hair: '短发' } }],
    scenes: [{ scene_id: 'TMP_SCENE_001', name: '天台' }],
    shots: [
      { shot_id: 'TMP_SHOT_001', episode_id: 'TMP_EPISODE_001', shot_number: 1, shot_size: '中景', duration: 3, shot_description: '她回头', dialogue: '你来了', characters: ['TMP_CHARACTER_001'] },
      { shot_id: 'TMP_SHOT_002', episode_id: 'TMP_EPISODE_001', shot_number: 2, shot_size: '近景', duration: 2, shot_description: '沉默' },
    ],
    scene_occurrences: [], scripts: [], props: [], prompts: [], issues: [],
  }), 'utf8')
  const p = await appApi.docImport.preview({ root: ROOT, filePath: file })
  await appApi.docImport.commit({ root: ROOT, packageId: p.packageId })

  const shots = await appApi.workbench.listShots({ root: ROOT })
  ok(shots.length === 2, 'listShots 返回 2 条', shots.map((s) => s.shotNumber).join(','))
  const SHOT = shots[0].shotBizId
  const db = sessionDb(ROOT)

  // mock 返回 b64
  mockAdapter.setResultFormat('b64')
  const g1 = await appApi.workbench.generateImage({ root: ROOT, shotBizId: SHOT, prompt: '雨夜，她回头', providerId: 'mock', modelId: 'mock-image-1' })
  ok(g1.status === 'succeeded', '同步出图完成', g1.status)
  let detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: SHOT })
  ok(detail.versions.length === 0, 'R-026：生成后没有自动候选版本', String(detail.versions.length))
  const mvCount = () => Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_media_version`).get().n)
  ok(mvCount() === 0, 'R-026：库里 doc_media_version 仍为 0', String(mvCount()))

  let res1 = await firstResult(g1.jobBizId)
  ok(res1?.fileStatus === 'downloaded' && !!res1.localPath, '结果文件已下载', JSON.stringify(res1?.localPath))
  const abs1 = ROOT + '/' + res1.localPath
  ok(existsSync(abs1) && statSync(abs1).size > 0, '文件真的落盘', res1.localPath)

  // 保存到当前镜头（R-026）
  const saved1 = await appApi.media.saveResult({
    root: ROOT, resultBizId: res1.bizId, assetType: 'shot', assetBizId: SHOT,
  })
  ok(saved1.reviewStatus === 'candidate', '保存后 reviewStatus=candidate', saved1.reviewStatus)
  ok(saved1.reused === false && saved1.relPath === res1.localPath, '返回版本指向同一文件', saved1.relPath)
  detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: SHOT })
  ok(detail.versions.length === 1, '保存后出现 1 个候选版本', String(detail.versions.length))

  // 幂等：同一条结果再保存一次
  const saved1b = await appApi.media.saveResult({
    root: ROOT, resultBizId: res1.bizId, assetType: 'shot', assetBizId: SHOT,
  })
  ok(saved1b.reused === true && saved1b.versionBizId === saved1.versionBizId, '重复保存幂等（同一版本）',
    `${saved1.versionBizId} → ${saved1b.versionBizId}`)
  ok(mvCount() === 1, '重复保存没有新建版本', String(mvCount()))

  // 第二次生成 + 保存 + 采用 + 设默认（内容与第一张不同，R-046 同哈希会复用版本）
  mockAdapter.setResultFormat('url')
  mockAdapter.setResultUrl('http://127.0.0.1:' + port + '/ok2.png')
  const g2 = await appApi.workbench.generateImage({ root: ROOT, shotBizId: SHOT, prompt: '换一版', providerId: 'mock', modelId: 'mock-image-1' })
  const res2 = await firstResult(g2.jobBizId)
  await appApi.media.saveResult({ root: ROOT, resultBizId: res2.bizId, assetType: 'shot', assetBizId: SHOT })
  detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: SHOT })
  ok(detail.versions.length === 2, '2 个候选', String(detail.versions.length))
  const a = detail.versions[0].bizId
  await appApi.asset.adopt({ root: ROOT, versionBizId: a })
  await appApi.asset.setDefault({ root: ROOT, versionBizId: a })
  detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: SHOT })
  ok(detail.defaultImage && detail.defaultImage.relPath === detail.versions[0].relPath, '默认图正确', JSON.stringify(detail.defaultImage))

  // 本地 http URL 下载
  mockAdapter.setResultFormat('url')
  mockAdapter.setResultUrl('http://127.0.0.1:' + port + '/ok.png')
  const g3 = await appApi.workbench.generateImage({ root: ROOT, shotBizId: SHOT, prompt: 'url 版', providerId: 'mock', modelId: 'mock-image-1' })
  ok(g3.status === 'succeeded', 'URL 版完成', g3.status)
  const res3 = await firstResult(g3.jobBizId)
  await appApi.media.saveResult({ root: ROOT, resultBizId: res3.bizId, assetType: 'shot', assetBizId: SHOT })
  detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: SHOT })
  ok(detail.versions.length === 3, 'URL 下载保存后成为第 3 个候选', String(detail.versions.length))

  // 外网 http 被拒 → 下载失败，保存也必须被拒
  mockAdapter.setResultUrl('http://example.com/x.png')
  const g4 = await appApi.workbench.generateImage({ root: ROOT, shotBizId: SHOT, prompt: '坏 url', providerId: 'mock', modelId: 'mock-image-1' })
  ok(g4.status === 'succeeded', '下载失败任务仍 succeeded', g4.status)
  const res4 = await firstResult(g4.jobBizId)
  ok(res4?.fileStatus === 'download_failed', '外网 http 结果 download_failed', String(res4?.fileStatus))
  let badSave = null
  try {
    await appApi.media.saveResult({ root: ROOT, resultBizId: res4.bizId, assetType: 'shot', assetBizId: SHOT })
  } catch (e) { badSave = e }
  ok(badSave?.code === 'resultNotDownloaded', '下载失败的结果不能保存', String(badSave?.code))
  detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: SHOT })
  ok(detail.versions.length === 3, '下载失败不新增候选（也不重生成）', String(detail.versions.length))

  // 404
  mockAdapter.setResultUrl('http://127.0.0.1:' + port + '/missing.png')
  const g5 = await appApi.workbench.generateImage({ root: ROOT, shotBizId: SHOT, prompt: '404', providerId: 'mock', modelId: 'mock-image-1' })
  const res5 = await firstResult(g5.jobBizId)
  let badSave2 = null
  try {
    await appApi.media.saveResult({ root: ROOT, resultBizId: res5.bizId, assetType: 'shot', assetBizId: SHOT })
  } catch (e) { badSave2 = e }
  ok(badSave2 !== null, '404 结果也不能保存', String(badSave2?.code))
  detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: SHOT })
  ok(detail.versions.length === 3, '404 也不新增候选', String(detail.versions.length))
  mockAdapter.setResultUrl(null)
  mockAdapter.setResultFormat('url')

  // 审核：deleted 默认从版本列表隐藏（R-029 / R-035）
  const beforeReject = detail.versions.length
  const victim = detail.versions.at(-1)
  await appApi.asset.reject({ root: ROOT, versionBizId: victim.bizId })
  detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: SHOT })
  ok(detail.versions.length === beforeReject - 1, 'deleted 版本从版本列表隐藏',
    `${beforeReject} → ${detail.versions.length}`)
  ok(!detail.versions.some((v) => v.bizId === victim.bizId), '被删版本不再出现')
  const listed = await appApi.workbench.listShots({ root: ROOT })
  ok(listed.find((s) => s.shotBizId === SHOT)?.defaultImage?.bizId === a, '删除非默认版本后默认图不变')

  // 保存时校验资产存在
  let badAsset = null
  try {
    await appApi.media.saveResult({ root: ROOT, resultBizId: res1.bizId, assetType: 'shot', assetBizId: 'SHOT_NOPE' })
  } catch (e) { badAsset = e }
  ok(badAsset?.code === 'resultNotFound' || badAsset?.code === 'assetNotFound', '不存在的资产不能保存',
    String(badAsset?.code))

  // 镜头导入提示词：shotDetail / videoContext 都能读到（doc_prompt owner_type='shot'）
  const importedPrompt = '导入的镜头画面：她回头，中景，雨天（shot_image）'
  const promptNow = Date.now()
  db.prepare(
    `INSERT INTO doc_prompt(
       biz_id, owner_type, owner_biz_id, prompt_type, purpose, content, created_at, updated_at
     ) VALUES('PROMPT_TEST_WB_SHOT_IMAGE', 'shot', ?, 'image', 'shot_image', ?, ?, ?)`,
  ).run(SHOT, importedPrompt, promptNow, promptNow)
  detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: SHOT })
  ok((detail.prompts ?? []).some((p) => p.purpose === 'shot_image' && p.content === importedPrompt),
    'shotDetail 带回 shot_image 提示词')
  const wbCtx = await appApi.workbench.videoContext({
    root: ROOT, shotBizId: SHOT, imageVersionBizId: a,
  })
  ok((wbCtx.shotPrompts ?? []).some((p) => p.purpose === 'shot_image' && p.content === importedPrompt),
    'workbench.videoContext 带回 shotPrompts')

  console.log('\n通过 ' + pass + ' / 失败 ' + fail)
  if (fail === 0) console.log('✅ PASS —— 分镜工作台 v1 + R-026 显式保存可用')
  process.exitCode = fail === 0 ? 0 : 1
} catch (e) {
  console.error(e)
  process.exitCode = 1
} finally {
  server.close()
  // 先关库连接，否则 Windows 上 rmSync 会被 WAL 文件占用挡住
  closeAllSessions()
  try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* 只读目录，留给系统清理 */ }
  try { rmSync(DATA, { recursive: true, force: true }) } catch { /* ignore */ }
}
