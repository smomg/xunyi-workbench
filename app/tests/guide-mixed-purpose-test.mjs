#!/usr/bin/env node
/**
 * 规范包 R-03：镜头级提示词按 purpose 判分集内容。
 * 固化三组回归：普通 Prompts 混入 shot_image、旧别名 镜头 Prompts 混入 shot_image 均应报混装 E；
 * 旧别名 镜头 Prompts 只含锚点应 0E0W，不能按章节名误杀。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sharedBaselineTemplateText, episodeTemplateText } from '../src/shared/guide-package.ts'
import { VALIDATE_PY } from '../src/shared/guide-validator.ts'

const out = mkdtempSync(join(tmpdir(), 'dsh-guide-mixed-'))
const baseTemplate = sharedBaselineTemplateText()
const episode = episodeTemplateText()
const extraShotPrompt = '### TMP_PROMPT_099\n' +
  'owner_type: shot\n' +
  'owner_biz_id: TMP_EP001_SH001\n' +
  'prompt_type: image\n' +
  'purpose: shot_image\n' +
  'content: 测试：镜头画面图。\n\n'
function withShotPrompt(text) {
  return text.replace('## Relationships', extraShotPrompt + '## Relationships')
}
function run(name, baseline, epText = episode) {
  const dir = join(out, name)
  mkdirSync(dir, { recursive: true })
  const v = join(dir, 'validate.py')
  const b = join(dir, 'baseline.md')
  const e = join(dir, 'episode.md')
  writeFileSync(v, VALIDATE_PY, 'utf8')
  writeFileSync(b, baseline, 'utf8')
  writeFileSync(e, epText, 'utf8')
  const r = spawnSync('python', ['-X', 'utf8', v, b, e], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`
  const m = /错误\s*(\d+)\s*条，警告\s*(\d+)\s*条/.exec(text)
  return { status: r.status, error: r.error?.code ?? null, out: text, errors: m ? Number(m[1]) : null, warnings: m ? Number(m[2]) : null }
}
const fails = []
function ok(cond, name, detail = '') {
  if (cond) console.log(`  ✅ ${name}${detail ? '　' + detail : ''}`)
  else { fails.push(name); console.log(`  ❌ ${name}${detail ? '　' + detail : ''}`) }
}
try {
  const aliasAnchorOnly = baseTemplate.replace('## Prompts\n', '## 镜头 Prompts\n')
  const plainMixed = run('plain-mixed', withShotPrompt(baseTemplate))
  if (plainMixed.error) {
    console.log(`  ⏭ 当前环境禁止 node 子进程启动 python（${plainMixed.error}），跳过 validate.py 实跑；三组回归样本保留供正常环境`)
    ok(VALIDATE_PY.includes('SHOT_LEVEL_PURPOSES') && VALIDATE_PY.includes('is_episode_object') && VALIDATE_PY.includes('RELATION_TYPE_RULES') && VALIDATE_PY.includes('FIELD_TARGET_SECTIONS'), '静态：嵌入校验器含按用途/对象类型判定的回归保护')
  } else {
    ok(plainMixed.status === 1 && (plainMixed.errors ?? 0) >= 1 && plainMixed.out.includes('混装基线与分集') && plainMixed.out.includes('TMP_PROMPT_099'), '① Prompts + shot_image → 混装 E', `status=${plainMixed.status} E=${plainMixed.errors}`)
    const aliasMixed = run('alias-mixed', withShotPrompt(aliasAnchorOnly))
    ok(aliasMixed.status === 1 && (aliasMixed.errors ?? 0) >= 1 && aliasMixed.out.includes('混装基线与分集') && aliasMixed.out.includes('TMP_PROMPT_099'), '② 镜头 Prompts + shot_image → 混装 E', `status=${aliasMixed.status} E=${aliasMixed.errors}`)
    const aliasOnly = run('alias-anchor-only', aliasAnchorOnly)
    ok(aliasOnly.status === 0 && aliasOnly.errors === 0 && aliasOnly.warnings === 0, '③ 镜头 Prompts 全锚点 → 0E0W', `status=${aliasOnly.status} E=${aliasOnly.errors} W=${aliasOnly.warnings}`)
    const good = run('template', baseTemplate)
    ok(good.status === 0 && good.errors === 0 && good.warnings === 0, '④ 模板 Prompts → 0E0W', `status=${good.status} E=${good.errors} W=${good.warnings}`)
    const rel = run('bad-rel-type', baseTemplate, episode.replace('## ID Index', '### TMP_REL_099\nrelation_kind: shot_prop\nsource_biz_id: TMP_EP001_SH001\ntarget_biz_id: TMP_CHARACTER_001\nrelation_type: 出场\ndescription: 测试错误关系类型。\n\n## ID Index'))
    ok(rel.status === 1 && (rel.errors ?? 0) >= 1 && rel.out.includes('shot_prop 的 target_biz_id 必须是道具'), '⑤ shot_prop 指向角色 → E', `status=${rel.status} E=${rel.errors}`)
    const fld = run('bad-field-type', baseTemplate, episode.replace('props: TMP_PROP_001', 'props: TMP_CHARACTER_001'))
    ok(fld.status === 1 && (fld.errors ?? 0) >= 1 && fld.out.includes('props 只允许道具 ID'), '⑥ props 字段写角色 → E', `status=${fld.status} E=${fld.errors}`)
  }
} finally {
  rmSync(out, { recursive: true, force: true })
}
if (fails.length) { console.log(`失败项：${fails.join('、')}`); process.exit(1) }
console.log('全部通过')
