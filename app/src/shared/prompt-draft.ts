/**
 * 生成提示词草稿 —— UI-07（资产）/ UI-09（视频）与自检脚本共用的纯函数。
 *
 * 规则：
 *   - 资产：visual_prompt 非空时作主体；否则用 name + description（原有行为）；
 *     末尾追加项目整体视觉定位（visual_style），有值才加；不再写死风格行，用途 / 构图行保留。
 *   - 视频：镜头描述 + 人物动作 + 镜头运动 / 景别 / 机位角度 + 整体视觉定位（不写死风格），
 *     空值跳过，重复行只保留一次。
 *
 * 只做字符串拼装，不读库、不碰 fs —— 测试可直接 import。
 */

import type { AssetType, VideoGenContext, WorkbenchPrompt } from './ipc-contract'

/** 提示词脚手架语言：默认 zh-CN，既有中文输出逐字不变。 */
export type PromptLanguage = 'zh-CN' | 'en-US'

function isEnglish(language: string | undefined): boolean {
  return language === 'en-US'
}

/** 所有图片提示词的统一要求：避免模型自行加字、标题、水印或边框。 */
export const NO_WATERMARK_CLAUSE = '画面中不得出现任何文字、标题、水印或边框。'
export const NO_WATERMARK_CLAUSE_EN = 'The image must not contain any text, titles, watermarks, or borders.'

export function withNoWatermark(prompt: string, language: string = 'zh-CN'): string {
  const text = String(prompt ?? '').trim()
  if (!text) return text
  if (isEnglish(language)) {
    // 英文模式：旧中文收尾句原地换成英文；中英文任意水印要求都识别，避免重复追加。
    const normalized = text.replaceAll(NO_WATERMARK_CLAUSE, NO_WATERMARK_CLAUSE_EN)
    if (/水印|watermark/i.test(normalized)) return normalized
    return `${normalized}\n${NO_WATERMARK_CLAUSE_EN}`
  }
  if (/水印/.test(text)) return text
  return `${text}\n${NO_WATERMARK_CLAUSE}`
}

export interface AssetPromptDraftInput {
  assetName: string
  assetType: AssetType
  /** 资产资料里的 description / background（visual_prompt 为空时用） */
  description: string
  /** 资产资料 visual_prompt：非空时作为画面主体 */
  visualPrompt?: string | null
  /** 项目整体视觉定位（doc_project_info.visual_style） */
  projectVisualStyle?: string | null
}

const ASSET_HEAD: Record<AssetType, string> = {
  character: '{name}的角色定妆照',
  scene: '{name}的场景空镜',
  prop: '{name}的道具特写',
  shot: '{name}的镜头画面',
}

const ASSET_DESC_LABEL: Record<AssetType, string> = {
  character: '外观',
  scene: '环境',
  prop: '细节',
  shot: '画面',
}

const ASSET_USE: Record<AssetType, string[]> = {
  character: ['用途：正面全身参考图', '构图：人物居中，纯色背景，完整不裁切'],
  scene: ['用途：场景参考图', '构图：广角全景，无人物'],
  prop: ['用途：道具单品参考图', '构图：主体居中，纯色背景'],
  shot: ['用途：镜头画面参考图', '构图：按分镜描述取景'],
}

const ASSET_HEAD_EN: Record<AssetType, string> = {
  character: 'Character reference portrait of {name}',
  scene: 'Empty scene shot of {name}',
  prop: 'Prop close-up of {name}',
  shot: 'Shot frame of {name}',
}

const ASSET_DESC_LABEL_EN: Record<AssetType, string> = {
  character: 'Appearance',
  scene: 'Environment',
  prop: 'Details',
  shot: 'Frame',
}

const ASSET_USE_EN: Record<AssetType, string[]> = {
  character: ['Purpose: front full-body reference image', 'Composition: subject centered, solid-color background, full body uncropped'],
  scene: ['Purpose: scene reference image', 'Composition: wide-angle establishing view, no people'],
  prop: ['Purpose: single prop reference image', 'Composition: subject centered, solid-color background'],
  shot: ['Purpose: shot frame reference image', 'Composition: framed according to the storyboard description'],
}

/** 去空行、去重复行（保持第一次出现的顺序） */
function squeeze(lines: (string | null | undefined)[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of lines) {
    if (!raw) continue
    for (const part of String(raw).split(/\r?\n/)) {
      const line = part.trim()
      if (!line || seen.has(line)) continue
      seen.add(line)
      out.push(line)
    }
  }
  return out
}

