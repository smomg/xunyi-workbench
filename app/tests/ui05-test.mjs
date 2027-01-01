#!/usr/bin/env node
/**
 * UI-05 资料管理自检。
 * 运行：node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON .cache/ui05-test.mjs
 *
 * 覆盖 7 项：
 *   1 多文件 previewFiles（1 md + 1 json）→ 一个 package 含两文件、issues 分级
 *   2 原始文件复制到 imports/source-files/ 且 package 记录路径
 *   3 error 项不能提交；warning 确认后可提交
 *   4 重复 ID：skip / asNew（新 biz_id）/ apply（差异）
 *   5 doc_version：create / import / update 各生成版本；doc.versions 返回
 *   6 逻辑删除：列表不显示，版本与原始文件保留
 *   7 packageDetail 返回文件 / 摘要 / issues
 *
 * 只用 .cache 下的临时工程；跑完 closeAllSessions 并删除测试工程与导入副本。
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions, sessionDb } from '../src/main/api/index.ts'

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)
const q = (db, sql, ...a) => db.prepare(sql).get(...a)
const all = (db, sql, ...a) => db.prepare(sql).all(...a)

const TS = new Date().toISOString().replace(/[:.]/g, '-')
const BASE = join(process.cwd(), '.cache')
const ROOT = join(BASE, `ui05-main-${TS}`)
const ROOT_WARN = join(BASE, `ui05-warn-${TS}`)
const ROOT_DUP = join(BASE, `ui05-dup-${TS}`)
const roots = [ROOT, ROOT_WARN, ROOT_DUP]
const fixtures = join(BASE, `ui05-fixtures-${TS}`)

const mdText = `---
id: UI05_MD
operation: incremental
---

## Characters
### TMP_MD_CHAR_1
name: 林晚
identity: 侦探

### TMP_MD_CHAR_2
name: 周沉
appearance: 高瘦，黑风衣
`
const jsonDoc = {
  episodes: [{ id: 'TMP_J_EP_1', episode_number: 1, title: '第一集' }],
  scripts: [{ id: 'TMP_J_SCRIPT_1', episode_biz_id: 'TMP_J_EP_1', title: '第一集剧本', content: '林晚走上天台。' }],
  scenes: [{ id: 'TMP_J_SCENE_1', name: '天台', location_type: '室外', description: '夜里的旧水塔' }],
  props: [{ id: 'TMP_J_PROP_1', name: '旧钥匙', description: '铜制，磨损' }],
  shots: [{
    id: 'TMP_J_SHOT_1',
    episode_biz_id: 'TMP_J_EP_1',
    scene_biz_id: 'TMP_J_SCENE_1',
    shot_number: 1,
    shot_description: '林晚站在天台边',
    shot_size: '全景',
    camera_movement: '固定',
    characters: ['TMP_MD_CHAR_404'],
  }],
}

function writeFixture(name, content) {
  mkdirSync(fixtures, { recursive: true })
  const p = join(fixtures, name)
  writeFileSync(p, content, 'utf8')
  return p
}

try {
  head('准备工程')
  await appApi.project.create({ root: ROOT, name: 'UI-05 自检' })
  await appApi.project.create({ root: ROOT_WARN, name: 'UI-05 警告' })
  await appApi.project.create({ root: ROOT_DUP, name: 'UI-05 重复' })
  const db = sessionDb(ROOT)
  const mdPath = writeFixture('剧本资料.md', mdText)
  const jsonPath = writeFixture('标准资料包.json', JSON.stringify(jsonDoc, null, 2))
  ok(existsSync(mdPath) && existsSync(jsonPath), '测试资料文件已生成')

  head('① 多文件 previewFiles（md + json）')
  const p1 = await appApi.docImport.previewFiles({ root: ROOT, filePaths: [mdPath, jsonPath] })
  console.log('    summary = ' + JSON.stringify(p1.summary))
  ok(p1.files.length === 2, '一个 package 含 2 个文件', p1.files.map((f) => f.fileName).join(' / '))
  ok(p1.summary.create > 0, '有可创建条目', String(p1.summary.create))
  ok(p1.summary.error >= 1, '不存在的角色引用 → error', String(p1.summary.error))
  const levels = new Set(p1.issues.map((i) => i.level))
  ok(levels.has('error') && levels.has('warning') && levels.has('info'),
    'issues 分级包含 error / warning / info', [...levels].join(','))
  const warn = p1.issues.find((i) => i.level === 'warning')
  ok(warn && /外貌/.test(warn.message), '缺少外貌 → warning', warn?.message)
  ok(p1.issues.filter((i) => i.level === 'info').length >= 2, '每个文件一条 info 解析摘要',
    String(p1.issues.filter((i) => i.level === 'info').length))

  // UI-05 §9.2：检查结果按资料类型给出条目数，数值必须来自解析结果
  ok(p1.byType?.Script === 1, '按类型：剧本 1 份', String(p1.byType?.Script))
  ok(p1.byType?.Character === 2, '按类型：角色 2 条', String(p1.byType?.Character))
  ok(p1.byType?.Scene === 1, '按类型：场景 1 条', String(p1.byType?.Scene))
  ok(p1.byType?.Prop === 1, '按类型：道具 1 条', String(p1.byType?.Prop))
  ok(p1.byType?.Shot === 1, '按类型：分镜 1 条', String(p1.byType?.Shot))
  ok(Object.keys(p1.byType ?? {}).length >= 5, 'byType 覆盖本次解析的全部类型',
    Object.keys(p1.byType ?? {}).join(','))

  head('② 原始文件复制 + package 记录路径')
  const detail1 = await appApi.docImport.packageDetail({ root: ROOT, packageId: p1.packageId })
  ok(detail1.files.length === 2, 'packageDetail 文件数 = 2', String(detail1.files.length))
  const fileRows = all(db, `SELECT stored_rel_path, original_name, file_size FROM doc_import_package WHERE id = ?`, p1.packageId)
  ok(fileRows.length === 1 && /^imports\/source-files\//.test(String(fileRows[0].stored_rel_path)),
    'package 记录 stored_rel_path', String(fileRows[0]?.stored_rel_path))
  ok(String(fileRows[0]?.original_name) === '剧本资料.md', 'package 记录 original_name',
    String(fileRows[0]?.original_name))
  let copied = 0
  for (const f of detail1.files) {
    if (f.storedRelPath && existsSync(join(ROOT, ...f.storedRelPath.split('/')))) copied++
    ok(f.absPath === null || existsSync(f.absPath), `文件可定位：${f.fileName}`, f.absPath ?? '')
  }
  ok(copied === 2, '两个原始文件都在 imports/source-files/', String(copied))

  head('③ error 不能提交；warning 确认后可提交')
  const r1 = await appApi.docImport.commit({ root: ROOT, packageId: p1.packageId })
  console.log('    report = ' + JSON.stringify({ created: r1.created, errors: r1.errors, skipped: r1.skipped }))
  ok(r1.errors >= 1, '提交时 error 项被拦下', String(r1.errors))
  ok(Number(q(db, `SELECT COUNT(*) AS n FROM doc_relationship`).n) === 0,
    'error 关系没有落库')
  ok(Number(q(db, `SELECT COUNT(*) AS n FROM doc_character`).n) === 2, 'warning 的角色正常写入')

  const dbWarn = sessionDb(ROOT_WARN)
  const warnPath = writeFixture('只有警告.json', JSON.stringify({
    characters: [{ id: 'TMP_WARN_CHAR_1', name: '无外貌角色' }],
  }))
  const pWarn = await appApi.docImport.previewFiles({ root: ROOT_WARN, filePaths: [warnPath] })
  ok(pWarn.summary.error === 0 && pWarn.issues.some((i) => i.level === 'warning'),
    '只有 warning 的批次无 error', JSON.stringify(pWarn.summary))
  const rWarn = await appApi.docImport.commit({ root: ROOT_WARN, packageId: pWarn.packageId })
  ok(rWarn.created === 1, 'warning 确认后可以提交', String(rWarn.created))
  ok(Number(q(dbWarn, `SELECT COUNT(*) AS n FROM doc_character`).n) === 1, '角色确实落库')

  head('④ 重复 ID：skip / asNew / apply')
  const dbDup = sessionDb(ROOT_DUP)
  const dup1 = writeFixture('dup1.json', JSON.stringify({
    characters: [{ id: 'TMP_DUP_1', name: '角色A', identity: '甲', appearance: '高' }],
  }))
  const d1 = await appApi.docImport.previewFiles({ root: ROOT_DUP, filePaths: [dup1] })
  const rd1 = await appApi.docImport.commit({ root: ROOT_DUP, packageId: d1.packageId })
  ok(rd1.created === 1, '第一次导入 → create', String(rd1.created))
  const char1 = q(dbDup, `SELECT biz_id, identity FROM doc_character`)
  ok(char1?.biz_id === 'CHAR_001', '正式 ID = CHAR_001', String(char1?.biz_id))

  const dSkip = await appApi.docImport.previewFiles({ root: ROOT_DUP, filePaths: [dup1] })
  const skipItem = dSkip.items.find((i) => i.objectType === 'Character')
  ok(skipItem?.action === 'skip', '重复且内容相同 → skip', skipItem?.action)
  const rs = await appApi.docImport.commit({ root: ROOT_DUP, packageId: dSkip.packageId })
  ok(rs.skipped === 1 && rs.created === 0, 'skip 提交不新建', `skip=${rs.skipped}`)

  const dup2 = writeFixture('dup2.json', JSON.stringify({
    characters: [{ id: 'TMP_DUP_1', name: '角色A', identity: '乙', appearance: '高' }],
  }))
  const dUpdate = await appApi.docImport.previewFiles({ root: ROOT_DUP, filePaths: [dup2] })
  const updItem = dUpdate.items.find((i) => i.objectType === 'Character')
  ok(updItem?.action === 'update', '同 ID 内容变化 → update', updItem?.action)
  ok(updItem?.fields.some((f) => f.path === 'identity' && f.before === '甲' && f.after === '乙'),
    '差异展示 identity 甲 → 乙', JSON.stringify(updItem?.fields))
  await appApi.docImport.commit({
    root: ROOT_DUP,
    packageId: dUpdate.packageId,
    choices: [{ objectType: 'Character', objectId: 'TMP_DUP_1', action: 'apply' }],
  })
  ok(q(dbDup, `SELECT identity FROM doc_character WHERE biz_id = 'CHAR_001'`).identity === '乙',
    'apply → 覆盖为乙')

  const dup3 = writeFixture('dup3.json', JSON.stringify({
    characters: [{ id: 'TMP_DUP_1', name: '角色A', identity: '丙', appearance: '高' }],
  }))
  const dNew = await appApi.docImport.previewFiles({ root: ROOT_DUP, filePaths: [dup3] })
  await appApi.docImport.commit({
    root: ROOT_DUP,
    packageId: dNew.packageId,
    choices: [{ objectType: 'Character', objectId: 'TMP_DUP_1', action: 'asNew' }],
  })
  const chars = all(dbDup, `SELECT biz_id, identity FROM doc_character ORDER BY biz_id`)
  ok(chars.length === 2 && chars[1].biz_id === 'CHAR_002' && chars[1].identity === '丙',
    'asNew → 新 biz_id CHAR_002（丙）', JSON.stringify(chars))
  ok(chars[0].identity === '乙', 'asNew 不覆盖旧对象（CHAR_001 仍为乙）', String(chars[0].identity))

  head('⑤ doc_version：create / import / update + doc.versions')
  const created = await appApi.docEdit.create({
    root: ROOT_DUP,
    category: 'character',
    fields: { name: '手动角色', appearance: '普通' },
  })
  const vCreate = await appApi.docQuery.versions({ root: ROOT_DUP, category: 'character', bizId: created.bizId })
  ok(vCreate.length === 1 && vCreate[0].source === 'create', 'create 生成版本 1（create）',
    JSON.stringify(vCreate.map((v) => `${v.versionNo}:${v.source}`)))
  await appApi.docEdit.update({
    root: ROOT_DUP,
    category: 'character',
    bizId: created.bizId,
    fields: { identity: '改过的身份' },
  })
  const vEdit = await appApi.docQuery.versions({ root: ROOT_DUP, category: 'character', bizId: created.bizId })
  ok(vEdit.length === 2 && vEdit[0].versionNo === 2 && vEdit[0].source === 'edit',
    'update 生成版本 2（edit）', vEdit.map((v) => `${v.versionNo}:${v.source}`).join(','))
  const vImport = await appApi.docQuery.versions({ root: ROOT_DUP, category: 'character', bizId: 'CHAR_001' })
  ok(vImport.some((v) => v.source === 'import'), 'import 生成版本（import）',
    vImport.map((v) => `${v.versionNo}:${v.source}`).join(','))
  ok(vEdit.every((v) => v.versionNo > 0 && v.createdAt > 0 && v.summary.length >= 0 && v.sourceLabel),
    '版本含编号 / 时间 / 来源 / 摘要')
  // R-046 / UI-05 §13：版本历史要能看内容 —— doc.versions 返回快照
  ok(vEdit.every((v) => v.snapshot && typeof v.snapshot === 'object'),
    'doc.versions 返回快照内容 (snapshot_json)',
    JSON.stringify(vEdit.map((v) => Object.keys(v.snapshot ?? {}).length)))
  ok(vEdit[0]?.snapshot?.biz_id === created.bizId && vEdit[0]?.snapshot?.identity === '改过的身份',
    '最新版本快照 = 编辑后的整行',
    JSON.stringify(vEdit[0]?.snapshot ?? null).slice(0, 80))

  head('⑥ 逻辑删除：列表不显示，版本与原始文件保留')
  const centerBefore = await appApi.docQuery.center({ root: ROOT_DUP, category: 'character' })
  ok(centerBefore.rows.some((r) => r.id === 'CHAR_001'), '删除前列表有 CHAR_001')
  await appApi.docEdit.remove({ root: ROOT_DUP, category: 'character', bizId: 'CHAR_001' })
  const centerAfter = await appApi.docQuery.center({ root: ROOT_DUP, category: 'character' })
  ok(!centerAfter.rows.some((r) => r.id === 'CHAR_001'), '删除后列表不显示 CHAR_001')
  const delRow = q(dbDup, `SELECT deleted_at FROM doc_character WHERE biz_id = 'CHAR_001'`)
  ok(delRow && delRow.deleted_at !== null, '库里是逻辑删除（deleted_at 有值）', String(delRow?.deleted_at))
  const vAfterDelete = await appApi.docQuery.versions({ root: ROOT_DUP, category: 'character', bizId: 'CHAR_001' })
  // R-046：删除资料也留一条版本（与镜头删除一致），所以版本数 +1 而不是不变
  ok(vAfterDelete.length === vImport.length + 1, '删除写了一条版本（版本历史 +1）',
    `${vImport.length} → ${vAfterDelete.length}`)
  ok(vAfterDelete[0].versionNo === vImport[0].versionNo + 1 && /删除/.test(vAfterDelete[0].summary),
    '删除版本号继续 +1（不回收）且摘要写「删除」',
    `v${vImport[0].versionNo} → v${vAfterDelete[0].versionNo} · ${vAfterDelete[0].summary}`)
  ok(vAfterDelete[0].snapshot?.deleted_at !== null && vAfterDelete[0].snapshot?.deleted_at !== undefined,
    '删除版本快照保留了 deleted_at')
  const dupDetail = await appApi.docImport.packageDetail({ root: ROOT_DUP, packageId: d1.packageId })
  ok(dupDetail.files.every((f) => f.absPath && existsSync(f.absPath)), '原始文件保留在 imports/source-files/')

  head('⑦ packageDetail：文件 / 摘要 / issues')
  const detail7 = await appApi.docImport.packageDetail({ root: ROOT, packageId: p1.packageId })
  ok(detail7.files.length === 2, '文件列表', String(detail7.files.length))
  ok(Number(detail7.summary.total) > 0 && Number(detail7.summary.error) >= 1, '解析摘要',
    JSON.stringify(detail7.summary))
  ok(detail7.issues.length >= 3 && detail7.issues.some((i) => i.level === 'error'),
    'issues 列表含等级', String(detail7.issues.length))
  ok(detail7.objects.length > 0, '关联资料非空', String(detail7.objects.length))
  ok(existsSync(join(ROOT, ...detail7.files[0].storedRelPath.split('/'))), '原文件路径可定位')

  head('⑧ UI-05 界面契约（Esc / 18px 图标 / 响应式 / 编辑取消）')
  const panelPath = fileURLToPath(new URL('../src/renderer/src/DocPanel.tsx', import.meta.url))
  const cssPath = fileURLToPath(new URL('../src/renderer/src/doc-panel.css', import.meta.url))
  const panel = readFileSync(panelPath, 'utf8')
  const css = readFileSync(cssPath, 'utf8')
  const zh = JSON.parse(readFileSync(
    fileURLToPath(new URL('../src/shared/i18n/locales/zh-CN.json', import.meta.url)),
    'utf8',
  ))
  ok((panel.match(/document\.addEventListener\('keydown'/g) ?? []).length >= 2,
    '导入向导与导入记录都注册了 Esc 监听')
  ok(panel.includes("t('docs.import.discard.title')") && panel.includes('wizardDirty')
    && zh.docs.import.discard.title === '放弃本次导入？',
    '导入向导有未保存内容时先确认（放弃文案走 i18n）')
  ok(panel.includes('<Icon name={c.icon} size={18} />'),
    '分类项使用现有 Icon，尺寸 18×18')
  ok(panel.includes('preview.byType') && panel.includes('TYPE_COUNT_ORDER'),
    '检查结果按资料类型展示条目数')
  ok(css.includes('@media (max-width: 1359px)') && css.includes('clamp(200px, 17vw, 220px)'),
    '1180–1359 左栏可缩至 200')
  ok(css.includes('@media (min-width: 1600px)') && css.includes('var(--doc-detail-width, 360px)'),
    '≥1600 详情面板宽度由拖动 / 持久化决定（360–480 由规格夹取）')
  const editorStart = panel.indexOf("title={editor.mode === 'create'")
  const editorBlock = editorStart < 0 ? '' : panel.slice(editorStart, panel.indexOf('</Dialog>', editorStart))
  ok(editorBlock.includes('onClose={() => setEditor(null)}') &&
    !editorBlock.includes('onClose={() => void saveEditor()}'),
    '编辑弹窗 Esc/取消只丢草稿，不产生变更')
  // 确认门槛：冲突未逐条表态不得提交（防止 139 条冲突被静默跳过）
  ok(panel.includes('blockingConflicts') && panel.includes('gate.count > 0'),
    '确认导入按钮受 blockingConflicts 门槛控制')
  ok(!panel.includes("decisions[k] ?? 'keep'") && !panel.includes("next[k] = 'keep'"),
    '不再给 conflict / update / clear 预置 keep 默认决策')
  ok(panel.includes("t('docs.import.skipAll')") && panel.includes("t('docs.import.updateAll')")
    && zh.docs.import.skipAll === '全部跳过'
    && zh.docs.import.updateAll === '全部更新（仅更新或冲突项）',
    '确认页提供批量「全部跳过 / 全部更新」')
  ok(panel.includes('blockingConflicts(preview?.items ?? [], decisions)')
    && panel.includes("t('docs.import.gateBlocked', { count: gate.count })")
    && panel.includes('{gateText && (') && panel.includes('doc-gate')
    && /冲突未处理/.test(zh.docs.import.gateBlocked),
    '确认页顶部按 blockingConflicts 计数显示未处理冲突提示（走 i18n）')
  ok(panel.includes('statsOfReport')
    && ['create', 'update', 'skip', 'conflict', 'error']
      .every((k) => panel.includes(`t('docs.import.stats.${k}')`))
    && panel.includes("t('docs.import.missing.title', { count: missing })")
    && zh.docs.import.stats.conflict === '冲突未导入'
    && /有 \{\{count\}\} 条未导入/.test(zh.docs.import.missing.title),
    '结果区显示五项统计与「有 N 条未导入」')
  ok(panel.includes("t('docs.records.statsLine', { ...statsOfSummary(p.summary) })")
    && zh.docs.records.statsLine.includes('冲突未导入'),
    '导入历史行复用同一统计口径（统计值来自 statsOfSummary，文案来自 i18n）')

  head('⑨ 详情「相关提示词」接线（静态）')
  ok(panel.includes("window.api.query('doc.relatedPrompts'")
    && /RELATED_PROMPT_CATEGORIES/.test(panel),
    '角色 / 场景 / 道具详情查询 doc.relatedPrompts')
  ok(panel.includes("t('docs.detail.relatedPrompts')")
    && panel.includes("t('docs.detail.noRelatedPrompts')")
    && zh.docs.detail.relatedPrompts === '相关提示词'
    && zh.docs.detail.noRelatedPrompts === '暂无关联提示词',
    '详情显示「相关提示词」块，空时「暂无关联提示词」')
  ok(/relatedPrompts\.map/.test(panel) && /cutOneLine\(p\.content\)/.test(panel),
    '逐条列出提示词，内容前 40 字')
  ok(panel.includes('openPrompt') && panel.includes("setCategory('prompt')")
    && /setSelected\(\{ id: p\.bizId, category: 'prompt' \}\)/.test(panel),
    '点一条切到提示词分类并选中该条详情')
} catch (err) {
  fail++
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', err)
} finally {
  closeAllSessions()
  for (const r of roots) {
    try { rmSync(r, { recursive: true, force: true }) } catch { /* 已删 */ }
  }
  try { rmSync(fixtures, { recursive: true, force: true }) } catch { /* 已删 */ }
}

console.log('\n' + (fail === 0 ? '✅ PASS' : '❌ FAIL') + ` —— 通过 ${pass} / 失败 ${fail}`)
if (fail > 0) console.log('失败项：' + fails.join(' / '))
process.exitCode = fail === 0 ? 0 : 1
