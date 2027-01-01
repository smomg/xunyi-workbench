/**
 * 视图提示词模板（R-032「目标视图 / 用途」的**唯一注册表**）。
 *
 * 角色 / 场景 / 道具的**视图排版**是工具约束，不由 AI 写进锚点提示词：
 *   · 锚点提示词只写固定外形 / 固定空间 / 道具本体；
 *   · 本文件按目标视图补一段**正向**画面要求；旧混合稿（三视图 + 左下角特写）
 *     先清掉旧版式段，再补当前视图。
 *
 * 只做字符串拼装，不读库、不碰 fs —— 渲染层与自测脚本可直接 import。
 */

import type { AnchorKind } from './ipc-contract.ts'
import { NO_WATERMARK_CLAUSE, NO_WATERMARK_CLAUSE_EN, withNoWatermark } from './prompt-draft.ts'
import { isRegisteredViewKind, viewKindLabel } from './view-kind.ts'

/**
 * 工具登记的 5 种比例（UI-07 §7.1）。
 * 视图默认比例必须落在这个清单里才发得出去；不在清单内时按兜底值回退。
 */
export const TOOL_ASPECT_RATIOS: readonly string[] = ['1:1', '3:2', '2:3', '16:9', '9:16']

/** 三视图默认 16:9 横排；工具没有 16:9 时回退 9:16（竖排） */
const TURNAROUND_ASPECT_RATIO = TOOL_ASPECT_RATIOS.includes('16:9')
  ? '16:9'
  : (TOOL_ASPECT_RATIOS.includes('9:16') ? '9:16' : '16:9')

/** 一个视图的画面要求；defaultAspectRatio = null 表示保持当前比例，不主动改 */
export interface ViewPromptSpec {
  defaultAspectRatio: string | null
  viewText: string
}

interface ViewSpecRow {
  defaultAspectRatio: string | null
  viewText: string
}

/** 角色三个视图：定妆照 / 三视图 / 脸部特写（human 旧文案保持不变） */
const CHARACTER_SPECS: Record<string, ViewSpecRow> = {
  portrait: {
    defaultAspectRatio: '9:16',
    viewText: '视图：定妆照。单人全身或七分身，正面微侧；完整呈现发型、妆容、服装与配饰；画面只呈现该角色，纯色背景。',
  },
  turnaround: {
    defaultAspectRatio: TURNAROUND_ASPECT_RATIO,
    viewText: '视图：三视图。正面、侧面、背面三个全身像等高并排，同一比例、同一站姿、同一服装；纯色背景；版面只有三个全身像，不叠加其它局部画面。',
  },
  closeup: {
    defaultAspectRatio: '1:1',
    viewText: '视图：脸部特写。面部为画面主体，取景在半身以内；清晰呈现五官、肤质与发型细节；纯色背景。',
  },
}

/** 角色三个视图（英文脚手架）。业务含义与中文模板一一对应。 */
const CHARACTER_SPECS_EN: Record<string, ViewSpecRow> = {
  portrait: {
    defaultAspectRatio: '9:16',
    viewText: 'View: character portrait. Single full-body or three-quarter-body figure, frontal with a slight turn; fully show the hairstyle, makeup, clothing, and accessories; only this character appears, on a solid-color background.',
  },
  turnaround: {
    defaultAspectRatio: TURNAROUND_ASPECT_RATIO,
    viewText: 'View: turnaround sheet. Front, side, and back full-body views side by side at equal height, same proportions, same standing pose, same outfit; solid-color background; the layout contains only the three full-body views, with no additional detail views overlaid.',
  },
  closeup: {
    defaultAspectRatio: '1:1',
    viewText: 'View: face close-up. The face is the main subject, framed no wider than the upper body; clearly show facial features, skin texture, and hairstyle details; solid-color background.',
  },
}

/** C4：非人角色的主体类型；空 / 未知一律按 human 处理 */
export type CharacterSubjectType = 'human' | 'animal' | 'object'

export function characterSubjectTypeOf(value: string | null | undefined): CharacterSubjectType {
  const v = String(value ?? '').trim().toLowerCase()
  return v === 'animal' || v === 'object' ? v : 'human'
}

