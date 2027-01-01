import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import i18n from './i18n'

/**
 * 当前工程 / 当前集 —— **存在 App 级，不随页面卸载消失**。
 *
 * 踩过：每个页面各自读 `system.launchProject`、各自持 root/episodeId，
 * 一切导航就全丢（工程"没了"、选集回默认、拆镜结果看不见）。
 * 这里统一一处。启动按 R-041：`--project` 显式指定最优先；否则自动打开
 * 「上次打开」的项目（注册表里 lastOpened 最新、未归档），主进程用
 * `open-check` 校验目录 / 库 / 完整性 / 身份 —— 健康才进入；不可用则停在
 * 「我的项目」并提示一次原因（不弹阻塞框、不建库、不修复、不删记录）。
 */

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

interface ProjectCtx {
  root: string
  projName: string
  /** 启动恢复跑完了没有 —— 没跑完先别判断「没有项目」 */
  ready: boolean
  /** 启动自动打开失败的原因（只显示一次，由 AppState 弹一条通知后清空） */
  startupNotice: string | null
  clearStartupNotice: () => void
  /**
   * 工程锁提示（24h 内被另一台电脑 / 另一个进程占用；只显示一次）。
   * 打开继续（E-19 允许强制打开），强制打开已由主进程写 change_log。
   */
  projectWarning: string | null
  clearProjectWarning: () => void
  /** 换工程 */
  openProject: (root: string) => Promise<void>
  setProjName: (n: string) => void
}

const Ctx = createContext<ProjectCtx | null>(null)

export function useProject(): ProjectCtx {
  const c = useContext(Ctx)
  if (!c) throw new Error('useProject 必须在 ProjectProvider 内使用')
  return c
}

export function ProjectProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [root, setRoot] = useState('')
  const [projName, setProjName] = useState('')
  const [ready, setReady] = useState(false)
  const [startupNotice, setStartupNotice] = useState<string | null>(null)
  const [projectWarning, setProjectWarning] = useState<string | null>(null)

  const openProject = useCallback(async (next: string) => {
    const t = next.trim()
    const prev = root.trim()
    if (!t) {
      // 关闭工程：删掉本进程写的工程锁（失败不影响界面）
      if (prev) await window.api.cmd('project.releaseLock', { root: prev }).catch(() => undefined)
      setRoot(''); setProjName('')
      return
    }
    // 先校验再切根：打不开时保持当前页面，不留下「空项目」状态，也不自动建空库
    const info = await window.api.query('project.info', { root: t })
    // 切换工程 = 关闭上一个：释放它的锁（新工程的锁已由 project.info 写入）
    if (prev && prev !== t) {
      await window.api.cmd('project.releaseLock', { root: prev }).catch(() => undefined)
    }
    setRoot(t)
    setProjName(info.name)
    // 工程锁告警只提示一次；打开本身已经成功，不弹阻塞框
    if (info.openWarning) setProjectWarning(info.openWarning)
    // 打开即「最近打开」：注册表与 app_state 一起更新，「我的项目」的最近排序才能用
    await window.api.cmd('registry.remember', { path: t, name: info.name }).catch(() => undefined)
  }, [root])

  const clearStartupNotice = useCallback(() => setStartupNotice(null), [])
  const clearProjectWarning = useCallback(() => setProjectWarning(null), [])

  // 启动（R-041）：主进程给出决策，这里只执行「进入 / 停在列表」。
  //   --project 显式指定优先；否则注册表里 lastOpened 最新且未归档的项目。
  //   决策已是完整只读校验；进入前仍走 openProject（与点卡片打开同一条路径）。
  //   任何失败都只记一条启动提示，不弹阻塞框、不建库、不修复、不删记录。
  useEffect(() => {
    let alive = true
    void (async () => {
      let notice: string | null = null
      let entered = false
      try {
        const lp = await window.api.query('system.launchProject', {})
        const decision = await window.api.query('registry.startup', {
          explicitPath: lp.root ?? null,
        })

        if (decision.action === 'open' && decision.path) {
          try {
            await openProject(decision.path)
            entered = true
          } catch (e) {
            // 决策通过后到真正打开之间失效（被删 / 被占）：按未打开处理并说明原因
            notice = i18n.t('projectContext.openFailed', {
              name: decision.name ?? decision.path,
              error: errText(e),
            })
          }
        } else if (decision.action === 'reject') {
          const name = decision.name ? i18n.t('projectContext.quotedName', { name: decision.name }) : ''
          notice = i18n.t(
            decision.source === 'explicit' ? 'projectContext.explicitReject' : 'projectContext.lastReject',
            {
              name,
              reason: decision.reason ?? i18n.t('projectContext.validationFailed'),
            },
          )
        }
      } catch (e) {
        // 注册表读不到 / IPC 不可用：不拖垮启动，停在「我的项目」并说明
        notice = i18n.t('projectContext.readFailed', { error: errText(e) })
      }

      if (!alive) return
      if (!entered) {
        setRoot('')
        setProjName('')
      }
      if (notice) setStartupNotice(notice)
    })().finally(() => { if (alive) setReady(true) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const value = useMemo<ProjectCtx>(() => ({
    root, projName, ready,
    startupNotice, clearStartupNotice,
    projectWarning, clearProjectWarning,
    openProject, setProjName,
  }), [
    root, projName, ready, startupNotice, clearStartupNotice,
    projectWarning, clearProjectWarning,
    openProject,
  ])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
