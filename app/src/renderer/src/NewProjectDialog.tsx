/**
 * UI-03 新建项目（应用内模态）。
 *
 * 文档要求的是「独立模态窗口 + 原生标题栏」；本实现为**应用内模态**（见交付说明）。
 * 尺寸、字段、校验文案、按钮尺寸与创建状态均按 `界面设计讨论4.txt`。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { validateProjectName } from '@shared/project-name'
import { Icon } from './icons'
import { FormField, Tooltip, Button } from './ui'
import { useUnsavedChanges } from './unsaved'
import './projects.css'

type ErrorCode = { code?: string }

function errCode(e: unknown): string {
  return typeof (e as ErrorCode)?.code === 'string' ? String((e as ErrorCode).code) : ''
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

const NAME_CODES = new Set(['name_required', 'name_too_long', 'name_invalid'])
const PATH_CODES = new Set([
  'path_required',
  'path_inaccessible',
  'path_not_writable',
  'dir_create_failed',
  'target_exists',
])

export default function NewProjectDialog({
  onClose,
  onCreated,
  notify,
}: {
  onClose: () => void
  onCreated: (root: string) => Promise<void>
  notify: (message: string, kind?: 'info' | 'good' | 'bad') => void
}): React.JSX.Element {
  const [name, setName] = useState('')
  const [saveDir, setSaveDir] = useState('')
  const [description, setDescription] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [pathError, setPathError] = useState<string | null>(null)
  const [formError, setFormError] = useState<{ title: string; message: string } | null>(null)
  const [creating, setCreating] = useState(false)
  const [openFailed, setOpenFailed] = useState<string | null>(null)
  const [createdRoot, setCreatedRoot] = useState('')
  /** 是否手动改过保存位置：自动填入的默认目录不算未保存编辑 */
  const [pathTouched, setPathTouched] = useState(false)

  const formDirty = !creating && !openFailed && !createdRoot && (
    name.trim() !== '' || description.trim() !== '' || pathTouched
  )
  useUnsavedChanges('newProject', formDirty, '新建项目表单')

  const nameRef = useRef<HTMLInputElement>(null)
  const pathRef = useRef<HTMLInputElement>(null)
  const creatingRef = useRef(false)

  useEffect(() => {
    const timer = setTimeout(() => nameRef.current?.focus(), 0)
    void window.api.query('system.defaultProjectDir', {})
      .then((r) => setSaveDir((cur) => cur || r.path))
      .catch(() => undefined)
    return () => clearTimeout(timer)
  }, [])

  const requestClose = useCallback(() => {
    if (creatingRef.current) {
      notify('正在创建项目，请等待完成。', 'info')
      return
    }
    onClose()
  }, [notify, onClose])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        requestClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [requestClose])

  function checkName(): string | null {
    const r = validateProjectName(name)
    setNameError(r.ok ? null : r.message)
    return r.ok ? r.name : null
  }

  async function browse(): Promise<void> {
    setPathError(null)
    try {
      const r = await window.api.cmd('system.pickDirectory', {
        title: '选择项目保存位置',
        defaultPath: saveDir.trim() || undefined,
      })
      if (r.path) {
        setSaveDir(r.path)
        setPathTouched(true)
      }
    } catch {
      setPathError('当前环境不支持选择文件夹，请直接填写路径。')
    }
  }

  async function submit(): Promise<void> {
    if (creatingRef.current) return
    setFormError(null)
    const checked = validateProjectName(name)
    if (!checked.ok) {
      setNameError(checked.message)
      nameRef.current?.focus()
      return
    }
    setNameError(null)
    const dir = saveDir.trim()
    if (!dir) {
      setPathError('请选择项目保存位置。')
      pathRef.current?.focus()
      return
    }
    setPathError(null)

    creatingRef.current = true
    setCreating(true)
    try {
      const result = await window.api.cmd('project.createInParent', {
        parentDir: dir,
        name: checked.name,
        ...(description.trim() ? { description: description.trim() } : {}),
      })
      try {
        await onCreated(result.root)
        onClose()
      } catch (e) {
        setCreatedRoot(result.root)
        setOpenFailed(errText(e))
      }
    } catch (e) {
      const code = errCode(e)
      const message = errText(e)
      if (NAME_CODES.has(code)) {
        setNameError(message)
        nameRef.current?.focus()
      } else if (code === 'target_exists') {
        setPathError('目标位置已存在同名项目目录。')
        setFormError({ title: '目标位置已存在同名项目目录。', message: '请选择其他保存位置，或更改项目名称。' })
      } else if (PATH_CODES.has(code)) {
        setPathError(message)
        pathRef.current?.focus()
      } else {
        setFormError({ title: '项目创建失败', message })
      }
    } finally {
      creatingRef.current = false
      setCreating(false)
    }
  }

  if (openFailed) {
    return (
      <div className="new-project-overlay">
        <div className="new-project-dialog" role="dialog" aria-modal="true" aria-labelledby="np-openfail-title">
          <div className="np-header">
            <div>
              <h2 className="np-title" id="np-openfail-title">项目已创建，但暂时无法打开。</h2>
              <p className="np-subtitle">项目已经保存，你可以在“我的项目”中重新打开。</p>
            </div>
          </div>
          <div className="np-form">
            <p className="np-hint">保存位置：</p>
            <p className="dialog-path">{createdRoot}</p>
            <p className="np-error">{openFailed}</p>
          </div>
          <div className="np-footer">
            <span />
            <div className="np-footer-right">
              <Button variant="primary" className="w-112" onClick={onClose}>返回我的项目</Button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="new-project-overlay">
      <div
        className="new-project-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="np-title"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            void submit()
          }
        }}
      >
        <div className="np-header">
          <div>
            <h2 className="np-title" id="np-title">新建项目</h2>
            <p className="np-subtitle">创建一个新的短剧制作项目，之后可以逐步导入剧本和制作资料。</p>
          </div>
          <Tooltip content="关闭">
            <button
              className="np-close"
              aria-label="关闭"
              onClick={requestClose}
              disabled={creating}
            >
              <Icon name="close" size={18} />
            </button>
          </Tooltip>
        </div>

        <div className="np-form">
          <FormField label="项目名称" required htmlFor="np-name" error={nameError} className="np-field">
            <input
              id="np-name"
              ref={nameRef}
              className="ui-input np-control"
              placeholder="请输入项目名称"
              value={name}
              disabled={creating}
              aria-invalid={nameError !== null}
              onChange={(e) => { setName(e.target.value); if (nameError) setNameError(null) }}
              onBlur={checkName}
              autoComplete="off"
            />
          </FormField>

          <FormField
            label="项目保存位置"
            required
            htmlFor="np-path"
            error={pathError}
            hint="会在所选目录下创建项目专属文件夹。"
            className="np-field"
          >
            <div className="np-path-row">
              <input
                id="np-path"
                ref={pathRef}
                className="ui-input np-path-input"
                placeholder="选择或输入项目保存位置"
                value={saveDir}
                disabled={creating}
                aria-invalid={pathError !== null}
                onChange={(e) => {
                  setSaveDir(e.target.value)
                  setPathTouched(true)
                  if (pathError) setPathError(null)
                }}
                autoComplete="off"
              />
              <Button className="np-browse"
                onClick={() => void browse()}
                disabled={creating}
              >
                浏览...
              </Button>
            </div>
          </FormField>

          <FormField label="项目简介（选填）" htmlFor="np-desc" className="np-field">
            <textarea
              id="np-desc"
              className="ui-textarea np-textarea"
              placeholder="简单描述这个短剧项目，方便以后识别和管理。"
              value={description}
              disabled={creating}
              maxLength={500}
              onChange={(e) => setDescription(e.target.value)}
            />
          </FormField>

          {formError && (
            <div className="np-banner" role="alert">
              <div className="np-banner-title">{formError.title}</div>
              <p className="np-banner-text">{formError.message}</p>
              {/* A-13：失败后给「返回修改 / 重试」两个具名动作，不再只丢一条 banner */}
              <div className="np-banner-actions">
                <Button
                  size="sm"
                  disabled={creating}
                  onClick={() => {
                    setFormError(null)
                    if (nameError) nameRef.current?.focus()
                    else pathRef.current?.focus()
                  }}
                >
                  返回修改
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  loading={creating}
                  onClick={() => void submit()}
                >
                  重试
                </Button>
              </div>
            </div>
          )}
        </div>

        <div className="np-footer">
          <Button className="w-88" onClick={requestClose} disabled={creating}>
            取消
          </Button>
          <div className="np-footer-right">
            <Button variant="primary" className="w-112"
              onClick={() => void submit()}
              disabled={creating}
            >
              {creating ? '正在创建...' : '创建项目'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
