export const SQL_014_DROP_PROMPT = "-- 迁移 14：生成剧本下线，提示词资产表不再使用\nDROP TABLE IF EXISTS prompt_run;\nDROP TABLE IF EXISTS prompt_template;\n"
