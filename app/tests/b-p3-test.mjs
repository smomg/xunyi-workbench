#!/usr/bin/env node
/**
 * B 组（UI-06 / UI-07 / UI-08）P3 与遗留 P2 自检（2026-12-08）。
 *
 * 覆盖：
 *   - UI-08 视频任务摘要细化：待提交 / 提交中 / 排队中 / 生成中 / 已完成 / 生成失败 /
 *     状态未知 / 已取消，来自实际 doc_job 最新一条；中间信息栏同步显示
 *   - UI-08 生成前缺资产：警告区同时提供「关联已有」与「新建资产并关联」入口（API 链路）
 *   - UI-08 批量提交：图片与视频任务都给逐镜状态 + 汇总（不再只轮询视频）
 *   - UI-08 自动保存「已保存」短暂显示（2s 后回 idle）
 *   - UI-06 / UI-07 / UI-08 自绘浮层 Esc / Tab 陷阱 / 焦点归还（useOverlayFocus）
 *   - UI-06 / UI-07 / UI-08 P3 尺寸与文案核对（设计稿可直接验证的数值）
 *
 * 运行：node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/b-p3-test.mjs
 * 临时数据只写工作区 `.cache/b-p3-*`；不碰 app/.userdata、不碰 %APPDATA%。
 */

import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const RENDERER = join(APP, 'src', 'renderer', 'src')
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const DATA = join(APP, '.cache', `b-p3-data-${STAMP}`)
const P = join(APP, '.cache', `b-p3-proj-${STAMP}`)
mkdirSync(DATA, { recursive: true })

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
const read = (relPath) => readFileSync(join(APP, relPath), 'utf8')
const has = (file, pattern, name) => ok(pattern.test(read(file)), name)
/** 产品中文文案已迁入语言包；源码只检查 i18n key，中文值单独核对。 */
const zhCN = JSON.parse(read('src/shared/i18n/locales/zh-CN.json'))
const tr = (key) => key.split('.').reduce((obj, part) => (obj == null ? undefined : obj[part]), zhCN)
const fill = (text, vars = {}) => String(text ?? '').replace(/\{\{(\w+)\}\}/g,
  (_, name) => String(vars[name] ?? ''))

const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'b-p3-test', version: 'test', dataDir: DATA })
const { createProject } = await import('../src/main/project/create.ts')
const { appApi, closeAllSessions, withSession } = await import('../src/main/api/index.ts')

