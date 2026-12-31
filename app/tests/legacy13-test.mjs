#!/usr/bin/env node
/**
 * legacy13 自检 —— R-046「版本号唯一发号器」。
 *
 * 覆盖 7 项：
 *   ① 资料版本连发单调；删掉最高版本行后重新发号继续 +1（不回收）
 *   ② 媒体版本按实体独立（两个资产各自 v1 / v2）；全库 MV_ 仍唯一
 *   ③ 导入 / 保存 / 外部视频导入三条创建路径都写 version_no
 *   ④ 删除中间版本后，其余版本号不重排（查询 / 交付命名都用持久化 version_no）
 *   ⑤ 输入图关联改走 doc_media_usage + doc_job_result 后仍然正确（视频 rows / 交付清单）
 *   ⑥ saveResult 同哈希幂等（同资产 + 同文件哈希复用未删版本）
 *   ⑦ doc.versions 返回快照内容；删除资料也写一条版本
 *
 * 全程 mock 适配器，不联网、不启动 Electron；测试数据写 `.cache/`，跑完删除。
 */

import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi as api, closeAllSessions, sessionDb } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'
import { mockAdapter } from '../src/main/providers/registry.ts'
import { MOCK_IMAGE_MODEL, MOCK_PROVIDER_ID, MOCK_VIDEO_MODEL } from '../src/main/providers/mock.ts'
import { TARGET_VERSION } from '../src/main/db/migrations.ts'

let pass = 0
const fails = []
function ok(cond, name, detail = '') {
  if (cond) {
    pass += 1
    console.log('  ✅ ' + name + (detail ? '　' + detail : ''))
  } else {
    fails.push(name)
    console.log('  ❌ ' + name + (detail ? '　' + detail : ''))
  }
}
function head(t) {
  console.log('\n' + t)
}
const get = (db, sql, ...args) => db.prepare(sql).get(...args)
const all = (db, sql, ...args) => db.prepare(sql).all(...args)

const CACHE = join(process.cwd(), '.cache')
const HERE = fileURLToPath(new URL('..', import.meta.url))
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const ROOT = join(CACHE, `legacy13-root-${STAMP}`)
const DATA = join(CACHE, `legacy13-data-${STAMP}`)
const SRC = join(CACHE, `legacy13-src-${STAMP}`)
const OUT = join(CACHE, `legacy13-out-${STAMP}`)
mkdirSync(DATA, { recursive: true })
mkdirSync(SRC, { recursive: true })
mkdirSync(OUT, { recursive: true })
setAppMeta({ name: 'legacy13', version: 'test', dataDir: DATA })

/** 1×1 PNG + 尾巴，保证不同文件的 sha256 不同 */
const PNG_HEAD = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
function writePng(name, tag) {
  const p = join(SRC, name)
  writeFileSync(p, Buffer.concat([PNG_HEAD, Buffer.from(`-${tag}`)]))
  return p
}

/** 把视频结果推到终态（mock 视频：第 1 次查询 generating、第 2 次 succeeded） */
async function runJob(jobBizId) {
  for (let i = 0; i < 8; i += 1) {
    const j = await api.jobs.get({ root: ROOT, jobBizId })
    if (j.status === 'succeeded' || j.status === 'failed' || j.status === 'cancelled') return j
    await api.jobs.runOnce({ root: ROOT })
  }
  return api.jobs.get({ root: ROOT, jobBizId })
}

const versionsOf = (db, category, bizId) =>
  all(
    db,
    `SELECT version_no, summary FROM doc_version
     WHERE object_category = ? AND object_biz_id = ? ORDER BY version_no`,
    category,
    bizId,
  )