export function buildAssetPromptDraft(input: AssetPromptDraftInput, language: string = 'zh-CN'): string {
  const en = isEnglish(language)
  const name = input.assetName.trim() || (en ? 'current asset' : '当前资产')
  const visual = (input.visualPrompt ?? '').trim()
  const desc = (input.description ?? '').trim()
  const style = (input.projectVisualStyle ?? '').trim()
  const headMap = en ? ASSET_HEAD_EN : ASSET_HEAD
  const head = (headMap[input.assetType] ?? headMap.character).replace('{name}', name)
  const descLabelMap = en ? ASSET_DESC_LABEL_EN : ASSET_DESC_LABEL
  const useMap = en ? ASSET_USE_EN : ASSET_USE
  const descLine = visual || (desc
    ? `${descLabelMap[input.assetType] ?? (en ? 'Appearance' : '外观')}${en ? ': ' : '：'}${desc}`
    : '')
  const styleLine = style ? `${en ? 'Overall visual direction' : '整体视觉定位'}${en ? ': ' : '：'}${style}` : ''
  return withNoWatermark(squeeze([
      head,
      descLine,
      ...(useMap[input.assetType] ?? useMap.character),
      styleLine,
    ]).join('\n'), language)
}

export interface AnchorPromptDraftInput {
  /** 锚点提示词正文（doc_prompt.purpose='anchor' 的 content） */
  promptContent: string
  /** 项目整体视觉定位（doc_project_info.visual_style） */
  projectVisualStyle?: string | null
}

/**
 * 用锚点提示词生成草稿：只拼 content + 项目视觉定位（content 已包含时不重复追加）。
 * 不写死用途 / 构图 / 风格行 —— 锚点提示词本身就是定版参考，改了就走样。
 */
export function buildAnchorPromptDraft(input: AnchorPromptDraftInput, language: string = 'zh-CN'): string {
  const en = isEnglish(language)
  const content = normalizeAnchorComposition(String(input.promptContent ?? '').trim(), language)
  const style = (input.projectVisualStyle ?? '').trim()
  const styleLine = style ? `${en ? 'Overall visual direction' : '整体视觉定位'}${en ? ': ' : '：'}${style}` : ''
  // 内容里已经写了完整视觉定位就不再追加（避免两行同义提示）
  const needStyle = !!style && !content.includes(style)
  return withNoWatermark(squeeze([content, needStyle ? styleLine : '']).join('\n'), language)
}

/** 旧锚点提示词里的版式描述统一升级：脸部特写缩小、必须正脸；去掉可能被画进图里的标题 */
export function normalizeAnchorComposition(text: string, language: string = 'zh-CN'): string {
  if (isEnglish(language)) {
    const cleaned = text
      .replace(/角色锚点（定版参[考照]图）：/g, 'Character anchor: ')
      .replace(/角色锚点：/g, 'Character anchor: ')
      .replace(/左下角脸部特写/g, 'small front-facing face close-up in the lower-left corner (about 1/6 of the frame, front-facing, not in profile, not covering the three views)')
      .replace(/左下角小尺寸正面脸部特写（约占画面 1\/6，正脸、不侧脸、不遮挡三视图）/g, 'small front-facing face close-up in the lower-left corner (about 1/6 of the frame, front-facing, not in profile, not covering the three views)')
    // 英文模式：旧中文收尾句原地换成英文；中英文任意水印要求都识别，避免重复追加。
    const normalized = cleaned.replaceAll(NO_WATERMARK_CLAUSE, NO_WATERMARK_CLAUSE_EN)
    const hasScaffoldHint = /文字|标题|水印/.test(normalized.slice(0, 80))
      || /\b(?:text|title|watermark)\b/i.test(normalized.slice(0, 80))
      || /水印|watermark/i.test(normalized)
    if (hasScaffoldHint) return normalized
    return `${normalized}\n${NO_WATERMARK_CLAUSE_EN}`
  }
  const cleaned = text
    .replace(/角色锚点（定版参[考照]图）：/g, '角色锚点：')
    .replace(/左下角脸部特写/g, '左下角小尺寸正面脸部特写（约占画面 1/6，正脸、不侧脸、不遮挡三视图）')
  if (/文字|标题|水印/.test(cleaned.slice(0, 80))) return cleaned
  return `${cleaned}\n画面中不得出现任何文字、标题、水印或边框。`
}

