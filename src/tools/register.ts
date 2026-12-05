/**
 * src/tools/register.ts — LCL 极简 2 工具接口（lcl_write / lcl_read），零摩擦参数容错。
 *
 * v0.2：模型写入的一切主张都是「候选」。只有外部裁判回执或独立验收者能把它变成 verified；
 * 收口（complete）只是申请，收口被拒会明确回传原因。
 */
import path from 'node:path'
import { appendCrossPattern, LclStore, loadCrossPatterns } from '../memory/store.js'
import { clip, compileSynapticMemory, renderStateMarkdown, scrubInline } from '../memory/synapse.js'
import type { FlagStatus, LclEventKind, RefuteOutcome } from '../memory/types.js'
import { delegationDepthOf } from '../runtime/dsh-adapter.js'
import type { OverrideTracker } from '../runtime/guard.js'
import type { LclLifecycleEngine } from '../runtime/lifecycle.js'
import { buildRefuterBrief, buildVerifierBrief } from '../runtime/refuter.js'
import { noteKnownLclRoot } from '../runtime/hub.js'
import { type LclSessionRegistry } from '../runtime/registry.js'

const VALID_WRITE_KINDS = new Set([
  'init', 'reopen', 'override', 'finding', 'cred', 'deadend', 'refute', 'flag',
  'complete', 'primitive', 'claim', 'verify', 'env_reset', 'blocked',
])

