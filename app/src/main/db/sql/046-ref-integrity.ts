/**
 * 迁移 46：资料引用完整性触发器（设计《05-数据库完整性治理》§2 D1 / §4 第 3 步）。
 *
 * `doc_*` 之间用 `biz_id` 裸引用，迁移 21 明确「引用完整性由领域层保证」，没有 FK。
 * 这里用触发器兜住「直接写 SQL 也写不进指向不存在对象的引用」：
 *
 *   表 / 列                           → 目标表
 *   doc_shot.episode_biz_id           → doc_episode
 *   doc_shot.scene_occurrence_biz_id  → doc_scene_occurrence（可空）
 *   doc_shot.scene_biz_id             → doc_scene（可空）
 *   doc_script.episode_biz_id         → doc_episode（可空）
 *   doc_scene_occurrence.episode_biz_id → doc_episode
 *   doc_scene_occurrence.scene_biz_id → doc_scene（可空）
 *   doc_prompt.owner_type + owner_biz_id → project / episode / character / scene / prop / shot
 *   doc_relationship（按 relation_kind）
 *       character_relation：source → 角色，target → 角色
 *       shot_character    ：source → 镜头，target → 角色
 *       shot_prop         ：source → 镜头，target → 道具
 *   doc_issue.object_type + object_biz_id（可空）→ 对应资料表（映射不到的类型不校验）
 *   doc_media_usage（按 target_type）
 *       shot → doc_shot；job → doc_job；result → doc_job_result；asset 不校验（无类型表）
 *
 * 只要求「被引用行**存在**」，**不要求未删**（设计 §2 D1 第 2 条）：
 * 软删保留历史，子引用仍然有效；页面按 alive helper 过滤，孤儿由 `project.refCheck` 报告。
 *
 * 本迁移**不校验存量**（CREATE TRIGGER 不扫表）：库里已有孤儿也能升级成功，
 * 升级结果里附 `refCheck` 样本（见 db/migrations.ts）。
 *
 * 语句里 `IF NOT EXISTS` 让迁移可重跑；每条触发器只报一种原因，错误信息能直接给用户看。
 * SQLite 的 RAISE 只收字符串字面量，所以错误信息不带具体 biz_id（样本在 refCheck 里）。
 */
