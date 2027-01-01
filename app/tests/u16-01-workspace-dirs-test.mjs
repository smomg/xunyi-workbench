#!/usr/bin/env node
/**
 * U16-01 落地验收：exports / backups / logs 三个项目内目录**真的在用**。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/u16-01-workspace-dirs-test.mjs
 *
 * 断言：
 *   ① 静态接线：ExportPanel 默认 `<项目根>/exports`、备份对话框默认 `<项目根>/backups`、
 *      project-log 接到打开 / 导出 / 备份；
 *   ② 导出：不给自定义目录时，包落在 `<项目根>/exports/` 下；
 *   ③ 备份：`backup.createProject` 不给 targetDir 时，包落在 `<项目根>/backups/` 下，
 *      且不会把备份目录自己再复制进备份；
 *   ④ 日志：`<项目根>/logs/app-YYYY-MM-DD.log` 只 append，含打开 / 导出 / 备份记录；
 *   ⑤ media 只读新链 `media/` 与 `cover/`，旧目录（04_抽卡 等）不可读是预期。
 */

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const CACHE = join(process.cwd(), '.cache')
const DATA = join(CACHE, `u16-01-data-${STAMP}`)
const DOCS = join(CACHE, `u16-01-docs-${STAMP}`)
const PROJECT = join(CACHE, `u16-01-proj-${STAMP}`)
const FIXTURE = join(CACHE, `u16-01-fixture-${STAMP}`)
const TMP = [DATA, DOCS, PROJECT, FIXTURE]

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) {
    pass += 1
    console.log('  ✅ ' + name + (detail === undefined ? '' : '　' + detail))
  } else {
    fail += 1
    fails.push(name)
    console.log('  ❌ ' + name + (detail === undefined ? '' : '　' + detail))
  }
}
const head = (t) => console.log('\n' + t)
const read = (rel) => readFileSync(join(process.cwd(), rel), 'utf8')
const norm = (p) => String(p ?? '').replace(/\\/g, '/')
const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
const zh = JSON.parse(read('src/shared/i18n/locales/zh-CN.json'))

async function errorOf(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

for (const d of TMP) rmSync(d, { recursive: true, force: true })
mkdirSync(FIXTURE, { recursive: true })
mkdirSync(DATA, { recursive: true })
mkdirSync(DOCS, { recursive: true })
writeFileSync(join(FIXTURE, 'imported.png'), PNG)

const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'u16-01-test', version: '1.0.0-test', dataDir: DATA, documentsDir: DOCS })

const { appApi, closeAllSessions } = await import('../src/main/api/index.ts')
const { onProjectOpened } = await import('../src/main/handlers.ts')
const { projectLogFilePath, projectLogsDir } = await import('../src/main/project/project-log.ts')
const { EXPORTS_DIR, BACKUPS_DIR, projectDirOf } = await import('../src/shared/project-paths.ts')

