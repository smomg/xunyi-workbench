/**
 * A-04 · 渲染层「未保存编辑」统一注册表（纯逻辑，不依赖 React / window / fs / db）。
 *
 * 页面 / 编辑会话用 key 登记 dirty 状态；关闭窗口时主进程读取的是这份汇总。
 * 只登记「退出会丢失」的编辑：已提交、已即时保存、只是展开面板等不算。
 *
 * 多个组件可以用同一个 key（例如页面与其弹窗）；key 下任意一个 owner 为 dirty，
 * 这个 key 就算一项未保存编辑。hook 用 owner 令牌卸载时只移除自己的登记，
 * 不会误清另一个同 key 组件的状态。
 */

export interface UnsavedSnapshot {
  /** 未保存编辑的项数（= keys.length，按页面 / 编辑会话 key 去重） */
  count: number
  keys: string[]
  /** 与 keys 一一对应的人读名称；没给 label 时回落 key */
  labels: string[]
}

interface OwnerState {
  dirty: boolean
  label: string
}

const MANUAL_TOKEN = 0
const groups = new Map<string, Map<number, OwnerState>>()
let nextToken = 0
const listeners = new Set<(snapshot: UnsavedSnapshot) => void>()
let lastSignature = ''

function snapshotOfGroups(): UnsavedSnapshot {
  const keys: string[] = []
  const labels: string[] = []
  for (const [key, owners] of groups) {
    const dirtyOwners = [...owners.values()].filter((o) => o.dirty)
    if (dirtyOwners.length === 0) continue
    keys.push(key)
    // 有 label 的优先；没有就显示 key，避免给用户看空白
    labels.push(dirtyOwners.find((o) => o.label.trim().length > 0)?.label ?? key)
  }
  return { count: keys.length, keys, labels }
}

export function getUnsavedSnapshot(): UnsavedSnapshot {
  return snapshotOfGroups()
}

function notify(): void {
  const snapshot = snapshotOfGroups()
  const signature = JSON.stringify(snapshot)
  if (signature === lastSignature) return
  lastSignature = signature
  for (const listener of [...listeners]) {
    try {
      listener(snapshot)
    } catch {
      /* 一个订阅者出错不影响其它订阅者 */
    }
  }
}

/** 订阅注册表变化（用于实时上报给主进程）。返回取消订阅函数。 */
export function subscribeUnsaved(listener: (snapshot: UnsavedSnapshot) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * 登记一个编辑会话（供 useUnsavedChanges 的 effect 使用）。
 * 返回注销函数；只有同一次登记的注销才会移除对应 owner。
 */
export function registerUnsaved(key: string, dirty: boolean, label = ''): () => void {
  const token = ++nextToken
  let owners = groups.get(key)
  if (!owners) {
    owners = new Map()
    groups.set(key, owners)
  }
  owners.set(token, { dirty, label })
  notify()
  let active = true
  return () => {
    if (!active) return
    active = false
    const current = groups.get(key)
    if (!current) return
    current.delete(token)
    if (current.size === 0) groups.delete(key)
    notify()
  }
}

/** 非 hook 场景直接设置某个 key 的 dirty（与 hook 可共用同一 key）。 */
export function setUnsavedChanges(key: string, dirty: boolean, label = ''): void {
  let owners = groups.get(key)
  if (!owners) {
    owners = new Map()
    groups.set(key, owners)
  }
  owners.set(MANUAL_TOKEN, { dirty, label })
  notify()
}

/** 手动清掉整个 key 的登记（页面卸载 / 放弃编辑时用）。 */
export function clearUnsavedChanges(key: string): void {
  if (!groups.delete(key)) return
  notify()
}

/** 仅供测试：清空所有登记与订阅，恢复初始状态。 */
export function resetUnsavedForTests(): void {
  groups.clear()
  listeners.clear()
  nextToken = 0
  lastSignature = ''
}
