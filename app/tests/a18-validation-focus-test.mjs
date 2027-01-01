#!/usr/bin/env node
/**
 * A-18 校验问题定位字段验收（UI-05 §10.5）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/a18-validation-focus-test.mjs
 *
 * 覆盖两条路径：
 *   ① 字段存在：点问题 → 命中字段差异行 → 返回该行下标（右侧滚动并高亮）
 *   ② 字段不存在：问题无 fieldPath / 字段不在本次差异里 → found=false（定位到条目顶部 + 提示）
 * 另查接线：data-field-path、doc-field-target、scrollTo、提示文案、样式。
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const SRC = join(APP, 'src', 'renderer', 'src')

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
const zh = JSON.parse(read(join(APP, 'src', 'shared', 'i18n', 'locales', 'zh-CN.json')))

const {
  normalizeFieldPath,
  resolveIssueField,
  issueScrollTop,
} = await import(pathToFileURL(join(SRC, 'validation-focus.ts')).href)

const FIELDS = [
  { path: 'name' },
  { path: 'appearance' },
  { path: 'scene_biz_id' },
]

head('① 字段存在：命中并给出高亮下标')
const hit = resolveIssueField(FIELDS, 'appearance')
ok(hit.found === true, '字段存在 → found=true')
ok(hit.index === 1, '命中第 2 行（下标 1）', String(hit.index))
ok(hit.fieldPath === 'appearance', '返回规范化字段路径')
ok(issueScrollTop(hit, 240) === 232, '滚到该字段上方（留 8px 余量）', String(issueScrollTop(hit, 240)))

const first = resolveIssueField(FIELDS, 'name')
ok(first.found === true && first.index === 0, '第一个字段也能命中')
const last = resolveIssueField(FIELDS, 'scene_biz_id')
ok(last.found === true && last.index === 2, '最后一个字段也能命中')

head('② 字段不存在：回条目顶部并提示')
const missing = resolveIssueField(FIELDS, 'not_in_diff')
ok(missing.found === false, '字段不在差异里 → found=false')
ok(missing.index === -1, '下标 = -1（不误高亮）')
ok(issueScrollTop(missing, 999) === 0, '定位到条目顶部（top=0）')

const noPath = resolveIssueField(FIELDS, '')
ok(noPath.found === false && noPath.index === -1, '问题没有 fieldPath（文件级）→ 不定位字段')
const undef = resolveIssueField(FIELDS, undefined)
ok(undef.found === false, 'fieldPath=undefined 也不炸')

const emptyFields = resolveIssueField([], 'name')
ok(emptyFields.found === false, '条目没有字段差异 → 回条目顶部')

head('③ 路径规范化：fields. 前缀 / 数组下标 / 大小写')
ok(normalizeFieldPath('  name  ') === 'name', '去空白')
ok(normalizeFieldPath('fields.name') === 'name', '去 fields. 前缀')
ok(normalizeFieldPath('appearance[0].hair') === 'appearance.hair', '去数组下标')
ok(resolveIssueField(FIELDS, 'APPEARANCE').found === true, '大小写不敏感兜底')
ok(resolveIssueField(FIELDS, 'fields.name').index === 0, 'fields.name 也能命中 name')

head('④ 接线：选中问题后滚动 + 高亮 + 提示')
const docPanel = read(join(SRC, 'DocPanel.tsx'))
ok(/resolveIssueField/.test(docPanel) && /issueScrollTop/.test(docPanel), '界面复用纯函数定位')
ok(/data-field-path=\{f\.path\}/.test(docPanel), '字段行带 data-field-path')
ok(/doc-field-target/.test(docPanel), '命中字段加高亮 class')
ok(/right\.scrollTo\(\{/.test(docPanel), '右侧详情滚动到对应字段')
ok(/t\('docs\.import\.noFieldDiff'\)/.test(docPanel)
  && zh.docs.import.noFieldDiff.includes('已定位到条目顶部'),
  '字段不存在时有明确提示（i18n key 已接线，中文文案保留在 zh-CN）')
ok(/checkRightRef/.test(docPanel), '右侧详情容器有 ref')

const css = read(join(SRC, 'doc-panel.css'))
ok(/\.doc-field\.doc-field-target/.test(css), '高亮样式存在')
ok(/\.doc-field-hint/.test(css), '提示文案样式存在')

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— A-18 校验问题定位字段（存在→滚动高亮；不存在→回顶提示）')
