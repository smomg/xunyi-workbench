/**
 * 适配器注册表 —— 加新协议 = 注册一个工厂，不写 if/else 分支。
 *
 * 这是架构守则第 7 条「外部协议走注册表，不写死分支」的落地。
 */

import type { ConnectionConfig, CredentialResolver, LlmAdapter, Protocol } from './types.ts'
import { AdapterError } from './types.ts'
import { createOpenAiCompatibleLlm } from './openai-compatible.ts'
import mainI18n from '../i18n.ts'

export interface AdapterDeps {
  credentials?: CredentialResolver
  fetchImpl?: typeof fetch
  defaultTimeoutMs?: number
}

/** 协议 → LLM 工厂 */
export type LlmFactory = (conn: ConnectionConfig, deps: AdapterDeps) => LlmAdapter

const llmFactories = new Map<Protocol, LlmFactory>()

export function registerLlmAdapter(protocol: Protocol, factory: LlmFactory): void {
  llmFactories.set(protocol, factory)
}

export function registeredProtocols(): Protocol[] {
  return [...llmFactories.keys()]
}

export class UnknownProtocolError extends AdapterError {
  constructor(protocol: string) {
    super({
      message: mainI18n.t('mainAdapters.registry.unknownProtocol', {
        protocol,
        registered: registeredProtocols().join(', ') || mainI18n.t('mainAdapters.common.none'),
      }),
      kind: 'needs_input',
      code: 'unknownProtocol',
    })
    this.name = 'UnknownProtocolError'
  }
}

export function createLlmAdapter(conn: ConnectionConfig, deps: AdapterDeps = {}): LlmAdapter {
  const factory = llmFactories.get(conn.protocol)
  if (!factory) throw new UnknownProtocolError(conn.protocol)
  return factory(conn, deps)
}

// 内置注册：openai-compatible 一装，覆盖绝大多数网关
registerLlmAdapter('openai-compatible', (conn, deps) => createOpenAiCompatibleLlm(conn, deps))
