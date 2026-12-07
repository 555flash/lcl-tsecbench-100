/**
 * src/memory/verdict-gateway.ts — 通用外部裁判同步提交客户端。
 *
 * 允许外层编排器（Docker / CLI / Benchmark Driver）向 LCL 插件注入一个本地环回提交网关，
 * 在不向 Agent 进程暴露任何平台凭据的前提下，实现 `lcl_write(kind="flag")` 的毫秒级同步权威裁决：
 *   - accepted / duplicate / rejected / reason / verifiedCount / expectedCount / completed；
 *   - 永不向调用方抛未捕获异常，网络或网关不可用时退化为 async verdicts 轮询。
 */
import type { CampaignStatus } from './types.js'

export interface VerdictGatewayRequest {
  flag: string
  eventId?: string
  envEpoch: number
  section?: string
  node?: string
  text?: string
}

export interface VerdictGatewayResponse {
  ok: boolean
  accepted?: boolean
  duplicate?: boolean
  reason?: string
  verifiedCount?: number
  expectedCount?: number
  completed?: boolean
  status?: CampaignStatus
  verdictRecorded?: boolean
  error?: string
}

export async function submitToVerdictGateway(
  gatewayUrl: string,
  req: VerdictGatewayRequest,
  opts: { token?: string; timeoutMs?: number } = {},
): Promise<VerdictGatewayResponse> {
  const url = String(gatewayUrl ?? '').trim()
  if (!url) return { ok: false, error: 'missing-gateway-url' }

  const headers: Record<string, string> = {
    'content-type': 'application/json',
  }
  if (opts.token?.trim()) {
    headers['x-lcl-gateway-token'] = opts.token.trim()
  }

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(req),
      signal: AbortSignal.timeout(Math.max(500, opts.timeoutMs ?? 10_000)),
    })
    const rawText = await res.text()
    let parsed: Record<string, any> | null = null
    try {
      parsed = rawText ? (JSON.parse(rawText) as Record<string, any>) : null
    } catch {
      parsed = null
    }
    if (!res.ok && !parsed) {
      return { ok: false, error: `HTTP ${res.status}: ${rawText.slice(0, 160)}` }
    }
    if (!parsed || typeof parsed !== 'object') {
      return { ok: false, error: 'invalid-gateway-json' }
    }
    return {
      ok: parsed.ok !== false && res.ok,
      ...(typeof parsed.accepted === 'boolean' ? { accepted: parsed.accepted } : {}),
      ...(typeof parsed.duplicate === 'boolean' ? { duplicate: parsed.duplicate } : {}),
      ...(typeof parsed.reason === 'string' ? { reason: parsed.reason } : {}),
      ...(typeof parsed.verifiedCount === 'number' ? { verifiedCount: parsed.verifiedCount } : {}),
      ...(typeof parsed.expectedCount === 'number' ? { expectedCount: parsed.expectedCount } : {}),
      ...(typeof parsed.completed === 'boolean' ? { completed: parsed.completed } : {}),
      ...(parsed.status === 'active' || parsed.status === 'completed' || parsed.status === 'blocked'
        ? { status: parsed.status }
        : {}),
      ...(typeof parsed.verdictRecorded === 'boolean' ? { verdictRecorded: parsed.verdictRecorded } : {}),
      ...(typeof parsed.error === 'string' ? { error: parsed.error } : {}),
    }
  } catch (error: any) {
    return { ok: false, error: String(error?.message ?? error ?? 'gateway-error') }
  }
}
