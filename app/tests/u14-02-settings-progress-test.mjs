#!/usr/bin/env node
/**
 * U14-02 / U14-14 备份与缓存清理进度验收。
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/u14-02-settings-progress-test.mjs
 *
 * 覆盖：
 *   ① 纯逻辑：百分比只在总数已知时计算；未知 / 0 返回 null；busy 键与事件 kind 对应；
 *   ② IPC 事件：备份（项目 / 全局）发 prepare → snapshot → copy → finalize → done，
 *      缓存清理发 prepare → delete（逐文件计数）→ done，失败只发 failed 不发 done；
 *   ③ 返回结构不变（备份仍是 record + check，缓存仍是 freedBytes/removed/failed/cache）；
 *   ④ 静态接线：契约事件、主进程广播、web 测试台 SSE、preload 复用 window.api.on、UI 订阅。
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const STAMP = `${Date.now()}-${process.pid}`
const TMP = join(APP, '.cache', `u14-02-progress-${STAMP}`)
const DATA = join(TMP, 'data')
const DOCS = join(TMP, 'docs')
const PROJECT = join(TMP, 'project')
const BACKUPS = join(TMP, 'backups')
const GLOBAL_BACKUPS = join(TMP, 'global-backups')

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) {
    pass += 1
    console.log('  ✓ ' + name + (detail === undefined ? '' : '　' + detail))
  } else {
    fail += 1
    fails.push(name)
    console.log('  ✗ ' + name + (detail === undefined ? '' : '　' + detail))
  }
}
const head = (t) => console.log('\n' + t)
const read = (rel) => readFileSync(join(APP, rel), 'utf8')

const { setAppMeta } = await import('../src/main/app-meta.ts')
const { appApi, closeAllSessions } = await import('../src/main/api/index.ts')
const { setSettingsProgressSink } = await import('../src/main/settings/progress.ts')
const logic = await import(pathToFileURL(join(APP, 'src/renderer/src/settings-progress.ts')).href)

for (const d of [TMP, DATA, DOCS, PROJECT, BACKUPS, GLOBAL_BACKUPS]) {
  rmSync(d, { recursive: true, force: true })
}
mkdirSync(TMP, { recursive: true })
setAppMeta({ name: 'u14-02-test', version: '1.0.0-test', dataDir: DATA, documentsDir: DOCS })

try {
  head('① 纯逻辑：百分比 / busy 映射 / 事件校验')
  const base = { kind: 'backupProject', phase: 'copy', done: 3, total: 6, message: '正在复制' }
  ok(logic.settingsProgressPercent(base) === 50, 'done 3 / total 6 → 50%')
  ok(logic.settingsProgressPercent({ ...base, total: null }) === null, '总数未知 → null（不确定进度）')
  ok(logic.settingsProgressPercent({ ...base, total: 0, done: 0 }) === null, '总数 0 → null（不伪造百分比）')
  ok(logic.settingsProgressPercent({ ...base, done: 99, total: 6 }) === 100, 'done 超过 total 时夹到 100%')
  ok(logic.settingsProgressPercent({ ...base, phase: 'delete', kind: 'cleanCache', done: 1, total: 4 }) === 25,
    '缓存删除 1 / 4 → 25%')
  ok(logic.settingsProgressKindForBusy('backup-project') === 'backupProject', 'busy=backup-project → backupProject')
  ok(logic.settingsProgressKindForBusy('backup-global') === 'backupGlobal', 'busy=backup-global → backupGlobal')
  ok(logic.settingsProgressKindForBusy('cache') === 'cleanCache', 'busy=cache → cleanCache')
  ok(logic.settingsProgressKindForBusy('restore') === null, '恢复等其它操作没有本进度事件')
  ok(logic.isSettingsProgress(base) === true, '合法进度对象通过校验')
  ok(logic.isSettingsProgress(null) === false, 'null 被拒绝')
  ok(logic.isSettingsProgress({ ...base, kind: 'export' }) === false, '未知 kind 被拒绝')
  ok(logic.isSettingsProgress({ ...base, phase: 'bogus' }) === false, '未知 phase 被拒绝')
  ok(logic.isSettingsProgress({ ...base, total: '6' }) === false, 'total 非数字 / null 被拒绝')
  ok(logic.SETTINGS_PROGRESS_PHASE_LABEL.done === '完成', '完成阶段有中文标签')

  head('② IPC 事件：缓存清理 prepare → delete → done')
  const events = []
  setSettingsProgressSink((p) => events.push(p))

  const created = await appApi.project.create({ root: PROJECT, name: 'U14-02 进度项目' })
  ok(created.isNew === true, '测试项目已创建')
  mkdirSync(join(PROJECT, '.cache', 'nested'), { recursive: true })
  writeFileSync(join(PROJECT, '.cache', 'a.bin'), 'aaaa', 'utf8')
  writeFileSync(join(PROJECT, '.cache', 'nested', 'b.bin'), 'bb', 'utf8')

  events.length = 0
  const cleaned = appApi.settings.cleanCache()
  ok(cleaned.removed === 2 && cleaned.failed === 0, '清理返回 removed=2 / failed=0', JSON.stringify({
    removed: cleaned.removed, failed: cleaned.failed,
  }))
  ok(typeof cleaned.freedBytes === 'number' && cleaned.cache && typeof cleaned.cache.fileCount === 'number',
    '返回结构不变（freedBytes / removed / failed / cache）')
  ok(events.length > 0 && events.every((e) => e.kind === 'cleanCache'), '事件 kind 全是 cleanCache')
  ok(events[0]?.phase === 'prepare' && events[0]?.total === 2 && events[0]?.done === 0,
    '首条事件 prepare 且总数 = 2', JSON.stringify(events[0]))
  const deletes = events.filter((e) => e.phase === 'delete')
  ok(deletes.length === 2, '每个文件一条 delete 事件', String(deletes.length))
  ok(deletes[0]?.done === 1 && deletes[1]?.done === 2, 'delete 事件已处理数递增 1 → 2',
    deletes.map((e) => e.done).join(','))
  ok(deletes.every((e) => e.total === 2 && e.failed === 0), 'delete 事件总数为 2、失败为 0')
  const lastClean = events[events.length - 1]
  ok(lastClean?.phase === 'done' && lastClean?.done === 2 && lastClean?.failed === 0,
    '最后一条是 done（2/2，无失败）', JSON.stringify(lastClean))
  ok(existsSync(join(PROJECT, '.cache')) && !existsSync(join(PROJECT, '.cache', 'a.bin')),
    '只删缓存文件、保留 .cache 目录')

  head('③ IPC 事件：项目备份 prepare → snapshot → copy → finalize → done')
  mkdirSync(join(PROJECT, 'media'), { recursive: true })
  writeFileSync(join(PROJECT, 'media', 'note.txt'), '备份进度测试', 'utf8')
  events.length = 0
  const projectBackup = await appApi.settings.backupProject({ root: PROJECT, targetDir: BACKUPS })
  ok(!!projectBackup?.record && !!projectBackup?.check, '返回结构不变（record + check）')
  ok(projectBackup.record?.kind === 'project' && projectBackup.record?.verifyStatus === 'valid',
    '项目备份记录有效', projectBackup.record?.verifyStatus)
  const pPhases = events.map((e) => e.phase)
  ok(events.every((e) => e.kind === 'backupProject'), '事件 kind 全是 backupProject')
  ok(pPhases[0] === 'prepare', '首条 prepare')
  ok(pPhases.includes('snapshot'), '包含 snapshot')
  ok(pPhases.includes('copy'), '包含 copy')
  ok(pPhases.includes('finalize'), '包含 finalize')
  ok(pPhases[pPhases.length - 1] === 'done', '最后一条 done')
  const copies = events.filter((e) => e.phase === 'copy')
  ok(copies.length > 0 && copies.every((e) => e.total === copies[0].total),
    'copy 事件共用同一真实总数', String(copies[0]?.total))
  ok(copies.length >= 2 && copies[copies.length - 1].done === copies[0].total,
    'copy 已处理数最终到达总数', copies.map((e) => e.done).join(','))
  ok(events.every((e) => e.done <= (e.total ?? Number.MAX_SAFE_INTEGER)), '任何事件都不超过总数')
  const lastBackup = events[events.length - 1]
  ok(lastBackup?.phase === 'done' && lastBackup?.message.includes('项目备份完成'),
    'done 消息为完成', lastBackup?.message)

  head('④ IPC 事件：全局备份 prepare → snapshot → copy → finalize → done')
  events.length = 0
  const globalBackup = await appApi.settings.backupGlobal({ targetDir: GLOBAL_BACKUPS })
  ok(!!globalBackup?.record && !!globalBackup?.check, '返回结构不变（record + check）')
  ok(globalBackup.record?.kind === 'global', '全局备份记录 kind=global')
  const gPhases = events.map((e) => e.phase)
  ok(events.every((e) => e.kind === 'backupGlobal'), '事件 kind 全是 backupGlobal')
  ok(gPhases[0] === 'prepare' && gPhases.includes('snapshot') && gPhases.includes('copy')
    && gPhases.includes('finalize') && gPhases[gPhases.length - 1] === 'done',
  '全局备份阶段顺序完整', gPhases.join(' → '))
  const lastGlobal = events[events.length - 1]
  ok(lastGlobal?.phase === 'done' && typeof lastGlobal?.total === 'number' && lastGlobal?.done === lastGlobal?.total,
    'done 计数一致', `${lastGlobal?.done}/${lastGlobal?.total}`)

  head('⑤ 失败只发 failed、不发 done，且返回 / 抛错语义不变')
  events.length = 0
  let backupError = null
  try {
    await appApi.settings.backupProject({ root: join(TMP, 'missing-project'), targetDir: BACKUPS })
  } catch (e) {
    backupError = e
  }
  ok(backupError instanceof Error && backupError.message.includes('项目目录不存在'), '失败仍抛出原错误')
  ok(events.some((e) => e.kind === 'backupProject' && e.phase === 'failed'), '发出 failed 阶段')
  ok(!events.some((e) => e.kind === 'backupProject' && e.phase === 'done'), '失败不发 done（不误报完成）')
  ok(events[events.length - 1]?.message.includes('项目备份失败'), 'failed 事件带失败原因',
    events[events.length - 1]?.message)

  head('⑥ 进度推送失败不影响主流程')
  mkdirSync(join(PROJECT, '.cache'), { recursive: true })
  writeFileSync(join(PROJECT, '.cache', 'c.bin'), 'c', 'utf8')
  setSettingsProgressSink(() => { throw new Error('sink 故意抛错') })
  let sinkResult = null
  let sinkError = null
  try {
    sinkResult = appApi.settings.cleanCache()
  } catch (e) {
    sinkError = e
  }
  ok(sinkError === null && sinkResult?.removed === 1, '推送抛错时清理仍完成', String(sinkError ?? ''))

  head('⑦ 静态接线：契约 / 主进程 / web 测试台 / preload / UI')
  const contract = read('src/shared/ipc-contract.ts')
  ok(contract.includes("'settings.progress': SettingsProgress"), '契约 EventMap 注册 settings.progress')
  ok(contract.includes("'settings.progress',"), 'EVENT_NAMES 包含 settings.progress')
  ok(contract.includes('export interface SettingsProgress'), '契约导出 SettingsProgress 类型')
  const mainIndex = read('src/main/index.ts')
  ok(mainIndex.includes('setSettingsProgressSink') && mainIndex.includes("name: 'settings.progress'"),
    '主进程注入 sink 并广播 settings.progress')
  const webServer = read('scripts/web-server.mjs')
  ok(webServer.includes('setSettingsProgressSink') && webServer.includes("broadcast('settings.progress'"),
    'web 测试台 SSE 同源广播 settings.progress')
  const preload = read('src/preload/index.ts')
  ok(preload.includes('ipcRenderer.on(CHANNEL.event') && !preload.includes('settings.progress'),
    'preload 复用通用 on 通道，未新增 Renderer→fs 能力')
  const ui = read('src/renderer/src/StorageBackupSettings.tsx')
  ok(ui.includes("msg.name !== 'settings.progress'"), '界面订阅 settings.progress')
  ok(ui.includes('settingsProgressKindForBusy') && ui.includes('ProgressBlock label="缓存清理"'),
    '缓存清理显示进度')
  ok(ui.includes('ProgressBlock label="项目备份"') && ui.includes('ProgressBlock label="全局数据备份"'),
    '项目 / 全局备份显示进度')
  ok(ui.includes('reportBackupResult') && ui.includes('缓存已清理：释放'),
    '完成后的提示仍来自原返回结果')
  ok(!ui.includes("from 'node:fs'") && !ui.includes('require('),
    '界面没有新增文件系统访问')
  const backupSrc = read('src/main/settings/backup.ts')
  ok(backupSrc.includes("phase: 'snapshot'") && backupSrc.includes("phase: 'copy'")
    && backupSrc.includes("phase: 'finalize'") && backupSrc.includes("phase: 'done'"),
  '备份主流程发出各阶段事件')
  const storageSrc = read('src/main/settings/storage.ts')
  ok(storageSrc.includes("phase: 'delete'") && storageSrc.includes("kind: 'cleanCache'"),
    '缓存清理发出删除阶段事件')
  const apiSrc = read('src/main/api/settings.ts')
  ok(apiSrc.includes("phase: 'failed'") && apiSrc.includes('emitSettingsProgress'),
    '主流程异常发出 failed 而非 done')
} finally {
  setSettingsProgressSink(null)
  try { closeAllSessions() } catch { /* ignore */ }
  for (const d of [TMP, DATA, DOCS, PROJECT, BACKUPS, GLOBAL_BACKUPS]) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✓ PASS —— U14-02 / U14-14 备份与缓存清理进度（真实阶段与计数 / 不伪造百分比 / 失败不误报完成）')
