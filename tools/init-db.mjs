// 建库并自检
// 用法：node tools/init-db.mjs [目标路径]
//   默认在项目根生成 project.db

import { DatabaseSync } from 'node:sqlite';
import { readFileSync, existsSync, rmSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const dbPath = resolve(root, process.argv[2] ?? 'project.db');
const schemaPath = resolve(root, 'schema.sql');

if (!existsSync(schemaPath)) {
  console.error('找不到 schema.sql：' + schemaPath);
  process.exit(1);
}

if (existsSync(dbPath) && process.argv.includes('--fresh')) {
  rmSync(dbPath, { force: true });
  rmSync(dbPath + '-wal', { force: true });
  rmSync(dbPath + '-shm', { force: true });
}

const db = new DatabaseSync(dbPath);
db.exec(readFileSync(schemaPath, 'utf8'));

const q = (sql) => db.prepare(sql).all();
const tables = q("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
const views  = q("SELECT name FROM sqlite_master WHERE type='view'  ORDER BY name");
const idx    = q("SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name");
const fk     = q('PRAGMA foreign_key_check');
const integ  = q('PRAGMA integrity_check');

console.log('库：' + dbPath);
console.log('表 (' + tables.length + ')：' + tables.map(r => r.name).join(', '));
console.log('视图 (' + views.length + ')：' + views.map(r => r.name).join(', '));
console.log('索引 (' + idx.length + ')');
console.log('外键检查：' + (fk.length === 0 ? 'OK' : '失败 ' + fk.length + ' 处'));
console.log('完整性：' + (integ[0]?.integrity_check ?? '?'));

// 冒烟：插一条最小链路，验证约束与视图
try {
  const now = Date.now();
  db.exec('BEGIN');
  db.prepare("INSERT INTO episode(ep_code,order_idx,created_at) VALUES('ep01',1,?)").run(now);
  const ep = db.prepare('SELECT id FROM episode WHERE ep_code=?').get('ep01');

  db.prepare(`INSERT INTO segment(episode_id,scene_no,order_idx,text) VALUES(?,1,10,?)`)
    .run(ep.id, '女主转过身，看向休眠舱里的男人，眼神复杂。');

  db.prepare(`INSERT INTO shot(episode_id,code,order_idx,scene_no,shot_size,duration,prompt,dialogue,state,created_at,updated_at)
              VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
    .run(ep.id, 'S001', 10, 1, '中景', 5.0, '女主转身回头，缓慢推镜', '我等你很久了。', 'S1', now, now);

  const shot = db.prepare('SELECT id FROM shot WHERE code=?').get('S001');

  db.prepare(`INSERT INTO candidate(subject_type,subject_id,version,content_hash,rel_path,status,params_json,source,cost,created_at)
              VALUES('video',?,1,?,?,'ok',?, 'generated', 6.0, ?)`)
    .run(shot.id, 'deadbeef', '04_抽卡/ep01/S001/v001.mp4', '{"model":"seedance-2.0"}', now);

  db.prepare(`INSERT INTO cost_entry(episode_id,shot_id,stage,amount,estimated,at)
              VALUES(?,?,'video',6.0,0,?)`).run(ep.id, shot.id, now);

  const board = db.prepare('SELECT * FROM v_shot_board').all();
  const prog  = db.prepare('SELECT * FROM v_episode_progress').all();
  db.exec('ROLLBACK');
  console.log('冒烟：镜头看板 ' + board.length + ' 行 · 集进度 ' + prog.length + ' 行 · 约束全部通过');
} catch (e) {
  try { db.exec('ROLLBACK'); } catch {}
  console.error('冒烟失败：' + e.message);
  db.close();
  process.exit(1);
}

db.close();
console.log('完成。');
