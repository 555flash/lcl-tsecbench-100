/**
 * src/memory/world.ts — LCL 可演化物化世界状态（Materialized World State + 进展动量）。
 *
 * 把「不可变无损底账（events.jsonl）」投影为有界、可更新、可失效、可消费的工作记忆：
 *   - WorldNode: 阶段/服务节点及其上游依赖关系（viaNodeId），按当前纪元与活跃态排序；
 *   - WorldCapability: 存活能力（支持通过 invalidate_id 退场）；
 *   - WorldLead: 待消化关键线索/凭据/密钥（完整保留键值，支持 consume_id/invalidate_id 批量维护）；
 *   - WorldMomentum: 当前纪元实质突破动量（供平台保活与高原期战略体检参考，不做领域绑定）。
 *
 * 100% 确定性投影：随时可从 events.jsonl 零损失重建，并向后兼容所有历史账本。
 */
import type {
  CompiledSection,
  CoverageGap,
  LclEvent,
  LeadKind,
  NodeStatus,
  ResolvedClaim,
  WorkingState,
  WorldCapability,
  WorldLead,
  WorldMomentum,
  WorldNode,
} from './types.js'

const FALLBACK_ENV_EPOCH = 1
const PHANTOM_NODE_NAMES = new Set(['general', 'campaign'])
const NEGATIVE_FINDING_RE = /(?:无新|全灭|未命中|负结论|收口快照|全部失败|零命中|不可达|no\s+new\s+finding)/i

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