try {
  createProject({ root: P, name: 'B 组 P3 自检工程' })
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

  head('① UI-08 视频任务摘要细化（R-028 8 态逐条映射）')
  const first = await appApi.workbench.tree({ root: P })
  ok(first.episodes[0]?.scenes[0]?.shots[0]?.videoStatus === '未生成',
    '没有视频任务时显示「未生成」', first.episodes[0]?.scenes[0]?.shots[0]?.videoStatus)

  const expected = [
    ['pending', '待提交'],
    ['submitting', '提交中'],
    ['queued', '排队中'],
    ['generating', '生成中'],
    ['unknown', '状态未知'],
    ['failed', '生成失败'],
    ['cancelled', '已取消'],
    ['succeeded', '已完成'],
  ]
  let seq = 0
  for (const [status, label] of expected) {
    seq += 1
    const now = Date.now() + seq
    withSession(P, (db) => {
      db.prepare(
        `INSERT INTO doc_job(biz_id, kind, provider_id, model_id, episode_biz_id, shot_biz_id,
                             status, phase, created_at, updated_at)
         VALUES(?, 'video', 'mock', 'mock-video-1', ?, ?, ?, 'generate', ?, ?)`,
      ).run(`JOB_P3_${status.toUpperCase()}`, ep.episodeBizId, shot.shotBizId, status, now, now)
    })
    const tree = await appApi.workbench.tree({ root: P })
    const got = tree.episodes[0]?.scenes[0]?.shots[0]?.videoStatus
    ok(got === label, `doc_job.status=${status} → 摘要「${label}」`, got ?? 'undefined')
  }

  head('② UI-08 生成前缺资产：关联已有 + 新建并关联（API 链路）')
  let detail = await appApi.workbench.shotDetail({ root: P, shotBizId: shot.shotBizId })
  ok(detail.characters.length === 0 && detail.scenes.length === 0 && detail.props.length === 0,
    '生成前基线：镜头没有任何角色 / 场景 / 道具引用')
  const created = await appApi.asset.create({
    root: P, assetType: 'character', name: '林晚', description: '女主角',
  })
  ok(typeof created.bizId === 'string' && created.bizId.length > 0,
    '缺资产入口可新建角色资产', created.bizId)
  await appApi.workbench.addRef({
    root: P, shotBizId: shot.shotBizId, kind: 'character', assetBizId: created.bizId,
  })
  detail = await appApi.workbench.shotDetail({ root: P, shotBizId: shot.shotBizId })
  const linked = detail.characters.find((c) => c.bizId === created.bizId)
  ok(Boolean(linked), '新建后自动建立本镜引用（不复制资产）', linked?.name)
  ok(detail.props.length === 0 && detail.scenes.length === 0,
    '只补缺的那一类引用，不虚构其它引用')

  head('③ 静态核对：入口 / 批量状态 / 自动保存 / 焦点 / P3 尺寸文案')
  const wb = read('src/renderer/src/WorkbenchPanel.tsx')
  const wbCss = read('src/renderer/src/WorkbenchPanel.tsx'.replace('WorkbenchPanel.tsx', 'workbench-panel.css'))
  const asset = read('src/renderer/src/AssetPanel.tsx')
  const assetCss = read('src/renderer/src/asset-panel.css')
  const gen = read('src/renderer/src/AssetGenPage.tsx')
  const genCss = read('src/renderer/src/asset-gen.css')
  const hook = read('src/renderer/src/ui/useOverlayFocus.ts')

  ok(wb.includes("t('workbench.meta.videoJob', { status: workbenchVideoStatusText(shot.videoStatus) })")
    && tr('workbench.meta.videoJob') === '视频任务：{{status}}',
    'UI-08 §11.4 中间信息栏显示视频任务摘要')
  ok(/function videoStatusTone/.test(wb)
    && wb.includes("t('workbench.shotRow.imageStatus', { status: workbenchImageStatusText(s.imageStatus) })")
    && tr('workbench.shotRow.imageStatus') === '首帧：{{status}}',
    'UI-08 §4.5 左侧镜头行分别显示首帧 / 视频状态')
    const shotGen = read('src/renderer/src/ShotGenModal.tsx')
    ok(/missingRefs/.test(shotGen) && /wb08-asset-warning/.test(shotGen)
      && shotGen.includes("t('shotGen.missingRefsNote')")
      && String(tr('shotGen.missingRefsNote')).includes('不阻止生成'),
      'B-27 首帧生成弹窗提示缺少角色 / 场景 / 道具参考图')
  ok(wb.includes("t('workbench.pending.title')") && tr('workbench.pending.title') === '待保存首帧'
    && /saveAllPendingShotResults/.test(wb) && /pendingResults/.test(wb),
    '批量首帧结果进入普通分镜页「待保存首帧」区，支持逐张 / 全部保存')
  ok(/function renderBatchWorkspace/.test(wb) && /wb08-batch-queue-editor/.test(wb),
    '批量工作区采用左侧队列 + 右侧当前镜头编辑器')
  ok(/savedTimer\.current = window\.setTimeout/.test(wb) && /2000/.test(wb),
    'UI-08 §9.3「已保存」短暂显示后回到 idle')
    ok(/useOverlayFocus/.test(asset) && /useOverlayFocus/.test(gen)
      && wb.includes('AssetPreviewModal') && wb.includes("from './AssetPanel'"),
      'UI-06 / UI-07 自绘浮层接入焦点收口；UI-08 首帧预览复用资产工作台 Dialog 预览组件')
  ok(/Escape/.test(hook) && /e\.key !== 'Tab'/.test(hook) && /previousFocus/.test(hook),
    '自绘浮层支持 Esc / Tab 陷阱 / 焦点归还')

  ok(/height: 56px;/.test(wbCss) && /height: 68px;/.test(wbCss) && /flex: 0 0 180px;/.test(wbCss),
    'UI-08 工具栏 56 / 镜头行 68 / 候选区 180')
  ok(/width: 112px;/.test(wbCss) && /flex: 0 0 44px;/.test(wbCss),
    'UI-08 候选缩略图 112 / 右栏标签栏 44')
  ok(/wb08-ep-select[\s\S]*?width: 120px;/.test(wbCss) && /wb08-scene-select[\s\S]*?width: 140px;/.test(wbCss),
    'UI-08 §3.2 分集 120×32 / 场次 140×32')
  ok(/wb08-btn-import \{ width: 88px; height: 32px; \}/.test(wbCss)
    && /wb08-btn-add \{ width: 100px; height: 32px; \}/.test(wbCss)
    && /wb08-btn-tasks \{ width: 88px; height: 32px; \}/.test(wbCss),
  'UI-08 §3.2 导入 / 添加镜头 / 任务记录按钮尺寸')
  ok(/kind: 'scene-create'[\s\S]{0,120}width: 480,[\s\S]{0,120}height: 300,/.test(wb),
    'UI-08 §13.3 创建场次弹窗 480×300')

  ok(/width: 104px;/.test(assetCss) && /height: 76px;/.test(assetCss) && /flex: 0 0 56px;/.test(assetCss),
    'UI-06 顶部按钮 104 / 列表项 76 / 缩略图 56')
  ok(/window\.innerWidth >= 1600 \? 4 : 3/.test(asset), 'UI-06 §17 宽屏图片网格最多 4 列')
  ok(asset.includes("t('assets.adoptDialog.body', { count: dialog.ids.length })")
    && fill(tr('assets.adoptDialog.body'), { count: 2 }) === '即将采用 2 张图片，是否继续？',
    'UI-06 §8.3 批量采用确认文案')
  ok(/style=\{\{ width: 900, height: 700, maxHeight: '88vh' \}\}/.test(asset),
    'UI-06 §7.5 大图预览 900×700')
  ok(/height: 180px;/.test(genCss) && /min-height: 120px;/.test(genCss) && /max-height: 320px;/.test(genCss),
    'UI-07 §6.1 提示词框 180 / 最小 120 / 最大 320')
  ok(/function autoGrowPrompt/.test(gen) && /onInput=\{autoGrowPrompt\}/.test(gen),
    'UI-07 §6.1 提示词框支持随内容自动扩展')
  ok(/width: 120px;\s*\n\s*height: 40px;/.test(genCss) && /\.ag-submit-btn/.test(genCss),
    'UI-07 §11.2 生成按钮 120×40')
  ok(/@media \(min-width: 1600px\)[\s\S]*?repeat\(4/.test(genCss)
    && /@media \(max-width: 1359px\)[\s\S]*?repeat\(2/.test(genCss),
  'UI-07 §19 结果网格 2 / 3 / 4 列')
    ok(gen.includes("t('assetGen.job.empty')")
      && String(tr('assetGen.job.empty')).includes('当前资产还没有图片生成记录'),
      'UI-07 §17.2 无生成记录空态文案')
    ok(/\.wb08-center-single \.wb08-preview-compact\s*\{[\s\S]*?flex:\s*0 1 auto/.test(wbCss)
      && wb.includes('className="wb08-preview wb08-preview-compact"'),
      '无首帧时预览区不占满剩余高度，底部视频区紧接空态下方')
    ok(/\.wb08-media-section-head\s*\{[\s\S]*?justify-content:\s*flex-start/.test(wbCss),
      '视频区「生成视频」按钮从右侧移到左侧（紧跟视频标题）')
    ok(wb.includes('batchShotPromptTextareaRef') && wb.includes('scrollHeight')
      && wb.includes('ResizeObserver')
      && /\.wb08-batch-prompt-section textarea\s*\{[\s\S]*?min-height:\s*84px[\s\S]*?font-size:\s*13px[\s\S]*?overflow-y:\s*hidden/s.test(wbCss)
      && /\.wb08-batch-preview pre\s*\{[\s\S]*?padding:\s*7px 9px[\s\S]*?font-size:\s*13px[\s\S]*?max-height:\s*none[\s\S]*?overflow:\s*visible/s.test(wbCss),
      '分镜批量上下提示词框与资产批量一致：13px、自动高度、预览无内部滚动')
    ok(wb.includes("from './AssetPanel'") && wb.includes('AssetPreviewModal')
      && wb.includes('AssetCompareDialog')
      && wb.includes('buildAssetPreviewItems') && wb.includes('pendingPreviewKey')
      && wb.includes('versionPreviewKey'),
      '分镜首帧查看复用资产工作台预览/对比组件，列表包含待保存结果与已保存版本')
    ok(!wb.includes('function Lightbox(') && !/lightbox !== null/.test(wb),
      '旧的分镜专用 Lightbox 已移除')
    ok(wb.includes('compareMode') && wb.includes('comparePick') && wb.includes('compareOpen')
      && wb.includes("t('workbench.compare.start')") && wb.includes("t('workbench.compare.enter')")
      && wb.includes("t('workbench.compare.exit')")
      && tr('workbench.compare.start') === '开始对比'
      && tr('workbench.compare.enter') === '对比图片'
      && tr('workbench.compare.exit') === '退出对比'
      && wb.includes('asset-compare-bar') && wb.includes('asset-img-check'),
      '首帧对比模式与资产工作台一致：开始/退出、对比条、卡片勾选与待保存结果可选')
    ok(/\.wb08-ep-head,\s*\.wb08-scene-head\s*\{[\s\S]*?border:\s*1px solid var\(--line\)[\s\S]*?border-radius:\s*9px[\s\S]*?background:\s*var\(--panel-2\)/.test(wbCss)
      && /\.wb08-scenes\s*\{[\s\S]*?border-left:\s*1px solid var\(--line\)/.test(wbCss),
    '分镜树分集 / 场次头用卡片边框，场景用缩进导线，层级界限清晰')
      ok(/\.wb08-shot\s*\{[\s\S]*?height:\s*76px[\s\S]*?border:\s*1px solid var\(--line\)[\s\S]*?border-radius:\s*9px/.test(wbCss)
        && /\.wb08-shot\.on\s*\{[\s\S]*?box-shadow:\s*inset 3px 0 0 var\(--accent\)/.test(wbCss)
        && /\.wb08-shot-row\s*\{[\s\S]*?gap:\s*6px/.test(wbCss)
        && /\.wb08-shot-detail\s*\{[\s\S]*?height:\s*28px[\s\S]*?margin-top:\s*-2px/.test(wbCss),
      '分镜镜头卡按资产列表风格：76px 卡片、1px 边框、9px 圆角、选中左强调线和 28px 详情按钮')
      const leftHeadStart = wb.indexOf('<div className="wb08-left-head">')
      const leftHeadEnd = wb.indexOf('</div>', leftHeadStart)
      const leftHead = leftHeadStart > -1 && leftHeadEnd > leftHeadStart
        ? wb.slice(leftHeadStart, leftHeadEnd)
        : ''
      ok(leftHead.includes('wb08-search') && !leftHead.includes('<b>分镜列表</b>') && !leftHead.includes('更多操作'),
        '分镜左栏头部只保留折叠与搜索框（移除「分镜列表」标题和三点菜单）')
      const tabbarStart = wb.indexOf('<div className="wb08-tabbar">')
      const tabbarEnd = wb.indexOf('</div>', tabbarStart)
      const tabbar = tabbarStart > -1 && tabbarEnd > tabbarStart ? wb.slice(tabbarStart, tabbarEnd) : ''
      const addShotKey = "t('workbench.actions.addShot')"
      const newEpisodeKey = "t('workbench.actions.newEpisode')"
      const newSceneKey = "t('workbench.actions.newScene')"
      const newShotKey = "t('workbench.actions.newShot')"
      const afterAdd = tabbar.slice(tabbar.indexOf(addShotKey) + addShotKey.length)
      ok(tabbar.includes("t('workbench.actions.importStoryboard')") && tabbar.includes(addShotKey)
        && afterAdd.includes(newEpisodeKey) && afterAdd.indexOf(newEpisodeKey) < afterAdd.indexOf(newSceneKey)
        && afterAdd.indexOf(newSceneKey) < afterAdd.indexOf(newShotKey),
        '新建分集 / 新建场次 / 新建镜头移到顶部「导入分镜 / 添加镜头」之后')
      ok(!wb.includes('leftMenu') && !wb.includes('恢复默认布局'),
        '左侧三点菜单与「恢复默认布局」选项已移除')
        ok((() => {
        const start = wb.indexOf('className="wb08-selectbar"')
        const end = wb.indexOf('</div>', start)
        const selectbar = start > -1 && end > start ? wb.slice(start, end) : ''
        return /className="wb08-filterbar"[\s\S]{0,900}t\('workbench\.left\.failedOnly'\)[\s\S]{0,900}t\('workbench\.batch\.imageButton'\)[\s\S]{0,900}t\('workbench\.batch\.videoButton'\)/.test(wb)
          && wb.includes('filteredShotIds') && /setSelectedShots\(new Set\(filteredShotIds\)\)/.test(wb)
        && selectbar.includes("t('workbench.left.selectedPrefix')")
          && selectbar.includes("t('workbench.left.selectAll')")
          && selectbar.includes("t('workbench.left.clearSelection')")
          && selectbar.indexOf("t('workbench.left.selectedPrefix')") < selectbar.indexOf("t('workbench.left.selectAll')")
          && selectbar.indexOf("t('workbench.left.selectAll')") < selectbar.indexOf("t('workbench.left.clearSelection')")
          && tr('workbench.left.failedOnly') === '生成失败'
          && tr('workbench.batch.imageButton') === '批量首帧'
          && tr('workbench.batch.videoButton') === '批量视频'
          && tr('workbench.left.selectedPrefix') === '已选 '
          && tr('workbench.left.selectAll') === '全选'
          && tr('workbench.left.clearSelection') === '清空选择'
      })(),
        '生成失败 / 批量首帧 / 批量视频同一行；下方已选 / 全选 / 清空选择横向排列，全选取当前筛选结果')
      const batchSubmitStart = wb.indexOf('async function submitBatch()')
      const batchSubmitEnd = wb.indexOf('// 后台批量任务执行期间', batchSubmitStart)
      const batchSubmitSrc = batchSubmitStart > -1 && batchSubmitEnd > batchSubmitStart
        ? wb.slice(batchSubmitStart, batchSubmitEnd)
        : ''
      ok(batchSubmitSrc.includes('batchVideoMissingIds')
        && batchSubmitSrc.includes('allSelectedIds.filter((id) => !missingFirstFrameIds.includes(id))')
        && batchSubmitSrc.includes('shotBizIds: submittableIds')
        && batchSubmitSrc.includes("t('workbench.error.batchNoFirstFrame')")
        && String(tr('workbench.error.batchNoFirstFrame')).includes('未提交任何视频任务'),
        '批量视频提交前排除缺少已采用首帧的镜头（不进入 shotBizIds；全部缺少时不调用建任务）')
        ok(wb.includes('wb08-batch-note') && wb.includes("t('workbench.batch.videoMissingNote')")
          && tr('workbench.batch.videoMissingNote') === '没有首帧的分镜任务不会被提交'
          && !wb.includes('wb08-batch-warning') && wb.includes("t('workbench.batch.missingFirstFrame')")
          && tr('workbench.batch.missingFirstFrame') === '缺少首帧'
          && /\.wb08-batch-note\s*\{[\s\S]*?color:\s*var\(--warning\)/.test(wbCss)
            && /<p className="muted">[\s\S]{0,300}t\('workbench\.batch\.summary', \{ selected: ids\.length, edited: editedCount \}\)[\s\S]{0,300}wb08-batch-note[\s\S]{0,300}<\/p>/.test(wb),
            '批量视频的黄色提醒与「已选 X 镜 · 已编辑 Y 镜」在同一行其后（不是另起一行）；无大块提示区，保留队列缺少首帧徽标')
        ok(!batchSubmitSrc.includes('以下镜头没有生成') && !batchSubmitSrc.includes('notCreated')
          && batchSubmitSrc.includes('const skippedCount = skipped.length + missingFirstFrameIds.length')
          && batchSubmitSrc.includes("t('workbench.notice.batchSkipped', { count: skippedCount })")
          && tr('workbench.notice.batchSkipped') === '跳过 {{count}} 个镜头。',
          '批量提交后不再用红色错误列表逐镜列出未生成镜头，只在成功提示里给出跳过数量')
        const videoAreaStart = wb.indexOf('wb08-media-videos')
        const videoAreaEnd = wb.indexOf('</section>', videoAreaStart)
        const videoArea = videoAreaStart > -1 && videoAreaEnd > videoAreaStart
          ? wb.slice(videoAreaStart, videoAreaEnd)
          : ''
        ok(videoArea.includes("t('workbench.actions.generateVideo')")
          && videoArea.includes("t('workbench.actions.importVideo')")
          && tr('workbench.actions.generateVideo') === '生成视频'
          && tr('workbench.actions.importVideo') === '导入视频'
          && videoArea.includes('importShotVideos')
          && wb.includes('async function importShotVideos()')
          && wb.includes("window.api.cmd('videoImport.import'")
          && wb.includes('episodeBizId: detail.shot.episodeBizId')
          && wb.includes('shotBizId: detail.shot.shotBizId')
          && wb.includes('await reloadAfterImage()'),
          '视频区域在「生成视频」旁提供「导入视频」按钮，调用 videoImport.import 选择文件并导入当前镜头，成功后刷新列表')
        ok(wb.includes('async function videoAction(')
          && ['adopt', 'reject', 'default', 'undefault', 'delete'].every((a) => wb.includes(`videoAction('${a}'`))
          && [
            ['workbench.actions.adopt', '确认采用'],
            ['workbench.actions.reject', '暂不采用'],
            ['workbench.actions.unadopt', '撤销采用'],
            ['workbench.actions.setDefault', '设为默认'],
            ['workbench.actions.clearDefault', '取消默认'],
            ['workbench.actions.deleteVideo', '删除视频'],
          ].every(([key, label]) => videoArea.includes(`t('${key}')`) && tr(key) === label)
          && ["'asset.adopt'", "'asset.reject'", "'asset.setDefault'", "'asset.clearDefault'", "'workbench.deleteVideo'"]
            .every((c) => wb.includes(c)),
          '视频版本菜单具备确认采用 / 暂不采用 / 撤销采用 / 设为默认 / 取消默认 / 删除视频，导入视频与生成视频共用同一套版本操作')
        ok(wb.includes("relinkImage(v, 'video')") && /relinkImage\(v\)/.test(wb),
          '视频文件异常可重新定位（图片入口保持原有调用）')
        ok(wb.includes('async function importBatchFocusVideo()')
          && wb.includes("batch.kind !== 'video'")
          && wb.includes('shotBizId: focusShot')
          && wb.includes('setBatchShotDetails((prev) => ({ ...prev, [focusShot]: next }))')
          && wb.includes('await loadDetail(focusShot)')
          && wb.includes('const videoCount = batchShotDetails[shotBizId]?.videos?.length ?? 0')
          && wb.includes("t('workbench.batch.existingVideos', { count: videoCount })")
          && wb.includes("t('workbench.batch.videoStatusSuffix', { count: focusDetail.videos?.length ?? 0 })")
          && tr('workbench.batch.existingVideos') === '已有视频 {{count}}'
          && tr('workbench.batch.videoStatusSuffix') === ' · 已有视频 {{count}} 条'
          && wb.includes('importBatchFocusVideo')
          && wb.includes('disabled={!focusDetail || batchImportBusy || batchBusy}'),
          '批量视频工作区也为聚焦镜头提供导入视频：导入后刷新 batchShotDetails 与单镜详情，队列/编辑器同步显示已有视频')
      } finally {
  try { closeAllSessions() } catch { /* 已关 */ }
  for (const dir of [DATA, P]) {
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
