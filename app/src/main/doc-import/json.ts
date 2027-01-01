/**
 * JSON 解析器 —— 只认形状，不做业务校验。
 *
 * 根节点：episodes / scripts / scene_occurrences / characters / scenes / props /
 * shots / prompts / issues 可存在可缺失；project 可缺；relationships 可选。
 * 同时接受 characters[].relationships 嵌套写法，合并去重（E14-A 关系五字段：
 * relation_kind + source + target + relation_type + description 一致视为同一条）。
 *
 * 关系章节写法（character_relations / asset_references / shot_characters /
 * shot_props）也直接接受：relation_kind 由数组名决定，关系两端接受
 * source_character_id / target_character_id / shot_id / character_id / prop_id
 * 等写法（见 normalize.ts）。
 */

import type { DocObjectType, ExchangeDoc, ExchangeObject } from './types.ts'
import {
  canonicalId,
  createDoc,
  markProvided,
  normalizeObject,
  normalizeRelationRecord,
  pushObject,
  type RelationKind,
} from './normalize.ts'
import mainI18n from '../i18n.ts'

interface ArraySpec {
  keys: readonly string[]
  type: DocObjectType
  provided: string
  /** E14-D 关系数组：relation_kind 由数组名决定，记录不带业务 ID */
  relationKind?: RelationKind
}

const ARRAY_KEYS: readonly ArraySpec[] = [
  { keys: ['episodes', 'episode'], type: 'Episode', provided: 'episodes' },
  { keys: ['scripts', 'script'], type: 'Script', provided: 'scripts' },
  {
    keys: ['scene_occurrences', 'sceneOccurrences', 'scene_occurrence', 'occurrences'],
    type: 'SceneOccurrence',
    provided: 'scene_occurrences',
  },
  { keys: ['characters', 'character'], type: 'Character', provided: 'characters' },
  { keys: ['scenes', 'scene'], type: 'Scene', provided: 'scenes' },
  { keys: ['props', 'prop'], type: 'Prop', provided: 'props' },
  { keys: ['shots', 'shot'], type: 'Shot', provided: 'shots' },
  { keys: ['prompts', 'prompt'], type: 'Prompt', provided: 'prompts' },
  { keys: ['issues', 'issue'], type: 'Issue', provided: 'issues' },
  { keys: ['relationships', 'relationship'], type: 'Relationship', provided: 'relationships' },
  // 关系章节（每类关系一个根节点；asset_reference 是道具 → 角色）
  {
    keys: ['character_relations', 'characterRelations'],
    type: 'Relationship',
    provided: 'relationships',
    relationKind: 'character_relation',
  },
  {
    keys: ['asset_references', 'assetReferences', 'asset_reference', 'assetReference'],
    type: 'Relationship',
    provided: 'relationships',
    relationKind: 'asset_reference',
  },
  {
    keys: ['asset_variants', 'assetVariants', 'asset_variant', 'assetVariant'],
    type: 'Relationship',
    provided: 'relationships',
    relationKind: 'asset_variant',
  },
  {
    keys: ['shot_characters', 'shotCharacters'],
    type: 'Relationship',
    provided: 'relationships',
    relationKind: 'shot_character',
  },
  {
    keys: ['shot_props', 'shotProps'],
    type: 'Relationship',
    provided: 'relationships',
    relationKind: 'shot_prop',
  },
]

