/**
 * 对齐器子进程执行 —— 只负责「跑命令、收输出、按时超时」。
 *
 * 外部可执行文件可能不存在、可能超时、可能返回非零退出码；
 * 三种情况都抛 AlignError（失败即失败，不返回半成品时间码）。
 */

import { spawn } from 'node:child_process'
import { AlignError } from './types.ts'
import mainI18n from '../../i18n.ts'

export interface ProcResult {
  code: number
  stdout: string
  stderr: string
  elapsedMs: number
}

export interface ProcOptions {
  cwd?: string
  timeoutMs?: number
}

export function runProcess(bin: string, args: readonly string[], opts: ProcOptions = {}): Promise<ProcResult> {
  const started = Date.now()
  const timeoutMs = opts.timeoutMs ?? 10 * 60 * 1000

  return new Promise<ProcResult>((resolve, reject) => {
    let settled = false
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      fn()
    }

    let child
    try {
      child = spawn(bin, [...args], { cwd: opts.cwd, windowsHide: true })
    } catch (e) {
      reject(new AlignError({
        message: mainI18n.t('mainAdapters.alignment.startFailed', { bin, message: (e as Error).message }),
        detail: (e as Error).message,
      }))
      return
    }

    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (c: Buffer) => { stdout += c.toString('utf8') })
    child.stderr?.on('data', (c: Buffer) => { stderr += c.toString('utf8') })

    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      finish(() => reject(new AlignError({
        message: mainI18n.t('mainAdapters.alignment.timeout', {
          bin,
          seconds: Math.round(timeoutMs / 1000),
        }),
        detail: stderr.slice(-2000),
      })))
    }, timeoutMs)

    child.on('error', (e) => {
      clearTimeout(timer)
      finish(() => reject(new AlignError({
        message: mainI18n.t('mainAdapters.alignment.runError', { bin, message: e.message }),
        detail: e.message,
      })))
    })

    child.on('close', (code) => {
      clearTimeout(timer)
      const elapsedMs = Date.now() - started
      if (code === 0) {
        finish(() => resolve({ code: 0, stdout, stderr, elapsedMs }))
        return
      }
      const tail = stderr.trim().split(/\r?\n/).slice(-8).join(' | ')
      finish(() => reject(new AlignError({
        message: mainI18n.t('mainAdapters.alignment.runFailed', {
          bin,
          code: code ?? -1,
          output: tail || mainI18n.t('mainAdapters.alignment.noOutput'),
        }),
        detail: stderr.slice(-4000),
      })))
    })
  })
}
