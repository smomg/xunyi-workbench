/**
 * aeneas 适配器 —— 真正的「文本 + 音频 → 强制对齐」。
 *
 * 调用本机 `aeneas` 可执行文件（`aeneas.tools.execute_task` 的命令行封装）：
 *   aeneas <audio> <text.txt> "task_language=zho|os_task_file_format=json|is_text_type=plain" <out.json>
 *
 * 一行为一个 text fragment，要求返回的 fragments 数与台词行数一一对应；
 * 对不上就失败，**绝不退化成按字数/时长分配**。
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from './exec.ts'
import {
  AlignError,
  normalizeAlignedLines,
  type AlignRequest,
  type AlignResult,
  type AlignedLine,
  type ForcedAligner,
} from './types.ts'

/** 语言代码可用环境变量覆盖；aeneas 默认用 zho（中文） */
function languageOf(req: AlignRequest): string {
  return req.language ?? process.env.DSH_ALIGN_LANGUAGE ?? 'zho'
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

interface AeneasFragment {
  begin?: string | number
  end?: string | number
  confidence?: number
}

interface AeneasJson {
  fragments?: AeneasFragment[]
}

export function createAeneasAligner(bin: string): ForcedAligner {
  return {
    name: 'aeneas',
    label: 'aeneas（强制对齐）',
    requires: '本机安装 aeneas，并把 aeneas 可执行文件加入 PATH',
    async align(req: AlignRequest): Promise<AlignResult> {
      if (req.lines.length === 0) {
        throw new AlignError({ message: '没有台词行，无法对齐', code: 'alignFailed' })
      }
      const dir = mkdtempSync(join(tmpdir(), 'dsw-align-aeneas-'))
      const textFile = join(dir, 'lines.txt')
      const outFile = join(dir, 'align.json')
      try {
        writeFileSync(textFile, req.lines.map((l) => oneLine(l.text)).join('\n') + '\n', 'utf8')
        const config =
          `task_language=${languageOf(req)}|os_task_file_format=json|is_text_type=plain`
        await runProcess(bin, [req.audioPath, textFile, config, outFile], {
          timeoutMs: req.timeoutMs,
        })

        let parsed: AeneasJson
        try {
          parsed = JSON.parse(readFileSync(outFile, 'utf8')) as AeneasJson
        } catch (e) {
          throw new AlignError({
            message: `aeneas 没有产出可解析的对齐结果：${(e as Error).message}`,
            detail: (e as Error).message,
          })
        }

        const fragments = Array.isArray(parsed.fragments) ? parsed.fragments : []
        if (fragments.length === 0) {
          throw new AlignError({ message: 'aeneas 返回的 fragments 为空 —— 音频里没找到可对齐的语音' })
        }
        const produced: AlignedLine[] = fragments.map((f) => ({
          startMs: Number(f.begin) * 1000,
          endMs: Number(f.end) * 1000,
          confidence: typeof f.confidence === 'number' ? f.confidence : null,
        }))
        const lines = normalizeAlignedLines(req.lines, produced, 'aeneas')
        const confidences = lines
          .map((l) => l.confidence)
          .filter((c): c is number => c !== null)
        return {
          lines,
          confidence: confidences.length > 0
            ? confidences.reduce((a, b) => a + b, 0) / confidences.length
            : null,
          aligner: 'aeneas',
        }
      } finally {
        try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
      }
    },
  }
}
