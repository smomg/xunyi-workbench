#!/usr/bin/env node
/**
 * 规范包 v2.3.9 · 校验器入参健壮性（Python 实跑）。
 *
 *   - Y1 空文件（0 字节）：报 E「文件没有可识别对象（空文件或结构损坏）」，不再 0E 放行；混在合法文件里同样报 E
 *   - Y2 同一文件路径重复传入（含 ./ 归一后相同）：按一次处理，只报 1 条 W，不再产生成串「重复定义」E
 *   - 不同目录下同名的两个文件不是同一路径，不去重
 *
 * 不启动 Electron、不联网；临时文件建在系统临时目录，跑完删除。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { sharedBaselineTemplateText, episodeTemplateText } from '../src/shared/guide-package.ts'
import { VALIDATE_PY } from '../src/shared/guide-validator.ts'

const out = mkdtempSync(join(tmpdir(), 'dsh-guide-robust-'))
const baseTpl = sharedBaselineTemplateText()
const epTpl = episodeTemplateText()
let pass = 0
const fails = []

function ok(cond, name, detail = '') {
  if (cond) {
    pass += 1
    console.log(`  ✅ ${name}${detail ? '　' + detail : ''}`)
  } else {
    fails.push(name)
    console.log(`  ❌ ${name}${detail ? '　' + detail : ''}`)
  }
}
const head = (t) => console.log(`\n${t}`)

function run(name, files, pathsOf) {
  const dir = join(out, name)
  mkdirSync(dir, { recursive: true })
  const v = join(dir, 'validate.py')
  writeFileSync(v, VALIDATE_PY, 'utf8')
  const written = {}
  for (const [fileName, content] of files) {
    const p = join(dir, fileName)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, content, 'utf8')
    written[fileName] = p
  }
  const paths = pathsOf(written, dir)
  const r = spawnSync('python', ['-X', 'utf8', v, ...paths], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`
  const m = /错误\s*(\d+)\s*条，警告\s*(\d+)\s*条/.exec(text)
  return {
    status: r.status,
    out: text,
    errors: m ? Number(m[1]) : null,
    warnings: m ? Number(m[2]) : null,
    dir,
  }
}
const files = [
  ['baseline.md', baseTpl],
  ['episode1.md', epTpl],
]
const both = (w) => [w['baseline.md'], w['episode1.md']]

try {
  head('A 空文件单独传入 → 报 E，不再 0E 放行')
  const rEmptyOnly = run('empty-only', [['empty.md', '']], (w) => [w['empty.md']])
  ok(rEmptyOnly.status === 1 && (rEmptyOnly.errors ?? 0) >= 1
    && rEmptyOnly.out.includes('[E]') && rEmptyOnly.out.includes('文件没有可识别对象（空文件或结构损坏）'),
  '空文件 → E「文件没有可识别对象（空文件或结构损坏）」', `status=${rEmptyOnly.status} E=${rEmptyOnly.errors} W=${rEmptyOnly.warnings}`)

  head('B 空文件混在合法模板中 → 仍报 E')
  const rEmptyMixed = run('empty-mixed', [...files, ['empty.md', '']], (w) => [...both(w), w['empty.md']])
  ok(rEmptyMixed.status === 1 && (rEmptyMixed.errors ?? 0) >= 1
    && rEmptyMixed.out.includes('empty.md：文件没有可识别对象（空文件或结构损坏）'),
  '合法基线 + 分集 + 空文件 → 空文件单独报 E，不掩盖', `status=${rEmptyMixed.status} E=${rEmptyMixed.errors} W=${rEmptyMixed.warnings}`)

  head('C 同一路径传两次 → 按一次处理、只报 1 条 W，不刷重复定义 E')
  const rDup = run('duplicate-same-path', files, (w) => [w['baseline.md'], w['episode1.md'], w['episode1.md']])
  ok(rDup.status === 0 && rDup.errors === 0 && rDup.warnings === 1
    && rDup.out.includes('同一文件被传入多次，已按一次处理')
    && !rDup.out.includes('重复定义'),
  '同一路径重复 → 0E、仅 1 条 W，无「重复定义」E', `status=${rDup.status} E=${rDup.errors} W=${rDup.warnings}` + (rDup.warnings === 1 ? '' : ' W详解=' + rDup.out.split('\n').filter((l) => l.startsWith('[W]')).join(' || ')))

  head('D ./ 归一后同一路径 → 同样去重')
  const rDupNorm = run('duplicate-normalized', files, (w, dir) => [
    w['baseline.md'], w['episode1.md'], join(dir, '.', 'episode1.md'),
  ])
  ok(rDupNorm.status === 0 && rDupNorm.errors === 0 && rDupNorm.warnings === 1
    && rDupNorm.out.includes('同一文件被传入多次，已按一次处理')
    && !rDupNorm.out.includes('重复定义'),
  'episode1.md 与 episode1.md（经 ./ 变体）→ 视为同一文件去重', `status=${rDupNorm.status} E=${rDupNorm.errors} W=${rDupNorm.warnings}`)

  head('E 不同目录下同名文件 → 不是同一路径，不去重')
  const rSameName = run('same-name-different-dirs', [
    ['baseline.md', baseTpl],
    ['episode1.md', epTpl],
    ['d1/episode1.md', epTpl],
    ['d2/episode1.md', epTpl],
  ], (w) => [w['baseline.md'], w['episode1.md'], w['d1/episode1.md'], w['d2/episode1.md']])
  ok(!rSameName.out.includes('同一文件被传入多次') && (rSameName.errors ?? 0) > 0,
  '三个不同目录的 episode1.md 不被误去重（重名定义照常报 E）', `status=${rSameName.status} E=${rSameName.errors} W=${rSameName.warnings}`)

  console.log('')
  console.log(`通过 ${pass} / 失败 ${fails.length}`)
  if (fails.length > 0) process.exit(1)
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
  process.exit(1)
} finally {
  try { rmSync(out, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
}
