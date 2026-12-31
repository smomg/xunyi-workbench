#!/usr/bin/env node
/**
 * 库体检：打印 schema 版本、对象计数、各实体表行数。
 * 用法：node scripts/db-info.mjs [工程目录]
 */

import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(process.argv[2] ?? join(import.meta.dirname, '..', '.smoke-project'))
const file = join(root, 'project.db')

if (!existsSync(file)) {
  console.error('找不到 ' + file)
  process.exit(1)
}

const db = new DatabaseSync(file)
const objs = db
  .prepare(`SELECT type, COUNT(*) AS n FROM sqlite_master WHERE type IN ('table','view','index') GROUP BY type ORDER BY type`)
  .all()

const ver = db.prepare(`SELECT value FROM meta WHERE key='schema_version'`).get()
const name = db.prepare(`SELECT name FROM project WHERE id=1`).get()

console.log('库：' + file)
console.log('schema_version：' + (ver?.value ?? '（无）'))
console.log('项目名：' + (name?.name ?? '（无）'))
console.log('对象：' + objs.map((r) => `${r.type}=${r.n}`).join('  '))

const TABLES = ['episode', 'segment', 'split_plan', 'shot', 'anchor', 'voice_profile', 'candidate', 'file_index', 'subtitle_line', 'task', 'cost_entry', 'artifact', 'maintenance_run']
console.log('')
console.log('行数：')
for (const t of TABLES) {
  try {
    const r = db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()
    console.log('  ' + t.padEnd(16) + r.n)
  } catch (e) {
    console.log('  ' + t.padEnd(16) + '（缺表：' + (e).message + '）')
  }
}

db.close()
