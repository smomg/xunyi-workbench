/**
 * 把界面上直接显示的内部代号换成中文。
 *
 * 只改显示；不动 `S###` / `vNNN` / 路径这些身份。
 *
 *   node scripts/zh-labels.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const DIR = join(fileURLToPath(new URL('..', import.meta.url)), 'src', 'renderer', 'src')

/** 文件 → 需要插入的 import */
const NEEDS_IMPORT = new Set([
  'ScriptPanel.tsx', 'ShotTable.tsx', 'QueuePanel.tsx', 'AcceptancePanel.tsx',
  'DeliveryPanel.tsx', 'SubtitlePanel.tsx',
])

const RULES = [
  // 集下拉：改成「第 1 集 · 拆镜中 · 定稿 20%」
  [/\{ep\.epCode\} · \{ep\.state\} · 定稿 \{Math\.round\(ep\.lockRatio \* 100\)\}%/g, '{episodeOptionLabel(ep)}'],
  [/\{ep\.epCode\} · \{ep\.state\}/g, '{episodeOptionLabel(ep)}'],
  // 「已建 ep01」→「已建第 1 集」
  [/'已建 ' \+ ep\.epCode/g, "'已建' + episodeLabel(ep)"],
]

let changed = 0
for (const name of NEEDS_IMPORT) {
  const p = join(DIR, name)
  let src = readFileSync(p, 'utf8')
  const before = src
  for (const [re, to] of RULES) src = src.replace(re, to)
  if (src === before) continue

  // 从 labels 里按需引入
  const usesOption = src.includes('episodeOptionLabel(')
  const usesLabel = src.includes('episodeLabel(')
  const names = [usesOption ? 'episodeOptionLabel' : null, usesLabel ? 'episodeLabel' : null].filter(Boolean)
  if (names.length && !src.includes("from './labels'")) {
    const anchor = /import type \{[^}]*\} from '@shared\/ipc-contract'\n/.exec(src)
    const line = `import { ${names.join(', ')} } from './labels'\n`
    src = anchor
      ? src.slice(0, anchor.index + anchor[0].length) + line + src.slice(anchor.index + anchor[0].length)
      : line + src
  }

  writeFileSync(p, src, 'utf8')
  console.log('✓ ' + name)
  changed += 1
}
console.log(`\n共改 ${changed} 个文件`)