/**
 * 导入的镜头提示词草稿：content + 项目视觉定位（content 已包含时不重复追加）。
 * 与锚点提示词同一规则：不写死用途 / 构图 / 风格行。
 */
export function buildShotPromptDraft(input: {
  promptContent: string
  projectVisualStyle?: string | null
}, language: string = 'zh-CN'): string {
  return buildAnchorPromptDraft(input, language)
}

/**
 * 镜头提示词的用途（doc_prompt.purpose）：
 *   shot_image = 镜头画面图（UI-08）
 *   shot_video = 镜头视频（UI-09，可选）
 */
export type ShotPromptPurpose = 'shot_image' | 'shot_video'

/** 按用途找第一条非空镜头提示词；用途比较忽略大小写与首尾空白 */
export function findShotPrompt(
  prompts: readonly WorkbenchPrompt[] | null | undefined,
  purpose: ShotPromptPurpose,
): WorkbenchPrompt | null {
  for (const p of prompts ?? []) {
    if ((p.purpose ?? '').trim().toLowerCase() !== purpose) continue
    if (String(p.content ?? '').trim()) return p
  }
  return null
}

/** UI-08 单镜图片提示词：有 shot_image 就原样用导入内容，否则用调用方现拼的结果 */
export interface ShotImagePromptResolution {
  source: 'shotPrompt' | 'auto'
  draft: string
  prompt: WorkbenchPrompt | null
}

export function resolveShotImagePromptDraft(
  prompts: readonly WorkbenchPrompt[] | null | undefined,
  fallbackPrompt: string,
  _language: string = 'zh-CN',
): ShotImagePromptResolution {
  const prompt = findShotPrompt(prompts, 'shot_image')
  if (prompt) return { source: 'shotPrompt', draft: prompt.content.trim(), prompt }
  return { source: 'auto', draft: fallbackPrompt, prompt: null }
}

/** UI-09 提示词来源：自动生成 / 导入的镜头提示词 / 导入的镜头图片提示词 / 用户手动编辑 */
export type VideoPromptSource = 'shotPrompt' | 'shotImagePrompt' | 'auto' | 'manual'

export interface VideoPromptResolution {
  /** 用户还没手动切换时的默认来源：有 shot_video 用导入内容，否则自动生成 */
  source: 'shotPrompt' | 'auto'
  draft: string
  shotVideoPrompt: WorkbenchPrompt | null
  shotImagePrompt: WorkbenchPrompt | null
}

/**
 * UI-09 视频提示词：
 *   · 有 purpose='shot_video' → 默认用导入内容，草稿 = content + 项目视觉定位（未包含时追加）；
 *   · 没有 shot_video → 默认按镜头资料自动拼；shot_image 只作为可选项，不改变默认。
 */
export function resolveVideoPromptDraft(
  ctx: Pick<VideoGenContext, 'shotPrompts' | 'shotSnapshot' | 'projectVisualStyle'>,
  language: string = 'zh-CN',
): VideoPromptResolution {
  const shotVideoPrompt = findShotPrompt(ctx.shotPrompts, 'shot_video')
  const shotImagePrompt = findShotPrompt(ctx.shotPrompts, 'shot_image')
  if (shotVideoPrompt) {
    return {
      source: 'shotPrompt',
      draft: buildShotPromptDraft({
        promptContent: shotVideoPrompt.content,
        projectVisualStyle: ctx.projectVisualStyle,
      }, language),
      shotVideoPrompt,
      shotImagePrompt,
    }
  }
  return {
    source: 'auto',
    draft: buildVideoPrompt(ctx, language),
    shotVideoPrompt: null,
    shotImagePrompt,
  }
}

/** 已知中文持久化枚举（景别 / 机位角度 / 镜头运动）的英文映射；未知值保持原样。 */
const SHOT_SIZE_EN: Record<string, string> = {
  远景: 'Long shot',
  大远景: 'Extreme long shot',
  全景: 'Full shot',
  中全景: 'Medium full shot',
  中景: 'Medium shot',
  中近景: 'Medium close-up',
  近景: 'Close shot',
  特写: 'Close-up',
  大特写: 'Extreme close-up',
  空镜: 'Empty shot',
}

