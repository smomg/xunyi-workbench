/**
 * 迁移 17：项目级「定调」+ 锚点「派生视图」。
 *
 * ① project.style_json —— 全项目一套画面定调（题材/质感/光比/色彩/镜头语言/负面词）
 * ② candidate.view_kind —— 候选属于哪个视图；旧数据按锚点 kind 补默认视图
 * ③ anchor_view —— 每个（锚点, 视图）各自一份定版与提示词覆盖
 * ④ 旧 anchor.chosen_candidate_id / prompt_override 搬进默认视图，旧列保留不删（兼容）
 *
 * 默认视图：角色 → portrait，场景 → empty，道具 → hero。
 */
export const SQL_017_ANCHOR_VIEWS = `ALTER TABLE project ADD COLUMN style_json TEXT NOT NULL DEFAULT '{}';

ALTER TABLE candidate ADD COLUMN view_kind TEXT;

CREATE TABLE IF NOT EXISTS anchor_view (
  id                  INTEGER PRIMARY KEY,
  anchor_id           INTEGER NOT NULL REFERENCES anchor(id) ON DELETE CASCADE,
  kind                TEXT NOT NULL,
  chosen_candidate_id INTEGER REFERENCES candidate(id) ON DELETE SET NULL,
  prompt_override     TEXT,
  created_at          INTEGER NOT NULL,
  UNIQUE (anchor_id, kind)
);

UPDATE candidate
SET view_kind = (
  SELECT CASE a.kind
           WHEN 'character' THEN 'portrait'
           WHEN 'scene'     THEN 'empty'
           ELSE 'hero'
         END
  FROM anchor a
  WHERE a.id = candidate.subject_id
)
WHERE subject_type = 'anchor'
  AND view_kind IS NULL
  AND subject_id IN (SELECT id FROM anchor);

INSERT INTO anchor_view(anchor_id, kind, chosen_candidate_id, prompt_override, created_at)
SELECT a.id,
       CASE a.kind
         WHEN 'character' THEN 'portrait'
         WHEN 'scene'     THEN 'empty'
         ELSE 'hero'
       END,
       a.chosen_candidate_id,
       a.prompt_override,
       a.created_at
FROM anchor a;

UPDATE anchor SET prompt_override = NULL WHERE prompt_override IS NOT NULL;
`
