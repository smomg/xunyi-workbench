#!/usr/bin/env node
/**
 * U15-09：全局搜索范围收紧为项目 / 任务 / 素材。
 * 静态断言：后端不再读资料表/镜头号，分组与跳转也不再包含 doc / shot。
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')
let passed = 0
let failed = 0
function ok(cond, name) {
  if (cond) { passed++; console.log(`  ✅ ${name}`) }
  else { failed++; console.log(`  ❌ ${name}`) }
}

const global = read('src/main/search/global.ts')
ok(!global.includes('DOC_TABLES') && !global.includes('shotNumberFrom') &&
  !global.includes('doc_script') && !global.includes('doc_shot'),
  '后端不再搜索资料名 / 镜头号')
ok(global.includes('listMediaLibrary') && global.includes('listTaskCenter'),
  '后端保留素材 / 任务搜索')

const logic = read('src/renderer/src/ui/global-search-logic.ts')
ok(logic.includes("['project', 'media', 'task']") &&
  !logic.includes("doc: '资料'") && !logic.includes("shot: '镜头'"),
  '搜索分组只剩项目 / 素材 / 任务')

const shell = read('src/renderer/src/Shell.tsx')
ok(!shell.includes("item.type === 'doc'") && !shell.includes("item.type === 'shot'"),
  '搜索结果跳转不再处理资料 / 镜头')

const contract = read('src/shared/ipc-contract.ts')
ok(contract.includes("GlobalSearchHitType = 'project' | 'media' | 'task'"),
  '搜索命中类型同步收窄')

console.log(`\n通过 ${passed} / 失败 ${failed}`)
if (failed > 0) process.exit(1)
