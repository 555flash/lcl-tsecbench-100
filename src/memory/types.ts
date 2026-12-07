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
  forbiddenTargets?: string[]
  /** 领域无关的声明式边界规则（由外部驱动/用户按场景注入，与 guard/lcl_write/world 共享单一事实源）。 */
  scopeRules?: ScopeRule[]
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
  zeroProgressCruise?: number
  reframeCount?: number
  reframeEpoch?: number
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
  /** v1.0 工作记忆增量字段（全部可选，兼容历史账本）。 */
  nodeId?: string
  viaNodeId?: string
  nodeStatus?: NodeStatus
  invalidateId?: string
  invalidateIds?: string[]
  consumeId?: string
  consumeIds?: string[]
  leadKind?: LeadKind
  fullTextArchived?: boolean
  /** v1.5 领域无关实体图谱与视点归属增量字段（全部可选，100% 向后兼容）。 */
  objectType?: string
  context?: string
  parentObject?: string
  aliasOf?: string
  objectScope?: ObjectScope
  coverageStatus?: ObjectCoverage
}

export type ScopeRuleEffect = 'allow' | 'deny' | 'require_context' | 'mark_infra'

export type ScopeMatcher =
  | { kind: 'exact'; value: string }
  | { kind: 'prefix'; value: string }
  | { kind: 'suffix'; value: string }
  | { kind: 'regex'; pattern: string; flags?: string }
  | { kind: 'cidr'; cidr: string }
  | { kind: 'inherited_from'; requireCapability?: boolean }

export interface ScopeRule {
  id?: string
  effect: ScopeRuleEffect
  /** 规则生效的观测视点（如 ["root"]、["via:*"]、["*"]；省略等同全视点）。 */
  contexts?: string[]
  matcher: ScopeMatcher
  reason?: string
  /** 可选绑定到特定环境纪元（env_reset 后旧纪元规则自动失效）。 */
  envEpoch?: number
}

export type ObjectScope = 'root' | 'in_scope' | 'infra' | 'quarantined'
export type ObjectCoverage = 'unexplored' | 'active' | 'exhausted'
export type ObjectRelationKind = 'contains' | 'reaches' | 'derives' | 'aliases'

export interface ObjectLocator {
  context: string
  key: string
  canonical: string
  envEpoch: number
  stale?: boolean
}

export interface GraphEdge {
  from: string
  to: string
  rel: ObjectRelationKind
  context: string
  evidenceId: string
  mechanism?: string
  envEpoch: number
}

export interface GraphObject {
  /** 稳定短句柄（o01, o02, ...），跨 envEpoch 不变。 */
  id: string
  /** 开放实体类型标签（host / service / bucket / binary / module / entity 等，不做枚举锁定）。 */
  type: string
  label: string
  scope: ObjectScope
  coverage: ObjectCoverage
  primaryKey: string
  locators: ObjectLocator[]
  capabilities: string[]
  leads: string[]
  verifiedClaims: number
  confirmedDeadCount: number
  lastSeq: number
  envEpoch: number
  summary: string
  quarantineReason?: string
}

export interface EntityGraph {
  effectiveEnvEpoch: number
  objects: GraphObject[]
  edges: GraphEdge[]
  /** `(context|canonicalLower) -> objectId` 快速索引，供写侧与读侧 O(1) 解析。 */
  byLocator: Record<string, string>
  rules: ScopeRule[]
}

export type NodeStatus = 'discovered' | 'active' | 'blocked' | 'exhausted' | 'done'
export type CapabilityStatus = 'active' | 'invalidated'
export type LeadStatus = 'unconsumed' | 'consumed' | 'dead'
export type LeadKind = 'credential' | 'key' | 'config' | 'artifact' | 'endpoint'

export interface WorldNode {
  id: string
  label: string
  status: NodeStatus
  parentNodeId?: string
  activeCapabilities: string[]
  unconsumedLeads: string[]
  confirmedDeadCount: number
  lastSeq: number
  envEpoch: number
  summary: string
}

export interface WorldCapability {
  id: string
  nodeId: string
  summary: string
  status: CapabilityStatus
  invalidatedBy?: string
  invalidatedReason?: string
  reusableAcrossEpochs: boolean
  raw?: string
  envEpoch: number
}

export interface WorldLead {
  id: string
  nodeId: string
  kind: LeadKind
  summary: string
  status: LeadStatus
  consumedBy?: string
  consumedNote?: string
  triedNodes?: string[]
  raw?: string
  envEpoch: number
}

