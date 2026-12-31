/**
 * llmApi —— 文本模型通道的对外入口（连通性自检用）。
 *
 * 真正的拆镜在（已隔离的）legacy/split.ts 里，它走 project/llm.ts。
 */

import { chat, ping, target } from '../project/llm.ts'

export const llmApi = {
  /** 当前用哪个供应商 / 哪个模型（界面显示用） */
  async info(): Promise<{ label: string; model: string; credentialRef: string; baseUrl: string }> {
    const t = target()
    return {
      label: t.label,
      model: t.model.modelId,
      credentialRef: t.conn.credentialRef ?? '',
      baseUrl: t.conn.baseUrl,
    }
  },

  /** 一句话往返，验证 key 真的能用 */
  async ping(): Promise<{ ok: boolean; model: string; reply: string; elapsedMs: number }> {
    return ping()
  },

  /** 通用 chat（给将来的对话式功能留口） */
  async complete(req: { messages: { role: 'system' | 'user' | 'assistant'; content: string }[]; json?: boolean }): Promise<{ text: string; elapsedMs: number }> {
    const r = await chat({ messages: req.messages, json: req.json, maxTokens: 4000, timeoutMs: 120_000 })
    return { text: r.text, elapsedMs: r.elapsedMs }
  },
}
