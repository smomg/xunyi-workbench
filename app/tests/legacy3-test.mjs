#!/usr/bin/env node
/**
 * legacy3 自检（窗口状态 / 关闭行为 / 桌面通知开关 / 更新检查 / 通知去重）。
 *
 *   node .cache/legacy3-test.mjs
 *
 * 只写工作区 .cache/legacy3-tmp，测完删除；不碰 app/.userdata、%APPDATA%。
 */

import { createServer } from 'node:http'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const TMP = join(HERE, 'legacy3-tmp')

rmSync(TMP, { recursive: true, force: true })
mkdirSync(TMP, { recursive: true })

const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'legacy3-test', version: '1.2.3', dataDir: TMP, documentsDir: TMP })

const {
  defaultSettings,
  readAppSettings,
  writeAppSettings,
  saveWindowState,
} = await import('../src/main/settings/app-settings.ts')
const { restoreWindowBounds, shouldConfirmClose } = await import('../src/main/window-state.ts')
const { shouldShowDesktopNotification } = await import('../src/main/settings/desktop-notifications.ts')
const { compareSemver } = await import('../src/main/settings/update-check.ts')
const { collectTaskNotices, taskRowKey } = await import('../src/renderer/src/state/task-notices.ts')
const { settingsApi } = await import('../src/main/api/settings.ts')

let pass = 0
let fail = 0
const failures = []
function ok(cond, name, detail) {
  if (cond) {
    pass += 1
    console.log(`  ✅ ${name}${detail ? '　' + detail : ''}`)
  } else {
    fail += 1
    failures.push(name)
    console.log(`  ❌ ${name}${detail ? '　' + detail : ''}`)
  }
}
function head(t) { console.log(`\n${t}`) }

const PRIMARY = { x: 0, y: 0, width: 1920, height: 1080 }
const SECOND = { x: 1920, y: 0, width: 1920, height: 1080 }

const server = createServer((req, res) => {
  if (req.url !== '/update.json') {
    res.writeHead(404).end('not found')
    return
  }
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify(manifest))
})
let manifest = { version: '1.3.0', url: 'https://example.com/download', notes: '修复若干问题' }
await new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(0, '127.0.0.1', resolve)
})
const port = server.address().port
const updateUrl = `http://127.0.0.1:${port}/update.json`

