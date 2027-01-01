/**
 * 更新检查（UI-14 §12.3）—— 纯函数 + fetch，不 import electron。
 *
 * 约定：
 *   · 未配置更新服务（app-settings.updateUrl 为空）→ `{ configured: false, currentVersion }`，
 *     绝不伪造「有新版本」；
 *   · 已配置 → GET 该 URL，解析 JSON `{ version, url, notes }`，按语义版本比较；
 *   · 网络 / 格式失败 → configured:true + status:'error'（界面显示「暂时无法检查更新」）；
 *   · V1.0 只检查，不下载安装。
 */

import type { UpdateCheckResultView } from '@shared/ipc-contract'
import mainI18n from '../i18n.ts'

export interface UpdateManifest {
  version: string
  url?: string
  notes?: string
}

interface SemVer {
  parts: [number, number, number]
  prerelease: string[]
}

function parseSemver(input: string): SemVer | null {
  const text = String(input ?? '').trim().replace(/^v/i, '')
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(text)
  if (!m) return null
  const prerelease = m[4] ? m[4].split('.') : []
  return { parts: [Number(m[1]), Number(m[2]), Number(m[3])], prerelease }
}

function comparePrerelease(a: string[], b: string[]): number {
  // 无预发布标识 > 有预发布标识（1.0.0 > 1.0.0-rc.1）
  if (a.length === 0 && b.length === 0) return 0
  if (a.length === 0) return 1
  if (b.length === 0) return -1
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i]
    const y = b[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny) return Number(x) < Number(y) ? -1 : 1
    if (nx) return -1
    if (ny) return 1
    return x < y ? -1 : 1
  }
  return 0
}

/** 语义版本比较：a<b → -1，a===b → 0，a>b → 1；非法版本抛错。 */
export function compareSemver(a: string, b: string): number {
  const left = parseSemver(a)
  const right = parseSemver(b)
  if (!left) throw new Error(mainI18n.t('mainSettingsExtra.update.invalidSemver', { version: a }))
  if (!right) throw new Error(mainI18n.t('mainSettingsExtra.update.invalidSemver', { version: b }))
  for (let i = 0; i < 3; i += 1) {
    if (left.parts[i] !== right.parts[i]) return left.parts[i] < right.parts[i] ? -1 : 1
  }
  return comparePrerelease(left.prerelease, right.prerelease)
}

/** 解析更新清单；字段缺失 / 版本不合法时抛错，不把坏数据当成新版本。 */
export function parseUpdateManifest(raw: unknown): UpdateManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(mainI18n.t('mainSettingsExtra.update.manifestInvalid'))
  }
  const o = raw as Record<string, unknown>
  const version = typeof o.version === 'string' ? o.version.trim() : ''
  if (!version || !parseSemver(version)) {
    throw new Error(mainI18n.t('mainSettingsExtra.update.manifestMissingVersion'))
  }
  return {
    version,
    ...(typeof o.url === 'string' && o.url.trim() ? { url: o.url.trim() } : {}),
    ...(typeof o.notes === 'string' && o.notes.trim() ? { notes: o.notes.trim() } : {}),
  }
}

/**
 * 请求更新清单并与当前版本比较。
 * 任何失败都返回结构化 error，不抛给调用方（更新检查失败不得影响软件使用）。
 */
export async function checkUpdatesFromUrl(
  url: string,
  currentVersion: string,
  timeoutMs = 8000,
): Promise<UpdateCheckResultView> {
  const checkedAt = Date.now()
  try {
    const res = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) {
      throw new Error(mainI18n.t('mainSettingsExtra.update.httpStatus', { status: res.status }))
    }
    const manifest = parseUpdateManifest(await res.json() as unknown)
    const newer = compareSemver(manifest.version, currentVersion) > 0
    return {
      configured: true,
      status: newer ? 'update_available' : 'up_to_date',
      currentVersion,
      latestVersion: manifest.version,
      ...(manifest.url ? { url: manifest.url } : {}),
      ...(manifest.notes ? { notes: manifest.notes } : {}),
      checkedAt,
    }
  } catch (e) {
    return {
      configured: true,
      status: 'error',
      currentVersion,
      checkedAt,
      error: e instanceof Error ? e.message : String(e),
    }
  }
}
