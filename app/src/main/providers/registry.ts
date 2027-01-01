/**
 * 服务商注册表 —— 9.7「新模型扩展不得要求重写核心业务」。
 *
 * 新服务商 = 新适配器 + 注册一行；任务执行层只认 `ProviderAdapter`，
 * 不写任何 `if (providerId === ...)` 分支（架构守则第 7 条）。
 *
 * v1 只有 mock；真实适配器后续注册进来即可，链路不变。
 */

import type { ProviderAdapter, ProviderInfo } from './types.ts'
import { MockAdapter } from './mock.ts'
import mainI18n from '../i18n.ts'

const registry = new Map<string, ProviderAdapter>()

/** 注册（同 ID 覆盖：热更新/测试重置用） */
export function registerProvider(adapter: ProviderAdapter): void {
  const id = adapter.providerId
  if (!id) throw new Error(mainI18n.t('mainProviderState.registry.adapterMissingProviderId'))
  registry.set(id, adapter)
}

export function unregisterProvider(providerId: string): boolean {
  return registry.delete(providerId)
}

/** 取适配器；没注册 → 明确报错，不返回假成功 */
export function getProvider(providerId: string): ProviderAdapter {
  const a = registry.get(providerId)
  if (!a) {
    throw new Error(mainI18n.t('mainProviderState.registry.providerNotFound', {
      providerId,
      registered: [...registry.keys()].join(', ') || mainI18n.t('mainProviders.fallback.none'),
    }))
  }
  return a
}

export function hasProvider(providerId: string): boolean {
  return registry.has(providerId)
}

export function listProviders(): ProviderInfo[] {
  return [...registry.values()].map((a) => a.getProviderInfo())
}

/** 进程内共享的 mock 实例：测试改它的行为/读它的并发统计 */
export const mockAdapter = new MockAdapter()
registerProvider(mockAdapter)
