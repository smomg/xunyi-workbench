#!/usr/bin/env node
/**
 * 提示词比例自动选择：资产单张 / 资产批量 / 分镜首帧单张 / 分镜首帧批量 / 视频。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/prompt-aspect-ratio-test.mjs
 *
 * 口径：
 *   - 提示词里出现模型支持的比例（如「16:9 横屏」）→ 自动选择该比例；
 *   - 多个比例按出现顺序取第一个受支持的；
 *   - 模型不支持或提示词里没有比例 → 回退模型默认 / 用户显式参数；
 *   - 用户显式 aspectRatio 永远优先于提示词；显式 size 仍然优先于自动比例映射的尺寸。
 *
 * 后端链路用内置 mock 模型调用应用层（不联网）；测试数据只写 app/.cache/prompt-aspect-ratio-*，跑完删除。
 */
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  extractAspectRatios,
  inferAspectRatioFromText,
  sizeForAspectRatio,
} from '../src/shared/aspect-ratio.ts'
import { createProject } from '../src/main/project/create.ts'
import { appApi, closeAllSessions } from '../src/main/api/index.ts'
import { stopAllJobLoops } from '../src/main/jobs/loop.ts'
import { MOCK_IMAGE_MODEL, MOCK_PROVIDER_ID, MOCK_VIDEO_MODEL } from '../src/main/providers/mock.ts'
import { resolveTarget as resolveShotTarget } from '../src/main/workbench/generate.ts'
import { resolveVideoTarget } from '../src/main/workbench/video.ts'

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(APP, rel), 'utf8')
const zh = JSON.parse(read('src/shared/i18n/locales/zh-CN.json'))
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const ROOT = join(APP, '.cache', `prompt-aspect-ratio-${STAMP}`)

let pass = 0
const fails = []
function ok(cond, name, detail = '') {
  if (cond) { pass += 1; console.log(`  ✅ ${name}${detail ? '　' + detail : ''}`) }
  else { fails.push(name); console.log(`  ❌ ${name}${detail ? '　' + detail : ''}`) }
}
function head(text) { console.log(`\n${text}`) }
async function expectError(fn) {
  try { await fn(); return null } catch (e) { return e }
}

head('① 纯文本识别')
ok(JSON.stringify(extractAspectRatios('三维动画 · 16:9 横屏；9:16 秒拍；16：9 复用'))
  === JSON.stringify(['16:9', '9:16']),
  '按出现顺序提取并去重（兼容全角冒号）')
ok(JSON.stringify(extractAspectRatios('画面 2.35 : 1 电影宽银幕')) === JSON.stringify(['2.35:1']),
  '支持小数比例和冒号两边空白')
ok(JSON.stringify(extractAspectRatios('这里没有画面比例')) === '[]', '没有比例时返回空数组')
ok(inferAspectRatioFromText('先写 4:3，后写 16:9 横屏', ['16:9', '9:16']) === '16:9',
  '提示词第一个比例模型不支持时，继续找后面受支持的比例')
ok(inferAspectRatioFromText('先写 4:3，后写 16:9') === '4:3',
  '没有传模型支持列表时取第一个')
ok(inferAspectRatioFromText('16:9 横屏', []) === null,
  '模型未登记任何比例时返回 null（不能变成不筛选）')
ok(inferAspectRatioFromText('这里没有比例', ['16:9']) === null, '没有可识别比例时返回 null')
ok(sizeForAspectRatio(['1024x1024', '1424x800', '800x1424'], '16:9') === '1424x800',
  '16:9 映射到实际尺寸 1424x800（允许常见比例的像素误差）')
ok(sizeForAspectRatio(['1024x1024', '1424x800', '800x1424'], '9:16') === '800x1424',
  '9:16 映射到 800x1424')
ok(sizeForAspectRatio(['1568x672'], '21:9') === '1568x672', '21:9 映射到 1568x672')
ok(sizeForAspectRatio(['1280x720'], '9:16') === null, '没有同比例尺寸时返回 null')

head('② 分镜首帧目标解析（逐镜 / 批量共用）')
const t169 = resolveShotTarget({
  providerId: MOCK_PROVIDER_ID, modelId: MOCK_IMAGE_MODEL, prompt: '三维动画 · 16:9 横屏', n: 1,
})
ok(t169.aspectRatio === '16:9' && t169.size === '1280x720',
  '提示词 16:9 自动选比例并映射尺寸', `${t169.aspectRatio} / ${t169.size}`)
