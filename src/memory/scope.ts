/**
 * src/memory/scope.ts — 领域无关的声明式边界引擎（ScopeRule[]）与定位符规范化。
 *
 * 设计铁律：
 *   1. LCL 内核不做领域硬编码（不把 IP/CIDR/云账号/文件路径写死进核心流程）；
 *   2. 所有边界判定收敛为单一纯函数 `evaluateScope(...)`，由 `guard.ts`（执行前门禁）、
 *      `lcl_write`（写入归属门禁）与 `world.ts`（图谱投影与动量过滤）三处共享；
 *   3. 定位符（Locator）必须绑定观测命名空间（context），彻底避免不同视点下同名地址碰撞。
 */
import os from 'node:os'
import type { ObjectScope, ScopeMatcher, ScopeRule } from './types.js'

export interface ScopeDecision {
  decision: 'allow' | 'deny' | 'require_context' | 'mark_infra' | 'default_allow'
  matchedRule?: ScopeRule
  reason?: string
}

export interface EvaluateScopeInput {
  key: string
  context?: string
  rules?: ScopeRule[]
  envEpoch?: number
  /** 当 context 为 via:<id> 等派生视点时，调用方传入父实体的归属与扩展能力状态。 */
  viaObject?: { id: string; scope: ObjectScope; hasCapability: boolean } | null
}

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/
const IPV4_CIDR_RE = /^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\/(\d{1,2})$/
const TRAILING_COMMENT_RE = /\s*(?:\([^)]*\)|（[^）]*）|\[[^\]]*\]|【[^】]*】)\s*$/g

/** 清理模型随手拼进 node/section 的括号备注、前后空白与冗余斜杠。 */
export function canonicalizeLocator(raw: string): string {
  let s = String(raw ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
  if (!s) return ''
  // 剥离尾部括号/方括号注释，例如 "192.168.78.20:22 (relay)" -> "192.168.78.20:22"
  // 仅当剥离后仍有非空主体时生效，避免误删 "[::1]" 等本身就是主体的值。
  while (TRAILING_COMMENT_RE.test(s)) {
    const stripped = s.replace(TRAILING_COMMENT_RE, '').trim()
    if (!stripped) break
    s = stripped
  }
  // 去掉简单 URL 末尾多余斜杠（保留根路径 "/"）
  if (/^https?:\/\//i.test(s)) {
    s = s.replace(/\/+$/, '')
  }
  return s
}

/** 从定位符中抽取裸主机/IP（兼容 url、host:port、纯 IP、CIDR），非网络定位符返回 null。 */
export function extractHostCandidate(raw: string): string | null {
  const clean = canonicalizeLocator(raw)
  if (!clean) return null
  if (IPV4_RE.test(clean)) return clean
  if (IPV4_CIDR_RE.test(clean)) return clean
  const hostPort = clean.match(/^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/)
  if (hostPort) return hostPort[1]!
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(clean)) {
    try {
      const u = new URL(clean)
      return u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    } catch {
      return null
    }
  }
  const namedHostPort = clean.match(/^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)+):(\d{1,5})$/i)
  if (namedHostPort) return namedHostPort[1]!.toLowerCase()
  return null
}

export function ipv4ToInt(ip: string): number | null {
  const m = ip.trim().match(IPV4_RE)
  if (!m) return null
  const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])]
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
  return (((parts[0]! << 24) >>> 0) + ((parts[1]! << 16) >>> 0) + ((parts[2]! << 8) >>> 0) + parts[3]!) >>> 0
}

