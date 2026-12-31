/**
 * 「添加服务商」快速配置（UI-13）。
 *
 * 目标：默认三屏内完成 —— 选服务 → 填 接口密钥 → 连接并自动就绪。
 *   · 首屏只显示预设卡片（名称 / 说明 / 适用场景），不再先问协议类型；
 *   · 选中后只显示显示名称 + 接口密钥；
 *   · 高级项（类型 / 地址 / 认证 / 超时 / 请求头 / 手动模型 ID）收进「高级配置」折叠；
 *     能力编辑、校验、服务商默认模型入口在完整高级表单里；
 *   · 连接失败只显示一句人话原因；重试用同一个服务商，不重复新增；
 *   · 自定义预设直接进入完整高级表单。
 *
 * 真正的「保存 → 测试 → 拉模型 → 兜底 → 添加模型 → 设默认」在主进程
 * `providers.quickConnect` 里完成，界面只负责收集最少的输入与展示结果。
 */

import { useState } from 'react'
import type {
  AuthTypeView,
  ProviderQuickConnectInput,
  ProviderQuickConnectResult,
  ProviderTypeView,
  ProviderView,
} from '@shared/ipc-contract'
import {
  getProviderPreset,
  PROVIDER_PRESETS,
  type ProviderPreset,
} from '@shared/provider-presets'
import { errText } from './settings-format'
import { fieldsDirty } from './settings-draft'
import { useUnsavedChanges } from './unsaved'
import { Button, Dialog, FormField, Select, TextArea, TextInput } from './ui'
import {
  AUTH_TYPE_OPTIONS,
  parseHeaderLines,
  PROVIDER_TYPE_OPTIONS,
} from './provider-form-options'
import { pasteText } from './clipboard'

export interface QuickAdvancedSeed {
  preset: ProviderPreset
  name: string
  apiKey: string
  /** 失败后已经保存过的服务商：改地址 / 填模型 ID 时进入编辑而不是重新新增 */
  provider: ProviderView | null
}

type Step = 'pick' | 'form' | 'result'

function defaultTimeout(): number {
  return 120_000
}

