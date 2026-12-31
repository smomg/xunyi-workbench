/**
 * 界面展示用编号：内部业务 ID 保持不变，只在用户可见文本里换成中文简称。
 * 例如 CHAR_001 → 角色001、MV_000036 → 版本036、JOB_000021 → 任务021。
 */

const PREFIX_LABELS: Record<string, string> = {
  CHAR: '角色',
  CHARACTER: '角色',
  PROP: '道具',
  SCENE: '场景',
  EP: '分集',
  SHOT: '镜头',
  MV: '版本',
  JOB: '任务',
  RES: '结果',
  REF: '参考',
  REL: '引用',
  MF: '素材',
  FILE: '文件',
  PKG: '资料包',
  BG: '批次',
  BATCH: '批次',
  IMG: '图片',
  VID: '视频',
}

export function zhId(raw: unknown): string {
  const s = String(raw ?? '').trim()
  if (!s) return '—'
  const epShot = /^EP(\d+)_SH(\d+)$/i.exec(s)
  if (epShot) return `分集${epShot[1]}-镜头${epShot[2]}`
  for (const [prefix, label] of Object.entries(PREFIX_LABELS)) {
    if (!s.toUpperCase().startsWith(`${prefix}_`)) continue
    const rest = s.slice(prefix.length + 1)
    if (!/^\d+$/.test(rest)) continue
    const num = String(Number(rest))
    return `${label}${num.padStart(prefix === 'EP' ? 3 : 3, '0')}`
  }
  return s
}

/** 持久化版本号的中文显示（V001 → 版本001）。 */
export function zhVersionLabel(versionNo: number | undefined): string {
  const n = Number(versionNo ?? 0)
  return n > 0 ? `版本${String(n).padStart(3, '0')}` : '（无版本号）'
}
