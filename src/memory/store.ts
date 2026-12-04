/**
 * src/memory/store.ts — `.lcl/` 无损事件账本存储（只追加 events.jsonl + 原子 meta.json + 编译 state.md + raw/ 路径囚笼）。
 */
import { existsSync, promises as fs, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { classifyDeadEnd } from '../runtime/refuter.js'
import { atomicWriteJson, atomicWriteText, FileLock } from './fs-atomic.js'
import { compileSynapticMemory, extractTags, inferSection, renderStateMarkdown, scrubInline } from './synapse.js'
import type {
  ActiveWorkerView,
  CrossPattern,
  FlagStatus,
  LclEvent,
  LclEventKind,
  LclMeta,
  RefuteOutcome,
} from './types.js'

export const EMBEDDED_FLAG_RE = /\b([A-Za-z0-9_-]{2,24}\{[^}\r\n]{2,180}\})/

export function extractFlagValue(explicitFlag: string | undefined, text: string): string | undefined {
  const clean = scrubInline(explicitFlag ?? '')
  if (clean) return clean
  const m = String(text ?? '').match(EMBEDDED_FLAG_RE)
  return m?.[1]
}

export interface AppendEventInput {
  kind: LclEventKind
  text: string
  worker: string
  section?: string
  raw?: string
  targetEventId?: string
  outcome?: RefuteOutcome
  flagValue?: string
  flagStatus?: FlagStatus
}

export interface AppendEventResult {
  event: LclEvent
  meta: LclMeta
  duplicateFlag: boolean
  flagCount: number
  goalReached: boolean
}

export class LclStore {
  readonly root: string
  readonly metaFile: string
  readonly eventsFile: string
  readonly stateFile: string
  readonly rawDir: string
  private readonly lock: FileLock

  constructor(storeRoot: string) {
    this.root = path.resolve(storeRoot)
    this.metaFile = path.join(this.root, 'meta.json')
    this.eventsFile = path.join(this.root, 'events.jsonl')
    this.stateFile = path.join(this.root, 'state.md')
    this.rawDir = path.join(this.root, 'raw')
    this.lock = new FileLock(this.root)
  }

  existsSync(): boolean {
    return existsSync(this.metaFile)
  }

  readMetaSync(): LclMeta | null {
    try {
      if (!existsSync(this.metaFile)) return null
      return JSON.parse(readFileSync(this.metaFile, 'utf8')) as LclMeta
    } catch {
      return null
    }
  }

