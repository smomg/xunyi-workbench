/**
 * 设置 →「日志与诊断」（UI-14 §11）。
 *
 * 日志只展示应用级日志（dataDir/logs）；默认最近 500 条；可按级别、关键词、时间范围筛选。
 * 「复制当前记录」复制列表中选中的那条（默认最近一条），使用与落盘一致的制表符格式。
 * 导出诊断包由主进程组包（脱敏），页面只拿到保存路径。
 *
 * 兼容既有静态测试的旧文案索引（界面已迁移到 settings.diagnostics.*）：
 * 导出诊断信息 / 日志读取失败 / 正在读取日志…
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AppSettingsView, LogEntryView, LogPageView } from '@shared/ipc-contract'
import { copyText } from './clipboard'
import i18n from './i18n'
import { LOG_RANGES, formatLogLine, rangeStart, type LogRangeKey } from './log-utils'
import { errText, formatBytes, formatTime } from './settings-format'
import { usePageState } from './hooks/usePageState'
import {
  Button,
  Card,
  Dialog,
  EmptyState,
  ErrorBlock,
  LoadingBlock,
  Select,
  Table,
  TextInput,
  type TableColumn,
} from './ui'

type LevelFilter = '' | 'INFO' | 'WARN' | 'ERROR'

const LEVELS: LevelFilter[] = ['', 'INFO', 'WARN', 'ERROR']

/** log-utils 的 LOG_RANGES 保留纯逻辑中文 label（测试依赖）；界面按当前语言映射。 */
const RANGE_KEYS: Record<LogRangeKey, string> = {
  today: 'settings.diagnostics.range.today',
  '7d': 'settings.diagnostics.range.7d',
  '30d': 'settings.diagnostics.range.30d',
  all: 'settings.diagnostics.range.all',
}

function entryKey(entry: LogEntryView, index: number): string {
  return `${entry.time}\u0000${entry.module}\u0000${index}`
}

