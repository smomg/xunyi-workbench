/**
 * 文本模型通道 —— 唯一一处「读凭据 + 建适配器 + 发一次 chat」。
 *
 * 架构守则：外部协议走注册表；凭据只从凭据库来，绝不存明文。
 * 现在只有一个内置目标（DeepSeek，openai-compatible），
 * 但走的是 registry，将来换厂商只改 `target()`。
 */

import type { ChatRequest, ChatResult, ConnectionConfig, CredentialResolver, ModelConfig } from '../adapters/types.ts'
import { createLlmAdapter } from '../adapters/registry.ts'
import { getSecretStore, secretResolver } from '../secrets/store.ts'
import mainI18n from '../i18n.ts'

export class LlmError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'LlmError'
    this.code = code
  }
}

export interface LlmTarget {
  label: string
  conn: ConnectionConfig
  model: ModelConfig
  credentials: CredentialResolver
}

/** 内置目标：DeepSeek。凭据键名 `deepseek.apiKey`（在「设置」里填） */
export function target(): LlmTarget {
  let credentials: CredentialResolver
  try {
    credentials = secretResolver(getSecretStore())
  } catch {
    throw new LlmError(
      'noSecretStore',
      mainI18n.t('mainProjectCore.llm.secretStoreUnavailable'),
    )
  }

  const conn: ConnectionConfig = {
    name: 'DeepSeek',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com',
    authKind: 'bearer',
    credentialRef: 'deepseek.apiKey',
  }

  return {
    label: 'DeepSeek',
    conn,
    credentials,
    model: {
      name: 'DeepSeek',
      modelId: 'deepseek-chat',
      kind: 'llm',
      capability: {
        fromText: true,
        fromImage: false,
      },
    },
  }
}

/** 发一次 chat。没配 key 时给出人话。 */
export async function chat(req: ChatRequest): Promise<ChatResult & { model: string }> {
  const t = target()
  const has = await t.credentials.resolve(t.conn.credentialRef ?? '')
  if (!has) {
    throw new LlmError(
      'noKey',
      mainI18n.t('mainProjectCore.llm.missingKey', {
        label: t.label,
        credentialRef: t.conn.credentialRef ?? '',
      }),
    )
  }
  const adapter = createLlmAdapter(t.conn, { credentials: t.credentials })
  const r = await adapter.chat(t.model, req)
  return { ...r, model: t.model.modelId }
}

/** 连通性自检：一句话往返 */
export async function ping(): Promise<{ ok: boolean; model: string; reply: string; elapsedMs: number }> {
  const r = await chat({
    messages: [{ role: 'user', content: '只回复两个字：收到' }],
    maxTokens: 8,
    temperature: 0,
    timeoutMs: 30_000,
  })
  return { ok: true, model: r.model, reply: r.text.trim(), elapsedMs: r.elapsedMs }
}
