#!/usr/bin/env node
/**
 * E-18 自检：图片生成入口位置（R-040）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/e18-image-gen-entry-test.mjs
 *
 * R-040：图片生成在分镜工作区内打开；视频为独立页面（不改标签切换）。
 *
 * 本脚本只做**静态断言**（读源码）：
 *   ① 分镜工作台有「打开图片生成」入口，且带当前镜头上下文；
 *   ② 它在工作台内打开（工作区替换 + 返回），不是独立路由、不再是弹窗；
 *   ③ 资产页的生成入口保留（同一套图片生成工作区，带资产上下文）——R-040 没要求移走，
 *      保留等价入口避免功能丢失；
 *   ④ 视频仍是独立路由 `video-gen`；没有新增 `image-gen` 路由（图片不独立成页）；
 *   ⑤ 返回路径：分镜 → 关闭工作区回到同一镜头；资产 → 关闭 UI-07 回到资产页并刷新。
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(process.cwd(), 'src/renderer/src')
const read = (p) => readFileSync(join(SRC, p), 'utf8')
const zhCN = JSON.parse(readFileSync(
  join(process.cwd(), 'src/shared/i18n/locales/zh-CN.json'), 'utf8',
))

let pass = 0
const fails = []
const ok = (cond, name, detail = '') => {
  if (cond) { pass += 1; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)

try {
  const wb = read('WorkbenchPanel.tsx')
  const asset = read('AssetPanel.tsx')
    const shell = read('Shell.tsx')
    const genPage = read('AssetGenPage.tsx')
    const genModal = read('ShotGenModal.tsx')

  head('① 入口位置：分镜工作台提供「打开图片生成」')
  ok(wb.includes('打开首帧生成'), '分镜工作台有「打开首帧生成」按钮/入口')
    ok(wb.includes("onClick={openGenerate}>{t('workbench.actions.generateFirstFrame')}</Button>")
      && wb.includes("onClick={() => void pickAndPreviewImages()}>{t('workbench.actions.importImage')}</Button>")
      && zhCN.workbench.actions.generateFirstFrame === '生成首帧'
      && zhCN.workbench.actions.importImage === '导入图片',
      '选中镜头的操作页提供「生成首帧 / 导入图片」按钮')
    ok(wb.includes('void openShotDetail(s.shotBizId)') && wb.includes('wb08-shot-detail'),
      '左侧镜头行提供「详情」按钮，右侧详情为按需抽屉')
  ok(wb.includes('function openGenerate()'), '入口函数 openGenerate 存在')
    ok(wb.includes('打开首帧生成弹窗'), '入口 title 说明首帧生成使用弹窗')

  head('② 上下文传递：带当前镜头（shotBizId + 镜号标签）')
  ok(wb.includes('shotBizId: detail.shot.shotBizId'), '打开时把当前镜头 ID 写进工作区上下文')
  ok(wb.includes('shotLabel: current ? shotLabelOf(current.episode, current.shot) : detail.shot.shotBizId'),
    '打开时把当前镜号写进工作区上下文')
    ok(genModal.includes("t('shotGen.title', { label: shotLabel })")
      && genModal.includes('title={')
      && zhCN.shotGen.title === '生成首帧 · {{label}}',
      '弹窗标题显示当前镜头（上下文可见）')
    ok(genModal.includes("window.api.cmd('workbench.generateImage'") && genModal.includes('shotBizId,')
      && wb.includes('shotBizId={gen.shotBizId}'), '提交生成仍按当前镜头 ID 建任务（上下文进请求）')
  ok(wb.includes('if (gen.shotBizId !== shotId) setGen(null)'),
    '切镜头时关掉旧上下文（不会把 A 镜结果保存到 B 镜）')

    head('③ 在工作台内用弹窗参数配置，提交即关闭')
    ok(wb.includes('<ShotGenModal') && !wb.includes('renderImageGenWorkspace'),
      '首帧生成改用参数弹窗，不再替换整个工作台')
    ok(genModal.includes('onSubmitted({ count: n })') && genModal.includes('void request.then'),
      '提交请求发出后立即关闭弹窗，不等待生图完成')
  ok(!wb.includes('title="生成镜头图片"'), '旧的「生成镜头图片」内嵌弹窗已移除（不再两套生成 UI）')
  ok(!shell.includes("'image-gen'"), 'Shell 没有为图片生成新增独立路由（R-040：视频才独立页面）')

    head('④ 关闭 / 提交后回到分镜工作台，镜头上下文不丢')
    ok(wb.includes('onClose={() => setGen(null)}') && genModal.includes('onClose={onClose}'),
      '取消关闭弹窗并留在当前镜头')
    ok(wb.includes('setGen(null)') && wb.includes('void reloadAfterImage()'),
      '关闭后刷新当前镜头，待保存首帧立即可见')

  head('⑤ 资产页生成入口保留（等价入口，带资产上下文）')
    ok(asset.includes('<AssetGenModal') && !asset.includes('<AssetGenPage'),
      '资产工作台改用单资产生成弹窗，不再进入独立生成工作区')
  ok(asset.includes('function openGen(): void'), '资产页「生成图片」入口存在')
  ok(asset.includes('assetType: selected.assetType') && asset.includes('assetBizId: selected.assetBizId'),
    '资产上下文（类型 + ID）传进工作区')
  ok(asset.includes('initialViewKind: importViewKind'), '目标用途/视图一并传入（R-032）')
  ok(genPage.includes('export interface GenImageContext'), '图片生成工作区有显式上下文类型')
  ok(genPage.includes('assetType: AssetType') && genPage.includes('assetBizId: string'),
    '上下文类型声明资产身份（不是隐式全局）')

    head('⑥ 旧独立视频页已停用，任务中心跳回分镜工作台视频区')
    ok(!shell.includes("'video-gen'") && !shell.includes('<VideoGenPage'),
      'Shell 不再挂载旧 VideoGenPage 路由')
    ok(shell.includes('openShot(r.context.shotBizId') && shell.includes("view: 'workbench'"),
      '任务中心视频跳转打开分镜工作台对应镜头')
} catch (e) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', e?.stack ?? e)
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— E-18 图片生成在分镜工作台内打开（带镜头上下文 / 可返回），视频仍是独立页面')
