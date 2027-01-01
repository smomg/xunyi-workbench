/**
 * whisper.cpp（`whisper-cli`）适配器 —— **可选路径，不是默认**。
 *
 * 定位：whisper.cpp 是 ASR 引擎，本身不提供「给定文本 → 强制对齐」。
 * 这里只把它当成**语音边界估计器**：把已知台词作为 initial prompt 传进去，
 * 只取它给出的分段时间戳；**识别文本一律丢弃**，字幕文本永远来自拆镜台词。
 * 段数与台词行数不一致时直接失败 —— 绝不把转写结果当字幕，也不猜时间码。
 *
 * 严格字级强制对齐请用 aeneas。要用本适配器需同时满足：
 *   ① `whisper-cli` 在 PATH；
 *   ② 环境变量 `DSH_WHISPER_MODEL` 指向 whisper.cpp 的 ggml 模型文件。
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
import mainI18n from '../../i18n.ts'

interface WhisperToken {
  p?: number
}

interface WhisperSegment {
  offsets?: { from?: number; to?: number }
  timestamps?: { from?: string; to?: string }
  tokens?: WhisperToken[]
}

interface WhisperJson {
  transcription?: WhisperSegment[]
}

function srtTimeToMs(value: string | undefined): number | null {
  if (!value) return null
  const m = value.trim().match(/^(\d+):(\d{2}):(\d{2})[,.](\d{1,3})$/)
  if (!m) return null
  return Number(m[1]) * 3_600_000
    + Number(m[2]) * 60_000
    + Number(m[3]) * 1000
    + Number(m[4].padEnd(3, '0'))
}

function segmentRange(seg: WhisperSegment): { startMs: number; endMs: number } | null {
  const from = Number(seg.offsets?.from)
  const to = Number(seg.offsets?.to)
  if (Number.isFinite(from) && Number.isFinite(to)) return { startMs: from, endMs: to }
  const tFrom = srtTimeToMs(seg.timestamps?.from)
  const tTo = srtTimeToMs(seg.timestamps?.to)
  if (tFrom !== null && tTo !== null) return { startMs: tFrom, endMs: tTo }
  return null
}

function languageOf(req: AlignRequest): string {
  return req.language ?? process.env.DSH_ALIGN_LANGUAGE ?? 'zh'
}

export function createWhisperCliAligner(bin: string, modelPath: string): ForcedAligner {
  return {
    name: 'whisper-cli',
    get label() { return mainI18n.t('mainAdapters.alignment.whisper.label') },
    get requires() { return mainI18n.t('mainAdapters.alignment.whisper.requires') },
    async align(req: AlignRequest): Promise<AlignResult> {
      if (req.lines.length === 0) {
        throw new AlignError({ message: mainI18n.t('mainAdapters.alignment.noLines'), code: 'alignFailed' })
      }
      const dir = mkdtempSync(join(tmpdir(), 'dsw-align-whisper-'))
      const outPrefix = join(dir, 'out')
      try {
        // 已知台词只作为 initial prompt（约束解码），不采用识别文本
        const prompt = req.lines.map((l) => l.text.replace(/\s+/g, ' ').trim()).join(' ')
        await runProcess(bin, [
          '-m', modelPath,
          '-f', req.audioPath,
          '-l', languageOf(req),
          '-oj',
          '-of', outPrefix,
          '--prompt', prompt,
        ], { timeoutMs: req.timeoutMs })

        let parsed: WhisperJson
        try {
          parsed = JSON.parse(readFileSync(`${outPrefix}.json`, 'utf8')) as WhisperJson
        } catch (e) {
          throw new AlignError({
            message: mainI18n.t('mainAdapters.alignment.whisper.unparseable', { message: (e as Error).message }),
            detail: (e as Error).message,
          })
        }

        const segments = Array.isArray(parsed.transcription) ? parsed.transcription : []
        if (segments.length !== req.lines.length) {
          throw new AlignError({
            message: mainI18n.t('mainAdapters.alignment.whisper.segmentMismatch', {
              segments: segments.length,
              lines: req.lines.length,
            }),
          })
        }

        const produced: AlignedLine[] = segments.map((seg) => {
          const range = segmentRange(seg)
          if (!range) {
            throw new AlignError({ message: mainI18n.t('mainAdapters.alignment.whisper.missingTimestamps') })
          }
          const probs = (seg.tokens ?? [])
            .map((t) => t.p)
            .filter((p): p is number => typeof p === 'number' && Number.isFinite(p))
          const confidence = probs.length > 0
            ? probs.reduce((a, b) => a + b, 0) / probs.length
            : null
          return { ...range, confidence }
        })

        const lines = normalizeAlignedLines(req.lines, produced, 'whisper-cli')
        const confidences = lines
          .map((l) => l.confidence)
          .filter((c): c is number => c !== null)
        return {
          lines,
          confidence: confidences.length > 0
            ? confidences.reduce((a, b) => a + b, 0) / confidences.length
            : null,
          aligner: 'whisper-cli',
          note: mainI18n.t('mainAdapters.alignment.whisper.note'),
        }
      } finally {
        try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
      }
    },
  }
}