export const SQL_046_REF_INTEGRITY = `
-- ------------------------------------------------------------
-- 1. doc_shot
-- ------------------------------------------------------------
CREATE TRIGGER IF NOT EXISTS doc_ref_check_shot_episode_ins
BEFORE INSERT ON doc_shot
WHEN NOT EXISTS (SELECT 1 FROM doc_episode WHERE biz_id = NEW.episode_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_shot.episode_biz_id 引用的集不存在（doc_episode 无此 biz_id）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_shot_episode_upd
BEFORE UPDATE OF episode_biz_id ON doc_shot
WHEN NOT EXISTS (SELECT 1 FROM doc_episode WHERE biz_id = NEW.episode_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_shot.episode_biz_id 引用的集不存在（doc_episode 无此 biz_id）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_shot_scene_occurrence_ins
BEFORE INSERT ON doc_shot
WHEN NEW.scene_occurrence_biz_id IS NOT NULL
 AND NEW.scene_occurrence_biz_id <> ''
 AND NOT EXISTS (SELECT 1 FROM doc_scene_occurrence WHERE biz_id = NEW.scene_occurrence_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_shot.scene_occurrence_biz_id 引用的场次不存在（doc_scene_occurrence 无此 biz_id）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_shot_scene_occurrence_upd
BEFORE UPDATE OF scene_occurrence_biz_id ON doc_shot
WHEN NEW.scene_occurrence_biz_id IS NOT NULL
 AND NEW.scene_occurrence_biz_id <> ''
 AND NOT EXISTS (SELECT 1 FROM doc_scene_occurrence WHERE biz_id = NEW.scene_occurrence_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_shot.scene_occurrence_biz_id 引用的场次不存在（doc_scene_occurrence 无此 biz_id）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_shot_scene_ins
BEFORE INSERT ON doc_shot
WHEN NEW.scene_biz_id IS NOT NULL
 AND NEW.scene_biz_id <> ''
 AND NOT EXISTS (SELECT 1 FROM doc_scene WHERE biz_id = NEW.scene_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_shot.scene_biz_id 引用的场景不存在（doc_scene 无此 biz_id）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_shot_scene_upd
BEFORE UPDATE OF scene_biz_id ON doc_shot
WHEN NEW.scene_biz_id IS NOT NULL
 AND NEW.scene_biz_id <> ''
 AND NOT EXISTS (SELECT 1 FROM doc_scene WHERE biz_id = NEW.scene_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_shot.scene_biz_id 引用的场景不存在（doc_scene 无此 biz_id）');
END;

-- ------------------------------------------------------------
-- 2. doc_script
-- ------------------------------------------------------------
CREATE TRIGGER IF NOT EXISTS doc_ref_check_script_episode_ins
BEFORE INSERT ON doc_script
WHEN NEW.episode_biz_id IS NOT NULL
 AND NEW.episode_biz_id <> ''
 AND NOT EXISTS (SELECT 1 FROM doc_episode WHERE biz_id = NEW.episode_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_script.episode_biz_id 引用的集不存在（doc_episode 无此 biz_id）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_script_episode_upd
BEFORE UPDATE OF episode_biz_id ON doc_script
WHEN NEW.episode_biz_id IS NOT NULL
 AND NEW.episode_biz_id <> ''
 AND NOT EXISTS (SELECT 1 FROM doc_episode WHERE biz_id = NEW.episode_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_script.episode_biz_id 引用的集不存在（doc_episode 无此 biz_id）');
END;

-- ------------------------------------------------------------
-- 3. doc_scene_occurrence
-- ------------------------------------------------------------
CREATE TRIGGER IF NOT EXISTS doc_ref_check_scene_occurrence_episode_ins
BEFORE INSERT ON doc_scene_occurrence
WHEN NEW.episode_biz_id IS NOT NULL
 AND NEW.episode_biz_id <> ''
 AND NOT EXISTS (SELECT 1 FROM doc_episode WHERE biz_id = NEW.episode_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_scene_occurrence.episode_biz_id 引用的集不存在（doc_episode 无此 biz_id）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_scene_occurrence_episode_upd
BEFORE UPDATE OF episode_biz_id ON doc_scene_occurrence
WHEN NEW.episode_biz_id IS NOT NULL
 AND NEW.episode_biz_id <> ''
 AND NOT EXISTS (SELECT 1 FROM doc_episode WHERE biz_id = NEW.episode_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_scene_occurrence.episode_biz_id 引用的集不存在（doc_episode 无此 biz_id）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_scene_occurrence_scene_ins
BEFORE INSERT ON doc_scene_occurrence
WHEN NEW.scene_biz_id IS NOT NULL
 AND NEW.scene_biz_id <> ''
 AND NOT EXISTS (SELECT 1 FROM doc_scene WHERE biz_id = NEW.scene_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_scene_occurrence.scene_biz_id 引用的场景不存在（doc_scene 无此 biz_id）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_scene_occurrence_scene_upd
BEFORE UPDATE OF scene_biz_id ON doc_scene_occurrence
WHEN NEW.scene_biz_id IS NOT NULL
 AND NEW.scene_biz_id <> ''
 AND NOT EXISTS (SELECT 1 FROM doc_scene WHERE biz_id = NEW.scene_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_scene_occurrence.scene_biz_id 引用的场景不存在（doc_scene 无此 biz_id）');
END;

-- ------------------------------------------------------------
-- 4. doc_prompt：owner_type + owner_biz_id
--    owner_type 大小写按导入校验的口径容忍（lower/trim），取值仍只有 6 种。
-- ------------------------------------------------------------
CREATE TRIGGER IF NOT EXISTS doc_ref_check_prompt_owner_ins
BEFORE INSERT ON doc_prompt
WHEN NOT EXISTS (
  SELECT 1 FROM doc_project_info t
   WHERE lower(trim(NEW.owner_type)) = 'project' AND t.biz_id = NEW.owner_biz_id
  UNION ALL
  SELECT 1 FROM doc_episode t
   WHERE lower(trim(NEW.owner_type)) = 'episode' AND t.biz_id = NEW.owner_biz_id
  UNION ALL
  SELECT 1 FROM doc_character t
   WHERE lower(trim(NEW.owner_type)) = 'character' AND t.biz_id = NEW.owner_biz_id
  UNION ALL
  SELECT 1 FROM doc_scene t
   WHERE lower(trim(NEW.owner_type)) = 'scene' AND t.biz_id = NEW.owner_biz_id
  UNION ALL
  SELECT 1 FROM doc_prop t
   WHERE lower(trim(NEW.owner_type)) = 'prop' AND t.biz_id = NEW.owner_biz_id
  UNION ALL
  SELECT 1 FROM doc_shot t
   WHERE lower(trim(NEW.owner_type)) = 'shot' AND t.biz_id = NEW.owner_biz_id
)
BEGIN
  SELECT RAISE(ABORT, 'doc_prompt.owner_biz_id 引用的所有者不存在（按 owner_type 查对应资料表）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_prompt_owner_upd
BEFORE UPDATE OF owner_type, owner_biz_id ON doc_prompt
WHEN NOT EXISTS (
  SELECT 1 FROM doc_project_info t
   WHERE lower(trim(NEW.owner_type)) = 'project' AND t.biz_id = NEW.owner_biz_id
  UNION ALL
  SELECT 1 FROM doc_episode t
   WHERE lower(trim(NEW.owner_type)) = 'episode' AND t.biz_id = NEW.owner_biz_id
  UNION ALL
  SELECT 1 FROM doc_character t
   WHERE lower(trim(NEW.owner_type)) = 'character' AND t.biz_id = NEW.owner_biz_id
  UNION ALL
  SELECT 1 FROM doc_scene t
   WHERE lower(trim(NEW.owner_type)) = 'scene' AND t.biz_id = NEW.owner_biz_id
  UNION ALL
  SELECT 1 FROM doc_prop t
   WHERE lower(trim(NEW.owner_type)) = 'prop' AND t.biz_id = NEW.owner_biz_id
  UNION ALL
  SELECT 1 FROM doc_shot t
   WHERE lower(trim(NEW.owner_type)) = 'shot' AND t.biz_id = NEW.owner_biz_id
)
BEGIN
  SELECT RAISE(ABORT, 'doc_prompt.owner_biz_id 引用的所有者不存在（按 owner_type 查对应资料表）');
END;

-- ------------------------------------------------------------
-- 5. doc_relationship：按 relation_kind 映射两端
-- ------------------------------------------------------------
CREATE TRIGGER IF NOT EXISTS doc_ref_check_relationship_character_source_ins
BEFORE INSERT ON doc_relationship
WHEN NEW.relation_kind = 'character_relation'
 AND NOT EXISTS (SELECT 1 FROM doc_character WHERE biz_id = NEW.source_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_relationship.source_biz_id 引用的角色不存在（character_relation）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_relationship_character_source_upd
BEFORE UPDATE OF relation_kind, source_biz_id ON doc_relationship
WHEN NEW.relation_kind = 'character_relation'
 AND NOT EXISTS (SELECT 1 FROM doc_character WHERE biz_id = NEW.source_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_relationship.source_biz_id 引用的角色不存在（character_relation）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_relationship_character_target_ins
BEFORE INSERT ON doc_relationship
WHEN NEW.relation_kind = 'character_relation'
 AND NOT EXISTS (SELECT 1 FROM doc_character WHERE biz_id = NEW.target_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_relationship.target_biz_id 引用的角色不存在（character_relation）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_relationship_character_target_upd
BEFORE UPDATE OF relation_kind, target_biz_id ON doc_relationship
WHEN NEW.relation_kind = 'character_relation'
 AND NOT EXISTS (SELECT 1 FROM doc_character WHERE biz_id = NEW.target_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_relationship.target_biz_id 引用的角色不存在（character_relation）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_relationship_shot_character_source_ins
BEFORE INSERT ON doc_relationship
WHEN NEW.relation_kind = 'shot_character'
 AND NOT EXISTS (SELECT 1 FROM doc_shot WHERE biz_id = NEW.source_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_relationship.source_biz_id 引用的镜头不存在（shot_character）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_relationship_shot_character_source_upd
BEFORE UPDATE OF relation_kind, source_biz_id ON doc_relationship
WHEN NEW.relation_kind = 'shot_character'
 AND NOT EXISTS (SELECT 1 FROM doc_shot WHERE biz_id = NEW.source_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_relationship.source_biz_id 引用的镜头不存在（shot_character）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_relationship_shot_character_target_ins
BEFORE INSERT ON doc_relationship
WHEN NEW.relation_kind = 'shot_character'
 AND NOT EXISTS (SELECT 1 FROM doc_character WHERE biz_id = NEW.target_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_relationship.target_biz_id 引用的角色不存在（shot_character）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_relationship_shot_character_target_upd
BEFORE UPDATE OF relation_kind, target_biz_id ON doc_relationship
WHEN NEW.relation_kind = 'shot_character'
 AND NOT EXISTS (SELECT 1 FROM doc_character WHERE biz_id = NEW.target_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_relationship.target_biz_id 引用的角色不存在（shot_character）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_relationship_shot_prop_source_ins
BEFORE INSERT ON doc_relationship
WHEN NEW.relation_kind = 'shot_prop'
 AND NOT EXISTS (SELECT 1 FROM doc_shot WHERE biz_id = NEW.source_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_relationship.source_biz_id 引用的镜头不存在（shot_prop）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_relationship_shot_prop_source_upd
BEFORE UPDATE OF relation_kind, source_biz_id ON doc_relationship
WHEN NEW.relation_kind = 'shot_prop'
 AND NOT EXISTS (SELECT 1 FROM doc_shot WHERE biz_id = NEW.source_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_relationship.source_biz_id 引用的镜头不存在（shot_prop）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_relationship_shot_prop_target_ins
BEFORE INSERT ON doc_relationship
WHEN NEW.relation_kind = 'shot_prop'
 AND NOT EXISTS (SELECT 1 FROM doc_prop WHERE biz_id = NEW.target_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_relationship.target_biz_id 引用的道具不存在（shot_prop）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_relationship_shot_prop_target_upd
BEFORE UPDATE OF relation_kind, target_biz_id ON doc_relationship
WHEN NEW.relation_kind = 'shot_prop'
 AND NOT EXISTS (SELECT 1 FROM doc_prop WHERE biz_id = NEW.target_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_relationship.target_biz_id 引用的道具不存在（shot_prop）');
END;

-- ------------------------------------------------------------
-- 6. doc_issue：object_type + object_biz_id（可空）
--    object_type 大小写按导入校验的口径容忍；值集合见 DocObjectType（11 种）。
--    映射不到的类型**不校验**（无法确定目标表，不新增业务语义；交给 refCheck 报告）。
-- ------------------------------------------------------------
CREATE TRIGGER IF NOT EXISTS doc_ref_check_issue_object_ins
BEFORE INSERT ON doc_issue
WHEN NEW.object_biz_id IS NOT NULL
 AND NEW.object_biz_id <> ''
 AND lower(trim(NEW.object_type)) IN (
   'project', 'episode', 'script', 'scene', 'sceneoccurrence', 'scene_occurrence',
   'character', 'prop', 'shot', 'prompt', 'relationship', 'issue'
 )
 AND NOT EXISTS (
  SELECT 1 FROM doc_project_info t
   WHERE lower(trim(NEW.object_type)) = 'project' AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_episode t
   WHERE lower(trim(NEW.object_type)) = 'episode' AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_script t
   WHERE lower(trim(NEW.object_type)) = 'script' AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_scene t
   WHERE lower(trim(NEW.object_type)) = 'scene' AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_scene_occurrence t
   WHERE lower(trim(NEW.object_type)) IN ('sceneoccurrence', 'scene_occurrence')
     AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_character t
   WHERE lower(trim(NEW.object_type)) = 'character' AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_prop t
   WHERE lower(trim(NEW.object_type)) = 'prop' AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_shot t
   WHERE lower(trim(NEW.object_type)) = 'shot' AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_prompt t
   WHERE lower(trim(NEW.object_type)) = 'prompt' AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_relationship t
   WHERE lower(trim(NEW.object_type)) = 'relationship' AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_issue t
   WHERE lower(trim(NEW.object_type)) = 'issue' AND t.biz_id = NEW.object_biz_id
)
BEGIN
  SELECT RAISE(ABORT, 'doc_issue.object_biz_id 指向的对象不存在（按 object_type 查对应资料表）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_issue_object_upd
BEFORE UPDATE OF object_type, object_biz_id ON doc_issue
WHEN NEW.object_biz_id IS NOT NULL
 AND NEW.object_biz_id <> ''
 AND lower(trim(NEW.object_type)) IN (
   'project', 'episode', 'script', 'scene', 'sceneoccurrence', 'scene_occurrence',
   'character', 'prop', 'shot', 'prompt', 'relationship', 'issue'
 )
 AND NOT EXISTS (
  SELECT 1 FROM doc_project_info t
   WHERE lower(trim(NEW.object_type)) = 'project' AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_episode t
   WHERE lower(trim(NEW.object_type)) = 'episode' AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_script t
   WHERE lower(trim(NEW.object_type)) = 'script' AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_scene t
   WHERE lower(trim(NEW.object_type)) = 'scene' AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_scene_occurrence t
   WHERE lower(trim(NEW.object_type)) IN ('sceneoccurrence', 'scene_occurrence')
     AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_character t
   WHERE lower(trim(NEW.object_type)) = 'character' AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_prop t
   WHERE lower(trim(NEW.object_type)) = 'prop' AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_shot t
   WHERE lower(trim(NEW.object_type)) = 'shot' AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_prompt t
   WHERE lower(trim(NEW.object_type)) = 'prompt' AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_relationship t
   WHERE lower(trim(NEW.object_type)) = 'relationship' AND t.biz_id = NEW.object_biz_id
  UNION ALL
  SELECT 1 FROM doc_issue t
   WHERE lower(trim(NEW.object_type)) = 'issue' AND t.biz_id = NEW.object_biz_id
)
BEGIN
  SELECT RAISE(ABORT, 'doc_issue.object_biz_id 指向的对象不存在（按 object_type 查对应资料表）');
END;

-- ------------------------------------------------------------
-- 7. doc_media_usage：按 target_type 映射
--    asset 没有对应对象表，**不校验**（设计 §2 D1 第 1 条最后一项）。
-- ------------------------------------------------------------
CREATE TRIGGER IF NOT EXISTS doc_ref_check_media_usage_shot_ins
BEFORE INSERT ON doc_media_usage
WHEN lower(trim(NEW.target_type)) = 'shot'
 AND NOT EXISTS (SELECT 1 FROM doc_shot WHERE biz_id = NEW.target_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_media_usage.target_biz_id 引用的镜头不存在（target_type = shot）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_media_usage_shot_upd
BEFORE UPDATE OF target_type, target_biz_id ON doc_media_usage
WHEN lower(trim(NEW.target_type)) = 'shot'
 AND NOT EXISTS (SELECT 1 FROM doc_shot WHERE biz_id = NEW.target_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_media_usage.target_biz_id 引用的镜头不存在（target_type = shot）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_media_usage_job_ins
BEFORE INSERT ON doc_media_usage
WHEN lower(trim(NEW.target_type)) = 'job'
 AND NOT EXISTS (SELECT 1 FROM doc_job WHERE biz_id = NEW.target_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_media_usage.target_biz_id 引用的任务不存在（target_type = job）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_media_usage_job_upd
BEFORE UPDATE OF target_type, target_biz_id ON doc_media_usage
WHEN lower(trim(NEW.target_type)) = 'job'
 AND NOT EXISTS (SELECT 1 FROM doc_job WHERE biz_id = NEW.target_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_media_usage.target_biz_id 引用的任务不存在（target_type = job）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_media_usage_result_ins
BEFORE INSERT ON doc_media_usage
WHEN lower(trim(NEW.target_type)) = 'result'
 AND NOT EXISTS (SELECT 1 FROM doc_job_result WHERE biz_id = NEW.target_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_media_usage.target_biz_id 引用的任务结果不存在（target_type = result）');
END;

CREATE TRIGGER IF NOT EXISTS doc_ref_check_media_usage_result_upd
BEFORE UPDATE OF target_type, target_biz_id ON doc_media_usage
WHEN lower(trim(NEW.target_type)) = 'result'
 AND NOT EXISTS (SELECT 1 FROM doc_job_result WHERE biz_id = NEW.target_biz_id)
BEGIN
  SELECT RAISE(ABORT, 'doc_media_usage.target_biz_id 引用的任务结果不存在（target_type = result）');
END;
`
