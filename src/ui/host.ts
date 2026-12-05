/**
 * src/ui/host.ts — LCL 可视化服务端（lcl-ui-host）：
 *   为「生命之海」神经元上下文生命周期管理、Matrix-01/Rei 背景流、服务健康、LCL 策略与原始取证提供 /lcl-ui/api。
 */
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { atomicWriteJson } from '../memory/fs-atomic.js'
import { LclStore, loadCrossPatterns } from '../memory/store.js'
import { clip, compileSynapticMemory, DEFAULT_ENV_EPOCH, renderStateMarkdown } from '../memory/synapse.js'
import { DEFAULT_LCL_CONFIG, type ActiveWorkerView, type CompiledMemory, type LclMeta } from '../memory/types.js'
import {
  getLiveExpandedSections,
  getLiveLclInstances,
  listKnownLclRoots,
  listLiveLclWorkers,
  lookupLclRootForSession,
  noteKnownLclRoot,
} from '../runtime/hub.js'
import { buildRefuterBrief } from '../runtime/refuter.js'
import { canonicalRoot } from '../runtime/registry.js'

export const name = 'lcl-ui-host'
export const inject = ['webServer'] as const

const API_PREFIX = '/lcl-ui/api'
const MAX_BODY_BYTES = 256 * 1024
const BG_ALLOWLIST = new Set(['emerald.mp4', 'iris.mp4', 'ember.mp4', 'tokyo3.mp4', 'flowers.mp4'])
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git', 'vendor', 'venv', '__pycache__', 'tmp'])

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BG_DIR = path.resolve(__dirname, 'bg')

interface LclUiSettings {
  reiStyle: 'classic' | 'nerv' | 'rebuild'
  autonomousDefault: boolean
  commandTimeoutSec: number
  defaultWorkerTimeoutSec: number
  deepWorkerTimeoutSec: number
  refuterTimeoutSec: number
  concludeGraceSec: number
  registeredRoots: string[]
}

const DEFAULT_UI_SETTINGS: LclUiSettings = {
  reiStyle: 'classic',
  autonomousDefault: true,
  commandTimeoutSec: DEFAULT_LCL_CONFIG.commandTimeoutSec,
  defaultWorkerTimeoutSec: Math.round(DEFAULT_LCL_CONFIG.defaultWorkerTimeoutMs / 1000),
  deepWorkerTimeoutSec: Math.round(DEFAULT_LCL_CONFIG.deepWorkerTimeoutMs / 1000),
  refuterTimeoutSec: Math.round(DEFAULT_LCL_CONFIG.refuterTimeoutMs / 1000),
  concludeGraceSec: Math.round(DEFAULT_LCL_CONFIG.concludeGraceMs / 1000),
  registeredRoots: [],
}

function dshHomeDir(): string {
  return process.env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh')
}

function settingsFilePath(): string {
  return path.join(dshHomeDir(), 'lcl', 'settings.json')
}

function loadUiSettings(): LclUiSettings {
  try {
    const file = settingsFilePath()
    if (!existsSync(file)) return { ...DEFAULT_UI_SETTINGS, registeredRoots: [] }
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<LclUiSettings>
    return {
      ...DEFAULT_UI_SETTINGS,
      ...parsed,
      registeredRoots: Array.isArray(parsed.registeredRoots) ? parsed.registeredRoots.map(String) : [],
    }
  } catch {
    return { ...DEFAULT_UI_SETTINGS, registeredRoots: [] }
  }
}

async function saveUiSettings(patch: Partial<LclUiSettings>): Promise<LclUiSettings> {
  const next: LclUiSettings = {
    ...loadUiSettings(),
    ...patch,
  }
  await atomicWriteJson(settingsFilePath(), next)
  return next
}

function sendJson(res: ServerResponse, code: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(body)
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > MAX_BODY_BYTES) throw Object.assign(new Error('请求体过大'), { statusCode: 413 })
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  return JSON.parse(raw) as Record<string, any>
}

function readDshWorkspaces(): Array<{ id: string; title: string; path: string }> {
  const file = path.join(dshHomeDir(), 'workspaces.json')
  try {
    if (!existsSync(file)) return []
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as any
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.workspaces) ? parsed.workspaces : [])
    return list
      .filter((w: any) => w && typeof w.path === 'string' && w.path.trim())
      .map((w: any) => ({
        id: String(w.id ?? w.path),
        title: String(w.title || path.basename(w.path) || w.path),
        path: String(w.path),
      }))
  } catch {
    return []
  }
}

