#!/usr/bin/env node
/**
 * 任务 5a 自检 —— 批量重试 + 概览待处理事项。
 *
 *   node .cache/legacy5a-test.mjs
 *
 * 覆盖：
 *   ① 3 个 failed（1 个输入失效）→ retryBatch 重试 2、跳过 1 并给原因
 *   ② 非 failed 不被重试（skipped）；不存在的任务号 skipped
 *   ③ overview.pendingItems 优先级（项目异常 > 任务失败 > 资料校验 > 等待审核 > 普通提醒）
 *      与最多 5 条
 *   ④ 空项目 pendingItems 为空
 *
 * 纯逻辑 + mock 服务商，不发网络请求、不启动 Electron。测完删测试工程。
 */

import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appApi, closeAllSessions, sessionDb } from '../src/main/api/index.ts'
import { setAppMeta } from '../src/main/app-meta.ts'
import { stopAllJobLoops } from '../src/main/jobs/loop.ts'
import { createJob, getJobRow, updateJob } from '../src/main/jobs/store.ts'

const APP = fileURLToPath(new URL('..', import.meta.url))
const ROOT = join(APP, '.tmp-5a')
const REVIEW = join(APP, '.tmp-5a-review')
const EMPTY = join(APP, '.tmp-5a-empty')
const DATA = join(APP, '.tmp-5a-data')

setAppMeta({ name: 'xunyi-workbench', version: 'test', dataDir: DATA })
for (const d of [ROOT, REVIEW, EMPTY, DATA]) rmSync(d, { recursive: true, force: true })

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log('  ✅ ' + name + (detail ? '　' + detail : '')) }
  else { fail++; fails.push(name); console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}
const head = (t) => console.log('\n' + t)

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

function makeFailedJob(db, { kind, modelId, shotBizId = null, request = {}, finishedAt }) {
  const row = createJob(db, { kind, providerId: 'mock', modelId, shotBizId, request })
  updateJob(db, row.id, { status: 'submitting' })
  return updateJob(db, row.id, {
    status: 'failed',
    finishedAt,
    errorType: 'mock',
    errorMessage: '假失败（自检）',
  })
}

