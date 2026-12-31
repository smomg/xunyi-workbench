/**
 * 资料写操作的「分类 ↔ 表」映射。
 *
 * 表结构与列白名单直接复用导入内核的 `TABLE_SPEC`（纯数据，不含行为），
 * 避免两处各抄一份列名后各自漂移。
 */

import type { DocCategory } from '@shared/ipc-contract'
import type { DocObjectType } from '../doc-import/types.ts'
import { TABLE_SPEC } from '../doc-import/types.ts'
import { CATEGORY_LABEL } from '../doc-query/labels.ts'

/** 资料分类 → 交换模型的对象类型（import 不是资料对象） */
export const TYPE_OF: Record<DocCategory, DocObjectType | null> = {
  project: 'Project',
  episode: 'Episode',
  script: 'Script',
  scene_occurrence: 'SceneOccurrence',
  character: 'Character',
  scene: 'Scene',
  prop: 'Prop',
  shot: 'Shot',
  prompt: 'Prompt',
  relationship: 'Relationship',
  issue: 'Issue',
  import: null,
}

export interface CategoryMeta {
  category: DocCategory
  /** 中文名（错误信息与 change_log 用） */
  label: string
  type: DocObjectType
  table: string
  /** 可写列（不含 biz_id / 时间戳） */
  columns: readonly string[]
  /** 以 JSON 文本存的列 */
  jsonColumns: readonly string[]
  /**
   * 版本列：普通资料表是 `updated_at`；
   * `doc_relationship` 是不可变边（改了就删了重建），没有 updated_at，用 created_at。
   */
  stampColumn: 'updated_at' | 'created_at'
}

const KNOWN: Record<Exclude<DocCategory, 'import'>, CategoryMeta> = (() => {
  const cats = [
    'project', 'episode', 'script', 'scene_occurrence', 'character',
    'scene', 'prop', 'shot', 'prompt', 'relationship', 'issue',
  ] as const satisfies readonly Exclude<DocCategory, 'import'>[]
  const out = {} as Record<Exclude<DocCategory, 'import'>, CategoryMeta>
  for (const category of cats) {
    const type = TYPE_OF[category] as DocObjectType
    const spec = TABLE_SPEC[type]
    out[category] = {
      category,
      label: CATEGORY_LABEL[category],
      type,
      table: spec.table,
      columns: spec.columns,
      jsonColumns: spec.jsonColumns,
      stampColumn: category === 'relationship' ? 'created_at' : 'updated_at',
    }
  }
  return out
})()

/** 取分类元信息；import 等不可写分类抛错由调用方先判断 */
export function metaOf(category: DocCategory): CategoryMeta | null {
  if (category === 'import') return null
  return KNOWN[category] ?? null
}

/** 表里的行（列名 = E14-A 的 snake_case） */
export type DbRow = Record<string, unknown>
