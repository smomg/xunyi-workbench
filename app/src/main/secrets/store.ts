/**
 * 凭据库 —— 密钥绝不入快照 / 日志 / 工程目录。
 *
 * 存储：`<dataDir>/secrets.json`，值一律 DPAPI 密文
 *   { "version": 1, "entries": { "<ref>": { "cipher": "...", "updatedAt": 123 } } }
 *
 * 三条硬规矩：
 *   ① `list()` **只回键名与时间**，永不回值
 *   ② 值只以密文形态落盘 —— 自检会真的去文件里搜明文
 *   ③ ref 只允许 `[A-Za-z0-9._-]`，拒绝路径穿越
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { CredentialResolver } from '../adapters/types.ts'
import { isDpapiAvailable, protect, unprotect } from './dpapi.ts'
import { getAppMeta } from '../app-meta.ts'

export class SecretError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'SecretError'
    this.code = code
  }
}

export const SECRETS_FILE = 'secrets.json'

const REF_PATTERN = /^[A-Za-z0-9._-]{1,64}$/

export function assertRef(ref: string): string {
  const r = ref?.trim()
  if (!r) throw new SecretError('badRef', '凭据键名不能为空')
  if (!REF_PATTERN.test(r)) {
    throw new SecretError('badRef', `凭据键名只允许字母数字与 . _ -（≤64）：${ref}`)
  }
  return r
}

interface SecretFile {
  version: number
  entries: Record<string, { cipher: string; updatedAt: number }>
}

export interface SecretMeta {
  ref: string
  updatedAt: number
}

export class SecretStore {
  readonly file: string
  private cache = new Map<string, string>()
  private doc: SecretFile

  constructor(dir?: string) {
    const base = dir ?? getAppMeta().dataDir
    if (!base) throw new SecretError('noDataDir', '没有应用数据目录 —— 先 setAppMeta({ dataDir })')
    mkdirSync(base, { recursive: true })
    this.file = join(base, SECRETS_FILE)
    this.doc = this.load()
  }

  private load(): SecretFile {
    if (!existsSync(this.file)) return { version: 1, entries: {} }
    try {
      const raw = readFileSync(this.file, 'utf8')
      const j = JSON.parse(raw) as SecretFile
      if (!j || typeof j !== 'object' || typeof j.entries !== 'object') {
        return { version: 1, entries: {} }
      }
      return { version: j.version ?? 1, entries: j.entries ?? {} }
    } catch {
      // 文件坏了不能让应用起不来；但也**不要静默清空** —— 保留原文件供排查
      const broken = this.file + '.broken-' + Date.now()
      try { writeFileSync(broken, readFileSync(this.file)) } catch { /* ignore */ }
      return { version: 1, entries: {} }
    }
  }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify(this.doc, null, 2), 'utf8')
  }

  /** 只回键名与更新时间 —— **永不回值** */
  list(): SecretMeta[] {
    return Object.entries(this.doc.entries)
      .map(([ref, e]) => ({ ref, updatedAt: Number(e.updatedAt ?? 0) }))
      .sort((a, b) => a.ref.localeCompare(b.ref))
  }

  has(ref: string): boolean {
    try {
      return assertRef(ref) in this.doc.entries
    } catch {
      return false
    }
  }

  /** 写入（覆盖）。空值直接拒 —— 要删就调 delete。 */
  async set(ref: string, value: string): Promise<SecretMeta> {
    const key = assertRef(ref)
    const v = value ?? ''
    if (!v.trim()) throw new SecretError('emptyValue', '值不能为空 —— 要删除请用 remove')

    if (!(await isDpapiAvailable())) {
      throw new SecretError('noDpapi', 'DPAPI 不可用，拒绝明文落盘')
    }

    const cipher = await protect(v)
    const updatedAt = Date.now()
    this.doc.entries[key] = { cipher, updatedAt }
    this.save()
    this.cache.set(key, v)
    return { ref: key, updatedAt }
  }

  /** 读明文（内存缓存命中则不启进程） */
  async get(ref: string): Promise<string | null> {
    const key = assertRef(ref)
    const cached = this.cache.get(key)
    if (cached !== undefined) return cached

    const entry = this.doc.entries[key]
    if (!entry) return null

    try {
      const plain = await unprotect(entry.cipher)
      this.cache.set(key, plain)
      return plain
    } catch (e) {
      // 密文解不开（换了 Windows 用户 / 文件来自别的机器）→ 当作没有，但要能看出来
      throw new SecretError(
        'undecryptable',
        `凭据「${key}」解不开（可能换了 Windows 用户或来自别的机器）：${(e as Error).message}`,
      )
    }
  }

  remove(ref: string): boolean {
    const key = assertRef(ref)
    if (!(key in this.doc.entries)) return false
    delete this.doc.entries[key]
    this.cache.delete(key)
    this.save()
    return true
  }
}

/**
 * 把凭据库接到适配层的 `CredentialResolver` 上。
 * 顺序：凭据库 → 环境变量（开发期方便）。
 */
export function secretResolver(store: SecretStore, envPrefix = 'WORKBENCH_KEY_'): CredentialResolver {
  return {
    async resolve(ref: string): Promise<string | null> {
      if (store.has(ref)) {
        try { return await store.get(ref) } catch { /* 解不开就继续往下找 */ }
      }
      const envKey = envPrefix + ref.replace(/[^A-Za-z0-9]+/g, '_').toUpperCase()
      return process.env[envKey] ?? null
    },
  }
}

/** 进程级单例（构造要读盘，别每次新建） */
let singleton: SecretStore | null = null

export function getSecretStore(dir?: string): SecretStore {
  if (!singleton || (dir && singleton.file !== join(dir, SECRETS_FILE))) {
    singleton = new SecretStore(dir)
  }
  return singleton
}

export function resetSecretStore(): void {
  singleton = null
}
