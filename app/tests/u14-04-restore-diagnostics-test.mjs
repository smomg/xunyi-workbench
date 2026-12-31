#!/usr/bin/env node
/**
 * U14-04 恢复失败保留诊断目录验收。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/u14-04-restore-diagnostics-test.mjs
 *
 * 直接调应用层 appApi，不开窗口；数据只落 `app/.cache/u14-04-*`。
 *
 * 覆盖：
 *   ① 恢复成功 → 不留任何 `.restoring-*` / `.failed-*` 半成品，诊断列表为空；
 *   ② 恢复中途失败 → 半成品改名为 `<目标>.failed-<ts>` 保留（含已复制的数据库与文件），
 *      错误里带诊断目录路径，源备份包一个字节都不动；
 *   ③ `backup.restoreDiagnostics` 只读扫描，能列出该目录；
 *   ④ 清理必须显式调用（用户确认后才走到这里），且：
 *      - 有效备份包（含 manifest.json）一律拒绝；
 *      - 非诊断目录命名一律拒绝；
 *      - 成功后目录消失、源备份仍在；
 *   ⑤ 再次清理同一目录 → removed=false（幂等，不报错）。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const CACHE = join(APP, '.cache')
const DATA = join(CACHE, `u14-04-data-${STAMP}`)
const DOCS = join(CACHE, `u14-04-docs-${STAMP}`)
const PROJECT = join(CACHE, `u14-04-proj-${STAMP}`)
const BACKUPS = join(CACHE, `u14-04-backups-${STAMP}`)
const RESTORED = join(CACHE, `u14-04-restored-${STAMP}`)
const FAIL_TARGET = join(CACHE, `u14-04-fail-${STAMP}`)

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

async function errorOf(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

/** 目录名里以 `<prefix>.failed-` 开头、或 `.restoring-` 的残留 */
function leftoversOf(target) {
  const parent = dirname(target)
  const base = target.slice(parent.length + 1)
  if (!existsSync(parent)) return []
  return readdirSync(parent).filter(
    (n) => n.startsWith(`${base}.failed-`) || n.startsWith(`${base}.restoring-`),
  )
}

function copyDir(src, dest) {
  mkdirSync(dest, { recursive: true })
  for (const name of readdirSync(src)) {
    const s = join(src, name)
    const d = join(dest, name)
    const st = statSync(s)
    if (st.isDirectory()) copyDir(s, d)
    else writeFileSync(d, readFileSync(s))
  }
}

for (const d of [DATA, DOCS, PROJECT, BACKUPS, RESTORED, FAIL_TARGET]) {
  rmSync(d, { recursive: true, force: true })
}
mkdirSync(DATA, { recursive: true })
mkdirSync(DOCS, { recursive: true })
mkdirSync(BACKUPS, { recursive: true })

const { setAppMeta } = await import(pathToFileURL(join(APP, 'src/main/app-meta.ts')).href)
setAppMeta({ name: 'u14-04-test', version: '1.0.0-test', dataDir: DATA, documentsDir: DOCS })
const { appApi, closeAllSessions } = await import(pathToFileURL(join(APP, 'src/main/api/index.ts')).href)
const { setRestoreCopyHookForTest } = await import(
  pathToFileURL(join(APP, 'src/main/settings/backup.ts')).href
)

