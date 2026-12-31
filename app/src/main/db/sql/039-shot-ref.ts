/**
 * 迁移 39：镜头参考素材（临时参考）—— V1 验收清单 D「可以添加临时参考素材」。
 *
 * 为什么单独一张表，而不是借用 `doc_media_version`：
 *   · 临时参考**不进入资产库**，不需要审核状态、版本号、默认指针（R-026 / R-027）；
 *   · 同一张图可以被多个镜头引用，但每个镜头的参考关系各自独立；
 *   · 参考素材最终要进任务快照（生成时固定），所以只需要稳定的 biz_id + 文件身份。
 *
 * 两类来源：
 *   · `import`       —— 用户导入的本地图片，复制进 `media/refs/`，只建 `doc_media_file`；
 *   · `shotVersion`  —— 从其他镜头「已采用图片」加入，只引用已有的 media_file + 版本，
 *                       不复制文件、不新建版本（身份仍是原版本的 sha256）。
 *
 * 移除是逻辑移除（removed_at），文件不物理删除 —— 历史任务快照可能还引用它。
 */
export const SQL_039_SHOT_REF = `
CREATE TABLE IF NOT EXISTS doc_shot_ref (
  id                    INTEGER PRIMARY KEY,
  biz_id                TEXT NOT NULL UNIQUE,
  shot_biz_id           TEXT NOT NULL,
  media_file_biz_id     TEXT NOT NULL,
  source_kind           TEXT NOT NULL
                        CHECK (source_kind IN ('import', 'shotVersion')),
  -- 来源版本 / 来源镜头（source_kind='shotVersion' 时有值）
  source_version_biz_id TEXT,
  source_shot_biz_id    TEXT,
  created_at            INTEGER NOT NULL,
  removed_at            INTEGER
);

CREATE INDEX IF NOT EXISTS doc_shot_ref_shot_idx
  ON doc_shot_ref(shot_biz_id, removed_at);

-- 同一镜头同一文件只保留一条有效参考（导入与「从其他镜头加入」都受此约束）
CREATE UNIQUE INDEX IF NOT EXISTS doc_shot_ref_media_uq
  ON doc_shot_ref(shot_biz_id, media_file_biz_id)
  WHERE removed_at IS NULL;
`
