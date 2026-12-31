/**
 * 全局搜索的数据入口（Renderer 侧）。
 *
 * 只负责调主进程只读查询并把结果分组；组件 `ui/GlobalSearch` 保持纯展示。
 */

import type { GlobalSearchHit } from '@shared/ipc-contract'
import { groupSearchHits, type SearchGroup } from './ui/global-search-logic'

export type GlobalSearchItem = GlobalSearchHit

export interface GlobalSearchData {
  keyword: string
  groups: SearchGroup<GlobalSearchItem>[]
  total: number
  truncated: boolean
}

export async function runGlobalSearch(keyword: string, limit = 60): Promise<GlobalSearchData> {
  const kw = keyword.trim()
  if (!kw) return { keyword: '', groups: [], total: 0, truncated: false }
  const result = await window.api.query('search.global', { keyword: kw, limit })
  return {
    keyword: result.keyword,
    groups: groupSearchHits(result.hits),
    total: result.hits.length,
    truncated: result.truncated,
  }
}
