#!/usr/bin/env node
/**
 * E14-D《雨夜来信》基准示例包三格式一致性自检。
 *
 * 分别导入 examples/E14-D 下 Markdown / JSON / Excel，断言：
 *   - 普通业务对象 15、关系 4、Issue 1；
 *   - 三种格式解析出的对象集合、字段、关系、Issue 完全一致；
 *   - 多行剧本、aliases 空数组、临时 ID 引用、Issue 五字段不丢失。
 *
 * 运行：node .cache/e14d-test.mjs
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseExcel } from '../src/main/doc-import/excel.ts'
import { parseJson } from '../src/main/doc-import/json.ts'
import { parseMarkdown } from '../src/main/doc-import/markdown.ts'
import { objectsOf } from '../src/main/doc-import/types.ts'

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const DIR = join(ROOT, 'examples', 'E14-D')

const BUSINESS_TYPES = [
  'Project', 'Episode', 'Script', 'Character', 'Scene',
  'Prop', 'SceneOccurrence', 'Shot', 'Prompt',
]
const ALL_PROVIDED = [
  'project', 'episodes', 'scripts', 'characters', 'scenes', 'props',
  'scene_occurrences', 'shots', 'prompts', 'relationships', 'issues',
]

const SCRIPT_CONTENT = [
  '场景一：林晚家客厅，夜，雨声不断。',
  '林晚推门进入客厅，将湿漉漉的外套放在椅背上。',
  '她发现桌上放着一个旧信封。',
  '',
  '场景二：母亲旧居，回忆。',
  '林晚打开信封，读到母亲留下的文字，神情逐渐发生变化。',
].join('\n')

const sortedFields = (fields) => Object.fromEntries(
  Object.keys(fields).sort().map((k) => [k, fields[k]]),
)

/** 业务对象签名：ID + 全部字段（字段名排序，避免 JSON 键序影响） */
function objectSig(type, obj) {
  return { type, id: obj.id, fields: sortedFields(obj.fields) }
}

/** 关系签名：E14-D 规定关系没有业务 ID，按五字段比较 */
function relationSig(obj) {
  const f = obj.fields
  return [
    f.relation_kind ?? '', f.source_biz_id ?? '', f.target_biz_id ?? '',
    f.relation_type ?? '', f.description ?? '',
  ].join('|')
}

/** Issue 签名：E14-D 规定 Issue 没有业务 ID，按五个业务字段比较 */
function issueSig(obj) {
  const f = obj.fields
  return [
    f.object_type ?? '', f.object_biz_id ?? '', f.field_path ?? '',
    f.description ?? '', f.reason ?? '',
  ].join('|')
}

function signature(doc) {
  const objects = []
  for (const type of BUSINESS_TYPES) {
    for (const obj of objectsOf(doc, type)) objects.push(objectSig(type, obj))
  }
  objects.sort((a, b) => (a.type + a.id).localeCompare(b.type + b.id))
  const relations = doc.relationships.map(relationSig).sort()
  const issues = doc.issues.map(issueSig).sort()
  return JSON.stringify({ objects, relations, issues })
}

function countBusiness(doc) {
  return BUSINESS_TYPES.reduce((n, type) => n + objectsOf(doc, type).length, 0)
}

function load(format) {
  const file = join(DIR, `雨夜来信.${format}`)
  if (format === 'json') return parseJson(readFileSync(file, 'utf8'))
  if (format === 'md') return parseMarkdown(readFileSync(file, 'utf8'))
  return parseExcel(readFileSync(file))
}

const docs = {}
try {
  head('E14-D 三格式导入')
  for (const format of ['json', 'md', 'xlsx']) {
    docs[format] = load(format)
    ok(docs[format].errors.length === 0, `${format} 解析无结构错误`,
      docs[format].errors.map((e) => e.message).join('；'))
  }

  head('E14-D 基准计数')
  for (const [format, doc] of Object.entries(docs)) {
    ok(countBusiness(doc) === 15, `${format} 业务对象 15`, `实际 ${countBusiness(doc)}`)
    ok(doc.relationships.length === 4, `${format} 关系 4`, `实际 ${doc.relationships.length}`)
    ok(doc.issues.length === 1, `${format} Issue 1`, `实际 ${doc.issues.length}`)
  }

  head('E14-D 三格式一致')
  const base = signature(docs.json)
  ok(signature(docs.md) === base, 'Markdown 与 JSON 一致')
  ok(signature(docs.xlsx) === base, 'Excel 与 JSON 一致')
  for (const format of ['json', 'md', 'xlsx']) {
    ok(ALL_PROVIDED.every((k) => docs[format].provided[k] === true),
      `${format} 11 个数据根节点均已提供`)
  }

  head('E14-D 特别检查项')
  for (const [format, doc] of Object.entries(docs)) {
    const scripts = objectsOf(doc, 'Script')
    ok(scripts.length === 1 && scripts[0].fields.content === SCRIPT_CONTENT,
      `${format} 多行 Script.content 完整还原`)
    const chars = objectsOf(doc, 'Character')
    ok(chars.length === 2 &&
      JSON.stringify(chars[0].fields.aliases) === '["小晚"]' &&
      JSON.stringify(chars[1].fields.aliases) === '[]',
      `${format} aliases 非空/空数组保留`)
    const prompts = objectsOf(doc, 'Prompt')
    ok(prompts.length === 3 &&
      prompts.some((p) => p.fields.owner_type === 'character') &&
      prompts.some((p) => p.fields.owner_type === 'scene') &&
      prompts.some((p) => p.fields.owner_type === 'shot'),
      `${format} 三种 Prompt owner_type`)
    const issue = doc.issues[0].fields
    ok(issue.object_type === 'Scene' && issue.object_biz_id === 'TMP_SCENE_002' &&
      issue.field_path === 'visual_description' && !!issue.reason && !!issue.description,
      `${format} Issue 五字段与临时 ID 引用`)
    ok(doc.relationships.some((r) => r.fields.relation_kind === 'character_relation' &&
      r.fields.source_biz_id === 'TMP_CHARACTER_001' &&
      r.fields.target_biz_id === 'TMP_CHARACTER_002'),
      `${format} 母女关系指向临时 ID`)
  }
} catch (err) {
  fail++
  console.log('  ❌ 未捕获异常：' + (err && err.stack ? err.stack : err))
}

console.log(`\n结果：通过 ${pass}，失败 ${fail}`)
if (fail > 0) {
  console.log('失败项：' + fails.join('、'))
  process.exitCode = 1
}
