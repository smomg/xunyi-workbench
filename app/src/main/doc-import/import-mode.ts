/**
 * 导入模式（E-20）—— 只有一个判定入口，preview 与 commit 共用。
 *
 * 来源：Markdown YAML Front Matter 的 `operation` 字段。
 *   · `full`        整包导入；清空仍只由各条目已有的 clear 规则决定，**不因 full 静默删除**；
 *   · `incremental` 增量导入（默认）；
 *   · 没有声明      → incremental（不猜别的值）；
 *   · 非法值        → 返回错误，preview 直接报错，绝不回退成默认值。
 *   · 多文件声明冲突 → 同样是错误（一个导入包不能同时是两种模式）。
 */

import type { DocImportMode } from '@shared/ipc-contract'

/** 内核里沿用短名；与共享契约的 DocImportMode 是同一类型 */
export type ImportMode = DocImportMode

export const DEFAULT_IMPORT_MODE: DocImportMode = 'incremental'

/** 单个声明值的严格解析：只认 full / incremental（大小写敏感，不做猜测式归一） */
export function parseImportMode(raw: unknown): DocImportMode | null {
  const text = String(raw ?? '').trim()
  if (!text) return null
  return isImportMode(text) ? text : null
}

export function isImportMode(value: unknown): value is DocImportMode {
  return value === 'full' || value === 'incremental'
}

/** 一个来源文件的 operation 声明（文件名只用于错误定位） */
export interface ImportModeSource {
  fileName?: string
  operation?: string
}

export type ImportModeResolution =
  | { ok: true; mode: DocImportMode }
  | { ok: false; reason: string }

/**
 * 合并一个批次里各文件的声明：
 *   - 全部未声明 → incremental；
 *   - 已声明的都相同 → 该值（未声明的文件跟随整包模式）；
 *   - 任一非法 / 已声明的值互相冲突 → 报错。
 */
export function resolveImportMode(sources: readonly ImportModeSource[]): ImportModeResolution {
  const declared: { value: DocImportMode; fileName: string | undefined }[] = []
  for (const source of sources) {
    const raw = String(source.operation ?? '').trim()
    if (!raw) continue
    const mode = parseImportMode(raw)
    if (!mode) {
      const where = source.fileName ? `文件「${source.fileName}」的 ` : ''
      return {
        ok: false,
        reason: `${where}operation 非法：${raw}（只支持 full / incremental）`,
      }
    }
    declared.push({ value: mode, fileName: source.fileName })
  }
  const values = new Set(declared.map((d) => d.value))
  if (values.size > 1) {
    const detail = declared.map((d) => `${d.fileName ?? '未命名文件'}=${d.value}`).join('、')
    return { ok: false, reason: `多个文件的 operation 不一致：${detail}（请统一为一种导入模式）` }
  }
  return { ok: true, mode: declared[0]?.value ?? DEFAULT_IMPORT_MODE }
}
