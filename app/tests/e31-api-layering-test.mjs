#!/usr/bin/env node
/**
 * E-31 自检：Api 不横向互调。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/e31-api-layering-test.mjs
 *
 * 断言：
 *   · src/main/api/*.ts 之间只允许 import `./session.ts`（会话基础设施）与聚合器 `./index.ts`；
 *   · exportApi / mediaApi 的 openPath 走 `util/open-path.ts`，不再 import api/system；
 *   · openAbsolutePath 的参数校验 / 未注入 opener 的降级行为不变。
 */

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  OPEN_PATH_UNSUPPORTED,
  openAbsolutePath,
} from '../src/main/util/open-path.ts'

let pass = 0
const fails = []
function ok(cond, name, detail = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? '　' + detail : ''}`) }
  else { fails.push(name); console.log(`  ❌ ${name}${detail ? '　' + detail : ''}`) }
}
function head(t) { console.log(`\n${t}`) }

const APP = process.cwd()
const API_DIR = join(APP, 'src/main/api')
const read = (p) => readFileSync(p, 'utf8')

try {
  // ------------------------------------------------------------
  head('① api/*.ts 无横向 import（只允许 session / index）')
  const files = readdirSync(API_DIR).filter((f) => f.endsWith('.ts') && f !== 'index.ts')
  const offenders = []
  for (const file of files) {
    const src = read(join(API_DIR, file))
    for (const m of src.matchAll(/from\s+'(\.\/[A-Za-z0-9_.-]+\.ts)'/g)) {
      const target = m[1]
      if (target === './session.ts' || target === './index.ts') continue
      offenders.push(`${file} → ${target}`)
    }
  }
  ok(offenders.length === 0, '没有 api→api 横向依赖', offenders.join(' | '))

  // ------------------------------------------------------------
  head('② openPath 下沉到 util/open-path.ts')
  const util = read(join(APP, 'src/main/util/open-path.ts'))
  ok(/export\s+async\s+function\s+openAbsolutePath/.test(util), 'util/open-path.ts 导出 openAbsolutePath')
  ok(!/from\s+'(electron|\.\.\/api\/)/.test(util), 'util/open-path.ts 不依赖 electron / api 层')
  const exportApi = read(join(API_DIR, 'export.ts'))
  const mediaApi = read(join(API_DIR, 'media.ts'))
  const systemApi = read(join(API_DIR, 'system.ts'))
  for (const [file, src] of [['api/export.ts', exportApi], ['api/media.ts', mediaApi]]) {
    ok(src.includes('openAbsolutePath'), `${file} 使用 util/open-path`)
    ok(!/from\s+'\.\/system\.ts'/.test(src), `${file} 不再 import api/system.ts`)
  }
  ok(/openAbsolutePath/.test(systemApi), 'api/system.ts 也只转发 util/open-path')
  ok(!/from\s+'node:fs'|from\s+'electron'/.test(util), 'util/open-path.ts 不碰 fs / electron')

  // ------------------------------------------------------------
  head('③ openAbsolutePath 行为')
  const rel = await openAbsolutePath('relative/dir', async () => '')
  ok(rel.ok === false && /绝对路径/.test(rel.error ?? ''), '相对路径拒绝', JSON.stringify(rel))
  const empty = await openAbsolutePath('   ', async () => '')
  ok(empty.ok === false && /没有给/.test(empty.error ?? ''), '空路径拒绝', JSON.stringify(empty))
  const noOpener = await openAbsolutePath('D:\\tmp\\x', null)
  ok(noOpener.ok === false && noOpener.error === OPEN_PATH_UNSUPPORTED, '没注入 opener 明确降级', JSON.stringify(noOpener))
  const okay = await openAbsolutePath('D:\\tmp\\x', async () => '')
  ok(okay.ok === true, 'opener 返回空串 = 成功', JSON.stringify(okay))
  const failed = await openAbsolutePath('D:\\tmp\\x', async () => '权限不足')
  ok(failed.ok === false && failed.error === '权限不足', 'opener 返回错误串 = 失败', JSON.stringify(failed))
} catch (err) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', err)
}

console.log('\n' + (fails.length === 0 ? '✅ PASS' : '❌ FAIL') + ` —— 通过 ${pass} / 失败 ${fails.length}`)
if (fails.length > 0) {
  for (const f of fails) console.log('  - ' + f)
  process.exit(1)
}
