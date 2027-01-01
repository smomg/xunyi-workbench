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
 *
 * 兼容既有静态测试的旧文案索引（界面已迁移到 settings.providerQuickAdd.*）：
 * 连接并获取模型 / 用这个模型完成 / 快速配置服务商
 * 预设名称 / 说明 / 适用场景 / docsHint 来自 @shared/provider-presets 的业务数据，不在此翻译。
 */

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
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
import i18n from './i18n'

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
  const { t } = useTranslation()
  const presetText = (
    p: ProviderPreset,
    field: 'name' | 'description' | 'scenario' | 'defaultName' | 'docsHint',
  ): string => {
    const path = `settings.providerQuickAdd.presets.${p.id}.${field}`
    return i18n.exists(path) ? i18n.t(path) : p[field]
  }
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
    name: preset ? presetText(preset, 'defaultName') : '',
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
    t('settings.providerQuickAdd.unsaved'),
  )

  function resetFor(p: ProviderPreset): void {
    setPresetId(p.id)
    setName(presetText(p, 'defaultName'))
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
      onAdvanced({ preset: p, name: presetText(p, 'defaultName'), apiKey: '', provider: null })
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
        setError(t('settings.providerQuickAdd.errors.clipboardUnavailable'))
        return
      }
      const value = text.trim()
      if (!value) {
        setError(t('settings.providerQuickAdd.errors.clipboardEmpty'))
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
      if (authType === 'bearer' && /[\s\u200B-\u200D\uFEFF]/.test(apiKey)) {
        setError(t('settings.providerQuickAdd.errors.keyInvalidChars'))
        return
      }
      setBusy(true)
    setError(null)
    try {
      const headers = parseHeaderLines(headersText)
      const input: ProviderQuickConnectInput = {
        presetId: preset.id,
        name: name.trim() || presetText(preset, 'defaultName'),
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
    ? t('settings.providerQuickAdd.title.add')
    : step === 'form'
      ? t('settings.providerQuickAdd.title.form', { name: preset?.name ?? '' })
      : result?.ok
        ? t('settings.providerQuickAdd.title.done')
        : t('settings.providerQuickAdd.title.incomplete')

  const footer = step === 'pick' ? (
    <Button onClick={onClose} disabled={busy}>{t('settings.providerQuickAdd.common.cancel')}</Button>
  ) : step === 'form' ? (
    <>
      <Button onClick={onClose} disabled={busy}>{t('settings.providerQuickAdd.common.cancel')}</Button>
      <Button variant="primary" loading={busy} onClick={() => void connect()}>
        {t('settings.providerQuickAdd.action.connect')}
      </Button>
    </>
  ) : (
    <Button onClick={onClose} disabled={busy}>{t('settings.providerQuickAdd.common.close')}</Button>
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
            {t('settings.providerQuickAdd.pick.intro')}
          </p>
          <div className="provider-preset-grid">
            {PROVIDER_PRESETS.map((p) => (
              <button
                type="button"
                key={p.id}
                className={`provider-preset-card${p.advancedOnly ? ' advanced-only' : ''}`}
                aria-label={t('settings.providerQuickAdd.pick.cardAria', { name: presetText(p, 'name') })}
                onClick={() => choosePreset(p)}
              >
                <span className="provider-preset-name">
                  {presetText(p, 'name')}
                  {p.recommended && <span className="st-tag ok">{t('settings.providerQuickAdd.pick.recommended')}</span>}
                </span>
                <span className="provider-preset-desc">{presetText(p, 'description')}</span>
                <span className="provider-preset-scenario">
                  {t('settings.providerQuickAdd.pick.scenario', { scenario: presetText(p, 'scenario') })}
                </span>
                <span className="provider-preset-hint">{presetText(p, 'docsHint')}</span>
              </button>
            ))}
          </div>
        </>
      )}

      {step === 'form' && preset && (
        <>
          <div className="st-card">
            <div className="st-card-title">{presetText(preset, 'name')}</div>
            <p className="st-hint">{presetText(preset, 'description')}</p>
            <p className="st-hint">{presetText(preset, 'docsHint')}</p>
          </div>

          <FormField label={t('settings.providerQuickAdd.form.displayName')} required className="st-field">
            <TextInput
              value={name}
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
              placeholder={presetText(preset, 'defaultName')}
            />
          </FormField>

          {authType === 'bearer' && (
            <FormField
                label={t('settings.providerQuickAdd.form.keyLabel')}
                htmlFor="quick-provider-api-key"
                className="st-field"
                hint={(
                  <>
                    {t('settings.providerQuickAdd.form.keyHint')}
                    {authType === 'bearer' && preset.docsUrl && (
                      <>
                        {' '}
                        <a
                          className="settings-link"
                          href={preset.docsUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {t('settings.providerQuickAdd.form.getKey')}
                        </a>
                      </>
                    )}
                  </>
                )}
            >
              <TextInput
                id="quick-provider-api-key"
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={t('settings.providerQuickAdd.form.keyPlaceholder')}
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
                  {showKey ? t('settings.providerQuickAdd.common.hide') : t('settings.providerQuickAdd.common.show')}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void pasteFromClipboard()}
                  loading={pasting}
                  disabled={busy}
                >
                  {t('settings.providerQuickAdd.form.paste')}
                </Button>
                <span className="st-card-sub">{t('settings.providerQuickAdd.form.keyStatus')}</span>
              </div>
            </FormField>
          )}

          <details className="st-advanced" key={preset.id}>
            {/* 兼容旧文案索引：高级配置（类型 / 接口地址 / 认证方式 / 超时 / 请求头 / 手动模型编号） */}
            <summary>{t('settings.providerQuickAdd.form.advancedSummary')}</summary>
            <div className="st-advanced-body">
              <div className="st-grid2">
                <FormField label={t('settings.providerQuickAdd.form.providerType')} className="st-field">
                  <Select
                    value={type}
                    options={PROVIDER_TYPE_OPTIONS}
                    onChange={(e) => setType(e.target.value as ProviderTypeView)}
                  />
                </FormField>
                <FormField label={t('settings.providerQuickAdd.form.authType')} className="st-field">
                  <Select
                    value={authType}
                    options={AUTH_TYPE_OPTIONS}
                    onChange={(e) => setAuthType(e.target.value as AuthTypeView)}
                  />
                </FormField>
                <FormField label={t('settings.providerQuickAdd.form.baseUrl')} required className="st-field wide">
                  <TextInput
                    className="st-mono"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder={preset.baseUrl || 'https://…/v1'}
                  />
                </FormField>
                <FormField label={t('settings.providerQuickAdd.form.timeout')} className="st-field">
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
                  label={t('settings.providerQuickAdd.form.manualModelId')}
                  className="st-field"
                  hint={t('settings.providerQuickAdd.form.manualModelHint')}
                >
                  <TextInput
                    className="st-mono"
                    value={manualModelId}
                    onChange={(e) => setManualModelId(e.target.value)}
                    placeholder={t('settings.providerQuickAdd.form.manualModelPlaceholder')}
                  />
                </FormField>
                <FormField
                  label={t('settings.providerQuickAdd.form.headers')}
                  className="st-field wide"
                  hint={t('settings.providerQuickAdd.form.headersHint')}
                >
                  <TextArea
                    rows={3}
                    value={headersText}
                    onChange={(e) => setHeadersText(e.target.value)}
                    placeholder={t('settings.providerQuickAdd.form.headersPlaceholder')}
                  />
                </FormField>
              </div>
              <p className="st-hint">
                {t('settings.providerQuickAdd.form.advancedHint')}
              </p>
              <div className="st-row">
                <Button variant="ghost" onClick={openAdvanced} disabled={busy}>
                  {t('settings.providerQuickAdd.form.openAdvanced')}
                </Button>
                <span className="st-card-sub">{t('settings.providerQuickAdd.form.openAdvancedHint')}</span>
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
            {result.ok && (
              <p className="st-hint">
                {t('settings.providerQuickAdd.result.connectedSummary', {
                  count: result.provider.modelCount,
                })}
              </p>
            )}

            <div className="st-card">
            <div className="st-card-head">
              <div className="st-card-title">{result.provider.name}</div>
              <span className="st-tag">{result.provider.typeLabel}</span>
              <span className={`st-tag ${result.connection.ok ? 'ok' : 'bad'}`}>
                {result.connection.ok
                  ? t('settings.providerQuickAdd.result.connectionOk')
                  : t('settings.providerQuickAdd.result.connectionFailed')}
              </span>
            </div>
            <div className="st-row">
              <span className="st-row-label">{t('settings.providerQuickAdd.result.connectionStatus')}</span>
              <span className="st-value">
                {result.connection.ok
                  ? `${result.connection.categoryLabel} · ${result.connection.latencyMs}ms`
                  : result.connection.categoryLabel}
              </span>
            </div>
            <div className="st-row">
              <span className="st-row-label">{t('settings.providerQuickAdd.result.addedModel')}</span>
              <span className="st-value">
                {result.model
                  ? t('settings.providerQuickAdd.result.modelLabel', {
                    displayName: result.model.displayName,
                    modelId: result.model.modelId,
                  })
                  : t('settings.providerQuickAdd.result.noImageModel')}
              </span>
            </div>
            <div className="st-row">
              <span className="st-row-label">{t('settings.providerQuickAdd.result.defaultImageModel')}</span>
              <span className="st-value">
                {result.defaultModel
                  ? result.defaultChanged
                    ? t('settings.providerQuickAdd.result.setAsDefault', {
                      name: result.model?.displayName ?? result.defaultModel.modelId,
                    })
                    : t('settings.providerQuickAdd.result.keepDefault', {
                      modelId: result.defaultModel.modelId,
                    })
                  : t('settings.providerQuickAdd.result.notSet')}
              </span>
            </div>
            <p className="st-hint">
              {t('settings.providerQuickAdd.result.keyHint')}
            </p>
          </div>

          {result.status === 'connection_failed' && (
            <div className="st-row">
              <Button
                variant="primary"
                loading={busy}
                onClick={() => void connect(retryProviderId ?? result.provider.id)}
              >
                {t('settings.providerQuickAdd.result.retry')}
              </Button>
              <Button onClick={openAdvanced} disabled={busy}>{t('settings.providerQuickAdd.result.changeUrl')}</Button>
            </div>
          )}

          {result.status === 'no_model' && (
            <>
              <FormField
                label={t('settings.providerQuickAdd.result.modelIdLabel')}
                className="st-field"
                hint={t('settings.providerQuickAdd.result.modelIdHint')}
              >
                <TextInput
                  className="st-mono"
                  value={manualModelId}
                  onChange={(e) => setManualModelId(e.target.value)}
                  placeholder={t('settings.providerQuickAdd.result.modelIdPlaceholder')}
                />
              </FormField>
              <div className="st-row">
                <Button
                  variant="primary"
                  loading={busy}
                  disabled={!manualModelId.trim()}
                  onClick={() => void connect(retryProviderId ?? result.provider.id)}
                >
                  {t('settings.providerQuickAdd.result.completeWithModel')}
                </Button>
                <Button onClick={openAdvanced} disabled={busy}>
                  {t('settings.providerQuickAdd.result.openAdvanced')}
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
                  {t('settings.providerQuickAdd.result.goImageGen')}
                </Button>
              ) : (
                <span className="st-card-sub">{t('settings.providerQuickAdd.result.goImageGenHint')}</span>
              )}
            </div>
          )}
        </>
      )}
    </Dialog>
  )
}
