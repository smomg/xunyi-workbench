#!/usr/bin/env node
/**
 * 项目设置自检：project.info 返回项目资料字段，保存整体视觉定位后能重新读取。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/project-info-style-test.mjs
 *
 * 覆盖：
 *   1) 新工程还没有 doc_project_info → projectBizId / visualStyle / description 为 null
 *   2) 导入模板后 project.info 带出 PROJECT_001 / visual_style / description
 *   3) 走 doc.update（category='project'，带 expectedUpdatedAt）保存 visual_style + description
 *   4) 重新读取 project.info 得到新值
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions } from '../src/main/api/index.ts'
import { sharedBaselineTemplateText } from '../src/shared/guide-package.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const TS = Date.now()
const OUT = join(APP, '.cache', `project-info-style-${TS}`)
const ROOT = join(OUT, 'project')

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? `　${detail}` : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? `　${detail}` : '')) }
}
const head = (t) => console.log('\n' + t)

rmSync(OUT, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })

try {
  head('① 新工程：没有项目资料')
  await appApi.project.create({ root: ROOT, name: '项目设置自检' })
  const empty = await appApi.project.info({ root: ROOT })
  ok(empty.projectBizId === null, 'projectBizId = null', String(empty.projectBizId))
  ok(empty.visualStyle === null, 'visualStyle = null', String(empty.visualStyle))
  ok(empty.description === null, 'description = null', String(empty.description))

  head('② 导入模板后：project.info 带出项目资料字段')
  const tplPath = join(OUT, '03_模板_共享基线.md')
  writeFileSync(tplPath, sharedBaselineTemplateText(), 'utf8')
  const pv = await appApi.docImport.preview({ root: ROOT, filePath: tplPath })
  ok(pv.summary.error === 0, '模板预览无 error', `error=${pv.summary.error}`)
  const rep = await appApi.docImport.commit({ root: ROOT, packageId: pv.packageId })
  ok(rep.errors === 0, '模板提交无 error', `errors=${rep.errors}`)

  const info = await appApi.project.info({ root: ROOT })
  ok(info.projectBizId === 'PROJECT_001', 'projectBizId = PROJECT_001', String(info.projectBizId))
  ok(String(info.visualStyle ?? '').length > 0, 'visualStyle 有值', String(info.visualStyle))
  ok(String(info.description ?? '').length > 0, '模板带 description', String(info.description))

  const detail = await appApi.docQuery.detail({
    root: ROOT, category: 'project', id: info.projectBizId,
  })
  const styleField = detail.fields.find((f) => f.key === 'visual_style')
  ok(styleField?.label === '视觉风格' && String(styleField.value).length > 0,
    'doc.detail 能读到视觉风格', String(styleField?.value ?? '').slice(0, 12))
  ok(detail.updatedAt > 0, 'doc.detail 带 updatedAt（冲突保护用）', String(detail.updatedAt))

  head('③ 保存 visual_style / description（doc.update + expectedUpdatedAt）')
  const newStyle = '写实冷调，青灰主色，低饱和，柔和侧光'
  const newDesc = '雨夜天台的相遇与旧信'
  await appApi.docEdit.update({
    root: ROOT,
    category: 'project',
    bizId: info.projectBizId,
    fields: { visual_style: newStyle, description: newDesc },
    expectedUpdatedAt: detail.updatedAt,
  })
  const after = await appApi.project.info({ root: ROOT })
  ok(after.visualStyle === newStyle, 'project.info 重新读取 visualStyle = 新值', String(after.visualStyle))
  ok(after.description === newDesc, 'project.info 重新读取 description = 新值', String(after.description))
  ok(after.projectBizId === 'PROJECT_001', 'projectBizId 不变', String(after.projectBizId))
} catch (e) {
  fail++
  fails.push('脚本异常')
  console.error('\n❌ 脚本异常：', e)
} finally {
  try { closeAllSessions() } catch { /* ignore */ }
  rmSync(OUT, { recursive: true, force: true })
}

console.log(`\n通过 ${pass} / 失败 ${fail}`)
if (fail > 0) {
  console.log('失败项：' + fails.join('；'))
  process.exitCode = 1
} else {
  console.log('✅ PASS —— 项目设置：project.info 字段与整体视觉定位保存')
}
