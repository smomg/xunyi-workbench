#!/usr/bin/env node
/**
 * 任务中心快照缓存（task-snapshot.ts）回归（只测纯函数，不启动 Electron）：
 *   - 同一轮批量写入多个项目只写一次，仍存成同一份 app_state JSON（version / 结构不变）
 *   - 内容未变（只差 cachedAt / updatedAt 时间戳）不重写
 *   - 内容变化才重写；未传的项目快照保留
 *   - 单个 writeProjectSnapshot 接口仍可用
 *   - 超过 MAX_PROJECTS 时按 updatedAt 淘汰最旧的
 */
import {
  MAX_PROJECTS,
  TASK_SNAPSHOT_KEY,
  readSnapshotFile,
  writeProjectSnapshot,
  writeProjectSnapshots,
} from '../src/main/workbench/task-snapshot.ts'

let pass = 0
const fails = []
function ok(cond, name, detail = '') {
  if (cond) {
    pass += 1
    console.log(`  ✅ ${name}${detail ? '　' + detail : ''}`)
  } else {
    fails.push(name)
    console.log(`  ❌ ${name}${detail ? '　' + detail : ''}`)
  }
}
const head = (t) => console.log(`\n${t}`)

let value = null
let sets = 0
const store = {
  get(k) { return k === TASK_SNAPSHOT_KEY ? value : null },
  set(k, v) { sets += 1; if (k === TASK_SNAPSHOT_KEY) value = v },
}
const job = (bizId, status = 'succeeded', cachedAt = 0) => ({
  row: { jobBizId: bizId, status },
  request: { prompt: 'p' },
  results: [],
  errorType: null,
  errorMessage: null,
  retryable: false,
  updatedAt: 100,
  cachedAt,
})
const draft = (path, name, jobs, now) => ({ path, name, jobs, now })

head('A 批量写入：一份 JSON 存多个项目')
writeProjectSnapshots(store, [
  draft('C:/p/a', 'A', [job('J1', undefined, 111)], 1000),
  draft('c:/p/B', 'B', [job('J2', 'failed', 111)], 2000),
])
const file = readSnapshotFile(store)
ok(sets === 1, '两个项目同一轮只写一次（set 调用 1 次）', `set=${sets}`)
ok(file.version === 1 && Object.keys(file.projects).length === 2,
  '快照结构与版本不变（version 1，两个项目键）', 'keys=' + Object.keys(file.projects).join(','))
const ka = file.projects['c:/p/a']
const kb = file.projects['c:/p/b']
ok(ka && kb, 'Windows 路径键小写归一化', Object.keys(file.projects).join(','))
ok(ka?.jobs.length === 1 && ka.jobs[0].row.jobBizId === 'J1' && ka.updatedAt === 1000,
  '项目 A 内容与 updatedAt 正确')
ok(kb?.jobs[0].row.status === 'failed' && kb.updatedAt === 2000, '项目 B 内容正确')

head('B 内容未变（只差时间戳）不重写')
const beforeSets = sets
const beforeRaw = value
writeProjectSnapshots(store, [
  draft('C:/p/a', 'A', [job('J1', undefined, 999999)], 999999),
  draft('c:/p/B', 'B', [job('J2', 'failed', 999999)], 888888),
])
ok(sets === beforeSets && value === beforeRaw, '只改 cachedAt / updatedAt 不重写整份快照', `set=${sets}`)
const file2 = readSnapshotFile(store)
ok(file2.projects['c:/p/a'].updatedAt === 1000 && file2.projects['c:/p/a'].jobs[0].cachedAt === 111,
  '保留上次的时间戳')

head('C 内容变化才重写')
writeProjectSnapshots(store, [draft('C:/p/a', 'A', [job('J1', 'failed', 999)], 3000)])
ok(sets === beforeSets + 1, '任务状态变化 → 重写一次', `set=${sets}`)
const file3 = readSnapshotFile(store)
ok(file3.projects['c:/p/a'].jobs[0].row.status === 'failed' && file3.projects['c:/p/a'].updatedAt === 3000,
  '新内容已写入')
ok(file3.projects['c:/p/b']?.jobs[0].row.jobBizId === 'J2', '未传的项目快照保留（跨项目缓存不丢）')

head('D 单个 writeProjectSnapshot 兼容')
const beforeD = sets
writeProjectSnapshot(store, { path: 'c:/p/C', name: 'C', jobs: [job('J3')], now: 4000 })
ok(sets === beforeD + 1, '单项目写入仍可用')
ok(Object.keys(readSnapshotFile(store).projects).length === 3, '第三个项目已加入')

head('E 超过 MAX_PROJECTS 按 updatedAt 淘汰最旧')
value = null
sets = 0
const many = Array.from({ length: MAX_PROJECTS + 1 }, (_, i) => (
  draft(`c:/p/many-${String(i).padStart(2, '0')}`, `M${i}`, [job('JM' + i)], 5000 + i)
))
writeProjectSnapshots(store, many)
const ev = readSnapshotFile(store)
ok(Object.keys(ev.projects).length === MAX_PROJECTS,
  `保留 ${MAX_PROJECTS} 个项目`, 'count=' + Object.keys(ev.projects).length)
ok(!ev.projects['c:/p/many-00'] && Boolean(ev.projects['c:/p/many-60']),
  '淘汰 updatedAt 最早的、保留最新的')

console.log('')
console.log(`通过 ${pass} / 失败 ${fails.length}`)
if (fails.length > 0) {
  console.log('失败项：' + fails.join('；'))
  process.exit(1)
}
