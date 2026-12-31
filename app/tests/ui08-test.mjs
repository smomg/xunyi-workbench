#!/usr/bin/env node
/**
 * UI-08 分镜工作台验收脚本（1–7）。
 *
 *   node .cache/ui08-test.mjs
 *
 * 直接调应用层 appApi，不走 IPC、不开窗口。测试工程建在工作区 `.tmp-ui08-test`，
 * 结束（无论成败）关闭会话并删除；不写 %APPDATA%、不碰 app/.userdata。
 */

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../package.json', import.meta.url))
const XLSX = require('xlsx')
import { createProject } from '../src/main/project/create.ts'
import {
  appApi,
  closeAllSessions,
  withSession,
} from '../src/main/api/index.ts'
import { stopAllJobLoops } from '../src/main/jobs/loop.ts'
import { MOCK_IMAGE_MODEL, MOCK_PROVIDER_ID, MOCK_VIDEO_MODEL } from '../src/main/providers/mock.ts'
import { resolveShotImagePromptDraft } from '../src/shared/prompt-draft.ts'

const ROOT = fileURLToPath(new URL('../.tmp-ui08-test', import.meta.url))
const FIXTURES = fileURLToPath(new URL('../.tmp-ui08-fixtures', import.meta.url))

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) {
    pass++
    console.log(`  ✅ ${name}${detail ? `　${detail}` : ''}`)
  } else {
    fail++
    fails.push(name)
    console.log(`  ❌ ${name}${detail ? `　${detail}` : ''}`)
  }
}
const head = (t) => console.log(`\n${t}`)

function writePng(path, seed) {
  // 导入只校验扩展名 / 可读性 / 内容哈希；用真实 PNG 头 + 不同尾部保证哈希不同
  const headBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  writeFileSync(path, Buffer.concat([headBytes, Buffer.from(`-${seed}`)]))
}

