#!/usr/bin/env node
/**
 * English Guide Package 导入兼容验收。
 *
 * 覆盖：
 *   ① 英文枚举 → 现有中文规范值（大小写不敏感 / 同义词 / 中文与未知值原样 / 自由文本不动）；
 *   ② 英文 Markdown（baseline + episode）经真实 docImport.preview 校验无照片类道具错误；
 *   ③ 英文 Markdown 经真实 workbench.previewImport 导入分镜，景别 / 运镜落库为中文规范值；
 *   ④ 中文 Markdown 仍按原值导入 / 校验；
 *   ⑤ 英文界面查询详情 / 列表时枚举显示英文，中文界面默认值不变。
 *
 * 运行：node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/guide-en-import-test.mjs
 * 只用 .cache 下的临时工程；结束关闭会话并删除。
 */

import { writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { appApi, closeAllSessions, sessionDb } from '../src/main/api/index.ts'
import { parseMarkdown } from '../src/main/doc-import/markdown.ts'
import { normalizeGuideEnumValue } from '../src/main/doc-import/guide-en-values.ts'
import { buildGuidePackageEntries } from '../src/shared/guide-package.ts'
import mainI18n from '../src/main/i18n.ts'

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail = '') => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)

const TS = new Date().toISOString().replace(/[:.]/g, '-')
const ROOT = join(process.cwd(), '.cache', `guide-en-import-${TS}`)
const ROOT_WB = join(process.cwd(), '.cache', `guide-en-storyboard-${TS}`)
const ROOT_TEMPLATES = join(process.cwd(), '.cache', `guide-en-templates-${TS}`)
const ROOT_PUNCT = join(process.cwd(), '.cache', `guide-en-punctuation-${TS}`)
const roots = [ROOT, ROOT_WB, ROOT_TEMPLATES, ROOT_PUNCT]

const ENGLISH_MD = `# English Guide baseline

## Project
name: English Guide Test
project_type: Short drama
language: en

## Episodes
### TMP_EPISODE_001
episode_number: 1
title: Pilot

## Characters
### TMP_CHARACTER_001
name: Lin
appearance: Short black hair, grey coat.

## Scenes
### TMP_SCENE_001
name: Rooftop
location_type: Exterior
description: A windy rooftop at dusk.

## SceneOccurrences
### TMP_SCENEOCCURRENCE_001
episode_biz_id: TMP_EPISODE_001
scene_biz_id: TMP_SCENE_001
scene_number: 1
time_of_day: Day
interior_exterior: Exterior

## Props
### TMP_PROP_001
name: Old photo
category: Photo
description: A worn photo kept in a coat pocket.
notes: No people in the image

### TMP_PROP_002
name: Family album
category: Album
description: A cloth-bound photo album.
notes: Unnamed person in the image; no character anchor

### TMP_PROP_003
name: Chat log
category: Record
description: Messages shown on a phone screen.

## Shots
### TMP_SHOT_001
episode_biz_id: TMP_EPISODE_001
scene_occurrence_biz_id: TMP_SCENEOCCURRENCE_001
shot_number: 1
shot_description: The old photo lies on the wet concrete.
shot_size: Full shot
camera_angle: Slightly high angle
camera_movement: Push in
duration: 3

### TMP_SHOT_002
episode_biz_id: TMP_EPISODE_001
scene_occurrence_biz_id: TMP_SCENEOCCURRENCE_001
shot_number: 2
shot_description: A close view of the photo.
shot_size: close-up
camera_angle: low angle
camera_movement: static
duration: 2.5
`

const CHINESE_MD = `# 中文兼容

## Project
name: 中文兼容测试

## Episodes
### TMP_EPISODE_ZH
episode_number: 1
title: 第一集

## Scenes
### TMP_SCENE_ZH
name: 天台
description: 夜晚的天台。

## SceneOccurrences
### TMP_SCENEOCCURRENCE_ZH
episode_biz_id: TMP_EPISODE_ZH
scene_biz_id: TMP_SCENE_ZH
scene_number: 1
time_of_day: 夜
interior_exterior: 外

## Props
### TMP_PROP_ZH
name: 旧照片
category: 照片
description: 一张旧照片。
notes: 画面内无人物

## Shots
### TMP_SHOT_ZH
episode_biz_id: TMP_EPISODE_ZH
scene_occurrence_biz_id: TMP_SCENEOCCURRENCE_ZH
shot_number: 1
shot_description: 她用指尖擦过照片。
shot_size: 特写
camera_angle: 俯拍
camera_movement: 固定
duration: 2
`

