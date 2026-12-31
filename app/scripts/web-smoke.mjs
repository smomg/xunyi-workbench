#!/usr/bin/env node
/**
 * web 测试台的无头自检：起一个临时服务器，直接用 fetch 打 /api。
 *
 * 目的是证明「同一套 handlers 在 HTTP 通道下行为一致」——
 * 界面能用浏览器跑，靠的就是这条通路。
 *
 * 新基线覆盖：系统信息 / 建工程 / 资料导入 / 资料查询 / 资产图片 /
 * 分镜树 / 交付规划 / 任务计数 / 错误路径。
 *
 *   node scripts/web-smoke.mjs
 */

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startWebServer } from './web-server.mjs'
import { setFilePicker } from '../src/main/handlers.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const TMP_ROOT = join(APP, '.tmp-websmoke')
const DATA_DIR = join(TMP_ROOT, 'data')
const FIXTURE_JSON = join(TMP_ROOT, 'fixture.json')
const FIXTURE_PNG = join(TMP_ROOT, 'fixture.png')

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)

if (!existsSync(join(APP, 'out', 'renderer', 'index.html'))) {
  console.error('渲染产物不存在，先跑：pnpm build')
  process.exit(2)
}

// 小项目：1 集 1 角色 1 镜（镜头引用了角色，导入时会再生成 1 条关系）
const FIXTURE = {
  episodes: [{
    id: 'TMP_EP_001',
    episode_number: 1,
    title: '第一集',
    summary: '门口对峙',
  }],
  characters: [{
    id: 'TMP_CHAR_001',
    name: '林晚',
    gender: '女',
    identity: '侦探',
  }],
  shots: [{
    id: 'TMP_SHOT_001',
    episode_biz_id: 'TMP_EP_001',
    shot_number: 1,
    shot_description: '林晚站在门口。',
    shot_size: '中景',
    duration: 2,
    characters: ['TMP_CHAR_001'],
  }],
}

const SELECTION = {
  image: true,
  video: true,
  assets: true,
  otherMedia: true,
  projectDocs: true,
}

rmSync(TMP_ROOT, { recursive: true, force: true })
mkdirSync(TMP_ROOT, { recursive: true })
writeFileSync(FIXTURE_JSON, JSON.stringify(FIXTURE, null, 2), 'utf8')
writeFileSync(FIXTURE_PNG, Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
))

// asset.importImages 在 Electron 里由主进程弹框；测试台没有弹框，
// 这里注入一个返回固定路径的选择器，走的仍是同一条 handler → api → 领域链路。
let pickedFiles = []
setFilePicker(async () => pickedFiles)

const srv = await startWebServer({ port: 0, dataDir: DATA_DIR })
const base = `http://127.0.0.1:${srv.port}`

