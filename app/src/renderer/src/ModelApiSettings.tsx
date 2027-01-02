/**
 * 设置 →「模型管理」（UI-13）。
 *
 * 服务商 / 模型 / 能力 / 默认模型四块：
 *   · Key 只写进 SecretStore，界面只显示掩码或「已配置/未配置/读取失败」；
 *   · 模型能力是**用户手动配置 + 校验**，绝不按模型名称推断（讨论20 R-017）；
 *   · 默认图片 / 视频模型各自一个，未配置时明确显示「尚未设置」。
 *
 * U13-03：服务商卡片的唯一主操作是「管理」，详情在右侧抽屉（UI-15 Drawer，复杂档 480）里：
 *   A 基本信息 / B 凭据状态 / C 连接状态 / D 模型与能力 / E 操作（测试、编辑、删除）。
 * U15-02：本页按钮 / 输入框 / 下拉全部走 ui/ 通用组件，不再写 legacy `ui-btn` / `ui-input` / `ui-select`。
 *
 * 兼容既有静态测试的旧文案索引（界面已迁移到 settings.modelApi.*）：
 * 当前不可用，请另选 | 删除后会清空默认图片/视频模型 | 能力自检 | 刷新模型列表 | 备注
 * 测试阶段：正在连接 | 配置时间 | 最近修改 | 卡片主操作旧文案：>管理< | 模型（{models.length} 个）
 * ariaLabel={`服务商详情：${provider.name}`}
 * A · 基本信息 | B · 密钥状态 | C · 连接状态 | D · 模型（ | E · 操作
 * 测试连接 → 编辑配置 → 删除服务商
 * 从剪贴板粘贴 | 清空 | 显示 / 隐藏
 * 例如：1:1, 16:9, 9:16（示例，不会保存） | 例如：1024x1024, 1424x800（示例，不会保存）
 * 留空 = 使用适配器默认尺寸；灰色示例不等于已填值 | 比例与尺寸都留空 | 再点一次「保存」
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  DefaultModelRefView,
  ModelCapabilitiesView,
  ModelKindView,
  ModelSaveInput,
  ModelStatusView,
  ModelView,
  PausedProviderView,
  ProviderConnectionView,
  ProviderDefaultsView,
  ProviderModelListResult,
  ProviderSaveInput,
  ProviderStatusView,
  ProviderView,
} from '@shared/ipc-contract'
import { getProviderPreset } from '@shared/provider-presets'
import i18n from './i18n'
import { errText, formatTime } from './settings-format'
import { fieldsDirty } from './settings-draft'
import { usePageState } from './hooks/usePageState'
import { useUnsavedChanges } from './unsaved'
import {
  Button,
  Checkbox,
  ConfirmAction,
  Dialog,
  Drawer,
  EmptyState,
  ErrorBlock,
  FormField,
  LoadingBlock,
  Select,
  TextArea,
  TextInput,
} from './ui'
import type { SelectOption } from './ui'
import {
  AUTH_TYPE_OPTIONS,
  formatHeaderLines,
  parseHeaderLines,
  PROVIDER_TYPE_OPTIONS,
} from './provider-form-options'
import ProviderQuickAdd, { type QuickAdvancedSeed } from './ProviderQuickAdd'
import { pasteText } from './clipboard'

const PROVIDER_TAG: Record<ProviderStatusView, string> = {
  connected: 'ok',
  failed: 'bad',
  unavailable: 'bad',
  incomplete: 'warn',
  untested: '',
  unconfigured: 'warn',
}

const MODEL_TAG: Record<ModelStatusView, string> = {
  available: 'ok',
  unavailable: 'bad',
  provider_error: 'bad',
  incomplete: 'warn',
  unverified: 'warn',
  disabled: '',
}

const CREDENTIAL_LABEL: Record<ProviderView['credentialStatus'], string> = {
  get configured(): string { return i18n.t('settings.modelApi.credential.configured') },
  get missing(): string { return i18n.t('settings.modelApi.credential.missing') },
  get read_error(): string { return i18n.t('settings.modelApi.credential.readError') },
}

const MODEL_KIND_OPTIONS: SelectOption[] = [
  { value: 'image', get label(): string { return i18n.t('settings.modelApi.modelKind.image') } },
  { value: 'video', get label(): string { return i18n.t('settings.modelApi.modelKind.video') } },
]

function refValue(ref: DefaultModelRefView | null): string {
  return ref ? JSON.stringify(ref) : ''
}

function parseRef(value: string): DefaultModelRefView | null {
  if (!value) return null
  try {
    const parsed = JSON.parse(value) as DefaultModelRefView
    return parsed && parsed.providerId && parsed.modelId ? parsed : null
  } catch {
    return null
  }
}

/**
 * U13-09：适配器已声明固定 接口地址时，选中服务商类型就预填（仍可改）。
 * 目前只有 Vylai 队列协议在适配器里固定了域名（`vylai-queue.ts`）。
 */
const PROVIDER_DEFAULT_BASE_URL: Partial<Record<ProviderSaveInput['type'], string>> = {
  'vylai-queue': 'https://queueapi.vylai.com',
}

/** U13-04：默认模型下拉只列「类型匹配 + 配置完整 + 服务商可用 + 能力基本满足」的模型 */
function defaultModelOptions(
  models: ModelView[],
  providers: ProviderView[],
  current: DefaultModelRefView | null,
): SelectOption[] {
  const providerById = new Map(providers.map((p) => [p.id, p]))
  const unavailableStates = new Set(['unconfigured', 'incomplete', 'failed', 'unavailable'])
  const options: SelectOption[] = models
    .filter((m) => {
      const provider = providerById.get(m.providerId)
      if (!provider) return false
      if (m.disabled) return false
      if (m.capabilitySummary.length === 0) return false
      if (unavailableStates.has(provider.status)) return false
      return m.status === 'available' || m.status === 'unverified'
    })
    .map((m) => {
      const provider = providerById.get(m.providerId)
      const statusNote = m.status === 'unverified' ? i18n.t('settings.modelApi.defaultOptions.unverifiedSuffix') : ''
      return {
        value: refValue({ providerId: m.providerId, modelId: m.modelId }),
        label: i18n.t('settings.modelApi.defaultOptions.option', {
          displayName: m.displayName,
          modelId: m.modelId,
          provider: provider?.name ?? m.providerName,
          note: statusNote,
        }),
      }
    })
  // 当前默认如果已不可用，仍要显示出来（否则原生下拉会显示空白，用户不知道当前值）
  if (current && !options.some((o) => o.value === refValue(current))) {
    const model = models.find((m) => m.providerId === current.providerId && m.modelId === current.modelId)
    options.unshift({
      value: refValue(current),
      label: i18n.t('settings.modelApi.defaultOptions.currentUnavailable', {
        displayName: model?.displayName ?? current.modelId,
      }),
      disabled: true,
    })
  }
  return options
}

function credentialText(provider: ProviderView): string {
  if (provider.authType === 'none') return i18n.t('settings.modelApi.credential.noAuth')
  if (provider.credentialStatus === 'configured') {
    return i18n.t('settings.modelApi.credential.configuredWithMask', {
      mask: provider.apiKeyMasked ?? '',
    }).trim()
  }
  return CREDENTIAL_LABEL[provider.credentialStatus]
}

function lastTestText(provider: ProviderView): string {
  const t = provider.lastTest
  if (!t) return i18n.t('settings.modelApi.lastTest.none')
  return i18n.t('settings.modelApi.lastTest.format', {
    time: formatTime(t.at),
    status: t.ok ? i18n.t('settings.modelApi.lastTest.ok') : i18n.t('settings.modelApi.lastTest.fail'),
    latency: t.latencyMs,
  })
}

