/**
 * 服务商快速配置预设（UI-13）。
 *
 * 预设只做三件事：
 *   ① 填参数 —— 服务商类型 / API 地址 / 认证方式；
 *   ② 声明已知的图片 / 视频模型与能力 —— 拉不到模型列表时兜底，避免按名称猜能力（R-017）；
 *   ③ 给界面一句人话说明。
 *
 * **预设不是新的协议分支。** 保存后仍写入 `providers.json`，由
 * `main/providers/configured.ts` 按 `provider.type` 从 ProviderAdapter 注册表构造适配器，
 * 与手动添加服务商走完全相同的链路（架构守则第 7 条）。
 *
 * 豆包 / 火山方舟的模型 ID 会随控制台与版本变化：快速配置优先使用服务商返回的模型列表，
 * 这里的已知模型只作为列表拉取失败时的兜底；用户仍可在下一步手动填写模型 ID。
 */

import type {
  AuthTypeView,
  ModelCapabilityMatchSource,
  ModelCapabilitiesView,
  ModelKindView,
  ProviderTypeView,
} from './ipc-contract.ts'

export type ProviderPresetId =
  | 'doubao-ark-image'
  | 'aliyun-image'
  | 'local-openai-image'
  | 'minimax-image'
  | 'openai-compatible-image'
  | 'custom'

export interface ProviderPresetModel {
  modelId: string
  displayName: string
  kind: ModelKindView
  /** 该模型登记的能力声明；缺省时：图片用预设 `imageCapabilities`，视频用基础视频能力 */
  capabilities?: Partial<ModelCapabilitiesView>
}

export interface ProviderPreset {
  id: ProviderPresetId
  name: string
  /** 一句话说明（卡片上显示） */
  description: string
  /** 适用场景（卡片上显示） */
  scenario: string
  providerType: ProviderTypeView
  baseUrl: string
  authType: AuthTypeView
  /** 显示名称的默认值（用户可以改） */
  defaultName: string
  /** 默认图片模型；为空表示需要用户从服务商列表里选 / 手动填 */
  defaultImageModel: string | null
  /** 默认视频模型；为空表示预设没有登记视频模型 */
  defaultVideoModel: string | null
  /** 已知模型（可为空；仅放确定的信息） */
  knownModels: ProviderPresetModel[]
  /** 文档提示（模型 ID 从哪来、地址怎么填） */
  docsHint: string
  /** 服务商控制台 / API Key 获取页；没有可靠地址时留空 */
  docsUrl?: string
  /** 是否推荐新用户使用 */
  recommended: boolean
  /** 只走高级表单（自定义服务商） */
  advancedOnly: boolean
  /** 预设声明的基础图片能力 */
  imageCapabilities: Partial<ModelCapabilitiesView>
}

/**
 * 图片模型的最小能力声明：只声明「文生图 + 1:1 / 1024x1024」，
 * 其余参数由用户在「能力」里按服务商文档补充。能力来自预设登记，不从模型名推断。
 */
const BASE_IMAGE_CAPABILITIES: Partial<ModelCapabilitiesView> = {
  textToImage: true,
  imageToImage: false,
  textToVideo: false,
  imageToVideo: false,
  multiReference: false,
  firstLastFrame: false,
  localEdit: false,
  audio: false,
  aspectRatios: ['1:1'],
  sizes: ['1024x1024'],
  resolutions: [],
  durationsSec: [],
  // 候选数已废弃，不再作为预设能力下发；张数由工具层拆成单图请求
  costEstimate: false,
}

/**
 * 视频模型的最小能力声明：只声明「文生视频 + 16:9 / 5 秒」，
 * 其它时长 / 分辨率由预设登记或用户在「能力」里补充。
 */
export const BASE_VIDEO_CAPABILITIES: Partial<ModelCapabilitiesView> = {
  textToImage: false,
  imageToImage: false,
  textToVideo: true,
  imageToVideo: false,
  multiReference: false,
  firstLastFrame: false,
  localEdit: false,
  audio: false,
  aspectRatios: ['16:9', '9:16'],
  sizes: [],
  resolutions: [],
  durationsSec: [5],
  costEstimate: false,
}

