#!/usr/bin/env node
/**
 * 视觉链自检：TMP 临时 ID 模板 → 正式 ID → 生成端消费 visual_prompt / visual_style / 人物动作。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/visual-chain-test.mjs
 *
 * 覆盖：
 *   1) 导入带 visual_prompt / visual_style 的 03 模板后，asset.detail.fields.visual_prompt
 *      与 projectVisualStyle 都有值
 *   2) 资料详情能读到「画面提示词」字段，编辑保存后能读回
 *   3) videoGen.context 的 shotSnapshot.characterAction / projectVisualStyle 都有值
 *   4) 纯函数草稿包含 visual_prompt / 整体视觉定位 / 人物动作，且 visual_prompt 优先于描述
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions, sessionDb } from '../src/main/api/index.ts'
import {
  episodeTemplateText,
  sharedBaselineTemplateText,
} from '../src/shared/guide-package.ts'
import {
  buildAnchorPromptDraft,
  buildAssetPromptDraft,
  buildShotPromptDraft,
  buildVideoPrompt,
  resolveVideoPromptDraft,
} from '../src/shared/prompt-draft.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const TS = new Date().toISOString().replace(/[:.]/g, '-')
const OUT = join(APP, '.cache', `visual-chain-${TS}`)
const ROOT = join(OUT, 'project')
const FIXTURES = join(OUT, 'fixtures')

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? `　${detail}` : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? `　${detail}` : '')) }
}
const head = (t) => console.log('\n' + t)
const q = (db, sql, ...a) => db.prepare(sql).get(...a)

function writePng(path, seed) {
  const headBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  writeFileSync(path, Buffer.concat([headBytes, Buffer.from(`-${seed}`)]))
}

rmSync(OUT, { recursive: true, force: true })
mkdirSync(FIXTURES, { recursive: true })

try {
  // ---------------------------------------------------------------- 1
  head('① 先导入共享基线、再导入分集：TMP 临时 ID → 正式 ID')
  await appApi.project.create({ root: ROOT, name: '视觉链自检' })
  const basePath = join(OUT, '03_模板_共享基线.md')
  writeFileSync(basePath, sharedBaselineTemplateText(), 'utf8')
  const pvBase = await appApi.docImport.preview({ root: ROOT, filePath: basePath })
  ok(pvBase.summary.error === 0, '基线预览无 error', `error=${pvBase.summary.error}`)
  ok(pvBase.summary.conflict === 0 && pvBase.summary.skip === 0,
    '基线预览 0 conflict / 0 skip', JSON.stringify(pvBase.summary))
  const repBase = await appApi.docImport.commit({ root: ROOT, packageId: pvBase.packageId })
  ok(repBase.errors === 0 && repBase.conflicts === 0 && repBase.skipped === 0,
    '基线提交 0 error / 0 conflict / 0 skip', JSON.stringify(repBase))
  // 基线新增一条 asset_reference 示例（TMP_REL_002）：14 → 15
  ok(repBase.created === 17, '基线提交 created=17', `created=${repBase.created}`)

  const epPath = join(OUT, '04_模板_分集.md')
  writeFileSync(epPath, episodeTemplateText(), 'utf8')
  const pvEp = await appApi.docImport.preview({ root: ROOT, filePath: epPath })
  ok(pvEp.summary.error === 0 && pvEp.summary.conflict === 0 && pvEp.summary.skip === 0,
    '分集预览 0 error / 0 conflict / 0 skip', JSON.stringify(pvEp.summary))
  const repEp = await appApi.docImport.commit({ root: ROOT, packageId: pvEp.packageId })
  ok(repEp.errors === 0 && repEp.conflicts === 0 && repEp.skipped === 0,
    '分集提交 0 error / 0 conflict / 0 skip', JSON.stringify(repEp))
  ok(repEp.created === 16, '分集提交 created=16', `created=${repEp.created}`)

  const db = sessionDb(ROOT)
  const shotId = String(q(db, `SELECT biz_id FROM doc_shot`).biz_id)
  ok(shotId === 'EP001_SH001', '镜头拿到正式 ID', shotId)
  ok(String(q(db, `SELECT biz_id FROM doc_character WHERE name = '角色A'`).biz_id) === 'CHAR_001',
    '角色拿到正式 ID CHAR_001')

  // ---------------------------------------------------------------- 2
  head('② 资产详情：fields.visual_prompt + projectVisualStyle')
  const charDetail = await appApi.asset.detail({
    root: ROOT, assetType: 'character', assetBizId: 'CHAR_001',
  })
  ok(String(charDetail.fields.visual_prompt ?? '').includes('头发'),
    '角色 asset.detail.fields.visual_prompt 有值', String(charDetail.fields.visual_prompt ?? ''))
  ok(String(charDetail.projectVisualStyle ?? '').length > 0,
    '角色 asset.detail.projectVisualStyle 有值', String(charDetail.projectVisualStyle ?? ''))
  const sceneDetail = await appApi.asset.detail({
    root: ROOT, assetType: 'scene', assetBizId: 'SCENE_001',
  })
  ok(String(sceneDetail.fields.visual_prompt ?? '').includes('材质'),
    '场景 asset.detail.fields.visual_prompt 有值')
  ok(String(sceneDetail.projectVisualStyle ?? '').length > 0,
    '场景详情也带项目视觉定位')
  const propDetail = await appApi.asset.detail({
    root: ROOT, assetType: 'prop', assetBizId: 'PROP_001',
  })
  ok(String(propDetail.fields.visual_prompt ?? '').includes('材质 / 颜色'),
    '道具 asset.detail.fields.visual_prompt 有值')

  // ---------------------------------------------------------------- 3
  head('③ 资料详情 / 编辑弹窗字段：可见、可改、能读回')
  const d0 = await appApi.docQuery.detail({ root: ROOT, category: 'character', id: 'CHAR_001' })
  const vpField = d0.fields.find((f) => f.key === 'visual_prompt')
  ok(vpField?.label === '画面提示词' && String(vpField.value).includes('头发'),
    '资料详情有「画面提示词」字段', `${vpField?.label}/${String(vpField?.value ?? '').slice(0, 12)}`)
  const edited = '头发：湿发贴额，雨珠未落\n面部：下颌线紧绷，眼神发冷'
  await appApi.docEdit.update({
    root: ROOT, category: 'character', bizId: 'CHAR_001', fields: { visual_prompt: edited },
  })
  const d1 = await appApi.docQuery.detail({ root: ROOT, category: 'character', id: 'CHAR_001' })
  ok(d1.fields.find((f) => f.key === 'visual_prompt')?.value === edited,
    '画面提示词编辑保存后能读回')
  const charAfter = await appApi.asset.detail({
    root: ROOT, assetType: 'character', assetBizId: 'CHAR_001',
  })
  ok(String(charAfter.fields.visual_prompt ?? '') === edited,
    'asset.detail 跟着编辑后的字段走')

  // ---------------------------------------------------------------- 4
  head('④ 视频上下文：characterAction + projectVisualStyle')
  const shotPng = join(FIXTURES, 'shot.png')
  writePng(shotPng, 'visual-chain')
  const imported = await appApi.asset.importImages({
    root: ROOT, assetType: 'shot', assetBizId: shotId, files: [shotPng],
  })
  ok(imported.imported === 1, '导入 1 张镜头图', String(imported.imported))
  const shotDetail = await appApi.asset.detail({
    root: ROOT, assetType: 'shot', assetBizId: shotId,
  })
  const version = shotDetail.versions.find((v) => v.mediaKind === 'image')
  ok(!!version, '镜头图成为版本')
  await appApi.asset.adopt({ root: ROOT, versionBizId: version.bizId })
  const ctx = await appApi.videoGen.context({
    root: ROOT, shotBizId: shotId, mediaVersionBizId: version.bizId,
  })
  ok(String(ctx.shotSnapshot.characterAction ?? '').length > 0,
    'shotSnapshot.characterAction 有值', String(ctx.shotSnapshot.characterAction ?? ''))
  ok(String(ctx.projectVisualStyle ?? '').length > 0,
    'VideoGenContext.projectVisualStyle 有值', String(ctx.projectVisualStyle ?? ''))

  // ---------------------------------------------------------------- 4b
  head('④b 镜头提示词：shot_video 优先 / 无则回退 / 视觉定位追加去重')
  const shotPrompts = ctx.shotPrompts ?? []
  const shotVideoPrompt = shotPrompts.find((p) => p.purpose === 'shot_video')
  const shotImagePrompt = shotPrompts.find((p) => p.purpose === 'shot_image')
  ok(shotPrompts.length >= 2, '上下文带回本镜提示词',
    shotPrompts.map((p) => p.purpose).join(','))
  ok(String(shotVideoPrompt?.content ?? '').includes('镜头视频'),
    'shot_video 提示词内容可读', String(shotVideoPrompt?.content ?? '').slice(0, 12))
  ok(String(shotImagePrompt?.content ?? '').includes('镜头画面图'),
    'shot_image 提示词内容可读')
  const pickVideo = resolveVideoPromptDraft(ctx)
  ok(pickVideo.source === 'shotPrompt', '有 shot_video → 默认来源 shotPrompt', pickVideo.source)
  ok(pickVideo.draft.startsWith(String(shotVideoPrompt?.content ?? '').trim().slice(0, 12)),
    '视频草稿正文直接来自 shot_video content')
  ok(pickVideo.draft.includes(`整体视觉定位：${ctx.projectVisualStyle}`),
    '视频草稿末尾追加项目视觉定位')
  const noVideo = resolveVideoPromptDraft({
    ...ctx,
    shotPrompts: shotPrompts.filter((p) => p.purpose !== 'shot_video'),
  })
  ok(noVideo.source === 'auto', '没有 shot_video → 默认仍自动生成', noVideo.source)
  ok(noVideo.draft === buildVideoPrompt(ctx), '回退草稿仍按镜头资料现拼')
  ok(noVideo.shotImagePrompt?.bizId === shotImagePrompt?.bizId,
    '无 shot_video 时 shot_image 作为可选项', String(noVideo.shotImagePrompt?.bizId ?? ''))
  const styleText = '写实冷调，低饱和'
  const dedupShot = buildShotPromptDraft({
    promptContent: `镜头视频：雨夜推进\n整体视觉定位：${styleText}`,
    projectVisualStyle: styleText,
  })
  ok(dedupShot.split('整体视觉定位：').length - 1 === 1,
    'content 已含视觉定位时 shot 草稿不重复追加')
  const appendShot = buildShotPromptDraft({
    promptContent: '镜头视频：雨夜推进',
    projectVisualStyle: styleText,
  })
  ok(appendShot.endsWith(`整体视觉定位：${styleText}`), '未含视觉定位时追加到末尾')
  ok(!appendShot.includes('用途：') && !appendShot.includes('构图：'),
    'shot 草稿不写死用途 / 构图行')

  // ---------------------------------------------------------------- 5
  head('⑤ 资产提示词：锚点提示词优先 / 无锚点回退 assetProfile')
  ok(Array.isArray(charAfter.prompts), 'asset.detail 带 prompts')
  const anchor = (charAfter.prompts ?? []).find(
    (p) => p.promptType === 'image' && p.purpose === 'anchor',
  )
  ok(!!anchor && anchor.content.includes('角色锚点'), '角色读到锚点提示词',
    `${anchor?.bizId ?? '—'} ${String(anchor?.content ?? '').slice(0, 12)}`)
  ok(String(anchor?.bizId ?? '').startsWith('PROMPT_'), '锚点提示词有正式 ID', anchor?.bizId)
  const promptIds = (shotDetail.prompts ?? []).map((p) => p.bizId)
  ok(promptIds.length === 2 && promptIds.join(',') === [...promptIds].sort().join(','),
    '资产提示词按 id 升序', promptIds.join(','))
  const pickSource = (d) => ((d.prompts ?? []).some(
    (p) => p.promptType === 'image' && p.purpose === 'anchor',
  ) ? 'anchorPrompt' : 'assetProfile')
  ok(pickSource(charAfter) === 'anchorPrompt', '有锚点提示词 → 默认来源 anchorPrompt')
  const anchorDraft = buildAnchorPromptDraft({
    promptContent: anchor.content,
    projectVisualStyle: charAfter.projectVisualStyle,
  })
  ok(anchorDraft.startsWith('角色锚点'), '锚点草稿正文直接来自 content')
  const countOf = (s, sub) => s.split(sub).length - 1
  ok(!anchorDraft.includes('用途：正面全身参考图')
    && countOf(anchorDraft, '构图：') === countOf(anchor.content, '构图：'),
  '锚点草稿不额外写死用途 / 构图行')
  ok(!anchorDraft.includes('左下角') && !anchorDraft.includes('三视图：正面、侧面、背面') &&
    anchorDraft.includes('头发'),
  '锚点草稿只写固定外形，旧视图排版不再进锚点（视图由工具视图模板生成）')
  ok(anchorDraft.includes('整体视觉定位：'),
    '锚点草稿末尾追加项目视觉定位')
  const style = '写实冷调，低饱和'
  const dedupDraft = buildAnchorPromptDraft({
    promptContent: `主体：雨夜天台\n整体视觉定位：${style}`,
    projectVisualStyle: style,
  })
  ok(dedupDraft.split('整体视觉定位：').length - 1 === 1, 'content 已含视觉定位时不重复追加')
  ok(pickSource(shotDetail) === 'assetProfile', '无锚点提示词（镜头）→ 回退 assetProfile')
  const shotFallbackDraft = buildAssetPromptDraft({
    assetName: shotDetail.name,
    assetType: 'shot',
    description: String(shotDetail.fields.notes ?? ''),
    visualPrompt: String(shotDetail.fields.visual_prompt ?? ''),
    projectVisualStyle: shotDetail.projectVisualStyle,
  })
  ok(shotFallbackDraft.includes('用途：镜头画面参考图'), '回退草稿仍是资产资料草稿')

  // ---------------------------------------------------------------- 6
  head('⑥ 草稿纯函数：visual_prompt 优先、风格与人物动作追加')
  const assetDraft = buildAssetPromptDraft({
    assetName: charAfter.name,
    assetType: 'character',
    description: String(charAfter.fields.background ?? ''),
    visualPrompt: String(charAfter.fields.visual_prompt ?? ''),
    projectVisualStyle: charAfter.projectVisualStyle,
  })
  ok(assetDraft.includes('头发：湿发贴额'), '资产草稿主体来自 visual_prompt')
  ok(assetDraft.includes('整体视觉定位：'),
    '资产草稿末尾追加整体视觉定位')
  ok(assetDraft.includes('用途：正面全身参考图') && assetDraft.includes('构图：'),
    '资产草稿保留用途 / 构图行')
  ok(!assetDraft.includes('外观：'), 'visual_prompt 非空时不再拼 description 主体')

  const fallbackDraft = buildAssetPromptDraft({
    assetName: '角色B',
    assetType: 'character',
    description: '深灰棉袄，手背有冻疮',
    visualPrompt: '',
    projectVisualStyle: null,
  })
  ok(fallbackDraft.includes('外观：深灰棉袄，手背有冻疮'),
    'visual_prompt 为空时回退到 name + description')
  ok(!fallbackDraft.includes('整体视觉定位：'), '没有 visual_style 时不加空行')

  const videoDraft = buildVideoPrompt(ctx)
  ok(videoDraft.includes('人物动作：'), '视频草稿含人物动作')
  ok(videoDraft.includes('整体视觉定位：'), '视频草稿含整体视觉定位')
  ok(videoDraft.includes('镜头运动：缓慢推进'), '视频草稿保留镜头运动')
  ok(videoDraft.split('\n').every((line, i, arr) => line === '' || arr.indexOf(line) === i),
    '草稿没有重复行')
} catch (err) {
  fail++
  fails.push('脚本异常')
  console.error('\n❌ 脚本异常：', err)
} finally {
  try { closeAllSessions() } catch {}
  rmSync(OUT, { recursive: true, force: true })
}

console.log(`\n通过 ${pass} / 失败 ${fail}`)
if (fail > 0) {
  console.log('失败项：' + fails.join('；'))
  process.exitCode = 1
} else {
  console.log('✅ PASS —— 视觉链：临时 ID → 正式 ID、visual_prompt / visual_style、人物动作、提示词草稿')
}