/** animal：只写物种、毛色 / 花纹、体型、配饰，不写脸 / 发型 / 服装 */
const ANIMAL_SPECS: Record<string, ViewSpecRow> = {
  portrait: {
    defaultAspectRatio: '9:16',
    viewText: '视图：定妆照。单人全身或七分身，正面微侧；完整呈现毛色 / 花纹、体型与配饰；画面只呈现该角色，纯色背景。',
  },
  turnaround: {
    defaultAspectRatio: TURNAROUND_ASPECT_RATIO,
    viewText: '视图：三视图。正面、侧面、背面三个全身像等高并排，同一比例、同一姿态、同一毛色 / 花纹；纯色背景；版面只有三个全身像，不叠加其它局部画面。',
  },
  closeup: {
    defaultAspectRatio: '1:1',
    viewText: '视图：头部特写。头部为画面主体，取景在半身以内；清晰呈现毛色 / 花纹与配饰细节；纯色背景。',
  },
}

const ANIMAL_SPECS_EN: Record<string, ViewSpecRow> = {
  portrait: {
    defaultAspectRatio: '9:16',
    viewText: 'View: character portrait. Single full-body or three-quarter-body figure, frontal with a slight turn; fully show coat color / markings, body type, and accessories; only this character appears, on a solid-color background.',
  },
  turnaround: {
    defaultAspectRatio: TURNAROUND_ASPECT_RATIO,
    viewText: 'View: turnaround sheet. Front, side, and back full-body views side by side at equal height, same proportions, same posture, same coat color / markings; solid-color background; the layout contains only the three full-body views, with no additional detail views overlaid.',
  },
  closeup: {
    defaultAspectRatio: '1:1',
    viewText: 'View: head close-up. The head is the main subject, framed no wider than the upper body; clearly show coat color / markings and accessory details; solid-color background.',
  },
}

/** object：只写外形轮廓、材质、尺寸、配饰、状态，不写脸 / 发型 */
const OBJECT_SPECS: Record<string, ViewSpecRow> = {
  portrait: {
    defaultAspectRatio: '9:16',
    viewText: '视图：定妆照。完整主体入画，正面微侧；完整呈现外形轮廓、材质与配饰；画面只呈现该主体，纯色背景。',
  },
  turnaround: {
    defaultAspectRatio: TURNAROUND_ASPECT_RATIO,
    viewText: '视图：三视图。正面、侧面、背面三个整体视图等高并排，同一比例、同一形态、同一材质；纯色背景；版面只有三个整体视图，不叠加其它局部画面。',
  },
  closeup: {
    defaultAspectRatio: '1:1',
    viewText: '视图：细节特写。主体标志性局部为画面主体，贴近取景；清晰呈现材质、纹理与配饰细节；纯色背景。',
  },
}

const OBJECT_SPECS_EN: Record<string, ViewSpecRow> = {
  portrait: {
    defaultAspectRatio: '9:16',
    viewText: 'View: character portrait. The complete subject in frame, frontal with a slight turn; fully show the silhouette, material, and accessories; only this subject appears, on a solid-color background.',
  },
  turnaround: {
    defaultAspectRatio: TURNAROUND_ASPECT_RATIO,
    viewText: 'View: turnaround sheet. Front, side, and back overall views side by side at equal height, same proportions, same form, same material; solid-color background; the layout contains only the three overall views, with no additional detail views overlaid.',
  },
  closeup: {
    defaultAspectRatio: '1:1',
    viewText: 'View: detail close-up. The subject\'s signature detail is the main subject, framed close; clearly show material, texture, and accessory details; solid-color background.',
  },
}

const CHARACTER_SUBJECT_SPECS: Record<CharacterSubjectType, Record<string, ViewSpecRow>> = {
  human: CHARACTER_SPECS,
  animal: ANIMAL_SPECS,
  object: OBJECT_SPECS,
}

const CHARACTER_SUBJECT_SPECS_EN: Record<CharacterSubjectType, Record<string, ViewSpecRow>> = {
  human: CHARACTER_SPECS_EN,
  animal: ANIMAL_SPECS_EN,
  object: OBJECT_SPECS_EN,
}

const CHARACTER_DEFAULT_VIEW = 'portrait'

/** 场景空镜：只承载可复用空间常量；临时人物 / 事件属于场次与镜头层 */
const SCENE_EMPTY_TEXT = '视图：空镜。只承载固定空间、建筑结构、固定陈设、材质、基础光线与尺度；人物与临时事件属于场次 / 镜头层，由镜头图承载。'

