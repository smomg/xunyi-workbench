export const SQL_013_EPISODE_SCRIPT_FILE = "-- 迁移 13：记下这一集剧本对应的文件（01_剧本/EPxxx.md）\nALTER TABLE episode ADD COLUMN script_file TEXT;\n"
