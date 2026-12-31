/**
 * 设置 →「日志与诊断」（UI-14 §11）。
 *
 * 日志只展示应用级日志（dataDir/logs）；默认最近 500 条；可按级别、关键词、时间范围筛选。
 * 「复制当前记录」复制列表中选中的那条（默认最近一条），使用与落盘一致的制表符格式。
 * 导出诊断包由主进程组包（脱敏），页面只拿到保存路径。
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AppSettingsView, LogEntryView, LogPageView } from '@shared/ipc-contract'
import { copyText } from './clipboard'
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

function entryKey(entry: LogEntryView, index: number): string {
  return `${entry.time}\u0000${entry.module}\u0000${index}`
}

export default function LogDiagnosticsSettings(): React.JSX.Element {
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
      if (p.status === 'error') pageFail('日志读取失败')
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
      setNotice(`日志级别已设为 ${s.logLevel}`)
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
      if (!r.ok) setError(r.error ?? '无法打开日志目录')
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
        setNotice('已取消导出')
        return
      }
      setNotice(`诊断包已导出：${r.path}（${formatBytes(r.bytes)}）`)
    } catch (e) {
      setError(`导出诊断包失败：${errText(e)}`)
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
      setError('请先在日志列表中选择一条记录')
      return
    }
    const ok = await copyText(formatLogLine(selectedEntry))
    if (ok) {
      setNotice('当前日志记录已复制到剪贴板')
      setError(null)
    } else {
      setError('复制失败：剪贴板不可用')
    }
  }

  if (!page || !settings) {
    return (
      <div className="settings-panel">
        {pageState.phase === 'error'
          ? (
            <ErrorBlock
              title="日志读取失败"
              description={pageState.error ?? '请重试；读取失败不代表没有日志。'}
              action={<Button variant="ghost" onClick={() => void load('', '', 'all')}>重试</Button>}
            />
          )
          : <LoadingBlock message="正在读取日志…" />}
      </div>
    )
  }

  const columns: TableColumn<LogEntryView>[] = [
    {
      key: 'time',
      header: '时间',
      width: 170,
      render: (entry) => <span className="st-mono">{formatTime(entry.at)}</span>,
    },
    {
      key: 'level',
      header: '级别',
      width: 80,
      render: (entry) => (
        <span className={`st-tag ${entry.level === 'ERROR' ? 'bad' : entry.level === 'WARN' ? 'warn' : ''}`}>
          {entry.level}
        </span>
      ),
    },
    {
      key: 'module',
      header: '模块',
      width: 130,
      render: (entry) => <span className="st-mono">{entry.module}</span>,
    },
    {
      key: 'message',
      header: '内容',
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
          <h2 className="settings-section-title">日志概况</h2>
        </div>
        <Card>
          <div className="st-row">
            <span className="st-row-label">日志目录</span>
            <span className="st-value st-mono">{page.dir}</span>
          </div>
          <div className="st-row">
            <span className="st-row-label">文件数量</span>
            <span className="st-value">{page.fileCount}</span>
            <span className="st-row-label" style={{ minWidth: 0 }}>占用空间</span>
            <span className="st-value">{formatBytes(page.bytes)}</span>
            <span className="st-row-label" style={{ minWidth: 0 }}>最近日志</span>
            <span className="st-value">{page.latestAt ? formatTime(page.latestAt) : '—'}</span>
          </div>
          <div className="st-row">
            <span className="st-row-label">日志级别</span>
            <Select
              style={{ maxWidth: 180 }}
              value={settings.logLevel}
              disabled={busy !== null}
              aria-label="写入日志级别"
              options={[
                { value: 'INFO', label: 'INFO（全部）' },
                { value: 'WARN', label: 'WARN' },
                { value: 'ERROR', label: 'ERROR' },
              ]}
              onChange={(e) => void saveLogLevel(e.target.value as AppSettingsView['logLevel'])}
            />
            <Button onClick={() => void openLogDir()}>打开日志目录</Button>
            <Button variant="primary" disabled={busy !== null} onClick={() => setExportAsk(true)}>
              {busy === 'export' ? '导出中…' : '导出诊断信息'}
            </Button>
          </div>
          <p className="st-hint">
            日志按日期滚动，不无限增长。级别只影响之后写入的日志；查看不受级别限制。
            导出诊断包会自动脱敏：不含 接口密钥、系统 安全凭据、完整剧本 / 提示词、项目文件或原始媒体。
          </p>
        </Card>
      </section>

      <section className="settings-section">
        <div className="settings-section-head">
          <h2 className="settings-section-title">日志查看</h2>
          <span className="st-card-sub">默认只加载最近 500 条</span>
        </div>
        <Card>
          <div className="st-row">
            <span className="st-row-label">级别</span>
            <div className="st-row" role="group" aria-label="日志级别筛选">
              {LEVELS.map((l) => (
                <Button
                  key={l || 'all'}
                  size="sm"
                  variant={level === l ? 'primary' : 'secondary'}
                  aria-pressed={level === l}
                  onClick={() => void changeLevel(l)}
                >
                  {l || '全部'}
                </Button>
              ))}
            </div>
            <span className="st-row-label" style={{ minWidth: 0 }}>时间范围</span>
            <Select
              style={{ maxWidth: 140 }}
              value={range}
              aria-label="日志时间范围"
              options={LOG_RANGES.map((r) => ({ value: r.value, label: r.label }))}
              onChange={(e) => void changeRange(e.target.value as LogRangeKey)}
            />
            <TextInput
              style={{ maxWidth: 280 }}
              placeholder="搜索模块或内容"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void load(level, keyword, range) }}
            />
            <Button onClick={() => void load(level, keyword, range)}>搜索</Button>
            <Button
              onClick={() => { setKeyword(''); void load(level, '', range) }}
            >
              刷新
            </Button>
            <Button
              variant="ghost"
              disabled={!selectedEntry}
              title="复制列表中选中的那条日志（默认最近一条）"
              onClick={() => void copyCurrent()}
            >
              复制当前记录
            </Button>
          </div>
          <p className="st-hint">
            时间范围：今天 = 本地当天 00:00 起；7 天 / 30 天 = 最近 7×24 / 30×24 小时；全部 = 不限。
            界面上点击一条日志即选中它，「复制当前记录」复制选中项。
          </p>

          {page.status === 'error' ? (
            <ErrorBlock
              title="日志读取失败"
              description="日志目录可能不可访问；这不影响软件主要功能。"
            />
          ) : page.entries.length === 0 ? (
            <EmptyState
              title={page.status === 'empty' ? '还没有日志。' : '当前筛选条件下没有日志。'}
              description={page.status === 'empty' ? undefined : '可以调整级别、时间范围或关键词。'}
            />
          ) : (
            <div className="log-view-body" style={{ height: 440, overflow: 'auto' }}>
              <Table
                ariaLabel="日志记录"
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
          title="导出诊断信息"
          size="confirm"
          ariaLabel="确认导出诊断信息"
          onClose={() => setExportAsk(false)}
          footer={(
            <>
              <Button variant="ghost" onClick={() => setExportAsk(false)} disabled={busy !== null}>取消</Button>
              <Button variant="primary" onClick={() => void exportDiagnostics()} loading={busy === 'export'}>
                导出
              </Button>
            </>
          )}
        >
          <p>诊断包将包含以下内容（已脱敏）：</p>
          <ul className="log-export-list">
            <li>日志文件与日志概况（最近 30 天，按天 / 10 MB 轮转）</li>
          <li>软件版本、运行环境、设置摘要（不含接口密钥 / 凭据）</li>
            <li>任务与队列的统计信息（不含剧本、提示词正文与项目文件）</li>
          </ul>
          <p className="st-hint">导出前不会上传到任何服务器；保存位置由系统保存对话框决定。</p>
        </Dialog>
      )}
    </div>
  )
}
