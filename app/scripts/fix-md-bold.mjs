/**
 * 把 JSX 文本里漏出来的 markdown 星号 `**粗体**` 换成 `<b>粗体</b>`。
 *
 * 只改"文件里出现在 JSX 文本/字符串中的星号对"，跳过：
 *   · 以 // 或 * 开头的注释行
 *   · 以 /* 开头的块注释行
 *
 *   node scripts/fix-md-bold.mjs           # 改
 *   node scripts/fix-md-bold.mjs --dry     # 只看
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = fileURLToPath(new URL('..', import.meta.url))
const DIR = join(APP, 'src', 'renderer', 'src')
const DRY = process.argv.includes('--dry')

let changedFiles = 0
let changedSpans = 0

for (const name of readdirSync(DIR)) {
  if (!name.endsWith('.tsx')) continue
  const p = join(DIR, name)
  const src = readFileSync(p, 'utf8')
  const lines = src.split('\n')
  let touched = false

  const out = lines.map((line) => {
    const t = line.trim()
    // 注释行整行跳过
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return line

    const next = line.replace(/\*\*([^*\n]{1,60})\*\*/g, (_m, inner) => {
      changedSpans += 1
      touched = true
      return `<b>${inner}</b>`
    })
    return next
  })

  if (touched) {
    changedFiles += 1
    if (DRY) {
      console.log('· ' + name)
      out.forEach((l, i) => {
        if (l !== lines[i]) console.log('   ' + (i + 1) + ': ' + l.trim().slice(0, 90))
      })
    } else {
      writeFileSync(p, out.join('\n'), 'utf8')
      console.log('✓ ' + name)
    }
  }
}

console.log(`\n${DRY ? '将要' : '已'}修改 ${changedSpans} 处，涉及 ${changedFiles} 个文件`)
