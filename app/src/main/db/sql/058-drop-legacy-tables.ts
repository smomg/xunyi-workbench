/**
 * 迁移 58：删除已下线的旧流水线表。
 *
 * 前提：旧项目兼容已不再要求；旧 runtime 代码已删除。
 * 保留：doc_*、project、meta、seq、change_log、subject_seq、readable_id。
 *
 * 注意：
 *   · 旧表之间有外键，迁移必须 disableForeignKeys，按子表 → 父表顺序 DROP。
 *   · 不删历史迁移 001–057；新库仍按历史顺序建表，再由本迁移删掉。
 */
export const SQL_058_DROP_LEGACY_TABLES = `
DROP TABLE IF EXISTS split_plan_row;
DROP TABLE IF EXISTS subtitle_line;
DROP TABLE IF EXISTS cost_entry;
DROP TABLE IF EXISTS task;
DROP TABLE IF EXISTS mark;
DROP TABLE IF EXISTS artifact;
DROP TABLE IF EXISTS asset_set;
DROP TABLE IF EXISTS script_entity;
DROP TABLE IF EXISTS voice_profile;
DROP TABLE IF EXISTS scene;
DROP TABLE IF EXISTS segment;
DROP TABLE IF EXISTS shot;
DROP TABLE IF EXISTS anchor_view;
DROP TABLE IF EXISTS anchor;
DROP TABLE IF EXISTS candidate;
DROP TABLE IF EXISTS split_plan;
DROP TABLE IF EXISTS bible;
DROP TABLE IF EXISTS file_index;
DROP TABLE IF EXISTS maintenance_run;
DROP TABLE IF EXISTS route;
DROP TABLE IF EXISTS model;
DROP TABLE IF EXISTS connection;
DROP TABLE IF EXISTS tracked_item;
DROP TABLE IF EXISTS episode;

-- 旧主体类型的序列行一并清掉；新链只保留 doc_version / media_version
DELETE FROM subject_seq WHERE subject_type NOT IN ('doc_version', 'media_version');
`
