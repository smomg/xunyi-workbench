#!/usr/bin/env node
/**
 * 资料中心查询自检（doc.list / doc.detail）。
 *
 *   node .cache/doc-query-test.mjs
 *
 * 覆盖：
 *   1 导入 1 项目 / 1 集 / 1 剧本 / 1 场次 / 2 角色 / 1 场景 / 1 道具 /
 *     1 镜 / 1 提示词 / 1 关系 / 1 Issue
 *   2 每个分类 doc.list 行数与名称
 *   3 doc.detail 字段含中文 label 与值（含引用对象名解析）
 *   4 import 分类能列出导入包
 *   5 关键词搜索 / 不存在的 ID 报错
 *
 * 测试工程建在 .cache/doc-query-<时间戳>，跑完删掉。
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions } from '../src/main/api/index.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const CACHE = join(HERE, '..', '.cache')
const TS = Date.now()
const PROJECT = join(CACHE, `doc-query-${TS}`)
const FIX = join(CACHE, `doc-query-fixtures-${TS}`)

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)
const hasLabel = (fields, label) => fields.some((f) => f.label === label)
const valueOf = (fields, label) => fields.find((f) => f.label === label)?.value ?? ''

const DATA = {
  project: {
    id: 'TMP_PROJECT_001',
    name: '资料查询测试项目',
    project_type: '短剧',
    description: 'doc.list / doc.detail 自检',
    aspect_ratio: '9:16',
  },
  episodes: [
    { id: 'TMP_EP_001', episode_number: 1, title: '第一集 雨夜', summary: '雨夜门口的相遇' },
  ],
  scripts: [
    {
      id: 'TMP_SCRIPT_001',
      episode_biz_id: 'TMP_EP_001',
      title: '第一集成稿',
      content: '她站在门口。\n她：我等你很久了。',
      content_format: 'markdown',
      source_name: 'ep01.md',
    },
  ],
  scene_occurrences: [
    {
      id: 'TMP_OCC_001',
      episode_biz_id: 'TMP_EP_001',
      scene_biz_id: 'TMP_SCENE_001',
      scene_number: 1,
      time_of_day: '夜',
      interior_exterior: '外',
      location_description: '老宅门口',
    },
  ],
  characters: [
    {
      id: 'TMP_CHAR_001',
      name: '林晚',
      aliases: ['小晚'],
      gender: '女',
      age: '24',
      identity: '女主角',
      appearance: '黑色长发',
      clothing: '深色风衣',
    },
    { id: 'TMP_CHAR_002', name: '林母', gender: '女', identity: '林晚的母亲' },
  ],
  scenes: [
    {
      id: 'TMP_SCENE_001',
      name: '老宅门口',
      location_type: '室外',
      description: '雨夜的老宅门口',
      fixed_elements: ['石阶', '旧木门'],
      lighting: '路灯',
    },
  ],
  props: [
    { id: 'TMP_PROP_001', name: '旧信封', category: '信件', description: '泛黄的信封' },
  ],
  shots: [
    {
      id: 'TMP_SHOT_001',
      episode_biz_id: 'TMP_EP_001',
      scene_occurrence_biz_id: 'TMP_OCC_001',
      scene_biz_id: 'TMP_SCENE_001',
      shot_number: 1,
      shot_description: '林晚站在门口',
      shot_size: '远景',
      camera_angle: '平视',
      camera_movement: '固定',
      character_action: '林晚抬头',
      dialogue: '我等你很久了。',
      duration: 3.5,
    },
  ],
  prompts: [
    {
      id: 'TMP_PROMPT_001',
      owner_type: 'shot',
      owner_biz_id: 'TMP_SHOT_001',
      prompt_type: 'video',
      purpose: '镜头视频提示词',
      content: '缓慢推进，雨夜',
    },
  ],
  relationships: [
    {
      id: 'TMP_REL_001',
      relation_kind: 'character_relation',
      source_biz_id: 'TMP_CHAR_001',
      target_biz_id: 'TMP_CHAR_002',
      relation_type: '母女',
      description: '林晚是林母的女儿',
    },
  ],
  issues: [
    {
      id: 'TMP_ISSUE_001',
      object_type: 'character',
      object_biz_id: 'TMP_CHAR_001',
      field_path: 'appearance',
      issue_type: '待补充',
      description: '林晚的外貌描述不足',
      reason: 'AI 整理时未给出服装',
      status: 'pending',
    },
  ],
}

async function list(category, keyword) {
  return (await appApi.docQuery.list({ root: PROJECT, category, keyword })).rows
}

async function detail(category, id) {
  return appApi.docQuery.detail({ root: PROJECT, category, id })
}

mkdirSync(FIX, { recursive: true })

try {
  head('① 建工程 + 导入一份 JSON')
  await appApi.project.create({ root: PROJECT, name: '资料查询自检工程' })
  const jsonPath = join(FIX, 'doc-query-sample.json')
  writeFileSync(jsonPath, JSON.stringify(DATA, null, 2), 'utf8')

  const pv = await appApi.docImport.preview({ root: PROJECT, filePath: jsonPath })
  ok(pv.summary.error === 0, 'preview 0 错误', JSON.stringify(pv.summary))
  const rep = await appApi.docImport.commit({ root: PROJECT, packageId: pv.packageId })
  ok(rep.created === 12 && rep.errors === 0, 'commit 12 新建 / 0 错误',
    JSON.stringify({ created: rep.created, errors: rep.errors }))

  head('② doc.list：每个分类的行数与名称')
  const project = await list('project')
  ok(project.length === 1 && project[0].name === '资料查询测试项目', 'project 1 行 / 名称',
    `${project.length} ${project[0]?.name}`)

  const episode = await list('episode')
  ok(episode.length === 1 && episode[0].name === '第一集 雨夜', 'episode 1 行 / 名称',
    `${episode.length} ${episode[0]?.name}`)

  const script = await list('script')
  ok(script.length === 1 && script[0].name === '第一集成稿', 'script 1 行 / 名称',
    `${script.length} ${script[0]?.name}`)
  ok(script[0]?.type === 'Markdown', 'script 类型翻成 Markdown', script[0]?.type)

  const occ = await list('scene_occurrence')
  ok(occ.length === 1 && occ[0].name.includes('老宅门口'),
    'scene_occurrence 1 行 / 名称', `${occ.length} ${occ[0]?.name}`)

  const chars = await list('character')
  const charNames = chars.map((r) => r.name).sort()
  ok(chars.length === 2 && charNames.join(',') === '林晚,林母', 'character 2 行 / 名称',
    charNames.join(','))

  const scene = await list('scene')
  ok(scene.length === 1 && scene[0].name === '老宅门口', 'scene 1 行 / 名称',
    `${scene.length} ${scene[0]?.name}`)

  const prop = await list('prop')
  ok(prop.length === 1 && prop[0].name === '旧信封', 'prop 1 行 / 名称',
    `${prop.length} ${prop[0]?.name}`)

  const shot = await list('shot')
  ok(shot.length === 1 && shot[0].name.includes('S001') && shot[0].name.includes('林晚站在门口'),
    'shot 1 行 / 名称', `${shot.length} ${shot[0]?.name}`)

  const prompt = await list('prompt')
  ok(prompt.length === 1 && prompt[0].name === '镜头视频提示词', 'prompt 1 行 / 名称',
    `${prompt.length} ${prompt[0]?.name}`)
  ok(prompt[0]?.type === '视频提示词' && prompt[0]?.sub.includes('S001'),
    'prompt 类型 + 归属镜头名', `${prompt[0]?.type} / ${prompt[0]?.sub}`)

  const rel = await list('relationship')
  ok(rel.length === 1 && rel[0].name === '母女', 'relationship 1 行 / 名称',
    `${rel.length} ${rel[0]?.name}`)
  ok(rel[0]?.sub.includes('林晚') && rel[0]?.sub.includes('林母'),
    'relationship 显示来源/目标对象名', rel[0]?.sub)

  const issue = await list('issue')
  ok(issue.length === 1 && issue[0].name.includes('林晚的外貌描述不足'), 'issue 1 行 / 名称',
    `${issue.length} ${issue[0]?.name}`)
  ok(issue[0]?.sub.includes('林晚') && issue[0]?.type === '待确认',
    'issue 显示来源对象名 + 状态', `${issue[0]?.type} / ${issue[0]?.sub}`)

  head('③ 关键词搜索')
  const kw = await list('character', '小晚')
  ok(kw.length === 1 && kw[0].name === '林晚', 'character 搜「小晚」→ 1 条', String(kw.length))
  const kw2 = await list('character', '林晚')
  ok(kw2.length === 2, 'character 搜「林晚」→ 2 条（林母简介里也有）', String(kw2.length))
  const kwRel = await list('relationship', '母女')
  ok(kwRel.length === 1, 'relationship 搜「母女」→ 1 条', String(kwRel.length))
  const kwNone = await list('character', '不存在的人')
  ok(kwNone.length === 0, '搜不到 → 0 条', String(kwNone.length))

  head('④ doc.detail：中文字段 label 与值')
  const charRow = chars.find((r) => r.name === '林晚')
  const charDetail = await detail('character', charRow.id)
  ok(charDetail.type === '角色', 'detail.type = 角色', charDetail.type)
  ok(charDetail.fields.every((f) => f.label && !f.label.includes('_')), '所有 label 是中文')
  ok(valueOf(charDetail.fields, '角色名称') === '林晚', '角色名称 = 林晚')
  ok(valueOf(charDetail.fields, '别名') === '小晚', '别名解析成「小晚」')
  ok(valueOf(charDetail.fields, '性别') === '女', '性别 = 女')
  ok(valueOf(charDetail.fields, '外貌') === '黑色长发', '外貌 = 黑色长发')

  const shotDetail = await detail('shot', shot[0].id)
  ok(valueOf(shotDetail.fields, '景别') === '远景', '景别 = 远景')
  ok(valueOf(shotDetail.fields, '台词') === '我等你很久了。', '台词值正确')
  ok(valueOf(shotDetail.fields, '所属分集').includes('EP001'), '所属分集解析成 EP001…',
    valueOf(shotDetail.fields, '所属分集'))
  ok(Number(valueOf(shotDetail.fields, '时长（秒）')) === 3.5, '时长 = 3.5')

  const relDetail = await detail('relationship', rel[0].id)
  ok(hasLabel(relDetail.fields, '来源对象'), '关系详情有「来源对象」')
  ok(valueOf(relDetail.fields, '来源对象').includes('林晚'), '来源对象 = 林晚…',
    valueOf(relDetail.fields, '来源对象'))
  ok(valueOf(relDetail.fields, '关系类型') === '母女', '关系类型 = 母女')

  const issueDetail = await detail('issue', issue[0].id)
  ok(hasLabel(issueDetail.fields, '问题描述'), '待确认详情有「问题描述」')
  ok(valueOf(issueDetail.fields, '关联对象').includes('林晚'), '关联对象 = 林晚…',
    valueOf(issueDetail.fields, '关联对象'))
  ok(valueOf(issueDetail.fields, '处理状态') === '待确认', '处理状态 = 待确认')

  head('⑤ import 分类')
  const imports = await list('import')
  ok(imports.length === 1, '导入记录 1 条', String(imports.length))
  ok(imports[0]?.name === 'doc-query-sample.json', '导入包文件名正确', imports[0]?.name)
  ok(imports[0]?.type === 'JSON', '导入包格式 = JSON', imports[0]?.type)
  const pkg = await detail('import', imports[0].id)
  ok(pkg.type === '导入记录', 'detail.type = 导入记录', pkg.type)
  ok(valueOf(pkg.fields, '文件名') === 'doc-query-sample.json', '包详情文件名')
  ok(valueOf(pkg.fields, '文件格式') === 'JSON', '包详情格式')
  ok(valueOf(pkg.fields, '状态') === '已确认', '包详情状态 = 已确认')
  ok(valueOf(pkg.fields, '导入方式') === '增量导入', '包详情导入方式')

  head('⑥ doc.center：提示词列表与计数')
  const centerAll = await appApi.docQuery.center({ root: PROJECT, category: 'all' })
  ok(centerAll.counts.prompt === 1, 'doc.center counts.prompt = 1', String(centerAll.counts.prompt))
  ok(centerAll.counts.all === 7, 'doc.center counts.all = 7（六类资料）', String(centerAll.counts.all))
  const centerPrompt = await appApi.docQuery.center({ root: PROJECT, category: 'prompt' })
  const promptRow = centerPrompt.rows[0]
  ok(centerPrompt.rows.length === 1 && promptRow?.category === 'prompt',
    'doc.center prompt 分类 1 行', String(centerPrompt.rows.length))
  ok(String(promptRow?.name ?? '').startsWith('缓慢推进'),
    'prompt 显示名取 content 前 40 字', String(promptRow?.name ?? ''))
  ok(promptRow?.typeLabel === '视频提示词', 'prompt 类型 = 视频提示词', promptRow?.typeLabel)
  const kwPrompt = await appApi.docQuery.center({ root: PROJECT, category: 'prompt', keyword: '雨夜' })
  ok(kwPrompt.rows.length === 1, 'prompt 搜索 content「雨夜」→ 1 条', String(kwPrompt.rows.length))
  const kwOwner = await appApi.docQuery.center({ root: PROJECT, category: 'prompt', keyword: 'EP001_SH001' })
  ok(kwOwner.rows.length === 1, 'prompt 搜索 owner_biz_id → 1 条', String(kwOwner.rows.length))

  const promptDetail = await detail('prompt', promptRow.id)
  ok(valueOf(promptDetail.fields, '提示词内容') === '缓慢推进，雨夜', 'prompt 详情能看 content')
  ok(valueOf(promptDetail.fields, '提示词类型') === '视频提示词', 'prompt 详情类型中文')
  ok(valueOf(promptDetail.fields, '归属类型') === '镜头', 'prompt 详情归属类型 = 镜头')
  const editedPrompt = '缓慢推进，雨夜，镜头轻微晃动'
  await appApi.docEdit.update({
    root: PROJECT, category: 'prompt', bizId: promptRow.id, fields: { content: editedPrompt },
  })
  const promptAfter = await detail('prompt', promptRow.id)
  ok(valueOf(promptAfter.fields, '提示词内容') === editedPrompt, 'prompt 编辑保存后能读回')

  head('⑦ 错误处理')
  let missing = ''
  try { await detail('character', 'CHAR_999') } catch (e) { missing = e instanceof Error ? e.message : String(e) }
  ok(missing.includes('找不到资料'), '不存在的 ID 报错', missing)

  let badCat = ''
  try { await list('nope') } catch (e) { badCat = e instanceof Error ? e.message : String(e) }
  ok(badCat.includes('未知资料分类'), '未知分类报错', badCat)

  head('⑧ doc.relatedPrompts：角色 / 场景 / 道具的相关提示词')
  const charBizId = charRow.id
  const sceneBizId = scene[0].id
  const propBizId = prop[0].id
  const rpImage = await appApi.docEdit.create({
    root: PROJECT,
    category: 'prompt',
    fields: {
      owner_type: 'character',
      owner_biz_id: charBizId,
      prompt_type: 'image',
      purpose: 'anchor',
      content: '林晚正面定妆照\n纯色背景\n全身',
    },
  })
  const rpVideo = await appApi.docEdit.create({
    root: PROJECT,
    category: 'prompt',
    fields: {
      owner_type: 'character',
      owner_biz_id: charBizId,
      prompt_type: 'video',
      purpose: 'shot_video',
      content: '她缓缓抬头，雨声渐弱',
    },
  })
  await appApi.docEdit.create({
    root: PROJECT,
    category: 'prompt',
    fields: {
      owner_type: 'scene',
      owner_biz_id: sceneBizId,
      prompt_type: 'image',
      purpose: 'anchor',
      content: '雨夜老宅门口空镜',
    },
  })
  const propPrompt = await appApi.docEdit.create({
    root: PROJECT,
    category: 'prompt',
    fields: {
      owner_type: 'prop',
      owner_biz_id: propBizId,
      prompt_type: 'image',
      purpose: 'anchor',
      content: '旧信封特写，纸边磨损',
    },
  })

  const charRelated = await appApi.docQuery.relatedPrompts({
    root: PROJECT, category: 'character', bizId: charBizId,
  })
  ok(charRelated.length === 2, 'character 相关提示词 2 条', String(charRelated.length))
  ok(charRelated[0].bizId === rpImage.bizId && charRelated[1].bizId === rpVideo.bizId,
    '按 id 升序返回（新建的在后）', charRelated.map((p) => p.bizId).join(','))
  ok(charRelated[0].promptType === 'image' && charRelated[0].purpose === 'anchor',
    'promptType / purpose 原样返回',
    `${charRelated[0]?.promptType} / ${charRelated[0]?.purpose}`)
  ok(charRelated[1].promptType === 'video' && charRelated[1].purpose === 'shot_video',
    '第二条 video / shot_video',
    `${charRelated[1]?.promptType} / ${charRelated[1]?.purpose}`)
  ok(charRelated[0].content === '林晚正面定妆照\n纯色背景\n全身',
    'content 返回全文（保留换行）', JSON.stringify(charRelated[0].content))
  ok(charRelated.every((p) => Number.isFinite(p.updatedAt) && p.updatedAt > 0),
    '每条带 updatedAt', charRelated.map((p) => p.updatedAt).join(','))

  const sceneRelated = await appApi.docQuery.relatedPrompts({
    root: PROJECT, category: 'scene', bizId: sceneBizId,
  })
  ok(sceneRelated.length === 1 && sceneRelated[0].purpose === 'anchor',
    'scene 只返回本场景的提示词', `${sceneRelated.length} / ${sceneRelated[0]?.purpose}`)

  const propRelated = await appApi.docQuery.relatedPrompts({
    root: PROJECT, category: 'prop', bizId: propBizId,
  })
  ok(propRelated.length === 1 && propRelated[0].bizId === propPrompt.bizId,
    'prop 返回本道具的提示词', `${propRelated.length} / ${propRelated[0]?.bizId}`)
  await appApi.docEdit.remove({ root: PROJECT, category: 'prompt', bizId: propPrompt.bizId })
  const propAfterDelete = await appApi.docQuery.relatedPrompts({
    root: PROJECT, category: 'prop', bizId: propBizId,
  })
  ok(propAfterDelete.length === 0, '逻辑删除的提示词不再返回（deleted_at IS NULL）',
    String(propAfterDelete.length))

  const noOwner = await appApi.docQuery.relatedPrompts({
    root: PROJECT, category: 'scene', bizId: 'SCENE_999',
  })
  ok(Array.isArray(noOwner) && noOwner.length === 0, '没有关联提示词 → 空数组',
    String(noOwner.length))

  let badRelated = ''
  try {
    await appApi.docQuery.relatedPrompts({
      root: PROJECT, category: 'shot', bizId: shot[0].id,
    })
  } catch (e) { badRelated = e instanceof Error ? e.message : String(e) }
  ok(/只支持角色/.test(badRelated), '非法 category 报错（只支持角色 / 场景 / 道具）', badRelated)

  let emptyBiz = ''
  try {
    await appApi.docQuery.relatedPrompts({
      root: PROJECT, category: 'character', bizId: '  ',
    })
  } catch (e) { emptyBiz = e instanceof Error ? e.message : String(e) }
  ok(emptyBiz.includes('缺少资料 ID'), '空 bizId 报错', emptyBiz)
} catch (e) {
  fail++
  console.log('\n💥 测试中断：', e)
} finally {
  try { closeAllSessions() } catch { /* ignore */ }
  for (const d of [PROJECT, FIX]) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }) } catch (e) {
      console.log(`   （清理失败 ${d}：${e.message}）`)
    }
  }
  console.log('\n' + `通过 ${pass} / 失败 ${fail}`)
  if (fail) console.log('失败项：' + fails.join('、'))
  console.log(fail === 0 ? '✅ PASS —— doc.list / doc.detail 可用' : '❌ FAIL —— 见上面的 ❌')
  process.exitCode = fail === 0 ? 0 : 1
}
