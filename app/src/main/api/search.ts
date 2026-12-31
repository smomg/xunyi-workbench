/**
 * searchApi —— UI-15 §21 全局搜索的应用层入口。
 *
 * 只做参数透传；跨项目只读聚合在 `main/search/global.ts`。不写库、不刷新任务状态。
 */

import type { GlobalSearchResult } from '../../shared/ipc-contract.ts'
import { globalSearch } from '../search/global.ts'

export const searchApi = {
  global(req: { keyword: string; limit?: number }): GlobalSearchResult {
    return globalSearch(String(req.keyword ?? ''), req.limit)
  },
}
