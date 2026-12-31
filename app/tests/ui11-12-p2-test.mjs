#!/usr/bin/env node
/**
 * UI-11 / UI-12 P2 自检（第 6 波：U11-01 ~ U11-04、U12-05 / U12-09 / U12-11 / U12-12）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/ui11-12-p2-test.mjs
 *
 * 覆盖：
 *   U11-01 批量导出（跨项目一次目标目录、同名不覆盖）/ 批量删除（引用检查、逐条独立）
 *   U11-02 右键菜单复用同一批动作（由渲染层调用，这里验证被复用的领域能力）
 *   U11-03 来源细分：外部导入 / 资产图片 / 镜头图片 / 其他 / 生成 / 未知
 *   U11-04 选择纯函数：单选 / Ctrl / Shift / 全选当前页
 *   U12-05 底部操作栏与两栏布局由界面验收；这里验证计划数据仍完整
 *   U12-09 预检：缺时长（阻止）/ 缺失文件（阻止）/ 未采用（提示）/ 命名冲突（提示）/
 *          目录不可写（阻止 + 明确权限提示）
 *   U12-11 交付记录六态（queued / running / done / partial / failed / interrupted）
 *   U12-12 右栏配置持久化（范围 / 内容 / 命名 / 最新目录；按项目分开、坏值回落）
 *
 * 只写工作区 `.cache/`，测完删除；不碰 app/.userdata、%APPDATA%。
 */

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const CACHE = join(process.cwd(), '.cache')
const DATA = join(CACHE, 'ui1112-data-' + Date.now())
mkdirSync(DATA, { recursive: true })
const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'w', version: '0', dataDir: DATA })

const { appApi, closeAllSessions, sessionDb } = await import('../src/main/api/index.ts')
const select = await import('../src/renderer/src/media-library-select.ts')
const config = await import('../src/renderer/src/export-config.ts')

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) {
    pass += 1
    console.log('  ✅ ' + name + (detail === undefined ? '' : '　' + detail))
  } else {
    fail += 1
    fails.push(name)
    console.log('  ❌ ' + name + (detail === undefined ? '' : '　' + detail))
  }
}
const head = (t) => console.log('\n' + t)

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
function pngVariant(i) {
  const buf = Buffer.from(PNG)
  buf[buf.length - 1] = (buf[buf.length - 1] + i + 1) & 0xff
  return buf
}

const ROOT_A = join(CACHE, 'ui1112-a-' + Date.now())
const ROOT_B = join(CACHE, 'ui1112-b-' + Date.now())
const ROOT_C = join(CACHE, 'ui1112-c-' + Date.now())
const OUT = join(CACHE, 'ui1112-out-' + Date.now())
const FIX = join(CACHE, 'ui1112-fix-' + Date.now())
const ROOTS = [ROOT_A, ROOT_B, ROOT_C, OUT, FIX]

for (const d of ROOTS) rmSync(d, { recursive: true, force: true })
for (const d of [ROOT_A, ROOT_B, ROOT_C, OUT, FIX]) mkdirSync(d, { recursive: true })

function fixture(name, bytes) {
  const p = join(FIX, name)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, bytes)
  return p
}

const FILE_PLAIN = fixture('plain.png', pngVariant(1))
const FILE_OTHER = fixture('plain.txt', Buffer.from('UI11 source-kind text'))
const FILE_CHAR = fixture('char.png', pngVariant(2))
const FILE_SHOT = fixture('shot.png', pngVariant(3))
const FILE_GEN = fixture('gen.png', pngVariant(4))
const FILE_UNK = fixture('unknown.png', pngVariant(5))
const FILE_TRASH_A = fixture('trash-a.png', pngVariant(6))
const FILE_KEEP_REF = fixture('keep-ref.png', pngVariant(7))
const FILE_TRASH_B = fixture('trash-b.png', pngVariant(8))
const FILE_EXPORT_A = fixture('same.png', pngVariant(9))
const FILE_EXPORT_B = fixture('second/same.png', pngVariant(10))
const FILE_GONE = fixture('gone.png', pngVariant(11))