/**
 * 豆包 / 火山方舟图片模型常见画幅与尺寸（预设登记，不是按模型名猜）。
 * 新建模型时有这些默认值，工作区才能直接选 16:9 / 9:16 等；
 * 已有模型的尺寸仍以用户「能力」设置为准（configured.ts 会把用户声明的全量尺寸交给适配器）。
 */
const DOUBAO_IMAGE_CAPABILITIES: Partial<ModelCapabilitiesView> = {
  ...BASE_IMAGE_CAPABILITIES,
  aspectRatios: ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9'],
  sizes: [
    '1024x1024',
    '1424x800',
    '800x1424',
    '1152x864',
    '864x1152',
    '1248x832',
    '832x1248',
    '1568x672',
  ],
}

/** 火山方舟 Seedance 常见画幅；能力来自官方文档登记，不从模型名推断 */
const SEEDANCE_ASPECT_RATIOS = ['16:9', '9:16', '4:3', '3:4', '1:1', '21:9']

const SEEDANCE_25_CAPABILITIES: Partial<ModelCapabilitiesView> = {
  ...BASE_VIDEO_CAPABILITIES,
  textToVideo: true,
  imageToVideo: true,
  multiReference: true,
  firstLastFrame: true,
  aspectRatios: SEEDANCE_ASPECT_RATIOS,
  resolutions: ['480p', '720p', '1080p'],
  durationsSec: [5, 10, 15, 20, 30],
}

const SEEDANCE_20_CAPABILITIES: Partial<ModelCapabilitiesView> = {
  ...SEEDANCE_25_CAPABILITIES,
  durationsSec: [5, 10],
}

/** 阿里云百炼 Wan 视频：由视频适配器按文生 / 图生分别提交 */
const WAN_T2V_CAPABILITIES: Partial<ModelCapabilitiesView> = {
  ...BASE_VIDEO_CAPABILITIES,
  textToVideo: true,
  imageToVideo: false,
  aspectRatios: [],
  resolutions: ['480P', '720P', '1080P'],
  durationsSec: [5, 10],
}

const WAN_I2V_CAPABILITIES: Partial<ModelCapabilitiesView> = {
  ...WAN_T2V_CAPABILITIES,
  textToVideo: false,
  imageToVideo: true,
}

const GPT_IMAGE_CAPABILITIES: Partial<ModelCapabilitiesView> = {
  ...BASE_IMAGE_CAPABILITIES,
  sizes: ['1024x1024', '1536x1024', '1024x1536'],
  aspectRatios: ['1:1', '3:2', '2:3'],
}

const DALLE3_CAPABILITIES: Partial<ModelCapabilitiesView> = {
  ...BASE_IMAGE_CAPABILITIES,
  sizes: ['1024x1024', '1792x1024', '1024x1792'],
  aspectRatios: ['1:1', '16:9', '9:16'],
}

const MINIMAX_H3_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']
const MINIMAX_H3_DURATIONS = [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]

/** MiniMax H3 视频：文生 / 图生（首尾帧）/ 多模态参考，支持原生音频 */
const MINIMAX_H3_CAPABILITIES: Partial<ModelCapabilitiesView> = {
  ...BASE_VIDEO_CAPABILITIES,
  textToVideo: true,
  imageToVideo: true,
  multiReference: true,
  firstLastFrame: true,
  audio: true,
  aspectRatios: MINIMAX_H3_RATIOS,
  resolutions: ['768P', '2K'],
  durationsSec: MINIMAX_H3_DURATIONS,
  costEstimate: false,
}

const MINIMAX_H3_HIGHSPEED_CAPABILITIES: Partial<ModelCapabilitiesView> = {
  ...MINIMAX_H3_CAPABILITIES,
  resolutions: ['480P', '768P'],
}

