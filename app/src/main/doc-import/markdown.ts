/**
 * Markdown 解析器 —— 以标题层级识别，不强制 Front Matter。
 *
 *   一级标题 = 文档名（可缺省）
 *   二级标题 = 对象类型（Project / Episode / Script / Character / Scene / Prop /
 *              SceneOccurrence / Shot / Prompt / Relationships / Issues，
 *              以及关系章节 CharacterRelations / AssetReferences /
 *              ShotCharacters / ShotProps）
 *   三级标题 = 对象 ID（TMP_… 或正式 ID；关系章节里的 REL_001 只作定位标记）
 *   正文     = `字段: 值`；代码围栏内原样收进当前字段，不做字段解析
 *
 * 围栏规则（E14-D §5.4）：外层围栏必须长于正文内部的反引号围栏；闭合围栏必须
 * 不短于开启围栏。未闭合的围栏属于结构错误（记入 doc.errors，预览里阻断该对象）。
 *
 * 带 YAML Front Matter 时，其中的 id / operation 优先（含 Project 的 ID）。
 * operation 原样保留在 `doc.meta.operation`，由 `import-mode.ts` 统一判定：
 * 无声明 = incremental；非法值在预览时直接报错（E-20），这里不静默改写。
 * `operation: clear` 的 clear_types / clear_ids 也原样保留，由 `clear.ts` 解析（E-34）。
 */

import type { DocObjectType, ExchangeDoc } from './types.ts'
import {
  canonicalId,
  createDoc,
  markProvided,
  normalizeObject,
  normalizeRelationRecord,
  pushObject,
  relationKindOfSection,
  type RelationKind,
} from './normalize.ts'
import { dedupeIssues, dedupeRelationships } from './json.ts'
import mainI18n from '../i18n.ts'

const DEFAULT_PROJECT_ID = 'PROJECT_001'

/**
 * 英文规范包在 visual_prompt 内用 `Hair:` / `Lighting:` 这类独立行列出细项。
 * 这些行在 Markdown 字段语法里看起来像新字段，实际必须继续属于 visual_prompt；
 * 否则会截断视觉提示词，甚至覆盖对象本身的 clothing / lighting 字段。
 */
const VISUAL_PROMPT_LABELS = new Set([
  'hair', 'face', 'gaze', 'temperament', 'build', 'clothing', 'accessories',
  'materials', 'furnishings', 'lighting', 'atmosphere', 'scale', 'viewpoint', 'consistency',
])

const TYPE_NAMES: Record<string, DocObjectType> = {
  project: 'Project',
  episode: 'Episode',
  episodes: 'Episode',
  script: 'Script',
  scripts: 'Script',
  character: 'Character',
  characters: 'Character',
  scene: 'Scene',
  scenes: 'Scene',
  prop: 'Prop',
  props: 'Prop',
  sceneoccurrence: 'SceneOccurrence',
  sceneoccurrences: 'SceneOccurrence',
  occurrence: 'SceneOccurrence',
  occurrences: 'SceneOccurrence',
  shot: 'Shot',
  shots: 'Shot',
  prompt: 'Prompt',
  prompts: 'Prompt',
  shotprompt: 'Prompt',
  shotprompts: 'Prompt',
  relationship: 'Relationship',
  relationships: 'Relationship',
  issue: 'Issue',
  issues: 'Issue',
}

const PROVIDED_KEY: Record<DocObjectType, string> = {
  Project: 'project',
  Episode: 'episodes',
  Script: 'scripts',
  Scene: 'scenes',
  SceneOccurrence: 'scene_occurrences',
  Character: 'characters',
  Prop: 'props',
  Shot: 'shots',
  Prompt: 'prompts',
  Relationship: 'relationships',
  Issue: 'issues',
}

function typeOfHeading(text: string): DocObjectType | null {
  const key = text.replace(/[\s_-]/g, '').toLowerCase()
  // v6 会写 `## Relationships · asset_reference`：按通用关系章节读，kind 由每条记录字段决定
  if (key.startsWith('relationships')) return 'Relationship'
  return TYPE_NAMES[key] ?? null
}

interface RawObject {
  type: DocObjectType
  id: string | null
  fields: Record<string, unknown>
  /** E14-D 关系章节：relation_kind 由章节名决定，`### REL_001` 只是定位标记 */
  relationKind?: RelationKind
}

interface FrontMatter {
  rest: string[]
  meta: Record<string, string>
}

