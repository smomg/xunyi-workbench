#!/usr/bin/env node
/**
 * 设置页收尾验收：A-04 未保存接入 / U15-10 页面状态统一 / U14-13 备份项目选择窗。
 *
 * 运行：
 *   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/settings-finish-test.mjs
 *
 * 覆盖：
 *   ① A-04：设置页真正会丢失的输入登记 useUnsavedChanges（唯一 key + 中文 label），
 *      并用纯函数验证「自动保存任务表单 / 手填导入上限 / 关于地址 / 表单字段 / 恢复路径」的草稿判定
 *   ② U15-10：设置子页实际使用 usePageState；错误态走 ErrorBlock，不冒充空态
 *   ③ U14-13：备份项目选择窗的筛选纯逻辑 + 600×480 Dialog 静态接线
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const SRC = join(APP, 'src', 'renderer', 'src')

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
const read = (f) => readFileSync(join(SRC, f), 'utf8')

try {
  const draft = await import(pathToFileURL(join(SRC, 'settings-draft.ts')).href)
  const { initialPageState, pageReducer } = await import(
    pathToFileURL(join(SRC, 'ui', 'page-state.ts')).href
  )
  const { filterBackupProjects } = await import(
    pathToFileURL(join(SRC, 'backup-project-picker-logic.ts')).href
  )

  // -------------------------------------------------------------------------
  head('① A-04：设置页未保存接入（只登记真正会丢失的输入）')
  ok(draft.taskFormDirty(
    { jobPollIntervalMs: 5000, concurrencyImage: 6, concurrencyVideo: 4 },
    { jobPollIntervalMs: '5000', concurrencyImage: '6', concurrencyVideo: '4' },
  ) === false, '任务表单与已保存值一致 → 不算草稿')
  ok(draft.taskFormDirty(
    { jobPollIntervalMs: 5000, concurrencyImage: 6, concurrencyVideo: 4 },
    { jobPollIntervalMs: '6000', concurrencyImage: '6', concurrencyVideo: '4' },
  ) === true, '任务表单改过（含非法值 / 自动保存尚未触发）→ 算草稿')
  const MB = 1024 * 1024
  ok(draft.docImportLimitDirty(8 * MB, '8') === false, '导入上限一致 → 不算草稿')
  ok(draft.docImportLimitDirty(8 * MB, ' 8 ') === false, '导入上限忽略首尾空白')
  ok(draft.docImportLimitDirty(8 * MB, '9') === true, '导入上限改过 → 算草稿')
  ok(draft.updateUrlDraftDirty('https://a.example/latest.json', ' https://a.example/latest.json ') === false,
    '更新服务地址一致（保存会 trim）→ 不算草稿')
  ok(draft.updateUrlDraftDirty('https://a.example/latest.json', 'https://b.example/latest.json') === true,
    '更新服务地址改过 → 算草稿')
  ok(draft.updateUrlDraftDirty('', '') === false, '空更新地址 = 未配置，不算草稿')
  ok(draft.fieldsDirty({ name: 'A', apiKey: '', timeoutMs: 120000 }, { name: 'A', apiKey: '', timeoutMs: 120000 }) === false,
    '表单字段一致 → 不算草稿')
  ok(draft.fieldsDirty({ name: 'A', apiKey: '', timeoutMs: 120000 }, { name: 'A', apiKey: 'sk-x', timeoutMs: 120000 }) === true,
    '填了 API Key / 改字段 → 算草稿')
  ok(draft.backupPathDraftDirty({
    restorePath: 'D:\\backup\\p1', restorePathEdited: false,
    restoreTarget: '', restoreTargetEdited: false,
  }) === false, '记录 / 选择器自动带入的恢复路径不算草稿')
  ok(draft.backupPathDraftDirty({
    restorePath: 'D:\\typed', restorePathEdited: true,
    restoreTarget: '', restoreTargetEdited: false,
  }) === true, '手填恢复路径 → 算草稿')
  ok(draft.backupPathDraftDirty({
    restorePath: '', restorePathEdited: true,
    restoreTarget: '', restoreTargetEdited: false,
  }) === false, '手填后又清空 → 不算草稿')

  const UNSAVED_CASES = [
    ['GeneralSettings.tsx', ['settingsGeneralTasks', 'settingsGeneralImportLimit'], '通用设置'],
  ['ModelApiSettings.tsx', ['settingsProviderEditor', 'settingsModelEditor', 'settingsCapabilityEditor'], '模型管理'],
    ['ProviderQuickAdd.tsx', ['providerQuickAdd'], '快速配置服务商'],
    ['AboutSettings.tsx', ['settingsAboutUpdateUrl'], '关于'],
    ['StorageBackupSettings.tsx', ['storageBackupRestorePaths'], '存储与备份'],
  ]
  const seenKeys = new Set()
  for (const [file, keys, labelPart] of UNSAVED_CASES) {
    const src = read(file)
    ok(src.includes("from './unsaved'"), `${file} 引入 unsaved hook`)
    for (const key of keys) {
      ok(!seenKeys.has(key), `${key} 是唯一的未保存 key`)
      seenKeys.add(key)
      ok(new RegExp(`useUnsavedChanges\\(\\s*'${key}'`).test(src), `${file} 登记 key=${key}`)
    }
    ok(src.includes(labelPart), `${file} 使用清晰中文 label（${labelPart}）`)
  }
  ok(!read('GuideDialog.tsx').includes('useUnsavedChanges'), 'GuideDialog 保持不改')

  // 只登记真正会丢失的输入：即时保存项不得出现在 hook 登记里
  const general = read('GeneralSettings.tsx')
  ok(/useUnsavedChanges\('settingsGeneralTasks'/.test(general)
    && /useUnsavedChanges\('settingsGeneralImportLimit'/.test(general)
    && !/useUnsavedChanges\(/.test(general.replace(/useUnsavedChanges\('settingsGeneral(Tasks|ImportLimit)'/g, '')),
  '通用设置只登记任务表单与导入上限（开关 / 主题 / 关闭行为即时保存不算草稿）')
  const about = read('AboutSettings.tsx')
  ok(!/useUnsavedChanges\([^)]*checkUpdates/.test(about), '关于页不把「检查更新」当草稿')
  const quick = read('ProviderQuickAdd.tsx')
  ok(/step === 'form' && fieldsDirty/.test(quick), '快速配置只在表单步骤登记草稿（结果页不冒充未保存）')
  const modelApi = read('ModelApiSettings.tsx')
  ok(/fieldsDirty\(baseline, draft\)/.test(modelApi), '服务商 / 模型 / 能力弹窗按表单字段比对草稿')
  ok(!/useUnsavedChanges\([^)]*defaults/.test(modelApi), '默认模型下拉即时保存，不登记为草稿')

  // -------------------------------------------------------------------------
  head('② U15-10：设置子页实际使用 usePageState（错误不冒充空态）')
  const PAGE_STATE_PAGES = [
    'GeneralSettings.tsx', 'ModelApiSettings.tsx', 'LogDiagnosticsSettings.tsx',
    'StorageBackupSettings.tsx', 'StyleSettings.tsx', 'AboutSettings.tsx',
  ]
  for (const file of PAGE_STATE_PAGES) {
    const src = read(file)
    ok(src.includes("from './hooks/usePageState'") && /usePageState\(\)/.test(src),
      `${file} 实际使用 usePageState`)
    ok(/ErrorBlock/.test(src) && /LoadingBlock/.test(src), `${file} 使用统一加载 / 错误状态组件`)
    ok(/phase === 'error'[\s\S]{0,500}ErrorBlock/.test(src),
      `${file} 错误态渲染 ErrorBlock（不是空态）`)
  }
  ok(read('ModelApiSettings.tsx').includes('<EmptyState'), 'ModelApiSettings 空态复用 EmptyState')
  ok(read('StorageBackupSettings.tsx').includes('<EmptyState'), 'StorageBackupSettings 空态复用 EmptyState')
  ok(read('LogDiagnosticsSettings.tsx').includes('<EmptyState'), 'LogDiagnosticsSettings 空态复用 EmptyState')
  const hookText = read('hooks/usePageState.ts')
  ok(/pageReducer/.test(hookText) && /useReducer/.test(hookText), 'usePageState 复用纯 reducer')
  const failed = pageReducer(initialPageState(), { type: 'failed', message: 'boom' })
  ok(failed.phase === 'error' && failed.phase !== 'empty' && failed.error === 'boom',
    'reducer：加载失败 → error，不是 empty')
  const empty = pageReducer(pageReducer(initialPageState(), { type: 'load' }), { type: 'loaded', count: 0 })
  ok(empty.phase === 'empty', 'reducer：加载成功且 count=0 才是 empty')

  // -------------------------------------------------------------------------
  head('③ U14-13：备份项目选择窗（600×480、可搜索、确认/取消）')
  const projects = [
    { name: 'Alpha 短剧', path: 'D:\\projects\\alpha' },
    { name: 'Beta 项目', path: 'D:\\projects\\beta' },
    { name: '旧项目', path: 'E:\\archive\\legacy' },
  ]
  ok(filterBackupProjects(projects, '').length === 3, '空关键词显示全部项目')
  ok(filterBackupProjects(projects, '  ').length === 3, '纯空白关键词显示全部项目')
  ok(filterBackupProjects(projects, 'alpha').map((p) => p.name).join(',') === 'Alpha 短剧',
    '按名称过滤（忽略大小写）')
  ok(filterBackupProjects(projects, 'archive').map((p) => p.name).join(',') === '旧项目',
    '按路径过滤')
  ok(filterBackupProjects(projects, '旧项目').map((p) => p.name).join(',') === '旧项目',
    '按中文名称过滤')
  ok(filterBackupProjects(projects, '  BETA  ').map((p) => p.name).join(',') === 'Beta 项目',
    '关键词首尾空白不影响过滤')
  ok(filterBackupProjects(projects, '不存在').length === 0, '无匹配时返回空列表（供 EmptyState 展示）')
  const copy = filterBackupProjects(projects, '')
  copy.pop()
  ok(projects.length === 3, '过滤不修改原项目列表')

  const picker = read('BackupProjectPicker.tsx')
  ok(/from '\.\/ui'/.test(picker) && /Dialog/.test(picker) && /TextInput/.test(picker)
    && /Button/.test(picker) && /EmptyState/.test(picker),
  '选择窗复用 ui/Dialog/TextInput/Button/EmptyState')
  ok(/PICKER_WIDTH\s*=\s*600/.test(picker) && /PICKER_HEIGHT\s*=\s*480/.test(picker)
    && /width:\s*PICKER_WIDTH/.test(picker) && /height:\s*PICKER_HEIGHT/.test(picker),
  '选择窗尺寸 600×480')
  ok(/按项目名称或路径搜索/.test(picker), '有按名称 / 路径搜索的输入框')
  ok(/确认选择/.test(picker) && /取消/.test(picker), '有确认 / 取消按钮')
  ok(/aria-selected/.test(picker) && /data-selected/.test(picker), '当前选中项目有可感知的选中态')
  ok(!/from ['"](node:fs|fs|electron)['"]/.test(picker)
    && !/window\.api/.test(picker), '选择窗不新增 fs / 直接 IPC（只用页面现有 registry.list 数据）')

  const storage = read('StorageBackupSettings.tsx')
  ok(/import BackupProjectPicker/.test(storage), 'StorageBackupSettings 挂载选择窗组件')
  ok(/setPickerOpen\(true\)/.test(storage) && /pickerOpen &&/.test(storage)
    && /<BackupProjectPicker/.test(storage), '备份项目区可打开 / 渲染选择窗')
  ok(/projects=\{normalProjects\}/.test(storage), '选择窗只使用已有的可备份项目列表')
  ok(/registry\.list/.test(storage), '继续使用现有 registry.list IPC（未新增权限）')
  ok(/onConfirm=\{\(path\) => \{[\s\S]{0,120}setProjectPath\(path\)/.test(storage),
    '确认选择后回填当前备份项目')
  ok(!/from ['"](node:fs|fs|electron)['"]/.test(storage), '页面不碰 fs / electron（Renderer 守则）')

  head('④ 设置信息架构与模型管理引导')
  const settingsPage = read('SettingsPage.tsx')
  ok(/ITEMS\.map/.test(settingsPage) && !/settings-nav-group/.test(settingsPage)
    && !/settings\.navGroups/.test(settingsPage),
  '设置二级导航恢复为平级条目，不再渲染分组标题')
  ok(settingsPage.includes("key: 'model-api'") && settingsPage.includes('settings.nav.model-api'),
    '模型入口仍使用稳定的 model-api 视图 key')
  const model = read('ModelApiSettings.tsx')
  const defaultsAt = model.indexOf('settings.modelApi.defaults.title')
  const providersAt = model.indexOf('settings.modelApi.providers.title')
  ok(defaultsAt >= 0 && providersAt >= 0 && defaultsAt < providersAt,
    '默认生成模型状态位于服务商区块之前')
  ok(/settings\.modelApi\.guide\.title/.test(model)
    && /settings\.modelApi\.guide\.stepChoose/.test(model)
    && /settings\.modelApi\.guide\.stepKey/.test(model)
    && /settings\.modelApi\.guide\.stepConnect/.test(model),
  '没有服务商时展示三步配置引导')
  ok(/providers\.length === 0[\s\S]{0,2600}settings\.modelApi\.guide\.title/.test(model),
    '配置引导只在尚未配置服务商时出现')
  ok(/settings\.modelApi\.providers\.emptyTitle[\s\S]{0,500}settings\.modelApi\.providers\.add/.test(model),
    '服务商空状态提供直接的添加操作')
  const generalUi = read('GeneralSettings.tsx')
  ok(/settings\.general\.groups\.workspace/.test(generalUi)
    && /settings\.general\.groups\.work/.test(generalUi)
    && /settings\.general\.groups\.appearance/.test(generalUi)
    && /settings\.general\.groups\.language/.test(generalUi)
    && /settings\.general\.groups\.development/.test(generalUi),
  '通用设置按五个语义组组织')
  ok(/<details className="st-advanced">[\s\S]{0,160}settings\.general\.unimplementedTitle/.test(generalUi),
    '未实现项默认折叠在开发信息中')
  const quickUi = read('ProviderQuickAdd.tsx')
  ok(/preset\.docsUrl/.test(quickUi) && /settings\.providerQuickAdd\.form\.getKey/.test(quickUi),
    'API Key 输入区提供服务商文档 / 获取 Key 入口')
  ok(/settings\.providerQuickAdd\.result\.connectedSummary/.test(quickUi),
    '快速配置成功后显示可用模型数量')
  const presetCss = read('settings-page.css')
  ok(/\.provider-preset-grid\s*\{[\s\S]{0,140}grid-template-columns:\s*repeat\(2/.test(presetCss),
    '服务商预设保持两列网格，末尾 OpenAI 兼容与自定义并排')
  ok(/settings\.providerQuickAdd\.errors\.keyInvalidChars/.test(quickUi)
    && /\\s\\u200B-\\u200D\\uFEFF/.test(quickUi),
  'API Key 拒绝空格、换行和不可见字符')
  const presets = readFileSync(join(APP, 'src', 'shared', 'provider-presets.ts'), 'utf8')
  ok(presets.includes("docsUrl: 'https://console.volcengine.com/ark'")
    && presets.includes("docsUrl: 'https://help.aliyun.com/zh/model-studio/get-api-key'")
    && presets.includes("docsUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key'")
    && presets.includes("docsUrl: 'https://platform.openai.com/api-keys'"),
  '豆包、阿里云、MiniMax 与 OpenAI 兼容预设登记了官方 Key / 控制台入口')
  const zh = JSON.parse(readFileSync(join(APP, 'src', 'shared', 'i18n', 'locales', 'zh-CN.json'), 'utf8'))
  const en = JSON.parse(readFileSync(join(APP, 'src', 'shared', 'i18n', 'locales', 'en-US.json'), 'utf8'))
  const flattenSettings = (value, path = 'settings') => {
    if (typeof value === 'string') return [[path, value]]
    if (value && typeof value === 'object') {
      return Object.entries(value).flatMap(([key, item]) => flattenSettings(item, `${path}.${key}`))
    }
    return []
  }
  const settingsCopy = [...flattenSettings(zh.settings), ...flattenSettings(en.settings)]
  ok(!settingsCopy.some(([, text]) => /(?:R|UI|FR)-\d+|§|依据|主进程|适配器|main process|adapter|文档未规定/i.test(text)),
    '设置页文案不再包含内部规则编号或实现细节')
  ok(zh.settings.nav['model-api'] === '模型管理' && en.settings.nav['model-api'] === 'Model Management',
    '中英文导航统一使用模型管理')
  ok(Boolean(zh.settings.modelApi.guide.title) && Boolean(en.settings.modelApi.guide.title),
    '模型管理引导文案中英文齐全')
  ok(!('navGroups' in zh.settings) && !('navGroups' in en.settings),
    '设置导航分组标题文案已移除')
  ok(/settings\.storage\.groups\.overview/.test(storage)
    && /settings\.storage\.groups\.backup/.test(storage),
  '存储与备份按位置用量 / 备份恢复分组')
  ok(/<details className="st-advanced">[\s\S]{0,280}settings\.storage\.records\.section/.test(storage),
    '备份记录默认折叠，避免长表格占满设置页')
  const aboutUi = read('AboutSettings.tsx')
  ok(/<details className="st-advanced">[\s\S]{0,200}settings\.about\.thirdParty\.components/.test(aboutUi),
    '关于页第三方组件列表默认折叠')
  ok(/<details className="st-advanced">[\s\S]{0,160}settings\.about\.advanced/.test(aboutUi)
    && /settings\.about\.updateUrl\.label/.test(aboutUi),
  '关于页更新服务地址收进高级设置折叠区')
  const diagnosticsUi = read('LogDiagnosticsSettings.tsx')
  ok(/<details className="st-advanced">[\s\S]{0,200}settings\.diagnostics\.viewer\.title/.test(diagnosticsUi),
    '日志与诊断页日志查看器默认折叠，概览和操作用途优先')
  const shellStyles = read('shell.css')
  ok(/@media \(max-width: 900px\)[\s\S]{0,260}\.settings-layout[\s\S]{0,160}grid-template-columns:\s*minmax\(0,\s*1fr\)/
    .test(shellStyles),
  '窄窗口下设置页导航和内容改为单列布局')
} catch (err) {
  fails.push('未捕获异常')
  console.error('\n❌ 未捕获异常：', err)
}

console.log('')
console.log(`通过 ${pass} / 失败 ${fail}`)
if (fail > 0) {
  console.log('失败项：' + fails.join('、'))
  process.exit(1)
}
console.log('✅ PASS —— A-04 / U15-10 / U14-13 设置页收尾')
