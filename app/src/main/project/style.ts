/**
 * 项目画面定调 —— 全项目一套，资产图的提示词都从它起步。
 *
 * 存 `project.style_json`（形态多变的 JSON，不占列）；读的时候缺什么补什么，
 * 所以空库也有可用默认值，界面不用自己兜底。
 */

import type { DatabaseSync } from 'node:sqlite'
import type { ProjectStyle } from '@shared/ipc-contract'
import { withTransaction } from '../db/change-log.ts'
import mainI18n from '../i18n.ts'

export type { ProjectStyle }

/** 空库时的默认定调（只有这几个字段，别加） */
export const DEFAULT_PROJECT_STYLE: ProjectStyle = {
  genre: '',
  get texture(): string { return mainI18n.t('mainProjectCore.style.defaults.texture') },
  get lighting(): string { return mainI18n.t('mainProjectCore.style.defaults.lighting') },
  color: '',
  lens: '',
  get negative(): string { return mainI18n.t('mainProjectCore.style.defaults.negative') },
}

const FIELDS = ['genre', 'texture', 'lighting', 'color', 'lens', 'negative'] as const

/**
 * 白名单归一：只认这六个字段，非字符串忽略。
 * 字段存在但是空串 → **保留空串**（用户清空了，不该被默认值盖回去）。
 */
function normalize(raw: unknown): ProjectStyle {
  const out: ProjectStyle = { ...DEFAULT_PROJECT_STYLE }
  const o = (raw ?? {}) as Record<string, unknown>
  for (const k of FIELDS) {
    const v = o[k]
    if (typeof v === 'string') out[k] = v
  }
  return out
}

/** 读定调；缺字段给默认值，坏 JSON 也退回默认值 */
export function getProjectStyle(db: DatabaseSync): ProjectStyle {
  const row = db.prepare(`SELECT style_json FROM project WHERE id = 1`).get() as
    | { style_json: string | null }
    | undefined
  if (!row?.style_json) return { ...DEFAULT_PROJECT_STYLE }
  try {
    return normalize(JSON.parse(row.style_json))
  } catch {
    return { ...DEFAULT_PROJECT_STYLE }
  }
}

/** 写定调（事务化 + change_log） */
export function saveProjectStyle(db: DatabaseSync, style: ProjectStyle): ProjectStyle {
  const next = normalize(style)
  return withTransaction(
    db,
    { actor: 'user', note: mainI18n.t('mainProjectCore.style.saveNote') },
    (tx) => {
      const before = getProjectStyle(db)
      const info = db.prepare(`UPDATE project SET style_json = ? WHERE id = 1`).run(JSON.stringify(next))
      if (Number(info.changes) === 0) {
        throw new Error(mainI18n.t('mainProjectCore.style.notInitialized'))
      }
      tx.record({
        op: 'style-save',
        entity: 'project',
        entityId: 1,
        before,
        after: next,
      })
      return next
    },
  )
}
