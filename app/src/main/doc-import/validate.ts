/**
 * 校验 —— L1 结构 / L2 字段 / L3 引用 / L4 业务规则。
 *
 * 原则（《00-决定与裁决》§2）：
 *   - ID 唯一：同 ID 同内容 → 去重提示；同 ID 不同内容 → 内部冲突（TC-213/508/509）；
 *   - 引用必须存在（引用缺失：对象本身可入，关系按 error 处理）；
 *     可选关联（场次的 scene_biz_id、镜头的场次/场景）无效只 warning，不阻断对象
 *     （E14-A §3.4/§3.8，TC-514）；
 *   - Prompt 约束：video 只能 shot；character / scene / prop 只能 image；
 *   - Shot 必须 episode_biz_id；
 *   - 关系去重（解析阶段已合并，这里只兜底重复）。
 *
 * `knownIds` 允许把"库里已有 / 之前导入过"的 ID 也算作存在 ——
 * validate(doc) 单参数仍然可用，只是只认文档内引用。
 *
 * `existingKeys` 是"库里已有对象"的 mapKey 集合（`Type:id`）：
 * 增量导入只给部分字段时，缺字段表示"沿用旧值"，不按必填报错（E14-C §5.1）。
 */

import type { DocObjectType, ExchangeDoc, ExchangeObject } from './types.ts'
import { mapKey } from './types.ts'
import { diffFields, listObjects, numField, sameFields, strField } from './normalize.ts'

export interface ValidationMessage {
  objectType: DocObjectType
  objectId: string
  code: string
  message: string
  /** 出问题的字段（检查结果页定位用；没有就退回 code） */
  fieldPath?: string
}

export interface ValidateResult {
  errors: ValidationMessage[]
  warnings: ValidationMessage[]
  /** 文档里的 Issue 对象（软件只补 issue_id / pending 状态） */
  issues: ExchangeObject[]
}

const OWNER_TYPES = ['project', 'episode', 'character', 'scene', 'prop', 'shot'] as const
const PROMPT_TYPES = ['image', 'video'] as const
const RELATION_KINDS = [
  'character_relation',
  'asset_reference',
  'asset_variant',
  'shot_character',
  'shot_prop',
] as const

/** 每种关系的两端类型约束（source → target）；asset_variant 另走同类型分支 */
const RELATION_ENDS: Partial<Record<(typeof RELATION_KINDS)[number], {
  source: DocObjectType
  target: DocObjectType
}>> = {
  character_relation: { source: 'Character', target: 'Character' },
  // 道具外观依赖角色身份：source 只能是道具，target 只能是角色
  asset_reference: { source: 'Prop', target: 'Character' },
  shot_character: { source: 'Shot', target: 'Character' },
  shot_prop: { source: 'Shot', target: 'Prop' },
}

/** asset_reference 的 relation_type：face=用角色面部参考，body=用角色全身 / 三视图参考 */
const ASSET_REFERENCE_USAGES = ['face', 'body'] as const
/** asset_variant 两端必须是这三类共享资产，且同为一种 */
const ASSET_VARIANT_TYPES: readonly DocObjectType[] = ['Character', 'Scene', 'Prop']
/** asset_variant 链上对象最多 3 个（本体 + 最多 2 个变体）= 最多 2 条边 */
const ASSET_VARIANT_MAX_EDGES = 2

/** v6：照片类道具必须声明依赖角色，或明确画面内无人物 */
const PHOTO_PROP_WORDS = ['照片', '相册', '海报', '奖状', '屏幕', '画像', '合影'] as const
const NON_PHYSICAL_WORDS = ['文件', '账号', '记录', '录音', '密码', '聊天'] as const
const NO_PERSON_MARK = '画面内无人物'
const UNKNOWN_PERSON_MARK = '画面内人物为无名者，无角色锚点'
/** B1：道具画面人物显式声明（doc_prop.contains_person）的合法值；空串 = 旧数据 */
const CONTAINS_PERSON_VALUES = ['none', 'unnamed', 'character'] as const
/** C4：角色主体类型（doc_character.subject_type）的合法值；空值兼容为 human */
const SUBJECT_TYPE_VALUES = ['human', 'animal', 'object'] as const

const TYPE_LABEL: Record<DocObjectType, string> = {
  Project: '项目',
  Episode: '集',
  Script: '剧本',
  Scene: '场景',
  SceneOccurrence: '场次',
  Character: '角色',
  Prop: '道具',
  Shot: '镜头',
  Prompt: '提示词',
  Relationship: '关系',
  Issue: '待确认',
}

