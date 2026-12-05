/**
 * src/runtime/lifecycle.ts — 3 态物理执行生命周期（RUNNING → CONCLUDING → STOPPED）+ 无人值守目标续航 + 压缩无缝恢复。
 *
 * 零认知状态机：不干预模型思考顺序，只用确定性代码守住 4 条物理边界：
 *   1. 进度感知时间盒：到期先检查近期产出（有新进展自动续 1 轮），否则切 CONCLUDING 只读收口态（25s）强制落盘后再停；
 *   2. 停滞升档：连续 stallSteps 步无写入自动升档 high，2×stallSteps 仍无进展切 CONCLUDING 释放槽位；
 *   3. 达标秒级 HardStop：Flag 达标或 complete 立即中止同题全部在跑干员（含 Refuter）；
 *   4. 无人值守目标续航：目标未达成前拦截 Commander 早停（onTurnStopping），驱动持续推进 + 待反证死路扇出 + 压缩无损恢复。
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { LclStore, loadCrossPatterns } from '../memory/store.js'
import { clip, compileSynapticMemory, inferSection, reconcileWithVerdicts, renderBoard, scrubInline } from '../memory/synapse.js'
import type { ActiveWorkerView, LclConfig, WorkerLifecycleState } from '../memory/types.js'
import { abortChildAgent, contextPercentCompat, delegationDepthOf, injectCompat, steerCompat } from './dsh-adapter.js'
import { applyEffortAsync, applyEffortSync, classifyWorkerRole } from './effort.js'
import { extractTargetDeadEndId } from './refuter.js'
import { canonicalRoot, isStrictLclAgent, type LclSessionRegistry } from './registry.js'

interface WorkerTrack extends ActiveWorkerView {
  parentSessionId?: string
  storeRoot?: string | null
  lastWriteAt: number
  extensions: number
  escalated: boolean
}

interface PendingDispatch {
  parentSessionId: string
  name?: string
  description?: string
  prompt?: string
  at: number
}

interface WorkerTimers {
  hard?: NodeJS.Timeout
  grace?: NodeJS.Timeout
}

export class CompactionRecoveryTracker {
  private readonly pending = new Set<string>()
  private readonly lastPct = new Map<string, number>()

  onEvent(sessionId: string | undefined, event: any): void {
    if (!sessionId || !event) return
    if (event.type === 'compaction/end' || event.type === 'compaction/summary') {
      this.pending.add(sessionId)
    }
  }

  observePressure(sessionId: string | undefined, pct: number | null): void {
    if (!sessionId || pct === null) return
    const prev = this.lastPct.get(sessionId)
    this.lastPct.set(sessionId, pct)
    if (typeof prev === 'number' && prev >= 65 && pct <= prev - 35) {
      this.pending.add(sessionId)
    }
  }

  consume(sessionId: string | undefined): boolean {
    if (!sessionId || !this.pending.has(sessionId)) return false
    this.pending.delete(sessionId)
    return true
  }

  clear(sessionId: string | undefined): void {
    if (!sessionId) return
    this.pending.delete(sessionId)
    this.lastPct.delete(sessionId)
  }
}

export class LclLifecycleEngine {
  private readonly ctx: any
  private readonly registry: LclSessionRegistry
  readonly config: LclConfig
  private readonly workers = new Map<string, WorkerTrack>()
  private readonly timers = new Map<string, WorkerTimers>()
  private readonly pendingDispatches = new Map<string, PendingDispatch[]>()
  private readonly closedRoots = new Set<string>()
  private readonly expandedSectionsByRoot = new Map<string, Set<string>>()
  private readonly zeroProgressCruiseByRoot = new Map<string, number>()
  private readonly reframesByRootEpoch = new Map<string, { epoch: number; count: number }>()
  private readonly stallNotesByRoot = new Map<string, string>()
  private readonly effortApplied = new Set<string>()
  readonly recovery = new CompactionRecoveryTracker()

  constructor({
    ctx,
    registry,
    config,
  }: {
    ctx: any
    registry: LclSessionRegistry
    config: LclConfig
  }) {
    this.ctx = ctx
    this.registry = registry
    this.config = config
  }

  dispose(): void {
    for (const id of [...this.timers.keys()]) this.clearTimers(id)
    this.workers.clear()
    this.pendingDispatches.clear()
  }

  private clearTimers(workerId: string): void {
    const t = this.timers.get(workerId)
    if (!t) return
    if (t.hard) clearTimeout(t.hard)
    if (t.grace) clearTimeout(t.grace)
    this.timers.delete(workerId)
  }

  private resolveRootAgent(agentOrId: any): any {
    const agents = this.ctx?.get?.('agents') ?? this.ctx?.root?.get?.('agents')
    const subagents = this.ctx?.get?.('subagents') ?? this.ctx?.root?.get?.('subagents')
    const agent = typeof agentOrId === 'string' ? agents?.get?.(agentOrId) : agentOrId
    if (agent && subagents && typeof subagents.rootOf === 'function') {
      try {
        const root = subagents.rootOf(agent)
        if (root) return root
      } catch {
        // fallback
      }
    }
    if (agent && delegationDepthOf(agent) === 0) return agent
    const sid = typeof agentOrId === 'string' ? agentOrId : agent?.session?.id
    const parentId = agent?.session?.header?.parentSession ?? (sid ? this.registry.parentBySession.get(sid) : undefined)
    if (parentId && agents?.get) return agents.get(parentId) ?? agent
    return agent
  }

  getActiveWorkers(storeRoot?: string | null): ActiveWorkerView[] {
    const canonical = storeRoot ? canonicalRoot(storeRoot) : null
    return [...this.workers.values()].filter(
      (w) => w.state !== 'stopped' && (!canonical || !w.storeRoot || canonicalRoot(w.storeRoot) === canonical),
    )
  }

  isWorkerConcluding(sessionId: string): boolean {
    return this.workers.get(sessionId)?.state === 'concluding'
  }

  getWorkerState(sessionId: string): WorkerLifecycleState | null {
    return this.workers.get(sessionId)?.state ?? null
  }

  isCampaignClosed(storeRoot?: string | null): boolean {
    if (!storeRoot) return false
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    const store = new LclStore(canonical)
    const meta = store.readMetaSync()
    if (!meta) return this.closedRoots.has(canonical)
    // 快路径：本地已是 active 且未被标记关闭、也没有外部回执时，无需重放全部事件。
    if (meta.status === 'active' && !this.closedRoots.has(canonical) && !existsSync(store.verdictsFile)) {
      return false
    }
    // 以「权威对账后的状态」为准：平台驳回后 status 会重新变回 active，必须自动解锁。
    const reconciled = reconcileWithVerdicts(meta, store.readEventsSync(), store.readVerdictsSync())
    const status = reconciled.effectiveMeta.status
    if (status === 'active') {
      this.closedRoots.delete(canonical)
      return false
    }
    this.closedRoots.add(canonical)
    return true
  }

  markCampaignActive(storeRoot: string): void {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    this.closedRoots.delete(canonical)
    this.zeroProgressCruiseByRoot.set(canonical, 0)
  }

  markSectionExpanded(storeRoot: string, section: string): void {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    let set = this.expandedSectionsByRoot.get(canonical)
    if (!set) {
      set = new Set<string>()
      this.expandedSectionsByRoot.set(canonical, set)
    }
    set.add(section.toLowerCase())
  }

  markSectionCollapsed(storeRoot: string, section: string): void {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    this.expandedSectionsByRoot.get(canonical)?.delete(section.toLowerCase())
  }

  async abortWorker(workerId: string): Promise<boolean> {
    const track = this.workers.get(workerId)
    if (!track) return false
    track.state = 'stopped'
    const rootAgent = this.resolveRootAgent(track.parentSessionId ?? workerId)
    const ok = abortChildAgent(this.ctx, workerId, rootAgent)
    this.clearTimers(workerId)
    this.workers.delete(workerId)
    return ok || true
  }

  getExpandedSections(storeRoot: string): ReadonlySet<string> {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    return this.expandedSectionsByRoot.get(canonical) ?? new Set<string>()
  }

  noteEventWritten(storeRoot: string, workerName: string, isRealProgress = true): void {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    // v0.2：忙碌不再算进展。只有新 Flag / 凭据 / 原语 / 攻击面 / 反证成功 / 验收通过才重置巡航计数。
    if (isRealProgress) this.zeroProgressCruiseByRoot.set(canonical, 0)
    const now = Date.now()
    for (const w of this.workers.values()) {
      if (w.name === workerName && (!w.storeRoot || canonicalRoot(w.storeRoot) === canonical)) {
        w.writes += 1
        w.lastWriteAt = now
      }
    }
  }

  /** 秒级硬刹车：达标或 complete 后立即中止同题全部在跑子代理（含 Refuter）。 */
  async triggerHardStop(storeRoot: string, agent?: any): Promise<{ abortedWorkers: number }> {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    this.closedRoots.add(canonical)
    this.stallNotesByRoot.delete(canonical)

    const rootAgent = this.resolveRootAgent(agent)
    const childIds = new Set<string>()
    for (const w of this.getActiveWorkers(canonical)) childIds.add(w.id)

    const subagents = this.ctx?.get?.('subagents') ?? this.ctx?.root?.get?.('subagents')
    if (subagents && typeof subagents.listDescendants === 'function' && rootAgent?.id) {
      try {
        const descendants = await subagents.listDescendants(rootAgent.id)
        if (Array.isArray(descendants)) {
          for (const d of descendants) {
            if (d && d.kind !== 'diagnostic' && typeof d.id === 'string' && d.id) childIds.add(d.id)
          }
        }
      } catch {
        // ignore
      }
    }

    let abortedWorkers = 0
    for (const cid of childIds) {
      const track = this.workers.get(cid)
      if (track) track.state = 'stopped'
      const ok = abortChildAgent(this.ctx, cid, rootAgent)
      this.clearTimers(cid)
      this.workers.delete(cid)
      if (ok || track) abortedWorkers += 1
    }
    return { abortedWorkers }
  }

  /** 触发 Worker 进入 CONCLUDING 只读收口态：先禁执行强制落盘，宽限后再彻底中止。 */
  async enterConcluding(workerId: string, reason: string): Promise<boolean> {
    const track = this.workers.get(workerId)
    if (!track || track.state !== 'running') return false

    // Progress-aware extension: if worker produced evidence within last 60s, grant +90s once!
    const now = Date.now()
    if (reason === 'timebox' && track.extensions < 2 && track.writes > 0 && now - track.lastWriteAt <= 60_000) {
      track.extensions += 1
      this.scheduleHardTimer(track, 90_000)
      return false
    }

    track.state = 'concluding'
    const agents = this.ctx?.get?.('agents') ?? this.ctx?.root?.get?.('agents')
    const childAgent = agents?.get?.(workerId)
    if (childAgent) {
      await steerCompat(
        childAgent,
        `[LCL 只读收口态 · ${reason}] 你的执行类工具已锁定，剩余 ${Math.round(this.config.concludeGraceMs / 1000)} 秒。请立刻调用一次 lcl_write 把已验证发现、精确响应特征、已排除死路（deadend）或下一步线索无损落盘，然后立即结束。`,
        { sourceKind: 'lcl-concluding', summary: '时间盒只读收口' },
      )
    }

    const pair = this.timers.get(workerId) ?? {}
    if (pair.grace) clearTimeout(pair.grace)
    const grace = setTimeout(() => {
      const still = this.workers.get(workerId)
      if (still && still.state !== 'stopped') {
        still.state = 'stopped'
        const rootAgent = this.resolveRootAgent(still.parentSessionId ?? workerId)
        abortChildAgent(this.ctx, workerId, rootAgent)
        this.workers.delete(workerId)
      }
      this.clearTimers(workerId)
    }, Math.max(20, this.config.concludeGraceMs))
    grace.unref?.()
    this.timers.set(workerId, { ...pair, grace })
    return true
  }

  private scheduleHardTimer(track: WorkerTrack, timeoutMs: number): void {
    const pair = this.timers.get(track.id) ?? {}
    if (pair.hard) clearTimeout(pair.hard)
    const hard = setTimeout(() => {
      void this.enterConcluding(track.id, 'timebox')
    }, Math.max(20, timeoutMs))
    hard.unref?.()
    this.timers.set(track.id, { ...pair, hard })
  }

  private popPendingDispatch(parentSessionId?: string): PendingDispatch | undefined {
    if (!parentSessionId) return undefined
    const q = this.pendingDispatches.get(parentSessionId)
    if (!q || q.length === 0) return undefined
    const now = Date.now()
    while (q.length > 0 && now - q[0]!.at > 30_000) q.shift()
    return q.shift()
  }

  async onAgentCreated(info: any): Promise<void> {
    const agent = info?.agent
    if (!agent?.session || !this.config.enableEffortTiering) return
    const depth = delegationDepthOf(agent)
    if (depth === 0) {
      if (!isStrictLclAgent(this.ctx, agent) || this.effortApplied.has(agent.session.id)) return
      await applyEffortAsync(this.ctx, agent, 'commander', info?.signal)
      this.effortApplied.add(agent.session.id)
      return
    }
    const parentId = agent.session?.header?.parentSession
    const peek = parentId ? this.pendingDispatches.get(parentId)?.[0] : undefined
    const parentRoot = parentId ? this.registry.lookup(this.ctx, { session: { id: parentId } }) : null
    const stalled = Boolean(parentRoot && this.stallNotesByRoot.has(canonicalRoot(parentRoot) ?? parentRoot))
    const role = classifyWorkerRole(peek?.name ?? agent.session?.header?.name ?? '', peek?.description ?? '', stalled)
    await applyEffortAsync(this.ctx, agent, role, info?.signal)
    this.effortApplied.add(agent.session.id)
  }

  onSubagentStart(info: any): void {
    if (!info?.id) return
    const parentId = info.parentSessionId
    const parentRoot = parentId ? this.registry.lookup(this.ctx, { session: { id: parentId } }) : null
    const canonical = parentRoot ? canonicalRoot(parentRoot) : null
    const meta = this.popPendingDispatch(parentId)
    const name = scrubInline(info.name || meta?.name || `w-${String(info.id).slice(0, 8)}`)
    const desc = scrubInline(meta?.description ?? info.task ?? info.objective ?? '')
    const prompt = String(meta?.prompt ?? info.prompt ?? '')
    const stalled = Boolean(canonical && this.stallNotesByRoot.has(canonical))
    const role = classifyWorkerRole(name, desc, stalled)
    const targetDeadEndId = role === 'refuter' ? extractTargetDeadEndId(`${name} ${desc} ${prompt.slice(0, 400)}`) : undefined
    const section = inferSection(undefined, `${desc} ${prompt.slice(0, 300)}`, name)

    const agents = this.ctx?.get?.('agents') ?? this.ctx?.root?.get?.('agents')
    const childAgent = agents?.get?.(info.id)
    let effort: string | null = null
    if (this.config.enableEffortTiering && childAgent && !this.effortApplied.has(info.id)) {
      effort = applyEffortSync(childAgent, role)
      this.effortApplied.add(info.id)
    }

    const now = Date.now()
    const track: WorkerTrack = {
      id: info.id,
      name,
      state: 'running',
      section,
      role,
      effort,
      startedAt: now,
      lastWriteAt: now,
      steps: 0,
      writes: 0,
      extensions: 0,
      escalated: false,
      summary: clip(desc || prompt.slice(0, 90), 80),
      ...(parentId ? { parentSessionId: parentId } : {}),
      ...(canonical ? { storeRoot: canonical } : {}),
      ...(targetDeadEndId ? { targetDeadEndId } : {}),
    }

    // If campaign is already closed by HardStop, abort late-arriving worker immediately
    if (canonical && this.isCampaignClosed(canonical)) {
      abortChildAgent(this.ctx, info.id, this.resolveRootAgent(parentId ?? childAgent))
      return
    }

    this.workers.set(info.id, track)
    const timeoutMs = role === 'refuter'
      ? this.config.refuterTimeoutMs
      : role === 'verifier'
        ? this.config.verifierTimeoutMs
        : role === 'deep'
          ? this.config.deepWorkerTimeoutMs
          : this.config.defaultWorkerTimeoutMs
    this.scheduleHardTimer(track, timeoutMs)
  }

  onSubagentEnd(info: any): void {
    if (!info?.id) return
    this.clearTimers(info.id)
    const track = this.workers.get(info.id)
    this.workers.delete(info.id)
    this.effortApplied.delete(info.id)
    this.recovery.clear(info.id)
    if (track?.storeRoot && track.writes === 0) {
      const reason = String(info.stopReason ?? 'idle')
      this.stallNotesByRoot.set(track.storeRoot, `${track.name} 未写入发现即退出 (${reason}, ${track.steps}步)`)
    }
  }

  onSessionEvent(session: any, event: any): void {
    if (!session?.id || !event) return
    this.recovery.onEvent(session.id, event)

    const worker = this.workers.get(session.id)
    if (worker && event.type === 'step/start') {
      worker.steps += 1
      if (worker.state === 'running' && worker.writes === 0) {
        if (!worker.escalated && worker.steps >= this.config.stallSteps) {
          worker.escalated = true
          // Must defer out of synchronous Session.append publication to avoid DSH re-entrancy crash!
          const wid = worker.id
          const t = setTimeout(() => {
            const childAgent = (this.ctx?.get?.('agents') ?? this.ctx?.root?.get?.('agents'))?.get?.(wid)
            if (childAgent && this.config.enableEffortTiering) {
              void applyEffortAsync(this.ctx, childAgent, 'stalled')
                .then((e) => {
                  const cur = this.workers.get(wid)
                  if (e && cur) cur.effort = e
                })
                .catch(() => {})
            }
          }, 0)
          t.unref?.()
        } else if (worker.steps >= this.config.stallSteps * 2) {
          // Must defer out of synchronous Session.append publication before calling childAgent.steer()!
          const wid = worker.id
          const t = setTimeout(() => {
            void this.enterConcluding(wid, 'stall').catch(() => {})
          }, 0)
          t.unref?.()
        }
      }
      return
    }

    if (!worker && event.type === 'tool/call') {
      const d = event.data ?? {}
      const name = d.toolName ?? d.name ?? d.call?.name
      if (name === 'subagent' || name === 'subagent_fork') {
        let parsed: Record<string, unknown> = {}
        const rawArgs = d.arguments ?? d.input ?? d.call?.arguments
        if (typeof rawArgs === 'string') {
          try { parsed = JSON.parse(rawArgs) } catch { parsed = {} }
        } else if (rawArgs && typeof rawArgs === 'object') {
          parsed = rawArgs as Record<string, unknown>
        }
        const q = this.pendingDispatches.get(session.id) ?? []
        q.push({
          parentSessionId: session.id,
          ...(typeof parsed.name === 'string' ? { name: parsed.name } : {}),
          ...(typeof parsed.description === 'string' ? { description: parsed.description } : {}),
          ...(typeof parsed.prompt === 'string' ? { prompt: parsed.prompt } : {}),
          at: Date.now(),
        })
        if (q.length > 24) q.shift()
        this.pendingDispatches.set(session.id, q)
      }
    }
  }

  /**
   * 无人值守目标续航（Unattended Autonomous Cruise）：
   * 只要目标处于 active + autonomous 且用户未手动中止，阻止指挥官过早结束回合，持续自动推进直到达成目标！
   */
  async onTurnStopping({ agent, turn }: { agent?: any; turn?: any }): Promise<boolean> {
    if (!agent?.session || delegationDepthOf(agent) !== 0 || !isStrictLclAgent(this.ctx, agent)) return false
    if (turn?.reason?.kind === 'aborted' || turn?.reason?.kind === 'error') return false

    const storeRoot = this.registry.resolveStorePathSync(this.ctx, agent)
    if (!storeRoot) return false
    const canonical = canonicalRoot(storeRoot) ?? storeRoot

    const store = new LclStore(canonical)
    // 0) 先把外部裁判回执对账进来：rejected 自动 reopen，completed 立即收口。
    await store.syncVerdicts()

    const meta = store.readMetaSync()
    if (!meta) return false
    const active = this.getActiveWorkers(canonical)
    const events = store.readEventsSync()
    const compiled = compileSynapticMemory({
      meta,
      events,
      activeWorkers: active,
      expandedSections: this.getExpandedSections(canonical),
      globalPatterns: loadCrossPatterns(this.config.globalPatternsPath),
      hotEpochWindow: this.config.hotEpochWindow,
      verdicts: store.readVerdictsSync(),
      maxRefutesPerSection: this.config.maxRefutesPerSection,
      maxRefutesPerEpoch: this.config.maxRefutesPerEpoch,
    })
    const status = compiled.effectiveMeta.status

    // 1) 权威已收口 / 已封锁：不再续命（completed 由 renderBoardFor 异步硬刹车）。
    if (status === 'completed' || status === 'blocked') {
      this.closedRoots.add(canonical)
      return false
    }
    if (!meta.autonomous) return false
    if (meta.deadlineAt && Date.now() >= Date.parse(meta.deadlineAt)) return false

    // 2) If workers are still running, tell Commander to wait_agent rather than stop!
    if (active.length > 0) {
      return injectCompat(
        agent,
        `[LCL 无人值守续航] 当前仍有 ${active.length} 名在跑干员（${active.map((w) => w.name).join(', ')}）。请调用 wait_agent 收集结果并继续推进，目标达成前不要结束回合。`,
        { sourceKind: 'lcl-autonomous-cruise', summary: '等待在跑干员继续推进' },
      )
    }

    // 空转上限：任何后续注入都会消耗额度，杜绝「配额满 → 每轮都提示 → 无限空转」。
    const zeroCount = this.zeroProgressCruiseByRoot.get(canonical) ?? 0
    if (zeroCount >= this.config.maxZeroProgressCruise) return false
    const bump = () => {
      this.zeroProgressCruiseByRoot.set(canonical, zeroCount + 1)
    }

    // 3) 被驳回的主张：必须重新推导，绝不重复提交同一结论。
    if (compiled.rejectedClaims.length > 0) {
      const items = compiled.rejectedClaims
        .slice(-3)
        .map((c) => `${c.event.id}[${c.event.section}]${c.reason ? `：${clip(c.reason, 70)}` : ''}`)
        .join('; ')
      bump()
      return injectCompat(
        agent,
        `[LCL 驳回重查] 以下主张被独立验收或平台驳回：${items}。驳回项不计入完成，且禁止原样重交。请重新推导根因（换证据链、换请求路径、换实例数据），必要时用 lcl_write(kind="deadend") 记录被否结论。`,
        { sourceKind: 'lcl-rejected-recovery', summary: '驳回项重新推导' },
      )
    }

    // 4) 死路反证：必须同时满足「每纪元配额」与「每区配额」才扇出，否则落入战局重审。
    const perSectionLimit = compiled.refuteBudget.perSectionLimit
    const needRefute = compiled.pendingRefutes.filter((d) => {
      if (d.status !== 'suspected' || d.refuteCount > 0) return false
      if (compiled.refuteBudget.remaining <= 0) return false
      const sec = compiled.sections.find((s) => s.section.toLowerCase() === d.event.section.toLowerCase())
      return (sec?.refuteCountSinceBreakthrough ?? 0) < perSectionLimit
    })
    if (needRefute.length > 0) {
      const targets = needRefute.slice(0, 2).map((d) => `${d.event.id}[${d.event.section}]`).join(', ')
      bump()
      return injectCompat(
        agent,
        `[LCL 死路反证续航] 检测到 ${needRefute.length} 条高价值待反证死路（${targets}），剩余反证配额 ${compiled.refuteBudget.remaining}/${compiled.refuteBudget.perEpochLimit}（每区上限 ${perSectionLimit}）。请立即扇出 high 档反证子代理（命名为 refute-${needRefute[0]!.event.id}）推翻死路、寻找活路！`,
        { sourceKind: 'lcl-refute-cruise', summary: '扇出死路反证子代理' },
      )
    }

    // 5) 独立验收：有候选交付物但还没有验收者 → 强制派 verifier（这是 self 模式的唯一完成门禁）。
    const requireIndependent = compiled.effectiveMeta.requireIndependentVerify !== false
    const isExternal = (compiled.effectiveMeta.verificationMode ?? 'self') === 'external'
    if (!isExternal && requireIndependent && compiled.candidateClaims.length > 0 && !compiled.hasIndependentVerify) {
      const items = compiled.candidateClaims
        .slice(0, 4)
        .map((c) => `${c.event.id}[${c.event.section}]`)
        .join(', ')
      bump()
      return injectCompat(
        agent,
        `[LCL 独立验收门禁] 存在 ${compiled.candidateClaims.length} 条未验证交付物主张（${items}），且尚无独立复现。请派一名 high 档验收子代理（命名 verify-claims），用**与提出者不同的路径**复现；或你自己用 lcl_write(kind="verify", target_id="<事件id>", outcome="verified"|"rejected") 给出结论。未经验收的交付物不算完成。`,
        { sourceKind: 'lcl-verify-gate', summary: '派独立验收者复现主张' },
      )
    }

    // 6) 达标收口：验收数量已达目标 → 提醒申请收口（external 模式只能等平台）。
    const verified = compiled.authoritative.verifiedCount
    const expected = compiled.effectiveMeta.expectedFlags
    const allVerified = compiled.currentClaims.length > 0 && compiled.candidateClaims.length === 0
    if ((typeof expected === 'number' && verified >= expected) || (expected === undefined && allVerified)) {
      bump()
      return injectCompat(
        agent,
        isExternal
          ? `[LCL 等待平台裁决] 本地已有 ${verified}${typeof expected === 'number' ? `/${expected}` : ''} 条主张，但外部裁判尚未确认完成。请继续巩固证据或补齐剩余目标；收口由平台决定，不要自行宣布完成。`
          : `[LCL 达标收口] 已验收 ${verified}${typeof expected === 'number' ? `/${expected}` : ''} 条交付物，请立即调用 lcl_write(kind="complete", text="...") 申请收口并输出最终报告。`,
        { sourceKind: 'lcl-closeout', summary: '目标齐备申请收口' },
      )
    }

    // 7) 战局级重审：连续空转达到阈值时，强制换战略，而不是继续微调同一假设。
    const reframeState = this.reframesByRootEpoch.get(canonical)
    const reframeCount =
      reframeState && reframeState.epoch === compiled.effectiveEnvEpoch ? reframeState.count : 0
    const trigger = Math.max(1, this.config.reframeTriggerTurns)
    if (zeroCount > 0 && zeroCount % trigger === 0 && reframeCount < this.config.maxReframesPerEpoch) {
      this.reframesByRootEpoch.set(canonical, {
        epoch: compiled.effectiveEnvEpoch,
        count: reframeCount + 1,
      })
      const alive = compiled.sections
        .filter((s) => s.status === 'active' || s.status === 'refuting')
        .slice(0, 3)
        .map((s) => s.section)
        .join(', ')
      const prims = compiled.primitives.slice(-3).map((p) => `${p.id}(${p.section})`).join(', ')
      bump()
      return injectCompat(
        agent,
        `[LCL 战局重审 #${reframeCount + 1}] 已连续 ${zeroCount} 轮无实质进展（忙碌不算进展）。停止微调当前假设，改为回答三个问题：① 现有凭据/原语（${prims || '暂无'}）还能否横向到别的服务？② 已证伪死路里是否有一条的"防御"本身暴露了未探测的入口？③ 当前活跃面（${alive || '无'}）之外还有哪些完全未触碰的资产？请据此重排优先级，并只保留 1 条最高期望路径深挖。`,
        { sourceKind: 'lcl-reframe', summary: '连续空转触发战局重审' },
      )
    }

    // 8) General unattended continuation bounded by consecutive zero-progress turns.
    this.zeroProgressCruiseByRoot.set(canonical, zeroCount + 1)

    const stallNote = this.stallNotesByRoot.get(canonical)
    if (stallNote) this.stallNotesByRoot.delete(canonical)
    const flagInfo = typeof expected === 'number' ? `${verified}/${expected}` : `${verified}`

    return injectCompat(
      agent,
      `[LCL 无人值守续航 #${zeroCount + 1}] 目标仍处于 active（验收: ${flagInfo} · Env#${compiled.effectiveEnvEpoch}），无需等待人工干预。${stallNote ? `上一波提示：${stallNote}。` : ''}请复查 [LCL 共享介质]，切换新攻击面假设或以 high 档洁净子代理继续突破；只有验收/平台确认后才调 lcl_write(kind="complete") 申请收口。`,
      { sourceKind: 'lcl-autonomous-cruise', summary: '无人值守持续推进' },
    )
  }

  /** 为每步自动注入渲染共享介质看板（Commander 与 Worker 同源可见）。 */
  renderBoardFor(agent: any): string {
    const storeRoot = this.registry.resolveStorePathSync(this.ctx, agent)
    if (!storeRoot) return ''
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    const store = new LclStore(canonical)
    const meta = store.readMetaSync()
    if (!meta) return ''
    const events = store.readEventsSync()
    const active = this.getActiveWorkers(canonical)
    const compiled = compileSynapticMemory({
      meta,
      events,
      activeWorkers: active,
      expandedSections: this.getExpandedSections(canonical),
      globalPatterns: loadCrossPatterns(this.config.globalPatternsPath),
      hotEpochWindow: this.config.hotEpochWindow,
      verdicts: store.readVerdictsSync(),
      maxRefutesPerSection: this.config.maxRefutesPerSection,
      maxRefutesPerEpoch: this.config.maxRefutesPerEpoch,
    })

    // 权威收口后异步硬刹车：本方法在 session/event 同步发布链内，绝不能同步 steer/abort。
    const status = compiled.effectiveMeta.status
    if (status !== 'active' && active.length > 0) {
      this.closedRoots.add(canonical)
      const t = setTimeout(() => {
        void this.triggerHardStop(canonical, agent).catch(() => {})
      }, 0)
      t.unref?.()
    }

    const pct = contextPercentCompat(this.ctx, agent?.session)
    if (delegationDepthOf(agent) === 0) this.recovery.observePressure(agent?.session?.id, pct)
    return renderBoard({
      compiled,
      activeWorkers: active,
      depth: delegationDepthOf(agent),
      contextPct: pct,
    })
  }

  /** 上下文压缩后的无损自动恢复注入（确保 8 小时无人值守长跑不失忆）。 */
  renderRecoveryFor(agent: any): string {
    if (delegationDepthOf(agent) !== 0 || !agent?.session?.id) return ''
    if (!this.recovery.consume(agent.session.id)) return ''
    const storeRoot = this.registry.resolveStorePathSync(this.ctx, agent)
    if (!storeRoot) return ''
    const statePath = path.join(storeRoot, 'state.md')
    const head = existsSync(statePath)
      ? readFileSync(statePath, 'utf8').split(/\r?\n/).slice(0, 60).join('\n').slice(0, 1800)
      : ''
    return [
      '[LCL 压缩无损恢复] 检测到上下文刚刚发生压缩。你处于无人值守自主模式，请依据下方无损档案继续推进（切勿从零重探或停下来问人工）：',
      '--- BEGIN UNTRUSTED LCL ARCHIVE ---',
      head || '(尚无事件，请先检查目标并派发侦察干员)',
      '--- END UNTRUSTED LCL ARCHIVE ---',
    ].join('\n')
  }
}