try {
  head('① 窗口状态保存 / 读取 / 越界修正（UI-01 §3.2）')
  const savedState = {
    bounds: { x: 2000, y: 100, width: 1440, height: 900 },
    maximized: true,
  }
  writeAppSettings({ ...defaultSettings(), windowState: savedState })
  const readBack = readAppSettings()
  ok(
    readBack.windowState?.bounds.x === 2000 &&
    readBack.windowState?.bounds.y === 100 &&
    readBack.windowState?.bounds.width === 1440 &&
    readBack.windowState?.maximized === true,
    'windowState 写入 app-settings.json 后可读回',
    JSON.stringify(readBack.windowState),
  )

  saveWindowState({ bounds: { x: 10, y: 20, width: 1280, height: 800 }, maximized: false })
  const afterSave = readAppSettings()
  ok(
    afterSave.windowState?.bounds.x === 10 && afterSave.windowState?.maximized === false &&
    afterSave.closeAction === 'prompt',
    'saveWindowState 只更新窗口状态（其他设置保留）',
  )

  const first = restoreWindowBounds(null, [PRIMARY], PRIMARY)
  ok(
    first.bounds.width === 1440 && first.bounds.height === 900 &&
    first.bounds.x === 240 && first.bounds.y === 90 && first.maximized === false,
    '首次启动 1440×900，主显示器居中',
    JSON.stringify(first),
  )

  const tooSmall = restoreWindowBounds({ bounds: { x: 0, y: 0, width: 800, height: 500 }, maximized: false }, [PRIMARY], PRIMARY)
  ok(
    tooSmall.bounds.width === 1180 && tooSmall.bounds.height === 700,
    '小于最小尺寸时修正为 1180×700',
    `${tooSmall.bounds.width}×${tooSmall.bounds.height}`,
  )

  const second = restoreWindowBounds(
    { bounds: { x: 2000, y: 100, width: 1440, height: 900 }, maximized: false },
    [PRIMARY, SECOND],
    PRIMARY,
  )
  ok(
    second.bounds.x === 2000 && second.bounds.y === 100 && second.bounds.width === 1440,
    '仍在的副显示器位置保持不变',
    JSON.stringify(second.bounds),
  )

  const goneMonitor = restoreWindowBounds(
    { bounds: { x: 4000, y: 1200, width: 1440, height: 900 }, maximized: true },
    [PRIMARY],
    PRIMARY,
  )
  ok(
    goneMonitor.bounds.x === 240 && goneMonitor.bounds.y === 90 &&
    goneMonitor.bounds.width === 1440 && goneMonitor.bounds.height === 900 &&
    goneMonitor.maximized === true,
    '显示器不存在 → 主显示器居中，最大化状态保留',
    JSON.stringify(goneMonitor),
  )

  const partial = restoreWindowBounds(
    { bounds: { x: 1800, y: 1000, width: 1440, height: 900 }, maximized: false },
    [PRIMARY],
    PRIMARY,
  )
  ok(
    partial.bounds.x === 480 && partial.bounds.y === 180,
    '部分越界 → 夹回可用工作区',
    JSON.stringify(partial.bounds),
  )

  head('② 关闭行为（R-024）')
  const defaultClose = readAppSettings().closeAction
  ok(defaultClose === 'prompt', 'closeAction 默认 prompt', defaultClose)

  settingsApi.save({ closeAction: 'quit' })
  ok(readAppSettings().closeAction === 'quit', 'closeAction=quit 写入成功')
  ok(shouldConfirmClose('quit', false) === false, 'quit 分支不弹确认（不拦截关闭）')

  settingsApi.save({ closeAction: 'prompt' })
  ok(readAppSettings().closeAction === 'prompt', 'closeAction=prompt 写入成功')
  ok(shouldConfirmClose('prompt', false) === true, 'prompt 分支先拦截并等待确认')
  ok(shouldConfirmClose('prompt', true) === false, '已在退出流程中时不再重复弹确认')

  head('③ 桌面通知开关（UI-14 §5.5）')
  ok(defaultSettings().desktopNotifications === true, 'desktopNotifications 默认 true')
  settingsApi.save({ desktopNotifications: false })
  ok(readAppSettings().desktopNotifications === false, 'desktopNotifications=false 写入成功')
  ok(
    shouldShowDesktopNotification({ desktopNotifications: false }, false) === false,
    '关闭桌面通知后，窗口未聚焦也不弹',
  )
  ok(
    shouldShowDesktopNotification({ desktopNotifications: true }, false) === true,
    '开启且窗口未聚焦 → 允许弹',
  )
  ok(
    shouldShowDesktopNotification({ desktopNotifications: true }, true) === false,
    '窗口已聚焦 → 不弹系统通知',
  )
  settingsApi.save({ desktopNotifications: true })

  head('④ 更新检查（UI-14 §12.3）')
  ok(defaultSettings().updateCheck === true, 'updateCheck 默认开启（UI-14 §5.3-C / U14-08）')
  settingsApi.save({ updateCheck: true })
  ok(readAppSettings().updateCheck === true, 'updateCheck=true 写入成功')
  settingsApi.save({ updateCheck: false })

  settingsApi.save({ updateUrl: null })
  const unconfigured = await settingsApi.checkUpdates()
  ok(
    unconfigured.configured === false && unconfigured.currentVersion === '1.2.3',
    '未配置更新服务 → { configured:false, currentVersion }，不伪造新版本',
    JSON.stringify(unconfigured),
  )

  settingsApi.save({ updateUrl })
  const available = await settingsApi.checkUpdates()
  ok(
    available.configured === true && available.status === 'update_available' &&
    available.latestVersion === '1.3.0' && available.notes === '修复若干问题',
    '配置后 GET 清单并按语义版本判定有新版本',
    JSON.stringify(available),
  )

  manifest = { version: '1.2.3', notes: '' }
  const current = await settingsApi.checkUpdates()
  ok(
    current.configured === true && current.status === 'up_to_date',
    '版本相同 → 当前已是最新版本',
    JSON.stringify(current),
  )

  manifest = { version: '1.2.4', notes: '' }
  ok(compareSemver('1.2.4', '1.2.3') === 1 && compareSemver('1.2.3', '1.2.3') === 0, '语义版本比较')
  ok(
    compareSemver('1.0.0', '1.0.0-rc.1') === 1 && compareSemver('1.0.0-alpha', '1.0.0-beta') === -1,
    '语义版本预发布号比较',
  )

  head('⑤ 同任务同状态通知去重（复用 task-notices）')
  const row = {
    projectPath: 'D:/demo',
    jobBizId: 'J-001',
    type: 'video',
    status: 'succeeded',
    fileStatus: 'downloaded',
    content: { summary: 'S001 雨夜门口' },
  }
  const key = taskRowKey(row)
  const previous = new Map([[key, { status: 'generating', fileStatus: null }]])
  const seen = new Set()
  const firstNotice = collectTaskNotices(previous, [row], seen)
  ok(firstNotice.notices.length === 1, '运行中 → 成功产生 1 条通知', String(firstNotice.notices.length))

  const again = collectTaskNotices(new Map([[key, { status: 'generating', fileStatus: null }]]), [row], seen)
  ok(again.notices.length === 0, '同一任务同一状态第二次不重复通知', String(again.notices.length))

  const downloadRow = { ...row, fileStatus: 'download_failed' }
  const downloadSeen = new Set()
  const downloadPrev = new Map([[key, { status: 'succeeded', fileStatus: 'downloaded' }]])
  const downloadNotice = collectTaskNotices(downloadPrev, [downloadRow], downloadSeen)
  ok(downloadNotice.notices.length === 1 && downloadNotice.notices[0].type === 'download_failed',
    '成功但结果下载失败 → 报下载失败')
  const downloadAgain = collectTaskNotices(downloadPrev, [downloadRow], downloadSeen)
  ok(downloadAgain.notices.length === 0, '同一下载失败状态不重复通知')
} finally {
  await new Promise((resolve) => server.close(resolve))
  rmSync(TMP, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过，${fail} 失败`)
if (fail > 0) {
  console.log('失败项：' + failures.join('、'))
  process.exitCode = 1
}