const SCENE_EMPTY_TEXT_EN = 'View: empty scene. Contains only fixed space, architectural structure, fixed furnishings, materials, basic lighting, and scale; people and temporary events belong to the scene / shot layer and are carried by the shot image.'

/** 场景换机位：同一空间只改视角 */
function sceneAngleText(viewKind: string, language: string = 'zh-CN'): string {
  if (language === 'en-US') {
    return `View: same space, changed camera position (${viewKindLabel(viewKind, 'scene', language)}). Only the camera position and angle change; fixed furnishings, materials, and lighting remain unchanged.`
  }
  return `视图：同一空间换机位（${viewKindLabel(viewKind, 'scene')}）。只改机位与视角，固定陈设、材质与光线保持不变。`
}

/** 道具两个视图：画面主体都是道具，人物边界由 buildViewPrompt 按 asset_reference 补 */
const PROP_SPECS: Record<string, ViewSpecRow> = {
  hero: {
    defaultAspectRatio: null,
    viewText: '视图：单品特写。以道具为画面主体，居中摆放于纯色台面；完整呈现外形、材质与结构。',
  },
  detail: {
    defaultAspectRatio: null,
    viewText: '视图：局部细节。以道具的局部为画面主体，贴近取景；呈现材质、表面工艺与使用痕迹；纯色台面。',
  },
}

const PROP_SPECS_EN: Record<string, ViewSpecRow> = {
  hero: {
    defaultAspectRatio: null,
    viewText: 'View: single-item close-up. The prop is the main subject, centered on a solid-color surface; fully show its shape, material, and structure.',
  },
  detail: {
    defaultAspectRatio: null,
    viewText: 'View: local detail. A part of the prop is the main subject, framed close; show material, surface finish, and signs of use; solid-color surface.',
  },
}

const PROP_DEFAULT_VIEW = 'hero'

/**
 * 某个视图的画面要求与默认比例。
 *
 * 未知 / 未指定的 viewKind 回落到该资产类型的默认视图，不伪造新视图。
 */
export function viewPromptSpec(
  assetType: AnchorKind,
  viewKind: string,
  subjectType?: string,
  language: string = 'zh-CN',
): ViewPromptSpec {
  const kind = String(viewKind ?? '').trim()
  const en = language === 'en-US'
  if (assetType === 'character') {
    const key = isRegisteredViewKind(kind, 'character') && kind ? kind : CHARACTER_DEFAULT_VIEW
    const specs = (en ? CHARACTER_SUBJECT_SPECS_EN : CHARACTER_SUBJECT_SPECS)[characterSubjectTypeOf(subjectType)]
    const row = specs[key] ?? specs[CHARACTER_DEFAULT_VIEW]!
    return { defaultAspectRatio: row.defaultAspectRatio, viewText: row.viewText }
  }
  if (assetType === 'scene') {
    if (isRegisteredViewKind(kind, 'scene') && /^angle_\d+$/.test(kind)) {
      return { defaultAspectRatio: null, viewText: sceneAngleText(kind, language) }
    }
    return { defaultAspectRatio: null, viewText: en ? SCENE_EMPTY_TEXT_EN : SCENE_EMPTY_TEXT }
  }
  const key = isRegisteredViewKind(kind, 'prop') && kind ? kind : PROP_DEFAULT_VIEW
  const propSpecs = en ? PROP_SPECS_EN : PROP_SPECS
  const row = propSpecs[key] ?? propSpecs[PROP_DEFAULT_VIEW]!
  return { defaultAspectRatio: row.defaultAspectRatio, viewText: row.viewText }
}

/** 该类资产所有视图的 viewText（用于把上次追加的视图段从基础描述里清掉，避免越切越长） */
function knownViewTexts(assetType: AnchorKind, language: string = 'zh-CN'): string[] {
  const zh = ((): string[] => {
    if (assetType === 'character') {
      return Object.values(CHARACTER_SUBJECT_SPECS)
        .flatMap((specs) => Object.values(specs).map((v) => v.viewText))
    }
    if (assetType === 'scene') {
      return [
        SCENE_EMPTY_TEXT,
        ...Array.from({ length: 9 }, (_, i) => sceneAngleText(`angle_${i + 1}`)),
      ]
    }
    return Object.values(PROP_SPECS).map((v) => v.viewText)
  })()
  if (language !== 'en-US') return zh
  // 英文模式同时认识中英文视图模板：切换语言后能把旧语言模板清掉，避免叠加。
  const en = ((): string[] => {
    if (assetType === 'character') {
      return Object.values(CHARACTER_SUBJECT_SPECS_EN)
        .flatMap((specs) => Object.values(specs).map((v) => v.viewText))
    }
    if (assetType === 'scene') {
      return [
        SCENE_EMPTY_TEXT_EN,
        ...Array.from({ length: 9 }, (_, i) => sceneAngleText(`angle_${i + 1}`, 'en-US')),
      ]
    }
    return Object.values(PROP_SPECS_EN).map((v) => v.viewText)
  })()
  return [...zh, ...en]
}

