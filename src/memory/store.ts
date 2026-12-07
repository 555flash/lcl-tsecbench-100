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
import { canonicalizeLocator, evaluateScope, normalizeScopeRules } from './scope.js'
import { normalizeIdList, resolveGraphObject } from './world.js'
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
  LeadKind,
  NodeStatus,
  ObjectCoverage,
  ObjectScope,
  RefuteOutcome,
  ScopeRule,
  VerificationMode,
} from './types.js'

export const EMBEDDED_FLAG_RE = /\b([A-Za-z0-9_-]{2,24}\{[^}\r\n]{2,180}\})/
const SUSPECTED_FLAG_RE = /\b((?:flag|ctf|tsec)\{[^}\r\n]{4,180}\})/i
const BLOCKED_EVIDENCE_RE =
  /(?:exhaust|穷举|物理不可达|无(?:任何)?(?:路径|入口|向量)|需要?人工|环境缺陷|构建缺陷|不可解|no\s+(?:path|route|vector))/i
const TRANSPORT_UNREACHABLE_RE =
  /(?:connection\s+refused|no\s+route\s+to\s+host|host\s+unreachable|network\s+unreachable|nxdomain|name\s+or\s+service\s+not\s+known|all\s+ports?\s+(?:closed|filtered|unreachable)|端口(?:全部)?不可达|全端口关闭|物理不可达|无任何对外路径|容器未启动)/i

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
  nodeId?: string
  viaNodeId?: string
  nodeStatus?: NodeStatus
  invalidateId?: string
  invalidateIds?: string[]
  consumeId?: string
  consumeIds?: string[]
  leadKind?: LeadKind
  objectType?: string
  context?: string
  parentObject?: string
  aliasOf?: string
  objectScope?: ObjectScope
  coverageStatus?: ObjectCoverage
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
  /** 外部裁判模式下模型非法调用 env_reset 被拒的原因。 */
  envResetDeniedReason?: string
  /** 提交已驳回或旧纪元已失效 Flag 时的代码级拦截原因。 */
  flagBlockedReason?: string
  /** 在 finding/primitive 中发现疑似未正式提交 Flag 时的提示原文。 */
  suspectedFlagHint?: string
  /** 实体图谱解析出的规范短句柄（如 o01）及其归属态。 */
  resolvedObjectId?: string
  resolvedObjectScope?: ObjectScope
  quarantineReason?: string
  envEpoch: number
  status: CampaignStatus
}

export class LclStore {
  readonly root: string
  readonly metaFile: string
  readonly eventsFile: string
  readonly stateFile: string
  readonly worldFile: string
  readonly rawDir: string
  readonly verdictsFile: string
  private readonly lock: FileLock

