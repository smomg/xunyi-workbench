#!/usr/bin/env node
/**
 * legacy10 自检 —— 应用级队列暂停（V1 验收清单 G「暂停后续提交 / 恢复等待队列」）。
 *
 *   node .cache/legacy10-test.mjs
 *
 * 依赖文档：
 *   《总体设计》第五部分 G：支持暂停后续提交 / 支持恢复等待队列。
 *   本任务书：应用级队列暂停开关；暂停时 pending 不提交、运行中任务继续；
 *             恢复后继续；开关写在应用级 app-settings.json（跨项目、跨重启）。
 *
 * 覆盖 7 个场景：
 *   1) 默认未暂停
 *   2) 暂停开关落应用级设置，重启后仍保持
 *   3) 暂停时 pending 不提交（runOnce processed=0）
 *   4) 暂停时批量建的 pending 也不提交（批量不绕过暂停）
 *   5) 暂停时运行中任务继续轮询推进
 *   6) 暂停时单条提交被明确拒绝、任务保持 pending
 *   7) 恢复后 pending 重新提交
 */

import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'
import {
  appSettingsFile,
  isQueuePaused,
  pauseQueue,
  resumeQueue,
} from '../src/main/settings/app-settings.ts'
import { stopAllJobLoops } from '../src/main/jobs/loop.ts'
import {
  MOCK_IMAGE_MODEL,
  MOCK_PROVIDER_ID,
  MOCK_VIDEO_MODEL,
} from '../src/main/providers/mock.ts'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const STAMP = Date.now()
const ROOT = join(HERE, `legacy10-${STAMP}`)
/** 应用数据目录放 .cache 里（不碰 %APPDATA%、不碰 app/.userdata） */
const DATA = join(HERE, `legacy10-data-${STAMP}`)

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
    pass++
    console.log(`  ✅ ${name}${detail ? `　${detail}` : ''}`)
  } else {
    fail++
    fails.push(name)
    console.log(`  ❌ ${name}${detail ? `　${detail}` : ''}`)
  }
}
const head = (t) => console.log(`\n${t}`)

function settingsFile() {
  return JSON.parse(readFileSync(appSettingsFile(), 'utf8'))
}

