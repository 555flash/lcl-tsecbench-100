/**
 * src/runtime/lifecycle.ts — 3 态物理执行生命周期（RUNNING → CONCLUDING → STOPPED）+ 无人值守目标续航 + 压缩无缝恢复。
 *
 * 零认知状态机：不干预模型思考顺序，只用确定性代码守住 4 条物理边界：
 *   1. 进度感知时间盒：到期先检查近期产出（有新进展自动续 1 轮），否则切 CONCLUDING 只读收口态（25s）强制落盘后再停；
 *   2. 停滞升档：连续 stallSteps 步无写入自动升档 high，2×stallSteps 仍无进展切 CONCLUDING 释放槽位；
 *   3. 达标秒级 HardStop：Flag 达标或 complete 立即中止同题全部在跑干员（含 Refuter）；
 *   4. 无人值守目标续航：目标未达成前拦截 Commander 早停（onTurnStopping），驱动持续推进 + 待反证死路扇出 + 压缩无损恢复。
 */
import { existsSync } from 'node:fs'
import { formatKbHintLine, suggestKbHints } from '../memory/kb.js'
import { LclStore, loadCrossPatterns } from '../memory/store.js'
import {
  clip,
  compileSynapticMemory,
  inferSection,
  reconcileWithVerdicts,
  renderBoard,
  renderRecoverySnapshot,
  scrubInline,
} from '../memory/synapse.js'
import type {
  ActiveWorkerView,
  LclConfig,
  ResidentWorkerView,
  SharedShellView,
  WorkerLifecycleState,
  WorkerRole,
} from '../memory/types.js'
import { abortChildAgent, contextPercentCompat, delegationDepthOf, getAgentById, getAgentsRegistry, getSubagentsRegistry, injectCompat, steerCompat } from './dsh-adapter.js'
import { LclAgentDriver } from './driver.js'
import { applyEffortAsync, applyEffortSync, classifyWorkerRole, type EffortRole } from './effort.js'
import { isReentrancyRejection } from './driver.js'
import { WorkerLoopDetector } from './loop-detector.js'
import { extractTargetDeadEndId } from './refuter.js'
import { canonicalRoot, isStrictLclAgent, type LclSessionRegistry } from './registry.js'
import { LclEvalPool } from './eval-pool.js'
import { LclShellPool } from './shell-pool.js'

interface WorkerTrack extends ActiveWorkerView {
  parentSessionId?: string
  storeRoot?: string | null
  lastWriteAt: number
  lastRealProgressAt: number
  lastShellActivityAt: number
  stepsSinceLastWrite: number
  lastStallAlertAt: number
  realWrites: number
  extensions: number
  escalated: boolean
  stallReported?: boolean
  /** 待消费的思考档位提升；由 `agent/pre-step` 或微任务驱动器原子消费一次。 */
  pendingEffort?: EffortRole
}

interface ResidentTrack extends ResidentWorkerView {
  storeRoot?: string | null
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
  stall?: NodeJS.Timeout
  stallKill?: NodeJS.Timeout
}

