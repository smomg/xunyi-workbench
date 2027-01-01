/**
 * openai-compatible 协议适配器。
 *
 * 一个协议覆盖绝大多数 LLM 网关（OpenAI、DeepSeek、Kimi、通义、Ollama、vLLM、各种中转…），
 * 所以「按 protocol 写」能省掉一堆按供应商写的分支。
 */

import type {
  ChatRequest,
  ChatResult,
  ConnectionConfig,
  CredentialResolver,
  LlmAdapter,
  ModelConfig,
} from './types.ts'
import { AdapterError } from './types.ts'
import { errorFromNetwork, errorFromResponse } from './errors.ts'
import mainI18n from '../i18n.ts'

export interface OpenAiCompatibleDeps {
  credentials?: CredentialResolver
  fetchImpl?: typeof fetch
  defaultTimeoutMs?: number
}

function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '')
}

export function buildAuthHeaders(
  conn: ConnectionConfig,
  credential: string | null,
): Record<string, string> {
  const headers: Record<string, string> = { ...(conn.extraHeaders ?? {}) }
  if (conn.authKind === 'none') return headers

  if (!credential) {
    throw new AdapterError({
      message: mainI18n.t('mainAdapters.openaiCompatible.missingCredential', {
        name: conn.name,
        credentialRef: conn.credentialRef ?? mainI18n.t('mainAdapters.common.notSet'),
      }),
      kind: 'needs_input',
      code: 'missingCredential',
    })
  }

  if (conn.authKind === 'bearer') headers['authorization'] = `Bearer ${credential}`
  else headers[conn.authHeader ?? 'x-api-key'] = credential

  return headers
}

/** OpenAI 兼容的 chat/completions 响应最小形状 */
interface ChatCompletionBody {
  choices?: { message?: { content?: string | null } }[]
  usage?: { prompt_tokens?: number; completion_tokens?: number }
}

export function parseChatBody(body: ChatCompletionBody): { text: string; usage?: { inputTokens: number; outputTokens: number } } {
  const text = body?.choices?.[0]?.message?.content
  if (typeof text !== 'string') {
    throw new AdapterError({
      message: mainI18n.t('mainAdapters.openaiCompatible.badResponse'),
      kind: 'needs_input',
      code: 'badResponse',
    })
  }
  const u = body.usage
  const usage = u
    ? { inputTokens: Number(u.prompt_tokens ?? 0), outputTokens: Number(u.completion_tokens ?? 0) }
    : undefined
  return { text, usage }
}

export function createOpenAiCompatibleLlm(
  conn: ConnectionConfig,
  deps: OpenAiCompatibleDeps = {},
): LlmAdapter {
  const doFetch = deps.fetchImpl ?? fetch
  const timeoutDefault = deps.defaultTimeoutMs ?? 120_000
  let cachedCredential: string | null | undefined

  async function credential(): Promise<string | null> {
    if (cachedCredential !== undefined) return cachedCredential
    cachedCredential = conn.credentialRef && deps.credentials
      ? await deps.credentials.resolve(conn.credentialRef)
      : null
    return cachedCredential
  }

  async function request(path: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
    const url = joinUrl(conn.baseUrl, path)
    let res: Response
    try {
      res = await doFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
    } catch (e) {
      throw errorFromNetwork(e, url)
    }
    const text = await res.text()
    if (!res.ok) throw errorFromResponse(res.status, text, res.headers)
    try {
      return JSON.parse(text) as unknown
    } catch {
      throw new AdapterError({
        message: mainI18n.t('mainAdapters.openaiCompatible.badJson', { body: text.slice(0, 200) }),
        kind: 'needs_input',
        code: 'badJson',
        status: res.status,
      })
    }
  }

  return {
    protocol: 'openai-compatible',

    async chat(model: ModelConfig, req: ChatRequest): Promise<ChatResult> {
      if (model.kind !== 'llm') {
        throw new AdapterError({
          message: mainI18n.t('mainAdapters.openaiCompatible.wrongModelKind', {
            name: model.name,
            kind: model.kind,
          }),
          kind: 'needs_input',
          code: 'wrongModelKind',
        })
      }

      const headers: Record<string, string> = {
        'content-type': 'application/json',
        ...buildAuthHeaders(conn, await credential()),
      }

      const payload: Record<string, unknown> = {
        model: model.modelId,
        messages: req.messages,
        stream: false,
      }
      if (req.temperature !== undefined) payload.temperature = req.temperature
      if (req.maxTokens !== undefined) payload.max_tokens = req.maxTokens
      if (req.json) payload.response_format = { type: 'json_object' }

      const started = Date.now()
      const body = (await request(
        'chat/completions',
        { method: 'POST', headers, body: JSON.stringify(payload) },
        req.timeoutMs ?? timeoutDefault,
      )) as ChatCompletionBody

      const parsed = parseChatBody(body)
      return {
        text: parsed.text,
        usage: parsed.usage,
        elapsedMs: Date.now() - started,
        raw: body,
      }
    },

    async listModels(): Promise<string[]> {
      const headers = buildAuthHeaders(conn, await credential())
      const body = (await request('models', { method: 'GET', headers }, 30_000)) as {
        data?: { id?: string }[]
      }
      return (body?.data ?? []).map((m) => String(m.id ?? '')).filter(Boolean)
    },
  }
}
