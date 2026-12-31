/**
 * 工作区模型的初始选择（U13-01）。
 *
 * 「默认图片模型 / 默认视频模型」唯一来源是设置里的 `providers.defaults`
 * （`main/providers/config.ts` 的 `getDefaults`）。它**只用于页面打开时的初始化**：
 *
 *   · 默认模型在可用清单里 → 选它；
 *   · 默认没设置 / 默认不可用 → 回落清单第一个可用（不自动改默认，不提示切换）；
 *   · 页面内的临时切换只改组件状态，**不写回** `providers.defaults`；
 *   · 提交任务时主进程仍按显式 `providerId` / `modelId` 建任务，不读默认值。
 *
 * 放在 shared 里：Renderer 与验收脚本用同一份判断，避免两处各写一套。
 */

/** 模型清单里参与初始化选择的最小字段（图片 / 视频选项都满足） */
export interface SelectableModelOption {
  providerId: string
  modelId: string
  /** ImageModelStatus / VideoModelStatus；只有 'available' 才可选 */
  status: string
}

/** `providers.defaults.image` / `.video` 的形状 */
export interface DefaultModelRefLike {
  providerId: string
  modelId: string
}

/** 只有状态为 available 的模型才能被选中（未配置 / 配置错误 / 暂不可用 / 能力未知都不行） */
export function isSelectableModel(model: SelectableModelOption): boolean {
  return model.status === 'available'
}

/**
 * 页面打开时的模型选择：默认模型优先，其次第一个可用。
 *
 * @param models     接口返回的完整模型清单（含未配置占位）
 * @param defaultRef 设置里的默认模型；没设置传 null
 */
export function pickInitialModel<T extends SelectableModelOption>(
  models: readonly T[],
  defaultRef: DefaultModelRefLike | null | undefined,
): T | null {
  const available = models.filter(isSelectableModel)
  if (available.length === 0) return null
  if (defaultRef) {
    const hit = available.find(
      (m) => m.providerId === defaultRef.providerId && m.modelId === defaultRef.modelId,
    )
    if (hit) return hit
  }
  // 默认没设置或默认不可用：回落第一个可用；**不改**默认（设置页才是唯一写入口）
  const first = available[0]
  return first ?? null
}
