#!/usr/bin/env node
/**
 * A-19 资料导入文件大小上限配置验收（UI-05 §8.4）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/a19-doc-import-limit-test.mjs
 *
 * 覆盖：
 *   ① 共享常量：默认 8 MB、范围 1–128 MB、文案 `8 MB`，主进程与界面同一份
 *   ② 设置：默认值、保存后读回、非法值被拒
 *   ③ 校验：改上限后主进程按同一配置拒绝超限文件（超过 2 MB 的文件在 2 MB 上限下失败，
 *      放宽到 3 MB 后同一文件可解析），错误信息里的数字与界面文案一致
 *   ④ 接线：界面显示当前上限（不再写死 8），主进程不再硬编码 8 * 1024 * 1024
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const SRC = join(APP, 'src', 'renderer', 'src')
const SHARED = join(APP, 'src', 'shared')

const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const CACHE = join(process.cwd(), '.cache')
const DATA = join(CACHE, `a19-data-${STAMP}`)
const ROOT = join(CACHE, `a19-proj-${STAMP}`)
const FILES = join(CACHE, `a19-files-${STAMP}`)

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
const read = (p) => readFileSync(p, 'utf8')
const MB = 1024 * 1024

let closeAllSessions = null
try {
  for (const d of [DATA, ROOT, FILES]) rmSync(d, { recursive: true, force: true })
  mkdirSync(DATA, { recursive: true })
  mkdirSync(FILES, { recursive: true })

  head('① 共享常量：默认 8 MB / 范围 1–128 MB')
  const limits = await import('../src/shared/doc-import-limits.ts')
  ok(limits.DOC_IMPORT_MAX_BYTES_DEFAULT === 8 * MB, '默认 8 MB', String(limits.DOC_IMPORT_MAX_BYTES_DEFAULT))
  ok(limits.DOC_IMPORT_MAX_BYTES_MIN === 1 * MB, '最小 1 MB')
  ok(limits.DOC_IMPORT_MAX_BYTES_MAX === 128 * MB, '最大 128 MB')
  ok(limits.formatDocImportMaxBytes(8 * MB) === '8 MB', '文案格式 8 MB')
  ok(limits.formatDocImportMaxBytes(1536 * 1024) === '1.5 MB', '非整数 MB 保留一位小数')
  ok(limits.docImportTooLargeMessage(8 * MB) === '文件超过 8 MB，拒绝导入', '超限提示与界面同源')
  ok(limits.normalizeDocImportMaxBytes('bad') === 8 * MB, '坏值回落默认')
  ok(limits.normalizeDocImportMaxBytes(0) === 1 * MB, '低于下限夹到 1 MB')
  ok(limits.normalizeDocImportMaxBytes(999 * MB) === 128 * MB, '高于上限夹到 128 MB')

  head('② 设置：默认值 / 保存后读回 / 非法值被拒')
  const { setAppMeta } = await import('../src/main/app-meta.ts')
  setAppMeta({ name: 'a19-test', version: '0.0.0-test', dataDir: DATA, documentsDir: CACHE })
  const api = await import('../src/main/api/index.ts')
  closeAllSessions = api.closeAllSessions
  const { defaultSettings } = await import('../src/main/settings/app-settings.ts')
  ok(defaultSettings().docImportMaxBytes === 8 * MB, '设置文件默认 8 MB')
  ok(api.appApi.settings.get().docImportMaxBytes === 8 * MB, 'settings.get 返回 8 MB')

  const two = api.appApi.settings.save({ docImportMaxBytes: 2 * MB })
  ok(two.docImportMaxBytes === 2 * MB, '保存 2 MB 后返回 2 MB')
  ok(api.appApi.settings.get().docImportMaxBytes === 2 * MB, '重新读取仍是 2 MB')

  let bad = null
  try { api.appApi.settings.save({ docImportMaxBytes: 0 }) } catch (e) { bad = e }
  ok(bad !== null, '0 字节被拒绝')
  ok(/1 MB/.test(bad?.message ?? ''), '错误信息用 MB 文案说明范围', bad?.message?.slice(0, 40))

  head('③ 校验：改上限后主进程按同一配置执行')
  await api.appApi.project.create({ root: ROOT, name: 'A19 上限' })
  const smallPath = join(FILES, 'small.json')
  writeFileSync(smallPath, JSON.stringify({ episodes: [{ id: 'EP_A19_1', episode_number: 1 }] }), 'utf8')
  const bigPath = join(FILES, 'big.json')
  // 合法 JSON + 大量尾随空格：字节数 > 2 MB，但解析很快
  writeFileSync(bigPath, JSON.stringify({ episodes: [{ id: 'EP_A19_2', episode_number: 2 }] }) + ' '.repeat(2 * MB + 1024), 'utf8')

  const rep2 = await api.appApi.docImport.previewFiles({ root: ROOT, filePaths: [smallPath, bigPath] })
  const small2 = rep2.files.find((f) => f.fileName === 'small.json')
  const big2 = rep2.files.find((f) => f.fileName === 'big.json')
  ok(small2?.status === 'parsed', '小文件正常解析', small2?.status)
  ok(big2?.status === 'failed', '2 MB 上限下 2 MB+ 文件失败', big2?.status)
  ok(/2 MB/.test(big2?.message ?? ''), '失败信息显示当前上限 2 MB', big2?.message)

  const three = api.appApi.settings.save({ docImportMaxBytes: 3 * MB })
  ok(three.docImportMaxBytes === 3 * MB, '上限改为 3 MB')
  const rep3 = await api.appApi.docImport.previewFiles({ root: ROOT, filePaths: [bigPath] })
  const big3 = rep3.files.find((f) => f.fileName === 'big.json')
  ok(big3?.status === 'parsed', '同一文件在 3 MB 上限下可解析', big3?.status)

  head('④ 接线：两端同一份配置，不再各写 8 MB')
  const docPanel = read(join(SRC, 'DocPanel.tsx'))
  ok(/formatDocImportMaxBytes\(maxFileBytes\)/.test(docPanel), '界面显示当前上限（共享格式化）')
  ok(!/单个文件最大 \{8\}/.test(docPanel), '界面不再写死 {8} MB')
  ok(/settings\.get/.test(docPanel) && /docImportMaxBytes/.test(docPanel), '界面经 settings.get 读取上限')

  const general = read(join(SRC, 'GeneralSettings.tsx'))
  ok(/资料导入/.test(general) && /docImportMaxBytes/.test(general), '设置页有资料导入上限配置项')
  ok(/formatDocImportMaxBytes|DOC_IMPORT_MAX_BYTES/.test(general), '设置页复用共享常量/文案')

  const mainImport = read(join(APP, 'src', 'main', 'api', 'docImport.ts'))
  ok(!/const MAX_BYTES = 8 \* 1024 \* 1024/.test(mainImport), '主进程不再硬编码 8 MB')
  ok(/docImportMaxBytes\(\)/.test(mainImport), '主进程从系统设置取上限')
  ok(/mainDocImportApi\.tooLarge/.test(mainImport), '主进程超限错误信息接入 i18n')
  ok(read(join(SHARED, 'i18n', 'locales', 'zh-CN.json')).includes('文件超过 {{max}}，拒绝导入'),
    '中文超限文案保留在语言包')

  const contract = read(join(SHARED, 'ipc-contract.ts'))
  ok(/docImportMaxBytes: number/.test(contract) && /docImportMaxBytes\?: number/.test(contract),
    '契约含 view / patch 字段')
} finally {
  try { if (closeAllSessions) closeAllSessions() } catch { /* ignore */ }
  for (const d of [ROOT, DATA, FILES]) {
    try { rmSync(d, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— A-19 文件大小上限配置（默认 8MB、设置可改、两端同源、界面显示当前值）')
