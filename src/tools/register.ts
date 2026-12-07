/**
 * src/tools/register.ts — LCL 极简 3 工具接口（lcl_write / lcl_read / lcl_shell），零摩擦参数容错。
 *
 * v0.2：模型写入的一切主张都是「候选」。只有外部裁判回执或独立验收者能把它变成 verified；
 * 收口（complete）只是申请，收口被拒会明确回传原因。
 */
import path from 'node:path'
import { probeEnvironment, renderEnvCategory, renderEnvOverview, renderEnvSearch, renderLclHelp } from '../memory/env.js'
import { formatKbList, formatKbSearchResult, readKbEntry } from '../memory/kb.js'
import { normalizeScopeRules } from '../memory/scope.js'
import { appendCrossPattern, LclStore, loadCrossPatterns } from '../memory/store.js'
import { clip, compileSynapticMemory, renderStateMarkdown, scrubInline } from '../memory/synapse.js'
import type { FlagStatus, LclEventKind, LeadKind, NodeStatus, ObjectCoverage, ObjectScope, RefuteOutcome } from '../memory/types.js'
import { parseLclUri } from '../memory/uri.js'
import { submitToVerdictGateway } from '../memory/verdict-gateway.js'
import {
  renderGraphMarkdown,
  renderMatrixMarkdown,
  renderObjectMarkdown,
  renderScopeMarkdown,
  renderWorldMarkdown,
  resolveGraphObject,
} from '../memory/world.js'
import { delegationDepthOf } from '../runtime/dsh-adapter.js'
import type { OverrideTracker } from '../runtime/guard.js'
import type { LclLifecycleEngine } from '../runtime/lifecycle.js'
import { buildRefuterBrief, buildVerifierBrief } from '../runtime/refuter.js'
import { noteKnownLclRoot } from '../runtime/hub.js'
import { type LclSessionRegistry } from '../runtime/registry.js'
import type { SharedShellSignal } from '../runtime/shell-pool.js'

const VALID_WRITE_KINDS = new Set([
  'init', 'reopen', 'override', 'finding', 'cred', 'deadend', 'refute', 'flag',
  'complete', 'primitive', 'claim', 'verify', 'env_reset', 'blocked',
])

const WRITE_KIND_ENUM = [
  'finding', 'cred', 'primitive', 'deadend', 'refute', 'flag',
  'verify', 'init', 'complete', 'blocked', 'env_reset', 'reopen', 'override',
]
const EXTERNAL_WRITE_KIND_ENUM = [
  'finding', 'cred', 'primitive', 'deadend', 'refute', 'flag',
  'init', 'blocked', 'override',
]

function textOut(schemaNote?: string) {
  return {
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['ok', 'message'],
      properties: {
        ok: { type: 'boolean', description: '是否成功' },
        message: { type: 'string', description: schemaNote ?? '面向模型的结果文本' },
      },
    },
    render: (_args: unknown, value: { message?: string } | null | undefined) => [
      { type: 'text', text: String(value?.message ?? '') },
    ],
  }
}

/** 反证结论推断：先判「没跑完」，再判「确认死路」，最后才当成破壁。 */
function inferRefuteOutcome(text: string): RefuteOutcome {
  if (/inconclusive|未跑完|没跑完|未能(?:完成|验证)|卡在|受限|超时|无法继续|环境限制|权限不足/i.test(text)) {
    return 'inconclusive'
  }
  if (/确认死路|不可绕过|物理不可|confirmed|impossible|no\s+bypass/i.test(text)) return 'confirmed'
  return 'broken'
}

/** 验收结论推断：同样先判「没跑完」，再判驳回，最后才当成复现通过。 */
function inferVerifyOutcome(text: string): 'verified' | 'rejected' | 'inconclusive' {
  if (/inconclusive|未跑完|没跑完|无法验证|未能验证|卡在|受限|超时|环境限制/i.test(text)) return 'inconclusive'
  if (/驳回|无法复现|复现失败|rejected|not\s+reproduc\w*|mismatch|不一致/i.test(text)) return 'rejected'
  return 'verified'
}

