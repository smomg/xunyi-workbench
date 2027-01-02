#!/usr/bin/env node
/**
 * UI-13 / UI-14 设置体系验收（1–8）。
 *
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON .cache/ui13-14-test.mjs
 *
 * 直接调应用层 appApi，不走 IPC、不开窗口。所有临时数据只落在工作区 `.cache/`：
 *   ui13-14-data-* / ui13-14-docs-* / ui13-14-proj-* / ui13-14-backups-* …
 * 结束（无论成败）关闭工程会话、关本地假服务、删除测试工程与临时备份。
 *
 * 覆盖：
 *   1) 服务商 CRUD；Key 只进凭据库（providers.json 无明文）
 *   2) 测试连接：成功 / 失败 / 超时分类
 *   3) 模型能力读写；按能力判断不按名称
 *   4) 默认模型设置与读取
 *   5) 项目位置设置只影响新建
 *   6) 项目库备份可恢复；恢复前校验失败不覆盖
 *   7) 缓存统计 / 清理；日志目录存在
 *   8) 获取模型列表（适配器支持 / 不支持）；删除前运行中任务检查
 */

import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const CACHE = join(process.cwd(), '.cache')
const DATA = join(CACHE, `ui13-14-data-${STAMP}`)
const DOCS = join(CACHE, `ui13-14-docs-${STAMP}`)
const PROJECT = join(CACHE, `ui13-14-proj-${STAMP}`)
const PROJECT2 = join(CACHE, `ui13-14-proj2-${STAMP}`)
const NEW_DEFAULT = join(CACHE, `ui13-14-newdir-${STAMP}`)
const OTHER_DEFAULT = join(CACHE, `ui13-14-otherdir-${STAMP}`)
const BACKUPS = join(CACHE, `ui13-14-backups-${STAMP}`)
const RESTORED = join(CACHE, `ui13-14-restored-${STAMP}`)
const FAIL_TARGET = join(CACHE, `ui13-14-fail-target-${STAMP}`)
const DIAG = join(CACHE, `ui13-14-diag-${STAMP}.zip`)

const SECRET = 'sk-ui13-14-SECRET-9f7c2a1b'
const SECRET2 = 'sk-ui13-14-ROTATED-2c8e4d'

let pass = 0
let fail = 0
const fails = []
const ok = (cond, name, detail) => {
  if (cond) {
    pass += 1
    console.log('  ✅ ' + name + (detail === undefined ? '' : '　' + detail))
  } else {
    fail += 1
    fails.push(name)
    console.log('  ❌ ' + name + (detail === undefined ? '' : '　' + detail))
  }
}
const head = (t) => console.log('\n' + t)