async function invoke(kind, name, payload = {}) {
  const res = await fetch(`${base}/api/invoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind, name, payload }),
  })
  return res.json()
}

try {
  head('① 静态与健康')
  const health = await (await fetch(`${base}/api/health`)).json()
  ok(health.ok === true, '/api/health')

  const page = await fetch(`${base}/`)
  const html = await page.text()
  ok(page.status === 200 && html.includes('寻意 · 短剧工作台'), 'GET / 返回页面',
    page.status + ' · ' + html.length + ' 字节')
  const js = html.match(/assets\/(index-[\w-]+\.js)/)?.[1]
  if (js) {
    const asset = await fetch(`${base}/assets/${js}`)
    ok(asset.status === 200, '打包脚本可下载', js)
  }

  head('② 系统信息 / ping')
  const info = await invoke('query', 'system.info')
  ok(info.ok === true && info.data.app === 'xunyi-workbench', 'system.info', info.data?.platform)
  ok(info.data?.electron === '—', 'web 模式下 electron 版本为空', info.data?.electron)
  const ping = await invoke('cmd', 'system.ping', { echo: 'web-smoke' })
  ok(ping.ok === true && ping.data?.pong === true, 'system.ping', String(ping.data?.at))
  ok(ping.data?.echo === 'web-smoke', 'ping 原样回显', ping.data?.echo)

  head('③ 建工程 + 注册表')
  const created = await invoke('cmd', 'project.createInParent', {
    parentDir: TMP_ROOT,
    name: 'web 自检',
    description: 'web-smoke 临时工程',
  })
  ok(created.ok === true, 'project.createInParent', created.error?.message ?? '')
  const root = created.data?.root
  ok(created.data?.isNew === true, '新工程 isNew', String(created.data?.isNew))
  ok(created.data?.schemaVersion >= 1, 'schema 已迁移', 'v' + created.data?.schemaVersion)
  ok(typeof root === 'string' && root.startsWith(TMP_ROOT), '工程落在临时父目录', root)

  const stats = await invoke('query', 'registry.stats')
  ok(stats.ok === true, 'registry.stats', stats.error?.message ?? '')
  ok(stats.data?.total === 1 && stats.data?.recent === 1, '注册表 1 个工程 / 最近 1 个',
    JSON.stringify(stats.data))
  ok(stats.data?.needsAttention === 0, '没有需要处理的异常', String(stats.data?.needsAttention))

  head('④ 资料导入（JSON 小项目）')
  const preview = await invoke('cmd', 'docImport.preview', { root, filePath: FIXTURE_JSON })
  ok(preview.ok === true, 'docImport.preview', preview.error?.message ?? '')
  ok(preview.data?.packageId > 0, '预览包已生成', String(preview.data?.packageId))
  ok(preview.data?.summary?.total === 4, '解析出 4 个对象（集/角色/镜/关系）',
    JSON.stringify(preview.data?.summary))
  ok(preview.data?.summary?.error === 0 && preview.data?.summary?.create === 4,
    '全部 create 且无错误', JSON.stringify(preview.data?.summary))
  ok(preview.data?.files?.[0]?.status === 'parsed', '原始文件已保留并解析',
    preview.data?.files?.[0]?.storedRelPath)

  const commit = await invoke('cmd', 'docImport.commit', {
    root,
    packageId: preview.data.packageId,
  })
  ok(commit.ok === true, 'docImport.commit', commit.error?.message ?? '')
  ok(commit.data?.created === 4 && commit.data?.errors === 0, '写入 4 条 / 0 错误',
    `created=${commit.data?.created} errors=${commit.data?.errors}`)

  head('⑤ 资料查询（角色 / 镜头）')
  const chars = await invoke('query', 'doc.list', { root, category: 'character' })
  ok(chars.ok === true && chars.data?.rows?.length === 1, 'doc.list 角色 1 条',
    String(chars.data?.rows?.length))
  ok(chars.data?.rows?.[0]?.id === 'CHAR_001', '正式 ID = CHAR_001', chars.data?.rows?.[0]?.id)
  ok(chars.data?.rows?.[0]?.name === '林晚', '角色名正确', chars.data?.rows?.[0]?.name)

  const charDetail = await invoke('query', 'doc.detail', { root, category: 'character', id: 'CHAR_001' })
  ok(charDetail.ok === true, 'doc.detail 角色', charDetail.error?.message ?? '')
  ok(charDetail.data?.type === '角色', '详情类型 = 角色', charDetail.data?.type)
  ok(charDetail.data?.fields?.some((f) => String(f.value).includes('林晚')), '详情含角色名')

  const shots = await invoke('query', 'doc.list', { root, category: 'shot' })
  ok(shots.ok === true && shots.data?.rows?.length === 1, 'doc.list 镜头 1 条',
    String(shots.data?.rows?.length))
  ok(shots.data?.rows?.[0]?.id === 'EP001_SH001', '镜头 ID = EP001_SH001',
    shots.data?.rows?.[0]?.id)

  const shotDetail = await invoke('query', 'doc.detail', {
    root, category: 'shot', id: 'EP001_SH001',
  })
  ok(shotDetail.ok === true && shotDetail.data?.type === '镜头', 'doc.detail 镜头',
    shotDetail.data?.type)
  ok(shotDetail.data?.fields?.some((f) => String(f.value).includes('林晚站在门口')),
    '详情含镜头描述')

  head('⑥ 资产中心（导入一张 png）')
  const assetsBefore = await invoke('cmd', 'asset.list', { root })
  ok(assetsBefore.ok === true, 'asset.list', assetsBefore.error?.message ?? '')
  const charAsset = assetsBefore.data?.find((a) => a.assetBizId === 'CHAR_001')
  ok(charAsset?.assetType === 'character' && charAsset?.versionCount === 0,
    '角色资产初始未准备', charAsset?.status)

  pickedFiles = [FIXTURE_PNG]
  const imported = await invoke('cmd', 'asset.importImages', {
    root,
    assetType: 'character',
    assetBizId: 'CHAR_001',
  })
  ok(imported.ok === true && imported.data?.canceled === false, 'asset.importImages',
    imported.error?.message ?? '')
  ok(imported.data?.imported === 1 && imported.data?.rejected?.length === 0,
    '导入 1 张 / 0 拒绝', JSON.stringify(imported.data))

  const assetsAfter = await invoke('cmd', 'asset.list', { root })
  const charAfter = assetsAfter.data?.find((a) => a.assetBizId === 'CHAR_001')
  ok(charAfter?.versionCount === 1 && charAfter?.pendingCount === 1, '资产有 1 版待审核',
    `${charAfter?.versionCount}/${charAfter?.pendingCount}`)
  ok(charAfter?.status === '待审核', '状态 = 待审核', charAfter?.status)
  ok(charAfter?.latestSource === 'imported', '最新版来源 = 导入', charAfter?.latestSource)
  ok(charAfter?.defaultVersion === null, '尚未设默认图')

  const charRel = (await invoke('cmd', 'asset.detail', {
    root, assetType: 'character', assetBizId: 'CHAR_001',
  })).data?.versions?.[0]?.relPath
  const originalImg = await invoke('query', 'media.original', { root, relPath: charRel })
  ok(originalImg.ok === true && String(originalImg.data?.dataUrl).startsWith('data:image/'),
    'media.original 经 handlers 返回原图 data URL', originalImg.error?.message ?? `${originalImg.data?.bytes}B`)
  const originalBad = await invoke('query', 'media.original', { root, relPath: 'imports/evil.png' })
  ok(originalBad.ok === false && /只允许读/.test(originalBad.error?.message ?? ''),
    'media.original 拒绝白名单外的路径', originalBad.error?.message ?? '')

  head('⑥-b 道具引用角色（asset_reference）：详情正 / 反向 + 新增 / 删除走同一套 handlers')
  const charVersion = (await invoke('cmd', 'asset.detail', {
    root, assetType: 'character', assetBizId: 'CHAR_001',
  })).data?.versions?.[0]
  const adoptedChar = await invoke('cmd', 'asset.adopt', {
    root, versionBizId: charVersion?.bizId,
  })
  ok(adoptedChar.ok === true, '先采用角色图（自动引用要有可用图）', adoptedChar.error?.message ?? '')

  const propCreated = await invoke('cmd', 'asset.create', {
    root, assetType: 'prop', name: '旧相册', description: '墨绿布面旧相册',
  })
  const propBizId = propCreated.data?.bizId
  ok(propCreated.ok === true && typeof propBizId === 'string', 'asset.create 道具',
    propBizId ?? propCreated.error?.message ?? '')

  const refCreated = await invoke('cmd', 'asset.upsertReference', {
    root, propBizId, characterBizId: 'CHAR_001', usage: 'face', description: '相册里的合影包含林晚',
  })
  const relationBizId = refCreated.data?.relationBizId
  ok(refCreated.ok === true && refCreated.data?.created === true, 'asset.upsertReference 新建',
    String(relationBizId ?? refCreated.error?.message ?? ''))

  const propDetail = await invoke('cmd', 'asset.detail', {
    root, assetType: 'prop', assetBizId: propBizId,
  })
  const refRow = propDetail.data?.references?.find((r) => r.relationBizId === relationBizId)
  ok(refRow?.direction === 'source' && refRow?.target?.name === '林晚' &&
    refRow?.relationType === 'face' && refRow?.image?.versionBizId === charVersion?.bizId,
  '道具详情 references：角色 + face + 可用参考图',
  JSON.stringify(refRow?.target ?? null))
  const charAssetDetail = await invoke('cmd', 'asset.detail', {
    root, assetType: 'character', assetBizId: 'CHAR_001',
  })
  ok(charAssetDetail.data?.referencedBy?.some((r) => r.relationBizId === relationBizId),
    '角色详情 referencedBy：反向可见')

  const refRemoved = await invoke('cmd', 'asset.removeReference', {
    root, relationBizId,
  })
  ok(refRemoved.ok === true && refRemoved.data?.removed === true, 'asset.removeReference')
  const propDetailAfter = await invoke('cmd', 'asset.detail', {
    root, assetType: 'prop', assetBizId: propBizId,
  })
  ok(propDetailAfter.data?.references?.length === 0, '删除后道具详情不再显示引用',
    String(propDetailAfter.data?.references?.length))

  head('⑦ 分镜工作台树')
  const tree = await invoke('cmd', 'workbench.tree', { root })
  ok(tree.ok === true, 'workbench.tree', tree.error?.message ?? '')
  ok(tree.data?.episodes?.length === 1, '1 集', String(tree.data?.episodes?.length))
  ok(tree.data?.episodes?.[0]?.shotCount === 1, '集下 1 镜',
    String(tree.data?.episodes?.[0]?.shotCount))
  const treeShot = tree.data?.episodes?.[0]?.scenes
    ?.flatMap((s) => s.shots)
    ?.find((s) => s.shotBizId === 'EP001_SH001')
  ok(treeShot !== undefined, '树里能找到 EP001_SH001', treeShot?.shotBizId)
  ok(treeShot?.imageStatus === '未准备', '图片状态 = 未准备', treeShot?.imageStatus)

  head('⑧ 交付规划（五类全选）')
  const plan = await invoke('cmd', 'export.plan', {
    root,
    scope: 'project',
    selection: SELECTION,
    versionMode: 'default',
  })
  ok(plan.ok === true, 'export.plan', plan.error?.message ?? '')
  ok(JSON.stringify(plan.data?.selection) === JSON.stringify(SELECTION),
    '五类勾选原样返回', JSON.stringify(plan.data?.selection))
  ok(plan.data?.scope === 'project', 'scope = project', plan.data?.scope)
  ok(plan.data?.stats?.shots === 1, '范围内 1 个镜头', String(plan.data?.stats?.shots))
  ok(plan.data?.stats?.projectDocs >= 5, '项目资料已生成', String(plan.data?.stats?.projectDocs))
  ok(plan.data?.projectDocs?.length === plan.data?.stats?.projectDocs,
    '资料条数与统计一致', `${plan.data?.projectDocs?.length}/${plan.data?.stats?.projectDocs}`)
  ok(plan.data?.projectDocs?.some((d) => d.kind === 'characters'),
    '含角色资料', plan.data?.projectDocs?.map((d) => d.kind).join(','))

  head('⑨ 任务计数')
  const summary = await invoke('query', 'job.summary', { root })
  ok(summary.ok === true, 'job.summary', summary.error?.message ?? '')
  ok(
    summary.data
      && ['pending', 'submitting', 'queued', 'generating', 'succeeded', 'failed', 'unknown', 'cancelled']
        .every((k) => summary.data[k] === 0),
    '八态计数齐全且全为 0', JSON.stringify(summary.data),
  )

  head('⑩ 错误路径')
  const unknownCmd = await invoke('cmd', 'nope.not-a-command')
  ok(unknownCmd.ok === false && /未知命令/.test(unknownCmd.error?.message ?? ''),
    '未知命令被拒', unknownCmd.error?.message)
  const unknownQuery = await invoke('query', 'nope.not-a-query')
  ok(unknownQuery.ok === false && /未知查询/.test(unknownQuery.error?.message ?? ''),
    '未知查询被拒', unknownQuery.error?.message)
  const cross = await invoke('cmd', 'system.info')
  ok(cross.ok === false && /未知命令/.test(cross.error?.message ?? ''),
    'cmd 通道不认 query 名字（两张表分开）', cross.error?.message)

  const noContent = await invoke('cmd', 'export.plan', {
    root,
    scope: 'project',
    selection: { image: false, video: false, assets: false, otherMedia: false, projectDocs: false },
    versionMode: 'default',
  })
  ok(noContent.ok === false && /至少勾选一项/.test(noContent.error?.message ?? ''),
    '五类全不勾 → 被拒', noContent.error?.message)

  const badJson = await fetch(`${base}/api/invoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{oops',
  })
  ok(badJson.status === 400, '坏 JSON → 400')
  const getInvoke = await fetch(`${base}/api/invoke`)
  ok(getInvoke.status === 405, 'GET /api/invoke → 405')
} finally {
  await srv.close()
  rmSync(TMP_ROOT, { recursive: true, force: true, maxRetries: 3 })
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) { console.log('失败项：' + fails.join('、')); process.exit(1) }
console.log('✅ PASS —— web 测试台的 /api 与新基线 handlers 行为一致')
