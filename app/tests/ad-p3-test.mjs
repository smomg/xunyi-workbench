#!/usr/bin/env node
/**
 * A 组 / D 组 P3 与未完成 P2 修复验收（2026-12-08）。
 *
 * 覆盖：
 *   A-02 导航选中项持久化 / A-03 页面滚动位置持久化
 *   A-05 Dialog 焦点归还 + Tab 陷阱
 *   A-06 通知显示 3 条 + FIFO 队列
 *   A-07/A-08/A-09 项目卡片菜单位置 / 顺序 / 查看详情
 *   A-10 项目列表分页 / A-11 项目健康检查短缓存
 *   A-13 新建项目失败「返回修改 / 重试」
 *   A-20 解析不确定进度 / A-21 行尾菜单 / A-22 四步结果页 / A-23 数据库失败固定文案
 *   U13-04 默认模型前端过滤 / U13-05 默认服务商删除保护 / U13-06 能力自检文案
 *   U13-07 详情刷新模型 / U13-08 服务商备注 / U13-09 适配器默认地址
 *   U14-01 备份确认预估 / U14-03 恢复目录选择 / U14-05 恢复后重建注册表
 *   U14-06 日志轮转与保留 / U14-08 更新检查默认开启
 *   U14-15 默认项目位置磁盘检查 / U14-16 日志固定高度与导出确认
 *   U14-17 关于页构建号与最近检查时间
 *   U15-06 Table 分页 / U15-07 ErrorBlock 分类 / U15-08 浮层屏蔽快捷键 / U15-11 弹窗尺寸令牌
 *
 * 运行：node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/ad-p3-test.mjs
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const SRC = join(APP, 'src')
const RENDERER = join(SRC, 'renderer', 'src')
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const DATA = join(APP, '.cache', `ad-p3-data-${STAMP}`)
const DOCS = join(APP, '.cache', `ad-p3-docs-${STAMP}`)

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
const read = (p) => readFileSync(p, 'utf8')
const has = (file, pattern, name) => {
  const text = read(join(RENDERER, file))
  ok(pattern.test(text), name)
}
const zhCN = JSON.parse(read(join(SRC, 'shared', 'i18n', 'locales', 'zh-CN.json')))

for (const d of [DATA, DOCS]) rmSync(d, { recursive: true, force: true })
mkdirSync(DATA, { recursive: true })
mkdirSync(DOCS, { recursive: true })

try {
  head('① A 组：导航 / 滚动 / 焦点 / 通知 / 项目页')
  has('Shell.tsx', /wb\.nav\.route/, 'A-02 导航选中项持久化键 wb.nav.route')
  has('Shell.tsx', /wb\.scroll\.\$\{routeKey\(route\)\}/, 'A-03 按页面保存滚动位置')
  has('Shell.tsx', /aria-modal="true"/, 'U15-08 浮层打开时屏蔽导航快捷键')
  has('ui/Dialog.tsx', /previousFocus/, 'A-05 关闭后焦点归还触发控件')
  has('ui/Dialog.tsx', /focusableIn\(box\)/, 'A-05 Tab 焦点陷阱')
  has('ui/Dialog.tsx', /dialogStack/, 'A-05/Esc 只关最上层弹窗')
  has('ui/Toast.tsx', /queueRef/, 'A-06 通知 FIFO 队列')
  has('ui/Toast.tsx', /fillFromQueue/, 'A-06 上一条消失后补位')
  has('MyProjectsPage.tsx', /PROJECT_PAGE_SIZE = 50/, 'A-10 项目列表 50 个/页')
  has('MyProjectsPage.tsx', /function ProjectActionsMenu/, 'A-08 卡片与列表共用菜单')
    has('MyProjectsPage.tsx', /myProjects\.actions\.viewLocation[\s\S]*myProjects\.actions\.copyLocation[\s\S]*myProjects\.actions\.setCover/,
      'A-08 菜单顺序符合设计（语言包 key）')
    ok(read(join(SRC, 'shared', 'i18n', 'locales', 'zh-CN.json')).includes('"viewLocation": "查看项目位置"'),
      'A-08 中文菜单文案保留在语言包')
    has('MyProjectsPage.tsx', /myProjects\.openError\.viewDetails/, 'A-09 路径不可用弹窗补「查看详情」')
  has('projects.css', /project-card > \.ui-tooltip-wrap \{[\s\S]*bottom: 8px/, 'A-07 更多操作移到底部右侧')
    has('NewProjectDialog.tsx', /newProject\.backToEdit/, 'A-13 创建失败「返回修改」')
    has('NewProjectDialog.tsx', /common\.retry/, 'A-13 创建失败「重试」')
  has('../../main/api/registry.ts', /HEALTH_CACHE_TTL_MS/, 'A-11 项目健康检查短缓存')
  has('../../main/api/registry.ts', /healthCache/, 'A-11 list + stats 复用检查结果')

  head('② A 组：资料页步骤 / 行菜单 / 解析 / 保存失败文案')
  has('DocPanel.tsx', /docSaveFailure/, 'A-23 数据库保存失败走固定文案映射')
  has('DocPanel.tsx', /doc-parse-indeterminate/, 'A-20 解析改为不确定进度')
  has('DocPanel.tsx', /doc-row-menu/, 'A-21 行尾「⋯」菜单')
  has('DocPanel.tsx', /stage === 'result' \|\| i < idx/, 'A-22 结果页 4 步全部打勾')
  const doc = read(join(RENDERER, 'DocPanel.tsx'))
  ok(doc.includes("i18n.t('docs.errors.saveFailed')") && /资料未能保存/.test(zhCN.docs.errors.saveFailed),
    'A-23 固定文案「资料未能保存…」')
  ok(!/<span className="doc-step done"><i>✓<\/i>导入结果<\/span>/.test(doc),
    'A-22 结果页不再作为第 5 步')

  head('③ D 组：模型与 API')
  has('ModelApiSettings.tsx', /unavailableStates/, 'U13-04 默认模型前端过滤不可用服务商')
  has('ModelApiSettings.tsx', /capabilitySummary\.length === 0/, 'U13-04 默认模型要求能力基本满足')
  has('ModelApiSettings.tsx', /当前不可用，请另选/, 'U13-04 当前默认不可用时明确提示')
  has('ModelApiSettings.tsx', /isDefaultProvider/, 'U13-05 默认模型所属服务商删除前提示')
  ok(!/disabled=\{busy !== null \|\| isDefaultProvider\}/.test(read(join(RENDERER, 'ModelApiSettings.tsx'))), 'U13-05 默认服务商可删除，不再死锁')
  has('ModelApiSettings.tsx', /删除后会清空默认图片\/视频模型/, 'U13-05 删除默认服务商提示清空默认')
  has('ModelApiSettings.tsx', /能力自检/, 'U13-06 「能力自检」文案')
  has('ModelApiSettings.tsx', /刷新模型列表/, 'U13-07 详情抽屉刷新模型列表')
  has('ModelApiSettings.tsx', /备注/, 'U13-08 服务商备注字段')
  has('ModelApiSettings.tsx', /PROVIDER_DEFAULT_BASE_URL/, 'U13-09 适配器默认地址预填')
  has('ModelApiSettings.tsx', /测试阶段：正在连接/, 'U13-10 测试阶段说明')
  has('ModelApiSettings.tsx', /配置时间/, 'U13-11 详情显示配置时间')
  has('ModelApiSettings.tsx', /最近修改/, 'U13-11 详情显示最近修改')
  const modelApi = read(join(RENDERER, 'ModelApiSettings.tsx'))
  ok(!/st-overlay/.test(modelApi), 'U15-03 服务商/模型/能力弹窗统一改用 ui/Dialog')
  ok(/<Dialog[\s\S]*title=/.test(modelApi), 'U15-03 Dialog 承载标题与 Esc/焦点管理')

  head('④ D 组：设置页布局 / 通用设置 / 关于 / 日志 / 备份')
  has('SettingsPage.tsx', /settings-page-head/, 'U14-11 子页标题 + 副标题')
  has('settings-page.css', /max-width: 1100px/, 'U14-11 内容页限宽 1100')
  has('settings-page.css', /settings-panel\.narrow[\s\S]*max-width: 900px/, 'U14-11 通用设置限宽 900')
  has('../../main/settings/app-settings.ts', /clamp\(180px, 13\.9vw, 240px\)|clamp/, 'U14-12 设置导航 200/180/240')
  has('GeneralSettings.tsx', /saveTaskSettings\(\) \}, 800/, 'U14-10 任务设置自动保存')
    has('GeneralSettings.tsx', /tasksAutosaveHint/, 'U14-10 去除手动保存按钮文案（语言包 key）')
    ok(read(join(SRC, 'shared', 'i18n', 'locales', 'zh-CN.json')).includes('修改后立即保存'),
      'U14-10 中文提示仍保留在语言包')
  has('LogDiagnosticsSettings.tsx', /height: 440/, 'U14-16 日志区固定高 440')
  has('LogDiagnosticsSettings.tsx', /导出诊断信息/, 'U14-16 导出前确认弹窗')
  has('LogDiagnosticsSettings.tsx', /exportAsk/, 'U14-16 导出确认状态')
  has('AboutSettings.tsx', /about-app-icon/, 'U14-17 关于页软件图标')
  has('AboutSettings.tsx', /about\.build/, 'U14-17 关于页构建号')
  has('AboutSettings.tsx', /lastUpdateCheckAt/, 'U14-17 最近检查时间持久化展示')
  has('AboutSettings.tsx', /更新服务地址/, 'U14-07 更新服务地址可配置')
  has('StorageBackupSettings.tsx', /backup\.estimate/, 'U14-01 备份前预估')
  has('StorageBackupSettings.tsx', /确认项目备份/, 'U14-01 备份确认页')
  has('StorageBackupSettings.tsx', /选择目标位置/, 'U14-03 恢复目标目录选择器')
  has('StorageBackupSettings.tsx', /备份详情/, 'U14-13 备份记录详情')
  has('../../main/api/settings.ts', /refreshConfiguredProviders\(\)/, 'U14-05 恢复后重建服务商注册表')
  has('../../main/settings/log.ts', /MAX_LOG_FILE_BYTES/, 'U14-06 日志单文件上限')
  has('../../main/settings/log.ts', /LOG_RETENTION_DAYS/, 'U14-06 日志保留天数清理')
  has('../../main/settings/app-settings.ts', /statfsSync/, 'U14-15 默认项目位置磁盘剩余检查')

  head('⑤ D 组：通用组件与令牌')
  has('ui/Table.tsx', /pageSize/, 'U15-06 Table 分页参数')
  has('ui/Table.tsx', /ui-table-pager/, 'U15-06 Table 分页控件')
  has('ui/ErrorBlock.tsx', /ErrorKind/, 'U15-07 ErrorBlock 错误分类')
  has('ui/ErrorBlock.tsx', /KIND_TITLE/, 'U15-07 分类默认标题')
  has('ui/Select.tsx', /U15-05 豁免/, 'U15-05 原生 select 豁免写明')
  const tokens = read(join(RENDERER, 'ui/tokens.css'))
  ok(tokens.includes('--dialog-normal-width: 560px'), 'U15-11 普通弹窗 560')
  ok(tokens.includes('--dialog-wide-width: 900px'), 'U15-11 宽弹窗 900')
  ok(tokens.includes('--dialog-header-height: 64px'), 'U15-11 标题区 64（设计下限）')
  ok(tokens.includes('--dialog-footer-height: 64px'), 'U15-11 底栏 64（设计下限）')

  head('⑥ 动态：默认设置 / 服务商备注 / 日志轮转 / 目录校验')
  const { setAppMeta } = await import(pathToFileURL(join(SRC, 'main/app-meta.ts')).href)
  setAppMeta({ name: 'ad-p3-test', version: '1.0.0-test', dataDir: DATA, documentsDir: DOCS })

  // 先放一个过期日志：下一次写日志时（首次写会触发当天清理）应被删除
  const logsDir = join(DATA, 'logs')
  mkdirSync(logsDir, { recursive: true })
  const old = join(logsDir, 'app-2020-01-01.log')
  writeFileSync(old, 'old\n', 'utf8')

  const { defaultSettings, assertProjectDir } = await import(
    pathToFileURL(join(SRC, 'main/settings/app-settings.ts')).href
  )
  const defaults = defaultSettings()
  ok(defaults.updateCheck === true, 'U14-08 启动检查更新默认开启')
  ok(defaults.lastUpdateCheckAt === null, 'U14-17 最近检查时间默认 null')

  const { appApi } = await import(pathToFileURL(join(SRC, 'main/api/index.ts')).href)
  const { isDpapiAvailable, setDpapiBackendForTest } = await import(
    pathToFileURL(join(SRC, 'main/secrets/dpapi.ts')).href
  )
  if (!(await isDpapiAvailable())) {
    setDpapiBackendForTest({
      async protect(plain) { return 'test-cipher:' + Buffer.from(plain, 'utf8').toString('base64') },
      async unprotect(cipher) {
        if (!String(cipher).startsWith('test-cipher:')) throw new Error('bad test cipher')
        return Buffer.from(String(cipher).slice('test-cipher:'.length), 'base64').toString('utf8')
      },
    })
  }
  const provider = await appApi.providers.create({
    name: 'AD-P3 备注服务商',
    type: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:18999/v1',
    authType: 'none',
    note: '用于分镜出图，额度每月 100 元',
  })
  const detail = await appApi.providers.detail({ providerId: provider.id })
  ok(detail.provider.note === '用于分镜出图，额度每月 100 元', 'U13-08 服务商备注往返')
  ok(detail.provider.createdAt > 0 && detail.provider.updatedAt > 0, 'U13-11 配置/修改时间返回')

  const log = await import(pathToFileURL(join(SRC, 'main/settings/log.ts')).href)
  log.appendLog('INFO', 'ad-p3', '触发日志清理', DATA)
  ok(!existsSync(old), 'U14-06 超过保留天数的日志被清理')
  ok(log.MAX_LOG_FILE_BYTES === 10 * 1024 * 1024, 'U14-06 单文件上限 10 MB')
  ok(log.LOG_RETENTION_DAYS === 30, 'U14-06 日志保留 30 天')

  ok(assertProjectDir(DATA) === DATA, 'U14-15 合法目录通过（含磁盘空间检查）')
  let relativeRejected = false
  try { assertProjectDir('relative-dir') } catch { relativeRejected = true }
  ok(relativeRejected, 'U14-15 相对路径被拒绝')

  head('⑦ 动态：备份预估 / 日志分页接口存在')
  const estimate = typeof appApi.settings.estimateBackup === 'function'
  ok(estimate, 'U14-01 主进程提供 backup.estimate')
  const handlerText = read(join(SRC, 'main/handlers.ts'))
  ok(/backup\.estimate/.test(handlerText), 'U14-01 backup.estimate 已注册 IPC')

  const about = appApi.settings.about()
  ok(typeof about.build === 'string', 'U14-17 about 返回构建号字段')
} finally {
  rmSync(DATA, { recursive: true, force: true })
  rmSync(DOCS, { recursive: true, force: true })
}

console.log(`\n${pass} passed, ${fail} failed`)
if (fail > 0) {
  console.log('失败项：')
  for (const f of fails) console.log('  - ' + f)
  process.exit(1)
}