function hash(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function walkFiles(root) {
  const out = []
  if (!existsSync(root)) return out
  const stack = [root]
  while (stack.length > 0) {
    const cur = stack.pop()
    for (const name of readdirSync(cur)) {
      const full = join(cur, name)
      const st = statSync(full)
      if (st.isDirectory()) stack.push(full)
      else if (st.isFile()) out.push(full)
    }
  }
  return out
}

function json(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

async function errorOf(fn) {
  try {
    await fn()
    return null
  } catch (e) {
    return e
  }
}

for (const d of [DATA, DOCS, PROJECT, PROJECT2, NEW_DEFAULT, OTHER_DEFAULT, BACKUPS, RESTORED, FAIL_TARGET]) {
  rmSync(d, { recursive: true, force: true })
}
mkdirSync(DATA, { recursive: true })
mkdirSync(DOCS, { recursive: true })
mkdirSync(NEW_DEFAULT, { recursive: true })
mkdirSync(OTHER_DEFAULT, { recursive: true })
mkdirSync(BACKUPS, { recursive: true })

const { setAppMeta } = await import('../src/main/app-meta.ts')
setAppMeta({ name: 'ui13-14-test', version: '1.2.3-test', dataDir: DATA, documentsDir: DOCS })

const { appApi, closeAllSessions } = await import('../src/main/api/index.ts')
const { getProviderConfig } = await import('../src/main/providers/config.ts')
const { getSecretStore, resetSecretStore } = await import('../src/main/secrets/store.ts')
const { isDpapiAvailable, setDpapiBackendForTest } = await import('../src/main/secrets/dpapi.ts')
const { logInfo } = await import('../src/main/settings/log.ts')
const { registerProvider } = await import('../src/main/providers/registry.ts')

// 受限沙箱里 Node 无法用 pipe 启动 PowerShell，DPAPI 探测会失败。
// 真实可用时走 DPAPI；不可用时注入可逆测试后端，验证「Key 只进凭据库」这条链路。
const REAL_DPAPI = await isDpapiAvailable()
if (!REAL_DPAPI) {
  setDpapiBackendForTest({
    async protect(plain) { return 'test-cipher:' + Buffer.from(plain, 'utf8').toString('base64') },
    async unprotect(cipher) {
      if (!String(cipher).startsWith('test-cipher:')) throw new Error('bad test cipher')
      return Buffer.from(String(cipher).slice('test-cipher:'.length), 'base64').toString('utf8')
    },
  })
  console.log('  ⚠ 当前环境 DPAPI 不可用（沙箱禁止 spawn PowerShell），凭据链路使用可逆测试后端')
} else {
  console.log('  ✔ DPAPI 可用（Windows 当前用户）')
}

// ---- 本地假服务商：/ok 成功、/bad 401、/slow 超时、/models 返回模型列表 ----
const server = createServer((req, res) => {
  const url = String(req.url ?? '')
  const send = (code, body) => {
    try {
      if (res.writableEnded || res.destroyed) return
      res.writeHead(code, { 'content-type': 'application/json' })
      res.end(body)
    } catch {
      // 客户端已断开（超时后）—— 忽略
    }
  }
  if (url.startsWith('/models/')) {
    return send(200, JSON.stringify({
      data: [
        { id: 'remote-img-a', name: '远程图片模型 A' },
        { id: 'remote-img-b' },
      ],
    }))
  }
  if (url.startsWith('/metadata/')) {
    return send(200, JSON.stringify({
      data: [
        {
          id: 'meta-img',
          name: '元数据图片模型',
          output_modalities: ['image'],
          capabilities: {
            textToImage: true,
            image_to_image: true,
            aspect_ratios: ['1:1', '16:9'],
            sizes: ['1024x1024', '1280x720'],
          },
        },
        {
          id: 'meta-video',
          name: '元数据视频模型',
          kind: 'video',
          capabilities: {
            text_to_video: true,
            image_to_video: true,
            durations: [5, 10],
            resolutions: ['720p', '1080p'],
            aspect_ratios: ['16:9', '9:16'],
          },
        },
      ],
    }))
  }
  if (url.startsWith('/ok/')) return send(200, JSON.stringify({ data: [] }))
  if (url.startsWith('/bad/')) return send(401, JSON.stringify({ error: { message: 'invalid api key' } }))
  if (url.startsWith('/slow/')) {
    setTimeout(() => send(200, JSON.stringify({ data: [] })), 1500)
    return undefined
  }
  return send(404, JSON.stringify({ error: 'not found' }))
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const PORT = server.address().port
const base = (prefix) => `http://127.0.0.1:${PORT}/${prefix}/v1`

try {
  head('① 服务商 CRUD 与 Key 只进凭据库')

  // 先验 v1 单 provider 结构自动迁移（旧 providers.json → v2 内存视图）
  writeFileSync(join(DATA, 'providers.json'), JSON.stringify({
    'openai-image': { baseUrl: base('ok'), model: 'legacy-model', imageSize: '512x512' },
  }, null, 2), 'utf8')
  const migrated = await appApi.providers.list()
  ok(migrated.length === 1 && migrated[0].id === 'openai-image', 'v1 单 provider 自动迁移', migrated[0]?.id)
  ok(migrated[0]?.modelCount === 1, '迁移出 1 个模型', String(migrated[0]?.modelCount))
  const legacyCfg = getProviderConfig('openai-image')
  ok(legacyCfg?.model === 'legacy-model' && legacyCfg?.imageSize === '512x512',
    '适配器旧形状读得到', `${legacyCfg?.model}/${legacyCfg?.imageSize}`)
  await appApi.providers.remove({ providerId: 'openai-image', force: true })

  const p1 = await appApi.providers.create({
    name: '本地模拟服务商',
    type: 'openai-compatible',
    baseUrl: base('ok'),
    authType: 'bearer',
    apiKey: SECRET,
    timeoutMs: 5000,
  })
  ok(p1.name === '本地模拟服务商' && p1.type === 'openai-compatible', '新增服务商', p1.id)
  ok(p1.hasApiKey === true && p1.credentialStatus === 'configured', '凭据状态=已配置')
  ok(p1.apiKeyMasked === '••••••••', '界面只拿到掩码', p1.apiKeyMasked)

  const providerFile = join(DATA, 'providers.json')
  const providerText = readFileSync(providerFile, 'utf8')
  const providerJson = JSON.parse(providerText)
  ok(!providerText.includes(SECRET), 'providers.json 无 Key 明文')
  ok(!JSON.stringify(providerJson).includes('"apiKey"'), 'providers.json 无 apiKey 字段')
  ok(JSON.stringify(providerJson).includes('credentialRef'), '只保存凭据引用')
  ok(getSecretStore().has(p1.credentialRef), 'SecretStore 里有一条凭据', p1.credentialRef)
  const secretsText = readFileSync(join(DATA, 'secrets.json'), 'utf8')
  ok(!secretsText.includes(SECRET), '凭据库文件里没有 Key 明文')
  ok(secretsText.includes(p1.credentialRef), '凭据库按引用保存', p1.credentialRef)

  const updated = await appApi.providers.update({
    providerId: p1.id,
    patch: {
      name: '本地模拟服务商（改）',
      type: 'openai-compatible',
      baseUrl: base('ok'),
      authType: 'bearer',
      apiKey: SECRET2,
      timeoutMs: 4000,
    },
  })
  ok(updated.name === '本地模拟服务商（改）' && updated.timeoutMs === 4000, '编辑服务商')
  ok(!readFileSync(providerFile, 'utf8').includes(SECRET2), '换 Key 后仍无明文')
  const secretRows = await appApi.secrets.list()
  ok(secretRows.some((r) => r.ref === p1.credentialRef), '凭据库记录仍在（只写新值）')

  const pTmp = await appApi.providers.create({
    name: '待删除服务商',
    type: 'openai-compatible',
    baseUrl: base('ok'),
    authType: 'none',
  })
  const removed = await appApi.providers.remove({ providerId: pTmp.id })
  ok(removed.removed === true, '删除服务商')
  ok(!(await appApi.providers.list()).some((p) => p.id === pTmp.id), '列表里已不存在')

  head('② 测试连接：成功 / 失败 / 超时')
  const good = await appApi.providers.testConnection({ providerId: p1.id })
  ok(good.ok === true && good.category === 'ok', '成功分类', `${good.category} ${good.latencyMs}ms`)
  ok(good.latencyMs >= 0 && good.message.includes('200'), '耗时与原因可读', good.message)
  const pAfterTest = (await appApi.providers.list()).find((p) => p.id === p1.id)
  ok(pAfterTest?.lastTest?.ok === true, '最近测试结果已持久化')
  ok(pAfterTest?.status === 'connected', '服务商状态→连接正常', pAfterTest?.status)

  const pBad = await appApi.providers.create({
    name: '拒绝认证的服务商',
    type: 'openai-compatible',
    baseUrl: base('bad'),
    authType: 'bearer',
    apiKey: SECRET,
  })
  const bad = await appApi.providers.testConnection({ providerId: pBad.id })
  ok(bad.ok === false && bad.category === 'auth', '失败分类=auth', `${bad.category} ${bad.message}`)
  ok(bad.message.includes('401'), '失败原因带 HTTP 状态', bad.message)
  ok(!bad.message.includes(SECRET), '错误详情不含 Key')

  const pSlow = await appApi.providers.create({
    name: '超时服务商',
    type: 'openai-compatible',
    baseUrl: base('slow'),
    authType: 'none',
    timeoutMs: 1000,
  })
  const slow = await appApi.providers.testConnection({ providerId: pSlow.id })
  ok(slow.ok === false && slow.category === 'timeout', '超时分类', `${slow.category} ${slow.latencyMs}ms`)
  ok(slow.message.includes('超时'), '超时原因可读', slow.message)

  const pNoKey = await appApi.providers.create({
    name: '缺 Key 的服务商',
    type: 'openai-compatible',
    baseUrl: base('ok'),
    authType: 'bearer',
  })
  const noKey = await appApi.providers.testConnection({ providerId: pNoKey.id })
  ok(noKey.ok === false && noKey.category === 'auth', '未配置 Key → auth 失败', noKey.message)
  await appApi.providers.remove({ providerId: pBad.id, force: true })
  await appApi.providers.remove({ providerId: pSlow.id, force: true })
  await appApi.providers.remove({ providerId: pNoKey.id, force: true })

  head('③ 模型能力：读写与「按能力不按名称」')
  const m1 = await appApi.providers.createModel({
    providerId: p1.id,
    modelId: 'image-model-1',
    displayName: 'video-ultra-max（故意起个视频名）',
    kind: 'image',
    capabilities: {
      textToImage: true,
      candidateCount: 2,
      sizes: ['512x512'],
      aspectRatios: ['1:1'],
    },
  })
  ok(m1.kind === 'image' && m1.kindLabel === '图片', '类型按配置保存', m1.kind)
  ok(m1.capabilitySummary.includes('文生图'), '摘要含文生图', m1.capabilitySummary.join(' / '))
  ok(!m1.capabilitySummary.includes('文生视频'), '不因名称出现视频能力')
  ok(m1.capabilityVerified === false, '新建能力默认未验证')

  const m1Updated = await appApi.providers.updateModel({
    providerId: p1.id,
    modelId: 'image-model-1',
    patch: {
      capabilities: { imageToImage: true, sizes: ['512x512', '1024x1024'] },
    },
  })
  ok(m1Updated.capabilities.imageToImage === true, '能力可写回')
  ok(m1Updated.capabilities.sizes.join(',') === '512x512,1024x1024', '尺寸数组写回')
  ok(m1Updated.capabilityVerified === false, '改能力后验证结论作废')

  const v1 = await appApi.providers.verifyModel({ providerId: p1.id, modelId: 'image-model-1' })
  ok(v1.ok === true && v1.model.capabilityVerified === true, '能力校验通过', v1.errors.join('；'))
  ok(v1.model.status === 'available', '模型状态=可用', v1.model.status)

  // 视频能力塞进图片模型 → 校验必须失败
  await appApi.providers.updateModel({
    providerId: p1.id,
    modelId: 'image-model-1',
    patch: { capabilities: { durationsSec: [5] } },
  })
  const badVerify = await appApi.providers.verifyModel({ providerId: p1.id, modelId: 'image-model-1' })
  ok(badVerify.ok === false, '图片模型声明时长 → 校验失败', badVerify.errors.join('；'))
  ok(badVerify.errors.some((e) => e.includes('时长')), '错误说明具体项')
  await appApi.providers.updateModel({
    providerId: p1.id,
    modelId: 'image-model-1',
    patch: { capabilities: { durationsSec: [] } },
  })
  await appApi.providers.verifyModel({ providerId: p1.id, modelId: 'image-model-1' })

  const m2 = await appApi.providers.createModel({
    providerId: p1.id,
    modelId: 'video-model-1',
    displayName: '视频模型一',
    kind: 'video',
    capabilities: {
      textToVideo: true,
      imageToVideo: true,
      audio: true,
      durationsSec: [5, 10],
      resolutions: ['720p'],
      candidateCount: 1,
    },
  })
  const m2v = await appApi.providers.verifyModel({ providerId: p1.id, modelId: 'video-model-1' })
  ok(m2v.ok === true, '视频模型能力校验通过', m2v.errors.join('；'))
  ok(m2v.model.capabilitySummary.includes('文生视频') && m2v.model.capabilitySummary.includes('音频'),
    '视频能力摘要正确', m2v.model.capabilitySummary.join(' / '))

  head('④ 默认模型设置与读取')
  const def1 = await appApi.providers.setDefaultModel({
    kind: 'image', ref: { providerId: p1.id, modelId: 'image-model-1' },
  })
  const def2 = await appApi.providers.setDefaultModel({
    kind: 'video', ref: { providerId: p1.id, modelId: 'video-model-1' },
  })
  ok(def1.image?.modelId === 'image-model-1', '图片默认模型已设', JSON.stringify(def1.image))
  ok(def2.video?.modelId === 'video-model-1', '视频默认模型已设', JSON.stringify(def2.video))
  const readDefs = await appApi.providers.defaults()
  ok(readDefs.image?.modelId === 'image-model-1' && readDefs.video?.modelId === 'video-model-1',
    '默认模型可读回')
  ok(JSON.parse(readFileSync(providerFile, 'utf8')).defaults.image.modelId === 'image-model-1',
    '默认模型落进 providers.json')

  const wrongKind = await errorOf(() => appApi.providers.setDefaultModel({
    kind: 'image', ref: { providerId: p1.id, modelId: 'video-model-1' },
  }))
  ok(wrongKind !== null && /类型不匹配/.test(wrongKind.message), '类型不匹配被拒', wrongKind?.message)

  const removeDefault = await errorOf(() => appApi.providers.removeModel({
    providerId: p1.id, modelId: 'image-model-1',
  }))
  ok(removeDefault?.code === 'defaultModel', '默认模型不许直接删', removeDefault?.code)

  const cleared = await appApi.providers.setDefaultModel({ kind: 'image', ref: null })
  ok(cleared.image === null, '可取消默认（明确清空，不自动换）')
  await appApi.providers.setDefaultModel({ kind: 'image', ref: { providerId: p1.id, modelId: 'image-model-1' } })

  head('⑤ 项目位置设置只影响新建')
  const docsDefault = join(DOCS, 'AI短剧项目')
  const initialDefault = await appApi.system.defaultProjectDir()
  ok(initialDefault.path === docsDefault, '未设置时用系统文档目录默认值', initialDefault.path)

  const createdA = await appApi.project.create({ root: PROJECT, name: '旧项目A' })
  ok(existsSync(join(createdA.root, 'project.db')), '旧项目已创建', createdA.root)

  const saved = await appApi.settings.save({ defaultProjectDir: NEW_DEFAULT })
  ok(saved.defaultProjectDir === NEW_DEFAULT && saved.defaultProjectDirIsCustom === true, '默认位置已保存')
  const newDefault = await appApi.system.defaultProjectDir()
  ok(newDefault.path === NEW_DEFAULT, '新建项目默认位置已生效', newDefault.path)
  ok(existsSync(join(PROJECT, 'project.db')), '旧项目位置未被修改')

  const createdB = await appApi.project.createInParent({ parentDir: newDefault.path, name: '新位置项目' })
  ok(existsSync(join(createdB.root, 'project.db')) && createdB.root.startsWith(NEW_DEFAULT),
    '新建项目落在新默认位置', createdB.root)

  await appApi.settings.save({ defaultProjectDir: OTHER_DEFAULT })
  ok(existsSync(join(createdB.root, 'project.db')), '再改默认位置，已有新项目不动')

  // 让项目 A 有真实媒体文件（备份要带上）
  const mediaDir = join(PROJECT, '04_抽卡', 'ep01', 'S001')
  mkdirSync(mediaDir, { recursive: true })
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  writeFileSync(join(mediaDir, 'v001.png'), PNG)
  writeFileSync(join(PROJECT, '01_剧本.md'), '# 测试剧本\n')

  head('⑥ 项目库备份可恢复；恢复前校验失败不覆盖')
  const backup = await appApi.settings.backupProject({ root: PROJECT, targetDir: BACKUPS })
  ok(backup.check.ok === true && backup.record.verifyStatus === 'valid', '备份生成并通过校验', backup.record.path)
  ok(existsSync(join(backup.record.path, 'manifest.json')), 'manifest.json 存在')
  ok(existsSync(join(backup.record.path, 'database', 'project.db')), 'SQLite 快照存在')
  const manifest = json(join(backup.record.path, 'manifest.json'))
  ok(manifest.projectId && manifest.projectName === '旧项目A', '清单含项目 ID / 名称', `${manifest.projectId}/${manifest.projectName}`)
  ok(Array.isArray(manifest.files) && manifest.files.length > 0, '清单含文件列表', String(manifest.files.length))
  const pngEntry = manifest.files.find((f) => f.originalPath.endsWith('v001.png'))
  ok(!!pngEntry && pngEntry.sha256 === hash(PNG), '文件校验值正确', pngEntry?.sha256?.slice(0, 12))
  const backupText = walkFiles(backup.record.path)
    .filter((f) => f.endsWith('.json') || f.endsWith('.txt'))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n')
  ok(!backupText.includes(SECRET) && !backupText.includes(SECRET2), '备份清单不含 Key')
  ok(!existsSync(join(backup.record.path, 'secrets.json')), '备份不含 secrets.json')

  // 全局备份：app.db + app-settings + providers，不含项目数据与凭据
  const gbackup = await appApi.settings.backupGlobal({ targetDir: BACKUPS })
  ok(gbackup.check.ok === true && gbackup.record.kind === 'global', '全局备份生成并通过校验', gbackup.record.path)
  const gManifest = json(join(gbackup.record.path, 'manifest.json'))
  ok(gManifest.kind === 'global' && gManifest.projectId === null, '全局清单标记 global')
  ok(existsSync(join(gbackup.record.path, 'database', 'app.db')), '全局备份含 app.db 快照')
  ok(!existsSync(join(gbackup.record.path, 'secrets.json')), '全局备份不含凭据库')
  const globalText = walkFiles(gbackup.record.path).map((f) => readFileSync(f, 'utf8')).join('\n')
  ok(!globalText.includes(SECRET) && !globalText.includes(SECRET2), '全局备份不含 Key')

  const restored = await appApi.settings.restoreProject({
    backupPath: backup.record.path,
    targetDir: RESTORED,
  })
  ok(restored.ok === true, '项目恢复到新目录', restored.message)
  ok(existsSync(join(RESTORED, 'project.db')), '恢复出 project.db')
  ok(existsSync(join(RESTORED, '04_抽卡', 'ep01', 'S001', 'v001.png')), '恢复出项目媒体文件')
  const restoredInfo = await appApi.project.info({ root: RESTORED })
  ok(restoredInfo.name === '旧项目A', '恢复后的项目可打开', restoredInfo.name)

  // 校验失败：篡改备份文件后恢复到一个已存在的目标目录 → 目标必须原样保留
  mkdirSync(FAIL_TARGET, { recursive: true })
  const sentinel = join(FAIL_TARGET, 'sentinel.txt')
  writeFileSync(sentinel, 'do-not-overwrite', 'utf8')
  const targetFile = join(backup.record.path, pngEntry.path)
  writeFileSync(targetFile, Buffer.from('tampered'), 'utf8')
  const badCheck = await appApi.settings.checkBackup(backup.record.path)
  ok(badCheck.ok === false && badCheck.errors.length > 0, '篡改后校验失败', badCheck.errors[0])
  const restoreBad = await errorOf(() => appApi.settings.restoreProject({
    backupPath: backup.record.path,
    targetDir: FAIL_TARGET,
  }))
  ok(restoreBad !== null && restoreBad.code === 'backupInvalid', '校验失败阻止恢复', restoreBad?.code)
  ok(readFileSync(sentinel, 'utf8') === 'do-not-overwrite', '校验失败不覆盖目标原数据')
  ok(readdirSync(FAIL_TARGET).length === 1, '目标目录没有多出文件')

  // 未篡改的备份 + 已存在目标 → 拒绝覆盖（V1.0）
  const backup2 = await appApi.settings.backupProject({ root: PROJECT, targetDir: BACKUPS })
  const restoreExisting = await errorOf(() => appApi.settings.restoreProject({
    backupPath: backup2.record.path,
    targetDir: FAIL_TARGET,
  }))
  ok(restoreExisting?.code === 'targetExists', '已存在目标不自动覆盖', restoreExisting?.code)
  ok(readFileSync(sentinel, 'utf8') === 'do-not-overwrite', '目标原数据仍然保留')

  head('⑦ 缓存统计/清理、日志目录')
  const cacheDir = join(PROJECT, '.cache')
  mkdirSync(cacheDir, { recursive: true })
  writeFileSync(join(cacheDir, 'thumb-1.png'), Buffer.alloc(2048, 7))
  writeFileSync(join(cacheDir, 'tmp-1.bin'), Buffer.alloc(1024, 8))
  const storage1 = await appApi.settings.storage()
  ok(storage1.cache.totalBytes >= 3072, '缓存统计到字节', `${storage1.cache.totalBytes}B / ${storage1.cache.fileCount} 个文件`)
  ok(storage1.cache.dirs.some((d) => d.endsWith(join(PROJECT, '.cache'))), '缓存目录被识别')

  const cleaned = await appApi.settings.cleanCache()
  ok(cleaned.freedBytes >= 3072, '清理释放字节', `${cleaned.freedBytes}B`)
  ok(!existsSync(join(cacheDir, 'thumb-1.png')), '缓存文件已删')
  ok(existsSync(join(PROJECT, 'project.db')), '项目库未被清理')
  ok(existsSync(join(PROJECT, '04_抽卡', 'ep01', 'S001', 'v001.png')), '正式素材未被清理')

  logInfo('ui13-14-test', 'UI-13/14 验收日志', DATA)
  const logs = await appApi.settings.logs({ limit: 100 })
  ok(existsSync(logs.dir), '日志目录存在', logs.dir)
  ok(logs.entries.length > 0, '能读到日志条目', String(logs.entries.length))
  ok(logs.entries.some((e) => e.message.includes('UI-13/14 验收日志')), '刚写的日志能查到')

  const diag = await appApi.settings.exportDiagnostics({ targetPath: DIAG })
  ok(existsSync(DIAG) && diag.bytes > 0, '诊断包已生成', `${diag.bytes}B`)
  const diagBytes = readFileSync(DIAG)
  ok(diagBytes[0] === 0x50 && diagBytes[1] === 0x4b, '诊断包是 ZIP（PK 头）')
  const diagText = diagBytes.toString('utf8')
  ok(!diagText.includes(SECRET) && !diagText.includes(SECRET2), '诊断包不含 Key')
  ok(!diagText.includes('secrets.json'), '诊断包不含凭据库文件')

  head('⑧ 获取模型列表与删除前的运行中任务检查')

  // 适配器实现 listModels → 从服务商拉取并可勾选加入
  const pList = await appApi.providers.create({
    name: '模型列表服务商',
    type: 'openai-compatible',
    baseUrl: base('models'),
    authType: 'none',
  })
  const remote = await appApi.providers.listModels({ providerId: pList.id })
  ok(remote.supported === true && remote.models.length === 2,
    '适配器支持 → 拉取模型列表', `${remote.supported}/${remote.models.length}`)
  ok(remote.category === 'ok', '模型列表成功分类为 ok', remote.category)
  ok(remote.models.every((m) => m.kind === null && m.configured === false),
    '不按名称推断类型；未配置标记正确')
  const picked = remote.models[0]
  const createdRemote = await appApi.providers.createModel({
    providerId: pList.id,
    modelId: picked.modelId,
    displayName: picked.displayName,
    kind: 'image',
  })
  ok(createdRemote.modelId === 'remote-img-a', '勾选的远程模型可加入', createdRemote.modelId)
  const remote2 = await appApi.providers.listModels({ providerId: pList.id })
  ok(remote2.models.find((m) => m.modelId === 'remote-img-a')?.configured === true,
    '已加入的模型标记 configured')

  // 已配置模型 → 添加模型：自动匹配能力并自检（无需强制打开手动能力编辑）
  const pAuto = await appApi.providers.create({
    name: '豆包自动能力测试',
    type: 'openai-compatible',
    baseUrl: base('models'),
    authType: 'none',
  })
  const autoVideo = await appApi.providers.createModelAuto({
    providerId: pAuto.id,
    modelId: 'doubao-seedance-2-5-flash-269999',
    displayName: 'Seedance 系列新版本',
    kind: 'video',
  })
  ok(autoVideo.capabilitySource === 'family' && autoVideo.capabilityFamily === 'Seedance 2.5',
    '添加模型自动匹配 Seedance 系列模板', `${autoVideo.capabilitySource}/${autoVideo.capabilityFamily}`)
  ok(autoVideo.verified === true && autoVideo.model.capabilityVerified === true,
    '自动匹配后完成结构自检')
  ok(autoVideo.model.capabilities.textToVideo === true
    && autoVideo.model.capabilities.durationsSec.includes(30),
    '自动写入系列能力（时长 / 文生视频）')
  ok(autoVideo.needsCapabilityReview === true, '系列模板能力仍标记待核对')

  const autoImage = await appApi.providers.createModelAuto({
    providerId: pAuto.id,
    modelId: 'doubao-seedream-4-5-251128',
    kind: 'image',
  })
  ok(autoImage.capabilitySource === 'preset' && autoImage.capabilityFamily === null,
    '精确登记模型来自预设')
  ok(autoImage.verified === true && autoImage.model.capabilities.sizes.includes('1424x800'),
    '自动写入预设图片能力')
  ok(autoImage.needsCapabilityReview === false, '预设登记模型无需复核')

  const autoBase = await appApi.providers.createModelAuto({
    providerId: pAuto.id,
    modelId: 'totally-unknown-model-xyz',
    kind: 'image',
  })
  ok(autoBase.capabilitySource === 'base' && autoBase.needsCapabilityReview === true,
    '无法识别的模型使用基础能力并提示核对')
  ok(autoBase.verified === true && autoBase.model.capabilities.textToImage === true,
    '基础能力也能完成结构自检')
  const autoDuplicate = await errorOf(() => appApi.providers.createModelAuto({
    providerId: pAuto.id,
    modelId: 'doubao-seedream-4-5-251128',
    kind: 'image',
  }))
  ok(autoDuplicate !== null, '重复添加同一模型仍被拒绝')
  await appApi.providers.remove({ providerId: pAuto.id, force: true })

  // 适配器没有 listModels → 明确提示手动填写（不猜、不假装）
  const pNoList = await appApi.providers.create({
    name: '不支持列表的服务商',
    type: 'openai-compatible',
    baseUrl: base('ok'),
    authType: 'none',
  })
  registerProvider({
    providerId: pNoList.id,
    getProviderInfo: () => ({
      providerId: pNoList.id,
      name: '无列表适配器',
      protocol: 'stub',
      taskCapability: {
        asyncJob: false, query: false, cancel: false, idempotencyKey: false,
        queryByRequestId: false, resultRetentionMs: null, costQuery: false,
      },
    }),
  })
  const noList = await appApi.providers.listModels({ providerId: pNoList.id })
  ok(noList.supported === false && /手动填写模型 ID/.test(noList.message),
    '适配器不支持 → 明确提示手动填写', noList.message)
  ok(noList.category === 'unsupported', '不支持列表单独分类', noList.category)
  await appApi.providers.remove({ providerId: pNoList.id })
  await appApi.providers.remove({ providerId: pList.id, force: true })

  // 空列表 / 认证失败分类
  const pEmpty = await appApi.providers.create({
    name: '空模型列表服务商',
    type: 'openai-compatible',
    baseUrl: base('ok'),
    authType: 'none',
  })
  const emptyList = await appApi.providers.listModels({ providerId: pEmpty.id })
  ok(emptyList.supported === true && emptyList.category === 'empty' && emptyList.models.length === 0,
    '空模型列表分类为 empty', emptyList.category)
  const pAuth = await appApi.providers.create({
    name: '列表鉴权失败服务商',
    type: 'openai-compatible',
    baseUrl: base('bad'),
    authType: 'none',
  })
  const authList = await appApi.providers.listModels({ providerId: pAuth.id })
  ok(authList.category === 'auth' && /API Key|权限/.test(authList.message),
    '401 分类为认证错误并给出可操作提示', `${authList.category}/${authList.message}`)

  // 服务商能力元数据优先解析
  const pMeta = await appApi.providers.create({
    name: '元数据服务商',
    type: 'openai-compatible',
    baseUrl: base('metadata'),
    authType: 'none',
  })
  const metaList = await appApi.providers.listModels({ providerId: pMeta.id })
  ok(metaList.category === 'ok' && metaList.models.length === 2, '能读取带能力元数据的模型列表')
  const metaImg = metaList.models.find((m) => m.modelId === 'meta-img')
  const metaVideo = metaList.models.find((m) => m.modelId === 'meta-video')
  ok(metaImg?.kind === 'image' && metaImg?.capabilities?.textToImage === true
    && metaImg?.capabilities?.imageToImage === true
    && metaImg?.capabilities?.sizes?.includes('1024x1024')
    && metaImg?.capabilities?.aspectRatios?.includes('16:9'),
  '模型元数据解析图片类型与能力', JSON.stringify(metaImg))
  ok(metaVideo?.kind === 'video' && metaVideo?.capabilities?.textToVideo === true
    && metaVideo?.capabilities?.durationsSec?.join(',') === '5,10'
    && metaVideo?.capabilities?.resolutions?.includes('720p'),
  '模型元数据解析视频类型与能力', JSON.stringify(metaVideo))

  const metaAuto = await appApi.providers.createModelAuto({
    providerId: pMeta.id,
    modelId: 'meta-img',
    kind: 'image',
    capabilities: metaImg?.capabilities,
  })
  ok(metaAuto.capabilitySource === 'provider' && metaAuto.capabilityFamily === null,
    '服务商能力元数据优先于预设 / 系列模板', metaAuto.capabilitySource)
  ok(metaAuto.needsCapabilityReview === false && metaAuto.verified === true,
    '服务商能力元数据添加后无需再次核对')
  ok(metaAuto.model.capabilities.imageToImage === true
    && metaAuto.model.capabilities.sizes.includes('1280x720'),
    '服务商能力元数据已写入模型')
  await appApi.providers.remove({ providerId: pMeta.id, force: true })
  await appApi.providers.remove({ providerId: pEmpty.id })
  await appApi.providers.remove({ providerId: pAuth.id })

  // 运行中任务（pending / submitting / queued / generating）→ 拒绝删除并给数量
  await appApi.providers.createModel({
    providerId: p1.id,
    modelId: 'busy-model',
    kind: 'image',
    capabilities: { textToImage: true, candidateCount: 1 },
  })
  const pendingJob = await appApi.jobs.create({
    root: PROJECT,
    kind: 'image',
    providerId: p1.id,
    modelId: 'busy-model',
    request: { prompt: '占用检查', assetType: 'character', assetBizId: 'CHR_000001' },
  })
  ok(pendingJob.status === 'pending', '建一条待提交任务', pendingJob.status)
  const busyModel = await errorOf(() => appApi.providers.removeModel({
    providerId: p1.id, modelId: 'busy-model',
  }))
  ok(busyModel?.code === 'modelBusy' && /1 个运行中的任务/.test(busyModel.message),
    '模型有运行中任务 → 拒绝并给数量', busyModel?.message)
  const busyProvider = await errorOf(() => appApi.providers.remove({ providerId: p1.id }))
  ok(busyProvider?.code === 'providerBusy' && /1 个运行中的任务/.test(busyProvider.message),
    '服务商有运行中任务 → 拒绝并给数量', busyProvider?.message)
  const stillProvider = (await appApi.providers.list()).find((p) => p.id === p1.id)
  const stillModel = (await appApi.providers.models({ providerId: p1.id }))
    .find((m) => m.modelId === 'busy-model')
  ok(Boolean(stillProvider) && Boolean(stillModel), '拒绝后服务商 / 模型配置未被删除')

  await appApi.jobs.cancel({ root: PROJECT, jobBizId: pendingJob.bizId })
  const afterCancel = await appApi.providers.removeModel({ providerId: p1.id, modelId: 'busy-model' })
  ok(afterCancel.removed === true, '任务结束后可以删除模型')
} finally {
  try { await new Promise((resolve) => server.close(resolve)) } catch { /* ignore */ }
  try { closeAllSessions() } catch { /* ignore */ }
  try { resetSecretStore() } catch { /* ignore */ }
  try { setDpapiBackendForTest(null) } catch { /* ignore */ }
  for (const d of [DATA, DOCS, PROJECT, PROJECT2, NEW_DEFAULT, OTHER_DEFAULT, BACKUPS, RESTORED, FAIL_TARGET]) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 3 }) } catch { /* ignore */ }
  }
  try { rmSync(DIAG, { force: true }) } catch { /* ignore */ }
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— UI-13 模型与 API、UI-14 系统设置（1–8）')