const CAMERA_ANGLE_EN: Record<string, string> = {
  平视: 'Eye-level',
  略俯: 'Slightly high angle',
  俯视: 'High angle',
  略仰: 'Slightly low angle',
  仰视: 'Low angle',
  侧后方: 'Rear three-quarter view',
  越肩: 'Over-the-shoulder',
  主观视角: 'Point of view (POV)',
  斜视: 'Dutch angle',
}

const CAMERA_MOVEMENT_EN: Record<string, string> = {
  固定: 'Static',
  横移: 'Lateral track',
  推进: 'Push in',
  后拉: 'Pull out',
  拉远: 'Pull out',
  手持: 'Handheld',
  摇: 'Pan',
  升降: 'Crane up/down',
  跟拍: 'Tracking shot',
  摇镜: 'Pan',
  变焦: 'Zoom',
  环绕: 'Orbit',
}

function mapKnownEnum(value: unknown, map: Record<string, string>): string {
  const raw = value === null || value === undefined ? '' : String(value)
  const key = raw.trim()
  const mapped = key ? map[key] : undefined
  return mapped ?? raw
}

/**
 * 已知中文枚举值在英文模式下的展示值；中文模式与未知值保持原样。
 * 供自动提示词的调用方（如 UI-08 首帧兜底提示词）复用同一套映射。
 */
export function localizedPromptEnum(
  value: unknown,
  kind: 'shotSize' | 'cameraAngle' | 'cameraMovement',
  language: string = 'zh-CN',
): string {
  if (!isEnglish(language)) return value === null || value === undefined ? '' : String(value)
  const map = kind === 'shotSize'
    ? SHOT_SIZE_EN
    : kind === 'cameraAngle' ? CAMERA_ANGLE_EN : CAMERA_MOVEMENT_EN
  return mapKnownEnum(value, map)
}

export function buildVideoPrompt(
  ctx: Pick<VideoGenContext, 'shotSnapshot' | 'projectVisualStyle'>,
  language: string = 'zh-CN',
): string {
  const s = ctx.shotSnapshot
  const style = (ctx.projectVisualStyle ?? '').trim()
  if (isEnglish(language)) {
    return squeeze([
      s.description ? String(s.description) : '',
      s.characterAction ? `Character action: ${s.characterAction}` : '',
      s.cameraMovement ? `Camera movement: ${mapKnownEnum(s.cameraMovement, CAMERA_MOVEMENT_EN)}` : '',
      s.shotSize ? `Shot size: ${mapKnownEnum(s.shotSize, SHOT_SIZE_EN)}` : '',
      s.cameraAngle ? `Camera angle: ${mapKnownEnum(s.cameraAngle, CAMERA_ANGLE_EN)}` : '',
      style ? `Overall visual direction: ${style}` : '',
    ]).join('\n')
  }
  return squeeze([
    s.description ? String(s.description) : '',
    s.characterAction ? `人物动作：${s.characterAction}` : '',
    s.cameraMovement ? `镜头运动：${s.cameraMovement}` : '',
    s.shotSize ? `景别：${s.shotSize}` : '',
    s.cameraAngle ? `机位角度：${s.cameraAngle}` : '',
    style ? `整体视觉定位：${style}` : '',
  ]).join('\n')
}

/**
 * 提示词用途的中文标签：anchor=锚点 / shot_image=镜头图 / shot_video=镜头视频，
 * 其他用途原样显示；null / 空白显示「未标注」（不伪造用途）。
 */
export function promptPurposeLabel(purpose: string | null | undefined, language: string = 'zh-CN'): string {
  const en = isEnglish(language)
  const v = (purpose ?? '').trim()
  if (!v) return en ? 'Unlabeled' : '未标注'
  if (v === 'anchor') return en ? 'Anchor' : '锚点'
  if (v === 'shot_image') return en ? 'Shot image' : '镜头图'
  if (v === 'shot_video') return en ? 'Shot video' : '镜头视频'
  return v
}

/** 提示词的短类型标签：image=图片 / video=视频；其他原样，空值显示「提示词」 */
export function promptShortTypeLabel(promptType: string | null | undefined, language: string = 'zh-CN'): string {
  const en = isEnglish(language)
  const v = (promptType ?? '').trim()
  if (!v) return en ? 'Prompt' : '提示词'
  if (v.toLowerCase() === 'image') return en ? 'Image' : '图片'
  if (v.toLowerCase() === 'video') return en ? 'Video' : '视频'
  return v
}