function scanLclRootsInDir(baseDir: string, maxDepth = 2): string[] {
  const hits: string[] = []
  const visit = (dir: string, depth: number) => {
    const direct = path.join(dir, '.lcl')
    if (existsSync(path.join(direct, 'meta.json'))) {
      hits.push(canonicalRoot(direct) ?? direct)
    }
    if (depth >= maxDepth) return
    try {
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        if (!ent.isDirectory() || ent.name.startsWith('.') || SKIP_DIRS.has(ent.name)) continue
        visit(path.join(dir, ent.name), depth + 1)
      }
    } catch {
      // ignore permission errors
    }
  }
  if (baseDir && existsSync(baseDir)) visit(baseDir, 0)
  return hits
}

function deriveProjectLabel(storeRoot: string, goal?: string): string {
  const parent = path.basename(path.dirname(storeRoot)) || 'campaign'
  if (!['.', 'tmp', 'lcl', 'proj'].includes(parent.toLowerCase())) return parent
  return clip(goal || parent, 28)
}

function discoverProjects(): Array<{
  root: string
  label: string
  status: string
  goal: string
  autonomous: boolean
  epoch: number
  counts: {
    events: number
    sections: number
    activeSections: number
    dormantSections: number
    pendingRefutes: number
    confirmedDeadEnds: number
    flags: number
    verified: number
    expectedFlags: number | null
    activeWorkers: number
  }
  updatedAt: number
}> {
  const settings = loadUiSettings()
  const candidates = new Set<string>([
    ...listKnownLclRoots(),
    ...settings.registeredRoots.map((r) => canonicalRoot(r) ?? r),
  ])
  for (const ws of readDshWorkspaces()) {
    for (const hit of scanLclRootsInDir(ws.path, 2)) candidates.add(hit)
  }
  for (const hit of scanLclRootsInDir(process.cwd(), 1)) candidates.add(hit)

  const items = []
  for (const root of candidates) {
    if (!existsSync(path.join(root, 'meta.json'))) continue
    const store = new LclStore(root)
    const meta = store.readMetaSync()
    if (!meta) continue
    const events = store.readEventsSync()
    const workers = listLiveLclWorkers(root)
    const compiled = compileSynapticMemory({
      meta,
      events,
      activeWorkers: workers,
      expandedSections: getLiveExpandedSections(root),
      verdicts: store.readVerdictsSync(),
      maxRefutesPerSection: DEFAULT_LCL_CONFIG.maxRefutesPerSection,
      maxRefutesPerEpoch: DEFAULT_LCL_CONFIG.maxRefutesPerEpoch,
    })
    let updatedAt = Date.parse(meta.startedAt) || Date.now()
    try {
      updatedAt = Math.max(updatedAt, statSync(store.metaFile).mtimeMs)
      if (existsSync(store.eventsFile)) updatedAt = Math.max(updatedAt, statSync(store.eventsFile).mtimeMs)
    } catch {
      // ignore
    }
    items.push({
      root,
      label: deriveProjectLabel(root, meta.goal),
      status: compiled.effectiveMeta.status,
      goal: meta.goal,
      autonomous: meta.autonomous,
      epoch: compiled.effectiveEnvEpoch,
      counts: {
        events: events.length,
        sections: compiled.sections.length,
        activeSections: compiled.sections.filter((s) => s.status === 'active' || s.status === 'refuting').length,
        dormantSections: compiled.sections.filter((s) => s.status === 'dormant' || s.status === 'cleared').length,
        pendingRefutes: compiled.pendingRefutes.length,
        confirmedDeadEnds: compiled.confirmedDeadEnds.length,
        flags: compiled.flags.length,
        verified: compiled.authoritative.verifiedCount,
        expectedFlags: compiled.effectiveMeta.expectedFlags ?? null,
        activeWorkers: workers.length,
      },
      updatedAt,
    })
  }
  return items.sort((a, b) => b.updatedAt - a.updatedAt)
}

/**
 * 将 CompiledMemory 投影为「生命之海」前端可直接 60fps 渲染的神经元上下文拓扑（Nucleus + Neurons + Synapses + 3-State Workers）。
 */
