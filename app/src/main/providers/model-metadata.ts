/**
 * 服务商 /models 返回的能力元数据解析（可选）。
 *
 * 大多数 OpenAI 兼容接口只返回 id / name；如果某个服务商额外返回结构化能力信息，
 * 这里把它解析成与页面一致的字段，作为「服务商信息」优先来源。
 *
 * 只读取明确出现的字段，不从模型名称猜能力；字段格式不合法时直接忽略该字段，
 * 由预设 / 系列模板 / 基础能力兜底。
 */

import type { ModelCapabilitiesView, ModelKindView } from '@shared/ipc-contract.ts'

type RawRecord = Record<string, unknown>

function asRecord(value: unknown): RawRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as RawRecord
    : null
}

function pick(source: RawRecord, keys: readonly string[]): unknown {
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== null) return source[key]
  }
  return undefined
}

function boolOf(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function kindFromValue(value: unknown): ModelKindView | null {
  if (typeof value !== 'string') return null
  const text = value.trim().toLowerCase()
  if (/^(?:image|images|image[-_ ]?generation|text[-_ ]?to[-_ ]?image|t2i)$/.test(text)) return 'image'
  if (/^(?:video|videos|video[-_ ]?generation|text[-_ ]?to[-_ ]?video|image[-_ ]?to[-_ ]?video|t2v|i2v)$/.test(text)) return 'video'
  return null
}

function kindFromStringList(value: unknown): ModelKindView | null {
  const list = typeof value === 'string'
    ? [value]
    : Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string')
      : []
  if (list.length === 0) return null
  const text = list.join(' ').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
  const hasImage = /\bimage\b/.test(text) || /\bt2i\b/.test(text)
  const hasVideo = /\bvideo\b/.test(text) || /\bt2v\b/.test(text) || /\bi2v\b/.test(text)
  if (hasVideo && !hasImage) return 'video'
  if (hasImage && !hasVideo) return 'image'
  return null
}

/** OpenRouter 风格 `architecture.modality`：只取箭头右侧的输出模态 */
function kindFromArchitecture(value: unknown): ModelKindView | null {
  if (typeof value !== 'string') return null
  const marker = value.lastIndexOf('->')
  const output = marker >= 0 ? value.slice(marker + 2) : value
  return kindFromStringList(output)
}

function stringsOf(value: unknown, pattern?: RegExp): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const text = item.trim()
    if (!text || out.includes(text)) continue
    if (pattern && !pattern.test(text)) continue
    out.push(text)
  }
  return out.length > 0 ? out : undefined
}

function numbersOf(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: number[] = []
  for (const item of value) {
    const number = Number(item)
    if (!Number.isFinite(number) || number <= 0 || number > 600) continue
    if (!out.includes(number)) out.push(number)
  }
  return out.length > 0 ? out.sort((a, b) => a - b) : undefined
}

const BOOLEAN_FIELDS: readonly [keyof ModelCapabilitiesView, readonly string[]][] = [
  ['textToImage', ['textToImage', 'text_to_image', 'text-to-image']],
  ['imageToImage', ['imageToImage', 'image_to_image', 'image-to-image']],
  ['textToVideo', ['textToVideo', 'text_to_video', 'text-to-video']],
  ['imageToVideo', ['imageToVideo', 'image_to_video', 'image-to-video']],
  ['multiReference', ['multiReference', 'multi_reference', 'multi-reference']],
  ['firstLastFrame', ['firstLastFrame', 'first_last_frame', 'first-last-frame']],
  ['localEdit', ['localEdit', 'local_edit', 'local-edit', 'inpaint']],
  ['audio', ['audio', 'supportsAudio', 'supports_audio']],
  ['costEstimate', ['costEstimate', 'cost_estimate', 'cost-estimate']],
]

const STRING_ARRAY_FIELDS: readonly [keyof ModelCapabilitiesView, readonly string[], RegExp?][] = [
  ['aspectRatios', ['aspectRatios', 'aspect_ratios', 'aspect-ratios'], /^\d+(?:\.\d+)?:\d+(?:\.\d+)?$/],
  ['sizes', ['sizes', 'supportedSizes', 'supported_sizes'], /^\d+x\d+$/],
  ['resolutions', ['resolutions', 'supportedResolutions', 'supported_resolutions']],
]

const DURATION_FIELDS: readonly string[] = [
  'durationsSec', 'durations_sec', 'durations', 'supportedDurations', 'supported_durations', 'duration_options',
]

export interface ParsedProviderModelMetadata {
  kind: ModelKindView | null
  capabilities: Partial<ModelCapabilitiesView> | null
}

/** 解析一条 /models 返回记录；只返回真实存在的字段 */
export function parseProviderModelMetadata(row: RawRecord): ParsedProviderModelMetadata {
  const nested = asRecord(row.capabilities)
  const sources: RawRecord[] = nested ? [row, nested] : [row]
  const caps: Partial<ModelCapabilitiesView> = {}

  for (const [field, keys] of BOOLEAN_FIELDS) {
    for (const source of sources) {
      const value = boolOf(pick(source, keys))
      if (value !== undefined) {
        ;(caps as Record<string, unknown>)[field] = value
      }
    }
  }
  for (const [field, keys, pattern] of STRING_ARRAY_FIELDS) {
    for (const source of sources) {
      const value = stringsOf(pick(source, keys), pattern)
      if (value) (caps as Record<string, unknown>)[field] = value
    }
  }
  for (const source of sources) {
    const value = numbersOf(pick(source, DURATION_FIELDS))
    if (value) caps.durationsSec = value
  }

  const kind = kindFromValue(pick(row, ['kind', 'model_type', 'modelType', 'type', 'category']))
    ?? kindFromValue(pick(nested ?? {}, ['kind', 'model_type', 'modelType', 'type', 'category']))
    ?? kindFromStringList(pick(row, ['output_modalities', 'outputModalities', 'modalities', 'capabilities']))
    ?? kindFromStringList(nested ? pick(nested, ['output_modalities', 'outputModalities', 'modalities']) : undefined)
    ?? (asRecord(row.architecture)
      ? kindFromArchitecture(pick(asRecord(row.architecture)!, ['modality', 'output_modalities', 'outputModalities']))
      : null)

  return {
    kind,
    capabilities: Object.keys(caps).length > 0 ? caps : null,
  }
}