try {
  head('① 建工程 + 导入素材')
  const projectA = await appApi.project.create({ root: ROOT_A, name: 'P2甲工程' })
  const projectB = await appApi.project.create({ root: ROOT_B, name: 'P2乙工程' })
  const projectC = await appApi.project.create({ root: ROOT_C, name: 'P2交付工程' })
  ok(projectA.root === ROOT_A && projectB.root === ROOT_B && projectC.root === ROOT_C, '三个测试工程已创建')

  const impA = await appApi.mediaLibrary.importFiles({
    projectPath: ROOT_A,
    files: [FILE_PLAIN, FILE_OTHER, FILE_GEN, FILE_UNK],
  })
  const bizOf = (imp, suffix) => imp.files.find((f) => f.file.endsWith(suffix))?.bizId ?? ''
  ok(impA.imported === 4, '甲工程导入 4 个素材', JSON.stringify(impA.files))

  const character = await appApi.asset.create({ root: ROOT_A, assetType: 'character', name: 'P2角色' })
  const charImport = await appApi.asset.importImages({
    root: ROOT_A, assetType: 'character', assetBizId: character.bizId, files: [FILE_CHAR],
  })
  const episode = await appApi.workbench.createEpisode({ root: ROOT_A, title: 'P2集' })
  const scene = await appApi.workbench.createScene({
    root: ROOT_A, episodeBizId: episode.episodeBizId, name: 'P2场',
  })
  const shot = await appApi.workbench.createShot({
    root: ROOT_A, episodeBizId: episode.episodeBizId, sceneOccurrenceBizId: scene.sceneOccurrenceBizId,
    duration: 2,
  })
  const shotImport = await appApi.asset.importImages({
    root: ROOT_A, assetType: 'shot', assetBizId: shot.shotBizId, files: [FILE_SHOT],
  })
  ok(charImport.imported === 1 && shotImport.imported === 1, '角色 / 镜头各导入一张图')

  // 直接改登记值，验证派生逻辑对「生成 / 未知」的兜底（不新增存储列）
  const dbA = sessionDb(ROOT_A)
  dbA.prepare(`UPDATE doc_media_file SET source_type = 'generated' WHERE file_name = 'gen.png'`).run()
  dbA.prepare(`UPDATE doc_media_file SET source_type = '' WHERE file_name = 'unknown.png'`).run()

  head('② U11-03 来源细分：外部导入 / 其他 / 资产图片 / 镜头图片 / 生成 / 未知')
  const rowsA = (await appApi.mediaLibrary.list({ projectPath: ROOT_A, limit: 100 })).rows
  const kindOf = (name) => rowsA.find((r) => r.fileName === name)?.sourceKind ?? '(missing)'
  ok(kindOf('plain.png') === 'imported', '外部导入 → imported', kindOf('plain.png'))
  ok(kindOf('plain.txt') === 'other', 'txt → other', kindOf('plain.txt'))
  ok(kindOf('char.png') === 'asset_image', '角色参考图 → asset_image', kindOf('char.png'))
  ok(kindOf('shot.png') === 'shot_image', '镜头图 → shot_image', kindOf('shot.png'))
  ok(kindOf('gen.png') === 'generated', '生成但未细分 → generated', kindOf('gen.png'))
  ok(kindOf('unknown.png') === 'unknown', '登记值缺失 → unknown', kindOf('unknown.png'))

  const importedOnly = await appApi.mediaLibrary.list({
    projectPath: ROOT_A, sourceKind: 'imported', limit: 100,
  })
  ok(importedOnly.total === 1 && importedOnly.rows[0].fileName === 'plain.png',
    '来源筛选「外部导入」→ 只命中未归属的导入文件', String(importedOnly.total))
  const assetOnly = await appApi.mediaLibrary.list({
    projectPath: ROOT_A, sourceKind: 'asset_image', limit: 100,
  })
  ok(assetOnly.total === 1 && assetOnly.rows[0].fileName === 'char.png',
    '来源筛选「资产图片」→ 只命中资产参考图', String(assetOnly.total))
  const unknownOnly = await appApi.mediaLibrary.list({
    projectPath: ROOT_A, sourceKind: 'unknown', limit: 100,
  })
  ok(unknownOnly.total === 1 && unknownOnly.rows[0].fileName === 'unknown.png',
    '来源筛选「未知来源」→ 只命中登记值缺失', String(unknownOnly.total))

  head('③ U11-01 批量删除：引用检查（有引用拒绝、无引用删除、文件保留）')
  const impTrashA = await appApi.mediaLibrary.importFiles({
    projectPath: ROOT_A, files: [FILE_TRASH_A, FILE_KEEP_REF],
  })
  const impTrashB = await appApi.mediaLibrary.importFiles({
    projectPath: ROOT_B, files: [FILE_TRASH_B],
  })
  const trashABiz = bizOf(impTrashA, 'trash-a.png')
  const keepBiz = bizOf(impTrashA, 'keep-ref.png')
  const trashBBiz = bizOf(impTrashB, 'trash-b.png')
  const keepDetail = await appApi.mediaLibrary.detail({
    projectPath: ROOT_A, fileBizId: keepBiz,
  })
  // keep-ref 挂到角色上，制造引用
  await appApi.asset.importImages({
    root: ROOT_A, assetType: 'character', assetBizId: character.bizId, files: [FILE_KEEP_REF],
  })
  const trashBatch = await appApi.mediaLibrary.trashBatch({
    items: [
      { projectPath: ROOT_A, fileBizId: trashABiz },
      { projectPath: ROOT_A, fileBizId: keepBiz },
      { projectPath: ROOT_B, fileBizId: trashBBiz },
      { projectPath: ROOT_A, fileBizId: trashABiz },
    ],
  })
  ok(trashBatch.deleted.length === 2 && trashBatch.refused.length === 1,
    '批量删除：2 个删除 + 1 个引用拒绝，重复条目去重',
    `deleted=${trashBatch.deleted.length} refused=${trashBatch.refused.length}`)
  ok(trashBatch.refused[0]?.bizId === keepBiz && Number(trashBatch.refused[0]?.refCount) >= 1,
    '引用拒绝项带素材 ID 与引用计数', JSON.stringify(trashBatch.refused[0]))
  ok(existsSync(keepDetail.absPath), '有引用被拒绝后文件仍在磁盘')
  const deletedList = await appApi.mediaLibrary.list({ lifecycle: 'deleted', limit: 100 })
  ok(deletedList.total === 2, '批量删除后回收站 2 条', String(deletedList.total))
  const keepAfter = await appApi.mediaLibrary.detail({ projectPath: ROOT_A, fileBizId: keepBiz })
  ok(keepAfter.row.lifecycle === 'active', '引用拒绝项生命周期未变')

  head('④ U11-01 批量导出：跨项目一次目标目录、同名不覆盖、缺失明确失败')
  const impExpA = await appApi.mediaLibrary.importFiles({
    projectPath: ROOT_A, files: [FILE_EXPORT_A, FILE_GONE],
  })
  const impExpB = await appApi.mediaLibrary.importFiles({
    projectPath: ROOT_B, files: [FILE_EXPORT_B],
  })
  const expABiz = bizOf(impExpA, 'same.png')
  const goneBiz = bizOf(impExpA, 'gone.png')
  const expBBiz = bizOf(impExpB, 'same.png')
  const goneDetail = await appApi.mediaLibrary.detail({ projectPath: ROOT_A, fileBizId: goneBiz })
  rmSync(goneDetail.absPath, { force: true })

  const exportBatch = await appApi.mediaLibrary.exportBatch({
    groups: [
      { projectPath: ROOT_A, fileBizIds: [expABiz, goneBiz] },
      { projectPath: ROOT_B, fileBizIds: [expBBiz] },
    ],
    targetDir: OUT,
  })
  ok(exportBatch.exported.length === 2 && exportBatch.failed.length === 1,
    '批量导出：2 成功 + 1 缺失失败', `exported=${exportBatch.exported.length} failed=${exportBatch.failed.length}`)
  ok(exportBatch.exported.every((e) => e.projectPath === ROOT_A || e.projectPath === ROOT_B),
    '导出结果带所属项目', JSON.stringify(exportBatch.exported.map((e) => e.projectPath)))
  ok(exportBatch.exported.some((e) => e.fileName === 'same.png')
    && exportBatch.exported.some((e) => e.fileName === 'same (1).png'),
    '同名文件自动加序号、不覆盖', exportBatch.exported.map((e) => e.fileName).join(' / '))
  ok(exportBatch.exported.every((e) => existsSync(e.targetPath)), '批量导出文件真实落盘')
  ok(exportBatch.failed[0]?.bizId === goneBiz && exportBatch.failed[0]?.reason.includes('缺失'),
    '缺失文件逐条明确失败', exportBatch.failed[0]?.reason)

  head('⑤ U11-01/U11-04 选择纯函数：单选 / Ctrl / Shift / 全选当前页')
  const keys = ['a', 'b', 'c', 'd']
  const plain = select.selectionAfterClick({ b: true }, keys, 'b', 'd')
  ok(select.selectedCount(plain.selected) === 1 && plain.selected.d === true,
    '单击 → 只选目标', JSON.stringify(plain.selected))
  const ctrl = select.selectionAfterClick({ b: true }, keys, 'b', 'd', { toggle: true })
  ok(select.selectedCount(ctrl.selected) === 2 && ctrl.selected.b && ctrl.selected.d,
    'Ctrl 单击 → 追加切换', JSON.stringify(ctrl.selected))
  const ctrlOff = select.selectionAfterClick({ b: true, d: true }, keys, 'd', 'b', { toggle: true })
  ok(!ctrlOff.selected.b && ctrlOff.selected.d, 'Ctrl 再点 → 取消该项')
  const range = select.selectionAfterClick({ a: true }, keys, 'a', 'c', { range: true })
  ok(select.selectedCount(range.selected) === 3 && range.selected.a && range.selected.c,
    'Shift 单击 → 连续区间并入选择', JSON.stringify(range.selected))
  const all = select.togglePage({}, keys)
  ok(select.isPageSelected(all, keys) && select.selectedCount(all) === 4, '全选当前页 → 4 个')
  const none = select.togglePage(all, keys)
  ok(!select.isPageSelected(none, keys) && select.selectedCount(none) === 0, '再点全选 → 取消本页')

  head('⑥ U12-12 右栏配置持久化：范围 / 内容 / 命名 / 目录，按项目分开')
  const storage = new Map()
  const fake = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, v),
  }
  const written = config.writeExportConfig(fake, ROOT_A, {
    scope: 'episode',
    episodeBizId: 'EP001',
    shotBizIds: ['S1', 'S2'],
    content: { image: true, video: false, assets: false, otherMedia: true, projectDocs: true },
    versionMode: 'manual',
    namingMode: 'original',
    targetDir: 'D:/交付',
    otherMediaIds: ['OTH_1'],
  })
  const read = config.readExportConfig(fake, ROOT_A)
  ok(written === true && read.scope === 'episode' && read.episodeBizId === 'EP001',
    '范围 / 分集可持久化', JSON.stringify(read))
  ok(read.content.image === true && read.content.video === false && read.content.projectDocs === true,
    '内容勾选可持久化', JSON.stringify(read.content))
  ok(read.namingMode === 'original' && read.versionMode === 'manual' && read.targetDir === 'D:/交付',
    '命名 / 版本 / 最近目录可持久化')
  const otherProject = config.readExportConfig(fake, ROOT_B)
  ok(otherProject.scope === 'project' && otherProject.namingMode === 'unified',
    '不同项目互不污染（回落到默认值）', JSON.stringify(otherProject))
  const broken = new Map([[config.exportConfigKey(ROOT_C), '{not json']])
  const brokenRead = config.readExportConfig({
    getItem: (k) => broken.get(k) ?? null,
    setItem: () => {},
  }, ROOT_C)
  ok(brokenRead.scope === 'project' && brokenRead.content.image === true,
    '坏 JSON → 回落默认值，不弄坏页面')
  const badEnum = config.parseExportConfig(JSON.stringify({
    scope: 'nonsense', versionMode: 'x', namingMode: 'y', content: { image: 'x' },
  }))
  ok(badEnum.scope === 'project' && badEnum.versionMode === 'default'
    && badEnum.namingMode === 'unified' && badEnum.content.image === true,
    '非法枚举逐项回落，布尔值不冒充', JSON.stringify(badEnum))

  head('⑦ U12-09 预检：命名冲突 / 未采用（提示）')
  const ep = await appApi.workbench.createEpisode({ root: ROOT_C, episodeNumber: 1, title: '交付集' })
  const sc1 = await appApi.workbench.createScene({
    root: ROOT_C, episodeBizId: ep.episodeBizId, sceneNumber: 1, name: '场一',
  })
  const sc2 = await appApi.workbench.createScene({
    root: ROOT_C, episodeBizId: ep.episodeBizId, sceneNumber: 2, name: '场二',
  })
  const shot1 = await appApi.workbench.createShot({
    root: ROOT_C, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc1.sceneOccurrenceBizId,
    shotNumber: 1, duration: 2,
  })
  const shot2 = await appApi.workbench.createShot({
    root: ROOT_C, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc1.sceneOccurrenceBizId,
    shotNumber: 2, duration: 2,
  })
  const shot3 = await appApi.workbench.createShot({
    root: ROOT_C, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc2.sceneOccurrenceBizId,
    shotNumber: 3, duration: 2,
  })
  // 两个镜头各导入同名 same.png（不同场 → 同目录同名冲突要在预检里提示）
  const sameA = fixture('d1/same.png', pngVariant(21))
  const sameB = fixture('d2/same.png', pngVariant(22))
  const sameC = fixture('d3/candidate.png', pngVariant(23))
  const img1 = await appApi.asset.importImages({
    root: ROOT_C, assetType: 'shot', assetBizId: shot1.shotBizId, files: [sameA],
  })
  const img2 = await appApi.asset.importImages({
    root: ROOT_C, assetType: 'shot', assetBizId: shot2.shotBizId, files: [sameB],
  })
  await appApi.asset.importImages({
    root: ROOT_C, assetType: 'shot', assetBizId: shot3.shotBizId, files: [sameC],
  })
  const dbC = sessionDb(ROOT_C)
  for (const [shotId, imp] of [[shot1.shotBizId, img1], [shot2.shotBizId, img2]]) {
    const row = dbC.prepare(
      `SELECT biz_id FROM doc_media_version WHERE asset_type = 'shot' AND asset_biz_id = ? LIMIT 1`,
    ).get(shotId)
    await appApi.asset.adopt({ root: ROOT_C, versionBizId: row.biz_id })
    await appApi.asset.setDefault({ root: ROOT_C, versionBizId: row.biz_id })
  }
  const selection = { image: true, video: false, assets: false, otherMedia: false, projectDocs: false }
  const planConflict = await appApi.export.plan({
    root: ROOT_C, scope: 'project', selection, versionMode: 'default',
    namingMode: 'original', targetDir: OUT,
  })
  const conflictWarn = planConflict.warnings.find((w) => w.kind === 'nameConflict')
  ok(Boolean(conflictWarn) && planConflict.stats.nameConflicts >= 1,
    '预检提示命名冲突（保留原名时同目录同名）', JSON.stringify(conflictWarn ?? null))
  ok(planConflict.errors.length === 0 && planConflict.canExport === true,
    '命名冲突是提示项，不阻止导出（自动加 -2）', JSON.stringify(planConflict.errors))
  const noDefaultWarn = planConflict.warnings.find(
    (w) => w.kind === 'noDefault' && w.assetBizId === shot3.shotBizId,
  )
  ok(Boolean(noDefaultWarn), '未采用的镜头 → 提示项（不阻断）', JSON.stringify(noDefaultWarn ?? null))

  head('⑧ U12-09 预检：目录不可写 → 阻止项 + 明确权限提示')
  const targetFile = join(FIX, 'not-a-dir.txt')
  writeFileSync(targetFile, 'x')
  const planBadDir = await appApi.export.plan({
    root: ROOT_C, scope: 'project', selection, versionMode: 'default',
    namingMode: 'unified', targetDir: targetFile,
  })
  const dirIssue = planBadDir.errors.find((e) => e.kind === 'dirNotWritable')
  ok(Boolean(dirIssue) && planBadDir.canExport === false, '目录不可写 → 阻止项', JSON.stringify(dirIssue ?? null))
  ok(Boolean(dirIssue) && dirIssue.message.includes('不可写') && dirIssue.message.includes('权限'),
    '权限提示明确（不只报路径）', dirIssue?.message)
  let runError = null
  try {
    await appApi.export.run({
      root: ROOT_C, scope: 'project', selection, versionMode: 'default',
      namingMode: 'unified', targetDir: targetFile,
    })
  } catch (e) {
    runError = e
  }
  ok(Boolean(runError) && String(runError.message).includes('不可写'),
    '导出前再校验，失败不静默', runError?.message)

  head('⑨ U12-09 预检：缺时长 / 缺失文件 → 阻止项')
  dbC.prepare(`UPDATE doc_shot SET duration = NULL WHERE biz_id = ?`).run(shot1.shotBizId)
  const planNoDuration = await appApi.export.plan({
    root: ROOT_C, scope: 'project', selection, versionMode: 'default',
    namingMode: 'unified', targetDir: OUT,
  })
  const durationIssue = planNoDuration.errors.find(
    (e) => e.kind === 'durationMissing' && e.assetBizId === shot1.shotBizId,
  )
  ok(Boolean(durationIssue) && planNoDuration.canExport === false,
    '缺时长 → 阻止项（不静默补 0）', durationIssue?.message)

  const shot2Version = dbC.prepare(
    `SELECT v.biz_id AS vid, f.rel_path AS rel
     FROM doc_media_version v JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
     WHERE v.asset_type = 'shot' AND v.asset_biz_id = ? AND v.deleted_at IS NULL LIMIT 1`,
  ).get(shot2.shotBizId)
  rmSync(join(ROOT_C, ...String(shot2Version.rel).split('/')), { force: true })
  const planMissing = await appApi.export.plan({
    root: ROOT_C, scope: 'project', selection, versionMode: 'default',
    namingMode: 'unified', targetDir: OUT,
  })
  const missingIssue = planMissing.errors.find(
    (e) => e.kind === 'missingFile' && e.assetBizId === shot2.shotBizId,
  )
  ok(Boolean(missingIssue) && planMissing.canExport === false,
    '源文件缺失 → 阻止项', missingIssue?.message)

  head('⑩ U12-11 交付记录六态：等待 / 运行 / 完成 / 部分失败 / 失败 / 已中断')
  const statuses = ['queued', 'running', 'done', 'partial', 'failed', 'interrupted']
  const insert = dbC.prepare(
    `INSERT INTO doc_export(
       biz_id, package_name, scope, content, version_mode, naming_mode, target_dir, status,
       total, succeeded, failed, skipped, manifest_path, created_at, finished_at
     ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,NULL,?,NULL)`,
  )
  statuses.forEach((status, i) => {
    insert.run(
      `EXP_9${i}00${i + 1}`, `六态记录 ${status}`, 'project', '{"image":true,"video":false,"assets":false,"otherMedia":false,"projectDocs":false}',
      'default', 'unified', join(OUT, `pkg-${status}`), status,
      2, status === 'done' ? 2 : 0, status === 'failed' ? 2 : 0, 0,
      Date.now() + i,
    )
  })
  const records = await appApi.export.records({ root: ROOT_C })
  const got = new Set(records.map((r) => r.status))
  ok(statuses.every((s) => got.has(s)), '交付记录覆盖六态', [...got].join(','))
  ok(records.find((r) => r.status === 'interrupted')?.packageName.includes('六态记录'),
    '已中断记录可在列表里找到续跑入口')
} finally {
  closeAllSessions()
  for (const d of ROOTS) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
  try { rmSync(DATA, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— UI-11 批量/来源/选择 + UI-12 预检/状态/配置持久化成立')
