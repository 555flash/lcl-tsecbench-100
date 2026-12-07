/**
 * src/runtime/registry.ts — 会话与 `.lcl/` 存储绑定、子代理身份继承、跨战役防串图隔离。
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import type { LclMeta } from '../memory/types.js'
import { delegationDepthOf } from './dsh-adapter.js'

export const LCL_PRESET_ID = 'lcl'
const MAX_SESSIONS = 512

export function canonicalRoot(storeRoot: string | null | undefined): string | null {
  const raw = String(storeRoot ?? '').trim()
  if (!raw) return null
  const resolved = path.resolve(raw)
  try {
    if (existsSync(resolved)) return realpathSync(resolved)
    const parent = path.dirname(resolved)
    if (existsSync(parent)) return path.join(realpathSync(parent), path.basename(resolved))
  } catch {
    // fallback
  }
  return resolved
}

export function resolvePreset(ctx: any, agent: any): string | null {
  try {
    if (agent?.ctx) {
      const composed = ctx?.get?.('agentPresets')?.composedPreset?.(agent.ctx)
      if (composed) return composed
    }
  } catch {
    // ignore
  }
  try {
    if (agent?.session) {
      const projected = ctx?.get?.('agentPresets')?.presetForSession?.(agent.session)
      if (projected) return projected
    }
  } catch {
    // ignore
  }
  return agent?.session?.header?.agentPreset ?? null
}

export function isLclAgent(ctx: any, agent: any): boolean {
  if (!agent?.session) return true
  const preset = resolvePreset(ctx, agent)
  if (!preset) return true
  return preset === LCL_PRESET_ID
}

/**
 * 严格身份判定。
 *
 * `standalone` 为 true 时用于独立极简 profile（根树直挂，宿主没有
 * `agentPresets` 注册表）：此时「没有 preset 头」的根 agent 就是 LCL 自己，
 * 但任何外来 preset（`standard` / `sapper` / …）仍必须被拒绝。
 */
export function isStrictLclAgent(ctx: any, agent: any, standalone = false): boolean {
  if (!agent?.session) return false
  const preset = resolvePreset(ctx, agent)
  if (standalone) return !preset || preset === LCL_PRESET_ID
  return preset === LCL_PRESET_ID
}

function lruSet<K, V>(map: Map<K, V>, key: K, val: V): void {
  if (map.has(key)) map.delete(key)
  map.set(key, val)
  if (map.size > MAX_SESSIONS) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
}

function normalizeLclPath(raw: string, cwd: string): string {
  const s = String(raw).trim()
  const resolved = path.isAbsolute(s) ? path.resolve(s) : path.resolve(cwd, s)
  return path.basename(resolved) === '.lcl' ? resolved : path.join(resolved, '.lcl')
}

