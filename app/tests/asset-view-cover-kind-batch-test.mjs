#!/usr/bin/env node
/**
 * 资产页 4 个问题的回归自检（默认图封面 / view_kind 丢失 / 视图筛选 / 批量目标视图）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/asset-view-cover-kind-batch-test.mjs
 *
 * 覆盖：
 *   A 默认图封面：AssetPanel 缩略图预取的来源是**当前可见资产列表**（不是 `assetType === tab`），
 *     所以「全部资产」tab 下每个资产的 defaultVersion 都会加载。
 *   B view_kind 保存与回填：
 *     · media.saveResult 没给 viewKind → 取该结果所属 doc_job 的 request_json.viewKind；
 *     · 显式 viewKind 优先、非法显式值报 badViewKind；
 *     · 任务快照里的视图不合法 → 空串（不猜）；
 *     · 资产页待保存结果带 viewKind（asset.detail.pendingResults），保存后版本行与
 *       AssetVersionRow 都有该视图。
 *   C 视图筛选与标签：注册表全量标签 + 「未标注」独立标签（'' 不再显示成定妆照）；
 *     筛选「全部」显示所有、选具体视图只显示该视图；选空视图不会被自动弹回「全部」。
 *   D 批量生成目标视图：选项来自该资产类型注册表（角色 3 / 场景 10 / 道具 2）+ 默认，
 *     不同资产类型各给自己的选项，不再依赖「已有版本」。
 *   迁移 57：旧库（schema_version = 56）上按 media_file_biz_id 唯一映射回填 view_kind；
 *     不唯一 / 无映射 / 注册表外 / 镜头图片保持空；行数与其它字段不变；写 change_log。
 *
 * 不联网：图片服务商是测试内注册的假实现（每张内容不同，避免同哈希幂等合并）。
 * 测试数据只写 `app/.cache/asset-view-fix-*`，跑完删除。
 */

import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const DATA = join(APP, '.cache', `asset-view-fix-data-${STAMP}`)
const ROOT = join(APP, '.cache', `asset-view-fix-proj-${STAMP}`)
const MIG = join(APP, '.cache', `asset-view-fix-mig-${STAMP}`)
for (const d of [DATA, MIG]) mkdirSync(d, { recursive: true })

const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'asset-view-fix', version: '0', dataDir: DATA })
const { appApi, closeAllSessions, sessionDb } = await import('../src/main/api/index.ts')
const { registerProvider } = await import('../src/main/providers/registry.ts')
const { MIGRATIONS, TARGET_VERSION, currentVersion, migrate } = await import('../src/main/db/migrations.ts')
const { viewsFor, filterByViewKind, viewKindTagLabel, UNLABELED_VIEW } = await import(
  '../src/shared/view-kind.ts'
)

const read = (rel) => readFileSync(join(APP, rel), 'utf8')
/** 产品中文文案在语言包里；源码只保留 i18n key，UI 文案值单独核对。 */
const zhCN = JSON.parse(read('src/shared/i18n/locales/zh-CN.json'))
const tr = (key) => key.split('.').reduce((obj, part) => (obj == null ? undefined : obj[part]), zhCN)

/** 本脚本直接开的 sqlite 连接；失败路径也要在 finally 关掉，否则 Windows 删不掉临时目录 */
const openDbs = []

/* ------------------------------------------------------------------ *
 * 假图片服务商：每次返回内容不同的 1×1 PNG（身份=sha256，内容相同会触发同哈希幂等）
 * ------------------------------------------------------------------ */