try {
  // ------------------------------------------------------------
  head('① 静态接线：默认路径与日志接入都写在代码里（不是只写在文档里）')

  const panel = read('src/renderer/src/ExportPanel.tsx')
  ok(/EXPORTS_DIR/.test(panel) && /projectDirOf\(root, EXPORTS_DIR\)/.test(panel),
    'ExportPanel 默认目录 = <项目根>/exports')
  ok(/saved\.targetDir\.trim\(\) \|\| projectDirOf\(root, EXPORTS_DIR\)/.test(panel),
    '保存过的 targetDir 优先于默认目录')
  ok(/targetDir\.trim\(\)\s*\|\|\s*t\('exports\.actionbar\.noTargetDir'\)/.test(panel)
    && zh.exports?.actionbar?.noTargetDir === '未选择交付目录',
    'targetDir 为空时界面明说「未选择」，不静默回退 08_交付')
  ok(!/08_交付/.test(panel), 'ExportPanel 不再出现 08_交付 回退')

  const backupUi = read('src/renderer/src/StorageBackupSettings.tsx')
  ok(/projectDirOf\(projectPath, BACKUPS_DIR\)/.test(backupUi),
    '项目备份对话框默认 <项目根>/backups')

  const backupSrc = read('src/main/settings/backup.ts')
  ok(/backupTargetDir\(input\.targetDir, join\(root, BACKUPS_ROOT\)\)/.test(backupSrc),
    '项目备份无 targetDir → 后端回退 <root>/backups')
  ok(/backupTargetDir\(input\.targetDir, join\(base, 'backups'\)\)/.test(backupSrc),
    '全局备份仍回退 <dataDir>/backups')

  const handlersSrc = read('src/main/handlers.ts')
  ok(/projectLogInfo\(root, 'project', `打开项目：/.test(handlersSrc), 'onProjectOpened 写项目日志')
  const exportApiSrc = read('src/main/api/export.ts')
  ok(/projectLog(Info|Warn|Error)\(/.test(exportApiSrc) && /导出完成：/.test(exportApiSrc)
    && /导出失败：/.test(exportApiSrc), '导出成功 / 失败都写项目日志')
  const settingsApiSrc = read('src/main/api/settings.ts')
  ok(/projectLogInfo\(input\.root, 'backup'/.test(settingsApiSrc)
    && /projectLogError\(input\.root, 'backup'/.test(settingsApiSrc), '项目备份成功 / 失败都写项目日志')

  const mediaSrc = read('src/main/project/media.ts')
  ok(/const READABLE_PREFIXES = \['media\/', 'cover\/'\]/.test(mediaSrc),
    'media 只读新链 media/ 与 cover/')
  ok(!/READABLE_PREFIXES[^\n]*04_抽卡|READABLE_PREFIXES[^\n]*08_交付/.test(mediaSrc),
    '旧目录前缀已从可读白名单移除')

  // ------------------------------------------------------------
  head('② 建工程：exports / backups / logs 三个目录都在')
  const created = await appApi.project.create({ root: PROJECT, name: '目录落地验收' })
  ok(created.isNew === true, '工程已创建', PROJECT)
  for (const [label, rel] of [['exports', EXPORTS_DIR], ['backups', BACKUPS_DIR], ['logs', 'logs']]) {
    ok(existsSync(join(PROJECT, rel)), `新工程带 ${label}/`)
  }

  // ------------------------------------------------------------
  head('③ 项目日志：打开项目写 <root>/logs/app-YYYY-MM-DD.log（只 append）')
  onProjectOpened(PROJECT)
  const logFile = projectLogFilePath(PROJECT)
  ok(projectLogsDir(PROJECT) === join(PROJECT, 'logs'), '日志目录 = <根>/logs', projectLogsDir(PROJECT))
  ok(existsSync(logFile) && /app-\d{4}-\d{2}-\d{2}\.log$/.test(logFile), '日志文件名按天滚动', logFile)
  const logAfterOpen = readFileSync(logFile, 'utf8')
  ok(logAfterOpen.includes('打开项目'), '打开项目已记录')
  const sizeAfterOpen = statSync(logFile).size
  ok(projectLogFilePath(PROJECT).replace(/\\/g, '/') === norm(logFile), '两次取路径一致（当天同一文件）')

  // ------------------------------------------------------------
  head('④ media：新链 media/ 可读；旧目录 04_抽卡 不可读（预期）')
  const imported = await appApi.mediaLibrary.importFiles({
    projectPath: PROJECT,
    files: [join(FIXTURE, 'imported.png')],
  })
  ok(imported.imported === 1, '素材库导入 1 个文件', JSON.stringify(imported.files))
  const bizId = imported.files[0]?.bizId ?? ''
  const mediaRow = (await appApi.media.list({ root: PROJECT })).find((r) => r.bizId === bizId)
  ok(!!mediaRow && mediaRow.relPath.startsWith('media/'), '新链文件落在 media/ 下', mediaRow?.relPath)
  const thumb = await appApi.media.thumb({ root: PROJECT, relPath: mediaRow.relPath, width: 64 })
  ok(String(thumb.dataUrl).startsWith('data:image/'), 'media/ 下文件仍可读', String(thumb.dataUrl).slice(0, 24))

  mkdirSync(join(PROJECT, '04_抽卡', 'ep01', 'S001'), { recursive: true })
  writeFileSync(join(PROJECT, '04_抽卡', 'ep01', 'S001', 'old.png'), PNG)
  const oldRead = await errorOf(() => appApi.media.thumb({
    root: PROJECT,
    relPath: '04_抽卡/ep01/S001/old.png',
    width: 64,
  }))
  ok(oldRead !== null && oldRead.code === 'notAllowed', '旧目录 04_抽卡 不再放行（预期）', oldRead?.code)

  // ------------------------------------------------------------
  head('⑤ 导出：默认目录 <root>/exports，包真的落在里面')
  const targetDir = projectDirOf(PROJECT, EXPORTS_DIR)
  ok(norm(targetDir) === norm(join(PROJECT, 'exports')), '界面默认目录 = <root>/exports', targetDir)
  const selection = { image: false, video: false, assets: false, otherMedia: true, projectDocs: false }
  const report = await appApi.export.run({
    root: PROJECT,
    scope: 'project',
    selection,
    versionMode: 'default',
    otherMediaIds: [bizId],
    targetDir,
  })
  ok(report.succeeded >= 1 && report.failed === 0, '导出成功', JSON.stringify({
    succeeded: report.succeeded, failed: report.failed,
  }))
  ok(norm(report.packageDir).startsWith(norm(join(PROJECT, 'exports')) + '/'),
    '交付包落在 <root>/exports 下', report.packageDir)
  ok(existsSync(report.packageDir), '交付包目录真实存在')
  ok(!report.failures.length, '没有失败项')

  const logAfterExport = readFileSync(logFile, 'utf8')
  ok(logAfterExport.includes('导出完成：'), '导出成功写进项目日志')

  const badExport = await errorOf(() => appApi.export.run({
    root: PROJECT,
    scope: 'project',
    selection: { image: false, video: false, assets: false, otherMedia: false, projectDocs: false },
    versionMode: 'default',
    targetDir,
  }))
  ok(badExport !== null, '空内容导出被拒绝')
  ok(readFileSync(logFile, 'utf8').includes('导出失败：'), '导出失败写进项目日志')

  // ------------------------------------------------------------
  head('⑥ 备份：默认目录 <root>/backups，且不把备份自己再复制进备份')
  mkdirSync(join(PROJECT, '.backup'), { recursive: true })
  writeFileSync(join(PROJECT, '.backup', 'pre-migrate-test.db'), '历史迁移备份')
  const backup = await appApi.settings.backupProject({ root: PROJECT })
  ok(norm(backup.record.path).startsWith(norm(join(PROJECT, 'backups')) + '/'),
    '无 targetDir → 备份落在 <root>/backups', backup.record.path)
  ok(backup.check.ok === true && backup.record.verifyStatus === 'valid', '备份校验通过',
    JSON.stringify(backup.check.errors))
  ok(existsSync(join(PROJECT, '.backup', 'pre-migrate-test.db')), '迁移前 .backup 保持不动')
  const manifest = json(join(backup.record.path, 'manifest.json'))
  ok(Array.isArray(manifest.files) && manifest.files.length > 0, '清单含文件列表', String(manifest.files.length))
  ok(manifest.files.every((f) => !norm(f.originalPath).startsWith('backups/')),
    '备份不含 backups/ 自身（无自我递归）')
  ok(manifest.files.every((f) => !norm(f.originalPath).startsWith('.backup/')),
    '备份不含迁移前 .backup/（历史兼容、不搬运）')
  ok(readFileSync(logFile, 'utf8').includes('项目备份完成：'), '项目备份成功写进项目日志')

  // 失败也要留痕：把目标目录指向一个文件
  const notADir = join(PROJECT, 'not-a-dir.txt')
  writeFileSync(notADir, 'x')
  const badBackup = await errorOf(() => appApi.settings.backupProject({ root: PROJECT, targetDir: notADir }))
  ok(badBackup !== null, '目标不是目录时备份失败')
  ok(readFileSync(logFile, 'utf8').includes('项目备份失败：'), '项目备份失败写进项目日志')

  // ------------------------------------------------------------
  head('⑦ 项目日志只 append：内容只增不减、旧行原样保留')
  const sizeBefore = statSync(logFile).size
  const firstLine = readFileSync(logFile, 'utf8').split('\n')[0]
  const { projectLogInfo } = await import('../src/main/project/project-log.ts')
  projectLogInfo(PROJECT, 'test', '追加一行验收')
  const textAfter = readFileSync(logFile, 'utf8')
  ok(statSync(logFile).size > sizeBefore, '文件只增不减')
  ok(textAfter.split('\n')[0] === firstLine, '第一行没有被改写')
  ok(textAfter.includes('追加一行验收'), '新行已 append')
  const badLines = textAfter.split('\n').filter((line) => line && !/^\d{4}-\d{2}-\d{2}T[^\t]+\t(INFO|WARN|ERROR)\t[^\t]+\t/.test(line))
  ok(badLines.length === 0, '每行都是「时间 级别 模块 消息」四段', badLines[0] ?? '')

  // 全局日志并存：同一批操作后应用数据目录下仍有全局日志
  const { logInfo } = await import('../src/main/settings/log.ts')
  logInfo('u16-01', '全局日志并存验收')
  const day = (() => {
    const d = new Date()
    const p = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  })()
  const globalLog = readFileSync(join(DATA, 'logs', `app-${day}.log`), 'utf8')
  ok(globalLog.includes('全局日志并存验收'), '全局日志仍在 <dataDir>/logs（两处并存）')
} catch (e) {
  fail += 1
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
} finally {
  try { closeAllSessions() } catch { /* 已关 */ }
  for (const d of TMP) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 5 }) } catch { /* 留给 .cache 清理 */ }
  }
}

console.log(`\n通过 ${pass} / 失败 ${fail}`)
if (fail > 0) {
  for (const f of fails) console.log('  - ' + f)
  process.exit(1)
}
console.log('✅ PASS —— exports / backups / logs 落地验收')
