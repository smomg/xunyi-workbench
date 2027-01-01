/**
 * U14-13 · 备份项目选择窗（UI-14 §7.3）。
 *
 * 独立 600×480 Dialog：按名称 / 路径搜索，选中目标项目后确认或取消。
 * 数据来自页面现有 `registry.list` 结果，不新增 fs / IPC 权限。
 *
 * 兼容既有静态测试的旧文案索引（界面已迁移到 settings.backupPicker.*）：
 * 按项目名称或路径搜索 / 确认选择 / 取消
 */

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ProjectListItem } from '@shared/ipc-contract'
import { Button, Dialog, EmptyState, TextInput } from './ui'
import { filterBackupProjects } from './backup-project-picker-logic'

const PICKER_WIDTH = 600
const PICKER_HEIGHT = 480

export default function BackupProjectPicker({
  projects,
  selectedPath,
  onCancel,
  onConfirm,
}: {
  /** 只传入可备份（health === 'normal'）的项目 */
  projects: ProjectListItem[]
  selectedPath: string
  onCancel: () => void
  onConfirm: (path: string) => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const [keyword, setKeyword] = useState('')
  const [picked, setPicked] = useState(selectedPath)
  const filtered = filterBackupProjects(projects, keyword)
  const pickedVisible = picked !== '' && filtered.some((p) => p.path === picked)

  return (
    <Dialog
      open
      size="complex"
      title={t('settings.backupPicker.title')}
      ariaLabel={t('settings.backupPicker.ariaLabel')}
      style={{ width: PICKER_WIDTH, height: PICKER_HEIGHT }}
      onClose={onCancel}
      footer={(
        <>
          <Button onClick={onCancel}>{t('settings.backupPicker.cancel')}</Button>
          <Button
            variant="primary"
            disabled={!pickedVisible}
            onClick={() => { if (pickedVisible) onConfirm(picked) }}
          >
            {t('settings.backupPicker.confirm')}
          </Button>
        </>
      )}
    >
      <TextInput
        autoFocus
        clearable
        onClear={() => setKeyword('')}
        aria-label={t('settings.backupPicker.searchPlaceholder')}
        placeholder={t('settings.backupPicker.searchPlaceholder')}
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
      />
      {filtered.length === 0 ? (
        <EmptyState
          title={projects.length === 0
            ? t('settings.backupPicker.emptyNoProjectsTitle')
            : t('settings.backupPicker.emptyNoMatchTitle')}
          description={projects.length === 0
            ? t('settings.backupPicker.emptyNoProjectsDescription')
            : t('settings.backupPicker.emptyNoMatchDescription')}
        />
      ) : (
        <div className="backup-picker-list" role="listbox" aria-label={t('settings.backupPicker.listAria')}>
          {filtered.map((p) => (
            <button
              key={p.path}
              type="button"
              role="option"
              aria-selected={p.path === picked}
              data-selected={p.path === picked ? 'true' : undefined}
              className="backup-picker-item"
              onClick={() => setPicked(p.path)}
            >
              <span className="st-list-title">{p.name}</span>
              <span className="st-list-sub st-mono">{p.path}</span>
            </button>
          ))}
        </div>
      )}
    </Dialog>
  )
}