async function catches(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

for (const dir of [ROOT, FIXTURES]) rmSync(dir, { recursive: true, force: true })
mkdirSync(FIXTURES, { recursive: true })

try {
  createProject({ root: ROOT, name: 'UI-08 验收工程' })

  head('① 建分集 / 场次 / 3 镜 → tree 结构')
  const ep = await appApi.workbench.createEpisode({ root: ROOT, title: '第一集' })
  const sc = await appApi.workbench.createScene({ root: ROOT, episodeBizId: ep.episodeBizId, name: '雨夜门口' })
  const s1 = await appApi.workbench.createShot({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
  })
  const s2 = await appApi.workbench.createShot({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
  })
  const s3 = await appApi.workbench.createShot({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
  })
  ok(s1.shotNumber === 1 && s2.shotNumber === 2 && s3.shotNumber === 3, '系统镜号 1/2/3',
    [s1.shotNumber, s2.shotNumber, s3.shotNumber].join(','))

  let tree = await appApi.workbench.tree({ root: ROOT })
  ok(tree.episodes.length === 1, 'tree 有 1 个分集', String(tree.episodes.length))
  ok(tree.episodes[0].scenes.length === 1, '分集下 1 个场次', String(tree.episodes[0].scenes.length))
  ok(tree.episodes[0].scenes[0].shots.length === 3, '场次下 3 个镜头',
    String(tree.episodes[0].scenes[0].shots.length))
  ok(tree.episodes[0].scenes[0].shots[0].shotBizId === s1.shotBizId, '顺序与创建一致')

  const dupShot = await catches(() => appApi.workbench.createShot({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId, shotNumber: 1,
  }))
  ok(dupShot?.code === 'duplicateShotNumber', '同集镜号重复被拒', dupShot?.code)

  head('② 镜头自动保存（update）+ 失败保留')
  const upd = await appApi.workbench.updateShot({
    root: ROOT,
    shotBizId: s1.shotBizId,
    fields: {
      shotNumber: 1,
      shotSize: '近景',
      cameraAngle: '平视',
      cameraMovement: '推进',
      description: '她推门进入房间。',
      dialogue: '我等你很久了。',
      soundNote: '雨声、开门声',
      duration: 3.5,
    },
  })
  ok(upd.updatedAt > 0, '保存返回 updatedAt', String(upd.updatedAt))
  let d1 = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: s1.shotBizId })
  ok(d1.shot.description === '她推门进入房间。' && d1.shot.soundNote === '雨声、开门声',
    '字段落库（含声音说明）', d1.shot.description)
  ok(d1.shot.duration === 3.5, '时长落库', String(d1.shot.duration))

  const badDuration = await catches(() => appApi.workbench.updateShot({
    root: ROOT, shotBizId: s1.shotBizId, fields: { duration: -1 },
  }))
  ok(badDuration?.code === 'badDuration', '非法时长被拒', badDuration?.code)
  d1 = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: s1.shotBizId })
  ok(d1.shot.duration === 3.5 && d1.shot.description === '她推门进入房间。', '失败后库内原值保留')

  const conflict = await catches(() => appApi.workbench.updateShot({
    root: ROOT, shotBizId: s1.shotBizId, fields: { description: 'x' }, expectedUpdatedAt: 1,
  }))
  ok(conflict?.code === 'editConflict', '并发版本戳冲突被拒', conflict?.code)

  head('③ 复制 / 移动 / 删除按规则')
  const sc2 = await appApi.workbench.createScene({
    root: ROOT, episodeBizId: ep.episodeBizId, name: '屋内',
  })
  const copy = await appApi.workbench.copyShot({ root: ROOT, shotBizId: s1.shotBizId })
  ok(copy.shotBizId !== s1.shotBizId && copy.shotNumber === 4, '复制出新 ID 与新镜号',
    `${copy.shotBizId} / ${copy.shotNumber}`)
  const copied = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: copy.shotBizId })
  ok(copied.shot.description === d1.shot.description && copied.shot.soundNote === d1.shot.soundNote,
    '复制文字信息')
  ok(copied.versions.length === 0, '不复制图片采用状态 / 版本', String(copied.versions.length))

  await appApi.workbench.moveShot({
    root: ROOT, shotBizId: copy.shotBizId, sceneOccurrenceBizId: sc2.sceneOccurrenceBizId,
  })
  const moved = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: copy.shotBizId })
  ok(moved.shot.sceneOccurrenceBizId === sc2.sceneOccurrenceBizId, '移动镜头 → 目标场次',
    moved.shot.sceneOccurrenceBizId)
  ok(moved.shot.episodeBizId === ep.episodeBizId, '移动镜头不改所属分集')

  const delInfo = await appApi.workbench.deleteInfo({ root: ROOT, kind: 'shot', bizId: copy.shotBizId })
  ok(delInfo.shotCount === 1 && delInfo.imageCount === 0, '删除前检查（镜头 / 图片数）',
    `shot=${delInfo.shotCount} image=${delInfo.imageCount}`)
  await appApi.workbench.deleteShot({ root: ROOT, shotBizId: copy.shotBizId })
  tree = await appApi.workbench.tree({ root: ROOT })
  const allTreeShots = tree.episodes.flatMap((e) => e.scenes.flatMap((s) => s.shots))
  ok(!allTreeShots.some((s) => s.shotBizId === copy.shotBizId), '逻辑删除后 tree 不出现')

  await appApi.workbench.renameShot({ root: ROOT, shotBizId: s2.shotBizId, shotNumber: 9 })
  await appApi.workbench.renameScene({ root: ROOT, sceneOccurrenceBizId: sc.sceneOccurrenceBizId, name: '雨夜门口（改）' })
  await appApi.workbench.renameEpisode({ root: ROOT, episodeBizId: ep.episodeBizId, title: '第一集（改）' })
  tree = await appApi.workbench.tree({ root: ROOT })
  ok(tree.episodes[0].title === '第一集（改）', '分集重命名')
  ok(tree.episodes[0].scenes[0].name === '雨夜门口（改）', '场次重命名')

  head('④ 图片 adopt / 撤销 / 当前使用；删除被引用图片拒绝')
  const img1 = join(FIXTURES, 'a.png')
  const img2 = join(FIXTURES, 'b.png')
  const img3 = join(FIXTURES, 'c.png')
  writePng(img1, 'a')
  writePng(img2, 'b')
  writePng(img3, 'c')
  const imported = await appApi.asset.importImages({
    root: ROOT, assetType: 'shot', assetBizId: s1.shotBizId, files: [img1, img2, img3],
  })
  ok(imported.imported === 3, '导入 3 张镜头图片', String(imported.imported))
  let detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: s1.shotBizId })
  const images = detail.versions.filter((v) => v.mediaType === 'image')
  ok(images.length === 3 && images.every((v) => v.reviewStatus === 'candidate'),
    '导入后都是候选', images.map((v) => v.reviewStatus).join(','))
  ok(JSON.stringify(images.map((v) => v.versionNo)) === '[1,2,3]',
    '版本行带持久化 version_no（1 / 2 / 3）', JSON.stringify(images.map((v) => v.versionNo)))

  const v1 = images[0].bizId
  const v2 = images[1].bizId
  const v3 = images[2].bizId

  const notAdopted = await catches(() => appApi.workbench.setCurrentUse({
    root: ROOT, shotBizId: s1.shotBizId, versionBizId: v1,
  }))
  ok(notAdopted?.code === 'notAdopted', '候选不能设为当前使用', notAdopted?.code)

  await appApi.asset.adopt({ root: ROOT, versionBizId: v1 })
  await appApi.workbench.setCurrentUse({ root: ROOT, shotBizId: s1.shotBizId, versionBizId: v1 })
  detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: s1.shotBizId })
  ok(detail.currentUseImage?.bizId === v1, '当前使用图片 = v1', detail.currentUseImage?.bizId)

  await appApi.workbench.unadoptImage({ root: ROOT, versionBizId: v1 })
  detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: s1.shotBizId })
  ok(detail.currentUseImage === null, '撤销采用后当前使用指针清空')
  const revoked = detail.versions.find((v) => v.bizId === v1)
  ok(revoked?.reviewStatus === 'candidate', '撤销采用 → 候选（不删文件）', revoked?.reviewStatus)

  await appApi.asset.adopt({ root: ROOT, versionBizId: v1 })
  await appApi.workbench.setCurrentUse({ root: ROOT, shotBizId: s1.shotBizId, versionBizId: v1 })

  // 模拟历史任务引用 v2（迁移 46 后 usage(job) 必须指向存在的 doc_job，先补一条任务行）
  withSession(ROOT, (db) => {
    const now = Date.now()
    db.prepare(
      `INSERT INTO doc_job(biz_id, kind, provider_id, model_id, created_at, updated_at)
       VALUES('JOB_TEST_UI08', 'image', 'mock', 'mock-image-1', ?, ?)`,
    ).run(now, now)
    db.prepare(
      `INSERT INTO doc_media_usage(media_version_biz_id, target_type, target_biz_id, created_at)
       VALUES(?, 'job', 'JOB_TEST_UI08', ?)`,
    ).run(v2, now)
  })
  const refused = await catches(() => appApi.workbench.deleteImage({ root: ROOT, versionBizId: v2 }))
  ok(refused?.code === 'imageReferencedByJob', '被历史任务引用的图片删除被拒', refused?.code)

  await appApi.workbench.deleteImage({ root: ROOT, versionBizId: v3 })
  detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: s1.shotBizId })
  ok(!detail.versions.some((v) => v.bizId === v3), '未被引用的图片可逻辑删除')
  ok(JSON.stringify(detail.versions.map((v) => v.versionNo)) === '[1,2]',
    '删掉第 3 版后其余版本号不重排（1 / 2）',
    JSON.stringify(detail.versions.map((v) => v.versionNo)))

  head('⑤ 资产引用增删')
  const char = await appApi.asset.create({ root: ROOT, assetType: 'character', name: '女主' })
  const sceneAsset = await appApi.asset.create({ root: ROOT, assetType: 'scene', name: '客厅' })
  await appApi.workbench.addRef({
    root: ROOT, shotBizId: s1.shotBizId, kind: 'character', assetBizId: char.bizId,
  })
  await appApi.workbench.addRef({
    root: ROOT, shotBizId: s1.shotBizId, kind: 'scene', assetBizId: sceneAsset.bizId,
  })
  detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: s1.shotBizId })
  ok(detail.characters.some((r) => r.bizId === char.bizId), '角色引用已建立')
  ok(detail.scenes.some((r) => r.bizId === sceneAsset.bizId), '场景引用已建立')

  await appApi.workbench.removeRef({
    root: ROOT, shotBizId: s1.shotBizId, kind: 'character', assetBizId: char.bizId,
  })
  await appApi.workbench.removeRef({
    root: ROOT, shotBizId: s1.shotBizId, kind: 'scene', assetBizId: sceneAsset.bizId,
  })
  detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: s1.shotBizId })
  ok(detail.characters.length === 0 && detail.scenes.length === 0, '解除引用只删关系')
  const assetStill = await appApi.asset.detail({ root: ROOT, assetType: 'character', assetBizId: char.bizId })
  ok(assetStill.assetBizId === char.bizId, '资产主体未被删除', assetStill.name)

  head('⑥ 导入 csv → 3 镜落库；错误行不落库')
  const csvPath = join(FIXTURES, 'storyboard.csv')
  writeFileSync(csvPath, [
    '镜头编号,画面描述,景别,运镜,时长,台词,角色,道具',
    '101,清晨的街道,远景,固定,3,无,女主,',
    '102,女主回头,近景,推进,2.5,你来了,女主,',
    '103,门把手特写,特写,拉远,1.5,无,女主,钥匙',
    '不是数字,错误行,中景,固定,2,错误,女主,',
  ].join('\n'), 'utf8')

  const before = await appApi.workbench.tree({ root: ROOT })
  const beforeCount = before.episodes.flatMap((e) => e.scenes.flatMap((s) => s.shots)).length

  const preview = await appApi.workbench.previewImport({
    root: ROOT,
    episodeBizId: ep.episodeBizId,
    sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
    filePaths: [csvPath],
  })
  ok(preview.summary.newCount === 3, '预览新增 3 行', String(preview.summary.newCount))
  ok(preview.summary.errorCount === 1, '预览错误 1 行', String(preview.summary.errorCount))
  ok(preview.files[0].status === 'parsed' && preview.files[0].storedRelPath, '原始文件已保留',
    preview.files[0].storedRelPath)
  ok(existsSync(join(ROOT, ...preview.files[0].storedRelPath.split('/'))), '原始文件确实落盘')

  const report = await appApi.workbench.importCommit({
    root: ROOT, batchId: preview.batchId, mode: 'skip',
  })
  ok(report.created === 3 && report.skipped === 1, '正式导入 3 条、跳过 1 条',
    `created=${report.created} skipped=${report.skipped}`)
  const after = await appApi.workbench.tree({ root: ROOT })
  const afterCount = after.episodes.flatMap((e) => e.scenes.flatMap((s) => s.shots)).length
  ok(afterCount === beforeCount + 3, '3 镜落库', `${beforeCount} → ${afterCount}`)

  const importedShots = after.episodes.flatMap((e) => e.scenes.flatMap((s) => s.shots))
  const imported101 = importedShots.find((s) => s.shotNumber === 101)
  ok(imported101?.description === '清晨的街道', '字段映射正确', imported101?.description)
  ok(!importedShots.some((s) => s.description === '错误行'), '错误行未落库')

  const preview2 = await appApi.workbench.previewImport({
    root: ROOT,
    episodeBizId: ep.episodeBizId,
    sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
    filePaths: [csvPath],
  })
  ok(preview2.summary.conflictCount === 3, '再次导入 → 3 条冲突',
    String(preview2.summary.conflictCount))
  const report2 = await appApi.workbench.importCommit({
    root: ROOT, batchId: preview2.batchId, mode: 'skip',
  })
  ok(report2.created === 0 && report2.skipped === 4, '冲突默认跳过、不静默覆盖',
    `created=${report2.created} skipped=${report2.skipped}`)

  // 其余格式（UI-08 §3.4）：.md / .txt 按 MD 解析，.json 按 shots 数组，.xlsx 按中文列名
  const mdPath = join(FIXTURES, 'storyboard.md')
  writeFileSync(mdPath, [
    '## Shot',
    '### TMP_SHOT_MD1',
    `episode_id: ${ep.episodeBizId}`,
    `scene_occurrence_id: ${sc.sceneOccurrenceBizId}`,
    'shot_number: 201',
    'shot_description: Markdown 镜头',
    'shot_size: 中景',
    'duration: 2',
    'dialogue: 你好',
    `characters: 女主`,
  ].join('\n'), 'utf8')

  const jsonPath = join(FIXTURES, 'storyboard.json')
  writeFileSync(jsonPath, JSON.stringify({
    shots: [{
      id: 'TMP_SHOT_JSON1',
      episode_id: ep.episodeBizId,
      scene_occurrence_id: sc.sceneOccurrenceBizId,
      shot_number: 301,
      shot_description: 'JSON 镜头',
      duration: 2.5,
    }],
  }, null, 2), 'utf8')

  const xlsxPath = join(FIXTURES, 'storyboard.xlsx')
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['镜头编号', '画面描述', '景别', '运镜', '时长', '台词', '角色', '道具'],
    [401, 'XLSX 镜头', '特写', '固定', 1.5, '无', '女主', ''],
  ]), '分镜')
  XLSX.writeFile(wb, xlsxPath)

  for (const [label, path, num] of [
    ['Markdown', mdPath, 201],
    ['JSON', jsonPath, 301],
    ['XLSX', xlsxPath, 401],
  ]) {
    const p = await appApi.workbench.previewImport({
      root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
      filePaths: [path],
    })
    const r = await appApi.workbench.importCommit({ root: ROOT, batchId: p.batchId, mode: 'skip' })
    ok(r.created === 1, `${label} 导入 1 镜`, `created=${r.created} errors=${JSON.stringify(r.errors)}`)
    const t = await appApi.workbench.tree({ root: ROOT })
    const shot = t.episodes.flatMap((e) => e.scenes.flatMap((s) => s.shots)).find((s) => s.shotNumber === num)
    ok(Boolean(shot && shot.description.includes(label)), `${label} 字段落库`, shot?.description)
  }

  head('⑦ 无已采用图片时视频入口判定')
  const importedShotId = imported101?.shotBizId
  ok(Boolean(importedShotId), '导入镜头可取到 ID')
  const entryNo = await appApi.workbench.videoEntry({
    root: ROOT, shotBizId: importedShotId,
  })
  ok(entryNo.enabled === false, '没有已采用图片 → 视频入口禁用')
  ok(entryNo.reason === '请先为当前镜头准备并采用一张图片。', '禁用提示与文档一致', entryNo.reason)
  ok(entryNo.adoptedImages.length === 0, '已采用图片列表为空')

  const entryYes = await appApi.workbench.videoEntry({ root: ROOT, shotBizId: s1.shotBizId })
  ok(entryYes.enabled === true && entryYes.adoptedImages.some((v) => v.bizId === v1),
    '有已采用图片 → 视频入口可用')

  const ctx = await appApi.workbench.videoContext({
    root: ROOT, shotBizId: s1.shotBizId, imageVersionBizId: v1,
  })
  ok(ctx.imageVersion.bizId === v1, '视频上下文固定镜头图片版本', ctx.imageVersion.bizId)
  ok(ctx.shotBizId === s1.shotBizId && ctx.episodeBizId === ep.episodeBizId, '上下文含项目 / 分集 / 镜头')
  ok(ctx.shotSnapshot.description === d1.shot.description, '上下文含镜头内容快照')

  ok(ctx.shotPrompts.length === 0, '手工建镜默认没有导入提示词', String(ctx.shotPrompts.length))
  const shotImageContent = '导入的镜头画面：雨夜门口，她推门进入，近景平视（shot_image）'
  withSession(ROOT, (db) => {
    const now = Date.now()
    db.prepare(
      `INSERT INTO doc_prompt(
         biz_id, owner_type, owner_biz_id, prompt_type, purpose, content, created_at, updated_at
       ) VALUES('PROMPT_TEST_SHOT_IMAGE', 'shot', ?, 'image', 'shot_image', ?, ?, ?)`,
    ).run(s1.shotBizId, shotImageContent, now, now)
  })
  const detailWithPrompt = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: s1.shotBizId })
  const importedShotImage = (detailWithPrompt.prompts ?? []).find((p) => p.purpose === 'shot_image')
  ok(importedShotImage?.content === shotImageContent, 'shotDetail 带回导入的 shot_image 提示词',
    importedShotImage?.bizId)
  const ctxWithPrompt = await appApi.workbench.videoContext({
    root: ROOT, shotBizId: s1.shotBizId, imageVersionBizId: v1,
  })
  const ctxImagePrompt = (ctxWithPrompt.shotPrompts ?? []).find((p) => p.purpose === 'shot_image')
  ok(ctxImagePrompt?.content === shotImageContent, '视频上下文带回 shot_image 提示词',
    ctxImagePrompt?.bizId)
  const resolvedImage = resolveShotImagePromptDraft(ctxWithPrompt.shotPrompts, '自动拼接兜底')
  ok(resolvedImage.source === 'shotPrompt' && resolvedImage.draft === shotImageContent,
    'UI-08：有 shot_image → 默认用导入提示词', resolvedImage.source)
  const resolvedFallback = resolveShotImagePromptDraft([], '自动拼接兜底')
  ok(resolvedFallback.source === 'auto' && resolvedFallback.draft === '自动拼接兜底',
    'UI-08：没有 shot_image → 回退自动拼接', resolvedFallback.source)

  const ctxBad = await catches(() => appApi.workbench.videoContext({
    root: ROOT, shotBizId: s1.shotBizId, imageVersionBizId: v2,
  }))
  ok(ctxBad?.code === 'inputVersionNotAdopted', '候选图片不能作为视频输入', ctxBad?.code)

  head('⑧ 临时参考素材 / 选择其他镜头图片作为参考（V1 清单 D）')
  const versionCountBefore = withSession(ROOT, (db) =>
    Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_media_version`).get().n ?? 0))
  const tempA = join(FIXTURES, 'temp-a.png')
  const tempB = join(FIXTURES, 'temp-b.png')
  writePng(tempA, 'temp-a')
  writePng(tempB, 'temp-b')
  const tempImport = await appApi.workbench.importTempRef({
    root: ROOT, shotBizId: s1.shotBizId, files: [tempA],
  })
  ok(tempImport.imported === 1 && tempImport.refs.length === 1,
    '导入 1 张临时参考素材', `imported=${tempImport.imported}`)
  ok(tempImport.refs[0].sourceKind === 'import', '来源标记为本地导入')
  const versionCountAfter = withSession(ROOT, (db) =>
    Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_media_version`).get().n ?? 0))
  ok(versionCountAfter === versionCountBefore, '临时参考不建资产版本（不进资产库）',
    `${versionCountBefore} → ${versionCountAfter}`)
  detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: s1.shotBizId })
  ok(detail.refs.length === 1 && detail.refs[0].bizId === tempImport.refs[0].bizId,
    '镜头详情带回参考素材')

  const tempDup = await appApi.workbench.importTempRef({
    root: ROOT, shotBizId: s1.shotBizId, files: [tempA],
  })
  ok(tempDup.imported === 0 && tempDup.skipped === 1, '同内容重复导入被跳过')

  // 其他镜头的已采用图 → 加入本镜参考素材（只引用、不复制、不建版本）
  const s4 = await appApi.workbench.createShot({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
  })
  const s4Image = join(FIXTURES, 's4.png')
  writePng(s4Image, 's4')
  await appApi.asset.importImages({
    root: ROOT, assetType: 'shot', assetBizId: s4.shotBizId, files: [s4Image],
  })
  let s4Detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: s4.shotBizId })
  const s4Version = s4Detail.versions.find((v) => v.mediaType === 'image')
  await appApi.asset.adopt({ root: ROOT, versionBizId: s4Version.bizId })

  const adoptedList = await appApi.workbench.adoptedImages({
    root: ROOT, excludeShotBizId: s1.shotBizId,
  })
  ok(adoptedList.some((r) => r.versionBizId === s4Version.bizId),
    '可选择其他镜头的已采用图', adoptedList.map((r) => r.shotLabel).join(','))
  ok(adoptedList.every((r) => r.shotBizId !== s1.shotBizId), '弹窗数据排除当前镜头')

  const added = await appApi.workbench.addShotRef({
    root: ROOT, shotBizId: s1.shotBizId, sourceVersionBizId: s4Version.bizId,
  })
  ok(added.ref.sourceKind === 'shotVersion' && added.ref.sourceShotBizId === s4.shotBizId,
    '其他镜头图片加入参考素材（记录来源镜头）', added.ref.sourceShotLabel ?? '')
  const addedAgain = await appApi.workbench.addShotRef({
    root: ROOT, shotBizId: s1.shotBizId, sourceVersionBizId: s4Version.bizId,
  })
  ok(addedAgain.ref.bizId === added.ref.bizId, '同一镜头同一图片重复加入幂等')

  const removed = await appApi.workbench.removeShotRef({
    root: ROOT, shotBizId: s1.shotBizId, refBizId: tempImport.refs[0].bizId,
  })
  ok(removed.removed === true, '参考素材可移除')
  detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: s1.shotBizId })
  ok(detail.refs.length === 1 && detail.refs[0].bizId === added.ref.bizId,
    '移除后只剩另一条参考素材', String(detail.refs.length))

  head('⑨ 多选镜头批量提交图片 / 视频（V1 清单 D）')
  await appApi.workbench.updateShot({
    root: ROOT, shotBizId: s1.shotBizId, fields: { description: '批量出图的镜头描述。' },
  })
  const batchImage = await appApi.jobs.batchCreate({
    root: ROOT, kind: 'image', shotBizIds: [s1.shotBizId, s2.shotBizId],
    providerId: MOCK_PROVIDER_ID, modelId: MOCK_IMAGE_MODEL,
  })
  ok(batchImage.jobs.length === 1, '批量出图：有内容镜头建任务', String(batchImage.jobs.length))
  ok(batchImage.jobs[0].shotBizId === s1.shotBizId && batchImage.jobs[0].kind === 'image',
    '每镜一条独立 image 任务')
  ok(batchImage.jobs[0].request?.prompt === shotImageContent,
    '批量出图优先使用 shot_image 提示词', String(batchImage.jobs[0].request?.prompt ?? '').slice(0, 16))
    ok(batchImage.skipped.length === 1 && batchImage.skipped[0].shotBizId === s2.shotBizId,
      '没有提示词的镜头被跳过并给原因', batchImage.skipped[0]?.reason)
    ok(/提示词/.test(batchImage.skipped[0]?.reason ?? ''), '跳过原因说明缺少提示词')
    ok(Array.isArray(batchImage.jobs[0].request?.assetRefs) &&
      Array.isArray(batchImage.jobs[0].request?.characterAssetIds),
      '批量出图快照带资产引用（与单镜同形）')

  await appApi.asset.adopt({ root: ROOT, versionBizId: v1 })
  await appApi.workbench.updateShot({
    root: ROOT, shotBizId: s4.shotBizId, fields: { description: '另一个有已采用图的镜头。' },
  })
  await appApi.workbench.setCurrentUse({
    root: ROOT, shotBizId: s1.shotBizId, versionBizId: v1,
  })
  const batchVideo = await appApi.jobs.batchCreate({
    root: ROOT, kind: 'video', shotBizIds: [s1.shotBizId, s2.shotBizId, s4.shotBizId],
    providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL,
    duration: 5, aspectRatio: '16:9',
  })
  ok(batchVideo.jobs.length === 2, '批量出视频：有已采用图片的镜头建任务',
    `${batchVideo.jobs.length}`)
  ok(batchVideo.skipped.length === 1 && batchVideo.skipped[0].shotBizId === s2.shotBizId,
    '没有已采用图片的镜头被跳过', batchVideo.skipped[0]?.reason)
  ok(/已采用图片/.test(batchVideo.skipped[0]?.reason ?? ''), '跳过原因说明需要已采用图片')
    const videoJobOfS1 = batchVideo.jobs.find((j) => j.shotBizId === s1.shotBizId)
    ok(videoJobOfS1?.request?.inputMediaVersionBizId === v1,
      '批量视频固定每镜输入图片版本', videoJobOfS1?.request?.inputMediaVersionBizId)
      ok(!!videoJobOfS1?.request?.batchGroupId &&
        Array.isArray(videoJobOfS1?.request?.assetRefs),
        '批量视频带批次号与资产引用快照')

    head('⑩ 首帧生成：单镜 / 批量共享快照 + 临时参考素材方案 B')
    const stableRequest = (r) => ({
      prompt: r?.prompt,
      size: r?.size,
      n: r?.n,
      requestedCount: r?.requestedCount,
      submittedCount: r?.submittedCount,
      perCallN: r?.perCallN,
      providerSupportsN: r?.providerSupportsN,
      shot: r?.shot,
      characterAssetIds: r?.characterAssetIds,
      sceneAssetId: r?.sceneAssetId,
      propAssetIds: r?.propAssetIds,
      assetImageVersionIds: r?.assetImageVersionIds,
      assetRefs: r?.assetRefs,
      referenceImages: (r?.referenceImages ?? []).map((x) => ({
        bizId: x.bizId, source: x.source, kind: x.kind, relPath: x.relPath, sha256: x.sha256,
      })),
      assetType: r?.assetType,
      assetBizId: r?.assetBizId,
    })
    const tempId = added.ref.bizId
    const singleNoTemp = await appApi.workbench.generateImage({
      root: ROOT, shotBizId: s1.shotBizId, prompt: '一致性首帧',
      providerId: MOCK_PROVIDER_ID, modelId: MOCK_IMAGE_MODEL, n: 1,
    })
    const singleNoTempJob = await appApi.jobs.get({ root: ROOT, jobBizId: singleNoTemp.jobBizId })
    ok(!('tempRefBizIds' in (singleNoTempJob.request ?? {})) &&
      !('referenceImages' in (singleNoTempJob.request ?? {})),
      '方案 B 默认关闭：未选择临时参考素材时不发送 referenceImages / tempRefBizIds')
    const singleWithTemp = await appApi.workbench.generateImage({
      root: ROOT, shotBizId: s1.shotBizId, prompt: '一致性首帧',
      providerId: MOCK_PROVIDER_ID, modelId: MOCK_IMAGE_MODEL, n: 1,
      tempRefBizIds: [tempId],
    })
    const singleWithTempJob = await appApi.jobs.get({ root: ROOT, jobBizId: singleWithTemp.jobBizId })
    ok(singleWithTempJob.request.referenceImages?.some((x) => x.source === 'tempRef' && x.bizId === tempId),
      '开启后单镜首帧快照包含临时参考素材', JSON.stringify(singleWithTempJob.request.tempRefBizIds ?? []))

    const batchWithTemp = await appApi.jobs.batchCreate({
      root: ROOT, kind: 'image', shotBizIds: [s1.shotBizId],
      providerId: MOCK_PROVIDER_ID, modelId: MOCK_IMAGE_MODEL, n: 1,
      shotConfigs: {
        [s1.shotBizId]: { prompt: '一致性首帧', tempRefBizIds: [tempId] },
      },
    })
    ok(batchWithTemp.jobs.length === 1, '批量首帧：显式开启临时参考后创建任务')
    ok(JSON.stringify(stableRequest(batchWithTemp.jobs[0].request)) === JSON.stringify(stableRequest(singleWithTempJob.request)),
      '单镜与批量的提示词 / 资产引用 / 参考图快照一致')
    ok(Array.isArray(batchWithTemp.jobs[0].request?.referenceImages) &&
      batchWithTemp.jobs[0].request.referenceImages.some((x) => x.source === 'tempRef'),
      '批量首帧沿用逐镜临时参考素材选择')

    const batchOverrides = await appApi.jobs.batchCreate({
      root: ROOT, kind: 'image', shotBizIds: [s1.shotBizId],
      providerId: MOCK_PROVIDER_ID, modelId: MOCK_IMAGE_MODEL, n: 1,
      shotConfigs: {
        [s1.shotBizId]: { prompt: '逐镜参数覆盖', modelId: MOCK_IMAGE_MODEL, size: '1280x720', n: 2 },
      },
    })
    ok(batchOverrides.jobs.length === 2 &&
      batchOverrides.jobs.every((j) => j.request?.requestedCount === 2 && j.request?.size === '1280x720'),
      '逐镜参数覆盖：本镜张数与尺寸写入任务快照', `jobs=${batchOverrides.jobs.length}`)
    const batchVideoOverride = await appApi.jobs.batchCreate({
      root: ROOT, kind: 'video', shotBizIds: [s1.shotBizId],
      providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL, duration: 5, aspectRatio: '16:9',
      shotConfigs: {
        [s1.shotBizId]: { prompt: '逐镜视频参数', duration: 10, aspectRatio: '9:16' },
      },
    })
    ok(batchVideoOverride.jobs.length === 1 && batchVideoOverride.jobs[0].request?.duration === 10 &&
      batchVideoOverride.jobs[0].request?.aspectRatio === '9:16',
      '逐镜视频参数覆盖：时长与比例写入任务快照')

    const moreRefs = []
    for (const seed of ['limit-c', 'limit-d', 'limit-e', 'limit-f']) {
      const file = join(FIXTURES, `${seed}.png`)
      writePng(file, seed)
      moreRefs.push(file)
    }
    await appApi.workbench.importTempRef({
      root: ROOT, shotBizId: s1.shotBizId, files: moreRefs,
    })
    detail = await appApi.workbench.shotDetail({ root: ROOT, shotBizId: s1.shotBizId })
    const allTempIds = detail.refs.map((r) => r.bizId)
    const tooMany = await catches(() => appApi.workbench.generateImage({
      root: ROOT, shotBizId: s1.shotBizId, prompt: '超限测试',
      providerId: MOCK_PROVIDER_ID, modelId: MOCK_IMAGE_MODEL, n: 1,
      tempRefBizIds: allTempIds,
    }))
    ok(tooMany?.code === 'tooManyReferences' && /最多支持 4 张参考图/.test(tooMany?.message ?? '') &&
      /不会自动截断|请减少参考图/.test(tooMany?.message ?? ''),
      '临时参考素材超过模型上限时明确失败并提示减少，不静默截断', tooMany?.message)
  } finally {
  stopAllJobLoops()
  closeAllSessions()
  for (const dir of [ROOT, FIXTURES]) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log(`失败项：${fails.join('、')}`)
  process.exit(1)
}
console.log('✅ PASS —— UI-08 A–G 后端链路可用')
