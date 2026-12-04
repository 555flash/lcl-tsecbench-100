/**
 * src/memory/types.ts — LCL 极简核心数据类型（无损事件账本 + 神经元激活态 + 3 态物理生命周期）。
 */

export type LclEventKind = 'finding' | 'cred' | 'deadend' | 'refute' | 'flag' | 'complete'

export type FlagStatus = 'recorded' | 'submitted' | 'rejected'

export type RefuteOutcome = 'broken' | 'confirmed'

export type SectionStatus = 'active' | 'refuting' | 'confirmed_dead' | 'dormant' | 'cleared'

export type WorkerLifecycleState = 'running' | 'concluding' | 'stopped'

export interface LclMeta {
  version: 1
  goal: string
  scope?: string
  expectedFlags?: number
  autonomous: boolean
  status: 'active' | 'completed'
  ownerSession?: string
  forbiddenPaths?: string[]
  execHost?: string
  startedAt: string
  deadlineAt?: string
  completedAt?: string
  epoch: number
}

export interface LclEvent {
  id: string
  seq: number
  ts: string
  worker: string
  kind: LclEventKind
  section: string
  text: string
  tags: string[]
  raw?: string
  refuteEligible?: boolean
  refuteReason?: string
  targetEventId?: string
  outcome?: RefuteOutcome
  flagValue?: string
  flagStatus?: FlagStatus
}

export interface CrossPattern {
  id: string
  challenge: string
  fingerprints: string[]
  summary: string
  ts: string
}

export interface ActiveWorkerView {
  id: string
  name: string
  state: WorkerLifecycleState
  section?: string
  role: 'scout' | 'worker' | 'deep' | 'refuter'
  effort?: string | null
  startedAt: number
  steps: number
  writes: number
  summary?: string
  targetDeadEndId?: string
}

export interface DeadEndStatus {
  event: LclEvent
  status: 'suspected' | 'refuting' | 'broken' | 'confirmed'
  refuteCount: number
  refuteEvents: LclEvent[]
  refuterWorker?: string
}

export interface CompiledSection {
  section: string
  status: SectionStatus
  reactivatedBy?: string
  events: LclEvent[]
  deadEnds: DeadEndStatus[]
  flags: LclEvent[]
  creds: LclEvent[]
  tags: string[]
  lastSeq: number
  activeWorkers: ActiveWorkerView[]
}

export interface CompiledMemory {
  meta: LclMeta
  events: LclEvent[]
  sections: CompiledSection[]
  pendingRefutes: DeadEndStatus[]
  confirmedDeadEnds: DeadEndStatus[]
  flags: LclEvent[]
  matchedPatterns: CrossPattern[]
}

export interface LclConfig {
  defaultWorkerTimeoutMs: number
  deepWorkerTimeoutMs: number
  refuterTimeoutMs: number
  concludeGraceMs: number
  commandTimeoutSec: number
  stallSteps: number
  stallMs: number
  maxZeroProgressCruise: number
  hotEpochWindow: number
  enableEffortTiering: boolean
  globalPatternsPath?: string
}

export const DEFAULT_LCL_CONFIG: LclConfig = {
  defaultWorkerTimeoutMs: 180_000,
  deepWorkerTimeoutMs: 240_000,
  refuterTimeoutMs: 120_000,
  concludeGraceMs: 25_000,
  commandTimeoutSec: 90,
  stallSteps: 6,
  stallMs: 90_000,
  maxZeroProgressCruise: 24,
  hotEpochWindow: 6,
  enableEffortTiering: true,
}
