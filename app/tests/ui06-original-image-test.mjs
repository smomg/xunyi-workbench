#!/usr/bin/env node
/**
 * UI-06 原图查看自检：按需读原图、不拖慢列表、路径 / 大小护栏、失败不静默。
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/ui06-original-image-test.mjs
 *
 * 覆盖：
 *   ① 主进程 originalImageDataUrl / media.original：media/ + cover/ 白名单、不逃逸、
 *      仅图片、30MB 上限、只读不写缓存；
 *   ② IPC 注册：契约 QUERY_NAMES + handlers['media.original']；
 *   ③ UI 接线：AssetPreviewModal 缩略图仍走 media.thumb，原图只在点「查看原图」时加载，
 *      失败有明确错误；素材预览等共用 hook 的预览页同样接线。
 *
 * 不启动 Electron、不建库、不联网。
 */

import {
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const CACHE = join(process.cwd(), '.cache')
const DATA = join(CACHE, `ui06-orig-data-${STAMP}`)
const ROOT = join(CACHE, `ui06-orig-proj-${STAMP}`)
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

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
const read = (rel) => readFileSync(join(process.cwd(), rel), 'utf8')
async function errOf(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

try {
  mkdirSync(DATA, { recursive: true })
  mkdirSync(join(ROOT, 'media', 'images', 'characters'), { recursive: true })
  mkdirSync(join(ROOT, 'cover'), { recursive: true })
  mkdirSync(join(ROOT, 'imports'), { recursive: true })

  const REL = 'media/images/characters/IMG_000001.png'
  writeFileSync(join(ROOT, ...REL.split('/')), PNG)
  writeFileSync(join(ROOT, 'cover', 'cover.png'), PNG)
  writeFileSync(join(ROOT, 'imports', 'evil.png'), PNG)
  writeFileSync(join(ROOT, 'media', 'notes.txt'), 'not an image')

  const { setAppMeta } = await import('../src/main/app-meta.ts')
  setAppMeta({ name: 'ui06-orig-test', version: '0', dataDir: DATA })
  const media = await import('../src/main/project/media.ts')
  const { appApi } = await import('../src/main/api/index.ts')
  const contract = await import('../src/shared/ipc-contract.ts')
  const { queryHandlers } = await import('../src/main/handlers.ts')

  // 超过上限 1 字节：用 truncate 造稀疏文件，不真写 30MB 数据
  const BIG_REL = 'media/images/characters/BIG.png'
  const bigAbs = join(ROOT, ...BIG_REL.split('/'))
  writeFileSync(bigAbs, PNG)
  const fd = openSync(bigAbs, 'r+')
  try {
    ftruncateSync(fd, media.MAX_ORIGINAL_IMAGE_BYTES + 1)
  } finally {
    closeSync(fd)
  }

  head('① 主进程：原图读取（白名单 / 不逃逸 / 类型 / 上限 / 不写缓存）')
  ok(media.MAX_ORIGINAL_IMAGE_BYTES === 30 * 1024 * 1024, '原图上限 30MB', String(media.MAX_ORIGINAL_IMAGE_BYTES))
  const good = await appApi.media.original({ root: ROOT, relPath: REL })
  ok(good.dataUrl === `data:image/png;base64,${PNG.toString('base64')}`, 'media/ 下的图片返回完整 data URL')
  ok(good.bytes === PNG.length, '返回原图字节数', `${good.bytes}B`)
  const cover = await appApi.media.original({ root: ROOT, relPath: 'cover/cover.png' })
  ok(String(cover.dataUrl).startsWith('data:image/png;base64,'), 'cover/ 白名单同样可读')

  const outside = await errOf(() => appApi.media.original({ root: ROOT, relPath: 'imports/evil.png' }))
  ok(outside?.code === 'notAllowed', '白名单外路径被拒（notAllowed）', outside?.message)
  const escape = await errOf(() => appApi.media.original({ root: ROOT, relPath: 'media/../imports/evil.png' }))
  ok(escape?.code === 'escape', '.. 逃逸被拒（escape）', escape?.message)
  const absolute = await errOf(() => appApi.media.original({ root: ROOT, relPath: 'C:/Windows/win.ini' }))
  ok(absolute?.code === 'absolute' || absolute?.code === 'escape', '绝对路径被拒', `${absolute?.code}`)
  const missing = await errOf(() => appApi.media.original({ root: ROOT, relPath: 'media/images/characters/NOPE.png' }))
  ok(missing?.code === 'missing', '不存在文件被拒（missing）', missing?.message)
  const notImage = await errOf(() => appApi.media.original({ root: ROOT, relPath: 'media/notes.txt' }))
  ok(notImage?.code === 'notImage', '非图片被拒（notImage）', notImage?.message)
  const tooLarge = await errOf(() => appApi.media.original({ root: ROOT, relPath: BIG_REL }))
  ok(tooLarge?.code === 'tooLarge', '超过 30MB 被拒（tooLarge）', tooLarge?.message)
  ok(/30MB/.test(tooLarge?.message ?? '') && /BIG\.png/.test(tooLarge?.message ?? ''),
    '超限错误文案带大小上限与文件名', tooLarge?.message)
  ok(!existsSync(join(ROOT, '.cache')), '只读读取不落盘 / 不写缓存（工程内无 .cache）')
  ok(typeof media.originalImageDataUrl === 'function', 'originalImageDataUrl 可独立复用')

  head('② IPC 注册：契约 + handlers')
  ok(contract.QUERY_NAMES.includes('media.original'), '契约 QUERY_NAMES 含 media.original')
  ok(typeof queryHandlers['media.original'] === 'function', 'handlers 注册了 media.original')
  const viaHandler = await queryHandlers['media.original']({ root: ROOT, relPath: REL })
  ok(String(viaHandler?.dataUrl).startsWith('data:image/png;base64,') && viaHandler?.bytes === PNG.length,
    '经 handlers 调用返回原图 data URL')
  const handlerReject = await errOf(() => queryHandlers['media.original']({ root: ROOT, relPath: 'imports/evil.png' }))
  ok(handlerReject?.code === 'notAllowed', '经 handlers 同样拒绝白名单外路径', handlerReject?.message)

  head('③ UI 接线：资产工作台预览按需查看原图')
  const panel = read('src/renderer/src/AssetPanel.tsx')
  const zh = JSON.parse(read('src/shared/i18n/locales/zh-CN.json'))
  const previewStart = panel.indexOf('function AssetPreviewModal(')
  const previewEnd = panel.indexOf('function ComparePane(')
  const previewSrc = previewStart > -1 && previewEnd > previewStart
    ? panel.slice(previewStart, previewEnd)
    : ''
  ok(previewSrc.length > 0, '找到 AssetPreviewModal')
  ok(previewSrc.includes('useImageOriginal(root, item?.relPath ?? \'\')'),
    'AssetPreviewModal 按当前图片接 useImageOriginal')
  ok(previewSrc.includes("useMediaThumb(item?.relPath ?? '', 1400)"),
    '缩略图仍走 media.thumb（1400），不因原图变慢')
  ok(previewSrc.includes("t('assets.original.view')")
    && zh.assets.original.view === '查看原图', '预览弹窗有「查看原图」入口')
  ok(/onClick=\{\(\) => \{\s*original\.load\(\)/.test(previewSrc), '「查看原图」点击时才触发 original.load()')
  ok((previewSrc.match(/original\.load\(\)/g) ?? []).length === 1,
    '原图不在 effect 中自动加载（仅 1 处点击触发）')
  ok(previewSrc.includes('original.src ?? src'), '原图加载后替换显示，未加载时保留缩略图')
  ok(previewSrc.includes('original.error') && previewSrc.includes("t('assets.original.loadFailed'")
    && previewSrc.includes('role="alert"')
    && zh.assets.original.loadFailed.includes('原图加载失败'),
    '原图加载失败显示明确错误（不静默）')
  ok(previewSrc.includes('original.src &&') && previewSrc.includes("t('assets.preview.original')")
    && zh.assets.preview.original === '原图',
    '显示当前为「原图」的状态标记')
  ok(panel.includes('media.original'), 'AssetPanel 通过 media.original 读取原图')

  const hookSrc = read('src/renderer/src/hooks/useImageOriginal.ts')
  ok(hookSrc.includes("window.api.query('media.original'"), '共用 hook 走主进程 media.original')
  ok(!/from ['"]node:fs['"]|from ['"]fs['"]|require\(['"](node:)?fs['"]\)/.test(hookSrc),
    'Renderer hook 不碰 fs')
  ok(hookSrc.includes('error: errText(e)'), '把主进程错误文案回传界面')

  const dialogSrc = read('src/renderer/src/MediaPreviewDialog.tsx')
  ok(dialogSrc.includes('useImageOriginal(')
    && dialogSrc.includes("t('mediaLibrary.preview.viewOriginal')")
    && dialogSrc.includes("t('mediaLibrary.preview.originalLoadFailed'")
    && zh.mediaLibrary.preview.viewOriginal === '查看原图'
    && zh.mediaLibrary.preview.originalLoadFailed.includes('原图加载失败'),
    '素材预览弹窗（共用）同样按需查看原图并显示错误')

    const genSrc = read('src/renderer/src/AssetGenPage.tsx')
    ok(genSrc.includes('useImageOriginal(root, relPath)')
      && genSrc.includes("t('assetGen.preview.viewOriginal')")
      && genSrc.includes("t('assetGen.preview.originalFailed'")
      && zh.assetGen.preview.viewOriginal === '查看原图'
      && zh.assetGen.preview.originalFailed.includes('原图加载失败'),
      '图片生成结果大图预览同样支持查看原图')
    const wbSrc = read('src/renderer/src/WorkbenchPanel.tsx')
    ok(wbSrc.includes('AssetPreviewModal') && wbSrc.includes('<AssetPreviewModal')
      && wbSrc.includes("from './AssetPanel'"),
      '分镜工作台大图预览复用资产工作台 AssetPreviewModal（查看原图 / 缩放 / 对比同一套）')

  const css = read('src/renderer/src/asset-panel.css')
  ok(/\.asset-original-error\s*\{/.test(css), '资产预览有原图错误提示样式')
  ok(/\.ml-preview-original-error\s*\{/.test(read('src/renderer/src/media-library.css')),
    '素材预览有原图错误提示样式')
  ok(panel.includes("window.api.query('media.thumb'"), '列表 / 缩略图仍只走 media.thumb')
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
} finally {
  for (const d of [DATA, ROOT]) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 5 }) } catch { /* ignore */ }
  }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— UI-06 原图查看：按需加载、路径/大小护栏、失败明确')