export function buildSeaPayload(storeRoot: string, nowMs = Date.now()) {
  const canonical = canonicalRoot(storeRoot) ?? storeRoot
  const store = new LclStore(canonical)
  const meta = store.readMetaSync()
  if (!meta) return null

  const events = store.readEventsSync()
  const activeWorkers = listLiveLclWorkers(canonical)
  const expanded = getLiveExpandedSections(canonical)
  const rawPatterns = process.env.LCL_GLOBAL_PATTERNS?.trim()
  const patternsDisabled = rawPatterns === 'off' || rawPatterns === 'none' || rawPatterns === ''
  const globalPatternsPath = patternsDisabled
    ? undefined
    : rawPatterns || path.join(path.dirname(canonical), '.lcl-global', 'patterns.jsonl')
  const globalPatterns = loadCrossPatterns(globalPatternsPath)
  const compiled: CompiledMemory = compileSynapticMemory({
    meta,
    events,
    activeWorkers,
    expandedSections: expanded,
    globalPatterns,
    verdicts: store.readVerdictsSync(),
    maxRefutesPerSection: DEFAULT_LCL_CONFIG.maxRefutesPerSection,
    maxRefutesPerEpoch: DEFAULT_LCL_CONFIG.maxRefutesPerEpoch,
  })

  const neurons = compiled.sections.map((sec) => {
    const suspected = sec.deadEnds.filter((d) => d.status === 'suspected' || d.status === 'refuting')
    const confirmed = sec.deadEnds.filter((d) => d.status === 'confirmed')
    const broken = sec.deadEnds.filter((d) => d.status === 'broken')
    return {
      id: `sec:${sec.section}`,
      section: sec.section,
      status: sec.status,
      reactivatedBy: sec.reactivatedBy ?? null,
      manuallyExpanded: expanded.has(sec.section.toLowerCase()),
      eventCount: sec.events.length,
      lastSeq: sec.lastSeq,
      tags: sec.tags,
      flagsCount: sec.flags.length,
      credsCount: sec.creds.length,
      pendingRefutesCount: suspected.length,
      confirmedDeadCount: confirmed.length,
      brokenDeadCount: broken.length,
      latestText: sec.events.at(-1)?.text ?? '',
      activeWorkers: sec.activeWorkers,
      deadEnds: sec.deadEnds.map((d) => ({
        id: d.event.id,
        status: d.status,
        text: d.event.text,
        raw: d.event.raw ?? null,
        worker: d.event.worker,
        refuteReason: d.event.refuteReason ?? null,
        refuteCount: d.refuteCount,
        refuterWorker: d.refuterWorker ?? null,
        refuteSummary: d.refuteEvents.at(-1)?.text ?? null,
      })),
      events: sec.events,
    }
  })

  // Build synaptic edges:
  //   1) nucleus -> neuron axons
  //   2) cross-neuron synaptic reactivation / shared-entity bridges
  //   3) high-voltage dead-end refutation arcs
  const synapses: Array<{
    id: string
    kind: 'axon' | 'cue_bridge' | 'tag_link' | 'refute_arc'
    from: string
    to: string
    label?: string
    active: boolean
  }> = []

  for (const n of neurons) {
    synapses.push({
      id: `axon:${n.id}`,
      kind: 'axon',
      from: 'nucleus',
      to: n.id,
      active: n.status === 'active' || n.status === 'refuting',
    })
  }

  // Cue reactivation bridges & shared high-signal tag links
  const eventById = new Map(events.map((e) => [e.id, e]))
  const seenPairs = new Set<string>()
  for (const n of neurons) {
    if (n.reactivatedBy && n.reactivatedBy !== 'explicit-read') {
      const m = n.reactivatedBy.match(/^(e\d+)\(([^)]+)\)$/)
      const srcEv = m?.[1] ? eventById.get(m[1]) : undefined
      if (srcEv && srcEv.section !== n.section) {
        const pairKey = [srcEv.section, n.section].sort().join('::')
        seenPairs.add(pairKey)
        synapses.push({
          id: `cue:${srcEv.section}->${n.section}`,
          kind: 'cue_bridge',
          from: `sec:${srcEv.section}`,
          to: n.id,
          label: `⚡ ${m?.[2] ?? srcEv.id}`,
          active: true,
        })
      }
    }
  }

  for (let i = 0; i < neurons.length; i += 1) {
    const a = neurons[i]!
    const tagSetA = new Set(a.tags)
    for (let j = i + 1; j < neurons.length; j += 1) {
      const b = neurons[j]!
      const pairKey = [a.section, b.section].sort().join('::')
      if (seenPairs.has(pairKey)) continue
      const shared = b.tags.find((t) => tagSetA.has(t))
      if (shared) {
        seenPairs.add(pairKey)
        synapses.push({
          id: `tag:${a.section}<->${b.section}`,
          kind: 'tag_link',
          from: a.id,
          to: b.id,
          label: shared,
          active: a.status === 'active' || b.status === 'active',
        })
      }
    }
  }

  const workers = activeWorkers.map((w: ActiveWorkerView) => {
    const elapsedSec = Math.max(0, Math.round((nowMs - w.startedAt) / 1000))
    const timeboxSec =
      w.role === 'refuter'
        ? Math.round(DEFAULT_LCL_CONFIG.refuterTimeoutMs / 1000)
        : w.role === 'verifier'
          ? Math.round(DEFAULT_LCL_CONFIG.verifierTimeoutMs / 1000)
          : w.role === 'deep'
            ? Math.round(DEFAULT_LCL_CONFIG.deepWorkerTimeoutMs / 1000)
            : Math.round(DEFAULT_LCL_CONFIG.defaultWorkerTimeoutMs / 1000)
    return {
      ...w,
      elapsedSec,
      timeboxSec,
      progressPct: Math.min(100, Math.round((elapsedSec / Math.max(1, timeboxSec)) * 100)),
    }
  })

  const stateMarkdown = renderStateMarkdown(compiled)

  return {
    ok: true,
    empty: false,
    root: canonical,
    label: deriveProjectLabel(canonical, meta.goal),
    nucleus: {
      goal: meta.goal,
      scope: meta.scope ?? null,
      status: compiled.effectiveMeta.status,
      autonomous: meta.autonomous,
      epoch: meta.epoch,
      envEpoch: compiled.effectiveEnvEpoch,
      verificationMode: compiled.effectiveMeta.verificationMode ?? 'self',
      blockedReason: compiled.effectiveMeta.blockedReason ?? null,
      targetHint: compiled.effectiveMeta.targetHint ?? null,
      startedAt: meta.startedAt,
      deadlineAt: meta.deadlineAt ?? null,
      completedAt: compiled.effectiveMeta.completedAt ?? null,
      flagCount: compiled.authoritative.verifiedCount,
      verifiedCount: compiled.authoritative.verifiedCount,
      candidateCount: compiled.candidateClaims.length,
      rejectedCount: compiled.rejectedClaims.length,
      staleCount: compiled.staleClaims.length,
      expectedFlags: compiled.effectiveMeta.expectedFlags ?? null,
      refuteBudget: compiled.refuteBudget,
      hasIndependentVerify: compiled.hasIndependentVerify,
      priorEpochSummary: compiled.priorEpochSummary || null,
      elapsedSec: Math.max(0, Math.round((nowMs - (Date.parse(meta.startedAt) || nowMs)) / 1000)),
    },
    counts: {
      events: events.length,
      neurons: neurons.length,
      active: neurons.filter((n) => n.status === 'active').length,
      refuting: neurons.filter((n) => n.status === 'refuting' || n.pendingRefutesCount > 0).length,
      dormant: neurons.filter((n) => n.status === 'dormant').length,
      confirmedDead: compiled.confirmedDeadEnds.length,
      inconclusive: compiled.inconclusiveDeadEnds.length,
      cleared: neurons.filter((n) => n.status === 'cleared').length,
      flags: compiled.flags.length,
      verified: compiled.authoritative.verifiedCount,
      candidates: compiled.candidateClaims.length,
      rejected: compiled.rejectedClaims.length,
      primitives: compiled.primitives.length,
      expectedFlags: compiled.effectiveMeta.expectedFlags ?? null,
      workersRunning: workers.filter((w) => w.state === 'running').length,
      workersConcluding: workers.filter((w) => w.state === 'concluding').length,
      patterns: compiled.matchedPatterns.length,
    },
    neurons,
    synapses,
    workers,
    pendingRefutes: compiled.pendingRefutes.map((d) => ({
      id: d.event.id,
      section: d.event.section,
      status: d.status,
      text: d.event.text,
      worker: d.event.worker,
      raw: d.event.raw ?? null,
      refuteReason: d.event.refuteReason ?? null,
      refuterWorker: d.refuterWorker ?? null,
    })),
    confirmedDeadEnds: compiled.confirmedDeadEnds.map((d) => ({
      id: d.event.id,
      section: d.event.section,
      text: d.event.text,
      worker: d.event.worker,
      raw: d.event.raw ?? null,
      refuteCount: d.refuteCount,
      refuteSummary: d.refuteEvents.at(-1)?.text ?? null,
    })),
    inconclusiveDeadEnds: compiled.inconclusiveDeadEnds.map((d) => ({
      id: d.event.id,
      section: d.event.section,
      text: d.event.text,
      worker: d.event.worker,
      raw: d.event.raw ?? null,
      stuckAt: d.refuteEvents.at(-1)?.text ?? null,
    })),
    primitives: compiled.primitives.map((p) => ({
      id: p.id,
      section: p.section,
      text: p.text,
      worker: p.worker,
      envEpoch: typeof p.envEpoch === 'number' ? p.envEpoch : DEFAULT_ENV_EPOCH,
      ts: p.ts,
    })),
    claims: compiled.claims.map((c) => ({
      id: c.event.id,
      key: c.key,
      status: c.status,
      section: c.event.section,
      worker: c.event.worker,
      text: c.event.text,
      independent: c.independent,
      reason: c.reason ?? null,
      verifiedAt: c.verifiedAt ?? null,
      envEpoch: typeof c.event.envEpoch === 'number' ? c.event.envEpoch : DEFAULT_ENV_EPOCH,
    })),
    flags: compiled.flags,
    matchedPatterns: compiled.matchedPatterns,
    stateMarkdown,
  }
}

