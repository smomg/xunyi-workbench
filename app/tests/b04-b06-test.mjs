#!/usr/bin/env node
/**
 * 第 3 波 · 资产 / 分镜（B-04 / B-05 / B-06）自检。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/b04-b06-test.mjs
 *
 * 覆盖：
 *   B-04 镜头图片导入预览确认（UI-08 §7.2）
 *     · 预览逐文件返回 文件名 / 大小 / 尺寸 / 缩略图 / 目标镜头状态；不写库
 *     · 取消（只预览、不确认）不产生版本
 *     · 确认导入后写库；单个文件失败不吞掉其它文件（部分失败提示）
 *   B-05 图片生成页更换资产（UI-07 §4.4）
 *     · 入口 / 资产选择器 / 手改提示词二次确认的静态接线
 *     · 手改判定纯函数；切换不改全局默认
 *   B-06 文件缺失 / 异常与重新定位（UI-06 §8.4、UI-08 §17.4）
 *     · 版本行返回 fileStatus / fileStatusReason（ok / file_missing / file_invalid）
 *     · 缺失后卡片可显示的持久状态；非法文件 relink 被拒
 *     · 复用 mediaLibrary.relink：恢复文件后状态回到 ok
 *
 * 不启动 Electron、不联网；测试工程落在 `.cache/`，跑完删除。
 */

import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions, sessionDb } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'
import { isPromptHandEdited } from '../src/shared/asset-gen-switch.ts'

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url))
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const DATA = join(ROOT_DIR, '.cache', `b0406-data-${STAMP}`)
const P = join(ROOT_DIR, '.cache', `b0406-proj-${STAMP}`)
const TMP = join(ROOT_DIR, '.cache', `b0406-tmp-${STAMP}`)
mkdirSync(DATA, { recursive: true })
mkdirSync(TMP, { recursive: true })
setAppMeta({ name: 'b04-b06-test', version: 'test', dataDir: DATA })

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
/** 每个文件内容都不同（身份是 sha256） */
function writePng(name) {
  pngSeq += 1
  const path = join(TMP, `${pngSeq}-${name}`)
  writeFileSync(path, Buffer.concat([PNG, Buffer.from(`-${pngSeq}-${name}`)]))
  return path
}
const read = (rel) => readFileSync(join(ROOT_DIR, rel), 'utf8')
/** 产品中文文案已迁入语言包；源码只检查 i18n key，中文值单独核对。 */
const zhCN = JSON.parse(read('src/shared/i18n/locales/zh-CN.json'))
const tr = (key) => key.split('.').reduce((obj, part) => (obj == null ? undefined : obj[part]), zhCN)

