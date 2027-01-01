/**
 * 服务商错误分类补充 —— E12 第六轮表 3 + 《总体设计》4.1。
 *
 * 只做**判据**，不改状态机：
 *   INSUFFICIENT_BALANCE  余额不足 → 暂停该服务商相关任务（HTTP 402 或响应体含 balance/quota/余额/欠费）
 *   CONTENT_REJECTED      内容审核拒绝 → 明确显示服务商拒绝
 *   RESULT_EXPIRED        结果已过期（仅当服务商登记了保留期限且结果地址回 404/410，见 download.ts）
 *
 * 判不出来的保持各适配器现有分类，**不猜**。
 */

import mainI18n from '../i18n.ts'

/**
 * 任务书规定的固定文案（用户可见，不改写）。
 * 保留原导出常量供旧测试比对；运行时请走下面的 i18n 函数，
 * 文案复用已迁移的 mainProviders.openaiImage.* key，避免重复定义。
 */
export const INSUFFICIENT_BALANCE_MESSAGE = 'API 余额不足，请充值后重试；已暂停该服务商的后续提交'

/** 内容被拒绝的文案前缀（兼容旧测试；运行时请用 contentRejectedMessage） */
export const CONTENT_REJECTED_MESSAGE = '服务商拒绝生成：内容被拒绝'

/** 运行时余额不足文案（mainI18n 跟随当前语言） */
export function insufficientBalanceMessage(): string {
  return mainI18n.t('mainProviders.openaiImage.insufficientBalance')
}

/** 运行时内容拒绝文案（mainI18n 跟随当前语言） */
export function contentRejectedMessage(status: number, suffix = ''): string {
  return mainI18n.t('mainProviders.openaiImage.contentRejected', { status, suffix })
}

/** 余额不足的响应体特征（大小写不敏感） */
const BALANCE_RE = /insufficient[_\s-]?balance|balance[_\s-]?insufficient|quota|余额|欠费/i

/** 内容审核拒绝的响应体特征 —— 必须有明确信号才算，不能把普通 400 也归进来 */
const CONTENT_REJECTED_RE =
  /content[_\s-]?policy|content[_\s-]?filter|moderation|safety[_\s-]?system|sensitive|审核未通过|内容违规|内容被拒绝|违反.{0,6}政策/i

/** 402 一律余额不足；其余状态看响应体是否提到余额 / 配额 */
export function looksLikeInsufficientBalance(status: number, bodyText: string): boolean {
  if (status === 402) return true
  return BALANCE_RE.test(String(bodyText ?? ''))
}

/**
 * 内容审核拒绝：只认 400 / 403 / 422 / 451（不含鉴权与限流），
 * 且响应体有明确的 content policy / moderation / 审核 信号。
 */
export function looksLikeContentRejected(status: number, bodyText: string): boolean {
  if (status !== 400 && status !== 403 && status !== 422 && status !== 451) return false
  return CONTENT_REJECTED_RE.test(String(bodyText ?? ''))
}
