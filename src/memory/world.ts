/**
 * src/memory/world.ts — LCL 可演化物化世界状态（Materialized World State + 领域无关实体图谱 + 进展动量）。
 *
 * 把「不可变无损底账（events.jsonl）」投影为有界、可更新、可失效、可消费的工作记忆：
 *   - EntityGraph (v1.5): 领域无关的规范逻辑实体（o01..）、上下文定位符 (context, key, envEpoch)、
 *     四类一等有向关系边 (contains/reaches/derives/aliases)、正交状态 (scope × coverage) 与 ScopeRule 门禁；
 *   - WorldNode: 向后兼容的扁平节点视图（修正「出过 1 个 Flag 就自动 done」的状态塌陷 Bug）；
 *   - WorldCapability: 存活能力（支持通过 invalidate_id 退场）；
 *   - WorldLead: 待消化关键线索/凭据/密钥（完整保留键值，支持 consume_id/invalidate_id 批量维护）；
 *   - WorldMomentum: 当前纪元实质突破动量（严格只计入 in_scope 实体，隔离区/基础设施不污染动量）。
 *
 * 100% 确定性投影：随时可从 events.jsonl 零损失重建，并向后兼容所有历史账本。
 */
import { canonicalizeLocator, evaluateScope } from './scope.js'
import type {
  CompiledSection,
  CoverageGap,
  EntityGraph,
  GraphEdge,
  GraphObject,
  LclEvent,
  LclMeta,
  LeadKind,
  NodeStatus,
  ObjectCoverage,
  ObjectLocator,
  ObjectRelationKind,
  ObjectScope,
  ResolvedClaim,
  ScopeRule,
  WorkingState,
  WorldCapability,
  WorldLead,
  WorldMomentum,
  WorldNode,
} from './types.js'