const tPlain = resolveShotTarget({
  providerId: MOCK_PROVIDER_ID, modelId: MOCK_IMAGE_MODEL, prompt: '没有写画面比例', n: 1,
})
ok(tPlain.aspectRatio === null && tPlain.size === '1024x1024',
  '没有比例时仍走模型默认尺寸', `${tPlain.aspectRatio} / ${tPlain.size}`)
const tUnsupported = resolveShotTarget({
  providerId: MOCK_PROVIDER_ID, modelId: MOCK_IMAGE_MODEL, prompt: '4:3 横屏', n: 1,
})
ok(tUnsupported.aspectRatio === null && tUnsupported.size === '1024x1024',
  '模型不支持的提示词比例不生效，回退默认', `${tUnsupported.aspectRatio} / ${tUnsupported.size}`)
const tExplicit = resolveShotTarget({
  providerId: MOCK_PROVIDER_ID, modelId: MOCK_IMAGE_MODEL,
  prompt: '16:9 横屏', aspectRatio: '9:16', n: 1,
})
ok(tExplicit.aspectRatio === '9:16' && tExplicit.size === '',
  '显式比例优先于提示词；没有同比例尺寸时交给适配器按比例处理', `${tExplicit.aspectRatio} / ${tExplicit.size || '(空)'}`)
const tSize = resolveShotTarget({
  providerId: MOCK_PROVIDER_ID, modelId: MOCK_IMAGE_MODEL,
  prompt: '16:9 横屏', size: '1024x1024', n: 1,
})
ok(tSize.aspectRatio === '16:9' && tSize.size === '1024x1024',
  '显式尺寸仍优先于比例映射尺寸', `${tSize.aspectRatio} / ${tSize.size}`)
const badAspect = await expectError(async () => resolveShotTarget({
  providerId: MOCK_PROVIDER_ID, modelId: MOCK_IMAGE_MODEL, aspectRatio: '4:3', n: 1,
}))
ok(badAspect?.code === 'badAspect', '显式传入模型未登记的比例时明确拒绝', badAspect?.code)

head('③ 视频目标解析')
ok(resolveVideoTarget({
  providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL, prompt: '竖屏 9:16 快节奏',
}).aspectRatio === '9:16', '视频提示词 9:16 自动选 9:16')
ok(resolveVideoTarget({
  providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL, prompt: '横屏 16:9 远景',
}).aspectRatio === '16:9', '视频提示词 16:9 自动选 16:9')
ok(resolveVideoTarget({
  providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL, prompt: '没有比例',
}).aspectRatio === '16:9', '视频没有比例时回退模型默认（16:9）')
ok(resolveVideoTarget({
  providerId: MOCK_PROVIDER_ID, modelId: MOCK_VIDEO_MODEL, prompt: '9:16 竖屏', aspectRatio: '16:9',
}).aspectRatio === '16:9', '视频显式比例优先于提示词')

