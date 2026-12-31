/**
 * 设置 →「模型与 API」（UI-13）。
 *
 * 服务商 / 模型 / 能力 / 默认模型四块：
 *   · Key 只写进 SecretStore，界面只显示掩码或「已配置/未配置/读取失败」；
 *   · 模型能力是**用户手动配置 + 校验**，绝不按模型名称推断（讨论20 R-017）；
 *   · 默认图片 / 视频模型各自一个，未配置时明确显示「尚未设置」。
 *
 * U13-03：服务商卡片的唯一主操作是「管理」，详情在右侧抽屉（UI-15 Drawer，复杂档 480）里：
 *   A 基本信息 / B 凭据状态 / C 连接状态 / D 模型与能力 / E 操作（测试、编辑、删除）。
 * U15-02：本页按钮 / 输入框 / 下拉全部走 ui/ 通用组件，不再写 legacy `ui-btn` / `ui-input` / `ui-select`。
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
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

const CREDENTIAL_LABEL = {
  configured: '已配置',
  missing: '未配置',
  read_error: '凭据读取失败',
} as const

const MODEL_KIND_OPTIONS: SelectOption[] = [
  { value: 'image', label: '图片' },
  { value: 'video', label: '视频' },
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
      const statusNote = m.status === 'unverified' ? ' · 能力尚未验证' : ''
      return {
        value: refValue({ providerId: m.providerId, modelId: m.modelId }),
        label: `${m.displayName}（${m.modelId}）· ${provider?.name ?? m.providerName}${statusNote}`,
      }
    })
  // 当前默认如果已不可用，仍要显示出来（否则原生下拉会显示空白，用户不知道当前值）
  if (current && !options.some((o) => o.value === refValue(current))) {
    const model = models.find((m) => m.providerId === current.providerId && m.modelId === current.modelId)
    options.unshift({
      value: refValue(current),
      label: `${model?.displayName ?? current.modelId}（当前默认，当前不可用，请另选）`,
      disabled: true,
    })
  }
  return options
}

function credentialText(provider: ProviderView): string {
  if (provider.authType === 'none') return '无需认证'
  if (provider.credentialStatus === 'configured') return `已配置 ${provider.apiKeyMasked ?? ''}`.trim()
  return CREDENTIAL_LABEL[provider.credentialStatus]
}

function lastTestText(provider: ProviderView): string {
  const t = provider.lastTest
  if (!t) return '未测试'
  return `${formatTime(t.at)} · ${t.ok ? '成功' : '失败'} · ${t.latencyMs}ms`
}

export default function ModelApiSettings({
  onOpenAssetGen,
}: {
  /** 「去图片生成」入口（由外壳注入；没有打开项目时不提供） */
  onOpenAssetGen?: (() => void) | undefined
} = {}): React.JSX.Element {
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
        setError(`服务商已保存，但连接测试失败：${result.categoryLabel} · ${result.message}`)
        return
      }
    }
    setProviderEditor(null)
    setNotice(testNow
      ? `服务商已保存，连接测试成功（${latency}ms）`
      : (editing ? '服务商配置已保存' : '服务商已新增'))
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
      setNotice(`已清空「${p.name}」的 接口密钥：凭据已从 系统 安全凭据存储删除，服务商配置文件 只保留凭据引用`)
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
      if (result.ok) setNotice(`「${provider.name}」连接测试成功（${result.latencyMs}ms）`)
      else setError(`「${provider.name}」连接测试失败：${result.categoryLabel} · ${result.message}`)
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
      setNotice(`服务商「${p.name}」已恢复，可以继续提交任务`)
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
      setNotice(`服务商「${provider.name}」已删除`)
    } catch (e) {
      const code = (e as Error & { code?: string }).code
      if (code === 'providerInUse' && !force) {
        setRemoveAsk({ kind: 'provider', provider, force: true })
        setError('该服务商下还有模型或是默认模型所属：再点一次「确认连带删除」会连同模型配置一起删除（历史任务不受影响）。')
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
      setNotice(next[kind] ? '默认模型已更新' : '已取消默认模型')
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
      setNotice(`模型「${saved.displayName}」已保存`)
      return
    }
    const created = await window.api.cmd('models.create', input)
    await load()
    setModelEditor(null)
    setCapEditor(created)
    setNotice('模型已新增；请配置并自检能力')
  }

  async function removeModel(model: ModelView): Promise<void> {
    setRemoveAsk(null)
    setBusy(`delm:${model.providerId}/${model.modelId}`)
    setError(null)
    setNotice(null)
    try {
      await window.api.cmd('models.remove', { providerId: model.providerId, modelId: model.modelId })
      await load()
      setNotice(`模型「${model.displayName}」已删除`)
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
      setNotice(model.disabled ? '模型已启用' : '模型已停用（不再出现在工作区可选列表）')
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
      if (r.ok) setNotice(`模型「${model.displayName}」能力自检通过（本地结构检查，不请求服务商）`)
      else setError(`能力自检未通过：${r.errors.join('；')}`)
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
        throw new Error(`能力自检未通过：${r.errors.join('；')}`)
      }
    }
    await load()
    setCapEditor(null)
    setNotice(verify ? '能力已保存并自检通过（本地结构检查）' : '能力已保存（尚未验证）')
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
              title="服务商与模型读取失败"
              description={page.error ?? '请重试；读取失败不代表尚未配置服务商或模型。'}
              action={<Button variant="ghost" onClick={() => void load()}>重试</Button>}
            />
          )
          : <LoadingBlock message="正在读取服务商与模型配置…" />}
      </div>
    )
  }

  return (
    <div className="settings-panel">
      {(error ?? page.error) && <div className="st-banner bad" role="alert">{error ?? page.error}</div>}
      {notice && <div className="st-banner good">{notice}</div>}

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">服务商</h2>
        <span className="st-card-sub">接口密钥只进系统安全凭据存储，界面读不回明文</span>
          <span className="st-spacer" />
          <Button variant="primary" onClick={() => setQuickAddOpen(true)}>
            + 添加服务商
          </Button>
        </div>

        {paused.length > 0 && (
          <div className="st-banner bad" role="alert">
            {paused.map((p) => (
              <div className="st-row" key={p.providerId}>
                <span>已暂停：服务商 {p.name}（余额不足）</span>
                <span className="st-spacer" />
                <Button
                  loading={busy === `resume:${p.providerId}`}
                  disabled={busy !== null}
                  onClick={() => void resumePausedProvider(p)}
                >
                  恢复
                </Button>
              </div>
            ))}
          </div>
        )}

        {providers.length === 0 ? (
          <EmptyState
            title="尚未配置服务商"
            description="添加后填写 接口地址与 Key，再测试连接。"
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
                      aria-label={`管理服务商 ${p.name}`}
                      onClick={() => setDetailId(p.id)}
                    >
                      管理
                    </Button>
                  </div>
                  <div className="st-list-sub st-mono">{p.baseUrlMasked || '（未填写 接口地址）'}</div>
                  <div className="st-row" style={{ marginTop: 8 }}>
                    <span className="st-card-sub">模型 {p.modelCount} 个</span>
                    <span className="st-card-sub">凭据：{credentialText(p)}</span>
                    <span className="st-card-sub">最近检查：{lastTestText(p)}</span>
                  </div>
                  {result && (
                    <div className={`st-banner ${result.ok ? 'good' : 'bad'}`} style={{ marginTop: 10 }}>
                      {result.ok ? '连接测试成功' : '连接测试失败'} · {result.categoryLabel} · {result.message}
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
          <h2 className="settings-section-title">默认生成模型</h2>
          <span className="st-card-sub">图片与视频各一个，互不影响</span>
        </div>
        <div className="st-card">
          <div className="st-split">
            <FormField
              label="默认图片模型"
              htmlFor="default-image"
              className="st-field"
              hint={!defaults?.image ? '尚未设置 —— 图片生成工作区没有默认模型可用。' : undefined}
            >
              <Select
                id="default-image"
                value={refValue(defaults?.image ?? null)}
                disabled={busy !== null}
                placeholder="尚未设置"
                options={defaultModelOptions(imageModels, providers, defaults?.image ?? null)}
                onChange={(e) => void setDefault('image', e.target.value)}
              />
            </FormField>
            <FormField
              label="默认视频模型"
              htmlFor="default-video"
              className="st-field"
              hint={!defaults?.video ? '尚未设置 —— 视频生成工作区没有默认模型可用。' : undefined}
            >
              <Select
                id="default-video"
                value={refValue(defaults?.video ?? null)}
                disabled={busy !== null}
                placeholder="尚未设置"
                options={defaultModelOptions(videoModels, providers, defaults?.video ?? null)}
                onChange={(e) => void setDefault('video', e.target.value)}
              />
            </FormField>
          </div>
          <p className="st-hint">
            换默认模型不会改变历史任务：任务已保存服务商 / 模型 / 参数 / 提示词快照。
            默认模型不可用时只提示另选，不自动切换。
          </p>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">已配置模型</h2>
          <span className="st-card-sub">模型名只作展示，能力必须手动配置并自检</span>
          <span className="st-spacer" />
          <Button
            disabled={providers.length === 0}
            onClick={() => setModelEditor({ mode: 'create', model: null })}
          >
            + 添加模型
          </Button>
        </div>
        <div className="st-card">
          {models.length === 0 ? (
            <EmptyState
              title="还没有模型"
              description="先添加服务商，再添加模型并配置能力。"
            />
          ) : (
            <div className="st-scroll-y">
              <table className="st-table">
                <thead>
                  <tr>
                    <th style={{ width: 160 }}>模型 ID</th>
                    <th style={{ width: 130 }}>显示名称</th>
                    <th style={{ width: 130 }}>所属服务商</th>
                    <th style={{ width: 70 }}>类型</th>
                    <th>能力摘要</th>
                    <th style={{ width: 90 }}>状态</th>
                    <th style={{ width: 290 }}>操作</th>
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
                        {m.capabilitySummary.length > 0 ? m.capabilitySummary.join(' / ') : '未配置能力'}
                        {!m.capabilityVerified && <span className="st-tag warn" style={{ marginLeft: 8 }}>手动配置，尚未验证</span>}
                      </td>
                      <td><span className={`st-tag ${MODEL_TAG[m.status]}`}>{m.statusLabel}</span></td>
                      <td>
                        <div className="st-actions">
                          <Button size="sm" onClick={() => setCapEditor(m)}>能力</Button>
                          <Button size="sm" loading={busy === `verify:${m.providerId}/${m.modelId}`} onClick={() => void verifyModel(m)}>自检</Button>
                          <Button size="sm" onClick={() => setModelEditor({ mode: 'edit', model: m })}>编辑</Button>
                          <Button size="sm" loading={busy === `toggle:${m.providerId}/${m.modelId}`} onClick={() => void toggleModel(m)}>
                            {m.disabled ? '启用' : '停用'}
                          </Button>
                          <Button size="sm" variant="danger" onClick={() => setRemoveAsk({ kind: 'model', model: m })}>删除</Button>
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
            setNotice(`已从服务商加入 ${added} 个模型；请逐个配置并自检能力`)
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
          title={removeAsk.kind === 'provider' ? '删除服务商？' : '删除模型？'}
          size="confirm"
          ariaLabel="确认删除"
          onClose={() => setRemoveAsk(null)}
          footer={(
            <>
              <Button variant="ghost" onClick={() => setRemoveAsk(null)} disabled={busy !== null}>取消</Button>
              <Button
                variant="danger"
                onClick={confirmRemove}
                disabled={busy !== null}
              >
                {removeAsk.kind === 'provider' && removeAsk.force ? '确认连带删除' : '确认删除'}
              </Button>
            </>
          )}
        >
          {removeAsk.kind === 'provider' ? (
            <>
              <p>
                删除服务商「{removeAsk.provider.name}」将同时删除其 {removeAsk.provider.modelCount} 个模型配置；
                历史任务与已提交云端任务不受影响。
              </p>
              {removeIsDefault && (
                <p className="st-banner bad" style={{ margin: '8px 0 0' }}>
                  该服务商是默认模型所属：删除后会清空默认图片/视频模型，需要重新选择默认模型。
                </p>
              )}
              {(defaults?.image?.providerId === removeAsk.provider.id || defaults?.video?.providerId === removeAsk.provider.id) && (
                <p>该服务商当前是默认模型所属，删除后默认模型会被清空。</p>
              )}
              {removeAsk.force && (
                <p className="st-banner bad" style={{ margin: '8px 0 0' }}>
                  已确认连带删除：其下模型配置会一起删除。有运行中任务时仍会被拒绝。
                </p>
              )}
            </>
          ) : (
            <p>
              删除模型「{removeAsk.model.displayName}」（{removeAsk.model.modelId}）？
              历史任务快照不受影响。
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
  const imageDefault = defaults?.image?.providerId === provider.id ? defaults.image.modelId : null
  const videoDefault = defaults?.video?.providerId === provider.id ? defaults.video.modelId : null
  const isDefaultProvider = Boolean(imageDefault || videoDefault)
  const defaultRole = [
    imageDefault ? `默认图片模型（${imageDefault}）` : null,
    videoDefault ? `默认视频模型（${videoDefault}）` : null,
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
      setRemote({ supported: false, models: [], message: errText(e) })
    } finally {
      setRemoteBusy(false)
    }
  }

  return (
    <Drawer
      open
      size="complex"
      title={`${provider.name} · 详情`}
      ariaLabel={`服务商详情：${provider.name}`}
      onClose={onClose}
      footer={<Button onClick={onClose}>关闭</Button>}
    >
      <section className="st-detail-section" aria-label="A 基本信息">
        <h3 className="st-detail-title">A · 基本信息</h3>
        <InfoRow label="显示名称">{provider.name}</InfoRow>
        <InfoRow label="服务商类型">{provider.typeLabel}</InfoRow>
        <InfoRow label="备注">{provider.note || '（未填写）'}</InfoRow>
        <InfoRow label="接口地址">
          <span className="st-mono">{provider.baseUrlMasked || '（未填写 接口地址）'}</span>
        </InfoRow>
        <InfoRow label="认证方式">{provider.authType === 'none' ? '无需认证（本地服务）' : '接口密钥（令牌认证）'}</InfoRow>
        <InfoRow label="超时">{provider.timeoutMs} 毫秒</InfoRow>
        <InfoRow label="服务商默认模型">{provider.defaultModelId ?? '（未指定）'}</InfoRow>
        <InfoRow label="全局默认模型">{defaultRole.length > 0 ? defaultRole.join('；') : '不是默认模型所属'}</InfoRow>
        <InfoRow label="配置时间">{formatTime(provider.createdAt)}</InfoRow>
        <InfoRow label="最近修改">{formatTime(provider.updatedAt)}</InfoRow>
      </section>

      <section className="st-detail-section" aria-label="B 凭据状态">
        <h3 className="st-detail-title">B · 密钥状态</h3>
        <InfoRow label="接口密钥">{credentialText(provider)}</InfoRow>
        <InfoRow label="凭据状态">
          {provider.authType === 'none' ? '无需认证' : CREDENTIAL_LABEL[provider.credentialStatus]}
        </InfoRow>
        <p className="st-hint">
          Key 只写进 系统 安全凭据存储，界面只拿到掩码或「有 / 没有」；服务商配置文件 只保存凭据引用。
          换 Key 或清空在「编辑配置」里。
        </p>
      </section>

      <section className="st-detail-section" aria-label="C 连接状态">
        <h3 className="st-detail-title">C · 连接状态</h3>
        <InfoRow label="当前状态">
          <span className={`st-tag ${PROVIDER_TAG[provider.status]}`}>{provider.statusLabel}</span>
        </InfoRow>
        <InfoRow label="最近测试">
          {last
            ? `${formatTime(last.at)} · ${last.ok ? '成功' : '失败'} · ${last.category} · ${last.latencyMs}ms`
            : '未测试'}
        </InfoRow>
        {last && (
          <p className={`st-banner ${last.ok ? 'good' : 'bad'}`}>{last.message}</p>
        )}
        {testResult && (
          <p className={`st-banner ${testResult.ok ? 'good' : 'bad'}`}>
            本次测试：{testResult.ok ? '成功' : '失败'} · {testResult.categoryLabel} · {testResult.latencyMs}ms · {testResult.message}
          </p>
        )}
        <p className="st-hint">测试连接会真实请求服务商（只取元数据，不提交生成任务、不产生费用）。</p>
      </section>

      <section className="st-detail-section" aria-label="D 模型与能力">
        <h3 className="st-detail-title">D · 模型（{models.length} 个）</h3>
        <div className="st-row" style={{ marginBottom: 8 }}>
          <Button size="sm" loading={remoteBusy} disabled={remoteBusy} onClick={() => void refreshModels()}>
            刷新模型列表
          </Button>
          <span className="st-card-sub">从服务商读取可用模型；适配器不支持时说明原因，不猜。</span>
        </div>
        {remote && (
          <p className={`st-banner ${remote.supported ? 'good' : 'bad'}`}>
            {remote.message}
            {remote.supported && remote.models.length > 0 && (
              <>
                {' '}共 {remote.models.length} 个，其中未配置 {remote.models.filter((m) => !m.configured).length} 个。
                在「已配置模型 → 添加模型」里可勾选加入。
              </>
            )}
          </p>
        )}
        {models.length === 0 ? (
          <div className="st-empty">这个服务商下还没有模型。先在「已配置模型」里添加，再配置并自检能力。</div>
        ) : (
          <div className="st-list">
            {models.map((m) => (
              <div className="st-card" key={`${m.providerId}/${m.modelId}`}>
                <div className="st-card-head">
                  <div className="st-card-title">{m.displayName}</div>
                  <span className="st-tag">{m.kindLabel}</span>
                  <span className={`st-tag ${MODEL_TAG[m.status]}`}>{m.statusLabel}</span>
                  {m.disabled && <span className="st-tag">已停用</span>}
                </div>
                <div className="st-card-sub st-mono">{m.modelId}</div>
                <div className="st-row" style={{ marginTop: 6 }}>
                  <span className="st-card-sub">
                    能力：{m.capabilitySummary.length > 0 ? m.capabilitySummary.join(' / ') : '未配置'}
                  </span>
                  <span className={`st-tag ${m.capabilityVerified ? 'ok' : 'warn'}`}>
                    {m.capabilityVerified ? `已验证 ${formatTime(m.verifiedAt)}` : '手动配置，尚未验证'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
        <p className="st-hint">
          能力只来自适配器定义、服务商可验证信息或用户手动配置并自检（R-017）。
          「手动配置，尚未验证」的模型不得被工作区当作已支持。
        </p>
      </section>

      <section className="st-detail-section" aria-label="E 操作">
        <h3 className="st-detail-title">E · 操作</h3>
        <div className="st-row">
          <Button
            variant="primary"
            loading={busy === `test:${provider.id}`}
            disabled={busy !== null}
            onClick={onTest}
          >
            测试连接
          </Button>
          <Button disabled={busy !== null} onClick={onEdit}>编辑配置</Button>
          <Button
            variant="danger"
            disabled={busy !== null}
            title={isDefaultProvider ? '删除后会清空默认模型，需要重新选择' : undefined}
            onClick={onDelete}
          >
            删除服务商
          </Button>
        </div>
        {isDefaultProvider && (
          <p className="st-hint st-warn-hint">
            该服务商当前是默认模型所属。删除后会清空默认图片/视频模型，需要重新选择；历史任务与已提交云端任务不受影响。
          </p>
        )}
        <p className="st-hint">
          编辑会先关闭详情抽屉再打开配置窗口（两个浮层不叠着抢 Esc）。
          删除前会检查运行中任务；不是默认模型所属时，有模型占用仍会让你确认连带删除。
        </p>
        <p className="st-hint">
          测试阶段：正在连接 → 正在验证认证 → 正在获取服务信息；适配器不支持的步骤会自动跳过，不显示虚假阶段进度。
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
  const [name, setName] = useState(provider?.name ?? initial?.name ?? '')
  const [type, setType] = useState<ProviderSaveInput['type']>(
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
    '模型与 API（服务商编辑未保存）',
  )

  async function pasteFromClipboard(): Promise<void> {
    setError(null)
    setPasting(true)
    try {
      const text = await pasteText()
      if (text === null) {
        setError('当前环境不允许读取剪贴板，请点输入框后用 Ctrl+V 粘贴')
        return
      }
      const value = text.trim()
      if (!value) {
        setError('剪贴板里没有可用文本')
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
  function changeType(next: ProviderSaveInput['type']): void {
    setType(next)
    const nextDefault = PROVIDER_DEFAULT_BASE_URL[next]
    const knownDefaults = Object.values(PROVIDER_DEFAULT_BASE_URL)
    if (nextDefault && (!baseUrl.trim() || knownDefaults.includes(baseUrl.trim()))) {
      setBaseUrl(nextDefault)
    }
  }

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

  async function submit(testNow: boolean): Promise<void> {
    setError(null)
    if (!name.trim()) { setError('服务商名称不能为空'); return }
    if (!baseUrl.trim()) { setError('接口地址不能为空'); return }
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
        title={mode === 'create' ? '添加服务商' : '编辑服务商'}
        ariaLabel={mode === 'create' ? '添加服务商' : '编辑服务商'}
        busy={busy !== null}
        onClose={onClose}
        footer={(
          <>
            <Button onClick={onClose} disabled={busy !== null}>取消</Button>
            <Button onClick={() => void submit(false)} loading={busy === 'save'}>
              保存配置
            </Button>
            <Button variant="primary" onClick={() => void submit(true)} loading={busy === 'test'}>
              保存并测试
            </Button>
          </>
        )}
      >
        {error && <div className="st-banner bad">{error}</div>}
        <div className="st-grid2">
            <FormField label="服务商类型" required className="st-field">
              <Select
                value={type}
                options={PROVIDER_TYPE_OPTIONS}
                onChange={(e) => changeType(e.target.value as ProviderSaveInput['type'])}
              />
            </FormField>
            <FormField label="显示名称" required className="st-field">
              <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：本地网关 / 其他服务" />
            </FormField>
            <FormField label="接口地址" required className="st-field wide">
              <TextInput
                className="st-mono"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="请输入接口地址（非本机地址必须使用安全连接）"
              />
              {PROVIDER_DEFAULT_BASE_URL[type] && (
                <p className="st-hint">
                  {PROVIDER_TYPE_OPTIONS.find((o) => o.value === type)?.label} 已声明固定地址，已自动填写；仍可修改。
                </p>
              )}
            </FormField>
            <FormField label="备注" className="st-field wide" hint="只作说明，不影响适配器行为。">
              <TextInput
                value={note}
                maxLength={500}
                onChange={(e) => setNote(e.target.value)}
                placeholder="例如：用于分镜出图，额度每月 100 元"
              />
            </FormField>
            <FormField label="认证方式" className="st-field">
              <Select
                value={authType}
                options={AUTH_TYPE_OPTIONS}
                onChange={(e) => setAuthType(e.target.value as ProviderSaveInput['authType'])}
              />
            </FormField>
            <FormField label="超时（毫秒）" className="st-field">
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
              label="扩展请求头（每行 key: value）"
              className="st-field wide"
              hint="只填网关需要的非密钥头；值里不要放 接口密钥，Key 仍走上面的凭据存储。"
            >
              <TextArea
                rows={3}
                value={headersText}
                onChange={(e) => setHeadersText(e.target.value)}
                placeholder={'例如：组织标识请求头'}
              />
            </FormField>
            {authType === 'bearer' && (
              <FormField
                label="接口密钥（只写不读回）"
                className="st-field wide"
                htmlFor="provider-api-key"
                hint="保存后写入 系统 安全凭据存储；服务商配置文件 只保存凭据引用。输入框里的明文只在本次编辑期间存在，关闭即清空，不写日志。"
              >
                <TextInput
                  id="provider-api-key"
                  type={showKey ? 'text' : 'password'}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={hasKey ? `已配置 ${provider?.apiKeyMasked ?? '••••••••'}，要换就贴新的` : '粘贴接口密钥'}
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
                    {showKey ? '隐藏' : '显示'}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void pasteFromClipboard()}
                    loading={pasting}
                    disabled={busy !== null || clearing}
                  >
                    从剪贴板粘贴
                  </Button>
                  {mode === 'edit' && hasKey && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setClearAsk(true)}
                      disabled={busy !== null || clearing}
                    >
                      清空
                    </Button>
                  )}
                  <span className="st-card-sub">
                    {hasKey ? '当前已配置（界面只知道「有」，读不回明文）' : '当前未配置'}
                  </span>
                </div>
              </FormField>
            )}
            <FormField
              label="服务商默认模型"
              className="st-field wide"
              hint="全局「默认图片模型」在下方单独设置；这里是服务商内部的默认图片模型。"
            >
              <Select
                value={defaultModelId}
                placeholder="（暂不指定）"
                options={imageModels.map((m) => ({ value: m.modelId, label: `${m.displayName}（${m.modelId}）` }))}
                onChange={(e) => setDefaultModelId(e.target.value)}
              />
            </FormField>
          </div>
        </Dialog>
      {clearAsk && (
        <ConfirmAction
          open
          danger
          ariaLabel="确认清空 接口密钥"
          title="清空接口密钥？"
          description="将从 系统 安全凭据存储删除该服务商的 接口密钥，此操作不可撤销。"
          details={(
            <>
              <p>服务商「{name || provider?.name}」会变成「未配置 Key」；在重新配置前，用它提交的任务会被拒绝。</p>
          <p>服务商配置文件只保留凭据引用，不会残留明文；清空后状态立即变为「未配置密钥」。</p>
            </>
          )}
          confirmLabel="确认清空"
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
    '模型与 API（模型编辑未保存）',
  )

  /** 适配器支持 listModels 才能拉；不支持 / 失败时明确提示手动填写 */
  async function fetchRemoteModels(): Promise<void> {
    if (!providerId) { setError('请先选择服务商'); return }
    setFetching(true)
    setError(null)
    setRemote(null)
    setChecked([])
    try {
      const r = await window.api.query('providers.listModels', { providerId })
      setRemote(r)
      if (!r.supported) setError(r.message)
      else if (r.models.length === 0) setError(r.message)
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
        await window.api.cmd('models.create', {
          providerId,
          modelId: id,
          displayName: remote?.models.find((m) => m.modelId === id)?.displayName || id,
          kind,
        })
        added += 1
      } catch (e) {
        failed.push(`${id}：${errText(e)}`)
      }
    }
    setAdding(false)
    setChecked([])
    if (added > 0) {
      await onRemoteAdded(added)
      onClose()
      return
    }
    setError(failed.length > 0 ? `加入失败：${failed.join('；')}` : '没有可加入的模型')
  }

  const configuredIds = new Set(
    existingModels.filter((m) => m.providerId === providerId).map((m) => m.modelId),
  )

  async function submit(): Promise<void> {
    setError(null)
    if (!providerId) { setError('请先选择服务商'); return }
    if (!modelId.trim()) { setError('模型 ID 不能为空'); return }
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
      title={mode === 'create' ? '添加模型' : '编辑模型'}
      ariaLabel={mode === 'create' ? '添加模型' : '编辑模型'}
      busy={busy}
      onClose={onClose}
      footer={(
        <>
          <Button onClick={onClose} disabled={busy}>取消</Button>
          <Button variant="primary" onClick={() => void submit()} loading={busy}>保存</Button>
        </>
      )}
    >
      {error && <div className="st-banner bad">{error}</div>}
      <div className="st-grid2">
            <FormField label="所属服务商" required className="st-field">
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
            <FormField label="模型 ID" required className="st-field">
              <div className="st-row">
                <TextInput
                  className="st-mono"
                  value={modelId}
                  disabled={mode === 'edit'}
                  onChange={(e) => setModelId(e.target.value)}
                  placeholder="实际调用标识"
                />
                {mode === 'create' && (
                  <Button
                    disabled={fetching || adding || !providerId}
                    loading={fetching}
                    onClick={() => void fetchRemoteModels()}
                    title="适配器支持时从服务商拉取模型列表"
                  >
                    获取模型列表
                  </Button>
                )}
              </div>
            </FormField>
            <FormField label="显示名称" className="st-field">
              <TextInput value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="留空则用模型编号" />
            </FormField>
            <FormField label="模型类型" className="st-field">
              <Select
                value={kind}
                disabled={mode === 'edit'}
                options={MODEL_KIND_OPTIONS}
                onChange={(e) => setKind(e.target.value as ModelKindView)}
              />
            </FormField>
            <FormField label="备注" className="st-field wide">
              <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="选填" />
            </FormField>
          </div>
          {fetching && <p className="st-hint">正在向服务商请求模型列表…</p>}
          {remote && !remote.supported && (
            <p className="st-hint">
              {remote.message}。请直接在「模型 ID」里手动填写（模型 ID 是实际调用标识，不能用显示名称代替）。
            </p>
          )}
          {remote?.supported && remote.models.length > 0 && (
            <div className="st-remote-models">
              <div className="st-card-sub">
                {remote.message}；勾选后按当前模型类型「{kind === 'image' ? '图片' : '视频'}」加入：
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
                      {configured && <span className="st-tag">已添加</span>}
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
                  加入选中（{checked.length}）
                </Button>
                <span className="st-card-sub">适配器不支持时也可以直接在「模型 ID」里手动填写</span>
              </div>
            </div>
          )}
          <p className="st-hint" style={{ margin: 0 }}>
            模型名称只作展示。能力必须在「能力」页手动配置，不能从名称推断（R-017）。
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
    '模型与 API（能力配置未保存）',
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
          能力 · {model.displayName}{' '}
          <span className={`st-tag ${model.capabilityVerified ? 'ok' : 'warn'}`}>
            {model.capabilityVerified ? `已验证 ${formatTime(model.verifiedAt)}` : '手动配置，尚未验证'}
          </span>
        </>
      )}
      ariaLabel="模型能力"
      busy={busy !== null}
      onClose={onClose}
      footer={(
        <>
          <Button onClick={onClose} disabled={busy !== null}>取消</Button>
          <Button onClick={() => void submit(false)} loading={busy === 'save'}>保存</Button>
          <Button variant="primary" onClick={() => void submit(true)} loading={busy === 'verify'}>保存并自检</Button>
        </>
      )}
    >
      {error && <div className="st-banner bad">{error}</div>}
      {emptyRangeWarn && (
        <div className="st-banner warn" role="alert">
          比例与尺寸都留空：灰色示例只是提示，不会被保存；生成时会使用适配器默认尺寸
          （通常只有 1:1 / 4:7 / 7:4）。确认要这样保存？再点一次「保存」即可；
          要保留常见比例，请在「支持尺寸」里填写对应尺寸。
        </div>
      )}

          <FormField label="生成方式" className="st-field">
            <div className="st-checks">
              {isImage ? (
                <>
                  <Checkbox checked={cap.textToImage} onChange={() => toggle('textToImage')} label="文生图" />
                  <Checkbox checked={cap.imageToImage} onChange={() => toggle('imageToImage')} label="图生图" />
                  <Checkbox checked={cap.localEdit} onChange={() => toggle('localEdit')} label="局部编辑" />
                </>
              ) : (
                <>
                  <Checkbox checked={cap.textToVideo} onChange={() => toggle('textToVideo')} label="文生视频" />
                  <Checkbox checked={cap.imageToVideo} onChange={() => toggle('imageToVideo')} label="图生视频" />
                  <Checkbox checked={cap.firstLastFrame} onChange={() => toggle('firstLastFrame')} label="首尾帧" />
                </>
              )}
              <Checkbox checked={cap.multiReference} onChange={() => toggle('multiReference')} label="多参考图" />
              {!isImage && <Checkbox checked={cap.audio} onChange={() => toggle('audio')} label="音频输出" />}
            </div>
          </FormField>

          <div className="st-grid2">
            <FormField
              label="支持比例（逗号分隔）"
              className="st-field"
              hint="留空 = 使用适配器默认尺寸；灰色示例不等于已填值。比例按「支持尺寸」里同比例的尺寸提交。"
            >
              <TextInput
                className="st-mono"
                value={ratios}
                onChange={(e) => { setRatios(e.target.value); setEmptyRangeWarn(false) }}
                placeholder="例如：1:1, 16:9, 9:16（示例，不会保存）"
              />
            </FormField>
            <FormField
              label="支持尺寸（逗号分隔）"
              className="st-field"
              hint="留空 = 使用适配器默认尺寸；灰色示例不等于已填值。要支持 16:9，请填 1424x800 这类同比例尺寸。"
            >
              <TextInput
                className="st-mono"
                value={sizes}
                onChange={(e) => { setSizes(e.target.value); setEmptyRangeWarn(false) }}
                placeholder="例如：1024x1024, 1424x800（示例，不会保存）"
              />
            </FormField>
            <FormField label="支持分辨率（逗号分隔）" className="st-field">
              <TextInput className="st-mono" value={resolutions} onChange={(e) => setResolutions(e.target.value)} placeholder="720p, 1080p" />
            </FormField>
            <FormField label="支持时长（秒，逗号分隔）" className="st-field">
              <TextInput
                className="st-mono"
                value={durations}
                onChange={(e) => setDurations(e.target.value)}
                placeholder={isImage ? '图片模型不填' : '5, 10'}
                disabled={isImage}
              />
            </FormField>
            <FormField label="费用查询" className="st-field">
              <div className="st-checks" style={{ color: 'var(--text-primary)' }}>
                <Checkbox checked={cap.costEstimate} onChange={() => toggle('costEstimate')} label="支持费用查询" />
              </div>
            </FormField>
          </div>

          <p className="st-hint" style={{ margin: 0 }}>
            能力只来自适配器定义、服务商可验证信息或用户手动配置并自检（R-017）。
            未自检的能力会标记「手动配置，尚未验证」，工作区不得据此假定支持。
            「一次候选数」已废弃：生成 1/2/4 张由工具层拆成单张请求，不再作为模型能力。
          </p>
    </Dialog>
  )
}
