#!/usr/bin/env node
/**
 * UI-06 资产工作台 + B 路验收 4 缺口 自检（后端规则 / 静态接线）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON .cache/ui06-test.mjs
 *
 * 覆盖：
 *   ① 筛选：列表摘要带 6 项筛选用到的字段（无图 / 有图 / 待审核 / 已采用 / 缺默认 / 搜索描述）
 *   ② 批量采用（UI-06 §8.3）+ 默认规则（批量不设默认；候选不能设默认；换默认清旧默认）
 *   ③ 文件缺失 / 空 → 禁止采用，状态不变；恢复文件后可采用；批量采用跳过并汇总
 *   ④ 删除资产（UI-06 §14）：无引用删除成功；镜头引用 / 媒体版本 / 历史任务 → referenced + 计数
 *   ⑤ 拖拽导入接线（静态）：preload files.pathForFile / UI-05、06、07 的 onDragOver + onDrop；
 *      UI-07 结果区「保存选中 / 删除选中」文案
 *
 * 不启动 Electron、不联网；测试工程落在 `.cache/ui06-*`，跑完删除。
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions, closeSession, sessionDb } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url))
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const DATA = join(ROOT_DIR, '.cache', `ui06-data-${STAMP}`)
const P = join(ROOT_DIR, '.cache', `ui06-proj-${STAMP}`)
const TMP = join(ROOT_DIR, '.cache', `ui06-tmp-${STAMP}`)
mkdirSync(DATA, { recursive: true })
mkdirSync(TMP, { recursive: true })
setAppMeta({ name: 'ui06-test', version: 'test', dataDir: DATA })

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
/** 写一张内容不同的 PNG（导入按 sha256 去重，尾部标记保证哈希不同） */
function writePng(name, marker) {
  const buf = Buffer.concat([PNG, Buffer.from(`-${marker}`)])
  const path = join(TMP, name)
  writeFileSync(path, buf)
  return { path, buf }
}
/** 工程内相对路径 → 绝对路径（media/images/... 都是 POSIX 分隔） */
function absInProject(relPath) {
  return join(P, ...String(relPath).split('/'))
}

