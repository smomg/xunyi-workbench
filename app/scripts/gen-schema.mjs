#!/usr/bin/env node
/**
 * 从根目录 `schema.sql` 生成 `src/main/db/sql/001-init.ts`。
 *
 * 为什么不用 vite 的 `?raw`：
 *   `?raw` 只有打包器认得，Node 直接 import 会报错 —— 而「主进程逻辑能被纯 Node 跑」
 *   是 web 测试台与无头自检的前提。内联成字符串后，Electron 与 Node 走同一条路。
 *
 *   node scripts/gen-schema.mjs
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = fileURLToPath(new URL('..', import.meta.url))
const SRC = join(APP, '..', 'schema.sql')
const OUT = join(APP, 'src', 'main', 'db', 'sql', '001-init.ts')

const sql = readFileSync(SRC, 'utf8')
if (sql.includes('${')) {
  console.error('schema.sql 里出现了 ${，不能安全内联')
  process.exit(1)
}

const banner = [
  '// ⚠ 生成文件，请勿手改。',
  '// 源：仓库根目录 schema.sql',
  '// 生成：node scripts/gen-schema.mjs',
  '',
].join('\n')

const body = `export const SQL_001_INIT = ${JSON.stringify(sql)}\n`
writeFileSync(OUT, banner + body, 'utf8')

console.log('已生成 ' + OUT)
console.log('  ' + Math.round(sql.length / 1024) + ' KB · ' + sql.split('\n').length + ' 行')
