#!/usr/bin/env node
/**
 * B 组 P2（UI-06 / UI-07）自检：B-07 ～ B-22。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/b07-b22-test.mjs
 *
 * 覆盖：
 *   UI-06  B-07 全部资产 tab / B-08 宽屏 4 列 / B-09 取消默认
 *          B-10 删图引用检查（任务/分镜）/ B-11 导入视图 / B-12 编辑结构化字段
 *          B-13 来源资料定位
 *   UI-07  B-14 标准/高级模式 / B-15 窄屏默认折叠 / B-16 能力参数
 *          B-17 参考图三来源 / B-18 文件名 / B-19 参考图用途 / B-20 查看详情
 *          B-21 模型五态 / B-22 外部工具名
 *
 * 临时数据只写工作区 `.cache/b07-b22-*`；不碰 app/.userdata、不碰 %APPDATA%。
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const DATA = join(process.cwd(), '.cache', `b07-b22-data-${STAMP}`)
const P = join(process.cwd(), '.cache', `b07-b22-proj-${STAMP}`)
const TMP = join(process.cwd(), '.cache', `b07-b22-tmp-${STAMP}`)
mkdirSync(DATA, { recursive: true })
mkdirSync(TMP, { recursive: true })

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
function writePng(name, marker) {
  const p = join(TMP, name)
  writeFileSync(p, Buffer.concat([PNG, Buffer.from(`-${marker}`)]))
  return p
}

const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'b07-b22-test', version: 'test', dataDir: DATA })
const { appApi, closeAllSessions, closeSession, sessionDb } = await import('../src/main/api/index.ts')
const { registerProvider, unregisterProvider } = await import('../src/main/providers/registry.ts')
const { pauseProvider } = await import('../src/main/settings/app-settings.ts')

// ---------------------------------------------------------------- 模型服务商记录
function providerRecord(id, name, patch = {}) {
  return {
    id,
    name,
    type: 'openai-compatible',
    baseUrl: 'https://example.invalid/v1',
    authType: 'none',
    credentialRef: `provider.${id}.apiKey`,
    defaultModelId: null,
    timeoutMs: 5000,
    createdAt: 1,
    updatedAt: 1,
    lastTest: null,
    ...patch,
  }
}
function modelRecord(providerId, modelId, patch = {}) {
  return {
    providerId,
    modelId,
    displayName: modelId,
    kind: 'image',
    capabilities: {},
    disabled: false,
    capabilitySource: 'adapter',
    capabilityVerified: true,
    verifiedAt: 1,
    note: '',
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  }
}
function lastTestOf(category, message) {
  return { ok: false, category, message, latencyMs: 0, at: 1 }
}

const B21_IDS = ['b21-ok', 'b21-nokey', 'b21-bad', 'b21-paused', 'b21-unknown', 'b21-disabled']
const B21_PROVIDERS = [
  providerRecord('b21-ok', '图片服务商（可用）'),
  providerRecord('b21-nokey', '图片服务商（缺 Key）', { authType: 'bearer' }),
  providerRecord('b21-bad', '图片服务商（配置错误）', { lastTest: lastTestOf('network', '连接超时') }),
  providerRecord('b21-paused', '图片服务商（暂停）'),
  providerRecord('b21-unknown', '图片服务商（能力未知）'),
  providerRecord('b21-disabled', '图片服务商（模型停用）'),
]
const B21_MODELS = [
  modelRecord('b21-ok', 'b21-ok-image'),
  modelRecord('b21-nokey', 'b21-nokey-image'),
  modelRecord('b21-bad', 'b21-bad-image'),
  modelRecord('b21-paused', 'b21-paused-image'),
  modelRecord('b21-unknown', 'b21-unknown-image', {
    capabilitySource: 'manual',
    capabilityVerified: false,
    verifiedAt: null,
  }),
  modelRecord('b21-disabled', 'b21-disabled-image', { disabled: true }),
]

function writeStatusStore() {
  writeFileSync(
    join(DATA, 'providers.json'),
    JSON.stringify(
      { version: 2, providers: B21_PROVIDERS, models: B21_MODELS, defaults: { image: null, video: null } },
      null,
      2,
    ),
    'utf8',
  )
}

// ---------------------------------------------------------------- 假图片适配器
function fakeImageAdapter(providerId, capPatch = {}) {
  const modelId = `${providerId}-image`
  return {
    providerId,
    getProviderInfo: () => ({
      providerId,
      name: providerId,
      protocol: 'mock',
      taskCapability: {
        asyncJob: true,
        query: true,
        cancel: false,
        idempotencyKey: false,
        queryByRequestId: false,
        resultRetentionMs: 0,
        costQuery: false,
      },
    }),
    getModelCapabilities: () => [{
      providerId,
      modelId,
      kind: 'image',
      textToImage: true,
      imageToImage: false,
      textToVideo: false,
      imageToVideo: false,
      multiReference: true,
      firstLastFrame: false,
      localEdit: false,
      inpaint: false,
      aspectRatios: ['1:1'],
      sizes: [],
      durationsSec: [],
      resolutions: [],
      candidateCount: 2,
      audio: false,
      costEstimate: false,
      ...capPatch,
    }],
    validateRequest: () => ({ ok: true }),
    submitJob: async () => ({ accepted: 'accepted', providerJobId: 'fake-1' }),
    queryJob: async () => ({ state: 'running', providerJobId: 'fake-1' }),
    cancelJob: async () => ({ cancelled: false }),
    fetchResult: async () => [],
    testConnection: async () => ({ ok: true }),
  }
}

for (const id of B21_IDS) registerProvider(fakeImageAdapter(id))
registerProvider(fakeImageAdapter('b16-img', {
  negativePrompt: true,
  qualityLevels: ['standard', 'high'],
  seed: true,
  styleStrength: true,
  referenceWeight: true,
  outputFormats: ['png', 'jpeg'],
  referencePurposes: ['appearance', 'style'],
  maxReferenceImages: 2,
}))
registerProvider(fakeImageAdapter('b17-img', { multiReference: false }))
writeStatusStore()
pauseProvider('b21-paused')

try {
  await appApi.project.create({ root: P, name: 'B07-B22 自检' })
  const db = sessionDb(P)
  const character = await appApi.asset.create({
    root: P, assetType: 'character', name: '林晚', description: '短发，深色外套',
  })
  const imported = await appApi.asset.importImages({
    root: P, assetType: 'character', assetBizId: character.bizId,
    files: [writePng('base.png', 'base')],
    viewKind: 'portrait',
  })
  ok(imported.imported === 1, '准备：导入一张资产图片', String(imported.imported))
  const versionOf = async () => (await appApi.asset.detail({
    root: P, assetType: 'character', assetBizId: character.bizId,
  })).versions[0]

  // ---------------------------------------------------------------- B-09 取消默认
  head('B-09 取消默认（显式入口 + 幂等）')
  const v1 = await versionOf()
  await appApi.asset.adopt({ root: P, versionBizId: v1.bizId })
  await appApi.asset.setDefault({ root: P, versionBizId: v1.bizId })
  const cleared = await appApi.asset.clearDefault({ root: P, versionBizId: v1.bizId })
  ok(cleared.changed === true && cleared.isDefault === false, '取消默认 changed=true', JSON.stringify(cleared))
  const clearedAgain = await appApi.asset.clearDefault({ root: P, versionBizId: v1.bizId })
  ok(clearedAgain.changed === false, '重复取消默认是幂等空操作（changed=false）')

  // ---------------------------------------------------------------- B-10 引用检查
  head('B-10 删资产图前检查任务 / 分镜引用')
  // 场景 1：任务快照里固定了这张图（request_json 引用版本 ID）
  const now = Date.now()
  db.prepare(
    `INSERT INTO doc_job(biz_id, kind, status, phase, provider_id, model_id, request_json, created_at, updated_at)
     VALUES(?,?,?,?,?,?,?,?,?)`,
  ).run(
    'JOB_B10_SNAPSHOT', 'video', 'succeeded', 'fetch', 'mock', 'mock-video-1',
    JSON.stringify({ assetImageVersionIds: [v1.bizId], note: '视频任务用这张图作输入' }),
    now, now,
  )
  const refused = await expectError(() =>
    appApi.asset.reject({ root: P, versionBizId: v1.bizId }))
  ok(refused?.code === 'versionReferenced', '被任务快照引用 → 拒绝删除（versionReferenced）', String(refused?.code))
  ok(/任务 1 个/.test(refused?.message ?? ''), '错误信息说明被任务引用', refused?.message)
  const stillThere = await versionOf()
  ok(stillThere.bizId === v1.bizId, '拒绝后图片仍在（没有写库）')

  // 场景 2：doc_media_usage target_type='job'（视频生成输入图）
  db.prepare(
    `INSERT INTO doc_media_usage(media_version_biz_id, target_type, target_biz_id, created_at)
     VALUES(?,?,?,?)`,
  ).run(v1.bizId, 'job', 'JOB_B10_SNAPSHOT', now)
  const refused2 = await expectError(() =>
    appApi.asset.reject({ root: P, versionBizId: v1.bizId }))
  ok(refused2?.code === 'versionReferenced', '被视频任务使用关系引用 → 仍拒绝', String(refused2?.code))

  const forced = await appApi.asset.reject({
    root: P, versionBizId: v1.bizId, confirmReferenced: true,
  })
  ok(forced.reviewStatus === 'deleted', '用户显式确认后执行逻辑删除', forced.reviewStatus)
  ok(Number(db.prepare(
    `SELECT deleted_at FROM doc_media_version WHERE biz_id = ?`,
  ).get(v1.bizId)?.deleted_at) > 0, '删除是逻辑删除（deleted_at 有值）')

  // ---------------------------------------------------------------- B-11 导入视图
  head('B-11 导入可选视图/用途（B-01 已做，复核）')
  const imported2 = await appApi.asset.importImages({
    root: P, assetType: 'character', assetBizId: character.bizId,
    files: [writePng('view.png', 'view')],
    viewKind: 'turnaround',
  })
  ok(imported2.imported === 1, '再次导入 1 张', String(imported2.imported))
  const viewRows = (await appApi.asset.detail({
    root: P, assetType: 'character', assetBizId: character.bizId,
  })).versions
  const vView = viewRows.find((v) => v.reviewStatus === 'candidate')
  ok(vView?.viewKind === 'turnaround', '导入时指定的 viewKind 已落库', String(vView?.viewKind))

  // ---------------------------------------------------------------- B-12 编辑字段
  head('B-12 编辑弹窗覆盖 appearance / clothing / visual_prompt 等字段')
  const updated = await appApi.docEdit.update({
    root: P,
    category: 'character',
    bizId: character.bizId,
    fields: {
      name: '林晚',
      appearance: '短发，左眼下有泪痣',
      clothing: '深色风衣，白色衬衫',
      visual_prompt: '电影感定妆照，冷色调',
      background: '现代都市',
    },
    expectedUpdatedAt: (await appApi.asset.detail({
      root: P, assetType: 'character', assetBizId: character.bizId,
    })).updatedAt,
  })
  ok(updated.updated === true, 'doc.update 保存成功')
  const afterEdit = await appApi.asset.detail({
    root: P, assetType: 'character', assetBizId: character.bizId,
  })
  ok(afterEdit.fields.appearance === '短发，左眼下有泪痣', 'appearance 可编辑')
  ok(afterEdit.fields.clothing === '深色风衣，白色衬衫', 'clothing 可编辑')
  ok(afterEdit.fields.visual_prompt === '电影感定妆照，冷色调', 'visual_prompt 可编辑')

  // ---------------------------------------------------------------- B-16 能力参数
  head('B-16 负面词 / 质量 / 种子只按能力显示与接受，并写进任务快照')
  const libImported = await appApi.mediaLibrary.importFiles({
    projectPath: P,
    files: [writePng('lib-ref.png', 'libref')],
  })
  const libFileId = libImported.files[0]?.bizId
  ok(!!libFileId, '准备：素材库导入一张参考图', String(libFileId))

  const gen = await appApi.assetGen.generateImage({
    root: P,
    assetType: 'character',
    assetBizId: character.bizId,
    prompt: 'B-16 参数快照',
    providerId: 'b16-img',
    modelId: 'b16-img-image',
    aspectRatio: '1:1',
    n: 1,
    negativePrompt: '不要文字，不要水印',
    quality: 'high',
    seed: 12345,
    styleStrength: 0.6,
    referenceWeight: 0.8,
    outputFormat: 'png',
    referenceImages: [
      { versionBizId: vView.bizId, purpose: 'appearance' },
      { mediaFileBizId: libFileId, purpose: 'style' },
    ],
  })
  const req = JSON.parse(String(db.prepare(
    `SELECT request_json FROM doc_job WHERE biz_id = ?`,
  ).get(gen.jobBizId)?.request_json ?? '{}'))
  ok(req.negativePrompt === '不要文字，不要水印', '负面词写进任务快照')
  ok(req.quality === 'high', '质量等级写进任务快照')
  ok(req.seed === 12345, '随机种子写进任务快照')
  ok(req.styleStrength === 0.6 && req.referenceWeight === 0.8, '风格强度 / 参考图权重写进快照')
  ok(req.outputFormat === 'png', '输出格式写进任务快照')
  ok(Array.isArray(req.referenceImages) && req.referenceImages.length === 2,
    '两张参考图都写进快照', String(req.referenceImages?.length))
  ok(req.referenceImages[0].purpose === 'appearance'
    && req.referenceImages[1].purpose === 'style', '参考图用途随快照记录')
  ok(req.referenceImages[0].bizId === vView.bizId
    && req.referenceImages[0].source === 'version', '资产已有图记 bizId + source=version')
  ok(req.referenceImages[1].mediaFileBizId === libFileId
    && req.referenceImages[1].source === 'file', '素材库图片记 mediaFileBizId + source=file')
  ok(!!req.referenceImages[1].fileName && !!req.referenceImages[1].relPath,
    '参考图快照带文件名与路径（B-18）')

  const jobCountNow = Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_job`).get().n)
  const noNeg = await expectError(() => appApi.assetGen.generateImage({
    root: P, assetType: 'character', assetBizId: character.bizId,
    prompt: '未登记负面词', providerId: 'b17-img', modelId: 'b17-img-image',
    negativePrompt: '不要文字',
  }))
  ok(noNeg?.code === 'badNegativePrompt', '未登记负面词 → 明确拒绝', String(noNeg?.code))
  const tooMany = await expectError(() => appApi.assetGen.generateImage({
    root: P, assetType: 'character', assetBizId: character.bizId,
    prompt: '超过参考图上限', providerId: 'b16-img', modelId: 'b16-img-image',
    referenceImages: [
      { versionBizId: vView.bizId }, { versionBizId: vView.bizId }, { versionBizId: vView.bizId },
    ],
  }))
  ok(tooMany?.code === 'tooManyReferences', '参考图超过模型上限 → tooManyReferences', String(tooMany?.code))
  const badPurpose = await expectError(() => appApi.assetGen.generateImage({
    root: P, assetType: 'character', assetBizId: character.bizId,
    prompt: '未登记用途', providerId: 'b16-img', modelId: 'b16-img-image',
    referenceImages: [{ versionBizId: vView.bizId, purpose: 'composition' }],
  }))
  ok(badPurpose?.code === 'badReferencePurpose', '未登记的参考图用途 → 明确拒绝', String(badPurpose?.code))
  ok(Number(db.prepare(`SELECT COUNT(*) AS n FROM doc_job`).get().n) === jobCountNow,
    '以上拒绝都没有建任务')

  // 模型未登记用途时不拒绝，按普通参考传入（UI-07 §9.5）：mock 未登记 referencePurposes
  const mockGen = await appApi.assetGen.generateImage({
    root: P, assetType: 'character', assetBizId: character.bizId,
    prompt: '未登记用途只作普通参考', providerId: 'mock', modelId: 'mock-image-1',
    aspectRatio: '1:1',
    referenceImages: [{ versionBizId: vView.bizId, purpose: 'style' }],
  })
  const mockReq = JSON.parse(String(db.prepare(
    `SELECT request_json FROM doc_job WHERE biz_id = ?`,
  ).get(mockGen.jobBizId)?.request_json ?? '{}'))
  ok(mockReq.referenceImages?.[0]?.purpose === undefined,
    '模型不支持用途区分时快照不写 purpose（只作普通参考）')

  // ---------------------------------------------------------------- B-17/18/19 静态
  head('B-17 / B-18 / B-19 参考图三来源、文件名、用途（静态接线）')
  const read = (rel) => readFileSync(join(process.cwd(), rel), 'utf8')
  /** 产品中文文案已迁入语言包；源码只检查 i18n key，中文值单独核对。 */
  const zhCN = JSON.parse(read('src/shared/i18n/locales/zh-CN.json'))
  const tr = (key) => key.split('.').reduce((obj, part) => (obj == null ? undefined : obj[part]), zhCN)
  const genSrc = read('src/renderer/src/AssetGenPage.tsx')
  ok(genSrc.includes("t('assetGen.actions.pickFromLibrary')")
    && genSrc.includes("t('assetGen.actions.localImportAsRef')")
    && tr('assetGen.actions.pickFromLibrary') === '从素材库选择'
    && tr('assetGen.actions.localImportAsRef') === '本地导入为参考',
    'UI-07 参考图有「从素材库选择 / 本地导入为参考」入口')
  ok(/mediaFileBizId/.test(genSrc) && /versionBizId/.test(genSrc),
    'UI-07 参考图同时支持 versionBizId / mediaFileBizId')
  ok(/r\.fileName/.test(genSrc) && /ag-ref-file/.test(genSrc),
    '参考图列表显示文件名（B-18）')
    ok(/REF_PURPOSE_KEY/.test(genSrc) && /supportsRefPurposes/.test(genSrc),
      '参考图用途可选；不支持时禁用（B-19）')
  ok(/maxReferenceImages/.test(genSrc), '参考图数量受模型能力限制')

  // ---------------------------------------------------------------- B-21 模型五态
  head('B-21 图片模型五态 + 未配置占位')
  const models = await appApi.assetGen.models()
  const stateOf = (id) => models.find((m) => m.providerId === id)
  const label = (id) => `${stateOf(id)?.status ?? '(缺)'}${stateOf(id)?.reason ? '｜' + stateOf(id).reason : ''}`
  ok(stateOf('b21-ok')?.status === 'available', '可用 → available', label('b21-ok'))
  ok(stateOf('b21-nokey')?.status === 'notConfigured', '未配置 API → notConfigured', label('b21-nokey'))
  ok(stateOf('b21-bad')?.status === 'configError', '配置错误 → configError', label('b21-bad'))
  ok(stateOf('b21-paused')?.status === 'unavailable', '暂不可用 → unavailable', label('b21-paused'))
  ok(stateOf('b21-unknown')?.status === 'capabilityUnknown', '能力未知 → capabilityUnknown', label('b21-unknown'))
  ok(stateOf('b21-disabled')?.status === 'unavailable', '模型停用 → unavailable', label('b21-disabled'))
  const statuses = new Set(models.map((m) => m.status))
  ok(['available', 'notConfigured', 'configError', 'unavailable', 'capabilityUnknown']
    .every((s) => statuses.has(s)), '五种状态都出现在模型清单里', [...statuses].join('/'))
  ok(models.every((m) => (m.status === 'available' ? m.reason === null : !!m.reason)),
    '每个非 available 模型都带原因（界面据此说明并给设置入口）')
  const b16Option = stateOf('b16-img')
  ok(b16Option?.supportsNegativePrompt === true
    && b16Option?.qualityLevels.join('/') === 'standard/high'
    && b16Option?.supportsSeed === true
    && b16Option?.referencePurposes.join('/') === 'appearance/style'
    && b16Option?.maxReferenceImages === 2,
    'ImageModelOption 暴露能力字段（B-16/B-19）', JSON.stringify({
    negative: b16Option?.supportsNegativePrompt,
    quality: b16Option?.qualityLevels,
    refs: b16Option?.maxReferenceImages,
  }))

  // 没有任何图片模型 → 单条 notConfigured 占位
  for (const id of ['mock', ...B21_IDS, 'b16-img', 'b17-img']) unregisterProvider(id)
  writeFileSync(
    join(DATA, 'providers.json'),
    JSON.stringify({ version: 2, providers: [], models: [], defaults: { image: null, video: null } }, null, 2),
    'utf8',
  )
  const emptyModels = await appApi.assetGen.models()
  ok(emptyModels.length === 1, '没有图片模型时只给一条占位', String(emptyModels.length))
  ok(emptyModels[0]?.status === 'notConfigured', '占位状态 = notConfigured', emptyModels[0]?.status)
  ok(emptyModels[0]?.modelId === '' && !!emptyModels[0]?.reason, '占位不编造模型名，且带原因')

  // ---------------------------------------------------------------- B-22 外部工具名
  head('B-22 外部工具名可记录（导入来源）')
  const toolImport = await appApi.asset.importImages({
    root: P, assetType: 'scene', assetBizId: (await appApi.asset.create({
      root: P, assetType: 'scene', name: '雨夜街头',
    })).bizId,
    files: [writePng('tool.png', 'tool')],
    sourceTool: 'Midjourney',
  })
  ok(toolImport.imported === 1, '带工具名导入成功', String(toolImport.imported))
  const sceneAsset = (await appApi.asset.list({ root: P })).find((a) => a.name === '雨夜街头')
  const sceneDetail = await appApi.asset.detail({
    root: P, assetType: 'scene', assetBizId: sceneAsset.assetBizId,
  })
  ok(sceneDetail.versions[0]?.sourceTool === 'Midjourney', '版本行返回 sourceTool', String(sceneDetail.versions[0]?.sourceTool))
  ok(String(db.prepare(
    `SELECT source_tool FROM doc_media_file WHERE biz_id = ?`,
  ).get(sceneDetail.versions[0].mediaFileBizId)?.source_tool ?? '') === 'Midjourney',
  'doc_media_file.source_tool 已落库')
  ok(genSrc.includes("t('assetGen.externalImport.toolLabel')")
    && tr('assetGen.externalImport.toolLabel') === '外部工具名称（可选）'
    && /sourceTool/.test(genSrc),
    'UI-07 导入弹窗有外部工具名输入并提交 sourceTool')

  // ---------------------------------------------------------------- 静态接线（UI）
  head('B-07 / B-08 / B-13 / B-14 / B-15 / B-20 静态接线')
  const panelSrc = read('src/renderer/src/AssetPanel.tsx')
  const shellSrc = read('src/renderer/src/Shell.tsx')
  const docSrc = read('src/renderer/src/DocPanel.tsx')
  ok(panelSrc.includes("{ type: 'all', labelKey: 'assets.tabs.all' }")
    && tr('assets.tabs.all') === '全部资产',
    'B-07 类型切换含「全部资产」tab')
  ok(/window\.innerWidth >= 1600 \? 4 : 3/.test(panelSrc), 'B-08 宽屏按宽度自适应到 4 列')
    ok(panelSrc.includes("t('assets.image.clearDefault')")
      && tr('assets.image.clearDefault') === '取消默认' && /doClearDefault/.test(panelSrc),
      'B-09 图片卡有「取消默认」显式入口')
    const inlineActionsStart = panelSrc.indexOf('className="asset-img-actions"')
    const inlineActionsEnd = panelSrc.indexOf('className="asset-more"', inlineActionsStart)
    const inlineActions = inlineActionsStart >= 0 && inlineActionsEnd > inlineActionsStart
      ? panelSrc.slice(inlineActionsStart, inlineActionsEnd)
      : ''
    ok([
      ['assets.image.adopt', '确认采用'],
      ['assets.image.setDefault', '设为当前默认'],
      ['assets.image.clearDefault', '取消默认'],
      ['assets.image.delete', '删除图片'],
    ].every(([key, label]) => inlineActions.includes(`t('${key}')`) && tr(key) === label),
      '图片版本四个常用操作直接排在视图标签同行的 asset-img-actions 内')
  ok(/onOpenDocs\(\{/.test(panelSrc) && /category: selected\.assetType/.test(panelSrc)
    && /bizId: selected\.assetBizId/.test(panelSrc),
  'B-13 来源资料跳转带 category + bizId')
  ok(/focus\.bizId/.test(docSrc) && /setSelected\(\{ id: focus\.bizId/.test(docSrc),
    'B-13 资料管理按 bizId 定位到该条记录')
  ok(genSrc.includes("setMode('standard')") && genSrc.includes("setMode('advanced')")
    && /mode === 'advanced'/.test(genSrc),
  'B-14 标准 / 高级模式互斥切换生效')
  ok(/readBool\('wb\.ui07\.leftOpen', window\.innerWidth >= 1360\)/.test(genSrc)
    && /readBool\('wb\.ui07\.rightOpen', window\.innerWidth >= 1360\)/.test(genSrc),
  'B-15 窄屏（<1360）两侧面板默认折叠')
  ok(genSrc.includes("t('assetGen.actions.viewDetails')")
    && tr('assetGen.actions.viewDetails') === '查看详情' && /onOpenTask/.test(genSrc),
    'B-20 任务卡 / 历史有「查看详情」入口')
  ok(/onOpenTask/.test(panelSrc) && /onOpenTask=\{\(jobBizId\)/.test(shellSrc),
    'B-20 Shell 把「查看详情」接到任务中心定位')
  ok(/MODEL_STATUS_KEY/.test(genSrc) && /capabilityUnknown/.test(genSrc)
    && /t\(MODEL_STATUS_KEY\[m\.status\]\)/.test(genSrc)
    && /m\.reason \?\? t\('assetGen\.right\.currentlyUnavailable'\)/.test(genSrc)
    && ['available', 'notConfigured', 'configError', 'unavailable', 'capabilityUnknown']
      .every((status) => genSrc.includes(`assetGen.modelStatus.${status}`)),
  'B-21 界面显示模型五态与原因')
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
console.log('✅ PASS —— B 组 P2（UI-06 / UI-07）全部接线与领域规则')
