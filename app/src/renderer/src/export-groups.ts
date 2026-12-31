/**
 * 交付中心中栏分组（U12-04，UI-12 §7.3）—— 纯函数，便于无界面测试。
 *
 * 层级：项目 → 集 → 场 → 镜头。
 * 场次节点显示镜头数；整场勾选等价于「把该场下所有镜头加入选中镜头」，
 * 与既有「选中镜头」导出范围（scope=shots）完全兼容。
 */

import { episodeLabel, pad2, pad3 } from '../../shared/export-naming.ts'

/** 中栏一行素材的最小形状（ExportMaterialRow 满足它） */
export interface GroupableMaterial {
  episodeBizId: string
  episodeNumber: number
  shotBizId: string
  shotNumber: number
  sceneNumber: number
}

export interface ShotGroup<T extends GroupableMaterial> {
  shotBizId: string
  shotNumber: number
  rows: T[]
}

export interface SceneGroup<T extends GroupableMaterial> {
  /** 场次顺序号；无场次的镜头按第 01 场归 */
  sceneNumber: number
  label: string
  shots: ShotGroup<T>[]
  /** 该场下的镜头数（不是素材版本数） */
  shotCount: number
}

export interface EpisodeGroup<T extends GroupableMaterial> {
  episodeBizId: string
  episodeNumber: number
  label: string
  title: string | null
  scenes: SceneGroup<T>[]
  /** 该集下的镜头数 / 场次数 */
  shotCount: number
  sceneCount: number
}

/** 场标签：第01场（无场次归第01场） */
export function sceneLabelOf(sceneNumber: number): string {
  return `第${pad2(sceneNumber > 0 ? sceneNumber : 1)}场`
}

/** 镜号标签：S001 */
export function shotLabelOf(shotNumber: number): string {
  return `S${pad3(shotNumber)}`
}

/** 集标签：EP01 */
export function episodeLabelOf(episodeNumber: number): string {
  return episodeLabel(episodeNumber)
}

/**
 * 素材行 → 项目 / 集 / 场 / 镜头分组。
 * 同一镜头多个版本共用一个 ShotGroup（`rows` 是该镜头的全部素材行）。
 */
export function groupMaterials<T extends GroupableMaterial>(
  items: T[],
  titleOf: (episodeBizId: string) => string | null = () => null,
): EpisodeGroup<T>[] {
  const episodes: EpisodeGroup<T>[] = []
  const episodeById = new Map<string, EpisodeGroup<T>>()
  const sceneById = new Map<string, SceneGroup<T>>()
  const shotById = new Map<string, ShotGroup<T>>()

  for (const item of items) {
    let ep = episodeById.get(item.episodeBizId)
    if (!ep) {
      ep = {
        episodeBizId: item.episodeBizId,
        episodeNumber: item.episodeNumber,
        label: episodeLabelOf(item.episodeNumber),
        title: titleOf(item.episodeBizId),
        scenes: [],
        shotCount: 0,
        sceneCount: 0,
      }
      episodeById.set(item.episodeBizId, ep)
      episodes.push(ep)
    }
    const sceneNumber = item.sceneNumber > 0 ? item.sceneNumber : 1
    const sceneKey = `${item.episodeBizId}:${sceneNumber}`
    let scene = sceneById.get(sceneKey)
    if (!scene) {
      scene = { sceneNumber, label: sceneLabelOf(sceneNumber), shots: [], shotCount: 0 }
      sceneById.set(sceneKey, scene)
      ep.scenes.push(scene)
    }
    const shotKey = `${item.episodeBizId}:${item.shotBizId}`
    let shot = shotById.get(shotKey)
    if (!shot) {
      shot = { shotBizId: item.shotBizId, shotNumber: item.shotNumber, rows: [] }
      shotById.set(shotKey, shot)
      scene.shots.push(shot)
      scene.shotCount += 1
      ep.shotCount += 1
    }
    shot.rows.push(item)
  }

  for (const ep of episodes) {
    ep.scenes.sort((a, b) => a.sceneNumber - b.sceneNumber)
    for (const scene of ep.scenes) {
      scene.shots.sort((a, b) => a.shotNumber - b.shotNumber)
    }
    ep.sceneCount = ep.scenes.length
  }
  episodes.sort((a, b) => a.episodeNumber - b.episodeNumber || a.episodeBizId.localeCompare(b.episodeBizId))
  return episodes
}

/** 一场里的全部镜头 ID（整场勾选用；去重、保序） */
export function shotIdsOfScene<T extends GroupableMaterial>(scene: SceneGroup<T>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const shot of scene.shots) {
    if (seen.has(shot.shotBizId)) continue
    seen.add(shot.shotBizId)
    out.push(shot.shotBizId)
  }
  return out
}

/** 场次键：集 + 场次号（无场次归第01场） */
export function sceneKeyOf(episodeBizId: string, sceneNumber: number): string {
  return `${episodeBizId}:${sceneNumber > 0 ? sceneNumber : 1}`
}

/**
 * 全部素材行 → 每场镜头集合。
 * 整场勾选必须按**不受分类筛选影响**的全量行算：即使列表正按「图片」筛，
 * 「选这一场」也要等于该场所有镜头。
 */
export function shotIdsByScene<T extends GroupableMaterial>(items: T[]): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const item of items) {
    const key = sceneKeyOf(item.episodeBizId, item.sceneNumber)
    const list = map.get(key) ?? []
    if (!list.includes(item.shotBizId)) list.push(item.shotBizId)
    map.set(key, list)
  }
  return map
}

/**
 * 整场勾选 / 取消：只动这一场的镜头，其他已选镜头保留。
 * 与「选中镜头」范围兼容 —— 结果直接就是 `shotBizIds`。
 */
export function toggleSceneSelection(
  selected: readonly string[],
  sceneShotIds: readonly string[],
  on: boolean,
): string[] {
  const ids = new Set(sceneShotIds)
  if (on) {
    const next = [...selected]
    const have = new Set(selected)
    for (const id of sceneShotIds) {
      if (!have.has(id)) {
        have.add(id)
        next.push(id)
      }
    }
    return next
  }
  return selected.filter((id) => !ids.has(id))
}

/** 这一场是否已全选（用来决定场次勾选框状态） */
export function isSceneSelected(selected: readonly string[], sceneShotIds: readonly string[]): boolean {
  if (sceneShotIds.length === 0) return false
  const have = new Set(selected)
  return sceneShotIds.every((id) => have.has(id))
}
