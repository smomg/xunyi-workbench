export const SQL_015_ANCHOR_PROJECT = `-- 迁移 15：锚点从「集级」升为「项目级」（全剧一套，同 kind + 同名唯一）
--
-- 原来：每集一套锚点，换集后同一角色要重做一次
-- 现在：全剧一套；旧的按 kind+alias 合并，候选图重新挂到合并后的锚点上
--
-- 关键顺序：
--   ① 先建 anchor_project，把旧锚点按 kind+alias 合并进去
--   ② 候选的 version 先按旧锚点 id 拉开临时偏移，避免重挂时撞唯一约束
--      （(subject_type, subject_id, version) 是 UNIQUE；两个旧锚点的 v001 合并后会同键）
--   ③ 换 subject_id → ④ 按 (created_at, id) 重排 1..n
--   ⑤ subject_seq 里旧的 candidate:anchor 序列随锚点 id 一起重挂

CREATE TABLE IF NOT EXISTS anchor_project (
  id                  INTEGER PRIMARY KEY,
  kind                TEXT NOT NULL,
  code                TEXT NOT NULL,
  alias               TEXT NOT NULL,
  chosen_candidate_id INTEGER REFERENCES candidate(id) ON DELETE SET NULL,
  prompt_override     TEXT,
  created_at          INTEGER NOT NULL,
  UNIQUE (kind, alias)
);

INSERT INTO anchor_project(kind, code, alias, chosen_candidate_id, prompt_override, created_at)
SELECT
  kind,
  MIN(code),
  alias,
  MAX(chosen_candidate_id),
  MAX(prompt_override),
  MIN(created_at)
FROM anchor
GROUP BY kind, alias;

-- (a) 给 anchor 候选的 version 加临时偏移，避开唯一约束。
--     偏移量按旧锚点 id 区分：同一旧锚点内仍互不相同，不同旧锚点之间也不会撞。
UPDATE candidate
SET version = version + 100000 * subject_id
WHERE subject_type = 'anchor';

-- (b) 把 subject_id 换成合并后的锚点 id（按 kind + alias 关联）
UPDATE candidate
SET subject_id = (
  SELECT ap.id FROM anchor_project ap
  JOIN anchor a ON a.id = candidate.subject_id
  WHERE ap.kind = a.kind AND ap.alias = a.alias
)
WHERE subject_type = 'anchor'
  AND subject_id IN (SELECT id FROM anchor);

-- (c) 按 (subject_id, created_at, id) 重排 version 为 1..n
UPDATE candidate
SET version = (
  SELECT COUNT(*) FROM candidate c2
  WHERE c2.subject_type = 'anchor'
    AND c2.subject_id = candidate.subject_id
    AND (c2.created_at < candidate.created_at
      OR (c2.created_at = candidate.created_at AND c2.id <= candidate.id))
)
WHERE subject_type = 'anchor';

DROP TABLE IF EXISTS anchor;
ALTER TABLE anchor_project RENAME TO anchor;
CREATE INDEX IF NOT EXISTS idx_anchor_kind ON anchor(kind);

-- (d) subject_seq 重挂：先删掉指向已合并旧锚点的序列行，再给每个新锚点写一行。
--     next_val = max(version)+1（没有候选就 1）—— 版本号永不复用。
DELETE FROM subject_seq
WHERE subject_type = 'candidate:anchor'
  AND subject_id NOT IN (SELECT id FROM anchor);

INSERT OR REPLACE INTO subject_seq(subject_type, subject_id, next_val)
SELECT 'candidate:anchor', a.id,
  COALESCE((SELECT MAX(version) + 1 FROM candidate c
            WHERE c.subject_type = 'anchor' AND c.subject_id = a.id), 1)
FROM anchor a;
`
