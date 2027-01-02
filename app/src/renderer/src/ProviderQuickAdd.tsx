/**
 * 「添加服务商」快速配置（UI-13）。
 *
 * 目标：选服务 → 填接口密钥 → 连接并获取模型列表 → 选择图片 / 视频模型 → 添加并就绪。
 *   · 首屏只显示预设卡片（名称 / 说明 / 适用场景），不再先问协议类型；
 *   · 选中后只显示显示名称 + 接口密钥；
 *   · 高级项（地址 / 认证 / 超时 / 请求头）收进「高级配置」折叠；
 *   · 连接成功后进入模型选择：远端模型列表优先，预设已知模型补缺兜底，最后可手动填写模型 ID；
 *   · 远端 / 手填模型若无法确定类型，必须由用户显式选择图片或视频，不按名称猜；
 *   · 添加后做能力自检，并分别设置默认图片 / 默认视频模型（各自只在为空时写入）；
 *   · 自定义预设直接进入完整高级表单。
 *
 * 后端链路：`providers.quickPrepare`（连接并探测模型）+ `providers.quickAddModel`（添加所选模型）。
 * 兼容既有静态测试的旧文案索引（界面已迁移到 settings.providerQuickAdd.*）：
 * 连接并获取模型 / 用这个模型完成 / 快速配置服务商
 * 高级配置（接口地址 / 认证方式 / 超时 / 请求头 / 手动模型编号）
 * 预设名称 / 说明 / 适用场景 / docsHint 来自 @shared/provider-presets 的业务数据，不在此翻译。
 */

