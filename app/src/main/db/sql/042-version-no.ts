/**
 * 迁移 42：R-046 版本号唯一发号器 —— 媒体版本持久化 version_no。
 *
 * 四件事：
 *   ① `doc_media_version` 增 `version_no INTEGER NOT NULL DEFAULT 0`；
 *   ② 按 (asset_type, asset_biz_id, media_kind, id) 顺序回填 1..N
 *      —— 同组内 id 升序就是"当年创建的先后"，与旧 UI 的数组下标一致；
 *   ③ 加 `UNIQUE(asset_type, asset_biz_id, media_kind, version_no)`
 *      （SQLite 不能 ALTER TABLE 加约束，用唯一索引表达同一约束）；
 *   ④ 把两条序列写进 `subject_seq`，避免升级后从 1 重发号撞上历史行：
 *      · media_version → `<assetType>:<assetBizId>:<mediaKind>`，next = max+1
 *      · doc_version   → `<category>:<bizId>`，next = max+1（写入口改走 allocVersion）
 *
 * 版本号只增不减：迁移只做回填与序列起点，不回收、不重排历史。
 * `doc_media_version` 没有被任何表外键引用，因此不需要 disableForeignKeys。
 */
export const SQL_042_VERSION_NO = `
-- ------------------------------------------------------------
-- 1. 持久化版本号
-- ------------------------------------------------------------
ALTER TABLE doc_media_version ADD COLUMN version_no INTEGER NOT NULL DEFAULT 0;

-- 2. 回填：同 (asset_type, asset_biz_id, media_kind) 内按 id 升序 1..N
UPDATE doc_media_version
SET version_no = (
  SELECT COUNT(*)
  FROM doc_media_version x
  WHERE x.asset_type = doc_media_version.asset_type
    AND x.asset_biz_id = doc_media_version.asset_biz_id
    AND x.media_kind = doc_media_version.media_kind
    AND x.id <= doc_media_version.id
);

-- 3. 同一实体的同一媒体类别内版本号不重复（= UNIQUE 约束）
CREATE UNIQUE INDEX IF NOT EXISTS doc_media_version_no_uq
  ON doc_media_version(asset_type, asset_biz_id, media_kind, version_no);

-- ------------------------------------------------------------
-- 4. 唯一发号器起点（R-046）
--    升级库从既有最大版本 +1 继续；新库没有历史行，则不写序列（allocVersion 从 1 起）
-- ------------------------------------------------------------
INSERT INTO subject_seq(subject_type, subject_id, next_val)
SELECT 'media_version',
       asset_type || ':' || asset_biz_id || ':' || media_kind,
       MAX(version_no) + 1
FROM doc_media_version
GROUP BY asset_type, asset_biz_id, media_kind;

INSERT INTO subject_seq(subject_type, subject_id, next_val)
SELECT 'doc_version',
       object_category || ':' || object_biz_id,
       MAX(version_no) + 1
FROM doc_version
GROUP BY object_category, object_biz_id;
`