const PROVIDER = 'asset-view-fix-gen'
const MODEL = 'asset-view-fix-image-1'
const PNG_HEAD = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
let seq = 0
function uniquePngDataUrl() {
  seq += 1
  const bytes = Buffer.concat([PNG_HEAD, Buffer.from(`-asset-view-fix-${seq}-${Date.now()}`)])
  return `data:image/png;base64,${bytes.toString('base64')}`
}
registerProvider({
  providerId: PROVIDER,
  getProviderInfo: () => ({
    providerId: PROVIDER,
    name: '视图回归测试服务商',
    protocol: 'mock',
    taskCapability: {
      asyncJob: true,
      query: true,
      cancel: false,
      idempotencyKey: false,
      queryByRequestId: false,
      resultRetentionMs: 3600 * 1000,
      costQuery: false,
    },
  }),
  getModelCapabilities: () => [{
    providerId: PROVIDER,
    modelId: MODEL,
    kind: 'image',
    textToImage: true,
    imageToImage: false,
    textToVideo: false,
    imageToVideo: false,
    multiReference: false,
    firstLastFrame: false,
    localEdit: false,
    aspectRatios: ['1:1'],
    sizes: ['1024x1024'],
    durationsSec: [],
    resolutions: [],
    candidateCount: 1,
    audio: false,
    costEstimate: false,
  }],
  validateRequest: () => ({ ok: true }),
  submitJob: async () => ({ accepted: 'accepted', providerJobId: `asset-view-fix-${seq + 1}` }),
  queryJob: async (providerJobId) => ({ state: 'succeeded', providerJobId, progress: 100 }),
  cancelJob: async () => ({ cancelled: false, note: '测试服务商不支持取消' }),
  fetchResult: async () => [{
    mediaType: 'image',
    url: uniquePngDataUrl(),
    width: 1,
    height: 1,
    duration: null,
    meta: { mimeType: 'image/png', mock: true },
  }],
  testConnection: async () => ({ ok: true, message: 'ok', latencyMs: 0 }),
})

let pass = 0
const fails = []
const ok = (cond, name, detail = '') => {
  if (cond) { pass += 1; console.log(`  ✅ ${name}${detail ? '　' + detail : ''}`) }
  else { fails.push(name); console.log(`  ❌ ${name}${detail ? '　' + detail : ''}`) }
}
const head = (t) => console.log(`\n${t}`)
const j = (v) => JSON.stringify(v)
const get = (db, sql, ...args) => db.prepare(sql).get(...args)

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'unknown'])
/** 推进任务到终态（测试服务商一次轮询即成功） */
async function settle(jobBizId) {
  for (let i = 0; i < 10; i += 1) {
    const job = await appApi.jobs.get({ root: ROOT, jobBizId })
    if (TERMINAL.has(job.status)) return job
    await appApi.jobs.runOnce({ root: ROOT })
    await new Promise((r) => setTimeout(r, 20))
  }
  return appApi.jobs.get({ root: ROOT, jobBizId })
}

/** 生成一张图（不自动保存），返回任务详情与已下载结果 */
async function generate(assetType, assetBizId, viewKind) {
  const gen = await appApi.assetGen.generateImage({
    root: ROOT,
    assetType,
    assetBizId,
    prompt: `回归测试图 ${Date.now()}`,
    providerId: PROVIDER,
    modelId: MODEL,
    ...(viewKind ? { viewKind } : {}),
  })
  const job = await settle(gen.jobBizId)
  const result = job.results.find((r) => r.mediaType === 'image' && r.fileStatus === 'downloaded')
  return { job, result }
}

