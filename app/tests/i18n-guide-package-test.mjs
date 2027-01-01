#!/usr/bin/env node
/**
 * English Guide Package acceptance.
 *
 * Checks:
 *   ① Chinese default entries remain unchanged;
 *   ② English entries use English filenames and content;
 *   ③ English validator compiles and accepts the English templates;
 *   ④ guide.packageContents reports the English files for en-US.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')

let pass = 0
const fails = []
function ok(cond, name, detail = '') {
  if (cond) {
    pass += 1
    console.log(`  ✅ ${name}${detail ? `　${detail}` : ''}`)
  } else {
    fails.push(name)
    console.log(`  ❌ ${name}${detail ? `　${detail}` : ''}`)
  }
}
function head(t) { console.log(`\n${t}`) }

let tmp = ''
try {
  const {
    GUIDE_PACKAGE_FILE_NAMES_EN,
    buildGuidePackageEntries,
    guidePackageContents,
  } = await import('../src/shared/guide-package.ts')

  head('① 中文规范包默认值保持不变')
  const zh = buildGuidePackageEntries()
  ok(zh.map((e) => e.name).join('|') === [
    'README.md', '01_整理指令.md', '02_字段契约.md', '03_模板_共享基线.md', '04_模板_分集.md', 'validate.py',
  ].join('|'), '默认仍返回中文文件名')
  ok(!String(zh[0].data).includes('01_organizing_instructions.md'), '中文 README 不引用英文文件名')

  head('② 英文规范包内容与文件名')
  const en = buildGuidePackageEntries('en-US')
  ok(en.length === 6, '英文规范包包含 6 个文件')
  ok(en.map((e) => e.name).join('|') === [
    GUIDE_PACKAGE_FILE_NAMES_EN.readme,
    GUIDE_PACKAGE_FILE_NAMES_EN.instructions,
    GUIDE_PACKAGE_FILE_NAMES_EN.contract,
    GUIDE_PACKAGE_FILE_NAMES_EN.baseline,
    GUIDE_PACKAGE_FILE_NAMES_EN.episode,
    GUIDE_PACKAGE_FILE_NAMES_EN.validator,
  ].join('|'), '英文文件名齐全且顺序正确', en.map((e) => e.name).join(', '))
  const readme = String(en[0].data)
  ok(readme.includes('01_organizing_instructions.md') && readme.includes('02_field_contract.md')
    && readme.includes('03_shared_baseline_template.md') && readme.includes('04_episode_template.md'),
    '英文 README 使用英文文件名')
  ok(!readme.includes('01_整理指令.md') && !readme.includes('02_字段契约.md'), '英文 README 不引用中文文件名')
  ok(readme.includes('v2.3.9') && readme.includes('validate.py'), '英文 README 保留版本与校验命令')
  ok(String(en[1].data).includes('# 01 Organizing Instructions'), '01 英文整理指令标题')
  ok(String(en[2].data).includes('# 02') && String(en[2].data).includes('visual_prompt'), '02 英文字段契约标题与字段')
  ok(String(en[3].data).includes('TMP_PROJECT_001') && String(en[4].data).includes('TMP_EP_001'),
    '03/04 英文模板保留 TMP 结构')
  ok(String(en[5].data).startsWith('#!/usr/bin/env python3'), '英文校验器保留 Python shebang')
  for (const entry of en) {
    const text = String(entry.data)
    ok(/^[\x00-\x7F]*$/.test(text),
      `${entry.name} 为纯英文内容（无中文、CJK 标点或全角字符）`)
  }

  head('③ guide.packageContents 按语言返回')
  const zhInfo = guidePackageContents()
  const enInfo = guidePackageContents('en-US')
  ok(zhInfo[1].name === '01_整理指令.md', '中文清单显示中文文件名')
  ok(enInfo[1].name === '01_organizing_instructions.md', '英文清单显示英文文件名')
  ok(enInfo.some((f) => f.name === 'validate.py'), '英文清单包含 validate.py')

  head('④ 英文校验器可编译并接受英文模板')
  tmp = mkdtempSync(join(tmpdir(), 'xunyi-guide-en-'))
  for (const entry of en) writeFileSync(join(tmp, entry.name), entry.data)
  const compiled = spawnSync('python', ['-m', 'py_compile', join(tmp, 'validate.py')], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  ok(compiled.status === 0, '英文 validate.py 可被 Python 编译', `exit ${compiled.status}`)
  const run = spawnSync('python', [
    join(tmp, 'validate.py'),
    join(tmp, '03_shared_baseline_template.md'),
    join(tmp, '04_episode_template.md'),
  ], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  const stdout = String(run.stdout ?? '')
  ok(run.status === 0 && stdout.includes('0 error(s), 0 warning(s)'),
    '英文校验器接受英文模板（0 错误 / 0 警告）', `exit ${run.status}`)

  head('⑤ 英文校验器关键规则回归')
  const liveBase = String(en[3].data).replace(
    'visual_style: 2D animation; Japanese cel;',
    'visual_style: Live action; Realistic cinematic;',
  )
  const riskNoAckPath = join(tmp, 'risk-no-ack.md')
  writeFileSync(riskNoAckPath, liveBase)
  const riskNoAck = spawnSync('python', [join(tmp, 'validate.py'), riskNoAckPath], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  ok(riskNoAck.status === 0 && String(riskNoAck.stdout).includes('(R-56)'),
    '缺少知情确认的 Live action 项目会触发 R-56 提醒', `exit ${riskNoAck.status}`)
  const riskAckLines = []
  for (const line of liveBase.split('\n')) {
    riskAckLines.push(line)
    if (line.startsWith('notes: Visual direction summary')) {
      riskAckLines.push('Realistic-person risk notice (2026-01-01, User\'s exact words: "Acknowledged.")')
    }
  }
  const riskAckPath = join(tmp, 'risk-acked.md')
  writeFileSync(riskAckPath, riskAckLines.join('\n'))
  const riskAck = spawnSync('python', [join(tmp, 'validate.py'), riskAckPath], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  ok(riskAck.status === 0 && String(riskAck.stdout).includes('0 error(s), 0 warning(s)'),
    'Acknowledged 的原话可满足 R-56 确认记录', `exit ${riskAck.status}`)
  const mergedEpisodePath = join(tmp, 'merged-episode.md')
  writeFileSync(mergedEpisodePath, String(en[4].data).replace(
    'location_description: Office open-plan bay',
    'location_description: Merged',
  ))
  const merged = spawnSync('python', [
    join(tmp, 'validate.py'),
    join(tmp, '03_shared_baseline_template.md'),
    mergedEpisodePath,
  ], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  ok(merged.status === 1 && String(merged.stdout).includes('no scene-merge registration'),
    'Merged 地点缺少合并登记会报 R-57 错误', `exit ${merged.status}`)

  head('⑥ 标点 / 全角符号 / 编码兼容')
  const typographic = (text) => '\uFEFF' + text
    .replace(/^([a-z_][a-z_0-9]*):/gm, '$1 :')
    .replace(/ :/g, ' :\t')
    .replace(/:/g, '：')
    .replace(/'/g, '’')
    .replace(/\|/g, '｜')
    .replace(/\r?\n/g, '\r\n')
  const punctuationBasePath = join(tmp, 'punctuation-baseline.md')
  const punctuationEpisodePath = join(tmp, 'punctuation-episode.md')
  writeFileSync(punctuationBasePath, typographic(String(en[3].data)))
  writeFileSync(punctuationEpisodePath, typographic(String(en[4].data)))
  const punctuationRun = spawnSync('python', [
    join(tmp, 'validate.py'),
    punctuationBasePath,
    punctuationEpisodePath,
  ], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  const punctuationOut = String(punctuationRun.stdout ?? '')
  ok(punctuationRun.status === 0 && punctuationOut.includes('0 error(s), 0 warning(s)'),
    'BOM / CRLF / 全角冒号 / 全角竖线 / 弯引号 / 制表符下仍可校验',
    `exit ${punctuationRun.status}`)
} catch (e) {
  fails.push('未捕获异常')
  console.log(`\n  ❌ 未捕获异常：${e?.stack ?? e}`)
} finally {
  if (tmp) {
    try { rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

console.log(`\n通过 ${pass} / 失败 ${fails.length}`)
if (fails.length > 0) {
  console.log('失败项：')
  for (const name of fails) console.log(`  - ${name}`)
  process.exit(1)
}
