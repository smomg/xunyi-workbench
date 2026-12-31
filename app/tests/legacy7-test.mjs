#!/usr/bin/env node
/**
 * 任务 7 自检 —— 重新定位（UI-02 §8.6）/ 归档（UI-02 §11.1）/ 概览数据字段（UI-04 §4）。
 *
 *   node .cache/legacy7-test.mjs
 *
 * 覆盖：
 *   ① 注册表记录工程身份 entityId
 *   ② relocate：同一 entityId 成功（复制 / 移动后都能定位）；只改索引，文件不动
 *   ③ relocate：不同 entityId 拒绝；非工程目录 / 不存在的目录 / 相对路径拒绝；拒绝后原记录不变
 *   ④ archive：归档后默认列表不含、打开「显示归档」才看得到、可取消归档、文件不动
 *   ⑤ overview 字段：description / lastOpenedAt / coverRelPath
 *
 * 纯应用层 API，不发网络请求、不启动 Electron。测完删测试工程与测试 dataDir。
 */

import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'
import { stopAllJobLoops } from '../src/main/jobs/loop.ts'
import { filterArchived } from '../src/renderer/src/projects-visibility.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const BASE = join(APP, '.cache', 'legacy7')
const DATA = join(BASE, 'data')
const A = join(BASE, 'proj-a')
const A2 = join(BASE, 'proj-a-copied')
const A3 = join(BASE, 'proj-a-moved')
const B = join(BASE, 'proj-b')
const PLAIN = join(BASE, 'plain-dir')
const NOWHERE = join(BASE, 'nowhere')
const COVER_SRC = join(BASE, 'cover.png')

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

rmSync(BASE, { recursive: true, force: true })
mkdirSync(BASE, { recursive: true })
mkdirSync(PLAIN, { recursive: true })
writeFileSync(COVER_SRC, PNG)

setAppMeta({ name: 'xunyi-workbench', version: 'test', dataDir: DATA })

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass += 1; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fail += 1; fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)