try {
  await appApi.project.create({ root: P, name: 'B-04/B-05/B-06 自检' })
  sessionDb(P)
  const ep = await appApi.workbench.createEpisode({ root: P, title: '第一集' })
  const sc = await appApi.workbench.createScene({
    root: P, episodeBizId: ep.episodeBizId, name: '客厅',
  })
  const shot = await appApi.workbench.createShot({
    root: P, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
  })

  head('B-04 ① 导入预览：逐文件信息，不写库')
  const goodPng = writePng('good.png')
  const txtFile = join(TMP, 'not-image.txt')
  writeFileSync(txtFile, 'not an image')
  const missingPng = join(TMP, 'does-not-exist.png')
  const preview = await appApi.asset.importPreview({
    root: P, assetType: 'shot', assetBizId: shot.shotBizId,
    files: [goodPng, goodPng, txtFile, missingPng],
  })
  ok(preview.items.length === 4, '逐文件返回 4 项', String(preview.items.length))
  const first = preview.items[0]
  ok(first?.ok === true && first?.duplicate === false,
    '有效图片：可导入', `ok=${first?.ok} dup=${first?.duplicate}`)
  ok(first?.name === '1-good.png' && first?.size > 0,
    '预览含文件名与大小', `${first?.name} ${first?.size}B`)
  ok(first?.width === 1 && first?.height === 1,
    '预览含图片像素尺寸', `${first?.width}×${first?.height}`)
  ok(typeof first?.thumbDataUrl === 'string' && first.thumbDataUrl.startsWith('data:image/png;base64,'),
    '预览含缩略图 data URL')
  const second = preview.items[1]
  ok(second?.ok === false && second?.duplicate === true,
    '同一文件重复选择 → 标记「将跳过」', `ok=${second?.ok} dup=${second?.duplicate}`)
  ok(typeof second?.reason === 'string' && second.reason.includes('相同'),
    '跳过原因写明内容相同', second?.reason)
  const third = preview.items[2]
  ok(third?.ok === false && third?.duplicate === false && /不支持/.test(third?.reason ?? ''),
    '非图片文件：逐文件报不支持', third?.reason)
  const fourth = preview.items[3]
  ok(fourth?.ok === false && /不存在|读不到/.test(fourth?.reason ?? ''),
    '读不到的文件：逐文件报错，不中断其它', fourth?.reason)

  let detail = await appApi.workbench.shotDetail({ root: P, shotBizId: shot.shotBizId })
  ok(detail.versions.length === 0, '只预览、未确认 → 不写库（取消不写）', String(detail.versions.length))

  head('B-04 ② 确认导入：部分失败不影响其它文件')
  const imported = await appApi.asset.importImages({
    root: P, assetType: 'shot', assetBizId: shot.shotBizId,
    files: [goodPng, goodPng, txtFile, missingPng],
  })
  ok(imported.imported === 1, '有效图片写入 1 张', String(imported.imported))
  ok(imported.skipped === 1, '重复内容跳过 1 张', String(imported.skipped))
  ok(imported.rejected.length === 2,
    '失败逐个返回（非图片 + 不存在）', String(imported.rejected.length))
  ok(imported.rejected.some((r) => r.file === 'not-image.txt')
    && imported.rejected.some((r) => r.file === 'does-not-exist.png'),
    '失败原因带文件名，逐文件展示',
    imported.rejected.map((r) => r.file).join(' / '))
  detail = await appApi.workbench.shotDetail({ root: P, shotBizId: shot.shotBizId })
  ok(detail.versions.length === 1, '确认后只增加 1 个版本（失败文件不建版本）',
    String(detail.versions.length))
  const shotImage = detail.versions[0]

  head('B-04 ③ UI 接线（静态）')
  const wbImportUi = read('src/renderer/src/WorkbenchPanel.tsx')
  ok(/asset\.importPreview/.test(wbImportUi)
    && wbImportUi.includes("t('workbench.imageImport.title')")
    && tr('workbench.imageImport.title') === '导入镜头图片 · 预览',
    'UI-08「导入图片」先打开预览弹窗（不直接写库）')
  ok(wbImportUi.includes("t('workbench.imageImport.target', { label: imgImp.targetLabel })")
    && wbImportUi.includes("t('workbench.imageImport.note')")
    && tr('workbench.imageImport.target') === '目标镜头 {{label}}'
    && tr('workbench.imageImport.note') === '确认前不会复制文件、不会写库',
    '预览显示目标镜头并说明确认前不写库')
  ok(wbImportUi.includes("t('workbench.imageImport.confirm', { count: okCount })")
    && wbImportUi.includes("t('common.cancel')")
    && tr('workbench.imageImport.confirm') === '确认导入（{{count}} 张）'
    && tr('common.cancel') === '取消',
    '弹窗提供确认 / 取消；取消路径不调用 importImages')
  ok(/it\.reason/.test(wbImportUi) && /it\.thumbDataUrl/.test(wbImportUi),
    '逐文件显示缩略图与失败原因（不因一张失败吞掉其它）')

  head('B-06 ① 版本行返回文件状态')
  ok(shotImage.fileStatus === 'ok', '正常文件 → fileStatus=ok', String(shotImage.fileStatus))
  ok(shotImage.fileStatusReason === null, '正常文件没有异常原因', String(shotImage.fileStatusReason))

  // 空文件也登记成一个版本：读路径应报 file_invalid（不新增数据库列）
  const emptyPng = join(TMP, 'empty.png')
  writeFileSync(emptyPng, Buffer.alloc(0))
  const emptyImport = await appApi.asset.importImages({
    root: P, assetType: 'shot', assetBizId: shot.shotBizId, files: [emptyPng],
  })
  ok(emptyImport.imported === 1, '空图片也能导入（文件状态由读侧核对）', String(emptyImport.imported))
  detail = await appApi.workbench.shotDetail({ root: P, shotBizId: shot.shotBizId })
  const emptyVersion = detail.versions.find((v) => v.fileName === 'empty.png')
  ok(emptyVersion?.fileStatus === 'file_invalid',
    '空文件 → fileStatus=file_invalid', String(emptyVersion?.fileStatus))
  ok(typeof emptyVersion?.fileStatusReason === 'string' && emptyVersion.fileStatusReason.length > 0,
    '异常原因非空', String(emptyVersion?.fileStatusReason))

  head('B-06 ② 文件消失 → 持久标识 file_missing')
  // 先留一份内容相同的外部副本（relink 按 sha256 认身份）
  const rescueCopy = join(TMP, 'rescue-copy.png')
  copyFileSync(join(P, shotImage.relPath), rescueCopy)
  rmSync(join(P, shotImage.relPath))
  detail = await appApi.workbench.shotDetail({ root: P, shotBizId: shot.shotBizId })
  const missingVersion = detail.versions.find((v) => v.bizId === shotImage.bizId)
  ok(missingVersion?.fileStatus === 'file_missing',
    '文件不在磁盘 → fileStatus=file_missing', String(missingVersion?.fileStatus))
  ok(typeof missingVersion?.fileStatusReason === 'string'
    && missingVersion.fileStatusReason.includes('找不到'),
    '缺失原因可直接显示在卡片', String(missingVersion?.fileStatusReason))

  head('B-06 ③ 非法文件拒绝 relink')
  const otherPng = writePng('other-content.png')
  const wrongHash = await appApi.mediaLibrary.relink({
    projectPath: P, fileBizId: shotImage.mediaFileBizId, newPath: otherPng,
  })
  ok(wrongHash.ok === false && wrongHash.reason === 'hashMismatch',
    '内容哈希不一致 → 拒绝（身份是 sha256）', `${wrongHash.ok}/${wrongHash.reason}`)
  const wrongType = await appApi.mediaLibrary.relink({
    projectPath: P, fileBizId: shotImage.mediaFileBizId, newPath: txtFile,
  })
  ok(wrongType.ok === false && wrongType.reason === 'typeMismatch',
    '类型类别不一致 → 拒绝', `${wrongType.ok}/${wrongType.reason}`)
  detail = await appApi.workbench.shotDetail({ root: P, shotBizId: shot.shotBizId })
  ok(detail.versions.find((v) => v.bizId === shotImage.bizId)?.fileStatus === 'file_missing',
    '拒绝后状态保持 file_missing（不被写坏）')

  head('B-06 ④ 复用 mediaLibrary.relink → 恢复 ok')
  const relinked = await appApi.mediaLibrary.relink({
    projectPath: P, fileBizId: shotImage.mediaFileBizId, newPath: rescueCopy,
  })
  ok(relinked.ok === true, '哈希一致 → relink 成功', `${relinked.ok}/${relinked.reason ?? ''}`)
  detail = await appApi.workbench.shotDetail({ root: P, shotBizId: shot.shotBizId })
  const restored = detail.versions.find((v) => v.bizId === shotImage.bizId)
  ok(restored?.fileStatus === 'ok', 'relink 后 fileStatus 恢复 ok', String(restored?.fileStatus))
  ok(restored?.fileStatusReason === null, '恢复后异常原因清空', String(restored?.fileStatusReason))
  const again = await appApi.mediaLibrary.relink({
    projectPath: P, fileBizId: shotImage.mediaFileBizId, newPath: rescueCopy,
  })
  ok(again.ok === false && again.reason === 'notMissing',
    '文件已回来时再次 relink → notMissing（不误改）', `${again.ok}/${again.reason}`)

  head('B-06 ⑤ UI 接线（静态）')
  const assetPanelSrc = read('src/renderer/src/AssetPanel.tsx')
  const wbPanelSrc = read('src/renderer/src/WorkbenchPanel.tsx')
  const contractSrc = read('src/shared/ipc-contract.ts')
  ok(/fileStatus: MediaFileStatus/.test(contractSrc)
    && /fileStatusReason: string \| null/.test(contractSrc),
    'AssetVersionRow 暴露 fileStatus / fileStatusReason')
  ok(/downloadStatus: FileStatus \| null/.test(contractSrc),
    '下载层状态改名 downloadStatus，避免与文件健康混淆')
  ok(/mediaFileStatusLabel\(v\.fileStatus\)/.test(assetPanelSrc)
    && assetPanelSrc.includes("t('assets.image.relink')")
    && tr('assets.image.relink') === '重新定位文件…',
    'UI-06 卡片显示异常徽标 + 重新定位入口')
  ok(/workbenchFileStatusText\(v\.fileStatus\)/.test(wbPanelSrc)
      && /relinkImage\(v\)/.test(wbPanelSrc)
    && /v\.fileStatusReason/.test(wbPanelSrc),
    'UI-08 候选卡显示异常徽标 / 原因 + 重新定位入口')
  ok(/mediaLibrary\.relink/.test(assetPanelSrc) && /mediaLibrary\.relink/.test(wbPanelSrc),
    '三页复用素材库 relink 领域逻辑（不复制校验）')
  ok(/原因/.test(assetPanelSrc) || /fileStatusReason/.test(assetPanelSrc),
    'UI-06 显示异常原因')

  head('B-05 ① 入口与选择器（静态）')
  const genSrc = read('src/renderer/src/AssetGenPage.tsx')
  ok(genSrc.includes("t('assetGen.left.switch')") && tr('assetGen.left.switch') === '更换资产',
    'UI-07 左栏有「更换资产」入口')
  ok(/openAssetPicker/.test(genSrc) && /asset\.list/.test(genSrc),
    '入口打开资产选择器（角色 / 场景 / 道具）')
  ok(genSrc.includes("t('assetGen.switch.title')") && genSrc.includes("t('assetGen.switch.keep')")
    && genSrc.includes("t('assetGen.switch.discard')")
    && tr('assetGen.switch.title') === '当前提示词已手动修改'
    && tr('assetGen.switch.keep') === '保留提示词'
    && tr('assetGen.switch.discard') === '放弃修改并重建',
    '切换前检测手改提示词并给出保留 / 重建选择')
  ok(/applyAssetSwitch/.test(genSrc)
    && /setCurrent\(\{/.test(genSrc)
    && /setDraftDescription\(target\.description/.test(genSrc)
    && /setViewKind\(defaultViewKind\(target\.assetType\)\)/.test(genSrc),
    '切换后重建当前资产 / 描述 / 视图上下文')
  ok(!/providers\.setDefaultModel/.test(genSrc),
    '切换资产不改变全局默认模型')

  head('B-05 ② 手改判定（纯函数）')
  ok(isPromptHandEdited('新提示词', '初始提示词', 'manual') === true,
    '来源 manual → 视为手改')
  ok(isPromptHandEdited('改过的文本', '初始文本', 'assetProfile') === true,
    '文本偏离初始草稿 → 视为手改')
  ok(isPromptHandEdited('初始文本', '初始文本', 'assetProfile') === false,
    '文本一致且非 manual → 未手改（直接切换）')
  ok(isPromptHandEdited('  初始文本 ', '初始文本', 'anchorPrompt') === false,
    '首尾空白不算手改')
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
console.log('✅ PASS —— B-04 导入预览 / B-05 更换资产 / B-06 文件状态与重新定位')
