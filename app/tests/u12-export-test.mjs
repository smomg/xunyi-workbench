#!/usr/bin/env node
/**
 * U12-01 ~ U12-04 交付中心自检（第 4 波）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/u12-export-test.mjs
 *
 * 覆盖：
 *   U12-01 交付进度：阶段（准备/复制/清单/完成）/ 总数 / 已完成 / 失败 / 当前文件；
 *          进度只按真实完成数量；失败逐条；进度事件由主进程推送
 *   U12-02 中断记录与续跑：复制前落 doc_export；打开工程把遗留 running 标 interrupted；
 *          续跑跳过同哈希文件、不同内容加唯一后缀不覆盖
 *   U12-03 命名设置：默认统一命名 EP01_SC01_SH001_IMAGE_V01.ext / 保留原名 /
 *          冲突加后缀 / 文件名合法
 *   U12-04 场次层级与整场选择：项目→集→场→镜头分组、整场勾选、导出范围含该场全部镜头
 *
 * 只写工作区 `.cache/`，测完删除；不碰 app/.userdata、%APPDATA%。
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const CACHE = join(process.cwd(), '.cache')
const DATA = join(CACHE, 'u12-data-' + Date.now())
mkdirSync(DATA, { recursive: true })
const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'w', version: '0', dataDir: DATA })

const { appApi, closeAllSessions } = await import('../src/main/api/index.ts')
const { sessionDb } = await import('../src/main/api/session.ts')
const { exportPackage, planExport, recoverInterruptedExports } = await import('../src/main/project/export.ts')
const { setExportProgressSink } = await import('../src/main/api/export.ts')
const { uniqueFileName, isValidDeliveryFileName } = await import('../src/main/project/export-naming.ts')
const { groupMaterials, isSceneSelected, shotIdsByScene, shotIdsOfScene, toggleSceneSelection } = await import(
  '../src/renderer/src/export-groups.ts'
)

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

const ROOT = join(CACHE, 'u12-root-' + Date.now())
const OUT = join(CACHE, 'u12-out-' + Date.now())
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

/** 每张图必须内容不同：迁移 48 起 sha256 全库唯一 */
function pngVariant(i) {
  const buf = Buffer.from(PNG)
  buf[buf.length - 1] = (buf[buf.length - 1] + i + 1) & 0xff
  return buf
}

const selImage = { image: true, video: false, assets: false, otherMedia: false, projectDocs: false }

