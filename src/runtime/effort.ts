/**
 * src/runtime/effort.ts — 角色与反证驱动的分层思考（scout/worker=low, commander=medium, deep/refuter/stalled=high）。
 */
import { isRefuterWorkerName, isVerifierWorkerName } from './refuter.js'

export type EffortRole = 'commander' | 'scout' | 'worker' | 'deep' | 'refuter' | 'verifier' | 'stalled'

const DEEP_HINT_RE = /\b(?:deep|main|solve|solver|primary|lead|strike|exploit|bypass|waf|sandbox|pwn|reverse|crypto|audit|escalat\w*|unblock|hard)\b|主攻|深挖|攻坚|绕过|突破|升档/i
const SCOUT_HINT_RE = /\b(?:scout|recon|enum|discover|probe|fingerprint)\b|侦察|快探|摸排/i

const EFFORT_LADDER: Record<string, readonly string[]> = {
  low: ['low', 'medium', 'high'],
  medium: ['medium', 'high', 'low'],
  high: ['high', 'max', 'medium', 'low'],
  max: ['max', 'xhigh', 'high'],
}

const modelEffortCache = new Map<string, string[] | null>()

export function clearEffortCache(): void {
  modelEffortCache.clear()
}

export function classifyWorkerRole(
  name = '',
  description = '',
  stalledContext = false,
): 'scout' | 'worker' | 'deep' | 'refuter' | 'verifier' {
  if (isRefuterWorkerName(name, description)) return 'refuter'
  if (isVerifierWorkerName(name, description)) return 'verifier'
  if (stalledContext) return 'deep'
  const blob = `${name}\n${description}`
  if (DEEP_HINT_RE.test(blob)) return 'deep'
  if (SCOUT_HINT_RE.test(blob)) return 'scout'
  return 'worker'
}

export function desiredEffortForRole(role: EffortRole): string {
  switch (role) {
    case 'commander':
      return 'medium'
    case 'deep':
    case 'refuter':
    case 'verifier':
    case 'stalled':
      return 'high'
    case 'scout':
    case 'worker':
    default:
      return 'low'
  }
}

export function pickEffort(desired: string, supported: readonly string[] | null | undefined): string | undefined {
  if (!desired) return undefined
  if (!supported) return desired
  if (supported.length === 0) return undefined
  const ladder = EFFORT_LADDER[desired] ?? [desired, 'high', 'low']
  for (const c of ladder) {
    if (supported.includes(c)) return c
  }
  return supported[0]
}

export function readAgentRoute(agent: any): { provider?: string; model?: string; reasoningEffort?: string } {
  const current = typeof agent?.model?.current === 'function' ? agent.model.current() : undefined
  const headerConfig = typeof agent?.session?.requestHeader === 'function' ? agent.session.requestHeader()?.config : undefined
  const opts = agent?.options ?? {}
  const provider = current?.provider ?? headerConfig?.provider ?? opts.provider
  const model = current?.model ?? headerConfig?.model ?? opts.model
  const reasoningEffort = current?.reasoningEffort ?? headerConfig?.reasoningEffort ?? opts.reasoningEffort
  return {
    ...(typeof provider === 'string' && provider ? { provider } : {}),
    ...(typeof model === 'string' && model ? { model } : {}),
    ...(typeof reasoningEffort === 'string' && reasoningEffort ? { reasoningEffort } : {}),
  }
}

async function resolveSupported(ctx: any, provider: string, model: string, desired: string, signal?: AbortSignal): Promise<string | undefined> {
  const key = `${provider}\0${model}`
  if (modelEffortCache.has(key)) {
    return pickEffort(desired, modelEffortCache.get(key))
  }
  const llm = ctx?.get?.('llm') ?? ctx?.root?.get?.('llm')
  if (!llm || typeof llm.resolveModelInfo !== 'function') return desired
  try {
    const info = await llm.resolveModelInfo(provider, model, signal)
    const efforts = Array.isArray(info?.reasoning?.efforts)
      ? info.reasoning.efforts.map((e: any) => (typeof e === 'string' ? e : e?.id ?? '')).filter(Boolean)
      : info?.reasoning === undefined || info?.reasoning === null
        ? []
        : null
    modelEffortCache.set(key, efforts)
    return pickEffort(desired, efforts)
  } catch {
    return desired
  }
}

function selectEffort(agent: any, route: { provider: string; model: string }, effort: string): void {
  if (typeof agent?.model?.select === 'function') {
    agent.model.select({ provider: route.provider, model: route.model, reasoningEffort: effort })
  }
  if (agent?.options && typeof agent.options === 'object' && !Object.isFrozen(agent.options)) {
    try {
      agent.options.reasoningEffort = effort
    } catch {
      // ignore frozen options
    }
  }
}

export async function applyEffortAsync(
  ctx: any,
  agent: any,
  role: EffortRole,
  signal?: AbortSignal,
): Promise<string | null> {
  if (!agent) return null
  const route = readAgentRoute(agent)
  if (!route.provider || !route.model) return null
  const desired = desiredEffortForRole(role)
  const resolved = await resolveSupported(ctx, route.provider, route.model, desired, signal)
  if (!resolved) return null
  selectEffort(agent, { provider: route.provider, model: route.model }, resolved)
  return resolved
}

export function applyEffortSync(agent: any, role: EffortRole): string | null {
  if (!agent) return null
  const route = readAgentRoute(agent)
  if (!route.provider || !route.model) return null
  const desired = desiredEffortForRole(role)
  const cached = modelEffortCache.get(`${route.provider}\0${route.model}`)
  const resolved = cached === undefined ? desired : pickEffort(desired, cached)
  if (!resolved) return null
  selectEffort(agent, { provider: route.provider, model: route.model }, resolved)
  return resolved
}
