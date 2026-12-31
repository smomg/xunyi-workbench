/**
 * 交付命名（主进程侧）：纯命名规则在 `src/shared/export-naming.ts`，
 * 这里只补「文件系统相关的命名」——同名冲突换唯一编号。全部命名都从这里取，
 * 不要在别处再写一套 `镜头001` / 时间戳规则。
 */

import { existsSync } from 'node:fs'
import { extname, join } from 'node:path'

export * from '../../shared/export-naming.ts'

/** 文件名冲突：`x.png` → `x-2.png` → `x-3.png`（不覆盖已有文件） */
export function uniqueFileName(dir: string, fileName: string): string {
  if (!existsSync(join(dir, fileName))) return fileName
  const ext = extname(fileName)
  const stem = fileName.slice(0, fileName.length - ext.length)
  let n = 2
  while (existsSync(join(dir, `${stem}-${n}${ext}`))) n += 1
  return `${stem}-${n}${ext}`
}
