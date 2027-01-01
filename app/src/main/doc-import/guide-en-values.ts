/**
 * English Guide Package 枚举兼容层。
 *
 * 英文指南包用英文枚举值（见 `.cache/guide-en-vocabulary.md`），工作台内部 / UI /
 * 提示词仍以现有中文规范值为准。这里在归一化入口把英文枚举值映射成中文规范值：
 *   - 只处理导入器 / UI 当作枚举的 5 个字段；
 *   - 英文匹配大小写不敏感，并接受词表列出的同义词；
 *   - 已经是中文的值、未知值一律原样返回（旧中文包行为不变）；
 *   - 不处理名称 / 描述 / 类别 / 备注 / 地点等自由文本。
 *
 * 纯函数、无依赖，供导入归一化（Markdown / JSON / Excel）、分镜导入和资料查询
 * 的英文显示复用。
 */

export type GuideEnumField =
  | 'shot_size'
  | 'camera_angle'
  | 'camera_movement'
  | 'time_of_day'
  | 'interior_exterior'

/** 字段 → (小写英文 / 同义词 → 中文规范值) */
const EN_TO_ZH: Record<GuideEnumField, Record<string, string>> = {
  shot_size: {
    'extreme long shot': '大远景',
    'long shot': '远景',
    'full shot': '全景',
    'medium full shot': '中全景',
    'medium shot': '中景',
    'medium close-up': '中近景',
    'close shot': '近景',
    'close-up': '特写',
    'extreme close-up': '大特写',
    'empty shot': '空镜',
  },
  camera_angle: {
    'eye-level': '平视',
    'eye level': '平视',
    'slightly high angle': '略俯',
    'slightly high': '略俯',
    'high angle': '俯视',
    'high-angle': '俯视',
    'slightly low angle': '略仰',
    'slightly low': '略仰',
    'low angle': '仰视',
    'low-angle': '仰视',
    'rear three-quarter view': '侧后方',
    'rear three-quarter': '侧后方',
    'rear view': '侧后方',
    'over-the-shoulder': '越肩',
    'over the shoulder': '越肩',
    'point of view (pov)': '主观视角',
    pov: '主观视角',
  },
  camera_movement: {
    fixed: '固定',
    static: '固定',
    'lateral track': '横移',
    'push in': '推进',
    'push-in': '推进',
    'move in': '推进',
    'pull out': '后拉',
    'pull-out': '后拉',
    'move out': '后拉',
    handheld: '手持',
    'hand-held': '手持',
    pan: '摇',
    tilt: '摇',
    'crane up/down': '升降',
    'rise/fall': '升降',
    'pedestal up/down': '升降',
    'tracking shot': '跟拍',
    'following shot': '跟拍',
    follow: '跟拍',
    tracking: '跟拍',
    zoom: '变焦',
    'zoom in/out': '变焦',
  },
  time_of_day: {
    day: '日',
    night: '夜',
  },
  interior_exterior: {
    interior: '内',
    exterior: '外',
  },
}

/** 字段 → (中文规范值 → 英文规范显示值)：英文界面显示用。 */
const ZH_TO_EN: Record<GuideEnumField, Record<string, string>> = {
  shot_size: {
    大远景: 'Extreme long shot',
    远景: 'Long shot',
    全景: 'Full shot',
    中全景: 'Medium full shot',
    中景: 'Medium shot',
    中近景: 'Medium close-up',
    近景: 'Close shot',
    特写: 'Close-up',
    大特写: 'Extreme close-up',
    空镜: 'Empty shot',
  },
  camera_angle: {
    平视: 'Eye-level',
    略俯: 'Slightly high angle',
    俯视: 'High angle',
    略仰: 'Slightly low angle',
    仰视: 'Low angle',
    侧后方: 'Rear three-quarter view',
    越肩: 'Over-the-shoulder',
    主观视角: 'Point of view (POV)',
    斜视: 'Dutch angle',
  },
  camera_movement: {
    固定: 'Fixed',
    横移: 'Lateral track',
    推进: 'Push in',
    后拉: 'Pull out',
    拉远: 'Pull out',
    手持: 'Handheld',
    摇: 'Pan',
    摇镜: 'Pan',
    升降: 'Crane up/down',
    跟拍: 'Tracking shot',
    变焦: 'Zoom',
    环绕: 'Orbit',
  },
  time_of_day: {
    日: 'Day',
    夜: 'Night',
  },
  interior_exterior: {
    内: 'Interior',
    外: 'Exterior',
  },
}

const GUIDE_ENUM_FIELDS = new Set<string>(Object.keys(EN_TO_ZH))

/** 英文比较键：去掉多余空白、统一连字符 / 斜杠两侧空白、小写。 */
function englishKey(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s*\/\s*/g, '/')
    .toLowerCase()
}

/** 已含中文（中文规范值 / 中文同义词）：不参与英文映射。 */
function hasChinese(value: string): boolean {
  return /[\u3400-\u9fff]/.test(value)
}

/**
 * 归一化一个枚举字段：英文（含同义词）→ 现有中文规范值。
 * 非枚举字段、空白、中文值、未知值一律返回原值。
 */
export function normalizeGuideEnumValue(field: string, value: string): string {
  if (!GUIDE_ENUM_FIELDS.has(field)) return value
  const raw = value.trim()
  if (!raw || hasChinese(raw)) return value
  const mapped = EN_TO_ZH[field as GuideEnumField][englishKey(raw)]
  return mapped ?? value
}

/**
 * 英文界面显示：中文规范值 → 英文规范值。
 * 只在语言为 en-US 时转换；中文模式与未知值原样返回（中文默认显示不变）。
 */
export function guideEnumDisplayValue(field: string, value: string, language: string): string {
  if (language !== 'en-US') return value
  if (!GUIDE_ENUM_FIELDS.has(field)) return value
  const raw = value.trim()
  if (!raw) return value
  return ZH_TO_EN[field as GuideEnumField][raw] ?? value
}