/** 去掉 BOM 和整段代码围栏（AI 常把 JSON 包在 ```json / ````json 里） */
function unwrap(text: string): string {
  let s = text.replace(/^\uFEFF/, '').trim()
  const fence = /^(`{3,})[a-zA-Z0-9_-]*\s*\r?\n([\s\S]*?)\r?\n?\1\s*$/.exec(s)
  if (fence) s = fence[2].trim()
  return s
}

export function parseJson(text: string): ExchangeDoc {
  const doc = createDoc({ format: 'json' })
  const body = unwrap(text)
  let root: unknown
  try {
    root = JSON.parse(body)
  } catch (err) {
    throw new Error(mainI18n.t('mainDocs.json.parseFailed', { error: (err as Error).message }))
  }
  if (!root || typeof root !== 'object' || Array.isArray(root)) {
    throw new Error(mainI18n.t('mainDocs.json.rootMustBeObject'))
  }
  const o = root as Record<string, unknown>

  // project（可缺失；也可以叫 project_info）
  const rawProject = o.project ?? o.project_info
  if (rawProject !== undefined && rawProject !== null) {
    markProvided(doc, 'project')
    if (typeof rawProject !== 'object' || Array.isArray(rawProject)) {
      doc.warnings.push({ message: mainI18n.t('mainDocs.json.projectMustBeObject'), objectType: 'Project' })
    } else {
      const p = rawProject as Record<string, unknown>
      const obj = normalizeObject('Project', p.id ?? p.biz_id, p, doc.warnings)
      if (obj) doc.project = obj
    }
  }

  const nested: { parent: string; rel: Record<string, unknown> }[] = []

  for (const spec of ARRAY_KEYS) {
    const key = spec.keys.find((k) => o[k] !== undefined)
    if (!key) continue
    markProvided(doc, spec.provided)
    const raw = o[key]
    if (!Array.isArray(raw)) {
      doc.warnings.push({ message: mainI18n.t('mainDocs.json.mustBeArray', { key }) })
      continue
    }
    for (const item of raw) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        doc.warnings.push({ message: mainI18n.t('mainDocs.json.itemNotObject', { key }) })
        continue
      }
      const rec = item as Record<string, unknown>
      if (spec.relationKind) {
        const relObj = normalizeRelationRecord(rec, spec.relationKind, doc.warnings)
        if (relObj) pushObject(doc, relObj)
        continue
      }
      const obj = normalizeObject(spec.type, rec.id ?? rec.biz_id, rec, doc.warnings)
      if (!obj) continue
      pushObject(doc, obj)

      // characters[].relationships 嵌套：source 缺省 = 这个角色；先收集，顶层关系优先
      if (spec.type === 'Character' && Array.isArray(rec.relationships)) {
        for (const relRaw of rec.relationships) {
          if (!relRaw || typeof relRaw !== 'object' || Array.isArray(relRaw)) continue
          nested.push({ parent: obj.id, rel: { ...(relRaw as Record<string, unknown>) } })
        }
      }
    }
  }

  for (const { parent, rel } of nested) {
    if (!rel.relation_kind) rel.relation_kind = 'character_relation'
    if (!rel.source_id && !rel.source_biz_id) rel.source_biz_id = parent
    const explicitId = canonicalId(rel.id) ?? canonicalId(rel.relation_id)
    const relObj = explicitId
      ? normalizeObject('Relationship', explicitId, rel, doc.warnings)
      : normalizeRelationRecord(rel, 'character_relation', doc.warnings)
    if (relObj) pushObject(doc, relObj)
  }

  // provenance / batches / id_index 是 E14-F 的附带信息，v1 不落库
  for (const k of ['provenance', 'batches', 'id_index']) {
    if (o[k] !== undefined) {
      doc.warnings.push({ message: mainI18n.t('mainDocs.json.notImported', { key: k }) })
    }
  }

  dedupeRelationships(doc)
  dedupeIssues(doc)
  return doc
}

/** 关系去重（E14-A 五字段）：kind + source + target + relation_type + description 一致即同一条。 */
export function dedupeRelationships(doc: ExchangeDoc): void {
  const seen = new Set<string>()
  const kept: ExchangeObject[] = []
  for (const rel of doc.relationships) {
    const kind = String(rel.fields.relation_kind ?? '')
    const source = String(rel.fields.source_biz_id ?? '')
    const target = String(rel.fields.target_biz_id ?? '')
    const rtype = String(rel.fields.relation_type ?? '')
    const description = String(rel.fields.description ?? '')
    const key = `${kind}|${source}|${target}|${rtype}|${description}`
    if (seen.has(key)) {
      doc.warnings.push({
        message: mainI18n.t('mainDocs.json.duplicateRelation', { key }),
        objectType: 'Relationship',
      })
      continue
    }
    seen.add(key)
    kept.push(rel)
  }
  doc.relationships = kept
}

/**
 * Issue 去重（E14-A 五字段）：object_type|object_id|issue_type|description|suggestion
 * 一致即同一条（issue_id 由软件生成，不参与比较）。先出现的那条保留。
 */
export function dedupeIssues(doc: ExchangeDoc): void {
  const seen = new Set<string>()
  const kept: ExchangeObject[] = []
  for (const issue of doc.issues) {
    const key = [
      String(issue.fields.object_type ?? ''),
      String(issue.fields.object_biz_id ?? ''),
      String(issue.fields.issue_type ?? ''),
      String(issue.fields.description ?? ''),
      String(issue.fields.ai_suggestion ?? ''),
    ].join('|')
    if (seen.has(key)) {
      doc.warnings.push({
        message: mainI18n.t('mainDocs.json.duplicateIssue', { key }),
        objectType: 'Issue',
        objectId: issue.id,
      })
      continue
    }
    seen.add(key)
    kept.push(issue)
  }
  doc.issues = kept
}
