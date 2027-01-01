#!/usr/bin/env node
/**
 * 道具 → 角色引用（asset_reference）端到端自检。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/asset-reference-test.mjs
 *
 * 覆盖：
 *   A. 解析：Markdown `AssetReferences` / JSON `asset_references` 根数组 / Excel
 *      Relationships 的 relation_kind 列；重复关系去重；循环检测纯函数。
 *   B. 校验：非法 source/target 类型、缺失目标、非法 relation_type、循环依赖
 *      全部进预览 error，不静默丢弃。
 *   C. 生成：单道具自动带角色参考图（face→closeup / body→turnaround，默认回退），
 *      显式参考图合并去重、缺失参考图明确报错、批量 2 道具各自解析、
 *      非道具无自动引用、任务快照可追溯（source / target / usage）。
 *   D. 引用 CRUD：asset.upsertReference 新建 / 按 relationBizId 更新、删除；
 *      asset.detail.references / referencedBy 正反向、image 与生成实际用图一致；
 *      change_log 有 create / update / delete。
 *   E. 写操作校验：自引用 / source 必须道具 / target 必须角色 / face·body / 重复 / 环。
 *   F. 生图页口径：详情里的自动参考图 = 任务快照实际带上的图。
 *   G. UI 静态接线：资产页可见可改、生图页手动/自动/将发送提示。
 *
 * 不启动 Electron、不联网；工程建在 `.cache/asset-ref-*`，跑完删除。
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as XLSX from 'xlsx'
import { appApi, closeAllSessions, sessionDb } from '../src/main/api/index.ts'
import { parseJson } from '../src/main/doc-import/json.ts'
import { parseMarkdown } from '../src/main/doc-import/markdown.ts'
import { parseExcel } from '../src/main/doc-import/excel.ts'
import { detectAssetReferenceCycles } from '../src/main/doc-import/validate.ts'
import {
  resolveAssetReferenceImages,
  resolveAssetReferences,
} from '../src/main/workbench/asset-reference.ts'
import { mockAdapter } from '../src/main/providers/registry.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const OUT = join(APP, '.cache', `asset-ref-${STAMP}`)
const ROOT = join(OUT, 'project')
const ROOT_ERR = join(OUT, 'project-err')
const FIX = join(OUT, 'fixtures')
mkdirSync(FIX, { recursive: true })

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
const q = (db, sql, ...a) => db.prepare(sql).get(...a)

async function expectError(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

function writeJson(name, data) {
  const p = join(OUT, name)
  writeFileSync(p, JSON.stringify(data, null, 2), 'utf8')
  return p
}

/** 1×1 PNG，追加字节让不同文件的 sha256 不同（仍是合法图片头） */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
function writePng(name, seed) {
  const p = join(FIX, name)
  writeFileSync(p, Buffer.concat([PNG, Buffer.from(`-${seed}`)]))
  return p
}

function relationOf(doc, kind) {
  return doc.relationships.find((r) => r.fields.relation_kind === kind)
}

const mdText = `## Characters
### TMP_CHARACTER_001
name: 周敏

## Props
### TMP_PROP_001
name: 旧相册

## AssetReferences
### TMP_REL_010
relation_kind: asset_reference
source_biz_id: TMP_PROP_001
target_biz_id: TMP_CHARACTER_001
relation_type: face
description: 相册里的合影包含周敏。
`

const jsonRel = {
  prop_id: 'TMP_PROP_001',
  character_id: 'TMP_CHARACTER_001',
  relation_type: 'face',
  description: '相册里的合影包含周敏。',
}

