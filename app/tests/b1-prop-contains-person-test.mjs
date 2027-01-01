#!/usr/bin/env node
/**
 * B1 方案 A：道具画面人物显式声明 `doc_prop.contains_person` 自检。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/b1-prop-contains-person-test.mjs
 *
 * 覆盖：
 *   ① 迁移 59：旧库（58）doc_prop 加列，旧行空串；新库有列
 *   ② 字段管线：导入 / Excel 模板与导出 / docQuery 详情 / docEdit 编辑 / asset.detail
 *   ③ 导入校验：值域、character 缺引用 E、none 有引用 E、unnamed 无引用通过、
 *      none 无引用通过、空值仍走旧照片类规则
 *   ④ 规范包：02 Prop 表 / R-31 文案 / v16 版本 / 校验器 v16；
 *      validate.py 对 03+04 = 0E0W；character 缺引用 E、none 有引用 E、
 *      unnamed 无引用通过、空值 PHOTO_CATS 兜底
 *   ⑤ view-prompt：contains_person 判定 hasReference / hasUnknownPerson
 *   ⑥ UI 接线（静态）：AssetGenPage 显式声明优先 + 旧 notes 兜底 + 缺引用提示；
 *      AssetPanel 展示 / 选择编辑
 */

import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import * as XLSX from 'xlsx'
import { appApi, closeAllSessions, sessionDb } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'
import { TARGET_VERSION, MIGRATIONS, currentVersion, migrate } from '../src/main/db/migrations.ts'
import { EDIT_FIELDS, CONTAINS_PERSON_OPTIONS, editFieldOf } from '../src/shared/doc-fields.ts'
import { buildViewPrompt, propPersonFlags } from '../src/shared/view-prompt.ts'
import { sharedBaselineTemplateText, episodeTemplateText } from '../src/shared/guide-package.ts'
import { VALIDATE_PY } from '../src/shared/guide-validator.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const CACHE = join(APP, '.cache', `b1-prop-${STAMP}`)
const DATA = join(CACHE, 'data')
const ROOT = join(CACHE, 'project')
const ROOT_VAL = join(CACHE, 'project-validation')
const OUT = join(CACHE, 'out')
const MIG = join(CACHE, 'migrate')
for (const d of [DATA, OUT, MIG]) mkdirSync(d, { recursive: true })
setAppMeta({ name: 'b1-prop-contains-person', version: 'test', dataDir: DATA })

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
/** 产品中文文案已迁入语言包；源码只检查 i18n key，中文值单独核对。 */
const zhCN = JSON.parse(read('src/shared/i18n/locales/zh-CN.json'))
const tr = (key) => key.split('.').reduce((obj, part) => (obj == null ? undefined : obj[part]), zhCN)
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

function baseDoc(over = {}) {
  return {
    characters: [{ id: 'TMP_CHARACTER_001', name: '角色A', appearance: '短发' }],
    props: [{
      id: 'TMP_PROP_001', name: '旧照片', category: '照片',
      description: '一张旧照片', contains_person: 'character',
    }],
    asset_references: [{
      relation_kind: 'asset_reference',
      source_biz_id: 'TMP_PROP_001',
      target_biz_id: 'TMP_CHARACTER_001',
      relation_type: 'face',
      description: '照片里是角色A',
    }],
    ...over,
  }
}