export interface CoverageGap {
  leadId: string
  kind: LeadKind
  summary: string
  originNodeId: string
  untestedNodes: string[]
  /** 可选规范实体句柄列表（如 lcl://obj/o03），供 lcl://matrix 展示。 */
  untestedObjectIds?: string[]
}

export interface WorldMomentum {
  lastBreakthroughAt: string | null
  lastBreakthroughSeq: number
  lastEventAt: string | null
  eventsSinceBreakthrough: number
  currentEpochEvents: number
  activeNodes: number
  activeCapabilities: number
  unconsumedCurrentLeads: number
}

export interface WorkingState {
  effectiveEnvEpoch: number
  nodes: WorldNode[]
  capabilities: WorldCapability[]
  leads: WorldLead[]
  coverageGaps: CoverageGap[]
  invalidatedEventIds: string[]
  momentum: WorldMomentum
  /** v1.5 领域无关的规范实体与视点关系图（lcl://graph · lcl://obj/<id> · lcl://matrix 的唯一投影）。 */
  graph: EntityGraph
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
  realWrites?: number
  summary?: string
  alert?: string
  targetDeadEndId?: string
}

export interface SharedShellView {
  id: string
  /** 底层为原生 tmux 会话时暴露真实 tmux session 名，干员可直接用原生 bash `tmux` 接管。 */
  tmuxSession?: string
  node?: string
  status: 'alive' | 'exited'
  pid?: number
  command?: string
  summary?: string
  createdBy: string
  startedAt: number
  lastUsedAt: number
  lastLine?: string
  exitCode?: number | null
}

export interface ResidentWorkerView {
  id: string
  name: string
  section?: string
  role: WorkerRole
  hasLiveTerminal: boolean
  summary?: string
  idleSince: number
}

export interface DeadEndStatus {
  event: LclEvent
  status: 'suspected' | 'refuting' | 'broken' | 'confirmed' | 'inconclusive'
  refuteCount: number
  refuteEvents: LclEvent[]
  refuterWorker?: string
}

/** 一条「候选 → 已验证 / 已驳回 / 已替代」的交付物主张。 */
export type ClaimStatus = 'candidate' | 'verified' | 'rejected' | 'superseded' | 'stale'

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
  supersededClaims: ResolvedClaim[]
  staleClaims: ResolvedClaim[]
  primitives: LclEvent[]
  refuteBudget: RefuteBudgetView
  hasIndependentVerify: boolean
  /** 上一纪元的结论摘要（仅作情报，不计入当前目标）。 */
  priorEpochSummary: string
  authoritative: AuthoritativeProgress
  world: WorkingState
}

export interface LclConfig {
  defaultWorkerTimeoutMs: number
  deepWorkerTimeoutMs: number
  refuterTimeoutMs: number
  verifierTimeoutMs: number
  concludeGraceMs: number
  defaultCommandTimeoutSec: number
  commandTimeoutSec: number
  stallSteps: number
  stallKillSteps: number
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
  verdictGatewayUrl?: string
  verdictGatewayToken?: string
  forbiddenPaths?: string[]
  forbiddenTargets?: string[]
  scopeRules?: ScopeRule[]
  /** 离线渗透知识库目录覆盖（'off'/'none' 表示禁用；默认使用内置 kb/）。 */
  kbDir?: string
  /** 是否在看板与反证任务卡中按指纹附带 1 行离线技法推荐（默认 true）。 */
  enableKbHints?: boolean
  /**
   * 独立极简 profile（cordis.minimal.patch.yml）根树直挂模式：
   * 没有 agentPresets 注册表，因此严格身份判定允许「无 preset 头」的根 agent。
   */
  standalone?: boolean
}

export const DEFAULT_LCL_CONFIG: LclConfig = {
  // 不对复杂多阶段渗透设死时间/步数上限（0 = 无限）；仅保留循环检测与指挥官编排治理。
  defaultWorkerTimeoutMs: 0,
  deepWorkerTimeoutMs: 0,
  refuterTimeoutMs: 0,
  verifierTimeoutMs: 0,
  concludeGraceMs: 30_000,
  defaultCommandTimeoutSec: 90,
  commandTimeoutSec: 0,
  stallSteps: 12,
  stallKillSteps: 0,
  stallMs: 0,
  // 忙碌不再算进展，因此巡航上限必须收紧（v0.1 的 24 会容忍 24 轮空转）。
  maxZeroProgressCruise: 18,
  hotEpochWindow: 6,
  enableEffortTiering: true,
  maxRefutesPerSection: 2,
  maxRefutesPerEpoch: 6,
  reframeTriggerTurns: 3,
  maxReframesPerEpoch: 2,
  requireIndependentVerify: true,
  enableKbHints: true,
}