try {
  mockAdapter.setResultFormat('b64')
  mockAdapter.resetStats()

  // ---------------------------------------------------------------- A
  head('A1 Markdown：AssetReferences 章节')
  const mdDoc = parseMarkdown(mdText)
  const mdRel = relationOf(mdDoc, 'asset_reference')
  ok(mdRel?.fields.source_biz_id === 'TMP_PROP_001' &&
    mdRel?.fields.target_biz_id === 'TMP_CHARACTER_001' &&
    mdRel?.fields.relation_type === 'face', 'Markdown 解析出 asset_reference 关系',
  `${mdRel?.fields.source_biz_id}→${mdRel?.fields.target_biz_id}`)
  ok(String(mdRel?.fields.description ?? '').includes('合影包含周敏'), 'description 原样保留')

  head('A2 JSON：asset_references 根数组 + prop_id / character_id')
  const jsonDoc = parseJson(JSON.stringify({
    characters: [{ id: 'TMP_CHARACTER_001', name: '周敏' }],
    props: [{ id: 'TMP_PROP_001', name: '旧相册' }],
    asset_references: [jsonRel],
  }))
  const jsonRelObj = relationOf(jsonDoc, 'asset_reference')
  ok(jsonRelObj?.fields.source_biz_id === 'TMP_PROP_001',
    'JSON 的 prop_id → source_biz_id（道具是起点）', String(jsonRelObj?.fields.source_biz_id))
  ok(jsonRelObj?.fields.target_biz_id === 'TMP_CHARACTER_001',
    'JSON 的 character_id → target_biz_id', String(jsonRelObj?.fields.target_biz_id))

  head('A3 Excel：Relationships 表的 relation_kind 列')
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['id', 'name', 'gender'],
    ['TMP_CHARACTER_001', '周敏', '女'],
  ]), 'Characters')
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['id', 'name', 'category'],
    ['TMP_PROP_001', '旧相册', '关键道具'],
  ]), 'Props')
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['relation_kind', 'source_id', 'target_id', 'relation_type', 'description'],
    ['asset_reference', 'TMP_PROP_001', 'TMP_CHARACTER_001', 'face', '相册里的合影包含周敏。'],
  ]), 'Relationships')
  const excelDoc = parseExcel(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }))
  const excelRel = relationOf(excelDoc, 'asset_reference')
  ok(excelRel?.fields.source_biz_id === 'TMP_PROP_001' &&
    excelRel?.fields.target_biz_id === 'TMP_CHARACTER_001' &&
    excelRel?.fields.relation_type === 'face', 'Excel 解析出 asset_reference 关系')

  head('A4 重复关系去重')
  const dupDoc = parseJson(JSON.stringify({
    characters: [{ id: 'TMP_CHARACTER_001', name: '周敏' }],
    props: [{ id: 'TMP_PROP_001', name: '旧相册' }],
    asset_references: [jsonRel, { ...jsonRel }],
  }))
  ok(dupDoc.relationships.length === 1, '同一关系只保留一条', String(dupDoc.relationships.length))
  ok(dupDoc.warnings.some((w) => w.message.includes('关系重复')),
    '重复关系给出 warning', dupDoc.warnings.map((w) => w.message).join('；'))

  head('A5 循环检测纯函数')
  const cycles = detectAssetReferenceCycles([
    { source: 'PROP_001', target: 'CHAR_001' },
    { source: 'CHAR_001', target: 'PROP_001' },
  ])
  ok(cycles.length === 1, '检测出 1 个环', JSON.stringify(cycles))
  ok(new Set(cycles[0] ?? []).size === 2, '环里包含两个节点', JSON.stringify(cycles[0]))
  ok(detectAssetReferenceCycles([{ source: 'PROP_001', target: 'CHAR_001' }]).length === 0,
    '单向依赖不算环')

  // ---------------------------------------------------------------- B
  head('B 导入校验：类型 / 缺失 / relation_type / 循环 → 预览 error')
  await appApi.project.create({ root: ROOT_ERR, name: 'asset_reference 校验' })

  const baseDoc = (relation) => ({
    characters: [
      { id: 'TMP_CHARACTER_001', name: '甲' },
      { id: 'TMP_CHARACTER_002', name: '乙' },
    ],
    props: [{ id: 'TMP_PROP_001', name: '旧木盒' }],
    asset_references: [relation],
  })
  const relationErrorOf = (pv) => pv.items.filter((i) => i.objectType === 'Relationship')

  const badType = await appApi.docImport.preview({
    root: ROOT_ERR,
    filePath: writeJson('bad-type.json', baseDoc({
      relation_kind: 'asset_reference',
      source_biz_id: 'TMP_CHARACTER_001',
      target_biz_id: 'TMP_CHARACTER_002',
      relation_type: 'face',
    })),
  })
  const typeErr = relationErrorOf(badType)[0]
  ok(badType.summary.error === 1, 'source 不是道具 → error', JSON.stringify(badType.summary))
  ok(typeErr?.action === 'error' && typeErr.issues.join('；').includes('类型错误') &&
    typeErr.issues.join('；').includes('必须是道具'),
  '类型错误说明「source 必须是道具」', typeErr?.issues?.join('；') ?? '(无)')

  const missing = await appApi.docImport.preview({
    root: ROOT_ERR,
    filePath: writeJson('missing-target.json', baseDoc({
      relation_kind: 'asset_reference',
      source_biz_id: 'TMP_PROP_001',
      target_biz_id: 'TMP_CHARACTER_404',
      relation_type: 'face',
    })),
  })
  const missingErr = relationErrorOf(missing)[0]
  ok(missing.summary.error === 1, 'target 缺失 → error', JSON.stringify(missing.summary))
  ok(missingErr?.action === 'error' && missingErr.issues.join('；').includes('不存在'),
    '目标缺失明确报「不存在」，不静默丢弃', missingErr?.issues?.join('；') ?? '(无)')

  const badUsage = await appApi.docImport.preview({
    root: ROOT_ERR,
    filePath: writeJson('bad-usage.json', baseDoc({
      relation_kind: 'asset_reference',
      source_biz_id: 'TMP_PROP_001',
      target_biz_id: 'TMP_CHARACTER_001',
      relation_type: 'appearance',
    })),
  })
  const usageErr = relationErrorOf(badUsage)[0]
  ok(badUsage.summary.error === 1, 'relation_type 非 face/body → error', JSON.stringify(badUsage.summary))
  ok(usageErr?.issues.join('；').includes('只允许 face / body'),
    '错误信息列出 face / body', usageErr?.issues?.join('；') ?? '(无)')

  const cycle = await appApi.docImport.preview({
    root: ROOT_ERR,
    filePath: writeJson('cycle.json', {
      characters: [{ id: 'TMP_CHARACTER_001', name: '甲' }],
      props: [{ id: 'TMP_PROP_001', name: '旧相册' }],
      asset_references: [
        {
          relation_kind: 'asset_reference',
          source_biz_id: 'TMP_PROP_001',
          target_biz_id: 'TMP_CHARACTER_001',
          relation_type: 'face',
        },
        {
          relation_kind: 'asset_reference',
          source_biz_id: 'TMP_CHARACTER_001',
          target_biz_id: 'TMP_PROP_001',
          relation_type: 'face',
        },
      ],
    }),
  })
  const cycleIssues = relationErrorOf(cycle).flatMap((i) => i.issues).join('；')
  ok(cycle.summary.error === 2, '循环里的两条关系都 error', JSON.stringify(cycle.summary))
  ok(cycleIssues.includes('循环依赖'), '预览明确报「循环依赖」', cycleIssues)

  // ---------------------------------------------------------------- C
  head('C1 准备：角色资产 + 已采用参考图 + 道具 / 关系')
  await appApi.project.create({ root: ROOT, name: '道具引用角色' })
  const db = sessionDb(ROOT)

  const charA = await appApi.asset.create({ root: ROOT, assetType: 'character', name: '周敏' })
  const charB = await appApi.asset.create({ root: ROOT, assetType: 'character', name: '刘红梅' })
  const charEmpty = await appApi.asset.create({ root: ROOT, assetType: 'character', name: '无图角色' })
  const prop1 = await appApi.asset.create({
    root: ROOT, assetType: 'prop', name: '旧相册', description: '墨绿布面旧相册',
  })
  const prop2 = await appApi.asset.create({
    root: ROOT, assetType: 'prop', name: '旧海报', description: '卷边的旧海报',
  })
  const prop3 = await appApi.asset.create({
    root: ROOT, assetType: 'prop', name: '旧钥匙', description: '黄铜旧钥匙',
  })
  const propMissing = await appApi.asset.create({
    root: ROOT, assetType: 'prop', name: '缺参考道具', description: '画面里有人但没图',
  })

  /** 导入一张图 → 采用 → 返回版本行 */
  async function importAdopt(assetType, assetBizId, file, viewKind) {
    const imported = await appApi.asset.importImages({
      root: ROOT, assetType, assetBizId, files: [file], viewKind,
    })
    if (imported.imported !== 1) throw new Error(`导入图片失败：${JSON.stringify(imported)}`)
    const detail = await appApi.asset.detail({ root: ROOT, assetType, assetBizId })
    const version = detail.versions.filter((v) => v.viewKind === viewKind).at(-1)
    if (!version) throw new Error(`没有 viewKind=${viewKind} 的版本`)
    await appApi.asset.adopt({ root: ROOT, versionBizId: version.bizId })
    return version
  }

  // 周敏：先三视图、再面部特写 —— face 必须选 closeup
  const aTurn = await importAdopt('character', charA.bizId, writePng('a-turn.png', 'a-turn'), 'turnaround')
  const aClose = await importAdopt('character', charA.bizId, writePng('a-close.png', 'a-close'), 'closeup')
  // 刘红梅：先定妆照、再三视图 —— body 必须优先 turnaround
  const bPortrait = await importAdopt('character', charB.bizId, writePng('b-portrait.png', 'b-port'), 'portrait')
  const bTurn = await importAdopt('character', charB.bizId, writePng('b-turn.png', 'b-turn'), 'turnaround')

  // 库里已有对象也要校验类型（source 传了角色 ID）
  const badExisting = await appApi.docImport.preview({
    root: ROOT,
    filePath: writeJson('bad-existing-type.json', {
      asset_references: [{
        prop_id: charA.bizId,
        character_id: charB.bizId,
        relation_type: 'face',
      }],
    }),
  })
  const badExistingErr = badExisting.items.find((i) => i.objectType === 'Relationship')
  ok(badExisting.summary.error === 1 &&
    badExistingErr?.issues.join('；').includes('类型错误'),
  '引用库里已有对象也校验类型（source 是角色 → error）',
  badExistingErr?.issues?.join('；') ?? '(无)')

  const relPath = writeJson('relations.json', {
    asset_references: [
      {
        prop_id: prop1.bizId,
        character_id: charA.bizId,
        relation_type: 'face',
        description: '相册里的合影包含周敏。',
      },
      {
        prop_id: prop2.bizId,
        character_id: charB.bizId,
        relation_type: 'body',
        description: '海报上的人物身形是刘红梅。',
      },
      {
        prop_id: propMissing.bizId,
        character_id: charEmpty.bizId,
        relation_type: 'face',
        description: '画面里有人，但角色还没图。',
      },
    ],
  })
  const pvRel = await appApi.docImport.preview({ root: ROOT, filePath: relPath })
  ok(pvRel.summary.error === 0 && pvRel.summary.create === 3,
    '合法 asset_reference 预览 3 条 create',
    JSON.stringify(pvRel.summary))
  const repRel = await appApi.docImport.commit({ root: ROOT, packageId: pvRel.packageId })
  ok(repRel.errors === 0 && repRel.created === 3, 'asset_reference 关系落库',
    `created=${repRel.created} errors=${repRel.errors}`)
  const stored = db.prepare(
    `SELECT relation_kind, source_biz_id, target_biz_id, relation_type
       FROM doc_relationship WHERE relation_kind = 'asset_reference' ORDER BY id`,
  ).all()
  ok(stored.length === 3 && stored.every((r) => r.source_biz_id.startsWith('PROP_')) &&
    stored.every((r) => r.target_biz_id.startsWith('CHAR_')),
  '落库方向：PROP_* → CHAR_*', JSON.stringify(stored.map((r) => `${r.source_biz_id}→${r.target_biz_id}`)))

  head('C2 单道具自动带角色参考图：face → closeup')
  const gen1 = await appApi.assetGen.generateImage({
    root: ROOT,
    assetType: 'prop',
    assetBizId: prop1.bizId,
    prompt: '旧相册翻开，内页合影特写',
    providerId: 'mock',
    modelId: 'mock-image-1',
    aspectRatio: '1:1',
    n: 1,
  })
  ok(gen1.status === 'succeeded', '道具出图任务成功', gen1.status)
  const job1 = await appApi.jobs.get({ root: ROOT, jobBizId: gen1.jobBizId })
  const refs1 = job1.request?.referenceImages ?? []
  ok(refs1.length === 1 && refs1[0].bizId === aClose.bizId,
    'face 自动带周敏的 closeup 版本', `${refs1.length}/${refs1[0]?.bizId}`)
  ok(refs1[0]?.source === 'version' && refs1[0]?.purpose === undefined,
    'mock 未登记 appearance → 参考图只作普通参考')
  const snaps1 = job1.request?.assetReferences ?? []
  ok(snaps1.length === 1 &&
    snaps1[0].source?.assetBizId === prop1.bizId &&
    snaps1[0].target?.assetBizId === charA.bizId &&
    snaps1[0].usage === 'face' &&
    snaps1[0].imageVersionBizId === aClose.bizId &&
    snaps1[0].viewKind === 'closeup',
  '快照记录 source / target / usage / 选中版本',
  JSON.stringify(snaps1[0] ?? null))
  ok(job1.request?.assetType === 'prop' && job1.request?.assetBizId === prop1.bizId &&
    snaps1[0]?.target?.name === '周敏', '生成结果仍归属道具；快照带角色名')
  const snapshotRow = q(db,
    `SELECT request_json FROM doc_job_snapshot WHERE job_id = ?`, job1.id)
  ok(String(snapshotRow?.request_json ?? '').includes('"assetReferences"'),
    'doc_job_snapshot 里也有 assetReferences（可追溯）')

  head('C3 body → turnaround（优先于 portrait）')
  const gen2 = await appApi.assetGen.generateImage({
    root: ROOT,
    assetType: 'prop',
    assetBizId: prop2.bizId,
    prompt: '旧海报特写，画面里有人物身形',
    providerId: 'mock',
    modelId: 'mock-image-1',
    aspectRatio: '1:1',
    n: 1,
  })
  const job2 = await appApi.jobs.get({ root: ROOT, jobBizId: gen2.jobBizId })
  const refs2 = job2.request?.referenceImages ?? []
  const snaps2 = job2.request?.assetReferences ?? []
  ok(refs2.length === 1 && refs2[0].bizId === bTurn.bizId,
    'body 自动带刘红梅的 turnaround（不是 portrait）',
    `${refs2[0]?.bizId} / portrait=${bPortrait.bizId}`)
  ok(snaps2[0]?.usage === 'body' && snaps2[0]?.viewKind === 'turnaround',
    '快照 usage=body / view_kind=turnaround')

  head('C4 显式参考图与自动引用合并去重')
  const merged = await appApi.assetGen.generateImage({
    root: ROOT,
    assetType: 'prop',
    assetBizId: prop1.bizId,
    prompt: '旧相册 + 周敏三视图一起参考',
    providerId: 'mock',
    modelId: 'mock-image-1',
    aspectRatio: '1:1',
    n: 1,
    referenceImages: [{ versionBizId: aTurn.bizId, purpose: 'appearance' }],
  })
  const mergedJob = await appApi.jobs.get({ root: ROOT, jobBizId: merged.jobBizId })
  const mergedRefs = mergedJob.request?.referenceImages ?? []
  const mergedIds = mergedRefs.map((r) => r.bizId).sort()
  ok(mergedRefs.length === 2 && mergedIds.includes(aClose.bizId) && mergedIds.includes(aTurn.bizId),
    '显式三视图 + 自动 closeup 合并为 2 张', JSON.stringify(mergedIds))

  const deduped = await appApi.assetGen.generateImage({
    root: ROOT,
    assetType: 'prop',
    assetBizId: prop1.bizId,
    prompt: '显式给了同一张 closeup',
    providerId: 'mock',
    modelId: 'mock-image-1',
    aspectRatio: '1:1',
    n: 1,
    referenceImages: [{ versionBizId: aClose.bizId, purpose: 'appearance' }],
  })
  const dedupedJob = await appApi.jobs.get({ root: ROOT, jobBizId: deduped.jobBizId })
  ok((dedupedJob.request?.referenceImages ?? []).length === 1,
    '同版本显式 + 自动只提交一次',
    String((dedupedJob.request?.referenceImages ?? []).length))

  head('C5 缺参考图 → assetReferenceMissing（不静默文字生成）')
  const jobsBefore = Number(q(db, `SELECT COUNT(*) AS n FROM doc_job`).n)
  const noImageErr = await expectError(() => appApi.assetGen.generateImage({
    root: ROOT,
    assetType: 'prop',
    assetBizId: propMissing.bizId,
    prompt: '缺参考图也不许静默出图',
    providerId: 'mock',
    modelId: 'mock-image-1',
    aspectRatio: '1:1',
    n: 1,
  }))
  ok(noImageErr?.code === 'assetReferenceMissing', '错误码 assetReferenceMissing',
    String(noImageErr?.code))
  ok(/没有可用的已采用参考图/.test(noImageErr?.message ?? '') &&
    /不会退化成纯文字生成/.test(noImageErr?.message ?? ''),
  '错误信息说明缺什么、不静默退化', noImageErr?.message)
  ok(Number(q(db, `SELECT COUNT(*) AS n FROM doc_job`).n) === jobsBefore,
    '缺参考图没有建任务')

  head('C6 批量：2 个道具各自解析引用，不共用参考图')
  const batch = await appApi.assetGen.generateBatch({
    root: ROOT,
    items: [
      { assetType: 'prop', assetBizId: prop1.bizId, prompt: '旧相册特写' },
      { assetType: 'prop', assetBizId: prop2.bizId, prompt: '旧海报特写' },
    ],
    providerId: 'mock',
    modelId: 'mock-image-1',
    aspectRatio: '1:1',
    count: 1,
  })
  ok(batch.jobs.length === 2 && batch.skipped.length === 0, '批量建了 2 条任务',
    `jobs=${batch.jobs.length} skipped=${JSON.stringify(batch.skipped)}`)
  const batchReq = []
  for (const job of batch.jobs) {
    const row = await appApi.jobs.get({ root: ROOT, jobBizId: job.jobBizId })
    batchReq.push({ job: row, request: row.request ?? {} })
  }
  const req1 = batchReq.find((r) => r.request.assetBizId === prop1.bizId)?.request
  const req2 = batchReq.find((r) => r.request.assetBizId === prop2.bizId)?.request
  ok(req1?.assetReferences?.[0]?.target?.assetBizId === charA.bizId &&
    req1?.assetReferences?.[0]?.usage === 'face' &&
    req1?.referenceImages?.[0]?.bizId === aClose.bizId,
  '批次里的道具 1 用自己的 face 引用')
  ok(req2?.assetReferences?.[0]?.target?.assetBizId === charB.bizId &&
    req2?.assetReferences?.[0]?.usage === 'body' &&
    req2?.referenceImages?.[0]?.bizId === bTurn.bizId,
  '批次里的道具 2 用自己的 body 引用')
  ok(req1?.referenceImages?.[0]?.bizId !== req2?.referenceImages?.[0]?.bizId,
    '两条任务没有共用同一套参考图')

  head('C7 非道具不自动引用；purpose=appearance 由模型能力决定')
  const charGen = await appApi.assetGen.generateImage({
    root: ROOT,
    assetType: 'character',
    assetBizId: charA.bizId,
    prompt: '周敏定妆照',
    providerId: 'mock',
    modelId: 'mock-image-1',
    aspectRatio: '1:1',
    n: 1,
  })
    const charJob = await appApi.jobs.get({ root: ROOT, jobBizId: charGen.jobBizId })
    ok(!charJob.request?.assetReferences && (charJob.request?.referenceImages ?? []).length === 0,
      '角色出图不带 asset_reference 自动参考图')

    // 批量逐资产参考图：不能被批次级配置抹掉，也不能串到其他资产
    const refBatch = await appApi.assetGen.generateBatch({
      root: ROOT,
      providerId: 'mock',
      modelId: 'mock-image-1',
      count: 1,
      items: [{
        assetType: 'character',
        assetBizId: charA.bizId,
        prompt: '批量带着自己的参考图',
        referenceImages: [{ versionBizId: aClose.bizId }],
      }],
    })
    const refJob = await appApi.jobs.get({ root: ROOT, jobBizId: refBatch.jobs[0].jobBizId })
    ok((refJob.request?.referenceImages ?? []).some((r) => r.bizId === aClose.bizId),
      '批量逐资产 referenceImages 进入任务快照')

  const withCap = resolveAssetReferences(db, {
    propBizId: prop1.bizId,
    capability: { referencePurposes: ['appearance'] },
  })
  ok(withCap.images.length === 1 && withCap.images[0].purpose === 'appearance',
    '模型登记 appearance → 参考图 purpose=appearance')
  ok(withCap.snapshots[0]?.purpose === 'appearance', '快照也记录 purpose=appearance')
  ok(resolveAssetReferenceImages(db, {
    propBizId: prop1.bizId,
    capability: { referencePurposes: ['appearance'] },
  }).length === 1, 'helper 直接返回 ReferenceImageInput[]')

  head('C8 非删除图片版本才可用（候选图不算）')
  const propCandidate = await appApi.asset.create({
    root: ROOT, assetType: 'prop', name: '候选图道具', description: '角色只有候选图',
  })
  const charCandidate = await appApi.asset.create({
    root: ROOT, assetType: 'character', name: '候选图角色',
  })
  await appApi.asset.importImages({
    root: ROOT,
    assetType: 'character',
    assetBizId: charCandidate.bizId,
    files: [writePng('candidate-close.png', 'candidate')],
    viewKind: 'closeup',
  })
  const candRelPath = writeJson('candidate-rel.json', {
    asset_references: [{
      prop_id: propCandidate.bizId,
      character_id: charCandidate.bizId,
      relation_type: 'face',
      description: '只有候选图',
    }],
  })
  const pvCand = await appApi.docImport.preview({ root: ROOT, filePath: candRelPath })
  await appApi.docImport.commit({ root: ROOT, packageId: pvCand.packageId })
  const candErr = await expectError(() => appApi.assetGen.generateImage({
    root: ROOT,
    assetType: 'prop',
    assetBizId: propCandidate.bizId,
    prompt: '候选图不能当参考',
    providerId: 'mock',
    modelId: 'mock-image-1',
    aspectRatio: '1:1',
    n: 1,
  }))
  ok(candErr?.code === 'assetReferenceMissing',
    '角色只有候选图（未采用）→ 仍然 assetReferenceMissing', String(candErr?.code))

  // ---------------------------------------------------------------- D
  head('D1 引用 CRUD：新增 → 详情正 / 反向可见（image 与生成同口径）')
  const createdRef = await appApi.asset.upsertReference({
    root: ROOT,
    propBizId: prop3.bizId,
    characterBizId: charB.bizId,
    usage: 'body',
    description: '钥匙扣里夹着刘红梅的照片',
  })
  ok(createdRef.created === true && /^REL_/.test(createdRef.relationBizId),
    'asset.upsertReference 新建一条并返回 relationBizId', createdRef.relationBizId)

  const prop3Detail = await appApi.asset.detail({
    root: ROOT, assetType: 'prop', assetBizId: prop3.bizId,
  })
  const ref3 = prop3Detail.references.find((r) => r.relationBizId === createdRef.relationBizId)
  ok(Array.isArray(prop3Detail.referencedBy) && prop3Detail.referencedBy.length === 0,
    '道具的 referencedBy 为空数组（方向固定 prop → character）',
    String(prop3Detail.referencedBy?.length))
  ok(ref3?.direction === 'source' &&
    ref3?.source?.assetType === 'prop' && ref3?.source?.bizId === prop3.bizId &&
    ref3?.source?.name === '旧钥匙',
  '详情 references：source 是本道具（道具名回填）', JSON.stringify(ref3?.source))
  ok(ref3?.target?.assetType === 'character' && ref3?.target?.bizId === charB.bizId &&
    ref3?.target?.name === '刘红梅',
  '详情 references：target 是目标角色（角色名回填）', JSON.stringify(ref3?.target))
  ok(ref3?.relationType === 'body' && ref3?.description === '钥匙扣里夹着刘红梅的照片',
    '详情 references：face/body 与理由原样返回', `${ref3?.relationType}/${ref3?.description}`)
  ok(ref3?.image?.versionBizId === bTurn.bizId && ref3?.image?.viewKind === 'turnaround',
    '详情 references：body 解析出的图 = 生成会用的 turnaround',
    `${ref3?.image?.versionBizId} / ${ref3?.image?.viewKind}`)

  const charBDetail = await appApi.asset.detail({
    root: ROOT, assetType: 'character', assetBizId: charB.bizId,
  })
  const incoming3 = charBDetail.referencedBy.find((r) => r.relationBizId === createdRef.relationBizId)
  ok(incoming3?.direction === 'target' &&
    incoming3?.source?.bizId === prop3.bizId && incoming3?.source?.name === '旧钥匙' &&
    incoming3?.target?.bizId === charB.bizId,
  '角色详情 referencedBy：被哪些道具引用（反向方向 + 名称）', JSON.stringify(incoming3?.source))
  ok(incoming3?.image?.versionBizId === bTurn.bizId,
    '角色详情反向关系也带「会用哪张图」', String(incoming3?.image?.versionBizId))

  const refCreateLogs = db.prepare(
    `SELECT op FROM change_log WHERE entity = 'doc_relationship'`,
  ).all().map((r) => r.op)
  ok(refCreateLogs.includes('doc-create'), '新建引用写 change_log（doc-create）',
    refCreateLogs.join(','))

  head('D2 修改引用：按 relationBizId 更新角色 / face·body / 理由，不新增行')
  const updatedRef = await appApi.asset.upsertReference({
    root: ROOT,
    propBizId: prop3.bizId,
    characterBizId: charA.bizId,
    usage: 'face',
    description: '改成周敏的合影',
    relationBizId: createdRef.relationBizId,
  })
  ok(updatedRef.created === false && updatedRef.relationBizId === createdRef.relationBizId,
    '按 relationBizId 更新（created=false）', `${updatedRef.created}/${updatedRef.relationBizId}`)
  const prop3Detail2 = await appApi.asset.detail({
    root: ROOT, assetType: 'prop', assetBizId: prop3.bizId,
  })
  ok(prop3Detail2.references.length === 1, '同一道具多条引用时按 relationBizId 更新，不新增行',
    String(prop3Detail2.references.length))
  const ref3b = prop3Detail2.references[0]
  ok(ref3b?.target?.bizId === charA.bizId && ref3b?.relationType === 'face' &&
    ref3b?.description === '改成周敏的合影',
  '更新后目标角色 / face·body / 理由都变了',
  `${ref3b?.target?.bizId}/${ref3b?.relationType}/${ref3b?.description}`)
  ok(ref3b?.image?.versionBizId === aClose.bizId,
    '更新后自动参考图跟着变成 face → closeup', String(ref3b?.image?.versionBizId))

  const charADetail = await appApi.asset.detail({
    root: ROOT, assetType: 'character', assetBizId: charA.bizId,
  })
  ok(charADetail.referencedBy.some((r) => r.relationBizId === createdRef.relationBizId),
    '新角色的「被引用」里出现这条关系')
  const charBDetail2 = await appApi.asset.detail({
    root: ROOT, assetType: 'character', assetBizId: charB.bizId,
  })
  ok(!charBDetail2.referencedBy.some((r) => r.relationBizId === createdRef.relationBizId),
    '旧角色的「被引用」里移除这条关系')
  const refUpdateLogs = db.prepare(
    `SELECT op FROM change_log WHERE entity = 'doc_relationship'`,
  ).all().map((r) => r.op)
  ok(refUpdateLogs.includes('doc-update'), '修改引用写 change_log（doc-update）',
    refUpdateLogs.join(','))

  // 关系说明列是 NOT NULL DEFAULT ''：清空理由不能写 NULL、也不能报错
  await appApi.asset.upsertReference({
    root: ROOT,
    propBizId: prop3.bizId,
    characterBizId: charA.bizId,
    usage: 'face',
    description: '',
    relationBizId: createdRef.relationBizId,
  })
  const prop3Cleared = await appApi.asset.detail({
    root: ROOT, assetType: 'prop', assetBizId: prop3.bizId,
  })
  ok(prop3Cleared.references[0]?.description === null,
    '清空理由写空串、详情回 null（不触发 NOT NULL）',
    JSON.stringify(prop3Cleared.references[0]?.description))

  head('D3 删除引用：详情双向消失，关系行逻辑删除')
  const removedRef = await appApi.asset.removeReference({
    root: ROOT, relationBizId: createdRef.relationBizId,
  })
  ok(removedRef.removed === true && removedRef.relationBizId === createdRef.relationBizId,
    'asset.removeReference 返回 removed', JSON.stringify(removedRef))
  const prop3Detail3 = await appApi.asset.detail({
    root: ROOT, assetType: 'prop', assetBizId: prop3.bizId,
  })
  ok(!prop3Detail3.references.some((r) => r.relationBizId === createdRef.relationBizId),
    '删除后道具详情不再显示', String(prop3Detail3.references.length))
  const charADetail2 = await appApi.asset.detail({
    root: ROOT, assetType: 'character', assetBizId: charA.bizId,
  })
  ok(!charADetail2.referencedBy.some((r) => r.relationBizId === createdRef.relationBizId),
    '删除后角色「被引用」不再显示')
  const deletedRow = q(db,
    `SELECT deleted_at FROM doc_relationship WHERE biz_id = ?`, createdRef.relationBizId)
  ok(Number(deletedRow?.deleted_at) > 0, '关系行是逻辑删除（保留可追溯）',
    String(deletedRow?.deleted_at))
  const refDeleteLogs = db.prepare(
    `SELECT op FROM change_log WHERE entity = 'doc_relationship'`,
  ).all().map((r) => r.op)
  ok(refDeleteLogs.includes('doc-delete'), '删除引用写 change_log（doc-delete）',
    refDeleteLogs.join(','))

  // ---------------------------------------------------------------- E
  head('E1 校验：自引用 / source·target 类型 / face·body / 重复')
  const selfErr = await expectError(() => appApi.asset.upsertReference({
    root: ROOT, propBizId: prop1.bizId, characterBizId: prop1.bizId, usage: 'face',
  }))
  ok(selfErr?.code === 'assetReferenceSelf', 'source 与 target 相同 → assetReferenceSelf',
    String(selfErr?.code))
  const badUsageErr = await expectError(() => appApi.asset.upsertReference({
    root: ROOT, propBizId: prop1.bizId, characterBizId: charA.bizId, usage: 'appearance',
  }))
  ok(badUsageErr?.code === 'assetReferenceBadUsage', 'relation_type 非 face/body → assetReferenceBadUsage',
    String(badUsageErr?.code))
  const badSourceErr = await expectError(() => appApi.asset.upsertReference({
    root: ROOT, propBizId: charA.bizId, characterBizId: charB.bizId, usage: 'face',
  }))
  ok(badSourceErr?.code === 'assetReferenceSourceNotProp',
    'source 必须是存在的道具 → assetReferenceSourceNotProp', String(badSourceErr?.code))
  const badTargetErr = await expectError(() => appApi.asset.upsertReference({
    root: ROOT, propBizId: prop1.bizId, characterBizId: prop2.bizId, usage: 'face',
  }))
  ok(badTargetErr?.code === 'assetReferenceTargetNotCharacter',
    'target 必须是存在的角色 → assetReferenceTargetNotCharacter', String(badTargetErr?.code))

  // prop1 已经引用过 charA（C1 导入的关系）→ 再建一条同向边即重复
  const dupErr = await expectError(() => appApi.asset.upsertReference({
    root: ROOT, propBizId: prop1.bizId, characterBizId: charA.bizId, usage: 'body',
  }))
  ok(dupErr?.code === 'assetReferenceDuplicate',
    '同一道具重复引用同一角色 → assetReferenceDuplicate', String(dupErr?.code))
  const prop1RelRow = q(db,
    `SELECT biz_id FROM doc_relationship
     WHERE relation_kind = 'asset_reference' AND source_biz_id = ? AND deleted_at IS NULL
     ORDER BY id LIMIT 1`, prop1.bizId)
  const crossPropErr = await expectError(() => appApi.asset.upsertReference({
    root: ROOT,
    propBizId: prop2.bizId,
    characterBizId: charA.bizId,
    usage: 'face',
    relationBizId: prop1RelRow?.biz_id,
  }))
  ok(crossPropErr?.code === 'assetReferenceNotFound',
    '不能按 relationBizId 改别的道具的引用 → assetReferenceNotFound', String(crossPropErr?.code))

  head('E2 循环：已有反向边时拒绝，且不写库')
  const propCycle = await appApi.asset.create({
    root: ROOT, assetType: 'prop', name: '循环道具', description: '只用于循环校验',
  })
  // 历史脏数据 / 其它客户端写入的反向边：角色 → 道具
  db.prepare(
    `INSERT INTO doc_relationship(
       biz_id, relation_kind, source_biz_id, target_biz_id, relation_type, description, created_at)
     VALUES(?,?,?,?,?,?,?)`,
  ).run('REL_CYCLE_001', 'asset_reference', charB.bizId, propCycle.bizId, 'face', '', Date.now())
  const cycleErr2 = await expectError(() => appApi.asset.upsertReference({
    root: ROOT,
    propBizId: propCycle.bizId,
    characterBizId: charB.bizId,
    usage: 'face',
    description: '会成环',
  }))
  ok(cycleErr2?.code === 'assetReferenceCycle',
    '会形成环 → assetReferenceCycle', String(cycleErr2?.code))
  ok(Number(q(db,
    `SELECT COUNT(*) AS n FROM doc_relationship
     WHERE relation_kind = 'asset_reference' AND source_biz_id = ? AND deleted_at IS NULL`,
    propCycle.bizId).n) === 0, '成环时没有落库')

  head('F 生图页口径：detail 里的自动参考图 = 任务实际带上的图')
  const prop1DetailForGen = await appApi.asset.detail({
    root: ROOT, assetType: 'prop', assetBizId: prop1.bizId,
  })
  const prop1RefView = prop1DetailForGen.references.find((r) => r.target.bizId === charA.bizId)
  ok(prop1RefView?.image?.versionBizId === aClose.bizId,
    '道具详情 references 显示 face → closeup', String(prop1RefView?.image?.versionBizId))
  const genConsistency = await appApi.assetGen.generateImage({
    root: ROOT,
    assetType: 'prop',
    assetBizId: prop1.bizId,
    prompt: '详情里的自动参考图与实际发送一致',
    providerId: 'mock',
    modelId: 'mock-image-1',
    aspectRatio: '1:1',
    n: 1,
  })
  const genConsistencyJob = await appApi.jobs.get({
    root: ROOT, jobBizId: genConsistency.jobBizId,
  })
  const genRefIds = (genConsistencyJob.request?.referenceImages ?? []).map((r) => r.bizId)
  ok(prop1RefView?.image !== null && genRefIds.includes(prop1RefView.image.versionBizId),
    '任务快照带上详情显示的同一张自动参考图',
    `detail=${prop1RefView?.image?.versionBizId} job=${genRefIds.join(',')}`)
  ok(genConsistencyJob.request?.assetReferences?.[0]?.usage === prop1RefView?.relationType,
    '任务快照 usage 与详情 relationType 一致')

  // ---------------------------------------------------------------- G
  head('G UI 静态接线：资产页可见可改 + 生图页自动引用提示')
  const panelSrc = readFileSync(join(APP, 'src/renderer/src/AssetPanel.tsx'), 'utf8')
  const genSrc = readFileSync(join(APP, 'src/renderer/src/AssetGenPage.tsx'), 'utf8')
  const contractSrc = readFileSync(join(APP, 'src/shared/ipc-contract.ts'), 'utf8')
  /** 产品中文文案已迁入语言包；源码只检查 i18n key，中文值单独核对。 */
  const zhCN = JSON.parse(readFileSync(join(APP, 'src/shared/i18n/locales/zh-CN.json'), 'utf8'))
  const tr = (key) => key.split('.').reduce((obj, part) => (obj == null ? undefined : obj[part]), zhCN)
  ok(/activeDetail\?\.references \?\? \[\]/.test(panelSrc)
    && panelSrc.includes("t('assets.references.heading'")
    && String(tr('assets.references.heading')).includes('引用资产'),
    '道具详情用 activeDetail.references 展示「引用资产」')
  ok(panelSrc.includes("t('assets.references.empty')") && tr('assets.references.empty') === '未引用角色'
    && /activeDetail\?\.referencedBy \?\? \[\]/.test(panelSrc)
    && panelSrc.includes("t('assets.referencedBy.heading'")
    && String(tr('assets.referencedBy.heading')).startsWith('被引用'),
  '无引用显示「未引用角色」；角色详情展示「被引用」')
  ok(/asset\.upsertReference/.test(panelSrc) && /asset\.removeReference/.test(panelSrc),
    '资产页提供修改 / 删除引用（走 window.api）')
  ok(panelSrc.includes("t('assets.references.editor.target')")
    && panelSrc.includes("t('assets.references.editor.reason')")
    && tr('assets.references.editor.target') === '目标角色'
    && tr('assets.references.editor.reason') === '引用理由'
    && panelSrc.includes('<option value="face">')
    && panelSrc.includes('<option value="body">'),
  '引用编辑表单有角色选择 + face/body + 理由')
  ok(/detail\?\.references/.test(genSrc)
    && genSrc.includes("t('assetGen.right.manualRefsPrefix')")
    && genSrc.includes("t('assetGen.right.autoRefsPrefix')")
    && genSrc.includes("t('assetGen.right.sendPrefix')")
    && String(tr('assetGen.right.manualRefsPrefix')).includes('手动参考')
    && String(tr('assetGen.right.autoRefsPrefix')).includes('自动引用')
    && String(tr('assetGen.right.sendPrefix')).includes('本次将发送'),
  '生图页显示手动参考 N / 自动引用 M / 本次将发送张数')
    ok(genSrc.includes("t('assetGen.right.autoRefNoAdopted')")
      && String(tr('assetGen.right.autoRefNoAdopted')).includes('角色还没有可用已采用图，生成会失败'),
    '自动引用为空但有 relation → 提示缺图会报错（与 assetReferenceMissing 一致）')
  ok(/references: AssetReferenceView\[\]/.test(contractSrc) &&
    /referencedBy: AssetReferenceView\[\]/.test(contractSrc),
  'AssetDetail 契约带 references / referencedBy')
  ok(contractSrc.includes("'asset.upsertReference'") &&
    contractSrc.includes("'asset.removeReference'"),
  '两条命令进契约 CommandMap')
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
} finally {
  try { mockAdapter.setResultFormat('url') } catch { /* ignore */ }
  try { closeAllSessions() } catch { /* ignore */ }
  try { rmSync(OUT, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— asset_reference：规范 / 导入校验 / 生成参考图 / 引用 CRUD / 详情正反向 / 生图页提示')