async function catches(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

rmSync(ROOT, { recursive: true, force: true })
rmSync(DATA, { recursive: true, force: true })

try {
  head('① 准备：工程 / 镜头 / 已采用图片')
  await appApi.project.create({ root: ROOT, name: 'LEGACY10 队列暂停工程' })
  const ep = await appApi.workbench.createEpisode({ root: ROOT, title: '第一集' })
  const sc = await appApi.workbench.createScene({
    root: ROOT, episodeBizId: ep.episodeBizId, name: '雨夜门口',
  })
  const shot = await appApi.workbench.createShot({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
  })
  await appApi.workbench.updateShot({
    root: ROOT,
    shotBizId: shot.shotBizId,
    fields: { description: '她推门进入房间。', duration: 5 },
  })
  const imgPath = join(HERE, `legacy10-${STAMP}.png`)
  writeFileSync(imgPath, PNG)
  await appApi.asset.importImages({
    root: ROOT, assetType: 'shot', assetBizId: shot.shotBizId, files: [imgPath],
  })
  const detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: shot.shotBizId })
  const version = detail.versions.find((v) => v.mediaType === 'image')
  await appApi.asset.adopt({ root: ROOT, versionBizId: version.bizId })
  await appApi.workbench.setCurrentUse({
    root: ROOT, shotBizId: shot.shotBizId, versionBizId: version.bizId,
  })
  ok(version.bizId === detail.versions[0].bizId, '准备一版已采用图片', version.bizId)

  head('② 默认未暂停；暂停后写进应用级设置')
  ok(isQueuePaused() === false, '默认未暂停')
  ok(existsSync(appSettingsFile()) === false, '还没写过应用设置文件')
  ok(pauseQueue().paused === true, 'pauseQueue → true')
  ok(isQueuePaused() === true, 'isQueuePaused 立即生效')
  ok(settingsFile().queuePaused === true, 'app-settings.json 记录 queuePaused=true')

  head('③ 重启后暂停状态保持（设置来自磁盘）')
  closeAllSessions()
  ok(isQueuePaused() === true, '关会话后仍为暂停（不依赖内存状态）')
  ok(settingsFile().queuePaused === true, '设置文件仍为暂停')

  head('④ 暂停时运行中任务继续推进（先让视频任务进入生成中）')
  resumeQueue()
  const running = await appApi.jobs.create({
    root: ROOT,
    kind: 'video',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_VIDEO_MODEL,
    episodeBizId: ep.episodeBizId,
    shotBizId: shot.shotBizId,
    request: {
      prompt: '暂停时继续轮询的视频任务',
      duration: 5,
      aspectRatio: '16:9',
      assetType: 'shot',
      assetBizId: shot.shotBizId,
    },
  })
  await appApi.jobs.runOnce({ root: ROOT })
  const running1 = await appApi.jobs.get({ root: ROOT, jobBizId: running.bizId })
  ok(running1.status === 'generating', '视频任务进入生成中', running1.status)
  pauseQueue()

  head('⑤ 暂停时 pending 不提交；批量建的也不提交')
  const single = await appApi.jobs.create({
    root: ROOT,
    kind: 'image',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    request: { prompt: '暂停时的单条待提交', assetType: 'shot', assetBizId: shot.shotBizId },
  })
  const batch = await appApi.jobs.batchCreate({
    root: ROOT,
    kind: 'image',
    shotBizIds: [shot.shotBizId],
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
  })
  ok(batch.jobs.length === 1, '批量建任务只入库（不等提交）', String(batch.jobs.length))

  const run2 = await appApi.jobs.runOnce({ root: ROOT })
  ok(run2.queuePaused === true, 'runOnce 明确回报 queuePaused=true')
  ok(run2.processed === 0, '暂停时本轮没有提交任何 pending', String(run2.processed))
  ok(run2.skippedPaused.length === 0, '暂停不是服务商余额暂停（skippedPaused 为空）')
  ok(run2.polled >= 1, '暂停时仍轮询运行中任务', String(run2.polled))
  const singleAfter = await appApi.jobs.get({ root: ROOT, jobBizId: single.bizId })
  ok(singleAfter.status === 'pending', '单条任务保持待提交', singleAfter.status)
  const batchAfter = await appApi.jobs.get({ root: ROOT, jobBizId: batch.jobs[0].bizId })
  ok(batchAfter.status === 'pending', '批量任务保持待提交', batchAfter.status)
  const running2 = await appApi.jobs.get({ root: ROOT, jobBizId: running.bizId })
  ok(running2.status !== 'generating', '运行中任务继续推进到终态', running2.status)

  head('⑥ 暂停时单条提交被拒绝，任务保持 pending')
  const blocked = await catches(() => appApi.taskCenter.submitOne({
    projectPath: ROOT,
    jobBizId: single.bizId,
  }))
  ok(blocked?.code === 'queuePaused', 'submitOne → queuePaused', blocked?.code)
  ok(/恢复队列/.test(blocked?.message ?? ''), '拒绝原因说明如何恢复')
  const singleBlocked = await appApi.jobs.get({ root: ROOT, jobBizId: single.bizId })
  ok(singleBlocked.status === 'pending', '被拒后仍待提交', singleBlocked.status)

  head('⑦ 恢复队列 → pending 重新提交')
  ok(resumeQueue().paused === false, 'resumeQueue → false')
  ok(settingsFile().queuePaused === false, '设置文件记录 queuePaused=false')
  const run3 = await appApi.jobs.runOnce({ root: ROOT })
  ok(run3.queuePaused === false, '恢复后本轮 queuePaused=false')
  const singleAfterResume = await appApi.jobs.get({ root: ROOT, jobBizId: single.bizId })
  ok(singleAfterResume.status !== 'pending', 'pending 被重新提交', singleAfterResume.status)
  const batchAfterResume = await appApi.jobs.get({ root: ROOT, jobBizId: batch.jobs[0].bizId })
  ok(batchAfterResume.status !== 'pending', '批量 pending 也重新提交', batchAfterResume.status)
} finally {
  stopAllJobLoops()
  closeAllSessions()
  for (const dir of [ROOT, DATA]) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
  for (const f of [join(HERE, `legacy10-${STAMP}.png`)]) {
    try { rmSync(f, { force: true }) } catch { /* ignore */ }
  }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log(`失败项：${fails.join('、')}`)
  process.exit(1)
}
console.log('✅ PASS —— legacy10：暂停后续提交 / 恢复等待队列可用')
