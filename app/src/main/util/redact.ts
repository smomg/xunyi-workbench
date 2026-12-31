/**
 * 脱敏 —— 日志 / 诊断包 / 错误提示共用（讨论20 R-018、UI-13 安全 13.1）。
 *
 * 只做**文本级**兜底：调用方仍然不许主动把 Key 传进来。
 */

const BEARER = /Bearer\s+[A-Za-z0-9._~+/=-]+/gi
const SK_KEY = /\bsk-[A-Za-z0-9_-]{4,}\b/g
const KV = /("?(?:api[_-]?key|authorization|access[_-]?key|secret[_-]?key|token|password)"?\s*[:=]\s*")[^"]+(")/gi

export function redactSecrets(text: string): string {
  return String(text ?? '')
    .replace(BEARER, 'Bearer ***')
    .replace(SK_KEY, 'sk-***')
    .replace(KV, '$1***$2')
}

/** 单行化并截断：日志一条一行，避免注入假日志行 */
export function sanitizeLogText(text: string, max = 2_000): string {
  const oneLine = String(text ?? '').replace(/[\r\n\u2028\u2029]+/g, ' ')
  const redacted = redactSecrets(oneLine)
  return redacted.length > max ? redacted.slice(0, max) + '…' : redacted
}