/** 造旧库：只跑到 maxVersion（迁移 48 是 run 型，单独调用） */
function buildOldDb(file, maxVersion) {
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  for (const m of [...MIGRATIONS].sort((a, b) => a.version - b.version)) {
    if (m.version > maxVersion) break
    if (m.run) m.run(db)
    else db.exec(m.sql ?? '')
  }
  db.prepare(
    `INSERT INTO meta(key,value) VALUES('schema_version',?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(String(maxVersion))
  return db
}

try {
  // ================================================================
  head('① B：生成结果带目标视图；保存时请求不传 viewKind 也从任务快照取')
  await appApi.project.create({ root: ROOT, name: '视图回归自检' })
  const db = sessionDb(ROOT)
  const charA = await appApi.asset.create({ root: ROOT, assetType: 'character', name: '林晚' })
  const sceneA = await appApi.asset.create({ root: ROOT, assetType: 'scene', name: '雨夜街道' })

  const g1 = await generate('character', charA.bizId, 'turnaround')
  ok(g1.job.status === 'succeeded' && Boolean(g1.result), '角色三视图生成成功',
    `${g1.job.status}/${g1.result?.fileStatus}`)
  const pending1 = (await appApi.asset.detail({
    root: ROOT, assetType: 'character', assetBizId: charA.bizId,
  })).pendingResults
  ok(pending1.length === 1 && pending1[0].viewKind === 'turnaround',
    'pendingResults 带任务快照的 viewKind', String(pending1[0]?.viewKind))

  const saved1 = await appApi.media.saveResult({
    root: ROOT,
    resultBizId: pending1[0].resultBizId,
    assetType: 'character',
    assetBizId: charA.bizId,
  })
  ok(saved1.viewKind === 'turnaround', '保存（请求没给 viewKind）→ 回填 turnaround',
    String(saved1.viewKind))
  const row1 = get(db, `SELECT view_kind FROM doc_media_version WHERE biz_id = ?`, saved1.versionBizId)
  ok(row1?.view_kind === 'turnaround', '库里 doc_media_version.view_kind = turnaround',
    String(row1?.view_kind))

  const detailAfter1 = await appApi.asset.detail({
    root: ROOT, assetType: 'character', assetBizId: charA.bizId,
  })
  ok(detailAfter1.versions.find((v) => v.bizId === saved1.versionBizId)?.viewKind === 'turnaround',
    'AssetVersionRow 返回 viewKind（界面能显示「三视图」）')

  head('② B：显式 viewKind 优先；非法显式值报 badViewKind；快照坏值不猜')
  const g2 = await generate('character', charA.bizId, 'turnaround')
  let badExplicit = null
  try {
    await appApi.media.saveResult({
      root: ROOT,
      resultBizId: g2.result.bizId,
      assetType: 'character',
      assetBizId: charA.bizId,
      viewKind: 'angle_1',
    })
  } catch (e) { badExplicit = e }
  ok(badExplicit?.code === 'badViewKind',
    '显式传角色不存在的视图 → badViewKind（R-032 注册表校验）', String(badExplicit?.code))
  ok(Number(get(db, `SELECT COUNT(*) AS n FROM doc_media_version`).n) === 1,
    '非法视图没有偷偷建版本')

  const saved2 = await appApi.media.saveResult({
    root: ROOT,
    resultBizId: g2.result.bizId,
    assetType: 'character',
    assetBizId: charA.bizId,
    viewKind: 'closeup',
  })
  ok(saved2.viewKind === 'closeup', '显式 viewKind（closeup）优先于任务快照',
    String(saved2.viewKind))

  // 快照里的视图被写坏（模拟脏数据 / 历史漂移）→ 保存时校验注册表，写空串不猜
  const g3 = await generate('character', charA.bizId, 'portrait')
  const g3Request = JSON.parse(get(db, `SELECT request_json FROM doc_job WHERE biz_id = ?`, g3.job.bizId)
    .request_json)
  g3Request.viewKind = 'not_a_view'
  db.prepare(`UPDATE doc_job SET request_json = ? WHERE biz_id = ?`)
    .run(JSON.stringify(g3Request), g3.job.bizId)
  const saved3 = await appApi.media.saveResult({
    root: ROOT,
    resultBizId: g3.result.bizId,
    assetType: 'character',
    assetBizId: charA.bizId,
  })
  ok(saved3.viewKind === '', '任务快照的视图不合法 → 写空串（不猜默认视图）',
    String(saved3.viewKind))

  head('③ B：场景按自己的注册表（angle_3），不串角色视图')
  const g4 = await generate('scene', sceneA.bizId, 'angle_3')
  const pendingScene = (await appApi.asset.detail({
    root: ROOT, assetType: 'scene', assetBizId: sceneA.bizId,
  })).pendingResults
  ok(pendingScene[0]?.viewKind === 'angle_3', '场景待保存结果带 angle_3',
    String(pendingScene[0]?.viewKind))
  const savedScene = await appApi.media.saveResult({
    root: ROOT,
    resultBizId: pendingScene[0].resultBizId,
    assetType: 'scene',
    assetBizId: sceneA.bizId,
  })
  ok(savedScene.viewKind === 'angle_3', '场景版本保存 view_kind = angle_3', String(savedScene.viewKind))

  // ================================================================
  head('④ C：注册表全量标签 + 「未标注」独立标签（空串不显示成定妆照）')
  const charViews = viewsFor('character')
  ok(charViews.map((v) => v.label).join('/') === '定妆照/三视图/面部特写',
    '角色注册表 = 定妆照 / 三视图 / 面部特写（标签来源固定）',
    charViews.map((v) => v.label).join('/'))
  ok(viewsFor('scene').length === 10 && viewsFor('prop').length === 2,
    '场景 10（空镜 + 机位1–9）/ 道具 2（单品特写 + 局部细节）',
    `${viewsFor('scene').length}/${viewsFor('prop').length}`)
  ok(viewKindTagLabel('', 'character') === '未标注',
    'view_kind 空串的标签 = 未标注（不再显示成定妆照）', viewKindTagLabel('', 'character'))
  ok(viewKindTagLabel('turnaround', 'character') === '三视图'
    && viewKindTagLabel('closeup', 'character') === '面部特写'
    && viewKindTagLabel('angle_3', 'scene') === '机位3',
    '回填后正常显示三视图 / 面部特写 / 机位3')

  const rows = [
    { bizId: 'V1', viewKind: 'portrait' },
    { bizId: 'V2', viewKind: 'turnaround' },
    { bizId: 'V3', viewKind: '' },
  ]
  ok(filterByViewKind(rows, 'all').length === 3, '筛选「全部」显示所有', String(filterByViewKind(rows, 'all').length))
  ok(filterByViewKind(rows, 'turnaround').map((r) => r.bizId).join(',') === 'V2',
    '选具体视图只显示该视图', j(filterByViewKind(rows, 'turnaround').map((r) => r.bizId)))
  ok(filterByViewKind(rows, UNLABELED_VIEW).map((r) => r.bizId).join(',') === 'V3',
    '「未标注」只显示 view_kind 为空的版本',
    j(filterByViewKind(rows, UNLABELED_VIEW).map((r) => r.bizId)))

  head('⑤ A/C/D：AssetPanel 静态接线')
  const panel = read('src/renderer/src/AssetPanel.tsx')
  ok(panel.includes('for (const a of visible)') && panel.includes('a.defaultVersion.relPath'),
    'A：缩略图预取按可见资产的 defaultVersion 加载（全部资产 tab 也有封面）')
  ok(!panel.includes('a.assetType === tab && a.defaultVersion'),
    'A：不再只加载 `assetType === tab` 那一类资产的默认图')
  ok(/activeDetail\?\.pendingResults \?\? \[\]/.test(panel),
    'A：缩略图仍覆盖当前资产待保存结果')
  ok(panel.includes('const registeredViews = useMemo(') && /registeredViews\.map/.test(panel),
    'C：中栏视图标签来自注册表全量（不只已有版本）')
  ok(panel.includes('UNLABELED_VIEW') && panel.includes("t('assets.viewKinds.unlabeled')")
    && tr('assets.viewKinds.unlabeled') === '未标注',
    'C：有「未标注」独立标签（空串不冒充默认视图）')
  ok(panel.includes('viewKindTagText(v.viewKind')
    && panel.includes("i18n.t('assets.viewKinds.unlabeled')"),
    'C：版本卡片用未标注标签显示 view_kind')
  ok(!panel.includes('if (!presentViewKinds.includes(viewFilter)) setViewFilter'),
    'C：选注册表里的空视图不会被 effect 自动弹回「全部」')
  ok(/if \(!viewTabKinds\.includes\(viewFilter\)\) setViewFilter/.test(panel),
    'C：只有不属于该资产类型的视图值才回落到「全部」')

  const batchStart = panel.indexOf('className="asset-batch-editor"')
  const batchEnd = panel.indexOf('asset-batch-refs', batchStart)
  const batchSelect = batchStart > -1 && batchEnd > batchStart
    ? panel.slice(batchStart, batchEnd)
    : ''
  ok(batchSelect.length > 0, 'D：找到批量生成工作区的「目标视图」选择块')
  ok(/viewsFor\(batchFocusKind\)\.map/.test(batchSelect),
    'D：选项来自该资产类型的注册表 viewsFor（不是已有版本列表）')
  ok(!/info\?\.views \?\? \[\]/.test(batchSelect),
    'D：不再用「已有版本」当选项集合（空数据也有完整选项）')
    ok(batchSelect.includes("t('assets.batch.defaultWithView', { view: viewKindText('', batchFocusKind) })")
      && tr('assets.batch.defaultWithView') === '默认（{{view}}）',
      'D：仍有「默认（该类型默认视图）」选项')
    const topStart = panel.indexOf('className="asset-batch-form"')
    const topEnd = panel.indexOf('asset-batch-workspace-body', topStart)
    const topViewSelect = topStart > -1 && topEnd > topStart ? panel.slice(topStart, topEnd) : ''
      ok(topViewSelect.includes('batchViewKinds.map((kind) =>') &&
        topViewSelect.includes('viewsFor(kind)') &&
        topViewSelect.includes("t('assets.batch.kindViewLabel', { type: typeLabel(kind) })") &&
        topViewSelect.includes("t('assets.batch.defaultByType')") &&
        !topViewSelect.includes('viewsFor(batchViewKind)') &&
        !topViewSelect.includes('disabled={!batchViewKind}') &&
        !topViewSelect.includes("viewsFor('character')"),
        'D：顶部按选中的资产类别逐类显示目标视图（角色/场景/道具），不再混用或禁用')
      ok(panel.includes('BATCH_KIND_ORDER.filter((kind) => selected.has(kind))') &&
        panel.includes('new Set(batchPickedAssets.map((a) => assetKindOf(a.assetType)))'),
        'D：只显示本次选中的资产类别，固定顺序角色 → 场景 → 道具')
      ok(!panel.includes("kind === 'character' ? batchView") &&
        panel.includes('assetKindOf(a.assetType) === kind') &&
        panel.includes('batchViews[batchAssetKey(a)] || batchKindViews[kind]') &&
        panel.includes('batchViews[batchFocusKey] ?? batchKindViews[batchFocusKind]'),
        'D：每类统一视图对同类资产批量生效，逐资产覆盖仍优先并可被统一选择清掉')
    ok(panel.includes("...(p.viewKind ? { viewKind: p.viewKind } : {})"),
      'B：资产页保存待保存结果时把 viewKind 传下去')

  // ================================================================
  head('⑥ 迁移 57：旧库（schema_version = 56）唯一映射回填，不唯一/无映射保持空')
  const legacyPath = join(MIG, 'legacy57.db')
  const legacy = buildOldDb(legacyPath, 56)
  openDbs.push(legacy)
  const T = Date.now()

  const insertFile = (biz, rel, sha) => legacy.prepare(
    `INSERT INTO doc_media_file(biz_id, rel_path, file_name, mime, size, sha256, source_type, created_at)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run(biz, rel, `${biz}.png`, 'image/png', 10, sha, 'generated', T)

  const insertJob = (biz, request) => {
    legacy.prepare(
      `INSERT INTO doc_job(biz_id, kind, status, phase, provider_id, model_id, request_json, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?)`,
    ).run(biz, 'image', 'succeeded', 'fetch', 'mock', 'mock-image-1', JSON.stringify(request), T, T)
    return Number(get(legacy, `SELECT id FROM doc_job WHERE biz_id = ?`, biz).id)
  }

  const insertResult = (biz, jobId, fileBizId) => legacy.prepare(
    `INSERT INTO doc_job_result(biz_id, job_id, media_type, local_path, media_file_biz_id, status, file_status, created_at)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run(biz, jobId, 'image', `media/images/${biz}.png`, fileBizId, 'downloaded', 'downloaded', T)

  const insertVersion = (biz, fileBizId, assetType, assetBizId, versionNo) => legacy.prepare(
    `INSERT INTO doc_media_version(
       biz_id, media_file_biz_id, asset_type, asset_biz_id, media_kind, view_kind,
       review_status, is_default, version_no, created_at)
     VALUES(?,?,?,?,?,?,?,?,?,?)`,
  ).run(biz, fileBizId, assetType, assetBizId, 'image', '', 'adopted', 1, versionNo, T)

  // a) 唯一映射（角色 turnaround）
  insertFile('IMG_A', 'media/images/IMG_A.png', 'sha-a')
  const jobA = insertJob('JOB_A', { assetType: 'character', assetBizId: 'CHAR_A', viewKind: 'turnaround' })
  insertResult('RES_A', jobA, 'IMG_A')
  insertVersion('MV_A', 'IMG_A', 'character', 'CHAR_A', 1)

  // b) 歧义：同一文件被两个任务以不同视图生成 → 保持空
  insertFile('IMG_B', 'media/images/IMG_B.png', 'sha-b')
  const jobB1 = insertJob('JOB_B1', { assetType: 'character', assetBizId: 'CHAR_B', viewKind: 'turnaround' })
  const jobB2 = insertJob('JOB_B2', { assetType: 'character', assetBizId: 'CHAR_B', viewKind: 'closeup' })
  insertResult('RES_B1', jobB1, 'IMG_B')
  insertResult('RES_B2', jobB2, 'IMG_B')
  insertVersion('MV_B', 'IMG_B', 'character', 'CHAR_B', 1)

  // c) 无映射：没有引用该文件的任务结果 → 保持空
  insertFile('IMG_C', 'media/images/IMG_C.png', 'sha-c')
  insertVersion('MV_C', 'IMG_C', 'character', 'CHAR_C', 1)

  // d) 注册表外：角色版本映射到只属于场景的 angle_1 → 保持空
  insertFile('IMG_D', 'media/images/IMG_D.png', 'sha-d')
  const jobD = insertJob('JOB_D', { assetType: 'character', assetBizId: 'CHAR_D', viewKind: 'angle_1' })
  insertResult('RES_D', jobD, 'IMG_D')
  insertVersion('MV_D', 'IMG_D', 'character', 'CHAR_D', 1)

  // e) 镜头图片没有视图维度 → 保持空
  insertFile('IMG_E', 'media/images/IMG_E.png', 'sha-e')
  const jobE = insertJob('JOB_E', { assetType: 'shot', assetBizId: 'SHOT_E', viewKind: 'portrait' })
  insertResult('RES_E', jobE, 'IMG_E')
  insertVersion('MV_E', 'IMG_E', 'shot', 'SHOT_E', 1)

  // f) 场景按自己的注册表回填 angle_3
  insertFile('IMG_F', 'media/images/IMG_F.png', 'sha-f')
  const jobF = insertJob('JOB_F', { assetType: 'scene', assetBizId: 'SCENE_F', viewKind: 'angle_3' })
  insertResult('RES_F', jobF, 'IMG_F')
  insertVersion('MV_F', 'IMG_F', 'scene', 'SCENE_F', 2)

  const beforeCount = Number(get(legacy, `SELECT COUNT(*) AS n FROM doc_media_version`).n)
  const beforeLogs = Number(get(legacy, `SELECT COUNT(*) AS n FROM change_log`).n)
  const result = migrate(legacy)
  ok(result.applied.includes(57), '迁移 57 已应用', j(result.applied.filter((v) => v >= 55)))
  ok(currentVersion(legacy) === TARGET_VERSION && TARGET_VERSION === 60,
    `schema_version = ${TARGET_VERSION}`, String(TARGET_VERSION))

  const viewOf = (biz) => get(legacy, `SELECT view_kind FROM doc_media_version WHERE biz_id = ?`, biz)?.view_kind
  ok(viewOf('MV_A') === 'turnaround', '唯一映射（角色）→ 回填 turnaround', String(viewOf('MV_A')))
  ok(viewOf('MV_F') === 'angle_3', '唯一映射（场景）→ 回填 angle_3', String(viewOf('MV_F')))
  ok(viewOf('MV_B') === '', '同一文件有两个不同视图 → 保持空（不猜）', String(viewOf('MV_B')))
  ok(viewOf('MV_C') === '', '没有任务结果映射 → 保持空', String(viewOf('MV_C')))
  ok(viewOf('MV_D') === '', '视图不属于该资产类型注册表 → 保持空', String(viewOf('MV_D')))
  ok(viewOf('MV_E') === '', '镜头图片没有视图维度 → 保持空', String(viewOf('MV_E')))

  const afterCount = Number(get(legacy, `SELECT COUNT(*) AS n FROM doc_media_version`).n)
  ok(afterCount === beforeCount, '迁移只回填、不删行（版本行数不变）', `${beforeCount} → ${afterCount}`)
  const kept = get(legacy, `SELECT review_status, is_default, version_no FROM doc_media_version WHERE biz_id = 'MV_A'`)
  ok(kept?.review_status === 'adopted' && Number(kept?.is_default) === 1 && Number(kept?.version_no) === 1,
    '回填不动 review_status / is_default / version_no（只改 view_kind）', j(kept))

  const logs = legacy.prepare(
    `SELECT entity_id, before_json, after_json, note FROM change_log
      WHERE op = 'media-version-view-kind-backfill' ORDER BY id`,
  ).all()
  ok(logs.length === 2, '每条回填写一条 change_log（2 行）', String(logs.length))
  ok(logs.every((l) => JSON.parse(l.before_json).view_kind === ''
    && ['turnaround', 'angle_3'].includes(JSON.parse(l.after_json).view_kind)),
    'change_log 记录 before(view_kind="") / after(回填值)',
    j(logs.map((l) => JSON.parse(l.after_json).view_kind)))
  ok(Number(get(legacy, `SELECT COUNT(*) AS n FROM change_log`).n) === beforeLogs + 2,
    '迁移只在回填时写日志（其它行不写）')

  // 空库 / 新库同样一次建到最新（迁移 57/58/59/60 对空数据是 no-op）
  const freshPath = join(MIG, 'fresh57.db')
  const fresh = new DatabaseSync(freshPath)
  openDbs.push(fresh)
  // 迁移 1 里有 PRAGMA journal_mode = WAL，不能在事务里改模式 —— 先开 WAL（与连接层一致）
  fresh.exec('PRAGMA journal_mode = WAL')
  fresh.exec('PRAGMA foreign_keys = ON')
  const freshResult = migrate(fresh)
  ok(currentVersion(fresh) === TARGET_VERSION && freshResult.applied.includes(57),
    '空库一次建到 60（迁移 57/58/59/60 对空数据 no-op）', String(currentVersion(fresh)))
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
} finally {
  closeAllSessions()
  for (const sqlite of openDbs) {
    try { sqlite.close() } catch { /* 已关 / 已失效 */ }
  }
  for (const d of [ROOT, DATA, MIG]) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
  }
  console.log('\n测试数据已删除')
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— 资产页默认图封面 / view_kind 回填 / 视图筛选 / 批量目标视图')