export function registerLclTools({
  ctx,
  registry,
  lifecycle,
  overrides,
}: {
  ctx: any
  registry: LclSessionRegistry
  lifecycle: LclLifecycleEngine
  overrides: OverrideTracker
}): void {
  let initCwd = process.cwd()
  try {
    initCwd = ctx?.workingDirectory?.get?.() || process.cwd()
  } catch {
    initCwd = process.cwd()
  }
  const bootExternal =
    Boolean(lifecycle.config.verdictGatewayUrl)
    || new LclStore(path.join(initCwd, '.lcl')).readMetaSync()?.verificationMode === 'external'

  // Tool 1: lcl_write — single zero-friction write primitive
  ctx.tools.register({
    name: 'lcl_write',
    description:
      bootExternal
        ? '写入 LCL 无损共享介质（.lcl/）。常用写入：finding / cred / primitive / deadend（命中硬防御自动入反证队列）/ refute / flag（即时同步平台裁决）；管理：init / blocked / override。缺省字段自动推断。'
        : '写入 LCL 无损共享介质（.lcl/）。常用写入：finding（发现）/ cred（凭据与线索）/ primitive（漏洞原语）/ '
          + 'deadend（死路，命中硬防御自动入反证队列）/ refute（反证）/ flag（候选 Flag）。'
          + '验收与指挥官管理：verify / init / complete / blocked / env_reset / reopen / override。缺省字段自动推断。',
    parameters: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: bootExternal ? EXTERNAL_WRITE_KIND_ENUM : WRITE_KIND_ENUM,
          description: '写入类型（默认 finding；传入 flag 参数时自动视为 flag）。',
        },
        text: { type: 'string', description: '高密度实证结论（路径、参数、状态码、关键响应、凭据、失败姿势或目标描述）。' },
        node: { type: 'string', description: '可选目标实体句柄或定位符（推荐 lcl://obj/o01 或原始定位符；省略自动推断）。' },
        via_node: { type: 'string', description: '可选上游跳板/来源实体（如 lcl://obj/o01），自动建立 reaches 有向边与派生视点。' },
        context: { type: 'string', description: '可选观测命名空间/视点（如 root、via:o01、fs:o01、tenant:A；省略时按 via_node 自动推导）。' },
        parent: { type: 'string', description: '可选父实体句柄（如 lcl://obj/o01），自动建立 contains 层级归属边。' },
        alias_of: { type: 'string', description: '可选既有实体句柄（如 lcl://obj/o01），把当前定位符显式归并为该实体的别名（多网卡/多路径）。' },
        object_type: { type: 'string', description: '可选开放实体类型标签（如 host、service、bucket、binary、module）。' },
        object_scope: { type: 'string', enum: ['infra', 'quarantined'], description: '可选显式标记非目标基础设施（infra）或隔离区对象（quarantined）。' },
        coverage_status: { type: 'string', enum: ['unexplored', 'active', 'exhausted'], description: '可选显式更新该实体的探索覆盖状态。' },
        scope_rules: { type: 'array', items: { type: 'object' }, description: 'kind="init" 时的可选声明式边界规则（ScopeRule[]）。' },
        raw: { type: 'string', description: '可选 .lcl/raw/ 下的原始长输出相对路径。' },
        flag: { type: 'string', description: 'kind="flag" 时的 Flag 原文（也可写在 text 里自动提取，本纪元内幂等去重）。' },
        target_id: { type: 'string', description: 'kind="refute"/"verify" 时指向目标事件 id（如 e004）。' },
        outcome: {
          type: 'string',
          enum: ['broken', 'confirmed', 'inconclusive', 'verified', 'rejected'],
          description:
            'kind="refute"：broken=找到活路，confirmed=双证真死路，inconclusive=没跑完需接力；kind="verify"：verified=复现通过，rejected=驳回，inconclusive=未完成核验。',
        },
        consume_id: { type: 'string', description: '可选将已消化利用的线索 id 标为已消费（支持单条或逗号分隔批量，如 "e017,e023"）。' },
        invalidate_id: { type: 'string', description: '可选将已证伪/过时的旧原语、线索、finding 或 deadend 标为失效退场（支持逗号分隔批量，如 "e018,e020"）。' },
        scope: { type: 'string', description: 'kind="init" 时的授权范围描述。' },
        expected_flags: { type: 'integer', description: 'kind="init" 时的预期 Flag 数量。' },
        total_minutes: { type: 'number', description: 'kind="init" 时的可选总时间预算（分钟）。' },
        autonomous: { type: 'boolean', description: 'kind="init" 时是否无人值守持续运行（默认 true）。' },
        forbidden_paths: { type: 'array', items: { type: 'string' }, description: 'kind="init" 时的可选禁区路径列表。' },
        target_hint: { type: 'string', description: 'kind="init" 时的可选目标入口或线索。' },
        store: { type: 'string', description: '可选指定战役目录或 .lcl 路径（通常省略自动绑定）。' },
      },
      required: ['text'],
    },
    output: textOut(),
    async execute(args: any, exec: any) {
      const agent = exec?.agent
      const rawKind = String(args?.kind ?? 'finding').trim().toLowerCase()
      let kind = VALID_WRITE_KINDS.has(rawKind) ? rawKind : 'finding'
      if (typeof args?.flag === 'string' && args.flag.trim() && kind !== 'flag' && kind !== 'claim') {
        kind = 'flag'
      }
      const text = String(args?.text ?? args?.flag ?? '').trim()

      if (kind === 'override') {
        if (delegationDepthOf(agent) !== 0) {
          return { ok: false, message: '仅指挥官可申请 override 临时放行。' }
        }
        overrides.grant(agent?.session?.id, text || 'commander-override')
        return { ok: true, message: `已授予指挥官一次性 override 放行许可（5 分钟有效）：${clip(text || 'emergency', 80)}` }
      }

      const storePath = await registry.resolveStorePath(ctx, args?.store, agent, kind === 'init')
      const store = new LclStore(storePath)
      noteKnownLclRoot(store.root)

      if (kind === 'init') {
        const ownerSession = agent ? registry.rootKeyOf(ctx, agent) : null
        const initScopeRules = normalizeScopeRules(args?.scope_rules)
        const meta = await store.init({
          goal: text || '自主任务目标',
          ...(typeof args?.scope === 'string' && args.scope.trim() ? { scope: args.scope } : {}),
          ...(typeof args?.expected_flags === 'number' ? { expectedFlags: args.expected_flags } : {}),
          ...(typeof args?.total_minutes === 'number' ? { totalMinutes: args.total_minutes } : {}),
          autonomous: args?.autonomous !== false,
          ...(ownerSession ? { ownerSession } : {}),
          ...(Array.isArray(args?.forbidden_paths) ? { forbiddenPaths: args.forbidden_paths.map(String) } : {}),
          ...(initScopeRules ? { scopeRules: initScopeRules } : {}),
          ...(typeof args?.target_hint === 'string' && args.target_hint.trim() ? { targetHint: args.target_hint } : {}),
        })
        if (agent) registry.bind(ctx, agent, store.root)
        lifecycle.markCampaignActive(store.root)
        const mode = meta.verificationMode === 'external' ? '外部裁判（平台裁决）' : '独立验收'
        return {
          ok: true,
          message: `LCL 共享介质已初始化（${store.root}）· 模式: ${meta.autonomous ? '无人值守自动续航' : '交互式'} · 验收: ${mode} · 目标: ${meta.goal}${meta.expectedFlags ? ` · 预期交付物: ${meta.expectedFlags}` : ''}`,
        }
      }

      if (kind === 'reopen') {
        try {
          const meta = await store.reopen(text, { authority: false })
          if (agent) registry.bind(ctx, agent, store.root)
          lifecycle.markCampaignActive(store.root)
          return { ok: true, message: `已重新激活 LCL 战役（epoch=${meta.epoch}），恢复无人值守推进。` }
        } catch (error: any) {
          return { ok: false, message: error?.message ?? 'reopen 被拒：仅权威端可重新打开已锁定战役。' }
        }
      }

      if (kind === 'env_reset') {
        try {
          const meta = await store.resetEnvironment(text || 'manual env reset', { authority: false })
          if (agent) registry.bind(ctx, agent, store.root)
          lifecycle.markCampaignActive(store.root)
          return {
            ok: true,
            message: `已切换到环境纪元 Env#${meta.envEpoch ?? 0}。旧纪元的 Flag 自动失效（仅作情报），凭据与原语保留可复用；请重新确认当前实例的可达面。`,
          }
        } catch (error: any) {
          return { ok: false, message: error?.message ?? '外部裁判模式下环境纪元由驱动自动推进，无需手动调用 env_reset。' }
        }
      }

      const worker = registry.workerOf(ctx, agent, typeof args?.worker === 'string' ? args.worker : undefined)
      const activeWorkers = lifecycle.getActiveWorkers(store.root)
      const globalPatterns = loadCrossPatterns(lifecycle.config.globalPatternsPath)

      let outcome: RefuteOutcome | undefined
      if (kind === 'refute') {
        outcome =
          args?.outcome === 'broken' || args?.outcome === 'confirmed' || args?.outcome === 'inconclusive'
            ? args.outcome
            : inferRefuteOutcome(text)
      }
      const verifyOutcome =
        kind === 'verify'
          ? args?.verify_outcome === 'verified' || args?.verify_outcome === 'rejected' || args?.verify_outcome === 'inconclusive'
            ? (args.verify_outcome as 'verified' | 'rejected' | 'inconclusive')
            : args?.outcome === 'verified' || args?.outcome === 'rejected' || args?.outcome === 'inconclusive'
              ? (args.outcome as 'verified' | 'rejected' | 'inconclusive')
              : inferVerifyOutcome(text)
          : undefined

      const validNodeStatuses = new Set(['discovered', 'active', 'blocked', 'exhausted', 'done'])
      const validLeadKinds = new Set(['credential', 'key', 'config', 'artifact', 'endpoint'])
      const nodeId = typeof args?.node === 'string' && args.node.trim() ? args.node.trim() : undefined
      const viaNodeId = typeof args?.via_node === 'string' && args.via_node.trim() ? args.via_node.trim() : undefined
      const nodeStatus =
        typeof args?.node_status === 'string' && validNodeStatuses.has(args.node_status)
          ? (args.node_status as NodeStatus)
          : undefined
      const invalidateId =
        typeof args?.invalidate_id === 'string' && args.invalidate_id.trim() ? args.invalidate_id.trim() : undefined
      const invalidateIds = Array.isArray(args?.invalidate_ids) ? args.invalidate_ids.map(String) : undefined
      const consumeId =
        typeof args?.consume_id === 'string' && args.consume_id.trim() ? args.consume_id.trim() : undefined
      const consumeIds = Array.isArray(args?.consume_ids) ? args.consume_ids.map(String) : undefined
      const leadKind =
        typeof args?.lead_kind === 'string' && validLeadKinds.has(args.lead_kind)
          ? (args.lead_kind as LeadKind)
          : undefined
      const objectType = typeof args?.object_type === 'string' && args.object_type.trim() ? args.object_type.trim() : undefined
      const context = typeof args?.context === 'string' && args.context.trim() ? args.context.trim() : undefined
      const parentObject = typeof args?.parent === 'string' && args.parent.trim() ? args.parent.trim() : undefined
      const aliasOf = typeof args?.alias_of === 'string' && args.alias_of.trim() ? args.alias_of.trim() : undefined
      const objectScope =
        args?.object_scope === 'infra' || args?.object_scope === 'quarantined'
          ? (args.object_scope as ObjectScope)
          : undefined
      const coverageStatus =
        args?.coverage_status === 'unexplored' || args?.coverage_status === 'active' || args?.coverage_status === 'exhausted'
          ? (args.coverage_status as ObjectCoverage)
          : undefined

      const res = await store.appendEvent(
        {
          kind: kind as LclEventKind,
          text,
          worker,
          ...(typeof args?.section === 'string' && args.section.trim() ? { section: args.section } : {}),
          ...(typeof args?.raw === 'string' && args.raw.trim() ? { raw: args.raw } : {}),
          ...(typeof args?.target_id === 'string' && args.target_id.trim() ? { targetEventId: args.target_id } : {}),
          ...(outcome ? { outcome } : {}),
          ...(verifyOutcome ? { verifyOutcome } : {}),
          ...(typeof args?.flag === 'string' && args.flag.trim() ? { flagValue: args.flag } : {}),
          ...(args?.flag_status ? { flagStatus: args.flag_status as FlagStatus } : {}),
          ...(nodeId ? { nodeId } : {}),
          ...(viaNodeId ? { viaNodeId } : {}),
          ...(nodeStatus ? { nodeStatus } : {}),
          ...(invalidateId ? { invalidateId } : {}),
          ...(invalidateIds ? { invalidateIds } : {}),
          ...(consumeId ? { consumeId } : {}),
          ...(consumeIds ? { consumeIds } : {}),
          ...(leadKind ? { leadKind } : {}),
          ...(objectType ? { objectType } : {}),
          ...(context ? { context } : {}),
          ...(parentObject ? { parentObject } : {}),
          ...(aliasOf ? { aliasOf } : {}),
          ...(objectScope ? { objectScope } : {}),
          ...(coverageStatus ? { coverageStatus } : {}),
        },
        { activeWorkers, globalPatterns },
      )

      if (res.flagBlockedReason) {
        return { ok: false, message: `⚠️ ${res.flagBlockedReason}` }
      }

      if (agent) registry.bind(ctx, agent, store.root)
      lifecycle.noteEventWritten(
        store.root,
        { sessionId: agent?.session?.id, workerName: worker, section: res.event.section },
        res.isRealProgress,
      )

      // 同步外部裁判网关（ms 级直接拿到平台接受/重复/驳回与总进度，不再等 5s 轮询）。
      let gatewayFeedback = ''
      let gatewayGoalReached = false
      let gatewayFlagCount = res.flagCount
      if (
        res.event.kind === 'flag'
        && !res.duplicateFlag
        && res.event.flagValue
        && (res.meta.verificationMode ?? 'self') === 'external'
        && lifecycle.config.verdictGatewayUrl
      ) {
        const gw = await submitToVerdictGateway(
          lifecycle.config.verdictGatewayUrl,
          {
            flag: res.event.flagValue,
            eventId: res.event.id,
            envEpoch: res.envEpoch,
            section: res.event.section,
            ...(res.event.nodeId ? { node: res.event.nodeId } : {}),
            text,
          },
          {
            ...(lifecycle.config.verdictGatewayToken ? { token: lifecycle.config.verdictGatewayToken } : {}),
          },
        )
        if (gw.ok) {
          if (gw.verdictRecorded !== true && typeof gw.accepted === 'boolean') {
            await store.appendVerdict({
              type: 'claim_verdict',
              envEpoch: res.envEpoch,
              flag: res.event.flagValue,
              accepted: gw.accepted,
              ...(gw.reason ? { reason: gw.reason } : {}),
              ...(typeof gw.verifiedCount === 'number' ? { verifiedCount: gw.verifiedCount } : {}),
              ...(typeof gw.expectedCount === 'number' ? { expectedCount: gw.expectedCount } : {}),
              source: 'verdict-gateway',
            })
            if (gw.completed) {
              await store.appendVerdict({
                type: 'campaign_status',
                envEpoch: res.envEpoch,
                status: 'completed',
                ...(typeof gw.verifiedCount === 'number' ? { verifiedCount: gw.verifiedCount } : {}),
                ...(typeof gw.expectedCount === 'number' ? { expectedCount: gw.expectedCount } : {}),
                source: 'verdict-gateway',
              })
            }
          }
          const synced = await store.syncVerdicts()
          const syncedMeta = synced.meta ?? res.meta
          gatewayFlagCount = syncedMeta.authoritative?.verifiedCount ?? gw.verifiedCount ?? res.flagCount
          gatewayGoalReached = syncedMeta.status === 'completed' || gw.completed === true
          const totalTag = typeof (gw.expectedCount ?? syncedMeta.expectedFlags) === 'number'
            ? `/${gw.expectedCount ?? syncedMeta.expectedFlags}`
            : ''
          if (gw.duplicate) {
            gatewayFeedback = ` | ℹ️ 网关回执：重复提交（当前进度 ${gatewayFlagCount}${totalTag}）`
          } else if (gw.accepted) {
            gatewayFeedback = gatewayGoalReached
              ? ` | 🏁 网关回执：平台确认全部达标 (${gatewayFlagCount}${totalTag})`
              : ` | ✅ 网关回执：平台确认有效 (${gatewayFlagCount}${totalTag})`
          } else if (gw.accepted === false) {
            gatewayFeedback = ` | ❌ 网关回执：平台驳回（${gw.reason ?? '未通过'}，禁止原样重交）`
          }
        } else if (gw.error) {
          gatewayFeedback = ` | ⚠️ 网关暂未确认(${clip(gw.error, 40)})，已转入异步裁决队列`
        }
      }

      // 高信号 Peer 广播（背压限速/过载告警 与 反证破壁广播）
      const senderId = agent?.session?.id
      if (
        (res.event.kind === 'deadend' || res.event.kind === 'finding' || nodeStatus === 'blocked')
        && /(?:429|503|rate[\s-]?limit|too many requests|worker pool|connection reset|限速|连接池|过载|被打满)/i.test(text)
      ) {
        lifecycle.broadcastPeerAdvisory(
          store.root,
          senderId,
          `[LCL 背压协同] 队友 (${res.event.worker} @ ${res.event.section}) 触发目标限速/连接池过载（${res.event.id}）：${clip(text, 100)}。请相关并发立即降速或换正交端口/路径，避免互相锁死。`,
          'backpressure',
          { summary: '目标过载背压广播' },
        )
      }
      if (res.event.kind === 'refute' && outcome === 'broken') {
        lifecycle.broadcastPeerAdvisory(
          store.root,
          senderId,
          `[LCL 反证破壁] 队友 (${res.event.worker} @ ${res.event.section}) 已推翻死路 ${res.event.targetEventId ?? ''}（${res.event.id}）：${clip(text, 110)}。可立即沿此活路跟进。`,
          `refute-broken:${res.event.targetEventId ?? res.event.id}`,
          { section: res.event.section, summary: '死路破壁广播' },
        )
      }

      // Record cross-challenge pattern only when the campaign is AUTHORITATIVELY done.
      const effectiveGoalReached = res.goalReached || gatewayGoalReached
      if (effectiveGoalReached && lifecycle.config.globalPatternsPath) {
        const allEvents = store.readEventsSync()
        const fps = [...new Set(allEvents.flatMap((e) => e.tags))].slice(0, 10)
        const summary = scrubInline(
          args?.pattern_summary
            || allEvents.filter((e) => e.kind === 'finding' || e.kind === 'refute' || e.kind === 'primitive').slice(-2).map((e) => e.text).join(' | ')
            || text,
        )
        if (fps.length && summary) {
          await appendCrossPattern(lifecycle.config.globalPatternsPath, {
            challenge: scrubInline(store.readMetaSync()?.goal ?? '').slice(0, 40) || path.basename(store.root),
            fingerprints: fps,
            summary,
          }).catch(() => {})
        }
      }

      // 权威确认收口后才硬刹车；本地候选一律不触发。
      let stopSummary = gatewayFeedback
      if (res.suspectedFlagHint) {
        stopSummary += ` | 💡 检测到疑似交付物 ${res.suspectedFlagHint}，若确为目标 Flag 请调 lcl_write(kind="flag", flag="${res.suspectedFlagHint}", text="...") 提交裁决`
      }
      if (effectiveGoalReached) {
        const stopped = await lifecycle.triggerHardStop(store.root, agent)
        stopSummary += ` | 🛑 已由权威确认收口并硬刹车（中止在跑干员=${stopped.abortedWorkers}），请直接汇报最终结果。`
      }

      if (res.closeoutDeniedReason) {
        stopSummary += ` | ⚠️ 收口被拒：${res.closeoutDeniedReason}`
      }
      if (res.blockedDeniedReason) {
        stopSummary += ` | ⚠️ blocked 申报被拒：${res.blockedDeniedReason}`
      }
      if (res.envResetDeniedReason) {
        return { ok: false, message: `⚠️ ${res.envResetDeniedReason}` }
      }

      if (res.duplicateFlag) {
        return {
          ok: true,
          message: `该 Flag 在当前纪元（Env#${res.envEpoch}）已记录（幂等去重，保留 ${res.event.id}）；本纪元已验收 ${res.flagCount} 条。旧纪元的同值 Flag 不会计入。${stopSummary}`,
        }
      }

      if (kind === 'deadend') {
        const refuteNotice = res.event.refuteEligible
          ? ` | ⚡ 命中高价值防御信号 (${res.event.refuteReason})，已进入反证队列（受每纪元配额约束）。`
          : ` | 已归档为物理死路/已穷举空间 (${res.event.refuteReason ?? 'noise'})，全团自动跳过。`
        return {
          ok: true,
          message: `已记录死路 ${res.event.id} [${res.event.section}]${refuteNotice}`,
        }
      }

      if (kind === 'refute') {
        const verdict =
          outcome === 'broken'
            ? '🔥 反证破壁成功！该区块已重新激活为活路，请广播队友并直击目标。'
            : outcome === 'inconclusive'
              ? '⏸ 标记为「未跑完可接力」——不是死路，换人或换环境继续，禁止当成 confirmed。'
              : '⛔ 双证确认真死路，已无损折叠为 1 行防重索引。'
        return {
          ok: true,
          message: `已记录反证 ${res.event.id} (target=${res.event.targetEventId ?? '?'}, outcome=${outcome}) — ${verdict}${stopSummary}`,
        }
      }

      if (kind === 'verify') {
        const isExternalMode = (res.meta.verificationMode ?? 'self') === 'external'
        const verdict =
          verifyOutcome === 'verified'
            ? isExternalMode
              ? '📝 已记录本地自检通过（外部裁判模式：最终以平台裁决为准，本地自检不提升状态）。'
              : '✅ 已记为验收通过（若与提出者为不同干员，则满足独立验收门禁）。'
            : verifyOutcome === 'rejected'
              ? '❌ 已记为驳回：该主张不计入完成，必须重新推导。'
              : '⏸ 验收未跑完：主张仍为候选，请换人接力。'
        return {
          ok: true,
          message: `已记录验收 ${res.event.id} (target=${res.event.targetEventId ?? '?'}) — ${verdict}${stopSummary}`,
        }
      }

      if (kind === 'blocked') {
        // blocked 生效即止损：与 complete 一样必须中止在跑干员，否则模型申报封锁后仍在空转。
        let blockedStop = ''
        if (res.status === 'blocked') {
          const stopped = await lifecycle.triggerHardStop(store.root, agent)
          blockedStop = ` | 🛑 已中止在跑干员=${stopped.abortedWorkers}`
        }
        return {
          ok: true,
          message:
            res.status === 'blocked'
              ? `🚫 战役已封锁（${res.event.id}）：卡点与证据已落盘，全团停止无效尝试。${blockedStop}${stopSummary}`
              : `blocked 未生效（${res.event.id}）。${stopSummary}`,
        }
      }

      if (kind === 'complete') {
        return {
          ok: true,
          message:
            res.status === 'completed'
              ? `🏁 收口完成（${res.event.id}）：已由验收/权威确认，硬刹车收口。${stopSummary}`
              : `收口申请已记录（${res.event.id}），但**尚未完成**：目标仍为 ${res.status}。${stopSummary}`,
        }
      }

      const objTag = res.resolvedObjectId ? ` · lcl://obj/${res.resolvedObjectId}` : ''
      const scopeWarn =
        res.resolvedObjectScope === 'quarantined'
          ? ` | ⚠️ 边界隔离 [quarantined]：${res.quarantineReason ?? '命中作业边界拒绝规则'}（不计入主图与突破动量；请调 lcl_read(uri="lcl://scope") 确认合法范围）`
          : res.resolvedObjectScope === 'infra'
            ? ' | ℹ️ 已标记为非目标基础设施 [infra]（自动退出活跃调度）'
            : ''

      return {
        ok: true,
        message: `已写入 ${res.event.id} (${res.event.kind} · [${res.event.section}])${objTag}${res.event.kind === 'flag' ? ` · 本纪元已验收=${gatewayFlagCount}` : ''}${res.isRealProgress ? ' · 计入进展' : ' · 不构成新进展'}${scopeWarn}${stopSummary}`,
      }
    },
  })

  // Tool 2: lcl_read — lossless section re-activation, refuter/verifier brief, keyword recall, raw/ inspection, or offline KB
  ctx.tools.register({
    name: 'lcl_read',
    description:
      '按需读取 LCL 共享动态视图与离线知识库（支持多态直达 `lcl://<任意ID>`，如 `lcl://o01` / `lcl://e001` / `lcl://e007.txt`）：'
      + '核心 3 类入口：`lcl://graph`（实体图）、`lcl://scope` / `lcl://matrix`（边界与缺口）、`lcl://kb/search?q=<词>`（离线技法，自动标已装）；'
      + '也可查 `lcl://env`（本机工具清单）或 `lcl://help`（完整目录）。普通文件与 `.lcl/raw/` 也可直接用原生 read/grep/bash 读取。',
    parameters: {
      type: 'object',
      properties: {
        uri: {
          type: 'string',
          description:
            '伪协议句柄（支持多态 ID 直达）：lcl://graph | lcl://o01 | lcl://e001 | lcl://scope | lcl://matrix | lcl://kb/search?q=<词> | lcl://env | lcl://help（兼容全部旧路由）。',
        },
        view: {
          type: 'string',
          enum: ['world', 'leads', 'node', 'scope', 'graph', 'obj', 'matrix'],
          description: '可选工作记忆视图：graph=规范实体关系图，obj=单实体档案，matrix=覆盖率缺口矩阵，scope=作业边界规则，world/leads/node=兼容视图。',
        },
        node: { type: 'string', description: '配合 view="node" 使用，查看指定节点及其直接上游的无损记录。' },
        section: { type: 'string', description: '要原样展开并突触再激活的休眠/死路区块名（支持模糊匹配）。' },
        refute_id: { type: 'string', description: '为指定 deadend id（如 e004）生成可直接派单的反证子代理任务简报。' },
        ...(bootExternal
          ? {}
          : { verify_brief: { type: 'boolean', description: '生成独立验收子代理任务卡（复现候选交付物）。' } }),
        query: { type: 'string', description: '按关键词搜索全部无损事件与跨题同族 Pattern。' },
        raw: { type: 'string', description: '要读取的 .lcl/raw/ 相对路径（传 "list" 列出全部归档文件与行数）。' },
        pattern: { type: 'string', description: '配合 raw 使用：按正则或子串在原始归档文件中检索命中行，避免将大文件整段塞入上下文。' },
        start_line: { type: 'integer', description: 'raw 起始行号（默认 1）。' },
        lines: { type: 'integer', description: 'raw 读取行数（默认 100，上限 200）。' },
        store: { type: 'string', description: '可选战役目录路径。' },
      },
    },
    output: textOut(),
    isConcurrencySafe: () => true,
    async execute(args: any, exec: any) {
      const resolvedArgs: any = { ...(args ?? {}) }
      const rawUriInput =
        (typeof args?.uri === 'string' && args.uri.trim())
        || (typeof args?.raw === 'string' && /^lcl:\/\//i.test(args.raw.trim()) ? args.raw.trim() : '')
        || (typeof args?.section === 'string' && /^lcl:\/\//i.test(args.section.trim()) ? args.section.trim() : '')
        || (typeof args?.query === 'string' && /^lcl:\/\//i.test(args.query.trim()) ? args.query.trim() : '')
      let parsedUri: ReturnType<typeof parseLclUri> = null
      if (rawUriInput) {
        parsedUri = parseLclUri(rawUriInput)
        if (!parsedUri) {
          return { ok: false, message: renderLclHelp(rawUriInput) }
        }
        if (parsedUri.kind === 'help') {
          return { ok: true, message: renderLclHelp() }
        }
        if (parsedUri.kind === 'env') {
          const snap = probeEnvironment({ ...(parsedUri.refresh ? { refresh: true } : {}) })
          if (parsedUri.query) {
            return { ok: true, message: renderEnvSearch(parsedUri.query, snap) }
          }
          if (parsedUri.category) {
            return { ok: true, message: renderEnvCategory(parsedUri.category, snap) }
          }
          return { ok: true, message: renderEnvOverview(snap) }
        }
        if (parsedUri.kind === 'kb') {
          const kbDir = lifecycle.config.kbDir
          if (parsedUri.action === 'list') {
            return {
              ok: true,
              message: formatKbList({
                ...(kbDir !== undefined ? { kbDir } : {}),
                ...(parsedUri.pack ? { pack: parsedUri.pack } : {}),
                ...(parsedUri.context ? { context: parsedUri.context } : {}),
              }),
            }
          }
          if (parsedUri.action === 'curated') {
            return {
              ok: true,
              message: formatKbList({
                ...(kbDir !== undefined ? { kbDir } : {}),
                curatedOnly: true,
              }),
            }
          }
          if (parsedUri.action === 'search') {
            return {
              ok: true,
              message: formatKbSearchResult(parsedUri.query ?? '', {
                ...(kbDir !== undefined ? { kbDir } : {}),
                ...(parsedUri.pack ? { pack: parsedUri.pack } : {}),
                ...(parsedUri.limit !== undefined ? { limit: parsedUri.limit } : {}),
              }),
            }
          }
          return readKbEntry(parsedUri.target ?? '', {
            ...(kbDir !== undefined ? { kbDir } : {}),
            ...(parsedUri.pattern || resolvedArgs.pattern ? { pattern: parsedUri.pattern ?? resolvedArgs.pattern } : {}),
            ...(parsedUri.startLine !== undefined
              ? { startLine: parsedUri.startLine }
              : typeof resolvedArgs.start_line === 'number'
                ? { startLine: resolvedArgs.start_line }
                : {}),
            ...(parsedUri.maxLines !== undefined
              ? { maxLines: parsedUri.maxLines }
              : typeof resolvedArgs.lines === 'number'
                ? { maxLines: resolvedArgs.lines }
                : {}),
          })
        }
      }

      const storePath = await registry.resolveStorePath(ctx, args?.store, exec?.agent, false)
      const store = new LclStore(storePath)

      if (parsedUri) {
        const parsed = parsedUri
        delete resolvedArgs.raw
        delete resolvedArgs.view
        delete resolvedArgs.node
        delete resolvedArgs.section
        delete resolvedArgs.refute_id
        delete resolvedArgs.verify_brief
        delete resolvedArgs.query
        if (parsed.kind === 'world' || parsed.kind === 'leads' || parsed.kind === 'scope') {
          resolvedArgs.view = parsed.kind
        } else if (parsed.kind === 'event') {
          resolvedArgs.view = 'event'
          resolvedArgs._eventId = parsed.eventId
        } else if (parsed.kind === 'graph') {
          resolvedArgs.view = 'graph'
          resolvedArgs._includeAll = Boolean(parsed.includeAll)
        } else if (parsed.kind === 'obj') {
          resolvedArgs.view = 'obj'
          resolvedArgs.node = parsed.target
          resolvedArgs._subview = parsed.subview ?? 'overview'
        } else if (parsed.kind === 'matrix') {
          resolvedArgs.view = 'matrix'
          if (parsed.obj) resolvedArgs._objFilter = parsed.obj
          if (parsed.leadKind) resolvedArgs._kindFilter = parsed.leadKind
        } else if (parsed.kind === 'node') {
          resolvedArgs.view = 'node'
          resolvedArgs.node = parsed.node
        } else if (parsed.kind === 'section') {
          resolvedArgs.section = parsed.section
        } else if (parsed.kind === 'refute') {
          resolvedArgs.refute_id = parsed.refuteId
        } else if (parsed.kind === 'verify') {
          resolvedArgs.verify_brief = true
        } else if (parsed.kind === 'query') {
          resolvedArgs.query = parsed.query
        } else if (parsed.kind === 'raw') {
          resolvedArgs.raw = parsed.raw
          if (parsed.pattern && !resolvedArgs.pattern) resolvedArgs.pattern = parsed.pattern
          if (parsed.startLine !== undefined && typeof resolvedArgs.start_line !== 'number') {
            resolvedArgs.start_line = parsed.startLine
          }
          if (parsed.maxLines !== undefined && typeof resolvedArgs.lines !== 'number') {
            resolvedArgs.lines = parsed.maxLines
          }
        }
      }

      if (typeof resolvedArgs.raw === 'string' && resolvedArgs.raw.trim()) {
        const content = await store.readRaw(resolvedArgs.raw, {
          startLine: typeof resolvedArgs.start_line === 'number' ? resolvedArgs.start_line : 1,
          maxLines: typeof resolvedArgs.lines === 'number' ? resolvedArgs.lines : 100,
          ...(typeof resolvedArgs.pattern === 'string' && resolvedArgs.pattern.trim() ? { pattern: resolvedArgs.pattern } : {}),
        })
        return { ok: true, message: content }
      }

      const meta = store.readMetaSync()
      if (!meta) {
        return { ok: true, message: '当前目录尚未初始化 .lcl/。请先调用 lcl_write(kind="init", text="目标描述") 建立共享介质。' }
      }

      const events = store.readEventsSync()
      const globalPatterns = loadCrossPatterns(lifecycle.config.globalPatternsPath)
      const compiled = compileSynapticMemory({
        meta,
        events,
        activeWorkers: lifecycle.getActiveWorkers(store.root),
        expandedSections: lifecycle.getExpandedSections(store.root, events.at(-1)?.seq),
        globalPatterns,
        hotEpochWindow: lifecycle.config.hotEpochWindow,
        verdicts: store.readVerdictsSync(),
        maxRefutesPerSection: lifecycle.config.maxRefutesPerSection,
        maxRefutesPerEpoch: lifecycle.config.maxRefutesPerEpoch,
      })

      const renderEventDetail = (eventIdRaw: string): { ok: boolean; message: string } | null => {
        const ev = events.find((e) => e.id.toLowerCase() === eventIdRaw.trim().toLowerCase())
        if (!ev) return null
        const obj = resolveGraphObject(compiled.world.graph, ev.nodeId ?? ev.section, ev.context ?? 'root')
        const lines: string[] = [
          `# 事件详情: ${ev.id} (${ev.kind} · ${ev.worker} · Env#${ev.envEpoch ?? 1})`,
          `- 归属: ${obj ? `${obj.primaryKey} (\`lcl://${obj.id}\`)` : (ev.nodeId ?? ev.section)}`,
          `- 内容: ${ev.text}`,
        ]
        if (ev.raw) {
          lines.push(`- 原始归档: \`.lcl/raw/${ev.raw}\`（可用原生 \`read\`/\`grep\` 或 \`lcl_read(uri="lcl://raw/${ev.raw}")\` 读取）`)
        }
        if (ev.kind === 'deadend') {
          lines.push(`- 派发反证: \`lcl_read(uri="lcl://refute/${ev.id}")\``)
        }
        return { ok: true, message: lines.join('\n') }
      }

      if (resolvedArgs.view === 'event' && typeof resolvedArgs._eventId === 'string') {
        const hit = renderEventDetail(resolvedArgs._eventId)
        if (hit) return hit
        return {
          ok: false,
          message: `未找到事件 "${resolvedArgs._eventId}"（最新事件: ${events.slice(-6).map((e) => e.id).join(', ') || '无'}）`,
        }
      }

      if (resolvedArgs.view === 'scope') {
        const rules = [
          ...(Array.isArray(compiled.effectiveMeta.scopeRules) ? compiled.effectiveMeta.scopeRules : []),
          ...(Array.isArray(lifecycle.config.scopeRules) ? lifecycle.config.scopeRules : []),
        ]
        return {
          ok: true,
          message: renderScopeMarkdown(rules, compiled.effectiveEnvEpoch, compiled.effectiveMeta.targetHint),
        }
      }

      if (resolvedArgs.view === 'graph') {
        return {
          ok: true,
          message: renderGraphMarkdown(compiled.world, compiled.effectiveMeta.goal, {
            includeAll: Boolean(resolvedArgs._includeAll),
          }),
        }
      }

      if (resolvedArgs.view === 'matrix') {
        return {
          ok: true,
          message: renderMatrixMarkdown(compiled.world, {
            ...(resolvedArgs._objFilter ? { objFilter: String(resolvedArgs._objFilter) } : {}),
            ...(resolvedArgs._kindFilter ? { kindFilter: String(resolvedArgs._kindFilter) } : {}),
          }),
        }
      }

      if (resolvedArgs.view === 'obj' && typeof resolvedArgs.node === 'string' && resolvedArgs.node.trim()) {
        const ref = resolvedArgs.node.trim()
        const obj =
          resolveGraphObject(compiled.world.graph, ref, 'root')
          ?? compiled.world.graph.objects.find(
            (o) =>
              o.id.toLowerCase() === ref.toLowerCase()
              || o.primaryKey.toLowerCase().includes(ref.toLowerCase())
              || o.locators.some((l) => l.canonical.toLowerCase().includes(ref.toLowerCase())),
          )
        if (!obj) {
          // 多态容错：若模型把事件 ID（如 e001）误传进 lcl://obj/e001，自动转事件详情而非报错
          if (/^e\d+$/i.test(ref)) {
            const evHit = renderEventDetail(ref)
            if (evHit) return evHit
          }
          const avail = compiled.world.graph.objects.map((o) => `${o.id}(${o.primaryKey})`).join(', ')
          return { ok: false, message: `未找到实体 "${ref}"（可用实体: ${avail || '无'}）` }
        }
        lifecycle.markSectionExpanded(store.root, obj.primaryKey, events.at(-1)?.seq ?? 0)
        return {
          ok: true,
          message: renderObjectMarkdown(
            compiled.world,
            obj,
            events,
            (resolvedArgs._subview as 'overview' | 'children' | 'neighbors') ?? 'overview',
          ),
        }
      }

      if (resolvedArgs.view === 'world') {
        return { ok: true, message: renderWorldMarkdown(compiled.world, compiled.effectiveMeta.goal) }
      }

      if (resolvedArgs.view === 'leads') {
        const unconsumed = compiled.world.leads.filter((l) => l.status === 'unconsumed')
        const consumed = compiled.world.leads.filter((l) => l.status !== 'unconsumed')
        const lines: string[] = [
          `# LCL 关键线索清单 (未消费=${unconsumed.length} · 已消化/失效=${consumed.length})`,
          '',
          '## 🔑 未消费关键线索（原文完整保留）',
          ...(unconsumed.length
            ? unconsumed.map((l) => `- ${l.id} [${l.nodeId} · ${l.kind}]: ${l.summary}${l.raw ? ` [lcl://raw/${l.raw}]` : ''}`)
            : ['- （当前无未消费线索）']),
        ]
        if (consumed.length) {
          lines.push('', '## 已消化 / 已关闭线索')
          for (const l of consumed) {
            lines.push(`- ${l.id} [${l.status} · ${l.nodeId}]: ${l.consumedNote ?? l.summary}`)
          }
        }
        return { ok: true, message: lines.join('\n') }
      }

      if (resolvedArgs.view === 'node' && typeof resolvedArgs.node === 'string' && resolvedArgs.node.trim()) {
        const targetLc = resolvedArgs.node.trim().toLowerCase()
        const nodeObj =
          compiled.world.nodes.find((n) => n.id.toLowerCase() === targetLc)
          ?? compiled.world.nodes.find((n) => n.id.toLowerCase().includes(targetLc) || targetLc.includes(n.id.toLowerCase()))
        if (!nodeObj) {
          // 多态容错：若模型把事件 ID（如 e001）或对象 ID（如 o01）误传进 lcl://node/<id>，自动正确路由
          if (/^e\d+$/i.test(targetLc)) {
            const evHit = renderEventDetail(targetLc)
            if (evHit) return evHit
          }
          const byObj = compiled.world.graph.objects.find((o) => o.id.toLowerCase() === targetLc)
          if (byObj) {
            lifecycle.markSectionExpanded(store.root, byObj.primaryKey, events.at(-1)?.seq ?? 0)
            return { ok: true, message: renderObjectMarkdown(compiled.world, byObj, events, 'overview') }
          }
          const avail = compiled.world.nodes.map((n) => n.id).join(', ')
          return { ok: false, message: `未找到节点 "${resolvedArgs.node}"（可用节点: ${avail || '无'}）` }
        }
        lifecycle.markSectionExpanded(store.root, nodeObj.id, events.at(-1)?.seq ?? 0)
        const relatedNodes = new Set<string>([nodeObj.id.toLowerCase()])
        if (nodeObj.parentNodeId) relatedNodes.add(nodeObj.parentNodeId.toLowerCase())
        const nodeCaps = compiled.world.capabilities.filter(
          (c) => relatedNodes.has(c.nodeId.toLowerCase()) && c.status === 'active',
        )
        const nodeLeads = compiled.world.leads.filter(
          (l) => relatedNodes.has(l.nodeId.toLowerCase()) && l.status === 'unconsumed',
        )
        const nodeEvents = events.filter(
          (e) => (e.nodeId ?? e.section ?? 'general').toLowerCase() === nodeObj.id.toLowerCase(),
        )
        const lines: string[] = [
          `# 节点详情: ${nodeObj.id} [${nodeObj.status}${nodeObj.parentNodeId ? ` ← 上游 ${nodeObj.parentNodeId}` : ''}]`,
          '',
          `## 🔑 相关未消费线索 (${nodeLeads.length})`,
          ...(nodeLeads.length
            ? nodeLeads.map((l) => `- ${l.id} [${l.nodeId}·${l.kind}]: ${l.summary}${l.raw ? ` [lcl://raw/${l.raw}]` : ''}`)
            : ['- （无）']),
          '',
          `## 🧭 相关存活能力 (${nodeCaps.length})`,
          ...(nodeCaps.length ? nodeCaps.map((c) => `- ${c.id} [${c.nodeId}]: ${c.summary}`) : ['- （无）']),
          '',
          `## 📜 本节点事件记录 (${nodeEvents.length})`,
          ...nodeEvents.map(
            (e) => `- ${e.id} (${e.kind} · ${e.worker}): ${e.text}${e.raw ? ` [lcl://raw/${e.raw}]` : ''}`,
          ),
        ]
        return { ok: true, message: lines.join('\n') }
      }

      if (resolvedArgs.verify_brief === true) {
        return { ok: true, message: buildVerifierBrief(compiled) }
      }

      if (typeof resolvedArgs.refute_id === 'string' && resolvedArgs.refute_id.trim()) {
        const tid = resolvedArgs.refute_id.trim().toLowerCase()
        const target = [
          ...compiled.pendingRefutes,
          ...compiled.inconclusiveDeadEnds,
          ...compiled.confirmedDeadEnds,
        ].find((d) => d.event.id.toLowerCase() === tid)
        if (!target) return { ok: false, message: `未找到死路节点 ${tid}` }
        let rawSnippet: string | undefined
        if (target.event.raw) {
          rawSnippet = await store.readRaw(target.event.raw, { startLine: 1, maxLines: 40 }).catch(() => undefined)
        }
        return {
          ok: true,
          message: buildRefuterBrief(target, rawSnippet, {
            ...(lifecycle.config.kbDir !== undefined ? { kbDir: lifecycle.config.kbDir } : {}),
            ...(lifecycle.config.enableKbHints !== undefined ? { enableKbHints: lifecycle.config.enableKbHints } : {}),
          }),
        }
      }

      if (typeof resolvedArgs.section === 'string' && resolvedArgs.section.trim()) {
        const targetSec = resolvedArgs.section.trim().toLowerCase().replace(/^#/, '')
        const exact = compiled.sections.find((s) => s.section.toLowerCase() === targetSec)
        const fuzzy =
          exact
          ?? compiled.sections.find((s) => s.section.toLowerCase().includes(targetSec) || targetSec.includes(s.section.toLowerCase()))
        if (!fuzzy) {
          const avail = compiled.sections.map((s) => s.section).join(', ')
          return { ok: false, message: `未找到区块 "${targetSec}"（可用区块: ${avail || '无'}）` }
        }
        lifecycle.markSectionExpanded(store.root, fuzzy.section, events.at(-1)?.seq ?? 0)
        const lines = [
          `# [已突触再激活 · 无损全文] #${fuzzy.section} (${fuzzy.events.length} 条原始事件 · ${fuzzy.status})`,
          ...fuzzy.events.map(
            (e) => `- ${e.id} (${e.kind}${e.outcome ? `:${e.outcome}` : ''}${e.verifyOutcome ? `:${e.verifyOutcome}` : ''} · ${e.worker} · ${e.ts}): ${e.text}${e.raw ? ` [lcl://raw/${e.raw}]` : ''}`,
          ),
        ]
        return { ok: true, message: lines.join('\n') }
      }

      if (typeof resolvedArgs.query === 'string' && resolvedArgs.query.trim()) {
        const q = resolvedArgs.query.trim().toLowerCase()
        const hits = events.filter(
          (e) =>
            e.text.toLowerCase().includes(q)
            || e.section.toLowerCase().includes(q)
            || e.tags.some((t) => t.includes(q)),
        )
        const patHits = globalPatterns.filter(
          (p) => p.summary.toLowerCase().includes(q) || p.fingerprints.some((f) => f.includes(q)),
        )
        const lines: string[] = [`# LCL 无损检索: "${resolvedArgs.query}" (命中 ${hits.length} 事件 / ${patHits.length} 同族Pattern)`]
        for (const e of hits.slice(-20)) {
          lines.push(`- ${e.id} [${e.section}] (${e.kind}): ${e.text}${e.raw ? ` [lcl://raw/${e.raw}]` : ''}`)
        }
        for (const p of patHits.slice(0, 5)) {
          lines.push(`- [🧬 ${p.challenge}] (${p.fingerprints.join(', ')}): ${p.summary}`)
        }
        return { ok: true, message: lines.join('\n') }
      }

      return { ok: true, message: renderStateMarkdown(compiled) }
    },
  })

  // Tool 3: lcl_shell — campaign-scoped persistent shared PTY shell pool
  ctx.tools.register({
    name: 'lcl_shell',
    description:
      '战役级共享持久终端池（底层由原生 tmux 驱动，不随干员退出关闭；全团既可用 lcl_shell，也可直接用原生 bash `tmux capture-pane/send-keys -t <session>` 无缝接管）：'
      + 'open 启动交互 bash 或长驻命令（反弹监听/SSH/代理隧道）；exec 发命令并等输出；read 读干净尾屏；signal 发 ctrl-c/ctrl-d/ctrl-z/SIGTERM/SIGKILL；list/close 管理会话。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['open', 'exec', 'read', 'signal', 'list', 'close'],
          description: '操作类型。',
        },
        id: { type: 'string', description: '目标共享 Shell ID（如 sh-web、sh-1；exec/read/signal/close 必填）。' },
        name: { type: 'string', description: 'action="open" 时的可读名称（如 sh-web、tunnel-1080）。' },
        node: { type: 'string', description: 'action="open" 时关联的目标节点名。' },
        command: { type: 'string', description: 'action="open" 时启动的长驻命令；省略则打开持久化交互 bash。' },
        input: { type: 'string', description: 'action="exec" 时向 Shell 输入的命令或交互内容。' },
        newline: { type: 'boolean', description: 'action="exec" 时是否自动追加回车（默认 true）。' },
        wait_ms: { type: 'integer', description: '等待输出窗口（毫秒；exec 默认 8000，open 默认 1200，上限 600000）。' },
        idle_ms: { type: 'integer', description: '输出静默收敛判定窗口（毫秒；默认 800）。' },
        signal: {
          type: 'string',
          enum: ['ctrl-c', 'ctrl-d', 'ctrl-z', 'SIGTERM', 'SIGKILL'],
          description: 'action="signal" 时发送的信号。',
        },
        tail_lines: { type: 'integer', description: 'action="read" 时读取末尾行数（默认 80，上限 300）。' },
        summary: { type: 'string', description: 'action="open" 时的一句话立足点说明（展示在看板）。' },
        store: { type: 'string', description: '可选战役目录路径（通常省略自动绑定）。' },
      },
      required: ['action'],
    },
    output: textOut(),
    isConcurrencySafe: () => true,
    async execute(args: any, exec: any) {
      const agent = exec?.agent
      const action = String(args?.action ?? '').trim().toLowerCase()
      const storePath = await registry.resolveStorePath(ctx, args?.store, agent, false)
      noteKnownLclRoot(storePath)
      const worker = registry.workerOf(ctx, agent)
      const cwd = ctx?.workingDirectory?.get?.(agent?.session) ?? process.cwd()

      if (action === 'list') {
        const list = lifecycle.shellPool.list(storePath)
        if (list.length === 0) {
          return { ok: true, message: '当前战役暂无共享 Shell。可用 lcl_shell(action="open", name="...") 启动。' }
        }
        const lines = list.map((s) => {
          const nodeTag = s.node ? ` · node=${s.node}` : ''
          const tmuxTag = s.tmuxSession ? ` · tmux=${s.tmuxSession}` : ''
          const cmdTag = s.summary || s.command || 'interactive bash'
          const tail = s.lastLine ? ` | 最近: ${s.lastLine}` : ''
          return `- ${s.id} [${s.status}${tmuxTag}${nodeTag} · by ${s.createdBy}]: ${cmdTag}${tail}`
        })
        return { ok: true, message: `# 战役共享 Shell (${list.length})\n${lines.join('\n')}` }
      }

      if (action === 'open') {
        const res = await lifecycle.shellPool.open(storePath, {
          ...(typeof args?.name === 'string' && args.name.trim() ? { name: args.name } : {}),
          ...(typeof args?.node === 'string' && args.node.trim() ? { node: args.node } : {}),
          ...(typeof args?.command === 'string' && args.command.trim() ? { command: args.command } : {}),
          ...(typeof args?.summary === 'string' && args.summary.trim() ? { summary: args.summary } : {}),
          ...(typeof args?.wait_ms === 'number' ? { waitMs: args.wait_ms } : {}),
          ...(typeof args?.idle_ms === 'number' ? { idleMs: args.idle_ms } : {}),
          cwd,
          worker,
        })
        if (agent) registry.bind(ctx, agent, storePath)
        lifecycle.noteShellActivity(storePath, agent?.session?.id)
        if (res.view.status === 'alive') {
          const tmuxHint = res.view.tmuxSession ? `（或原生 bash \`tmux capture-pane -pt ${res.view.tmuxSession}\`）` : ''
          lifecycle.broadcastPeerAdvisory(
            storePath,
            agent?.session?.id,
            `[LCL 共享 Shell 就绪] 队友已启动共享 Shell ${res.view.id}${res.view.node ? ` (${res.view.node})` : ''}，可直接调用 lcl_shell(action="exec", id="${res.view.id}")${tmuxHint} 复用，无需重复建立连接。`,
            `shell-open:${res.view.id}`,
            { ...(res.view.node ? { section: res.view.node } : {}), summary: '共享 Shell 就绪广播' },
          )
        }
        const out = res.output.trim() ? res.output : '(已启动，暂无初始输出)'
        const tmuxNote = res.view.tmuxSession ? ` · tmux:${res.view.tmuxSession}` : ''
        return {
          ok: true,
          message: `已启动共享 Shell ${res.view.id} [${res.view.status}${tmuxNote}${res.view.node ? ` · ${res.view.node}` : ''}]\n${out}`,
        }
      }

      if (action === 'exec') {
        const id = String(args?.id ?? '').trim()
        const input = String(args?.input ?? '')
        const res = await lifecycle.shellPool.exec(storePath, id, {
          input,
          ...(typeof args?.newline === 'boolean' ? { newline: args.newline } : {}),
          ...(typeof args?.wait_ms === 'number' ? { waitMs: args.wait_ms } : {}),
          ...(typeof args?.idle_ms === 'number' ? { idleMs: args.idle_ms } : {}),
          worker,
        })
        if (agent) registry.bind(ctx, agent, storePath)
        lifecycle.noteShellActivity(storePath, agent?.session?.id)
        const statusNote = res.timedOut ? ' · 等待窗口到期（命令仍在后台运行，可继续 exec 或 read）' : ''
        const out = res.output.trim() ? res.output : '(无新增输出)'
        return {
          ok: true,
          message: `[${res.view.id} · ${res.view.status}${statusNote}]\n${out}`,
        }
      }

      if (action === 'read') {
        const id = String(args?.id ?? '').trim()
        const res = lifecycle.shellPool.read(storePath, id, {
          ...(typeof args?.tail_lines === 'number' ? { tailLines: args.tail_lines } : {}),
        })
        const out = res.output.trim() ? res.output : '(暂无输出记录)'
        return { ok: true, message: `[${res.view.id} · ${res.view.status}]\n${out}` }
      }

      if (action === 'signal') {
        const id = String(args?.id ?? '').trim()
        const rawSig = String(args?.signal ?? 'ctrl-c') as SharedShellSignal
        const valid = new Set<SharedShellSignal>(['ctrl-c', 'ctrl-d', 'ctrl-z', 'SIGTERM', 'SIGKILL'])
        const sig: SharedShellSignal = valid.has(rawSig) ? rawSig : 'ctrl-c'
        const res = await lifecycle.shellPool.signal(storePath, id, sig)
        const out = res.output.trim() ? `\n${res.output}` : ''
        return { ok: true, message: `已向 ${res.view.id} 发送 ${sig} [${res.view.status}]${out}` }
      }

      if (action === 'close') {
        const id = String(args?.id ?? '').trim()
        await lifecycle.shellPool.close(storePath, id)
        return { ok: true, message: `已关闭并清理共享 Shell ${id}` }
      }

      return { ok: false, message: `未知 action: "${action}"（可选 open/exec/read/signal/list/close）` }
    },
  })

  // Tool 4: lcl_eval — campaign-scoped persistent Python 3 REPL
  ctx.tools.register({
    name: 'lcl_eval',
    description:
      '战役级持久化 Python 3 REPL：同一 session 内跨步保留内存变量、HTTP Session、加解密上下文与复杂解析函数，'
      + '零 bash 引号转义摩擦；超长输出（>7KB）自动无损归档到 .lcl/raw/。',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', description: '要执行的 Python 3 代码（末尾表达式会自动回显 repr 值）。' },
        session: { type: 'string', description: '可选 REPL 会话名（默认 "default"；按主题命名可并发保留多个上下文）。' },
        reset: { type: 'boolean', description: '可选先清空该 REPL 会话变量再执行。' },
        timeout_ms: { type: 'integer', description: '可选执行超时毫秒数（默认 30000，上限 300000）。' },
        store: { type: 'string', description: '可选战役目录路径（通常省略自动绑定）。' },
      },
      required: ['code'],
    },
    output: textOut(),
    isConcurrencySafe: () => true,
    async execute(args: any, exec: any) {
      const agent = exec?.agent
      const code = String(args?.code ?? '')
      if (!code.trim()) return { ok: false, message: 'lcl_eval 需要非空 code' }
      const storePath = await registry.resolveStorePath(ctx, args?.store, agent, false)
      noteKnownLclRoot(storePath)
      const cwd = ctx?.workingDirectory?.get?.(agent?.session) ?? process.cwd()
      const res = await lifecycle.evalPool.eval(storePath, {
        code,
        ...(typeof args?.session === 'string' && args.session.trim() ? { session: args.session } : {}),
        ...(args?.reset === true ? { reset: true } : {}),
        ...(typeof args?.timeout_ms === 'number' ? { timeoutMs: args.timeout_ms } : {}),
        cwd,
      })
      if (agent) registry.bind(ctx, agent, storePath)
      lifecycle.noteEvalActivity(storePath, agent?.session?.id)
      const parts: string[] = []
      if (res.stdout) parts.push(res.stdout.trimEnd())
      if (res.result !== undefined) parts.push(`=> ${res.result}`)
      if (res.stderr) parts.push(`[stderr]\n${res.stderr.trimEnd()}`)
      if (res.error) parts.push(`[error]\n${res.error.trimEnd()}`)
      const body = parts.join('\n') || '(执行完成，无输出)'
      return {
        ok: res.ok,
        message: `[eval:${res.session}${res.rawFile ? ` · raw:${res.rawFile}` : ''}]\n${body}`,
      }
    },
  })
}
