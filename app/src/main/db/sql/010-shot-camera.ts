export const SQL_010_SHOT_CAMERA = "-- 迁移 10：镜头加“运镜”字段（九宫格/图生视频要用）\nALTER TABLE shot ADD COLUMN camera TEXT;\n"
