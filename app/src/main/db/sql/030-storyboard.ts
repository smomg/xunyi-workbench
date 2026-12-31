/**
 * 迁移 30：UI-08 分镜工作台 —— 镜头级「当前使用图片」与「声音说明」。
 *
 * R-033：资产级「当前默认图片」与镜头级「当前使用图片」分开。
 * 镜头图片的 is_default 仍表示资产默认（旧链路批量出视频用），
 * 这里新增 current_use_media_version_biz_id 专存镜头级当前使用图片指针；
 * 指针只指向该镜头 adopted 的图片版本，不自动跟随采用/默认变化。
 *
 * doc_shot 没有声音说明列：`dialogue` 是台词、`narration` 是旁白、`notes` 是备注，
 * 都不是环境声 / 动作声。UI-08 §9.1 要求「声音说明」，按字段新增一列，不借用。
 */
export const SQL_030_STORYBOARD = `
ALTER TABLE doc_shot ADD COLUMN sound_note TEXT;
ALTER TABLE doc_shot ADD COLUMN current_use_media_version_biz_id TEXT;

CREATE INDEX IF NOT EXISTS doc_shot_scene_occurrence_idx
  ON doc_shot(scene_occurrence_biz_id);
CREATE INDEX IF NOT EXISTS doc_scene_occurrence_scene_idx
  ON doc_scene_occurrence(scene_biz_id);
`
