/**
 * src/runtime/dsh-adapter.ts — 极简 DSH 宿主适配层（深度判定、通知注入、上下文压力读取与子代理中止）。
 */
import { randomUUID } from 'node:crypto'

export function delegationDepthOf(agent: any): number {
  if (!agent) return 0
  const runtime = agent?.options?.subagentDepth
  const headerDepth = agent?.session?.header?.delegationDepth
  const explicit = Math.max(
    Number.isSafeInteger(headerDepth) ? headerDepth : 0,
    Number.isSafeInteger(runtime) ? runtime : 0,
  )
  if (explicit > 0) return explicit
  const h = agent?.session?.header
  if (h?.origin === 'subagent' || Boolean(h?.parentSession)) return 1
  return 0
}

export function buildNoticePayload(
  agent: any,
  body: string,
  options: { sourceKind?: string; summary?: string } = {},
): unknown {
  const isDshAgent = Boolean(agent?.inbox && typeof agent?.whenIdle === 'function')
  if (!isDshAgent) return body
  const cleanSummary = String(options.summary ?? body.replace(/\s+/g, ' ').trim()).slice(0, 120)
  return Object.freeze({
    id: randomUUID(),
    role: 'user' as const,
    content: [{ type: 'text' as const, text: body }],
    source: {
      kind: options.sourceKind ?? 'lcl-runtime',
      form: 'notice' as const,
      summary: cleanSummary || 'lcl notice',
    },
  })
}

export async function injectCompat(
  agent: any,
  text: string,
  options: { sourceKind?: string; summary?: string } = {},
): Promise<boolean> {
  const body = String(text ?? '').trim()
  if (!body || !agent) return false
  try {
    if (typeof agent.inject === 'function') {
      await agent.inject(buildNoticePayload(agent, body, options))
      return true
    }
    if (typeof agent.steer === 'function') {
      await agent.steer(buildNoticePayload(agent, body, options))
      return true
    }
    if (typeof agent.followup === 'function') {
      await agent.followup(buildNoticePayload(agent, body, options))
      return true
    }
  } catch {
    return false
  }
  return false
}

export async function steerCompat(
  agent: any,
  text: string,
  options: { sourceKind?: string; summary?: string } = {},
): Promise<boolean> {
  const body = String(text ?? '').trim()
  if (!body || !agent) return false
  try {
    if (typeof agent.steer === 'function') {
      await agent.steer(buildNoticePayload(agent, body, options))
      return true
    }
    return await injectCompat(agent, body, options)
  } catch {
    return false
  }
}

export function contextPercentCompat(ctx: any, session: any): number | null {
  if (!ctx || !session) return null
  try {
    const projections = ctx.get?.('sessionProjections')
    if (typeof projections?.snapshot === 'function') {
      const snap = projections.snapshot(session, ['contextPressure'])
      const p = snap?.values?.contextPressure
      const tokens = p?.projectedTokens ?? p?.pressureTokens
      const win = p?.contextWindow
      if (typeof tokens === 'number' && typeof win === 'number' && win > 0) {
        return Math.min(100, Math.round((tokens / win) * 100))
      }
    }
    const meter = ctx.get?.('tokenMeter')
    if (typeof meter?.contextPressure === 'function') {
      const p = meter.contextPressure(session)
      const tokens = p?.projectedTokens ?? p?.pressureTokens
      const win = p?.contextWindow
      if (typeof tokens === 'number' && typeof win === 'number' && win > 0) {
        return Math.min(100, Math.round((tokens / win) * 100))
      }
    }
  } catch {
    // ignore optional host telemetry error
  }
  return null
}

export function abortChildAgent(ctx: any, childId: string, rootAgent: any): boolean {
  let attempted = false
  const subagents = ctx?.get?.('subagents') ?? ctx?.root?.get?.('subagents')
  const agents = ctx?.get?.('agents') ?? ctx?.root?.get?.('agents')
  if (subagents && typeof subagents.interrupt === 'function' && rootAgent) {
    try {
      subagents.interrupt(childId, { kind: 'ancestor', agent: rootAgent })
      attempted = true
    } catch {
      // already ended
    }
  }
  try {
    const child = agents?.get?.(childId)
    if (child) {
      if (typeof child.cancel === 'function') {
        child.cancel({ kind: 'parent' }, { keepInbox: false })
        attempted = true
      } else if (typeof child.abort === 'function') {
        child.abort()
        attempted = true
      }
    }
  } catch {
    // ignore
  }
  return attempted
}
