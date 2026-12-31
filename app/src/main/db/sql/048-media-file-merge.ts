/**
 * 迁移 48：按身份（sha256）合并重复媒体文件（设计《05》§2 D3 / 架构守则 4）。
 *
 * 前提：`doc_media_file.sha256` 相同即**同一身份**，`rel_path` 只是别名。
 * 存量库里同一个内容可能登记了多行（迁移 47 只报告、不加约束），这里一次性收口：
 *
 *   ① 迁移前备份 / WAL checkpoint 由迁移框架负责（`checkpointBefore` + `backupBeforeMigrate`）
 *   ② 找出 sha256 重复组，canonical = id 最小的行
 *   ③ 把所有引用方的 `media_file_biz_id` 从重复行改到 canonical：
 *        doc_media_version / doc_shot_ref / doc_voice_reference
 *      以及**任何**带 `media_file_biz_id TEXT` 列的普通表（扫 sqlite_master，不写死清单）
 *   ④ 每个被合并的重复行写一条 change_log（op=media-file-merge，before/after 记 from/to/rel_path/hash）
 *   ⑤ 删除重复的 doc_media_file 行；**磁盘文件不动**，被删行的 rel_path 变成孤儿别名（不自动删）
 *   ⑥ 建 UNIQUE INDEX doc_media_file_sha_uq ON doc_media_file(sha256)
 *
 * 异常直接 ABORT 并保留备份：
 *   · 同一 sha256 却内容长度（size）不同 —— 说明哈希碰撞/登记错误，不猜；
 *   · 任何 UPDATE/DELETE 违反唯一约束（如 doc_shot_ref 同镜头同文件已存在），事务整体回滚。
 *
 * 不新增业务语义：只改引用与重复行，不选默认、不改审核状态、不动文件、不写版本。
 */

import type { DatabaseSync } from 'node:sqlite'

interface MediaFileRow {
  id: number
  biz_id: string
  rel_path: string
  file_name: string
  size: number
  sha256: string
}

/** SQLite 标识符转义（表名来自 sqlite_master，不能直接拼） */
function ident(name: string): string {
  return '"' + String(name).replace(/"/g, '""') + '"'
}

/**
 * 扫出所有带 `media_file_biz_id TEXT` 列的普通表。
 * 表名 / 列名取自 sqlite_master 与 PRAGMA table_info，不写死；
 * 视图与 sqlite_ 内部表不参与（不能 UPDATE 视图）。
 */
export function mediaFileRefTables(db: DatabaseSync): string[] {
  const tables = db
    .prepare(
      `SELECT name FROM sqlite_master
        WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
        ORDER BY name`,
    )
    .all() as { name?: string }[]
  const out: string[] = []
  for (const t of tables) {
    const name = String(t.name ?? '')
    if (!name) continue
    const cols = db
      .prepare(`PRAGMA table_info(${ident(name)})`)
      .all() as { name?: string; type?: string }[]
    const hit = cols.some(
      (c) =>
        String(c.name ?? '') === 'media_file_biz_id'
        && String(c.type ?? '').toUpperCase().includes('TEXT'),
    )
    if (hit) out.push(name)
  }
  return out
}

function recordMerge(
  db: DatabaseSync,
  dup: MediaFileRow,
  canonical: MediaFileRow,
): void {
  db.prepare(
    `INSERT INTO change_log(at, actor, op, entity, entity_id, before_json, after_json, note)
     VALUES(?, 'system', 'media-file-merge', 'doc_media_file', ?, ?, ?, ?)`,
  ).run(
    Date.now(),
    dup.id,
    JSON.stringify({
      biz_id: dup.biz_id,
      rel_path: dup.rel_path,
      file_name: dup.file_name,
      size: Number(dup.size),
      sha256: dup.sha256,
    }),
    JSON.stringify({
      biz_id: canonical.biz_id,
      rel_path: canonical.rel_path,
      file_name: canonical.file_name,
      size: Number(canonical.size),
      sha256: canonical.sha256,
    }),
    `按 sha256 合并重复媒体文件：${dup.biz_id} → ${canonical.biz_id}（磁盘文件不动，旧 rel_path 成孤儿）`,
  )
}

/** 迁移 48 的数据动作。必须在迁移框架的单个事务里执行。 */
export function runMediaFileMerge(db: DatabaseSync): void {
  const refTables = mediaFileRefTables(db)
  const groups = db
    .prepare(
      `SELECT sha256
         FROM doc_media_file
        GROUP BY sha256
       HAVING COUNT(*) > 1
        ORDER BY MIN(id)`,
    )
    .all() as { sha256?: string | null }[]

  for (const g of groups) {
    const sha256 = String(g.sha256 ?? '')
    const rows = db
      .prepare(
        `SELECT id, biz_id, rel_path, file_name, size, sha256
           FROM doc_media_file
          WHERE sha256 = ?
          ORDER BY id`,
      )
      .all(sha256) as unknown as MediaFileRow[]
    if (rows.length < 2) continue

    // 同一 hash 必须同一内容长度；不同 = 哈希碰撞 / 登记错误，直接 ABORT（备份保留）
    const sizes = [...new Set(rows.map((r) => Number(r.size)))]
    if (sizes.length > 1) {
      throw new Error(
        `同一 sha256 但内容长度不同（sha256=${sha256}，size=${sizes.join(' / ')}）：` +
          '疑似哈希碰撞或登记错误，已中止迁移 48；迁移前备份保留',
      )
    }

    const canonical = rows[0]
    for (const dup of rows.slice(1)) {
      recordMerge(db, dup, canonical)

      for (const table of refTables) {
        if (table === 'doc_media_file') continue
        db.prepare(
          `UPDATE ${ident(table)}
              SET media_file_biz_id = ?
            WHERE media_file_biz_id = ?`,
        ).run(canonical.biz_id, dup.biz_id)
      }

      db.prepare(`DELETE FROM doc_media_file WHERE id = ?`).run(dup.id)
    }
  }

  // 唯一索引最后建：前面的合并把存量冲突全部收口
  db.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS doc_media_file_sha_uq
       ON doc_media_file(sha256)`,
  )
}
