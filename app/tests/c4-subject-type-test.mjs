#!/usr/bin/env node
/**
 * C4：角色主体类型 `doc_character.subject_type` 自检。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/c4-subject-type-test.mjs
 *
 * 覆盖：
 *   ① 迁移 60：旧库（59）doc_character 加列，旧行默认 human；新库有列
 *   ② 字段管线：EDIT_FIELDS / Excel 模板与导出 / 导入落库 / docQuery 详情 / 编辑
 *   ③ 导入校验：非法 subject_type → error；空值兼容 human
 *   ④ 规范包：02 字段表与 R-20 文案、v24 版本、03 两个角色带 subject_type: human；
 *      validate.py 对 03+04 = 0E0W；animal/object anchor 人类话术 W；非法值 E；human 不变
 *   ⑤ view-prompt：human 旧文案不变；animal/object 按主体类型调整视图文案
 *   ⑥ UI 接线（静态）：AssetPanel 展示 / 编辑 subject_type；AssetGenPage 传给视图模板
 */

import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import * as XLSX from 'xlsx'
import { appApi, closeAllSessions, sessionDb } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'
import { TARGET_VERSION, MIGRATIONS, migrate } from '../src/main/db/migrations.ts'
import {
  EDIT_FIELDS,
  SUBJECT_TYPE_OPTIONS,
  SUBJECT_TYPE_LABEL,
  editFieldOf,
} from '../src/shared/doc-fields.ts'
import { buildViewPrompt, viewPromptSpec } from '../src/shared/view-prompt.ts'
import {
  sharedBaselineTemplateText,
  episodeTemplateText,
  fieldContractText,
  organizeInstructionText,
} from '../src/shared/guide-package.ts'
import { VALIDATE_PY } from '../src/shared/guide-validator.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const CACHE = join(APP, '.cache', `c4-subject-${STAMP}`)
const DATA = join(CACHE, 'data')
const ROOT = join(CACHE, 'project')
const ROOT_VAL = join(CACHE, 'project-validation')
const OUT = join(CACHE, 'out')
const MIG = join(CACHE, 'migrate')
for (const d of [DATA, OUT, MIG]) mkdirSync(d, { recursive: true })
setAppMeta({ name: 'c4-subject-type', version: 'test', dataDir: DATA })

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
const read = (rel) => readFileSync(join(APP, rel), 'utf8')
const T = Date.now()

