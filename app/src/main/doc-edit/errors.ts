/**
 * 资料写操作的错误 —— 每种失败一个稳定的 `code`，界面按 code 决定怎么提示。
 *
 * IPC 层会把 `code` 一起送到 Renderer（main/index.ts + preload），
 * 所以界面不必去认错误文案。
 */

import mainI18n from '../i18n.ts'
import { listSeparator } from '../doc-query/labels.ts'

export class DocEditError extends Error {
  readonly code: string
  /** `referenced` 时带引用计数；`editConflict` 时带当前值与期望值 */
  readonly detail: Record<string, unknown>

  constructor(code: string, message: string, detail: Record<string, unknown> = {}) {
    super(message)
    this.name = 'DocEditError'
    this.code = code
    this.detail = detail
  }
}

/** 缺必填（E14-A） */
export function fieldRequired(categoryLabel: string, key: string, label: string): DocEditError {
  return new DocEditError('fieldRequired', mainI18n.t('mainDocEdit.errors.fieldRequired', { label, key }), {
    category: categoryLabel,
    field: key,
    label,
  })
}

/** 引用字段指向的对象不存在 */
export function refNotFound(field: string, value: string, target: string): DocEditError {
  return new DocEditError('refNotFound', mainI18n.t('mainDocEdit.errors.refNotFound', { field, value, target }), {
    field,
    value,
    target,
  })
}

/** 编辑期间被改过：不写库 */
export function editConflict(
  expected: number,
  current: number,
  bizId: string,
): DocEditError {
  return new DocEditError(
    'editConflict',
    mainI18n.t('mainDocEdit.errors.editConflict', { current, expected }),
    { expected, current, bizId },
  )
}

/** 仍被引用，不能删 */
export function referenced(
  categoryLabel: string,
  bizId: string,
  counts: { label: string; count: number }[],
): DocEditError {
  const total = counts.reduce((n, c) => n + c.count, 0)
  const parts = counts.map((c) => `${c.label} ${c.count}`).join(listSeparator())
  return new DocEditError(
    'referenced',
    mainI18n.t('mainDocEdit.errors.referenced', { categoryLabel, bizId, total, parts }),
    { bizId, total, counts },
  )
}

/** 这一分类不支持写 */
export function unsupported(category: string, what: string): DocEditError {
  return new DocEditError(
    'unsupportedCategory',
    mainI18n.t('mainDocEdit.errors.unsupported', { category, what }),
    { category, what },
  )
}

/** 字段名不在可编辑字段表里 */
export function badField(categoryLabel: string, key: string): DocEditError {
  return new DocEditError('badField', mainI18n.t('mainDocEdit.errors.badField', { categoryLabel, key }), {
    field: key,
  })
}

/** 取值不合法（数字列写进了文字 / 枚举值不在允许范围） */
export function badValue(key: string, value: string, allowed?: readonly string[]): DocEditError {
  const message = allowed && allowed.length > 0
    ? mainI18n.t('mainDocEdit.errors.badValueAllowed', {
        key,
        value,
        allowed: allowed.join(' / '),
      })
    : mainI18n.t('mainDocEdit.errors.badValue', { key, value })
  return new DocEditError(
    'badValue',
    message,
    { field: key, value, allowed },
  )
}

/** 找不到要改/删的那条资料 */
export function notFound(categoryLabel: string, bizId: string): DocEditError {
  return new DocEditError('notFound', mainI18n.t('mainDocEdit.errors.notFound', { categoryLabel, bizId }), {
    bizId,
  })
}

/** 单例对象已经有了（项目） */
export function alreadyExists(categoryLabel: string, bizId: string): DocEditError {
  return new DocEditError(
    'alreadyExists',
    mainI18n.t('mainDocEdit.errors.alreadyExists', { categoryLabel, bizId }),
    { bizId },
  )
}

/** 这一类资料不允许删（项目是单例） */
export function notDeletable(categoryLabel: string, reason: string): DocEditError {
  return new DocEditError('notDeletable', mainI18n.t('mainDocEdit.errors.notDeletable', { categoryLabel, reason }), {
    reason,
  })
}
