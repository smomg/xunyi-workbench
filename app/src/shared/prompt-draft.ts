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

/** 所有图片提示词的统一要求：避免模型自行加字、标题、水印或边框。 */
export const NO_WATERMARK_CLAUSE = '画面中不得出现任何文字、标题、水印或边框。'

export function withNoWatermark(prompt: string): string {
  const text = String(prompt ?? '').trim()
  if (!text || /水印/.test(text)) return text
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

export function buildAssetPromptDraft(input: AssetPromptDraftInput): string {
  const name = input.assetName.trim() || '当前资产'
  const visual = (input.visualPrompt ?? '').trim()
  const desc = (input.description ?? '').trim()
  const style = (input.projectVisualStyle ?? '').trim()
  const head = (ASSET_HEAD[input.assetType] ?? ASSET_HEAD.character).replace('{name}', name)
    return withNoWatermark(squeeze([
      head,
      visual || (desc ? `${ASSET_DESC_LABEL[input.assetType] ?? '外观'}：${desc}` : ''),
      ...(ASSET_USE[input.assetType] ?? ASSET_USE.character),
      style ? `整体视觉定位：${style}` : '',
    ]).join('\n'))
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
export function buildAnchorPromptDraft(input: AnchorPromptDraftInput): string {
  const content = normalizeAnchorComposition(String(input.promptContent ?? '').trim())
  const style = (input.projectVisualStyle ?? '').trim()
  const styleLine = style ? `整体视觉定位：${style}` : ''
  // 内容里已经写了完整视觉定位就不再追加（避免两行同义提示）
  const needStyle = !!style && !content.includes(style)
    return withNoWatermark(squeeze([content, needStyle ? styleLine : '']).join('\n'))
}

/** 旧锚点提示词里的版式描述统一升级：脸部特写缩小、必须正脸；去掉可能被画进图里的标题 */
export function normalizeAnchorComposition(text: string): string {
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
}): string {
  return buildAnchorPromptDraft(input)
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
): VideoPromptResolution {
  const shotVideoPrompt = findShotPrompt(ctx.shotPrompts, 'shot_video')
  const shotImagePrompt = findShotPrompt(ctx.shotPrompts, 'shot_image')
  if (shotVideoPrompt) {
    return {
      source: 'shotPrompt',
      draft: buildShotPromptDraft({
        promptContent: shotVideoPrompt.content,
        projectVisualStyle: ctx.projectVisualStyle,
      }),
      shotVideoPrompt,
      shotImagePrompt,
    }
  }
  return {
    source: 'auto',
    draft: buildVideoPrompt(ctx),
    shotVideoPrompt: null,
    shotImagePrompt,
  }
}

export function buildVideoPrompt(
  ctx: Pick<VideoGenContext, 'shotSnapshot' | 'projectVisualStyle'>,
): string {
  const s = ctx.shotSnapshot
  const style = (ctx.projectVisualStyle ?? '').trim()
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
export function promptPurposeLabel(purpose: string | null | undefined): string {
  const v = (purpose ?? '').trim()
  if (!v) return '未标注'
  if (v === 'anchor') return '锚点'
  if (v === 'shot_image') return '镜头图'
  if (v === 'shot_video') return '镜头视频'
  return v
}

/** 提示词的短类型标签：image=图片 / video=视频；其他原样，空值显示「提示词」 */
export function promptShortTypeLabel(promptType: string | null | undefined): string {
  const v = (promptType ?? '').trim()
  if (!v) return '提示词'
  if (v.toLowerCase() === 'image') return '图片'
  if (v.toLowerCase() === 'video') return '视频'
  return v
}
