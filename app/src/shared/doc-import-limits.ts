/**
 * 资料导入单文件大小上限（A-19 / UI-05 §8.4）。
 *
 * 设计原文：文件大小限制**由系统配置决定**，界面显示「当前允许的最大文件大小」。
 * 因此默认值、可配范围与文案格式化只在这里定义一次：
 *   - 主进程 `api/docImport` 校验读系统设置 `docImportMaxBytes`；
 *   - 界面导入向导显示同一个生效值；
 *   - 设置页按这里的范围校验。
 * 三处共用本文件，禁止再各自写 `8 * 1024 * 1024`。
 */

/** 默认 8 MB（与设计原文一致） */
export const DOC_IMPORT_MAX_BYTES_DEFAULT = 8 * 1024 * 1024
/** 可配下限 1 MB（再小连标准资料包都放不下） */
export const DOC_IMPORT_MAX_BYTES_MIN = 1 * 1024 * 1024
/** 可配上限 128 MB（资料包是文本 / 表格，不是媒体文件） */
export const DOC_IMPORT_MAX_BYTES_MAX = 128 * 1024 * 1024

const MB = 1024 * 1024

/** 设置文件脏值回落默认值，超范围夹到 1–128 MB（不因坏设置卡住导入） */
export function normalizeDocImportMaxBytes(raw: unknown): number {
  const n = Number(raw)
  if (!Number.isFinite(n)) return DOC_IMPORT_MAX_BYTES_DEFAULT
  const bytes = Math.floor(n)
  if (bytes < DOC_IMPORT_MAX_BYTES_MIN) return DOC_IMPORT_MAX_BYTES_MIN
  if (bytes > DOC_IMPORT_MAX_BYTES_MAX) return DOC_IMPORT_MAX_BYTES_MAX
  return bytes
}

/** 字节 → 「8 MB」/「1.5 MB」；用于界面文案与主进程错误信息，保证两边措辞一致 */
export function formatDocImportMaxBytes(bytes: number): string {
  const mb = normalizeDocImportMaxBytes(bytes) / MB
  return Number.isInteger(mb) ? `${mb} MB` : `${mb.toFixed(1)} MB`
}

/** 单文件超限时的统一提示（主进程抛错 / 文件行失败信息都用它） */
export function docImportTooLargeMessage(bytes: number): string {
  return `文件超过 ${formatDocImportMaxBytes(bytes)}，拒绝导入`
}
