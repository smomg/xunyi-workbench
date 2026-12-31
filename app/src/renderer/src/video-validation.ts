/**
 * UI-09 提交校验字段定位（U09-10 / 10.txt §8.2）。
 *
 * 设计：校验失败要显示具体问题并定位到对应控件，不能只在右栏底部甩一段错误文本。
 * 这里把主进程的 `WorkbenchError.code` 映射成界面字段键；映射是纯函数，测试可直接 import。
 * 未知错误码返回 null（只显示汇总，不乱高亮某个控件）。
 */

export type VideoFieldKey =
  | 'model'
  | 'prompt'
  | 'duration'
  | 'aspectRatio'
  | 'resolution'
  | 'references'
  | 'lastFrame'

const CODE_FIELD: Record<string, VideoFieldKey> = {
  emptyPrompt: 'prompt',
  prompt_required: 'prompt',
  modelUnavailable: 'model',
  model_not_found: 'model',
  noVideoModel: 'model',
  provider_not_found: 'model',
  providerNotConfigured: 'model',
  notConfigured: 'model',
  configError: 'model',
  capabilityUnknown: 'model',
  apiNotConfigured: 'model',
  inputVersionMissing: 'model',
  inputVersionNotFound: 'model',
  inputFileInvalid: 'model',
  badDuration: 'duration',
  durationMissing: 'duration',
  badAspect: 'aspectRatio',
  badResolution: 'resolution',
  badReference: 'references',
  tooManyReferences: 'references',
  referenceNotFound: 'references',
  referenceDeleted: 'references',
  referenceNotAdopted: 'references',
  referenceNotImage: 'references',
  referenceUnreadable: 'references',
  firstLastFrameUnsupported: 'lastFrame',
}

/** 错误码 → 需要高亮 / 滚动到的字段；未知返回 null */
export function videoErrorField(code: string | null | undefined): VideoFieldKey | null {
  if (!code) return null
  return CODE_FIELD[String(code)] ?? null
}