/**
 * 检测 asset_reference 的有向环（道具 → 角色 → 道具 …）。
 *
 * 当前导入规则只允许 source=道具、target=角色，正常数据不会成环；这里仍做通用
 * 有向图检测，防止历史数据 / 其它客户端写入的边把生成端拖进死循环。
 * 返回成环的节点序列（每段首尾相接，不重复首节点）；同一条环只报一次。
 */
export function detectAssetReferenceCycles(
  edges: readonly { source: string; target: string }[],
): string[][] {
  const adj = new Map<string, string[]>()
  for (const edge of edges) {
    if (!edge.source || !edge.target) continue
    const list = adj.get(edge.source) ?? []
    list.push(edge.target)
    adj.set(edge.source, list)
  }
  const state = new Map<string, 0 | 1 | 2>()
  const stack: string[] = []
  const found = new Map<string, string[]>()
  const visit = (node: string): void => {
    state.set(node, 1)
    stack.push(node)
    for (const next of adj.get(node) ?? []) {
      const s = state.get(next) ?? 0
      if (s === 0) visit(next)
      else if (s === 1) {
        const at = stack.lastIndexOf(next)
        if (at >= 0) {
          const cycle = stack.slice(at)
          // 同一环从不同起点被发现时归一成同一个 key（最小节点做起点）
          let best = 0
          for (let i = 1; i < cycle.length; i++) {
            if (cycle[i]! < cycle[best]!) best = i
          }
          const key = [...cycle.slice(best), ...cycle.slice(0, best)].join('>')
          found.set(key, cycle)
        }
      }
    }
    stack.pop()
    state.set(node, 2)
  }
  for (const node of adj.keys()) {
    if ((state.get(node) ?? 0) === 0) visit(node)
  }
  return [...found.values()]
}

const TYPE_BY_OWNER: Record<string, DocObjectType> = {
  project: 'Project',
  episode: 'Episode',
  character: 'Character',
  scene: 'Scene',
  prop: 'Prop',
  shot: 'Shot',
}

