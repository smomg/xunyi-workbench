/**
 * 模型可用性五态 —— 图片（UI-07）与视频（UI-09）共用同一套映射。
 *
 * 只读 `providers.json` 记录 + 凭据库 + 暂停列表：
 *   可用 / 未配置 API / 配置错误 / 暂不可用 / 能力信息未知。
 *
 * **不按模型名称猜**（R-017）：状态只来自配置与用户登记的能力。
 * 本文件是纯函数，不碰 electron / 数据库 / 网络。
 */

import type { ModelRecord, ProviderRecord } from './config.ts'
import mainI18n from '../i18n.ts'

export type ModelStateStatus =
  | 'available'
  | 'notConfigured'
  | 'configError'
  | 'unavailable'
  | 'capabilityUnknown'

export interface ModelStateInput {
  /** providers.json 里的服务商记录；程序内注册（内置 / 测试适配器）没有记录时为 null */
  provider: ProviderRecord | null
  /** providers.json 里该模型的记录（没登记时为 null） */
  model: ModelRecord | null
  /** 凭据库里已有该服务商的 API Key（authType=none 时用不到） */
  hasApiKey: boolean
  /** 服务商因余额不足被暂停（settings.pausedProviders） */
  paused: boolean
}

export interface ModelState {
  status: ModelStateStatus
  /** 状态原因：非 available 时给界面显示并决定「前往模型与 API 设置」的文案 */
  reason: string | null
}

/**
 * 五态映射（与 U09-01 视频侧完全同口径；图片侧 B-21 复用）。
 */
export function modelStateOf(input: ModelStateInput): ModelState {
  const { provider, model, hasApiKey, paused } = input
  // 程序内注册、providers.json 里没有记录：注册即代表配置完整（内置 / 测试适配器）
  if (!provider) return { status: 'available', reason: null }
  if (paused) {
    return {
      status: 'unavailable',
      reason: mainI18n.t('mainProviderState.modelState.reason.paused', { name: provider.name }),
    }
  }
  if (!String(provider.baseUrl ?? '').trim()) {
    return {
      status: 'configError',
      reason: mainI18n.t('mainProviderState.modelState.reason.missingBaseUrl', { name: provider.name }),
    }
  }
  if (provider.authType === 'bearer' && !String(provider.credentialRef ?? '').trim()) {
    return {
      status: 'notConfigured',
      reason: mainI18n.t('mainProviderState.modelState.reason.missingCredentialRef', { name: provider.name }),
    }
  }
  if (provider.authType === 'bearer' && !hasApiKey) {
    return {
      status: 'notConfigured',
      reason: mainI18n.t('mainProviderState.modelState.reason.missingApiKey', { name: provider.name }),
    }
  }
  const lastTest = provider.lastTest
  if (lastTest && !lastTest.ok) {
    const message = lastTest.message
      ? mainI18n.t('mainProviderState.modelState.reason.connectionTestFailedDetail', { message: lastTest.message })
      : mainI18n.t('mainProviderState.modelState.reason.connectionTestFailed')
    // 认证类 → 还是「未配置 API」；服务商侧不可用 → 暂不可用；其余算配置错误
    if (lastTest.category === 'auth') return { status: 'notConfigured', reason: message }
    if (lastTest.category === 'unavailable') return { status: 'unavailable', reason: message }
    return { status: 'configError', reason: message }
  }
  if (model?.disabled) {
    return {
      status: 'unavailable',
      reason: mainI18n.t('mainProviderState.modelState.reason.modelDisabled'),
    }
  }
  // 手动登记的能力还没校验 → 能力未知，不猜（用户去设置里核对并校验）
  if (model && model.capabilitySource === 'manual' && !model.capabilityVerified) {
    return {
      status: 'capabilityUnknown',
      reason: mainI18n.t('mainProviderState.modelState.reason.capabilityUnverified'),
    }
  }
  return { status: 'available', reason: null }
}