try {
  head('准备：一个带文件的真实项目 + 一份通过校验的备份')
  const created = await appApi.project.create({ root: PROJECT, name: 'U14-04 诊断项目' })
  ok(existsSync(join(created.root, 'project.db')), '项目已创建', created.root)
  writeFileSync(join(PROJECT, '01_剧本.md'), '# U14-04 剧本\n', 'utf8')
  const mediaDir = join(PROJECT, '04_抽卡', 'ep01', 'S001')
  mkdirSync(mediaDir, { recursive: true })
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  writeFileSync(join(mediaDir, 'v001.png'), PNG)
  const backup = await appApi.settings.backupProject({ root: PROJECT, targetDir: BACKUPS })
  ok(backup.check.ok === true && backup.record.verifyStatus === 'valid', '备份通过校验')
  ok(existsSync(join(backup.record.path, 'manifest.json')), '备份包里有 manifest.json')

  head('① 恢复成功：不留半成品，诊断列表为空')
  const restored = await appApi.settings.restoreProject({
    backupPath: backup.record.path,
    targetDir: RESTORED,
  })
  ok(restored.ok === true, '恢复成功', restored.message)
  ok(leftoversOf(RESTORED).length === 0, '目标旁没有 .restoring-* / .failed-* 残留',
    leftoversOf(RESTORED).join('、'))
  const listAfterOk = await appApi.settings.restoreDiagnostics({ targetDir: RESTORED })
  ok(listAfterOk.length === 0, '成功恢复的诊断列表为空', String(listAfterOk.length))

  head('② 恢复中途失败：诊断目录保留，源备份不动')
  setRestoreCopyHookForTest(({ index }) => {
    if (index === 0) throw new Error('模拟恢复中途失败')
  })
  const failed = await errorOf(() => appApi.settings.restoreProject({
    backupPath: backup.record.path,
    targetDir: FAIL_TARGET,
  }))
  setRestoreCopyHookForTest(null)
  ok(failed !== null, '恢复失败会抛错')
  ok(failed?.code === 'restoreFailed', '错误分类 = restoreFailed', String(failed?.code))
  ok(/模拟恢复中途失败/.test(failed?.message ?? ''), '错误里保留真实原因', failed?.message)
  ok(/源备份未改动/.test(failed?.message ?? ''), '错误里说明源备份未改动')
  ok(/诊断目录已保留/.test(failed?.message ?? ''), '错误里说明诊断目录已保留')
  ok(!existsSync(FAIL_TARGET), '失败时不创建目标目录（不冒充半成品项目）')

  const diags = await appApi.settings.restoreDiagnostics({ targetDir: FAIL_TARGET })
  ok(diags.length === 1, '诊断列表正好 1 条', String(diags.length))
  const diag = diags[0]
  ok(/\.failed-\d{10,}$/.test(diag?.path ?? ''), '目录名是 <目标>.failed-<时间戳>', diag?.path)
  ok(diag?.targetDir === resolve(FAIL_TARGET), '记录恢复目标（便于界面标出来源）', diag?.targetDir)
  ok(typeof diag?.sizeBytes === 'number' && diag.sizeBytes > 0, '记录占用大小', String(diag?.sizeBytes))
  ok((failed?.message ?? '').includes(diag?.path ?? '###'), '错误信息里带诊断目录路径')
  ok(diag?.path.startsWith(FAIL_TARGET), '诊断目录与目标同前缀，落在同一父目录')
  ok(existsSync(join(diag.path, 'project.db')), '诊断目录保留了已复制的 project.db')
  ok(existsSync(join(diag.path, '01_剧本.md')), '诊断目录保留了已复制的项目文件')
  ok(!existsSync(join(diag.path, 'manifest.json')), '诊断目录没有 manifest.json（不是有效备份）')
  const diagCheck = await appApi.settings.checkBackup(diag.path)
  ok(diagCheck.ok === false, '把诊断目录当备份会被校验拒绝', diagCheck.errors[0])
  // 源备份包完好
  const sourceCheck = await appApi.settings.checkBackup(backup.record.path)
  ok(sourceCheck.ok === true, '源备份包仍然通过校验（没有被删/改）')
  ok(existsSync(join(backup.record.path, 'manifest.json')), '源备份 manifest 还在')

  head('③ 成功 / 用户确认后清理：拒绝误删有效备份')
  // 直接拿源备份路径去清理 → 拒绝（不是诊断目录）
  const refuseBackup = await errorOf(() => appApi.settings.cleanupDiagnostics({ path: backup.record.path }))
  ok(refuseBackup?.code === 'notDiagnosticDir', '清理源备份路径被拒绝', String(refuseBackup?.code))
  ok(existsSync(join(backup.record.path, 'manifest.json')), '被拒绝后源备份仍在')

  // 把一份有效备份改名成 .failed-<ts> → 含 manifest 仍必须拒绝
  const disguised = `${FAIL_TARGET}.failed-${Date.now()}`
  copyDir(backup.record.path, disguised)
  ok(existsSync(join(disguised, 'manifest.json')), '准备：伪装成诊断目录的备份副本')
  const refuseManifest = await errorOf(() => appApi.settings.cleanupDiagnostics({ path: disguised }))
  ok(refuseManifest?.code === 'protectedBackup', '含 manifest 的目录被拒绝清理', String(refuseManifest?.code))
  ok(existsSync(join(disguised, 'manifest.json')), '被拒绝后备份副本仍在')
  const refuseRel = await errorOf(() => appApi.settings.cleanupDiagnostics({ path: 'relative/dir' }))
  ok(refuseRel !== null && /绝对路径/.test(refuseRel.message), '相对路径被拒绝', refuseRel?.message)

  // 用户确认后清理真正的诊断目录
  const cleaned = await appApi.settings.cleanupDiagnostics({ path: diag.path })
  ok(cleaned.removed === true, '诊断目录已清理')
  ok(!existsSync(diag.path), '诊断目录已不存在')
  ok(existsSync(backup.record.path), '清理诊断目录不影响源备份')
  const afterClean = await appApi.settings.restoreDiagnostics({ targetDir: FAIL_TARGET })
  ok(afterClean.length === 0, '清理后诊断列表为空', String(afterClean.length))
  const again = await appApi.settings.cleanupDiagnostics({ path: diag.path })
  ok(again.removed === false, '重复清理是幂等的（removed=false）')

  // 清理伪装副本（先删 manifest 再清）
  rmSync(join(disguised, 'manifest.json'), { force: true })
  const cleanedDisguise = await appApi.settings.cleanupDiagnostics({ path: disguised })
  ok(cleanedDisguise.removed === true, '去掉 manifest 后同形状目录可清理')

  head('④ 日志与文案：保留 / 清理都写日志，不含项目文件内容')
  const logs = await appApi.settings.logs({ keyword: '恢复诊断目录', limit: 50 })
  ok(logs.entries.some((e) => e.message.includes('清理恢复诊断目录')), '清理诊断目录写进日志')
  ok(logs.entries.every((e) => !e.message.includes('U14-04 剧本')), '日志不含项目文件内容')
} finally {
  setRestoreCopyHookForTest(null)
  try { closeAllSessions() } catch { /* ignore */ }
  for (const d of [DATA, DOCS, PROJECT, BACKUPS, RESTORED, FAIL_TARGET]) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
  // 清掉测试里可能残留的 `.failed-*` 目录
  const parent = dirname(FAIL_TARGET)
  const base = FAIL_TARGET.slice(parent.length + 1)
  if (existsSync(parent)) {
    for (const n of readdirSync(parent)) {
      if (n.startsWith(`${base}.failed-`) || n.startsWith(`${base}.restoring-`)) {
        try { rmSync(join(parent, n), { recursive: true, force: true }) } catch { /* ignore */ }
      }
    }
  }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— U14-04 恢复失败保留诊断目录（保留 / 只读扫描 / 确认后清理 / 不误删备份）')