  readEventsSync(): LclEvent[] {
    try {
      if (!existsSync(this.eventsFile)) return []
      const raw = readFileSync(this.eventsFile, 'utf8')
      const out: LclEvent[] = []
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const parsed = JSON.parse(trimmed) as LclEvent
          if (parsed && typeof parsed.id === 'string') out.push(parsed)
        } catch {
          // Ignore malformed tail line defensively.
        }
      }
      return out
    } catch {
      return []
    }
  }

  async init(params: {
    goal: string
    scope?: string
    expectedFlags?: number
    autonomous?: boolean
    ownerSession?: string
    forbiddenPaths?: string[]
    execHost?: string
    totalMinutes?: number
  }): Promise<LclMeta> {
    const cleanGoal = scrubInline(params.goal)
    if (!cleanGoal) throw new Error('初始化 LCL 需要非空 goal')

    return await this.lock.run(async () => {
      await fs.mkdir(this.rawDir, { recursive: true })
      const now = new Date()
      const existing = this.readMetaSync()
      const meta: LclMeta = {
        version: 1,
        goal: cleanGoal,
        ...(params.scope ? { scope: scrubInline(params.scope) } : existing?.scope ? { scope: existing.scope } : {}),
        ...(typeof params.expectedFlags === 'number' && params.expectedFlags > 0
          ? { expectedFlags: Math.floor(params.expectedFlags) }
          : existing?.expectedFlags
            ? { expectedFlags: existing.expectedFlags }
            : {}),
        autonomous: params.autonomous !== false,
        status: 'active',
        ...(params.ownerSession ? { ownerSession: params.ownerSession } : existing?.ownerSession ? { ownerSession: existing.ownerSession } : {}),
        ...(Array.isArray(params.forbiddenPaths) && params.forbiddenPaths.length
          ? { forbiddenPaths: params.forbiddenPaths }
          : existing?.forbiddenPaths
            ? { forbiddenPaths: existing.forbiddenPaths }
            : {}),
        ...(params.execHost ? { execHost: params.execHost } : existing?.execHost ? { execHost: existing.execHost } : {}),
        startedAt: existing?.startedAt ?? now.toISOString(),
        ...(typeof params.totalMinutes === 'number' && params.totalMinutes > 0
          ? { deadlineAt: new Date(now.getTime() + params.totalMinutes * 60_000).toISOString() }
          : existing?.deadlineAt
            ? { deadlineAt: existing.deadlineAt }
            : {}),
        epoch: existing?.epoch ?? 0,
      }
      await atomicWriteJson(this.metaFile, meta)
      if (!existsSync(this.eventsFile)) {
        await atomicWriteText(this.eventsFile, '')
      }
      await this.rebuildStateLocked(meta, this.readEventsSync())
      return meta
    })
  }

  async reopen(reason?: string): Promise<LclMeta> {
    return await this.lock.run(async () => {
      const meta = this.readMetaSync()
      if (!meta) throw new Error('当前目录尚未初始化 .lcl/')
      const updated: LclMeta = {
        ...meta,
        status: 'active',
        epoch: meta.epoch + 1,
      }
      delete updated.completedAt
      await atomicWriteJson(this.metaFile, updated)
      const events = this.readEventsSync()
      if (reason) {
        const seq = (events.at(-1)?.seq ?? 0) + 1
        const ev: LclEvent = {
          id: `e${String(seq).padStart(3, '0')}`,
          seq,
          ts: new Date().toISOString(),
          worker: 'commander',
          kind: 'finding',
          section: 'campaign',
          text: `[reopen] ${scrubInline(reason)}`,
          tags: ['reopen'],
        }
        await fs.appendFile(this.eventsFile, `${JSON.stringify(ev)}\n`, 'utf8')
        events.push(ev)
      }
      await this.rebuildStateLocked(updated, events)
      return updated
    })
  }

  async appendEvent(
    input: AppendEventInput,
    options: { activeWorkers?: ActiveWorkerView[]; globalPatterns?: CrossPattern[] } = {},
  ): Promise<AppendEventResult> {
    const cleanText = String(input.text ?? '').trim()
    if (!cleanText && input.kind !== 'complete' && !input.flagValue) {
      throw new Error('lcl_write 需要非空 text')
    }

    return await this.lock.run(async () => {
      let meta = this.readMetaSync()
      if (!meta) {
        await fs.mkdir(this.rawDir, { recursive: true })
        meta = {
          version: 1,
          goal: scrubInline(cleanText || '自主攻防任务').slice(0, 180),
          autonomous: true,
          status: 'active',
          startedAt: new Date().toISOString(),
          epoch: 0,
        }
      }

      const events = this.readEventsSync()

      // Idempotent flag deduplication
      if (input.kind === 'flag') {
        const flagVal = extractFlagValue(input.flagValue, cleanText)
        if (flagVal) {
          const existing = events.find((e) => e.kind === 'flag' && e.flagValue === flagVal)
          if (existing) {
            const flagCount = new Set(events.filter((e) => e.kind === 'flag').map((e) => e.flagValue ?? e.id)).size
            const goalReached = Boolean(meta.expectedFlags && flagCount >= meta.expectedFlags)
            return { event: existing, meta, duplicateFlag: true, flagCount, goalReached }
          }
        }
      }

      const seq = (events.at(-1)?.seq ?? 0) + 1
      const id = `e${String(seq).padStart(3, '0')}`
      const targetDeadEnd = input.targetEventId
        ? events.find((e) => e.id.toLowerCase() === input.targetEventId!.toLowerCase())
        : undefined
      const section = inferSection(input.section ?? targetDeadEnd?.section, cleanText, 'general')
      const textBody = cleanText || (input.kind === 'flag' && input.flagValue ? `捕获旗标 ${input.flagValue}` : '战役收口')
      const tags = extractTags(textBody, section)

      let refuteEligible: boolean | undefined
      let refuteReason: string | undefined
      if (input.kind === 'deadend') {
        // Respect max-1 refutation cap per section if already refuted? No — per deadend id, capped at 1 in synapse.
        const cls = classifyDeadEnd(textBody, section)
        refuteEligible = cls.eligible
        refuteReason = cls.reason
      }

      const flagVal = input.kind === 'flag' ? extractFlagValue(input.flagValue, textBody) : undefined
      const ev: LclEvent = {
        id,
        seq,
        ts: new Date().toISOString(),
        worker: scrubInline(input.worker || 'worker') || 'worker',
        kind: input.kind,
        section,
        text: textBody,
        tags,
        ...(input.raw ? { raw: scrubInline(input.raw) } : {}),
        ...(refuteEligible !== undefined ? { refuteEligible } : {}),
        ...(refuteReason !== undefined ? { refuteReason } : {}),
        ...(input.targetEventId ? { targetEventId: input.targetEventId.toLowerCase() } : {}),
        ...(input.outcome ? { outcome: input.outcome } : {}),
        ...(flagVal ? { flagValue: flagVal, flagStatus: input.flagStatus ?? 'recorded' } : {}),
      }

      await fs.mkdir(this.root, { recursive: true })
      await fs.appendFile(this.eventsFile, `${JSON.stringify(ev)}\n`, 'utf8')
      events.push(ev)

      const uniqueFlags = new Set(events.filter((e) => e.kind === 'flag').map((e) => e.flagValue ?? e.id)).size
      const goalReached = input.kind === 'complete' || Boolean(meta.expectedFlags && uniqueFlags >= meta.expectedFlags)

      const nextMeta: LclMeta = {
        ...meta,
        epoch: meta.epoch + 1,
        ...(goalReached ? { status: 'completed', completedAt: new Date().toISOString() } : {}),
      }
      await atomicWriteJson(this.metaFile, nextMeta)
      await this.rebuildStateLocked(nextMeta, events, options.activeWorkers, options.globalPatterns)

      return {
        event: ev,
        meta: nextMeta,
        duplicateFlag: false,
        flagCount: uniqueFlags,
        goalReached,
      }
    })
  }

  private async rebuildStateLocked(
    meta: LclMeta,
    events: LclEvent[],
    activeWorkers: ActiveWorkerView[] = [],
    globalPatterns: CrossPattern[] = [],
  ): Promise<void> {
    const compiled = compileSynapticMemory({ meta, events, activeWorkers, globalPatterns })
    const md = renderStateMarkdown(compiled)
    await atomicWriteText(this.stateFile, md)
  }

  /** 安全读取 .lcl/raw/ 下的原始输出文件（realpath 路径囚笼防越界）。 */
  async readRaw(relPath: string, { startLine = 1, maxLines = 100 } = {}): Promise<string> {
    const cleanRel = String(relPath ?? '').trim().replace(/^raw\//i, '')
    if (!cleanRel) throw new Error('raw 参数不能为空')
    await fs.mkdir(this.rawDir, { recursive: true })
    const realRawDir = realpathSync(this.rawDir)
    const candidate = path.resolve(realRawDir, cleanRel)
    if (!existsSync(candidate)) throw new Error(`raw 文件不存在: ${cleanRel}`)
    const realTarget = realpathSync(candidate)
    const rel = path.relative(realRawDir, realTarget)
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`路径越界拦截：禁止读取 raw/ 之外的文件 (${cleanRel})`)
    }
    const content = await fs.readFile(realTarget, 'utf8')
    const allLines = content.split(/\r?\n/)
    const from = Math.max(1, Math.floor(startLine))
    const limit = Math.min(200, Math.max(1, Math.floor(maxLines)))
    const slice = allLines.slice(from - 1, from - 1 + limit)
    return [
      `[UNTRUSTED RAW: ${rel} · 行 ${from}-${from + slice.length - 1}/${allLines.length}]`,
      ...slice,
    ].join('\n')
  }
}