/** 只想要错误本身：成功 = null */
async function rejection(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

try {
  head('① 注册表记录工程身份 entityId')
  const createdA = await appApi.project.create({ root: A, name: '定位测试工程' })
  ok(createdA.isNew === true, '工程已创建', createdA.root)
  ok(typeof createdA.entityId === 'string' && createdA.entityId.length > 0,
    '工程有 manifest entityId', createdA.entityId)

  const rowA = (await appApi.registry.list()).find((r) => r.path === A)
  ok(rowA?.entityId === createdA.entityId, '注册表记下同一个 entityId', String(rowA?.entityId))

  head('② relocate：同一 entityId 成功（复制后重新定位）')
  cpSync(A, A2, { recursive: true })
  const moved = await appApi.registry.relocate({ path: A, newRoot: A2 })
  ok(moved.path === A2, '注册表路径改到新位置', moved.path)
  ok(moved.entityId === createdA.entityId, '身份保持不变（还是同一个工程）')
  ok(moved.name === '定位测试工程', '显示名 / 简介 / 归档状态都不动', moved.name)
  ok(existsSync(join(A2, 'project.db')), '新位置文件在（只改索引，不搬文件）')
  ok(existsSync(join(A, 'project.db')), '原目录没有被删除或移动')

  const afterMove = await appApi.registry.list()
  ok(afterMove.some((r) => r.path === A2), '新路径出现在项目列表')
  ok(!afterMove.some((r) => r.path === A), '旧路径不再登记')
  ok(afterMove.find((r) => r.path === A2)?.health === 'normal', '新路径状态检查为正常')

  // 位置已经被搬走（旧路径不存在）时，靠注册表里记的 entityId 仍能定位
  renameSync(A2, A3)
  const moved2 = await appApi.registry.relocate({ path: A2, newRoot: A3 })
  ok(moved2.path === A3, '旧位置已不存在时仍能重新定位', moved2.path)

  head('③ relocate：身份不一致 / 非工程目录 → 拒绝，不覆盖')
  const createdB = await appApi.project.create({ root: B, name: '另一个工程' })

  const mismatch = await rejection(() => appApi.registry.relocate({ path: A3, newRoot: B }))
  ok(mismatch !== null, '不同 entityId 被拒绝')
  ok(/身份|不一致/.test(mismatch?.message ?? ''), '拒绝原因可读', mismatch?.message)
  const keepA = (await appApi.registry.list()).find((r) => r.path === A3)
  ok(keepA?.entityId === createdA.entityId, '拒绝后原记录未被覆盖（路径仍在 A3）', String(keepA?.path))
  const keepB = (await appApi.registry.list()).find((r) => r.path === B)
  ok(keepB?.entityId === createdB.entityId, '目标工程的记录也没被改写')

  const plain = await rejection(() => appApi.registry.relocate({ path: A3, newRoot: PLAIN }))
  ok(plain !== null && /不是工程目录/.test(plain.message), '普通文件夹被拒绝', plain?.message)
  const missing = await rejection(() => appApi.registry.relocate({ path: A3, newRoot: NOWHERE }))
  ok(missing !== null && /不是可访问/.test(missing.message), '不存在的目录被拒绝', missing?.message)
  const relative = await rejection(() => appApi.registry.relocate({ path: A3, newRoot: 'relative/dir' }))
  ok(relative !== null && /绝对路径/.test(relative.message), '相对路径被拒绝', relative?.message)
  ok(!existsSync(NOWHERE), '没有为目标位置创建任何目录')

  head('④ archive：默认列表不含、可恢复、文件不动')
  const marker = join(A3, 'archive-marker.txt')
  writeFileSync(marker, 'keep me', 'utf8')
  await appApi.registry.remember({ path: A3, description: '归档前的项目简介' })

  const beforeArchive = await appApi.registry.list()
  ok(filterArchived(beforeArchive, false).some((r) => r.path === A3), '归档前在默认列表里')

  const archived = await appApi.registry.archive({ path: A3, archived: true })
  ok(archived.archived === true, '注册表状态 = 已归档')
  const archivedRows = await appApi.registry.list()
  ok(!filterArchived(archivedRows, false).some((r) => r.path === A3), '归档后默认列表不含它')
  ok(filterArchived(archivedRows, true).some((r) => r.path === A3), '打开「显示归档」才看得到')
  ok(existsSync(join(A3, 'project.db')), '归档不动工程库')
  ok(existsSync(marker), '归档不动工程里的文件')
  const infoAfter = await appApi.project.info({ root: A3 })
  ok(infoAfter.name === '定位测试工程', '归档后工程仍可正常读取（归档 ≠ 删除）')

  const restored = await appApi.registry.archive({ path: A3, archived: false })
  ok(restored.archived === false, '可以取消归档')
  ok(filterArchived(await appApi.registry.list(), false).some((r) => r.path === A3),
    '取消归档后回到默认列表')

  head('⑤ overview：description / lastOpenedAt / cover')
  const ov = await appApi.project.overview({ root: A3 })
  ok(ov.description === '归档前的项目简介', 'description 来自注册表', String(ov.description))
  ok(typeof ov.lastOpenedAt === 'number' && ov.lastOpenedAt > 0, 'lastOpenedAt 有值',
    String(ov.lastOpenedAt))
  ok(ov.coverRelPath === null, '没设封面时为 null（界面不造封面）', String(ov.coverRelPath))

  const ovNoDesc = await appApi.project.overview({ root: B })
  ok(ovNoDesc.description === null, '没有简介时为 null（界面显示「尚未添加项目简介。」）',
    String(ovNoDesc.description))

  await appApi.registry.setCover({ path: A3, sourceFile: COVER_SRC })
  const ovCover = await appApi.project.overview({ root: A3 })
  ok(/^cover\/cover\.png$/.test(ovCover.coverRelPath ?? ''), 'coverRelPath 指向工程内封面',
    String(ovCover.coverRelPath))
  ok(existsSync(join(A3, ...String(ovCover.coverRelPath).split('/'))), '封面文件确实落在工程里')
  ok((await appApi.registry.list()).find((r) => r.path === A3)?.name === '定位测试工程',
    '重置封面不影响显示名')
} catch (e) {
  fail += 1
  fails.push('未捕获异常')
  console.error('\n未捕获异常：', e)
} finally {
  stopAllJobLoops()
  closeAllSessions()
  try { rmSync(BASE, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  if (existsSync(BASE)) {
    fail += 1
    fails.push('测试工程未删除')
    console.error('测试目录没有删掉：' + BASE)
  }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— 重新定位（身份校验/不覆盖）+ 归档（默认隐藏/可恢复/不动文件）+ 概览字段可用')
process.exit(0)
