#!/usr/bin/env node
/**
 * UI-11 素材库验收脚本（1–7）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON .cache/ui11-test.mjs
 *
 * 直接调应用层 appApi，不走 IPC、不开窗口。测试数据只落在工作区：
 *   .tmp-ui11-a / .tmp-ui11-b / .tmp-ui11-data / .tmp-ui11-fixtures
 * 结束（无论成败）关闭工程会话并删除；不写 %APPDATA%、不碰 app/.userdata。
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'

const ROOT_A = fileURLToPath(new URL('../.tmp-ui11-a', import.meta.url))
const ROOT_B = fileURLToPath(new URL('../.tmp-ui11-b', import.meta.url))
const DATA = fileURLToPath(new URL('../.tmp-ui11-data', import.meta.url))
const FIXTURES = fileURLToPath(new URL('../.tmp-ui11-fixtures', import.meta.url))
const EXPORT_DIR = fileURLToPath(new URL('../.tmp-ui11-export', import.meta.url))

/** 素材库读全局注册表 —— 测试用独立 dataDir，绝不碰真实 %APPDATA% */
setAppMeta({ dataDir: DATA })

const PNG_A = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
const PNG_B = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
// 迁移 48 起 sha256 全库唯一：资产导入要用与素材库图片不同的内容，
// 否则会被识别为同一身份（复用同一 doc_media_file），不再是「新增一条」。
const PNG_C = Buffer.from(PNG_A)
PNG_C[PNG_C.length - 1] = (PNG_C[PNG_C.length - 1] + 1) & 0xff
const TEXT_A = 'UI11 测试文本 A\nSECRET_CONTENT_MARKER_9f3a\n'
const TEXT_B = 'UI11 测试文本 B\n'
const TEXT_C = 'UI11 测试文本 C 唯一内容\n'
const BAD_EXE = 'not a real media file'
const NEW_NAME = 'UI11显示名称甲'

const FILE_A_PNG = join(FIXTURES, 'a.png')
const FILE_B_PNG = join(FIXTURES, 'b.png')
const FILE_C_PNG = join(FIXTURES, 'c.png')
const FILE_A_TXT = join(FIXTURES, 'a.txt')
const FILE_B_TXT = join(FIXTURES, 'b.txt')
const FILE_C_TXT = join(FIXTURES, 'c.txt')
const FILE_BAD_EXE = join(FIXTURES, 'bad.exe')

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) {
    pass += 1
    console.log(`  ✅ ${name}${detail === undefined ? '' : `　${detail}`}`)
  } else {
    fail += 1
    fails.push(name)
    console.log(`  ❌ ${name}${detail === undefined ? '' : `　${detail}`}`)
  }
}
const head = (t) => console.log(`\n${t}`)

