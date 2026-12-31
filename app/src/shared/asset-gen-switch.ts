/**
 * UI-07「更换资产」的纯逻辑（B-05 / 讨论8 §4.4）。
 *
 * 放在 shared 是因为它只判断「当前提示词是否被用户手改过」，
 * 不碰 db / fs，也不依赖 React；渲染层与自检脚本用同一套判定。
 */

import type { PromptSource } from './ipc-contract.ts'

/**
 * 当前提示词是否已经偏离初始草稿（用户手改过）。
 *
 * 两个信号任一成立：
 *   · 来源被标记为 manual（用户在编辑框里改过）；
 *   · 文本与初始草稿不同（恢复初稿 / 切来源之后仍可能留下的差异）。
 */
export function isPromptHandEdited(
  prompt: string,
  initialPrompt: string,
  source: PromptSource,
): boolean {
  return source === 'manual' || String(prompt ?? '').trim() !== String(initialPrompt ?? '').trim()
}
