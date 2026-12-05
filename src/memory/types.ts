/**
 * src/memory/types.ts — LCL 极简核心数据类型（无损事件账本 + 神经元激活态 + 3 态物理生命周期）。
 *
 * v0.2 设计铁律：充分信任模型去探索，绝不信任模型独自宣布胜利。
 * 因此数据层把「知识」与「瞬态状态」拆开：primitive / cred / 已验证漏洞链跨纪元持久，
 * flag / session / ip 只在当前环境纪元（envEpoch）内有效；完成态必须由权威来源确认。
 */

export type LclEventKind =
  | 'finding'
  | 'cred'
  | 'deadend'
  | 'refute'
  | 'flag'
  | 'complete'
  | 'primitive'
  | 'claim'
  | 'verify'
  | 'env_reset'
  | 'blocked'

/** 本地记录 → 已提交 → 平台接受 / 平台驳回。只有 verified 才计入目标。 */
export type FlagStatus = 'candidate' | 'submitted' | 'verified' | 'rejected' | 'stale'

export type RefuteOutcome = 'broken' | 'confirmed' | 'inconclusive'

export type SectionStatus = 'active' | 'refuting' | 'confirmed_dead' | 'dormant' | 'cleared'

export type WorkerLifecycleState = 'running' | 'concluding' | 'stopped'

export type VerificationMode = 'self' | 'external'

export type CampaignStatus = 'active' | 'completed' | 'blocked'

export type WorkerRole = 'scout' | 'worker' | 'deep' | 'refuter' | 'verifier'

/** 外部裁判回执：唯一能改变「是否真的完成」的真值来源。 */
export type LclVerdictType = 'env_reset' | 'claim_verdict' | 'campaign_status'

export interface LclVerdictRecord {
  type: LclVerdictType
  ts: string
  /** env_reset：新纪元编号；campaign_status：仅作参考。 */
  envEpoch?: number
  /** claim_verdict：被判定的 Flag 明文。 */
  flag?: string
  /** claim_verdict：单条 Flag 的裁决结果。 */
  accepted?: boolean
  reason?: string
  /** claim_verdict：平台当前已接受数量 / 期望数量。 */
  verifiedCount?: number
  expectedCount?: number
  /** campaign_status：权威战役状态。 */
  status?: CampaignStatus
  source?: string
}

export interface AuthoritativeProgress {
  /** 权威来源已接受的 Flag 数（external 模式下来自平台）。 */
  verifiedCount: number
  expectedCount?: number
  /** 权威来源是否宣布战役完成。 */
  completed: boolean
  blocked: boolean
  blockedReason?: string
  lastVerdictAt?: string
  source: VerificationMode
}

export interface LclMeta {
  version: 1 | 2
  goal: string
  scope?: string
  expectedFlags?: number
  autonomous: boolean
  status: CampaignStatus
  ownerSession?: string
  forbiddenPaths?: string[]
  execHost?: string
  startedAt: string
  deadlineAt?: string
  completedAt?: string
  epoch: number
  /** 环境纪元：容器/实例重建即 +1。Flag、IP、Session 均只在当前纪元有效。 */
  envEpoch?: number
  verificationMode?: VerificationMode
  requireIndependentVerify?: boolean
  blockedReason?: string
  targetHint?: string
  authoritative?: AuthoritativeProgress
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
  /** 事件所属环境纪元；缺失时视为 meta.envEpoch。 */
  envEpoch?: number
  /** claim/verify 事件的裁决结果。 */
  verifyOutcome?: 'verified' | 'rejected' | 'inconclusive'
  verdictReason?: string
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
  role: WorkerRole
  effort?: string | null
  startedAt: number
  steps: number
  writes: number
  summary?: string
  targetDeadEndId?: string
}

export interface DeadEndStatus {
  event: LclEvent
  status: 'suspected' | 'refuting' | 'broken' | 'confirmed' | 'inconclusive'
  refuteCount: number
  refuteEvents: LclEvent[]
  refuterWorker?: string
}