try {
  head('① 建工程：一集 / 两场 / 三镜（场次编号进分组）')
  await appApi.project.create({ root: ROOT, name: 'U12 交付' })
  const ep = await appApi.workbench.createEpisode({ root: ROOT, episodeNumber: 1, title: '第一集' })
  const sc1 = await appApi.workbench.createScene({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneNumber: 1, name: '门口',
  })
  const sc2 = await appApi.workbench.createScene({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneNumber: 2, name: '屋内',
  })
  const s1 = await appApi.workbench.createShot({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc1.sceneOccurrenceBizId, shotNumber: 1,
    duration: 2,
  })
  const s2 = await appApi.workbench.createShot({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc1.sceneOccurrenceBizId, shotNumber: 2,
    duration: 2,
  })
  const s3 = await appApi.workbench.createShot({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc2.sceneOccurrenceBizId, shotNumber: 3,
    duration: 2,
  })

  const shotIds = [s1.shotBizId, s2.shotBizId, s3.shotBizId]
  const bytesOf = new Map()
  for (const [i, shotId] of shotIds.entries()) {
    const bytes = pngVariant(i)
    bytesOf.set(shotId, bytes)
    const img = join(ROOT, `u12-import-${i}.png`)
    writeFileSync(img, bytes)
    await appApi.asset.importImages({ root: ROOT, assetType: 'shot', assetBizId: shotId, files: [img] })
  }
  const db = sessionDb(ROOT)
  for (const shotId of shotIds) {
    const v = db
      .prepare(`SELECT biz_id FROM doc_media_version WHERE asset_type='shot' AND asset_biz_id=?`)
      .get(shotId).biz_id
    await appApi.asset.adopt({ root: ROOT, versionBizId: v })
    await appApi.asset.setDefault({ root: ROOT, versionBizId: v })
  }
  ok(true, '三镜各一张已采用 / 默认图')

  head('② U12-04 分组与整场选择（项目 → 集 → 场 → 镜头）')
  const planBase = await appApi.export.plan({
    root: ROOT, scope: 'project', selection: selImage, versionMode: 'default',
    packageName: '分组测试', targetDir: OUT,
  })
  const epGroup = planBase.episodes[0]
  ok(planBase.episodes.length === 1 && epGroup.episodeNumber === 1, '按集分组', String(planBase.episodes.length))
  ok(epGroup.scenes?.length === 2, '集下按场分组（2 场）', String(epGroup.scenes?.length))
  ok(epGroup.scenes[0].sceneNumber === 1 && epGroup.scenes[0].shots.length === 2,
    '第01场有 2 个镜头', String(epGroup.scenes[0]?.shots.length))
  ok(epGroup.scenes[1].sceneNumber === 2 && epGroup.scenes[1].shots.length === 1,
    '第02场有 1 个镜头', String(epGroup.scenes[1]?.shots.length))
  ok(planBase.items.every((i) => i.sceneNumber >= 1), '计划条目带场次号')

  const materials = await appApi.export.materials({ root: ROOT })
  const uiGroups = groupMaterials(materials.items)
  ok(uiGroups.length === 1 && uiGroups[0].scenes.length === 2
    && uiGroups[0].scenes[0].shotCount === 2 && uiGroups[0].scenes[1].shotCount === 1,
  '中栏分组：集下 2 场，场显示镜头数（2 / 1）',
  uiGroups[0]?.scenes.map((s) => `${s.label}:${s.shotCount}`).join(' '))
  const scene1 = uiGroups[0].scenes[0]
  const scene1Ids = shotIdsOfScene(scene1)
  ok(scene1Ids.length === 2 && scene1Ids.every((id) => shotIds.includes(id)),
    '整场镜头集合 = 该场全部镜头', scene1Ids.join(','))
  const picked = toggleSceneSelection([], scene1Ids, true)
  ok(picked.length === 2 && isSceneSelected(picked, scene1Ids), '整场勾选 → 2 个镜头')
  const withOther = toggleSceneSelection([s3.shotBizId], scene1Ids, true)
  ok(withOther.length === 3 && isSceneSelected(withOther, scene1Ids), '整场勾选不丢已选的其他场镜头')
  ok(toggleSceneSelection(picked, scene1Ids, false).length === 0, '整场取消 → 清掉该场镜头')
  // 整场镜头集合与分类筛选无关（按全量素材行算）；无场次归第01场
  const sceneMap = shotIdsByScene(materials.items)
  const epBizId = materials.items[0].episodeBizId
  ok(sceneMap.get(`${epBizId}:1`)?.length === 2 && sceneMap.get(`${epBizId}:2`)?.length === 1,
    '按全量行算每场镜头集合（不受分类筛选影响）',
    JSON.stringify([...sceneMap.entries()]))
  const noSceneMap = shotIdsByScene([{ episodeBizId: 'X', sceneNumber: 0, shotBizId: 'S1' }])
  ok(noSceneMap.get('X:1')?.join(',') === 'S1', '无场次镜头归第01场')

  // 导出范围 = 该场全部镜头（scope=shots，与既有「选中镜头」兼容）
  const scenePlan = await appApi.export.plan({
    root: ROOT, scope: 'shots', shotBizIds: scene1Ids, selection: selImage,
    versionMode: 'default', packageName: '整场导出', targetDir: OUT,
  })
  const scenePlanShotIds = new Set(scenePlan.items.map((i) => i.shotBizId))
  ok(scenePlanShotIds.size === 2 && [...scenePlanShotIds].every((id) => scene1Ids.includes(id)),
    '整场范围只含该场 2 个镜头', String(scenePlanShotIds.size))
  const sceneRun = await appApi.export.run({
    root: ROOT, scope: 'shots', shotBizIds: scene1Ids, selection: selImage,
    versionMode: 'default', packageName: '整场导出', targetDir: OUT,
  })
  ok(sceneRun.succeeded === 2 && sceneRun.status === 'done', '整场导出落 2 个文件', String(sceneRun.succeeded))
  const sceneDir = join(sceneRun.packageDir, '01_分镜图片', '第01集', '第01场')
  const sceneFiles = readdirSync(sceneDir).sort()
  ok(sceneFiles.includes('EP01_SC01_SH001_IMAGE_V01.png')
    && sceneFiles.includes('EP01_SC01_SH002_IMAGE_V01.png')
    && !sceneFiles.some((n) => n.includes('SH003')),
  '交付目录：第01场含 SH001 / SH002，不含第02场镜头', sceneFiles.join(' / '))

  head('③ U12-03 命名规则（默认 / 保留原名 / 冲突 / 合法）')
  ok(planBase.namingMode === 'unified', '默认命名规则 = unified', planBase.namingMode)
  const item1 = planBase.items.find((i) => i.shotBizId === s1.shotBizId)
  ok(item1?.fileName === 'EP01_SC01_SH001_IMAGE_V01.png'
    && item1?.destRelPath === '01_分镜图片/第01集/第01场/EP01_SC01_SH001_IMAGE_V01.png',
  '默认统一命名 = EP01_SC01_SH001_IMAGE_V01.ext', item1?.fileName)

  const planOriginal = await appApi.export.plan({
    root: ROOT, scope: 'project', selection: selImage, versionMode: 'default',
    namingMode: 'original', packageName: '原名测试', targetDir: OUT,
  })
  ok(planOriginal.namingMode === 'original', '可选「保留原始文件名」', planOriginal.namingMode)
  const original1 = planOriginal.items.find((i) => i.shotBizId === s1.shotBizId)
  ok(original1?.fileName === 'u12-import-0.png'
    && original1?.destRelPath === '01_分镜图片/第01集/第01场/u12-import-0.png',
  '保留原名：文件名 = 源文件名', `${original1?.fileName}`)

  // 冲突自动唯一编号
  const conflictDir = join(CACHE, 'u12-conflict-' + Date.now())
  mkdirSync(conflictDir, { recursive: true })
  writeFileSync(join(conflictDir, 'shot.png'), 'a')
  const second = uniqueFileName(conflictDir, 'shot.png')
  writeFileSync(join(conflictDir, second), 'b')
  const third = uniqueFileName(conflictDir, 'shot.png')
  ok(second === 'shot-2.png' && third === 'shot-3.png', '同名冲突自动追加 -2 / -3', `${second} / ${third}`)
  rmSync(conflictDir, { recursive: true, force: true })

  // 路径合法：计划里的文件名都不含非法字符；非法样例被拒
  ok(planBase.items.every((i) => isValidDeliveryFileName(i.fileName)),
    '计划文件名全部路径合法', planBase.items.map((i) => i.fileName).join(' / '))
  ok(!isValidDeliveryFileName('a/b.png') && !isValidDeliveryFileName('CON') && !isValidDeliveryFileName('bad:name.png'),
    '非法文件名被拒（路径分隔符 / 保留名 / 冒号）')

  head('④ U12-01 交付进度（真实完成数量 / 阶段 / 当前文件 / 失败逐条）')
  const events = []
  setExportProgressSink((p) => events.push(p))
  const progressPlanTotal = planBase.stats.items
  const runProgress = await appApi.export.run({
    root: ROOT, scope: 'project', selection: selImage, versionMode: 'default',
    packageName: '进度测试', targetDir: OUT,
  })
  ok(runProgress.status === 'done' && runProgress.succeeded === 3, '带进度导出完成', String(runProgress.succeeded))
  ok(events.length > 0, '收到 export.progress 事件', String(events.length))
  const phases = [...new Set(events.map((e) => e.phase))]
  ok(phases.includes('prepare') && phases.includes('copy') && phases.includes('manifest') && phases.includes('done'),
    '阶段齐全：准备 / 复制 / 清单 / 完成', phases.join(','))
  const ORDER = { prepare: 0, copy: 1, manifest: 2, done: 3 }
  ok(events.every((e, i) => i === 0 || ORDER[e.phase] >= ORDER[events[i - 1].phase]),
    '阶段单调推进（不回头）')
  ok(events.every((e, i) => i === 0 || e.done >= events[i - 1].done), '已完成数量单调递增（不假进度）')
  ok(events.every((e) => e.total === progressPlanTotal), '每个事件都带总文件数 = 计划数', String(progressPlanTotal))
  ok(events.some((e) => e.phase === 'copy' && typeof e.currentFile === 'string' && e.currentFile.length > 0),
    '复制阶段带当前文件')
  const last = events[events.length - 1]
  ok(last.phase === 'done' && last.done === runProgress.succeeded && last.failed === 0,
    '完成事件的数量 = 实际成功数', `${last.done}/${runProgress.succeeded}`)
  ok(events.every((e) => typeof e.exportId === 'number' && e.exportId === runProgress.exportId),
    '进度事件对应同一条交付记录', String(last.exportId))

  // 复制前就落库：第一个 copy 事件发生时，记录已是 running、明细还没写
  let snapshot = null
  setExportProgressSink((p) => {
    if (snapshot || p.phase !== 'copy') return
    const row = db
      .prepare(`SELECT status, total FROM doc_export WHERE id = ?`)
      .get(p.exportId)
    const items = db
      .prepare(`SELECT COUNT(*) AS n FROM doc_export_item WHERE export_id = ?`)
      .get(p.exportId)
    snapshot = { status: row?.status, total: row?.total, detailRows: Number(items?.n ?? -1) }
  })
  const runEarly = await appApi.export.run({
    root: ROOT, scope: 'project', selection: selImage, versionMode: 'default',
    packageName: '复制前落库', targetDir: OUT,
  })
  ok(snapshot?.status === 'running', '复制过程中记录已存在且为 running', snapshot?.status)
  ok(snapshot?.total === progressPlanTotal, '记录的总文件数在复制前已写入', String(snapshot?.total))
  ok(snapshot?.detailRows === 0, '复制过程中逐文件明细还没写（结束时才落）', String(snapshot?.detailRows))
  ok(runEarly.status === 'done', '复制前落库不影响交付结果')

  // 失败逐条：plan 之后源文件消失 → 逐条记失败原因
  const failPlan = await appApi.export.plan({
    root: ROOT, scope: 'project', selection: selImage, versionMode: 'default',
    packageName: '失败进度', targetDir: OUT,
  })
  const srcRel = failPlan.items.find((i) => i.shotBizId === s3.shotBizId).srcRelPath
  rmSync(join(ROOT, ...srcRel.split('/')), { force: true })
  const failEvents = []
  const partial = await exportPackage(db, ROOT, failPlan, OUT, { onProgress: (p) => failEvents.push(p) })
  ok(partial.status === 'partial' && partial.failed === 1, '一个文件失败 → partial', partial.status)
  const failDone = failEvents[failEvents.length - 1]
  ok(failDone.phase === 'done' && failDone.failed === 1 && failDone.failedItems.length === 1,
    '进度事件逐条带失败明细', JSON.stringify(failDone.failedItems.map((f) => f.reason)))
  ok(/源文件不存在/.test(failDone.failedItems[0]?.reason ?? ''), '失败原因如实给出', failDone.failedItems[0]?.reason)
  // 恢复源文件，后续用例才能继续
  writeFileSync(join(ROOT, ...srcRel.split('/')), bytesOf.get(s3.shotBizId))

  head('⑤ U12-02 中断记录：打开工程把遗留 running 标为 interrupted')
  const RESUME_DIR = join(OUT, '中断续跑')
  mkdirSync(RESUME_DIR, { recursive: true })
  // 用同一份配置规划出目标路径，然后在目标目录里放两个「上次已复制」的文件：
  //   SH001：与源相同（续跑应跳过）；SH002：内容不同（续跑不得覆盖，要加后缀）
  const resumePlan = planExport(db, {
    root: ROOT, scope: 'project', selection: selImage, versionMode: 'default', packageName: '中断续跑', targetDir: OUT,
  })
  const sh1Dest = resumePlan.items.find((i) => i.shotBizId === s1.shotBizId)
  const sh2Dest = resumePlan.items.find((i) => i.shotBizId === s2.shotBizId)
  const sh1Abs = join(RESUME_DIR, ...sh1Dest.destRelPath.split('/'))
  const sh2Abs = join(RESUME_DIR, ...sh2Dest.destRelPath.split('/'))
  mkdirSync(join(sh1Abs, '..'), { recursive: true })
  writeFileSync(sh1Abs, readFileSync(join(ROOT, ...sh1Dest.srcRelPath.split('/'))))
  writeFileSync(sh2Abs, 'OLD-CONTENT-MUST-NOT-BE-OVERWRITTEN')
  const sh1Before = readFileSync(sh1Abs)
  const sh2Before = readFileSync(sh2Abs)

  const now = Date.now()
  db.prepare(
    `INSERT INTO doc_export(
       biz_id, package_name, scope, content, version_mode, naming_mode, target_dir, status,
       total, succeeded, failed, skipped, created_at
     ) VALUES('EXP_INT_0001','中断续跑','project',?,'default','unified',?,'running',3,0,0,0,?)`,
  ).run(JSON.stringify(selImage), RESUME_DIR, now)
  const interruptedId = Number(
    db.prepare(`SELECT id FROM doc_export WHERE biz_id='EXP_INT_0001'`).get().id,
  )
  // 直接调领域恢复函数（启动恢复的核心）
  const recovered = recoverInterruptedExports(db)
  ok(recovered.ids.includes(interruptedId), '恢复扫描命中遗留 running 记录', JSON.stringify(recovered.ids))
  const afterRecover = db.prepare(`SELECT status FROM doc_export WHERE id=?`).get(interruptedId)
  ok(afterRecover.status === 'interrupted', '遗留 running → interrupted', afterRecover.status)
  const changeLog = db
    .prepare(`SELECT op FROM change_log WHERE entity='doc_export' AND entity_id=? ORDER BY id DESC LIMIT 1`)
    .get(interruptedId)
  ok(changeLog?.op === 'export-interrupted', '中断恢复写 change_log', changeLog?.op)

  // 应用启动/打开工程的路径：project.info 也会做同样的恢复
  db.prepare(`UPDATE doc_export SET status='running', finished_at=NULL WHERE id=?`).run(interruptedId)
  await appApi.project.info({ root: ROOT })
  const viaInfo = db.prepare(`SELECT status FROM doc_export WHERE id=?`).get(interruptedId)
  ok(viaInfo.status === 'interrupted', '打开工程（project.info）也会把 running 标为已中断', viaInfo.status)

  head('⑥ U12-02 续跑：跳过相同文件、不同文件加后缀不覆盖')
  const records = await appApi.export.records({ root: ROOT })
  const interruptedRow = records.find((r) => r.id === interruptedId)
  ok(interruptedRow?.status === 'interrupted' && interruptedRow.namingMode === 'unified',
    'UI 记录里显示「已中断」且带命名规则', `${interruptedRow?.status}/${interruptedRow?.namingMode}`)

  const resumed = await appApi.export.run({ root: ROOT, resumeExportId: interruptedId })
  ok(resumed.status === 'done' && resumed.succeeded === 3, '续跑交付完成（3 个文件）', `${resumed.status}/${resumed.succeeded}`)
  ok(resumed.reused === 1, '同哈希文件被跳过复用（reused=1）', String(resumed.reused))
  ok(resumed.packageDir === RESUME_DIR, '续跑写回原交付目录', resumed.packageDir)
  ok(resumed.retryOfExportId === interruptedId, '续跑新记录指回中断记录', String(resumed.retryOfExportId))
  ok(readFileSync(sh1Abs).equals(sh1Before), '同哈希的已有文件没被重写/改动')
  ok(!existsSync(join(sh1Abs, '..', 'EP01_SC01_SH001_IMAGE_V01-2.png')), '同哈希文件不产生 -2 副本')
  ok(readFileSync(sh2Abs).equals(sh2Before), '内容不同的已有文件未被覆盖')
  const sh2Suffixed = join(sh2Abs, '..', 'EP01_SC01_SH002_IMAGE_V01-2.png')
  ok(existsSync(sh2Suffixed), '内容不同 → 新文件加 -2', sh2Suffixed.split(/[\\/]/).pop())
  ok(readFileSync(sh2Suffixed).equals(bytesOf.get(s2.shotBizId)), '-2 文件是本镜头的源内容')
  ok(existsSync(join(RESUME_DIR, ...resumePlan.items.find((i) => i.shotBizId === s3.shotBizId).destRelPath.split('/'))),
    '没复制过的镜头按计划名复制')

  const manifest = readFileSync(resumed.manifestPath, 'utf8')
  ok(manifest.includes('EP01_SC01_SH002_IMAGE_V01-2.png'), '交付清单记录实际文件名（-2）')
  ok(manifest.includes('EP01_SC01_SH001_IMAGE_V01.png'), '交付清单记录复用文件的交付名')

  const oldRow = db.prepare(`SELECT status FROM doc_export WHERE id=?`).get(interruptedId)
  ok(oldRow.status === 'interrupted', '原记录保持「已中断」不动', oldRow.status)
  const newRow = db.prepare(`SELECT status, retry_of_export_id FROM doc_export WHERE id=?`).get(resumed.exportId)
  ok(newRow.status === 'done' && Number(newRow.retry_of_export_id) === interruptedId,
    '续跑产生新记录：done + retry_of 指向原记录')

  const doneResume = await (async () => {
    try { await appApi.export.run({ root: ROOT, resumeExportId: resumed.exportId }) } catch (e) { return e }
    return null
  })()
  ok(doneResume?.code === 'alreadyDone', '已完成记录不能再作为续跑目标', doneResume?.code)

  console.log('')
  console.log(`通过 ${pass} / 失败 ${fail}`)
  if (fail > 0) {
    console.log('失败项：' + fails.join('、'))
    process.exitCode = 1
  } else {
    console.log('✅ PASS —— U12-01~04：进度 / 中断续跑 / 命名 / 场次层级')
  }
} catch (e) {
  console.error(e)
  process.exitCode = 1
} finally {
  try { setExportProgressSink(null) } catch { /* ignore */ }
  try { closeAllSessions() } catch { /* ignore */ }
  for (const d of [ROOT, OUT, DATA]) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
}