/** 道具画面里会出现引用角色时的正向描述 */
const PROP_REFERENCE_PERSON_TEXT = '人物：画面中出现引用角色，五官按角色锚点，只出现该角色。'
/** 道具画面里是无名人物时的正向描述（没有角色可引用） */
const PROP_UNKNOWN_PERSON_TEXT = '人物：画面中人物为无名者，五官按剧本描述，无角色锚点；道具仍是主体。'
/** 道具没有 asset_reference 时的正向边界 */
const PROP_SELF_ONLY_TEXT = '画面元素限于该道具。'

const PROP_REFERENCE_PERSON_TEXT_EN = 'People: the referenced character appears in the image, with facial features following the character anchor; only that character appears.'
const PROP_UNKNOWN_PERSON_TEXT_EN = 'People: the person in the image is unnamed, with facial features following the script description and no character anchor; the prop remains the main subject.'
const PROP_SELF_ONLY_TEXT_EN = 'Image elements are limited to this prop.'

/** 按中文句号 / 分号 / 换行切分，保留分隔符（方便整句删除后再拼回） */
const CLAUSE_RE = /[^。；;\n]+[。；;]?|\n/g

function splitClauses(text: string): string[] {
  return String(text ?? '').match(CLAUSE_RE) ?? []
}

/** 旧混合稿的视图排版句：三视图句 / 左下角特写句 / 「头部与肩部入画」/ 上次追加的「视图：…」 */
function isLegacyLayoutClause(clause: string, language: string = 'zh-CN'): boolean {
  if (language === 'en-US') {
    return /三视图|左下角|头部与肩部入画/.test(clause)
      || /\bthree[- ]views?\b|\blower[- ]left\b|\bhead and shoulders\b/i.test(clause)
      || /^\s*(?:视图|View)\s*[:：]/i.test(clause)
  }
  return /三视图|左下角|头部与肩部入画/.test(clause) || /^\s*视图[：:]/.test(clause)
}

function isViewPrefixClause(clause: string, language: string): boolean {
  return language === 'en-US'
    ? /^\s*(?:视图|View)\s*[:：]/i.test(clause)
    : /^\s*视图[：:]/.test(clause)
}

/** 道具旧提示词里的「不出现人物」类尾句（仅在 hasAssetReference 时替换） */
const NO_PERSON_CLAUSE_RE =
  /[，,；;、]?\s*(?:画面中|画面里)?(?:不出现|不要出现|不得出现)(?:任何)?人物[^。；;\n]*[。；;]?/g

/** 上一次追加的道具人物边界（重跑时先清掉，避免叠加） */
const PROP_BOUNDARY_RE =
  /[，,；;、]?\s*(?:画面元素限于该道具|画面中出现引用角色[^。；;\n]*|画面中人物为无名者[^。；;\n]*)[。；;]?/g

/** 英文模式补清英文人物边界（与旧中文边界一起清，避免切语言后叠加） */
const PROP_BOUNDARY_RE_EN =
  /[，,；;、]?\s*(?:Image elements are limited to this prop|People: the referenced character appears in the image[^.\n]*|People: the person in the image is unnamed[^.\n]*)[.]?/g

/** 英文模式清理旧中文人物边界时连「人物：」前缀一起清掉（中文原正则保持不变） */
const PROP_BOUNDARY_RE_ZH_EN =
  /[，,；;、]?\s*(?:人物[：:])?\s*(?:画面元素限于该道具|画面中出现引用角色[^。；;\n]*|画面中人物为无名者[^。；;\n]*)[。；;]?/g

