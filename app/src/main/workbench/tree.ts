/**
 * UI-08 分镜工作台 —— 左侧三级结构树（分集 → 场次 → 镜头）。
 *
 * 只读 doc_episode / doc_scene_occurrence / doc_shot / doc_media_version / doc_job，
 * 默认过滤逻辑删除（deleted_at IS NOT NULL 不出现在树里）。
 * 数据全部来自实际项目：数量、状态都不模拟（UI-08 §17.1）。
 */

import type { DatabaseSync } from 'node:sqlite'
import { isShotDurationMissing } from '../../shared/shot-rules.ts'
import { failedGenerationKeys } from '../project/generation-failures.ts'
import mainI18n from '../i18n.ts'
import type {
  AssetDefaultVersion,
  WorkbenchImageStatus,
  WorkbenchTree,
  WorkbenchTreeEpisode,
  WorkbenchTreeScene,
  WorkbenchTreeShot,
  WorkbenchVideoStatus,
} from '@shared/ipc-contract'

interface EpisodeRow {
  biz_id: string
  episode_number: number
  title: string | null
}

interface SceneRow {
  biz_id: string
  episode_biz_id: string
  scene_number: number | null
  scene_biz_id: string | null
  name: string | null
  location_description: string | null
  notes: string | null
}

interface ShotRow {
  biz_id: string
  episode_biz_id: string
  scene_occurrence_biz_id: string | null
  shot_number: number
  shot_description: string | null
  dialogue: string | null
  shot_size: string | null
  duration: number | null
  current_use_media_version_biz_id: string | null
}

interface MediaRow {
  asset_biz_id: string
  version_biz_id: string
  media_kind: string
  review_status: string
  is_default: number
  rel_path: string
  created_at: number
}

interface JobRow {
  shot_biz_id: string
  kind: 'image' | 'video'
  status: string
  id: number
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0')
}

function jobStatusActive(status: string): boolean {
  return status === 'pending' || status === 'submitting' || status === 'queued' || status === 'generating'
}

/** 每镜每种任务的最新一条（id 最大 = 最新） */
function latestJobs(db: DatabaseSync): Map<string, { image?: JobRow; video?: JobRow }> {
  const rows = db
    .prepare(
      `SELECT id, shot_biz_id, kind, status FROM doc_job
       WHERE shot_biz_id IS NOT NULL AND shot_biz_id <> '' AND kind IN ('image','video')
       ORDER BY id`,
    )
    .all() as unknown as JobRow[]
  const out = new Map<string, { image?: JobRow; video?: JobRow }>()
  for (const r of rows) {
    const key = String(r.shot_biz_id)
    const cur = out.get(key) ?? {}
    if (r.kind === 'image') cur.image = r
    else cur.video = r
    out.set(key, cur)
  }
  return out
}

function imageStatusOf(
  media: MediaRow[],
  job: JobRow | undefined,
): WorkbenchImageStatus {
  if (media.some((m) => m.review_status === 'adopted')) return '已采用'
  if (media.some((m) => m.review_status === 'candidate')) return '有候选'
  if (job && jobStatusActive(job.status)) return '生成中'
  if (job && job.status === 'failed') return '生成失败'
  return '未准备'
}

function videoStatusOf(
  media: MediaRow[],
  job: JobRow | undefined,
): WorkbenchVideoStatus {
  // UI-08 §4.5 / §11.4：最新视频任务的状态原样映射，不把 pending / submitting
  // 并成「排队中」——用户要能区分「还没提交」和「服务商已排队」。
  if (job) {
    switch (job.status) {
      case 'pending': return '待提交'
      case 'submitting': return '提交中'
      case 'queued': return '排队中'
      case 'generating': return '生成中'
      case 'succeeded': return '已完成'
      case 'failed': return '生成失败'
      case 'unknown': return '状态未知'
      case 'cancelled': return '已取消'
      default: break
    }
  }
  if (media.length > 0) return '已完成'
  return '未生成'
}

