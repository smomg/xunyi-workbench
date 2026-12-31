#!/usr/bin/env node
/**
 * 规范包示例泄漏检查（发布辅助，不进入 validate.py）。
 *
 * 通用规范包不能带某个在制项目的示例内容。validate.py 只查结构，
 * 这里把规范里的“示例值”与工程库里的文本字段做连续子串比对：
 * 连续重合 >= 10 个字就报告，退出码 1。
 *
 * 用法：
 *   node scripts/spec-leak-check.mjs --package <规范包目录> --project <工程根目录>
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const MIN_OVERLAP = 10
const args = process.argv.slice(2)
function arg(name) {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const packageArg = arg('--package')
const projectRoot = arg('--project')
if (!packageArg || !projectRoot) {
  console.error('需要 --package <规范包目录> 与 --project <工程根目录>')
  process.exit(2)
}
const packageDir = resolve(packageArg)
const dbPath = join(resolve(projectRoot), 'project.db')

/** 只提取示例/锚点值行，避免把纯规则条文拿去比对 */
function exampleLines() {
  const files = readdirSync(packageDir).filter((f) => /^0[23]_.*\.md$/.test(f)).sort()
  const out = []
  for (const file of files) {
    const lines = readFileSync(join(packageDir, file), 'utf8').split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim()
      if (!line) continue
      let value = ''
      if (file.startsWith('03_')) {
        // 只取具体示例字段；锚点 content 的通用一致性/机位话术不算内容泄漏
        if (/^content:/.test(line)) continue
        const m = /^(?:[a-z_]+|[\u4e00-\u9fa5 /]+)[：:]\s*(.+)$/.exec(line)
        if (!m) continue
        value = m[1].trim()
        if (value.startsWith('示例：') || value.startsWith('示例:')) value = value.replace(/^示例[：:]\s*/, '').trim()
        if (value.startsWith('示例，') || value.startsWith('示例,')) value = value.replace(/^示例[，,]\s*/, '').trim()
        if (!m[0].startsWith('visual_prompt') && !m[0].startsWith('clothing')
          && !m[0].startsWith('special_features') && !m[0].startsWith('fixed_elements')
          && !m[0].startsWith('visual_style') && !m[0].startsWith('lighting')
          && !/^[\u4e00-\u9fa5 /]+[：:]/.test(m[0])) continue
        if (/^示例|^<|^示例：|^示例:/.test(value)) continue
      } else {
        // 02 只取“例如/示例”的示例句
        if (!/例如|示例/.test(line)) continue
        const m = /(?:例如|示例)[：:，,]?\s*(.+)$/.exec(line)
        if (!m) continue
        value = m[1].trim()
        if (value.startsWith('示例')) continue
      }
      if (value.length >= MIN_OVERLAP && !value.includes('示例：') && !value.includes('示例:')) {
        // 通用 ID / 字段名 / 固定机位话术不是“项目内容”
        if (/TMP_[A-Z0-9_]+/.test(value)) continue
        if (/^asset_reference\b/.test(value)) continue
        if (value.includes('人眼高度，正面平视，标准广角，画面水平')) continue
        if (value.includes('参考机位：空镜') && value.length < 30) continue
        out.push({ file, line: i + 1, value })
      }
    }
  }
  return out
}

/** 读项目所有 doc_* 文本字段，跳过作业/文件元数据 */
function projectTexts() {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  const values = []
  try {
    const tables = db.prepare(
      "select name from sqlite_master where type='table' and name like 'doc_%' order by name",
    ).all().map((r) => String(r.name))
    for (const table of tables) {
      if (/^doc_(job|media_file|media_version|id_index|version|export|import|id_)/.test(table)) continue
      const cols = db.prepare(`pragma table_info("${table}")`).all().map((r) => String(r.name))
      if (cols.length === 0) continue
      const textCols = cols.filter((c) => !/^(id|created_at|updated_at|deleted_at)$/.test(c))
      if (textCols.length === 0) continue
      const sql = `select ${textCols.map((c) => `"${c}"`).join(', ')} from "${table}"`
      for (const row of db.prepare(sql).all()) {
        for (const c of textCols) {
          const v = row[c]
          if (typeof v === 'string' && v.length >= MIN_OVERLAP) values.push({ table, value: v })
        }
      }
    }
  } finally {
    db.close()
  }
  return values
}

const examples = exampleLines()
const project = projectTexts()

// 先建立示例的 10 字窗口 → 示例位置；再扫项目文本。
const grams = new Map()
for (const ex of examples) {
  for (let i = 0; i + MIN_OVERLAP <= ex.value.length; i++) {
    const g = ex.value.slice(i, i + MIN_OVERLAP)
    if (!grams.has(g)) grams.set(g, [])
    grams.get(g).push({ ...ex, at: i })
  }
}

let hits = 0
const seen = new Set()
for (const p of project) {
  const v = p.value
  for (let i = 0; i + MIN_OVERLAP <= v.length; i++) {
    const g = v.slice(i, i + MIN_OVERLAP)
    const list = grams.get(g)
    if (!list) continue
    for (const ex of list) {
      // 在示例里向左/右扩展最长重合，拿到可读证据
      let a = ex.at
      let b = i
      while (a > 0 && b > 0 && ex.value[a - 1] === v[b - 1]) { a--; b-- }
      let ea = ex.at + MIN_OVERLAP
      let eb = i + MIN_OVERLAP
      while (ea < ex.value.length && eb < v.length && ex.value[ea] === v[eb]) { ea++; eb++ }
      const len = ea - a
      const key = `${ex.file}:${ex.line}|${p.table}|${a}|${len}`
      if (seen.has(key)) continue
      seen.add(key)
      hits++
      console.log(`HIT ${len} 字 | ${ex.file}:${ex.line} | ${p.table} | ${ex.value.slice(a, ea)}`)
    }
  }
}
console.log(`\n示例 ${examples.length} 条，项目文本 ${project.length} 条，泄露命中 ${hits} 条（阈值 ${MIN_OVERLAP} 字）`)
if (hits > 0) process.exit(1)