/** 英文模式下补充清理旧「不出现人物」尾句 */
const NO_PERSON_CLAUSE_EN_RE =
  /[，,；;、]?\s*(?:no|without any)\s+(?:people|persons?|characters?|figures?)(?:\s+(?:appear|appears|is shown|are shown|in the (?:image|frame))[^.;\n]*|[ \t]*(?=[.;\n]|$))[.;]?/gi

function stripKnownViewTexts(text: string, assetType: AnchorKind, keep?: string, language: string = 'zh-CN'): string {
  let out = text
  for (const viewText of knownViewTexts(assetType, language)) {
    if (!viewText || viewText === keep) continue
    if (out.includes(viewText)) out = out.split(viewText).join('')
  }
  return out
}

/** 去掉每一行首尾残留的分隔符与空行 */
function tidy(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/^[；;，,、\s]+/, '').replace(/[；;，,、\s]+$/, '').trim())
    .filter(Boolean)
    .join('\n')
}

export interface BuildViewPromptInput {
  assetType: AnchorKind
  viewKind: string
  /** 基础描述：锚点提示词或资产资料草稿（**不含**视图模板） */
  basePrompt: string
  /** 道具是否带 asset_reference（画面里会出现引用角色）；旧数据兜底用 */
  hasAssetReference?: boolean
  /** 道具画面里是无名人物（notes 标记，无角色锚点）；旧数据兜底用 */
  hasUnknownPerson?: boolean
  /**
   * 道具画面人物显式声明：数据库字段 doc_prop.contains_person 的值
   * none / unnamed / character；空 / 未传 = 旧数据，回退 hasAssetReference / hasUnknownPerson。
   */
  containsPerson?: string
  /** 兼容直接传数据库列名 contains_person（与 containsPerson 等价） */
  contains_person?: string
  /** C4：角色主体类型（animal / object / human）；空 = human。只影响角色的视图文案 */
  subjectType?: string
  /** 兼容直接传数据库列名 subject_type（与 subjectType 等价） */
  subject_type?: string
}

/**
 * 道具画面人物判定：显式 contains_person 优先，空值才回退旧的引用 / notes 标记。
 * character → 画面出现已建角色（hasReference）；unnamed → 无名人物；none → 都不出现。
 */
export function propPersonFlags(input: {
  containsPerson?: string | null
  contains_person?: string | null
  hasAssetReference?: boolean
  hasUnknownPerson?: boolean
}): { hasReference: boolean; hasUnknownPerson: boolean } {
  const cp = String(input.containsPerson ?? input.contains_person ?? '').trim()
  if (cp === 'character') return { hasReference: true, hasUnknownPerson: false }
  if (cp === 'unnamed') return { hasReference: false, hasUnknownPerson: true }
  if (cp === 'none') return { hasReference: false, hasUnknownPerson: false }
  return {
    hasReference: input.hasAssetReference === true,
    hasUnknownPerson: input.hasUnknownPerson === true,
  }
}

export interface BuildViewPromptResult {
  prompt: string
  defaultAspectRatio: string | null
  /** 基础描述是旧混合稿（同时含三视图与左下角），旧视图排版段已被移除 */
  legacyMixed: boolean
}

/**
 * 基础描述 + 当前视图要求。
 *
 * 规则：
 *   · 旧混合稿（同时含「三视图」和「左下角」）先移除旧视图排版段（三视图句、左下角句、
 *     头部与肩部入画），再追加当前视图；legacyMixed = true。
 *   · 上次追加过的视图段先清掉再加，保证重复调用不会越切越长（也不会双重视觉定位）。
 *   · 如果提示词里已经有**当前视图**的整段模板（例如用户在自动提示词末尾追加了文字），
 *     保留它在原文中的位置，不把用户写在其后的文字挤到模板前面；其他视图的旧模板仍会清掉。
 *   · 道具：有 asset_reference 时去掉旧「不出现人物」尾句，改写成正向人物描述；
 *     没有时写「画面元素限于该道具」。不判断剧情，不做词表黑名单。
 */