const MINIMAX_H3_MAX_CAPABILITIES: Partial<ModelCapabilitiesView> = {
  ...MINIMAX_H3_HIGHSPEED_CAPABILITIES,
  durationsSec: [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
}

/**
 * 系列模板规则：当模型 ID 不在预设的精确清单里时，按官方模型系列命名规则套用能力。
 *
 * 规则只使用「公开的模型系列命名」做匹配，不从返回结果里猜类型；用户选择的模型类型
 * （图片 / 视频）会再过滤一次规则，所以图片系列模板绝不会套到视频模型上。
 * 顺序很重要：更具体的版本规则在前，通用系列在后。
 */
interface ModelCapabilityFamilyRule {
  id: string
  /** 系列名称（产品名，不翻译） */
  label: string
  kind: ModelKindView
  pattern: RegExp
  capabilities: Partial<ModelCapabilitiesView>
  /** 可选：只在这些预设下生效；不填表示通用规则 */
  presetIds?: readonly ProviderPresetId[]
}

const MODEL_CAPABILITY_FAMILIES: readonly ModelCapabilityFamilyRule[] = [
  // ---------- 图片：Seedream 系列 ----------
  {
    id: 'seedream-5-0',
    label: 'Seedream 5.0',
    kind: 'image',
    pattern: /\bseedream[-_. ]?5[-_. ]?0/i,
    capabilities: DOUBAO_IMAGE_CAPABILITIES,
  },
  {
    id: 'seedream-4-5',
    label: 'Seedream 4.5',
    kind: 'image',
    pattern: /\bseedream[-_. ]?4[-_. ]?5/i,
    capabilities: DOUBAO_IMAGE_CAPABILITIES,
  },
  {
    id: 'seedream-4-0',
    label: 'Seedream 4.0',
    kind: 'image',
    pattern: /\bseedream[-_. ]?4[-_. ]?0/i,
    capabilities: DOUBAO_IMAGE_CAPABILITIES,
  },
  {
    id: 'seedream',
    label: 'Seedream',
    kind: 'image',
    pattern: /\bseedream/i,
    capabilities: DOUBAO_IMAGE_CAPABILITIES,
  },
  // ---------- 视频：Seedance 系列 ----------
  {
    id: 'seedance-2-5',
    label: 'Seedance 2.5',
    kind: 'video',
    pattern: /\bseedance[-_. ]?2[-_. ]?5/i,
    capabilities: SEEDANCE_25_CAPABILITIES,
  },
  {
    id: 'seedance-2-0',
    label: 'Seedance 2.0',
    kind: 'video',
    pattern: /\bseedance[-_. ]?2[-_. ]?0/i,
    capabilities: SEEDANCE_20_CAPABILITIES,
  },
  {
    id: 'seedance',
    label: 'Seedance',
    kind: 'video',
    pattern: /\bseedance/i,
    capabilities: SEEDANCE_20_CAPABILITIES,
  },
  // ---------- 视频：Wan 系列（按 t2v / i2v 区分） ----------
  {
    id: 'wan-t2v',
    label: 'Wan T2V',
    kind: 'video',
    pattern: /\bwan[a-z0-9._-]*[-_. ]?t2v/i,
    capabilities: WAN_T2V_CAPABILITIES,
  },
  {
    id: 'wan-i2v',
    label: 'Wan I2V',
    kind: 'video',
    pattern: /\bwan[a-z0-9._-]*[-_. ]?i2v/i,
    capabilities: WAN_I2V_CAPABILITIES,
  },
  // ---------- 图片：Qwen-Image 系列 ----------
  {
    id: 'qwen-image',
    label: 'Qwen-Image',
    kind: 'image',
    pattern: /\bqwen[-_. ]?image/i,
    capabilities: BASE_IMAGE_CAPABILITIES,
  },
  // ---------- 图片：MiniMax Image 系列 ----------
  {
    id: 'minimax-image',
    label: 'MiniMax Image',
    kind: 'image',
    pattern: /\bminimax\b.*image/i,
    capabilities: BASE_IMAGE_CAPABILITIES,
  },
  // ---------- 视频：MiniMax H3 系列 ----------
  {
    id: 'minimax-h3-video',
    label: 'MiniMax H3',
    kind: 'video',
    pattern: /\bminimax[-_. ]?h3(?![-_. ]?image)/i,
    capabilities: MINIMAX_H3_CAPABILITIES,
  },
  // ---------- 图片：OpenAI 系列 ----------
  {
    id: 'gpt-image',
    label: 'GPT Image',
    kind: 'image',
    pattern: /\bgpt[-_. ]?image/i,
    capabilities: GPT_IMAGE_CAPABILITIES,
  },
  {
    id: 'dall-e-3',
    label: 'DALL·E 3',
    kind: 'image',
    pattern: /\bdall[-_. ]?e[-_. ]?3/i,
    capabilities: DALLE3_CAPABILITIES,
  },
  // ---------- 本地 / 开源图片系列 ----------
  {
    id: 'flux',
    label: 'FLUX',
    kind: 'image',
    pattern: /\bflux/i,
    capabilities: BASE_IMAGE_CAPABILITIES,
  },
  {
    id: 'stable-diffusion',
    label: 'Stable Diffusion',
    kind: 'image',
    pattern: /\b(?:stable[-_. ]?diffusion|sdxl|sd[-_. ]?xl|sd[-_. ]?3)/i,
    capabilities: BASE_IMAGE_CAPABILITIES,
  },
]

/** 预设清单（顺序即卡片顺序） */
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: 'doubao-ark-image',
    name: '豆包 / 火山方舟',
    description: '火山方舟的图片与视频生成接口，国内可直连。',
    scenario: '用豆包生成图片或视频；有火山引擎账号和 API Key。',
    providerType: 'openai-compatible',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    authType: 'bearer',
    defaultName: '豆包 / 火山方舟',
    defaultImageModel: 'doubao-seedream-4-5-251128',
    defaultVideoModel: 'doubao-seedance-2-0-260128',
    knownModels: [
      {
        modelId: 'doubao-seedream-5-0-pro-260628',
        displayName: 'Seedream 5.0 Pro',
        kind: 'image',
        capabilities: DOUBAO_IMAGE_CAPABILITIES,
      },
      {
        modelId: 'doubao-seedream-5-0-flash-260915',
        displayName: 'Seedream 5.0 Flash',
        kind: 'image',
        capabilities: DOUBAO_IMAGE_CAPABILITIES,
      },
      {
        modelId: 'doubao-seedream-5-0-260128',
        displayName: 'Seedream 5.0 Lite',
        kind: 'image',
        capabilities: DOUBAO_IMAGE_CAPABILITIES,
      },
      {
        modelId: 'doubao-seedream-4-5-251128',
        displayName: 'Seedream 4.5',
        kind: 'image',
        capabilities: DOUBAO_IMAGE_CAPABILITIES,
      },
      {
        modelId: 'doubao-seedream-4-0-250828',
        displayName: 'Seedream 4.0',
        kind: 'image',
        capabilities: DOUBAO_IMAGE_CAPABILITIES,
      },
      {
        modelId: 'doubao-seedance-2-5-260628',
        displayName: 'Seedance 2.5',
        kind: 'video',
        capabilities: SEEDANCE_25_CAPABILITIES,
      },
      {
        modelId: 'doubao-seedance-2-0-260128',
        displayName: 'Seedance 2.0',
        kind: 'video',
        capabilities: SEEDANCE_20_CAPABILITIES,
      },
      {
        modelId: 'doubao-seedance-2-0-fast-260128',
        displayName: 'Seedance 2.0 Fast',
        kind: 'video',
        capabilities: SEEDANCE_20_CAPABILITIES,
      },
      {
        modelId: 'doubao-seedance-2-0-mini-260615',
        displayName: 'Seedance 2.0 Mini',
        kind: 'video',
        capabilities: SEEDANCE_20_CAPABILITIES,
      },
    ],
    docsHint: '模型 ID 从方舟控制台复制（图片用 Seedream，视频用 Seedance；地域不同 ID 不同）。下一步可从服务商列表选择，或手动填写模型 ID。',
    docsUrl: 'https://console.volcengine.com/ark',
    recommended: true,
    advancedOnly: false,
    imageCapabilities: DOUBAO_IMAGE_CAPABILITIES,
  },
  {
    id: 'aliyun-image',
    name: '阿里云百炼',
    description: '阿里云百炼的通义千问图像与万相视频生成接口。',
    scenario: '使用 Qwen-Image 或 Wan 视频模型；有阿里云百炼 API Key。',
    providerType: 'openai-compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    authType: 'bearer',
    defaultName: '阿里云百炼',
    defaultImageModel: 'qwen-image-3.0',
    defaultVideoModel: 'wan2.5-t2v-preview',
    knownModels: [
      {
        modelId: 'qwen-image-3.0',
        displayName: 'Qwen Image 3.0',
        kind: 'image',
        capabilities: BASE_IMAGE_CAPABILITIES,
      },
      {
        modelId: 'qwen-image-3.0-pro',
        displayName: 'Qwen Image 3.0 Pro',
        kind: 'image',
        capabilities: BASE_IMAGE_CAPABILITIES,
      },
      {
        modelId: 'wan2.5-t2v-preview',
        displayName: 'Wan 2.5 T2V',
        kind: 'video',
        capabilities: WAN_T2V_CAPABILITIES,
      },
      {
        modelId: 'wan2.5-i2v-preview',
        displayName: 'Wan 2.5 I2V',
        kind: 'video',
        capabilities: WAN_I2V_CAPABILITIES,
      },
    ],
    docsHint: '模型 ID 可在百炼控制台查看（图片 Qwen-Image，视频 Wan）；如控制台给出专属 Workspace 地址，请在高级配置替换接口地址。',
    docsUrl: 'https://help.aliyun.com/zh/model-studio/get-api-key',
    recommended: true,
    advancedOnly: false,
    imageCapabilities: BASE_IMAGE_CAPABILITIES,
  },
  {
    id: 'local-openai-image',
    name: '本地模型（Ollama / LM Studio）',
    description: '本机模型服务（Ollama / LM Studio），不需要 API Key。',
    scenario: '模型跑在本机，不想把 Key 发到外网。',
    providerType: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:11434/v1',
    authType: 'none',
    defaultName: '本地模型',
    defaultImageModel: null,
    defaultVideoModel: null,
    knownModels: [],
    docsHint: 'Ollama 默认 127.0.0.1:11434/v1；LM Studio 默认 127.0.0.1:1234/v1，可在高级配置改地址。模型列表为空时手动填模型 ID。',
    recommended: true,
    advancedOnly: false,
    imageCapabilities: BASE_IMAGE_CAPABILITIES,
  },
  {
    id: 'minimax-image',
    name: 'MiniMax',
    description: 'MiniMax 的图片（H3 Image）与视频（H3）生成接口。',
    scenario: '使用 MiniMax-H3-Image 图片模型或 MiniMax-H3 视频模型；有 MiniMax API Key。',
    providerType: 'openai-compatible',
    baseUrl: 'https://api.minimax.cn/v1',
    authType: 'bearer',
    defaultName: 'MiniMax',
    defaultImageModel: 'MiniMax-H3-Image',
    defaultVideoModel: 'MiniMax-H3',
    knownModels: [
      {
        modelId: 'MiniMax-H3-Image',
        displayName: 'MiniMax H3 Image',
        kind: 'image',
        capabilities: BASE_IMAGE_CAPABILITIES,
      },
      {
        modelId: 'MiniMax-H3-Image-Highspeed',
        displayName: 'MiniMax H3 Image Highspeed',
        kind: 'image',
        capabilities: BASE_IMAGE_CAPABILITIES,
      },
      {
        modelId: 'MiniMax-H3',
        displayName: 'MiniMax H3',
        kind: 'video',
        capabilities: MINIMAX_H3_CAPABILITIES,
      },
      {
        modelId: 'MiniMax-H3-Highspeed',
        displayName: 'MiniMax H3 Highspeed',
        kind: 'video',
        capabilities: MINIMAX_H3_HIGHSPEED_CAPABILITIES,
      },
      {
        modelId: 'MiniMax-H3-Lite',
        displayName: 'MiniMax H3 Lite',
        kind: 'video',
        capabilities: MINIMAX_H3_HIGHSPEED_CAPABILITIES,
      },
      {
        modelId: 'MiniMax-H3-Max',
        displayName: 'MiniMax H3 Max',
        kind: 'video',
        capabilities: MINIMAX_H3_MAX_CAPABILITIES,
      },
    ],
    docsHint: '图片模型 ID 如 MiniMax-H3-Image，视频模型 ID 如 MiniMax-H3；中国区使用 api.minimax.cn，海外区可在高级配置改为 https://api.minimax.io/v1。',
    docsUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key',
    recommended: true,
    advancedOnly: false,
    imageCapabilities: BASE_IMAGE_CAPABILITIES,
  },
  {
    id: 'openai-compatible-image',
    name: 'OpenAI 兼容',
    description: 'OpenAI 官方或自建 / 第三方的 OpenAI 兼容图片接口。',
    scenario: '使用 gpt-image-1 / DALL·E 3，或公司自建的兼容网关。',
    providerType: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    authType: 'bearer',
    defaultName: 'OpenAI 兼容',
    defaultImageModel: 'gpt-image-1',
    defaultVideoModel: null,
    knownModels: [
      {
        modelId: 'gpt-image-1',
        displayName: 'GPT Image 1',
        kind: 'image',
        capabilities: GPT_IMAGE_CAPABILITIES,
      },
      {
        modelId: 'dall-e-3',
        displayName: 'DALL·E 3',
        kind: 'image',
        capabilities: DALLE3_CAPABILITIES,
      },
    ],
    docsHint: '兼容网关通常以 /v1 结尾；模型 ID 以服务商文档为准，可在高级配置修改地址和请求头。',
    docsUrl: 'https://platform.openai.com/api-keys',
    recommended: true,
    advancedOnly: false,
    imageCapabilities: BASE_IMAGE_CAPABILITIES,
  },
  {
    id: 'custom',
    name: '自定义',
    description: '协议、地址、认证方式都由自己填。',
    scenario: '上面的预设都不适用，或需要配置其他服务商。',
    providerType: 'openai-compatible',
    baseUrl: '',
    authType: 'bearer',
    defaultName: '自定义服务商',
    defaultImageModel: null,
    defaultVideoModel: null,
    knownModels: [],
    docsHint: '自定义服务商直接打开完整高级表单：API 地址、认证方式、超时、请求头、模型 ID 与能力都要手动填写。',
    recommended: false,
    advancedOnly: true,
    imageCapabilities: BASE_IMAGE_CAPABILITIES,
  },
]

