/**
 * 本机可执行文件探测 —— 只查 PATH，不安装、不联网、不下载。
 *
 * 对齐器是**可选外部能力**：用户自己装好 aeneas / whisper.cpp 就自动注册；
 * 没装就保持「未配置」，由调用方明确阻断（绝不退回按镜头时长估算）。
 */

import { existsSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'

/** 在 PATH 里按候选名找可执行文件；返回第一个存在的绝对路径 */
export function findExecutable(candidates: readonly string[]): string | null {
  if (candidates.length === 0) return null

  const pathEntries = (process.env.PATH ?? '')
    .split(delimiter)
    .map((p) => p.trim())
    .filter(Boolean)

  for (const candidate of candidates) {
    if (isAbsolute(candidate)) {
      if (existsSync(candidate)) return candidate
      continue
    }
    const names = executableNames(candidate)
    for (const dir of pathEntries) {
      for (const name of names) {
        const full = join(dir, name)
        try {
          if (existsSync(full)) return full
        } catch {
          // 权限 / 非法路径：继续找下一个，不让探测本身失败
        }
      }
    }
  }
  return null
}

/** Windows 下补 PATHEXT；其它平台直接用原名 */
function executableNames(candidate: string): string[] {
  if (process.platform !== 'win32') return [candidate]
  const lower = candidate.toLowerCase()
  const exts = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
  if (exts.some((ext) => lower.endsWith(ext))) return [candidate]
  const out = [candidate]
  for (const ext of exts) out.push(candidate + ext)
  return out
}
