/**
 * 迁移 52：E-06 音色是拆镜输入（默认值来自角色 + 单镜覆盖）。
 *
 * 数据模型核实结论（不重复建表）：
 *   · 角色音色**参考样本**已存在：`doc_voice_reference`（迁移 35，一角色一条，指向 doc_media_file）；
 *   · 旧链路 `voice_profile`（迁移 001）是 legacy 表，按「集 + 角色编码」存描述与样本路径，本次不动；
 *   · 新链路缺的是两块数据位，各加一列（不加表）：
 *       - `doc_character.voice_profile_json`：角色级音色设定（默认值来源）
 *         形态 `{"description":"…","source":"manual|split","updatedAt":123}`；
 *       - `doc_shot.voice_cfg_json`：单镜覆盖
 *         形态 `{"description":"…","characterBizId":"CHAR_001","updatedAt":123}`；
 *         缺省 / 空对象 = 用角色默认。
 *
 * 硬约束 1（E-05）说明：`doc_shot.duration` 保持 REAL 可空 ——
 * 历史数据**不回填假值**，由领域层标记「待补时长」并在生成 / 交付前阻断。
 * 不在库里加 CHECK：见 001 约定「会演进/可残缺的数据不设 CHECK」，且加 CHECK 要重建表。
 */
export const SQL_052_VOICE_INPUT = `
ALTER TABLE doc_character ADD COLUMN voice_profile_json TEXT;
ALTER TABLE doc_shot ADD COLUMN voice_cfg_json TEXT;
`