const PRESET_BY_ID = new Map<string, ProviderPreset>(
  PROVIDER_PRESETS.map((preset) => [preset.id, preset]),
)

/** 按 id 取预设；未知 id 返回 null（调用方必须明确报错，不落到默认预设） */
export function getProviderPreset(id: string): ProviderPreset | null {
  return PRESET_BY_ID.get(String(id ?? '').trim()) ?? null
}

/**
 * 从已保存的服务商记录推断快速配置预设。
 * 服务商记录不保存 presetId（旧数据也没有），按名称 / 地址匹配已知服务商；
 * 匹配不到时落到「自定义」，系列模板规则仍然可以按模型 ID 生效。
 */
export function inferProviderPreset(provider: {
  name?: string
  baseUrl?: string
}): ProviderPreset {
  const hay = `${provider.name ?? ''} ${provider.baseUrl ?? ''}`
  const rules: readonly { presetId: ProviderPresetId; pattern: RegExp }[] = [
    { presetId: 'doubao-ark-image', pattern: /volces\.com|volcengine|byteplus|\bdoubao\b|豆包|火山|方舟/i },
    { presetId: 'aliyun-image', pattern: /dashscope|aliyuncs|\baliyun\b|阿里云|百炼|通义|千问|\bqwen\b/i },
    { presetId: 'minimax-image', pattern: /minimax|minimaxi/i },
    { presetId: 'openai-compatible-image', pattern: /api\.openai\.com|\bopenai\b/i },
    { presetId: 'local-openai-image', pattern: /127\.0\.0\.1:11434|127\.0\.0\.1:1234|localhost:11434|localhost:1234|\bollama\b|\blm studio\b/i },
  ]
  for (const rule of rules) {
    if (!rule.pattern.test(hay)) continue
    const preset = getProviderPreset(rule.presetId)
    if (preset) return preset
  }
  return getProviderPreset('custom') ?? PROVIDER_PRESETS[0]!
}