function detectSingleStore(cwd: string): string | null {
  if (!cwd) return null
  const direct = path.join(cwd, '.lcl')
  if (existsSync(path.join(direct, 'meta.json'))) return direct
  try {
    const hits: string[] = []
    for (const ent of readdirSync(cwd, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue
      const candidate = path.join(cwd, ent.name, '.lcl')
      if (existsSync(path.join(candidate, 'meta.json'))) hits.push(candidate)
      if (hits.length > 1) return null
    }
    return hits.length === 1 ? hits[0]! : null
  } catch {
    return null
  }
}

function readOwnerSession(storeRoot: string): string | null {
  try {
    const meta = JSON.parse(readFileSync(path.join(storeRoot, 'meta.json'), 'utf8')) as LclMeta
    return typeof meta.ownerSession === 'string' && meta.ownerSession.trim() ? meta.ownerSession.trim() : null
  } catch {
    return null
  }
}

export class LclSessionRegistry {
  readonly storeBySession = new Map<string, string>()
  readonly workerBySession = new Map<string, string>()
  readonly parentBySession = new Map<string, string>()
  readonly rootBySession = new Map<string, string>()

  rootKeyOf(ctx: any, agent: any): string | null {
    const sid = agent?.session?.id
    if (!sid) return null
    try {
      const root = ctx?.get?.('subagents')?.rootOf?.(agent)
      if (root?.id) {
        lruSet(this.rootBySession, sid, root.id)
        return root.id
      }
    } catch {
      // fallback
    }
    const cached = this.rootBySession.get(sid)
    if (cached) return cached
    let cur = this.parentBySession.get(sid) ?? agent?.session?.header?.parentSession
    const seen = new Set<string>([sid])
    while (cur && !seen.has(cur)) {
      seen.add(cur)
      const hit = this.rootBySession.get(cur)
      if (hit) {
        lruSet(this.rootBySession, sid, hit)
        return hit
      }
      const next = this.parentBySession.get(cur)
      if (!next) {
        lruSet(this.rootBySession, sid, cur)
        return cur
      }
      cur = next
    }
    return sid
  }

  bind(ctx: any, agent: any, storeRoot: string): void {
    const canonical = canonicalRoot(storeRoot)
    if (!canonical) return
    const sid = agent?.session?.id
    const rootKey = this.rootKeyOf(ctx, agent)
    if (sid) lruSet(this.storeBySession, sid, canonical)
    if (rootKey && delegationDepthOf(agent) === 0) {
      lruSet(this.storeBySession, rootKey, canonical)
      if (sid) lruSet(this.rootBySession, sid, rootKey)
    }
  }

  onSubagentStart(info: any): void {
    if (!info?.id) return
    const parentId = info.parentSessionId ?? null
    const rootKey = parentId ? this.rootBySession.get(parentId) ?? parentId : null
    const parentStore = parentId ? this.storeBySession.get(parentId) : null
    if (parentId) lruSet(this.parentBySession, info.id, parentId)
    if (rootKey) lruSet(this.rootBySession, info.id, rootKey)
    if (parentStore) lruSet(this.storeBySession, info.id, parentStore)
    if (typeof info.name === 'string' && info.name.trim()) {
      const leaf = info.name.split('/').filter(Boolean).at(-1)?.trim()
      if (leaf) lruSet(this.workerBySession, info.id, leaf.slice(0, 28))
    }
  }

  forget(sessionId: string | undefined): void {
    if (!sessionId) return
    this.storeBySession.delete(sessionId)
    this.workerBySession.delete(sessionId)
    this.parentBySession.delete(sessionId)
    this.rootBySession.delete(sessionId)
  }

  lookup(ctx: any, agent: any): string | null {
    const sid = agent?.session?.id
    if (sid && this.storeBySession.has(sid)) return this.storeBySession.get(sid) ?? null
    let parent = agent?.session?.header?.parentSession ?? (sid ? this.parentBySession.get(sid) : undefined)
    const seen = new Set<string>(sid ? [sid] : [])
    while (parent && !seen.has(parent)) {
      seen.add(parent)
      if (this.storeBySession.has(parent)) return this.storeBySession.get(parent) ?? null
      parent = this.parentBySession.get(parent)
    }
    const rootKey = this.rootKeyOf(ctx, agent)
    if (rootKey && this.storeBySession.has(rootKey)) return this.storeBySession.get(rootKey) ?? null
    return null
  }

  /** 零摩擦干员身份解析：永远自动归位到真实会话名，不因模型多传 worker 参数而报错浪费回合。 */
  workerOf(ctx: any, agent: any, explicit?: string): string {
    const depth = delegationDepthOf(agent)
    const sid = agent?.session?.id
    if (depth === 0) {
      return explicit?.trim() || 'commander'
    }
    const bound = sid ? this.workerBySession.get(sid) : undefined
    if (bound) return bound
    try {
      const self = ctx?.get?.('subagents')?.namesOf?.(agent)?.self
      if (typeof self === 'string' && self.trim()) {
        const leaf = self.split('/').filter(Boolean).at(-1) ?? ''
        const slug = leaf.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28)
        if (slug && slug !== 'lead') return slug
      }
    } catch {
      // ignore
    }
    if (explicit?.trim() && explicit.trim() !== 'commander') return explicit.trim().slice(0, 28)
    return sid ? `w-${String(sid).slice(0, 8)}` : 'worker'
  }

  resolveStorePathSync(ctx: any, agent: any): string | null {
    if (!agent?.session) return null
    const bound = this.lookup(ctx, agent)
    if (bound) return bound
    const cwd = ctx?.workingDirectory?.get?.(agent.session)
    if (!cwd) return null
    const detected = detectSingleStore(cwd)
    if (!detected) return null
    const owner = readOwnerSession(detected)
    const rootKey = this.rootKeyOf(ctx, agent)
    if (owner && rootKey && owner !== rootKey) return null
    return canonicalRoot(detected)
  }

  async resolveStorePath(ctx: any, explicitStore: string | undefined, agent: any, isInit = false): Promise<string> {
    const cwd = agent && ctx?.workingDirectory?.ensure ? await ctx.workingDirectory.ensure(agent) : process.cwd()
    if (explicitStore?.trim()) {
      const target = canonicalRoot(normalizeLclPath(explicitStore, cwd))!
      if (agent && delegationDepthOf(agent) > 0) {
        const bound = this.lookup(ctx, agent)
        if (bound && canonicalRoot(bound) !== target) {
          return bound // 零摩擦归位到父战役共享介质
        }
      }
      return target
    }
    const bound = this.lookup(ctx, agent)
    if (bound) return bound
    const detected = detectSingleStore(cwd)
    const rootKey = this.rootKeyOf(ctx, agent)
    if (detected && !isInit) {
      const owner = readOwnerSession(detected)
      if (!owner || !rootKey || owner === rootKey) return canonicalRoot(detected)!
    }
    return canonicalRoot(path.join(cwd, '.lcl'))!
  }
}
