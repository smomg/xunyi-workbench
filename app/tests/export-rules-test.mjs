#!/usr/bin/env node
/**
 * 交付规划规则测试（取代过期 ui12/export-more 的结构断言）
 * 覆盖：R-015 默认选择、候选不选、预检告警、手动版本、不改默认。
 */
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const CACHE = join(process.cwd(), '.cache')
const DATA = join(CACHE, 'exp-data-' + Date.now())
mkdirSync(DATA, { recursive: true })
const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'w', version: '0', dataDir: DATA })
const { appApi } = await import('../src/main/api/index.ts')
const { sessionDb } = await import('../src/main/api/session.ts')
const { exportPackage, planExport } = await import('../src/main/project/export.ts')
const { setFreeSpaceProbeForTest } = await import('../src/main/jobs/disk-space.ts')

let pass = 0, fail = 0
const ok = (c, n, d) => { if (c) { pass++; console.log('  ✅ ' + n + (d ? '　' + d : '')) } else { fail++; console.log('  ❌ ' + n + (d ? '　' + d : '')) } }

const ROOT = join(CACHE, 'exp-root-' + Date.now())
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

try {
  await appApi.project.create({ root: ROOT, name: '交付规则' })
  const file = ROOT + '/docs.json'
  writeFileSync(file, JSON.stringify({
    episodes: [{ episode_id: 'TMP_EPISODE_001', episode_number: 1, title: '第一集' }],
    characters: [{ character_id: 'TMP_CHARACTER_001', name: '林晚' }],
    shots: [
      { shot_id: 'TMP_SHOT_001', episode_id: 'TMP_EPISODE_001', shot_number: 1, shot_description: '镜一', duration: 2 },
      { shot_id: 'TMP_SHOT_002', episode_id: 'TMP_EPISODE_001', shot_number: 2, shot_description: '镜二', duration: 2 },
    ],
    scenes: [], props: [], prompts: [], issues: [], scripts: [], scene_occurrences: [],
  }), 'utf8')
  const pv = await appApi.docImport.preview({ root: ROOT, filePath: file })
  await appApi.docImport.commit({ root: ROOT, packageId: pv.packageId })

  const shots = await appApi.workbench.listShots({ root: ROOT })
  const s1 = shots[0].shotBizId
  const s2 = shots[1].shotBizId

  // 两个镜头各导入一张图（候选）。迁移 48 起 sha256 全库唯一：
  // 两张图必须是不同内容（同长度不同字节），否则会被识别为同一身份、共用一个文件。
  const shotBytes = new Map()
  for (const [i, s] of [s1, s2].entries()) {
    const bytes = Buffer.from(PNG)
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] + i + 1) & 0xff
    shotBytes.set(s, bytes)
    const img = ROOT + '/img-' + s + '.png'
    writeFileSync(img, bytes)
    await appApi.asset.importImages({ root: ROOT, assetType: 'shot', assetBizId: s, files: [img] })
  }
  // 只采用/默认镜头1
  const db = sessionDb(ROOT)
  const v1 = db.prepare(`SELECT biz_id FROM doc_media_version WHERE asset_type='shot' AND asset_biz_id=?`).get(s1).biz_id
  const v2 = db.prepare(`SELECT biz_id FROM doc_media_version WHERE asset_type='shot' AND asset_biz_id=?`).get(s2).biz_id
  await appApi.asset.adopt({ root: ROOT, versionBizId: v1 })
  await appApi.asset.setDefault({ root: ROOT, versionBizId: v1 })

  const selAll = { image: true, video: false, assets: false, otherMedia: false, projectDocs: false }
  const plan = await appApi.export.plan({ root: ROOT, scope: 'project', selection: selAll, versionMode: 'default' })
  const vids = plan.items.map((i) => i.versionBizId ?? i.versionId)
  ok(vids.includes(v1), '默认计划包含当前采用/默认图', JSON.stringify(vids))
  ok(!vids.includes(v2), '候选图不进入默认交付', JSON.stringify(vids))
  // U12-03：默认统一交付命名 = EP01_SC01_SH001_IMAGE_V01.ext（目录仍是集 / 场）
  const planItem1 = plan.items.find((i) => (i.versionBizId ?? i.versionId) === v1)
  ok(planItem1?.destRelPath === '01_分镜图片/第01集/第01场/EP01_SC01_SH001_IMAGE_V01.png'
    && planItem1?.fileName === 'EP01_SC01_SH001_IMAGE_V01.png',
  '交付路径按集 / 场 / 镜头 + 统一命名', planItem1?.destRelPath)
  ok(plan.items.every((i) => i.mediaFileBizId && (i.sourceType === 'imported' || i.sourceType === 'generated')),
    '每条计划都带素材 ID 与来源（§12.2）')
  ok(plan.warnings.some((w) => String(w.kind) === 'unaudited' || String(w.kind) === 'noDefault'),
    '预检出现未审核/无默认告警', JSON.stringify(plan.warnings.map((w) => w.kind)))

  const manual = await appApi.export.plan({
    root: ROOT, scope: 'project', selection: selAll, versionMode: 'manual', manualVersions: [v2],
  })
  ok(manual.items.length === 0, '手动选候选版本 → 不导出', JSON.stringify(manual.items.length))

  // 手动选择其他已采用版本（把 v2 先采用）
  await appApi.asset.adopt({ root: ROOT, versionBizId: v2 })
  const manual2 = await appApi.export.plan({
    root: ROOT, scope: 'project', selection: selAll, versionMode: 'manual', manualVersions: [v2],
  })
  ok(manual2.items.some((i) => (i.versionBizId ?? i.versionId) === v2), '手动选已采用非默认版本可导出',
    JSON.stringify(manual2.items.map((i) => i.versionBizId ?? i.versionId)))
  const planItem2 = manual2.items.find((i) => (i.versionBizId ?? i.versionId) === v2)
  ok(planItem2?.destRelPath === '01_分镜图片/第01集/第01场/EP01_SC01_SH002_IMAGE_V01.png',
    '第二镜交付路径 = EP01_SC01_SH002_IMAGE_V01.png', planItem2?.destRelPath)
  const after = db.prepare(`SELECT biz_id FROM doc_media_version WHERE is_default=1 AND asset_type='shot'`).all()
  ok(after.length === 1 && after[0].biz_id === v1, '手动导出不改变默认指针', JSON.stringify(after))

  // ---- 预检分级 / 总大小 / 剩余空间 / 再次交付 / 只重试失败项 ----
  const OUT = ROOT + '/out'
  mkdirSync(OUT, { recursive: true })
  const relOf = (bizId) => db
    .prepare(`SELECT f.rel_path AS rel_path FROM doc_media_version v
              JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id WHERE v.biz_id = ?`)
    .get(bizId).rel_path

  const selImg = { image: true, video: false, assets: false, otherMedia: false, projectDocs: false }
  const planSize = await appApi.export.plan({
    root: ROOT, scope: 'project', selection: selImg, versionMode: 'manual',
    manualVersions: [v1, v2], packageName: '规则测试交付', targetDir: OUT,
  })
  ok(planSize.totalBytes === PNG.length * 2, '预计总大小按实际文件字节汇总', String(planSize.totalBytes))
  ok(planSize.freeBytes === null || planSize.freeBytes > 0, '目标磁盘剩余空间可读 / 未知不假装', String(planSize.freeBytes))
  ok(planSize.canExport === true && planSize.errors.length === 0, '无阻止项 → 可导出')

  // 空间不足 → 阻止（用容量探针注入，不真把盘写满）
  setFreeSpaceProbeForTest(() => 1)
  const noSpace = await appApi.export.plan({
    root: ROOT, scope: 'project', selection: selImg, versionMode: 'manual',
    manualVersions: [v1, v2], packageName: '规则测试交付', targetDir: OUT,
  })
  setFreeSpaceProbeForTest(null)
  ok(noSpace.errors.some((e) => e.kind === 'noSpace') && noSpace.canExport === false,
    '磁盘剩余空间不足 → 阻止导出', JSON.stringify(noSpace.errors.map((e) => e.kind)))
  ok(/空间不足/.test(noSpace.errors.find((e) => e.kind === 'noSpace')?.message ?? ''),
    '空间不足提示含所需 / 剩余')

  // 目标目录不可写（给了一个文件路径）→ error
  writeFileSync(ROOT + '/not-a-dir.txt', 'x')
  const badDir = await appApi.export.plan({
    root: ROOT, scope: 'project', selection: selImg, versionMode: 'manual',
    manualVersions: [v1, v2], packageName: '规则测试交付', targetDir: ROOT + '/not-a-dir.txt',
  })
  ok(badDir.errors.some((e) => e.kind === 'dirNotWritable') && badDir.canExport === false,
    '交付目录不可写 → 阻止导出', JSON.stringify(badDir.errors.map((e) => e.kind)))

  const rel2 = relOf(v2)
  rmSync(ROOT + '/' + rel2, { force: true })
  const blocked = await appApi.export.plan({
    root: ROOT, scope: 'project', selection: selImg, versionMode: 'manual',
    manualVersions: [v1, v2], packageName: '规则测试交付', targetDir: OUT,
  })
  ok(blocked.errors.some((e) => e.kind === 'missingFile'), '源文件缺失 → 阻止级 error',
    JSON.stringify(blocked.errors.map((e) => e.kind)))
  ok(blocked.canExport === false, '有阻止项 → canExport=false')

  const runBlocked = await (async () => {
    try {
      await appApi.export.run({
        root: ROOT, scope: 'project', selection: selImg, versionMode: 'manual',
        manualVersions: [v1, v2], packageName: '规则测试交付', targetDir: OUT,
      })
      return null
    } catch (e) { return e }
  })()
  ok(runBlocked?.code === 'precheckFailed', '预检阻止时 export.run 拒绝执行', runBlocked?.code)

  // 领域层模拟「复制到一半失败」：plan 之后源文件消失
  const partial = await exportPackage(db, ROOT, planSize, OUT)
  ok(partial.status === 'partial' && partial.failed === 1, '复制失败记部分失败', `${partial.status}/${partial.failed}`)
  ok(existsSync(partial.packageDir), '交付目录已创建', partial.packageDir)

  writeFileSync(ROOT + '/' + rel2, shotBytes.get(s2)) // 恢复源文件后只重试失败项
  const retry = await appApi.export.run({ root: ROOT, fromExportId: partial.exportId, retryFailedOnly: true })
  ok(retry.status === 'done' && retry.succeeded === 1, '只重试失败项成功', `${retry.status}/${retry.succeeded}`)
  ok(retry.retryOfExportId === partial.exportId, '重试记录指向原记录', String(retry.retryOfExportId))
  ok(retry.packageDir === partial.packageDir, '重试写回同一交付目录')
  const recs = await appApi.export.records({ root: ROOT })
  const oldRec = recs.find((r) => r.id === partial.exportId)
  ok(oldRec?.status === 'partial', '原记录保持部分失败不动', oldRec?.status)

  const detail = await appApi.export.recordDetail({ root: ROOT, exportId: partial.exportId })
  ok(detail.rerun.packageName === '规则测试交付' && detail.rerun.versionMode === 'manual'
    && detail.rerun.manualVersions.length === 2, '记录保存再次交付所需配置',
  JSON.stringify(detail.rerun.manualVersions))
  ok(detail.rerun.targetDir.replace(/\\/g, '/') === OUT.replace(/\\/g, '/'), '再次交付的输出目录 = 原包父目录', detail.rerun.targetDir)

  const redo = await appApi.export.run({
    root: ROOT, scope: detail.rerun.scope, selection: detail.rerun.content,
    versionMode: detail.rerun.versionMode, manualVersions: detail.rerun.manualVersions,
    otherMediaIds: detail.rerun.otherMediaIds, packageName: detail.rerun.packageName,
    targetDir: detail.rerun.targetDir, fromExportId: partial.exportId,
  })
  ok(redo.packageDir !== partial.packageDir && existsSync(partial.packageDir),
    '再次交付自动换新目录，不覆盖历史包', redo.packageDir)
  ok(redo.succeeded === 2, '再次交付按历史版本选择导出', String(redo.succeeded))

  console.log('\n通过 ' + pass + ' / 失败 ' + fail)
  process.exitCode = fail === 0 ? 0 : 1
} catch (e) {
  console.error(e)
  process.exitCode = 1
} finally {
  try { rmSync(ROOT, { recursive: true, force: true }) } catch {}
  try { rmSync(DATA, { recursive: true, force: true }) } catch {}
}