export function parseIpv4Cidr(cidr: string): { network: number; mask: number; prefix: number } | null {
  const m = cidr.trim().match(IPV4_CIDR_RE)
  if (!m) return null
  const base = ipv4ToInt(m[1]!)
  const prefix = Number(m[2])
  if (base === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null
  const mask = prefix === 0 ? 0 : ((0xffffffff << (32 - prefix)) >>> 0)
  return { network: (base & mask) >>> 0, mask, prefix }
}

/** 判断单个定位符（IP / IP:port / URL / CIDR 子网）是否落在指定 IPv4 CIDR 内或与之重叠。 */
export function matchesCidr(candidate: string, cidr: string): boolean {
  const parsedRule = parseIpv4Cidr(cidr)
  if (!parsedRule) return false
  const host = extractHostCandidate(candidate) ?? canonicalizeLocator(candidate)
  const candCidr = parseIpv4Cidr(host)
  if (candCidr) {
    // 两个 CIDR：任一方包含另一方（即前缀较短者的掩码下网络号相等）即视为重叠命中
    const minPrefix = Math.min(candCidr.prefix, parsedRule.prefix)
    const minMask = minPrefix === 0 ? 0 : ((0xffffffff << (32 - minPrefix)) >>> 0)
    return ((candCidr.network & minMask) >>> 0) === ((parsedRule.network & minMask) >>> 0)
  }
  const ipInt = ipv4ToInt(host)
  if (ipInt === null) return false
  return ((ipInt & parsedRule.mask) >>> 0) === parsedRule.network
}

function contextMatches(context: string, patterns: string[] | undefined): boolean {
  if (!patterns || patterns.length === 0) return true
  const ctxLc = context.trim().toLowerCase() || 'root'
  for (const raw of patterns) {
    const p = raw.trim().toLowerCase()
    if (!p || p === '*') return true
    if (p.endsWith('*')) {
      if (ctxLc.startsWith(p.slice(0, -1))) return true
    } else if (ctxLc === p) {
      return true
    }
  }
  return false
}

function matchesExact(candidate: string, ruleValue: string): boolean {
  const candClean = canonicalizeLocator(candidate).toLowerCase()
  const valClean = canonicalizeLocator(ruleValue).toLowerCase()
  if (!candClean || !valClean) return false
  if (candClean === valClean) return true
  // CIDR 扫段目标（如 10.0.161.0/24）绝不能匹配单主机 exact 锚点（10.0.161.104）
  if (IPV4_CIDR_RE.test(candClean)) return false
  const candHost = extractHostCandidate(candClean)
  const valHost = extractHostCandidate(valClean)
  if (candHost && valHost && !IPV4_CIDR_RE.test(candHost) && !IPV4_CIDR_RE.test(valHost)) {
    // 若规则写明具体端口（host:port）且候选也带端口，则要求端口一致；若规则仅写 host，则该 host 任意端口均匹配
    const valHasPort = /:\d{1,5}$/.test(valClean) && !/^https?:\/\//i.test(valClean)
    const candHasPort = /:\d{1,5}$/.test(candClean) && !/^https?:\/\//i.test(candClean)
    if (valHasPort && candHasPort) return candClean === valClean
    return candHost === valHost
  }
  return false
}

function matcherHits(
  matcher: ScopeMatcher,
  key: string,
  context: string,
  viaObject?: { id: string; scope: ObjectScope; hasCapability: boolean } | null,
): boolean {
  const clean = canonicalizeLocator(key)
  const cleanLc = clean.toLowerCase()
  switch (matcher.kind) {
    case 'exact':
      return matchesExact(clean, matcher.value)
    case 'prefix':
      return Boolean(matcher.value) && cleanLc.startsWith(matcher.value.toLowerCase())
    case 'suffix': {
      const valLc = matcher.value.toLowerCase()
      if (!valLc) return false
      const host = extractHostCandidate(clean)
      return cleanLc.endsWith(valLc) || (Boolean(host) && host!.endsWith(valLc))
    }
    case 'regex':
      try {
        return new RegExp(matcher.pattern, matcher.flags ?? 'i').test(clean)
      } catch {
        return false
      }
    case 'cidr':
      return matchesCidr(clean, matcher.cidr)
    case 'inherited_from': {
      if (context === 'root') return false
      if (!viaObject) return false
      if (viaObject.scope !== 'root' && viaObject.scope !== 'in_scope') return false
      if (matcher.requireCapability && !viaObject.hasCapability) return false
      return true
    }
    default:
      return false
  }
}

/**
 * 声明式边界求值器（First-Match-Wins）：
 *   - 规则列表为空 → `default_allow`（完全向后兼容）；
 *   - 按顺序匹配第一条同时满足 `envEpoch`、`contexts` 与 `matcher` 的规则。
 */
export function evaluateScope(input: EvaluateScopeInput): ScopeDecision {
  const rules = Array.isArray(input.rules) ? input.rules : []
  if (rules.length === 0) return { decision: 'default_allow' }
  const context = (input.context ?? 'root').trim() || 'root'
  const key = canonicalizeLocator(input.key)
  if (!key) return { decision: 'default_allow' }

  for (const rule of rules) {
    if (typeof rule.envEpoch === 'number' && typeof input.envEpoch === 'number' && rule.envEpoch !== input.envEpoch) {
      continue
    }
    if (!contextMatches(context, rule.contexts)) continue
    if (matcherHits(rule.matcher, key, context, input.viaObject)) {
      return {
        decision: rule.effect,
        matchedRule: rule,
        ...(rule.reason ? { reason: rule.reason } : {}),
      }
    }
  }
  return { decision: 'default_allow' }
}

/**
 * 从执行命令或请求文本中提取可校验的候选目标令牌（IPv4 CIDR、URL、IPv4、ARN、文件路径等），
 * 供 guard.ts 复用同一套 `evaluateScope` 规则引擎。
 */
export function extractCommandTargets(command: string): string[] {
  const text = String(command ?? '')
  if (!text.trim()) return []
  const seen = new Set<string>()
  const add = (tok: string) => {
    const clean = tok.replace(/^['"`(]+|['"`,;)}\]]+$/g, '').trim()
    if (clean) seen.add(clean)
  }

  // 1. URLs (http/https/ssh/mysql/redis/ftp/s3/arn)
  for (const m of text.matchAll(/\b(?:https?|ftp|ssh|mysql|postgres(?:ql)?|redis|s3|ldap|smb):\/\/[^\s'"`<>|;&]+/gi)) {
    add(m[0])
  }
  // 2. Cloud ARNs
  for (const m of text.matchAll(/\barn:[a-z0-9-]+:[a-z0-9-]+:[a-z0-9-]*:[0-9*]*:[^\s'"`<>|;&]+/gi)) {
    add(m[0])
  }
  // 3. IPv4 CIDR ranges (must come before bare IPv4 so range sweeps are evaluated as CIDRs)
  for (const m of text.matchAll(/\b\d{1,3}(?:\.\d{1,3}){3}\/\d{1,2}\b/g)) {
    if (parseIpv4Cidr(m[0])) add(m[0])
  }
  // 4. Bare IPv4 (with optional :port), skipping IPs that are part of an already-captured CIDR
  for (const m of text.matchAll(/(?<![\d.])(\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?)(?![\d./])/g)) {
    const raw = m[1]!
    const ipPart = raw.split(':')[0]!
    if (ipv4ToInt(ipPart) !== null) add(raw)
  }
  return [...seen]
}

/** 检测命令是否显式经由代理/跳板通道发送（用于 `require_context` 规则放行合法隧道访问）。 */
export function commandUsesExplicitProxy(command: string): boolean {
  const text = String(command ?? '')
  return /\b(?:proxychains4?|chisel|ligolo|sshuttle|socks[45]h?|all_proxy|http_proxy|https_proxy)\b|--proxy\b|-x\s+(?:socks|http)|ssh\b[^\n]*(?:-J|-W|-D|-L)|curl\b[^\n]*--socks/i.test(
    text,
  )
}

/** 自动探测宿主机本地虚拟网桥（docker0 / br-* / veth）的 IPv4 CIDR，供外部驱动按需生成 `require_context` 规则。 */
export function detectLocalBridgeCidrs(): string[] {
  const out = new Set<string>()
  const ifaces = os.networkInterfaces()
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!/^(?:docker\d+|br-[0-9a-f]+|virbr\d+|cni\d+|podman\d+)$/i.test(name)) continue
    for (const addr of addrs ?? []) {
      if (addr.family !== 'IPv4' || addr.internal || !addr.cidr) continue
      const parsed = parseIpv4Cidr(addr.cidr)
      if (!parsed) continue
      const netIp = [
        (parsed.network >>> 24) & 255,
        (parsed.network >>> 16) & 255,
        (parsed.network >>> 8) & 255,
        parsed.network & 255,
      ].join('.')
      out.add(`${netIp}/${parsed.prefix}`)
    }
  }
  return [...out]
}

export function normalizeScopeRules(raw: unknown): ScopeRule[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const validEffects = new Set(['allow', 'deny', 'require_context', 'mark_infra'])
  const validMatchers = new Set(['exact', 'prefix', 'suffix', 'regex', 'cidr', 'inherited_from'])
  const out: ScopeRule[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    const effect = String(obj.effect ?? '').trim()
    const matcher = obj.matcher as Record<string, unknown> | undefined
    const mKind = String(matcher?.kind ?? '').trim()
    if (!validEffects.has(effect) || !matcher || !validMatchers.has(mKind)) continue
    const rule: ScopeRule = {
      effect: effect as ScopeRule['effect'],
      matcher: matcher as unknown as ScopeMatcher,
      ...(typeof obj.id === 'string' && obj.id.trim() ? { id: obj.id.trim() } : {}),
      ...(Array.isArray(obj.contexts) ? { contexts: obj.contexts.map((c) => String(c).trim()).filter(Boolean) } : {}),
      ...(typeof obj.reason === 'string' && obj.reason.trim() ? { reason: obj.reason.trim() } : {}),
      ...(typeof obj.envEpoch === 'number' && Number.isFinite(obj.envEpoch) ? { envEpoch: obj.envEpoch } : {}),
    }
    out.push(rule)
  }
  return out.length > 0 ? out : undefined
}