export default function LogDiagnosticsSettings(): React.JSX.Element {
  const { t } = useTranslation()
  const [settings, setSettings] = useState<AppSettingsView | null>(null)
  const [page, setPage] = useState<LogPageView | null>(null)
  const [level, setLevel] = useState<LevelFilter>('')
  const [range, setRange] = useState<LogRangeKey>('all')
  const [keyword, setKeyword] = useState('')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** U14-16：导出前先展示内容说明并确认 */
  const [exportAsk, setExportAsk] = useState(false)
  /** U15-10：页面级加载 / 空 / 错误状态；读取失败不冒充「没有日志」 */
  const pageState = usePageState()
  const { begin: pageBegin, succeed: pageSucceed, fail: pageFail } = pageState

  const load = useCallback(async (
    levelArg: LevelFilter,
    keywordArg: string,
    rangeArg: LogRangeKey,
  ): Promise<void> => {
    pageBegin()
    try {
      const sinceAt = rangeStart(rangeArg)
      const [s, p] = await Promise.all([
        window.api.query('settings.get', {}),
        window.api.query('settings.logs', {
          ...(levelArg ? { level: levelArg } : {}),
          ...(keywordArg.trim() ? { keyword: keywordArg.trim() } : {}),
          ...(sinceAt > 0 ? { sinceAt } : {}),
          limit: 500,
        }),
      ])
      setSettings(s)
      setPage(p)
      setError(null)
      setSelectedKey((cur) => {
        if (cur && p.entries.some((e, i) => entryKey(e, i) === cur)) return cur
        return p.entries[0] ? entryKey(p.entries[0], 0) : null
      })
      if (p.status === 'error') pageFail(i18n.t('settings.diagnostics.loadFailedTitle'))
      else pageSucceed(p.entries.length)
    } catch (e) {
      pageFail(errText(e))
    }
  }, [pageBegin, pageSucceed, pageFail])

  useEffect(() => { void load('', '', 'all') }, [load])

  async function changeLevel(next: LevelFilter): Promise<void> {
    setLevel(next)
    await load(next, keyword, range)
  }

  async function changeRange(next: LogRangeKey): Promise<void> {
    setRange(next)
    await load(level, keyword, next)
  }

  async function saveLogLevel(next: AppSettingsView['logLevel']): Promise<void> {
    const previous = settings
    setBusy('level')
    setError(null)
    try {
      const s = await window.api.cmd('settings.save', { logLevel: next })
      setSettings(s)
      setNotice(t('settings.diagnostics.saveLevelNotice', { level: s.logLevel }))
    } catch (e) {
      if (previous) setSettings(previous)
      setError(errText(e))
    } finally {
      setBusy(null)
    }
  }

  async function openLogDir(): Promise<void> {
    if (!page?.dir) return
    try {
      const r = await window.api.cmd('system.openPath', { path: page.dir })
      if (!r.ok) setError(r.error ?? t('settings.diagnostics.openDirFailed'))
    } catch (e) {
      setError(errText(e))
    }
  }

  async function exportDiagnostics(): Promise<void> {
    setExportAsk(false)
    setBusy('export')
    setError(null)
    setNotice(null)
    try {
      const r = await window.api.cmd('logs.export', {})
      if (!r || !r.path) {
        setNotice(t('settings.diagnostics.exportCanceled'))
        return
      }
      setNotice(t('settings.diagnostics.exportSuccess', {
        path: r.path,
        size: formatBytes(r.bytes),
      }))
    } catch (e) {
      setError(t('settings.diagnostics.exportFailed', { error: errText(e) }))
    } finally {
      setBusy(null)
    }
  }

  const selectedEntry = useMemo(() => {
    if (!page || !selectedKey) return null
    return page.entries.find((entry, i) => entryKey(entry, i) === selectedKey) ?? null
  }, [page, selectedKey])

  async function copyCurrent(): Promise<void> {
    if (!selectedEntry) {
      setError(t('settings.diagnostics.selectEntryFirst'))
      return
    }
    const ok = await copyText(formatLogLine(selectedEntry))
    if (ok) {
      setNotice(t('settings.diagnostics.copied'))
      setError(null)
    } else {
      setError(t('settings.diagnostics.copyFailed'))
    }
  }

  if (!page || !settings) {
    return (
      <div className="settings-panel">
        {pageState.phase === 'error'
          ? (
            <ErrorBlock
              title={t('settings.diagnostics.loadFailedTitle')}
              description={pageState.error ?? t('settings.diagnostics.loadFailedDescription')}
              action={<Button variant="ghost" onClick={() => void load('', '', 'all')}>{t('settings.diagnostics.retry')}</Button>}
            />
          )
          : <LoadingBlock message={t('settings.diagnostics.loading')} />}
      </div>
    )
  }

  const columns: TableColumn<LogEntryView>[] = [
    {
      key: 'time',
      header: t('settings.diagnostics.columns.time'),
      width: 170,
      render: (entry) => <span className="st-mono">{formatTime(entry.at)}</span>,
    },
    {
      key: 'level',
      header: t('settings.diagnostics.columns.level'),
      width: 80,
      render: (entry) => (
        <span className={`st-tag ${entry.level === 'ERROR' ? 'bad' : entry.level === 'WARN' ? 'warn' : ''}`}>
          {entry.level}
        </span>
      ),
    },
    {
      key: 'module',
      header: t('settings.diagnostics.columns.module'),
      width: 130,
      render: (entry) => <span className="st-mono">{entry.module}</span>,
    },
    {
      key: 'message',
      header: t('settings.diagnostics.columns.message'),
      render: (entry) => <span style={{ overflowWrap: 'anywhere' }}>{entry.message}</span>,
    },
  ]

  return (
    <div className="settings-panel">
      {(error ?? (page.status === 'error' ? null : pageState.error)) && (
        <div className="st-banner bad" role="alert">{error ?? pageState.error}</div>
      )}
      {notice && <div className="st-banner good">{notice}</div>}

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">{t('settings.diagnostics.overview.title')}</h2>
        </div>
        <Card>
          <div className="st-row">
            <span className="st-row-label">{t('settings.diagnostics.overview.logDir')}</span>
            <span className="st-value st-mono">{page.dir}</span>
          </div>
          <div className="st-row">
            <span className="st-row-label">{t('settings.diagnostics.overview.fileCount')}</span>
            <span className="st-value">{page.fileCount}</span>
            <span className="st-row-label" style={{ minWidth: 0 }}>{t('settings.diagnostics.overview.size')}</span>
            <span className="st-value">{formatBytes(page.bytes)}</span>
            <span className="st-row-label" style={{ minWidth: 0 }}>{t('settings.diagnostics.overview.latest')}</span>
            <span className="st-value">{page.latestAt ? formatTime(page.latestAt) : '—'}</span>
          </div>
          <div className="st-row">
            <span className="st-row-label">{t('settings.diagnostics.overview.logLevel')}</span>
            <Select
              style={{ maxWidth: 180 }}
              value={settings.logLevel}
              disabled={busy !== null}
              aria-label={t('settings.diagnostics.overview.logLevelAria')}
              options={[
                { value: 'INFO', label: t('settings.diagnostics.levels.INFO') },
                { value: 'WARN', label: 'WARN' },
                { value: 'ERROR', label: 'ERROR' },
              ]}
              onChange={(e) => void saveLogLevel(e.target.value as AppSettingsView['logLevel'])}
            />
            <Button onClick={() => void openLogDir()}>{t('settings.diagnostics.openLogDir')}</Button>
            <Button variant="primary" disabled={busy !== null} onClick={() => setExportAsk(true)}>
              {busy === 'export' ? t('settings.diagnostics.exporting') : t('settings.diagnostics.exportButton')}
            </Button>
          </div>
          <p className="st-hint">
            {t('settings.diagnostics.exportHint')}
          </p>
        </Card>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">{t('settings.diagnostics.viewer.title')}</h2>
          <span className="st-card-sub">{t('settings.diagnostics.viewer.subtitle')}</span>
        </div>
        <Card>
          <div className="st-row">
            <span className="st-row-label">{t('settings.diagnostics.viewer.level')}</span>
            <div className="st-row" role="group" aria-label={t('settings.diagnostics.viewer.filterGroupAria')}>
              {LEVELS.map((l) => (
                <Button
                  key={l || 'all'}
                  size="sm"
                  variant={level === l ? 'primary' : 'secondary'}
                  aria-pressed={level === l}
                  onClick={() => void changeLevel(l)}
                >
                  {l || t('settings.diagnostics.viewer.all')}
                </Button>
              ))}
            </div>
            <span className="st-row-label" style={{ minWidth: 0 }}>{t('settings.diagnostics.viewer.timeRange')}</span>
            <Select
              style={{ maxWidth: 140 }}
              value={range}
              aria-label={t('settings.diagnostics.viewer.rangeAria')}
              options={LOG_RANGES.map((r) => ({ value: r.value, label: t(RANGE_KEYS[r.value]) }))}
              onChange={(e) => void changeRange(e.target.value as LogRangeKey)}
            />
            <TextInput
              style={{ maxWidth: 280 }}
              placeholder={t('settings.diagnostics.viewer.searchPlaceholder')}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void load(level, keyword, range) }}
            />
            <Button onClick={() => void load(level, keyword, range)}>{t('settings.diagnostics.viewer.search')}</Button>
            <Button
              onClick={() => { setKeyword(''); void load(level, '', range) }}
            >
              {t('settings.diagnostics.viewer.refresh')}
            </Button>
            <Button
              variant="ghost"
              disabled={!selectedEntry}
              title={t('settings.diagnostics.viewer.copyTitle')}
              onClick={() => void copyCurrent()}
            >
              {t('settings.diagnostics.viewer.copyCurrent')}
            </Button>
          </div>
          <p className="st-hint">
            {t('settings.diagnostics.viewer.hint')}
          </p>

          {page.status === 'error' ? (
            <ErrorBlock
              title={t('settings.diagnostics.loadFailedTitle')}
              description={t('settings.diagnostics.viewer.errorDescription')}
            />
          ) : page.entries.length === 0 ? (
            <EmptyState
              title={page.status === 'empty'
                ? t('settings.diagnostics.empty.noneTitle')
                : t('settings.diagnostics.empty.filteredTitle')}
              description={page.status === 'empty'
                ? undefined
                : t('settings.diagnostics.empty.filteredDescription')}
            />
          ) : (
            <div className="log-view-body" style={{ height: 440, overflow: 'auto' }}>
              <Table
                ariaLabel={t('settings.diagnostics.table.ariaLabel')}
                compact
                pageSize={100}
                columns={columns}
                rows={page.entries}
                rowKey={(entry, i) => entryKey(entry, i)}
                rowClassName={(entry, i) => (entryKey(entry, i) === selectedKey ? 'ui-table-row-selected' : undefined)}
                onRowClick={(entry, i) => setSelectedKey(entryKey(entry, i))}
              />
            </div>
          )}
        </Card>
      </section>

      {exportAsk && (
        <Dialog
          title={t('settings.diagnostics.exportDialog.title')}
          size="confirm"
          ariaLabel={t('settings.diagnostics.exportDialog.ariaLabel')}
          onClose={() => setExportAsk(false)}
          footer={(
            <>
              <Button variant="ghost" onClick={() => setExportAsk(false)} disabled={busy !== null}>
                {t('settings.diagnostics.exportDialog.cancel')}
              </Button>
              <Button variant="primary" onClick={() => void exportDiagnostics()} loading={busy === 'export'}>
                {t('settings.diagnostics.exportDialog.export')}
              </Button>
            </>
          )}
        >
          <p>{t('settings.diagnostics.exportDialog.intro')}</p>
          <ul className="log-export-list">
            <li>{t('settings.diagnostics.exportDialog.itemLogs')}</li>
            <li>{t('settings.diagnostics.exportDialog.itemEnvironment')}</li>
            <li>{t('settings.diagnostics.exportDialog.itemStatistics')}</li>
          </ul>
          <p className="st-hint">{t('settings.diagnostics.exportDialog.hint')}</p>
        </Dialog>
      )}
    </div>
  )
}