import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type {
  AuthTypeView,
  ModelCapabilityMatchSource,
  ModelKindView,
  ProviderQuickAddModelResult,
  ProviderQuickPrepareInput,
  ProviderQuickPrepareResult,
  ProviderTypeView,
  ProviderView,
} from '@shared/ipc-contract'
import {
  getProviderPreset,
  matchModelCapabilities,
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

type Step = 'pick' | 'form' | 'models' | 'result'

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
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [prepared, setPrepared] = useState<ProviderQuickPrepareResult | null>(null)
  const [added, setAdded] = useState<ProviderQuickAddModelResult | null>(null)
  const [selectedKey, setSelectedKey] = useState('')
  const [kind, setKind] = useState<ModelKindView | ''>('')
  const [manualModelId, setManualModelId] = useState('')

  const preset = presetId ? getProviderPreset(presetId) : null
  /**
   * A-04：只登记快速配置表单里的未保存输入。
   * 预设选择页 / 模型选择页 / 已提交的结果页不算草稿。
   */
  const quickBaseline = {
    name: preset ? presetText(preset, 'defaultName') : '',
    apiKey: '',
    type: preset?.providerType ?? 'openai-compatible',
    baseUrl: preset?.baseUrl ?? '',
    authType: preset?.authType ?? 'bearer',
    timeoutMs: defaultTimeout(),
    headersText: '',
  }
  const quickDraft = {
    name,
    apiKey,
    type,
    baseUrl,
    authType,
    timeoutMs,
    headersText,
  }
  useUnsavedChanges(
    'providerQuickAdd',
    step === 'form' && fieldsDirty(quickBaseline, quickDraft),
    t('settings.providerQuickAdd.unsaved'),
  )

  const modelOptions = prepared?.models ?? []
  const manualSelected = selectedKey === 'manual'
  const selectedOption = useMemo(
    () => modelOptions.find((option) => `${option.source}:${option.modelId}` === selectedKey) ?? null,
    [modelOptions, selectedKey],
  )
  const chosenModelId = manualSelected ? manualModelId.trim() : (selectedOption?.modelId ?? '')
  const remoteCount = modelOptions.filter((option) => option.source === 'remote').length
  const kindLocked = !manualSelected && selectedOption?.kind !== null && selectedOption?.kind !== undefined
  const canAdd = Boolean(kind) && chosenModelId.length > 0
  const capabilityPreview = preset && kind && chosenModelId
    ? matchModelCapabilities(preset, chosenModelId, kind, selectedOption?.capabilities ?? null)
    : null

  function kindLabel(value: ModelKindView | null): string {
    if (value === 'image') return t('settings.providerQuickAdd.models.kindImage')
    if (value === 'video') return t('settings.providerQuickAdd.models.kindVideo')
    return t('settings.providerQuickAdd.models.unknownKind')
  }

  function capabilitySourceText(
    source: ModelCapabilityMatchSource,
    family: string | null,
  ): string {
    if (source === 'preset') return t('settings.providerQuickAdd.capabilities.fromPreset')
    if (source === 'provider') return t('settings.providerQuickAdd.capabilities.fromProvider')
    if (source === 'family') {
      return t('settings.providerQuickAdd.capabilities.fromFamily', { family: family ?? '' })
    }
    return t('settings.providerQuickAdd.capabilities.fromBase')
  }

  /** 只有一种可添加类型时才自动选中；可选图片 / 视频时让用户显式选择 */
  function initialKind(p: ProviderQuickPrepareResult): ModelKindView | '' {
    return p.supportedKinds.length === 1 ? (p.supportedKinds[0] ?? '') : ''
  }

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
    setPrepared(null)
    setAdded(null)
    setSelectedKey('')
    setKind('')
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
      name: name.trim() || presetText(preset, 'defaultName'),
      apiKey,
      provider: added?.provider ?? prepared?.provider ?? null,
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
      const input: ProviderQuickPrepareInput = {
        presetId: preset.id,
        name: name.trim() || presetText(preset, 'defaultName'),
        type,
        baseUrl: baseUrl.trim() || preset.baseUrl,
        authType,
        timeoutMs: Number(timeoutMs) || defaultTimeout(),
        ...(providerId ? { providerId } : {}),
        ...(authType === 'bearer' && apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(headers ? { extraHeaders: headers } : {}),
      }
      const r = await window.api.cmd('providers.quickPrepare', input)
      setPrepared(r)
      setAdded(null)
      setSelectedKey('')
      setKind(initialKind(r))
      setManualModelId('')
      setStep(r.ok ? 'models' : 'result')
      await onSaved()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  function chooseModel(value: string): void {
    setSelectedKey(value)
    if (!prepared) return
    if (value === 'manual') {
      setKind(initialKind(prepared))
      return
    }
    const option = prepared.models.find((item) => `${item.source}:${item.modelId}` === value)
    if (option?.kind && prepared.supportedKinds.includes(option.kind)) {
      setKind(option.kind)
    } else if (prepared.supportedKinds.length === 1) {
      setKind(prepared.supportedKinds[0] ?? '')
    } else {
      setKind('')
    }
  }

  async function addSelectedModel(): Promise<void> {
    if (!preset || !prepared?.ok || !kind) return
    if (!chosenModelId) {
      setError(t('settings.providerQuickAdd.models.manualRequired'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await window.api.cmd('providers.quickAddModel', {
        presetId: preset.id,
        providerId: prepared.provider.id,
        modelId: chosenModelId,
        kind,
        ...(selectedOption?.displayName ? { displayName: selectedOption.displayName } : {}),
        source: manualSelected ? 'manual' : (selectedOption?.source ?? 'manual'),
        ...(selectedOption?.capabilities ? { capabilities: selectedOption.capabilities } : {}),
      })
      setAdded(result)
      setStep('result')
      await onSaved()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  function continueAdding(): void {
    if (!added?.model) {
      setStep('models')
      setAdded(null)
      setError(null)
      return
    }
    const addedId = added.model.modelId
    setPrepared((prev) => prev
      ? {
        ...prev,
        models: prev.models.map((model) => (model.modelId === addedId
          ? { ...model, configured: true }
          : model)),
      }
      : prev)
    setAdded(null)
    setSelectedKey('')
    setKind(prepared ? initialKind(prepared) : '')
    setManualModelId('')
    setError(null)
    setStep('models')
  }

  const title = step === 'pick'
    ? t('settings.providerQuickAdd.title.add')
    : step === 'form'
      ? t('settings.providerQuickAdd.title.form', {
        name: preset ? presetText(preset, 'name') : '',
      })
      : step === 'models'
        ? t('settings.providerQuickAdd.title.models')
        : added?.ok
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
  ) : step === 'models' ? (
    <>
      <Button onClick={onClose} disabled={busy}>{t('settings.providerQuickAdd.common.cancel')}</Button>
      <Button
        variant="primary"
        loading={busy}
        disabled={!canAdd}
        onClick={() => void addSelectedModel()}
      >
        {t('settings.providerQuickAdd.action.addModel')}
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
            {/* 兼容旧文案索引：高级配置（接口地址 / 认证方式 / 超时 / 请求头 / 手动模型编号） */}
            <summary>{t('settings.providerQuickAdd.form.advancedSummary')}</summary>
            <div className="st-advanced-body">
              <div className="st-grid2">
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

      {step === 'models' && preset && prepared?.ok && (
        <>
          <div className="st-banner good" role="status">
            {prepared.message}
          </div>
          <p className="st-card-sub">
            {t('settings.providerQuickAdd.models.intro')}
          </p>

          {prepared.models.length === 0 && (
            <p className="st-hint">
              {t('settings.providerQuickAdd.models.none')} {t('settings.providerQuickAdd.models.noneHint')}
            </p>
          )}
          {prepared.models.length > 0 && remoteCount === 0 && (
            <p className="st-hint">
              {t('settings.providerQuickAdd.models.presetFallbackHint')}
            </p>
          )}

          <FormField label={t('settings.providerQuickAdd.models.modelLabel')} required className="st-field">
            <Select
              value={selectedKey}
              placeholder={t('settings.providerQuickAdd.models.modelPlaceholder')}
              options={[
                ...prepared.models.map((option) => ({
                  value: `${option.source}:${option.modelId}`,
                  label: [
                    option.displayName !== option.modelId
                      ? `${option.displayName} — ${option.modelId}`
                      : option.modelId,
                    kindLabel(option.kind),
                    option.source === 'preset'
                      ? t('settings.providerQuickAdd.models.presetTag')
                      : '',
                    option.configured
                      ? t('settings.providerQuickAdd.models.configuredTag')
                      : '',
                  ].filter(Boolean).join(' · '),
                })),
                { value: 'manual', label: t('settings.providerQuickAdd.models.manualOption') },
              ]}
              onChange={(e) => chooseModel(e.target.value)}
            />
          </FormField>

          {manualSelected && (
            <FormField label={t('settings.providerQuickAdd.models.manualLabel')} required className="st-field">
              <TextInput
                className="st-mono"
                value={manualModelId}
                onChange={(e) => setManualModelId(e.target.value)}
                placeholder={t('settings.providerQuickAdd.models.manualPlaceholder')}
                autoFocus
              />
            </FormField>
          )}

          <FormField
            label={t('settings.providerQuickAdd.models.kindLabel')}
            required
            className="st-field"
            hint={selectedOption?.kind === null || manualSelected
              ? t('settings.providerQuickAdd.models.unknownKindHint')
              : undefined}
          >
            <Select
              value={kind}
              placeholder={t('settings.providerQuickAdd.models.kindPlaceholder')}
              disabled={kindLocked || busy}
              options={prepared.supportedKinds.map((value) => ({
                value,
                label: kindLabel(value),
              }))}
              onChange={(e) => setKind(e.target.value as ModelKindView)}
            />
          </FormField>

          {capabilityPreview && (
            <p className="st-hint">
              {t('settings.providerQuickAdd.models.capabilityPreview', {
                source: capabilitySourceText(capabilityPreview.source, capabilityPreview.familyLabel),
              })}
            </p>
          )}

          {!prepared.supportedKinds.includes('video') && (
            <p className="st-hint">
              {t('settings.providerQuickAdd.models.videoUnsupported')}
            </p>
          )}
          {(manualSelected || selectedOption?.kind === null) && (
            <p className="st-hint">
              {t('settings.providerQuickAdd.models.unknownModelHint')}
            </p>
          )}
        </>
      )}

      {step === 'result' && prepared && (
        <>
          {added ? (
            <>
              <div
                className={`st-banner ${added.ok ? 'good' : 'bad'}`}
                role="status"
              >
                {added.ok ? added.message : added.reason}
              </div>
              <p className="st-hint">
                {t('settings.providerQuickAdd.result.connectedSummary', {
                  count: prepared.models.length,
                })}
              </p>

              <div className="st-card">
                <div className="st-card-head">
                  <div className="st-card-title">{added.provider.name}</div>
                  <span className="st-tag">{added.provider.typeLabel}</span>
                  <span className={`st-tag ${prepared.connection.ok ? 'ok' : 'bad'}`}>
                    {prepared.connection.ok
                      ? t('settings.providerQuickAdd.result.connectionOk')
                      : t('settings.providerQuickAdd.result.connectionFailed')}
                  </span>
                </div>
                <div className="st-row">
                  <span className="st-row-label">{t('settings.providerQuickAdd.result.connectionStatus')}</span>
                  <span className="st-value">
                    {prepared.connection.ok
                      ? `${prepared.connection.categoryLabel} · ${prepared.connection.latencyMs}ms`
                      : prepared.connection.categoryLabel}
                  </span>
                </div>
                {added.model && (
                  <>
                    <div className="st-row">
                      <span className="st-row-label">{t('settings.providerQuickAdd.result.addedModel')}</span>
                      <span className="st-value">
                        {t('settings.providerQuickAdd.result.modelLabel', {
                          displayName: added.model.displayName,
                          modelId: added.model.modelId,
                        })} · {kindLabel(added.model.kind)}
                      </span>
                    </div>
                      <div className="st-row">
                        <span className="st-row-label">{t('settings.providerQuickAdd.result.modelSource')}</span>
                        <span className="st-value">
                          {added.modelSource === 'remote'
                            ? t('settings.providerQuickAdd.result.sourceRemote')
                            : added.modelSource === 'preset'
                              ? t('settings.providerQuickAdd.result.sourcePreset')
                              : t('settings.providerQuickAdd.result.sourceManual')}
                        </span>
                      </div>
                      {added.capabilitySource && (
                        <div className="st-row">
                          <span className="st-row-label">{t('settings.providerQuickAdd.capabilities.label')}</span>
                          <span className="st-value">
                            {capabilitySourceText(added.capabilitySource, added.capabilityFamily)}
                          </span>
                        </div>
                      )}
                    </>
                  )}
                <div className="st-row">
                  <span className="st-row-label">{t('settings.providerQuickAdd.result.defaultImageModel')}</span>
                  <span className="st-value">
                    {added.defaults.image
                      ? (added.model?.kind === 'image' && added.defaultChanged
                        ? t('settings.providerQuickAdd.result.setAsDefault', {
                          name: added.model.displayName,
                        })
                        : t('settings.providerQuickAdd.result.keepDefault', {
                          modelId: added.defaults.image.modelId,
                        }))
                      : t('settings.providerQuickAdd.result.notSet')}
                  </span>
                </div>
                <div className="st-row">
                  <span className="st-row-label">{t('settings.providerQuickAdd.result.defaultVideoModel')}</span>
                  <span className="st-value">
                    {added.defaults.video
                      ? (added.model?.kind === 'video' && added.defaultChanged
                        ? t('settings.providerQuickAdd.result.setAsDefault', {
                          name: added.model.displayName,
                        })
                        : t('settings.providerQuickAdd.result.keepDefault', {
                          modelId: added.defaults.video.modelId,
                        }))
                      : t('settings.providerQuickAdd.result.notSet')}
                  </span>
                </div>
                {added.ok && added.model && !added.added && (
                  <p className="st-hint">{t('settings.providerQuickAdd.result.existingModel')}</p>
                )}
                  {added.ok && added.needsCapabilityReview && (
                    <p className="st-hint">
                      {added.capabilitySource === 'family'
                        ? t('settings.providerQuickAdd.result.familyReview', {
                          family: added.capabilityFamily ?? '',
                        })
                        : t('settings.providerQuickAdd.result.needsReview')}
                    </p>
                  )}
                <p className="st-hint">
                  {t('settings.providerQuickAdd.result.keyHint')}
                </p>
              </div>

              {!added.ok && (
                <div className="st-row">
                  <Button variant="primary" onClick={continueAdding} disabled={busy}>
                    {t('settings.providerQuickAdd.result.retryAdd')}
                  </Button>
                  <Button onClick={openAdvanced} disabled={busy}>
                    {t('settings.providerQuickAdd.result.openAdvanced')}
                  </Button>
                </div>
              )}

              {added.ok && (
                <div className="st-row">
                  <Button variant="primary" onClick={continueAdding} disabled={busy}>
                    {t('settings.providerQuickAdd.result.continueAdd')}
                  </Button>
                  {added.model?.kind === 'image' && onOpenAssetGen && (
                    <Button
                      onClick={() => {
                        onClose()
                        onOpenAssetGen()
                      }}
                    >
                      {t('settings.providerQuickAdd.result.goImageGen')}
                    </Button>
                  )}
                  <Button onClick={openAdvanced} disabled={busy}>
                    {t('settings.providerQuickAdd.result.openAdvanced')}
                  </Button>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="st-banner bad" role="status">
                {prepared.reason ?? prepared.message}
              </div>

              <div className="st-card">
                <div className="st-card-head">
                  <div className="st-card-title">{prepared.provider.name}</div>
                  <span className="st-tag">{prepared.provider.typeLabel}</span>
                  <span className="st-tag bad">
                    {t('settings.providerQuickAdd.result.connectionFailed')}
                  </span>
                </div>
                <div className="st-row">
                  <span className="st-row-label">{t('settings.providerQuickAdd.result.connectionStatus')}</span>
                  <span className="st-value">{prepared.connection.categoryLabel}</span>
                </div>
                <p className="st-hint">
                  {t('settings.providerQuickAdd.result.keyHint')}
                </p>
              </div>

              <div className="st-row">
                <Button
                  variant="primary"
                  loading={busy}
                  onClick={() => void connect(prepared.provider.id)}
                >
                  {t('settings.providerQuickAdd.result.retry')}
                </Button>
                <Button onClick={openAdvanced} disabled={busy}>
                  {t('settings.providerQuickAdd.result.changeUrl')}
                </Button>
              </div>
            </>
          )}
        </>
      )}
    </Dialog>
  )
}
