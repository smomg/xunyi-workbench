#!/usr/bin/env node
/**
 * 外部视频导入自检（功能设计 9.6）。
 *
 *   node .cache/video-import-test.mjs
 *
 * 覆盖：
 *   1) 导入 1 个 mp4 → pending_review；文件落 media/videos/imported；usage 写 shot
 *   2) adoptDirectly=true → adopted
 *   3) 非视频格式 → rejected 并给原因
 *   4) 重复同文件同镜头 → skipped
 *   5) 时长/分辨率：读不到（本机无可用 ffprobe）时为空且不报错
 *
 * 不启动 Electron，不走 IPC；直接调应用层 API。测完删除测试工程与临时视频。
 */

import { existsSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  appApi as api,
  closeAllSessions,
  sessionDb,
} from '../src/main/api/index.ts'
import { resolveFfmpeg } from '../src/main/adapters/ffmpeg.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..')
const CACHE = join(process.cwd(), '.cache')

const STAMP = Date.now()
const ROOT = join(CACHE, `vi-root-${STAMP}`)
const SRC = join(CACHE, `vi-src-${STAMP}`)

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) {
    pass++
    console.log('  ✅ ' + name + (detail ? '　' + detail : ''))
  } else {
    fail++
    fails.push(name)
    console.log('  ❌ ' + name + (detail ? '　' + detail : ''))
  }
}
const head = (t) => console.log('\n' + t)

for (const d of [ROOT, SRC]) rmSync(d, { recursive: true, force: true })
mkdirSync(SRC, { recursive: true })

let epBizId = ''
let shotBizId = ''

