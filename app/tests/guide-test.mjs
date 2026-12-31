#!/usr/bin/env node
/**
 * 资料中心「整理创作资料」自检（E14-A / E14-F / E14-B）
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON .cache/guide-test.mjs
 *
 * 覆盖：
 *   1) buildInstruction：8 种模式都非空，含范围 / 格式 / 13.2 分批规则
 *   2) 范围全选与子集文本；JSON 格式明确要求合法 JSON
 *   3) guide.projectAppendix：列出已有 ID，并附在指令末尾
 *   4) md / json / xlsx 模板可保存、可解析（xlsx 12 表）
 *   5) 字段说明 / ID 规则 / 文件命名文本非空且含关键条目
 *
 * 跑完删除测试工程与临时文件（.cache/guide-test-project、.cache/guide-out）。
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BATCH_RULE_TEXT,
  GUIDE_MODES,
  GUIDE_SCOPE_ORDER,
  buildInstruction,
} from '../src/shared/ai-instructions.ts'
import {
  fieldGuide,
  idRules,
  jsonTemplate,
  markdownTemplate,
  namingRules,
} from '../src/shared/doc-templates.ts'
import { buildExcelTemplate } from '../src/main/doc-import/excelExport.ts'
import {
  closeAllSessions,
  guideApi,
  projectApi,
  sessionDb,
} from '../src/main/api/index.ts'

const CACHE = fileURLToPath(new URL('.', import.meta.url))
const PROJ = join(CACHE, 'guide-test-project')
const OUT = join(CACHE, 'guide-out')
const requireFromApp = createRequire(new URL('../package.json', import.meta.url))
const XLSX = requireFromApp('xlsx')

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? `　${detail}` : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? `　${detail}` : '')) }
}
const head = (t) => console.log('\n' + t)

for (const d of [PROJ, OUT]) rmSync(d, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })

try {
  // ---------------------------------------------------------------- 1
  head('① buildInstruction：8 种模式')
  ok(GUIDE_MODES.length === 8, '共 8 类模式', String(GUIDE_MODES.length))
  for (const m of GUIDE_MODES) {
    const text = buildInstruction({ mode: m.id, scopes: GUIDE_SCOPE_ORDER, format: 'md' })
    ok(text.length > 1000, `${m.id} 非空`, `${text.length} 字`)
    ok(text.startsWith('【系统角色】') && text.includes('【指令结束】'), `${m.id} 含 E14-F 正文`)
    ok(text.includes('整理范围：全部资料（剧本、角色、场景、道具、分镜）'), `${m.id} 含范围`)
    ok(text.includes('输出格式：Markdown'), `${m.id} 含格式`)
    ok(text.includes('长剧本分批规则（E14-A 13.2）'), `${m.id} 含 13.2 分批规则`)
    ok(text.includes(`整理模式：${m.title}`), `${m.id} 含模式标题`, m.title)
    ok(m.requirements.length > 0, `${m.id} 有附加要求`, String(m.requirements.length))
  }
  ok(new Set(GUIDE_MODES.map((m) => m.id)).size === 8, '8 个模式 id 不重复')

  // ---------------------------------------------------------------- 2
  head('② 范围与格式')
  const all = buildInstruction({ mode: 'first_project', scopes: [...GUIDE_SCOPE_ORDER] })
  ok(all.includes('整理范围：全部资料（剧本、角色、场景、道具、分镜）'), '全选 = 全部资料')
  const sub = buildInstruction({ mode: 'first_project', scopes: ['script', 'prop'] })
  ok(sub.includes('整理范围：剧本、道具'), '子集文本正确', '剧本、道具')
  ok(!sub.includes('整理范围：全部资料'), '子集不写成全部')
  const unordered = buildInstruction({ mode: 'first_project', scopes: ['storyboard', 'character'] })
  ok(unordered.includes('整理范围：角色、分镜'), '范围按 E14-A 2.1 顺序输出', '角色、分镜')
  ok(all.includes('输出格式：Markdown'), '默认格式是 Markdown')
  const json = buildInstruction({ mode: 'format_output', scopes: [...GUIDE_SCOPE_ORDER], format: 'json' })
  ok(json.includes('输出格式：JSON'), 'JSON 模式写明格式')
  ok(json.includes('必须输出完整、合法的 JSON'), 'JSON 模式明确要求合法 JSON')
  ok(json.includes('不得输出无法解析的伪 JSON'), 'JSON 模式含伪 JSON 禁止')
  ok(!json.includes('输出格式：Markdown'), 'JSON 模式不出现 Markdown 格式行')

  // ---------------------------------------------------------------- 3
  head('③ projectAppendix：已有 ID 与附加位置')
  await projectApi.create({ root: PROJ, name: '整理指令自检工程' })
  const db = sessionDb(PROJ)
  const now = Date.now()
  db.prepare('INSERT INTO doc_character (biz_id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run('CHAR_001', '林晚', now, now)
  db.prepare('INSERT INTO doc_scene (biz_id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run('SCENE_001', '林晚家客厅', now, now)
  const ap = await guideApi.projectAppendix({ root: PROJ })
  ok(ap.entries.length === 2, '列出 2 条现有资料', String(ap.entries.length))
  ok(ap.entries.some((e) => e.objectId === 'CHAR_001' && e.objectName === '林晚'), '含 CHAR_001 / 林晚')
  ok(ap.entries.some((e) => e.objectId === 'SCENE_001' && e.status === 'active'), '含状态 active')
  ok(ap.text.includes('CHAR_001') && ap.text.includes('SCENE_001'), '索引文本含已有 ID')
  const withAp = buildInstruction({
    mode: 'incremental',
    scopes: ['character'],
    format: 'md',
    projectAppendix: ap.text,
  })
  ok(withAp.indexOf('CHAR_001') > withAp.indexOf('【指令结束】'), '索引附在指令结束之后')
  ok(withAp.endsWith(ap.text.trim()), '索引是最后一段')
  const noAp = buildInstruction({ mode: 'incremental', scopes: ['character'] })
  ok(!noAp.includes('【当前项目已存在对象与 ID 索引】'), '默认不附索引')

  // ---------------------------------------------------------------- 4
  head('④ 模板保存与解析')
  const mdPath = join(OUT, 'template.md')
  const jsonPath = join(OUT, 'template.json')
  const xlsxPath = join(OUT, 'template.xlsx')
  const mdSaved = await guideApi.saveTemplate({ root: PROJ, kind: 'md', filePath: mdPath })
  const jsonSaved = await guideApi.saveTemplate({ root: PROJ, kind: 'json', filePath: jsonPath })
  const xlsxSaved = await guideApi.saveTemplate({ root: PROJ, kind: 'xlsx', filePath: xlsxPath })
  ok(mdSaved.path === mdPath && jsonSaved.path === jsonPath && xlsxSaved.path === xlsxPath, '三种模板都已保存')

  const mdText = readFileSync(mdPath, 'utf8')
  ok(mdText === markdownTemplate(), 'md 模板内容与 markdownTemplate() 一致')
  ok(mdText.includes('# 标准资料 Markdown 模板'), 'md 含标题')
  ok(mdText.includes('## 推荐目录（E14-A 10.2）'), 'md 含 10.2 目录')
  ok(mdText.includes('## Markdown 解析规则（E14-A 10.3）'), 'md 含 10.3 解析规则')

  const jsonText = readFileSync(jsonPath, 'utf8')
  const parsed = JSON.parse(jsonText)
  ok(jsonText === jsonTemplate(), 'json 模板内容与 jsonTemplate() 一致')
  ok(Array.isArray(parsed.episodes) && Array.isArray(parsed.shots), 'JSON 合法且含数组根节点')
  ok('id_index' in parsed && 'provenance' in parsed && 'schema_version' in parsed, 'JSON 含 11.3 顶层键')

  const buf = readFileSync(xlsxPath)
  const wb = XLSX.read(buf, { type: 'buffer' })
  ok(buf.equals(buildExcelTemplate()), 'xlsx 模板内容与 buildExcelTemplate() 一致')
  ok(wb.SheetNames.length === 12, 'xlsx 共 12 张表', String(wb.SheetNames.length))
  ok(wb.SheetNames.includes('使用说明') && wb.SheetNames.includes('Project') && wb.SheetNames.includes('Relationships'), 'xlsx 含说明 / Project / Relationships')

  // ---------------------------------------------------------------- 5
  head('⑤ 字段说明 / ID 规则 / 文件命名')
  const fg = fieldGuide()
  const ids = idRules()
  const nr = namingRules()
  ok(fg.length > 1000, '字段说明非空', `${fg.length} 字`)
  ok(['project_id', 'character_id', 'scene_id', 'shot_id', 'prompt_id', 'owner_type'].every((k) => fg.includes(k)), '字段说明含关键字段')
  ok(['3.1 Project 项目', '3.5 Character 角色', '3.8 Shot 分镜'].every((k) => fg.includes(k)), '字段说明含九个对象分节')
  ok(ids.length > 500, 'ID 规则非空', `${ids.length} 字`)
  ok(['PROJECT_001', 'CHAR_001', 'EP001_SH001', 'ID_Index 至少记录'].every((k) => ids.includes(k)), 'ID 规则含推荐格式与 5.5')
  ok(nr.length > 200, '文件命名非空', `${nr.length} 字`)
  ok(['UTF-8', '.md', '.xlsx', '第一行固定为字段名称'].every((k) => nr.includes(k)), '文件命名含关键条目')
  ok(BATCH_RULE_TEXT.length > 0 && all.includes(BATCH_RULE_TEXT), 'BATCH_RULE_TEXT 出现在指令里')

  const bytes = [mdText.length, jsonText.length, buf.length]
  console.log(`\n模板字节：md=${bytes[0]} json=${bytes[1]} xlsx=${bytes[2]}`)
} catch (err) {
  fail++
  fails.push('脚本异常')
  console.error('\n❌ 脚本异常：', err)
} finally {
  try { closeAllSessions() } catch {}
  for (const d of [PROJ, OUT]) rmSync(d, { recursive: true, force: true })
}

console.log(`\n通过 ${pass} / 失败 ${fail}`)
if (fail > 0) {
  console.log('失败项：' + fails.join('；'))
  process.exitCode = 1
} else {
  console.log('✅ PASS —— 整理创作资料：指令、索引、模板、说明文本')
}