head('④ 后端真实链路（mock 模型，不联网）')
try {
  mkdirSync(ROOT, { recursive: true })
  createProject({ root: ROOT, name: '提示词比例自动选择自检' })

  const asset = await appApi.asset.create({ root: ROOT, assetType: 'prop', name: '比例测试道具' })
  const assetGen = await appApi.assetGen.generateImage({
    root: ROOT,
    assetType: 'prop',
    assetBizId: asset.bizId,
    prompt: '三维动画 · 16:9 横屏 · 桌面上的道具',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
  })
  const assetJob = await appApi.jobs.get({ root: ROOT, jobBizId: assetGen.jobBizId })
  ok(assetJob.request?.aspectRatio === '16:9' && assetJob.request?.size === '1280x720',
    '资产单张：提示词 16:9 写入任务快照（比例 + 映射尺寸）',
    `${assetJob.request?.aspectRatio} / ${assetJob.request?.size}`)

  const assetWide = await appApi.asset.create({ root: ROOT, assetType: 'prop', name: '宽幅道具' })
  const assetTall = await appApi.asset.create({ root: ROOT, assetType: 'prop', name: '竖幅道具' })
  const assetBatch = await appApi.assetGen.generateBatch({
    root: ROOT,
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    items: [
      { assetType: 'prop', assetBizId: assetWide.bizId, prompt: '道具 A · 16:9 横屏' },
      { assetType: 'prop', assetBizId: assetTall.bizId, prompt: '道具 B · 9:16 竖屏' },
    ],
  })
  const batchJobs = await Promise.all(
    assetBatch.jobs.map((x) => appApi.jobs.get({ root: ROOT, jobBizId: x.jobBizId })),
  )
  const wideJob = batchJobs.find((j) => j.request?.prompt?.includes('道具 A'))
  const tallJob = batchJobs.find((j) => j.request?.prompt?.includes('道具 B'))
  ok(wideJob?.request?.aspectRatio === '16:9' && wideJob?.request?.size === '1280x720',
    '资产批量：每个资产按自己的提示词识别 16:9', `${wideJob?.request?.aspectRatio} / ${wideJob?.request?.size}`)
  ok(tallJob?.request?.aspectRatio === '9:16' && tallJob?.request?.size === undefined,
    '资产批量：另一个资产按自己的提示词识别 9:16（没有同比例尺寸则不硬塞尺寸）',
    `${tallJob?.request?.aspectRatio} / ${tallJob?.request?.size ?? '(未传)'}`)

  const ep = await appApi.workbench.createEpisode({ root: ROOT, title: '第一集' })
  const scene = await appApi.workbench.createScene({
    root: ROOT, episodeBizId: ep.episodeBizId, name: '测试场次',
  })
  const shot1 = await appApi.workbench.createShot({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: scene.sceneOccurrenceBizId, duration: 3,
  })
  const shot2 = await appApi.workbench.createShot({
    root: ROOT, episodeBizId: ep.episodeBizId, sceneOccurrenceBizId: scene.sceneOccurrenceBizId, duration: 4,
  })

  const shotGen = await appApi.workbench.generateImage({
    root: ROOT,
    shotBizId: shot1.shotBizId,
    prompt: '三维动画 · 16:9 横屏 · 全景',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    n: 1,
  })
  const shotJob = await appApi.jobs.get({ root: ROOT, jobBizId: shotGen.jobBizId })
  ok(shotJob.request?.aspectRatio === '16:9' && shotJob.request?.size === '1280x720',
    '分镜首帧单张：提示词 16:9 写入任务快照',
    `${shotJob.request?.aspectRatio} / ${shotJob.request?.size}`)

  const plainGen = await appApi.workbench.generateImage({
    root: ROOT,
    shotBizId: shot1.shotBizId,
    prompt: '没有画面比例描述的普通提示词',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    n: 1,
  })
  const plainJob = await appApi.jobs.get({ root: ROOT, jobBizId: plainGen.jobBizId })
  ok(plainJob.request?.aspectRatio === undefined && plainJob.request?.size === '1024x1024',
    '分镜首帧：提示词没有比例时请求快照保持原样（不新增 aspectRatio）',
    `${plainJob.request?.aspectRatio ?? '(无)'} / ${plainJob.request?.size}`)

  const sizedGen = await appApi.workbench.generateImage({
    root: ROOT,
    shotBizId: shot1.shotBizId,
    prompt: '16:9 横屏',
    size: '1024x1024',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    n: 1,
  })
  const sizedJob = await appApi.jobs.get({ root: ROOT, jobBizId: sizedGen.jobBizId })
  ok(sizedJob.request?.size === '1024x1024' && sizedJob.request?.aspectRatio === '16:9',
    '分镜首帧：显式 1024x1024 尺寸仍原样保留')

  const rejectedGen = await expectError(() => appApi.workbench.generateImage({
    root: ROOT,
    shotBizId: shot1.shotBizId,
    prompt: '16:9 横屏',
    aspectRatio: '4:3',
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    n: 1,
  }))
  ok(rejectedGen?.code === 'badAspect', '分镜首帧：显式传入不支持的比例被拒绝', rejectedGen?.code)

  const shotBatch = await appApi.jobs.batchCreate({
    root: ROOT,
    kind: 'image',
    shotBizIds: [shot1.shotBizId, shot2.shotBizId],
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    n: 1,
    shotConfigs: {
      [shot1.shotBizId]: { prompt: '批量第一镜 · 16:9 横屏' },
      [shot2.shotBizId]: { prompt: '批量第二镜 · 9:16 竖屏' },
    },
  })
  const shotBatchJobs = await Promise.all(
    shotBatch.jobs.map((x) => appApi.jobs.get({ root: ROOT, jobBizId: x.bizId })),
  )
  const sb1 = shotBatchJobs.find((j) => j.request?.prompt?.includes('第一镜'))
  const sb2 = shotBatchJobs.find((j) => j.request?.prompt?.includes('第二镜'))
  ok(sb1?.request?.aspectRatio === '16:9' && sb1?.request?.size === '1280x720',
    '分镜首帧批量：第一镜按提示词识别 16:9',
    `${sb1?.request?.aspectRatio} / ${sb1?.request?.size}`)
  ok(sb2?.request?.aspectRatio === '9:16' && sb2?.request?.size === undefined,
    '分镜首帧批量：第二镜按提示词识别 9:16', `${sb2?.request?.aspectRatio} / ${sb2?.request?.size ?? '(未传)'}`)

  const manualBatch = await appApi.jobs.batchCreate({
    root: ROOT,
    kind: 'image',
    shotBizIds: [shot1.shotBizId],
    providerId: MOCK_PROVIDER_ID,
    modelId: MOCK_IMAGE_MODEL,
    n: 1,
    aspectRatio: '1:1',
    shotConfigs: { [shot1.shotBizId]: { prompt: '显式比例覆盖 · 16:9 横屏' } },
  })
  const manualJob = await appApi.jobs.get({ root: ROOT, jobBizId: manualBatch.jobs[0].bizId })
  ok(manualJob.request?.aspectRatio === '1:1' && manualJob.request?.size === '1024x1024',
    '分镜首帧批量：显式 1:1 覆盖提示词里的 16:9',
    `${manualJob.request?.aspectRatio} / ${manualJob.request?.size}`)
} finally {
  stopAllJobLoops()
  closeAllSessions()
  try { rmSync(ROOT, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
}

head('⑤ 静态接线（界面与后端）')
const helper = read('src/shared/aspect-ratio.ts')
ok(helper.includes('export function inferAspectRatioFromText') && helper.includes('export function sizeForAspectRatio'),
  '共享 helper 提供提示词比例识别与尺寸映射')
const assetGen = read('src/main/workbench/asset-gen.ts')
ok(assetGen.includes('inferAspectRatioFromText') && assetGen.includes('requestedAspect')
  && assetGen.includes('inferredAspect'), '资产单张 / 批量后端接入提示词比例')
const videoGen = read('src/main/workbench/video-gen.ts')
ok(videoGen.includes('inferAspectRatioFromText(prompt, cap.aspectRatios)'), '视频单条后端接入提示词比例')
const videoTarget = read('src/main/workbench/video.ts')
ok(videoTarget.includes('prompt?: string') && videoTarget.includes('inferAspectRatioFromText(req.prompt'),
  '视频目标解析支持提示词比例')
const batch = read('src/main/workbench/batch.ts')
ok(/inferAspectRatioFromText\(prompt, cap\.aspectRatios\)/.test(batch) || batch.includes('resolveVideoTarget({'),
  '批量视频按最终提示词重新解析目标')
ok(batch.includes('aspectRatio: cfg?.aspectRatio ?? req.aspectRatio') && batch.includes('prompt,'),
  '批量首帧每个镜头按最终提示词解析目标')
const jobsApi = read('src/main/api/jobs.ts')
ok(jobsApi.includes('aspectRatio: req.aspectRatio') && jobsApi.includes('batchGenerateImages'),
  '批量任务 API 透传显式比例')
const shotModal = read('src/renderer/src/ShotGenModal.tsx')
ok(shotModal.includes("useState('')") && shotModal.includes("t('shotGen.options.autoAspect')")
  && zh.shotGen.options.autoAspect === '自动（按提示词比例）'
  && shotModal.includes('aspectRatio}'), '首帧生成弹窗：比例可自动/手选，尺寸默认留空')
const assetModal = read('src/renderer/src/AssetGenModal.tsx')
ok(assetModal.includes('inferAspectRatioFromText(prompt, currentModel.aspectRatios)'),
  '资产单张弹窗：未手选时自动跟随提示词比例')
const videoModal = read('src/renderer/src/VideoGenModal.tsx')
ok(videoModal.includes('inferAspectRatioFromText(prompt, currentModel.aspectRatios)')
  && videoModal.includes('aspectTouched'), '视频弹窗：未手选时自动跟随提示词比例，手选后保持')
ok(read('src/renderer/src/AssetPanel.tsx').includes("t('assets.batch.aspectAuto')")
  && zh.assets.batch.aspectAuto === '自动（按提示词比例，缺省按模型）',
  '资产批量画面比例标注自动识别')
const wb = read('src/renderer/src/WorkbenchPanel.tsx')
ok(wb.includes("batch.kind === 'image' && batchParams.size.trim()")
  && wb.includes('batchParams.aspectRatio.trim()')
  && wb.includes("setFocusParam('aspectRatio'"), '分镜批量弹窗：首帧也有比例输入并随任务提交')

console.log(`\n通过 ${pass} / 失败 ${fails.length}`)
if (fails.length) {
  console.log(`失败项：${fails.join('、')}`)
  process.exit(1)
}
console.log('✅ PASS —— 提示词比例自动选择')
