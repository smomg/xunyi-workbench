/**
 * 兼容旧入口：画面定调（项目级）+ 模型与 API（应用级）。
 * 新外壳分别挂在「项目设置」与「设置 → 模型与 API」下。
 */

import ModelApiSettings from './ModelApiSettings'
import StyleSettings from './StyleSettings'

export default function SettingsPanel(): React.JSX.Element {
  return (
    <>
      <StyleSettings />
      <ModelApiSettings />
    </>
  )
}
