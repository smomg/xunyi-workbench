/**
 * Windows DPAPI 封装 —— 用**操作系统**的密钥保护数据，不自己管密钥。
 *
 * 为什么不用 keytar / @napi-rs/keyring：
 *   它们都要原生模块，而原生模块在 Electron 里必须按 ABI 重编 ——
 *   为了存几个字符串引入这条链路，维护成本远大于收益。
 *
 * 做法：把 PowerShell 的 `ProtectedData.Protect/Unprotect`（CurrentUser 作用域）当后端。
 *   · 密文只有**同一个 Windows 用户**能解
 *   · 密钥由系统托管，我们不落地任何主密钥
 *   · 代价是每次调用起一个 pwsh 进程（约 100–200ms）→ 上层必须缓存
 *
 * 非 Windows 一律明确拒绝，不静默降级成明文。
 */

import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getAppMeta } from '../app-meta.ts'

export class SecretBackendError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'SecretBackendError'
    this.code = code
  }
}

const PROTECT_PS = `$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$b64 = [Console]::In.ReadToEnd().Trim()
$bytes = [Convert]::FromBase64String($b64)
$prot = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($prot))
`

const UNPROTECT_PS = `$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$b64 = [Console]::In.ReadToEnd().Trim()
$bytes = [Convert]::FromBase64String($b64)
$plain = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
# output base64, not raw text: redirected PowerShell stdout is not always UTF-8
[Console]::Out.Write([Convert]::ToBase64String($plain))
`

/**
 * 跑一段 PowerShell，脚本走临时文件（避免 -Command 的引号地狱），数据走 stdin。
 *
 * ⚠ 必须写成 **UTF-8 带 BOM**：Windows PowerShell 5.1 读无 BOM 的 .ps1 按 ANSI 解码，
 *   非 ASCII 字符会被读坏，甚至连带吞掉后面的语句（踩过一次：中文注释让整段脚本静默失效）。
 *   脚本内容本身也保持 ASCII 更稳。
 */
function runPs(script: string, stdin: string, timeoutMs = 20_000): Promise<string> {
  if (process.platform !== 'win32') {
    return Promise.reject(new SecretBackendError('platform', '凭据库目前只支持 Windows（DPAPI）'))
  }
  /**
   * 临时脚本**不能放 %TEMP%** —— 有些宿主环境里系统临时目录不可写，
   * mkdtempSync 直接抛错，DPAPI 就被判成"不可用"，界面显示"还没填 Key"。
   * 优先放应用数据目录（本来就属于自己）。
   */
  const base = (() => {
    try { return getAppMeta().dataDir } catch { return '' }
  })()
  const dir = base
    ? mkdtempSync(join(base, 'ps-'))
    : mkdtempSync(join(tmpdir(), 'wb-secret-'))
  const ps1 = join(dir, 'op.ps1')
  writeFileSync(ps1, '\uFEFF' + script, 'utf8')

  return new Promise<string>((resolveP, rejectP) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1], {
      windowsHide: true,
    })
    let out = ''
    let err = ''
    const timer = setTimeout(() => { try { child.kill() } catch { /* ignore */ } }, timeoutMs)

    child.stdout.on('data', (c: Buffer) => { out += c.toString('utf8') })
    child.stderr.on('data', (c: Buffer) => { err += c.toString('utf8') })
    child.on('error', (e) => {
      clearTimeout(timer)
      rmSync(dir, { recursive: true, force: true })
      rejectP(new SecretBackendError('spawn', `无法启动 PowerShell：${e.message}`))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      rmSync(dir, { recursive: true, force: true })
      if (code === 0) resolveP(out.trim())
      else rejectP(new SecretBackendError('psFailed', `DPAPI 操作失败（exit ${code}）：${err.trim().slice(-300)}`))
    })

    child.stdin.write(stdin)
    child.stdin.end()
  })
}

let availableCache: boolean | null = null

/**
 * 测试专用后端注入（**只给自动化验收用**，生产代码不调用）。
 *
 * 受限沙箱里 Node 不能用 pipe 启动 PowerShell，DPAPI 探测必然失败；
 * 验收脚本可注入一个可逆的后端来验证「Key 只进凭据库、providers.json 无明文」。
 * 注入值只存在主进程内存里，没有 IPC 入口，不影响真实运行。
 */
export interface DpapiBackend {
  protect(plain: string): Promise<string>
  unprotect(cipher: string): Promise<string>
}

let injected: DpapiBackend | null = null

export function setDpapiBackendForTest(backend: DpapiBackend | null): void {
  injected = backend
  availableCache = null
}

export function hasInjectedDpapiBackend(): boolean {
  return injected !== null
}

/** DPAPI 是否可用（探一次并记住） */
export async function isDpapiAvailable(): Promise<boolean> {
  if (availableCache !== null) return availableCache
  if (process.platform !== 'win32') {
    availableCache = false
    return false
  }
  try {
    const back = await unprotect(await protect('probe'))
    availableCache = back === 'probe'
  } catch {
    availableCache = false
  }
  return availableCache
}

/** 只用于测试：忘掉可用性缓存 */
export function resetDpapiCache(): void {
  availableCache = null
}

/** 明文 → 密文（base64） */
export async function protect(plain: string): Promise<string> {
  if (injected) return injected.protect(plain)
  const b64 = Buffer.from(plain, 'utf8').toString('base64')
  const out = await runPs(PROTECT_PS, b64)
  if (!out) throw new SecretBackendError('empty', 'DPAPI 返回空密文')
  return out
}

/** 密文（base64）→ 明文 */
export async function unprotect(cipher: string): Promise<string> {
  if (injected) return injected.unprotect(cipher)
  const out = await runPs(UNPROTECT_PS, cipher)
  if (!out) throw new SecretBackendError('empty', 'DPAPI 返回空明文')
  return Buffer.from(out, 'base64').toString('utf8')
}
