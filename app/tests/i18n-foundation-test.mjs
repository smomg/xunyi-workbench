#!/usr/bin/env node
/**
 * 多语言基础验收（第一阶段）。
 *
 * 覆盖：
 *   ① 语言类型 / 跟随系统解析 / 非支持语言回退中文；
 *   ② app-settings 默认值、读写、非法值回退，以及 settingsApi 保存校验；
 *   ③ 中英文语言包 key 对齐（当前已迁移的设置相关文案）；
 *   ④ 设置页语言入口、设置页标题/二级导航接入 i18n；
 *   ⑤ 启动时先读取设置再渲染，语言设置可即时切换并落盘。
 */
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '..')
const SRC = join(APP, 'src')
const STAMP = new Date().toISOString().replace(/[:.]/g, '-')
const DATA = join(process.cwd(), '.cache', `i18n-foundation-${STAMP}`)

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
const read = (rel) => readFileSync(join(APP, rel), 'utf8')

function flatten(obj, prefix = '') {
  const out = []
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) out.push(...flatten(v, key))
    else out.push(key)
  }
  return out
}

let closeAllSessions = null
try {
  mkdirSync(DATA, { recursive: true })

  head('① 语言类型与跟随系统规则')
  const language = await import('../src/shared/i18n/language.ts')
  ok(language.normalizeAppLanguage('system') === 'system', 'system 保留')
  ok(language.normalizeAppLanguage('zh-CN') === 'zh-CN', 'zh-CN 保留')
  ok(language.normalizeAppLanguage('en-US') === 'en-US', 'en-US 保留')
  ok(language.normalizeAppLanguage('fr-FR') === 'system', '非法/未知值回落跟随系统')
  ok(language.normalizeAppLanguage(undefined) === 'system', '缺省值回落跟随系统')
  ok(language.resolveLanguage('system', 'zh-CN') === 'zh-CN', '中文系统 → 简体中文')
  ok(language.resolveLanguage('system', 'zh-TW') === 'zh-CN', 'zh-* 系统 → 简体中文')
  ok(language.resolveLanguage('system', 'en-GB') === 'en-US', '英文系统 → English')
  ok(language.resolveLanguage('system', 'fr-FR') === 'zh-CN', '其他系统 → 回退简体中文')
  ok(language.resolveLanguage('en-US', 'zh-CN') === 'en-US', '手动 English 优先于中文系统')
  ok(language.resolveLanguage('zh-CN', 'en-US') === 'zh-CN', '手动简体中文优先于英文系统')

  head('② 设置落盘与校验')
  const { setAppMeta } = await import('../src/main/app-meta.ts')
  setAppMeta({ name: 'i18n-foundation-test', version: '0.0.0-test', dataDir: DATA, documentsDir: DATA })
  const { defaultSettings, readAppSettings, writeAppSettings } = await import('../src/main/settings/app-settings.ts')
  ok(defaultSettings().language === 'system', '默认语言是跟随系统')
  ok(readAppSettings().language === 'system', '新数据目录读到跟随系统')
  writeAppSettings({ ...defaultSettings(), language: 'en-US' })
  ok(readAppSettings().language === 'en-US', 'English 设置写入后可读回')
  writeAppSettings({ ...defaultSettings(), language: 'zh-CN' })
  ok(readAppSettings().language === 'zh-CN', '简体中文设置写入后可读回')

  const api = await import('../src/main/api/index.ts')
  closeAllSessions = api.closeAllSessions
  ok(api.appApi.settings.get().language === 'zh-CN', 'settings.get 返回已保存语言')
  const saved = api.appApi.settings.save({ language: 'en-US' })
  ok(saved.language === 'en-US', 'settings.save 可保存 English')
  ok(api.appApi.settings.get().language === 'en-US', '重新读取仍为 English')
  let bad = null
  try { api.appApi.settings.save({ language: 'fr-FR' }) } catch (e) { bad = e }
  ok(bad !== null, '不支持的界面语言被拒绝')
  ok(api.appApi.settings.get().language === 'en-US', '保存失败不会改动原值')

  head('③ 中英文语言包（当前设置相关文案）')
  const zh = JSON.parse(read('src/shared/i18n/locales/zh-CN.json'))
  const en = JSON.parse(read('src/shared/i18n/locales/en-US.json'))
  const zhKeys = flatten(zh).sort()
  const enKeys = flatten(en).sort()
  ok(zhKeys.length > 0, '中文语言包非空')
  ok(JSON.stringify(zhKeys) === JSON.stringify(enKeys), '中英文语言包 key 完全对齐')
  for (const key of ['settings.title', 'settings.nav.general', 'settings.nav.about', 'settings.language.label', 'settings.language.followSystem', 'settings.language.hint']) {
    ok(zhKeys.includes(key), `中文语言包包含 ${key}`)
  }
  for (const key of ['app.name', 'shell.nav.projects', 'shell.nav.docs', 'shell.backToProjects', 'shell.cannotOpenProject']) {
    ok(zhKeys.includes(key), `中文语言包包含 ${key}`)
  }
  for (const key of ['shell.search.placeholder', 'shell.search.dialogAria', 'shell.search.emptyTitle', 'shell.search.groupCount']) {
    ok(zhKeys.includes(key), `中文语言包包含 ${key}`)
  }
  for (const key of [
    'myProjects.title', 'myProjects.subtitle', 'myProjects.health.labels.path_unavailable',
    'myProjects.actions.more', 'myProjects.notifications.renameFailed',
    'myProjects.openError.pathTitle', 'myProjects.dialogs.deleteTitle', 'myProjects.pagination.info',
  ]) {
    ok(zhKeys.includes(key), `中文语言包包含 ${key}`)
  }
  for (const key of ['newProject.title', 'newProject.create', 'newProject.pathErrors.path_inaccessible', 'newProject.nameErrors.name_required']) {
    ok(zhKeys.includes(key), `中文语言包包含 ${key}`)
  }
  for (const key of [
    'taskCenter.title', 'taskCenter.filters.searchPlaceholder', 'taskCenter.status.generating',
    'taskCenter.actions.viewInStoryboard', 'taskCenter.detail.fields.failureReason',
    'taskCenter.confirm.batchTitle', 'taskCenter.results.diskFullNote',
  ]) {
    ok(zhKeys.includes(key), `中文语言包包含 ${key}`)
  }

  head('④ 设置页接线')
  const settingsPage = read('src/renderer/src/SettingsPage.tsx')
  ok(/useTranslation\(\)/.test(settingsPage), 'SettingsPage 使用 useTranslation')
  ok(/settings\.title/.test(settingsPage) && /settings\.nav\.general/.test(settingsPage), '设置页标题与二级导航改用 i18n key')
  ok(!/label:\s*'通用设置'/.test(settingsPage), '设置二级导航不再写死中文')

  const general = read('src/renderer/src/GeneralSettings.tsx')
  ok(/id="general-language"/.test(general), '通用设置保留语言下拉 id（供测试/自动化使用）')
  ok(/value:\s*'system'/.test(general) && /value:\s*'zh-CN'/.test(general) && /value:\s*'en-US'/.test(general), '语言下拉提供跟随系统 / 简体中文 / English')
  ok(/settings\.save',\s*\{\s*language:\s*nextLanguage\s*\}/.test(general), '切换语言会保存到 app-settings')
  ok(/applyLanguageSetting\(next\.language\)/.test(general), '切换语言后会立即应用到界面')
  ok(!/V1\.0 仅支持中文/.test(general), '不再保留“仅支持中文”的只读说明')

  const boot = read('src/renderer/src/main.tsx')
  ok(/settings\.get/.test(boot) && /applyLanguageSetting\(settings\.language\)/.test(boot), '启动时先读取设置并应用语言')
  ok(/void boot\(\)/.test(boot), '启动改为先加载语言再挂载界面')

  head('⑤ Shell 外壳接线')
  const shell = read('src/renderer/src/Shell.tsx')
  ok(/useTranslation\(\)/.test(shell), 'Shell 使用 useTranslation')
  ok(/shell\.nav\.projects/.test(shell) && /shell\.backToProjects/.test(shell), 'Shell 导航改用 i18n key')
  ok(!/>我的项目</.test(shell) && !/>任务中心</.test(shell), 'Shell 不再直接写死主导航中文标签')
  ok(/i18n\.t\('shell\.cannotOpenProject'/.test(shell), 'Shell 命令式提示使用 i18n.t')
  ok(/shell\.nav\.tasks/.test(shell), 'Shell 项目视图中的任务中心也已接入 i18n')

  const search = read('src/renderer/src/ui/GlobalSearch.tsx')
  ok(/useTranslation\(\)/.test(search), 'GlobalSearch 使用 useTranslation')
  ok(/shell\.search\.placeholder/.test(search) && /shell\.search\.emptyTitle/.test(search), '全局搜索界面已接入 i18n')
  ok(!/没有找到匹配结果/.test(search), '全局搜索组件不再写死空态中文')

  head('⑥ 我的项目与新建项目接线')
  const projectsPage = read('src/renderer/src/MyProjectsPage.tsx')
  ok(/useTranslation\(\)/.test(projectsPage), 'MyProjectsPage 使用 useTranslation')
  ok(/myProjects\.title/.test(projectsPage) && /myProjects\.empty\.noProjectsTitle/.test(projectsPage), '我的项目页面标题与空态接入 i18n')
  ok(!/title="我的项目"/.test(projectsPage) && !/暂无项目简介/.test(projectsPage), '我的项目不再写死可见中文')
  ok(/HEALTH_LABEL_KEYS/.test(projectsPage) && /myProjects\.health\.labels\.path_unavailable/.test(projectsPage), '项目健康状态改用语言 key')
  ok(/Intl\.DateTimeFormat\(locale/.test(projectsPage) && !/Intl\.DateTimeFormat\('zh-CN'/.test(projectsPage), '项目日期格式跟随当前语言')
  ok(/myProjects\.notifications\.renameFailed/.test(projectsPage) && /myProjects\.openError\.projectPath/.test(projectsPage), '项目操作提示与异常详情接入 i18n')

  const newProject = read('src/renderer/src/NewProjectDialog.tsx')
  ok(/useTranslation\(\)/.test(newProject), 'NewProjectDialog 使用 useTranslation')
  ok(/newProject\.title/.test(newProject) && /newProject\.create/.test(newProject), '新建项目标题与创建按钮接入 i18n')
  ok(!/placeholder="请输入项目名称"/.test(newProject) && !/项目已创建，但暂时无法打开/.test(newProject), '新建项目不再写死可见中文')
  ok(/newProject\.nameErrors\.\$\{r\.code\}/.test(newProject) && /newProject\.pathErrors\.\$\{code\}/.test(newProject), '项目名称与路径错误码映射为当前语言')
  const projectsCss = read('src/renderer/src/projects.css')
  ok(/\.np-header\s*\{[\s\S]*?height:\s*auto/.test(projectsCss), '新建项目对话框标题区可随英文副标题换行增高')

  head('⑦ 任务中心接线')
  const taskCenter = read('src/renderer/src/TaskCenterPage.tsx')
  ok(/useTranslation\(\)/.test(taskCenter), 'TaskCenterPage 使用 useTranslation')
  ok(/taskCenter\.title/.test(taskCenter) && /taskCenter\.filters\.searchPlaceholder/.test(taskCenter), '任务中心标题与筛选接入 i18n')
  ok(!/title="任务中心"/.test(taskCenter) && !/正在加载任务列表…/.test(taskCenter), '任务中心不再写死可见中文')
  ok(/taskCenter\.status\.\$\{status\}/.test(taskCenter) && /taskCenter\.kinds\.\$\{kind\}/.test(taskCenter), '任务状态与类型按当前语言显示')
  ok(/fileSummaryText\(/.test(taskCenter) && /taskCenter\.errorTypes\.\$\{raw\}/.test(taskCenter), '任务文件摘要与错误类型接入 i18n')
  ok(/taskCenter\.detail\.fields\.failureReason/.test(taskCenter) && /taskCenter\.confirm\.batchTitle/.test(taskCenter), '任务详情与确认弹窗接入 i18n')

  head('⑧ 其余页面、共用组件与主进程接线')
  for (const key of [
    'ui.confirm.confirm', 'ui.table.empty', 'projectContext.openFailed', 'taskNotices.viewTask',
    'main.trayTooltip', 'mainSettings.invalidLanguage', 'docFields.fields.project.name',
    'docLabels.categories.project', 'docLabels.fields.character.created_at',
    'docLabels.objectTypes.character', 'mainOverview.docIssueTitle', 'mainStorage.usage.project',
    'mediaLibrary.title', 'docs.title', 'overview.title', 'projectSettings.title',
    'assets.title', 'workbench.page.title', 'shotGen.title', 'videoGen.title', 'exports.title',
    'assetGen.title', 'assetGenModal.title', 'imageEditDialog.title',
  ]) {
    ok(zhKeys.includes(key), `中文语言包包含 ${key}`)
  }
  for (const file of [
    'src/renderer/src/MediaLibraryPage.tsx', 'src/renderer/src/DocPanel.tsx',
    'src/renderer/src/OverviewPanel.tsx', 'src/renderer/src/AssetPanel.tsx',
    'src/renderer/src/WorkbenchPanel.tsx', 'src/renderer/src/ExportPanel.tsx',
    'src/renderer/src/AssetGenPage.tsx', 'src/renderer/src/ModelApiSettings.tsx',
  ]) {
    ok(/useTranslation\(\)/.test(read(file)), `${file.split('/').pop()} 使用 useTranslation`)
  }
  const errorBlock = read('src/renderer/src/ui/ErrorBlock.tsx')
  ok(/useTranslation\(\)/.test(errorBlock) && /ui\.error\.kinds\./.test(errorBlock), 'ErrorBlock 默认错误分类接入 i18n')
  ok(/ui\.confirm\.danger/.test(read('src/renderer/src/ui/ConfirmAction.tsx')), 'ConfirmAction 默认确认文案接入 i18n')
  ok(/ui\.table\.pageInfo/.test(read('src/renderer/src/ui/Table.tsx')), 'Table 分页文案接入 i18n')
  ok(/ui\.multiSelect\.selectedCount/.test(read('src/renderer/src/ui/MultiSelect.tsx')), 'MultiSelect 文案接入 i18n')
  ok(/ui\.imageOriginal\.missingPath/.test(read('src/renderer/src/hooks/useImageOriginal.ts')), '查看原图错误兜底接入 i18n')

  const mainI18n = read('src/main/i18n.ts')
  ok(/createInstance\(\)/.test(mainI18n) && /resolveLanguage\(setting, systemLocale\)/.test(mainI18n), '主进程 i18n 跟随设置与系统语言')
  ok(/initMainLanguage\(\)/.test(read('src/main/index.ts')), '主进程启动时初始化语言')
  ok(/applyMainLanguage\(next\.language\)/.test(read('src/main/api/settings.ts')), '主进程在保存语言设置后立即切换')
  ok(!/tray\.setToolTip\('寻意/.test(read('src/main/index.ts')), '托盘提示不再写死中文')
  ok(/mainI18n/.test(read('src/main/doc-query/labels.ts')), '资料查询标签按主进程语言返回')
  ok(/mainOverview\.taskDetail/.test(read('src/main/project/overview.ts')), '概览待处理事项接入主进程 i18n')
  ok(/mainStorage\.usage/.test(read('src/main/settings/storage.ts')), '存储分类标签接入主进程 i18n')

  head('⑨ 提示词脚手架中英文')
  const promptDraft = await import('../src/shared/prompt-draft.ts')
  const viewPrompt = await import('../src/shared/view-prompt.ts')
  const enAssetPrompt = promptDraft.buildAssetPromptDraft({
    assetName: 'Character A', assetType: 'character', description: 'silver hair', projectVisualStyle: 'cool realistic',
  }, 'en-US')
  ok(enAssetPrompt.includes('Character reference portrait of Character A')
    && enAssetPrompt.includes('Purpose: front full-body reference image')
    && enAssetPrompt.includes('Overall visual direction: cool realistic'),
  '英文资产提示词使用英文脚手架')
  ok(enAssetPrompt.includes(promptDraft.NO_WATERMARK_CLAUSE_EN)
    && !enAssetPrompt.includes('画面中不得出现任何文字'),
  '英文资产提示词使用英文无水印要求')
  const enVideoPrompt = promptDraft.buildVideoPrompt({
    shotSnapshot: {
      description: 'She turns',
      characterAction: 'turns slowly',
      cameraMovement: '推进',
      shotSize: '远景',
      cameraAngle: '俯视',
    },
    projectVisualStyle: 'cool realistic',
  }, 'en-US')
  ok(enVideoPrompt.includes('Character action: turns slowly')
    && enVideoPrompt.includes('Camera movement: Push in')
    && enVideoPrompt.includes('Shot size: Long shot')
    && enVideoPrompt.includes('Camera angle: High angle'),
  '英文视频提示词映射已知中文枚举')
  const zhVideoPrompt = promptDraft.buildVideoPrompt({
    shotSnapshot: { description: '她回头', cameraMovement: '推进', shotSize: '远景', cameraAngle: '俯视' },
  })
  ok(zhVideoPrompt.includes('镜头运动：推进') && zhVideoPrompt.includes('景别：远景'),
    '中文视频提示词保持原有输出')
  const enViewPrompt = viewPrompt.buildViewPrompt({
    assetType: 'character', viewKind: 'turnaround', basePrompt: 'Character anchor: short hair.',
  }, 'en-US')
  ok(enViewPrompt.prompt.includes('View: turnaround sheet') && !enViewPrompt.prompt.includes('视图：三视图'),
    '英文视图提示词使用英文模板')
  const enWatermarked = promptDraft.withNoWatermark('test', 'en-US')
  ok(promptDraft.withNoWatermark(enWatermarked, 'en-US') === enWatermarked, '英文无水印句不会重复追加')

  const pkg = JSON.parse(read('package.json'))
  ok(Boolean(pkg.dependencies?.i18next), '依赖包含 i18next')
  ok(Boolean(pkg.dependencies?.['react-i18next']), '依赖包含 react-i18next')
} catch (e) {
  fails.push('未捕获异常')
  console.log(`\n  ❌ 未捕获异常：${e?.stack ?? e}`)
} finally {
  if (typeof closeAllSessions === 'function') await closeAllSessions()
  try { rmSync(DATA, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log(`\n通过 ${pass} / 失败 ${fails.length}`)
if (fails.length > 0) {
  console.log('失败项：')
  for (const name of fails) console.log(`  - ${name}`)
  process.exit(1)
}
