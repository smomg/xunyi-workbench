/**
 * U14-13 · 备份项目选择窗（UI-14 §7.3）。
 *
 * 独立 600×480 Dialog：按名称 / 路径搜索，选中目标项目后确认或取消。
 * 数据来自页面现有 `registry.list` 结果，不新增 fs / IPC 权限。
 */

import { useState } from 'react'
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
  const [keyword, setKeyword] = useState('')
  const [picked, setPicked] = useState(selectedPath)
  const filtered = filterBackupProjects(projects, keyword)
  const pickedVisible = picked !== '' && filtered.some((p) => p.path === picked)

  return (
    <Dialog
      open
      size="complex"
      title="选择备份项目"
      ariaLabel="选择要备份的项目"
      style={{ width: PICKER_WIDTH, height: PICKER_HEIGHT }}
      onClose={onCancel}
      footer={(
        <>
          <Button onClick={onCancel}>取消</Button>
          <Button
            variant="primary"
            disabled={!pickedVisible}
            onClick={() => { if (pickedVisible) onConfirm(picked) }}
          >
            确认选择
          </Button>
        </>
      )}
    >
      <TextInput
        autoFocus
        clearable
        onClear={() => setKeyword('')}
        aria-label="按项目名称或路径搜索"
        placeholder="按项目名称或路径搜索"
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
      />
      {filtered.length === 0 ? (
        <EmptyState
          title={projects.length === 0 ? '还没有可备份的项目' : '没有匹配的项目'}
          description={projects.length === 0
            ? '先创建项目并确认项目状态正常，再来备份。'
            : '换个关键词，或清空搜索查看全部项目。'}
        />
      ) : (
        <div className="backup-picker-list" role="listbox" aria-label="可备份项目">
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
