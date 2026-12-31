/**
 * 资料详情「相关提示词」—— 只读。
 *
 * 资料管理在角色 / 场景 / 道具详情里列出归属这个对象的提示词（doc_prompt）。
 * 只认 owner_type = character / scene / prop；其他分类（分镜 / 提示词自身 / 关系…）
 * 没有这个面板，直接报错，避免界面传错分类时静默返回空。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { DocRelatedPrompt, DocRelatedPromptCategory } from '@shared/ipc-contract'

/** 允许查询「相关提示词」的分类 */
const ALLOWED: readonly DocRelatedPromptCategory[] = ['character', 'scene', 'prop']

function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v)
}

export function relatedPrompts(
  db: DatabaseSync,
  opts: { category: DocRelatedPromptCategory; bizId: string },
): DocRelatedPrompt[] {
  const category = str(opts.category).trim() as DocRelatedPromptCategory
  if (!ALLOWED.includes(category)) {
    throw new Error(
      `未知资料分类：${category || '（空）'}；相关提示词只支持角色 / 场景 / 道具`,
    )
  }
  const bizId = str(opts.bizId).trim()
  if (!bizId) throw new Error('缺少资料 ID')

  const rows = db
    .prepare(
      `SELECT biz_id, prompt_type, purpose, content, updated_at
       FROM doc_prompt
       WHERE owner_type = ? AND owner_biz_id = ? AND deleted_at IS NULL
       ORDER BY id`,
    )
    .all(category, bizId) as {
      biz_id?: string
      prompt_type?: string | null
      purpose?: string | null
      content?: string | null
      updated_at?: number | null
    }[]

  return rows.map((r) => ({
    bizId: str(r.biz_id),
    promptType: str(r.prompt_type),
    purpose: r.purpose === null || r.purpose === undefined ? null : String(r.purpose),
    content: str(r.content),
    updatedAt: Number(r.updated_at) || 0,
  }))
}
