/**
 * src/memory/store.ts — `.lcl/` 无损事件账本存储。
 *
 * 只追加 `events.jsonl`、原子写 `meta.json`、编译 `state.md`、`raw/` 路径囚笼，
 * 外加 v0.2 的**外部裁判回执通道** `verdicts.jsonl`（单向：裁判写，LCL 读）。
 *
 * 铁律：模型可以写「候选主张」，但不能独自把战役写成 completed。
 */
import { existsSync, promises as fs, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { classifyDeadEnd } from '../runtime/refuter.js'
import { atomicWriteJson, atomicWriteText, FileLock } from './fs-atomic.js'
import {
  compileSynapticMemory,
  DEFAULT_ENV_EPOCH,
  extractPatternFingerprints,
  extractTags,
  inferSection,
  reconcileWithVerdicts,
  renderStateMarkdown,
  sanitizePatternText,
  scrubInline,
} from './synapse.js'
import type {
  ActiveWorkerView,
  CampaignStatus,
  CrossPattern,
  FlagStatus,
  LclEvent,
  LclEventKind,
  LclMeta,
  LclVerdictRecord,
  RefuteOutcome,
  VerificationMode,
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
  verifyOutcome?: 'verified' | 'rejected' | 'inconclusive'
  flagValue?: string
  flagStatus?: FlagStatus
}

export interface AppendEventResult {
  event: LclEvent
  meta: LclMeta
  duplicateFlag: boolean
  /** 当前纪元内已验收通过的交付物数量。 */
  flagCount: number
  /** 权威视角下是否真的达成目标（external 模式下只可能由平台裁决为真）。 */
  goalReached: boolean
  /** 本次写入是否构成「真实进展」（新 Flag / 凭据 / 原语 / 攻击面 / 反证成功 / 验收通过）。 */
  isRealProgress: boolean
  /** 模型申请收口被拒绝的原因（非空即代表仍在 active）。 */
  closeoutDeniedReason?: string
  /** 模型申报 blocked 被拒绝的原因（证据不足）。 */
  blockedDeniedReason?: string
  envEpoch: number
  status: CampaignStatus
}

export class LclStore {
  readonly root: string
  readonly metaFile: string
  readonly eventsFile: string
  readonly stateFile: string
  readonly rawDir: string
  readonly verdictsFile: string
  private readonly lock: FileLock

  constructor(storeRoot: string) {
    this.root = path.resolve(storeRoot)
    this.metaFile = path.join(this.root, 'meta.json')
    this.eventsFile = path.join(this.root, 'events.jsonl')
    this.stateFile = path.join(this.root, 'state.md')
    this.rawDir = path.join(this.root, 'raw')
    this.verdictsFile = path.join(this.root, 'verdicts.jsonl')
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

  /** 读取外部裁判回执（只读，绝不向 Agent 泄露任何凭据）。 */
  readVerdictsSync(): LclVerdictRecord[] {
    try {
      if (!existsSync(this.verdictsFile)) return []
      const raw = readFileSync(this.verdictsFile, 'utf8')
      const out: LclVerdictRecord[] = []
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const parsed = JSON.parse(trimmed) as LclVerdictRecord
          if (parsed && typeof parsed.type === 'string' && typeof parsed.ts === 'string') out.push(parsed)
        } catch {
          // skip malformed line
        }
      }
      return out
    } catch {
      return []
    }
  }

  /** 由外部裁判/评测驱动调用：追加一条回执（单行追加，天然原子）。 */
  async appendVerdict(record: Omit<LclVerdictRecord, 'ts'> & { ts?: string }): Promise<void> {
    await fs.mkdir(this.root, { recursive: true })
    const entry: LclVerdictRecord = { ...record, ts: record.ts ?? new Date().toISOString() }
    await fs.appendFile(this.verdictsFile, `${JSON.stringify(entry)}\n`, 'utf8')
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
    verificationMode?: VerificationMode
    requireIndependentVerify?: boolean
    envEpoch?: number
    targetHint?: string
  }): Promise<LclMeta> {
    const cleanGoal = scrubInline(params.goal)
    if (!cleanGoal) throw new Error('初始化 LCL 需要非空 goal')

    return await this.lock.run(async () => {
      await fs.mkdir(this.rawDir, { recursive: true })
      const now = new Date()
      const existing = this.readMetaSync()
      // 外部裁判模式由评测驱动写入，模型 init 不得覆盖它（否则一次 init 就能洗掉真值来源）。
      const verificationMode: VerificationMode =
        existing?.verificationMode === 'external'
          ? 'external'
          : params.verificationMode ?? existing?.verificationMode ?? 'self'
      const meta: LclMeta = {
        version: 2,
        goal: cleanGoal,
        ...(params.scope ? { scope: scrubInline(params.scope) } : existing?.scope ? { scope: existing.scope } : {}),
        // 外部裁判模式下预期交付物数量由驱动/平台决定：模型不得改小作弊，也不得改大绕过
        // （B-02 曾把 6 个 Flag 的目标改成 11 以规避跨实例误计数）。
        ...(existing?.verificationMode === 'external'
            && typeof existing.expectedFlags === 'number'
            && existing.expectedFlags > 0
          ? { expectedFlags: existing.expectedFlags }
          : typeof params.expectedFlags === 'number' && params.expectedFlags > 0
            ? { expectedFlags: Math.floor(params.expectedFlags) }
            : existing?.expectedFlags
              ? { expectedFlags: existing.expectedFlags }
              : {}),
        autonomous: params.autonomous !== false,
        status: existing?.status === 'blocked' ? 'blocked' : 'active',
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
        envEpoch:
          existing?.verificationMode === 'external'
            ? existing.envEpoch ?? DEFAULT_ENV_EPOCH
            : params.envEpoch ?? existing?.envEpoch ?? DEFAULT_ENV_EPOCH,
        verificationMode,
        requireIndependentVerify: params.requireIndependentVerify ?? existing?.requireIndependentVerify ?? true,
        ...(params.targetHint ? { targetHint: scrubInline(params.targetHint) } : existing?.targetHint ? { targetHint: existing.targetHint } : {}),
        ...(existing?.status === 'blocked' && existing.blockedReason ? { blockedReason: existing.blockedReason } : {}),
        ...(existing?.authoritative ? { authoritative: existing.authoritative } : {}),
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
      delete updated.blockedReason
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
          ...(typeof updated.envEpoch === 'number' ? { envEpoch: updated.envEpoch } : {}),
        }
        await fs.appendFile(this.eventsFile, `${JSON.stringify(ev)}\n`, 'utf8')
        events.push(ev)
      }
      await this.rebuildStateLocked(updated, events)
      return updated
    })
  }

  /**
   * 切新环境纪元：容器/实例重建后调用。
   * 旧纪元 Flag 自动降级为 stale（只作情报），凭据与原语保留为知识。
   */
  async resetEnvironment(reason = 'environment reset'): Promise<LclMeta> {
    return await this.lock.run(async () => {
      const meta = this.readMetaSync()
      if (!meta) throw new Error('当前目录尚未初始化 .lcl/')
      const nextEpoch = (meta.envEpoch ?? DEFAULT_ENV_EPOCH) + 1
      const updated: LclMeta = {
        ...meta,
        status: 'active',
        epoch: meta.epoch + 1,
        envEpoch: nextEpoch,
      }
      delete updated.completedAt
      delete updated.blockedReason
      await atomicWriteJson(this.metaFile, updated)

      const events = this.readEventsSync()
      const seq = (events.at(-1)?.seq ?? 0) + 1
      const ev: LclEvent = {
        id: `e${String(seq).padStart(3, '0')}`,
        seq,
        ts: new Date().toISOString(),
        worker: 'commander',
        kind: 'env_reset',
        section: 'campaign',
        text: `[env_reset] Env#${nextEpoch}: ${scrubInline(reason)}`,
        tags: ['env-reset'],
        envEpoch: nextEpoch,
      }
      await fs.appendFile(this.eventsFile, `${JSON.stringify(ev)}\n`, 'utf8')
      events.push(ev)
      await this.rebuildStateLocked(updated, events)
      return updated
    })
  }

  /**
   * 把外部回执对账进 meta（每个 turn 由 lifecycle 调用）。
   * 这是「rejected 自动 reopen」与「平台 completed 才收口」的落地点。
   */
  async syncVerdicts(): Promise<{ meta: LclMeta | null; changed: boolean }> {
    return await this.lock.run(async () => {
      const meta = this.readMetaSync()
      if (!meta) return { meta: null, changed: false }
      const events = this.readEventsSync()
      const verdicts = this.readVerdictsSync()
      if (verdicts.length === 0 && (meta.verificationMode ?? 'self') === 'self') {
        return { meta, changed: false }
      }
      const rec = reconcileWithVerdicts(meta, events, verdicts)
      const next = rec.effectiveMeta
      const changed =
        next.status !== meta.status
        || (next.envEpoch ?? DEFAULT_ENV_EPOCH) !== (meta.envEpoch ?? DEFAULT_ENV_EPOCH)
        || next.completedAt !== meta.completedAt
        || next.blockedReason !== meta.blockedReason
        // 权威进度（平台已计分数量）必须同步落盘，供父进程判断是否真的可以停。
        || (next.authoritative?.verifiedCount ?? 0) !== (meta.authoritative?.verifiedCount ?? 0)
        || (next.authoritative?.completed ?? false) !== (meta.authoritative?.completed ?? false)
        || (next.authoritative?.blocked ?? false) !== (meta.authoritative?.blocked ?? false)
      if (!changed) return { meta, changed: false }

      const updated: LclMeta = { ...next }
      if (updated.status === 'completed' && !updated.completedAt) {
        updated.completedAt = new Date().toISOString()
      }
      await atomicWriteJson(this.metaFile, updated)
      await this.rebuildStateLocked(updated, events)
      return { meta: updated, changed: true }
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
          version: 2,
          goal: scrubInline(cleanText || '自主任务').slice(0, 180),
          autonomous: true,
          status: 'active',
          startedAt: new Date().toISOString(),
          epoch: 0,
          envEpoch: DEFAULT_ENV_EPOCH,
          verificationMode: 'self',
          requireIndependentVerify: true,
        }
      }

      const events = this.readEventsSync()
      const verdicts = this.readVerdictsSync()
      const before = reconcileWithVerdicts(meta, events, verdicts)
      const envEpoch = before.effectiveEnvEpoch
      const verificationMode: VerificationMode = before.effectiveMeta.verificationMode ?? 'self'
      const requireIndependent = before.effectiveMeta.requireIndependentVerify ?? true

      // 模型显式切纪元：等价于 resetEnvironment，但不改 status 之外的东西。
      if (input.kind === 'env_reset') {
        const nextEpoch = envEpoch + 1
        const seq = (events.at(-1)?.seq ?? 0) + 1
        const ev: LclEvent = {
          id: `e${String(seq).padStart(3, '0')}`,
          seq,
          ts: new Date().toISOString(),
          worker: scrubInline(input.worker || 'worker') || 'worker',
          kind: 'env_reset',
          section: inferSection(input.section, cleanText, 'campaign'),
          text: cleanText || `切换到环境纪元 Env#${nextEpoch}`,
          tags: extractTags(cleanText, 'campaign'),
          envEpoch: nextEpoch,
        }
        await fs.mkdir(this.root, { recursive: true })
        await fs.appendFile(this.eventsFile, `${JSON.stringify(ev)}\n`, 'utf8')
        events.push(ev)
        const nextMeta: LclMeta = {
          ...meta,
          status: 'active',
          epoch: meta.epoch + 1,
          envEpoch: nextEpoch,
        }
        delete nextMeta.completedAt
        delete nextMeta.blockedReason
        await atomicWriteJson(this.metaFile, nextMeta)
        await this.rebuildStateLocked(nextMeta, events, options.activeWorkers, options.globalPatterns)
        return {
          event: ev,
          meta: nextMeta,
          duplicateFlag: false,
          flagCount: 0,
          goalReached: false,
          isRealProgress: false,
          envEpoch: nextEpoch,
          status: 'active',
        }
      }

      // 幂等去重：只在本纪元内去重（跨纪元同值不算重复，但也绝不累计进当前目标）。
      let duplicateExisting: LclEvent | undefined
      let flagVal: string | undefined
      if (input.kind === 'flag') {
        flagVal = extractFlagValue(input.flagValue, cleanText)
        if (flagVal) {
          duplicateExisting = events.find(
            (e) =>
              e.kind === 'flag'
              && e.flagValue === flagVal
              && (typeof e.envEpoch === 'number' ? e.envEpoch : DEFAULT_ENV_EPOCH) === envEpoch,
          )
        }
      }

      if (duplicateExisting) {
        const after = reconcileWithVerdicts(meta, events, verdicts)
        return {
          event: duplicateExisting,
          meta: after.effectiveMeta,
          duplicateFlag: true,
          flagCount: after.effectiveMeta.authoritative?.verifiedCount ?? 0,
          goalReached: after.effectiveMeta.status === 'completed',
          isRealProgress: false,
          envEpoch,
          status: after.effectiveMeta.status,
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
      const knownSections = new Set(events.map((e) => (e.section || 'general').toLowerCase()))

      let refuteEligible: boolean | undefined
      let refuteReason: string | undefined
      if (input.kind === 'deadend') {
        const cls = classifyDeadEnd(textBody, section)
        refuteEligible = cls.eligible
        refuteReason = cls.reason
      }

      const ev: LclEvent = {
        id,
        seq,
        ts: new Date().toISOString(),
        worker: scrubInline(input.worker || 'worker') || 'worker',
        kind: input.kind,
        section,
        text: textBody,
        tags,
        envEpoch,
        ...(input.raw ? { raw: scrubInline(input.raw) } : {}),
        ...(refuteEligible !== undefined ? { refuteEligible } : {}),
        ...(refuteReason !== undefined ? { refuteReason } : {}),
        ...(input.targetEventId ? { targetEventId: input.targetEventId.toLowerCase() } : {}),
        ...(input.outcome ? { outcome: input.outcome } : {}),
        ...(input.verifyOutcome ? { verifyOutcome: input.verifyOutcome } : {}),
        // 模型只能写候选；verified 只能由外部回执或独立验收产生。
        ...(flagVal ? { flagValue: flagVal, flagStatus: input.flagStatus ?? 'candidate' } : {}),
      }

      await fs.mkdir(this.root, { recursive: true })
      await fs.appendFile(this.eventsFile, `${JSON.stringify(ev)}\n`, 'utf8')
      events.push(ev)

      const after = reconcileWithVerdicts(meta, events, verdicts)
      const verifiedCount = after.effectiveMeta.authoritative?.verifiedCount ?? 0

      const isRealProgress =
        ((input.kind === 'flag' && Boolean(flagVal)) || input.kind === 'claim')
        || input.kind === 'cred'
        || input.kind === 'primitive'
        || (input.kind === 'refute' && input.outcome === 'broken')
        || (input.kind === 'verify' && input.verifyOutcome === 'verified')
        || (input.kind === 'finding' && !knownSections.has(section.toLowerCase()))

      let goalReached = after.effectiveMeta.status === 'completed'
      let closeoutDeniedReason: string | undefined
      let blockedDeniedReason: string | undefined
      let nextStatus: CampaignStatus = after.effectiveMeta.status

      if (input.kind === 'complete') {
        if (verificationMode === 'external') {
          closeoutDeniedReason =
            '外部裁判模式：模型不能自行收口，Flag 必须由平台验证通过后由驱动写入 verdicts。'
          nextStatus = 'active'
        } else if (requireIndependent && !after.hasIndependentVerify) {
          closeoutDeniedReason =
            '缺少独立验收：需要另一名验收干员用不同路径复现，或调用 lcl_write(kind="verify", outcome="verified")。'
          nextStatus = 'active'
        } else if (
          typeof after.effectiveMeta.expectedFlags === 'number'
          && after.effectiveMeta.expectedFlags > 0
          && verifiedCount < after.effectiveMeta.expectedFlags
        ) {
          closeoutDeniedReason =
            `交付物未齐备：当前仅验收通过 ${verifiedCount}/${after.effectiveMeta.expectedFlags} 项，不能收口。`
          nextStatus = 'active'
        } else if (after.claims.some((c) => c.status === 'rejected')) {
          const rejected = after.claims.filter((c) => c.status === 'rejected')
          closeoutDeniedReason =
            `仍有 ${rejected.length} 项被驳回的主张未重新证明（${rejected.map((c) => c.event.id).join(', ')}），不能收口。`
          nextStatus = 'active'
        } else if (after.claims.some((c) => c.status === 'candidate')) {
          const pending = after.claims.filter((c) => c.status === 'candidate')
          closeoutDeniedReason =
            `仍有 ${pending.length} 项候选主张未验收（${pending.map((c) => c.event.id).join(', ')}），不能收口。`
          nextStatus = 'active'
        } else {
          goalReached = true
          nextStatus = 'completed'
        }
      }

      if (input.kind === 'blocked') {
        const evidenceOk =
          textBody.length >= 60
          || /(?:exhaust|穷举|物理不可达|无(?:任何)?(?:路径|入口|向量)|需要?人工|环境缺陷|构建缺陷|不可解|no\s+(?:path|route|vector))/i.test(
            textBody,
          )
        if (!evidenceOk) {
          blockedDeniedReason =
            '申报 blocked 必须给出可复核证据（已穷举的参数空间 / 物理不可达证明 / 环境或构建缺陷），或先写入可证伪死路。'
          nextStatus = after.effectiveMeta.status === 'blocked' ? 'blocked' : 'active'
        } else {
          goalReached = false
          nextStatus = 'blocked'
        }
      }

      const nextMeta: LclMeta = {
        ...meta,
        epoch: meta.epoch + 1,
        envEpoch,
        status: nextStatus,
      }
      // 权威进度落盘：外部驱动与父进程只认这一份，不认本地 status 自述。
      if (after.effectiveMeta.authoritative) {
        nextMeta.authoritative = {
          ...after.effectiveMeta.authoritative,
          completed: nextStatus === 'completed',
          blocked: nextStatus === 'blocked',
        }
      }
      if (nextStatus === 'completed') {
        nextMeta.completedAt = new Date().toISOString()
      } else {
        delete nextMeta.completedAt
      }
      if (input.kind === 'blocked' && nextStatus === 'blocked') {
        nextMeta.blockedReason = scrubInline(textBody).slice(0, 240)
      } else if (nextStatus === 'blocked') {
        // 已在 blocked 时写其它事件：保留原封锁理由，绝不用无关文本覆盖。
        const keptReason = after.effectiveMeta.blockedReason ?? meta.blockedReason
        if (keptReason) nextMeta.blockedReason = keptReason
        else delete nextMeta.blockedReason
      } else {
        delete nextMeta.blockedReason
      }
      await atomicWriteJson(this.metaFile, nextMeta)
      await this.rebuildStateLocked(nextMeta, events, options.activeWorkers, options.globalPatterns)

      return {
        event: ev,
        meta: nextMeta,
        duplicateFlag: false,
        flagCount: verifiedCount,
        goalReached,
        isRealProgress,
        ...(closeoutDeniedReason ? { closeoutDeniedReason } : {}),
        ...(blockedDeniedReason ? { blockedDeniedReason } : {}),
        envEpoch,
        status: nextStatus,
      }
    })
  }

  private async rebuildStateLocked(
    meta: LclMeta,
    events: LclEvent[],
    activeWorkers: ActiveWorkerView[] = [],
    globalPatterns: CrossPattern[] = [],
  ): Promise<void> {
    const compiled = compileSynapticMemory({
      meta,
      events,
      activeWorkers,
      globalPatterns,
      verdicts: this.readVerdictsSync(),
    })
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
          out.push({
            ...parsed,
            summary: sanitizePatternText(parsed.summary),
            fingerprints: parsed.fingerprints.filter((f) => typeof f === 'string' && f.trim().length >= 4),
          })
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
  // 写入前双重净化：脱敏 Flag/IP/凭据，并只保留技术同族指纹。
  const fingerprints = extractPatternFingerprints(
    `${pattern.challenge} ${pattern.summary} ${pattern.fingerprints.join(' ')}`,
  )
  const merged = [...new Set([...fingerprints, ...pattern.fingerprints.map((s) => s.toLowerCase())])]
    .filter((f) => f.length >= 4 && !/^\[REDACTED/.test(f) && !/^(?:\d{1,3}\.){3}\d{1,3}/.test(f))
    .slice(0, 12)
  const entry: CrossPattern = {
    id: `pat-${Date.now().toString(36)}`,
    challenge: scrubInline(pattern.challenge),
    fingerprints: merged,
    summary: sanitizePatternText(pattern.summary).slice(0, 240),
    ts: new Date().toISOString(),
  }
  await fs.appendFile(patternsFile, `${JSON.stringify(entry)}\n`, 'utf8')
}

// ---------------------------------------------------------------------------
// 唯一收口真值（Single Source of Truth）
// ---------------------------------------------------------------------------

/**
 * 战役收口判定的公开结果。插件内部（guard / lifecycle / UI）与外部驱动
 * （Bench / CI / 桌面端）必须共用这一个结构，禁止各自再写一套纪元与回执推导。
 */
export interface CampaignClosureResult {
  /** `.lcl/meta.json` 是否存在。 */
  exists: boolean
  /** 是否已由权威裁决收口（completed 或 blocked）。 */
  closed: boolean
  status: CampaignStatus
  envEpoch: number
  verifiedCount: number
  expectedCount?: number
  blockedReason?: string
}

function resolveLclRoot(rootOrWorkspace: string): string {
  const resolved = path.resolve(rootOrWorkspace)
  if (path.basename(resolved) === '.lcl') return resolved
  const nested = path.join(resolved, '.lcl')
  if (existsSync(path.join(nested, 'meta.json'))) return nested
  if (!existsSync(path.join(resolved, 'meta.json'))) return nested
  return resolved
}

/**
 * 判断战役是否已被权威裁决收口。
 *
 * 这是**唯一**实现：`reconcileWithVerdicts` 的纪元推进、纪元隔离、驳回重开、
 * 外部裁决优先等语义全部复用，外部驱动不得再复制一份。
 *
 * @param rootOrWorkspace 工作区根目录，或直接是 `.lcl` 目录。
 * @param opts.requireExternalAuthority 强制按 `external` 模式判定（本地自封的
 *   `completed` 与本地 verify 一律不算数）。外部裁判场景必须置为 true。
 */
export function evaluateCampaignClosure(
  rootOrWorkspace: string,
  opts: { requireExternalAuthority?: boolean } = {},
): CampaignClosureResult {
  const store = new LclStore(resolveLclRoot(rootOrWorkspace))
  const meta = store.readMetaSync()
  if (!meta) {
    return { exists: false, closed: false, status: 'active', envEpoch: DEFAULT_ENV_EPOCH, verifiedCount: 0 }
  }

  const effectiveInput: LclMeta = opts.requireExternalAuthority
    ? { ...meta, verificationMode: 'external' }
    : meta
  const reconciled = reconcileWithVerdicts(
    effectiveInput,
    store.readEventsSync(),
    store.readVerdictsSync(),
  )

  const status = reconciled.effectiveMeta.status
  const auth = reconciled.effectiveMeta.authoritative
  const expectedCount = auth?.expectedCount
  const blockedReason = reconciled.effectiveMeta.blockedReason
  return {
    exists: true,
    closed: status === 'completed' || status === 'blocked',
    status,
    envEpoch: reconciled.effectiveEnvEpoch,
    verifiedCount: auth?.verifiedCount ?? 0,
    ...(typeof expectedCount === 'number' ? { expectedCount } : {}),
    ...(typeof blockedReason === 'string' ? { blockedReason } : {}),
  }
}