export function buildViewPrompt(input: BuildViewPromptInput, language: string = 'zh-CN'): BuildViewPromptResult {
  const en = language === 'en-US'
  const subjectType = characterSubjectTypeOf(input.subjectType ?? input.subject_type)
  const spec = viewPromptSpec(input.assetType, input.viewKind, subjectType, language)
  const { hasReference, hasUnknownPerson } = propPersonFlags(input)
  const hasPerson = hasReference || hasUnknownPerson
  const raw = String(input.basePrompt ?? '')

  // 旧混合稿：三视图句与左下角特写句同时存在（旧锚点模板的同时代写法）
  const legacyMixed = en
    ? (/三视图|three[- ]views?/i.test(raw) && /左下角|lower[- ]left/i.test(raw))
    : (/三视图/.test(raw) && /左下角/.test(raw))
  const currentView = spec.viewText
  // 已有当前视图模板时保留其原位置（避免用户在模板后追加内容时被重排）。
  const hasCurrentView = raw.includes(currentView)

  // 1) 清掉上次追加的整段视图要求；2) 清掉旧混合稿的版式句（含上次追加的「视图：…」）
  let body = stripKnownViewTexts(raw, input.assetType, hasCurrentView ? currentView : undefined, language)
  const propBoundary = input.assetType === 'prop'
    ? (hasReference
      ? (en ? PROP_REFERENCE_PERSON_TEXT_EN : PROP_REFERENCE_PERSON_TEXT)
      : (hasUnknownPerson
        ? (en ? PROP_UNKNOWN_PERSON_TEXT_EN : PROP_UNKNOWN_PERSON_TEXT)
        : (en ? PROP_SELF_ONLY_TEXT_EN : PROP_SELF_ONLY_TEXT)))
    : ''
  const hasCurrentBoundary = propBoundary !== '' && raw.includes(propBoundary)
  if (input.assetType === 'prop') {
    if (en) {
      // 当前英文边界若已在原文中则保留其位置，只清掉其它语言 / 其它人物的边界。
      const keep = hasCurrentBoundary ? propBoundary : ''
      const PROTECT = '\u0000PROP_BOUNDARY\u0000'
      if (keep) body = body.split(keep).join(PROTECT)
      body = body.replace(PROP_BOUNDARY_RE_ZH_EN, '').replace(PROP_BOUNDARY_RE_EN, '')
      if (keep) body = body.split(PROTECT).join(keep)
    } else if (!hasCurrentBoundary) {
      body = body.replace(PROP_BOUNDARY_RE, '')
    }
  }
  if (!hasCurrentView) {
    if (legacyMixed) {
      body = splitClauses(body).filter((clause) => !isLegacyLayoutClause(clause, language)).join('')
    } else {
      body = splitClauses(body).filter((clause) => !isViewPrefixClause(clause, language)).join('')
    }
  }

  // 3) 道具旧提示词里的「不出现人物」尾句：有人物时改成正向人物描述
  //    英文模式无论是否有人物都清掉旧语言尾句，保证输出脚手架为英文。
  if (input.assetType === 'prop' && (hasPerson || en)) {
    body = body.replace(NO_PERSON_CLAUSE_RE, '')
    if (en) body = body.replace(NO_PERSON_CLAUSE_EN_RE, '')
  }

  if (!hasCurrentView) body = tidy(body)

  const parts: string[] = []
  if (body) parts.push(body)
  if (!hasCurrentView) parts.push(currentView)
  if (input.assetType === 'prop' && !hasCurrentBoundary) parts.push(propBoundary)

  const merged = parts.join('\n').trim()
  // 用户已经在原文里安排了当前视图模板 / 人物边界的位置时，水印也保持在原文位置；
  // 只有系统在拼装基础描述时才把水印统一收尾。
  let withoutWatermark: string
  if (hasCurrentView) {
    withoutWatermark = merged
  } else if (en) {
    // 英文模式移除中英文旧收尾句，再由 withNoWatermark 统一补英文收尾句。
    withoutWatermark = merged
      .replaceAll(`\n${NO_WATERMARK_CLAUSE}`, '')
      .replaceAll(NO_WATERMARK_CLAUSE, '')
      .replaceAll(`\n${NO_WATERMARK_CLAUSE_EN}`, '')
      .replaceAll(NO_WATERMARK_CLAUSE_EN, '')
  } else {
    withoutWatermark = merged
      .replaceAll('\n画面中不得出现任何文字、标题、水印或边框。', '')
      .replaceAll('画面中不得出现任何文字、标题、水印或边框。', '')
  }
  return {
    prompt: withNoWatermark(withoutWatermark, language),
    defaultAspectRatio: spec.defaultAspectRatio,
    legacyMixed,
  }
}