export function workbenchTree(
  db: DatabaseSync,
  filter: { episodeBizId?: string } = {},
): WorkbenchTree {
  const episodeFilter = filter.episodeBizId?.trim() ?? ''
  const episodes = (episodeFilter
    ? db.prepare(
      `SELECT biz_id, episode_number, title FROM doc_episode
       WHERE deleted_at IS NULL AND biz_id = ? ORDER BY episode_number, id`,
    ).all(episodeFilter)
    : db.prepare(
      `SELECT biz_id, episode_number, title FROM doc_episode
       WHERE deleted_at IS NULL ORDER BY episode_number, id`,
    ).all()) as unknown as EpisodeRow[]

  if (episodes.length === 0) return { episodes: [] }

  const episodeIds = episodes.map((e) => String(e.biz_id))
  const inEpisodes = episodeIds.map(() => '?').join(',')

  const scenes = db
    .prepare(
      `SELECT o.biz_id, o.episode_biz_id, o.scene_number, o.scene_biz_id,
              o.name, o.location_description, o.notes
       FROM doc_scene_occurrence o
       WHERE o.deleted_at IS NULL AND o.episode_biz_id IN (${inEpisodes})
       ORDER BY o.scene_number, o.id`,
    )
    .all(...episodeIds) as unknown as SceneRow[]

  const shots = db
    .prepare(
      `SELECT biz_id, episode_biz_id, scene_occurrence_biz_id, shot_number,
              shot_description, dialogue, shot_size, duration,
              current_use_media_version_biz_id
       FROM doc_shot
       WHERE deleted_at IS NULL AND episode_biz_id IN (${inEpisodes})
       ORDER BY shot_number, id`,
    )
    .all(...episodeIds) as unknown as ShotRow[]

  const mediaRows = db
    .prepare(
      `SELECT v.asset_biz_id, v.biz_id AS version_biz_id, v.media_kind,
              v.review_status, v.is_default, f.rel_path, v.created_at
       FROM doc_media_version v
       JOIN doc_media_file f ON f.biz_id = v.media_file_biz_id
       WHERE v.asset_type = 'shot' AND v.deleted_at IS NULL AND f.lifecycle = 'active'
       ORDER BY v.id`,
    )
    .all() as unknown as MediaRow[]

  const mediaByShot = new Map<string, MediaRow[]>()
  for (const m of mediaRows) {
    const key = String(m.asset_biz_id)
    const list = mediaByShot.get(key)
    if (list) list.push(m)
    else mediaByShot.set(key, [m])
  }

    const jobs = latestJobs(db)
    const failedShots = failedGenerationKeys(db).shots
  const scenesByEpisode = new Map<string, SceneRow[]>()
  for (const s of scenes) {
    const key = String(s.episode_biz_id)
    const list = scenesByEpisode.get(key)
    if (list) list.push(s)
    else scenesByEpisode.set(key, [s])
  }

  const shotsByScene = new Map<string, ShotRow[]>()
  const orphanByEpisode = new Map<string, ShotRow[]>()
  for (const s of shots) {
    const sceneId = s.scene_occurrence_biz_id ? String(s.scene_occurrence_biz_id) : ''
    if (sceneId) {
      const list = shotsByScene.get(sceneId)
      if (list) list.push(s)
      else shotsByScene.set(sceneId, [s])
    } else {
      const list = orphanByEpisode.get(String(s.episode_biz_id))
      if (list) list.push(s)
      else orphanByEpisode.set(String(s.episode_biz_id), [s])
    }
  }

  const treeShot = (s: ShotRow): WorkbenchTreeShot => {
    const media = mediaByShot.get(String(s.biz_id)) ?? []
    const images = media.filter((m) => m.media_kind !== 'video')
    const videos = media.filter((m) => m.media_kind === 'video')
    const job = jobs.get(String(s.biz_id))
    const currentUseId = s.current_use_media_version_biz_id
      ? String(s.current_use_media_version_biz_id)
      : ''
    const cur = currentUseId
      ? images.find((m) => m.version_biz_id === currentUseId && m.review_status === 'adopted')
      : undefined
    const currentUseImage: AssetDefaultVersion | null = cur
      ? { bizId: String(cur.version_biz_id), relPath: String(cur.rel_path) }
      : null
    return {
      shotBizId: String(s.biz_id),
      shotNumber: Number(s.shot_number),
      episodeBizId: String(s.episode_biz_id),
      sceneOccurrenceBizId: s.scene_occurrence_biz_id
        ? String(s.scene_occurrence_biz_id)
        : null,
      description: s.shot_description ?? null,
      dialogue: s.dialogue ?? null,
      shotSize: s.shot_size ?? null,
      duration: s.duration === null || s.duration === undefined ? null : Number(s.duration),
      // 硬约束 1：历史 / 草稿缺时长只标记，不改假值
      durationMissing: isShotDurationMissing(s.duration),
      imageStatus: imageStatusOf(images, job?.image),
      videoStatus: videoStatusOf(videos, job?.video),
        imageCount: images.length,
        adoptedImageCount: images.filter((m) => m.review_status === 'adopted').length,
        videoCount: videos.length,
        generationFailed: failedShots.has(String(s.biz_id)),
        currentUseImage,
    }
  }

  const result: WorkbenchTreeEpisode[] = episodes.map((e) => {
    const episodeId = String(e.biz_id)
    const epScenes = scenesByEpisode.get(episodeId) ?? []
    const sceneNodes: WorkbenchTreeScene[] = epScenes.map((s) => {
      const nodeShots = (shotsByScene.get(String(s.biz_id)) ?? []).map(treeShot)
      return {
        sceneOccurrenceBizId: String(s.biz_id),
        sceneNumber: s.scene_number === null || s.scene_number === undefined
          ? null
          : Number(s.scene_number),
        name: s.name ?? null,
        locationDescription: s.location_description ?? null,
        shotCount: nodeShots.length,
        shots: nodeShots,
      }
    })
    const orphans = orphanByEpisode.get(episodeId) ?? []
    if (orphans.length > 0) {
      sceneNodes.push({
        sceneOccurrenceBizId: null,
        sceneNumber: null,
        name: mainI18n.t('mainWorkbenchCore.tree.unassignedScene'),
        locationDescription: null,
        shotCount: orphans.length,
        shots: orphans.map(treeShot),
      })
    }
    return {
      episodeBizId: episodeId,
      episodeNumber: Number(e.episode_number),
      title: e.title ?? null,
      sceneCount: epScenes.length,
      shotCount: sceneNodes.reduce((n, s) => n + s.shotCount, 0),
      scenes: sceneNodes,
    }
  })

  return { episodes: result }
}

/** 集显示名：第01集（标题另外显示） */
export function episodeLabel(episodeNumber: number): string {
  return mainI18n.t('mainWorkbenchCore.tree.episodeLabel', { number: pad(Number(episodeNumber) || 0, 2) })
}

/** 场次显示名：第01场 */
export function sceneLabel(sceneNumber: number | null): string {
  return sceneNumber === null
    ? mainI18n.t('mainWorkbenchCore.tree.unnumberedScene')
    : mainI18n.t('mainWorkbenchCore.tree.sceneLabel', { number: pad(sceneNumber, 2) })
}

/** 镜头显示编号：01-001（分集号 + 镜号） */
export function shotLabel(episodeNumber: number, shotNumber: number): string {
  return `${pad(Number(episodeNumber) || 0, 2)}-${pad(Number(shotNumber) || 0, 3)}`
}
