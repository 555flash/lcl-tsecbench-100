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
  const subagents = getSubagentsRegistry(ctx)
  const agents = getAgentsRegistry(ctx)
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

/**
 * LCL 真正依赖宿主内核的能力只有 6 个接缝。把接缝写在这里（而不是散落到
 * lifecycle / effort / registry）是 v1.4 的核心约束：LCL 业务逻辑永远不直接
 * 触碰 `ctx.get(...)`，未来接入其它内核（例如 Pi）只需替换本文件的实现。
 */
export interface LclHostAdapter {
  /** 1. 工具注册与执行前拦截（超时钳制 / 禁区 / 收口锁）。 */
  tools: {
    register: (tool: any) => void
    guard: (fn: (exec: any) => string | undefined) => void
  }
  /** 2. 静态角色 Prompt 与每步动态看板/恢复注入。 */
  prompt: {
    section: (spec: any) => void
    context: (spec: any) => void
  }
  /** 3. 无人值守续航拦截（防早停）。 */
  lifecycle: {
    onTurnStopping: (payload: any) => Promise<void>
  }
  /** 4. 中途引导、动态思考档位与取消。 */
  agentControl: {
    steer: (agent: any, text: string, options?: { sourceKind?: string; summary?: string }) => Promise<boolean>
    inject: (agent: any, text: string, options?: { sourceKind?: string; summary?: string }) => Promise<boolean>
    cancel: (agent: any, childId: string) => boolean
  }
  /** 5. 多 Agent 调度树（唯一需要自建的差异项）。 */
  multiAgent: {
    agents: any
    subagents: any
    agentById: (id: string | undefined) => any
    withoutInitiator: <T>(operation: () => T) => T
  }
  /** 6. 上下文压力与压缩感知。 */
  contextPressure: {
    percent: (session: any) => number | null
  }
}

/** `ctx.agents` 注册表（根树或作用域树均可）。 */
export function getAgentsRegistry(ctx: any): any {
  try {
    return ctx?.get?.('agents') ?? ctx?.root?.get?.('agents')
  } catch {
    return undefined
  }
}

/** `ctx.subagents` 注册表（根树或作用域树均可）。 */
export function getSubagentsRegistry(ctx: any): any {
  try {
    return ctx?.get?.('subagents') ?? ctx?.root?.get?.('subagents')
  } catch {
    return undefined
  }
}

/** 按会话 id 取实时 agent；缺失或宿主未挂载时返回 undefined。 */
export function getAgentById(ctx: any, id: string | undefined): any {
  if (!id) return undefined
  try {
    return getAgentsRegistry(ctx)?.get?.(id)
  } catch {
    return undefined
  }
}

/**
 * 在「无发起方」作用域内执行一段异步工作。
 *
 * DSH 的 `AsyncLocalStorage` 发起方归因会把当前 agent 串到后台任务上，
 * 导致后台驱动看起来像该 agent 自己发起的工作。官方 `goal-round-driver`
 * 的做法是包一层 `ctx.agents.withoutInitiator(...)`；宿主没有该能力时
 * （单元测试替身、其它内核）直接执行。
 */
export function withoutInitiatorCompat<T>(ctx: any, operation: () => T): T {
  const agents = getAgentsRegistry(ctx)
  if (agents && typeof agents.withoutInitiator === 'function') {
    return agents.withoutInitiator(operation)
  }
  return operation()
}