try {
  head('准备：建工程')
  const proj = await api.project.create({ root: ROOT, name: 'R-046 自检' })
  const db = sessionDb(ROOT)
  ok(proj.root === ROOT && proj.schemaVersion === TARGET_VERSION,
    `工程已建且 schema_version = ${TARGET_VERSION}`, String(proj.schemaVersion))

  // ------------------------------------------------------------------
  head('① 资料版本连发单调；删最高版本行后不回收（继续 +1）')
  const ch = await api.docEdit.create({
    root: ROOT, category: 'character', fields: { name: '版本角色', appearance: '普通' },
  })
  const v1 = await api.docQuery.versions({ root: ROOT, category: 'character', bizId: ch.bizId })
  ok(v1.length === 1 && v1[0].versionNo === 1, 'create → 版本 1', JSON.stringify(v1.map((v) => v.versionNo)))
  await api.docEdit.update({
    root: ROOT, category: 'character', bizId: ch.bizId, fields: { identity: '甲' },
  })
  const v2 = await api.docQuery.versions({ root: ROOT, category: 'character', bizId: ch.bizId })
  ok(v2.length === 2 && v2[0].versionNo === 2, 'update → 版本 2（单调 +1）',
    JSON.stringify(v2.map((v) => v.versionNo)))
  const seqBefore = get(
    db,
    `SELECT next_val FROM subject_seq WHERE subject_type = 'doc_version' AND subject_id = ?`,
    `character:${ch.bizId}`,
  )
  ok(seqBefore?.next_val === 3, '序列 next_val = 3', String(seqBefore?.next_val))

  // 直接删掉最高版本行（模拟"删版本"），序列不能回退
  db.prepare(
    `DELETE FROM doc_version
     WHERE object_category = 'character' AND object_biz_id = ? AND version_no = 2`,
  ).run(ch.bizId)
  const afterDeleteRow = versionsOf(db, 'character', ch.bizId)
  ok(afterDeleteRow.length === 1, '最高版本行已删（库里 1 条）', String(afterDeleteRow.length))
  await api.docEdit.update({
    root: ROOT, category: 'character', bizId: ch.bizId, fields: { identity: '乙' },
  })
  const v3 = await api.docQuery.versions({ root: ROOT, category: 'character', bizId: ch.bizId })
  ok(v3.length === 2 && v3[0].versionNo === 3, '重新发号继续 +1（新版本 = 3，不回收 2）',
    JSON.stringify(v3.map((v) => v.versionNo)))
  ok(!v3.some((v) => v.versionNo === 2), '被删的版本号没有重新出现')

  // ------------------------------------------------------------------
  head('② 媒体版本按实体独立；全库 MV_ 仍唯一')
  const a = await api.asset.create({ root: ROOT, assetType: 'character', name: '角色A' })
  const b = await api.asset.create({ root: ROOT, assetType: 'character', name: '角色B' })
  const a1 = writePng('a1.png', 'a1')
  const a2 = writePng('a2.png', 'a2')
  const b1 = writePng('b1.png', 'b1')
  const b2 = writePng('b2.png', 'b2')
  const impA = await api.asset.importImages({
    root: ROOT, assetType: 'character', assetBizId: a.bizId, files: [a1, a2],
  })
  const impB = await api.asset.importImages({
    root: ROOT, assetType: 'character', assetBizId: b.bizId, files: [b1, b2],
  })
  ok(impA.imported === 2 && impB.imported === 2, '两个资产各导入 2 张',
    `${impA.imported}/${impB.imported}`)
  const detA = await api.asset.detail({ root: ROOT, assetType: 'character', assetBizId: a.bizId })
  const detB = await api.asset.detail({ root: ROOT, assetType: 'character', assetBizId: b.bizId })
  ok(JSON.stringify(detA.versions.map((v) => v.versionNo)) === '[1,2]',
    '角色A 版本号 1 / 2', JSON.stringify(detA.versions.map((v) => v.versionNo)))
  ok(JSON.stringify(detB.versions.map((v) => v.versionNo)) === '[1,2]',
    '角色B 版本号也从 1 起（按实体独立）', JSON.stringify(detB.versions.map((v) => v.versionNo)))
  const mvAll = all(db, `SELECT biz_id FROM doc_media_version`).map((r) => String(r.biz_id))
  ok(mvAll.every((id) => /^MV_\d{6}$/.test(id)), '全部媒体版本 ID 形如 MV_xxxxxx',
    mvAll.slice(0, 4).join(','))
  ok(new Set(mvAll).size === mvAll.length, '全库 MV_ 不重复',
    `${mvAll.length} 个 / ${new Set(mvAll).size} 种`)

  // ------------------------------------------------------------------
  head('③ 导入 / 保存 / 外部视频导入都写 version_no')
  const rawImported = all(
    db,
    `SELECT version_no FROM doc_media_version
     WHERE asset_type = 'character' AND asset_biz_id = ? ORDER BY version_no`,
    a.bizId,
  ).map((r) => Number(r.version_no))
  ok(JSON.stringify(rawImported) === '[1,2]', '导入路径落库 version_no = 1 / 2',
    JSON.stringify(rawImported))

  // 保存生成结果（mock b64 图，内容与导入图不同）
  mockAdapter.setLatency(0)
  mockAdapter.setResultFormat('b64')
  const gen = await api.assetGen.generateImage({
    root: ROOT,
    assetType: 'character',
    assetBizId: a.bizId,
    prompt: '角色A 定妆照',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    aspectRatio: '1:1',
    n: 1,
  })
  const genJob = await api.jobs.get({ root: ROOT, jobBizId: gen.jobBizId })
  const genResult = genJob.results[0]
  ok(genResult?.fileStatus === 'downloaded', '生成结果已下载', String(genResult?.fileStatus))
  const saved = await api.media.saveResult({
    root: ROOT, resultBizId: genResult.bizId, assetType: 'character', assetBizId: a.bizId,
  })
  const savedRow = get(db, `SELECT version_no FROM doc_media_version WHERE biz_id = ?`, saved.versionBizId)
  ok(saved.versionNo === 3 && Number(savedRow?.version_no) === 3,
    '保存路径写 version_no = 3',
    `${saved.versionNo} / ${savedRow?.version_no}`)

  // 外部视频导入
  const ep = await api.workbench.createEpisode({ root: ROOT, title: '版本自检集' })
  const sc = await api.workbench.createScene({
    root: ROOT, episodeBizId: ep.episodeBizId, name: '版本自检场',
  })
  const shot = await api.workbench.createShot({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
    duration: 3,
  })
  const clip = join(SRC, 'clip1.mp4')
    copyFileSync(join(HERE, 'tests', 'fixtures', 'media', 'clip1.mp4'), clip)
  const impVideo = await api.videoImport.import({
    root: ROOT, episodeBizId: ep.episodeBizId, shotBizId: shot.shotBizId, files: [clip],
  })
  const videoVersionId = impVideo.files[0]?.versionBizId ?? ''
  const videoRow = get(
    db,
    `SELECT version_no, asset_type, asset_biz_id, media_kind FROM doc_media_version WHERE biz_id = ?`,
    videoVersionId,
  )
  ok(impVideo.imported === 1 && Number(videoRow?.version_no) === 1,
    '视频导入路径写 version_no = 1', `${videoVersionId} / ${videoRow?.version_no}`)
  ok(videoRow?.asset_type === 'shot' && videoRow?.asset_biz_id === shot.shotBizId
    && videoRow?.media_kind === 'video', '视频版本挂在当前镜头下（video）',
    `${videoRow?.asset_type}/${videoRow?.asset_biz_id}/${videoRow?.media_kind}`)

  // ------------------------------------------------------------------
  head('④ 删除中间版本后 UI / 交付版本号不变（不重排）')
  const before = await api.asset.detail({ root: ROOT, assetType: 'character', assetBizId: a.bizId })
  ok(JSON.stringify(before.versions.map((v) => v.versionNo)) === '[1,2,3]',
    '删除前 3 版：1 / 2 / 3', JSON.stringify(before.versions.map((v) => v.versionNo)))
  for (const v of before.versions) {
    await api.asset.adopt({ root: ROOT, versionBizId: v.bizId })
  }
  const middle = before.versions.find((v) => v.versionNo === 2)
  await api.asset.reject({ root: ROOT, versionBizId: middle.bizId })
  const after = await api.asset.detail({ root: ROOT, assetType: 'character', assetBizId: a.bizId })
  ok(JSON.stringify(after.versions.map((v) => v.versionNo)) === '[1,3]',
    '删中间版本后仍是 1 / 3（不重排）', JSON.stringify(after.versions.map((v) => v.versionNo)))
  ok(after.versions[0].versionNo === before.versions[0].versionNo,
    '第一版号不变', `v${after.versions[0].versionNo}`)

  const manualIds = after.versions.map((v) => v.bizId)
  const plan = await api.export.plan({
    root: ROOT,
    scope: 'project',
    selection: { image: true, video: false, assets: true, otherMedia: false, projectDocs: false },
    versionMode: 'manual',
    manualVersions: manualIds,
    targetDir: OUT,
  })
  const assetItems = plan.items.filter((i) => i.assetType === 'character' && i.assetBizId === a.bizId)
  ok(JSON.stringify(assetItems.map((i) => i.versionNo)) === '[1,3]',
    '交付清单版本号 = 1 / 3', JSON.stringify(assetItems.map((i) => i.versionNo)))
  ok(assetItems.some((i) => /_V01\./.test(i.destRelPath))
    && assetItems.some((i) => /_V03\./.test(i.destRelPath)),
    '交付文件名用 _V01 / _V03（不重排）',
    assetItems.map((i) => i.destRelPath.split('/').pop()).join(' , '))

  // ------------------------------------------------------------------
  head('⑤ 输入图关联走 usage + doc_job_result：视频行 / 交付清单一致')
  // 给镜头准备一张已采用图片
  const shotImg = writePng('shot-in.png', 'shot-input')
  await api.asset.importImages({
    root: ROOT, assetType: 'shot', assetBizId: shot.shotBizId, files: [shotImg],
  })
  const shotDet = await api.workbench.shotDetail({ root: ROOT, shotBizId: shot.shotBizId })
  const inputImage = shotDet.versions.find((v) => v.mediaKind === 'image')
  await api.asset.adopt({ root: ROOT, versionBizId: inputImage.bizId })
  await api.asset.setDefault({ root: ROOT, versionBizId: inputImage.bizId })

  // 生成一段视频结果（内容与外部导入的视频不同）
  const videoBytes = Buffer.from('00000020667479706d703432000000006d70343169736f6d', 'hex')
  mockAdapter.setResultUrl(
    `data:video/mp4;base64,${Buffer.concat([videoBytes, Buffer.from('-gen')]).toString('base64')}`,
  )
  mockAdapter.setBehavior('success')
  const genVideo = await api.workbench.generateVideo({
    root: ROOT,
    shotBizId: shot.shotBizId,
    inputMediaVersionBizId: inputImage.bizId,
    prompt: '雨夜，她回头',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_VIDEO_MODEL,
    duration: 3,
    aspectRatio: '16:9',
  })
  const videoJob = await runJob(genVideo.jobBizId)
  ok(videoJob.status === 'succeeded', '视频任务成功', videoJob.status)
  const videoResult = videoJob.results.find((r) => r.fileStatus === 'downloaded')
  ok(Boolean(videoResult), '视频结果已下载', String(videoResult?.fileStatus))
  const videoUsage = get(
    db,
    `SELECT media_version_biz_id FROM doc_media_usage
     WHERE target_type = 'job' AND target_biz_id = ?`,
    genVideo.jobBizId,
  )
  ok(videoUsage?.media_version_biz_id === inputImage.bizId, '任务使用关系指向输入图版本',
    String(videoUsage?.media_version_biz_id))
  mockAdapter.setResultUrl(null)

  // E-15 / R-026：先显式保存到当前镜头，才建视频版本；采用不隐式建版本
  const savedVideo = await api.videoGen.saveResult({ root: ROOT, resultBizId: videoResult.bizId })
  ok(savedVideo.reviewStatus === 'pending_review', '视频结果显式保存 → 候选待审核（E-15）',
    savedVideo.reviewStatus)
  const adoptedVideo = await api.videoGen.adoptResult({
    root: ROOT, resultBizId: videoResult.bizId,
  })
  ok(adoptedVideo.reviewStatus === 'adopted', '视频结果采用后落成媒体版本',
    adoptedVideo.reviewStatus)
  const detail2 = await api.workbench.shotDetail({ root: ROOT, shotBizId: shot.shotBizId })
  const videoRow2 = detail2.videos.find((v) => v.bizId === adoptedVideo.versionBizId)
  ok(videoRow2?.inputMediaVersionBizId === inputImage.bizId,
    '镜头视频行按 usage 找回输入图版本（不 JOIN rel_path）',
    String(videoRow2?.inputMediaVersionBizId))

  const videoPlan = await api.export.plan({
    root: ROOT,
    scope: 'shots',
    shotBizIds: [shot.shotBizId],
    selection: { image: true, video: true, assets: false, otherMedia: false, projectDocs: false },
    versionMode: 'default',
    targetDir: OUT,
  })
  const planVideo = videoPlan.items.find((i) => i.mediaKind === 'video')
  ok(planVideo?.versionNo === 2, '交付计划视频条目版本号来自 version_no',
    String(planVideo?.versionNo))
  // 中间列表（UI-12 交付清单行）才带输入图：走 usage + doc_job_result 反查
  const materials = videoPlan.episodes.flatMap((e) => e.shots.flatMap((s) => s.materials))
  const videoMaterial = materials.find(
    (m) => m.mediaKind === 'video' && m.versionBizId === adoptedVideo.versionBizId,
  )
  ok(videoMaterial?.inputMediaVersionBizId === inputImage.bizId,
    '交付清单视频条目带正确输入图版本（不 JOIN rel_path）',
    String(videoMaterial?.inputMediaVersionBizId))
  ok(videoMaterial?.versionNo === 2, '交付清单视频行版本号 = 2', String(videoMaterial?.versionNo))

  // ------------------------------------------------------------------
  head('⑥ saveResult 同哈希幂等（同资产 + 同文件哈希复用未删版本）')
  const c = await api.asset.create({ root: ROOT, assetType: 'character', name: '角色C' })
  const genA = await api.assetGen.generateImage({
    root: ROOT,
    assetType: 'character',
    assetBizId: c.bizId,
    prompt: '角色C 第一次生成',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    aspectRatio: '1:1',
    n: 1,
  })
  const genAJob = await api.jobs.get({ root: ROOT, jobBizId: genA.jobBizId })
  const resultA = genAJob.results[0]
  const first = await api.media.saveResult({
    root: ROOT,
    resultBizId: resultA.bizId,
    assetType: 'character',
    assetBizId: c.bizId,
  })
  ok(first.reused === false && first.versionNo === 1, '第一条结果 → 新版本 1',
    `${first.versionBizId} / ${first.versionNo}`)

  // mock 的 b64 结果字节固定：另建任务拿到内容完全相同的结果
  const genB = await api.assetGen.generateImage({
    root: ROOT,
    assetType: 'character',
    assetBizId: c.bizId,
    prompt: '角色C 第二次生成',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    aspectRatio: '1:1',
    n: 1,
  })
  const genBJob = await api.jobs.get({ root: ROOT, jobBizId: genB.jobBizId })
  const resultB = genBJob.results[0]
  ok(resultB.bizId !== resultA.bizId, '两条结果不是同一条记录',
    `${resultA.bizId} / ${resultB.bizId}`)
  const second = await api.media.saveResult({
    root: ROOT,
    resultBizId: resultB.bizId,
    assetType: 'character',
    assetBizId: c.bizId,
  })
  ok(second.reused === true && second.versionBizId === first.versionBizId,
    '同资产同哈希 → 复用同一版本', `${first.versionBizId} → ${second.versionBizId}`)
  const cCount = Number(
    get(
      db,
      `SELECT COUNT(*) AS n FROM doc_media_version
       WHERE asset_type = 'character' AND asset_biz_id = ? AND media_kind = 'image'
         AND deleted_at IS NULL`,
      c.bizId,
    ).n,
  )
  ok(cCount === 1, '没有多出版本（角色C 只有 1 版）', String(cCount))
  const usageCount = Number(
    get(
      db,
      `SELECT COUNT(*) AS n FROM doc_media_usage
       WHERE media_version_biz_id = ? AND target_type = 'result'`,
      first.versionBizId,
    ).n,
  )
  ok(usageCount === 2, '两条结果都记进了使用关系（复用版本）', String(usageCount))

  // ------------------------------------------------------------------
  head('⑦ doc.versions 返回快照内容；删除写一条版本')
  const ch2 = await api.docEdit.create({
    root: ROOT, category: 'character', fields: { name: '快照角色', appearance: '高瘦' },
  })
  await api.docEdit.update({
    root: ROOT, category: 'character', bizId: ch2.bizId, fields: { identity: '侦探' },
  })
  const snapVersions = await api.docQuery.versions({
    root: ROOT, category: 'character', bizId: ch2.bizId,
  })
  ok(snapVersions.length === 2 && snapVersions[0].versionNo === 2,
    '编辑后 2 版', JSON.stringify(snapVersions.map((v) => v.versionNo)))
  ok(snapVersions.every((v) => v.snapshot && typeof v.snapshot === 'object'),
    '每版都返回快照对象',
    JSON.stringify(snapVersions.map((v) => Object.keys(v.snapshot ?? {}).length)))
  ok(snapVersions[0].snapshot?.identity === '侦探' && snapVersions[0].snapshot?.name === '快照角色',
    '最新快照 = 编辑后的整行',
    `${snapVersions[0].snapshot?.name}/${snapVersions[0].snapshot?.identity}`)
  ok(snapVersions[1].snapshot?.identity !== '侦探', '旧版快照保留当时的内容',
    String(snapVersions[1].snapshot?.identity))

  await api.docEdit.remove({ root: ROOT, category: 'character', bizId: ch2.bizId })
  const delVersions = await api.docQuery.versions({
    root: ROOT, category: 'character', bizId: ch2.bizId,
  })
  ok(delVersions.length === 3 && delVersions[0].versionNo === 3,
    '删除也写一条版本（版本号继续 +1）',
    JSON.stringify(delVersions.map((v) => v.versionNo)))
  ok(/删除/.test(delVersions[0].summary), '删除版本摘要写「删除」', delVersions[0].summary)
  ok(delVersions[0].snapshot?.deleted_at !== null
    && delVersions[0].snapshot?.deleted_at !== undefined,
    '删除版本快照带 deleted_at', String(delVersions[0].snapshot?.deleted_at))
  const stillAlive = get(
    db,
    `SELECT deleted_at FROM doc_character WHERE biz_id = ?`,
    ch2.bizId,
  )
  ok(stillAlive?.deleted_at !== null, '资料是逻辑删除（行还在）', String(stillAlive?.deleted_at))
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
} finally {
  try { mockAdapter.setResultUrl(null) } catch { /* ignore */ }
  try { mockAdapter.setBehavior('success') } catch { /* ignore */ }
  try { mockAdapter.setResultFormat('url') } catch { /* ignore */ }
  closeAllSessions()
  for (const d of [ROOT, DATA, SRC, OUT]) {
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
console.log('✅ PASS —— R-046 版本号唯一发号器可用')
