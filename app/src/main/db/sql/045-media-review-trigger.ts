/**
 * 迁移 45：审核状态按媒体种类约束（设计 §2 D4 / §4 第 4 步）。
 *
 * 迁移 27/28 的 CHECK 是「图片三值 ∪ 视频四值」的并集（D4），
 * 所以库里可以写出 image + pending_review、video + candidate 这种非法组合，
 * 只能靠领域层自觉。SQLite 不支持按列值条件加 CHECK，这里用触发器补：
 *
 *   image → candidate | adopted | deleted
 *   video → pending_review | adopted | rejected | deleted
 *   其它组合一律 ABORT（错误信息写清哪一类允许什么）
 *
 * 保留原 CHECK 作为兜底（它拦的是两种媒体都不认识的取值）；
 * 领域层 `transitionReview` 仍是唯一入口 —— 触发器只保证「直接写 SQL 也写不进非法值」。
 *
 * 四条触发器：INSERT 两条 + UPDATE(审核状态 / 媒体类别) 两条，分开写是为了报错能说清是哪一类。
 */
export const SQL_045_MEDIA_REVIEW_TRIGGER = `
-- ------------------------------------------------------------
-- 1. INSERT：按 media_kind 校验 review_status
-- ------------------------------------------------------------
CREATE TRIGGER IF NOT EXISTS doc_media_version_review_ins_image
BEFORE INSERT ON doc_media_version
WHEN NEW.media_kind = 'image'
 AND NEW.review_status NOT IN ('candidate', 'adopted', 'deleted')
BEGIN
  SELECT RAISE(ABORT, 'doc_media_version.review_status 非法：图片版本只允许 candidate / adopted / deleted');
END;

CREATE TRIGGER IF NOT EXISTS doc_media_version_review_ins_video
BEFORE INSERT ON doc_media_version
WHEN NEW.media_kind = 'video'
 AND NEW.review_status NOT IN ('pending_review', 'adopted', 'rejected', 'deleted')
BEGIN
  SELECT RAISE(ABORT, 'doc_media_version.review_status 非法：视频版本只允许 pending_review / adopted / rejected / deleted');
END;

-- ------------------------------------------------------------
-- 2. UPDATE：改审核状态或媒体类别时同样校验（删版本 / 恢复 / 采用都走这里）
-- ------------------------------------------------------------
CREATE TRIGGER IF NOT EXISTS doc_media_version_review_upd_image
BEFORE UPDATE OF review_status, media_kind ON doc_media_version
WHEN NEW.media_kind = 'image'
 AND NEW.review_status NOT IN ('candidate', 'adopted', 'deleted')
BEGIN
  SELECT RAISE(ABORT, 'doc_media_version.review_status 非法：图片版本只允许 candidate / adopted / deleted');
END;

CREATE TRIGGER IF NOT EXISTS doc_media_version_review_upd_video
BEFORE UPDATE OF review_status, media_kind ON doc_media_version
WHEN NEW.media_kind = 'video'
 AND NEW.review_status NOT IN ('pending_review', 'adopted', 'rejected', 'deleted')
BEGIN
  SELECT RAISE(ABORT, 'doc_media_version.review_status 非法：视频版本只允许 pending_review / adopted / rejected / deleted');
END;
`