function insertMediaFile(db, { bizId, relPath, createdAt, bytes = PNG }) {
  db.prepare(
    `INSERT INTO doc_media_file(biz_id, rel_path, file_name, mime, size, sha256, source_type, created_at)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run(
    bizId,
    relPath,
    relPath.split('/').pop(),
    'image/png',
    bytes.length,
    createHash('sha256').update(bytes).digest('hex'),
    'generated',
    createdAt,
  )
}

function insertVersion(db, {
  bizId, fileBizId, assetType, assetBizId, mediaKind, reviewStatus, createdAt,
  versionNo = 1,
}) {
  db.prepare(
    `INSERT INTO doc_media_version(
       biz_id, media_file_biz_id, asset_type, asset_biz_id,
       media_kind, view_kind, review_status, is_default, version_no, created_at
     ) VALUES(?,?,?,?,?,'',?,0,?,?)`,
  ).run(bizId, fileBizId, assetType, assetBizId, mediaKind, reviewStatus, versionNo, createdAt)
}

try {
  head('① 准备：工程 + 3 个 failed 任务（1 个输入失效）')
  await appApi.project.create({ root: ROOT, name: '5a 自检' })
  const db = sessionDb(ROOT)

  const now = Date.now()
  const jobA = makeFailedJob(db, {
    kind: 'image', modelId: 'mock-image-1', finishedAt: now - 1000,
  })
  const jobB = makeFailedJob(db, {
    kind: 'image', modelId: 'mock-image-1', finishedAt: now - 2000,
  })
  // 输入失效：视频任务引用的镜头图片版本已不存在
  const jobC = makeFailedJob(db, {
    kind: 'video', modelId: 'mock-video-1',
    request: { inputMediaVersionBizId: 'MV_MISSING' },
    finishedAt: now - 3000,
  })
  ok(
    [jobA, jobB, jobC].every((j) => getJobRow(db, j.bizId).status === 'failed'),
    '3 个任务都是 failed',
    [jobA, jobB, jobC].map((j) => j.bizId).join(','),
  )
  const jobCountBefore = db.prepare('SELECT COUNT(*) AS n FROM doc_job').get().n

  head('② retryBatch：重试 2、跳过 1 并给原因')
  const batch = await appApi.taskCenter.retryBatch({
    projectPath: ROOT,
    jobBizIds: [jobA.bizId, jobB.bizId, jobC.bizId],
  })
  ok(batch.retried.length === 2, '重试 2 条', String(batch.retried.length))
  ok(batch.skipped.length === 1, '跳过 1 条', String(batch.skipped.length))
  ok(batch.skipped[0]?.jobBizId === jobC.bizId, '跳过的是输入失效的那条', batch.skipped[0]?.jobBizId)
  ok(/输入|版本/.test(batch.skipped[0]?.reason ?? ''), '跳过原因可读', batch.skipped[0]?.reason)
  ok(
    batch.retried.map((r) => r.jobBizId).sort().join(',') === [jobA.bizId, jobB.bizId].sort().join(','),
    '重试的就是另外两条',
    batch.retried.map((r) => r.jobBizId).join(','),
  )
  ok(
    batch.retried.every((r) => r.newJobBizId && r.newJobBizId !== r.jobBizId),
    '每条都建了新任务号',
    batch.retried.map((r) => r.newJobBizId).join(','),
  )
  ok(
    new Set(batch.retried.map((r) => r.newJobBizId)).size === 2,
    '两个新任务号互不相同',
  )
  ok(
    batch.retried.every((r) => getJobRow(db, r.newJobBizId).request?.retriedFrom === r.jobBizId),
    '新任务记住来源（retriedFrom）',
  )
  ok(getJobRow(db, jobA.bizId).status === 'failed' && getJobRow(db, jobB.bizId).status === 'failed',
    '原任务保持 failed 不动')
  ok(
    db.prepare('SELECT COUNT(*) AS n FROM doc_job').get().n === jobCountBefore + 2,
    '只新增 2 条任务记录（失效那条没建）',
    String(db.prepare('SELECT COUNT(*) AS n FROM doc_job').get().n),
  )

  head('③ 非 failed / 不存在的任务不被重试')
  const jobD = createJob(db, {
    kind: 'image', providerId: 'mock', modelId: 'mock-image-1',
  })
  updateJob(db, jobD.id, { status: 'submitting' })
  updateJob(db, jobD.id, { status: 'succeeded', finishedAt: Date.now() })
  const before2 = db.prepare('SELECT COUNT(*) AS n FROM doc_job').get().n
  const skipped = await appApi.taskCenter.retryBatch({
    projectPath: ROOT,
    jobBizIds: [jobD.bizId, 'JOB_NOT_EXIST'],
  })
  ok(skipped.retried.length === 0, 'success 的任务没被重试', String(skipped.retried.length))
  ok(skipped.skipped.length === 2, '两条都进 skipped', String(skipped.skipped.length))
  ok(/不是失败/.test(skipped.skipped[0]?.reason ?? ''), '非 failed 的原因', skipped.skipped[0]?.reason)
  ok(/不存在|不可访问/.test(skipped.skipped[1]?.reason ?? ''), '不存在的任务号有原因', skipped.skipped[1]?.reason)
  ok(db.prepare('SELECT COUNT(*) AS n FROM doc_job').get().n === before2, '没多建任务')

  head('④ overview.pendingItems：优先级 + 最多 5 条')
  // 项目数据异常：库里有登记、磁盘上找不到的素材文件
  insertMediaFile(db, {
    bizId: 'MF_5A_MISSING',
    relPath: '02_资产/角色/C01-缺失.png',
    createdAt: now - 5000,
    // 迁移 48 起 sha256 全库唯一：不同文件必须不同内容，否则会被判为同一身份
    bytes: Buffer.concat([PNG, Buffer.from('-missing')]),
  })
  // 等待审核：一个资产图片候选 + 一个镜头视频待审核（文件真实存在，不算异常）
  const relOk = '02_资产/角色/C01-存在.png'
  mkdirSync(join(ROOT, '02_资产', '角色'), { recursive: true })
  writeFileSync(join(ROOT, ...relOk.split('/')), PNG)
  insertMediaFile(db, { bizId: 'MF_5A_OK', relPath: relOk, createdAt: now - 6000 })
  insertVersion(db, {
    bizId: 'MV_5A_CHAR', fileBizId: 'MF_5A_OK', assetType: 'character', assetBizId: 'CHAR_5A',
    mediaKind: 'image', reviewStatus: 'candidate', createdAt: now - 200,
  })
  insertVersion(db, {
    bizId: 'MV_5A_SHOT', fileBizId: 'MF_5A_OK', assetType: 'shot', assetBizId: 'SH_5A',
    mediaKind: 'video', reviewStatus: 'pending_review', createdAt: now - 100,
  })
  // 资料校验问题 3 条（pending）
  for (let i = 0; i < 3; i += 1) {
    db.prepare(
      `INSERT INTO doc_issue(biz_id, object_type, object_biz_id, issue_type, description, status, created_at, updated_at)
       VALUES(?,?,?,?,?, 'pending', ?, ?)`,
    ).run(`ISSUE_5A_${i}`, 'doc_character', 'CHAR_5A', 'missing', `资料校验问题 ${i}`, now - 100 - i * 10, now)
  }

  const ov = await appApi.project.overview({ root: ROOT })
  const items = ov.pendingItems
  const kinds = items.map((i) => i.kind)
  ok(Array.isArray(items) && items.length === 5, '最多 5 条（候选 9 条）', String(items.length))
  ok(items[0]?.kind === 'project', '第 1 条是项目数据异常', `${items[0]?.kind}/${items[0]?.title}`)
  ok(items[0]?.action === 'recheck', '项目数据异常的操作入口 = recheck', items[0]?.action)
  ok(/缺失/.test(items[0]?.detail ?? ''), '带缺失文件路径', items[0]?.detail)
  ok(
    kinds.join(',') === 'project,job,job,job,doc_issue',
    '优先级顺序：项目异常 > 任务失败 > 资料校验',
    kinds.join(','),
  )
  const prio = { project: 1, job: 2, doc_issue: 3, review: 4, reminder: 5 }
  ok(
    items.every((item, i) => i === 0 || prio[items[i - 1].kind] <= prio[item.kind]),
    '优先级单调不降',
  )
  ok(
    [jobA, jobB, jobC].every((j, i) => (items[i + 1]?.detail ?? '').includes(j.bizId)),
    '同优先级内按发生时间倒序（新→旧）',
    items.slice(1, 4).map((i) => i.detail.slice(0, 12)).join(' | '),
  )
  ok((items[4]?.detail ?? '').includes('资料校验问题 0'), '第 5 条是最新的资料校验问题', items[4]?.detail)
  ok(items.every((i) => i.kind !== 'reminder'), '没有虚构的「普通提醒」')

  head('⑤ 等待审核的 kind / 操作入口')
  await appApi.project.create({ root: REVIEW, name: '审核映射' })
  const dbR = sessionDb(REVIEW)
  const relR = '02_资产/角色/C01-审核.png'
  mkdirSync(join(REVIEW, '02_资产', '角色'), { recursive: true })
  writeFileSync(join(REVIEW, ...relR.split('/')), PNG)
  insertMediaFile(dbR, { bizId: 'MF_R', relPath: relR, createdAt: now - 2000 })
  insertVersion(dbR, {
    bizId: 'MV_R_CHAR', fileBizId: 'MF_R', assetType: 'character', assetBizId: 'CHAR_R',
    mediaKind: 'image', reviewStatus: 'candidate', createdAt: now - 200,
  })
  insertVersion(dbR, {
    bizId: 'MV_R_SHOT', fileBizId: 'MF_R', assetType: 'shot', assetBizId: 'SH_R',
    mediaKind: 'video', reviewStatus: 'pending_review', createdAt: now - 100,
  })
  const ovR = await appApi.project.overview({ root: REVIEW })
  const reviewItems = ovR.pendingItems
  ok(reviewItems.length === 2 && reviewItems.every((i) => i.kind === 'review'), '两条都来自等待审核',
    reviewItems.map((i) => i.kind).join(','))
  ok(reviewItems[0]?.action === 'shots', '镜头级结果去分镜工作台', reviewItems[0]?.action)
  ok(reviewItems[1]?.action === 'assets', '资产级结果去资产工作台', reviewItems[1]?.action)

  head('⑥ 空项目：pendingItems 为空')
  await appApi.project.create({ root: EMPTY, name: '空工程' })
  const ovEmpty = await appApi.project.overview({ root: EMPTY })
  ok(Array.isArray(ovEmpty.pendingItems) && ovEmpty.pendingItems.length === 0, '空项目没有待处理事项',
    String(ovEmpty.pendingItems.length))
  ok(ovEmpty.stats.materials === 0 && ovEmpty.stats.shots === 0, '统计也确实为 0')
} finally {
  stopAllJobLoops()
  closeAllSessions()
  for (const d of [ROOT, REVIEW, EMPTY, DATA]) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) { console.log('失败项：' + fails.join('、')); process.exit(1) }
console.log('✅ PASS —— 批量重试（重试/跳过原因）+ 概览待处理事项（优先级/最多 5 条/空态）可用')
process.exit(0)
