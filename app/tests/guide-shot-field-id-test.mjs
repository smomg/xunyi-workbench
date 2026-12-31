#!/usr/bin/env node
/**
 * 规范包 v2.3.9 · 镜头 characters / props 字段写成名称而不是 ID（Python 实跑）。
 *
 *   - `props: 道具A`（保留 shot_prop 关系）→ W 指明字段值应为 TMP_PROP_ 形式 ID、当前含非 ID 内容；
 *   - `characters: 角色B` → 同理提示 TMP_CHARACTER_ 形式 ID；
 *   - 合法模板仍无此类 W。
 *
 * 不启动 Electron、不联网；临时文件建在系统临时目录，跑完删除。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sharedBaselineTemplateText, episodeTemplateText } from '../src/shared/guide-package.ts'
import { VALIDATE_PY } from '../src/shared/guide-validator.ts'

const out = mkdtempSync(join(tmpdir(), 'dsh-guide-field-id-'))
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

function run(name, files) {
  const dir = join(out, name)
  mkdirSync(dir, { recursive: true })
  const v = join(dir, 'validate.py')
  writeFileSync(v, VALIDATE_PY, 'utf8')
  const paths = files.map(([fileName, content]) => {
    const p = join(dir, fileName)
    writeFileSync(p, content, 'utf8')
    return p
  })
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
  }
}
const wlines = (r) => r.out.split('\n').filter((l) => l.startsWith('[W]')).join(' || ')

try {
  head('A 合法模板：字段全部为 ID → 无该类 W')
  const rOk = run('field-id-ok', [['baseline.md', baseTpl], ['episode1.md', epTpl]])
  ok(rOk.status === 0 && rOk.errors === 0 && rOk.warnings === 0
    && !rOk.out.includes('形式的 ID'),
  '模板原样 → 0E0W，字段值均按 ID 认可', `E=${rOk.errors} W=${rOk.warnings}`)

  head('B props 字段写名称（保留 shot_prop 关系）→ 指明应为 TMP_PROP_ 形式 ID')
  const epBadProps = epTpl.replace('props: TMP_PROP_001\n', 'props: 道具A\n')
  const rProps = run('field-props-name', [['baseline.md', baseTpl], ['episode1.md', epBadProps]])
  ok(rProps.out.includes('props 字段值应为 TMP_PROP_ 形式的 ID')
    && rProps.out.includes('当前含非 ID 内容：「道具A」')
    && rProps.out.includes('有 TMP_PROP_001 的出场关系')
    && !rProps.out.includes('有 TMP_PROP_001 的出场关系，但 characters / props 字段没写'),
  'props: 道具A → W 说清值应为 TMP_PROP_xxx（当前是名称），不再误写「字段没写」', `E=${rProps.errors} W=${rProps.warnings} | ${wlines(rProps).slice(0, 160)}`)

  head('C characters 字段写名称（保留 shot_character 关系）→ 指明应为 TMP_CHARACTER_ 形式 ID')
  const epBadChars = epTpl.replace('characters: TMP_CHARACTER_002\n', 'characters: 角色B\n')
  const rChars = run('field-chars-name', [['baseline.md', baseTpl], ['episode1.md', epBadChars]])
  ok(rChars.out.includes('characters 字段值应为 TMP_CHARACTER_ 形式的 ID')
    && rChars.out.includes('当前含非 ID 内容：「角色B」')
    && rChars.out.includes('有 TMP_CHARACTER_002 的出场关系'),
  'characters: 角色B → W 说清值应为 TMP_CHARACTER_xxx（当前是名称）', `E=${rChars.errors} W=${rChars.warnings} | ${wlines(rChars).slice(0, 160)}`)

  head('D ID 与名称混写 → 仍点出非 ID 内容')
  const epMixed = epTpl.replace('props: TMP_PROP_001\n', 'props: TMP_PROP_001、道具A\n')
  const rMixed = run('field-mixed-name', [['baseline.md', baseTpl], ['episode1.md', epMixed]])
  ok(rMixed.out.includes('props 字段已写 ID，但还含非 ID 内容：「道具A」')
    && rMixed.out.includes('请只保留 ID（ID 后的括号注释可保留）'),
  'props: TMP_PROP_001、道具A → 已写 ID 时文案改为「还含非 ID 内容，请只保留 ID」，不再说「名称不能代替 ID」', `E=${rMixed.errors} W=${rMixed.warnings} | ${wlines(rMixed).slice(0, 180)}`)

  head('E ID 后带括号注释 → 合法，不发 W（v2.3.7）')
  const epAnnot = epTpl.replace('props: TMP_PROP_001\n', 'props: TMP_PROP_001（示例注释）\n')
  const rAnnot = run('field-id-annotation', [['baseline.md', baseTpl], ['episode1.md', epAnnot]])
  ok(rAnnot.status === 0 && rAnnot.errors === 0 && rAnnot.warnings === 0
    && !rAnnot.out.includes('非 ID 内容') && !rAnnot.out.includes('括号注释可保留'),
  'props: TMP_PROP_001（示例注释）→ ID 已写、括号注释不算非 ID 内容，模板仍 0E0W', `status=${rAnnot.status} E=${rAnnot.errors} W=${rAnnot.warnings}`)

  head('F 4 层嵌套括号注释 → 循环剥离到稳定，不发 W（v2.3.8）')
  const epNested = epTpl.replace('props: TMP_PROP_001\n', 'props: TMP_PROP_001（a（b（c（d））））\n')
  const rNested = run('field-id-nested-comment', [['baseline.md', baseTpl], ['episode1.md', epNested]])
  ok(rNested.status === 0 && rNested.errors === 0 && rNested.warnings === 0
    && !rNested.out.includes('非 ID 内容'),
  'props: TMP_PROP_001（a（b（c（d））））→ 注释剥到稳定、模板仍 0E0W', `status=${rNested.status} E=${rNested.errors} W=${rNested.warnings}`)

  head('G 括号里只写名称、不写 ID → 按注释处理，仍报缺 ID（v2.3.8 文档口径）')
  const epNameOnly = epTpl.replace('props: TMP_PROP_001\n', 'props: （手机屏）\n')
  const rNameOnly = run('field-name-only-in-parens', [['baseline.md', baseTpl], ['episode1.md', epNameOnly]])
  ok(rNameOnly.out.includes('有 TMP_PROP_001 的出场关系，但 props 字段没写')
    && !rNameOnly.out.includes('非 ID 内容'),
  'props: （手机屏）→ 括号内容按注释处理（不报非 ID 内容），仍以「props 字段没写」指出缺 TMP_PROP_001 的 ID', `E=${rNameOnly.errors} W=${rNameOnly.warnings} | ${wlines(rNameOnly).slice(0, 160)}`)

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
