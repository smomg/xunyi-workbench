#!/usr/bin/env node
/**
 * 第 3 波 · 资产 / 分镜（B-01 / B-02 / B-03）自检。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/b01-b03-asset-view-test.mjs
 *
 * 覆盖：
 *   B-01 资产视图/用途维度（R-032）
 *     · AssetVersionRow 返回 viewKind；asset.detail 版本列表带用途/视图
 *     · 按视图筛选（共享过滤函数）；设默认按视图隔离（同视图互斥、跨视图共存）
 *     · 导入可指定视图；非法视图被拒
 *     · UI-06 中栏视图切换 / UI-07 目标视图的静态接线
 *   B-02 分镜选资产图片版本
 *     · videoContext 显式选择生效（不再静默按 is_default 取一张）
 *     · 未选择时明确使用默认图，仍写实际版本 ID（usedDefault / imageVersionNo）
 *     · 非法选择被拒；其它资产不受影响；换镜头重置选择的静态接线
 *   B-03 镜头出图任务快照带资产引用
 *     · 快照含镜头 ID / 角色·场景·道具引用 / 资产图片版本 ID / prompt / size / n
 *     · 无资产时为空数组（不是缺失字段）
 *     · 任务中心详情可追溯这些字段
 *
 * 不启动 Electron、不联网；测试工程落在 `.cache/`，跑完删除。
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions, sessionDb } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'
import { mockAdapter } from '../src/main/providers/registry.ts'
import { filterByViewKind, viewKindsPresent } from '../src/shared/view-kind.ts'

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url))
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const DATA = join(ROOT_DIR, '.cache', `b03-data-${STAMP}`)
const P = join(ROOT_DIR, '.cache', `b03-proj-${STAMP}`)
const TMP = join(ROOT_DIR, '.cache', `b03-tmp-${STAMP}`)
mkdirSync(DATA, { recursive: true })
mkdirSync(TMP, { recursive: true })
setAppMeta({ name: 'b01-b03-test', version: 'test', dataDir: DATA })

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
function head(t) {
  console.log(`\n${t}`)
}
async function expectError(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
let pngSeq = 0
/** 每个文件内容都不同（身份是 sha256；同资产同哈希会被跳过） */
function writePng(name) {
  pngSeq += 1
  const path = join(TMP, `${pngSeq}-${name}`)
  writeFileSync(path, Buffer.concat([PNG, Buffer.from(`-${pngSeq}-${name}`)]))
  return path
}

