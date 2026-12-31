export const SQL_004_EPISODE_NAME = "-- 迁移 4：集可以有名字（序章 / 番外 / 上部 …）\n--   留空就显示「第 N 集」（由 ep_code 算）\nALTER TABLE episode ADD COLUMN name TEXT;\n"