/** 这个预设能否走快速连接（自定义只能走高级表单） */
export function isQuickConnectPreset(preset: ProviderPreset): boolean {
  return !preset.advancedOnly
}

/** 已知模型里的图片模型（按预设顺序） */
export function presetImageModels(preset: ProviderPreset): ProviderPresetModel[] {
  return preset.knownModels.filter((model) => model.kind === 'image')
}

/** 已知模型里的视频模型（按预设顺序） */
export function presetVideoModels(preset: ProviderPreset): ProviderPresetModel[] {
  return preset.knownModels.filter((model) => model.kind === 'video')
}

/** 某类模型的兜底能力：图片用预设登记的图片能力，视频用基础视频能力 */
export function defaultCapabilitiesForKind(
  kind: ModelKindView,
): Partial<ModelCapabilitiesView> {
  return kind === 'video' ? BASE_VIDEO_CAPABILITIES : BASE_IMAGE_CAPABILITIES
}

export interface ModelCapabilityMatch {
  capabilities: Partial<ModelCapabilitiesView>
  source: ModelCapabilityMatchSource
  /** 命中的系列模板 id；预设 / 基础来源为 null */
  familyId: string | null
  /** 命中的系列名称；预设 / 基础来源为 null */
  familyLabel: string | null
}

/**
 * 自动匹配模型能力：精确登记 → 系列模板 → 基础能力。
 *   · 预设里精确登记过的模型 → 用它登记的能力（preset）；
 *   · 未精确登记、但模型 ID 命中官方命名的系列 → 套用系列模板（family）；
 *   · 都不命中 → 图片用预设的图片能力，视频用基础视频能力（base，之后由用户核对）。
 * 规则会按用户选择的模型类型过滤，图片系列模板不会套到视频类型上。
 */