async function catches(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

function absOf(root, relPath) {
  return join(root, ...String(relPath).split('/'))
}

function fileBizOf(importResult, suffix) {
  return importResult.files.find((f) => f.file.endsWith(suffix))?.bizId ?? ''
}

function rowOf(rows, root, bizId) {
  return rows.find((r) => r.projectPath === root && r.bizId === bizId) ?? null
}

for (const d of [ROOT_A, ROOT_B, DATA, FIXTURES, EXPORT_DIR]) {
  rmSync(d, { recursive: true, force: true })
}
mkdirSync(FIXTURES, { recursive: true })
mkdirSync(EXPORT_DIR, { recursive: true })
writeFileSync(FILE_A_PNG, PNG_A)
writeFileSync(FILE_B_PNG, PNG_B)
writeFileSync(FILE_C_PNG, PNG_C)
writeFileSync(FILE_A_TXT, TEXT_A, 'utf8')
writeFileSync(FILE_B_TXT, TEXT_B, 'utf8')
writeFileSync(FILE_C_TXT, TEXT_C, 'utf8')
writeFileSync(FILE_BAD_EXE, BAD_EXE, 'utf8')

try {
  head('① 两项目各导入 1 图 1 文 → 聚合 / 类型 / 项目 / 状态筛选')
  const projectA = await appApi.project.create({ root: ROOT_A, name: 'UI11甲工程' })
  const projectB = await appApi.project.create({ root: ROOT_B, name: 'UI11乙工程' })
  ok(projectA.root === ROOT_A && projectB.root === ROOT_B, '两个测试工程已创建')

  const impA = await appApi.mediaLibrary.importFiles({
    projectPath: ROOT_A,
    files: [FILE_A_PNG, FILE_A_TXT],
  })
  const impB = await appApi.mediaLibrary.importFiles({
    projectPath: ROOT_B,
    files: [FILE_B_PNG, FILE_B_TXT],
  })
  ok(impA.imported === 2 && impA.rejected.length === 0, '项目甲导入 2 个', JSON.stringify(impA.files))
  ok(impB.imported === 2 && impB.rejected.length === 0, '项目乙导入 2 个', JSON.stringify(impB.files))
  ok(fileBizOf(impA, '.png').startsWith('IMG_') && fileBizOf(impA, '.txt').startsWith('OTH_'),
    '素材 ID 按类型分配（IMG_ / OTH_）')

  const all = await appApi.mediaLibrary.list({ limit: 100 })
  ok(all.total === 4, '全部项目聚合 4 条', String(all.total))
  ok(all.rows.filter((r) => r.mediaType === 'image').length === 2, '图片 2 条')
  ok(all.rows.filter((r) => r.mediaType === 'other').length === 2, '其他 2 条')
  ok(all.rows.every((r) => r.status === 'ok'), '4 条文件状态都正常')

  const inA = await appApi.mediaLibrary.list({ projectPath: ROOT_A, limit: 100 })
  ok(inA.total === 2 && inA.rows.every((r) => r.projectName === 'UI11甲工程'), '按项目筛选甲 → 2 条且项目名正确')
  const inB = await appApi.mediaLibrary.list({ projectPath: ROOT_B, limit: 100 })
  ok(inB.total === 2 && inB.rows.every((r) => r.projectName === 'UI11乙工程'), '按项目筛选乙 → 2 条')

  const images = await appApi.mediaLibrary.list({ type: 'image', limit: 100 })
  const others = await appApi.mediaLibrary.list({ type: 'other', limit: 100 })
  ok(images.total === 2 && images.rows.every((r) => r.mediaType === 'image'), '按类型筛选图片 → 2 条')
  ok(others.total === 2 && others.rows.every((r) => r.mediaType === 'other'), '按类型筛选其他 → 2 条')

  const bTextBiz = fileBizOf(impB, '.txt')
  const bTextRow = rowOf(all.rows, ROOT_B, bTextBiz)
  const bTextAbs = absOf(ROOT_B, bTextRow.relPath)
  rmSync(bTextAbs, { force: true })
  const missing = await appApi.mediaLibrary.list({ status: 'file_missing', limit: 100 })
  const stillOk = await appApi.mediaLibrary.list({ status: 'ok', limit: 100 })
  ok(missing.total === 1 && missing.rows[0].bizId === bTextBiz, '按状态筛缺失 → 命中删掉的文件', String(missing.total))
  ok(stillOk.total === 3, '状态筛选正常 → 剩余 3 条', String(stillOk.total))
  writeFileSync(bTextAbs, TEXT_B, 'utf8')
  ok((await appApi.mediaLibrary.list({ status: 'ok', limit: 100 })).total === 4, '文件补回后状态恢复 4 条')

  head('② keyword 命中文件名 / 项目名 / 文件 ID，不命中内容')
  const byName = await appApi.mediaLibrary.list({ keyword: 'a.png', limit: 100 })
  ok(byName.total === 1 && byName.rows[0].fileName === 'a.png', '命中文件名', String(byName.total))
  const byProject = await appApi.mediaLibrary.list({ keyword: 'UI11甲工程', limit: 100 })
  ok(byProject.total === 2 && byProject.rows.every((r) => r.projectName === 'UI11甲工程'),
    '命中项目名 → 该项目 2 条', String(byProject.total))
  const byId = await appApi.mediaLibrary.list({
    projectPath: ROOT_A,
    keyword: fileBizOf(impA, '.png'),
    limit: 100,
  })
  ok(byId.total === 1 && byId.rows[0].bizId === fileBizOf(impA, '.png'), '命中文件 ID', String(byId.total))
  const byContent = await appApi.mediaLibrary.list({ keyword: 'SECRET_CONTENT_MARKER_9f3a', limit: 100 })
  ok(byContent.total === 0, '**不搜文件内容** → 0 条', String(byContent.total))

  head('③ detail 引用列表（资产 / 镜头）')
  const character = await appApi.asset.create({
    root: ROOT_A, assetType: 'character', name: 'UI11角色',
  })
  const charImport = await appApi.asset.importImages({
    root: ROOT_A, assetType: 'character', assetBizId: character.bizId, files: [FILE_C_PNG],
  })
  ok(charImport.imported === 1, '角色图片已导入', JSON.stringify(charImport))
  const charDetail = await appApi.asset.detail({
    root: ROOT_A, assetType: 'character', assetBizId: character.bizId,
  })
  const charVersion = charDetail.versions[0]
  await appApi.asset.adopt({ root: ROOT_A, versionBizId: charVersion.bizId })
  const charFileDetail = await appApi.mediaLibrary.detail({
    projectPath: ROOT_A, fileBizId: charVersion.mediaFileBizId,
  })
  ok(charFileDetail.row.refCount >= 1, '角色图片引用数 ≥ 1', String(charFileDetail.row.refCount))
  ok(
    charFileDetail.refs.some((r) => r.kind === 'asset' && r.bizId === character.bizId && r.name === 'UI11角色'),
    '引用列表含资产（名称 + biz_id）',
    JSON.stringify(charFileDetail.refs.map((r) => `${r.kind}:${r.bizId}:${r.name}`)),
  )

  const episode = await appApi.workbench.createEpisode({ root: ROOT_A, title: 'UI11集' })
  const scene = await appApi.workbench.createScene({
    root: ROOT_A, episodeBizId: episode.episodeBizId, name: 'UI11场',
  })
  const shot = await appApi.workbench.createShot({
    root: ROOT_A,
    episodeBizId: episode.episodeBizId,
    sceneOccurrenceBizId: scene.sceneOccurrenceBizId,
  })
  const shotBizId = shot.shotBizId
  const shotImport = await appApi.asset.importImages({
    root: ROOT_A, assetType: 'shot', assetBizId: shotBizId, files: [FILE_B_PNG],
  })
  ok(shotImport.imported === 1 && shotBizId !== '', '镜头图片已导入', shotBizId)
  const shotDetail = await appApi.asset.detail({
    root: ROOT_A, assetType: 'shot', assetBizId: shotBizId,
  })
  const shotVersion = shotDetail.versions[0]
  await appApi.asset.adopt({ root: ROOT_A, versionBizId: shotVersion.bizId })
  const shotFileDetail = await appApi.mediaLibrary.detail({
    projectPath: ROOT_A, fileBizId: shotVersion.mediaFileBizId,
  })
  ok(
    shotFileDetail.refs.some((r) => r.kind === 'shot' && r.bizId === shotBizId && /S\d{3}/.test(r.name)),
    '引用列表含镜头（镜号 + biz_id）',
    JSON.stringify(shotFileDetail.refs.map((r) => `${r.kind}:${r.bizId}:${r.name}`)),
  )
  const refsApi = await appApi.mediaLibrary.references({
    projectPath: ROOT_A, fileBizId: shotVersion.mediaFileBizId,
  })
  ok(refsApi.length === shotFileDetail.refs.length, 'references 与 detail 引用一致', String(refsApi.length))

  head('④ hide / restore 只改 lifecycle，文件仍在')
  const aTextBiz = fileBizOf(impA, '.txt')
  const aTextRow = rowOf(all.rows, ROOT_A, aTextBiz)
  const aTextAbs = absOf(ROOT_A, aTextRow.relPath)
  const hidden = await appApi.mediaLibrary.hide({ projectPath: ROOT_A, fileBizId: aTextBiz })
  ok(hidden.ok === true && hidden.row?.lifecycle === 'hidden', 'hide → lifecycle=hidden', hidden.row?.lifecycle)
  ok(existsSync(aTextAbs), '隐藏后文件仍在磁盘')
  const restored = await appApi.mediaLibrary.restore({ projectPath: ROOT_A, fileBizId: aTextBiz })
  ok(restored.ok === true && restored.row?.lifecycle === 'active', 'restore → lifecycle=active', restored.row?.lifecycle)
  ok(existsSync(aTextAbs), '恢复后文件仍在磁盘')

  head('⑤ trash：有引用拒绝并给计数；无引用 → deleted 且文件保留')
  const charImageBiz = charVersion.mediaFileBizId
  const charImageAbs = absOf(ROOT_A, charFileDetail.row.relPath)
  const trashRefused = await appApi.mediaLibrary.trash({ projectPath: ROOT_A, fileBizId: charImageBiz })
  ok(trashRefused.ok === false && trashRefused.reason === 'referenced' && Number(trashRefused.refCount) >= 1,
    '有引用 → 拒绝并返回引用计数', `ok=${trashRefused.ok} refCount=${trashRefused.refCount}`)
  const charAfterRefuse = await appApi.mediaLibrary.detail({ projectPath: ROOT_A, fileBizId: charImageBiz })
  ok(charAfterRefuse.row.lifecycle === 'active' && existsSync(charImageAbs), '拒绝后 lifecycle 未变、文件还在')

  const trashed = await appApi.mediaLibrary.trash({ projectPath: ROOT_A, fileBizId: aTextBiz })
  ok(trashed.ok === true && trashed.row?.lifecycle === 'deleted', '无引用 → lifecycle=deleted', trashed.row?.lifecycle)
  ok(existsSync(aTextAbs), '逻辑删除后文件仍保留')
  const trashList = await appApi.mediaLibrary.list({ lifecycle: 'deleted', limit: 100 })
  ok(trashList.total === 1 && trashList.rows[0].bizId === aTextBiz, '回收站只列 lifecycle=deleted', String(trashList.total))

  head('⑥ purge：无引用才允许；文件消失；有引用拒绝')
  const purgeRefused = await appApi.mediaLibrary.purge({ projectPath: ROOT_A, fileBizId: charImageBiz })
  ok(purgeRefused.ok === false && purgeRefused.reason === 'referenced' && Number(purgeRefused.refCount) >= 1,
    '有引用 → 物理删除拒绝', `ok=${purgeRefused.ok} refCount=${purgeRefused.refCount}`)
  ok(existsSync(charImageAbs), '拒绝后引用文件还在')

  const purged = await appApi.mediaLibrary.purge({ projectPath: ROOT_A, fileBizId: aTextBiz })
  ok(purged.ok === true, '无引用 → 物理删除允许', purged.reason ?? '')
  ok(!existsSync(aTextAbs), '物理删除后文件从磁盘消失')
  const purgedDetail = await appApi.mediaLibrary.detail({ projectPath: ROOT_A, fileBizId: aTextBiz })
  ok(purgedDetail.row.lifecycle === 'deleted' && purgedDetail.exists === false,
    '记录保留为「已删除，文件已清理」', `lifecycle=${purgedDetail.row.lifecycle} exists=${purgedDetail.exists}`)

  head('⑦ locate 返回 ok/false；relink hash 不符拒绝、相符成功')
  const bImageBiz = fileBizOf(impB, '.png')
  const bImageRow = rowOf(all.rows, ROOT_B, bImageBiz)
  const bImageAbs = absOf(ROOT_B, bImageRow.relPath)

  const locateNoOpener = await appApi.mediaLibrary.locate({ projectPath: ROOT_B, fileBizId: bImageBiz })
  ok(locateNoOpener.ok === false && typeof locateNoOpener.error === 'string',
    '无 shell 环境 → locate ok:false', locateNoOpener.error)

  let openedFolder = ''
  const locateOk = await appApi.mediaLibrary.locate(
    { projectPath: ROOT_B, fileBizId: bImageBiz },
    async (folder) => { openedFolder = folder; return '' },
  )
  ok(locateOk.ok === true && openedFolder === dirname(bImageAbs), '注入 opener → locate ok:true 且打开所在文件夹', openedFolder)

  rmSync(bImageAbs, { force: true })
  const mismatch = await appApi.mediaLibrary.relink({
    projectPath: ROOT_B, fileBizId: bImageBiz, newPath: FILE_A_PNG,
  })
  ok(mismatch.ok === false && mismatch.reason === 'hashMismatch', 'hash 不符 → 拒绝', mismatch.reason)
  const typeMismatch = await appApi.mediaLibrary.relink({
    projectPath: ROOT_B, fileBizId: bImageBiz, newPath: FILE_B_TXT,
  })
  ok(typeMismatch.ok === false && typeMismatch.reason === 'typeMismatch', '类型不符 → 拒绝', typeMismatch.reason)
  const relinked = await appApi.mediaLibrary.relink({
    projectPath: ROOT_B, fileBizId: bImageBiz, newPath: FILE_B_PNG,
  })
  ok(relinked.ok === true, 'hash 相符 → 重新定位成功', relinked.reason ?? '')
  ok(existsSync(bImageAbs), '重新定位后登记路径上文件回来了')
  const relinkedDetail = await appApi.mediaLibrary.detail({ projectPath: ROOT_B, fileBizId: bImageBiz })
  ok(relinkedDetail.exists === true && relinkedDetail.row.status === 'ok', '详情路径存在且状态正常')

  head('⑧ rename：只改显示名称，物理文件 / 路径 / 素材 ID / 引用不变，写 change_log')
  const aImageBiz = fileBizOf(impA, '.png')
  const aImageRow = rowOf(all.rows, ROOT_A, aImageBiz)
  const aImageAbs = absOf(ROOT_A, aImageRow.relPath)
  const beforeRename = await appApi.mediaLibrary.detail({ projectPath: ROOT_A, fileBizId: aImageBiz })
  const renamed = await appApi.mediaLibrary.rename({
    projectPath: ROOT_A, fileBizId: aImageBiz, displayName: NEW_NAME,
  })
  ok(renamed.ok === true && renamed.row?.displayName === NEW_NAME, 'rename 成功且 displayName 更新', renamed.row?.displayName)
  ok(renamed.row?.fileName === 'a.png', '原始文件名 fileName 不变', renamed.row?.fileName)
  ok(renamed.row?.relPath === beforeRename.row.relPath && renamed.row?.bizId === aImageBiz,
    'rel_path 与素材 ID 不变')
  ok(existsSync(aImageAbs), '物理文件仍在原路径（没有改物理文件名）')
  const emptyRename = await appApi.mediaLibrary.rename({
    projectPath: ROOT_A, fileBizId: aImageBiz, displayName: '   ',
  })
  ok(emptyRename.ok === false && emptyRename.reason === 'badPath', '空显示名称 → 拒绝', emptyRename.message)
  const longRename = await appApi.mediaLibrary.rename({
    projectPath: ROOT_A, fileBizId: aImageBiz, displayName: 'x'.repeat(101),
  })
  ok(longRename.ok === false && longRename.reason === 'badPath', '超过 100 字符 → 拒绝', longRename.message)
  const sameRename = await appApi.mediaLibrary.rename({
    projectPath: ROOT_A, fileBizId: aImageBiz, displayName: NEW_NAME,
  })
  ok(sameRename.ok === true && sameRename.row?.displayName === NEW_NAME, '改成同名幂等')
  const byNewName = await appApi.mediaLibrary.list({ keyword: NEW_NAME, limit: 100 })
  ok(byNewName.total === 1 && byNewName.rows[0].bizId === aImageBiz, '按新显示名称可搜索到', String(byNewName.total))
  const byOldName = await appApi.mediaLibrary.list({ keyword: 'a.png', limit: 100 })
  ok(byOldName.rows.some((r) => r.bizId === aImageBiz), '原始文件名仍可搜索到（显示名称改名不影响）', String(byOldName.total))

  head('⑨ detail 新字段（尺寸 / 来源任务 / 导入方式 / 业务状态）与状态 / 来源 / 时间筛选')
  const aImageDetail = await appApi.mediaLibrary.detail({ projectPath: ROOT_A, fileBizId: aImageBiz })
  ok(aImageDetail.row.displayName === NEW_NAME, 'detail 带显示名称')
  ok(aImageDetail.row.width === 1 && aImageDetail.row.height === 1,
    'detail 带图片尺寸', `${aImageDetail.row.width}x${aImageDetail.row.height}`)
  ok(aImageDetail.importMethod === '素材库导入' && aImageDetail.sourceModule === '素材库',
    'detail 带导入方式 / 来源模块', `${aImageDetail.importMethod}/${aImageDetail.sourceModule}`)
  ok(aImageDetail.sourceJobBizId === '', '外部导入没有来源任务 ID', `sourceJobBizId=${aImageDetail.sourceJobBizId}`)
  ok(aImageDetail.row.bizStatus === 'unlinked', '导入素材默认业务状态 = 未关联', aImageDetail.row.bizStatus)
  const charDetail2 = await appApi.mediaLibrary.detail({
    projectPath: ROOT_A, fileBizId: charVersion.mediaFileBizId,
  })
  ok(charDetail2.row.bizStatus === 'adopted', '已采用图片业务状态 = 已采用', charDetail2.row.bizStatus)
  ok(charDetail2.row.width === 1 && charDetail2.row.height === 1,
    '老素材详情也能读图片尺寸（文件头解析）', `${charDetail2.row.width}x${charDetail2.row.height}`)

  const adoptedList = await appApi.mediaLibrary.list({ bizStatus: 'adopted', lifecycle: 'active', limit: 100 })
  ok(adoptedList.total === 2 && adoptedList.rows.every((r) => r.bizStatus === 'adopted'),
    '业务状态筛选「已采用」→ 2 条', String(adoptedList.total))
  const unlinkedList = await appApi.mediaLibrary.list({ bizStatus: 'unlinked', lifecycle: 'active', limit: 100 })
  ok(unlinkedList.total === 3 && unlinkedList.rows.every((r) => r.bizStatus === 'unlinked'),
    '业务状态筛选「未关联」→ 3 条', String(unlinkedList.total))
  const candidateList = await appApi.mediaLibrary.list({ bizStatus: 'candidate', lifecycle: 'active', limit: 100 })
  ok(candidateList.total === 0, '业务状态筛选「候选」→ 0 条（现有版本都已采用）', String(candidateList.total))
  const importedList = await appApi.mediaLibrary.list({ sourceType: 'imported', lifecycle: 'active', limit: 100 })
  ok(importedList.total === 5, '来源筛选「外部导入」→ 5 条', String(importedList.total))
  const generatedList = await appApi.mediaLibrary.list({ sourceType: 'generated', lifecycle: 'active', limit: 100 })
  ok(generatedList.total === 0, '来源筛选「AI 生成」→ 0 条', String(generatedList.total))
  const futureList = await appApi.mediaLibrary.list({ createdAfter: Date.now() + 60000, limit: 100 })
  ok(futureList.total === 0, '时间筛选：未来下界 → 0 条', String(futureList.total))
  const pastList = await appApi.mediaLibrary.list({ createdAfter: Date.now() - 3600_000, lifecycle: 'active', limit: 100 })
  ok(pastList.total === 5, '时间筛选：最近 1 小时 → 5 条', String(pastList.total))

  head('⑩ 排序 + 左侧分类真实统计')
  const asc = (vals) => vals.every((v, i) => i === 0 || String(vals[i - 1]).localeCompare(String(v), 'zh-CN') <= 0)
  const desc = (vals) => vals.every((v, i) => i === 0 || vals[i - 1] >= v)
  const nameAsc = await appApi.mediaLibrary.list({ lifecycle: 'active', sort: 'name_asc', limit: 100 })
  const nameDesc = await appApi.mediaLibrary.list({ lifecycle: 'active', sort: 'name_desc', limit: 100 })
  ok(asc(nameAsc.rows.map((r) => r.displayName)), '名称升序', nameAsc.rows.map((r) => r.displayName).join(' | '))
  const nameDescVals = nameDesc.rows.map((r) => r.displayName)
  ok(nameDescVals.every((v, i) => i === 0 || nameDescVals[i - 1].localeCompare(v, 'zh-CN') >= 0),
    '名称降序', nameDescVals.join(' | '))
  const sizeDesc = await appApi.mediaLibrary.list({ lifecycle: 'active', sort: 'size_desc', limit: 100 })
  const sizeAsc = await appApi.mediaLibrary.list({ lifecycle: 'active', sort: 'size_asc', limit: 100 })
  ok(desc(sizeDesc.rows.map((r) => r.size)), '文件大小从大到小', sizeDesc.rows.map((r) => r.size).join(','))
  ok(asc(sizeAsc.rows.map((r) => r.size)), '文件大小从小到大', sizeAsc.rows.map((r) => r.size).join(','))
  const addedDesc = await appApi.mediaLibrary.list({ lifecycle: 'active', sort: 'added_desc', limit: 100 })
  const addedAsc = await appApi.mediaLibrary.list({ lifecycle: 'active', sort: 'added_asc', limit: 100 })
  ok(desc(addedDesc.rows.map((r) => r.createdAt)), '最近添加（时间不递增）')
  ok(asc(addedAsc.rows.map((r) => r.createdAt)), '最早添加（时间不递减）')

  const statsAll = await appApi.mediaLibrary.stats({})
  ok(
    statsAll.total === 5 && statsAll.image === 4 && statsAll.video === 0 &&
      statsAll.audio === 0 && statsAll.other === 1 && statsAll.deleted === 1,
    '分类统计 = 数据库实际数量（5 / 图4 / 视0 / 音0 / 其他1 / 已删除1）',
    JSON.stringify(statsAll),
  )
  const statsB = await appApi.mediaLibrary.stats({ projectPath: ROOT_B })
  ok(statsB.total === 2 && statsB.image === 1 && statsB.other === 1 && statsB.deleted === 0,
    '按项目统计乙 → 2 条', JSON.stringify(statsB))

  head('⑪ 导入预览（类型 / 大小 / 重复 / 不支持 / 不存在）与逐文件结果')
  const check = await appApi.mediaLibrary.importCheck({
    projectPath: ROOT_A,
    files: [FILE_A_TXT, FILE_A_PNG, FILE_C_TXT, FILE_BAD_EXE, join(FIXTURES, 'nope.png')],
  })
  ok(check.items.length === 5, 'importCheck 逐文件返回 5 条', String(check.items.length))
  const dupTxt = check.items.find((i) => i.name === 'a.txt')
  ok(dupTxt?.duplicate === true && dupTxt?.duplicateOf === aTextBiz,
    '内容相同的 a.txt → 判重复并给已有素材 ID', `${dupTxt?.duplicate}/${dupTxt?.duplicateOf}`)
  const dupPng = check.items.find((i) => i.name === 'a.png')
  ok(dupPng?.duplicate === true && dupPng?.duplicateOf === aImageBiz,
    '内容相同的 a.png → 判重复（不是按文件名）', `${dupPng?.duplicate}/${dupPng?.duplicateOf}`)
  const freshTxt = check.items.find((i) => i.name === 'c.txt')
  ok(freshTxt?.duplicate === false && freshTxt?.exists === true, '新文件 c.txt → 可导入')
  const badExe = check.items.find((i) => i.name === 'bad.exe')
  ok(badExe?.mediaType === 'unsupported' && Boolean(badExe?.reason), '不支持的类型明确提示', badExe?.reason)
  const noFile = check.items.find((i) => i.name === 'nope.png')
  ok(noFile?.exists === false && Boolean(noFile?.reason), '不存在的文件明确提示', noFile?.reason)
  const totalAfterCheck = await appApi.mediaLibrary.list({ lifecycle: 'active', limit: 100 })
  ok(totalAfterCheck.total === 5, 'importCheck 不写库（列表仍 5 条）', String(totalAfterCheck.total))

  const importedMix = await appApi.mediaLibrary.importFiles({
    projectPath: ROOT_A,
    files: [FILE_C_TXT, FILE_A_PNG],
  })
  ok(importedMix.imported === 1 && importedMix.skipped === 1,
    '导入 1 新 + 1 重复跳过', `imported=${importedMix.imported} skipped=${importedMix.skipped}`)
  ok(importedMix.results.length === 2, '逐文件结果 2 条', String(importedMix.results.length))
  const resImported = importedMix.results.find((r) => r.status === 'imported')
  const resSkipped = importedMix.results.find((r) => r.status === 'skipped')
  ok(resImported?.file === FILE_C_TXT && Boolean(resImported?.bizId), '逐文件「成功」', JSON.stringify(resImported))
  ok(resSkipped?.duplicateOf === aImageBiz, '逐文件「重复」指向已有素材', JSON.stringify(resSkipped))
  const cBiz = fileBizOf(importedMix, '.txt')
  const cDetail = await appApi.mediaLibrary.detail({ projectPath: ROOT_A, fileBizId: cBiz })
  ok(cDetail.importMethod === '素材库导入' && cDetail.row.mediaType === 'other',
    '新导入文本详情：导入方式 / 类型正确', `${cDetail.importMethod}/${cDetail.row.mediaType}`)
  ok(cDetail.row.durationSec === null && cDetail.row.width === null,
    '读不到的时长 / 尺寸保持 null（显示未知）')
  const totalAfterImport = await appApi.mediaLibrary.list({ lifecycle: 'active', limit: 100 })
  ok(totalAfterImport.total === 6, '导入后列表 6 条', String(totalAfterImport.total))

  head('⑫ 导出：保留内容 / 默认原始文件名 / 同名不覆盖 / 缺失明确失败')
  const export1 = await appApi.mediaLibrary.exportFiles({
    projectPath: ROOT_A, fileBizIds: [aImageBiz], targetDir: EXPORT_DIR,
  })
  ok(export1.ok === true && export1.exported.length === 1, '导出成功 1 个', JSON.stringify(export1.failed))
  const exp1 = export1.exported[0]
  ok(exp1?.fileName === 'a.png' && existsSync(exp1.targetPath), '默认使用原始文件名', exp1?.targetPath)
  ok(readFileSync(exp1.targetPath).equals(PNG_A), '导出内容与原始文件一致')
  const export2 = await appApi.mediaLibrary.exportFiles({
    projectPath: ROOT_A, fileBizIds: [aImageBiz], targetDir: EXPORT_DIR,
  })
  ok(export2.ok === true && export2.exported[0]?.fileName === 'a (1).png',
    '同名自动生成不冲突文件名，不覆盖', export2.exported[0]?.fileName)
  ok(readFileSync(exp1.targetPath).equals(PNG_A), '第一次导出的文件未被覆盖')
  const exportMissing = await appApi.mediaLibrary.exportFiles({
    projectPath: ROOT_A, fileBizIds: [aTextBiz], targetDir: EXPORT_DIR,
  })
  ok(exportMissing.ok === false && exportMissing.failed.length === 1 &&
    exportMissing.failed[0].reason.includes('缺失'), '文件缺失 → 导出明确失败', exportMissing.failed[0]?.reason)
  const exportEmpty = await appApi.mediaLibrary.exportFiles({
    projectPath: ROOT_A, fileBizIds: [], targetDir: EXPORT_DIR,
  })
  ok(exportEmpty.ok === false && Boolean(exportEmpty.error), '没有选中素材 → 明确提示', exportEmpty.error)
  const exportBadDir = await appApi.mediaLibrary.exportFiles({
    projectPath: ROOT_A, fileBizIds: [aImageBiz], targetDir: join(FIXTURES, 'no-such-dir'),
  })
  ok(exportBadDir.ok === false && Boolean(exportBadDir.error), '目标目录不存在 → 明确提示', exportBadDir.error)

  head('⑬ change_log 留痕：rename / export / import；DB 里显示名称与文件名分开')
  const db = new DatabaseSync(join(ROOT_A, 'project.db'), { readOnly: true })
  try {
    const fileRow = db
      .prepare(`SELECT file_name, rel_path, display_name FROM doc_media_file WHERE biz_id = ?`)
      .get(aImageBiz)
    ok(fileRow.file_name === 'a.png' && fileRow.display_name === NEW_NAME,
      'DB：file_name 与 display_name 分开', JSON.stringify(fileRow))
    ok(fileRow.rel_path === beforeRename.row.relPath, 'DB：rel_path 未被重命名修改')
    const renameLog = db
      .prepare(`SELECT before_json, after_json FROM change_log WHERE op = 'media-library-rename' ORDER BY id DESC LIMIT 1`)
      .get()
    ok(Boolean(renameLog), 'change_log 有 media-library-rename')
    if (renameLog) {
      const before = JSON.parse(renameLog.before_json)
      const after = JSON.parse(renameLog.after_json)
      ok(after.display_name === NEW_NAME && before.file_name === 'a.png', 'rename 日志含前/后值')
    }
    const exportLog = db
      .prepare(`SELECT COUNT(*) AS n FROM change_log WHERE op = 'media-library-export'`)
      .get()
    ok(Number(exportLog.n) >= 2, 'change_log 有导出结果（≥2 次）', String(exportLog.n))
    const importLog = db
      .prepare(`SELECT COUNT(*) AS n FROM change_log WHERE op = 'media-library-import'`)
      .get()
    ok(Number(importLog.n) >= 1, 'change_log 有导入结果', String(importLog.n))
  } finally {
    db.close()
  }
} finally {
  closeAllSessions()
  for (const d of [ROOT_A, ROOT_B, DATA, FIXTURES, EXPORT_DIR]) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— UI-11 素材库跨项目聚合、引用、生命周期与文件安全成立')