function withProp(fields, over = {}) {
  return baseDoc({
    props: [{ id: 'TMP_PROP_001', name: '旧照片', category: '照片', description: '一张旧照片', ...fields }],
    ...over,
  })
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
  await appApi.project.create({ root: ROOT, name: 'B1 contains_person 自检' })
  await appApi.project.create({ root: ROOT_VAL, name: 'B1 contains_person 校验' })

  // ---------------------------------------------------------------- 1
  head('① 迁移 59：旧库加列，旧数据空串')
  const oldPath = join(MIG, 'v58.db')
  const old = buildDbAt(oldPath, 58)
  old.prepare(
    'INSERT INTO doc_prop(biz_id, name, category, description, notes, created_at, updated_at) VALUES(?,?,?,?,?,?,?)',
  ).run('PROP_OLD', '旧照片', '照片', '旧数据', '旧备注', T, T)
  const oldMigrated = migrate(old)
  ok(TARGET_VERSION === 60, 'TARGET_VERSION = 60', String(TARGET_VERSION))
  ok(oldMigrated.applied.includes(59), '旧库 58 → 59 应用了迁移 59', JSON.stringify(oldMigrated.applied))
  const oldCols = old.prepare('PRAGMA table_info(doc_prop)').all().map((c) => String(c.name))
  ok(oldCols.includes('contains_person'), 'doc_prop 有 contains_person 列', oldCols.join(','))
  const oldRow = old.prepare('SELECT contains_person, notes, category FROM doc_prop WHERE biz_id = ?').get('PROP_OLD')
  ok(oldRow?.contains_person === '', '旧数据 contains_person = 空串', JSON.stringify(oldRow?.contains_person))
  ok(oldRow?.notes === '旧备注' && oldRow?.category === '照片', '旧字段原样保留，不拆字段')
  old.close()

  // ---------------------------------------------------------------- 2
  head('② 字段管线：导入 / 导出 / 详情 / 编辑')
  ok(EDIT_FIELDS.prop.some((f) => f.key === 'contains_person'), 'EDIT_FIELDS.prop 含 contains_person')
  const cpField = editFieldOf('prop', 'contains_person')
  ok(JSON.stringify(cpField?.options) === JSON.stringify(CONTAINS_PERSON_OPTIONS),
    '编辑字段值域 = none / unnamed / character', JSON.stringify(cpField?.options))
  ok(cpField?.optionLabels?.none === '无人' && cpField?.optionLabels?.unnamed === '无名人物' &&
    cpField?.optionLabels?.character === '已建角色', '中文说明：无人 / 无名人物 / 已建角色')

  const tplOut = join(OUT, 'template.xlsx')
  await appApi.docImport.exportExcel({ root: ROOT, mode: 'template', filePath: tplOut })
  const tplWb = XLSX.read(readFileSync(tplOut), { type: 'buffer' })
  const tplProps = XLSX.utils.sheet_to_json(tplWb.Sheets.Props, { header: 1 })
  ok(Array.isArray(tplProps[0]) && tplProps[0].includes('contains_person'),
    'Excel 模板 Props 表头带 contains_person', String(tplProps[0]))

  const pv = await appApi.docImport.preview({
    root: ROOT,
    filePath: json('import-character.json', baseDoc()),
  })
  ok(pv.summary.error === 0, 'character + asset_reference 预览 0 error', JSON.stringify(pv.summary))
  const rep = await appApi.docImport.commit({ root: ROOT, packageId: pv.packageId })
  ok(rep.errors === 0 && rep.created > 0, '导入提交成功', JSON.stringify({ created: rep.created, errors: rep.errors }))

  const db = sessionDb(ROOT)
  const propRow = db.prepare(`SELECT biz_id, contains_person FROM doc_prop WHERE name = '旧照片'`).get()
  ok(propRow?.contains_person === 'character', 'contains_person 落库 = character', String(propRow?.contains_person))

  const assetDetail = await appApi.asset.detail({
    root: ROOT, assetType: 'prop', assetBizId: String(propRow.biz_id),
  })
  ok(assetDetail.fields.contains_person === 'character', 'asset.detail.fields 带 contains_person（EDIT_FIELDS 自动带出）')

  const detail = await appApi.docQuery.detail({
    root: ROOT, category: 'prop', id: String(propRow.biz_id),
  })
  const cpDetail = detail.fields.find((f) => f.key === 'contains_person')
  ok(cpDetail?.label === '画面人物' && cpDetail?.value === '已建角色',
    '资料详情显示中文「画面人物=已建角色」', JSON.stringify(cpDetail))

  await appApi.docEdit.update({
    root: ROOT, category: 'prop', bizId: String(propRow.biz_id),
    fields: { contains_person: 'unnamed' },
  })
  const edited = db.prepare(`SELECT contains_person FROM doc_prop WHERE biz_id = ?`).get(propRow.biz_id)
  ok(edited?.contains_person === 'unnamed', '编辑 contains_person 可改', String(edited?.contains_person))
  let badEdit = null
  try {
    await appApi.docEdit.update({
      root: ROOT, category: 'prop', bizId: String(propRow.biz_id),
      fields: { contains_person: 'robot' },
    })
  } catch (err) {
    badEdit = err
  }
  ok(badEdit !== null, '编辑 contains_person 拒绝非法值')

  const dataOut = join(OUT, 'data.xlsx')
  await appApi.docImport.exportExcel({ root: ROOT, mode: 'data', filePath: dataOut })
  const dataWb = XLSX.read(readFileSync(dataOut), { type: 'buffer' })
  const dataProps = XLSX.utils.sheet_to_json(dataWb.Sheets.Props, { header: 1 })
  const hdr = dataProps[0]
  const cpCol = hdr.indexOf('contains_person')
  const exportedRow = dataProps.find((r) => r[1] === '旧照片')
  ok(cpCol >= 0 && exportedRow && exportedRow[cpCol] === 'unnamed',
    'Excel 数据导出带 contains_person 当前值', `${cpCol}/${exportedRow?.[cpCol]}`)

  // ---------------------------------------------------------------- 3
  head('③ 导入校验：值域 / character / none / unnamed / 空值旧规则')
  const refOnly = [{ relation_kind: 'asset_reference', source_biz_id: 'TMP_PROP_001', target_biz_id: 'TMP_CHARACTER_001', relation_type: 'face', description: '引用角色A' }]
  const noRef = { asset_references: [] }

  const charMissing = await appApi.docImport.preview({
    root: ROOT_VAL,
    filePath: json('char-missing.json', withProp({ contains_person: 'character' }, noRef)),
  })
  ok(charMissing.summary.error >= 1 && charMissing.items.some((i) =>
    i.issues.some((x) => x.includes('contains_person=character') && x.includes('asset_reference'))),
  'character 无 asset_reference → error', JSON.stringify(charMissing.summary))

  const noneWithRef = await appApi.docImport.preview({
    root: ROOT_VAL,
    filePath: json('none-with-ref.json', withProp({ contains_person: 'none' }, { asset_references: refOnly })),
  })
  ok(noneWithRef.summary.error >= 1 && noneWithRef.items.some((i) =>
    i.issues.some((x) => x.includes('contains_person=none') && x.includes('asset_reference'))),
  'none 有 asset_reference → error', JSON.stringify(noneWithRef.summary))

  const noneNoRef = await appApi.docImport.preview({
    root: ROOT_VAL,
    filePath: json('none-no-ref.json', withProp({ contains_person: 'none' }, noRef)),
  })
  ok(noneNoRef.summary.error === 0, 'none 无 asset_reference → 通过', JSON.stringify(noneNoRef.summary))

  const unnamedNoRef = await appApi.docImport.preview({
    root: ROOT_VAL,
    filePath: json('unnamed-no-ref.json', withProp({ contains_person: 'unnamed' }, noRef)),
  })
  ok(unnamedNoRef.summary.error === 0,
    'unnamed 无 asset_reference → 通过（显式声明优先于照片类名称兜底）', JSON.stringify(unnamedNoRef.summary))

  const badValue = await appApi.docImport.preview({
    root: ROOT_VAL,
    filePath: json('bad-value.json', withProp({ contains_person: 'robot' }, refOnly)),
  })
  ok(badValue.summary.error >= 1 && badValue.items.some((i) =>
    i.issues.some((x) => x.includes('contains_person 非法'))),
  'contains_person 非法值 → error', JSON.stringify(badValue.summary))

  const oldEmptyMissing = await appApi.docImport.preview({
    root: ROOT_VAL,
    filePath: json('old-empty-missing.json', baseDoc({
      props: [{ id: 'TMP_PROP_001', name: '旧照片', category: '照片', description: '一张旧照片' }],
      asset_references: [],
    })),
  })
  ok(oldEmptyMissing.summary.error >= 1 && oldEmptyMissing.items.some((i) =>
    i.issues.some((x) => x.includes('照片类道具必须建 asset_reference'))),
  '空 contains_person 的旧照片类道具无引用/无 notes → 旧逻辑 error', JSON.stringify(oldEmptyMissing.summary))

  const oldEmptyNoPerson = await appApi.docImport.preview({
    root: ROOT_VAL,
    filePath: json('old-empty-no-person.json', baseDoc({
      props: [{ id: 'TMP_PROP_001', name: '旧照片', category: '照片', description: '一张旧照片', notes: '画面内无人物' }],
      asset_references: [],
    })),
  })
  ok(oldEmptyNoPerson.summary.error === 0, '空值 + notes「画面内无人物」→ 旧逻辑通过', JSON.stringify(oldEmptyNoPerson.summary))

  const oldEmptyUnknown = await appApi.docImport.preview({
    root: ROOT_VAL,
    filePath: json('old-empty-unknown.json', baseDoc({
      props: [{
        id: 'TMP_PROP_001', name: '旧照片', category: '照片', description: '一张旧照片',
        notes: '画面内人物为无名者，无角色锚点',
      }],
      asset_references: [],
    })),
  })
  ok(oldEmptyUnknown.summary.error === 0,
    '空值 + notes「画面内人物为无名者，无角色锚点」→ 旧逻辑通过', JSON.stringify(oldEmptyUnknown.summary))

  // ---------------------------------------------------------------- 4
  head('④ 规范包：v16 文案 + validate.py 行为')
  const md02 = read('src/shared/guide-package.ts')
  ok(md02.includes('| v16 |') && md02.includes('contains_person'), '02 版本表有 v16、契约含 contains_person')
  ok(md02.includes('contains_person 显式声明优先'), 'R-31 映射文案：显式声明优先')
  ok(md02.includes("contains_person 为空（旧数据 / 旧包）时按旧规则"), 'R-31 文案：空值按旧规则')
  ok(read('src/shared/guide-validator.ts').includes('校验器 v2.3.9'), '内嵌校验器版本 v2.3.9')
  ok(read('src/shared/guide-templates.ts').includes('共享基线 v2.3.9') &&
    read('src/shared/guide-templates.ts').includes('分集 v2.3.9'), '03/04 模板标题 v2.3.9')
  ok(read('src/shared/guide-templates.ts').includes('contains_person: none') &&
    read('src/shared/guide-templates.ts').includes('contains_person: character'),
  '03 模板两个道具分别声明 none / character')

  const base = sharedBaselineTemplateText()
  const good = runValidate(OUT, 'good', base)
  if (good.error) {
    console.log(`  ⏭ 当前环境禁止 node 子进程启动 python（${good.error}），跳过 validate.py 实跑；` +
      '模板 / 校验器行为由静态断言与发布前手工 validate.py 覆盖')
  } else {
    ok(good.status === 0 && good.errors === 0 && good.warnings === 0,
      '03 + 04 validate.py 0E0W', `status=${good.status} E=${good.errors} W=${good.warnings}`)

    const charMissingPy = runValidate(OUT, 'char-missing', base.replace('contains_person: none', 'contains_person: character'))
    ok(charMissingPy.status !== 0 && charMissingPy.out.includes('contains_person=character 但缺 asset_reference'),
      '校验器：character 缺引用 E', `status=${charMissingPy.status}`)

    const noneWithRefPy = runValidate(OUT, 'none-with-ref', base.replace('contains_person: character', 'contains_person: none'))
    ok(noneWithRefPy.status !== 0 && noneWithRefPy.out.includes('contains_person=none 但存在 asset_reference'),
      '校验器：none 有引用 E', `status=${noneWithRefPy.status}`)

    // 删关系块时同步删 ID Index 行，否则校验器会多报一条「ID Index 多列不存在对象」W（夹具漂移）
    const removeRel = (s) => s
      .replace(/\n### TMP_REL_002\n[\s\S]*?(?=\n## Issues)/, '\n')
      .replace(/\n\| Relationship \| TMP_REL_002 \| 道具B→角色A（face） \| 基线 \|/, '')
    const unnamedPy = runValidate(OUT, 'unnamed-no-ref',
      removeRel(base.replace('contains_person: character', 'contains_person: unnamed')))
    ok(unnamedPy.status === 0 && unnamedPy.errors === 0 && unnamedPy.warnings === 0,
      '校验器：unnamed 无引用通过（0E0W）', `status=${unnamedPy.status} E=${unnamedPy.errors} W=${unnamedPy.warnings}`)

    const noCp = removeRel(base
      .replace('contains_person: none\n', '')
      .replace('contains_person: character\n', ''))
    const oldPy = runValidate(OUT, 'old-empty-fallback', noCp)
    ok(oldPy.status !== 0 && oldPy.out.includes('照片/屏显类道具缺 asset_reference'),
      '校验器：空值保留 PHOTO_CATS 名称兜底 E', `status=${oldPy.status}`)

    const oldMarkedPy = runValidate(OUT, 'old-empty-marked',
      noCp.replace('照片里的人物为角色A本人，见 TMP_REL_002', '画面内人物为无名者，无角色锚点'))
    ok(oldMarkedPy.status === 0 && oldMarkedPy.errors === 0 && oldMarkedPy.warnings === 0,
      '校验器：空值 + 旧 notes 无名者标记通过（0E0W）',
      `status=${oldMarkedPy.status} E=${oldMarkedPy.errors} W=${oldMarkedPy.warnings}`)
  }

  // ---------------------------------------------------------------- 5
  head('⑤ view-prompt：contains_person 判定')
  const propBase = '道具锚点：<视觉定位串>；道具A。核心特征：外形 / 轮廓：长方形；光线：柔光；不出现人物。'
  const byUnnamed = buildViewPrompt({
    assetType: 'prop', viewKind: 'hero', basePrompt: propBase, containsPerson: 'unnamed',
  })
  ok(byUnnamed.prompt.includes('画面中人物为无名者') && byUnnamed.prompt.includes('无角色锚点') &&
    !byUnnamed.prompt.includes('不出现人物'),
  'contains_person=unnamed → 无名人物描述，去掉旧「不出现人物」')
  const byCharacter = buildViewPrompt({
    assetType: 'prop', viewKind: 'hero', basePrompt: propBase, containsPerson: 'character',
  })
  ok(byCharacter.prompt.includes('画面中出现引用角色') && !byCharacter.prompt.includes('不出现人物'),
    'contains_person=character → 引用角色描述')
  const byNone = buildViewPrompt({
    assetType: 'prop', viewKind: 'hero', basePrompt: propBase,
    containsPerson: 'none', hasReference: true, hasUnknownPerson: true,
  })
  ok(byNone.prompt.includes('画面元素限于该道具') && !byNone.prompt.includes('无名者') &&
    !byNone.prompt.includes('引用角色'),
  'contains_person=none 优先，不显示自动人物')
  const legacy = propPersonFlags({ hasUnknownPerson: true })
  ok(legacy.hasUnknownPerson === true && legacy.hasReference === false,
    '空值回退旧 hasUnknownPerson / hasReference 标记')
  const snake = propPersonFlags({ contains_person: 'unnamed' })
  ok(snake.hasUnknownPerson === true && snake.hasReference === false,
    '兼容直接传 contains_person 列名')

  // ---------------------------------------------------------------- 6
  head('⑥ UI 接线（静态）')
  const gen = read('src/renderer/src/AssetGenPage.tsx')
  ok(gen.includes('detail?.fields?.contains_person'), 'AssetGenPage 优先读 detail.fields.contains_person')
  ok(gen.includes("containsPerson === 'unnamed'") && gen.includes("containsPerson === 'character'"),
    'AssetGenPage 识别 unnamed / character')
  ok(gen.includes('画面内人物为无名者'), 'AssetGenPage 旧 notes 标记兜底仍在')
  ok(gen.includes("containsPerson === 'character'") &&
    gen.includes('autoReferenceRows.length === 0') &&
    gen.includes("t('assetGen.right.propMissingRefAria')") &&
    gen.includes("t('assetGen.right.propMissingRefNote')") &&
    String(tr('assetGen.right.propMissingRefNote')).includes('contains_person=character') &&
    String(tr('assetGen.right.propMissingRefNote')).includes('asset_reference'),
  'AssetGenPage：character 但无 references 时显示缺失提示')
  ok(gen.includes('containsPerson === \'none\''), 'AssetGenPage：none 不当作有人物')

  const panel = read('src/renderer/src/AssetPanel.tsx')
  ok(panel.includes("{ key: 'contains_person', labelKey: 'assets.profileFields.containsPerson' }")
    && tr('assets.profileFields.containsPerson') === '画面人物',
    'AssetPanel 展示 contains_person 当前值（PROFILE_FIELDS）')
  ok(panel.includes('f.options && f.options.length > 0') && panel.includes('optionLabels'),
    'AssetPanel 编辑弹窗按 options 渲染选择入口（允许改）')
  ok(panel.includes('def?.optionLabels?.[rawText]'), 'AssetPanel 当前值显示中文标签')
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
  console.log('✅ PASS —— B1 contains_person：迁移 / 字段管线 / 校验 / 规范包 / view-prompt / UI 接线')
}