export function validate(
  doc: ExchangeDoc,
  knownIds?: Iterable<string>,
  existingKeys?: Iterable<string>,
  /**
   * 库里已有对象的类型（含 TMP 别名）。关系两端类型校验用：
   * 不传时只能认出本次文档内的对象类型，历史对象只校验存在性。
   */
  knownTypeOf?: (id: string) => DocObjectType | null,
): ValidateResult {
  const errors: ValidationMessage[] = []
  const warnings: ValidationMessage[] = []
  const known = new Set<string>(knownIds ?? [])
  const existing = new Set<string>(existingKeys ?? [])
  /** 库里已有这个对象 → 缺字段按"沿用旧值"处理，不报必填错误（E14-C §5.1） */
  const isExisting = (type: DocObjectType, id: string): boolean => existing.has(mapKey(type, id))
  const err = (
    objectType: DocObjectType,
    objectId: string,
    code: string,
    message: string,
    fieldPath?: string,
  ): void => {
    errors.push({ objectType, objectId, code, message, fieldPath })
  }
  const warn = (
    objectType: DocObjectType,
    objectId: string,
    code: string,
    message: string,
    fieldPath?: string,
  ): void => {
    warnings.push({ objectType, objectId, code, message, fieldPath })
  }

  const objects = listObjects(doc)
  const ids = new Map<DocObjectType, Set<string>>()
  const seen = new Set<string>()
  const firstOf = new Map<string, ExchangeObject>()
  for (const obj of objects) {
    const key = `${obj.type}:${obj.id}`
    const first = firstOf.get(key)
    if (first) {
      // TC-213 / TC-508 / TC-509：同 ID 同内容 → 去重；同 ID 不同内容 → 内部冲突
      if (sameFields(first.fields, obj.fields)) {
        warn(obj.type, obj.id, 'duplicate-merged', `同 ID 同内容，已去重：${obj.id}`)
      } else {
        const fields = diffFields(first.fields, obj.fields)
        err(
          obj.type,
          obj.id,
          'duplicate-id-conflict',
          `同 ID 内容不同（内部冲突）：${obj.id} 的字段 ${fields.join('、')} 不一致`,
        )
      }
      continue
    }
    firstOf.set(key, obj)
    if (seen.has(key)) continue
    seen.add(key)
    if (!ids.has(obj.type)) ids.set(obj.type, new Set())
    ids.get(obj.type)?.add(obj.id)
  }
  const exists = (type: DocObjectType, id: string): boolean =>
    (ids.get(type)?.has(id) ?? false) || known.has(id)

  // ---------- Project ----------
  if (doc.project) {
    if (!strField(doc.project, 'name') && !isExisting('Project', doc.project.id)) {
      err('Project', doc.project.id, 'missing-name', '项目必须有 name')
    }
  }

  // ---------- Episode ----------
  const epNumbers = new Map<number, string>()
  for (const ep of doc.episodes) {
    const n = numField(ep, 'episode_number')
    if (n === null) {
      if (!isExisting('Episode', ep.id)) {
        err('Episode', ep.id, 'missing-number', 'Episode 必须有 episode_number')
      }
    } else if (!Number.isInteger(n) || n <= 0) {
      err('Episode', ep.id, 'bad-number', `episode_number 必须是正整数：${n}`)
    } else if (epNumbers.has(n)) {
      err('Episode', ep.id, 'duplicate-number', `episode_number ${n} 与 ${epNumbers.get(n)} 重复`)
    } else {
      epNumbers.set(n, ep.id)
    }
  }

  // ---------- Script ----------
  for (const sc of doc.scripts) {
    if (!strField(sc, 'content') && !isExisting('Script', sc.id)) {
      err('Script', sc.id, 'missing-content', 'Script 必须有 content')
    }
    const epId = strField(sc, 'episode_biz_id')
    if (epId && !exists('Episode', epId)) {
      err('Script', sc.id, 'missing-ref', `episode_biz_id 不存在：${epId}`)
    }
  }

  // ---------- Scene ----------
  for (const scene of doc.scenes) {
    if (!strField(scene, 'name') && !isExisting('Scene', scene.id)) {
      err('Scene', scene.id, 'missing-name', 'Scene 必须有 name')
    }
    if (!strField(scene, 'description')) {
      warn('Scene', scene.id, 'missing-description', '场景缺少环境描述')
    }
  }

  // ---------- SceneOccurrence ----------
  for (const occ of doc.sceneOccurrences) {
    const epId = strField(occ, 'episode_biz_id')
    if (!epId) {
      if (!isExisting('SceneOccurrence', occ.id)) {
        err('SceneOccurrence', occ.id, 'missing-episode', 'SceneOccurrence 必须有 episode_biz_id')
      }
    } else if (!exists('Episode', epId)) {
      err('SceneOccurrence', occ.id, 'missing-ref', `episode_biz_id 不存在：${epId}`)
    }
    const sceneId = strField(occ, 'scene_biz_id')
    if (sceneId && !exists('Scene', sceneId)) {
      // E14-A §3.4：scene_id 是可选关联，无效时只提示、不阻断场次本身（TC-514）
      warn('SceneOccurrence', occ.id, 'missing-ref-optional', `可选关联 scene_biz_id 不存在，已忽略：${sceneId}`, 'scene_biz_id')
    }
  }

  // ---------- Character / Prop ----------
  for (const ch of doc.characters) {
    if (!strField(ch, 'name') && !isExisting('Character', ch.id)) {
      err('Character', ch.id, 'missing-name', 'Character 必须有 name')
    }
    // C4：subject_type 显式给出时必须在值域内；空值兼容为 human，不强制编写
    const subjectType = strField(ch, 'subject_type') ?? ''
    if (subjectType && !(SUBJECT_TYPE_VALUES as readonly string[]).includes(subjectType)) {
      err(
        'Character',
        ch.id,
        'bad-subject-type',
        `subject_type 非法：${subjectType}（只允许 human / animal / object）`,
        'subject_type',
      )
    }
    // UI-05 §10.4 常见警告：只提醒，不阻断，用户确认后可导入
    if (!strField(ch, 'appearance')) {
      warn('Character', ch.id, 'missing-appearance', '角色缺少外貌描述')
    }
  }
  for (const pr of doc.props) {
    if (!strField(pr, 'name') && !isExisting('Prop', pr.id)) {
      err('Prop', pr.id, 'missing-name', 'Prop 必须有 name')
    }
    if (!strField(pr, 'description')) {
      warn('Prop', pr.id, 'missing-description', '道具缺少外观描述')
    }
    const containsPerson = strField(pr, 'contains_person') ?? ''
    if (
      containsPerson
      && !(CONTAINS_PERSON_VALUES as readonly string[]).includes(containsPerson)
    ) {
      err(
        'Prop',
        pr.id,
        'bad-contains-person',
        `contains_person 非法：${containsPerson}（只允许 none / unnamed / character）`,
        'contains_person',
      )
    }
  }

  // ---------- Shot ----------
  const shotNumbers = new Map<string, string>()
  for (const shot of doc.shots) {
    const epId = strField(shot, 'episode_biz_id')
    if (!epId) {
      if (!isExisting('Shot', shot.id)) {
        err('Shot', shot.id, 'missing-episode', 'Shot 必须有 episode_biz_id')
      }
    } else if (!exists('Episode', epId)) {
      err('Shot', shot.id, 'missing-ref', `episode_biz_id 不存在：${epId}`)
    }
    const n = numField(shot, 'shot_number')
    if (n === null) {
      if (!isExisting('Shot', shot.id)) {
        err('Shot', shot.id, 'missing-number', 'Shot 必须有 shot_number')
      }
    } else if (!Number.isInteger(n) || n <= 0) {
      err('Shot', shot.id, 'bad-number', `shot_number 必须是正整数：${n}`)
    } else if (epId) {
      const key = `${epId}#${n}`
      if (shotNumbers.has(key)) {
        err('Shot', shot.id, 'duplicate-number', `shot_number ${n} 在本集重复（${shotNumbers.get(key)}）`)
      } else {
        shotNumbers.set(key, shot.id)
      }
    }
    const occId = strField(shot, 'scene_occurrence_biz_id')
    if (occId && !exists('SceneOccurrence', occId)) {
      // E14-A §3.8：场次/场景都是可选关联，无效时只提示、不阻断镜头（TC-514）
      warn('Shot', shot.id, 'missing-ref-optional', `可选关联 scene_occurrence_biz_id 不存在，已忽略：${occId}`, 'scene_occurrence_biz_id')
    }
    const sceneId = strField(shot, 'scene_biz_id')
    if (sceneId && !exists('Scene', sceneId)) {
      warn('Shot', shot.id, 'missing-ref-optional', `可选关联 scene_biz_id 不存在，已忽略：${sceneId}`, 'scene_biz_id')
    }
    if (!strField(shot, 'shot_size')) {
      warn('Shot', shot.id, 'missing-shot-size', '分镜缺少景别')
    }
    if (!strField(shot, 'camera_movement')) {
      warn('Shot', shot.id, 'missing-camera-movement', '分镜缺少镜头运动')
    }
    const cameraAngle = strField(shot, 'camera_angle') ?? ''
    const cameraAngleSynonyms: Record<string, string> = { 俯拍: '俯视', 仰拍: '仰视', 微俯: '略俯', 高角度: '俯视', 低角度: '仰视' }
    const cameraAngleNorm = cameraAngleSynonyms[cameraAngle] ?? cameraAngle
    if (cameraAngle && !['平视', '略俯', '俯视', '略仰', '仰视', '侧后方', '越肩', '主观视角'].includes(cameraAngleNorm)) {
      warn('Shot', shot.id, 'camera-angle-word', `camera_angle「${cameraAngle}」不在建议词表内（平视/略俯/俯视/略仰/仰视/侧后方/越肩/主观视角）`, 'camera_angle')
    }
    /*
     * 硬约束 1（E-05）：台词与镜头时长在拆镜时同时定死。
     *   · 明确给了时长但 ≤ 0 / 不是数字 → error（不写坏值）；
     *   · 新对象没给 → warning：导入后标记「待补时长」，补齐前不能生成 / 交付；
     *   · 已有对象没给 = 沿用旧值（增量导入语义），不重复提示。
     */
    const durationProvided = 'duration' in shot.fields
    const duration = numField(shot, 'duration')
    if (durationProvided && (duration === null || duration <= 0)) {
      err('Shot', shot.id, 'bad-duration', `duration 必须是大于 0 的秒数：${String(shot.fields.duration)}`, 'duration')
    } else if (!durationProvided && !isExisting('Shot', shot.id)) {
      warn(
        'Shot',
        shot.id,
        'missing-duration',
        '镜头缺少时长（秒，> 0）：导入后标记「待补时长」，补齐前不能生成 / 交付',
        'duration',
      )
    }
  }

  // ---------- Prompt ----------
  for (const prompt of doc.prompts) {
    const ownerType = strField(prompt, 'owner_type')?.toLowerCase() ?? ''
    const ownerId = strField(prompt, 'owner_biz_id')
    const promptType = strField(prompt, 'prompt_type')?.toLowerCase() ?? ''
    if (!ownerType) {
      if (!isExisting('Prompt', prompt.id)) {
        err('Prompt', prompt.id, 'missing-owner-type', 'Prompt 必须有 owner_type')
      }
    } else if (!(OWNER_TYPES as readonly string[]).includes(ownerType)) {
      err('Prompt', prompt.id, 'bad-owner-type', `owner_type 非法：${ownerType}`)
    }
    if (!ownerId) {
      if (!isExisting('Prompt', prompt.id)) {
        err('Prompt', prompt.id, 'missing-owner', 'Prompt 必须有 owner_biz_id')
      }
    } else {
      const expected = TYPE_BY_OWNER[ownerType]
      if (expected && !exists(expected, ownerId)) {
        err('Prompt', prompt.id, 'missing-ref', `${ownerType} 不存在：${ownerId}`)
      }
    }
    if (!promptType) {
      if (!isExisting('Prompt', prompt.id)) {
        err('Prompt', prompt.id, 'missing-type', 'Prompt 必须有 prompt_type')
      }
    } else if (!(PROMPT_TYPES as readonly string[]).includes(promptType)) {
      err('Prompt', prompt.id, 'bad-type', `prompt_type 非法：${promptType}`)
    } else if (promptType === 'video' && ownerType !== 'shot') {
      err('Prompt', prompt.id, 'bad-owner', 'video 提示词只能挂在 shot 上')
    } else if (['character', 'scene', 'prop'].includes(ownerType) && promptType !== 'image') {
      err('Prompt', prompt.id, 'bad-type', `${ownerType} 的提示词只能是 image`)
    }
    if (!strField(prompt, 'content') && !isExisting('Prompt', prompt.id)) {
      err('Prompt', prompt.id, 'missing-content', 'Prompt 必须有 content')
    }
  }

  // ---------- Relationship ----------
  /** 本次文档里已有 anchor 提示词的对象；生成参考图前必须有 */
  const anchorOwners = new Set<string>()
  for (const prompt of doc.prompts) {
    if (String(prompt.fields.purpose ?? '').toLowerCase() !== 'anchor') continue
    const ownerId = strField(prompt, 'owner_biz_id')
    if (ownerId) anchorOwners.add(ownerId)
  }
  const relKeys = new Set<string>()
  /** asset_reference 的有向边（source 道具 → target 角色），循环检测用 */
  const assetReferenceEdges: { source: string; target: string }[] = []
  /** 本次文档里的 asset_reference 关系（循环报错定位用） */
  const assetReferenceRels: ExchangeObject[] = []
  /** asset_variant：变体 → 直接本体；一个变体只能有一条出边 */
  const assetVariantEdges: { source: string; target: string }[] = []
  const assetVariantRels: ExchangeObject[] = []
  const assetVariantSourceSeen = new Map<string, string>()
  /**
   * 能确定的对象类型（报「类型错误」比「不存在」更准确）：
   * 本次文档内的对象 + 库里已有对象（preview 传入 typed map）。
   */
  const typeOfKnown = (id: string): DocObjectType | null => {
    for (const [type, set] of ids) if (set.has(id)) return type
    return knownTypeOf?.(id) ?? null
  }
  const existsAny = (id: string): boolean => typeOfKnown(id) !== null || known.has(id)

  /** 按关系类型校验一端：必须存在，且类型正确（别名解析不到目标类型时也明确报错） */
  const checkRelationEnd = (
    relId: string,
    kind: string,
    field: 'source_biz_id' | 'target_biz_id',
    expected: DocObjectType,
    value: string,
  ): void => {
    const actual = typeOfKnown(value)
    if (actual === expected) return
    if (actual) {
      err(
        'Relationship',
        relId,
        'bad-ref-type',
        `${field} 类型错误：${kind} 的 ${field} 必须是${TYPE_LABEL[expected]}，` +
          `收到${TYPE_LABEL[actual]} ${value}`,
        field,
      )
      return
    }
    // 没有类型信息（理论上只在不传 knownTypeOf 的单测里出现）：退回存在性校验
    if (exists(expected, value)) return
    if (existsAny(value)) {
      err(
        'Relationship',
        relId,
        'bad-ref-type',
        `${field} 类型错误：${kind} 的 ${field} 必须是${TYPE_LABEL[expected]}，` +
          `${value} 解析不到${TYPE_LABEL[expected]}（可能指向了别的类型）`,
        field,
      )
      return
    }
    err('Relationship', relId, 'missing-ref', `${field} 不存在：${value}`, field)
  }

  for (const rel of doc.relationships) {
    const kind = strField(rel, 'relation_kind') ?? ''
    const source = strField(rel, 'source_biz_id') ?? ''
    const target = strField(rel, 'target_biz_id') ?? ''
    const rtype = strField(rel, 'relation_type') ?? ''
    const description = strField(rel, 'description') ?? ''
    const isKnownKind = (RELATION_KINDS as readonly string[]).includes(kind)
    if (!kind) {
      if (!isExisting('Relationship', rel.id)) {
        err('Relationship', rel.id, 'missing-kind', 'Relationship 必须有 relation_kind')
      }
    } else if (!isKnownKind) {
      err('Relationship', rel.id, 'bad-kind', `relation_kind 非法：${kind}`)
    }
    const ends = isKnownKind
      ? RELATION_ENDS[kind as (typeof RELATION_KINDS)[number]]
      : null
    if (!source) {
      if (!isExisting('Relationship', rel.id)) {
        err('Relationship', rel.id, 'missing-source', 'Relationship 必须有 source_biz_id')
      }
    } else if (ends) {
      checkRelationEnd(rel.id, kind, 'source_biz_id', ends.source, source)
    } else if (!existsAny(source)) {
      err('Relationship', rel.id, 'missing-ref', `source_biz_id 不存在：${source}`)
    }
    if (!target) {
      if (!isExisting('Relationship', rel.id)) {
        err('Relationship', rel.id, 'missing-target', 'Relationship 必须有 target_biz_id')
      }
    } else if (ends) {
      checkRelationEnd(rel.id, kind, 'target_biz_id', ends.target, target)
    } else if (!existsAny(target)) {
      err('Relationship', rel.id, 'missing-ref', `target_biz_id 不存在：${target}`)
    }
    if (kind === 'asset_reference') {
      assetReferenceRels.push(rel)
      if (source && target) assetReferenceEdges.push({ source, target })
      // asset_reference 的 relation_type 只表达「用面部还是全身参考」
      const usage = rtype.toLowerCase()
      if (!rtype) {
        err(
          'Relationship',
          rel.id,
          'missing-relation-type',
          'asset_reference 必须有 relation_type：face（面部参考）或 body（全身 / 三视图参考）',
          'relation_type',
        )
      } else if (!(ASSET_REFERENCE_USAGES as readonly string[]).includes(usage)) {
        err(
          'Relationship',
          rel.id,
          'bad-relation-type',
          `asset_reference 的 relation_type 非法：${rtype}（只允许 face / body）`,
          'relation_type',
        )
      }
      if (target && !anchorOwners.has(target) && !isExisting('Character', target)) {
        warn(
          'Relationship',
          rel.id,
          'asset-reference-target-anchor-missing',
          `asset_reference 的目标角色还没有 anchor 提示词：${target}；先生成角色锚点，再引用`,
          'target_biz_id',
        )
      }
    }
    if (kind === 'asset_variant') {
      assetVariantRels.push(rel)
      if (source && target) assetVariantEdges.push({ source, target })
      const sourceType = source ? typeOfKnown(source) : null
      const targetType = target ? typeOfKnown(target) : null
      if (source && sourceType && !ASSET_VARIANT_TYPES.includes(sourceType)) {
        err(
          'Relationship',
          rel.id,
          'bad-ref-type',
          `asset_variant 的 source 必须是 Character / Scene / Prop 之一，收到${TYPE_LABEL[sourceType]} ${source}`,
          'source_biz_id',
        )
      }
      if (target && targetType && !ASSET_VARIANT_TYPES.includes(targetType)) {
        err(
          'Relationship',
          rel.id,
          'bad-ref-type',
          `asset_variant 的 target 必须是 Character / Scene / Prop 之一，收到${TYPE_LABEL[targetType]} ${target}`,
          'target_biz_id',
        )
      }
      if (
        sourceType && targetType
        && ASSET_VARIANT_TYPES.includes(sourceType) && ASSET_VARIANT_TYPES.includes(targetType)
        && sourceType !== targetType
      ) {
        err(
          'Relationship',
          rel.id,
          'bad-ref-type',
          `asset_variant 两端必须同类型（Character / Scene / Prop 之一），收到 ${sourceType} → ${targetType}`,
          'target_biz_id',
        )
      }
      if (rtype !== 'variant') {
        err(
          'Relationship',
          rel.id,
          'bad-relation-type',
          `asset_variant 的 relation_type 非法：${rtype || '空'}（只允许 variant）`,
          'relation_type',
        )
      }
      if (source && target && source === target) {
        err('Relationship', rel.id, 'self-reference', `asset_variant 不得自引用：${source}`, 'source_biz_id')
      }
      if (source) {
        const prior = assetVariantSourceSeen.get(source)
        if (prior) {
          err(
            'Relationship',
            rel.id,
            'asset-variant-multiple-bases',
            `asset_variant 的变体 ${source} 已有一条本体关系 ${prior}；每个变体只能有一个直接本体`,
            'source_biz_id',
          )
        } else {
          assetVariantSourceSeen.set(source, rel.id)
        }
      }
      if (target && targetType && !anchorOwners.has(target) && !isExisting(targetType, target)) {
        warn(
          'Relationship',
          rel.id,
          'asset-variant-target-anchor-missing',
          `asset_variant 的直接本体 ${target} 还没有 anchor 提示词；先生成本体锚点，再生成变体锚点`,
          'target_biz_id',
        )
      }
    }
    if ((kind === 'shot_character' || kind === 'shot_prop') && target) {
      const expectedType = kind === 'shot_character' ? 'Character' : 'Prop'
      if (!anchorOwners.has(target) && !isExisting(expectedType, target)) {
        warn(
          'Relationship',
          rel.id,
          'generation-order-anchor-missing',
          `生成顺序依赖缺失：${target} 还没有 anchor 提示词；先出资产锚点，再出镜头图`,
          'target_biz_id',
        )
      }
    }
    // E14-A 关系五字段：kind|source|target|relation_type|description
    const key = `${kind}|${source}|${target}|${rtype}|${description}`
    if (relKeys.has(key)) {
      warn('Relationship', rel.id, 'duplicate', `关系重复（合并去重）：${key}`)
    } else {
      relKeys.add(key)
    }
  }

  // v6：照片类道具必须声明依赖角色，或 notes 明确「画面内无人物」。
  // B1：contains_person 显式声明优先；空值（旧数据）才走原来的名称兜底。
  const referencedPropIds = new Set(
    assetReferenceRels
      .map((rel) => strField(rel, 'source_biz_id') ?? '')
      .filter(Boolean),
  )
  for (const prop of doc.props) {
    const containsPerson = strField(prop, 'contains_person') ?? ''
    const propLabel = `${strField(prop, 'name') ?? ''} ${strField(prop, 'category') ?? ''}`
    if (NON_PHYSICAL_WORDS.some((word) => propLabel.includes(word)) && !(strField(prop, 'visual_prompt') ?? '').includes('尺寸 / 比例')) {
      warn('Prop', prop.id, 'non-physical-prop', `非实物对象不应建成 Prop；若必须入画，改建承载它的实物界面（截图/列表页/打印单）：${prop.id}`, 'contains_person')
    }
    if (containsPerson === 'character') {
      if (!referencedPropIds.has(prop.id)) {
        err(
          'Prop',
          prop.id,
          'character-prop-missing-reference',
          `contains_person=character 但缺少 asset_reference（道具 → 角色）：${prop.id}`,
          'contains_person',
        )
      }
      continue
    }
    if (containsPerson === 'none') {
      if (referencedPropIds.has(prop.id)) {
        err(
          'Prop',
          prop.id,
          'none-prop-has-reference',
          `contains_person=none 但存在 asset_reference：${prop.id}`,
          'contains_person',
        )
      }
      continue
    }
    if (containsPerson === 'unnamed') {
      if (referencedPropIds.has(prop.id)) {
        warn('Prop', prop.id, 'unnamed-prop-has-reference', `contains_person=unnamed 但存在 asset_reference；若画面有已建角色应改 character，并在 notes 补「另含无名者，不作锚点对齐」：${prop.id}`, 'contains_person')
      }
      continue
    }
    if (containsPerson !== '') continue
    const label = `${strField(prop, 'name') ?? ''} ${strField(prop, 'category') ?? ''}`
    const isPhoto = PHOTO_PROP_WORDS.some((word) => label.includes(word))
    if (!isPhoto) continue
    const notes = strField(prop, 'notes') ?? ''
    if (
      referencedPropIds.has(prop.id)
      || notes.includes(NO_PERSON_MARK)
      || notes.includes(UNKNOWN_PERSON_MARK)
    ) continue
    if (isExisting('Prop', prop.id)) continue
    err(
      'Prop',
      prop.id,
      'photo-prop-missing-reference',
      `照片类道具必须建 asset_reference，或在 notes 写「${NO_PERSON_MARK}」或「${UNKNOWN_PERSON_MARK}」：${prop.id}`,
      'notes',
    )
  }

  // v6 R-37：场景点名了道具，提醒场景锚点不要写死道具外观
  const propNames = doc.props
    .map((prop) => strField(prop, 'name') ?? '')
    .filter((name) => name.trim().length >= 2)
  for (const scene of doc.scenes) {
    const text = strField(scene, 'visual_prompt') ?? ''
    const named = propNames.filter((name) => text.includes(name))
    if (named.length > 0) {
      warn(
        'Scene',
        scene.id,
        'scene-embedded-prop',
        `场景点名了道具（${named.join('、')}）；场景锚点只写占位，不写道具可辨外观，道具外观按道具锚点`,
        'visual_prompt',
      )
    }
  }

  // asset_reference 禁止环（道具 → 角色 → 道具 …）：成环的每条边都报 error
  const cycles = detectAssetReferenceCycles(assetReferenceEdges)
  if (cycles.length > 0) {
    const cycleEdges = new Set<string>()
    for (const cycle of cycles) {
      for (let i = 0; i < cycle.length; i += 1) {
        cycleEdges.add(`${cycle[i]}|${cycle[(i + 1) % cycle.length]}`)
      }
    }
    const cycleText = cycles
      .map((cycle) => `${cycle.join(' → ')} → ${cycle[0]}`)
      .join('；')
    const reported = new Set<string>()
    for (const rel of assetReferenceRels) {
      const source = strField(rel, 'source_biz_id') ?? ''
      const target = strField(rel, 'target_biz_id') ?? ''
      if (!source || !target || !cycleEdges.has(`${source}|${target}`)) continue
      if (reported.has(rel.id)) continue
      reported.add(rel.id)
      err(
        'Relationship',
        rel.id,
        'asset-reference-cycle',
        `asset_reference 形成循环依赖：${cycleText}（道具外观依赖角色，角色又依赖道具）`,
      )
    }
  }

  // asset_variant：禁环，链上对象最多 3 个（本体 + 最多 2 个变体 = 最多 2 条边）
  const variantCycles = detectAssetReferenceCycles(assetVariantEdges)
  if (variantCycles.length > 0) {
    const cycleEdges = new Set<string>()
    for (const cycle of variantCycles) {
      for (let i = 0; i < cycle.length; i += 1) {
        cycleEdges.add(`${cycle[i]}|${cycle[(i + 1) % cycle.length]}`)
      }
    }
    const cycleText = variantCycles
      .map((cycle) => `${cycle.join(' → ')} → ${cycle[0]}`)
      .join('；')
    const reported = new Set<string>()
    for (const rel of assetVariantRels) {
      const source = strField(rel, 'source_biz_id') ?? ''
      const target = strField(rel, 'target_biz_id') ?? ''
      if (!source || !target || !cycleEdges.has(`${source}|${target}`)) continue
      if (reported.has(rel.id)) continue
      reported.add(rel.id)
      err(
        'Relationship',
        rel.id,
        'asset-variant-cycle',
        `asset_variant 形成环：${cycleText}（每个变体只能有一个直接本体且不得成环）`,
      )
    }
  }
  const variantTargetBySource = new Map<string, string>()
  const variantFirstRel = new Map<string, ExchangeObject>()
  for (const rel of assetVariantRels) {
    const source = strField(rel, 'source_biz_id') ?? ''
    const target = strField(rel, 'target_biz_id') ?? ''
    if (!source || !target) continue
    if (!variantTargetBySource.has(source)) {
      variantTargetBySource.set(source, target)
      variantFirstRel.set(source, rel)
    }
  }
  for (const [start, firstRel] of variantFirstRel) {
    const path: string[] = []
    const pos = new Map<string, number>()
    let cur = start
    let cycle = false
    while (variantTargetBySource.has(cur)) {
      if (pos.has(cur)) {
        cycle = true
        break
      }
      pos.set(cur, path.length)
      path.push(cur)
      cur = variantTargetBySource.get(cur)!
    }
    if (cycle) continue
    if (path.length > ASSET_VARIANT_MAX_EDGES) {
      err(
        'Relationship',
        firstRel.id,
        'asset-variant-chain-too-long',
        `asset_variant 链超过 3 个对象（最多 2 条边）：从 ${start} 出发已超过上限；外观已脱离原本体，应另建对象`,
      )
    }
  }

  // ---------- Issue ----------
  for (const issue of doc.issues) {
    if (!strField(issue, 'description') && !isExisting('Issue', issue.id)) {
      err('Issue', issue.id, 'missing-description', 'Issue 必须有 description')
    }
    if (!strField(issue, 'reason') && !isExisting('Issue', issue.id)) {
      err('Issue', issue.id, 'missing-reason', 'Issue 必须有 reason')
    }
    const objectType = strField(issue, 'object_type')?.toLowerCase() ?? ''
    const objectId = strField(issue, 'object_biz_id')
    if (objectType && !(objectType in TYPE_BY_OWNER)) {
      err('Issue', issue.id, 'bad-object-type', `object_type 非法：${objectType}`)
    } else if (!objectType && objectId) {
      // TC-525：有 object_id 无 object_type，指向不明 → error
      err('Issue', issue.id, 'missing-object-type', 'Issue 有 object_id 但缺 object_type')
    } else if (objectType && objectId && !exists(TYPE_BY_OWNER[objectType], objectId)) {
      // TC-526：Issue 指向的对象必须存在，指向缺失 → error
      err('Issue', issue.id, 'missing-ref', `Issue 指向的对象不存在：${objectType}/${objectId}`)
    }
  }

  return { errors, warnings, issues: doc.issues }
}
