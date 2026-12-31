/**
 * 迁移 20：场景 / 道具换成专用槽位，旧 key 改名过去。
 *
 * 改名表（与领域层 normalizeAppearance 的 LEGACY_KEYS 一致）：
 *   场景 form→layout · costume→material · marks→details · mood→atmosphere
 *   道具 form→size   · costume→material · marks→detail   · mood→state
 *
 * 每对两步：目标 key 不存在时把旧值搬过去；然后无条件删掉旧 key。
 * 目标 key 已存在 → 保留目标值（绝不覆盖用户新填的内容）。
 * 场景 / 道具没有 head / hair 槽，这两个旧 key 残留的直接删掉。
 * 只动 kind='scene' / 'prop' 的行；角色外观由迁移 18 / 19 管。
 */
export const SQL_020_SCENE_PROP_SLOTS = `-- 场景：form → layout
UPDATE anchor
SET appearance_json = json_set(
  json_remove(appearance_json, '$.form'),
  '$.layout',
  json_extract(appearance_json, '$.form')
)
WHERE kind = 'scene'
  AND json_extract(appearance_json, '$.form') IS NOT NULL
  AND json_extract(appearance_json, '$.layout') IS NULL;

UPDATE anchor
SET appearance_json = json_remove(appearance_json, '$.form')
WHERE kind = 'scene'
  AND json_extract(appearance_json, '$.form') IS NOT NULL;

-- 场景：costume → material
UPDATE anchor
SET appearance_json = json_set(
  json_remove(appearance_json, '$.costume'),
  '$.material',
  json_extract(appearance_json, '$.costume')
)
WHERE kind = 'scene'
  AND json_extract(appearance_json, '$.costume') IS NOT NULL
  AND json_extract(appearance_json, '$.material') IS NULL;

UPDATE anchor
SET appearance_json = json_remove(appearance_json, '$.costume')
WHERE kind = 'scene'
  AND json_extract(appearance_json, '$.costume') IS NOT NULL;

-- 场景：marks → details
UPDATE anchor
SET appearance_json = json_set(
  json_remove(appearance_json, '$.marks'),
  '$.details',
  json_extract(appearance_json, '$.marks')
)
WHERE kind = 'scene'
  AND json_extract(appearance_json, '$.marks') IS NOT NULL
  AND json_extract(appearance_json, '$.details') IS NULL;

UPDATE anchor
SET appearance_json = json_remove(appearance_json, '$.marks')
WHERE kind = 'scene'
  AND json_extract(appearance_json, '$.marks') IS NOT NULL;

-- 场景：mood → atmosphere
UPDATE anchor
SET appearance_json = json_set(
  json_remove(appearance_json, '$.mood'),
  '$.atmosphere',
  json_extract(appearance_json, '$.mood')
)
WHERE kind = 'scene'
  AND json_extract(appearance_json, '$.mood') IS NOT NULL
  AND json_extract(appearance_json, '$.atmosphere') IS NULL;

UPDATE anchor
SET appearance_json = json_remove(appearance_json, '$.mood')
WHERE kind = 'scene'
  AND json_extract(appearance_json, '$.mood') IS NOT NULL;

-- 道具：form → size
UPDATE anchor
SET appearance_json = json_set(
  json_remove(appearance_json, '$.form'),
  '$.size',
  json_extract(appearance_json, '$.form')
)
WHERE kind = 'prop'
  AND json_extract(appearance_json, '$.form') IS NOT NULL
  AND json_extract(appearance_json, '$.size') IS NULL;

UPDATE anchor
SET appearance_json = json_remove(appearance_json, '$.form')
WHERE kind = 'prop'
  AND json_extract(appearance_json, '$.form') IS NOT NULL;

-- 道具：costume → material
UPDATE anchor
SET appearance_json = json_set(
  json_remove(appearance_json, '$.costume'),
  '$.material',
  json_extract(appearance_json, '$.costume')
)
WHERE kind = 'prop'
  AND json_extract(appearance_json, '$.costume') IS NOT NULL
  AND json_extract(appearance_json, '$.material') IS NULL;

UPDATE anchor
SET appearance_json = json_remove(appearance_json, '$.costume')
WHERE kind = 'prop'
  AND json_extract(appearance_json, '$.costume') IS NOT NULL;

-- 道具：marks → detail
UPDATE anchor
SET appearance_json = json_set(
  json_remove(appearance_json, '$.marks'),
  '$.detail',
  json_extract(appearance_json, '$.marks')
)
WHERE kind = 'prop'
  AND json_extract(appearance_json, '$.marks') IS NOT NULL
  AND json_extract(appearance_json, '$.detail') IS NULL;

UPDATE anchor
SET appearance_json = json_remove(appearance_json, '$.marks')
WHERE kind = 'prop'
  AND json_extract(appearance_json, '$.marks') IS NOT NULL;

-- 道具：mood → state
UPDATE anchor
SET appearance_json = json_set(
  json_remove(appearance_json, '$.mood'),
  '$.state',
  json_extract(appearance_json, '$.mood')
)
WHERE kind = 'prop'
  AND json_extract(appearance_json, '$.mood') IS NOT NULL
  AND json_extract(appearance_json, '$.state') IS NULL;

UPDATE anchor
SET appearance_json = json_remove(appearance_json, '$.mood')
WHERE kind = 'prop'
  AND json_extract(appearance_json, '$.mood') IS NOT NULL;

-- 场景 / 道具没有 head / hair 槽：旧数据里残留的直接删掉
UPDATE anchor
SET appearance_json = json_remove(appearance_json, '$.head', '$.hair')
WHERE kind IN ('scene', 'prop')
  AND (json_extract(appearance_json, '$.head') IS NOT NULL
    OR json_extract(appearance_json, '$.hair') IS NOT NULL);
`