/** 一条「候选 → 已验证 / 已驳回」的交付物主张。 */
export type ClaimStatus = 'candidate' | 'verified' | 'rejected' | 'stale'

export interface ResolvedClaim {
  /** 主张标识：优先 Flag 明文，否则事件 id。 */
  key: string
  event: LclEvent
  status: ClaimStatus
  reason?: string
  verifiedAt?: string
  /** 是否由独立验收者或外部裁判确认。 */
  independent: boolean
}

export interface RefuteBudgetView {
  perSectionLimit: number
  perEpochLimit: number
  usedInEpoch: number
  /** 当前允许派发反证的剩余额度；0 表示配额耗尽，应改为重审战局。 */
  remaining: number
}

export interface CompiledSection {
  section: string
  status: SectionStatus
  reactivatedBy?: string
  events: LclEvent[]
  deadEnds: DeadEndStatus[]
  flags: LclEvent[]
  creds: LclEvent[]
  primitives: LclEvent[]
  claims: ResolvedClaim[]
  tags: string[]
  lastSeq: number
  activeWorkers: ActiveWorkerView[]
  refuteCountSinceBreakthrough: number
  inconclusiveDeadEnds: DeadEndStatus[]
}

export interface CompiledMemory {
  meta: LclMeta
  events: LclEvent[]
  sections: CompiledSection[]
  pendingRefutes: DeadEndStatus[]
  confirmedDeadEnds: DeadEndStatus[]
  inconclusiveDeadEnds: DeadEndStatus[]
  flags: LclEvent[]
  matchedPatterns: CrossPattern[]
  /** 经外部裁决对账后的有效 meta（status / envEpoch / authoritative）。 */
  effectiveMeta: LclMeta
  effectiveEnvEpoch: number
  claims: ResolvedClaim[]
  currentClaims: ResolvedClaim[]
  verifiedClaims: ResolvedClaim[]
  candidateClaims: ResolvedClaim[]
  rejectedClaims: ResolvedClaim[]
  staleClaims: ResolvedClaim[]
  primitives: LclEvent[]
  refuteBudget: RefuteBudgetView
  hasIndependentVerify: boolean
  /** 上一纪元的结论摘要（仅作情报，不计入当前目标）。 */
  priorEpochSummary: string
  authoritative: AuthoritativeProgress
}

export interface LclConfig {
  defaultWorkerTimeoutMs: number
  deepWorkerTimeoutMs: number
  refuterTimeoutMs: number
  verifierTimeoutMs: number
  concludeGraceMs: number
  commandTimeoutSec: number
  stallSteps: number
  stallMs: number
  maxZeroProgressCruise: number
  hotEpochWindow: number
  enableEffortTiering: boolean
  globalPatternsPath?: string
  maxRefutesPerSection: number
  maxRefutesPerEpoch: number
  reframeTriggerTurns: number
  maxReframesPerEpoch: number
  requireIndependentVerify: boolean
}

export const DEFAULT_LCL_CONFIG: LclConfig = {
  defaultWorkerTimeoutMs: 180_000,
  deepWorkerTimeoutMs: 240_000,
  refuterTimeoutMs: 120_000,
  verifierTimeoutMs: 150_000,
  concludeGraceMs: 25_000,
  commandTimeoutSec: 90,
  stallSteps: 6,
  stallMs: 90_000,
  // 忙碌不再算进展，因此巡航上限必须收紧（v0.1 的 24 会容忍 24 轮空转）。
  maxZeroProgressCruise: 18,
  hotEpochWindow: 6,
  enableEffortTiering: true,
  maxRefutesPerSection: 2,
  maxRefutesPerEpoch: 6,
  reframeTriggerTurns: 3,
  maxReframesPerEpoch: 2,
  requireIndependentVerify: true,
}
