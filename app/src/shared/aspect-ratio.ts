/**
 * 从提示词 / 项目视觉定位里识别画面比例（如「16:9 横屏」「竖屏 9:16」）。
 * 只做文本识别；是否可用仍以当前模型能力为准。
 */

const RATIO_RE = /(?<![\d.])(\d+(?:\.\d+)?)\s*[:：]\s*(\d+(?:\.\d+)?)(?![\d.])/g

/** 按出现顺序返回规范化后的比例（去空白；冒号统一半角）。 */
export function extractAspectRatios(text: string): string[] {
  const out: string[] = []
  for (const m of String(text ?? '').matchAll(RATIO_RE)) {
    const ratio = `${m[1]}:${m[2]}`
    if (!out.includes(ratio)) out.push(ratio)
  }
  return out
}

/**
 * 识别提示词里第一个被当前模型支持的比例。
 * 有多个比例时按提示词出现顺序取第一个；不支持的比例不返回，交给调用方按默认值回退。
 */
export function inferAspectRatioFromText(
  text: string,
  supported?: readonly string[],
): string | null {
  const ratios = extractAspectRatios(text)
  // 传了 supported（包括空数组）就表示模型登记了可用比例范围；空数组代表不支持任何比例，
  // 不能退化成「不筛选」而把提示词里的比例误当成受支持的比例。
  if (supported) {
    return ratios.find((r) => supported.includes(r)) ?? null
  }
  return ratios[0] ?? null
}

/** 与图片适配器一致的常见比例；实际尺寸（如 1424x800）允许 0.005 的误差归到 16:9。 */
const COMMON_ASPECT_RATIOS = [
  '1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16', '21:9', '9:21',
  '5:4', '4:5', '7:4', '4:7', '2:1', '1:2',
] as const
const ASPECT_TOLERANCE = 0.005

function canonicalRatioOfSize(w: number, h: number): string {
  const value = w / h
  let best: string | null = null
  let bestDiff = Number.POSITIVE_INFINITY
  for (const ratio of COMMON_ASPECT_RATIOS) {
    const [rw, rh] = ratio.split(':')
    const diff = Math.abs(value - Number(rw) / Number(rh))
    if (diff <= ASPECT_TOLERANCE && diff < bestDiff) {
      best = ratio
      bestDiff = diff
    }
  }
  if (best) return best
  let a = w
  let b = h
  while (b) {
    const t = a % b
    a = b
    b = t
  }
  const g = a || 1
  return `${w / g}:${h / g}`
}

/** 比例 → 能力清单里等价的尺寸（如 16:9 → 1424x800）；没有同比例尺寸返回 null。 */
export function sizeForAspectRatio(sizes: readonly string[], ratio: string): string | null {
  for (const size of sizes) {
    const m = /^(\d+)x(\d+)$/.exec(size)
    if (!m) continue
    const w = Number(m[1])
    const h = Number(m[2])
    if (canonicalRatioOfSize(w, h) === ratio) return size
  }
  return null
}