export function matchModelCapabilities(
  preset: ProviderPreset,
  modelId: string,
  kind: ModelKindView,
  providerCapabilities?: Partial<ModelCapabilitiesView> | null,
): ModelCapabilityMatch {
  const id = String(modelId ?? '').trim()
  const known = preset.knownModels.find(
    (model) => model.modelId === id && model.kind === kind,
  )
  let matched: ModelCapabilityMatch
  if (known) {
    matched = {
      capabilities: known.capabilities
        ?? (kind === 'video' ? BASE_VIDEO_CAPABILITIES : preset.imageCapabilities),
      source: 'preset',
      familyId: null,
      familyLabel: null,
    }
  } else {
    const scoped = MODEL_CAPABILITY_FAMILIES.find((rule) => (
      rule.kind === kind
      && rule.presetIds?.includes(preset.id) === true
      && rule.pattern.test(id)
    ))
    const general = scoped ?? MODEL_CAPABILITY_FAMILIES.find((rule) => (
      rule.kind === kind
      && rule.presetIds === undefined
      && rule.pattern.test(id)
    ))
    matched = general
      ? {
        capabilities: general.capabilities,
        source: 'family',
        familyId: general.id,
        familyLabel: general.label,
      }
      : {
        capabilities: kind === 'video' ? BASE_VIDEO_CAPABILITIES : preset.imageCapabilities,
        source: 'base',
        familyId: null,
        familyLabel: null,
      }
  }

  const override = providerCapabilities && typeof providerCapabilities === 'object'
    ? Object.fromEntries(
      Object.entries(providerCapabilities).filter(([, value]) => (
        value !== undefined
        && value !== null
        && !(Array.isArray(value) && value.length === 0)
      )),
    ) as Partial<ModelCapabilitiesView>
    : null
  if (override && Object.keys(override).length > 0) {
    return {
      capabilities: { ...matched.capabilities, ...override },
      source: 'provider',
      familyId: matched.familyId,
      familyLabel: matched.familyLabel,
    }
  }
  return matched
}

/** 兼容旧调用：只取匹配到的能力对象 */
export function quickModelCapabilities(
  preset: ProviderPreset,
  modelId: string,
  kind: ModelKindView,
): Partial<ModelCapabilitiesView> {
  return matchModelCapabilities(preset, modelId, kind).capabilities
}