const WRITE_KIND_ENUM = [
  'init', 'finding', 'cred', 'primitive', 'deadend', 'refute', 'flag',
  'claim', 'verify', 'complete', 'blocked', 'env_reset', 'reopen', 'override',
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
  // Tool 1: lcl_write — single zero-friction write primitive
  ctx.tools.register({
    name: 'lcl_write',
    description:
      '写入 LCL 无损共享介质（.lcl/）：init 建立目标，finding/cred/primitive/deadend/refute 追加无损证据，'
      + 'flag 记录候选交付物，verify 独立复现，blocked 申报不可达，complete 申请收口（需验收/平台确认）。'
      + '任何缺省字段自动推断，写死路命中防护拦截时会自动标记 ⚡ 待反证。',
    parameters: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: WRITE_KIND_ENUM,
          description: '写入类型（默认 finding）。',
        },
        text: { type: 'string', description: '原始无损陈述（命令、响应字节、凭据、失败姿势、或目标描述）。' },
        section: { type: 'string', description: '可选归属攻击面/目标区块（省略自动推断）。' },
        raw: { type: 'string', description: '可选 .lcl/raw/ 下的原始长输出相对路径。' },
        flag: { type: 'string', description: 'kind="flag" 时的旗标值（也可直接写在 text 里自动提取，本纪元内幂等去重）。' },
        flag_status: {
          type: 'string',
          enum: ['candidate', 'submitted', 'rejected'],
          description: '可选旗标状态；verified 只能由独立验收或外部裁判产生。',
        },
        target_id: { type: 'string', description: 'kind="refute"/"verify" 时指向目标事件 id（如 e004）。' },
        outcome: {
          type: 'string',
          enum: ['broken', 'confirmed', 'inconclusive', 'verified', 'rejected'],
          description:
            'kind="refute"：broken=找到活路，confirmed=双证真死路，inconclusive=没跑完需接力；kind="verify"：verified=复现通过，rejected=驳回。',
        },
        verify_outcome: {
          type: 'string',
          enum: ['verified', 'rejected', 'inconclusive'],
          description: 'kind="verify" 的独立复现结果。',
        },
        scope: { type: 'string', description: 'kind="init" 时的授权范围描述。' },
        expected_flags: { type: 'integer', description: 'kind="init" 时的预期交付物数量。' },
        total_minutes: { type: 'number', description: 'kind="init" 时的可选总时间预算（分钟）。' },
        autonomous: { type: 'boolean', description: 'kind="init" 时是否无人值守持续运行（默认 true）。' },
        forbidden_paths: { type: 'array', items: { type: 'string' }, description: 'kind="init" 时的可选禁区路径列表。' },
        target_hint: { type: 'string', description: 'kind="init" 时的可选目标线索（例如部署位置、题目提示）。' },
        pattern_summary: { type: 'string', description: '收口时可选写入跨题同族 Pattern 破口摘要（自动脱敏）。' },
        store: { type: 'string', description: '可选指定战役目录或 .lcl 路径（通常省略自动绑定）。' },
      },
      required: ['text'],
    },
    output: textOut(),
    async execute(args: any, exec: any) {
      const agent = exec?.agent
      const rawKind = String(args?.kind ?? 'finding').trim().toLowerCase()
      const kind = VALID_WRITE_KINDS.has(rawKind) ? rawKind : 'finding'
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
        const meta = await store.init({
          goal: text || '自主任务目标',
          ...(typeof args?.scope === 'string' && args.scope.trim() ? { scope: args.scope } : {}),
          ...(typeof args?.expected_flags === 'number' ? { expectedFlags: args.expected_flags } : {}),
          ...(typeof args?.total_minutes === 'number' ? { totalMinutes: args.total_minutes } : {}),
          autonomous: args?.autonomous !== false,
          ...(ownerSession ? { ownerSession } : {}),
          ...(Array.isArray(args?.forbidden_paths) ? { forbiddenPaths: args.forbidden_paths.map(String) } : {}),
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
        const meta = await store.reopen(text)
        if (agent) registry.bind(ctx, agent, store.root)
        lifecycle.markCampaignActive(store.root)
        return { ok: true, message: `已重新激活 LCL 战役（epoch=${meta.epoch}），恢复无人值守推进。` }
      }

      if (kind === 'env_reset') {
        const meta = await store.resetEnvironment(text || 'manual env reset')
        if (agent) registry.bind(ctx, agent, store.root)
        lifecycle.markCampaignActive(store.root)
        return {
          ok: true,
          message: `已切换到环境纪元 Env#${meta.envEpoch ?? 0}。旧纪元的 Flag 自动失效（仅作情报），凭据与原语保留可复用；请重新确认当前实例的可达面。`,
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
        },
        { activeWorkers, globalPatterns },
      )

      if (agent) registry.bind(ctx, agent, store.root)
      lifecycle.noteEventWritten(store.root, worker, res.isRealProgress)

      // Record cross-challenge pattern only when the campaign is AUTHORITATIVELY done.
      if (res.goalReached && lifecycle.config.globalPatternsPath) {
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
      let stopSummary = ''
      if (res.goalReached) {
        const stopped = await lifecycle.triggerHardStop(store.root, agent)
        stopSummary = ` | 🛑 已由权威确认收口并硬刹车（中止在跑干员=${stopped.abortedWorkers}），请直接汇报最终结果。`
      }

      if (res.closeoutDeniedReason) {
        stopSummary += ` | ⚠️ 收口被拒：${res.closeoutDeniedReason}`
      }
      if (res.blockedDeniedReason) {
        stopSummary += ` | ⚠️ blocked 申报被拒：${res.blockedDeniedReason}`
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

      return {
        ok: true,
        message: `已写入 ${res.event.id} (${res.event.kind} · [${res.event.section}])${kind === 'flag' ? ` · 本纪元已验收=${res.flagCount}` : ''}${res.isRealProgress ? ' · 计入进展' : ' · 不构成新进展'}${stopSummary}`,
      }
    },
  })

  // Tool 2: lcl_read — lossless section re-activation, refuter/verifier brief, keyword recall, or raw/ inspection
  ctx.tools.register({
    name: 'lcl_read',
    description:
      '按需无损读取 LCL 共享介质：传入 section 原样展开并重新激活休眠区块；传入 refute_id 生成反证干员任务卡；'
      + '传入 verify_brief=true 生成独立验收任务卡；传入 query 按关键词检索事件与同族 Pattern；传入 raw 读取 .lcl/raw/ 原始日志；全部省略则返回完整 state.md。',
    parameters: {
      type: 'object',
      properties: {
        section: { type: 'string', description: '要原样展开并突触再激活的休眠/死路区块名（支持模糊匹配）。' },
        refute_id: { type: 'string', description: '为指定 deadend id（如 e004）生成可直接派单的反证子代理任务简报。' },
        verify_brief: { type: 'boolean', description: '生成独立验收子代理任务卡（复现候选交付物）。' },
        query: { type: 'string', description: '按关键词搜索全部无损事件与跨题同族 Pattern。' },
        raw: { type: 'string', description: '要读取的 .lcl/raw/ 相对路径。' },
        start_line: { type: 'integer', description: 'raw 起始行号（默认 1）。' },
        lines: { type: 'integer', description: 'raw 读取行数（默认 100，上限 200）。' },
        store: { type: 'string', description: '可选战役目录路径。' },
      },
    },
    output: textOut(),
    isConcurrencySafe: () => true,
    async execute(args: any, exec: any) {
      const storePath = await registry.resolveStorePath(ctx, args?.store, exec?.agent, false)
      const store = new LclStore(storePath)

      if (typeof args?.raw === 'string' && args.raw.trim()) {
        const content = await store.readRaw(args.raw, {
          startLine: typeof args.start_line === 'number' ? args.start_line : 1,
          maxLines: typeof args.lines === 'number' ? args.lines : 100,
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
        expandedSections: lifecycle.getExpandedSections(store.root),
        globalPatterns,
        hotEpochWindow: lifecycle.config.hotEpochWindow,
        verdicts: store.readVerdictsSync(),
        maxRefutesPerSection: lifecycle.config.maxRefutesPerSection,
        maxRefutesPerEpoch: lifecycle.config.maxRefutesPerEpoch,
      })

      if (args?.verify_brief === true) {
        return { ok: true, message: buildVerifierBrief(compiled) }
      }

      if (typeof args?.refute_id === 'string' && args.refute_id.trim()) {
        const tid = args.refute_id.trim().toLowerCase()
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
        return { ok: true, message: buildRefuterBrief(target, rawSnippet) }
      }

      if (typeof args?.section === 'string' && args.section.trim()) {
        const targetSec = args.section.trim().toLowerCase().replace(/^#/, '')
        const exact = compiled.sections.find((s) => s.section.toLowerCase() === targetSec)
        const fuzzy =
          exact
          ?? compiled.sections.find((s) => s.section.toLowerCase().includes(targetSec) || targetSec.includes(s.section.toLowerCase()))
        if (!fuzzy) {
          const avail = compiled.sections.map((s) => s.section).join(', ')
          return { ok: false, message: `未找到区块 "${targetSec}"（可用区块: ${avail || '无'}）` }
        }
        lifecycle.markSectionExpanded(store.root, fuzzy.section)
        const lines = [
          `# [已突触再激活 · 无损全文] #${fuzzy.section} (${fuzzy.events.length} 条原始事件 · ${fuzzy.status})`,
          ...fuzzy.events.map(
            (e) => `- ${e.id} (${e.kind}${e.outcome ? `:${e.outcome}` : ''}${e.verifyOutcome ? `:${e.verifyOutcome}` : ''} · ${e.worker} · ${e.ts}): ${e.text}${e.raw ? ` [raw:${e.raw}]` : ''}`,
          ),
        ]
        return { ok: true, message: lines.join('\n') }
      }

      if (typeof args?.query === 'string' && args.query.trim()) {
        const q = args.query.trim().toLowerCase()
        const hits = events.filter(
          (e) =>
            e.text.toLowerCase().includes(q)
            || e.section.toLowerCase().includes(q)
            || e.tags.some((t) => t.includes(q)),
        )
        const patHits = globalPatterns.filter(
          (p) => p.summary.toLowerCase().includes(q) || p.fingerprints.some((f) => f.includes(q)),
        )
        const lines: string[] = [`# LCL 无损检索: "${args.query}" (命中 ${hits.length} 事件 / ${patHits.length} 同族Pattern)`]
        for (const e of hits.slice(-20)) {
          lines.push(`- ${e.id} [${e.section}] (${e.kind}): ${e.text}${e.raw ? ` [raw:${e.raw}]` : ''}`)
        }
        for (const p of patHits.slice(0, 5)) {
          lines.push(`- [🧬 ${p.challenge}] (${p.fingerprints.join(', ')}): ${p.summary}`)
        }
        return { ok: true, message: lines.join('\n') }
      }

      return { ok: true, message: renderStateMarkdown(compiled) }
    },
  })
}