export function projectWorkingState({
  events,
  sections,
  effectiveEnvEpoch,
  claims,
}: {
  events: LclEvent[]
  sections: CompiledSection[]
  effectiveEnvEpoch: number
  claims: ResolvedClaim[]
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
      if (isSubstantiveNodeName(nKey)) tried.add(nKey.toLowerCase())
      triedNodesByLeadId.set(ev.id.toLowerCase(), tried)
    }
  }

  // 2. 应用模型显式整理动作（支持逗号/空白分隔批量 invalidate_id 与 consume_id + refuted confirmed）
  for (const ev of ordered) {
    const evNodeLc = isSubstantiveNodeName(nodeKeyOf(ev)) ? nodeKeyOf(ev).toLowerCase() : ''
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
  for (const lead of leads) {
    const tried = triedNodesByLeadId.get(lead.id.toLowerCase())
    if (tried && tried.size > 0) lead.triedNodes = [...tried]
  }

  // 3. 聚合节点与阶段依赖拓扑（跳过终态控制事件与未命名泛区幻影节点）
  const secByName = new Map<string, CompiledSection>()
  for (const s of sections) secByName.set(s.section.toLowerCase(), s)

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
    }
  >()

  for (const ev of ordered) {
    if (ev.kind === 'complete' || ev.kind === 'env_reset' || ev.kind === 'blocked') continue
    const hasExplicitNode = isSubstantiveNodeName(ev.nodeId)
    const rawSection = scrub(ev.section ?? '')
    if (!hasExplicitNode && !isSubstantiveNodeName(rawSection)) continue
    if (invalidatedSet.has(ev.id.toLowerCase()) && !hasExplicitNode) continue

    const rawNode = hasExplicitNode ? scrub(ev.nodeId!) : rawSection
    const keyLc = rawNode.toLowerCase()
    const ep = eventEpochOf(ev)
    const acc = nodeAccum.get(keyLc) ?? {
      id: rawNode,
      lastSeq: ev.seq,
      maxEpoch: ep,
      label: cut(ev.text, 55),
      summary: cut(ev.text, 110),
    }
    if (ev.viaNodeId && scrub(ev.viaNodeId) && scrub(ev.viaNodeId).toLowerCase() !== keyLc) {
      acc.parentNodeId = scrub(ev.viaNodeId)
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
    const nodeCaps = capabilities.filter(
      (c) => c.nodeId.toLowerCase() === keyLc && c.status === 'active',
    )
    const nodeLeads = leads.filter(
      (l) => l.nodeId.toLowerCase() === keyLc && l.status === 'unconsumed',
    )
    const sec = secByName.get(keyLc)
    const confirmedDeadCount = sec ? sec.deadEnds.filter((d) => d.status === 'confirmed').length : 0

    const nodeClaims = claims.filter(
      (c) =>
        (c.event.nodeId ?? c.event.section ?? 'general').toLowerCase() === keyLc
        && c.status !== 'stale'
        && c.status !== 'superseded',
    )
    const hasVerified = nodeClaims.some((c) => c.status === 'verified')
    const hasOpenClaim = nodeClaims.some((c) => c.status === 'candidate' || c.status === 'rejected')

    let status: NodeStatus
    if (acc.explicitStatus) {
      status = acc.explicitStatus
    } else if (hasVerified && !hasOpenClaim && nodeLeads.length === 0) {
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

  // 4. 计算当前纪元实质进展动量（供平台保活与高原期体检使用）
  const seenNodesInEpoch = new Set<string>()
  let lastBreakthroughAt: string | null = null
  let lastBreakthroughSeq = 0
  let lastEventAt: string | null = null
  let currentEpochEvents = 0

  for (const ev of ordered) {
    if (eventEpochOf(ev) !== effectiveEnvEpoch) continue
    currentEpochEvents += 1
    lastEventAt = ev.ts
    const nodeLc = isSubstantiveNodeName(ev.nodeId) ? scrub(ev.nodeId!).toLowerCase() : ''
    const isBreakthrough =
      (ev.kind === 'flag' && Boolean(ev.flagValue))
      || ev.kind === 'cred'
      || Boolean(ev.leadKind)
      || ev.kind === 'primitive'
      || (ev.kind === 'refute' && ev.outcome === 'broken')
      || (ev.kind === 'verify' && ev.verifyOutcome === 'verified')
      || (
        ev.kind === 'finding'
        && Boolean(nodeLc)
        && !seenNodesInEpoch.has(nodeLc)
        && !NEGATIVE_FINDING_RE.test(ev.text)
      )
    if (nodeLc) seenNodesInEpoch.add(nodeLc)
    if (isBreakthrough) {
      lastBreakthroughAt = ev.ts
      lastBreakthroughSeq = ev.seq
    }
  }

  const eventsSinceBreakthrough = ordered.filter(
    (ev) =>
      eventEpochOf(ev) === effectiveEnvEpoch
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
    activeCapabilities: capabilities.filter((c) => c.status === 'active').length,
    unconsumedCurrentLeads: leads.filter(
      (l) => l.status === 'unconsumed' && l.envEpoch === effectiveEnvEpoch,
    ).length,
  }

  // 5. 计算跨节点覆盖率缺口（多节点战役中尚未在其它活跃节点交叉验证的当前凭据/密钥/构件）
  const coverageGaps: CoverageGap[] = []
  const openCurrentNodes = nodes.filter(
    (n) => n.envEpoch === effectiveEnvEpoch && n.status !== 'exhausted' && n.status !== 'done',
  )
  if (openCurrentNodes.length >= 2) {
    for (let i = leads.length - 1; i >= 0; i -= 1) {
      const lead = leads[i]!
      if (lead.envEpoch !== effectiveEnvEpoch || lead.status === 'dead') continue
      if (lead.kind !== 'credential' && lead.kind !== 'key' && lead.kind !== 'artifact') continue
      const tried = triedNodesByLeadId.get(lead.id.toLowerCase()) ?? new Set<string>()
      const untestedNodes = openCurrentNodes
        .filter((n) => n.id.toLowerCase() !== lead.nodeId.toLowerCase() && !tried.has(n.id.toLowerCase()))
        .map((n) => n.id)
      if (untestedNodes.length > 0) {
        coverageGaps.push({
          leadId: lead.id,
          kind: lead.kind,
          summary: cut(lead.summary, 90),
          originNodeId: lead.nodeId,
          untestedNodes: untestedNodes.slice(0, 6),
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
  }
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

  if (world.coverageGaps.length) {
    lines.push('', `## 🧩 跨节点覆盖率缺口 (${world.coverageGaps.length})`)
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