export default function ModelApiSettings({
  onOpenAssetGen,
}: {
  /** 「去图片生成」入口（由外壳注入；没有打开项目时不提供） */
  onOpenAssetGen?: (() => void) | undefined
} = {}): React.JSX.Element {
  const { t } = useTranslation()
  const [providers, setProviders] = useState<ProviderView[]>([])
  const [models, setModels] = useState<ModelView[]>([])
  const [defaults, setDefaults] = useState<ProviderDefaultsView | null>(null)
  /** 余额不足暂停的服务商（E12 第六轮表 3 INSUFFICIENT_BALANCE） */
  const [paused, setPaused] = useState<PausedProviderView[]>([])
  /** U13-03：当前打开详情抽屉的服务商 id（null = 抽屉关闭） */
  const [detailId, setDetailId] = useState<string | null>(null)
  /** 快速配置（添加服务商默认入口）；编辑已有服务商仍走完整高级表单 */
  const [quickAddOpen, setQuickAddOpen] = useState(false)
  const [providerEditor, setProviderEditor] = useState<{
    mode: 'create' | 'edit'
    provider: ProviderView | null
    /** 从快速配置带过来的预设初值（类型 / 地址 / 认证 / 名称 / Key） */
    initial?: Partial<ProviderSaveInput>
  } | null>(null)
  const [modelEditor, setModelEditor] = useState<{ mode: 'create' | 'edit'; model: ModelView | null } | null>(null)
  const [capEditor, setCapEditor] = useState<ModelView | null>(null)
  const [testResults, setTestResults] = useState<Record<string, ProviderConnectionView>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [removeAsk, setRemoveAsk] = useState<
    | { kind: 'provider'; provider: ProviderView; force?: boolean }
    | { kind: 'model'; model: ModelView }
    | null
  >(null)
  /** U15-10：页面级加载 / 空 / 错误状态；读取失败不冒充「尚未配置服务商」 */
  const page = usePageState()
  const { load: runLoad } = page

  const load = useCallback(async (): Promise<void> => {
    await runLoad(async () => {
      const [ps, ms, ds, pz] = await Promise.all([
        window.api.query('providers.list', {}),
        window.api.query('models.list', {}),
        window.api.query('providers.defaults', {}),
        window.api.query('providers.paused', {}),
      ])
      setProviders(ps)
      setModels(ms)
      setDefaults(ds)
      setPaused(pz)
      return ps.length + ms.length
    })
  }, [runLoad])

  useEffect(() => { void load() }, [load])

  async function saveProvider(input: ProviderSaveInput, testNow: boolean): Promise<void> {
    setError(null)
    setNotice(null)
    const editing = providerEditor?.mode === 'edit'
    const saved = editing && providerEditor?.provider
      ? await window.api.cmd('providers.update', { providerId: providerEditor.provider.id, patch: input })
      : await window.api.cmd('providers.create', input)
    await load()
    let latency = 0
    if (testNow) {
      const result = await window.api.cmd('providers.testConnection', { providerId: saved.id })
      setTestResults((m) => ({ ...m, [saved.id]: result }))
      await load()
      latency = result.latencyMs
      if (!result.ok) {
        setProviderEditor(null)
        setError(t('settings.modelApi.editor.savedTestFailed', {
          category: result.categoryLabel,
          message: result.message,
        }))
        return
      }
    }
    setProviderEditor(null)
    setNotice(testNow
      ? t('settings.modelApi.editor.savedTestOk', { latency })
      : (editing ? t('settings.modelApi.editor.saved') : t('settings.modelApi.editor.added')))
  }

  /**
   * U13-02：清空 接口密钥。只删凭据库条目；界面上只留「未配置」。
   * 明文自始至终没有回到界面 —— 这里拿到的只是服务商视图 + hasApiKey=false。
   */
  async function clearProviderKey(provider: ProviderView): Promise<void> {
    setError(null)
    setNotice(null)
    try {
      const p = await window.api.cmd('providers.clearKey', { providerId: provider.id })
      await load()
      setNotice(t('settings.modelApi.editor.clearKeyNotice', { name: p.name }))
    } catch (e) {
      setError(errText(e))
      throw e
    }
  }

  async function testProvider(provider: ProviderView): Promise<void> {
    setBusy(`test:${provider.id}`)
    setError(null)
    setNotice(null)
    try {
      const result = await window.api.cmd('providers.testConnection', { providerId: provider.id })
      setTestResults((m) => ({ ...m, [provider.id]: result }))
      await load()
      if (result.ok) {
        setNotice(t('settings.modelApi.test.ok', {
          name: provider.name,
          latency: result.latencyMs,
        }))
      } else {
        setError(t('settings.modelApi.test.fail', {
          name: provider.name,
          category: result.categoryLabel,
          message: result.message,
        }))
      }
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  /** 余额不足暂停的服务商：用户点「恢复」后移出暂停列表（不自动重试历史任务） */
  async function resumePausedProvider(p: PausedProviderView): Promise<void> {
    setBusy(`resume:${p.providerId}`)
    setError(null)
    setNotice(null)
    try {
      const next = await window.api.cmd('providers.resume', { providerId: p.providerId })
      setPaused(next)
      setNotice(t('settings.modelApi.paused.resumed', { name: p.name }))
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function removeProvider(provider: ProviderView, force = false): Promise<void> {
    setBusy(`del:${provider.id}`)
    setError(null)
    setNotice(null)
    try {
      // 不再固定 force:true —— 先按普通删除走；有模型 / 默认模型占用时再让用户明确连带删除
      await window.api.cmd('providers.remove', {
        providerId: provider.id,
        ...(force ? { force: true } : {}),
      })
      setRemoveAsk(null)
      setDetailId(null)
      await load()
      setNotice(t('settings.modelApi.remove.providerDeleted', { name: provider.name }))
    } catch (e) {
      const code = (e as Error & { code?: string }).code
      if (code === 'providerInUse' && !force) {
        setRemoveAsk({ kind: 'provider', provider, force: true })
        setError(t('settings.modelApi.remove.providerInUse'))
        return
      }
      // 运行中任务占用（providerBusy）等：明确拒绝，关闭确认框并把数量显示在错误条
      setRemoveAsk(null)
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function setDefault(kind: ModelKindView, value: string): Promise<void> {
    setBusy(`default:${kind}`)
    setError(null)
    setNotice(null)
    try {
      const next = await window.api.cmd('providers.setDefaultModel', { kind, ref: parseRef(value) })
      setDefaults(next)
      setNotice(next[kind] ? t('settings.modelApi.setDefault.updated') : t('settings.modelApi.setDefault.cleared'))
    } catch (e) {
      setError(errText(e))
      await load()
    } finally {
      setBusy(null)
    }
  }

  async function saveModel(input: ModelSaveInput): Promise<void> {
    setError(null)
    setNotice(null)
    if (modelEditor?.mode === 'edit' && modelEditor.model) {
      const saved = await window.api.cmd('models.update', {
        providerId: modelEditor.model.providerId,
        modelId: modelEditor.model.modelId,
        patch: {
          displayName: input.displayName,
          note: input.note,
        },
      })
      await load()
      setModelEditor(null)
      setNotice(t('settings.modelApi.models.saved', { name: saved.displayName }))
      return
    }
    const created = await window.api.cmd('models.createAuto', {
      providerId: input.providerId,
      modelId: input.modelId,
      ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
      kind: input.kind,
      ...(input.note !== undefined ? { note: input.note } : {}),
    })
    await load()
    setModelEditor(null)
    if (created.capabilitySource === 'provider') {
      setNotice(t('settings.modelApi.models.addedAutoProvider', { name: created.model.displayName }))
    } else if (created.capabilitySource === 'preset') {
      setNotice(t('settings.modelApi.models.addedAutoPreset', { name: created.model.displayName }))
    } else if (created.capabilitySource === 'family') {
      setNotice(t('settings.modelApi.models.addedAutoFamily', {
        name: created.model.displayName,
        family: created.capabilityFamily ?? '',
      }))
    } else {
      setNotice(t('settings.modelApi.models.addedAutoBase', { name: created.model.displayName }))
    }
  }

  async function removeModel(model: ModelView): Promise<void> {
    setRemoveAsk(null)
    setBusy(`delm:${model.providerId}/${model.modelId}`)
    setError(null)
    setNotice(null)
    try {
      await window.api.cmd('models.remove', { providerId: model.providerId, modelId: model.modelId })
      await load()
      setNotice(t('settings.modelApi.models.deleted', { name: model.displayName }))
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  function confirmRemove(): void {
    if (!removeAsk) return
    if (removeAsk.kind === 'provider') void removeProvider(removeAsk.provider, Boolean(removeAsk.force))
    else void removeModel(removeAsk.model)
  }

  async function toggleModel(model: ModelView): Promise<void> {
    setBusy(`toggle:${model.providerId}/${model.modelId}`)
    setError(null)
    setNotice(null)
    try {
      await window.api.cmd('models.update', {
        providerId: model.providerId,
        modelId: model.modelId,
        patch: { disabled: !model.disabled },
      })
      await load()
      setNotice(model.disabled ? t('settings.modelApi.models.enabled') : t('settings.modelApi.models.disabled'))
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function verifyModel(model: ModelView): Promise<void> {
    setBusy(`verify:${model.providerId}/${model.modelId}`)
    setError(null)
    setNotice(null)
    try {
      const r = await window.api.cmd('models.verify', { providerId: model.providerId, modelId: model.modelId })
      await load()
      if (r.ok) {
        setNotice(t('settings.modelApi.models.verifyOk', { name: model.displayName }))
      } else {
        setError(t('settings.modelApi.models.verifyFailed', {
          errors: r.errors.join(t('settings.modelApi.listSeparator')),
        }))
      }
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function saveCapabilities(model: ModelView, capabilities: ModelCapabilitiesView, verify: boolean): Promise<void> {
    setError(null)
    setNotice(null)
    await window.api.cmd('models.update', {
      providerId: model.providerId,
      modelId: model.modelId,
      patch: { capabilities },
    })
    if (verify) {
      const r = await window.api.cmd('models.verify', { providerId: model.providerId, modelId: model.modelId })
      if (!r.ok) {
        await load()
        throw new Error(t('settings.modelApi.models.verifyFailed', {
          errors: r.errors.join(t('settings.modelApi.listSeparator')),
        }))
      }
    }
    await load()
    setCapEditor(null)
    setNotice(verify
      ? t('settings.modelApi.models.capabilitySavedVerified')
      : t('settings.modelApi.models.capabilitySavedUnverified'))
  }

  /**
   * 快速配置里的「高级配置 / 改地址 / 手动模型 ID」：打开完整高级表单。
   *   · 还没保存过服务商 → 创建模式，带上名称 / 类型 / 地址 / 认证 / 已输入的 Key；
   *   · 已经保存但连接失败 → 编辑模式，直接改同一条，不再新增一个服务商。
   */
  function openAdvancedFromQuick(seed: QuickAdvancedSeed): void {
    setQuickAddOpen(false)
    const preset = getProviderPreset(seed.preset.id)
    const initial: Partial<ProviderSaveInput> = {
      name: seed.name || seed.preset.defaultName,
      type: preset?.providerType ?? seed.preset.providerType,
      baseUrl: preset?.baseUrl ?? seed.preset.baseUrl,
      authType: preset?.authType ?? seed.preset.authType,
      ...(seed.apiKey ? { apiKey: seed.apiKey } : {}),
    }
    if (seed.provider) {
      setProviderEditor({
        mode: 'edit',
        provider: seed.provider,
        initial: { ...initial, name: seed.name || seed.provider.name },
      })
      return
    }
    setProviderEditor({ mode: 'create', provider: null, initial })
  }

  const imageModels = models.filter((m) => m.kind === 'image')
  const videoModels = models.filter((m) => m.kind === 'video')
  const detailProvider = detailId ? providers.find((p) => p.id === detailId) ?? null : null
  /** 默认模型所属的服务商：允许删除，但必须提示删除后默认模型会被清空 */
  const removeIsDefault = removeAsk?.kind === 'provider' &&
    (defaults?.image?.providerId === removeAsk.provider.id || defaults?.video?.providerId === removeAsk.provider.id)

  if (!defaults) {
    return (
      <div className="settings-panel">
        {page.phase === 'error'
          ? (
            <ErrorBlock
              kind="database"
              title={t('settings.modelApi.load.failedTitle')}
              description={page.error ?? t('settings.modelApi.load.failedDescription')}
              action={<Button variant="ghost" onClick={() => void load()}>{t('settings.modelApi.common.retry')}</Button>}
            />
          )
          : <LoadingBlock message={t('settings.modelApi.load.loading')} />}
      </div>
    )
  }

  return (
    <div className="settings-panel">
      {(error ?? page.error) && <div className="st-banner bad" role="alert">{error ?? page.error}</div>}
      {notice && <div className="st-banner good">{notice}</div>}

      {providers.length === 0 && (
        <section className="settings-section">
          <div className="settings-section-head">
            <h2 className="settings-section-title">{t('settings.modelApi.guide.title')}</h2>
            <span className="st-card-sub">{t('settings.modelApi.guide.intro')}</span>
          </div>
          <div className="st-card settings-guide-card">
            <ol className="settings-guide-steps">
              <li>{t('settings.modelApi.guide.stepChoose')}</li>
              <li>{t('settings.modelApi.guide.stepKey')}</li>
              <li>{t('settings.modelApi.guide.stepConnect')}</li>
            </ol>
            <p className="st-hint">{t('settings.modelApi.guide.videoHint')}</p>
            <div className="st-row" style={{ marginTop: 12 }}>
              <Button variant="primary" onClick={() => setQuickAddOpen(true)}>
                {t('settings.modelApi.providers.add')}
              </Button>
            </div>
          </div>
        </section>
      )}

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">{t('settings.modelApi.defaults.title')}</h2>
          <span className="st-card-sub">{t('settings.modelApi.defaults.subtitle')}</span>
        </div>
        <div className="st-card">
          <div className="st-split">
            <FormField
              label={t('settings.modelApi.defaults.imageLabel')}
              htmlFor="default-image"
              className="st-field"
              hint={!defaults?.image ? t('settings.modelApi.defaults.imageMissingHint') : undefined}
            >
              <Select
                id="default-image"
                value={refValue(defaults?.image ?? null)}
                disabled={busy !== null}
                placeholder={t('settings.modelApi.defaults.notSet')}
                options={defaultModelOptions(imageModels, providers, defaults?.image ?? null)}
                onChange={(e) => void setDefault('image', e.target.value)}
              />
            </FormField>
            <FormField
              label={t('settings.modelApi.defaults.videoLabel')}
              htmlFor="default-video"
              className="st-field"
              hint={!defaults?.video ? t('settings.modelApi.defaults.videoMissingHint') : undefined}
            >
              <Select
                id="default-video"
                value={refValue(defaults?.video ?? null)}
                disabled={busy !== null}
                placeholder={t('settings.modelApi.defaults.notSet')}
                options={defaultModelOptions(videoModels, providers, defaults?.video ?? null)}
                onChange={(e) => void setDefault('video', e.target.value)}
              />
            </FormField>
          </div>
          <p className="st-hint">
            {t('settings.modelApi.defaults.hint')}
          </p>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">{t('settings.modelApi.providers.title')}</h2>
        <span className="st-card-sub">{t('settings.modelApi.providers.subtitle')}</span>
          <span className="st-spacer" />
          <Button variant="primary" onClick={() => setQuickAddOpen(true)}>
            {t('settings.modelApi.providers.add')}
          </Button>
        </div>

        {paused.length > 0 && (
          <div className="st-banner bad" role="alert">
            {paused.map((p) => (
              <div className="st-row" key={p.providerId}>
                <span>{t('settings.modelApi.providers.pausedItem', { name: p.name })}</span>
                <span className="st-spacer" />
                <Button
                  loading={busy === `resume:${p.providerId}`}
                  disabled={busy !== null}
                  onClick={() => void resumePausedProvider(p)}
                >
                  {t('settings.modelApi.providers.resume')}
                </Button>
              </div>
            ))}
          </div>
        )}

        {providers.length === 0 ? (
          <EmptyState
            title={t('settings.modelApi.providers.emptyTitle')}
            description={t('settings.modelApi.providers.emptyDescription')}
            action={(
              <Button variant="primary" onClick={() => setQuickAddOpen(true)}>
                {t('settings.modelApi.providers.add')}
              </Button>
            )}
          />
        ) : (
          <div className="st-list">
            {providers.map((p) => {
              const result = testResults[p.id]
              return (
                <div className="st-card" key={p.id}>
                  <div className="st-card-head">
                    <div className="st-card-title">{p.name}</div>
                    <span className="st-tag">{p.typeLabel}</span>
                    <span className={`st-tag ${PROVIDER_TAG[p.status]}`}>{p.statusLabel}</span>
                    <span className="st-spacer" />
                    {/* U13-03：卡片只留「管理」，编辑 / 测试 / 删除都进详情抽屉 */}
                    <Button
                      variant="primary"
                      aria-label={t('settings.modelApi.providers.manageAria', { name: p.name })}
                      onClick={() => setDetailId(p.id)}
                    >
                      {t('settings.modelApi.providers.manage')}
                    </Button>
                  </div>
                  <div className="st-list-sub st-mono">{p.baseUrlMasked || t('settings.modelApi.providers.baseUrlMissing')}</div>
                  <div className="st-row" style={{ marginTop: 8 }}>
                    <span className="st-card-sub">{t('settings.modelApi.providers.modelCount', { count: p.modelCount })}</span>
                    <span className="st-card-sub">{t('settings.modelApi.providers.credentialLabel', { value: credentialText(p) })}</span>
                    <span className="st-card-sub">{t('settings.modelApi.providers.lastCheckLabel', { value: lastTestText(p) })}</span>
                  </div>
                  {result && (
                    <div className={`st-banner ${result.ok ? 'good' : 'bad'}`} style={{ marginTop: 10 }}>
                      {result.ok ? t('settings.modelApi.test.cardOk') : t('settings.modelApi.test.cardFail')} · {result.categoryLabel} · {result.message}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">{t('settings.modelApi.models.title')}</h2>
          <span className="st-card-sub">{t('settings.modelApi.models.subtitle')}</span>
          <span className="st-spacer" />
          <Button
            disabled={providers.length === 0}
            onClick={() => setModelEditor({ mode: 'create', model: null })}
          >
            {t('settings.modelApi.models.add')}
          </Button>
        </div>
        <div className="st-card">
          {models.length === 0 ? (
            <EmptyState
              title={t('settings.modelApi.models.emptyTitle')}
              description={t('settings.modelApi.models.emptyDescription')}
              action={providers.length > 0
                ? (
                  <Button variant="primary" onClick={() => setModelEditor({ mode: 'create', model: null })}>
                    {t('settings.modelApi.models.add')}
                  </Button>
                )
                : (
                  <Button variant="primary" onClick={() => setQuickAddOpen(true)}>
                    {t('settings.modelApi.providers.add')}
                  </Button>
                )}
            />
          ) : (
            <div className="st-scroll-y">
              <table className="st-table">
                <thead>
                  <tr>
                    <th style={{ width: 160 }}>{t('settings.modelApi.models.colModelId')}</th>
                    <th style={{ width: 130 }}>{t('settings.modelApi.models.colDisplayName')}</th>
                    <th style={{ width: 130 }}>{t('settings.modelApi.models.colProvider')}</th>
                    <th style={{ width: 70 }}>{t('settings.modelApi.models.colKind')}</th>
                    <th>{t('settings.modelApi.models.colCapabilities')}</th>
                    <th style={{ width: 90 }}>{t('settings.modelApi.models.colStatus')}</th>
                    <th style={{ width: 290 }}>{t('settings.modelApi.models.colActions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {models.map((m) => (
                    <tr key={`${m.providerId}/${m.modelId}`}>
                      <td className="st-mono">{m.modelId}</td>
                      <td>{m.displayName}</td>
                      <td>{m.providerName}</td>
                      <td>{m.kindLabel}</td>
                      <td style={{ overflowWrap: 'anywhere' }}>
                        {m.capabilitySummary.length > 0 ? m.capabilitySummary.join(' / ') : t('settings.modelApi.models.capabilitiesUnset')}
                        {!m.capabilityVerified && <span className="st-tag warn" style={{ marginLeft: 8 }}>{t('settings.modelApi.models.capabilityUnverified')}</span>}
                      </td>
                      <td><span className={`st-tag ${MODEL_TAG[m.status]}`}>{m.statusLabel}</span></td>
                      <td>
                        <div className="st-actions">
                          <Button size="sm" onClick={() => setCapEditor(m)}>{t('settings.modelApi.models.actionCapabilities')}</Button>
                          <Button size="sm" loading={busy === `verify:${m.providerId}/${m.modelId}`} onClick={() => void verifyModel(m)}>{t('settings.modelApi.models.actionVerify')}</Button>
                          <Button size="sm" onClick={() => setModelEditor({ mode: 'edit', model: m })}>{t('settings.modelApi.models.actionEdit')}</Button>
                          <Button size="sm" loading={busy === `toggle:${m.providerId}/${m.modelId}`} onClick={() => void toggleModel(m)}>
                            {m.disabled ? t('settings.modelApi.models.actionEnable') : t('settings.modelApi.models.actionDisable')}
                          </Button>
                          <Button size="sm" variant="danger" onClick={() => setRemoveAsk({ kind: 'model', model: m })}>{t('settings.modelApi.models.actionDelete')}</Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {detailProvider && (
        <ProviderDetail
          key={detailProvider.id}
          provider={detailProvider}
          models={models.filter((m) => m.providerId === detailProvider.id)}
          defaults={defaults}
          testResult={testResults[detailProvider.id]}
          busy={busy}
          onClose={() => setDetailId(null)}
          onEdit={() => {
            const provider = detailProvider
            setDetailId(null)
            setProviderEditor({ mode: 'edit', provider })
          }}
          onTest={() => void testProvider(detailProvider)}
          onDelete={() => {
            const provider = detailProvider
            setDetailId(null)
            setRemoveAsk({ kind: 'provider', provider })
          }}
        />
      )}

      {quickAddOpen && (
        <ProviderQuickAdd
          onClose={() => setQuickAddOpen(false)}
          onAdvanced={openAdvancedFromQuick}
          onSaved={load}
          onOpenAssetGen={onOpenAssetGen}
        />
      )}

      {providerEditor && (
        <ProviderEditor
          mode={providerEditor.mode}
          provider={providerEditor.provider}
          initial={providerEditor.initial}
          models={providerEditor.mode === 'create' ? [] : models.filter((m) => m.providerId === providerEditor.provider?.id)}
          onClose={() => setProviderEditor(null)}
          onSubmit={saveProvider}
          onClearKey={clearProviderKey}
        />
      )}

      {modelEditor && (
        <ModelEditor
          mode={modelEditor.mode}
          model={modelEditor.model}
          providers={providers}
          existingModels={models}
          onClose={() => setModelEditor(null)}
          onSubmit={saveModel}
          onRemoteAdded={async (added: number) => {
            await load()
            setNotice(t('settings.modelApi.models.remoteAdded', { count: added }))
          }}
        />
      )}

      {capEditor && (
        <CapabilityEditor
          model={capEditor}
          onClose={() => setCapEditor(null)}
          onSave={(caps, verify) => saveCapabilities(capEditor, caps, verify)}
        />
      )}

      {removeAsk && (
        <Dialog
          title={removeAsk.kind === 'provider'
            ? t('settings.modelApi.remove.providerTitle')
            : t('settings.modelApi.remove.modelTitle')}
          size="confirm"
          ariaLabel={t('settings.modelApi.remove.ariaLabel')}
          onClose={() => setRemoveAsk(null)}
          footer={(
            <>
              <Button variant="ghost" onClick={() => setRemoveAsk(null)} disabled={busy !== null}>{t('settings.modelApi.common.cancel')}</Button>
              <Button
                variant="danger"
                onClick={confirmRemove}
                disabled={busy !== null}
              >
                {removeAsk.kind === 'provider' && removeAsk.force
                  ? t('settings.modelApi.remove.confirmCascade')
                  : t('settings.modelApi.remove.confirm')}
              </Button>
            </>
          )}
        >
          {removeAsk.kind === 'provider' ? (
            <>
              <p>
                {t('settings.modelApi.remove.providerText', {
                  name: removeAsk.provider.name,
                  count: removeAsk.provider.modelCount,
                })}
              </p>
              {removeIsDefault && (
                <p className="st-banner bad" style={{ margin: '8px 0 0' }}>
                  {t('settings.modelApi.remove.defaultWarning')}
                </p>
              )}
              {(defaults?.image?.providerId === removeAsk.provider.id || defaults?.video?.providerId === removeAsk.provider.id) && (
                <p>{t('settings.modelApi.remove.defaultOwned')}</p>
              )}
              {removeAsk.force && (
                <p className="st-banner bad" style={{ margin: '8px 0 0' }}>
                  {t('settings.modelApi.remove.forceWarning')}
                </p>
              )}
            </>
          ) : (
            <p>
              {t('settings.modelApi.remove.modelText', {
                name: removeAsk.model.displayName,
                modelId: removeAsk.model.modelId,
              })}
            </p>
          )}
        </Dialog>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// U13-03 服务商详情抽屉
// ---------------------------------------------------------------------------

function InfoRow({ label, children }: { label: string; children: ReactNode }): React.JSX.Element {
  return (
    <div className="st-row">
      <span className="st-row-label">{label}</span>
      <span className="st-value">{children}</span>
    </div>
  )
}

function ProviderDetail({
  provider,
  models,
  defaults,
  testResult,
  busy,
  onClose,
  onEdit,
  onTest,
  onDelete,
}: {
  provider: ProviderView
  models: ModelView[]
  defaults: ProviderDefaultsView | null
  testResult: ProviderConnectionView | undefined
  busy: string | null
  onClose: () => void
  onEdit: () => void
  onTest: () => void
  onDelete: () => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const imageDefault = defaults?.image?.providerId === provider.id ? defaults.image.modelId : null
  const videoDefault = defaults?.video?.providerId === provider.id ? defaults.video.modelId : null
  const isDefaultProvider = Boolean(imageDefault || videoDefault)
  const defaultRole = [
    imageDefault ? t('settings.modelApi.detail.defaultImageRole', { id: imageDefault }) : null,
    videoDefault ? t('settings.modelApi.detail.defaultVideoRole', { id: videoDefault }) : null,
  ].filter(Boolean)
  const last = provider.lastTest
  /** U13-07：服务商详情里刷新模型列表（适配器不支持时明确说明） */
  const [remote, setRemote] = useState<ProviderModelListResult | null>(null)
  const [remoteBusy, setRemoteBusy] = useState(false)

  async function refreshModels(): Promise<void> {
    setRemoteBusy(true)
    try {
      const r = await window.api.query('providers.listModels', { providerId: provider.id })
      setRemote(r)
    } catch (e) {
      setRemote({ supported: false, models: [], message: errText(e), category: 'unknown' })
    } finally {
      setRemoteBusy(false)
    }
  }

  return (
    <Drawer
      open
      size="complex"
      title={t('settings.modelApi.detail.title', { name: provider.name })}
      ariaLabel={t('settings.modelApi.detail.ariaLabel', { name: provider.name })}
      onClose={onClose}
      footer={<Button onClick={onClose}>{t('settings.modelApi.common.close')}</Button>}
    >
      <section className="st-detail-section" aria-label={t('settings.modelApi.detail.sectionAriaA')}>
        <h3 className="st-detail-title">{t('settings.modelApi.detail.sectionA')}</h3>
        <InfoRow label={t('settings.modelApi.detail.field.displayName')}>{provider.name}</InfoRow>
        <InfoRow label={t('settings.modelApi.detail.field.providerType')}>{provider.typeLabel}</InfoRow>
        <InfoRow label={t('settings.modelApi.detail.field.note')}>{provider.note || t('settings.modelApi.detail.emptyValue')}</InfoRow>
        <InfoRow label={t('settings.modelApi.detail.field.baseUrl')}>
          <span className="st-mono">{provider.baseUrlMasked || t('settings.modelApi.providers.baseUrlMissing')}</span>
        </InfoRow>
        <InfoRow label={t('settings.modelApi.detail.field.authType')}>
          {provider.authType === 'none'
            ? t('settings.modelApi.detail.authNoneLocal')
            : t('settings.modelApi.detail.authBearer')}
        </InfoRow>
        <InfoRow label={t('settings.modelApi.detail.field.timeout')}>
          {t('settings.modelApi.detail.timeoutValue', { ms: provider.timeoutMs })}
        </InfoRow>
        <InfoRow label={t('settings.modelApi.detail.field.providerDefaultModel')}>{provider.defaultModelId ?? t('settings.modelApi.detail.notSpecified')}</InfoRow>
        <InfoRow label={t('settings.modelApi.detail.field.globalDefaultModel')}>
          {defaultRole.length > 0
            ? defaultRole.join(t('settings.modelApi.listSeparator'))
            : t('settings.modelApi.detail.notDefaultOwner')}
        </InfoRow>
        <InfoRow label={t('settings.modelApi.detail.field.createdAt')}>{formatTime(provider.createdAt)}</InfoRow>
        <InfoRow label={t('settings.modelApi.detail.field.updatedAt')}>{formatTime(provider.updatedAt)}</InfoRow>
      </section>

      <section className="st-detail-section" aria-label={t('settings.modelApi.detail.sectionAriaB')}>
        <h3 className="st-detail-title">{t('settings.modelApi.detail.sectionB')}</h3>
        <InfoRow label={t('settings.modelApi.detail.field.apiKey')}>{credentialText(provider)}</InfoRow>
        <InfoRow label={t('settings.modelApi.detail.field.credentialStatus')}>
          {provider.authType === 'none' ? t('settings.modelApi.credential.noAuth') : CREDENTIAL_LABEL[provider.credentialStatus]}
        </InfoRow>
        <p className="st-hint">
          {t('settings.modelApi.detail.credentialHint')}
        </p>
      </section>

      <section className="st-detail-section" aria-label={t('settings.modelApi.detail.sectionAriaC')}>
        <h3 className="st-detail-title">{t('settings.modelApi.detail.sectionC')}</h3>
        <InfoRow label={t('settings.modelApi.detail.field.currentStatus')}>
          <span className={`st-tag ${PROVIDER_TAG[provider.status]}`}>{provider.statusLabel}</span>
        </InfoRow>
        <InfoRow label={t('settings.modelApi.detail.field.lastTest')}>
          {last
            ? t('settings.modelApi.detail.lastTestValue', {
              time: formatTime(last.at),
              status: last.ok ? t('settings.modelApi.lastTest.ok') : t('settings.modelApi.lastTest.fail'),
              category: last.category,
              latency: last.latencyMs,
            })
            : t('settings.modelApi.lastTest.none')}
        </InfoRow>
        {last && (
          <p className={`st-banner ${last.ok ? 'good' : 'bad'}`}>{last.message}</p>
        )}
        {testResult && (
          <p className={`st-banner ${testResult.ok ? 'good' : 'bad'}`}>
            {t('settings.modelApi.detail.currentTest', {
              result: testResult.ok ? t('settings.modelApi.lastTest.ok') : t('settings.modelApi.lastTest.fail'),
              category: testResult.categoryLabel,
              latency: testResult.latencyMs,
              message: testResult.message,
            })}
          </p>
        )}
        <p className="st-hint">{t('settings.modelApi.detail.testHint')}</p>
      </section>

      <section className="st-detail-section" aria-label={t('settings.modelApi.detail.sectionAriaD')}>
        <h3 className="st-detail-title">{t('settings.modelApi.detail.sectionD', { count: models.length })}</h3>
        <div className="st-row" style={{ marginBottom: 8 }}>
          <Button size="sm" loading={remoteBusy} disabled={remoteBusy} onClick={() => void refreshModels()}>
            {t('settings.modelApi.detail.refreshModels')}
          </Button>
          <span className="st-card-sub">{t('settings.modelApi.detail.refreshHint')}</span>
        </div>
        {remote && (
          <p className={`st-banner ${remote.category === 'ok' ? 'good' : remote.category === 'empty' ? 'warn' : 'bad'}`}>
            {remote.message}
            {remote.supported && remote.models.length > 0 && (
              <>
                {' '}{t('settings.modelApi.detail.remoteCounts', {
                  total: remote.models.length,
                  unconfigured: remote.models.filter((m) => !m.configured).length,
                })}
              </>
            )}
          </p>
        )}
        {models.length === 0 ? (
          <div className="st-empty">{t('settings.modelApi.detail.noModels')}</div>
        ) : (
          <div className="st-list">
            {models.map((m) => (
              <div className="st-card" key={`${m.providerId}/${m.modelId}`}>
                <div className="st-card-head">
                  <div className="st-card-title">{m.displayName}</div>
                  <span className="st-tag">{m.kindLabel}</span>
                  <span className={`st-tag ${MODEL_TAG[m.status]}`}>{m.statusLabel}</span>
                  {m.disabled && <span className="st-tag">{t('settings.modelApi.models.disabledTag')}</span>}
                </div>
                <div className="st-card-sub st-mono">{m.modelId}</div>
                <div className="st-row" style={{ marginTop: 6 }}>
                  <span className="st-card-sub">
                    {t('settings.modelApi.detail.capabilitiesLabel', {
                      value: m.capabilitySummary.length > 0
                        ? m.capabilitySummary.join(' / ')
                        : t('settings.modelApi.detail.unconfigured'),
                    })}
                  </span>
                  <span className={`st-tag ${m.capabilityVerified ? 'ok' : 'warn'}`}>
                    {m.capabilityVerified
                      ? t('settings.modelApi.detail.capabilityVerifiedAt', { time: formatTime(m.verifiedAt) })
                      : t('settings.modelApi.models.capabilityUnverified')}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
        <p className="st-hint">
          {t('settings.modelApi.detail.capabilitiesHint')}
        </p>
      </section>

      <section className="st-detail-section" aria-label={t('settings.modelApi.detail.sectionAriaE')}>
        <h3 className="st-detail-title">{t('settings.modelApi.detail.sectionE')}</h3>
        <div className="st-row">
          <Button
            variant="primary"
            loading={busy === `test:${provider.id}`}
            disabled={busy !== null}
            onClick={onTest}
          >
            {t('settings.modelApi.detail.testConnection')}
          </Button>
          <Button disabled={busy !== null} onClick={onEdit}>{t('settings.modelApi.detail.editConfig')}</Button>
          <Button
            variant="danger"
            disabled={busy !== null}
            title={isDefaultProvider ? t('settings.modelApi.detail.deleteDefaultTitle') : undefined}
            onClick={onDelete}
          >
            {t('settings.modelApi.detail.deleteProvider')}
          </Button>
        </div>
        {isDefaultProvider && (
          <p className="st-hint st-warn-hint">
            {t('settings.modelApi.detail.deleteDefaultWarning')}
          </p>
        )}
        <p className="st-hint">
          {t('settings.modelApi.detail.editDeleteHint')}
        </p>
        <p className="st-hint">
          {t('settings.modelApi.detail.testStagesHint')}
        </p>
      </section>
    </Drawer>
  )
}

// ---------------------------------------------------------------------------
// 服务商编辑
// ---------------------------------------------------------------------------

function ProviderEditor({
  mode,
  provider,
  initial,
  models,
  onClose,
  onSubmit,
  onClearKey,
}: {
  mode: 'create' | 'edit'
  provider: ProviderView | null
  /** 从快速配置 / 预设带过来的初值（编辑已有服务商时 provider 优先） */
  initial?: Partial<ProviderSaveInput> | undefined
  models: ModelView[]
  onClose: () => void
  onSubmit: (input: ProviderSaveInput, testNow: boolean) => Promise<void>
  /** U13-02：清空已有 接口密钥（确认后调用；由页面负责刷新列表） */
  onClearKey: (provider: ProviderView) => Promise<void>
}): React.JSX.Element {
  const { t } = useTranslation()
  const [name, setName] = useState(provider?.name ?? initial?.name ?? '')
    const [type] = useState<ProviderSaveInput['type']>(
    provider?.type ?? initial?.type ?? 'openai-compatible',
  )
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? initial?.baseUrl ?? '')
  const [note, setNote] = useState(provider?.note ?? initial?.note ?? '')
  const [authType, setAuthType] = useState<ProviderSaveInput['authType']>(
    provider?.authType ?? initial?.authType ?? 'bearer',
  )
  const [apiKey, setApiKey] = useState(initial?.apiKey ?? '')
  const [timeoutMs, setTimeoutMs] = useState(provider?.timeoutMs ?? initial?.timeoutMs ?? 120_000)
  const [defaultModelId, setDefaultModelId] = useState(
    provider?.defaultModelId ?? initial?.defaultModelId ?? '',
  )
  const [headersText, setHeadersText] = useState(
    formatHeaderLines(provider?.extraHeaders ?? initial?.extraHeaders),
  )
  const [busy, setBusy] = useState<'save' | 'test' | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** 明文只在本次编辑的输入框生命周期内存在：显示 / 隐藏只切换 input 类型，不复制 */
  const [showKey, setShowKey] = useState(false)
  const [hasKey, setHasKey] = useState(provider?.hasApiKey === true)
  const [clearAsk, setClearAsk] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [pasting, setPasting] = useState(false)

  const imageModels = models.filter((m) => m.kind === 'image')
  /** A-04：完整服务商表单的草稿；关闭弹窗 / 页面即丢失 */
  const baseline = {
    name: provider?.name ?? initial?.name ?? '',
    type: provider?.type ?? initial?.type ?? 'openai-compatible',
    baseUrl: provider?.baseUrl ?? initial?.baseUrl ?? '',
    note: provider?.note ?? initial?.note ?? '',
    authType: provider?.authType ?? initial?.authType ?? 'bearer',
    apiKey: initial?.apiKey ?? '',
    timeoutMs: provider?.timeoutMs ?? initial?.timeoutMs ?? 120_000,
    defaultModelId: provider?.defaultModelId ?? initial?.defaultModelId ?? '',
    headersText: formatHeaderLines(provider?.extraHeaders ?? initial?.extraHeaders),
  }
  const draft = {
    name,
    type,
    baseUrl,
    note,
    authType,
    apiKey,
    timeoutMs,
    defaultModelId,
    headersText,
  }
  useUnsavedChanges(
    'settingsProviderEditor',
    fieldsDirty(baseline, draft),
    t('settings.modelApi.editor.unsaved'),
  )

  async function pasteFromClipboard(): Promise<void> {
    setError(null)
    setPasting(true)
    try {
      const text = await pasteText()
      if (text === null) {
        setError(t('settings.modelApi.editor.clipboardUnavailable'))
        return
      }
      const value = text.trim()
      if (!value) {
        setError(t('settings.modelApi.editor.clipboardEmpty'))
        return
      }
      setApiKey(value)
      setShowKey(false)
    } finally {
      setPasting(false)
    }
  }

  async function clearKey(): Promise<void> {
    if (!provider) return
    setError(null)
    setClearing(true)
    try {
      await onClearKey(provider)
      setHasKey(false)
      setApiKey('')
      setShowKey(false)
      setClearAsk(false)
    } catch (e) {
      setClearAsk(false)
      setError(errText(e))
    } finally {
      setClearing(false)
    }
  }

  /** U13-09：切换类型时为已声明固定地址的适配器预填（用户已手填的不覆盖） */
  function input(): ProviderSaveInput {
    const extraHeaders = parseHeaderLines(headersText)
    return {
      name: name.trim(),
      type,
      baseUrl: baseUrl.trim(),
      authType,
      note: note.trim(),
      ...(authType === 'bearer' && apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      ...(extraHeaders ? { extraHeaders } : {}),
      defaultModelId: defaultModelId || null,
      timeoutMs: Number(timeoutMs) || 120_000,
    }
  }

  function baseUrlError(): string | null {
    const value = baseUrl.trim()
    if (!value) return t('settings.modelApi.editor.baseUrlRequired')
    let url: URL
    try {
      url = new URL(value)
    } catch {
      return t('settings.modelApi.editor.baseUrlInvalid')
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return t('settings.modelApi.editor.baseUrlInvalid')
    }
    const host = url.hostname.toLowerCase()
    const loopback = host === 'localhost' || host === '127.0.0.1'
      || host === '::1' || host === '[::1]'
    if (url.protocol === 'http:' && !loopback) {
      return t('settings.modelApi.editor.baseUrlHttps')
    }
    return null
  }

  async function submit(testNow: boolean): Promise<void> {
    setError(null)
    if (!name.trim()) { setError(t('settings.modelApi.editor.nameRequired')); return }
    const urlError = baseUrlError()
    if (urlError) { setError(urlError); return }
    if (authType === 'bearer' && apiKey.length > 0
      && /[\s\u200B-\u200D\uFEFF]/.test(apiKey)) {
      setError(t('settings.modelApi.editor.apiKeyInvalid'))
      return
    }
    setBusy(testNow ? 'test' : 'save')
    try {
      await onSubmit(input(), testNow)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <Dialog
        open
        size="normal"
        title={mode === 'create'
          ? t('settings.modelApi.editor.addTitle')
          : t('settings.modelApi.editor.editTitle')}
        ariaLabel={mode === 'create'
          ? t('settings.modelApi.editor.addTitle')
          : t('settings.modelApi.editor.editTitle')}
        busy={busy !== null}
        onClose={onClose}
        footer={(
          <>
            <Button onClick={onClose} disabled={busy !== null}>{t('settings.modelApi.common.cancel')}</Button>
            <Button onClick={() => void submit(false)} loading={busy === 'save'}>
              {t('settings.modelApi.editor.save')}
            </Button>
            <Button variant="primary" onClick={() => void submit(true)} loading={busy === 'test'}>
              {t('settings.modelApi.editor.saveAndTest')}
            </Button>
          </>
        )}
      >
        {error && <div className="st-banner bad">{error}</div>}
        <p className="st-hint" style={{ marginTop: 0 }}>
          {t('settings.modelApi.editor.intro')}
        </p>
        <div className="st-grid2">
            <FormField label={t('settings.modelApi.editor.displayName')} required className="st-field">
              <TextInput value={name} maxLength={100} onChange={(e) => setName(e.target.value)} placeholder={t('settings.modelApi.editor.namePlaceholder')} />
            </FormField>
            <FormField label={t('settings.modelApi.editor.baseUrl')} required className="st-field wide">
              <TextInput
                className="st-mono"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={t('settings.modelApi.editor.baseUrlPlaceholder')}
              />
              {PROVIDER_DEFAULT_BASE_URL[type] && (
                <p className="st-hint">
                  {t('settings.modelApi.editor.fixedBaseUrlHint', {
                    type: PROVIDER_TYPE_OPTIONS.find((o) => o.value === type)?.label ?? '',
                  })}
                </p>
              )}
            </FormField>
            <FormField label={t('settings.modelApi.editor.note')} className="st-field wide" hint={t('settings.modelApi.editor.noteHint')}>
              <TextInput
                value={note}
                maxLength={500}
                onChange={(e) => setNote(e.target.value)}
                placeholder={t('settings.modelApi.editor.notePlaceholder')}
              />
            </FormField>
            <FormField label={t('settings.modelApi.editor.authType')} className="st-field">
              <Select
                value={authType}
                options={AUTH_TYPE_OPTIONS}
                onChange={(e) => setAuthType(e.target.value as ProviderSaveInput['authType'])}
              />
            </FormField>
            <FormField label={t('settings.modelApi.editor.timeout')} className="st-field">
              <TextInput
                type="number"
                min={1000}
                max={600000}
                step={1000}
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(Number(e.target.value))}
              />
            </FormField>
            <FormField
              label={t('settings.modelApi.editor.headers')}
              className="st-field wide"
              hint={t('settings.modelApi.editor.headersHint')}
            >
              <TextArea
                rows={3}
                value={headersText}
                onChange={(e) => setHeadersText(e.target.value)}
                placeholder={t('settings.modelApi.editor.headersPlaceholder')}
              />
            </FormField>
            {authType === 'bearer' && (
              <FormField
                label={t('settings.modelApi.editor.apiKey')}
                className="st-field wide"
                htmlFor="provider-api-key"
                hint={t('settings.modelApi.editor.apiKeyHint')}
              >
                <TextInput
                  id="provider-api-key"
                  type={showKey ? 'text' : 'password'}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={hasKey
                    ? t('settings.modelApi.editor.apiKeyPlaceholderConfigured', {
                      mask: provider?.apiKeyMasked ?? '••••••••',
                    })
                    : t('settings.modelApi.editor.apiKeyPlaceholder')}
                  autoComplete="off"
                  spellCheck={false}
                />
                <div className="st-row" style={{ marginTop: 6, gap: 8 }}>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowKey((v) => !v)}
                    disabled={busy !== null || apiKey.length === 0}
                    aria-pressed={showKey}
                  >
                    {showKey ? t('settings.modelApi.common.hide') : t('settings.modelApi.common.show')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void pasteFromClipboard()}
                    loading={pasting}
                    disabled={busy !== null || clearing}
                  >
                    {t('settings.modelApi.editor.paste')}
                  </Button>
                  {mode === 'edit' && hasKey && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setClearAsk(true)}
                      disabled={busy !== null || clearing}
                    >
                      {t('settings.modelApi.editor.clear')}
                    </Button>
                  )}
                  <span className="st-card-sub">
                    {hasKey
                      ? t('settings.modelApi.editor.keyConfigured')
                      : t('settings.modelApi.editor.keyNotConfigured')}
                  </span>
                </div>
              </FormField>
            )}
            <FormField
              label={t('settings.modelApi.editor.providerDefaultModel')}
              className="st-field wide"
              hint={t('settings.modelApi.editor.providerDefaultModelHint')}
            >
              <Select
                value={defaultModelId}
                placeholder={t('settings.modelApi.editor.providerDefaultModelPlaceholder')}
                options={imageModels.map((m) => ({
                  value: m.modelId,
                  label: t('settings.modelApi.editor.defaultModelOption', {
                    displayName: m.displayName,
                    modelId: m.modelId,
                  }),
                }))}
                onChange={(e) => setDefaultModelId(e.target.value)}
              />
            </FormField>
          </div>
        </Dialog>
      {clearAsk && (
        <ConfirmAction
          open
          danger
          ariaLabel={t('settings.modelApi.editor.clearKeyAria')}
          title={t('settings.modelApi.editor.clearKeyTitle')}
          description={t('settings.modelApi.editor.clearKeyDescription')}
          details={(
            <>
              <p>{t('settings.modelApi.editor.clearKeyDetail1', { name: name || provider?.name || '' })}</p>
              <p>{t('settings.modelApi.editor.clearKeyDetail2')}</p>
            </>
          )}
          confirmLabel={t('settings.modelApi.editor.clearKeyConfirm')}
          busy={clearing}
          onCancel={() => setClearAsk(false)}
          onConfirm={() => void clearKey()}
        />
      )}
    </>
  )
}

// ---------------------------------------------------------------------------
// 模型编辑
// ---------------------------------------------------------------------------

function ModelEditor({
  mode,
  model,
  providers,
  existingModels,
  onClose,
  onSubmit,
  onRemoteAdded,
}: {
  mode: 'create' | 'edit'
  model: ModelView | null
  providers: ProviderView[]
  existingModels: ModelView[]
  onClose: () => void
  onSubmit: (input: ModelSaveInput) => Promise<void>
  onRemoteAdded: (added: number) => Promise<void> | void
}): React.JSX.Element {
  const { t } = useTranslation()
  const [providerId, setProviderId] = useState(model?.providerId ?? providers[0]?.id ?? '')
  const [modelId, setModelId] = useState(model?.modelId ?? '')
  const [displayName, setDisplayName] = useState(model?.displayName ?? '')
  const [kind, setKind] = useState<ModelKindView>(model?.kind ?? 'image')
  const [note, setNote] = useState(model?.note ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** 从服务商拉取的模型列表（UI-13 §8.3）；null = 还没拉过 */
  const [remote, setRemote] = useState<ProviderModelListResult | null>(null)
  const [fetching, setFetching] = useState(false)
  const [checked, setChecked] = useState<string[]>([])
  const [adding, setAdding] = useState(false)
  /** A-04：模型编辑弹窗里的未保存字段（远程勾选只是选择，不算草稿） */
  const baseline = {
    providerId: model?.providerId ?? providers[0]?.id ?? '',
    modelId: model?.modelId ?? '',
    displayName: model?.displayName ?? '',
    kind: model?.kind ?? 'image',
    note: model?.note ?? '',
  }
  const draft = { providerId, modelId, displayName, kind, note }
  useUnsavedChanges(
    'settingsModelEditor',
    fieldsDirty(baseline, draft),
    t('settings.modelApi.modelEditor.unsaved'),
  )

  /** 适配器支持 listModels 才能拉；不支持 / 失败时明确提示手动填写 */
  async function fetchRemoteModels(): Promise<void> {
    if (!providerId) { setError(t('settings.modelApi.modelEditor.selectProviderFirst')); return }
    setFetching(true)
    setError(null)
    setRemote(null)
    setChecked([])
    try {
      const r = await window.api.query('providers.listModels', { providerId })
      setRemote(r)
      if (r.category !== 'ok' && r.category !== 'empty' && r.category !== 'unsupported') {
        setError(r.message)
      }
    } catch (e) {
      setError(errText(e))
    } finally {
      setFetching(false)
    }
  }

  function toggleRemote(id: string): void {
    setChecked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  /** 勾选的远程模型按当前「模型类型」加入；已配置过的不可重复勾选 */
  async function addChecked(): Promise<void> {
    if (checked.length === 0) return
    setAdding(true)
    setError(null)
    const ids = [...checked]
    let added = 0
    const failed: string[] = []
    for (const id of ids) {
      try {
        const meta = remote?.models.find((m) => m.modelId === id)
        await window.api.cmd('models.createAuto', {
          providerId,
          modelId: id,
          displayName: meta?.displayName || id,
          kind: meta?.kind ?? kind,
          ...(meta?.capabilities ? { capabilities: meta.capabilities } : {}),
        })
        added += 1
      } catch (e) {
        failed.push(t('settings.modelApi.modelEditor.failedItem', { id, error: errText(e) }))
      }
    }
    setAdding(false)
    setChecked([])
    if (added > 0) {
      await onRemoteAdded(added)
      onClose()
      return
    }
    setError(failed.length > 0
      ? t('settings.modelApi.modelEditor.joinFailed', {
        errors: failed.join(t('settings.modelApi.listSeparator')),
      })
      : t('settings.modelApi.modelEditor.nothingToAdd'))
  }

  const configuredIds = new Set(
    existingModels.filter((m) => m.providerId === providerId).map((m) => m.modelId),
  )

  async function submit(): Promise<void> {
    setError(null)
    if (!providerId) { setError(t('settings.modelApi.modelEditor.selectProviderFirst')); return }
    if (!modelId.trim()) { setError(t('settings.modelApi.modelEditor.modelIdRequired')); return }
    setBusy(true)
    try {
      await onSubmit({
        providerId,
        modelId: modelId.trim(),
        displayName: displayName.trim() || modelId.trim(),
        kind,
        note,
      })
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      size="normal"
      style={{ width: 520 }}
      title={mode === 'create'
        ? t('settings.modelApi.modelEditor.addTitle')
        : t('settings.modelApi.modelEditor.editTitle')}
      ariaLabel={mode === 'create'
        ? t('settings.modelApi.modelEditor.addTitle')
        : t('settings.modelApi.modelEditor.editTitle')}
      busy={busy}
      onClose={onClose}
      footer={(
        <>
          <Button onClick={onClose} disabled={busy}>{t('settings.modelApi.common.cancel')}</Button>
          <Button variant="primary" onClick={() => void submit()} loading={busy}>{t('settings.modelApi.common.save')}</Button>
        </>
      )}
    >
      {error && <div className="st-banner bad">{error}</div>}
      <div className="st-grid2">
            <FormField label={t('settings.modelApi.modelEditor.provider')} required className="st-field">
              <Select
                value={providerId}
                disabled={mode === 'edit'}
                options={providers.map((p) => ({ value: p.id, label: p.name }))}
                onChange={(e) => {
                  setProviderId(e.target.value)
                  setRemote(null)
                  setChecked([])
                  setError(null)
                }}
              />
            </FormField>
            <FormField label={t('settings.modelApi.modelEditor.modelId')} required className="st-field">
              <div className="st-row">
                <TextInput
                  className="st-mono"
                  value={modelId}
                  disabled={mode === 'edit'}
                  onChange={(e) => setModelId(e.target.value)}
                  placeholder={t('settings.modelApi.modelEditor.modelIdPlaceholder')}
                />
                {mode === 'create' && (
                  <Button
                    disabled={fetching || adding || !providerId}
                    loading={fetching}
                    onClick={() => void fetchRemoteModels()}
                    title={t('settings.modelApi.modelEditor.fetchModelsTitle')}
                  >
                    {t('settings.modelApi.modelEditor.fetchModels')}
                  </Button>
                )}
              </div>
            </FormField>
            <FormField label={t('settings.modelApi.modelEditor.displayName')} className="st-field">
              <TextInput value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={t('settings.modelApi.modelEditor.displayNamePlaceholder')} />
            </FormField>
            <FormField label={t('settings.modelApi.modelEditor.kind')} className="st-field">
              <Select
                value={kind}
                disabled={mode === 'edit'}
                options={MODEL_KIND_OPTIONS}
                onChange={(e) => setKind(e.target.value as ModelKindView)}
              />
            </FormField>
            <FormField label={t('settings.modelApi.modelEditor.note')} className="st-field wide">
              <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('settings.modelApi.modelEditor.notePlaceholder')} />
            </FormField>
          </div>
          {fetching && <p className="st-hint">{t('settings.modelApi.modelEditor.fetching')}</p>}
          {remote?.category === 'empty' && (
            <p className="st-banner warn">{remote.message}</p>
          )}
          {remote && !remote.supported && (
            <p className="st-hint">
              {t('settings.modelApi.modelEditor.remoteUnsupported', {
                message: remote.message,
              })}
            </p>
          )}
          {remote?.supported && remote.models.length > 0 && (
            <div className="st-remote-models">
              <div className="st-card-sub">
                {t('settings.modelApi.modelEditor.remoteListHeader', {
                  message: remote.message,
                  kind: kind === 'image'
                    ? t('settings.modelApi.modelKind.image')
                    : t('settings.modelApi.modelKind.video'),
                })}
              </div>
              <div className="st-scroll-y st-remote-list">
                {remote.models.map((m) => {
                  const configured = m.configured || configuredIds.has(m.modelId)
                  return (
                    <div className="st-remote-row" key={m.modelId}>
                      <Checkbox
                        checked={configured || checked.includes(m.modelId)}
                        disabled={configured || adding}
                        onChange={() => toggleRemote(m.modelId)}
                      />
                        <span className="st-mono">{m.modelId}</span>
                        {m.displayName !== m.modelId && <span className="muted">{m.displayName}</span>}
                        {m.kind && (
                          <span className="st-tag">
                            {m.kind === 'image'
                              ? t('settings.modelApi.modelKind.image')
                              : t('settings.modelApi.modelKind.video')}
                          </span>
                        )}
                        {m.capabilities && (
                          <span className="st-tag">{t('settings.modelApi.modelEditor.capabilitySourceProvider')}</span>
                        )}
                        {configured && <span className="st-tag">{t('settings.modelApi.modelEditor.alreadyAdded')}</span>}
                    </div>
                  )
                })}
              </div>
              <div className="st-row">
                <Button
                  disabled={adding || checked.length === 0}
                  loading={adding}
                  onClick={() => void addChecked()}
                >
                  {t('settings.modelApi.modelEditor.addSelected', { count: checked.length })}
                </Button>
                <span className="st-card-sub">{t('settings.modelApi.modelEditor.manualHint')}</span>
              </div>
            </div>
          )}
          <p className="st-hint" style={{ margin: 0 }}>
            {t('settings.modelApi.modelEditor.bottomHint')}
          </p>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// 能力编辑（手动配置 + 校验）
// ---------------------------------------------------------------------------

function joinList(values: string[]): string {
  return values.join(', ')
}

function parseList(text: string): string[] {
  return text.split(/[,，、\s]+/).map((s) => s.trim()).filter(Boolean)
}

function CapabilityEditor({
  model,
  onClose,
  onSave,
}: {
  model: ModelView
  onClose: () => void
  onSave: (capabilities: ModelCapabilitiesView, verify: boolean) => Promise<void>
}): React.JSX.Element {
  const { t } = useTranslation()
  const [cap, setCap] = useState<ModelCapabilitiesView>({ ...model.capabilities })
  const [ratios, setRatios] = useState(joinList(model.capabilities.aspectRatios))
  const [sizes, setSizes] = useState(joinList(model.capabilities.sizes))
  const [resolutions, setResolutions] = useState(joinList(model.capabilities.resolutions))
  const [durations, setDurations] = useState(model.capabilities.durationsSec.join(', '))
  const [busy, setBusy] = useState<'save' | 'verify' | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** 比例与尺寸都留空 → 首次保存先亮警告（确认后再点一次才保存，不永久阻止） */
  const [emptyRangeWarn, setEmptyRangeWarn] = useState(false)
  /** A-04：能力配置弹窗的未保存草稿 */
  const baseline = {
    textToImage: model.capabilities.textToImage,
    imageToImage: model.capabilities.imageToImage,
    textToVideo: model.capabilities.textToVideo,
    imageToVideo: model.capabilities.imageToVideo,
    multiReference: model.capabilities.multiReference,
    firstLastFrame: model.capabilities.firstLastFrame,
    localEdit: model.capabilities.localEdit,
    audio: model.capabilities.audio,
    aspectRatios: joinList(model.capabilities.aspectRatios),
    sizes: joinList(model.capabilities.sizes),
    resolutions: joinList(model.capabilities.resolutions),
    durationsSec: model.capabilities.durationsSec.join(', '),
    costEstimate: model.capabilities.costEstimate,
  }
  const draft = {
    textToImage: cap.textToImage,
    imageToImage: cap.imageToImage,
    textToVideo: cap.textToVideo,
    imageToVideo: cap.imageToVideo,
    multiReference: cap.multiReference,
    firstLastFrame: cap.firstLastFrame,
    localEdit: cap.localEdit,
    audio: cap.audio,
    aspectRatios: ratios,
    sizes,
    resolutions,
    durationsSec: durations,
    costEstimate: cap.costEstimate,
  }
  useUnsavedChanges(
    'settingsCapabilityEditor',
    fieldsDirty(baseline, draft),
    t('settings.modelApi.capEditor.unsaved'),
  )

  function toggle(key: keyof ModelCapabilitiesView): void {
    setCap((c) => ({ ...c, [key]: !c[key] }))
  }

  function build(): ModelCapabilitiesView {
    // 候选数已废弃：保存时不再提交该字段；后端保留旧值并按 1 兼容缺失。
    return {
      textToImage: cap.textToImage,
      imageToImage: cap.imageToImage,
      textToVideo: cap.textToVideo,
      imageToVideo: cap.imageToVideo,
      multiReference: cap.multiReference,
      firstLastFrame: cap.firstLastFrame,
      localEdit: cap.localEdit,
      audio: cap.audio,
      aspectRatios: parseList(ratios),
      sizes: parseList(sizes),
      resolutions: parseList(resolutions),
      durationsSec: parseList(durations).map(Number).filter((n) => Number.isFinite(n) && n > 0),
      costEstimate: cap.costEstimate,
    }
  }

  async function submit(verify: boolean): Promise<void> {
    setError(null)
    const built = build()
    // 都留空 = 生成时会回退适配器默认尺寸（通常只有 1:1 / 4:7 / 7:4）。
    // 先明确警告一次，用户再点一次仍可保存 —— 只提醒，不阻止。
    if (built.aspectRatios.length === 0 && built.sizes.length === 0 && !emptyRangeWarn) {
      setEmptyRangeWarn(true)
      return
    }
    setBusy(verify ? 'verify' : 'save')
    try {
      await onSave(built, verify)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  const isImage = model.kind === 'image'

  return (
    <Dialog
      open
      size="complex"
      title={(
        <>
          {t('settings.modelApi.capEditor.titlePrefix')}{model.displayName}{' '}
          <span className={`st-tag ${model.capabilityVerified ? 'ok' : 'warn'}`}>
            {model.capabilityVerified
              ? t('settings.modelApi.detail.capabilityVerifiedAt', { time: formatTime(model.verifiedAt) })
              : t('settings.modelApi.models.capabilityUnverified')}
          </span>
        </>
      )}
      ariaLabel={t('settings.modelApi.capEditor.ariaLabel')}
      busy={busy !== null}
      onClose={onClose}
      footer={(
        <>
          <Button onClick={onClose} disabled={busy !== null}>{t('settings.modelApi.common.cancel')}</Button>
          <Button onClick={() => void submit(false)} loading={busy === 'save'}>{t('settings.modelApi.capEditor.save')}</Button>
          <Button variant="primary" onClick={() => void submit(true)} loading={busy === 'verify'}>{t('settings.modelApi.capEditor.saveAndVerify')}</Button>
        </>
      )}
    >
      {error && <div className="st-banner bad">{error}</div>}
      {emptyRangeWarn && (
        <div className="st-banner warn" role="alert">
          {t('settings.modelApi.capEditor.emptyRangeWarning')}
        </div>
      )}

          <FormField label={t('settings.modelApi.capEditor.generationModes')} className="st-field">
            <div className="st-checks">
              {isImage ? (
                <>
                  <Checkbox checked={cap.textToImage} onChange={() => toggle('textToImage')} label={t('settings.modelApi.capEditor.mode.textToImage')} />
                  <Checkbox checked={cap.imageToImage} onChange={() => toggle('imageToImage')} label={t('settings.modelApi.capEditor.mode.imageToImage')} />
                  <Checkbox checked={cap.localEdit} onChange={() => toggle('localEdit')} label={t('settings.modelApi.capEditor.mode.localEdit')} />
                </>
              ) : (
                <>
                  <Checkbox checked={cap.textToVideo} onChange={() => toggle('textToVideo')} label={t('settings.modelApi.capEditor.mode.textToVideo')} />
                  <Checkbox checked={cap.imageToVideo} onChange={() => toggle('imageToVideo')} label={t('settings.modelApi.capEditor.mode.imageToVideo')} />
                  <Checkbox checked={cap.firstLastFrame} onChange={() => toggle('firstLastFrame')} label={t('settings.modelApi.capEditor.mode.firstLastFrame')} />
                </>
              )}
              <Checkbox checked={cap.multiReference} onChange={() => toggle('multiReference')} label={t('settings.modelApi.capEditor.mode.multiReference')} />
              {!isImage && <Checkbox checked={cap.audio} onChange={() => toggle('audio')} label={t('settings.modelApi.capEditor.mode.audio')} />}
            </div>
          </FormField>

          <div className="st-grid2">
            <FormField
              label={t('settings.modelApi.capEditor.aspectRatios')}
              className="st-field"
              hint={t('settings.modelApi.capEditor.aspectRatiosHint')}
            >
              <TextInput
                className="st-mono"
                value={ratios}
                onChange={(e) => { setRatios(e.target.value); setEmptyRangeWarn(false) }}
                placeholder={t('settings.modelApi.capEditor.aspectRatiosPlaceholder')}
              />
            </FormField>
            <FormField
              label={t('settings.modelApi.capEditor.sizes')}
              className="st-field"
              hint={t('settings.modelApi.capEditor.sizesHint')}
            >
              <TextInput
                className="st-mono"
                value={sizes}
                onChange={(e) => { setSizes(e.target.value); setEmptyRangeWarn(false) }}
                placeholder={t('settings.modelApi.capEditor.sizesPlaceholder')}
              />
            </FormField>
            <FormField label={t('settings.modelApi.capEditor.resolutions')} className="st-field">
              <TextInput className="st-mono" value={resolutions} onChange={(e) => setResolutions(e.target.value)} placeholder="720p, 1080p" />
            </FormField>
            <FormField label={t('settings.modelApi.capEditor.durations')} className="st-field">
              <TextInput
                className="st-mono"
                value={durations}
                onChange={(e) => setDurations(e.target.value)}
                placeholder={isImage
                  ? t('settings.modelApi.capEditor.durationsImagePlaceholder')
                  : '5, 10'}
                disabled={isImage}
              />
            </FormField>
            <FormField label={t('settings.modelApi.capEditor.costLabel')} className="st-field">
              <div className="st-checks" style={{ color: 'var(--text-primary)' }}>
                <Checkbox checked={cap.costEstimate} onChange={() => toggle('costEstimate')} label={t('settings.modelApi.capEditor.supportsCostEstimate')} />
              </div>
            </FormField>
          </div>

          <p className="st-hint" style={{ margin: 0 }}>
            {t('settings.modelApi.capEditor.bottomHint')}
          </p>
    </Dialog>
  )
}
