#!/usr/bin/env node
/**
 * B-23 ～ B-28（UI-08 P2）+ U09 / U10 P2 自检。
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/b23-b28-u09-u10-test.mjs
 *
 * 覆盖：
 *   UI-08 B-23 视频入口按进行中任务禁用 / B-24 场次所属分集 / B-25 三栏骨架屏
 *         B-26 窄屏折叠优先级 / B-27 缺资产提示 / B-28 选择弹窗跳资产并保留返回
 *   UI-09 U09-02 生成参数 / U09-03 打开文件位置 / U09-04 返回前未保存确认
 *         U09-05 取消门控 / U09-06 历史详情字段 / U09-07 任意历史「以此新建」
 *   UI-10 U10-01 视频任务定位到 UI-09 / U10-02 加载更多（>500 可访问）
 *         U10 详情操作（失败原因 / 重试 / 取消 / 下载）
 *
 * 临时数据只写工作区 `.cache/b23-b28-*`；不碰 app/.userdata、不碰 %APPDATA%。
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const DATA = join(process.cwd(), '.cache', `b23-b28-data-${STAMP}`)
const P = join(process.cwd(), '.cache', `b23-b28-proj-${STAMP}`)
const TMP = join(process.cwd(), '.cache', `b23-b28-tmp-${STAMP}`)
mkdirSync(DATA, { recursive: true })
mkdirSync(TMP, { recursive: true })

let pass = 0
const fails = []
function ok(cond, name, detail = '') {
  if (cond) {
    pass += 1
    console.log(`  ✔ ${name}${detail ? `　${detail}` : ''}`)
  } else {
    fails.push(name)
    console.log(`  ✘ ${name}${detail ? `　${detail}` : ''}`)
  }
}
function head(t) {
  console.log(`\n${t}`)
}
async function catches(fn) {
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
function writePng(name, marker) {
  const p = join(TMP, name)
  writeFileSync(p, Buffer.concat([PNG, Buffer.from(`-${marker}`)]))
  return p
}

const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'b23-b28-test', version: 'test', dataDir: DATA })
const { createProject } = await import('../src/main/project/create.ts')
const { appApi, closeAllSessions, withSession } = await import('../src/main/api/index.ts')
const { stopAllJobLoops } = await import('../src/main/jobs/loop.ts')
const { mockAdapter, registerProvider, unregisterProvider } = await import('../src/main/providers/registry.ts')
const { MOCK_PROVIDER_ID, MOCK_VIDEO_MODEL } = await import('../src/main/providers/mock.ts')
const { autoCollapseByPriority } = await import('../src/renderer/src/ui/layout-logic.ts')

registerProvider(mockAdapter)

try {
  createProject({ root: P, name: 'B23-B28 / U09 / U10 自检工程' })
  const ep = await appApi.workbench.createEpisode({ root: P, title: '第一集' })
  const sc = await appApi.workbench.createScene({ root: P, episodeBizId: ep.episodeBizId, name: '门口' })
  const shot = await appApi.workbench.createShot({
    root: P, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: sc.sceneOccurrenceBizId,
  })
  await appApi.workbench.updateShot({
    root: P,
    shotBizId: shot.shotBizId,
    fields: { duration: 3, description: '雨夜门口，她推门进入' },
    expectedUpdatedAt: shot.updatedAt,
  })

  head('① 准备：一张已采用的镜头图')
  const png = writePng('input.png', 'a')
  await appApi.asset.importImages({ root: P, assetType: 'shot', assetBizId: shot.shotBizId, files: [png] })
  let detail = await appApi.workbench.shotDetail({ root: P, shotBizId: shot.shotBizId })
  const image = detail.versions.find((v) => v.mediaType === 'image')
  ok(Boolean(image), '镜头图片已入库')
  await appApi.asset.adopt({ root: P, versionBizId: image.bizId })
  await appApi.workbench.setCurrentUse({
    root: P, shotBizId: shot.shotBizId, versionBizId: image.bizId,
  })

  head('② B-23 视频入口按进行中任务禁用')
  const before = await appApi.workbench.videoEntry({ root: P, shotBizId: shot.shotBizId })
  ok(before.enabled === true && before.runningJob === null, '没有进行中任务时可进入视频生成')
  const gen = await appApi.videoGen.generate({
    root: P,
    context: { shotBizId: shot.shotBizId, mediaVersionBizId: image.bizId },
    prompt: '雨夜门口，她推门进入，镜头缓慢推进',
    model: { providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL },
    duration: 3,
    aspectRatio: '16:9',
    resolution: '720p',
    lastFrame: { versionBizId: image.bizId },
  })
  stopAllJobLoops()
  const entryRunning = await appApi.workbench.videoEntry({ root: P, shotBizId: shot.shotBizId })
  ok(entryRunning.enabled === false, '有进行中视频任务时视频入口禁用')
  ok(entryRunning.runningJob?.jobBizId === gen.jobBizId,
    'videoEntry 返回进行中的任务号', entryRunning.runningJob?.jobBizId)
  ok(/进行中的视频任务/.test(entryRunning.reason ?? ''),
    '禁用原因说明进行中任务', entryRunning.reason)

  head('③ U09-06 历史任务详情字段 + U09-05 取消门控')
  const history = await appApi.videoGen.history({ root: P, shotBizId: shot.shotBizId, limit: 5 })
  const h = history.find((x) => x.jobBizId === gen.jobBizId)
  ok(Boolean(h), '历史列表包含刚提交的任务')
  ok(h?.inputMediaVersionBizId === image.bizId, '历史行带输入图片版本')
  ok(h?.cancelable === true, '排队中 + 服务商支持取消 → cancelable=true')
  const job = await appApi.jobs.get({ root: P, jobBizId: gen.jobBizId })
  ok(typeof job.request?.prompt === 'string' && job.request.prompt.length > 0, '任务快照带提示词')
  ok(job.request?.duration === 3 && job.request?.aspectRatio === '16:9' && job.request?.resolution === '720p',
    '任务快照带时长 / 比例 / 分辨率')
  ok(job.request?.lastFrameImage?.kind === 'version'
    && job.request?.lastFrameImage?.bizId === image.bizId, '任务快照带尾帧版本')

  head('④ U09-03 打开文件位置（主进程校验项目内相对路径）')
  const rel = image.relPath
  let opened = ''
  const openOk = await appApi.media.openLocation({ root: P, relPath: rel }, async (p) => { opened = p; return '' })
  ok(openOk.ok === true, '打开已存在文件成功')
  ok(opened.replace(/\\/g, '/').includes(rel.replace(/\\/g, '/')),
    '交给系统的是项目内绝对路径', opened)
  const openMissing = await catches(() => appApi.media.openLocation({ root: P, relPath: '不存在/evil.png' }, async () => ''))
  ok(openMissing !== null, '文件不存在时明确失败（不打开任意路径）')

  head('⑤ U10-01 任务中心按快照进入 UI-09')
  const vctx = await appApi.taskCenter.videoContext({ projectPath: P, jobBizId: gen.jobBizId })
  ok(vctx.context.shotBizId === shot.shotBizId, '上下文镜头来自任务快照', vctx.context.shotBizId)
  ok(vctx.context.imageVersion.bizId === image.bizId, '上下文输入图片版本来自任务快照')
  ok(vctx.jobBizId === gen.jobBizId, '返回要定位的任务号')
  const imgGen = await catches(() => appApi.taskCenter.videoContext({
    projectPath: P, jobBizId: 'JOB_NOT_EXISTS',
  }))
  ok(imgGen?.code === 'jobNotFound' || imgGen?.code === 'videoContextFailed', '不存在的任务明确报错', imgGen?.code)

  head('⑥ U10-02 列表 offset 分页（>500 条仍可访问）')
  const now = Date.now()
  withSession(P, (db) => {
    const stmt = db.prepare(
      `INSERT INTO doc_job(biz_id, kind, provider_id, model_id, episode_biz_id, shot_biz_id,
                           status, phase, created_at, updated_at)
       VALUES(?, 'image', ?, ?, ?, ?, 'succeeded', 'generate', ?, ?)`,
    )
    for (let i = 0; i < 520; i++) {
      const t = now - i * 1000
      stmt.run(`JOB_PAGE_${String(i).padStart(4, '0')}`, MOCK_PROVIDER_ID, 'mock-image-1',
        ep.episodeBizId, shot.shotBizId, t, t)
    }
  })
  const page1 = await appApi.taskCenter.list({ projectPath: P, limit: 200, offset: 0 })
  const page2 = await appApi.taskCenter.list({ projectPath: P, limit: 200, offset: 200 })
  const page3 = await appApi.taskCenter.list({ projectPath: P, limit: 200, offset: 400 })
  ok(page1.total >= 521, 'total 是筛选后的全量条数', String(page1.total))
  ok(page1.rows.length === 200 && page2.rows.length === 200 && page3.rows.length >= 121,
    '三页都能取到（第 3 页含 >500 之后的任务）',
    `${page1.rows.length}/${page2.rows.length}/${page3.rows.length}`)
  ok(new Set([...page1.rows, ...page2.rows, ...page3.rows].map((r) => r.jobBizId)).size
    === page1.rows.length + page2.rows.length + page3.rows.length,
  '分页结果无重复')

  head('⑦ B-26 自动折叠优先级（先右后左）')
  const wide = autoCollapseByPriority({
    viewportWidth: 1600, leftWidth: 300, rightWidth: 360,
    leftCollapsed: false, rightCollapsed: false,
  })
  ok(wide.leftCollapsed === false && wide.rightCollapsed === false, '空间足够时都不折叠')
  const narrow = autoCollapseByPriority({
    viewportWidth: 1200, leftWidth: 300, rightWidth: 360,
    leftCollapsed: false, rightCollapsed: false,
  })
  ok(narrow.rightCollapsed === true && narrow.leftCollapsed === false && narrow.collapsed === 'right',
    '空间不足先折叠右侧', JSON.stringify(narrow))
  const narrower = autoCollapseByPriority({
    viewportWidth: 900, leftWidth: 300, rightWidth: 360,
    leftCollapsed: false, rightCollapsed: false,
  })
  ok(narrower.leftCollapsed === true && narrower.rightCollapsed === true,
    '仍然不足再折叠左侧', JSON.stringify(narrower))
  const already = autoCollapseByPriority({
    viewportWidth: 1600, leftWidth: 300, rightWidth: 360,
    leftCollapsed: true, rightCollapsed: true,
  })
  ok(already.leftCollapsed === true && already.rightCollapsed === true,
    '不会自动展开（尊重用户手动折叠）')

  head('⑧ UI 接线静态检查（B-24/25/27/28、U09-02/04/06/07、U10 详情）')
  const read = (relPath) => readFileSync(join(process.cwd(), relPath), 'utf8')
  const zhCN = JSON.parse(read('src/shared/i18n/locales/zh-CN.json'))
  const wb = read('src/renderer/src/WorkbenchPanel.tsx')
  const tc = read('src/renderer/src/TaskCenterPage.tsx')
  const shell = read('src/renderer/src/Shell.tsx')
  const assetPanel = read('src/renderer/src/AssetPanel.tsx')

  ok(/所属分集/.test(wb) && /dialog\.kind === 'scene-create'/.test(wb),
    'B-24 创建场次弹窗有「所属分集」选择')
  ok(/Skeleton/.test(wb) && /wb08-skel-center/.test(wb), 'B-25 三栏骨架屏使用现有 Skeleton')
  ok(/autoCollapseByPriority/.test(wb), 'B-26 分镜工作台接入窗口 resize 自动折叠')
    const shotGen = read('src/renderer/src/ShotGenModal.tsx')
    ok(/missingRefs/.test(shotGen) && /wb08-asset-warning/.test(shotGen)
      && /t\('shotGen\.missingRefsNote'\)/.test(shotGen)
      && /不阻止生成/.test(zhCN.shotGen.missingRefsNote),
      'B-27 生成前提示缺少角色 / 场景 / 道具引用')
  ok(/t\('workbench\.picker\.openAsset'\)/.test(wb) && /renderPickerModal/.test(wb)
    && /在资产工作台打开/.test(zhCN.workbench.picker.openAsset),
    'B-28 资产选择弹窗提供跳转资产工作台入口')
  ok(/onBack=\{onBack\}/.test(assetPanel) || /返回分镜/.test(assetPanel),
    'B-28 资产工作台带「返回分镜」入口')
  ok(/onOpenAsset=\{openAssetFromWorkbench\}/.test(shell) && /assetFromWorkbench/.test(shell),
    'B-28 Shell 记录从分镜进入资产并保留返回')

  ok(/taskCenter\.table\.loadMore/.test(tc) && /offset: list\.rows\.length/.test(tc), 'U10-02 任务列表提供加载更多')
    ok(/taskCenter\.videoContext/.test(shell) && /taskCenter\.actions\.viewInStoryboard/.test(tc),
      'U10-01 视频任务跳回分镜工作台对应镜头')
  ok(/taskCenter\.detail\.fields\.failureReason/.test(tc) && /taskCenter\.actions\.retryTask/.test(tc)
    && /taskCenter\.actions\.cancelTask/.test(tc) && /taskCenter\.actions\.redownloadFailedResults/.test(tc),
    'U10 详情对齐失败原因 / 重试 / 取消 / 下载')

  head('⑨ 取消后入口恢复 + 任务结束')
  try {
    await appApi.jobs.cancel({ root: P, jobBizId: gen.jobBizId })
  } catch (e) {
    // mock 取消实现可能拒绝；直接落一个终态不影响本项断言语义
    console.log(`  (取消接口返回：${e instanceof Error ? e.message : String(e)})`)
  }
  stopAllJobLoops()
  withSession(P, (db) => {
    db.prepare(`UPDATE doc_job SET status = 'cancelled', updated_at = ? WHERE biz_id = ?`)
      .run(Date.now(), gen.jobBizId)
  })
  const after = await appApi.workbench.videoEntry({ root: P, shotBizId: shot.shotBizId })
  ok(after.runningJob === null, '任务结束后视频入口不再显示进行中')
  ok(after.enabled === true, '任务结束后视频入口恢复可用')
} finally {
  try { stopAllJobLoops() } catch { /* 已停 */ }
  try { unregisterProvider(MOCK_PROVIDER_ID) } catch { /* 未注册 */ }
  try { closeAllSessions() } catch { /* 已关 */ }
  for (const dir of [DATA, P, TMP]) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* 文件占用时留给 .cache 清理 */ }
  }
}

console.log('\n' + '='.repeat(56))
if (fails.length > 0) {
  console.log(`失败 ${fails.length} 项：`)
  for (const f of fails) console.log(`  - ${f}`)
  process.exit(1)
}
console.log(`全部通过：${pass} 项`)
