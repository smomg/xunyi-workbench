/**
 * v6 导入检查：照片类道具依赖、asset_reference 目标锚点、R-37 场景嵌入道具。
 * 只读预览，不提交；用于确认 v6 规则已经进入工具，而不是只在 validate.py 里。
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const DATA = join(APP, '.cache', 'v6-rules-data')
const ROOT = join(APP, '.cache', 'v6-rules-project')
const OUT = join(APP, '.cache', 'v6-rules-fixtures')
rmSync(DATA, { recursive: true, force: true })
rmSync(ROOT, { recursive: true, force: true })
rmSync(OUT, { recursive: true, force: true })
mkdirSync(DATA, { recursive: true })
mkdirSync(OUT, { recursive: true })
setAppMeta({ name: 'v6-rules', version: '0', dataDir: DATA })

let pass = 0
let fail = 0
const fails = []
function ok(cond, name, detail) {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? `　${detail}` : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? `　${detail}` : '')) }
}
function json(name, doc) {
  const p = join(OUT, name)
  writeFileSync(p, JSON.stringify(doc, null, 2), 'utf8')
  return p
}
const doc = (over = {}) => ({
  characters: [{ id: 'TMP_CHARACTER_001', name: '角色A' }],
  props: [{ id: 'TMP_PROP_001', name: '旧照片', category: '照片' }],
  ...over,
})

try {
  await appApi.project.create({ root: ROOT, name: 'v6 规则自检' })

  const missing = await appApi.docImport.preview({
    root: ROOT,
    filePath: json('photo-missing.json', doc()),
  })
  ok(missing.summary.error === 1, '照片类道具没有依赖 → error', JSON.stringify(missing.summary))
  ok(missing.items.some((i) => i.issues.some((x) => x.includes('照片类道具必须建 asset_reference'))),
    '照片类道具错误说明引用或「画面内无人物」')

  const noPerson = await appApi.docImport.preview({
    root: ROOT,
    filePath: json('photo-no-person.json', doc({
      props: [{ id: 'TMP_PROP_001', name: '旧照片', category: '照片', notes: '画面内无人物' }],
    })),
  })
  ok(noPerson.summary.error === 0, 'notes 写「画面内无人物」→ 通过', JSON.stringify(noPerson.summary))

  const referenced = await appApi.docImport.preview({
    root: ROOT,
    filePath: json('photo-ref.json', doc({
      asset_references: [{
        relation_kind: 'asset_reference',
        source_biz_id: 'TMP_PROP_001',
        target_biz_id: 'TMP_CHARACTER_001',
        relation_type: 'face',
        description: '照片里是角色A',
      }],
    })),
  })
  ok(referenced.summary.error === 0, '照片类道具建 asset_reference → 通过', JSON.stringify(referenced.summary))
  ok(referenced.issues.some((i) => i.message.includes('目标角色还没有 anchor')),
    '目标角色没有锚点时给出生成顺序警告')

  const r37 = await appApi.docImport.preview({
    root: ROOT,
    filePath: json('scene-prop.json', doc({
      props: [{ id: 'TMP_PROP_001', name: '旧照片', category: '照片', notes: '画面内无人物' }],
      scenes: [{ id: 'TMP_SCENE_001', name: '场景A', fixed_elements: '旧照片、桌子', visual_prompt: '旧照片、桌子' }],
    })),
  })
  ok(r37.summary.error === 0, 'R-37 不新增阻断错误', JSON.stringify(r37.summary))
  ok(r37.issues.some((i) => i.message.includes('场景点名了道具')),
    'R-37 提示场景不要写死道具外观')
} catch (e) {
  fail++
  fails.push('脚本异常')
  console.error(e)
} finally {
  closeAllSessions()
}

console.log(`\n通过 ${pass} / 失败 ${fail}`)
if (fail > 0) {
  console.log('失败项：' + fails.join('；'))
  process.exitCode = 1
} else {
  console.log('✅ PASS —— v6 导入检查（照片依赖 / 目标锚点 / R-37）')
}
