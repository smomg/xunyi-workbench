/**
 * 新建 / 重命名项目的名称校验 —— **主进程与界面共用同一套规则与文案**。
 *
 * 规则来自 `界面设计讨论4.txt` §3.2 A：
 *   1. 去除首尾空格后校验
 *   2. 不允许为空
 *   3. 最多 50 个 Unicode 字符
 *   4. 不允许包含不可见控制字符
 * 显示名称不参与目录命名（目录名由存储层另行生成）。
 */

export const PROJECT_NAME_MAX = 50

const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/

export type ProjectNameErrorCode =
  | 'name_required'
  | 'name_too_long'
  | 'name_invalid'

export type ProjectNameCheck =
  | { ok: true; name: string }
  | { ok: false; code: ProjectNameErrorCode; message: string }

export const PROJECT_NAME_MESSAGE: Record<ProjectNameErrorCode, string> = {
  name_required: '请输入项目名称。',
  name_too_long: '项目名称不能超过 50 个字符。',
  name_invalid: '项目名称包含不支持的字符。',
}

/** 只校验、不改写；`name` 是 trim 之后的值。 */
export function validateProjectName(raw: string): ProjectNameCheck {
  const name = String(raw ?? '').replace(/^\s+|\s+$/g, '')
  if (!name) return { ok: false, code: 'name_required', message: PROJECT_NAME_MESSAGE.name_required }
  if ([...name].length > PROJECT_NAME_MAX) {
    return { ok: false, code: 'name_too_long', message: PROJECT_NAME_MESSAGE.name_too_long }
  }
  if (CONTROL_CHARS.test(name)) {
    return { ok: false, code: 'name_invalid', message: PROJECT_NAME_MESSAGE.name_invalid }
  }
  return { ok: true, name }
}