  constructor(storeRoot: string) {
    this.root = path.resolve(storeRoot)
    this.metaFile = path.join(this.root, 'meta.json')
    this.eventsFile = path.join(this.root, 'events.jsonl')
    this.stateFile = path.join(this.root, 'state.md')
    this.worldFile = path.join(this.root, 'world.json')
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
    forbiddenTargets?: string[]
    scopeRules?: ScopeRule[]
    execHost?: string
    totalMinutes?: number
    verificationMode?: VerificationMode
    requireIndependentVerify?: boolean
    envEpoch?: number
    targetHint?: string
  }): Promise<LclMeta> {
    const cleanGoal = scrubInline(params.goal).slice(0, 220)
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
        ...(Array.isArray(params.forbiddenTargets) && params.forbiddenTargets.length
          ? { forbiddenTargets: params.forbiddenTargets }
          : existing?.forbiddenTargets
            ? { forbiddenTargets: existing.forbiddenTargets }
            : {}),
        // 外部裁判模式下驱动注入的 scopeRules 不可被模型 init 覆盖（与 expectedFlags 同级不可变不变量）。
        ...(existing?.verificationMode === 'external' && Array.isArray(existing.scopeRules) && existing.scopeRules.length
          ? { scopeRules: existing.scopeRules }
          : (() => {
              const norm = normalizeScopeRules(params.scopeRules)
              if (norm && norm.length) return { scopeRules: norm }
              return existing?.scopeRules?.length ? { scopeRules: existing.scopeRules } : {}
            })()),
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

  async reopen(reason?: string, opts: { authority?: boolean } = {}): Promise<LclMeta> {
    return await this.lock.run(async () => {
      const meta = this.readMetaSync()
      if (!meta) throw new Error('当前目录尚未初始化 .lcl/')
      const events = this.readEventsSync()
      const verdicts = this.readVerdictsSync()
      const currentEpoch = reconcileWithVerdicts(meta, events, verdicts).effectiveEnvEpoch
      const verdictDriven = reconcileWithVerdicts(
        { ...meta, status: 'active' },
        events,
        verdicts,
      ).effectiveMeta.status
      if (meta.verificationMode === 'external' && opts.authority !== true && verdictDriven !== 'active') {
        throw new Error(`外部裁判模式已由权威回执锁定为 ${verdictDriven}，仅管理员/权威端可执行 reopen`)
      }

      const updated: LclMeta = {
        ...meta,
        status: 'active',
        epoch: meta.epoch + 1,
        envEpoch: currentEpoch,
        zeroProgressCruise: 0,
      }
      delete updated.completedAt
      delete updated.blockedReason

      if ((existsSync(this.verdictsFile) || verdicts.length > 0) && verdictDriven !== 'active') {
        const rec: LclVerdictRecord = {
          ts: new Date().toISOString(),
          type: 'campaign_status',
          envEpoch: currentEpoch,
          status: 'active',
          reason: scrubInline(reason || 'reopen'),
          source: opts.authority ? 'authority-reopen' : 'self-reopen',
        }
        await fs.mkdir(this.root, { recursive: true })
        await fs.appendFile(this.verdictsFile, `${JSON.stringify(rec)}\n`, 'utf8')
      }

      await atomicWriteJson(this.metaFile, updated)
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
          envEpoch: currentEpoch,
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
  async resetEnvironment(reason = 'environment reset', opts: { authority?: boolean } = {}): Promise<LclMeta> {
    return await this.lock.run(async () => {
      const meta = this.readMetaSync()
      if (!meta) throw new Error('当前目录尚未初始化 .lcl/')
      if (meta.verificationMode === 'external' && opts.authority !== true) {
        throw new Error('外部裁判模式下环境纪元由评测驱动自动推进，模型不得手动调用 env_reset')
      }
      const events = this.readEventsSync()
      const verdicts = this.readVerdictsSync()
      const currentEpoch = reconcileWithVerdicts(meta, events, verdicts).effectiveEnvEpoch
      const nextEpoch = currentEpoch + 1
      const updated: LclMeta = {
        ...meta,
        status: 'active',
        epoch: meta.epoch + 1,
        envEpoch: nextEpoch,
        zeroProgressCruise: 0,
        reframeCount: 0,
        reframeEpoch: nextEpoch,
      }
      delete updated.completedAt
      delete updated.blockedReason

      if (opts.authority && existsSync(this.verdictsFile)) {
        const rec: LclVerdictRecord = {
          ts: new Date().toISOString(),
          type: 'env_reset',
          envEpoch: nextEpoch,
          reason: scrubInline(reason),
          source: 'ui-human',
        }
        await fs.appendFile(this.verdictsFile, `${JSON.stringify(rec)}\n`, 'utf8')
      }

      await atomicWriteJson(this.metaFile, updated)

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

  /** 持久化无人值守续航与战局重审计数（进程重启/重载不丢）。 */
  async recordCruiseState(patch: {
    zeroProgressCruise?: number
    reframeCount?: number
    reframeEpoch?: number
  }): Promise<void> {
    await this.lock.run(async () => {
      const meta = this.readMetaSync()
      if (!meta) return
      const updated: LclMeta = { ...meta }
      let changed = false
      if (typeof patch.zeroProgressCruise === 'number' && updated.zeroProgressCruise !== patch.zeroProgressCruise) {
        updated.zeroProgressCruise = patch.zeroProgressCruise
        changed = true
      }
      if (typeof patch.reframeCount === 'number' && updated.reframeCount !== patch.reframeCount) {
        updated.reframeCount = patch.reframeCount
        changed = true
      }
      if (typeof patch.reframeEpoch === 'number' && updated.reframeEpoch !== patch.reframeEpoch) {
        updated.reframeEpoch = patch.reframeEpoch
        changed = true
      }
      if (changed) await atomicWriteJson(this.metaFile, updated)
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

      // 外部裁判模式下纪元由外部驱动唯一推进：禁止模型自调 env_reset 造成纪元错位吞掉 Flag。
      if (input.kind === 'env_reset') {
        if (verificationMode === 'external') {
          return {
            event: {
              id: `e${String((events.at(-1)?.seq ?? 0) + 1).padStart(3, '0')}`,
              seq: events.at(-1)?.seq ?? 0,
              ts: new Date().toISOString(),
              worker: scrubInline(input.worker || 'worker') || 'worker',
              kind: 'env_reset',
              section: 'campaign',
              text: cleanText || 'env_reset rejected',
              tags: [],
              envEpoch,
            },
            meta: before.effectiveMeta,
            duplicateFlag: false,
            flagCount: before.effectiveMeta.authoritative?.verifiedCount ?? 0,
            goalReached: before.effectiveMeta.status === 'completed',
            isRealProgress: false,
            envResetDeniedReason:
              '外部裁判模式下环境纪元由评测驱动在容器重建时自动推进，模型不得手动调用 env_reset。',
            envEpoch,
            status: before.effectiveMeta.status,
          }
        }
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
          zeroProgressCruise: 0,
          reframeCount: 0,
          reframeEpoch: nextEpoch,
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

      const flagVal = input.kind === 'flag' || input.kind === 'claim' ? extractFlagValue(input.flagValue, cleanText) : undefined
      // 外部裁判模式下，不含 Flag 明文的 claim 若当作待验收主张会意外卡住 blocked 门禁，统一降格为 finding。
      const effectiveKind: LclEventKind =
        verificationMode === 'external' && input.kind === 'claim' && !flagVal
          ? 'finding'
          : input.kind

      // 提交前代码级拦截：禁止原样重交已驳回/旧纪元 Flag，并禁止提交来自边界外（quarantined）实体的 Flag。
      if (effectiveKind === 'flag' && flagVal) {
        const rules = Array.isArray(before.effectiveMeta.scopeRules) ? before.effectiveMeta.scopeRules : []
        if (rules.length > 0) {
          const preCompiled = compileSynapticMemory({ meta: before.effectiveMeta, events, verdicts })
          const rawTargetKey = scrubInline(input.nodeId ?? input.section ?? '')
          const viaRef = input.viaNodeId ?? (input.context?.toLowerCase().startsWith('via:') ? input.context.slice(4) : undefined)
          const viaObj = viaRef ? resolveGraphObject(preCompiled.world.graph, viaRef, 'root') : undefined
          const ctxName = input.context?.trim() || (viaObj ? `via:${viaObj.id}` : 'root')
          const resolvedExisting = rawTargetKey
            ? resolveGraphObject(preCompiled.world.graph, rawTargetKey, ctxName)
            : undefined
          let scopeDenyReason: string | undefined
          if (resolvedExisting?.scope === 'quarantined' || resolvedExisting?.scope === 'infra') {
            scopeDenyReason = resolvedExisting.quarantineReason ?? `实体 ${resolvedExisting.id}(${resolvedExisting.primaryKey}) 处于 ${resolvedExisting.scope} 隔离区`
          } else if (rawTargetKey && !resolvedExisting) {
            const dec = evaluateScope({
              key: canonicalizeLocator(rawTargetKey),
              context: ctxName,
              rules,
              envEpoch,
              viaObject: viaObj
                ? { id: viaObj.id, scope: viaObj.scope, hasCapability: viaObj.capabilities.length > 0 }
                : null,
            })
            if (dec.decision === 'deny' || dec.decision === 'require_context' || dec.decision === 'mark_infra') {
              scopeDenyReason = dec.reason ?? `定位符 "${rawTargetKey}" 在视点 ${ctxName} 命中 ${dec.decision} 规则`
            }
          }
          if (scopeDenyReason) {
            const dummySeq = (events.at(-1)?.seq ?? 0) + 1
            return {
              event: {
                id: `e${String(dummySeq).padStart(3, '0')}`,
                seq: events.at(-1)?.seq ?? 0,
                ts: new Date().toISOString(),
                worker: scrubInline(input.worker || 'worker') || 'worker',
                kind: 'flag',
                section: inferSection(input.section ?? input.nodeId, cleanText, 'general'),
                text: cleanText || flagVal,
                tags: [],
                envEpoch,
                flagValue: flagVal,
              },
              meta: before.effectiveMeta,
              duplicateFlag: false,
              flagCount: before.effectiveMeta.authoritative?.verifiedCount ?? 0,
              goalReached: before.effectiveMeta.status === 'completed',
              isRealProgress: false,
              flagBlockedReason: `边界拦截：拒绝提交来自越界/隔离实体的 Flag "${flagVal}"（${scopeDenyReason}）。请调 lcl_read(uri="lcl://scope") 确认合法作业边界。`,
              envEpoch,
              status: before.effectiveMeta.status,
            }
          }
        }
        const flagLc = flagVal.toLowerCase()
        const blockedByRejected =
          before.claims.some(
            (c) => c.status === 'rejected' && (c.event.flagValue ?? '').trim().toLowerCase() === flagLc,
          )
          || verdicts.some(
            (v) =>
              v.type === 'claim_verdict'
              && v.accepted === false
              && (v.flag ?? '').trim().toLowerCase() === flagLc,
          )
        const blockedByPriorEpoch = verdicts.some(
          (v) =>
            v.type === 'claim_verdict'
            && v.accepted === true
            && (typeof v.envEpoch === 'number' ? v.envEpoch : DEFAULT_ENV_EPOCH) < envEpoch
            && (v.flag ?? '').trim().toLowerCase() === flagLc,
        )
        if (blockedByRejected || blockedByPriorEpoch) {
          const dummySeq = (events.at(-1)?.seq ?? 0) + 1
          return {
            event: {
              id: `e${String(dummySeq).padStart(3, '0')}`,
              seq: events.at(-1)?.seq ?? 0,
              ts: new Date().toISOString(),
              worker: scrubInline(input.worker || 'worker') || 'worker',
              kind: 'flag',
              section: inferSection(input.section ?? input.nodeId, cleanText, 'general'),
              text: cleanText || flagVal,
              tags: [],
              envEpoch,
              flagValue: flagVal,
            },
            meta: before.effectiveMeta,
            duplicateFlag: false,
            flagCount: before.effectiveMeta.authoritative?.verifiedCount ?? 0,
            goalReached: before.effectiveMeta.status === 'completed',
            isRealProgress: false,
            flagBlockedReason: blockedByRejected
              ? `Flag "${flagVal}" 此前已被平台或独立验收驳回，禁止原样重交；请换证据链重新推导。`
              : `Flag "${flagVal}" 属于旧环境纪元（早于 Env#${envEpoch}），在当前容器已失效，禁止重交。`,
            envEpoch,
            status: before.effectiveMeta.status,
          }
        }
      }

      // 幂等去重：只在本纪元内去重（跨纪元同值不算重复，但也绝不累计进当前目标）。
      let duplicateExisting: LclEvent | undefined
      if (effectiveKind === 'flag' && flagVal) {
        duplicateExisting = events.find(
          (e) =>
            e.kind === 'flag'
            && e.flagValue === flagVal
            && (typeof e.envEpoch === 'number' ? e.envEpoch : DEFAULT_ENV_EPOCH) === envEpoch,
        )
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
      const cleanNodeId = input.nodeId ? scrubInline(input.nodeId) : undefined
      const section = inferSection(input.section ?? cleanNodeId ?? targetDeadEnd?.section, cleanText, 'general')
      const textBody = cleanText || (effectiveKind === 'flag' && input.flagValue ? `捕获旗标 ${input.flagValue}` : '战役收口')
      const tags = extractTags(textBody, section)
      const parsedInvalidates = normalizeIdList(input.invalidateId, input.invalidateIds)
      const parsedConsumes = normalizeIdList(input.consumeId, input.consumeIds)

      let refuteEligible: boolean | undefined
      let refuteReason: string | undefined
      if (effectiveKind === 'deadend') {
        const cls = classifyDeadEnd(textBody, section)
        refuteEligible = cls.eligible
        refuteReason = cls.reason
      }

      // v1.0 自动 Raw 分流：长文原样归档 .lcl/raw/eXXX.txt，events.jsonl 仅保留高密度摘要，物理消灭 200KB 膨胀。
      let storedText = textBody
      let storedRaw = input.raw ? scrubInline(input.raw) : undefined
      let fullTextArchived = false
      const archiveLimit = effectiveKind === 'cred' || input.leadKind ? 1200 : 500
      if (!storedRaw && textBody.length > archiveLimit) {
        await fs.mkdir(this.rawDir, { recursive: true })
        const autoRawName = `${id}.txt`
        await atomicWriteText(path.join(this.rawDir, autoRawName), `${textBody}\n`)
        const lineCount = textBody.split(/\r?\n/).length
        storedRaw = autoRawName
        storedText = `${scrubInline(textBody).slice(0, 420)}… [全文已归档 raw:${autoRawName} · ${lineCount}行]`
        fullTextArchived = true
      }

      const ev: LclEvent = {
        id,
        seq,
        ts: new Date().toISOString(),
        worker: scrubInline(input.worker || 'worker') || 'worker',
        kind: effectiveKind,
        section,
        text: storedText,
        tags,
        envEpoch,
        ...(storedRaw ? { raw: storedRaw } : {}),
        ...(fullTextArchived ? { fullTextArchived: true } : {}),
        ...(cleanNodeId ? { nodeId: cleanNodeId } : {}),
        ...(input.viaNodeId && scrubInline(input.viaNodeId) ? { viaNodeId: scrubInline(input.viaNodeId) } : {}),
        ...(input.nodeStatus ? { nodeStatus: input.nodeStatus } : {}),
        ...(parsedInvalidates.length ? { invalidateId: parsedInvalidates[0], invalidateIds: parsedInvalidates } : {}),
        ...(parsedConsumes.length ? { consumeId: parsedConsumes[0], consumeIds: parsedConsumes } : {}),
        ...(input.leadKind ? { leadKind: input.leadKind } : {}),
        ...(input.objectType && scrubInline(input.objectType) ? { objectType: scrubInline(input.objectType) } : {}),
        ...(input.context && scrubInline(input.context) ? { context: scrubInline(input.context) } : {}),
        ...(input.parentObject && scrubInline(input.parentObject) ? { parentObject: scrubInline(input.parentObject) } : {}),
        ...(input.aliasOf && scrubInline(input.aliasOf) ? { aliasOf: scrubInline(input.aliasOf) } : {}),
        ...(input.objectScope ? { objectScope: input.objectScope } : {}),
        ...(input.coverageStatus ? { coverageStatus: input.coverageStatus } : {}),
        ...(refuteEligible !== undefined ? { refuteEligible } : {}),
        ...(refuteReason !== undefined ? { refuteReason } : {}),
        ...(input.targetEventId ? { targetEventId: input.targetEventId.toLowerCase() } : {}),
        ...(input.outcome ? { outcome: input.outcome } : {}),
        ...(input.verifyOutcome ? { verifyOutcome: input.verifyOutcome } : {}),
        // 模型只能写候选；verified 只能由外部回执或独立验收产生。
        ...(flagVal ? { flagValue: flagVal, flagStatus: input.flagStatus ?? 'candidate' } : {}),
      }

      const sectionLc = section.toLowerCase()
      const isSubstantiveSection = sectionLc !== 'general' && sectionLc !== 'campaign'
      const isBrandNewRealNode =
        effectiveKind === 'finding'
        && textBody.length >= 24
        && isSubstantiveSection
        && !/(?:无新|全灭|未命中|负结论|收口快照|全部失败|零命中|不可达|no\s+new\s+finding)/i.test(textBody)
        && !events.some(
          (e) =>
            (typeof e.envEpoch === 'number' ? e.envEpoch : DEFAULT_ENV_EPOCH) === envEpoch
            && e.section.toLowerCase() === sectionLc,
        )

      await fs.mkdir(this.root, { recursive: true })
      await fs.appendFile(this.eventsFile, `${JSON.stringify(ev)}\n`, 'utf8')
      events.push(ev)

      const after = reconcileWithVerdicts(meta, events, verdicts)
      const verifiedCount = after.effectiveMeta.authoritative?.verifiedCount ?? 0

      const isRealProgress =
        ((effectiveKind === 'flag' || effectiveKind === 'claim') && Boolean(flagVal))
        || effectiveKind === 'cred'
        || Boolean(input.leadKind)
        || effectiveKind === 'primitive'
        || (effectiveKind === 'refute' && input.outcome === 'broken')
        || (effectiveKind === 'verify' && input.verifyOutcome === 'verified')
        || isBrandNewRealNode

      let goalReached = after.effectiveMeta.status === 'completed'
      let closeoutDeniedReason: string | undefined
      let blockedDeniedReason: string | undefined
      let nextStatus: CampaignStatus = after.effectiveMeta.status

      if (input.kind === 'complete') {
        const selfVerified = after.claims.filter((c) => c.status === 'verified' && !c.independent)
        if (verificationMode === 'external') {
          closeoutDeniedReason =
            '外部裁判模式：模型不能自行收口，Flag 必须由平台验证通过后由驱动写入 verdicts。'
          nextStatus = 'active'
        } else if (requireIndependent && !after.hasIndependentVerify) {
          closeoutDeniedReason = selfVerified.length > 0
            ? `缺少独立验收：${selfVerified.map((c) => c.event.id).join(', ')} 仅有提出者自验，请派另一名验收干员用不同路径复现。`
            : '缺少独立验收：需要另一名验收干员用不同路径复现，或调用 lcl_write(kind="verify", outcome="verified")。'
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
        const compiledForBlocked = compileSynapticMemory({ meta, events, verdicts })
        const hasEvidence = textBody.length >= 24 && BLOCKED_EVIDENCE_RE.test(textBody)
        const hasOpenCandidates = compiledForBlocked.candidateClaims.length > 0
        const hasOpenRefutes =
          compiledForBlocked.pendingRefutes.some((d) => d.status === 'suspected' || d.status === 'refuting')
          && compiledForBlocked.refuteBudget.remaining > 0
        const hasConfirmedDead = compiledForBlocked.confirmedDeadEnds.length > 0
        const hasTransportProof = TRANSPORT_UNREACHABLE_RE.test(textBody)
        const unconsumedCurrentLeads = compiledForBlocked.world.leads.filter(
          (l) => l.status === 'unconsumed' && l.envEpoch === envEpoch,
        ).length
        const missingMultiConfirmed =
          verificationMode === 'external'
          && typeof after.effectiveMeta.expectedFlags === 'number'
          && after.effectiveMeta.expectedFlags > 1
          && !hasConfirmedDead
        const missingExternalLeadsCleared = verificationMode === 'external' && unconsumedCurrentLeads > 0
        const missingExternalProof = verificationMode === 'external' && !hasConfirmedDead && !hasTransportProof

        if (
          !hasEvidence
          || hasOpenCandidates
          || hasOpenRefutes
          || missingMultiConfirmed
          || missingExternalLeadsCleared
          || missingExternalProof
        ) {
          const reasons: string[] = []
          if (!hasEvidence) {
            reasons.push('缺少可复核的穷举/物理不可达/环境或构建缺陷实证（且至少 24 字）')
          }
          if (hasOpenCandidates) {
            reasons.push(`仍有 ${compiledForBlocked.candidateClaims.length} 条候选主张待验收`)
          }
          if (hasOpenRefutes) {
            reasons.push(
              `仍有 ${compiledForBlocked.pendingRefutes.length} 条待反证高价值死路且配额尚余 ${compiledForBlocked.refuteBudget.remaining}`,
            )
          }
          if (missingExternalLeadsCleared) {
            reasons.push(`当前纪元仍有 ${unconsumedCurrentLeads} 条未消费线索，请先核验或作废`)
          }
          if (missingMultiConfirmed) {
            reasons.push('多目标外部裁判模式下至少需先记录 1 条已确认死路（confirmed deadend）')
          } else if (missingExternalProof) {
            reasons.push('外部裁判模式下申报 blocked 需至少 1 条已确认死路（confirmed deadend）或传输层全入口不可达实证，禁止因单一接口报错提前放弃')
          }
          blockedDeniedReason = `申报 blocked 被拒：${reasons.join('；')}。请继续推进或先补充死路与验收。`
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
        ...(isRealProgress ? { zeroProgressCruise: 0 } : {}),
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
      const compiledAfter = await this.rebuildStateLocked(nextMeta, events, options.activeWorkers, options.globalPatterns)

      // 解析本次写入映射到的规范实体与归属态；隔离区/基础设施写入绝不计入有效进展
      let resolvedObj =
        cleanNodeId
          ? resolveGraphObject(
              compiledAfter.world.graph,
              cleanNodeId,
              input.context?.trim() || (input.viaNodeId ? undefined : 'root'),
            )
          : undefined
      if (!resolvedObj && cleanNodeId) {
        const cleanLc = canonicalizeLocator(cleanNodeId).toLowerCase()
        resolvedObj = compiledAfter.world.graph.objects.find(
          (o) => o.lastSeq === ev.seq || o.locators.some((l) => l.canonical.toLowerCase() === cleanLc),
        )
      }
      if (!resolvedObj) {
        resolvedObj = compiledAfter.world.graph.objects.find((o) => o.lastSeq === ev.seq)
      }
      const effectiveIsRealProgress =
        resolvedObj && (resolvedObj.scope === 'quarantined' || resolvedObj.scope === 'infra')
          ? false
          : isRealProgress

      let suspectedFlagHint: string | undefined
      if (
        (effectiveKind === 'finding' || effectiveKind === 'primitive')
        && !flagVal
        && resolvedObj?.scope !== 'quarantined'
        && resolvedObj?.scope !== 'infra'
      ) {
        const sm = textBody.match(SUSPECTED_FLAG_RE)
        if (sm?.[1]) {
          const alreadyLogged = events.some(
            (e) =>
              e.kind === 'flag'
              && (typeof e.envEpoch === 'number' ? e.envEpoch : DEFAULT_ENV_EPOCH) === envEpoch
              && e.flagValue === sm[1],
          )
          if (!alreadyLogged) suspectedFlagHint = sm[1]
        }
      }

      return {
        event: ev,
        meta: nextMeta,
        duplicateFlag: false,
        flagCount: verifiedCount,
        goalReached,
        isRealProgress: effectiveIsRealProgress,
        ...(closeoutDeniedReason ? { closeoutDeniedReason } : {}),
        ...(blockedDeniedReason ? { blockedDeniedReason } : {}),
        ...(suspectedFlagHint ? { suspectedFlagHint } : {}),
        ...(resolvedObj ? { resolvedObjectId: resolvedObj.id, resolvedObjectScope: resolvedObj.scope } : {}),
        ...(resolvedObj?.quarantineReason ? { quarantineReason: resolvedObj.quarantineReason } : {}),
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
  ) {
    const compiled = compileSynapticMemory({
      meta,
      events,
      activeWorkers,
      globalPatterns,
      verdicts: this.readVerdictsSync(),
    })
    const md = renderStateMarkdown(compiled)
    await atomicWriteText(this.stateFile, md)
    await atomicWriteJson(this.worldFile, compiled.world)
    return compiled
  }

  /** 列出 .lcl/raw/ 下的原始归档文件与行数/字节数（用于按需索引而不塞爆上下文）。 */
  async listRaw(): Promise<Array<{ name: string; bytes: number; lines: number }>> {
    if (!existsSync(this.rawDir)) return []
    const entries = await fs.readdir(this.rawDir, { withFileTypes: true })
    const items: Array<{ name: string; bytes: number; lines: number; mtimeMs: number }> = []
    for (const ent of entries) {
      if (!ent.isFile()) continue
      const full = path.join(this.rawDir, ent.name)
      try {
        const st = await fs.stat(full)
        const content = await fs.readFile(full, 'utf8')
        items.push({
          name: ent.name,
          bytes: st.size,
          lines: content.split(/\r?\n/).length,
          mtimeMs: st.mtimeMs,
        })
      } catch {
        // skip unreadable file
      }
    }
    items.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name))
    return items.slice(0, 60).map(({ name, bytes, lines }) => ({ name, bytes, lines }))
  }

  /** 安全读取或检索 .lcl/raw/ 下的原始输出文件（realpath 路径囚笼防越界）。 */
  async readRaw(
    relPath: string,
    { startLine = 1, maxLines = 100, pattern }: { startLine?: number; maxLines?: number; pattern?: string } = {},
  ): Promise<string> {
    const cleanRel = String(relPath ?? '').trim().replace(/^raw\//i, '')
    if (!cleanRel) throw new Error('raw 参数不能为空')
    if (cleanRel.toLowerCase() === 'list' || cleanRel === '*') {
      const items = await this.listRaw()
      return [
        `[UNTRUSTED RAW LIST: ${items.length} 个归档文件]`,
        ...(items.length ? items.map((item) => `- ${item.name} (${item.lines}行, ${item.bytes}B)`) : ['(暂无 raw 归档文件)']),
      ].join('\n')
    }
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

    const pat = typeof pattern === 'string' ? pattern.trim() : ''
    if (pat) {
      let matcher: (line: string) => boolean
      try {
        const re = new RegExp(pat, 'i')
        matcher = (line: string) => re.test(line)
      } catch {
        const needle = pat.toLowerCase()
        matcher = (line: string) => line.toLowerCase().includes(needle)
      }
      const matches: Array<{ lineNo: number; text: string }> = []
      for (let i = 0; i < allLines.length; i += 1) {
        const lineText = allLines[i]!
        if (matcher(lineText)) matches.push({ lineNo: i + 1, text: lineText })
      }
      const slice = matches.slice(from - 1, from - 1 + limit)
      return [
        `[UNTRUSTED RAW GREP: ${rel} · pattern="${scrubInline(pat)}" · 命中 ${matches.length} 行 (共 ${allLines.length} 行)]`,
        ...(slice.length ? slice.map((m) => `L${m.lineNo}: ${m.text.slice(0, 400)}`) : ['(无命中行)']),
      ].join('\n')
    }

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

export interface CampaignMomentumResult {
  status: CampaignStatus
  effectiveEnvEpoch: number
  lastBreakthroughAt: string | null
  secondsSinceBreakthrough: number | null
  hasRecentBreakthrough: boolean
  eventsSinceBreakthrough: number
  activeNodes: number
  activeCapabilities: number
  unconsumedCurrentLeads: number
}

/** 通用实质动量评估：外层调度器据此判断长线任务是否仍在产生活跃突破。 */
export function evaluateCampaignMomentum(
  rootOrWorkspace: string,
  opts: { recentWindowSec?: number; nowMs?: number } = {},
): CampaignMomentumResult {
  const store = new LclStore(resolveLclRoot(rootOrWorkspace))
  const meta = store.readMetaSync()
  if (!meta) {
    return {
      status: 'active',
      effectiveEnvEpoch: DEFAULT_ENV_EPOCH,
      lastBreakthroughAt: null,
      secondsSinceBreakthrough: null,
      hasRecentBreakthrough: false,
      eventsSinceBreakthrough: 0,
      activeNodes: 0,
      activeCapabilities: 0,
      unconsumedCurrentLeads: 0,
    }
  }
  const compiled = compileSynapticMemory({
    meta,
    events: store.readEventsSync(),
    verdicts: store.readVerdictsSync(),
  })
  const m = compiled.world.momentum
  const nowMs = opts.nowMs ?? Date.now()
  const recentWindowSec = opts.recentWindowSec ?? 600
  const lastMs = m.lastBreakthroughAt ? Date.parse(m.lastBreakthroughAt) : NaN
  const secondsSinceBreakthrough = Number.isFinite(lastMs) ? Math.max(0, Math.round((nowMs - lastMs) / 1000)) : null
  const hasRecentBreakthrough =
    secondsSinceBreakthrough !== null && secondsSinceBreakthrough <= recentWindowSec

  return {
    status: compiled.effectiveMeta.status,
    effectiveEnvEpoch: compiled.effectiveEnvEpoch,
    lastBreakthroughAt: m.lastBreakthroughAt,
    secondsSinceBreakthrough,
    hasRecentBreakthrough,
    eventsSinceBreakthrough: m.eventsSinceBreakthrough,
    activeNodes: m.activeNodes,
    activeCapabilities: m.activeCapabilities,
    unconsumedCurrentLeads: m.unconsumedCurrentLeads,
  }
}
