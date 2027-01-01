/**
 * 关于页 / 诊断包里的版权与第三方许可文本（UI-14 §12）。
 *
 * 原则：不编造。
 *   · 项目本身：以 MIT 许可证发布（Copyright (c) 2026 smomg），许可证全文随仓库与安装包提供；
 *   · 第三方：版本与 license 字段取自本机 `app/node_modules/<包>/package.json`（已核对），
 *     完整许可文本在各包自带的 LICENSE 文件里，这里只写来源与结论。
 *
 * 依赖升级后请同步 `scripts/check-licenses.mjs`（不存在时按下面的表手工核对）。
 */

import mainI18n from '../i18n.ts'

export const PROJECT_NAME = '寻意 · 短剧工作台'
export const PROJECT_PACKAGE_NAME = 'xunyi-workbench'

/** 版权说明：项目自身与随包第三方组件的许可状态 */
function copyrightNote(): string {
  return mainI18n.t('mainSettingsExtra.licenses.copyright', {
    name: mainI18n.t('app.name'),
    packageName: PROJECT_PACKAGE_NAME,
  })
}

export let COPYRIGHT_NOTE = copyrightNote()

export interface ThirdPartyLicense {
  name: string
  version: string
  license: string
  /** 声明作用：production（运行时依赖）/ dev（构建与开发依赖）/ host（Electron 运行时宿主） */
  scope: 'production' | 'dev' | 'host'
  /** 许可文本来源 */
  source: string
}

/**
 * 依赖版本与 license 均来自 2026-12-05 本机安装的 package.json。
 * 只列直接依赖；传递依赖的许可见各自包的 node_modules 目录。
 */
export const THIRD_PARTY_LICENSES: ThirdPartyLicense[] = [
  {
    name: 'react', version: '19.3.1', license: 'MIT', scope: 'production',
    source: 'app/node_modules/react/LICENSE',
  },
  {
    name: 'react-dom', version: '19.3.1', license: 'MIT', scope: 'production',
    source: 'app/node_modules/react-dom/LICENSE',
  },
  {
    name: 'xlsx', version: '0.18.5', license: 'Apache-2.0', scope: 'production',
    source: 'app/node_modules/xlsx/LICENSE',
  },
  {
    name: 'electron', version: '44.8.0', license: 'MIT', scope: 'host',
    get source(): string {
      return mainI18n.t('mainSettingsExtra.licenses.electronSource')
    },
  },
  {
    name: 'vite', version: '8.3.4', license: 'MIT', scope: 'dev',
    source: 'app/node_modules/vite/LICENSE.md',
  },
  {
    name: 'electron-vite', version: '6.0.0', license: 'MIT', scope: 'dev',
    source: 'app/node_modules/electron-vite/LICENSE',
  },
  {
    name: 'electron-builder', version: '26.18.0', license: 'MIT', scope: 'dev',
    source: 'app/node_modules/electron-builder/LICENSE',
  },
  {
    name: '@vitejs/plugin-react', version: '6.1.2', license: 'MIT', scope: 'dev',
    source: 'app/node_modules/@vitejs/plugin-react/LICENSE',
  },
  {
    name: 'typescript', version: '7.0.2', license: 'Apache-2.0', scope: 'dev',
    source: 'app/node_modules/typescript/LICENSE.txt',
  },
  {
    name: '@types/node', version: '26.6.5', license: 'MIT', scope: 'dev',
    source: 'app/node_modules/@types/node/LICENSE',
  },
  {
    name: '@types/react', version: '19.3.0', license: 'MIT', scope: 'dev',
    source: 'app/node_modules/@types/react/LICENSE',
  },
  {
    name: '@types/react-dom', version: '19.3.0', license: 'MIT', scope: 'dev',
    source: 'app/node_modules/@types/react-dom/LICENSE',
  },
]

function licenseSourceNote(): string {
  return mainI18n.t('mainSettingsExtra.licenses.sourceNote')
}

export let LICENSE_SOURCE_NOTE = licenseSourceNote()

mainI18n.on('languageChanged', () => {
  COPYRIGHT_NOTE = copyrightNote()
  LICENSE_SOURCE_NOTE = licenseSourceNote()
})

/** 关于页显示的一段许可摘要（真实字段，不含占位） */
export function licenseSummary(): string {
  const lines = THIRD_PARTY_LICENSES.map(
    (x) => mainI18n.t('mainSettingsExtra.licenses.summaryItem', {
      name: x.name,
      version: x.version,
      license: x.license,
    }),
  )
  const separator = mainI18n.t('mainSettingsExtra.licenses.summarySeparator')
  const suffix = mainI18n.t('mainSettingsExtra.licenses.summarySuffix')
  return `${lines.join(separator)}${suffix}`
}

/** 诊断包里的 licenses.txt 全文 */
export function licensesText(): string {
  const lines = [
    mainI18n.t('mainSettingsExtra.licenses.fileTitle', { name: mainI18n.t('app.name') }),
    '',
    COPYRIGHT_NOTE,
    '',
    mainI18n.t('mainSettingsExtra.licenses.directDependencies'),
    ...THIRD_PARTY_LICENSES.map(
      (x) => `- ${x.name} ${x.version} · ${x.license} · ${x.scope} · ${x.source}`,
    ),
    '',
    LICENSE_SOURCE_NOTE,
    '',
    mainI18n.t('mainSettingsExtra.licenses.generatedNote'),
    '',
  ]
  return lines.join('\n')
}
