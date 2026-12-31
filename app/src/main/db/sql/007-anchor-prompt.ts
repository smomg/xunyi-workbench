export const SQL_007_ANCHOR_PROMPT = "-- 迁移 7：锚点可以有自己的提示词（覆盖\"描述 + 固定画风\"的默认拼装）\nALTER TABLE anchor ADD COLUMN prompt_override TEXT;\n"
