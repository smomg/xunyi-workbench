/**
 * 文件名规范 —— §7.4 目录结构里的命名规则。
 *
 * 原则：**文件名只表达身份，不表达状态**。状态进数据库。
 * 所以这里只有"编号 + 后缀"，没有任何 like `_final` / `_ok` / `_v2改` 的东西。
 *
 * 用户改了名也不影响系统（身份是 content_hash，见 DR-1）；
 * 这套规则只约定"我们自己写文件时叫什么"。
 */

import { formatSeq } from '../domain/numbering.ts'

/** 候选媒体：v003.mp4 */
export function takeName(versionLabel: string, ext: string): string {
  return `${versionLabel}.${ext.replace(/^\./, '')}`
}

/** 候选缩略图：v003_t01.jpg */
export function takeThumbName(versionLabel: string, index: number, ext = 'jpg'): string {
  return `${versionLabel}_t${formatSeq('', index, 2)}.${ext}`
}

/** 抽出的对白音轨：vo_v003.wav（对应选定的视频版本） */
export function voiceName(versionLabel: string): string {
  return `vo_${versionLabel}.wav`
}

/** 对齐结果：align_v003.json */
export function alignName(versionLabel: string): string {
  return `align_${versionLabel}.json`
}

/** 整集代理：ep01_proxy_v003.mp4 */
export function proxyName(epCode: string, versionLabel: string): string {
  return `${epCode}_proxy_${versionLabel}.mp4`
}

/** 字幕：ep01_sub_v001.srt（集级单轨，版本号对应渲染批次） */
export function subtitleName(epCode: string, versionLabel: string): string {
  return `${epCode}_sub_${versionLabel}.srt`
}

/** 成片：ep01_v003.mp4 */
export function finalCutName(epCode: string, versionLabel: string): string {
  return `${epCode}_${versionLabel}.mp4`
}

/**
 * 交付区素材包：按 order_idx **连续重命名**，编号是交付序号（1..N），
 * 不等于内部 S###。映射写 `08_交付/manifest.json`。
 */
export function packName(deliveryIndex: number, ext = 'mp4'): string {
  return `${formatSeq('S', deliveryIndex, 3)}.${ext}`
}

/** 角色参考图：C01_face_v001.png */
export function characterImageName(charCode: string, role: string, versionLabel: string, ext = 'png'): string {
  return `${charCode}_${role}_${versionLabel}.${ext}`
}

/** 角色音色样本：C01_voice_v001.wav（是生成参数，不是锚点） */
export function characterVoiceName(charCode: string, versionLabel: string): string {
  return `${charCode}_voice_${versionLabel}.wav`
}

/**
 * 文件名是否像是在表达"状态"。
 *
 * 只是启发式提示，不阻断也不改名 —— 身份是内容哈希，用户怎么改都不影响系统。
 * 用途：导入/登记时给一句提醒「这个名字带状态词，建议只留编号」。
 */
const STATE_TOKENS = ['final', 'done', 'copy', '副本', '最终', '已改', '待定', '修改', '重做', '新建'] as const

export function looksLikeStateName(name: string): boolean {
  const base = name.replace(/\.[^.]+$/, '').toLowerCase()
  return STATE_TOKENS.some((t) => base.includes(t))
}

/**
 * 抽卡文件名：**信息全写在名字里**（用户定的）
 *
 *   集1-分镜方案v001-镜1-v001.png
 *   └集  └方案版本      └方案内第几镜 └候选版本
 *
 * 手工建的镜头没有方案版本 → 省掉那一段：集1-镜3-v001.png
 * 不加目录层：用户找文件时不用点进去猜。
 */
export function takeFileLabel(input: {
  epCode: string
  planVersion: number | null
  shotIndex: number
  candidateLabel: string
  ext: string
}): string {
  const epNo = Number((/(\d+)/.exec(input.epCode) ?? [])[1] ?? 0)
  const plan = input.planVersion === null
    ? ''
    : '分镜方案v' + String(input.planVersion).padStart(3, '0') + '-'
  const ext = input.ext.replace(/^\./, '')
  return `集${epNo}-${plan}镜${input.shotIndex}-${input.candidateLabel}.${ext}`
}
