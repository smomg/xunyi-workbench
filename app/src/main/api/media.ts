/**
 * mediaApi —— 把候选画面交给界面。
 */

import type {
  AssetType,
  MediaFileRow,
  MediaSaveResult,
  MediaVerifyResult,
} from '@shared/ipc-contract'
import { thumb, videoDataUrl, audioDataUrl, resolveReadable, originalImageDataUrl } from '../project/media.ts'
import { verifyAndMarkMediaFiles } from '../project/media-verify.ts'
import { saveResult } from '../project/media-result.ts'
import {
  openAbsolutePath,
  type OpenPathResult,
  type PathOpener,
} from '../util/open-path.ts'
import { withSession } from './session.ts'

export const mediaApi = {
  /** 素材库只读列表：已登记的物理媒体文件（不删、不改引用） */
  async list(req: { root: string }): Promise<MediaFileRow[]> {
    return withSession(req.root, (db) => {
      const rows = db.prepare(
        `SELECT biz_id, rel_path, file_name, mime, size, source_type,
                lifecycle, status, created_at
         FROM doc_media_file
         ORDER BY created_at DESC, id DESC`,
      ).all() as Record<string, unknown>[]
      return rows.map((r) => ({
        bizId: String(r.biz_id ?? ''),
        relPath: String(r.rel_path ?? ''),
        fileName: String(r.file_name ?? ''),
        mime: String(r.mime ?? ''),
        size: Number(r.size ?? 0),
        sourceType: String(r.source_type ?? ''),
        lifecycle: String(r.lifecycle ?? ''),
        status: String(r.status ?? ''),
        createdAt: Number(r.created_at ?? 0),
      }))
    })
  },

  async thumb(req: { root: string; relPath: string; atSec?: number; width?: number }): Promise<{ dataUrl: string; kind: string }> {
    const r = thumb(req.root, req.relPath, { atSec: req.atSec, width: req.width })
    return { dataUrl: r.dataUrl, kind: r.kind }
  },

  /**
   * 查看原图（只读、按需、不写缓存）：返回 data URL。
   * 路径 / 白名单 / 大小护栏在 project/media.ts；最大 30MB，超限给明确错误。
   */
  async original(req: { root: string; relPath: string }): Promise<{ dataUrl: string; bytes: number }> {
    return originalImageDataUrl(req.root, req.relPath)
  },

  /** 整段视频（播放用） */
  async video(req: { root: string; relPath: string }): Promise<{ dataUrl: string; bytes: number }> {
    return videoDataUrl(req.root, req.relPath)
  },

  /**
   * 在系统文件管理器中定位文件（U09-03）：只接受项目内相对路径，
   * 先校验文件存在且在项目根内，再由 Main 层注入的 opener 打开。
   */
  async openLocation(
    req: { root: string; relPath: string },
    opener: PathOpener | null,
  ): Promise<OpenPathResult> {
    const { absPath } = resolveReadable(req.root, req.relPath)
    return openAbsolutePath(absPath, opener)
  },

  /** 整段音频（音色参考试听用，不做转码） */
  async audio(req: { root: string; relPath: string }): Promise<{ dataUrl: string; bytes: number }> {
    return audioDataUrl(req.root, req.relPath)
  },

  /**
   * 素材文件核对：写回 file_missing / file_invalid（doc_media_file.status +
   * doc_job_result.file_status），任务主状态保持 succeeded；不做自动修复。
   */
  async verify(req: { root: string }): Promise<MediaVerifyResult> {
    return withSession(req.root, (db) => verifyAndMarkMediaFiles(db, req.root))
  },

  /**
   * R-026：把一条已下载的任务结果保存成资产/镜头候选版本。
   * 不自动采用、不自动设默认；同一条结果重复保存幂等。
   */
  async saveResult(req: {
    root: string
    resultBizId: string
    assetType: AssetType
    assetBizId: string
    viewKind?: string
  }): Promise<MediaSaveResult> {
    return withSession(req.root, (db) =>
      saveResult(db, req.root, {
        resultBizId: req.resultBizId,
        assetType: req.assetType,
        assetBizId: req.assetBizId,
        viewKind: req.viewKind,
      }),
    )
  },
}