const objOf = (doc, type, id) => {
  const list = {
    Episode: doc.episodes, Shot: doc.shots, SceneOccurrence: doc.sceneOccurrences,
    Prop: doc.props, Character: doc.characters, Scene: doc.scenes,
  }[type] ?? []
  return list.find((o) => o.id === id)
}
const fieldValue = (detail, key) => detail.fields.find((f) => f.key === key)?.value

try {
  head('① 英文枚举映射（含同义词 / 大小写 / 中文与未知值原样）')
  const shotSizeCases = [
    ['Extreme long shot', '大远景'], ['Long shot', '远景'], ['Full shot', '全景'],
    ['Medium full shot', '中全景'], ['Medium shot', '中景'], ['Medium close-up', '中近景'],
    ['Close shot', '近景'], ['Close-up', '特写'], ['Extreme close-up', '大特写'],
    ['Empty shot', '空镜'],
  ]
  let shotSizeOk = true
  for (const [en, zh] of shotSizeCases) {
    if (normalizeGuideEnumValue('shot_size', en) !== zh) {
      shotSizeOk = false
      console.log(`    shot_size ${en} ≠ ${zh}`)
    }
  }
  ok(shotSizeOk, 'shot_size 十个英文值 → 十个中文规范值')

  const angleCases = [
    ['Eye-level', '平视'], ['Slightly high angle', '略俯'], ['High angle', '俯视'],
    ['Slightly low angle', '略仰'], ['Low angle', '仰视'], ['Rear three-quarter view', '侧后方'],
    ['Over-the-shoulder', '越肩'], ['Point of view (POV)', '主观视角'],
    ['Eye level', '平视'], ['High-angle', '俯视'], ['Low-angle', '仰视'],
    ['Slightly high', '略俯'], ['Slightly low', '略仰'], ['Rear three-quarter', '侧后方'],
    ['Rear view', '侧后方'], ['Over the shoulder', '越肩'], ['POV', '主观视角'],
  ]
  ok(angleCases.every(([en, zh]) => normalizeGuideEnumValue('camera_angle', en) === zh),
    'camera_angle 规范值 + 词表同义词全部映射')

  const movementCases = [
    ['Fixed', '固定'], ['Lateral track', '横移'], ['Push in', '推进'], ['Pull out', '后拉'],
    ['Handheld', '手持'], ['Pan', '摇'], ['Crane up/down', '升降'], ['Tracking shot', '跟拍'],
    ['Zoom', '变焦'],
    ['Static', '固定'], ['Move in', '推进'], ['Push-in', '推进'], ['Move out', '后拉'],
    ['Pull-out', '后拉'], ['Hand-held', '手持'], ['Tilt', '摇'], ['Rise/fall', '升降'],
    ['Pedestal up/down', '升降'], ['Following shot', '跟拍'], ['Follow', '跟拍'],
    ['Tracking', '跟拍'], ['Zoom in/out', '变焦'],
  ]
  ok(movementCases.every(([en, zh]) => normalizeGuideEnumValue('camera_movement', en) === zh),
    'camera_movement 规范值 + 词表同义词全部映射')

  ok(normalizeGuideEnumValue('time_of_day', 'Day') === '日'
    && normalizeGuideEnumValue('time_of_day', 'NIGHT') === '夜'
    && normalizeGuideEnumValue('interior_exterior', 'Interior') === '内'
    && normalizeGuideEnumValue('interior_exterior', 'EXTERIOR') === '外',
    'time_of_day / interior_exterior 大小写不敏感映射')
  ok(normalizeGuideEnumValue('shot_size', 'FULL SHOT') === '全景'
    && normalizeGuideEnumValue('camera_angle', 'eye LEVEL') === '平视'
    && normalizeGuideEnumValue('camera_movement', 'handheld') === '手持',
    '英文枚举大小写不敏感')
  ok(normalizeGuideEnumValue('shot_size', '全景') === '全景'
    && normalizeGuideEnumValue('camera_angle', '俯拍') === '俯拍'
    && normalizeGuideEnumValue('camera_movement', '推进') === '推进'
    && normalizeGuideEnumValue('time_of_day', '日') === '日'
    && normalizeGuideEnumValue('interior_exterior', '内') === '内',
    '已是中文的值原样保留（旧中文行为不变）')
  ok(normalizeGuideEnumValue('shot_size', 'Two-shot') === 'Two-shot'
    && normalizeGuideEnumValue('camera_angle', 'Dutch angle') === 'Dutch angle'
    && normalizeGuideEnumValue('camera_movement', 'Orbit') === 'Orbit',
    '未知枚举值原样保留')
  ok(normalizeGuideEnumValue('name', 'Push in') === 'Push in'
    && normalizeGuideEnumValue('description', 'Day') === 'Day'
    && normalizeGuideEnumValue('category', 'Photo') === 'Photo'
    && normalizeGuideEnumValue('notes', 'No people in the image') === 'No people in the image'
    && normalizeGuideEnumValue('location_description', 'Exterior') === 'Exterior'
    && normalizeGuideEnumValue('shot_size', 'https://example.com/Push in') === 'https://example.com/Push in',
    '自由文本 / 非枚举字段 / 含枚举词的 URL 不被改写')

  head('② 英文 Markdown 解析 + docImport.preview')
  const enDoc = parseMarkdown(ENGLISH_MD)
  const enShot1 = objOf(enDoc, 'Shot', 'TMP_SHOT_001')
  const enShot2 = objOf(enDoc, 'Shot', 'TMP_SHOT_002')
  ok(enShot1?.fields.shot_size === '全景'
    && enShot1?.fields.camera_angle === '略俯'
    && enShot1?.fields.camera_movement === '推进',
    '英文规范枚举 → 中文景别 / 机位 / 运镜',
    JSON.stringify([enShot1?.fields.shot_size, enShot1?.fields.camera_angle, enShot1?.fields.camera_movement]))
  ok(enShot2?.fields.shot_size === '特写'
    && enShot2?.fields.camera_angle === '仰视'
    && enShot2?.fields.camera_movement === '固定',
    '英文小写枚举同样归一',
    JSON.stringify([enShot2?.fields.shot_size, enShot2?.fields.camera_angle, enShot2?.fields.camera_movement]))
  const enOcc = objOf(enDoc, 'SceneOccurrence', 'TMP_SCENEOCCURRENCE_001')
  ok(enOcc?.fields.time_of_day === '日' && enOcc?.fields.interior_exterior === '外',
    '英文 time_of_day / interior_exterior → 中文规范值',
    JSON.stringify([enOcc?.fields.time_of_day, enOcc?.fields.interior_exterior]))
  const enPhoto = objOf(enDoc, 'Prop', 'TMP_PROP_001')
  ok(enPhoto?.fields.name === 'Old photo' && enPhoto?.fields.category === 'Photo'
    && enPhoto?.fields.notes === 'No people in the image',
    '名称 / 类别 / 备注等自由文本不被映射')

  await appApi.project.create({ root: ROOT, name: 'English Guide 导入自检' })
  const enPath = join(ROOT, 'english-baseline.md')
  writeFileSync(enPath, ENGLISH_MD, 'utf8')
  const enPreview = await appApi.docImport.preview({ root: ROOT, filePath: enPath })
  console.log('    summary = ' + JSON.stringify(enPreview.summary))
  ok(enPreview.summary.error === 0 && enPreview.items.every((i) => i.action !== 'error'),
    '英文 Markdown 预览无 error', JSON.stringify(enPreview.summary))
  ok(!enPreview.issues.some((i) => i.level === 'error' && /照片类道具/.test(i.message)),
    '英文 Photo / Album 道具 + 英文人物标记不触发照片依赖错误')
  const nonPhysical = enPreview.issues.find((i) => i.objectBizId === 'TMP_PROP_003')
  ok(Boolean(nonPhysical) && /非实物/.test(nonPhysical.message),
    '英文 Record / Chat 道具被识别为非实物对象（仅 warning）', nonPhysical?.message ?? '(无)')
  ok(enPreview.summary.create === enPreview.summary.total,
    '英文对象全部可 create', `create=${enPreview.summary.create} total=${enPreview.summary.total}`)

  head('③ 提交英文基线 → 落库为中文规范值')
  const enCommit = await appApi.docImport.commit({ root: ROOT, packageId: enPreview.packageId })
  ok(enCommit.errors === 0 && enCommit.created === enPreview.summary.total,
    '英文基线提交成功', `created=${enCommit.created} errors=${enCommit.errors}`)
  const db = sessionDb(ROOT)
  const shot1Row = db.prepare(`SELECT * FROM doc_shot WHERE shot_number = 1`).get()
  const shot2Row = db.prepare(`SELECT * FROM doc_shot WHERE shot_number = 2`).get()
  ok(shot1Row.shot_size === '全景' && shot1Row.camera_angle === '略俯' && shot1Row.camera_movement === '推进',
    '落库 shot_size / camera_angle / camera_movement 为中文规范值',
    JSON.stringify([shot1Row.shot_size, shot1Row.camera_angle, shot1Row.camera_movement]))
  ok(shot2Row.shot_size === '特写' && shot2Row.camera_angle === '仰视' && shot2Row.camera_movement === '固定',
    '第二镜英文小写枚举落库为中文规范值',
    JSON.stringify([shot2Row.shot_size, shot2Row.camera_angle, shot2Row.camera_movement]))
  const occRow = db.prepare(`SELECT * FROM doc_scene_occurrence`).get()
  ok(occRow.time_of_day === '日' && occRow.interior_exterior === '外',
    '落库 time_of_day / interior_exterior 为中文规范值',
    JSON.stringify([occRow.time_of_day, occRow.interior_exterior]))

  head('④ 中文 Markdown 仍按原值导入 / 校验')
  const zhDoc = parseMarkdown(CHINESE_MD)
  const zhShot = objOf(zhDoc, 'Shot', 'TMP_SHOT_ZH')
  const zhOcc = objOf(zhDoc, 'SceneOccurrence', 'TMP_SCENEOCCURRENCE_ZH')
  const zhPhoto = objOf(zhDoc, 'Prop', 'TMP_PROP_ZH')
  ok(zhShot?.fields.shot_size === '特写' && zhShot?.fields.camera_angle === '俯拍'
    && zhShot?.fields.camera_movement === '固定',
    '中文景别 / 机位同义词 / 运镜保持原值',
    JSON.stringify([zhShot?.fields.shot_size, zhShot?.fields.camera_angle, zhShot?.fields.camera_movement]))
  ok(zhOcc?.fields.time_of_day === '夜' && zhOcc?.fields.interior_exterior === '外',
    '中文时间 / 内外景保持原值')
  ok(zhPhoto?.fields.notes === '画面内无人物' && zhPhoto?.fields.category === '照片',
    '中文道具备注 / 类别保持原值')
  const zhPath = join(ROOT, 'chinese-legacy.md')
  writeFileSync(zhPath, CHINESE_MD, 'utf8')
  const zhPreview = await appApi.docImport.preview({ root: ROOT, filePath: zhPath })
  console.log('    summary = ' + JSON.stringify(zhPreview.summary))
  ok(zhPreview.summary.error === 0 && zhPreview.items.every((i) => i.action !== 'error'),
    '中文 Markdown 预览无 error', JSON.stringify(zhPreview.summary))

  head('⑤ 英文界面查询：枚举显示英文；中文默认不变')
  await mainI18n.changeLanguage('en-US')
  const shotId = String(shot1Row.biz_id)
  const occId = String(occRow.biz_id)
  const enShotDetail = await appApi.docQuery.detail({ root: ROOT, category: 'shot', id: shotId })
  ok(fieldValue(enShotDetail, 'shot_size') === 'Full shot'
    && fieldValue(enShotDetail, 'camera_angle') === 'Slightly high angle'
    && fieldValue(enShotDetail, 'camera_movement') === 'Push in',
    '英文详情不显示中文枚举',
    JSON.stringify([
      fieldValue(enShotDetail, 'shot_size'),
      fieldValue(enShotDetail, 'camera_angle'),
      fieldValue(enShotDetail, 'camera_movement'),
    ]))
  const enOccDetail = await appApi.docQuery.detail({ root: ROOT, category: 'scene_occurrence', id: occId })
  ok(fieldValue(enOccDetail, 'time_of_day') === 'Day'
    && fieldValue(enOccDetail, 'interior_exterior') === 'Exterior',
    '英文详情时间 / 内外景显示英文',
    JSON.stringify([fieldValue(enOccDetail, 'time_of_day'), fieldValue(enOccDetail, 'interior_exterior')]))
  const enList = await appApi.docQuery.list({ root: ROOT, category: 'shot' })
  const enListShot = enList.rows.find((r) => r.id === shotId)
  ok(enListShot?.type === 'Full shot', '英文列表景别列显示英文', enListShot?.type)
  await mainI18n.changeLanguage('zh-CN')
  const zhShotDetail = await appApi.docQuery.detail({ root: ROOT, category: 'shot', id: shotId })
  ok(fieldValue(zhShotDetail, 'shot_size') === '全景'
    && fieldValue(zhShotDetail, 'camera_angle') === '略俯'
    && fieldValue(zhShotDetail, 'camera_movement') === '推进',
    '中文详情保持中文规范值',
    JSON.stringify([
      fieldValue(zhShotDetail, 'shot_size'),
      fieldValue(zhShotDetail, 'camera_angle'),
      fieldValue(zhShotDetail, 'camera_movement'),
    ]))
  const zhList = await appApi.docQuery.list({ root: ROOT, category: 'shot' })
  ok(zhList.rows.find((r) => r.id === shotId)?.type === '全景', '中文列表景别列保持中文')

  head('⑥ 英文分镜经 workbench.import 导入')
  await appApi.project.create({ root: ROOT_WB, name: 'English Guide 分镜自检' })
  const ep = await appApi.workbench.createEpisode({ root: ROOT_WB, title: 'Episode 1' })
  const sc = await appApi.workbench.createScene({
    root: ROOT_WB, episodeBizId: ep.episodeBizId, name: 'Rooftop',
  })
  const wbMdPath = join(ROOT_WB, 'storyboard-en.md')
  writeFileSync(wbMdPath, [
    '## Shot',
    '### TMP_SHOT_EN_IMPORT',
    `episode_id: ${ep.episodeBizId}`,
    `scene_occurrence_id: ${sc.sceneOccurrenceBizId}`,
    'shot_number: 10',
    'shot_description: English storyboard shot',
    'shot_size: Close-up',
    'camera_angle: Low angle',
    'camera_movement: Handheld',
    'duration: 2',
  ].join('\n'), 'utf8')
  const wbPreview = await appApi.workbench.previewImport({
    root: ROOT_WB,
    episodeBizId: ep.episodeBizId,
    sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
    filePaths: [wbMdPath],
  })
  ok(wbPreview.files[0]?.status === 'parsed', '英文分镜 Markdown 解析成功')
  const wbRow = wbPreview.rows[0]
  ok(wbRow?.shotSize === '特写' && wbRow?.cameraMovement === '手持',
    '分镜预览行景别 / 运镜已归一为中文',
    JSON.stringify([wbRow?.shotSize, wbRow?.cameraMovement]))
  const wbReport = await appApi.workbench.importCommit({
    root: ROOT_WB, batchId: wbPreview.batchId, mode: 'skip',
  })
  ok(wbReport.created === 1 && wbReport.errors.length === 0,
    '英文分镜提交 1 条', JSON.stringify(wbReport))
  const tree = await appApi.workbench.tree({ root: ROOT_WB })
  const importedShot = tree.episodes
    .flatMap((e) => e.scenes.flatMap((s) => s.shots))
    .find((s) => s.shotNumber === 10)
  ok(importedShot?.shotSize === '特写', '分镜列表景别为中文规范值', importedShot?.shotSize ?? '(未入库)')
  const importedDetail = await appApi.workbench.shotDetail({
    root: ROOT_WB, shotBizId: importedShot.shotBizId,
  })
  ok(importedDetail.shot.shotSize === '特写' && importedDetail.shot.cameraMovement === '手持',
    '分镜详情景别 / 运镜为中文规范值',
    JSON.stringify([importedDetail.shot.shotSize, importedDetail.shot.cameraMovement]))

  head('⑦ 官方英文 03/04 模板可直接导入')
  const enPackage = buildGuidePackageEntries('en-US')
  const baselineEntry = enPackage.find((e) => e.name === '03_shared_baseline_template.md')
  const episodeEntry = enPackage.find((e) => e.name === '04_episode_template.md')
  ok(Boolean(baselineEntry) && Boolean(episodeEntry), '英文规范包包含 03/04 模板')
  const parsedTemplateBase = parseMarkdown(baselineEntry.data)
  const templateCharacter = objOf(parsedTemplateBase, 'Character', 'TMP_CHARACTER_001')
  const templateScene = objOf(parsedTemplateBase, 'Scene', 'TMP_SCENE_001')
  const characterPrompt = String(templateCharacter?.fields.visual_prompt ?? '')
  const scenePrompt = String(templateScene?.fields.visual_prompt ?? '')
  ok(characterPrompt.includes('Hair:') && characterPrompt.includes('Face:')
    && characterPrompt.includes('Gaze:') && characterPrompt.includes('Build:')
    && characterPrompt.includes('Clothing:') && characterPrompt.includes('Accessories:')
    && characterPrompt.split('\n').length >= 8,
  '英文角色 visual_prompt 的细项标签不会截断内容',
  characterPrompt.split('\n').length + ' lines')
  ok(templateCharacter?.fields.clothing === 'Grey hooded sweatshirt with dark trousers.',
    '角色 visual_prompt 内的 Clothing 标签不会覆盖服装字段')
  ok(scenePrompt.includes('Materials:') && scenePrompt.includes('Furnishings:')
    && scenePrompt.includes('Lighting:') && scenePrompt.includes('Atmosphere:')
    && scenePrompt.includes('Scale:') && scenePrompt.includes('Viewpoint:'),
  '英文场景 visual_prompt 的细项标签不会截断内容')
  ok(templateScene?.fields.lighting === 'Cool white ceiling light',
    '场景 visual_prompt 内的 Lighting 标签不会覆盖灯光字段')
  await appApi.project.create({ root: ROOT_TEMPLATES, name: 'English Guide 官方模板自检' })
  const templateBaselinePath = join(ROOT_TEMPLATES, '03_shared_baseline_template.md')
  const templateEpisodePath = join(ROOT_TEMPLATES, '04_episode_template.md')
  writeFileSync(templateBaselinePath, baselineEntry.data, 'utf8')
  writeFileSync(templateEpisodePath, episodeEntry.data, 'utf8')
  const templateBasePreview = await appApi.docImport.preview({
    root: ROOT_TEMPLATES,
    filePath: templateBaselinePath,
  })
  ok(templateBasePreview.summary.error === 0,
    '官方英文基线模板预览无 error', JSON.stringify(templateBasePreview.summary))
  const templateBaseCommit = await appApi.docImport.commit({
    root: ROOT_TEMPLATES,
    packageId: templateBasePreview.packageId,
  })
  ok(templateBaseCommit.errors === 0 && templateBaseCommit.created > 0,
    '官方英文基线模板可提交', `created=${templateBaseCommit.created} errors=${templateBaseCommit.errors}`)
  const templateDb = sessionDb(ROOT_TEMPLATES)
  const persistedCharacterId = String(templateDb.prepare(
    'SELECT biz_id FROM doc_character WHERE name = ?',
  ).get('Character A')?.biz_id ?? '')
  const persistedSceneId = String(templateDb.prepare(
    'SELECT biz_id FROM doc_scene WHERE name = ?',
  ).get('Scene A')?.biz_id ?? '')
  const persistedCharacter = await appApi.docQuery.detail({
    root: ROOT_TEMPLATES,
    category: 'character',
    id: persistedCharacterId,
  })
  ok(String(fieldValue(persistedCharacter, 'visual_prompt') ?? '').includes('Face:')
    && String(fieldValue(persistedCharacter, 'visual_prompt') ?? '').includes('Accessories:')
    && fieldValue(persistedCharacter, 'clothing') === 'Grey hooded sweatshirt with dark trousers.',
  '提交后角色 visual_prompt 与服装字段均完整保留')
  const persistedScene = await appApi.docQuery.detail({
    root: ROOT_TEMPLATES,
    category: 'scene',
    id: persistedSceneId,
  })
  ok(String(fieldValue(persistedScene, 'visual_prompt') ?? '').includes('Materials:')
    && String(fieldValue(persistedScene, 'visual_prompt') ?? '').includes('Lighting:')
    && fieldValue(persistedScene, 'lighting') === 'Cool white ceiling light',
  '提交后场景 visual_prompt 与灯光字段均完整保留')
  const templateEpisodePreview = await appApi.docImport.preview({
    root: ROOT_TEMPLATES,
    filePath: templateEpisodePath,
  })
  ok(templateEpisodePreview.summary.error === 0,
    '官方英文分集模板预览无 error', JSON.stringify(templateEpisodePreview.summary))
  const templateEpisodeCommit = await appApi.docImport.commit({
    root: ROOT_TEMPLATES,
    packageId: templateEpisodePreview.packageId,
  })
  ok(templateEpisodeCommit.errors === 0
    && templateEpisodeCommit.created === templateEpisodePreview.summary.total,
  '官方英文分集模板可提交',
  `created=${templateEpisodeCommit.created} total=${templateEpisodePreview.summary.total}`)
  ok(!templateEpisodeCommit.details.some((d) => d.objectType === 'Episode'),
    '模板中的 Pattern B 附录不会被当作分集导入')

  head('⑧ 中英文标点 / 全角符号 / 编码边界')
  const punctuatedMd = '\uFEFF' + ENGLISH_MD
    .replace(
      'appearance: Short black hair, grey coat.',
      [
        'appearance: Short black hair, grey coat.',
        'clothing: grey coat',
        'visual_prompt: Hair: short black hair',
        'Face: narrow face',
        'Clothing: grey coat',
      ].join('\n'),
    )
    .replace(/^([A-Za-z_][\w-]*):/gm, '$1 :')
    .replace(/ :/g, ' :\t')
    .replace(/:/g, '：')
    .replace(/\r?\n/g, '\r\n')
  const punctuatedDoc = parseMarkdown(punctuatedMd)
  const punctuationCharacter = objOf(punctuatedDoc, 'Character', 'TMP_CHARACTER_001')
  const punctuationPrompt = String(punctuationCharacter?.fields.visual_prompt ?? '')
  ok(punctuationCharacter && punctuationPrompt.includes('Hair') && punctuationPrompt.includes('Face')
    && punctuationPrompt.includes('Clothing') && punctuationCharacter.fields.clothing === 'grey coat',
  '全角冒号、字段前后空白和 visual_prompt 标签均能被解析',
  punctuationPrompt.split('\n').length + ' lines')
  const punctuationShot = objOf(punctuatedDoc, 'Shot', 'TMP_SHOT_001')
  ok(punctuationShot?.fields.shot_size === '全景'
    && punctuationShot?.fields.camera_angle === '略俯'
    && punctuationShot?.fields.camera_movement === '推进',
  'CRLF / BOM / 全角冒号 / 制表符下的英文枚举仍正确归一')
  await appApi.project.create({ root: ROOT_PUNCT, name: 'English Guide 标点边界自检' })
  const punctuatedPath = join(ROOT_PUNCT, 'punctuated.md')
  writeFileSync(punctuatedPath, punctuatedMd, 'utf8')
  const punctuationPreview = await appApi.docImport.preview({
    root: ROOT_PUNCT,
    filePath: punctuatedPath,
  })
  ok(punctuationPreview.summary.error === 0,
    '带 BOM / CRLF / 全角标点的英文 Markdown 可预览',
    JSON.stringify(punctuationPreview.summary))
} catch (err) {
  fail++
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', err)
} finally {
  closeAllSessions()
  for (const r of roots) {
    try { rmSync(r, { recursive: true, force: true }) } catch { /* 已删 */ }
  }
}

console.log('\n' + (fail === 0 ? '✅ PASS' : '❌ FAIL') + ` —— 通过 ${pass} / 失败 ${fail}`)
if (fail > 0) console.log('失败项：' + fails.join(' / '))
process.exitCode = fail === 0 ? 0 : 1