function resolveSessionLclRoot(sessionId: string, cwd: string, explicitRoot: string): string | null {
  if (explicitRoot && existsSync(path.join(explicitRoot, 'meta.json'))) return canonicalRoot(explicitRoot) ?? explicitRoot
  const fromSession = lookupLclRootForSession(sessionId)
  if (fromSession && existsSync(path.join(fromSession, 'meta.json'))) return fromSession
  if (cwd) {
    const direct = path.join(cwd, '.lcl')
    if (existsSync(path.join(direct, 'meta.json'))) return canonicalRoot(direct) ?? direct
    const hits = scanLclRootsInDir(cwd, 1)
    if (hits.length > 0) return hits[0]!
  }
  const all = discoverProjects()
  return all[0]?.root ?? null
}

function collectServicesSummary(ctx: any) {
  const providers: Array<{ id: string; models: string[]; healthy: boolean }> = []
  try {
    const llm = ctx?.get?.('llm') ?? ctx?.root?.get?.('llm')
    const rawProviders = llm?.providers
    const entries = rawProviders instanceof Map
      ? [...rawProviders.entries()]
      : (rawProviders && typeof rawProviders === 'object' ? Object.entries(rawProviders) : [])
    for (const [id, prov] of entries) {
      const models = Array.isArray((prov as any)?.models)
        ? (prov as any).models.map((m: any) => (typeof m === 'string' ? m : String(m?.id ?? ''))).filter(Boolean)
        : []
      providers.push({ id: String(id), models: models.slice(0, 12), healthy: true })
    }
  } catch {
    // ignore
  }
  const mcpServers: Array<{ name: string; status: string; toolsCount: number }> = []
  try {
    const mcp = ctx?.get?.('mcpManager') ?? ctx?.root?.get?.('mcpManager')
    const servers = typeof mcp?.listServers === 'function' ? mcp.listServers() : []
    if (Array.isArray(servers)) {
      for (const s of servers) {
        mcpServers.push({
          name: String(s?.name ?? s?.id ?? 'mcp'),
          status: String(s?.status ?? 'connected'),
          toolsCount: Array.isArray(s?.tools) ? s.tools.length : Number(s?.toolsCount ?? 0),
        })
      }
    }
  } catch {
    // ignore
  }
  return { providers, mcpServers }
}