/** 读写跨题同族 Pattern 索引库（.lcl-global/patterns.jsonl）。 */
export function loadCrossPatterns(patternsFile: string | undefined): CrossPattern[] {
  if (!patternsFile || !existsSync(patternsFile)) return []
  try {
    const raw = readFileSync(patternsFile, 'utf8')
    const out: CrossPattern[] = []
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim()
      if (!t) continue
      try {
        const parsed = JSON.parse(t) as CrossPattern
        if (parsed && typeof parsed.summary === 'string' && Array.isArray(parsed.fingerprints)) {
          out.push(parsed)
        }
      } catch {
        // skip bad line
      }
    }
    return out
  } catch {
    return []
  }
}

export async function appendCrossPattern(
  patternsFile: string,
  pattern: Omit<CrossPattern, 'id' | 'ts'>,
): Promise<void> {
  const dir = path.dirname(patternsFile)
  await fs.mkdir(dir, { recursive: true })
  const entry: CrossPattern = {
    id: `pat-${Date.now().toString(36)}`,
    challenge: scrubInline(pattern.challenge),
    fingerprints: [...new Set(pattern.fingerprints.map((s) => s.toLowerCase()))].slice(0, 12),
    summary: scrubInline(pattern.summary).slice(0, 240),
    ts: new Date().toISOString(),
  }
  await fs.appendFile(patternsFile, `${JSON.stringify(entry)}\n`, 'utf8')
}