export default function ProviderQuickAdd({
  onClose,
  onAdvanced,
  onSaved,
  onOpenAssetGen,
}: {
  onClose: () => void
  /** 打开完整高级表单（自定义 / 改地址 / 手动模型 ID / 能力编辑） */
  onAdvanced: (seed: QuickAdvancedSeed) => void
  /** 每次快速配置结束后刷新服务商 / 默认模型列表 */
  onSaved: () => Promise<void> | void
  /** 「去图片生成」入口；没有打开项目时不提供 */
  onOpenAssetGen?: (() => void) | undefined
}): React.JSX.Element {
  const [step, setStep] = useState<Step>('pick')
  const [presetId, setPresetId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [pasting, setPasting] = useState(false)
  const [type, setType] = useState<ProviderTypeView>('openai-compatible')
  const [baseUrl, setBaseUrl] = useState('')
  const [authType, setAuthType] = useState<AuthTypeView>('bearer')
  const [timeoutMs, setTimeoutMs] = useState(defaultTimeout())
  const [headersText, setHeadersText] = useState('')
  const [manualModelId, setManualModelId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<ProviderQuickConnectResult | null>(null)
  const [retryProviderId, setRetryProviderId] = useState<string | null>(null)

  const preset = presetId ? getProviderPreset(presetId) : null
  /**
   * A-04：只登记快速配置表单里的未保存输入。
   * 预设选择页 / 已提交的结果页不算草稿；连接失败后补的模型 ID 在结果页也不属于保存草稿。
   */
  const quickBaseline = {
    name: preset?.defaultName ?? '',
    apiKey: '',
    type: preset?.providerType ?? 'openai-compatible',
    baseUrl: preset?.baseUrl ?? '',
    authType: preset?.authType ?? 'bearer',
    timeoutMs: defaultTimeout(),
    headersText: '',
    manualModelId: '',
  }
  const quickDraft = {
    name,
    apiKey,
    type,
    baseUrl,
    authType,
    timeoutMs,
    headersText,
    manualModelId,
  }
  useUnsavedChanges(
    'providerQuickAdd',
    step === 'form' && fieldsDirty(quickBaseline, quickDraft),
    '快速配置服务商（表单未保存）',
  )

  function resetFor(p: ProviderPreset): void {
    setPresetId(p.id)
    setName(p.defaultName)
    setApiKey('')
    setShowKey(false)
    setType(p.providerType)
    setBaseUrl(p.baseUrl)
    setAuthType(p.authType)
    setTimeoutMs(defaultTimeout())
    setHeadersText('')
    setManualModelId('')
    setError(null)
    setResult(null)
    setRetryProviderId(null)
  }

  function choosePreset(p: ProviderPreset): void {
    resetFor(p)
    if (p.advancedOnly) {
      // 自定义：首屏卡片点下去直接进完整高级表单，不在快速流程里暴露全部字段
      onAdvanced({ preset: p, name: p.defaultName, apiKey: '', provider: null })
      return
    }
    setStep('form')
  }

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

  function openAdvanced(): void {
    if (!preset) return
    onAdvanced({
      preset,
      name,
      apiKey,
      provider: result?.provider ?? null,
    })
  }

  async function connect(providerId?: string): Promise<void> {
    if (!preset) return
    setBusy(true)
    setError(null)
    try {
      const headers = parseHeaderLines(headersText)
      const input: ProviderQuickConnectInput = {
        presetId: preset.id,
        name: name.trim() || preset.defaultName,
        type,
        baseUrl: baseUrl.trim() || preset.baseUrl,
        authType,
        timeoutMs: Number(timeoutMs) || defaultTimeout(),
        ...(providerId ? { providerId } : {}),
        ...(authType === 'bearer' && apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(headers ? { extraHeaders: headers } : {}),
        ...(manualModelId.trim() ? { manualModelId: manualModelId.trim() } : {}),
      }
      const r = await window.api.cmd('providers.quickConnect', input)
      setResult(r)
      setRetryProviderId(r.provider.id)
      setStep('result')
      await onSaved()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const title = step === 'pick'
    ? '添加服务商'
    : step === 'form'
      ? `快速配置 · ${preset?.name ?? ''}`
      : result?.ok ? '配置完成' : '配置未完成'

  const footer = step === 'pick' ? (
    <Button onClick={onClose} disabled={busy}>取消</Button>
  ) : step === 'form' ? (
    <>
      <Button onClick={onClose} disabled={busy}>取消</Button>
      <Button variant="primary" loading={busy} onClick={() => void connect()}>
        连接并获取模型
      </Button>
    </>
  ) : (
    <Button onClick={onClose} disabled={busy}>关闭</Button>
  )

  return (
    <Dialog
      open
      size="complex"
      title={title}
      ariaLabel={title}
      busy={busy}
      onClose={onClose}
      footer={footer}
    >
      {error && <div className="st-banner bad" role="alert">{error}</div>}

      {step === 'pick' && (
        <>
          <p className="st-card-sub">
            先选一个服务：常见服务已经填好地址和认证方式，下一步只需要 接口密钥。
            需要完整控制协议时选「自定义」。
          </p>
          <div className="provider-preset-grid">
            {PROVIDER_PRESETS.map((p) => (
              <button
                type="button"
                key={p.id}
                className={`provider-preset-card${p.advancedOnly ? ' advanced-only' : ''}`}
                aria-label={`选择预设：${p.name}`}
                onClick={() => choosePreset(p)}
              >
                <span className="provider-preset-name">
                  {p.name}
                  {p.recommended && <span className="st-tag ok">推荐</span>}
                </span>
                <span className="provider-preset-desc">{p.description}</span>
                <span className="provider-preset-scenario">适用：{p.scenario}</span>
              </button>
            ))}
          </div>
        </>
      )}

      {step === 'form' && preset && (
        <>
          <div className="st-card">
            <div className="st-card-title">{preset.name}</div>
            <p className="st-hint">{preset.description}</p>
            <p className="st-hint">{preset.docsHint}</p>
          </div>

          <FormField label="显示名称" required className="st-field">
            <TextInput
              value={name}
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
              placeholder={preset.defaultName}
            />
          </FormField>

          {authType === 'bearer' && (
            <FormField
              label="接口密钥（只写不读回）"
              htmlFor="quick-provider-api-key"
              className="st-field"
              hint="保存后写入系统安全凭据存储；界面只显示「已配置 / 未配置」，读不回明文。"
            >
              <TextInput
                id="quick-provider-api-key"
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="粘贴 接口密钥"
                autoComplete="off"
                spellCheck={false}
              />
              <div className="st-row" style={{ marginTop: 6, gap: 8 }}>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowKey((v) => !v)}
                  disabled={busy || apiKey.length === 0}
                  aria-pressed={showKey}
                >
                  {showKey ? '隐藏' : '显示'}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void pasteFromClipboard()}
                  loading={pasting}
                  disabled={busy}
                >
                  从剪贴板粘贴
                </Button>
                <span className="st-card-sub">当前未配置；保存后只显示「已配置」</span>
              </div>
            </FormField>
          )}

          <details className="st-advanced" key={preset.id}>
        <summary>高级配置（类型 / 接口地址 / 认证方式 / 超时 / 请求头 / 手动模型编号）</summary>
            <div className="st-advanced-body">
              <div className="st-grid2">
                <FormField label="服务商类型" className="st-field">
                  <Select
                    value={type}
                    options={PROVIDER_TYPE_OPTIONS}
                    onChange={(e) => setType(e.target.value as ProviderTypeView)}
                  />
                </FormField>
                <FormField label="认证方式" className="st-field">
                  <Select
                    value={authType}
                    options={AUTH_TYPE_OPTIONS}
                    onChange={(e) => setAuthType(e.target.value as AuthTypeView)}
                  />
                </FormField>
                <FormField label="接口地址" required className="st-field wide">
                  <TextInput
                    className="st-mono"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder={preset.baseUrl || 'https://…/v1'}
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
                  label="手动模型 ID"
                  className="st-field"
                  hint="拉不到模型列表时用；填了就以它为准。"
                >
                  <TextInput
                    className="st-mono"
                    value={manualModelId}
                    onChange={(e) => setManualModelId(e.target.value)}
                    placeholder="例如：ep-… / gpt-image-1"
                  />
                </FormField>
                <FormField
                  label="扩展请求头（每行 key: value）"
                  className="st-field wide"
                  hint="只填网关需要的非密钥头；值里不要放 接口密钥。"
                >
                  <TextArea
                    rows={3}
                    value={headersText}
                    onChange={(e) => setHeadersText(e.target.value)}
                    placeholder={'例如：X-Organization: org-…'}
                  />
                </FormField>
              </div>
              <p className="st-hint">
                能力编辑、能力自检、服务商默认模型在完整高级表单里；连接完成后也可以在「已配置模型」里调整。
              </p>
              <div className="st-row">
                <Button variant="ghost" onClick={openAdvanced} disabled={busy}>
                  打开完整高级配置
                </Button>
                <span className="st-card-sub">自定义协议 / 已有服务商改配置走这里</span>
              </div>
            </div>
          </details>
        </>
      )}

      {step === 'result' && result && (
        <>
          <div
            className={`st-banner ${result.ok ? 'good' : result.status === 'no_model' ? 'warn' : 'bad'}`}
            role="status"
          >
            {result.ok ? result.message : result.reason}
          </div>

          <div className="st-card">
            <div className="st-card-head">
              <div className="st-card-title">{result.provider.name}</div>
              <span className="st-tag">{result.provider.typeLabel}</span>
              <span className={`st-tag ${result.connection.ok ? 'ok' : 'bad'}`}>
                {result.connection.ok ? '连接正常' : '连接失败'}
              </span>
            </div>
            <div className="st-row">
              <span className="st-row-label">连接状态</span>
              <span className="st-value">
                {result.connection.ok
                  ? `${result.connection.categoryLabel} · ${result.connection.latencyMs}ms`
                  : result.connection.categoryLabel}
              </span>
            </div>
            <div className="st-row">
              <span className="st-row-label">已添加模型</span>
              <span className="st-value">
                {result.model
                  ? `${result.model.displayName}（${result.model.modelId}）`
                  : '还没有可用图片模型'}
              </span>
            </div>
            <div className="st-row">
              <span className="st-row-label">默认图片模型</span>
              <span className="st-value">
                {result.defaultModel
                  ? result.defaultChanged
                    ? `${result.model?.displayName ?? result.defaultModel.modelId}（本次设为默认）`
                    : `${result.defaultModel.modelId}（保持原有默认）`
                  : '尚未设置'}
              </span>
            </div>
            <p className="st-hint">
              接口密钥已写入系统安全凭据存储；模型能力已按预设声明做过本地自检，可到「已配置模型」里逐项核对。
            </p>
          </div>

          {result.status === 'connection_failed' && (
            <div className="st-row">
              <Button
                variant="primary"
                loading={busy}
                onClick={() => void connect(retryProviderId ?? result.provider.id)}
              >
                重试
              </Button>
              <Button onClick={openAdvanced} disabled={busy}>改地址</Button>
            </div>
          )}

          {result.status === 'no_model' && (
            <>
              <FormField
                label="模型 ID（从服务商控制台复制）"
                className="st-field"
                hint="例如方舟接入点 ep-…；填好后用同一个服务商重试，不需要重新配置。"
              >
                <TextInput
                  className="st-mono"
                  value={manualModelId}
                  onChange={(e) => setManualModelId(e.target.value)}
                  placeholder="ep-… / gpt-image-1"
                />
              </FormField>
              <div className="st-row">
                <Button
                  variant="primary"
                  loading={busy}
                  disabled={!manualModelId.trim()}
                  onClick={() => void connect(retryProviderId ?? result.provider.id)}
                >
                  用这个模型完成
                </Button>
                <Button onClick={openAdvanced} disabled={busy}>
                  打开高级配置
                </Button>
              </div>
            </>
          )}

          {result.ok && (
            <div className="st-row">
              {onOpenAssetGen ? (
                <Button
                  variant="primary"
                  onClick={() => {
                    onClose()
                    onOpenAssetGen()
                  }}
                >
                  去图片生成
                </Button>
              ) : (
                <span className="st-card-sub">打开一个项目后，即可在资产工作台用这个模型生成图片。</span>
              )}
            </div>
          )}
        </>
      )}
    </Dialog>
  )
}
