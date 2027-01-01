/**
 * UI-08 导入分镜。
 *
 * 流程：选择文件 → 复制原始文件 → 解析 → 校验 → 预览 → 用户确认 → 写入（§3.4 / §20.7）。
 * 支持：.md / .txt（按 Markdown 解析）、.json、.csv、.xlsx / .xls。
 *
 * 规则：
 *   · 原始文件复制到 imports/storyboard/<batchId>-<原名>，解析失败也保留；
 *   · 解析失败 / 错误行不写入正式分镜；
 *   · 重复（同分集同镜号）在预览中标记冲突，默认跳过，mode=overwrite 才更新；
 *   · CSV / XLSX 支持中文列名映射（镜头编号 / 画面描述 / 景别 / 运镜 / 时长 / 台词 / 角色 / 道具，
 *     以及分集 / 场次），按分集 + 场次分组；分集或场次在库里不存在时按列值新建。
 */

import { copyFileSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import * as XLSX from 'xlsx'
import type {
  WorkbenchImportPreview,
  WorkbenchImportReport,
  WorkbenchImportRow,
} from '@shared/ipc-contract'
import { WorkbenchError } from './shots.ts'
import { createEpisode, createScene, createShot, renameScene, updateShot } from './structure.ts'
import { addRef } from './refs.ts'
import { isShotDurationMissing } from '../../shared/shot-rules.ts'
import { parseMarkdown } from '../doc-import/markdown.ts'
import { parseJson } from '../doc-import/json.ts'
import { normalizeGuideEnumValue } from '../doc-import/guide-en-values.ts'
import type { ExchangeDoc, ExchangeObject } from '../doc-import/types.ts'
import mainI18n from '../i18n.ts'

const SUPPORTED_EXT = new Set(['.md', '.txt', '.json', '.csv', '.xlsx', '.xls'])
const MAX_BYTES = 8 * 1024 * 1024

interface FileDraft {
  fileName: string
  format: string
  storedRelPath: string | null
  status: 'parsed' | 'failed'
  message?: string
}

interface EpisodePlan {
  bizId: string | null
  newTitle: string | null
  newNumber: number | null
}

interface ScenePlan {
  bizId: string | null
  newName: string | null
  newNumber: number | null
  /** 已存在场次时要写入的 name（只有「场次名称」列给了才非空） */
  setName?: string | null
}

interface ImportRowInternal extends WorkbenchImportRow {
  episode: EpisodePlan
  scene: ScenePlan
  characterIds: string[]
  propIds: string[]
}

interface BatchState {
  root: string
  batchId: string
  files: FileDraft[]
  rows: ImportRowInternal[]
}

const batches = new Map<string, BatchState>()

function newBatchId(): string {
  return `SB_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

function formatOf(ext: string): string {
  return ext.replace(/^\./, '').toLowerCase()
}

function copyOriginal(root: string, batchId: string, filePath: string): string | null {
  try {
    const original = basename(filePath)
    const safe = original.replace(/[\\/:*?"<>|]/g, '_')
    const relPath = `imports/storyboard/${batchId}-${safe}`
    const dir = join(root, 'imports', 'storyboard')
    mkdirSync(dir, { recursive: true })
    const dest = join(root, ...relPath.split('/'))
    copyFileSync(filePath, dest)
    if (statSync(dest).size > MAX_BYTES) return relPath
    return relPath
  } catch {
    return null
  }
}

// ------------------------------------------------------------
// 中文列名映射
// ------------------------------------------------------------

type FieldKey =
  | 'shotNumber'
  | 'description'
  | 'shotSize'
  | 'cameraMovement'
  | 'duration'
  | 'dialogue'
  | 'characters'
  | 'props'
  | 'episode'
  | 'scene'
  | 'sceneName'

const HEADER_ALIASES: Record<string, FieldKey> = {
  镜头编号: 'shotNumber',
  镜号: 'shotNumber',
  编号: 'shotNumber',
  镜头号: 'shotNumber',
  shotnumber: 'shotNumber',
  shot_number: 'shotNumber',
  shotid: 'shotNumber',
  shot_id: 'shotNumber',
  id: 'shotNumber',

  画面描述: 'description',
  镜头描述: 'description',
  描述: 'description',
  画面: 'description',
  description: 'description',
  shotdescription: 'description',
  shot_description: 'description',
  prompt: 'description',

  景别: 'shotSize',
  shotsize: 'shotSize',
  shot_size: 'shotSize',

  运镜: 'cameraMovement',
  运镜方式: 'cameraMovement',
  镜头运动: 'cameraMovement',
  镜头移动: 'cameraMovement',
  cameramovement: 'cameraMovement',
  camera_movement: 'cameraMovement',

  时长: 'duration',
  镜头时长: 'duration',
  秒数: 'duration',
  duration: 'duration',

  台词: 'dialogue',
  对白: 'dialogue',
  dialogue: 'dialogue',

  角色: 'characters',
  人物: 'characters',
  characters: 'characters',
  character: 'characters',

  道具: 'props',
  props: 'props',
  prop: 'props',

  分集: 'episode',
  分集编号: 'episode',
  集数: 'episode',
  episode: 'episode',
  episodenumber: 'episode',
  episode_number: 'episode',

  场次: 'scene',
  场次编号: 'scene',
  场号: 'scene',
  scene: 'scene',
  scenenumber: 'scene',
  scene_number: 'scene',

  // 迁移 32：独立的「场次名称」列（有就用，没写在「场次」列时自动生成）
  场次名称: 'sceneName',
  场次名: 'sceneName',
  scenename: 'sceneName',
  scene_name: 'sceneName',
}

function normalizeHeader(s: string): string {
  return String(s).trim().toLowerCase().replace(/[\s_\-—:：()（）/]+/g, '')
}

function fieldOfHeader(header: string): FieldKey | null {
  return HEADER_ALIASES[normalizeHeader(header)] ?? null
}

// ------------------------------------------------------------
// CSV / XLSX 表格
// ------------------------------------------------------------

function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++ }
        else quoted = false
      } else cell += ch
      continue
    }
    if (ch === '"') { quoted = true; continue }
    if (ch === ',') { row.push(cell); cell = ''; continue }
    if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; continue }
    cell += ch
  }
  if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row) }
  return rows.filter((r) => r.some((v) => String(v).trim() !== ''))
}

function parseTable(buffer: Buffer, ext: string): { sheets: string[][][] } {
  if (ext === '.csv') return { sheets: [parseCsv(buffer.toString('utf8'))] }
  let wb: XLSX.WorkBook
  try {
    wb = XLSX.read(buffer, { type: 'buffer', bookVBA: false, bookFiles: false })
  } catch (e) {
    throw new Error(
      mainI18n.t('mainWorkbenchOps.import.excelParseFailed', { error: (e as Error).message }),
    )
  }
  const sheets: string[][][] = []
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name]
    if (!ws) continue
    const raw = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '', raw: true })
    const rows = raw
      .map((r) => (Array.isArray(r) ? r.map((v) => (v === null || v === undefined ? '' : String(v))) : []))
      .filter((r) => r.some((v) => String(v).trim() !== ''))
    if (rows.length > 0) sheets.push(rows)
  }
  return { sheets }
}

interface ParsedTableRow {
  rowNo: number
  values: Partial<Record<FieldKey, string>>
}

function tableRowsToRecords(rows: string[][]): ParsedTableRow[] {
  const header = rows[0] ?? []
  const map = new Map<number, FieldKey>()
  for (let c = 0; c < header.length; c++) {
    const f = fieldOfHeader(header[c])
    if (f) map.set(c, f)
  }
  if (![...map.values()].includes('shotNumber')) {
    throw new Error(mainI18n.t('mainWorkbenchOps.import.missingShotNumberColumn'))
  }
  const out: ParsedTableRow[] = []
  for (let r = 1; r < rows.length; r++) {
    const values: Partial<Record<FieldKey, string>> = {}
    for (const [c, f] of map) {
      const v = String(rows[r][c] ?? '').trim()
      if (v) values[f] = v
    }
    if (Object.keys(values).length === 0) continue
    out.push({ rowNo: r + 1, values })
  }
  return out
}

// ------------------------------------------------------------
// 目标分集 / 场次解析
// ------------------------------------------------------------

function findEpisode(db: DatabaseSync, raw: string): { bizId: string; number: number } | null {
  const text = raw.trim()
  if (!text) return null
  const byId = db
    .prepare(`SELECT biz_id, episode_number FROM doc_episode WHERE biz_id = ? AND deleted_at IS NULL`)
    .get(text) as { biz_id: string; episode_number: number } | undefined
  if (byId) return { bizId: String(byId.biz_id), number: Number(byId.episode_number) }
  const m = /(?:EP)?\s*(\d+)/i.exec(text)
  if (m) {
    const n = Number(m[1])
    const byNo = db
      .prepare(`SELECT biz_id, episode_number FROM doc_episode WHERE episode_number = ? AND deleted_at IS NULL`)
      .get(n) as { biz_id: string; episode_number: number } | undefined
    if (byNo) return { bizId: String(byNo.biz_id), number: Number(byNo.episode_number) }
  }
  const byTitle = db
    .prepare(`SELECT biz_id, episode_number FROM doc_episode WHERE title = ? AND deleted_at IS NULL`)
    .get(text) as { biz_id: string; episode_number: number } | undefined
  if (byTitle) return { bizId: String(byTitle.biz_id), number: Number(byTitle.episode_number) }
  return null
}

function findScene(
  db: DatabaseSync,
  episodeBizId: string,
  raw: string,
): { bizId: string; number: number | null } | null {
  const text = raw.trim()
  if (!text) return null
  const byId = db
    .prepare(
      `SELECT biz_id, scene_number FROM doc_scene_occurrence
       WHERE biz_id = ? AND episode_biz_id = ? AND deleted_at IS NULL`,
    )
    .get(text, episodeBizId) as { biz_id: string; scene_number: number | null } | undefined
  if (byId) return { bizId: String(byId.biz_id), number: byId.scene_number === null ? null : Number(byId.scene_number) }
  const m = /(\d+)/.exec(text)
  if (m) {
    const byNo = db
      .prepare(
        `SELECT biz_id, scene_number FROM doc_scene_occurrence
         WHERE episode_biz_id = ? AND scene_number = ? AND deleted_at IS NULL`,
      )
      .get(episodeBizId, Number(m[1])) as { biz_id: string; scene_number: number | null } | undefined
    if (byNo) {
      return { bizId: String(byNo.biz_id), number: byNo.scene_number === null ? null : Number(byNo.scene_number) }
    }
  }
  const byName = db
    .prepare(
      `SELECT biz_id, scene_number FROM doc_scene_occurrence
       WHERE episode_biz_id = ? AND deleted_at IS NULL
         AND (name = ? OR location_description = ?)`,
    )
    .get(episodeBizId, text, text) as { biz_id: string; scene_number: number | null } | undefined
  if (byName) return { bizId: String(byName.biz_id), number: byName.scene_number === null ? null : Number(byName.scene_number) }
  return null
}

function findShotByNumber(db: DatabaseSync, episodeBizId: string, shotNumber: number): string | null {
  const row = db
    .prepare(
      `SELECT biz_id FROM doc_shot
       WHERE episode_biz_id = ? AND shot_number = ? AND deleted_at IS NULL LIMIT 1`,
    )
    .get(episodeBizId, shotNumber) as { biz_id?: string } | undefined
  return row?.biz_id ? String(row.biz_id) : null
}

function namesToIds(
  db: DatabaseSync,
  table: 'doc_character' | 'doc_prop',
  names: string[],
): { ids: string[]; missing: string[] } {
  const ids: string[] = []
  const missing: string[] = []
  for (const name of names) {
    const row = db
      .prepare(`SELECT biz_id FROM ${table} WHERE name = ? AND deleted_at IS NULL LIMIT 1`)
      .get(name) as { biz_id?: string } | undefined
    if (row?.biz_id) ids.push(String(row.biz_id))
    else missing.push(name)
  }
  return { ids: [...new Set(ids)], missing }
}

function splitNames(raw: string | undefined): string[] {
  return String(raw ?? '')
    .split(/[,，、;；/]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

// ------------------------------------------------------------
// 解析入口
// ------------------------------------------------------------

interface RawDraft {
  sourceRow: number
  values: Partial<Record<FieldKey, string>>
}

function parseFile(
  filePath: string,
  buffer: Buffer,
): { rows: RawDraft[]; format: string } {
  const ext = extname(filePath).toLowerCase()
  if (ext === '.csv' || ext === '.xlsx' || ext === '.xls') {
    const { sheets } = parseTable(buffer, ext)
    if (sheets.length === 0) throw new Error(mainI18n.t('mainWorkbenchOps.import.noSheets'))
    const rows: RawDraft[] = []
    for (const sheet of sheets) {
      const records = tableRowsToRecords(sheet)
      for (const r of records) rows.push({ sourceRow: r.rowNo, values: r.values })
    }
    return { rows, format: formatOf(ext) }
  }

  const text = buffer.toString('utf8')
  if (ext === '.json') {
    let doc: ExchangeDoc | null = null
    try {
      doc = parseJson(text)
    } catch {
      doc = null
    }
    if (doc && doc.shots.length > 0) {
      return { rows: exchangeRows(doc.shots), format: 'json' }
    }
    // 允许根节点是数组 / { shots: [...] } 的中文键 JSON
    let root: unknown
    try {
      root = JSON.parse(text.replace(/^\uFEFF/, ''))
    } catch (e) {
      throw new Error(
        mainI18n.t('mainWorkbenchOps.import.jsonParseFailed', { error: (e as Error).message }),
      )
    }
    const list = Array.isArray(root)
      ? root
      : root && typeof root === 'object' && Array.isArray((root as { shots?: unknown }).shots)
        ? (root as { shots: unknown[] }).shots
        : []
    const rows: RawDraft[] = []
    list.forEach((item, i) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return
      const values: Partial<Record<FieldKey, string>> = {}
      for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
        const f = fieldOfHeader(k)
        if (f) values[f] = String(v ?? '')
      }
      rows.push({ sourceRow: i + 1, values })
    })
    if (rows.length === 0) throw new Error(mainI18n.t('mainWorkbenchOps.import.jsonNoShots'))
    return { rows, format: 'json' }
  }

  const doc = parseMarkdown(text)
  if (doc.shots.length === 0) {
    throw new Error(mainI18n.t('mainWorkbenchOps.import.markdownNoShots'))
  }
  return { rows: exchangeRows(doc.shots), format: formatOf(ext) }
}

function exchangeRows(shots: ExchangeObject[]): RawDraft[] {
  return shots.map((s, i) => {
    const f = s.fields as Record<string, unknown>
    const values: Partial<Record<FieldKey, string>> = {
      shotNumber: String(f.shot_number ?? s.id),
      description: String(f.shot_description ?? ''),
      shotSize: String(f.shot_size ?? ''),
      cameraMovement: String(f.camera_movement ?? ''),
      duration: f.duration === undefined ? '' : String(f.duration),
      dialogue: String(f.dialogue ?? ''),
      characters: Array.isArray(f.characters) ? f.characters.join('、') : '',
      props: Array.isArray(f.props) ? f.props.join('、') : '',
      episode: String(f.episode_biz_id ?? ''),
      scene: String(f.scene_occurrence_biz_id ?? ''),
    }
    return { sourceRow: i + 1, values }
  })
}

// ------------------------------------------------------------
// 预览 / 提交
// ------------------------------------------------------------

export function previewImport(
  db: DatabaseSync,
  root: string,
  req: {
    filePaths: string[]
    episodeBizId?: string
    sceneOccurrenceBizId?: string
  },
): WorkbenchImportPreview {
  const paths = [...new Set((req.filePaths ?? []).map((p) => String(p ?? '').trim()).filter(Boolean))]
  if (paths.length === 0) {
    throw new WorkbenchError('noFiles', mainI18n.t('mainWorkbenchOps.import.noFiles'))
  }

  const fallbackEpisode = req.episodeBizId?.trim() ?? ''
  const fallbackScene = req.sceneOccurrenceBizId?.trim() ?? ''
  if (fallbackEpisode) {
    const ep = db
      .prepare(`SELECT biz_id FROM doc_episode WHERE biz_id = ? AND deleted_at IS NULL`)
      .get(fallbackEpisode)
    if (!ep) {
      throw new WorkbenchError(
        'episodeNotFound',
        mainI18n.t('mainWorkbenchOps.import.episodeNotFound', { episodeBizId: fallbackEpisode }),
      )
    }
  }
  if (fallbackScene) {
    const sc = db
      .prepare(`SELECT biz_id, episode_biz_id FROM doc_scene_occurrence WHERE biz_id = ? AND deleted_at IS NULL`)
      .get(fallbackScene) as { biz_id: string; episode_biz_id: string } | undefined
    if (!sc) {
      throw new WorkbenchError(
        'sceneNotFound',
        mainI18n.t('mainWorkbenchOps.import.sceneNotFound', {
          sceneOccurrenceBizId: fallbackScene,
        }),
      )
    }
    if (fallbackEpisode && String(sc.episode_biz_id) !== fallbackEpisode) {
      throw new WorkbenchError(
        'sceneNotInEpisode',
        mainI18n.t('mainWorkbenchOps.import.sceneNotInEpisode'),
      )
    }
  }

  const batchId = newBatchId()
  const files: FileDraft[] = []
  const rows: ImportRowInternal[] = []

  for (const filePath of paths) {
    const fileName = basename(filePath)
    const ext = extname(filePath).toLowerCase()
    const format = formatOf(ext)
    const storedRelPath = copyOriginal(root, batchId, filePath)

    if (!SUPPORTED_EXT.has(ext)) {
      files.push({
        fileName,
        format,
        storedRelPath,
        status: 'failed',
        message: mainI18n.t('mainWorkbenchOps.import.unsupportedFormat', {
          ext: ext || mainI18n.t('mainWorkbenchOps.shared.noExtension'),
        }),
      })
      continue
    }

    let buffer: Buffer
    try {
      buffer = readFileSync(filePath)
    } catch (e) {
      files.push({
        fileName,
        format,
        storedRelPath,
        status: 'failed',
        message: mainI18n.t('mainWorkbenchOps.import.readFailed', {
          error: (e as Error).message,
        }),
      })
      continue
    }
    if (buffer.byteLength > MAX_BYTES) {
      files.push({
        fileName,
        format,
        storedRelPath,
        status: 'failed',
        message: mainI18n.t('mainWorkbenchOps.import.fileTooLarge', {
          mb: MAX_BYTES / 1024 / 1024,
        }),
      })
      continue
    }

    try {
      const parsed = parseFile(filePath, buffer)
      if (parsed.rows.length === 0) {
        throw new Error(mainI18n.t('mainWorkbenchOps.import.noShotRows'))
      }
      files.push({ fileName, format: parsed.format, storedRelPath, status: 'parsed' })
      for (const raw of parsed.rows) {
        rows.push(resolveRow(db, raw, {
          fallbackEpisode,
          fallbackScene,
        }))
      }
    } catch (e) {
      files.push({ fileName, format, storedRelPath, status: 'failed', message: (e as Error).message })
    }
  }

  // 同一批内重复镜号：后出现的那行标 error，避免自己和自己冲突
  const seen = new Set<string>()
  for (const row of rows) {
    if (row.status === 'error') continue
    const key = `${row.episode.bizId ?? `new:${row.episode.newTitle}:${row.episode.newNumber}`}|${row.shotNumber}`
    if (seen.has(key)) {
      row.status = 'error'
      row.messages.push(mainI18n.t('mainWorkbenchOps.import.duplicateShotNumberInBatch'))
    } else {
      seen.add(key)
    }
  }

  const summary = {
    newCount: rows.filter((r) => r.status === 'new').length,
    conflictCount: rows.filter((r) => r.status === 'conflict').length,
    errorCount: rows.filter((r) => r.status === 'error').length,
    total: rows.length,
  }

  batches.set(batchId, { root, batchId, files, rows })
  return {
    batchId,
    files,
    rows: rows.map(publicRow),
    summary,
  }
}

function resolveRow(
  db: DatabaseSync,
  raw: RawDraft,
  fallback: { fallbackEpisode: string; fallbackScene: string },
): ImportRowInternal {
  const messages: string[] = []
  const values = raw.values
  const shotRaw = String(values.shotNumber ?? '').trim()
  const shotNumber = Number(shotRaw)
  const validNumber = Number.isInteger(shotNumber) && shotNumber > 0

  const description = String(values.description ?? '').trim()
  /*
   * 硬约束 1（E-05）：拆镜导入 = 台词与时长必须同时给出。
   * 缺时长 / 0 / 负数 / 非数字一律是**错误行**，不按「未提供」放过去 ——
   * 否则会产出没有时长的镜头，下游排轴与视频时长全部失去依据。
   */
  const durationMissing = values.duration === undefined || values.duration === ''
  const duration = durationMissing ? null : Number(values.duration)
  const invalidDuration = !durationMissing
    && (duration === null || !Number.isFinite(duration) || duration <= 0)

  // ---- 分集 ----
  let episode: EpisodePlan = { bizId: null, newTitle: null, newNumber: null }
  const episodeRaw = String(values.episode ?? '').trim()
  if (episodeRaw) {
    const hit = findEpisode(db, episodeRaw)
    if (hit) {
      episode = { bizId: hit.bizId, newTitle: null, newNumber: null }
    } else {
      const m = /(?:EP)?\s*(\d+)/i.exec(episodeRaw)
      episode = {
        bizId: null,
        newTitle: m ? null : episodeRaw,
        newNumber: m ? Number(m[1]) : null,
      }
      messages.push(
        mainI18n.t('mainWorkbenchOps.import.episodeWillBeCreated', { episode: episodeRaw }),
      )
    }
  } else if (fallback.fallbackEpisode) {
    const hit = findEpisode(db, fallback.fallbackEpisode)
    episode = hit
      ? { bizId: hit.bizId, newTitle: null, newNumber: null }
      : { bizId: fallback.fallbackEpisode, newTitle: null, newNumber: null }
  } else {
    messages.push(mainI18n.t('mainWorkbenchOps.import.episodeUnspecified'))
  }

  // ---- 场次 ----
  let scene: ScenePlan = { bizId: null, newName: null, newNumber: null }
  const sceneRaw = String(values.scene ?? '').trim()
  const sceneNameRaw = String(values.sceneName ?? '').trim()
  const sceneKey = sceneRaw || sceneNameRaw
  if (sceneKey && episode.bizId) {
    const hit = findScene(db, episode.bizId, sceneKey)
    if (hit) {
      scene = { bizId: hit.bizId, newName: null, newNumber: null, setName: sceneNameRaw || null }
    } else {
      const m = /(\d+)/.exec(sceneKey)
      scene = { bizId: null, newName: sceneNameRaw || sceneRaw, newNumber: m ? Number(m[1]) : null }
      messages.push(
        mainI18n.t('mainWorkbenchOps.import.sceneWillBeCreated', { scene: sceneKey }),
      )
    }
  } else if (sceneKey && !episode.bizId) {
    messages.push(mainI18n.t('mainWorkbenchOps.import.sceneDeferred'))
    const m = /(\d+)/.exec(sceneKey)
    scene = { bizId: null, newName: sceneNameRaw || sceneRaw, newNumber: m ? Number(m[1]) : null }
  } else if (!sceneKey && fallback.fallbackScene) {
    const hit = findScene(db, fallback.fallbackEpisode, fallback.fallbackScene)
    scene = hit
      ? { bizId: hit.bizId, newName: null, newNumber: null }
      : { bizId: fallback.fallbackScene, newName: null, newNumber: null }
  } else if (!sceneKey) {
    messages.push(mainI18n.t('mainWorkbenchOps.import.sceneUnspecified'))
  }

  const characters = splitNames(values.characters)
  const props = splitNames(values.props)
  const charResolved = namesToIds(db, 'doc_character', characters)
  const propResolved = namesToIds(db, 'doc_prop', props)
  for (const name of charResolved.missing) {
    messages.push(mainI18n.t('mainWorkbenchOps.import.characterMissing', { name }))
  }
  for (const name of propResolved.missing) {
    messages.push(mainI18n.t('mainWorkbenchOps.import.propMissing', { name }))
  }

  let status: WorkbenchImportRow['status'] = 'new'
  if (!validNumber) {
    status = 'error'
    messages.push(mainI18n.t('mainWorkbenchOps.import.shotNumberMustBePositive'))
  }
  if (durationMissing) {
    status = 'error'
    messages.push(mainI18n.t('mainWorkbenchOps.import.durationMissing'))
  } else if (invalidDuration) {
    status = 'error'
    messages.push(
      mainI18n.t('mainWorkbenchOps.import.invalidDuration', { raw: String(values.duration) }),
    )
  }
  if (!episode.bizId && !episode.newTitle && episode.newNumber === null) {
    status = 'error'
  }
  if (!scene.bizId && !scene.newName && scene.newNumber === null) {
    status = 'error'
  }
  if (status === 'new' && episode.bizId) {
    const existing = findShotByNumber(db, episode.bizId, validNumber ? shotNumber : 0)
    if (existing) {
      status = 'conflict'
      messages.push(
        mainI18n.t('mainWorkbenchOps.import.shotNumberConflict', { shotNumber, existing }),
      )
    }
  }

  return {
    index: raw.sourceRow,
    episodeLabel: episode.bizId
      ? (() => {
        const row = db.prepare(`SELECT episode_number FROM doc_episode WHERE biz_id = ?`).get(episode.bizId) as
          | { episode_number?: number }
          | undefined
        return mainI18n.t('mainWorkbenchOps.shared.episodeLabel', {
          episode: String(Number(row?.episode_number ?? 0)).padStart(2, '0'),
        })
      })()
      : mainI18n.t('mainWorkbenchOps.import.episodeLabelNew', {
        label: episode.newTitle ?? (episode.newNumber ?? ''),
      }),
    sceneLabel: scene.bizId
      ? (() => {
        const row = db.prepare(`SELECT scene_number, name, location_description FROM doc_scene_occurrence WHERE biz_id = ?`).get(scene.bizId) as
          | { scene_number?: number | null; name?: string | null; location_description?: string | null }
          | undefined
        const shown = String(row?.name ?? row?.location_description ?? '')
        return mainI18n.t('mainWorkbenchOps.import.sceneLabelExisting', {
          scene: String(Number(row?.scene_number ?? 0)).padStart(2, '0'),
          name: shown,
        }).trim()
      })()
      : mainI18n.t('mainWorkbenchOps.import.sceneLabelNew', {
        label: scene.newName ?? (scene.newNumber ?? ''),
      }),
    shotNumber: validNumber ? shotNumber : 0,
    description,
    // English Guide Package 的景别 / 运镜枚举 → 现有中文规范值；中文与未知值原样。
    shotSize: values.shotSize
      ? normalizeGuideEnumValue('shot_size', values.shotSize)
      : null,
    cameraMovement: values.cameraMovement
      ? normalizeGuideEnumValue('camera_movement', values.cameraMovement)
      : null,
    duration: invalidDuration ? null : duration,
    dialogue: values.dialogue || null,
    characters,
    props,
    status,
    messages,
    episode,
    scene,
    characterIds: charResolved.ids,
    propIds: propResolved.ids,
  }
}

function publicRow(row: ImportRowInternal): WorkbenchImportRow {
  return {
    index: row.index,
    episodeLabel: row.episodeLabel,
    sceneLabel: row.sceneLabel,
    shotNumber: row.shotNumber,
    description: row.description,
    shotSize: row.shotSize,
    cameraMovement: row.cameraMovement,
    duration: row.duration,
    dialogue: row.dialogue,
    characters: row.characters,
    props: row.props,
    status: row.status,
    messages: row.messages,
  }
}

export function commitImport(
  db: DatabaseSync,
  root: string,
  req: { batchId: string; mode?: 'skip' | 'overwrite' },
): WorkbenchImportReport {
  const state = batches.get(req.batchId)
  if (!state || state.root !== root) {
    throw new WorkbenchError(
      'importBatchNotFound',
      mainI18n.t('mainWorkbenchOps.import.previewExpired'),
    )
  }
  const mode = req.mode === 'overwrite' ? 'overwrite' : 'skip'
  const report: WorkbenchImportReport = { created: 0, updated: 0, skipped: 0, errors: [] }

  const episodeMap = new Map<string, string>()
  const sceneMap = new Map<string, string>()
  /** 已存在的场次被「场次名称」列改名：同一批同一个场次只写一次 */
  const renamedScenes = new Set<string>()

  for (const row of state.rows) {
    if (row.status === 'error') {
      // 预览判错的行在提交时也要明确报出来（不能只显示「跳过」让人以为没这回事）
      report.errors.push({
        row: row.index,
        message: row.messages.join(mainI18n.t('mainWorkbenchOps.import.messageJoinSeparator'))
          || mainI18n.t('mainWorkbenchOps.import.rowRejected'),
      })
      report.skipped += 1
      continue
    }
    // 写库前再拦一次（预览之后也可能被改）：拆镜导入不允许无时长镜头
    if (isShotDurationMissing(row.duration)) {
      report.errors.push({
        row: row.index,
        message: mainI18n.t('mainWorkbenchOps.import.durationMissingRow', {
          shotNumber: row.shotNumber,
        }),
      })
      report.skipped += 1
      continue
    }
    if (row.status === 'conflict' && mode !== 'overwrite') {
      report.skipped += 1
      continue
    }
    try {
      // 解析 / 新建分集
      let episodeBizId = row.episode.bizId ?? ''
      if (!episodeBizId) {
        const key = `ep:${row.episode.newTitle ?? ''}:${row.episode.newNumber ?? ''}`
        episodeBizId = episodeMap.get(key) ?? ''
        if (!episodeBizId) {
          const created = createEpisode(db, {
            ...(row.episode.newTitle ? { title: row.episode.newTitle } : {}),
            ...(row.episode.newNumber ? { episodeNumber: row.episode.newNumber } : {}),
          })
          episodeBizId = created.episodeBizId
          episodeMap.set(key, episodeBizId)
        }
      }

      // 解析 / 新建场次
      let sceneBizId = row.scene.bizId ?? ''
      if (!sceneBizId) {
        const key = `sc:${episodeBizId}:${row.scene.newName ?? ''}:${row.scene.newNumber ?? ''}`
        sceneBizId = sceneMap.get(key) ?? ''
        if (!sceneBizId) {
          const created = createScene(db, {
            episodeBizId,
            ...(row.scene.newName ? { name: row.scene.newName } : {}),
            ...(row.scene.newNumber ? { sceneNumber: row.scene.newNumber } : {}),
          })
          sceneBizId = created.sceneOccurrenceBizId
          sceneMap.set(key, sceneBizId)
        }
      }

      // 已存在的场次：显式给了「场次名称」列才改名（新建走 createScene 的 name）
      if (sceneBizId && row.scene.setName && !renamedScenes.has(sceneBizId)) {
        const cur = db
          .prepare(`SELECT name FROM doc_scene_occurrence WHERE biz_id = ?`)
          .get(sceneBizId) as { name?: string | null } | undefined
        if (String(cur?.name ?? '') !== row.scene.setName) {
          renameScene(db, { sceneOccurrenceBizId: sceneBizId, name: row.scene.setName })
        }
        renamedScenes.add(sceneBizId)
      }

      if (row.status === 'conflict' && mode === 'overwrite') {
        const existing = findShotByNumber(db, episodeBizId, row.shotNumber)
        if (!existing) {
          throw new Error(
            mainI18n.t('mainWorkbenchOps.import.conflictRowMissingExisting', {
              shotNumber: row.shotNumber,
            }),
          )
        }
        updateShot(db, {
          shotBizId: existing,
          fields: {
            sceneOccurrenceBizId: sceneBizId,
            description: row.description,
            shotSize: row.shotSize,
            cameraMovement: row.cameraMovement,
            duration: row.duration,
            dialogue: row.dialogue,
          },
        })
        for (const id of row.characterIds) addRef(db, { shotBizId: existing, kind: 'character', assetBizId: id })
        for (const id of row.propIds) addRef(db, { shotBizId: existing, kind: 'prop', assetBizId: id })
        report.updated += 1
        continue
      }

      const created = createShot(db, {
        episodeBizId,
        sceneOccurrenceBizId: sceneBizId,
        shotNumber: row.shotNumber,
      })
      updateShot(db, {
        shotBizId: created.shotBizId,
        fields: {
          description: row.description,
          shotSize: row.shotSize,
          cameraMovement: row.cameraMovement,
          duration: row.duration,
          dialogue: row.dialogue,
        },
      })
      for (const id of row.characterIds) {
        addRef(db, { shotBizId: created.shotBizId, kind: 'character', assetBizId: id })
      }
      for (const id of row.propIds) {
        addRef(db, { shotBizId: created.shotBizId, kind: 'prop', assetBizId: id })
      }
      report.created += 1
    } catch (e) {
      report.errors.push({ row: row.index, message: (e as Error).message })
      report.skipped += 1
    }
  }

  batches.delete(req.batchId)
  return report
}

/** 测试 / 诊断：当前内存里待确认的批次数（不参与业务） */
export function pendingImportBatches(): number {
  return batches.size
}