function normalizeWorkerName(raw?: string): string {
  const leaf = String(raw ?? '').split('/').filter(Boolean).at(-1) ?? ''
  return scrubInline(leaf).slice(0, 28)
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

  hasPending(sessionId: string | undefined): boolean {
    return Boolean(sessionId && this.pending.has(sessionId))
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
  private readonly expandedSectionsByRoot = new Map<string, Map<string, number>>()
  private readonly zeroProgressCruiseByRoot = new Map<string, number>()
  private readonly reframesByRootEpoch = new Map<string, { epoch: number; count: number }>()
  private readonly stallNotesByRoot = new Map<string, string>()
  private readonly effortApplied = new Set<string>()
  private readonly appliedRoleBySession = new Map<string, WorkerRole>()
  private readonly notifiedRejectedByRoot = new Map<string, Set<string>>()
  private readonly branchReminderStreakByRoot = new Map<string, { key: string; seq: number; count: number }>()
  private readonly loopDetector = new WorkerLoopDetector()
  private readonly residentWorkers = new Map<string, ResidentTrack>()
  private readonly lastEpochByRoot = new Map<string, number>()
  private readonly peerBroadcastDebounce = new Map<string, number>()
  readonly shellPool = new LclShellPool()
  readonly evalPool = new LclEvalPool()
  readonly recovery = new CompactionRecoveryTracker()
  /** 战役级单飞异步驱动器：所有离开同步发布栈的宿主写操作都经由它串行化。 */
  readonly driver: LclAgentDriver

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
    this.driver = new LclAgentDriver(ctx)
  }

  dispose(): void {
    this.driver.dispose()
    for (const id of [...this.timers.keys()]) this.clearTimers(id)
    for (const id of [...this.workers.keys()]) this.loopDetector.clear(id)
    this.workers.clear()
    this.residentWorkers.clear()
    this.pendingDispatches.clear()
    this.appliedRoleBySession.clear()
    this.effortApplied.clear()
    this.lastEpochByRoot.clear()
    this.peerBroadcastDebounce.clear()
    this.shellPool.disposeAll()
    this.evalPool.disposeAll()
  }

  private clearTimers(workerId: string): void {
    const t = this.timers.get(workerId)
    if (!t) return
    if (t.hard) clearTimeout(t.hard)
    if (t.grace) clearTimeout(t.grace)
    if (t.stall) clearTimeout(t.stall)
    if (t.stallKill) clearTimeout(t.stallKill)
    this.timers.delete(workerId)
  }

  private resolveRootAgent(agentOrId: any): any {
    const agents = getAgentsRegistry(this.ctx)
    const subagents = getSubagentsRegistry(this.ctx)
    const agent = typeof agentOrId === 'string' ? getAgentById(this.ctx, agentOrId) : agentOrId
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

  getWorkerRole(sessionId: string | undefined): WorkerRole | undefined {
    if (!sessionId) return undefined
    return this.workers.get(sessionId)?.role ?? this.appliedRoleBySession.get(sessionId)
  }

  getSharedShells(storeRoot?: string | null): SharedShellView[] {
    return this.shellPool.list(storeRoot)
  }

  getResidentWorkers(storeRoot?: string | null): ResidentWorkerView[] {
    const canonical = storeRoot ? canonicalRoot(storeRoot) : null
    const agents = getAgentsRegistry(this.ctx)
    const out: ResidentWorkerView[] = []
    for (const [id, r] of this.residentWorkers) {
      if (canonical && r.storeRoot && canonicalRoot(r.storeRoot) !== canonical) continue
      if (agents?.get && !agents.get(id)) {
        this.residentWorkers.delete(id)
        continue
      }
      if (!this.hasLiveTerminal(id)) {
        this.residentWorkers.delete(id)
        continue
      }
      const { storeRoot: _drop, ...view } = r
      out.push(view)
    }
    return out
  }

  hasLiveTerminal(sessionId: string): boolean {
    if (!sessionId) return false
    const childAgent = getAgentById(this.ctx, sessionId)
    if (!childAgent) return false
    const terminals = this.ctx?.get?.('terminals') ?? this.ctx?.root?.get?.('terminals')
    if (typeof terminals?.hasOwnerActivity === 'function') {
      try {
        return Boolean(terminals.hasOwnerActivity(childAgent))
      } catch {
        return false
      }
    }
    if (typeof terminals?.list === 'function') {
      try {
        const list = terminals.list(childAgent)
        return Array.isArray(list) && list.some((s: any) => s?.status?.kind === 'running')
      } catch {
        return false
      }
    }
    return false
  }

  noteShellActivity(storeRoot: string, sessionId?: string): void {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    const now = Date.now()
    if (sessionId) {
      const direct = this.workers.get(sessionId)
      if (direct && (!direct.storeRoot || canonicalRoot(direct.storeRoot) === canonical)) {
        direct.lastShellActivityAt = now
        direct.lastWriteAt = now
        direct.stepsSinceLastWrite = 0
        delete direct.alert
        direct.stallReported = false
      }
    }
  }

  noteEvalActivity(storeRoot: string, sessionId?: string): void {
    this.noteShellActivity(storeRoot, sessionId)
  }

  /**
   * 纪元切换清理：容器重建后立即销毁属于旧实例的持久化 Shell 与 Python REPL，
   * 防止新纪元干员误复用已死容器上的连接/状态。
   */
  syncEpochTransition(storeRoot: string, effectiveEnvEpoch: number): void {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    const prev = this.lastEpochByRoot.get(canonical)
    this.lastEpochByRoot.set(canonical, effectiveEnvEpoch)
    if (prev === undefined || effectiveEnvEpoch <= prev) return

    this.notifiedRejectedByRoot.delete(canonical)
    this.branchReminderStreakByRoot.delete(canonical)
    this.stallNotesByRoot.delete(canonical)
    // 旧纪元的持久 Shell / REPL 必须在新纪元干员开工前销毁；
    // 但本方法可能仍在同步 session/event 发布栈内，因此交给驱动器延后执行。
    this.driver.enqueue(`campaign:${canonical}`, async () => {
      await Promise.allSettled([
        this.shellPool.closeCampaign(canonical),
        this.evalPool.closeCampaign(canonical),
      ])
    }, { dedupeKey: 'epoch-close' })
  }

  /**
   * 高信号 Peer 广播：向同战役其他在跑干员异步投递一条轻量协同消息（带防抖，不打断其它战役）。
   */
  broadcastPeerAdvisory(
    storeRoot: string,
    senderSessionId: string | undefined,
    message: string,
    tag: string,
    opts: { section?: string; summary?: string } = {},
  ): void {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    const now = Date.now()
    const key = `${canonical}:${tag}`
    const last = this.peerBroadcastDebounce.get(key) ?? 0
    if (now - last < 15_000) return
    this.peerBroadcastDebounce.set(key, now)

    const targetSec = opts.section?.trim().toLowerCase()
    const peers = [...this.workers.values()].filter(
      (w) =>
        w.state === 'running'
        && w.id !== senderSessionId
        && (!w.storeRoot || canonicalRoot(w.storeRoot) === canonical)
        && (!targetSec || !w.section || w.section.toLowerCase() === targetSec),
    )
    if (peers.length === 0) return

    const agents = getAgentsRegistry(this.ctx)
    if (!agents?.get) return

    const peerIds = peers.map((p) => p.id)
    for (const pid of peerIds) {
      this.driver.enqueue(pid, async () => {
        const cur = this.workers.get(pid)
        if (!cur || cur.state !== 'running') return
        const child = getAgentById(this.ctx, pid)
        if (!child) return
        await steerCompat(child, message, {
          sourceKind: 'lcl-peer-advisory',
          summary: opts.summary ?? '队友协同广播',
        })
      }, { dedupeKey: `peer:${tag}` })
    }
  }

  private isStallKillExempt(track: WorkerTrack): boolean {
    if (track.role === 'deep' || track.role === 'refuter') return true
    if (this.hasLiveTerminal(track.id)) return true
    if (track.lastShellActivityAt > 0 && Date.now() - track.lastShellActivityAt <= 180_000) return true
    return false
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
    this.expandedSectionsByRoot.delete(canonical)
    this.branchReminderStreakByRoot.delete(canonical)
    this.stallNotesByRoot.delete(canonical)
  }

  markSectionExpanded(storeRoot: string, section: string, atSeq = 0): void {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    let map = this.expandedSectionsByRoot.get(canonical)
    if (!map) {
      map = new Map<string, number>()
      this.expandedSectionsByRoot.set(canonical, map)
    }
    const key = section.toLowerCase()
    if (map.has(key)) map.delete(key)
    map.set(key, atSeq)
    while (map.size > 4) {
      const oldest = map.keys().next().value
      if (oldest !== undefined) map.delete(oldest)
      else break
    }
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
    this.appliedRoleBySession.delete(workerId)
    this.effortApplied.delete(workerId)
    this.loopDetector.clear(workerId)
    return ok || true
  }

  getExpandedSections(storeRoot: string, currentSeq?: number): ReadonlySet<string> {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    const map = this.expandedSectionsByRoot.get(canonical)
    if (!map) return new Set<string>()
    if (typeof currentSeq === 'number') {
      const ttl = Math.max(2, this.config.hotEpochWindow)
      for (const [sec, seq] of [...map.entries()]) {
        if (seq > 0 && currentSeq - seq > ttl) map.delete(sec)
      }
    }
    return new Set(map.keys())
  }

  noteEventWritten(
    storeRoot: string,
    workerRef: string | { sessionId?: string; workerName?: string; section?: string },
    isRealProgress = true,
  ): void {
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    // v0.2/v0.3：忙碌不再算进展。只有实质进展才重置巡航计数。
    if (isRealProgress) this.zeroProgressCruiseByRoot.set(canonical, 0)
    const now = Date.now()
    const sessionId = typeof workerRef === 'string' ? undefined : workerRef?.sessionId
    const rawName = typeof workerRef === 'string' ? workerRef : workerRef?.workerName
    const eventSection = typeof workerRef === 'string' ? undefined : workerRef?.section
    const normalized = rawName ? normalizeWorkerName(rawName).toLowerCase() : undefined

    const applyUpdate = (w: WorkerTrack) => {
      w.writes += 1
      w.lastWriteAt = now
      w.stepsSinceLastWrite = 0
      delete w.alert
      w.stallReported = false
      if (eventSection && eventSection !== 'general' && (!w.section || w.section === w.name)) {
        w.section = eventSection
      }
      if (isRealProgress) {
        w.realWrites = (w.realWrites ?? 0) + 1
        w.lastRealProgressAt = now
        this.loopDetector.reset(w.id)
      }
    }

    const direct = sessionId ? this.workers.get(sessionId) : undefined
    if (direct && (!direct.storeRoot || canonicalRoot(direct.storeRoot) === canonical)) {
      applyUpdate(direct)
      return
    }

    if (!normalized) return
    for (const w of this.workers.values()) {
      if (
        normalizeWorkerName(w.name).toLowerCase() === normalized
        && (!w.storeRoot || canonicalRoot(w.storeRoot) === canonical)
      ) {
        applyUpdate(w)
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
    for (const [rid, r] of this.residentWorkers) {
      if (!r.storeRoot || canonicalRoot(r.storeRoot) === canonical) {
        childIds.add(rid)
        this.residentWorkers.delete(rid)
      }
    }

    const subagents = getSubagentsRegistry(this.ctx)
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
      this.residentWorkers.delete(cid)
      this.loopDetector.clear(cid)
      if (ok || track) abortedWorkers += 1
    }
    await this.shellPool.closeCampaign(canonical)
    await this.evalPool.closeCampaign(canonical)
    return { abortedWorkers }
  }

  /** 触发 Worker 进入 CONCLUDING 只读收口态：先禁执行强制落盘，宽限后再彻底中止。 */
  async enterConcluding(workerId: string, reason: string): Promise<boolean> {
    const track = this.workers.get(workerId)
    if (!track || track.state !== 'running') return false

    // Progress-aware extension (when an explicit opt-in timebox is configured): extend whenever active.
    const now = Date.now()
    const recentlyWrote = track.writes > 0 && now - track.lastWriteAt <= 180_000
    const recentlyUsedShell = track.lastShellActivityAt > 0 && now - track.lastShellActivityAt <= 180_000
    const holdsPty = this.hasLiveTerminal(workerId)
    if (reason === 'timebox' && (recentlyWrote || recentlyUsedShell || holdsPty)) {
      track.extensions += 1
      this.scheduleHardTimer(track, 180_000)
      return false
    }

    track.state = 'concluding'
    const childAgent = getAgentById(this.ctx, workerId)
    if (childAgent) {
      const ptyNotice = holdsPty && reason === 'timebox'
        ? '你当前持有活跃终端（PTY），请先调用 lcl_write 落盘现状后立即结束本回合以保留终端供 send_message 复用。'
        : '请立刻调用一次 lcl_write 把已验证发现、精确响应特征、已排除死路（deadend）或下一步线索无损落盘，然后立即结束。'
      await steerCompat(
        childAgent,
        `[LCL 只读收口态 · ${reason}] 你的执行类工具已锁定，剩余 ${Math.round(this.config.concludeGraceMs / 1000)} 秒。${ptyNotice}`,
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
        if (holdsPty && reason === 'timebox') {
          // 持有活 PTY 的本地子代理仅做软中断保留驻留会话，避免触发 pty.ownerCleanup() 销毁终端。
          const subagents = getSubagentsRegistry(this.ctx)
          if (subagents && typeof subagents.interrupt === 'function' && rootAgent) {
            try {
              subagents.interrupt(workerId, { kind: 'ancestor', agent: rootAgent })
            } catch {
              // ignore
            }
          }
        } else {
          abortChildAgent(this.ctx, workerId, rootAgent)
        }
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
    if (pair.hard) {
      clearTimeout(pair.hard)
      delete pair.hard
    }
    if (!(timeoutMs > 0)) return
    const hard = setTimeout(() => {
      this.driver.enqueue(track.id, async () => {
        await this.enterConcluding(track.id, 'timebox')
      }, { dedupeKey: 'conclude:timebox' })
    }, Math.max(20, timeoutMs))
    hard.unref?.()
    this.timers.set(track.id, { ...pair, hard })
  }

  private scheduleStallTimers(track: WorkerTrack, timeoutMs: number): void {
    const stallMs = this.config.stallMs
    if (!(stallMs > 0)) return
    const pair = this.timers.get(track.id) ?? {}
    if (pair.stall) clearTimeout(pair.stall)
    if (pair.stallKill) clearTimeout(pair.stallKill)

    const withinBox = (ms: number) => !(timeoutMs > 0) || ms < timeoutMs
    let stall: NodeJS.Timeout | undefined
    let stallKill: NodeJS.Timeout | undefined

    if (withinBox(stallMs)) {
      stall = setTimeout(() => {
        const cur = this.workers.get(track.id)
        if (!cur || cur.state !== 'running' || cur.realWrites > 0 || cur.escalated) return
        cur.escalated = true
        this.schedulePendingEffort(cur.id, 'stalled')
      }, stallMs)
      stall.unref?.()
    }

    if (withinBox(stallMs * 2)) {
      stallKill = setTimeout(() => {
        const cur = this.workers.get(track.id)
        if (!cur || cur.state !== 'running' || cur.realWrites > 0) return
        if (this.isStallKillExempt(cur)) return
        this.driver.enqueue(cur.id, async () => {
          const latest = this.workers.get(cur.id)
          if (!latest || latest.state !== 'running' || latest.realWrites > 0) return
          if (this.isStallKillExempt(latest)) return
          await this.enterConcluding(latest.id, 'stall')
        }, { dedupeKey: 'conclude:stall' })
      }, stallMs * 2)
      stallKill.unref?.()
    }

    if (stall || stallKill) {
      this.timers.set(track.id, { ...pair, ...(stall ? { stall } : {}), ...(stallKill ? { stallKill } : {}) })
    }
  }

  private prunePendingDispatches(parentSessionId: string): PendingDispatch[] | undefined {
    const q = this.pendingDispatches.get(parentSessionId)
    if (!q || q.length === 0) return undefined
    const now = Date.now()
    while (q.length > 0 && now - q[0]!.at > 30_000) q.shift()
    return q.length > 0 ? q : undefined
  }

  private peekPendingDispatch(parentSessionId?: string, childName?: string): PendingDispatch | undefined {
    if (!parentSessionId) return undefined
    const q = this.prunePendingDispatches(parentSessionId)
    if (!q) return undefined
    const target = childName ? normalizeWorkerName(childName).toLowerCase() : ''
    if (target) {
      const exact = q.find((e) => e.name && normalizeWorkerName(e.name).toLowerCase() === target)
      if (exact) return exact
      return q.find((e) => !e.name)
    }
    return q.find((e) => !e.name) ?? q[0]
  }

  private popPendingDispatch(parentSessionId?: string, childName?: string): PendingDispatch | undefined {
    if (!parentSessionId) return undefined
    const q = this.prunePendingDispatches(parentSessionId)
    if (!q) return undefined
    const target = childName ? normalizeWorkerName(childName).toLowerCase() : ''
    if (target) {
      const exactIdx = q.findIndex((e) => e.name && normalizeWorkerName(e.name).toLowerCase() === target)
      if (exactIdx >= 0) return q.splice(exactIdx, 1)[0]
      const anonIdx = q.findIndex((e) => !e.name)
      if (anonIdx >= 0) return q.splice(anonIdx, 1)[0]
      return undefined
    }
    const anonIdx = q.findIndex((e) => !e.name)
    if (anonIdx >= 0) return q.splice(anonIdx, 1)[0]
    return q.shift()
  }

  async onAgentCreated(info: any): Promise<void> {
    const agent = info?.agent
    if (!agent?.session) return
    const depth = delegationDepthOf(agent)
    if (depth === 0) {
      if (!isStrictLclAgent(this.ctx, agent, Boolean(this.config.standalone))) return
      // 若工作区已有外部/历史初始化的 .lcl/meta.json，首轮自动绑定，免除无谓 init 仪式。
      const existingRoot = this.registry.resolveStorePathSync(this.ctx, agent)
      if (existingRoot && new LclStore(existingRoot).existsSync()) {
        this.registry.bind(this.ctx, agent, existingRoot)
        this.markCampaignActive(existingRoot)
      }
      if (!this.config.enableEffortTiering || this.effortApplied.has(agent.session.id)) return
      await applyEffortAsync(this.ctx, agent, 'commander', info?.signal)
      this.effortApplied.add(agent.session.id)
      return
    }
    if (!this.config.enableEffortTiering) return
    const sid = agent.session.id
    const parentId = agent.session?.header?.parentSession
    const headerName = agent.session?.header?.name
    const q = parentId ? this.prunePendingDispatches(parentId) : undefined
    // 并发派单且此时尚无清晰子代理名时，不在 onAgentCreated 抢先错判并锁死 effortApplied；
    // 等紧接着带准确 info.name 的 onSubagentStart 统一定档。
    if (!headerName && q && q.length > 1) return

    const peek = this.peekPendingDispatch(parentId, headerName)
    const role = classifyWorkerRole(peek?.name ?? headerName ?? '', peek?.description ?? '', false)
    const applied = await applyEffortAsync(this.ctx, agent, role, info?.signal)
    if (!applied) return
    const activeTrack = this.workers.get(sid)
    if (activeTrack && activeTrack.role !== role) {
      // onSubagentStart 已率先落地了精确角色，避免异步完成覆盖成旧角色。
      const corrected = applyEffortSync(agent, activeTrack.role)
      this.effortApplied.add(sid)
      this.appliedRoleBySession.set(sid, activeTrack.role)
      if (corrected) activeTrack.effort = corrected
      return
    }
    this.effortApplied.add(sid)
    this.appliedRoleBySession.set(sid, role)
  }

  onSubagentStart(info: any): void {
    if (!info?.id) return
    const parentId = info.parentSessionId
    const parentRoot = parentId ? this.registry.lookup(this.ctx, { session: { id: parentId } }) : null
    const canonical = parentRoot ? canonicalRoot(parentRoot) : null
    const meta = this.popPendingDispatch(parentId, info.name)
    const rawName = info.name || meta?.name || `w-${String(info.id).slice(0, 8)}`
    const name = normalizeWorkerName(rawName) || scrubInline(rawName).slice(0, 28)
    const desc = scrubInline(meta?.description ?? info.task ?? info.objective ?? '')
    const prompt = String(meta?.prompt ?? info.prompt ?? '')
    // #6：stallNotes 只用于提示词提醒，绝不再把全团新派发的 scout 强拉成 deep/high。
    const role = classifyWorkerRole(name, desc, false)
    const targetDeadEndId = role === 'refuter' ? extractTargetDeadEndId(`${name} ${desc} ${prompt.slice(0, 400)}`) : undefined
    const section = inferSection(undefined, `${desc} ${prompt.slice(0, 300)}`, name)

    const agents = getAgentsRegistry(this.ctx)
    const childAgent = getAgentById(this.ctx, info.id)
    let effort: string | null = null
    if (
      this.config.enableEffortTiering
      && childAgent
      && (!this.effortApplied.has(info.id) || this.appliedRoleBySession.get(info.id) !== role)
    ) {
      effort = applyEffortSync(childAgent, role)
      this.effortApplied.add(info.id)
      this.appliedRoleBySession.set(info.id, role)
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
      lastRealProgressAt: now,
      lastShellActivityAt: 0,
      stepsSinceLastWrite: 0,
      lastStallAlertAt: 0,
      steps: 0,
      writes: 0,
      realWrites: 0,
      extensions: 0,
      escalated: false,
      stallReported: false,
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

    this.residentWorkers.delete(info.id)
    this.workers.set(info.id, track)
    const timeoutMs = role === 'refuter'
      ? this.config.refuterTimeoutMs
      : role === 'verifier'
        ? this.config.verifierTimeoutMs
        : role === 'deep'
          ? this.config.deepWorkerTimeoutMs
          : this.config.defaultWorkerTimeoutMs
    this.scheduleHardTimer(track, timeoutMs)
    this.scheduleStallTimers(track, timeoutMs)
  }

  onSubagentEnd(info: any): void {
    if (!info?.id) return
    this.clearTimers(info.id)
    const track = this.workers.get(info.id)
    this.workers.delete(info.id)
    this.recovery.clear(info.id)
    this.loopDetector.clear(info.id)
    if (track && String(info.stopReason ?? '') !== 'aborted' && this.hasLiveTerminal(info.id)) {
      this.residentWorkers.set(info.id, {
        id: info.id,
        name: track.name,
        ...(track.section ? { section: track.section } : {}),
        role: track.role,
        hasLiveTerminal: true,
        ...(track.summary ? { summary: track.summary } : {}),
        idleSince: Date.now(),
        ...(track.storeRoot ? { storeRoot: track.storeRoot } : {}),
      })
    } else {
      this.residentWorkers.delete(info.id)
      this.effortApplied.delete(info.id)
      this.appliedRoleBySession.delete(info.id)
    }
    if (
      track?.storeRoot
      && track.realWrites === 0
      && track.steps >= 2
      && String(info.stopReason ?? '') !== 'aborted'
      && !this.hasLiveTerminal(info.id)
    ) {
      const reason = String(info.stopReason ?? 'idle')
      this.stallNotesByRoot.set(track.storeRoot, `${track.name} 未写入真实进展即退出 (${reason}, ${track.steps}步)`)
    }
  }

  /**
   * 标记「下一步需要升档」，并安排一次异步兜底消费。
   *
   * 真实 DSH 上 `agent/pre-step` 通常先到，会在组装请求前就地消费并生效；
   * 兜底任务保证在没有 pre-step 的宿主（或 pre-step 被别的插件拒绝）时
   * 档位仍然生效。
   *
   * 与 `onPreStep` 共用 `consumePendingEffort`：它保证「先成功再清空」，
   * 因此重入被拒时脏位仍在，驱动器换栅栏重试后可以真正生效；
   * 两条路径都原子地取出，`applyEffortAsync` 最多只跑一次。
   */
  private schedulePendingEffort(wid: string, role: EffortRole): void {
    if (!this.config.enableEffortTiering) return
    const track = this.workers.get(wid)
    if (!track) return
    track.pendingEffort = role
    this.driver.enqueue(wid, async () => {
      const cur = this.workers.get(wid)
      if (!cur || cur.state !== 'running') return
      const childAgent = getAgentById(this.ctx, wid)
      if (!childAgent) return
      await this.consumePendingEffort(wid, childAgent)
    }, { dedupeKey: `effort:${role}` })
  }

  /**
   * 取出并应用待生效档位。
   *
   * 关键不变量：**先应用、成功后才清空**。若 `applyEffortAsync` 抛重入错误，
   * `pendingEffort` 保持原样，驱动器换栅栏重试时仍能升档；
   * 若抛出其它错误，则清空以免脏位永久卡住（档位提升是尽力而为的优化）。
   */
  private async consumePendingEffort(sid: string, agent: any, signal?: AbortSignal): Promise<string | null> {
    const worker = this.workers.get(sid)
    if (!worker || worker.state !== 'running' || !worker.pendingEffort) return null
    if (!this.config.enableEffortTiering) return null
    const role = worker.pendingEffort
    let applied: string | null = null
    try {
      applied = await applyEffortAsync(this.ctx, agent, role, signal)
    } catch (error) {
      if (!isReentrancyRejection(error)) delete worker.pendingEffort
      throw error
    }
    // 应用成功（或宿主不支持该模型档位）：脏位可以安全清空。
    if (this.workers.get(sid)?.pendingEffort === role) delete this.workers.get(sid)!.pendingEffort
    if (applied) {
      const latest = this.workers.get(sid)
      if (latest) latest.effort = applied
    }
    return applied
  }

  /**
   * `agent/pre-step` 钩子：在请求组装前就地消费待生效档位。
   *
   * 这是 DSH 官方推荐的「事件只标状态、钩子消费」写法，天然不重入。
   */
  async onPreStep(payload: { agent?: any; signal?: AbortSignal }): Promise<void> {
    const agent = payload?.agent
    const sid = agent?.session?.id
    if (!sid) return
    const worker = this.workers.get(sid)
    if (!worker || worker.state !== 'running' || !worker.pendingEffort) return
    if (!this.config.enableEffortTiering) return
    await this.consumePendingEffort(sid, agent, payload.signal)
  }

  onSessionEvent(session: any, event: any): void {
    if (!session?.id || !event) return
    this.recovery.onEvent(session.id, event)

    const worker = this.workers.get(session.id)
    if (worker && event.type === 'step/start') {
      worker.steps += 1
      worker.stepsSinceLastWrite += 1
      if (worker.state === 'running') {
        if (
          this.config.stallSteps > 0
          && !worker.escalated
          && worker.stepsSinceLastWrite >= this.config.stallSteps
        ) {
          worker.escalated = true
          // 本方法在 session/event 同步发布链内：只标脏位，由 agent/pre-step 或驱动器消费。
          this.schedulePendingEffort(worker.id, 'stalled')
        } else if (
          this.config.stallKillSteps > 0
          && worker.writes === 0
          && worker.steps >= this.config.stallKillSteps
          && !this.isStallKillExempt(worker)
        ) {
          // 收口会 steer/abort：必须离开同步发布栈，交给单飞驱动器。
          const wid = worker.id
          this.driver.enqueue(wid, async () => {
            const cur = this.workers.get(wid)
            if (!cur || this.isStallKillExempt(cur)) return
            await this.enterConcluding(wid, 'stall')
          }, { dedupeKey: 'conclude:stall' })
        } else if (
          this.config.stallKillSteps === 0
          && this.config.stallSteps > 0
          && worker.stepsSinceLastWrite >= this.config.stallSteps * 2
          && (worker.stepsSinceLastWrite - worker.lastStallAlertAt >= this.config.stallSteps * 2)
        ) {
          worker.stallReported = true
          worker.lastStallAlertAt = worker.stepsSinceLastWrite
          const silentSteps = worker.stepsSinceLastWrite
          worker.alert = `${silentSteps}步未落盘`
          const wid = worker.id
          this.driver.enqueue(worker.parentSessionId ?? wid, async () => {
            const cur = this.workers.get(wid)
            if (!cur || cur.state !== 'running') return
            const rootAgent = this.resolveRootAgent(cur.parentSessionId ?? wid)
            if (!rootAgent || rootAgent.session?.id === wid) return
            const ageSec = Math.max(0, Math.round((Date.now() - cur.startedAt) / 1000))
            await injectCompat(
              rootAgent,
              `[LCL 干员态势上报] 干员 ${cur.name} (agent_id=${cur.id}${cur.section ? ` · ${cur.section}` : ''}) 已运行 ${ageSec}s / 连续 ${silentSteps} 步尚未调用 lcl_write 落盘。若属复杂深挖可继续放行；如需纠偏或止损，请调用 send_message(agent_id="${cur.id}") 或 interrupt_agent(agent_id="${cur.id}")。`,
              { sourceKind: 'lcl-worker-advisory', summary: '干员长程无落盘上报指挥官' },
            )
          }, { dedupeKey: `stall-report:${silentSteps}` })
        }
      }
      return
    }

    if (worker && event.type === 'tool/call') {
      const d = event.data ?? {}
      const toolName = String(d.toolName ?? d.name ?? d.call?.name ?? '')
      const rawArgs = d.arguments ?? d.input ?? d.call?.arguments
      const obs = this.loopDetector.observe(session.id, toolName, rawArgs)
      if (obs.level === 'none' && obs.streak <= 1 && worker.alert?.startsWith('重复')) {
        delete worker.alert
      }
      if (obs.level === 'warn' && worker.state === 'running') {
        worker.alert = `重复${obs.streak}次`
        const wid = worker.id
        if (!worker.escalated && this.config.enableEffortTiering) {
          worker.escalated = true
          this.schedulePendingEffort(wid, 'stalled')
        }
        this.driver.enqueue(wid, async () => {
          const cur = this.workers.get(wid)
          const childAgent = getAgentById(this.ctx, wid)
          if (!cur || cur.state !== 'running' || !childAgent) return
          await steerCompat(
            childAgent,
            `[LCL 策略纠偏] 检测到连续 ${obs.streak} 次重复同类操作（${obs.pattern ?? toolName}）。请暂停机械重复，改为换正交维度分析、查看未消费线索，或先调 lcl_write 落盘已知结论再决定下一步。`,
            { sourceKind: 'lcl-loop-warn', summary: '重复操作软纠偏' },
          )
        }, { dedupeKey: `loop-warn:${obs.streak}` })
      } else if (obs.level === 'alert' && worker.state === 'running') {
        worker.alert = `重复${obs.streak}次`
        const wid = worker.id
        this.driver.enqueue(worker.parentSessionId ?? wid, async () => {
          const cur = this.workers.get(wid)
          if (!cur || cur.state !== 'running') return
          const rootAgent = this.resolveRootAgent(cur.parentSessionId ?? wid)
          if (!rootAgent || rootAgent.session?.id === wid) return
          await injectCompat(
            rootAgent,
            `[LCL 干员异常上报] 干员 ${cur.name} (agent_id=${cur.id}${cur.section ? ` · ${cur.section}` : ''}) 已连续 ${obs.streak} 次重复同类操作（${obs.pattern ?? toolName}），累计 ${cur.steps} 步 / ${cur.writes} 写。由你裁决：若属合理枚举可继续放行；否则用 send_message(agent_id="${cur.id}") 纠偏或 interrupt_agent(agent_id="${cur.id}") 止损。`,
            { sourceKind: 'lcl-loop-advisory', summary: '干员疑似循环上报指挥官裁决' },
          )
        }, { dedupeKey: `loop-alert:${obs.streak}` })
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
    if (!agent?.session || delegationDepthOf(agent) !== 0 || !isStrictLclAgent(this.ctx, agent, Boolean(this.config.standalone))) return false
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
      expandedSections: this.getExpandedSections(canonical, events.at(-1)?.seq),
      globalPatterns: loadCrossPatterns(this.config.globalPatternsPath),
      hotEpochWindow: this.config.hotEpochWindow,
      verdicts: store.readVerdictsSync(),
      maxRefutesPerSection: this.config.maxRefutesPerSection,
      maxRefutesPerEpoch: this.config.maxRefutesPerEpoch,
    })
    const status = compiled.effectiveMeta.status
    this.syncEpochTransition(canonical, compiled.effectiveEnvEpoch)

    // 1) 权威已收口 / 已封锁：不再续命（completed 由 renderBoardFor 异步硬刹车）。
    if (status === 'completed' || status === 'blocked') {
      this.closedRoots.add(canonical)
      return false
    }
    if (!meta.autonomous) return false
    if (meta.deadlineAt && Date.now() >= Date.parse(meta.deadlineAt)) return false

    // 2) If workers are still running, give Commander full telemetry to wait, steer, or interrupt!
    if (active.length > 0) {
      const brief = active
        .map((w) => `${w.name}(id=${w.id}, ${w.steps}步/${w.writes}写${w.alert ? `, ⚠️${w.alert}` : ''})`)
        .join(', ')
      return injectCompat(
        agent,
        `[LCL 无人值守续航] 当前仍有 ${active.length} 名在跑干员：${brief}。请调用 wait_agent 等待结果，或结合复杂度与异常信号自主决定用 send_message 纠偏 / interrupt_agent 止损；目标达成前不要结束回合。`,
        { sourceKind: 'lcl-autonomous-cruise', summary: '等待在跑干员或由指挥官裁决介入' },
      )
    }

    // 进程重启/重载恢复持久化计数（避免仅靠内存归零）。
    const memZero = this.zeroProgressCruiseByRoot.get(canonical)
    let zeroCount: number = memZero ?? (typeof meta.zeroProgressCruise === 'number' ? meta.zeroProgressCruise : 0)
    if (memZero === undefined) {
      this.zeroProgressCruiseByRoot.set(canonical, zeroCount)
    }
    if (
      !this.reframesByRootEpoch.has(canonical)
      && typeof meta.reframeCount === 'number'
      && meta.reframeEpoch === compiled.effectiveEnvEpoch
    ) {
      this.reframesByRootEpoch.set(canonical, {
        epoch: compiled.effectiveEnvEpoch,
        count: meta.reframeCount,
      })
    }

    // 空转上限：任何后续注入都会消耗额度，杜绝「配额满 → 每轮都提示 → 无限空转」。
    if (zeroCount >= this.config.maxZeroProgressCruise) return false

    const bump = async (): Promise<void> => {
      zeroCount += 1
      this.zeroProgressCruiseByRoot.set(canonical, zeroCount)
      await store.recordCruiseState({ zeroProgressCruise: zeroCount })
    }

    const latestSeq = events.at(-1)?.seq ?? 0
    const advanceWithStreakGuard = async (branchKey: string): Promise<void> => {
      const prev = this.branchReminderStreakByRoot.get(canonical)
      const count = prev && prev.key === branchKey && prev.seq === latestSeq ? prev.count + 1 : 1
      this.branchReminderStreakByRoot.set(canonical, { key: branchKey, seq: latestSeq, count })
      // 正常推进前 3 次同 seq 提醒不惩罚；第 4 次仍无任何事件变化时计入空转，防止死循环。
      if (count >= 4) {
        await bump()
      }
    }

    // 3) 未通知的新驳回项：只拦截一次提醒重新推导，绝不再永久劫持后续分支 4–7。
    const notifiedSet = this.notifiedRejectedByRoot.get(canonical) ?? new Set<string>()
    const unnotifiedRejected = compiled.rejectedClaims.filter(
      (c) => !notifiedSet.has(`${compiled.effectiveEnvEpoch}:${c.event.id}`),
    )
    if (unnotifiedRejected.length > 0) {
      for (const c of unnotifiedRejected) {
        notifiedSet.add(`${compiled.effectiveEnvEpoch}:${c.event.id}`)
      }
      this.notifiedRejectedByRoot.set(canonical, notifiedSet)
      const items = unnotifiedRejected
        .slice(-3)
        .map((c) => `${c.event.id}[${c.event.section}]${c.reason ? `：${clip(c.reason, 70)}` : ''}`)
        .join('; ')
      await bump()
      return injectCompat(
        agent,
        `[LCL 驳回重查] 以下主张被独立验收或平台驳回：${items}。驳回项不计入完成，且禁止原样重交。请重新推导根因（换证据链、换请求路径、换实例数据），必要时用 lcl_write(kind="deadend") 记录被否结论。`,
        { sourceKind: 'lcl-rejected-recovery', summary: '驳回项重新推导' },
      )
    }

    // 4) 开放式全局推进（尊重模型战略选择，不强迫先打旧死路再看新线索）：
    const perSectionLimit = compiled.refuteBudget.perSectionLimit
    const needRefute = [...compiled.pendingRefutes, ...compiled.inconclusiveDeadEnds].filter((d) => {
      if (d.status === 'suspected') {
        if (d.refuteCount > 0) return false
      } else if (d.status === 'inconclusive') {
        if (d.refuteEvents.length >= 2) return false
      } else {
        return false
      }
      if (compiled.refuteBudget.remaining <= 0) return false
      const sec = compiled.sections.find((s) => s.section.toLowerCase() === d.event.section.toLowerCase())
      return (sec?.refuteCountSinceBreakthrough ?? 0) < perSectionLimit
    })
    const unconsumedAll = compiled.world.leads.filter((l) => l.status === 'unconsumed')
    const unconsumedCurrent = unconsumedAll.filter((l) => l.envEpoch === compiled.effectiveEnvEpoch)
    const unconsumedLeads =
      unconsumedCurrent.length > 0 || compiled.world.momentum.currentEpochEvents > 0
        ? unconsumedCurrent
        : unconsumedAll
    if (needRefute.length > 0 && unconsumedLeads.length > 0) {
      const leadSummary = unconsumedLeads
        .slice(0, 3)
        .map((l) => `${l.id}[${l.nodeId}·${l.kind}]`)
        .join(', ')
      const targets = needRefute.slice(0, 2).map((d) => `${d.event.id}[${d.event.section}]`).join(', ')
      await advanceWithStreakGuard(`open:${unconsumedLeads[0]!.id}:${needRefute[0]!.event.id}`)
      return injectCompat(
        agent,
        `[LCL 自主推进 · 优先选择权交给你] 当前有 ${unconsumedLeads.length} 条未消费线索（${leadSummary}）和 ${needRefute.length} 条待反证死路（${targets}）。请按全局判断决定下一步：消费线索推进节点，或先调 lcl_read(refute_id="${needRefute[0]!.event.id}") 取任务卡再派 refute-${needRefute[0]!.event.id} 破壁。`,
        { sourceKind: 'lcl-open-cruise', summary: '结合未消费线索与待反证点自主推进' },
      )
    }
    if (needRefute.length > 0) {
      const targets = needRefute.slice(0, 2).map((d) => `${d.event.id}[${d.event.section}]`).join(', ')
      await advanceWithStreakGuard(`refute:${needRefute[0]!.event.id}`)
      return injectCompat(
        agent,
        `[LCL 死路反证续航] 存在 ${needRefute.length} 条待反证/可接力死路（${targets}），剩余配额 ${compiled.refuteBudget.remaining}/${compiled.refuteBudget.perEpochLimit}（每区上限 ${perSectionLimit}）。建议先调 lcl_read(refute_id="${needRefute[0]!.event.id}") 取任务卡，再派 refute-${needRefute[0]!.event.id}（高档洁净上下文）推翻死路或接力验证。`,
        { sourceKind: 'lcl-refute-cruise', summary: '扇出死路反证子代理' },
      )
    }

    // 5) 独立验收：逐条检查未验候选与非独立自验主张 → 强制派 verifier。
    const requireIndependent = compiled.effectiveMeta.requireIndependentVerify !== false
    const isExternal = (compiled.effectiveMeta.verificationMode ?? 'self') === 'external'
    const needIndependentVerify = [
      ...compiled.candidateClaims,
      ...compiled.verifiedClaims.filter((c) => !c.independent),
    ]
    if (!isExternal && requireIndependent && needIndependentVerify.length > 0) {
      const items = needIndependentVerify
        .slice(0, 4)
        .map((c) => `${c.event.id}[${c.event.section}]`)
        .join(', ')
      await advanceWithStreakGuard(`verify:${needIndependentVerify.map((c) => c.event.id).join(',')}`)
      return injectCompat(
        agent,
        `[LCL 独立验收门禁] 存在 ${needIndependentVerify.length} 条待独立验收的候选 Flag（${items}）。请先调 lcl_read(verify_brief=true) 取任务卡，再派 verify-claims（高档）用不同路径复现；同人自验不计入完成。`,
        { sourceKind: 'lcl-verify-gate', summary: '派独立验收者复现主张' },
      )
    }

    // 6) 达标收口：验收数量已达目标且全部独立 → 提醒申请收口（external 模式只能等平台）。
    const verified = compiled.authoritative.verifiedCount
    const expected = compiled.effectiveMeta.expectedFlags
    const allVerified = compiled.currentClaims.length > 0 && compiled.candidateClaims.length === 0
    const allIndependent =
      isExternal || !requireIndependent || compiled.verifiedClaims.every((c) => c.independent)
    if (
      allIndependent
      && ((typeof expected === 'number' && verified >= expected) || (expected === undefined && allVerified))
    ) {
      await advanceWithStreakGuard(`closeout:${verified}`)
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
      const nextReframe = reframeCount + 1
      this.reframesByRootEpoch.set(canonical, {
        epoch: compiled.effectiveEnvEpoch,
        count: nextReframe,
      })
      const alive = compiled.sections
        .filter((s) => s.status === 'active' || s.status === 'refuting')
        .slice(0, 3)
        .map((s) => s.section)
        .join(', ')
      const prims = compiled.primitives.slice(-3).map((p) => `${p.id}(${p.section})`).join(', ')
      const leadTag = unconsumedLeads.length
        ? unconsumedLeads.slice(0, 3).map((l) => `${l.id}(${l.nodeId})`).join(', ')
        : '暂无'
      const gapTag = compiled.world.coverageGaps.length
        ? compiled.world.coverageGaps.slice(0, 2).map((g) => `${g.leadId}→[${g.untestedNodes.slice(0, 2).join(',')}]`).join(', ')
        : '暂无'
      zeroCount += 1
      this.zeroProgressCruiseByRoot.set(canonical, zeroCount)
      await store.recordCruiseState({
        zeroProgressCruise: zeroCount,
        reframeCount: nextReframe,
        reframeEpoch: compiled.effectiveEnvEpoch,
      })
      return injectCompat(
        agent,
        `[LCL 战局重审 #${nextReframe}] 已连续 ${zeroCount - 1} 轮无实质进展（忙碌不算进展）。停止微调旧假设，重新盘点：① 未消费线索（${leadTag}）、跨节点覆盖缺口（${gapTag}）与存活原语（${prims || '暂无'}）还有哪条未利用？② 已证伪死路的拦截行为是否暴露了旁路入口？③ 活跃面（${alive || '无'}）之外还有哪些未触碰的服务/端口？请据此重排优先级，聚焦 1–2 条最高期望的新路径深挖。`,
        { sourceKind: 'lcl-reframe', summary: '连续空转触发战局重审' },
      )
    }

    // 8) General unattended continuation bounded by consecutive zero-progress turns.
    zeroCount += 1
    this.zeroProgressCruiseByRoot.set(canonical, zeroCount)
    await store.recordCruiseState({ zeroProgressCruise: zeroCount })

    const stallNote = this.stallNotesByRoot.get(canonical)
    if (stallNote) this.stallNotesByRoot.delete(canonical)
    const flagInfo = typeof expected === 'number' ? `${verified}/${expected}` : `${verified}`
    const closeHint = isExternal
      ? '外部裁判模式下由平台裁决自动收口；确已穷举或环境缺陷不可达则调 lcl_write(kind="blocked") 止损。'
      : '全部独立验收通过后再调 lcl_write(kind="complete") 收口。'

    return injectCompat(
      agent,
      `[LCL 无人值守续航 #${zeroCount}] 目标仍为 active（验收: ${flagInfo} · Env#${compiled.effectiveEnvEpoch}），无需等待人工干预。${stallNote ? `上一波提示：${stallNote}。` : ''}请复查 [LCL 共享介质]，切换新攻击面或派 deep-*（高档）继续突破；${closeHint}`,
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
      expandedSections: this.getExpandedSections(canonical, events.at(-1)?.seq),
      globalPatterns: loadCrossPatterns(this.config.globalPatternsPath),
      hotEpochWindow: this.config.hotEpochWindow,
      verdicts: store.readVerdictsSync(),
      maxRefutesPerSection: this.config.maxRefutesPerSection,
      maxRefutesPerEpoch: this.config.maxRefutesPerEpoch,
    })

    // 权威确认收口后异步硬刹车：本方法在 session/event 同步发布链内，绝不能同步 steer/abort。
    this.syncEpochTransition(canonical, compiled.effectiveEnvEpoch)
    const sharedShells = this.getSharedShells(canonical)
    const residentWorkers = this.getResidentWorkers(canonical)
    const status = compiled.effectiveMeta.status
    if (
      status !== 'active'
      && (active.length > 0 || residentWorkers.length > 0 || sharedShells.some((s) => s.status === 'alive'))
    ) {
      this.closedRoots.add(canonical)
      // 本方法常在同步发布链内被调用：硬刹车必须离开当前栈。
      this.driver.enqueue(`campaign:${canonical}`, async () => {
        await this.triggerHardStop(canonical, agent)
      }, { dedupeKey: 'hardstop' })
    }

    const depth = delegationDepthOf(agent)
    const pct = contextPercentCompat(this.ctx, agent?.session)
    if (depth === 0) this.recovery.observePressure(agent?.session?.id, pct)
    if (depth === 0 && agent?.session?.id && this.recovery.hasPending(agent.session.id)) {
      return ''
    }
    const focusNode = depth > 0 && agent?.session?.id ? this.workers.get(agent.session.id)?.section : undefined
    let kbHintLine: string | undefined
    if (this.config.enableKbHints !== false && compiled.effectiveMeta.status === 'active') {
      const recentTexts = (
        focusNode
          ? events.filter((e) => (e.nodeId ?? e.section).toLowerCase() === focusNode.toLowerCase()).slice(-6)
          : events.slice(-8)
      ).map((e) => `${e.section} ${e.text}`)
      const kbBlob = [
        compiled.effectiveMeta.goal,
        compiled.effectiveMeta.targetHint ?? '',
        ...compiled.pendingRefutes.slice(0, 3).map((d) => `${d.event.section} ${d.event.text}`),
        ...recentTexts,
      ].join('\n')
      const hints = suggestKbHints(kbBlob, {
        ...(this.config.kbDir !== undefined ? { kbDir: this.config.kbDir } : {}),
        maxHints: 3,
      })
      kbHintLine = formatKbHintLine(hints) || undefined
    }
    return renderBoard({
      compiled,
      activeWorkers: active,
      sharedShells,
      residentWorkers,
      depth,
      contextPct: pct,
      focusNode,
      kbHintLine,
    })
  }

  /** 上下文压缩后的结构化无损自动恢复注入（v1.0 不再截断 state.md 前 1800 字）。 */
  renderRecoveryFor(agent: any): string {
    if (delegationDepthOf(agent) !== 0 || !agent?.session?.id) return ''
    if (!this.recovery.consume(agent.session.id)) return ''
    const storeRoot = this.registry.resolveStorePathSync(this.ctx, agent)
    if (!storeRoot) return ''
    const canonical = canonicalRoot(storeRoot) ?? storeRoot
    const store = new LclStore(canonical)
    const meta = store.readMetaSync()
    if (!meta) {
      return [
        '[LCL 压缩无损恢复] 检测到上下文刚刚发生压缩。你处于无人值守自主模式，请依据下方信息继续推进（切勿从零重探或停下来问人工）：',
        '(尚无事件，请先检查目标并派发侦察干员)',
      ].join('\n')
    }
    const events = store.readEventsSync()
    const compiled = compileSynapticMemory({
      meta,
      events,
      activeWorkers: this.getActiveWorkers(canonical),
      expandedSections: this.getExpandedSections(canonical, events.at(-1)?.seq),
      globalPatterns: loadCrossPatterns(this.config.globalPatternsPath),
      hotEpochWindow: this.config.hotEpochWindow,
      verdicts: store.readVerdictsSync(),
      maxRefutesPerSection: this.config.maxRefutesPerSection,
      maxRefutesPerEpoch: this.config.maxRefutesPerEpoch,
    })
    return renderRecoverySnapshot(compiled, 4500, this.getSharedShells(canonical))
  }
}