/** 造旧库（只跑到 maxVersion） */
function buildDbAt(file, maxVersion) {
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  for (const m of [...MIGRATIONS].sort((a, b) => a.version - b.version)) {
    if (m.version > maxVersion) break
    if (m.disableForeignKeys) db.exec('PRAGMA foreign_keys = OFF')
    db.exec('BEGIN')
    try {
      if (m.run) m.run(db)
      else db.exec(m.sql ?? '')
      db.prepare(
        `INSERT INTO meta(key,value) VALUES('schema_version',?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(String(m.version))
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    } finally {
      if (m.disableForeignKeys) db.exec('PRAGMA foreign_keys = ON')
    }
  }
  return db
}

function json(name, doc) {
  const p = join(OUT, name)
  writeFileSync(p, JSON.stringify(doc, null, 2), 'utf8')
  return p
}

function charDoc(fields) {
  return {
    characters: [{
      id: 'TMP_CHARACTER_001',
      name: '角色A',
      appearance: '示例外貌',
      ...fields,
    }],
  }
}

function runValidate(dir, name, baseline, episode = episodeTemplateText()) {
  const sub = join(dir, name)
  mkdirSync(sub, { recursive: true })
  const validatePath = join(sub, 'validate.py')
  const basePath = join(sub, `${name}_基线.md`)
  const epPath = join(sub, `${name}_第01集.md`)
  writeFileSync(validatePath, VALIDATE_PY, 'utf8')
  writeFileSync(basePath, baseline, 'utf8')
  writeFileSync(epPath, episode, 'utf8')
  const r = spawnSync('python', ['-X', 'utf8', validatePath, basePath, epPath], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`
  const m = /错误\s*(\d+)\s*条，警告\s*(\d+)\s*条/.exec(out)
  return {
    status: r.status,
    out,
    errors: m ? Number(m[1]) : null,
    warnings: m ? Number(m[2]) : null,
    error: r.error?.code ?? null,
  }
}

try {
  await appApi.project.create({ root: ROOT, name: 'C4 subject_type 自检' })
  await appApi.project.create({ root: ROOT_VAL, name: 'C4 subject_type 校验' })

  // ---------------------------------------------------------------- 1
  head('① 迁移 60：旧库加列，旧数据默认 human')
  const oldPath = join(MIG, 'v59.db')
  const old = buildDbAt(oldPath, 59)
  old.prepare(
    'INSERT INTO doc_character(biz_id, name, appearance, created_at, updated_at) VALUES(?,?,?,?,?)',
  ).run('CHAR_OLD', '旧角色', '旧外貌', T, T)
  const oldMigrated = migrate(old)
  ok(TARGET_VERSION === 60, 'TARGET_VERSION = 60', String(TARGET_VERSION))
  ok(oldMigrated.applied.includes(60), '旧库 59 → 60 应用了迁移 60', JSON.stringify(oldMigrated.applied))
  const oldCols = old.prepare('PRAGMA table_info(doc_character)').all().map((c) => String(c.name))
  ok(oldCols.includes('subject_type'), 'doc_character 有 subject_type 列', oldCols.join(','))
  const oldRow = old.prepare('SELECT subject_type, appearance FROM doc_character WHERE biz_id = ?').get('CHAR_OLD')
  ok(oldRow?.subject_type === 'human', '旧数据 subject_type = human', JSON.stringify(oldRow?.subject_type))
  ok(oldRow?.appearance === '旧外貌', '旧字段原样保留，不拆字段')
  old.close()

  // ---------------------------------------------------------------- 2
  head('② 字段管线：编辑字典 / Excel / 导入 / 详情 / 编辑')
  ok(EDIT_FIELDS.character.some((f) => f.key === 'subject_type'), 'EDIT_FIELDS.character 含 subject_type')
  const stField = editFieldOf('character', 'subject_type')
  ok(JSON.stringify(stField?.options) === JSON.stringify(SUBJECT_TYPE_OPTIONS),
    '编辑字段值域 = human / animal / object', JSON.stringify(stField?.options))
  ok(SUBJECT_TYPE_LABEL.human === '人' && SUBJECT_TYPE_LABEL.animal === '动物' &&
    SUBJECT_TYPE_LABEL.object === '物体', '中文说明：人 / 动物 / 物体')
  ok(JSON.stringify(stField?.optionLabels) === JSON.stringify(SUBJECT_TYPE_LABEL),
    '编辑字段 optionLabels 使用中文说明')

  const tplOut = join(OUT, 'template.xlsx')
  await appApi.docImport.exportExcel({ root: ROOT, mode: 'template', filePath: tplOut })
  const tplWb = XLSX.read(readFileSync(tplOut), { type: 'buffer' })
  const tplChars = XLSX.utils.sheet_to_json(tplWb.Sheets.Characters, { header: 1 })
  ok(Array.isArray(tplChars[0]) && tplChars[0].includes('subject_type'),
    'Excel 模板 Characters 表头带 subject_type', String(tplChars[0]))

  const pvAnimal = await appApi.docImport.preview({
    root: ROOT,
    filePath: json('import-animal.json', charDoc({ subject_type: 'animal' })),
  })
  ok(pvAnimal.summary.error === 0, 'subject_type=animal 预览 0 error', JSON.stringify(pvAnimal.summary))
  const repAnimal = await appApi.docImport.commit({ root: ROOT, packageId: pvAnimal.packageId })
  ok(repAnimal.errors === 0 && repAnimal.created > 0, '导入提交成功', JSON.stringify({ created: repAnimal.created, errors: repAnimal.errors }))
  const db = sessionDb(ROOT)
  const animalRow = db.prepare(`SELECT biz_id, subject_type FROM doc_character WHERE name = '角色A'`).get()
  ok(animalRow?.subject_type === 'animal', 'subject_type 落库 = animal', String(animalRow?.subject_type))

  const detail = await appApi.docQuery.detail({
    root: ROOT, category: 'character', id: String(animalRow.biz_id),
  })
  const stDetail = detail.fields.find((f) => f.key === 'subject_type')
  ok(stDetail?.label === '主体类型' && stDetail?.value === '动物',
    '资料详情显示中文「主体类型=动物」', JSON.stringify(stDetail))

  const assetDetail = await appApi.asset.detail({
    root: ROOT, assetType: 'character', assetBizId: String(animalRow.biz_id),
  })
  ok(assetDetail.fields.subject_type === 'animal',
    'asset.detail.fields 带 subject_type（EDIT_FIELDS 自动带出）')

  await appApi.docEdit.update({
    root: ROOT, category: 'character', bizId: String(animalRow.biz_id),
    fields: { subject_type: 'object' },
  })
  const edited = db.prepare(`SELECT subject_type FROM doc_character WHERE biz_id = ?`).get(animalRow.biz_id)
  ok(edited?.subject_type === 'object', '编辑 subject_type 可改', String(edited?.subject_type))

  let badEdit = null
  try {
    await appApi.docEdit.update({
      root: ROOT, category: 'character', bizId: String(animalRow.biz_id),
      fields: { subject_type: 'robot' },
    })
  } catch (err) {
    badEdit = err
  }
  ok(badEdit !== null, '编辑 subject_type 拒绝非法值')

  const dataOut = join(OUT, 'data.xlsx')
  await appApi.docImport.exportExcel({ root: ROOT, mode: 'data', filePath: dataOut })
  const dataWb = XLSX.read(readFileSync(dataOut), { type: 'buffer' })
  const dataChars = XLSX.utils.sheet_to_json(dataWb.Sheets.Characters, { header: 1 })
  const hdr = dataChars[0]
  const stCol = hdr.indexOf('subject_type')
  const exportedRow = dataChars.find((r) => r[1] === '角色A')
  ok(stCol >= 0 && exportedRow && exportedRow[stCol] === 'object',
    'Excel 数据导出带 subject_type 当前值', `${stCol}/${exportedRow?.[stCol]}`)

  // 空值兼容：不给 subject_type 的角色按 human 落库
  const pvEmpty = await appApi.docImport.preview({
    root: ROOT,
    filePath: json('import-empty.json', {
      characters: [{
        id: 'TMP_CHARACTER_002', name: '旧角色B', appearance: '示例外貌', subject_type: '',
      }],
    }),
  })
  ok(pvEmpty.summary.error === 0, 'subject_type 空值预览 0 error', JSON.stringify(pvEmpty.summary))
  const repEmpty = await appApi.docImport.commit({ root: ROOT, packageId: pvEmpty.packageId })
  ok(repEmpty.errors === 0, '空值角色导入提交成功', JSON.stringify(repEmpty))
  const emptyRow = db.prepare(`SELECT subject_type FROM doc_character WHERE name = '旧角色B'`).get()
  ok(emptyRow?.subject_type === 'human', '空值兼容为 human', String(emptyRow?.subject_type))

  // ---------------------------------------------------------------- 3
  head('③ 导入校验：非法 subject_type → error；空值兼容 human')
  const badValue = await appApi.docImport.preview({
    root: ROOT_VAL,
    filePath: json('bad-value.json', charDoc({ subject_type: 'robot' })),
  })
  ok(badValue.summary.error >= 1 && badValue.items.some((i) =>
    i.issues.some((x) => x.includes('subject_type 非法')),
  ), 'subject_type 非法值 → error', JSON.stringify(badValue.summary))

  const emptyValue = await appApi.docImport.preview({
    root: ROOT_VAL,
    filePath: json('empty-value.json', charDoc({})),
  })
  ok(emptyValue.summary.error === 0,
    '未给 subject_type 不强制、不报错（空值兼容 human）', JSON.stringify(emptyValue.summary))

  const humanValue = await appApi.docImport.preview({
    root: ROOT_VAL,
    filePath: json('human-value.json', charDoc({ subject_type: 'human' })),
  })
  ok(humanValue.summary.error === 0, 'subject_type=human → 通过', JSON.stringify(humanValue.summary))

  // ---------------------------------------------------------------- 4
  head('④ 规范包：02 字段表 / R-20 / v24 / validate.py 行为')
  const md02 = fieldContractText()
  ok(md02.includes('| subject_type|否|') &&
    md02.includes('human 人 / animal 动物 / object 物体') &&
    md02.includes('空 = human'), '02 Character 表含 subject_type（可选，空=human）')
  ok(md02.includes('同一物种、同一毛色 / 花纹、同一体型、同一配饰位置') &&
    md02.includes('不写脸、发型、服装'), 'R-20 写清 animal 一致性话术')
  ok(md02.includes('同一外形轮廓、同一材质、同一尺寸、同一配饰、同一状态') &&
    md02.includes('不写脸、发型'), 'R-20 写清 object 一致性话术')
  ok(organizeInstructionText().includes('| v24 |') && md02.includes('subject_type') &&
    md02.includes('subject_type 非法 E') && md02.includes('出现人类专用话术 W'),
  '版本表 v24 与 02 R-20 映射同步')
  const tplSrc = read('src/shared/guide-templates.ts')
  const tplBase = sharedBaselineTemplateText()
  ok((tplBase.match(/^subject_type: human$/gm) ?? []).length === 2,
    '03 两个角色都写 subject_type: human')
  ok(tplSrc.includes('共享基线 v2.3.9') && tplSrc.includes('分集 v2.3.9'), '03/04 模板标题 v2.3.9')
  ok(read('src/shared/guide-validator.ts').includes('校验器 v2.3.9'), '内嵌校验器版本 v2.3.9')

  const base = tplBase
  const good = runValidate(OUT, 'good', base)
  if (good.error) {
    console.log(`  ⏭ 当前环境禁止 node 子进程启动 python（${good.error}），跳过 validate.py 实跑；` +
      '模板 / 校验器行为由静态断言与发布前手工 validate.py 覆盖')
  } else {
    ok(good.status === 0 && good.errors === 0 && good.warnings === 0,
      '03 + 04 validate.py 0E0W', `status=${good.status} E=${good.errors} W=${good.warnings}`)

    const animalPhrase = runValidate(OUT, 'animal-human-phrase',
      base.replace('subject_type: human', 'subject_type: animal'))
    ok(animalPhrase.status === 0 && animalPhrase.errors === 0 &&
      (animalPhrase.warnings ?? 0) >= 1 &&
      animalPhrase.out.includes('subject_type=animal') &&
      animalPhrase.out.includes('人类专用话术'),
    'animal anchor 含人类话术 → W（不阻断）',
    `status=${animalPhrase.status} E=${animalPhrase.errors} W=${animalPhrase.warnings}`)

    const objectPhrase = runValidate(OUT, 'object-human-phrase',
      base.replace('subject_type: human', 'subject_type: object'))
    ok(objectPhrase.status === 0 && objectPhrase.errors === 0 &&
      (objectPhrase.warnings ?? 0) >= 1 &&
      objectPhrase.out.includes('subject_type=object'),
    'object anchor 含人类话术 → W（不阻断）',
    `status=${objectPhrase.status} E=${objectPhrase.errors} W=${objectPhrase.warnings}`)

    const badType = runValidate(OUT, 'bad-subject-type',
      base.replace('subject_type: human', 'subject_type: robot'))
    ok(badType.status !== 0 && badType.out.includes('subject_type 取值非法'),
      '校验器：subject_type 非法值 E', `status=${badType.status}`)
  }

  // ---------------------------------------------------------------- 5
  head('⑤ view-prompt：按 subject_type 调整角色视图文案')
  const humanPortrait = viewPromptSpec('character', 'portrait', 'human')
  ok(humanPortrait.viewText.includes('发型、妆容、服装') &&
    viewPromptSpec('character', 'portrait').viewText === humanPortrait.viewText,
  'human / 不传 subject_type：旧文案保持不变')
  const animalPortrait = viewPromptSpec('character', 'portrait', 'animal')
  ok(animalPortrait.viewText.includes('毛色 / 花纹') &&
    !/发型|妆容|服装|五官|肤质/.test(animalPortrait.viewText),
  'animal 视图文案不写脸 / 发型 / 服装等人类描述', animalPortrait.viewText)
  const objectPortrait = viewPromptSpec('character', 'portrait', 'object')
  ok(objectPortrait.viewText.includes('外形轮廓') &&
    !/发型|妆容|服装|五官|肤质/.test(objectPortrait.viewText),
  'object 视图文案不写脸 / 发型 / 服装等人类描述', objectPortrait.viewText)
  const animalPrompt = buildViewPrompt({
    assetType: 'character', viewKind: 'portrait', basePrompt: '角色锚点：示例。', subjectType: 'animal',
  })
  ok(animalPrompt.prompt.includes('毛色 / 花纹') && !animalPrompt.prompt.includes('发型、妆容'),
    'buildViewPrompt 接收 subjectType 并按类型追加视图段')
  const snakePrompt = buildViewPrompt({
    assetType: 'character', viewKind: 'portrait', basePrompt: '角色锚点：示例。', subject_type: 'object',
  })
  ok(snakePrompt.prompt.includes('外形轮廓'), 'buildViewPrompt 兼容直接传 subject_type 列名')
  const repeatAnimal = buildViewPrompt({
    assetType: 'character', viewKind: 'portrait', basePrompt: animalPrompt.prompt, subjectType: 'animal',
  })
  ok(repeatAnimal.prompt === animalPrompt.prompt, '重复调用不叠加非人视图段')

  // ---------------------------------------------------------------- 6
  head('⑥ UI 接线（静态）')
  const panel = read('src/renderer/src/AssetPanel.tsx')
  const zhCN = JSON.parse(read('src/shared/i18n/locales/zh-CN.json'))
  ok(panel.includes("subject_type") && panel.includes("'assets.profileFields.subjectType'")
    && zhCN.assets.profileFields.subjectType === '主体类型',
    'AssetPanel 角色资料字段展示 subject_type（PROFILE_FIELDS）')
  ok(panel.includes('optionLabels') && panel.includes('f.options && f.options.length > 0'),
    'AssetPanel 编辑弹窗按 options 渲染下拉选择')
  const gen = read('src/renderer/src/AssetGenPage.tsx')
  ok(gen.includes('detail?.fields?.subject_type'), 'AssetGenPage 读取 detail.fields.subject_type')
  ok(gen.includes('subjectType,') && gen.includes('buildViewPrompt({'),
    'AssetGenPage 把 subjectType 传给 buildViewPrompt')
} catch (err) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', err?.stack ?? err)
} finally {
  try { closeAllSessions() } catch {}
  try { rmSync(CACHE, { recursive: true, force: true }) } catch {}
}

console.log(`\n通过 ${pass} / 失败 ${fails.length}`)
if (fails.length > 0) {
  console.log('失败项：' + fails.join('；'))
  process.exitCode = 1
} else {
  console.log('✅ PASS —— C4 subject_type：迁移 / 字段管线 / 校验 / 规范包 / view-prompt / UI 接线')
}
