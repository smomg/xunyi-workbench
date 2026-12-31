/**
 * 资料写操作的错误 —— 每种失败一个稳定的 `code`，界面按 code 决定怎么提示。
 *
 * IPC 层会把 `code` 一起送到 Renderer（main/index.ts + preload），
 * 所以界面不必去认错误文案。
 */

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
  return new DocEditError('fieldRequired', `缺少必填字段：${label}（${key}）`, {
    category: categoryLabel,
    field: key,
    label,
  })
}

/** 引用字段指向的对象不存在 */
export function refNotFound(field: string, value: string, target: string): DocEditError {
  return new DocEditError('refNotFound', `引用不存在：${field}=${value}（找不到这条${target}）`, {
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
    `这条资料在你编辑期间被改过（库里的 updated_at=${current}，你保存时基于 ${expected}）；没有写入，请重新载入后再改`,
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
  const parts = counts.map((c) => `${c.label} ${c.count}`).join('、')
  return new DocEditError(
    'referenced',
    `不能删除：${categoryLabel} ${bizId} 仍被 ${total} 处引用（${parts}）。先删掉这些引用再试`,
    { bizId, total, counts },
  )
}

/** 这一分类不支持写 */
export function unsupported(category: string, what: string): DocEditError {
  return new DocEditError(
    'unsupportedCategory',
    `${category} 不支持${what}（导入记录只记录导入过程，不是业务资料）`,
    { category, what },
  )
}

/** 字段名不在可编辑字段表里 */
export function badField(categoryLabel: string, key: string): DocEditError {
  return new DocEditError('badField', `${categoryLabel} 没有可编辑字段 ${key}`, { field: key })
}

/** 取值不合法（数字列写进了文字 / 枚举值不在允许范围） */
export function badValue(key: string, value: string, allowed?: readonly string[]): DocEditError {
  return new DocEditError(
    'badValue',
    allowed && allowed.length > 0
      ? `字段 ${key} 的取值不合法：${value}（允许：${allowed.join(' / ')}）`
      : `字段 ${key} 的取值不合法：${value}`,
    { field: key, value, allowed },
  )
}

/** 找不到要改/删的那条资料 */
export function notFound(categoryLabel: string, bizId: string): DocEditError {
  return new DocEditError('notFound', `找不到资料：${categoryLabel} / ${bizId}`, { bizId })
}

/** 单例对象已经有了（项目） */
export function alreadyExists(categoryLabel: string, bizId: string): DocEditError {
  return new DocEditError(
    'alreadyExists',
    `${categoryLabel}是单例，库里已经有 ${bizId}；请改它，不要再建一条`,
    { bizId },
  )
}

/** 这一类资料不允许删（项目是单例） */
export function notDeletable(categoryLabel: string, reason: string): DocEditError {
  return new DocEditError('notDeletable', `${categoryLabel}不能删除：${reason}`, { reason })
}
