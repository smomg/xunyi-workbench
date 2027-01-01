/**
 * 强制对齐器注册表（E-03）—— 架构守则 7：外部能力走注册表，不写死分支。
 *
 * 规则：
 *   · 按**名称**注册 / 选择；未配置 = null，调用方必须明确阻断（alignerMissing）。
 *   · 安装检测只读 PATH / 环境变量，不安装依赖、不联网。
 *   · 没有「默认按镜头时长估算」的兜底 —— 没有对齐器就是没有。
 */

import { existsSync } from 'node:fs'
import type {
  SubtitleAlignerInfo,
  SubtitleAlignerStatus,
  SubtitleAlignerUnavailable,
} from '@shared/ipc-contract'
import { appSettingsFile, normalizeAlignerName, subtitleAlignerName } from '../../settings/app-settings.ts'
import { createAeneasAligner } from './aeneas.ts'
import { findExecutable } from './detect.ts'
import { createWhisperCliAligner } from './whisper.ts'
import type { ForcedAligner } from './types.ts'
import mainI18n from '../../i18n.ts'

const registry = new Map<string, ForcedAligner>()
const unavailableRegistry = new Map<string, SubtitleAlignerUnavailable>()
let detectionEnabled = true
let detectedOnce = false
/** 运行期选择（不落盘）；undefined = 用 app-settings / 环境变量 */
let runtimeSelection: string | null | undefined

/** 注册（或替换）一个对齐器。名称就是配置项里写的名字。 */
export function registerAligner(aligner: ForcedAligner): void {
  const name = aligner.name.trim()
  if (!name) throw new Error(mainI18n.t('mainAdapters.alignment.registry.nameRequired'))
  registry.set(name, {
    ...aligner,
    name,
    get label() { return aligner.label },
    get requires() { return aligner.requires },
  })
  unavailableRegistry.delete(name)
}

export function unregisterAligner(name: string): void {
  registry.delete(name)
}

/** 运行期选择对齐器；传 null = 明确地「没有对齐器」。不落盘，持久配置见 app-settings。 */
export function selectAligner(name: string | null): void {
  runtimeSelection = normalizeAlignerName(name)
}

/** 当前生效的配置名：运行期选择 → 环境变量 → app-settings.json */
export function configuredAlignerName(): string | null {
  if (runtimeSelection !== undefined) return runtimeSelection
  return subtitleAlignerName()
}

/** 解析当前配置对应的可用对齐器；未配置 / 未安装 → null */
export function resolveAligner(): ForcedAligner | null {
  ensureBuiltinAligners()
  const name = configuredAlignerName()
  if (!name) return null
  return registry.get(name) ?? null
}

export function getAligner(name: string): ForcedAligner | null {
  ensureBuiltinAligners()
  return registry.get(name.trim()) ?? null
}

export function listAligners(): ForcedAligner[] {
  ensureBuiltinAligners()
  return [...registry.values()]
}

/**
 * 可选外部对齐器的探测点：
 *   · aeneas      —— 真正的文本+音频强制对齐（推荐）；
 *   · whisper-cli —— whisper.cpp，需额外配置模型；只取时间戳，不采用识别文本。
 */
export function ensureBuiltinAligners(): void {
  if (detectedOnce || !detectionEnabled) return
  detectedOnce = true

  const aeneasBin = executableFromEnv('DSH_AENEAS_PATH') ?? findExecutable(['aeneas'])
  if (aeneasBin) registerAligner(createAeneasAligner(aeneasBin))

  const whisperBin =
    executableFromEnv('DSH_WHISPER_CLI_PATH')
    ?? findExecutable(['whisper-cli', 'whisper-cpp', 'whisper.cpp'])
  if (whisperBin) {
    const model = explicitFilePath(process.env.DSH_WHISPER_MODEL)
    if (model) {
      registerAligner(createWhisperCliAligner(whisperBin, model))
    } else {
      unavailableRegistry.set('whisper-cli', {
        name: 'whisper-cli',
        get label() { return mainI18n.t('mainAdapters.alignment.whisper.label') },
        get reason() { return mainI18n.t('mainAdapters.alignment.registry.whisperMissingModel') },
      })
    }
  }
}

function executableFromEnv(key: string): string | null {
  return explicitFilePath(process.env[key])
}

function explicitFilePath(value: string | undefined): string | null {
  const path = value?.trim()
  if (!path) return null
  try {
    return existsSync(path) ? path : null
  } catch {
    return null
  }
}

/** 界面用的状态：配置了谁、谁真的可用、没有时怎么配 */
export function alignerStatus(): SubtitleAlignerStatus {
  ensureBuiltinAligners()
  const configured = configuredAlignerName()
  const available: SubtitleAlignerInfo[] = [...registry.values()].map((a) => ({
    name: a.name,
    label: a.label,
    requires: a.requires,
  }))
  const active = configured ? registry.get(configured) ?? null : null
  return {
    configured,
    active: active?.name ?? null,
    activeLabel: active?.label ?? null,
    available,
    unavailable: [...unavailableRegistry.values()],
    hint: buildAlignerHint(configured, active, available),
  }
}

function settingsPathHint(): string {
  try {
    return appSettingsFile()
  } catch {
    return 'app-settings.json'
  }
}

function buildAlignerHint(
  configured: string | null,
  active: ForcedAligner | null,
  available: SubtitleAlignerInfo[],
): string {
  if (active) return ''
  const where = settingsPathHint()
  const separator = mainI18n.t('mainAdapters.common.listSeparator')
  const names = available.map((a) => a.name).join(separator)
  const lines: string[] = []
  if (!configured) {
    lines.push(mainI18n.t('mainAdapters.alignment.registry.hint.notConfigured'))
    if (available.length > 0) {
      lines.push(mainI18n.t('mainAdapters.alignment.registry.hint.detected', {
        names,
        where,
        first: available[0].name,
      }))
    } else {
      lines.push(mainI18n.t('mainAdapters.alignment.registry.hint.noneInstalled'))
    }
  } else {
    lines.push(mainI18n.t('mainAdapters.alignment.registry.hint.configuredUnavailable', { configured }))
    const known = available.find((a) => a.name === configured)
    if (known) {
      lines.push(mainI18n.t('mainAdapters.alignment.registry.hint.requires', { requires: known.requires }))
    } else {
      lines.push(mainI18n.t('mainAdapters.alignment.registry.hint.checkInstall'))
    }
    if (available.length > 0) {
      lines.push(mainI18n.t('mainAdapters.alignment.registry.hint.available', { names }))
    }
    lines.push(mainI18n.t('mainAdapters.alignment.registry.hint.configFile', { where }))
  }
  for (const item of unavailableRegistry.values()) {
    if (item.name !== configured) {
      lines.push(mainI18n.t('mainAdapters.alignment.registry.hint.unavailableItem', {
        label: item.label,
        reason: item.reason,
      }))
    }
  }
  return lines.join('\n')
}

// ---------- 测试 / 诊断 ----------

/**
 * 清空注册表并重置探测状态。
 * 只给测试与诊断用 —— 生产路径没有理由把用户装好的对齐器清掉。
 */
export function resetAlignerRegistry(): void {
  registry.clear()
  unavailableRegistry.clear()
  detectedOnce = false
  runtimeSelection = undefined
}

/** 测试里关掉 PATH 探测，保证「无对齐器」分支可复现 */
export function setBuiltinDetectionEnabled(enabled: boolean): void {
  detectionEnabled = enabled
  detectedOnce = false
}