try {
  head('① 准备工程 / 分集 / 镜头 / 临时视频')
  const created = await api.project.create({ root: ROOT, name: '外部视频导入自检' })
  ok(created.root === ROOT, 'project.create', created.root)

  epBizId = (await api.workbench.createEpisode({ root: ROOT })).episodeBizId
  const sceneBizId = (await api.workbench.createScene({
    root: ROOT,
    episodeBizId: epBizId,
    name: '导入自检场',
  })).sceneOccurrenceBizId
  shotBizId = (await api.workbench.createShot({
    root: ROOT,
    episodeBizId: epBizId,
    sceneOccurrenceBizId: sceneBizId,
  })).shotBizId
  ok(Boolean(shotBizId), 'workbench.createShot', `${epBizId} / ${shotBizId}`)

  // 用仓库里现成的小视频当素材，复制到 .cache（测完删）
  const good = join(SRC, 'clip1.mp4')
  const other = join(SRC, 'clip2.mp4')
  copyFileSync(join(HERE, 'fixtures/media/clip1.mp4'), good)
  copyFileSync(join(HERE, 'fixtures/media/clip2.mp4'), other)
  const bad = join(SRC, 'bad.txt')
  writeFileSync(bad, '这不是视频', 'utf8')
  const unprobeable = join(SRC, 'broken.mp4')
  writeFileSync(unprobeable, 'not really an mp4 container', 'utf8')
  ok(existsSync(good) && existsSync(other), '临时视频就绪', 'clip1.mp4 / clip2.mp4')

  // 说明探测条件：ffprobe 本身能否启动；适配器 probe 要读它的 stdout（管道）。
  // DSH 沙箱禁止子进程管道 → probe 失败 → 按「读不到」留空（合法分支）。
  const probeBin = resolveFfmpeg().ffprobe
  const ffprobeRuns = spawnSync(probeBin, ['-version'], { stdio: 'ignore', timeout: 5000 }).status === 0
  console.log(`     ffprobe 可执行：${ffprobeRuns ? '是' : '否'}；` +
    '本进程若被沙箱禁止管道，适配器 probe 会按“读不到”处理')

  head('② 用例 1：导入 1 个 mp4 → pending_review + 落盘 + usage')
  const r1 = await api.videoImport.import({
    root: ROOT,
    episodeBizId: epBizId,
    shotBizId,
    files: [good],
  })
  ok(r1.imported === 1 && r1.skipped === 0 && r1.rejected.length === 0,
    'imported=1 / skipped=0 / rejected=0',
    JSON.stringify({ imported: r1.imported, skipped: r1.skipped, rejected: r1.rejected }))
  const v1 = r1.files[0]?.versionBizId ?? ''
  ok(r1.files[0]?.status === 'imported' && /^MV_\d{6}$/.test(v1), '返回版本号', v1)

  const list1 = await api.videoImport.list({ root: ROOT, shotBizId })
  ok(list1.length === 1, 'list 里有 1 条外部视频', String(list1.length))
  ok(list1[0]?.reviewStatus === 'pending_review', '默认 pending_review', list1[0]?.reviewStatus)

  const db = sessionDb(ROOT)
  const fileRow = db.prepare(
    `SELECT biz_id, rel_path, file_name, source_type, duration_sec, width, height
     FROM doc_media_file WHERE biz_id = ?`,
  ).get(list1[0]?.mediaFileBizId ?? '')
  ok(/^media\/videos\/imported\/VID_\d{6}\.mp4$/.test(String(fileRow?.rel_path ?? '')),
    '文件落 media/videos/imported/VID_xxxxxx.mp4', String(fileRow?.rel_path))
  ok(existsSync(join(ROOT, ...String(fileRow?.rel_path ?? '').split('/'))), '文件真实存在')
  ok(fileRow?.source_type === 'imported', 'source_type=imported', String(fileRow?.source_type))
  ok(fileRow?.file_name === 'clip1.mp4', '原始文件名保留', String(fileRow?.file_name))
  ok(existsSync(good), '原文件没有被移动', good)

  const usage = db.prepare(
    `SELECT 1 AS hit FROM doc_media_usage
     WHERE media_version_biz_id = ? AND target_type = 'shot' AND target_biz_id = ?`,
  ).get(v1, shotBizId)
  ok(usage?.hit === 1, 'usage target_type=shot', shotBizId)

  head('③ 用例 2：adoptDirectly → adopted')
  const r2 = await api.videoImport.import({
    root: ROOT,
    episodeBizId: epBizId,
    shotBizId,
    files: [other],
    adoptDirectly: true,
  })
  ok(r2.imported === 1, '第二个文件导入成功', String(r2.imported))
  const list2 = await api.videoImport.list({ root: ROOT, shotBizId })
  const adopted = list2.find((v) => v.fileName === 'clip2.mp4')
  ok(adopted?.reviewStatus === 'adopted', 'review_status=adopted', adopted?.reviewStatus)
  const adoptedDb = db.prepare(
    `SELECT review_status, is_default FROM doc_media_version WHERE biz_id = ?`,
  ).get(adopted?.versionBizId ?? '')
  ok(adoptedDb?.is_default === 0, '直接采用不自动设默认（R-027）', String(adoptedDb?.is_default))

  head('④ 用例 3：非视频格式 → rejected 并给原因')
  const r3 = await api.videoImport.import({
    root: ROOT,
    episodeBizId: epBizId,
    shotBizId,
    files: [bad],
  })
  ok(r3.imported === 0 && r3.rejected.length === 1, 'rejected=1', JSON.stringify(r3.rejected))
  ok(/只收 \.mp4 \/ \.mov/.test(r3.rejected[0]?.reason ?? ''), '原因说明支持格式', r3.rejected[0]?.reason)
  ok(r3.files[0]?.status === 'rejected', '逐文件结果=rejected')

  head('⑤ 用例 4：重复同文件同镜头 → skipped')
  const before = await api.videoImport.list({ root: ROOT, shotBizId })
  const r4 = await api.videoImport.import({
    root: ROOT,
    episodeBizId: epBizId,
    shotBizId,
    files: [good],
  })
  ok(r4.imported === 0 && r4.skipped === 1, 'skipped=1 / imported=0',
    JSON.stringify({ imported: r4.imported, skipped: r4.skipped }))
  ok(/sha256/.test(r4.files[0]?.reason ?? ''), '跳过原因是内容相同', r4.files[0]?.reason)
  const after = await api.videoImport.list({ root: ROOT, shotBizId })
  ok(after.length === before.length, '没有新增版本', `${before.length} → ${after.length}`)

  head('⑥ 用例 5：时长 / 分辨率读不到 → 留空且不报错')
  // 两种「读不到」都走同一分支：本机没有可用 ffprobe（或子进程管道被禁），
  // 以及文件不是可解析的视频。导入必须成功，三项保持 null。
  const r5 = await api.videoImport.import({
    root: ROOT,
    episodeBizId: epBizId,
    shotBizId,
    files: [unprobeable],
  })
  ok(r5.imported === 1, '读不出规格不影响导入', String(r5.imported))
  const broken = (await api.videoImport.list({ root: ROOT, shotBizId }))
    .find((v) => v.fileName === 'broken.mp4')
  ok(broken?.duration === null, 'duration = null（不伪造）', String(broken?.duration))
  ok(broken?.width === null && broken?.height === null, 'width / height = null',
    `${broken?.width} × ${broken?.height}`)
  const brokenDb = db.prepare(
    `SELECT duration_sec, width, height FROM doc_media_file WHERE biz_id = ?`,
  ).get(broken?.mediaFileBizId ?? '')
  ok(brokenDb?.duration_sec === null && brokenDb?.width === null && brokenDb?.height === null,
    '库里三列都是 NULL', JSON.stringify(brokenDb))

    // 说明：如果本机 ffprobe 能启动，clip1 的时长/分辨率应能读出来；
    // 这里把实际值打出来，方便对照（读不出也合法）。
    console.log(`\n  说明：clip1.mp4 实测 duration=${String(list1[0]?.duration)} ` +
      `width=${String(list1[0]?.width)} height=${String(list1[0]?.height)}`)

    head('⑦ 版本相关动作：采用 / 设为默认 / 撤销采用 / 逻辑删除')
    const adopted1 = await api.asset.adopt({ root: ROOT, versionBizId: v1 })
    ok(adopted1.reviewStatus === 'adopted', '外部导入视频可确认采用', adopted1.reviewStatus)
    const detailAdopted = await api.workbench.shotDetail({ root: ROOT, shotBizId })
    ok(detailAdopted.videos.some((v) => v.bizId === v1 && v.reviewStatus === 'adopted'),
      '镜头详情视频列表显示已采用')
    const default1 = await api.asset.setDefault({ root: ROOT, versionBizId: v1 })
    ok(default1.isDefault === true, '已采用视频可设为默认', String(default1.isDefault))
    const detailDefault = await api.workbench.shotDetail({ root: ROOT, shotBizId })
    ok(detailDefault.defaultVideo?.bizId === v1, 'defaultVideo 指向导入的视频版本',
      String(detailDefault.defaultVideo?.bizId))
    const rejected1 = await api.asset.reject({ root: ROOT, versionBizId: v1 })
    ok(rejected1.reviewStatus === 'rejected', '已采用视频可撤销采用（标为未采用）', rejected1.reviewStatus)
    const detailRejected = await api.workbench.shotDetail({ root: ROOT, shotBizId })
    ok(detailRejected.defaultVideo === null
      && detailRejected.videos.some((v) => v.bizId === v1 && v.reviewStatus === 'rejected'),
      '撤销采用后清默认位，版本仍保留')
    const movedRel = String(fileRow?.rel_path ?? '')
    const deleted1 = await api.workbench.deleteVideo({ root: ROOT, versionBizId: v1 })
    ok(deleted1.reviewStatus === 'deleted', '视频版本可逻辑删除', deleted1.reviewStatus)
    const detailDeleted = await api.workbench.shotDetail({ root: ROOT, shotBizId })
    ok(!detailDeleted.videos.some((v) => v.bizId === v1), '逻辑删除后视频列表隐藏该版本')
    ok(existsSync(join(ROOT, ...movedRel.split('/'))), '逻辑删除保留工程内视频文件')
  } finally {
  closeAllSessions()
  for (const d of [ROOT, SRC]) {
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 3 })
    } catch { /* ignore */ }
  }
  console.log(`\n清理：删除测试工程 ${ROOT}`)
  console.log(`清理：删除临时视频 ${SRC}`)
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— 外部视频导入（9.6）行为符合预期')