try {
  await appApi.project.create({ root: P, name: 'B-01/B-02/B-03 自检' })
  sessionDb(P)

  head('B-01 ① 导入带视图，AssetVersionRow 返回 viewKind')
  const charAsset = await appApi.asset.create({
    root: P, assetType: 'character', name: '女主',
  })
  const portraitFile = writePng('portrait.png')
  const turnaroundFile = writePng('turnaround.png')
  const closeupFile = writePng('closeup.png')
  await appApi.asset.importImages({
    root: P, assetType: 'character', assetBizId: charAsset.bizId,
    files: [portraitFile], viewKind: 'portrait',
  })
  await appApi.asset.importImages({
    root: P, assetType: 'character', assetBizId: charAsset.bizId,
    files: [turnaroundFile], viewKind: 'turnaround',
  })
  await appApi.asset.importImages({
    root: P, assetType: 'character', assetBizId: charAsset.bizId,
    files: [closeupFile], viewKind: 'closeup',
  })

  let charDetail = await appApi.asset.detail({
    root: P, assetType: 'character', assetBizId: charAsset.bizId,
  })
  const [portraitRow, turnaroundRow, closeupRow] = charDetail.versions
  ok(charDetail.versions.length === 3, '导入 3 张（每个视图一张）', String(charDetail.versions.length))
  ok(portraitRow?.viewKind === 'portrait'
    && turnaroundRow?.viewKind === 'turnaround'
    && closeupRow?.viewKind === 'closeup',
    'AssetVersionRow 返回 viewKind',
    [portraitRow?.viewKind, turnaroundRow?.viewKind, closeupRow?.viewKind].join(' / '))
  ok(portraitRow?.versionNo === 1 && closeupRow?.versionNo === 3,
    '版本行仍带持久化 versionNo（1 / 3）',
    `${portraitRow?.versionNo} / ${closeupRow?.versionNo}`)

  const badView = await expectError(() => appApi.asset.importImages({
    root: P, assetType: 'character', assetBizId: charAsset.bizId,
    files: [writePng('bogus.png')], viewKind: 'not_a_view',
  }))
  ok(badView?.code === 'badViewKind', '非法视图被拒：badViewKind', String(badView?.code))

  head('B-01 ② 按视图筛选（共享过滤函数）')
  const present = viewKindsPresent(charDetail.versions, 'character')
  ok(JSON.stringify(present) === JSON.stringify(['portrait', 'turnaround', 'closeup']),
    '视图清单按注册表顺序列出已出现的视图', JSON.stringify(present))
  const onlyTurnaround = filterByViewKind(charDetail.versions, 'turnaround')
  ok(onlyTurnaround.length === 1 && onlyTurnaround[0].viewKind === 'turnaround',
    '按 view_kind 筛选只返回该视图', String(onlyTurnaround.length))
  const allVersions = filterByViewKind(charDetail.versions, 'all')
  ok(allVersions.length === 3, '全部视图筛选不丢行', String(allVersions.length))

  head('B-01 ③ 设默认按视图隔离')
  for (const v of charDetail.versions) {
    await appApi.asset.adopt({ root: P, versionBizId: v.bizId })
  }
  const setPortrait = await appApi.asset.setDefault({ root: P, versionBizId: portraitRow.bizId })
  ok(setPortrait.isDefault === true, '定妆照默认设置成功')
  const setTurnaround = await appApi.asset.setDefault({ root: P, versionBizId: turnaroundRow.bizId })
  ok(setTurnaround.isDefault === true, '三视图默认设置成功（不顶掉定妆照）')

  charDetail = await appApi.asset.detail({
    root: P, assetType: 'character', assetBizId: charAsset.bizId,
  })
  const defaults = charDetail.versions.filter((v) => v.isDefault)
  ok(defaults.length === 2
    && defaults.some((v) => v.viewKind === 'portrait')
    && defaults.some((v) => v.viewKind === 'turnaround'),
    '两个视图各有一个默认，互不顶替',
    defaults.map((v) => v.viewKind).join(' / '))

  // 同视图换默认：把 closeup 归入 turnaround 并设默认 → 原 turnaround 默认被换下
  await appApi.asset.setDefault({
    root: P, versionBizId: closeupRow.bizId, viewKind: 'turnaround',
  })
  charDetail = await appApi.asset.detail({
    root: P, assetType: 'character', assetBizId: charAsset.bizId,
  })
  const v1 = charDetail.versions.find((v) => v.bizId === portraitRow.bizId)
  const v2 = charDetail.versions.find((v) => v.bizId === turnaroundRow.bizId)
  const v3 = charDetail.versions.find((v) => v.bizId === closeupRow.bizId)
  ok(v1?.isDefault === true, '跨视图的默认保持不变（定妆照仍默认）')
  ok(v2?.isDefault === false && v3?.isDefault === true && v3?.viewKind === 'turnaround',
    '同一视图内换默认：旧默认被换下，新版本归入该视图',
    `v2=${v2?.isDefault} v3=${v3?.isDefault}/${v3?.viewKind}`)

  head('B-01 ④ UI 接线（静态）')
  const read = (rel) => readFileSync(join(ROOT_DIR, rel), 'utf8')
  const assetPanelSrc = read('src/renderer/src/AssetPanel.tsx')
  const genPageSrc = read('src/renderer/src/AssetGenPage.tsx')
  const contractSrc = read('src/shared/ipc-contract.ts')
  /** 产品中文文案已迁入语言包；源码只检查 i18n key，中文值单独核对。 */
  const zhCN = JSON.parse(read('src/shared/i18n/locales/zh-CN.json'))
  const tr = (key) => key.split('.').reduce((obj, part) => (obj == null ? undefined : obj[part]), zhCN)
  ok(/asset-view-tabs/.test(assetPanelSrc) && /viewKindText\(/.test(assetPanelSrc)
    && /assets\.viewKinds\.\$\{raw\}/.test(assetPanelSrc),
    'UI-06 中栏有视图切换标签')
  ok(/viewKind: importViewKind/.test(assetPanelSrc), 'UI-06 导入图片带 viewKind')
  ok(/initialViewKind:/.test(assetPanelSrc) && /initialViewKind\?: string/.test(genPageSrc),
    'UI-06 → UI-07 带目标视图')
  ok(genPageSrc.includes("t('assetGen.right.targetView')")
    && tr('assetGen.right.targetView') === '目标视图（用途）'
    && /viewKind, setViewKind/.test(genPageSrc),
    'UI-07 可选择目标视图')
  ok((genPageSrc.match(/viewKind \? \{ viewKind \}/g) ?? []).length >= 3,
    'UI-07 生成与保存结果都写 viewKind',
    String((genPageSrc.match(/viewKind \? \{ viewKind \}/g) ?? []).length))
  ok(/viewKind\?: string/.test(contractSrc), '契约允许 viewKind（导入 / 生成 / 保存）')

  head('B-02 ① 准备镜头、资产引用与已采用图片')
  const ep = await appApi.workbench.createEpisode({ root: P, title: '第一集' })
  const sc = await appApi.workbench.createScene({
    root: P, episodeBizId: ep.episodeBizId, name: '客厅',
  })
  const shot = await appApi.workbench.createShot({
    root: P, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
    duration: 3,
  })
  const sceneAsset = await appApi.asset.create({ root: P, assetType: 'scene', name: '客厅' })
  const propAsset = await appApi.asset.create({ root: P, assetType: 'prop', name: '旧怀表' })
  await appApi.asset.importImages({
    root: P, assetType: 'scene', assetBizId: sceneAsset.bizId,
    files: [writePng('scene-empty.png')], viewKind: 'empty',
  })
  await appApi.asset.importImages({
    root: P, assetType: 'prop', assetBizId: propAsset.bizId,
    files: [writePng('prop-hero.png')], viewKind: 'hero',
  })
  for (const [type, bizId] of [
    ['scene', sceneAsset.bizId],
    ['prop', propAsset.bizId],
  ]) {
    const d = await appApi.asset.detail({ root: P, assetType: type, assetBizId: bizId })
    await appApi.asset.adopt({ root: P, versionBizId: d.versions[0].bizId })
    await appApi.asset.setDefault({ root: P, versionBizId: d.versions[0].bizId })
  }
  for (const [kind, bizId] of [
    ['character', charAsset.bizId],
    ['scene', sceneAsset.bizId],
    ['prop', propAsset.bizId],
  ]) {
    await appApi.workbench.addRef({ root: P, shotBizId: shot.shotBizId, kind, assetBizId: bizId })
  }
  // 镜头自身要有已采用的输入图（videoContext 需要）
  await appApi.asset.importImages({
    root: P, assetType: 'shot', assetBizId: shot.shotBizId,
    files: [writePng('shot-input.png')],
  })
  let shotDetail = await appApi.workbench.shotDetail({ root: P, shotBizId: shot.shotBizId })
  const shotImage = shotDetail.versions.find((v) => v.mediaType === 'image')
  await appApi.asset.adopt({ root: P, versionBizId: shotImage.bizId })

  head('B-02 ② 未选 → 明确使用默认图并写实际版本 ID')
  const ctxDefault = await appApi.workbench.videoContext({
    root: P, shotBizId: shot.shotBizId, imageVersionBizId: shotImage.bizId,
  })
  ok(ctxDefault.assetRefs.length === 3, '上下文带 3 条资产引用', String(ctxDefault.assetRefs.length))
  const charRefDefault = ctxDefault.assetRefs.find((r) => r.kind === 'character')
  ok(charRefDefault?.imageVersionBizId === portraitRow.bizId,
    '角色未选 → 用默认图版本', charRefDefault?.imageVersionBizId)
  ok(charRefDefault?.usedDefault === true && charRefDefault?.isDefault === true,
    '明确标记「默认」而不是静默取一张',
    `usedDefault=${charRefDefault?.usedDefault} isDefault=${charRefDefault?.isDefault}`)
  ok(charRefDefault?.imageVersionNo === portraitRow.versionNo,
    '带回版本号（界面显示「默认图 Vxxx」）', String(charRefDefault?.imageVersionNo))
  const sceneRefDefault = ctxDefault.assetRefs.find((r) => r.kind === 'scene')
  const sceneSummary = (await appApi.asset.list({ root: P }))
    .find((a) => a.assetBizId === sceneAsset.bizId)
  ok(sceneRefDefault?.imageVersionBizId === sceneSummary?.defaultVersion?.bizId
    && sceneRefDefault?.usedDefault === true,
    '场景引用同样写实际版本 ID', String(sceneRefDefault?.imageVersionBizId))

  head('B-02 ③ 显式选择生效（不再静默按 is_default）')
  const pickedTurnaround = turnaroundRow.bizId // 已采用、viewKind=turnaround
  const ctxPicked = await appApi.workbench.videoContext({
    root: P, shotBizId: shot.shotBizId, imageVersionBizId: shotImage.bizId,
    assetRefs: [{ kind: 'character', assetBizId: charAsset.bizId, imageVersionBizId: pickedTurnaround }],
  })
  const charRefPicked = ctxPicked.assetRefs.find((r) => r.kind === 'character')
  ok(charRefPicked?.imageVersionBizId === pickedTurnaround,
    '用户选的版本原样进入上下文', charRefPicked?.imageVersionBizId)
  ok(charRefPicked?.usedDefault === false,
    '显式选择不标 usedDefault', String(charRefPicked?.usedDefault))
  const sceneRefUntouched = ctxPicked.assetRefs.find((r) => r.kind === 'scene')
  ok(sceneRefUntouched?.usedDefault === true,
    '只选角色不影响其它引用（各自按默认）', String(sceneRefUntouched?.usedDefault))

  const badCandidate = await expectError(() => appApi.workbench.videoContext({
    root: P, shotBizId: shot.shotBizId, imageVersionBizId: shotImage.bizId,
    assetRefs: [{ kind: 'character', assetBizId: charAsset.bizId, imageVersionBizId: shotImage.bizId }],
  }))
  ok(badCandidate?.code === 'assetImageVersionMismatch',
    '选了不属于该资产的版本 → 明确拒绝', String(badCandidate?.code))

  const notAdopted = await expectError(() => appApi.workbench.videoContext({
    root: P, shotBizId: shot.shotBizId, imageVersionBizId: shotImage.bizId,
    assetRefs: [{
      kind: 'character',
      assetBizId: charAsset.bizId,
      imageVersionBizId: 'MV_NOT_EXIST',
    }],
  }))
  ok(notAdopted?.code === 'assetImageVersionNotFound',
    '不存在的版本 → 明确拒绝', String(notAdopted?.code))

  const notReferenced = await expectError(() => appApi.workbench.videoContext({
    root: P, shotBizId: shot.shotBizId, imageVersionBizId: shotImage.bizId,
    assetRefs: [{ kind: 'character', assetBizId: 'CHAR_NOPE', imageVersionBizId: pickedTurnaround }],
  }))
  ok(notReferenced?.code === 'assetNotReferenced',
    '给未关联的资产选图 → 明确拒绝', String(notReferenced?.code))

  head('B-02 ④ UI 接线（静态）')
  const wbPanelSrc = read('src/renderer/src/WorkbenchPanel.tsx')
  ok(/wb08-ref-expand/.test(wbPanelSrc) && /toggleRefImages/.test(wbPanelSrc),
    '资产引用卡可展开图片 / 选择版本')
  ok(/refPicksOf\(detail\)/.test(wbPanelSrc),
    '选择的版本进入生成上下文（refPicksOf）')
  ok(/setRefPicks\(\{\}\)/.test(wbPanelSrc),
    '切换镜头重置选择（切换资产不残留）')

  head('B-03 ① 有资产时快照字段完整')
  mockAdapter.setResultFormat('b64')
  const genJob = await appApi.workbench.generateImage({
    root: P,
    shotBizId: shot.shotBizId,
    prompt: '客厅里，女主拿着怀表回头',
    providerId: 'mock',
    modelId: 'mock-image-1',
    size: '1024x1024',
    n: 1,
    assetRefs: [{ kind: 'character', assetBizId: charAsset.bizId, imageVersionBizId: pickedTurnaround }],
  })
  const job = await appApi.jobs.get({ root: P, jobBizId: genJob.jobBizId })
  const req = job.request ?? {}
  ok(req.shotId === shot.shotBizId, '快照含镜头 ID', String(req.shotId))
  ok(Array.isArray(req.characterAssetIds) && req.characterAssetIds.includes(charAsset.bizId),
    '快照含角色引用', JSON.stringify(req.characterAssetIds))
  ok(req.sceneAssetId === sceneAsset.bizId, '快照含场景引用', String(req.sceneAssetId))
  ok(Array.isArray(req.propAssetIds) && req.propAssetIds.includes(propAsset.bizId),
    '快照含道具引用', JSON.stringify(req.propAssetIds))
  ok(Array.isArray(req.assetImageVersionIds)
    && req.assetImageVersionIds.includes(pickedTurnaround),
    '快照含各自选中的资产图片版本 ID', JSON.stringify(req.assetImageVersionIds))
  const snapChar = Array.isArray(req.assetRefs)
    ? req.assetRefs.find((r) => r && r.kind === 'character')
    : null
  ok(snapChar?.imageVersionBizId === pickedTurnaround && snapChar?.usedDefault === false,
    '快照逐项记录实际版本与是否默认',
    `${snapChar?.imageVersionBizId} usedDefault=${snapChar?.usedDefault}`)
  ok(snapChar?.imageVersionNo === turnaroundRow.versionNo,
    '快照带版本号（Vxxx 可追溯）', String(snapChar?.imageVersionNo))
  ok(req.prompt === '客厅里，女主拿着怀表回头'
    && req.size === '1024x1024' && req.n === 1,
    '快照含 prompt / size / n',
    `${String(req.prompt).slice(0, 6)}… ${req.size} n=${req.n}`)

  head('B-03 ② 无资产时为空数组（不是缺失）')
  const bareShot = await appApi.workbench.createShot({
    root: P, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
    duration: 2,
  })
  const bareJob = await appApi.workbench.generateImage({
    root: P, shotBizId: bareShot.shotBizId, prompt: '空镜：窗外下雨',
    providerId: 'mock', modelId: 'mock-image-1', n: 1,
  })
  const bare = (await appApi.jobs.get({ root: P, jobBizId: bareJob.jobBizId })).request ?? {}
  ok(Array.isArray(bare.characterAssetIds) && bare.characterAssetIds.length === 0,
    '无角色引用 → 空数组', JSON.stringify(bare.characterAssetIds))
  ok(Array.isArray(bare.propAssetIds) && bare.propAssetIds.length === 0,
    '无道具引用 → 空数组', JSON.stringify(bare.propAssetIds))
  ok(bare.sceneAssetId === null, '无场景引用 → null（字段存在）', String(bare.sceneAssetId))
  ok(Array.isArray(bare.assetImageVersionIds) && bare.assetImageVersionIds.length === 0,
    '无资产图片版本 → 空数组', JSON.stringify(bare.assetImageVersionIds))
  ok(Array.isArray(bare.assetRefs) && bare.assetRefs.length === 0,
    '无资产引用 → 空数组', JSON.stringify(bare.assetRefs))

  head('B-03 ③ 任务中心可追溯')
  const tc = await appApi.taskCenter.detail({ projectPath: P, jobBizId: genJob.jobBizId })
  const inputNames = tc.input.map((p) => p.name)
  for (const name of ['镜头 ID', '角色引用', '场景引用', '道具引用', '资产图片版本 ID', '图片尺寸', '生成数量']) {
    ok(inputNames.includes(name), `任务中心输入含「${name}」`)
  }
  const detailRow = tc.input.find((p) => p.name === '资产引用详情')
  ok(detailRow?.value.includes(pickedTurnaround),
    '任务中心资产引用详情带实际版本 ID', detailRow?.value)

  // 镜头详情「查看生成参数」：保存这条结果后，按版本反查到同一份任务快照
  const downloaded = job.results.find((r) => r.mediaType === 'image' && r.fileStatus === 'downloaded')
  ok(Boolean(downloaded), '生成结果已下载（可保存后用镜头详情追溯）')
  const saved = await appApi.media.saveResult({
    root: P, resultBizId: downloaded.bizId, assetType: 'shot', assetBizId: shot.shotBizId,
  })
  const wbParams = await appApi.workbench.imageParams({ root: P, versionBizId: saved.versionBizId })
  ok(Array.isArray(wbParams?.params?.assetImageVersionIds)
    && wbParams.params.assetImageVersionIds.includes(pickedTurnaround),
    '镜头详情「查看生成参数」读同一份任务快照',
    JSON.stringify(wbParams?.params?.assetImageVersionIds))
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
} finally {
  closeAllSessions()
  try { rmSync(P, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
  try { rmSync(DATA, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
  try { rmSync(TMP, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
  console.log('\n测试工程已删除：', P)
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— B-01 视图维度 / B-02 资产图片版本 / B-03 任务快照')