function parseFrontMatter(lines: string[]): FrontMatter {
  const meta: Record<string, string> = {}
  if (lines.length === 0 || lines[0].trim() !== '---') return { rest: lines, meta }
  let end = -1
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') { end = i; break }
  }
  if (end < 0) return { rest: lines, meta }
  for (let i = 1; i < end; i++) {
    const m = /^([A-Za-z_][\w-]*)\s*[:：]\s*(.*)$/.exec(lines[i])
    if (m) meta[m[1].toLowerCase()] = m[2].trim()
  }
  return { rest: lines.slice(end + 1), meta }
}

/** 围栏行：返回反引号数量；不是纯围栏行（可带 info string）时 info 非空 */
function fenceInfo(line: string): { ticks: number; info: string } | null {
  const m = /^(`{3,})(.*)$/.exec(line)
  if (!m) return null
  return { ticks: m[1].length, info: m[2].trim() }
}

export function parseMarkdown(text: string): ExchangeDoc {
  const doc = createDoc({ format: 'md' })
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const { rest, meta } = parseFrontMatter(normalized.split('\n'))
  doc.meta.documentId = meta['id'] || undefined
  doc.meta.operation = meta['operation'] || undefined
  doc.meta.clearTypes = meta['clear_types'] || meta['cleartypes'] || undefined
  doc.meta.clearIds = meta['clear_ids'] || meta['clearids'] || undefined

  const raws: RawObject[] = []
  let section: DocObjectType | null = null
  let relationKind: RelationKind | null = null
  let current: RawObject | null = null
  let lastKey: string | null = null
  let inFence = false
  let fenceTicks = 0
  let fenceStartLine = 0
  let fenceObject: { type: DocObjectType; id: string | null; field: string | null } | null = null
  let sawHeading = false
  let projectHeadingId: string | null = null

  const findProject = (): RawObject | null => raws.find((r) => r.type === 'Project') ?? null

  /** 惰性建 Project：标题里给了 ID 就用它；Front Matter 的 id 优先 */
  const ensureProject = (idHint?: string): RawObject => {
    const existing = findProject()
    if (existing) {
      // E14-D：`## Project` 的字段先出现、`### TMP_PROJECT_001` 后出现时，
      // 用三级标题的 ID 覆盖占位的 PROJECT_001（不能当重复项目忽略）
      if (idHint && !doc.meta.documentId && existing.id === DEFAULT_PROJECT_ID) {
        existing.id = idHint
        projectHeadingId = idHint
      }
      if (idHint) projectHeadingId = projectHeadingId ?? idHint
      current = existing
      return existing
    }
    const p: RawObject = { type: 'Project', id: doc.meta.documentId ?? idHint ?? DEFAULT_PROJECT_ID, fields: {} }
    if (idHint) projectHeadingId = idHint
    raws.push(p)
    current = p
    lastKey = null
    return p
  }

  for (let lineIndex = 0; lineIndex < rest.length; lineIndex++) {
    const line = rest[lineIndex]
    const trimmed = line.trim()

    // ---- 围栏内：原样收进当前字段 ----
    if (inFence) {
      const fence = fenceInfo(trimmed)
      if (fence && fence.info === '' && fence.ticks >= fenceTicks) {
        inFence = false
        fenceTicks = 0
        continue
      }
      if (current && lastKey) {
        const cur = String(current.fields[lastKey] ?? '')
        current.fields[lastKey] = cur ? `${cur}\n${line}` : line
      }
      continue
    }

    // ---- 开启围栏（3 个及以上反引号；多行文本用更长围栏包住内部反引号） ----
    const openFence = fenceInfo(trimmed)
    if (openFence && openFence.ticks >= 3) {
      inFence = true
      fenceTicks = openFence.ticks
      fenceStartLine = lineIndex + 1
      fenceObject = current ? { type: current.type, id: current.id, field: lastKey } : null
      continue
    }

    const h3 = /^###\s+(.+)$/.exec(trimmed)
    if (h3) {
      if (!section) {
        doc.warnings.push({
          message: mainI18n.t('mainDocs.markdown.h3BeforeSection', { heading: trimmed }),
        })
        continue
      }
      markProvided(doc, PROVIDED_KEY[section])
      const headingId = canonicalId(h3[1]) ?? h3[1].trim()
      if (section === 'Project') {
        const project = ensureProject(headingId)
        if (doc.meta.documentId && doc.meta.documentId !== headingId) {
          doc.warnings.push({
            message: mainI18n.t('mainDocs.markdown.projectIdFromFrontMatter', {
              documentId: doc.meta.documentId,
              headingId,
            }),
            objectType: 'Project',
            objectId: doc.meta.documentId,
          })
        } else if (projectHeadingId && projectHeadingId !== headingId && project.id === projectHeadingId) {
          doc.warnings.push({
            message: mainI18n.t('mainDocs.markdown.duplicateProjectHeading', {
              projectId: project.id,
              headingId,
            }),
            objectType: 'Project',
            objectId: project.id ?? undefined,
          })
        }
        current = project
        lastKey = null
        continue
      }
      if (relationKind) {
        // 关系章节的 ### REL_001 只是文件内定位标记，不作为业务 ID（E14-D §5.5）
        current = { type: 'Relationship', id: null, fields: {}, relationKind }
        raws.push(current)
        lastKey = null
        continue
      }
      current = { type: section, id: headingId, fields: {} }
      raws.push(current)
      lastKey = null
      continue
    }

    const h2 = /^##\s+(.+)$/.exec(trimmed)
    if (h2) {
      const relKind = relationKindOfSection(h2[1])
      if (relKind) {
        section = 'Relationship'
        relationKind = relKind
        markProvided(doc, 'relationships')
        current = null
        lastKey = null
        continue
      }
      const t = typeOfHeading(h2[1])
      if (!t) {
        doc.warnings.push({
          message: mainI18n.t('mainDocs.markdown.unknownH2', { heading: h2[1] }),
        })
        section = null
        relationKind = null
        current = null
        lastKey = null
        continue
      }
      section = t
      relationKind = null
      markProvided(doc, PROVIDED_KEY[t])
      current = null
      lastKey = null
      continue
    }

    const h1 = /^#\s+(.+)$/.exec(trimmed)
    if (h1) {
      sawHeading = true
      lastKey = null
      continue
    }

    if (!trimmed) {
      if (current && lastKey) {
        const cur = String(current.fields[lastKey] ?? '')
        if (cur) current.fields[lastKey] = cur + '\n'
      }
      continue
    }

    if (!section) {
      doc.warnings.push({
        message: mainI18n.t('mainDocs.markdown.paragraphBeforeSection', {
          text: trimmed.slice(0, 40),
        }),
      })
      continue
    }
    if (!current) {
      if (section === 'Project') ensureProject()
      else if (relationKind) {
        // 关系章节里没写定位标记：直接按字段建一条关系
        current = { type: 'Relationship', id: null, fields: {}, relationKind }
        raws.push(current)
      } else {
        doc.warnings.push({
          message: mainI18n.t('mainDocs.markdown.fieldBeforeId', {
            text: trimmed.slice(0, 40),
          }),
        })
        continue
      }
    }
    const field = /^([A-Za-z_][\w-]*)\s*[:：]\s*(.*)$/.exec(trimmed)
    if (field && current) {
      const key = field[1]
      // 英文 visual_prompt 的细项标签：留在 visual_prompt 内，不当作新字段。
      if (lastKey === 'visual_prompt' && VISUAL_PROMPT_LABELS.has(key.toLowerCase())) {
        const cur = String(current.fields[lastKey] ?? '')
        current.fields[lastKey] = cur ? `${cur}\n${trimmed}` : trimmed
        continue
      }
      lastKey = key
      current.fields[key] = field[2].trim()
      continue
    }
    // 续行：接到上一个字段
    if (current && lastKey) {
      const cur = String(current.fields[lastKey] ?? '')
      current.fields[lastKey] = cur ? `${cur}\n${trimmed}` : trimmed
    }
  }

  // 未闭合围栏 = 结构错误（开发实现与验收说明：未闭合围栏属于结构错误）
  if (inFence) {
    doc.errors.push({
      message: mainI18n.t('mainDocs.markdown.unclosedFence', { line: fenceStartLine }),
      objectType: fenceObject?.type,
      objectId: fenceObject?.id ?? undefined,      fieldPath: fenceObject?.field ?? undefined,
    })
  }

  if (!sawHeading && raws.length === 0) {
    doc.warnings.push({ message: mainI18n.t('mainDocs.markdown.noHeadings') })
  }

  for (const raw of raws) {
    if (raw.relationKind) {
      const rel = normalizeRelationRecord(raw.fields, raw.relationKind, doc.warnings)
      if (rel) pushObject(doc, rel)
      continue
    }
    const obj = normalizeObject(raw.type, raw.id, raw.fields, doc.warnings)
    if (obj) pushObject(doc, obj)
  }
  dedupeRelationships(doc)
  dedupeIssues(doc)
  return doc
}
