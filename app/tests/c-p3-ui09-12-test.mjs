#!/usr/bin/env node
/**
 * C 组 P3（UI-09/10/11/12）+ 未完成 P2（U10-03 / U12-07 / U12-08 / U12-10）自检。
 *
 * 覆盖：
 *   U12-07 资料分类型 + Markdown/JSON 格式选择（计划 / 记录）
 *   U12-08 实时目录树的规则来源 + 文件夹名称修改（含非法 / 重名拒绝）
 *   U12-10 结果卡：总大小 / 完成时间 / 清单路径（记录里可读）
 *   U12-13 默认名称 <项目名>_交付_<YYYYMMDD-HHmmss>
 *   U12-15 镜头描述摘要 / U12-16 其他媒体来源 / U12-17 音频统计
 *   U10-03 项目不可访问时用任务快照展示（列表 + 只读详情）
 *   U10-04 排序（状态 / 完成时间，方向）
 *   U10-06 通知合并（mergeKey 计数）
 *   U10-07 轮询退避（纯函数）
 *   U09-08 跟随输入图片 / U09-09 允许空提示词（能力登记 → 列表 + 任务快照）
 *   U09-10 校验字段映射（纯函数）
 *
 * 只写工作区 `.cache/`，测完删除。
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const CACHE = join(process.cwd(), '.cache')
const DATA = join(CACHE, `c-p3-data-${STAMP}`)
const ROOT = join(CACHE, `c-p3-root-${STAMP}`)
const OUT = join(CACHE, `c-p3-out-${STAMP}`)
mkdirSync(DATA, { recursive: true })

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
function head(t) { console.log(`\n${t}`) }

const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'c-p3-test', version: '0.0.0-test', dataDir: DATA, documentsDir: DATA })

const { appApi, closeAllSessions, sessionDb } = await import('../src/main/api/index.ts')
const { stopAllJobLoops } = await import('../src/main/jobs/loop.ts')
const { listTaskCenter, getTaskCenterDetail } = await import('../src/main/workbench/task-center.ts')
const { pushToast } = await import('../src/renderer/src/ui/toast-logic.ts')
const { nextPollDelayMs } = await import('../src/main/jobs/worker.ts')
const { videoErrorField } = await import('../src/renderer/src/video-validation.ts')
const { listVideoModels } = await import('../src/main/workbench/video-gen.ts')
const {
  mockAdapter,
  registerProvider,
  unregisterProvider,
} = await import('../src/main/providers/registry.ts')
const { MOCK_PROVIDER_ID, MOCK_VIDEO_MODEL, MockAdapter } = await import('../src/main/providers/mock.ts')

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
const AUDIO = Buffer.from('c-p3-fake-mp3-audio-bytes')
const selImage = { image: true, video: false, assets: false, otherMedia: false, projectDocs: false }

// 「允许空提示词 + 跟随输入图片」的能力登记：替换 mock 适配器的视频能力
class CapsAdapter extends MockAdapter {
  getModelCapabilities() {
    return super.getModelCapabilities().map((cap) => (
      cap.modelId === MOCK_VIDEO_MODEL
        ? { ...cap, promptRequired: false, aspectFromInput: true, costEstimate: true }
        : cap
    ))
  }
}

try {
  registerProvider(mockAdapter)
  const capsAdapter = new CapsAdapter()
  registerProvider(capsAdapter)

  head('① 建工程：一集一镜 + 一张已采用输入图')
  await appApi.project.create({ root: ROOT, name: 'C P3 交付' })
  const ep = await appApi.workbench.createEpisode({ root: ROOT, episodeNumber: 1, title: '第一集' })
  const scene = await appApi.workbench.createScene({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneNumber: 1, name: '门口',
  })
  const shot = await appApi.workbench.createShot({
    root: ROOT,
    episodeBizId: ep.episodeBizId,
    sceneOccurrenceBizId: scene.sceneOccurrenceBizId,
    shotNumber: 1,
    duration: 2,
  })
  await appApi.workbench.updateShot({
    root: ROOT, shotBizId: shot.shotBizId, fields: { description: '雨夜门口，她推门进入' },
  })
  const imgPath = join(ROOT, 'c-p3-input.png')
  writeFileSync(imgPath, PNG)
  await appApi.asset.importImages({
    root: ROOT, assetType: 'shot', assetBizId: shot.shotBizId, files: [imgPath],
  })
  const db = sessionDb(ROOT)
  const imageVersion = db
    .prepare(`SELECT biz_id FROM doc_media_version WHERE asset_type='shot' AND asset_biz_id=?`)
    .get(shot.shotBizId).biz_id
  await appApi.asset.adopt({ root: ROOT, versionBizId: imageVersion })
  await appApi.asset.setDefault({ root: ROOT, versionBizId: imageVersion })
  ok(true, '工程 / 镜头 / 已采用默认图就绪')

  head('② U12-13 默认交付名称 + U12-15 镜头描述 + U12-07 资料类型（JSON）')
  const planImage = await appApi.export.plan({
    root: ROOT, scope: 'project', selection: selImage, versionMode: 'default', targetDir: OUT,
  })
  ok(/_交付_\d{8}-\d{6}$/.test(planImage.packageName),
    '默认名称 = <项目名>_交付_<YYYYMMDD-HHmmss>', planImage.packageName)
  const materialsDesc = await appApi.export.materials({ root: ROOT })
  ok(materialsDesc.items[0]?.shotDescription === '雨夜门口，她推门进入',
    '素材行带镜头描述摘要（U12-15）', materialsDesc.items[0]?.shotDescription)

  const planDocs = await appApi.export.plan({
    root: ROOT,
    scope: 'project',
    selection: { ...selImage, projectDocs: true },
    versionMode: 'default',
    projectDocKinds: ['shots'],
    projectDocFormat: 'json',
    targetDir: OUT,
  })
  const docNames = planDocs.projectDocs.map((d) => d.destRelPath).sort()
  ok(docNames.includes('项目信息.json') && docNames.includes('分镜资料.json')
    && !docNames.some((n) => n.includes('角色资料')),
  'U12-07：只勾分镜 → 项目信息 + 分镜资料，且为 JSON', docNames.join(' / '))
  ok(planDocs.projectDocFormat === 'json' && planDocs.projectDocKinds.length === 1
    && planDocs.projectDocKinds[0] === 'shots',
  '计划保存资料类型 / 格式（写入交付记录）')

  const jsonDoc = planDocs.projectDocs.find((d) => d.destRelPath === '分镜资料.json')
  const parsed = JSON.parse(jsonDoc.content)
  ok(parsed.kind === 'shots' && Array.isArray(parsed.rows) && parsed.rows[0]['镜号'] === 'SH001',
    'JSON 资料内容是结构化 rows（不是 CSV 改后缀）', parsed.rows?.[0]?.['镜号'])

  head('③ U12-08 文件夹名称：实时树来源 + 修改 / 非法拒绝 + 记录保存')
  const planFolders = await appApi.export.plan({
    root: ROOT,
    scope: 'project',
    selection: selImage,
    versionMode: 'default',
    packageName: '文件夹名测试',
    targetDir: OUT,
    folderNames: { shotImage: '镜头图片', info: '说明文件' },
  })
  ok(planFolders.items[0].destRelPath.startsWith('镜头图片/'),
    '修改分镜图片文件夹 → 计划路径同步', planFolders.items[0].destRelPath)
  ok(planFolders.folderNames.shotImage === '镜头图片' && planFolders.folderNames.otherMedia === '06_其他素材',
    '未修改的文件夹回落默认值')

  let badFolder = null
  try {
    await appApi.export.plan({
      root: ROOT, scope: 'project', selection: selImage, versionMode: 'default', targetDir: OUT,
      folderNames: { shotImage: '01_分镜图片', shotVideo: '01_分镜图片' },
    })
  } catch (e) { badFolder = e }
  ok(badFolder?.code === 'badFolderName' && /重复|不合法/.test(badFolder.message),
    '同级文件夹重名 → 预检拒绝', badFolder?.code)

  const runFolders = await appApi.export.run({
    root: ROOT,
    scope: 'project',
    selection: selImage,
    versionMode: 'default',
    packageName: '文件夹名落盘',
    targetDir: OUT,
    folderNames: { shotImage: '镜头图片' },
  })
  ok(existsSync(join(runFolders.packageDir, '镜头图片', '第01集', '第01场')),
    '修改后的文件夹名真正落盘', runFolders.packageDir)
  const firstRecord = (await appApi.export.records({ root: ROOT }))
    .find((r) => r.id === runFolders.exportId)
  const firstDetail = await appApi.export.recordDetail({ root: ROOT, exportId: runFolders.exportId })
  ok(firstDetail.rerun.folderNames.shotImage === '镜头图片',
    '交付记录保存文件夹名称（再次交付可还原）')

  head('④ U12-10 结果卡数据：总大小 / 完成时间 / 清单')
  ok(runFolders.totalBytes > 0 && runFolders.finishedAt !== null,
    '结果报告带总大小与完成时间', `${runFolders.totalBytes}B / ${runFolders.finishedAt}`)
  ok(firstRecord?.totalBytes === runFolders.totalBytes,
    '记录列表带总大小（结果卡再次导出用）', String(firstRecord?.totalBytes))
  ok(Boolean(runFolders.manifestPath) && existsSync(runFolders.manifestPath),
    '清单路径存在（查看交付清单可打开）', String(runFolders.manifestPath))
  const manifestText = readFileSync(runFolders.manifestPath, 'utf8')
  ok(manifestText.includes('EP01_SC01_SH001_IMAGE_V01.png'), '清单记录实际交付名')

  head('⑤ U12-16 来源 / U12-17 音频统计')
  const audioRel = 'media/audio/AUD_000001.mp3'
  mkdirSync(join(ROOT, 'media', 'audio'), { recursive: true })
  writeFileSync(join(ROOT, ...audioRel.split('/')), AUDIO)
  const { createHash } = await import('node:crypto')
  db.prepare(
    `INSERT INTO doc_media_file(
       biz_id, rel_path, file_name, mime, size, sha256, source_type, created_at
     ) VALUES('AUD_000001', ?, 'AUD_000001.mp3', 'audio/mpeg', ?, ?, 'generated', ?)`,
  ).run(audioRel, AUDIO.length, createHash('sha256').update(AUDIO).digest('hex'), Date.now())
  const materials = await appApi.export.materials({ root: ROOT })
  const audio = materials.otherMedia.find((m) => m.fileBizId === 'AUD_000001')
  ok(audio?.mediaType === 'audio' && audio.sourceType === 'generated',
    '其他媒体带类型与来源（U12-16）', `${audio?.mediaType}/${audio?.sourceType}`)
  const planAudio = await appApi.export.plan({
    root: ROOT,
    scope: 'project',
    selection: { ...selImage, otherMedia: true },
    versionMode: 'default',
    otherMediaIds: ['AUD_000001'],
    targetDir: OUT,
  })
  ok(planAudio.stats.audio === 1, '计划统计单列音频数量（U12-17）', String(planAudio.stats.audio))

  head('⑥ U09-08 / U09-09：能力登记 → 模型列表 / 空提示词 / 跟随输入图片')
  const models = listVideoModels().filter((m) => m.modelId === MOCK_VIDEO_MODEL)
  ok(models[0]?.promptRequired === false && models[0]?.aspectFromInput === true,
    '模型能力登记透传到界面（允许空提示词 / 跟随输入图片）',
    `${models[0]?.promptRequired}/${models[0]?.aspectFromInput}`)

  const gen = await appApi.videoGen.generate({
    root: ROOT,
    context: { shotBizId: shot.shotBizId, mediaVersionBizId: imageVersion },
    prompt: '',
    model: { providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL },
    duration: 3,
    aspectRatio: '16:9',
  })
  const genJob = await appApi.jobs.get({ root: ROOT, jobBizId: gen.jobBizId })
  ok(genJob.request?.prompt === '', '允许空提示词提交（不伪造提示词）', JSON.stringify(genJob.request?.prompt))
  ok(genJob.request?.aspectRatio === undefined,
    '跟随输入图片时不投 aspectRatio', String(genJob.request?.aspectRatio))
  ok(genJob.request?.snapshot?.params?.promptRequired === false
    && genJob.request?.snapshot?.params?.aspectFromInput === true,
  '任务快照记录能力登记（事后可解释）')

  head('⑦ U09-10 校验字段映射 + U10-07 退避 + U10-06 通知合并（纯函数）')
  ok(videoErrorField('emptyPrompt') === 'prompt' && videoErrorField('badDuration') === 'duration'
    && videoErrorField('badAspect') === 'aspectRatio' && videoErrorField('whatever') === null,
  '错误码 → 控件字段（未知码不高亮）')
  const base = 5000
  ok(nextPollDelayMs(base, 10_000, 0) === 5000
    && nextPollDelayMs(base, 3 * 60_000, 0) === 20_000
    && nextPollDelayMs(base, 3 * 60_000, 3) === 60_000,
  '轮询间隔随运行时长增加、失败退避、60s 封顶',
  `${nextPollDelayMs(base, 10_000, 0)}/${nextPollDelayMs(base, 3 * 60_000, 0)}/${nextPollDelayMs(base, 3 * 60_000, 3)}`)

  const toast = {
    id: 1, kind: 'success', message: '镜头001 成功', mergeKey: 'task:p:video:success', count: 1,
  }
  const merged = pushToast([toast], {
    id: 2, kind: 'success', message: '镜头002 成功', mergeKey: 'task:p:video:success', count: 1,
  })
  ok(merged.length === 1 && merged[0].count === 2 && merged[0].message === '镜头002 成功',
    '同任务类成功通知合并计数（U10-06）', String(merged[0]?.count))

  head('⑧ U10-03 任务快照：项目不可访问仍可看历史行 / 只读详情')
  const now = Date.now()
  const insertJob = db.prepare(
    `INSERT INTO doc_job(
       biz_id, kind, status, phase, provider_id, model_id, episode_biz_id, shot_biz_id,
       request_json, provider_job_id, error_code, error_type, error_message, retryable,
       submitted_at, finished_at, created_at, updated_at
     ) VALUES(?, 'video', ?, 'generate', 'mock', ?, ?, ?, ?, NULL, NULL, NULL, NULL, 0, ?, ?, ?, ?)`,
  )
  insertJob.run(
    'JOB_U10_OLD', 'succeeded', MOCK_VIDEO_MODEL, ep.episodeBizId, shot.shotBizId,
    JSON.stringify({ prompt: '历史任务提示词', shotBizId: shot.shotBizId, inputMediaVersionBizId: imageVersion }),
    now - 60_000, now - 30_000, now - 120_000, now - 30_000,
  )
  insertJob.run(
    'JOB_U10_FAIL', 'failed', MOCK_VIDEO_MODEL, ep.episodeBizId, shot.shotBizId,
    JSON.stringify({ prompt: '失败任务提示词', shotBizId: shot.shotBizId }),
    now, now, now - 10_000, now,
  )
  const list1 = listTaskCenter({ projectPath: ROOT, limit: 10 })
  ok(list1.rows.some((r) => r.jobBizId === 'JOB_U10_OLD') && list1.unavailableProjects.length === 0,
    '项目可读时正常列出任务', String(list1.rows.length))

  // U10-04：状态排序（asc / desc 相反）
  const asc = listTaskCenter({ projectPath: ROOT, sort: 'status', sortOrder: 'asc', limit: 10 })
  const desc = listTaskCenter({ projectPath: ROOT, sort: 'status', sortOrder: 'desc', limit: 10 })
  const ascIds = asc.rows.map((r) => r.jobBizId).join(',')
  const descIds = desc.rows.map((r) => r.jobBizId).join(',')
  ok(ascIds !== descIds && asc.rows[0].status <= asc.rows[asc.rows.length - 1].status,
    'U10-04：按状态排序，方向生效', `${ascIds} / ${descIds}`)

  closeAllSessions()
  rmSync(join(ROOT, 'project.db'), { force: true })
  rmSync(join(ROOT, 'project.db-wal'), { force: true })
  rmSync(join(ROOT, 'project.db-shm'), { force: true })
  const list2 = listTaskCenter({ projectPath: ROOT, limit: 10 })
  const cached = list2.rows.find((r) => r.jobBizId === 'JOB_U10_OLD')
  ok(cached?.projectUnavailable === true,
    '项目不可访问 → 用快照行展示并标注', String(list2.rows.length))
  ok(list2.unavailableProjects.length === 1, '不可访问项目仍进入诊断列表')
  const detail = getTaskCenterDetail(ROOT, 'JOB_U10_OLD')
  ok(detail.snapshotOnly === true && detail.row.projectUnavailable === true,
    '详情来自快照且只读', String(detail.snapshotOnly))
  ok(detail.input.some((p) => p.name.includes('提示词') && p.value === '历史任务提示词'),
    '快照详情仍能看到提交时的提示词')
  const detailMissing = (() => {
    try { getTaskCenterDetail(ROOT, 'JOB_NOT_CACHED') } catch (e) { return e }
    return null
  })()
  ok(detailMissing?.code === 'projectUnavailable', '没有快照的任务明确报「项目不可访问」')

  head('⑨ 界面接线（源码约束：持久化 / 实时树 / 结果卡 / 列表细节）')
  const read = (rel) => readFileSync(join(process.cwd(), 'src/renderer/src', rel), 'utf8')
  const zhCN = JSON.parse(readFileSync(
    join(process.cwd(), 'src/shared/i18n/locales/zh-CN.json'), 'utf8',
  ))

  const media = read('MediaLibraryPage.tsx')
  const mediaCss = read('media-library.css')
  ok(media.includes('fileBizId') && media.includes('openDetailById(focus.projectPath'),
    'U11-11：外部跳转带素材 ID 自动打开详情')
  ok(media.includes("t('mediaLibrary.filters.currentProject'") && media.includes('currentProjectRoot')
    && /当前项目（/.test(zhCN.mediaLibrary.filters.currentProject),
    'U11-05：项目内进入时可筛选当前项目')
  ok(mediaCss.includes('width: 320px') && /tbody td \{\s*height: 60px/.test(mediaCss),
    'U11-06 / U11-07：搜索框 320 / 列表行高 60')
  ok(/<span className="ml-badge ml-c-bad">\s*\{row\.status === 'file_missing'/.test(media),
    'U11-08：文件缺失与文件异常统一红色')
  ok(media.includes('SIDE_WIDTH_KEY') && media.includes('DRAWER_WIDTH_KEY')
    && mediaCss.includes('.ml-side-resizer') && mediaCss.includes('.ml-drawer-resizer'),
  'U11-09：分类栏 / 抽屉宽度可拖拽并持久化')
  ok(/excluded: new Set<string>\(\s*check\.items\.filter\(\(i\) => i\.duplicate\)/.test(media)
    && media.includes("t('mediaLibrary.importDialog.skipAllDuplicates')")
    && zhCN.mediaLibrary.importDialog.skipAllDuplicates === '全部跳过重复',
  'U11-10：重复文件默认跳过导入')

  const panel = read('ExportPanel.tsx')
  ok(panel.includes('预计目录结构（实时）') && panel.includes('planTreeText(previewPlan)'),
    'U12-08：选择变化实时推算目录树')
  ok(panel.includes('文件夹名称') && panel.includes('patchFolderName'),
    'U12-08：顶部文件夹名称可修改')
  ok(panel.includes("t('exports.report.openManifest')") && panel.includes("t('exports.report.again')")
    && panel.includes("t('exports.report.back')")
    && zhCN.exports.report.openManifest === '查看交付清单'
    && zhCN.exports.report.again === '再次导出'
    && zhCN.exports.report.back === '返回交付中心',
    'U12-10：结果卡提供清单 / 再次导出 / 返回')
  ok(panel.includes('audio') && panel.includes('otherFilterSource') && panel.includes('shotDescription'),
    'U12-15 / U12-16 / U12-17：镜头描述、来源筛选、音频统计')

  console.log('')
  console.log(`通过 ${pass} / 失败 ${fails.length}`)
  if (fails.length > 0) {
    console.log('失败项：' + fails.join('、'))
    process.exitCode = 1
  } else {
    console.log('✅ PASS —— C 组 P3 + U10-03/U12-07/08/10')
  }
} catch (e) {
  console.error(e)
  process.exitCode = 1
} finally {
  try { stopAllJobLoops() } catch { /* 已停 */ }
  try { unregisterProvider(MOCK_PROVIDER_ID) } catch { /* 未注册 */ }
  try { closeAllSessions() } catch { /* 已关 */ }
  for (const dir of [DATA, ROOT, OUT]) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* 留给 .cache 清理 */ }
  }
}
