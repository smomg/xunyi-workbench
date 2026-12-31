#!/usr/bin/env node
/**
 * 资产变体关系（asset_variant）端到端自检（规范包 v2.3.9）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/asset-variant-test.mjs
 *
 * 覆盖：
 *   A. 解析：Markdown Relationships / JSON asset_variants 根数组 / Excel
 *      Relationships 的 relation_kind 列。
 *   B. 导入校验：prop / character / scene 正例；跨类型、自引用、多本体、
 *      环、链过长、非法 relation_type、缺失目标进预览 error。
 *   C. 导入落库：3 个对象链（2 条边）可提交；关系方向 变体 → 直接本体。
 *   D. 领域只读：取直接本体、反查直接变体、解析链（含环 / 截断保护）。
 *   E. 完整性审计：孤儿 source / target 与跨类型 asset_variant 被报告。
 *
 * 不启动 Electron、不联网；工程建在 `.cache/asset-variant-*`，跑完删除。
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as XLSX from 'xlsx'
import { appApi, closeAllSessions, sessionDb } from '../src/main/api/index.ts'
import { parseJson } from '../src/main/doc-import/json.ts'
import { parseMarkdown } from '../src/main/doc-import/markdown.ts'
import { parseExcel } from '../src/main/doc-import/excel.ts'
import {
  ASSET_VARIANT_KIND,
  ASSET_VARIANT_MAX_OBJECTS,
  ASSET_VARIANT_RELATION_TYPE,
  getAssetVariantBase,
  listAssetVariantsOfBase,
  resolveAssetVariantChain,
} from '../src/main/project/asset-variants.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const OUT = join(APP, '.cache', `asset-variant-${STAMP}`)
const ROOT = join(OUT, 'project')
mkdirSync(OUT, { recursive: true })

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

function writeJson(name, data) {
  const p = join(OUT, name)
  writeFileSync(p, JSON.stringify(data, null, 2), 'utf8')
  return p
}

function relationOf(doc, kind) {
  return doc.relationships.find((r) => r.fields.relation_kind === kind)
}

const propVariantsDoc = (relations) => ({
  props: [
    { id: 'TMP_PROP_001', name: '旧日志' },
    { id: 'TMP_PROP_002', name: '胶带日志' },
    { id: 'TMP_PROP_003', name: '新软皮本' },
    { id: 'TMP_PROP_004', name: '再变化本' },
  ],
  asset_variants: relations,
})
const rel = (source, target, over = {}) => ({
  source_id: source,
  target_id: target,
  relation_type: 'variant',
  description: '第 14 集起使用变体；本体不改。',
  ...over,
})

async function preview(name, doc) {
  const pv = await appApi.docImport.preview({ root: ROOT, filePath: writeJson(name, doc) })
  const issues = pv.items
    .filter((i) => i.objectType === 'Relationship')
    .flatMap((i) => i.issues)
    .join('；')
  return { pv, issues }
}

try {
  // ---------------------------------------------------------------- A
  head('A1 Markdown：Relationships 里的 asset_variant')
  const md = parseMarkdown(`## Props
### TMP_PROP_001
name: 旧日志
### TMP_PROP_002
name: 胶带日志

## Relationships
### TMP_REL_010
relation_kind: asset_variant
source_biz_id: TMP_PROP_002
target_biz_id: TMP_PROP_001
relation_type: variant
description: 第 14 集封面裂口被胶带粘过。
`)
  const mdRel = relationOf(md, ASSET_VARIANT_KIND)
  ok(mdRel?.fields.source_biz_id === 'TMP_PROP_002' && mdRel?.fields.target_biz_id === 'TMP_PROP_001'
    && mdRel?.fields.relation_type === ASSET_VARIANT_RELATION_TYPE,
  'Markdown 解析出 asset_variant：source 变体 → target 本体',
  `${mdRel?.fields.source_biz_id}→${mdRel?.fields.target_biz_id}`)

  head('A2 JSON：asset_variants 根数组')
  const jsonDoc = parseJson(JSON.stringify({
    props: [{ id: 'TMP_PROP_001', name: '旧日志' }, { id: 'TMP_PROP_002', name: '胶带日志' }],
    asset_variants: [rel('TMP_PROP_002', 'TMP_PROP_001')],
  }))
  const jsonRel = relationOf(jsonDoc, ASSET_VARIANT_KIND)
  ok(jsonRel?.fields.source_biz_id === 'TMP_PROP_002' && jsonRel?.fields.target_biz_id === 'TMP_PROP_001'
    && jsonRel?.fields.relation_type === 'variant',
  'JSON asset_variants 数组映射为 asset_variant 关系')

  head('A3 Excel：Relationships 表的 relation_kind 列')
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['id', 'name'],
    ['TMP_PROP_001', '旧日志'],
    ['TMP_PROP_002', '胶带日志'],
  ]), 'Props')
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['relation_kind', 'source_id', 'target_id', 'relation_type', 'description'],
    ['asset_variant', 'TMP_PROP_002', 'TMP_PROP_001', 'variant', '第 14 集起使用变体。'],
  ]), 'Relationships')
  const excelDoc = parseExcel(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))
  const excelRel = relationOf(excelDoc, ASSET_VARIANT_KIND)
  ok(excelRel?.fields.source_biz_id === 'TMP_PROP_002' && excelRel?.fields.relation_type === 'variant',
    'Excel 解析出 asset_variant 关系')

  // ---------------------------------------------------------------- B
  head('B 导入校验：三类型正例 + 各类非法边')
  await appApi.project.create({ root: ROOT, name: 'asset_variant 测试' })
  const db = sessionDb(ROOT)

  const validProp = await preview('valid-prop.json', propVariantsDoc([rel('TMP_PROP_002', 'TMP_PROP_001')]))
  ok(validProp.pv.summary.error === 0, 'prop→prop 变体关系预览无 error', JSON.stringify(validProp.pv.summary))
  const validChar = await preview('valid-character.json', {
    characters: [{ id: 'TMP_CHARACTER_001', name: '甲' }, { id: 'TMP_CHARACTER_002', name: '乙' }],
    asset_variants: [{ ...rel('TMP_CHARACTER_002', 'TMP_CHARACTER_001'), description: '角色换装变体。' }],
  })
  ok(validChar.pv.summary.error === 0, 'character→character 变体关系预览无 error', JSON.stringify(validChar.pv.summary))
  const validScene = await preview('valid-scene.json', {
    scenes: [{ id: 'TMP_SCENE_001', name: '旧场景' }, { id: 'TMP_SCENE_002', name: '受损场景' }],
    asset_variants: [{ ...rel('TMP_SCENE_002', 'TMP_SCENE_001'), description: '场景变体。' }],
  })
  ok(validScene.pv.summary.error === 0, 'scene→scene 变体关系预览无 error', JSON.stringify(validScene.pv.summary))

  const badType = await preview('bad-type.json', propVariantsDoc([rel('TMP_PROP_002', 'TMP_PROP_001', { relation_type: 'appearance' })]))
  ok(badType.pv.summary.error === 1 && badType.issues.includes('只允许 variant'),
    'relation_type 非 variant → error', badType.issues)

  const crossType = await preview('cross-type.json', {
    props: [{ id: 'TMP_PROP_001', name: '旧日志' }],
    characters: [{ id: 'TMP_CHARACTER_001', name: '甲' }],
    asset_variants: [rel('TMP_PROP_001', 'TMP_CHARACTER_001')],
  })
  ok(crossType.issues.includes('两端必须同类型'), '两端跨类型 → error', crossType.issues)

  const selfRef = await preview('self-ref.json', propVariantsDoc([rel('TMP_PROP_001', 'TMP_PROP_001')]))
  ok(selfRef.pv.summary.error >= 1 && selfRef.issues.includes('不得自引用'),
    'asset_variant 自引用 → error', selfRef.issues)

  const multiBase = await preview('multi-base.json', propVariantsDoc([
    rel('TMP_PROP_002', 'TMP_PROP_001'),
    rel('TMP_PROP_002', 'TMP_PROP_003'),
  ]))
  ok(multiBase.issues.includes('只能有一个直接本体'), '同一变体多条出边 → error', multiBase.issues)

  const cycle = await preview('cycle.json', propVariantsDoc([
    rel('TMP_PROP_001', 'TMP_PROP_002'),
    rel('TMP_PROP_002', 'TMP_PROP_001'),
  ]))
  ok(cycle.issues.includes('形成环'), 'asset_variant 成环 → error', cycle.issues)

  const tooLong = await preview('too-long.json', propVariantsDoc([
    rel('TMP_PROP_002', 'TMP_PROP_001'),
    rel('TMP_PROP_003', 'TMP_PROP_002'),
    rel('TMP_PROP_004', 'TMP_PROP_003'),
  ]))
  ok(tooLong.issues.includes('超过 3 个对象'), '链上对象超过 3（3 条边）→ error', tooLong.issues)

  const missingTarget = await preview('missing-target.json', propVariantsDoc([rel('TMP_PROP_002', 'TMP_PROP_404')]))
  ok(missingTarget.issues.includes('不存在'), 'target 缺失 → error', missingTarget.issues)

  // ---------------------------------------------------------------- C
  head('C 导入提交：3 对象链 2 条边')
  const chainPath = writeJson('variant-chain.json', propVariantsDoc([
    rel('TMP_PROP_002', 'TMP_PROP_001', { description: '本体 → 胶带日志。' }),
    rel('TMP_PROP_003', 'TMP_PROP_002', { description: '胶带日志 → 新软皮本。' }),
  ]))
  const chainPv = await appApi.docImport.preview({ root: ROOT, filePath: chainPath })
  ok(chainPv.summary.error === 0, '3 对象链（2 条边）预览无 error', JSON.stringify(chainPv.summary))
  const chainRep = await appApi.docImport.commit({ root: ROOT, packageId: chainPv.packageId })
  ok(chainRep.errors === 0, '3 对象链提交无 error', `created=${chainRep.created} errors=${chainRep.errors}`)

  const stored = db.prepare(
    `SELECT biz_id, relation_kind, source_biz_id, target_biz_id, relation_type
       FROM doc_relationship WHERE relation_kind = 'asset_variant' ORDER BY id`,
  ).all()
  ok(stored.length === 2 && stored.every((r) => r.relation_type === 'variant'),
    'asset_variant 关系落库且 relation_type=variant', JSON.stringify(stored))
  const targetOf = new Map(stored.map((r) => [r.source_biz_id, r.target_biz_id]))
  const baseId = stored.find((r) => !targetOf.has(r.target_biz_id))?.target_biz_id
  const midId = stored.find((r) => r.target_biz_id === baseId)?.source_biz_id
  const topId = stored.find((r) => r.target_biz_id === midId)?.source_biz_id
  ok(Boolean(baseId && midId && topId) && baseId !== midId && midId !== topId,
    '落库方向：变体 → 直接本体（可还原 3 对象链）', `${topId}→${midId}→${baseId}`)

  // ---------------------------------------------------------------- D
  head('D 领域只读：直接本体 / 反查变体 / 链解析')
  ok(getAssetVariantBase(db, topId)?.targetBizId === midId, 'getAssetVariantBase 返回直接本体')
  ok(getAssetVariantBase(db, baseId) === null, '本体自身没有更上一级')
  const children = listAssetVariantsOfBase(db, baseId)
  ok(children.length === 1 && children[0].sourceBizId === midId,
    'listAssetVariantsOfBase 只返回直接变体', JSON.stringify(children.map((r) => r.sourceBizId)))
  const chain = resolveAssetVariantChain(db, topId)
  ok(chain.chain.join('>') === [topId, midId, baseId].join('>') && !chain.cycle && !chain.truncated,
    'resolveAssetVariantChain 解析完整链', JSON.stringify(chain))
  ok(ASSET_VARIANT_MAX_OBJECTS === 3 && ASSET_VARIANT_RELATION_TYPE === 'variant',
    '领域常量与规范一致（链上限 3 对象 / relation_type=variant）')

  head('D2 asset.detail 只读变体视图（L2）：来源 / 直接变体 / 链')
  const baseDetail = await appApi.asset.detail({ root: ROOT, assetType: 'prop', assetBizId: baseId })
  const midDetail = await appApi.asset.detail({ root: ROOT, assetType: 'prop', assetBizId: midId })
  const topDetail = await appApi.asset.detail({ root: ROOT, assetType: 'prop', assetBizId: topId })
  ok(baseDetail.variantFrom === null && baseDetail.variants.length === 1
    && baseDetail.variants[0].source.bizId === midId && baseDetail.variants[0].source.name === '胶带日志'
    && baseDetail.variants[0].source.assetType === 'prop'
    && baseDetail.variants[0].target.bizId === baseId && baseDetail.variants[0].target.name === '旧日志'
    && baseDetail.variants[0].description === '本体 → 胶带日志。'
    && baseDetail.variantChain.chain.length === 1 && baseDetail.variantChain.chain[0].bizId === baseId,
  '根本体：variantFrom=null、variants 只含直接变体（带名称 / 类型 / 说明）、链=[base]',
  JSON.stringify({ from: baseDetail.variantFrom, variants: baseDetail.variants.map((v) => v.source.bizId), chain: baseDetail.variantChain.chain.map((n) => n.bizId) }))
  ok(midDetail.variantFrom?.target.bizId === baseId && midDetail.variantFrom?.source.bizId === midId
    && midDetail.variants.length === 1 && midDetail.variants[0].source.bizId === topId
    && midDetail.variantChain.chain.map((n) => n.bizId).join('>') === [midId, baseId].join('>')
    && midDetail.variantChain.chain[1].name === '旧日志' && !midDetail.variantChain.cycle && !midDetail.variantChain.truncated,
  '中间对象：variantFrom=base、variants 只含 top、链=[mid, base]')
  ok(topDetail.variantFrom?.target.bizId === midId && topDetail.variants.length === 0
    && topDetail.variantChain.chain.map((n) => n.bizId).join('>') === [topId, midId, baseId].join('>')
    && topDetail.variantChain.chain[0].name === '新软皮本'
    && Array.isArray(topDetail.references) && Array.isArray(topDetail.referencedBy),
  '顶端变体：variantFrom=mid、无直接变体、链=[top, mid, base]、原有引用字段不受影响')

  // ---------------------------------------------------------------- E
  head('E 完整性审计：asset_variant 孤儿与跨类型')
  const auditChar = await appApi.asset.create({ root: ROOT, assetType: 'character', name: '审计角色' })
  const insert = db.prepare(
    `INSERT INTO doc_relationship(
       biz_id, relation_kind, source_biz_id, target_biz_id, relation_type, description, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
  const now = Date.now()
  insert.run('REL_AUDIT_SRC', 'asset_variant', 'PROP_404', baseId, 'variant', '审计：孤儿 source', now)
  insert.run('REL_AUDIT_TGT', 'asset_variant', topId, 'PROP_404', 'variant', '审计：孤儿 target', now + 1)
  insert.run('REL_AUDIT_TYPE', 'asset_variant', baseId, auditChar.bizId, 'variant', '审计：跨类型', now + 2)
  const audit = await appApi.project.refCheck({ root: ROOT })
  ok((audit.byKind['doc_relationship.asset_variant.source_biz_id'] ?? 0) >= 1,
    '完整性审计报告孤儿 source', JSON.stringify(audit.byKind))
  ok((audit.byKind['doc_relationship.asset_variant.target_biz_id'] ?? 0) >= 1,
    '完整性审计报告孤儿 target')
  ok((audit.byKind['doc_relationship.asset_variant.same_type'] ?? 0) >= 1,
    '完整性审计报告跨类型关系')
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
} finally {
  try { closeAllSessions() } catch { /* ignore */ }
  try { rmSync(OUT, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— asset_variant：解析 / 导入校验 / 落库方向 / 领域只读 / 完整性审计')
