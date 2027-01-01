/**
 * 打开工程时的只读诊断（设计《05-数据库完整性治理》§2 D1 / D3 / §4 第 3、4 步）。
 *
 * 做两件事，都是**只报告**：
 *   ① `refCheck`：doc_* 之间的孤儿引用（触发器只拦新写入，管不到删除与历史数据）
 *   ② `hashAudit`：`doc_media_file` 重复 sha256（唯一约束待裁决，本批不加）
 *
 * 规矩：
 *   · 不修、不删、不清理，不阻塞打开工程；审计抛错也只吞掉（返回 null）。
 *   · 有内容要提示时写一行应用日志（`日志与诊断` 能看到）；同一工程内容没变不重复写。
 */
import type { DatabaseSync } from 'node:sqlite'
import type { HashAuditResult, RefCheckResult } from '@shared/ipc-contract'
import { hashAudit, refCheck } from '../db/integrity-audit.ts'
import { logInfo } from '../settings/log.ts'
import mainI18n from '../i18n.ts'

export interface ProjectOpenDiagnostics {
  refCheck: RefCheckResult
  hashAudit: HashAuditResult
}

/** 已经提示过的内容签名（按工程），避免每次 project.info 都写重复日志 */
const lastLogged = new Map<string, string>()

function kindSummary(result: RefCheckResult): string {
  return Object.entries(result.byKind)
    .map(([kind, n]) => `${kind}=${n}`)
    .join(mainI18n.t('mainSettingsExtra.diagnostics.kindSeparator'))
}

/** 只读跑一遍两项审计；调用方自己决定怎么展示 */
export function diagnoseProject(db: DatabaseSync): ProjectOpenDiagnostics {
  return { refCheck: refCheck(db), hashAudit: hashAudit(db) }
}

/**
 * `project.info` / 打开工程时调用。
 * 返回诊断结果；审计出错返回 null（打开工程不因为诊断失败而失败）。
 */
export function logOpenDiagnostics(root: string, db: DatabaseSync): ProjectOpenDiagnostics | null {
  try {
    const diagnostics = diagnoseProject(db)
    const { refCheck: refs, hashAudit: hashes } = diagnostics
    const signature = JSON.stringify([
      refs.total,
      refs.byKind,
      hashes.duplicateGroups,
      hashes.duplicateRows,
    ])
    if (refs.total === 0 && hashes.duplicateGroups === 0) {
      lastLogged.delete(root)
      return diagnostics
    }
    if (lastLogged.get(root) === signature) return diagnostics
    lastLogged.set(root, signature)

    if (refs.total > 0) {
      logInfo(
        'integrity',
        mainI18n.t('mainSettingsExtra.diagnostics.orphanRefs', {
          total: refs.total,
          kinds: kindSummary(refs),
        }),
      )
    }
    if (hashes.duplicateGroups > 0) {
      logInfo(
        'integrity',
        mainI18n.t('mainSettingsExtra.diagnostics.duplicateHashes', {
          groups: hashes.duplicateGroups,
          rows: hashes.duplicateRows,
          files: hashes.totalFiles,
        }),
      )
    }
    return diagnostics
  } catch {
    return null
  }
}

/** 测试用：清掉「已提示过」的缓存 */
export function resetOpenDiagnosticsCache(): void {
  lastLogged.clear()
}