function pickReiLclWhisper(body: Record<string, any>): string {
  const pendingRefutes = Number(body?.pendingRefutes ?? 0)
  const flags = Number(body?.flags ?? 0)
  const running = Boolean(body?.running)
  if (pendingRefutes > 0) return `检测到 ${pendingRefutes} 处高价值死路……已准备干净的反证突触，去撕开活路吧。`
  if (flags > 0) return `生命之海已同步 ${flags} 面旗标。同步率很稳定。`
  if (running) return 'A10 神经连接同步中……干员正在生命之海里并发推进。'
  return '生命之海很安静。给出目标，我们就会一直推进下去。'
}

export function createLclUiRequestHandler(ctx: any) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
      const rawPath = reqUrl.pathname
      const route = rawPath.startsWith(API_PREFIX)
        ? rawPath.slice(API_PREFIX.length).replace(/^\/+/, '')
        : rawPath.replace(/^\/+/, '')

      if (req.method === 'GET' && route === 'bg/manifest') {
        const has = (f: string) => existsSync(path.join(BG_DIR, f))
        const themes = {
          emerald: has('emerald.mp4'),
          iris: has('iris.mp4'),
          ember: has('ember.mp4'),
          tokyo3: has('tokyo3.mp4'),
          flowers: has('flowers.mp4'),
        }
        sendJson(res, 200, { ok: true, themes })
        return
      }

      if (req.method === 'GET' && route.startsWith('bg/')) {
        const fileName = path.basename(route.slice(3))
        if (!BG_ALLOWLIST.has(fileName)) {
          sendJson(res, 404, { ok: false, error: 'bg not found' })
          return
        }
        const full = path.join(BG_DIR, fileName)
        if (!existsSync(full)) {
          sendJson(res, 404, { ok: false, error: 'bg file missing' })
          return
        }
        const st = statSync(full)
        const range = req.headers.range
        if (range) {
          const m = range.match(/bytes=(\d*)-(\d*)/)
          const start = m?.[1] ? Number(m[1]) : 0
          const end = m?.[2] ? Math.min(st.size - 1, Number(m[2])) : st.size - 1
          res.writeHead(206, {
            'content-type': 'video/mp4',
            'accept-ranges': 'bytes',
            'content-range': `bytes ${start}-${end}/${st.size}`,
            'content-length': Math.max(0, end - start + 1),
            'cache-control': 'public, max-age=3600',
          })
          createReadStream(full, { start, end }).pipe(res)
          return
        }
        res.writeHead(200, {
          'content-type': 'video/mp4',
          'accept-ranges': 'bytes',
          'content-length': st.size,
          'cache-control': 'public, max-age=3600',
        })
        createReadStream(full).pipe(res)
        return
      }

      if (req.method === 'GET' && route === 'projects') {
        sendJson(res, 200, {
          ok: true,
          projects: discoverProjects(),
          workspaces: readDshWorkspaces(),
        })
        return
      }

      if (req.method === 'POST' && route === 'projects') {
        const body = await readJsonBody(req)
        const action = String(body.action ?? 'init')
        if (action === 'init') {
          const baseDir = String(body.dir || body.cwd || process.cwd()).trim()
          const goal = String(body.goal ?? '').trim()
          if (!goal) {
            sendJson(res, 400, { ok: false, error: '请填写目标描述' })
            return
          }
          const store = new LclStore(path.join(baseDir, '.lcl'))
          await store.init({
            goal,
            ...(body.scope ? { scope: String(body.scope) } : {}),
            ...(Number(body.expectedFlags) > 0 ? { expectedFlags: Number(body.expectedFlags) } : {}),
            autonomous: body.autonomous !== false,
          })
          noteKnownLclRoot(store.root)
          const settings = loadUiSettings()
          if (!settings.registeredRoots.includes(store.root)) {
            await saveUiSettings({ registeredRoots: [...settings.registeredRoots, store.root] })
          }
          sendJson(res, 200, { ok: true, root: store.root, projects: discoverProjects() })
          return
        }
        sendJson(res, 200, { ok: true, projects: discoverProjects() })
        return
      }

      if (req.method === 'GET' && (route === 'sea' || route === 'session')) {
        const sessionId = reqUrl.searchParams.get('sessionId') ?? ''
        const cwd = reqUrl.searchParams.get('cwd') ?? ''
        const explicitRoot = reqUrl.searchParams.get('root') ?? ''
        const root = resolveSessionLclRoot(sessionId, cwd, explicitRoot)
        if (!root) {
          sendJson(res, 200, { ok: true, empty: true, root: null, projects: discoverProjects() })
          return
        }
        const payload = buildSeaPayload(root)
        if (!payload) {
          sendJson(res, 200, { ok: true, empty: true, root: null })
          return
        }
        sendJson(res, 200, payload)
        return
      }

      if (req.method === 'POST' && route === 'sea/action') {
        const body = await readJsonBody(req)
        const root = canonicalRoot(String(body.root ?? ''))
        const action = String(body.action ?? '')
        if (!root && action !== 'init') {
          sendJson(res, 400, { ok: false, error: '缺少 root 参数' })
          return
        }
        const instances = getLiveLclInstances()
        if (action === 'expand_section' && root && body.section) {
          for (const inst of instances) inst.lifecycle.markSectionExpanded(root, String(body.section))
          sendJson(res, 200, { ok: true, sea: buildSeaPayload(root) })
          return
        }
        if (action === 'collapse_section' && root && body.section) {
          for (const inst of instances) inst.lifecycle.markSectionCollapsed(root, String(body.section))
          sendJson(res, 200, { ok: true, sea: buildSeaPayload(root) })
          return
        }
        if (action === 'conclude_worker' && body.workerId) {
          let triggered = false
          for (const inst of instances) {
            if (await inst.lifecycle.enterConcluding(String(body.workerId), 'ui-manual')) triggered = true
          }
          sendJson(res, 200, { ok: true, triggered, sea: root ? buildSeaPayload(root) : null })
          return
        }
        if (action === 'abort_worker' && body.workerId) {
          let aborted = false
          for (const inst of instances) {
            if (await inst.lifecycle.abortWorker(String(body.workerId))) aborted = true
          }
          sendJson(res, 200, { ok: true, aborted, sea: root ? buildSeaPayload(root) : null })
          return
        }
        if (action === 'hard_stop' && root) {
          const store = new LclStore(root)
          const reason = String(body.reason || '生命之海控制台手动硬刹车收口')
          const meta = store.readMetaSync()
          await store.appendVerdict({
            type: 'campaign_status',
            status: 'completed',
            reason,
            source: 'ui-human',
            ...(typeof meta?.envEpoch === 'number' ? { envEpoch: meta.envEpoch } : {}),
            ...(typeof meta?.expectedFlags === 'number' ? { expectedCount: meta.expectedFlags } : {}),
          })
          await store.syncVerdicts()
          for (const inst of instances) await inst.lifecycle.triggerHardStop(root)
          sendJson(res, 200, { ok: true, sea: buildSeaPayload(root) })
          return
        }
        if (action === 'reopen' && root) {
          const store = new LclStore(root)
          const reason = String(body.reason || '生命之海控制台重新激活')
          const meta = await store.reopen(reason)
          if (existsSync(store.verdictsFile) || meta.verificationMode === 'external') {
            await store.appendVerdict({
              type: 'campaign_status',
              status: 'active',
              reason,
              source: 'ui-human',
              envEpoch: meta.envEpoch ?? DEFAULT_ENV_EPOCH,
            })
            await store.syncVerdicts()
          }
          for (const inst of instances) inst.lifecycle.markCampaignActive(root)
          sendJson(res, 200, { ok: true, sea: buildSeaPayload(root) })
          return
        }
        if (action === 'env_reset' && root) {
          const store = new LclStore(root)
          const reason = String(body.reason || '生命之海控制台切换到新环境纪元')
          const meta = await store.resetEnvironment(reason)
          if (existsSync(store.verdictsFile)) {
            await store.appendVerdict({
              type: 'env_reset',
              envEpoch: meta.envEpoch ?? DEFAULT_ENV_EPOCH,
              reason,
              source: 'ui-human',
            })
            await store.syncVerdicts()
          }
          for (const inst of instances) inst.lifecycle.markCampaignActive(root)
          sendJson(res, 200, { ok: true, sea: buildSeaPayload(root) })
          return
        }
        if (action === 'verdict_claim' && root) {
          const store = new LclStore(root)
          const meta = store.readMetaSync()
          const flag = String(body.flag ?? body.key ?? '').trim()
          if (!meta || !flag) {
            sendJson(res, 400, { ok: false, error: '需要 root、flag 与 accepted' })
            return
          }
          const envEpoch = typeof meta.envEpoch === 'number' ? meta.envEpoch : DEFAULT_ENV_EPOCH
          const accepted = body.accepted === true || body.accepted === 'true'
          await store.appendVerdict({
            type: 'claim_verdict',
            flag,
            accepted,
            envEpoch,
            source: 'ui-human',
            ...(typeof body.reason === 'string' && body.reason.trim() ? { reason: String(body.reason) } : {}),
            ...(typeof meta.expectedFlags === 'number' ? { expectedCount: meta.expectedFlags } : {}),
          })
          const { meta: synced } = await store.syncVerdicts()
          if (synced?.status === 'completed') {
            for (const inst of instances) await inst.lifecycle.triggerHardStop(root)
          } else {
            for (const inst of instances) inst.lifecycle.markCampaignActive(root)
          }
          sendJson(res, 200, { ok: true, sea: buildSeaPayload(root) })
          return
        }
        if (action === 'toggle_autonomous' && root) {
          const store = new LclStore(root)
          const meta = store.readMetaSync()
          if (meta) {
            const nextMeta: LclMeta = { ...meta, autonomous: Boolean(body.autonomous) }
            await atomicWriteJson(store.metaFile, nextMeta)
          }
          sendJson(res, 200, { ok: true, sea: buildSeaPayload(root) })
          return
        }
        if (action === 'refuter_brief' && root && body.deadEndId) {
          const store = new LclStore(root)
          const meta = store.readMetaSync()
          const events = store.readEventsSync()
          if (!meta) {
            sendJson(res, 404, { ok: false, error: '未找到 .lcl 战役' })
            return
          }
          const compiled = compileSynapticMemory({
            meta,
            events,
            activeWorkers: listLiveLclWorkers(root),
            verdicts: store.readVerdictsSync(),
          })
          const target = [
            ...compiled.pendingRefutes,
            ...compiled.inconclusiveDeadEnds,
            ...compiled.confirmedDeadEnds,
          ].find((d) => d.event.id.toLowerCase() === String(body.deadEndId).toLowerCase())
          if (!target) {
            sendJson(res, 404, { ok: false, error: `未找到死路 ${body.deadEndId}` })
            return
          }
          const rawSnippet = target.event.raw
            ? await store.readRaw(target.event.raw, { startLine: 1, maxLines: 40 }).catch(() => undefined)
            : undefined
          sendJson(res, 200, { ok: true, brief: buildRefuterBrief(target, rawSnippet) })
          return
        }
        sendJson(res, 400, { ok: false, error: `不支持的 action: ${action}` })
        return
      }

      if (req.method === 'GET' && route === 'raw') {
        const root = canonicalRoot(reqUrl.searchParams.get('root') ?? '')
        const file = reqUrl.searchParams.get('file') ?? ''
        if (!root || !file) {
          sendJson(res, 400, { ok: false, error: '需要 root 与 file 参数' })
          return
        }
        const content = await new LclStore(root).readRaw(file, {
          startLine: Number(reqUrl.searchParams.get('startLine') ?? 1) || 1,
          maxLines: Number(reqUrl.searchParams.get('lines') ?? 120) || 120,
        })
        sendJson(res, 200, { ok: true, content })
        return
      }

      if (req.method === 'GET' && route === 'services') {
        sendJson(res, 200, { ok: true, ...collectServicesSummary(ctx) })
        return
      }

      if (req.method === 'GET' && route === 'settings') {
        sendJson(res, 200, { ok: true, settings: loadUiSettings() })
        return
      }

      if (req.method === 'POST' && route === 'settings') {
        const body = await readJsonBody(req)
        const updated = await saveUiSettings(body)
        sendJson(res, 200, { ok: true, settings: updated })
        return
      }

      if (req.method === 'POST' && route === 'rei-whisper') {
        const body = await readJsonBody(req)
        sendJson(res, 200, { ok: true, whisper: pickReiLclWhisper(body) })
        return
      }

      if (req.method === 'POST' && route === 'rei-chat') {
        const body = await readJsonBody(req)
        const msg = String(body.message ?? '').trim()
        const reply = msg
          ? `收到「${clip(msg, 40)}」。生命之海的神经元与反证链路已就绪，我会一直守着同步率。`
          : '我在生命之海里听着。需要我检查哪条神经突触？'
        sendJson(res, 200, { ok: true, reply })
        return
      }

      sendJson(res, 404, { ok: false, error: `未知接口：${route}` })
    } catch (error: any) {
      const code = Number.isInteger(error?.statusCode) ? error.statusCode : 500
      sendJson(res, code, { ok: false, error: error?.message ?? 'Internal Error' })
    }
  }
}

export function apply(ctx: any): void {
  const webServer = ctx.get?.('webServer')
  if (!webServer?.register) return

  const handler = createLclUiRequestHandler(ctx)
  const dispose = webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    handler: (req: IncomingMessage, res: ServerResponse) => {
      void handler(req, res)
    },
  })

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      if (typeof dispose === 'function') dispose()
    }, 'lcl-ui-host: unregister /lcl-ui/api routes')
  }
}