try {
  await appApi.project.create({ root: P, name: 'UI-06 自检' })
  const db = sessionDb(P)

  head('① 筛选：列表摘要字段')
  const cEmpty = await appApi.asset.create({
    root: P, assetType: 'character', name: '空资产', description: '还没有图片',
  })
  const cPending = await appApi.asset.create({
    root: P, assetType: 'character', name: '待审资产', description: '雨夜短发的女主角',
  })
  const cAdopted = await appApi.asset.create({
    root: P, assetType: 'character', name: '已采用资产', description: '只有采用没有默认',
  })
  const cDefault = await appApi.asset.create({
    root: P, assetType: 'character', name: '默认资产', description: '有默认图',
  })

  const pendingFiles = [writePng('pending-1.png', 'p1'), writePng('pending-2.png', 'p2')]
  await appApi.asset.importImages({
    root: P, assetType: 'character', assetBizId: cPending.bizId,
    files: pendingFiles.map((f) => f.path),
  })
  const adoptedFile = writePng('adopted-1.png', 'a1')
  const adoptedImp = await appApi.asset.importImages({
    root: P, assetType: 'character', assetBizId: cAdopted.bizId, files: [adoptedFile.path],
  })
  await appApi.asset.adopt({
    root: P,
    versionBizId: (await appApi.asset.detail({
      root: P, assetType: 'character', assetBizId: cAdopted.bizId,
    })).versions[0].bizId,
  })
  // 采用后再导入一张 → 留一张候选给「候选不能设默认」的反例
  await appApi.asset.importImages({
    root: P, assetType: 'character', assetBizId: cAdopted.bizId,
    files: [writePng('adopted-candidate.png', 'a2').path],
  })
  const defaultFile = writePng('default-1.png', 'd1')
  await appApi.asset.importImages({
    root: P, assetType: 'character', assetBizId: cDefault.bizId, files: [defaultFile.path],
  })
  const defaultVer = (await appApi.asset.detail({
    root: P, assetType: 'character', assetBizId: cDefault.bizId,
  })).versions[0]
  await appApi.asset.adopt({ root: P, versionBizId: defaultVer.bizId })
  await appApi.asset.setDefault({ root: P, versionBizId: defaultVer.bizId })

  const list = await appApi.asset.list({ root: P })
  const rowOf = (bizId) => list.find((a) => a.assetBizId === bizId)
  ok(rowOf(cEmpty.bizId)?.versionCount === 0, '无图片筛选数据：versionCount=0')
  ok(rowOf(cPending.bizId)?.pendingCount === 2, '待审核筛选数据：pendingCount=2',
    String(rowOf(cPending.bizId)?.pendingCount))
  ok(rowOf(cPending.bizId)?.latestSource === 'imported', '来源筛选数据：latestSource=imported',
    String(rowOf(cPending.bizId)?.latestSource))
  ok(rowOf(cPending.bizId)?.description?.includes('雨夜短发') === true,
    '搜索字段：description 带资产描述')
  ok(rowOf(cAdopted.bizId)?.adoptedCount === 1 && rowOf(cAdopted.bizId)?.defaultVersion === null,
    '缺默认图筛选数据：已采用 1 张但没有默认')
  ok(rowOf(cDefault.bizId)?.defaultVersion?.bizId === defaultVer.bizId,
    '有默认图：defaultVersion 指向采用的那张')
  ok(adoptedImp.imported === 1, '已采用资产导入 1 张（准备候选反例）', String(adoptedImp.imported))
  const candidateInAdopted = (await appApi.asset.detail({
    root: P, assetType: 'character', assetBizId: cAdopted.bizId,
  })).versions.find((v) => v.reviewStatus === 'candidate')
  ok(!!candidateInAdopted, '存在一张候选（准备默认规则反例）')

  head('② 批量采用 + 默认规则')
  const pendingVersions = (await appApi.asset.detail({
    root: P, assetType: 'character', assetBizId: cPending.bizId,
  })).versions
  ok(pendingVersions.length === 2, '待审资产有 2 张候选', String(pendingVersions.length))
  ok(JSON.stringify(pendingVersions.map((v) => v.versionNo)) === '[1,2]',
    '资产版本行带持久化 version_no（1 / 2）',
    JSON.stringify(pendingVersions.map((v) => v.versionNo)))

  const batch1 = await appApi.asset.adoptBatch({
    root: P, versionBizIds: pendingVersions.map((v) => v.bizId),
  })
  ok(batch1.adopted === 2 && batch1.alreadyAdopted === 0 && batch1.skipped.length === 0,
    '批量采用 2 张', `adopted=${batch1.adopted} skipped=${batch1.skipped.length}`)
  const afterBatch = await appApi.asset.detail({
    root: P, assetType: 'character', assetBizId: cPending.bizId,
  })
  ok(afterBatch.versions.every((v) => v.reviewStatus === 'adopted'), '批量采用后全部 adopted')
  ok(afterBatch.versions.every((v) => !v.isDefault), '批量采用不自动设默认')

  const batch2 = await appApi.asset.adoptBatch({
    root: P, versionBizIds: pendingVersions.map((v) => v.bizId),
  })
  ok(batch2.alreadyAdopted === 2 && batch2.adopted === 0, '重复批量采用幂等', `already=${batch2.alreadyAdopted}`)

  const candidateDefault = await expectError(() =>
    appApi.asset.setDefault({ root: P, versionBizId: candidateInAdopted.bizId }))
  ok(candidateDefault?.code === 'notAdopted', '候选不能直接设默认', String(candidateDefault?.code))

  const v1 = pendingVersions[0].bizId
  const v2 = pendingVersions[1].bizId
  const set1 = await appApi.asset.setDefault({ root: P, versionBizId: v1 })
  ok(set1.isDefault === true, '采用后可以设默认', String(set1.isDefault))
  const set2 = await appApi.asset.setDefault({ root: P, versionBizId: v2 })
  ok(set2.isDefault === true, '换一张设默认成功')
  const afterDefault = (await appApi.asset.detail({
    root: P, assetType: 'character', assetBizId: cPending.bizId,
  })).versions
  ok(afterDefault.filter((v) => v.isDefault).length === 1
    && afterDefault.find((v) => v.bizId === v2)?.isDefault === true
    && afterDefault.find((v) => v.bizId === v1)?.isDefault === false,
    '默认唯一：旧的清掉，新的生效')

  head('③ 缺失 / 空文件禁止采用')
  const cMissing = await appApi.asset.create({
    root: P, assetType: 'character', name: '缺文件资产',
  })
  const missingFile = writePng('missing-1.png', 'm1')
  await appApi.asset.importImages({
    root: P, assetType: 'character', assetBizId: cMissing.bizId, files: [missingFile.path],
  })
  const missingVer = (await appApi.asset.detail({
    root: P, assetType: 'character', assetBizId: cMissing.bizId,
  })).versions[0]
  const missingDisk = absInProject(missingVer.relPath)
  rmSync(missingDisk, { force: true })

  const missingAdopt = await expectError(() =>
    appApi.asset.adopt({ root: P, versionBizId: missingVer.bizId }))
  ok(missingAdopt?.code === 'fileMissing', '文件被删后采用被拒：fileMissing', String(missingAdopt?.code))
  const stillCandidate = (await appApi.asset.detail({
    root: P, assetType: 'character', assetBizId: cMissing.bizId,
  })).versions[0]
  ok(stillCandidate.reviewStatus === 'candidate', '被拒后状态仍是 candidate（不写状态）',
    stillCandidate.reviewStatus)

  const missingBatch = await appApi.asset.adoptBatch({
    root: P, versionBizIds: [missingVer.bizId],
  })
  ok(missingBatch.adopted === 0 && missingBatch.skipped.length === 1,
    '批量采用跳过缺文件版本并汇总', `skipped=${missingBatch.skipped.length}`)
  ok(/文件不存在/.test(missingBatch.skipped[0]?.reason ?? ''),
    '跳过原因说明文件不存在', missingBatch.skipped[0]?.reason)

  writeFileSync(missingDisk, missingFile.buf)
  const restored = await appApi.asset.adopt({ root: P, versionBizId: missingVer.bizId })
  ok(restored.reviewStatus === 'adopted', '恢复文件后可以采用', restored.reviewStatus)

  const emptyCharacter = await appApi.asset.create({
    root: P, assetType: 'character', name: '空文件资产',
  })
  const emptyPath = join(TMP, 'empty.png')
  writeFileSync(emptyPath, Buffer.alloc(0))
  await appApi.asset.importImages({
    root: P, assetType: 'character', assetBizId: emptyCharacter.bizId, files: [emptyPath],
  })
  const emptyVer = (await appApi.asset.detail({
    root: P, assetType: 'character', assetBizId: emptyCharacter.bizId,
  })).versions[0]
  const emptyAdopt = await expectError(() =>
    appApi.asset.adopt({ root: P, versionBizId: emptyVer.bizId }))
  ok(emptyAdopt?.code === 'fileEmpty', '空文件不能采用：fileEmpty', String(emptyAdopt?.code))

  head('④ 删除资产：引用检查 + 逻辑删除')
  // 无引用（没有图片、没有镜头、没有任务）→ 删除成功
  const cFree = await appApi.asset.create({ root: P, assetType: 'character', name: '可删除资产' })
  const delFree = await appApi.asset.delete({
    root: P, assetType: 'character', assetBizId: cFree.bizId,
  })
  ok(delFree.ok === true && delFree.deleted === true && delFree.refCount === 0,
    '无引用资产删除成功', `ok=${delFree.ok} refs=${delFree.refCount}`)
  const listAfter = await appApi.asset.list({ root: P })
  ok(!listAfter.some((a) => a.assetBizId === cFree.bizId), '删除后资产列表不再显示')
  const detailAfter = await expectError(() =>
    appApi.asset.detail({ root: P, assetType: 'character', assetBizId: cFree.bizId }))
  ok(detailAfter?.code === 'assetNotFound', '删除后详情 assetNotFound', String(detailAfter?.code))
  ok(Number(db.prepare(`SELECT deleted_at FROM doc_character WHERE biz_id = ?`)
    .get(cFree.bizId)?.deleted_at) > 0, '资产主体是逻辑删除（deleted_at 有值）')

  // 镜头引用：角色 / 场景 / 道具
  const ep = await appApi.workbench.createEpisode({ root: P, title: '第一集' })
  const sc = await appApi.workbench.createScene({
    root: P, episodeBizId: ep.episodeBizId, name: '门口',
  })
  const shot = await appApi.workbench.createShot({
    root: P, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
  })
  const cShot = await appApi.asset.create({ root: P, assetType: 'character', name: '被镜头引用角色' })
  const sShot = await appApi.asset.create({ root: P, assetType: 'scene', name: '被镜头引用场景' })
  const pShot = await appApi.asset.create({ root: P, assetType: 'prop', name: '被镜头引用道具' })
  await appApi.workbench.addRef({
    root: P, shotBizId: shot.shotBizId, kind: 'character', assetBizId: cShot.bizId,
  })
  await appApi.workbench.addRef({
    root: P, shotBizId: shot.shotBizId, kind: 'scene', assetBizId: sShot.bizId,
  })
  await appApi.workbench.addRef({
    root: P, shotBizId: shot.shotBizId, kind: 'prop', assetBizId: pShot.bizId,
  })

  for (const [label, type, bizId] of [
    ['角色', 'character', cShot.bizId],
    ['场景', 'scene', sShot.bizId],
    ['道具', 'prop', pShot.bizId],
  ]) {
    const del = await appApi.asset.delete({ root: P, assetType: type, assetBizId: bizId })
    ok(del.ok === false && del.reason === 'referenced', `${label}被镜头引用时拒绝删除`,
      `ok=${del.ok} reason=${del.reason}`)
    const shotRef = del.refs.find((r) => r.kind === 'shot')
    ok(shotRef?.count === 1, `${label}返回镜头引用计数 1`, String(shotRef?.count))
    const still = await appApi.asset.detail({ root: P, assetType: type, assetBizId: bizId })
    ok(still.assetBizId === bizId, `${label}拒绝后资产仍在（没删除）`)
  }

  // 解除引用后可删（角色）
  await appApi.workbench.removeRef({
    root: P, shotBizId: shot.shotBizId, kind: 'character', assetBizId: cShot.bizId,
  })
  const delAfterRemove = await appApi.asset.delete({
    root: P, assetType: 'character', assetBizId: cShot.bizId,
  })
  ok(delAfterRemove.ok === true, '解除镜头引用后可以删除')

  // 媒体版本引用：有图片的资产不能删
  const delWithVersions = await appApi.asset.delete({
    root: P, assetType: 'character', assetBizId: cAdopted.bizId,
  })
  ok(delWithVersions.ok === false && delWithVersions.reason === 'referenced',
    '有媒体版本时拒绝删除', `ok=${delWithVersions.ok}`)
  const versionRef = delWithVersions.refs.find((r) => r.kind === 'mediaVersion')
  ok((versionRef?.count ?? 0) >= 1, '返回媒体版本计数', String(versionRef?.count))

  // 历史任务引用：任务请求快照里记了资产 ID
  const cJob = await appApi.asset.create({ root: P, assetType: 'character', name: '被历史任务引用' })
  const now = Date.now()
  db.prepare(
    `INSERT INTO doc_job(
       biz_id, kind, status, phase, provider_id, model_id, request_json, created_at, updated_at)
     VALUES(?,?,?,?,?,?,?,?,?)`,
  ).run(
    'JOB_UI06_TEST', 'image', 'succeeded', 'fetch', 'mock', 'mock-image-1',
    JSON.stringify({ assetType: 'character', assetBizId: cJob.bizId, prompt: '历史任务快照' }),
    now, now,
  )
  const delWithJob = await appApi.asset.delete({
    root: P, assetType: 'character', assetBizId: cJob.bizId,
  })
  ok(delWithJob.ok === false && delWithJob.reason === 'referenced',
    '被历史任务引用时拒绝删除', `ok=${delWithJob.ok}`)
  const jobRef = delWithJob.refs.find((r) => r.kind === 'job')
  ok(jobRef?.count === 1, '返回历史任务计数 1', String(jobRef?.count))
  ok(delWithJob.refCount === 1, 'refCount 为各类引用之和', String(delWithJob.refCount))

  const shotDelete = await expectError(() =>
    appApi.asset.delete({ root: P, assetType: 'shot', assetBizId: shot.shotBizId }))
  ok(shotDelete?.code === 'badAssetType', '镜头不走资产删除入口', String(shotDelete?.code))

  head('⑤ 拖拽导入接线（静态）')
  const read = (rel) => readFileSync(join(ROOT_DIR, rel), 'utf8')
  const preloadSrc = read('src/preload/index.ts')
  const contractSrc = read('src/shared/ipc-contract.ts')
  const assetPanelSrc = read('src/renderer/src/AssetPanel.tsx')
  const docPanelSrc = read('src/renderer/src/DocPanel.tsx')
  const genPageSrc = read('src/renderer/src/AssetGenPage.tsx')
  const zh = JSON.parse(read('src/shared/i18n/locales/zh-CN.json'))

  ok(/webUtils\.getPathForFile/.test(preloadSrc), 'preload 用 webUtils.getPathForFile 取路径')
  ok(/pathForFile\(file: File\): string \| null/.test(contractSrc), '合同暴露 files.pathForFile(file)')
  ok(/onDragOver=/.test(assetPanelSrc) && /onDrop=/.test(assetPanelSrc),
    'UI-06 中栏有 onDragOver / onDrop')
  ok(/files\?: string\[\]/.test(contractSrc) && /req\.files/.test(read('src/main/handlers.ts')),
    'asset.importImages 支持显式 files（拖拽路径）')
  ok(!/拖拽路径获取未接入/.test(docPanelSrc) && /onDrop=/.test(docPanelSrc)
    && !JSON.stringify(zh.docs.import.drop).includes('拖拽路径获取未接入'),
    'UI-05 导入对话框接入拖拽（旧提示已移除）')
  ok(/onDragOver=/.test(genPageSrc) && /onDrop=/.test(genPageSrc),
    'UI-07 外部图片导入有 onDragOver / onDrop')
  ok(genPageSrc.includes("t('assetGen.results.saveSelected', { n: checkedInResults.length })")
    && genPageSrc.includes("t('assetGen.results.deleteSelected', { n: checkedInResults.length })")
    && zh.assetGen.results.saveSelected.includes('保存选中')
    && zh.assetGen.results.deleteSelected.includes('删除选中'),
    'UI-07 结果区有「保存选中 / 删除选中」')
  ok(/FILTERS/.test(assetPanelSrc) && /'noDefault'/.test(assetPanelSrc)
    && /'hasImage'/.test(assetPanelSrc), 'UI-06 六项筛选入口仍在')

  head('⑥ 右栏「资料字段 / 提示词」接线（静态）')
  ok(/PROFILE_FIELDS/.test(assetPanelSrc) && /'appearance'/.test(assetPanelSrc)
    && /'clothing'/.test(assetPanelSrc) && /'visual_prompt'/.test(assetPanelSrc),
    '资料字段：角色 外貌 / 常规服装 / 画面提示词')
  ok(/PROFILE_FIELDS/.test(assetPanelSrc) && /'location_type'/.test(assetPanelSrc)
    && /'fixed_elements'/.test(assetPanelSrc),
    '资料字段：场景 空间类型 / 固定元素')
  ok(/'special_features'/.test(assetPanelSrc) && /'description'/.test(assetPanelSrc),
    '资料字段：道具 外观描述 / 特殊特征')
  ok(assetPanelSrc.includes("t('assets.detail.emptyValue')")
    && zh.assets.detail.emptyValue === '（未填写）',
    '资料字段空值显示「（未填写）」')
  ok(/activeDetail\.prompts\.length/.test(assetPanelSrc)
    && assetPanelSrc.includes("t('assets.prompts.empty')")
    && zh.assets.prompts.empty === '暂无提示词',
    '提示词块显示全部 activeDetail.prompts，空时「暂无提示词」')
  ok(/promptPurposeText/.test(assetPanelSrc) && /promptTypeText/.test(assetPanelSrc)
    && /assets\.promptPurpose\.\$\{v\}/.test(assetPanelSrc)
    && /assets\.promptType\.\$\{v\.toLowerCase\(\)\}/.test(assetPanelSrc)
    && zh.assets.promptPurpose.anchor === '锚点'
    && zh.assets.promptType.image === '图片',
    '提示词行用共享 helper 显示类型 + purpose 中文（经 i18n 语言包）')
  ok(/promptPreview\(p\.content\)/.test(assetPanelSrc)
    && /expanded \? p\.content : promptPreview/.test(assetPanelSrc),
    '提示词先显示前 2 行，点击展开全文')
  ok(/copyText\(p\.content\)/.test(assetPanelSrc)
    && assetPanelSrc.includes("t('assets.prompts.copy')")
    && zh.assets.prompts.copy === '复制',
    '提示词提供「复制」按钮（走 clipboard.copyText）')
  ok(/aria-expanded=\{expanded\}/.test(assetPanelSrc),
    '提示词每行可点击展开（aria-expanded）')
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
} finally {
  closeAllSessions()
  try { closeSession(P) } catch { /* ignore */ }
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
console.log('✅ PASS —— UI-06 资产工作台 + 4 个验收缺口')