const FALLBACK_ENV_EPOCH = 1
const PHANTOM_NODE_NAMES = new Set(['general', 'campaign'])
const NEGATIVE_FINDING_RE = /(?:无新|全灭|未命中|负结论|收口快照|全部失败|零命中|不可达|no\s+new\s+finding)/i
const OBJ_URI_RE = /^lcl:\/\/(?:obj|asset|entity)\/([^/?#]+)/i
const SVC_URI_RE = /^lcl:\/\/svc\/([^/?#]+)\/([^?#]+)/i
const OBJ_ID_RE = /^o\d{2,}$/i

function scrub(text: string): string {
  return String(text ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
}

function cut(text: string, maxLen: number): string {
  const s = scrub(text)
  return s.length <= maxLen ? s : `${s.slice(0, Math.max(0, maxLen - 1))}…`
}

function eventEpochOf(ev: LclEvent): number {
  return typeof ev.envEpoch === 'number' ? ev.envEpoch : FALLBACK_ENV_EPOCH
}

function nodeKeyOf(ev: LclEvent): string {
  const raw = scrub(ev.nodeId ?? ev.section ?? '')
  return raw || 'general'
}

export function normalizeIdList(single?: string, list?: string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const pushFrom = (raw: string | undefined) => {
    if (!raw) return
    for (const token of raw.split(/[\s,;]+/)) {
      const clean = token.trim().toLowerCase()
      if (clean && !seen.has(clean)) {
        seen.add(clean)
        out.push(clean)
      }
    }
  }
  if (Array.isArray(list)) {
    for (const item of list) pushFrom(item)
  }
  pushFrom(single)
  return out
}

function inferLeadKind(ev: LclEvent): LeadKind {
  if (ev.leadKind) return ev.leadKind
  const t = ev.text.toLowerCase()
  if (/(?:api_?key|secret_?key|backup[:_-]?key|signing|token|jwt|bearer)/i.test(t)) return 'key'
  if (/(?:\/api\/|endpoint|admin_email|internal_hosts|config|port|:\d{2,5})/i.test(t)) return 'config'
  if (/(?:\.enc|\.bak|\.zip|\.sql|\.tar|backup)/i.test(t)) return 'artifact'
  return 'credential'
}

function isSubstantiveNodeName(raw: string | undefined): boolean {
  const clean = scrub(raw ?? '').toLowerCase()
  return Boolean(clean) && !PHANTOM_NODE_NAMES.has(clean)
}

function locatorIndexKey(context: string, canonical: string): string {
  return `${(context.trim() || 'root').toLowerCase()}|${canonical.toLowerCase()}`
}

function unwrapObjectRef(raw: string | undefined): { idRef?: string; serviceSuffix?: string; locator?: string } {
  const trimmed = scrub(raw ?? '')
  if (!trimmed) return {}
  const svcMatch = trimmed.match(SVC_URI_RE)
  if (svcMatch) {
    return {
      idRef: decodeURIComponent(svcMatch[1]!).toLowerCase(),
      serviceSuffix: decodeURIComponent(svcMatch[2]!),
    }
  }
  const objMatch = trimmed.match(OBJ_URI_RE)
  if (objMatch) {
    const inner = decodeURIComponent(objMatch[1]!)
    return OBJ_ID_RE.test(inner) ? { idRef: inner.toLowerCase() } : { locator: canonicalizeLocator(inner) }
  }
  if (OBJ_ID_RE.test(trimmed)) {
    return { idRef: trimmed.toLowerCase() }
  }
  return { locator: canonicalizeLocator(trimmed) }
}

/** 按稳定短 ID（o01）、lcl://obj/<id> 或上下文定位符解析图谱实体；支持命名空间隔离。 */
export function resolveGraphObject(
  graph: EntityGraph,
  ref: string | undefined,
  preferredContext?: string,
): GraphObject | undefined {
  if (!ref) return undefined
  const parsed = unwrapObjectRef(ref)
  if (parsed.idRef) {
    return graph.objects.find((o) => o.id.toLowerCase() === parsed.idRef)
  }
  const loc = parsed.locator
  if (!loc) return undefined
  const ctx = (preferredContext ?? 'root').trim() || 'root'
  const exactCtxId = graph.byLocator[locatorIndexKey(ctx, loc)]
  if (exactCtxId) return graph.objects.find((o) => o.id === exactCtxId)
  // 若指定了非 root 派生视点（如 via:o01），绝不静默串到 root 视点里的同名地址，避免命名空间碰撞。
  if (ctx.toLowerCase() !== 'root') return undefined
  const lc = loc.toLowerCase()
  return (
    graph.objects.find((o) => o.primaryKey.toLowerCase() === lc)
    ?? graph.objects.find((o) => o.locators.some((l) => l.context.toLowerCase() === 'root' && l.canonical.toLowerCase() === lc))
  )
}

function seedRootAnchors(rules: ScopeRule[], meta: LclMeta | undefined, effectiveEnvEpoch: number): string[] {
  const anchors: string[] = []
  const seen = new Set<string>()
  const push = (raw: string) => {
    const c = canonicalizeLocator(raw)
    if (!c) return
    const lc = c.toLowerCase()
    if (seen.has(lc)) return
    seen.add(lc)
    anchors.push(c)
  }
  for (const r of rules) {
    if (r.effect !== 'allow' || r.matcher.kind !== 'exact') continue
    if (typeof r.envEpoch === 'number' && r.envEpoch !== effectiveEnvEpoch) continue
    if (r.contexts?.length && !r.contexts.some((c) => c === '*' || c.toLowerCase() === 'root')) continue
    push(r.matcher.value)
  }
  if (anchors.length === 0 && meta?.targetHint) {
    for (const part of meta.targetHint.split(/[,;]+/)) {
      const clean = canonicalizeLocator(part)
      if (clean && !/\s/.test(clean) && clean.length <= 128) push(clean)
    }
  }
  return anchors
}

function projectEntityGraph({
  ordered,
  sections,
  effectiveEnvEpoch,
  claims,
  meta,
  capabilities,
  leads,
  invalidatedSet,
}: {
  ordered: LclEvent[]
  sections: CompiledSection[]
  effectiveEnvEpoch: number
  claims: ResolvedClaim[]
  meta?: LclMeta
  capabilities: WorldCapability[]
  leads: WorldLead[]
  invalidatedSet: Set<string>
}): { graph: EntityGraph; eventObjectId: Map<string, string> } {
  const rules = Array.isArray(meta?.scopeRules) ? meta!.scopeRules : []
  const objects: GraphObject[] = []
  const objById = new Map<string, GraphObject>()
  const byLocator: Record<string, string> = {}
  const edges: GraphEdge[] = []
  const edgeKeys = new Set<string>()
  const eventObjectId = new Map<string, string>()

  const mintObject = (init: {
    key: string
    context: string
    type?: string
    scope: ObjectScope
    envEpoch: number
    seq: number
    label?: string
    summary?: string
    quarantineReason?: string
  }): GraphObject => {
    const id = `o${String(objects.length + 1).padStart(2, '0')}`
    const canonical = canonicalizeLocator(init.key) || init.key
    const loc: ObjectLocator = {
      context: init.context,
      key: init.key,
      canonical,
      envEpoch: init.envEpoch,
      ...(init.envEpoch < effectiveEnvEpoch ? { stale: true } : {}),
    }
    const obj: GraphObject = {
      id,
      type: init.type || 'entity',
      label: init.label || canonical,
      scope: init.scope,
      coverage: init.seq === 0 ? 'unexplored' : 'active',
      primaryKey: canonical,
      locators: [loc],
      capabilities: [],
      leads: [],
      verifiedClaims: 0,
      confirmedDeadCount: 0,
      lastSeq: init.seq,
      envEpoch: init.envEpoch,
      summary: init.summary || canonical,
      ...(init.quarantineReason ? { quarantineReason: init.quarantineReason } : {}),
    }
    objects.push(obj)
    objById.set(id, obj)
    byLocator[locatorIndexKey(init.context, canonical)] = id
    return obj
  }

  const attachLocator = (obj: GraphObject, context: string, rawKey: string, envEpoch: number) => {
    const canonical = canonicalizeLocator(rawKey)
    if (!canonical) return
    const idxKey = locatorIndexKey(context, canonical)
    byLocator[idxKey] = obj.id
    const existing = obj.locators.find(
      (l) => l.context.toLowerCase() === context.toLowerCase() && l.canonical.toLowerCase() === canonical.toLowerCase(),
    )
    if (existing) {
      if (envEpoch > existing.envEpoch) {
        existing.envEpoch = envEpoch
        if (envEpoch < effectiveEnvEpoch) existing.stale = true
        else delete existing.stale
      }
    } else {
      obj.locators.push({
        context,
        key: rawKey,
        canonical,
        envEpoch,
        ...(envEpoch < effectiveEnvEpoch ? { stale: true } : {}),
      })
    }
  }

  const addEdge = (edge: GraphEdge) => {
    if (!edge.from || !edge.to || edge.from === edge.to) return
    const key = `${edge.from}|${edge.to}|${edge.rel}|${edge.context.toLowerCase()}`
    if (edgeKeys.has(key)) return
    edgeKeys.add(key)
    edges.push(edge)
  }

  // 0. 从声明式锚点或 targetHint 预置 root 实体（o01..）
  for (const anchorKey of seedRootAnchors(rules, meta, effectiveEnvEpoch)) {
    mintObject({
      key: anchorKey,
      context: 'root',
      type: 'anchor',
      scope: 'root',
      envEpoch: effectiveEnvEpoch,
      seq: 0,
      label: anchorKey,
      summary: `root anchor (${anchorKey})`,
    })
  }

  const graphView: EntityGraph = { effectiveEnvEpoch, objects, edges, byLocator, rules }

  // 1. 按时间顺序重放事件，投影实体、定位符、视点归属与有向边
  for (const ev of ordered) {
    if (ev.kind === 'complete' || ev.kind === 'env_reset' || ev.kind === 'blocked') continue
    const rawTarget = isSubstantiveNodeName(ev.nodeId)
      ? scrub(ev.nodeId!)
      : isSubstantiveNodeName(ev.section)
        ? scrub(ev.section)
        : ''
    if (!rawTarget) continue
    if (invalidatedSet.has(ev.id.toLowerCase()) && !isSubstantiveNodeName(ev.nodeId)) continue

    const ep = eventEpochOf(ev)
    const parsedTarget = unwrapObjectRef(rawTarget)
    const viaRefRaw = ev.viaNodeId ?? (ev.context?.toLowerCase().startsWith('via:') ? ev.context.slice(4) : undefined)
    const viaObj = viaRefRaw ? resolveGraphObject(graphView, viaRefRaw, 'root') ?? objects.find((o) => o.primaryKey.toLowerCase() === canonicalizeLocator(viaRefRaw).toLowerCase()) : undefined

    const effectiveContext =
      ev.context?.trim()
      || (viaObj ? `via:${viaObj.id}` : 'root')

    // 若事件声明 aliasOf，优先把新定位符归并到既有规范实体
    let targetObj: GraphObject | undefined
    if (ev.aliasOf) {
      const aliasTarget =
        resolveGraphObject(graphView, ev.aliasOf, 'root')
        ?? objects.find((o) => o.primaryKey.toLowerCase() === canonicalizeLocator(ev.aliasOf!).toLowerCase())
      if (aliasTarget) {
        if (parsedTarget.locator) {
          const prevId = byLocator[locatorIndexKey(effectiveContext, parsedTarget.locator)]
          attachLocator(aliasTarget, effectiveContext, parsedTarget.locator, ep)
          if (prevId && prevId !== aliasTarget.id) {
            addEdge({
              from: aliasTarget.id,
              to: prevId,
              rel: 'aliases',
              context: effectiveContext,
              evidenceId: ev.id,
              envEpoch: ep,
            })
          }
        }
        targetObj = aliasTarget
      }
    }

    if (!targetObj) {
      if (parsedTarget.idRef) {
        targetObj = objById.get(parsedTarget.idRef)
      } else if (parsedTarget.locator) {
        targetObj = resolveGraphObject(graphView, parsedTarget.locator, effectiveContext)
        // 若是 root 视点且规则里有精确匹配某既有 root 锚点（如 10.0.161.104 匹配锚点 10.0.161.104:80），绑定到该锚点而非裂成第二个实体
        if (!targetObj && effectiveContext === 'root' && rules.length > 0) {
          const matchedAnchor = objects.find(
            (o) =>
              o.scope === 'root'
              && evaluateScope({
                key: parsedTarget.locator!,
                context: 'root',
                rules: [{ effect: 'allow', matcher: { kind: 'exact', value: o.primaryKey } }],
              }).decision === 'allow',
          )
          if (matchedAnchor) {
            attachLocator(matchedAnchor, 'root', parsedTarget.locator, ep)
            targetObj = matchedAnchor
          }
        }
      }
    }

    if (!targetObj) {
      const keyForEval = parsedTarget.locator || rawTarget
      const decision = evaluateScope({
        key: keyForEval,
        context: effectiveContext,
        rules,
        envEpoch: effectiveEnvEpoch,
        viaObject: viaObj
          ? { id: viaObj.id, scope: viaObj.scope, hasCapability: viaObj.capabilities.length > 0 }
          : null,
      })

      let scope: ObjectScope = 'in_scope'
      let quarantineReason: string | undefined
      if (decision.decision === 'deny' || decision.decision === 'require_context') {
        scope = 'quarantined'
        quarantineReason =
          decision.reason
          ?? (decision.decision === 'require_context'
            ? `需要派生视点访问（禁止在 ${effectiveContext} 视点直接操作）`
            : `命中边界拒绝规则（context=${effectiveContext}）`)
      } else if (decision.decision === 'mark_infra' || ev.objectScope === 'infra') {
        scope = 'infra'
      } else if (ev.objectScope === 'quarantined') {
        scope = 'quarantined'
        quarantineReason = '显式标记为隔离区对象'
      }

      targetObj = mintObject({
        key: keyForEval,
        context: effectiveContext,
        type: ev.objectType || (parsedTarget.serviceSuffix ? 'service' : 'entity'),
        scope,
        envEpoch: ep,
        seq: ev.seq,
        label: cut(ev.text, 55),
        summary: cut(ev.text, 110),
        ...(quarantineReason ? { quarantineReason } : {}),
      })
    } else {
      if (ev.objectType && (targetObj.type === 'entity' || targetObj.type === 'anchor')) {
        targetObj.type = ev.objectType
      }
      if (ev.objectScope === 'infra' && targetObj.scope !== 'root') {
        targetObj.scope = 'infra'
      } else if (ev.objectScope === 'quarantined' && targetObj.scope !== 'root') {
        targetObj.scope = 'quarantined'
      }
      if (parsedTarget.serviceSuffix) {
        attachLocator(targetObj, effectiveContext, `${targetObj.primaryKey}/${parsedTarget.serviceSuffix}`, ep)
      }
    }

    eventObjectId.set(ev.id, targetObj.id)

    if (ev.seq >= targetObj.lastSeq) {
      targetObj.lastSeq = ev.seq
      targetObj.summary = cut(ev.text, 110)
    }
    if (ep > targetObj.envEpoch) targetObj.envEpoch = ep

    // 能力归档（只追加未作废的 primitive，供后续事件里的 inherited_from 校验实时可见！）
    if (ev.kind === 'primitive' && !invalidatedSet.has(ev.id.toLowerCase())) {
      if (!targetObj.capabilities.includes(ev.id)) targetObj.capabilities.push(ev.id)
    }
    // 若先前被判为 quarantined 是因为父节点尚未具备能力，不自动洗白旧事件；新事件可按最新能力正常判定。

    // 显式父子 contains 边
    if (ev.parentObject) {
      const parentObj =
        resolveGraphObject(graphView, ev.parentObject, 'root')
        ?? objects.find((o) => o.primaryKey.toLowerCase() === canonicalizeLocator(ev.parentObject!).toLowerCase())
      if (parentObj && parentObj.id !== targetObj.id) {
        addEdge({
          from: parentObj.id,
          to: targetObj.id,
          rel: 'contains',
          context: effectiveContext,
          evidenceId: ev.id,
          envEpoch: ep,
        })
      }
    }
    // 经由 reaches 边
    if (viaObj && viaObj.id !== targetObj.id) {
      addEdge({
        from: viaObj.id,
        to: targetObj.id,
        rel: 'reaches',
        context: effectiveContext,
        evidenceId: ev.id,
        envEpoch: ep,
      })
    }

    // 覆盖态更新（绝不因 verifiedClaims 自动翻成 exhausted！）
    if (ev.coverageStatus) {
      targetObj.coverage = ev.coverageStatus
    } else if (ev.nodeStatus === 'exhausted') {
      targetObj.coverage = 'exhausted'
    } else if (targetObj.coverage === 'unexplored') {
      targetObj.coverage = 'active'
    }
  }

  // 2. 汇总每个实体的存活能力、未消费线索、已验证主张与死路计数
  const secByKey = new Map<string, CompiledSection>()
  for (const s of sections) secByKey.set(canonicalizeLocator(s.section).toLowerCase(), s)

  for (const obj of objects) {
    obj.capabilities = capabilities
      .filter((c) => c.status === 'active' && eventObjectId.get(c.id) === obj.id)
      .map((c) => c.id)
    obj.leads = leads
      .filter((l) => l.status === 'unconsumed' && eventObjectId.get(l.id) === obj.id)
      .map((l) => l.id)
    obj.verifiedClaims = claims.filter(
      (c) =>
        eventObjectId.get(c.event.id) === obj.id
        && c.status === 'verified',
    ).length

    const matchedSec = obj.locators
      .map((l) => secByKey.get(l.canonical.toLowerCase()))
      .find(Boolean)
    obj.confirmedDeadCount = matchedSec
      ? matchedSec.deadEnds.filter((d) => d.status === 'confirmed').length
      : 0

    if (
      matchedSec?.status === 'confirmed_dead'
      && obj.capabilities.length === 0
      && obj.leads.length === 0
      && obj.scope !== 'root'
    ) {
      obj.coverage = 'exhausted'
    }

    for (const loc of obj.locators) {
      if (loc.envEpoch < effectiveEnvEpoch) loc.stale = true
      else delete loc.stale
    }
  }

  return { graph: graphView, eventObjectId }
}

export function projectWorkingState({
  events,
  sections,
  effectiveEnvEpoch,
  claims,
  meta,
}: {
  events: LclEvent[]
  sections: CompiledSection[]
  effectiveEnvEpoch: number
  claims: ResolvedClaim[]
  meta?: LclMeta
}): WorkingState {
  const ordered = [...events].sort((a, b) => a.seq - b.seq)
  const capById = new Map<string, WorldCapability>()
  const leadById = new Map<string, WorldLead>()
  const capabilities: WorldCapability[] = []
  const leads: WorldLead[] = []
  const invalidatedSet = new Set<string>()
  const triedNodesByLeadId = new Map<string, Set<string>>()

  // 1. 提取能力（primitive）与线索（cred 或显式 leadKind）
  for (const ev of ordered) {
    if (ev.kind === 'complete' || ev.kind === 'env_reset' || ev.kind === 'blocked') continue
    const nKey = nodeKeyOf(ev)
    const epoch = eventEpochOf(ev)

    if (ev.kind === 'primitive') {
      const cap: WorldCapability = {
        id: ev.id,
        nodeId: nKey,
        summary: cut(ev.text, 180),
        status: 'active',
        reusableAcrossEpochs: true,
        ...(ev.raw ? { raw: ev.raw } : {}),
        envEpoch: epoch,
      }
      capById.set(ev.id.toLowerCase(), cap)
      capabilities.push(cap)
    }

    if (ev.kind === 'cred' || ev.leadKind) {
      const lead: WorldLead = {
        id: ev.id,
        nodeId: nKey,
        kind: inferLeadKind(ev),
        // 密钥、口令、内网配置等线索必须保留完整关键值，绝不 80 字截断。
        summary: cut(ev.text, 320),
        status: 'unconsumed',
        ...(ev.raw ? { raw: ev.raw } : {}),
        envEpoch: epoch,
      }
      leadById.set(ev.id.toLowerCase(), lead)
      leads.push(lead)
      const tried = new Set<string>()
      if (isSubstantiveNodeName(nKey)) tried.add(canonicalizeLocator(nKey).toLowerCase())
      triedNodesByLeadId.set(ev.id.toLowerCase(), tried)
    }
  }

  // 2. 应用模型显式整理动作（支持逗号/空白分隔批量 invalidate_id 与 consume_id + refuted confirmed）
  for (const ev of ordered) {
    const evNodeLc = isSubstantiveNodeName(nodeKeyOf(ev)) ? canonicalizeLocator(nodeKeyOf(ev)).toLowerCase() : ''
    for (const tid of normalizeIdList(ev.invalidateId, ev.invalidateIds)) {
      invalidatedSet.add(tid)
      const cap = capById.get(tid)
      if (cap) {
        cap.status = 'invalidated'
        cap.invalidatedBy = ev.id
        cap.invalidatedReason = cut(ev.text, 120)
      }
      const lead = leadById.get(tid)
      if (lead) {
        lead.status = 'dead'
        lead.consumedBy = ev.id
        lead.consumedNote = cut(ev.text, 120)
      }
    }
    if (ev.kind === 'refute' && ev.outcome === 'confirmed' && ev.targetEventId) {
      const tid = ev.targetEventId.trim().toLowerCase()
      const cap = capById.get(tid)
      if (cap) {
        cap.status = 'invalidated'
        cap.invalidatedBy = ev.id
        cap.invalidatedReason = cut(ev.text, 120)
      }
    }
    for (const tid of normalizeIdList(ev.consumeId, ev.consumeIds)) {
      const lead = leadById.get(tid)
      if (lead) {
        lead.status = 'consumed'
        lead.consumedBy = ev.id
        lead.consumedNote = cut(ev.text, 120)
        if (evNodeLc && eventEpochOf(ev) === effectiveEnvEpoch) {
          triedNodesByLeadId.get(tid)?.add(evNodeLc)
        }
      }
    }
    if (
      evNodeLc
      && eventEpochOf(ev) === effectiveEnvEpoch
      && (ev.kind === 'finding' || ev.kind === 'deadend' || ev.kind === 'primitive')
    ) {
      for (const m of ev.text.matchAll(/\b(e\d{3,})\b/gi)) {
        const refId = m[1]?.toLowerCase()
        if (refId && triedNodesByLeadId.has(refId)) {
          triedNodesByLeadId.get(refId)!.add(evNodeLc)
        }
      }
    }
  }

  // 2.5 先投影规范实体图谱（EntityGraph），再基于归属过滤动量与覆盖率矩阵
  const { graph, eventObjectId } = projectEntityGraph({
    ordered,
    sections,
    effectiveEnvEpoch,
    claims,
    ...(meta ? { meta } : {}),
    capabilities,
    leads,
    invalidatedSet,
  })
  const objById = new Map(graph.objects.map((o) => [o.id, o]))
  const isEventInScope = (ev: LclEvent): boolean => {
    const oid = eventObjectId.get(ev.id)
    if (!oid) return true
    const obj = objById.get(oid)
    return !obj || obj.scope === 'root' || obj.scope === 'in_scope'
  }

  // 把已尝试节点同时补充进实体 ID 维度，支持按 objId 与按 locator 双向去重
  for (const ev of ordered) {
    const oid = eventObjectId.get(ev.id)
    if (!oid || eventEpochOf(ev) !== effectiveEnvEpoch) continue
    for (const tid of normalizeIdList(ev.consumeId, ev.consumeIds)) {
      triedNodesByLeadId.get(tid)?.add(oid.toLowerCase())
    }
    if (ev.kind === 'finding' || ev.kind === 'deadend' || ev.kind === 'primitive') {
      for (const m of ev.text.matchAll(/\b(e\d{3,})\b/gi)) {
        const refId = m[1]?.toLowerCase()
        if (refId && triedNodesByLeadId.has(refId)) {
          triedNodesByLeadId.get(refId)!.add(oid.toLowerCase())
        }
      }
    }
  }
  for (const lead of leads) {
    const oid = eventObjectId.get(lead.id)
    if (oid) triedNodesByLeadId.get(lead.id.toLowerCase())?.add(oid.toLowerCase())
    const tried = triedNodesByLeadId.get(lead.id.toLowerCase())
    if (tried && tried.size > 0) lead.triedNodes = [...tried]
  }

  // 3. 聚合向后兼容的 WorldNode（只保留非隔离节点或历史兼容节点，并修复 hasVerified 自动 done Bug）
  const secByName = new Map<string, CompiledSection>()
  for (const s of sections) secByName.set(canonicalizeLocator(s.section).toLowerCase(), s)

  const totalVerifiedInEpoch = claims.filter(
    (c) => c.status === 'verified' && eventEpochOf(c.event) === effectiveEnvEpoch,
  ).length
  const expectedDeliverables = typeof meta?.expectedFlags === 'number' && meta.expectedFlags > 0 ? meta.expectedFlags : 0
  const multiDeliverablePending = expectedDeliverables > 1 && totalVerifiedInEpoch < expectedDeliverables

  const nodeAccum = new Map<
    string,
    {
      id: string
      parentNodeId?: string
      explicitStatus?: NodeStatus
      lastSeq: number
      maxEpoch: number
      label: string
      summary: string
      objectId?: string
    }
  >()

  for (const ev of ordered) {
    if (ev.kind === 'complete' || ev.kind === 'env_reset' || ev.kind === 'blocked') continue
    if (!isEventInScope(ev)) continue
    const hasExplicitNode = isSubstantiveNodeName(ev.nodeId)
    const rawSection = scrub(ev.section ?? '')
    if (!hasExplicitNode && !isSubstantiveNodeName(rawSection)) continue
    if (invalidatedSet.has(ev.id.toLowerCase()) && !hasExplicitNode) continue

    const oid = eventObjectId.get(ev.id)
    const mappedObj = oid ? objById.get(oid) : undefined
    const rawNode = mappedObj?.primaryKey || canonicalizeLocator(hasExplicitNode ? scrub(ev.nodeId!) : rawSection)
    if (!rawNode) continue
    const keyLc = rawNode.toLowerCase()
    const ep = eventEpochOf(ev)
    const acc = nodeAccum.get(keyLc) ?? {
      id: rawNode,
      lastSeq: ev.seq,
      maxEpoch: ep,
      label: cut(ev.text, 55),
      summary: cut(ev.text, 110),
      ...(oid ? { objectId: oid } : {}),
    }
    if (ev.viaNodeId && scrub(ev.viaNodeId)) {
      const viaObj = resolveGraphObject(graph, ev.viaNodeId, 'root')
      const parentKey = viaObj?.primaryKey ?? canonicalizeLocator(ev.viaNodeId)
      if (parentKey && parentKey.toLowerCase() !== keyLc) {
        acc.parentNodeId = parentKey
      }
    }
    if (ev.nodeStatus) acc.explicitStatus = ev.nodeStatus
    if (ev.seq >= acc.lastSeq) {
      acc.lastSeq = ev.seq
      acc.summary = cut(ev.text, 110)
    }
    if (ep > acc.maxEpoch) acc.maxEpoch = ep
    nodeAccum.set(keyLc, acc)
  }

  const nodes: WorldNode[] = []
  for (const [keyLc, acc] of nodeAccum) {
    const mappedObj = acc.objectId ? objById.get(acc.objectId) : undefined
    const nodeCaps = capabilities.filter(
      (c) =>
        c.status === 'active'
        && (acc.objectId
          ? eventObjectId.get(c.id) === acc.objectId
          : canonicalizeLocator(c.nodeId).toLowerCase() === keyLc),
    )
    const nodeLeads = leads.filter(
      (l) =>
        l.status === 'unconsumed'
        && (acc.objectId
          ? eventObjectId.get(l.id) === acc.objectId
          : canonicalizeLocator(l.nodeId).toLowerCase() === keyLc),
    )
    const sec = secByName.get(keyLc)
    const confirmedDeadCount = mappedObj?.confirmedDeadCount ?? (sec ? sec.deadEnds.filter((d) => d.status === 'confirmed').length : 0)

    const nodeClaims = claims.filter(
      (c) =>
        (acc.objectId
          ? eventObjectId.get(c.event.id) === acc.objectId
          : canonicalizeLocator(c.event.nodeId ?? c.event.section ?? 'general').toLowerCase() === keyLc)
        && c.status !== 'stale'
        && c.status !== 'superseded',
    )
    const hasVerified = nodeClaims.some((c) => c.status === 'verified')
    const hasOpenClaim = nodeClaims.some((c) => c.status === 'candidate' || c.status === 'rejected')

    let status: NodeStatus
    if (acc.explicitStatus) {
      status = acc.explicitStatus
    } else if (mappedObj?.coverage === 'exhausted') {
      status = 'exhausted'
    } else if (
      hasVerified
      && !hasOpenClaim
      && nodeLeads.length === 0
      && nodeCaps.length === 0
      && !multiDeliverablePending
    ) {
      status = 'done'
    } else if (sec?.status === 'confirmed_dead' && nodeCaps.length === 0) {
      status = 'exhausted'
    } else if (acc.maxEpoch === effectiveEnvEpoch || nodeCaps.length > 0 || nodeLeads.length > 0) {
      status = 'active'
    } else {
      status = 'discovered'
    }

    nodes.push({
      id: acc.id,
      label: acc.label || acc.id,
      status,
      ...(acc.parentNodeId ? { parentNodeId: acc.parentNodeId } : {}),
      activeCapabilities: nodeCaps.map((c) => c.id),
      unconsumedLeads: nodeLeads.map((l) => l.id),
      confirmedDeadCount,
      lastSeq: acc.lastSeq,
      envEpoch: acc.maxEpoch,
      summary: acc.summary,
    })
  }

  const nodePriority = (n: WorldNode): number => {
    if (n.status === 'active' || n.status === 'blocked' || n.activeCapabilities.length > 0) return 0
    if (n.unconsumedLeads.some((lid) => leadById.get(lid.toLowerCase())?.envEpoch === effectiveEnvEpoch)) return 0
    if (n.status === 'discovered') return 1
    return 2
  }
  nodes.sort((a, b) => {
    const ae = a.envEpoch === effectiveEnvEpoch ? 0 : 1
    const be = b.envEpoch === effectiveEnvEpoch ? 0 : 1
    if (ae !== be) return ae - be
    const ap = nodePriority(a)
    const bp = nodePriority(b)
    if (ap !== bp) return ap - bp
    return b.lastSeq - a.lastSeq
  })

  // 4. 计算当前纪元实质进展动量（严格仅统计 in_scope / root 实体，quarantined & infra 零污染）
  const seenObjectsInEpoch = new Set<string>()
  let lastBreakthroughAt: string | null = null
  let lastBreakthroughSeq = 0
  let lastEventAt: string | null = null
  let currentEpochEvents = 0

  for (const ev of ordered) {
    if (eventEpochOf(ev) !== effectiveEnvEpoch) continue
    currentEpochEvents += 1
    lastEventAt = ev.ts
    if (!isEventInScope(ev)) continue
    const oid = eventObjectId.get(ev.id) ?? (isSubstantiveNodeName(ev.nodeId) ? canonicalizeLocator(ev.nodeId!).toLowerCase() : '')
    const isBreakthrough =
      (ev.kind === 'flag' && Boolean(ev.flagValue))
      || ev.kind === 'cred'
      || Boolean(ev.leadKind)
      || ev.kind === 'primitive'
      || (ev.kind === 'refute' && ev.outcome === 'broken')
      || (ev.kind === 'verify' && ev.verifyOutcome === 'verified')
      || (
        ev.kind === 'finding'
        && Boolean(oid)
        && !seenObjectsInEpoch.has(oid)
        && !NEGATIVE_FINDING_RE.test(ev.text)
      )
    if (oid) seenObjectsInEpoch.add(oid)
    if (isBreakthrough) {
      lastBreakthroughAt = ev.ts
      lastBreakthroughSeq = ev.seq
    }
  }

  const eventsSinceBreakthrough = ordered.filter(
    (ev) =>
      eventEpochOf(ev) === effectiveEnvEpoch
      && isEventInScope(ev)
      && ev.seq > lastBreakthroughSeq
      && (ev.kind === 'finding' || ev.kind === 'deadend' || (ev.kind === 'refute' && ev.outcome !== 'broken')),
  ).length

  const momentum: WorldMomentum = {
    lastBreakthroughAt,
    lastBreakthroughSeq,
    lastEventAt,
    eventsSinceBreakthrough,
    currentEpochEvents,
    activeNodes: nodes.filter(
      (n) => n.envEpoch === effectiveEnvEpoch && (n.status === 'active' || n.status === 'blocked'),
    ).length,
    activeCapabilities: capabilities.filter((c) => {
      if (c.status !== 'active') return false
      const oid = eventObjectId.get(c.id)
      const obj = oid ? objById.get(oid) : undefined
      return !obj || obj.scope === 'root' || obj.scope === 'in_scope'
    }).length,
    unconsumedCurrentLeads: leads.filter((l) => {
      if (l.status !== 'unconsumed' || l.envEpoch !== effectiveEnvEpoch) return false
      const oid = eventObjectId.get(l.id)
      const obj = oid ? objById.get(oid) : undefined
      return !obj || obj.scope === 'root' || obj.scope === 'in_scope'
    }).length,
  }

  // 5. 计算跨实体覆盖率缺口（严格仅针对 scope ∈ {root, in_scope} 且未 exhausted 的实体）
  const coverageGaps: CoverageGap[] = []
  const openInScopeObjects = graph.objects.filter(
    (o) =>
      (o.scope === 'root' || o.scope === 'in_scope')
      && o.coverage !== 'exhausted'
      && o.envEpoch === effectiveEnvEpoch,
  )
  if (openInScopeObjects.length >= 2) {
    for (let i = leads.length - 1; i >= 0; i -= 1) {
      const lead = leads[i]!
      if (lead.envEpoch !== effectiveEnvEpoch || lead.status === 'dead') continue
      if (lead.kind !== 'credential' && lead.kind !== 'key' && lead.kind !== 'artifact') continue
      const originOid = eventObjectId.get(lead.id)
      const originObj = originOid ? objById.get(originOid) : undefined
      if (originObj && originObj.scope !== 'root' && originObj.scope !== 'in_scope') continue
      const tried = triedNodesByLeadId.get(lead.id.toLowerCase()) ?? new Set<string>()
      const untestedObjs = openInScopeObjects
        .filter((o) => {
          if (originOid && o.id === originOid) return false
          if (tried.has(o.id.toLowerCase())) return false
          if (o.locators.some((l) => tried.has(l.canonical.toLowerCase()))) return false
          return true
        })
      if (untestedObjs.length > 0) {
        coverageGaps.push({
          leadId: lead.id,
          kind: lead.kind,
          summary: cut(lead.summary, 90),
          originNodeId: originObj?.primaryKey ?? lead.nodeId,
          untestedNodes: untestedObjs.slice(0, 6).map((o) => o.primaryKey),
          untestedObjectIds: untestedObjs.slice(0, 6).map((o) => o.id),
        })
        if (coverageGaps.length >= 8) break
      }
    }
  }

  return {
    effectiveEnvEpoch,
    nodes,
    capabilities,
    leads,
    coverageGaps,
    invalidatedEventIds: [...invalidatedSet],
    momentum,
    graph,
  }
}

export function renderScopeMarkdown(rules: ScopeRule[], effectiveEnvEpoch: number, targetHint?: string): string {
  const lines: string[] = [
    `# LCL 声明式作业边界 (Env#${effectiveEnvEpoch})`,
    ...(targetHint ? [`- **入口提示**: ${scrub(targetHint)}`] : []),
    `- **生效规则数**: ${rules.length}`,
    '',
  ]
  if (rules.length === 0) {
    lines.push('- （未配置显式 ScopeRule，当前为默认开放模式；可由驱动或 `lcl_write(kind="init", scope_rules=...)` 声明边界规则。）')
    return lines.join('\n')
  }
  rules.forEach((r, idx) => {
    const ctx = r.contexts?.length ? r.contexts.join(',') : '*'
    const ep = typeof r.envEpoch === 'number' ? ` · Env#${r.envEpoch}` : ''
    const m = r.matcher
    const desc =
      m.kind === 'exact'
        ? `exact(${m.value})`
        : m.kind === 'prefix'
          ? `prefix(${m.value})`
          : m.kind === 'suffix'
            ? `suffix(${m.value})`
            : m.kind === 'regex'
              ? `regex(/${m.pattern}/${m.flags ?? 'i'})`
              : m.kind === 'cidr'
                ? `cidr(${m.cidr})`
                : `inherited_from(requireCapability=${Boolean(m.requireCapability)})`
    lines.push(`${idx + 1}. **${r.effect.toUpperCase()}** [ctx=${ctx}${ep}] \`${desc}\`${r.reason ? ` — ${scrub(r.reason)}` : ''}`)
  })
  return lines.join('\n')
}

export function renderGraphMarkdown(world: WorkingState, goal: string, opts: { includeAll?: boolean } = {}): string {
  const g = world.graph
  const inScope = g.objects.filter((o) => o.scope === 'root' || o.scope === 'in_scope')
  const hidden = g.objects.filter((o) => o.scope === 'infra' || o.scope === 'quarantined')
  const lines: string[] = [
    `# LCL 实体关系图谱 (Env#${g.effectiveEnvEpoch})`,
    `- **目标**: ${scrub(goal)}`,
    `- **范围实体**: ${inScope.length} 活跃/锚点 · 隔离/基础设施=${hidden.length} · 有向关系边=${g.edges.length}`,
    '',
    '## 🌐 规范实体清单（`lcl://obj/<id>`）',
  ]
  const visible = opts.includeAll ? g.objects : inScope
  if (visible.length === 0) {
    lines.push('- （暂无已登记实体）')
  } else {
    for (const o of visible) {
      const locs = o.locators
        .map((l) => `${l.context}:${l.canonical}${l.stale ? '(stale)' : ''}`)
        .join(', ')
      const qTag = o.quarantineReason ? ` · 原因=${o.quarantineReason}` : ''
      lines.push(
        `- **lcl://obj/${o.id}** [${o.scope} · ${o.coverage} · type=${o.type}] (${locs}) · 能力=${o.capabilities.length} · 线索=${o.leads.length} · 已验=${o.verifiedClaims}${qTag}: ${o.summary}`,
      )
    }
  }
  if (g.edges.length > 0) {
    lines.push('', `## 🔗 有向关系边 (${g.edges.length})`)
    for (const e of g.edges) {
      lines.push(`- \`lcl://obj/${e.from}\` --[**${e.rel}** · ctx=${e.context} · ${e.evidenceId}]--> \`lcl://obj/${e.to}\``)
    }
  }
  if (!opts.includeAll && hidden.length > 0) {
    lines.push(
      '',
      `> 另有 ${hidden.length} 个隔离/基础设施实体已隐藏（${hidden.map((h) => `${h.id}:${h.primaryKey}[${h.scope}]`).join(', ')}）；调 \`lcl_read(uri="lcl://graph?include=all")\` 查看审计视图。`,
    )
  }
  return lines.join('\n')
}

export function renderObjectMarkdown(
  world: WorkingState,
  obj: GraphObject,
  events: LclEvent[],
  subview: 'overview' | 'children' | 'neighbors' = 'overview',
): string {
  const g = world.graph
  const objById = new Map(g.objects.map((o) => [o.id, o]))
  const outEdges = g.edges.filter((e) => e.from === obj.id)
  const inEdges = g.edges.filter((e) => e.to === obj.id)

  if (subview === 'children') {
    const childEdges = outEdges.filter((e) => e.rel === 'contains')
    const lines = [`# lcl://obj/${obj.id}/children (${obj.primaryKey} · ${childEdges.length} 子实体)`]
    if (childEdges.length === 0) {
      lines.push('- （当前无 contains 子实体）')
    } else {
      for (const e of childEdges) {
        const c = objById.get(e.to)
        lines.push(`- **lcl://obj/${e.to}** [${c?.scope ?? '?'} · ${c?.coverage ?? '?'} · ${c?.type ?? 'entity'}] (${c?.primaryKey ?? '?'}): ${c?.summary ?? ''}`)
      }
    }
    return lines.join('\n')
  }

  if (subview === 'neighbors') {
    const reachOut = outEdges.filter((e) => e.rel === 'reaches' || e.rel === 'derives')
    const reachIn = inEdges.filter((e) => e.rel === 'reaches' || e.rel === 'derives')
    const lines = [`# lcl://obj/${obj.id}/neighbors (${obj.primaryKey})`]
    lines.push(`## 出站可达 (${reachOut.length})`)
    if (reachOut.length === 0) lines.push('- （无）')
    for (const e of reachOut) {
      const t = objById.get(e.to)
      lines.push(`- --[${e.rel} · ctx=${e.context} · ${e.evidenceId}]--> **lcl://obj/${e.to}** (${t?.primaryKey ?? '?'} · ${t?.scope ?? '?'})`)
    }
    lines.push('', `## 入站来源 (${reachIn.length})`)
    if (reachIn.length === 0) lines.push('- （直连 / root）')
    for (const e of reachIn) {
      const f = objById.get(e.from)
      lines.push(`- **lcl://obj/${e.from}** (${f?.primaryKey ?? '?'}) --[${e.rel} · ctx=${e.context} · ${e.evidenceId}]-->`)
    }
    return lines.join('\n')
  }

  const lines: string[] = [
    `# 实体档案 lcl://obj/${obj.id} (${obj.primaryKey})`,
    `- **状态**: scope=${obj.scope} · coverage=${obj.coverage} · type=${obj.type} · Env#${obj.envEpoch} · 已验交付物=${obj.verifiedClaims}`,
    `- **定位符绑定**: ${obj.locators.map((l) => `${l.context}:${l.canonical}${l.stale ? '[stale]' : ''}`).join(' | ')}`,
    ...(obj.quarantineReason ? [`- **隔离原因**: ${obj.quarantineReason}`] : []),
  ]
  if (inEdges.length) {
    lines.push(`- **入站边**: ${inEdges.map((e) => `lcl://obj/${e.from} --[${e.rel}:${e.context}]-->`).join('; ')}`)
  }
  if (outEdges.length) {
    lines.push(`- **出站边**: ${outEdges.map((e) => `--[${e.rel}:${e.context}]--> lcl://obj/${e.to}`).join('; ')}`)
  }

  const locSet = new Set(obj.locators.map((l) => l.canonical.toLowerCase()))
  locSet.add(obj.id.toLowerCase())
  const relEvents = events.filter((e) => {
    const k = canonicalizeLocator(e.nodeId ?? e.section ?? '').toLowerCase()
    const unwrapped = unwrapObjectRef(e.nodeId ?? e.section ?? '')
    return (unwrapped.idRef && unwrapped.idRef === obj.id.toLowerCase()) || locSet.has(k)
  })
  lines.push('', `## 关联无损记录 (${relEvents.length})`)
  if (relEvents.length === 0) {
    lines.push('- （暂无事件记录）')
  } else {
    for (const ev of relEvents) {
      const rawTag = ev.raw ? ` [lcl://raw/${ev.raw}]` : ''
      lines.push(`- **${ev.id}** (${ev.kind} · ${ev.worker} · Env#${ev.envEpoch ?? 1}): ${ev.text}${rawTag}`)
    }
  }
  return lines.join('\n')
}

export function renderMatrixMarkdown(
  world: WorkingState,
  opts: { objFilter?: string; kindFilter?: string } = {},
): string {
  const objFilterLc = opts.objFilter?.trim().toLowerCase()
  const kindFilterLc = opts.kindFilter?.trim().toLowerCase()
  const filtered = world.coverageGaps.filter((g) => {
    if (kindFilterLc && g.kind.toLowerCase() !== kindFilterLc) return false
    if (objFilterLc) {
      const hitOrigin = g.originNodeId.toLowerCase().includes(objFilterLc)
      const hitUntested =
        g.untestedNodes.some((u) => u.toLowerCase().includes(objFilterLc))
        || (g.untestedObjectIds ?? []).some((id) => id.toLowerCase().includes(objFilterLc))
      return hitOrigin || hitUntested
    }
    return true
  })
  const lines: string[] = [
    `# LCL 跨实体覆盖率缺口矩阵 (Env#${world.effectiveEnvEpoch} · 共 ${filtered.length} 项)`,
    '',
  ]
  if (filtered.length === 0) {
    lines.push('- （当前所有适用线索/构件已在范围内的活跃实体上覆盖，或仅存在单个活跃实体。）')
    return lines.join('\n')
  }
  for (const g of filtered) {
    const targets = g.untestedNodes.map((n, i) => {
      const oid = g.untestedObjectIds?.[i]
      return oid ? `${oid}(${n})` : n
    })
    lines.push(`- **${g.leadId}** [${g.kind} · 来自 ${g.originNodeId}] 尚未验证于: ${targets.join(', ')} — ${g.summary}`)
  }
  return lines.join('\n')
}

export function renderWorldMarkdown(world: WorkingState, goal: string): string {
  const m = world.momentum
  const lines: string[] = [
    `# LCL 世界工作模型 (Env#${world.effectiveEnvEpoch})`,
    `- **目标**: ${scrub(goal)}`,
    `- **动量**: 本纪元 ${m.currentEpochEvents} 事件 · 活跃节点=${m.activeNodes} · 存活能力=${m.activeCapabilities} · 当前未消费线索=${m.unconsumedCurrentLeads} · 距上次突破后沉降=${m.eventsSinceBreakthrough}`,
    '',
  ]

  const unconsumed = world.leads
    .filter((l) => l.status === 'unconsumed')
    .sort((a, b) => (a.envEpoch === world.effectiveEnvEpoch ? 0 : 1) - (b.envEpoch === world.effectiveEnvEpoch ? 0 : 1))
  lines.push(`## 🔑 未消费关键线索 (${unconsumed.length})`)
  if (unconsumed.length) {
    for (const l of unconsumed) {
      const rawTag = l.raw ? ` [raw:${l.raw}]` : ''
      const epochTag = l.envEpoch < world.effectiveEnvEpoch ? `[Env#${l.envEpoch} 历史参考] ` : ''
      lines.push(`- **${l.id}** ${epochTag}[${l.nodeId} · ${l.kind}]: ${l.summary}${rawTag}`)
    }
  } else {
    lines.push('- （暂无未消费线索）')
  }
  lines.push('')

  const activeCaps = world.capabilities
    .filter((c) => c.status === 'active')
    .sort((a, b) => (a.envEpoch === world.effectiveEnvEpoch ? 0 : 1) - (b.envEpoch === world.effectiveEnvEpoch ? 0 : 1))
  lines.push(`## 🧭 存活能力 (${activeCaps.length})`)
  if (activeCaps.length) {
    for (const c of activeCaps) {
      const rawTag = c.raw ? ` [raw:${c.raw}]` : ''
      const epochTag = c.envEpoch < world.effectiveEnvEpoch ? `[Env#${c.envEpoch}] ` : ''
      lines.push(`- **${c.id}** ${epochTag}[${c.nodeId}]: ${c.summary}${rawTag}`)
    }
  } else {
    lines.push('- （暂无存活能力）')
  }
  lines.push('')

  lines.push(`## 🗺 节点依赖与阶段状态 (${world.nodes.length})`)
  for (const n of world.nodes) {
    const via = n.parentNodeId ? ` ← 经由 ${n.parentNodeId}` : ''
    const epochTag = n.envEpoch < world.effectiveEnvEpoch ? `[Env#${n.envEpoch} 历史] ` : ''
    lines.push(
      `- **${n.id}** ${epochTag}[${n.status}${via}] · 能力=${n.activeCapabilities.length} · 待消化线索=${n.unconsumedLeads.length} · 已排雷=${n.confirmedDeadCount}: ${n.summary}`,
    )
  }

  if (world.graph.edges.length > 0) {
    lines.push('', `## 🔗 实体有向拓扑 (${world.graph.edges.length} 边 · 详查 lcl://graph)`)
    for (const e of world.graph.edges.slice(0, 12)) {
      lines.push(`- \`lcl://obj/${e.from}\` --[${e.rel}:${e.context}]--> \`lcl://obj/${e.to}\``)
    }
  }

  if (world.coverageGaps.length) {
    lines.push('', `## 🧩 跨节点覆盖率缺口 (${world.coverageGaps.length}) · 详查 lcl://matrix`)
    for (const g of world.coverageGaps) {
      lines.push(
        `- **${g.leadId}** [${g.kind} · 来自 ${g.originNodeId}] 尚未在节点交叉验证: ${g.untestedNodes.join(', ')} — ${g.summary}`,
      )
    }
  }

  const invalidated = world.capabilities.filter((c) => c.status === 'invalidated')
  if (invalidated.length) {
    lines.push('', `## 🚫 已作废能力 (${invalidated.length})`)
    for (const c of invalidated) {
      lines.push(`- ~~${c.id}~~ [${c.nodeId}] (由 ${c.invalidatedBy ?? '?'} 作废): ${c.invalidatedReason ?? c.summary}`)
    }
  }

  return lines.join('\n')
}
